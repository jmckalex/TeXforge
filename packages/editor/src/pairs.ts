/**
 * Pairs (docs/09 §7): `{`, `[` and `$` close themselves (CodeMirror's `closeBrackets`, with
 * the brackets the language names); a backtick closes with a straight quote, TeX's quotes
 * (`` ` `` … `'`, and ``` `` ``` … `''`); `\begin{x}` gets its `\end{x}` from Enter
 * (`insertNewlineTeX` in wrap.ts); renaming either of a matched `\begin{x}` … `\end{x}`
 * renames the other in the same transaction.
 */

import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { EditorSelection, EditorState, Prec, Transaction, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { envTagAt, matchingEnvTag } from './latex.ts';

/** Typing a backtick: insert `` `' `` with the cursor between (or `` ``'' `` after a pair just opened). */
const quoteInput = EditorView.inputHandler.of((view, from, to, text) => {
  if (view.composing || view.state.readOnly) return false;
  const state = view.state;
  if (text === '`') {
    if (state.selection.ranges.length !== 1 || from !== to) return false;
    const before = state.sliceDoc(from - 1, from);
    const after = state.sliceDoc(to, to + 1);
    if (before === '\\') return false;
    if (before === '`' && after === "'") {
      view.dispatch({ changes: { from, insert: "`'" }, selection: EditorSelection.cursor(from + 1), userEvent: 'input.type', scrollIntoView: true });
      return true;
    }
    if (after !== '' && !/[\s)\]}.,;:!?'"]/.test(after)) return false;
    view.dispatch({ changes: { from, insert: "`'" }, selection: EditorSelection.cursor(from + 1), userEvent: 'input.type', scrollIntoView: true });
    return true;
  }
  if (text === "'" && from === to && state.selection.ranges.length === 1) {
    // step over a closing quote a backtick inserted: more backticks than quotes before it on the line
    const line = state.doc.lineAt(from);
    const before = line.text.slice(0, from - line.from);
    const count = (re: RegExp): number => (before.match(re) ?? []).length;
    if (state.sliceDoc(to, to + 1) === "'" && count(/`/g) > count(/'/g)) {
      view.dispatch({ selection: EditorSelection.cursor(from + 1), userEvent: 'input.type' });
      return true;
    }
  }
  return false;
});

/** Is this a user's edit (typing, deleting, completing, pasting)? */
function userEdit(tr: Transaction): boolean {
  const ev = tr.annotation(Transaction.userEvent);
  return ev !== undefined && (ev.startsWith('input') || ev.startsWith('delete'));
}

/**
 * Renaming one of a matched `\begin{x}` / `\end{x}` renames the other: a change that stays
 * inside the name of one tag is copied to its partner, in the same transaction.
 */
export const environmentRename = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !userEdit(tr)) return tr;
  const ranges: Array<[number, number]> = [];
  tr.changes.iterChangedRanges((fromA, toA) => ranges.push([fromA, toA]));
  if (ranges.length !== 1) return tr;
  const [fromA, toA] = ranges[0]!;
  const start = tr.startState;
  const tag = envTagAt(start, fromA);
  if (tag === null || fromA < tag.nameFrom || toA > tag.nameTo) return tr;
  const other = matchingEnvTag(start, tag);
  if (other === null) return tr;
  const newFrom = tr.changes.mapPos(tag.nameFrom, -1);
  const newTo = tr.changes.mapPos(tag.nameTo, 1);
  const name = tr.newDoc.sliceString(newFrom, newTo);
  if (/[{}\\%\n]/.test(name) || name === other.name) return tr;
  return [tr, { changes: { from: tr.changes.mapPos(other.nameFrom, 1), to: tr.changes.mapPos(other.nameTo, -1), insert: name }, sequential: true }];
});

export function pairs(): Extension {
  return [closeBrackets(), Prec.high(keymap.of(closeBracketsKeymap)), quoteInput, environmentRename];
}
