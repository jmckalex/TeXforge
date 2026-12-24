/**
 * The author's manner (docs/25 §1.5): how the table is laid out in its source, read from the rows
 * already there, so that what an edit writes looks like what is there.
 *
 * - `perLine`: `one` when every row starts a line of its own and nothing but rules and a comment
 *   follows its end on that line; `several` when rows share lines; `spread` when a row's cells
 *   run over several lines.
 * - `indent`: the blanks before a row on its line (the commonest).
 * - `sep`: the text round `&` (`" & "`, `"&"`, `"\t&\t"`…), the commonest between two cells of text;
 *   `endSep`: the blanks before the row end (`" "` in `a & b \\`).
 * - `rowEnd`: `\\` or `\tabularnewline`, the commonest.
 * - `aligned`: the `&` of rows of one line each fall in the same display columns (two rows at least).
 * - `rules`: `booktabs`, `hline` or `none`; `grid`: every boundary between two rows of the body has
 *   the same full rule (an `\hline` after each row), so a new row gets one too; `ruleOnRowLine`:
 *   such rules follow the row end on its line (`a & b \\ \hline`) rather than a line of their own.
 * - `lastEnds`: the last row has a row end.
 */
import type { Grid } from './grid.ts';
import { LINE_RULES } from './grid.ts';
import type { Row } from './parse.ts';
import { displayWidth } from './scan.ts';

export interface Manner {
  perLine: 'one' | 'several' | 'spread';
  indent: string;
  sep: string;
  endSep: string;
  rowEnd: string;
  aligned: boolean;
  rules: 'booktabs' | 'hline' | 'none';
  grid: boolean;
  ruleOnRowLine: boolean;
  lastEnds: boolean;
}

const most = <T>(xs: readonly T[], fallback: T): T => {
  const n = new Map<T, number>();
  for (const x of xs) n.set(x, (n.get(x) ?? 0) + 1);
  let best = fallback;
  let k = 0;
  for (const [x, c] of n) if (c > k) [best, k] = [x, c];
  return best;
};

/** The start of the line holding offset i. */
export const lineStart = (s: string, i: number): number => s.lastIndexOf('\n', i - 1) + 1;
/** The end of the line holding offset i (the index of its `\n`, or the text's end). */
export const lineEnd = (s: string, i: number): number => {
  const n = s.indexOf('\n', i);
  return n < 0 ? s.length : n;
};

/** Where a data row's text starts: its first cell (after the lead). */
export const rowStart = (r: Row): number => r.cells[0]!.span.from;
/** Where it ends: after its row end, or after its last cell's text. */
export const rowStop = (r: Row): number => (r.end ? r.end.span.to : r.cells[r.cells.length - 1]!.content.to);

/** Whether only blanks lie in [from, to). */
export const blank = (s: string, from: number, to: number): boolean => /^[ \t\r]*$/.test(s.slice(from, to));

/** The full rules (by name) of a boundary. */
function fullRules(g: Grid, k: number): string {
  return g.boundaries[k]!.filter((r) => LINE_RULES.has(r.name) && r.cols === undefined).map((r) => r.name).join(' ');
}

export function mannerOf(g: Grid): Manner {
  const s = g.table.text;
  const rows = g.rows.map((r) => r.row);
  let perLine: Manner['perLine'] = 'one';
  const indents: string[] = [];
  const seps: string[] = [];
  const endSeps: string[] = [];
  const ends: string[] = [];
  for (const [i, r] of rows.entries()) {
    const a = rowStart(r);
    const ls = lineStart(s, a);
    const startsLine = blank(s, ls, a);
    if (startsLine && r.cells[0]!.content.from !== r.cells[0]!.content.to) indents.push(s.slice(ls, a));
    if (s.slice(a, rowStop(r)).includes('\n') && r.cells.length > 1) {
      // a row over several lines: its cells, not a long cell
      const lines = r.cells.slice(1).some((c) => s.slice(r.cells[0]!.span.from, c.content.from).includes('\n'));
      if (lines) perLine = 'spread';
    }
    if (!startsLine && perLine === 'one') perLine = 'several';
    const next = rows[i + 1];
    if (next && perLine === 'one' && !s.slice(rowStop(r), rowStart(next)).includes('\n')) perLine = 'several';
    for (const c of r.cells) {
      if (!c.amp) continue;
      const nextCell = r.cells[r.cells.indexOf(c) + 1]!;
      if (c.content.from === c.content.to || nextCell.content.from === nextCell.content.to) continue;
      const t = s.slice(c.content.to, nextCell.content.from);
      if (!t.includes('\n')) seps.push(t.replace(/^ {2,}/, ' ').replace(/ {2,}$/, ' '));
    }
    if (r.end) {
      ends.push(s.slice(r.end.span.from, r.end.span.from + (r.end.kind === '\\\\' ? 2 : r.end.kind.length + 1)));
      const last = r.cells[r.cells.length - 1]!;
      const t = s.slice(last.content.to, r.end.span.from);
      if (last.content.from !== last.content.to && !t.includes('\n')) endSeps.push(t.length > 1 && /^ +$/.test(t) ? ' ' : t);
    }
  }
  // lined up: rows of one line, no spans, at least two, with the same & columns
  const lined = rows.filter((r) => r.cells.length > 1 && !r.cells.some((c) => c.multicolumn) && !s.slice(rowStart(r), rowStop(r)).includes('\n'));
  let aligned = false;
  if (lined.length >= 2) {
    const cols = (r: Row): number[] => {
      const ls = lineStart(s, rowStart(r));
      return r.cells.filter((c) => c.amp).map((c) => displayWidth(s.slice(ls, c.amp!.from)));
    };
    const first = cols(lined[0]!);
    aligned = lined.every((r) => {
      const c = cols(r);
      return c.length > 0 && c.every((x, k) => first[k] === undefined || x === first[k]);
    }) && lined.some((r) => {
      // padding is there: some cell is followed by more than one blank before its &
      return r.cells.some((c) => c.amp && /[ \t]{2,}$/.test(s.slice(c.content.to, c.amp.from)));
    });
  }
  const names = g.boundaries.flat().map((r) => r.name);
  const rules: Manner['rules'] = names.some((n) => n === 'toprule' || n === 'midrule' || n === 'bottomrule' || n === 'cmidrule') ? 'booktabs' : names.some((n) => n === 'hline' || n === 'cline') ? 'hline' : 'none';
  // grid: every inner boundary of the body has the same full rule
  const inner = g.rows.length >= 2 ? Array.from({ length: g.rows.length - 1 }, (_, k) => fullRules(g, k + 1)) : [];
  const grid = inner.length >= 2 && inner[0] !== '' && inner.every((x) => x === inner[0]);
  // a rule on the row's line: the first rule after a row end, on the same line
  let onLine = 0;
  let own = 0;
  for (const [k, r] of rows.entries()) {
    const lead = g.boundaries[k + 1]?.[0]?.lead;
    if (!lead || !r.end) continue;
    if (s.slice(r.end.span.to, lead.span.from).includes('\n')) own++;
    else onLine++;
  }
  return {
    perLine,
    indent: most(indents, ''),
    sep: most(seps, ' & '),
    endSep: most(endSeps, ' '),
    rowEnd: most(ends, '\\\\'),
    aligned,
    rules,
    grid,
    ruleOnRowLine: onLine > own,
    lastEnds: rows.length > 0 && rows[rows.length - 1]!.end !== null,
  };
}
