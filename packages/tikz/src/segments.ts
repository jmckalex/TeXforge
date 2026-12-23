/**
 * A path's segments (docs/22 §8, "Segments, as built"): the operations of a path statement that join
 * two points (`--`, `-|`, `|-`, `.. controls ..`, `to`, `edge`, `-- cycle`), in order, with the nodes
 * that sit on each, and the Inspector's edits of them, each a list of replacements of the picture's
 * text or why not, in the window's words:
 *
 * - Curve: a straight segment (`--`, a straight to-path) becomes `.. controls (c1) and (c2) ..` with
 *   absolute controls a third of the way in from each end and to the left, where `bend left` would
 *   put them, snapped to the grid; a corner (`-|`) becomes the curve that rounds it; a bent to-path
 *   keeps its shape (its controls as TeX drew them).
 * - Straighten: a curve, a bent to-path or a corner becomes `--`.
 * - Split: a point in the middle (a corner's turn; a curve split exactly, by de Casteljau at t = ½).
 * - Remove Point: the two segments at a plain point joined (two curves split at a point join back
 *   into the curve they came from).
 * - Add Segment: an open path that ends at a point goes on by one segment, the way it was going.
 *
 * The nodes on a segment stay where they were: on the half that holds them, their `pos` rescaled
 * and written (TikZ's default ½ included) when it changes. Geometry comes from the run: each segment
 * as TeX drew it (the statement's soft path walked in step with its operations: a node's end is its
 * border), else its vertices. New numbers are written as the drawing tools write points: in the
 * frame in force there, the segment's own unit, rounded to 0.3 pt.
 */
import type { ToAngles, ToOp } from './angles.ts';
import { toAnglesOf } from './angles.ts';
import type { Frame, Pt } from './capture.ts';
import { softPath, toCanvas } from './capture.ts';
import type { Replacement } from './edit.ts';
import { applyReplacements, optionsOf, setOption } from './edit.ts';
import { fromCanvas, near, UNIT } from './geometry.ts';
import { removeEntries } from './layout.ts';
import type { ItemMatch } from './match.ts';
import type { Coord, NodeSpec, Op, Option, Span, Statement } from './parse.ts';
import type { Manner } from './write.ts';
import { coordText } from './write.ts';

export type SegmentKind = 'line' | 'corner' | 'curve' | 'to' | 'edge' | 'cycle';

type SegmentOp = Extract<Op, { kind: 'line' }> | Extract<Op, { kind: 'curve' }> | ToOp;

export interface SegmentNode {
  spec: NodeSpec;
  /** Written in the operation, between its word and its target; else a node operation after the target. */
  inside: boolean;
  /** TikZ's time on the segment (`pos`); inside, ½ when none is written; null after the target without one (it sits at the target). */
  pos: number | null;
  /** The option that gives it (`pos=`, `midway`, `near end`, …), when one is written. */
  key: Option | null;
  /** False when TeX computes it here: an expression, or inside without a `pos` of its own when the path's options set one. */
  known: boolean;
}

export interface PathSegment {
  /** Its place among the statement's segments. */
  index: number;
  /** Its operation's index in the statement. */
  op: number;
  kind: SegmentKind;
  /** The operation that put its start (a coordinate or the segment before); -1 when there is none. */
  from: number;
  /** Its start's coordinate: null when there is none, or where a shape, a plot or a cycle left the path. */
  start: Coord | null;
  /** Its target: null for `-- cycle`. */
  target: Coord | null;
  /** The nodes on it, in order: inside the operation, then the node operations after its target. */
  nodes: SegmentNode[];
  /** A to-path's or an edge's keys (angles.ts). */
  angles?: ToAngles;
}

/** The commands whose statements are paths of segments (a `\node` or `\coordinate` is not). */
const PATHS = new Set(['path', 'draw', 'fill', 'filldraw', 'clip', 'shade', 'shadedraw', 'pattern', 'useasboundingbox']);
/** The keys that give a node's time on a segment, and the time each gives (`pos` its value). */
const POS = new Map<string, number | null>([
  ['pos', null],
  ['midway', 0.5],
  ['near start', 0.25],
  ['near end', 0.75],
  ['very near start', 0.125],
  ['very near end', 0.875],
  ['at start', 0],
  ['at end', 1],
]);
/** A to-path's own keys (angles.ts reads them); any other key in its bracket makes it the author's to change. */
const TO_KEYS = new Set(['out', 'in', 'relative', 'bend left', 'bend right', 'bend angle', 'looseness', 'in looseness', 'out looseness']);
/** The keys that make a to-path curved (TikZ switches to its curve path for each). */
const CURVING = new Set(['out', 'in', 'bend left', 'bend right', 'looseness', 'in looseness', 'out looseness']);

