/**
 * A grid written as a new LaTeX table (docs/25 §4 "Import and export", §6): the text of a
 * `tabular` (or `longtable`), optionally in a `table` float with its caption above, in a chosen
 * style:
 *
 * - `booktabs` (the default): `\toprule`, the header, `\midrule`, the rows, `\bottomrule`;
 *   `\cmidrule(lr)` under a header cell that spans columns above another header row;
 * - `plain`: no rules;
 * - `striped`: booktabs with `\rowcolors` (xcolor with `table`);
 * - `ruled`: `|l|l|` and `\hline` at the top, under the header and at the foot (csvsimple's
 *   `\csvautotabular` look).
 *
 * Columns: the alignment the source states, else `r` for a column of numbers, else `l`. With
 * `numeric: 'S'`, a column whose every cell below the header siunitx reads as a number becomes
 * `S[table-format=…]` from its widest integer and decimal parts, its other cells braced.
 *
 * Cells: plain text is escaped (`& % $ # _ { } ~ ^ \` and `< > |`), with `$…$` kept as math when
 * asked; text that is TeX already (a csvsimple file's) is written as it is. Spans are
 * `\multicolumn` across columns and `\multirow` down rows (with `\multicolumn{n}{c}{}` in the rows
 * a merged block covers), repeating the outer rules in the ruled style. A row's first cell starting
 * with `[` or `*` is guarded with `{}` (§1.1). The `&` are lined up when the rows are not too wide.
 */
import { displayWidth } from '../scan.ts';
import { guardText } from '../edit.ts';
import type { Align, DataGrid } from './data.ts';
import { coveredSlots, spanAt } from './data.ts';
import { isPlainNumber } from './values.ts';

export type TableStyle = 'booktabs' | 'plain' | 'striped' | 'ruled';

export interface LatexTableOptions {
  /** Default booktabs. */
  style?: TableStyle;
  /** Columns of numbers: siunitx's `S` where every cell reads as one, else `r` (the default), or as the source states. */
  numeric?: 'S' | 'r';
  /** Default tabular. */
  env?: 'tabular' | 'longtable';
  /** A `table` float (a caption row, for longtable) with `\centering`; caption and label are TeX as given. */
  float?: { caption?: string; label?: string; placement?: string } | null;
  /** One step of indentation. Default two spaces. */
  indent?: string;
  /** Cell text is plain text to escape (default), or TeX already (written as it is). */
  cells?: 'text' | 'tex';
  /** With plain text: `$…$` kept as math (default: escaped like the rest). */
  math?: 'escape' | 'keep';
  /** Header cells in bold (`\textbf`). Default false. */
  boldHeader?: boolean;
  /** Line up the `&` when every row fits this many characters (default 160; 0: never). */
  alignWidth?: number;
}

export interface LatexPackage {
  name: string;
  options?: string;
}

export interface LatexTable {
  /** The whole text: float (if asked), table environment, rows. No final line break. */
  text: string;
  spec: string;
  packages: LatexPackage[];
}

const SPECIALS: Readonly<Record<string, string>> = {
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
};

/**
 * Plain text as LaTeX reads it back: its special characters escaped, line breaks made spaces, and
 * the fonts' ligatures broken (`--`, ``` `` ```, `''`, `,,`, `!``, `?``), so that `a--b` prints as
 * written and not as an en dash.
 */
