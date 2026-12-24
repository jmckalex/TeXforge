/**
 * The client for Claude at an endpoint that speaks Anthropic's Messages API (main/ai/anthropic.ts),
 * against a small server in this file that answers as the documentation shows it: the events of a
 * stream (platform.claude.com/docs/en/build-with-claude/streaming), the list of models and the
 * errors.
 */

import http, { type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { ANTHROPIC_ADDRESS, createAnthropicBackend } from '../src/main/ai/anthropic.ts';
import { AiError, type AiTurn } from '../src/main/ai/backend.ts';
import { LEFT_OUT, SYSTEM_PROMPT, withContext } from '../src/main/ai/prompt.ts';
import type { AiContext } from '../src/shared/ai-api.ts';
import type { AiEffort } from '../src/shared/ai-effort.ts';
import type { AiToolAnswer, AiToolContent, AiToolSpec } from '../src/shared/ai-tool-set.ts';
import { AI_TOOLS } from '../src/shared/ai-tools.ts';

// ------------------------------------------------------------------ the server

interface Received {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  // the request's JSON body
  body: any;
}
type Answer = (res: ServerResponse, request: Received) => void;

let server: http.Server;
let address = '';
let received: Received[] = [];
/** The answers to the next messages, in order; `otherwise` when there are none left. */
let answers: Answer[] = [];
let otherwise: Answer;
/** What every question about the models gets. */
let models: Answer;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const request = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: text ? JSON.parse(text) : undefined };
      received.push(request);
      (request.method === 'GET' ? models : (answers.shift() ?? otherwise))(res, request);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  received = [];
  answers = [];
  otherwise = json(500, { type: 'error', error: { type: 'api_error', message: 'an unexpected request' } });
  models = page([listed('claude-test')]);
});

const posts = (): Received[] => received.filter((r) => r.method === 'POST');
const host = () => new URL(address).host;

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Answer => (res) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const apiError = (status: number, type: string, message: string, headers: Record<string, string> = {}, details?: object): Answer =>
  json(status, { type: 'error', error: { type, message, ...(details ? { details } : {}) }, request_id: 'req_011CSHoEeqs5C35K2UUqR7Fy' }, headers);

// ---------------------------------------------- the list of models, as GET /v1/models has it

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
function capabilities(o: { efforts?: string[]; adaptive?: boolean; enabled?: boolean; pictures?: boolean } = {}) {
  const { efforts = LEVELS, adaptive = true, enabled = false, pictures = true } = o;
  return {
    effort: { supported: efforts.length > 0, ...Object.fromEntries(LEVELS.map((l) => [l, { supported: efforts.includes(l) }])) },
    image_input: { supported: pictures },
    thinking: {
      supported: adaptive || enabled,
      types: { adaptive: { supported: adaptive }, between_tools: { supported: false }, disabled: { supported: true }, enabled: { supported: enabled } },
    },
  };
}
function listed(id: string, more: object = {}) {
  return { type: 'model', id, display_name: `Name of ${id}`, capabilities: capabilities(), created_at: '2026-09-21T00:00:00Z', max_input_tokens: 1_000_000, max_tokens: 128_000, ...more };
}
function page(data: Array<{ id: string }>, has_more = false): Answer {
  return json(200, { data, has_more, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null });
}

// ---------------------------------------------- a stream's events, as the documentation has them

const sse = (...events: object[]): string => events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const START = {
  type: 'message_start',
  message: { id: 'msg_1nZdL29xx5MUA1yADyHTEsnR8uuvGzszyY', type: 'message', role: 'assistant', content: [], model: 'claude-opus-5-6', stop_reason: null, stop_sequence: null, usage: { input_tokens: 25, output_tokens: 1 } },
};
const PING = { type: 'ping' };
const begins = (index: number, content_block: object) => ({ type: 'content_block_start', index, content_block });
const delta = (index: number, d: object) => ({ type: 'content_block_delta', index, delta: d });
const ends = (index: number) => ({ type: 'content_block_stop', index });
const text = (index: number, ...parts: string[]) => [begins(index, { type: 'text', text: '' }), ...parts.map((t) => delta(index, { type: 'text_delta', text: t })), ends(index)];
const SIGNATURE = 'EqQBCgIYAhIM1gbcDa9GJwZA2b3hGgxBdjrkzLoky3dl1pkiMOYds...';
const thinking = (index: number, thought: string, signature = SIGNATURE) => [
  begins(index, { type: 'thinking', thinking: '', signature: '' }),
  delta(index, { type: 'thinking_delta', thinking: thought }),
  delta(index, { type: 'signature_delta', signature }),
  ends(index),
];
const toolUse = (index: number, id: string, name: string, ...pieces: string[]) => [
  begins(index, { type: 'tool_use', id, name, input: {} }),
  ...pieces.map((partial_json) => delta(index, { type: 'input_json_delta', partial_json })),
  ends(index),
];
const stops = (stop_reason: string | null) => [{ type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 15 } }, { type: 'message_stop' }];

const open = (res: ServerResponse): void => void res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
/** A complete streamed reply with these blocks. */
const reply = (stop: string, ...blocks: object[][]): Answer => (res) => {
  open(res);
  res.end(sse(START, ...blocks.flat(), ...stops(stop)));
};
/** These events, and the end of the response. */
const streams = (...events: object[]): Answer => (res) => {
  open(res);
  res.end(sse(...events));
};
const says = (words: string): Answer => reply('end_turn', text(0, words));
/** A reply that calls tools: each [id, name, arguments]. */
const uses = (...calls: Array<[string, string, string]>): Answer => reply('tool_use', ...calls.map(([id, name, args], i) => toolUse(i, id, name, args)));
const overloaded = { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } };

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** An answer that says `words` and then stays open; `closed` settles when the connection goes. */
function hangs(words = 'Partial'): { answer: Answer; closed: Promise<void> } {
  const closed = deferred();
  return {
    closed: closed.promise,
    answer: (res) => {
      res.on('close', closed.resolve);
      open(res);
      res.write(sse(START, begins(0, { type: 'text', text: '' }), delta(0, { type: 'text_delta', text: words })));
    },
  };
}

// ------------------------------------------------------------------ the client's side

const KEY = 'sk-ant-api03-hidden';

function backend(config: Partial<{ address: string; key: string; model: string; effort: AiEffort | '' }> = {}, fetch: typeof globalThis.fetch = globalThis.fetch, use?: (origin: string) => () => void) {
  return createAnthropicBackend({ id: 'claude', fetch, config: () => ({ address, key: KEY, model: 'claude-test', effort: '', ...config }), ...(use ? { use } : {}) });
}

/** A tool's answer in words. */
const words = (s: string, ok = true): AiToolAnswer => ({ ok, content: [{ type: 'text', text: s }] });

/** A turn as main makes it, with what it heard, which tools were run and what the user was told. */
function turn(over: Partial<AiTurn> = {}) {
  const heard: string[] = [];
  const ran: Array<[string, Record<string, unknown>]> = [];
  const notes: string[] = [];
  const stop = new AbortController();
  const t: AiTurn = {
    conversation: 'c1',
    text: 'Hello',
    style: null,
    earlier: '',
    model: '',
    signal: stop.signal,
    tools: AI_TOOLS,
    tool: async (name, args) => {
      ran.push([name, args]);
      return words(`ran ${name}`);
    },
    onNote: (note) => notes.push(note),
    onText: (s) => heard.push(s),
    onThinking: () => heard.push('(thinking)'),
    ...over,
  };
  return { t, heard, ran, notes, stop };
}

