/**
 * Places in a file's text as the app keeps them between sessions (the window as it was left:
 * app renderer/session-view.ts): a 1-based line and a 0-based column, which survive an edit made
 * elsewhere in the file better than an offset would. A place kept for a file that has changed
 * since is brought inside its text: a line past the end is the last line, a column past a line's
 * end is its end, and never the middle of a character written as two UTF-16 units.
 */

import type { Text } from '@codemirror/state';

export interface TextPlace {
  line: number;
  column: number;
}

/** A tab's place: the cursor (`head`), the selection's other end, and the line at the top of its view. */
export interface TabPlace {
  anchor: TextPlace;
  head: TextPlace;
  /** The line at the top of the view, and how far (pixels) the view's top edge is below that line's top. */
  top?: { line: number; offset: number };
}

const within = (n: number, lo: number, hi: number): number => (Number.isFinite(n) ? Math.min(Math.max(lo, Math.floor(n)), hi) : lo);

/** The offset of a place in `doc`, brought inside it. */
export function offsetOf(doc: Text, p: TextPlace): number {
  const line = doc.line(within(p.line, 1, doc.lines));
  let column = within(p.column, 0, line.length);
  // not between the two halves of a surrogate pair
  if (column > 0 && column < line.length) {
    const before = line.text.charCodeAt(column - 1);
    if (before >= 0xd800 && before <= 0xdbff) column--;
  }
  return line.from + column;
}

/** The place of an offset in `doc`. */
export function placeOf(doc: Text, offset: number): TextPlace {
  const at = within(offset, 0, doc.length);
  const line = doc.lineAt(at);
  return { line: line.number, column: at - line.from };
}

/** The top line kept for a view, brought inside `doc`. */
export function topLine(doc: Text, top: { line: number; offset: number }): { line: number; offset: number } {
  return { line: within(top.line, 1, doc.lines), offset: Number.isFinite(top.offset) ? Math.max(0, top.offset) : 0 };
}
