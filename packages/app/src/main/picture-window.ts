/**
 * The picture windows (docs/22 §3; shared/picture-api.ts): Edit → Edit Picture opens the
 * `tikzpicture` (or inline `\tikz`) around the cursor in a window of its own, typeset in the
 * paper by a picture session derived from the project window's session, beside its source. Several
 * per project window, one per picture: asking again for an open picture brings its window forward.
 *
 * Security (docs/22 §3.2, docs/11 §3): each window is sandboxed and context-isolated, with its
 * own preload (preload/picture-preload.ts), served from texforge://app under the same policy.
 * Its IPC is checked against the picture windows themselves. Main accepts from one: a request for
 * its port (main makes the channel and tells the core which session is the parent and which file
 * the picture session may open: the window never names them), whether it has edits not applied,
 * Close, and Apply with its text and base (strings of at most 1 MiB). Main hands Apply to the
 * project window the picture belongs to, with the link main holds for that window; the project
 * window's editor makes the change as one Undo step, only if the paper's text of the picture is
 * still the base; with it the TikZ libraries the picture needs (names from a fixed list), the
 * layers' preamble lines (at most 8, each exactly `\pgfdeclarelayer{NAME}` or `\pgfsetlayers{NAME,…}`
 * with main, NAME plain: `checkPreambleLines`) and a new picture's figure (a caption and a label,
 * checked). A project window's request carries the paper's preamble, a string checked like the
 * picture's text, which the window only reads (its layers). Save as Figure File… names a file: main
 * checks the name (letters, digits, `-`, `_`, `.`) and hands it to the project window, which writes
 * `figures/<name>.tex` through its own project write path (inside the project, refusing an
 * existing file) and replaces the picture with `\input{figures/<name>}`. Main tells the project
 * window when a picture window's unapplied state changes (`picture-pending`, for the editor's
 * gutter mark), and a project window may ask for one of its own picture windows to come forward
 * (`picture:focus`, a link number: the mark clicked). Nothing here reads or writes a file.
 *
 * Apply may also carry named styles' intents and new colours for the preamble (packages/tikz
 * preamble-edits.ts): main checks each (`checkPreambleExtra`: at most 32 intents, each passing
 * `checkStyleIntent`; at most 16 colours of plain names and six hexadecimal digits) and the project
 * window makes them again against the main file's text. The window's own menu (picture-menu.ts):
 * the window says what it shows (booleans, `checkMenuState`); main builds it and, on macOS, makes it
 * the application menu while the window has the focus (`windowMenu`, through menu.ts); its items
 * and keys send the page a command from a fixed list.
 */

