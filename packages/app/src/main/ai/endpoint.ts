/**
 * What the two clients of a model's endpoint share, the one for OpenAI's API (openai.ts) and the
 * one for Anthropic's (anthropic.ts) (docs/27-ai-side-bar.md): the limits, reading a server's
 * answer and its words for an error, the signals that end a request, the calls of the tools, and
 * the pictures the tools give.
 */

import { validate } from '../../mcp/schema.ts';
import type { AiToolAnswer, AiToolContent } from '../../shared/ai-tool-set.ts';
import { AiError, type AiTurn } from './backend.ts';
import { FAILED } from './prompt.ts';

/** Rounds of tool calls in one answer. */
export const MAX_ROUNDS = 25;
/** The most a reply is asked for where nothing is known of the model. */
export const MAX_TOKENS = 16_384;
/** Above this many characters the oldest turns of a conversation are dropped. */
export const MAX_HISTORY = 400_000;
/**
 * Then they are dropped down to this many, not just to the limit: what stays in front then does not
 * move again for some messages, and a server keeps what it has read only while the front is the same.
 */
const TRIMMED = (MAX_HISTORY / 4) * 3;
/** For the list of models. An answer has no limit: a local model can take minutes to begin. */
export const LIST_TIMEOUT_MS = 5000;
/** The most of a server's own error message that is shown. */
export const MAX_ERROR = 300;
/** The most that is read of an error's body, and of a list of models (bytes). */
export const MAX_ERROR_BYTES = 64 << 10;
export const MAX_LIST_BYTES = 4 << 20;
/** The most tool calls of one reply. */
export const MAX_CALLS = 64;

/** A request the server answered with an error: an AiError that keeps the status. */
export class Refused extends AiError {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** The value of a JSON text, or undefined if it is none. */
export function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The server's own words for an error: error.message if the body has it, else the body. A server
 * may quote the request in them, so the key is taken out, before they are cut to length.
 */
export function serverWords(body: string, key: string): string {
  const error = (parsed(body) as { error?: unknown } | null | undefined)?.error;
  const message = typeof error === 'string' ? error : (error as { message?: unknown } | null | undefined)?.message;
  let text = (typeof message === 'string' && message ? message : body).replace(/\s+/g, ' ').trim();
  if (key) text = text.replaceAll(key, '[key]');
  return text.length > MAX_ERROR ? `${text.slice(0, MAX_ERROR - 1)}…` : text;
}

/**
 * The words for a request that got no answer. None of what fetch says is passed on: it can quote
 * the headers, and with them the key. Throws `signal`'s reason if the request was ended.
 */
export function unanswered(e: unknown, signal: AbortSignal, host: string, silent: string): AiError {
  if ((signal.reason as Error | undefined)?.name === 'TimeoutError') return new AiError(`The server at ${host} did not answer within ${LIST_TIMEOUT_MS / 1000} seconds.`);
  signal.throwIfAborted();
  // Node's words for it, and Electron's
  const redirected = /unexpected redirect|redirect policy|redirect was cancelled/i.test(`${String(e)} ${String((e as Error).cause)}`);
  if (redirected) return new AiError(`The server at ${host} redirected the request, which TeXforge refuses; check the address in Settings.`);
  return new AiError(silent);
}

/** The first `most` bytes of a body, as text; `whole` if that was all of it. The rest is not read. */
export async function readUpTo(response: Response, most: number): Promise<{ text: string; whole: boolean }> {
  const reader = response.body?.getReader();
  const pieces: Uint8Array[] = [];
  let size = 0;
  let whole = true;
  try {
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      pieces.push(value);
      size += value.length;
      if (size <= most) continue;
      whole = false;
      break;
    }
  } catch {
    whole = false; // the connection was lost, or the request ended
  }
  return { text: Buffer.concat(pieces).subarray(0, most).toString('utf8'), whole };
}

/**
 * Runs `use` with a signal that follows `signal` and is aborted when `use` is done: Electron's
 * net.fetch ends a request only through its signal, not when its body is left unread.
 */
export async function withSignal<T>(signal: AbortSignal, use: (own: AbortSignal) => Promise<T>): Promise<T> {
  const end = new AbortController();
  try {
    return await use(AbortSignal.any([signal, end.signal]));
  } finally {
    end.abort();
  }
}

