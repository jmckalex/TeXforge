/**
 * Pictures of a reference's target for hover previews (the editor's over `\ref` and `\cite`,
 * docs/09 §7): the part of the page chosen by crop.ts, drawn by the page's home worker at the
 * picture's own scale (only that part, never the page), its ink cut out on a small canvas the CPU
 * draws (view.ts `layer2d`: no GPU image caches; handover/app-memory.md). The worker's bitmap is
 * closed at once; a few finished pictures are kept, and dropped when their page's epoch changes.
 */
import type { FileId } from '@texforge/protocol';
import type { MapLine } from './anchor.ts';
import type { ViewerController } from './controller.ts';
import { chooseCrop, fitZoom, inkBounds, isEntryName, namesEntry, rowTarget, ruleFor, type CropRule, type Rect } from './crop.ts';
import { pageRectToDisplay, pageToDisplay } from './geometry.ts';
import type { HeldPage } from './model.ts';
import { SYNC_STRIDE, syncCount } from './sync.ts';
import { layer2d } from './view.ts';

/** The preview's night theme (viewer.css `.night .tfv-layers`): a picture of a page shown elsewhere looks the same. */
export const NIGHT_FILTER = 'invert(0.9) hue-rotate(180deg)';

export interface PeekRequest {
  /** Destination names to try, in order: a label's hyperref anchor (`equation.2.3`), `cite.<key>`. */
  names?: readonly string[];
  /**
   * A citation's key: biblatex's destinations (`cite.<refsection>@<key>`) and the
   * citation-style-language package's (`cite<refsection>.<key>`) are found by it too (crop.ts
   * `namesEntry`).
   */
  citeKey?: string;
  /**
   * The label's source: the lines of the environment around it (or of its heading) and its own
   * line, 1-based, in `version` of the file if given (carried to the page's version).
   */
  block?: { file: FileId; from: number; to: number; line: number; version?: number };
  /** Where a forward search put the label (page coordinates), when nothing else finds it. */
  hit?: { page: number; rect: [number, number, number, number] };
  /** What the target is: an environment's or a heading's name, or a destination's kind (`equation`, `cite`). */
  kind: string;
  /** CSS pixels a point wanted, and the most CSS pixels the picture may take. */
  zoom: number;
  maxWidth: number;
  maxHeight: number;
}

export interface PeekPicture {
  ok: true;
  /** A 2D canvas drawn by the CPU, sized in CSS pixels by its style. */
  canvas: HTMLCanvasElement;
  /** CSS pixels. */
  width: number;
  height: number;
  /** The page (0-based) and its printed number. */
  page: number;
  pageLabel: string;
  /** Taller than the most allowed: its foot is cut. */
  cut: boolean;
  /** Go there in the preview, as a followed link goes (Back returns), marking the part shown. */
  go(): void;
}

export type PeekAnswer = PeekPicture | { ok: false; reason: 'no-pages' | 'not-found' };

/** Pictures kept for hovering the same reference again. */
const KEPT = 4;

interface Located {
  page: number;
  held: HeldPage;
  anchor: { x: number; y: number } | { rect: Rect } | null;
  block: Rect[];
  rule: CropRule;
  next?: number[];
}

export class Peek {
  readonly #c: ViewerController;
  readonly #mapLine: MapLine | undefined;
  readonly #dpr: () => number;
  #kept: Array<{ key: string; page: number; epoch: number; picture: PeekPicture }> = [];

  constructor(controller: ViewerController, o: { mapLine?: MapLine; dpr?: () => number } = {}) {
    this.#c = controller;
    this.#mapLine = o.mapLine;
    this.#dpr = o.dpr ?? (() => (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1));
  }

  /** How many pictures are kept (tests, measurements). */
  get kept(): number {
    return this.#kept.length;
  }

