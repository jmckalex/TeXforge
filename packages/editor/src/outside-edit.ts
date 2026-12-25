/**
 * Edits that come from outside the editor: a picture window's Apply (docs/22 §2.4,
 * picture-link.ts) and an AI assistant's edits (docs/23 §8, assistant-edit.ts). Each is a set of
 * replacements of ranges of one buffer, each checked against the text it expects there, made as
 * one transaction whose history is isolated, so that one Undo takes the whole edit back and
 * nothing typed before or after joins it. A range that no longer holds what was expected refuses
 * the whole edit: the caller reads again.
 *
 * An assistant's edit is also briefly highlighted (`flashOutside`), and with "review first" it is
 * shown as a suggestion (`suggestOutside`) until the user accepts or rejects it.
 */

import { isolateHistory } from '@codemirror/commands';
import { StateEffect, StateField, Transaction, type EditorState, type StateEffect as Effect, type TransactionSpec } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';

export interface OutsideChange {
  from: number;
  to: number;
  insert: string;
  /** The text the range must hold now; absent, not checked (the caller checked it). */
  expect?: string;
}

export type OutsideEditOutcome =
  | { ok: true; spec: TransactionSpec; ranges: Array<{ from: number; to: number }> }
  | { ok: false; index: number };

/**
 * The transaction of an outside edit: `changes` (in any order, not overlapping) made at once, each
 * only if its range holds its `expect`; one Undo step; `event` its user event. `ranges`: where
 * the inserted texts are in the new document.
 */
export function outsideEditSpec(state: EditorState, changes: readonly OutsideChange[], event: string, effects: ReadonlyArray<Effect<unknown>> = []): OutsideEditOutcome {
  const order = changes.map((c, i) => ({ c, i })).sort((a, b) => a.c.from - b.c.from || a.c.to - b.c.to);
  let end = -1;
  for (const { c, i } of order) {
    if (c.from < 0 || c.to > state.doc.length || c.from > c.to || c.from < end) return { ok: false, index: i };
    if (c.expect !== undefined && state.sliceDoc(c.from, c.to) !== c.expect) return { ok: false, index: i };
    end = c.to;
  }
  const ranges: Array<{ from: number; to: number }> = [];
  let shift = 0;
  for (const { c } of order) {
    ranges.push({ from: c.from + shift, to: c.from + shift + c.insert.length });
    shift += c.insert.length - (c.to - c.from);
  }
  return {
    ok: true,
    ranges,
    spec: {
      changes: order.map(({ c }) => ({ from: c.from, to: c.to, insert: c.insert })),
      ...(effects.length > 0 ? { effects: [...effects] } : {}),
      annotations: [isolateHistory.of('full'), Transaction.userEvent.of(event)],
    },
  };
}

// ---------------------------------------------------------------- the highlight

/** Highlight these ranges for a moment (the pane clears them: `clearFlash`). */
export const flashOutside = StateEffect.define<ReadonlyArray<{ from: number; to: number }>>();
export const clearFlash = StateEffect.define<null>();

const flashMark = Decoration.mark({ class: 'cm-tf-outside-edit', attributes: { 'data-outside-edit': '' } });

export const outsideFlash = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    let out = tr.docChanged ? set.map(tr.changes) : set;
    for (const e of tr.effects) {
      if (e.is(flashOutside)) out = Decoration.set(e.value.filter((r) => r.to > r.from).map((r) => flashMark.range(r.from, r.to)), true);
      else if (e.is(clearFlash)) out = Decoration.none;
    }
    return out;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ---------------------------------------------------------------- the suggestion ("review first")

export interface Suggestion {
  /** The pane's number for it. */
  id: number;
  /** `before`: an insertion that stays in front of what is typed at it, as the side bar's held cursor does (ai-place.ts). */
  changes: ReadonlyArray<{ from: number; to: number; insert: string; before?: true }>;
}

/** Show a suggestion (one per buffer: a new one replaces the old), or none. */
export const suggestOutside = StateEffect.define<Suggestion | null>();

class InsertWidget extends WidgetType {
  readonly text: string;
  constructor(text: string) {
    super();
    this.text = text;
  }
  override eq(other: InsertWidget): boolean {
    return other.text === this.text;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-tf-suggest-ins';
    el.setAttribute('data-suggest-insert', '');
    el.textContent = this.text;
    return el;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

const deleteMark = Decoration.mark({ class: 'cm-tf-suggest-del', attributes: { 'data-suggest-delete': '' } });

/** The suggestion of a buffer, its ranges mapped through every change since it was made. */
export const outsideSuggestion = StateField.define<Suggestion | null>({
  create: () => null,
  update(s, tr) {
    let out = s;
    if (out && tr.docChanged) {
      out = {
        id: out.id,
        changes: out.changes.map((c) => {
          const from = tr.changes.mapPos(c.from, c.before ? -1 : 1);
          return { ...c, from, to: Math.max(from, tr.changes.mapPos(c.to, -1)) };
        }),
      };
    }
    for (const e of tr.effects) if (e.is(suggestOutside)) out = e.value;
    return out;
  },
  provide: (f) =>
    EditorView.decorations.from(f, (s) => {
      if (!s) return Decoration.none;
      const ranges = [];
      for (const c of s.changes) {
        if (c.to > c.from) ranges.push(deleteMark.range(c.from, c.to));
        if (c.insert) ranges.push(Decoration.widget({ widget: new InsertWidget(c.insert), side: 1 }).range(c.to));
      }
      return Decoration.set(ranges, true);
    }),
});

// with a colour theme, the colour of its search matches, as the AI side bar's edits, and of its
// compare editor (app shared/color-theme.ts)
export const outsideEditTheme = EditorView.baseTheme({
  '.cm-tf-outside-edit': { backgroundColor: 'var(--ed-search-match, rgba(255, 196, 0, 0.28))', transition: 'background-color 0.6s' },
  '&dark .cm-tf-outside-edit': { backgroundColor: 'var(--ed-search-match, rgba(255, 196, 0, 0.22))' },
  '.cm-tf-suggest-del': { textDecoration: 'line-through', backgroundColor: 'var(--ed-suggest-del, rgba(220, 60, 60, 0.14))' },
  '.cm-tf-suggest-ins': { whiteSpace: 'pre-wrap', backgroundColor: 'var(--ed-suggest-ins, rgba(40, 160, 80, 0.16))', outline: '1px dashed var(--added, rgba(40, 160, 80, 0.6))' },
  '&dark .cm-tf-suggest-ins': { backgroundColor: 'var(--ed-suggest-ins, rgba(80, 200, 120, 0.16))' },
});

/** The extensions every buffer has for outside edits (an assistant may edit any open file). */
export function outsideEditExtensions(): [typeof outsideFlash, typeof outsideSuggestion, typeof outsideEditTheme] {
  return [outsideFlash, outsideSuggestion, outsideEditTheme];
}
