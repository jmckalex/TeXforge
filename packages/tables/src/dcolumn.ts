/**
 * dcolumn in tables (docs/25 §4, stage 6): `D{<in>}{<out>}{<places>}` columns (or a document's
 * `\newcolumntype{d}[1]{D{.}{.}{#1}}`), read in forms.ts `columnKindOf`.
 *
 * What dcolumn does (dcolumn.sty 1.06): each cell is set in math mode, and the input separator,
 * made active, closes the box of the integer part and opens that of the decimals, which is as wide
 * as `<places>` digits and the output separator. `<places>` is:
 * - `2`: two decimals' width on the right, the integer part as wide as it is (the cell then sits at
 *   the column's right, under a wider header);
 * - `-1` (any negative number): both sides as wide as the widest, so the separator is centred;
 * - `3.2`: three digits' width on the left and two on the right, both fixed: the numbers form a block
 *   centred in the column, as siunitx's `table-format` does. This is what a conversion writes, the
 *   widths counted from the data (a sign as one digit, as `S`'s `table-format` counts integers);
 *   a column with exponents gets `-1`, since `\times 10^{…}` has no width in digits.
 *
 * So, in a D column: a bare `-` (math's minus), no `$`, one number per cell (a second separator splits
 * again: `1.23 \pm 0.04` is written `1.23(4)`), text in `\mbox{…}`, and text cells (headers, missing
 * values) in `\multicolumn{1}{c}{…}`, as dcolumn's documentation advises.
 */
import type { ColumnNumbers, TableFormat } from './columns.ts';
import { afterText, beforeText, compactDigits } from './columns.ts';
import type { DPlaces } from './forms.ts';
import type { NumberReading } from './numbers.ts';
import { columnTypesIn } from './spec.ts';

/** What a document says about dcolumn: loaded or not, and its column types that stand for a D column (`d` → `D{.}{.}{#1}`). */
export interface DcolumnUse {
  loaded: boolean;
  /** Letters of one-argument column types whose body is `D{in}{out}{#1}`, with their separators. */
  types: Array<{ letter: string; input: string; output: string }>;
}

export function dcolumnIn(doc: string): DcolumnUse {
  const loaded = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{[^}]*\bdcolumn\b[^}]*\}/.test(doc);
  const types: DcolumnUse['types'] = [];
  for (const [letter, t] of columnTypesIn(doc)) {
    const m = /^\s*D\s*\{([^{}]*)\}\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*\{\s*#1\s*\}\s*$/.exec(t.body);
    if (m && t.args === 1) types.push({ letter, input: m[1]!.trim(), output: m[2]!.trim() });
  }
  return { loaded, types };
}

/** An estimate of a text's width in digits (for the widths dcolumn reserves): letters and symbols one each, `\%` two, spacing and markup none. */
export function digitWidth(text: string): number {
  let w = 0;
  const t = text.replace(/\\(?:mbox|text|textsuperscript|tnote|unit|si|mathrm|ensuremath)\b/g, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (c === '\\') {
      const m = /^\\([A-Za-z]+|.)/.exec(t.slice(i))!;
      const name = m[1]!;
      if (name === '%') w += 2;
      else if (name === '$' || name === '#' || name === '&') w += 1;
      else if (/^[A-Za-z]+$/.test(name) && !/^(,|;|:|!|quad|thinspace|bfseries|itshape|color)$/.test(name)) w += 1;
      i += m[0].length - 1;
    } else if (/[{}$^_\s~]/.test(c)) continue;
    else w += 1;
  }
  return w;
}

/** dcolumn's `<places>` for numbers in a given format (siunitx's `table-format`): `<left>.<right>` in digits, or `-1` with exponents. */
export function dPlacesFor(f: TableFormat, o: { bold?: boolean } = {}): string {
  if (f.exponent) return '-1';
  const before = digitWidth(f.before.replace(/^\{(.*)\}$/, '$1'));
  const left = before + (f.comparator ? 2 : 0) + (f.sign ? 1 : 0) + f.integer + (o.bold ? 1 : 0);
  const after = digitWidth(f.after.replace(/^\{(.*)\}$/, '$1'));
  const right = f.decimals + (f.uncertainty ? f.uncertainty + 2 : 0) + after + (o.bold ? 1 : 0);
  return `${left}.${right}`;
}

/**
 * dcolumn's `<places>` for the numbers themselves: the widest left part (currency, comparator, sign,
 * integer digits, a group separator as half a digit) and the widest right part (decimals,
 * uncertainty, marks, unit) over the cells, so that no cell overflows its box and none is wider than
 * it needs; `-1` with exponents.
 */
