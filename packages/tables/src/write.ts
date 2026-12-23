/**
 * Writing tables (docs/25 §3.9, §6): cell text escaped for LaTeX, a block of cells pasted into a
 * table, and a new table in one of the gallery's styles.
 *
 * - `escapeCell`: `& % $ # _ { } ~ ^ \` escaped (and `< > |`, which the old font encoding prints
 *   as other signs, and the minus sign); numbers are left as written.
 * - `pasteGrid`: the block written over the cells from (row, col); rows are added at the table's
 *   end and columns at its right (`insertRow`, `insertColumn`, in the table's manner) when the
 *   block reaches past them, then every cell is written (`setCells`). Text that is not a number
 *   is braced in siunitx's `S` columns. Refused over a `\multicolumn` or `\multirow`.
 * - `newTable`: a new table as an Insert template (`${n}` fields, a tab for each indentation step)
 *   or as text, with the packages it needs:
 *   - `plain`: `l` columns, no rules;
 *   - `booktabs`: the three rules and a header row;
 *   - `striped`: booktabs with `\rowcolors` (xcolor's `table` option, that is colortbl);
 *   - `numeric`: a text column and siunitx `S` columns, the header's cells braced;
 *   - `long`: a longtable with its head repeated on each page and its foot, the caption inside.
 *   In a `table` float with `\centering`, `\caption` and `\label` (the caption above by default,
 *   as tables have it), or bare.
 */
