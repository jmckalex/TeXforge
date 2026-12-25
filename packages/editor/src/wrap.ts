/**
 * Hard wrap in the editor (docs/09 §6). A transaction filter sees the user's change and appends
 * the wrap engine's changes to the *same* transaction: one undo step undoes the keystroke with
 * the re-breaking it caused, the selection is mapped through both, and the session receives
 * one change set. It acts only on user input (typing, pasting, deleting), never on
 * programmatic changes, undo or redo, and is silent where the engine is (an unbalanced block,
 * a file the scanner refuses).
 *
 * The engine is `@texforge/wrap`. Its `WrapIndex` is kept in a state field and updated with
 * each change, so a keystroke scans only the paragraph it is in (docs/09 §6, "Speed").
 */

import {
  Annotation, ChangeSet, EditorSelection, EditorState, Facet, Prec, RangeSetBuilder, StateEffect, StateField, Transaction,
  type ChangeDesc, type ChangeSpec, type Extension, type StateCommand, type Text, type TransactionSpec,
} from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import {
  Decoration, EditorView, keymap, layer, RectangleMarker, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate,
} from '@codemirror/view';
import {
  formatChanges, formatParagraph, formatRange, KEPT_BREAK, resolveSettings, unwrap, WrapIndex, type Change, type EditInfo, type TextEdit,
  type UnwrapResult, type WrapSettings,
} from '@texforge/wrap';
import { columnMeasured, columnPx } from './column-width.ts';

// ---------------------------------------------------------------- settings

/** The wrap settings of a buffer: the project's, then the editor's own overrides (later wins). */
export const wrapSettings = Facet.define<Partial<WrapSettings>, WrapSettings>({
  combine: (values) => resolveSettings(Object.assign({}, ...values)),
});

/**
 * Why hard wrap leaves this buffer alone whatever the mode (a `.bib` file: bib/editor.ts), or
 * null. Such a buffer also gives `wrapSettings` the soft mode, so nothing here changes it; this
 * says why, for the header.
 */
export const wrapPaused = Facet.define<string, string | null>({ combine: (v) => v[0] ?? null });

/** Show the ruler at the fill column (in every mode: hard wrap's column, or soft wrap's bound). */
export const wrapRuler = Facet.define<boolean, boolean>({ combine: (v) => v.length === 0 || v[v.length - 1]! });

/** Wrap to Window Width (`editor.wrapToWindow`): soft-wrapped rows break at the editor's edge, not at the column (soft-wrap.ts). */
export const wrapToWindow = Facet.define<boolean, boolean>({ combine: (v) => v.some(Boolean) });

/** Whether the ruler is drawn: not where soft wrap runs to the editor's edge. Hard wrap's stays. */
export const rulerShown = (state: EditorState): boolean => state.facet(wrapRuler) && !(state.facet(wrapToWindow) && state.facet(wrapSettings).mode === 'soft');

// ---------------------------------------------------------------- the index

interface IndexValue {
  /** The index of some earlier document, or null before the first use. */
  index: WrapIndex | null;
  /** The changes from that document to this one. */
  pending: ChangeDesc | null;
}

const setIndex = StateEffect.define<IndexValue>();

const indexField = StateField.define<IndexValue>({
  create: () => ({ index: null, pending: null }),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setIndex)) return e.value;
    if (!tr.docChanged || value.index === null) return value;
    return { index: value.index, pending: value.pending ? value.pending.composeDesc(tr.changes.desc) : tr.changes.desc };
  },
});

function editsOf(desc: ChangeDesc): TextEdit[] {
  const out: TextEdit[] = [];
  desc.iterChangedRanges((fromA, toA, fromB, toB) => out.push({ fromA, toA, fromB, toB }));
  return out;
}

const memo = new WeakMap<IndexValue, WrapIndex>();

