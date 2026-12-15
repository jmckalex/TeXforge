/**
 * Forward and inverse search over `Sync` records (docs/08-preview.md §6), at line granularity:
 * the column step (matching the clicked word in the source line) is the session's.
 *
 * Coordinates are those of the records: PDF points from the page's top-left corner, y downward.
 * A rectangle is [left, top, right, bottom].
 *
 * No Node APIs.
 */
import { RECORD } from './synctex.ts';

/** What search needs of a page: `Sync`'s records and files (paths or file ids). */
export interface SyncData {
  index: number;
  records: Float32Array;
  files: readonly string[];
}

export type Rect = [number, number, number, number];

export interface ForwardHit {
  page: number;
  rect: Rect;
}

export interface InverseHit {
  file: string;
  line: number;
}

/**
 * The places line `line` of `file` was typeset: on every page, runs of consecutive records with
 * that file and line, merged along their baseline; those with an area first. If no record has exactly that line, the nearest
 * line of the same file that has records is used (earlier lines win ties), as SyncTeX does.
 *
 * `column`, the part of the source line before the cursor (0 to 1), puts first the place the
 * cursor is typeset in when the line is typeset in several (a paragraph's line broken across a
 * page or a typeset line): the places are taken in document order, and the cursor's share of
 * their total width falls in one of them. SyncTeX records have no column, so this is an estimate.
 */
export function forwardSearch(pages: readonly SyncData[], file: string, line: number, column?: number): ForwardHit[] {
  const hits = forwardHits(pages, file, line);
  if (column === undefined || hits.length < 2) return hits;
  const width = (h: ForwardHit) => Math.max(0, h.rect[2] - h.rect[0]);
  const total = hits.reduce((a, h) => a + width(h), 0);
  if (!(total > 0)) return hits;
  const at = Math.min(1, Math.max(0, column)) * total;
  let sum = 0;
  let k = hits.length - 1;
  for (let i = 0; i < hits.length; i++) {
    sum += width(hits[i]!);
    if (at < sum) {
      k = i;
      break;
    }
  }
  return [hits[k]!, ...hits.slice(0, k), ...hits.slice(k + 1)];
}

function forwardHits(pages: readonly SyncData[], file: string, line: number): ForwardHit[] {
  let target = line;
  if (!hasLine(pages, file, line)) {
    let best = -1;
    for (const p of pages) {
      const ref = p.files.indexOf(file);
      if (ref < 0) continue;
      const r = p.records;
      for (let i = 0; i < r.length; i += RECORD) {
        if (r[i + 5] !== ref) continue;
        const l = r[i + 6]!;
        if (l <= 0) continue;
        if (best < 0 || Math.abs(l - line) < Math.abs(best - line) || (Math.abs(l - line) === Math.abs(best - line) && l < best)) best = l;
      }
    }
    if (best < 0) return [];
    target = best;
  }
  const hits: ForwardHit[] = [];
  for (const p of pages) {
    const ref = p.files.indexOf(file);
    if (ref < 0) continue;
    const r = p.records;
    let hasArea = false;
    for (let i = 0; i < r.length && !hasArea; i += RECORD) hasArea = r[i + 5] === ref && r[i + 6] === target && r[i + 2]! > 0;
    let cur: Rect | null = null;
    let curY = NaN;
    for (let i = 0; i < r.length; i += RECORD) {
      const match = r[i + 5] === ref && r[i + 6] === target;
      if (!match) {
        if (cur) hits.push({ page: p.index, rect: cur });
        cur = null;
        continue;
      }
      const x = r[i]!, y = r[i + 1]!, w = r[i + 2]!, h = r[i + 3]!, d = r[i + 4]!;
      if (w <= 0 && hasArea) continue; // an empty cell, when the line has others
      if (cur && y === curY && x <= cur[2] + 0.01) {
        cur[2] = Math.max(cur[2], x + w);
        cur[1] = Math.min(cur[1], y - h);
        cur[3] = Math.max(cur[3], y + d);
      } else {
        if (cur) hits.push({ page: p.index, rect: cur });
        cur = [x, y - h, x + w, y + d];
        curY = y;
      }
    }
    if (cur) hits.push({ page: p.index, rect: cur });
  }
  // Rectangles without an area cannot be pointed at: dropped if any other has one. Boxes that
  // hold a smaller hit on the same page are dropped: the hit is the inner one.
  const solid = hits.filter((h) => area(h.rect) > 0);
  const use = solid.length > 0 ? solid : hits;
  return use.filter((a) => !use.some((b) => b !== a && b.page === a.page && inside(b.rect, a.rect) && area(b.rect) < area(a.rect)));
}

/**
 * The file and line at point (x, y) of a page: the smallest record that contains the point;
 * failing that, the nearest record. Records with line 0 (no source) are not chosen; records with
 * no area only when no record with an area is as near.
 */
export function inverseSearch(page: SyncData, x: number, y: number): InverseHit | null {
  const r = page.records;
  let best = -1, bestArea = Infinity, bestDist = Infinity;
  for (let i = 0; i < r.length; i += RECORD) {
    if (!(r[i + 6]! > 0)) continue;
    const left = r[i]!, top = r[i + 1]! - r[i + 3]!, right = left + r[i + 2]!, bottom = r[i + 1]! + r[i + 4]!;
    const dx = x < left ? left - x : x > right ? x - right : 0;
    const dy = y < top ? top - y : y > bottom ? y - bottom : 0;
    const dist = dx * dx + dy * dy;
    // Empty records (no width or no height) only when nothing with an area is as near.
    const a = right > left && bottom > top ? (right - left) * (bottom - top) : Infinity;
    if (dist < bestDist || (dist === bestDist && a < bestArea)) {
      best = i;
      bestDist = dist;
      bestArea = a;
    }
  }
  if (best < 0) return null;
  return { file: page.files[r[best + 5]!]!, line: r[best + 6]! };
}

function hasLine(pages: readonly SyncData[], file: string, line: number): boolean {
  for (const p of pages) {
    const ref = p.files.indexOf(file);
    if (ref < 0) continue;
    const r = p.records;
    for (let i = 0; i < r.length; i += RECORD) if (r[i + 5] === ref && r[i + 6] === line) return true;
  }
  return false;
}

function inside(inner: Rect, outer: Rect): boolean {
  return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

function area(r: Rect): number {
  return (r[2] - r[0]) * (r[3] - r[1]);
}
