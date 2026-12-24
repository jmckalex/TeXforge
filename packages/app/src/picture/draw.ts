/**
 * The picture window's drawing and arranging (docs/22 §5, stage 5), apart from the page: the
 * frame new statements are written in, where a drawn point lands (snapped to a point, a node's
 * anchor or the grid), the statement each tool writes (packages/tikz write.ts), the nodes an edge
 * or a line end is drawn to (named when they have no name), and align and distribute.
 */

import {
  coordText,
  numbersFor,
  polygonPath,
  ptPerUnit,
  shapeStatement,
  starPath,
  styleOptions,
  edgeStatement,
  ellipseStatement,
  frameOfOptions,
  fromCanvas,
  lengthText,
  lineStatement,
  nameNode,
  namesIn,
  nodeStatement,
  penStatement,
  rectangleStatement,
  toCanvas,
  transforms,
  translateItem,
  UNIT,
  type CapNode,
  type Coord,
  type DrawStyle,
  type EdgeRoute,
  type Frame,
  type ItemMatch,
  type Manner,
  type NodeSpec,
  type Picture,
  type Pt,
  type Replacement,
} from '@texforge/tikz';

export type Tool = 'select' | 'line' | 'rect' | 'ellipse' | 'polygon' | 'star' | 'pen' | 'node' | 'edge';

/** The palette, in order: a tool, its key, its name. */
export const TOOLS: ReadonlyArray<{ tool: Tool; key: string; name: string; hint: string }> = [
  { tool: 'select', key: 'v', name: 'Select', hint: 'Click an item to select it (⇧-click for more), then drag its handles or the item itself; the arrow keys nudge it; double-click a node to edit its text.' },
  { tool: 'line', key: '\\', name: 'Line or arrow', hint: 'Drag from one point to another (⇧: level, upright or at 45°). From or to a node, the line ends on it. The tips are the style panel’s.' },
  { tool: 'rect', key: 'm', name: 'Rectangle', hint: 'Drag from one corner to the other (⇧: a square).' },
  { tool: 'ellipse', key: 'l', name: 'Ellipse or circle', hint: 'Drag from the centre outwards (⇧: a circle).' },
  { tool: 'polygon', key: 'g', name: 'Polygon', hint: 'Drag from the centre to a corner: a regular polygon, a corner at the top (⇧: the first corner where you drag, by 15°). Its sides are in the Inspector.' },
  { tool: 'star', key: 's', name: 'Star', hint: 'Drag from the centre to a point: a star, a point at the top (⇧: the first point where you drag, by 15°). Its points are in the Inspector.' },
  { tool: 'pen', key: 'p', name: 'Pen', hint: 'Click for a corner, drag for a smooth point; click the first point to close the path, Return to end it open, Esc to drop it.' },
  { tool: 'node', key: 't', name: 'Node', hint: 'Click where the node goes and type its text; Return puts it in, Esc drops it.' },
  { tool: 'edge', key: 'c', name: 'Edge', hint: 'Drag from one node to another: \\draw (a) -- (b). A node without a name is given one.' },
];

export const toolOfKey = (key: string): Tool | null => TOOLS.find((t) => t.key === key.toLowerCase())?.tool ?? null;

const CM = UNIT.cm!;

/**
 * The frame of the picture's top level, where new statements go: a top-level statement's first
 * point when the statement has no transformation of its own (TeX's own frame for it), else the
 * picture's options (`x=`, `y=`, `scale`; 1 cm vectors without).
 */
export function topFrame(pic: Picture, matches: ReadonlyMap<unknown, ItemMatch>): Frame {
  for (const it of pic.items) {
    if (it.kind !== 'statement' || transforms(it)) continue;
    const v = matches.get(it)?.vertices.find((x) => x.coord.rel === '' && x.role !== 'control');
    if (v) return v.frame;
  }
  return frameOfOptions(pic.text, pic) ?? [1, 0, 0, 1, 0, 0, CM, 0, 0, CM];
}

/** The numbers of a canvas point in the frame's units (its x and y vectors). */
function unitsOf(f: Frame, p: Pt): Pt | null {
  const local = fromCanvas(f, p);
  if (!local) return null;
  const [, , , , , , xx, xy, yx, yy] = f;
  const det = xx * yy - yx * xy;
  if (Math.abs(det) < 1e-12) return null;
  return [(yy * local[0] - yx * local[1]) / det, (-xy * local[0] + xx * local[1]) / det];
}

function canvasOfUnits(f: Frame, n: Pt): Pt {
  const [, , , , , , xx, xy, yx, yy] = f;
  return toCanvas(f, [n[0] * xx + n[1] * yx, n[0] * xy + n[1] * yy]);
}

