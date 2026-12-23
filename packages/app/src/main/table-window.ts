/**
 * The table windows (docs/25 §5; shared/table-api.ts): Edit → Table → Edit Table (or the editor's
 * right click in a table) opens the table around the cursor in a window of its own, typeset in the
 * paper by a table session derived from the project window's session (core table/), edited as a
 * spreadsheet over the typeset table. Several per project window, one per table: asking again for
 * an open table brings its window forward.
 *
 * Security (docs/11 §3, as the picture windows): each window is sandboxed and context-isolated,
 * with its own preload (preload/table-preload.ts), served from texforge://app under the same
 * policy. Its IPC is checked against the table windows themselves. Main accepts from one: a request
 * for its port (main makes the channel and tells the core which session is the parent and which
 * file the table session may open: the window never names them); whether it has edits not applied;
 * its view (one of three names); Close; Apply with its text and base (strings of at most 1 MiB) and
 * the packages its edits need (names from a fixed list), which main hands to the project window the
 * table belongs to, with the link main holds for that window; Import, for which main shows an open
 * dialog and reads the file chosen itself (at most 16 MiB), handing its name and bytes back; and
 * Export, a kind from a fixed list and a text, for which main shows a save dialog and writes the
 * text there. The window names no path. Main tells the project window when a table window's
 * unapplied state changes (`table-pending`, the editor's gutter mark), and a project window may ask
 * for one of its table windows to come forward (`table:focus`). The window's own menu
 * (table-menu.ts) is built from booleans it sends (`checkTableMenuState`); its items and keys send
 * the page a command from a fixed list. Rename Everywhere sends two label keys (`isLabelKey`), which
 * main hands to the table's project window (`table-rename`), bringing it forward: its Rename dialog
 * finds the label's uses and asks before it changes anything.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

import { app, BrowserWindow, ipcMain, Menu, nativeTheme, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';

import { APP_ORIGIN, type AppEvents } from '../shared/api.ts';
import {
  checkPackages,
  checkTableOpenRequest,
  isLabelKey,
  isTableText,
  isTableView,
  TABLE_EXPORT_KINDS,
  TABLE_EXPORT_MAX,
  TABLE_IMPORT_KINDS,
  TABLE_IMPORT_MAX,
  TABLE_INVOKE,
  TABLE_PAGE,
  TABLE_SEND,
  TABLE_WINDOW_EVENT,
  TABLE_WINDOW_INVOKE,
  TABLE_WINDOW_SEND,
  tableKey,
  tableTitle,
  type TableApplyResult,
  type TableExportKind,
  type TableImported,
  type TableImportKind,
  type TableOpened,
  type TableOpenRequest,
  type TableView,
  type TableWindowState,
} from '../shared/table-api.ts';
import { checkTableMenuState, TABLE_MENU_START, type TableCommand, type TableMenuState } from '../shared/table-menu-api.ts';
import type { CoreHost } from './core-host.ts';
import { windowIcon } from './linux-icon.ts';
import { ask, pickOpen, pickSave } from './prompt.ts';
import { tableMenuTemplate } from './table-menu.ts';
import type { WindowManager, WindowRecord } from './windows.ts';
import { TABLE_EDITOR } from '../shared/features.ts';

/** How long main waits for a project window's answer to an Apply. */
const APPLY_WAIT_MS = 10_000;

/** Import's dialog filters, by kind. */
const IMPORT_FILTERS: Readonly<Record<TableImportKind, { name: string; extensions: string[] }>> = {
  delimited: { name: 'CSV or TSV', extensions: ['csv', 'tsv', 'tab', 'txt'] },
  xlsx: { name: 'Excel Workbook', extensions: ['xlsx'] },
  markdown: { name: 'Markdown', extensions: ['md', 'markdown', 'txt'] },
  html: { name: 'HTML', extensions: ['html', 'htm'] },
};
const EXPORT_FILTERS: Readonly<Record<TableExportKind, { name: string; extensions: string[] }>> = {
  csv: { name: 'CSV', extensions: ['csv'] },
  tsv: { name: 'TSV', extensions: ['tsv'] },
  markdown: { name: 'Markdown', extensions: ['md'] },
};

export interface TableWindowsOptions {
  windows: WindowManager;
  core: CoreHost;
  /** Absolute path of out/table-preload.cjs. */
  preload: string;
  headless: boolean;
  devTools: boolean;
  openHelp?: (anchor: string) => void;
  openSettings?: () => void;
}

interface TableRecord {
  id: number;
  parent: WindowRecord;
  request: TableOpenRequest;
  win: BrowserWindow;
  pending: boolean;
  mayClose: boolean;
  connected: boolean;
  menuState: TableMenuState;
  menu: Menu | null;
}

