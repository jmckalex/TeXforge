// The colour theme applied to the windows (main/themes/apply.ts): its stylesheet in every TeXforge
// page at each dom-ready, replaced when the theme changes (from the menu, the Settings window,
// settings.json edited by hand, or the theme store); its background behind every window; its
// light or dark in place of ui.theme.

import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  hooks: new Map<string, Array<(...args: unknown[]) => void>>(),
  windows: [] as unknown[],
  dark: false,
}));

vi.mock('electron', () => ({
  app: { on: (event: string, fn: (...args: unknown[]) => void) => electron.hooks.set(event, [...(electron.hooks.get(event) ?? []), fn]) },
  BrowserWindow: { getAllWindows: () => electron.windows },
  nativeTheme: {
    get shouldUseDarkColors(): boolean {
      return electron.dark;
    },
  },
}));

// the stylesheet is color-theme.ts's to make; here, one line that names the theme
vi.mock('../src/shared/color-theme.ts', () => ({
  colorThemeCss: (theme: { name: string }) => {
    if (theme.name === 'broken') throw new Error('The theme has a colour TeXforge cannot use.');
    return `:root { --name: ${theme.name} !important; }`;
  },
}));

const { applyColorThemes, ownBackground, themeInUse } = await import('../src/main/themes/apply.ts');
const { appearanceOf, rendererView, setColorThemeKinds, UserSettingsStore } = await import('../src/main/settings.ts');
type ColorTheme = import('../src/shared/color-theme.ts').ColorTheme;
type Settings = Awaited<ReturnType<typeof UserSettingsStore.load>>;

const theme = (id: string, name: string, kind: 'light' | 'dark', background: string): ColorTheme => ({ id, name, kind, background, vars: {} });
const DRACULA = theme('dracula-theme.theme-dracula/dracula-theme', 'Dracula', 'dark', '#282a36');
const PAPER = theme('file/paper', 'Paper', 'light', '#fdf6e3');
const BROKEN = theme('file/broken', 'broken', 'dark', '#000000');

function themeStore(...installed: ColorTheme[]) {
  const listeners = new Set<() => void>();
  const byId = new Map(installed.map((t) => [t.id, t]));
  return {
    byId,
    get: (id: string) => byId.get(id) ?? null,
    onChange: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    changed: () => listeners.forEach((fn) => fn()),
  };
}

/** A webContents, as far as the theme goes: what was inserted and removed, by key. */
class Contents extends EventEmitter {
  url: string;
  readonly inserted: Array<{ css: string; origin: string | undefined; key: string }> = [];
  readonly removed: string[] = [];
  destroyed = false;
  constructor(url: string) {
    super();
    this.url = url;
  }
  getURL = (): string => this.url;
  isDestroyed = (): boolean => this.destroyed;
  insertCSS = async (css: string, options?: { cssOrigin?: string }): Promise<string> => {
    const key = `key-${this.inserted.length + 1}`;
    this.inserted.push({ css, origin: options?.cssOrigin, key });
    return key;
  };
  removeInsertedCSS = async (key: string): Promise<void> => {
    this.removed.push(key);
  };
  /** The sheets in the page now. */
  sheets(): string[] {
    return this.inserted.filter((s) => !this.removed.includes(s.key)).map((s) => s.css);
  }
}

class Win {
  readonly colours: string[] = [];
  /** The colour it has now. */
  background = '';
  isDestroyed = (): boolean => false;
  setBackgroundColor = (c: string): void => {
    this.colours.push(c);
    this.background = c;
  };
}

/** A window made, as Electron makes one: `browser-window-created` is emitted inside the constructor, which then sets the background the window was made with. */
function made(own = '#f5f5f4'): Win {
  const win = new Win();
  electron.windows.push(win);
  emit('browser-window-created', win);
  win.background = own;
  return win;
}

