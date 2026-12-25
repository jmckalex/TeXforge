// The AI side bar's side of main (main/ai/service.ts, docs/27-ai-side-bar.md): what a window may
// ask, one answer at a time, tool calls and their answers, stopping, and what a window that goes
// takes with it. Electron, the two backends and oMLX's file are stand-ins: nothing is sent and no
// program is started.

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AiBackendEntry, AiBackendId, AiContext, AiEvent, AiKind, AiMessage } from '../src/shared/ai-api.ts';
import type { AiTurn } from '../src/main/ai/backend.ts';

interface Running {
  turn: AiTurn;
  done: (how: 'done' | 'limit') => void;
  fail: (e: unknown) => void;
}

/** A backend that answers only when the test says so. */
interface Fake {
  id: AiBackendId;
  options: any;
  runs: Running[];
  state: ReturnType<typeof vi.fn>;
  run: ReturnType<typeof vi.fn>;
  forget: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  busy: ReturnType<typeof vi.fn>;
  ended: ReturnType<typeof vi.fn>;
  /** Claude Code's alone: the quiet look for its models. */
  look: ReturnType<typeof vi.fn>;
}

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  listeners: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
  app: new Map<string, Array<(event: { preventDefault(): void }) => void>>(),
  quit: null as unknown as ReturnType<typeof vi.fn>,
  /** The backend made last for each entry, and every one made, in order. */
  backends: {} as Record<string, unknown>,
  made: [] as unknown[],
  omlx: null as { address: string; key: string } | null,
  omlxReads: 0,
  temp: '',
  partitions: [] as Array<{ name: string; options: unknown }>,
  beforeRequest: null as ((details: { url: string }, callback: (r: { cancel: boolean }) => void) => void) | null,
  fetched: [] as Array<{ url: string; init: RequestInit }>,
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(channel, fn),
    on: (channel: string, fn: (event: unknown, ...args: unknown[]) => void) => mocks.listeners.set(channel, fn),
  },
  app: {
    isPackaged: false,
    getAppPath: () => '/the/app',
    getPath: (name: string) => (name === 'temp' ? mocks.temp : '/elsewhere'),
    on: (event: string, fn: (e: { preventDefault(): void }) => void) => mocks.app.set(event, [...(mocks.app.get(event) ?? []), fn]),
    quit: () => mocks.quit(),
  },
  session: {
    fromPartition: (name: string, options: unknown) => {
      mocks.partitions.push({ name, options });
      return {
        setPermissionRequestHandler: () => undefined,
        setPermissionCheckHandler: () => undefined,
        webRequest: { onBeforeRequest: (fn: typeof mocks.beforeRequest) => (mocks.beforeRequest = fn) },
        fetch: async (url: string, init: RequestInit) => {
          mocks.fetched.push({ url, init });
          return new Response('ok');
        },
      };
    },
  },
}));

const fake = (id: AiBackendId, options: unknown): Fake => {
  const runs: Running[] = [];
  const backend: Fake = {
    id,
    options,
    runs,
    state: vi.fn(async () => ({ backend: id, ready: true, models: [], where: 'here' })),
    run: vi.fn((turn: AiTurn) => new Promise<'done' | 'limit'>((done, fail) => runs.push({ turn, done, fail }))),
    forget: vi.fn(),
    dispose: vi.fn(),
    busy: vi.fn(() => false),
    ended: vi.fn(async () => undefined),
    look: vi.fn(async () => undefined),
  };
  mocks.backends[id] = backend;
  mocks.made.push(backend);
  return backend;
};

vi.mock('../src/main/ai/openai.ts', () => ({ createOpenAiBackend: (o: { id: string }) => fake(o.id, o) }));
vi.mock('../src/main/ai/anthropic.ts', () => ({ ANTHROPIC_ADDRESS: 'https://api.anthropic.com', createAnthropicBackend: (o: { id: string }) => fake(o.id, o) }));
vi.mock('../src/main/ai/claude-code.ts', () => ({ createClaudeBackend: (o: unknown) => fake('claude-code', o) }));
vi.mock('../src/main/ai/omlx.ts', () => ({
  readOmlx: () => {
    mocks.omlxReads++;
    return mocks.omlx;
  },
}));

const { registerAi, TOOL_TIMEOUT_MS } = await import('../src/main/ai/service.ts');
const { AI_INVOKE, AI_SEND, AI_LIMITS } = await import('../src/shared/ai-api.ts');
const { withContext } = await import('../src/main/ai/prompt.ts');
const { AI_TOOLS } = await import('../src/shared/ai-tools.ts');
const { AiError } = await import('../src/main/ai/backend.ts');

const made = (): Fake[] => mocks.made as Fake[];
const openai = (): Fake => mocks.backends['openai'] as Fake;
const claude = (): Fake => mocks.backends['claude-code'] as Fake;
const of = (id: string): Fake => mocks.backends[id] as Fake;

// ---------------------------------------------------------------- windows, settings, keys

interface FakeWindow {
  id: number;
  contents: EventEmitter;
  frame: EventEmitter;
  record: { id: number; project: { root: string } | null; win: { webContents: EventEmitter; on: EventEmitter['on']; once: EventEmitter['once'] } };
}

const events: Array<{ window: number; event: AiEvent }> = [];
const records = new Map<EventEmitter, FakeWindow['record']>();
const changed: Array<() => void> = [];
const broadcasts: Array<[string, unknown]> = [];
const windows = {
  fromSender: (contents: EventEmitter, url: string | undefined) => (url?.startsWith('texforge://app/') ? (records.get(contents) ?? null) : null),
  send: (record: { id: number }, name: string, payload: AiEvent) => {
    if (name === 'ai') events.push({ window: record.id, event: payload });
  },
  broadcast: (name: string, payload: unknown) => void broadcasts.push([name, payload]),
  onChanged: (fn: () => void) => changed.push(fn),
  all: () => [...records.values()],
};

