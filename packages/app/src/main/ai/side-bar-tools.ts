/**
 * The tools of the AI side bar in each window (docs/27-ai-side-bar.md §3): those of TeXforge's MCP
 * server, which main starts for the window's project (tool-host.ts), and the permission that the
 * original's connection keeps for the project (main/assistant/server.ts).
 *
 * One server a window: started at the first message that may use it, and ended when the window
 * closes or shows another project, when the permission goes (Disconnect, a withdrawn answer, a
 * setting turned off), 10 minutes after the last answer (its process takes a few hundred MB), and
 * when TeXforge quits. While the side bar's own rules hold, main looks at what a call asks to read
 * (own-rules.ts) and puts notes behind the tools' descriptions. A call has no time limit of its
 * own: with the review of edits on, it waits for the user. Nothing of Electron here.
 */

import { projectKey } from '@texforge/texdist';

import type { AiToolResult } from '../../shared/ai-api.ts';
import type { AiToolAnswer, AiToolSpec } from '../../shared/ai-tool-set.ts';
import { OWN_NOTES } from '../../shared/ai-tools.ts';
import { editMade, SIDE_BAR_NAME, type SideBarAccess, type SideBarRequest } from '../../shared/assistant-api.ts';
import type { WindowManager, WindowRecord } from '../windows.ts';
import { checkOwnAnswer, checkOwnRules } from './own-rules.ts';
import { STOPPED_BY_USER } from './prompt.ts';
import { createToolHost, type ToolHost } from './tool-host.ts';

/** What of the assistant server (main/assistant/server.ts) the side bar needs. */
export interface SideBarAssistant {
  access(record: WindowRecord): SideBarAccess;
  consent(record: WindowRecord): Promise<'allow' | 'deny' | null>;
  allow(record: WindowRecord): Promise<SideBarAccess>;
  ticketFor(record: WindowRecord): string;
  sideBarAnswers(f: (record: WindowRecord) => SideBarRequest | null): void;
  onSideBarEdit(f: (record: WindowRecord, turn: string, edit: NonNullable<AiToolResult['edit']>) => void): void;
  onDisconnected(f: (record: WindowRecord | null, root: string | undefined) => void): void;
  onAccess(f: () => void): void;
}

/** A server that no answer has used for this long is ended (ms). */
export const IDLE_MS = 10 * 60_000;
/** The most characters of a text of the arguments told to the window. */
const ARG_CHARS = 300;
/** The most characters of why a call failed, or of an edit's outcome. */
const WHY_CHARS = 2000;
/** The tools whose answer says what became of an edit. */
const EDITS: ReadonlySet<string> = new Set(['edit_buffer', 'insert_at_cursor', 'replace_selection']);
/** What a call gets whose server ended without a Stop. */
const TOOLS_ENDED = 'TeXforge’s tools were stopped, so this was not done.';

/** The tools for one answer. */
export interface AnswerTools {
  specs: readonly AiToolSpec[];
  /** One call: what the model gets, and what the side bar shows of it. Never rejects. */
  call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<{ model: AiToolAnswer; shown: AiToolResult }>;
  /** The answer is over: the server may be ended once nothing has used it for a while. */
  done(): void;
}

export interface SideBarTools {
  /** Whether the model may work in the window's project: asks, if nobody has yet. */
  permit(record: WindowRecord, signal: AbortSignal): Promise<boolean>;
  /** The window's tools for one answer; rejects with words for the user if the server cannot start. */
  forAnswer(record: WindowRecord, own: boolean, signal: AbortSignal): Promise<AnswerTools>;
  /** Whether the model may work in the window's project now, and if not, why. */
  access(record: WindowRecord): SideBarAccess;
  /** The side bar's button: asks the project's question, also after a Don't Allow. */
  allow(record: WindowRecord): Promise<SideBarAccess>;
  /** Ends every server. */
  dispose(): void;
  /** Whether a server's process still runs, and when none does (for quitting). */
  busy(): boolean;
  ended(): Promise<void>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** `text` cut to `max` characters, never through one that takes two. */
const cut = (text: string, max: number): string => (text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/, ''));

