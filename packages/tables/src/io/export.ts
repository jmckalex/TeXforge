/**
 * A table of the paper written out as CSV, TSV or Markdown (docs/25 §4 "Export a table as CSV or
 * Markdown", stage 9): the parsed table's grid (grid.ts) read into a DataGrid, each cell's TeX
 * made plain text (detex.ts; in Markdown, bold, italic and code carried), spans placed as merged
 * cells, the header found from the rules (the rows above the first `\midrule` or full rule that is
 * not at the top), each column's alignment from its spec letter.
 *
 * longtable: the first head's rows (or the head's, when there is no first head) are the header,
 * then the body; the foot, last foot, `\kill` rows and the caption row are left out, and the
 * notices say so. A row the grid shows rather than edits is written as its cells stand, with a
 * notice. CSV cannot hold spans and Markdown neither: a merged cell's text stands in its first slot.
 */
import type { Grid } from '../grid.ts';
import { LINE_RULES } from '../grid.ts';
import type { Align, DataGrid, DataSpan } from './data.ts';
import type { WriteDelimitedOptions } from './csv.ts';
import { writeDelimited } from './csv.ts';
import type { DetexOptions } from './detex.ts';
import { detex } from './detex.ts';
import type { WriteMarkdownOptions } from './markdown.ts';
import { writeMarkdown } from './markdown.ts';
import { columnKinds } from './values.ts';

/** A spec column's alignment: its letter, a paragraph column's `\raggedleft`/`\centering`, `w{r}{…}`'s first argument. */
function alignOfColumn(g: Grid, c: number): Align | null {
  const col = g.table.columns[c];
  if (!col) return null;
  const s = g.table.text;
  const e = col.entry;
  const letter = e.letter;
  const pre = e.pre.map((a) => s.slice(a.inner.from, a.inner.to)).join(' ');
  if (/\\raggedleft\b/.test(pre)) return 'r';
  if (/\\centering\b/.test(pre)) return 'c';
  if (/\\raggedright\b/.test(pre)) return 'l';
  if (letter === 'l' || letter === 'L') return 'l';
  if (letter === 'c' || letter === 'C') return 'c';
  if (letter === 'r' || letter === 'R' || letter === 'S' || letter === 'D' || letter === 'd') return 'r';
  if ((letter === 'w' || letter === 'W') && e.args[0]) {
    const a = s.slice(e.args[0].inner.from, e.args[0].inner.to).trim();
    return a === 'l' || a === 'c' || a === 'r' ? a : null;
  }
  if (e.known) return 'l';
  return null;
}

export type ExportOptions = DetexOptions;

/** The table's grid as a DataGrid, its cells' TeX made text. */
export function gridToData(g: Grid, o: ExportOptions = {}): { grid: DataGrid; notices: string[] } {
  const notices: string[] = [];
  const s = g.table.text;
  const hasFirstHead = g.rows.some((r) => r.section === 'firsthead');
  const keep: number[] = [];
  const left: string[] = [];
  g.rows.forEach((r, i) => {
    if (r.cells.some((c) => c.whole === 'caption')) return void left.push('the caption row');
    if (r.section === 'kill') return void left.push('a \\kill row');
    if (r.section === 'foot' || r.section === 'lastfoot') return void left.push('the foot');
    if (r.section === 'head' && hasFirstHead) return void left.push('the repeated head');
    keep.push(i);
  });
  if (left.length > 0) notices.push(`left out: ${[...new Set(left)].join(', ')}`);
  const shown = keep.filter((i) => g.rows[i]!.shown);
  if (shown.length > 0) notices.push(`${shown.length} row${shown.length === 1 ? ' is' : 's are'} written as the cells stand: ${g.rows[shown[0]!]!.shown}`);
  // header rows: the kept rows of a head section, else the rows above the first inner full rule
  let header = keep.filter((i) => g.rows[i]!.section === 'firsthead' || (!hasFirstHead && g.rows[i]!.section === 'head')).length;
  if (header === 0) {
    for (let b = 1; b < g.rows.length; b++) {
      if (g.boundaries[b]!.some((r) => LINE_RULES.has(r.name) && !r.cols && r.name !== 'toprule')) {
        // a rule under the first few rows marks a header; one lower down is a group's
        if (b <= Math.max(1, Math.floor(g.rows.length / 2))) header = keep.filter((i) => i < b).length;
        break;
      }
    }
  }
  const index = new Map(keep.map((src, k) => [src, k]));
  const columns = g.columns;
  const rows: string[][] = keep.map(() => Array.from({ length: columns }, () => ''));
  const spans: DataSpan[] = [];
  keep.forEach((src, k) => {
    const gr = g.rows[src]!;
    for (const cell of gr.cells) {
      if (cell.col >= columns) continue;
      rows[k]![cell.col] = detex(s.slice(cell.text.from, cell.text.to), o);
      const cols = Math.min(cell.colSpan, columns - cell.col);
      let down = 1;
      if (cell.rowSpan > 1) {
        // the rows it covers that are kept
        for (let r = src + 1; r < src + cell.rowSpan && r < g.rows.length; r++) if (index.has(r)) down++;
      }
      if (cols > 1 || down > 1) spans.push({ row: k, col: cell.col, rows: down, cols });
    }
  });
  // a multirow covering a slot: the covered cell's own text (usually none) gives way to the span
  for (const sp of spans)
    for (let r = sp.row; r < sp.row + sp.rows; r++) for (let c = sp.col; c < sp.col + sp.cols; c++) if (r !== sp.row || c !== sp.col) rows[r]![c] = '';
  const align = Array.from({ length: columns }, (_, c) => alignOfColumn(g, c));
  return { grid: { rows, columns, spans, header, align, kinds: columnKinds(rows, columns, header) }, notices };
}

/** A table as CSV (or TSV, with `separator: '\t'`), its cells plain text. */
export function tableToDelimited(g: Grid, o: ExportOptions & WriteDelimitedOptions = {}): { text: string; notices: string[] } {
  const { grid, notices } = gridToData(g, { ...o, markup: 'plain' });
  if (grid.spans.length > 0) notices.push('merged cells are written as their text in the first slot');
  return { text: writeDelimited(grid.rows, o), notices };
}

/** A table as a Markdown pipe table: bold, italic and code carried, math kept as written unless asked. */
export function tableToMarkdown(g: Grid, o: ExportOptions & Omit<WriteMarkdownOptions, 'escape'> = {}): { text: string; notices: string[] } {
  const { grid, notices } = gridToData(g, { ...o, markup: 'markdown' });
  if (grid.spans.length > 0) notices.push('merged cells are written as their text in the first slot');
  if (grid.header > 1) notices.push(`Markdown has one header row: the other ${grid.header - 1} are written as rows`);
  return { text: writeMarkdown(grid, { ...o, escape: false }), notices };
}
