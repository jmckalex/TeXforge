/**
 * A table's borders as the table draws them (docs/25 §3.8, the table window's Borders control):
 * the line on every cell edge, read from the rules between rows, the column spec and each row's
 * `\multicolumn` specs. borders.ts writes them; this file only reads.
 *
 * Horizontal edges: `h[k][c]`, at boundary k (0 … rows, boundary k above row k) over column c.
 * - `\hline`, `\cline{a-b}` (and array's `\firsthline`, `\lasthline`) are single; two full rules at
 *   one boundary (`\hline\hline`) make a double line. `\cline`s at one boundary share one line
 *   (each backs up over its own height), so they never double.
 * - booktabs: `\toprule` and `\bottomrule` are heavy, `\midrule` and `\cmidrule` light, unless
 *   their `[width]` says otherwise (`\heavyrulewidth`, `\lightrulewidth`, or another width: thick);
 *   cmidrules after `\morecmidrules` are a second line under the first (double where both cover a
 *   column). `\specialrule{w}{…}{…}` is thick with its width.
 * - makecell: `\Xhline{w}`, `\Xcline{a-b}{w}` thick; arydshln: `\hdashline`, `\cdashline` dashed.
 * - `\hhline{…}`: `=` double, `-` single, `~` none, per column; an argument this reader does not
 *   take apart marks every column `source: 'hhline'`.
 * - colortbl's `\arrayrulecolor{c}` colours the rules after it, in text order, until changed
 *   (black is no colour).
 *
 * Vertical edges: `v[r][b]`, in row r at column boundary b (0 … columns). A column's template
 * carries the rules after it (and the first column the rules before it), so the line at b is the
 * trailing rules of the cell ending at b; a `\multicolumn`'s own spec replaces the columns' rules
 * over its span (its rules on the left count only in the first column, LaTeX's rule; elsewhere
 * they are drawn beside the left cell's, two rules side by side). Inside a span, and past a short
 * row's last cell, nothing is drawn. `|` and `||` are single and double, `:` dashed (arydshln),
 * `!{\vrule width w}` thick, `!{\color{c}\vline}` coloured; a plain `|` takes the
 * `\arrayrulecolor` in effect for its row.
 */
import type { Grid, GridCell, Rule } from './grid.ts';
import { LINE_RULES } from './grid.ts';
import type { Lead, Multicolumn } from './parse.ts';
import type { SpecEntry } from './spec.ts';

export type LineStyle = 'single' | 'double' | 'thick' | 'heavy' | 'light' | 'dashed';

/** The command that draws a line: a rule's name, `spec` (the column spec) or `multicolumn` (a `\multicolumn`'s spec). */
export type LineSource =
  | 'hline' | 'firsthline' | 'lasthline' | 'hdashline' | 'cline' | 'cdashline'
  | 'toprule' | 'midrule' | 'bottomrule' | 'cmidrule' | 'specialrule'
  | 'Xhline' | 'Xcline' | 'hhline' | 'spec' | 'multicolumn';

export interface BorderLine {
  style: LineStyle;
  /** A thick line's width as written (`1pt`, `.1em`). */
  width?: string;
  /** Its colour as written (`red`, `[rgb]{0,0,1}`); none for black. */
  colour?: string;
  source: LineSource;
}

export interface BorderMap {
  rows: number;
  columns: number;
  /** `h[k][c]`: boundary k (0 … rows), column c. */
  h: Array<Array<BorderLine | null>>;
  /** `v[r][b]`: row r, column boundary b (0 … columns). */
  v: Array<Array<BorderLine | null>>;
}

export type Edge = { kind: 'h'; boundary: number; col: number } | { kind: 'v'; row: number; boundary: number };

/** A colour as the map keeps it: none for black or nothing. */
export const normColour = (c: string | null | undefined): string | undefined => (c == null || /^\s*black\s*$/.test(c) || c.trim() === '' ? undefined : c.trim());

/** Whether two lines look the same: style, width and colour (not the command that draws them). */
export const sameLine = (a: BorderLine | null | undefined, b: BorderLine | null | undefined): boolean =>
  (a ?? null) === (b ?? null) || (!!a && !!b && a.style === b.style && (a.width ?? '').trim() === (b.width ?? '').trim() && (a.colour ?? '') === (b.colour ?? ''));

