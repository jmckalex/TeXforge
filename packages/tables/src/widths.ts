/**
 * Column widths (docs/25 stage 7): what a column's spec entry says about its width and alignment,
 * a width set (by dragging in the window, or typed), tabularx's shares of the line, and the widths
 * TeX gave the columns, read from SyncTeX so that a drag starts from the real width.
 *
 * - **A fixed width** is a paragraph column: `p{w}` (or `m{w}`, `b{w}` for the vertical alignment),
 *   its horizontal alignment kept by array's `>{\raggedright\arraybackslash}` (as stage 2's
 *   paragraph columns are written); array's `w{l}{w}` and an existing `p{…}` keep their form and get
 *   the new width. `null` takes the width away: a column made ragged here goes back to `l`, `c` or `r`.
 * - **tabularx's X columns** share what the line leaves: `>{\hsize=1.2\hsize}X`, the factors summing
 *   to the number of X columns, as tabularx's manual requires (`setXShares`).
 * - **tblr** writes `Q[l,wd=3cm]`, changes a `wd=` or a `p{…}`'s width, and keeps `X[2]` coefficients.
 * - **Measured widths** (`measureColumns`): each column's cell box in the alignment SyncTeX recorded
 *   (TeX sets every cell of a column to the column's width), less the `\tabcolsep` on either side
 *   that no `@{…}` replaces; a paragraph column's paragraph box is its width exactly.
 */
import type { EditResult, Replacement } from './edit.ts';
import { ok, refuse, withPackages } from './edit.ts';
import type { Grid } from './grid.ts';
import { boundaryTexts } from './merge.ts';
import type { Table } from './parse.ts';
import type { SpecColumn, SpecEntry } from './spec.ts';
import type { Alignment, SyncBox } from './sync.ts';
import { predictShape } from './sync.ts';
import { readKeys } from './tblr-spec.ts';
import type { PaperMetrics, Unit } from './units.ts';
import { DEFAULT_METRICS, formatLength, parseLength, ptOf } from './units.ts';

type ColumnEntry = Extract<SpecEntry, { kind: 'column' }>;
export type HAlign = 'l' | 'c' | 'r' | 'j';

/** What a column's spec entry says. */
export interface ColumnInfo {
  col: number;
  letter: string;
  /** `simple` (l c r), `para` (p m b, tblr's t h f), `X` (tabularx's, tblr's), `tabulary` (L C R J), `fixed` (array's w W), `Q` (tblr), `other`. */
  kind: 'simple' | 'para' | 'X' | 'tabulary' | 'fixed' | 'Q' | 'other';
  halign: HAlign | null;
  /** p, m, b (tblr: t, m, b, h, f, p). */
  valign: string | null;
  /** The width as written (`3cm`), or null. */
  width: string | null;
  /** tabularx's `\hsize` factor or tblr's X coefficient (1 when none is written). */
  share: number;
  /** Whether the column's `>{…}` writes the alignment with `\arraybackslash` (or has none). */
  backslash: boolean;
}

export const RAGGED = /\\(?:raggedright|raggedleft|centering|RaggedRight|RaggedLeft|Centering)(?![A-Za-z@])\s*(?:\\arraybackslash(?![A-Za-z@]))?\s*/;
export const HSIZE = /\\hsize\s*=\s*([0-9]*\.?[0-9]+)\s*\\hsize(?![A-Za-z@])\s*/;
export const COMMAND: Record<'l' | 'c' | 'r', string> = { l: '\\raggedright', c: '\\centering', r: '\\raggedleft' };
const TABULARY: Record<string, HAlign> = { L: 'l', C: 'c', R: 'r', J: 'j' };

/** The alignment a `>{…}` writes, and whether with `\arraybackslash`. */
function raggedOf(s: string, e: ColumnEntry): { halign: 'l' | 'c' | 'r'; backslash: boolean } | null {
  for (const p of e.pre) {
    const t = s.slice(p.inner.from, p.inner.to);
    const m = RAGGED.exec(t);
    if (!m) continue;
    const backslash = /arraybackslash/.test(m[0]);
    if (/raggedright|RaggedRight/.test(m[0])) return { halign: 'l', backslash };
    if (/centering|Centering/.test(m[0])) return { halign: 'c', backslash };
    return { halign: 'r', backslash };
  }
  return null;
}

