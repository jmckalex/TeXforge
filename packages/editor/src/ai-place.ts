/**
 * What the AI side bar (docs/24-ai-side-bar.md) keeps in every open file's state.
 *
 * Named places: the cursor or the selection of the file on screen when a message was sent
 * (pane.ts `holdPlace`). They move with every change of their file, on screen or not. An edit of
 * the side bar's (`AI_EVENT`, pane.ts `applyEdit`) that replaces exactly a place leaves it empty
 * behind the new text, so that a second insertion follows the first.
 *
 * A tint on the lines such an edit changed, in the colour of a search match, until the pane takes
 * it away (`AI_TINT_MS`).
 */

import { StateEffect, StateField, type ChangeDesc, type EditorState, type Extension, type Text, type Transaction } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';

/** The user event of the side bar's edits: not typing, so the hard wrap refills nothing. */
export const AI_EVENT = 'ai';
/** How long an edit's lines stay tinted (ms). */
export const AI_TINT_MS = 4000;
/** How many places are kept, the newest (pane.ts). */
export const AI_PLACES = 8;

export interface AiRange {
  from: number;
  to: number;
}

/** As CodeMirror carries a selection: a cursor stays before what is typed at it, a selection keeps to its own text. */
function mapRange(r: AiRange, changes: ChangeDesc): AiRange {
  if (r.from === r.to) {
    const at = changes.mapPos(r.from, -1);
    return { from: at, to: at };
  }
  const from = changes.mapPos(r.from, 1);
  return { from, to: Math.max(from, changes.mapPos(r.to, -1)) };
}

const mapped = <T extends AiRange>(v: T, changes: ChangeDesc): T => ({ ...v, ...mapRange(v, changes) });

/** Hold a place under a name (in place of one of that name). */
export const holdAiPlace = StateEffect.define<AiRange & { name: string }>({ map: mapped });
export const dropAiPlace = StateEffect.define<string>();
/** Tint the lines of a range, until `untintAiLines` of the same number. */
export const tintAiLines = StateEffect.define<AiRange & { id: number }>({ map: mapped });
export const untintAiLines = StateEffect.define<number>();

/** Where the change that replaced exactly this range ends now, or null. */
function behind(r: AiRange, tr: Transaction): number | null {
  let end: number | null = null;
  tr.changes.iterChanges((fromA, toA, _fromB, toB) => {
    if (fromA === r.from && toA === r.to) end = toB;
  });
  return end;
}

const placesField = StateField.define<ReadonlyMap<string, AiRange>>({
  create: () => new Map(),
  update(places, tr) {
    let out = places;
    if (tr.docChanged && places.size > 0) {
      const ai = tr.isUserEvent(AI_EVENT);
      out = new Map([...places].map(([name, r]) => {
        const end = ai ? behind(r, tr) : null;
        return [name, end === null ? mapRange(r, tr.changes) : { from: end, to: end }];
      }));
    }
    for (const e of tr.effects) {
      if (e.is(holdAiPlace)) out = new Map(out).set(e.value.name, { from: e.value.from, to: e.value.to });
      else if (e.is(dropAiPlace)) {
        const next = new Map(out);
        next.delete(e.value);
        out = next;
      }
    }
    return out;
  },
});

/** The lines a range takes (from 1): one that ends with a line break does not take the line after it. */
export function aiLines(doc: Text, from: number, to: number): { fromLine: number; toLine: number } {
  const last = to > from && doc.sliceString(to - 1, to) === '\n' ? to - 1 : to;
  return { fromLine: doc.lineAt(from).number, toLine: doc.lineAt(last).number };
}

/** The numbers of the tinted lines, in order. */
export function aiTintedLines(state: EditorState): number[] {
  const out = new Set<number>();
  for (const t of state.field(tintField, false) ?? []) {
    const { fromLine, toLine } = aiLines(state.doc, t.from, t.to);
    for (let n = fromLine; n <= toLine; n++) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

const tinted = Decoration.line({ class: 'cm-tf-aiEdit' });

const tintField = StateField.define<ReadonlyArray<AiRange & { id: number }>>({
  create: () => [],
  update(tints, tr) {
    let out = tr.docChanged && tints.length > 0 ? tints.map((t) => mapped(t, tr.changes)) : tints;
    for (const e of tr.effects) {
      if (e.is(tintAiLines)) out = [...out, e.value];
      else if (e.is(untintAiLines)) out = out.filter((t) => t.id !== e.value);
    }
    return out;
  },
  provide: (f) => EditorView.decorations.compute([f], (state) => Decoration.set(aiTintedLines(state).map((n) => tinted.range(state.doc.line(n).from)))),
});

// the colour of a search match, with its fall-backs (theme-colors.ts, appearance.ts); a class more
// than the active line's rule, so that the cursor's line shows the tint too
const tintTheme = EditorView.baseTheme({
  '&light .cm-line.cm-tf-aiEdit': { backgroundColor: 'var(--ed-search-match, #ffff0054)' },
  '&dark .cm-line.cm-tf-aiEdit': { backgroundColor: 'var(--ed-search-match, #ffff0040)' },
});

/** The extension every open file's state gets. */
export function aiSupport(): Extension {
  return [placesField, tintField, tintTheme];
}

/** Where the place of a name is in this text, or null if it holds none. */
export function aiPlaceIn(state: EditorState, name: string): AiRange | null {
  return state.field(placesField, false)?.get(name) ?? null;
}
