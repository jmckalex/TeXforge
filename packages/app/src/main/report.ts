/**
 * Help → Report a Problem…: one small window for the whole app (src/report/), showing what a
 * problem report would say, for the user to read, change, and send themselves. TeXforge sends
 * nothing: Copy puts the text on the clipboard, and Open in GitHub hands the system's browser a
 * link to a new issue with the title and text filled in (shared/report.ts `issueLink`), where the
 * user still decides whether to submit it.
 *
 * The facts (shared/report.ts `ReportFacts`) are gathered here when the window opens: the
 * version, the system, the TeX installation found (looked for as the session does, without
 * running anything), the typesetter process, and, from the window the command was chosen in, its
 * project's build settings and the project's file names (only to keep them out of the report),
 * and the window's own account of its session (`session-facts-wanted`: its document, engine and
 * the message text of the errors it shows). A window that does not answer within
 * `ANSWER_MS` is reported as silent. Without a window or a project, the rest is reported.
 *
 * Security (docs/11 §3): sandboxed and context-isolated like the other windows, with its own
 * minimal preload (preload/report-preload.ts), served from texforge://app under the same CSP. Its
 * IPC is checked against this window's own page. The page never names a URL: main makes the
 * issue's link from the text, always to the repository's new-issue page.
 */

import { randomUUID } from 'node:crypto';
import os from 'node:os';

