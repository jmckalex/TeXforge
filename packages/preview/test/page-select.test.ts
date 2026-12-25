/**
 * The pure parts of the drag over the pages (viewer/page-select.ts, docs/08 §6): the character
 * under a point, the rectangles of a highlight, and its text with each word's source line from the
 * sync records. Pages are made by hand: monospaced lines and records laid over them.
 */
import { describe, expect, test } from 'vitest';
import type { Sync } from '@texforge/protocol';
import type { TextLine } from '../src/raster/types.ts';
import type { PageGeometry } from '../src/viewer/geometry.ts';
import { charAt, highlightText, orderOf, rectsOf, type PagePart } from '../src/viewer/page-select.ts';

const W = 5; // a character's width
const H = 10; // a line's height

/** A line of `text` whose first character's top left corner is (x, y). */
function line(text: string, x: number, y: number): TextLine {
  const quads: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const a = x + i * W;
    quads.push(a, y, a + W, y, a, y + H, a + W, y + H);
  }
  return { text, bbox: [x, y, x + text.length * W, y + H], quads: Float32Array.from(quads) };
}

/** The same turned a quarter clockwise: it reads downward from (x, y), its tops to the right. */
function turned(text: string, x: number, y: number): TextLine {
  const quads: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const a = y + i * W;
    quads.push(x + H, a, x + H, a + W, x, a, x, a + W);
  }
  return { text, bbox: [x, y, x + H, y + text.length * W], quads: Float32Array.from(quads) };
}

const at = (lines: TextLine[], x: number, y: number): string => {
  const c = charAt(lines, x, y)!;
  return `${c.line}:${c.char}:${lines[c.line]!.text[c.char]}`;
};

describe('the character under a point', () => {
  const lines = [line('abcdefgh', 100, 100), line('ijklmnop', 100, 114), line('qr', 100, 128)];

  test('the one the point is in', () => {
    expect(at(lines, 101, 101)).toBe('0:0:a');
    expect(at(lines, 123, 118)).toBe('1:4:m');
  });

  test('beside a line: its first or its last character', () => {
    expect(at(lines, 10, 119)).toBe('1:0:i');
    expect(at(lines, 400, 105)).toBe('0:7:h');
  });

  test('beside a short last line, far to the right: that line, not the longer one above', () => {
    expect(at(lines, 300, 133)).toBe('2:1:r');
  });

  test('between two lines: the nearest line', () => {
    expect(at(lines, 112, 111)).toBe('0:2:c');
    expect(at(lines, 112, 113)).toBe('1:2:k');
    expect(at(lines, 112, 60)).toBe('0:2:c');
    expect(at(lines, 112, 500)).toBe('2:1:r');
  });

  test('two columns: between lines, the line of the column the point is in', () => {
    const two = [line('left one', 50, 100), line('left two', 50, 114), line('right one', 300, 105), line('right two', 300, 119)];
    expect(at(two, 312, 118)).toBe('3:2:g');
    expect(at(two, 62, 113)).toBe('1:2:f');
    // (beside a line of one column, at its height)
    expect(at(two, 20, 105)).toBe('0:0:l');
  });

  test('a line turned a quarter: along the line', () => {
    const l = [turned('abcdef', 200, 100)];
    expect(at(l, 205, 101)).toBe('0:0:a');
    expect(at(l, 205, 117)).toBe('0:3:d');
    expect(at(l, 205, 300)).toBe('0:5:f');
  });

  test('a page without words: nothing', () => {
    expect(charAt([], 1, 1)).toBeNull();
    expect(charAt([line('   ', 0, 0)], 1, 1)).toBeNull();
  });
});

