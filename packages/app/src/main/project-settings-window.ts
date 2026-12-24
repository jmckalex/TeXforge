/**
 * Project → Project Settings…: a window of a project window (one each, closed with it), a form of
 * the project's `.texforge.toml` (project-form.ts): its main document, engine (the project's, and a
 * document's own), hard wrap, bibliography program and shell escape. A change applies at once: the one key is written into the file, every
 * other byte as it was (toml-edit.ts), and the project window gets the project again, so its
 * session follows (another document, another engine). A value that is not valid is not written,
 * and the window says why. The file is made when a value is first set. The form follows the file
 * when it is changed by hand.
 *
 * What the project may run and read is not a key of the file. The permission to run programs (which
 * full shell escape needs) is given only in main's own question (programs.ts): the window's Allow
 * Programs… runs `requestTrust`, the very function Project → Allow Programs for This Project…
 * runs, and Stop Allowing Programs runs `stopPrograms`, as its menu item does. Nothing else here
 * touches the grants. Files outside the project are the user's own setting, shown only.
 *
 * Security (docs/11 §3): sandboxed and context-isolated, its own minimal preload
 * (preload/project-settings-preload.ts), served from texforge://app under the same CSP. Its IPC is
 * answered only for these windows' page, and only for the project of the window it belongs to.
 */

import { stat } from 'node:fs/promises';

