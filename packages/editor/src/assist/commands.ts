/**
 * The editor-assistance commands as plain functions of the editor view (docs/09 §7,
 * "Assistance"), for the command registry and the menus:
 *
 *   edit.recenter      recenter        Ctrl-L on a Mac (Emacs's C-l), no key elsewhere
 *   edit.tidy-table    tidyTable       line up `&` and `\\` of the table at the cursor
 *   edit.complete      startCompletion Ctrl-Space (CodeMirror's)
 *   view.typewriter    (a setting: `editor.typewriter`; the pane applies it)
 *   spelling.toggle    (a setting: `editor.spellcheck`; main applies it to the checker)
 *   edit.paste-image   (main reads the clipboard; the pane inserts the figure)
 */

import { startCompletion } from '@codemirror/autocomplete';
import type { ChangeSpec, EditorState, TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { wrapSettings } from '../wrap.ts';
import { tidyTable } from './tidy-table.ts';
import { recenter } from './typewriter.ts';

export { recenter };

/** The transaction of Tidy Table at the cursor, or why there is none. One undo step; not re-wrapped. */
export function tidyTableSpec(state: EditorState): { ok: true; spec: TransactionSpec; rows: number; env: string } | { ok: false; reason: string } {
  const settings = state.facet(wrapSettings);
  const r = tidyTable(state.doc.toString(), state.selection.main.head, { wrap: settings, tabWidth: settings.tabWidth });
  if (!r.ok) return { ok: false, reason: r.reason };
  // 'tidy' is no input event: the wrap filter and the pair filters leave the transaction alone
  return { ok: true, rows: r.rows, env: r.env, spec: { changes: r.changes as ChangeSpec[], userEvent: 'tidy', scrollIntoView: true } };
}

/** Tidy Table; the reason when the table is left alone is given to `report`. */
export function tidyTableCommand(view: EditorView, report?: (message: string, ok: boolean) => void): boolean {
  const r = tidyTableSpec(view.state);
  if (!r.ok) {
    report?.(r.reason, false);
    return false;
  }
  const n = (r.spec.changes as unknown[]).length;
  if (n > 0) view.dispatch(r.spec);
  report?.(n > 0 ? `The ${r.env} is lined up (${r.rows} rows).` : `The ${r.env} is already lined up.`, true);
  return true;
}

/** Open the completion list where the cursor is (it opens by itself only in the contexts it serves). */
export function complete(view: EditorView): boolean {
  return startCompletion(view);
}