export class TableWindows {
  readonly #o: TableWindowsOptions;
  readonly #records = new Map<number, TableRecord>();
  #next = 1;
  readonly #applies = new Map<string, { parent: number; done: (r: TableApplyResult) => void }>();
  #nonce = 0;
  #bounds: Electron.Rectangle | null = null;
  /** The view the last window showed (this run of the app). */
  #view: TableView = 'typeset';
  #focused: TableRecord | null = null;
  readonly #menuListeners = new Set<() => void>();
  #forwarded = 0;

  constructor(options: TableWindowsOptions) {
    this.#o = options;
    ipcMain.handle(TABLE_INVOKE.open, (event: IpcMainInvokeEvent, raw: unknown): TableOpened => {
      const parent = this.#o.windows.fromSender(event.sender, event.senderFrame?.url);
      if (!parent) throw new Error('refused: not a TeXforge window');
      const request = checkTableOpenRequest(raw);
      // held back from this release (shared/features.ts): no window, whoever asks
      if (!TABLE_EDITOR || !request || !parent.project) return 'refused';
      return this.open(parent, request);
    });
    ipcMain.on(TABLE_SEND.focus, (event: IpcMainEvent, link: unknown) => {
      const parent = this.#o.windows.fromSender(event.sender, event.senderFrame?.url);
      if (!parent || typeof link !== 'number') return;
      const t = [...this.#records.values()].find((r) => r.parent.id === parent.id && r.request.link === link && !r.win.isDestroyed());
      if (t) this.#forward(t);
    });
    ipcMain.on(TABLE_SEND.applied, (event: IpcMainEvent, nonce: unknown, raw: unknown) => {
      const parent = this.#o.windows.fromSender(event.sender, event.senderFrame?.url);
      const waiting = typeof nonce === 'string' ? this.#applies.get(nonce) : undefined;
      if (!parent || !waiting || waiting.parent !== parent.id) return;
      this.#applies.delete(nonce as string);
      waiting.done(applyResult(raw));
    });
    const handle = (channel: string, fn: (t: TableRecord, ...args: unknown[]) => unknown): void => {
      ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
        const t = this.#fromSender(event.sender, event.senderFrame?.url);
        if (!t) throw new Error('refused: not a TeXforge table window');
        return fn(t, ...args);
      });
    };
    const on = (channel: string, fn: (t: TableRecord, ...args: unknown[]) => void): void => {
      ipcMain.on(channel, (event: IpcMainEvent, ...args: unknown[]) => {
        const t = this.#fromSender(event.sender, event.senderFrame?.url);
        if (t) fn(t, ...args);
      });
    };
    handle(TABLE_WINDOW_INVOKE.state, (t): TableWindowState => {
      const r = t.request;
      return { file: r.file, line: r.line, label: r.label, text: r.text, version: r.version, from: r.from, to: r.to, mac: process.platform === 'darwin', preamble: r.preamble, view: this.#view };
    });
    handle(TABLE_WINDOW_INVOKE.ready, (t) => {
      // once per window: a second `ready` would start a second table session
      if (t.connected) return;
      t.connected = true;
      this.#o.core.connectTable(t.id, t.parent.id, t.request.slot, t.request.file, t.win.webContents);
    });
    handle(TABLE_WINDOW_INVOKE.apply, (t, text, base, packages) => {
      const pkgs = checkPackages(packages);
      if (!pkgs) return { ok: false, reason: 'The packages for the preamble cannot be applied.' };
      if (!isTableText(text) || !isTableText(base)) return { ok: false, reason: 'The table is too long to apply (more than 1 MiB).' };
      return this.#relay(t, { base, text, packages: pkgs });
    });
    handle(TABLE_WINDOW_INVOKE.importFile, (t, kind) => this.#import(t, kind));
    handle(TABLE_WINDOW_INVOKE.exportFile, (t, kind, text) => this.#export(t, kind, text));
    on(TABLE_WINDOW_SEND.pending, (t, pending) => {
      if (typeof pending !== 'boolean' || pending === t.pending) return;
      t.pending = pending;
      if (!t.parent.win.isDestroyed()) this.#o.windows.send(t.parent, 'table-pending', { link: t.request.link, pending });
    });
    on(TABLE_WINDOW_SEND.close, (t) => {
      t.mayClose = true;
      t.win.close();
    });
    on(TABLE_WINDOW_SEND.view, (_t, view) => {
      if (isTableView(view)) this.#view = view;
    });
    on(TABLE_WINDOW_SEND.renameLabel, (t, key, to) => {
      if (!isLabelKey(key) || !isLabelKey(to) || t.parent.win.isDestroyed()) return;
      this.#o.windows.send(t.parent, 'table-rename', { key, to });
      t.parent.win.show();
      t.parent.win.focus();
    });
    on(TABLE_WINDOW_SEND.menu, (t, raw) => {
      const state = checkTableMenuState(raw);
      if (!state || JSON.stringify(state) === JSON.stringify(t.menuState)) return;
      t.menuState = state;
      this.#menuChanged(t);
    });
  }

  /** The focused table window's own menu, for the application menu (macOS), or null. */
  focusedMenu(): Menu | null {
    const t = this.#focused;
    if (process.platform !== 'darwin' || !t || t.win.isDestroyed()) return null;
    return this.#menuOf(t);
  }

  onMenuChange(fn: () => void): void {
    this.#menuListeners.add(fn);
  }

  restoreMenus(): void {
    if (process.platform === 'darwin') return;
    for (const t of this.#records.values()) if (!t.win.isDestroyed()) t.win.setMenu(this.#menuOf(t));
  }

  /** The table windows open now (tests). */
  all(): BrowserWindow[] {
    return [...this.#records.values()].map((t) => t.win).filter((w) => !w.isDestroyed());
  }

  owns(win: Electron.BaseWindow | null | undefined): boolean {
    return [...this.#records.values()].some((t) => t.win === win);
  }

  get forwarded(): number {
    return this.#forwarded;
  }

  /** A table's window: brought forward when open, else made. */
  open(parent: WindowRecord, request: TableOpenRequest): TableOpened {
    const open = [...this.#records.values()].find((t) => t.parent.id === parent.id && t.request.link === request.link && !t.win.isDestroyed());
    if (open) {
      this.#forward(open);
      return 'shown';
    }
    this.#create(parent, request);
    return 'opened';
  }

  #forward(t: TableRecord): void {
    this.#forwarded++;
    if (this.#o.headless) return;
    if (t.win.isMinimized()) t.win.restore();
    t.win.show();
    t.win.focus();
  }

  #menuOf(t: TableRecord): Menu {
    t.menu ??= Menu.buildFromTemplate(
      tableMenuTemplate({
        state: t.menuState,
        mac: process.platform === 'darwin',
        appName: app.name,
        run: (c) => this.#command(t, c),
        close: () => {
          if (!t.win.isDestroyed()) t.win.close();
        },
        help: () => this.#o.openHelp?.('table-window'),
        ...(this.#o.openSettings ? { settings: this.#o.openSettings } : {}),
        dev: this.#o.devTools,
      }),
    );
    return t.menu;
  }

  #command(t: TableRecord, c: TableCommand, byKey = false): void {
    if (!t.win.isDestroyed()) t.win.webContents.send(TABLE_WINDOW_EVENT.command, c, byKey);
  }

  #menuChanged(t: TableRecord): void {
    t.menu = null;
    if (process.platform !== 'darwin') {
      if (!t.win.isDestroyed()) t.win.setMenu(this.#menuOf(t));
    } else if (this.#focused === t) for (const fn of this.#menuListeners) fn();
  }

  #focus(t: TableRecord | null): void {
    if (this.#focused === t) return;
    this.#focused = t;
    for (const fn of this.#menuListeners) fn();
  }

  #fromSender(contents: WebContents, frameUrl: string | undefined): TableRecord | null {
    if (frameUrl !== `${APP_ORIGIN}/${TABLE_PAGE}`) return null;
    for (const t of this.#records.values()) if (!t.win.isDestroyed() && t.win.webContents === contents) return t;
    return null;
  }

  /** Import: an open dialog, the file read here (at most TABLE_IMPORT_MAX bytes); its name and bytes, or null (cancelled). */
  async #import(t: TableRecord, kind: unknown): Promise<TableImported | null | { error: string }> {
    if (typeof kind !== 'string' || !(TABLE_IMPORT_KINDS as readonly string[]).includes(kind)) return { error: 'not a kind of file Import reads' };
    const filter = IMPORT_FILTERS[kind as TableImportKind];
    const file = await pickOpen(this.#o.headless, 'import-table', t.win, { title: `Import a Table (${filter.name})`, properties: ['openFile'], filters: [filter, { name: 'All Files', extensions: ['*'] }] });
    if (!file) return null;
    try {
      const st = await fs.stat(file);
      if (!st.isFile()) return { error: `${path.basename(file)} is not a file` };
      if (st.size > TABLE_IMPORT_MAX) return { error: `${path.basename(file)} is larger than ${TABLE_IMPORT_MAX >> 20} MB` };
      const bytes = new Uint8Array(await fs.readFile(file));
      return { name: path.basename(file), bytes };
    } catch (e) {
      return { error: `${path.basename(file)} could not be read: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  /** Export: a save dialog, the text written there. */
  async #export(t: TableRecord, kind: unknown, text: unknown): Promise<TableApplyResult> {
    if (typeof kind !== 'string' || !(TABLE_EXPORT_KINDS as readonly string[]).includes(kind)) return { ok: false, reason: 'Not a kind of file Export writes.' };
    if (typeof text !== 'string' || text.length > TABLE_EXPORT_MAX || text.includes('\0')) return { ok: false, reason: 'The table is too large to export.' };
    const filter = EXPORT_FILTERS[kind as TableExportKind];
    const base = (t.request.label ?? path.basename(t.request.file, path.extname(t.request.file))).replace(/[^A-Za-z0-9_.-]+/g, '-');
    const file = await pickSave(this.#o.headless, 'export-table', t.win, { title: `Export the Table as ${filter.name}`, defaultPath: `${base}.${filter.extensions[0]}`, filters: [filter] });
    if (!file) return { ok: false, reason: 'cancelled' };
    try {
      await fs.writeFile(file, text, 'utf8');
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: `${path.basename(file)} was not written: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  /** A checked Apply relayed to the table's project window, its answer awaited (`table:applied` with the nonce). */
  #relay(t: TableRecord, m: { base: string; text: string; packages: string[] }): Promise<TableApplyResult> {
    const parent = t.parent;
    if (parent.win.isDestroyed()) return Promise.resolve({ ok: false, reason: 'The paper’s window has closed.' });
    const nonce = `t${t.id}:${++this.#nonce}`;
    return new Promise<TableApplyResult>((resolve) => {
      const timer = setTimeout(() => {
        this.#applies.delete(nonce);
        resolve({ ok: false, reason: 'The paper’s window did not answer.' });
      }, APPLY_WAIT_MS);
      this.#applies.set(nonce, {
        parent: parent.id,
        done: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
      });
      this.#o.windows.send(parent, 'table-apply', { ...m, nonce, link: t.request.link } as AppEvents['table-apply']);
    });
  }

  #create(parent: WindowRecord, request: TableOpenRequest): BrowserWindow {
    const id = this.#next++;
    const b = this.#bounds;
    const shift = 24 * (this.#records.size % 6);
    const win = new BrowserWindow({
      ...windowIcon(),
      width: b?.width ?? 1240,
      height: b?.height ?? 820,
      ...(b ? { x: b.x + shift, y: b.y + shift } : {}),
      minWidth: 640,
      minHeight: 420,
      show: false,
      title: tableTitle(request),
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
    const t: TableRecord = { id, parent, request, win, pending: false, mayClose: false, connected: false, menuState: TABLE_MENU_START, menu: null };
    this.#records.set(id, t);
    if (!this.#o.headless) win.once('ready-to-show', () => win.show());
    win.on('page-title-updated', (e) => e.preventDefault());
    if (process.platform !== 'darwin') win.setMenu(this.#menuOf(t));
    win.on('focus', () => this.#focus(t));
    win.on('blur', () => {
      if (this.#focused === t) this.#focus(null);
    });
    win.webContents.on('before-input-event', (e, input) => {
      const key = tableKey({ ...input, code: input.code }, process.platform === 'darwin');
      if (!key) return;
      e.preventDefault();
      if (key === 'close') win.close();
      else this.#command(t, key, true);
    });
    const keep = (): void => {
      if (!win.isDestroyed() && !win.isMinimized() && !win.isFullScreen()) this.#bounds = win.getBounds();
    };
    win.on('resize', keep);
    win.on('move', keep);
    win.on('close', (e) => {
      if (t.mayClose || !t.pending || parent.win.isDestroyed()) return;
      e.preventDefault();
      void this.#askClose(t);
    });
    win.on('closed', () => {
      this.#records.delete(id);
      if (this.#focused === t) this.#focus(null);
      this.#o.core.disconnectTable(id);
      if (!parent.win.isDestroyed()) this.#o.windows.send(parent, 'table-closed', { link: request.link });
    });
    parent.win.once('closed', () => {
      if (!win.isDestroyed()) win.destroy();
    });
    void win.loadURL(`${APP_ORIGIN}/${TABLE_PAGE}`);
    return win;
  }

  async #askClose(t: TableRecord): Promise<void> {
    const answer = await ask(this.#o.headless, 'table-close', t.win, {
      type: 'question',
      message: 'Apply your changes to the table before closing?',
      detail: `The table in ${t.request.file} has changes that are not in the paper yet.`,
      buttons: ['Apply', 'Discard', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    });
    if (t.win.isDestroyed()) return;
    if (answer === 0) t.win.webContents.send(TABLE_WINDOW_EVENT.applyAndClose);
    else if (answer === 1) {
      t.mayClose = true;
      t.win.close();
    }
  }
}

function applyResult(raw: unknown): TableApplyResult {
  if (typeof raw === 'object' && raw !== null && (raw as { ok?: unknown }).ok === true) return { ok: true };
  const reason = typeof raw === 'object' && raw !== null ? (raw as { reason?: unknown }).reason : undefined;
  return { ok: false, reason: typeof reason === 'string' ? reason.slice(0, 500) : 'The paper’s window refused the change.' };
}
