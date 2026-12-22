/**
 * Package documentation (docs/11 §5g; shared/docs-api.ts): texdoc's lookup (texdist
 * `PackageDocs`) and the documentation windows that show a manual in the preview's viewer.
 *
 * A project window asks for a package by name (Help → Documentation for Package at Cursor, the
 * editor's context menu on `\usepackage{…}`, editor-menu.ts); Help → Package Documentation…
 * opens a window with a field.
 * The window for a package is reused when it is open; another package opens another window.
 * When there is no documentation, the window says why and how to get it, and offers the
 * package's page on CTAN, opened in the browser only when the user clicks (as the help's links:
 * the address is TeXforge's own, made here from a checked package name). Nothing is fetched.
 *
 * Security (docs/11 §3): each window is sandboxed and context-isolated, with its own preload
 * (preload/docs-preload.ts) served from texforge://app under the same policy; its IPC is checked
 * against the documentation windows themselves, and accepts a package name and the index of a
 * file main found for it, never a path. Main reads only regular files inside the installation's
 * `doc/` folders (real paths compared), read-only, and hands the page the bytes; MuPDF draws them
 * in the raster workers, which run no PDF scripts. A link in a manual goes to the browser only
 * after the same question as a link in the preview (ipc.ts).
 */

import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { BrowserWindow, clipboard, ipcMain, nativeTheme, shell, type IpcMainInvokeEvent, type WebContents } from 'electron';

import { pdfPages } from '@texforge/core/pdf-pages';
import { docSource, findTexLive, nodeHost, PACKAGE_NAME, PackageDocs, texLiveRootSource, type DocFile, type DocLookup } from '@texforge/texdist';

import { APP_ORIGIN } from '../shared/api.ts';
import { ctanPage, DOCS_COMMANDS, DOCS_INVOKE, DOCS_PAGE, DOCS_WINDOW_EVENT, DOCS_WINDOW_INVOKE, missingWords, type DocsAnswer, type DocsCommand, type DocsContent, type DocsOpened, type DocsWindowState } from '../shared/docs-api.ts';
import { displayUrl, externalUrl } from './external.ts';
import { windowIcon } from './linux-icon.ts';
import { ask } from './prompt.ts';
import type { WindowManager } from './windows.ts';

/** The largest manual read (the comprehensive symbol list is 32 MB). */
const MAX_PDF = 256 * 1024 * 1024;
const MAX_TEXT = 2 * 1024 * 1024;
/** The installation is looked at again after this long (a TeX Live installed or updated meanwhile). */
const FRESH_MS = 10 * 60 * 1000;

export interface PackageDocsOptions {
  windows: WindowManager;
  /** Absolute path of out/docs-preload.cjs. */
  preload: string;
  headless: boolean;
  devTools: boolean;
}

/**
 * Where the documentation is: the installation the session would use (texdist `findTexLive`,
 * without running anything), or a TeX Live root named by `TEXFORGE_DOC_TREE` (the tests; the
 * packaged app removes the variable, packaged-resources.ts).
 */
export function documentation(env: NodeJS.ProcessEnv = process.env): PackageDocs {
  const host = nodeHost({ allowRun: false });
  const named = env.TEXFORGE_DOC_TREE;
  if (named) return new PackageDocs(host, texLiveRootSource(host, named));
  let d: ReturnType<typeof findTexLive>;
  try {
    d = findTexLive(host);
  } catch {
    d = { kind: 'none', searched: [] };
  }
  return new PackageDocs(host, docSource(host, d));
}

/** The answer a window is given: the files without their paths, or why there are none. */
export function answerOf(r: DocLookup): DocsAnswer {
  if (r.status === 'found') return { status: 'found', name: r.name, package: r.package, files: r.files.map((f, index) => ({ index, name: f.name, shown: f.shown, kind: f.kind, details: f.details })) };
  return { ...r, ...missingWords(r) };
}

/** Whether `file` is a regular file inside one of `folders`, by real path (a link out of them is refused). */
export async function insideFolders(file: string, folders: readonly string[]): Promise<{ real: string; size: number } | null> {
  try {
    const real = await realpath(file);
    const st = await stat(real);
    if (!st.isFile()) return null;
    for (const f of folders) {
      const root = await realpath(f).catch(() => null);
      if (root && real.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) return { real, size: st.size };
    }
  } catch {
    // gone, or unreadable
  }
  return null;
}

