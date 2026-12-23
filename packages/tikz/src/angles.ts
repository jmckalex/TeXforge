/**
 * `in`/`out` and `bend` handles (docs/22 §5, the edge tool's "later" column; §8 stage 6): a to-path's
 * `out=`, `in=`, `relative`, `bend left=`/`bend right=`, `bend angle=` and `looseness` read, and
 * edits for dragging an angle handle (snapped to 5°) and the bend.
 *
 * TikZ's angles are in the frame before pgf's matrix (pt, not TikZ's vectors), measured as
 * directions leaving the start (`out`) and leaving the target back towards the curve (`in`).
 * `bend left=θ` is `relative, out=θ, in=180-θ` (`bend right=θ`: out=-θ), relative to the line from
 * the start's centre to the target's: absolute, out = α+θ and in = α+180-θ, α that line's
 * direction. The keys are read from the to's own bracket and from the statement's first one
 * (TikZ reads the statement's first, then the to's); handles write where the keys are.
 */
import type { Frame, Pt } from './capture.ts';
import type { Replacement } from './edit.ts';
import { optionsOf } from './edit.ts';
import { fromCanvas } from './geometry.ts';
import { insertLast, removeEntries, separatorOf, tidy } from './layout.ts';
import type { ItemMatch, PictureMatch } from './match.ts';
import type { Op, Option, Options, Statement } from './parse.ts';
import { normalAngle } from './transform.ts';

export type ToOp = Extract<Op, { kind: 'to' }>;

/** TikZ's defaults: `out=45, in=135` when only one is given; `bend left` alone bends by `bend angle`, 30. */
export const DEFAULT_BEND = 30;
const TO_KEYS = new Set(['out', 'in', 'relative', 'bend left', 'bend right', 'bend angle', 'looseness', 'in looseness', 'out looseness']);

export interface ToAngles {
  /** straight: none of the keys; bend: `bend left`/`bend right`; angles: `out`/`in`. */
  mode: 'straight' | 'bend' | 'angles';
  /** As written (relative to the line when `relative` is on). */
  out: number | null;
  in: number | null;
  relative: boolean;
  /** Signed: positive bends left, negative right; null without a bend. */
  bend: number | null;
  looseness: number | null;
  /** The bracket the handles write in: the to's own, or the statement's first (which TikZ reads first). */
  home: 'to' | 'statement';
  keys: Option[];
  editable: boolean;
  why?: string;
}

const num = (text: string, o: Option | undefined): number | null => {
  if (!o?.value) return null;
  const s = text.slice(o.value.from, o.value.to).replace(/^\{(.*)\}$/, '$1').trim();
  return /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : null;
};

/** The to-path keys of a list, in order. */
const toKeys = (list: Options | undefined): Option[] => (list?.list ?? []).filter((o) => TO_KEYS.has(o.key));

/** The statement's operations that are to-paths or edges. */
const toOps = (st: Statement): ToOp[] => st.ops.filter((o): o is ToOp => o.kind === 'to');

