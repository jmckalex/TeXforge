// The Themes part of the Settings window (main/settings-window.ts, preload/settings-preload.ts):
// its calls are answered only for the window's own page, every argument checked in main; a search
// goes to the Marketplace, an install uses the first theme installed, a removal of the theme in use
// goes back to TeXforge's own colours; the page is told of changes. Also opening the window at the
// part (View → Appearance → Install VS Code Theme…).

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  listeners: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
  api: null as unknown,
  invoked: [] as unknown[][],
  events: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: class {
    readonly sent: unknown[][] = [];
    readonly webContents = { send: (...args: unknown[]) => this.sent.push(args) };
    shown = 0;
    show = (): void => void this.shown++;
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
const { SETTINGS_EVENT, SETTINGS_INVOKE, SETTINGS_PAGE, THEMES_SECTION } = await import('../src/shared/settings-window-api.ts');
type Settings = Awaited<ReturnType<typeof UserSettingsStore.load>>;
type Themes = NonNullable<ConstructorParameters<typeof SettingsWindow>[0]['themes']>;
type ThemesState = import('../src/shared/settings-window-api.ts').ThemesState;
type SettingsWindowState = import('../src/shared/settings-window-api.ts').SettingsWindowState;
type ThemeRow = import('../src/shared/settings-window-api.ts').ThemeRow;

const DRACULA: ThemeRow = { id: 'dracula-theme.theme-dracula/dracula-theme', name: 'Dracula Theme', kind: 'dark', source: 'dracula-theme.theme-dracula 2.25.1' };
const SOFT: ThemeRow = { id: 'dracula-theme.theme-dracula/dracula-theme-soft', name: 'Dracula Theme Soft', kind: 'dark', source: 'dracula-theme.theme-dracula 2.25.1' };
const FOUND = { extensionId: 'dracula-theme.theme-dracula', name: 'Dracula Theme Official', publisher: 'Dracula Theme', description: 'A dark theme', installs: 9_000_000, version: '2.25.1' };

/** The theme store and the Marketplace, as far as the window uses them. */
function themeParts() {
  const installed: ThemeRow[] = [];
  const listeners = new Set<() => void>();
  const tell = (): void => listeners.forEach((fn) => fn());
  const calls: string[] = [];
  const add = (rows: ThemeRow[]): ThemeRow[] => {
    installed.push(...rows.filter((r) => !installed.some((t) => t.id === r.id)));
    tell();
    return rows;
  };
  const store = {
    installed,
    list: () => [...installed].sort((a, b) => a.name.localeCompare(b.name)),
    installExtension: vi.fn(async (id: string) => (calls.push(`extension ${id}`), add([DRACULA, SOFT]))),
    installFile: vi.fn(async (file: string) => (calls.push(`file ${file}`), add([{ id: 'file/night', name: 'Night', kind: 'dark', source: path.basename(file) }]))),
    remove: vi.fn(async (id: string) => {
      calls.push(`remove ${id}`);
      installed.splice(installed.findIndex((t) => t.id === id), 1);
      tell();
    }),
    onChange: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn)),
    get: vi.fn((id: string): { id: string } | null => (installed.some((t) => t.id === id) ? { id } : null)),
  };
  const marketplace = { search: vi.fn(async (_query: string) => [FOUND]) };
  return { store, marketplace, calls, add };
}

let dir: string;
let settings: Settings;
let parts: ReturnType<typeof themeParts>;
type Win = ReturnType<InstanceType<typeof SettingsWindow>['open']>;
let win: Win;
let settingsWindow: InstanceType<typeof SettingsWindow>;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tf-theme-window-'));
  settings = await UserSettingsStore.load(dir);
  parts = themeParts();
  electron.handlers.clear();
  electron.listeners.clear();
  electron.invoked.length = 0;
});
afterEach(async () => {
  delete (globalThis as { texforgePathSeam?: unknown }).texforgePathSeam;
  await settings.update(() => undefined); // every write has landed
  await rm(dir, { recursive: true, force: true });
});

function make(themes: Themes | undefined = parts as unknown as Themes): InstanceType<typeof SettingsWindow> {
  settingsWindow = new SettingsWindow({
    settings,
    preload: 'settings-preload.cjs',
    headless: true,
    devTools: false,
    help: { open: () => undefined } as never,
    ...(themes ? { themes } : {}),
  });
  return settingsWindow;
}
/** The window open, and a call from its page. */
function opened(themes?: Themes): void {
  win = make(themes).open();
}
const page = () => ({ sender: win.webContents, senderFrame: { url: `texforge://app/${SETTINGS_PAGE}` } });
const call = async <T = { ok: boolean; message?: string }>(channel: string, ...args: unknown[]): Promise<T> => (await electron.handlers.get(channel)!(page(), ...args)) as T;
const sent = (event: string): unknown[] => (win as unknown as { sent: unknown[][] }).sent.filter((a) => a[0] === event).map((a) => a[1]);
const inUse = (): string => settings.get().ui.colorTheme;