import type { Grid } from './grid.ts';
import { gridOf } from './grid.ts';
import type { GridOptions } from './grid.ts';
import type { ParseOptions } from './parse.ts';
import { parseTable } from './parse.ts';
import type { EditResult } from './edit.ts';
import { applyReplacements, insertColumn, insertRow, ok, refuse, structureRefusal } from './edit.ts';
import { diffReplacement, setCells } from './cells.ts';
import { finish } from './finish.ts';
import { numberOf } from './sort.ts';
import type { FinishOptions } from './finish.ts';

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
export function escapeCell(text: string): string {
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

/** Whether a clipboard cell's text is a number (a spreadsheet's). */
export function isNumber(text: string): boolean {
  const t = text.trim();
  return /\d/.test(t) && NUMBER.test(t);
}

// ---------------------------------------------------------------- paste

/** Write `block` (rows of LaTeX cell texts) over the table's cells from (row, col), growing the table as needed. */
export function pasteGrid(g: Grid, row: number, col: number, block: readonly (readonly string[])[], o: ParseOptions & GridOptions & FinishOptions = {}): EditResult & { rowsAdded?: number; columnsAdded?: number } {
  const h = block.length;
  const w = Math.max(0, ...block.map((r) => r.length));
  if (h === 0 || w === 0) return refuse('nothing to paste');
  if (row < 0 || row >= g.rows.length || col < 0 || col >= g.columns) return refuse('no cell there');
  // spans in the way, in the rows there already
  for (let r = row; r < Math.min(g.rows.length, row + h); r++) {
    if (g.rows[r]!.shown) return refuse(`row ${r + 1} is shown, not editable: ${g.rows[r]!.shown}`);
    for (let c = col; c < Math.min(g.columns, col + w); c++) {
      const sl = g.slots[r]![c]!;
      if (sl.kind === 'spanned' || sl.kind === 'covered' || (sl.kind === 'cell' && (sl.cell.colSpan > 1 || sl.cell.rowSpan > 1 || sl.cell.whole))) {
        return refuse(`the cells pasted over hold a \\multicolumn or \\multirow (row ${r + 1}, column ${c + 1})`);
      }
    }
  }
  const rowsAdded = Math.max(0, row + h - g.rows.length);
  const columnsAdded = Math.max(0, col + w - g.columns);
  if (rowsAdded || columnsAdded) {
    const why = structureRefusal(g);
    if (why) return refuse(why);
  }
  // siunitx's S column reads its cells as numbers: other text there is braced
  const numeric = (c: number): boolean => {
    const e = g.table.columns[c]?.entry;
    return e?.letter === 'S' || e?.letter === 's';
  };
  block = block.map((cells) => cells.map((x, c) => (numeric(col + c) && x.trim() !== '' && numberOf(x) === null && !/^\{.*\}$/s.test(x.trim()) ? `{${x}}` : x)));
  const original = g.table.text;
  const rows0 = g.rows.length;
  const cols0 = g.columns;
  // the cells there already, written first (on the table as it is)
  const writes = [];
  for (let r = 0; r < h && row + r < rows0; r++) for (let c = 0; c < w && col + c < cols0; c++) writes.push({ row: row + r, col: col + c, text: block[r]![c] ?? '' });
  const cells = setCells(g, writes);
  if (!cells.ok) return cells;
  let text = applyReplacements(original, cells.replacements);
  let cur = rowsAdded || columnsAdded ? gridOf(parseTable(text, o), o) : g;
  const step = (r: EditResult): string | null => {
    if (!r.ok) return r.why;
    text = applyReplacements(text, r.replacements);
    cur = gridOf(parseTable(text, o), o);
    return null;
  };
  // new columns at the right, with their text in the rows there already
  for (let k = 0; k < columnsAdded; k++) {
    const at = cur.columns;
    const texts = cur.rows.map((_, r) => (r >= row && r < row + h ? (block[r - row]![at - col] ?? '') : ''));
    const why = step(insertColumn(cur, at, { side: 'right', cells: texts }));
    if (why) return refuse(why);
  }
  // new rows at the end, with their text
  for (let k = 0; k < rowsAdded; k++) {
    const r = rows0 + k - row;
    const texts = Array.from({ length: cur.columns }, (_, c) => (c >= col ? (block[r]![c - col] ?? '') : ''));
    const why = step(insertRow(cur, cur.rows.length, { cells: texts }));
    if (why) return refuse(why);
  }
  return { ...finish(g, ok(original, diffReplacement(original, text)), o), rowsAdded, columnsAdded };
}

// ---------------------------------------------------------------- new tables

export type NewTableStyle = 'plain' | 'booktabs' | 'striped' | 'numeric' | 'long';

export const TABLE_STYLES: readonly NewTableStyle[] = ['plain', 'booktabs', 'striped', 'numeric', 'long'];

export interface NewTableOptions {
  style: NewTableStyle;
  /** Rows, the header's included. */
  rows: number;
  columns: number;
  /** In a `table` float with `\centering`, `\caption` and `\label` (default true; a longtable has its caption inside). */
  float?: boolean;
  /** Where the caption goes (default above; a longtable's is always at its head). */
  caption?: 'above' | 'below';
  /** Write an Insert template: `${n}` fields, a tab for each indentation step (default true). */
  fields?: boolean;
  /** One indentation step, when not writing a template (default two spaces). */
  unit?: string;
  /** The cells' texts (LaTeX), instead of empty fields. */
  cells?: readonly (readonly string[])[];
}

export interface NewTable {
  text: string;
  /** Packages the table needs; `xcolor` stands for xcolor with its `table` option. */
  packages: string[];
  /** The field the selection goes into (the caption's), when there is one. */
  wrap?: number;
  /** The table environment's name. */
  env: string;
}

/** A new table in a gallery style. */
export function newTable(o: NewTableOptions): NewTable {
  const rows = Math.max(1, Math.min(200, Math.floor(o.rows)));
  const cols = Math.max(1, Math.min(50, Math.floor(o.columns)));
  const fields = o.fields !== false;
  const tab = fields ? '\t' : (o.unit ?? '  ');
  const long = o.style === 'long';
  const float = !long && o.float !== false;
  const above = long || o.caption !== 'below';
  const ruled = o.style !== 'plain';
  const header = ruled && rows > 1 ? 1 : 0;
  let n = 0;
  const field = (): string => (fields ? `\${${++n}}` : '');
  // the spec
  const spec = o.style === 'numeric' ? `l${'S[table-format=3.2]'.repeat(cols - 1)}` : 'l'.repeat(cols);
  const packages = [...(ruled ? ['booktabs'] : []), ...(o.style === 'striped' ? ['xcolor'] : []), ...(o.style === 'numeric' ? ['siunitx'] : []), ...(long ? ['longtable'] : [])];
  const cell = (r: number, c: number, text?: string): string => {
    const t = o.cells?.[r]?.[c] ?? text ?? field();
    // siunitx reads an S column's cell as a number: the header's text is braced
    return o.style === 'numeric' && c > 0 && r < header ? `{${t}}` : t;
  };
  const rowLine = (r: number, texts?: string[]): string => `${Array.from({ length: cols }, (_, c) => cell(r, c, texts?.[c])).join(' & ')} \\\\`;
  const captionLines = (): { caption: string; label: string; wrap?: number } => {
    const at = n + 1;
    const caption = `\\caption{${field()}}`;
    const label = `\\label{tab:${field()}}`;
    return fields ? { caption, label, wrap: at } : { caption, label };
  };
  const lines: string[] = [];
  let wrap: number | undefined;
  if (long) {
    const c = captionLines();
    wrap = c.wrap;
    lines.push(`\\begin{longtable}{${spec}}`);
    lines.push(`${tab}${c.caption}${c.label} \\\\`);
    const headTexts = header ? Array.from({ length: cols }, () => field()) : undefined;
    if (header) {
      // the head on the first page, and again on the others (the same fields: they are mirrors)
      for (const end of ['\\endfirsthead', '\\endhead']) {
        lines.push(`${tab}\\toprule`, `${tab}${rowLine(0, headTexts)}`, `${tab}\\midrule`, `${tab}${end}`);
      }
    } else lines.push(`${tab}\\toprule`, `${tab}\\endhead`);
    lines.push(`${tab}\\bottomrule`, `${tab}\\endfoot`);
    for (let r = header; r < rows; r++) lines.push(`${tab}${rowLine(r)}`);
    lines.push('\\end{longtable}');
    return { text: lines.join('\n'), packages, env: 'longtable', ...(wrap !== undefined ? { wrap } : {}) };
  }
  const inner: string[] = [];
  let cap: { caption: string; label: string; wrap?: number } | null = null;
  if (float && above) cap = captionLines();
  if (o.style === 'striped') inner.push('\\rowcolors{2}{gray!10}{}');
  inner.push(`\\begin{tabular}{${spec}}`);
  if (ruled) inner.push(`${tab}\\toprule`);
  for (let r = 0; r < rows; r++) {
    inner.push(`${tab}${rowLine(r)}`);
    if (ruled && header && r === header - 1) inner.push(`${tab}\\midrule`);
  }
  if (ruled) inner.push(`${tab}\\bottomrule`);
  inner.push('\\end{tabular}');
  if (!float) return { text: inner.join('\n'), packages, env: 'tabular' };
  if (!cap) cap = captionLines();
  wrap = cap.wrap;
  lines.push('\\begin{table}[htbp]', `${tab}\\centering`);
  if (above) lines.push(`${tab}${cap.caption}`, `${tab}${cap.label}`);
  lines.push(...inner.map((l) => tab + l));
  if (!above) lines.push(`${tab}${cap.caption}`, `${tab}${cap.label}`);
  lines.push('\\end{table}');
  return { text: lines.join('\n'), packages, env: 'tabular', ...(wrap !== undefined ? { wrap } : {}) };
}
