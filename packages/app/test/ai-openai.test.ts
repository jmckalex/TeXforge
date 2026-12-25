/**
 * The client for OpenAI-compatible servers (main/ai/openai.ts), against a small server in this
 * file that answers as such servers do, oMLX's /v1/models/status among it.
 */

import http, { type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import net, { type AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { AiError, type AiTurn } from '../src/main/ai/backend.ts';
import { createOpenAiBackend } from '../src/main/ai/openai.ts';
import { LEFT_OUT, SYSTEM_PROMPT, withContext } from '../src/main/ai/prompt.ts';
import { AI_TOOLS } from '../src/shared/ai-tools.ts';
import type { AiContext } from '../src/shared/ai-api.ts';
import type { AiToolAnswer, AiToolContent, AiToolSpec } from '../src/shared/ai-tool-set.ts';
import { checkSchema } from '../src/mcp/schema.ts';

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
/** The next requests' answers, in order; `otherwise` when there are none left. */
let answers: Answer[] = [];
let otherwise: Answer;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const request = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: text ? JSON.parse(text) : undefined };
      received.push(request);
      (answers.shift() ?? otherwise)(res, request);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  received = [];
  answers = [];
  otherwise = json(500, { error: { message: 'an unexpected request' } });
});

const events = (...data: unknown[]): string => data.map((d) => `data: ${typeof d === 'string' ? d : JSON.stringify(d)}\n\n`).join('');
const delta = (d: object, finish: string | null = null): object => ({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: d, finish_reason: finish }] });
const open = (res: ServerResponse): void => void res.writeHead(200, { 'content-type': 'text/event-stream' });
/** A complete streamed answer. */
const reply = (...chunks: object[]): Answer => (res) => {
  open(res);
  res.end(events(...chunks, '[DONE]'));
};
const says = (content: string): Answer => reply(delta({ content }), delta({}, 'stop'));
const call = (name: string, args: string, id = 'call_1', index = 0): object => delta({ tool_calls: [{ index, id, type: 'function', function: { name, arguments: args } }] });
const calls = (...deltas: object[]): Answer => reply(...deltas, delta({}, 'tool_calls'));
const json = (status: number, body: unknown, headers: Record<string, string> = {}): Answer => (res) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** An answer that sends `text` and then stays open; `closed` settles when the connection goes. */
function hangs(text = 'Partial'): { answer: Answer; closed: Promise<void> } {
  const closed = deferred();
  return {
    closed: closed.promise,
    answer: (res) => {
      res.on('close', closed.resolve);
      open(res);
      res.write(events(delta({ content: text })));
    },
  };
}

// ------------------------------------------------------------------ the client's side

function backend(config: Partial<{ address: string; key: string; model: string; omlx: boolean }> = {}, fetch: typeof globalThis.fetch = globalThis.fetch, use?: (origin: string) => () => void) {
  return createOpenAiBackend({ id: 'openai', fetch, config: () => ({ address, key: '', model: 'test-model', ...config }), ...(use ? { use } : {}) });
}

/** A tool's answer in words. */
const words = (text: string, ok = true): AiToolAnswer => ({ ok, content: [{ type: 'text', text }] });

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

const system = { role: 'system', content: SYSTEM_PROMPT };
const user = (content: string) => ({ role: 'user', content });
const assistant = (content: string) => ({ role: 'assistant', content });
const host = () => new URL(address).host;

/**
 * As a strict chat template reads a history: without the system prompt, the calls and their results
 * the user and the assistant take turns, each with words; and a result is never left to the user.
 */
function takesTurns(messages: any[]): void {
  const said = messages.slice(1).filter((m) => m.role !== 'tool' && !m.tool_calls);
  expect(said.map((m) => m.role)).toEqual(said.map((_, i) => (i % 2 ? 'assistant' : 'user')));
  for (const m of said) expect(m.content).toMatch(/\S/);
  messages.forEach((m, i) => m.role === 'tool' && expect(['tool', 'assistant']).toContain(messages[i + 1]?.role));
}

// ------------------------------------------------------------------ the tests

describe('an answer', () => {
  test('is streamed; reasoning is thinking, never text', async () => {
    answers = [
      reply(
        delta({ role: 'assistant', content: '' }), // oMLX's keep-alive
        delta({ reasoning_content: 'Let me see.' }),
        delta({ reasoning: ' More.' }),
        delta({ content: 'Hel' }),
        delta({ content: 'lo' }),
        delta({}, 'stop'),
        { choices: [], usage: { total_tokens: 3 } },
      ),
    ];
    const { t, heard } = turn();
    const b = backend();
    expect(b.id).toBe('openai');
    expect(await b.run(t)).toBe('done');
    expect(heard).toEqual(['(thinking)', '(thinking)', 'Hel', 'lo']);

    const [r] = received;
    expect([r?.method, r?.url, r?.headers.authorization]).toEqual(['POST', '/v1/chat/completions', undefined]);
    expect(r?.headers['content-type']).toBe('application/json');
    const { tools, ...body } = r!.body;
    expect(body).toEqual({ model: 'test-model', messages: [system, user('Hello')], stream: true, tool_choice: 'auto', max_tokens: 16384 });
    expect(tools.map((x: any) => [x.type, x.function.name])).toEqual(AI_TOOLS.map((x) => ['function', x.name]));
    expect(tools[0].function).toMatchObject({ description: AI_TOOLS[0]!.description, parameters: { type: 'object', required: ['path'], additionalProperties: false } });
  });

  test('the key goes along if there is one, and the turn’s model goes before the settings’', async () => {
    answers = [says('a'), says('b')];
    await backend({ key: ' sk-test\n' }).run(turn({ model: 'other-model' }).t);
    expect(received[0]?.headers.authorization).toBe('Bearer sk-test');
    expect(received[0]?.body.model).toBe('other-model');
    expect(await failure(backend({ model: '' }).run(turn().t))).toMatch(/^Choose a model/);
    expect(received).toHaveLength(1);
  });

  test('the tools’ schemas fit TeXforge’s validator, and go out without maxLength', async () => {
    expect(AI_TOOLS.map((t) => t.name)).toEqual(['read_file', 'list_files', 'edit_file', 'insert_at_cursor', 'problems']);
    expect(AI_TOOLS.map((t) => t.readOnly)).toEqual([true, true, false, false, true]);
    expect(AI_TOOLS.flatMap((t) => checkSchema(t.schema))).toEqual([]);
    // llama.cpp turns a long maxLength into a grammar that it then refuses, with the whole request
    answers = [says('a')];
    await backend().run(turn().t);
    expect(JSON.stringify(received[0]?.body.tools)).not.toContain('maxLength');
    expect(JSON.stringify(received[0]?.body.tools)).toContain('minLength');
  });

  test('that ends at its length limit is a limit', async () => {
    answers = [reply(delta({ content: 'A long' }), delta({}, 'length'))];
    expect(await backend().run(turn().t)).toBe('limit');
  });

  test('is complete with [DONE] or with a finish reason', async () => {
    answers = [
      reply(delta({ content: 'no finish reason' })),
      (res) => {
        open(res);
        res.end(events(delta({ content: 'no [DONE]' }, 'stop')));
      },
    ];
    expect(await backend().run(turn().t)).toBe('done');
    expect(await backend().run(turn().t)).toBe('done');
  });
});

