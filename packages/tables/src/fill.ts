/**
 * Fill and series over a range (docs/25 §3.12, stage 4).
 *
 * - **Fill down / right** (`fillDown`, `fillRight`): the range's first row (column) is written over
 *   every other row (column) of the range, text for text. A merged cell of the first row is
 *   filled into rows merged the same way; rows merged otherwise, a `\multirow` reaching down from
 *   the first row, or a merged cell reaching outside the range are refused.
 * - **Series** (`fillSeries`): each column (for `down`; each row for `right`) of the range is
 *   continued from its seeds, its leading cells with text (or the first `seeds` cells when given;
 *   never all of them). The seeds:
 *   - all numbers (numbers.ts `readCell`, exact decimals): the step between them, which must be
 *     even (`1, 2` → `3, 4`; `0.5, 1.0` → `1.5`); one number steps by 1. Each new number is written
 *     as the last seed writes its own: its sign style (`$-3$`, `\textminus`, `(3)`), currency,
 *     percent or unit, `\textbf`, math; the most decimals of the seeds (`1, 1.5` → `2.0`); the
 *     group separator of a seed or else of the column's numbers; the decimal marker the column's
 *     cells say. A number that turns negative takes a seed's sign style, else the column's, else
 *     `$-$` in a text column and `-` in an `S` or D column. Exponents and uncertainties are
 *     refused;
 *   - all text ending in a whole number after the same text (`A1, A2` → `A3`, `Q09` → `Q10`, the
 *     zero padding kept): its step, or 1 for one seed; a series that would go below zero is
 *     refused;
 *   - else (text without numbers, or seeds of different kinds): the seeds repeated.
 *   Merged cells in the range are refused (a series fills single cells).
 */
import type { CellRange } from './cellrange.ts';
import { normalizeRange, rangeSize } from './cellrange.ts';
import type { Dec } from './decimal.ts';
import { absDec, addDec, compareDec, isZero, makeDec, mulInt, parseDec, subDec, withScale, formatDec } from './decimal.ts';
import type { Grid, GridOptions } from './grid.ts';
import type { ParseOptions } from './parse.ts';
import type { EditResult, Replacement } from './edit.ts';
import { ok, refuse } from './edit.ts';
import type { CellWrite } from './cells.ts';
import { setCells } from './cells.ts';
import type { NumberReading, SignStyle } from './numbers.ts';
import { decimalOf, readCell, valueOf } from './numbers.ts';
import { applyLocal, mantissaLike, signText } from './cellwrite.ts';
import type { Block, BlockResult, WriteBlockOptions } from './block.ts';
import { rangeBlock, writeBlock } from './block.ts';
import { cellRect, isSpan, minimal, rangeCells, rangeRefusal, slotText, writesProblem } from './range.ts';

// ---------------------------------------------------------------- fill

/** Copy the range's first row over its other rows. */
export function fillDown(g: Grid, range: CellRange, o: WriteBlockOptions = {}): BlockResult {
  return fill(g, range, 'down', o);
}

/** Copy the range's first column over its other columns. */
export function fillRight(g: Grid, range: CellRange, o: WriteBlockOptions = {}): BlockResult {
  return fill(g, range, 'right', o);
}

function fill(g: Grid, range: CellRange, dir: 'down' | 'right', o: WriteBlockOptions): BlockResult {
  const r = normalizeRange(range);
  const why = rangeRefusal(g, r);
  if (why) return refuse(why);
  const { rows: H, columns: W } = rangeSize(r);
  if ((dir === 'down' ? H : W) < 2) return ok(g.table.text, []);
  const first: CellRange = dir === 'down' ? { ...r, bottom: r.top } : { ...r, right: r.left };
  for (const c of rangeCells(g, first)) {
    const at = cellRect(g, c);
    if (dir === 'down' ? at.bottom > r.top && at.top <= r.top : at.right > r.left && at.left <= r.left) {
      return refuse(dir === 'down' ? `the \\multirow at row ${at.top + 1}, column ${at.left + 1} reaches into the rows filled` : `the \\multicolumn at row ${at.top + 1}, column ${at.left + 1} reaches into the columns filled`);
    }
  }
  const one = rangeBlock(g, first);
  const block: Block = { cells: [], spans: [] };
  const n = dir === 'down' ? H : W;
  for (let k = 0; k < n; k++) for (const sp of one.spans) block.spans.push(dir === 'down' ? { ...sp, row: k } : { ...sp, col: k });
  if (dir === 'down') for (let k = 0; k < H; k++) block.cells.push([...one.cells[0]!]);
  else for (let i = 0; i < H; i++) block.cells.push(Array.from({ length: W }, () => one.cells[i]![0]!));
  const out = writeBlock(g, r.top, r.left, block, { ...o, strict: true });
  return out.ok ? { ...out, ...minimal(g.table.text, out) } : out;
}

