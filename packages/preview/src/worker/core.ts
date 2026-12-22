/**
 * What a raster worker does, without the worker: pages, shared objects and a priority queue of
 * jobs over one `MupdfRasteriser` with the live-document strategy (docs/08 §2–3). The worker entry
 * (raster-worker.ts) feeds it messages and turns its pixels into `ImageBitmap`s; the tests drive it
 * directly in Node.
 *
 * Shared objects are kept by number and epoch (`ResourceStore`): a page of epoch e resolves a
 * number to the newest version not later than e, so a number the engine reused after a rollback
 * cannot change a stale page that is still displayed.
 *
 * `pdf-objects` pages go to the live document. `pdf-file` pages (a whole PDF and a page number,
 * what the session sends until the engine's preview back end exists) get a document each, unless
 * they name a PDF sent once as a `file` (a manual in the documentation window): those share it.
 */
import * as mupdf from 'mupdf';
import type { Page } from '@texforge/protocol';
import { drawTileWith, pageText, pageTile, type Drawable } from '../raster/draw.ts';
import { LiveFeeder } from '../raster/feed.ts';
import { MupdfRasteriser } from '../raster/rasteriser.ts';
import type { TextLine, Tile } from '../raster/types.ts';
import { PRIORITY, type RenderRequest, type RenderTimings, type ToWorker } from './messages.ts';

export const now = (): number => performance.timeOrigin + performance.now();

interface RenderJob {
  kind: 'render';
  req: RenderRequest;
  sentAt?: number;
}
interface TextJob {
  kind: 'text';
  job: number;
  index: number;
  version: number;
  priority: number;
}
export type Job = RenderJob | TextJob;

const jobId = (j: Job): number => (j.kind === 'render' ? j.req.job : j.job);
const jobIndex = (j: Job): number => (j.kind === 'render' ? j.req.index : j.index);
const jobVersion = (j: Job): number => (j.kind === 'render' ? j.req.version : j.version);
const jobPriority = (j: Job): number => (j.kind === 'render' ? j.req.priority : j.priority);

interface FilePage {
  page: Page;
  doc: mupdf.Document;
  mu: mupdf.Page;
  /** The shared PDF's id: its document is not this page's to destroy. */
  shared?: number;
}

interface SharedFile {
  bytes: Uint8Array;
  doc: mupdf.Document | null;
}

export interface RenderOutcome<T> {
  value: T;
  bounds: Tile;
  timings: Omit<RenderTimings, 'postedAt'>;
}

export class RasterCore {
  readonly rasteriser = new MupdfRasteriser({ strategy: 'live' });
  readonly #versions = new Map<number, number>();
  readonly #files = new Map<number, FilePage>();
  /** PDFs sent once (`file`), by id, opened at their first page. */
  readonly #shared = new Map<number, SharedFile>();
  #queue: Job[] = [];
  #dropped: number[] = [];

