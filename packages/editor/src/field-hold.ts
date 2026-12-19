/**
 * Diagnostics held while an insertion is being filled in (docs/09 §7). A construct or a snippet
 * just inserted is unfinished until its fields are filled: `dm` leaves `\[`, a line of spaces and
 * `\]`, which TeX reads as a paragraph inside display mathematics, and `beg` leaves
 * `\begin{environment}`. What the session reports for such text is true of it, but says nothing
 * the user does not know, so the window does not show it while the insertion's fields are live
 * and one of them is unfilled (it holds nothing, or still the text the insertion gave it).
 *
 * A diagnostic is held when it is on the insertion's lines or the rest of its paragraph (where TeX
 * reports what an unfinished construct leaves open: at the blank line that ends it) and the
 * session sent it for a version of the file (`Diagnostic.version`, the text its run read) in which a
 * field was unfilled. So:
 *
 * - while a field is unfilled, what the session reports there is not shown;
 * - when the fields end with a field still unfilled (Escape, the last Tab, the cursor leaving),
 *   it is shown at once: the text is as it is, and the errors are real;
 * - once every field is filled, or when an edit ends the fields (an undo, a paste over them), what
 *   was reported before is never shown (it describes text that is no longer there), and what the
 *   session reports for the new text is shown as usual, so a real error comes back with the next
 *   run rather than flashing up as the field is filled.
 *
 * Nothing is dropped: the list stays whole, and only what is shown leaves held ones out. The
 * editor pane keeps a `FieldHolds` per file (versions are its buffer's); the window asks it of
 * each diagnostic before showing it (markers, Problems, the error count).
 */

import type { EditorState, ChangeDesc, Text } from '@codemirror/state';
import { insertFields, type Fields } from './insert.ts';

/** How many lines past an insertion its paragraph is looked for in, at most. */
const PARAGRAPH_LINES = 60;

/** An insertion whose fields are live and not all filled: the ranges (positions) of its lines and the rest of its paragraph. */
export interface FillingInsertion {
  id: number;
  ranges: Array<[number, number]>;
}

/** Whether one of the session's stops (not the last, where the cursor ends) is unfilled. */
function unfilled(state: EditorState, f: Fields): boolean {
  const given = f.origin?.given;
  if (!given) return false;
  for (let i = 0; i < f.stops.length - 1; i++) {
    const r = f.stops[i]![0];
    if (!r) continue;
    const text = state.sliceDoc(r[0], r[1]);
    if (text === '' || (given[i] != null && text === given[i])) return true;
  }
  return false;
}

/** From the start of the line holding `from` to the end of the paragraph holding `to` (through its blank line). */
function paragraphOf(doc: Text, from: number, to: number): [number, number] {
  const first = doc.lineAt(Math.min(from, doc.length));
  let last = doc.lineAt(Math.min(Math.max(from, to), doc.length));
  for (let n = last.number + 1, k = 0; n <= doc.lines && k < PARAGRAPH_LINES; n++, k++) {
    last = doc.line(n);
    if (/^[ \t]*$/.test(last.text)) break;
  }
  return [first.from, last.to];
}

/** The insertions being filled in: their fields live (their own or as a snippet's outer ones) and one of them unfilled. */
export function fillingInsertions(state: EditorState): FillingInsertion[] {
  const out: FillingInsertion[] = [];
  for (let f = state.field(insertFields, false) ?? null; f; f = f.outer ?? null) {
    if (!f.origin || !unfilled(state, f)) continue;
    out.push({ id: f.origin.id, ranges: f.origin.spans.map(([a, b]) => paragraphOf(state.doc, a, b)) });
  }
  return out;
}

/** The insertions whose fields are live, filled or not. */
function liveInsertions(state: EditorState): Set<number> {
  const out = new Set<number>();
  for (let f = state.field(insertFields, false) ?? null; f; f = f.outer ?? null) if (f.origin) out.add(f.origin.id);
  return out;
}

interface Hold {
  id: number;
  /** The positions held (mapped through every change): an insertion's lines and the rest of its paragraph. */
  ranges: Array<[number, number]>;
  /** The versions of the file whose diagnostics are held: from `first` to `last`, or on while open. */
  first: number;
  last: number;
  /** A field is still unfilled: later versions are held too. */
  open: boolean;
}

/** Holds no longer open kept for their stale diagnostics, at most. */
const KEPT = 8;

/** One file's holds (see the top). */
export class FieldHolds {
  #holds: Hold[] = [];

  get empty(): boolean {
    return this.#holds.length === 0;
  }

  /** Whether a hold covers `version` (on some lines): cheap, before `holds`. */
  covers(version: number): boolean {
    return this.#holds.some((h) => version >= h.first && (h.open || version <= h.last));
  }

  /**
   * After a transaction: its changes (null: none) and the state after it, with the version of the
   * file the session has been sent. True when a hold was let go with a field unfilled, so that
   * what it held is to be shown now.
   */
  update(changes: ChangeDesc | null, state: EditorState, version: number): boolean {
    const edited = changes !== null && !changes.empty;
    if (edited) {
      for (const h of this.#holds) h.ranges = h.ranges.map(([a, b]) => [changes.mapPos(a, -1), changes.mapPos(b, 1)]);
    }
    if (this.#holds.length === 0 && state.field(insertFields, false) == null) return false;
    const filling = fillingInsertions(state);
    const live = liveInsertions(state);
    let released = false;
    const next: Hold[] = [];
    for (const h of this.#holds) {
      if (!h.open) {
        next.push(h);
        continue;
      }
      const f = filling.find((x) => x.id === h.id);
      if (f) {
        h.ranges = f.ranges;
        h.last = version;
        next.push(h);
      } else if (live.has(h.id) || edited) {
        // every field filled, or the fields ended by an edit (an undo, a paste over them): what
        // was reported until now describes text that is gone and stays held; what the session
        // reports for the new text is shown
        h.open = false;
        next.push(h);
      } else released = true;
    }
    for (const f of filling) if (!next.some((h) => h.open && h.id === f.id)) next.push({ id: f.id, ranges: f.ranges, first: version, last: version, open: true });
    const closed = next.filter((h) => !h.open);
    this.#holds = closed.length > KEPT ? next.filter((h) => h.open || closed.indexOf(h) >= closed.length - KEPT) : next;
    return released;
  }

  /**
   * Whether a diagnostic on lines `line`…`lineTo` (1-based, as they are now in `doc`), reported
   * for `version` of the file, is held.
   */
  holds(doc: Text, line: number, lineTo: number, version: number): boolean {
    for (const h of this.#holds) {
      if (version < h.first || (!h.open && version > h.last)) continue;
      for (const [a, b] of h.ranges) {
        const from = doc.lineAt(Math.min(a, doc.length)).number;
        const to = doc.lineAt(Math.min(Math.max(a, b), doc.length)).number;
        if (line <= to && lineTo >= from) return true;
      }
    }
    return false;
  }

  /** Forget every hold (the file's text was replaced from outside the editor). */
  clear(): boolean {
    const had = this.#holds.length > 0;
    this.#holds = [];
    return had;
  }
}
