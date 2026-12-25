// The AI Side Bar part of the Settings window (main/settings-window.ts,
// preload/settings-preload.ts): its calls are answered only for the window's own page and every
// argument is checked in main; opening the window asks no server and starts no program, and only
// the part shown has Claude Code's models looked for; an entry of the list is added, changed by its
// ID and removed, removing only after a question that says what goes; a key is kept only for an
// entry's server and no answer carries one; Check asks main's side bar, and only the command it
// gave can be copied; the page is told of changes.

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  api: null as unknown,
  invoked: [] as unknown[][],
  events: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
  /** What the window's page sends without asking for an answer. */
  listeners: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
  copied: [] as string[],
}));

vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: class {
    readonly sent: unknown[][] = [];
    readonly webContents = { send: (...args: unknown[]) => this.sent.push(args) };
    show = (): void => undefined;
    focus = (): void => undefined;
    on = (): void => undefined;
    once = (): void => undefined;
    loadURL = async (): Promise<void> => undefined;
    isDestroyed = (): boolean => false;
    close = (): void => undefined;
  },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => electron.handlers.set(channel, fn),
    on: (channel: string, fn: (event: unknown, ...args: unknown[]) => void) => electron.listeners.set(channel, fn),
  },
  clipboard: { writeText: (text: string) => void electron.copied.push(text) },
  // the preload's side
  contextBridge: { exposeInMainWorld: (_name: string, api: unknown) => (electron.api = api) },
  ipcRenderer: {
    invoke: (...args: unknown[]) => (electron.invoked.push(args), Promise.resolve()),
    send: (...args: unknown[]) => void electron.invoked.push(args),
    on: (channel: string, fn: (event: unknown, ...args: unknown[]) => void) => electron.events.set(channel, fn),
  },
  nativeTheme: { shouldUseDarkColors: false },
  dialog: {},
  shell: {},
}));

const { SettingsWindow } = await import('../src/main/settings-window.ts');
const { UserSettingsStore } = await import('../src/main/settings.ts');
const { AI_KEY_MAX, AI_SECTION, SETTINGS_EVENT, SETTINGS_INVOKE, SETTINGS_PAGE, SETTINGS_SEND } = await import('../src/shared/settings-window-api.ts');
type Settings = Awaited<ReturnType<typeof UserSettingsStore.load>>;
type Ai = NonNullable<ConstructorParameters<typeof SettingsWindow>[0]['ai']>;
type AiState = import('../src/shared/ai-api.ts').AiState;
type AiBackendEntry = import('../src/shared/ai-api.ts').AiBackendEntry;
type AiPartState = import('../src/shared/settings-window-api.ts').AiPartState;
type AiSetResult = import('../src/shared/settings-window-api.ts').AiSetResult;
type Question = { purpose: string; type: string; message: string; detail?: string; buttons: string[]; defaultId: number; cancelId: number };

const KEY = 'made-up-key-4f1c';
const HERE = 'http://127.0.0.1:8002/v1';
const OMLX = 'http://127.0.0.1:8004/v1';
const ANTHROPIC = 'https://api.anthropic.com/v1';

const entry = (id: string, kind: AiBackendEntry['kind'], more: Partial<AiBackendEntry> = {}): AiBackendEntry => ({ id, kind, on: true, name: '', address: '', omlx: false, path: '', ...more });
const CLAUDE_CODE = entry('claude-code', 'claude-code');
const OMLX_ENTRY = entry('omlx', 'openai', { omlx: true, on: false });

/** The side bar's part of main, as far as the window uses it. */
function aiParts() {
  const keys = new Map<string, string>();
  return {
    keys,
    state: vi.fn(async (backend: string): Promise<AiState> => ({ backend, ready: true, models: [{ id: 'qwen3', label: 'qwen3' }], where: 'On this Mac' })),
    hasKey: vi.fn((address: string) => keys.has(address)),
    setKey: vi.fn((address: string, key: string): void => void (key ? keys.set(address, key) : keys.delete(address))),
    omlx: vi.fn((): { address: string } | null => null),
    look: vi.fn((): void => undefined),
  };
}

