/**
 * The source line under a point of a page for the preview's right click (src/viewer/sync.ts
 * `recordUnder`): a TikZ picture is a box whose own cells cover only its left part, so a point
 * further right in its drawing belongs to the cell on its left in the row, unless another record
 * stands between. The records are pdfLaTeX's for a figure with one picture (measured, rounded).
 */
import { describe, expect, it } from 'vitest';
import type { Sync } from '@texforge/protocol';
import { recordAt, recordUnder } from '../src/viewer/sync.ts';

// x, y (baseline), width, height, depth, file, line, column
const RECORDS = [
  // the figure's line: \caption's line (13) for its left skip, 0 for its fill on the right
  [133.8, 190.0, 136.1, 41.3, 8.3, 0, 13, -1],
  // the picture's own cell: \end{tikzpicture} (line 12), its left part only
  [269.9, 190.0, 14.6, 41.3, 8.3, 0, 12, -1],
  // a node's text inside the picture (line 10)
  [273.4, 159.0, 22.2, 7.0, 0.0, 0, 10, -1],
  // a point record where the picture's box ends
  [341.4, 190.0, 0, 41.3, 8.3, 0, 13, -1],
  [341.4, 190.0, 136.1, 41.3, 8.3, 0, 0, -1],
  // the caption's text below
  [180.0, 230.0, 250.0, 7.0, 2.0, 0, 13, -1],
];
const sync: Sync = { type: 'sync', index: 0, epoch: 1, records: new Float32Array(RECORDS.flat()), files: ['main.tex'] };
const line = (x: number, y: number): number | null => recordUnder(sync, x, y)?.line ?? null;

describe('recordUnder', () => {
  it('in the picture’s cell or its node: their line', () => {
    expect(line(275, 180)).toBe(12);
    expect(line(280, 155)).toBe(10);
  });

  it('in the drawing right of its cells: the cell on the left (recordAt finds only the left skip, or nothing)', () => {
    expect(line(320, 180)).toBe(12);
    expect(line(300, 155)).toBe(10);
    expect(recordAt(sync, 320, 180)).toBeNull();
  });

  it('in the fill right of the picture, a line 0 cell: nothing; past a point record: nothing', () => {
    expect(line(400, 180)).toBeNull();
    // the point record at the box's end stands between the picture's cell and a point beyond it
    const noFill: Sync = { ...sync, records: new Float32Array(RECORDS.filter((r) => r[6] !== 0).flat()) };
    expect(recordUnder(noFill, 400, 180)).toBeNull();
    expect(recordUnder(noFill, 320, 180)?.line).toBe(12);
  });

  it('text: its line; outside every row: nothing', () => {
    expect(line(200, 228)).toBe(13);
    expect(line(200, 400)).toBeNull();
  });
});
