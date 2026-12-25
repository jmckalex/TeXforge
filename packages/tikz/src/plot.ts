/**
 * Plots (docs/22 §8, stage 8a): `plot[domain=a:b, samples=n, smooth, variable=\t] (\x, {f(\x)})` and
 * `plot coordinates {…}` read with the settings in force for them, and edited: the domain, the
 * samples, smooth or sharp, the expression (as text), and each point of `plot coordinates` (the
 * points are the match's vertices: match.ts ties them to the run and moveVertex moves them; here a
 * point is added or removed). `plot file` and `plot function` (gnuplot) stay shown, with a reason.
 *
 * A setting is read where TikZ takes it from: the plot's own options, else the last option list of
 * the statement before the plot, else the scopes it is in (innermost first), else the picture's;
 * else TikZ's default. It is written where it was found when that is the plot or its statement, and
 * otherwise added to the plot's own options, so that nothing else drawn changes.
 */
import type { Pt } from './capture.ts';
import type { Replacement } from './edit.ts';
import { moveVertex } from './edit.ts';
import type { ItemMatch, Vertex } from './match.ts';
import type { Coord, Option, Options, Picture, PlotOp, Scope, Span, Statement } from './parse.ts';
import { flatItems } from './parse.ts';
import { changed, groupEnd, isBlank, removeKey, setKey } from './texts.ts';

export type { PlotOp };

/** Where a setting was read: the plot's options, its statement's, a scope's, the picture's, or nowhere (TikZ's default). */
export type SettingFrom = 'plot' | 'statement' | 'scope' | 'picture' | 'default';

export interface PlotSetting {
  /** The value as written (a key alone: its key). */
  value: string;
  from: SettingFrom;
  option: Option | null;
  list: Options | null;
}

export interface PlotInfo {
  statement: Statement;
  op: PlotOp;
  /** The op's index in the statement. */
  index: number;
  source: 'coordinates' | 'expression';
  /** `domain=a:b` (default -5:5), and its two ends as written. */
  domain: PlotSetting & { start: string; end: string };
  /** `samples=n` (default 25). */
  samples: PlotSetting;
  /** The plot handler's key: `smooth`, `smooth cycle`, `sharp plot`, `sharp cycle`, `const plot`, … (default `sharp plot`). */
  handler: PlotSetting;
  /** `variable=\t` (default `\x`). */
  variable: PlotSetting;
  /** An expression's two parts, their spans (trimmed, braces kept). */
  expression: { x: Span; y: Span } | null;
}

const HANDLERS = new Set(['smooth', 'smooth cycle', 'sharp plot', 'sharp cycle', 'const plot', 'const plot mark left', 'const plot mark right', 'const plot mark mid', 'jump mark left', 'jump mark right', 'jump mark mid', 'xcomb', 'ycomb', 'polar comb', 'ybar', 'xbar', 'ybar interval', 'xbar interval', 'only marks']);

/** The plot operations of a statement, with their indexes. */
export function plotsOf(st: Statement): Array<{ op: PlotOp; index: number }> {
  return st.ops.flatMap((op, index) => (op.kind === 'plot' ? [{ op, index }] : []));
}

/** The option lists that apply to a plot, innermost first, with where each is. */
function listsFor(pic: Picture, st: Statement, op: PlotOp): Array<{ list: Options; from: SettingFrom }> {
  const out: Array<{ list: Options; from: SettingFrom }> = [];
  if (op.options) out.push({ list: op.options, from: 'plot' });
  const before = st.ops.slice(0, st.ops.indexOf(op)).filter((o): o is Options => o.kind === 'options');
  for (const l of before.reverse()) out.push({ list: l, from: 'statement' });
  const scopes: Scope[] = flatItems(pic.items).find((x) => x.item === st)?.scopes ?? [];
  for (const s of [...scopes].reverse()) if (s.options) out.push({ list: s.options, from: 'scope' });
  if (pic.options) out.push({ list: pic.options, from: 'picture' });
  return out;
}

function setting(text: string, lists: Array<{ list: Options; from: SettingFrom }>, match: (o: Option) => boolean, fallback: string, value: (o: Option) => string): PlotSetting {
  for (const { list, from } of lists) {
    const found = [...list.list].reverse().find(match);
    if (found) return { value: value(found), from, option: found, list };
  }
  return { value: fallback, from: 'default', option: null, list: null };
}

