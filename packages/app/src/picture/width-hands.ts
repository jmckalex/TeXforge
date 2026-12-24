/**
 * A selected node's side handles (docs/22 §8, "Node text width and align, as built"), pure: no DOM.
 * Two handles, on the left and right sides of a `\node`'s box, set its `text width`: dragged, the
 * box follows the pointer and the text width is what makes it that wide; double-clicked, the node's
 * own text width goes (packages/tikz nodetext.ts `clearTextWidth`).
 *
 * TikZ's `text width` is the width of the text's box; the node's outline is wider by twice the
 * inner sep, and its anchors (where the handles sit) by the outer sep on each side, half the line
 * width by default. That difference is measured on the node as TeX made it, so a node's own inner
 * sep, a style's or the picture's, its font's em and its line width are all in it. How the box
 * grows with the text width depends on the shape, at the height the text has now: one for one for
 * a rectangle, a rounded rectangle and a diamond; √2 times for an ellipse (pgf's ellipse is the
 * text box's, times √2); a circle round the text box's corners. Other shapes are refused: their
 * size follows the text in ways a side handle cannot show.
 */

import { niceStep } from './hands.ts';
import { decimalsFor, formatNumber, lengthPt, ownNode, setStyle, softPath, styleOf, UNIT } from '@texforge/tikz';
import type { CapNode, ItemMatch, NodeTextKeys, Replacement, Statement } from '@texforge/tikz';

export type WidthSide = 'west' | 'east';

/** How the outline's width follows the text width `tw` (pt), at the text's height now. */
export type WidthModel =
  /** outline = k·tw + c */
  | { kind: 'linear'; k: number; c: number }
  /** outline = 2·√((tw/2 + s)² + b²): a circle round the text box and its inner sep */
  | { kind: 'circle'; s: number; b: number };

export interface WidthTarget {
  st: Statement;
  /** The node's name, for the status line (its text when it has no name). */
  label: string;
  /** Its anchors' box across, and its centre's height (canvas pt). */
  west: number;
  east: number;
  y: number;
  /** Up and down (canvas pt), for drawing the box while dragging. */
  south: number;
  north: number;
  /** The part of the box that stays put as the width changes (0 its west side, ½ its centre, 1 its east side), and where it is. */
  fixed: number;
  fixedX: number;
  /** The anchor it is placed by (`center`, `west`, …). */
  anchor: string;
  /** The anchors' distance outside the outline, each side (the outer sep). */
  outer: number;
  shape: string;
  model: WidthModel;
  /** The width (pt) the minimum width or size keeps the outline at, at least; null: none. */
  minWidth: number | null;
  /** That minimum as written, for the status line. */
  minText: string | null;
  /** The text width in force, as written, and whether the node's own (null: none). */
  textWidth: { value: string | null; own: boolean; from: string } | null;
}

/** Why a node has no side handles to drag, and where they would be: its west and east anchors (canvas pt). */
export interface WidthRefusal {
  why: string;
  west: [number, number];
  east: [number, number];
}

export interface WidthHandle {
  side: WidthSide;
  canvas: [number, number];
  draggable: boolean;
  why: string | null;
}

/** Shapes whose outline grows one for one with the text width, at the same height. */
const ONE_FOR_ONE = new Set(['rectangle', 'rounded rectangle', 'diamond']);
const SHAPES_TAKEN = new Set([...ONE_FOR_ONE, 'circle', 'ellipse']);

/** The x extent of a soft path (a rectangle's corner and size, or its points). */
function outlineAcross(path: string | null): [number, number] | null {
  if (!path) return null;
  const soft = softPath(path);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < soft.length; i++) {
    const [kind, x] = soft[i]!;
    if (kind === 'rectsize') continue;
    if (kind === 'rectcorner' && soft[i + 1]?.[0] === 'rectsize') {
      const w = soft[i + 1]![1];
      lo = Math.min(lo, x, x + w);
      hi = Math.max(hi, x, x + w);
      continue;
    }
    if (kind === 'closepath') continue;
    lo = Math.min(lo, x);
    hi = Math.max(hi, x);
  }
  return Number.isFinite(lo) && hi > lo ? [lo, hi] : null;
}

const identity = (m: CapNode['matrix']): boolean => !m || (Math.abs(m[0] - 1) < 1e-3 && Math.abs(m[1]) < 1e-3 && Math.abs(m[2]) < 1e-3 && Math.abs(m[3] - 1) < 1e-3);

/** The outline's width for a text width (pt). */
export function outlineFor(model: WidthModel, tw: number): number {
  return model.kind === 'linear' ? model.k * tw + model.c : 2 * Math.hypot(tw / 2 + model.s, model.b);
}

