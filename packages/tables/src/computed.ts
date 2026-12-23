/**
 * Computed rows and columns (docs/25 §4 stage 6, §10): a Sum, Mean, Median, Min, Max or Count row
 * (or column) is written as plain numbers at the column's precision, in the column's manner; nothing
 * marks it in the TeX. On opening, a row whose label is a known one (`Total`, `Mean`, `Gesamt`…) and
 * whose numbers equal the computation over the rows above, to their own precision, is reported as
 * computed, so that the window can offer to update it when the numbers above change.
 */
import type { AnalyzeOptions, ColumnNumbers } from './columns.ts';
import { analyzeColumns, bodyNumbers, headerRowsOf } from './columns.ts';
import { mantissaLike, okResult, overlapping, refusal, signText, withPadding } from './cellwrite.ts';
import type { Dec, Half } from './decimal.ts';
import { agreesWithin, compareDec, isZero, makeDec, maxDec, meanDec, medianDec, minDec, roundPlaces, sumDec } from './decimal.ts';
import type { EditResult, Replacement } from './edit.ts';
import { insertColumn, insertRow } from './edit.ts';
import type { Grid } from './grid.ts';
import { mannerOf } from './manner.ts';
import type { NumberReading } from './numbers.ts';
import { readCell, valueOf } from './numbers.ts';
import type { Span } from './scan.ts';
import { formatOf, formatText } from './columns.ts';
import { dPlacesOfNumbers } from './dcolumn.ts';

export type Statistic = 'sum' | 'mean' | 'median' | 'min' | 'max' | 'count';

export const STATISTICS: readonly Statistic[] = ['sum', 'mean', 'median', 'min', 'max', 'count'];

/** The labels a computed row (or column) is known by, lower-cased, in English, German, French, Spanish and Italian. */
export const LABELS: Readonly<Record<Statistic, readonly string[]>> = {
  sum: ['total', 'totals', 'sum', 'grand total', 'subtotal', 'sub-total', 'zwischensumme', 'sous-total', 'subtotale', 'overall', 'all', 'σ', '\\sigma', '\\sum', 'gesamt', 'summe', 'insgesamt', 'somme', 'total général', 'suma', 'totale', 'somma'],
  mean: ['mean', 'average', 'avg', 'avg.', 'arithmetic mean', 'pooled', 'overall', 'all', '\\bar{x}', 'mittelwert', 'durchschnitt', 'moyenne', 'media', 'promedio'],
  median: ['median', 'médiane', 'mediane', 'mediana', 'md'],
  min: ['min', 'min.', 'minimum', 'lowest', 'smallest'],
  max: ['max', 'max.', 'maximum', 'highest', 'largest'],
  count: ['count', 'n', 'obs', 'obs.', 'observations', 'anzahl', 'nombre'],
};

/** The default label of a new row or column. */
export const LABEL_OF: Readonly<Record<Statistic, string>> = { sum: 'Total', mean: 'Mean', median: 'Median', min: 'Min', max: 'Max', count: 'Count' };

/** A label with its markup taken off (`\textbf{Total}:` → `total`). */
export function labelKey(text: string): string {
  let t = text.replace(/%.*$/gm, '').trim();
  for (let i = 0; i < 4; i++) {
    const before = t;
    t = t
      .replace(/^\\(?:textbf|textit|emph|textsc|textrm|textsf|mathrm|mathbf|text|multicolumn\{\d+\}\{[^{}]*\})\s*\{(.*)\}$/s, '$1')
      .replace(/^\\(?:bfseries|itshape|scshape|em|bf|it)\b\s*/, '')
      .replace(/^\{(.*)\}$/s, '$1')
      .replace(/^\$(.*)\$$/s, '$1')
      .replace(/\s*[:.]$/, (m) => (m.trim() === '.' && /^(avg|obs|min|max)$/i.test(t.slice(0, -1).trim()) ? m : ''))
      .trim();
    if (t === before) break;
  }
  return t.toLowerCase().replace(/\s+/g, ' ');
}

/** The statistics a label may stand for (`overall`: a sum or a mean). */
export function statisticsOfLabel(text: string): Statistic[] {
  const k = labelKey(text);
  return STATISTICS.filter((s) => LABELS[s].includes(k));
}