describe('tool calls', () => {
  test('that arrive in pieces are put together, run, and their results sent back', async () => {
    answers = [
      reply(
        delta({ content: 'Reading.' }),
        delta({ tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '' } }] }),
        delta({ tool_calls: [{ index: 0, function: { arguments: '{"path":"ma' } }] }),
        delta({ tool_calls: [{ index: 0, function: { arguments: 'in.tex"}' } }] }),
        delta({}, 'tool_calls'),
      ),
      says('Done.'),
    ];
    const { t, heard, ran } = turn();
    expect(await backend().run(t)).toBe('done');
    expect(ran).toEqual([['read_file', { path: 'main.tex' }]]);
    expect(heard).toEqual(['Reading.', 'Done.']);
    expect(received[1]?.body.messages).toEqual([
      system,
      user('Hello'),
      { role: 'assistant', content: 'Reading.', tool_calls: [{ id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{"path":"main.tex"}' } }] },
      { role: 'tool', tool_call_id: 'call_a', content: 'ran read_file' },
    ]);
  });

  test('two in one answer run in order, also with their pieces mixed; no arguments are {}', async () => {
    answers = [
      calls(
        delta({ tool_calls: [{ index: 1, id: 'b', function: { name: 'list_files' } }] }),
        delta({ tool_calls: [{ index: 0, id: 'a', function: { name: 'edit_file', arguments: '{"path":"main.tex",' } }] }),
        delta({ tool_calls: [{ index: 0, function: { arguments: '"old_text":"a","new_text":""}' } }] }),
      ),
      says('Done.'),
    ];
    const { t, ran } = turn();
    await backend().run(t);
    expect(ran).toEqual([
      ['edit_file', { path: 'main.tex', old_text: 'a', new_text: '' }],
      ['list_files', {}],
    ]);
    const messages = received[1]?.body.messages;
    expect(messages[2].tool_calls.map((c: any) => [c.id, c.function.arguments])).toEqual([['a', '{"path":"main.tex","old_text":"a","new_text":""}'], ['b', '{}']]);
    expect(messages.slice(3).map((m: any) => m.tool_call_id)).toEqual(['a', 'b']);
  });

  test('without an ID or an index, as some servers send them, still get an answer each', async () => {
    answers = [calls(delta({ tool_calls: [{ function: { name: 'problems', arguments: '{}' } }] })), calls(delta({ tool_calls: [{ function: { name: 'problems', arguments: '{}' } }] })), says('Done.')];
    const { t, ran } = turn();
    await backend().run(t);
    expect(ran).toHaveLength(2);
    const messages = received[2]?.body.messages;
    const [a, b] = [messages[2].tool_calls[0].id, messages[4].tool_calls[0].id];
    expect([messages[3].tool_call_id, messages[5].tool_call_id]).toEqual([a, b]);
    expect(a).not.toBe(b);
  });

  test('that are wrong are told what was wrong, and not run', async () => {
    answers = [
      calls(
        call('read_file', '{"path": "main.tex"', 'a', 0),
        call('delete_file', '{"path":"main.tex"}', 'b', 1),
        call('edit_file', '{"path":"main.tex","old_text":"a"}', 'c', 2),
        call('read_file', '["main.tex"]', 'd', 3),
        call('read_file', '{"path":"main.tex","from_line":0}', 'e', 4),
      ),
      says('Sorry.'),
    ];
    const { t, ran } = turn();
    expect(await backend().run(t)).toBe('done');
    expect(ran).toEqual([]);
    const messages = received[1]?.body.messages;
    expect(messages.slice(3).map((m: any) => m.content)).toEqual([
      'The arguments are not valid JSON; send them again as one JSON object.',
      'There is no tool called delete_file; the tools are read_file, list_files, edit_file, insert_at_cursor, problems.',
      'Invalid arguments: arguments.new_text is required.',
      'Invalid arguments: arguments must be an object.',
      'Invalid arguments: arguments.from_line must be at least 1.',
    ]);
    // the server must be able to read its own history: what was not an object goes back as {}
    expect(messages[2].tool_calls.map((c: any) => c.function.arguments)).toEqual(['{}', '{"path":"main.tex"}', '{"path":"main.tex","old_text":"a"}', '{}', '{"path":"main.tex","from_line":0}']);
  });

  test('a refusal or a failure of the window is a result for the model', async () => {
    answers = [calls(call('problems', '{}', 'a', 0), call('list_files', '{}', 'b', 1)), says('I see.')];
    const { t } = turn({
      tool: async (name) => {
        if (name === 'problems') return words('Nothing has been typeset yet.', false);
        throw new Error('The window did not answer.');
      },
    });
    expect(await backend().run(t)).toBe('done');
    expect(received[1]?.body.messages.slice(3).map((m: any) => m.content)).toEqual(['Nothing has been typeset yet.', 'The tool failed: The window did not answer.']);
  });

  test('go on for at most 25 rounds', async () => {
    otherwise = calls(call('problems', '{}'));
    const { t, ran } = turn();
    const b = backend();
    expect(await b.run(t)).toBe('limit');
    expect(received).toHaveLength(25);
    expect(ran).toHaveLength(25);
    // every call has its result, so the conversation goes on
    answers = [says('Yes?')];
    expect(await b.run(turn({ text: 'Go on' }).t)).toBe('done');
    const messages = received[25]?.body.messages;
    expect(messages).toHaveLength(1 + 1 + 25 * 2 + 1 + 1);
    expect(messages.at(-3).role).toBe('tool');
    expect(messages.at(-2)).toEqual(assistant('The answer was cut off at its limit.'));
    takesTurns(messages);
  });
});

describe('stopping', () => {
  test('closes the connection at once, and the next message still works', async () => {
    const hanging = hangs();
    answers = [hanging.answer, says('Sure.')];
    const b = backend();
    const first = turn();
    first.t.onText = () => first.stop.abort();
    expect(await failure(b.run(first.t))).toBe('Stopped.');
    await hanging.closed; // the server sees it, and stops too
    await b.run(turn({ text: 'Again' }).t);
    expect(received[1]?.body.messages).toEqual([system, user('Hello'), assistant('Partial'), user('Again')]);
  });

  test('during a tool call does not wait for the window, and answers every call', async () => {
    answers = [calls(call('problems', '{}', 'a', 0), call('list_files', '{}', 'b', 1)), says('ok')];
    const b = backend();
    const first = turn();
    let runs = 0;
    first.t.tool = () => {
      runs++;
      setTimeout(() => first.stop.abort(), 5);
      return new Promise(() => {}); // the window never answers
    };
    expect(await failure(b.run(first.t))).toBe('Stopped.');
    expect(runs).toBe(1);
    await b.run(turn({ text: 'Again' }).t);
    const messages = received[1]?.body.messages;
    expect(messages.slice(3)).toEqual([
      { role: 'tool', tool_call_id: 'a', content: 'Stopped by the user.' },
      { role: 'tool', tool_call_id: 'b', content: 'Stopped by the user.' },
      // some templates refuse a message of the user straight after a tool's result
      assistant('Stopped by the user.'),
      user('Again'),
    ]);
  });

  test('before anything is sent sends nothing', async () => {
    const { t, stop } = turn();
    stop.abort();
    expect(await failure(backend().run(t))).toBe('Stopped.');
    expect(received).toEqual([]);
  });

  test('a message sent while another is being answered ends that answer first', async () => {
    const hanging = hangs();
    answers = [hanging.answer, says('Second.')];
    const b = backend();
    const heard = deferred();
    const first = b.run(turn({ onText: heard.resolve }).t);
    const failed = failure(first);
    await heard.promise;
    expect(await b.run(turn({ text: 'Again' }).t)).toBe('done');
    expect(await failed).toBe('Stopped.');
    expect(received[1]?.body.messages).toEqual([system, user('Hello'), assistant('Partial'), user('Again')]);
  });

  test('forget() drops one conversation and stops its answer', async () => {
    const hanging = hangs();
    answers = [says('one'), hanging.answer, says('new'), says('other')];
    const b = backend();
    await b.run(turn({ conversation: 'other' }).t);
    const heard = deferred();
    const failed = failure(b.run(turn({ onText: heard.resolve }).t));
    await heard.promise;
    b.forget('c1');
    b.forget('never seen');
    expect(await failed).toBe('Stopped.');
    await hanging.closed;
    await b.run(turn({ text: 'New' }).t);
    expect(received[2]?.body.messages).toEqual([system, user('New')]);
    await b.run(turn({ conversation: 'other', text: 'Still here' }).t);
    expect(received[3]?.body.messages).toEqual([system, user('Hello'), assistant('one'), user('Still here')]);
  });

  test('dispose() drops all and stops what is running', async () => {
    const [one, two] = [hangs(), hangs()];
    answers = [one.answer, two.answer, says('after')];
    const b = backend();
    const heard = [deferred(), deferred()];
    const failed = [failure(b.run(turn({ onText: heard[0]!.resolve }).t)), failure(b.run(turn({ conversation: 'c2', onText: heard[1]!.resolve }).t))];
    await Promise.all(heard.map((h) => h.promise));
    b.dispose();
    expect(await Promise.all(failed)).toEqual(['Stopped.', 'Stopped.']);
    await Promise.all([one.closed, two.closed]);
    await b.run(turn({ text: 'New' }).t);
    expect(received[2]?.body.messages).toEqual([system, user('New')]);
  });
});

