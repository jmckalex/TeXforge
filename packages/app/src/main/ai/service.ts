/**
 * The AI side bar's side of main (docs/27-ai-side-bar.md): `window.texforge.ai`
 * (shared/ai-api.ts). A message starts a turn of the window's conversation with the kind of model
 * in Settings. What the model says and which tools it calls go back to the window as `ai` events,
 * and the window, which has the text and the editor, carries the calls out and answers.
 *
 * Main checks all that a window says. One answer runs at a time in each window. Stop, a new
 * message, a reload, closing the window and another project end it; the last three also drop the
 * window's conversation, of which it has one: a message with a new ID drops the one before. Main
 * keeps its words, so that another kind of model, a server at another address or a new process of
 * Claude Code can be told what was said. Nothing of a document is sent before a message. No server
 * is asked and no program started before a message, the model menu or Check, but for one quiet look:
 * while Claude Code answers, the side bar or its part of Settings shown has it name its models'
 * versions (look). Quitting waits until Claude Code's processes have ended.
 */

import { rmdirSync } from 'node:fs';
import path from 'node:path';

import { app, ipcMain, session, type IpcMainEvent, type IpcMainInvokeEvent, type Session } from 'electron';

import { AI_INVOKE, AI_LIMITS, AI_SEND, type AiBackendEntry, type AiBackendId, type AiContext, type AiEvent, type AiMessage, type AiState, type AiToolName, type AiToolResult } from '../../shared/ai-api.ts';
import { entryName } from '../../shared/ai-backends.ts';
import type { AiEffort } from '../../shared/ai-effort.ts';
import type { AiToolAnswer } from '../../shared/ai-tool-set.ts';
import { AI_TOOLS } from '../../shared/ai-tools.ts';
import { holdQuit } from '../quit-hold.ts';
import type { UserSettingsStore } from '../settings.ts';
import type { WindowManager, WindowRecord } from '../windows.ts';
import { checkAddress } from './address.ts';
import { createAnthropicBackend } from './anthropic.ts';
import { AiError, type AiBackend } from './backend.ts';
import { serverAddress } from './backend-list.ts';
import { createClaudeBackend, type ClaudeBackend } from './claude-code.ts';
import { knownRows } from './claude-models.ts';
import type { KeyStore } from './key-store.ts';
import { linkToWindow } from './live-mcp.ts';
import { readOmlx } from './omlx.ts';
import { createOpenAiBackend } from './openai.ts';
import { FAILED, STOPPED_BY_USER, Transcript, withContext } from './prompt.ts';

export interface AiService {
  /** What the model menu, and Settings' Check, show for an entry of the list: asks its server, or starts Claude Code. */
  state(backend: AiBackendId): Promise<AiState>;
  /**
   * The side bar or the Settings part is shown: with Claude Code chosen, has its models named with
   * their versions, once for each program and quietly; nothing with a model server.
   */
  look(): void;
  /** A server's key changed: the backends that send with it are thrown away. */
  keyChanged(address: string): void;
  /** Stop every answer and end every process of the models. */
  dispose(): void;
}

/** A tool call that the window has not answered by then gets an error. */
export const TOOL_TIMEOUT_MS = 60_000;
/** The least time between two pieces of an answer's text: at most about 30 events a second. */
const TEXT_GAP_MS = 33;
/** The longest quitting waits for Claude Code's processes (its backend kills them after 5 s). */
const QUIT_MS = 6000;
/** The model server's own session: in memory, without cookies. */
const PARTITION = 'texforge-ai';
/** What an entry that is not in Settings' list any more says. */
const REMOVED = 'This backend was removed from the list in Settings.';

const STOPPED: AiToolResult = { ok: false, text: STOPPED_BY_USER };
const LATE: AiToolResult = { ok: false, text: 'TeXforge did not answer within 60 seconds, so it is not known whether this was done; read the file before you try again.' };
const UNREADABLE: AiToolResult = { ok: false, text: 'TeXforge’s answer could not be read, so it is not known whether this was done; read the file before you try again.' };
/** A window's result of a tool, as the models' backends take it. */
const answerOf = ({ ok, text }: AiToolResult): AiToolAnswer => ({ ok, content: [{ type: 'text', text }] });

