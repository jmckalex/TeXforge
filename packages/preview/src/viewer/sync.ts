/**
 * Lookups in a page's `Sync` records (docs/03 §3, docs/08 §6): eight numbers per record —
 * x, y, width, height, depth, fileRef, line, column — in page coordinates (points from the
 * top-left of the unrotated page, y downwards; y is the baseline, the box spans y − height to
 * y + depth).
 *
 * No DOM.
 */
import type { FileId, Sync } from '@texforge/protocol';

export const SYNC_STRIDE = 8;

export interface SyncRecord {
  i: number;
  x: number;
  top: number;
  bottom: number;
  width: number;
  file: FileId;
  line: number;
  column: number;
}

export function syncCount(s: Sync): number {
  return Math.floor(s.records.length / SYNC_STRIDE);
}

export function syncRecord(s: Sync, i: number): SyncRecord {
  const r = s.records;
  const o = i * SYNC_STRIDE;
  const y = r[o + 1]!;
  return { i, x: r[o]!, top: y - r[o + 3]!, bottom: y + r[o + 4]!, width: r[o + 2]!, file: s.files[r[o + 5]!] ?? '', line: r[o + 6]!, column: r[o + 7]! };
}

/** The smallest box containing the point (inverse search's rule), or null. */
export function recordAt(s: Sync, x: number, y: number): SyncRecord | null {
  let best: SyncRecord | null = null;
  let bestArea = Infinity;
  for (let i = 0; i < syncCount(s); i++) {
    const r = syncRecord(s, i);
    if (r.width <= 0 || x < r.x || x > r.x + r.width || y < r.top || y > r.bottom) continue;
    const area = r.width * Math.max(r.bottom - r.top, 0.01);
    if (area < bestArea) {
      best = r;
      bestArea = area;
    }
  }
  return best;
}

/**
 * The record under a point for a right click (the preview's context menu, which asks whether the
 * point is on a TikZ picture): the smallest cell that contains it, as `recordAt` (null when that
 * cell has no source line: a fill, a running head); else, in the row of cells at the point's
 * height, the nearest cell to its left, unless another record of that row (a point record too)
 * stands between. A picture's box is a nested box whose own cells cover only its left part (its
 * drawing has none): a point further right in it lies between that part and the cell after the
 * box, and belongs to the box on its left. Null when nothing is there.
 */
export function recordUnder(s: Sync, x: number, y: number): SyncRecord | null {
  let best: SyncRecord | null = null;
  let bestArea = Infinity;
  let left: SyncRecord | null = null;
  for (let i = 0; i < syncCount(s); i++) {
    const r = syncRecord(s, i);
    if (r.width <= 0 || y < r.top || y > r.bottom || r.bottom <= r.top) continue;
    if (x >= r.x && x <= r.x + r.width) {
      const area = r.width * (r.bottom - r.top);
      if (area < bestArea) {
        best = r;
        bestArea = area;
      }
    } else if (r.line > 0 && r.x + r.width < x && (!left || r.x + r.width > left.x + left.width)) left = r;
  }
  if (best) return best.line > 0 ? best : null;
  if (!left) return null;
  const end = left.x + left.width;
  for (let i = 0; i < syncCount(s); i++) {
    const r = syncRecord(s, i);
    if (r.x > end && r.x <= x && r.top === left.top && r.bottom === left.bottom) return null;
  }
  return left;
}

/**
 * The record that best stands for vertical position `y` (anchoring): a line box that contains it,
 * else the first one below it, else the last one above it. Only boxes with a width and a source
 * line count (line 0: a running head, a paragraph's fill; sync/synctex.ts in the core).
 */
export function recordNear(s: Sync, y: number): SyncRecord | null {
  let containing: SyncRecord | null = null;
  let below: SyncRecord | null = null;
  let above: SyncRecord | null = null;
  for (let i = 0; i < syncCount(s); i++) {
    const r = syncRecord(s, i);
    if (r.width <= 0 || r.bottom <= r.top || r.line <= 0) continue;
    if (y >= r.top && y <= r.bottom) {
      // the innermost (smallest) containing box
      if (!containing || r.bottom - r.top < containing.bottom - containing.top) containing = r;
    } else if (r.top > y) {
      if (!below || r.top < below.top) below = r;
    } else if (!above || r.bottom > above.bottom) above = r;
  }
  return containing ?? below ?? above;
}

/**
 * The first box (topmost, then leftmost) for a source line, or null. With `near`, the box whose
 * top is nearest that (anchoring: a source line set as several output lines, or with a figure,
 * has boxes at several heights, and the anchor names one of them); ties go to the topmost.
 */
export function recordFor(s: Sync, file: FileId, line: number, near?: number): SyncRecord | null {
  const ref = s.files.indexOf(file);
  if (ref < 0) return null;
  let best: SyncRecord | null = null;
  for (let i = 0; i < syncCount(s); i++) {
    const o = i * SYNC_STRIDE;
    if (s.records[o + 5] !== ref || s.records[o + 6] !== line || s.records[o + 2]! <= 0) continue;
    const r = syncRecord(s, i);
    if (!best) best = r;
    else if (near !== undefined) {
      const d = Math.abs(r.top - near) - Math.abs(best.top - near);
      if (d < 0 || (d === 0 && (r.top < best.top || (r.top === best.top && r.x < best.x)))) best = r;
    } else if (r.top < best.top || (r.top === best.top && r.x < best.x)) best = r;
  }
  return best;
}
