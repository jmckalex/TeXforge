/**
 * The picture window's hands (docs/22 §4.2, §5; stage 4), pure: no DOM. Which points of a selected
 * item can be dragged and why the others cannot; where a dragged point lands (snapped to the grid in
 * the coordinate's own units, to other points, along an axis with Shift); the replacements a drag,
 * a nudge or a move of whole items makes, through packages/tikz's edit functions; and the outline
 * drawn at once while TeX catches up.
 */

import { fromCanvas, localOf, movePlotPoint, moveVertex, numbersFor, placementOf, ptPerUnit, setPlacementDistance, softPath, toCanvas, translateItem, UNIT } from '@texforge/tikz';
import type { CapNode, Coord, ItemMatch, NodeSpec, Pt, Replacement, Vertex } from '@texforge/tikz';
import { pathDataOf, type Box, type Outline } from './model.ts';

// ---------------------------------------------------------------- handles

export interface Handle {
  kind: 'point' | 'control' | 'at' | 'distance';
  /** Its vertex in the item's match (point, control, at); -1 for a distance. */
  vertex: number;
  canvas: Pt;
  draggable: boolean;
  /** Why it cannot be dragged, in one line. */
  why: string | null;
  /** A control's line: the end of the curve it belongs to. */
  toward?: Pt;
  /** A node placed by `right=of …`: dragging it changes its distance. */
  placed?: PlacedNode;
}

export interface PlacedNode {
  spec: NodeSpec;
  /** The direction the distance is measured in (unit components, ±1 or 0). */
  dir: Pt;
  /** The distance now, in pt (as TeX placed it). */
  distance: number;
  /** The unit it is written in (millimetres when the node distance was used). */
  unit: string;
  of: string;
}

/** Why a point follows instead of being dragged. */
export function fixedWhy(v: Vertex): string | null {
  const c = v.coord;
  if (v.draggable && c.nums && numbersFor(v.frame, c, [0, 0])) return null;
  if (c.form === 'node') return `Follows the node ${c.node}: move the node`;
  if (c.form === 'anchor') return `Follows ${c.node}.${c.anchor}: move the node`;
  if (c.form === 'calc') return 'Computed by TeX (a calc expression)';
  if (c.form === 'other') return 'Computed by TeX: the editor does not read this coordinate';
  if (v.role === 'control' && c.rel) return 'A relative control: it moves with the point it counts from';
  if (c.nums && !numbersFor(v.frame, c, [0, 0])) return 'One number has a unit and the other not: edit it in the source';
  return 'TeX put it elsewhere than its numbers say: edit it in the source';
}

const DIRS: Record<string, Pt> = { right: [1, 0], left: [-1, 0], above: [0, 1], below: [0, -1], 'above right': [1, 1], 'above left': [-1, 1], 'below right': [1, -1], 'below left': [-1, -1] };

/** The anchor of `n` on the side facing `dir` (`d`: +1 that side, -1 the other). */
function side(n: CapNode, dir: Pt, d: number): Pt | undefined {
  const v = dir[1] * d > 0 ? 'north' : dir[1] * d < 0 ? 'south' : '';
  const h = dir[0] * d > 0 ? 'east' : dir[0] * d < 0 ? 'west' : '';
  return n.anchors[[v, h].filter(Boolean).join(' ')];
}

/** A node placed by the positioning library: its direction and the distance TeX placed it at. */
export function placedNode(text: string, spec: NodeSpec, cap: CapNode, nodes: ReadonlyMap<string, CapNode>): PlacedNode | null {
  if (spec.at) return null;
  const p = placementOf(text, spec);
  if (!p) return null;
  const dir = DIRS[p.key];
  const ref = nodes.get(p.of.split('.')[0]!.trim());
  if (!dir || !ref) return null;
  // the gap between the facing borders (centres with `on grid`), along the direction's first axis
  const a = p.onGrid ? ref.anchors.center : side(ref, dir, 1);
  const b = p.onGrid ? cap.anchors.center : side(cap, dir, -1);
  if (!a || !b) return null;
  const axis = dir[0] !== 0 ? 0 : 1;
  const distance = (b[axis] - a[axis]) * dir[axis]!;
  return { spec, dir, distance, unit: p.distance?.unit ?? 'mm', of: p.of };
}

/** The handles of an editable item: its points, controls and `at`s, and a node placed relative to another. */
export function handlesOf(text: string, m: ItemMatch, nodes: ReadonlyMap<string, CapNode>): Handle[] {
  if (m.status !== 'editable') return [];
  const out: Handle[] = m.vertices.map((v, i) => {
    const why = fixedWhy(v);
    const h: Handle = { kind: v.role, vertex: i, canvas: v.canvas, draggable: why === null, why };
    if (v.toward) h.toward = v.toward;
    return h;
  });
  for (const nm of m.nodeMatches) {
    const placed = placedNode(text, nm.spec, nm.cap, nodes);
    const centre = nm.cap.anchors.center;
    if (placed && centre) out.push({ kind: 'distance', vertex: -1, canvas: centre, draggable: true, why: null, placed });
  }
  return out;
}