const PLAIN_NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)$/;

/** A node's `pos` as written: its time, the option, and whether the time can be read. */
function posOf(text: string, spec: NodeSpec): { pos: number | null; key: Option | null; known: boolean } {
  const all = [...(spec.options?.list ?? []), ...(spec.options2?.list ?? [])];
  const key = [...all].reverse().find((o) => POS.has(o.key)) ?? null;
  if (!key) return { pos: null, key: null, known: true };
  if (key.key !== 'pos') return { pos: POS.get(key.key)!, key, known: true };
  const v = key.value ? text.slice(key.value.from, key.value.to).replace(/^\{(.*)\}$/s, '$1').trim() : '';
  return PLAIN_NUMBER.test(v) ? { pos: Number(v), key, known: true } : { pos: null, key, known: false };
}

/**
 * The segments of a path statement read whole, in order; none for a statement that is not a path (a
 * `\node`, a `\matrix`, one read in part). An edge leaves the path where it was; a shape, a plot or a
 * cycle leaves it where the next segment's start is not written.
 */
export function pathSegments(text: string, st: Statement): PathSegment[] {
  if (!st.whole || !PATHS.has(st.command)) return [];
  // a `pos` in the path's options is the default for the nodes inside its operations
  const set = st.ops.some((o) => o.kind === 'options' && o.list.some((x) => POS.has(x.key)));
  const out: PathSegment[] = [];
  let cur: { op: number; coord: Coord | null } | null = null;
  let last: PathSegment | null = null;
  st.ops.forEach((op, i) => {
    switch (op.kind) {
      case 'options':
        last = null;
        return;
      case 'coord':
        cur = { op: i, coord: op };
        last = null;
        return;
      case 'nodespec': {
        // a node after a segment's target belongs to it (with a pos, on it; without, at its target)
        if (last && !op.at) {
          const p = posOf(text, op);
          last.nodes.push({ spec: op, inside: false, pos: p.pos, key: p.key, known: p.known });
        }
        return;
      }
      case 'line':
      case 'curve':
      case 'to': {
        const kind: SegmentKind = op.kind === 'line' ? (op.target === 'cycle' ? 'cycle' : op.via === '--' ? 'line' : 'corner') : op.kind === 'curve' ? 'curve' : op.word === 'edge' ? 'edge' : 'to';
        const nodes = op.nodes.map((spec): SegmentNode => {
          const p = posOf(text, spec);
          return { spec, inside: true, pos: p.pos ?? 0.5, key: p.key, known: p.known && (p.key !== null || !set) };
        });
        const target = op.target === 'cycle' ? null : op.target;
        const seg: PathSegment = { index: out.length, op: i, kind, from: cur?.op ?? -1, start: cur?.coord ?? null, target, nodes };
        if (op.kind === 'to') seg.angles = toAnglesOf(text, st, op);
        out.push(seg);
        if (kind === 'edge') {
          last = null;
          return;
        }
        cur = { op: i, coord: target };
        last = seg;
        return;
      }
      default:
        cur = { op: i, coord: null };
        last = null;
    }
  });
  return out;
}

/** Whether a to-path (or an edge) is curved: one of TikZ's curving keys is set for it. */
export function toCurved(seg: PathSegment): boolean {
  return !!seg.angles && seg.angles.keys.some((o) => CURVING.has(o.key));
}

// ---------------------------------------------------------------- geometry

/** A segment as TeX drew it, on the canvas. */
export interface SegmentShape {
  /** Its start and end (a node's border). */
  p0: Pt;
  p3: Pt;
  /** A curve's (a bent to-path's) controls. */
  c1?: Pt;
  c2?: Pt;
  /** A corner's turn. */
  corner?: Pt;
  /** The frame in force at its operation: new coordinates for it are written in it. */
  frame: Frame;
}

const SOFT = new Set(['moveto', 'lineto', 'curvetosupporta', 'curvetosupportb', 'curveto', 'closepath', 'rectcorner', 'rectsize']);

/**
 * Each segment as TeX drew it, by its operation's index: the statement's soft path walked in step
 * with its operations (a segment from a node starts with a moveto at its border), checked against
 * the plain targets' vertices; where that fails, straight lines and curves from their vertices.
 * Empty without a match. Edges have none (each is a path of its own).
 */
