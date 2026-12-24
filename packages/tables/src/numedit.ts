/**
 * Edits of a column's numbers (docs/25 §4, stage 6), each a list of replacements of a number's
 * parts, so that the rest of each cell keeps its bytes:
 *
 * - rounding to places, significant figures or the uncertainty's figures, written into the cells in
 *   each cell's own manner, or set as siunitx's options on an `S` column (`roundColumn`);
 * - one sign style across the column (`setSignStyle`), one uncertainty style (`setUncertaintyStyle`);
 * - a unit written in every cell moved into the header, and back (`unitToHeader`, `unitToCells`).
 *
 * In an `S` or D column, edits that change the numbers' widths refit the spec (`table-format`, or the
 * D column's places) so that alignment holds.
 */
import type { AnalyzeOptions, ColumnNumbers } from './columns.ts';
import { analyzeColumn, bodyNumbers, compactDigits, formatOf, formatText } from './columns.ts';
import { applyLocal, mantissaLike, okResult, overlapping, refusal, signReplacements, withPadding } from './cellwrite.ts';
import { boldNumber, dPlacesOfNumbers } from './dcolumn.ts';
import { makeDec } from './decimal.ts';
import type { Dec } from './decimal.ts';
import type { EditResult, Replacement } from './edit.ts';
import { gridOfText } from './edit.ts';
import { columnKindOf, rewriteNumber } from './forms.ts';
import type { Grid } from './grid.ts';
import { mannerOf } from './manner.ts';
import type { NumberReading, SignStyle } from './numbers.ts';
import type { RoundSpec } from './siunitx.ts';
import { roundNumber, setKeys, setSRounding } from './siunitx.ts';
import type { Span } from './scan.ts';

export interface NumberEditOptions extends AnalyzeOptions {
  /** Only these rows (a selection); default: every body row. */
  rows?: readonly number[];
}

export type NumbersResult = { ok: true; replacements: Replacement[]; notes: string[] } | { ok: false; why: string };

const done = (s: string, reps: Replacement[], notes: string[]): NumbersResult => {
  if (overlapping(reps)) return refusal('the edit would write overlapping changes (a bug: please report the table)');
  return { ok: true, replacements: okResult(s, reps).replacements, notes };
};

/** The body numbers an edit touches. */
function targets(a: ColumnNumbers, o: NumberEditOptions): Array<{ row: number; n: NumberReading; text: Span }> {
  return bodyNumbers(a)
    .filter((x) => !o.rows || o.rows.includes(x.row))
    .map((x) => ({ ...x, text: a.cells.find((c) => c.row === x.row)!.text! }));
}

/**
 * After cell edits, the replacement that refits an `S` column's `table-format` (when it has one) or a
 * D column's places (when they are `L.R` or `R`) to the numbers as edited. The spec comes before
 * every cell, so its place in the edited text is its place in the original.
 */
export function refitSpec(g: Grid, col: number, cellReps: readonly Replacement[], o: AnalyzeOptions = {}): Replacement[] {
  const s = g.table.text;
  const kind = columnKindOf(g.table, g.uncounted ? null : (g.table.columns[col] ?? null), o.types);
  if (kind.kind === 'text') return [];
  const after = applyLocal(s, cellReps);
  const g2 = gridOfText(after, o.types ? { types: new Map(o.types) } : {});
  const a = analyzeColumn(g2, col, o);
  const nums = bodyNumbers(a).map((x) => x.n);
  const f = formatOf(nums);
  if (!f) return [];
  const c = g.table.columns[col]!;
  if (kind.kind === 'S') {
    if (!kind.arg || kind.options.every((x) => x.key !== 'table-format') || c.repeats.length) return [];
    return setKeys(s, { arg: kind.arg.span, inner: kind.arg.inner, options: kind.options }, c.entry.core.from + 1, [['table-format', formatText(f)]]);
  }
  const arg = kind.viaType ? c.entry.args[0] : c.entry.args[2];
  if (!arg || kind.places.kind === 'centre') return [];
  const places = kind.places.kind === 'right' ? String(f.exponent ? kind.places.decimals : Math.max(f.decimals, 0)) : dPlacesOfNumbers(nums);
  return s.slice(arg.inner.from, arg.inner.to).trim() === places ? [] : [{ from: arg.inner.from, to: arg.inner.to, insert: places }];
}

