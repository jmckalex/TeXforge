/**
 * Word-like borders, written as TeX (docs/25 §3.8; the table window's Borders control and its
 * border painter): pure functions from the grid and an intent to the replacements of the table's
 * text, in the author's manner, and the packages the result needs.
 *
 * - `bordersOf(g)` reads every cell edge's line (borders-read.ts).
 * - `setEdges(g, edges, style)` sets edges to a style (null: none); `setBorders(g, range, preset,
 *   style)` sets the edges Word's preset would (`presetEdges` names them); `setEdgeLines(g, …)`
 *   sets edges to exact lines (as `bordersOf` read them: the inverse of an edit).
 * - Horizontal edges are written by borders-h.ts, vertical ones by borders-v.ts.
 *
 * A style's line in the table's kind of rules: single is `\hline`/`\cline`, or in a table with
 * booktabs' rules (or, in a table with none, when the document loads booktabs: `booktabs`)
 * `\toprule` at the top, `\bottomrule` at the bottom, `\midrule` inside, `\cmidrule` over some
 * columns; double is `\hline\hline` (`\hhline` where it meets vertical rules, or over some
 * columns), in booktabs' style the rule twice; thick (1pt unless a width is given) is makecell's
 * `\Xhline{w}`/`\Xcline{a-b}{w}`, in booktabs' style `\specialrule{w}{0pt}{0pt}`/`\cmidrule[w]`;
 * vertically `|`, `||`, `!{\vrule width w}`. A colour is colortbl's `\arrayrulecolor` around the
 * rules (`\usepackage[table]{xcolor}`: the package returned is `xcolor`), `!{\color{c}\vline}` in a
 * spec. makecell draws its rules with a plain `\hrule`, which `\arrayrulecolor` does not reach:
 * a coloured thick rule across a row is `\specialrule{w}{0pt}{0pt}` (booktabs; drawn as
 * `\Xhline` is, with no space around it), and one over part of a row is refused. An edge already
 * drawn in the style's kind of line is left as it is: a single line asked where booktabs' heavy
 * rule stands, a colour left unsaid where a coloured rule stands.
 *
 * Ranges grow over the merged cells they cut, as in Word. Vertical rules in a booktabs table are
 * written when asked, with `againstBooktabs` and a note. Refused: a table whose spec cannot be
 * counted; vertical edges when a row is shown; an `\hhline` (or rules mixed with other commands)
 * that the edit would have to change but cannot read; a double line that an `\hhline` would
 * have to draw beside lines of another colour or kind; a coloured thick rule over part of a row.
 * Edges no rule can draw (inside a merged cell, past a short row) are left, with a note.
 */
import type { BorderLine, BorderMap, Edge } from './borders-read.ts';
import { bordersOf, edgeLine, hBounds, normColour, sameLine } from './borders-read.ts';
import type { HAsk, WriteCtx } from './borders-h.ts';
import { writeBoundary } from './borders-h.ts';
import type { VAsk } from './borders-v.ts';
import { writeVerticals } from './borders-v.ts';
import type { CellRange } from './cellrange.ts';
import { clampRange } from './cellrange.ts';
import type { EditResult, Replacement } from './edit.ts';
import { applyReplacements, guardText, ok, structureRefusal, takenBefore } from './edit.ts';
import type { Grid, GridCell } from './grid.ts';
import { gridOf, LINE_RULES } from './grid.ts';
import { blank, lineStart, mannerOf } from './manner.ts';
import type { ParseOptions } from './parse.ts';
import { leadsRow, parseTable } from './parse.ts';

export type { BorderLine, BorderMap, Edge, LineSource, LineStyle } from './borders-read.ts';
export { bordersOf, edgeLine, sameLine } from './borders-read.ts';

export interface BorderStyle {
  line: 'single' | 'double' | 'thick' | 'booktabs';
  /** A colour (xcolor's names or `[model]{spec}`); null: black; left out: the colour already there (or in effect). */
  colour?: string | null;
  /** A thick line's width (default 1pt). */
  width?: string;
}

