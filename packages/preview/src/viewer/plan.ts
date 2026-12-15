/**
 * What to draw for a page: rectangles in device pixels at the current scale, page origin top-left.
 *
 *  - The keystroke path draws the visible part of a changed page as one pixmap (docs/08 §3).
 *  - Otherwise a page is drawn whole when it is small enough, because one pixmap of a page costs
 *    about what its visible part costs and far less than the tiles covering it (M7a: a text page
 *    at 2× is 1.25 ms whole, 6.6 ms as nine 512-pixel tiles, 3.8 ms from a display list);
 *  - a larger page (a high zoom) is drawn in square tiles on a grid anchored at the page origin,
 *    only those that meet the area wanted, from the page's display list.
 *
 * No DOM.
 */
import type { Tile } from '../raster/types.ts';

export interface PlanOptions {
  /** Pages with at most this many device pixels are drawn whole. */
  wholePage: number;
  /** Side of a tile, device pixels. */
  tile: number;
}

/** About 6.3 Mpx: an A4 page up to 3.5 device pixels per point (zoom 175 % at a ratio of 2), 25 MB. */
export const DEFAULT_PLAN: PlanOptions = { wholePage: 2400 * 2600, tile: 1024 };

export function intersect(a: Tile, b: Tile): Tile | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

export function contains(outer: Tile, inner: Tile): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

export const sameTile = (a: Tile, b: Tile): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** Integer pixel bounds covering a fractional rectangle, clipped to the page. */
export function pixelRect(page: { width: number; height: number }, x0: number, y0: number, x1: number, y1: number): Tile | null {
  const left = Math.max(0, Math.floor(x0));
  const top = Math.max(0, Math.floor(y0));
  const right = Math.min(page.width, Math.ceil(x1));
  const bottom = Math.min(page.height, Math.ceil(y1));
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}

/** The pieces that draw `area` of a page of `size` device pixels (not the keystroke path). */
export function planPieces(size: { width: number; height: number }, area: Tile | null, o: PlanOptions = DEFAULT_PLAN): Tile[] {
  const page: Tile = { x: 0, y: 0, width: size.width, height: size.height };
  if (size.width * size.height <= o.wholePage) return [page];
  const want = area ? intersect(area, page) : page;
  if (!want) return [];
  const out: Tile[] = [];
  const t = o.tile;
  for (let y = Math.floor(want.y / t) * t; y < want.y + want.height; y += t) {
    for (let x = Math.floor(want.x / t) * t; x < want.x + want.width; x += t) {
      out.push({ x, y, width: Math.min(t, size.width - x), height: Math.min(t, size.height - y) });
    }
  }
  return out;
}

/** What remains of `target` after taking away `cut`: up to four rectangles. */
export function subtract(target: Tile, cut: Tile): Tile[] {
  const i = intersect(target, cut);
  if (!i) return [target];
  const out: Tile[] = [];
  if (i.y > target.y) out.push({ x: target.x, y: target.y, width: target.width, height: i.y - target.y });
  const bottom = i.y + i.height;
  if (bottom < target.y + target.height) out.push({ x: target.x, y: bottom, width: target.width, height: target.y + target.height - bottom });
  if (i.x > target.x) out.push({ x: target.x, y: i.y, width: i.x - target.x, height: i.height });
  const right = i.x + i.width;
  if (right < target.x + target.width) out.push({ x: right, y: i.y, width: target.x + target.width - right, height: i.height });
  return out;
}

/** Whether the union of `rects` covers `target` entirely. */
export function covers(rects: readonly Tile[], target: Tile): boolean {
  let left: Tile[] = [target];
  for (const r of rects) {
    if (left.length === 0) break;
    const next: Tile[] = [];
    for (const piece of left) next.push(...subtract(piece, r));
    left = next;
  }
  return left.length === 0;
}
