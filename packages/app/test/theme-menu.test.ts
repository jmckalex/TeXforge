// View → Appearance with VS Code colour themes (main/menu.ts): Follow the System, Light and Dark,
// a radio item for each installed theme, and Install VS Code Theme…; the menu follows the store.

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { MenuItemConstructorOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ColorTheme } from '../src/shared/color-theme.ts';

const applicationMenus: Array<{ template: MenuItemConstructorOptions[] }> = [];

vi.mock('electron', () => ({
  app: { name: 'TeXforge', isPackaged: false, getPath: () => '/home/u', getVersion: () => '0.0.0' },
  BrowserWindow: class {
    static getFocusedWindow(): null {
      return null;
    }
  },
  Menu: {
    buildFromTemplate: (template: MenuItemConstructorOptions[]) => ({ template }),
    setApplicationMenu: (menu: { template: MenuItemConstructorOptions[] }) => applicationMenus.push(menu),
  },
  ipcMain: { handle: () => undefined, on: () => undefined },
  dialog: {},
  nativeTheme: {},
  shell: {},
}));

const { buildMenu, installMenu } = await import('../src/main/menu.ts');
const { UserSettingsStore } = await import('../src/main/settings.ts');

type Context = Parameters<typeof buildMenu>[0];
type Settings = Awaited<ReturnType<typeof UserSettingsStore.load>>;

const SOFT = { id: 'dracula-theme.theme-dracula/dracula-theme-soft', name: 'Dracula Theme Soft', kind: 'dark' as const, source: 'dracula-theme.theme-dracula' };
const DRACULA = { id: 'dracula-theme.theme-dracula/dracula-theme', name: 'Dracula Theme', kind: 'dark' as const, source: 'dracula-theme.theme-dracula' };

function themeStore(installed: Array<typeof DRACULA>) {
  const listeners = new Set<() => void>();
  /** Themes whose file cannot be read. */
  const unreadable = new Set<string>();
  return {
    unreadable,
    list: () => installed,
    get: (id: string) => (unreadable.has(id) || !installed.some((t) => t.id === id) ? null : ({} as ColorTheme)),
    onChange: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    changed: () => listeners.forEach((fn) => fn()),
  };
}

let dir: string;
let settings: Settings;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tf-theme-menu-'));
  settings = await UserSettingsStore.load(dir);
  applicationMenus.length = 0;
});
afterEach(async () => {
  await settings.update(() => undefined); // every write has landed
  await rm(dir, { recursive: true, force: true });
});

function context(more: Partial<Context> = {}): Context {
  const windows = { all: () => [], focused: () => null, onChanged: () => undefined, send: () => undefined };
  return { windows, core: { pid: undefined }, dev: false, requestTrust: async () => false, settings, ...more } as unknown as Context;
}

/** View → Appearance's items, as built. */
function appearance(menu: { template: MenuItemConstructorOptions[] }): MenuItemConstructorOptions[] {
  const view = menu.template.find((m) => m.label === 'View')!.submenu as MenuItemConstructorOptions[];
  return view.find((m) => m.id === 'appearance')!.submenu as MenuItemConstructorOptions[];
}
const built = (ctx: Context): MenuItemConstructorOptions[] => appearance(buildMenu(ctx) as unknown as { template: MenuItemConstructorOptions[] });
const labels = (items: MenuItemConstructorOptions[]): string[] => items.map((i) => (i.type === 'separator' ? '—' : i.label!));
const checked = (items: MenuItemConstructorOptions[]): string[] => items.filter((i) => i.checked).map((i) => i.label!);
const choose = (items: MenuItemConstructorOptions[], label: string): void => {
  const item = items.find((i) => i.label === label)!;
  item.click!(undefined as never, undefined, undefined as never);
};

