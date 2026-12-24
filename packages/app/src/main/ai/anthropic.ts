/**
 * The AI side bar's client for Claude at an endpoint that speaks Anthropic's Messages API,
 * Anthropic's own or a gateway's (docs/24-ai-side-bar.md §4a): the server's models, and one turn
 * of a conversation: the reply streamed from /v1/messages, its tool calls carried out by the
 * window (`turn.tool`), and the model asked again with their results until it is done. It keeps
 * the promises of openai.ts; what the two share is in endpoint.ts. Conversations are kept in
 * memory. No electron: main passes in the fetch of a session of its own, the tests Node's.
 */

import { AI_EFFORTS, effortInForce, type AiEffort } from '../../shared/ai-effort.ts';
import type { AiBackendId, AiModel, AiState } from '../../shared/ai-api.ts';
import type { AiToolAnswer, AiToolSpec } from '../../shared/ai-tool-set.ts';
import { checkAddress, placeOf } from './address.ts';
import { AiError, MAX_ANSWER_CHARS, tooLong, type AiBackend, type AiTurn } from './backend.ts';
import {
  BLIND_NOTE, callTool, forModel, GONE, isObject, isPicture, LIST_TIMEOUT_MS, MAX_CALLS, MAX_ERROR_BYTES, MAX_LIST_BYTES, MAX_ROUNDS, MAX_TOKENS, parsed, PICTURE_CHARS,
  readUpTo, Refused, refusesPictures, serverWords, trim, turnWords, unanswered, UNSEEN, withSignal,
} from './endpoint.ts';
import { FAILED, LEFT_OUT, STOPPED_BY_USER, SYSTEM_PROMPT, withoutStyle } from './prompt.ts';
import { sseData } from './sse.ts';

/** Where Claude is asked if the settings name no other server. */
export const ANTHROPIC_ADDRESS = 'https://api.anthropic.com';
/** The version of the API that the requests are written for. */
const VERSION = '2026-10-21';
/** The most that a reply is asked for, of a model that can write more. */
const MOST_TOKENS = 64_000;
/** A model that thinks only with a budget gets half its most, at most this; the API takes no less than LEAST_BUDGET. */
const BUDGET_TOKENS = 4096;
const LEAST_BUDGET = 1024;
/** The most models that are listed. */
const MAX_MODELS = 200;
/** A request refused as overloaded or for its rate is tried again so often. */
const RETRIES = 2;
/** The wait before each of those tries where the server names no time, and the longest wait. */
const WAITS_MS = [1000, 4000];
const MAX_WAIT_MS = 30_000;
/** The stop reasons of a reply that was cut off (server_timeout: only of resumable requests). */
const CUT_OFF = ['max_tokens', 'model_context_window_exceeded', 'server_timeout'];
/** A mark up to which the server caches a request. */
const CACHE = { type: 'ephemeral' } as const;

type Text = { type: 'text'; text: string };
type Image = { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };
type Use = { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };
type Result = { type: 'tool_result'; tool_use_id: string; content?: Array<Text | Image>; is_error?: true };
type Thought = { type: 'thinking'; thinking: string; signature: string } | { type: 'redacted_thinking'; data: string };
type Block = Text | Image | Use | Result | Thought;
interface Message {
  role: 'user' | 'assistant';
  content: Block[];
}

/** An event of a stream, as far as it is read. */
interface StreamEvent {
  type?: unknown;
  index?: unknown;
  content_block?: { type?: unknown; text?: unknown; thinking?: unknown; signature?: unknown; data?: unknown; id?: unknown; name?: unknown; input?: unknown };
  delta?: { type?: unknown; text?: unknown; thinking?: unknown; signature?: unknown; partial_json?: unknown; stop_reason?: unknown };
}

/** A reply that came whole: the calls to run, and why it stopped. */
interface Reply {
  calls: Array<{ id: string; name: string; args: string }>;
  stop: string | null;
}