  receive(m: ToWorker): void {
    switch (m.type) {
      case 'resources':
        this.rasteriser.setResources(m.epoch, m.objects);
        break;
      case 'page':
        this.#setPage(m.index, m.version, m.page, m.file);
        if (m.render) this.#enqueue({ kind: 'render', req: m.render, sentAt: m.sentAt });
        break;
      case 'file':
        if (!this.#shared.has(m.id)) this.#shared.set(m.id, { bytes: m.bytes, doc: null });
        break;
      case 'forget-file': {
        const f = this.#shared.get(m.id);
        if (!f) break;
        // a page still naming it (a message out of order) keeps it
        if ([...this.#files.values()].some((p) => p.shared === m.id)) break;
        f.doc?.destroy();
        this.#shared.delete(m.id);
        break;
      }
      case 'render':
        for (const req of m.requests) this.#enqueue({ kind: 'render', req });
        break;
      case 'cancel': {
        const set = new Set(m.jobs);
        this.#removeWhere((j) => set.has(jobId(j)));
        break;
      }
      case 'text':
        this.#enqueue({ kind: 'text', job: m.job, index: m.index, version: m.version, priority: PRIORITY.text });
        break;
      case 'drop':
        this.#drop(m.index);
        break;
      case 'retain': {
        const keep = new Set(m.indexes);
        for (const i of this.rasteriser.listed()) if (!keep.has(i)) this.rasteriser.dropList(i);
        break;
      }
      case 'prune':
        this.rasteriser.store.prune(m.epochs);
        break;
    }
  }

  /** The latest version of a page held here, or undefined. */
  version(index: number): number | undefined {
    return this.#versions.get(index);
  }

  get queued(): number {
    return this.#queue.length;
  }

  /** Jobs dropped since the last call (cancelled jobs are not reported: the viewer knows them). */
  takeDropped(): number[] {
    const d = this.#dropped;
    this.#dropped = [];
    return d;
  }

  /** Removes and returns the most urgent job that is still wanted; jobs for replaced versions are dropped on the way. */
  next(): Job | null {
    let best = -1;
    for (let i = 0; i < this.#queue.length; i++) {
      const j = this.#queue[i]!;
      if (best < 0 || jobPriority(j) < jobPriority(this.#queue[best]!)) best = i;
    }
    if (best < 0) return null;
    const [job] = this.#queue.splice(best, 1);
    if (this.#versions.get(jobIndex(job!)) !== jobVersion(job!)) {
      this.#dropped.push(jobId(job!));
      return this.next();
    }
    return job!;
  }

  /**
   * Draws a render job and hands the pixels (a view of wasm memory, valid only during the call)
   * to `use`. Throws what MuPDF throws.
   */
  render<T>(job: RenderJob, use: (pixels: Uint8ClampedArray, width: number, height: number) => T): RenderOutcome<T> {
    const { req } = job;
    const startedAt = now();
    const feeder = this.rasteriser.feeder;
    const purgesBefore = feeder instanceof LiveFeeder ? feeder.purges : 0;
    const drawable = this.#drawable(req.index, req.list);
    const bounds = pageTile(drawable.page, req.scale);
    const purged = feeder instanceof LiveFeeder && feeder.purges > purgesBefore;
    const loadedAt = now();
    const value = drawTileWith(drawable.target, req.rect, req.scale, (pixels) => use(pixels, req.rect.width, req.rect.height));
    const drawnAt = now();
    const timings: RenderOutcome<T>['timings'] = { startedAt, loadedAt, drawnAt, purged };
    if (job.sentAt !== undefined) timings.sentAt = job.sentAt;
    if (req.arrivedAt !== undefined) timings.arrivedAt = req.arrivedAt;
    return { value, bounds, timings };
  }

  text(job: TextJob): TextLine[] {
    const file = this.#files.get(job.index);
    if (file) return pageText(file.mu);
    return this.rasteriser.textNow(job.index);
  }

  /** Draws a small built-in page once, so that the first real drawing does not pay for wasm tier-up (docs/08 §3). */
  warm(): number {
    const t0 = performance.now();
    const doc = mupdf.Document.openDocument(WARM_PDF, 'application/pdf');
    try {
      const page = doc.loadPage(0);
      drawTileWith(page, pageTile(page, 2), 2, () => undefined);
      page.toStructuredText('preserve-whitespace').destroy();
      page.destroy();
    } finally {
      doc.destroy();
    }
    return performance.now() - t0;
  }

  /** How many shared PDFs are held, and how many of them are open (tests). */
  sharedFiles(): { held: number; open: number } {
    return { held: this.#shared.size, open: [...this.#shared.values()].filter((f) => f.doc !== null).length };
  }

  dispose(): void {
    for (const i of [...this.#files.keys()]) this.#drop(i);
    for (const f of this.#shared.values()) f.doc?.destroy();
    this.#shared.clear();
    this.rasteriser.dispose();
    this.#queue = [];
  }

  #setPage(index: number, version: number, page: Page, file?: number): void {
    const kind = page.output.kind;
    if (kind === 'pdf-objects') {
      this.#dropFile(index);
      this.rasteriser.setPage(index, page);
    } else if (kind === 'pdf-file') {
      if (this.#versions.has(index)) this.rasteriser.drop(index);
      this.#dropFile(index);
      const out = page.output as Extract<Page['output'], { kind: 'pdf-file' }>;
      const shared = file === undefined ? undefined : this.#shared.get(file);
      if (file !== undefined && !shared) throw new Error(`raster worker: page ${index} names PDF ${file}, which was not sent`);
      if (shared) {
        shared.doc ??= mupdf.Document.openDocument(shared.bytes, 'application/pdf');
        this.#files.set(index, { page, doc: shared.doc, mu: shared.doc.loadPage(out.pageInFile), shared: file });
      } else {
        const doc = mupdf.Document.openDocument(out.bytes, 'application/pdf');
        this.#files.set(index, { page, doc, mu: doc.loadPage(out.pageInFile) });
      }
    } else throw new Error(`raster worker: page ${index} is ${kind}, which the viewer draws itself`);
    this.#versions.set(index, version);
    // Queued jobs for older versions of this page are of no use any more.
    this.#removeWhere((j) => jobIndex(j) === index && jobVersion(j) !== version, true);
  }

  #drawable(index: number, list: boolean): { page: mupdf.Page; target: Drawable } {
    const file = this.#files.get(index);
    if (file) return { page: file.mu, target: file.mu };
    const page = this.rasteriser.prepare(index);
    return { page, target: list ? this.rasteriser.drawable(index, true) : page };
  }

  #enqueue(job: Job): void {
    if (this.#versions.get(jobIndex(job)) !== jobVersion(job)) {
      this.#dropped.push(jobId(job));
      return;
    }
    this.#queue.push(job);
  }

  #removeWhere(pred: (j: Job) => boolean, report = false): void {
    const keep: Job[] = [];
    for (const j of this.#queue) {
      if (!pred(j)) keep.push(j);
      else if (report) this.#dropped.push(jobId(j));
    }
    this.#queue = keep;
  }

  #dropFile(index: number): void {
    const f = this.#files.get(index);
    if (!f) return;
    f.mu.destroy();
    if (f.shared === undefined) f.doc.destroy();
    this.#files.delete(index);
  }

  #drop(index: number): void {
    this.#dropFile(index);
    this.rasteriser.drop(index);
    this.#versions.delete(index);
    this.#removeWhere((j) => jobIndex(j) === index, true);
  }
}

/** A 200 × 100 pt page with a line of Helvetica, a rule and a filled shape. */
const WARM_PDF: Uint8Array = (() => {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    '', // contents, below
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  const content = 'BT /F1 14 Tf 20 60 Td (Warm up: fi 0123) Tj ET 1 0 0 rg 20 30 m 180 30 l S 0 0 1 rg 30 10 40 12 re f';
  objects[3] = `4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`;
  let s = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const o of objects) {
    offsets.push(s.length);
    s += o;
  }
  const xref = s.length;
  s += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) s += `${String(off).padStart(10, '0')} 00000 n \n`;
  s += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
})();
