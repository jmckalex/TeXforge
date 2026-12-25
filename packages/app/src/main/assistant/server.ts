/**
 * The connection to an AI assistant (docs/23-mcp.md §8, MCP stage B), in main.
 *
 * While the user's settings `assistant.mcp` and `assistant.connect` are on (`assistantConnects`)
 * and TeXforge runs, main listens on a Unix
 * domain socket in its data folder (macOS, Linux: a folder only the user's account may enter, the
 * socket mode 0600) or on a named pipe with a fresh random name (Windows), never on a network
 * port, and writes where, with a fresh key, to `<dataDir>/assistant/endpoint.json` (socket.ts),
 * a file only the user's account can read. TeXforge's MCP server (`texforge-mcp`, `tf mcp`)
 * reads it and connects; both ends prove they hold the key (auth.ts) before anything else is
 * said; then the server says which project folder it was started on and what the assistant
 * calls itself. Main then:
 *
 * 1. finds the window that has that project open (none: refused, and the server works on its
 *    own, as stage A);
 * 2. looks up the project's answer to "Allow an AI assistant to work in this project?" (grants.ts),
 *    asking in its own dialog the first time; Don't Allow is refused;
 * 3. tells the window, which shows that an assistant is connected, with Disconnect (which also
 *    forgets the project's answer: the next assistant is asked again);
 * 4. checks every request (shared/assistant-api.ts `checkLiveRequest`) and hands it to the window
 *    (`assistant-request`, answered by nonce), or answers it itself (`open`: show a file). Edits
 *    are for review first when the user's setting says so, and always in a project allowed to run
 *    programs (`#reviewIn`).
 *
 * Nothing here saves, closes, deletes, renames or creates a file, or changes a setting: there is
 * no request for it. The socket or pipe and the endpoint file go when the setting is turned off
 * and when TeXforge quits.
 *
 * The AI side bar's own MCP server (main/ai/tool-host.ts, docs/23 §9) connects the same way, with
 * a ticket main made for its window (`ticketFor`): it is named “AI side bar”, and its requests
 * are marked with the answer of the side bar that runs (`sideBarAnswers`); while none runs they
 * are refused, and reach no window.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { ipcMain, type IpcMainEvent } from 'electron';
import { projectKey } from '@texforge/texdist';

import {
  ASSISTANT_SEND,
  checkAnswer,
  checkLiveRequest,
  checkProject,
  editMade,
  LIVE_HELLO_MS,
  LIVE_MAX_IN,
  LIVE_MAX_IN_FLIGHT,
  LIVE_MAX_OUT,
  LIVE_PROTOCOL,
  liveStringify,
  SIDE_BAR_NAME,
  type AssistantAnswer as WindowAnswer,
  type ByeReason,
  type LiveProject,
  type LiveReply,
  type LiveRequest,
  type RefusedReason,
  type SideBarAccess,
  type SideBarRequest,
} from '../../shared/assistant-api.ts';
import { LineReader } from '../../mcp/jsonrpc.ts';
import { resolveInside, toFileId } from '../paths.ts';
import { assistantConnects, type UserSettings, type UserSettingsStore } from '../settings.ts';
import type { WindowManager, WindowRecord } from '../windows.ts';
import { AUTH_MAX_BYTES, AUTH_MS, AuthLimiter, checkAuthHello, checkClientProof, newKey, newNonce, serverProof } from './auth.ts';
import { askConsent, type AssistantAnswer, type AssistantGrants } from './grants.ts';
import {
  clearStale,
  endpointFile,
  endpointProves,
  ENDPOINT_VERSION,
  liveSocketPath,
  newPipeName,
  parseEndpoint,
  PIPE_TRIES,
  prepareSocketDir,
  removeEndpoint,
  removeSocket,
  SOCKET_PATH_MAX,
  SocketRefused,
  writeEndpoint,
} from './socket.ts';

/** How long main waits for the window's answer beyond the wait the request asked for (ms). */
const ANSWER_GRACE_MS = 15_000;
/** Requests that do not ask for a wait get this long (ms). */
const ANSWER_DEFAULT_MS = 30_000;
/** Bad requests a connection may send before it is closed. */
const MAX_BAD = 20;
/** Connections that have not yet proved themselves, at most; one more is closed at once. */
export const LIVE_MAX_PENDING = 16;
/** Bytes waiting to go to an assistant above which main reads no more of its requests until they have gone. */
export const LIVE_OUT_HIGH = 1 << 20;
/** Bytes waiting to go to an assistant at most (two of the largest answers): past it, it is closed. */
export const LIVE_MAX_QUEUED = 2 * LIVE_MAX_OUT;
/** How long answers may wait for an assistant to read them, once over `LIVE_OUT_HIGH`, before it is closed (ms). */
export const LIVE_STALL_MS = 30_000;
/** The side bar's button has the project's question asked this often in a minute, at most, for one window. */
const ALLOW_PER_MINUTE = 3;

