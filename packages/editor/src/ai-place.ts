/**
 * What the AI side bar (docs/27-ai-side-bar.md) keeps in every open file's state.
 *
 * Named places: the cursor or the selection of the file on screen when a message was sent
 * (pane.ts `holdPlace`). They move with every change of their file, on screen or not. A place of
 * a selection keeps the text that was selected, and who has changed it since, so that an edit can
 * tell whether it still stands there (the side bar's `insert_at_cursor` replaces only that
 * text). Through an edit of the side bar's (`AI_EVENT`, pane.ts `applyEdit`) a cursor stays in
 * front of what is put in at it, or goes behind where it stood in front of what follows
 * (`aiAhead`); a selection takes what replaces it or changes it inside, not what is only added at
 * its ends. The place insert_at_cursor fills
 * (`aiFills`) is left empty behind its text, so that a second insertion follows the first, with
 * the range of that text. A cursor whose words are taken away is noted, since its place in the
 * new text is a guess.
 *
 * A tint on the lines such an edit changed, in the colour of a search match, until the pane takes
 * it away (`AI_TINT_MS`). And the line where each of the last `AI_KEPT_EDITS` edits began, for
 * the side bar's Show.
 */

import { Annotation, StateEffect, StateField, type ChangeDesc, type EditorState, type Extension, type Text, type Transaction } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';

import { beforeHardWrap } from './wrap.ts';

/** The user event of the side bar's edits: not typing, so the hard wrap refills nothing. */
export const AI_EVENT = 'ai';
/** Where an edit of the side bar's only inserts and a cursor is to go behind that: it stood in front of what follows. */
export const aiAhead = Annotation.define<ReadonlySet<number>>();
/** The name of the held place an edit of the side bar's fills (insert_at_cursor). */
export const aiFills = Annotation.define<string>();
/** How long an edit's lines stay tinted (ms). */
export const AI_TINT_MS = 4000;
/** How many places are kept, the newest (pane.ts). */
export const AI_PLACES = 8;
/** How many edits keep their place for Show in each file, the newest. */
export const AI_KEPT_EDITS = 100;

export interface AiRange {
  from: number;
  to: number;
}

