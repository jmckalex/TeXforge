/**
 * The editor's side of the project tools (handover/project-tools.md): the change marks' gutter,
 * the listener the word count and the change marks use to follow the text and the selection,
 * and the user events of the tools' edits.
 */

import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

export {
  changeGutter, changeMarksField, changeMarksOf, changeSnapshot, clearChangeHunks, hunkAtLine, openChangeHunk, revertSpec, setChangeHunks, REVERT_EVENT,
  type ChangeHunk,
} from './changes.ts';

/**
 * Find in Project's replacements. Not typing (`input…`) and not deleting (`delete…`): the hard
 * wrap (wrap.ts `editKind`) refills nothing and the environment rename (pairs.ts) renames
 * nothing; the replacement is inserted exactly as written.
 */
export const REPLACE_EVENT = 'replace.project';

export interface ToolsUpdate {
  docChanged: boolean;
  selectionSet: boolean;
  /** The selection's ranges (empty ranges are cursors). */
  ranges: ReadonlyArray<{ from: number; to: number }>;
  /** The cursor's 1-based line. */
  line: number;
  text(from?: number, to?: number): string;
  length: number;
}

/** Calls `f` after every update of the editor on screen that changes the text or the selection. */
export function toolsListener(f: (u: ToolsUpdate) => void): Extension {
  return EditorView.updateListener.of((u) => {
    if (!u.docChanged && !u.selectionSet) return;
    const state = u.state;
    f({
      docChanged: u.docChanged,
      selectionSet: u.selectionSet,
      ranges: state.selection.ranges.map((r) => ({ from: r.from, to: r.to })),
      line: state.doc.lineAt(state.selection.main.head).number,
      text: (from = 0, to = state.doc.length) => state.sliceDoc(from, to),
      length: state.doc.length,
    });
  });
}