export function dPlacesOfNumbers(nums: readonly NumberReading[]): string {
  if (nums.some((n) => n.exponent)) return '-1';
  let left = 0;
  let right = 0;
  for (const n of nums) {
    const bold = boldNumber(n) ? 1 : 0;
    const int = n.integer.replace(/^0+(?=\d)/, '') || (n.decimals !== null ? '' : '0');
    const groups = n.group ? Math.floor((int.length - 1) / 3) : 0;
    const l = digitWidth(beforeText(n)) + (n.comparator ? 2 : 0) + (n.sign ? 1 : 0) + Math.max(int.length, n.integer === '' ? 0 : 1) + Math.ceil(groups / 2) + bold;
    const unc = n.uncertainty ? (n.uncertainty.style === 'compact' ? n.text.slice(n.uncertainty.valuePart.from, n.uncertainty.valuePart.to).length : compactDigitsOf(n)) + 2 : 0;
    const r = (n.decimals ?? '').length + unc + digitWidth(afterText(n).replace(/^\)/, '')) + (n.enclosed ? 1 : 0) + bold;
    left = Math.max(left, l);
    right = Math.max(right, r);
  }
  return `${left}.${right}`;
}

/** The digits a separate uncertainty takes when written compact. */
function compactDigitsOf(n: NumberReading): number {
  const u = n.uncertainty!;
  const dec = Math.max((n.decimals ?? '').length, u.value.scale);
  return compactDigits(u.value, dec).length;
}

/** The table-format a D column's places stand for, with the numbers' own parts (`{3.2}` → `3.2`, less a sign's digit). */
export function formatForPlaces(places: DPlaces, f: TableFormat): TableFormat {
  if (places.kind === 'centre') return f;
  const after = digitWidth(f.after.replace(/^\{(.*)\}$/, '$1'));
  const unc = f.uncertainty ? f.uncertainty + 2 : 0;
  if (places.kind === 'right') return { ...f, decimals: Math.max(f.decimals, places.decimals - unc - after) };
  const before = digitWidth(f.before.replace(/^\{(.*)\}$/, '$1'));
  return {
    ...f,
    integer: Math.max(f.integer, places.left - before - (f.sign ? 1 : 0) - (f.comparator ? 2 : 0)),
    decimals: Math.max(f.decimals, places.right - unc - after),
  };
}

/** Whether a number is set bold (`\textbf{…}`, `\bfseries`, `\mathbf`). */
export function boldNumber(n: NumberReading): boolean {
  return n.wrappers.some((w) => w.name === '\\textbf' || w.name === '\\mathbf') || (n.decor !== null && /\\(bfseries|bf)\b/.test(n.text.slice(n.decor.from, n.decor.to)));
}

/** A cell of a D column that dcolumn would set wrongly, and why. */
export interface DIssue {
  row: number;
  why: string;
}

/**
 * The cells of a column that a D column would set wrongly, as written: text outside a
 * `\multicolumn` (set as math, in italic, its spaces lost), `$` (the cell is math already), a
 * second separator (it splits the cell again), bold text (`\textbf` keeps the separator from
 * splitting the number).
 */
export function dIssues(a: ColumnNumbers, sep = a.kind.kind === 'D' ? a.kind.input : a.decimal): DIssue[] {
  const out: DIssue[] = [];
  for (const c of a.cells) {
    if (!c.text || c.kind === 'span' || c.kind === 'covered' || c.kind === 'empty' || c.kind === 'absent' || c.kind === 'shown') continue;
    const r = c.reading;
    if (!r) continue;
    const t = (r.kind === 'number' ? r.text : '').slice(c.text.from, c.text.to);
    if (r.kind !== 'number' || c.role !== 'body') {
      out.push({ row: c.row, why: c.role === 'body' ? (r.kind === 'missing' ? 'a missing value outside \\multicolumn (set as math)' : 'text outside \\multicolumn (set as math, in italic)') : 'a header outside \\multicolumn (set as math, in italic)' });
      continue;
    }
    if (r.toggles.length) out.push({ row: c.row, why: '$ inside: the cell is math already' });
    else if (r.uncertainty?.style === 'separate' || countSeparators(t, sep) > 1) out.push({ row: c.row, why: 'a second separator: the cell is split again' });
    else if (r.wrappers.some((w) => w.name === '\\textbf' || w.name === '\\textit' || w.name === '\\emph')) out.push({ row: c.row, why: 'the number in a text command: the separator does not split it' });
  }
  return out;
}

/** Separators at the cell's own level (outside braces). */
function countSeparators(t: string, sep: string): number {
  let depth = 0;
  let n = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (depth === 0 && t.startsWith(sep, i)) n++;
  }
  return n;
}

/**
 * Which package a conversion to decimal alignment should write: the one the document loads (both:
 * siunitx), else siunitx, which formats as well as aligns (signs, uncertainties, exponents,
 * grouping, rounding), takes text before and after a number, and is maintained; dcolumn only aligns.
 */
export function suggestAlignment(doc: string): { package: 'siunitx' | 'dcolumn'; why: string } {
  const si = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{[^}]*\bsiunitx\b/.test(doc);
  const dc = dcolumnIn(doc).loaded;
  if (si) return { package: 'siunitx', why: dc ? 'the document loads both siunitx and dcolumn; siunitx formats as well as aligns' : 'the document loads siunitx' };
  if (dc) return { package: 'dcolumn', why: 'the document loads dcolumn' };
  return { package: 'siunitx', why: 'neither is loaded: siunitx formats numbers as well as aligning them (signs, uncertainties, exponents, grouping, rounding), takes text round a number, and is maintained' };
}