/** tblr's `Q[…]`/`X[…]` options: halign, valign, wd, the X coefficient. */
function tblrOptions(s: string, e: ColumnEntry): { halign: HAlign | null; valign: string | null; wd: string | null; co: number | null } {
  const opt = e.args.find((a) => s[a.span.from] === '[');
  const out = { halign: null as HAlign | null, valign: null as string | null, wd: null as string | null, co: null as number | null };
  if (!opt) return out;
  for (const k of readKeys(s, opt.inner)) {
    const v = k.value ? s.slice(k.value.from, k.value.to).trim() : null;
    if (v === null && /^[lcrj]$/.test(k.name)) out.halign = k.name as HAlign;
    else if (v === null && /^[tmbhfp]$/.test(k.name)) out.valign = k.name;
    else if (v === null && /^-?\d*\.?\d+$/.test(k.name)) out.co = Number(k.name);
    else if (k.name === 'halign' && v) out.halign = v as HAlign;
    else if (k.name === 'valign' && v) out.valign = v;
    else if (k.name === 'wd' && v) out.wd = v;
    else if (k.name === 'co' && v) out.co = Number(v);
    else if (v === null && parseLength(k.name) !== null) out.wd = k.name;
  }
  return out;
}

/** What column `col` of the table's spec says. */
export function columnInfo(t: Table, col: number): ColumnInfo | null {
  const c = t.columns[col];
  if (!c) return null;
  const s = t.text;
  const e = c.entry;
  const tblr = t.tblr !== undefined;
  const arg0 = e.args[0] && s[e.args[0].span.from] === '{' ? s.slice(e.args[0].inner.from, e.args[0].inner.to) : null;
  const rag = raggedOf(s, e);
  const base = { col, letter: e.letter, halign: rag?.halign ?? null, valign: null, width: null, share: 1, backslash: rag ? rag.backslash : true } as ColumnInfo;
  if (!e.known) return { ...base, kind: 'other' };
  if (tblr && (e.letter === 'Q' || e.letter === 'X')) {
    const o = tblrOptions(s, e);
    return { ...base, kind: e.letter === 'X' ? 'X' : 'Q', halign: o.halign ?? base.halign, valign: o.valign, width: o.wd, share: o.co ?? 1 };
  }
  if (/^[lcr]$/.test(e.letter) || (tblr && e.letter === 'j')) return { ...base, kind: 'simple', halign: e.letter as HAlign };
  if ('pmb'.includes(e.letter) || (tblr && 'thf'.includes(e.letter))) return { ...base, kind: 'para', valign: e.letter, width: arg0, halign: base.halign ?? (tblr ? 'j' : 'j') };
  if (e.letter === 'X' && (t.env === 'tabularx' || t.env === 'xltabular')) {
    let share = 1;
    for (const p of e.pre) {
      const m = HSIZE.exec(s.slice(p.inner.from, p.inner.to));
      if (m) share = Number(m[1]);
    }
    return { ...base, kind: 'X', halign: base.halign ?? 'j', valign: 'p', share };
  }
  if (TABULARY[e.letter] && t.env === 'tabulary') return { ...base, kind: 'tabulary', halign: TABULARY[e.letter]! };
  if ((e.letter === 'w' || e.letter === 'W') && e.args.length === 2) {
    const a = s.slice(e.args[0]!.inner.from, e.args[0]!.inner.to).trim();
    return { ...base, kind: 'fixed', halign: /^[lcr]$/.test(a) ? (a as HAlign) : null, width: s.slice(e.args[1]!.inner.from, e.args[1]!.inner.to) };
  }
  return { ...base, kind: 'other' };
}

/** The `>{…}` groups of an entry as written, with the alignment command taken out (a group left empty goes). */
export function preWithout(s: string, e: ColumnEntry, re: RegExp): string {
  return e.pre
    .map((p) => {
      const inner = s.slice(p.inner.from, p.inner.to).replace(re, '');
      return inner.trim() === '' ? '' : `>{${inner}}`;
    })
    .join('');
}

