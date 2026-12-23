/**
 * A drag over the typeset pages with the platform's modifier (viewer/drag-select.ts, docs/08 §6),
 * its pure parts: the character under a point, by the quadrilateral of every character
 * (raster/types.ts); the rectangles of a highlight; and the highlighted text with, for each word,
 * the source file and line of the sync record it lies in, which the editor finds the words by.
 *
 * No DOM.
 */
import type { FileId, Sync, Version } from '@texforge/protocol';
import type { TextLine } from '../raster/types.ts';
import { displayToPage, type PageGeometry } from './geometry.ts';
import { syncCount, syncRecord, type SyncRecord } from './sync.ts';

/** A character of the pages' text: page, line of its structured text, UTF-16 offset in the line. */
export interface CharAt {
  page: number;
  line: number;
  char: number;
}

/** Reading order: negative when `a` comes first. */
export const orderOf = (a: CharAt, b: CharAt): number => a.page - b.page || a.line - b.line || a.char - b.char;

/** A line as it lies: coordinates along its text and across it, so that turned text is hit like any other. */
interface Frame {
  x: number;
  y: number;
  ux: number;
  uy: number;
  /** Where each character begins and ends along the line. */
  starts: number[];
  ends: number[];
  /** The line's extent along and across. */
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function frameOf(line: TextLine): Frame {
  const q = line.quads;
  let ux = 1;
  let uy = 0;
  for (let i = 0; i < line.text.length; i++) {
    const dx = q[8 * i + 2]! - q[8 * i]!;
    const dy = q[8 * i + 3]! - q[8 * i + 1]!;
    const d = Math.hypot(dx, dy);
    if (d > 0) {
      ux = dx / d;
      uy = dy / d;
      break;
    }
  }
  const f: Frame = { x: q[0]!, y: q[1]!, ux, uy, starts: [], ends: [], left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (let i = 0; i < line.text.length; i++) {
    let start = Infinity;
    let end = -Infinity;
    for (let k = 0; k < 8; k += 2) {
      const [along, across] = place(f, q[8 * i + k]!, q[8 * i + k + 1]!);
      start = Math.min(start, along);
      end = Math.max(end, along);
      f.top = Math.min(f.top, across);
      f.bottom = Math.max(f.bottom, across);
    }
    f.starts.push(start);
    f.ends.push(end);
    f.left = Math.min(f.left, start);
    f.right = Math.max(f.right, end);
  }
  return f;
}

/** A point along and across a line (across grows towards the text's foot). */
function place(f: Frame, x: number, y: number): [number, number] {
  return [(x - f.x) * f.ux + (y - f.y) * f.uy, (y - f.y) * f.ux - (x - f.x) * f.uy];
}

const outside = (v: number, lo: number, hi: number): number => (v < lo ? lo - v : v > hi ? v - hi : 0);

/**
 * The character of a page nearest to a display point: in the line the point is in or beside (its
 * margin), else the line above or below it in its own column; in that line, the character there,
 * or the first or last one. Null on a page without words.
 */
export function charAt(lines: readonly TextLine[], x: number, y: number): { line: number; char: number } | null {
  interface Hit {
    line: number;
    along: number;
    dx: number;
    dy: number;
    height: number;
    frame: Frame;
  }
  let beside: Hit | null = null; // at the point's height, the nearest along
  let over: Hit | null = null; // over or under the point, the nearest across
  let any: Hit | null = null;
  const far = (h: Hit): number => h.dx * h.dx + 16 * h.dy * h.dy;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.text.trim() === '') continue;
    const frame = frameOf(lines[i]!);
    const [along, across] = place(frame, x, y);
    const h: Hit = { line: i, along, dx: outside(along, frame.left, frame.right), dy: outside(across, frame.top, frame.bottom), height: frame.bottom - frame.top, frame };
    if (h.dy === 0 && (!beside || h.dx < beside.dx)) beside = h;
    if (h.dx === 0 && (!over || h.dy < over.dy)) over = h;
    if (!any || far(h) < far(any)) any = h;
  }
  // beside a line of another column, a line just above or below in this one comes first
  const hit = beside ? (beside.dx > 0 && over && over.dy < beside.height / 2 ? over : beside) : any;
  if (!hit) return null;
  const f = hit.frame;
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < f.starts.length; i++) {
    const d = outside(hit.along, f.starts[i]!, f.ends[i]!);
    if (d < bestDistance) {
      best = i;
      bestDistance = d;
    }
  }
  return { line: hit.line, char: best };
}

/** A rectangle for each line of a page from `from` to `to`, both in (null: the page's first or last). */
export function rectsOf(lines: readonly TextLine[], from: { line: number; char: number } | null, to: { line: number; char: number } | null): Array<[number, number, number, number]> {
  const rects: Array<[number, number, number, number]> = [];
  for (let i = from?.line ?? 0; i <= (to?.line ?? lines.length - 1); i++) {
    const { text, quads } = lines[i]!;
    const a = from && i === from.line ? from.char : 0;
    const b = to && i === to.line ? to.char : text.length - 1;
    if (text.slice(a, b + 1).trim() === '') continue;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let k = 8 * a; k < 8 * (b + 1); k += 2) {
      x0 = Math.min(x0, quads[k]!);
      x1 = Math.max(x1, quads[k]!);
      y0 = Math.min(y0, quads[k + 1]!);
      y1 = Math.max(y1, quads[k + 1]!);
    }
    rects.push([x0, y0, x1, y1]);
  }
  return rects;
}