/** A statistic of values; the mean at `places` decimals (the others are exact). */
export function compute(stat: Statistic, values: readonly Dec[], places: number, half: Half = 'up'): Dec | null {
  if (!values.length) return stat === 'count' ? makeDec(false, '0', 0) : null;
  switch (stat) {
    case 'sum':
      return sumDec(values);
    case 'mean':
      return meanDec(values, places, half);
    case 'median':
      return medianDec(values);
    case 'min':
      return minDec(values);
    case 'max':
      return maxDec(values);
    case 'count':
      return makeDec(false, String(values.length), 0);
  }
}

/** Whether a written value is the statistic of the values, to its own precision. */
export function agrees(stat: Statistic, written: Dec, values: readonly Dec[]): boolean {
  if (!values.length) return false;
  if (stat === 'mean') return agreesWithin(written, sumDec(values), values.length);
  const exact = compute(stat, values, written.scale)!;
  if (stat === 'count') return compareDec(written, exact) === 0;
  return agreesWithin(written, exact);
}

// ------------------------------------------------------------------------------------ writing a value

/** A column a computed value can go in: numbers without exponents or uncertainties. */
function computable(a: ColumnNumbers): boolean {
  const nums = bodyNumbers(a).map((x) => x.n);
  return a.numbers > 0 && nums.every((n) => !n.exponent && !n.uncertainty);
}

/** The value written as a new cell of the column: its marker and separator, its sign style, its currency or unit, `$…$` when its numbers have them. */
export function valueText(d: Dec, a: ColumnNumbers, o: { count?: boolean } = {}): string {
  const m = a.manner;
  const k = a.kind.kind;
  const marker = k === 'D' ? a.kind.input : m.marker;
  const digits = mantissaLike(d, { marker: marker as NumberReading['marker'], group: null, integer: m.leadingZero ? '0' : '', decimals: m.leadingZero ? null : '' }, { group: m.group, groupMin: m.groupMin, decimal: a.decimal });
  const neg = d.neg && !isZero(d);
  const inMath = k === 'text' && m.math;
  const style = k !== 'text' ? 'ascii' : inMath ? 'inmath' : (m.sign ?? 'math');
  let core = neg ? (style === 'paren' ? `(${digits})` : `${signText(style, '-')}${digits}`) : digits;
  if (inMath) core = `$${core}$`;
  if (o.count) return core;
  const prefix = m.prefix ? (k === 'D' && m.prefix !== '\\$' ? `\\mbox{${m.prefix}}` : m.prefix) : '';
  let suffix = '';
  if (m.suffix) {
    const sf = m.suffix;
    const unit = sf.macro === 'qty' || sf.macro === 'unit' ? `\\unit{${sf.unit}}` : sf.macro === 'SI' || sf.macro === 'si' ? `\\si{${sf.unit}}` : sf.text.replace(/^\{(.*)\}$/s, '$1').replace(/^\\mbox\{(.*)\}$/s, '$1');
    const sep = sf.macro === 'qty' || sf.macro === 'SI' ? '\\,' : sf.sep;
    if (k === 'S') suffix = sep && !/^\\%$/.test(unit) ? `{${sep}${unit}}` : /^[0-9.,eEdD+\-]/.test(unit) ? `{${unit}}` : `${sep}${unit}`;
    else if (k === 'D') suffix = unit === '\\%' ? `${sep}${unit}` : `\\mbox{${sep}${unit}}`;
    else suffix = `${sep}${unit}`;
  }
  return `${prefix}${core}${suffix}`;
}

/** The replacements that write a new value into an existing number, in its own manner and precision. */
export function rewriteValue(n: NumberReading, d: Dec, a: ColumnNumbers): Replacement[] {
  const r = roundPlaces(d, Math.max((n.decimals ?? '').length, 0));
  const reps: Replacement[] = [];
  const digits = mantissaLike(r, n);
  if (digits !== n.text.slice(n.digits.from, n.digits.to)) reps.push({ from: n.digits.from, to: n.digits.to, insert: digits });
  const neg = r.neg && !isZero(r);
  const was = n.sign?.char === '-';
  if (neg && !was) {
    if (n.sign) reps.push({ from: n.sign.part.from, to: n.sign.part.to, insert: n.math === 'whole' || a.kind.kind !== 'text' ? '-' : signText(a.manner.sign ?? 'math', '-') });
    else {
      const style = n.math === 'whole' || a.kind.kind !== 'text' ? 'ascii' : (a.manner.sign ?? 'math');
      if (style === 'paren') reps.push({ from: n.digits.from, to: n.digits.from, insert: '(' }, { from: n.digits.to, to: n.digits.to, insert: ')' });
      else reps.push({ from: n.digits.from, to: n.digits.from, insert: signText(style, '-') });
    }
  } else if (!neg && n.sign) {
    reps.push({ from: n.sign.part.from, to: n.sign.part.to, insert: '' });
    if (n.sign.close) reps.push({ from: n.sign.close.from, to: n.sign.close.to, insert: '' });
  }
  return mergeAt(reps);
}