let dir: string;
let settings: Settings;
let ai: ReturnType<typeof aiParts>;
type Win = ReturnType<InstanceType<typeof SettingsWindow>['open']>;
let win: Win;
/** What main asked the user, and the button the test answers with (0 is Remove). */
let questions: Question[];
let button: number;

type Seam = { texforgePromptSeam?: (purpose: string, options: Omit<Question, 'purpose'>) => number };

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tf-ai-window-'));
  settings = await UserSettingsStore.load(dir);
  ai = aiParts();
  questions = [];
  button = 1;
  (globalThis as Seam).texforgePromptSeam = (purpose, options) => (questions.push({ purpose, ...options }), button);
  electron.handlers.clear();
  electron.invoked.length = 0;
  electron.copied.length = 0;
});
afterEach(async () => {
  delete (globalThis as Seam).texforgePromptSeam;
  await settings.update(() => undefined); // every write has landed
  await rm(dir, { recursive: true, force: true });
});

function opened(parts: Ai | null = ai): InstanceType<typeof SettingsWindow> {
  const w = new SettingsWindow({ settings, preload: 'settings-preload.cjs', headless: true, devTools: false, help: { open: () => undefined } as never, ...(parts ? { ai: parts } : {}) });
  win = w.open();
  return w;
}
const page = () => ({ sender: win.webContents, senderFrame: { url: `texforge://app/${SETTINGS_PAGE}` } });
const call = async <T = AiSetResult>(channel: string, ...args: unknown[]): Promise<T> => (await electron.handlers.get(channel)!(page(), ...args)) as T;
const part = (): Promise<AiPartState> => call<AiPartState>(SETTINGS_INVOKE.ai);
const sent = (): AiPartState[] => (win as unknown as { sent: unknown[][] }).sent.filter((a) => a[0] === SETTINGS_EVENT.ai).map((a) => a[1] as AiPartState);
const inFile = async (): Promise<string> => readFile(settings.file, 'utf8').catch(() => '');
const entries = (): AiBackendEntry[] => settings.get().ai.backends;
const list = (...backends: AiBackendEntry[]): Promise<void> => settings.update((s) => void (s.ai.backends = backends.map((b) => ({ ...b }))));

const AI_CALLS = [SETTINGS_INVOKE.ai, SETTINGS_INVOKE.setAi, SETTINGS_INVOKE.setAiEntry, SETTINGS_INVOKE.addAi, SETTINGS_INVOKE.removeAi, SETTINGS_INVOKE.setAiKey, SETTINGS_INVOKE.checkAi, SETTINGS_INVOKE.copyAiCommand];
/** Claude Code's rows under their plain names: the program has told nothing here. */
const PLAIN = [{ id: '', label: 'Claude Code’s choice' }, { id: 'fable', label: 'Fable' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }];