interface Conversation {
  /** Each turn: the user's message, and all that was said and run for it. */
  turns: Message[][];
  /** Whether turns have been dropped, the oldest first. */
  cut: boolean;
  /** The turn being answered. */
  running: { stop: AbortController; done: Promise<unknown> } | null;
  /** The tools the last turn with tools had: a history with calls must go on naming them. */
  tools: readonly AiToolSpec[];
  /** Whether it was told that its model reads no pictures. */
  noted: boolean;
}

/** The server the settings name. */
interface Server {
  /** …/v1 */
  base: string;
  host: string;
  key: string;
  model: string;
  effort: AiEffort | '';
  /** Anthropic's own, not a gateway. */
  own: boolean;
}

/** What the server says a model can do; what it says nothing of is missing. */
interface Info {
  maxTokens?: number;
  efforts?: AiEffort[];
  pictures?: boolean;
  thinking?: 'adaptive' | 'enabled';
}

/** A model as GET /v1/models has it, as far as it is read. */
interface Listed {
  id?: unknown;
  display_name?: unknown;
  max_tokens?: unknown;
  capabilities?: {
    effort?: { supported?: unknown } & Partial<Record<AiEffort, { supported?: unknown } | null>>;
    image_input?: { supported?: unknown };
    thinking?: { types?: { adaptive?: { supported?: unknown }; enabled?: { supported?: unknown } } };
  } | null;
}

function readInfo({ max_tokens, capabilities }: Listed): Info {
  const { effort, image_input, thinking } = capabilities ?? {};
  const types = thinking?.types;
  return {
    ...(typeof max_tokens === 'number' && max_tokens > 0 ? { maxTokens: max_tokens } : {}),
    ...(typeof effort?.supported === 'boolean' ? { efforts: effort.supported ? AI_EFFORTS.filter((level) => effort[level]?.supported === true) : [] } : {}),
    ...(typeof image_input?.supported === 'boolean' ? { pictures: image_input.supported } : {}),
    ...(types?.adaptive?.supported === true ? { thinking: 'adaptive' } : types?.enabled?.supported === true ? { thinking: 'enabled' } : {}),
  };
}

/** A refusal for a moment: the server is overloaded or had too many requests. `wait`: the time it names. */
class Busy extends AiError {
  readonly wait: number | undefined;
  constructor(message: string, wait: number | undefined) {
    super(message);
    this.wait = wait;
  }
}

/** The type and the code of an error of the API, in a response's body or in an event of a stream. */
function errorOf(data: string): { type: string; code: string } {
  const error = (parsed(data) as { error?: { type?: unknown; details?: { error_code?: unknown } | null } | null } | null | undefined)?.error;
  return { type: String(error?.type ?? ''), code: String(error?.details?.error_code ?? '') };
}

/**
 * The words for an error of the server, by its status or its type. An event of a stream has no
 * status of its own, so its type says what it is.
 */
function failure(s: Server, status: number, { type, code }: { type: string; code: string }, words: string, model: string): string {
  const at = `The server at ${s.host}`;
  if (status === 401 || type === 'authentication_error') return s.key ? `${at} refused the key; check it in Settings.` : `${at} asks for a key; enter it in Settings.`;
  if (status === 403 || type === 'permission_error') return words ? `${at} does not allow this with your key: ${words}` : `${at} refused the key; check it in Settings.`;
  if (status === 402 || type === 'billing_error') return `${at} says there is no credit or a billing problem${words ? `: ${words}` : '.'}`;
  if (code === 'enforced_spend_limit_reached') return `Your account at ${s.host} has reached its spending limit: ${words}`;
  if (status === 429 || type === 'rate_limit_error') return `${at} says there were too many requests; wait a moment, then send the message again.`;
  if (status === 529 || type === 'overloaded_error') return `${at} is overloaded; try again in a moment.`;
  if (type === 'not_found_error') return `${at} does not have the model ${model}.`;
  if (status === 404) return `${at} has no Messages API at this address; check the address in Settings.`;
  if (status === 413 || type === 'request_too_large') return `The request is too large for ${s.host}; start a new conversation, or ask about less at once.`;
  return words || `${at} answered with error ${status}.`;
}