/** The text width (pt) that makes the outline `w` wide (negative or NaN when none does). */
export function textWidthFor(model: WidthModel, w: number): number {
  if (model.kind === 'linear') return (w - model.c) / model.k;
  const across = (w / 2) ** 2 - model.b ** 2;
  return across < 0 ? -1 : 2 * (Math.sqrt(across) - model.s);
}

/**
 * A selected `\node`'s width as its side handles change it, or why it has none. `m`: its match in
 * the picture TeX typeset last (the canvas shows the source pane's text); `keys`: the keys in force
 * on it (tikz `nodeTextKeys`, with the named styles in force there).
 */
export function widthTarget(text: string, st: Statement, m: ItemMatch, keys: NodeTextKeys): WidthTarget | WidthRefusal | null {
  const spec = ownNode(st);
  if (!spec) return null;
  const nm = m.nodeMatches.find((x) => x.spec.span.from === spec.span.from && x.spec.span.to === spec.span.to) ?? (m.nodeMatches.length === 1 ? m.nodeMatches[0] : undefined);
  if (!nm) return null;
  const cap = nm.cap;
  const a = cap.anchors;
  if (!a.east || !a.west || !a.north || !a.south || !a.center) return null;
  const refuse = (why: string): WidthRefusal => ({ why, west: [a.west![0], a.west![1]], east: [a.east![0], a.east![1]] });
  if (m.status !== 'editable') return refuse('It is shown only: its text width can be changed in the source pane');
  if (!identity(cap.matrix)) return refuse('It is turned or scaled: its sides are not across the canvas, so they cannot be dragged; type its width in the Inspector’s Text width');
  if (!SHAPES_TAKEN.has(cap.shape)) return refuse(`A ${cap.shape} grows round its text in a way the side handles cannot follow; type its width in the Inspector’s Text width`);
  const field = styleOf(text, st).find((f) => f.field === 'textWidth');
  if (field && !field.editable) return refuse(field.why ?? 'Its text width cannot be changed here');
  const across = outlineAcross(cap.outline);
  if (!across) return null;
  const west = a.west[0];
  const east = a.east[0];
  const wa = east - west;
  const wo = across[1] - across[0];
  const outer = Math.max(0, (wa - wo) / 2);
  const wd = cap.text.wd;
  const h = cap.text.ht + cap.text.dp;
  const ho = a.north[1] - a.south[1] - 2 * outer;
  // the minimum the outline is kept at
  let minWidth: number | null = null;
  let minText: string | null = null;
  const mins = cap.shape === 'circle' ? [keys.minWidth, keys.minHeight] : [keys.minWidth];
  for (const k of mins) {
    if (!k || k.value === null) continue;
    const pt = lengthPt(k.value);
    if (pt === null) return refuse(`Its minimum size (${k.value}, from ${k.from}) is not a length the handles can read; type its width in the Inspector’s Text width`);
    if (minWidth === null || pt > minWidth) {
      minWidth = pt;
      minText = k.value;
    }
  }
  const bound = minWidth !== null && wo <= minWidth + 0.05;
  // the inner sep: measured where the minimum does not hide it, else as written (TikZ's .3333em at 10pt when not)
  const written = (k: NodeTextKeys['innerXsep']): number | null => (k && k.value !== null ? lengthPt(k.value) : null);
  const heightBound = cap.shape === 'circle' ? bound : keys.minHeight !== null && keys.minHeight.value !== null && (lengthPt(keys.minHeight.value) ?? 0) >= ho - 0.05;
  const ys = written(keys.innerYsep) ?? (cap.shape === 'rectangle' && !heightBound ? Math.max(0, (ho - h) / 2) : 10 / 3);
  const xs = written(keys.innerXsep) ?? (keys.innerXsep === null && keys.innerYsep === null && cap.shape === 'rectangle' && !heightBound ? ys : 10 / 3);
  let model: WidthModel;
  if (cap.shape === 'circle') {
    if (!bound) {
      const r = wo / 2;
      const p = wd / 2;
      const q = h / 2;
      if (keys.innerXsep && written(keys.innerXsep) !== null) model = { kind: 'circle', s: xs, b: Math.sqrt(Math.max(0, r * r - (p + xs) ** 2)) };
      else {
        // r² = (p + s)² + (q + s)²: the one inner sep both ways
        const disc = (p + q) ** 2 - 2 * (p * p + q * q - r * r);
        const s = disc >= 0 ? (-(p + q) + Math.sqrt(disc)) / 2 : 10 / 3;
        model = { kind: 'circle', s: Math.max(0, s), b: q + Math.max(0, s) };
      }
    } else model = { kind: 'circle', s: xs, b: h / 2 + ys };
  } else if (cap.shape === 'ellipse') model = { kind: 'linear', k: Math.SQRT2, c: bound ? 2 * Math.SQRT2 * xs : wo - Math.SQRT2 * wd };
  else if (!bound) model = { kind: 'linear', k: 1, c: wo - wd };
  // the minimum hides the inner sep: a rectangle's is twice it; a diamond's (aspect 1) and a rounded rectangle's ends add the height with it
  else model = { kind: 'linear', k: 1, c: cap.shape === 'rectangle' ? 2 * xs : 2 * xs + h + 2 * ys };
  // what stays put: the anchor it is placed by, as a part of the box across
  const at = a[cap.anchor];
  let fixed = /west/.test(cap.anchor) || cap.anchor === 'text' ? 0 : /east/.test(cap.anchor) ? 1 : 0.5;
  if (at && cap.anchor !== 'text' && wa > 0.01) {
    const f = Math.min(1, Math.max(0, (at[0] - west) / wa));
    fixed = Math.abs(f - 0.5) < 0.02 ? 0.5 : f < 0.02 ? 0 : f > 0.98 ? 1 : f;
  }
  const tw = keys.textWidth;
  return {
    st,
    label: spec.name?.text ?? (spec.text ? text.slice(spec.text.inner.from, spec.text.inner.to) : 'The node'),
    west,
    east,
    y: a.center[1],
    south: a.south[1],
    north: a.north[1],
    fixed,
    fixedX: west + fixed * wa,
    anchor: cap.anchor,
    outer,
    shape: cap.shape,
    model,
    minWidth,
    minText,
    textWidth: tw ? { value: tw.value, own: tw.own, from: tw.from } : null,
  };
}

