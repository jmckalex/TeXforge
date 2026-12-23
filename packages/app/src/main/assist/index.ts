/**
 * Main's side of editing assistance (docs/09 §7 "Assistance"; shared/assist-api.ts): the
 * bibliographies for citation completion, images dropped and pasted, the clipboard for the paste
 * commands, the spell checker's setting and menu, and the registry commands that switch typewriter
 * mode and spelling.
 *
 * Every handler identifies the window by its sender, as ipc.ts does, and works inside that
 * window's project; nothing the renderer sends is trusted for its shape.
 */

import path from 'node:path';

import { clipboard, ipcMain, session, shell, type IpcMainInvokeEvent } from 'electron';

import { ASSIST_EVENT, ASSIST_INVOKE, type BibResult, type ClipboardContent } from '../../shared/assist-api.ts';
import type { BibPanelData } from '../../shared/bib-panel-api.ts';
import type { UserSettingsStore } from '../settings.ts';
import type { WindowManager, WindowRecord } from '../windows.ts';
import { BibService } from './bib-service.ts';
import { answerLint, ChktexService } from './chktex-service.ts';
import { describeDrop, savePastedImage } from './images.ts';
import { builtinTrees, PackageIndex, validPackageNames, validQueries } from './package-index.ts';
import { defaultTrees } from '../engine-scan.ts';
import { spellcheckSetting } from './commands.ts';
import { applySpellcheck, spellMenu } from './spelling.ts';

export { applySpellcheck, spellDownloadAllowed } from './spelling.ts';
export { ASSIST_MAIN_COMMANDS, spellcheckSetting } from './commands.ts';

export interface AssistContext {
  windows: WindowManager;
  settings: UserSettingsStore;
  headless: boolean;
  /** out/bib-worker.cjs; null parses on main's thread (tests). */
  workerFile: string | null;
  /** The data folder: the per-user tree, and where the quick fixes' package index is kept. */
  dataDir?: string;
  /** The lint: ChkTeX's folder (chktex.mjs, chktex.wasm, chktexrc) and out/chktex-worker.cjs; absent or null: no lint. */
  chktex?: { dir: string | null; workerFile: string | null };
}

interface Seams {
  /** Files Reveal in Finder was asked for, headless (no Finder in tests). */
  texforgeRevealed?: string[];
  /** The parse times of bibliographies, headless (the end-to-end test reports them). */
  texforgeBibTimings?: BibService['timings'];
  /**
   * What Paste as Table, Paste as LaTeX and Paste and Match Style read, headless, in place of the
   * clipboard: the end-to-end tests set it, so they never read or change the computer's clipboard.
   */
  texforgeClipboardTest?: Partial<ClipboardContent>;
}

/** The most of the clipboard's text or HTML a window is given (a spreadsheet's selection fits many times over). */
const CLIPBOARD_MAX = 8 * 1024 * 1024;

/** The clipboard's plain text and its HTML (empty when it has none). */
async function readClipboard(): Promise<ClipboardContent> {
  const text = await clipboard.readText().catch(() => '');
  let html = '';
  try {
    for (const item of await clipboard.read()) {
      if (!item.types.includes('text/html')) continue;
      const blob = await item.getType('text/html');
      html = blob instanceof Blob ? await blob.text() : '';
      break;
    }
  } catch {
    html = '';
  }
  return { text, html };
}

/**
 * The bibliography panel's view of a window's bibliographies (main/bib-panel.ts): the names its
 * document gave in its last request, read again here, and a word when they may have changed.
 */
export interface BibPanelSource {
  data(record: WindowRecord): Promise<BibPanelData>;
  onChanged(listener: (windowId: number) => void): void;
}

