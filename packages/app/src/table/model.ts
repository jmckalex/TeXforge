/**
 * The table window's model (docs/25 §5), pure: no DOM. The working copy is the source pane's text:
 * the link's range as the window has it (the float holding the table, or the table's environment).
 * Its table is found in it (`placeOf`) and read into a grid (packages/tables), whose edits are
 * replacements of the table's text, carried to the working copy (`toWorking`). What TeX made of
 * the table comes back from the table session as SyncTeX's records of its alignment, from which
 * each cell's box on the typeset page is found (`cellBoxes`), once the measured rows and cells are
 * the ones the parse predicts (packages/tables `matchShape`: the overlay is "confirmed"), else why not.
 *
 * Its *base* is the paper's text of the range as the session last reported it, and its unapplied
 * edits are a change set from the base to it (as a picture window's: picture/model.ts).
 */

import { ChangeSet } from '@codemirror/state';
import {
  alignmentsAt,
  cellAt,
  cellOver,
  columnTypesIn,
  gridOf,
  matchShape,
  parseSynctex,
  parseTable,
  predictShape,
  rotationOf,
  rowMakersIn,
  styleOf,
  tablesIn,
  type Alignment,
  type CellRange,
  type FoundTable,
  type Grid,
  type GridCell,
  type HeaderStyle,
  type Replacement,
  type SyncBox,
} from '@texforge/tables';

// ---------------------------------------------------------------- the working copy's table

/** The environments a table window edits (editor table-link.ts `TABLE_WINDOW_ENVS`; core's list). */
const ENVS = new Set(['tabular', 'tabular*', 'tabularx', 'tabulary', 'tabu', 'array', 'tblr', 'talltblr', 'NiceTabular', 'NiceTabular*', 'NiceArray', 'xltabular', 'longtable', 'longtable*', 'longtblr', 'supertabular', 'mpsupertabular']);

export interface Place {
  /** UTF-16 offsets of the table's environment in the working copy. */
  from: number;
  to: number;
  env: string;
  /** The table as found (packages/tables find.ts), for the edits that reach round it (around.ts `placeOf`). */
  found: FoundTable;
  /** The table after it, when the working copy holds two (a table split, stage 7 `splitTable`; `joinTables` puts them together). */
  second?: FoundTable;
}

/** The working copy's table (the first, when a split left two), or why there is none (or more than two). */
export function placeOf(text: string): Place | { why: string } {
  const found = tablesIn(text).filter((t) => t.kind === 'environment' && t.closed && !t.inDefinition && ENVS.has(t.env));
  if (found.length === 0) return { why: 'The text has no table now: its \\begin or \\end is gone.' };
  // a table in a table's cell: the outer one
  const outer = found.filter((t) => !found.some((o) => o !== t && o.from <= t.from && t.to <= o.to));
  if (outer.length > 2) return { why: 'The text has more than two tables now; the window edits one.' };
  const t = outer[0]!;
  return { from: t.from, to: t.to, env: t.env, found: t, ...(outer[1] ? { second: outer[1] } : {}) };
}

/** The working copy's table read: its place and grid, with the column types and row makers the paper's preamble defines. */
export interface Table {
  place: Place;
  grid: Grid;
}

/** The document's column types and row makers, for reading a table and for edits that read it again. */
export function docOptions(preamble: string, text: string): { types: ReturnType<typeof columnTypesIn>; rowMakers: ReturnType<typeof rowMakersIn> } {
  const all = `${preamble}\n${text}`;
  return { types: columnTypesIn(all), rowMakers: rowMakersIn(all) };
}

export function tableOf(text: string, preamble: string): Table | { why: string } {
  const place = placeOf(text);
  if ('why' in place) return place;
  const src = text.slice(place.from, place.to);
  const { types, rowMakers } = docOptions(preamble, text);
  const grid = gridOf(parseTable(src, { types }), { rowMakers });
  return { place, grid };
}

/** An edit of the table's text as changes of the working copy. */
export function toWorking(place: Place, reps: readonly Replacement[]): Array<{ from: number; to: number; insert: string }> {
  return [...reps].sort((a, b) => a.from - b.from || a.to - b.to).map((r) => ({ from: r.from + place.from, to: r.to + place.from, insert: r.insert }));
}

/**
 * The cell that holds slot (row, col): the cell starting there (a row's own cell under a
 * `\multirow` too), else the span over it (a `\multicolumn`'s, a `\multirow`'s), or null (absent).
 */
