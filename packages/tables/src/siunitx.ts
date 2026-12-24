/**
 * siunitx in tables (docs/25 §4, stage 6): what the document loads and which command names it uses,
 * the options of an `S` column (`S[table-format=3.2, round-mode=places]`) changed in place, the
 * `table-format` fitted to the data, and rounding set as siunitx's options.
 *
 * TeX Live 2024 and 2025 have siunitx version 3 (3.3.12, 3.4.14); version 2's names (`\SI`, `\si`,
 * `separate-uncertainty`) still work in it, and `\usepackage{siunitx}[=v2]` loads version 2.
 * TeXforge's built-in tree has no siunitx: a feature that writes it must check the document's tree.
 */
import type { Dec } from './decimal.ts';
import { absDec, isZero, leadingPlace, makeDec, partsOf, roundFigures, roundPlaces } from './decimal.ts';
import type { Half } from './decimal.ts';
import type { AnalyzeOptions, TableFormat } from './columns.ts';
import { analyzeColumn, bodyNumbers, compactDigits, formatOf, formatText } from './columns.ts';
import type { EditResult, Replacement } from './edit.ts';
import { columnKindOf, keyvals } from './forms.ts';
import type { KeyVal } from './forms.ts';
import type { Grid } from './grid.ts';
import type { NumberReading } from './numbers.ts';
import type { Span } from './scan.ts';
import { okResult, refusal } from './cellwrite.ts';

/** What a document says about siunitx: loaded or not, version 2 or 3, and the names its text uses. */
export interface SiunitxUse {
  loaded: boolean;
  version: 2 | 3;
  /** `v2` when the text uses `\SI`/`\si` and not `\qty`/`\unit`; else `v3`. */
  names: 'v2' | 'v3';
}

