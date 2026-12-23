/**
 * Claude Code's output (docs/24-ai-side-bar.md): with `--output-format stream-json`, one JSON
 * object on each line. Only what the side bar needs is read; every other line is 'other', and so
 * is a line that is not JSON.
 */

import type { AiLimit } from '../../shared/ai-api.ts';

export type ClaudeLine =
  | { kind: 'text'; text: string }
  | { kind: 'thinking' }
  | { kind: 'end' }
  | { kind: 'failed'; message: string; signedOut: boolean }
  /** What the program says about the limits of the plan: a warning to show, and whether usage credits pay by now. */
  | { kind: 'limit'; limit: AiLimit | null; credits: boolean }
  | { kind: 'other' };

type Json = Record<string, unknown>;

const OTHER: ClaudeLine = { kind: 'other' };

const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The words for the limits `rate_limit_event` names. */
const LIMITS: Record<string, AiLimit['of']> = { five_hour: 'session', seven_day: 'weekly', seven_day_opus: 'weekly Opus', seven_day_sonnet: 'weekly Sonnet' };

/** The warning of a `rate_limit_info`: only what is sound of it goes on to the window. */
function warning(info: Json): AiLimit {
  const { rateLimitType: type, utilization: used, resetsAt: at } = info;
  return {
    of: typeof type === 'string' && Object.hasOwn(LIMITS, type) ? LIMITS[type]! : '',
    percent: typeof used === 'number' && used >= 0 && used <= 1 ? Math.round(used * 100) : null,
    resets: typeof at === 'number' && at > 0 && at <= 8.64e12 ? at * 1000 : null, // seconds, and what a Date holds
  };
}

function parse(line: string): Json | null {
  try {
    const v: unknown = JSON.parse(line);
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/** The blocks of an `assistant` line's message. */
function blocks(m: Json): Json[] {
  const content = isObject(m.message) ? m.message.content : undefined;
  return Array.isArray(content) ? content.filter(isObject) : [];
}

/** What a failed `result` line says went wrong: its text, or an error subtype's list. */
function failure(m: Json): string {
  if (typeof m.result === 'string' && m.result.trim()) return m.result.trim();
  const errors = Array.isArray(m.errors) ? m.errors.filter((e) => typeof e === 'string').join(' ').trim() : '';
  return errors || `Claude Code stopped with an error${typeof m.subtype === 'string' ? ` (${m.subtype})` : ''}.`;
}

/** One line of the program's output. */
export function readClaudeLine(line: string): ClaudeLine {
  const m = parse(line);
  switch (m?.type) {
    case 'stream_event': {
      const delta = isObject(m.event) && isObject(m.event.delta) ? m.event.delta : {};
      if (delta.type === 'text_delta' && typeof delta.text === 'string') return { kind: 'text', text: delta.text };
      return delta.type === 'thinking_delta' ? { kind: 'thinking' } : OTHER;
    }
    case 'assistant': {
      // the whole message once more, after its deltas: only an error in it counts
      if (m.error !== 'authentication_failed') return OTHER;
      const said = blocks(m).map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('').trim();
      return { kind: 'failed', message: said || 'Claude Code is signed out.', signedOut: true };
    }
    case 'result': {
      if (m.is_error !== true) return { kind: 'end' };
      const message = failure(m);
      return { kind: 'failed', message, signedOut: message.startsWith('Not logged in') };
    }
    case 'rate_limit_event': {
      const info = isObject(m.rate_limit_info) ? m.rate_limit_info : {};
      return { kind: 'limit', limit: info.status === 'allowed_warning' ? warning(info) : null, credits: info.isUsingOverage === true };
    }
    default:
      return OTHER;
  }
}

/** The characters a line brings while the answer is streamed: text, thinking or the arguments of a tool. */
export function deltaLength(line: string): number {
  const m = parse(line);
  if (m?.type !== 'stream_event' || !isObject(m.event) || !isObject(m.event.delta)) return 0;
  const { text, thinking, partial_json } = m.event.delta;
  return [text, thinking, partial_json].reduce<number>((n, s) => n + (typeof s === 'string' ? s.length : 0), 0);
}

/**
 * The whole answer, as a successful `result` line repeats it. For an answer that was not streamed:
 * after a broken stream Claude Code asks again without streaming, and then no deltas come.
 */
export function resultText(line: string): string {
  const m = parse(line);
  return m?.type === 'result' && m.is_error !== true && typeof m.result === 'string' ? m.result : '';
}

/**
 * Whether this is the `system/init` line and it names a key: the API pays then, not the user's
 * plan. 'none' is what it says with a plan; any other source, known or not, counts as a key.
 */
export function paidByKey(line: string): boolean {
  const m = parse(line);
  return m?.type === 'system' && m.subtype === 'init' && m.apiKeySource !== undefined && m.apiKeySource !== null && m.apiKeySource !== 'none';
}

/** Whether this is the `system/init` line and it says that the MCP server `server` could not be started. */
export function serverFailed(line: string, server: string): boolean {
  const m = parse(line);
  if (m?.type !== 'system' || m.subtype !== 'init') return false;
  const named = (list: unknown): Json | undefined => (Array.isArray(list) ? list.filter(isObject).find((s) => s.name === server) : undefined);
  if (named(m.mcp_server_errors)) return true; // its configuration was skipped
  if (!Array.isArray(m.mcp_servers)) return false;
  const status = named(m.mcp_servers)?.status;
  return status !== 'connected' && status !== 'pending';
}

/** Whether an `assistant` line calls a tool of the MCP server `server`: the program needs it now. */
export function callsServer(line: string, server: string): boolean {
  const m = parse(line);
  return m?.type === 'assistant' && blocks(m).some((b) => b.type === 'tool_use' && typeof b.name === 'string' && b.name.startsWith(`mcp__${server}__`));
}