/** An entry's text in place of a column inside `*{n}{…}`: the repeat opened round it (copies of two or more kept as repeats). */
function opened(s: string, target: SpecColumn, insert: string): string | null {
  const R = target.repeats[0]!;
  if (target.repeats.length > 1 || R.entry.count === null || R.entry.entries.filter((x) => x.kind !== 'trivia').length !== 1) return null;
  const unit = s.slice(R.entry.body.inner.from, R.entry.body.inner.to);
  const rep = (k: number): string => (k === 0 ? '' : k === 1 ? unit : `*{${k}}{${unit}}`);
  return `${rep(R.copy)}${insert}${rep(R.entry.count - R.copy - 1)}`;
}

/** The replacement that writes column `col`'s entry as `next` (a repeat opened round it). */
export function entryReplacement(t: Table, col: number, next: string): Replacement | string {
  const c = t.columns[col]!;
  const e = c.entry;
  if (!c.repeats.length) return { from: e.span.from, to: e.span.to, insert: next };
  if (next === t.text.slice(e.span.from, e.span.to)) return { from: e.span.from, to: e.span.from, insert: '' };
  const text = opened(t.text, c, next);
  if (text === null) return 'a column inside a nested *{…}{…} or a repeat of several columns';
  const R = c.repeats[0]!.entry;
  return { from: R.span.from, to: R.span.to, insert: text };
}

/** Why a column's width may not be set, or null. */
function widthRefusal(g: Grid, col: number): string | null {
  if (g.table.begin === null) return 'not a table environment';
  if (g.uncounted) return 'the column spec cannot be counted';
  if (!g.table.columns[col]) return g.table.tblr && !g.table.tblr.colspec ? 'the tblr table has no colspec: its widths are column keys (a later stage)' : `no column ${col + 1}`;
  if (g.table.columns[col]!.entry.columns !== 1) return 'a column type of several columns';
  return null;
}

export interface WidthOptions {
  /** The vertical alignment of a new paragraph column: `p` (top, the default), `m` (middle, array's), `b` (bottom). */
  valign?: 'p' | 'm' | 'b';
}

/**
 * Set column `col`'s width (`3cm`, `0.3\linewidth`: TeX's text), or take it away (null). An `l`, `c`
 * or `r` column becomes `p{w}` with its alignment kept by `>{\raggedright\arraybackslash}` (array);
 * a paragraph column gets the new width; array's `w{l}{w}` its width; tabulary's L, C, R, J a
 * paragraph column of that width. In tabularx an X column becomes a paragraph column too (the other
 * X columns take what is left); its shares are `setXShares`'s.
 */
export function setColumnWidth(g: Grid, col: number, width: string | null, o: WidthOptions = {}): EditResult {
  const why = widthRefusal(g, col);
  if (why) return refuse(why);
  const t = g.table;
  const s = t.text;
  if (t.tblr) return tblrWidth(g, col, width);
  const e = t.columns[col]!.entry;
  const info = columnInfo(t, col)!;
  const text = s.slice(e.span.from, e.span.to);
  const post = s.slice(e.core.to, e.span.to);
  let next: string;
  let needsArray = false;
  if (width === null) {
    if (info.kind === 'para' || info.kind === 'fixed') {
      const a = info.halign && info.halign !== 'j' ? info.halign : 'l';
      next = `${preWithout(s, e, RAGGED)}${a}${post}`;
    } else return ok(s, []);
  } else {
    const w = width.trim();
    if (!w) return refuse('a paragraph column needs a width');
    const v = o.valign ?? (info.kind === 'para' && 'mb'.includes(info.valign ?? '') ? (info.valign as 'm' | 'b') : 'p');
    if (info.kind === 'para') {
      const arg = e.args[0]!;
      const letter = o.valign && o.valign !== e.letter ? o.valign : e.letter;
      next = `${s.slice(e.span.from, e.core.from)}${letter}${s.slice(e.core.from + 1, arg.inner.from)}${w}${s.slice(arg.inner.to, e.span.to)}`;
      needsArray = letter !== 'p';
    } else if (info.kind === 'fixed') {
      const arg = e.args[1]!;
      next = `${s.slice(e.span.from, arg.inner.from)}${w}${s.slice(arg.inner.to, e.span.to)}`;
    } else if (info.kind === 'simple' || info.kind === 'tabulary' || info.kind === 'X') {
      if (info.kind === 'X' && t.columns.filter((c) => c.entry.letter === 'X').length === 1) return refuse("tabularx's only X column: give the table another, or convert it to tabular");
      const a = info.halign ?? 'j';
      const rest = preWithout(s, e, new RegExp(`${RAGGED.source}|${HSIZE.source}`, 'g'));
      const lead = a === 'j' ? '' : `>{${COMMAND[a]}${info.backslash ? '\\arraybackslash' : ''}}`;
      next = `${lead}${rest}${v}{${w}}${post}`;
      needsArray = lead !== '' || v !== 'p' || rest !== '';
    } else return refuse(e.letter === 'S' || e.letter === 's' ? "an S column's width is siunitx's table-format" : `a ${e.letter} column's width cannot be set here`);
  }
  if (next === text) return ok(s, []);
  const rep = entryReplacement(t, col, next);
  if (typeof rep === 'string') return refuse(rep);
  return withPackages(ok(s, [rep]), needsArray ? ['array'] : []);
}