export type BorderPreset =
  | 'bottom' | 'top' | 'left' | 'right' | 'none' | 'all' | 'outside' | 'inside' | 'inside-h' | 'inside-v'
  | 'thick-box' | 'top-bottom' | 'top-thick-bottom' | 'double-bottom';

export const BORDER_PRESETS: readonly BorderPreset[] = ['bottom', 'top', 'left', 'right', 'none', 'all', 'outside', 'inside', 'inside-h', 'inside-v', 'thick-box', 'top-bottom', 'top-thick-bottom', 'double-bottom'];

export interface BorderOptions {
  /** The document loads booktabs: a table with no rules yet gets booktabs' rules. */
  booktabs?: boolean;
  /** The document's column types (spec.ts `columnTypesIn`), for reading the spec again. */
  types?: ParseOptions['types'];
}

export type BorderResult = EditResult & {
  /** Short sentences for the window: edges left and why, rules against booktabs' style. */
  notes?: string[];
  /** Vertical rules were written in a table in booktabs' style. */
  againstBooktabs?: boolean;
};

/** An edge and the exact line wanted on it (null: none). */
export interface EdgeLine {
  edge: Edge;
  line: BorderLine | null;
}

/** A group of edges a preset sets, and the style they take (null: none). */
export interface PresetGroup {
  edges: Edge[];
  style: BorderStyle | null;
}

/** A range cut to the grid and grown over the merged cells it cuts (a merged cell is bordered whole, as in Word). */
export function borderRange(g: Grid, range: CellRange): CellRange | null {
  const r = clampRange(g, range);
  if (!r) return null;
  for (let grew = true; grew; ) {
    grew = false;
    for (const gr of g.rows)
      for (const c of gr.cells) {
        const bottom = Math.min(g.rows.length - 1, c.row + c.rowSpan - 1);
        const right = Math.min(g.columns - 1, c.col + c.colSpan - 1);
        if (c.row > r.bottom || bottom < r.top || c.col > r.right || right < r.left) continue;
        if (c.row < r.top || bottom > r.bottom || c.col < r.left || right > r.right) {
          [r.top, r.bottom, r.left, r.right] = [Math.min(r.top, c.row), Math.max(r.bottom, bottom), Math.min(r.left, c.col), Math.max(r.right, right)];
          grew = true;
        }
      }
  }
  return r;
}

/** The edges Word's preset sets on a range (cut to the grid, grown over merged cells: `borderRange`), in groups by style. */
export function presetEdges(g: Grid, range: CellRange, preset: BorderPreset, style: BorderStyle): PresetGroup[] {
  const r = borderRange(g, range);
  if (!r) return [];
  const cols = Array.from({ length: r.right - r.left + 1 }, (_, i) => r.left + i);
  const rows = Array.from({ length: r.bottom - r.top + 1 }, (_, i) => r.top + i);
  const hAt = (k: number): Edge[] => cols.map((col) => ({ kind: 'h', boundary: k, col }));
  const vAt = (b: number): Edge[] => rows.map((row) => ({ kind: 'v', row, boundary: b }));
  const top = hAt(r.top);
  const bottom = hAt(r.bottom + 1);
  const left = vAt(r.left);
  const right = vAt(r.right + 1);
  const innerH = rows.slice(1).flatMap((k) => hAt(k));
  const innerV = cols.slice(1).flatMap((b) => vAt(b));
  const outer = [...top, ...bottom, ...left, ...right];
  const thick: BorderStyle = { ...style, line: 'thick', width: style.width ?? '1pt' };
  const double: BorderStyle = { line: 'double', ...(style.colour !== undefined ? { colour: style.colour } : {}) };
  switch (preset) {
    case 'bottom':
      return [{ edges: bottom, style }];
    case 'top':
      return [{ edges: top, style }];
    case 'left':
      return [{ edges: left, style }];
    case 'right':
      return [{ edges: right, style }];
    case 'none':
      return [{ edges: [...outer, ...innerH, ...innerV], style: null }];
    case 'all':
      return [{ edges: [...outer, ...innerH, ...innerV], style }];
    case 'outside':
      return [{ edges: outer, style }];
    case 'inside':
      return [{ edges: [...innerH, ...innerV], style }];
    case 'inside-h':
      return [{ edges: innerH, style }];
    case 'inside-v':
      return [{ edges: innerV, style }];
    case 'thick-box':
      return [{ edges: outer, style: thick }];
    case 'top-bottom':
      return [{ edges: [...top, ...bottom], style }];
    case 'top-thick-bottom':
      return [{ edges: top, style }, { edges: bottom, style: thick }];
    case 'double-bottom':
      return [{ edges: bottom, style: double }];
  }
}