describe('the history', () => {
  test('is kept for each conversation, the system prompt once', async () => {
    answers = [says('one'), says('elsewhere'), says('two')];
    const b = backend();
    await b.run(turn({ text: 'first' }).t);
    await b.run(turn({ conversation: 'c2', text: 'other' }).t);
    await b.run(turn({ text: 'second' }).t);
    expect(received[1]?.body.messages).toEqual([system, user('other')]);
    expect(received[2]?.body.messages).toEqual([system, user('first'), assistant('one'), user('second')]);
  });

  test('above 400 000 characters loses whole turns, the oldest first, never the current one', async () => {
    answers = [says('one'), says('two'), says('three'), says('four')];
    const b = backend();
    const long = (c: string, n = 150_000) => c.repeat(n);
    await b.run(turn({ text: long('a') }).t);
    await b.run(turn({ text: long('b') }).t);
    await b.run(turn({ text: long('c') }).t);
    expect(received[1]?.body.messages).toHaveLength(4);
    // what is cut is said: the history then begins with a line about it
    expect(received[2]?.body.messages).toEqual([system, user(`${LEFT_OUT}\n\n${long('b')}`), assistant('two'), user(long('c'))]);
    await b.run(turn({ text: long('d', 500_000) }).t);
    expect(received[3]?.body.messages).toEqual([system, user(`${LEFT_OUT}\n\n${long('d', 500_000)}`)]);
  });

  test('after a cut the line about it stays at the start, once', async () => {
    answers = [says('one'), says('two'), says('three'), says('four')];
    const b = backend();
    const long = (c: string) => c.repeat(150_000);
    for (const c of ['a', 'b', 'c']) await b.run(turn({ text: long(c) }).t);
    await b.run(turn({ text: 'short' }).t);
    expect(received[3]?.body.messages).toEqual([system, user(`${LEFT_OUT}\n\n${long('b')}`), assistant('two'), user(long('c')), assistant('three'), user('short')]);
  });

  test('is trimmed between the rounds of one answer too', async () => {
    answers = [says('old'), calls(call('list_files', '{}')), says('Done.')];
    const b = backend();
    await b.run(turn({ text: 'a'.repeat(390_000) }).t);
    await b.run(turn({ tool: async () => words('f'.repeat(60_000)) }).t);
    expect(received[1]?.body.messages).toHaveLength(4);
    expect(received[2]?.body.messages.map((m: any) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
  });
});

describe('the history takes turns', () => {
  /** An answer that opens and never says a word; `arrived` settles when it is asked for. */
  function silent(): { answer: Answer; arrived: Promise<void> } {
    const arrived = deferred();
    return { arrived: arrived.promise, answer: (res) => (open(res), void arrived.resolve()) };
  }

  test('after Stop before the first word the history says so', async () => {
    const waiting = silent();
    answers = [waiting.answer, says('Yes.')];
    const b = backend();
    const first = turn();
    const failed = failure(b.run(first.t));
    await waiting.arrived;
    first.stop.abort();
    expect(await failed).toBe('Stopped.');
    await b.run(turn({ text: 'Again' }).t);
    expect(received[1]?.body.messages).toEqual([system, user('Hello'), assistant('Stopped by the user.'), user('Again')]);
  });

  test.each([
    ['an error of the server', json(500, { error: { message: 'busy' } })],
    ['an answer that is no stream', json(200, { choices: [] })],
    ['an empty answer', reply(delta({}, 'stop'))],
  ])('after %s the history says that the answer failed', async (_what, first) => {
    answers = [first, says('Yes.')];
    const b = backend();
    await b.run(turn().t).catch(() => undefined);
    await b.run(turn({ text: 'Again' }).t);
    expect(received[1]?.body.messages).toEqual([system, user('Hello'), assistant('The answer failed.'), user('Again')]);
  });

  test('and after a failure that follows a result of a tool', async () => {
    answers = [calls(call('problems', '{}', 'a')), json(500, ''), says('Yes.')];
    const b = backend();
    expect(await failure(b.run(turn().t))).toMatch(/error 500/);
    await b.run(turn({ text: 'Again' }).t);
    expect(received[2]?.body.messages.slice(3)).toEqual([{ role: 'tool', tool_call_id: 'a', content: 'ran problems' }, assistant('The answer failed.'), user('Again')]);
    takesTurns(received[2]?.body.messages);
  });

  const edit = call('edit_file', '{"path":"main.tex","old_text":"a","new_text":"b"}');
  const nothing = reply(delta({}, 'stop'));

  test.each([
    ['an edit and then nothing', [calls(edit), nothing], 'Done.'],
    ['an edit and then empty lines', [calls(edit), says('\n\n')], 'Done.'],
    ['words, an edit and then nothing', [calls(delta({ content: 'Fixing.' }), edit), nothing], 'Done.'],
    ['neither a word nor a call', [nothing], 'The answer failed.'],
    ['nothing but empty lines', [says('\n\n')], 'The answer failed.'],
    ['the length limit before the first word', [reply(delta({ reasoning_content: 'Hm.' }), delta({}, 'length'))], 'The answer was cut off at its limit.'],
    ['the length limit after a call', [reply(edit, delta({}, 'length'))], 'The answer was cut off at its limit.'],
  ])('after %s the history gets words that the window does not', async (_what, first, words) => {
    answers = [...first, says('Yes.')];
    const b = backend();
    const one = turn();
    await b.run(one.t);
    expect(one.heard.join('')).not.toContain(words);
    await b.run(turn({ text: 'Again' }).t);
    const messages = received.at(-1)!.body.messages;
    expect(messages.slice(-2)).toEqual([assistant(words), user('Again')]);
    takesTurns(messages);
  });
});

describe('APA 7th in the history', () => {
  const CONTEXT: AiContext = { file: 'main.tex', line: 1, column: 1, selection: null, around: '     1| <cursor>', section: null, openFiles: [], mainFile: null, engine: 'pdflatex', errors: 0 };
  const styled = (words: string) => withContext(words, CONTEXT, 'apa7');
  const plain = (words: string) => withContext(words, CONTEXT, null);

  test('stays while the switch is on, and leaves every message once it is off', async () => {
    answers = [says('one'), says('two'), says('three'), says('four')];
    const b = backend();
    await b.run(turn({ text: styled('One'), style: 'apa7' }).t);
    await b.run(turn({ text: styled('Two'), style: 'apa7' }).t);
    // as they were sent, so that the server can reuse what it has read
    expect(received[1]?.body.messages).toEqual([system, user(styled('One')), assistant('one'), user(styled('Two'))]);
    await b.run(turn({ text: plain('Three') }).t);
    expect(received[2]?.body.messages).toEqual([system, user(plain('One')), assistant('one'), user(plain('Two')), assistant('two'), user(plain('Three'))]);
    expect(JSON.stringify(received[2]?.body.messages.slice(1))).not.toContain('<style');
    await b.run(turn({ text: styled('Four'), style: 'apa7' }).t);
    expect(received[3]?.body.messages.filter((m: any) => m.content.includes('<style name'))).toEqual([user(styled('Four'))]);
  });

  test('also behind the words of an earlier conversation', async () => {
    answers = [says('one'), says('two')];
    const b = backend();
    const earlier = '<earlier>\nUser: Before\n</earlier>\n';
    await b.run(turn({ text: styled('One'), style: 'apa7', earlier }).t);
    await b.run(turn({ text: plain('Two') }).t);
    expect(received[1]?.body.messages[1]).toEqual(user(earlier + plain('One')));
  });
});

describe('a conversation the server has not heard', () => {
  test('begins with the words so far; one it has heard does not get them again', async () => {
    answers = [says('one'), says('two'), says('three')];
    const b = backend();
    const earlier = '<earlier>\nUser: Before\n</earlier>\n';
    await b.run(turn({ text: 'first', earlier }).t);
    await b.run(turn({ text: 'second', earlier: `${earlier}more` }).t);
    expect(received[1]?.body.messages).toEqual([system, user(`${earlier}first`), assistant('one'), user('second')]);
    b.forget('c1');
    await b.run(turn({ text: 'third', earlier }).t);
    expect(received[2]?.body.messages).toEqual([system, user(`${earlier}third`)]);
  });
});

describe('the origins in use', () => {
  function uses() {
    const used: string[] = [];
    let held = 0;
    return {
      used,
      held: () => held,
      use: (origin: string) => {
        used.push(origin);
        held++;
        return () => void held--;
      },
    };
  }

  test('the server of an answer is in use until the answer is over, however it ends', async () => {
    const { used, held, use } = uses();
    const seen: number[] = [];
    const counted = (then: Answer): Answer => (res, r) => (seen.push(held()), then(res, r));
    answers = [counted(calls(call('problems', '{}'))), counted(says('Done.')), counted(json(500, ''))];
    const b = backend({}, globalThis.fetch, use);
    await b.run(turn({ tool: async () => (seen.push(held()), words('none')) }).t);
    expect(held()).toBe(0);
    await b.run(turn().t).catch(() => undefined);
    expect(seen).toEqual([1, 1, 1, 1]);
    expect(held()).toBe(0);
    expect(used).toEqual([new URL(address).origin, new URL(address).origin]);
    const hanging = hangs();
    answers = [hanging.answer];
    const first = turn();
    first.t.onText = () => first.stop.abort();
    await failure(b.run(first.t));
    expect(held()).toBe(0);
  });

  test('the server is in use while its models are listed, not afterwards', async () => {
    const { used, held, use } = uses();
    const seen: number[] = [];
    otherwise = (res, r) => (seen.push(held()), json(r.url === '/v1/models' ? 200 : 404, { data: [] })(res, r));
    await backend({}, globalThis.fetch, use).state();
    expect(seen).toEqual([1, 1]);
    expect([held(), used]).toEqual([0, [new URL(address).origin]]);
    otherwise = json(401, '');
    await backend({}, globalThis.fetch, use).state();
    expect(held()).toBe(0);
  });
});

describe('while oMLX is used, the words do not send the user to rows that are hidden', () => {
  const run = (config: Parameters<typeof backend>[0]) => failure(backend({ omlx: true, ...config }).run(turn().t));

  test('no server, a refused key, no list of models', async () => {
    expect(await run({ address: 'http://127.0.0.1:1/v1' })).toBe('oMLX does not answer. Is it running?');
    answers = [json(401, ''), json(403, ''), json(404, '')];
    expect(await run({ key: 'no' })).toBe('oMLX refused the key from its own settings.');
    expect(await run({})).toBe('oMLX refused the key from its own settings.');
    const state = await backend({ omlx: true }).state();
    expect(state).toEqual({ backend: 'openai', ready: false, message: 'oMLX sent no list of models.' });
  });

  test('all other sentences are as they were', async () => {
    answers = [json(404, ''), json(500, { error: { message: 'Not enough memory.' } })];
    expect(await run({})).toBe(`The server at ${host()} does not have the model test-model.`);
    expect(await run({})).toBe('Not enough memory.');
  });
});

/**
 * A fetch as Electron's net.fetch: a request is over only when its signal says so, not when its
 * body is left unread. `stays`: the body stays open after its pieces.
 */
function electronLike(answer: (url: string) => { status?: number; type?: string; pieces: string[]; stays?: boolean }) {
  const signals: AbortSignal[] = [];
  let taken = 0;
  const fetch = (async (url: string, init: RequestInit) => {
    const signal = init.signal!;
    signals.push(signal);
    const { status = 200, type = 'text/event-stream', pieces, stays = false } = answer(url);
    let at = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at < pieces.length) {
          const bytes = new TextEncoder().encode(pieces[at++]);
          taken += bytes.length;
          return void controller.enqueue(bytes);
        }
        if (!stays) return void controller.close();
        return new Promise<void>((resolve) => signal.addEventListener('abort', () => (controller.error(signal.reason), resolve()), { once: true }));
      },
    });
    return new Response(body, { status, headers: { 'content-type': type } });
  }) as typeof globalThis.fetch;
  return { fetch, open: () => signals.filter((s) => !s.aborted).length, requests: () => signals.length, taken: () => taken };
}