// ---------------------------------------------------------------- series

export interface SeriesContext {
  /** The decimal marker the cells say (`decimalOf`); default `.`. */
  decimal?: '.' | ',';
  /** A group separator for numbers whose seeds have none (the column's). */
  group?: string | null;
  /** The sign style for a number that turns negative when no seed has one. */
  sign?: SignStyle | null;
  /** The column is siunitx's or dcolumn's: a new minus is a plain `-`. */
  numeric?: boolean;
}

export type SeriesResult = { ok: true; texts: string[] } | { ok: false; why: string };

const TRAILING = /^([\s\S]*?)(\d+)(\D*)$/;

/** The `count` texts after `seeds` in their series (see the module's comment). */
export function continueSeries(seeds: readonly string[], count: number, ctx: SeriesContext = {}): SeriesResult {
  if (!seeds.length || count <= 0) return { ok: true, texts: [] };
  const readings = seeds.map((t) => readCell(t, { decimal: ctx.decimal ?? '.' }));
  if (readings.every((x) => x.kind === 'number')) {
    const nums = readings as NumberReading[];
    if (nums.some((x) => x.exponent || x.uncertainty)) return { ok: false, why: 'a series of numbers with exponents or uncertainties is not continued' };
    const values = nums.map(valueOf);
    const step = steady(values, seeds);
    if (typeof step === 'string') return { ok: false, why: step };
    const places = Math.max(0, ...nums.map((x) => (x.decimals ?? '').length));
    const template = nums[nums.length - 1]!;
    const group = nums.find((x) => x.group)?.group ?? ctx.group ?? null;
    const sign = nums.find((x) => x.sign?.char === '-')?.sign?.style ?? ctx.sign ?? null;
    const last = values[values.length - 1]!;
    const texts: string[] = [];
    for (let j = 1; j <= count; j++) texts.push(writeLike(template, addDec(last, mulInt(step, j)), places, { ...ctx, group, sign }));
    return { ok: true, texts };
  }
  const parts = seeds.map((t) => TRAILING.exec(t));
  if (parts.every((m) => m !== null) && parts.every((m) => m![1] === parts[0]![1] && m![3] === parts[0]![3])) {
    const ms = parts as RegExpExecArray[];
    const values = ms.map((m) => parseDec(m[2]!)!);
    const step = steady(values, seeds);
    if (typeof step === 'string') return { ok: false, why: step };
    const digits = ms[ms.length - 1]![2]!;
    const width = digits.length > 1 && digits.startsWith('0') ? digits.length : 0;
    const last = values[values.length - 1]!;
    const texts: string[] = [];
    for (let j = 1; j <= count; j++) {
      const v = addDec(last, mulInt(step, j));
      if (v.neg) return { ok: false, why: `the series ${seeds.join(', ')} would go below zero` };
      texts.push(`${ms[0]![1]}${formatDec(v).padStart(width, '0')}${ms[0]![3]}`);
    }
    return { ok: true, texts };
  }
  return { ok: true, texts: Array.from({ length: count }, (_, j) => seeds[j % seeds.length]!) };
}

/** The even step between values (1 for one value), or why there is none. */
function steady(values: readonly Dec[], seeds: readonly string[]): Dec | string {
  if (values.length === 1) return makeDec(false, '1', 0);
  const step = subDec(values[1]!, values[0]!);
  for (let i = 2; i < values.length; i++) if (compareDec(subDec(values[i]!, values[i - 1]!), step) !== 0) return `the numbers ${seeds.join(', ')} do not step evenly`;
  return step;
}