/** The words of the AiError `p` fails with. */
async function failure(p: Promise<unknown>): Promise<string> {
  const e = await p.then(
    () => Promise.reject(new Error('it did not fail')),
    (e: unknown) => e,
  );
  expect(e).toBeInstanceOf(AiError);
  return (e as AiError).message;
}

// what the history has, without its cache marks
const unmarked = (messages: any[]) => messages.map((m) => ({ ...m, content: m.content.map(({ cache_control: _, ...block }: any) => block) }));
const sent = (post: number) => unmarked(posts()[post]!.body.messages);
const user = (s: string) => ({ role: 'user', content: [{ type: 'text', text: s }] });
const assistant = (...blocks: Array<string | object>) => ({ role: 'assistant', content: blocks.map((b) => (typeof b === 'string' ? { type: 'text', text: b } : b)) });
const use = (id: string, name: string, input: object = {}) => ({ type: 'tool_use', id, name, input });
const result = (id: string, s: string, is_error = false) => ({ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: s }], ...(is_error ? { is_error } : {}) });
const results = (...blocks: object[]) => ({ role: 'user', content: blocks });
/** Where the cache marks of a request are: 'system', and message.block. */
function marks(post: number): string[] {
  const { system, messages } = posts()[post]!.body;
  const out = system.some((b: any) => b.cache_control) ? ['system'] : [];
  messages.forEach((m: any, i: number) => m.content.forEach((b: any, j: number) => b.cache_control && out.push(`${i}.${j}`)));
  return out;
}

// ------------------------------------------------------------------ the tests

describe('an answer', () => {
  test('is streamed as the documentation shows it; ping and unknown events are passed over', async () => {
    answers = [
      streams(
        START,
        begins(0, { type: 'text', text: '' }),
        PING,
        delta(0, { type: 'text_delta', text: 'Hello' }),
        { type: 'some_event_to_come', index: 0 },
        delta(0, { type: 'citations_delta', citation: {} }),
        delta(0, { type: 'text_delta', text: '!' }),
        ends(0),
        begins(1, { type: 'a_block_to_come' }),
        delta(1, { type: 'a_delta_to_come', text: 'no' }),
        ends(1),
        ...stops('end_turn'),
      ),
    ];
    const one = turn();
    expect(await backend().run(one.t)).toBe('done');
    expect(one.heard).toEqual(['Hello', '!']);
    expect(received.map((r) => [r.method, r.url])).toEqual([
      ['GET', '/v1/models?limit=200'],
      ['POST', '/v1/messages'],
    ]);
    const { headers, body } = posts()[0]!;
    expect([headers['x-api-key'], headers.authorization, headers['anthropic-version'], headers['content-type']]).toEqual([KEY, `Bearer ${KEY}`, '2026-10-21', 'application/json']);
    expect(body).toEqual({
      model: 'claude-test',
      max_tokens: 64_000,
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello', cache_control: { type: 'ephemeral' } }] }],
      stream: true,
      tools: AI_TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })),
      thinking: { type: 'adaptive' },
    });
  });

  test('to Anthropic’s own address the key goes as x-api-key only; redirects are refused', async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fake = (async (input: string | URL, init: RequestInit = {}) => {
      requests.push({ url: String(input), init });
      if (init.method === 'GET') return new Response(JSON.stringify({ data: [listed('claude-test')], has_more: false }), { headers: { 'content-type': 'application/json' } });
      return new Response(sse(START, ...text(0, 'Hi.'), ...stops('end_turn')), { headers: { 'content-type': 'text/event-stream' } });
    }) as typeof globalThis.fetch;
    const b = backend({ address: '' }, fake);
    expect(ANTHROPIC_ADDRESS).toBe('https://api.anthropic.com');
    await b.run(turn().t);
    expect(requests.map((r) => r.url)).toEqual(['https://api.anthropic.com/v1/models?limit=200', 'https://api.anthropic.com/v1/messages']);
    for (const { init } of requests) {
      expect(init.redirect).toBe('error');
      expect(Object.keys(init.headers as object)).not.toContain('Authorization');
      expect((init.headers as Record<string, string>)['x-api-key']).toBe(KEY);
    }
    expect((await b.state()).ready && (await b.state())).toMatchObject({ where: 'api.anthropic.com' });
  });

  test.each([
    ['', '/v1'],
    ['/', '/v1'],
    ['/v1', '/v1'],
    ['/v1/', '/v1'],
    ['/v1/messages', '/v1'],
    ['/v1/messages/', '/v1'],
    ['/gateway', '/gateway/v1'],
    ['/gateway/v1', '/gateway/v1'],
    ['/gateway/v1/messages', '/gateway/v1'],
  ])('the address may end in %j', async (end, base) => {
    answers = [says('Hi.')];
    await backend({ address: `${address}${end}` }).run(turn().t);
    expect(received.map((r) => r.url)).toEqual([`${base}/models?limit=200`, `${base}/messages`]);
  });

  test('the key is needed for Anthropic, and plain http to a public host is refused: nothing is sent', async () => {
    const tried: unknown[] = [];
    const none = (async (...a: unknown[]) => (tried.push(a), Promise.reject(new Error('no')))) as typeof globalThis.fetch;
    expect(await failure(backend({ address: '', key: ' ' }, none).run(turn().t))).toBe('Enter your Claude API key in Settings.');
    expect(await failure(backend({ address: `${ANTHROPIC_ADDRESS}/v1/messages`, key: '' }, none).run(turn().t))).toBe('Enter your Claude API key in Settings.');
    expect(await failure(backend({ address: 'http://example.com' }, none).run(turn().t))).toBe('Use https:// for example.com: plain http:// is only for this Mac, private networks and Tailscale.');
    expect(await failure(backend({ model: '' }, none).run(turn().t))).toBe('Choose a model first, in the menu at the top of the side bar.');
    expect(tried).toEqual([]);
  });

  test('another server may need no key', async () => {
    answers = [says('Hi.')];
    await backend({ key: '' }).run(turn().t);
    expect([posts()[0]?.headers['x-api-key'], posts()[0]?.headers.authorization]).toEqual([undefined, undefined]);
  });

  test('Korean text cut between two pieces in the middle of a character', async () => {
    answers = [
      (res) => {
        const bytes = Buffer.from(sse(START, ...text(0, '안녕하세요, 논문을 고칠게요.'), ...stops('end_turn')));
        const cut = bytes.indexOf(Buffer.from('하')) + 1;
        open(res);
        res.write(bytes.subarray(0, cut));
        setTimeout(() => res.end(bytes.subarray(cut)), 30);
      },
    ];
    const one = turn();
    await backend().run(one.t);
    expect(one.heard.join('')).toBe('안녕하세요, 논문을 고칠게요.');
  });

  test('of more than 4 million characters is ended', async () => {
    const long = 'a'.repeat(1_000_000);
    answers = [reply('end_turn', text(0, long, long, long, long, 'b'))];
    expect(await failure(backend().run(turn().t))).toBe('The answer was too long, so TeXforge ended it.');
  });
});