export function cellOf(g: Grid, row: number, col: number): GridCell | null {
  return cellAt(g, row, col) ?? cellOver(g, row, col);
}

/** The slots a cell takes. */
export function cellRange(c: GridCell): CellRange {
  return { top: c.row, left: c.col, bottom: c.row + c.rowSpan - 1, right: c.col + c.colSpan - 1 };
}

/** A range grown until no merged cell crosses its edge. */
export function grow(g: Grid, r: CellRange): CellRange {
  let out = { ...r };
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (let row = out.top; row <= out.bottom; row++) {
      for (let col = out.left; col <= out.right; col++) {
        const c = cellOf(g, row, col);
        if (!c) continue;
        const cr = cellRange(c);
        if (cr.top < out.top || cr.left < out.left || cr.bottom > out.bottom || cr.right > out.right) {
          out = { top: Math.min(out.top, cr.top), left: Math.min(out.left, cr.left), bottom: Math.max(out.bottom, cr.bottom), right: Math.max(out.right, cr.right) };
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return out;
}

/**
 * The active cell moved by (dr, dc) slots, past the rest of a merged cell; clamped to the grid.
 * From a merged cell, a move down starts below its last row, a move right after its last column.
 */
export function moveCell(g: Grid, at: { row: number; col: number }, dr: number, dc: number): { row: number; col: number } {
  const rows = g.rows.length;
  const cols = g.columns;
  if (rows === 0 || cols === 0) return { row: 0, col: 0 };
  const here = cellOf(g, at.row, at.col);
  let row = at.row;
  let col = at.col;
  if (here) {
    if (dr > 0) row = here.row + here.rowSpan - 1;
    if (dr < 0) row = here.row;
    if (dc > 0) col = here.col + here.colSpan - 1;
    if (dc < 0) col = here.col;
  }
  row = Math.max(0, Math.min(rows - 1, row + dr));
  col = Math.max(0, Math.min(cols - 1, col + dc));
  const c = cellOf(g, row, col);
  return c ? { row: c.row, col: c.col } : { row, col };
}

/** Tab (1) and ⇧Tab (−1): the next cell in reading order, or null past the table's last (first) cell. */
export function tabCell(g: Grid, at: { row: number; col: number }, dir: 1 | -1): { row: number; col: number } | null {
  const cols = g.columns;
  const here = cellOf(g, at.row, at.col);
  let row = here ? here.row : at.row;
  let col = here ? (dir > 0 ? here.col + here.colSpan - 1 : here.col) : at.col;
  for (let n = 0; n < g.rows.length * cols + 1; n++) {
    col += dir;
    if (col >= cols) {
      col = 0;
      row++;
    } else if (col < 0) {
      col = cols - 1;
      row--;
    }
    if (row < 0 || row >= g.rows.length) return null;
    const c = cellOf(g, row, col);
    if (!c) return { row, col };
    // a merged cell is reached at its first slot (top-left); its other slots are passed
    if (c.row === row && c.col === col) return { row, col };
  }
  return null;
}

// ---------------------------------------------------------------- the paper changed (as a picture window's: picture/model.ts)

export type PaperChange = { kind: 'unchanged' } | { kind: 'same' } | { kind: 'follow'; text: string } | { kind: 'merged'; changes: ChangeSet; pending: ChangeSet } | { kind: 'conflict' };

/** The one change from `a` to `b`: their common start and end kept. */
export function diffChanges(a: string, b: string): ChangeSet {
  const n = Math.min(a.length, b.length);
  let p = 0;
  while (p < n && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < n - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  if (p === a.length && p === b.length) return ChangeSet.empty(a.length);
  return ChangeSet.of([{ from: p, to: a.length - s, insert: b.slice(p, b.length - s) }], a.length);
}

function changedRanges(c: ChangeSet): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  c.iterChangedRanges((fromA, toA) => out.push([fromA, toA]));
  return out;
}

/** The paper's text of the range is now `paper`; the window's base was `base`, its text `mine`, its edits from base to mine `pending`. */
export function paperChanged(base: string, mine: string, pending: ChangeSet, paper: string): PaperChange {
  if (paper === mine) return { kind: 'same' };
  if (paper === base) return { kind: 'unchanged' };
  if (pending.empty || base === mine) return { kind: 'follow', text: paper };
  if (pending.length !== base.length) return { kind: 'conflict' };
  const theirs = diffChanges(base, paper);
  const rb = changedRanges(pending);
  if (changedRanges(theirs).some(([f, t]) => rb.some(([g, u]) => f <= u && g <= t))) return { kind: 'conflict' };
  return { kind: 'merged', changes: theirs.map(pending), pending: pending.map(theirs) };
}

export const normalise = (s: string): string => s.replace(/\r\n?/g, '\n');

// ---------------------------------------------------------------- the typeset table (SyncTeX)

/** PDF points (bp) per scaled point. */
const BP = 72 / 72.27 / 65536;

/** A rectangle on the typeset page, in PDF points from its top left: [left, top, right, bottom]. */
export type Rect = [number, number, number, number];

export interface Measured {
  /** Each cell's box, by `row,col` of its first slot. */
  cells: Map<string, Rect>;
  /** Each row's band (top to bottom of its row box) and each column's (left to right of its slots), for headers and lines. */
  rows: Rect[];
  columns: Rect[];
  /** The alignment's box. */
  table: Rect;
  /** The page the table is on (1-based, in the result's pages). */
  page: number;
  /** SyncTeX's alignment, for the columns' widths (packages/tables `measureColumns`). */
  alignment: Alignment;
}

/** What the window reads of a result: the cells' boxes when the measured shape is the predicted one, else why not. */
export type Measure = { ok: true; measured: Measured } | { ok: false; why: string };

const rectOf = (b: SyncBox): Rect => [b.x * BP, (b.y - b.H) * BP, (b.x + b.W) * BP, (b.y + b.D) * BP];

/**
 * The cells' boxes of the typeset table: SyncTeX's records (`sync`, the session's sheets), the
 * table's input `tag`, the line the typeset text starts on in its file (`firstLine`), the text
 * typeset and the table's place and grid in it. The alignment is the vbox SyncTeX gives the line of
 * `\end{…}`; its rows are matched with the grid's (packages/tables `predictShape`, `matchShape`).
 */
export function cellBoxes(sync: string | null, tag: number | null, firstLine: number, text: string, place: Place, g: Grid): Measure {
  if (sync === null || tag === null) return { ok: false, why: 'the run wrote no SyncTeX for the table' };
  const predicted = predictShape(g);
  if (!predicted && g.tblr) return { ok: false, why: 'tabularray sets its table without TeX’s \\halign, so SyncTeX has no cells to place: its cells are edited in the source grid' };
  if (!predicted) return { ok: false, why: /^(longtable|xltabular|supertabular|xtabular)/.test(g.table.env) ? `a ${g.table.env}’s rows go to the page one by one: its cells are edited in the source grid` : 'the table has rows the parse does not lay out (rows made by a macro, \\hhline, a spec it cannot count)' };
  const endAt = g.table.end ? place.from + g.table.end.from : place.to - 1;
  let endLine = firstLine;
  for (let i = 0; i < endAt && i < text.length; i++) if (text.charCodeAt(i) === 10) endLine++;
  const f = parseSynctex(sync);
  const { alignment, why } = matchShape(predicted, alignmentsAt(f, tag, endLine));
  if (!alignment) return { ok: false, why: why ?? 'the typeset table was not found' };
  const cells = new Map<string, Rect>();
  const rowBands: Rect[] = new Array(g.rows.length);
  const colLeft = new Array<number>(g.columns).fill(Infinity);
  const colRight = new Array<number>(g.columns).fill(-Infinity);
  predicted.forEach((p, k) => {
    if (p.kind !== 'data' || p.row === undefined) return;
    const rowBox = alignment.rows[k]!;
    rowBands[p.row] = rectOf(rowBox);
    const boxes = rowBox.children.filter((c) => c.kind === 'hbox');
    boxes.forEach((b, slot) => {
      if (b.void) return;
      const r = rectOf(b);
      const gc = cellAt(g, p.row!, slot);
      if (gc && gc.row === p.row && gc.col === slot) cells.set(`${gc.row},${gc.col}`, r);
      if (gc && gc.colSpan === 1) {
        colLeft[slot] = Math.min(colLeft[slot]!, r[0]);
        colRight[slot] = Math.max(colRight[slot]!, r[2]);
      }
    });
  });
  const table = rectOf(alignment.box);
  // a column every cell of which is merged: between its neighbours
  for (let c = 0; c < g.columns; c++) {
    if (Number.isFinite(colLeft[c]!)) continue;
    colLeft[c] = c > 0 && Number.isFinite(colRight[c - 1]!) ? colRight[c - 1]! : table[0];
    colRight[c] = colLeft[c]!;
  }
  for (let r = 0; r < g.rows.length; r++) rowBands[r] ??= [table[0], table[1], table[2], table[1]];
  // a merged cell's box spans its rows (a \multirow's box is its top row's)
  for (const [key, rect] of cells) {
    const [row, col] = key.split(',').map(Number) as [number, number];
    const c = cellAt(g, row, col);
    if (c && c.rowSpan > 1) {
      const last = rowBands[Math.min(g.rows.length - 1, row + c.rowSpan - 1)]!;
      cells.set(key, [rect[0], rect[1], rect[2], Math.max(rect[3], last[3])]);
    }
  }
  const columns: Rect[] = colLeft.map((l, c) => [l, table[1], colRight[c]!, table[3]]);
  return { ok: true, measured: { cells, rows: rowBands.map((b) => [table[0], b[1], table[2], b[3]]), columns, table, page: alignment.page, alignment } };
}

/** The box of a range: the union of its cells' boxes (and of the bands of rows and columns it covers). */
export function rangeRect(m: Measured, r: CellRange): Rect | null {
  const rows = m.rows.slice(r.top, r.bottom + 1);
  const cols = m.columns.slice(r.left, r.right + 1);
  if (!rows.length || !cols.length) return null;
  return [Math.min(...cols.map((c) => c[0])), Math.min(...rows.map((b) => b[1])), Math.max(...cols.map((c) => c[2])), Math.max(...rows.map((b) => b[3]))];
}

/** The slot at a point of the page (PDF points), or null outside the table. */
export function slotAt(m: Measured, x: number, y: number): { row: number; col: number } | null {
  const t = m.table;
  if (x < t[0] - 0.5 || x > t[2] + 0.5 || y < t[1] - 0.5 || y > t[3] + 0.5) return null;
  let row = m.rows.findIndex((b) => y >= b[1] && y <= b[3]);
  if (row < 0) {
    // between rows (a rule's height): the nearer one
    let best = Infinity;
    m.rows.forEach((b, k) => {
      const d = Math.min(Math.abs(y - b[1]), Math.abs(y - b[3]));
      if (d < best) [best, row] = [d, k];
    });
  }
  let col = m.columns.findIndex((c) => x >= c[0] && x <= c[2]);
  if (col < 0) {
    let best = Infinity;
    m.columns.forEach((c, k) => {
      const d = Math.min(Math.abs(x - c[0]), Math.abs(x - c[2]));
      if (d < best) [best, col] = [d, k];
    });
  }
  return row >= 0 && col >= 0 ? { row, col } : null;
}

// ---------------------------------------------------------------- packages

/** The packages a candidate needs typeset with (edits' asks), as names the session takes. */
export const SESSION_PACKAGES = new Set(['booktabs', 'multirow', 'array', 'colortbl', 'xcolor', 'makecell', 'hhline', 'longtable', 'tabularx', 'tabulary', 'siunitx', 'dcolumn', 'threeparttable', 'rotating', 'pdflscape', 'diagbox', 'graphicx', 'adjustbox', 'tabularray', 'caption', 'float', 'ltablex', 'xltabular', 'bigstrut', 'amsmath', 'lscape', 'tblr-booktabs']);

/** The cells the ranges meet, each once, by its first slot (a merged cell once): what the cell edits of stage 5 take. */
export function cellsIn(g: Grid, ranges: readonly CellRange[]): Array<{ row: number; col: number }> {
  const seen = new Set<string>();
  const out: Array<{ row: number; col: number }> = [];
  for (const r of ranges)
    for (let row = r.top; row <= r.bottom; row++)
      for (let col = r.left; col <= r.right; col++) {
        const c = cellOf(g, row, col);
        if (!c || g.rows[c.row]?.shown) continue;
        const k = `${c.row},${c.col}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ row: c.row, col: c.col });
      }
  return out;
}

/** A cell's look as packages/tables headers.ts reads it: turned or not, and its font (a style goes inside a turn). */
export function lookOf(g: Grid, row: number, col: number): { turned: boolean; style: HeaderStyle | null } {
  const c = cellOf(g, row, col);
  if (!c) return { turned: false, style: null };
  const s = g.table.text;
  const turn = rotationOf(s, c.text.from, c.text.to);
  const st = turn ? styleOf(s, turn.inner.from, turn.inner.to) : styleOf(s, c.text.from, c.text.to);
  return { turned: turn !== null, style: st?.style ?? null };
}

/** Column letters (A, B, …, Z, AA, …) for the grid's headers. */
export function columnName(n: number): string {
  let s = '';
  let k = n + 1;
  while (k > 0) {
    const m = (k - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    k = Math.floor((k - 1) / 26);
  }
  return s;
}
