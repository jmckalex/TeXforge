/**
 * Frames and numbers: what a coordinate's numbers mean on the canvas, and the numbers that put it
 * at a canvas point, each in its own unit (docs/22 §2.2).
 */
import type { Frame, Pt } from './capture.ts';
import { toCanvas } from './capture.ts';
import type { Coord } from './parse.ts';

export { toCanvas };

/** TeX's units in pt (em and ex depend on the font, so they are not here). */
export const UNIT: Readonly<Record<string, number>> = {
  pt: 1,
  cm: 7227 / 254,
  mm: 7227 / 2540,
  in: 72.27,
  bp: 72.27 / 72,
  pc: 12,
  sp: 1 / 65536,
  dd: 1238 / 1157,
  cc: (12 * 1238) / 1157,
};

/** The canvas → a point before pgf's transformation (the inverse of toCanvas); null when the matrix is singular. */
export function fromCanvas(f: Frame, p: Pt): Pt | null {
  const [aa, ab, ba, bb, tx, ty] = f;
  const det = aa * bb - ba * ab;
  if (Math.abs(det) < 1e-12) return null;
  const x = p[0] - tx;
  const y = p[1] - ty;
  return [(bb * x - ba * y) / det, (-ab * x + aa * y) / det];
}

/** What a coordinate's two numbers mean, in pt before pgf's transformation (its offset, for + and ++). */
export function localOf(f: Frame, c: Coord): Pt | null {
  if (!c.nums) return null;
  const [, , , , , , xx, xy, yx, yy] = f;
  const [a, b] = c.nums;
  const u = (unit: string): number | null => (unit === '' ? 1 : (UNIT[unit] ?? null));
  if (c.form === 'xy') {
    const ua = u(a.unit);
    const ub = u(b.unit);
    if (ua === null || ub === null) return null;
    const x: Pt = a.unit === '' ? [a.value * xx, a.value * xy] : [a.value * ua, 0];
    const y: Pt = b.unit === '' ? [b.value * yx, b.value * yy] : [0, b.value * ub];
    return [x[0] + y[0], x[1] + y[1]];
  }
  if (c.form === 'polar') {
    const t = (a.value * Math.PI) / 180;
    const ub = u(b.unit);
    if (ub === null) return null;
    if (b.unit !== '') return [Math.cos(t) * b.value * ub, Math.sin(t) * b.value * ub];
    return [Math.cos(t) * b.value * xx + Math.sin(t) * b.value * yx, Math.cos(t) * b.value * xy + Math.sin(t) * b.value * yy];
  }
  return null;
}

/**
 * New numbers for a coordinate so that it means `local` (pt before pgf's transformation): x and y
 * each in its own unit (bare: TikZ's vectors), or angle and radius. Null when the form cannot say
 * it (one number bare and one with a unit; a singular frame).
 */
export function numbersFor(f: Frame, c: Coord, local: Pt): [number, number] | null {
  if (!c.nums) return null;
  const [, , , , , , xx, xy, yx, yy] = f;
  const [a, b] = c.nums;
  if (c.form === 'xy') {
    if (a.unit === '' && b.unit === '') {
      const det = xx * yy - yx * xy;
      if (Math.abs(det) < 1e-12) return null;
      return [(yy * local[0] - yx * local[1]) / det, (-xy * local[0] + xx * local[1]) / det];
    }
    const ua = UNIT[a.unit];
    const ub = UNIT[b.unit];
    if (a.unit !== '' && b.unit !== '' && ua && ub) return [local[0] / ua, local[1] / ub];
    return null;
  }
  if (c.form === 'polar') {
    let x = local[0];
    let y = local[1];
    if (b.unit === '') {
      // undo the vectors: the angle and radius are in TikZ's x and y units
      const det = xx * yy - yx * xy;
      if (Math.abs(det) < 1e-12) return null;
      [x, y] = [(yy * x - yx * y) / det, (-xy * x + xx * y) / det];
    } else {
      const ub = UNIT[b.unit];
      if (!ub) return null;
      x /= ub;
      y /= ub;
    }
    return [(Math.atan2(y, x) * 180) / Math.PI, Math.hypot(x, y)];
  }
  return null;
}

/** How many pt on the canvas one unit of a coordinate's number i moves (before pgf's matrix). */
export function ptPerUnit(f: Frame, c: Coord, i: 0 | 1): number {
  const n = c.nums?.[i];
  if (!n) return 1;
  // pgf's matrix scales everything; TikZ's vectors scale bare numbers
  const scale = Math.sqrt(Math.abs(f[0] * f[3] - f[1] * f[2])) || 1;
  if (n.unit !== '') return (UNIT[n.unit] ?? 1) * scale;
  return (i === 0 ? Math.hypot(f[6], f[7]) : Math.hypot(f[8], f[9])) * scale;
}

/**
 * A number as short as it can be at a step that moves less than `limit` pt on the canvas (0.3 by
 * default, docs/22 §2.2): two decimals in centimetres, one in millimetres or points.
 */
export function formatNumber(v: number, ptPerUnit: number, limit = 0.3): string {
  const d = decimalsFor(ptPerUnit, limit);
  const s = v.toFixed(d).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

/** The decimals formatNumber writes at that scale. */
export function decimalsFor(ptPerUnit: number, limit = 0.3): number {
  let d = 0;
  while (d < 5 && Math.pow(10, -d) * ptPerUnit > limit) d++;
  return d;
}

export const dist = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const near = (a: Pt, b: Pt, eps = 0.02): boolean => Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;