export interface AssistantServerOptions {
  windows: WindowManager;
  settings: UserSettingsStore;
  grants: AssistantGrants;
  dataDir: string;
  /** TeXforge's settings folder: on Windows it must be inside the user's profile too. */
  userData: string;
  headless: boolean;
  log(line: string): void;
  platform?: NodeJS.Platform;
  /** The user's profile (Windows: %USERPROFILE%); os.homedir() if not given. */
  home?: string;
  /** How long a connection has to prove itself (ms; tests). */
  authMs?: number;
  /** How long answers may wait for an assistant that does not read them (ms; tests; `LIVE_STALL_MS`). */
  stallMs?: number;
}

interface Conn {
  id: number;
  socket: net.Socket;
  /** auth: the handshake (auth.ts); project: proven, the project message next. */
  state: 'auth' | 'project' | 'asking' | 'live' | 'closed';
  /** The handshake's nonces, once said. */
  clientNonce: Buffer | null;
  serverNonce: Buffer | null;
  /** Bytes received before the handshake passed. */
  early: number;
  record: WindowRecord | null;
  root: string;
  client: string;
  /** The window whose side bar this connection is, by its ticket; null: another assistant's. */
  sideBar: WindowRecord | null;
  inFlight: Set<string>;
  bad: number;
  /** Set while answers wait for the assistant to read them (over `LIVE_OUT_HIGH`): reading is paused meanwhile. */
  stall: ReturnType<typeof setTimeout> | null;
}

interface Waiting {
  conn: Conn;
  id: number;
  record: WindowRecord;
  timer: ReturnType<typeof setTimeout>;
  /** Of the side bar's request: the answer it was part of. */
  turn?: string;
}

/**
 * A ticket of the side bar's: the window it was made for, its project's key then, and the
 * connection that has shown it and waits for the project's question.
 */
interface Ticket {
  record: WindowRecord;
  project: string;
  by: Conn | null;
}

/** What the Settings window says about the connection. */
export type ServerStatus = { state: 'off' } | { state: 'listening'; endpoint: string } | { state: 'unavailable'; why: string };

export class AssistantServer {
  readonly #o: AssistantServerOptions;
  readonly #platform: NodeJS.Platform;
  /** The socket's path (macOS, Linux; a pipe's name changes each time on Windows). */
  readonly socketPath: string;
  /** Where main says where it listens, with the key. */
  readonly endpointFile: string;
  #server: net.Server | null = null;
  /** This listener's key (null while not listening). */
  #key: Buffer | null = null;
  readonly #limiter = new AuthLimiter();
  #starting: Promise<void> | null = null;
  #status: ServerStatus = { state: 'off' };
  #next = 0;
  #nonce = 0;
  readonly #conns = new Map<number, Conn>();
  /** One question at a time per project (by its key). */
  readonly #asking = new Map<string, Promise<AssistantAnswer | null>>();
  /** When the side bar's button had the question asked in the last minute, for each window (`allow`). */
  readonly #pressed = new WeakMap<WindowRecord, number[]>();
  /** The side bar's tickets that have made no connection yet (docs/23 §9). */
  readonly #tickets = new Map<string, Ticket>();
  readonly #disconnected = new Set<(record: WindowRecord | null, root: string | undefined) => void>();
  /** Which answer of the side bar runs in a window (`sideBarAnswers`). */
  #answerIn: (record: WindowRecord) => SideBarRequest | null = () => null;
  readonly #edits = new Set<(record: WindowRecord, turn: string, edit: NonNullable<ReturnType<typeof editMade>>) => void>();
  readonly #waiting = new Map<string, Waiting>();
  readonly #watched = new WeakSet<WindowRecord>();
  #stopped = false;
  readonly #statusListeners = new Set<() => void>();
  /** When the log last said that connections were refused for too many waiting to prove themselves. */
  #pendingLogged = 0;