let ids = 0;
function makeWindow(root: string | null = '/papers/one'): FakeWindow {
  const contents = new EventEmitter();
  const frame = new EventEmitter();
  const id = ++ids;
  const record = { id, project: root === null ? null : { root }, win: { webContents: contents, on: frame.on.bind(frame), once: frame.once.bind(frame) } };
  records.set(contents, record);
  return { id, contents, frame, record };
}

const entry = (id: string, kind: AiKind, more: Partial<AiBackendEntry> = {}): AiBackendEntry => ({ id, kind, on: true, name: '', address: '', omlx: false, path: '', ...more });
/** Claude Code, a model server that answers, and three more entries. */
const freshAi = () => ({
  backends: [
    entry('claude-code', 'claude-code', { path: '/bin/claude' }),
    entry('openai', 'openai', { address: 'http://127.0.0.1:8002/v1' }),
    entry('openai-1', 'openai', { address: 'https://llm.example.org/v1' }),
    entry('claude-1', 'claude'),
    entry('claude-2', 'claude', { on: false, address: 'https://gateway.example.com/v1' }),
  ],
  backend: 'openai',
  models: { openai: 'the-model', 'openai-1': 'other-model', 'claude-code': 'opus', 'claude-1': 'claude-opus-5-5' } as Record<string, string>,
  efforts: { 'claude-code': 'high', 'claude-1': 'low' } as Record<string, string>,
});
const settings = { ai: freshAi() };
const listeners = new Set<(s: unknown) => void>();
const store = {
  get: () => settings,
  onChange: (fn: (s: unknown) => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
/** A change in the Settings window or the file: the store tells of it. */
function change(edit: (ai: ReturnType<typeof freshAi>) => void): void {
  edit(settings.ai);
  for (const fn of listeners) fn(settings);
}
const listed = (id: string): AiBackendEntry => settings.ai.backends.find((b) => b.id === id)!;
const keys = { has: vi.fn(() => true), get: vi.fn((address: string) => `key of ${address}`), set: vi.fn() };

function register() {
  return registerAi({ windows: windows as never, settings: store as never, keys, version: '9.9.9' });
}

const from = (w: FakeWindow) => ({ sender: w.contents, senderFrame: { url: 'texforge://app/index.html' } });
const invoke = (w: FakeWindow, channel: string, ...args: unknown[]): Promise<unknown> => Promise.resolve().then(() => mocks.handlers.get(channel)!(from(w), ...args));
const send = (w: FakeWindow, channel: string, ...args: unknown[]): void => mocks.listeners.get(channel)!(from(w), ...args);

const context: AiContext = { file: 'main.tex', line: 3, column: 1, selection: null, around: '     3| <cursor>', section: null, openFiles: ['main.tex'], mainFile: 'main.tex', engine: 'pdflatex', errors: 0 };
const message = (over: Partial<AiMessage> = {}): AiMessage => ({ turn: 't1', conversation: 'c1', text: 'Fix the typo.', context, style: null, ...over });
const heard = (w: FakeWindow): AiEvent[] => events.filter((e) => e.window === w.id).map((e) => e.event);
const tick = async (): Promise<void> => void (await vi.advanceTimersByTimeAsync(0));

beforeEach(() => {
  vi.useFakeTimers();
  mocks.handlers.clear();
  mocks.listeners.clear();
  mocks.app.clear();
  mocks.quit = vi.fn();
  mocks.backends = {};
  mocks.made.length = 0;
  mocks.omlx = null;
  mocks.omlxReads = 0;
  mocks.temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-ai-service-'));
  mocks.partitions.length = 0;
  mocks.beforeRequest = null;
  mocks.fetched.length = 0;
  events.length = 0;
  records.clear();
  changed.length = 0;
  listeners.clear();
  keys.get.mockClear();
  settings.ai = freshAi();
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(mocks.temp, { recursive: true, force: true });
});

// ---------------------------------------------------------------- the tests

describe('before a message or the model menu', () => {
  it('nothing is read, sent, made or started', () => {
    register();
    expect(mocks.partitions).toEqual([]);
    expect(mocks.omlxReads).toBe(0);
    expect(keys.get).not.toHaveBeenCalled();
    expect(made()).toEqual([]);
  });
});

describe('what a window may ask', () => {
  it('only a TeXforge window is heard', async () => {
    register();
    const w = makeWindow();
    const stranger = { sender: new EventEmitter(), senderFrame: { url: 'https://example.org/' } };
    for (const channel of [AI_INVOKE.state, AI_INVOKE.send]) {
      await expect(Promise.resolve().then(() => mocks.handlers.get(channel)!(stranger, 'openai'))).rejects.toThrow(/refused/);
    }
    await invoke(w, AI_INVOKE.send, message());
    mocks.listeners.get(AI_SEND.stop)!(stranger, 't1');
    mocks.listeners.get(AI_SEND.forget)!(stranger, 'c1');
    expect(openai().runs[0]!.turn.signal.aborted).toBe(false);
    expect(openai().forget).not.toHaveBeenCalled();
  });

  it('state: the entry asked for, if it is on; main’s own Check may ask one that is off', async () => {
    const service = register();
    const w = makeWindow();
    await expect(invoke(w, AI_INVOKE.state, 'claude-code')).resolves.toMatchObject({ backend: 'claude-code' });
    await expect(invoke(w, AI_INVOKE.state, 'claude-1')).resolves.toMatchObject({ backend: 'claude-1' });
    await expect(service.state('openai')).resolves.toMatchObject({ backend: 'openai' });
    for (const bad of ['gemini', 'claude-2', 'openai-9', '', 7, null]) await expect(invoke(w, AI_INVOKE.state, bad), String(bad)).rejects.toThrow(/refused/);
    expect(mocks.backends['claude-2']).toBeUndefined();
    // the Settings window checks an entry that is off with a backend that goes at once
    await expect(service.state('claude-2')).resolves.toMatchObject({ backend: 'claude-2' });
    expect(of('claude-2').dispose).toHaveBeenCalled();
    await service.state('claude-2');
    expect(made().filter((b) => b.id === 'claude-2')).toHaveLength(2);
    await expect(service.state('openai-9')).resolves.toMatchObject({ ready: false, message: 'This backend was removed from the list in Settings.' });
  });

  it('a message goes to the model of Settings with the editor’s state in front', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message({ style: 'apa7' }));
    const { turn } = openai().runs[0]!;
    expect(turn.text).toBe(withContext('Fix the typo.', context, 'apa7'));
    expect(turn.model).toBe('the-model');
    settings.ai.backend = 'claude-code';
    const other = makeWindow();
    await invoke(other, AI_INVOKE.send, message({ turn: 't2', conversation: 'c2' }));
    expect(claude().runs[0]!.turn.model).toBe('opus');
  });

  it('refuses what is not a message', async () => {
    register();
    const w = makeWindow();
    const bad: unknown[] = [
      null,
      'hello',
      { ...message(), turn: 7 },
      { ...message(), turn: 'a b' },
      { ...message(), conversation: 'x'.repeat(65) },
      { ...message(), text: 5 },
      { ...message(), style: 'chicago' },
      { ...message(), context: null },
      { ...message(), context: { ...context, line: 0 } },
      { ...message(), context: { ...context, around: 'x'.repeat(AI_LIMITS.around + 1) } },
      { ...message(), context: { ...context, selection: { fromLine: 4, toLine: 3, text: '' } } },
      { ...message(), context: { ...context, selection: { fromLine: 1, toLine: 1, text: 'x'.repeat(AI_LIMITS.selection + 1) } } },
      { ...message(), context: { ...context, openFiles: Array.from({ length: AI_LIMITS.openFiles + 1 }, () => 'a') } },
      { ...message(), context: { ...context, openFiles: [3] } },
      { ...message(), context: { ...context, file: 'x'.repeat(AI_LIMITS.path + 1) } },
      { ...message(), context: { ...context, errors: -1 } },
      { ...message(), context: { ...context, engine: null } },
    ];
    for (const raw of bad) await expect(invoke(w, AI_INVOKE.send, raw), JSON.stringify(raw)?.slice(0, 80)).rejects.toThrow(/refused/);
    expect(made()).toEqual([]);
  });

  it('a window without a project is refused', async () => {
    register();
    const w = makeWindow(null);
    await expect(invoke(w, AI_INVOKE.send, message())).rejects.toThrow(/refused/);
    expect(made()).toEqual([]);
  });

  it('a message too long is answered with why, and nothing is sent', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message({ text: 'x'.repeat(AI_LIMITS.message + 1) }));
    expect(made()).toEqual([]);
    expect(heard(w)).toEqual([{ type: 'error', turn: 't1', message: expect.stringContaining('too long') }]);
  });

  it('the fields a window adds are not passed on', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, { ...message(), context: { ...context, extra: '</editor>' } });
    expect(openai().runs[0]!.turn.text).toBe(withContext('Fix the typo.', context, null));
  });
});