/** tblr: `Q[a,wd=w]`, a `wd=` or a `p{…}`'s width changed; null takes a `wd` away (`Q[l,wd=…]` goes back to `l`). */
function tblrWidth(g: Grid, col: number, width: string | null): EditResult {
  const t = g.table;
  const s = t.text;
  const e = t.columns[col]!.entry;
  const info = columnInfo(t, col)!;
  const opt = e.args.find((a) => s[a.span.from] === '[');
  const rep = (next: string): EditResult => {
    const r = entryReplacement(t, col, next);
    return typeof r === 'string' ? refuse(r) : ok(s, [r]);
  };
  if (info.kind === 'para') {
    const arg = e.args[0]!;
    if (width === null) return rep(info.halign && info.halign !== 'j' ? info.halign : 'l');
    return ok(s, [{ from: arg.inner.from, to: arg.inner.to, insert: width }]);
  }
  if (info.kind === 'simple') return width === null ? ok(s, []) : rep(`Q[${info.halign},wd=${width}]`);
  if (info.kind === 'Q' || info.kind === 'X') {
    const keys = opt ? readKeys(s, opt.inner) : [];
    const wd = keys.find((k) => k.name === 'wd');
    if (width === null) {
      if (!wd) return ok(s, []);
      if (keys.length === 2 && info.halign && keys.some((k) => k.name === info.halign && k.value === null)) return rep(info.halign);
      const i = keys.indexOf(wd);
      return ok(s, [i > 0 ? { from: keys[i - 1]!.span.to, to: wd.span.to, insert: '' } : { from: wd.span.from, to: keys[1] ? keys[1].span.from : wd.span.to, insert: '' }]);
    }
    if (info.kind === 'X') return rep(`Q[${info.halign && info.halign !== 'j' ? `${info.halign},` : ''}wd=${width}]`);
    if (wd && wd.value) return ok(s, [{ from: wd.value.from, to: wd.value.to, insert: width }]);
    if (!opt) return ok(s, [{ from: e.core.from + 1, to: e.core.from + 1, insert: `[wd=${width}]` }]);
    return ok(s, [keys.length ? { from: keys[keys.length - 1]!.span.to, to: keys[keys.length - 1]!.span.to, insert: `,wd=${width}` } : { from: opt.inner.from, to: opt.inner.to, insert: `wd=${width}` }]);
  }
  return refuse(`a ${e.letter} column's width cannot be set here`);
}

/** A factor written short (`1.2`, `0.8`). */
const factor = (x: number): string => String(Number(x.toFixed(2)));

/**
 * Shares rounded to two places so that they sum to `n` exactly (tabularx: the `\hsize` factors of
 * the X columns must add up to their number), each at least 0.05.
 */
export function normaliseShares(shares: readonly number[]): number[] {
  const n = shares.length;
  const total = shares.reduce((a, b) => a + Math.max(0, b), 0);
  if (n === 0) return [];
  if (total <= 0) return shares.map(() => 1);
  const raw = shares.map((x) => Math.max(0.05, (Math.max(0, x) * n) / total));
  const cents = raw.map((x) => Math.round(x * 100));
  const diff = n * 100 - cents.reduce((a, b) => a + b, 0);
  const big = cents.indexOf(Math.max(...cents));
  cents[big]! += diff;
  return cents.map((c) => c / 100);
}

/** The X columns of a tabularx (or xltabular) table, and their shares as written. */
export function xShares(g: Grid): Array<{ col: number; share: number }> {
  const out: Array<{ col: number; share: number }> = [];
  g.table.columns.forEach((_, col) => {
    const i = columnInfo(g.table, col);
    if (i && i.kind === 'X') out.push({ col, share: i.share });
  });
  return out;
}