const emit = (event: string, ...args: unknown[]): void => electron.hooks.get(event)?.forEach((fn) => fn({}, ...args));
/** A page of TeXforge's, or of another origin, loaded. */
function page(url = 'texforge://app/index.html'): Contents {
  const contents = new Contents(url);
  emit('web-contents-created', contents);
  contents.emit('dom-ready');
  return contents;
}
const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 10));
const css = (t: ColorTheme): string => `:root { --name: ${t.name} !important; }`;

let dir: string;
let settings: Settings;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tf-theme-apply-'));
  settings = await UserSettingsStore.load(dir);
  electron.hooks.clear();
  electron.windows.length = 0;
  electron.dark = false;
});
afterEach(async () => {
  settings.close();
  await settings.update(() => undefined);
  setColorThemeKinds(() => null);
  await rm(dir, { recursive: true, force: true });
});

const use = async (id: string): Promise<void> => {
  await settings.update((s) => (s.ui.colorTheme = id));
  await settled();
};

describe('the colour theme in the windows', () => {
  it('goes into every TeXforge page at dom-ready, as an author stylesheet; not into other pages', async () => {
    await settings.update((s) => (s.ui.colorTheme = DRACULA.id));
    applyColorThemes({ settings, themes: themeStore(DRACULA) });
    const pages = [page('texforge://app/index.html'), page('texforge://app/settings.html'), page('texforge://app/help.html?v=1#colour-themes')];
    const others = [page('devtools://devtools/bundled/inspector.html'), page('https://example.org/'), page('texforge://elsewhere/x.html')];
    await settled();
    for (const p of pages) expect(p.inserted).toEqual([{ css: css(DRACULA), origin: 'author', key: 'key-1' }]);
    for (const p of others) expect(p.inserted).toEqual([]);
  });

  it('is replaced when another is chosen, and taken out when none is, in the pages open', async () => {
    applyColorThemes({ settings, themes: themeStore(DRACULA, PAPER) });
    const p = page();
    await settled();
    expect(p.sheets()).toEqual([]);
    await use(DRACULA.id);
    expect(p.sheets()).toEqual([css(DRACULA)]);
    await use(PAPER.id);
    expect(p.sheets()).toEqual([css(PAPER)]);
    expect(p.removed).toEqual(['key-1']);
    // a settings change that leaves the theme alone inserts nothing more
    await settings.update((s) => (s.editor.fontSize = 15));
    await settled();
    expect(p.inserted).toHaveLength(2);
    await use('');
    expect(p.sheets()).toEqual([]);
    await use('file/not-installed');
    expect(p.sheets()).toEqual([]);
  });

  it('is inserted again into a page loaded again, and follows the theme store', async () => {
    const themes = themeStore();
    await settings.update((s) => (s.ui.colorTheme = DRACULA.id));
    applyColorThemes({ settings, themes });
    const p = page();
    await settled();
    expect(p.inserted).toEqual([]);
    themes.byId.set(DRACULA.id, DRACULA); // installed
    themes.changed();
    await settled();
    expect(p.sheets()).toEqual([css(DRACULA)]);
    p.emit('dom-ready'); // a reload: the sheet went with the old document
    await settled();
    expect(p.inserted.map((s) => s.css)).toEqual([css(DRACULA), css(DRACULA)]);
    expect(p.removed).toEqual([]);
    themes.byId.delete(DRACULA.id); // removed
    themes.changed();
    await settled();
    expect(p.removed).toEqual(['key-2']);
  });

  it('follows settings.json edited by hand', async () => {
    await settings.update(() => undefined);
    settings.watch();
    applyColorThemes({ settings, themes: themeStore(DRACULA) });
    const p = page();
    await writeFile(settings.file, JSON.stringify({ version: 1, ui: { colorTheme: DRACULA.id } }));
    await vi.waitFor(() => expect(p.sheets()).toEqual([css(DRACULA)]), 5000);
  });

  it('is the background of every window, new ones too; without it, the usual one', async () => {
    const themes = themeStore(DRACULA, PAPER);
    applyColorThemes({ settings, themes });
    const open = made();
    expect(open.colours).toEqual([]);
    await use(DRACULA.id);
    expect(open.colours).toEqual([DRACULA.background]);
    const later = made('#1e1f22');
    await settled();
    expect(later.background).toBe(DRACULA.background);
    await use(PAPER.id);
    expect([open.background, later.background]).toEqual([PAPER.background, PAPER.background]);
    electron.dark = true; // as nativeTheme says once ui.theme is back in force
    await use('');
    expect([open.background, later.background]).toEqual(['#1e1f22', '#1e1f22']);
  });

  it('gives each window its own background back when the theme goes: Help and Report have theirs', async () => {
    applyColorThemes({ settings, themes: themeStore(DRACULA) });
    const help = made('#ffffff');
    ownBackground(help as never, { dark: '#26272b', light: '#ffffff' });
    await use(DRACULA.id);
    const report = made('#26272b'); // made while the theme, a dark one, is in use
    ownBackground(report as never, { dark: '#26272b', light: '#ffffff' });
    await settled();
    expect([help.background, report.background]).toEqual([DRACULA.background, DRACULA.background]);
    await use('');
    expect([help.background, report.background]).toEqual(['#ffffff', '#ffffff']);
    await use(DRACULA.id);
    electron.dark = true;
    await use('');
    expect([help.background, report.background]).toEqual(['#26272b', '#26272b']);
  });

  it('gives the windows its light or dark in place of ui.theme', async () => {
    await settings.update((s) => (s.ui.theme = 'light'));
    applyColorThemes({ settings, themes: themeStore(DRACULA, PAPER) });
    expect(appearanceOf(settings.get())).toBe('light');
    await use(DRACULA.id);
    expect(appearanceOf(settings.get())).toBe('dark');
    expect(rendererView(settings.get()).ui.theme).toBe('dark');
    await use(PAPER.id);
    expect(appearanceOf(settings.get())).toBe('light');
  });

  it('leaves TeXforge’s colours for a theme that cannot be made into a stylesheet', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    applyColorThemes({ settings, themes: themeStore(BROKEN) });
    const p = page();
    await use(BROKEN.id);
    expect(p.inserted).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/cannot use/));
    warn.mockRestore();
  });

  it('leaves a page loaded again to its new insertions', async () => {
    const themes = themeStore(DRACULA, PAPER);
    await settings.update((s) => (s.ui.colorTheme = DRACULA.id));
    applyColorThemes({ settings, themes });
    const p = new Contents('texforge://app/index.html');
    const insert = p.insertCSS;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    p.insertCSS = async (sheet, options) => {
      const key = await insert(sheet, options);
      if (key === 'key-1') await held; // the first insertion is still under way
      return key;
    };
    emit('web-contents-created', p);
    p.emit('dom-ready');
    await settled();
    await use(PAPER.id); // waits behind the first
    p.emit('dom-ready'); // loaded again before either is done
    release();
    await settled();
    // one sheet in the new document: what waited for the old one inserts nothing
    expect(p.inserted.map((s) => s.css)).toEqual([css(DRACULA), css(PAPER)]);
  });

  it('forgets a page that is destroyed', async () => {
    await settings.update((s) => (s.ui.colorTheme = DRACULA.id));
    applyColorThemes({ settings, themes: themeStore(DRACULA, PAPER) });
    const p = page();
    await settled();
    p.emit('destroyed');
    // it still answers as a live one: a page that was remembered would be given the next theme
    await use(PAPER.id);
    expect(p.inserted).toHaveLength(1);
    expect(p.removed).toEqual([]);
  });

  it('does nothing without a theme store', async () => {
    await settings.update((s) => (s.ui.colorTheme = DRACULA.id));
    applyColorThemes({ settings, themes: null });
    expect(electron.hooks.size).toBe(0);
    expect(appearanceOf(settings.get())).toBe('system');
    expect(themeInUse(null, settings.get())).toBeNull();
  });
});
