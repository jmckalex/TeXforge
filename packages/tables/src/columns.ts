/**
 * Columns of numbers (docs/25 §4, stage 6): which rows are the header, what each cell of a column
 * holds as a number (numbers.ts), whether the column is numeric, how its numbers are written (the
 * column's manner: sign, separators, marker, uncertainty, exponent, units), and the `table-format`
 * that fits them in a siunitx `S` column.
 *
 * - The header: longtable's head sections; else the rows above the first full rule under the top
 *   (`\midrule`, or `\hline` when the table is not a grid of them) within the first three rows;
 *   else the leading rows that hold no number.
 * - A column is numeric when every cell of its body is a number, a missing value, empty, or a
 *   span (`\multicolumn`), with at least one number.
 * - The decimal marker is decided per column (`1,25` and `1.234,5` say a decimal comma), and
 *   parentheses are accounting's negatives unless every one stands under a number of its own
 *   (standard errors under coefficients) in a column without currency.
 */
import type { Dec } from './decimal.ts';
import { compareAbs, leadingPlace, makeDec, partsOf } from './decimal.ts';
import type { Grid, GridCell } from './grid.ts';
import { LINE_RULES } from './grid.ts';
import { mannerOf } from './manner.ts';
import type { NumberReading, Reading, SignStyle } from './numbers.ts';
import { decimalOf, readCell } from './numbers.ts';
import type { Span } from './scan.ts';
import type { ColumnType, SpecColumn } from './spec.ts';
import type { ColumnKind } from './forms.ts';
import { columnKindOf } from './forms.ts';

/** What one slot of a column holds. */
export interface ColumnCell {
  row: number;
  /** `header` and `foot` rows are not the body; a `span` is a `\multicolumn` (or a slot it spans), `covered` a `\multirow`'s. */
  role: 'header' | 'body' | 'foot';
  kind: 'number' | 'missing' | 'empty' | 'text' | 'span' | 'covered' | 'absent' | 'shown';
  /** The reading of the cell's own text (null for slots without one). */
  reading: Reading | null;
  /** The grid cell whose text this is (for a span starting here, the `\multicolumn`). */
  cell: GridCell | null;
  /** The text an edit replaces, in the table's text. */
  text: Span | null;
  /** The cell is a `\multirow` (an `S` column needs it braced). */
  multirow: boolean;
}

/** siunitx's `table-format`, part by part. */
export interface TableFormat {
  /** Text before the number reserved for (a currency, a parenthesis), braced: `{\$}`; '' for none. */
  before: string;
  comparator: string;
  /** '' or '-' (a sign's place). */
  sign: string;
  integer: number;
  decimals: number;
  /** Digits of a compact uncertainty, 0 for none. */
  uncertainty: number;
  exponent: { sign: string; digits: number } | null;
  /** Text after the number reserved for (a percent sign, stars, a parenthesis, a unit), braced; '' for none. */
  after: string;
}

/** How a column writes its numbers: the commonest form of each part. */
export interface NumberManner {
  /** The sign style of negative numbers (null: none negative). */
  sign: SignStyle | null;
  /** Explicit plus signs are written. */
  plus: boolean;
  /** The group separator, and the fewest integer digits a grouped number has (4 or 5…); null when none is grouped. */
  group: string | null;
  groupMin: number;
  /** The decimal marker as written (`.`, `,`, `{,}`). */
  marker: '.' | ',' | '{,}';
  /** `0.5` rather than `.5`. */
  leadingZero: boolean;
  /** Numbers in `$…$`. */
  math: boolean;
  /** The uncertainty style and, for `separate`, the sign as written. */
  uncertainty: 'compact' | 'separate' | null;
  pm: string;
  /** The exponent: e-notation (with its letter) or `\times 10^{…}` (with the text up to the power). */
  exponent: { style: 'e' | 'times'; marker: string } | null;
  /** The most decimals of a number, and whether every number has that many. */
  decimals: number;
  uniform: boolean;
  /** A currency before every number, or a suffix (percent, currency, unit) after every number, as written. */
  prefix: string | null;
  suffix: { kind: 'percent' | 'currency' | 'unit'; text: string; sep: string; macro?: string; unit?: string } | null;
  /** A command round every number (`\num`). */
  wrapper: string | null;
}