/** The wrap index of a state's document, with the state's settings. */
export function wrapIndexOf(state: EditorState): WrapIndex {
  const settings = state.facet(wrapSettings);
  const v = state.field(indexField, false);
  let idx = v ? memo.get(v) : undefined;
  if (idx === undefined) {
    const text = state.doc.toString();
    if (!v || v.index === null) idx = WrapIndex.build(text, settings);
    else idx = v.pending ? v.index.withSettings(settings).update(text, editsOf(v.pending)) : v.index;
  }
  idx = idx.withSettings(settings);
  if (v) memo.set(v, idx);
  return idx;
}

/** A transaction that stores the index of the current document (to build it ahead of the first keystroke). */
export function primeWrapIndex(state: EditorState): TransactionSpec {
  return { effects: setIndex.of({ index: wrapIndexOf(state), pending: null }), annotations: Transaction.addToHistory.of(false) };
}

export interface WrapStatus {
  mode: WrapSettings['mode'];
  column: number;
  /** The wrapper may change this file. */
  active: boolean;
  /** Why it may not (the scanner refuses the file: docs/09 §3.0). */
  reason?: string;
}

export function wrapStatus(state: EditorState): WrapStatus {
  const s = state.facet(wrapSettings);
  const paused = state.facet(wrapPaused);
  if (paused !== null) return { mode: s.mode, column: s.column, active: false, reason: paused };
  if (s.mode === 'soft') return { mode: s.mode, column: s.column, active: false };
  const idx = wrapIndexOf(state);
  const reason = idx.reason;
  return reason === undefined ? { mode: s.mode, column: s.column, active: true } : { mode: s.mode, column: s.column, active: false, reason };
}

// ---------------------------------------------------------------- the filter

/** The kind of user edit a transaction is, for the engine; null for anything else. */
export function editKind(tr: Transaction): EditInfo['kind'] | null {
  if (tr.annotation(Transaction.addToHistory) === false) return null;
  const ev = tr.annotation(Transaction.userEvent);
  if (ev === undefined) return null;
  if (ev === 'input.paste' || ev === 'input.drop' || ev === 'move.drop') return 'paste';
  if (ev === 'input.type' || ev === 'input.complete' || ev === 'input') return 'type';
  if (ev === 'delete.dedent') return null;
  if (ev === 'delete' || ev.startsWith('delete.')) return 'delete';
  return null;
}

/**
 * The wrap engine's changes for a user transaction, and the index after it; null when the
 * wrapper does not act. Exported for tests: the filter is this, appended to the transaction.
 */
export function wrapChangesFor(tr: Transaction): { changes: Change[]; index: WrapIndex; kind: EditInfo['kind'] } | null {
  if (!tr.docChanged) return null;
  const kind = editKind(tr);
  if (kind === null) return null;
  const settings = tr.startState.facet(wrapSettings);
  if (settings.mode === 'soft') return null;
  const v = tr.startState.field(indexField, false);
  if (v === undefined) return null;
  const text = tr.newDoc.toString();
  let index: WrapIndex;
  if (v.index === null) index = WrapIndex.build(text, settings);
  else {
    const desc = v.pending ? v.pending.composeDesc(tr.changes.desc) : tr.changes.desc;
    index = v.index.withSettings(settings).update(text, editsOf(desc));
  }
  const ranges: Array<{ from: number; to: number }> = [];
  tr.changes.iterChanges((_fa, _ta, fb, tb) => ranges.push({ from: fb, to: tb }));
  const changes = index.rewrapAfterEdit({ ranges, kind, cursor: tr.newSelection.main.head });
  return { changes, index, kind };
}

/**
 * On a transaction in which hard wrap put a line break into the text being typed (not a paste, not
 * a deletion): where the line it began starts, in the transaction's new document. The pane asks
 * then, once, whether the user wants hard wrap or soft (the first-wrap question).
 */
export const hardWrapBroke = Annotation.define<number>();

/** The user's own changes of a transaction the hard wrap added changes to (`beforeHardWrap`). */
const userChanges = Annotation.define<ChangeDesc>();

/** Where the first line break among the wrap's changes ends, in the document after them; -1 for none. */
function brokeAt(set: ChangeSet): number {
  let at = -1;
  set.iterChanges((_fa, _ta, fromB, _tb, inserted) => {
    if (at >= 0) return;
    const i = inserted.toString().indexOf('\n');
    if (i >= 0) at = fromB + i + 1;
  });
  return at;
}