export interface DrawSnap {
  /** Snapping at all (⌥ turns it off). */
  snap: boolean;
  /** The grid's step in the frame's units; 0: none. */
  grid: number;
  /** Points to snap to (items' points, nodes' anchors), and how near the pointer must come (pt). */
  points: readonly Pt[];
  tolerance: number;
}

/** Where a drawn point lands: on a point within the tolerance, else on the grid, else where the pointer is. */
export function snapDraw(f: Frame, raw: Pt, o: DrawSnap): { at: Pt; onPoint: boolean } {
  if (o.snap) {
    let best: Pt | null = null;
    let bestD = o.tolerance;
    for (const p of o.points) {
      const d = Math.hypot(p[0] - raw[0], p[1] - raw[1]);
      if (d <= bestD) {
        best = p;
        bestD = d;
      }
    }
    if (best) return { at: best, onPoint: true };
  }
  if (o.snap && o.grid > 0) {
    const n = unitsOf(f, raw);
    if (n) return { at: canvasOfUnits(f, [Math.round(n[0] / o.grid) * o.grid, Math.round(n[1] / o.grid) * o.grid]), onPoint: false };
  }
  return { at: raw, onPoint: false };
}

/** ⇧ while drawing: a line level, upright or at 45°; a rectangle's or an ellipse's sides equal. */
export function constrain(tool: Tool, from: Pt, to: Pt): Pt {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  if (tool === 'rect' || tool === 'ellipse') {
    const d = Math.max(Math.abs(dx), Math.abs(dy));
    return [from[0] + Math.sign(dx || 1) * d, from[1] + Math.sign(dy || 1) * d];
  }
  const a = Math.atan2(dy, dx);
  const step = Math.round(a / (Math.PI / 4)) * (Math.PI / 4);
  const r = Math.hypot(dx, dy);
  const out: Pt = [from[0] + r * Math.cos(step), from[1] + r * Math.sin(step)];
  return [Math.abs(out[0] - from[0]) < 1e-9 ? from[0] : out[0], Math.abs(out[1] - from[1]) < 1e-9 ? from[1] : out[1]];
}

// ---------------------------------------------------------------- nodes under the pointer

export interface NodeHit {
  spec: NodeSpec;
  cap: CapNode;
  /** An anchor near the pointer (not the centre), or null: the node itself. */
  anchor: string | null;
}

const COMPASS = ['north', 'south', 'east', 'west', 'north east', 'north west', 'south east', 'south west'];

/** The box of a node's anchors. */
export function nodeBox(cap: CapNode): [number, number, number, number] | null {
  const pts = Object.values(cap.anchors);
  if (pts.length === 0) return null;
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
}

/** The node of an editable item at a canvas point (its anchors within the tolerance count), the topmost first. */
export function nodeAt(ms: Iterable<ItemMatch>, p: Pt, tolerance: number): NodeHit | null {
  let hit: NodeHit | null = null;
  for (const m of ms) {
    if (m.status !== 'editable') continue;
    for (const nm of m.nodeMatches) {
      if (nm.spec.word !== 'node' || nm.cap.nested) continue;
      const b = nodeBox(nm.cap);
      if (!b || p[0] < b[0] - tolerance || p[0] > b[2] + tolerance || p[1] < b[1] - tolerance || p[1] > b[3] + tolerance) continue;
      let anchor: string | null = null;
      let best = tolerance;
      for (const a of COMPASS) {
        const q = nm.cap.anchors[a];
        if (!q) continue;
        const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (d <= best) {
          anchor = a;
          best = d;
        }
      }
      hit = { spec: nm.spec, cap: nm.cap, anchor };
    }
  }
  return hit;
}

/**
 * The references an edge or a line writes for the nodes at its ends (`(a)`, `(a.north)`), and the
 * replacements that name the nodes that have none (in the same transaction).
 */
export function nodeRefs(pic: Picture, hits: ReadonlyArray<NodeHit | null>): { refs: Array<string | null>; reps: Replacement[] } {
  const taken = new Set(namesIn(pic));
  const named = new Map<NodeSpec, string>();
  const reps: Replacement[] = [];
  const refs = hits.map((h) => {
    if (!h) return null;
    let name = h.spec.name ? h.spec.name.text.trim() : (named.get(h.spec) ?? null);
    if (!name) {
      const r = nameNode(pic, h.spec, taken);
      if (!r) return null;
      name = r.name;
      taken.add(name);
      named.set(h.spec, name);
      reps.push(...r.reps);
    }
    return `(${name}${h.anchor ? `.${h.anchor}` : ''})`;
  });
  return { refs, reps };
}

// ---------------------------------------------------------------- what each tool writes

