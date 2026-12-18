/**
 * Many transactions as one undo step (docs/18 §5, §7): a macro's replay, a script's keys. While
 * a group is open every transaction stays out of the history; when it closes, the document is
 * put back as it was and the whole change is made again in one transaction, with the selection
 * it ended with. Live snippet fields survive.
 *
 * Also here: positions tracked through every transaction (the lines of Replay Macro on Each
 * Selected Line).
 */

import { ChangeSet, EditorSelection, EditorState, StateEffect, StateField, Transaction, type Extension, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

import { insertFields, setFields } from '../insert.ts';

interface Group {
  /** Nesting depth (a script's keys inside a macro's replay). */
  depth: number;
  /** The document and selection the group began on. */
  doc: Text;
  selection: EditorSelection;
  /** Every change since then, as one change set from `doc`. */
  changes: ChangeSet;
}

const openGroup = StateEffect.define<null>();
const closeGroup = StateEffect.define<null>();

const groupField = StateField.define<Group | null>({
  create: () => null,
  update(g, tr) {
    if (g && tr.docChanged) g = { ...g, changes: g.changes.compose(tr.changes) };
    for (const e of tr.effects) {
      if (e.is(openGroup)) {
        g = g ? { ...g, depth: g.depth + 1 } : { depth: 1, doc: tr.state.doc, selection: tr.state.selection, changes: ChangeSet.empty(tr.state.doc.length) };
      } else if (e.is(closeGroup) && g) {
        g = g.depth > 1 ? { ...g, depth: g.depth - 1 } : null;
      }
    }
    return g;
  },
});

/** Inside a group, nothing goes into the history (the closing transaction does). */
const outOfHistory = EditorState.transactionExtender.of((tr) => {
  if (!tr.startState.field(groupField, false) || tr.annotation(Transaction.addToHistory) !== undefined) return null;
  return { annotations: Transaction.addToHistory.of(false) };
});

export function oneStepSupport(): Extension {
  return [groupField, trackedField, outOfHistory];
}

/** Whether a group is open on the state. */
export function inOneStep(state: EditorState): boolean {
  return state.field(groupField, false) != null;
}

/** Open a group on the view (groups nest; only the outermost one makes the undo step). */
export function beginOneStep(view: EditorView): void {
  view.dispatch({ effects: openGroup.of(null), annotations: Transaction.addToHistory.of(false) });
}

/** Close the group: the whole of it becomes one transaction in the history. */
export function endOneStep(view: EditorView, userEvent = 'input'): void {
  const g = view.state.field(groupField, false);
  if (!g) return;
  if (g.depth > 1 || g.changes.empty) {
    view.dispatch({ effects: closeGroup.of(null), annotations: Transaction.addToHistory.of(false) });
    return;
  }
  const end = view.state.selection;
  const fields = view.state.field(insertFields, false) ?? null;
  // back to where the group began (out of the history), then all of it at once (into it)
  view.dispatch({ changes: g.changes.invert(g.doc), selection: g.selection, effects: closeGroup.of(null), annotations: Transaction.addToHistory.of(false) });
  view.dispatch({
    changes: g.changes,
    selection: end,
    userEvent,
    scrollIntoView: true,
    annotations: Transaction.addToHistory.of(true),
    ...(fields ? { effects: setFields.of(fields) } : {}),
  });
}

/** Run `fn` with the editor's changes as one undo step. */
export async function asOneStep<T>(view: EditorView, fn: () => Promise<T> | T, userEvent = 'input'): Promise<T> {
  beginOneStep(view);
  try {
    return await fn();
  } finally {
    endOneStep(view, userEvent);
  }
}

// ---------------------------------------------------------------- tracked positions

const trackEffect = StateEffect.define<{ id: number; positions: number[] | null }>();

const trackedField = StateField.define<ReadonlyMap<number, number[]>>({
  create: () => new Map(),
  update(v, tr) {
    let out: Map<number, number[]> | null = null;
    if (tr.docChanged && v.size) {
      out = new Map();
      for (const [id, ps] of v) out.set(id, ps.map((p) => tr.changes.mapPos(p, -1)));
    }
    for (const e of tr.effects) {
      if (!e.is(trackEffect)) continue;
      out ??= new Map(v);
      if (e.value.positions) out.set(e.value.id, e.value.positions);
      else out.delete(e.value.id);
    }
    return out ?? v;
  },
});

let nextTrack = 1;

/** Follow these positions through every change from now on; read them with `tracked`. */
export function track(view: EditorView, positions: number[]): number {
  const id = nextTrack++;
  view.dispatch({ effects: trackEffect.of({ id, positions }), annotations: Transaction.addToHistory.of(false) });
  return id;
}

export function tracked(view: EditorView, id: number): number[] | null {
  return view.state.field(trackedField, false)?.get(id) ?? null;
}

export function untrack(view: EditorView, id: number): void {
  view.dispatch({ effects: trackEffect.of({ id, positions: null }), annotations: Transaction.addToHistory.of(false) });
}