/** `promise`, or a rejection as soon as `signal` aborts: stopping does not wait for the window. */
export function unlessStopped<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(signal.reason);
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

/** What a call gets: the window's answer, or what was wrong with the call. */
export async function callTool(call: { name: string; args: string }, turn: AiTurn, signal: AbortSignal): Promise<AiToolAnswer> {
  const wrong = (text: string): AiToolAnswer => ({ ok: false, content: [{ type: 'text', text }] });
  const tool = turn.tools.find((t) => t.name === call.name);
  if (!tool) {
    const there = turn.tools.length > 0 ? `the tools are ${turn.tools.map((t) => t.name).join(', ')}` : 'you have no tools now';
    return wrong(`There is no tool called ${call.name.slice(0, 64)}; ${there}.`);
  }
  const args = call.args.trim() ? parsed(call.args) : {};
  if (args === undefined) return wrong('The arguments are not valid JSON; send them again as one JSON object.');
  const problem = validate(tool.schema, args);
  if (problem) return wrong(`Invalid arguments: ${problem}.`);
  try {
    return await unlessStopped(turn.tool(tool.name, args as Record<string, unknown>), signal);
  } catch (e) {
    signal.throwIfAborted();
    return wrong(`The tool failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Drop whole turns, the oldest first, once the conversation is too long: down to `TRIMMED`, but the
 * exchange before the current one goes only if the two are over the limit by themselves. Never the
 * current one. Says whether any went.
 */
export function trim<T>(turns: T[][], chars: (message: T) => number): boolean {
  const size = (turn: T[]): number => turn.reduce((n, m) => n + chars(m), 0);
  let total = turns.reduce((n, turn) => n + size(turn), 0);
  if (total <= MAX_HISTORY) return false;
  const had = turns.length;
  while (turns.length > 2 && total > TRIMMED) total -= size(turns.shift()!);
  while (turns.length > 1 && total > MAX_HISTORY) total -= size(turns.shift()!);
  return turns.length < had;
}

/** What a history says of a turn that ended without words of the assistant. */
export const turnWords = (how: 'done' | 'limit', silent: boolean): string => (how === 'limit' ? 'The answer was cut off at its limit.' : silent ? FAILED : 'Done.');

// ---------------------------------------------------------------------------- pictures

export type Picture = Extract<AiToolContent, { type: 'image' }>;
export const isPicture = (c: AiToolContent): c is Picture => c.type === 'image';

/** A picture in the history counts as this many characters. */
export const PICTURE_CHARS = 6000;
/** The most a picture may have as base64; a larger one is not sent. */
const MAX_PICTURE = 5 * 1024 * 1024;
/** The kinds that both APIs take. */
const PICTURE_KINDS = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
/** What stands in a picture's place for a model that reads none, and once its turn is over. */
export const UNSEEN = 'A picture was here, but this model cannot see pictures: use the tools that answer in words.';
export const GONE = 'A picture was here; it is not kept. Call the tool again to see it.';
const TOO_LARGE = 'A picture was left out because it is larger than 5 MB: ask for a smaller part of the page, or for fewer dots per inch.';
/** What the user is told, once in a conversation. */
export const BLIND_NOTE = 'This model does not read pictures, so it works without them.';

/** A tool's answer as it goes to a model: a sentence takes the place of a picture that is not sent. */
export function forModel(content: AiToolContent[], blind: boolean): AiToolContent[] {
  return content.map((c) => {
    if (!isPicture(c)) return c;
    if (blind) return { type: 'text', text: UNSEEN };
    if (c.data.length > MAX_PICTURE) return { type: 'text', text: TOO_LARGE };
    if (!PICTURE_KINDS.includes(c.mimeType)) return { type: 'text', text: `A picture of the kind ${c.mimeType.slice(0, 64)} was left out: the model takes PNG, JPEG, GIF and WebP.` };
    return c;
  });
}

/**
 * Whether a server may have refused a request for the pictures in it: an error of the request's
 * content, or words that speak of pictures. One about the length of the conversation is not, nor
 * one for the rate of requests.
 */
export function refusesPictures(e: unknown): boolean {
  if (!(e instanceof Refused) || e.status === 429 || /context|too long|too many tokens/i.test(e.message)) return false;
  return [400, 415, 422].includes(e.status) || /image|picture|vision|multimodal|mmproj/i.test(e.message);
}