const MILLION = 1_000_000;
const TOO_LONG = 'The answer was too long, so TeXforge ended it.';
/** One delta of `n` characters. */
const much = (n: number, field = 'content'): object => delta({ [field]: 'x'.repeat(n) });

describe('limits for what is read', () => {
  test('an answer of 4 million characters, with its thinking and its arguments, over all its rounds', async () => {
    answers = [reply(much(2 * MILLION), much(2 * MILLION), delta({}, 'stop'))];
    expect(await backend().run(turn().t)).toBe('done');
    answers = [reply(much(2 * MILLION), much(2 * MILLION), much(1), delta({}, 'stop'))];
    expect(await failure(backend().run(turn().t))).toBe(TOO_LONG);
    const argued = delta({ tool_calls: [{ index: 0, id: 'a', function: { name: 'problems', arguments: ' '.repeat(2 * MILLION) } }] });
    answers = [reply(much(MILLION, 'reasoning_content'), much(MILLION, 'reasoning'), argued, much(1), delta({}, 'tool_calls'))];
    const thought = turn();
    expect(await failure(backend().run(thought.t))).toBe(TOO_LONG);
    expect(thought.ran).toEqual([]);
    // the second round of one answer goes on from the first
    answers = [calls(much(3 * MILLION), call('problems', '{}')), reply(much(2 * MILLION), delta({}, 'stop'))];
    const b = backend();
    const two = turn();
    expect(await failure(b.run(two.t))).toBe(TOO_LONG);
    expect(two.ran).toHaveLength(1);
    // the next answer begins anew
    answers = [reply(much(3 * MILLION), delta({}, 'stop'))];
    expect(await b.run(turn({ text: 'Again' }).t)).toBe('done');
  });

  test('64 tool calls in one reply, no more', async () => {
    const many = (n: number) => calls(...Array.from({ length: n }, (_, i) => call('problems', '{}', `c${i}`, i)));
    answers = [many(64), says('Done.')];
    const within = turn();
    expect(await backend().run(within.t)).toBe('done');
    expect(within.ran).toHaveLength(64);
    answers = [many(65)];
    const beyond = turn();
    expect(await failure(backend().run(beyond.t))).toBe('The model called too many tools at once.');
    expect(beyond.ran).toEqual([]);
  });

  test.each([
    ['an error', 500, 'text/plain'],
    ['an answer that is no stream', 200, 'application/json'],
  ])('of %s no more than 64 KB is read', async (_what, status, type) => {
    const server = electronLike(() => ({ status, type, pieces: Array(1000).fill('x'.repeat(16 << 10)), stays: true }));
    const message = await failure(backend({}, server.fetch).run(turn().t));
    expect(message).toMatch(status === 500 ? /^x{299}…$/ : /did not stream its answer/);
    // what was read, and the piece a stream takes ahead
    expect(server.taken()).toBeLessThanOrEqual(96 << 10);
    expect(server.open()).toBe(0);
  });

  test('a list of models without an end is not read to its end', async () => {
    const server = electronLike(() => ({ type: 'application/json', pieces: Array(10_000).fill(' '.repeat(16 << 10)), stays: true }));
    expect(await backend({}, server.fetch).state()).toMatchObject({ ready: false, message: `The server at ${host()} did not send a list of models.` });
    // two lists, of 4 million bytes at most each
    expect(server.taken()).toBeLessThanOrEqual(9 * MILLION);
    expect(server.open()).toBe(0);
  });
});