/** A lead's arguments by their brackets: the `[…]`, the `(…)` and the `{…}`s, inner text. */
export function leadArgs(s: string, l: Lead): { opt: string | null; paren: string | null; braces: string[] } {
  let opt: string | null = null;
  let paren: string | null = null;
  const braces: string[] = [];
  for (const a of l.args) {
    const t = s.slice(a.inner.from, a.inner.to);
    const o = s[a.span.from];
    if (o === '[' && opt === null) opt = t;
    else if (o === '(' && paren === null) paren = t;
    else if (o === '{') braces.push(t);
  }
  return { opt, paren, braces };
}

/** The colour an `\arrayrulecolor[model]{spec}` sets. */
export function arrayRuleColour(s: string, l: Lead): string | undefined {
  const a = leadArgs(s, l);
  const spec = a.braces[0];
  if (spec === undefined) return undefined;
  return normColour(a.opt !== null ? `[${a.opt.trim()}]{${spec.trim()}}` : spec);
}

/** The `\color` command for a colour as the map keeps it (`[rgb]{…}` forms kept whole). */
export const colourArg = (c: string | undefined): string => (c === undefined ? '{black}' : c.startsWith('[') ? c : `{${c}}`);

/** A cmidrule's trims (`(lr)`, `(l{2pt}r)`) by side, as written. */
export interface Trim {
  l: string;
  r: string;
}

export function readTrim(t: string | null): Trim | undefined {
  if (t === null) return undefined;
  const out = { l: '', r: '' };
  const re = /\s*([lr])(\{[^{}]*\})?/y;
  let at = 0;
  for (let m = re.exec(t); m; m = re.exec(t)) {
    out[m[1] as 'l' | 'r'] = m[0].trim();
    at = re.lastIndex;
  }
  return t.slice(at).trim() === '' ? out : undefined;
}

/** One rule of a boundary, as drawn. */
export interface HSeg {
  rule: Rule;
  name: string;
  /** 0-based columns, both included (a full rule: all of them). */
  cols: [number, number];
  /** Drawn the whole width (no column range). */
  full: boolean;
  /** cmidrules after `\morecmidrules` are a lower line (1, 2, …). */
  layer: number;
  /** The line it draws on its columns, alone. */
  line: BorderLine;
  /** `\hhline`: its line per column, the vertical crossings by boundary, and whether its argument was read whole. */
  hh?: { cols: Array<BorderLine | null>; cross: string[]; readable: boolean };
  trim?: Trim;
  /** A partial rule whose range was not read (`\cline{2}`): drawn, not rewritten. */
  bad?: boolean;
}

/** A boundary's rules and colour commands. */
export interface HBound {
  k: number;
  segs: HSeg[];
  /** Every lead command at the boundary, in order (`g.boundaries[k]`). */
  leads: Rule[];
  /** The rule colour in effect before each lead (by index into leads). */
  before: Array<string | undefined>;
  stateIn: string | undefined;
  stateOut: string | undefined;
}

const PARTIAL_RULES: ReadonlySet<string> = new Set(['cline', 'cmidrule', 'cdashline', 'Xcline']);

/** A rule's line alone (its colour given). */
function ruleLine(s: string, r: Rule, colour: string | undefined): BorderLine {
  const a = leadArgs(s, r.lead);
  const name = r.name as LineSource;
  const byWidth = (dflt: 'heavy' | 'light'): BorderLine => {
    const w = a.opt?.trim();
    if (w === undefined || w === '') return { style: dflt, source: name };
    if (w === '\\heavyrulewidth') return { style: 'heavy', source: name };
    if (w === '\\lightrulewidth' || w === '\\cmidrulewidth') return { style: 'light', source: name };
    return { style: 'thick', width: w, source: name };
  };
  let line: BorderLine;
  switch (r.name) {
    case 'toprule':
    case 'bottomrule':
      line = byWidth('heavy');
      break;
    case 'midrule':
    case 'cmidrule':
      line = byWidth('light');
      break;
    case 'specialrule':
    case 'Xhline':
      line = { style: 'thick', width: (a.braces[0] ?? '').trim(), source: name };
      break;
    case 'Xcline':
      line = { style: 'thick', width: (a.braces[1] ?? '').trim(), source: name };
      break;
    case 'hdashline':
    case 'cdashline':
      line = { style: 'dashed', source: name };
      break;
    default:
      line = { style: 'single', source: name };
  }
  // makecell draws \Xhline and \Xcline with a plain \hrule: black whatever \arrayrulecolor says
  if (r.name === 'Xhline' || r.name === 'Xcline') return line;
  return colour === undefined ? line : { ...line, colour };
}