/** The two parts of a coordinate's inside, split at its comma outside groups: trimmed spans in the text. */
function parts(text: string, c: Coord): { x: Span; y: Span } | null {
  let d = 0;
  let at = -1;
  for (let k = c.inner.from; k < c.inner.to; k++) {
    const ch = text[k];
    if (ch === '\\') k++;
    else if (ch === '{' || ch === '(') d++;
    else if (ch === '}' || ch === ')') d--;
    else if (d === 0 && ch === ',') {
      if (at >= 0) return null;
      at = k;
    }
  }
  if (at < 0) return null;
  const trim = (a: number, b: number): Span => {
    while (a < b && isBlank(text[a])) a++;
    while (b > a && isBlank(text[b - 1])) b--;
    return { from: a, to: b };
  };
  return { x: trim(c.inner.from, at), y: trim(at + 1, c.inner.to) };
}

/** A plot of a statement read, with the settings in force for it. */
export function readPlot(text: string, pic: Picture, st: Statement, op: PlotOp): PlotInfo {
  const lists = listsFor(pic, st, op);
  const val = (o: Option): string => (o.value ? text.slice(o.value.from, o.value.to).trim() : o.key);
  const domain = setting(text, lists, (o) => o.key === 'domain' && !!o.value, '-5:5', val);
  const colon = domain.value.indexOf(':');
  return {
    statement: st,
    op,
    index: st.ops.indexOf(op),
    source: op.source,
    domain: { ...domain, start: colon < 0 ? domain.value : domain.value.slice(0, colon).trim(), end: colon < 0 ? '' : domain.value.slice(colon + 1).trim() },
    samples: setting(text, lists, (o) => o.key === 'samples' && !!o.value, '25', val),
    handler: setting(text, lists, (o) => HANDLERS.has(o.key) && !o.value, 'sharp plot', (o) => o.key),
    variable: setting(text, lists, (o) => o.key === 'variable' && !!o.value, '\\x', val),
    expression: op.expr ? parts(text, op.expr) : null,
  };
}

/** A key set for a plot: where it was read when that is the plot or its statement, else in the plot's own options (made after the word when it has none). */
function setForPlot(text: string, info: PlotInfo, s: PlotSetting, key: string, value: string | true): Replacement[] {
  if ((s.from === 'plot' || s.from === 'statement') && s.option && s.list) {
    if (s.option.key === key) return setKey(text, s.list, 0, key, value);
    // another key of the same kind (a handler): replaced by this one
    return changed(text, [{ from: s.option.span.from, to: s.option.span.to, insert: value === true ? key : `${key}=${value}` }]);
  }
  return setKey(text, info.op.options, info.op.word.to, key, value);
}

/** The domain `from:to` of a plot. */
export function setPlotDomain(text: string, info: PlotInfo, from: string | number, to: string | number): Replacement[] {
  const f = typeof from === 'number' ? String(from) : from.trim();
  const t = typeof to === 'number' ? String(to) : to.trim();
  return setForPlot(text, info, info.domain, 'domain', `${f}:${t}`);
}

/** The samples of a plot. Null for a number that is not a whole one of at least 2. */
export function setPlotSamples(text: string, info: PlotInfo, n: number): Replacement[] | null {
  if (!Number.isInteger(n) || n < 2) return null;
  return setForPlot(text, info, info.samples, 'samples', String(n));
}

/**
 * Smooth or sharp: `smooth` ↔ `sharp plot`, `smooth cycle` ↔ `sharp cycle`. Going sharp removes a
 * `smooth` of the plot's own (TikZ's default is sharp) and replaces one of its statement's; one from
 * further out is overridden in the plot's options. Null for another handler (a comb, bars, marks only).
 */
export function setPlotSmooth(text: string, info: PlotInfo, smooth: boolean): Replacement[] | null {
  const h = info.handler;
  const cycle = h.value.endsWith('cycle');
  if (!['smooth', 'smooth cycle', 'sharp plot', 'sharp cycle'].includes(h.value)) return null;
  const want = smooth ? (cycle ? 'smooth cycle' : 'smooth') : cycle ? 'sharp cycle' : 'sharp plot';
  if (h.value === want) return [];
  if (!smooth && want === 'sharp plot' && h.from === 'plot' && h.option && h.list) return removeKey(h.list, h.option);
  return setForPlot(text, info, h, want, true);
}

