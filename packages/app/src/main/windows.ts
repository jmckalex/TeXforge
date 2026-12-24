/**
 * Windows: one per project (docs/01 §1). Each is a sandboxed, context-isolated renderer with no
 * Node, served from texforge://app (docs/11 §3). Main remembers which project each window has;
 * the renderer never names a root, it only names files inside its own project.
 */

import { access, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { app, BrowserWindow, nativeTheme, shell, type WebContents } from 'electron';

import { APP_ORIGIN, EVENT, type AppEvents, type FileOpNote, type FileOpResult, type FileStamp, type OutsideScope, type ProjectInfo, type RunSwitch, type SaveAsResult } from '../shared/api.ts';
import { isUnder, movedPath } from '../shared/file-names.ts';
import type { FileId } from '@texforge/protocol';
import type { CoreHost } from './core-host.ts';
import { headlessDialogs } from './launch.ts';
import { FileOpRefused, folderTrash, followRenameInProjectFile, makeFolder, projectEntry, projectFolder, renameEntry, shownEntry, trashEntry } from './file-ops.ts';
import { atomicWrite, projectLinks, readHead, readWhole, stampOf } from './files.ts';
import { engineScanner } from './engine-scan.ts';
import { documentEngine } from './main-file.ts';
import { isWithin, PathRefused, resolveInside, resolveRoot, setLinkPolicy, toFileId } from './paths.ts';
import { loadProject } from './project.ts';
import { isTexSource } from '../shared/standalone.ts';
import { PROJECT_FILE, setWrapModeInToml } from './project-settings.ts';
import { TomlEditRefused } from './toml-edit.ts';
import { appearanceOf, rendererView, type UserSettings, type UserSettingsStore } from './settings.ts';
import type { ThemeStore } from './themes/store.ts';
import { ProjectWatcher } from './watch.ts';
import { ask, pickOpen, pickSave } from './prompt.ts';
import { askToAllowPrograms, programGrants } from './programs.ts';
import { askToAllowOutside, OutsideGrants } from './outside.ts';
import { RunEngineStore } from './run-engines.ts';
import { saveAs } from './save-as.ts';
import type { GrantStore } from '@texforge/texdist';
import { windowIcon } from './linux-icon.ts';

/** Headless (no Finder in tests): what Reveal in Finder was asked for, as a pasted image's is (assist/index.ts). */
interface Seams {
  texforgeRevealed?: string[];
}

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
  /** The colour themes (main/themes/): one installed or removed may change the windows' light or dark. */
  themes?: Pick<ThemeStore, 'onChange'> | null;
}

export class WindowManager {
  readonly #o: WindowManagerOptions;
  readonly #records = new Map<number, WindowRecord>();
  /** Folders being opened (by root), for a second request that comes before the first is done. */
  readonly #opening = new Map<string, Promise<WindowRecord | null>>();
  #quitting = false;
  readonly #changed = new Set<() => void>();
  /** Whether dialogs the app raises on its own (close, main file, trust, links) may be shown. */
  readonly prompts: boolean;
  /** Projects allowed to run programs: main's store, outside every project (programs.ts). */
  readonly grants: GrantStore;
  /** What each project may read outside its folder: main's store, outside every project (outside.ts). */
  readonly outside: OutsideGrants;
  /** Engines earlier runs of each project's documents asked for (run-engines.ts), beside the user settings file. */
  readonly runEngines: RunEngineStore;
  /** The user setting `outsideFiles`: `allow` sends `outside: 'any'`, `ask` the grants. */
  #outsideMode: 'allow' | 'ask' = 'allow';
  /** The user setting `tikzFigures`, as the open projects' build settings have it. */
  #tikzFigures = true;

