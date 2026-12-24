/**
 * tabularray's spans on the grid (docs/25 stage 7). In a tblr table a span is `\SetCell[r=2,c=3]{…}`
 * at the start of its top-left cell, or the key `cell{i}{j}={r=2,c=3}{…}` in the inner spec; either
 * way the cells it covers stay in the source (empty or not: tabularray ignores their text), so each
 * source cell keeps its slot and the covered slots are `covered`, with their own cell. This is
 * multirow's model in both directions, so the grid's readers (the window, `setCellText`) need nothing
 * new. The structural edits of tblr tables are tblr-edit.ts's (stage 1's `insertRow` and the others
 * hand a tblr grid to them).
 */
import type { Grid, GridCell } from './grid.ts';
import type { Span } from './scan.ts';
import type { TblrKey } from './tblr-spec.ts';
import { readSelector, resolveSelector, spanOptions } from './tblr-spec.ts';

/** A span of a tblr table: where it starts (0-based), how far it reaches, and what writes it. */
export interface TblrSpan {
  row: number;
  col: number;
  r: number;
  c: number;
  /** `command`: the cell's `\SetCell`; `key`: a `cell{i}{j}={r=…,c=…}` key of the inner spec. */
  source: 'command' | 'key';
  key?: TblrKey;
  /** The text of the count when it is written (`r=2`'s `2`), for edits that change it. */
  rSpan: Span | null;
  cSpan: Span | null;
}

/** What the grid of a tblr table carries (`Grid.tblr`). */
export interface TblrGrid {
  spans: TblrSpan[];
}

/** The spans of a tblr table's grid laid out on its slots (the grid built flat, each source cell in its own slot). */
export function applyTblrSpans(g: Grid): TblrGrid {
  const t = g.table;
  const s = t.text;
  const spans: TblrSpan[] = [];
  const n = g.rows.length;
  const m = g.columns;
  // keys first: a cell's own \SetCell is set after the inner spec, so it wins
  for (const k of t.tblr?.keys ?? []) {
    if (k.name !== 'cell' || k.selectors.length !== 2 || k.groups.length !== 2) continue;
    const so = spanOptions(s, k.groups[0]);
    if (!so || (so.r === 1 && so.c === 1)) continue;
    const rows = resolveSelector(readSelector(s, k.selectors[0]!.inner), n);
    const cols = resolveSelector(readSelector(s, k.selectors[1]!.inner), m);
    for (const i of rows.indices) for (const j of cols.indices) spans.push({ row: i - 1, col: j - 1, r: so.r, c: so.c, source: 'key', key: k, rSpan: so.rSpan, cSpan: so.cSpan });
  }
  g.rows.forEach((gr, ri) => {
    for (const gc of gr.cells) {
      const sc = gc.cell.setCell;
      if (!sc || sc.r === null || sc.c === null || (sc.r === 1 && sc.c === 1)) continue;
      const so = spanOptions(s, sc.opt);
      for (let k = spans.length - 1; k >= 0; k--) if (spans[k]!.row === ri && spans[k]!.col === gc.col) spans.splice(k, 1);
      spans.push({ row: ri, col: gc.col, r: sc.r, c: sc.c, source: 'command', rSpan: so?.rSpan ?? null, cSpan: so?.cSpan ?? null });
    }
  });
  const kept: TblrSpan[] = [];
  for (const sp of spans) {
    if (sp.row + sp.r > n || sp.col + sp.c > m) {
      g.problems.push(`row ${sp.row + 1}: a tblr span of ${sp.r}×${sp.c} reaches past the table`);
      continue;
    }
    const top = g.slots[sp.row]![sp.col]!;
    if (top.kind !== 'cell') {
      g.problems.push(`row ${sp.row + 1}, column ${sp.col + 1}: a tblr span starts in a covered or absent slot`);
      continue;
    }
    const owner: GridCell = top.cell;
    let clash = false;
    for (let r = sp.row; r < sp.row + sp.r && !clash; r++) for (let c = sp.col; c < sp.col + sp.c; c++) if ((r !== sp.row || c !== sp.col) && g.slots[r]![c]!.kind === 'covered') clash = true;
    if (clash) {
      g.problems.push(`row ${sp.row + 1}, column ${sp.col + 1}: tblr spans overlap`);
      continue;
    }
    owner.rowSpan = sp.r;
    owner.colSpan = sp.c;
    for (let r = sp.row; r < sp.row + sp.r; r++)
      for (let c = sp.col; c < sp.col + sp.c; c++) {
        if (r === sp.row && c === sp.col) continue;
        const here = g.slots[r]![c]!;
        g.slots[r]![c] = { kind: 'covered', by: owner, own: here.kind === 'cell' ? here.cell : null };
      }
    kept.push(sp);
  }
  return { spans: kept };
}