/** The time that a retry-after header names, in seconds or as a date, in milliseconds. */
function namedWait(value: string | null): number | undefined {
  if (!value?.trim()) return undefined;
  const ms = Number.isNaN(Number(value)) ? Date.parse(value) - Date.now() : Number(value) * 1000;
  return Number.isNaN(ms) ? undefined : Math.min(Math.max(ms, 0), MAX_WAIT_MS);
}

/** The error of a server that refused a request before anything of an answer: `data` is its body or its event. */
function refusal(s: Server, response: Response, data: string, model: string): AiError {
  const error = errorOf(data);
  const message = failure(s, response.status, error, serverWords(data, s.key), model);
  const busy = response.status === 429 || response.status === 529 || error.type === 'rate_limit_error' || error.type === 'overloaded_error';
  if (busy && error.code !== 'enforced_spend_limit_reached' && response.headers.get('x-should-retry') !== 'false') return new Busy(message, namedWait(response.headers.get('retry-after')));
  return new Refused(message, response.status);
}

/** Waits, or rejects as soon as `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const stop = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}

/** Runs `attempt`, and again after a refusal for a moment; Stop ends the wait at once. */
async function insisting<T>(attempt: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let tried = 0; ; tried++) {
    try {
      return await attempt();
    } catch (e) {
      if (!(e instanceof Busy) || tried === RETRIES) throw e;
      await pause(e.wait ?? WAITS_MS[tried]!, signal);
    }
  }
}

// ---------------------------------------------------------------------------- the history

const isThought = (b: Block): boolean => b.type === 'thinking' || b.type === 'redacted_thinking';
const isResult = (b: Block): b is Result => b.type === 'tool_result';

/** How long a block is, for the limit of the history. */
function chars(b: Block): number {
  if (b.type === 'text') return b.text.length;
  if (b.type === 'image') return PICTURE_CHARS;
  if (b.type === 'tool_use') return JSON.stringify(b.input).length;
  return b.type === 'tool_result' ? (b.content ?? []).reduce((n, c) => n + chars(c), 0) : 0;
}
const length = (m: Message): number => m.content.reduce((n, b) => n + chars(b), 0);

/** A tool's answer as the result of its call. The API takes no empty text. */
function toResult(id: string, { ok, content }: AiToolAnswer): Result {
  const blocks = content
    .map((c): Text | Image => (c.type === 'text' ? { type: 'text', text: c.text } : { type: 'image', source: { type: 'base64', media_type: c.mimeType, data: c.data } }))
    .filter((b) => b.type === 'image' || /\S/.test(b.text));
  // a result marked as an error may be refused with a picture in it, so one with a picture is not
  const error = !ok && blocks.every((b) => b.type === 'text');
  if (error && blocks.length === 0) blocks.push({ type: 'text', text: 'The tool failed.' });
  return { type: 'tool_result', tool_use_id: id, ...(blocks.length > 0 ? { content: blocks } : {}), ...(error ? { is_error: true } : {}) };
}

/**
 * A sentence takes the place of each picture in the results of `messages`: `why` says what became
 * of it. What this returns puts the pictures back.
 */
function dropPictures(messages: Message[], why: string): () => void {
  const results = messages.flatMap((m) => m.content.filter(isResult)).filter((r) => r.content?.some((c) => c.type === 'image'));
  const had = results.map((r) => r.content!);
  for (const r of results) r.content = r.content!.map((c) => (c.type === 'image' ? { type: 'text', text: why } : c));
  return () => results.forEach((r, i) => (r.content = had[i]!));
}
const holdsPictures = (messages: Message[]): boolean => messages.some((m) => m.content.some((b) => isResult(b) && b.content?.some((c) => c.type === 'image')));

/** `m` with a cache mark on its last block that can carry one: a thinking block cannot. */
function marked(m: Message): object {
  const at = m.content.findLastIndex((b) => !isThought(b));
  return at < 0 ? m : { role: m.role, content: m.content.map((b, i) => (i === at ? { ...b, cache_control: CACHE } : b)) };
}

