/**
 * Moving rows and columns (docs/25 §3.5), and the permutation of rows a sort makes (§3.11).
 *
 * Rows. A row's body is its text from its first cell to its row end (the padding before `\\`
 * included, so that a lined-up table stays lined up), or to its last cell's text when one of the
 * rows moved has no row end. Bodies change places; the row ends (`\\[2pt]`, `\\*`) and the rules
 * between rows stay where they are, since full rules belong to positions, not rows. A comment on
 * a row's line, after its end, goes with the row when every row moved has room for one. A body
 * that lands after a row end and starts with `[` or `*` is guarded with `{}` (§1.1).
 *
 * Refused: a row a `\multirow` ties to another (it would leave its span); a `\cmidrule` under one
 * of the rows (it underlines the row above it and would have to travel with it); rows of
 * different longtable sections; longtable's caption row.
 *
 * Columns. The cells' contents change places in every row (a `\multirow` goes with its text, its
 * covered cells with it); the spec entries swap with their `>{…}` and `<{…}`, the rules and
 * separators between columns staying at their boundaries. `\cline` and `\cmidrule` ranges follow
 * their columns. Refused: a `\multicolumn` across a column moved, a column inside a `*{n}{…}`
 * whose copies differ, a range the move would split.
 */
import { cellAt } from './grid.ts';
import type { Grid, GridCell } from './grid.ts';
import { lineEnd, lineStart, mannerOf, rowStart } from './manner.ts';
import type { Row } from './parse.ts';
import type { EditResult, Replacement } from './edit.ts';
import { guardText, ok, refuse, rowStartsLine, structureRefusal, takenBefore } from './edit.ts';
import type { Span } from './scan.ts';
import { setCells } from './cells.ts';
import { finish } from './finish.ts';
import type { FinishOptions } from './finish.ts';

/** The span of a row's body: first cell to its row end (or to its last text, `endless`). */
export function rowBody(r: Row, endless: boolean): Span {
  const last = r.cells[r.cells.length - 1]!;
  return { from: rowStart(r), to: !endless && r.end ? r.end.span.from : last.content.to };
}

/** A row's comment slot: after its end, the rest of its line when that is blanks and a comment (or nothing); null when rules follow there. */
function commentSlot(s: string, r: Row): Span | null {
  if (!r.end) return null;
  const at = r.end.span.to;
  const le = lineEnd(s, at);
  return /^[ \t]*(%.*)?$/.test(s.slice(at, le)) ? { from: at, to: le } : null;
}

/** The rows a `\multirow` spans, as [top, bottom], for every multirow of more than one row. */
export function multirowRanges(g: Grid): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const gr of g.rows)
    for (const c of gr.cells) {
      if (c.rowSpan <= 1) continue;
      const n = c.cell.multirow!.n!;
      const top = n > 0 ? c.row : c.row + n + 1;
      out.push([top, top + c.rowSpan - 1]);
    }
  return out;
}

/** Why rows [lo, hi] may not be permuted, or null. */
function permuteRefusal(g: Grid, lo: number, hi: number): string | null {
  const why = structureRefusal(g);
  if (why) return why;
  for (let r = lo; r <= hi; r++) {
    const gr = g.rows[r]!;
    if (gr.cells.some((c) => c.whole)) return "longtable's caption row cannot move";
    if (gr.section !== g.rows[lo]!.section) return 'the rows are in different longtable sections';
  }
  for (let k = lo + 1; k <= hi + 1; k++) if (g.boundaries[k]?.some((r) => r.name === 'cmidrule' || r.name === 'cline')) return 'a \\cmidrule or \\cline underlines a row moved (move it by hand)';
  return null;
}

/**
 * Put the bodies of rows `positions` (in order) in a new order: position k gets the body of row
 * `order[k]` (a permutation of `positions`). Rules and row ends stay; comments travel when they
 * can. No checks of spans or rules: the callers make them.
 */
export function permuteRows(g: Grid, positions: readonly number[], order: readonly number[], o: { endEmpty?: boolean } = {}): Replacement[] {
  const s = g.table.text;
  const rows = positions.map((p) => g.rows[p]!.row);
  const endless = rows.some((r) => !r.end);
  // rows that start their lines take their indentation with them (a continuation row indented
  // further stays so); rows that share lines move from their first cell
  const own = rows.every((r) => rowStartsLine(s, r));
  const bodies = rows.map((r) => {
    const b = rowBody(r, endless);
    return own ? { from: lineStart(s, b.from), to: b.to } : b;
  });
  const text = new Map(positions.map((p, k) => [p, s.slice(bodies[k]!.from, bodies[k]!.to)]));
  const slots = rows.map((r) => commentSlot(s, r));
  const comments = slots.every((x) => x !== null) ? new Map(positions.map((p, k) => [p, s.slice(slots[k]!.from, slots[k]!.to)])) : null;
  const reps: Replacement[] = [];
  positions.forEach((p, k) => {
    const src = order[k]!;
    if (src === p) return;
    let body = text.get(src)!;
    // an empty row put last where the last row had no row end would be no row: it gets one
    if (o.endEmpty && !rows[k]!.end && body.trim() === '') body += mannerOf(g).rowEnd;
    reps.push({ from: bodies[k]!.from, to: bodies[k]!.to, insert: guardText(body, takenBefore(g, p)) });
    if (comments) reps.push({ from: slots[k]!.from, to: slots[k]!.to, insert: comments.get(src)! });
  });
  return reps;
}