describe('reading order and the highlight', () => {
  const lines = [line('abcdefgh', 100, 100), line('ijklmnop', 100, 114), line('qrstuvwx', 100, 128)];

  test('the order of characters', () => {
    expect(orderOf({ page: 0, line: 1, char: 0 }, { page: 0, line: 0, char: 7 })).toBeGreaterThan(0);
    expect(orderOf({ page: 1, line: 0, char: 0 }, { page: 0, line: 9, char: 9 })).toBeGreaterThan(0);
    expect(orderOf({ page: 0, line: 1, char: 2 }, { page: 0, line: 1, char: 2 })).toBe(0);
  });

  test('one rectangle for each line, from the first character to the last, both in', () => {
    expect(rectsOf(lines, { line: 0, char: 6 }, { line: 2, char: 1 })).toEqual([
      [130, 100, 140, 110],
      [100, 114, 140, 124],
      [100, 128, 110, 138],
    ]);
    expect(rectsOf(lines, { line: 1, char: 3 }, { line: 1, char: 3 })).toEqual([[115, 114, 120, 124]]);
    // from the page's beginning, or to its end
    expect(rectsOf(lines, null, { line: 0, char: 0 })).toEqual([[100, 100, 105, 110]]);
    expect(rectsOf(lines, { line: 2, char: 7 }, null)).toEqual([[135, 128, 140, 138]]);
  });
});

describe('the highlight’s text with its places', () => {
  const geometry: PageGeometry = { width: 612, height: 792, box: [0, 0, 612, 792], rotate: 0 };
  /** Records as `Sync` holds them: x, y (baseline), width, height, depth, file, line, column. */
  const sync = (records: Array<[x: number, y: number, w: number, file: number, line: number]>): Sync => ({
    type: 'sync',
    index: 0,
    epoch: 1,
    files: ['main.tex', 'intro.tex'],
    records: Float32Array.from(records.flatMap(([x, y, w, file, ln]) => [x, y, w, 8, 2, file, ln, -1])),
  });
  const page0: PagePart = {
    index: 0,
    lines: [line('Header 1', 100, 40), line('one two three', 100, 100), line('four five', 100, 114)],
    geometry,
    // line 1's words come from two source lines; the header has line 0
    sync: sync([
      [100, 48, 40, 0, 0],
      [100, 108, 40, 0, 3],
      [140, 108, 25, 1, 7],
      [100, 122, 45, 0, 5],
    ]),
    versions: { 'main.tex': 4 },
  };
  const page1: PagePart = { index: 1, lines: [line('six seven', 100, 100)], geometry, sync: sync([[100, 108, 45, 0, 6]]), versions: {} };

  const slices = (h: ReturnType<typeof highlightText>): string[] => h.places.map((p) => `${JSON.stringify(h.text.slice(p.from, p.to))} ${p.file}:${p.line}@${p.version}`);

  test('words get the source line of the record they lie in; a header gets line 0', () => {
    const h = highlightText([page0, page1], { page: 0, line: 1, char: 4 }, { page: 0, line: 2, char: 2 }, false);
    expect(h.text).toBe('Header 1\none two three\nfour five\nsix seven\n');
    expect(h.text.slice(h.from, h.to)).toBe('two three\nfou');
    expect(h.backward).toBe(false);
    expect(slices(h)).toEqual(['"one two " main.tex:3@4', '"three" intro.tex:7@undefined', '"four five" main.tex:5@4', '"six seven" main.tex:6@undefined']);
  });

  test('over two pages and backwards', () => {
    const h = highlightText([page0, page1], { page: 0, line: 2, char: 0 }, { page: 1, line: 0, char: 2 }, true);
    expect(h.text.slice(h.from, h.to)).toBe('four five\nsix');
    expect(h.backward).toBe(true);
  });

  test('a character written as two units is taken whole', () => {
    const part: PagePart = { index: 0, lines: [line('a𝑥b', 100, 100)], geometry, sync: null, versions: {} };
    const h = highlightText([part], { page: 0, line: 0, char: 1 }, { page: 0, line: 0, char: 1 }, false);
    expect(h.text.slice(h.from, h.to)).toBe('𝑥');
  });

  test('on a turned page the records are read in the page’s own coordinates', () => {
    // a page shown a quarter turned: its lines read downward, its records lie as TeX set them
    const rotated: PageGeometry = { width: 792, height: 612, box: [0, 0, 612, 792], rotate: 90 };
    // displayToPage for 90°: (dx, dy) → (dy, h − dx) with h = 792
    const part: PagePart = { index: 0, lines: [turned('wide', 692, 100)], geometry: rotated, sync: sync([[100, 98, 20, 0, 9]]), versions: {} };
    const h = highlightText([part], { page: 0, line: 0, char: 0 }, { page: 0, line: 0, char: 3 }, false);
    expect(slices(h)).toEqual(['"wide" main.tex:9@undefined']);
  });
});