/** Set the edges a preset sets on a range. */
export function setBorders(g: Grid, range: CellRange, preset: BorderPreset, style: BorderStyle, o: BorderOptions = {}): BorderResult {
  if (!clampRange(g, range)) return { ok: false, why: 'the range is outside the table' };
  return setStyled(g, presetEdges(g, range, preset, style), o);
}

/** Set edges to a style, or take their lines away (null). */
export function setEdges(g: Grid, edges: readonly Edge[], style: BorderStyle | null, o: BorderOptions = {}): BorderResult {
  return setStyled(g, [{ edges: [...edges], style }], o);
}

/** Set edges to exact lines (as `bordersOf` reads them): the inverse of an edit is the old lines set again. */
export function setEdgeLines(g: Grid, lines: readonly EdgeLine[], o: BorderOptions = {}): BorderResult {
  const x = context(g, o);
  if (typeof x === 'string') return { ok: false, why: x };
  const bad = lines.find((e) => !edgeIn(x, e.edge));
  if (bad) return { ok: false, why: noEdge(bad.edge) };
  const asks = lines.map((e) => {
    let line: BorderLine | null = null;
    if (e.line) {
      const colour = normColour(e.line.colour);
      line = { ...e.line };
      if (colour === undefined) delete line.colour;
      else line.colour = colour;
    }
    return { edge: e.edge, line, keep: sameLine(edgeLine(x.map, e.edge), line) };
  });
  return run(x, asks, o);
}

// ---------------------------------------------------------------- internals

interface Ask {
  edge: Edge;
  line: BorderLine | null;
  keep: boolean;
}

const noEdge = (e: Edge): string => (e.kind === 'h' ? `no horizontal edge at boundary ${e.boundary}, column ${e.col + 1}` : `no vertical edge in row ${e.row + 1} at column boundary ${e.boundary}`);

const edgeIn = (x: WriteCtx, e: Edge): boolean =>
  e.kind === 'h' ? e.boundary >= 0 && e.boundary <= x.n && e.col >= 0 && e.col < x.C : e.row >= 0 && e.row < x.n && e.boundary >= 0 && e.boundary <= x.C;

const most = (xs: readonly string[], fallback: string): string => {
  const n = new Map<string, number>();
  for (const v of xs) n.set(v, (n.get(v) ?? 0) + 1);
  let best = fallback;
  let k = 0;
  for (const [v, c] of n) if (c > k) [best, k] = [v, c];
  return best;
};

/** The edit's context, or why there can be none. */
function context(g: Grid, o: BorderOptions): WriteCtx | string {
  if (g.table.begin === null) return 'not a table environment';
  if (g.uncounted) return 'the column spec cannot be counted';
  // tabularray draws its rules from its hlines and vlines keys (and \hline in the body); not written here yet
  if (g.tblr) return 'a tblr table’s rules are its hlines and vlines keys: set them in the source';
  if (!g.rows.length) return 'the table has no rows';
  if (!g.columns) return 'the table has no columns';
  const s = g.table.text;
  const m = mannerOf(g);
  const { bounds, rowState } = hBounds(g);
  const names = g.boundaries.flat().map((r) => r.name);
  // booktabs' style: its own rules (a \specialrule alone is also how a coloured thick rule is written in other tables)
  const booktabs = names.some((x) => x === 'toprule' || x === 'midrule' || x === 'bottomrule' || x === 'cmidrule');
  const ruled = names.some((x) => LINE_RULES.has(x));
  // between two rules on one line, and before a rule on a line of its own, as the table has them
  const seps: string[] = [];
  const indents: string[] = [];
  for (const b of g.boundaries) {
    const lines = b.filter((r) => LINE_RULES.has(r.name));
    lines.forEach((r, i) => {
      const ls = lineStart(s, r.lead.span.from);
      if (blank(s, ls, r.lead.span.from)) indents.push(s.slice(ls, r.lead.span.from));
      const next = lines[i + 1];
      if (next && next.source === r.source) {
        const gap = s.slice(r.lead.span.to, next.lead.span.from);
        if (/^[ \t]*$/.test(gap)) seps.push(gap);
      }
    });
  }
  return {
    g, s, C: g.columns, n: g.rows.length, m,
    mode: booktabs ? 'booktabs' : ruled ? 'hline' : o.booktabs ? 'booktabs' : 'hline',
    bounds, rowState, map: bordersOf(g),
    sep: most(seps, ''), indent: most(indents, m.indent),
    reps: [], packages: new Set(), notes: [],
  };
}