/** A value written as `n` writes its number (its parts' places in its text), to `places` decimals. */
function writeLike(n: NumberReading, v: Dec, places: number, ctx: SeriesContext): string {
  const digits = mantissaLike(withScale(absDec(v), places), n, { group: ctx.group ?? null, groupMin: 4, decimal: ctx.decimal ?? '.' });
  const reps: Replacement[] = [{ from: n.digits.from, to: n.digits.to, insert: digits }];
  const neg = v.neg && !isZero(v);
  const sg = n.sign;
  if (sg) {
    if (neg && sg.char === '+') reps.push({ from: sg.part.from, to: sg.part.to, insert: signText(sg.style, '-') });
    else if (!neg && sg.char === '-') {
      reps.push({ from: sg.part.from, to: sg.part.to, insert: '' });
      if (sg.close) reps.push({ from: sg.close.from, to: sg.close.to, insert: '' });
    }
  } else if (neg) {
    const style: SignStyle = n.math === 'whole' ? 'inmath' : (ctx.sign ?? (ctx.numeric ? 'ascii' : 'math'));
    if (style === 'paren') reps.push({ from: n.digits.from, to: n.digits.from, insert: '(' }, { from: n.digits.to, to: n.digits.to, insert: ')' });
    else reps.push({ from: n.digits.from, to: n.digits.from, insert: signText(style, '-') });
  }
  return applyLocal(n.text, reps);
}

export interface SeriesOptions extends ParseOptions, GridOptions {
  /** How many leading cells of each column (row) are the seeds; default its leading cells with text, never all of them. */
  seeds?: number;
}

/** The commonest of some strings, or null. */
const commonest = <T,>(xs: readonly T[]): T | null => {
  const n = new Map<T, number>();
  for (const x of xs) n.set(x, (n.get(x) ?? 0) + 1);
  let best: T | null = null;
  let k = 0;
  for (const [x, c] of n) if (c > k) [best, k] = [x, c];
  return best;
};

/** Continue each column (`down`) or row (`right`) of the range from its seeds. */
export function fillSeries(g: Grid, range: CellRange, dir: 'down' | 'right', o: SeriesOptions = {}): EditResult {
  const r = normalizeRange(range);
  const why = rangeRefusal(g, r);
  if (why) return refuse(why);
  if (rangeCells(g, r).some(isSpan)) return refuse('the range holds merged cells: a series fills single cells');
  const s = g.table.text;
  const writes: CellWrite[] = [];
  const lines = dir === 'down' ? r.right - r.left + 1 : r.bottom - r.top + 1;
  const length = dir === 'down' ? r.bottom - r.top + 1 : r.right - r.left + 1;
  for (let k = 0; k < lines; k++) {
    const at = (i: number): [number, number] => (dir === 'down' ? [r.top + i, r.left + k] : [r.top + k, r.left + i]);
    const texts = Array.from({ length }, (_, i) => slotText(g, ...at(i)) ?? '');
    let seeds = o.seeds ?? texts.findIndex((t) => t.trim() === '');
    if (seeds < 0) seeds = length - 1;
    seeds = Math.min(seeds, length - 1);
    if (seeds <= 0 || texts.slice(0, seeds).some((t) => t.trim() === '')) continue;
    // what the cells say: the column's for `down`, the seeds' for `right`
    const col = dir === 'down' ? r.left + k : -1;
    const context = col >= 0 ? g.rows.map((_, row) => slotText(g, row, col) ?? '') : texts.slice(0, seeds);
    const decimal = decimalOf(context);
    const readings = context.map((t) => readCell(t, { decimal })).filter((x): x is NumberReading => x.kind === 'number');
    const letter = (c: number): string => g.table.columns[c]?.entry.letter ?? '';
    const numeric = dir === 'down' ? /^[SsDd]$/.test(letter(col)) : false;
    const ctx: SeriesContext = { decimal, group: commonest(readings.flatMap((x) => (x.group ? [x.group] : []))), sign: commonest(readings.flatMap((x) => (x.sign?.char === '-' ? [x.sign.style] : []))), numeric };
    const next = continueSeries(texts.slice(0, seeds), length - seeds, ctx);
    if (!next.ok) return refuse(next.why);
    next.texts.forEach((t, i) => {
      const [row, c] = at(seeds + i);
      if (t !== texts[seeds + i]) writes.push({ row, col: c, text: t });
    });
  }
  if (!writes.length) return ok(s, []);
  const bad = writesProblem(g, writes);
  if (bad) return refuse(bad);
  return minimal(s, setCells(g, writes));
}