const THEME_CALLS = [SETTINGS_INVOKE.themes, SETTINGS_INVOKE.searchThemes, SETTINGS_INVOKE.installTheme, SETTINGS_INVOKE.installThemeFile, SETTINGS_INVOKE.useTheme, SETTINGS_INVOKE.removeTheme];

describe('the Themes part’s calls', () => {
  it('are answered only for the window’s own page', async () => {
    opened();
    parts.add([DRACULA]);
    const others = [
      { sender: {}, senderFrame: { url: `texforge://app/${SETTINGS_PAGE}` } },
      { sender: win.webContents, senderFrame: { url: 'texforge://app/index.html' } },
      { sender: win.webContents, senderFrame: null },
    ];
    for (const channel of THEME_CALLS) {
      for (const event of others) expect(() => electron.handlers.get(channel)!(event, DRACULA.id), channel).toThrow(/refused/);
    }
    expect(parts.calls).toEqual([]);
    expect(parts.marketplace.search).not.toHaveBeenCalled();
    expect(inUse()).toBe('');
  });

  it('list the installed themes and the one in use', async () => {
    opened();
    expect(await call(SETTINGS_INVOKE.themes)).toEqual({ installed: [], inUse: '' });
    parts.add([SOFT, DRACULA]);
    await settings.update((s) => (s.ui.colorTheme = SOFT.id));
    expect(await call(SETTINGS_INVOKE.themes)).toEqual({ installed: [DRACULA, SOFT], inUse: SOFT.id });
    // an ID that is not installed: TeXforge's own colours are in use
    await settings.update((s) => (s.ui.colorTheme = 'file/gone'));
    expect((await call<ThemesState>(SETTINGS_INVOKE.themes)).inUse).toBe('');
  });

  it('say why, when the themes could not be loaded', async () => {
    opened({ store: null, marketplace: parts.marketplace } as unknown as Themes);
    const state = await call<ThemesState>(SETTINGS_INVOKE.themes);
    expect(state).toEqual({ installed: [], inUse: '', unavailable: 'TeXforge could not load its themes, so it cannot install or use one. Quit TeXforge and open it again.' });
    for (const [channel, arg] of [[SETTINGS_INVOKE.installTheme, 'a.b'], [SETTINGS_INVOKE.installThemeFile, undefined], [SETTINGS_INVOKE.useTheme, DRACULA.id], [SETTINGS_INVOKE.removeTheme, DRACULA.id]] as const) {
      expect((await call(channel, arg)).ok, channel).toBe(false);
    }
  });

  it('search the Marketplace with the words typed, checked first', async () => {
    opened();
    expect(await call(SETTINGS_INVOKE.searchThemes, '  dracula ')).toEqual({ ok: true, found: [{ extensionId: FOUND.extensionId, name: FOUND.name, publisher: FOUND.publisher, installs: FOUND.installs }] });
    expect(parts.marketplace.search.mock.calls).toEqual([['dracula']]);
    for (const bad of [7, null, undefined, { q: 'x' }, 'x'.repeat(201)]) expect((await call(SETTINGS_INVOKE.searchThemes, bad)).ok, String(bad)).toBe(false);
    // an empty search sends nothing
    expect(await call(SETTINGS_INVOKE.searchThemes, '   ')).toEqual({ ok: true, found: [] });
    expect(parts.marketplace.search).toHaveBeenCalledTimes(1);
    parts.marketplace.search.mockRejectedValueOnce(new Error('TeXforge could not reach the VS Code Marketplace.'));
    expect(await call(SETTINGS_INVOKE.searchThemes, 'nord')).toEqual({ ok: false, message: 'TeXforge could not reach the VS Code Marketplace.' });
  });

  it('install an extension, and use its first theme', async () => {
    opened();
    for (const bad of [7, null, '', 'dracula', 'a.b.c', '../a.b', 'a.b/c', `a.${'b'.repeat(200)}`]) {
      expect(await call(SETTINGS_INVOKE.installTheme, bad), String(bad)).toEqual({ ok: false, message: 'That is not the ID of an extension.' });
    }
    expect(parts.store.installExtension).not.toHaveBeenCalled();
    expect(await call(SETTINGS_INVOKE.installTheme, FOUND.extensionId)).toEqual({ ok: true, message: 'Installed 2 themes; “Dracula Theme” is in use.' });
    expect(inUse()).toBe(DRACULA.id);
    parts.store.installExtension.mockResolvedValueOnce([SOFT]);
    expect(await call(SETTINGS_INVOKE.installTheme, FOUND.extensionId)).toEqual({ ok: true, message: 'Installed “Dracula Theme Soft”.' });
    expect(inUse()).toBe(SOFT.id);
    parts.store.installExtension.mockRejectedValueOnce(new Error('The package has no colour themes.'));
    expect(await call(SETTINGS_INVOKE.installTheme, 'a.b')).toEqual({ ok: false, message: 'The package has no colour themes.' });
    expect(inUse()).toBe(SOFT.id);
  });

  it('install from a file chosen in main’s dialog, and nothing when it is cancelled', async () => {
    opened();
    const asked: Array<{ filters?: Array<{ extensions: string[] }>; properties?: string[] }> = [];
    let answer: string | null = null;
    (globalThis as { texforgePathSeam?: unknown }).texforgePathSeam = (_purpose: string, options: (typeof asked)[number]) => (asked.push(options), answer);
    // a path handed by the page is not one: main asks
    expect(await call(SETTINGS_INVOKE.installThemeFile, '/etc/passwd')).toEqual({ ok: true });
    expect(asked[0]!.filters![0]!.extensions).toEqual(['vsix', 'json', 'jsonc']);
    expect(asked[0]!.properties).toEqual(['openFile']);
    expect(parts.store.installFile).not.toHaveBeenCalled();
    expect(sent(SETTINGS_EVENT.themeFile)).toEqual([]);
    answer = '/tmp/themes/night-color-theme.json';
    // the page is told that a file was chosen before the install begins
    let toldFirst = 0;
    const install = parts.store.installFile.getMockImplementation()!;
    parts.store.installFile.mockImplementationOnce((file) => ((toldFirst = sent(SETTINGS_EVENT.themeFile).length), install(file)));
    expect(await call(SETTINGS_INVOKE.installThemeFile)).toEqual({ ok: true, message: 'Installed “Night”.' });
    expect(toldFirst).toBe(1);
    expect(parts.store.installFile.mock.calls).toEqual([[answer]]);
    expect(inUse()).toBe('file/night');
  });

  it('use an installed theme, or TeXforge’s own colours', async () => {
    opened();
    parts.add([DRACULA, SOFT]);
    await settings.update((s) => (s.ui.theme = 'light'));
    expect(await call(SETTINGS_INVOKE.useTheme, SOFT.id)).toEqual({ ok: true });
    expect(inUse()).toBe(SOFT.id);
    for (const bad of ['file/gone', 7, null, 'x'.repeat(201)]) expect((await call(SETTINGS_INVOKE.useTheme, bad)).ok, String(bad)).toBe(false);
    expect(inUse()).toBe(SOFT.id);
    expect(await call(SETTINGS_INVOKE.useTheme, '')).toEqual({ ok: true });
    expect(settings.get().ui).toMatchObject({ colorTheme: '', theme: 'light' });
  });

  it('keep the choice when a theme cannot be read, and say so', async () => {
    opened();
    parts.add([DRACULA, SOFT]);
    await settings.update((s) => (s.ui.colorTheme = DRACULA.id));
    parts.store.get.mockReturnValueOnce(null);
    expect(await call(SETTINGS_INVOKE.useTheme, SOFT.id)).toEqual({ ok: false, message: 'TeXforge could not read this theme. Install it again.' });
    expect(inUse()).toBe(DRACULA.id);
    // TeXforge’s own colours are nothing to read
    expect(await call(SETTINGS_INVOKE.useTheme, '')).toEqual({ ok: true });
  });

  it('remove a theme; the one in use goes back to TeXforge’s own colours', async () => {
    opened();
    parts.add([DRACULA, SOFT]);
    await settings.update((s) => (s.ui.colorTheme = SOFT.id));
    expect((await call(SETTINGS_INVOKE.removeTheme, 'file/gone')).ok).toBe(false);
    expect((await call(SETTINGS_INVOKE.removeTheme, '')).ok).toBe(false);
    expect(await call(SETTINGS_INVOKE.removeTheme, DRACULA.id)).toEqual({ ok: true, message: 'Removed “Dracula Theme”.' });
    expect(inUse()).toBe(SOFT.id);
    expect(await call(SETTINGS_INVOKE.removeTheme, SOFT.id)).toEqual({ ok: true, message: 'Removed “Dracula Theme Soft”.' });
    expect(inUse()).toBe('');
    expect(parts.calls).toEqual([`remove ${DRACULA.id}`, `remove ${SOFT.id}`]);
    parts.add([DRACULA]);
    parts.store.remove.mockRejectedValueOnce(new Error('TeXforge could not remove the theme Dracula Theme (EACCES).'));
    await settings.update((s) => (s.ui.colorTheme = DRACULA.id));
    expect(await call(SETTINGS_INVOKE.removeTheme, DRACULA.id)).toEqual({ ok: false, message: 'TeXforge could not remove the theme Dracula Theme (EACCES).' });
    expect(inUse()).toBe(DRACULA.id);
  });

  it('are followed by the themes again when the store or the settings change', async () => {
    opened();
    parts.add([DRACULA]);
    expect(sent(SETTINGS_EVENT.themes).at(-1)).toEqual({ installed: [DRACULA], inUse: '' });
    await settings.update((s) => (s.ui.colorTheme = DRACULA.id)); // as View → Appearance does
    expect(sent(SETTINGS_EVENT.themes).at(-1)).toEqual({ installed: [DRACULA], inUse: DRACULA.id });
    // Appearance says that the theme decides light or dark
    await vi.waitFor(() => expect(JSON.stringify(sent(SETTINGS_EVENT.model).at(-1))).toContain('The colour theme “Dracula Theme” is in use'));
    const state = await call<SettingsWindowState>(SETTINGS_INVOKE.state);
    expect(state.model.sections.flatMap((s) => s.fields).find((f) => f.id === 'ui.theme')?.notice).toContain('Dracula Theme');
  });
});