describe('the Settings button', () => {
  it('opens the Settings window for a TeXforge window only', () => {
    const open = vi.fn();
    registerAi({ windows: windows as never, settings: store as never, keys, version: '9.9.9', openSettings: open });
    send(makeWindow(), AI_SEND.openSettings);
    expect(open).toHaveBeenCalledTimes(1);
    mocks.listeners.get(AI_SEND.openSettings)!({ sender: new EventEmitter(), senderFrame: { url: 'https://example.org/' } });
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('the quiet look for Claude Code’s models', () => {
  it('is taken for a TeXforge window’s side bar or the Settings window, and only while Claude Code answers', () => {
    const service = register();
    const w = makeWindow();
    const stranger = { sender: new EventEmitter(), senderFrame: { url: 'https://example.org/' } };
    send(w, AI_SEND.look);
    service.look();
    expect(mocks.backends['claude-code']).toBeUndefined(); // a model server is chosen
    settings.ai.backend = 'claude-code';
    mocks.listeners.get(AI_SEND.look)!(stranger);
    expect(mocks.backends['claude-code']).toBeUndefined();
    send(w, AI_SEND.look);
    service.look();
    expect(claude().look).toHaveBeenCalledTimes(2);
    expect(claude().state).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    change((ai) => (ai.backends[0]!.on = false));
    service.look();
    expect(claude().look).toHaveBeenCalledTimes(2); // turned off, it is not started
  });
});

describe('Claude Code’s models listed', () => {
  it('every window is given the rows for the model set, and the Settings window is told', () => {
    const told = vi.fn();
    broadcasts.length = 0;
    const service = registerAi({ windows: windows as never, settings: store as never, keys, version: '9.9.9', modelsChanged: told });
    settings.ai.backend = 'claude-code';
    service.look();
    expect(broadcasts).toEqual([]);
    (claude().options as { modelsChanged(): void }).modelsChanged();
    expect(broadcasts).toEqual([['claude-models', [{ id: '', label: 'Claude Code’s choice' }, { id: 'fable', label: 'Fable' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }]]]);
    expect(told).toHaveBeenCalledTimes(1);
  });
});

describe('the answer', () => {
  it('joins small pieces of text into at most about 30 events a second', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    const { turn, done } = openai().runs[0]!;
    for (let i = 0; i < 1000; i++) {
      turn.onText('a');
      await vi.advanceTimersByTimeAsync(1);
    }
    done('done');
    await tick();
    const texts = heard(w).filter((e) => e.type === 'text');
    expect(texts.length).toBeLessThanOrEqual(32);
    expect(texts.length).toBeGreaterThan(20);
    expect(texts.map((e) => (e as { text: string }).text).join('')).toBe('a'.repeat(1000));
    expect(heard(w).at(-1)).toEqual({ type: 'end', turn: 't1', how: 'done' });
  });

  it('says it is thinking once until a word or a call comes', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    const { turn } = openai().runs[0]!;
    turn.onThinking();
    turn.onThinking();
    turn.onText('Now.');
    await vi.advanceTimersByTimeAsync(100);
    turn.onThinking();
    turn.onThinking();
    expect(heard(w).map((e) => e.type)).toEqual(['thinking', 'text', 'thinking']);
  });

  it('a tool call goes to the window after the text before it, and its answer comes back', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    const { turn } = openai().runs[0]!;
    turn.onText('Let me ');
    turn.onText('look.');
    const asked = turn.tool('read_file', { path: 'main.tex' });
    expect(heard(w).map((e) => e.type)).toEqual(['text', 'text', 'tool']);
    const call = heard(w).at(-1) as Extract<AiEvent, { type: 'tool' }>;
    expect(call.call).toMatchObject({ name: 'read_file', args: { path: 'main.tex' } });
    send(w, AI_SEND.toolResult, 't1', call.call.id, { ok: true, text: 'the text', edit: { file: 'main.tex', fromLine: 1, toLine: 2 }, more: 'ignored' });
    await expect(asked).resolves.toEqual({ ok: true, content: [{ type: 'text', text: 'the text' }] });
    // the model may use the five tools of the window
    expect(turn.tools).toBe(AI_TOOLS);
  });

  it('without an answer the call gets an error after 60 seconds', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    const asked = openai().runs[0]!.turn.tool('problems', {});
    const got = vi.fn();
    void asked.then(got);
    await vi.advanceTimersByTimeAsync(TOOL_TIMEOUT_MS - 1);
    expect(got).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
    expect(TOOL_TIMEOUT_MS).toBe(60_000);
  });

  it('ignores answers to calls it did not make, or that are over, and takes a broken one as a failure', async () => {
    register();
    const w = makeWindow();
    const other = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    const { turn } = openai().runs[0]!;
    const asked = turn.tool('problems', {});
    const got = vi.fn();
    void asked.then(got);
    const call = (heard(w)[0] as Extract<AiEvent, { type: 'tool' }>).call.id;
    send(w, AI_SEND.toolResult, 't1', 'call-999', { ok: true, text: 'no such call' });
    send(w, AI_SEND.toolResult, 't2', call, { ok: true, text: 'no such turn' });
    send(other, AI_SEND.toolResult, 't1', call, { ok: true, text: 'not your window' });
    await tick();
    expect(got).not.toHaveBeenCalled();
    send(w, AI_SEND.toolResult, 't1', call, { ok: 'yes', text: 'broken' });
    await expect(asked).resolves.toMatchObject({ ok: false });
    send(w, AI_SEND.toolResult, 't1', call, { ok: true, text: 'late' });
    const again = turn.tool('problems', {});
    const second = (heard(w).at(-1) as Extract<AiEvent, { type: 'tool' }>).call.id;
    expect(second).not.toBe(call);
    send(w, AI_SEND.toolResult, 't1', second, { ok: true, text: 'x'.repeat(AI_LIMITS.result + 1) });
    await expect(again).resolves.toMatchObject({ ok: false });
  });

  it('an error reaches the window in its words, with its command', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    openai().runs[0]!.fail(new AiError('Claude Code is signed out.', 'claude auth login'));
    await tick();
    expect(heard(w)).toEqual([{ type: 'error', turn: 't1', message: 'Claude Code is signed out.', command: 'claude auth login' }]);
  });

  it("Claude Code's word on the plan's limits reaches the window, after a stop too", async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    const { turn } = openai().runs[0]!;
    const limit = { of: 'weekly' as const, percent: 82, resets: 1798383600000 };
    turn.onText('Some');
    turn.onLimit!(limit);
    send(w, AI_SEND.stop, 't1');
    turn.onLimit!(null);
    expect(heard(w)).toEqual([
      { type: 'text', turn: 't1', text: 'Some' },
      { type: 'limit', turn: 't1', limit },
      { type: 'end', turn: 't1', how: 'stopped' },
      { type: 'limit', turn: 't1', limit: null },
    ]);
  });
});