/** The arguments of a call as the side bar's line has them: long texts cut. */
export function shortened(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return v.length > ARG_CHARS ? `${cut(v, ARG_CHARS - 1)}…` : v;
  if (depth > 5) return null;
  if (Array.isArray(v)) return v.slice(0, 100).map((x) => shortened(x, depth + 1));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).slice(0, 50).map(([k, x]) => [k, shortened(x, depth + 1)]));
  return v;
}

const refused = (text: string): AiToolAnswer => ({ ok: false, content: [{ type: 'text', text }] });

/** What the side bar shows of a tool's answer. */
function shownOf(name: string, answer: AiToolAnswer): AiToolResult {
  const first = answer.content.find((c) => c.type === 'text')?.text ?? '';
  if (!answer.ok) return { ok: false, text: cut(first, WHY_CHARS) };
  if (!EDITS.has(name)) return { ok: true, text: '' };
  let result: unknown;
  try {
    result = JSON.parse(first);
  } catch {
    return { ok: true, text: '' };
  }
  const outcome = isObj(result) && typeof result['outcome'] === 'string' ? cut(result['outcome'], WHY_CHARS) : '';
  const edit = editMade(result);
  return { ok: true, text: outcome, ...(edit ? { edit } : {}) };
}

/** A window's server. */
interface Server {
  record: WindowRecord;
  root: string;
  /** The side bar's own rules it was started under: what its snippets may read is fixed then. */
  own: boolean;
  host: ToolHost;
  /** The answers using it now; with none, the timer that ends it. */
  answers: number;
  idle: ReturnType<typeof setTimeout> | null;
}