export function escapeLatex(text: string): string {
  let out = '';
  for (const ch of text.replace(/\r\n|\r|\n/g, ' ')) out += SPECIALS[ch] ?? ch;
  return out.replace(/([-`',])(?=\1)/g, '$1{}').replace(/([!?])(?=`)/g, '$1{}');
}

/** Plain text escaped, but `$…$` spans (an unescaped `$` to the next) kept as math. An unpaired `$` is escaped. */
export function escapeLatexKeepingMath(text: string): string {
  const t = text.replace(/\r\n|\r|\n/g, ' ');
  let out = '';
  let i = 0;
  while (i < t.length) {
    const a = t.indexOf('$', i);
    if (a < 0) break;
    const b = t.indexOf('$', a + 1);
    if (b < 0) break;
    out += escapeLatex(t.slice(i, a)) + t.slice(a, b + 1);
    i = b + 1;
  }
  return out + escapeLatex(t.slice(i));
}

/** siunitx's `table-format` for numbers: sign, integer digits, decimals, uncertainty, exponent (`-3.2`, `1.2(1)e-2`). */
export function tableFormat(numbers: readonly string[]): string {
  let sign = false;
  let int = 1;
  let dec = 0;
  let unc = 0;
  let exp = 0;
  let expSign = false;
  for (const raw of numbers) {
    const m = /^([-+]?)(\d*)(?:\.(\d*))?(?:\((\d+)\))?(?:[eE]([-+]?)(\d+))?$/.exec(raw.trim());
    if (!m) continue;
    if (m[1]) sign = true;
    int = Math.max(int, m[2]!.length);
    dec = Math.max(dec, m[3]?.length ?? 0);
    unc = Math.max(unc, m[4]?.length ?? 0);
    if (m[6]) {
      exp = Math.max(exp, m[6].length);
      if (m[5]) expSign = true;
    }
  }
  return `${sign ? '-' : ''}${int}${dec > 0 ? `.${dec}` : ''}${unc > 0 ? `(${unc})` : ''}${exp > 0 ? `e${expSign ? '-' : ''}${exp}` : ''}`;
}

/** A grid as the text of a new table. */
export function latexTable(g: DataGrid, o: LatexTableOptions = {}): LatexTable {
  const style = o.style ?? 'booktabs';
  const env = o.env ?? 'tabular';
  const unit = o.indent ?? '  ';
  const tex = o.cells === 'tex';
  const cols = Math.max(1, g.columns);
  const header = Math.min(g.header, Math.max(0, g.rows.length - 1));
  const rules = style === 'booktabs' || style === 'striped';
  const ruled = style === 'ruled';
  const packages: LatexPackage[] = [];
  const need = (name: string, options?: string): void => {
    if (!packages.some((p) => p.name === name)) packages.push(options ? { name, options } : { name });
  };
  if (rules) need('booktabs');
  if (style === 'striped') need('xcolor', 'table');
  if (env === 'longtable') need('longtable');

  // columns
  const sColumn: boolean[] = [];
  const letters: string[] = Array.from({ length: cols }, (_, c) => {
    const body = g.rows.slice(header).map((r) => (r[c] ?? '').trim());
    const spanned = g.spans.some((s) => s.cols > 1 && s.col <= c && c < s.col + s.cols && s.row >= header);
    const filled = body.filter((t) => t !== '');
    if (o.numeric === 'S' && g.kinds[c] === 'number' && !spanned && filled.length > 0 && filled.every(isPlainNumber)) {
      sColumn[c] = true;
      need('siunitx');
      return `S[table-format=${tableFormat(filled)}]`;
    }
    const a: Align | null = g.align[c] ?? null;
    return a ?? (g.kinds[c] === 'number' ? 'r' : 'l');
  });
  const spec = ruled ? `|${letters.map((l) => `${l}|`).join('')}` : letters.join('');

  const allCells: string[] = [];
  g.rows.forEach((r, ri) => r.forEach((t, ci) => {
    if (t.trim() !== '') allCells.push(g.emphasis?.[ri]?.[ci] ?? '');
  }));
  const allBold = allCells.length > 0 && allCells.every((e) => e.includes('b'));
  const allItalic = allCells.length > 0 && allCells.every((e) => e.includes('i'));
  const content = (r: number, c: number): string => {
    const raw = (g.rows[r]?.[c] ?? '').trim();
    if (raw === '') return '';
    let t = tex ? raw.replace(/\r\n|\r|\n/g, ' ') : o.math === 'keep' ? escapeLatexKeepingMath(raw) : escapeLatex(raw);
    const e = g.emphasis?.[r]?.[c] ?? '';
    if (e.includes('i') && !allItalic) t = `\\emph{${t}}`;
    const bold = (e.includes('b') && !allBold) || (o.boldHeader === true && r < header && !e.includes('b'));
    if (bold) t = `\\textbf{${t}}`;
    // in an S column, text that is not a number (a header, a note) is braced
    if (sColumn[c] && !(r >= header && isPlainNumber(raw))) t = `{${t}}`;
    return t;
  };
  /** A \multicolumn's spec: the first column's alignment, with the outer rules in the ruled style. */
  const mcSpec = (c: number): string => {
    const a = g.align[c] ?? 'c';
    return ruled ? `${c === 0 ? '|' : ''}${a}|` : a;
  };

  const covered = coveredSlots(g);
  const rowCells: string[][] = [];
  const rowSpansOf: number[][] = [];
  for (let r = 0; r < g.rows.length; r++) {
    const cells: string[] = [];
    const widths: number[] = [];
    for (let c = 0; c < cols; ) {
      const s = spanAt(g, r, c);
      const by = covered[r]?.[c] ?? null;
      if (s && (s.cols > 1 || s.rows > 1)) {
        let t = content(r, c);
        if (s.rows > 1) {
          need('multirow');
          t = `\\multirow{${s.rows}}{*}{${t}}`;
        }
        if (s.cols > 1) t = `\\multicolumn{${s.cols}}{${mcSpec(c)}}{${t}}`;
        cells.push(t);
        widths.push(Math.min(s.cols, cols - c));
        c += Math.max(1, Math.min(s.cols, cols - c));
        continue;
      }
      if (by && by.row !== r) {
        // covered from above by a merged block: an empty place as wide as the block
        const w = Math.min(by.cols, cols - by.col);
        if (c === by.col) {
          cells.push(w > 1 ? `\\multicolumn{${w}}{${mcSpec(c)}}{}` : '');
          widths.push(w);
          c += w;
        } else c++;
        continue;
      }
      if (by) {
        c++;
        continue;
      }
      cells.push(content(r, c));
      widths.push(1);
      c++;
    }
    // after a row end `[` and `*`, after booktabs' rules `[`, and in a longtable also `(` (their trim)
    if (cells.length > 0) cells[0] = guardText(cells[0]!, rules && env === 'longtable' ? '[*(' : '[*');
    rowCells.push(cells);
    rowSpansOf.push(widths);
  }

  // lining up: each column's width from its single-column cells; a span takes the widths it covers
  const colWidth = Array.from({ length: cols }, () => 0);
  rowCells.forEach((cells, r) => {
    let c = 0;
    cells.forEach((t, k) => {
      const w = rowSpansOf[r]![k]!;
      if (w === 1) colWidth[c] = Math.max(colWidth[c]!, displayWidth(t));
      c += w;
    });
  });
  const total = colWidth.reduce((a, b) => a + b, 0) + 3 * (cols - 1) + unit.length * 2 + 3;
  const pad = (o.alignWidth ?? 160) > 0 && total <= (o.alignWidth ?? 160);
  const rowLine = (r: number): string => {
    const cells = rowCells[r]!;
    let c = 0;
    const parts = cells.map((t, k) => {
      const w = rowSpansOf[r]![k]!;
      const width = colWidth.slice(c, c + w).reduce((a, b) => a + b, 0) + 3 * (w - 1);
      c += w;
      return pad ? t + ' '.repeat(Math.max(0, width - displayWidth(t))) : t;
    });
    const line = `${parts.join(' & ')} \\\\`;
    return pad ? line : line.replace(/ +\\\\$/, ' \\\\');
  };

  const body: string[] = [];
  const top = rules ? '\\toprule' : ruled ? '\\hline' : null;
  const mid = rules ? '\\midrule' : ruled ? '\\hline' : null;
  const bottom = rules ? '\\bottomrule' : ruled ? '\\hline' : null;
  const float = o.float ?? null;
  if (env === 'longtable' && float && (float.caption || float.label)) body.push(`\\caption{${float.caption ?? ''}}${float.label ? `\\label{${float.label}}` : ''} \\\\`);
  if (top) body.push(top);
  for (let r = 0; r < g.rows.length; r++) {
    body.push(rowLine(r));
    if (r < header - 1 && rules) {
      // a header cell spanning columns above another header row: \cmidrule under it
      const cm = g.spans.filter((s) => s.row === r && s.cols > 1 && (g.rows[r]?.[s.col] ?? '').trim() !== '').map((s) => `\\cmidrule(lr){${s.col + 1}-${Math.min(cols, s.col + s.cols)}}`);
      if (cm.length > 0) body.push(cm.join(' '));
    }
    if (r === header - 1) {
      if (mid) body.push(mid);
      // longtable: the header repeated on every page, the foot rule at every page's end
      if (env === 'longtable') body.push('\\endhead', ...(bottom ? [bottom, '\\endfoot'] : []));
    }
  }
  if (env === 'longtable') {
    if (header === 0 && top) body.splice(body.indexOf(top) + 1, 0, '\\endhead', ...(bottom ? [bottom, '\\endfoot'] : []));
  } else if (bottom) body.push(bottom);

  const inner = float && env === 'tabular' ? unit : '';
  const lines: string[] = [];
  if (float && env === 'tabular') {
    lines.push(`\\begin{table}${float.placement ? `[${float.placement}]` : ''}`);
    lines.push(`${unit}\\centering`);
    if (float.caption !== undefined) lines.push(`${unit}\\caption{${float.caption}}`);
    if (float.label) lines.push(`${unit}\\label{${float.label}}`);
  }
  if (style === 'striped') lines.push(`${inner}\\rowcolors{${header + 2}}{gray!10}{}`);
  lines.push(`${inner}\\begin{${env}}{${spec}}`);
  for (const l of body) lines.push(`${inner}${unit}${l}`);
  lines.push(`${inner}\\end{${env}}`);
  if (float && env === 'tabular') lines.push('\\end{table}');
  return { text: lines.join('\n'), spec, packages };
}