describe('View → Appearance', () => {
  it('has the three appearances, then Install VS Code Theme…, without themes', async () => {
    expect(labels(built(context()))).toEqual(['Follow the System', 'Light', 'Dark', '—', 'Install VS Code Theme…']);
    expect(labels(built(context({ themes: null })))).toEqual(['Follow the System', 'Light', 'Dark', '—', 'Install VS Code Theme…']);
    expect(checked(built(context()))).toEqual(['Follow the System']);
  });

  it('lists the installed themes after Dark, one radio group with the three, the one in use checked', async () => {
    const themes = themeStore([DRACULA, SOFT]);
    let items = built(context({ themes }));
    expect(labels(items)).toEqual(['Follow the System', 'Light', 'Dark', 'Dracula Theme', 'Dracula Theme Soft', '—', 'Install VS Code Theme…']);
    // no separator between them: a separator would make two radio groups, each with an item checked
    expect(items.slice(0, 5).map((i) => i.type)).toEqual(['radio', 'radio', 'radio', 'radio', 'radio']);
    expect(checked(items)).toEqual(['Follow the System']);

    await settings.update((x) => (x.ui.colorTheme = SOFT.id));
    items = built(context({ themes }));
    expect(checked(items)).toEqual(['Dracula Theme Soft']);

    // an ID that is not installed: ui.theme is in force
    await settings.update((x) => {
      x.ui.colorTheme = 'file/gone';
      x.ui.theme = 'dark';
    });
    expect(checked(built(context({ themes })))).toEqual(['Dark']);
  });

  it('uses a theme chosen, keeping ui.theme; choosing one of the three clears the theme', async () => {
    const themes = themeStore([DRACULA]);
    await settings.update((x) => (x.ui.theme = 'light'));
    choose(built(context({ themes })), 'Dracula Theme');
    expect(settings.get().ui).toMatchObject({ colorTheme: DRACULA.id, theme: 'light' });
    choose(built(context({ themes })), 'Dark');
    expect(settings.get().ui).toMatchObject({ colorTheme: '', theme: 'dark' });
    await settings.update((x) => (x.ui.colorTheme = DRACULA.id));
    choose(built(context({ themes })), 'Follow the System');
    expect(settings.get().ui).toMatchObject({ colorTheme: '', theme: 'system' });
  });

  it('keeps the choice when a theme cannot be read, says so, and draws the menu again', async () => {
    const themes = themeStore([DRACULA, SOFT]);
    themes.unreadable.add(SOFT.id);
    const showError = vi.fn(async () => undefined);
    const windows = { all: () => [], focused: () => null, onChanged: () => undefined, send: () => undefined, showError };
    await settings.update((x) => (x.ui.colorTheme = DRACULA.id));
    choose(built(context({ themes, windows: windows as unknown as Context['windows'] })), 'Dracula Theme Soft');
    await vi.waitFor(() => expect(applicationMenus).toHaveLength(1));
    // the click marked the item chosen: the menu drawn again marks the theme still in use
    expect(checked(appearance(applicationMenus[0]!))).toEqual(['Dracula Theme']);
    expect(showError).toHaveBeenCalledWith(null, 'TeXforge could not read this theme. Install it again.', 'Dracula Theme Soft');
    expect(settings.get().ui.colorTheme).toBe(DRACULA.id);
  });

  it('opens the Settings window at its Themes part to install one', () => {
    const openSettings = vi.fn();
    choose(built(context({ openSettings })), 'Install VS Code Theme…');
    expect(openSettings).toHaveBeenCalledWith('themes');
  });

  it('is built again when the theme store changes', async () => {
    const installed = [DRACULA];
    const themes = themeStore(installed);
    installMenu(context({ themes }));
    expect(labels(appearance(applicationMenus.at(-1)!))).toContain('Dracula Theme');
    installed.push(SOFT);
    themes.changed();
    await vi.waitFor(() => expect(labels(appearance(applicationMenus.at(-1)!))).toContain('Dracula Theme Soft'));
  });
});