describe('a request is ended through its signal, which is all that Electron’s net.fetch hears', () => {
  test.each([
    ['an answer', { pieces: [events(delta({ content: 'Hi' }), delta({}, 'stop'), '[DONE]')], stays: true }],
    ['an error in the stream', { pieces: [events({ error: { message: 'no' } })], stays: true }],
    ['what cannot be read', { pieces: ['data: no JSON\n\n'], stays: true }],
    ['an answer that is too long', { pieces: [events(much(5 * MILLION))], stays: true }],
    ['too many calls', { pieces: [events(...Array.from({ length: 65 }, (_, i) => call('problems', '{}', `c${i}`, i)))], stays: true }],
    ['an error status', { status: 500, type: 'text/plain', pieces: ['busy'] }],
    ['an answer that is no stream', { type: 'application/json', pieces: ['{}'] }],
    ['a stream that stops short', { pieces: [events(delta({ content: 'Hi' }))] }],
  ])('after %s', async (_what, answer) => {
    const server = electronLike(() => answer);
    await backend({}, server.fetch)
      .run(turn().t)
      .catch(() => undefined);
    expect([server.requests(), server.open()]).toEqual([1, 0]);
  });

  test('after the lists of models', async () => {
    const server = electronLike((url) => ({ type: 'application/json', status: url.endsWith('/status') ? 404 : 200, pieces: ['{"data":[]}'] }));
    expect(await backend({}, server.fetch).state()).toMatchObject({ ready: true });
    expect([server.requests(), server.open()]).toEqual([2, 0]);
  });
});

describe('tool calls with the same number, as some servers number every call 0', () => {
  test('are calls of their own if their IDs differ; the same ID, or none, goes on with the call', async () => {
    const piece = (id: string | undefined, args: string, name?: string): object => delta({ tool_calls: [{ index: 0, ...(id === undefined ? {} : { id }), function: { ...(name ? { name } : {}), arguments: args } }] });
    answers = [
      calls(piece('a', '{"path":', 'read_file'), piece('', '"a.tex"}'), piece('b', '{"path":', 'read_file'), piece('b', '"b.tex"'), piece(undefined, '}'), piece('c', '{}', 'list_files')),
      says('Done.'),
    ];
    const { t, ran } = turn();
    expect(await backend().run(t)).toBe('done');
    expect(ran).toEqual([['read_file', { path: 'a.tex' }], ['read_file', { path: 'b.tex' }], ['list_files', {}]]);
    expect(received[1]?.body.messages[2].tool_calls.map((c: any) => c.id)).toEqual(['a', 'b', 'c']);
    expect(received[1]?.body.messages.slice(3).map((m: any) => m.tool_call_id)).toEqual(['a', 'b', 'c']);
  });
});

describe('failures are a sentence for the user', () => {
  const run = (config: Parameters<typeof backend>[0] = {}) => failure(backend(config).run(turn().t));

  test('a refused key', async () => {
    answers = [json(401, { error: { message: 'Invalid API key' } }), json(403, 'no'), json(401, '')];
    expect(await run({ key: 'wrong' })).toBe(`The server at ${host()} refused the key; check it in Settings.`);
    expect(await run({ key: 'wrong' })).toBe(`The server at ${host()} refused the key; check it in Settings.`);
    expect(await run()).toBe(`The server at ${host()} asks for a key; enter it in Settings.`);
  });

  test('a model that is not there', async () => {
    answers = [json(404, { error: { message: "Model 'test-model' not found. Available models: a, b" } })];
    expect(await run()).toBe(`The server at ${host()} does not have the model test-model.`);
  });

  test('the server’s own words, at most 300 characters', async () => {
    answers = [
      json(507, { error: { message: 'Not enough memory to load Inkling: 90 GB needed.', type: 'server_error' } }),
      json(400, { error: { message: `long ${'x'.repeat(1000)}` } }),
      json(500, { error: 'model runner\nhas stopped' }),
      json(502, 'Bad Gateway'),
      json(503, ''),
    ];
    expect(await run()).toBe('Not enough memory to load Inkling: 90 GB needed.');
    const long = await run();
    expect(long).toHaveLength(300);
    expect(long).toMatch(/^long x+…$/);
    expect(await run()).toBe('model runner has stopped');
    expect(await run()).toBe('Bad Gateway');
    expect(await run()).toBe(`The server at ${host()} answered with error 503.`);
  });

  test('no server', async () => {
    const s = net.createServer();
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const closed = `127.0.0.1:${(s.address() as AddressInfo).port}`;
    await new Promise((r) => s.close(r));
    expect(await run({ address: `http://${closed}/v1` })).toBe(`The server at ${closed} does not answer.`);
  });

  test('a server that repeats the key in its error: the key is not passed on', async () => {
    const key = 'sk-made-up-4f1c';
    answers = [
      json(400, { error: { message: `bad header Authorization: Bearer ${key} (${key})` } }),
      json(200, { error: { message: `no model for ${key}` } }),
      (res) => (open(res), void res.end(events({ error: { message: `${key} is out of credit` } }))),
      json(500, `${'x'.repeat(290)}${key}`),
    ];
    expect(await run({ key })).toBe('bad header Authorization: Bearer [key] ([key])');
    expect(await run({ key })).toBe('no model for [key]');
    expect(await run({ key })).toBe('[key] is out of credit');
    // taken out before the words are cut to length, so that no part of it is left
    expect(await run({ key })).not.toContain('sk-');
  });

  test('a redirect is refused, not followed', async () => {
    answers = [json(307, '', { location: `${address}/elsewhere` })];
    expect(await run({ key: 'sk' })).toBe(`The server at ${host()} redirected the request, which TeXforge refuses; check the address in Settings.`);
    expect(received).toHaveLength(1);
  });

  test('an error in the middle of the stream', async () => {
    answers = [
      (res) => {
        open(res);
        res.end(events(delta({ content: 'a' }), { error: { message: 'Model output contains an unrecoverable tool call.', type: 'server_error' } }, '[DONE]'));
      },
    ];
    expect(await run()).toBe('Model output contains an unrecoverable tool call.');
  });

  test('a lost connection, and what came before it is kept', async () => {
    answers = [
      (res) => {
        open(res);
        res.end(events(delta({ content: 'The first half' })));
      },
      (res) => {
        open(res);
        res.write(events(delta({ content: 'cut' })), () => res.destroy());
      },
      says('Yes.'),
    ];
    const b = backend();
    const lost = `The connection to ${host()} was lost.`;
    expect(await failure(b.run(turn().t))).toBe(lost);
    expect(await failure(b.run(turn({ text: 'Again' }).t))).toBe(lost);
    await b.run(turn({ text: 'Third' }).t);
    expect(received[2]?.body.messages).toEqual([system, user('Hello'), assistant('The first half'), user('Again'), assistant('cut'), user('Third')]);
  });

  test('half a tool call is not kept, and not run', async () => {
    answers = [
      (res) => {
        open(res);
        res.end(events(delta({ content: 'I will edit.' }), call('edit_file', '{"path":"ma')));
      },
      says('Yes.'),
    ];
    const b = backend();
    const first = turn();
    expect(await failure(b.run(first.t))).toMatch(/was lost/);
    expect(first.ran).toEqual([]);
    await b.run(turn({ text: 'Again' }).t);
    expect(received[1]?.body.messages).toEqual([system, user('Hello'), assistant('I will edit.'), user('Again')]);
  });

  test('an answer that is no stream', async () => {
    answers = [json(200, { choices: [{ message: { content: 'hi' } }] }), json(200, { error: { message: 'busy' } }), (res) => (open(res), void res.end('data: <html>\n\n'))];
    expect(await run()).toBe(`The server at ${host()} did not stream its answer.`);
    expect(await run()).toBe('busy');
    expect(await run()).toBe(`The server at ${host()} sent something TeXforge cannot read.`);
  });

  test('no address, or plain http to a public host: nothing is sent', async () => {
    const sent: unknown[] = [];
    const b = (to: string) => backend({ address: to, key: 'sk' }, (...a) => (sent.push(a), Promise.reject(new Error('no'))));
    expect(await failure(b(' ').run(turn().t))).toBe('Set your AI server’s address in Settings.');
    expect(await failure(b('http://example.com/v1').run(turn().t))).toBe('Use https:// for example.com: plain http:// is only for this Mac, private networks and Tailscale.');
    expect(sent).toEqual([]);
  });
});