export function registerAssist(ctx: AssistContext): { bibs: BibService; panel: BibPanelSource } {
  const { windows, settings, headless } = ctx;
  const saved = new Map<number, Set<string>>();
  /** Per window: its project, the names its document gave last, and what they gave (to tell the panel of a change only). */
  const named = new Map<number, { root: string; names: string[]; signature: string }>();
  const panelListeners = new Set<(windowId: number) => void>();
  const tellPanel = (id: number): void => {
    for (const fn of panelListeners) fn(id);
  };
  const bibs = new BibService({
    workerFile: ctx.workerFile,
    notify: (id, file) => {
      const r = windows.all().find((w) => w.id === id);
      if (r && !r.win.isDestroyed()) r.win.webContents.send(ASSIST_EVENT.bibChanged, file);
      tellPanel(id);
    },
  });
  if (headless) (globalThis as Seams).texforgeBibTimings = bibs.timings;

  const sender = (event: IpcMainInvokeEvent): WindowRecord => {
    const record = windows.fromSender(event.sender, event.senderFrame?.url);
    if (!record) throw new Error('refused: the request did not come from a TeXforge window');
    return record;
  };
  const project = (record: WindowRecord) => {
    if (!record.project) throw new Error('this window has no project');
    return record.project;
  };
  const handle = (channel: string, fn: (record: WindowRecord, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => fn(sender(event), ...args));
  };

  const bibContext = (p: NonNullable<WindowRecord['project']>) => ({
    root: p.root,
    main: p.main,
    outside: p.build.outside ?? 'any',
    covers: (f: string) => windows.outside.covers(p.root, f),
  });
  const signature = (results: readonly BibResult[]): string =>
    results.map((x) => `${x.path ?? x.name}|${x.status === 'same' ? 'ok' : x.status}|${x.stamp ?? ''}`).join('\n');
  handle(ASSIST_INVOKE.bibs, async (r, names, known) => {
    const p = project(r);
    const results = await bibs.load(r.id, bibContext(p), names, known);
    const list = Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string').slice(0, 64) : [];
    const before = named.get(r.id);
    const sig = signature(results);
    if (!before) r.win.once('closed', () => named.delete(r.id));
    named.set(r.id, { root: p.root, names: list, signature: sig });
    if (!before || before.root !== p.root || before.signature !== sig) tellPanel(r.id);
    return results;
  });
  handle(ASSIST_INVOKE.describeDrop, (r, paths) => {
    const p = project(r);
    return describeDrop(p.root, p.main, paths);
  });
  handle(ASSIST_INVOKE.saveImage, async (r, bytes, options) => {
    const p = project(r);
    const result = await savePastedImage(p.root, p.main, bytes, options);
    if ('file' in result) {
      const set = saved.get(r.id) ?? new Set<string>();
      set.add(result.file);
      saved.set(r.id, set);
    }
    return result;
  });
  handle(ASSIST_INVOKE.reveal, (r, file) => {
    // only what this window saved (a pasted image): no way to point Finder at anything else
    if (typeof file !== 'string' || !saved.get(r.id)?.has(file)) return false;
    const abs = path.join(project(r).root, ...file.split('/'));
    if (headless) ((globalThis as Seams).texforgeRevealed ??= []).push(file);
    else shell.showItemInFolder(abs);
    return true;
  });
  // the lint: ChkTeX on a TeX file's text as the editor holds it, in a worker thread (chktex-service.ts)
  const chktex = new ChktexService({ dir: ctx.chktex?.dir ?? null, workerFile: ctx.chktex?.workerFile ?? null });
  handle(ASSIST_INVOKE.lint, (r, request) => answerLint(chktex, settings.get().lint, project(r).root, r.id, request));
  handle(ASSIST_INVOKE.spellMenu, (r, request) => spellMenu(r.win, r.win.webContents.session, headless, request));
  // the quick fixes' packages: read from the TeX trees, the same for every window
  const packages = new PackageIndex(ctx.dataDir !== undefined ? { dataDir: ctx.dataDir } : {});
  handle(ASSIST_INVOKE.definers, (_r, queries) => packages.definers(validQueries(queries)));
  // Insert → Table…'s styles: which of their packages the tree the engine will use has (the built-in
  // tree when TEXFORGE_TREE=builtin or no TeX installation is found, as core's distribution picks)
  const builtin = new PackageIndex({ ...(ctx.dataDir !== undefined ? { dataDir: ctx.dataDir } : {}), trees: () => builtinTrees(ctx.dataDir) });
  let usesBuiltin: boolean | null = null;
  handle(ASSIST_INVOKE.installed, async (_r, names): Promise<string[]> => {
    const asked = validPackageNames(names);
    usesBuiltin ??= process.env.TEXFORGE_TREE === 'builtin' || defaultTrees(ctx.dataDir).length <= 1;
    const have = await (usesBuiltin ? builtin : packages).installed();
    return asked.filter((n) => have.has(n));
  });
  // the clipboard, for the commands that paste it (the window's own paste event carries it otherwise)
  handle(ASSIST_INVOKE.clipboard, async (): Promise<ClipboardContent> => {
    const fake = headless ? (globalThis as Seams).texforgeClipboardTest : undefined;
    const read = fake ? { text: fake.text ?? '', html: fake.html ?? '' } : await readClipboard();
    return { text: read.text.length <= CLIPBOARD_MAX ? read.text : '', html: read.html.length <= CLIPBOARD_MAX ? read.html : '' };
  });

  // the spell checker follows the setting, in this session and at every change
  let on = spellcheckSetting(settings.get());
  applySpellcheck(session.defaultSession, on);
  settings.onChange((s) => {
    const next = spellcheckSetting(s);
    if (next !== on) {
      on = next;
      applySpellcheck(session.defaultSession, on);
    }
  });

  const panel: BibPanelSource = {
    async data(record) {
      const p = record.project;
      const n = named.get(record.id);
      if (!p || !n || n.root !== p.root) return { known: false, files: [], bibs: [] };
      // nothing known: every file comes back parsed (from the cache when it has not changed)
      const results = await bibs.load(record.id, bibContext(p), n.names, {});
      const out: BibPanelData = { known: true, files: [], bibs: [] };
      for (const x of results) {
        const status = x.status === 'same' ? 'ok' : x.status;
        out.files.push({ name: x.name, path: x.path, status, ...(x.message ? { message: x.message } : {}), ...(x.count !== undefined ? { count: x.count } : {}) });
        if (x.status === 'ok' && x.packed) out.bibs.push(x.packed);
      }
      return out;
    },
    onChanged(listener) {
      panelListeners.add(listener);
    },
  };
  return { bibs, panel };
}
