/**
 * Smart guides (docs/22 §5, "Smart guides (alignment with other things while dragging)"; §8 stage 6):
 * pure geometry on the canvas. Given the other items' boxes, centres and points, and the thing
 * being dragged (a point, or a box), it returns snap candidates on each axis: alignment with
 * other items' centres, edges and points, equal spacing between boxes in a row or a column, and
 * the dragged thing's own original x or y. Tolerances are in pixels, turned into pt by the view's
 * scale. The window draws the guides and moves by the best candidate of each axis.
 */
import type { Pt } from './capture.ts';

/** A box on the canvas: [x0, y0, x1, y1] (x0 ≤ x1, y0 ≤ y1). */
export type Box = readonly [number, number, number, number];

export interface GuideItem {
  /** The caller's name for it (an item's index), given back in the candidates. */
  id: string | number;
  box?: Box;
  /** Points and anchors to align with (vertices, a node's anchors). */
  points?: readonly Pt[];
}

export interface GuideDrag {
  /** Where the dragged thing is now (after the pointer's move, before snapping): a point, or a box. */
  point?: Pt;
  box?: Box;
  /** Where it was when the drag began (its own original x and y; for a box, its centre). */
  origin?: Pt;
  /** Items not to align with (those being dragged). */
  exclude?: ReadonlyArray<string | number>;
}

export interface GuideOptions {
  /** How near, in px, a candidate must be to snap (default 6). */
  tolerance?: number;
  /** pt on the canvas per px of the view (the zoom: 1 / (px per pt)). */
  ptPerPx: number;
  /** Look for equal spacing between boxes (default true). */
  spacing?: boolean;
}

export type GuideKind = 'centre' | 'edge' | 'point' | 'spacing' | 'origin';

export interface Guide {
  axis: 'x' | 'y';
  kind: GuideKind;
  /** The value aligned to, in pt on that axis. */
  value: number;
  /** The move along the axis that snaps to it, in pt. */
  delta: number;
  /** Which part of the dragged thing aligns: its point, or its box's low edge, centre or high edge. */
  part: 'point' | 'low' | 'centre' | 'high';
  /** The items it aligns with (none for origin). */
  with: Array<string | number>;
  /** A segment to draw for it, on the canvas. */
  line: [Pt, Pt];
}

export interface Guides {
  x: Guide[];
  y: Guide[];
  /** The move that snaps: the nearest candidate on each axis (0 where none). */
  snap: Pt;
}

const centreOf = (b: Box): Pt => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];

/** Snap candidates for a drag, nearest first on each axis. */
export function smartGuides(items: readonly GuideItem[], drag: GuideDrag, o: GuideOptions): Guides {
  const tol = (o.tolerance ?? 6) * o.ptPerPx;
  const exclude = new Set(drag.exclude ?? []);
  const others = items.filter((it) => !exclude.has(it.id));
  const box: Box | null = drag.box ?? null;
  const pt: Pt | null = drag.point ?? null;
  if (!box && !pt) return { x: [], y: [], snap: [0, 0] };
  const at = box ? centreOf(box) : pt!;
  const out: Guides = { x: [], y: [], snap: [0, 0] };
  for (const axis of ['x', 'y'] as const) {
    const i = axis === 'x' ? 0 : 1;
    const j = 1 - i;
    // the dragged thing's parts on this axis
    const parts: Array<{ part: Guide['part']; v: number }> = box ? [{ part: 'low', v: box[i]! }, { part: 'centre', v: at[i]! }, { part: 'high', v: box[i + 2]! }] : [{ part: 'point', v: pt![i]! }];
    const found: Guide[] = [];
    const span = (lo: number, hi: number, v: number): [Pt, Pt] => (axis === 'x' ? [[v, lo], [v, hi]] : [[lo, v], [hi, v]]);
    const ownLo = box ? box[j]! : pt![j]!;
    const ownHi = box ? box[j + 2]! : pt![j]!;
    const add = (kind: GuideKind, value: number, withIds: Array<string | number>, lo: number, hi: number, only?: Guide['part'][]): void => {
      for (const p of parts) {
        if (only && !only.includes(p.part)) continue;
        const delta = value - p.v;
        if (Math.abs(delta) > tol) continue;
        found.push({ axis, kind, value, delta, part: p.part, with: withIds, line: span(Math.min(lo, ownLo), Math.max(hi, ownHi), value) });
      }
    };
    for (const it of others) {
      if (it.box) {
        const b = it.box;
        add('centre', (b[i]! + b[i + 2]!) / 2, [it.id], b[j]!, b[j + 2]!);
        add('edge', b[i]!, [it.id], b[j]!, b[j + 2]!);
        add('edge', b[i + 2]!, [it.id], b[j]!, b[j + 2]!);
      }
      for (const p of it.points ?? []) add('point', p[i]!, [it.id], p[j]!, p[j]!);
    }
    if (drag.origin) {
      // its own original x (or y): the drag kept to one axis
      const v = drag.origin[i]!;
      for (const p of box ? parts.filter((q) => q.part === 'centre') : parts) {
        const delta = v - p.v;
        if (Math.abs(delta) <= tol) found.push({ axis, kind: 'origin', value: v, delta, part: p.part, with: [], line: span(Math.min(drag.origin[j]!, ownLo), Math.max(drag.origin[j]!, ownHi), v) });
      }
    }
    if (box && o.spacing !== false) found.push(...spacing(others, box, axis, tol));
    found.sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta) || rank(a.kind) - rank(b.kind));
    out[axis] = found;
    out.snap[i] = found[0]?.delta ?? 0;
  }
  return out;
}

