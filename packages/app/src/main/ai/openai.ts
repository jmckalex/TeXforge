/**
 * The AI side bar's client for OpenAI-compatible servers, first oMLX (docs/24-ai-side-bar.md):
 * the server's models, and one turn of a conversation: the answer streamed from
 * /chat/completions, its tool calls carried out by the window (`turn.tool`), and the model asked
 * again with their results until it is done. Conversations are kept in memory. No electron: main
 * passes in the fetch of a session of its own, the tests Node's.
 */

import { validate, type Schema } from '../../mcp/schema.ts';
import type { AiModel, AiState } from '../../shared/ai-api.ts';
import { AI_TOOLS } from '../../shared/ai-tools.ts';
import { checkAddress, placeOf } from './address.ts';
import { AiError, MAX_ANSWER_CHARS, tooLong, type AiBackend, type AiTurn } from './backend.ts';
import { FAILED, LEFT_OUT, STOPPED_BY_USER, SYSTEM_PROMPT, withoutStyle } from './prompt.ts';
import { sseData } from './sse.ts';

/** Rounds of tool calls in one answer. */
const MAX_ROUNDS = 25;
const MAX_TOKENS = 16_384;
/** Above this many characters the oldest turns of a conversation are dropped. */
const MAX_HISTORY = 400_000;
/** For the list of models. An answer has no limit: a local model can take minutes to begin. */
const LIST_TIMEOUT_MS = 5000;
/** The most of a server's own error message that is shown. */
const MAX_ERROR = 300;
/** The most that is read of an error's body, and of a list of models (bytes). */
const MAX_ERROR_BYTES = 64 << 10;
const MAX_LIST_BYTES = 4 << 20;
/** The most tool calls of one reply. */
const MAX_CALLS = 64;

/** A tool call as the model made it, with the number its server gave it. */
interface Call {
  index: number;
  id: string;
  name: string;
  args: string;
}
/** A piece of one, in a streamed chunk. */
interface Piece {
  index?: unknown;
  id?: unknown;
  function?: { name?: unknown; arguments?: unknown };
}
interface Chunk {
  error?: unknown;
  choices?: Array<{ delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown; tool_calls?: Piece[] }; finish_reason?: string | null }>;
}

type Assistant = { role: 'assistant'; content: string; tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> };
type Message = { role: 'system' | 'user'; content: string } | Assistant | { role: 'tool'; tool_call_id: string; content: string };

interface Conversation {
  /** Each turn: the user's message, and all that was said and run for it. */
  turns: Message[][];
  /** Whether turns have been dropped, the oldest first. */
  cut: boolean;
  /** The turn being answered. */
  running: { stop: AbortController; done: Promise<unknown> } | null;
}

/** The server the settings name. */
interface Server {
  address: string;
  host: string;
  key: string;
  model: string;
  /** oMLX on this Mac: its address and key are not in Settings. */
  omlx: boolean;
}

/**
 * The tools' schemas as they are sent: llama.cpp turns a long maxLength into a grammar that it
 * then refuses. What the model sends back is checked against the whole schema all the same.
 */
function withoutMaxLength(schema: Schema): Schema {
  const { maxLength: _, ...rest } = schema;
  return schema.properties ? { ...rest, properties: Object.fromEntries(Object.entries(schema.properties).map(([k, p]) => [k, withoutMaxLength(p)])) } : rest;
}
const TOOLS = AI_TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: withoutMaxLength(t.schema) } }));

/** The value of a JSON text, or undefined if it is none. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The server's own words for an error: error.message if the body has it, else the body. A server
 * may quote the request in them, so the key is taken out, before they are cut to length.
 */
function serverWords(body: string, key: string): string {
  const error = (parsed(body) as { error?: unknown } | null | undefined)?.error;
  const message = typeof error === 'string' ? error : (error as { message?: unknown } | null | undefined)?.message;
  let text = (typeof message === 'string' && message ? message : body).replace(/\s+/g, ' ').trim();
  if (key) text = text.replaceAll(key, '[key]');
  return text.length > MAX_ERROR ? `${text.slice(0, MAX_ERROR - 1)}…` : text;
}

