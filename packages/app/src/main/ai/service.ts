/**
 * The AI side bar's side of main (docs/27-ai-side-bar.md): `window.texforge.ai`
 * (shared/ai-api.ts). A message starts a turn of the window's conversation with the kind of model
 * in Settings. Its tools are those of TeXforge's MCP server, run for the window's project
 * (side-bar-tools.ts), if the user allows the model to work in it; else it gets no tools and
 * nothing of the project. What the model says and which tools it calls go to the window as `ai`
 * events.
 *
 * Main checks all that a window says. One answer runs at a time in each window. Stop, a new
 * message, a reload, closing the window and another project end it; the last three also drop the
 * window's conversation, of which it has one: a message with a new ID drops the one before. Main
 * keeps its words, so that another kind of model, a server at another address, a new process of
 * Claude Code or a model that has to forget the project can be told what was said. Nothing of a
 * document is sent before a message. No server is asked and no program started before a message,
 * the model menu or Check, but for one quiet look: while Claude Code answers, the side bar or its
 * part of Settings shown has it name its models' versions (look). Quitting waits until Claude
 * Code's processes and the tools' servers have ended.
 */

import { rmdirSync } from 'node:fs';
import path from 'node:path';

import { app, ipcMain, session, type IpcMainEvent, type IpcMainInvokeEvent, type Session } from 'electron';

import { AI_INVOKE, AI_LIMITS, AI_SEND, type AiBackendEntry, type AiBackendId, type AiContext, type AiEvent, type AiMessage, type AiState } from '../../shared/ai-api.ts';
import { entryName } from '../../shared/ai-backends.ts';
import type { AiEffort } from '../../shared/ai-effort.ts';
import type { AiToolAnswer } from '../../shared/ai-tool-set.ts';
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
import { FAILED, STOPPED_BY_USER, Transcript, withContext, withoutProject } from './prompt.ts';
import { createSideBarTools, shortened, type AnswerTools, type SideBarAssistant } from './side-bar-tools.ts';
import { serverCommand } from './tool-host.ts';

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
  /** Stop every answer and end every process of the models and of their tools. */
  dispose(): void;
}

/** The least time between two pieces of an answer's text: at most about 30 events a second. */
const TEXT_GAP_MS = 33;
/** The longest quitting waits for the processes: Claude Code's are killed after 5 s, a tools' server after 7 s. */
const QUIT_MS = 9000;
/** The model server's own session: in memory, without cookies. */
const PARTITION = 'texforge-ai';
/** What an entry that is not in Settings' list any more says. */
const REMOVED = 'This backend was removed from the list in Settings.';

const refused = (text: string): AiToolAnswer => ({ ok: false, content: [{ type: 'text', text }] });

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
  /** Whether the side bar's own rules hold for its tools (`ai.tools`), and whether it has them. */
  own: boolean;
  works: boolean;
  /** Aborts its tool calls, and the calls under way, by ID. */
  calls: AbortController;
  pending: Set<string>;
  /** Gives up the window's tools' server, once it has one. */
  done?: () => void;
  out: Outgoing;
  /** Whether the model has said a word or called a tool. */
  answered: boolean;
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
  /** Its turns, and whether the backend's history holds what the model read of the project. */
  turns: Set<string>;
  seen: boolean;
}

