// Light or dark with a VS Code colour theme (main/windows.ts): nativeTheme.themeSource and the
// `ui.theme` the windows are told (they put it in data-theme) are the theme's kind while one is in
// use, and ui.theme otherwise; at the start, at a change of the settings and of the theme store.

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({ nativeTheme: { themeSource: 'system', shouldUseDarkColors: false }, windows: 0 }));

vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: class {
    readonly id = ++electron.windows;
    readonly sent: unknown[][] = [];
    readonly webContents = { on: () => undefined, send: (...args: unknown[]) => this.sent.push(args) };
    on = (): void => undefined;
    once = (): void => undefined;
    loadURL = async (): Promise<void> => undefined;
    isDestroyed = (): boolean => false;
  },
  dialog: {},
  nativeTheme: electron.nativeTheme,
  shell: {},
}));

const { WindowManager } = await import('../src/main/windows.ts');
const { setColorThemeKinds, UserSettingsStore } = await import('../src/main/settings.ts');
type Settings = Awaited<ReturnType<typeof UserSettingsStore.load>>;
type Options = ConstructorParameters<typeof WindowManager>[0];

/** The installed themes: their kinds, by ID; `changed` as after an install or a removal. */
const kinds = new Map<string, 'light' | 'dark'>();
const listeners = new Set<() => void>();
const themes = { onChange: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn)) };
const changed = (): void => listeners.forEach((fn) => fn());

let dir: string;
let settings: Settings;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tf-theme-windows-'));
  settings = await UserSettingsStore.load(dir);
  await settings.update((s) => (s.ui.theme = 'light'));
  kinds.clear();
  listeners.clear();
  electron.nativeTheme.themeSource = 'system';
  setColorThemeKinds((id) => kinds.get(id) ?? null);
});
afterEach(async () => {
  settings.close();
  await settings.update(() => undefined);
  setColorThemeKinds(() => null);
  await rm(dir, { recursive: true, force: true });
});

function manager(): InstanceType<typeof WindowManager> {
  const core = { state: { state: 'up' }, disconnect: () => undefined };
  return new WindowManager({ preload: 'preload.cjs', headless: true, settings, core: core as unknown as Options['core'], devTools: false, themes });
}

/** The `ui.theme` of the last settings a window was sent. */
function told(record: { win: unknown }): unknown {
  const sent = (record.win as { sent: unknown[][] }).sent.filter((a) => a[1] === 'settings');
  return (sent.at(-1)?.[2] as { ui: { theme: string } } | undefined)?.ui.theme;
}

describe('light or dark', () => {
  it('is ui.theme without a colour theme, and with one that is not installed', async () => {
    const wm = manager();
    expect(electron.nativeTheme.themeSource).toBe('light');
    const record = wm.create();
    await settings.update((s) => (s.ui.theme = 'dark'));
    expect(electron.nativeTheme.themeSource).toBe('dark');
    expect(told(record)).toBe('dark');
    await settings.update((s) => (s.ui.colorTheme = 'file/gone'));
    expect(electron.nativeTheme.themeSource).toBe('dark');
    expect(told(record)).toBe('dark');
  });

  it('is the colour theme’s kind while one is in use: at the start and at each change', async () => {
    kinds.set('file/night', 'dark');
    kinds.set('file/day', 'light');
    await settings.update((s) => (s.ui.colorTheme = 'file/night'));
    const wm = manager();
    expect(electron.nativeTheme.themeSource).toBe('dark');
    const record = wm.create();
    await settings.update((s) => (s.ui.split = 0.4));
    expect(told(record)).toBe('dark');
    await settings.update((s) => (s.ui.colorTheme = 'file/day'));
    expect(electron.nativeTheme.themeSource).toBe('light');
    expect(told(record)).toBe('light');
    await settings.update((s) => (s.ui.theme = 'dark'));
    expect(electron.nativeTheme.themeSource).toBe('light');
    await settings.update((s) => (s.ui.colorTheme = ''));
    expect(electron.nativeTheme.themeSource).toBe('dark');
    expect(told(record)).toBe('dark');
  });

  it('follows the theme store: the theme in use removed, or installed', async () => {
    await settings.update((s) => (s.ui.colorTheme = 'file/night'));
    const wm = manager();
    const record = wm.create();
    expect(electron.nativeTheme.themeSource).toBe('light');
    kinds.set('file/night', 'dark');
    changed();
    expect(electron.nativeTheme.themeSource).toBe('dark');
    expect(told(record)).toBe('dark');
    kinds.delete('file/night');
    changed();
    expect(electron.nativeTheme.themeSource).toBe('light');
    expect(told(record)).toBe('light');
  });
});