describe('stopping', () => {
  it('Stop ends the answer: the backend is told, a waiting call gets an error, and nothing more is said', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    const { turn, done } = openai().runs[0]!;
    const asked = turn.tool('problems', {});
    send(w, AI_SEND.stop, 'another turn');
    expect(turn.signal.aborted).toBe(false);
    send(w, AI_SEND.stop, 't1');
    expect(turn.signal.aborted).toBe(true);
    await expect(asked).resolves.toEqual({ ok: false, content: [{ type: 'text', text: 'Stopped by the user.' }] });
    const said = heard(w).length;
    turn.onText('late words');
    turn.onThinking();
    await expect(turn.tool('list_files', {})).resolves.toEqual({ ok: false, content: [{ type: 'text', text: 'Stopped by the user.' }] });
    done('done');
    await vi.advanceTimersByTimeAsync(100);
    expect(heard(w)).toHaveLength(said);
    expect(heard(w).at(-1)).toEqual({ type: 'end', turn: 't1', how: 'stopped' });
  });

  it('a new message stops the answer running in that window, not in another', async () => {
    register();
    const w = makeWindow();
    const other = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    await invoke(other, AI_INVOKE.send, message({ turn: 'o1', conversation: 'o' }));
    await invoke(w, AI_INVOKE.send, message({ turn: 't2' }));
    const [first, theirs, second] = openai().runs;
    expect(first!.turn.signal.aborted).toBe(true);
    expect(theirs!.turn.signal.aborted).toBe(false);
    expect(second!.turn.signal.aborted).toBe(false);
    expect(heard(w)).toEqual([{ type: 'end', turn: 't1', how: 'stopped' }]);
    expect(second!.turn.conversation).toBe(first!.turn.conversation);
    expect(theirs!.turn.conversation).not.toBe(first!.turn.conversation);
  });

  it('a window has one conversation: a message with a new ID ends the one before, so that one process is left', async () => {
    register();
    settings.ai.backend = 'claude-code';
    const w = makeWindow();
    const other = makeWindow(); // another window keeps its own
    await invoke(other, AI_INVOKE.send, message({ turn: 'o1', conversation: 'mine' }));
    /** As the backend does: a process for each conversation it is asked about, until it forgets it. */
    const processes = new Set<string>();
    for (let i = 1; i <= 10; i++) {
      await invoke(w, AI_INVOKE.send, message({ turn: `t${i}`, conversation: `c${i}` }));
      for (const [gone] of claude().forget.mock.calls) processes.delete(gone as string);
      processes.add(claude().runs.at(-1)!.turn.conversation);
      claude().runs.at(-1)!.done('done');
      await tick();
    }
    expect([...processes]).toEqual([claude().runs.at(-1)!.turn.conversation]);
    expect(claude().forget.mock.calls.map(([id]) => id)).toEqual(claude().runs.slice(1, 10).map((r) => r.turn.conversation));
    // and its words are gone with it, as after New Conversation
    await invoke(w, AI_INVOKE.send, message({ turn: 't11', conversation: 'c1' }));
    expect(claude().runs.at(-1)!.turn.earlier).toBe('');
    expect(claude().forget.mock.calls.map(([id]) => id)).not.toContain(claude().runs[0]!.turn.conversation);
  });

  it('a conversation is a window’s own: another window can neither join nor drop it', async () => {
    register();
    const w = makeWindow();
    const other = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    await invoke(other, AI_INVOKE.send, message({ turn: 't2' }));
    const [first, second] = openai().runs;
    expect(second!.turn.conversation).not.toBe(first!.turn.conversation);
    send(other, AI_SEND.forget, 'c1');
    expect(openai().forget.mock.calls).toEqual([[second!.turn.conversation]]);
    send(w, AI_SEND.forget, 'c1');
    expect(openai().forget.mock.calls).toEqual([[second!.turn.conversation], [first!.turn.conversation]]);
    expect(first!.turn.signal.aborted).toBe(true);
  });

  it.each([
    ['reloads', (w: FakeWindow) => w.contents.emit('did-navigate')],
    ['loses its page', (w: FakeWindow) => w.contents.emit('render-process-gone')],
    ['closes', (w: FakeWindow) => w.frame.emit('closed')],
    ['opens another project', (w: FakeWindow) => {
      w.record.project = { root: '/papers/two' };
      for (const fn of changed) fn();
    }],
  ])('a window that %s loses its answer and its conversations', async (_what, happens) => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    const { turn } = openai().runs[0]!;
    const asked = turn.tool('problems', {});
    happens(w);
    expect(turn.signal.aborted).toBe(true);
    await expect(asked).resolves.toMatchObject({ ok: false });
    expect(openai().forget.mock.calls).toEqual([[turn.conversation]]);
  });

  it('a project that is only read again keeps them', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    w.record.project = { root: '/papers/one' };
    for (const fn of changed) fn();
    expect(openai().runs[0]!.turn.signal.aborted).toBe(false);
    expect(openai().forget).not.toHaveBeenCalled();
  });
});

