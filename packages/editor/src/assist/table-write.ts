/**
 * A pasted table as LaTeX (docs/09 §7, "Tables from a spreadsheet"): a grid of cells
 * (table-read.ts) becomes the rows of a `tabular`, with booktabs' rules, lined up by Tidy Table.
 *
 * - Every cell's text is escaped: `& % $ # _ { } ~ ^ \` (and `< > |`, which the old font
 *   encoding would print as other signs).
 * - A cell the source made all bold or all italic gets `\textbf` or `\emph` (not when every cell
 *   of the table is: that is the table's font, not emphasis).
 * - A merged cell is `\multicolumn{n}{c}{…}` across columns and `\multirow{n}{*}{…}` down rows
 *   (multirow's package); the places it covers in the rows below stay empty.
 * - A column of numbers is `r`, any other `l`.
 * - Header rows: `<th>` cells, or bold cells over rows that are not, or a first row of text over
 *   a column of numbers; `\midrule` after them, and `\cmidrule` under a cell spanning columns in
 *   a header row above another.
 */

import { guardFirst } from '@texforge/tables';
import { tidyTable } from './tidy-table.ts';
import { columnsOf, isCell, type TableCell, type TableGrid } from './table-read.ts';

const SPECIALS: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '&': '\\&',
  '%': '\\%',
  $: '\\$',
  '#': '\\#',
  _: '\\_',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
  '<': '\\textless{}',
  '>': '\\textgreater{}',
  '|': '\\textbar{}',
  '\u2212': '\\textminus{}',
};

/** Text as LaTeX reads it back: its special characters escaped. */
export function escapeLatex(text: string): string {
  let out = '';
  for (const ch of text) out += SPECIALS[ch] ?? ch;
  return out;
}

/**
 * A number as a spreadsheet shows one: a sign or parentheses (accounting's negatives), a currency
 * sign before or after, digits with thousands separators (`,` `.` `'` or a space), a decimal part,
 * an exponent, a percent sign.
 */