  constructor(o: AssistantServerOptions) {
    this.#o = o;
    this.#platform = o.platform ?? process.platform;
    this.socketPath = liveSocketPath(o.dataDir);
    this.endpointFile = endpointFile(o.dataDir);
    o.settings.onChange((s) => void this.#follow(s));
    ipcMain.on(ASSISTANT_SEND.answer, (event: IpcMainEvent, nonce: unknown, raw: unknown) => {
      const record = o.windows.fromSender(event.sender, event.senderFrame?.url);
      const w = typeof nonce === 'string' ? this.#waiting.get(nonce) : undefined;
      if (!record || !w || w.record !== record) return;
      this.#settle(nonce as string, checkAnswer(raw));
    });
    ipcMain.on(ASSISTANT_SEND.disconnect, (event: IpcMainEvent) => {
      const record = o.windows.fromSender(event.sender, event.senderFrame?.url);
      if (record) this.userDisconnect(record);
    });
    o.windows.onChanged(() => this.#windowsChanged());
  }

  get status(): ServerStatus {
    return this.#status;
  }

  /** The state in words, for the Settings window. */
  words(): string {
    const s = this.#status;
    if (s.state === 'listening') return 'On: an assistant using TeXforge’s MCP server may ask to connect to a project’s window.';
    if (s.state === 'unavailable') return `Not available: ${s.why}.`;
    const settings = this.#o.settings.get();
    if (!settings.assistant.mcp) return 'Off: MCP support is turned off, so no assistant can use TeXforge.';
    return settings.assistant.connect ? 'Starting…' : 'Off: an assistant works on the files on disk only.';
  }

  onStatus(f: () => void): void {
    this.#statusListeners.add(f);
  }

  #setStatus(s: ServerStatus): void {
    this.#status = s;
    for (const f of this.#statusListeners) f();
  }

  /** Listen if the setting is on (call once the windows exist). */
  start(): Promise<void> {
    return this.#follow(this.#o.settings.get());
  }

  /** TeXforge is quitting: every assistant is told, and the socket goes. */
  stop(): void {
    this.#stopped = true;
    this.#close('quit');
    this.#tickets.clear();
  }

  /** The assistants connected to a window, by name. */
  clientsOf(record: WindowRecord): string[] {
    return [...this.#conns.values()].filter((c) => c.state === 'live' && c.record === record).map((c) => c.client);
  }

  // ---------------------------------------------------------------- the AI side bar's own connection (docs/23 §9)

  /**
   * A ticket for the MCP server of this window's side bar (tool-host.ts `serverCommand`): a
   * connection that shows it for the window's project is the side bar's. Good for one connection;
   * the window's earlier one, if it made none, is taken back.
   */
  ticketFor(record: WindowRecord): string {
    if (!record.project || record.win.isDestroyed()) throw new Error('This window has no project open.');
    for (const [t, made] of this.#tickets) if (made.record === record) this.#tickets.delete(t);
    const ticket = crypto.randomBytes(32).toString('hex');
    this.#tickets.set(ticket, { record, project: projectKey(record.project.root), by: null });
    return ticket;
  }

  takeBackTicket(ticket: string): void {
    this.#tickets.delete(ticket);
  }

  /** Whether the side bar's model may work in this window now, and if not, why. */
  access(record: WindowRecord): SideBarAccess {
    const no = (why: Exclude<SideBarAccess, { ok: true }>['why'], words: string): SideBarAccess => ({ ok: false, why, words });
    const unseen = 'The AI answers without seeing your project';
    const s = this.#o.settings.get().assistant;
    if (!s.mcp) return no('mcp-off', `${unseen}, because MCP support is turned off in Settings (AI Assistant).`);
    if (!s.connect) return no('connect-off', `${unseen}. To let it read and edit, turn on “Let an AI assistant connect to the window” in Settings (AI Assistant).`);
    if (this.#status.state === 'unavailable') return no('unavailable', `${unseen}: ${this.#status.why}.`);
    if (!record.project || record.win.isDestroyed()) return no('unavailable', `${unseen}: this window has no project open.`);
    const answer = this.#o.grants.answer(record.project.root);
    if (answer === 'deny') return no('denied', 'The AI answers without seeing this project, because you chose Don’t Allow.');
    if (answer === null) return no('not-asked', 'With your next message TeXforge asks whether the AI may work in this project.');
    return { ok: true };
  }

  /**
   * The project's answer for the side bar, before its first message: asked in main's dialog if
   * there is none yet. Null: the side bar cannot connect now, or the window closed while asking.
   */
  async consent(record: WindowRecord): Promise<AssistantAnswer | null> {
    const a = this.access(record);
    if (a.ok) return 'allow';
    if (a.why === 'denied') return 'deny';
    if (a.why !== 'not-asked' || !record.project) return null;
    return this.#consent(record, record.project.root, SIDE_BAR_NAME, true);
  }

  /**
   * The button in the side bar's line: the project's question, also after a Don't Allow, which is
   * taken back first. While the side bar cannot connect for another reason, nothing changes. A
   * window may not have it asked over and over: past `ALLOW_PER_MINUTE` nothing is asked or
   * changed. (A question that is up is joined, not asked again.)
   */
  async allow(record: WindowRecord): Promise<SideBarAccess> {
    const a = this.access(record);
    if (a.ok || (a.why !== 'denied' && a.why !== 'not-asked')) return a;
    if (!this.#asking.has(projectKey(record.project!.root))) {
      const now = Date.now();
      const recent = (this.#pressed.get(record) ?? []).filter((t) => now - t < 60_000);
      if (recent.length >= ALLOW_PER_MINUTE) return a;
      this.#pressed.set(record, [...recent, now]);
    }
    if (a.why === 'denied') this.#o.grants.forget(record.project!.root);
    await this.consent(record);
    return this.access(record);
  }

  /** Which answer of the side bar runs in a window: its requests are marked with it, and refused while none runs. */
  sideBarAnswers(f: (record: WindowRecord) => SideBarRequest | null): void {
    this.#answerIn = f;
  }

  /** Told of each edit a window has made for the side bar, with the answer that asked for it. */
  onSideBarEdit(f: (record: WindowRecord, turn: string, edit: NonNullable<ReturnType<typeof editMade>>) => void): void {
    this.#edits.add(f);
  }

  /** Told when the side bar's access may have changed: a setting, an answer, the connection. */
  onAccess(f: () => void): void {
    this.#o.settings.onChange(() => f());
    this.#o.grants.onChange(f);
    this.onStatus(f);
  }

  /**
   * Told when the window's Disconnect or a withdrawn answer ends connections (the window, or the
   * project), and when main ends the side bar's own connection for another reason: its ticket is
   * spent, so its host is to be ended, and the next use starts a new server with a new one.
   */
  onDisconnected(f: (record: WindowRecord | null, root: string | undefined) => void): void {
    this.#disconnected.add(f);
  }

  /** Main ends the side bar's connection: told once, now. */
  #lost(conn: Conn): void {
    const record = conn.sideBar;
    if (!record) return;
    conn.sideBar = null;
    for (const f of this.#disconnected) f(record, conn.root);
  }

  /**
   * The window's Disconnect: every assistant connected to it goes, and the project's answer is
   * forgotten, so that the next assistant (any) is asked again. An assistant that merely goes
   * (its process ends) leaves the answer as it is.
   */
  userDisconnect(record: WindowRecord): void {
    const roots = new Set<string>();
    for (const c of this.#conns.values()) if (c.record === record && c.state === 'live') roots.add(c.root);
    if (record.project) roots.add(record.project.root);
    for (const root of roots) {
      try {
        this.#o.grants.forget(root);
      } catch (e) {
        this.#o.log(`assistant: ${(e as Error).message}`);
      }
    }
    this.disconnect(record, 'disconnected');
  }

  /** Close every assistant's connection to a window (its Disconnect), or to a project (its answer withdrawn). */
  disconnect(record: WindowRecord | null, reason: ByeReason, root?: string): void {
    const meant = (r: WindowRecord | null, p: string): boolean => (record ? r === record : root !== undefined && projectKey(p) === projectKey(root));
    for (const c of this.#conns.values()) {
      if (!meant(c.record, c.root)) continue;
      c.sideBar = null; // the listeners are told below, once
      this.#bye(c, reason);
    }
    // a ticket not yet used goes with the answer: its server is not to connect either
    for (const [t, made] of this.#tickets) if (meant(made.record, made.project)) this.#tickets.delete(t);
    for (const f of this.#disconnected) f(record, root);
  }

  async #follow(s: Readonly<UserSettings>): Promise<void> {
    const on = assistantConnects(s) && !this.#stopped;
    if (!on) {
      if (this.#server || this.#status.state !== 'off') this.#close('turned-off');
      this.#setStatus({ state: 'off' });
      return;
    }
    if (this.#server || this.#starting) return this.#starting ?? undefined;
    this.#starting = this.#listen().finally(() => (this.#starting = null));
    return this.#starting;
  }

  async #listen(): Promise<void> {
    const unix = this.#platform !== 'win32';
    const dir = path.dirname(this.endpointFile);
    if (unix && Buffer.byteLength(this.socketPath) > SOCKET_PATH_MAX) {
      this.#setStatus({ state: 'unavailable', why: `the data folder’s path is too long for a socket (${this.socketPath})` });
      this.#o.log(`assistant: ${this.words()}`);
      return;
    }
    try {
      prepareSocketDir(dir, this.#platform, { home: this.#o.home ?? os.homedir(), userData: this.#o.userData });
      // a TeXforge that did not quit cleanly left its file (and socket); one that still answers is listening
      if (!(await this.#clearPrevious())) {
        this.#setStatus({ state: 'unavailable', why: 'another TeXforge is listening with this data folder' });
        return;
      }
    } catch (e) {
      this.#setStatus({ state: 'unavailable', why: e instanceof SocketRefused ? e.message : `the assistant’s folder cannot be made (${(e as Error).message})` });
      this.#o.log(`assistant: ${this.words()}`);
      return;
    }
    const key = newKey();
    let server: net.Server | null = null;
    let endpoint = '';
    let lastError: Error | null = null;
    // Windows: a fresh random name each time; one already in use (made by someone else first) is
    // an error from libuv (FILE_FLAG_FIRST_PIPE_INSTANCE), and another name is tried
    for (let attempt = 0; attempt < (unix ? 1 : PIPE_TRIES) && !server; attempt++) {
      endpoint = unix ? this.socketPath : newPipeName();
      const s = net.createServer((socket) => this.#accept(socket));
      // The socket is made with the process's umask, and set to 0600 at once after: nobody else
      // can reach it meanwhile, since its folder is the user's own, mode 0700 (prepareSocketDir).
      // The umask is not changed for it: that is process-wide, and would apply to whatever any
      // other code in main creates while `listen` is awaited.
      try {
        await new Promise<void>((resolve, reject) => {
          s.once('error', reject);
          s.listen(endpoint, () => {
            s.off('error', reject);
            resolve();
          });
        });
        server = s;
      } catch (e) {
        lastError = e as Error;
        if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') break;
        this.#o.log(`assistant: ${endpoint} is in use; another name`);
      }
    }
    if (!server) {
      this.#setStatus({ state: 'unavailable', why: `cannot listen (${lastError?.message ?? 'unknown'})` });
      this.#o.log(`assistant: ${this.words()}`);
      return;
    }
    try {
      if (unix) fs.chmodSync(endpoint, 0o600);
      writeEndpoint(this.endpointFile, { endpoint, key: key.toString('hex'), pid: process.pid, version: ENDPOINT_VERSION });
    } catch (e) {
      server.close();
      if (unix) removeSocket(endpoint);
      this.#setStatus({ state: 'unavailable', why: `the endpoint file cannot be written (${(e as Error).message})` });
      this.#o.log(`assistant: ${this.words()}`);
      return;
    }
    server.on('error', (e) => this.#o.log(`assistant: ${e.message}`));
    this.#server = server;
    this.#key = key;
    // turned off, or quitting, while it was starting
    if (!assistantConnects(this.#o.settings.get()) || this.#stopped) {
      this.#close('turned-off');
      return;
    }
    this.#setStatus({ state: 'listening', endpoint });
    this.#o.log(`assistant: listening on ${endpoint}`);
  }

  /**
   * The previous listener's file and socket go, unless it is still listening (false then). It is
   * if it proves the key its endpoint file holds (the handshake, as the MCP server makes it):
   * something else answering at its endpoint is not it. On Windows that may be a pipe another
   * account made with the old name (pipe names are open to all), and it is left: main listens on
   * a fresh name anyway. On macOS and Linux the socket's path is fixed, in a folder only the user
   * can enter, and a socket there that still answers is left too (`clearStale`).
   */
  async #clearPrevious(): Promise<boolean> {
    let text: string | null = null;
    try {
      text = fs.readFileSync(this.endpointFile, 'utf8');
    } catch {
      // none
    }
    const before = text === null ? null : parseEndpoint(text, this.#platform, this.socketPath);
    if (before && (await endpointProves(before.endpoint, before.key))) return false;
    if (this.#platform !== 'win32' && !(await clearStale(this.socketPath))) return false;
    if (text !== null) fs.rmSync(this.endpointFile, { force: true });
    return true;
  }

  #close(reason: ByeReason): void {
    for (const c of [...this.#conns.values()]) this.#bye(c, reason);
    if (this.#server) {
      this.#server.close();
      this.#server = null;
      if (this.#key) removeEndpoint(this.endpointFile, this.#key.toString('hex'));
      if (this.#platform !== 'win32') removeSocket(this.socketPath);
      this.#key = null;
    }
  }

  // ---------------------------------------------------------------- a connection

  #accept(socket: net.Socket): void {
    // too many failed handshakes lately: nothing is said (auth.ts AuthLimiter)
    if (this.#limiter.locked() || !this.#key) {
      socket.destroy();
      return;
    }
    // too many waiting to prove themselves (each holds a little for AUTH_MS): no more until some have
    let pending = 0;
    for (const c of this.#conns.values()) if (c.state === 'auth') pending++;
    if (pending >= LIVE_MAX_PENDING) {
      socket.destroy();
      if (Date.now() - this.#pendingLogged > 60_000) {
        this.#pendingLogged = Date.now();
        this.#o.log(`assistant: ${LIVE_MAX_PENDING} connections are waiting to prove themselves; more are closed until they have`);
      }
      return;
    }
    const key = this.#key;
    const conn: Conn = { id: ++this.#next, socket, state: 'auth', clientNonce: null, serverNonce: null, early: 0, record: null, root: '', client: 'An AI assistant', sideBar: null, inFlight: new Set(), bad: 0, stall: null };
    this.#conns.set(conn.id, conn);
    const auth = setTimeout(() => conn.state === 'auth' && this.#authFailed(conn, 'did not prove itself in time'), this.#o.authMs ?? AUTH_MS);
    const hello = setTimeout(() => conn.state === 'project' && this.#refuse(conn, 'protocol', 'No project message came.'), LIVE_HELLO_MS);
    const reader = new LineReader(
      (line) => this.#line(conn, line, key),
      () => (conn.state === 'auth' ? this.#authFailed(conn, 'sent too much') : this.#refuse(conn, 'protocol', 'A message was too long.')),
      LIVE_MAX_IN,
    );
    socket.on('data', (chunk: Buffer) => {
      if (conn.state === 'auth' && (conn.early += chunk.length) > AUTH_MAX_BYTES) return this.#authFailed(conn, 'sent too much');
      reader.push(chunk);
    });
    const gone = (): void => {
      clearTimeout(auth);
      clearTimeout(hello);
      this.#gone(conn);
    };
    socket.on('close', gone);
    socket.on('error', gone);
  }

  /**
   * The handshake (auth.ts): the client's hello with its nonce, main's nonce and proof, the
   * client's proof. Nothing else is said before it passes; a failure closes without a word.
   */
  #handshake(conn: Conn, raw: unknown, key: Buffer): void {
    if (!conn.clientNonce) {
      const cn = checkAuthHello(raw, LIVE_PROTOCOL);
      if (!cn) return this.#authFailed(conn, 'sent no valid hello');
      const sn = newNonce();
      conn.clientNonce = cn;
      conn.serverNonce = sn;
      this.#send(conn, JSON.stringify({ type: 'challenge', nonce: sn.toString('hex'), proof: serverProof(key, cn, sn).toString('hex') }));
      return;
    }
    if (!checkClientProof(raw, key, conn.serverNonce!, conn.clientNonce)) return this.#authFailed(conn, 'gave a wrong proof');
    conn.state = 'project';
    this.#send(conn, JSON.stringify({ type: 'authenticated' }));
  }

  #authFailed(conn: Conn, what: string): void {
    if (conn.state !== 'auth') return;
    if (this.#limiter.fail()) this.#o.log('assistant: too many failed handshakes in a minute; not answering for a minute');
    else this.#o.log(`assistant: a connection ${what}; closed`);
    conn.state = 'closed';
    this.#conns.delete(conn.id);
    conn.socket.destroy();
  }

  #line(conn: Conn, line: string, key: Buffer): void {
    if (conn.state === 'closed') return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      raw = null;
    }
    if (conn.state === 'auth') return this.#handshake(conn, raw, key);
    if (conn.state === 'project') {
      const h = checkProject(raw);
      if (!h.ok) return this.#refuse(conn, 'protocol', `Refused: ${h.message}.`);
      conn.state = 'asking';
      void this.#hello(conn, h.value);
      return;
    }
    if (conn.state === 'asking') return this.#refuse(conn, 'protocol', 'A request came before the answer to the project message.');
    if ((raw as { type?: unknown } | null)?.type === 'bye') return this.#end(conn);
    const r = checkLiveRequest(raw);
    if (!r.ok) {
      if (++conn.bad > MAX_BAD) return this.#bye(conn, 'protocol');
      if (r.id !== undefined) this.#write(conn, { type: 'answer', id: r.id, ok: false, error: `Invalid request: ${r.message}.` });
      return;
    }
    void this.#request(conn, r.value);
  }

  async #hello(conn: Conn, h: LiveProject): Promise<void> {
    let root: string;
    try {
      root = fs.realpathSync.native(h.root);
    } catch {
      return this.#refuse(conn, 'no-window', 'TeXforge has no window open on this project folder.');
    }
    const record = this.#windowOf(root);
    if (!record?.project) return this.#refuse(conn, 'no-window', `TeXforge has no window open on ${root}. Open the project in TeXforge to work in its window.`);
    conn.root = root;
    // The side bar's server shows its ticket. A connection refused for another reason leaves it
    // good: the server asks again at its next call, and is to hear that reason again.
    let ticket: Ticket | undefined;
    const noTicket = 'TeXforge did not accept the AI side bar’s ticket: it is wrong, was used already, or is for another window.';
    if (h.ticket === undefined) {
      // only a ticket makes a connection the side bar's, not a name that says so
      conn.client = h.client.name.toLowerCase() === SIDE_BAR_NAME.toLowerCase() ? 'An AI assistant' : h.client.name;
    } else {
      ticket = this.#tickets.get(h.ticket);
      const waiting = !!ticket?.by && ticket.by.state !== 'closed';
      // (the key of a window's earlier project never matches: #windowsChanged has taken those back)
      if (!ticket || waiting || ticket.record !== record || ticket.project !== projectKey(root)) {
        if (!waiting) this.#tickets.delete(h.ticket); // shown for another window: gone
        return this.#refuse(conn, 'ticket', noTicket);
      }
      ticket.by = conn;
      conn.client = SIDE_BAR_NAME;
    }
    const answer = await this.#consent(record, root, ticket ? SIDE_BAR_NAME : h.client.name, !!ticket);
    if (conn.state === 'closed') return;
    if (!this.#server) return this.#refuse(conn, 'turned-off', 'The connection to assistants was turned off in TeXforge’s settings.');
    if (answer === null) return this.#refuse(conn, 'no-window', 'The project’s window closed before the user answered.');
    if (answer !== 'allow') return this.#refuse(conn, 'denied', 'The user chose Don’t Allow for this project. They can withdraw that answer in TeXforge (Project → Project Settings…, Programs and Files), and TeXforge will ask again.');
    const now = this.#windowOf(root);
    if (!now?.project || (ticket && now !== record)) return this.#refuse(conn, 'no-window', 'The project’s window has closed.');
    if (ticket) {
      // taken back while the question was up
      if (this.#tickets.get(h.ticket!) !== ticket) return this.#refuse(conn, 'ticket', noTicket);
      this.#tickets.delete(h.ticket!);
      conn.sideBar = now;
    }
    conn.record = now;
    conn.state = 'live';
    this.#watch(now);
    this.#write(conn, { type: 'welcome', protocol: LIVE_PROTOCOL, project: now.project.name, review: this.#reviewIn(now) });
    this.#o.log(`assistant: ${conn.client} connected to ${now.project.name}`);
    this.#tell(now);
  }

  /**
   * The project's answer, asked in main's dialog the first time, whoever asks: an assistant that
   * connects, or the side bar before its first message. One question at a time for a project,
   * and one answer for all who wait for it. Null: the window closed while asking.
   */
  #consent(record: WindowRecord, root: string, client: string, sideBar: boolean): Promise<AssistantAnswer | null> {
    const kept = this.#o.grants.answer(root);
    if (kept !== null) return Promise.resolve(kept);
    const key = projectKey(root);
    let q = this.#asking.get(key);
    if (!q) {
      q = askConsent(this.#o.headless, record.win, record.project!.name, client, this.#reviewIn(record), sideBar)
        .then((a) => {
          // no answer (the window closed while asking): nothing is kept, and the next assistant is asked
          if (a === null) return null;
          try {
            this.#o.grants.set(root, a, client);
          } catch (e) {
            this.#o.log(`assistant: ${(e as Error).message}`);
            return 'deny' as const;
          }
          return a;
        })
        .finally(() => this.#asking.delete(key));
      this.#asking.set(key, q);
    }
    return q;
  }

  #windowOf(root: string): WindowRecord | null {
    const key = projectKey(root);
    return this.#o.windows.all().find((r) => r.project && !r.win.isDestroyed() && projectKey(r.project.root) === key) ?? null;
  }

  /**
   * Whether the window shows an assistant's edits for review first: the user's setting, and always
   * in a project allowed to run programs installed on the computer, since the window typesets its
   * buffers with the project's own permissions (stage A's server never runs them). Read at each
   * request: the project's grant may change while an assistant is connected.
   */
  #reviewIn(record: WindowRecord): boolean {
    return this.#o.settings.get().assistant.reviewEdits || record.project?.build?.nativePrograms === true;
  }

  /** A window's page loaded again: it is told who is connected. */
  #watch(record: WindowRecord): void {
    if (this.#watched.has(record)) return;
    this.#watched.add(record);
    record.win.webContents.on('did-finish-load', () => this.#tell(record));
  }

  #tell(record: WindowRecord): void {
    this.#o.windows.send(record, 'assistant-state', { clients: this.clientsOf(record) });
  }

  async #request(conn: Conn, r: LiveRequest): Promise<void> {
    const record = conn.record;
    if (!record || record.win.isDestroyed() || !record.project) return this.#bye(conn, 'window-closed');
    if (conn.inFlight.size >= LIVE_MAX_IN_FLIGHT) return this.#write(conn, { type: 'answer', id: r.id, ok: false, error: `More than ${LIVE_MAX_IN_FLIGHT} requests at once.` });
    const { type: _t, id, ...op } = r;
    // the side bar's connection serves the answer that runs: none, and nothing reaches the window
    const answer = conn.sideBar ? this.#answerIn(record) : null;
    if (conn.sideBar && !answer) return this.#write(conn, { type: 'answer', id, ok: false, error: 'Stopped by the user.' });
    if (op.op === 'open') {
      // shown as File → Open shows it, at the line; the path checked inside the project by real path
      try {
        const abs = await resolveInside(record.project.root, op.file, { links: 'confine' });
        if (!(await fs.promises.stat(abs)).isFile()) throw new Error('not a file');
        this.#o.windows.send(record, 'reveal-file', { file: toFileId(record.project.root, abs), line: op.line ?? 1 });
        return this.#write(conn, { type: 'answer', id, ok: true, result: { asked: true } });
      } catch {
        return this.#write(conn, { type: 'answer', id, ok: false, error: `${op.file} is not a file of the project.` });
      }
    }
    const nonce = `${conn.id}:${++this.#nonce}`;
    const wait = ('timeoutMs' in op && op.timeoutMs !== undefined ? op.timeoutMs : ANSWER_DEFAULT_MS) + ANSWER_GRACE_MS;
    const timer = setTimeout(() => this.#settle(nonce, { ok: false, error: 'The window did not answer in time.' }), wait);
    conn.inFlight.add(nonce);
    this.#waiting.set(nonce, { conn, id, record, timer, ...(answer ? { turn: answer.turn } : {}) });
    this.#o.windows.send(record, 'assistant-request', { ...op, nonce, review: this.#reviewIn(record), ...(answer ? { sideBar: { turn: answer.turn, own: answer.own } } : {}) });
  }

  #settle(nonce: string, a: WindowAnswer): void {
    const w = this.#waiting.get(nonce);
    if (!w) return;
    this.#waiting.delete(nonce);
    clearTimeout(w.timer);
    w.conn.inFlight.delete(nonce);
    // the side bar is told of its edit even when the call that asked for it is over
    const edit = w.turn !== undefined && a.ok ? editMade(a.result) : null;
    if (edit) for (const f of this.#edits) f(w.record, w.turn!, edit);
    if (w.conn.state !== 'live') return;
    this.#write(w.conn, a.ok ? { type: 'answer', id: w.id, ok: true, result: a.result } : { type: 'answer', id: w.id, ok: false, error: a.error });
  }

  #windowsChanged(): void {
    const gone = (r: WindowRecord, project: string): boolean => r.win.isDestroyed() || !this.#o.windows.all().includes(r) || !r.project || projectKey(r.project.root) !== project;
    for (const c of this.#conns.values()) {
      if (c.state !== 'live' || !c.record) continue;
      if (gone(c.record, projectKey(c.root))) this.#bye(c, 'window-closed');
    }
    for (const [t, made] of this.#tickets) if (gone(made.record, made.project)) this.#tickets.delete(t);
  }

  #write(conn: Conn, m: LiveReply): void {
    if (conn.state === 'closed' || conn.socket.destroyed) return;
    let line = liveStringify(m);
    if (line.length > LIVE_MAX_OUT && m.type === 'answer') line = liveStringify({ type: 'answer', id: m.id, ok: false, error: 'The answer is too large.' });
    this.#send(conn, line);
  }

  /**
   * One line to the assistant, within what may wait for it: over `LIVE_OUT_HIGH` waiting, no more
   * of its requests are read until it has read the answers (so it cannot make more), and if it
   * reads none for `LIVE_STALL_MS`, or more than `LIVE_MAX_QUEUED` would wait, it is closed.
   */
  #send(conn: Conn, line: string): void {
    const s = conn.socket;
    if (s.destroyed) return;
    if (s.writableLength + line.length + 1 > LIVE_MAX_QUEUED) return this.#notReading(conn);
    s.write(`${line}\n`);
    if (s.writableLength <= LIVE_OUT_HIGH || conn.stall) return;
    s.pause();
    conn.stall = setTimeout(() => this.#notReading(conn), this.#o.stallMs ?? LIVE_STALL_MS);
    s.once('drain', () => {
      if (conn.stall) clearTimeout(conn.stall);
      conn.stall = null;
      if (conn.state !== 'closed' && !s.destroyed) s.resume();
    });
  }

  /** The assistant does not read its answers: closed, without a word (it would not read it). */
  #notReading(conn: Conn): void {
    if (conn.state === 'closed') return;
    this.#o.log(`assistant: ${conn.state === 'live' ? conn.client : 'a connection'} did not read its answers; closed`);
    conn.socket.destroy();
    this.#lost(conn);
    this.#gone(conn);
  }

  #refuse(conn: Conn, reason: RefusedReason, message: string): void {
    this.#write(conn, { type: 'refused', reason, message });
    this.#end(conn);
  }

  #bye(conn: Conn, reason: ByeReason): void {
    const words: Record<ByeReason, string> = {
      disconnected: 'The user pressed Disconnect in TeXforge’s window, which also withdrew this project’s permission: TeXforge will ask the user again next time.',
      'turned-off': 'The connection to assistants was turned off in TeXforge’s settings.',
      'window-closed': 'The project’s window in TeXforge closed.',
      quit: 'TeXforge quit.',
      withdrawn: 'The user withdrew this project’s permission in TeXforge.',
      protocol: 'Too many invalid requests.',
    };
    if (conn.state === 'live') this.#write(conn, { type: 'bye', reason, message: words[reason] });
    this.#lost(conn);
    this.#end(conn);
  }

  #end(conn: Conn): void {
    if (conn.state === 'closed') return;
    conn.socket.end();
    // a client that does not close its side is closed a moment later
    setTimeout(() => conn.socket.destroy(), 1000).unref();
    this.#gone(conn);
  }

  #gone(conn: Conn): void {
    if (conn.state === 'closed') return;
    const was = conn.state;
    conn.state = 'closed';
    if (conn.stall) clearTimeout(conn.stall);
    conn.stall = null;
    this.#conns.delete(conn.id);
    for (const n of conn.inFlight) {
      const w = this.#waiting.get(n);
      if (w) clearTimeout(w.timer);
      this.#waiting.delete(n);
    }
    conn.inFlight.clear();
    if (was === 'live' && conn.record) {
      this.#o.log(`assistant: ${conn.client} disconnected`);
      this.#tell(conn.record);
    }
  }
}