describe('thinking and effort', () => {
  test('thinking is said, never shown; its blocks go back unchanged with the tool’s result, and are gone once the turn is over', async () => {
    const redacted = { type: 'redacted_thinking', data: 'EmwKAhgBEgy3va3pzix/LafPsn4aDFIT2Xlxh0L5L8rLVyIwxtE3rAFBa8cr3qpPkNRj2YfWXGmKDxH4mPnZ5sQ7vB9URj2pLmNf3pQkqGx' };
    answers = [
      reply('tool_use', thinking(0, 'I need to find the GCD of 1071 and 462.'), [begins(1, redacted), ends(1)], text(2, 'Let me look.'), toolUse(3, 'toolu_1', 'read_file', '{"path":', ' "main.tex"}')),
      reply('end_turn', thinking(0, '', 'EuYBCkQYAiJA'), text(1, 'Done.')),
      says('Yes.'),
    ];
    const b = backend();
    const one = turn();
    await b.run(one.t);
    expect(one.heard.filter((h) => h !== '(thinking)')).toEqual(['Let me look.', 'Done.']);
    expect(one.heard.indexOf('(thinking)')).toBe(0);
    const kept = { type: 'thinking', thinking: 'I need to find the GCD of 1071 and 462.', signature: SIGNATURE };
    expect(sent(1)).toEqual([user('Hello'), assistant(kept, redacted, 'Let me look.', use('toolu_1', 'read_file', { path: 'main.tex' })), results(result('toolu_1', 'ran read_file'))]);
    expect(marks(1)).toEqual(['system', '2.0']);
    await b.run(turn({ text: 'Again' }).t);
    expect(sent(2)).toEqual([
      user('Hello'),
      assistant('Let me look.', use('toolu_1', 'read_file', { path: 'main.tex' })),
      results(result('toolu_1', 'ran read_file')),
      assistant('Done.'),
      user('Again'),
    ]);
  });

  test.each([
    ['adaptive thinking where the model takes it', {}, { type: 'adaptive' }],
    ['a budget where it takes only that', { capabilities: capabilities({ adaptive: false, enabled: true }), max_tokens: 64_000 }, { type: 'enabled', budget_tokens: 4096 }],
    ['half of a small most for the budget', { capabilities: capabilities({ adaptive: false, enabled: true }), max_tokens: 4000 }, { type: 'enabled', budget_tokens: 2000 }],
    ['none where half is too little to think in', { capabilities: capabilities({ adaptive: false, enabled: true }), max_tokens: 2000 }, undefined],
    ['none for a model that does not think', { capabilities: capabilities({ adaptive: false }) }, undefined],
    ['none where nothing is known', { capabilities: null }, undefined],
  ])('%s', async (_what, more, expected) => {
    models = page([listed('claude-test', more)]);
    answers = [says('Hi.')];
    await backend().run(turn().t);
    expect(posts()[0]?.body.thinking).toEqual(expected);
  });

  test.each<[AiEffort | '', string[] | null, string | undefined]>([
    ['', LEVELS, undefined],
    ['xhigh', LEVELS, 'xhigh'],
    ['max', ['low', 'medium', 'high'], 'high'],
    ['low', ['medium', 'high'], undefined],
    ['high', [], undefined],
    ['max', null, 'max'],
  ])('effort %j on a model that takes %j goes as %j', async (effort, efforts, expected) => {
    models = page([listed('claude-test', { capabilities: efforts && capabilities({ efforts }) })]);
    answers = [says('Hi.')];
    await backend({ effort }).run(turn().t);
    expect(posts()[0]?.body.output_config).toEqual(expected && { effort: expected });
  });

  test.each([
    ['what the list says, up to 64 000', { max_tokens: 128_000 }, 64_000],
    ['what the list says', { max_tokens: 8192 }, 8192],
    ['16 384 where it says nothing', { max_tokens: null }, 16_384],
  ])('max_tokens is %s', async (_what, more, expected) => {
    models = page([listed('claude-test', more)]);
    answers = [says('Hi.')];
    await backend().run(turn().t);
    expect(posts()[0]?.body.max_tokens).toBe(expected);
  });
});

