/**
 * The colour theme in use (settings.json `ui.colorTheme`), applied to every TeXforge window
 * (docs/11 §5). Main injects the theme's stylesheet (shared/color-theme.ts) into every page under
 * texforge://app with `webContents.insertCSS`, at each dom-ready and again when the theme changes:
 * the pages and preloads have no code for applying a theme. Every window takes the theme's
 * background as its own. Its light or dark stands for `ui.theme` (settings.ts `appearanceOf`, which
 * windows.ts hands to nativeTheme and to the pages).
 *
 * The changes come from the settings (the menu, the Settings window, settings.json edited by hand)
 * and from the theme store (a theme installed or removed).
 */

import { app, BrowserWindow, nativeTheme, type WebContents } from 'electron';

import { APP_ORIGIN } from '../../shared/api.ts';
import { colorThemeCss, type ColorTheme } from '../../shared/color-theme.ts';
import { setColorThemeKinds, type UserSettings, type UserSettingsStore } from '../settings.ts';
import type { ThemeStore } from './store.ts';

/** A window's background without a colour theme, in light and in dark. */
export interface Backgrounds {
  readonly dark: string;
  readonly light: string;
}

/** The background TeXforge's windows have without a colour theme (windows.ts and most other windows). */
const BACKGROUND: Backgrounds = { dark: '#1e1f22', light: '#f5f5f4' };
/** The windows whose own is another. */
const owns = new WeakMap<BrowserWindow, Backgrounds>();

/** A window made with a background of its own (Help, Report a Problem): it has it again when a theme goes. */
export function ownBackground(win: BrowserWindow, backgrounds: Backgrounds): void {
  owns.set(win, backgrounds);
}

/** The theme in use: the one `ui.colorTheme` names, if it is installed. */
export function themeInUse(themes: Pick<ThemeStore, 'get'> | null | undefined, s: Readonly<UserSettings>): ColorTheme | null {
  return themes && s.ui.colorTheme ? themes.get(s.ui.colorTheme) : null;
}

/** What one page has of the theme. */
interface Page {
  /** The stylesheet inserted, and its key; '' and null for none. */
  css: string;
  key: string | null;
  /** The insertions and removals, one after the other. */
  done: Promise<void>;
}

/**
 * Apply the theme in use to every window, from now on: called once, before the first window is
 * made. Without a store (it could not be loaded), TeXforge has its own colours.
 */
export function applyColorThemes({ settings, themes }: { settings: UserSettingsStore; themes: Pick<ThemeStore, 'get' | 'onChange'> | null }): void {
  if (!themes) return;
  setColorThemeKinds((id) => themes.get(id)?.kind ?? null);

  /** The stylesheet and background of the theme in use: '' and null for TeXforge's own colours. */
  let css = '';
  let background: string | null = null;
  const pages = new Map<WebContents, Page>();
  /** Windows that have a theme's background, to be given their own again when the theme goes. */
  const painted = new WeakSet<BrowserWindow>();

  const read = (): void => {
    css = '';
    background = null;
    const theme = themeInUse(themes, settings.get());
    if (!theme) return;
    try {
      css = colorThemeCss(theme);
      background = theme.background;
    } catch (err) {
      console.warn(`texforge themes: ${theme.id}: ${(err as Error).message}`);
    }
  };

  const insert = (contents: WebContents, page: Page): void => {
    page.done = page.done
      .then(async () => {
        // a page loaded again meanwhile has its own `Page`
        if (pages.get(contents) !== page || page.css === css || contents.isDestroyed()) return;
        const [old, wanted] = [page.key, css];
        // the new sheet goes in before the old comes out: no frame in TeXforge's own colours between
        page.key = wanted ? await contents.insertCSS(wanted, { cssOrigin: 'author' }) : null;
        page.css = wanted;
        if (old !== null) await contents.removeInsertedCSS(old);
      })
      .catch((err: Error) => console.warn(`texforge themes: ${err.message}`));
  };

  const paint = (win: BrowserWindow): void => {
    if (win.isDestroyed()) return;
    if (background !== null) {
      win.setBackgroundColor(background);
      painted.add(win);
    } else if (painted.delete(win)) {
      const own = owns.get(win) ?? BACKGROUND;
      win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? own.dark : own.light);
    }
  };

  app.on('web-contents-created', (_event, contents) => {
    contents.on('dom-ready', () => {
      if (!contents.getURL().startsWith(`${APP_ORIGIN}/`)) return;
      // a new document: what was inserted into the one before went with it
      const page: Page = { css: '', key: null, done: Promise.resolve() };
      pages.set(contents, page);
      insert(contents, page);
    });
    contents.once('destroyed', () => pages.delete(contents));
  });
  // in a microtask: the event comes from inside the constructor, which sets the background the
  // window was made with after it, over one set during the event
  app.on('browser-window-created', (_event, win) => queueMicrotask(() => paint(win)));

  const update = (): void => {
    const before = background;
    read();
    for (const [contents, page] of pages) insert(contents, page);
    if (background !== before) for (const win of BrowserWindow.getAllWindows()) paint(win);
  };
  // after the change's other listeners: windows.ts has set light or dark by then, which the usual
  // background follows
  const later = (): void => queueMicrotask(update);
  settings.onChange(later);
  themes.onChange(later);
  read();
}