/** The two side handles: the side the node is placed by stays put, so it is not dragged. */
export function widthHandles(t: WidthTarget): WidthHandle[] {
  const pinned = (side: WidthSide): string => `It is placed by its ${t.anchor} (anchor=${t.anchor}), which stays put: drag the ${side === 'west' ? 'right' : 'left'} handle`;
  return [
    { side: 'west', canvas: [t.west, t.y], draggable: t.fixed >= 0.1, why: t.fixed >= 0.1 ? null : pinned('west') },
    { side: 'east', canvas: [t.east, t.y], draggable: t.fixed <= 0.9, why: t.fixed <= 0.9 ? null : pinned('east') },
  ];
}

export interface WidthDrag {
  /** The text width, pt, and as written (`3.25cm`). */
  pt: number;
  written: string;
  /** The box across as it will be (canvas pt: its anchors), and its outline's width. */
  west: number;
  east: number;
  outline: number;
  /** The minimum width stopped it. */
  stopped: boolean;
  words: string;
  reps: Replacement[] | null;
}

/** A length in a unit, as written: `3.25cm`. */
const inUnit = (pt: number, unit: string): string => `${formatNumber(pt / UNIT[unit]!, UNIT[unit]!)}${unit}`;

/**
 * A side handle dragged to `x` (canvas pt): the text width that puts that side there, snapped to
 * round steps in `unit` (the grid's step there; ⌥: free, to 0.3 pt), at least one step; never
 * narrower than the minimum width keeps the box (it stops there, and says so).
 */
export function dragWidth(text: string, t: WidthTarget, side: WidthSide, x: number, o: { snap: boolean; grid: number; unitPt: number; unit: string }): WidthDrag {
  const unit = UNIT[o.unit] ? o.unit : 'cm';
  const per = UNIT[unit]!;
  const anchors = side === 'east' ? (x - t.fixedX) / (1 - t.fixed) : (t.fixedX - x) / t.fixed;
  const raw = textWidthFor(t.model, anchors - 2 * t.outer);
  const step = o.snap && o.grid > 0 ? niceStep((o.grid * o.unitPt) / per) * per : per * Math.pow(10, -Math.max(1, decimalsFor(per)));
  let tw = Number.isFinite(raw) ? Math.max(step, Math.round(raw / step) * step) : step;
  let stopped = false;
  if (t.minWidth !== null && outlineFor(t.model, tw) < t.minWidth - 0.01) {
    // the narrowest text width the box still follows
    const least = textWidthFor(t.model, t.minWidth);
    tw = Math.max(step, Math.ceil((least - 1e-6) / step) * step);
    stopped = true;
  }
  const written = inUnit(tw, unit);
  tw = Number(written.slice(0, -unit.length)) * per;
  const outline = Math.max(outlineFor(t.model, tw), t.minWidth ?? 0);
  const wa = outline + 2 * t.outer;
  const west = t.fixedX - t.fixed * wa;
  const reps = setStyle(text, t.st, 'textWidth', written);
  const words = stopped
    ? `Its minimum width (${t.minText}) keeps the box ${inUnit(t.minWidth!, unit)} wide: the text width stops at ${written}. Narrower, its text would wrap inside a box that stays as wide`
    : `${t.label}: text width ${written}`;
  return { pt: tw, written, west, east: west + wa, outline, stopped, words, reps };
}