  /** Pictures of pages typeset again (a new epoch) go. */
  prune(): void {
    if (this.#kept.length === 0) return;
    this.#kept = this.#kept.filter((k) => this.#c.model.page(k.page)?.epoch === k.epoch);
  }

  clear(): void {
    this.#kept = [];
  }

  async peek(req: PeekRequest): Promise<PeekAnswer> {
    const model = this.#c.model;
    if (model.pages().next().done) return { ok: false, reason: 'no-pages' };
    const dpr = this.#dpr();
    const key = JSON.stringify([req.names ?? [], req.citeKey ?? '', req.block ?? null, req.hit ?? null, req.kind, req.zoom, req.maxWidth, req.maxHeight, dpr]);
    this.prune();
    const kept = this.#kept.find((k) => k.key === key);
    if (kept) {
      this.#kept = [...this.#kept.filter((k) => k !== kept), kept];
      return kept.picture;
    }
    const at = this.#locate(req);
    if (!at) return { ok: false, reason: 'not-found' };
    const lines = ((await this.#c.textOf(at.page)) ?? []).map((l) => l.bbox);
    const held = model.page(at.page);
    // (the page was typeset again while its text came: what was found may be elsewhere now)
    if (!held || held.version !== at.held.version) return { ok: false, reason: 'not-found' };
    const rect = chooseCrop({ page: held.geometry, lines, block: at.block, anchor: at.anchor, rule: at.rule, ...(at.next ? { next: at.next } : {}) });
    if (!rect) return { ok: false, reason: 'not-found' };
    const fit = fitZoom(rect[2] - rect[0], rect[3] - rect[1], { zoom: req.zoom, maxWidth: req.maxWidth, maxHeight: req.maxHeight, rule: at.rule });
    const shown: Rect = fit.cut === null ? rect : [rect[0], rect[1], rect[2], rect[1] + fit.cut];
    const scale = fit.zoom * dpr;
    const bitmap = await this.#c.drawCrop(at.page, shown, scale);
    if (!bitmap) return { ok: false, reason: 'not-found' };
    const pic = picture(bitmap, dpr, fit.cut !== null);
    // the part shown, in display points (the tile starts at the whole pixel below the rectangle's corner)
    const ox = Math.floor(shown[0] * scale);
    const oy = Math.floor(shown[1] * scale);
    const target: Rect = [(ox + pic.x0) / scale, (oy + pic.y0) / scale, (ox + pic.x1) / scale, (oy + pic.y1) / scale];
    const page = at.page;
    const answer: PeekPicture = {
      ok: true,
      canvas: pic.canvas,
      width: pic.canvas.width / dpr,
      height: pic.canvas.height / dpr,
      page,
      pageLabel: held.page.label,
      cut: fit.cut !== null,
      go: () => this.#c.showTarget(page, target),
    };
    this.#kept.push({ key, page, epoch: held.epoch, picture: answer });
    if (this.#kept.length > KEPT) this.#kept.shift();
    return answer;
  }

  /** Where the target is: its page, a point or rectangle near it, and the boxes of its source lines there. */
  #locate(req: PeekRequest): Located | null {
    const c = this.#c;
    const model = c.model;
    const rule = ruleFor(req.kind);
    let dest = null as { page: number; x: number; y: number } | null;
    for (const n of req.names ?? []) {
      dest = c.destination(n) ?? null;
      if (dest) break;
    }
    if (!dest && req.citeKey) {
      const key = req.citeKey;
      for (const [n, d] of c.destinations()) {
        if (namesEntry(n, key)) {
          dest = d;
          break;
        }
      }
    }
    let page: number | null = null;
    let anchor: Located['anchor'] = null;
    if (dest && model.page(dest.page)) {
      page = dest.page;
      const [x, y] = pageToDisplay(model.page(page)!.geometry, dest.x, dest.y);
      anchor = { x, y };
    }
    if (page === null && req.block) page = this.#pageOf(req.block);
    if (page === null && req.hit && model.page(req.hit.page)) {
      page = req.hit.page;
      anchor = { rect: pageRectToDisplay(model.page(page)!.geometry, req.hit.rect) };
    }
    if (page === null) return null;
    const held = model.page(page)!;
    // an align's row, found by its destination, is shown alone (its records are all on its \end line)
    const byDestination = anchor !== null && !('rect' in anchor);
    const block = req.block && !(byDestination && rowTarget(req.kind)) ? this.#boxes(held, req.block) : [];
    const located: Located = { page, held, anchor, block, rule };
    if (rule === 'bib') {
      // the entries after it on the page end it (natbib's, biblatex's and the citation-style-language package's names)
      const next: number[] = [];
      for (const [n, d] of c.destinations()) if (isEntryName(n) && d.page === page) next.push(pageToDisplay(held.geometry, d.x, d.y)[1]);
      located.next = next;
    }
    return located;
  }

  /** The source lines, carried from the editor's version of the file to the page's. */
  #lines(held: HeldPage, b: NonNullable<PeekRequest['block']>): { from: number; to: number; line: number } {
    const to = held.page.versions[b.file];
    const map = (l: number): number => (this.#mapLine && b.version !== undefined && to !== undefined ? this.#mapLine(b.file, l, b.version, to) : l);
    return { from: map(b.from), to: map(b.to), line: map(b.line) };
  }

  /** The first page held whose records have the label's own line, else any line of its block; or null. */
  #pageOf(b: NonNullable<PeekRequest['block']>): number | null {
    let any: number | null = null;
    const pages = [...this.#c.model.pages()].sort((x, y) => x.index - y.index);
    for (const held of pages) {
      const s = held.sync;
      if (!s) continue;
      const ref = s.files.indexOf(b.file);
      if (ref < 0) continue;
      const { from, to, line } = this.#lines(held, b);
      for (let i = 0; i < syncCount(s); i++) {
        const o = i * SYNC_STRIDE;
        if (s.records[o + 5] !== ref || s.records[o + 2]! <= 0) continue;
        const l = s.records[o + 6]!;
        if (l === line) return held.index;
        if (any === null && l >= from && l <= to) any = held.index;
      }
    }
    return any;
  }

  /** The boxes (display points) of the records of the block's lines on a page: width, and height or depth. */
  #boxes(held: HeldPage, b: NonNullable<PeekRequest['block']>): Rect[] {
    const s = held.sync;
    if (!s) return [];
    const ref = s.files.indexOf(b.file);
    if (ref < 0) return [];
    const { from, to } = this.#lines(held, b);
    const out: Rect[] = [];
    const r = s.records;
    for (let i = 0; i < syncCount(s); i++) {
      const o = i * SYNC_STRIDE;
      if (r[o + 5] !== ref) continue;
      const l = r[o + 6]!;
      const w = r[o + 2]!;
      if (l < from || l > to || w <= 0 || r[o + 3]! + r[o + 4]! <= 0) continue;
      const y = r[o + 1]!;
      out.push(pageRectToDisplay(held.geometry, [r[o]!, y - r[o + 3]!, r[o]! + w, y + r[o + 4]!]));
    }
    return out;
  }
}

/** CSS pixels of white around the ink. */
const MARGIN = 5;

/**
 * The worker's bitmap on a canvas the CPU draws, cut to its ink with a little white around it
 * (`cut`: down to its foot, where the cut is). The bitmap is closed, and the working canvas
 * emptied, before this returns. `x0`… are the part shown, in the bitmap's pixels.
 */
function picture(bitmap: ImageBitmap, dpr: number, cut: boolean): { canvas: HTMLCanvasElement; x0: number; y0: number; x1: number; y1: number } {
  const w = bitmap.width;
  const h = bitmap.height;
  const work = document.createElement('canvas');
  work.width = w;
  work.height = h;
  const ctx = layer2d(work);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const ink = inkBounds(ctx.getImageData(0, 0, w, h).data, w, h) ?? { x0: 0, y0: 0, x1: w, y1: h };
  if (cut) ink.y1 = h;
  const m = Math.round(MARGIN * dpr);
  const canvas = document.createElement('canvas');
  canvas.width = ink.x1 - ink.x0 + 2 * m;
  canvas.height = ink.y1 - ink.y0 + (cut ? m : 2 * m);
  canvas.style.width = `${canvas.width / dpr}px`;
  canvas.style.height = `${canvas.height / dpr}px`;
  const out = layer2d(canvas);
  out.fillStyle = '#fff';
  out.fillRect(0, 0, canvas.width, canvas.height);
  out.drawImage(work, ink.x0, ink.y0, ink.x1 - ink.x0, ink.y1 - ink.y0, m, m, ink.x1 - ink.x0, ink.y1 - ink.y0);
  // the working copy's pixels go now, not when it is collected
  work.width = 0;
  work.height = 0;
  return { canvas, x0: ink.x0 - m, y0: ink.y0 - m, x1: ink.x1 + m, y1: cut ? ink.y1 : ink.y1 + m };
}