/** The line a style asks for on a horizontal edge: booktabs' kinds by place (`full`: every column of the boundary asked alike). */
function hLine(x: WriteCtx, k: number, c: number, style: BorderStyle, full: boolean): BorderLine {
  const cur = x.map.h[k]![c] ?? null;
  // a colour left out: the edge's, or the one in effect; not for a thick rule over some columns of a table without booktabs (makecell's \Xcline is black)
  const makecell = style.line === 'thick' && !full && x.mode !== 'booktabs';
  const colour = style.colour === undefined ? (makecell ? undefined : (cur?.colour ?? x.bounds[k]!.stateOut)) : normColour(style.colour);
  const book = x.mode === 'booktabs' || style.line === 'booktabs';
  const withColour = (l: BorderLine): BorderLine => (colour === undefined ? l : { ...l, colour });
  switch (style.line) {
    case 'double':
      return withColour({ style: 'double', source: x.mode === 'booktabs' ? (full ? (k === 0 ? 'toprule' : k === x.n ? 'bottomrule' : 'midrule') : 'cmidrule') : 'hline' });
    case 'thick':
      return withColour({ style: 'thick', width: style.width?.trim() || '1pt', source: x.mode === 'booktabs' ? (full ? 'specialrule' : 'cmidrule') : full ? 'Xhline' : 'Xcline' });
    default:
      if (!book) return withColour({ style: 'single', source: full ? 'hline' : 'cline' });
      if (!full) return withColour({ style: 'light', source: 'cmidrule' });
      return withColour(k === 0 ? { style: 'heavy', source: 'toprule' } : k === x.n ? { style: 'heavy', source: 'bottomrule' } : { style: 'light', source: 'midrule' });
  }
}

/** The line a style asks for on a vertical edge. */
function vLine(x: WriteCtx, r: number, b: number, style: BorderStyle): BorderLine {
  const cur = x.map.v[r]![b] ?? null;
  const colour = style.colour === undefined ? (cur?.colour ?? x.rowState[r]) : normColour(style.colour);
  const l: BorderLine = style.line === 'double' ? { style: 'double', source: 'spec' } : style.line === 'thick' ? { style: 'thick', width: style.width?.trim() || '1pt', source: 'spec' } : { style: 'single', source: 'spec' };
  return colour === undefined ? l : { ...l, colour };
}

/** Whether the line on an edge already is what a style asks for (single: any single-weight line; a colour left unsaid: any colour). */
function satisfies(cur: BorderLine | null, style: BorderStyle | null, want: BorderLine | null): boolean {
  if (!style || !want) return cur === null;
  if (!cur) return false;
  if (style.colour !== undefined && (cur.colour ?? '') !== (want.colour ?? '')) return false;
  if (style.line === 'double') return cur.style === 'double';
  if (style.line === 'thick') return cur.style === 'thick' && (cur.width ?? '') === (want.width ?? '');
  return cur.style === 'single' || cur.style === 'heavy' || cur.style === 'light';
}

