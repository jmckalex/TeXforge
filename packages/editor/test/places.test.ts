// Places kept between sessions (src/places.ts): a cursor kept for a file that has changed since
// is brought inside its text; the pane's setPlace and places go through these.

import { EditorSelection, EditorState, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { offsetOf, placeOf, topLine } from '../src/places.ts';

const doc = Text.of(['\\section{One}', 'short', '', 'a 😀 b', 'last line']);

describe('a kept place in a text as it is now', () => {
  it('is the same offset in the same text', () => {
    for (let at = 0; at <= doc.length; at++) {
      const p = placeOf(doc, at);
      // (the middle of the emoji is not a place: it comes back before it)
      const back = offsetOf(doc, p);
      expect(back === at || back === at - 1).toBe(true);
    }
    expect(placeOf(doc, doc.line(2).from + 3)).toEqual({ line: 2, column: 3 });
    expect(offsetOf(doc, { line: 2, column: 3 })).toBe(doc.line(2).from + 3);
  });

  it('a line past the end is the last line; a column past its line’s end is the end', () => {
    expect(offsetOf(doc, { line: 99, column: 4 })).toBe(doc.line(5).from + 4);
    expect(offsetOf(doc, { line: 99, column: 999 })).toBe(doc.length);
    expect(offsetOf(doc, { line: 2, column: 999 })).toBe(doc.line(2).to);
    expect(offsetOf(doc, { line: 3, column: 5 })).toBe(doc.line(3).from);
    expect(offsetOf(doc, { line: 0, column: -3 })).toBe(0);
    expect(offsetOf(doc, { line: Number.NaN, column: Number.POSITIVE_INFINITY })).toBe(0);
    expect(offsetOf(Text.of(['']), { line: 7, column: 7 })).toBe(0);
  });

  it('never between the two halves of a character', () => {
    const line = doc.line(4);
    // 'a 😀 b': the emoji is columns 2 and 3
    expect(offsetOf(doc, { line: 4, column: 3 })).toBe(line.from + 2);
    expect(offsetOf(doc, { line: 4, column: 4 })).toBe(line.from + 4);
  });

  it('makes a selection that fits a shorter text', () => {
    const shorter = Text.of(['one', 'two']);
    const state = EditorState.create({ doc: shorter });
    const sel = EditorSelection.single(offsetOf(shorter, { line: 1, column: 1 }), offsetOf(shorter, { line: 40, column: 2 }));
    expect(() => state.update({ selection: sel })).not.toThrow();
    expect(state.update({ selection: sel }).state.selection.main).toMatchObject({ anchor: 1, head: 6 });
  });

  it('the top line too', () => {
    expect(topLine(doc, { line: 50, offset: 12 })).toEqual({ line: 5, offset: 12 });
    expect(topLine(doc, { line: 2, offset: -4 })).toEqual({ line: 2, offset: 0 });
    expect(topLine(doc, { line: 2, offset: Number.NaN })).toEqual({ line: 2, offset: 0 });
  });
});