/**
 * Set the shares of a tabularx table's X columns (one number per X column, in order, any positive
 * numbers: they are scaled to sum to the number of X columns). A share of 1 is written as a plain
 * `X`; others as `\hsize=f\hsize` in the column's `>{…}` (put first in its first one, or as a
 * `>{…}` of its own). In tblr, X coefficients (`X[2]`).
 */
export function setXShares(g: Grid, shares: readonly number[]): EditResult {
  if (g.table.begin === null || g.uncounted) return refuse('the column spec cannot be counted');
  const t = g.table;
  const s = t.text;
  const xs = xShares(g);
  if (!xs.length) return refuse('the table has no X columns');
  if (shares.length !== xs.length) return refuse(`${xs.length} X columns, ${shares.length} shares`);
  if (xs.some((x) => t.columns[x.col]!.repeats.length)) return refuse('an X column inside *{n}{…}: its share is every copy’s');
  const want = t.tblr ? shares.map((x) => Number(x.toFixed(2))) : normaliseShares(shares);
  const reps: Replacement[] = [];
  xs.forEach((x, k) => {
    const e = t.columns[x.col]!.entry;
    const f = want[k]!;
    if (t.tblr) {
      const opt = e.args.find((a) => s[a.span.from] === '[');
      const keys = opt ? readKeys(s, opt.inner) : [];
      const co = keys.find((q) => (q.value === null && /^-?\d*\.?\d+$/.test(q.name)) || q.name === 'co');
      if (co) {
        const at = co.value ?? co.span;
        if (f === 1 && !co.value) reps.push(keys.length === 1 ? { from: opt!.span.from, to: opt!.span.to, insert: '' } : keys.indexOf(co) === 0 ? { from: co.span.from, to: keys[1]!.span.from, insert: '' } : { from: keys[keys.indexOf(co) - 1]!.span.to, to: co.span.to, insert: '' });
        else reps.push({ from: at.from, to: at.to, insert: factor(f) });
      } else if (f !== 1) reps.push(opt ? { from: opt.inner.from, to: opt.inner.from, insert: `${factor(f)}${keys.length ? ',' : ''}` } : { from: e.core.from + 1, to: e.core.from + 1, insert: `[${factor(f)}]` });
      return;
    }
    const withH = e.pre.find((p) => HSIZE.test(s.slice(p.inner.from, p.inner.to)));
    if (withH) {
      const inner = s.slice(withH.inner.from, withH.inner.to);
      const m = HSIZE.exec(inner)!;
      const at = withH.inner.from + m.index;
      if (f === 1) {
        const rest = inner.slice(0, m.index) + inner.slice(m.index + m[0].length);
        reps.push(rest.trim() === '' ? { from: withH.span.from, to: withH.span.to, insert: '' } : { from: at, to: at + m[0].length, insert: '' });
      } else {
        const num = at + m[0].indexOf(m[1]!);
        reps.push({ from: num, to: num + m[1]!.length, insert: factor(f) });
      }
      return;
    }
    if (f === 1) return;
    const first = e.pre[0];
    if (first) reps.push({ from: first.inner.from, to: first.inner.from, insert: `\\hsize=${factor(f)}\\hsize` });
    else reps.push({ from: e.core.from, to: e.core.from, insert: `>{\\hsize=${factor(f)}\\hsize}` });
  });
  return withPackages(ok(s, reps), t.tblr ? [] : ['tabularx']);
}

// ---------------------------------------------------------------- measured widths

/** A column's widths as TeX set them, in points. */
export interface ColumnMeasure {
  col: number;
  /** The column's cell box: its width in the alignment, padding included. */
  box: number;
  /** What is inside: the box less the `\tabcolsep` (or `\arraycolsep`) on either side that no `@{…}` replaces. */
  content: number;
  /** A paragraph column's paragraph box (p, m, b, X, tabulary's columns): its width exactly. */
  paragraph: number | null;
}

export interface MeasureOptions {
  /** `\tabcolsep` in points (6 by default; `\arraycolsep`, 5, in an array). */
  colsep?: number;
}