describe('the window opened at its Themes part', () => {
  it('tells a new page to show it, once', async () => {
    const w = make();
    win = w.open(THEMES_SECTION);
    expect(await call(SETTINGS_INVOKE.state)).toMatchObject({ section: THEMES_SECTION, asked: THEMES_SECTION });
    const again = await call<SettingsWindowState>(SETTINGS_INVOKE.state);
    expect(again.asked).toBeUndefined();
    expect(sent(SETTINGS_EVENT.show)).toEqual([]);
  });

  it('tells the page of a window open already', async () => {
    opened();
    expect((await call<SettingsWindowState>(SETTINGS_INVOKE.state)).asked).toBeUndefined();
    expect(settingsWindow.open(THEMES_SECTION)).toBe(win);
    expect(sent(SETTINGS_EVENT.show)).toEqual([THEMES_SECTION]);
    settingsWindow.open();
    expect(sent(SETTINGS_EVENT.show)).toEqual([THEMES_SECTION]);
  });
});

describe('the preload', () => {
  it('hands the page’s words to the window’s own channels, and nothing longer than main reads', async () => {
    await import('../src/preload/settings-preload.ts');
    const api = electron.api as import('../src/shared/settings-window-api.ts').SettingsWindowApi;
    electron.invoked.length = 0;
    void api.themes();
    void api.searchThemes('dracula');
    void api.installTheme('x'.repeat(500));
    void api.installThemeFile();
    void api.useTheme(7 as never);
    void api.removeTheme(DRACULA.id);
    expect(electron.invoked).toEqual([
      [SETTINGS_INVOKE.themes],
      [SETTINGS_INVOKE.searchThemes, 'dracula'],
      [SETTINGS_INVOKE.installTheme, 'x'.repeat(201)],
      [SETTINGS_INVOKE.installThemeFile],
      // not '', which would mean TeXforge's own colours
      [SETTINGS_INVOKE.useTheme, null],
      [SETTINGS_INVOKE.removeTheme, DRACULA.id],
    ]);
    const shown: string[] = [];
    const told: ThemesState[] = [];
    api.onShow((s) => shown.push(s));
    api.onThemes((s) => told.push(s));
    let chosen = 0;
    api.onThemeFileChosen(() => chosen++);
    electron.events.get(SETTINGS_EVENT.show)!({}, THEMES_SECTION);
    electron.events.get(SETTINGS_EVENT.themes)!({}, { installed: [], inUse: '' });
    electron.events.get(SETTINGS_EVENT.themeFile)!({});
    expect(shown).toEqual([THEMES_SECTION]);
    expect(told).toEqual([{ installed: [], inUse: '' }]);
    expect(chosen).toBe(1);
  });
});