/** Insertions at the same place as a replacement there are joined (a sign before rewritten digits). */
function mergeAt(reps: Replacement[]): Replacement[] {
  const out: Replacement[] = [];
  for (const r of [...reps].sort((a, b) => a.from - b.from || (a.to - a.from) - (b.to - b.from))) {
    const last = out[out.length - 1];
    if (last && last.from === r.from && last.to === last.from) {
      out[out.length - 1] = { from: r.from, to: r.to, insert: last.insert + r.insert };
    } else out.push({ ...r });
  }
  return out;
}

// ------------------------------------------------------------------------------------ adding

export interface ComputedRowOptions extends AnalyzeOptions {
  /** Where the row goes (0 … rows); default after the last body row. */
  at?: number;
  /** The label, in column `labelCol` (default the first column that holds no numbers, else 0). */
  label?: string;
  labelCol?: number;
  /** The columns to compute; default every numeric column (exponents and uncertainties left out). */
  columns?: readonly number[];
  /** The rows to compute over; default the body rows above the new row that are not computed. */
  rows?: readonly number[];
  /** A rule above the row: `auto` (`\midrule` in a booktabs table, `\hline` in one of `\hline`s, when none is there), `none`, or the rule to write. */
  rule?: 'auto' | 'none' | string;
  /** Decimals; default each column's most. */
  places?: number;
  half?: Half;
}

export type ComputedEdit = { ok: true; replacements: Replacement[]; notes: string[]; row?: number; col?: number } | { ok: false; why: string };

/** The row after the body's last row (before a longtable's foot sections). */
function bodyEnd(g: Grid): number {
  let at = g.rows.length;
  while (at > 0 && (g.rows[at - 1]!.section === 'foot' || g.rows[at - 1]!.section === 'lastfoot' || g.rows[at - 1]!.section === 'kill')) at--;
  return at;
}

/** Whether a boundary has a full rule. */
function ruledAt(g: Grid, k: number): boolean {
  return g.boundaries[k]?.some((r) => r.cols === undefined && /^(hline|midrule|toprule|bottomrule|specialrule|hhline)$/.test(r.name)) ?? false;
}

/** The rule a new computed row wants above it (rules at its boundary go below it, unless it goes above a row after them). */
function ruleFor(g: Grid, at: number, rule: ComputedRowOptions['rule'], above: boolean): string | null {
  if (rule === 'none') return null;
  if (rule && rule !== 'auto') return rule;
  if (above) return null;
  const s = g.table.text;
  if (/\\(?:toprule|midrule|bottomrule)\b/.test(s)) return '\\midrule';
  if (/\\hline\b/.test(s) && !mannerOf(g).grid) return '\\hline';
  return null;
}

/**
 * Add a row of a statistic of the columns' numbers: `Total` (or the label given) in the label
 * column, each value at its column's precision and in its manner, with a rule above it when the
 * table's rules call for one.
 */
