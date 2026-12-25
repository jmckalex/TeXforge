/**
 * An AI assistant connected to the open window (docs/23-mcp.md §8, MCP stage B).
 *
 * Three hops, each checked:
 *
 *   the MCP server (`tf mcp`, `texforge-mcp`: mcp/live.ts)
 *     ── a local socket or named pipe, JSON lines: first the handshake (main/assistant/auth.ts),
 *        then this file's `Live*` messages (main/assistant/server.ts) ──
 *   main: the setting, the project's consent, the window it goes to, every message checked here
 *     ── IPC: `assistant-request` events, `assistant.answer(nonce, …)` (renderer/assistant-link.ts) ──
 *   the project window: its editor's buffers and its own session
 *
 * The socket's messages are checked strictly (`checkProject`, `checkLiveRequest`): known fields
 * only, every string and list bounded, paths relative to the project. Nothing here can save,
 * close, rename, delete or create a file, or change a setting: there is no such operation.
 */

import type { FileId } from '@texforge/protocol';

import { isProjectPath } from './picture-api.ts';

/** The socket protocol's version (the handshake's hello, and the welcome). 2: the handshake first. */
export const LIVE_PROTOCOL = 2;

/** The longest line main reads from an assistant (bytes); a longer one closes the connection. */
export const LIVE_MAX_IN = 2 << 20;
/** The longest line the MCP server reads from main (bytes): a page's PDF objects are in it. */
export const LIVE_MAX_OUT = 64 << 20;
/** Requests one connection may have in flight. */
export const LIVE_MAX_IN_FLIGHT = 8;
/** The most replacements in one edit, and the most characters of text in one string of it. */
export const LIVE_MAX_EDITS = 64;
export const LIVE_MAX_TEXT = 256 * 1024;
/** The longest wait a request may ask for (ms): a review, or typesetting. */
export const LIVE_MAX_WAIT_MS = 600_000;
/** How long main waits, from the connection, for the project message after the handshake (ms). */
export const LIVE_HELLO_MS = 10_000;

/** The assistant's folder in TeXforge's data folder, and the socket in it (macOS, Linux). */
export const LIVE_DIR = 'assistant';
export const LIVE_SOCKET = 'live.sock';

// ---------------------------------------------------------------- the AI side bar's own server

/**
 * The environment variable that gives the side bar's server its ticket (main/ai/tool-host.ts):
 * the server reads it once and takes it out, and sends it with its project message, so that main
 * knows the connection as the side bar's own (docs/23 §9).
 */
export const SIDE_BAR_TICKET_ENV = 'TEXFORGE_SIDE_BAR';
/**
 * Set to '1' for a side bar's server started while the side bar's own rules hold (`ai.tools` is
 * `own`): a snippet then reads no more than the model may (docs/27 §3). Read once, and taken out.
 */
export const SIDE_BAR_OWN_ENV = 'TEXFORGE_SIDE_BAR_OWN';
/** What the side bar's connection is called, in the status bar and in the question. */
export const SIDE_BAR_NAME = 'AI side bar';

/**
 * Whether the side bar's model may work in a window now, and if not, why, in words for the line in
 * the side bar (main/assistant/server.ts `access`).
 */
export type SideBarAccess = { ok: true } | { ok: false; why: 'mcp-off' | 'connect-off' | 'unavailable' | 'denied' | 'not-asked'; words: string };

/** Of a request of the side bar's: the answer that runs in the window, and whether its own rules hold (`ai.tools` is `own`). */
export interface SideBarRequest {
  turn: string;
  own: boolean;
}

// ---------------------------------------------------------------- MCP server → main

/** The first message after the handshake (main/assistant/auth.ts): which project, and who asks. */
export interface LiveProject {
  type: 'project';
  /** The project folder the server was started on (absolute). */
  root: string;
  /** What the assistant calls itself (its MCP clientInfo), shown in the question and the indicator. */
  client: { name: string; version: string };
  /** The side bar's server only: the ticket main made for it (`ticketFor`), good for one connection. */
  ticket?: string;
}

export interface LiveEdit {
  /** The text to replace, exactly as read: it must be in the buffer (once, or on `line`). */
  old: string;
  new: string;
  /** The line (1-based, in the version read) where `old` begins, when it occurs more than once. */
  line?: number;
}

