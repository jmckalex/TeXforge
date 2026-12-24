/**
 * Matrices and repeats on the canvas (docs/22 §8, stage 8a; packages/tikz matrix.ts and repeat.ts):
 * a selected `\matrix`'s cells outlined where the run put them, the cell under the pointer, the text
 * a double-click edits; a selected `\foreach`'s copies, each outlined. Pure: the page draws them and
 * makes the edits.
 */
import { flatItems, matrixCells, nodeSpecs, readMatrix, readRepeat, repeatCopies, type CapStatement, type Item, type ItemMatch, type Matrix, type MatrixCell, type Repeat } from '@texforge/tikz';
import type { Pt } from '@texforge/tikz';
import type { Box } from './model.ts';
import { outlineBox } from './transform-hands.ts';

export interface CellBox {
  row: number;
  column: number;
  /** On the canvas; an empty cell's from its row's and its column's other cells. */
  box: Box;
  empty: boolean;
  /** The text a double-click edits (a matrix of nodes' cell text, or another matrix's cell's one node's), or null. */
  text: string | null;
}

export interface MatrixView {
  matrix: Matrix;
  cells: CellBox[];
  /** Why the cells are not outlined (the matrix is turned, the run's nodes do not agree), or null. */
  why: string | null;
}

/** The text of a cell a double-click edits, or null when it holds no single node. */
function cellText(text: string, mx: Matrix, cl: MatrixCell): string | null {
  if (mx.kind !== 'cells') return cl.text ? text.slice(cl.text.from, cl.text.to) : '';
  const sts = flatItems(cl.items ?? []).map((x) => x.item);
  if (sts.length !== 1 || sts[0]!.kind !== 'statement') return null;
  const specs = nodeSpecs(sts[0]!).filter((n) => n.text);
  return specs.length === 1 ? text.slice(specs[0]!.text!.inner.from, specs[0]!.text!.inner.to) : null;
}

/** A `\matrix` item read and its cells placed by the run (null: not a matrix the parser read whole). */
export function matrixView(text: string, item: Item, m: ItemMatch | null): MatrixView | null {
  if (item.kind !== 'statement') return null;
  const mx = readMatrix(text, item);
  if (!mx) return null;
  if (!m) return { matrix: mx, cells: [], why: 'it is not typeset yet' };
  const mm = matrixCells(text, mx, m);
  if (!mm.placed) return { matrix: mx, cells: [], why: mm.why ?? 'its cells are not placed' };
  const placed = mm.cells.filter((c) => c.box && !c.cell.empty);
  const rowSpan = (r: number): [number, number] | null => {
    const bs = placed.filter((c) => c.cell.row === r).map((c) => c.box!);
    return bs.length ? [Math.min(...bs.map((b) => b.miny)), Math.max(...bs.map((b) => b.maxy))] : null;
  };
  const colSpan = (k: number): [number, number] | null => {
    const bs = placed.filter((c) => c.cell.column === k).map((c) => c.box!);
    return bs.length ? [Math.min(...bs.map((b) => b.minx)), Math.max(...bs.map((b) => b.maxx))] : null;
  };
  const cells: CellBox[] = [];
  for (const c of mm.cells) {
    let box: Box | null = c.box && !c.cell.empty ? [c.box.minx, c.box.miny, c.box.maxx, c.box.maxy] : null;
    if (!box) {
      const ys = rowSpan(c.cell.row);
      const xs = colSpan(c.cell.column);
      if (ys && xs) box = [xs[0], ys[0], xs[1], ys[1]];
    }
    if (box) cells.push({ row: c.cell.row, column: c.cell.column, box, empty: c.cell.empty, text: cellText(text, mx, c.cell) });
  }
  return { matrix: mx, cells, why: null };
}

/** The cell at a canvas point (within `tolerance`), the smallest first. */
export function cellAtPoint(cells: readonly CellBox[], p: Pt, tolerance: number): CellBox | null {
  const hits = cells.filter((c) => p[0] >= c.box[0] - tolerance && p[0] <= c.box[2] + tolerance && p[1] >= c.box[1] - tolerance && p[1] <= c.box[3] + tolerance);
  hits.sort((a, b) => (a.box[2] - a.box[0]) * (a.box[3] - a.box[1]) - (b.box[2] - b.box[0]) * (b.box[3] - b.box[1]));
  return hits[0] ?? null;
}

export interface CopyBox {
  index: number;
  /** The copy's variables as pgffor binds them (`\x=2`). */
  words: string;
  box: Box;
  statements: CapStatement[];
}

export interface RepeatView {
  repeat: Repeat;
  copies: CopyBox[];
  why: string | null;
}

/** The box of some run statements. */
export function statementsBox(statements: readonly CapStatement[]): Box | null {
  return outlineBox({ statements, drawn: [], nodes: [] } as unknown as ItemMatch);
}

/** A `\foreach` item read, and its copies tied to the run's statements (null: not a `\foreach` the parser could read). */
export function repeatView(text: string, item: Item, m: ItemMatch | null): RepeatView | null {
  const rep = readRepeat(text, item);
  if (!rep) return null;
  if (!m) return { repeat: rep, copies: [], why: 'it is not typeset yet' };
  const { copies, why } = repeatCopies(text, rep, m);
  if (why) return { repeat: rep, copies: [], why };
  const out: CopyBox[] = [];
  for (const c of copies) {
    const box = statementsBox(c.statements);
    if (box)
      out.push({
        index: c.index,
        words: Object.entries(c.bindings)
          .map(([k, v]) => `${k}=${v}`)
          .join(', '),
        box,
        statements: c.statements,
      });
  }
  return { repeat: rep, copies: out, why: null };
}