export interface ColumnNumbers {
  col: number;
  /** The spec column, with its letter (`S` for siunitx), or null when the spec cannot be counted. */
  spec: SpecColumn | null;
  letter: string | null;
  /** Text, siunitx's `S` or dcolumn's `D`. */
  kind: ColumnKind;
  headerRows: number;
  cells: ColumnCell[];
  /** Body cells that are numbers. */
  numbers: number;
  /** Every body cell a number, missing, empty or a span, and at least one number. */
  numeric: boolean;
  decimal: '.' | ',';
  parens: 'negative' | 'plain';
  manner: NumberManner;
  /** The table-format the numbers need (null without numbers). */
  format: TableFormat | null;
  /** Rows whose cells an `S` column takes as text and would need braced: headers, missing values, text, multirows (cells already braced and spans left out). */
  braces: number[];
}

/** Whether boundary k has a full line rule. */
function fullRuleAt(g: Grid, k: number): boolean {
  return g.boundaries[k]?.some((r) => LINE_RULES.has(r.name) && r.cols === undefined) ?? false;
}

/** How many rows at the top are the header (docs/25 §4, stage 6). */
export function headerRowsOf(g: Grid): number {
  const n = g.rows.length;
  if (n === 0) return 0;
  // longtable: its head sections
  if (g.rows.some((r) => r.section === 'firsthead' || r.section === 'head')) {
    let k = 0;
    while (k < n && (g.rows[k]!.section === 'firsthead' || g.rows[k]!.section === 'head' || g.rows[k]!.section === 'kill')) k++;
    return k;
  }
  // the first full rule under the top, unless every boundary has one (a grid)
  const grid = mannerOf(g).grid;
  if (!grid) for (let k = 1; k <= Math.min(3, n - 1); k++) if (fullRuleAt(g, k) && g.boundaries[k]!.some((r) => r.name !== 'toprule')) return k;
  // the leading rows that hold no number
  const s = g.table.text;
  const hasNumber = (r: number): boolean =>
    g.rows[r]!.cells.some((c) => {
      const x = readCell(s, {}, c.text.from, c.text.to);
      return x.kind === 'number';
    });
  let k = 0;
  while (k < Math.min(3, n - 1) && !hasNumber(k)) k++;
  return k < n && k <= 3 && Array.from({ length: n - k }, (_, j) => hasNumber(k + j)).some(Boolean) ? k : 0;
}

const most = <T>(xs: readonly T[]): T | null => {
  const n = new Map<T, number>();
  let best: T | null = null;
  let k = 0;
  for (const x of xs) {
    const c = (n.get(x) ?? 0) + 1;
    n.set(x, c);
    if (c > k) [best, k] = [x, c];
  }
  return best;
};

/** The digits of an uncertainty in units of the number's last decimal (`0.04` at 2 decimals → "4"). */
export function compactDigits(u: Dec, decimals: number): string {
  const scaled = makeDec(false, u.digits, u.scale - decimals);
  const { integer, decimals: rest } = partsOf(scaled);
  return rest.replace(/0+$/, '') === '' ? integer : integer + rest.replace(/0+$/, '');
}

/** The decimals a number shows in an `S` column: its own, or its separate uncertainty's when that has more. */
function shownDecimals(n: NumberReading): number {
  const own = (n.decimals ?? '').length;
  if (n.uncertainty?.style === 'separate') return Math.max(own, Math.max(n.uncertainty.value.scale, 0));
  return own;
}

/** A column's table-format from its numbers. */
export function formatOf(nums: readonly NumberReading[]): TableFormat | null {
  if (!nums.length) return null;
  let integer = 1;
  let decimals = 0;
  let uncertainty = 0;
  let sign = '';
  let comparator = '';
  let expSign = '';
  let expDigits = 0;
  let before = '';
  let after = '';
  for (const n of nums) {
    const int = n.integer.replace(/^0+(?=\d)/, '');
    integer = Math.max(integer, int.length);
    decimals = Math.max(decimals, shownDecimals(n));
    if (n.sign) sign = '-';
    if (n.comparator && !comparator) comparator = comparatorText(n.comparator.text);
    if (n.exponent) {
      expDigits = Math.max(expDigits, String(Math.abs(n.exponent.value)).length);
      if (n.exponent.value < 0) expSign = '-';
    }
    const b = beforeText(n);
    if (b.length > before.length) before = b;
    const a = afterText(n);
    if (a.length > after.length) after = a;
  }
  for (const n of nums) {
    if (!n.uncertainty) continue;
    const d = compactDigits(n.uncertainty.value, Math.max(shownDecimals(n), 0));
    uncertainty = Math.max(uncertainty, d.length);
  }
  const exponent = expDigits ? { sign: expSign, digits: expDigits } : null;
  return { before: before ? `{${before}}` : '', comparator, sign, integer, decimals, uncertainty, exponent, after: after ? `{${after}}` : '' };
}