export interface Drawn {
  tool: Exclude<Tool, 'select'>;
  /** The points (canvas pt, snapped): line, rect, edge: two; ellipse: the centre and a corner; node: one; pen: its points. */
  points: Pt[];
  /** A point that lands on the grid is written to the grid's step; one on another point exactly. */
  onPoint: boolean[];
  /** For a pen: the controls of each point (in, out), the path closed. */
  pen?: { controls: Array<{ in?: Pt; out?: Pt }>; closed: boolean };
  /** For line ends and edges: written references to nodes in place of points. */
  refs?: Array<string | null>;
  text?: string;
  route?: EdgeRoute;
  /** An edge's label, at its middle. */
  label?: string;
  /** A polygon's sides or a star's points, and the direction of its first corner (degrees; 90 when absent). */
  sides?: number;
  rotation?: number;
}

/** A drawn shape as a statement in the picture's manner, or null when a point cannot be written. */
export function statementFor(d: Drawn, style: DrawStyle, f: Frame, m: Manner, grid: number): string | null {
  const at = (i: number, p: Pt = d.points[i]!): string | null => d.refs?.[i] ?? coordText(f, p, m.unit, d.onPoint[i] || grid <= 0 ? null : grid);
  const free = (p: Pt): string | null => coordText(f, p, m.unit, null);
  switch (d.tool) {
    case 'line': {
      const a = at(0);
      const b = at(1);
      return a && b ? lineStatement(a, b, style, m) : null;
    }
    case 'edge': {
      const a = d.refs?.[0];
      const b = d.refs?.[1];
      if (!a || !b) return null;
      const st = edgeStatement(a, b, d.route ?? '--', style, m);
      const label = d.label?.trim();
      if (!label) return st;
      // a label at its middle, on the left of the way it goes (`auto`); its braces must pair
      if (!bracesPair(label)) return null;
      const at = st.lastIndexOf(` ${b};`);
      return `${st.slice(0, at)} node[auto] {${label}}${st.slice(at)}`;
    }
    case 'rect': {
      const a = at(0);
      const b = at(1);
      return a && b ? rectangleStatement(a, b, style, m) : null;
    }
    case 'ellipse': {
      const c = at(0);
      const [p, q] = d.points as [Pt, Pt];
      if (!c) return null;
      const step = grid > 0 && !d.onPoint[1] ? grid : null;
      const rx = lengthText(f, Math.abs(q[0] - p[0]), m.unit, step, 0);
      const ry = lengthText(f, Math.abs(q[1] - p[1]), m.unit, step, 1);
      return ellipseStatement(c, rx, rx === ry ? null : ry, style, m);
    }
    case 'node': {
      const a = at(0);
      return a ? nodeStatement(a, d.text ?? '', style, m) : null;
    }
    case 'polygon':
    case 'star': {
      const shape = shapeNumbers(f, d.points as [Pt, Pt], m.unit, grid > 0 && !d.onPoint[0] ? grid : null, grid > 0 && !d.onPoint[1] ? grid : null);
      if (!shape) return null;
      const spec = { centre: shape.centre, radius: shape.radius, rotation: d.rotation ?? 90, unit: m.unit };
      const path = d.tool === 'polygon' ? polygonPath({ ...spec, sides: d.sides ?? 5 }) : starPath({ ...spec, points: d.sides ?? 5 });
      return path ? shapeStatement(path, styleOptions(style, 'path').join(m.comma)) : null;
    }
    case 'pen': {
      const pts = d.points.map((p, i) => {
        const c = d.pen?.controls[i] ?? {};
        const out: { at: string; in?: string; out?: string } = { at: at(i) ?? '' };
        if (c.in) out.in = free(c.in) ?? out.at;
        if (c.out) out.out = free(c.out) ?? out.at;
        return out;
      });
      if (pts.length < 2 || pts.some((x) => !x.at)) return null;
      return penStatement(pts, d.pen?.closed ?? false, style, m);
    }
  }
}

/** Braces that pair (outside control symbols), and no backslash at the end. */
function bracesPair(t: string): boolean {
  let d = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '\\') {
      if (i === t.length - 1) return false;
      i++;
    } else if (t[i] === '{') d++;
    else if (t[i] === '}' && --d < 0) return false;
  }
  return d === 0;
}

/**
 * A polygon's or a star's centre and radius in the picture's numbers (its x unit, or `unit`):
 * the centre and the radius each to the grid's step when one is given. Null in a frame that is not
 * the same along x and y.
 */
