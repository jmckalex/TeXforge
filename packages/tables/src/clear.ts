/**
 * A range cleared (docs/25 §4, stage 4; the table window's Delete and Cut): every cell meeting it
 * emptied (a merged cell's text, its `\multicolumn` kept), written in the separator's spacing
 * (`setCells`), so that writing the old texts back gives the text back where the table is written
 * in its own spacing. (The range forms of insert, delete and move are multi.ts's.)
 */
import type { CellRange } from './cellrange.ts';
import { normalizeRange } from './cellrange.ts';
import type { Grid } from './grid.ts';
import type { EditResult } from './edit.ts';
import { ok, refuse } from './edit.ts';
import { setCells } from './cells.ts';
import { minimal, rangeCells, rangeRefusal, writesProblem } from './range.ts';

/** Empty every cell that meets the range (a merged cell's text; the `\multicolumn` stays). */
export function clearRange(g: Grid, target: CellRange): EditResult {
  const r = normalizeRange(target);
  const why = rangeRefusal(g, r);
  if (why) return refuse(why);
  const s = g.table.text;
  const writes = rangeCells(g, r)
    .filter((c) => c.text.from < c.text.to)
    .map((c) => ({ row: c.row, col: c.col, text: '' }));
  if (!writes.length) return ok(s, []);
  const bad = writesProblem(g, writes);
  if (bad) return refuse(bad);
  return minimal(s, setCells(g, writes));
}