describe('the words of a conversation', () => {
  /** The ID of the last call the window was sent. */
  const called = (w: FakeWindow): string => (heard(w).filter((e) => e.type === 'tool').at(-1) as Extract<AiEvent, { type: 'tool' }>).call.id;
  const edited = (file: string, fromLine: number, toLine: number) => ({ ok: true, text: 'Edited.', edit: { file, fromLine, toLine } });
  const block = (...lines: string[]): string => ['<earlier>', ...lines, '</earlier>', ''].join('\n');

  /** Sends a message and returns the turn that main made of it. */
  async function ask(w: FakeWindow, over: Partial<AiMessage>, of: () => Fake = openai): Promise<Running> {
    await invoke(w, AI_INVOKE.send, message(over));
    return of().runs.at(-1)!;
  }

  it('go to each turn, for a model that has not heard them: what was asked and answered, and a line for each edit', async () => {
    register();
    const w = makeWindow();
    const first = await ask(w, { text: 'Fix the typo.' });
    expect(first.turn.earlier).toBe('');
    first.turn.onText('Looking. ');
    const read = first.turn.tool('read_file', { path: 'main.tex' });
    send(w, AI_SEND.toolResult, 't1', called(w), { ok: true, text: 'the text' });
    await read;
    first.turn.onText('Now ');
    first.turn.onText('this.');
    const refused = first.turn.tool('edit_file', {});
    send(w, AI_SEND.toolResult, 't1', called(w), { ok: false, text: 'old_text is not there.', edit: { file: 'main.tex', fromLine: 9, toLine: 9 } });
    await refused;
    const done = first.turn.tool('edit_file', {});
    send(w, AI_SEND.toolResult, 't1', called(w), edited('main.tex', 4, 4));
    await done;
    first.turn.onText('Done.');
    first.done('done');
    await tick();
    const second = await ask(w, { turn: 't2', text: 'And now?', style: 'apa7' });
    expect(second.turn.earlier).toBe(block('User: Fix the typo.', 'Assistant: Looking.', 'Assistant: Now this.', 'Edited main.tex, line 4.', 'Assistant: Done.'));
    expect([first.turn.style, second.turn.style]).toEqual([null, 'apa7']);
    expect(second.turn.text).toBe(withContext('And now?', context, 'apa7'));
  });

  it('stay with the server for another of its models', async () => {
    register();
    const w = makeWindow();
    (await ask(w, {})).done('done');
    await tick();
    settings.ai.models['openai'] = 'another-model';
    await ask(w, { turn: 't2' });
    expect(openai().forget).not.toHaveBeenCalled();
  });

  it('move with a switch of the kind of model: the old one forgets the conversation', async () => {
    register();
    const w = makeWindow();
    const first = await ask(w, { text: 'One' });
    first.turn.onText('1');
    first.done('done');
    await tick();
    settings.ai.backend = 'claude-code';
    const second = await ask(w, { turn: 't2', text: 'Two' }, claude);
    expect(openai().forget.mock.calls).toEqual([[first.turn.conversation]]);
    expect(second.turn.earlier).toBe(block('User: One', 'Assistant: 1'));
    second.turn.onText('2');
    second.done('done');
    await tick();
    settings.ai.backend = 'openai';
    const third = await ask(w, { turn: 't3', text: 'Three' });
    expect(claude().forget.mock.calls).toEqual([[first.turn.conversation]]);
    expect(third.turn.earlier).toBe(block('User: One', 'Assistant: 1', 'User: Two', 'Assistant: 2'));
    // forgetting the conversation reaches the model that has it now
    send(w, AI_SEND.forget, 'c1');
    expect(openai().forget.mock.calls).toHaveLength(2);
    expect(claude().forget.mock.calls).toHaveLength(1);
  });

  it('move to another server with the words alone, and to oMLX’s new port too', async () => {
    register();
    const w = makeWindow();
    const first = await ask(w, { text: 'What is in refs.bib?' });
    const read = first.turn.tool('read_file', { path: 'refs.bib' });
    send(w, AI_SEND.toolResult, 't1', called(w), { ok: true, text: 'the contents of refs.bib' });
    await read;
    first.turn.onText('Two entries.');
    first.done('done');
    await tick();
    const before = openai();
    change((ai) => (ai.backends[1]!.address = 'http://192.168.1.5:8000/v1'));
    expect(before.dispose).toHaveBeenCalled();
    const second = await ask(w, { turn: 't2', text: 'Next' });
    expect(openai()).not.toBe(before);
    expect(second.turn.earlier).toBe(block('User: What is in refs.bib?', 'Assistant: Two entries.'));
    second.done('done');
    await tick();
    // oMLX’s own address is in its settings, which change without TeXforge's
    change((ai) => (ai.backends[1] = entry('openai', 'openai', { omlx: true })));
    mocks.omlx = { address: 'http://127.0.0.1:8123/v1', key: 'omlx-key' };
    (await ask(w, { turn: 't3' })).done('done');
    await tick();
    const local = openai();
    (await ask(w, { turn: 't4' })).done('done');
    await tick();
    expect(local.forget).not.toHaveBeenCalled();
    mocks.omlx = { address: 'http://127.0.0.1:9123/v1', key: 'omlx-key' };
    (await ask(w, { turn: 't5' })).done('done');
    await tick();
    expect(local.forget).toHaveBeenCalledTimes(1);
    expect(openai()).toBe(local);
    // no server set up: nothing is asked anywhere, and the history stays where it was
    mocks.omlx = null;
    (await ask(w, { turn: 't6' })).done('done');
    await tick();
    mocks.omlx = { address: 'http://127.0.0.1:9123/v1', key: 'omlx-key' };
    await ask(w, { turn: 't7' });
    expect(local.forget).toHaveBeenCalledTimes(1);
  });

  it('say of a message that got no full answer what a server’s history says: it failed, or was stopped', async () => {
    register();
    const w = makeWindow();
    (await ask(w, { text: 'One' })).fail(new AiError('The server does not answer.'));
    await tick();
    (await ask(w, { turn: 't2', text: 'Two' })).done('done'); // neither a word nor a call
    await tick();
    (await ask(w, { turn: 't3', text: 'Three' })).turn.onText('Half');
    send(w, AI_SEND.stop, 't3');
    (await ask(w, { turn: 't4', text: 'Four' })).turn.onText('Still');
    const fifth = await ask(w, { turn: 't5', text: 'Five' }); // a new message stops the one before
    fifth.turn.onText('At the limit');
    fifth.done('limit');
    await tick();
    expect((await ask(w, { turn: 't6', text: 'Six' })).turn.earlier).toBe(
      block(
        'User: One',
        'Assistant: The answer failed.',
        'User: Two',
        'Assistant: The answer failed.',
        'User: Three',
        'Assistant: Half',
        'Assistant: Stopped by the user.',
        'User: Four',
        'Assistant: Still',
        'Assistant: Stopped by the user.',
        'User: Five',
        'Assistant: At the limit',
      ),
    );
  });

  it('keep a message that failed, and what Stop left of an answer, with an edit the window reports after it', async () => {
    register();
    const w = makeWindow();
    (await ask(w, { text: 'Lost' })).fail(new AiError('The server does not answer.'));
    await tick();
    const second = await ask(w, { turn: 't2', text: 'Again' });
    second.turn.onText('Half');
    void second.turn.tool('edit_file', {});
    const call = called(w);
    send(w, AI_SEND.stop, 't2');
    second.turn.onText(' and no more');
    send(w, AI_SEND.toolResult, 't1', call, edited('main.tex', 7, 7)); // not that turn's
    send(w, AI_SEND.toolResult, 't2', call, edited('main.tex', 2, 3));
    send(w, AI_SEND.toolResult, 't2', call, edited('main.tex', 8, 8)); // answered already
    expect((await ask(w, { turn: 't3', text: 'Next' })).turn.earlier).toBe(block('User: Lost', 'Assistant: The answer failed.', 'User: Again', 'Assistant: Half', 'Edited main.tex, lines 2 to 3.', 'Assistant: Stopped by the user.'));
  });

  it('keep an edit that is reported after the 60 seconds', async () => {
    register();
    const w = makeWindow();
    const first = await ask(w, { text: 'Edit' });
    const late = first.turn.tool('edit_file', {});
    const call = called(w);
    await vi.advanceTimersByTimeAsync(TOOL_TIMEOUT_MS);
    await expect(late).resolves.toMatchObject({ ok: false });
    send(w, AI_SEND.toolResult, 't1', call, edited('main.tex', 5, 5));
    first.done('done');
    await tick();
    expect((await ask(w, { turn: 't2' })).turn.earlier).toBe(block('User: Edit', 'Edited main.tex, line 5.'));
  });

  it('end with the conversation: New Conversation, a reload, and nothing of a message too long', async () => {
    register();
    const w = makeWindow();
    const first = await ask(w, {});
    first.turn.onText('Sure.');
    first.done('done');
    await tick();
    await invoke(w, AI_INVOKE.send, message({ turn: 'long', text: 'x'.repeat(AI_LIMITS.message + 1) }));
    expect((await ask(w, { turn: 't2' })).turn.earlier).toBe(block('User: Fix the typo.', 'Assistant: Sure.'));
    expect((await ask(w, { turn: 't3', conversation: 'c2' })).turn.earlier).toBe('');
    send(w, AI_SEND.forget, 'c2');
    expect((await ask(w, { turn: 't4', conversation: 'c2' })).turn.earlier).toBe('');
    w.contents.emit('did-navigate');
    expect((await ask(w, { turn: 't5' })).turn.earlier).toBe('');
  });
});