/** Ties go to the stronger guide: a point or an edge before a centre, and those before spacing and the origin. */
const rank = (k: GuideKind): number => ({ point: 0, edge: 1, centre: 2, spacing: 3, origin: 4 })[k];

/**
 * Equal spacing along an axis among boxes in the same row (or column) as the dragged box: the gap
 * to its neighbours made equal on both sides, or equal to a gap between two others in the row.
 */
function spacing(others: readonly GuideItem[], box: Box, axis: 'x' | 'y', tol: number): Guide[] {
  const i = axis === 'x' ? 0 : 1;
  const j = 1 - i;
  const row = others.filter((it) => it.box && it.box[j]! < box[j + 2]! && it.box[j + 2]! > box[j]!).map((it) => ({ id: it.id, b: it.box! }));
  if (row.length === 0) return [];
  const w = box[i + 2]! - box[i]!;
  const before = row.filter((r) => r.b[i + 2]! <= box[i]! + tol).sort((a, b) => b.b[i + 2]! - a.b[i + 2]!);
  const after = row.filter((r) => r.b[i]! >= box[i + 2]! - tol).sort((a, b) => a.b[i]! - b.b[i]!);
  const out: Guide[] = [];
  const lo = Math.min(box[j]!, ...row.map((r) => r.b[j]!));
  const hi = Math.max(box[j + 2]!, ...row.map((r) => r.b[j + 2]!));
  const mid = (lo + hi) / 2;
  const seg = (a: number, b: number): [Pt, Pt] => (axis === 'x' ? [[a, mid], [b, mid]] : [[mid, a], [mid, b]]);
  const push = (newLow: number, withIds: Array<string | number>, a: number, b: number): void => {
    const delta = newLow - box[i]!;
    if (Math.abs(delta) <= tol) out.push({ axis, kind: 'spacing', value: newLow, delta, part: 'low', with: withIds, line: seg(a, b) });
  };
  const prev = before[0];
  const next = after[0];
  // between two neighbours, the same gap on each side
  if (prev && next) {
    const gap = (next.b[i]! - prev.b[i + 2]! - w) / 2;
    if (gap >= 0) push(prev.b[i + 2]! + gap, [prev.id, next.id], prev.b[i + 2]!, next.b[i]!);
  }
  // the gap of two others in the row, after the one before it or before the one after it
  const sorted = [...row].sort((a, b) => a.b[i]! - b.b[i]!);
  for (let k = 0; k + 1 < sorted.length; k++) {
    const g = sorted[k + 1]!.b[i]! - sorted[k]!.b[i + 2]!;
    if (g <= 0) continue;
    const pair = [sorted[k]!.id, sorted[k + 1]!.id];
    // the pair round the dragged box gives the case above
    if (prev && next && pair[0] === prev.id && pair[1] === next.id) continue;
    const ids = (extra: string | number): Array<string | number> => [...new Set([...pair, extra])];
    if (prev) push(prev.b[i + 2]! + g, ids(prev.id), prev.b[i + 2]!, prev.b[i + 2]! + g);
    if (next) push(next.b[i]! - g - w, ids(next.id), next.b[i]! - g, next.b[i]!);
  }
  return out;
}