// ---------------------------------------------------------------- the text and its places

/** A page as the drag has it: its text, geometry, sync records and the versions it was typeset from. */
export interface PagePart {
  index: number;
  lines: readonly TextLine[];
  geometry: PageGeometry;
  sync: Sync | null;
  versions: Readonly<Record<FileId, Version>>;
}

/** The highlighted text with some around it (the editor's `PageText`, from-page.ts). */
export interface Highlight {
  /** The pages' lines, each with a '\n'. */
  text: string;
  /** Which source line each stretch of `text` is of (`version`: of the file, as the page was made). */
  places: Array<{ from: number; to: number; file: FileId; line: number; version?: Version }>;
  /** `text.slice(from, to)` is highlighted. */
  from: number;
  to: number;
  /** The drag began at its end. */
  backward: boolean;
}

/** Characters of text taken before and after the highlight, to find its ends by. */
const CONTEXT = 500;
/** A word just outside every record's box takes the nearest one, up to this far (points). */
const SLACK = 3;

/** The source line of each word of a line, as stretches of it (spaces go with the word before). */
function placesOf(line: TextLine, part: PagePart, records: readonly SyncRecord[]): Array<{ from: number; to: number; file: FileId; line: number }> {
  // the records at the line's height, in the page's own coordinates
  const [ax, ay] = displayToPage(part.geometry, line.bbox[0], line.bbox[1]);
  const [bx, by] = displayToPage(part.geometry, line.bbox[2], line.bbox[3]);
  const [top, bottom] = [Math.min(ay, by) - SLACK, Math.max(ay, by) + SLACK];
  const band = records.filter((r) => r.bottom >= top && r.top <= bottom && r.x <= Math.max(ax, bx) + SLACK && r.x + r.width >= Math.min(ax, bx) - SLACK);
  const places: Array<{ from: number; to: number; file: FileId; line: number }> = [];
  let open = false;
  const words = /\S+/g;
  for (let m = words.exec(line.text); m; m = words.exec(line.text)) {
    const mid = 8 * (m.index + (m[0].length >> 1));
    const q = line.quads;
    const [x, y] = displayToPage(part.geometry, (q[mid]! + q[mid + 6]!) / 2, (q[mid + 1]! + q[mid + 7]!) / 2);
    let best: SyncRecord | null = null;
    let area = Infinity;
    let distance = SLACK;
    for (const r of band) {
      const d = Math.hypot(outside(x, r.x, r.x + r.width), outside(y, r.top, r.bottom));
      const a = r.width * Math.max(r.bottom - r.top, 0.01);
      // the smallest box the word is in, else the nearest
      if (d < distance || (d === distance && a < area)) [best, distance, area] = [r, d, a];
    }
    const last = places.at(-1);
    const end = m.index + m[0].length;
    if (open && last) last.to = m.index;
    open = best !== null;
    if (!best) continue;
    if (last && last.file === best.file && last.line === best.line && last.to === m.index) last.to = end;
    else places.push({ from: m.index, to: end, file: best.file, line: best.line });
  }
  return places;
}

/**
 * The text of the highlight from `a` to `b` (both in, in either order) with its places and the
 * text around it. `pages`: in reading order, those of the highlight and their neighbours.
 */
export function highlightText(pages: readonly PagePart[], a: CharAt, b: CharAt, backward: boolean): Highlight {
  const [first, last] = orderOf(a, b) <= 0 ? [a, b] : [b, a];
  const all: Array<{ part: PagePart; line: number; text: TextLine }> = pages.flatMap((part) => part.lines.map((text, line) => ({ part, line, text })));
  const at = (c: CharAt): number => all.findIndex((l) => l.part.index === c.page && l.line === c.line);
  let lo = at(first);
  let hi = at(last);
  const startLine = lo;
  const endLine = hi;
  for (let n = 0; lo > 0 && n < CONTEXT; ) n += all[--lo]!.text.text.length;
  for (let n = 0; hi < all.length - 1 && n < CONTEXT; ) n += all[++hi]!.text.text.length;

  const h: Highlight = { text: '', places: [], from: 0, to: 0, backward };
  const records = new Map<PagePart, SyncRecord[]>();
  const recordsOf = (part: PagePart): SyncRecord[] => {
    let list = records.get(part);
    if (!list) {
      list = [];
      // records of a line, with a width: not page furniture (line 0)
      if (part.sync) for (let i = 0; i < syncCount(part.sync); i++) {
        const r = syncRecord(part.sync, i);
        if (r.line > 0 && r.width > 0) list.push(r);
      }
      records.set(part, list);
    }
    return list;
  };
  for (let i = lo; i <= hi; i++) {
    const { part, text } = all[i]!;
    const offset = h.text.length;
    for (const p of placesOf(text, part, recordsOf(part))) h.places.push({ from: offset + p.from, to: offset + p.to, file: p.file, line: p.line, version: part.versions[p.file] });
    if (i === startLine) h.from = offset + first.char;
    if (i === endLine) h.to = offset + last.char + 1;
    h.text += `${text.text}\n`;
  }
  // a character written as two UTF-16 units is taken whole
  if (/[\udc00-\udfff]/.test(h.text[h.from] ?? '')) h.from--;
  if (/[\ud800-\udbff]/.test(h.text[h.to - 1] ?? '')) h.to++;
  return h;
}