/** The first box child of a cell that is a vbox (a paragraph cell's `\vtop` or `\vbox`). */
const paragraphOf = (cell: SyncBox): SyncBox | null => cell.children.find((c) => c.kind === 'vbox' && !c.void) ?? null;

/**
 * Each column's widths from the table's alignment as SyncTeX recorded it (sync.ts `alignmentsAt`,
 * matched with `matchShape`): a column measured from a row where it holds a cell of its own (not one
 * a `\multicolumn` spans). A column no row holds alone is left out.
 */
export function measureColumns(g: Grid, a: Alignment, o: MeasureOptions = {}): ColumnMeasure[] {
  const shape = predictShape(g);
  const colsep = o.colsep ?? (g.table.env === 'array' ? 5 : 6);
  const bounds = boundaryTexts(g);
  const out: ColumnMeasure[] = [];
  const rowsOf = shape ? shape.map((sh, k) => ({ sh, box: a.rows[k] })).filter((x) => x.sh.kind === 'data' && x.box) : a.rows.map((box, k) => ({ sh: { kind: 'data' as const, row: k, slots: 0 }, box }));
  for (let col = 0; col < g.columns; col++) {
    let found: SyncBox | null = null;
    for (const { sh, box } of rowsOf) {
      const gr = sh.row !== undefined ? g.rows[sh.row] : undefined;
      if (!gr || !box) continue;
      const cell = gr.cells.find((c) => c.col === col);
      if (!cell || cell.colSpan !== 1) continue;
      const kids = box.children.filter((c) => c.kind === 'hbox');
      const b = kids[col];
      if (b && !b.void) {
        found = b;
        if (paragraphOf(b)) break;
      }
    }
    if (!found) continue;
    const left = col === 0 ? !/@/.test(bounds[0] ?? '') : !/@/.test(bounds[col] ?? '');
    const right = !/@/.test(bounds[col + 1] ?? '');
    const box = ptOf(found.W);
    const p = paragraphOf(found);
    out.push({ col, box, content: box - (left ? colsep : 0) - (right ? colsep : 0), paragraph: p ? ptOf(p.W) : null });
  }
  return out;
}

/** The table's width as TeX set it: the alignment's box, in points. */
export const measuredWidth = (a: Alignment): number => ptOf(a.box.W);

/**
 * What a drag of column `col`'s right edge to `width` points writes: in tabularx, for an X column, the
 * X columns' shares (the others keep their proportions and take what is left of the X columns'
 * width); else a paragraph column of that width in `unit`.
 */
export function dragColumnWidth(g: Grid, col: number, width: number, o: { measures?: readonly ColumnMeasure[]; unit?: Unit; metrics?: PaperMetrics; valign?: 'p' | 'm' | 'b' } = {}): EditResult {
  const info = columnInfo(g.table, col);
  if (!info) return refuse(`no column ${col + 1}`);
  const m = o.metrics ?? DEFAULT_METRICS;
  if (info.kind === 'X') {
    const xs = xShares(g);
    if (xs.length > 1) {
      const widths = xs.map((x) => {
        const me = o.measures?.find((q) => q.col === x.col);
        return me ? (me.paragraph ?? me.content) : x.share;
      });
      const total = widths.reduce((a, b) => a + b, 0);
      const k = xs.findIndex((x) => x.col === col);
      const w = Math.min(Math.max(width, total * 0.02), total * 0.98);
      const rest = total - widths[k]!;
      const shares = widths.map((x, i) => (i === k ? w : rest > 0 ? (x * (total - w)) / rest : (total - w) / (xs.length - 1)));
      return setXShares(g, shares);
    }
  }
  return setColumnWidth(g, col, formatLength(Math.max(1, width), o.unit ?? 'cm', m), o.valign ? { valign: o.valign } : {});
}

// ---------------------------------------------------------------- which columns take the slack

/** A cell's text as it reads: commands, braces and math shifts left out. */
const plain = (t: string): string => t.replace(/\\[A-Za-z@]+\*?/g, ' ').replace(/[{}$~]/g, ' ').replace(/\s+/g, ' ').trim();
const NUMBER = /^[-+−(]?\s*[$\\]*\d[\d.,\s]*%?\)?\*{0,3}$|^[-–—]$/;