  constructor(options: WindowManagerOptions) {
    this.#o = options;
    this.prompts = !options.headless || headlessDialogs(process.env);
    this.grants = options.grants ?? programGrants(options.settings.file);
    this.outside = options.outside ?? new OutsideGrants(path.dirname(options.settings.file));
    this.runEngines = new RunEngineStore(path.dirname(options.settings.file));
    // Settings apply at once (docs/11 §4): the interface's theme here, the rest in each window.
    this.#applyTheme(options.settings.get());
    this.#outsideMode = options.settings.get().outsideFiles;
    this.#tikzFigures = options.settings.get().tikzFigures;
    setLinkPolicy(this.#outsideMode === 'ask' ? 'confine' : 'follow');
    options.settings.onChange((s) => {
      this.#applyTheme(s);
      if (s.tikzFigures !== this.#tikzFigures) {
        // TikZ's figures saved or not: every project gets the new build settings.
        this.#tikzFigures = s.tikzFigures;
        for (const r of this.all()) if (r.project) void this.refreshProject(r).catch((err) => console.error(err));
      }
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
    // a colour theme installed or removed: the one in use may be gone now, or there at last
    options.themes?.onChange(() => {
      const s = options.settings.get();
      this.#applyTheme(s);
      this.broadcast('settings', rendererView(s));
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
    // Chromium's prefers-color-scheme follows this, so the stylesheets need nothing else. While a
    // colour theme is in use, its light or dark stands for ui.theme.
    nativeTheme.themeSource = appearanceOf(s);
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
      ...windowIcon(), // Linux: TeXforge's icon (linux-icon.ts)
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
    // A reloaded page starts with no session: the old page's go (it had one per document it kept).
    win.webContents.on('did-navigate', () => this.#o.core.disconnect(record.id));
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
    let root: string;
    try {
      root = await resolveRoot(folder);
    } catch (err) {
      await this.#message(target, 'error', `Cannot open ${folder}`, (err as Error).message);
      return null;
    }
    const existing = this.all().find((r) => r.project?.root === root);
    if (existing) {
      if (!this.#o.headless) existing.win.show();
      existing.win.focus();
      return existing;
    }
    // The same folder asked for while it is being opened (Open Folder, then one of its files at
    // once, from the Finder or Open File): the second request gets the first one's window. Without
    // this the second found `target` taken and opened a second window on the same project, with
    // its own sessions in the core (seen in the memory runs: +350 MB window, +450 MB core).
    const opening = this.#opening.get(root);
    if (opening) {
      const record = await opening;
      if (record && !record.win.isDestroyed()) {
        if (!this.#o.headless) record.win.show();
        record.win.focus();
      }
      return record;
    }
    const open = this.#openRoot(root, folder, target);
    this.#opening.set(root, open);
    try {
      return await open;
    } finally {
      this.#opening.delete(root);
    }
  }

  async #openRoot(root: string, folder: string, target: WindowRecord | null): Promise<WindowRecord | null> {
    let info: ProjectInfo;
    try {
      info = await loadProject(root, {
        programs: (r) => this.grants.isGranted(r),
        outside: (r) => this.#outsideFor(r),
        figures: () => this.#o.settings.get().tikzFigures,
        remembered: (r) => this.#o.settings.mainFor(r),
        runEngines: (r) => this.runEngines.get(r),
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
    this.#o.core.allow(record.id, info.build.nativePrograms === true);
    this.send(record, 'project', info);
    return record;
  }

  /**
   * File → Open File… and an assistant's open_in_app: a file of a project already open goes to
   * that window's editor; any other file opens its project (`root` if the file is inside it, else
   * the file's folder; in `target` if it has none) and then the file, at `line` if given.
   */
  async openFile(file: string, target: WindowRecord | null, at: { line?: number | null; root?: string | null } = {}): Promise<void> {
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
    if (!record) record = await this.openFolder(at.root && isWithin(at.root, real) ? at.root : path.dirname(real), target);
    if (!record?.project) return;
    if (!this.#o.headless) record.win.show();
    record.win.focus();
    if (at.line) this.send(record, 'reveal-file', { file: toFileId(record.project.root, real), line: at.line });
    else this.send(record, 'open-file', toFileId(record.project.root, real));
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

  /**
   * File → New File…: a file named in a save panel (in the project's folder, or Documents in a
   * window without a project), made empty and opened as File → Open File… opens one. A file that
   * is there already is opened, never replaced (the panel's Replace included).
   */
  async newFile(target: WindowRecord | null, inFolder?: string): Promise<void> {
    const folder = inFolder ?? target?.project?.root ?? app.getPath('documents');
    let name = 'untitled.tex';
    for (let n = 2; n < 100 && (await access(path.join(folder, name)).then(() => true, () => false)); n++) name = `untitled ${n}.tex`;
    const file = await pickSave(this.#o.headless, 'new-file', target?.win ?? null, {
      title: 'New File',
      buttonLabel: 'Create',
      defaultPath: path.join(folder, name),
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (!file) return;
    if (!path.isAbsolute(file)) {
      await this.#message(target, 'error', `Cannot create ${file}`, 'not an absolute path');
      return;
    }
    try {
      await writeFile(file, '', { flag: 'wx' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        await this.#message(target, 'error', `Cannot create ${path.basename(file)}`, (err as Error).message);
        return;
      }
    }
    await this.openFile(file, target);
  }

  /**
   * File → Save As… (save-as.ts): the tab's text to a file named in main's save panel. A file of
   * the project: the window follows it (the answer says where). A file outside: opened as File →
   * Open File… opens one (its folder's project, in a window of its own unless a window has it),
   * while this window keeps the file it had. Either way the new file's project goes to the top of
   * File → Open Recent.
   */
  async saveAs(record: WindowRecord, raw: unknown): Promise<SaveAsResult> {
    const p = record.project;
    if (!p) return { ok: false, reason: 'refused', message: 'This window has no project.' };
    const result = await saveAs({ root: p.root, pick: (panel) => pickSave(this.#o.headless, 'save-as', record.win, panel), ownWrite: (file, stamp) => record.watcher?.ownWrite(file, stamp) }, raw);
    if (!result.ok) return result;
    let root: string | undefined = p.root;
    if (result.where === 'project') {
      // the project's settings written over: they apply at once, as after File → Save
      if (result.path === PROJECT_FILE) await this.refreshProject(record).catch((err) => console.error(err));
    } else {
      await this.openFile(result.path, null);
      root = this.all().find((r) => r.project && isWithin(r.project.root, result.path))?.project?.root;
    }
    if (root && this.#o.settings.get().recentProjects[0] !== root) await this.#o.settings.addRecent(root);
    return result;
  }

  /**
   * The file list's Rename (renderer/sidebar.ts): the entry is renamed in its folder (file-ops.ts
   * checks the name and the place), and main follows: its watcher takes the events as the app's
   * own, the document it typesets and the one it remembers for the project take the new name, and
   * a renamed `.texforge.toml` is read again.
   */
  async renameEntry(record: WindowRecord, rel: unknown, name: unknown): Promise<FileOpResult> {
    const p = record.project;
    if (!p) return { ok: false, message: 'This window has no project.' };
    let renamed: { entry: { rel: FileId }; to: FileId };
    try {
      renamed = await renameEntry(p.root, rel, name, { before: (from, next) => record.watcher?.ownMove(from, next) });
    } catch (err) {
      return { ok: false, message: refusal(err, String(rel)) };
    }
    const { entry, to } = renamed;
    const note = to !== entry.rel ? await this.#followMove(record, entry.rel, to) : null;
    return { ok: true, path: to, ...(note ? { note } : {}) };
  }

  /**
   * The file list's Reveal in Finder: the entry ('' the folder opened) is shown in the Finder, a
   * link as the link it is (file-ops.ts checks that it is one of the project's, and still there).
   */
  async revealEntry(record: WindowRecord, rel: unknown): Promise<FileOpResult> {
    const p = record.project;
    if (!p) return { ok: false, message: 'This window has no project.' };
    try {
      const abs = await shownEntry(p.root, rel);
      if (this.#o.headless) ((globalThis as Seams).texforgeRevealed ??= []).push(abs);
      else shell.showItemInFolder(abs);
      return { ok: true, path: String(rel) };
    } catch (err) {
      return { ok: false, message: refusal(err, rel === '' ? path.basename(p.root) : String(rel)) };
    }
  }

  /**
   * The file list's Move to Trash. When open files in it have unsaved changes (`unsaved`, as the
   * window knows them) the user is asked first; otherwise nothing is asked: the Trash is the undo.
   * Headless (the tests) the entry goes to a folder in the user data instead of the Trash.
   */
  async trashEntry(record: WindowRecord, rel: unknown, unsaved: unknown): Promise<FileOpResult> {
    const p = record.project;
    if (!p) return { ok: false, message: 'This window has no project.' };
    const names = Array.isArray(unsaved) ? unsaved.filter((u): u is string => typeof u === 'string').slice(0, 1000) : [];
    try {
      const entry = await projectEntry(p.root, rel);
      if (names.length > 0) {
        if (!this.prompts || record.win.isDestroyed()) return { ok: false, message: null };
        const response = await ask(this.#o.headless, 'trash', record.win, {
          type: 'warning',
          message: `Move “${path.basename(entry.abs)}” to the Trash?`,
          detail: names.length === 1 ? `${names[0]} has unsaved changes. They will be lost.` : `${names.length} open files in it have unsaved changes. They will be lost.`,
          buttons: ['Move to Trash', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
        });
        if (response !== 0) return { ok: false, message: null };
      }
      record.watcher?.ownMove(entry.rel, null);
      await trashEntry(p.root, entry.rel, this.#o.headless ? folderTrash(path.join(path.dirname(this.#o.settings.file), 'Trash')) : (abs) => shell.trashItem(abs));
      await this.#followMove(record, entry.rel, null);
      return { ok: true, path: entry.rel };
    } catch (err) {
      return { ok: false, message: refusal(err, String(rel)) };
    }
  }

  /** The file list's New Folder: `untitled folder` in a folder of the project, which the window then offers to rename. */
  async newFolder(record: WindowRecord, parent: unknown): Promise<FileOpResult> {
    const p = record.project;
    if (!p) return { ok: false, message: 'This window has no project.' };
    try {
      return { ok: true, path: await makeFolder(p.root, parent) };
    } catch (err) {
      return { ok: false, message: refusal(err, String(parent)) };
    }
  }

  /** The file list's New File… in a folder: File → New File… with its panel starting there. */
  async newFileIn(record: WindowRecord, folder: unknown): Promise<void> {
    const p = record.project;
    if (!p) return;
    let abs: string;
    try {
      abs = await projectFolder(p.root, folder);
    } catch (err) {
      await this.#message(record, 'error', 'Cannot make a file there', refusal(err, String(folder)));
      return;
    }
    await this.newFile(record, abs);
  }

  /**
   * An entry was renamed (`to`) or trashed (null): the document and the remembered one follow; the
   * project's settings are read again if they moved. `.texforge.toml`'s `[project] main` and its
   * `[engines]` keys naming what was renamed (a document, or a folder of them) follow it there
   * (file-ops.ts `followRenameInProjectFile`); one trashed keeps its key, which then names nothing.
   * When the file cannot be changed safely it is left as it was, and the window is told what to
   * say (the result's `note`).
   */
  async #followMove(record: WindowRecord, from: FileId, to: FileId | null): Promise<FileOpNote | null> {
    const p = record.project;
    if (!p) return null;
    const main = to !== null && p.main !== null ? movedPath(p.main, from, to) : null;
    if (main !== null) record.project = { ...p, main };
    const remembered = this.#o.settings.mainFor(p.root);
    const next = to !== null && remembered !== undefined ? movedPath(remembered, from, to) : null;
    if (next !== null) await this.#o.settings.rememberMain(p.root, next);
    // engines runs asked for follow the documents too, or go with them to the Trash
    this.#keepRunEngines(record, to === null ? this.runEngines.drop(p.root, from) : this.runEngines.move(p.root, from, to));
    if (isUnder(PROJECT_FILE, from) || (to !== null && isUnder(PROJECT_FILE, to))) {
      await this.refreshProject(record);
      return null;
    }
    if (to === null) return null;
    let written: FileStamp | null;
    try {
      written = await followRenameInProjectFile(p.root, from, to);
    } catch (err) {
      const why = err instanceof TomlEditRefused ? `TeXforge could not change it safely: ${err.message}.` : `TeXforge could not write it: ${(err as Error).message}`;
      return { text: `${PROJECT_FILE} still names ${from}`, detail: why };
    }
    if (written === null) return null;
    record.watcher?.ownWrite(PROJECT_FILE, written);
    // an open tab of the file shows what it now says
    this.send(record, 'files-changed', { paths: [PROJECT_FILE], listing: false });
    // after the window has its answer and has followed the rename (shell.ts #moved), so that the
    // project it gets names the document by its new name
    setTimeout(() => void this.refreshProject(record).catch((err) => console.error(err)), 0);
    return null;
  }

  /**
   * The window remembers, or forgets (null), the engine a run of one of its documents asked for
   * (run-engines.ts; the window decides, renderer/shell.ts `#afterRuns`). Nothing is sent: the
   * window has it already, and the next project it gets carries it.
   */
  setRunEngine(record: WindowRecord, file: FileId, run: RunSwitch | null): void {
    const p = record.project;
    if (!p || !isTexSource(file)) return;
    this.#keepRunEngines(record, this.runEngines.set(p.root, file, run));
  }

  #keepRunEngines(record: WindowRecord, files: Readonly<Record<FileId, RunSwitch>>): void {
    const p = record.project;
    if (!p) return;
    const { runEngines: _old, ...rest } = p;
    record.project = Object.keys(files).length > 0 ? { ...rest, runEngines: files } : rest;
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

  /**
   * Re-read the project's settings (after a grant, or `.texforge.toml` edited) and tell its window.
   * `adoptMain`: the main file `.texforge.toml` now names becomes the window's document (Project
   * Settings… chose it); otherwise the window keeps the document it has.
   */
  async refreshProject(record: WindowRecord, options: { adoptMain?: boolean } = {}): Promise<void> {
    if (!record.project) return;
    const info = await loadProject(record.project.root, {
      programs: (root) => this.grants.isGranted(root),
      outside: (root) => this.#outsideFor(root),
      figures: () => this.#o.settings.get().tikzFigures,
      remembered: (root) => this.#o.settings.mainFor(root),
      runEngines: (root) => this.runEngines.get(root),
    });
    if (!record.project) return;
    // Keep the main file the user already has; only settings change. Its engine is its own (the
    // one found was for the document main found).
    const kept = record.project.main ?? info.main;
    if (options.adoptMain && info.mainSource === 'toml') record.project = info;
    else if (kept === info.main) record.project = { ...info, mainSource: record.project.mainSource };
    else {
      const { engineFound: _found, ...rest } = info;
      const { warnings, ...engine } = await documentEngine(kept, info.askedEngines, (rel, max) => readHead(info.root, rel, max), (doc, loads) => engineScanner.needs(info.root, doc, loads));
      if (!record.project) return;
      record.project = { ...rest, ...engine, main: kept, mainSource: record.project.mainSource, warnings: [...info.warnings, ...warnings] };
    }
    // the core first (its sessions open with programs only on main's word), then the window, which reopens its session
    this.#o.core.allow(record.id, record.project.build.nativePrograms === true);
    this.send(record, 'project', record.project);
    this.#emitChanged();
  }

  /**
   * The window typesets another document of its project (renderer/shell.ts): it becomes the
   * record's main file, for what main does with it (Export's file name, the folder pasted images
   * and bibliographies are found from), and is remembered for the next time the project opens.
   * The window already has it, so nothing is sent.
   */
  async showDocument(record: WindowRecord, file: FileId): Promise<void> {
    const p = record.project;
    if (!p) return;
    if (!isTexSource(file) || !(await stat(await resolveInside(p.root, file)).then((s) => s.isFile(), () => false))) throw new Error('refused: not a TeX file of the project');
    record.project = { ...p, main: file, mainSource: p.main === file ? p.mainSource : 'opened' };
    if (this.#o.settings.mainFor(p.root) !== file) await this.#o.settings.rememberMain(p.root, file);
  }

  /** Project → Wrap Mode: the one key in `.texforge.toml`, then the window's settings again. */
  async setWrapMode(record: WindowRecord, mode: 'fill' | 'sentence' | 'soft'): Promise<void> {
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

  /** An error in main's own message box, over the window (logged when there are no prompts). */
  showError(target: WindowRecord | null, message: string, detail: string): Promise<void> {
    return this.#message(target, 'error', message, detail);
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

/** Why a file operation was refused, in words for the user. */
function refusal(err: unknown, rel: string): string {
  if (err instanceof FileOpRefused) return err.message;
  if (err instanceof PathRefused) {
    if (err.reason === 'missing') return `${rel} is not there any more.`;
    if (err.reason === 'symlink') return `${rel} is in a linked folder outside the project, which TeXforge does not change.`;
    return `${rel} is not a file or folder of the project.`;
  }
  return (err as Error).message;
}