import { app, BrowserWindow, clipboard, ipcMain, nativeTheme, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { findTexLive, nodeHost } from '@texforge/texdist';

import { APP_ORIGIN } from '../shared/api.ts';
import { COMMANDS_SEND } from '../shared/commands-api.ts';
import { REPORT_INVOKE, REPORT_PAGE, REPORT_SEND, REPORT_TEXT_MAX, type ReportOpened, type ReportState } from '../shared/report-api.ts';
import { checkSessionFacts, issueLink, type ProjectFacts, type ReportFacts, type SessionFacts, type TexFacts } from '../shared/report.ts';
import type { CoreHost } from './core-host.ts';
import { listProjectFiles } from './files.ts';
import type { WindowManager, WindowRecord } from './windows.ts';
import { windowIcon } from './linux-icon.ts';
import { ownBackground } from './themes/apply.ts';

/** The window's own background without a colour theme, behind the page before it is drawn. */
const BACKGROUND = { dark: '#26272b', light: '#ffffff' } as const;

/** How long a project window has to say what its session is doing. */
const ANSWER_MS = 1500;

export interface ReportOptions {
  windows: WindowManager;
  core: CoreHost;
  /** Absolute path of out/report-preload.cjs. */
  preload: string;
  headless: boolean;
  devTools: boolean;
  version: string;
}

export class ReportWindow {
  readonly #o: ReportOptions;
  #win: BrowserWindow | null = null;
  #facts: Promise<ReportFacts> | null = null;
  /** Questions to project windows, by nonce, waiting for `commands.sessionFacts`. */
  readonly #asked = new Map<string, { record: WindowRecord; done: (facts: SessionFacts | null) => void }>();

  constructor(options: ReportOptions) {
    this.#o = options;
    const handle = (channel: string, fn: (...args: unknown[]) => unknown): void => {
      ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
        if (!this.#fromPage(event)) throw new Error('refused: not TeXforge’s report window');
        return fn(...args);
      });
    };
    handle(REPORT_INVOKE.state, async (): Promise<ReportState> => ({ facts: await (this.#facts ?? this.gather(null)), mac: process.platform === 'darwin' }));
    handle(REPORT_INVOKE.copy, (text) => {
      if (typeof text !== 'string' || text.length > REPORT_TEXT_MAX) return false;
      clipboard.writeText(text);
      return true;
    });
    handle(REPORT_INVOKE.openIssue, (title, words, details) => this.#openIssue(title, words, details));
    ipcMain.on(REPORT_SEND.close, (event: IpcMainEvent) => {
      if (this.#fromPage(event)) this.#win?.close();
    });
    // a project window's answer: only from the window asked, with the nonce it was given
    ipcMain.on(COMMANDS_SEND.sessionFacts, (event: IpcMainEvent, nonce: unknown, raw: unknown) => {
      const record = this.#o.windows.fromSender(event.sender, event.senderFrame?.url);
      const q = typeof nonce === 'string' ? this.#asked.get(nonce) : undefined;
      if (!record || !q || q.record !== record) return;
      this.#asked.delete(nonce as string);
      q.done(checkSessionFacts(raw));
    });
  }

  /** The report window, if open. */
  window(): BrowserWindow | null {
    return this.#win && !this.#win.isDestroyed() ? this.#win : null;
  }

  /**
   * Open the window with the facts of `record` (the window the command was chosen in, or none),
   * or bring it to the front as it is: what the user has written in it is kept.
   */
  open(record: WindowRecord | null): BrowserWindow {
    const existing = this.window();
    if (existing) {
      if (!this.#o.headless) {
        existing.show();
        existing.focus();
      }
      return existing;
    }
    this.#facts = this.gather(record);
    const win = new BrowserWindow({
      ...windowIcon(), // Linux: TeXforge's icon (linux-icon.ts)
      width: 640,
      height: 660,
      minWidth: 460,
      minHeight: 460,
      show: false,
      title: 'Report a Problem',
      fullscreenable: false,
      backgroundColor: nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light,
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
        // the system's own checker on a Mac; elsewhere Chromium would want to download dictionaries
        spellcheck: process.platform === 'darwin',
        navigateOnDragDrop: false,
        safeDialogs: true,
        devTools: this.#o.devTools,
        backgroundThrottling: !this.#o.headless,
      },
    });
    this.#win = win;
    ownBackground(win, BACKGROUND);
    if (!this.#o.headless) win.once('ready-to-show', () => win.show());
    win.on('closed', () => {
      if (this.#win === win) {
        this.#win = null;
        this.#facts = null;
      }
    });
    void win.loadURL(`${APP_ORIGIN}/${REPORT_PAGE}`);
    return win;
  }

  /** What the report says of this app, this computer and the window `record`. */
  async gather(record: WindowRecord | null): Promise<ReportFacts> {
    const info = record?.project ?? null;
    const [files, answer] = await Promise.all([
      info ? listProjectFiles(info.root).then((list) => list.map((f) => f.path), () => [] as string[]) : Promise.resolve([] as string[]),
      record && info ? this.#ask(record) : Promise.resolve(null),
    ]);
    const project: ProjectFacts | null = info
      ? {
          root: info.root,
          name: info.name,
          files,
          document: info.main,
          engine: info.engine,
          engineSource: info.engineSource,
          shellEscape: info.build.shellEscape,
          programs: info.build.nativePrograms === true,
          outside: info.build.outside === 'any' ? 'any' : 'listed',
        }
      : null;
    const core = this.#o.core.state;
    return {
      version: this.#o.version,
      commit: null,
      electron: process.versions.electron ?? '',
      system: process.platform === 'darwin' ? `macOS ${process.getSystemVersion()}` : `${os.type()} ${os.release()}`,
      arch: `${process.arch}${app.runningUnderARM64Translation ? ' under Rosetta' : ''}`,
      tex: texInstallation(),
      core: { state: core.state === 'down' ? `down (exit code ${core.code})` : core.state, restarts: Math.max(0, core.generation - 1) },
      project,
      session: answer === 'silent' ? null : answer,
      ...(answer === 'silent' ? { sessionSilent: true } : {}),
      home: app.getPath('home'),
    };
  }

  // ---------------------------------------------------------------- internals

  #fromPage(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
    const win = this.window();
    return win !== null && event.sender === win.webContents && event.senderFrame?.url === `${APP_ORIGIN}/${REPORT_PAGE}`;
  }

  /** Ask a project window what its session is doing; 'silent' if it does not answer in time. */
  #ask(record: WindowRecord): Promise<SessionFacts | null | 'silent'> {
    if (record.win.isDestroyed()) return Promise.resolve(null);
    const nonce = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#asked.delete(nonce);
        resolve('silent');
      }, ANSWER_MS);
      this.#asked.set(nonce, {
        record,
        done: (facts) => {
          clearTimeout(timer);
          resolve(facts);
        },
      });
      this.#o.windows.send(record, 'session-facts-wanted', { nonce });
    });
  }

  async #openIssue(title: unknown, words: unknown, details: unknown): Promise<ReportOpened> {
    const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, REPORT_TEXT_MAX) : '');
    const t = text(title).replace(/\s+/g, ' ').trim() || `Problem report (TeXforge ${this.#o.version})`;
    const link = issueLink(t, text(words), text(details));
    if (!link) return { ok: false, reason: 'too-long' };
    await shell.openExternal(link.url);
    return { ok: true, shortened: link.shortened };
  }
}

/**
 * The TeX installation, found as the session finds it (texdist `findTexLive`), but without
 * running kpsewhich: its configuration files say where TeX Live is.
 */
function texInstallation(): TexFacts {
  try {
    const d = findTexLive(nodeHost({ allowRun: false }));
    if (d.kind === 'texlive') return { kind: 'texlive', year: d.texlive.year, root: d.texlive.root, foundBy: d.texlive.foundBy };
    if (d.kind === 'settings-tree') return { kind: 'tree', path: d.path };
    if (d.kind === 'miktex') return { kind: 'miktex', version: d.miktex.version, root: d.miktex.installRoot, shared: d.miktex.shared, foundBy: d.miktex.foundBy };
    return { kind: 'none', searched: d.searched };
  } catch {
    return { kind: 'none', searched: [] };
  }
}