/** A file main found, read for its window: a PDF with its pages' boxes, or a README's text. */
export async function readDocFile(file: DocFile, folders: readonly string[]): Promise<DocsContent> {
  const inside = await insideFolders(file.path, folders);
  if (!inside) return { kind: 'error', message: `${file.name} is not in the TeX installation’s documentation.` };
  const max = file.kind === 'pdf' ? MAX_PDF : MAX_TEXT;
  if (inside.size > max) return { kind: 'error', message: `${file.name} is too large to show (${Math.round(inside.size / 1024 / 1024)} MB).` };
  const bytes = new Uint8Array(await readFile(inside.real, { flag: 'r' }));
  if (file.kind === 'text') return { kind: 'text', name: file.name, shown: file.shown, text: new TextDecoder('utf-8').decode(bytes).replace(/\u0000/g, '') };
  const pages = pdfPages(bytes, { digests: false });
  if (!pages || pages.length === 0) return { kind: 'error', message: `TeXforge cannot read ${file.name}: it is not a PDF its viewer knows.` };
  return { kind: 'pdf', name: file.name, shown: file.shown, bytes, pages: pages.map((p, i) => ({ box: p.box, label: String(i + 1) })) };
}

export class PackageDocsManager {
  readonly #o: PackageDocsOptions;
  #docs: { docs: PackageDocs; at: number } | null = null;
  /** Each documentation window and the package it shows (null: the field alone). */
  readonly #windows = new Map<BrowserWindow, string | null>();
  /** The most recently focused documentation window. */
  #last: BrowserWindow | null = null;