/** An `\hhline` argument read: `=`, `-`, `~` per column, the crossing characters at each boundary; null when it holds anything else or another number of columns. */
export function readHhline(arg: string, columns: number): { cols: string[]; cross: string[] } | null {
  let t = arg;
  for (let i = 0; i < 8 && /\*/.test(t); i++) {
    const next = t.replace(/\*\s*\{\s*(\d+)\s*\}\s*\{([^{}]*)\}/g, (_, n: string, body: string) => body.repeat(Number(n)));
    if (next === t) return null;
    t = next;
  }
  const cols: string[] = [];
  const cross: string[] = [''];
  for (const ch of t) {
    if (ch === ' ' || ch === '\n' || ch === '\t') continue;
    if (ch === '=' || ch === '-' || ch === '~') {
      cols.push(ch);
      cross.push('');
    } else if ('|:#tb'.includes(ch)) cross[cross.length - 1] += ch;
    else return null;
  }
  return cols.length === columns ? { cols, cross } : null;
}

/** Every boundary's rules, and the rule colour in effect for each row (for its vertical rules). */
export function hBounds(g: Grid): { bounds: HBound[]; rowState: Array<string | undefined> } {
  const s = g.table.text;
  const C = g.columns;
  const bounds: HBound[] = [];
  const rowState: Array<string | undefined> = [];
  let state: string | undefined;
  g.boundaries.forEach((leads, k) => {
    const segs: HSeg[] = [];
    const before: Array<string | undefined> = [];
    const stateIn = state;
    let layer = 0;
    for (const r of leads) {
      before.push(state);
      if (r.name === 'arrayrulecolor') {
        state = arrayRuleColour(s, r.lead);
        continue;
      }
      if (r.name === 'morecmidrules') {
        layer++;
        continue;
      }
      if (!LINE_RULES.has(r.name) || C === 0) continue;
      if (r.name === 'hhline') {
        const arg = leadArgs(s, r.lead).braces[0] ?? '';
        const read = readHhline(arg, C);
        const col = (ch: string | undefined): BorderLine | null => {
          const base = ch === '=' ? 'double' : ch === '-' ? 'single' : null;
          return base === null ? null : { style: base, source: 'hhline', ...(state !== undefined ? { colour: state } : {}) };
        };
        const cols = read ? read.cols.map(col) : Array.from({ length: C }, () => col('-'));
        segs.push({ rule: r, name: 'hhline', cols: [0, C - 1], full: true, layer: 0, line: col('-')!, hh: { cols, cross: read ? read.cross : [], readable: read !== null } });
        continue;
      }
      let cols: [number, number] = [0, C - 1];
      let bad = false;
      if (PARTIAL_RULES.has(r.name)) {
        if (r.cols) cols = [Math.max(0, r.cols[0]), Math.min(C - 1, r.cols[1])];
        else bad = true;
        if (cols[0] > cols[1]) continue;
      }
      const seg: HSeg = { rule: r, name: r.name, cols, full: !PARTIAL_RULES.has(r.name), layer: r.name === 'cmidrule' ? layer : 0, line: ruleLine(s, r, state) };
      if (bad) seg.bad = true;
      if (r.name === 'cmidrule') {
        const t = readTrim(leadArgs(s, r.lead).paren);
        if (t) seg.trim = t;
      }
      segs.push(seg);
    }
    if (k < g.rows.length) rowState.push(state);
    bounds.push({ k, segs, leads, before, stateIn, stateOut: state });
  });
  return { bounds, rowState };
}