/** A held place, with the text that was selected there; '' for a cursor. */
export interface AiPlace extends AiRange {
  selected: string;
  /** Who has changed that text since, or taken away the words around a cursor: the side bar's own edit, or the user (which then counts). */
  changedBy?: 'own' | 'user';
  /** What insert_at_cursor has put in front of the place. */
  filled?: AiRange;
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
/** A place, and the range of what filled it, through a change. */
const moved = (r: AiPlace, changes: ChangeDesc): AiPlace => ({ ...mapped(r, changes), ...(r.filled ? { filled: mapRange(r.filled, changes) } : {}) });

/**
 * Whether two texts differ in more than their white space within paragraphs: each run of white
 * space without a blank line counts as one space.
 */
function reworded(was: string, now: string): boolean {
  const flat = (text: string): string => text.replace(/\s+/g, (run) => (run.split('\n').length > 2 ? run : ' '));
  return was !== now && flat(was) !== flat(now);
}

/** Hold a place under a name (in place of one of that name). */
export const holdAiPlace = StateEffect.define<AiRange & { name: string }>({ map: mapped });
export const dropAiPlace = StateEffect.define<string>();
/** Tint the lines of a range, until `untintAiLines` of the same number. */
export const tintAiLines = StateEffect.define<AiRange & { id: number }>({ map: mapped });
export const untintAiLines = StateEffect.define<number>();

/** Whether a change reaches from inside the range to outside it. */
function crosses(r: AiRange, changes: ChangeDesc): boolean {
  let out = false;
  changes.iterChangedRanges((from, to) => {
    if (from < r.to && to > r.from && (from < r.from || to > r.to)) out = true;
  });
  return out;
}

/** Whether a change takes away text on both sides of `pos`, a cursor's place in it then lost. */
function takesIn(pos: number, changes: ChangeDesc): boolean {
  let out = false;
  changes.iterChangedRanges((from, to) => {
    if (from < pos && pos < to) out = true;
  }, true);
  return out;
}

/** Whether a change reaches into the range: one at either end of it does not. */
function reachesInto(changes: ChangeDesc, r: AiRange): boolean {
  let out = false;
  changes.iterChangedRanges((from, to) => {
    if (from < r.to && to > r.from) out = true;
  }, true);
  return out;
}

/** A place through an edit of the side bar's. `selectionEnd`: that of a held selection it fills, or -1. */
function afterAiEdit(r: AiPlace, tr: Transaction, selectionEnd: number): AiPlace {
  const at = moved(r, tr.changes);
  if (r.selected === '') {
    // a cursor goes behind what is put in at it only where it stood in front of what follows
    // (`aiAhead`), or was held at the end of the selection that is replaced, whose new text takes
    // in what is added there; else it stays in front, as CodeMirror carries it
    if (tr.annotation(aiAhead)?.has(r.from) || r.from === selectionEnd) {
      const past = tr.changes.mapPos(r.from, 1);
      return { ...at, from: past, to: past };
    }
    // one whose words were replaced: noted, so that nothing is inserted at a guess
    return takesIn(r.from, tr.changes) ? { ...at, changedBy: r.changedBy ?? 'own' } : at;
  }
  // across an end of the selection: what it became stays the place, with a note of who did that
  if (crosses(r, tr.changes)) return { ...r, from: tr.changes.mapPos(r.from, -1), to: tr.changes.mapPos(r.to, 1), changedBy: r.changedBy ?? 'own' };
  // the side bar's own change of all of a selection, or inside one, that still was as the user had
  // it: what stands there now is what was selected ('' once deleted: a cursor). What is only added
  // at its ends stays outside
  return tr.startState.doc.sliceString(r.from, r.to) === r.selected ? { ...at, selected: tr.state.doc.sliceString(at.from, at.to) } : at;
}

/**
 * The place insert_at_cursor puts its text in: empty behind it (where the end of its old range
 * goes), so that a second insertion follows the first. It keeps the range of what was put there,
 * with that of an earlier insertion it follows.
 */
function afterFill(r: AiPlace, tr: Transaction): AiPlace {
  const end = tr.changes.mapPos(r.to, 1);
  const start = r.filled?.to === r.from ? r.filled.from : r.from;
  return { from: end, to: end, selected: '', filled: { from: tr.changes.mapPos(start, -1), to: end } };
}

/** Whether an undo changes the text of a range, or puts text back at it; the hard wrap's line breaks aside. */
function takesBack(f: AiRange, tr: Transaction): boolean {
  return reworded(tr.startState.doc.sliceString(f.from, f.to), tr.state.doc.sliceString(tr.changes.mapPos(f.from, -1), tr.changes.mapPos(f.to, 1)));
}

/**
 * A place through any other change: typing, an undo, a change on disk. A selected text that is
 * changed is the user's from then on. But white space without a blank line counts for nothing
 * where the hard wrap alone changed it (what the user did being elsewhere), and in an undo or a
 * redo of a text the user has not changed, which take its breaks back or bring them again: a
 * text still as the user had it is then what stands there now. A cursor is marked the user's
 * where the words around it are taken away (what the hard wrap alone did aside), and where an
 * undo takes back what insert_at_cursor put in front of it.
 */
function afterOtherChange(r: AiPlace, tr: Transaction): AiPlace {
  const at = moved(r, tr.changes);
  const user = beforeHardWrap(tr);
  if (r.selected === '') {
    const lost = takesIn(r.from, user ?? tr.changes) || (r.filled !== undefined && tr.isUserEvent('undo') && takesBack(r.filled, tr));
    return lost ? { ...at, changedBy: 'user' } : at;
  }
  const was = tr.startState.doc.sliceString(r.from, r.to);
  const now = tr.state.doc.sliceString(at.from, at.to);
  if (was === now) return at;
  // (a text the user has changed is not theirs again by an undo and a redo of that change)
  const rebreaks = (user !== null && !reachesInto(user, r)) || (r.changedBy !== 'user' && (tr.isUserEvent('undo') || tr.isUserEvent('redo')));
  if (rebreaks && !reworded(was, now)) return was === r.selected ? { ...at, selected: now } : at;
  return { ...at, changedBy: 'user' };
}

const placesField = StateField.define<ReadonlyMap<string, AiPlace>>({
  create: () => new Map(),
  update(places, tr) {
    let out = places;
    if (tr.docChanged && places.size > 0) {
      const ai = tr.isUserEvent(AI_EVENT);
      const fills = tr.annotation(aiFills);
      const filled = fills === undefined ? undefined : places.get(fills);
      const end = filled && filled.from < filled.to ? filled.to : -1;
      out = new Map([...places].map(([name, r]) => [name, !ai ? afterOtherChange(r, tr) : name === fills ? afterFill(r, tr) : afterAiEdit(r, tr, end)]));
    }
    for (const e of tr.effects) {
      if (e.is(holdAiPlace)) {
        const { name, from, to } = e.value;
        out = new Map(out).set(name, { from, to, selected: tr.state.doc.sliceString(from, to) });
      } else if (e.is(dropAiPlace)) {
        const next = new Map(out);
        next.delete(e.value);
        out = next;
      }
    }
    return out;
  },
});

/** Where the first line of an edit starts: line `line` of version `version` of the text, at `at` now. */
export interface AiEditPlace {
  version: number;
  line: number;
  at: number;
}
export const keepAiEdit = StateEffect.define<AiEditPlace>({ map: (e, changes) => ({ ...e, at: changes.mapPos(e.at, 1) }) });

// moved along with every change, as the lines of a version are (adapter.ts), and never forgotten
// but for the oldest
const editsField = StateField.define<ReadonlyArray<AiEditPlace>>({
  create: () => [],
  update(edits, tr) {
    let out = tr.docChanged && edits.length > 0 ? edits.map((e) => ({ ...e, at: tr.changes.mapPos(e.at, 1) })) : edits;
    for (const e of tr.effects) if (e.is(keepAiEdit)) out = [...out.slice(1 - AI_KEPT_EDITS), e.value];
    return out;
  },
});

/** Where line `line` of version `version` starts now, if an edit that made that version began there; else null. */
export function aiEditStart(state: EditorState, version: number, line: number): number | null {
  // the newest: a rename begins the versions anew
  return state.field(editsField, false)?.findLast((e) => e.version === version && e.line === line)?.at ?? null;
}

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
  return [placesField, tintField, editsField, tintTheme];
}

/** Where the place of a name is in this text, and what was selected there; null if it holds none. */
export function aiPlaceIn(state: EditorState, name: string): AiPlace | null {
  return state.field(placesField, false)?.get(name) ?? null;
}