// ---------------------------------------------------------------- what a window sends

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A turn's or a conversation's ID (the window makes them with crypto.randomUUID()). */
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isTextOrNull = (v: unknown, max: number): v is string | null => v === null || isText(v, max);
const isWhole = (v: unknown, least: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= least;

/** The editor's state a message carries, rebuilt field by field; null if it is not one. */
function readContext(raw: unknown): AiContext | null {
  if (!isObj(raw)) return null;
  const { file, line, column, selection, around, section, openFiles, mainFile, engine, errors } = raw;
  if (!isTextOrNull(file, AI_LIMITS.path) || !isWhole(line, 1) || !isWhole(column, 1) || !isText(around, AI_LIMITS.around)) return null;
  if (!isTextOrNull(section, AI_LIMITS.section) || !isTextOrNull(mainFile, AI_LIMITS.path) || !isText(engine, AI_LIMITS.path) || !isWhole(errors, 0)) return null;
  if (!Array.isArray(openFiles) || openFiles.length > AI_LIMITS.openFiles || !openFiles.every((f) => isText(f, AI_LIMITS.path))) return null;
  let selected: AiContext['selection'] = null;
  if (selection !== null) {
    if (!isObj(selection)) return null;
    const { fromLine, toLine, text } = selection;
    if (!isWhole(fromLine, 1) || !isWhole(toLine, fromLine) || !isText(text, AI_LIMITS.selection)) return null;
    selected = { fromLine, toLine, text };
  }
  return { file, line, column, selection: selected, around, section, openFiles: [...(openFiles as string[])], mainFile, engine, errors };
}

/** A message; its text may still be too long, which the user is told. */
function readMessage(raw: unknown): AiMessage | null {
  if (!isObj(raw)) return null;
  const { turn, conversation, text, style } = raw;
  if (!isId(turn) || !isId(conversation) || typeof text !== 'string' || (style !== null && style !== 'apa7')) return null;
  const context = readContext(raw['context']);
  return context && { turn, conversation, text, context, style };
}

/** The window's answer to a tool call; null if it is not one. */
function readResult(raw: unknown): AiToolResult | null {
  if (!isObj(raw)) return null;
  const { ok, text, edit } = raw;
  if (typeof ok !== 'boolean' || !isText(text, AI_LIMITS.result)) return null;
  if (edit === undefined) return { ok, text };
  if (!isObj(edit)) return null;
  const { file, fromLine, toLine } = edit;
  if (!isText(file, AI_LIMITS.path) || !isWhole(fromLine, 1) || !isWhole(toLine, fromLine)) return null;
  return { ok, text, edit: { file, fromLine, toLine } };
}

// ---------------------------------------------------------------- what a window is sent

/** A turn's events on their way to its window: text that arrives in small pieces is joined. */
class Outgoing {
  readonly #turn: string;
  readonly #send: (event: AiEvent) => void;
  #text = '';
  #sentAt = -Infinity;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #thinking = false;

  constructor(turn: string, send: (event: AiEvent) => void) {
    this.#turn = turn;
    this.#send = send;
  }

  text(words: string): void {
    this.#text += words;
    if (this.#timer !== null || this.#text === '') return;
    const wait = this.#sentAt + TEXT_GAP_MS - Date.now();
    if (wait <= 0) this.#flush();
    else this.#timer = setTimeout(() => this.#flush(), wait);
  }

  /** Said once until a word or a call comes: a reasoning model sends many of these. */
  thinking(): void {
    this.#flush();
    if (this.#thinking) return;
    this.#thinking = true;
    this.#send({ type: 'thinking', turn: this.#turn });
  }

  /** Any other event, after the text that came before it. */
  event(event: AiEvent): void {
    this.#flush();
    this.#thinking = false;
    this.#send(event);
  }

  #flush(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#text === '') return;
    const text = this.#text;
    this.#text = '';
    this.#sentAt = Date.now();
    this.#thinking = false;
    this.#send({ type: 'text', turn: this.#turn, text });
  }
}

// ---------------------------------------------------------------- the service

/** An answer that is running. */
interface Turn {
  window: number;
  id: string;
  /** Its conversation, as the backends know it, and the words said in it. */
  conversation: string;
  words: Transcript;
  stop: AbortController;
  /** The tool calls the model waits for, by ID. */
  calls: Map<string, (result: AiToolResult) => void>;
  out: Outgoing;
  /** Whether the model has said a word or called a tool. */
  answered: boolean;
}

/** A tool call that a window was sent and has not answered. */
interface Sent {
  window: number;
  turn: string;
  words: Transcript;
  /** Gives the model the result; only the first one counts. */
  answer: (result: AiToolResult) => void;
}

/** A window's conversation (it has one): its project, who was asked last, and what was said. */
interface Conversation {
  /** The project it is about. */
  root: string;
  /** Its ID for the backends: the window's and its own. */
  id: string;
  backend: AiBackend;
  /** The origin of the server that was asked last; '' if none was. */
  origin: string;
  words: Transcript;
}

export function registerAi(o: {
  windows: WindowManager;
  settings: UserSettingsStore;
  keys: KeyStore;
  version: string;
  /** The Settings window, at its AI Side Bar part (main.ts). */
  openSettings?: () => void;
  /** Claude Code's models have other names now: for the Settings window, if it is open. */
  modelsChanged?: () => void;
}): AiService {
  const { windows, settings, keys } = o;
  const running = new Map<number, Turn>();
  const told = new Map<number, Conversation>();
  const watched = new WeakSet<WindowRecord>();
  /** By call ID. */
  const sent = new Map<string, Sent>();
  let calls = 0;

  // ------------------------------------------------ the model servers

  /** The origins of the running answers and of the requests being made, counted: the session asks no other. */
  const inUse = new Map<string, number>();
  let net: Session | null = null;

  /** Lets the session reach `origin` until the function that this returns is called. */
  function use(origin: string): () => void {
    inUse.set(origin, (inUse.get(origin) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const others = inUse.get(origin)! - 1;
      if (others > 0) inUse.set(origin, others);
      else inUse.delete(origin);
    };
  }

  /** An entry of Settings' list of backends, as it is now. */
  const listed = (id: AiBackendId): AiBackendEntry | undefined => settings.get().ai.backends.find((b) => b.id === id);

  /** Where an entry's next message goes, and with which key: read anew for each message. */
  function server(id: AiBackendId): { address: string; key: string; model: string; omlx: boolean } {
    const entry = listed(id);
    if (!entry) throw new AiError(REMOVED);
    let address = serverAddress(entry);
    let key = '';
    if (entry.omlx) {
      const omlx = readOmlx();
      if (!omlx) throw new AiError('oMLX is not set up on this Mac. Turn it off in Settings, or add your server there as an OpenAI endpoint.');
      ({ address, key } = omlx);
    } else {
      const checked = checkAddress(address);
      if (checked.ok) key = keys.get(checked.address);
    }
    return { address, key, model: settings.get().ai.models[id] ?? '', omlx: entry.omlx };
  }

  /** The origin of the server that the next message to an entry goes to; '' if none is set up. */
  function nextOrigin(entry: AiBackendEntry): string {
    const checked = checkAddress(entry.omlx ? (readOmlx()?.address ?? '') : serverAddress(entry));
    return checked.ok ? new URL(checked.address).origin : '';
  }

  function netSession(): Session {
    if (net) return net;
    net = session.fromPartition(PARTITION, { cache: false });
    net.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    net.setPermissionCheckHandler(() => false);
    net.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !inUse.has(URL.parse(details.url)?.origin ?? '') }));
    return net;
  }

  // Chromium's network stack, not Node's fetch, which gives up after 300 s without data
  const fetchFromServer = (input: string, init?: RequestInit): Promise<Response> => netSession().fetch(input, { ...init, credentials: 'omit' });

  // ------------------------------------------------ the backends

  // the temporary folder, so that none of the user's AGENTS.md files lies above it
  const workDir = path.join(app.getPath('temp'), 'texforge-claude');
  // nc on a Mac, else the app's own binary with --connect (live-mcp.ts, mcp-mode.ts)
  const link = linkToWindow({ platform: process.platform, app: { command: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()] } });

  /** The backends made, by their entry's ID, each with where its text went when it was made. */
  const made = new Map<AiBackendId, { backend: AiBackend; to: string }>();
  /** Claude Code's backends thrown away whose processes have not ended: quitting waits for them too. */
  const ending = new Set<ClaudeBackend>();
  const claudes = (): ClaudeBackend[] => [...ending, ...[...made.values()].flatMap(({ backend }) => (backend.id === 'claude-code' ? [backend as ClaudeBackend] : []))];
  /** Claude Code as quitting waits for it. */
  const claude = { busy: (): boolean => claudes().some((c) => c.busy()), ended: (): Promise<unknown> => Promise.all(claudes().map((c) => c.ended())) };

  /** Where an entry's text goes; an entry that sends elsewhere now needs a new backend. */
  const goesTo = ({ kind, address, omlx }: AiBackendEntry): string => `${kind}\n${omlx ? 'omlx' : address}`;

  /** A new backend for an entry: nothing is read, sent or started until it is asked. */
  function make(entry: AiBackendEntry): AiBackend {
    const { id, kind } = entry;
    if (kind === 'claude-code') {
      return createClaudeBackend({
        link,
        workDir,
        version: o.version,
        config: () => ({ path: listed(id)?.path ?? '', model: settings.get().ai.models[id] ?? '', effort: settings.get().ai.efforts[id] ?? '' }),
        projects: () => windows.all().flatMap((r) => (r.project ? [r.project.root] : [])),
        // the program has listed its models: every window names them with their versions now
        modelsChanged: () => {
          windows.broadcast('claude-models', knownRows(settings.get().ai.models[id] ?? ''));
          o.modelsChanged?.();
        },
      });
    }
    const fetch = fetchFromServer as typeof globalThis.fetch;
    if (kind === 'openai') return createOpenAiBackend({ id, fetch, config: () => server(id), use });
    const config = (): { address: string; key: string; model: string; effort: AiEffort | '' } => {
      const { address, key, model } = server(id);
      return { address, key, model, effort: settings.get().ai.efforts[id] ?? '' };
    };
    return createAnthropicBackend({ id, fetch, config, use });
  }

  /** The entry's backend, made at its first use. */
  function backendOf(entry: AiBackendEntry): AiBackend {
    const to = goesTo(entry);
    const had = made.get(entry.id);
    if (had?.to === to) return had.backend;
    throwAway(entry.id);
    const backend = make(entry);
    made.set(entry.id, { backend, to });
    return backend;
  }

  /** Ends a backend; Claude Code's processes are waited for when TeXforge quits. */
  function dismiss(backend: AiBackend): void {
    backend.dispose();
    if (backend.id !== 'claude-code') return;
    const ended = backend as ClaudeBackend;
    if (!ended.busy()) return;
    ending.add(ended);
    void ended.ended().then(() => ending.delete(ended));
  }

  /** The entry's backend goes, and an answer of it that is running stops. */
  function throwAway(id: AiBackendId): void {
    const had = made.get(id);
    if (!had) return;
    made.delete(id);
    for (const window of [...running.keys()]) if (told.get(window)?.backend === had.backend) stop(window);
    dismiss(had.backend);
  }

  // an entry that is gone, turned off or sends elsewhere now loses its backend (a new key: keyChanged)
  settings.onChange(() => {
    for (const [id, { to }] of [...made]) {
      const entry = listed(id);
      if (!entry?.on || goesTo(entry) !== to) throwAway(id);
    }
  });

  function keyChanged(address: string): void {
    for (const id of [...made.keys()]) {
      const entry = listed(id);
      if (address && entry && serverAddress(entry) === address) throwAway(id);
    }
  }

  /** Answers a message with why nobody does: none is chosen, or the chosen one is off. */
  const nobody = (why: string): AiBackend => ({ id: '', state: async () => ({ backend: '', ready: false, message: why }), run: () => Promise.reject(new AiError(why)), forget: () => undefined, dispose: () => undefined });

  /** Who answers the next message: the backend, its server's origin ('' for Claude Code) and the model. */
  function chosen(): { backend: AiBackend; origin: string; model: string } {
    const { ai } = settings.get();
    const entry = listed(ai.backend);
    if (!entry?.on) {
      const why = entry ? `${entryName(entry)} is turned off in Settings. Choose another model in the menu at the top of the side bar.` : 'Choose a model first, in the menu at the top of the side bar.';
      return { backend: nobody(why), origin: '', model: '' };
    }
    return { backend: backendOf(entry), origin: entry.kind === 'claude-code' ? '' : nextOrigin(entry), model: ai.models[entry.id] ?? '' };
  }

  // ------------------------------------------------ a turn

  const live = (turn: Turn): boolean => running.get(turn.window) === turn;

  /** Stop the window's answer, if one is running. */
  function stop(window: number): void {
    const turn = running.get(window);
    if (!turn) return;
    running.delete(window);
    turn.words.ended(STOPPED_BY_USER);
    turn.stop.abort();
    for (const answer of [...turn.calls.values()]) answer(STOPPED);
    turn.out.event({ type: 'end', turn: turn.id, how: 'stopped' });
  }

  /** The answer is over, in the words of its backend. */
  function finish(turn: Turn, event: AiEvent): void {
    if (!live(turn)) return;
    running.delete(turn.window);
    // marked in the conversation's words: an answer that failed, or ended without a word or a call
    if (event.type === 'error' || !turn.answered) turn.words.ended(FAILED);
    for (const answer of [...turn.calls.values()]) answer(STOPPED);
    turn.out.event(event);
  }

  /** A tool call of the model: the window carries it out. */
  function ask(turn: Turn, name: AiToolName, args: Record<string, unknown>): Promise<AiToolResult> {
    if (!live(turn)) return Promise.resolve(STOPPED);
    const id = `call-${++calls}`;
    turn.answered = true;
    return new Promise((resolve) => {
      const timer = setTimeout(() => answer(LATE), TOOL_TIMEOUT_MS);
      const answer = (result: AiToolResult): void => {
        clearTimeout(timer);
        turn.calls.delete(id);
        resolve(result);
      };
      turn.calls.set(id, answer);
      sent.set(id, { window: turn.window, turn: turn.id, words: turn.words, answer });
      turn.words.pause();
      turn.out.event({ type: 'tool', turn: turn.id, call: { id, name, args } });
    });
  }

  function start(record: WindowRecord, message: AiMessage): void {
    stop(record.id);
    const out = new Outgoing(message.turn, (event) => windows.send(record, 'ai', event));
    if (message.text.length > AI_LIMITS.message) {
      out.event({ type: 'error', turn: message.turn, message: `Your message is too long (more than ${AI_LIMITS.message.toLocaleString('en-US')} characters); send it in parts.` });
      return;
    }
    const { backend, origin, model } = chosen();
    const conversation = `${record.id}:${message.conversation}`;
    const { words } = remember(record, conversation, backend, origin);
    // what was said before this message, for a model that has not heard it
    const earlier = words.block();
    words.user(message.text);
    const turn: Turn = { window: record.id, id: message.turn, conversation, words, stop: new AbortController(), calls: new Map(), out, answered: false };
    running.set(record.id, turn);
    void backend
      .run({
        conversation,
        text: withContext(message.text, message.context, message.style),
        style: message.style,
        earlier,
        model,
        signal: turn.stop.signal,
        tools: AI_TOOLS,
        // the backends call only what tools names, and Claude Code only the same five
        tool: async (name, args) => answerOf(await ask(turn, name as AiToolName, args)),
        onText: (text) => {
          if (!live(turn)) return;
          turn.answered ||= /\S/.test(text);
          words.say(text);
          out.text(text);
        },
        onThinking: () => void (live(turn) && out.thinking()),
        // about the account, not the answer: it goes on also after a stop
        onLimit: (limit) => out.event({ type: 'limit', turn: turn.id, limit }),
      })
      .then(
        (how) => finish(turn, { type: 'end', turn: turn.id, how }),
        (e: unknown) => {
          const command = e instanceof AiError ? e.command : undefined;
          finish(turn, { type: 'error', turn: turn.id, message: e instanceof Error ? e.message : String(e), ...(command ? { command } : {}) });
        },
      );
  }

  // ------------------------------------------------ windows and their conversations

  /** The window's answer stops, and its conversation is forgotten. */
  function drop(window: number): void {
    stop(window);
    const had = told.get(window);
    told.delete(window);
    had?.backend.forget(had.id);
    for (const [id, call] of sent) if (call.window === window) sent.delete(id);
  }

  /**
   * The window's conversation that a message is part of, to be forgotten when the window reloads,
   * closes or changes project. A window has one: a message with a new ID ends the one before, as
   * New Conversation does. With another kind of model than last time, or a server at another
   * origin, the old backend forgets it: the new one gets the words, and none of the contents of
   * files that the old one was given.
   */
  function remember(record: WindowRecord, id: string, backend: AiBackend, origin: string): Conversation {
    let known = told.get(record.id);
    if (known?.id !== id) {
      known?.backend.forget(known.id);
      told.set(record.id, (known = { root: record.project!.root, id, backend, origin, words: new Transcript() }));
    } else if (known.backend !== backend || (origin && origin !== known.origin)) {
      known.backend.forget(id);
      known.backend = backend;
    }
    if (origin) known.origin = origin;
    if (!watched.has(record)) {
      watched.add(record);
      const gone = (): void => drop(record.id);
      record.win.webContents.on('did-navigate', gone);
      record.win.webContents.on('render-process-gone', gone);
      record.win.once('closed', gone);
    }
    return known;
  }

  /** A window showing another project now loses what was said of the last one. */
  function checkProject(record: WindowRecord): void {
    const known = told.get(record.id);
    if (known && known.root !== record.project?.root) drop(record.id);
  }

  windows.onChanged(() => {
    for (const record of windows.all()) checkProject(record);
  });

  function forget(window: number, conversation: string): void {
    const key = `${window}:${conversation}`;
    if (running.get(window)?.conversation === key) stop(window);
    const had = told.get(window);
    if (had?.id !== key) return;
    told.delete(window);
    had.backend.forget(key);
  }

  // ------------------------------------------------ IPC (the sender checks of ipc.ts)

  const sender = (event: IpcMainInvokeEvent | IpcMainEvent): WindowRecord | null => windows.fromSender(event.sender, event.senderFrame?.url);
  const handle = (channel: string, fn: (record: WindowRecord, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      const record = sender(event);
      if (!record) throw new Error('refused: the request did not come from a TeXforge window');
      return fn(record, ...args);
    });
  };
  const on = (channel: string, fn: (record: WindowRecord, ...args: unknown[]) => void): void => {
    ipcMain.on(channel, (event, ...args: unknown[]) => {
      const record = sender(event);
      if (record) fn(record, ...args);
    });
  };

  /** The state of an entry; one that is off is asked for Settings' Check only, and thrown away at once. */
  async function state(id: AiBackendId): Promise<AiState> {
    const entry = listed(id);
    if (!entry) return { backend: id, ready: false, message: REMOVED };
    if (entry.on) return backendOf(entry).state();
    const backend = make(entry);
    try {
      return await backend.state();
    } finally {
      dismiss(backend);
    }
  }

  /** Claude Code is started for its models' names only while it is the one that answers. */
  const look = (): void => {
    const entry = listed(settings.get().ai.backend);
    if (entry?.on && entry.kind === 'claude-code') void (backendOf(entry) as ClaudeBackend).look();
  };

  handle(AI_INVOKE.state, (_record, backend) => {
    if (typeof backend !== 'string' || !listed(backend)?.on) throw new Error('refused: no backend of this ID is switched on');
    return state(backend);
  });
  handle(AI_INVOKE.send, (record, raw) => {
    const message = readMessage(raw);
    if (!message) throw new Error('refused: not a message of the AI side bar');
    if (!record.project) throw new Error('refused: this window has no project');
    checkProject(record);
    start(record, message);
  });
  on(AI_SEND.toolResult, (record, turnId, callId, raw) => {
    const call = typeof callId === 'string' ? sent.get(callId) : undefined;
    if (!call || call.window !== record.id || call.turn !== turnId) return;
    sent.delete(callId as string);
    const result = readResult(raw) ?? UNREADABLE;
    // an edit the window made is part of the conversation, also if the answer is over meanwhile
    if (result.ok && result.edit) call.words.edit(result.edit);
    call.answer(result);
  });
  on(AI_SEND.stop, (record, turnId) => {
    if (running.get(record.id)?.id === turnId) stop(record.id);
  });
  on(AI_SEND.forget, (record, conversation) => {
    if (isId(conversation)) forget(record.id, conversation);
  });
  on(AI_SEND.openSettings, () => o.openSettings?.());
  on(AI_SEND.look, () => look());

  // ------------------------------------------------ quitting

  function dispose(): void {
    for (const window of new Set([...running.keys(), ...told.keys()])) drop(window);
    for (const id of [...made.keys()]) throwAway(id);
  }

  // no process may be left behind: SIGTERM first, then wait until they have ended
  app.on('will-quit', dispose);
  holdQuit(app, { busy: () => claude.busy(), idle: () => claude.ended(), maxMs: QUIT_MS });
  app.on('quit', () => {
    try {
      rmdirSync(workDir); // only if it is empty, as it is left
    } catch {
      // never made, or not empty
    }
  });

  return { state, look, keyChanged, dispose };
}
