/**
 * The math symbol palette (docs/11 §5b): a child window of a project window, beside it, above
 * it, that never takes the keyboard focus, so that a click on a symbol inserts it at the
 * editor's cursor and typing simply goes on. Modelled on Folio's LaTeX symbol window.
 *
 * Security (docs/11 §3): sandboxed and context-isolated like the project window, with its own
 * minimal preload (preload/palette-preload.ts), served from texforge://app under the same CSP.
 * Its IPC is checked against the palette windows themselves, and main accepts nothing from it
 * but the id of a table entry, which it looks up in shared/symbols.ts: the project window is
 * told the id, never text.
 *
 * Follows the interface's appearance (nativeTheme), closes with its project window, and
 * remembers where it was, its tab and the symbols used last (settings.json `palette`).
 */

import path from 'node:path';

import { BrowserWindow, ipcMain, nativeTheme, screen, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';

import { APP_ORIGIN } from '../shared/api.ts';
import type { DocFacts } from '../shared/commands-api.ts';
import { PALETTE_EVENT, PALETTE_INVOKE, PALETTE_PAGE, PALETTE_SEND, type PaletteState } from '../shared/palette-api.ts';
import { SYMBOL_TABS, symbolById } from '../shared/symbols.ts';
import type { UserSettingsStore } from './settings.ts';
import type { WindowManager, WindowRecord } from './windows.ts';
import { windowIcon } from './linux-icon.ts';

const WIDTH = 520;
const HEIGHT = 580;
const RECENT = 16;

export interface PaletteOptions {
  windows: WindowManager;
  settings: UserSettingsStore;
  /** Absolute path of out/palette-preload.cjs. */
  preload: string;
  devTools: boolean;
}

export class PaletteManager {
  readonly #o: PaletteOptions;
  /** Project window id → its palette. */
  readonly #palettes = new Map<number, BrowserWindow>();
  readonly #facts = new Map<number, DocFacts>();
  #saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: PaletteOptions) {
    this.#o = options;
    const handle = (channel: string, fn: (parent: WindowRecord, win: BrowserWindow, ...args: unknown[]) => unknown): void => {
      ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
        const who = this.#fromSender(event.sender, event.senderFrame?.url);
        if (!who) throw new Error('refused: not a TeXforge symbol palette');
        return fn(who.parent, who.win, ...args);
      });
    };
    const on = (channel: string, fn: (parent: WindowRecord, win: BrowserWindow, ...args: unknown[]) => void): void => {
      ipcMain.on(channel, (event: IpcMainEvent, ...args: unknown[]) => {
        const who = this.#fromSender(event.sender, event.senderFrame?.url);
        if (who) fn(who.parent, who.win, ...args);
      });
    };
    handle(PALETTE_INVOKE.state, (parent) => this.#state(parent));
    on(PALETTE_SEND.insert, (parent, win, id) => this.#insert(parent, win, id, false));
    on(PALETTE_SEND.addPackage, (parent, win, id) => this.#insert(parent, win, id, true));
    on(PALETTE_SEND.setTab, (_parent, _win, tab) => {
      if (typeof tab === 'string' && SYMBOL_TABS.some((t) => t.id === tab)) this.#remember({ tab });
    });
    on(PALETTE_SEND.searchFocus, (parent, win, wants) => {
      if (wants === true) {
        win.setFocusable(true);
        win.focus();
      } else this.#giveBack(parent, win);
    });
    on(PALETTE_SEND.close, (parent) => this.hide(parent));
    nativeTheme.on('updated', () => this.#pushAll());
    options.settings.onChange(() => this.#pushAll());
  }

  /** The palette window of a project window, if open. */
  of(record: WindowRecord): BrowserWindow | null {
    const w = this.#palettes.get(record.id);
    return w && !w.isDestroyed() ? w : null;
  }

  isOpen(record: WindowRecord): boolean {
    return this.of(record) !== null;
  }

  /** Open it if closed, close it if open (Insert → Math Symbols…, the toolbar's Σ). */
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
    const saved = this.#o.settings.get().palette ?? {};
    const parentBounds = record.win.getBounds();
    const area = screen.getDisplayMatching(parentBounds).workArea;
    const width = saved.width ?? WIDTH;
    const height = saved.height ?? HEIGHT;
    let x = saved.x ?? parentBounds.x + parentBounds.width + 8;
    let y = saved.y ?? parentBounds.y + 60;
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
      minWidth: 360,
      minHeight: 320,
      show: false,
      focusable: false,
      alwaysOnTop: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      title: 'Math Symbols',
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
    this.#palettes.set(record.id, win);
    if (!this.#o.windows.headless) win.once('ready-to-show', () => win.showInactive());
    const save = (): void => {
      if (win.isDestroyed()) return;
      const b = win.getBounds();
      this.#remember({ x: b.x, y: b.y, width: b.width, height: b.height });
    };
    // 'move' and 'resize' (not 'moved'/'resized', which macOS sends only at the end of a drag by
    // hand): every change of place is remembered, 400 ms after the last (#remember)
    win.on('move', save);
    win.on('resize', save);
    win.on('closed', () => {
      if (this.#palettes.get(record.id) === win) this.#palettes.delete(record.id);
    });
    record.win.once('closed', () => {
      if (!win.isDestroyed()) win.destroy();
    });
    void win.loadURL(`${APP_ORIGIN}/${PALETTE_PAGE}`);
    return win;
  }

  hide(record: WindowRecord): void {
    const w = this.of(record);
    if (w) w.close();
  }

  /** What the project window's document loads, for the palette's package notes. */
  setFacts(record: WindowRecord, facts: DocFacts): void {
    this.#facts.set(record.id, facts);
    const w = this.of(record);
    if (w) w.webContents.send(PALETTE_EVENT.state, this.#state(record));
  }

  // ---------------------------------------------------------------- internals

  #fromSender(contents: WebContents, frameUrl: string | undefined): { parent: WindowRecord; win: BrowserWindow } | null {
    if (frameUrl !== `${APP_ORIGIN}/${PALETTE_PAGE}`) return null;
    for (const [id, win] of this.#palettes) {
      if (win.isDestroyed() || win.webContents !== contents) continue;
      const parent = this.#o.windows.all().find((r) => r.id === id);
      return parent ? { parent, win } : null;
    }
    return null;
  }

  #state(parent: WindowRecord): PaletteState {
    const s = this.#o.settings.get().palette ?? {};
    return {
      dark: nativeTheme.shouldUseDarkColors,
      packages: this.#facts.get(parent.id)?.packages ?? [],
      recent: s.recent ?? [],
      tab: s.tab && SYMBOL_TABS.some((t) => t.id === s.tab) ? s.tab : 'greek',
      canInsert: parent.project != null,
      mac: process.platform === 'darwin',
    };
  }

  #insert(parent: WindowRecord, win: BrowserWindow, id: unknown, addPackage: boolean): void {
    if (typeof id !== 'string') return;
    const sym = symbolById(id);
    if (!sym) return;
    if (addPackage && !sym.package) return;
    if (!addPackage) {
      const recent = [id, ...(this.#o.settings.get().palette?.recent ?? []).filter((r) => r !== id)].slice(0, RECENT);
      this.#remember({ recent });
    }
    this.#o.windows.send(parent, 'symbol', addPackage ? { id, addPackage: true } : { id });
    this.#giveBack(parent, win);
  }

  /** The keyboard goes back to the project window (after a search, a click). */
  #giveBack(parent: WindowRecord, win: BrowserWindow): void {
    if (!win.isDestroyed() && win.isFocused()) {
      win.setFocusable(false);
      if (!parent.win.isDestroyed() && !this.#o.windows.headless) parent.win.focus();
    } else if (!win.isDestroyed()) win.setFocusable(false);
  }

  #remember(patch: Partial<NonNullable<ReturnType<UserSettingsStore['get']>['palette']>>): void {
    // positions come in bursts while the window is dragged: write once it rests
    const apply = (): void => {
      void this.#o.settings.update((x) => {
        x.palette = { ...(x.palette ?? {}), ...patch };
      });
    };
    if ('x' in patch || 'width' in patch) {
      if (this.#saveTimer) clearTimeout(this.#saveTimer);
      this.#saveTimer = setTimeout(apply, 400);
    } else apply();
  }

  #pushAll(): void {
    for (const [id, win] of this.#palettes) {
      const parent = this.#o.windows.all().find((r) => r.id === id);
      if (parent && !win.isDestroyed()) win.webContents.send(PALETTE_EVENT.state, this.#state(parent));
    }
  }
}

export const PALETTE_PRELOAD = (dir: string): string => path.join(dir, 'palette-preload.cjs');