// ------------------------------------------------------------------------------------ rounding

export interface RoundOptions extends NumberEditOptions {
  /** `text` writes the rounded numbers into the cells; `options` sets siunitx's rounding on an `S` column; `auto` (the default): options for an `S` column, text otherwise. */
  how?: 'text' | 'options' | 'auto';
}

/** The replacements that write a number rounded, in its own manner (marker, separators, leading zero, uncertainty style). */
export function roundedNumber(n: NumberReading, r: RoundSpec): Replacement[] {
  const x = roundNumber(n, r);
  const reps: Replacement[] = [];
  const digits = mantissaLike(x.mantissa, n);
  if (digits !== n.text.slice(n.digits.from, n.digits.to)) reps.push({ from: n.digits.from, to: n.digits.to, insert: digits });
  const u = n.uncertainty;
  if (u && x.uncertainty) {
    const vt = n.text.slice(u.valuePart.from, u.valuePart.to);
    const compact = u.style === 'compact' && !/[.,]/.test(vt);
    const out = compact ? compactDigits(x.uncertainty, Math.max(x.mantissa.scale, 0)) : mantissaLike(x.uncertainty, { marker: n.marker, group: null, integer: '0', decimals: '' });
    if (out !== vt) reps.push({ from: u.valuePart.from, to: u.valuePart.to, insert: out });
  }
  return reps;
}

/**
 * Round a column's numbers (or a selection's): written into the cells, each in its own manner, or as
 * siunitx's `round-mode` and `round-precision` on an `S` column (the cells keep their digits, so the
 * rounding can be changed or taken away). Rounding written into an `S` or D column refits its spec.
 */
export function roundColumn(g: Grid, col: number, r: RoundSpec, o: RoundOptions = {}): NumbersResult {
  if (!Number.isInteger(r.precision) || r.precision < (r.mode === 'places' ? -6 : 1) || r.precision > 20) return refusal('the precision is out of range');
  const a = analyzeColumn(g, col, o);
  const how = o.how === 'options' || ((o.how ?? 'auto') === 'auto' && a.kind.kind === 'S' && !o.rows) ? 'options' : 'text';
  if (how === 'options') {
    if (a.kind.kind !== 'S') return refusal('rounding as options needs an S column');
    if (o.rows) return refusal('siunitx rounds a whole column: a selection is rounded as text');
    const res = setSRounding(g, col, r, o);
    return res.ok ? { ok: true, replacements: res.replacements, notes: [`round-mode=${r.mode}, round-precision=${r.precision} on the S column; table-format=${res.format}`] } : res;
  }
  const s = g.table.text;
  const m = mannerOf(g);
  const reps: Replacement[] = [];
  let changed = 0;
  for (const t of targets(a, o)) {
    if (boldNumber(t.n) && a.kind.kind === 'D' && /\\mathbf/.test(s.slice(t.n.digits.from, t.n.digits.to))) continue;
    if (r.mode === 'uncertainty' && !t.n.uncertainty) continue;
    const cell = roundedNumber(t.n, r);
    if (cell.length) changed++;
    reps.push(...withPadding(g, t.row, t.text, cell, m));
  }
  if (!changed) return { ok: true, replacements: [], notes: ['nothing to round'] };
  reps.push(...refitSpec(g, col, reps, o));
  return done(s, reps, [`${changed} number${changed === 1 ? '' : 's'} rounded`]);
}

// ------------------------------------------------------------------------------------ signs and uncertainties

/**
 * One sign style for the column's numbers (or a selection's). In an `S` or D column the sign is
 * siunitx's or math's plain `-` (`ascii`); `paren` in an `S` column sets `bracket-negative-numbers`.
 * A number whose math holds other parts (`$-1.2\times 10^{5}$`) keeps its math, with a plain minus.
 */