export function addComputedRow(g: Grid, stat: Statistic, o: ComputedRowOptions = {}): ComputedEdit {
  const cols = analyzeColumns(g, o);
  const at = o.at ?? bodyEnd(g);
  const head = headerRowsOf(g);
  const computed = new Set(recognizeComputed(g, o).rows.map((r) => r.row));
  const over = (o.rows ?? Array.from({ length: at - head }, (_, j) => head + j)).filter((r) => !computed.has(r));
  const labelCol = o.labelCol ?? Math.max(0, cols.findIndex((a) => a.numbers === 0));
  const which = (o.columns ?? cols.filter((a) => a.numeric && a.col !== labelCol).map((a) => a.col)).filter((c) => c !== labelCol);
  const cells: string[] = Array.from({ length: g.columns }, () => '');
  cells[labelCol] = o.label ?? LABEL_OF[stat];
  const notes: string[] = [];
  for (const c of which) {
    const a = cols[c]!;
    if (!computable(a)) {
      notes.push(`column ${c + 1} left empty: ${a.numbers ? 'exponents or uncertainties' : 'no numbers'}`);
      continue;
    }
    const vals = bodyNumbers(a).filter((x) => over.includes(x.row)).map((x) => valueOf(x.n));
    const places = o.places ?? a.manner.decimals;
    const v = compute(stat, vals, places, o.half);
    if (!v) continue;
    const out = stat === 'count' ? v : roundPlaces(v, places, o.half);
    cells[c] = valueText(out, a, { count: stat === 'count' });
    if (a.kind.kind !== 'text' && cells[c] !== '') {
      // a value wider than the spec reserves: noted (the spec is refitted by fitTableFormat or toDColumn's places)
      const n = readCell(cells[c]!, { decimal: a.decimal });
      if (n.kind === 'number' && a.format && n.integer.length > a.format.integer) notes.push(`column ${c + 1}: the ${LABEL_OF[stat].toLowerCase()} has more integer digits than its spec reserves`);
    }
  }
  // after the rules at its boundary (a block's closing rule) when there are some and a row follows them
  const above = at < g.rows.length && at > 0 && ruledAt(g, at) && g.rows[at]!.section === g.rows[at - 1]!.section;
  const res = insertRow(g, at, { cells, side: above ? 'above' : 'below' });
  if (!res.ok) return res;
  const rule = ruleFor(g, at, o.rule, above);
  const reps = res.replacements.map((r) => ({ ...r }));
  if (rule) {
    const m = mannerOf(g);
    const rt = reps.find((r) => r.insert.includes(cells[labelCol]!) && r.from === r.to);
    if (rt) {
      const nl = rt.insert.match(/^\n([ \t]*)/);
      if (nl) rt.insert = `\n${nl[1]}${rule}${rt.insert}`;
      else if (rt.insert.endsWith('\n')) rt.insert = `${m.indent}${rule}\n${rt.insert}`;
      else rt.insert = `${rule} ${rt.insert}`;
    }
  }
  return { ok: true, replacements: reps, notes, row: at };
}

export interface ComputedColumnOptions extends AnalyzeOptions {
  /** Where the column goes (0 … columns); default at the right. */
  at?: number;
  label?: string;
  /** The columns to compute over; default every numeric column. */
  columns?: readonly number[];
  places?: number;
  half?: Half;
}

/**
 * Add a column of a statistic of each body row's numbers: its header `Total` (or the label given) in
 * the header's last row, each value at the columns' precision; its spec `S[table-format=…]` when the
 * columns are `S`, `D{…}{…}{…}` when they are D, `r` otherwise.
 */
export function addComputedColumn(g: Grid, stat: Statistic, o: ComputedColumnOptions = {}): ComputedEdit {
  const cols = analyzeColumns(g, o);
  // the first column names the rows (years, run numbers): left out unless asked for
  const which = (o.columns ?? cols.filter((a) => a.numeric && a.col > 0).map((a) => a.col)).filter((c) => computable(cols[c]!));
  if (!which.length) return refusal('no numeric columns to compute over');
  const head = headerRowsOf(g);
  const end = bodyEnd(g);
  const last = cols[which[which.length - 1]!]!;
  // a currency or unit only when every column computed over writes the same
  const same = <T,>(f: (a: ColumnNumbers) => T): T | null => {
    const v = which.map((c) => JSON.stringify(f(cols[c]!)));
    return v.every((x) => x === v[0]) ? f(last) : null;
  };
  const model: ColumnNumbers = { ...last, manner: { ...last.manner, prefix: same((a) => a.manner.prefix), suffix: same((a) => a.manner.suffix) } };
  const places = o.places ?? Math.max(...which.map((c) => cols[c]!.manner.decimals));
  const cells: string[] = Array.from({ length: g.rows.length }, () => '');
  const values: Dec[] = [];
  for (let r = head; r < end; r++) {
    const vals = which.flatMap((c) => {
      const x = cols[c]!.cells.find((y) => y.row === r);
      return x?.kind === 'number' ? [valueOf(x.reading as NumberReading)] : [];
    });
    const v = compute(stat, vals, places, o.half);
    if (!v || !vals.length) continue;
    const out = stat === 'count' ? v : roundPlaces(v, places, o.half);
    values.push(out);
    cells[r] = valueText(out, { ...model, manner: { ...model.manner, decimals: places } }, { count: stat === 'count' });
  }
  if (head > 0) cells[head - 1] = model.kind.kind === 'S' ? `{${o.label ?? LABEL_OF[stat]}}` : model.kind.kind === 'D' ? `\\multicolumn{1}{c}{${o.label ?? LABEL_OF[stat]}}` : (o.label ?? LABEL_OF[stat]);
  let spec = 'r';
  if (model.kind.kind === 'S' || model.kind.kind === 'D') {
    const f = formatOf(values.map((v) => readCell(valueText(v, { ...model, kind: { kind: 'text', letter: 'r' }, manner: { ...model.manner, math: false, sign: 'ascii', prefix: null, suffix: null } }, { count: true })) as NumberReading).filter((n) => n.kind === 'number'));
    const written = values.map((v) => readCell(valueText(v, { ...model, kind: { kind: 'text', letter: 'r' }, manner: { ...model.manner, math: false, sign: 'ascii' } }, { count: stat === 'count' }))).filter((n): n is NumberReading => n.kind === 'number');
    if (f) spec = model.kind.kind === 'S' ? `S[table-format=${formatText(f)}]` : `D{${model.kind.input}}{${model.kind.output}}{${dPlacesOfNumbers(written)}}`;
  }
  const res = insertColumn(g, o.at ?? g.columns, { spec, cells });
  if (!res.ok) return res;
  return { ok: true, replacements: res.replacements, notes: [], col: o.at ?? g.columns };
}