describe('state: the models', () => {
  const MODELS = {
    object: 'list',
    data: ['Big-Alias', 'Inkling-2-Mini', 'bge-m3', 'Draft', 'Secret', 'Whisper', 'Unknown'].map((id) => ({ id, object: 'model', owned_by: 'omlx', ...(id === 'Whisper' ? { model_type: 'audio_stt' } : {}) })),
  };
  const STATUS = {
    models: [
      { id: 'Real-Big', model_alias: 'Big-Alias', loaded: false, is_helper: false, is_hidden: false, model_type: 'llm' },
      { id: 'Inkling-2-Mini', loaded: true, is_helper: false, is_hidden: false, model_type: 'vlm' },
      { id: 'bge-m3', loaded: true, is_helper: false, is_hidden: false, model_type: 'embedding' },
      { id: 'Draft', loaded: false, is_helper: true, is_hidden: false, model_type: 'llm' },
      { id: 'Secret', loaded: false, is_helper: false, is_hidden: true, model_type: 'llm' },
    ],
  };
  const routes = (status: Answer): Answer => (res, r) => (r.url === '/v1/models' ? json(200, MODELS) : r.url === '/v1/models/status' ? status : json(404, ''))(res, r);
  const model = (id: string, loaded?: boolean) => ({ id, label: id, ...(loaded === undefined ? {} : { loaded }) });

  test('the loaded first; no helpers, hidden models or other kinds', async () => {
    otherwise = routes(json(200, STATUS));
    expect(await backend({ key: 'sk' }).state()).toEqual({
      backend: 'openai',
      ready: true,
      where: 'On this Mac',
      // a vlm reads pictures, an llm does not; of the last nothing is said
      models: [{ ...model('Inkling-2-Mini', true), pictures: true }, { ...model('Big-Alias', false), pictures: false }, model('Unknown')],
    });
    expect(received.map((r) => [r.method, r.url, r.headers.authorization])).toEqual([
      ['GET', '/v1/models', 'Bearer sk'],
      ['GET', '/v1/models/status', 'Bearer sk'],
    ]);
  });

  test('of a server without /models/status', async () => {
    otherwise = routes(json(404, { detail: 'Not found' }));
    const s = await backend().state();
    expect(s.ready && s.models).toEqual(['Big-Alias', 'Inkling-2-Mini', 'bge-m3', 'Draft', 'Secret', 'Unknown'].map((id) => model(id)));
  });

  test('of another computer says its name', async () => {
    otherwise = routes(json(200, STATUS));
    const there = address.replace('127.0.0.1', 'studio.local');
    const b = backend({ address: there }, (input, init) => fetch(String(input).replace('studio.local', '127.0.0.1'), init));
    const s = await b.state();
    expect(s.ready && s.where).toBe('studio.local');
  });

  const why = async (config: Parameters<typeof backend>[0] = {}) => {
    const s = await backend(config).state();
    expect(s.backend).toBe('openai');
    return s.ready ? 'ready' : s.message;
  };

  test('not ready: no address, or one that is refused, and nothing is sent', async () => {
    expect(await why({ address: '  ' })).toBe('Set your AI server’s address in Settings.');
    expect(await why({ address: 'http://example.com' })).toMatch(/^Use https:\/\/ for example\.com/);
    expect(received).toEqual([]);
  });

  test('not ready: a refused key, a wrong address, a server that is not one', async () => {
    const noStatus = json(404, '');
    answers = [json(401, ''), json(404, ''), json(200, { nothing: true }), noStatus, json(200, '<html>'), noStatus, json(302, '', { location: '/login' })];
    expect(await why({ key: 'no' })).toBe(`The server at ${host()} refused the key; check it in Settings.`);
    expect(await why()).toBe(`The server at ${host()} has no list of models at this address; check the address in Settings.`);
    expect(await why()).toBe(`The server at ${host()} did not send a list of models.`);
    expect(await why()).toBe(`The server at ${host()} did not send a list of models.`);
    expect(await why()).toMatch(/redirected the request/);
    expect(await why({ address: 'http://127.0.0.1:1/v1' })).toBe('The server at 127.0.0.1:1 does not answer.');
  });

  test('not ready for want of a list says so, for the menu to offer the model that Settings name', async () => {
    answers = [json(404, ''), json(401, '')];
    expect(await backend().state()).toEqual({ backend: 'openai', ready: false, message: `The server at ${host()} has no list of models at this address; check the address in Settings.`, noList: true });
    expect(await backend().state()).not.toHaveProperty('noList');
  });

  test('not ready: no answer within 5 seconds', async () => {
    otherwise = () => {};
    const started = Date.now();
    expect(await why()).toBe(`The server at ${host()} did not answer within 5 seconds.`);
    expect(Date.now() - started).toBeGreaterThanOrEqual(4900);
  }, 15_000);
});

// ------------------------------------------------------------------ tools from outside, and pictures

const PAGE: AiToolSpec = {
  name: 'page_image',
  title: 'A page as a picture',
  description: 'A typeset page as a picture.',
  readOnly: true,
  schema: { type: 'object', properties: { page: { type: 'integer', minimum: 1 } }, required: ['page'], additionalProperties: false },
};
const png = (data = 'iVBORw0KGgo='): AiToolContent => ({ type: 'image', data, mimeType: 'image/png' });
const shows = (...content: AiToolContent[]): AiToolAnswer => ({ ok: true, content });
/** A turn whose page_image answers with a word and a picture. */
const looking = (over: Partial<AiTurn> = {}) => turn({ tools: [PAGE], tool: async (_name, a) => shows({ type: 'text', text: '1쪽' }, png(`P${String(a['page'])}`)), ...over });
const look = (page: number, id: string): Answer => calls(call('page_image', `{"page":${page}}`, id));

const UNSEEN = 'A picture was here, but this model cannot see pictures: use the tools that answer in words.';
const TOO_LARGE = 'A picture was left out because it is larger than 5 MB: ask for a smaller part of the page, or for fewer dots per inch.';
const GONE = 'A picture was here; it is not kept. Call the tool again to see it.';
const NOTE = 'This model does not read pictures, so it works without them.';

const results = (r: Received | undefined): string[] => r!.body.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
const pictureUrls = (r: Received | undefined): string[] =>
  r!.body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content.filter((p: any) => p.type === 'image_url').map((p: any) => p.image_url.url) : []));

