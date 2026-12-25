// The AI side bar's side of main (main/ai/service.ts, docs/27-ai-side-bar.md): what a window may
// ask, one answer at a time, the project's permission, the tools and their calls, stopping, and
// what a window that goes takes with it. Electron, the two backends, oMLX's file, the tools' host
// and the connection for assistants are stand-ins: nothing is sent and no program is started.

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AiBackendEntry, AiBackendId, AiContext, AiEvent, AiKind, AiMessage, AiToolsChoice } from '../src/shared/ai-api.ts';
import type { AiToolAnswer, AiToolSpec } from '../src/shared/ai-tool-set.ts';
import type { SideBarAccess, SideBarRequest } from '../src/shared/assistant-api.ts';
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
  hosts: [] as any[],
  /** Why the next tools' server cannot start, and whether a closed one stays on. */
  hostFails: null as Error | null,
  lingers: false,
}));

const SPECS: AiToolSpec[] = ['read_file', 'edit_buffer'].map((name) => ({ name, title: name, description: `About ${name}.`, schema: { type: 'object', properties: {}, additionalProperties: false }, readOnly: name === 'read_file' }));

/** The tools' host as main has it: started by the first ask for its tools, gone when closed. */
vi.mock('../src/main/ai/tool-host.ts', () => ({
  serverCommand: (o: { root: string; ticket: string }) => ({ command: 'texforge', args: ['--project', o.root], env: { TICKET: o.ticket } }),
  createToolHost: (options: { command: () => unknown }) => {
    let running = false;
    let over = (): void => undefined;
    let ended = Promise.resolve();
    const host = {
      options,
      started: [] as unknown[],
      tools: vi.fn(async (): Promise<AiToolSpec[]> => {
        if (mocks.hostFails) throw mocks.hostFails;
        if (!running) {
          host.started.push(options.command());
          running = true;
          ended = new Promise<void>((r) => (over = r));
        }
        return SPECS;
      }),
      call: vi.fn(async (name: string, _args: unknown, _signal?: AbortSignal): Promise<AiToolAnswer> => ({ ok: true, content: [{ type: 'text', text: `the ${name} answer` }] })),
      close: vi.fn(() => {
        if (mocks.lingers) return;
        running = false;
        over();
      }),
      busy: () => running,
      ended: () => ended,
      gone: () => {
        running = false;
        over();
      },
    };
    mocks.hosts.push(host);
    return host;
  },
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

const { registerAi } = await import('../src/main/ai/service.ts');
const { AI_INVOKE, AI_SEND, AI_LIMITS } = await import('../src/shared/ai-api.ts');
const { withContext, withoutProject } = await import('../src/main/ai/prompt.ts');
const { OWN_NOTES } = await import('../src/shared/ai-tools.ts');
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
  record: { id: number; project: { root: string } | null; win: { webContents: EventEmitter; on: EventEmitter['on']; once: EventEmitter['once']; isDestroyed(): boolean } };
}

const events: Array<{ window: number; event: AiEvent }> = [];
const records = new Map<EventEmitter, FakeWindow['record']>();
const changed: Array<() => void> = [];
const broadcasts: Array<[string, unknown]> = [];
const accessSent: Array<{ window: number; access: SideBarAccess }> = [];
const windows = {
  fromSender: (contents: EventEmitter, url: string | undefined) => (url?.startsWith('texforge://app/') ? (records.get(contents) ?? null) : null),
  send: (record: { id: number }, name: string, payload: unknown) => {
    if (name === 'ai') events.push({ window: record.id, event: payload as AiEvent });
    if (name === 'ai-access') accessSent.push({ window: record.id, access: payload as SideBarAccess });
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
  const record = { id, project: root === null ? null : { root }, win: { webContents: contents, on: frame.on.bind(frame), once: frame.once.bind(frame), isDestroyed: () => false } };
  records.set(contents, record);
  return { id, contents, frame, record };
}

/** The connection for assistants: what the project allows, and what it tells main of. */
function makeAssistant() {
  const state = new Map<number, SideBarAccess>();
  let answer: (a: 'allow' | 'deny' | null) => void = () => undefined;
  let question: Promise<'allow' | 'deny' | null> | null = null;
  const fake = {
    state,
    /** Answers the question that is up. */
    answer: (a: 'allow' | 'deny' | null) => answer(a),
    access: vi.fn((record: { id: number }): SideBarAccess => state.get(record.id) ?? { ok: true }),
    // (one question for everyone who asks while it is up, as the server does)
    consent: vi.fn((_record: unknown) => (question ??= new Promise<'allow' | 'deny' | null>((r) => (answer = r)).finally(() => (question = null)))),
    allow: vi.fn(async (record: { id: number }): Promise<SideBarAccess> => state.get(record.id) ?? { ok: true }),
    ticketFor: vi.fn(() => 'ticket'),
    answers: (_record: unknown): SideBarRequest | null => null,
    sideBarAnswers: (f: (record: never) => SideBarRequest | null) => void (fake.answers = f as typeof fake.answers),
    edit: (_record: unknown, _turn: string, _edit: { file: string; fromLine: number; toLine: number }): void => undefined,
    onSideBarEdit: (f: (record: never, turn: string, edit: { file: string; fromLine: number; toLine: number }) => void) => void (fake.edit = f as typeof fake.edit),
    disconnected: [] as Array<(record: unknown, root: string | undefined) => void>,
    onDisconnected: (f: (record: never, root: string | undefined) => void) => void fake.disconnected.push(f as (record: unknown, root: string | undefined) => void),
    accessed: [] as Array<() => void>,
    onAccess: (f: () => void) => void fake.accessed.push(f),
  };
  return fake;
}
let assistant = makeAssistant();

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
  tools: 'own' as AiToolsChoice,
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

function register(over: { openSettings?: (part?: 'assistant') => void; modelsChanged?: () => void } = {}) {
  return registerAi({ windows: windows as never, settings: store as never, keys, version: '9.9.9', assistant: assistant as never, ...over });
}

const from = (w: FakeWindow) => ({ sender: w.contents, senderFrame: { url: 'texforge://app/index.html' } });
const tick = async (): Promise<void> => void (await vi.advanceTimersByTimeAsync(0));
/** The handler's answer, and what it started as far as it goes without a timer: up to the backend. */
const invoke = async (w: FakeWindow, channel: string, ...args: unknown[]): Promise<unknown> => {
  const answer = await Promise.resolve().then(() => mocks.handlers.get(channel)!(from(w), ...args));
  await tick();
  return answer;
};
const send = (w: FakeWindow, channel: string, ...args: unknown[]): void => mocks.listeners.get(channel)!(from(w), ...args);

const context: AiContext = { file: 'main.tex', line: 3, column: 1, selection: null, around: '     3| <cursor>', section: null, openFiles: ['main.tex'], mainFile: 'main.tex', engine: 'pdflatex', errors: 0 };
const message = (over: Partial<AiMessage> = {}): AiMessage => ({ turn: 't1', conversation: 'c1', text: 'Fix the typo.', context, style: null, ...over });
const heard = (w: FakeWindow): AiEvent[] => events.filter((e) => e.window === w.id).map((e) => e.event);
/** A call of the model that stays until it is stopped. */
const hangs = (_name: string, _args: unknown, signal?: AbortSignal): Promise<AiToolAnswer> => new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));
const STOPPED_ANSWER: AiToolAnswer = { ok: false, content: [{ type: 'text', text: 'Stopped by the user.' }] };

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
  mocks.hosts.length = 0;
  mocks.hostFails = null;
  mocks.lingers = false;
  assistant = makeAssistant();
  events.length = 0;
  accessSent.length = 0;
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
  it('opens the Settings window for a TeXforge window only, at AI Assistant if the window asks for that', () => {
    const open = vi.fn();
    register({ openSettings: open });
    send(makeWindow(), AI_SEND.openSettings);
    send(makeWindow(), AI_SEND.openSettings, 'assistant');
    send(makeWindow(), AI_SEND.openSettings, 'programs');
    expect(open.mock.calls).toEqual([[undefined], ['assistant'], [undefined]]);
    mocks.listeners.get(AI_SEND.openSettings)!({ sender: new EventEmitter(), senderFrame: { url: 'https://example.org/' } });
    expect(open).toHaveBeenCalledTimes(3);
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
    const service = register({ modelsChanged: told });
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

  it('a call goes to the tools’ server, and the window hears when it begins and when it is over', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    const { turn } = openai().runs[0]!;
    expect(turn.tools.map((t) => t.name)).toEqual(['read_file', 'edit_buffer']);
    expect(turn.tools.map((t) => t.description)).toEqual(['About read_file.', `About edit_buffer. ${OWN_NOTES['edit_buffer']}`]);
    expect(mocks.hosts).toHaveLength(1);
    expect(mocks.hosts[0]!.started).toEqual([{ command: 'texforge', args: ['--project', '/papers/one'], env: { TICKET: 'ticket' } }]);
    turn.onText('Let me ');
    turn.onText('look.');
    const long = '가'.repeat(400);
    const asked = turn.tool('read_file', { path: 'main.tex', note: long });
    expect(heard(w).map((e) => e.type)).toEqual(['text', 'text', 'tool']);
    await expect(asked).resolves.toEqual({ ok: true, content: [{ type: 'text', text: 'the read_file answer' }] });
    const [called, over] = heard(w).slice(-2) as [Extract<AiEvent, { type: 'tool' }>, AiEvent];
    expect(called).toEqual({ type: 'tool', turn: 't1', call: { id: expect.any(String), name: 'read_file', args: { path: 'main.tex', note: `${'가'.repeat(299)}…` } } });
    expect(over).toEqual({ type: 'tool-result', turn: 't1', id: called.call.id, result: { ok: true, text: '' } });
    // the server gets the whole of them
    expect(mocks.hosts[0]!.call).toHaveBeenCalledWith('read_file', { path: 'main.tex', note: long }, expect.any(AbortSignal));
    const again = turn.tool('edit_buffer', {});
    await again;
    expect((heard(w).at(-2) as Extract<AiEvent, { type: 'tool' }>).call.id).not.toBe(called.call.id);
  });

  it('a call has no time limit of its own: with the review on it waits for the user', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    let answer = (_a: AiToolAnswer): void => undefined;
    mocks.hosts[0]!.call.mockImplementationOnce(() => new Promise<AiToolAnswer>((r) => (answer = r)));
    const asked = openai().runs[0]!.turn.tool('edit_buffer', {});
    const got = vi.fn();
    void asked.then(got);
    await vi.waitFor(() => expect(mocks.hosts[0]!.call).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(got).not.toHaveBeenCalled();
    answer({ ok: true, content: [{ type: 'text', text: '{"file":"main.tex","outcome":"accepted by the user","version":3,"lines":[{"from":2,"to":4}]}' }] });
    await asked;
    expect(heard(w).at(-1)).toMatchObject({ type: 'tool-result', result: { ok: true, text: 'accepted by the user', edit: { file: 'main.tex', fromLine: 2, toLine: 4, version: 3 } } });
  });

  it('a note about the answer reaches the window while it runs', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    const { turn } = openai().runs[0]!;
    turn.onNote!('This model does not read pictures, so it works without them.');
    send(w, AI_SEND.stop, 't1');
    turn.onNote!('after the end');
    expect(heard(w)).toEqual([
      { type: 'note', turn: 't1', text: 'This model does not read pictures, so it works without them.' },
      { type: 'end', turn: 't1', how: 'stopped' },
    ]);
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
  it('Stop ends the answer: the backend is told, a waiting call is over and gets an error, and nothing more is said', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    const { turn, done } = openai().runs[0]!;
    mocks.hosts[0]!.call.mockImplementationOnce(hangs);
    const asked = turn.tool('edit_buffer', {});
    await vi.waitFor(() => expect(mocks.hosts[0]!.call).toHaveBeenCalled());
    send(w, AI_SEND.stop, 'another turn');
    expect(turn.signal.aborted).toBe(false);
    send(w, AI_SEND.stop, 't1');
    expect(turn.signal.aborted).toBe(true);
    expect((mocks.hosts[0]!.call.mock.calls[0]![2] as AbortSignal).aborted).toBe(true);
    await expect(asked).resolves.toEqual(STOPPED_ANSWER);
    const said = heard(w).length;
    turn.onText('late words');
    turn.onThinking();
    await expect(turn.tool('read_file', { path: 'main.tex' })).resolves.toEqual(STOPPED_ANSWER);
    expect(mocks.hosts[0]!.call).toHaveBeenCalledTimes(1);
    done('done');
    await vi.advanceTimersByTimeAsync(100);
    expect(heard(w)).toHaveLength(said);
    const [over, end] = heard(w).slice(-2);
    expect(over).toEqual({ type: 'tool-result', turn: 't1', id: (heard(w)[0] as Extract<AiEvent, { type: 'tool' }>).call.id, result: { ok: false, text: 'Stopped by the user.' } });
    expect(end).toEqual({ type: 'end', turn: 't1', how: 'stopped' });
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
    mocks.hosts[0]!.call.mockImplementationOnce(hangs);
    const asked = turn.tool('edit_buffer', {});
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
  /** The window has made an edit for the answer `turn` (main/assistant/server.ts tells main). */
  const made = (w: FakeWindow, turn: string, file: string, fromLine: number, toLine: number): void => assistant.edit(w.record, turn, { file, fromLine, toLine });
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
    await first.turn.tool('read_file', { path: 'main.tex' });
    first.turn.onText('Now ');
    first.turn.onText('this.');
    // refused, so nothing was made and the window tells of no edit
    mocks.hosts[0]!.call.mockResolvedValueOnce({ ok: false, content: [{ type: 'text', text: 'old is not there.' }] });
    await first.turn.tool('edit_buffer', {});
    await first.turn.tool('edit_buffer', {});
    made(w, 't1', 'main.tex', 4, 4);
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
    await first.turn.tool('read_file', { path: 'refs.bib' });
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
    mocks.hosts[0]!.call.mockImplementationOnce(hangs);
    void second.turn.tool('edit_buffer', {});
    send(w, AI_SEND.stop, 't2');
    second.turn.onText(' and no more');
    made(w, 'another turn', 'main.tex', 7, 7);
    made(w, 't2', 'main.tex', 2, 3);
    expect((await ask(w, { turn: 't3', text: 'Next' })).turn.earlier).toBe(block('User: Lost', 'Assistant: The answer failed.', 'User: Again', 'Assistant: Half', 'Edited main.tex, lines 2 to 3.', 'Assistant: Stopped by the user.'));
  });

  it('keep an edit the window reports after the answer is over, and none for a conversation that was dropped', async () => {
    register();
    const w = makeWindow();
    const first = await ask(w, { text: 'Edit' });
    await first.turn.tool('edit_buffer', {});
    first.done('done');
    await tick();
    made(w, 't1', 'main.tex', 5, 5);
    expect((await ask(w, { turn: 't2' })).turn.earlier).toBe(block('User: Edit', 'Edited main.tex, line 5.'));
    send(w, AI_SEND.forget, 'c1');
    made(w, 't1', 'main.tex', 6, 6);
    expect((await ask(w, { turn: 't3' })).turn.earlier).toBe('');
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
    expect(claude().options.workDir).toBe(ownFolder());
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

  /** Claude Code's folder of this process: a TeXforge that runs beside this one has its own. */
  const ownFolder = (): string => path.join(mocks.temp, `texforge-claude-${process.pid}`);

  it('quitting waits until its processes have ended, and removes its folder', async () => {
    const service = register();
    await service.state('claude-code');
    await service.state('openai');
    const workDir = ownFolder();
    fs.mkdirSync(workDir);
    // another TeXforge's, also an older one's, which all shared one: they stay
    const others = [`texforge-claude-${process.pid + 1}`, 'texforge-claude'].map((name) => path.join(mocks.temp, name));
    for (const dir of others) fs.mkdirSync(dir);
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
    expect(others.filter((dir) => !fs.existsSync(dir))).toEqual([]);
  });

  it('quitting waits for the tools’ server too, which gets the time to be killed', async () => {
    register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    mocks.lingers = true;
    const quitting = { preventDefault: vi.fn() };
    for (const fn of mocks.app.get('will-quit') ?? []) fn(quitting);
    expect(mocks.hosts[0]!.close).toHaveBeenCalled();
    expect(quitting.preventDefault).toHaveBeenCalled();
    // SIGTERM after 2 s and SIGKILL 5 s later (tool-host.ts): quitting waits longer than that
    await vi.advanceTimersByTimeAsync(7500);
    expect(mocks.quit).not.toHaveBeenCalled();
    mocks.hosts[0]!.gone();
    await tick();
    expect(mocks.quit).toHaveBeenCalled();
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
    const workDir = ownFolder();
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

  // (at that `end` the window takes a waiting edit back: ai-conversation.test.ts)
  it('removed, or given another address or key, the entry that answers ends its answer as stopped', async () => {
    const service = register();
    const w = makeWindow();
    for (const [turn, id, changed] of [
      ['t1', 'claude-1', () => service.keyChanged('https://api.anthropic.com/v1')],
      ['t2', 'openai-1', () => change(() => (listed('openai-1').address = 'https://other.example.org/v1'))],
      ['t3', 'openai-1', () => change((ai) => ai.backends.splice(2, 1))],
    ] as const) {
      const running = await ask(w, id, { turn, text: 'Question' });
      expect(running.turn.signal.aborted, turn).toBe(false);
      changed();
      expect(running.turn.signal.aborted, turn).toBe(true);
      expect(heard(w).at(-1), turn).toEqual({ type: 'end', turn, how: 'stopped' });
    }
  });
});

describe('dispose', () => {
  it('stops every answer, ends the tools’ servers and the backends', async () => {
    const service = register();
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    await service.state('claude-code');
    service.dispose();
    expect(openai().runs[0]!.turn.signal.aborted).toBe(true);
    expect(mocks.hosts[0]!.close).toHaveBeenCalled();
    expect(openai().forget).toHaveBeenCalled();
    expect(openai().dispose).toHaveBeenCalled();
    expect(claude().dispose).toHaveBeenCalled();
  });
});

describe('the permission for the project', () => {
  // words of the file, of its name and of the project's name, to be looked for in what is sent
  const WORDS = ['비밀장', '고유단어', '선택고유', '절제목고유', '프로젝트고유'];
  const root = '/papers/프로젝트고유';
  const secret: AiContext = { ...context, file: '비밀장.tex', openFiles: ['비밀장.tex'], mainFile: '비밀장.tex', around: '     3| 고유단어 <cursor>', selection: { fromLine: 3, toLine: 3, text: '선택고유' }, section: '절제목고유' };
  const sent = (turn: AiTurn): string[] => WORDS.filter((word) => `${turn.earlier}${turn.text}`.includes(word));
  const NOT_ASKED: SideBarAccess = { ok: false, why: 'not-asked', words: 'With your next message TeXforge asks whether the AI may work in this project.' };
  const DENIED: SideBarAccess = { ok: false, why: 'denied', words: 'The AI answers without seeing this project, because you chose Don’t Allow.' };

  it('is asked for before the first message, once for two of them; the answer then runs', async () => {
    register();
    const w = makeWindow(root);
    assistant.state.set(w.id, NOT_ASKED);
    await invoke(w, AI_INVOKE.send, message({ context: secret }));
    expect(assistant.consent).toHaveBeenCalledTimes(1);
    await invoke(w, AI_INVOKE.send, message({ turn: 't2', context: secret }));
    expect(openai().runs).toEqual([]);
    expect(mocks.hosts).toEqual([]);
    expect(heard(w)).toEqual([{ type: 'end', turn: 't1', how: 'stopped' }]);
    assistant.state.set(w.id, { ok: true });
    assistant.answer('allow');
    await tick();
    expect(openai().runs).toHaveLength(1);
    expect(sent(openai().runs[0]!.turn).sort()).toEqual([...WORDS].filter((x) => x !== '프로젝트고유').sort());
    expect(openai().runs[0]!.turn.tools).toHaveLength(2);
  });

  it('without it the model gets no tools and nothing of the project, and a call of its own does nothing', async () => {
    register();
    const w = makeWindow(root);
    assistant.state.set(w.id, DENIED);
    await invoke(w, AI_INVOKE.send, message({ context: secret, style: 'apa7' }));
    const { turn } = openai().runs[0]!;
    expect(turn.tools).toEqual([]);
    expect(sent(turn)).toEqual([]);
    expect(turn.text).toBe(withoutProject('Fix the typo.', 'apa7'));
    expect(assistant.consent).not.toHaveBeenCalled();
    await expect(turn.tool('read_file', { path: '비밀장.tex' })).resolves.toMatchObject({ ok: false });
    expect(mocks.hosts).toEqual([]);
    expect(heard(w)).toEqual([]);
    expect(assistant.answers(w.record)).toBeNull();
  });

  it('is not given by closing the question: the answer runs without the project', async () => {
    register();
    const w = makeWindow(root);
    assistant.state.set(w.id, NOT_ASKED);
    await invoke(w, AI_INVOKE.send, message({ context: secret }));
    assistant.answer(null);
    await tick();
    expect(openai().runs[0]!.turn.tools).toEqual([]);
    expect(sent(openai().runs[0]!.turn)).toEqual([]);
  });

  it('goes between two messages: the backend forgets the conversation, and only its words are told on', async () => {
    register();
    const w = makeWindow(root);
    await invoke(w, AI_INVOKE.send, message({ text: 'How many entries?', context: secret }));
    openai().runs[0]!.turn.onText('Two entries.');
    openai().runs[0]!.done('done');
    await tick();
    expect(openai().forget).not.toHaveBeenCalled();
    assistant.state.set(w.id, DENIED);
    await invoke(w, AI_INVOKE.send, message({ turn: 't2', text: 'And now?', context: secret }));
    expect(openai().forget.mock.calls).toEqual([[openai().runs[0]!.turn.conversation]]);
    const { turn } = openai().runs[1]!;
    expect(turn.earlier).toBe('<earlier>\nUser: How many entries?\nAssistant: Two entries.\n</earlier>\n');
    expect(sent(turn)).toEqual([]);
    expect(turn.tools).toEqual([]);
    openai().runs[1]!.done('done');
    await tick();
    // and given again, the tools come back
    assistant.state.set(w.id, { ok: true });
    await invoke(w, AI_INVOKE.send, message({ turn: 't3', context: secret }));
    expect(openai().forget).toHaveBeenCalledTimes(1);
    expect(openai().runs[2]!.turn.tools).toHaveLength(2);
  });

  it('goes by Disconnect while an answer runs: the answer is stopped, and what the model had is forgotten', async () => {
    register();
    const w = makeWindow(root);
    await invoke(w, AI_INVOKE.send, message({ context: secret }));
    const { turn } = openai().runs[0]!;
    assistant.state.set(w.id, NOT_ASKED);
    for (const f of assistant.disconnected) f(w.record, undefined);
    expect(turn.signal.aborted).toBe(true);
    expect(heard(w)).toEqual([{ type: 'end', turn: 't1', how: 'stopped' }]);
    expect(openai().forget.mock.calls).toEqual([[turn.conversation]]);
    expect(mocks.hosts[0]!.close).toHaveBeenCalled();
    expect(accessSent).toEqual([{ window: w.id, access: NOT_ASKED }]);
  });

  it('goes when the setting is turned off while an answer runs without a call', async () => {
    register();
    const w = makeWindow(root);
    await invoke(w, AI_INVOKE.send, message());
    assistant.state.set(w.id, { ok: false, why: 'connect-off', words: 'off' });
    for (const f of assistant.accessed) f();
    expect(openai().runs[0]!.turn.signal.aborted).toBe(true);
    expect(openai().forget).toHaveBeenCalled();
  });

  it('Stop while the question is up ends the answer; the answer to the question is kept', async () => {
    register();
    const w = makeWindow(root);
    assistant.state.set(w.id, NOT_ASKED);
    await invoke(w, AI_INVOKE.send, message());
    send(w, AI_SEND.stop, 't1');
    expect(heard(w)).toEqual([{ type: 'end', turn: 't1', how: 'stopped' }]);
    assistant.answer('allow');
    await tick();
    expect(openai().runs).toEqual([]);
    expect(assistant.consent).toHaveBeenCalledTimes(1);
  });

  it('a window closed while the question is up: nothing runs', async () => {
    register();
    const w = makeWindow(root);
    assistant.state.set(w.id, NOT_ASKED);
    await invoke(w, AI_INVOKE.send, message());
    w.frame.emit('closed');
    records.delete(w.contents);
    assistant.answer(null);
    await tick();
    expect(openai().runs).toEqual([]);
    expect(mocks.hosts).toEqual([]);
  });

  it('the tools’ server cannot be started: the answer ends with its words', async () => {
    register();
    const w = makeWindow();
    mocks.hostFails = new Error('TeXforge’s tools could not be started: spawn texforge ENOENT.');
    await invoke(w, AI_INVOKE.send, message());
    expect(openai().runs).toEqual([]);
    expect(heard(w)).toEqual([{ type: 'error', turn: 't1', message: 'TeXforge’s tools could not be started: spawn texforge ENOENT.' }]);
  });

  it('with TeXforge’s MCP server chosen, the tools go without notes, and their requests are marked so', async () => {
    register();
    settings.ai.tools = 'mcp';
    const w = makeWindow();
    await invoke(w, AI_INVOKE.send, message());
    expect(openai().runs[0]!.turn.tools).toEqual(SPECS);
    expect(assistant.answers(w.record)).toEqual({ turn: 't1', own: false });
  });

  it('says which answer runs in a window, only while one has the tools', async () => {
    register();
    const w = makeWindow();
    expect(assistant.answers(w.record)).toBeNull();
    await invoke(w, AI_INVOKE.send, message());
    expect(assistant.answers(w.record)).toEqual({ turn: 't1', own: true });
    openai().runs[0]!.done('done');
    await tick();
    expect(assistant.answers(w.record)).toBeNull();
  });

  it('answers a window’s access() and allow(), and no one else’s', async () => {
    register();
    const w = makeWindow();
    assistant.state.set(w.id, DENIED);
    await expect(invoke(w, AI_INVOKE.access)).resolves.toEqual(DENIED);
    assistant.allow.mockImplementationOnce(async () => {
      assistant.state.set(w.id, { ok: true });
      return { ok: true };
    });
    await expect(invoke(w, AI_INVOKE.allow)).resolves.toEqual({ ok: true });
    expect(accessSent).toEqual([{ window: w.id, access: { ok: true } }]);
    const stranger = { sender: new EventEmitter(), senderFrame: { url: 'https://example.org/' } };
    for (const channel of [AI_INVOKE.access, AI_INVOKE.allow]) await expect(Promise.resolve().then(() => mocks.handlers.get(channel)!(stranger))).rejects.toThrow(/refused/);
  });
});