/** Every node of a typeset picture by name (an unnamed one by the name lent to it). */
export function nodesByName(items: readonly ItemMatch[]): Map<string, CapNode> {
  const out = new Map<string, CapNode>();
  const add = (n: CapNode): void => {
    if (!out.has(n.name)) out.set(n.name, n);
  };
  for (const m of items) {
    for (const n of m.nodes) add(n);
    for (const nm of m.nodeMatches) add(nm.cap);
    const walk = (s: ItemMatch['statements'][number]): void => {
      for (const n of s.allNodes) add(n);
      s.children.forEach(walk);
    };
    m.statements.forEach(walk);
  }
  return out;
}

/**
 * Points another may snap to: every point of every item, and each node's centre and compass anchors.
 * The nodes of the items being dragged (`moving`) are left out: their anchors move with the drag, so
 * snapping to where they were would pull a node back onto its own old place (`at (5.01,0)` for 5).
 */
export function snapPoints(items: readonly ItemMatch[], except: (m: ItemMatch, v: number) => boolean = () => false, moving: readonly ItemMatch[] = []): Pt[] {
  const out: Pt[] = [];
  for (const m of items) m.vertices.forEach((v, i) => !except(m, i) && Number.isFinite(v.canvas[0]) && out.push(v.canvas));
  const own = new Set<string>();
  for (const m of moving) {
    for (const n of m.nodes) own.add(n.name);
    for (const nm of m.nodeMatches) own.add(nm.cap.name);
  }
  for (const n of nodesByName(items).values()) {
    if (own.has(n.name)) continue;
    for (const a of ['center', 'north', 'south', 'east', 'west', 'north east', 'north west', 'south east', 'south west']) if (n.anchors[a]) out.push(n.anchors[a]!);
  }
  return out;
}

// ---------------------------------------------------------------- snapping

export interface SnapOptions {
  /** Snap at all (⌥ turns it off). */
  snap: boolean;
  /** ⇧: horizontally or vertically only, in the coordinate's own axes. */
  axis: boolean;
  /** The grid's step, in the picture's units (a bare number's unit: TikZ's x and y vectors); 0: no grid. */
  grid: number;
  /** Points to snap to, and how near (pt) the pointer must come. */
  points: readonly Pt[];
  tolerance: number;
}

