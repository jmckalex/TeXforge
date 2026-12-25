/**
 * The AI side bar's client for OpenAI-compatible servers, first oMLX (docs/27-ai-side-bar.md):
 * the server's models, and one turn of a conversation: the answer streamed from
 * /chat/completions, its tool calls carried out by the window (`turn.tool`), and the model asked
 * again with their results until it is done. What it shares with the client for Claude
 * (anthropic.ts) is in endpoint.ts. Conversations are kept in memory. No electron: main passes
 * in the fetch of a session of its own, the tests Node's.
 */

import type { Schema } from '../../mcp/schema.ts';
import type { AiBackendId, AiModel, AiState } from '../../shared/ai-api.ts';
import { checkAddress, placeOf } from './address.ts';
import { AiError, MAX_ANSWER_CHARS, tooLong, type AiBackend, type AiTurn } from './backend.ts';
import {
  BLIND_NOTE, callTool, forModel, GONE, isObject, isPicture, LIST_TIMEOUT_MS, MAX_CALLS, MAX_ERROR_BYTES, MAX_LIST_BYTES, MAX_ROUNDS, MAX_TOKENS, parsed, PICTURE_CHARS,
  readUpTo, Refused, refusesPictures, serverWords, trim, turnWords, unanswered, UNSEEN, withSignal, type Picture,
} from './endpoint.ts';
import { FAILED, LEFT_OUT, STOPPED_BY_USER, SYSTEM_PROMPT, withoutStyle } from './prompt.ts';
import { sseData } from './sse.ts';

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
/** A tool's result. This API has a result carry text only, so its pictures go to the server apart (wire). */
type Result = { role: 'tool'; tool_call_id: string; content: string; tool: string; pictures?: Picture[] };
type Message = { role: 'system' | 'user'; content: string } | Assistant | Result;
type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

interface Conversation {
  /** Each turn: the user's message, and all that was said and run for it. */
  turns: Message[][];
  /** Whether turns have been dropped, the oldest first. */
  cut: boolean;
  /** The turn being answered. */
  running: { stop: AbortController; done: Promise<unknown> } | null;
  /** Whether it was told that its model reads no pictures. */
  noted: boolean;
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
  const { properties, items } = schema;
  return {
    ...rest,
    ...(properties ? { properties: Object.fromEntries(Object.entries(properties).map(([k, p]) => [k, withoutMaxLength(p)])) } : {}),
    ...(items ? { items: withoutMaxLength(items) } : {}),
  };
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

/** Names that say a model does not chat, for a list that says no type, as OpenAI's own. */
const NOT_CHAT = /(?:^|[^a-z])(?:embedding|whisper|dall-e|moderation|rerank|transcribe|realtime|image|tts(?![a-z])|sora(?![a-z]))/i;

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
    if (typeof type !== 'string' && NOT_CHAT.test(m.id)) continue;
    models.push({ id: m.id, label: m.id, ...(s ? { loaded: s.loaded === true } : {}), ...(type === 'llm' || type === 'vlm' ? { pictures: type === 'vlm' } : {}) });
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
  return { id, type: 'function', function: { name, arguments: isObject(parsed(args)) ? args : '{}' } };
}

/** The result of a call, with the words and the pictures of the tool's answer apart. */
function toResult(call: Call, content: ReturnType<typeof forModel>): Result {
  const words = content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
  const pictures = content.filter(isPicture);
  return { role: 'tool', tool_call_id: call.id, content: words, tool: call.name, ...(pictures.length > 0 ? { pictures } : {}) };
}

/** A sentence takes the place of the pictures in `messages`: `why` says what became of them. What this returns puts them back. */
function dropPictures(messages: Message[], why: string): () => void {
  const results = messages.filter((m): m is Result => m.role === 'tool' && m.pictures !== undefined);
  const had = results.map(({ content, pictures }) => ({ content, pictures }));
  for (const m of results) {
    m.content = [m.content, why].filter(Boolean).join('\n');
    delete m.pictures;
  }
  return () => results.forEach((m, i) => Object.assign(m, had[i]));
}
const holdsPictures = (messages: Message[]): boolean => messages.some((m) => m.role === 'tool' && m.pictures !== undefined);

/** How long a message is, for the limit of the history. */
function chars(m: Message): number {
  if (m.role === 'assistant') return m.content.length + (m.tool_calls ?? []).reduce((n, c) => n + c.function.arguments.length, 0);
  return m.content.length + (m.role === 'tool' ? (m.pictures?.length ?? 0) * PICTURE_CHARS : 0);
}

/**
 * The messages as the server takes them: a result says that its pictures follow, and after all
 * the results of a round one message of the user holds them, each named by its tool.
 */