function setStyled(g: Grid, groups: readonly PresetGroup[], o: BorderOptions): BorderResult {
  const x = context(g, o);
  if (typeof x === 'string') return { ok: false, why: x };
  for (const gr of groups) {
    const bad = gr.edges.find((e) => !edgeIn(x, e));
    if (bad) return { ok: false, why: noEdge(bad) };
  }
  // a boundary asked in every column alike takes booktabs' full rule for its place
  const atK = new Map<number, Map<number, BorderStyle | null>>();
  for (const gr of groups) for (const e of gr.edges) if (e.kind === 'h') {
    if (!atK.has(e.boundary)) atK.set(e.boundary, new Map());
    atK.get(e.boundary)!.set(e.col, gr.style);
  }
  const full = (k: number): boolean => {
    const m = atK.get(k);
    if (!m || m.size !== x.C) return false;
    const first = JSON.stringify(m.values().next().value ?? null);
    return [...m.values()].every((v) => JSON.stringify(v ?? null) === first);
  };
  const asks: Ask[] = [];
  for (const gr of groups)
    for (const e of gr.edges) {
      const cur = edgeLine(x.map, e);
      const line = gr.style === null ? null : e.kind === 'h' ? hLine(x, e.boundary, e.col, gr.style, full(e.boundary)) : vLine(x, e.row, e.boundary, gr.style);
      asks.push({ edge: e, line, keep: satisfies(cur, gr.style, line) });
    }
  if (groups.some((gr) => gr.style?.line === 'booktabs') && x.mode === 'hline' && g.boundaries.some((b) => b.some((r) => LINE_RULES.has(r.name))) && asks.some((a) => a.edge.kind === 'h' && !a.keep)) {
    x.notes.push("This table's rules are \\hline and \\cline: booktabs' rules were mixed in.");
  }
  return run(x, asks, o);
}

/** Write the asks: vertical edges first (they decide an `\hhline`'s crossings), then each boundary, then the first cells' guards. */
function run(x: WriteCtx, asks: readonly Ask[], o: BorderOptions): BorderResult {
  const g = x.g;
  // the last ask for an edge wins
  const byEdge = new Map<string, Ask>();
  for (const a of asks) byEdge.set(a.edge.kind === 'h' ? `h${a.edge.boundary},${a.edge.col}` : `v${a.edge.row},${a.edge.boundary}`, a);
  const list = [...byEdge.values()];
  const vAsks: VAsk[] = list.flatMap((a) => (a.edge.kind === 'v' ? [{ r: a.edge.row, b: a.edge.boundary, line: a.line, keep: a.keep }] : []));
  if (vAsks.some((a) => !a.keep)) {
    const why = structureRefusal(g);
    if (why) return { ok: false, why };
  }
  const v = writeVerticals(x, vAsks, o.types);
  if (typeof v === 'string') return { ok: false, why: v };
  const hAsks = new Map<number, HAsk[]>();
  for (const a of list) if (a.edge.kind === 'h') {
    if (!hAsks.has(a.edge.boundary)) hAsks.set(a.edge.boundary, []);
    hAsks.get(a.edge.boundary)!.push({ c: a.edge.col, line: a.line, keep: a.keep });
  }
  // boundaries with an \hhline are looked at too: its crossings follow the vertical rules
  for (let k = 0; k <= x.n; k++) if (x.bounds[k]!.segs.some((sg) => sg.hh) && !hAsks.has(k)) hAsks.set(k, []);
  // horizontal edges inside a \multirow are not drawn across its text
  let acrossMultirow = false;
  const mergedAt = (r: number, c: number): GridCell | null => {
    const sl = g.slots[r]![c]!;
    const cell = sl.kind === 'cell' ? sl.cell : sl.kind === 'covered' || sl.kind === 'spanned' ? sl.by : null;
    return cell && cell.rowSpan > 1 ? cell : null;
  };
  for (const [k, hs] of hAsks) {
    if (k === 0 || k === x.n) continue;
    for (const h of hs) {
      if (h.keep || !h.line) continue;
      const by = mergedAt(k, h.c);
      if (by && mergedAt(k - 1, h.c) === by) {
        h.keep = true;
        h.line = x.map.h[k]![h.c] ?? null;
        acrossMultirow = true;
      }
    }
  }
  if (acrossMultirow) x.notes.push('Horizontal edges inside a merged cell (\\multirow) were left: a rule there would cross its text.');
  for (const [k, hs] of [...hAsks].sort((p, q) => p[0] - q[0])) {
    const why = writeBoundary(x, k, hs, v.vAfter);
    if (why) return { ok: false, why };
  }
  spaceAfterWords(x.s, x.reps);
  guardFirsts(g, x.reps, o.types);
  const reps = ok(x.s, x.reps);
  if (!reps.ok) return reps;
  const out: BorderResult = { ...reps };
  if (x.packages.size && reps.replacements.length) out.packages = [...x.packages].sort();
  const against = v.added && x.mode === 'booktabs';
  if (against) {
    out.againstBooktabs = true;
    x.notes.unshift('This table uses booktabs, whose rules are horizontal only: vertical rules break at the space booktabs leaves around its rules. Publication Quality takes them out.');
  }
  if (x.notes.length) out.notes = x.notes;
  return out;
}

