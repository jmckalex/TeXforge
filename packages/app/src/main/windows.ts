/**
 * Windows: one per project (docs/01 §1). Each is a sandboxed, context-isolated renderer with no
 * Node, served from texforge://app (docs/11 §3). Main remembers which project each window has;
 * the renderer never names a root, it only names files inside its own project.
 */

import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { BrowserWindow, nativeTheme, type WebContents } from 'electron';

import { APP_ORIGIN, EVENT, type AppEvents, type OutsideScope, type ProjectInfo } from '../shared/api.ts';
import type { FileId } from '@texforge/protocol';
import type { CoreHost } from './core-host.ts';
import { headlessDialogs } from './launch.ts';
import { atomicWrite, projectLinks, readWhole, stampOf } from './files.ts';
import { isWithin, resolveInside, resolveRoot, setLinkPolicy, toFileId } from './paths.ts';
import { loadProject } from './project.ts';
import { PROJECT_FILE, setWrapModeInToml } from './project-settings.ts';
import { rendererView, type UserSettings, type UserSettingsStore } from './settings.ts';
import { ProjectWatcher } from './watch.ts';
import { ask, pickOpen } from './prompt.ts';
import { askToAllowPrograms, programGrants } from './programs.ts';
import { askToAllowOutside, OutsideGrants } from './outside.ts';
import type { GrantStore } from '@texforge/texdist';

export interface WindowRecord {
  id: number;
  win: BrowserWindow;
  project: ProjectInfo | null;
  dirty: boolean;
  /** The user has answered the close prompt (or there was nothing to ask). */
  mayClose: boolean;
  /** Changes made to the project folder by other programs. */
  watcher: ProjectWatcher | null;
  /** Paths the user chose in this window's *Export PDF* dialog (and only these may be revealed). */
  exports: Set<string>;
}

export interface WindowManagerOptions {
  preload: string;
  headless: boolean;
  settings: UserSettingsStore;
  core: CoreHost;
  devTools: boolean;
  /** Projects allowed to run programs (programs.ts); by default beside the user settings file. */
  grants?: GrantStore;
  /** Files outside each project it may read (outside.ts); by default beside the user settings file. */
  outside?: OutsideGrants;
}

export class WindowManager {
  readonly #o: WindowManagerOptions;
  readonly #records = new Map<number, WindowRecord>();
  #quitting = false;
  readonly #changed = new Set<() => void>();
  /** Whether dialogs the app raises on its own (close, main file, trust, links) may be shown. */
  readonly prompts: boolean;
  /** Projects allowed to run programs: main's store, outside every project (programs.ts). */
  readonly grants: GrantStore;
  /** What each project may read outside its folder: main's store, outside every project (outside.ts). */
  readonly outside: OutsideGrants;
  /** The user setting `outsideFiles`: `allow` sends `outside: 'any'`, `ask` the grants. */
  #outsideMode: 'allow' | 'ask' = 'allow';

  constructor(options: WindowManagerOptions) {
    this.#o = options;
    this.prompts = !options.headless || headlessDialogs(process.env);
    this.grants = options.grants ?? programGrants(options.settings.file);
    this.outside = options.outside ?? new OutsideGrants(path.dirname(options.settings.file));
    // Settings apply at once (docs/11 §4): the interface's theme here, the rest in each window.
    this.#applyTheme(options.settings.get());
    this.#outsideMode = options.settings.get().outsideFiles;
    setLinkPolicy(this.#outsideMode === 'ask' ? 'confine' : 'follow');
    options.settings.onChange((s) => {
      this.#applyTheme(s);
      if (s.outsideFiles !== this.#outsideMode) {
        // Files outside the project: every project gets the new build settings (its session is
        // re-opened), the path check its new link policy, the side bar a new listing.
        this.#outsideMode = s.outsideFiles;
        setLinkPolicy(s.outsideFiles === 'ask' ? 'confine' : 'follow');
        for (const r of this.all()) {
          if (!r.project) continue;
          r.watcher?.relink();
          void this.refreshProject(r).then(() => this.send(r, 'files-changed', { paths: [], listing: true })).catch((err) => console.error(err));
        }
      }
      this.broadcast('settings', rendererView(s));
      this.#emitChanged();
    });
    options.settings.watch();
  }

  get headless(): boolean {
    return this.#o.headless;
  }

  /** Called when what the menu shows may have changed: recent projects, a project's settings, focus. */
  onChanged(fn: () => void): void {
    this.#changed.add(fn);
  }

  #emitChanged(): void {
    for (const fn of this.#changed) fn();
  }

  #applyTheme(s: Readonly<UserSettings>): void {
    // Chromium's prefers-color-scheme follows this, so the stylesheets need nothing else.
    nativeTheme.themeSource = s.ui.theme;
  }

