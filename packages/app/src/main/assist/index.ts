/**
 * Main's side of editing assistance (docs/09 §7 "Assistance"; shared/assist-api.ts): the
 * bibliographies for citation completion, images dropped and pasted, the spell checker's
 * setting and menu, and the registry commands that switch typewriter mode and spelling.
 *
 * Every handler identifies the window by its sender, as ipc.ts does, and works inside that
 * window's project; nothing the renderer sends is trusted for its shape.
 */

import path from 'node:path';

import { ipcMain, session, shell, type IpcMainInvokeEvent } from 'electron';

import { ASSIST_EVENT, ASSIST_INVOKE } from '../../shared/assist-api.ts';
import type { UserSettingsStore } from '../settings.ts';
import type { WindowManager, WindowRecord } from '../windows.ts';
import { BibService } from './bib-service.ts';
import { describeDrop, savePastedImage } from './images.ts';
import { spellcheckSetting } from './commands.ts';
import { applySpellcheck, spellMenu } from './spelling.ts';

export { spellDownloadAllowed } from './spelling.ts';
export { ASSIST_MAIN_COMMANDS, spellcheckSetting } from './commands.ts';

export interface AssistContext {
  windows: WindowManager;
  settings: UserSettingsStore;
  headless: boolean;
  /** out/bib-worker.cjs; null parses on main's thread (tests). */
  workerFile: string | null;
}

interface Seams {
  /** Files Reveal in Finder was asked for, headless (no Finder in tests). */
  texforgeRevealed?: string[];
  /** The parse times of bibliographies, headless (the end-to-end test reports them). */
  texforgeBibTimings?: BibService['timings'];
}

export function registerAssist(ctx: AssistContext): BibService {
  const { windows, settings, headless } = ctx;
  const saved = new Map<number, Set<string>>();
  const bibs = new BibService({
    workerFile: ctx.workerFile,
    notify: (id, file) => {
      const r = windows.all().find((w) => w.id === id);
      if (r && !r.win.isDestroyed()) r.win.webContents.send(ASSIST_EVENT.bibChanged, file);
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

  handle(ASSIST_INVOKE.bibs, (r, names, known) => {
    const p = project(r);
    const outside = p.build.outside ?? 'any';
    return bibs.load(r.id, { root: p.root, main: p.main, outside, covers: (f) => windows.outside.covers(p.root, f) }, names, known);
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
  handle(ASSIST_INVOKE.spellMenu, (r, request) => spellMenu(r.win, r.win.webContents.session, headless, request));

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
  return bibs;
}