/** How a to-path or edge is curved: its keys, what they say, and whether handles may write them. */
export function toAnglesOf(text: string, st: Statement, op: ToOp): ToAngles {
  const own = toKeys(op.options);
  const first = optionsOf(st).list;
  const outer = first && first !== op.options ? toKeys(first) : [];
  // the statement's keys, then the to's: the later wins, as TikZ reads them
  const all = [...outer, ...own];
  const last = (k: string): Option | undefined => [...all].reverse().find((o) => o.key === k);
  const bendKey = [...all].reverse().find((o) => o.key === 'bend left' || o.key === 'bend right');
  const angle = num(text, last('bend angle')) ?? DEFAULT_BEND;
  let mode: ToAngles['mode'] = 'straight';
  let out: number | null = null;
  let inn: number | null = null;
  let relative = false;
  let bend: number | null = null;
  // in order, as TikZ sets them
  for (const o of all) {
    if (o.key === 'bend left' || o.key === 'bend right') {
      const b = o.value ? num(text, o) : angle;
      bend = b === null ? null : o.key === 'bend left' ? b : -b;
      out = bend;
      inn = bend === null ? null : 180 - bend;
      relative = true;
      mode = 'bend';
    } else if (o.key === 'out' || o.key === 'in') {
      const v = num(text, o);
      if (o.key === 'out') out = v;
      else inn = v;
      mode = 'angles';
    } else if (o.key === 'relative') relative = !o.value || text.slice(o.value.from, o.value.to).trim() === 'true';
  }
  if (mode === 'angles' && bendKey) bend = null;
  const looseness = num(text, last('looseness'));
  const home: ToAngles['home'] = own.length === 0 && outer.length > 0 ? 'statement' : 'to';
  const r: ToAngles = { mode, out, in: inn, relative, bend, looseness, home, keys: all, editable: true };
  const why = (w: string): ToAngles => Object.assign(r, { editable: false, why: w });
  if (all.some((o) => o.value && num(text, o) === null && o.key !== 'relative')) return why('an angle written as an expression or a macro: change it in the source');
  if (outer.length > 0 && own.length > 0) return why('set both on the statement and on the to-path: change it in the source');
  if (home === 'statement' && toOps(st).length > 1) return why('the statement’s keys curve all its to-paths: change it in the source');
  if (bendKey && bend === null) return why('a bend written as an expression: change it in the source');
  return r;
}

/** An angle snapped to a step (5° by default) and put in (-180, 180]. */
export const snapAngle = (deg: number, step = 5): number => normalAngle(Math.round(deg / step) * step);