describe('the models', () => {
  test('all the list names, in its order, with its names, efforts and pictures', async () => {
    models = page([
      listed('claude-opus-5-6', { display_name: 'Claude Opus 5.6' }),
      listed('claude-haiku-4-5', { display_name: 'Claude Haiku 4.5', capabilities: capabilities({ efforts: [], adaptive: false, enabled: true, pictures: false }) }),
      listed('local', { display_name: '', capabilities: null }),
    ]);
    expect(await backend().state()).toEqual({
      backend: 'claude',
      ready: true,
      where: 'On this Mac',
      models: [
        { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', efforts: LEVELS, pictures: true },
        { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', efforts: [], pictures: false },
        { id: 'local', label: 'local' },
      ],
    });
  });

  test('more than one page is followed', async () => {
    models = (res, r) => (r.url.includes('after_id=b%2Fc') ? page([listed('d')]) : page([listed('a'), listed('b/c')], true))(res, r);
    const s = await backend().state();
    expect(s.ready && s.models.map((m) => m.id)).toEqual(['a', 'b/c', 'd']);
    expect(received.map((r) => r.url)).toEqual(['/v1/models?limit=200', '/v1/models?limit=200&after_id=b%2Fc']);
  });

  test('up to 200 models', async () => {
    const many = (from: number) => Array.from({ length: 150 }, (_, i) => listed(`m${from + i}`));
    models = (res, r) => (r.url.includes('after_id') ? page(many(150), true) : page(many(0), true))(res, r);
    const s = await backend().state();
    expect(s.ready && s.models).toHaveLength(200);
    expect(received).toHaveLength(2);
  });

  test('a list that goes on with the same models ends', async () => {
    models = page([listed('a')], true);
    const s = await backend().state();
    expect(s.ready && s.models.map((m) => m.id)).toEqual(['a']);
    expect(received).toHaveLength(2);
  });

  test('a server without a list is ready if the settings name a model, and else says what to do', async () => {
    models = json(404, { detail: 'Not Found' });
    expect(await backend({ model: 'claude-x' }).state()).toEqual({ backend: 'claude', ready: true, where: 'On this Mac', models: [] });
    expect(await backend({ model: '' }).state()).toEqual({
      backend: 'claude',
      ready: false,
      message: `The server at ${host()} has no list of models; check the address in Settings, or enter the model’s name there.`,
    });
  });

  test('not ready: a refused key, an answer that is no list, a redirect, a server that is not there', async () => {
    const why = async (config: Parameters<typeof backend>[0] = {}) => {
      const s = await backend(config).state();
      return s.ready ? 'ready' : s.message;
    };
    models = apiError(401, 'authentication_error', `invalid x-api-key ${KEY}`);
    expect(await why()).toBe(`The server at ${host()} refused the key; check it in Settings.`);
    expect(await why({ key: '' })).toBe(`The server at ${host()} asks for a key; enter it in Settings.`);
    models = json(200, { nothing: true });
    expect(await why()).toBe(`The server at ${host()} did not send a list of models.`);
    models = json(302, '', { location: '/login' });
    expect(await why()).toMatch(/redirected the request/);
    expect(await why({ address: 'http://127.0.0.1:1' })).toBe('The server at 127.0.0.1:1 does not answer.');
  });

  test('a model the list does not name is asked for by its name, once', async () => {
    models = (res, r) =>
      (r.url.startsWith('/v1/models?')
        ? page([listed('claude-test')])
        : r.url === '/v1/models/claude-haiku-4-5'
          ? json(200, listed('claude-haiku-4-5-20251001', { capabilities: capabilities({ efforts: [], adaptive: false, enabled: true }), max_tokens: 64_000 }))
          : apiError(404, 'not_found_error', 'model not found'))(res, r);
    answers = [says('Hi.'), says('Hi.')];
    const b = backend({ model: 'claude-haiku-4-5', effort: 'high' });
    await b.run(turn().t);
    await b.run(turn().t);
    expect(posts()[0]?.body.thinking).toEqual({ type: 'enabled', budget_tokens: 4096 });
    expect(posts()[1]?.body.output_config).toBeUndefined();
    expect(received.filter((r) => r.method === 'GET').map((r) => r.url)).toEqual(['/v1/models?limit=200', '/v1/models/claude-haiku-4-5']);
  });

  test('nothing is asked before a message or a check, and the list of a check is used by the messages', async () => {
    const b = backend();
    expect(received).toEqual([]);
    await b.state();
    answers = [says('Hi.')];
    await b.run(turn().t);
    expect(received.map((r) => r.method)).toEqual(['GET', 'POST']);
  });
});

/** The documentation's get_weather, whose arguments it streams. */
const WEATHER: AiToolSpec = {
  name: 'get_weather',
  title: 'Weather',
  description: 'Get the current weather in a given location',
  readOnly: true,
  schema: { type: 'object', properties: { location: { type: 'string', maxLength: 100 } }, required: ['location'], additionalProperties: false },
};

describe('tool calls', () => {
  test('one call, its arguments in pieces as the documentation streams them, run and sent back', async () => {
    answers = [
      reply('tool_use', text(0, 'Okay', ',', ' let', "'s", ' check'), toolUse(1, 'toolu_01T1x1fJ34qAmk2tNTrN7Up6', 'get_weather', '', '{"location":', ' "San', ' Francisc', 'o,', ' CA"}')),
      says('Sunny.'),
    ];
    const one = turn({ tools: [WEATHER] });
    expect(await backend().run(one.t)).toBe('done');
    expect(one.ran).toEqual([['get_weather', { location: 'San Francisco, CA' }]]);
    expect(sent(1)).toEqual([
      user('Hello'),
      assistant("Okay, let's check", use('toolu_01T1x1fJ34qAmk2tNTrN7Up6', 'get_weather', { location: 'San Francisco, CA' })),
      results(result('toolu_01T1x1fJ34qAmk2tNTrN7Up6', 'ran get_weather')),
    ]);
  });

  test('several in one reply run in order, and their results go back in one message', async () => {
    answers = [uses(['a', 'list_files', ''], ['b', 'read_file', '{"path":"절.tex"}']), says('Done.')];
    const one = turn();
    await backend().run(one.t);
    expect(one.ran).toEqual([
      ['list_files', {}],
      ['read_file', { path: '절.tex' }],
    ]);
    expect(sent(1).slice(1)).toEqual([
      assistant(use('a', 'list_files'), use('b', 'read_file', { path: '절.tex' })),
      results(result('a', 'ran list_files'), result('b', 'ran read_file')),
    ]);
  });

  test('that are wrong are told what was wrong as their result, and not run', async () => {
    answers = [uses(['a', 'read_file', '{"path":'], ['b', 'read_file', '{"path":3}'], ['c', 'write_file', '{}'], ['d', 'read_file', '[1]']), says('I see.')];
    const one = turn();
    await backend().run(one.t);
    expect(one.ran).toEqual([]);
    const [, said, answered] = sent(1);
    // what is no JSON object goes back as {}
    expect(said.content.map((b: any) => b.input)).toEqual([{}, { path: 3 }, {}, {}]);
    expect(answered).toEqual(
      results(
        result('a', 'The arguments are not valid JSON; send them again as one JSON object.', true),
        result('b', 'Invalid arguments: arguments.path must be a string.', true),
        result('c', 'There is no tool called write_file; the tools are read_file, list_files, edit_file, insert_at_cursor, problems.', true),
        result('d', 'Invalid arguments: arguments must be an object.', true),
      ),
    );
  });

  test('a refusal or a failure of the window is an error result for the model', async () => {
    answers = [uses(['a', 'problems', '{}'], ['b', 'list_files', '{}']), says('I see.')];
    await backend().run(
      turn({
        tool: async (name) => {
          if (name === 'problems') return words('Nothing has been typeset yet.', false);
          throw new Error('The window did not answer.');
        },
      }).t,
    );
    expect(sent(1)[2]).toEqual(results(result('a', 'Nothing has been typeset yet.', true), result('b', 'The tool failed: The window did not answer.', true)));
  });

  test('go on for at most 25 rounds', async () => {
    otherwise = uses(['a', 'list_files', '{}']);
    const b = backend();
    expect(await b.run(turn().t)).toBe('limit');
    expect(posts()).toHaveLength(25);
    answers = [says('Yes.')];
    await b.run(turn({ text: 'Go on' }).t);
    const messages = sent(25);
    expect(messages).toHaveLength(1 + 25 * 2 + 1 + 1);
    expect(messages.slice(-2)).toEqual([assistant('The answer was cut off at its limit.'), user('Go on')]);
  });

  test('64 in one reply, no more', async () => {
    const many = (n: number) => uses(...Array.from({ length: n }, (_, i): [string, string, string] => [`t${i}`, 'list_files', '{}']));
    answers = [many(64), says('Done.'), many(65)];
    expect(await backend().run(turn().t)).toBe('done');
    const one = turn();
    expect(await failure(backend().run(one.t))).toBe('The model called too many tools at once.');
    expect(one.ran).toEqual([]);
  });

  test('without tools none are named; a history with calls names them still, but lets none be called', async () => {
    answers = [says('Hi.'), uses(['a', 'list_files', '{}']), says('Done.'), says('Hi.'), uses(['b', 'list_files', '{}']), says('I cannot.')];
    await backend().run(turn({ tools: [] }).t);
    expect(Object.keys(posts()[0]!.body)).not.toContain('tools');
    expect(Object.keys(posts()[0]!.body)).not.toContain('tool_choice');
    const b = backend();
    await b.run(turn().t);
    const none = turn({ tools: [] });
    await b.run(none.t);
    expect(posts()[3]?.body.tools).toEqual(posts()[2]?.body.tools);
    expect(posts()[3]?.body.tool_choice).toEqual({ type: 'none' });
    // and a call all the same is refused
    const again = turn({ tools: [] });
    await b.run(again.t);
    expect(again.ran).toEqual([]);
    expect(sent(5).at(-1)).toEqual(results(result('b', 'There is no tool called list_files; you have no tools now.', true)));
  });
});

describe('every stop reason has an outcome', () => {
  test.each([
    ['end_turn', 'done'],
    ['stop_sequence', 'done'],
    ['max_tokens', 'limit'],
    ['model_context_window_exceeded', 'limit'],
    ['server_timeout', 'limit'],
    ['a_reason_to_come', 'done'],
  ])('%s: %s', async (reason, how) => {
    answers = [reply(reason, text(0, 'Text.'))];
    expect(await backend().run(turn().t)).toBe(how);
  });

  test('a cut off reply runs no call and keeps none in the history', async () => {
    answers = [reply('max_tokens', thinking(0, 'Hm.'), toolUse(1, 'a', 'edit_file', '{"path":"ma')), says('Yes.')];
    const b = backend();
    const one = turn();
    expect(await b.run(one.t)).toBe('limit');
    expect(one.ran).toEqual([]);
    expect(posts()).toHaveLength(1);
    await b.run(turn({ text: 'Again' }).t);
    expect(sent(1)).toEqual([user('Hello'), assistant('The answer was cut off at its limit.'), user('Again')]);
  });

  test('pause_turn: the reply goes back as it is, for another round', async () => {
    answers = [reply('pause_turn', thinking(0, 'Hm.'), text(1, 'Looking.')), says(' Done.')];
    const one = turn();
    expect(await backend().run(one.t)).toBe('done');
    expect(sent(1)).toEqual([user('Hello'), assistant({ type: 'thinking', thinking: 'Hm.', signature: SIGNATURE }, 'Looking.')]);
    // a cache mark never stands on a thinking block
    expect(marks(1)).toEqual(['system', '1.1']);
  });

  test('refusal: a sentence, and the declined turn leaves the history', async () => {
    answers = [says('One.'), reply('refusal', text(0, 'I can')), says('Two.')];
    const b = backend();
    await b.run(turn({ text: 'First' }).t);
    expect(await failure(b.run(turn({ text: 'Declined' }).t))).toBe('Claude declined to answer this, so the message was left out of what it remembers.');
    await b.run(turn({ text: 'Third' }).t);
    expect(sent(2)).toEqual([user('First'), assistant('One.'), user('Third')]);
  });

  test('schema_enforcement_failed: nothing is run, and the reply is not kept', async () => {
    answers = [reply('schema_enforcement_failed', text(0, 'Hm'), toolUse(1, 'a', 'list_files', '{}')), says('Yes.')];
    const b = backend();
    const one = turn();
    expect(await failure(b.run(one.t))).toBe('The model’s tool call did not fit the tool, so nothing was run.');
    expect(one.ran).toEqual([]);
    await b.run(turn({ text: 'Again' }).t);
    expect(sent(1)).toEqual([user('Hello'), assistant('The answer failed.'), user('Again')]);
  });
});

describe('failures are a sentence', () => {
  const run = async (config: Parameters<typeof backend>[0] = {}) => failure(backend(config).run(turn().t));

  test.each<[string, Answer, () => string]>([
    ['a refused key', apiError(401, 'authentication_error', 'invalid x-api-key'), () => `The server at ${host()} refused the key; check it in Settings.`],
    ['a key that may not', apiError(403, 'permission_error', 'Your API key does not have permission.'), () => `The server at ${host()} does not allow this with your key: Your API key does not have permission.`],
    ['no credit', apiError(402, 'billing_error', 'Check your payment details.'), () => `The server at ${host()} says there is no credit or a billing problem: Check your payment details.`],
    ['a model that is not there', apiError(404, 'not_found_error', 'model: claude-test'), () => `The server at ${host()} does not have the model claude-test.`],
    ['an address without the Messages API', json(404, '<html>Not Found</html>'), () => `The server at ${host()} has no Messages API at this address; check the address in Settings.`],
    ['a request that is too large', apiError(413, 'request_too_large', 'Request exceeds the maximum allowed number of bytes.'), () => `The request is too large for ${host()}; start a new conversation, or ask about less at once.`],
    ['the server’s own words', apiError(400, 'invalid_request_error', 'max_tokens: must be greater than 0'), () => 'max_tokens: must be greater than 0'],
    ['a body that is no JSON', (res) => void res.writeHead(502, { 'content-type': 'text/html' }).end('<html>\n  Bad gateway\n</html>'), () => '<html> Bad gateway </html>'],
    ['an empty body', json(500, ''), () => `The server at ${host()} answered with error 500.`],
    ['a redirect', json(307, '', { location: 'http://127.0.0.1:1/v1/messages' }), () => `The server at ${host()} redirected the request, which TeXforge refuses; check the address in Settings.`],
    ['an answer that is no stream', json(200, { type: 'message', content: [] }), () => `The server at ${host()} did not stream its answer.`],
    ['an error that is no stream', json(200, { type: 'error', error: { type: 'api_error', message: 'busy' } }), () => 'busy'],
    ['what cannot be read', (res) => (open(res), void res.end('data: <html>\n\n')), () => `The server at ${host()} sent something TeXforge cannot read.`],
  ])('%s', async (_what, answer, expected) => {
    answers = [answer];
    expect(await run()).toBe(expected());
    expect(posts()).toHaveLength(1);
  });

  test.each<[string, Answer, () => string]>([
    ['too many requests', apiError(429, 'rate_limit_error', 'Number of request tokens has exceeded your limit.', { 'retry-after': '0' }), () => `The server at ${host()} says there were too many requests; wait a moment, then send the message again.`],
    ['an overloaded server', apiError(529, 'overloaded_error', 'Overloaded', { 'retry-after': '0' }), () => `The server at ${host()} is overloaded; try again in a moment.`],
    ['an overloaded server that answers 503', apiError(503, 'overloaded_error', 'Overloaded', { 'retry-after': '0' }), () => `The server at ${host()} is overloaded; try again in a moment.`],
    ['an error event before anything of the answer', (res) => (res.writeHead(200, { 'content-type': 'text/event-stream', 'retry-after': '0' }), void res.end(sse(START, PING, overloaded))), () => `The server at ${host()} is overloaded; try again in a moment.`],
  ])('%s is tried again, twice at most', async (_what, answer, expected) => {
    otherwise = answer;
    expect(await run()).toBe(expected());
    expect(posts()).toHaveLength(3);
    expect(posts()[2]?.body).toEqual(posts()[0]?.body);
    received = [];
    answers = [answer, answer];
    otherwise = says('Hi.');
    const one = turn();
    expect(await backend().run(one.t)).toBe('done');
    expect(one.heard).toEqual(['Hi.']);
    expect(posts()).toHaveLength(3);
  });

  test.each([
    ['the time it names, in seconds', { 'retry-after': '1' }, 1000],
    ['a second where it names none', {}, 1000],
  ])('before another try it waits %s', async (_what, headers, least) => {
    answers = [apiError(429, 'rate_limit_error', 'slow down', headers), says('Hi.')];
    const started = Date.now();
    await backend().run(turn().t);
    expect(Date.now() - started).toBeGreaterThanOrEqual(least - 20);
    expect(posts()).toHaveLength(2);
  });

  test.each([
    ['in seconds', '3600'],
    ['as a date', new Date(Date.now() + 3_600_000).toUTCString()],
  ])('never longer than 30 seconds, also for a time %s; Stop ends the wait at once', async (_what, after) => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    answers = [apiError(529, 'overloaded_error', 'Overloaded', { 'retry-after': after }), says('Yes.')];
    const b = backend();
    const one = turn();
    const failed = failure(b.run(one.t));
    await vi.waitFor(() => expect(timers.mock.calls.map((c) => c[1])).toContain(30_000));
    timers.mockRestore();
    one.stop.abort();
    expect(await failed).toBe('Stopped.');
    expect(posts()).toHaveLength(1);
    await b.run(turn({ text: 'Again' }).t);
    expect(sent(1)).toEqual([user('Hello'), assistant('Stopped by the user.'), user('Again')]);
  });

  test.each([
    ['the server says not to', apiError(429, 'rate_limit_error', 'slow down', { 'x-should-retry': 'false', 'retry-after': '0' }), () => `The server at ${host()} says there were too many requests; wait a moment, then send the message again.`],
    [
      'the spending limit is reached',
      apiError(429, 'rate_limit_error', 'You have reached your API usage limits.', {}, { error_code: 'enforced_spend_limit_reached' }),
      () => `Your account at ${host()} has reached its spending limit: You have reached your API usage limits.`,
    ],
    ['the trouble is another', apiError(500, 'api_error', 'Internal server error'), () => 'Internal server error'],
  ])('no other try where %s', async (_what, answer, expected) => {
    answers = [answer, says('Hi.')];
    expect(await run()).toBe(expected());
    expect(posts()).toHaveLength(1);
  });

  test('an error event in the middle ends the answer, and what was said stays', async () => {
    answers = [streams(START, begins(0, { type: 'text', text: '' }), delta(0, { type: 'text_delta', text: 'Half' }), overloaded), says('Yes.')];
    const b = backend();
    const one = turn();
    expect(await failure(b.run(one.t))).toBe(`The server at ${host()} is overloaded; try again in a moment.`);
    expect(one.heard).toEqual(['Half']);
    await b.run(turn({ text: 'Again' }).t);
    expect(sent(1)).toEqual([user('Hello'), assistant('Half'), user('Again')]);
  });

  test('a stream that stops short is a lost connection; a call of it is not run', async () => {
    answers = [streams(START, ...toolUse(0, 'a', 'list_files', '{}')), says('Yes.')];
    const b = backend();
    const one = turn();
    expect(await failure(b.run(one.t))).toBe(`The connection to ${host()} was lost.`);
    expect(one.ran).toEqual([]);
    await b.run(turn({ text: 'Again' }).t);
    expect(sent(1)).toEqual([user('Hello'), assistant('The answer failed.'), user('Again')]);
  });

  test('the key is in none of the messages', async () => {
    const quoted = `bad request with x-api-key: ${KEY} and Bearer ${KEY}`;
    const said: string[] = [];
    for (const answer of [apiError(400, 'invalid_request_error', quoted), json(500, quoted), streams(START, { type: 'error', error: { type: 'api_error', message: quoted } })]) {
      answers = [answer];
      said.push(await run());
    }
    models = apiError(400, 'invalid_request_error', quoted);
    const state = await backend().state();
    said.push(state.ready ? '' : state.message);
    const throws = (async () => Promise.reject(new TypeError(`fetch failed: ${quoted}`))) as typeof globalThis.fetch;
    said.push(await failure(backend({}, throws).run(turn().t)));
    expect(said).toHaveLength(5);
    for (const message of said) expect(message).not.toContain(KEY);
    expect(said[0]).toBe('bad request with x-api-key: [key] and Bearer [key]');
    expect(said[4]).toBe(`The server at ${host()} does not answer.`);
  });
});

describe('stopping', () => {
  test('during the text closes the connection at once, keeps what was said, and the next message works', async () => {
    const waiting = hangs('Half a');
    answers = [waiting.answer, says('Yes.')];
    const b = backend();
    const one = turn();
    one.t.onText = () => one.stop.abort();
    expect(await failure(b.run(one.t))).toBe('Stopped.');
    await waiting.closed;
    await b.run(turn({ text: 'Again' }).t);
    expect(sent(1)).toEqual([user('Hello'), assistant('Half a'), user('Again')]);
  });

  test('during a tool does not wait for the window, and answers every call', async () => {
    answers = [uses(['a', 'list_files', '{}'], ['b', 'problems', '{}']), says('Yes.')];
    const b = backend();
    const one = turn({ tool: (name) => (name === 'list_files' ? Promise.resolve(words('main.tex')) : new Promise(() => {})) });
    const failed = failure(b.run(one.t));
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    one.stop.abort();
    expect(await failed).toBe('Stopped.');
    await b.run(turn({ text: 'Again' }).t);
    expect(sent(1).slice(2)).toEqual([
      results(result('a', 'main.tex'), result('b', 'Stopped by the user.', true)),
      // the history ends with words of the assistant
      assistant('Stopped by the user.'),
      user('Again'),
    ]);
  });

  test('before anything is sent sends nothing', async () => {
    const one = turn();
    one.stop.abort();
    expect(await failure(backend().run(one.t))).toBe('Stopped.');
    expect(received).toEqual([]);
  });

  test('during the question about the model ends at once, and nothing of the message is sent', async () => {
    const list = models;
    models = () => {};
    const b = backend();
    const one = turn();
    const failed = failure(b.run(one.t));
    await vi.waitFor(() => expect(received).toHaveLength(1));
    one.stop.abort();
    const stopped = Date.now();
    expect(await failed).toBe('Stopped.');
    expect(Date.now() - stopped).toBeLessThan(1000);
    expect(posts()).toEqual([]);
    models = list;
    answers = [says('Yes.')];
    await b.run(turn({ text: 'Again' }).t);
    expect(sent(0)).toEqual([user('Hello'), assistant('Stopped by the user.'), user('Again')]);
  });

  test('a message sent while another is being answered ends that answer first', async () => {
    const waiting = hangs('Partial');
    answers = [waiting.answer, says('Two.')];
    const b = backend();
    const first = failure(b.run(turn({ text: 'One' }).t));
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(await b.run(turn({ text: 'Again' }).t)).toBe('done');
    expect(await first).toBe('Stopped.');
    expect(sent(1)).toEqual([user('One'), assistant('Partial'), user('Again')]);
  });

  test('forget() and dispose() stop what is running and drop the history', async () => {
    const one = hangs();
    const two = hangs();
    answers = [one.answer, two.answer, says('Yes.')];
    const b = backend();
    const first = failure(b.run(turn({ conversation: 'a' }).t));
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    b.forget('a');
    expect(await first).toBe('Stopped.');
    await one.closed;
    const second = failure(b.run(turn({ conversation: 'b' }).t));
    await vi.waitFor(() => expect(posts()).toHaveLength(2));
    b.dispose();
    expect(await second).toBe('Stopped.');
    await two.closed;
    await b.run(turn({ conversation: 'a', text: 'Again' }).t);
    expect(sent(2)).toEqual([user('Again')]);
  });
});

describe('the history', () => {
  test('is kept for each conversation; one the server has not heard begins with the words so far', async () => {
    answers = [says('A.'), says('B.'), says('C.')];
    const b = backend();
    await b.run(turn({ text: 'One', earlier: '<earlier>\nUser: 전에\n</earlier>\n' }).t);
    await b.run(turn({ text: 'Two', earlier: '<earlier>\nUser: One\n</earlier>\n' }).t);
    await b.run(turn({ conversation: 'c2', text: 'Three' }).t);
    expect(sent(1)).toEqual([user('<earlier>\nUser: 전에\n</earlier>\nOne'), assistant('A.'), user('Two')]);
    expect(sent(2)).toEqual([user('Three')]);
  });

  test('has cache marks on the system prompt, on the message that began the turn before, and on the last block', async () => {
    answers = [says('One.'), reply('tool_use', thinking(0, 'Hm.'), toolUse(1, 'a', 'list_files', '{}')), says('Two.'), says('Three.')];
    const b = backend();
    await b.run(turn({ text: 'First' }).t);
    await b.run(turn({ text: 'Second' }).t);
    await b.run(turn({ text: 'Third' }).t);
    expect([marks(0), marks(1), marks(2), marks(3)]).toEqual([
      ['system', '0.0'],
      ['system', '0.0', '2.0'],
      ['system', '0.0', '4.0'],
      ['system', '2.0', '6.0'],
    ]);
  });

  test('above 400 000 characters loses whole turns from the front, and says so', async () => {
    answers = [says('old'), says('new'), says('newer')];
    const b = backend();
    await b.run(turn({ text: 'a'.repeat(390_000) }).t);
    await b.run(turn({ text: 'b'.repeat(20_000) }).t);
    expect(sent(1)).toEqual([user(`${LEFT_OUT}\n\n${'b'.repeat(20_000)}`)]);
    await b.run(turn({ text: 'c' }).t);
    expect(sent(2)).toEqual([user(`${LEFT_OUT}\n\n${'b'.repeat(20_000)}`), assistant('new'), user('c')]);
  });

  test('is not cut between the rounds of an answer that has thought, as its thinking is signed over what came before', async () => {
    answers = [says('old'), reply('tool_use', thinking(0, 'Hm.'), toolUse(1, 'a', 'list_files', '{}')), says('Done.'), says('Yes.')];
    const b = backend();
    await b.run(turn({ text: 'a'.repeat(390_000) }).t);
    await b.run(turn({ tool: async () => words('f'.repeat(60_000)) }).t);
    expect(sent(2)).toHaveLength(5);
    await b.run(turn({ text: 'Next' }).t);
    expect(sent(3)[0]).toEqual(user(`${LEFT_OUT}\n\nHello`));
    expect(sent(3)).toHaveLength(5);
  });

  test('loses the style’s rules once the switch is off', async () => {
    const CONTEXT: AiContext = { file: 'main.tex', line: 1, column: 1, selection: null, around: '     1| <cursor>', section: null, openFiles: [], mainFile: null, engine: 'pdflatex', errors: 0 };
    const styled = withContext('One', CONTEXT, 'apa7');
    answers = [says('A.'), says('B.'), says('C.')];
    const b = backend();
    await b.run(turn({ text: styled, style: 'apa7' }).t);
    await b.run(turn({ text: withContext('Two', CONTEXT, 'apa7'), style: 'apa7' }).t);
    expect(sent(1)[0]).toEqual(user(styled));
    await b.run(turn({ text: withContext('Three', CONTEXT, null), style: null }).t);
    expect(sent(2)[0]).toEqual(user(withContext('One', CONTEXT, null)));
    expect(sent(2)[2]).toEqual(user(withContext('Two', CONTEXT, null)));
  });

  test.each([
    ['an error of the server', json(500, '')],
    ['an empty answer', reply('end_turn')],
    ['nothing but thinking', reply('end_turn', thinking(0, 'Hm.'))],
    ['nothing but empty lines', says('\n\n')],
  ])('after %s says that the answer failed', async (_what, first) => {
    answers = [first, says('Yes.')];
    const b = backend();
    await b.run(turn().t).catch(() => undefined);
    await b.run(turn({ text: 'Again' }).t);
    expect(sent(1)).toEqual([user('Hello'), assistant('The answer failed.'), user('Again')]);
  });

  test('after an edit and then nothing says Done', async () => {
    answers = [uses(['a', 'edit_file', '{"path":"main.tex","old_text":"a","new_text":"b"}']), reply('end_turn'), says('Yes.')];
    const b = backend();
    await b.run(turn().t);
    await b.run(turn({ text: 'Again' }).t);
    expect(sent(2).slice(-2)).toEqual([assistant('Done.'), user('Again')]);
  });

  test('the server is in use while it is asked, however the answer ends', async () => {
    let held = 0;
    const seen: number[] = [];
    const inUse = (origin: string) => {
      expect(origin).toBe(address);
      held++;
      return () => void held--;
    };
    const counted = (then: Answer): Answer => (res, r) => (seen.push(held), then(res, r));
    models = counted(page([listed('claude-test')]));
    answers = [counted(uses(['a', 'problems', '{}'])), counted(says('Done.')), counted(json(500, ''))];
    const b = backend({}, globalThis.fetch, inUse);
    await b.run(turn().t);
    expect(held).toBe(0);
    await b.run(turn().t).catch(() => undefined);
    await b.state();
    expect(seen).toEqual([1, 1, 1, 1, 1]);
    expect(held).toBe(0);
  });
});

// ------------------------------------------------------------------ pictures

const PAGE: AiToolSpec = {
  name: 'page_image',
  title: 'A page as a picture',
  description: 'A typeset page as a picture.',
  readOnly: true,
  schema: { type: 'object', properties: { page: { type: 'integer', minimum: 1 } }, required: ['page'], additionalProperties: false },
};
const png = (data: string): AiToolContent => ({ type: 'image', data, mimeType: 'image/png' });
const image = (data: string, media_type = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type, data } });
/** A turn whose page_image answers with a word and a picture. */
const looking = (over: Partial<AiTurn> = {}) => turn({ tools: [PAGE], tool: async (_name, a) => ({ ok: true, content: [{ type: 'text', text: '1쪽' }, png(`P${String(a['page'])}`)] }), ...over });
const look = (page: number, id: string): Answer => uses([id, 'page_image', `{"page":${page}}`]);