import { BrowserWindow, ipcMain, nativeTheme, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';

import { APP_ORIGIN, type ProjectInfo } from '../shared/api.ts';
import {
  PROJECT_SETTINGS_EVENT,
  PROJECT_SETTINGS_INVOKE,
  PROJECT_SETTINGS_PAGE,
  PROJECT_SETTINGS_SEND,
  isSectionId,
  SETTING_VALUE_MAX,
  type ProjectSettingsState,
  type SetResult,
} from '../shared/settings-window-api.ts';
import { atomicWrite, listProjectFiles, readHead, readWhole, stampOf } from './files.ts';
import type { HelpWindow } from './help.ts';
import { projectDocuments } from './main-file.ts';
import { resolveInside } from './paths.ts';
import type { EngineMenuChoice } from '../shared/engine-menu.ts';
import { ADD_FILE_ENGINE, FILE_ENGINE, projectForm, projectSet } from './project-form.ts';
import { PROJECT_FILE } from './project-settings.ts';
import { menuEngineOf, refreshRegistryMenu } from './registry-menu.ts';
import { assistantConnects, type UserSettingsStore } from './settings.ts';
import type { WindowManager, WindowRecord } from './windows.ts';
import { windowIcon } from './linux-icon.ts';

export interface ProjectSettingsOptions {
  windows: WindowManager;
  settings: UserSettingsStore;
  /** Absolute path of out/project-settings-preload.cjs. */
  preload: string;
  devTools: boolean;
  help: HelpWindow;
  /** The menu's own Allow Programs for This Project… (main.ts `trust`): main's question, then the grant. */
  requestTrust: (record: WindowRecord, kind: 'programs') => Promise<boolean>;
  /** The project's answer about AI assistants (main/assistant/grants.ts): shown, and forgotten (never given) here. */
  assistant?: { answer(root: string): 'allow' | 'deny' | null; forget(root: string): void; onChange(f: () => void): void };
}

export class ProjectSettingsManager {
  readonly #o: ProjectSettingsOptions;
  /** Project window id → its settings window. */
  readonly #wins = new Map<number, BrowserWindow>();
  /** Project window id → the project the window last showed (a new one is pushed). */
  readonly #shown = new Map<number, ProjectInfo | null>();
  /** Project window id → documents given an engine row with *Add a file…* (project-form.ts), while the window is open. */
  readonly #added = new Map<number, Set<string>>();
  /** Project window id → the setting to focus when its form is next sent (`open`'s `focus`). */
  readonly #focus = new Map<number, string>();
  /** The section a Project Settings page last showed: shown when one next opens, while the app runs. */
  #section: string | null = null;
  /** One change at a time: each reads the file the last one wrote. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: ProjectSettingsOptions) {
    this.#o = options;
    const handle = (channel: string, fn: (parent: WindowRecord, ...args: unknown[]) => unknown): void => {
      ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
        const parent = this.#fromSender(event.sender, event.senderFrame?.url);
        if (!parent) throw new Error('refused: not a TeXforge project settings window');
        return fn(parent, ...args);
      });
    };
    const on = (channel: string, fn: (parent: WindowRecord, ...args: unknown[]) => void): void => {
      ipcMain.on(channel, (event: IpcMainEvent, ...args: unknown[]) => {
        const parent = this.#fromSender(event.sender, event.senderFrame?.url);
        if (parent) fn(parent, ...args);
      });
    };
    handle(PROJECT_SETTINGS_INVOKE.state, (parent) => this.#state(parent));
    handle(PROJECT_SETTINGS_INVOKE.set, (parent, id, value) => this.#enqueue(() => this.#set(parent, id, value)));
    handle(PROJECT_SETTINGS_INVOKE.action, (parent, id) => this.#action(parent, id));
    on(PROJECT_SETTINGS_SEND.openFile, (parent) => void this.#openFile(parent));
    on(PROJECT_SETTINGS_SEND.openHelp, (_parent, anchor) => {
      if (typeof anchor === 'string') this.#o.help.open(anchor);
    });
    on(PROJECT_SETTINGS_SEND.section, (_parent, id) => {
      if (isSectionId(id)) this.#section = id;
    });
    on(PROJECT_SETTINGS_SEND.close, (parent) => this.of(parent)?.close());
    // the project changed (its file edited by hand, a permission given or taken back): the form follows
    options.windows.onChanged(() => {
      for (const [id] of this.#wins) {
        const parent = this.#o.windows.all().find((r) => r.id === id);
        if (parent && parent.project !== this.#shown.get(id)) void this.#push(parent);
      }
    });
    options.assistant?.onChange(() => {
      for (const [id] of this.#wins) {
        const parent = this.#o.windows.all().find((r) => r.id === id);
        if (parent) void this.#push(parent);
      }
    });
    options.settings.onChange(() => {
      for (const [id] of this.#wins) {
        const parent = this.#o.windows.all().find((r) => r.id === id);
        if (parent) void this.#push(parent);
      }
    });
  }

  /** The settings window of a project window, if open. */
  of(record: WindowRecord): BrowserWindow | null {
    const w = this.#wins.get(record.id);
    return w && !w.isDestroyed() ? w : null;
  }

  /**
   * Open the project window's settings, or bring them to the front, with the keyboard focus on
   * the setting `focus` (a field's id, such as `wrap.column`) if given. Nothing without a project.
   */
  open(record: WindowRecord, focus?: string): BrowserWindow | null {
    if (!record.project) return null;
    if (focus) this.#focus.set(record.id, focus);
    else this.#focus.delete(record.id);
    const existing = this.of(record);
    if (existing && focus) void this.#push(record);
    if (existing) {
      if (!this.#o.windows.headless) {
        existing.show();
        existing.focus();
      }
      return existing;
    }
    const b = record.win.getBounds();
    // the side bar of sections and the widest section beside it (src/settings/settings.css)
    const width = 780;
    const height = 640;
    const win = new BrowserWindow({
      ...windowIcon(), // Linux: TeXforge's icon (linux-icon.ts)
      parent: record.win,
      x: Math.round(b.x + (b.width - width) / 2),
      y: b.y + 60,
      width,
      height,
      minWidth: 620,
      minHeight: 400,
      show: false,
      title: `${record.project.name} — Project Settings`,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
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
    this.#wins.set(record.id, win);
    if (!this.#o.windows.headless) win.once('ready-to-show', () => win.show());
    win.on('closed', () => {
      if (this.#wins.get(record.id) === win) {
        this.#wins.delete(record.id);
        this.#shown.delete(record.id);
        this.#added.delete(record.id);
      }
    });
    record.win.once('closed', () => {
      if (!win.isDestroyed()) win.destroy();
    });
    void win.loadURL(`${APP_ORIGIN}/${PROJECT_SETTINGS_PAGE}`);
    return win;
  }

  /**
   * Typeset → Engine: the window's document's own engine, written into `[engines]` as its row in
   * the form writes it (`'automatic'`: its entry taken out), in the same queue as the form's
   * changes. The window's session follows, and the form, if open, shows it. A refusal (a file
   * that is not TOML) is said in main's message box, and the menu shows what still applies.
   */
  async setDocumentEngine(parent: WindowRecord, engine: EngineMenuChoice): Promise<SetResult> {
    const r = await this.#enqueue(async (): Promise<SetResult> => {
      const file = parent.project?.main;
      if (!file) return { ok: false, message: 'This window typesets no document.' };
      // the document the menu showed is the one written for, or nothing is
      const shown = menuEngineOf(parent)?.file;
      if (shown !== undefined && shown !== file) return { ok: false, message: `The window is still changing to ${shown}. Choose again in a moment.` };
      // the window's document is a TeX file of the project (windows.ts showDocument checked it)
      return this.#write(parent, `${FILE_ENGINE}${file}`, engine === 'automatic' ? '' : engine, [file]).catch((err: Error) => ({ ok: false, message: err.message }));
    });
    if (!r.ok) {
      refreshRegistryMenu();
      await this.#o.windows.showError(parent, 'The engine was not changed', r.message);
    }
    return r;
  }

  // ---------------------------------------------------------------- internals

  #fromSender(contents: WebContents, frameUrl: string | undefined): WindowRecord | null {
    if (frameUrl !== `${APP_ORIGIN}/${PROJECT_SETTINGS_PAGE}`) return null;
    for (const [id, win] of this.#wins) {
      if (win.isDestroyed() || win.webContents !== contents) continue;
      return this.#o.windows.all().find((r) => r.id === id) ?? null;
    }
    return null;
  }

  #enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(fn, fn);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  async #documents(root: string): Promise<string[]> {
    const files = await listProjectFiles(root).catch(() => []);
    return projectDocuments(files, (rel, max) => readHead(root, rel, max));
  }

  async #state(parent: WindowRecord): Promise<ProjectSettingsState> {
    const p = parent.project;
    this.#shown.set(parent.id, p);
    if (!p) return { model: { sections: [] }, name: '', fileExists: false, mac: process.platform === 'darwin' };
    const [text, documents] = await Promise.all([readWhole(p.root, PROJECT_FILE).catch(() => null), this.#documents(p.root)]);
    const added = [...(this.#added.get(parent.id) ?? [])];
    const { model, fileProblem } = projectForm({ text, documents, info: p, user: this.#o.settings.get(), added, ...(this.#o.assistant ? { assistant: { setting: assistantConnects(this.#o.settings.get()), mcp: this.#o.settings.get().assistant.mcp, answer: this.#o.assistant.answer(p.root) } } : {}) });
    const focus = this.#focus.get(parent.id);
    this.#focus.delete(parent.id);
    return { model, name: p.name, fileExists: text !== null, ...(fileProblem ? { fileProblem } : {}), mac: process.platform === 'darwin', ...(focus ? { focus } : {}), ...(this.#section ? { section: this.#section } : {}) };
  }

  async #push(parent: WindowRecord): Promise<void> {
    const w = this.of(parent);
    if (!w) return;
    const state = await this.#state(parent);
    if (!w.isDestroyed()) w.webContents.send(PROJECT_SETTINGS_EVENT.state, state);
  }

  async #set(parent: WindowRecord, id: unknown, value: unknown): Promise<SetResult> {
    const p = parent.project;
    if (!p) return { ok: false, message: 'This window has no project.' };
    if (typeof id !== 'string' || (typeof value === 'string' && value.length > SETTING_VALUE_MAX)) return { ok: false, message: 'This setting is not changed here.' };
    if (id === ADD_FILE_ENGINE) {
      // a row for the document's engine; nothing is written until an engine is chosen in it
      if (value === '') return { ok: true };
      if (typeof value !== 'string' || !(await this.#documents(p.root)).includes(value)) return { ok: false, message: 'Choose a document of the project.' };
      let added = this.#added.get(parent.id);
      if (!added) this.#added.set(parent.id, (added = new Set()));
      added.add(value);
      await this.#push(parent);
      return { ok: true };
    }
    return this.#write(parent, id, value, await this.#documents(p.root));
  }

  /** Set one key of `.texforge.toml` (projectSet), then the project window and the form follow. */
  async #write(parent: WindowRecord, id: string, value: unknown, documents: readonly string[]): Promise<SetResult> {
    const p = parent.project;
    if (!p) return { ok: false, message: 'This window has no project.' };
    const text = await readWhole(p.root, PROJECT_FILE);
    const r = projectSet(text, id, value, documents);
    if (!r.ok) return r;
    if (r.text === null || r.text === text) return { ok: true };
    try {
      const abs = await resolveInside(p.root, PROJECT_FILE, { allowMissing: true });
      await atomicWrite(abs, new TextEncoder().encode(r.text));
      parent.watcher?.ownWrite(PROJECT_FILE, stampOf(await stat(abs)));
    } catch (err) {
      return { ok: false, message: `${PROJECT_FILE} could not be written: ${(err as Error).message}` };
    }
    // the window's session follows: a main document chosen here becomes the window's
    await this.#o.windows.refreshProject(parent, { adoptMain: id === 'project.main' && value !== '' });
    // an open tab of the file shows what it now says
    this.#o.windows.send(parent, 'files-changed', { paths: [PROJECT_FILE], listing: text === null });
    await this.#push(parent);
    return { ok: true };
  }

  /**
   * A button's command, run as its menu item runs it, enabled as that item is: Allow Programs…
   * only while the project may not run programs (and the grant comes only from main's question),
   * Stop Allowing Programs only while it may. Any other name does nothing.
   */
  async #action(parent: WindowRecord, id: unknown): Promise<void> {
    const p = parent.project;
    if (!p) return;
    if (id === 'allow-programs' && !p.build.nativePrograms) await this.#o.requestTrust(parent, 'programs');
    else if (id === 'stop-programs' && p.build.nativePrograms === true) await this.#o.windows.stopPrograms(parent);
    else if (id === 'forget-assistant' && this.#o.assistant && this.#o.assistant.answer(p.root) !== null) this.#o.assistant.forget(p.root);
    else return;
    await this.#push(parent);
  }

  /** Open `.texforge.toml` in the project window's editor. */
  async #openFile(parent: WindowRecord): Promise<void> {
    const p = parent.project;
    if (!p || (await readWhole(p.root, PROJECT_FILE).catch(() => null)) === null) return;
    this.#o.windows.send(parent, 'open-file', PROJECT_FILE);
    if (!this.#o.windows.headless) parent.win.focus();
  }
}