/** A comparator as siunitx reads it. */
function comparatorText(t: string): string {
  const m: Record<string, string> = { '\\textless': '<', '\\textgreater': '>', '≈': '\\approx', '≤': '\\leq', '≥': '\\geq' };
  return m[t] ?? t;
}

/** What an `S` column takes as text before the number: a currency (with its space), an opening parenthesis. */
export function beforeText(n: NumberReading): string {
  const s = n.text;
  let t = '';
  if (n.enclosed) t += '(';
  else if (n.sign?.style === 'paren') t += '';
  if (n.prefix) t += s.slice(n.prefix.part.from, n.prefix.part.to).trimEnd();
  return t;
}

/** What an `S` column takes as text after the number: a closing parenthesis, marks, a suffix. */
export function afterText(n: NumberReading): string {
  const s = n.text;
  let t = '';
  if (n.enclosed) t += ')';
  if (n.marks) t += s.slice(n.marks.from, n.marks.to);
  if (n.suffix && !n.suffix.macro?.match(/^(qty|SI)$/)) {
    // a suffix in the braces S needs or the \mbox D needs: its inside
    const st = s.slice(n.suffix.part.from, n.suffix.part.to);
    const m = /^(\s*)(?:\\(?:mbox|text|textrm)\s*)?\{([\s\S]*)\}$/.exec(st);
    t += m ? m[1]! + m[2]! : st;
  } else if (n.suffix) t += `\\,${n.suffix.macro === 'SI' ? '\\si' : '\\unit'}{${n.suffix.unit}}`;
  return t.replace(/\s+$/, '');
}

/** The table-format's text: `{\$}<-3.2(1)e-2{\%}`. */
export function formatText(f: TableFormat): string {
  const exp = f.exponent ? `e${f.exponent.sign}${f.exponent.digits}` : '';
  return `${f.before}${f.comparator}${f.sign}${f.integer}.${f.decimals}${f.uncertainty ? `(${f.uncertainty})` : ''}${exp}${f.after}`;
}

/** Read a table-format's text back (null when it is not one this reads). */
export function parseFormat(text: string): TableFormat | null {
  const m = /^\s*(\{[^{}]*\})?\s*([<>=]|\\approx|\\leq?|\\geq?|\\sim)?\s*([-+]|\+-|\\pm)?\s*(\d+)(?:[.,](\d*))?\s*(?:\((\d+)\))?\s*(?:[eE]([-+]?)(\d+))?\s*(\{[^{}]*\})?\s*$/.exec(text);
  if (!m) return null;
  return {
    before: m[1] ?? '', comparator: m[2] ?? '', sign: m[3] ? '-' : '', integer: Number(m[4]), decimals: m[5] ? Number(m[5]) : 0,
    uncertainty: m[6] ? Number(m[6]) : 0, exponent: m[8] ? { sign: m[7] === '-' ? '-' : '', digits: Number(m[8]) } : null, after: m[9] ?? '',
  };
}