function wire(history: Message[]): object[] {
  const out: object[] = [];
  let pictures: Part[] = [];
  const show = (): void => {
    if (pictures.length > 0) out.push({ role: 'user', content: pictures });
    pictures = [];
  };
  for (const m of history) {
    if (m.role !== 'tool') {
      show();
      out.push(m);
      continue;
    }
    const n = m.pictures?.length ?? 0;
    const follows = n === 0 ? '' : n === 1 ? 'The picture follows in the next message.' : `The ${n} pictures follow in the next message.`;
    out.push({ role: m.role, tool_call_id: m.tool_call_id, content: [m.content, follows].filter(Boolean).join('\n') });
    for (const p of m.pictures ?? []) pictures.push({ type: 'text', text: `From ${m.tool}:` }, { type: 'image_url', image_url: { url: `data:${p.mimeType};base64,${p.data}` } });
  }
  show();
  return out;
}

/** What goes to the server: the system prompt, and the history, which says so if its beginning was cut off. */
function requested({ turns, cut }: Conversation): object[] {
  const history = turns.flat(); // a turn begins with the user's message
  if (cut) history[0] = { role: 'user', content: `${LEFT_OUT}\n\n${history[0]!.content}` };
  return [{ role: 'system', content: SYSTEM_PROMPT }, ...wire(history)];
}

