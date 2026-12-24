/**
 * The numbers report (docs/25 §4, stage 6): for each table of a paper, what each column's numbers are
 * (its kind, the decimal marker, the manner, the `table-format` they need, the cells an `S` column
 * would brace and a D column would set wrongly), the computed rows and columns found, and what a
 * conversion to `S` and to D would write. The corpus's goldens (`corpus/tables/<paper>.numbers`).
 */
import type { ColumnNumbers } from './columns.ts';
import { analyzeColumns, formatText, headerRowsOf } from './columns.ts';
import { recognizeComputed } from './computed.ts';
import { convertColumn } from './convert.ts';
import { dIssues, suggestAlignment } from './dcolumn.ts';
import { tablesIn } from './find.ts';
import { gridOf, rowMakersIn } from './grid.ts';
import { parseTable } from './parse.ts';
import { columnTypesIn } from './spec.ts';

const yes = (b: boolean): string => (b ? 'yes' : 'no');

function kindText(a: ColumnNumbers): string {
  const k = a.kind;
  if (k.kind === 'text') return k.letter;
  if (k.kind === 'S') return `S${k.options.length ? `[${k.options.map((o) => (o.value === null ? o.key : `${o.key}=${o.value}`)).join(', ')}]` : ''}${k.viaType ? ` (as ${k.viaType})` : ''}`;
  return `D{${k.input}}{${k.output}}{${k.placesText}}${k.viaType ? ` (as ${k.viaType})` : ''}`;
}

function mannerText(a: ColumnNumbers): string {
  const m = a.manner;
  const bits: string[] = [];
  if (m.sign) bits.push(`sign ${m.sign}`);
  if (m.plus) bits.push('plus');
  if (m.group) bits.push(`group ${JSON.stringify(m.group)} from ${m.groupMin}`);
  if (a.decimal === ',') bits.push(`decimal comma (${m.marker})`);
  if (!m.leadingZero) bits.push('no leading zero');
  if (m.math) bits.push('in math');
  if (m.uncertainty) bits.push(`uncertainty ${m.uncertainty}${m.uncertainty === 'separate' ? ` ${m.pm}` : ''}`);
  if (m.exponent) bits.push(`exponent ${m.exponent.style}`);
  bits.push(`${m.decimals} decimal${m.decimals === 1 ? '' : 's'}${m.uniform ? '' : ' at most'}`);
  if (m.prefix) bits.push(`prefix ${m.prefix}`);
  if (m.suffix) bits.push(`${m.suffix.kind} ${m.suffix.macro ? `\\${m.suffix.macro}{${m.suffix.unit}}` : m.suffix.text}`);
  if (m.wrapper) bits.push(`in ${m.wrapper}`);
  if (a.parens === 'plain') bits.push('parentheses plain');
  return bits.join(', ');
}

/** The report of one paper's tables. */
export function numbersReport(paper: string): string {
  const types = columnTypesIn(paper);
  const rowMakers = rowMakersIn(paper);
  const lines: string[] = [];
  const sug = suggestAlignment(paper);
  lines.push(`alignment package for a conversion: ${sug.package} (${sug.why})`);
  tablesIn(paper).forEach((f, i) => {
    if (f.kind !== 'environment' || f.inDefinition || !f.closed) return;
    const text = paper.slice(f.from, f.to);
    const g = gridOf(parseTable(text, { types }), { rowMakers });
    const head = headerRowsOf(g);
    lines.push(`table ${i + 1}, ${f.env ?? 'table'}, line ${f.line}: ${head} header row${head === 1 ? '' : 's'}`);
    if (g.uncounted || g.table.begin === null) {
      lines.push('  (the spec cannot be counted: columns not analysed)');
      return;
    }
    for (const a of analyzeColumns(g, { types, headerRows: head })) {
      if (a.numbers === 0 && a.kind.kind === 'text') continue;
      lines.push(`  column ${a.col + 1} ${kindText(a)}: ${a.numbers} number${a.numbers === 1 ? '' : 's'}, numeric ${yes(a.numeric)}${a.format ? `, table-format ${formatText(a.format)}` : ''}`);
      if (a.numbers) lines.push(`    manner: ${mannerText(a)}`);
      if (a.braces.length) lines.push(`    S braces rows ${a.braces.map((r) => r + 1).join(', ')}`);
      const issues = a.numbers ? dIssues(a) : [];
      if (issues.length) lines.push(`    D would set wrongly: ${issues.map((x) => `row ${x.row + 1} (${x.why})`).join('; ')}`);
      for (const to of a.kind.kind === 'text' ? (a.numbers ? (['S', 'D'] as const) : []) : (['text', a.kind.kind === 'S' ? 'D' : 'S'] as const)) {
        const r = convertColumn(g, a.col, to, { types });
        lines.push(`    to ${to}: ${r.ok ? `${r.spec}${r.wrapped.length ? `, rows ${r.wrapped.map((x) => x + 1).join(', ')} ${to === 'text' ? 'unwrapped' : 'wrapped'}` : ''}, ${r.replacements.length} change${r.replacements.length === 1 ? '' : 's'}` : `refused: ${r.why}`}`);
      }
    }
    const c = recognizeComputed(g, { types });
    for (const r of c.rows) lines.push(`  computed row ${r.row + 1} "${r.label}": ${r.statistic} of ${r.cells.map((x) => `column ${x.col + 1} over rows ${x.over[0]! + 1}–${x.over[x.over.length - 1]! + 1}`).join(', ')}`);
    for (const k of c.columns) lines.push(`  computed column ${k.col + 1} "${k.label}": ${k.statistic} of columns ${k.over.map((x) => x + 1).join(', ')} in ${k.rows.length} rows`);
  });
  return `${lines.join('\n')}\n`;
}