/** The line a boundary draws over column c. */
export function lineAt(segs: readonly HSeg[], c: number): BorderLine | null {
  const hh = segs.find((x) => x.hh);
  if (hh) return hh.hh!.cols[c] ?? null;
  const cover = segs.filter((x) => x.cols[0] <= c && c <= x.cols[1]);
  if (!cover.length) return null;
  const fulls = cover.filter((x) => x.full);
  const double = (x: HSeg): BorderLine => ({ style: 'double', source: x.line.source, ...(x.line.colour !== undefined ? { colour: x.line.colour } : {}) });
  if (fulls.length >= 2) return double(fulls[0]!);
  if (fulls.length === 1) return fulls[0]!.line;
  if (new Set(cover.map((x) => x.layer)).size >= 2) return double(cover[0]!);
  return cover[0]!.line;
}

// ---------------------------------------------------------------- vertical

/** The rule and separator entries at each boundary of a spec (columns + 1 of them), repeats unrolled. */
export function specBoundaries(entries: readonly SpecEntry[]): SpecEntry[][] {
  const out: SpecEntry[][] = [[]];
  const walk = (es: readonly SpecEntry[]): void => {
    for (const e of es) {
      if (e.kind === 'column') for (let k = 0; k < e.columns; k++) out.push([]);
      else if (e.kind === 'rule' || e.kind === 'sep') out[out.length - 1]!.push(e);
      else if (e.kind === 'repeat') for (let k = 0; k < (e.count ?? 1); k++) walk(e.entries);
    }
  };
  walk(entries);
  return out;
}

const VRULE = /\\v(?:rule|line)(?![A-Za-z@])/g;

/** Whether a spec entry draws a line: `|`, `:`, or a separator holding `\vrule` or `\vline`. */
export function drawsLine(s: string, e: SpecEntry): boolean {
  if (e.kind === 'rule') return true;
  if (e.kind === 'sep') return new RegExp(VRULE.source).test(s.slice(e.arg.inner.from, e.arg.inner.to));
  return false;
}

/** The line drawn by a boundary's entries; `state`: the `\arrayrulecolor` a plain `|` takes. */
export function lineOfEntries(s: string, list: readonly SpecEntry[], state: string | undefined, source: LineSource): BorderLine | null {
  const parts: BorderLine[] = [];
  const withColour = (l: BorderLine, c: string | undefined): BorderLine => (c === undefined ? l : { ...l, colour: c });
  for (const e of list) {
    if (e.kind === 'rule') parts.push(withColour({ style: e.text === ':' ? 'dashed' : 'single', source }, e.text === ':' ? undefined : state));
    else if (e.kind === 'sep') {
      const t = s.slice(e.arg.inner.from, e.arg.inner.to);
      const n = (t.match(VRULE) ?? []).length;
      if (!n) continue;
      const cm = /\\color\s*(\[[^\]]*\])?\s*\{([^{}]*)\}/.exec(t);
      const colour = cm ? normColour(cm[1] ? `${cm[1]}{${cm[2]!.trim()}}` : cm[2]) : undefined;
      const wm = /\\vrule\s*width\s*(-?[\d.]+\s*[a-zA-Z]{2}|\\[A-Za-z@]+)/.exec(t);
      for (let k = 0; k < n; k++) parts.push(withColour(wm && k === 0 ? { style: 'thick', width: wm[1]!.replace(/\s+/g, ''), source } : { style: 'single', source }, colour));
    }
  }
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0]!;
  return withColour({ style: 'double', source }, parts[0]!.colour);
}

/** A `\multicolumn`'s spec cut at its column: the entries before it and after it; null when it holds no single column. */
export function mcParts(mc: Multicolumn): { lead: SpecEntry[]; trail: SpecEntry[]; column: Extract<SpecEntry, { kind: 'column' }> } | null {
  const es = mc.specEntries;
  if (es.some((e) => e.kind === 'repeat' || e.kind === 'unknown')) return null;
  const cols = es.filter((e): e is Extract<SpecEntry, { kind: 'column' }> => e.kind === 'column');
  if (cols.length !== 1) return null;
  const at = es.indexOf(cols[0]!);
  return { lead: es.slice(0, at).filter((e) => e.kind === 'rule' || e.kind === 'sep'), trail: es.slice(at + 1).filter((e) => e.kind === 'rule' || e.kind === 'sep'), column: cols[0]! };
}