/** The direction of a canvas vector in the frame before pgf's matrix, in degrees: what `out=` and `in=` mean. */
export function localAngle(frame: Frame, from: Pt, to: Pt): number | null {
  const a = fromCanvas(frame, from);
  const b = fromCanvas(frame, to);
  if (!a || !b || (a[0] === b[0] && a[1] === b[1])) return null;
  return (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
}

/** A to-path's ends on the canvas (the centres TikZ measures `relative` angles between) and the frame they are in. */
export interface ToGeometry {
  from: Pt;
  to: Pt;
  frame: Frame;
}

/**
 * The geometry of a statement's to-path from the match: the point the path was at before it and
 * its target, by their vertices (a node's centre for a node's name), and the frame. Null when the
 * statement is not editable or a vertex is missing.
 */
export function toGeometry(m: ItemMatch, st: Statement, op: ToOp, pm?: PictureMatch): ToGeometry | null {
  const i = st.ops.indexOf(op);
  if (i < 0 || m.status !== 'editable') return null;
  const target = m.vertices.find((v) => v.role === 'point' && v.op === i);
  const before = [...m.vertices].reverse().find((v) => v.role === 'point' && v.op < i);
  if (!target || !before) return null;
  const centre = (c: typeof target.coord, at: Pt): Pt => {
    if (c.form !== 'node' || !pm || !c.node) return at;
    for (const x of pm.items) for (const n of x.nodeMatches) if (n.spec.name?.text === c.node && n.cap.anchors.center) return n.cap.anchors.center;
    return at;
  };
  return { from: centre(before.coord, before.canvas), to: centre(target.coord, target.canvas), frame: target.frame };
}

/** The absolute directions (out, in) a to-path's keys give, in degrees in the frame before pgf's matrix. */
export function absoluteAngles(a: ToAngles, g: ToGeometry | null): { out: number; in: number } | null {
  const alpha = g ? localAngle(g.frame, g.from, g.to) : null;
  if (a.mode === 'straight') return alpha === null ? null : { out: normalAngle(alpha), in: normalAngle(alpha + 180) };
  const out = a.out ?? 45;
  const inn = a.in ?? 135;
  if (!a.relative) return { out, in: inn };
  if (alpha === null) return null;
  return { out: normalAngle(alpha + out), in: normalAngle(alpha + inn) };
}

/** The list the handles write in, and where a new one goes. */
function homeList(st: Statement, op: ToOp, a: ToAngles): { list: Options | undefined; at: number } {
  if (a.home === 'statement') return optionsOf(st);
  return { list: op.options, at: op.span.from + op.word.length };
}

const write = (v: number): string => String(Math.round(v * 100) / 100);

/** The keys of `a.keys` in `list` replaced by `entries` (the first one's place), or entries added. */
function replaceKeys(text: string, home: { list: Options | undefined; at: number }, keys: readonly Option[], entries: string[]): Replacement[] | null {
  const list = home.list;
  const mine = list ? keys.filter((k) => list.list.includes(k)) : [];
  if (!list) return entries.length ? [{ from: home.at, to: home.at, insert: `[${entries.join(', ')}]` }] : [];
  if (mine.length === 0) return entries.length ? [insertLast(text, list, entries.join(separatorOf(text, list)))] : [];
  if (entries.length === 0) return removeEntries(list, mine);
  const firstKey = mine[0]!;
  return tidy(text, [{ from: firstKey.span.from, to: firstKey.span.to, insert: entries.join(separatorOf(text, list)) }, ...removeEntries(list, mine.slice(1))]);
}

/**
 * Drag a to-path's `out` or `in` handle to a direction (degrees in the frame before pgf's matrix,
 * as `localAngle` gives from the canvas), snapped to `step` (5°). Absolute `out=`/`in=` replace a
 * bend or a straight path (the other angle kept as it was drawn, to the degree); with `relative`
 * on, the angle is written relative to the line. `g` is needed for a bend, a straight path and
 * `relative` (`toGeometry`). Null when the keys are read only or the geometry is missing.
 */
export function setToAngle(text: string, st: Statement, op: ToOp, which: 'out' | 'in', deg: number, g: ToGeometry | null = null, step = 5): Replacement[] | null {
  const a = toAnglesOf(text, st, op);
  if (!a.editable) return null;
  const want = snapAngle(deg, step);
  const home = homeList(st, op, a);
  if (a.mode === 'angles') {
    const alpha = a.relative ? (g ? localAngle(g.frame, g.from, g.to) : null) : 0;
    if (alpha === null) return null;
    // relative: the number written is the one snapped
    const value = write(a.relative ? snapAngle(deg - alpha, step) : want);
    const key = [...a.keys].reverse().find((o) => o.key === which && home.list?.list.includes(o));
    if (key?.value) return tidy(text, [{ from: key.value.from, to: key.value.to, insert: value }]);
    const list = home.list;
    if (!list) return [{ from: home.at, to: home.at, insert: `[${which}=${value}]` }];
    return [insertLast(text, list, `${which}=${value}`)];
  }
  const abs = absoluteAngles(a, g);
  if (!abs) return null;
  const out = which === 'out' ? want : Math.round(abs.out);
  const inn = which === 'in' ? want : Math.round(abs.in);
  // the bend's keys (and a `relative` it would leave on) go; out and in take the first one's place
  const gone = a.keys.filter((o) => o.key === 'bend left' || o.key === 'bend right' || o.key === 'bend angle' || o.key === 'relative');
  return replaceKeys(text, home, gone, [`out=${write(normalAngle(out))}`, `in=${write(normalAngle(inn))}`]);
}

/**
 * Set a to-path's bend: `bend left=θ` for a positive amount, `bend right=θ` for a negative one,
 * none (a straight to-path) for 0; snapped to `step` (5°). It replaces `out`/`in` and `relative`;
 * `looseness` stays. Null when the keys are read only.
 */
export function setBend(text: string, st: Statement, op: ToOp, amount: number, step = 5): Replacement[] | null {
  const a = toAnglesOf(text, st, op);
  if (!a.editable) return null;
  const b = Math.max(-180, Math.min(180, Math.round(amount / step) * step));
  if (a.mode === 'bend' && a.bend === b) return [];
  if (a.mode === 'straight' && b === 0) return [];
  const home = homeList(st, op, a);
  const gone = a.keys.filter((o) => o.key === 'bend left' || o.key === 'bend right' || o.key === 'out' || o.key === 'in' || o.key === 'relative');
  const entries = b === 0 ? [] : [`bend ${b > 0 ? 'left' : 'right'}=${Math.abs(b)}`];
  return replaceKeys(text, home, gone, entries);
}

/** Set a to-path's `looseness` (1, TikZ's default, removes it), to a tenth. Null when read only or not positive. */
export function setLooseness(text: string, st: Statement, op: ToOp, value: number): Replacement[] | null {
  const a = toAnglesOf(text, st, op);
  if (!a.editable || !(value > 0)) return null;
  const v = Math.round(value * 10) / 10;
  const home = homeList(st, op, a);
  const keys = a.keys.filter((o) => o.key === 'looseness');
  return replaceKeys(text, home, keys, Math.abs(v - 1) < 1e-9 ? [] : [`looseness=${v}`]);
}

/** TikZ's control distance: 0.3915 of the distance between the ends, times the looseness. */
const CONTROL = 0.3915;

/**
 * Where a to-path's control points are on the canvas, from its ends and absolute angles (the ends
 * as given: TikZ starts a node's curve at its border, so the window may prefer the captured path's
 * own supports). For drawing the out and in handles.
 */
export function controlPoints(g: ToGeometry, abs: { out: number; in: number }, looseness = 1): [Pt, Pt] | null {
  const a = fromCanvas(g.frame, g.from);
  const b = fromCanvas(g.frame, g.to);
  if (!a || !b) return null;
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]) * CONTROL * looseness;
  const at = (p: Pt, deg: number): Pt => {
    const t = (deg * Math.PI) / 180;
    const q: Pt = [p[0] + d * Math.cos(t), p[1] + d * Math.sin(t)];
    const f = g.frame;
    return [f[0] * q[0] + f[2] * q[1] + f[4], f[1] * q[0] + f[3] * q[1] + f[5]];
  };
  return [at(a, abs.out), at(b, abs.in)];
}