describe('the model server', () => {
  it('is Settings’ address with its saved key, or oMLX’s own while its switch is on', async () => {
    register();
    await invoke(makeWindow(), AI_INVOKE.state, 'openai');
    const config = openai().options.config as () => { address: string; key: string; model: string; omlx: boolean };
    expect(config()).toEqual({ address: 'http://127.0.0.1:8002/v1', key: 'key of http://127.0.0.1:8002/v1', model: 'the-model', omlx: false });
    expect(mocks.omlxReads).toBe(0);
    listed('openai').omlx = true;
    mocks.omlx = { address: 'http://127.0.0.1:8123/v1', key: 'omlx-key' };
    expect(config()).toEqual({ address: 'http://127.0.0.1:8123/v1', key: 'omlx-key', model: 'the-model', omlx: true });
    mocks.omlx = null;
    expect(() => config()).toThrow(AiError);
    expect(() => config()).toThrow(/oMLX/);
  });

  it('is asked through a session of its own, in memory, without cookies, and only at the origins in use', async () => {
    register();
    await invoke(makeWindow(), AI_INVOKE.state, 'openai');
    const { config, fetch: aiFetch, use } = openai().options as { config: () => unknown; fetch: typeof fetch; use: (origin: string) => () => void };
    config();
    await aiFetch('http://127.0.0.1:8002/v1/models', { method: 'GET', redirect: 'error' });
    await aiFetch('http://127.0.0.1:8002/v1/models', {});
    expect(mocks.partitions).toEqual([{ name: 'texforge-ai', options: { cache: false } }]);
    expect(mocks.fetched[0]).toEqual({ url: 'http://127.0.0.1:8002/v1/models', init: { method: 'GET', redirect: 'error', credentials: 'omit' } });
    const allowed = (url: string): boolean => {
      let cancel = true;
      mocks.beforeRequest!({ url }, (r) => (cancel = r.cancel));
      return !cancel;
    };
    const chat = 'http://127.0.0.1:8002/v1/chat/completions';
    expect(allowed(chat), 'no answer is running and no request is being made').toBe(false);
    const running = use('http://127.0.0.1:8002');
    expect(allowed(chat)).toBe(true);
    for (const url of ['http://127.0.0.1:8003/v1', 'https://127.0.0.1:8002/v1', 'http://localhost:8002/v1', 'https://example.org/', 'file:///etc/passwd', 'not a url']) {
      expect(allowed(url), url).toBe(false);
    }
    // the address changes while that answer runs, and another window asks the new one
    listed('openai').address = 'http://127.0.0.1:9000/v1';
    config();
    const asked = use('http://127.0.0.1:9000');
    const same = use('http://127.0.0.1:8002');
    expect([allowed(chat), allowed('http://127.0.0.1:9000/v1/models')]).toEqual([true, true]);
    running();
    running(); // once
    expect(allowed(chat), 'another answer still uses it').toBe(true);
    same();
    expect([allowed(chat), allowed('http://127.0.0.1:9000/v1/models')]).toEqual([false, true]);
    asked();
    expect(allowed('http://127.0.0.1:9000/v1/models')).toBe(false);
  });
});

