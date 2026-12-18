/**
 * The thumbnails strip (handover/project-tools.md, docs/08 §9): every page small, the pages on
 * screen marked, a click goes there. It follows the document as it grows and shrinks.
 *
 * Drawn lazily, at low resolution, by the same raster workers as the pages (each page's home
 * worker, which already holds its latest version), and always after the visible pages:
 * - a thumbnail is asked for only while the viewer has no drawing pending and no page has
 *   arrived for `IDLE_MS` (typing has paused), at the lowest priority there is, one at a time
 *   per worker, so a keystroke's page never waits behind more than one small drawing;
 * - only thumbnails in or near the strip's view, and only for pages whose version changed.
 *
 * No blinking (docs/08 §4): a thumbnail is replaced in place when its new drawing arrives; it
 * is never cleared first. A page never drawn shows its outline and number.
 */

import type { FromWorker, RenderRequest } from '../../worker/messages.ts';
import type { ViewerController } from '../controller.ts';
import { deviceSize } from '../geometry.ts';
import type { RasterPool } from '../pool.ts';
import { layer2d } from '../view.ts';

/** Job numbers of thumbnail drawings (the controller's own count up from 1). */
export const THUMB_JOB_BASE = 1_000_000_000;
/** After every priority the viewer uses (worker/messages.ts PRIORITY: 0–3). */
export const THUMB_PRIORITY = 4;
/** CSS pixels: a thumbnail's width. */
export const THUMB_WIDTH = 104;
/** No page message for this long: typing has paused, thumbnails may be drawn. */
export const IDLE_MS = 400;

const now = (): number => performance.timeOrigin + performance.now();

interface Thumb {
  el: HTMLButtonElement;
  frame: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  label: HTMLSpanElement;
  /** The version drawn, or -1. */
  drawn: number;
  /** CSS height of the frame. */
  height: number;
}

export interface ThumbnailOptions {
  pool: RasterPool;
  controller: ViewerController;
  /** A thumbnail was clicked. */
  pick(index: number): void;
}

export class ThumbnailStrip {
  readonly element: HTMLDivElement;
  readonly #o: ThumbnailOptions;
  readonly #list: HTMLDivElement;
  #thumbs: Thumb[] = [];
  readonly #inflight = new Map<number, { index: number; worker: number; version: number }>();
  readonly #busy = new Set<number>();
  readonly #drops = new Map<number, { version: number; n: number }>();
  #nextJob = THUMB_JOB_BASE;
  #visible = false;
  #lastPageAt = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #current: { first: number; last: number } | null = null;
  #disposed = false;
  /** Thumbnails drawn so far (tests and the measurement). */
  drawnCount = 0;