const NUMBER = /^\(?[-+\u2212]?\s*[$€£¥]?\s*(?:\d{1,3}(?:[,.'\u00a0\u202f\u2009 ]\d{3})+|\d+)?(?:[.,]\d+)?(?:[eE][-+]?\d+)?\s*%?\s*[$€£¥]?\)?$/;

export function isNumber(text: string): boolean {
  const t = text.trim();
  return /\d/.test(t) && NUMBER.test(t);
}

export interface TableLatexOptions {
  /** One indentation step (the project's: spaces or a tab). */
  unit: string;
  /** booktabs' rules (`\toprule` …); off: rows only. */
  rules: boolean;
  /** Display width of a tab, for lining up. Default 8. */
  tabWidth?: number;
  /** The wrap column: Tidy Table leaves rows far wider than it unaligned. Default 80. */
  column?: number;
}

export interface TableLatex {
  /** The column specification: `lrr`. */
  spec: string;
  /** The lines between `\begin{tabular}{…}` and `\end{tabular}`, without their indentation. */
  body: string[];
  /** Rows of the header (0: none found). */
  headerRows: number;
  /** Packages the lines need: `booktabs` for the rules, `multirow` for a cell merged down. */
  packages: string[];
  /** Rows and columns. */
  rows: number;
  columns: number;
}

/** The header rows of a grid (0 when it has none to tell). */
export function headerRowsOf(g: TableGrid): number {
  const rows = g.rows;
  if (rows.length < 2) return 0;
  const cellsOf = (r: number): TableCell[] => rows[r]!.filter(isCell).map((s) => s.cell).filter((c) => c.text !== '');
  const marked = (r: number, by: (c: TableCell) => boolean): boolean => cellsOf(r).length > 0 && cellsOf(r).every(by);
  let n = 0;
  const allBold = rows.every((_, r) => cellsOf(r).length === 0 || marked(r, (c) => c.bold));
  const header = (c: TableCell): boolean => c.header || (!allBold && c.bold);
  while (n < rows.length - 1 && marked(n, header)) n++;
  if (n === 0) {
    // a first row of text over a column of numbers
    const first = rows[0]!;
    if (first.some((s) => isCell(s) && isNumber(s.cell.text))) return 0;
    const width = columnsOf(g);
    let found = false;
    for (let c = 0; c < width && !found; c++) {
      const head = first[c];
      if (!isCell(head) || head.cell.text === '' || head.cell.colspan > 1) continue;
      const below = rows.slice(1).map((r) => r[c]).filter((s) => isCell(s) && s.cell.text !== '');
      found = below.length > 0 && below.every((s) => isCell(s) && isNumber(s.cell.text));
    }
    if (!found) return 0;
    n = 1;
  }
  // a header cell reaching down takes the rows it covers into the header
  for (let r = 0; r < n; r++) for (const s of rows[r]!) if (isCell(s)) n = Math.max(n, Math.min(rows.length - 1, r + s.cell.rowspan));
  return n < rows.length ? n : 0;
}

/** Each column's alignment: `r` when every cell of it below the header holds a number, else `l`. */
export function alignmentsOf(g: TableGrid, headerRows: number): string[] {
  const width = columnsOf(g);
  const out: string[] = [];
  for (let c = 0; c < width; c++) {
    const cells = g.rows.slice(headerRows).map((r) => r[c]).filter((s): s is { cell: TableCell } => isCell(s) && s.cell.colspan === 1 && s.cell.text !== '');
    out.push(cells.length > 0 && cells.every((s) => isNumber(s.cell.text)) ? 'r' : 'l');
  }
  return out;
}

/** The LaTeX of a grid: its column specification and its lines, lined up. */
export function tableLatex(g: TableGrid, o: TableLatexOptions): TableLatex {
  const width = columnsOf(g);
  const header = headerRowsOf(g);
  const spec = alignmentsOf(g, header).join('');
  const all = g.rows.flatMap((r) => r.filter(isCell).map((s) => s.cell)).filter((c) => c.text !== '');
  const allBold = all.length > 0 && all.every((c) => c.bold);
  const allItalic = all.length > 0 && all.every((c) => c.italic);
  let merged = false;
  const content = (c: TableCell): string => {
    let t = escapeLatex(c.text);
    if (t === '') return '';
    if (c.italic && !allItalic) t = `\\emph{${t}}`;
    if (c.bold && !allBold) t = `\\textbf{${t}}`;
    return t;
  };
  const lines: string[] = [];
  if (o.rules) lines.push('\\toprule');
  g.rows.forEach((row, r) => {
    const cells: string[] = [];
    for (let col = 0; col < width; ) {
      const s = row[col]!;
      if (isCell(s)) {
        const c = s.cell;
        let t = content(c);
        if (c.rowspan > 1) {
          merged = true;
          t = `\\multirow{${c.rowspan}}{*}{${t}}`;
        }
        if (c.colspan > 1) t = `\\multicolumn{${c.colspan}}{c}{${t}}`;
        cells.push(t);
        col += c.colspan;
        continue;
      }
      // covered by a cell above (a row span): an empty place as wide as that cell
      const by = g.rows[s.covered.row]![s.covered.col]!;
      const span = isCell(by) ? by.cell.colspan : 1;
      if (s.covered.row === r) {
        // covered from the left (a column span already written): nothing
        col++;
        continue;
      }
      cells.push(span > 1 ? `\\multicolumn{${span}}{c}{}` : '');
      col += span;
    }
    // a first cell that `\\\\` or a rule before it would take as its argument (`[`, `*`) is guarded with `{}`
    if (cells.length) cells[0] = guardFirst(cells[0]!);
    // an empty first cell: the line starts at its `&` (Tidy Table takes a row's indentation from its first line)
    lines.push(`${cells.join(' & ')} \\\\`.trimStart());
    if (o.rules && header > 0 && r < header - 1) {
      // under a cell spanning columns in a header row above another: \cmidrule
      const rules: string[] = [];
      let col = 0;
      for (const s of row) {
        if (isCell(s) && s.cell.colspan > 1 && s.cell.text !== '') rules.push(`\\cmidrule(lr){${col + 1}-${col + s.cell.colspan}}`);
        col++;
      }
      if (rules.length > 0) lines.push(rules.join(' '));
    }
    if (o.rules && r === header - 1) lines.push('\\midrule');
  });
  if (o.rules) lines.push('\\bottomrule');
  return {
    spec,
    body: lineUp(lines, spec, o),
    headerRows: header,
    packages: [...(o.rules ? ['booktabs'] : []), ...(merged ? ['multirow'] : [])],
    rows: g.rows.length,
    columns: width,
  };
}

/**
 * The grid's cells as LaTeX, slot by slot, for pasting into a table's cells (docs/25 §3.9): text
 * escaped, numbers as written, bold and italic kept where not every cell has them; a merged
 * cell's text in its first slot, the slots it covers empty.
 */
export function blockOf(g: TableGrid): string[][] {
  const width = columnsOf(g);
  const all = g.rows.flatMap((r) => r.filter(isCell).map((s) => s.cell)).filter((c) => c.text !== '');
  const allBold = all.length > 0 && all.every((c) => c.bold);
  const allItalic = all.length > 0 && all.every((c) => c.italic);
  return g.rows.map((row) =>
    Array.from({ length: width }, (_, col) => {
      const s = row[col];
      if (!isCell(s)) return '';
      let t = escapeLatex(s.cell.text);
      if (t === '') return '';
      if (s.cell.italic && !allItalic) t = `\\emph{${t}}`;
      if (s.cell.bold && !allBold) t = `\\textbf{${t}}`;
      return t;
    }),
  );
}

/** The lines lined up by Tidy Table (spaces only), as they would be inside a tabular; as they are if it declines. */
function lineUp(lines: string[], spec: string, o: TableLatexOptions): string[] {
  const head = `\\begin{tabular}{${spec}}\n`;
  const text = `${head}${lines.map((l) => `${o.unit}${l}`).join('\n')}\n\\end{tabular}`;
  // soft: Tidy Table's check that hard wrap leaves the rows alone is not needed for text not yet in a file
  const r = tidyTable(text, head.length, { tabWidth: o.tabWidth ?? 8, wrap: { column: o.column ?? 80, mode: 'soft' } });
  if (!r.ok) return lines;
  let out = '';
  let at = 0;
  for (const c of [...r.changes].sort((a, b) => a.from - b.from)) {
    out += text.slice(at, c.from) + c.insert;
    at = c.to;
  }
  out += text.slice(at);
  return out
    .slice(head.length, out.length - '\n\\end{tabular}'.length)
    .split('\n')
    .map((l) => (l.startsWith(o.unit) ? l.slice(o.unit.length) : l.trimStart()));
}
