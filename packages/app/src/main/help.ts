/**
 * Help → TeXforge Help: one window for the whole app, showing out/renderer/help.html (made at
 * build time from src/help/content/; src/help/build.ts). Opening it again brings it to the front.
 *
 * Security (docs/11 §3): sandboxed and context-isolated, with no preload at all, so the page has
 * no channel to main and no Node; served from texforge://app under the same CSP as the other
 * pages. It navigates only within itself (fragments). A link to an http(s) address opens in the
 * system's browser without asking, since the help's text is TeXforge's own; nothing else opens.
 */

import { BrowserWindow, nativeTheme, shell } from 'electron';

import { APP_ORIGIN } from '../shared/api.ts';
import { windowIcon } from './linux-icon.ts';
import { ownBackground } from './themes/apply.ts';

export const HELP_PAGE = 'help.html';

/** Behind the page before it is drawn: help.css's background. */
const BACKGROUND = { dark: '#26272b', light: '#ffffff' } as const;

export interface HelpOptions {
  headless: boolean;
  devTools: boolean;
  /** Shown in the help's About section. */
  version: string;
}

export class HelpWindow {
  readonly #o: HelpOptions;
  #win: BrowserWindow | null = null;

  constructor(options: HelpOptions) {
    this.#o = options;
  }

  /** The help window, if open. */
  window(): BrowserWindow | null {
    return this.#win && !this.#win.isDestroyed() ? this.#win : null;
  }

  /** Open the help (at `anchor`, a section or heading id), or bring it to the front. */
  open(anchor?: string): BrowserWindow {
    const safe = anchor && /^[a-z0-9-]+$/.test(anchor) ? anchor : undefined;
    const existing = this.window();
    if (existing) {
      if (safe) void existing.webContents.executeJavaScript(`location.hash = ${JSON.stringify(`#${safe}`)}`);
      if (!this.#o.headless) {
        if (existing.isMinimized()) existing.restore();
        existing.show();
        existing.focus();
      }
      return existing;
    }
    const win = new BrowserWindow({
      ...windowIcon(), // Linux: TeXforge's icon (linux-icon.ts)
      width: 1000,
      height: 760,
      minWidth: 560,
      minHeight: 400,
      show: false,
      title: 'TeXforge Help',
      backgroundColor: nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light,
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        spellcheck: false,
        navigateOnDragDrop: false,
        safeDialogs: true,
        devTools: this.#o.devTools,
        backgroundThrottling: !this.#o.headless,
      },
    });
    this.#win = win;
    ownBackground(win, BACKGROUND);
    // main.ts denies every window and navigation for every page; here a web link goes to the browser
    win.webContents.setWindowOpenHandler(({ url }) => {
      openInBrowser(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
      event.preventDefault();
      openInBrowser(url);
    });
    if (!this.#o.headless) win.once('ready-to-show', () => win.show());
    win.on('closed', () => {
      if (this.#win === win) this.#win = null;
    });
    void win.loadURL(`${APP_ORIGIN}/${HELP_PAGE}?v=${encodeURIComponent(this.#o.version)}${safe ? `#${safe}` : ''}`);
    return win;
  }
}

function openInBrowser(url: string): void {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return;
  }
  if (u.protocol === 'https:' || u.protocol === 'http:') void shell.openExternal(u.href);
}
