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
  ChangeSet, EditorSelection, EditorState, Facet, Prec, StateEffect, StateField, Transaction,
  type ChangeDesc, type ChangeSpec, type Extension, type StateCommand, type TransactionSpec,
} from '@codemirror/state';
import { EditorView, keymap, layer, RectangleMarker, type ViewUpdate } from '@codemirror/view';
import {
  formatChanges, formatParagraph, formatRange, resolveSettings, WrapIndex, type Change, type EditInfo, type TextEdit,
  type WrapSettings,
} from '@texforge/wrap';

// ---------------------------------------------------------------- settings

/** The wrap settings of a buffer: the project's, then the editor's own overrides (later wins). */
export const wrapSettings = Facet.define<Partial<WrapSettings>, WrapSettings>({
  combine: (values) => resolveSettings(Object.assign({}, ...values)),
});

/** Show the ruler at the fill column. */
export const wrapRuler = Facet.define<boolean, boolean>({ combine: (v) => v.length === 0 || v[v.length - 1]! });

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
  if (s.mode === 'off') return { mode: s.mode, column: s.column, active: false };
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
export function wrapChangesFor(tr: Transaction): { changes: Change[]; index: WrapIndex } | null {
  if (!tr.docChanged) return null;
  const kind = editKind(tr);
  if (kind === null) return null;
  const settings = tr.startState.facet(wrapSettings);
  if (settings.mode === 'off') return null;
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
  return { changes, index };
}

const wrapFilter = EditorState.transactionFilter.of((tr) => {
  const r = wrapChangesFor(tr);
  if (r === null) return tr;
  if (r.changes.length === 0) return [tr, { effects: setIndex.of({ index: r.index, pending: null }) }];
  const set = ChangeSet.of(r.changes, r.index.text.length);
  return [tr, { changes: set, sequential: true, effects: setIndex.of({ index: r.index, pending: set.desc }) }];
});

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
  if (s.mode === 'off') return false;
  const text = state.doc.toString();
  return dispatchChanges(state, dispatch, merged(state.selection.ranges.map((r) =>
    r.empty ? formatParagraph(text, r.head, s) : formatRange(text, r.from, r.to, s))));
};

/** Re-wrap the lines each selection touches. */
export const rewrapSelection: StateCommand = ({ state, dispatch }) => {
  const s = state.facet(wrapSettings);
  if (s.mode === 'off') return false;
  const text = state.doc.toString();
  return dispatchChanges(state, dispatch, merged(state.selection.ranges.map((r) => formatRange(text, r.from, r.to, s))));
};

/** Re-wrap the whole file. */
export const rewrapFile: StateCommand = ({ state, dispatch }) => {
  const s = state.facet(wrapSettings);
  if (s.mode === 'off') return false;
  return dispatchChanges(state, dispatch, formatChanges(state.doc.toString(), s));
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

/** The transaction of `insertNewlineTeX`. */
export function newlineSpec(state: EditorState): TransactionSpec {
  const s = state.facet(wrapSettings);
  const idx = s.mode === 'off' ? null : wrapIndexOf(state);
  const text = idx?.text ?? '';
  const unit = s.indentStyle === 'tab' ? '\t' : ' '.repeat(Math.max(1, s.indent || 2));
  const tr = state.changeByRange((range) => {
    const from = range.from;
    let to = range.to;
    const line = state.doc.lineAt(to);
    while (to < line.to && (line.text[to - line.from] === ' ' || line.text[to - line.from] === '\t')) to++;
    const own = /^[ \t]*/.exec(state.doc.lineAt(from).text)![0];
    const env = range.empty || from === range.to ? environmentToClose(state, from) : null;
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
    let indent: string | null = null;
    if (idx !== null) {
      const sim = idx.update(text.slice(0, from) + '\n' + text.slice(to), [{ fromA: from, toA: to, fromB: from, toB: from + 1 }]);
      indent = sim.indentationFor(from + 1);
    }
    indent ??= own;
    return { changes: { from, to, insert: '\n' + indent }, range: EditorSelection.cursor(from + 1 + indent.length) };
  });
  return { ...tr, scrollIntoView: true, userEvent: 'input' };
}

export const wrapKeymap = [
  { key: 'Enter', run: insertNewlineTeX },
  { key: 'Alt-q', run: rewrapParagraph },
  { key: 'Shift-Alt-q', run: rewrapFile },
];

// ---------------------------------------------------------------- the ruler

const rulerLayer = layer({
  above: false,
  class: 'cm-tf-rulerLayer',
  update(u: ViewUpdate): boolean {
    return u.geometryChanged || u.viewportChanged || u.docChanged ||
      u.startState.facet(wrapSettings) !== u.state.facet(wrapSettings) || u.startState.facet(wrapRuler) !== u.state.facet(wrapRuler);
  },
  markers(view: EditorView) {
    const s = view.state.facet(wrapSettings);
    if (s.mode !== 'fill' || !view.state.facet(wrapRuler)) return [];
    const base = view.scrollDOM.getBoundingClientRect();
    const first = view.coordsAtPos(view.viewport.from, 1);
    const content = view.contentDOM.getBoundingClientRect();
    const lineLeft = first ? first.left : content.left;
    const left = lineLeft - base.left + view.scrollDOM.scrollLeft + s.column * view.defaultCharacterWidth;
    return [new RectangleMarker('cm-tf-ruler', left, 0, null, Math.max(view.contentHeight, view.scrollDOM.clientHeight))];
  },
});

const rulerTheme = EditorView.baseTheme({
  '.cm-tf-ruler': { borderLeft: '1px dashed rgba(127, 127, 127, 0.35)', pointerEvents: 'none' },
});

// ---------------------------------------------------------------- the extension

/** Hard wrap: the filter, the index, the commands and keys, the ruler. Settings go in `wrapSettings`. */
export function hardWrap(): Extension {
  // The filter runs after every other filter (CodeMirror runs the last in the facet's order first),
  // so it sees the user's change as the other filters left it (an environment renamed in pairs).
  return [indexField, Prec.highest(wrapFilter), Prec.high(keymap.of(wrapKeymap)), rulerLayer, rulerTheme];
}