// ------------------------------------------------------------------------------------ recognising

export interface ComputedCell {
  col: number;
  statistic: Statistic;
  /** The rows it is computed over. */
  over: number[];
  /** Whether the value written equals the computation (always, at recognition; `updateComputed` checks again). */
  agrees: boolean;
}

export interface ComputedRow {
  row: number;
  /** The label's column and text. */
  labelCol: number;
  label: string;
  /** The statistic the label names (the first, for a label of several). */
  statistic: Statistic;
  cells: ComputedCell[];
}

export interface ComputedColumn {
  col: number;
  label: string;
  statistic: Statistic;
  /** The columns it is computed over. */
  over: number[];
  /** The rows whose value agrees. */
  rows: number[];
}

/** The ranges of rows a computed row at `r` may be over: the whole body above it (computed rows left out), and the block since the full rule before it. */
function rangesAbove(g: Grid, r: number, head: number, computed: ReadonlySet<number>): number[][] {
  const all = Array.from({ length: r - head }, (_, j) => head + j).filter((x) => !computed.has(x));
  let top = r;
  if (ruledAt(g, top)) top--;
  let k = top;
  while (k > head && !ruledAt(g, k)) k--;
  const block = Array.from({ length: r - k }, (_, j) => k + j).filter((x) => !computed.has(x));
  const out = [all];
  if (block.length && block.length !== all.length) out.push(block);
  return out.filter((x) => x.length > 0);
}

/**
 * The rows (and columns) of a table that are computed: a known label, and in every numeric column a
 * value equal to the statistic over the rows above (the whole body, or the block since the last
 * rule), to the value's own precision. A row is reported when at least one value agrees and none
 * disagrees (a column without a value, or with exponents or uncertainties, is passed over).
 */