const wrapFilter = EditorState.transactionFilter.of((tr) => {
  const r = wrapChangesFor(tr);
  if (r === null) return tr;
  if (r.changes.length === 0) return [tr, { effects: setIndex.of({ index: r.index, pending: null }) }];
  const set = ChangeSet.of(r.changes, r.index.text.length);
  const at = r.kind === 'type' ? brokeAt(set) : -1;
  return [tr, {
    changes: set, sequential: true, effects: setIndex.of({ index: r.index, pending: set.desc }),
    annotations: [userChanges.of(tr.changes.desc), ...(at >= 0 ? [hardWrapBroke.of(at)] : [])],
  }];
});

/**
 * If the hard wrap made changes of its own in this transaction: what the user alone changed,
 * without them; else null.
 */
export function beforeHardWrap(tr: Transaction): ChangeDesc | null {
  return tr.annotation(userChanges) ?? null;
}

/**
 * A transaction that repairs a selection range whose start lies after its end, or null.
 *
 * CodeMirror maps a non-empty range by mapping its start forward and its end backward
 * (`SelectionRange.map`); a range that lies wholly inside a replaced region therefore comes
 * out inverted. The history makes the selection of a redo by mapping the selection before
 * the event through the event's changes, and with the wrap's changes merged into the user's
 * a replaced region can begin before the selection the user typed over (the blank before
 * it, turned into a line break). The redo then carries an inverted range, and the next edit
 * of it throws. Undo and redo skip transaction filters, so the pane repairs the selection
 * after the transaction, outside the history.
 */
export function repairSelection(state: EditorState): TransactionSpec | null {
  const ranges = state.selection.ranges;
  if (!ranges.some((r) => r.from > r.to)) return null;
  const fixed = ranges.map((r) => (r.from > r.to ? EditorSelection.cursor(r.from) : r));
  return { selection: EditorSelection.create(fixed, state.selection.mainIndex), annotations: Transaction.addToHistory.of(false) };
}

// ---------------------------------------------------------------- commands

function dispatchChanges(state: EditorState, dispatch: (tr: Transaction) => void, changes: readonly Change[]): boolean {
  if (changes.length === 0) return true;
  dispatch(state.update({ changes: changes as ChangeSpec[], userEvent: 'rewrap', scrollIntoView: true }));
  return true;
}

function merged(lists: Change[][]): Change[] {
  const all = lists.flat().sort((a, b) => a.from - b.from || a.to - b.to);
  const out: Change[] = [];
  for (const c of all) {
    const prev = out[out.length - 1];
    if (prev !== undefined && c.from < prev.to) continue; // the same paragraph twice
    if (prev !== undefined && c.from === prev.from && c.to === prev.to && c.insert === prev.insert) continue;
    out.push(c);
  }
  return out;
}

/** Re-wrap the paragraph at each cursor (docs/09 §4.2, Alt-Q); with a selection, the lines it touches. */
export const rewrapParagraph: StateCommand = ({ state, dispatch }) => {
  const s = state.facet(wrapSettings);
  if (s.mode === 'soft') return false;
  const text = state.doc.toString();
  return dispatchChanges(state, dispatch, merged(state.selection.ranges.map((r) =>
    r.empty ? formatParagraph(text, r.head, s) : formatRange(text, r.from, r.to, s))));
};

/** Re-wrap the lines each selection touches. */
export const rewrapSelection: StateCommand = ({ state, dispatch }) => {
  const s = state.facet(wrapSettings);
  if (s.mode === 'soft') return false;
  const text = state.doc.toString();
  return dispatchChanges(state, dispatch, merged(state.selection.ranges.map((r) => formatRange(text, r.from, r.to, s))));
};

/** Re-wrap the whole file. */
export const rewrapFile: StateCommand = ({ state, dispatch }) => {
  const s = state.facet(wrapSettings);
  if (s.mode === 'soft') return false;
  return dispatchChanges(state, dispatch, formatChanges(state.doc.toString(), s));
};