/**
 * The history as it goes to the server, which says so if its beginning was cut off. Cache marks
 * stand on the message that began the turn before this one, up to which nothing has changed since
 * (the rest of that turn has lost its thinking), and on the last message, for the next request.
 */
function requested({ turns, cut }: Conversation): object[] {
  const history = turns.flat(); // a turn begins with the user's message
  if (cut) {
    const [first, ...rest] = history[0]!.content as [Text, ...Block[]];
    history[0] = { role: 'user', content: [{ type: 'text', text: `${LEFT_OUT}\n\n${first.text}` }, ...rest] };
  }
  const marks = [history.length - 1];
  if (turns.length > 1) marks.push(turns.slice(0, -2).reduce((n, turn) => n + turn.length, 0));
  return history.map((m, i) => (marks.includes(i) ? marked(m) : m));
}

/** Give every call still without a result one, so that the history stays valid after a stop. */
function closeCalls(turn: Message[]): void {
  const at = turn.findLastIndex((m) => m.role === 'assistant');
  const calls = (turn[at]?.content ?? []).filter((b): b is Use => b.type === 'tool_use');
  if (calls.length === 0) return;
  let after = turn[at + 1];
  if (!after) turn.push((after = { role: 'user', content: [] }));
  const answered = new Set(after.content.filter(isResult).map((r) => r.tool_use_id));
  for (const { id } of calls) if (!answered.has(id)) after.content.push({ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: STOPPED_BY_USER }], is_error: true });
}

/**
 * When a turn is over its thinking goes, as later turns may change what it was signed over (the
 * pictures, the style, the history's beginning). And it ends with words of the assistant: where
 * the model's did not, `words` go into the history, not to the window.
 */
function endTurn(turn: Message[], words: string): void {
  for (let i = turn.length - 1; i >= 0; i--) {
    const m = turn[i]!;
    m.content = m.content.filter((b) => !isThought(b) && (b.type !== 'text' || /\S/.test(b.text)));
    if (m.content.length === 0) turn.splice(i, 1);
  }
  const last = turn.at(-1)!;
  if (last.role !== 'assistant') turn.push({ role: 'assistant', content: [{ type: 'text', text: words }] });
  else if (!last.content.some((b) => b.type === 'text')) last.content.push({ type: 'text', text: words });
}

// ---------------------------------------------------------------------------- the request

/** The field `thinking` as the model takes it; the user sees only that it thinks. */
function thinkingOf({ thinking }: Info, maxTokens: number): object {
  if (thinking === 'adaptive') return { thinking: { type: 'adaptive' } };
  const budget = Math.min(BUDGET_TOKENS, Math.floor(maxTokens / 2));
  return thinking === 'enabled' && budget >= LEAST_BUDGET ? { thinking: { type: 'enabled', budget_tokens: budget } } : {};
}

/** The request for the next reply. */
function bodyOf(c: Conversation, s: Server, model: string, info: Info, turn: AiTurn): string {
  const maxTokens = info.maxTokens ? Math.min(info.maxTokens, MOST_TOKENS) : MAX_TOKENS;
  const effort = effortInForce(s.effort, info.efforts);
  // a history with calls has to name the tools, though this turn may call none
  const called = (): boolean => c.turns.some((t) => t.some((m) => m.content.some((b) => b.type === 'tool_use')));
  const tools = turn.tools.length > 0 ? turn.tools : called() ? c.tools : [];
  return JSON.stringify({
    model,
    max_tokens: maxTokens,
    // the mark takes in the tools, which come before the system prompt
    system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: CACHE }],
    messages: requested(c),
    stream: true,
    ...(tools.length > 0 ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })) } : {}),
    ...(tools.length > 0 && turn.tools.length === 0 ? { tool_choice: { type: 'none' } } : {}),
    ...thinkingOf(info, maxTokens),
    ...(effort ? { output_config: { effort } } : {}),
  });
}

// ---------------------------------------------------------------------------- the backend