  constructor(options: PackageDocsOptions) {
    this.#o = options;
    const fromProject = (event: IpcMainInvokeEvent): boolean => this.#o.windows.fromSender(event.sender, event.senderFrame?.url) !== null;
    ipcMain.handle(DOCS_INVOKE.open, (event, name: unknown) => {
      if (!fromProject(event)) throw new Error('refused: not a TeXforge window');
      return this.open(name);
    });
    const handle = (channel: string, fn: (win: BrowserWindow, ...args: unknown[]) => unknown): void => {
      ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
        const win = this.#fromSender(event.sender, event.senderFrame?.url);
        if (!win) throw new Error('refused: not a TeXforge documentation window');
        return fn(win, ...args);
      });
    };
    handle(DOCS_WINDOW_INVOKE.state, (win): DocsWindowState => ({ name: this.#windows.get(win) ?? null, mac: process.platform === 'darwin' }));
    handle(DOCS_WINDOW_INVOKE.lookup, (win, name) => {
      const n = validName(name);
      if (n === null) return answerOf({ status: 'missing', name: String(name).slice(0, 100), package: null, reason: 'not-known', distribution: this.#current().source.distribution });
      this.#windows.set(win, n);
      return answerOf(this.#current().lookup(n));
    });
    handle(DOCS_WINDOW_INVOKE.names, () => this.#current().names());
    handle(DOCS_WINDOW_INVOKE.load, async (_win, name, index) => {
      const n = validName(name);
      if (n === null || typeof index !== 'number' || !Number.isInteger(index) || index < 0) return { kind: 'error', message: 'No such file.' } satisfies DocsContent;
      const docs = this.#current();
      const r = docs.lookup(n);
      const file = r.status === 'found' ? r.files[index] : undefined;
      if (!file) return { kind: 'error', message: 'No such file.' } satisfies DocsContent;
      return readDocFile(file, docs.docFolders());
    });
    handle(DOCS_WINDOW_INVOKE.ctan, async (_win, name) => {
      const n = validName(name);
      if (n === null) return false;
      await shell.openExternal(ctanPage(n));
      return true;
    });
    handle(DOCS_WINDOW_INVOKE.link, async (win, raw) => {
      // as a link in the preview (ipc.ts): only web pages and mail, after the user says yes
      const url = externalUrl(raw);
      if (!url) return 'refused';
      if (!this.#o.windows.prompts) return 'refused';
      const mail = url.protocol === 'mailto:';
      const response = await ask(this.#o.headless, 'link', win, {
        type: 'question',
        message: mail ? 'Write an email to this address?' : 'Open this link in your browser?',
        detail: displayUrl(url),
        buttons: [mail ? 'Open Mail' : 'Open', 'Copy Address', 'Cancel'],
        defaultId: 0,
        cancelId: 2,
      });
      if (response === 0) {
        await shell.openExternal(url.href);
        return 'opened';
      }
      if (response === 1) {
        clipboard.writeText(mail ? url.href.replace(/^mailto:/, '') : url.href);
        return 'copied';
      }
      return 'cancelled';
    });
  }

  /** The documentation windows open now. */
  all(): BrowserWindow[] {
    return [...this.#windows.keys()].filter((w) => !w.isDestroyed());
  }

  /** Help → Package Documentation…: the last documentation window with its field ready, or a new one. */
  openPicker(): BrowserWindow {
    const last = this.#last && !this.#last.isDestroyed() ? this.#last : this.all().at(-1);
    if (last) {
      this.#front(last);
      last.webContents.send(DOCS_WINDOW_EVENT.focusField);
      return last;
    }
    return this.#create(null);
  }

  /** A package's documentation: its window brought forward, or a new one. The window says when there is none. */
  open(raw: unknown): DocsOpened {
    const name = validName(raw);
    if (name === null) return 'refused';
    const showing = this.all().find((w) => this.#windows.get(w)?.toLowerCase() === name.toLowerCase());
    if (showing) this.#front(showing);
    else this.#create(name);
    return this.#current().lookup(name).status === 'found' ? 'shown' : 'missing';
  }

  /** A menu command chosen while a documentation window is in front (main/menu.ts): true if it took it. */
  command(win: Electron.BaseWindow | undefined, id: string): boolean {
    const target = win instanceof BrowserWindow ? win : BrowserWindow.getFocusedWindow();
    if (!target || !this.#windows.has(target) || target.isDestroyed()) return false;
    if (!(DOCS_COMMANDS as readonly string[]).includes(id)) return false;
    target.webContents.send(DOCS_WINDOW_EVENT.command, id as DocsCommand);
    return true;
  }

  /** Whether a window is a documentation window (main/menu.ts: its menu commands come here). */
  owns(win: Electron.BaseWindow | null | undefined): boolean {
    return win instanceof BrowserWindow && this.#windows.has(win);
  }

  // ---------------------------------------------------------------- internals

  #current(): PackageDocs {
    const now = Date.now();
    if (!this.#docs || now - this.#docs.at > FRESH_MS) this.#docs = { docs: documentation(), at: now };
    return this.#docs.docs;
  }

  #fromSender(contents: WebContents, frameUrl: string | undefined): BrowserWindow | null {
    if (frameUrl !== `${APP_ORIGIN}/${DOCS_PAGE}`) return null;
    for (const win of this.#windows.keys()) if (!win.isDestroyed() && win.webContents === contents) return win;
    return null;
  }

  #front(win: BrowserWindow): void {
    if (this.#o.headless) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  #create(name: string | null): BrowserWindow {
    const win = new BrowserWindow({
      ...windowIcon(), // Linux: TeXforge's icon (linux-icon.ts)
      width: 900,
      height: 1000,
      minWidth: 420,
      minHeight: 320,
      show: false,
      title: name ? `${name} — Documentation` : 'Package Documentation',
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
    this.#windows.set(win, name);
    this.#last = win;
    win.on('focus', () => (this.#last = win));
    if (!this.#o.headless) win.once('ready-to-show', () => win.show());
    win.on('closed', () => {
      this.#windows.delete(win);
      if (this.#last === win) this.#last = null;
    });
    void win.loadURL(`${APP_ORIGIN}/${DOCS_PAGE}`);
    return win;
  }
}

function validName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const n = raw.trim();
  return PACKAGE_NAME.test(n) ? n : null;
}

export const DOCS_PRELOAD = (dir: string): string => path.join(dir, 'docs-preload.cjs');