/**
 * Move logical row `from` so that it becomes row `to`; the rows between shift by one. Its inverse
 * is the move back.
 */
export function moveRow(g: Grid, from: number, to: number): EditResult {
  const n = g.rows.length;
  if (from < 0 || from >= n) return refuse(`no row ${from + 1}`);
  if (to < 0 || to >= n) return refuse(to < 0 ? 'the row is the first' : 'the row is the last');
  if (from === to) return ok(g.table.text, []);
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const why = permuteRefusal(g, lo, hi);
  if (why) return refuse(why);
  if (multirowRanges(g).some(([a, b]) => a !== b && b >= lo && a <= hi)) return refuse('a \\multirow ties the row to another');
  const positions = Array.from({ length: hi - lo + 1 }, (_, k) => lo + k);
  // position k takes the row that lands there
  const order = positions.map((p) => (from < to ? (p === to ? from : p >= from && p < to ? p + 1 : p) : p === to ? from : p > to && p <= from ? p - 1 : p));
  const s = g.table.text;
  const unended = positions.findIndex((p) => !g.rows[p]!.row.end);
  if (unended >= 0) {
    const r = g.rows[order[unended]!]!.row;
    if (s.slice(rowStart(r), r.cells[r.cells.length - 1]!.content.to).trim() === '') return refuse('an empty row cannot go last: the last row has no \\\\, and empty it would be no row');
  }
  return ok(s, permuteRows(g, positions, order));
}

// ---------------------------------------------------------------- columns

/** The spec text of each column (its entry with `>{…}` and `<{…}`), and whether it can be replaced in place. */
function specTexts(g: Grid): Array<{ text: string; span: Span; top: boolean }> {
  const s = g.table.text;
  return g.table.columns.map((c) => ({ text: s.slice(c.entry.span.from, c.entry.span.to), span: c.entry.span, top: c.repeats.length === 0 && c.entry.columns === 1 }));
}

/**
 * Move column `from` so that it becomes column `to`; the columns between shift by one. Its inverse
 * is the move back.
 */
export function moveColumn(g: Grid, from: number, to: number, o: FinishOptions = {}): EditResult {
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const s = g.table.text;
  const n = g.columns;
  if (from < 0 || from >= n) return refuse(`no column ${from + 1}`);
  if (to < 0 || to >= n) return refuse(to < 0 ? 'the column is the first' : 'the column is the last');
  if (from === to) return ok(s, []);
  if (g.boundaries.some((b) => b.some((r) => r.name === 'hhline'))) return refuse('an \\hhline names every column (a later stage)');
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  // column k of the result is old column src(k)
  const src = (k: number): number => (k < lo || k > hi ? k : from < to ? (k === to ? from : k + 1) : k === to ? from : k - 1);
  const dst = (k: number): number => (k < lo || k > hi ? k : from < to ? (k === from ? to : k - 1) : k === from ? to : k + 1);
  // the spec
  const reps: Replacement[] = [];
  const specs = specTexts(g);
  for (let k = lo; k <= hi; k++) {
    const want = specs[src(k)]!.text;
    if (want === specs[k]!.text) continue;
    if (!specs[k]!.top || !specs[src(k)]!.top) return refuse('a column inside a *{n}{…} or a column type of several columns');
    reps.push({ from: specs[k]!.span.from, to: specs[k]!.span.to, insert: want });
  }
  // every row's cells
  const writes: Array<{ row: number; col: number; text: string }> = [];
  for (const [ri, gr] of g.rows.entries()) {
    if (gr.cells.some((c) => c.whole)) continue;
    const across = gr.cells.find((c) => c.colSpan > 1 && c.col <= hi && c.col + c.colSpan - 1 >= lo);
    if (across) return refuse(`a \\multicolumn in row ${ri + 1} spans a column moved`);
    const own = (k: number): GridCell | null => cellAt(g, ri, k);
    const texts: string[] = [];
    for (let k = lo; k <= hi; k++) {
      const c = own(src(k));
      texts.push(c ? s.slice(c.cell.content.from, c.cell.content.to) : '');
    }
    for (let k = lo; k <= hi; k++) {
      const c = own(k);
      const now = c ? s.slice(c.cell.content.from, c.cell.content.to) : '';
      const want = texts[k - lo]!;
      if (now === want) continue;
      if (!c && g.slots[ri]![k]!.kind !== 'absent') return refuse(`cell ${ri + 1},${k + 1} has no cell of its own`);
      writes.push({ row: ri, col: k, text: want });
    }
  }
  const cells = setCells(g, writes, { whole: true });
  if (!cells.ok) return cells;
  reps.push(...cells.replacements);
  // \cline and \cmidrule ranges follow their columns
  for (const b of g.boundaries)
    for (const rule of b) {
      const r = rule.lead.range;
      if (!r) continue;
      const mapped: number[] = [];
      for (let c = r.from - 1; c <= r.to - 1; c++) mapped.push(dst(c));
      const a = Math.min(...mapped);
      const z = Math.max(...mapped);
      if (z - a + 1 !== mapped.length) return refuse(`the rule over columns ${r.from}-${r.to} would be split`);
      if (a === r.from - 1 && z === r.to - 1) continue;
      const m = /^(\s*)(\d+)(\s*-\s*)(\d+)(\s*)$/.exec(s.slice(r.span.from, r.span.to))!;
      reps.push({ from: r.span.from, to: r.span.to, insert: `${m[1]}${a + 1}${m[3]}${z + 1}${m[5]}` });
    }
  return finish(g, ok(s, reps), o);
}