/**
 * A blank where a replacement would join a control word to the letters after it (`\hline` put
 * before `aligned` in `top\\aligned`, or `\cline{2-3}` taken from between `\hline` and a letter):
 * TeX skips it.
 */
function spaceAfterWords(s: string, reps: Replacement[]): void {
  const letter = (c: string | undefined): boolean => c !== undefined && /[A-Za-z@]/.test(c);
  for (const r of reps) {
    if (!letter(s[r.to])) continue;
    if (r.insert === '' ? /\\[A-Za-z@]+$/.test(s.slice(Math.max(0, r.from - 64), r.from)) : /\\[A-Za-z@]+$/.test(r.insert)) r.insert += ' ';
  }
}

/**
 * `{}` before the first text of rows that the replacements put after something that takes its
 * start as an argument (booktabs' rules take `[`, a row end `[` and `*`, where a rule stood
 * before), and before a first cell unwrapped from a `\multicolumn` whose text needs it. What each
 * row follows is read with every first cell held off by `{}`, as edit.ts `guardMoved` does.
 */
function guardFirsts(g: Grid, reps: Replacement[], types: ParseOptions['types']): void {
  const s = g.table.text;
  interface First {
    r: number;
    at: number;
    text: string;
    rep?: Replacement;
  }
  const firsts: First[] = [];
  g.rows.forEach((gr, r) => {
    const c = gr.row.cells[0];
    if (!c) return;
    const at = c.content.from;
    const rep = reps.find((x) => x.from === at && x.to > at);
    if (rep) {
      firsts.push({ r, at, text: rep.insert, rep });
      return;
    }
    if (reps.some((x) => x.from < at && at < x.to) || c.content.from === c.content.to) return;
    firsts.push({ r, at, text: s.slice(at, c.content.to) });
  });
  if (!firsts.length) return;
  const put = (list: Replacement[], at: number): void => {
    const same = list.find((x) => x.from === at && x.to === at);
    if (same) same.insert += '{}';
    else list.push({ from: at, to: at, insert: '{}' });
  };
  const held = reps.map((x) => ({ ...x }));
  for (const f of firsts) {
    if (f.rep) held[reps.indexOf(f.rep)]!.insert = `{}${f.rep.insert}`;
    else put(held, f.at);
  }
  const after = gridOf(parseTable(applyReplacements(s, held), { types }));
  for (const f of firsts) {
    const ch = f.text.replace(/^\s+/, '')[0];
    if (ch === undefined || !after.rows[f.r]) continue;
    const taken = takenBefore(after, f.r);
    if (!taken.includes(ch) && !leadsRow(f.text)) continue;
    if (f.rep) {
      f.rep.insert = guardText(f.rep.insert, taken);
      continue;
    }
    if (takenBefore(g, f.r).includes(ch) || leadsRow(f.text)) continue;
    put(reps, f.at);
  }
}

/** The map an edit would give, for callers that preview it: the text after the result, read again. */
export function bordersAfter(g: Grid, r: BorderResult, o: ParseOptions = {}): BorderMap | null {
  if (!r.ok) return null;
  return bordersOf(gridOf(parseTable(applyReplacements(g.table.text, r.replacements), o)));
}
