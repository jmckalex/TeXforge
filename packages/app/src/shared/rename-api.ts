/**
 * Edit → Rename Label or Citation Key… (docs/11 §5, "Renaming a label or a citation key"): main's
 * part, `window.texforge.rename`. Files inside the project are found with Find in Project's search
 * and changed as its Replace changes them (shared/project-search.ts, project-tools-api.ts); what is
 * here is for the bibliographies a document names outside the project folder: read for the
 * preview, and changed only when the user ticked one there and then confirms main's own question
 * (the one write outside the project TeXforge makes, docs/11 §3). Handled in main/rename.ts, which
 * checks every argument.
 */

import type { FileStampLike } from './project-tools-api.ts';

export const RENAME_INVOKE = {
  bibliographies: 'rename:bibliographies',
  writeBibliography: 'rename:write-bibliography',
  undoBibliography: 'rename:undo-bibliography',
} as const;

/** The largest bibliography outside the project that is read for a rename. */
export const RENAME_BIB_MAX_BYTES = 16 * 1024 * 1024;

/**
 * What main found for one name the document gives `\bibliography` or `\addbibresource`: inside the
 * project (Find in Project's search reads it), outside it (its text, for the preview), or why not.
 */
export type RenameBib =
  | { name: string; status: 'inside'; path: string }
  | { name: string; status: 'outside'; path: string; text: string; stamp: FileStampLike }
  | { name: string; status: 'missing' | 'refused' | 'error'; path: string | null; message: string };

/** Rename `from` to `to` at these places of a bibliography outside the project (as it was read: `stamp`). */
export interface RenameBibWrite {
  /** The name as the document gives it; main finds the file again from it. */
  name: string;
  /** The file's full path, as main gave it with its text. */
  path: string;
  stamp: FileStampLike;
  from: string;
  to: string;
  /** Where `from` is written, in the text main gave. */
  places: Array<{ from: number; to: number }>;
}

export type RenameBibReply =
  | { ok: true; path: string; count: number }
  | { ok: false; path: string; reason: 'cancelled' | 'changed' | 'refused' | 'io'; message: string };

export type RenameUndoReply = { ok: true; path: string } | { ok: false; path: string; message: string };

export interface RenameApi {
  /** The bibliographies these names point to (at most 64). */
  bibliographies(names: string[]): Promise<RenameBib[]>;
  /** Change a bibliography outside the project (main asks first). */
  writeBibliography(request: RenameBibWrite): Promise<RenameBibReply>;
  /** Put it back as it was before the last change, if nothing changed it since. */
  undoBibliography(path: string): Promise<RenameUndoReply>;
}