/**
 * What Unwrap Paragraphs did, for the pane to tell the user: the wrap package's result (lines
 * joined, paragraphs, or why nothing was changed). Given by the pane, which knows where the mode
 * in force comes from and has the window's notices.
 */
export const unwrapReport = Facet.define<(r: UnwrapResult) => void, ((r: UnwrapResult) => void) | null>({ combine: (v) => v[0] ?? null });

/**
 * Edit → Unwrap Paragraphs (docs/09 §4.2, Emacs's unfill): the paragraph at each cursor, or the
 * lines each selection touches, joined into one line each, as a fill with no column limit joins
 * them (`unwrap` of the wrap package, whatever the mode): breaks after a comment, `\\`, a kept
 * break, blank lines, `\item`, `\begin` and `\end` lines and protected regions stay. The result
 * is checked with the oracle and refused whole if it would change what TeX reads. One step of
 * Undo; not a typed edit, so hard wrap does not act on it. Always true: what it did (or why
 * nothing) goes to `unwrapReport`.
 */
export const unwrapParagraphs: StateCommand = (target) => unwrapIn(target, target.state.selection.ranges.map((x) => ({ from: x.from, to: x.to })));

/** The whole document unwrapped (`unwrapParagraphs` over all of it), as one step of Undo. */
export const unwrapDocument: StateCommand = (target) => unwrapIn(target, null);

/** The paragraph at a position unwrapped (the line the first-wrap question marked). */
export const unwrapAt = (pos: number): StateCommand => (target) => unwrapIn(target, [{ from: pos, to: pos }]);

function unwrapIn({ state, dispatch }: Parameters<StateCommand>[0], ranges: Array<{ from: number; to: number }> | null): boolean {
  const r = unwrap(state.doc.toString(), ranges, state.facet(wrapSettings));
  if (r.changes.length > 0) {
    dispatch(state.update({ changes: r.changes as ChangeSpec[], userEvent: 'rewrap.unwrap', annotations: isolateHistory.of('full'), scrollIntoView: ranges !== null }));
  }
  state.facet(unwrapReport)?.(r);
  return true;
}

// ---------------------------------------------------------------- the first-wrap mark

/** Mark the line at a position (the line hard wrap just began), or take the mark away (null). */
export const setWrapMark = StateEffect.define<number | null>();

/** The line marked while the first-wrap question is shown, mapped through the edits since. */
export const wrapMarkField = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setWrapMark)) return e.value === null ? null : Math.min(e.value, tr.newDoc.length);
    return value === null || !tr.docChanged ? value : tr.changes.mapPos(value, 1);
  },
  provide: (f) => EditorView.decorations.compute([f], (state) => {
    const at = state.field(f);
    return at === null ? Decoration.none : Decoration.set([wrapMarkDeco.range(state.doc.lineAt(at).from)]);
  }),
});

const wrapMarkDeco = Decoration.line({ class: 'cm-tf-wrapMark', attributes: { title: 'Hard wrap began this line' } });

const wrapMarkTheme = EditorView.baseTheme({
  '.cm-line.cm-tf-wrapMark': {
    backgroundColor: 'color-mix(in srgb, var(--accent, #2f6fde) 14%, transparent)',
    boxShadow: 'inset 3px 0 0 var(--accent, #2f6fde)',
  },
});

/**
 * Re-indent Lines, and Tab as AUCTeX's (docs/09 §6): each line a selection touches gets the
 * indentation the wrap engine gives it there (`indentationFor`: its level, items and braces, as
 * a rewrap would indent it, its line breaks kept); a cursor in a line's indentation moves to
 * its text, any other position stays with the text. Lines the engine leaves alone (protected
 * and verbatim regions, frozen lines; hard wrap off; a file the wrapper refuses) keep theirs.
 * False when every line is such a line, so that Tab falls through to indenting by a unit.
 * Not a typed edit: the hard-wrap filter leaves it as it is.
 */