  constructor(o: ThumbnailOptions) {
    this.#o = o;
    this.element = document.createElement('div');
    this.element.className = 'tfv-thumbs';
    this.element.dataset.testid = 'viewer-thumbnails';
    this.element.hidden = true;
    this.element.setAttribute('role', 'listbox');
    this.element.setAttribute('aria-label', 'Pages');
    this.#list = document.createElement('div');
    this.#list.className = 'tfv-thumbs-list';
    this.element.append(this.#list);
    this.element.addEventListener('scroll', () => this.#schedule(0), { passive: true });
  }

  get visible(): boolean {
    return this.#visible;
  }

  setVisible(on: boolean): void {
    if (on === this.#visible) return;
    this.#visible = on;
    this.element.hidden = !on;
    if (on) {
      this.update();
      this.#reveal();
    } else this.#cancelAll();
  }

  /** A page or count message arrived: hold back for a while (the keystroke path comes first). */
  pageArrived(): void {
    this.#lastPageAt = now();
  }

  /** The document, the zoom or the scroll position changed: sync the list and mark the current pages. */
  update(): void {
    if (!this.#visible || this.#disposed) return;
    const c = this.#o.controller;
    const layout = c.layout;
    const count = layout.count;
    // grow and shrink with the document; what is there stays
    while (this.#thumbs.length > count) this.#thumbs.pop()!.el.remove();
    for (let i = this.#thumbs.length; i < count; i++) this.#thumbs.push(this.#make(i));
    for (let i = 0; i < count; i++) {
      const t = this.#thumbs[i]!;
      const box = layout.box(i);
      const h = box.width > 0 ? Math.round((THUMB_WIDTH * box.height) / box.width) : Math.round(THUMB_WIDTH * 1.294);
      if (h !== t.height) {
        t.height = h;
        t.frame.style.height = `${h}px`;
      }
      const label = c.model.page(i)?.page.label;
      const text = label && label !== String(i + 1) ? `${label} (${i + 1})` : String(i + 1);
      if (t.label.textContent !== text) t.label.textContent = text;
      const stale = c.pageState(i) === 'stale';
      if (t.el.classList.contains('stale') !== stale) t.el.classList.toggle('stale', stale);
    }
    const vis = c.visibleRange();
    const changed = vis?.first !== this.#current?.first || vis?.last !== this.#current?.last;
    if (changed) {
      if (this.#current) for (let i = this.#current.first; i <= this.#current.last; i++) this.#mark(i, false);
      this.#current = vis;
      if (vis) for (let i = vis.first; i <= vis.last; i++) this.#mark(i, true);
      this.#reveal();
    }
    this.#schedule(0);
  }

  /** A worker message: true if it was a thumbnail's (and is handled here, not by the controller). */
  take(m: FromWorker): boolean {
    if (m.type === 'bitmap') {
      if (m.job < THUMB_JOB_BASE) return false;
      const f = this.#inflight.get(m.job);
      this.#inflight.delete(m.job);
      if (f) this.#busy.delete(f.worker);
      const t = this.#thumbs[m.index];
      const held = this.#o.controller.model.page(m.index);
      if (t && held && held.version === m.version && !this.#disposed) this.#draw(t, m.bitmap, m.version);
      else m.bitmap.close();
      this.#schedule(0);
      return true;
    }
    if (m.type === 'dropped') {
      let mine = false;
      for (const j of m.jobs) {
        if (j < THUMB_JOB_BASE) continue;
        mine = true;
        const f = this.#inflight.get(j);
        this.#forget(j);
        // The worker does not hold this version (yet): ask again a few times, then leave it until the page changes.
        const t = f ? this.#thumbs[f.index] : undefined;
        if (!f || !t) continue;
        const d = this.#drops.get(f.index);
        const n = d && d.version === f.version ? d.n + 1 : 1;
        this.#drops.set(f.index, { version: f.version, n });
        if (n >= 3) t.drawn = f.version;
      }
      if (mine) this.#schedule(100);
      return false;
    }
    if (m.type === 'error' && m.job !== undefined && m.job >= THUMB_JOB_BASE) {
      this.#forget(m.job);
      const t = m.index !== undefined ? this.#thumbs[m.index] : undefined;
      if (t && m.version !== undefined) t.drawn = m.version; // not asked again for this version
      this.#schedule(50);
      return true;
    }
    return false;
  }

  /** A worker was replaced: its thumbnail drawings are lost. */
  restarted(worker: number): void {
    for (const [job, f] of [...this.#inflight]) if (f.worker === worker) this.#inflight.delete(job);
    this.#busy.delete(worker);
    this.#schedule(100);
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.element.remove();
  }

  /** For tests: the drawn version of each thumbnail (-1: not drawn) and the pages marked current. */
  state(): { count: number; drawn: number[]; current: number[] } {
    return {
      count: this.#thumbs.length,
      drawn: this.#thumbs.map((t) => t.drawn),
      current: this.#thumbs.flatMap((t, i) => (t.el.classList.contains('current') ? [i] : [])),
    };
  }

  // ---------------------------------------------------------------- internals

  #make(i: number): Thumb {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'tfv-thumb';
    el.dataset.testid = 'viewer-thumb';
    el.dataset.index = String(i);
    el.setAttribute('role', 'option');
    const frame = document.createElement('div');
    frame.className = 'tfv-thumb-frame';
    frame.style.width = `${THUMB_WIDTH}px`;
    const label = document.createElement('span');
    label.className = 'tfv-thumb-label';
    el.append(frame, label);
    el.addEventListener('click', () => this.#o.pick(Number(el.dataset.index)));
    this.#list.append(el);
    return { el, frame, canvas: null, label, drawn: -1, height: 0 };
  }

  #mark(i: number, on: boolean): void {
    const t = this.#thumbs[i];
    if (!t) return;
    t.el.classList.toggle('current', on);
    t.el.setAttribute('aria-selected', String(on));
  }

  /** Keep the current page in the strip's view. */
  #reveal(): void {
    const first = this.#current ? this.#thumbs[this.#current.first] : undefined;
    if (!first || !this.#visible) return;
    const top = first.el.offsetTop;
    const bottom = top + first.el.offsetHeight;
    const s = this.element;
    if (top < s.scrollTop || bottom > s.scrollTop + s.clientHeight) s.scrollTop = Math.max(0, top - s.clientHeight / 3);
  }

  #draw(t: Thumb, bitmap: ImageBitmap, version: number): void {
    // A canvas is made (or resized) and drawn in the same task: nothing blank is ever shown.
    let canvas = t.canvas;
    const fresh = !canvas;
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.className = 'tfv-thumb-canvas';
    }
    if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
    if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
    layer2d(canvas).drawImage(bitmap, 0, 0);
    bitmap.close();
    if (fresh) {
      t.frame.append(canvas);
      t.canvas = canvas;
    }
    t.drawn = version;
    this.drawnCount++;
  }

  #forget(job: number): void {
    const f = this.#inflight.get(job);
    if (!f) return;
    this.#inflight.delete(job);
    this.#busy.delete(f.worker);
  }

  #cancelAll(): void {
    const byWorker = new Map<number, number[]>();
    for (const [job, f] of this.#inflight) byWorker.set(f.worker, [...(byWorker.get(f.worker) ?? []), job]);
    for (const [w, jobs] of byWorker) this.#o.pool.post(w, { type: 'cancel', jobs });
    this.#inflight.clear();
    this.#busy.clear();
  }

  #schedule(ms: number): void {
    if (!this.#visible || this.#disposed || this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#pump();
    }, ms);
  }

  /** Ask for the next thumbnails, if the viewer is idle. */
  #pump(): void {
    if (!this.#visible || this.#disposed) return;
    const c = this.#o.controller;
    const idleFor = now() - this.#lastPageAt;
    if (c.pendingJobs() > 0 || idleFor < IDLE_MS) {
      this.#schedule(Math.max(60, IDLE_MS - idleFor));
      return;
    }
    const pool = this.#o.pool;
    if (this.#busy.size >= pool.size) return;
    // the strip's view first, then a screen above and below it
    const s = this.element;
    const top = s.scrollTop;
    const bottom = top + s.clientHeight;
    const near: number[] = [];
    const far: number[] = [];
    for (let i = 0; i < this.#thumbs.length; i++) {
      const t = this.#thumbs[i]!;
      const y0 = t.el.offsetTop;
      const y1 = y0 + t.el.offsetHeight;
      if (y1 >= top && y0 <= bottom) near.push(i);
      else if (y1 >= top - s.clientHeight && y0 <= bottom + s.clientHeight) far.push(i);
    }
    const asked = new Set([...this.#inflight.values()].map((f) => f.index));
    for (const i of [...near, ...far]) {
      if (this.#busy.size >= pool.size) break;
      const worker = pool.home(i);
      if (this.#busy.has(worker) || asked.has(i)) continue;
      const held = c.model.page(i);
      const t = this.#thumbs[i]!;
      if (!held || t.drawn === held.version) continue;
      if (held.page.output.kind === 'svg') continue; // drawn by the viewer itself, not by the workers
      const dpr = c.layout.dpr;
      const scale = (THUMB_WIDTH * dpr) / Math.max(1, held.geometry.width);
      const size = deviceSize(held.geometry, scale);
      const job = this.#nextJob++;
      const req: RenderRequest = { job, index: i, version: held.version, scale, rect: { x: 0, y: 0, width: size.width, height: size.height }, list: false, priority: THUMB_PRIORITY };
      this.#inflight.set(job, { index: i, worker, version: held.version });
      this.#busy.add(worker);
      pool.post(worker, { type: 'render', requests: [req] });
    }
  }
}
