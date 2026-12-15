/**
 * The fixture session's SyncTeX: an uncompressed `.synctex` file (pdflatex -synctex=-1) split into
 * the per-page records of `Sync` (docs/03 §3): x, y (baseline), width, height, depth, fileRef,
 * line, column (-1), in PDF points from the page's top-left corner.
 *
 * It follows the rules of the real splitter (packages/core/src/sync/synctex.ts, docs/08 §6 "As
 * built"), in a smaller form: inside an hbox each point record (`x`, `k`, `g`, `$`) is a cell from
 * the previous point (or the end of a nested box, or the hbox's left edge) to its own x, with the
 * hbox's baseline, height and depth; void boxes are records; an hbox without points is a record;
 * vboxes are not. Records whose input is not a project file are left out.
 *
 * No Node APIs.
 */
import type { FileId } from '@texforge/protocol';

export interface SyncPageRecords {
  records: Float32Array;
  files: FileId[];
}

/** Scaled points to big points. */
const SP_PER_BP = 65781.76;

interface OpenBox {
  hbox: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  d: number;
  tag: number;
  line: number;
  lastX: number;
  points: number;
  cells: number[][];
}

/**
 * `fileFor` names the project file of an Input path (or null for a file outside the project).
 * Returns one entry per page, in order.
 */
export function splitSynctex(text: string, fileFor: (path: string) => FileId | null): SyncPageRecords[] {
  const inputs = new Map<number, FileId | null>();
  const pages: SyncPageRecords[] = [];
  let unit = 1;
  let xOff = 0;
  let yOff = 0;
  let mag = 1000;
  let cur: number[][] | null = null;
  let files: FileId[] = [];
  let fileRefs = new Map<FileId, number>();
  const stack: OpenBox[] = [];

  const bp = (v: number): number => (v * unit * (mag / 1000)) / SP_PER_BP;
  const ref = (tag: number): number => {
    const f = inputs.get(tag);
    if (!f) return -1;
    let r = fileRefs.get(f);
    if (r === undefined) {
      r = files.length;
      files.push(f);
      fileRefs.set(f, r);
    }
    return r;
  };
  const record = (tag: number, line: number, x: number, y: number, w: number, h: number, d: number): number[] | null => {
    const r = ref(tag);
    if (r < 0) return null;
    return [bp(x + xOff), bp(y + yOff), bp(w), bp(h), bp(d), r, line, -1];
  };

  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (line === '') continue;
    const c = line[0]!;
    if (cur === null) {
      if (line.startsWith('Input:')) {
        const m = /^Input:(\d+):(.*)$/.exec(line);
        if (m) inputs.set(Number(m[1]), fileFor(m[2]!));
      } else if (line.startsWith('Unit:')) unit = Number(line.slice(5));
      else if (line.startsWith('Magnification:')) mag = Number(line.slice(14)) || 1000;
      else if (line.startsWith('X Offset:')) xOff = Number(line.slice(9));
      else if (line.startsWith('Y Offset:')) yOff = Number(line.slice(9));
      else if (c === '{') {
        cur = [];
        files = [];
        fileRefs = new Map();
        stack.length = 0;
      }
      continue;
    }
    if (c === '}') {
      pages.push({ records: Float32Array.from(cur.flat()), files });
      cur = null;
      continue;
    }
    if (line.startsWith('Input:')) {
      const m = /^Input:(\d+):(.*)$/.exec(line);
      if (m) inputs.set(Number(m[1]), fileFor(m[2]!));
      continue;
    }
    const m = /^[[(hvxkg$]([0-9]+),([0-9]+):(-?[0-9]+),(-?[0-9]+)(?::(-?[0-9]+)(?:,(-?[0-9]+),(-?[0-9]+))?)?/.exec(line);
    if (!m) {
      if (c === ')' || c === ']') {
        const box = stack.pop();
        if (!box) continue;
        const parent = stack.at(-1);
        if (box.hbox) {
          if (box.points === 0) {
            const r = record(box.tag, box.line, box.x, box.y, box.w, box.h, box.d);
            if (r) cur.push(r);
          } else {
            box.cells.sort((a, b) => a[0]! - b[0]!);
            cur.push(...box.cells);
          }
        }
        if (parent?.hbox) parent.lastX = box.x + box.w;
      }
      continue;
    }
    const tag = Number(m[1]);
    const ln = Number(m[2]);
    const x = Number(m[3]);
    const y = Number(m[4]);
    const w = m[5] !== undefined ? Number(m[5]) : 0;
    const h = m[6] !== undefined ? Number(m[6]) : 0;
    const d = m[7] !== undefined ? Number(m[7]) : 0;
    const top = stack.at(-1);
    switch (c) {
      case '[':
      case '(':
        stack.push({ hbox: c === '(', x, y, w, h, d, tag, line: ln, lastX: x, points: 0, cells: [] });
        break;
      case 'h':
      case 'v': {
        const r = record(tag, ln, x, y, w, h, d);
        if (r) cur.push(r);
        if (top?.hbox) top.lastX = x + w;
        break;
      }
      case 'x':
      case 'k':
      case 'g':
      case '$': {
        if (!top?.hbox) break;
        top.points++;
        const from = c === 'k' && w > 0 ? Math.min(top.lastX, x - w) : top.lastX;
        if (x > from) {
          const r = record(tag, ln, from, top.y, x - from, top.h, top.d);
          if (r) top.cells.push(r);
        }
        top.lastX = x;
        break;
      }
    }
  }
  return pages;
}