describe('tools from outside', () => {
  test('the turn’s tools are named, without maxLength also inside arrays, and a call is checked against its schema', async () => {
    const DOCS: AiToolSpec = {
      name: 'package_docs',
      title: 'Package documents',
      description: 'Documents of LaTeX packages.',
      readOnly: true,
      schema: { type: 'object', properties: { names: { type: 'array', items: { type: 'string', maxLength: 64 }, maxItems: 2 } }, required: ['names'], additionalProperties: false },
    };
    answers = [calls(call('package_docs', '{"names":["a","b","c"]}', 'a')), calls(call('read_file', '{"path":"x"}', 'b')), says('Done.')];
    const one = turn({ tools: [DOCS] });
    await backend().run(one.t);
    expect(received[0]?.body.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'package_docs',
          description: 'Documents of LaTeX packages.',
          parameters: { type: 'object', properties: { names: { type: 'array', items: { type: 'string' }, maxItems: 2 } }, required: ['names'], additionalProperties: false },
        },
      },
    ]);
    expect(one.ran).toEqual([]);
    expect(results(received[2])).toEqual(['Invalid arguments: arguments.names must have at most 2 items.', 'There is no tool called read_file; the tools are package_docs.']);
  });

  test('no tools: none are named, and none is run', async () => {
    answers = [calls(call('list_files', '{}', 'a')), says('I cannot.')];
    const one = turn({ tools: [] });
    await backend().run(one.t);
    expect(Object.keys(received[0]!.body)).toEqual(['model', 'messages', 'stream', 'max_tokens']);
    expect(one.ran).toEqual([]);
    expect(results(received[1])).toEqual(['There is no tool called list_files; you have no tools now.']);
  });

  test('the client answers by the name it was given', async () => {
    const b = createOpenAiBackend({ id: 'claude', fetch: globalThis.fetch, config: () => ({ address: ' ', key: '', model: '' }) });
    expect(b.id).toBe('claude');
    expect(await b.state()).toEqual({ backend: 'claude', ready: false, message: 'Set your AI server’s address in Settings.' });
  });
});

