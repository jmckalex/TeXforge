/**
 * Transpose (docs/25 §3.12): rows become columns. The one edit that is not minimal, since every
 * cell changes place: the body is written anew, in the table's manner (indentation, separator,
 * row end), lined up when the table was (the caller runs the aligner), and the spec is rebuilt.
 *
 * - The first new column takes the old first column's alignment; the others the old data columns'
 *   most common one (`l`, `c` or `r`; a paragraph column counts as `l`).
 * - booktabs: `\toprule`, `\bottomrule`, and a `\midrule` under the new first row when the old
 *   table had one under its first row. `\hline` tables: full rules become `|` in the spec and the
 *   spec's `|` become `\hline`s, boundary for boundary. No rules: none.
 * - Refused: spans (a `\multicolumn` or `\multirow` would have to change kind, and where the rule
 *   that goes with it goes is ambiguous), partial rules (`\cline`, `\cmidrule`), longtable's
 *   sections, a short row, a row with its cells over several lines holding comments, a table with
 *   colours or other commands between rows.
 *
 * Transposing twice gives the cells back.
 */
import type { Grid } from './grid.ts';
import { LINE_RULES } from './grid.ts';
import { mannerOf } from './manner.ts';
import type { EditResult } from './edit.ts';
import { guardText, ok, refuse, rowText, structureRefusal } from './edit.ts';
import { LONG_RULE_ENVS } from './parse.ts';
import { boundaryTexts } from './merge.ts';
import { finish } from './finish.ts';
import { breaksLinesIn } from './cells.ts';
import type { FinishOptions } from './finish.ts';

const letter = (g: Grid, col: number): string => {
  const e = g.table.columns[col]?.entry;
  if (!e) return 'l';
  if (e.letter === 'l' || e.letter === 'c' || e.letter === 'r') return e.letter;
  return e.letter === 'p' || e.letter === 'm' || e.letter === 'b' || e.letter === 'X' ? 'l' : 'c';
};

/** Transpose the table. */
export function transpose(g: Grid, o: FinishOptions = {}): EditResult {
  const why = structureRefusal(g);
  if (why) return refuse(why);
  const t = g.table;
  const s = t.text;
  const n = g.rows.length;
  const w = g.columns;
  if (n === 0 || w === 0) return refuse('the table is empty');
  for (const gr of g.rows) {
    if (gr.section !== 'body') return refuse("longtable's heads and feet cannot be transposed");
    for (const c of gr.cells) if (c.colSpan > 1 || c.cell.multirow || c.whole) return refuse('a \\multicolumn or \\multirow would change kind: transposing it is ambiguous');
    if (gr.cells.reduce((k, c) => k + c.colSpan, 0) < w) return refuse('a short row');
  }
  const rules = g.boundaries.flat();
  if (rules.some((r) => r.cols !== undefined)) return refuse('a \\cline or \\cmidrule has no place in the transposed table');
  const kept = new Set([...LINE_RULES, 'addlinespace']);
  const other = rules.find((r) => !kept.has(r.name));
  if (other) return refuse(`\\${other.name} between rows has no place in the transposed table`);
  const m = mannerOf(g);
  const cells = g.rows.map((gr) => gr.cells.map((c) => s.slice(c.text.from, c.text.to)));
  if (cells.some((row) => row.some(breaksLinesIn))) return refuse('a cell breaks its lines with \\\\: in another column, the break would end the row');
  // the new table: n columns, w rows
  const next: string[][] = Array.from({ length: w }, (_, r) => Array.from({ length: n }, (_, c) => cells[c]![r]!));
  // the spec
  const counts = new Map<string, number>();
  for (let c = 1; c < w; c++) counts.set(letter(g, c), (counts.get(letter(g, c)) ?? 0) + 1);
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? letter(g, 0);
  const letters = Array.from({ length: n }, (_, c) => (c === 0 ? letter(g, 0) : common));
  const full = (b: number): boolean => g.boundaries[b]!.some((r) => r.cols === undefined && (r.name === 'hline' || r.name === 'firsthline' || r.name === 'lasthline'));
  const hline = m.rules === 'hline';
  let spec: string;
  if (hline) {
    spec = '';
    for (let b = 0; b <= n; b++) {
      if (full(b)) spec += '|';
      if (b < n) spec += letters[b];
    }
  } else spec = letters.join('');
  const bounds = boundaryTexts(g);
  // the body
  const indent = m.indent;
  const lines: string[] = [];
  const booktabs = m.rules === 'booktabs';
  const midUnderFirst = g.boundaries[1]?.some((r) => r.name === 'midrule') ?? false;
  const ruleAt = (b: number): string | null => {
    if (booktabs) return b === 0 ? '\\toprule' : b === w ? '\\bottomrule' : null;
    if (hline) return /[|]/.test(bounds[b] ?? '') ? '\\hline' : null;
    return null;
  };
  const rowEnd = m.rowEnd;
  for (let r = 0; r <= w; r++) {
    const rule = ruleAt(r);
    if (rule) lines.push(rule);
    if (booktabs && r === 1 && midUnderFirst) lines.push('\\midrule');
    if (r === w) break;
    // what the row follows here: a booktabs rule takes `[` (and `(` in a longtable), a row end `[` and `*`
    const ruleTakes = (rule ? /^\\(?:toprule|midrule|bottomrule)$/.test(rule) : false) || (booktabs && r === 1 && midUnderFirst) ? (LONG_RULE_ENVS.has(t.env) ? '[(' : '[') : '';
    const taken = ruleTakes || (rule === '\\hline' ? '' : r > 0 ? '[*' : '');
    const row = next[r]!.map((x, k) => (k === 0 ? guardText(x, taken) : x));
    // the last row goes without its end as the table's did, unless it is empty (then it would be no row)
    const last = r === w - 1 && !m.lastEnds && !(ruleAt(w) ?? '') && row.some((x) => x.trim() !== '');
    lines.push(rowText(g, row, { ...m, aligned: false, rowEnd }, last ? { end: false } : {}));
  }
  const body = `\n${lines.map((l) => indent + l).join('\n')}\n`;
  const specArg = t.args[t.specArg!]!;
  return finish(
    g,
    ok(s, [
      { from: specArg.inner.from, to: specArg.inner.to, insert: spec },
      { from: t.body.from, to: t.body.to, insert: body },
    ]),
    o,
  );
}
