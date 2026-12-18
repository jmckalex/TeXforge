/**
 * Forward and inverse search over `Sync` records (docs/08-preview.md §6), at line granularity:
 * the column step (matching the clicked word in the source line) is the session's.
 *
 * Coordinates are those of the records: PDF points from the page's top-left corner, y downward.
 * A rectangle is [left, top, right, bottom].
 *
 * No Node APIs.
 */
import type { Reading } from './column.ts';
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

/** A place, with the width of the text in it (a table's row: its cells' lines, side by side). */
interface Place extends ForwardHit {
  span: number;
}

export interface InverseHit {
  file: string;
  line: number;
}

/**
 * The places line `line` of `file` was typeset: on every page, runs of consecutive records with
 * that file and line, merged along their baseline; those with an area first.
 *
 * `column`, the part of the source line before the cursor (0 to 1), puts first the place the
 * cursor is typeset in when the line is typeset in several (a paragraph's line broken across a
 * page or a typeset line): the places are taken in document order, and the cursor's share of
 * the total width of their text falls in one of them. SyncTeX records have no column, so this is
 * an estimate.
 *
 * Only the pages that show the line count (`linesShown`). If none does, another line is looked
 * for (`insteadOf`): with `reading` (sync/column.ts `readingOf`: the cursor is in a macro's
 * argument that ends on a later line) and no record of the line, the line where the argument
 * ends, with the cursor's column there; else the nearest line.
 */
export function forwardSearch(pages: readonly SyncData[], file: string, line: number, column?: number, reading?: Reading): ForwardHit[] {
  const found = forwardHits(pages, file, line, column, reading);
  const places = found.places;
  const hits = places.map((h): ForwardHit => ({ page: h.page, rect: h.rect }));
  column = found.column;
  if (column === undefined || hits.length < 2) return hits;
  const total = places.reduce((a, h) => a + h.span, 0);
  if (!(total > 0)) return hits;
  const at = Math.min(1, Math.max(0, column)) * total;
  let sum = 0;
  let k = hits.length - 1;
  for (let i = 0; i < hits.length; i++) {
    sum += places[i]!.span;
    if (at < sum) {
      k = i;
      break;
    }
  }
  return [hits[k]!, ...hits.slice(0, k), ...hits.slice(k + 1)];
}

/** The lines shown nearest to a line (0 and Infinity: none), and whether `line + reading.ahead` is shown (insteadOf, linesShown). */
export interface Nearby {
  before: number;
  after: number;
  reads: boolean;
}

/**
 * The line forward search looks for when no record has `line`. A macro's argument is read whole,
 * and has the line where it ends (an inline todo note over twenty lines has the records of its
 * last line only): with `reading` (sync/column.ts: the cursor is in such an argument), that line
 * if a page shows it. Otherwise the nearest line, the earlier on a tie. Only lines pages show
 * count (`linesShown`): a line's only record can be a copy of a box made there, such as
 * `\strutbox`, set by a size or spacing command (`\onehalfspacing`) and copied by `\strut` in
 * maths pages later, which shows nothing. Null when no page shows a line of the file.
 */
export function insteadOf(line: number, near: Nearby, reading?: Reading): number | null {
  if (reading && reading.ahead > 0 && near.reads) return line + reading.ahead;
  if (near.before <= 0) return Number.isFinite(near.after) ? near.after : null;
  if (!Number.isFinite(near.after)) return near.before;
  return line - near.before <= near.after - line ? near.before : near.after;
}

/** How near (in lines) a page's text must be to a line for the line's records without an area there to count. */
export const NEAR_LINES = 50;

/**
 * The lines of `file` a page's records hold (ascending, each once): all, those of records with
 * an area, and those it shows: with an area, or without one where the page has text (records
 * with an area) of a line within NEAR_LINES of it. A copy of `\strutbox` in maths far from the
 * line that made it shows nothing; the empty box `\begin{subfigure}` leaves in its float does.
 */
export function linesShown(p: SyncData, file: string): { all: number[]; solid: number[]; shown: number[] } {
  const ref = p.files.indexOf(file);
  const all: number[] = [], text: number[] = [];
  if (ref >= 0) {
    const r = p.records;
    for (let i = 0; i < r.length; i += RECORD) {
      if (r[i + 5] !== ref || !(r[i + 6]! > 0)) continue;
      all.push(r[i + 6]!);
      if (solid(r, i)) text.push(r[i + 6]!);
    }
  }
  return shownOf(ascending(all), ascending(text));
}

