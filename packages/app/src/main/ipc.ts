/**
 * The privileged side of `window.texforge` (shared/api.ts). Every handler first identifies the
 * window by its sender, which must be our own page at texforge://app; every path is resolved
 * inside that window's project; nothing the renderer sends is trusted for its shape.
 */

import path from 'node:path';

import { clipboard, ipcMain, screen, shell, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';

import { coreSlot, INVOKE, SEND, type FileStamp, type TrustKind } from '../shared/api.ts';
import type { TextFormat } from '../shared/text-format.ts';
import type { CoreHost } from './core-host.ts';
import { displayUrl, externalUrl } from './external.ts';
import { editorMenu, previewMenu } from './editor-menu.ts';
import { fileMenu } from './file-menu.ts';
import { listProject, listProjectFiles, normalizeFileId, readProjectBytes, readProjectFile, writeProjectFile } from './files.ts';
import { engineScanner } from './engine-scan.ts';
import { installMiKTeXPackage, MIKTEX_PACKAGE_NAME } from './miktex-install.ts';
import { absolutePath, outsideOptions } from './outside.ts';
import { PROJECT_FILE } from './project-settings.ts';
import { runFileOf, runSwitchOf } from './run-engines.ts';
import { panelMenu } from './panel-menu.ts';
import { ask, pickSave } from './prompt.ts';
import { applyRendererPatch, rendererView, type UserSettingsStore } from './settings.ts';
import { setShownTextSize } from './registry-menu.ts';
import type { WindowManager, WindowRecord } from './windows.ts';

export interface IpcContext {
  windows: WindowManager;
  settings: UserSettingsStore;
  core: CoreHost;
  requestTrust: (record: WindowRecord, kind: TrustKind) => Promise<boolean>;
  /** Open the help at a section (the help window is made after the IPC; absent: nothing). */
  openHelp?: (anchor: string) => void;
}

function isTextFormat(v: unknown): v is TextFormat {
  if (typeof v !== 'object' || v === null) return false;
  const f = v as Record<string, unknown>;
  return (
    ['utf-8', 'utf-16le', 'utf-16be', 'latin1'].includes(f.encoding as string) &&
    typeof f.bom === 'boolean' &&
    ['\n', '\r\n', '\r'].includes(f.eol as string) &&
    typeof f.mixedEol === 'boolean'
  );
}

function isStamp(v: unknown): v is FileStamp {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as Record<string, unknown>;
  return typeof s.mtimeMs === 'number' && typeof s.size === 'number';
}

/** View → Fit Editor: `dx` px wider (narrower below 0), moved left where the screen ends on the right; not in full screen. */
function changeWidth(win: BrowserWindow, dx: number): void {
  if (dx === 0 || win.isDestroyed() || win.isFullScreen()) return;
  const b = win.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  const width = Math.min(b.width + Math.ceil(dx), Math.max(area.width, b.width));
  win.setBounds({ ...b, width, x: Math.max(area.x, Math.min(b.x, area.x + area.width - width)) });
}

export function registerIpc(ctx: IpcContext): void {
  const { windows, settings, core } = ctx;

  const sender = (event: IpcMainInvokeEvent | IpcMainEvent): WindowRecord => {
    const record = windows.fromSender(event.sender, event.senderFrame?.url);
    if (!record) throw new Error('refused: the request did not come from a TeXforge window');
    return record;
  };
  const projectRoot = (record: WindowRecord): string => {
    if (!record.project) throw new Error('this window has no project');
    return record.project.root;
  };
  const handle = (channel: string, fn: (record: WindowRecord, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => fn(sender(event), ...args));
  };
  const on = (channel: string, fn: (record: WindowRecord, event: IpcMainEvent, ...args: unknown[]) => void): void => {
    ipcMain.on(channel, (event, ...args: unknown[]) => {
      let record: WindowRecord;
      try {
        record = sender(event);
      } catch {
        return;
      }
      fn(record, event, ...args);
    });
  };

  handle(INVOKE.projectCurrent, (r) => r.project);
  handle(INVOKE.projectOpenDialog, (r) => windows.pickFolder(r));
  handle(INVOKE.projectOpenRecent, async (r, root) => {
    if (typeof root !== 'string' || !settings.get().recentProjects.includes(root)) {
      throw new Error('refused: not a recent project');
    }
    await windows.openFolder(root, r);
  });
  handle(INVOKE.projectRecent, () => [...settings.get().recentProjects]);
  handle(INVOKE.projectFiles, (r) => listProjectFiles(projectRoot(r)));
  handle(INVOKE.projectListing, (r) => listProject(projectRoot(r)));
  // The file list's menu and operations (file-menu.ts, file-ops.ts): every path is checked by main
  // against the project; a question about unsaved changes is main's own dialog.
  handle(INVOKE.projectFileMenu, (r, target) => {
    projectRoot(r);
    return fileMenu(r.win, windows.headless, target);
  });
  // The editor's menu (editor-menu.ts): a package name, a label or a key comes in, a choice goes back
  handle(INVOKE.editorMenu, (r, target) => editorMenu(r.win, windows.headless, target));
  // The preview's menu on a picture (editor-menu.ts): line numbers come in, for the items' labels
  handle(INVOKE.previewMenu, (r, lines) => previewMenu(r.win, windows.headless, lines));
  // The menu of a side bar tab (panel-menu.ts): where to move the panel
  handle(INVOKE.panelMenu, (r, target) => panelMenu(r.win, windows.headless, target));
  handle(INVOKE.projectRename, (r, rel, name) => windows.renameEntry(r, rel, name));
  handle(INVOKE.projectReveal, (r, rel) => windows.revealEntry(r, rel));
  handle(INVOKE.projectTrash, (r, rel, unsaved) => windows.trashEntry(r, rel, unsaved));
  handle(INVOKE.projectNewFolder, (r, parent) => windows.newFolder(r, parent));
  handle(INVOKE.projectNewFile, (r, folder) => windows.newFileIn(r, folder));
  // The renderer may ask for the question to be put to the user; only the user's answer, in
  // main's own dialog, gives the right, and main keeps it (programs.ts, settings.ts).
  handle(INVOKE.projectRequestTrust, (r, kind) => {
    if (kind !== 'programs') throw new Error('refused: unknown permission');
    return ctx.requestTrust(r, kind);
  });
  // Files outside the project (outside.ts): the renderer may ask what can be offered and ask for
  // the question; only the user's answer in main's dialog adds a grant. Removing needs no question.
  handle(INVOKE.projectOutsideOptions, (r, raw) => {
    projectRoot(r);
    const p = absolutePath(raw);
    if (!p) throw new Error('refused: not an absolute path');
    return outsideOptions(p);
  });
  handle(INVOKE.projectAllowOutside, (r, raw, scope) => {
    projectRoot(r);
    const p = absolutePath(raw);
    if (!p) throw new Error('refused: not an absolute path');
    if (scope !== 'file' && scope !== 'folder') throw new Error('refused: unknown scope');
    return windows.allowOutside(r, p, scope);
  });
  handle(INVOKE.projectOutsideList, (r) => windows.outside.list(projectRoot(r)));
  // A MiKTeX package the user clicked to install (miktex-install.ts): MiKTeX's own program, per
  // user, the name checked here as well; the window opens its session again when it resolves.
  handle(INVOKE.projectInstallMiktex, (r, pkg) => {
    projectRoot(r);
    if (typeof pkg !== 'string' || !MIKTEX_PACKAGE_NAME.test(pkg)) throw new Error('refused: not a MiKTeX package name');
    return installMiKTeXPackage(pkg);
  });
  handle(INVOKE.projectRemoveOutside, (r, raw) => {
    projectRoot(r);
    const p = absolutePath(raw);
    if (!p) throw new Error('refused: not an absolute path');
    return windows.removeOutside(r, p);
  });

  handle(INVOKE.projectSetWrapMode, async (r, mode) => {
    if (mode !== 'fill' && mode !== 'sentence' && mode !== 'soft') throw new Error('refused: unknown wrap mode');
    projectRoot(r);
    await windows.setWrapMode(r, mode);
  });
  // The window typesets another document of its project: main follows it and remembers it.
  handle(INVOKE.projectShowDocument, async (r, raw) => {
    projectRoot(r);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096) throw new Error('refused: not a file of the project');
    await windows.showDocument(r, normalizeFileId(raw));
  });
  // What a document's class and packages need of the engine: names only, read from the project and the trees.
  handle(INVOKE.projectEngineNeeds, async (r, rawFile, rawLoads) => {
    const root = projectRoot(r);
    if (typeof rawFile !== 'string' || rawFile.length === 0 || rawFile.length > 4096) throw new Error('refused: not a file of the project');
    if (!Array.isArray(rawLoads) || rawLoads.length > 200 || !rawLoads.every((l) => typeof l === 'string' && /^[A-Za-z0-9@_+-][A-Za-z0-9@._+-]{0,79}\.(?:sty|cls)$/.test(l))) throw new Error('refused: not class or package files');
    return engineScanner.needs(root, normalizeFileId(rawFile), rawLoads as string[]);
  });
  // The engine a run of a document asked for, remembered for the next window, or forgotten: kept by main, outside the project.
  handle(INVOKE.projectRunEngine, async (r, rawFile, rawRun) => {
    projectRoot(r);
    const file = runFileOf(typeof rawFile === 'string' ? normalizeFileId(rawFile) : rawFile);
    if (file === null) throw new Error('refused: not a document of the project');
    const run = rawRun === null ? null : runSwitchOf(rawRun);
    if (rawRun !== null && run === null) throw new Error('refused: not an engine a run asked for');
    windows.setRunEngine(r, file, run);
  });
  handle(INVOKE.projectExportDialog, async (r, document) => {
    const root = projectRoot(r);
    // the file the window shows (a graphics file, docs/21), for its name only
    const shown = typeof document === 'string' && document !== '' ? document : (r.project?.main ?? 'document.tex');
    const stem = path.posix.basename(shown.replace(/\\/g, '/')).replace(/\.[^.]*$/, '') || 'document';
    const options = {
      title: 'Export PDF',
      buttonLabel: 'Export',
      // beside the document, also when that lies in a subfolder of the project
      defaultPath: path.join(root, path.posix.dirname(shown.replace(/\\/g, '/')), `${stem}.pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
      properties: ['createDirectory' as const, 'showOverwriteConfirmation' as const],
    };
    const chosen = await pickSave(windows.headless, 'export', r.win, options);
    if (!chosen || !path.isAbsolute(chosen)) return null;
    const to = path.extname(chosen).toLowerCase() === '.pdf' ? chosen : `${chosen}.pdf`;
    r.exports.add(to);
    return to;
  });
  handle(INVOKE.shellOpenExternal, async (r, raw) => {
    const url = externalUrl(raw);
    if (!url) return 'refused';
    if (!windows.prompts || r.win.isDestroyed()) {
      console.warn(`texforge: link not opened (no prompts in this mode): ${url.href}`);
      return 'refused';
    }
    const mail = url.protocol === 'mailto:';
    const response = await ask(windows.headless, 'link', r.win, {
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
  handle(INVOKE.shellReveal, (r, p) => {
    if (typeof p !== 'string' || !r.exports.has(p)) return false;
    shell.showItemInFolder(p);
    return true;
  });

  handle(INVOKE.fsRead, (r, rel) => {
    if (typeof rel !== 'string') throw new Error('refused: path must be a string');
    return readProjectFile(projectRoot(r), rel);
  });
  handle(INVOKE.fsReadBytes, (r, rel) => {
    if (typeof rel !== 'string') throw new Error('refused: path must be a string');
    return readProjectBytes(projectRoot(r), rel);
  });
  handle(INVOKE.fsWrite, (r, rel, text, format, expect) => {
    if (typeof rel !== 'string' || typeof text !== 'string') throw new Error('refused: bad arguments');
    if (format !== null && !isTextFormat(format)) throw new Error('refused: bad format');
    if (expect !== null && !isStamp(expect)) throw new Error('refused: bad stamp');
    return writeProjectFile(projectRoot(r), rel, text, format, expect).then(async (result) => {
      // The watcher must not report this save back as a change made by another program.
      if (result.ok) r.watcher?.ownWrite(normalizeFileId(rel), result.stamp);
      // The project's settings were edited in the editor: they apply at once.
      if (result.ok && normalizeFileId(rel) === PROJECT_FILE) await windows.refreshProject(r).catch((err) => console.error(err));
      return result;
    });
  });

  // File → Save As…: the path written is the answer of main's own save panel, never the window's
  handle(INVOKE.fsSaveAs, (r, request) => windows.saveAs(r, request));

  handle(INVOKE.settingsGet, () => rendererView(settings.get()));
  handle(INVOKE.settingsSet, async (_r, patch) => {
    await settings.update((s) => {
      applyRendererPatch(s, (patch ?? {}) as Parameters<typeof applyRendererPatch>[1]);
    });
    return rendererView(settings.get());
  });

  // A slot is one of the window's sessions (one per document it keeps): at most CORE_SLOTS, each a
  // session in the core. Whether the project may run programs is main's grant, told to the core.
  const slotOf = coreSlot;
  on(SEND.coreConnect, (r, event, raw) => {
    const slot = raw === undefined ? 0 : slotOf(raw);
    if (r.project && slot !== null) core.connect(r.id, r.project.root, event.sender, slot, r.project.build.nativePrograms === true);
  });
  on(SEND.coreDisconnect, (r, _event, raw) => {
    const slot = slotOf(raw);
    if (slot !== null) core.disconnectSlot(r.id, slot);
  });
  on(SEND.coreShow, (r, _event, raw) => {
    const slot = slotOf(raw);
    if (slot !== null) core.show(r.id, slot);
  });
  // View → Scale Text: the size shown, which Larger and Smaller go on from
  on(SEND.windowTextSize, (r, _event, px) => setShownTextSize(r, typeof px === 'number' && px >= 8 && px <= 32 ? px : null));
  // View → Fit Editor: a wider or narrower window, as far as the screen allows (not in full screen)
  handle(INVOKE.windowChangeWidth, (r, dx) => changeWidth(r.win, typeof dx === 'number' && Number.isFinite(dx) ? Math.max(-10_000, Math.min(dx, 10_000)) : 0));
  // a notice's "About Wrapping": the help at one of its sections (an anchor, nothing else)
  on(SEND.windowOpenHelp, (_r, _event, anchor) => {
    if (typeof anchor === 'string' && /^[a-z0-9-]{1,80}$/.test(anchor)) ctx.openHelp?.(anchor);
  });
  on(SEND.windowSetDirty, (r, _event, dirty) => {
    r.dirty = dirty === true;
    if (process.platform === 'darwin' && !r.win.isDestroyed()) r.win.setDocumentEdited(r.dirty);
  });
  on(SEND.windowCloseAfterSave, (r) => windows.closeAfterSave(r));
  // File → Close Tab with one tab or none: the window closes by the ordinary path (the prompt about unsaved changes included)
  on(SEND.windowClose, (r) => {
    if (!r.win.isDestroyed()) r.win.close();
  });
}

/**
 * Ask the user, in main's own dialog, to give a project a right, and keep it: running programs in
 * main's grant store (programs.ts). Then the window gets the new build settings. (Reading files
 * outside the project is asked path by path: `WindowManager.allowOutside`.)
 */
export async function requestTrust(
  windows: WindowManager,
  settings: UserSettingsStore,
  record: WindowRecord,
  kind: TrustKind,
): Promise<boolean> {
  void settings;
  if (!record.project || !windows.prompts || record.win.isDestroyed()) return false;
  if (kind === 'programs') return windows.allowPrograms(record);
  return false;
}