/** The largest of 1, 2, 2.5 and 5 times a power of ten that is at most `x`. */
export function niceStep(x: number): number {
  if (!(x > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  // (a frame's vectors come rounded from TeX: 0.25 × 28.45274 pt is 2.5 mm, not 2.499998)
  for (const k of [5, 2.5, 2, 1]) if (k * p <= x * (1 + 1e-4)) return k * p;
  return p;
}

/** The grid's step for a coordinate's number i, in that number's own unit (an angle: degrees). */
export function stepFor(v: Pick<Vertex, 'coord' | 'frame'>, i: 0 | 1, grid: number): number {
  const c = v.coord;
  const n = c.nums?.[i];
  if (!n) return grid;
  if (c.form === 'polar' && i === 0) return grid >= 0.25 ? 5 : 1;
  if (n.unit === '') return grid;
  // a number with a unit: a round step in that unit near the grid's length
  const unitPt = Math.hypot(v.frame[6], v.frame[7]) || UNIT.cm!;
  return niceStep((grid * unitPt) / (UNIT[n.unit] ?? 1));
}

/** The point a coordinate's numbers `nums` put on the canvas (from its base, for + and ++). */
function canvasOf(v: Pick<Vertex, 'coord' | 'frame' | 'base'>, nums: [number, number]): Pt | null {
  const c = v.coord;
  if (!c.nums) return null;
  const written: Coord = { ...c, nums: [{ ...c.nums[0], value: nums[0] }, { ...c.nums[1], value: nums[1] }] };
  const local = localOf(v.frame, written);
  const base = v.base ? fromCanvas(v.frame, v.base) : ([0, 0] as Pt);
  if (!local || !base) return null;
  return toCanvas(v.frame, [base[0] + local[0], base[1] + local[1]]);
}

/** The numbers that put a coordinate at a canvas point. */
function numsAt(v: Pick<Vertex, 'coord' | 'frame' | 'base'>, p: Pt): [number, number] | null {
  const local = fromCanvas(v.frame, p);
  const base = v.base ? fromCanvas(v.frame, v.base) : ([0, 0] as Pt);
  if (!local || !base) return null;
  return numbersFor(v.frame, v.coord, [local[0] - base[0], local[1] - base[1]]);
}

/**
 * Where a dragged point lands for the pointer at `raw` (canvas pt): with ⇧ on one of its own axes
 * (the other number kept as written); else on another point within the tolerance; else with its
 * numbers on the grid. Without snapping, where the pointer is (the numbers are rounded as written).
 */
export function snapVertex(v: Pick<Vertex, 'coord' | 'frame' | 'base' | 'canvas'>, raw: Pt, o: SnapOptions): Pt {
  const c = v.coord;
  const nums = numsAt(v, raw);
  if (!c.nums || !nums) return raw;
  const old: [number, number] = [c.nums[0].value, c.nums[1].value];
  let keep: 0 | 1 | null = null;
  if (o.axis) {
    const r = c.form === 'polar' ? (Math.hypot(raw[0] - (v.base?.[0] ?? 0), raw[1] - (v.base?.[1] ?? 0)) * Math.PI) / 180 : ptPerUnit(v.frame, c, 0);
    const moved0 = Math.abs(nums[0] - old[0]) * r;
    const moved1 = Math.abs(nums[1] - old[1]) * ptPerUnit(v.frame, c, 1);
    keep = moved0 >= moved1 ? 1 : 0;
  }
  if (o.snap && keep === null) {
    let best: Pt | null = null;
    let bestD = o.tolerance;
    for (const p of o.points) {
      const d = Math.hypot(p[0] - raw[0], p[1] - raw[1]);
      if (d <= bestD && !(p[0] === v.canvas[0] && p[1] === v.canvas[1])) {
        best = p;
        bestD = d;
      }
    }
    if (best) return best;
  }
  const out: [number, number] = [nums[0], nums[1]];
  for (const i of [0, 1] as const) {
    if (i === keep) out[i] = old[i];
    else if (o.snap && o.grid > 0) {
      const step = stepFor(v, i, o.grid);
      out[i] = Math.round(out[i] / step) * step;
    }
  }
  return canvasOf(v, out) ?? raw;
}

// ---------------------------------------------------------------- edits

/** A point dragged to `to` (a canvas point already snapped): the replacements, or null. */
export function dragVertex(text: string, m: ItemMatch, vertex: number, to: Pt): Replacement[] | null {
  const v = m.vertices[vertex];
  if (!v || fixedWhy(v) !== null) return null;
  // a point of `plot coordinates` (stage 8a): the path goes on from its last point only
  if (v.plot !== undefined) return movePlotPoint(text, m, v, to, { alone: true });
  return moveVertex(text, m, v, to);
}

/** The distance a placed node is dragged to: its distance now plus the drag along its direction, snapped to the grid in its unit. */
export function placedDistance(p: PlacedNode, delta: Pt, o: { snap: boolean; grid: number; unitPt: number }): number {
  const along = p.dir[0] !== 0 && p.dir[1] !== 0 ? (p.dir[0] * delta[0] + p.dir[1] * delta[1]) / 2 : p.dir[0] * delta[0] + p.dir[1] * delta[1];
  if (Math.abs(along) < 0.01) return p.distance;
  let d = Math.max(0, p.distance + along);
  if (o.snap && o.grid > 0) {
    const per = UNIT[p.unit] ?? 1;
    const step = niceStep((o.grid * o.unitPt) / per) * per;
    d = Math.round(d / step) * step;
  }
  return d;
}

/** A placed node at another distance. */
export function dragPlaced(text: string, p: PlacedNode, distance: number): Replacement[] | null {
  return setPlacementDistance(text, p.spec, distance);
}

/** The point an item's move is measured by: its first point that its own numbers place. */
export function moveReference(m: ItemMatch): Vertex | null {
  return m.vertices.find((v) => v.coord.rel === '' && v.role !== 'control' && fixedWhy(v) === null) ?? m.vertices.find((v) => v.coord.rel === '' && fixedWhy(v) === null) ?? null;
}

/** Whether a whole item can be moved by its numbers (every absolute point its own). */
export function movable(text: string, m: ItemMatch): boolean {
  return translateItem(text, m, [0, 0]) !== null;
}

/** Several items moved by one canvas amount: all their replacements, or null when one cannot move. */
export function moveItems(text: string, ms: readonly ItemMatch[], delta: Pt): Replacement[] | null {
  const out: Replacement[] = [];
  for (const m of ms) {
    const r = translateItem(text, m, delta);
    if (r === null) return null;
    out.push(...r);
  }
  return out;
}

/** The canvas amount a move of items comes to once its reference point is snapped. */
export function snapDelta(ref: Vertex | null, raw: Pt, o: SnapOptions): Pt {
  if (!ref) return raw;
  const to = snapVertex(ref, [ref.canvas[0] + raw[0], ref.canvas[1] + raw[1]], o);
  return [to[0] - ref.canvas[0], to[1] - ref.canvas[1]];
}

/** One step of an arrow key, on the canvas: the grid's step in the item's units (⇧: a whole unit). */
export function nudgeDelta(key: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown', frame: Vertex['frame'] | null, grid: number, big: boolean): Pt {
  const f = frame ?? [1, 0, 0, 1, 0, 0, UNIT.cm!, 0, 0, UNIT.cm!];
  const scale = Math.sqrt(Math.abs(f[0] * f[3] - f[1] * f[2])) || 1;
  const k = big ? 1 : grid;
  const x = Math.hypot(f[6], f[7]) * scale * k;
  const y = Math.hypot(f[8], f[9]) * scale * k;
  return key === 'ArrowLeft' ? [-x, 0] : key === 'ArrowRight' ? [x, 0] : key === 'ArrowUp' ? [0, y] : [0, -y];
}

// ---------------------------------------------------------------- the outline while TeX catches up

/** The points that go with a dragged one: itself, and (not alone) the relative points counted from it. */
export function movedWith(m: ItemMatch, vertex: number, to: Pt): Array<{ from: Pt; to: Pt }> {
  const v = m.vertices[vertex];
  if (!v) return [];
  const d: Pt = [to[0] - v.canvas[0], to[1] - v.canvas[1]];
  const out = [{ from: v.canvas, to }];
  if (v.role === 'point' && v.coord.rel !== '+') {
    for (const w of m.vertices) {
      if (w.role !== 'point' || w.op <= v.op) continue;
      if (w.coord.rel === '') break;
      out.push({ from: w.canvas, to: [w.canvas[0] + d[0], w.canvas[1] + d[1]] });
    }
  }
  return out;
}

const same = (a: Pt, b: Pt): boolean => Math.abs(a[0] - b[0]) < 0.05 && Math.abs(a[1] - b[1]) < 0.05;

/**
 * An item's outline with some of its points moved (a prediction of the one thing dragged, drawn
 * as an outline, docs/22 §4.2): the path's points at a moved point's place go with it; an item of
 * one point (a circle's centre, a node's `at`) goes whole.
 */
export function predictOutline(m: ItemMatch, moves: ReadonlyArray<{ from: Pt; to: Pt }>, shift: Pt | null = null): Outline {
  const placing = m.vertices.filter((v) => v.role !== 'control');
  const whole = shift ?? (placing.length === 1 && moves.length > 0 && same(moves[0]!.from, placing[0]!.canvas) ? ([moves[0]!.to[0] - moves[0]!.from[0], moves[0]!.to[1] - moves[0]!.from[1]] as Pt) : null);
  const map = (p: Pt): Pt => {
    if (whole) return [p[0] + whole[0], p[1] + whole[1]];
    for (const mv of moves) if (same(p, mv.from)) return mv.to;
    return p;
  };
  const paths: string[] = [];
  const boxes: Box[] = [];
  const statement = (s: ItemMatch['statements'][number]): void => {
    const soft = softPath(s.path ?? s.drawn[0] ?? '');
    const moved: Array<[string, number, number]> = [];
    for (let i = 0; i < soft.length; i++) {
      const [kind, x, y] = soft[i]!;
      if (kind === 'rectcorner' && soft[i + 1]?.[0] === 'rectsize') {
        const a = map([x, y]);
        const b = map([x + soft[i + 1]![1], y + soft[i + 1]![2]]);
        moved.push(['moveto', a[0], a[1]], ['lineto', b[0], a[1]], ['lineto', b[0], b[1]], ['lineto', a[0], b[1]], ['closepath', a[0], a[1]]);
        i++;
        continue;
      }
      const p = map([x, y]);
      moved.push([kind, p[0], p[1]]);
    }
    const d = pathDataOf(moved);
    if (d) paths.push(d);
    for (const n of s.nodes) {
      const b = boxOf(n);
      if (b) boxes.push(whole ? [b[0] + whole[0], b[1] + whole[1], b[2] + whole[0], b[3] + whole[1]] : b);
    }
    s.children.forEach(statement);
  };
  m.statements.forEach(statement);
  return { paths, boxes };
}

function boxOf(n: CapNode): Box | null {
  const pts = ['north', 'south', 'east', 'west', 'north east', 'north west', 'south east', 'south west'].map((a) => n.anchors[a]).filter((p) => p !== undefined);
  if (pts.length === 0) return null;
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
}