export function siunitxIn(doc: string): SiunitxUse {
  const load = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{[^}]*\bsiunitx\b[^}]*\}(\s*\[\s*=\s*v2\s*\])?/.exec(doc);
  const v3names = /\\(?:qty|unit|qtyrange|qtylist|qtyproduct)\s*[{[]/.test(doc);
  const v2names = /\\(?:SI|si|SIrange|SIlist)\s*[{[]/.test(doc);
  return { loaded: load !== null, version: load?.[1] ? 2 : 3, names: v2names && !v3names ? 'v2' : 'v3' };
}

/** An option list's place: its `[…]` and inside (null when the column has none), and its pairs. */
export interface KeyValsAt {
  arg: Span | null;
  inner: Span | null;
  options: KeyVal[];
}

/** The spec column of `col` and its `S` options, or why not. */
function sColumn(g: Grid, col: number): { kv: KeyValsAt; core: Span } | string {
  if (g.uncounted || g.table.begin === null) return 'the column spec cannot be counted';
  const c = g.table.columns[col];
  if (!c) return `no column ${col + 1}`;
  const k = columnKindOf(g.table, c);
  if (k.kind !== 'S') return 'not an S column';
  if (c.repeats.length) return 'an S column inside *{n}{…}: its options are shared by every copy';
  return { kv: { arg: k.arg ? k.arg.span : null, inner: k.arg ? k.arg.inner : null, options: k.options }, core: c.entry.core };
}

/**
 * Replacements that set keys of an option list in place: a key present gets its new value (null
 * removes the pair and its comma), a key absent is appended in the list's manner (`, ` or `,`,
 * `=` or ` = `). An empty list loses its brackets; a column without one gets `[…]` at `at`.
 */
export function setKeys(s: string, kv: KeyValsAt, at: number, set: ReadonlyArray<readonly [string, string | null]>): Replacement[] {
  const reps: Replacement[] = [];
  const opts = kv.options;
  const removed = new Set<KeyVal>();
  const add: Array<[string, string]> = [];
  for (const [key, value] of set) {
    const have = opts.filter((o) => o.key === key);
    if (!have.length) {
      if (value !== null && !add.some(([k]) => k === key)) add.push([key, value]);
      continue;
    }
    const last = have[have.length - 1]!;
    for (const o of have) if (o !== last || value === null) removed.add(o);
    if (value !== null && last.value !== value) {
      if (last.valueSpan) reps.push({ from: last.valueSpan.from, to: last.valueSpan.to, insert: value });
      else reps.push({ from: last.span.from, to: last.span.to, insert: `${key}=${value}` });
    }
  }
  const kept = opts.filter((o) => !removed.has(o));
  const sep = opts.length >= 2 && !/,\s/.test(s.slice(opts[0]!.span.to, opts[1]!.span.from)) ? ',' : ', ';
  const eq = opts.some((o) => o.valueSpan && /\s=\s/.test(s.slice(o.span.from, o.valueSpan.to))) ? ' = ' : '=';
  if (kv.inner && kv.arg && kept.length === 0 && add.length === 0) return removed.size ? [{ from: kv.arg.from, to: kv.arg.to, insert: '' }] : [];
  // removals: each pair with the comma before it (the first kept pair loses the comma after a removed first pair)
  const firstKept = kept[0];
  for (const o of removed) {
    const i = opts.indexOf(o);
    if (firstKept && opts.indexOf(firstKept) > i) reps.push({ from: o.span.from, to: opts[i + 1]!.span.from, insert: '' });
    else reps.push({ from: opts[i - 1]!.span.to, to: o.span.to, insert: '' });
  }
  if (add.length) {
    const text = add.map(([k, v]) => `${k}${eq}${v}`).join(sep);
    if (!kv.inner) reps.push({ from: at, to: at, insert: `[${text}]` });
    else if (opts.length === 0) reps.push({ from: kv.inner.from, to: kv.inner.to, insert: text });
    else if (kept.length === 0) {
      // every pair replaced by the new ones: they take the first pair's place
      reps.push({ from: opts[0]!.span.from, to: opts[0]!.span.from, insert: text });
    } else {
      const last = kept[kept.length - 1]!;
      reps.push({ from: last.span.to, to: last.span.to, insert: `${sep}${text}` });
    }
  }
  return mergeTouching(reps);
}

/** Removals that overlap or touch an insertion at the same place are merged, so that none overlap. */
function mergeTouching(reps: Replacement[]): Replacement[] {
  const s = [...reps].sort((a, b) => a.from - b.from || a.to - b.to);
  const out: Replacement[] = [];
  for (const r of s) {
    const last = out[out.length - 1];
    if (last && (r.from < last.to || (r.from === last.to && (r.from === r.to || last.from === last.to)))) {
      last.to = Math.max(last.to, r.to);
      last.insert += r.insert;
    } else out.push({ ...r });
  }
  return out;
}

/** Set (or with null, remove) options of the `S` column `col`, keeping the others and their manner. */
export function setSOptions(g: Grid, col: number, set: ReadonlyArray<readonly [string, string | null]> | Readonly<Record<string, string | null>>): EditResult {
  const sc = sColumn(g, col);
  if (typeof sc === 'string') return refusal(sc);
  const list: ReadonlyArray<readonly [string, string | null]> = Array.isArray(set) ? set : Object.entries(set);
  const s = g.table.text;
  return okResult(s, setKeys(s, sc.kv, sc.core.from + 1, list));
}

/** The `table-format` the column's numbers need, written into its `S[…]`. */
export function fitTableFormat(g: Grid, col: number, o: AnalyzeOptions = {}): EditResult & { format?: string } {
  const a = analyzeColumn(g, col, o);
  if (a.kind.kind !== 'S') return refusal('not an S column');
  if (!a.format) return refusal('the column has no numbers');
  const f = formatText(a.format);
  const r = setSOptions(g, col, [['table-format', f]]);
  return r.ok ? { ...r, format: f } : r;
}

// ------------------------------------------------------------------------------------ rounding

/** How to round: to `precision` decimals (`places`), significant figures (`figures`), or the uncertainty's figures with the value to match (`uncertainty`). */
export interface RoundSpec {
  mode: 'places' | 'figures' | 'uncertainty';
  precision: number;
  /** Half away from zero (`up`, siunitx's default) or to even. */
  half?: Half;
  /** Pad with zeros to the precision (siunitx's `round-pad`, true by default). */
  pad?: boolean;
}

/** A number's mantissa (its magnitude) and uncertainty rounded as siunitx rounds them. */
export function roundNumber(n: NumberReading, r: RoundSpec): { mantissa: Dec; uncertainty: Dec | null } {
  const half = r.half ?? 'up';
  const m = absDec(n.mantissa);
  const u = n.uncertainty?.value ?? null;
  const pad = r.pad ?? true;
  const decimals = (n.decimals ?? '').length;
  if (r.mode === 'uncertainty') {
    if (!u || isZero(u)) return { mantissa: m, uncertainty: u };
    const places = r.precision - 1 - leadingPlace(u)!;
    return { mantissa: roundPlaces(m, places, half), uncertainty: roundPlaces(u, places, half) };
  }
  let out: Dec;
  if (r.mode === 'places') out = roundPlaces(m, pad ? r.precision : Math.min(r.precision, decimals), half);
  else {
    out = roundFigures(m, r.precision, half);
    // without padding, zeros the rounding only appended go
    if (!pad && out.scale > decimals && !isZero(m)) out = makeDec(false, out.digits.slice(0, out.digits.length - (out.scale - decimals)), decimals);
  }
  return { mantissa: out, uncertainty: u ? roundPlaces(u, out.scale, half) : null };
}

/** The table-format a column would need once rounded. */
export function roundedFormat(nums: readonly NumberReading[], r: RoundSpec): TableFormat | null {
  const f = formatOf(nums);
  if (!f) return null;
  let integer = 1;
  let decimals = 0;
  let uncertainty = 0;
  for (const n of nums) {
    const x = roundNumber(n, r);
    integer = Math.max(integer, partsOf(x.mantissa).integer.replace(/^0+(?=\d)/, '').length);
    decimals = Math.max(decimals, Math.max(x.mantissa.scale, 0));
    if (x.uncertainty) uncertainty = Math.max(uncertainty, compactDigits(x.uncertainty, Math.max(x.mantissa.scale, 0)).length);
  }
  return { ...f, integer, decimals, uncertainty };
}

/**
 * Rounding as siunitx's options on the `S` column: `round-mode`, `round-precision` (with
 * `round-half=even` and `round-pad=false` when asked), and `table-format` fitted to the rounded
 * numbers. Null takes the rounding away and fits `table-format` to the numbers as written.
 */
export function setSRounding(g: Grid, col: number, r: RoundSpec | null, o: AnalyzeOptions = {}): EditResult & { format?: string } {
  const a = analyzeColumn(g, col, o);
  if (a.kind.kind !== 'S') return refusal('not an S column');
  const nums = bodyNumbers(a).map((x) => x.n);
  if (!nums.length) return refusal('the column has no numbers');
  const f = formatText(r === null ? formatOf(nums)! : roundedFormat(nums, r)!);
  const set: Array<[string, string | null]> = r === null
    ? [['table-format', f], ['round-mode', null], ['round-precision', null], ['round-half', null], ['round-pad', null]]
    : [['table-format', f], ['round-mode', r.mode], ['round-precision', String(r.precision)], ['round-half', r.half === 'even' ? 'even' : null], ['round-pad', r.pad === false ? 'false' : null]];
  const res = setSOptions(g, col, set);
  return res.ok ? { ...res, format: f } : res;
}

export { keyvals };