export function setSignStyle(g: Grid, col: number, style: SignStyle, o: NumberEditOptions = {}): NumbersResult {
  const a = analyzeColumn(g, col, o);
  const s = g.table.text;
  const m = mannerOf(g);
  const reps: Replacement[] = [];
  const notes: string[] = [];
  const k = a.kind;
  if (k.kind !== 'text' && style !== 'ascii' && !(k.kind === 'S' && style === 'paren')) return refusal(k.kind === 'S' ? 'an S column takes a plain - (negatives in parentheses: bracket-negative-numbers)' : 'a D column takes a plain -, which math sets as a minus');
  let kept = 0;
  for (const t of targets(a, o)) {
    if (!t.n.sign) continue;
    let cell: Replacement[] | null;
    if (k.kind === 'S') cell = rewriteNumber(t.n, { kind: 'S' });
    else if (k.kind === 'D') cell = rewriteNumber(t.n, { kind: 'D', sep: k.input });
    else {
      cell = signReplacements(t.n, style);
      if (cell === null) {
        kept++;
        cell = t.n.sign.style === 'inmath' ? [] : signReplacements(t.n, 'inmath');
      }
    }
    if (cell?.length) reps.push(...withPadding(g, t.row, t.text, cell, m));
  }
  if (kept) notes.push(`${kept} number${kept === 1 ? '' : 's'} kept in math, with a plain minus, as other parts need it`);
  if (k.kind === 'S' && !o.rows) {
    const c = g.table.columns[col]!;
    if (!c.repeats.length) reps.push(...setKeys(s, { arg: k.arg?.span ?? null, inner: k.arg?.inner ?? null, options: k.options }, c.entry.core.from + 1, [['bracket-negative-numbers', style === 'paren' ? '' : null]]).map((r) => ({ ...r, insert: r.insert.replace(/bracket-negative-numbers=(?=$|[,\]])/, 'bracket-negative-numbers') })));
  }
  if (style === 'ascii' && k.kind === 'text') notes.push('a plain - in a text column prints a hyphen, not a minus');
  return done(s, reps, notes);
}

/**
 * One uncertainty style for the column: `compact` `1.23(4)` or `separate` `1.23 \pm 0.04`. In an
 * `S` column the cells are written alike and the printed style is set (`uncertainty-mode=separate`,
 * or `separate-uncertainty` with siunitx 2); a D column takes compact only.
 */
export function setUncertaintyStyle(g: Grid, col: number, style: 'compact' | 'separate', o: NumberEditOptions & { version?: 2 | 3 } = {}): NumbersResult {
  const a = analyzeColumn(g, col, o);
  const s = g.table.text;
  const m = mannerOf(g);
  const k = a.kind;
  if (k.kind === 'D' && style === 'separate') return refusal('a D column takes one number per cell: uncertainties are written compact');
  const reps: Replacement[] = [];
  let changed = 0;
  for (const t of targets(a, o)) {
    const n = t.n;
    const u = n.uncertainty;
    if (!u || u.style === style) continue;
    const cell: Replacement[] = [];
    if (style === 'compact') {
      const dec = Math.max((n.decimals ?? '').length, u.value.scale, 0);
      if (dec > (n.decimals ?? '').length) cell.push({ from: n.digits.from, to: n.digits.to, insert: mantissaLike(padTo(absOf(n), dec), n) });
      // the math toggle that opened `$\pm$` with the number's own: the number's math stays whole
      cell.push({ from: u.part.from, to: u.part.to, insert: `(${compactDigits(u.value, dec)})` });
    } else {
      const math = k.kind === 'text' && n.math !== 'whole';
      const value = mantissaLike(u.value, { marker: n.marker, group: null, integer: '0', decimals: '' });
      cell.push({ from: u.part.from, to: u.part.to, insert: math ? ` $\\pm$ ${value}` : ` \\pm ${value}` });
    }
    changed++;
    reps.push(...withPadding(g, t.row, t.text, cell, m));
  }
  const notes = [`${changed} uncertaint${changed === 1 ? 'y' : 'ies'} written ${style}`];
  if (k.kind === 'S' && !o.rows) {
    const c = g.table.columns[col]!;
    if (!c.repeats.length) {
      const v2 = (o.version ?? 3) === 2;
      const set: Array<[string, string | null]> = v2 ? [['separate-uncertainty', style === 'separate' ? 'true' : null], ['uncertainty-mode', null]] : [['uncertainty-mode', style === 'separate' ? 'separate' : null], ['separate-uncertainty', null]];
      reps.push(...setKeys(s, { arg: k.arg?.span ?? null, inner: k.arg?.inner ?? null, options: k.options }, c.entry.core.from + 1, set));
    }
  }
  if (k.kind !== 'text') reps.push(...refitSpec(g, col, reps.filter((r) => r.from >= g.table.body.from), o));
  return done(s, reps, notes);
}