import { app, BrowserWindow, ipcMain, Menu, nativeTheme, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { checkPreambleExtra } from '@texforge/tikz';

import { APP_ORIGIN, type AppEvents } from '../shared/api.ts';
import {
  checkApplyExtra,
  checkDataRead,
  checkFigureName,
  checkLibraries,
  checkOpenRequest,
  checkPreambleLines,
  isPictureText,
  PICTURE_INVOKE,
  PICTURE_PAGE,
  PICTURE_SEND,
  PICTURE_WINDOW_EVENT,
  pictureKey,
  PICTURE_WINDOW_INVOKE,
  PICTURE_WINDOW_SEND,
  pictureTitle,
  type PictureApplyResult,
  type PictureDataRead,
  type PictureOpened,
  type PictureOpenRequest,
  type PictureWindowState,
} from '../shared/picture-api.ts';
import { checkMenuState, PICTURE_MENU_START, type PictureCommand, type PictureMenuState } from '../shared/picture-menu-api.ts';
import type { CoreHost } from './core-host.ts';
import { pictureMenuTemplate } from './picture-menu.ts';
import { windowIcon } from './linux-icon.ts';
import { ask } from './prompt.ts';
import type { WindowManager, WindowRecord } from './windows.ts';
import { TIKZ_EDITOR } from '../shared/features.ts';

/** How long main waits for a project window's answer to an Apply. */
const APPLY_WAIT_MS = 10_000;

export interface PictureWindowsOptions {
  windows: WindowManager;
  core: CoreHost;
  /** Absolute path of out/picture-preload.cjs. */
  preload: string;
  headless: boolean;
  devTools: boolean;
  /** The help at a section (its window's Help item). */
  openHelp?: (anchor: string) => void;
  /** The Settings window (the window's TeXforge → Settings…). */
  openSettings?: () => void;
}

interface PictureRecord {
  /** Main's number for it (the core's picture connection is named by it). */
  id: number;
  parent: WindowRecord;
  request: PictureOpenRequest;
  win: BrowserWindow;
  /** Edits not applied (the window says). */
  pending: boolean;
  /** Close needs no question any more. */
  mayClose: boolean;
  /** Its picture session was asked for: `ready` is taken once per window (again would start another session). */
  connected: boolean;
  /** What its own menu shows (the window says; picture-menu-api.ts), and the menu built from it. */
  menuState: PictureMenuState;
  menu: Menu | null;
}

export class PictureWindows {
  readonly #o: PictureWindowsOptions;
  readonly #records = new Map<number, PictureRecord>();
  #next = 1;
  /** Apply answers owed by project windows, by nonce. */
  readonly #applies = new Map<string, { parent: number; done: (raw: unknown) => void }>();
  #nonce = 0;
  /** The last window's size and place, for the next (this run of the app). */
  #bounds: Electron.Rectangle | null = null;
  /** The picture window with the focus (macOS: its menu is the application menu). */
  #focused: PictureRecord | null = null;
  readonly #menuListeners = new Set<() => void>();
  #forwarded = 0;

  constructor(options: PictureWindowsOptions) {
    this.#o = options;
    ipcMain.handle(PICTURE_INVOKE.open, (event: IpcMainInvokeEvent, raw: unknown): PictureOpened => {
      const parent = this.#o.windows.fromSender(event.sender, event.senderFrame?.url);
      if (!parent) throw new Error('refused: not a TeXforge window');
      const request = checkOpenRequest(raw);
      // held back from this release (shared/features.ts): no window, whoever asks
      if (!TIKZ_EDITOR || !request || !parent.project) return 'refused';
      return this.open(parent, request);
    });
    ipcMain.on(PICTURE_SEND.focus, (event: IpcMainEvent, link: unknown) => {
      const parent = this.#o.windows.fromSender(event.sender, event.senderFrame?.url);
      if (!parent || typeof link !== 'number') return;
      const p = [...this.#records.values()].find((r) => r.parent.id === parent.id && r.request.link === link && !r.win.isDestroyed());
      if (p) this.#forward(p);
    });
    ipcMain.on(PICTURE_SEND.applied, (event: IpcMainEvent, nonce: unknown, raw: unknown) => {
      const parent = this.#o.windows.fromSender(event.sender, event.senderFrame?.url);
      const waiting = typeof nonce === 'string' ? this.#applies.get(nonce) : undefined;
      if (!parent || !waiting || waiting.parent !== parent.id) return;
      this.#applies.delete(nonce as string);
      waiting.done(raw);
    });
    const handle = (channel: string, fn: (p: PictureRecord, ...args: unknown[]) => unknown): void => {
      ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
        const p = this.#fromSender(event.sender, event.senderFrame?.url);
        if (!p) throw new Error('refused: not a TeXforge picture window');
        return fn(p, ...args);
      });
    };
    const on = (channel: string, fn: (p: PictureRecord, ...args: unknown[]) => void): void => {
      ipcMain.on(channel, (event: IpcMainEvent, ...args: unknown[]) => {
        const p = this.#fromSender(event.sender, event.senderFrame?.url);
        if (p) fn(p, ...args);
      });
    };
    handle(PICTURE_WINDOW_INVOKE.state, (p): PictureWindowState => {
      const r = p.request;
      return { file: r.file, line: r.line, label: r.label, text: r.text, version: r.version, from: r.from, to: r.to, mac: process.platform === 'darwin', fresh: r.from === r.to, preamble: r.preamble, template: r.template ?? null, plot: r.plot === true && r.from === r.to };
    });
    handle(PICTURE_WINDOW_INVOKE.ready, (p) => {
      // once per window: a second `ready` would start a second picture session (security review #10)
      if (p.connected) return;
      p.connected = true;
      this.#o.core.connectPicture(p.id, p.parent.id, p.request.slot, p.request.file, p.win.webContents);
    });
    handle(PICTURE_WINDOW_INVOKE.apply, (p, text, base, extra) => {
      const x = checkApplyExtra(extra);
      if (!x) return { ok: false, reason: 'The libraries, the layers’ preamble lines or the figure’s caption and label cannot be applied.' };
      const more = styleExtra(extra);
      if (!more) return { ok: false, reason: 'The named styles or the new colours for the preamble cannot be applied.' };
      return this.#apply(p, 'picture-apply', { base, text, libraries: x.libraries, preamble: x.preamble, ...more, ...(x.wrap ? { wrap: x.wrap } : {}), ...(x.files ? { files: x.files } : {}) });
    });
    handle(PICTURE_WINDOW_INVOKE.figure, async (p, name, text, base, libraries, preamble, extra) => {
      const n = checkFigureName(name);
      const libs = checkLibraries(libraries);
      const lines = checkPreambleLines(preamble);
      const more = styleExtra(extra);
      if (!n) return { ok: false, reason: 'A figure file’s name is letters, digits, “-”, “_” and “.”.' };
      if (!libs || !lines || !more) return { ok: false, reason: 'The libraries, the layers’ preamble lines, the named styles or the new colours cannot be applied.' };
      const r = await this.#apply(p, 'picture-figure', { base, text, name: n, libraries: libs, preamble: lines, ...more });
      // the picture is now an \input: the window has nothing more to edit
      if (r.ok) {
        p.mayClose = true;
        setTimeout(() => {
          if (!p.win.isDestroyed()) p.win.close();
        }, 0);
      }
      return r;
    });
    handle(PICTURE_WINDOW_INVOKE.readData, (p, path) => {
      // a pgfplots table's file, as the picture writes it: the project window resolves it in the project (its text, or why not)
      if (typeof path !== 'string' || path.length === 0 || path.length > 1024 || path.includes('\0')) return { ok: false, reason: 'not a file name' } satisfies PictureDataRead;
      return this.#relay(p, 'picture-read-data', { path }, checkDataRead, { ok: false, reason: 'The paper’s window did not answer.' });
    });
    on(PICTURE_WINDOW_SEND.pending, (p, pending) => {
      if (typeof pending !== 'boolean' || pending === p.pending) return;
      p.pending = pending;
      // the editor's gutter mark beside the picture shows it
      if (!p.parent.win.isDestroyed()) this.#o.windows.send(p.parent, 'picture-pending', { link: p.request.link, pending });
    });
    on(PICTURE_WINDOW_SEND.close, (p) => {
      p.mayClose = true;
      p.win.close();
    });
    on(PICTURE_WINDOW_SEND.menu, (p, raw) => {
      const state = checkMenuState(raw);
      if (!state || JSON.stringify(state) === JSON.stringify(p.menuState)) return;
      p.menuState = state;
      this.#menuChanged(p);
    });
  }

  /**
   * The focused picture window's own menu, for the application menu (macOS; menu.ts asks), or null
   * when no picture window has the focus (and always off macOS, where each window has its own bar).
   */
  focusedMenu(): Menu | null {
    const p = this.#focused;
    if (process.platform !== 'darwin' || !p || p.win.isDestroyed()) return null;
    return this.#menuOf(p);
  }

  /** Tell `fn` when the focused picture window's menu changes, or the focus comes or goes (menu.ts builds the application menu again). */
  onMenuChange(fn: () => void): void {
    this.#menuListeners.add(fn);
  }

  /** Each picture window's own menu bar again, after the application menu was set on every window (Windows, Linux). */
  restoreMenus(): void {
    if (process.platform === 'darwin') return;
    for (const p of this.#records.values()) if (!p.win.isDestroyed()) p.win.setMenu(this.#menuOf(p));
  }

  /** The picture windows open now (tests). */
  all(): BrowserWindow[] {
    return [...this.#records.values()].map((p) => p.win).filter((w) => !w.isDestroyed());
  }

  /** Whether a window is a picture window. */
  owns(win: Electron.BaseWindow | null | undefined): boolean {
    return [...this.#records.values()].some((p) => p.win === win);
  }

  /** How many times a picture window was brought forward (tests: headless windows are never shown). */
  get forwarded(): number {
    return this.#forwarded;
  }

  /** A picture's window: brought forward when open, else made. */
  open(parent: WindowRecord, request: PictureOpenRequest): PictureOpened {
    const open = [...this.#records.values()].find((p) => p.parent.id === parent.id && p.request.link === request.link && !p.win.isDestroyed());
    if (open) {
      this.#forward(open);
      return 'shown';
    }
    this.#create(parent, request);
    return 'opened';
  }

  #forward(p: PictureRecord): void {
    this.#forwarded++;
    if (this.#o.headless) return;
    if (p.win.isMinimized()) p.win.restore();
    p.win.show();
    p.win.focus();
  }

  // ---------------------------------------------------------------- internals

  /** A picture window's menu, built when what it shows changed. */
  #menuOf(p: PictureRecord): Menu {
    p.menu ??= Menu.buildFromTemplate(
      pictureMenuTemplate({
        state: p.menuState,
        mac: process.platform === 'darwin',
        appName: app.name,
        run: (c) => this.#command(p, c),
        close: () => {
          if (!p.win.isDestroyed()) p.win.close();
        },
        help: () => this.#o.openHelp?.('tikz-pictures'),
        ...(this.#o.openSettings ? { settings: this.#o.openSettings } : {}),
        dev: this.#o.devTools,
      }),
    );
    return p.menu;
  }

  /** A menu item's command, or its key's (`byKey`: the page then leaves the source pane's keys to it), to the window's page. */
  #command(p: PictureRecord, c: PictureCommand, byKey = false): void {
    if (!p.win.isDestroyed()) p.win.webContents.send(PICTURE_WINDOW_EVENT.command, c, byKey);
  }

  #menuChanged(p: PictureRecord): void {
    p.menu = null;
    // Windows and Linux: the window's own menu bar
    if (process.platform !== 'darwin') {
      if (!p.win.isDestroyed()) p.win.setMenu(this.#menuOf(p));
    } else if (this.#focused === p) for (const fn of this.#menuListeners) fn();
  }

  #focus(p: PictureRecord | null): void {
    if (this.#focused === p) return;
    this.#focused = p;
    for (const fn of this.#menuListeners) fn();
  }

  #fromSender(contents: WebContents, frameUrl: string | undefined): PictureRecord | null {
    if (frameUrl !== `${APP_ORIGIN}/${PICTURE_PAGE}`) return null;
    for (const p of this.#records.values()) if (!p.win.isDestroyed() && p.win.webContents === contents) return p;
    return null;
  }

  async #apply(p: PictureRecord, channel: 'picture-apply' | 'picture-figure', m: { base: unknown; text: unknown } & Record<string, unknown>): Promise<PictureApplyResult> {
    if (!isPictureText(m.text) || !isPictureText(m.base)) return { ok: false, reason: 'The picture is too long to apply (more than 1 MiB).' };
    return this.#relay(p, channel, m);
  }

  /** A checked request relayed to the picture's project window, its answer awaited (`picture:applied` with the nonce). */
  #relay<T = PictureApplyResult>(
    p: PictureRecord,
    channel: 'picture-apply' | 'picture-figure' | 'picture-read-data',
    m: Record<string, unknown>,
    check: (raw: unknown) => T = applyResult as unknown as (raw: unknown) => T,
    fail: T = { ok: false, reason: 'The paper’s window did not answer.' } as T,
  ): Promise<T> {
    const parent = p.parent;
    if (parent.win.isDestroyed()) return Promise.resolve(check({ ok: false, reason: 'The paper’s window has closed.' }));
    const nonce = `${p.id}:${++this.#nonce}`;
    return new Promise<T>((resolve) => {
      const timer = setTimeout(() => {
        this.#applies.delete(nonce);
        resolve(fail);
      }, APPLY_WAIT_MS);
      this.#applies.set(nonce, {
        parent: parent.id,
        done: (raw) => {
          clearTimeout(timer);
          // the answer as main passes it on: checked
          resolve(check(raw));
        },
      });
      // the fields were checked above and by the caller
      this.#o.windows.send(parent, channel, { ...m, nonce, link: p.request.link } as AppEvents[typeof channel]);
    });
  }

  #create(parent: WindowRecord, request: PictureOpenRequest): BrowserWindow {
    const id = this.#next++;
    const b = this.#bounds;
    const shift = 24 * (this.#records.size % 6);
    const win = new BrowserWindow({
      ...windowIcon(), // Linux: TeXforge's icon (linux-icon.ts)
      width: b?.width ?? 1100,
      height: b?.height ?? 760,
      ...(b ? { x: b.x + shift, y: b.y + shift } : {}),
      minWidth: 560,
      minHeight: 400,
      show: false,
      title: pictureTitle(request),
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1f22' : '#f5f5f4',
      webPreferences: {
        preload: this.#o.preload,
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
    const p: PictureRecord = { id, parent, request, win, pending: false, mayClose: false, connected: false, menuState: PICTURE_MENU_START, menu: null };
    this.#records.set(id, p);
    if (!this.#o.headless) win.once('ready-to-show', () => win.show());
    // the page's own title would replace main's
    win.on('page-title-updated', (e) => e.preventDefault());
    // its own menu: the application menu while it has the focus (macOS), else its own menu bar
    if (process.platform !== 'darwin') win.setMenu(this.#menuOf(p));
    win.on('focus', () => this.#focus(p));
    win.on('blur', () => {
      if (this.#focused === p) this.#focus(null);
    });
    // The window's keys are its menu's (picture-menu.ts): read here before the page, wherever the
    // focus is in the window, and run as the item would be (shown in the menu, not registered there)
    win.webContents.on('before-input-event', (e, input) => {
      const key = pictureKey({ ...input, code: input.code }, process.platform === 'darwin');
      if (!key) return;
      e.preventDefault();
      if (key === 'close') win.close();
      else this.#command(p, key, true);
    });
    const keep = (): void => {
      if (!win.isDestroyed() && !win.isMinimized() && !win.isFullScreen()) this.#bounds = win.getBounds();
    };
    win.on('resize', keep);
    win.on('move', keep);
    win.on('close', (e) => {
      if (p.mayClose || !p.pending || parent.win.isDestroyed()) return;
      e.preventDefault();
      void this.#askClose(p);
    });
    win.on('closed', () => {
      this.#records.delete(id);
      if (this.#focused === p) this.#focus(null);
      this.#o.core.disconnectPicture(id);
      if (!parent.win.isDestroyed()) this.#o.windows.send(parent, 'picture-closed', { link: request.link });
    });
    // closed with its project window, edits not applied or not: the paper's own question comes first
    parent.win.once('closed', () => {
      if (!win.isDestroyed()) win.destroy();
    });
    void win.loadURL(`${APP_ORIGIN}/${PICTURE_PAGE}`);
    return win;
  }

  async #askClose(p: PictureRecord): Promise<void> {
    const answer = await ask(this.#o.headless, 'picture-close', p.win, {
      type: 'question',
      message: 'Apply your changes to the picture before closing?',
      detail: `The picture in ${p.request.file} has changes that are not in the paper yet.`,
      buttons: ['Apply', 'Discard', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    });
    if (p.win.isDestroyed()) return;
    if (answer === 0) p.win.webContents.send(PICTURE_WINDOW_EVENT.applyAndClose);
    else if (answer === 1) {
      p.mayClose = true;
      p.win.close();
    }
  }
}

/** An Apply's named styles and new colours, checked (packages/tikz `checkPreambleExtra`), as the event carries them; null when they do not pass. */
function styleExtra(extra: unknown): { styles?: NonNullable<ReturnType<typeof checkPreambleExtra>>['styles']; colours?: NonNullable<ReturnType<typeof checkPreambleExtra>>['colours'] } | null {
  const r = typeof extra === 'object' && extra !== null ? (extra as Record<string, unknown>) : {};
  const x = checkPreambleExtra(r.styles, r.colours);
  if (!x) return null;
  return { ...(x.styles.length > 0 ? { styles: x.styles } : {}), ...(x.colours.length > 0 ? { colours: x.colours } : {}) };
}

function applyResult(raw: unknown): PictureApplyResult {
  if (typeof raw === 'object' && raw !== null && (raw as { ok?: unknown }).ok === true) return { ok: true };
  const reason = typeof raw === 'object' && raw !== null ? (raw as { reason?: unknown }).reason : undefined;
  return { ok: false, reason: typeof reason === 'string' ? reason.slice(0, 500) : 'The paper’s window refused the change.' };
}