/**
 * The bend that puts a symmetric to-path's middle through a canvas point (the bend handle dragged
 * there), in degrees, positive to the left of the line from start to target, snapped to `step`.
 * The middle of the curve lies 0.75 × 0.3915 × looseness × sin θ of the ends' distance off the line.
 */
export function bendThrough(g: ToGeometry, p: Pt, looseness = 1, step = 5): number | null {
  const a = fromCanvas(g.frame, g.from);
  const b = fromCanvas(g.frame, g.to);
  const q = fromCanvas(g.frame, p);
  if (!a || !b || !q) return null;
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (L < 1e-9) return null;
  // signed distance of q from the line, positive on the left
  const h = ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / L;
  const s = h / (0.75 * CONTROL * looseness * L);
  const deg = (Math.asin(Math.max(-1, Math.min(1, s))) * 180) / Math.PI;
  return Math.round(deg / step) * step;
}

/** The middle of a symmetric bent to-path on the canvas: where the bend handle is drawn. */
export function bendHandle(g: ToGeometry, bend: number, looseness = 1): Pt | null {
  const a = fromCanvas(g.frame, g.from);
  const b = fromCanvas(g.frame, g.to);
  if (!a || !b) return null;
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const h = 0.75 * CONTROL * looseness * L * Math.sin((bend * Math.PI) / 180);
  const m: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const n: Pt = L < 1e-9 ? [0, 0] : [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
  const q: Pt = [m[0] + h * n[0], m[1] + h * n[1]];
  const f = g.frame;
  return [f[0] * q[0] + f[2] * q[1] + f[4], f[1] * q[0] + f[3] * q[1] + f[5]];
}