/** The column's manner, from its numbers. */
export function mannerOfNumbers(nums: readonly NumberReading[], decimal: '.' | ','): NumberManner {
  const neg = nums.filter((n) => n.sign?.char === '-');
  const grouped = nums.filter((n) => n.group);
  const marker = most(nums.filter((n) => n.marker).map((n) => n.marker!)) ?? decimal;
  const withDec = nums.filter((n) => n.decimals !== null);
  const maxDec = Math.max(0, ...nums.map((n) => (n.decimals ?? '').length));
  const exps = nums.filter((n) => n.exponent);
  const uncs = nums.filter((n) => n.uncertainty);
  const s = (n: NumberReading, p: { from: number; to: number }): string => n.text.slice(p.from, p.to);
  const prefixes = nums.map((n) => (n.prefix ? s(n, n.prefix.part).trim() : null));
  const suffixes = nums.map((n) => (n.suffix ? `${n.suffix.kind}|${n.suffix.macro ?? ''}|${n.suffix.unit ?? n.suffix.text}` : null));
  const sameSuffix = nums.length > 0 && suffixes.every((x) => x !== null && x === suffixes[0]);
  const wrappers = nums.map((n) => n.wrappers.find((w) => w.name === '\\num')?.name ?? null);
  const firstSuffix = nums[0]?.suffix;
  return {
    sign: most(neg.map((n) => n.sign!.style)),
    plus: nums.some((n) => n.sign?.char === '+'),
    group: most(grouped.map((n) => n.group!)),
    groupMin: grouped.length ? Math.min(...grouped.map((n) => n.integer.length)) : 4,
    marker,
    leadingZero: !nums.some((n) => n.integer === '' && n.decimals !== null),
    math: nums.filter((n) => n.math === 'whole').length * 2 > nums.length,
    uncertainty: most(uncs.map((n) => n.uncertainty!.style)),
    pm: most(uncs.filter((n) => n.uncertainty!.pm).map((n) => n.uncertainty!.pm!)) ?? '\\pm',
    exponent: exps.length ? { style: most(exps.map((n) => n.exponent!.style))!, marker: most(exps.map((n) => exponentMarker(n)))! } : null,
    decimals: maxDec,
    uniform: withDec.length === nums.length ? nums.every((n) => (n.decimals ?? '').length === maxDec) : maxDec === 0 && withDec.length === 0,
    prefix: nums.length > 0 && prefixes.every((p) => p !== null && p === prefixes[0]) ? prefixes[0]! : null,
    suffix: sameSuffix && firstSuffix ? { kind: firstSuffix.kind, text: firstSuffix.text, sep: most(nums.map((n) => n.suffix!.sep)) ?? firstSuffix.sep, ...(firstSuffix.macro ? { macro: firstSuffix.macro } : {}), ...(firstSuffix.unit !== undefined ? { unit: firstSuffix.unit } : {}) } : null,
    wrapper: nums.length > 0 && wrappers.every((w) => w !== null) ? '\\num' : null,
  };
}

/** The exponent as written up to its power: `e`, `E`, ` \times 10^{`, `\,\cdot\,10^{`. */
function exponentMarker(n: NumberReading): string {
  const e = n.exponent!;
  return n.text.slice(e.part.from, e.valuePart.from);
}

export interface AnalyzeOptions {
  /** The document's column types (spec.ts `columnTypesIn`): a `d` that stands for `D{.}{.}{#1}` is a D column. */
  types?: ReadonlyMap<string, ColumnType>;
  /** The header's rows, when the caller knows them. */
  headerRows?: number;
}

