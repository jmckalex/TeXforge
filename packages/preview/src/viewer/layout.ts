/**
 * Where each page box goes: a vertical list (or two pages a row), centred, every edge on a device
 * pixel so that a bitmap drawn at the current scale is shown one pixel for one pixel.
 *
 * Units: CSS pixels for positions, PDF points for page sizes; `zoom` is CSS pixels per point
 * (100 % = 1, which at a device pixel ratio of 2 is M7a's "2×"); the drawing scale is
 * zoom × devicePixelRatio device pixels per point.
 *
 * No DOM.
 */
import { deviceSize } from './geometry.ts';

export type ZoomMode = 'fit-width' | 'fit-page' | number;
export type Spread = 'single' | 'pairs' | 'book';

export interface LayoutInput {
  count: number;
  /** Display size of page i in points. */
  size(i: number): { width: number; height: number };
  zoom: number;
  dpr: number;
  viewportWidth: number;
  spread?: Spread;
  /** Space between pages and around the list, CSS pixels. */
  gap?: number;
  padding?: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Layout {
  readonly count: number;
  readonly zoom: number;
  readonly dpr: number;
  /** zoom × dpr: device pixels per point. */
  readonly scale: number;
  readonly width: number;
  readonly height: number;
  box(i: number): Box;
  /** The page whose row contains `y`, or the nearest. -1 if there are no pages. */
  pageAt(y: number): number;
  /** Pages intersecting [top, bottom), inclusive indexes; null if none. */
  range(top: number, bottom: number): { first: number; last: number } | null;
}

export const DEFAULT_GAP = 12;
export const DEFAULT_PADDING = 12;

const snap = (v: number, dpr: number): number => Math.round(v * dpr) / dpr;

/** Rows: groups of page indexes laid side by side. */
function rows(count: number, spread: Spread): number[][] {
  const out: number[][] = [];
  if (spread === 'single') for (let i = 0; i < count; i++) out.push([i]);
  else {
    let i = 0;
    if (spread === 'book' && count > 0) out.push([i++]);
    for (; i < count; i += 2) out.push(i + 1 < count ? [i, i + 1] : [i]);
  }
  return out;
}

export function computeLayout(input: LayoutInput): Layout {
  const { count, zoom, dpr } = input;
  const gap = input.gap ?? DEFAULT_GAP;
  const pad = input.padding ?? DEFAULT_PADDING;
  const scale = zoom * dpr;
  const boxes: Box[] = new Array(count);
  const rowTops: number[] = [];
  const rowBottoms: number[] = [];
  const rowOf: number[] = new Array(count);
  let y = pad;
  let width = 0;
  const groups = rows(count, input.spread ?? 'single');
  for (let r = 0; r < groups.length; r++) {
    const g = groups[r]!;
    const sizes = g.map((i) => {
      const d = deviceSize(input.size(i), scale);
      return { w: d.width / dpr, h: d.height / dpr };
    });
    const rowWidth = sizes.reduce((s, z) => s + z.w, 0) + gap * (g.length - 1);
    const rowHeight = Math.max(...sizes.map((z) => z.h));
    let x = snap(Math.max(pad, (input.viewportWidth - rowWidth) / 2), dpr);
    // In a 'book' spread a lone first page sits on the right.
    if (input.spread === 'book' && r === 0 && g.length === 1) x = snap(Math.max(pad, input.viewportWidth / 2 + gap / 2), dpr);
    for (let k = 0; k < g.length; k++) {
      const i = g[k]!;
      boxes[i] = { x, y, width: sizes[k]!.w, height: sizes[k]!.h };
      rowOf[i] = r;
      x += sizes[k]!.w + gap;
    }
    width = Math.max(width, x - gap + pad);
    rowTops.push(y);
    rowBottoms.push(y + rowHeight);
    y += rowHeight + gap;
  }
  const height = groups.length > 0 ? y - gap + pad : 2 * pad;

  const rowAt = (yy: number): number => {
    let lo = 0;
    let hi = rowTops.length - 1;
    if (hi < 0) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (rowTops[mid]! <= yy) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  return {
    count,
    zoom,
    dpr,
    scale,
    width: Math.max(width, input.viewportWidth),
    height,
    box: (i) => boxes[i]!,
    pageAt(yy) {
      const r = rowAt(yy);
      return r < 0 ? -1 : groups[r]![0]!;
    },
    range(top, bottom) {
      if (groups.length === 0) return null;
      let r0 = rowAt(top);
      if (rowBottoms[r0]! <= top && r0 < groups.length - 1) r0++;
      let r1 = rowAt(Math.max(top, bottom - 0.001));
      if (rowTops[r1]! >= bottom) r1--;
      if (r1 < r0) return null;
      return { first: groups[r0]![0]!, last: groups[r1]!.at(-1)! };
    },
  };
}

/** The zoom (CSS px per point) a mode gives for a viewport and the widest and tallest pages. */
export function zoomFor(mode: ZoomMode, viewport: { width: number; height: number }, page: { width: number; height: number }, spread: Spread = 'single', gap = DEFAULT_GAP, padding = DEFAULT_PADDING): number {
  if (typeof mode === 'number') return mode;
  const across = spread === 'single' ? 1 : 2;
  const fitWidth = (viewport.width - 2 * padding - gap * (across - 1)) / (across * page.width);
  if (mode === 'fit-width') return Math.max(0.05, fitWidth);
  const fitHeight = (viewport.height - 2 * padding) / page.height;
  return Math.max(0.05, Math.min(fitWidth, fitHeight));
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8];

export function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

/** The next zoom step above (dir 1) or below (dir −1) `z`. */
export function stepZoom(z: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((s) => s > z + 1e-6) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find((s) => s < z - 1e-6) ?? MIN_ZOOM;
}
