/**
 * Smart guides in the window (docs/22 §5; §8 stage 6, packages/tikz guides.ts): the other items'
 * boxes and points to align with, and the choice between a guide and the grid on each axis. A
 * guide wins where it is within reach (a few px): the dragged thing lines up with another item's
 * edge, centre or point, or with equal spacing; elsewhere the grid snaps as before. A point
 * snapped onto another point exactly keeps that.
 */
import { smartGuides, type Guide, type GuideItem, type ItemMatch, type Pt } from '@texforge/tikz';

import { matrixNodeOf } from './model.ts';
import { outlineBox } from './transform-hands.ts';

/**
 * The items to align with: each one's box and its points (not controls) and nodes' centres; `skip`
 * those being dragged. `dragged`: the item a point of which is dragged, whose own geometry before the
 * drag guides nothing (its box moves with the point, and a node's centre is the point), but for its
 * other points (a line's other end still lines the point up with it).
 */
export function guideItemsOf(entries: Iterable<readonly [number, ItemMatch]>, skip: ReadonlySet<number> = new Set(), dragged?: { index: number; point: Pt }): GuideItem[] {
  const out: GuideItem[] = [];
  for (const [i, m] of entries) {
    if (skip.has(i)) continue;
    const own = dragged?.index === i;
    const box = own ? null : outlineBox(m);
    const mx = matrixNodeOf(m);
    const points: Pt[] = mx ? [] : m.vertices.filter((v) => v.role !== 'control' && !(own && v.role === 'at')).map((v) => v.canvas);
    if (!own) for (const n of mx ? [{ cap: mx }] : m.nodeMatches) if (n.cap.anchors['center']) points.push(n.cap.anchors['center']);
    const far = own ? points.filter((q) => Math.hypot(q[0] - dragged.point[0], q[1] - dragged.point[1]) > 0.01) : points;
    out.push({ id: i, ...(box ? { box } : {}), points: far });
  }
  return out;
}

export interface Choice {
  /** The move to make (canvas pt). */
  delta: Pt;
  /** The guides it lines up with (to draw), by axis. */
  used: Guide[];
  /** What the status line says chose it. */
  words: string;
}

/**
 * The move of a dragged box (or point) by `raw`, guided where a guide is near on an axis and
 * snapped by `grid` (the grid's move for that drag) elsewhere. `onPoint`: the grid's move put a
 * point exactly onto another point, which stands. `exact`: `grid` is a snap to the grid's lines,
 * which wins on an axis where a guide would put the thing less than a pixel from it (the same
 * place to the eye, and the grid's number is the one to write: 5, not 5.01), and where the drag
 * itself is less than a pixel from the grid's line (the pointer was put on the grid).
 */
export function chooseMove(items: readonly GuideItem[], drag: { box?: readonly [number, number, number, number]; point?: Pt; origin?: Pt }, raw: Pt, grid: Pt, o: { ptPerPx: number; on: boolean; onPoint?: boolean; exact?: boolean }): Choice {
  if (!o.on || o.onPoint) return { delta: grid, used: [], words: '' };
  const moved = drag.box ? ([drag.box[0] + raw[0], drag.box[1] + raw[1], drag.box[2] + raw[0], drag.box[3] + raw[1]] as const) : undefined;
  const point: Pt | undefined = drag.point ? [drag.point[0] + raw[0], drag.point[1] + raw[1]] : undefined;
  const g = smartGuides(items, { ...(moved ? { box: moved } : {}), ...(point ? { point } : {}), ...(drag.origin ? { origin: drag.origin } : {}) }, { ptPerPx: o.ptPerPx });
  const used: Guide[] = [];
  const delta: Pt = [grid[0], grid[1]];
  for (const [axis, i] of [['x', 0], ['y', 1]] as const) {
    const best = g[axis][0];
    if (!best || best.kind === 'origin') continue;
    if (o.exact && (Math.abs(raw[i] + best.delta - grid[i]) < o.ptPerPx || Math.abs(raw[i] - grid[i]) < o.ptPerPx)) continue;
    delta[i] = raw[i] + best.delta;
    used.push(...g[axis].filter((x) => Math.abs(x.delta - best.delta) < 1e-6 && x.kind !== 'origin'));
  }
  const kinds = [...new Set(used.map((x) => (x.kind === 'spacing' ? 'equal spacing' : x.kind === 'point' ? 'a point' : x.kind === 'edge' ? 'an edge' : 'a centre')))];
  return { delta, used, words: used.length ? `Lined up with ${kinds.join(' and ')} (the guides go before the grid)` : '' };
}
