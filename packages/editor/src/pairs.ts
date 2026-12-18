/**
 * Pairs (docs/09 §7): `{`, `[` and `$` close themselves (CodeMirror's `closeBrackets`, with
 * the brackets the language names); in text a backtick closes with a straight quote, TeX's
 * quotes (`` ` `` … `'`, and ``` `` ``` … `''`), and in mathematics it is itself; a `$|$` just
 * typed is an inline formula being written, not `$$` (`typedDollars`);
 * `\begin{x}` gets its `\end{x}` from Enter
 * (`insertNewlineTeX` in wrap.ts); renaming either of a matched `\begin{x}` … `\end{x}`
 * renames the other in the same transaction.
 */

import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { EditorSelection, EditorState, MapMode, Prec, StateField, Transaction, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { dollarFields, envTagAt, matchingEnvTag, type DollarField } from './latex.ts';
import { contextFactsAt } from './snippets/tex-context.ts';

/**
 * What typing `text` over [from, to) does when it is a backtick or a straight quote, or null for
 * the usual input. In text a backtick opens TeX's quotes: `` `' `` with the cursor between (or
 * ``` ``'' ``` after a pair just opened), and a straight quote steps over the closing one. In
 * mathematics (as snippets' `context math` reads it: not in `\text{…}` or a comment) a backtick
 * is itself, so that AUCTeX's keys (`` `a `` for `\alpha`, the shipped snippets) can follow it.
 */
export function quoteSpec(state: EditorState, from: number, to: number, text: string): TransactionSpec | null {
  if (text === '`') {
    if (state.selection.ranges.length !== 1 || from !== to) return null;
    const before = state.sliceDoc(from - 1, from);
    const after = state.sliceDoc(to, to + 1);
    if (before === '\\') return null;
    if (contextFactsAt(state, from).math !== null) return null;
    if (before === '`' && after === "'") {
      return { changes: { from, insert: "`'" }, selection: EditorSelection.cursor(from + 1), userEvent: 'input.type', scrollIntoView: true };
    }
    if (after !== '' && !/[\s)\]}.,;:!?'"]/.test(after)) return null;
    return { changes: { from, insert: "`'" }, selection: EditorSelection.cursor(from + 1), userEvent: 'input.type', scrollIntoView: true };
  }
  if (text === "'" && from === to && state.selection.ranges.length === 1) {
    // step over a closing quote a backtick inserted: more backticks than quotes before it on the line
    const line = state.doc.lineAt(from);
    const before = line.text.slice(0, from - line.from);
    const count = (re: RegExp): number => (before.match(re) ?? []).length;
    if (state.sliceDoc(to, to + 1) === "'" && count(/`/g) > count(/'/g)) {
      return { selection: EditorSelection.cursor(from + 1), userEvent: 'input.type' };
    }
  }
  return null;
}

const quoteInput = EditorView.inputHandler.of((view, from, to, text) => {
  if (view.composing || view.state.readOnly) return false;
  const spec = quoteSpec(view.state, from, to, text);
  if (spec === null) return false;
  view.dispatch(spec);
  return true;
});

/**
 * `$` pairs just typed: the pairing turns a typed `$` into `$|$`, which the tokeniser would read
 * as `$$`, display mathematics, colouring the rest of the paragraph until something is typed
 * inside. Each pair is kept, by its two dollars, from the keystroke that typed both while a
 * cursor stands between them; while it is empty, the tokeniser reads it as an empty inline
 * formula (latex.ts `dollarFields`), as it does mk's field. A cursor that leaves, either dollar
 * deleted, or anything but typing (a paste, an undo) does not make one: `$$` typed on purpose
 * (the second `$` steps over the closing one) and `$$` with something in it stay display
 * mathematics. CodeMirror's own record of the brackets it closed is private, hence this one.
 */
const typedDollars = StateField.define<ReadonlyArray<readonly [number, number]>>({
  create: () => [],
  update(pairs, tr) {
    if (!tr.docChanged && !tr.selection) return pairs;
    const doc = tr.newDoc;
    const sel = tr.newSelection;
    const out: Array<readonly [number, number]> = [];
    for (const [o, c] of pairs) {
      const a = tr.changes.mapPos(o, 1, MapMode.TrackDel);
      const b = tr.changes.mapPos(c, 1, MapMode.TrackDel);
      if (a !== null && b !== null) out.push([a, b]);
    }
    if (tr.docChanged && tr.isUserEvent('input.type')) {
      // a `$$` this keystroke made, both dollars new, with a cursor between them
      const fresh: Array<[number, number]> = [];
      tr.changes.iterChangedRanges((_fa, _ta, fromB, toB) => fresh.push([fromB, toB]));
      for (const r of sel.ranges) {
        const h = r.head;
        if (r.empty && doc.sliceString(h - 1, h + 1) === '$$' && fresh.some(([f, t]) => f <= h - 1 && t >= h + 1) && !out.some(([o]) => o === h - 1)) out.push([h - 1, h]);
      }
    }
    const kept = out.filter(([o, c]) => c > o && doc.sliceString(o, o + 1) === '$' && doc.sliceString(c, c + 1) === '$' && sel.ranges.some((r) => r.empty && r.head > o && r.head <= c));
    return kept.length === pairs.length && kept.every(([o, c], i) => o === pairs[i]![0] && c === pairs[i]![1]) ? pairs : kept;
  },
});

/** The empty pairs just typed, for the tokeniser (latex.ts `dollarFields`). */
const typedDollarFields = dollarFields.compute([typedDollars], (state): readonly DollarField[] => {
  const out: DollarField[] = [];
  for (const [o, c] of state.field(typedDollars)) {
    if (c !== o + 1) continue;
    const line = state.doc.lineAt(c);
    out.push({ line: line.number, text: line.text, column: c - line.from });
  }
  return out;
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
  return [closeBrackets(), Prec.high(keymap.of(closeBracketsKeymap)), quoteInput, environmentRename, typedDollars, typedDollarFields];
}