/** `linesShown` from the lines of all records and of those with an area (ascending, each once). */
export function shownOf(all: number[], solid: number[]): { all: number[]; solid: number[]; shown: number[] } {
  const shown = all.filter((l) => {
    const k = lowerBound(solid, l - NEAR_LINES);
    return k < solid.length && solid[k]! <= l + NEAR_LINES;
  });
  return { all, solid, shown };
}

/** Widen `near` (insteadOf) with the lines `shown` (ascending) around `line`. */
export function nearby(shown: readonly number[], line: number, reading: Reading | undefined, near: Nearby): void {
  const k = lowerBound(shown, line);
  if (k > 0) near.before = Math.max(near.before, shown[k - 1]!);
  const after = k < shown.length && shown[k] === line ? k + 1 : k;
  if (after < shown.length) near.after = Math.min(near.after, shown[after]!);
  if (reading && reading.ahead > 0 && has(shown, line + reading.ahead)) near.reads = true;
}

function ascending(xs: number[]): number[] {
  xs.sort((a, b) => a - b);
  let n = 0;
  for (let i = 0; i < xs.length; i++) if (i === 0 || xs[i] !== xs[n - 1]) xs[n++] = xs[i]!;
  xs.length = n;
  return xs;
}

function lowerBound(s: readonly number[], x: number): number {
  let lo = 0, hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (s[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Whether ascending `s` holds `x`. */
export function has(s: readonly number[], x: number): boolean {
  const i = lowerBound(s, x);
  return i < s.length && s[i] === x;
}

/** Whether record `i` of `r` has an area (a cell, a box): what can be shown. */
export function solid(r: Float32Array, i: number): boolean {
  return r[i + 2]! > 0 && r[i + 3]! + r[i + 4]! > 0;
}

/** Whether page `p` shows `line` of `file` (linesShown), without making its lines. */
function shows(p: SyncData, file: string, line: number): boolean {
  const ref = p.files.indexOf(file);
  if (ref < 0) return false;
  const r = p.records;
  let held = false, text = false;
  for (let i = 0; i < r.length && !(held && text); i += RECORD) {
    if (r[i + 5] !== ref) continue;
    const l = r[i + 6]!;
    if (l === line) held = true;
    if (l > 0 && Math.abs(l - line) <= NEAR_LINES && solid(r, i)) text = true;
  }
  return held && text;
}

function forwardHits(pages: readonly SyncData[], file: string, line: number, column: number | undefined, reading?: Reading): { places: Place[]; column: number | undefined } {
  let target = line;
  let shown = pages.map((p) => shows(p, file, line));
  if (!shown.includes(true)) {
    // Not shown: another line. A line with records that show nothing has its own text there.
    const lines = pages.map((p) => linesShown(p, file));
    if (lines.some((l) => has(l.all, line))) reading = undefined;
    const near: Nearby = { before: 0, after: Infinity, reads: false };
    for (const l of lines) nearby(l.shown, line, reading, near);
    const t = insteadOf(line, near, reading);
    if (t === null) return { places: [], column: undefined };
    target = t;
    shown = lines.map((l) => has(l.shown, t));
    // the cursor's share of what that line holds, when it holds the cursor's text
    column = reading && t === line + reading.ahead ? reading.column : undefined;
  }
  const hits: Place[] = [];
  for (const [k, p] of pages.entries()) {
    const ref = p.files.indexOf(file);
    if (ref < 0 || !shown[k]) continue;
    const r = p.records;
    let hasArea = false;
    for (let i = 0; i < r.length && !hasArea; i += RECORD) hasArea = r[i + 5] === ref && r[i + 6] === target && r[i + 2]! > 0;
    let cur: Rect | null = null;
    let curY = NaN;
    for (let i = 0; i < r.length; i += RECORD) {
      const match = r[i + 5] === ref && r[i + 6] === target;
      if (!match) {
        if (cur) hits.push({ page: p.index, rect: cur, span: cur[2] - cur[0] });
        cur = null;
        continue;
      }
      const x = r[i]!, y = r[i + 1]!, w = r[i + 2]!, h = r[i + 3]!, d = r[i + 4]!;
      if (w <= 0 && hasArea) continue; // an empty cell, when the line has others
      if (cur && y === curY && x <= cur[2] + 0.01 && x + w >= cur[0] - 0.01) {
        cur[0] = Math.min(cur[0], x);
        cur[2] = Math.max(cur[2], x + w);
        cur[1] = Math.min(cur[1], y - h);
        cur[3] = Math.max(cur[3], y + d);
      } else {
        if (cur) hits.push({ page: p.index, rect: cur, span: cur[2] - cur[0] });
        cur = [x, y - h, x + w, y + d];
        curY = y;
      }
    }
    if (cur) hits.push({ page: p.index, rect: cur, span: cur[2] - cur[0] });
  }
  // Rectangles without an area cannot be pointed at: dropped if any other has one. Boxes that
  // hold a smaller hit on the same page are dropped: the hit is the inner one; not for a piece
  // raised or lowered within the line, such as a footnote's mark set over the text (`\tnote`).
  // A box over several typeset lines of the line is dropped too (an inline todo note's, a
  // `\parbox`'s, or TikZ's box beside the note): its lines are the places. Not a table's cell,
  // which has the row's height beside the row's other pieces: a row of p-columns stays one place.
  const solidHits = hits.filter((h) => area(h.rect) > 0);
  const use = solidHits.length > 0 ? solidHits : hits;
  const within = (a: Rect, b: Rect) => alongLine(a, b) && b[3] - b[1] < 0.8 * (a[3] - a[1]);
  const overLines = (a: Place) => {
    const lines = use.filter((b) => b !== a && b.page === a.page && b.rect[1] >= a.rect[1] - 0.5 && b.rect[3] <= a.rect[3] + 0.5 && Math.min(a.rect[2], b.rect[2]) - Math.max(a.rect[0], b.rect[0]) > 0.5 && b.rect[3] - b.rect[1] < 0.5 * (a.rect[3] - a.rect[1]));
    return lines.some((b) => lines.some((c) => Math.min(b.rect[3], c.rect[3]) <= Math.max(b.rect[1], c.rect[1])));
  };
  const cell = (a: Place) => use.some((b) => b !== a && b.page === a.page && Math.abs(a.rect[1] - b.rect[1]) < 1 && Math.abs(a.rect[3] - b.rect[3]) < 1 && (Math.abs(a.rect[2] - b.rect[0]) <= 0.5 || Math.abs(b.rect[2] - a.rect[0]) <= 0.5));
  const kept = use.filter((a) => !use.some((b) => b !== a && b.page === a.page && inside(b.rect, a.rect) && area(b.rect) < area(a.rect) && !within(a.rect, b.rect)) && !(overLines(a) && !cell(a)));
  return { places: touching(kept), column };
}

/**
 * Places that touch along one typeset line are one place: a box inside the line (a footnote's
 * raised mark, a table's cell) has its records before the line's, so the line's records of the
 * same source line come in pieces; and a table's row is its cells' lines side by side. Each place
 * where its first piece was, its text's width the pieces' together.
 */
function touching(hits: Place[]): Place[] {
  const group = hits.map((_, i) => i);
  const find = (i: number): number => (group[i] === i ? i : (group[i] = find(group[i]!)));
  for (let i = 0; i < hits.length; i++) {
    for (let j = i + 1; j < hits.length; j++) {
      const a = hits[i]!, b = hits[j]!;
      if (a.page !== b.page || !alongLine(a.rect, b.rect)) continue;
      const x = find(i), y = find(j);
      if (x !== y) group[Math.max(x, y)] = Math.min(x, y);
    }
  }
  const members = new Map<number, Place[]>();
  for (let i = 0; i < hits.length; i++) {
    const g = find(i);
    (members.get(g) ?? members.set(g, []).get(g)!).push(hits[i]!);
  }
  return [...members.values()].map((m) => {
    const rect: Rect = [Math.min(...m.map((h) => h.rect[0])), Math.min(...m.map((h) => h.rect[1])), Math.max(...m.map((h) => h.rect[2])), Math.max(...m.map((h) => h.rect[3]))];
    // The text's width: not a piece over several of the lines (a table's cell, its glue).
    const heights = m.map((h) => h.rect[3] - h.rect[1]).sort((a, b) => a - b);
    const median = heights[Math.floor(heights.length / 2)]!;
    const span = m.reduce((a, h) => a + (h.rect[3] - h.rect[1] <= 2 * median ? h.span : 0), 0);
    return { page: m[0]!.page, rect, span };
  });
}

/** Whether two rectangles touch side by side, most of the lower one's height within the other's. */
function alongLine(a: Rect, b: Rect): boolean {
  if (a[0] > b[2] + 0.5 || b[0] > a[2] + 0.5) return false;
  const overlap = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return overlap > 0 && overlap >= 0.5 * Math.min(a[3] - a[1], b[3] - b[1]);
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

function inside(inner: Rect, outer: Rect): boolean {
  return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}

function area(r: Rect): number {
  return (r[2] - r[0]) * (r[3] - r[1]);
}