describe('the AI Side Bar part’s calls', () => {
  it('are answered only for the window’s own page', async () => {
    opened();
    const others = [
      { sender: {}, senderFrame: { url: `texforge://app/${SETTINGS_PAGE}` } },
      { sender: win.webContents, senderFrame: { url: 'texforge://app/index.html' } },
      { sender: win.webContents, senderFrame: null },
    ];
    for (const channel of AI_CALLS) {
      for (const event of others) expect(() => electron.handlers.get(channel)!(event, 'omlx', 'on', true), channel).toThrow(/refused/);
    }
    for (const fn of [ai.state, ai.hasKey, ai.setKey, ai.omlx]) expect(fn).not.toHaveBeenCalled();
    expect(entries()[1]!.on).toBe(false);
    expect(questions).toEqual([]);
  });

  it('show the list and what main reads beside it, asking no server and starting nothing', async () => {
    opened();
    await call(SETTINGS_INVOKE.state);
    const blank = { name: '', address: '', path: '', model: '', effort: '', server: '', keySaved: false };
    expect(await part()).toEqual({
      entries: [
        { ...blank, id: 'claude-code', kind: 'claude-code', omlx: false, on: true, title: 'Claude Code', where: 'Anthropic, through Claude Code' },
        { ...blank, id: 'omlx', kind: 'openai', omlx: true, on: false, title: 'oMLX', where: '' },
      ],
      backend: '',
      tools: 'own',
      apa7Switch: true,
      omlxAddress: null,
      claudeModels: PLAIN,
    });
    expect(ai.hasKey).not.toHaveBeenCalled(); // no server, no key to look for
    ai.omlx.mockReturnValue({ address: OMLX });
    ai.keys.set(HERE, KEY);
    ai.keys.set(ANTHROPIC, KEY);
    await list(
      entry('claude-code', 'claude-code', { path: '/usr/local/bin/claude' }),
      entry('omlx', 'openai', { omlx: true }),
      entry('openai-1', 'openai', { address: HERE, name: '연구실 서버' }),
      entry('claude-1', 'claude'),
      entry('openai-2', 'openai', { address: 'https://api.example.com/v1', on: false }),
    );
    await settings.update((s) => {
      s.ai.backend = 'openai-1';
      s.ai.models = { 'claude-code': 'opus', 'openai-1': 'qwen3' };
      s.ai.efforts = { 'claude-code': 'low', 'claude-1': 'high' };
    });
    const state = await part();
    expect(state.entries.map((e) => [e.id, e.title, e.where, e.server, e.keySaved])).toEqual([
      ['claude-code', 'Claude Code', 'Anthropic, through Claude Code', '', false],
      ['omlx', 'oMLX', 'On this Mac', '', false],
      ['openai-1', '연구실 서버', 'On this Mac', HERE, true],
      ['claude-1', 'api.anthropic.com', 'api.anthropic.com', ANTHROPIC, true],
      ['openai-2', 'api.example.com', 'api.example.com', 'https://api.example.com/v1', false],
    ]);
    expect(state).toMatchObject({ backend: 'openai-1', omlxAddress: OMLX });
    expect(state.entries[0]).toMatchObject({ path: '/usr/local/bin/claude', model: 'opus', effort: 'low' });
    expect(state.entries[2]).toMatchObject({ name: '연구실 서버', address: HERE, model: 'qwen3', effort: '' });
    expect(state.entries[3]).toMatchObject({ effort: 'high' });
    ai.omlx.mockReturnValue(null);
    expect((await part()).entries[1]).toMatchObject({ where: '' });
    expect(ai.state).not.toHaveBeenCalled();
    expect(JSON.stringify([state, await part(), sent()])).not.toContain(KEY);
  });

  it('change who answers, the tools and the APA 7th switch, checked first', async () => {
    opened();
    const set = (field: unknown, value: unknown): Promise<AiSetResult> => call(SETTINGS_INVOKE.setAi, field, value);
    expect(await set('backend', 'claude-code')).toMatchObject({ ok: true, state: { backend: 'claude-code' } });
    expect(await set('tools', 'mcp')).toMatchObject({ ok: true, state: { tools: 'mcp' } });
    expect(await set('apa7Switch', false)).toMatchObject({ ok: true, state: { apa7Switch: false } });
    expect(await set('backend', '')).toMatchObject({ ok: true, state: { backend: '' } });
    expect(JSON.parse(await inFile()).ai).toEqual(settings.get().ai);
    const before = await inFile();
    for (const [field, value] of [['backend', 'openai-7'], ['backend', 7], ['backend', null], ['tools', 'theirs'], ['apa7Switch', 'no'], ['apa7Switch', undefined]]) {
      expect((await set(field, value)).ok, `${String(field)} = ${String(value)}`).toBe(false);
    }
    for (const field of ['backends', 'models', 'efforts', 'favorites', 'address', 'ai.backend', 'ui.theme', '__proto__', 7, null]) {
      expect(await set(field, 'x'), String(field)).toEqual({ ok: false, message: 'This setting is not changed here.' });
    }
    expect(await inFile()).toBe(before);
    // the form's own call changes none of them
    expect((await call(SETTINGS_INVOKE.set, 'ai.apa7Switch', true)).ok).toBe(false);
    expect(settings.get().ai.apa7Switch).toBe(false);
  });

  it('change an entry of the list by its ID, each value checked as settings.json is', async () => {
    opened();
    await list(CLAUDE_CODE, OMLX_ENTRY, entry('openai-1', 'openai'), entry('claude-1', 'claude'));
    const set = (id: unknown, field: unknown, value: unknown): Promise<AiSetResult> => call(SETTINGS_INVOKE.setAiEntry, id, field, value);
    expect(await set('openai-1', 'address', ' http://127.0.0.1:8002 ')).toMatchObject({ ok: true, state: { entries: [{}, {}, { address: HERE, where: 'On this Mac', title: '127.0.0.1:8002' }, {}] } });
    for (const [id, field, value] of [
      ['openai-1', 'name', '  집 서버 '],
      ['openai-1', 'model', ' qwen3 '],
      ['claude-1', 'address', 'https://gateway.example.com'],
      ['claude-1', 'effort', 'max'],
      ['claude-code', 'path', '/opt/homebrew/bin/claude'],
      ['claude-code', 'model', 'sonnet'],
      ['omlx', 'on', true],
      ['claude-code', 'on', false],
    ]) {
      expect((await set(id, field, value)).ok, `${String(id)} ${String(field)}`).toBe(true);
    }
    expect(entries()).toEqual([
      { ...CLAUDE_CODE, on: false, path: '/opt/homebrew/bin/claude' },
      { ...OMLX_ENTRY, on: true },
      entry('openai-1', 'openai', { address: HERE, name: '집 서버' }),
      entry('claude-1', 'claude', { address: 'https://gateway.example.com/v1' }),
    ]);
    expect(settings.get().ai.models).toEqual({ 'openai-1': 'qwen3', 'claude-code': 'sonnet' });
    expect(settings.get().ai.efforts).toEqual({ 'claude-1': 'max' });
    // taken back
    expect((await set('openai-1', 'model', '')).ok).toBe(true);
    expect((await set('claude-1', 'effort', '')).ok).toBe(true);
    expect((await set('claude-1', 'address', '')).ok).toBe(true);
    expect((await set('openai-1', 'name', '')).ok).toBe(true);
    expect(settings.get().ai.models).toEqual({ 'claude-code': 'sonnet' });
    expect(settings.get().ai.efforts).toEqual({});
    const before = await inFile();
    const why = async (id: unknown, field: unknown, value: unknown): Promise<string> => {
      const r = await set(id, field, value);
      return r.ok ? 'taken' : r.message;
    };
    expect(await why('openai-1', 'address', 'http://example.com')).toBe('Use https:// for example.com: plain http:// is only for this Mac, private networks and Tailscale.');
    expect(await why('openai-1', 'address', `https://example.com/${'a'.repeat(500)}`)).toBe('An address can have at most 500 characters.');
    expect(await why('openai-1', 'name', 'a'.repeat(101))).toBe('A name can have at most 100 characters, all of them printable.');
    expect(await why('openai-1', 'name', 'a\nb')).toBe('A name can have at most 100 characters, all of them printable.');
    expect(await why('openai-1', 'model', 7)).toBe('A model’s name can have at most 200 characters, all of them printable.');
    expect(await why('claude-code', 'model', '--help')).toBe('A model’s name can have at most 200 printable characters, and cannot begin with “-”.');
    expect(await why('claude-code', 'path', 'claude')).toBe('Give the program’s full path, such as /opt/homebrew/bin/claude, or leave this empty.');
    expect(await why('claude-1', 'effort', 'ultra')).toBe('Choose one of the levels, or Default.');
    expect(await why('omlx', 'on', 'yes')).toBe('This is on or off.');
    for (const value of [undefined, null]) for (const field of ['on', 'name', 'address', 'model']) expect((await set('openai-1', field, value)).ok, `${field} = ${String(value)}`).toBe(false);
    for (const [id, field] of [['claude-code', 'address'], ['claude-code', 'name'], ['omlx', 'address'], ['omlx', 'name'], ['openai-1', 'path'], ['openai-1', 'effort'], ['claude-1', 'path'], ['openai-1', 'id'], ['openai-1', 'kind'], ['openai-1', 'omlx'], ['openai-1', '__proto__'], ['openai-1', 7]]) {
      expect(await set(id, field, 'x'), `${String(id)} ${String(field)}`).toEqual({ ok: false, message: 'This setting is not changed here.' });
    }
    for (const id of ['openai-7', '', 7, null, '__proto__']) expect(await why(id, 'on', true), String(id)).toBe('This backend is not in the list any more.');
    expect(await inFile()).toBe(before);
  });

  it('add an entry of each kind, Claude Code and oMLX once, and 20 at most', async () => {
    opened();
    const add = (kind: unknown): Promise<AiSetResult> => call(SETTINGS_INVOKE.addAi, kind);
    expect(await add('openai')).toMatchObject({ ok: true, added: 'openai-1' });
    expect(await add('openai')).toMatchObject({ ok: true, added: 'openai-2' });
    expect(await add('claude')).toMatchObject({ ok: true, added: 'claude-1' });
    expect(entries().map((e) => e.id)).toEqual(['claude-code', 'omlx', 'openai-1', 'openai-2', 'claude-1']);
    expect(entries().at(-1)).toEqual(entry('claude-1', 'claude'));
    for (const once of ['claude-code', 'omlx']) expect(await add(once), once).toEqual({ ok: false, message: 'It is in the list already.' });
    for (const bad of ['codex', '', 7, null, '__proto__']) expect((await add(bad)).ok, String(bad)).toBe(false);
    await list(CLAUDE_CODE);
    expect(await add('omlx')).toMatchObject({ ok: true, added: 'omlx' });
    expect(entries()[1]).toEqual(entry('omlx', 'openai', { omlx: true }));
    await settings.update((s) => {
      for (let n = 1; s.ai.backends.length < 20; n++) s.ai.backends.push(entry(`openai-${n}`, 'openai'));
    });
    expect(await add('openai')).toEqual({ ok: false, message: 'The list holds at most 20 backends.' });
    expect(entries()).toHaveLength(20);
  });

  it('remove an entry after a question that says what goes: the entry, its key, its favorites', async () => {
    opened();
    const favorite = (backend: string, model: string) => ({ backend, model, label: model || 'Claude Code’s choice' });
    await list(CLAUDE_CODE, entry('openai-1', 'openai', { address: HERE }), entry('openai-2', 'openai', { address: HERE }), entry('claude-1', 'claude'));
    await settings.update((s) => {
      s.ai.backend = 'openai-1';
      s.ai.models = { 'openai-1': 'qwen3', 'claude-code': 'opus' };
      s.ai.efforts = { 'claude-1': 'low' };
      s.ai.favorites = [favorite('openai-1', 'qwen3'), favorite('claude-1', 'c'), favorite('claude-code', ''), favorite('claude-1', 'd')];
    });
    ai.keys.set(HERE, KEY);
    ai.keys.set(ANTHROPIC, KEY);
    const remove = (id: unknown): Promise<AiSetResult> => call(SETTINGS_INVOKE.removeAi, id);
    // Cancel is the default, and changes nothing
    const before = await inFile();
    expect(await remove('claude-1')).toMatchObject({ ok: true, state: { backend: 'openai-1' } });
    expect(questions.at(-1)).toEqual({
      purpose: 'ai-remove',
      type: 'warning',
      message: 'Remove api.anthropic.com from the list?',
      detail: 'This removes the entry, the key saved for api.anthropic.com, and its 2 favorite models.',
      buttons: ['Remove', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    expect(await inFile()).toBe(before);
    expect(ai.setKey).not.toHaveBeenCalled();
    button = 0;
    // a key that another entry sends too stays
    expect(await remove('openai-1')).toMatchObject({ ok: true, state: { backend: '' } });
    expect(questions.at(-1)!.detail).toBe('This removes the entry and its favorite model.');
    expect(ai.setKey).not.toHaveBeenCalled();
    expect(entries().map((e) => e.id)).toEqual(['claude-code', 'openai-2', 'claude-1']);
    expect(settings.get().ai.models).toEqual({ 'claude-code': 'opus' });
    expect(settings.get().ai.favorites).toEqual([favorite('claude-1', 'c'), favorite('claude-code', ''), favorite('claude-1', 'd')]);
    expect(await remove('claude-1')).toMatchObject({ ok: true });
    expect(ai.setKey.mock.calls).toEqual([[ANTHROPIC, '']]);
    expect(settings.get().ai.efforts).toEqual({});
    expect(settings.get().ai.favorites).toEqual([favorite('claude-code', '')]);
    // the last one that sends the key takes it with it
    expect(await remove('openai-2')).toMatchObject({ ok: true });
    expect(questions.at(-1)).toMatchObject({ message: 'Remove 127.0.0.1:8002 from the list?', detail: 'This removes the entry and the key saved for 127.0.0.1:8002.' });
    expect(ai.setKey.mock.calls.at(-1)).toEqual([HERE, '']);
    button = 1;
    await list(CLAUDE_CODE, entry('openai-3', 'openai'));
    await remove('openai-3');
    expect(questions.at(-1)).toMatchObject({ message: 'Remove OpenAI Endpoint from the list?', detail: 'This removes the entry.' });
    const asked = questions.length;
    for (const bad of ['openai-7', '', 7, null, '__proto__']) expect(await remove(bad), String(bad)).toEqual({ ok: false, message: 'This backend is not in the list any more.' });
    expect(questions).toHaveLength(asked);
    // a key that cannot be removed: the entry stays
    button = 0;
    await list(CLAUDE_CODE, entry('openai-1', 'openai', { address: HERE }));
    ai.keys.set(HERE, KEY);
    ai.setKey.mockImplementationOnce(() => {
      throw new Error('TeXforge cannot write the keys’ file.');
    });
    expect(await remove('openai-1')).toEqual({ ok: false, message: 'TeXforge cannot write the keys’ file.' });
    expect(entries()).toHaveLength(2);
  });

  it('save a key for an entry’s server, and no other, and never give it back', async () => {
    opened();
    await list(CLAUDE_CODE, OMLX_ENTRY, entry('openai-1', 'openai'), entry('claude-1', 'claude'));
    const save = (id: unknown, server: unknown, key: unknown): Promise<AiSetResult> => call(SETTINGS_INVOKE.setAiKey, id, server, key);
    const NOT_IT = { ok: false, message: 'That is not the server in the settings.' };
    for (const id of ['openai-1', 'claude-code', 'omlx']) expect(await save(id, '', KEY), id).toEqual(NOT_IT); // no server
    await settings.update((s) => void (s.ai.backends[2]!.address = HERE));
    for (const other of ['https://api.example.com/v1', `${HERE}/`, '', 7, null]) expect(await save('openai-1', other, KEY), String(other)).toEqual(NOT_IT);
    expect(await save('openai-7', HERE, KEY)).toEqual(NOT_IT);
    for (const bad of [7, null, undefined, 'a\nb', 'a\u0000b', 'clé', 'x'.repeat(AI_KEY_MAX + 1)]) {
      expect(await save('openai-1', HERE, bad), String(bad).slice(0, 20)).toEqual({ ok: false, message: 'A key can have at most 4096 characters, all of them plain printable ones.' });
    }
    expect(ai.setKey).not.toHaveBeenCalled();
    const saved = await save('openai-1', HERE, `  ${KEY}  `);
    expect(saved).toMatchObject({ ok: true, state: { entries: [{}, {}, { keySaved: true }, { keySaved: false }] } });
    expect(ai.setKey.mock.calls).toEqual([[HERE, KEY]]);
    expect(await save('openai-1', HERE, '')).toMatchObject({ ok: true, state: { entries: [{}, {}, { keySaved: false }, {}] } });
    expect(ai.setKey.mock.calls.at(-1)).toEqual([HERE, '']);
    // Anthropic's own, for a Claude endpoint without an address
    expect((await save('claude-1', ANTHROPIC, 'x'.repeat(AI_KEY_MAX))).ok).toBe(true);
    ai.setKey.mockImplementationOnce(() => {
      throw new Error('TeXforge cannot save the key, because this system offers no way to encrypt it.');
    });
    expect(await save('openai-1', HERE, KEY)).toEqual({ ok: false, message: 'TeXforge cannot save the key, because this system offers no way to encrypt it.' });
    expect(JSON.stringify([saved, sent(), await part()])).not.toContain(KEY);
    expect(await inFile()).not.toContain(KEY);
  });

  it('check an entry with the side bar, and say when it cannot', async () => {
    opened();
    const check = (id: unknown): Promise<AiState> => call<AiState>(SETTINGS_INVOKE.checkAi, id);
    // one that is off too
    expect(await check('omlx')).toEqual({ backend: 'omlx', ready: true, models: [{ id: 'qwen3', label: 'qwen3' }], where: 'On this Mac' });
    expect(ai.state.mock.calls).toEqual([['omlx']]);
    for (const bad of ['codex', 'openai-7', '', 7, null]) expect(await check(bad), String(bad)).toMatchObject({ ready: false, message: 'TeXforge cannot check that.' });
    expect(ai.state).toHaveBeenCalledTimes(1);
    // an error's words could quote what was sent, the key among it
    ai.state.mockRejectedValueOnce(new Error(`Headers: Bearer ${KEY}`));
    expect(await check('claude-code')).toEqual({ backend: 'claude-code', ready: false, message: 'The check failed.' });
  });

  it('copy the command the last check of Claude Code gave, and nothing a page names', async () => {
    opened();
    const copy = (...args: unknown[]): Promise<boolean> => call<boolean>(SETTINGS_INVOKE.copyAiCommand, ...args);
    expect(await copy('rm -rf ~')).toBe(false);
    ai.state.mockResolvedValueOnce({ backend: 'claude-code', ready: false, message: 'Claude Code is signed out.', command: 'claude auth login' });
    await call(SETTINGS_INVOKE.checkAi, 'claude-code');
    await call(SETTINGS_INVOKE.checkAi, 'omlx'); // the server's check takes nothing from it
    expect(await copy('rm -rf ~')).toBe(true);
    expect(electron.copied).toEqual(['claude auth login']);
    await call(SETTINGS_INVOKE.checkAi, 'claude-code'); // signed in now
    expect(await copy()).toBe(false);
    expect(electron.copied).toEqual(['claude auth login']);
  });

  it('tell the page when the settings change, with oMLX’s address read again', async () => {
    opened();
    await settings.update((s) => void (s.ai.models = { omlx: 'gemma' })); // as the side bar's model menu does
    expect(sent().at(-1)).toMatchObject({ omlxAddress: null, entries: [{}, { model: 'gemma' }] });
    // as main's readOmlx gives it: its key goes no further
    ai.omlx.mockReturnValue({ address: OMLX, key: KEY } as never);
    await settings.update((s) => void (s.ai.backends[1]!.on = true));
    expect(sent().at(-1)).toMatchObject({ omlxAddress: OMLX, entries: [{}, { on: true, where: 'On this Mac' }] });
    expect(JSON.stringify([sent(), await part()])).not.toContain(KEY);
  });

  it('keep the settings, but no key, and check nothing, without the side bar’s part', async () => {
    opened(null);
    await list(CLAUDE_CODE, entry('openai-1', 'openai'));
    expect((await call(SETTINGS_INVOKE.setAiEntry, 'openai-1', 'address', HERE)).ok).toBe(true);
    expect(await part()).toMatchObject({ omlxAddress: null, entries: [{}, { address: HERE, keySaved: false }] });
    expect(await call(SETTINGS_INVOKE.setAiKey, 'openai-1', HERE, KEY)).toEqual({ ok: false, message: 'TeXforge cannot keep a key here.' });
    expect(await call(SETTINGS_INVOKE.checkAi, 'openai-1')).toEqual({ backend: 'openai-1', ready: false, message: 'TeXforge cannot check that here.' });
    button = 0;
    expect((await call(SETTINGS_INVOKE.removeAi, 'openai-1')).ok).toBe(true);
    expect(entries()).toHaveLength(1);
  });

  // the versions of Claude Code's models in the part's list, without a press of Check (service.ts
  // starts the program only if it is the one that answers)
  it('have Claude Code’s models looked for while the part is shown, and at no other time', async () => {
    opened();
    const section = (id: string): void => electron.listeners.get(SETTINGS_SEND.section)!(page(), id);
    await settings.update((s) => void (s.ai.backend = 'claude-code')); // the window not yet at any section
    section('editor');
    await settings.update((s) => void (s.ai.models = { 'claude-code': 'opus' }));
    expect(ai.look).not.toHaveBeenCalled();
    section(AI_SECTION);
    expect(ai.look).toHaveBeenCalledTimes(1);
    await settings.update((s) => void (s.ai.backends[0]!.path = '/usr/local/bin/claude'));
    expect(ai.look).toHaveBeenCalledTimes(2);
    section('editor');
    await settings.update((s) => void (s.ai.models = { 'claude-code': 'sonnet' }));
    expect(ai.look).toHaveBeenCalledTimes(2);
    section(AI_SECTION);
    expect(ai.look).toHaveBeenCalledTimes(3);
    // closed, the section is remembered for the next time, and nothing is looked for
    (win as unknown as { isDestroyed(): boolean }).isDestroyed = () => true;
    await settings.update((s) => void (s.ai.models = {}));
    expect(ai.look).toHaveBeenCalledTimes(3);
    // a page's word for another window's section is nothing
    expect(() => electron.listeners.get(SETTINGS_SEND.section)!({ sender: {}, senderFrame: null }, AI_SECTION)).not.toThrow();
    expect(ai.look).toHaveBeenCalledTimes(3);
  });

  it('are not needed to open the window at the part', async () => {
    const w = new SettingsWindow({ settings, preload: 'p.cjs', headless: true, devTools: false, help: { open: () => undefined } as never, ai });
    win = w.open(AI_SECTION);
    expect(await call(SETTINGS_INVOKE.state)).toMatchObject({ section: AI_SECTION, asked: AI_SECTION });
    expect(ai.state).not.toHaveBeenCalled();
  });
});

describe('the preload, for the AI Side Bar part', () => {
  it('hands the page’s words to the window’s own channels, and nothing longer than main reads', async () => {
    await import('../src/preload/settings-preload.ts');
    const api = electron.api as import('../src/shared/settings-window-api.ts').SettingsWindowApi;
    electron.invoked.length = 0;
    void api.ai();
    void api.setAi('apa7Switch', false);
    void api.setAi('backend', 'x'.repeat(5000));
    void api.setAiEntry('openai-1', 'on', true);
    void api.setAiEntry('x'.repeat(99), 'address', 'x'.repeat(5000));
    void api.addAi('openai');
    void api.removeAi('claude-1');
    void api.setAiKey('openai-1', HERE, KEY);
    void api.setAiKey('openai-1', HERE, 'x'.repeat(AI_KEY_MAX + 9));
    void api.setAiKey('openai-1', HERE, 7 as never);
    void api.checkAi('claude-code');
    void api.copyAiCommand();
    expect(electron.invoked).toEqual([
      [SETTINGS_INVOKE.ai],
      [SETTINGS_INVOKE.setAi, 'apa7Switch', false],
      [SETTINGS_INVOKE.setAi, 'backend', 'x'.repeat(2001)],
      [SETTINGS_INVOKE.setAiEntry, 'openai-1', 'on', true],
      [SETTINGS_INVOKE.setAiEntry, 'x'.repeat(40), 'address', 'x'.repeat(2001)],
      [SETTINGS_INVOKE.addAi, 'openai'],
      [SETTINGS_INVOKE.removeAi, 'claude-1'],
      [SETTINGS_INVOKE.setAiKey, 'openai-1', HERE, KEY],
      [SETTINGS_INVOKE.setAiKey, 'openai-1', HERE, 'x'.repeat(AI_KEY_MAX + 1)],
      // not '', which would remove the key
      [SETTINGS_INVOKE.setAiKey, 'openai-1', HERE, null],
      [SETTINGS_INVOKE.checkAi, 'claude-code'],
      [SETTINGS_INVOKE.copyAiCommand],
    ]);
    const told: AiPartState[] = [];
    api.onAi((s) => told.push(s));
    electron.events.get(SETTINGS_EVENT.ai)!({}, { backend: 'omlx' });
    expect(told).toEqual([{ backend: 'omlx' }]);
  });
});