export function createAnthropicBackend(o: {
  id: AiBackendId;
  fetch: typeof globalThis.fetch;
  config: () => { address: string; key: string; model: string; effort: AiEffort | '' };
  /** A server's origin is in use, for an answer or a list of models, until the call that this returns. */
  use?: (origin: string) => () => void;
}): AiBackend {
  const conversations = new Map<string, Conversation>();
  /** Numbers the calls of a server that sends no IDs. */
  let unnamed = 0;
  // by the server's address and the model: what it says the model can do, and the models that
  // refused a picture, which get none as long as the app runs
  const infos = new Map<string, Info>();
  const refused = new Set<string>();

  const inUse = (s: Server): (() => void) | undefined => o.use?.(new URL(s.base).origin);

  function server(): Server {
    const { address, key, model, effort } = o.config();
    const checked = checkAddress(address.trim() || ANTHROPIC_ADDRESS);
    if (!checked.ok) throw new AiError(checked.message);
    // the address may end in /v1 or /v1/messages, or neither
    const base = `${checked.address.replace(/\/v1(\/messages)?$/, '')}/v1`;
    const { origin, host } = new URL(base);
    const own = origin === ANTHROPIC_ADDRESS;
    if (own && !key.trim()) throw new AiError('Enter your Claude API key in Settings.');
    return { base, host, key: key.trim(), model, effort, own };
  }

  /** A request that the server answered with success; anything else is an AiError. */
  async function request(s: Server, path: string, init: { body?: string; signal: AbortSignal }, model: string): Promise<Response> {
    const headers: Record<string, string> = { 'anthropic-version': VERSION };
    if (s.key) headers['x-api-key'] = s.key;
    // a gateway may ask for the key as a bearer token
    if (s.key && !s.own) headers.Authorization = `Bearer ${s.key}`;
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    let response: Response;
    try {
      response = await o.fetch(`${s.base}${path}`, { method: init.body === undefined ? 'GET' : 'POST', headers, body: init.body, signal: init.signal, redirect: 'error' });
    } catch (e) {
      throw unanswered(e, init.signal, s.host, `The server at ${s.host} does not answer.`);
    }
    if (response.ok) return response;
    const { text } = await readUpTo(response, MAX_ERROR_BYTES);
    throw refusal(s, response, text, model);
  }

  /** The body of the list of models, or of one of them; the request ends after 5 seconds. */
  const look = (s: Server, path: string, signal: AbortSignal, model = ''): Promise<unknown> =>
    withSignal(AbortSignal.any([signal, AbortSignal.timeout(LIST_TIMEOUT_MS)]), async (own) => {
      const { text, whole } = await readUpTo(await request(s, path, { signal: own }, model), MAX_LIST_BYTES);
      return whole ? parsed(text) : undefined;
    });

  /** All the models the server lists, in its order; what it says of each is kept for its requests. */
  async function listModels(s: Server, signal: AbortSignal = new AbortController().signal): Promise<AiModel[]> {
    const models: AiModel[] = [];
    const seen = new Set<string>();
    let after = '';
    for (;;) {
      const page = (await look(s, `/models?limit=${MAX_MODELS}${after}`, signal)) as { data?: unknown; has_more?: unknown; last_id?: unknown } | null | undefined;
      if (!Array.isArray(page?.data)) throw new AiError(`The server at ${s.host} did not send a list of models.`);
      const had = seen.size;
      for (const m of page.data as Array<Listed | null>) {
        if (typeof m?.id !== 'string' || seen.has(m.id) || models.length === MAX_MODELS) continue;
        seen.add(m.id);
        const info = readInfo(m);
        infos.set(`${s.base}\n${m.id}`, info);
        const { efforts, pictures } = info;
        const label = typeof m.display_name === 'string' && m.display_name ? m.display_name : m.id;
        models.push({ id: m.id, label, ...(efforts ? { efforts } : {}), ...(pictures === undefined ? {} : { pictures }) });
      }
      // a page without a new model ends the list, so that no server can keep it going
      if (page.has_more !== true || typeof page.last_id !== 'string' || seen.size === had || models.length === MAX_MODELS) return models;
      after = `&after_id=${encodeURIComponent(page.last_id)}`;
    }
  }

  /** What the server says of `model`, asked once: from its list or, for an alias, by its name. */
  async function infoOf(s: Server, model: string, signal: AbortSignal): Promise<Info> {
    const key = `${s.base}\n${model}`;
    if (!infos.has(key)) {
      try {
        await listModels(s, signal);
        if (!infos.has(key)) infos.set(key, readInfo(((await look(s, `/models/${encodeURIComponent(model)}`, signal, model)) as Listed | null | undefined) ?? {}));
      } catch (e) {
        signal.throwIfAborted();
        // a server without these is not asked again; any other trouble shows in the request that follows
        if (e instanceof Refused && e.status === 404) infos.set(key, {});
      }
    }
    return infos.get(key) ?? {};
  }

  /**
   * One streamed reply to `body`. Its text goes to the turn and, as it comes, into `messages`; a
   * reply that arrives whole takes its place there with all its blocks, its thinking among them.
   * `read` counts the characters of the answer so far.
   */
  async function ask(s: Server, model: string, body: string, turn: AiTurn, messages: Message[], signal: AbortSignal, read: { chars: number }): Promise<Reply> {
    const count = (characters: number): void => {
      read.chars += characters;
      if (read.chars > MAX_ANSWER_CHARS) throw tooLong();
    };
    const response = await request(s, '/messages', { body, signal }, model);
    const lost = `The connection to ${s.host} was lost.`;
    if (response.headers.get('content-type')?.includes('application/json')) {
      const { text } = await readUpTo(response, MAX_ERROR_BYTES);
      if (!(parsed(text) as { error?: unknown } | undefined)?.error) throw new AiError(`The server at ${s.host} did not stream its answer.`);
      throw refusal(s, response, text, model);
    }
    if (!response.body) throw new AiError(lost);

    const blocks = new Map<number, Block>(); // by their index in the reply
    const inputs = new Map<number, string>(); // the arguments of a call, as they come
    let calls = 0;
    let said: Text | null = null; // the text so far, in `messages`
    let stop: string | null = null;
    let began = false; // whether anything of the answer has come
    let done = false;
    const string = (value: unknown): string => (typeof value === 'string' ? value : '');
    const say = (text: string): void => {
      if (!text) return;
      count(text.length);
      if (!said) messages.push({ role: 'assistant', content: [(said = { type: 'text', text: '' })] });
      said.text += text;
      turn.onText(text);
    };
    try {
      for await (const data of sseData(response.body)) {
        signal.throwIfAborted();
        if (data === '[DONE]') break; // not of this API; a gateway may add it
        const event = parsed(data) as StreamEvent | null | undefined;
        if (event === undefined) throw new AiError(`The server at ${s.host} sent something TeXforge cannot read.`);
        const { type, index, content_block: start, delta }: StreamEvent = event ?? {};
        if (type === 'message_stop') {
          done = true;
          break;
        }
        if (type === 'error') {
          // before anything of the answer it refuses the request, as an error status does
          if (!began) throw refusal(s, response, data, model);
          throw new AiError(failure(s, response.status, errorOf(data), serverWords(data, s.key), model));
        }
        if (type === 'message_delta' && typeof delta?.stop_reason === 'string') stop = delta.stop_reason;
        // ping, message_start, content_block_stop and events to come say nothing that is needed
        if (typeof index !== 'number') continue;
        if (type === 'content_block_start' && start) {
          began = true;
          if (start.type === 'text') {
            blocks.set(index, { type: 'text', text: string(start.text) });
            say(string(start.text));
          } else if (start.type === 'thinking') {
            blocks.set(index, { type: 'thinking', thinking: string(start.thinking), signature: string(start.signature) });
            count(string(start.thinking).length + string(start.signature).length);
            turn.onThinking();
          } else if (start.type === 'redacted_thinking') {
            blocks.set(index, { type: 'redacted_thinking', data: string(start.data) });
            count(string(start.data).length);
            turn.onThinking();
          } else if (start.type === 'tool_use') {
            if (++calls > MAX_CALLS) throw new AiError('The model called too many tools at once.');
            const call: Use = { type: 'tool_use', id: string(start.id) || `toolu_${++unnamed}`, name: string(start.name), input: isObject(start.input) ? start.input : {} };
            blocks.set(index, call);
            count(call.id.length + call.name.length);
          }
        } else if (type === 'content_block_delta' && delta) {
          const block = blocks.get(index);
          if (block?.type === 'text' && delta.type === 'text_delta') {
            block.text += string(delta.text);
            say(string(delta.text));
          } else if (block?.type === 'thinking' && delta.type === 'thinking_delta') {
            block.thinking += string(delta.thinking);
            count(string(delta.thinking).length);
            turn.onThinking();
          } else if (block?.type === 'thinking' && delta.type === 'signature_delta') {
            block.signature += string(delta.signature);
            count(string(delta.signature).length);
          } else if (block?.type === 'tool_use' && delta.type === 'input_json_delta') {
            inputs.set(index, (inputs.get(index) ?? '') + string(delta.partial_json));
            count(string(delta.partial_json).length);
          }
        }
      }
    } catch (e) {
      signal.throwIfAborted();
      throw e instanceof AiError ? e : new AiError(lost);
    }
    signal.throwIfAborted();
    if (!done && !stop) throw new AiError(lost);

    const content: Block[] = [];
    const reply: Reply = { calls: [], stop };
    for (const [index, block] of [...blocks].sort(([a], [b]) => a - b)) {
      if (block.type === 'text' && !/\S/.test(block.text)) continue;
      if (block.type !== 'tool_use') content.push(block);
      // calls are run only of a reply that stopped for them: one cut off may hold half of a call
      else if (stop === 'tool_use') {
        const args = inputs.get(index) || JSON.stringify(block.input);
        const input = parsed(args);
        content.push({ ...block, input: isObject(input) ? input : {} });
        reply.calls.push({ id: block.id, name: block.name, args });
      }
    }
    if (said) messages.pop();
    // a reply whose calls did not fit the schema is not to be kept
    if (content.length > 0 && stop !== 'schema_enforcement_failed') messages.push({ role: 'assistant', content });
    return reply;
  }

  /** One turn: ask, run the tools the model calls, and ask again with their results. */
  async function answer(c: Conversation, s: Server, model: string, turn: AiTurn, signal: AbortSignal): Promise<'done' | 'limit'> {
    // with the switch off nothing about style is sent; while it is on the history stays as it was sent
    if (turn.style === null) for (const m of c.turns.flat()) if (m.role === 'user') for (const b of m.content) if (b.type === 'text') b.text = withoutStyle(b.text);
    // pictures stay in the history for the turn in which they came
    dropPictures(c.turns.flat(), GONE);
    // a server that has not heard the conversation is told what was said
    const messages: Message[] = [{ role: 'user', content: [{ type: 'text', text: c.turns.length === 0 ? turn.earlier + turn.text : turn.text }] }];
    c.turns.push(messages);
    if (turn.tools.length > 0) c.tools = turn.tools;
    const release = inUse(s);
    try {
      const info = await infoOf(s, model, signal);
      const key = `${s.base}\n${model}`;
      const blind = (): boolean => refused.has(key) || info.pictures === false;
      const note = (): void => {
        if (c.noted) return;
        c.noted = true;
        turn.onNote?.(BLIND_NOTE);
      };
      let how: 'done' | 'limit' = 'limit';
      const read = { chars: 0 };
      for (let round = 0; round < MAX_ROUNDS; round++) {
        // once a turn has thought, its history stays as it is: the thinking is signed over it
        if (!messages.some((m) => m.content.some(isThought))) c.cut = trim(c.turns, length) || c.cut;
        const send = (): Promise<Reply> => insisting(() => withSignal(signal, (own) => ask(s, model, bodyOf(c, s, model, info, turn), turn, messages, own, read)), signal);
        const { calls, stop } = await send().catch(async (e: unknown) => {
          // the server took what it was sent before, and thinking is signed over it: only the newest results can change
          const newest = messages.slice(messages.findLastIndex((m) => m.role === 'assistant') + 1);
          if (!refusesPictures(e) || !holdsPictures(newest)) throw e;
          // the model may read no pictures: once more without them, and if that goes through it reads none
          const restore = dropPictures(newest, UNSEEN);
          const again = await send().catch((second: unknown) => {
            restore();
            throw second;
          });
          // not so if an earlier picture, which the server took, is still in the request
          if (!holdsPictures(messages)) {
            refused.add(key);
            note();
          }
          return again;
        });
        if (stop === 'refusal') {
          // as the documentation has it, the declined turn does not stay in the history
          c.turns.splice(c.turns.indexOf(messages), 1);
          throw new AiError('Claude declined to answer this, so the message was left out of what it remembers.');
        }
        if (stop === 'schema_enforcement_failed') throw new AiError('The model’s tool call did not fit the tool, so nothing was run.');
        if (calls.length > 0) {
          const results: Result[] = [];
          messages.push({ role: 'user', content: results });
          for (const call of calls) {
            signal.throwIfAborted();
            const result = await callTool(call, turn, signal);
            if (blind() && result.content.some(isPicture)) note();
            results.push(toResult(call.id, { ok: result.ok, content: forModel(result.content, blind()) }));
          }
          continue;
        }
        if (stop === 'pause_turn') continue; // the reply goes back as it is, to go on
        how = stop && CUT_OFF.includes(stop) ? 'limit' : 'done';
        break;
      }
      // a model that said nothing at all, neither a word nor a call, failed
      const silent = !messages.some((m) => m.role === 'assistant' && m.content.some((b) => b.type === 'tool_use' || (b.type === 'text' && /\S/.test(b.text))));
      endTurn(messages, turnWords(how, silent));
      return how;
    } catch (e) {
      closeCalls(messages);
      endTurn(messages, signal.aborted ? STOPPED_BY_USER : FAILED);
      throw e;
    } finally {
      release?.();
    }
  }

  return {
    id: o.id,

    async state(): Promise<AiState> {
      try {
        const s = server();
        const release = inUse(s);
        try {
          const models = await listModels(s).catch((e: unknown): AiModel[] => {
            // a server without a list of models: the settings name the one to ask
            if (!(e instanceof Refused) || e.status !== 404) throw e;
            if (!s.model) throw new AiError(`The server at ${s.host} has no list of models; check the address in Settings, or enter the model’s name there.`);
            return [];
          });
          return { backend: o.id, ready: true, models, where: placeOf(s.base) };
        } finally {
          release?.();
        }
      } catch (e) {
        if (e instanceof AiError) return { backend: o.id, ready: false, message: e.message };
        throw e;
      }
    },

    async run(turn: AiTurn): Promise<'done' | 'limit'> {
      if (turn.signal.aborted) throw new AiError('Stopped.');
      const s = server();
      const model = turn.model || s.model;
      if (!model) throw new AiError('Choose a model first, in the menu at the top of the side bar.');
      let c = conversations.get(turn.conversation);
      if (!c) conversations.set(turn.conversation, (c = { turns: [], cut: false, running: null, tools: [], noted: false }));
      // one answer at a time: a new message ends the one before, which closes its history first
      while (c.running) {
        c.running.stop.abort();
        await c.running.done;
      }
      if (conversations.get(turn.conversation) !== c) throw new AiError('Stopped.'); // forgotten meanwhile
      const stop = new AbortController();
      const signal = AbortSignal.any([turn.signal, stop.signal]);
      const done = answer(c, s, model, turn, signal);
      const running = { stop, done: done.catch(() => undefined) };
      c.running = running;
      try {
        return await done;
      } catch (e) {
        if (signal.aborted) throw new AiError('Stopped.');
        throw e instanceof AiError ? e : new AiError(e instanceof Error ? e.message : String(e));
      } finally {
        if (c.running === running) c.running = null;
      }
    },

    forget(conversation: string): void {
      conversations.get(conversation)?.running?.stop.abort();
      conversations.delete(conversation);
    },

    dispose(): void {
      for (const c of conversations.values()) c.running?.stop.abort();
      conversations.clear();
    },
  };
}