/** What the MCP server may ask the window. */
export type LiveOp =
  | { op: 'state' }
  | { op: 'read'; file?: FileId }
  | { op: 'edit'; file: FileId; version: number; edits: LiveEdit[]; timeoutMs?: number }
  | { op: 'insert'; text: string; version?: number; file?: FileId; timeoutMs?: number }
  | { op: 'replace-selection'; text: string; expected: string; version?: number; file?: FileId; timeoutMs?: number }
  | { op: 'doc'; wait?: boolean; timeoutMs?: number }
  | { op: 'page'; index: number }
  | { op: 'forward'; file: FileId; line: number }
  | { op: 'inverse'; page: number; x: number; y: number }
  | { op: 'open'; file: FileId; line?: number };

export type LiveRequest = LiveOp & { type: 'request'; id: number };

// ---------------------------------------------------------------- main → MCP server

export type RefusedReason = 'no-window' | 'denied' | 'protocol' | 'turned-off' | 'unavailable' | 'ticket';
export type ByeReason = 'disconnected' | 'turned-off' | 'window-closed' | 'quit' | 'withdrawn' | 'protocol';

export type LiveReply =
  | { type: 'welcome'; protocol: number; project: string; review: boolean }
  | { type: 'refused'; reason: RefusedReason; message: string }
  | { type: 'answer'; id: number; ok: true; result: unknown }
  | { type: 'answer'; id: number; ok: false; error: string }
  | { type: 'bye'; reason: ByeReason; message: string };

// ---------------------------------------------------------------- main ↔ the project window

/** Main → the window: a request to answer with `assistant.answer(nonce, …)`. `review`: the user's "review first"; `sideBar`: the AI side bar's own. */
export type AssistantRequest = LiveOp & { nonce: string; review: boolean; sideBar?: SideBarRequest };

export type AssistantAnswer = { ok: true; result: unknown } | { ok: false; error: string };

/**
 * The edit of a window's answer to `edit`, `insert` or `replace-selection`, if it changed
 * something: its first to its last changed line. The other outcomes (rejected, still waiting, …)
 * changed nothing.
 */
export function editMade(result: unknown): { file: string; fromLine: number; toLine: number; version?: number } | null {
  if (!isObj(result) || (result['outcome'] !== 'applied' && result['outcome'] !== 'accepted by the user')) return null;
  const { file, lines, version } = result;
  if (typeof file !== 'string' || !Array.isArray(lines)) return null;
  const at = (key: 'from' | 'to'): number[] => lines.map((l: unknown) => (isObj(l) ? l[key] : undefined)).filter((n): n is number => whole(n, 1, Number.MAX_SAFE_INTEGER));
  const [from, to] = [at('from'), at('to')];
  if (from.length === 0 || to.length === 0) return null;
  return { file, fromLine: Math.min(...from), toLine: Math.max(...to), ...(whole(version, 0, Number.MAX_SAFE_INTEGER) ? { version: version as number } : {}) };
}

/** Main → the window: the assistants connected to it now (none: the indicator goes). */
export interface AssistantState {
  clients: string[];
}

export const ASSISTANT_SEND = {
  /** (nonce, AssistantAnswer) */
  answer: 'assistant:answer',
  /** () the user pressed Disconnect */
  disconnect: 'assistant:disconnect',
} as const;

// ---------------------------------------------------------------- checks

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const whole = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const finite = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && !v.includes('\0');
const path = (v: unknown): v is FileId => isProjectPath(v) && (v as string).length <= 1024;

/** The keys `o` may have (besides `type`, `id` and `op`); the first other one, or null. */
function extra(o: Obj, allowed: readonly string[]): string | null {
  for (const k of Object.keys(o)) if (k !== 'type' && k !== 'id' && k !== 'op' && !allowed.includes(k)) return k;
  return null;
}