export const reindentLines: StateCommand = ({ state, dispatch }) => {
  if (state.facet(wrapSettings).mode === 'soft') return false;
  const idx = wrapIndexOf(state);
  const doc = state.doc;
  const want = new Map<number, string | null>();
  for (const r of state.selection.ranges) {
    const first = doc.lineAt(r.from).number;
    let last = doc.lineAt(r.to).number;
    // a selection that ends at the start of a line does not take that line
    if (last > first && doc.line(last).from === r.to) last--;
    for (let n = first; n <= last; n++) if (!want.has(n)) want.set(n, idx.indentationFor(doc.line(n).from));
  }
  if ([...want.values()].every((v) => v === null)) return false;
  const changes: ChangeSpec[] = [];
  for (const [n, ind] of want) {
    if (ind === null) continue;
    const line = doc.line(n);
    const own = /^[ \t]*/.exec(line.text)![0];
    if (own !== ind) changes.push({ from: line.from, to: line.from + own.length, insert: ind });
  }
  const set = state.changes(changes);
  const ranges = state.selection.ranges.map((r) => {
    if (!r.empty) return r.map(set);
    const line = doc.lineAt(r.head);
    const ind = want.get(line.number);
    const own = /^[ \t]*/.exec(line.text)![0].length;
    if (ind === null || ind === undefined || r.head - line.from > own) return r.map(set);
    return EditorSelection.cursor(set.mapPos(line.from, -1) + ind.length);
  });
  dispatch(state.update({ changes: set, selection: EditorSelection.create(ranges, state.selection.mainIndex), userEvent: 'indent', scrollIntoView: true }));
  return true;
};

const BEGIN_AT_END = /\\begin\s*\{([^{}\\%]+)\}(?:\s*(?:\[[^\]\n]*\]|\{[^{}\n]*\}))*[ \t]*$/;

/**
 * The environment a newline at `pos` should close: the line ends at `pos` with `\begin{name}`
 * and its arguments, nothing follows on the line, and no `\end{name}` that matches it follows
 * in the next few thousand lines.
 */
export function environmentToClose(state: EditorState, pos: number): string | null {
  const line = state.doc.lineAt(pos);
  if (line.text.slice(pos - line.from).trim() !== '') return null;
  const before = line.text.slice(0, pos - line.from);
  const m = BEGIN_AT_END.exec(before);
  if (m === null) return null;
  const pct = /(^|[^\\])(\\\\)*%/.exec(before);
  if (pct !== null && pct.index + pct[0].length - 1 < m.index) return null; // in a comment
  const name = m[1]!;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(String.raw`\\(begin|end)\s*\{` + esc + String.raw`\}`, 'g');
  let depth = 1;
  const last = Math.min(state.doc.lines, line.number + 3000);
  for (let n = line.number + 1; n <= last; n++) {
    const text = state.doc.line(n).text.replace(/(^|[^\\])((?:\\\\)*)%.*$/, '$1$2');
    for (let mm = re.exec(text); mm !== null; mm = re.exec(text)) {
      depth += mm[1] === 'begin' ? 1 : -1;
      if (depth === 0) return null;
    }
  }
  return name;
}

/**
 * Enter (docs/09 §4.2: "typing a line break re-breaks nothing; the editor indents the new
 * line"). The new line gets `indentationFor` of the wrap engine, or, where the wrapper leaves
 * the line alone, the indentation of the line it was split from. Blanks after the cursor go
 * (TeX skips them at a line start). After `\begin{name}` with nothing after it, `\end{name}`
 * is inserted below, unless the environment is closed already (docs/09 §7, "Pairs").
 */
export const insertNewlineTeX: StateCommand = ({ state, dispatch }) => {
  dispatch(state.update(newlineSpec(state)));
  return true;
};

/**
 * The transaction of `insertNewlineTeX`. `inField`: Shift-Return in an insertion's field
 * (insert.ts), where only the selection is replaced (the blanks after it stay, so an empty field
 * is not swallowed) and no `\end` is added.
 */
