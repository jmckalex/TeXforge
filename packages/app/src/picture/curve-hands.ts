/**
 * A to-path's curve handles (docs/22 §5; §8 stage 6, packages/tikz angles.ts): an `out` handle
 * on the direction leaving the start, an `in` handle on the direction leaving the target back
 * towards the curve, and a bend handle at the middle of a bent or straight to-path. What a drag of
 * one writes (`out=`/`in=` snapped to 5°, `bend left=`/`bend right=`), the curve as it will be
 * while dragging, and the Inspector's Out, In, Bend and Looseness. Pure: the page draws them.
 */
import {
  absoluteAngles,
  bendHandle,
  bendThrough,
  controlPoints,
  localAngle,
  normalAngle,
  setBend,
  setLooseness,
  setToAngle,
  toAnglesOf,
  toGeometry,
  type ItemMatch,
  type PictureMatch,
  type Pt,
  type Replacement,
  type Statement,
  type ToAngles,
  type ToGeometry,
  type ToOp,
} from '@texforge/tikz';

export interface CurveHandle {
  role: 'out' | 'in' | 'bend';
  op: ToOp;
  /** Where it is drawn, and the point its stem goes to (the start, the target, the middle of the line). */
  canvas: Pt;
  anchor: Pt;
  g: ToGeometry;
  angles: ToAngles;
  editable: boolean;
  why: string | null;
}

/** The statement's to-paths (and edges). */
export const toOpsOf = (st: Statement): ToOp[] => st.ops.filter((o): o is ToOp => o.kind === 'to');

/** The handles of each to-path of an editable statement: out and in, and the bend when it is bent or straight. */
export function curveHandles(text: string, st: Statement, m: ItemMatch, pm: PictureMatch): CurveHandle[] {
  if (m.status !== 'editable') return [];
  const out: CurveHandle[] = [];
  for (const op of toOpsOf(st)) {
    const a = toAnglesOf(text, st, op);
    const g = toGeometry(m, st, op, pm);
    if (!g) continue;
    const abs = absoluteAngles(a, g);
    const cps = abs ? controlPoints(g, abs, a.looseness ?? 1) : null;
    if (!cps) continue;
    const base = { op, g, angles: a, editable: a.editable, why: a.editable ? null : (a.why ?? null) };
    out.push({ ...base, role: 'out', canvas: cps[0], anchor: g.from });
    out.push({ ...base, role: 'in', canvas: cps[1], anchor: g.to });
    if (a.mode !== 'angles') {
      const b = bendHandle(g, a.bend ?? 0, a.looseness ?? 1);
      if (b) out.push({ ...base, role: 'bend', canvas: b, anchor: [(g.from[0] + g.to[0]) / 2, (g.from[1] + g.to[1]) / 2] });
    }
  }
  return out;
}

export interface CurveDrag {
  reps: Replacement[] | null;
  /** The curve as it will be: its ends and controls on the canvas. */
  curve: [Pt, Pt, Pt, Pt] | null;
  /** The handle where it goes, and what the status line says. */
  at: Pt | null;
  words: string;
}

/** A curve handle dragged to `p` (canvas): the edit on `text` (the text as the drag began) and the curve drawn at once. */
export function dragCurve(text: string, st: Statement, hd: CurveHandle, p: Pt, step = 5): CurveDrag {
  const { g, angles: a, op } = hd;
  const L = a.looseness ?? 1;
  if (hd.role === 'bend') {
    const bend = bendThrough(g, p, L, step);
    if (bend === null) return { reps: null, curve: null, at: null, words: '' };
    const alpha = localAngle(g.frame, g.from, g.to) ?? 0;
    const cps = controlPoints(g, { out: alpha + bend, in: alpha + 180 - bend }, L);
    return { reps: setBend(text, st, op, bend, step), curve: cps ? [g.from, cps[0], cps[1], g.to] : null, at: bendHandle(g, bend, L), words: bend === 0 ? 'Straight' : `Bend ${bend > 0 ? 'left' : 'right'} ${Math.abs(bend)}°` };
  }
  const from = hd.role === 'out' ? g.from : g.to;
  const deg = localAngle(g.frame, from, p);
  if (deg === null) return { reps: null, curve: null, at: null, words: '' };
  const snapped = normalAngle(Math.round(deg / step) * step);
  const abs = absoluteAngles(a, g);
  if (!abs) return { reps: null, curve: null, at: null, words: '' };
  const next = { out: hd.role === 'out' ? snapped : abs.out, in: hd.role === 'in' ? snapped : abs.in };
  const cps = controlPoints(g, next, L);
  return {
    reps: setToAngle(text, st, op, hd.role, deg, g, step),
    curve: cps ? [g.from, cps[0], cps[1], g.to] : null,
    at: cps ? (hd.role === 'out' ? cps[0] : cps[1]) : null,
    words: `${hd.role === 'out' ? 'Out' : 'In'} ${snapped}°`,
  };
}

export interface CurveFields {
  op: ToOp;
  g: ToGeometry | null;
  angles: ToAngles;
  /** As the fields show them: out and in as written (relative ones relative), else as drawn; the bend; the looseness. */
  out: number | null;
  in: number | null;
  bend: number | null;
  looseness: number;
}

/** The Inspector's Out, In, Bend and Looseness for a statement's first to-path; null without one. */
export function curveFields(text: string, st: Statement, m: ItemMatch | null, pm: PictureMatch | null): CurveFields | null {
  const op = toOpsOf(st)[0];
  if (!op) return null;
  const a = toAnglesOf(text, st, op);
  const g = m && pm ? toGeometry(m, st, op, pm) : null;
  const abs = absoluteAngles(a, g);
  const r = (v: number | null | undefined): number | null => (v === null || v === undefined ? null : Math.round(v * 10) / 10);
  return {
    op,
    g,
    angles: a,
    out: a.mode === 'angles' ? r(a.out ?? 45) : r(abs?.out),
    in: a.mode === 'angles' ? r(a.in ?? 135) : r(abs?.in),
    bend: a.mode === 'angles' ? null : (a.bend ?? 0),
    looseness: a.looseness ?? 1,
  };
}

/** An Out or In typed in the Inspector (the number as the field shows it: relative when the keys are). */
export function setCurveAngle(text: string, st: Statement, f: CurveFields, which: 'out' | 'in', v: number): Replacement[] | null {
  const alpha = f.g ? localAngle(f.g.frame, f.g.from, f.g.to) : null;
  const deg = f.angles.mode === 'angles' && f.angles.relative ? (alpha === null ? null : v + alpha) : v;
  return deg === null ? null : setToAngle(text, st, f.op, which, deg, f.g, 1);
}

export const setCurveBend = (text: string, st: Statement, f: CurveFields, v: number): Replacement[] | null => setBend(text, st, f.op, v, 1);
export const setCurveLooseness = (text: string, st: Statement, f: CurveFields, v: number): Replacement[] | null => setLooseness(text, st, f.op, v);