describe('Claude Code', () => {
  it('reaches the tools through nc on a Mac, else through this app itself, and runs in a folder of its own in the temporary folder', async () => {
    let service = register();
    await service.state('claude-code');
    const reach = (): unknown => (claude().options.link as (socket: string) => unknown)('/t/mcp.sock');
    const itself = { command: process.execPath, args: ['/the/app', '--connect', '/t/mcp.sock'], env: { TEXFORGE_MCP: '1' } };
    expect(reach()).toEqual(process.platform === 'darwin' ? { command: '/usr/bin/nc', args: ['-U', '/t/mcp.sock'], env: {} } : itself);
    // on another system: this app, started as the link
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      service = register();
      await service.state('claude-code');
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
    expect(reach()).toEqual(itself);
    expect(claude().options.workDir).toBe(path.join(mocks.temp, 'texforge-claude'));
    expect(claude().options.config()).toEqual({ path: '/bin/claude', model: 'opus', effort: 'high' });
    expect(claude().options.version).toBe('9.9.9');
  });

  it('is told the folders of the open projects, as they are when it looks for the program', async () => {
    await register().state('claude-code');
    expect(claude().options.projects()).toEqual([]);
    makeWindow('/papers/one');
    makeWindow(null);
    makeWindow('/papers/two');
    expect(claude().options.projects()).toEqual(['/papers/one', '/papers/two']);
  });

  it('quitting waits until its processes have ended, and removes its folder', async () => {
    const service = register();
    await service.state('claude-code');
    await service.state('openai');
    const workDir = path.join(mocks.temp, 'texforge-claude');
    fs.mkdirSync(workDir);
    let over = (): void => undefined;
    claude().busy.mockReturnValue(true);
    claude().ended.mockReturnValue(new Promise<void>((r) => (over = r)));
    const quitting = { preventDefault: vi.fn() };
    for (const fn of mocks.app.get('will-quit') ?? []) fn(quitting);
    expect(claude().dispose).toHaveBeenCalled();
    expect(openai().dispose).toHaveBeenCalled();
    expect(quitting.preventDefault).toHaveBeenCalled();
    expect(mocks.quit).not.toHaveBeenCalled();
    claude().busy.mockReturnValue(false);
    over();
    await tick();
    expect(mocks.quit).toHaveBeenCalled();
    for (const fn of mocks.app.get('quit') ?? []) fn({ preventDefault: () => undefined });
    expect(fs.existsSync(workDir)).toBe(false);
  });

  it('turned off while its processes end, quitting waits for them too', async () => {
    const service = register();
    await service.state('claude-code');
    const old = claude();
    let over = (): void => undefined;
    old.busy.mockReturnValue(true);
    old.ended.mockReturnValue(new Promise<void>((r) => (over = r)));
    change((ai) => (ai.backends[0]!.on = false));
    expect(old.dispose).toHaveBeenCalled();
    const quitting = { preventDefault: vi.fn() };
    for (const fn of mocks.app.get('will-quit') ?? []) fn(quitting);
    expect(quitting.preventDefault).toHaveBeenCalled();
    old.busy.mockReturnValue(false);
    over();
    await tick();
    expect(mocks.quit).toHaveBeenCalled();
  });

  it('a folder that is not empty is left', () => {
    register();
    const workDir = path.join(mocks.temp, 'texforge-claude');
    fs.mkdirSync(workDir);
    fs.writeFileSync(path.join(workDir, 'kept'), '');
    for (const fn of mocks.app.get('quit') ?? []) fn({ preventDefault: () => undefined });
    expect(fs.existsSync(path.join(workDir, 'kept'))).toBe(true);
  });
});