export function newlineSpec(state: EditorState, inField = false): TransactionSpec {
  const s = state.facet(wrapSettings);
  const idx = s.mode === 'soft' ? null : wrapIndexOf(state);
  const text = idx?.text ?? '';
  const unit = s.indentStyle === 'tab' ? '\t' : ' '.repeat(Math.max(1, s.indent || 2));
  const tr = state.changeByRange((range) => {
    const from = range.from;
    let to = range.to;
    const line = state.doc.lineAt(to);
    while (!inField && to < line.to && (line.text[to - line.from] === ' ' || line.text[to - line.from] === '\t')) to++;
    const own = /^[ \t]*/.exec(inField ? state.sliceDoc(state.doc.lineAt(from).from, from) : state.doc.lineAt(from).text)![0];
    const env = !inField && (range.empty || from === range.to) ? environmentToClose(state, from) : null;
    if (env !== null) {
      const middle = '\n\n\\end{' + env + '}';
      let inner: string | null = null;
      let outer: string | null = null;
      if (idx !== null) {
        const sim = idx.update(text.slice(0, from) + middle + text.slice(to), [{ fromA: from, toA: to, fromB: from, toB: from + middle.length }]);
        inner = sim.indentationFor(from + 1);
        outer = sim.indentationFor(from + 2);
      }
      outer ??= own;
      inner ??= outer + unit;
      const insert = '\n' + inner + '\n' + outer + '\\end{' + env + '}';
      return { changes: { from, to, insert }, range: EditorSelection.cursor(from + 1 + inner.length) };
    }
    // a break typed inside a paragraph is kept (docs/09 §4.2): the line before it ends with the mark
    const mark = idx !== null && keepsTypedBreak(state, idx, from) ? KEPT_BREAK : '';
    // Return on an empty line ends the paragraph: the line before it then ends no kept break
    const unmark = idx !== null && s.keepMarkedBreaks ? strayMarkBefore(state, from) : null;
    let indent: string | null = null;
    if (idx !== null) {
      const nl = mark + '\n';
      const sim = idx.update(text.slice(0, from) + nl + text.slice(to), [{ fromA: from, toA: to, fromB: from, toB: from + nl.length }]);
      indent = sim.indentationFor(from + nl.length);
    }
    indent ??= own;
    const insert = mark + '\n' + indent;
    const shift = unmark === null ? 0 : -1;
    return {
      changes: unmark === null ? { from, to, insert } : [{ from: unmark, to: unmark + 1 }, { from, to, insert }],
      range: EditorSelection.cursor(from + shift + insert.length),
    };
  });
  return { ...tr, scrollIntoView: true, userEvent: 'input' };
}

// ---------------------------------------------------------------- kept breaks (docs/09 §3.2, §4.2)

const COMMENT_START = /(^|[^\\])(\\\\)*%/;

/**
 * Whether Return at `pos` makes a kept break: kept breaks are on, the line is one of a paragraph
 * or an `\item`'s text, it has text before `pos` outside a comment, and it does not end with the
 * mark already there.
 */
function keepsTypedBreak(state: EditorState, idx: WrapIndex, pos: number): boolean {
  if (!state.facet(wrapSettings).keepMarkedBreaks) return false;
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  if (before.trim() === '' || before.endsWith(KEPT_BREAK) || COMMENT_START.test(before)) return false;
  const kind = idx.blockKindAt(pos);
  return kind === 'text' || kind === 'item';
}

/** The mark ending the line above the blank line holding `pos`, or null. */
function strayMarkBefore(state: EditorState, pos: number): number | null {
  const line = state.doc.lineAt(pos);
  if (line.number === 1 || line.text.trim() !== '') return null;
  const above = state.doc.line(line.number - 1);
  return above.text.endsWith(KEPT_BREAK) && above.text.trim() !== '' ? above.to - 1 : null;
}

/** The mark that ends the line at `pos`, if that line has text: its offset, or null. */
function markOfLine(doc: Text, pos: number): number | null {
  const line = doc.lineAt(pos);
  return line.text.endsWith(KEPT_BREAK) && line.text.trim() !== '' ? line.to - 1 : null;
}