const UNSEEN = 'A picture was here, but this model cannot see pictures: use the tools that answer in words.';
const TOO_LARGE = 'A picture was left out because it is larger than 5 MB: ask for a smaller part of the page, or for fewer dots per inch.';
const GONE = 'A picture was here; it is not kept. Call the tool again to see it.';
const NOTE = 'This model does not read pictures, so it works without them.';

const pictures = (post: number): string[] =>
  posts()[post]!.body.messages.flatMap((m: any) => m.content.flatMap((b: any) => (b.type === 'tool_result' ? (b.content ?? []).filter((c: any) => c.type === 'image').map((c: any) => c.source.data) : [])));
const shown = (id: string, ...content: Array<string | object>) => ({ type: 'tool_result', tool_use_id: id, content: content.map((c) => (typeof c === 'string' ? { type: 'text', text: c } : c)) });

describe('pictures from tools', () => {
  test('go in the tool’s result, as the documentation has them', async () => {
    answers = [look(1, 'a'), says('I see it.')];
    const one = turn({ tools: [PAGE], tool: async () => ({ ok: true, content: [{ type: 'text', text: '1쪽' }, png('P1'), { type: 'image', data: 'BBBB', mimeType: 'image/webp' }] }) });
    await backend().run(one.t);
    expect(sent(1)[2]).toEqual(results(shown('a', '1쪽', image('P1'), image('BBBB', 'image/webp'))));
    expect(marks(1)).toEqual(['system', '2.0']);
    expect(one.notes).toEqual([]);
  });

  test('of a tool that failed go with no error mark, which may forbid them', async () => {
    answers = [look(1, 'a'), says('I see it.')];
    await backend().run(turn({ tools: [PAGE], tool: async () => ({ ok: false, content: [{ type: 'text', text: 'Errors.' }, png('P1')] }) }).t);
    expect(sent(1)[2]).toEqual(results(shown('a', 'Errors.', image('P1'))));
  });

  test('a result without words or pictures goes without content', async () => {
    answers = [look(1, 'a'), says('I see.')];
    await backend().run(turn({ tools: [PAGE], tool: async () => words('') }).t);
    expect(sent(1)[2]).toEqual(results({ type: 'tool_result', tool_use_id: 'a' }));
  });

  test('stay for their turn; when the next message comes a sentence takes their place', async () => {
    answers = [look(1, 'a'), look(2, 'b'), says('Done.'), says('Yes.')];
    const b = backend();
    await b.run(looking().t);
    expect(pictures(2)).toEqual(['P1', 'P2']);
    await b.run(turn({ text: 'Again', tools: [PAGE] }).t);
    expect(sent(3)[2]).toEqual(results(shown('a', '1쪽', GONE)));
    expect(sent(3)[4]).toEqual(results(shown('b', '1쪽', GONE)));
    expect(pictures(3)).toEqual([]);
  });

  test('to a model that the list says reads none, a sentence, and the user one note', async () => {
    models = page([listed('claude-test', { capabilities: capabilities({ pictures: false }) })]);
    answers = [look(1, 'a'), look(2, 'b'), says('Done.'), look(3, 'c'), says('Done.')];
    const b = backend();
    const one = looking();
    await b.run(one.t);
    expect(sent(1)[2]).toEqual(results(shown('a', '1쪽', UNSEEN)));
    expect(pictures(2)).toEqual([]);
    expect(one.notes).toEqual([NOTE]);
    const two = looking({ text: 'Again' });
    await b.run(two.t);
    expect(two.notes).toEqual([]);
    expect(pictures(4)).toEqual([]);
  });

  test('a server that refuses one is asked once more without it; then none go to that model there', async () => {
    const refusal = apiError(400, 'invalid_request_error', 'messages.2.content.0.tool_result.content.1: image content is not supported by this model');
    answers = [look(1, 'a'), refusal, says('Fine.'), look(2, 'b'), says('Fine.'), look(3, 'c'), says('Seen.')];
    const b = backend();
    const one = looking();
    expect(await b.run(one.t)).toBe('done');
    expect(pictures(1)).toEqual(['P1']);
    expect(sent(2)[2]).toEqual(results(shown('a', '1쪽', UNSEEN)));
    expect(one.notes).toEqual([NOTE]);
    const two = looking({ conversation: 'c2' });
    await b.run(two.t);
    expect(pictures(4)).toEqual([]);
    expect(two.notes).toEqual([NOTE]);
    const three = looking({ conversation: 'c3', model: 'claude-other' });
    await b.run(three.t);
    expect(pictures(6)).toEqual(['P3']);
  });

  /** A reply that thinks and then looks at a page. */
  const thinksAndLooks = (page: number, id: string): Answer => reply('tool_use', thinking(0, 'Hm.'), toolUse(1, id, 'page_image', `{"page":${page}}`));

  test('one refused after the model thought about an earlier picture: only the later one goes, as the thinking is signed over the earlier', async () => {
    const tooLarge = apiError(400, 'invalid_request_error', 'messages.4.content.0.tool_result.content.1.image.source.base64.data: At least one of the image dimensions exceed max allowed size for many-image requests: 2000 pixels');
    answers = [thinksAndLooks(1, 'a'), thinksAndLooks(2, 'b'), tooLarge, says('Done.'), look(3, 'c'), says('Seen.')];
    const b = backend();
    const one = looking();
    expect(await b.run(one.t)).toBe('done');
    expect(pictures(3)).toEqual(['P1']);
    expect(sent(3).slice(0, 4)).toEqual(sent(2).slice(0, 4));
    expect(sent(3)[4]).toEqual(results(shown('b', '1쪽', UNSEEN)));
    // the model reads pictures, so nothing is said, and it gets the next ones
    expect(one.notes).toEqual([]);
    await b.run(looking({ conversation: 'c2' }).t);
    expect(pictures(5)).toEqual(['P3']);
  });

  test('a refusal of a request whose newest results hold no picture is not tried again', async () => {
    const no = apiError(400, 'invalid_request_error', 'no');
    answers = [look(1, 'a'), reply('tool_use', thinking(0, 'Hm.'), toolUse(1, 'b', 'list_files', '{}')), no, says('Never.')];
    const one = looking({ tools: [PAGE, ...AI_TOOLS], tool: async (name) => (name === 'page_image' ? { ok: true, content: [png('P1')] } : words('main.tex')) });
    expect(await failure(backend().run(one.t))).toBe('no');
    expect(posts()).toHaveLength(3);
  });

  test('a refusal that comes without the picture too is the server’s own, and pictures go on', async () => {
    const no = apiError(400, 'invalid_request_error', 'no');
    answers = [look(1, 'a'), no, no, look(2, 'b'), says('Seen.')];
    const b = backend();
    expect(await failure(b.run(looking().t))).toBe('no');
    await b.run(looking({ text: 'Again' }).t);
    expect(sent(3)[2]).toEqual(results(shown('a', '1쪽', GONE)));
    expect(pictures(4)).toEqual(['P2']);
  });

  test('one over 5 MB is not sent, one of 5 MB is', async () => {
    const most = 'y'.repeat(5 * 1024 * 1024);
    answers = [look(1, 'a'), says('Done.')];
    await backend().run(turn({ tools: [PAGE], tool: async () => ({ ok: true, content: [png(`${most}y`), png(most), { type: 'image', data: 'AAAA', mimeType: 'image/bmp' }] }) }).t);
    expect(pictures(1).map((p) => p.length)).toEqual([most.length]);
    const [{ content }] = sent(1)[2].content;
    expect(content.map((c: any) => c.text ?? c.type)).toEqual([TOO_LARGE, 'image', 'A picture of the kind image/bmp was left out: the model takes PNG, JPEG, GIF and WebP.']);
  });

  test('a picture counts as 6000 characters of the history', async () => {
    answers = [says('old'), uses(['a', 'page_image', '{"page":1}'], ['b', 'page_image', '{"page":2}']), says('Done.')];
    const b = backend();
    await b.run(turn({ text: 'a'.repeat(390_000) }).t);
    await b.run(looking().t);
    expect(sent(1)).toHaveLength(3);
    // with the two pictures the history is too long: the first turn goes, as no thinking is bound to it
    expect(sent(2)).toHaveLength(3);
    expect(sent(2)[0]).toEqual(user(`${LEFT_OUT}\n\nHello`));
  });
});
