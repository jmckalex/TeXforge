/**
 * Several rows, columns or cells at once (docs/25 §4 "Insert or delete several at once"; stage 5):
 * the range forms of stage 2's row, column, alignment and move commands, and of a cell's alignment.
 *
 * Each is the single edit applied in turn, every step on the text the step before left (a parse is
 * milliseconds), the steps' packages gathered, the whole given as one replacement of the table's
 * text: one change for the editor, one step for the window. A step that is refused refuses the
 * whole, with its reason.
 *
 * Inverses: rows or columns inserted, then deleted, give the text back; rows or columns moved, then
 * moved back; alignments set, then set back one by one; cells aligned, then given `null`.
 */
import type { Grid, GridOptions } from './grid.ts';
import { gridOf } from './grid.ts';
import type { ParseOptions } from './parse.ts';
import { parseTable } from './parse.ts';
import type { EditResult, InsertColumnOptions, InsertRowOptions } from './edit.ts';
import { applyReplacements, deleteColumn, deleteRow, insertColumn, insertRow, ok, refuse, withPackages } from './edit.ts';
import { diffReplacement } from './cells.ts';
import { moveColumn, moveRow } from './move.ts';
import type { ColumnAlignment } from './align-column.ts';
import { setAlignment } from './align-column.ts';
import type { CellAlignment } from './structure.ts';
import { setCellAlignment } from './structure.ts';
import type { FinishOptions } from './finish.ts';

export type ChainOptions = ParseOptions & GridOptions;

/** A step of a chain: an edit of the grid the step before left. */
export type Step = (g: Grid) => EditResult;

/**
 * Edits applied one after another, each to the text the last one left, as one replacement of the
 * first grid's text (with every step's packages). `o` reads each text again (column types, row makers).
 */
export function chainEdits(g: Grid, steps: readonly Step[], o: ChainOptions = {}): EditResult {
  const start = g.table.text;
  let text = start;
  let cur = g;
  const packages = new Set<string>();
  for (const step of steps) {
    const r = step(cur);
    if (!r.ok) return r;
    if (!r.replacements.length) continue;
    text = applyReplacements(text, r.replacements);
    for (const p of r.packages ?? []) packages.add(p);
    cur = gridOf(parseTable(text, o), o);
  }
  return withPackages(ok(start, diffReplacement(start, text)), [...packages]);
}

const span = (from: number, to: number): number[] => Array.from({ length: Math.abs(to - from) + 1 }, (_, k) => Math.min(from, to) + k);

export interface InsertRowsOptions extends InsertRowOptions, ChainOptions {
  /** The new rows' cells, row by row (fewer rows or cells: empty ones). */
  rows?: readonly (readonly string[])[];
}

/** Insert `count` rows so that the first becomes row `at`; the others follow it, in its section. */
export function insertRows(g: Grid, at: number, count: number, o: InsertRowsOptions = {}): EditResult {
  if (count < 1) return refuse('no rows to insert');
  const steps: Step[] = Array.from({ length: count }, (_, k) => (x: Grid) => insertRow(x, at + k, { cells: o.rows?.[k] ?? [], side: k === 0 ? (o.side ?? 'below') : 'below' }));
  return chainEdits(g, steps, o);
}

/** Delete rows `from` … `to` (inclusive, either order). */
export function deleteRows(g: Grid, from: number, to: number, o: ChainOptions = {}): EditResult {
  const rows = span(from, to);
  if (rows.length >= g.rows.length) return refuse('a table keeps at least one row');
  return chainEdits(g, rows.map(() => (x: Grid) => deleteRow(x, rows[0]!)), o);
}

export interface InsertColumnsOptions extends InsertColumnOptions, ChainOptions {
  /** The new columns' cells, column by column, by logical row. */
  columns?: readonly (readonly string[])[];
}

/** Insert `count` columns so that the first becomes column `at`; the others follow it. */
export function insertColumns(g: Grid, at: number, count: number, o: InsertColumnsOptions = {}): EditResult {
  if (count < 1) return refuse('no columns to insert');
  const steps: Step[] = Array.from({ length: count }, (_, k) => (x: Grid) => insertColumn(x, at + k, { ...(o.spec !== undefined ? { spec: o.spec } : {}), cells: o.columns?.[k] ?? [], side: k === 0 ? (o.side ?? 'right') : 'right' }));
  return chainEdits(g, steps, o);
}

/** Delete columns `from` … `to` (inclusive, either order). */
export function deleteColumns(g: Grid, from: number, to: number, o: ChainOptions = {}): EditResult {
  const cols = span(from, to);
  if (cols.length >= g.columns) return refuse('a table keeps at least one column');
  return chainEdits(g, cols.map(() => (x: Grid) => deleteColumn(x, cols[0]!)), o);
}

/** Set several columns' alignment. */
export function setAlignments(g: Grid, cols: readonly number[], a: ColumnAlignment, o: ChainOptions = {}): EditResult {
  if (!cols.length) return refuse('no columns');
  return chainEdits(g, [...new Set(cols)].map((c) => (x: Grid) => setAlignment(x, c, a)), o);
}

/** Align several cells (or, with `null`, give them back their columns' alignment). */
export function setCellAlignments(g: Grid, cells: ReadonlyArray<{ row: number; col: number }>, a: CellAlignment | null, o: ChainOptions = {}): EditResult {
  if (!cells.length) return refuse('no cells');
  // from the end, so that each step's cell is where it was
  const sorted = [...cells].sort((p, q) => q.row - p.row || q.col - p.col);
  return chainEdits(g, sorted.map((c) => (x: Grid) => setCellAlignment(x, c.row, c.col, a, o.types ? { types: o.types } : {})), o);
}

/**
 * Move rows `from` … `to` (a block, inclusive) so that its first row becomes row `dest`; the rows
 * between shift. Each row is moved by stage 2's `moveRow`, with its refusals (a `\multirow` tying a
 * row to one outside the block, a `\cmidrule` under one, different longtable sections).
 */
export function moveRows(g: Grid, from: number, to: number, dest: number, o: ChainOptions = {}): EditResult {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const n = hi - lo + 1;
  if (lo < 0 || hi >= g.rows.length) return refuse('no such rows');
  if (dest < 0 || dest + n > g.rows.length) return refuse(dest < 0 ? 'the rows are the first' : 'the rows are the last');
  if (dest === lo) return ok(g.table.text, []);
  // down: the block's last row first; up: its first row first
  const steps: Step[] = dest > lo ? span(hi, lo).reverse().map((r, k) => (x: Grid) => moveRow(x, hi - k, hi - k + (dest - lo))) : span(lo, hi).map((r) => (x: Grid) => moveRow(x, r, r - (lo - dest)));
  return chainEdits(g, steps, o);
}

/** Move columns `from` … `to` (a block) so that its first column becomes column `dest`. */
export function moveColumns(g: Grid, from: number, to: number, dest: number, o: ChainOptions & FinishOptions = {}): EditResult {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const n = hi - lo + 1;
  if (lo < 0 || hi >= g.columns) return refuse('no such columns');
  if (dest < 0 || dest + n > g.columns) return refuse(dest < 0 ? 'the columns are the first' : 'the columns are the last');
  if (dest === lo) return ok(g.table.text, []);
  const steps: Step[] =
    dest > lo
      ? span(lo, hi).map((_, k) => (x: Grid) => moveColumn(x, hi - k, hi - k + (dest - lo), o))
      : span(lo, hi).map((c) => (x: Grid) => moveColumn(x, c, c - (lo - dest), o));
  return chainEdits(g, steps, o);
}