/**
 * Edit → Keep Line Break: the break at the end of each cursor's line becomes kept (its line gets
 * the mark), or, if it is kept, an ordinary break again. Not on the last line, a blank one, or one
 * a blank line follows (there is no break in a paragraph to keep).
 */
export const toggleKeptBreak: StateCommand = ({ state, dispatch }) => {
  const s = state.facet(wrapSettings);
  if (!s.keepMarkedBreaks || s.mode === 'soft') return false;
  const changes: ChangeSpec[] = [];
  const seen = new Set<number>();
  for (const r of state.selection.ranges) {
    const line = state.doc.lineAt(r.head);
    if (seen.has(line.number) || line.number === state.doc.lines || line.text.trim() === '') continue;
    if (state.doc.line(line.number + 1).text.trim() === '' && markOfLine(state.doc, line.from) === null) continue;
    seen.add(line.number);
    const mark = markOfLine(state.doc, line.from);
    changes.push(mark === null ? { from: line.to, insert: KEPT_BREAK } : { from: mark, to: mark + 1 });
  }
  if (changes.length === 0) return false;
  dispatch(state.update({ changes, userEvent: 'input.keep-break' }));
  return true;
};

/**
 * The mark stays at the end of its line. A deletion that takes the line break after it takes
 * the mark too (Backspace at the start of the next line joins the lines as they were), and text
 * typed just after it, at the end of the line, goes before it (`keptBreakInput`).
 */
const keptBreakFilter = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent('delete')) return tr;
  const s = tr.startState.facet(wrapSettings);
  if (!s.keepMarkedBreaks || s.mode === 'soft') return tr;
  const doc = tr.startState.doc;
  const specs: ChangeSpec[] = [];
  let widened = false;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    let from = fromA;
    if (toA > fromA && doc.sliceString(fromA, fromA + 1) === '\n' && markOfLine(doc, fromA) === fromA - 1) {
      from = fromA - 1;
      widened = true;
    }
    specs.push({ from, to: toA, insert: inserted });
  });
  if (!widened) return tr;
  const changes = tr.startState.changes(specs);
  return {
    changes,
    selection: tr.startState.selection.map(changes),
    userEvent: tr.annotation(Transaction.userEvent),
    scrollIntoView: tr.scrollIntoView,
    effects: tr.effects,
  };
});

const keptBreakInput = EditorView.inputHandler.of((view, from, to, text) => {
  if (view.composing || from !== to || text.includes('\n') || view.state.selection.ranges.length !== 1) return false;
  const s = view.state.facet(wrapSettings);
  if (!s.keepMarkedBreaks || s.mode === 'soft') return false;
  const doc = view.state.doc;
  if (doc.lineAt(from).to !== from || markOfLine(doc, from) !== from - 1) return false;
  view.dispatch({ changes: { from: from - 1, insert: text }, selection: EditorSelection.cursor(from - 1 + text.length), userEvent: 'input.type', scrollIntoView: true });
  return true;
});

class KeptBreakWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-tf-keptBreak';
    el.textContent = '↵';
    el.title = 'A kept line break: Rewrap leaves it (a tab ends the line; TeX ignores it)';
    return el;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

const keptBreakDeco = Decoration.replace({ widget: new KeptBreakWidget() });

function keptBreakDecorations(view: EditorView): DecorationSet {
  const s = view.state.facet(wrapSettings);
  if (!s.keepMarkedBreaks || s.mode === 'soft') return Decoration.none;
  const b = new RangeSetBuilder<Decoration>();
  const doc = view.state.doc;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = doc.lineAt(pos);
      const mark = markOfLine(doc, line.from);
      if (mark !== null) b.add(mark, mark + 1, keptBreakDeco);
      pos = line.to + 1;
    }
  }
  return b.finish();
}

/** A kept break is shown: the tab that ends its line is drawn as ↵. */
const keptBreakMarks = ViewPlugin.fromClass(class {
  decorations: DecorationSet;

  constructor(view: EditorView) {
    this.decorations = keptBreakDecorations(view);
  }

  update(u: ViewUpdate): void {
    if (u.docChanged || u.viewportChanged || u.startState.facet(wrapSettings) !== u.state.facet(wrapSettings)) this.decorations = keptBreakDecorations(u.view);
  }
}, { decorations: (v) => v.decorations });