const absOf = (n: NumberReading): Dec => ({ ...n.mantissa, neg: false });

/** A value written with at least `dec` decimals. */
function padTo(d: Dec, dec: number): Dec {
  if (d.scale >= dec) return d;
  return makeDec(false, d.digits === '0' ? '0' : d.digits + '0'.repeat(dec - d.scale), dec);
}

// ------------------------------------------------------------------------------------ units

export interface UnitMove {
  /** The unit as the header writes it (`\unit{cm}`, `cm`, `\%`). */
  unit: string;
  /** How the header holds it. */
  style: 'slash' | 'paren';
  /** The separator the cells wrote between number and unit. */
  sep: string;
}

/** The header cell of a column that names it: the header row nearest the body with text in that column. */
function headerCell(a: ColumnNumbers): { row: number; inner: Span } | null {
  for (let i = a.cells.length - 1; i >= 0; i--) {
    const c = a.cells[i]!;
    if (c.role !== 'header' || !c.text || !c.cell) continue;
    const mc = c.cell.cell.multicolumn;
    if (mc) {
      if (mc.n !== 1) continue;
      return { row: c.row, inner: mc.body.inner };
    }
    if (c.kind === 'empty') continue;
    const r = c.reading;
    if (r && (r.kind === 'text' || r.kind === 'missing' || r.kind === 'number') && r.braced) return { row: c.row, inner: { from: c.text.from + 1, to: c.text.to - 1 } };
    return { row: c.row, inner: c.text };
  }
  return null;
}

/**
 * Move the unit every body number of the column writes (`1.2\,cm`, `12.5\%`, `\qty{3}{\metre}`,
 * `\$12`) into the column's header: `Length / \unit{cm}` (`slash`, the SI brochure's and ISO 80000's
 * quantity / unit, recommended) or `Length (\unit{cm})` (`paren`). `macro` writes a plain unit with
 * siunitx's `\unit` (v3) or `\si` (v2); null keeps it as the cells write it.
 */
export function unitToHeader(g: Grid, col: number, o: AnalyzeOptions & { style?: 'slash' | 'paren'; macro?: 'unit' | 'si' | null } = {}): NumbersResult & { move?: UnitMove } {
  const a = analyzeColumn(g, col, o);
  const s = g.table.text;
  const nums = bodyNumbers(a);
  if (!nums.length) return refusal('the column has no numbers');
  const style = o.style ?? 'slash';
  const key = (n: NumberReading): string | null => (n.suffix ? (n.suffix.macro ? `m:${n.suffix.unit}` : `t:${n.suffix.text.replace(/^\{(.*)\}$/s, '$1').replace(/^\\mbox\{(.*)\}$/s, '$1').replace(/^(\\,|\s|~)+/, '')}`) : n.prefix ? `p:${n.prefix.text.trim()}` : null);
  const keys = nums.map((x) => key(x.n));
  if (keys.some((k) => k === null) || new Set(keys).size !== 1) return refusal('the numbers do not all write the same unit');
  const first = nums[0]!.n;
  const h = headerCell(a);
  if (!h) return refusal('the column has no header cell to hold the unit');
  let unit: string;
  if (first.suffix?.macro) unit = `${first.suffix.macro === 'SI' || first.suffix.macro === 'si' ? '\\si' : '\\unit'}{${first.suffix.unit}}`;
  else if (first.suffix) {
    unit = keys[0]!.slice(2);
    if (o.macro && first.suffix.kind === 'unit') unit = `\\${o.macro}{${unit}}`;
  } else unit = first.prefix!.text.trim().replace(/\\,$/, '');
  const m = mannerOf(g);
  const reps: Replacement[] = [];
  for (const x of nums) {
    const n = x.n;
    const text = a.cells.find((c) => c.row === x.row)!.text!;
    const cell: Replacement[] = [];
    if (n.suffix?.macro === 'qty' || n.suffix?.macro === 'SI') {
      // `\qty{3}{\metre}` → `3`: the command, its number argument's braces and the unit argument go
      const w = n.wrappers.find((w) => w.name === '\\qty' || w.name === '\\SI')!;
      cell.push({ from: w.open.from, to: w.open.to, insert: '' }, { from: w.close.from, to: n.suffix.part.to, insert: '' });
    } else if (n.suffix) cell.push({ from: n.suffix.part.from, to: n.suffix.part.to, insert: '' });
    else cell.push({ from: n.prefix!.part.from, to: n.prefix!.part.to, insert: '' });
    reps.push(...withPadding(g, x.row, text, cell, m));
  }
  const headText = s.slice(h.inner.from, h.inner.to);
  const end = h.inner.from + headText.trimEnd().length;
  reps.push({ from: end, to: end, insert: style === 'slash' ? ` / ${unit}` : ` (${unit})` });
  reps.push(...refitSpec(g, col, reps, o));
  return { ...done(s, reps, [`${unit} moved into the header`]), move: { unit, style, sep: first.suffix?.sep ?? '' } };
}