  all(): WindowRecord[] {
    return [...this.#records.values()];
  }

  /** The window whose renderer sent an IPC message; only our own top frame counts. */
  fromSender(contents: WebContents, frameUrl: string | undefined): WindowRecord | null {
    if (!frameUrl || !frameUrl.startsWith(`${APP_ORIGIN}/`)) return null;
    const win = BrowserWindow.fromWebContents(contents);
    return win ? (this.#records.get(win.id) ?? null) : null;
  }

  focused(): WindowRecord | null {
    const win = BrowserWindow.getFocusedWindow();
    return win ? (this.#records.get(win.id) ?? null) : (this.all()[0] ?? null);
  }

  send<K extends keyof AppEvents>(record: WindowRecord, event: K, payload: AppEvents[K]): void {
    if (!record.win.isDestroyed()) record.win.webContents.send(EVENT.app, event, payload);
  }

  broadcast<K extends keyof AppEvents>(event: K, payload: AppEvents[K]): void {
    for (const r of this.#records.values()) this.send(r, event, payload);
  }

  setQuitting(q: boolean): void {
    this.#quitting = q;
  }

  create(): WindowRecord {
    const saved = this.#o.settings.get().window;
    const offset = this.#records.size * 24;
    const win = new BrowserWindow({
      width: saved.width,
      height: saved.height,
      ...(saved.x !== undefined && saved.y !== undefined ? { x: saved.x + offset, y: saved.y + offset } : {}),
      minWidth: 640,
      minHeight: 400,
      show: false,
      title: 'TeXforge',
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
        spellcheck: false, // would download dictionaries; spelling is a later feature
        navigateOnDragDrop: false,
        safeDialogs: true,
        devTools: this.#o.devTools,
        // A hidden window must still lay out, paint and run timers at full speed.
        backgroundThrottling: !this.#o.headless,
      },
    });
    const record: WindowRecord = { id: win.id, win, project: null, dirty: false, mayClose: false, watcher: null, exports: new Set() };
    this.#records.set(win.id, record);

    if (!this.#o.headless) {
      win.once('ready-to-show', () => {
        if (saved.maximized && this.#records.size === 1) win.maximize();
        win.show();
      });
    }
    // The core may have reported its state before this window existed.
    win.webContents.on('did-finish-load', () => this.send(record, 'core-state', this.#o.core.state));
    win.on('close', (e) => this.#onClose(record, e));
    win.on('closed', () => {
      record.watcher?.stop();
      this.#records.delete(record.id);
      this.#o.core.disconnect(record.id);
      this.#emitChanged();
    });
    win.on('focus', () => this.#emitChanged());
    void win.loadURL(`${APP_ORIGIN}/index.html`);
    return record;
  }

  /**
   * Open a folder: focus the window that already has it, else use `target` if it has no
   * project, else a new window.
   */
  async openFolder(folder: string, target: WindowRecord | null): Promise<WindowRecord | null> {
    let info: ProjectInfo;
    try {
      const root = await resolveRoot(folder);
      const existing = this.all().find((r) => r.project?.root === root);
      if (existing) {
        if (!this.#o.headless) existing.win.show();
        existing.win.focus();
        return existing;
      }
      info = await loadProject(root, {
        programs: (r) => this.grants.isGranted(r),
        outside: (r) => this.#outsideFor(r),
        ask: (candidates) => this.#askMain(target, folder, candidates),
        remembered: (r) => this.#o.settings.mainFor(r),
        remember: (r, main) => this.#o.settings.rememberMain(r, main),
      });
    } catch (err) {
      await this.#message(target, 'error', `Cannot open ${folder}`, (err as Error).message);
      return null;
    }
    const record = target && !target.project && !target.win.isDestroyed() ? target : this.create();
    record.project = info;
    record.win.setTitle(`${info.name} — TeXforge`);
    if (process.platform === 'darwin') record.win.setRepresentedFilename(info.root);
    this.#watch(record);
    await this.#o.settings.addRecent(info.root);
    this.send(record, 'project', info);
    return record;
  }

  /**
   * File → Open File…: a file of a project already open goes to that window's editor; any other
   * file opens its folder as a project (in `target` if it has none) and then the file.
   */
  async openFile(file: string, target: WindowRecord | null): Promise<void> {
    let real: string;
    try {
      if (!path.isAbsolute(file)) throw new Error('not an absolute path');
      real = await realpath(file);
      if (!(await stat(real)).isFile()) throw new Error('not a file');
    } catch (err) {
      await this.#message(target, 'error', `Cannot open ${file}`, (err as Error).message);
      return;
    }
    let record = this.all().find((r) => r.project && isWithin(r.project.root, real)) ?? null;
    if (!record) record = await this.openFolder(path.dirname(real), target);
    if (!record?.project) return;
    if (!this.#o.headless) record.win.show();
    record.win.focus();
    this.send(record, 'open-file', toFileId(record.project.root, real));
  }

  async pickFile(target: WindowRecord | null): Promise<void> {
    const options = {
      title: 'Open File',
      properties: ['openFile' as const],
      filters: [
        { name: 'TeX and related files', extensions: ['tex', 'ltx', 'sty', 'cls', 'bib', 'dtx', 'ins', 'toml', 'txt', 'md'] },
        { name: 'All files', extensions: ['*'] },
      ],
    };
    const file = await pickOpen(this.#o.headless, 'open-file', target?.win ?? null, options);
    if (file) await this.openFile(file, target);
  }

  /** The window's project folder is watched for changes made by other programs. */
  #watch(record: WindowRecord): void {
    record.watcher?.stop();
    const root = record.project!.root;
    record.watcher = new ProjectWatcher(root, (changes) => {
      if (record.win.isDestroyed() || record.project?.root !== root) return;
      if (changes.settings) void this.refreshProject(record).catch((err) => console.error(err));
      this.send(record, 'files-changed', { paths: changes.paths, listing: changes.listing });
    }, { links: () => projectLinks(root) });
    record.watcher.start();
  }

  /**
   * Project → Allow Programs…, or the notice's button: ask the user (main's own dialog), keep the
   * grant, and give the window the new build settings (its session is reopened with them).
   */
  async allowPrograms(record: WindowRecord): Promise<boolean> {
    const p = record.project;
    if (!p || !this.prompts || record.win.isDestroyed()) return false;
    const allowed = await askToAllowPrograms(this.grants, this.#o.headless, record.win, p);
    if (allowed && !p.build.nativePrograms) await this.refreshProject(record);
    return allowed;
  }

  /** Project → Stop Allowing Programs: forget the grant; the session is reopened without it. */
  async stopPrograms(record: WindowRecord): Promise<void> {
    const p = record.project;
    if (!p) return;
    this.grants.revoke(p.root);
    await this.refreshProject(record);
  }

  /**
   * The notice's Allow This File / Allow Its Folder…: ask the user (main's own dialog, outside.ts),
   * keep the grant, and give the window the new build settings (its session is reopened with them).
   */
  async allowOutside(record: WindowRecord, asked: string, scope: OutsideScope): Promise<boolean> {
    const p = record.project;
    if (!p || !this.prompts || record.win.isDestroyed()) return false;
    const before = this.outside.paths(p.root).join('\n');
    const allowed = await askToAllowOutside(this.outside, this.#o.headless, record.win, p, asked, scope);
    if (this.outside.paths(p.root).join('\n') !== before) await this.refreshProject(record);
    return allowed;
  }

  /** Project → Files Outside the Project…, Remove: forget the grant; the session is reopened without it. */
  async removeOutside(record: WindowRecord, p: string): Promise<boolean> {
    if (!record.project) return false;
    const removed = this.outside.remove(record.project.root, p);
    if (removed) await this.refreshProject(record);
    return removed;
  }

  /** `BuildSettings.outside` for a project: anything (`allow`, the default) or its grants (`ask`). */
  #outsideFor(root: string): string[] | 'any' {
    return this.#outsideMode === 'allow' ? 'any' : this.outside.paths(root);
  }

  /** Re-read the project's settings (after a grant, or `.texforge.toml` edited) and tell its window. */
  async refreshProject(record: WindowRecord): Promise<void> {
    if (!record.project) return;
    const info = await loadProject(record.project.root, { programs: (root) => this.grants.isGranted(root), outside: (root) => this.#outsideFor(root) });
    // Keep the main file the user already has; only settings change.
    record.project = { ...info, main: record.project.main ?? info.main, mainSource: record.project.mainSource };
    this.send(record, 'project', record.project);
    this.#emitChanged();
  }

  /** Project → Wrap Mode: the one key in `.texforge.toml`, then the window's settings again. */
  async setWrapMode(record: WindowRecord, mode: 'fill' | 'sentence' | 'off'): Promise<void> {
    const root = record.project?.root;
    if (!root) return;
    try {
      const text = setWrapModeInToml((await readWhole(root, PROJECT_FILE)) ?? '', mode);
      const abs = await resolveInside(root, PROJECT_FILE, { allowMissing: true });
      await atomicWrite(abs, new TextEncoder().encode(text));
      record.watcher?.ownWrite(PROJECT_FILE, stampOf(await stat(abs)));
    } catch (err) {
      await this.#message(record, 'error', 'The wrap mode was not changed', (err as Error).message);
      return;
    }
    await this.refreshProject(record);
  }

  async pickFolder(target: WindowRecord | null): Promise<void> {
    const options = { title: 'Open Folder', properties: ['openDirectory' as const, 'createDirectory' as const] };
    const folder = await pickOpen(this.#o.headless, 'open-folder', target?.win ?? null, options);
    if (folder) await this.openFolder(folder, target);
  }

  async #askMain(target: WindowRecord | null, folder: string, candidates: FileId[]): Promise<FileId | null> {
    if (!this.prompts || candidates.length > 8) return null;
    const buttons = [...candidates, 'Choose for me'];
    const opts = {
      type: 'question' as const,
      message: `Which file is the main file of ${path.basename(folder)}?`,
      detail: 'Several files could be the main file. Set [project] main in .texforge.toml to skip this question.',
      buttons,
      cancelId: buttons.length - 1,
      defaultId: 0,
    };
    const response = await ask(this.#o.headless, 'main-file', target?.win ?? null, opts);
    return candidates[response] ?? null;
  }

  async #message(target: WindowRecord | null, type: 'error' | 'info', message: string, detail: string): Promise<void> {
    if (!this.prompts) {
      console.error(`${message}: ${detail}`);
      return;
    }
    await ask(this.#o.headless, 'message', target?.win ?? null, { type, message, detail, buttons: ['OK'], defaultId: 0, cancelId: 0 });
  }

  /** Ask before closing a window with unsaved changes. */
  #onClose(record: WindowRecord, e: Electron.Event): void {
    this.#saveBounds(record);
    if (!record.dirty || record.mayClose || !this.prompts) return;
    e.preventDefault();
    const wasQuitting = this.#quitting;
    this.#quitting = false;
    void ask(this.#o.headless, 'close', record.win, {
      type: 'warning',
      message: 'Save changes before closing?',
      detail: 'Your changes will be lost if you do not save them.',
      buttons: ['Save', 'Cancel', 'Don’t Save'],
      defaultId: 0,
      cancelId: 1,
    }).then((response) => {
      if (response === 1) return;
      if (response === 2) {
        record.mayClose = true;
        record.win.close();
        if (wasQuitting) this.#afterClose(() => this.#requestQuit());
        return;
      }
      this.#pendingQuitAfterSave = wasQuitting;
      this.send(record, 'save-and-close', null);
    });
  }

  #pendingQuitAfterSave = false;
  #requestQuit: () => void = () => undefined;

  onQuitRequest(fn: () => void): void {
    this.#requestQuit = fn;
  }

  /** The renderer saved everything after the close prompt. */
  closeAfterSave(record: WindowRecord): void {
    record.mayClose = true;
    record.win.close();
    if (this.#pendingQuitAfterSave) {
      this.#pendingQuitAfterSave = false;
      this.#afterClose(() => this.#requestQuit());
    }
  }

  #afterClose(fn: () => void): void {
    setTimeout(fn, 0);
  }

  #saveBounds(record: WindowRecord): void {
    if (record.win.isDestroyed() || this.#o.headless) return;
    const maximized = record.win.isMaximized();
    const b = record.win.getNormalBounds();
    void this.#o.settings.update((s) => {
      s.window = { width: b.width, height: b.height, x: b.x, y: b.y, maximized };
    });
  }
}