const keptBreakTheme = EditorView.baseTheme({
  '.cm-tf-keptBreak': { color: 'var(--muted, #6b6b70)', opacity: '0.7', padding: '0 0.1em' },
});

export const wrapKeymap = [
  { key: 'Enter', run: insertNewlineTeX },
  { key: 'Alt-q', run: rewrapParagraph },
  { key: 'Shift-Alt-q', run: rewrapFile },
];

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');

/**
 * Option-Q and Shift-Option-Q on a Mac. CodeMirror takes Option with a letter on a Mac for the
 * character it types (Option-Q types œ) and does not look up `Alt-q`, so the keymap above never
 * sees the key there: the page typed œ, and Electron then gave the key, unhandled, to the menu
 * item (Edit → Rewrap Paragraph), which re-wrapped as well. The key is taken here, by the key
 * code of its letter as CodeMirror reads Alt with other modifiers, and nothing is typed.
 */
export function isOptionQ(e: Pick<KeyboardEvent, 'altKey' | 'metaKey' | 'ctrlKey' | 'keyCode' | 'isComposing'>, mac = isMac): boolean {
  return mac && e.altKey && !e.metaKey && !e.ctrlKey && !e.isComposing && e.keyCode === 81;
}

const optionQ = EditorView.domEventHandlers({
  keydown(e, view) {
    if (!isOptionQ(e)) return false;
    e.preventDefault();
    (e.shiftKey ? rewrapFile : rewrapParagraph)(view);
    return true;
  },
});

// ---------------------------------------------------------------- the ruler

const rulerLayer = layer({
  above: false,
  class: 'cm-tf-rulerLayer',
  update(u: ViewUpdate): boolean {
    return u.geometryChanged || u.viewportChanged || u.docChanged ||
      u.startState.facet(wrapSettings) !== u.state.facet(wrapSettings) || u.startState.facet(wrapRuler) !== u.state.facet(wrapRuler) ||
      u.startState.facet(wrapToWindow) !== u.state.facet(wrapToWindow) || u.transactions.some((t) => t.effects.some((e) => e.is(columnMeasured)));
  },
  markers(view: EditorView) {
    if (!rulerShown(view.state)) return [];
    const base = view.scrollDOM.getBoundingClientRect();
    const first = view.coordsAtPos(view.viewport.from, 1);
    const content = view.contentDOM.getBoundingClientRect();
    const lineLeft = first ? first.left : content.left;
    const left = lineLeft - base.left + view.scrollDOM.scrollLeft + columnPx(view);
    // a pane narrower than the column: lines are drawn wrapped at its edge, and a ruler past it
    // would only widen the scroller
    if (left > content.right - base.left + view.scrollDOM.scrollLeft) return [];
    return [new RectangleMarker('cm-tf-ruler', left, 0, null, Math.max(view.contentHeight, view.scrollDOM.clientHeight))];
  },
});

const rulerTheme = EditorView.baseTheme({
  '.cm-tf-ruler': { borderLeft: '1px dashed var(--ed-ruler, rgba(127, 127, 127, 0.35))', pointerEvents: 'none' },
});

// ---------------------------------------------------------------- the extension

/** Hard wrap: the filter, the index, the commands and keys, the ruler, kept breaks. Settings go in `wrapSettings`. */
export function hardWrap(): Extension {
  // The filter runs after every other filter (CodeMirror runs the last in the facet's order first),
  // so it sees the user's change as the other filters left it (an environment renamed in pairs).
  return [
    indexField, Prec.highest(wrapFilter), Prec.highest(optionQ), Prec.high(keymap.of(wrapKeymap)), rulerLayer, rulerTheme,
    wrapMarkField, wrapMarkTheme,
    // kept breaks: the filter runs before the wrap filter, which sees the deletion as widened
    keptBreakFilter, keptBreakInput, keptBreakMarks, keptBreakTheme,
  ];
}