/**
 * The unit in a column's header (`Length / cm`, `Length (\unit{cm})`, `Length [cm]`) written after
 * every body number instead, with `sep` between them (`\,` by default; none for `\%`). In an `S`
 * column the unit is braced, as siunitx needs text after a number; in a D column it is put in `\mbox`.
 */
export function unitToCells(g: Grid, col: number, o: AnalyzeOptions & { sep?: string } = {}): NumbersResult & { move?: UnitMove } {
  const a = analyzeColumn(g, col, o);
  const s = g.table.text;
  const h = headerCell(a);
  if (!h) return refusal('the column has no header cell');
  const head = s.slice(h.inner.from, h.inner.to);
  const mm = /(\s*\/\s*([^/]+?)|\s*\(([^()]+)\)|\s*\[([^[\]]+)\])\s*$/.exec(head);
  if (!mm) return refusal('the header names no unit (as quantity / unit, or in parentheses or brackets)');
  const unit = (mm[2] ?? mm[3] ?? mm[4])!.trim();
  const style: UnitMove['style'] = mm[2] ? 'slash' : 'paren';
  const nums = bodyNumbers(a);
  if (!nums.length) return refusal('the column has no numbers');
  if (nums.some((x) => x.n.suffix || x.n.prefix)) return refusal('the numbers already write a unit');
  const currency = /^(\\\$|\\euro|\\pounds|\\textdollar|\\texteuro|\\textsterling|\\yen|\$|€|£|¥)$/.test(unit);
  const sep = o.sep ?? (unit === '\\%' || currency ? '' : '\\,');
  const m = mannerOf(g);
  const reps: Replacement[] = [];
  const k = a.kind.kind;
  for (const x of nums) {
    const n = x.n;
    const text = a.cells.find((c) => c.row === x.row)!.text!;
    const core = { from: Math.min(n.sign?.part.from ?? Infinity, n.digits.from, n.comparator?.part.from ?? Infinity), to: Math.max(n.digits.to, n.uncertainty?.part.to ?? 0, n.exponent?.part.to ?? 0, n.sign?.close?.to ?? 0) };
    const lastToggle = n.math === 'whole' ? n.toggles[n.toggles.length - 1]! : null;
    const at = lastToggle && lastToggle.from >= core.to ? lastToggle.to : core.to;
    let cell: Replacement;
    if (currency) cell = { from: core.from, to: core.from, insert: unit };
    else if (k === 'S') cell = { from: at, to: at, insert: sep || unit === '\\%' ? `{${sep}${unit}}` : unit };
    else if (k === 'D') cell = { from: at, to: at, insert: unit === '\\%' ? unit : `\\mbox{${sep}${unit}}` };
    else cell = { from: at, to: at, insert: `${sep}${unit}` };
    if (currency && k === 'D') cell.insert = `\\mbox{${unit}}`;
    reps.push(...withPadding(g, x.row, text, [cell], m));
  }
  reps.push({ from: h.inner.from + mm.index, to: h.inner.from + mm.index + mm[0].length, insert: '' });
  reps.push(...refitSpec(g, col, reps, o));
  return { ...done(s, reps, [`${unit} written after every number`]), move: { unit, style, sep } };
}