/** What /models/status says about a model. */
interface Status {
  id?: unknown;
  model_alias?: unknown;
  loaded?: unknown;
  is_helper?: unknown;
  is_hidden?: unknown;
  model_type?: unknown;
}

/** The chat models of /models, marked and narrowed by /models/status, the loaded ones first. */
function chatModels(list: unknown, status: unknown): AiModel[] | null {
  const listed = (list as { data?: unknown } | null | undefined)?.data;
  if (!Array.isArray(listed)) return null;
  const statuses = (status as { models?: unknown } | null | undefined)?.models;
  const all = (Array.isArray(statuses) ? (statuses as Array<Status | null>) : []).filter((s) => s !== null);
  const known = new Map<unknown, Status>(all.map((s) => [s.id, s]));
  // /models lists a model that has an alias by the alias alone
  for (const s of all) if (s.model_alias) known.set(s.model_alias, s);
  const models: AiModel[] = [];
  for (const m of listed as Array<{ id?: unknown; model_type?: unknown } | null>) {
    if (typeof m?.id !== 'string') continue;
    const s = known.get(m.id);
    const type = s?.model_type ?? m.model_type;
    if (s?.is_helper === true || s?.is_hidden === true || (typeof type === 'string' && type !== 'llm' && type !== 'vlm')) continue;
    models.push({ id: m.id, label: m.id, ...(s ? { loaded: s.loaded === true } : {}) });
  }
  return models.sort((a, b) => Number(b.loaded ?? false) - Number(a.loaded ?? false));
}

/**
 * Add a piece to its call; how many characters it brought. Without an index, a piece with an ID or
 * a name begins a call. A piece with another ID than the call of its index begins one too, because
 * some servers number every call 0.
 */
function join(calls: Call[], piece: Piece): number {
  const { name, arguments: args } = piece.function ?? {};
  const id = typeof piece.id === 'string' ? piece.id : '';
  const index = typeof piece.index === 'number' ? piece.index : id || name ? calls.length : calls.length - 1;
  let call = calls.findLast((c) => c.index === index);
  if (!call || (id && call.id && id !== call.id)) {
    if (calls.length === MAX_CALLS) throw new AiError('The model called too many tools at once.');
    calls.push((call = { index, id: '', name: '', args: '' }));
  }
  const text = typeof args === 'string' ? args : args ? JSON.stringify(args) : '';
  if (id) call.id = id;
  if (typeof name === 'string' && !call.name) call.name = name;
  call.args += text;
  return id.length + (typeof name === 'string' ? name.length : 0) + text.length;
}

/**
 * A call as it goes into the history. A server writes the history into the model's prompt, and can
 * fail on arguments that are no JSON object, so those go back as {}: the result says what was wrong.
 */
function forHistory({ id, name, args }: Call): NonNullable<Assistant['tool_calls']>[number] {
  const value = parsed(args);
  const isObject = typeof value === 'object' && value !== null && !Array.isArray(value);
  return { id, type: 'function', function: { name, arguments: isObject ? args : '{}' } };
}