/**
 * An expression plot's parts as text: `x` and `y` (either kept when not given). A part with a comma or
 * parentheses outside braces is written in braces, as TikZ needs. Null for a plot of coordinates.
 */
export function setPlotExpression(text: string, info: PlotInfo, e: { x?: string; y?: string }): Replacement[] | null {
  const p = info.expression;
  if (!p) return null;
  const brace = (s: string): string => {
    const t = s.trim();
    if (t.startsWith('{') && groupEnd(t, 0) === t.length) return t;
    let d = 0;
    for (let k = 0; k < t.length; k++) {
      const c = t[k];
      if (c === '\\') k++;
      else if (c === '{') d++;
      else if (c === '}') d--;
      else if (d === 0 && (c === ',' || c === '(' || c === ')')) return `{${t}}`;
    }
    return t;
  };
  const reps: Replacement[] = [];
  if (e.x !== undefined) reps.push({ from: p.x.from, to: p.x.to, insert: brace(e.x) });
  if (e.y !== undefined) reps.push({ from: p.y.from, to: p.y.to, insert: brace(e.y) });
  return changed(text, reps);
}

/** The blanks the author writes between a plot's points. */
function pointSeparator(text: string, op: PlotOp): string {
  const pts = op.points ?? [];
  if (pts.length >= 2) return text.slice(pts[0]!.span.to, pts[1]!.span.from).replace(/%[^\n]*/g, '') || ' ';
  return ' ';
}

/** A point added to `plot coordinates` before point `at` (its length: at the end), written `(x,y)` as the author writes points. */
export function insertPlotPoint(text: string, op: PlotOp, at: number, point: string): Replacement[] | null {
  const pts = op.points;
  if (!pts || !op.list || at < 0 || at > pts.length || !/^\(.*\)$/.test(point.trim())) return null;
  const sep = pointSeparator(text, op);
  if (pts.length === 0) return [{ from: op.list.span.from + 1, to: op.list.span.from + 1, insert: point.trim() }];
  if (at < pts.length) return [{ from: pts[at]!.span.from, to: pts[at]!.span.from, insert: `${point.trim()}${sep}` }];
  const last = pts[pts.length - 1]!;
  return [{ from: last.span.to, to: last.span.to, insert: `${sep}${point.trim()}` }];
}

/** Point `at` of `plot coordinates` removed with the blanks before it (after it, for the first). Null when there is no such point. */
export function deletePlotPoint(text: string, op: PlotOp, at: number): Replacement[] | null {
  const pts = op.points;
  const p = pts?.[at];
  if (!pts || !p) return null;
  if (at > 0) return [{ from: pts[at - 1]!.span.to, to: p.span.to, insert: '' }];
  const next = pts[1];
  return [{ from: p.span.from, to: next ? next.span.from : p.span.to, insert: '' }];
}

/** A point of `plot coordinates` replaced by text (a form the drag cannot write, a node's name). */
export function setPlotPoint(text: string, op: PlotOp, at: number, point: string): Replacement[] | null {
  const p = op.points?.[at];
  if (!p || !/^\+{0,2}\(.*\)$/.test(point.trim())) return null;
  return changed(text, [{ from: p.span.from, to: p.span.to, insert: point.trim() }]);
}

/**
 * A point of `plot coordinates` dragged to `canvas`: moveVertex, except that `alone` keeps the
 * relative point after the plot in place only when this is the plot's last point (the path goes on
 * from the last point; the others move nothing after them).
 */
export function movePlotPoint(text: string, m: ItemMatch, v: Vertex, canvas: Pt, o: { alone?: boolean } = {}): Replacement[] | null {
  if (v.plot === undefined) return null;
  const st = m.item.kind === 'statement' ? m.item : null;
  const op = st?.ops[v.op];
  const last = op?.kind === 'plot' && op.points ? op.points.length - 1 : -1;
  return moveVertex(text, m, v, canvas, { alone: !!o.alone && v.plot === last });
}