/** The analysis of column `col` of a grid. */
export function analyzeColumn(g: Grid, col: number, o: AnalyzeOptions = {}): ColumnNumbers {
  const s = g.table.text;
  const headerRows = o.headerRows ?? headerRowsOf(g);
  const spec = g.uncounted ? null : (g.table.columns[col] ?? null);
  const letter = spec ? spec.entry.letter : null;
  const kind = columnKindOf(g.table, spec, o.types);
  const roleOf = (r: number): ColumnCell['role'] => {
    const sec = g.rows[r]!.section;
    if (sec === 'foot' || sec === 'lastfoot') return 'foot';
    return r < headerRows ? 'header' : 'body';
  };
  // first pass: the texts, for the decimal marker
  const own: Array<{ cell: GridCell | null; kind: ColumnCell['kind']; multirow: boolean }> = g.rows.map((gr, r) => {
    if (gr.shown) return { cell: null, kind: 'shown', multirow: false };
    const sl = g.slots[r]![col];
    if (!sl || sl.kind === 'absent') return { cell: null, kind: 'absent', multirow: false };
    if (sl.kind === 'spanned') return { cell: sl.by, kind: 'span', multirow: false };
    if (sl.kind === 'covered') return { cell: sl.own && sl.own.col === col ? sl.own : null, kind: 'covered', multirow: false };
    const c = sl.cell;
    if (c.colSpan > 1 || c.cell.multicolumn || c.whole) return { cell: c, kind: 'span', multirow: false };
    return { cell: c, kind: 'text', multirow: !!c.cell.multirow };
  });
  const bodyTexts = own.flatMap((o, r) => (o.kind === 'text' && roleOf(r) === 'body' ? [s.slice(o.cell!.text.from, o.cell!.text.to)] : []));
  const decimal = kind.kind === 'D' ? (kind.input === ',' ? ',' : '.') : decimalOf(bodyTexts);
  // parentheses: standard errors when each stands right under a number of its own, in a column without currency
  const first = own.map((o, r) => (o.kind === 'text' && o.cell ? readCell(s, { decimal, parens: 'negative' }, o.cell.text.from, o.cell.text.to) : null));
  const paren = (x: Reading | null): boolean => x?.kind === 'number' && x.sign?.style === 'paren';
  const anyCurrency = first.some((x) => x?.kind === 'number' && (x.prefix || x.suffix?.kind === 'currency'));
  const parenRows = first.flatMap((x, r) => (paren(x) && roleOf(r) === 'body' ? [r] : []));
  // a standard error's row has no label of its own: its first cell is empty
  const unlabelled = (r: number): boolean => col > 0 && (g.slots[r]?.[0]?.kind !== 'cell' || (() => {
    const sl = g.slots[r]![0]!;
    return sl.kind === 'cell' && sl.cell.text.from >= sl.cell.text.to;
  })());
  const underNumbers = parenRows.length > 0 && parenRows.every((r) => r > headerRows && first[r - 1]?.kind === 'number' && !paren(first[r - 1]!) && unlabelled(r));
  const parens: ColumnNumbers['parens'] = !anyCurrency && underNumbers ? 'plain' : 'negative';
  const cells: ColumnCell[] = own.map((o, r) => {
    const role = roleOf(r);
    if (o.kind !== 'text') {
      const reading = o.kind === 'span' && o.cell && o.cell.col === col ? readCell(s, { decimal, parens }, o.cell.text.from, o.cell.text.to) : null;
      return { row: r, role, kind: o.kind, reading, cell: o.cell, text: o.cell && o.cell.col === col ? o.cell.text : null, multirow: false };
    }
    const reading = parens === 'negative' ? first[r]! : readCell(s, { decimal, parens }, o.cell!.text.from, o.cell!.text.to);
    const kind: ColumnCell['kind'] = reading.kind === 'number' ? 'number' : reading.kind;
    return { row: r, role, kind, reading, cell: o.cell, text: o.cell!.text, multirow: o.multirow };
  });
  const body = cells.filter((c) => c.role === 'body');
  const nums = body.filter((c) => c.kind === 'number').map((c) => c.reading as NumberReading);
  const numeric = nums.length > 0 && body.every((c) => c.kind === 'number' || c.kind === 'missing' || c.kind === 'empty' || c.kind === 'span' || c.kind === 'covered' || c.kind === 'absent');
  const braces = cells.flatMap((c) => {
    if (!c.text || c.kind === 'span' || c.kind === 'covered' || c.kind === 'empty' || c.kind === 'absent' || c.kind === 'shown') return [];
    const braced = c.reading && c.reading.kind !== 'empty' && c.reading.braced;
    if (braced) return [];
    if (c.multirow || c.role !== 'body' || c.kind === 'missing' || c.kind === 'text') return [c.row];
    return [];
  });
  return { col, spec, letter, kind, headerRows, cells, numbers: nums.length, numeric, decimal, parens, manner: mannerOfNumbers(nums, decimal), format: formatOf(nums), braces };
}

/** Every column of a grid analysed (the header found once). */
export function analyzeColumns(g: Grid, o: AnalyzeOptions = {}): ColumnNumbers[] {
  const headerRows = o.headerRows ?? headerRowsOf(g);
  return Array.from({ length: g.columns }, (_, c) => analyzeColumn(g, c, { ...o, headerRows }));
}

/** The numbers of a column's body, by row. */
export function bodyNumbers(c: ColumnNumbers): Array<{ row: number; n: NumberReading }> {
  return c.cells.flatMap((x) => (x.role === 'body' && x.kind === 'number' ? [{ row: x.row, n: x.reading as NumberReading }] : []));
}

/** Significant figures of a number as written (trailing zeros after the marker count). */
export function figuresOf(n: NumberReading): number {
  const lead = leadingPlace(n.mantissa);
  if (lead === null) return Math.max(1, (n.decimals ?? '').length);
  return lead + 1 + Math.max(0, (n.decimals ?? '').length);
}

export { compareAbs };