/** The first `most` bytes of a body, as text; `whole` if that was all of it. The rest is not read. */
async function readUpTo(response: Response, most: number): Promise<{ text: string; whole: boolean }> {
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
async function withSignal<T>(signal: AbortSignal, use: (own: AbortSignal) => Promise<T>): Promise<T> {
  const end = new AbortController();
  try {
    return await use(AbortSignal.any([signal, end.signal]));
  } finally {
    end.abort();
  }
}

/** `promise`, or a rejection as soon as `signal` aborts: stopping does not wait for the window. */
function unlessStopped<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(signal.reason);
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

/** What a call gets: the window's answer, or what was wrong with the call. */
async function toolResult(call: Call, turn: AiTurn, signal: AbortSignal): Promise<string> {
  const tool = AI_TOOLS.find((t) => t.name === call.name);
  if (!tool) return `There is no tool called ${call.name.slice(0, 64)}; the tools are ${AI_TOOLS.map((t) => t.name).join(', ')}.`;
  const args = call.args.trim() ? parsed(call.args) : {};
  if (args === undefined) return 'The arguments are not valid JSON; send them again as one JSON object.';
  const problem = validate(tool.schema, args);
  if (problem) return `Invalid arguments: ${problem}.`;
  try {
    return (await unlessStopped(turn.tool(tool.name, args as Record<string, unknown>), signal)).text;
  } catch (e) {
    signal.throwIfAborted();
    return `The tool failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** Drop whole turns, the oldest first, while the conversation is too long; never the current one. Says whether any went. */
function trim(turns: Message[][]): boolean {
  const size = (turn: Message[]): number =>
    turn.reduce((n, m) => n + m.content.length + (m.role === 'assistant' ? (m.tool_calls ?? []).reduce((k, c) => k + c.function.arguments.length, 0) : 0), 0);
  let total = turns.reduce((n, turn) => n + size(turn), 0);
  const had = turns.length;
  while (turns.length > 1 && total > MAX_HISTORY) total -= size(turns.shift()!);
  return turns.length < had;
}

/** What goes to the server: the system prompt, and the history, which says so if its beginning was cut off. */
function requested({ turns, cut }: Conversation): Message[] {
  const history = turns.flat(); // a turn begins with the user's message
  if (cut) history[0] = { role: 'user', content: `${LEFT_OUT}\n\n${history[0]!.content}` };
  return [{ role: 'system', content: SYSTEM_PROMPT }, ...history];
}

/** Give every call still without a result one, so that the history stays valid after a stop. */
function closeCalls(turn: Message[]): void {
  const at = turn.findLastIndex((m) => m.role === 'assistant');
  const last = turn[at];
  if (last?.role !== 'assistant') return;
  // the results so far follow the message, in the order of its calls
  for (const call of last.tool_calls?.slice(turn.length - at - 1) ?? []) turn.push({ role: 'tool', tool_call_id: call.id, content: STOPPED_BY_USER });
}

/**
 * Every turn in the history ends with words of the assistant, because some templates refuse roles
 * that do not alternate. Where the model's did not, `words` go into the history, not to the window.
 */
function endTurn(turn: Message[], words: string): void {
  const last = turn.at(-1)!;
  if (last.role !== 'assistant') turn.push({ role: 'assistant', content: words });
  else if (!/\S/.test(last.content)) last.content = words;
}

export function createOpenAiBackend(o: {
  fetch: typeof globalThis.fetch;
  config: () => { address: string; key: string; model: string; omlx?: boolean };
  /** A server's origin is in use, for an answer or a list of models, until the call that this returns. */
  use?: (origin: string) => () => void;
}): AiBackend {
  const conversations = new Map<string, Conversation>();
  /** Numbers the calls of a server that sends no IDs. */
  let unnamed = 0;

  const inUse = (s: Server): (() => void) | undefined => o.use?.(new URL(s.address).origin);

  function server(): Server {
    const { address, key, model, omlx = false } = o.config();
    if (!address.trim()) throw new AiError('Set your AI server’s address in Settings.');
    const checked = checkAddress(address);
    if (!checked.ok) throw new AiError(checked.message);
    return { address: checked.address, host: new URL(checked.address).host, key: key.trim(), model, omlx };
  }

  /** A request that the server answered with success; anything else is an AiError. */
  async function request(s: Server, path: string, init: { body?: string; signal: AbortSignal }, notFound: string): Promise<Response> {
    const headers: Record<string, string> = {};
    if (s.key) headers.Authorization = `Bearer ${s.key}`;
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    let response: Response;
    try {
      response = await o.fetch(`${s.address}${path}`, { method: init.body === undefined ? 'GET' : 'POST', headers, body: init.body, signal: init.signal, redirect: 'error' });
    } catch (e) {
      // none of what fetch says is passed on: it can quote the headers, and with them the key
      if ((init.signal.reason as Error | undefined)?.name === 'TimeoutError') throw new AiError(`The server at ${s.host} did not answer within ${LIST_TIMEOUT_MS / 1000} seconds.`);
      init.signal.throwIfAborted();
      // Node's words for it, and Electron's
      const redirected = /unexpected redirect|redirect policy|redirect was cancelled/i.test(`${String(e)} ${String((e as Error).cause)}`);
      if (redirected) throw new AiError(`The server at ${s.host} redirected the request, which TeXforge refuses; check the address in Settings.`);
      throw new AiError(s.omlx ? 'oMLX does not answer. Is it running?' : `The server at ${s.host} does not answer.`);
    }
    if (response.ok) return response;
    const { text: body } = await readUpTo(response, MAX_ERROR_BYTES);
    if (response.status === 401 || response.status === 403) {
      if (s.omlx) throw new AiError('oMLX refused the key from its own settings.');
      throw new AiError(s.key ? `The server at ${s.host} refused the key; check it in Settings.` : `The server at ${s.host} asks for a key; enter it in Settings.`);
    }
    if (response.status === 404) throw new AiError(notFound);
    throw new AiError(serverWords(body, s.key) || `The server at ${s.host} answered with error ${response.status}.`);
  }

  async function listModels(s: Server): Promise<AiModel[]> {
    const get = (path: string, notFound: string): Promise<unknown> =>
      withSignal(AbortSignal.timeout(LIST_TIMEOUT_MS), async (signal) => {
        const { text, whole } = await readUpTo(await request(s, path, { signal }, notFound), MAX_LIST_BYTES);
        return whole ? parsed(text) : undefined;
      });
    const list = await get('/models', s.omlx ? 'oMLX sent no list of models.' : `The server at ${s.host} has no list of models at this address; check the address in Settings.`);
    // oMLX says here which models are loaded and what kind each is; other servers answer 404
    const status = await get('/models/status', '').catch(() => undefined);
    const models = chatModels(list, status);
    if (!models) throw new AiError(`The server at ${s.host} did not send a list of models.`);
    return models;
  }

  /**
   * One streamed reply to `history`: its text goes to the turn and into `messages`, and so do the
   * tool calls of a reply that arrived whole. `read` counts the characters of the answer so far.
   */
  async function ask(s: Server, model: string, history: Message[], turn: AiTurn, messages: Message[], signal: AbortSignal, read: { chars: number }): Promise<{ calls: Call[]; finish: string | null }> {
    const count = (chars: number): void => {
      read.chars += chars;
      if (read.chars > MAX_ANSWER_CHARS) throw tooLong();
    };
    const body = JSON.stringify({ model, messages: history, stream: true, tools: TOOLS, tool_choice: 'auto', max_tokens: MAX_TOKENS });
    const response = await request(s, '/chat/completions', { body, signal }, `The server at ${s.host} does not have the model ${model}.`);
    const lost = `The connection to ${s.host} was lost.`;
    if (response.headers.get('content-type')?.includes('application/json')) {
      const { text } = await readUpTo(response, MAX_ERROR_BYTES);
      throw new AiError((parsed(text) as { error?: unknown } | undefined)?.error ? serverWords(text, s.key) : `The server at ${s.host} did not stream its answer.`);
    }
    if (!response.body) throw new AiError(lost);
    const calls: Call[] = [];
    let said: Assistant | null = null;
    let finish: string | null = null;
    let done = false;
    try {
      for await (const data of sseData(response.body)) {
        signal.throwIfAborted();
        if (data === '[DONE]') {
          done = true;
          break;
        }
        const chunk = parsed(data) as Chunk | null | undefined;
        if (chunk === undefined) throw new AiError(`The server at ${s.host} sent something TeXforge cannot read.`);
        if (chunk?.error) throw new AiError(serverWords(data, s.key));
        const choice = chunk?.choices?.[0];
        const delta = choice?.delta;
        const thought = delta?.reasoning_content || delta?.reasoning;
        if (thought) {
          count(typeof thought === 'string' ? thought.length : 0);
          turn.onThinking();
        }
        if (typeof delta?.content === 'string' && delta.content) {
          count(delta.content.length);
          if (!said) messages.push((said = { role: 'assistant', content: '' }));
          said.content += delta.content;
          turn.onText(delta.content);
        }
        for (const piece of delta?.tool_calls ?? []) count(join(calls, piece));
        if (choice?.finish_reason) finish = choice.finish_reason;
      }
    } catch (e) {
      signal.throwIfAborted();
      throw e instanceof AiError ? e : new AiError(lost);
    }
    signal.throwIfAborted();
    if (!done && !finish) throw new AiError(lost);
    const whole = calls.sort((a, b) => a.index - b.index).map((c) => ({ ...c, id: c.id || `call_${++unnamed}` }));
    if (whole.length > 0) {
      if (!said) messages.push((said = { role: 'assistant', content: '' }));
      said.tool_calls = whole.map(forHistory);
    }
    return { calls: whole, finish };
  }

  /** One turn: ask, run the tools the model calls, and ask again with their results. */
  async function answer(c: Conversation, s: Server, model: string, turn: AiTurn, signal: AbortSignal): Promise<'done' | 'limit'> {
    // with the switch off nothing about style is sent; while it is on the history stays as it was sent
    if (turn.style === null) for (const m of c.turns.flat()) if (m.role === 'user') m.content = withoutStyle(m.content);
    // a server that has not heard the conversation is told what was said
    const messages: Message[] = [{ role: 'user', content: c.turns.length === 0 ? turn.earlier + turn.text : turn.text }];
    c.turns.push(messages);
    const release = inUse(s);
    try {
      let how: 'done' | 'limit' = 'limit';
      const read = { chars: 0 };
      for (let round = 0; round < MAX_ROUNDS; round++) {
        c.cut = trim(c.turns) || c.cut;
        const { calls, finish } = await withSignal(signal, (own) => ask(s, model, requested(c), turn, messages, own, read));
        for (const call of calls) {
          signal.throwIfAborted();
          messages.push({ role: 'tool', tool_call_id: call.id, content: await toolResult(call, turn, signal) });
        }
        if (finish !== 'length' && calls.length === 0) how = 'done';
        if (finish === 'length' || calls.length === 0) break;
      }
      // a model that said nothing at all, neither a word nor a call, failed
      const silent = !messages.some((m) => m.role === 'assistant' && (m.tool_calls || /\S/.test(m.content)));
      endTurn(messages, how === 'limit' ? 'The answer was cut off at its limit.' : silent ? FAILED : 'Done.');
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
    id: 'openai',

    async state(): Promise<AiState> {
      try {
        const s = server();
        const release = inUse(s);
        try {
          return { backend: 'openai', ready: true, models: await listModels(s), where: placeOf(s.address) };
        } finally {
          release?.();
        }
      } catch (e) {
        if (e instanceof AiError) return { backend: 'openai', ready: false, message: e.message };
        throw e;
      }
    },

    async run(turn: AiTurn): Promise<'done' | 'limit'> {
      if (turn.signal.aborted) throw new AiError('Stopped.');
      const s = server();
      const model = turn.model || s.model;
      if (!model) throw new AiError('Choose a model first, in the menu at the top of the side bar.');
      let c = conversations.get(turn.conversation);
      if (!c) conversations.set(turn.conversation, (c = { turns: [], cut: false, running: null }));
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
