// The AI Side Bar part of the Settings window (main/settings-window.ts,
// preload/settings-preload.ts): its calls are answered only for the window's own page and every
// argument is checked in main; opening the window asks no server and starts no program, and only
// the part shown has Claude Code's models looked for; a key is kept only for the server the
// settings name and no answer carries one; Check asks main's side bar, and only the command it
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
type AiPartState = import('../src/shared/settings-window-api.ts').AiPartState;
type AiSetResult = import('../src/shared/settings-window-api.ts').AiSetResult;

const KEY = 'sk-made-up-4f1c';
const HERE = 'http://127.0.0.1:8002/v1';
const OMLX = 'http://127.0.0.1:8004/v1';

/** The side bar's part of main, as far as the window uses it. */
function aiParts() {
  const keys = new Map<string, string>();
  return {
    keys,
    state: vi.fn(async (backend: string): Promise<AiState> => ({ backend: backend as 'openai', ready: true, models: [{ id: 'qwen3', label: 'qwen3' }], where: 'On this Mac' })),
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

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tf-ai-window-'));
  settings = await UserSettingsStore.load(dir);
  ai = aiParts();
  electron.handlers.clear();
  electron.invoked.length = 0;
  electron.copied.length = 0;
});
afterEach(async () => {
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

const AI_CALLS = [SETTINGS_INVOKE.ai, SETTINGS_INVOKE.setAi, SETTINGS_INVOKE.setAiKey, SETTINGS_INVOKE.checkAi, SETTINGS_INVOKE.copyAiCommand];

describe('the AI Side Bar part’s calls', () => {
  it('are answered only for the window’s own page', async () => {
    opened();
    const others = [
      { sender: {}, senderFrame: { url: `texforge://app/${SETTINGS_PAGE}` } },
      { sender: win.webContents, senderFrame: { url: 'texforge://app/index.html' } },
      { sender: win.webContents, senderFrame: null },
    ];
    for (const channel of AI_CALLS) {
      for (const event of others) expect(() => electron.handlers.get(channel)!(event, 'omlx', true), channel).toThrow(/refused/);
    }
    for (const fn of [ai.state, ai.hasKey, ai.setKey, ai.omlx]) expect(fn).not.toHaveBeenCalled();
    expect(settings.get().ai.omlx).toBe(false);
  });

  it('show what is set, and what main reads beside it, asking no server and starting nothing', async () => {
    opened();
    await call(SETTINGS_INVOKE.state);
    // Claude Code's rows under their plain names: the program has told nothing here
    const claudeModels = [{ id: '', label: 'Claude Code’s choice' }, { id: 'fable', label: 'Fable' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }];
    expect(await part()).toEqual({ backend: 'openai', omlx: false, address: '', model: '', claudeModel: '', claudeEffort: '', claudePath: '', tools: 'own', omlxAddress: null, keySaved: false, where: '', claudeModels });
    expect(ai.hasKey).not.toHaveBeenCalled(); // no server, no key to look for
    ai.omlx.mockReturnValue({ address: OMLX });
    ai.keys.set(HERE, KEY);
    await settings.update((s) => Object.assign(s.ai, { address: HERE, model: 'qwen3', claudeModel: 'opus', claudeEffort: 'low', claudePath: '/usr/local/bin/claude' }));
    expect(await part()).toEqual({ backend: 'openai', omlx: false, address: HERE, model: 'qwen3', claudeModel: 'opus', claudeEffort: 'low', claudePath: '/usr/local/bin/claude', tools: 'own', omlxAddress: OMLX, keySaved: true, where: 'On this Mac', claudeModels });
    await settings.update((s) => (s.ai.address = 'https://api.example.com/v1'));
    expect(await part()).toMatchObject({ keySaved: false, where: 'api.example.com' });
    await settings.update((s) => (s.ai.omlx = true));
    expect(await part()).toMatchObject({ omlx: true, where: 'On this Mac' });
    ai.omlx.mockReturnValue(null);
    expect(await part()).toMatchObject({ omlxAddress: null, where: '' });
    await settings.update((s) => (s.ai.backend = 'claude-code'));
    expect(await part()).toMatchObject({ where: 'Anthropic, through Claude Code' });
    expect(ai.state).not.toHaveBeenCalled();
    expect(JSON.stringify([await part(), sent()])).not.toContain(KEY);
  });

  it('change a setting of the side bar, checked first', async () => {
    opened();
    const set = (field: unknown, value: unknown): Promise<AiSetResult> => call(SETTINGS_INVOKE.setAi, field, value);
    expect(await set('address', ' http://127.0.0.1:8002 ')).toMatchObject({ ok: true, state: { address: HERE, where: 'On this Mac' } });
    expect(await set('model', 'qwen3')).toMatchObject({ ok: true, state: { model: 'qwen3' } });
    expect(await set('omlx', true)).toMatchObject({ ok: true, state: { omlx: true } });
    expect(await set('backend', 'claude-code')).toMatchObject({ ok: true, state: { backend: 'claude-code' } });
    expect(await set('claudeModel', 'sonnet')).toMatchObject({ ok: true });
    expect(await set('claudeEffort', 'max')).toMatchObject({ ok: true, state: { claudeEffort: 'max' } });
    expect(await set('claudePath', '/opt/homebrew/bin/claude')).toMatchObject({ ok: true });
    expect(settings.get().ai).toEqual({ backend: 'claude-code', omlx: true, address: HERE, model: 'qwen3', claudeModel: 'sonnet', claudeEffort: 'max', claudePath: '/opt/homebrew/bin/claude', favorites: [], tools: 'own' });
    expect(JSON.parse(await inFile()).ai).toEqual(settings.get().ai);
    const before = await inFile();
    expect(await set('address', 'http://example.com')).toEqual({ ok: false, message: 'Use https:// for example.com: plain http:// is only for this Mac, private networks and Tailscale.' });
    for (const [field, value] of [['omlx', 'yes'], ['backend', 'other'], ['model', 7], ['claudeModel', '--help'], ['claudeEffort', 'ultra'], ['claudePath', 'claude'], ['address', 'x'.repeat(5000)], ['model', null], ['address', undefined]]) {
      expect((await set(field, value)).ok, `${String(field)} = ${String(value).slice(0, 20)}`).toBe(false);
    }
    for (const field of ['ai.address', 'keys', 'ui.theme', '__proto__', 7, null]) expect(await set(field, 'x'), String(field)).toEqual({ ok: false, message: 'This setting is not changed here.' });
    expect(await inFile()).toBe(before);
    // the form's own call changes none of them
    expect((await call(SETTINGS_INVOKE.set, 'ai.address', 'https://elsewhere.example/v1')).ok).toBe(false);
    expect(settings.get().ai.address).toBe(HERE);
  });

  it('save a key for the server the settings name, and no other, and never give it back', async () => {
    opened();
    const save = (address: unknown, key: unknown): Promise<AiSetResult> => call(SETTINGS_INVOKE.setAiKey, address, key);
    expect((await save('', KEY)).ok).toBe(false); // no server yet
    await settings.update((s) => (s.ai.address = HERE));
    for (const other of ['https://api.example.com/v1', `${HERE}/`, '', 7, null]) expect(await save(other, KEY), String(other)).toEqual({ ok: false, message: 'That is not the server in the settings.' });
    for (const bad of [7, null, undefined, 'a\nb', 'a\u0000b', 'clé', 'x'.repeat(AI_KEY_MAX + 1)]) {
      expect(await save(HERE, bad), String(bad).slice(0, 20)).toEqual({ ok: false, message: 'A key can have at most 4096 characters, all of them plain printable ones.' });
    }
    expect(ai.setKey).not.toHaveBeenCalled();
    const saved = await save(HERE, `  ${KEY}  `);
    expect(saved).toMatchObject({ ok: true, state: { keySaved: true } });
    expect(ai.setKey.mock.calls).toEqual([[HERE, KEY]]);
    expect(await save(HERE, '')).toMatchObject({ ok: true, state: { keySaved: false } });
    expect(ai.setKey.mock.calls.at(-1)).toEqual([HERE, '']);
    expect((await save(HERE, 'x'.repeat(AI_KEY_MAX))).ok).toBe(true);
    ai.setKey.mockImplementationOnce(() => {
      throw new Error('TeXforge cannot save the key, because this system offers no way to encrypt it.');
    });
    expect(await save(HERE, KEY)).toEqual({ ok: false, message: 'TeXforge cannot save the key, because this system offers no way to encrypt it.' });
    expect(JSON.stringify([saved, sent(), await part()])).not.toContain(KEY);
    expect(await inFile()).not.toContain(KEY);
  });

  it('check with the side bar, and say when it cannot', async () => {
    opened();
    const check = (backend: unknown): Promise<AiState> => call<AiState>(SETTINGS_INVOKE.checkAi, backend);
    expect(await check('openai')).toEqual({ backend: 'openai', ready: true, models: [{ id: 'qwen3', label: 'qwen3' }], where: 'On this Mac' });
    expect(ai.state.mock.calls).toEqual([['openai']]);
    for (const bad of ['codex', '', 7, null]) expect(await check(bad), String(bad)).toEqual({ backend: 'openai', ready: false, message: 'TeXforge cannot check that.' });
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
    await call(SETTINGS_INVOKE.checkAi, 'openai'); // the server's check takes nothing from it
    expect(await copy('rm -rf ~')).toBe(true);
    expect(electron.copied).toEqual(['claude auth login']);
    await call(SETTINGS_INVOKE.checkAi, 'claude-code'); // signed in now
    expect(await copy()).toBe(false);
    expect(electron.copied).toEqual(['claude auth login']);
  });

  it('tell the page when the settings change, with oMLX’s address read again', async () => {
    opened();
    await settings.update((s) => (s.ai.model = 'gemma')); // as the side bar's model menu does
    expect(sent().at(-1)).toMatchObject({ model: 'gemma', omlxAddress: null });
    // as main's readOmlx gives it: its key goes no further
    ai.omlx.mockReturnValue({ address: OMLX, key: KEY } as never);
    await settings.update((s) => (s.ai.omlx = true));
    expect(sent().at(-1)).toMatchObject({ omlx: true, omlxAddress: OMLX });
    expect(JSON.stringify([sent(), await part()])).not.toContain(KEY);
  });

  it('keep the settings, but no key, and check nothing, without the side bar’s part', async () => {
    opened(null);
    expect((await call(SETTINGS_INVOKE.setAi, 'address', HERE)).ok).toBe(true);
    expect(await part()).toMatchObject({ address: HERE, omlxAddress: null, keySaved: false });
    expect(await call(SETTINGS_INVOKE.setAiKey, HERE, KEY)).toEqual({ ok: false, message: 'TeXforge cannot keep a key here.' });
    expect(await call(SETTINGS_INVOKE.checkAi, 'openai')).toEqual({ backend: 'openai', ready: false, message: 'TeXforge cannot check that here.' });
  });

  // the versions of Claude Code's models in the part's list, without a press of Check (service.ts
  // starts the program only if it is the one that answers)
  it('have Claude Code’s models looked for while the part is shown, and at no other time', async () => {
    opened();
    const section = (id: string): void => electron.listeners.get(SETTINGS_SEND.section)!(page(), id);
    await settings.update((s) => (s.ai.backend = 'claude-code')); // the window not yet at any section
    section('editor');
    await settings.update((s) => (s.ai.claudeModel = 'opus'));
    expect(ai.look).not.toHaveBeenCalled();
    section(AI_SECTION);
    expect(ai.look).toHaveBeenCalledTimes(1);
    await settings.update((s) => (s.ai.claudePath = '/usr/local/bin/claude'));
    expect(ai.look).toHaveBeenCalledTimes(2);
    section('editor');
    await settings.update((s) => (s.ai.claudeModel = 'sonnet'));
    expect(ai.look).toHaveBeenCalledTimes(2);
    section(AI_SECTION);
    expect(ai.look).toHaveBeenCalledTimes(3);
    // closed, the section is remembered for the next time, and nothing is looked for
    (win as unknown as { isDestroyed(): boolean }).isDestroyed = () => true;
    await settings.update((s) => (s.ai.claudeModel = ''));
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
    void api.setAi('omlx', true);
    void api.setAi('address', 'x'.repeat(5000));
    void api.setAiKey(HERE, KEY);
    void api.setAiKey(HERE, 'x'.repeat(AI_KEY_MAX + 9));
    void api.setAiKey(HERE, 7 as never);
    void api.checkAi('claude-code');
    void api.copyAiCommand();
    expect(electron.invoked).toEqual([
      [SETTINGS_INVOKE.ai],
      [SETTINGS_INVOKE.setAi, 'omlx', true],
      [SETTINGS_INVOKE.setAi, 'address', 'x'.repeat(2001)],
      [SETTINGS_INVOKE.setAiKey, HERE, KEY],
      [SETTINGS_INVOKE.setAiKey, HERE, 'x'.repeat(AI_KEY_MAX + 1)],
      // not '', which would remove the key
      [SETTINGS_INVOKE.setAiKey, HERE, null],
      [SETTINGS_INVOKE.checkAi, 'claude-code'],
      [SETTINGS_INVOKE.copyAiCommand],
    ]);
    const told: AiPartState[] = [];
    api.onAi((s) => told.push(s));
    electron.events.get(SETTINGS_EVENT.ai)!({}, { backend: 'openai' });
    expect(told).toEqual([{ backend: 'openai' }]);
  });
});