/** A name or version for the question and the indicator: printable, one line, bounded. */
export function cleanClientText(s: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

/** The first message after the handshake, checked. */
export function checkProject(raw: unknown): Checked<LiveProject> {
  if (!isObj(raw) || raw.type !== 'project') return { ok: false, message: 'the first message after the handshake must say which project' };
  const bad = extra(raw, ['root', 'client', 'ticket']);
  if (bad) return { ok: false, message: `unknown field ${JSON.stringify(bad.slice(0, 40))}` };
  if (!text(raw.root, 4096) || !/^(\/|[A-Za-z]:[\\/])/.test(raw.root)) return { ok: false, message: 'root must be an absolute path' };
  const c = raw.client;
  if (!isObj(c) || extra(c, ['name', 'version']) || !text(c.name, 200) || !text(c.version, 100)) return { ok: false, message: 'client must have a name and a version' };
  const t = raw.ticket;
  if (t !== undefined && !(typeof t === 'string' && /^[0-9a-f]{64}$/.test(t))) return { ok: false, message: 'ticket must be 64 hexadecimal digits' };
  const name = cleanClientText(c.name, 60) || 'An AI assistant';
  return { ok: true, value: { type: 'project', root: raw.root, client: { name, version: cleanClientText(c.version, 30) }, ...(t !== undefined ? { ticket: t } : {}) } };
}

/** A request after the hello, checked field by field. */
export function checkLiveRequest(raw: unknown): Checked<LiveRequest> & { id?: number } {
  if (!isObj(raw) || raw.type !== 'request') return { ok: false, message: 'not a request' };
  if (!whole(raw.id, 1, 2 ** 31)) return { ok: false, message: 'id must be a whole number from 1' };
  const id = raw.id;
  const fail = (message: string): { ok: false; message: string; id: number } => ({ ok: false, message, id });
  const only = (...keys: string[]): string | null => {
    const bad = extra(raw, keys);
    return bad ? `unknown field ${JSON.stringify(bad.slice(0, 40))}` : null;
  };
  const wait = (): string | null => (raw.timeoutMs === undefined || whole(raw.timeoutMs, 0, LIVE_MAX_WAIT_MS) ? null : `timeoutMs must be from 0 to ${LIVE_MAX_WAIT_MS}`);
  const version = (required: boolean): string | null => (raw.version === undefined ? (required ? 'version is required' : null) : whole(raw.version, 0, 2 ** 31) ? null : 'version must be a whole number');
  const optFile = (): string | null => (raw.file === undefined || path(raw.file) ? null : 'file must be a path inside the project, relative to its folder');
  const ok = (value: LiveOp): { ok: true; value: LiveRequest; id: number } => ({ ok: true, value: { type: 'request', id, ...value } as LiveRequest, id });
  let problem: string | null;
  switch (raw.op) {
    case 'state':
      if ((problem = only())) return fail(problem);
      return ok({ op: 'state' });
    case 'read':
      if ((problem = only('file') ?? optFile())) return fail(problem);
      return ok({ op: 'read', ...(raw.file !== undefined ? { file: raw.file as FileId } : {}) });
    case 'edit': {
      if ((problem = only('file', 'version', 'edits', 'timeoutMs') ?? version(true) ?? wait())) return fail(problem);
      if (!path(raw.file)) return fail('file must be a path inside the project, relative to its folder');
      if (!Array.isArray(raw.edits) || raw.edits.length === 0 || raw.edits.length > LIVE_MAX_EDITS) return fail(`edits must be a list of 1 to ${LIVE_MAX_EDITS} replacements`);
      const edits: LiveEdit[] = [];
      for (const [i, e] of (raw.edits as unknown[]).entries()) {
        if (!isObj(e)) return fail(`edits[${i}] must be an object`);
        const bad = Object.keys(e).find((k) => k !== 'old' && k !== 'new' && k !== 'line');
        if (bad) return fail(`edits[${i}] has an unknown field ${JSON.stringify(bad.slice(0, 40))}`);
        // (empty: the first text of a file that has none, which the window judges)
        if (!text(e.old, LIVE_MAX_TEXT)) return fail(`edits[${i}].old must be the text to replace (at most ${LIVE_MAX_TEXT} characters)`);
        if (!text(e.new, LIVE_MAX_TEXT)) return fail(`edits[${i}].new must be text of at most ${LIVE_MAX_TEXT} characters`);
        if (e.line !== undefined && !whole(e.line, 1, 10_000_000)) return fail(`edits[${i}].line must be a line number`);
        edits.push({ old: e.old, new: e.new, ...(e.line !== undefined ? { line: e.line as number } : {}) });
      }
      return ok({ op: 'edit', file: raw.file, version: raw.version as number, edits, ...(raw.timeoutMs !== undefined ? { timeoutMs: raw.timeoutMs as number } : {}) });
    }
    case 'insert':
      if ((problem = only('text', 'version', 'file', 'timeoutMs') ?? version(false) ?? optFile() ?? wait())) return fail(problem);
      if (!text(raw.text, LIVE_MAX_TEXT) || raw.text.length === 0) return fail(`text must be 1 to ${LIVE_MAX_TEXT} characters`);
      return ok({ op: 'insert', text: raw.text, ...pick(raw, ['version', 'file', 'timeoutMs']) } as LiveOp);
    case 'replace-selection':
      if ((problem = only('text', 'expected', 'version', 'file', 'timeoutMs') ?? version(false) ?? optFile() ?? wait())) return fail(problem);
      if (!text(raw.text, LIVE_MAX_TEXT)) return fail(`text must be at most ${LIVE_MAX_TEXT} characters`);
      if (!text(raw.expected, LIVE_MAX_TEXT)) return fail('expected must be the selected text as read');
      return ok({ op: 'replace-selection', text: raw.text, expected: raw.expected, ...pick(raw, ['version', 'file', 'timeoutMs']) } as LiveOp);
    case 'doc':
      if ((problem = only('wait', 'timeoutMs') ?? wait())) return fail(problem);
      if (raw.wait !== undefined && typeof raw.wait !== 'boolean') return fail('wait must be true or false');
      return ok({ op: 'doc', ...pick(raw, ['wait', 'timeoutMs']) } as LiveOp);
    case 'page':
      if ((problem = only('index'))) return fail(problem);
      if (!whole(raw.index, 0, 100_000)) return fail('index must be a page number from 0');
      return ok({ op: 'page', index: raw.index });
    case 'forward':
      if ((problem = only('file', 'line'))) return fail(problem);
      if (!path(raw.file)) return fail('file must be a path inside the project, relative to its folder');
      if (!whole(raw.line, 1, 10_000_000)) return fail('line must be a line number');
      return ok({ op: 'forward', file: raw.file, line: raw.line });
    case 'inverse':
      if ((problem = only('page', 'x', 'y'))) return fail(problem);
      if (!whole(raw.page, 0, 100_000) || !finite(raw.x, 0, 20_000) || !finite(raw.y, 0, 20_000)) return fail('page, x and y must be numbers on a page');
      return ok({ op: 'inverse', page: raw.page, x: raw.x, y: raw.y });
    case 'open':
      if ((problem = only('file', 'line'))) return fail(problem);
      if (!path(raw.file)) return fail('file must be a path inside the project, relative to its folder');
      if (raw.line !== undefined && !whole(raw.line, 1, 10_000_000)) return fail('line must be a line number');
      return ok({ op: 'open', file: raw.file, ...(raw.line !== undefined ? { line: raw.line as number } : {}) });
    default:
      return fail(`unknown op ${JSON.stringify(String(raw.op).slice(0, 40))}`);
  }
}

function pick(o: Obj, keys: readonly string[]): Obj {
  const out: Obj = {};
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

/** A window's answer, as main passes it on: an object with `ok`, else an error. */
export function checkAnswer(raw: unknown): AssistantAnswer {
  if (!isObj(raw) || typeof raw.ok !== 'boolean') return { ok: false, error: 'The window gave no answer.' };
  if (raw.ok) return { ok: true, result: raw.result ?? null };
  return { ok: false, error: typeof raw.error === 'string' ? raw.error.slice(0, 4000) : 'The window refused.' };
}

// ---------------------------------------------------------------- bytes in JSON

/**
 * JSON for the socket with bytes in it (a page's PDF objects): a Uint8Array is written as
 * `{"$bytes": "<base64>"}` and read back by `liveParse`.
 */
export function liveStringify(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => {
    if (x instanceof Uint8Array) return { $bytes: base64Of(x) };
    return x;
  });
}

export function liveParse(line: string): unknown {
  return JSON.parse(line, (_k, x: unknown) => {
    if (isObj(x) && Object.keys(x).length === 1 && typeof x.$bytes === 'string') return bytesOf(x.$bytes);
    return x;
  });
}

function base64Of(b: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('base64');
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function bytesOf(s: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const b = Buffer.from(s, 'base64');
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength).slice();
  }
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