/** Give every call still without a result one, so that the history stays valid after a stop. */
function closeCalls(turn: Message[]): void {
  const at = turn.findLastIndex((m) => m.role === 'assistant');
  const last = turn[at];
  if (last?.role !== 'assistant') return;
  // the results so far follow the message, in the order of its calls
  for (const call of last.tool_calls?.slice(turn.length - at - 1) ?? []) turn.push({ role: 'tool', tool_call_id: call.id, content: STOPPED_BY_USER, tool: call.function.name });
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
  id: AiBackendId;
  fetch: typeof globalThis.fetch;
  config: () => { address: string; key: string; model: string; omlx?: boolean };
  /** A server's origin is in use, for an answer or a list of models, until the call that this returns. */
  use?: (origin: string) => () => void;
}): AiBackend {
  const conversations = new Map<string, Conversation>();
  /** Numbers the calls of a server that sends no IDs. */
  let unnamed = 0;
  // by the server's address and the model: whether the list of models said it reads pictures, and
  // those that refused one, which get none as long as the app runs
  const sees = new Map<string, boolean>();
  const refused = new Set<string>();
  /** The models whose list was asked for before their first picture. */
  const asked = new Set<string>();
  /** Those that take max_completion_tokens and no max_tokens, as OpenAI's newer models. */
  const newer = new Set<string>();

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
      throw unanswered(e, init.signal, s.host, s.omlx ? 'oMLX does not answer. Is it running?' : `The server at ${s.host} does not answer.`);
    }
    if (response.ok) return response;
    const { text: body } = await readUpTo(response, MAX_ERROR_BYTES);
    const failed = (message: string): Refused => new Refused(message, response.status);
    if (response.status === 401 || response.status === 403) {
      if (s.omlx) throw failed('oMLX refused the key from its own settings.');
      throw failed(s.key ? `The server at ${s.host} refused the key; check it in Settings.` : `The server at ${s.host} asks for a key; enter it in Settings.`);
    }
    if (response.status === 404) throw failed(notFound);
    throw failed(serverWords(body, s.key) || `The server at ${s.host} answered with error ${response.status}.`);
  }

  async function listModels(s: Server, signal: AbortSignal = new AbortController().signal): Promise<AiModel[]> {
    const get = (path: string, notFound: string): Promise<unknown> =>
      withSignal(AbortSignal.any([signal, AbortSignal.timeout(LIST_TIMEOUT_MS)]), async (own) => {
        const { text, whole } = await readUpTo(await request(s, path, { signal: own }, notFound), MAX_LIST_BYTES);
        return whole ? parsed(text) : undefined;
      });
    const list = await get('/models', s.omlx ? 'oMLX sent no list of models.' : `The server at ${s.host} has no list of models at this address; check the address in Settings.`);
    // oMLX says here which models are loaded and what kind each is; other servers answer 404
    const status = await get('/models/status', '').catch(() => undefined);
    const models = chatModels(list, status);
    if (!models) throw new AiError(`The server at ${s.host} did not send a list of models.`);
    for (const m of models) if (m.pictures !== undefined) sees.set(`${s.address}\n${m.id}`, m.pictures);
    return models;
  }

  /**
   * One streamed reply to `history`: its text goes to the turn and into `messages`, and so do the
   * tool calls of a reply that arrived whole. `read` counts the characters of the answer so far.
   */
  async function ask(s: Server, model: string, history: object[], turn: AiTurn, messages: Message[], signal: AbortSignal, read: { chars: number }): Promise<{ calls: Call[]; finish: string | null }> {
    const count = (chars: number): void => {
      read.chars += chars;
      if (read.chars > MAX_ANSWER_CHARS) throw tooLong();
    };
    const tools = turn.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: withoutMaxLength(t.schema) } }));
    const key = `${s.address}\n${model}`;
    const send = (limit: 'max_tokens' | 'max_completion_tokens'): Promise<Response> => {
      // without tools neither field: some servers refuse an empty list
      const body = JSON.stringify({ model, messages: history, stream: true, ...(tools.length > 0 ? { tools, tool_choice: 'auto' } : {}), [limit]: MAX_TOKENS });
      return request(s, '/chat/completions', { body, signal }, `The server at ${s.host} does not have the model ${model}.`);
    };
    const response = await send(newer.has(key) ? 'max_completion_tokens' : 'max_tokens').catch((e: unknown) => {
      // OpenAI's newer models refuse max_tokens, naming the field they take instead
      if (newer.has(key) || !(e instanceof Refused && e.status === 400 && e.message.includes('max_completion_tokens'))) throw e;
      newer.add(key);
      return send('max_completion_tokens');
    });
    const lost = `The connection to ${s.host} was lost.`;
    if (response.headers.get('content-type')?.includes('application/json')) {
      const { text } = await readUpTo(response, MAX_ERROR_BYTES);
      if (!(parsed(text) as { error?: unknown } | undefined)?.error) throw new AiError(`The server at ${s.host} did not stream its answer.`);
      throw new Refused(serverWords(text, s.key), response.status);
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
        // an error before anything of the answer refuses the request, as an error status does
        if (chunk?.error) throw said || calls.length > 0 ? new AiError(serverWords(data, s.key)) : new Refused(serverWords(data, s.key), response.status);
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
    // pictures stay in the history for the turn in which they came
    dropPictures(c.turns.flat(), GONE);
    // a server that has not heard the conversation is told what was said
    const messages: Message[] = [{ role: 'user', content: c.turns.length === 0 ? turn.earlier + turn.text : turn.text }];
    c.turns.push(messages);
    const key = `${s.address}\n${model}`;
    const blind = (): boolean => refused.has(key) || sees.get(key) === false;
    const note = (): void => {
      if (c.noted) return;
      c.noted = true;
      turn.onNote?.(BLIND_NOTE);
    };
    const release = inUse(s);
    try {
      let how: 'done' | 'limit' = 'limit';
      const read = { chars: 0 };
      for (let round = 0; round < MAX_ROUNDS; round++) {
        c.cut = trim(c.turns, chars) || c.cut;
        const reply = (): Promise<{ calls: Call[]; finish: string | null }> => withSignal(signal, (own) => ask(s, model, requested(c), turn, messages, own, read));
        const { calls, finish } = await reply().catch(async (e: unknown) => {
          // the server took what it was sent before, so only the newest results can be what it refuses
          const newest = messages.slice(messages.findLastIndex((m) => m.role === 'assistant') + 1);
          if (!refusesPictures(e) || !holdsPictures(newest)) throw e;
          // the model may read no pictures: once more without them, and if that goes through it reads none
          const restore = dropPictures(newest, UNSEEN);
          const again = await reply().catch((second: unknown) => {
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
        for (const call of calls) {
          signal.throwIfAborted();
          const result = await callTool(call, turn, signal);
          if (result.content.some(isPicture)) {
            // oMLX says which models read pictures: asked once, before a model's first picture goes
            if (s.omlx && !sees.has(key) && !asked.has(key)) await listModels(s, signal).then(() => asked.add(key), () => signal.throwIfAborted());
            if (blind()) note();
          }
          messages.push(toResult(call, forModel(result.content, blind())));
        }
        if (finish !== 'length' && calls.length === 0) how = 'done';
        if (finish === 'length' || calls.length === 0) break;
      }
      // a model that said nothing at all, neither a word nor a call, failed
      const silent = !messages.some((m) => m.role === 'assistant' && (m.tool_calls || /\S/.test(m.content)));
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
      let omlx = false;
      try {
        const s = server();
        omlx = s.omlx;
        const release = inUse(s);
        try {
          return { backend: o.id, ready: true, models: await listModels(s), where: placeOf(s.address) };
        } finally {
          release?.();
        }
      } catch (e) {
        // without a list the menu offers the model that Settings name (renderer/ai/conversation.ts)
        if (e instanceof AiError) return { backend: o.id, ready: false, message: e.message, ...(e instanceof Refused && e.status === 404 && !omlx ? { noList: true as const } : {}) };
        throw e;
      }
    },

    async run(turn: AiTurn): Promise<'done' | 'limit'> {
      if (turn.signal.aborted) throw new AiError('Stopped.');
      const s = server();
      const model = turn.model || s.model;
      if (!model) throw new AiError('Choose a model first, in the menu at the top of the side bar.');
      let c = conversations.get(turn.conversation);
      if (!c) conversations.set(turn.conversation, (c = { turns: [], cut: false, running: null, noted: false }));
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