export function segmentShapes(st: Statement, segs: readonly PathSegment[], m: ItemMatch | null): Map<number, SegmentShape> {
  const out = new Map<number, SegmentShape>();
  if (!m || m.status !== 'editable') return out;
  const point = (op: number) => m.vertices.find((v) => v.role === 'point' && v.op === op);
  const frameAt = (op: number): Frame | null => (point(op) ?? m.vertices.find((v) => v.op === op) ?? [...m.vertices].reverse().find((v) => v.op < op) ?? m.vertices[0])?.frame ?? null;
  const bySeg = new Map(segs.map((s) => [s.op, s]));
  const soft = m.statements.length === 1 && m.statements[0]!.path ? softPath(m.statements[0]!.path).filter((e) => SOFT.has(e[0])) : [];
  let k = 0;
  let last: Pt | null = null;
  let ok = soft.length > 0;
  const take = (kind: string): Pt | null => {
    const e = soft[k];
    if (!e || e[0] !== kind) {
      ok = false;
      return null;
    }
    k++;
    return [e[1], e[2]];
  };
  const moveto = (): void => {
    while (soft[k]?.[0] === 'moveto') {
      last = [soft[k]![1], soft[k]![2]];
      k++;
    }
  };
  for (let i = 0; i < st.ops.length && ok; i++) {
    const op = st.ops[i]!;
    if (op.kind === 'options' || op.kind === 'nodespec') continue;
    if (op.kind === 'coord') {
      moveto();
      continue;
    }
    const seg = bySeg.get(i);
    // a shape or a plot: the walk stops there
    if (!seg) break;
    if (seg.kind === 'edge') continue;
    moveto();
    const p0 = last as Pt | null;
    const frame = frameAt(i);
    let shape: SegmentShape | null = null;
    if (seg.kind === 'cycle') {
      const p = take('closepath');
      if (p && p0 && frame) shape = { p0, p3: p, frame };
    } else if (seg.kind === 'corner') {
      const c = take('lineto');
      const p = take('lineto');
      if (c && p && p0 && frame) shape = { p0, p3: p, corner: c, frame };
    } else if (seg.kind === 'curve' || (seg.kind === 'to' && soft[k]?.[0] === 'curvetosupporta')) {
      const a = take('curvetosupporta');
      const b = take('curvetosupportb');
      const p = take('curveto');
      if (a && b && p && p0 && frame) shape = { p0, c1: a, c2: b, p3: p, frame };
    } else {
      const p = take('lineto');
      if (p && p0 && frame) shape = { p0, p3: p, frame };
    }
    if (!shape) break;
    // a target written as numbers is where TeX put it, or the walk has lost its way
    const v = point(i);
    if (seg.target && (seg.target.form === 'xy' || seg.target.form === 'polar') && v && !near(v.canvas, shape.p3, 0.5)) break;
    out.set(i, shape);
    last = shape.p3;
  }
  for (const seg of segs) {
    if (out.has(seg.op)) continue;
    const frame = frameAt(seg.op);
    const end = point(seg.op);
    const start = seg.from >= 0 ? point(seg.from) : undefined;
    if (!frame || !end) continue;
    if (seg.kind === 'line' && start) out.set(seg.op, { p0: start.canvas, p3: end.canvas, frame });
    else if (seg.kind === 'curve') {
      const cs = m.vertices.filter((v) => v.role === 'control' && v.op === seg.op);
      const c1 = cs[0];
      if (c1?.toward) out.set(seg.op, { p0: c1.toward, c1: c1.canvas, c2: (cs[1] ?? c1).canvas, p3: cs[1]?.toward ?? end.canvas, frame });
    }
  }
  return out;
}

// ---------------------------------------------------------------- the edits

export interface SegmentContext {
  text: string;
  st: Statement;
  segments: PathSegment[];
  /** From the run (segmentShapes); empty when the canvas does not show this text. */
  shapes: Map<number, SegmentShape>;
  /** The unit new numbers are written in when the segment's own coordinates do not say ('' for TikZ's vectors). */
  unit: Manner['unit'];
  /** The grid's step in the picture's units (TikZ's vectors); 0: no snapping. */
  grid: number;
}

export type SegmentEdit = { reps: Replacement[] } | { why: string };

/** The context of a statement's segment edits: its segments, and their shapes from its match (null: none yet). */
export function segmentContext(text: string, st: Statement, m: ItemMatch | null, o: { unit: Manner['unit']; grid: number }): SegmentContext {
  const segments = pathSegments(text, st);
  return { text, st, segments, shapes: segmentShapes(st, segments, m), unit: o.unit, grid: o.grid };
}