/**
 * What draws the line at column boundary b in row r:
 * - `absent`: past a short row's last cell; `inside`: inside a cell's span; `caption`: longtable's caption row;
 * - `spec`: the column spec (the cell on the left, or at b = 0 the first cell, is no `\multicolumn`);
 * - `mc`: that cell's `\multicolumn` spec.
 * `extra`: a `\multicolumn` starting at b > 0 whose spec has rules on its left, drawn beside the others.
 */
export interface VGov {
  kind: 'absent' | 'inside' | 'caption' | 'spec' | 'mc';
  /** The cell whose template draws the line (on the left; at b = 0 the first cell). */
  cell?: GridCell;
  extra?: GridCell;
}

export function vGov(g: Grid, r: number, b: number): VGov {
  const s = g.table.text;
  const cells = g.rows[r]?.cells ?? [];
  if (!cells.length) return { kind: 'absent' };
  if (cells.some((c) => c.whole)) return { kind: 'caption' };
  const last = cells[cells.length - 1]!;
  const width = last.col + last.colSpan;
  if (b > width) return { kind: 'absent' };
  if (cells.some((c) => c.col < b && b < c.col + c.colSpan)) return { kind: 'inside' };
  const cell = b === 0 ? cells[0]! : cells.find((c) => c.col + c.colSpan === b);
  if (!cell) return { kind: 'absent' };
  const right = b > 0 ? cells.find((c) => c.col === b) : undefined;
  const rp = right?.cell.multicolumn ? mcParts(right.cell.multicolumn) : null;
  const extra = right && rp && rp.lead.some((e) => drawsLine(s, e)) ? right : undefined;
  return { kind: cell.cell.multicolumn ? 'mc' : 'spec', cell, ...(extra ? { extra } : {}) };
}

/** The line a governing cell's template draws at boundary b (its trailing rules, or at b = 0 its leading ones). */
export function govLine(g: Grid, specB: readonly SpecEntry[][], gov: VGov, b: number, state: string | undefined): BorderLine | null {
  const s = g.table.text;
  if (gov.kind !== 'spec' && gov.kind !== 'mc') return null;
  const c = gov.cell!;
  let own: BorderLine | null;
  if (gov.kind === 'mc') {
    const mc = c.cell.multicolumn!;
    const p = mcParts(mc);
    // a spec of several columns: its rules after the last column, as LaTeX would draw them at its right
    const lead = p ? p.lead : [];
    const trail = p ? p.trail : mc.specEntries.slice(mc.specEntries.map((e) => e.kind).lastIndexOf('column') + 1);
    own = lineOfEntries(s, b === 0 ? lead : trail, state, 'multicolumn');
  } else own = lineOfEntries(s, specB[b] ?? [], state, 'spec');
  if (!gov.extra) return own;
  const p = mcParts(gov.extra.cell.multicolumn!)!;
  const add = lineOfEntries(s, p.lead, state, 'multicolumn');
  if (!own) return add;
  return add ? { style: 'thick', source: 'multicolumn', ...(own.colour !== undefined ? { colour: own.colour } : {}) } : own;
}

/** Every cell edge's line as the table draws it. */
export function bordersOf(g: Grid): BorderMap {
  const n = g.rows.length;
  const C = g.columns;
  const { bounds, rowState } = hBounds(g);
  const h = bounds.map((b) => Array.from({ length: C }, (_, c) => lineAt(b.segs, c)));
  const specB = specBoundaries(g.table.spec);
  const v = g.rows.map((_, r) => Array.from({ length: C + 1 }, (_, b) => govLine(g, specB, vGov(g, r, b), b, rowState[r])));
  return { rows: n, columns: C, h, v };
}

/** The line on one edge of a map (null when there is none or the edge is outside it). */
export function edgeLine(m: BorderMap, e: Edge): BorderLine | null {
  return e.kind === 'h' ? (m.h[e.boundary]?.[e.col] ?? null) : (m.v[e.row]?.[e.boundary] ?? null);
}