export function createSideBarTools(o: {
  assistant: SideBarAssistant;
  windows: Pick<WindowManager, 'all' | 'send' | 'onChanged'>;
  /** What starts the server for a project, with the ticket for its connection and the rules it keeps (`serverCommand`). */
  command: (root: string, ticket: string, own: boolean) => { command: string; args: string[]; env: Record<string, string> };
  version: string;
  log(line: string): void;
  /** The window's permission or project is gone: an answer of it that works in the project is to end. */
  lost(record: WindowRecord): void;
  createHost?: typeof createToolHost;
}): SideBarTools {
  const { assistant, windows } = o;
  const servers = new Map<number, Server>();
  /** Every host whose process may still run: those in use, and those ending. */
  const hosts = new Set<ToolHost>();
  const watched = new WeakSet<WindowRecord>();
  /** What each window was last told of its access. */
  const told = new Map<number, string>();

  // ------------------------------------------------ one server a window

  function end(window: number): void {
    const s = servers.get(window);
    if (!s) return;
    servers.delete(window);
    if (s.idle) clearTimeout(s.idle);
    s.host.close();
    void s.host.ended().then(() => hosts.delete(s.host));
  }

  function serverOf(record: WindowRecord, own: boolean): Server {
    const root = record.project?.root;
    if (root === undefined) throw new Error('This window has no project open.');
    const known = servers.get(record.id);
    if (known && known.root === root && known.own === own) return known;
    end(record.id);
    const host = (o.createHost ?? createToolHost)({
      command: () => {
        // the ticket is for this window and project: a server started again gets a new one
        if (record.project?.root !== root) throw new Error('This window shows another project now.');
        return o.command(root, assistant.ticketFor(record), own);
      },
      client: { name: SIDE_BAR_NAME, version: o.version },
      log: o.log,
    });
    hosts.add(host);
    const s: Server = { record, root, own, host, answers: 0, idle: null };
    servers.set(record.id, s);
    if (!watched.has(record)) {
      watched.add(record);
      record.win.once('closed', () => end(record.id));
    }
    return s;
  }

  async function call(s: Server, own: boolean, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<{ model: AiToolAnswer; shown: AiToolResult }> {
    const answered = (model: AiToolAnswer): { model: AiToolAnswer; shown: AiToolResult } => ({ model, shown: shownOf(name, model) });
    // a server that has ended is not started again for an answer that had it
    const over = (): string | null => (signal.aborted ? STOPPED_BY_USER : servers.get(s.record.id) !== s ? TOOLS_ENDED : null);
    let why = over();
    if (why !== null) return answered(refused(why));
    try {
      const barred = own ? await checkOwnRules(s.root, name, args) : null;
      if (barred) return answered(barred);
      why = over();
      if (why !== null) return answered(refused(why));
      const answer = await s.host.call(name, args, signal);
      return answered(own ? await checkOwnAnswer(s.root, name, args, answer) : answer);
    } catch (e) {
      return answered(refused(signal.aborted ? STOPPED_BY_USER : (e as Error).message));
    }
  }

  async function forAnswer(record: WindowRecord, own: boolean, signal: AbortSignal): Promise<AnswerTools> {
    const s = serverOf(record, own);
    s.answers++;
    if (s.idle) clearTimeout(s.idle);
    s.idle = null;
    let over = false;
    const done = (): void => {
      if (over) return;
      over = true;
      if (--s.answers === 0 && servers.get(record.id) === s) s.idle = setTimeout(() => end(record.id), IDLE_MS);
    };
    try {
      const specs = await s.host.tools(signal);
      const noted = (t: AiToolSpec): AiToolSpec => (OWN_NOTES[t.name] === undefined ? t : { ...t, description: `${t.description} ${OWN_NOTES[t.name]}` });
      return { specs: own ? specs.map(noted) : specs, call: (name, args, sig) => call(s, own, name, args, sig), done };
    } catch (e) {
      done();
      throw e;
    }
  }

  // ------------------------------------------------ the permission

  async function permit(record: WindowRecord, signal: AbortSignal): Promise<boolean> {
    const now = assistant.access(record);
    if (now.ok) return true;
    if (now.why !== 'not-asked' || signal.aborted) return false;
    // Stop ends the answer while the question is up; the question stays, and its answer is kept
    let abort = (): void => undefined;
    const stopped = new Promise<null>((resolve) => {
      abort = () => resolve(null);
      signal.addEventListener('abort', abort, { once: true });
    });
    try {
      const answer = await Promise.race([assistant.consent(record), stopped]);
      return answer === 'allow' && assistant.access(record).ok;
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  function tell(record: WindowRecord): void {
    if (record.win.isDestroyed()) return;
    const access = assistant.access(record);
    const said = JSON.stringify(access);
    if (told.get(record.id) === said) return;
    told.set(record.id, said);
    windows.send(record, 'ai-access', access);
  }

  function lose(window: number): void {
    const s = servers.get(window);
    if (!s) return;
    end(window);
    o.lost(s.record);
  }

  /** A setting, an answer, the connection or a window's project has changed. */
  function changed(): void {
    const all = windows.all();
    for (const [id, s] of servers) {
      if (!all.includes(s.record) || s.record.project?.root !== s.root || !assistant.access(s.record).ok) lose(id);
    }
    for (const record of all) tell(record);
  }

  assistant.onAccess(changed);
  windows.onChanged(changed);
  // (also for a window whose server has ended meanwhile: its model may still hold what it read)
  assistant.onDisconnected((record, root) => {
    const meant = record ? [record] : windows.all().filter((w) => root !== undefined && w.project !== null && projectKey(w.project.root) === projectKey(root));
    // Disconnect and a withdrawn answer end what works in the project. Main also tells of a
    // connection that it ends for another reason, naming both: the server goes then, and an
    // answer ends only if the permission went with it
    const theUser = record === null || root === undefined;
    for (const w of meant) {
      end(w.id);
      if (theUser || !assistant.access(w).ok) o.lost(w);
    }
    changed();
  });

  return {
    permit,
    forAnswer,
    access(record) {
      const access = assistant.access(record);
      told.set(record.id, JSON.stringify(access));
      return access;
    },
    async allow(record) {
      const access = await assistant.allow(record);
      tell(record);
      return access;
    },
    dispose() {
      for (const window of [...servers.keys()]) end(window);
    },
    busy: () => [...hosts].some((h) => h.busy()),
    ended: () => Promise.all([...hosts].map((h) => h.ended())).then(() => undefined),
  };
}
