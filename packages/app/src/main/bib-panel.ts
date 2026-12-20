/**
 * The bibliography panel (docs/11 §5b): a child window of a project window, like the symbol
 * palette (palette.ts), that lists the entries of the bibliographies the document names, with a
 * search, and cites the entries chosen at the editor's cursor. Opened and closed by Insert →
 * References → Cite from Bibliography… and the toolbar; on opening, its search field has the
 * keyboard, and after an Insert the keyboard goes back to the project window.
 *
 * The entries are those main read for citation completion (assist/bib-service.ts), for the names
 * the project window's document gave last (`BibPanelSource`). Security (docs/11 §3): sandboxed and
 * context-isolated, its own minimal preload (preload/bib-panel-preload.ts), served from
 * texforge://app under the same CSP. Its IPC is checked against the panel windows themselves, and
 * main accepts from it only keys of entries it served that panel and a command from
 * `CITE_CHOICES`.
 *
 * Follows the interface's appearance (nativeTheme), closes with its project window, and
 * remembers where it was and the command chosen (settings.json `bibPanel`).
 */

import { BrowserWindow, ipcMain, nativeTheme, screen, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { rowOf } from '@texforge/editor/bib';

import { APP_ORIGIN } from '../shared/api.ts';
import { BIB_PANEL_EVENT, BIB_PANEL_INVOKE, BIB_PANEL_PAGE, BIB_PANEL_SEND, CITE_CHOICES, MAX_CITE_KEYS, defaultCite, type BibPanelData, type BibPanelState } from '../shared/bib-panel-api.ts';
import type { DocFacts } from '../shared/commands-api.ts';
import type { BibPanelSource } from './assist/index.ts';
import type { UserSettingsStore } from './settings.ts';
import type { WindowManager, WindowRecord } from './windows.ts';
import { windowIcon } from './linux-icon.ts';

const WIDTH = 560;
const HEIGHT = 620;

export interface BibPanelOptions {
  windows: WindowManager;
  settings: UserSettingsStore;
  /** Absolute path of out/bib-panel-preload.cjs. */
  preload: string;
  devTools: boolean;
  source: BibPanelSource;
}

export class BibPanelManager {
  readonly #o: BibPanelOptions;
  /** Project window id → its panel. */
  readonly #panels = new Map<number, BrowserWindow>();
  readonly #facts = new Map<number, DocFacts>();
  /** Project window id → the keys of the entries last served to its panel: all an Insert may cite. */
  readonly #served = new Map<number, Set<string>>();
  #saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: BibPanelOptions) {
    this.#o = options;
    const handle = (channel: string, fn: (parent: WindowRecord, win: BrowserWindow, ...args: unknown[]) => unknown): void => {
      ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
        const who = this.#fromSender(event.sender, event.senderFrame?.url);
        if (!who) throw new Error('refused: not a TeXforge bibliography panel');
        return fn(who.parent, who.win, ...args);
      });
    };
    const on = (channel: string, fn: (parent: WindowRecord, win: BrowserWindow, ...args: unknown[]) => void): void => {
      ipcMain.on(channel, (event: IpcMainEvent, ...args: unknown[]) => {
        const who = this.#fromSender(event.sender, event.senderFrame?.url);
        if (who) fn(who.parent, who.win, ...args);
      });
    };
    handle(BIB_PANEL_INVOKE.state, (parent) => this.#state(parent));
    handle(BIB_PANEL_INVOKE.data, (parent) => this.#data(parent));
    on(BIB_PANEL_SEND.insert, (parent, win, keys, command) => this.#insert(parent, win, keys, command));
    on(BIB_PANEL_SEND.setCommand, (_parent, _win, command) => {
      if (typeof command === 'string' && CITE_CHOICES.some((c) => c.command === command)) this.#remember({ command });
    });
    on(BIB_PANEL_SEND.searchFocus, (parent, win, wants) => {
      if (wants === true) {
        if (!this.#o.windows.headless) {
          win.setFocusable(true);
          win.focus();
        }
      } else this.#giveBack(parent, win);
    });
    on(BIB_PANEL_SEND.close, (parent) => this.hide(parent));
    options.source.onChanged((id) => {
      const w = this.#panels.get(id);
      if (w && !w.isDestroyed()) w.webContents.send(BIB_PANEL_EVENT.changed);
    });
    nativeTheme.on('updated', () => this.#pushAll());
    options.settings.onChange(() => this.#pushAll());
  }

  /** The panel window of a project window, if open. */
  of(record: WindowRecord): BrowserWindow | null {
    const w = this.#panels.get(record.id);
    return w && !w.isDestroyed() ? w : null;
  }

  isOpen(record: WindowRecord): boolean {
    return this.of(record) !== null;
  }

  /** Open it if closed, close it if open (Insert → References → Cite from Bibliography…, the toolbar). */
  toggle(record: WindowRecord): void {
    if (this.isOpen(record)) this.hide(record);
    else this.show(record);
  }

  show(record: WindowRecord): BrowserWindow {
    const existing = this.of(record);
    if (existing) {
      if (!this.#o.windows.headless) existing.showInactive();
      return existing;
    }
    const saved = this.#o.settings.get().bibPanel ?? {};
    const parentBounds = record.win.getBounds();
    const area = screen.getDisplayMatching(parentBounds).workArea;
    const width = saved.width ?? WIDTH;
    const height = saved.height ?? HEIGHT;
    let x = saved.x ?? parentBounds.x + parentBounds.width + 8;
    let y = saved.y ?? parentBounds.y + 100;
    // keep it on the screen: beside the window if there is room, else over its right edge
    if (x + width > area.x + area.width) x = Math.max(area.x, area.x + area.width - width - 8);
    if (y + height > area.y + area.height) y = Math.max(area.y, area.y + area.height - height - 8);
    const win = new BrowserWindow({
      ...windowIcon(), // Linux: TeXforge's icon (linux-icon.ts)
      parent: record.win,
      x,
      y,
      width,
      height,
      minWidth: 380,
      minHeight: 320,
      show: false,
      // the search field asks for the keyboard (searchFocus); otherwise clicks leave it with the editor
      focusable: false,
      alwaysOnTop: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      title: 'Bibliography',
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
        backgroundThrottling: !this.#o.windows.headless,
      },
    });
    this.#panels.set(record.id, win);
    if (!this.#o.windows.headless) {
      // opened to search: shown with the keyboard in its search field
      win.once('ready-to-show', () => {
        win.setFocusable(true);
        win.show();
        win.webContents.send(BIB_PANEL_EVENT.focusSearch);
      });
    }
    const save = (): void => {
      if (win.isDestroyed()) return;
      const b = win.getBounds();
      this.#remember({ x: b.x, y: b.y, width: b.width, height: b.height });
    };
    win.on('move', save);
    win.on('resize', save);
    win.on('closed', () => {
      if (this.#panels.get(record.id) === win) {
        this.#panels.delete(record.id);
        this.#served.delete(record.id);
      }
    });
    record.win.once('closed', () => {
      if (!win.isDestroyed()) win.destroy();
    });
    void win.loadURL(`${APP_ORIGIN}/${BIB_PANEL_PAGE}`);
    return win;
  }

  hide(record: WindowRecord): void {
    const w = this.of(record);
    if (w) {
      this.#giveBack(record, w);
      w.close();
    }
  }

  /** What the project window's document loads: the command the panel starts with follows it. */
  setFacts(record: WindowRecord, facts: DocFacts): void {
    const before = this.#facts.get(record.id)?.packages.join(',');
    this.#facts.set(record.id, facts);
    const w = this.of(record);
    if (w && before !== facts.packages.join(',')) w.webContents.send(BIB_PANEL_EVENT.state, this.#state(record));
  }

  // ---------------------------------------------------------------- internals

  #fromSender(contents: WebContents, frameUrl: string | undefined): { parent: WindowRecord; win: BrowserWindow } | null {
    if (frameUrl !== `${APP_ORIGIN}/${BIB_PANEL_PAGE}`) return null;
    for (const [id, win] of this.#panels) {
      if (win.isDestroyed() || win.webContents !== contents) continue;
      const parent = this.#o.windows.all().find((r) => r.id === id);
      return parent ? { parent, win } : null;
    }
    return null;
  }

  #state(parent: WindowRecord): BibPanelState {
    const packages = this.#facts.get(parent.id)?.packages ?? [];
    return {
      dark: nativeTheme.shouldUseDarkColors,
      canInsert: parent.project != null,
      mac: process.platform === 'darwin',
      command: defaultCite(this.#o.settings.get().bibPanel?.command, packages),
      packages: [...packages],
    };
  }

  async #data(parent: WindowRecord): Promise<BibPanelData> {
    // the document may name other files by now: the project window asks main again, and the
    // source says so (onChanged) if that changes anything
    this.#o.windows.send(parent, 'bib-names-wanted', null);
    const data = await this.#o.source.data(parent);
    const keys = new Set<string>();
    for (const p of data.bibs) for (let i = 0; i < p.count; i++) keys.add(rowOf(p, i).key);
    this.#served.set(parent.id, keys);
    return data;
  }

  #insert(parent: WindowRecord, win: BrowserWindow, raw: unknown, command: unknown): void {
    if (!Array.isArray(raw) || typeof command !== 'string' || !CITE_CHOICES.some((c) => c.command === command)) return;
    const served = this.#served.get(parent.id);
    if (!served) return;
    const keys = [...new Set(raw.slice(0, MAX_CITE_KEYS).filter((k): k is string => typeof k === 'string' && served.has(k)))];
    if (keys.length === 0) return;
    this.#o.windows.send(parent, 'cite', { keys, command });
    this.#giveBack(parent, win);
  }

  /** The keyboard goes back to the project window (after an Insert, Escape, a close). */
  #giveBack(parent: WindowRecord, win: BrowserWindow): void {
    if (win.isDestroyed()) return;
    const had = win.isFocused();
    win.setFocusable(false);
    if (had && !parent.win.isDestroyed() && !this.#o.windows.headless) parent.win.focus();
  }

  #remember(patch: Partial<NonNullable<ReturnType<UserSettingsStore['get']>['bibPanel']>>): void {
    // positions come in bursts while the window is dragged: write once it rests
    const apply = (): void => {
      void this.#o.settings.update((x) => {
        x.bibPanel = { ...(x.bibPanel ?? {}), ...patch };
      });
    };
    if ('x' in patch || 'width' in patch) {
      if (this.#saveTimer) clearTimeout(this.#saveTimer);
      this.#saveTimer = setTimeout(apply, 400);
    } else apply();
  }

  #pushAll(): void {
    for (const [id, win] of this.#panels) {
      const parent = this.#o.windows.all().find((r) => r.id === id);
      if (parent && !win.isDestroyed()) win.webContents.send(BIB_PANEL_EVENT.state, this.#state(parent));
    }
  }
}
