/**
 * Edit → Rename Label or Citation Key…, main's side (shared/rename-api.ts): bibliographies outside
 * the project, read and, when the user ticked one in the preview and says yes to main's own
 * question, changed (rename-bib.ts has the checks). Every handler identifies its window by the
 * sender, works for that window's project, and checks what it is sent.
 */

import path from 'node:path';

import { ipcMain, type IpcMainInvokeEvent } from 'electron';

import { RENAME_INVOKE, type RenameBibReply, type RenameUndoReply } from '../shared/rename-api.ts';
import type { BibContext, BibService } from './assist/bib-service.ts';
import { projectLinks } from './files.ts';
import { linkedOutsideBibs } from './linked-bib.ts';
import { ask } from './prompt.ts';
import { renameBibliographies, renameInBibliography, undoRenameInBibliography, type RenameDone } from './rename-bib.ts';
import type { WindowManager, WindowRecord } from './windows.ts';

export interface RenameContext {
  windows: WindowManager;
  bibs: BibService;
  headless: boolean;
  /** The user's `bib.treatLinkedAsProject` (main's settings, read at each request). */
  editsLinkedBibs?: () => boolean;
}

export function registerRename(ctx: RenameContext): void {
  const { windows, bibs, headless } = ctx;
  /** Undo per window: the file's path → what was there before. */
  const undo = new Map<number, Map<string, RenameDone>>();

  const sender = (event: IpcMainInvokeEvent): WindowRecord => {
    const record = windows.fromSender(event.sender, event.senderFrame?.url);
    if (!record) throw new Error('refused: the request did not come from a TeXforge window');
    return record;
  };
  const handle = (channel: string, fn: (record: WindowRecord, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => fn(sender(event), ...args));
  };
  const contextOf = (record: WindowRecord): BibContext => {
    const p = record.project;
    if (!p) throw new Error('this window has no project');
    return { root: p.root, main: p.main, outside: p.build.outside ?? 'any', covers: (f: string) => windows.outside.covers(p.root, f) };
  };

  handle(RENAME_INVOKE.bibliographies, (record, names) => {
    const c = contextOf(record);
    // with bib.treatLinkedAsProject, a .bib link in the project to a .bib file outside it is inside (linked-bib.ts)
    const linked = ctx.editsLinkedBibs?.() === true ? () => projectLinks(c.root).then((l) => linkedOutsideBibs(c.root, l)) : undefined;
    return renameBibliographies(c, bibs, names, linked);
  });

  handle(RENAME_INVOKE.writeBibliography, (record, raw): Promise<RenameBibReply> =>
    renameInBibliography(
      contextOf(record),
      bibs,
      raw,
      async (o) => {
        const changes = o.count === 1 ? 'one place' : `${o.count} places`;
        const answer = await ask(headless, 'rename-outside', record.win, {
          type: 'warning',
          message: `Change ${path.basename(o.path)}, outside the project?`,
          detail: `${o.path}\n\nThe citation key “${o.from}” becomes “${o.to}” in ${changes}. Other documents that use this bibliography and cite “${o.from}” will need the new key too.`,
          buttons: ['Change', 'Cancel'],
          defaultId: 0,
          cancelId: 1,
        });
        return answer === 0;
      },
      (d) => {
        let m = undo.get(record.id);
        if (!m) {
          m = new Map<string, RenameDone>();
          undo.set(record.id, m);
          record.win.once('closed', () => undo.delete(record.id));
        }
        m.set(d.path, d);
      },
    ),
  );

  handle(RENAME_INVOKE.undoBibliography, async (record, raw): Promise<RenameUndoReply> => {
    const file = typeof raw === 'string' ? raw : '';
    const d = undo.get(record.id)?.get(file);
    if (!d) return { ok: false, path: file, message: `nothing to undo in ${path.basename(file) || 'that file'}` };
    const reply = await undoRenameInBibliography(d);
    if (reply.ok) undo.get(record.id)?.delete(file);
    return reply;
  });
}