export const EDGE_WHY = 'An edge operation draws a path of its own: it takes no controls or points';
export const NO_SHAPE_WHY = 'Not typeset as this text yet, or drawn in a way the editor cannot follow';
const NOT_WRITTEN = 'Its points cannot be written in the picture’s coordinates here';

const no = (why: string): SegmentEdit => ({ why });

const lerp = (a: Pt, b: Pt, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const dist = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const src = (text: string, sp: Span): string => text.slice(sp.from, sp.to);
const words = (parts: string[]): string => parts.filter(Boolean).join(' ');
const posText = (v: number): string => String(Math.round(v * 1000) / 1000);

/** The unit a segment's new numbers are written in: its own coordinates', else the picture's. */
function unitOf(ctx: SegmentContext, seg: PathSegment): Manner['unit'] {
  const own = (c: Coord | null): Manner['unit'] | null => {
    if (!c || c.form !== 'xy' || !c.nums || c.nums[0].unit !== c.nums[1].unit) return null;
    const u = c.nums[0].unit;
    return u === '' || u === 'cm' || u === 'mm' || u === 'pt' || u === 'in' ? u : null;
  };
  return own(seg.target) ?? own(seg.start) ?? ctx.unit;
}

/** The largest of 1, 2, 2.5 and 5 times a power of ten that is at most `x` (hands.ts's niceStep). */
function niceStep(x: number): number {
  if (!(x > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  for (const k of [5, 2.5, 2, 1]) if (k * p <= x * (1 + 1e-4)) return k * p;
  return p;
}

/** The grid's step in a unit, and its length in pt; null without snapping. */
function gridIn(ctx: SegmentContext, frame: Frame, unit: Manner['unit']): { step: number; pt: number } | null {
  if (!(ctx.grid > 0)) return null;
  const scale = Math.sqrt(Math.abs(frame[0] * frame[3] - frame[1] * frame[2])) || 1;
  const vector = Math.hypot(frame[6], frame[7]) || UNIT.cm!;
  if (unit === '') return { step: ctx.grid, pt: ctx.grid * vector * scale };
  const per = UNIT[unit]!;
  const step = niceStep((ctx.grid * vector) / per);
  return { step, pt: step * per * scale };
}

/** A canvas point as a coordinate of the segment's frame and unit; on the grid when snapping and the grid's step is at most `snapTo` pt (null: never). */
function written(ctx: SegmentContext, seg: PathSegment, frame: Frame, p: Pt, snapTo: number | null = null): string | null {
  const unit = unitOf(ctx, seg);
  const g = snapTo === null ? null : gridIn(ctx, frame, unit);
  return coordText(frame, p, unit, g && g.pt <= snapTo! ? g.step : null);
}

/**
 * A node's text, its `pos` set to `pos` when that changes it: the option giving it replaced, or
 * `pos=` added; a `pos=` that comes back to ½ inside an operation (TikZ's default there) taken out.
 */
function nodeText(text: string, n: SegmentNode, time: number | null, inside = n.inside): string {
  const own = src(text, n.spec.span);
  const pos = time === null ? null : Number(posText(time));
  if (pos === null || (n.pos !== null && Math.abs(n.pos - pos) < 1e-9 && inside === n.inside)) return own;
  const list = n.key ? [n.spec.options, n.spec.options2].find((l) => l?.list.includes(n.key!)) : undefined;
  // the author's form kept: a place written as a word (near end) stays a word when the new one has one
  const word = n.key && n.key.key !== 'pos' ? [...POS].find(([, v]) => v !== null && Math.abs(v - pos) < 1e-9)?.[0] : undefined;
  const reps =
    inside && n.key?.key === 'pos' && list && Math.abs(pos - 0.5) < 1e-9
      ? removeEntries(list, [n.key])
      : n.key
        ? [{ from: n.key.span.from, to: n.key.span.to, insert: word ?? `pos=${posText(pos)}` }]
        : setOption(text, n.spec, 'pos', posText(pos));
  const at = n.spec.span.from;
  return applyReplacements(own, reps.map((r) => ({ from: r.from - at, to: r.to - at, insert: r.insert })));
}

/** A node after a target, taken out with the blanks before it. */
function takeOut(st: Statement, spec: NodeSpec): Replacement {
  const i = st.ops.indexOf(spec);
  const before = st.ops[i - 1];
  return { from: before ? before.span.to : spec.span.from, to: spec.span.to, insert: '' };
}

/** A node after a target with its pos rescaled, in place. */
function rescaled(text: string, n: SegmentNode, pos: number): Replacement[] {
  const t = nodeText(text, n, pos);
  return t === src(text, n.spec.span) ? [] : [{ from: n.spec.span.from, to: n.spec.span.to, insert: t }];
}

const targetText = (text: string, seg: PathSegment): string => (seg.target ? src(text, seg.target.span) : 'cycle');
const lineText = (nodes: string[], target: string): string => words(['--', ...nodes, target]);
const curveText = (c1: string, c2: string, nodes: string[], target: string): string => words(['.. controls', c1, 'and', c2, '..', ...nodes, target]);

/** Why a to-path's keys are the author's to change (null: the edits may rewrite it). */
function toRefusal(ctx: SegmentContext, seg: PathSegment): string | null {
  const op = ctx.st.ops[seg.op] as ToOp;
  const a = seg.angles;
  if (a && !a.editable) {
    const why = (a.why ?? 'its curve is set in a way the editor does not read: change it in the source').replace(/in the source$/, 'in the source pane');
    return why[0]!.toUpperCase() + why.slice(1);
  }
  const other = op.options?.list.filter((o) => !TO_KEYS.has(o.key)) ?? [];
  if (other.length > 0) return `The to-path has options of its own (${other.map((o) => o.key).join(', ')}): change it in the source pane`;
  return null;
}

/** The to-path keys a rewritten to-path leaves behind in the statement's first option list, taken out. */
function statementKeysGone(ctx: SegmentContext, seg: PathSegment): Replacement[] {
  if (seg.kind !== 'to' || !seg.angles) return [];
  const op = ctx.st.ops[seg.op] as ToOp;
  const first = optionsOf(ctx.st).list;
  if (!first || first === op.options) return [];
  const keys = seg.angles.keys.filter((o) => first.list.includes(o));
  return removeEntries(first, keys);
}

/** The first node on a segment whose time TeX computes, as words, or null. */
function unknownNode(text: string, seg: PathSegment): string | null {
  const n = seg.nodes.find((x) => !x.known);
  if (!n) return null;
  return n.key ? `A node on it is placed at ${src(text, n.key.span)}, which TeX computes: change it in the source pane` : 'A node on it is placed by the path’s own pos: change it in the source pane';
}

/** A segment as a cubic (a line's controls a third of the way in), on the canvas. */
function cubicOf(seg: PathSegment, s: SegmentShape): [Pt, Pt, Pt, Pt] {
  if (s.c1 && s.c2) return [s.p0, s.c1, s.c2, s.p3];
  if (seg.kind === 'corner' && s.corner) return [s.p0, lerp(s.p0, s.corner, 2 / 3), lerp(s.p3, s.corner, 2 / 3), s.p3];
  return [s.p0, lerp(s.p0, s.p3, 1 / 3), lerp(s.p0, s.p3, 2 / 3), s.p3];
}

/** De Casteljau at t: the two halves of a cubic. */
export function splitCubic([p0, p1, p2, p3]: readonly [Pt, Pt, Pt, Pt], t: number): [[Pt, Pt, Pt, Pt], [Pt, Pt, Pt, Pt]] {
  const a = lerp(p0, p1, t);
  const b = lerp(p1, p2, t);
  const c = lerp(p2, p3, t);
  const d = lerp(a, b, t);
  const e = lerp(b, c, t);
  const q = lerp(d, e, t);
  return [
    [p0, a, d, q],
    [q, e, c, p3],
  ];
}

/** The controls `bend left` would give a segment from p0 to p3 (out 30° to the left, in 150°, 0.3915 of the distance), on the canvas. */
function bentControls(s: SegmentShape): [Pt, Pt] | null {
  const a = fromCanvas(s.frame, s.p0);
  const b = fromCanvas(s.frame, s.p3);
  if (!a || !b) return null;
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (L < 1e-6) return null;
  const alpha = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const d = 0.3915 * L;
  const out = alpha + Math.PI / 6;
  const inn = alpha + Math.PI - Math.PI / 6;
  return [toCanvas(s.frame, [a[0] + d * Math.cos(out), a[1] + d * Math.sin(out)]), toCanvas(s.frame, [b[0] + d * Math.cos(inn), b[1] + d * Math.sin(inn)])];
}

/**
 * Curve: a straight segment as `.. controls (c1) and (c2) ..` (a third of the way in from each end and
 * to the left, as `bend left` would put them; snapped to the grid when it is fine enough), a corner as
 * the curve that rounds it, a bent to-path as the curve TeX drew for it. The nodes inside stay, their
 * times now on the curve; the target stays as written.
 */
export function curveSegment(ctx: SegmentContext, index: number): SegmentEdit {
  const seg = ctx.segments[index];
  if (!seg) return no('No such segment');
  if (seg.kind === 'edge') return no(EDGE_WHY);
  if (seg.kind === 'curve') return no('Already a curve: drag its control points');
  if (seg.kind === 'cycle') return no('It closes the path (cycle): curve it in the source pane');
  if (seg.kind === 'to') {
    const r = toRefusal(ctx, seg);
    if (r) return no(r);
  }
  const s = ctx.shapes.get(seg.op);
  if (!s) return no(NO_SHAPE_WHY);
  let c1: string | null;
  let c2: string | null;
  if (seg.kind === 'to' && s.c1 && s.c2) {
    c1 = written(ctx, seg, s.frame, s.c1);
    c2 = written(ctx, seg, s.frame, s.c2);
  } else if (seg.kind === 'corner' && s.corner) {
    c1 = written(ctx, seg, s.frame, lerp(s.p0, s.corner, 2 / 3));
    c2 = written(ctx, seg, s.frame, lerp(s.p3, s.corner, 2 / 3));
  } else {
    const cs = bentControls(s);
    if (!cs) return no('Its ends are at one place: it has no direction to curve from');
    const length = dist(s.p0, s.p3);
    // on the grid when it is fine enough not to flatten the curve
    c1 = written(ctx, seg, s.frame, cs[0], length / 4);
    c2 = written(ctx, seg, s.frame, cs[1], length / 4);
  }
  if (!c1 || !c2) return no(NOT_WRITTEN);
  const op = ctx.st.ops[seg.op] as SegmentOp;
  const nodes = seg.nodes.filter((n) => n.inside).map((n) => src(ctx.text, n.spec.span));
  return { reps: [{ from: op.span.from, to: op.span.to, insert: curveText(c1, c2, nodes, targetText(ctx.text, seg)) }, ...statementKeysGone(ctx, seg)] };
}

/** Straighten: a curve, a bent to-path or a corner as `--`; the nodes and the target stay as written. */
export function straightenSegment(ctx: SegmentContext, index: number): SegmentEdit {
  const seg = ctx.segments[index];
  if (!seg) return no('No such segment');
  if (seg.kind === 'edge') return no(EDGE_WHY);
  if (seg.kind === 'line' || seg.kind === 'cycle') return no('Already straight');
  const op = ctx.st.ops[seg.op] as SegmentOp;
  if (seg.kind === 'corner') return { reps: [{ from: op.span.from, to: op.span.from + 2, insert: '--' }] };
  if (seg.kind === 'to') {
    if (!toCurved(seg)) return no('Already straight');
    const r = toRefusal(ctx, seg);
    if (r) return no(r);
  }
  const nodes = seg.nodes.filter((n) => n.inside).map((n) => src(ctx.text, n.spec.span));
  return { reps: [{ from: op.span.from, to: op.span.to, insert: lineText(nodes, targetText(ctx.text, seg)) }, ...statementKeysGone(ctx, seg)] };
}

/**
 * Split: a point in the middle of a segment, making two (`-- (m) --`): a straight segment's middle, a
 * corner's turn, a curve (and a bent to-path) split exactly at t = ½ into two curves. The nodes on
 * it stay where they were: on the half that holds them (one at the middle on the first, at its end),
 * their pos doubled or doubled less one. The new point is not snapped: the shape does not change.
 */
export function splitSegment(ctx: SegmentContext, index: number): SegmentEdit {
  const seg = ctx.segments[index];
  if (!seg) return no('No such segment');
  if (seg.kind === 'edge') return no(EDGE_WHY);
  if (seg.target?.rel) return no(`Its end is relative (${src(ctx.text, seg.target.span)}): it would count from the new point`);
  if (seg.kind === 'to') {
    const r = toRefusal(ctx, seg);
    if (r) return no(r);
  }
  const unknown = unknownNode(ctx.text, seg);
  if (unknown) return no(unknown);
  const s = ctx.shapes.get(seg.op);
  if (!s) return no(NO_SHAPE_WHY);
  const text = ctx.text;
  const first: string[] = [];
  const second: string[] = [];
  const reps: Replacement[] = [];
  for (const n of seg.nodes) {
    if (n.inside) {
      const p = n.pos!;
      if (p <= 0.5) first.push(nodeText(text, n, 2 * p));
      else second.push(nodeText(text, n, 2 * p - 1));
    } else if (n.pos !== null) {
      // after the target: it refers to the second half now; one on the first half goes into it
      if (n.pos < 0.5) {
        first.push(nodeText(text, n, 2 * n.pos, true));
        reps.push(takeOut(ctx.st, n.spec));
      } else reps.push(...rescaled(text, n, 2 * n.pos - 1));
    }
  }
  const target = targetText(text, seg);
  let insert: string;
  if (s.c1 && s.c2) {
    const [l, r] = splitCubic([s.p0, s.c1, s.c2, s.p3], 0.5);
    const w = [l[1], l[2], l[3], r[1], r[2]].map((p) => written(ctx, seg, s.frame, p));
    if (w.some((x) => x === null)) return no(NOT_WRITTEN);
    insert = `${curveText(w[0]!, w[1]!, first, w[2]!)} ${curveText(w[3]!, w[4]!, second, target)}`;
  } else {
    const m = seg.kind === 'corner' && s.corner ? s.corner : lerp(s.p0, s.p3, 0.5);
    const mt = written(ctx, seg, s.frame, m);
    if (!mt) return no(NOT_WRITTEN);
    insert = `${lineText(first, mt)} ${lineText(second, target)}`;
  }
  const op = ctx.st.ops[seg.op] as SegmentOp;
  return { reps: [{ from: op.span.from, to: op.span.to, insert }, ...statementKeysGone(ctx, seg), ...reps] };
}

/** Whether a segment's end is a point another segment of the path goes on from. */
export function joins(ctx: SegmentContext, index: number): boolean {
  const seg = ctx.segments[index];
  const next = ctx.segments[index + 1];
  return !!seg && !!next && seg.kind !== 'edge' && next.kind !== 'edge' && next.from === seg.op;
}

/**
 * Remove Point: the point at the end of segment `index` taken out, joining it with the next. Two
 * straight segments become one; otherwise one curve whose halves, at the time t the point was at,
 * are as close to the two as a curve can be (exact when they came from a split at t: t is read from
 * where the point sits between the controls on either side, when they line up with it). The nodes
 * keep their places along it: pos·t on the first, t + pos·(1 − t) on the second, t for one at the
 * point.
 */
export function removePoint(ctx: SegmentContext, index: number): SegmentEdit {
  const seg = ctx.segments[index];
  const next = ctx.segments[index + 1];
  if (!seg || !next || !joins(ctx, index)) return no('Not a point between two segments');
  const q = seg.target;
  if (!q) return no('Not a point between two segments');
  if (q.form === 'node' || q.form === 'anchor') return no(`The path goes through the node ${q.node}: it stays`);
  if (q.form === 'calc' || q.form === 'other' || !q.nums) return no('Computed by TeX: change it in the source pane');
  if (q.rel) return no('A relative point: the points after it count from it');
  if ((seg.kind !== 'line' && seg.kind !== 'curve') || (next.kind !== 'line' && next.kind !== 'curve' && next.kind !== 'cycle')) return no('Next to a to-path or a corner: Straighten or Curve that first');
  if (next.target?.rel) return no(`The next point counts from it (${src(ctx.text, next.target.span)})`);
  const st = ctx.st;
  for (let i = seg.op + 1; i < next.op; i++) if (!seg.nodes.some((n) => n.spec === st.ops[i])) return no('Something stands between the two segments: change it in the source pane');
  const unknown = unknownNode(ctx.text, seg) ?? unknownNode(ctx.text, next);
  if (unknown) return no(unknown);
  const s1 = ctx.shapes.get(seg.op);
  const s2 = ctx.shapes.get(next.op);
  if (!s1 || !s2 || seg.op === 0) return no(NO_SHAPE_WHY);
  const text = ctx.text;
  const A = cubicOf(seg, s1);
  const B = cubicOf(next, s2);
  const straight = seg.kind === 'line' && next.kind !== 'curve';
  const chord = dist(A[0], A[3]) / (dist(A[0], A[3]) + dist(B[0], B[3]));
  let t = chord;
  if (!straight) {
    // a curve split at t has its point on the line between the controls either side, t of the way;
    // on it to within what rounding the written numbers moves it (each about 0.3pt), or 3% of the line
    const u: Pt = [A[3][0] - A[2][0], A[3][1] - A[2][1]];
    const w: Pt = [B[1][0] - B[0][0], B[1][1] - B[0][1]];
    const v: Pt = [u[0] + w[0], u[1] + w[1]];
    const lv = Math.hypot(v[0], v[1]);
    if (lv > 1e-6 && Math.hypot(u[0], u[1]) > 1e-6 && Math.hypot(w[0], w[1]) > 1e-6 && u[0] * w[0] + u[1] * w[1] > 0) {
      const off = Math.abs(v[0] * u[1] - v[1] * u[0]) / lv;
      if (off <= Math.max(1, 0.03 * lv)) t = (u[0] * v[0] + u[1] * v[1]) / (lv * lv);
    }
  }
  // to a hundredth, and ½ when near it: the numbers it is read from are rounded, by as much as
  // 0.3pt each, which on short controls moves it a percent or two; Split always splits at ½
  t = Math.abs(t - 0.5) <= 0.05 ? 0.5 : Math.round(t * 100) / 100;
  if (!(t > 0 && t < 1)) return no('Its ends are at one place: the two cannot be joined here');
  const nodes: string[] = [];
  const reps: Replacement[] = [];
  for (const n of seg.nodes) {
    if (!n.inside) reps.push(takeOut(st, n.spec));
    nodes.push(nodeText(text, n, n.pos === null ? t : n.pos * t, true));
  }
  for (const n of next.nodes) {
    if (n.inside) nodes.push(nodeText(text, n, t + n.pos! * (1 - t)));
    else if (n.pos !== null) reps.push(...rescaled(text, n, t + n.pos * (1 - t)));
  }
  let head: string;
  if (straight) head = words(['--', ...nodes]);
  else {
    const p1 = lerp(A[0], A[1], 1 / t);
    const p2 = lerp(B[3], B[2], 1 / (1 - t));
    const c1 = written(ctx, next, s2.frame, p1);
    const c2 = written(ctx, next, s2.frame, p2);
    if (!c1 || !c2) return no(NOT_WRITTEN);
    head = words(['.. controls', c1, 'and', c2, '..', ...nodes]);
  }
  const op = st.ops[seg.op]!;
  const nop = st.ops[next.op]!;
  const targetAt = next.target ? next.target.span.from : nop.span.to - 'cycle'.length;
  reps.push({ from: st.ops[seg.op - 1]!.span.to, to: op.span.to, insert: '' }, { from: nop.span.from, to: targetAt, insert: `${head} ` });
  return { reps };
}

/**
 * Add Segment: an open path that ends at a point (not a node, not `cycle`) goes on by one straight
 * segment as long as its last, the way it was going at its end (a curve's tangent), the new point
 * snapped to the grid.
 */
export function addSegment(ctx: SegmentContext): SegmentEdit {
  const st = ctx.st;
  const lastOp = [...st.ops.keys()].reverse().find((i) => st.ops[i]!.kind !== 'nodespec' && st.ops[i]!.kind !== 'options');
  const seg = ctx.segments.find((x) => x.op === lastOp);
  if (lastOp === undefined || !seg) return no('The path does not end with a segment');
  if (seg.kind === 'edge') return no(EDGE_WHY);
  if (seg.kind === 'cycle') return no('The path is closed (cycle)');
  if (seg.target && (seg.target.form === 'node' || seg.target.form === 'anchor')) return no(`It ends at the node ${seg.target.node}: draw on from it with the Edge tool`);
  const s = ctx.shapes.get(seg.op);
  if (!s) return no(NO_SHAPE_WHY);
  const p3 = fromCanvas(s.frame, s.p3);
  const p0 = fromCanvas(s.frame, s.p0);
  // the direction at its end: a curve's last control (or the one before, at the end), a corner's turn
  const back = [s.c2, s.c1, s.corner, s.p0].filter((p): p is Pt => !!p).map((p) => fromCanvas(s.frame, p)).find((p) => p && p3 && Math.hypot(p3[0] - p[0], p3[1] - p[1]) > 1e-3);
  if (!p3 || !p0 || !back) return no('Its ends are at one place: it has no direction to go on in');
  const length = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
  const d = Math.hypot(p3[0] - back[0], p3[1] - back[1]);
  if (length < 1e-3) return no('Its ends are at one place: it has no direction to go on in');
  const to = toCanvas(s.frame, [p3[0] + ((p3[0] - back[0]) / d) * length, p3[1] + ((p3[1] - back[1]) / d) * length]);
  const w = written(ctx, seg, s.frame, to, dist(s.p0, s.p3));
  if (!w) return no(NOT_WRITTEN);
  const end = st.ops[st.ops.length - 1]!.span.to;
  return { reps: [{ from: end, to: end, insert: ` -- ${w}` }] };
}