export function recognizeComputed(g: Grid, o: AnalyzeOptions = {}): { rows: ComputedRow[]; columns: ComputedColumn[] } {
  const cols = analyzeColumns(g, o);
  const head = headerRowsOf(g);
  const end = bodyEnd(g);
  const s = g.table.text;
  const rows: ComputedRow[] = [];
  const computed = new Set<number>();
  for (let r = head + 1; r < end; r++) {
    const gr = g.rows[r]!;
    let label: { col: number; text: string; stats: Statistic[] } | null = null;
    for (const c of gr.cells) {
      const st = statisticsOfLabel(c.text.to > c.text.from ? s.slice(c.text.from, c.text.to) : '');
      if (st.length) {
        label = { col: c.col, text: s.slice(c.text.from, c.text.to).trim(), stats: st };
        break;
      }
    }
    if (!label) continue;
    let found: ComputedCell[] | null = null;
    for (const stat of label.stats) {
      const cells: ComputedCell[] = [];
      let bad = false;
      for (const a of cols) {
        if (a.col === label.col || !a.numeric || !computable(a)) continue;
        const x = a.cells.find((y) => y.row === r);
        if (!x || x.kind !== 'number') continue;
        const n = x.reading as NumberReading;
        const written = valueOf(n);
        const nums = bodyNumbers(a);
        // over two numbers at least: one number's sum, mean or median is itself
        const hit = rangesAbove(g, r, head, computed).find((range) => {
          const vals = nums.filter((y) => range.includes(y.row)).map((y) => valueOf(y.n));
          return vals.length >= 2 && agrees(stat, written, vals);
        });
        if (hit) cells.push({ col: a.col, statistic: stat, over: hit.filter((y) => nums.some((z) => z.row === y)), agrees: true });
        else bad = true;
      }
      if (cells.length && !bad) {
        found = cells;
        rows.push({ row: r, labelCol: label.col, label: label.text, statistic: stat, cells });
        break;
      }
    }
    if (found) computed.add(r);
  }
  // columns: a known header, and each body row's value the statistic over the numeric columns to its left
  const columns: ComputedColumn[] = [];
  if (head > 0) {
    for (const a of cols) {
      if (!a.numeric || !computable(a) || a.col === 0) continue;
      const hc = [...a.cells].reverse().find((x) => x.role === 'header' && x.text && x.cell);
      if (!hc?.text) continue;
      const htext = s.slice(hc.text.from, hc.text.to);
      const stats = statisticsOfLabel(htext);
      if (!stats.length) continue;
      const left = cols.filter((b) => b.col > 0 && b.col < a.col && b.numeric && computable(b));
      // the numeric columns just to its left, back to the first that is not numeric, and then all to its left
      const near: ColumnNumbers[] = [];
      for (let c = a.col - 1; c > 0 && cols[c]!.numeric && computable(cols[c]!); c--) near.unshift(cols[c]!);
      for (const stat of stats) {
        let best: ComputedColumn | null = null;
        for (const over of [near, left]) {
          if (!over.length) continue;
          const ok: number[] = [];
          let bad = false;
          for (const x of bodyNumbers(a)) {
            if (computed.has(x.row)) continue;
            const vals = over.flatMap((b) => {
              const y = b.cells.find((z) => z.row === x.row);
              return y?.kind === 'number' ? [valueOf(y.reading as NumberReading)] : [];
            });
            if (!vals.length) continue;
            if (agrees(stat, valueOf(x.n), vals)) ok.push(x.row);
            else bad = true;
          }
          if (ok.length >= 2 && !bad) {
            best = { col: a.col, label: htext.trim(), statistic: stat, over: over.map((b) => b.col), rows: ok };
            break;
          }
        }
        if (best) {
          columns.push(best);
          break;
        }
      }
    }
  }
  return { rows, columns };
}

/**
 * Write the computed rows' and columns' values afresh from the numbers they are computed over, each in
 * its cell's manner and precision. `found` is what `recognizeComputed` reported (on the table as it
 * was, or as the window keeps it while the numbers change).
 */
export function updateComputed(g: Grid, found: { rows: readonly ComputedRow[]; columns: readonly ComputedColumn[] }, o: AnalyzeOptions & { half?: Half } = {}): EditResult {
  const cols = analyzeColumns(g, o);
  const s = g.table.text;
  const m = mannerOf(g);
  const reps: Replacement[] = [];
  const valueAt = (c: number, r: number): { n: NumberReading; text: Span } | null => {
    const x = cols[c]?.cells.find((y) => y.row === r);
    return x?.kind === 'number' && x.text ? { n: x.reading as NumberReading, text: x.text } : null;
  };
  for (const row of found.rows) {
    for (const cell of row.cells) {
      const at = valueAt(cell.col, row.row);
      if (!at) continue;
      const vals = cell.over.flatMap((r) => {
        const v = valueAt(cell.col, r);
        return v ? [valueOf(v.n)] : [];
      });
      const v = compute(cell.statistic, vals, (at.n.decimals ?? '').length, o.half);
      if (!v) continue;
      reps.push(...withPadding(g, row.row, at.text, rewriteValue(at.n, v, cols[cell.col]!), m));
    }
  }
  for (const col of found.columns) {
    for (const r of col.rows) {
      const at = valueAt(col.col, r);
      if (!at) continue;
      const vals = col.over.flatMap((c) => {
        const v = valueAt(c, r);
        return v ? [valueOf(v.n)] : [];
      });
      const v = compute(col.statistic, vals, (at.n.decimals ?? '').length, o.half);
      if (!v) continue;
      reps.push(...withPadding(g, r, at.text, rewriteValue(at.n, v, cols[col.col]!), m));
    }
  }
  if (overlapping(reps)) return refusal('a cell is both a computed row\'s and a computed column\'s');
  return okResult(s, reps);
}