describe('the entries of Settings’ list', () => {
  const block = (...lines: string[]): string => ['<earlier>', ...lines, '</earlier>', ''].join('\n');
  /** Sends a message and returns the turn that main made of it, by the entry that answers. */
  async function ask(w: FakeWindow, id: string, over: Partial<AiMessage>): Promise<Running> {
    settings.ai.backend = id;
    await invoke(w, AI_INVOKE.send, message(over));
    return of(id).runs.at(-1)!;
  }

  it('each has a backend of its own; a message to another entry than the last one is told what was said', async () => {
    register();
    const w = makeWindow();
    const said: string[] = [];
    for (const [i, id] of ['claude-code', 'openai-1', 'claude-1', 'openai', 'openai-1'].entries()) {
      const run = await ask(w, id, { turn: `t${i}`, text: `Question ${i}` });
      expect(run.turn.model, id).toBe(settings.ai.models[id]);
      expect(run.turn.earlier, id).toBe(i === 0 ? '' : block(...said));
      run.turn.onText(`Answer ${i}`);
      run.done('done');
      await tick();
      said.push(`User: Question ${i}`, `Assistant: Answer ${i}`);
    }
    // made once each; the one asked before forgets the conversation as the next takes it over
    expect(made().map((b) => b.id)).toEqual(['claude-code', 'openai-1', 'claude-1', 'openai']);
    expect(of('claude-1').forget).toHaveBeenCalledTimes(1);
    expect(of('openai-1').forget).toHaveBeenCalledTimes(1);
  });

  it('a Claude endpoint gets Anthropic’s address or its own, its key, model and effort, and the same session', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.state, 'claude-1');
    await invoke(w, AI_INVOKE.state, 'openai-1');
    const config = of('claude-1').options.config as () => unknown;
    expect(config()).toEqual({ address: 'https://api.anthropic.com/v1', key: 'key of https://api.anthropic.com/v1', model: 'claude-opus-5-5', effort: 'low' });
    listed('claude-1').address = 'https://gateway.example.com/v1';
    expect(config()).toEqual({ address: 'https://gateway.example.com/v1', key: 'key of https://gateway.example.com/v1', model: 'claude-opus-5-5', effort: 'low' });
    expect((of('openai-1').options.config as () => unknown)()).toEqual({ address: 'https://llm.example.org/v1', key: 'key of https://llm.example.org/v1', model: 'other-model', omlx: false });
    expect(of('claude-1').options.use).toBe(of('openai-1').options.use);
    expect(of('claude-1').options.fetch).toBe(of('openai-1').options.fetch);
  });

  it('nobody chosen, or the one chosen off: the message gets the reason, and nothing is asked', async () => {
    register();
    const w = makeWindow();
    for (const [i, backend] of ['', 'claude-2', 'openai-9'].entries()) {
      settings.ai.backend = backend;
      await invoke(w, AI_INVOKE.send, message({ turn: `t${i}` }));
      await tick();
    }
    const choose = 'Choose a model first, in the menu at the top of the side bar.';
    expect(heard(w)).toEqual([
      { type: 'error', turn: 't0', message: choose },
      { type: 'error', turn: 't1', message: 'gateway.example.com is turned off in Settings. Choose another model in the menu at the top of the side bar.' },
      { type: 'error', turn: 't2', message: choose },
    ]);
    expect(made()).toEqual([]);
  });

  it('turned off, removed or given another address or key, a backend goes, its answer stops, and the next message is told what was said', async () => {
    const service = register();
    const w = makeWindow();
    const first = await ask(w, 'claude-1', { text: 'Question' });
    first.turn.onText('Half an');
    const before = of('claude-1');
    change((ai) => (ai.backends[3]!.on = false));
    expect(before.dispose).toHaveBeenCalled();
    expect(first.turn.signal.aborted).toBe(true);
    expect(heard(w).at(-1)).toEqual({ type: 'end', turn: 't1', how: 'stopped' });
    change((ai) => (ai.backends[3]!.on = true));
    const second = await ask(w, 'claude-1', { turn: 't2', text: 'Again' });
    expect(of('claude-1')).not.toBe(before);
    expect(second.turn.earlier).toBe(block('User: Question', 'Assistant: Half an', 'Assistant: Stopped by the user.'));
    second.done('done');
    await tick();
    // a change that leaves it where it sends keeps it: its name, the others, who answers
    const kept = of('claude-1');
    change((ai) => {
      ai.backends[3]!.name = 'Work';
      ai.backends[1]!.on = false;
      ai.backend = 'claude-code';
    });
    expect(kept.dispose).not.toHaveBeenCalled();
    // a new key of its server, and not one of another's
    service.keyChanged('https://llm.example.org/v1');
    expect(kept.dispose).not.toHaveBeenCalled();
    service.keyChanged('https://api.anthropic.com/v1');
    expect(kept.dispose).toHaveBeenCalled();
    await service.state('openai-1');
    const server = of('openai-1');
    change((ai) => ai.backends.splice(2, 1));
    expect(server.dispose).toHaveBeenCalled();
  });
});

describe('dispose', () => {
  it('stops every answer and ends the backends', async () => {
    const service = register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    await service.state('claude-code');
    service.dispose();
    expect(openai().runs[0]!.turn.signal.aborted).toBe(true);
    expect(openai().forget).toHaveBeenCalled();
    expect(openai().dispose).toHaveBeenCalled();
    expect(claude().dispose).toHaveBeenCalled();
  });
});