export function registerAi(o: {
  windows: WindowManager;
  settings: UserSettingsStore;
  keys: KeyStore;
  version: string;
  /** The connection for assistants (main/assistant/server.ts): the projects' permission and the side bar's link. */
  assistant: SideBarAssistant;
  /** The Settings window, at its AI Side Bar part, or at AI Assistant (main.ts). */
  openSettings?: (part?: 'assistant') => void;
  /** Claude Code's models have other names now: for the Settings window, if it is open. */
  modelsChanged?: () => void;
}): AiService {
  const { windows, settings, keys } = o;
  const running = new Map<number, Turn>();
  const told = new Map<number, Conversation>();
  const watched = new WeakSet<WindowRecord>();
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

  // the temporary folder, so that none of the user's AGENTS.md files lies above it; one for each
  // process, so that a TeXforge that quits takes no folder away from one that runs beside it
  const workDir = path.join(app.getPath('temp'), `texforge-claude-${process.pid}`);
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

  // ------------------------------------------------ the tools and the permission

  // the app's own MCP server, started as texforge-mcp starts it (tool-host.ts)
  const itself = { command: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()] };
  const sideBar = createSideBarTools({
    assistant: o.assistant,
    windows,
    command: (root, ticket, own) => serverCommand({ app: itself, root, ticket, env: process.env, own }),
    version: o.version,
    log: (line) => console.log(`texforge: ${line}`),
    lost,
  });
  // the window's requests of the side bar's connection are marked with the answer that runs
  o.assistant.sideBarAnswers((record) => {
    const turn = running.get(record.id);
    return turn?.works ? { turn: turn.id, own: turn.own } : null;
  });
  // an edit the window made for an answer is part of its conversation, also when the answer is over
  o.assistant.onSideBarEdit((record, turnId, edit) => {
    const known = told.get(record.id);
    if (known?.turns.has(turnId)) known.words.edit(edit);
  });

  // ------------------------------------------------ a turn

  const live = (turn: Turn): boolean => running.get(turn.window) === turn;

  /** The calls still under way are over: the tools' server is told, and the window, in `why`. */
  function abandon(turn: Turn, why: string): void {
    turn.calls.abort();
    for (const id of turn.pending) turn.out.event({ type: 'tool-result', turn: turn.id, id, result: { ok: false, text: why } });
    turn.pending.clear();
    turn.done?.();
  }

  /** Stop the window's answer, if one is running. */
  function stop(window: number): void {
    const turn = running.get(window);
    if (!turn) return;
    running.delete(window);
    turn.words.ended(STOPPED_BY_USER);
    turn.stop.abort();
    abandon(turn, STOPPED_BY_USER);
    turn.out.event({ type: 'end', turn: turn.id, how: 'stopped' });
  }

  /** The answer is over, in the words of its backend. */
  function finish(turn: Turn, event: AiEvent): void {
    if (!live(turn)) return;
    running.delete(turn.window);
    // marked in the conversation's words: an answer that failed, or ended without a word or a call
    if (event.type === 'error' || !turn.answered) turn.words.ended(FAILED);
    abandon(turn, FAILED);
    turn.out.event(event);
  }

  /** The model forgets a conversation in which it read the project: the next message tells it the words alone. */
  function forgetRead(window: number): void {
    const known = told.get(window);
    if (!known?.seen) return;
    known.seen = false;
    known.backend.forget(known.id);
  }

  /** The permission for a window's project is gone: an answer that works in it ends. */
  function lost(record: WindowRecord): void {
    // (the window shows another project by now: its conversation goes altogether)
    if (told.has(record.id) && told.get(record.id)!.root !== record.project?.root) return drop(record.id);
    if (running.get(record.id)?.works) stop(record.id);
    forgetRead(record.id);
  }

  /** A tool call of the model: the tools' server makes it, and the window hears when it begins and ends. */
  async function call(turn: Turn, tools: AnswerTools | null, name: string, args: Record<string, unknown>): Promise<AiToolAnswer> {
    if (!live(turn)) return refused(STOPPED_BY_USER);
    if (!tools) return refused('You have no tools for this project: answer from the user’s words.');
    const id = `call-${++calls}`;
    turn.answered = true;
    turn.words.pause();
    turn.pending.add(id);
    turn.out.event({ type: 'tool', turn: turn.id, call: { id, name, args: shortened(args) as Record<string, unknown> } });
    const { model, shown } = await tools.call(name, args, turn.calls.signal);
    if (!turn.pending.delete(id)) return refused(STOPPED_BY_USER);
    turn.out.event({ type: 'tool-result', turn: turn.id, id, result: shown });
    return model;
  }

  /** The permission, then the tools, then the model. What it returns after Stop is not heard. */
  async function answer(turn: Turn, record: WindowRecord, known: Conversation, message: AiMessage, to: { backend: AiBackend; model: string; earlier: string }): Promise<'done' | 'limit'> {
    turn.works = await sideBar.permit(record, turn.stop.signal);
    if (!live(turn)) return 'done';
    if (!turn.works) forgetRead(record.id);
    const tools = turn.works ? await sideBar.forAnswer(record, turn.own, turn.stop.signal) : null;
    turn.done = tools?.done;
    if (!live(turn)) {
      tools?.done();
      return 'done';
    }
    if (tools) known.seen = true;
    return to.backend.run({
      conversation: turn.conversation,
      text: tools ? withContext(message.text, message.context, message.style) : withoutProject(message.text, message.style),
      style: message.style,
      earlier: to.earlier,
      model: to.model,
      signal: turn.stop.signal,
      tools: tools?.specs ?? [],
      tool: (name, args) => call(turn, tools, name, args),
      onText: (text) => {
        if (!live(turn)) return;
        turn.answered ||= /\S/.test(text);
        turn.words.say(text);
        turn.out.text(text);
      },
      onThinking: () => void (live(turn) && turn.out.thinking()),
      onNote: (note) => void (live(turn) && turn.out.event({ type: 'note', turn: turn.id, text: note })),
      // about the account, not the answer: it goes on also after a stop
      onLimit: (limit) => turn.out.event({ type: 'limit', turn: turn.id, limit }),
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
    const known = remember(record, conversation, backend, origin);
    const { words } = known;
    known.turns.add(message.turn);
    // what was said before this message, for a model that has not heard it
    const earlier = words.block();
    words.user(message.text);
    const turn: Turn = { window: record.id, id: message.turn, conversation, words, stop: new AbortController(), own: settings.get().ai.tools === 'own', works: false, calls: new AbortController(), pending: new Set(), out, answered: false };
    running.set(record.id, turn);
    void answer(turn, record, known, message, { backend, model, earlier }).then(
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
  }

  /**
   * The window's conversation that a message is part of, to be forgotten when the window reloads,
   * closes or changes project. A window has one: a message with a new ID ends the one before, as
   * New Conversation does. With another entry than last time, or a server at another
   * origin, the old backend forgets it: the new one gets the words, and none of the contents of
   * files that the old one was given.
   */
  function remember(record: WindowRecord, id: string, backend: AiBackend, origin: string): Conversation {
    let known = told.get(record.id);
    if (known?.id !== id) {
      known?.backend.forget(known.id);
      told.set(record.id, (known = { root: record.project!.root, id, backend, origin, words: new Transcript(), turns: new Set(), seen: false }));
    } else if (known.backend !== backend || (origin && origin !== known.origin)) {
      known.backend.forget(id);
      known.backend = backend;
      known.seen = false;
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
  handle(AI_INVOKE.access, (record) => sideBar.access(record));
  handle(AI_INVOKE.allow, (record) => sideBar.allow(record));
  handle(AI_INVOKE.send, (record, raw) => {
    const message = readMessage(raw);
    if (!message) throw new Error('refused: not a message of the AI side bar');
    if (!record.project) throw new Error('refused: this window has no project');
    checkProject(record);
    start(record, message);
  });
  on(AI_SEND.stop, (record, turnId) => {
    if (running.get(record.id)?.id === turnId) stop(record.id);
  });
  on(AI_SEND.forget, (record, conversation) => {
    if (isId(conversation)) forget(record.id, conversation);
  });
  on(AI_SEND.openSettings, (_record, part) => o.openSettings?.(part === 'assistant' ? 'assistant' : undefined));
  on(AI_SEND.look, () => look());

  // ------------------------------------------------ quitting

  function dispose(): void {
    for (const window of new Set([...running.keys(), ...told.keys()])) drop(window);
    sideBar.dispose();
    for (const id of [...made.keys()]) throwAway(id);
  }

  // no process may be left behind: SIGTERM first, then wait until they have ended
  app.on('will-quit', dispose);
  holdQuit(app, { busy: () => claude.busy() || sideBar.busy(), idle: () => Promise.all([claude.ended(), sideBar.ended()]).then(() => undefined), maxMs: QUIT_MS });
  app.on('quit', () => {
    try {
      rmdirSync(workDir); // only if it is empty, as it is left
    } catch {
      // never made, or not empty
    }
  });

  return { state, look, keyChanged, dispose };
}