/** Each column's body cells as they read (cells of one column only: not those a span covers). */
export function columnTexts(g: Grid): string[][] {
  const out: string[][] = Array.from({ length: g.columns }, () => []);
  for (const gr of g.rows) {
    if (gr.section !== 'body' && gr.section !== 'firsthead' && gr.section !== 'head') continue;
    for (const c of gr.cells) if (c.colSpan === 1 && c.col < g.columns && !c.whole) out[c.col]!.push(plain(g.table.text.slice(c.text.from, c.text.to)));
  }
  return out;
}

/** Whether a column holds numbers (most of its non-empty cells after the first, the head, read as numbers). */
export function numericColumn(texts: readonly string[]): boolean {
  const body = texts.slice(1).filter((t) => t !== '');
  return body.length > 0 && body.filter((t) => NUMBER.test(t)).length / body.length >= 0.6;
}

/** A column's natural width: measured when there is a measure, else guessed from its longest cell (half an em a character). */
export function naturalWidth(g: Grid, col: number, measures: readonly ColumnMeasure[] | undefined, m: PaperMetrics = DEFAULT_METRICS): number {
  const me = measures?.find((x) => x.col === col);
  if (me) return me.content;
  const texts = columnTexts(g)[col] ?? [];
  return Math.max(0, ...texts.map((t) => t.length)) * m.em * 0.5;
}

/**
 * The columns to make X (or tabulary's L, C, R, J) when a table is fitted to the line: its paragraph
 * columns (p, m, b, X) and the columns of running text (a cell of four words or thirty characters),
 * numbers left out; when there is none, the widest column that is not numbers. Measured widths
 * (`measureColumns`) choose better than the text's length.
 */
export function chooseXColumns(g: Grid, measures?: readonly ColumnMeasure[], m: PaperMetrics = DEFAULT_METRICS): number[] {
  const texts = columnTexts(g);
  const cands: Array<{ col: number; w: number; para: boolean }> = [];
  for (let col = 0; col < g.columns; col++) {
    const info = columnInfo(g.table, col);
    if (!info || info.kind === 'other' || (info.kind === 'Q' && info.width === null && !info.halign)) continue;
    const t = texts[col] ?? [];
    if (numericColumn(t)) continue;
    const para = info.kind === 'para' || info.kind === 'X' || info.kind === 'tabulary' || t.some((x) => x.split(' ').length >= 4 || x.length >= 30);
    cands.push({ col, w: naturalWidth(g, col, measures, m), para });
  }
  const paras = cands.filter((c) => c.para);
  if (paras.length) return paras.map((c) => c.col);
  if (!cands.length) return [];
  return [cands.reduce((a, b) => (b.w > a.w ? b : a)).col];
}

/**
 * Widths for columns that become fixed paragraph columns (an X or tabulary column turned into
 * `p{…}`): the measured paragraph width where there is one; else what the table's width leaves after
 * the other columns' natural widths and the padding, shared by `shares`, at least a centimetre.
 */
export function paragraphWidths(g: Grid, cols: readonly number[], o: { measures?: readonly ColumnMeasure[]; metrics?: PaperMetrics; width?: string; shares?: ReadonlyMap<number, number>; colsep?: number } = {}): Map<number, number> {
  const m = o.metrics ?? DEFAULT_METRICS;
  const out = new Map<number, number>();
  const unmeasured = cols.filter((c) => {
    const me = o.measures?.find((x) => x.col === c);
    if (me) out.set(c, me.paragraph ?? me.content);
    return !me;
  });
  if (!unmeasured.length) return out;
  const total = (o.width ? parseLength(o.width, m) : null) ?? m.linewidth;
  let fixed = 0;
  for (let col = 0; col < g.columns; col++) {
    if (cols.includes(col)) continue;
    const info = columnInfo(g.table, col);
    const w = info?.width ? parseLength(info.width, m) : null;
    fixed += w ?? naturalWidth(g, col, o.measures, m);
  }
  for (const c of cols) if (out.has(c)) fixed += out.get(c)!;
  const pad = 2 * (o.colsep ?? 6) * g.columns;
  const shares = unmeasured.map((c) => o.shares?.get(c) ?? 1);
  const sum = shares.reduce((a, b) => a + b, 0);
  const avail = Math.max(total - fixed - pad, unmeasured.length * 28.45274);
  unmeasured.forEach((c, k) => out.set(c, Math.max(28.45274, (avail * shares[k]!) / sum)));
  return out;
}