describe('pictures from tools', () => {
  test('follow the results of their round in one message of the user, each named by its tool', async () => {
    answers = [calls(call('page_image', '{"page":1}', 'a', 0), call('list_files', '{}', 'b', 1)), says('I see it.')];
    const one = turn({
      tools: [PAGE, ...AI_TOOLS],
      tool: async (name) => (name === 'page_image' ? shows({ type: 'text', text: '1쪽' }, png('AAAA'), { type: 'image', data: 'BBBB', mimeType: 'image/jpeg' }) : words('main.tex')),
    });
    await backend().run(one.t);
    expect(received[1]?.body.messages.slice(3)).toEqual([
      { role: 'tool', tool_call_id: 'a', content: '1쪽\nThe 2 pictures follow in the next message.' },
      { role: 'tool', tool_call_id: 'b', content: 'main.tex' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'From page_image:' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          { type: 'text', text: 'From page_image:' },
          { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,BBBB' } },
        ],
      },
    ]);
    expect(one.notes).toEqual([]);
  });

  test('stay for their turn; when the next message comes a sentence takes their place', async () => {
    answers = [look(1, 'a'), look(2, 'b'), says('Done.'), says('Yes.')];
    const b = backend();
    await b.run(looking().t);
    expect(results(received[1])).toEqual(['1쪽\nThe picture follows in the next message.']);
    expect(pictureUrls(received[2])).toEqual(['data:image/png;base64,P1', 'data:image/png;base64,P2']);
    await b.run(turn({ text: 'Again', tools: [PAGE] }).t);
    expect(pictureUrls(received[3])).toEqual([]);
    expect(results(received[3])).toEqual([`1쪽\n${GONE}`, `1쪽\n${GONE}`]);
    takesTurns(received[3]?.body.messages);
  });

  /** oMLX's two lists, with `type` for the model. */
  const listing = (type: string): Answer => (res, r) =>
    (r.url === '/v1/models' ? json(200, { data: [{ id: 'test-model' }] }) : json(200, { models: [{ id: 'test-model', model_type: type }] }))(res, r);

  test('a model the server says reads none gets a sentence in its place, and the user one note', async () => {
    answers = [listing('llm'), listing('llm'), look(1, 'a'), look(2, 'b'), says('Done.'), look(3, 'c'), says('Done.')];
    const b = backend();
    const state = await b.state();
    expect(state.ready && state.models).toEqual([{ id: 'test-model', label: 'test-model', loaded: false, pictures: false }]);
    const one = looking();
    await b.run(one.t);
    expect(received[3]?.body.messages.map((m: any) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(results(received[4])).toEqual([`1쪽\n${UNSEEN}`, `1쪽\n${UNSEEN}`]);
    expect(pictureUrls(received[4])).toEqual([]);
    expect(one.notes).toEqual([NOTE]);
    const two = looking({ text: 'Again' });
    await b.run(two.t);
    expect(two.notes).toEqual([]);
  });

  test('a model the server says reads them gets them', async () => {
    answers = [listing('vlm'), listing('vlm'), look(1, 'a'), says('Seen.')];
    const b = backend();
    await b.state();
    await b.run(looking().t);
    expect(pictureUrls(received[3])).toEqual(['data:image/png;base64,P1']);
  });

  test('with oMLX the list is asked before the first picture, once, so that a model of the type llm gets none', async () => {
    answers = [look(1, 'a'), listing('llm'), listing('llm'), says('Done.'), look(2, 'b'), says('Done.')];
    const b = backend({ omlx: true });
    const one = looking();
    await b.run(one.t);
    expect(received.map((r) => r.url)).toEqual(['/v1/chat/completions', '/v1/models', '/v1/models/status', '/v1/chat/completions']);
    expect(results(received[3])).toEqual([`1쪽\n${UNSEEN}`]);
    expect(one.notes).toEqual([NOTE]);
    await b.run(looking({ text: 'Again' }).t);
    expect(received).toHaveLength(6);
  });

  test('Stop ends that question too', async () => {
    answers = [look(1, 'a'), () => {}];
    const one = looking();
    const failed = failure(backend({ omlx: true }).run(one.t));
    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received[1]?.url).toBe('/v1/models');
    one.stop.abort();
    const stopped = Date.now();
    expect(await failed).toBe('Stopped.');
    expect(Date.now() - stopped).toBeLessThan(1000);
  });

  test('a server that refuses a picture is asked once more without it; then none go to that model there', async () => {
    const refusal = json(400, { error: { message: 'this model does not support images' } });
    answers = [look(1, 'a'), refusal, says('Fine.'), look(2, 'b'), says('Fine.'), look(3, 'c'), says('Seen.'), look(4, 'd'), says('Fine.')];
    const b = backend();
    const one = looking();
    expect(await b.run(one.t)).toBe('done');
    expect(pictureUrls(received[1])).toHaveLength(1);
    expect(pictureUrls(received[2])).toEqual([]);
    expect(results(received[2])).toEqual([`1쪽\n${UNSEEN}`]);
    expect(one.notes).toEqual([NOTE]);
    // a new conversation leaves them out from the start, and is told once
    const two = looking({ conversation: 'c2' });
    await b.run(two.t);
    expect(pictureUrls(received[4])).toEqual([]);
    expect(two.notes).toEqual([NOTE]);
    // another model of the same server still gets them
    const three = looking({ conversation: 'c3', model: 'other-model' });
    await b.run(three.t);
    expect(pictureUrls(received[6])).toEqual(['data:image/png;base64,P3']);
    expect(three.notes).toEqual([]);
    await b.run(looking({ conversation: 'c4' }).t);
    expect(pictureUrls(received[8])).toEqual([]);
  });

  test.each([
    ['an error in the stream', reply({ error: { message: 'image input is not supported' } })],
    ['a body that is no stream', json(200, { error: { message: 'multimodal input is not supported' } })],
    ['a server error that speaks of pictures', json(500, { error: { message: 'image input is not supported - hint: you may need to provide the mmproj' } })],
  ])('%s is a refusal of pictures too', async (_what, refusal) => {
    answers = [look(1, 'a'), refusal, says('Fine.')];
    const one = looking();
    expect(await backend().run(one.t)).toBe('done');
    expect(pictureUrls(received[2])).toEqual([]);
    expect(one.notes).toEqual([NOTE]);
  });

  test('a refusal that comes without the picture too is the server’s own, and pictures go on', async () => {
    const no = json(400, { error: { message: 'no' } });
    answers = [look(1, 'a'), no, no, look(2, 'b'), says('Seen.')];
    const b = backend();
    const one = looking();
    expect(await failure(b.run(one.t))).toBe('no');
    expect(one.notes).toEqual([]);
    await b.run(looking({ text: 'Again' }).t);
    // the history does not say that the model cannot see
    expect(results(received[3])).toEqual([`1쪽\n${GONE}`]);
    expect(pictureUrls(received[4])).toEqual(['data:image/png;base64,P2']);
  });

  test('one refused after the server took an earlier picture: only the newest goes, and the model is not called blind', async () => {
    const tooLarge = json(400, { error: { message: 'Invalid image: dimensions exceed the limit' } });
    answers = [look(1, 'a'), look(2, 'b'), tooLarge, says('Done.'), look(3, 'c'), says('Seen.')];
    const b = backend();
    const one = looking();
    expect(await b.run(one.t)).toBe('done');
    expect(pictureUrls(received[3])).toEqual(['data:image/png;base64,P1']);
    expect(results(received[3])).toEqual(['1쪽\nThe picture follows in the next message.', `1쪽\n${UNSEEN}`]);
    expect(one.notes).toEqual([]);
    await b.run(looking({ conversation: 'c2' }).t);
    expect(pictureUrls(received[5])).toEqual(['data:image/png;base64,P3']);
  });

  test.each([
    ['for the length of the conversation', 400, 'This model’s maximum context length is 8192 tokens.'],
    ['for a server’s own trouble', 500, 'out of memory'],
    ['for too many requests', 429, 'slow down'],
    ['for too many pictures in a minute', 429, 'Rate limit reached for images per minute'],
  ])('a refusal %s is not one of pictures', async (_what, status, message) => {
    answers = [look(1, 'a'), json(status, { error: { message } })];
    const one = looking();
    expect(await failure(backend().run(one.t))).toBe(message);
    expect(received).toHaveLength(2);
    expect(one.notes).toEqual([]);
  });

  test('one over 5 MB is not sent, one of 5 MB is; a kind no model takes is not either', async () => {
    const most = 'y'.repeat(5 * 1024 * 1024);
    answers = [look(1, 'a'), says('Done.')];
    const one = turn({ tools: [PAGE], tool: async () => shows(png(`${most}y`), png(most), { type: 'image', data: 'AAAA', mimeType: 'image/tiff' }) });
    await backend().run(one.t);
    expect(pictureUrls(received[1]).map((url) => url.length)).toEqual(['data:image/png;base64,'.length + most.length]);
    expect(results(received[1])).toEqual([`${TOO_LARGE}\nA picture of the kind image/tiff was left out: the model takes PNG, JPEG, GIF and WebP.\nThe picture follows in the next message.`]);
    expect(one.notes).toEqual([]);
  });

  test('a picture counts as 6000 characters of the history', async () => {
    answers = [says('old'), calls(call('page_image', '{"page":1}', 'a', 0), call('page_image', '{"page":2}', 'b', 1)), says('Done.')];
    const b = backend();
    await b.run(turn({ text: 'a'.repeat(390_000) }).t);
    await b.run(looking({ tool: async () => shows(png()) }).t);
    expect(received[1]?.body.messages).toHaveLength(4);
    expect(received[2]?.body.messages.map((m: any) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'tool', 'user']);
    expect(received[2]?.body.messages[1].content).toBe(`${LEFT_OUT}\n\nHello`);
  });
});

// ------------------------------------------------------------------ OpenAI's own server

/** The words with which OpenAI's newer models refuse max_tokens. */
const NOT_MAX_TOKENS = "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.";
/** Which field of the two a request had, and its number. */
const limits = (): unknown[] => received.map((r) => [r.body.model, r.body.max_tokens, r.body.max_completion_tokens]);

describe('a model that takes max_completion_tokens and no max_tokens', () => {
  const refused = json(400, { error: { message: NOT_MAX_TOKENS, type: 'invalid_request_error', param: 'max_tokens', code: 'unsupported_parameter' } });

  test('is asked once more with that name, and then with it at once', async () => {
    answers = [refused, says('One'), says('Two'), says('Three')];
    const b = backend();
    const one = turn();
    expect(await b.run(one.t)).toBe('done');
    expect(one.heard).toEqual(['One']);
    await b.run(turn({ text: 'Again' }).t);
    await b.run(turn({ text: 'Else', model: 'another-model' }).t); // remembered for that model only
    expect(limits()).toEqual([
      ['test-model', 16384, undefined],
      ['test-model', undefined, 16384],
      ['test-model', undefined, 16384],
      ['another-model', 16384, undefined],
    ]);
    // the request sent once more is the same otherwise
    const { max_tokens: _old, ...first } = received[0]!.body;
    const { max_completion_tokens: _new, ...second } = received[1]!.body;
    expect(second).toEqual(first);
  });

  test('is remembered for the model at its address', async () => {
    let port = address;
    const b = createOpenAiBackend({ id: 'openai-1', fetch: globalThis.fetch, config: () => ({ address: port, key: '', model: 'test-model' }) });
    answers = [refused, says('a'), says('b')];
    await b.run(turn().t);
    port = address.replace('127.0.0.1', 'localhost'); // the same model at another address
    await b.run(turn({ conversation: 'c2' }).t);
    expect(limits().at(-1)).toEqual(['test-model', 16384, undefined]);
  });

  test('that refuses again is not asked a third time, and its words are shown', async () => {
    answers = [refused, refused];
    expect(await failure(backend().run(turn().t))).toBe(NOT_MAX_TOKENS);
    expect(received).toHaveLength(2);
  });

  test.each([
    ['another refusal of the request', 400, "Unsupported parameter: 'tools'"],
    ['another status', 422, NOT_MAX_TOKENS],
    ['a server’s own trouble', 500, NOT_MAX_TOKENS],
  ])('%s is not sent again', async (_what, status, message) => {
    answers = [json(status, { error: { message } })];
    expect(await failure(backend().run(turn().t))).toBe(message);
    expect(received).toHaveLength(1);
  });
});

describe('a list of models that says no kinds, as OpenAI’s own', () => {
  const ids = (list: string[], types: Record<string, string> = {}): Answer => (res, r) =>
    (r.url === '/v1/models' ? json(200, { object: 'list', data: list.map((id) => ({ id, object: 'model', ...(types[id] ? { model_type: types[id] } : {}) })) }) : json(404, ''))(res, r);
  const listed = async (): Promise<string[]> => {
    const s = await backend().state();
    return s.ready ? s.models.map((m) => m.id) : [s.message];
  };

  test('leaves out the names that say they do not chat', async () => {
    otherwise = ids([
      'gpt-6', 'text-embedding-3-large', 'whisper-1', 'tts-1-hd', 'dall-e-3', 'omni-moderation-latest', 'bge-reranker-v2-m3', 'gpt-4o-transcribe', 'gpt-realtime-mini',
      'gpt-image-1', 'sora-2', 'Qwen3-Coder', 'EXAONE-3.5-한국어', 'kitts-chat', 'sorato-7b', 'qwen2.5:14b', 'Nomic-Embedding-v2', 'Embedding', 'gpt-6-tts',
    ]);
    expect(await listed()).toEqual(['gpt-6', 'Qwen3-Coder', 'EXAONE-3.5-한국어', 'kitts-chat', 'sorato-7b', 'qwen2.5:14b']);
  });

  test('keeps a name of that kind where the list says it chats', async () => {
    otherwise = ids(['my-image-reader', 'my-image-maker', 'realtime-notes'], { 'my-image-reader': 'vlm', 'realtime-notes': 'llm' });
    expect(await listed()).toEqual(['my-image-reader', 'realtime-notes']);
  });
});