export function shapeNumbers(f: Frame, [c, q]: [Pt, Pt], unit: Manner['unit'], centreStep: number | null, radiusStep: number | null): { centre: [number, number]; radius: number } | null {
  const a = fromCanvas(f, c);
  const b = fromCanvas(f, q);
  if (!a || !b) return null;
  const probe: Coord = { kind: 'coord', span: { from: 0, to: 0 }, inner: { from: 0, to: 0 }, rel: '', form: 'xy', nums: [{ span: { from: 0, to: 0 }, value: 0, unit }, { span: { from: 0, to: 0 }, value: 0, unit }] };
  const na = numbersFor(f, probe, a);
  const nb = numbersFor(f, probe, b);
  if (!na || !nb) return null;
  const px = ptPerUnit(f, probe, 0);
  const py = ptPerUnit(f, probe, 1);
  if (!(px > 0) || Math.abs(px - py) > 1e-6 * px) return null;
  const round = (v: number, step: number | null): number => (step ? Math.round(v / step) * step : v);
  const centre: [number, number] = [round(na[0], centreStep), round(na[1], centreStep)];
  const radius = round(Math.hypot(nb[0] - na[0], nb[1] - na[1]), radiusStep);
  return radius > 0 ? { centre, radius } : null;
}

/** A polygon's or a star's corners on the canvas (for drawing it while it is dragged out): its centre, a corner's distance, n sides or points. */
export function shapeCorners(tool: 'polygon' | 'star', c: Pt, r: number, n: number, rotation = 90): Pt[] {
  const k = tool === 'star' ? 2 * n : n;
  const out: Pt[] = [];
  for (let i = 0; i < k; i++) {
    const t = ((rotation + (360 * i) / k) * Math.PI) / 180;
    const rr = tool === 'star' && i % 2 === 1 ? r / 1.5 : r;
    out.push([c[0] + rr * Math.cos(t), c[1] + rr * Math.sin(t)]);
  }
  return out;
}

// ---------------------------------------------------------------- align and distribute

export type AlignHow = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';
type Box = [number, number, number, number];

/** An item's box on the canvas: a node's anchors, else its points (controls left out). */
export function itemBox(m: ItemMatch): Box | null {
  const node = m.item.kind === 'statement' && m.item.command === 'node' ? m.nodeMatches[0] : undefined;
  if (node) return nodeBox(node.cap);
  const pts = m.vertices.filter((v) => v.role !== 'control').map((v) => v.canvas);
  if (pts.length === 0) return null;
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
}

/** The items that can move by their numbers, with their boxes; the rest (placed `right=of`, computed, shown) left out. */
function movers(text: string, ms: readonly ItemMatch[]): Array<{ m: ItemMatch; b: Box }> {
  return ms.flatMap((m) => {
    const b = itemBox(m);
    return b && translateItem(text, m, [0, 0]) !== null ? [{ m, b }] : [];
  });
}

/** The selected items' edges or centres lined up (with the outermost, or the middle of all). Null with fewer than two that can move. */
export function alignItems(text: string, ms: readonly ItemMatch[], how: AlignHow): { reps: Replacement[]; left: number } | null {
  const xs = movers(text, ms);
  if (xs.length < 2) return null;
  const across = how === 'left' || how === 'hcenter' || how === 'right';
  const key = (b: Box): number =>
    how === 'left' ? b[0] : how === 'right' ? b[2] : how === 'bottom' ? b[1] : how === 'top' ? b[3] : across ? (b[0] + b[2]) / 2 : (b[1] + b[3]) / 2;
  const vals = xs.map((x) => key(x.b));
  const target = how === 'left' || how === 'bottom' ? Math.min(...vals) : how === 'right' || how === 'top' ? Math.max(...vals) : (Math.min(...vals) + Math.max(...vals)) / 2;
  const reps: Replacement[] = [];
  for (const [i, x] of xs.entries()) {
    const d = target - vals[i]!;
    if (Math.abs(d) < 0.01) continue;
    const r = translateItem(text, x.m, across ? [d, 0] : [0, d]);
    if (!r) return null;
    reps.push(...r);
  }
  return { reps, left: ms.length - xs.length };
}

/** Equal gaps between the selected items across or down, the outermost staying. Null with fewer than three that can move. */
export function distributeItems(text: string, ms: readonly ItemMatch[], axis: 'x' | 'y'): { reps: Replacement[]; left: number } | null {
  const xs = movers(text, ms);
  if (xs.length < 3) return null;
  const lo = axis === 'x' ? 0 : 1;
  const hi = axis === 'x' ? 2 : 3;
  xs.sort((a, b) => a.b[lo] + a.b[hi] - (b.b[lo] + b.b[hi]));
  const first = xs[0]!.b[lo];
  const last = xs[xs.length - 1]!.b[hi];
  const sizes = xs.reduce((n, x) => n + x.b[hi] - x.b[lo], 0);
  const gap = (last - first - sizes) / (xs.length - 1);
  const reps: Replacement[] = [];
  let at = first;
  for (const x of xs) {
    const d = at - x.b[lo];
    at += x.b[hi] - x.b[lo] + gap;
    if (Math.abs(d) < 0.01) continue;
    const r = translateItem(text, x.m, axis === 'x' ? [d, 0] : [0, d]);
    if (!r) return null;
    reps.push(...r);
  }
  return { reps, left: ms.length - xs.length };
}
