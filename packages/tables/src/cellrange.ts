/**
 * A rectangle of a table's grid (docs/25 §4, stage 4): the table window's selection, and what the
 * range edits (range.ts and its relatives) and the borders (borders.ts) act on. Logical rows and
 * columns (slots), 0-based, both ends included. Pure; no DOM.
 */
import type { Grid } from './grid.ts';
import type { CellRange } from './structure.ts';

export type { CellRange };

/** The range with its corners in order. */
export const normalizeRange = (r: CellRange): CellRange => ({
  top: Math.min(r.top, r.bottom),
  left: Math.min(r.left, r.right),
  bottom: Math.max(r.top, r.bottom),
  right: Math.max(r.left, r.right),
});

/** The range from one corner to another (either order). */
export const rangeBetween = (r0: number, c0: number, r1 = r0, c1 = c0): CellRange => normalizeRange({ top: r0, left: c0, bottom: r1, right: c1 });

/** Whether slot (row, col) is in the range. */
export const inRange = (r: CellRange, row: number, col: number): boolean => row >= r.top && row <= r.bottom && col >= r.left && col <= r.right;

/** The range cut to the grid (null when nothing of it is in the grid). */
export function clampRange(g: Grid, r: CellRange): CellRange | null {
  const n = normalizeRange(r);
  const out = { top: Math.max(0, n.top), left: Math.max(0, n.left), bottom: Math.min(g.rows.length - 1, n.bottom), right: Math.min(g.columns - 1, n.right) };
  return out.top <= out.bottom && out.left <= out.right ? out : null;
}

/** Every slot of the table. */
export const wholeTable = (g: Grid): CellRange => ({ top: 0, left: 0, bottom: Math.max(0, g.rows.length - 1), right: Math.max(0, g.columns - 1) });

/** Rows `a`..`b` (either order), every column. */
export const rowsRange = (g: Grid, a: number, b = a): CellRange => rangeBetween(a, 0, b, Math.max(0, g.columns - 1));

/** Columns `a`..`b` (either order), every row. */
export const columnsRange = (g: Grid, a: number, b = a): CellRange => rangeBetween(0, a, Math.max(0, g.rows.length - 1), b);

/** How many slots wide and high. */
export const rangeSize = (r: CellRange): { rows: number; columns: number } => ({ rows: r.bottom - r.top + 1, columns: r.right - r.left + 1 });
