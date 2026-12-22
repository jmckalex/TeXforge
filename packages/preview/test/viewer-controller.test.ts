/**
 * The viewer's controller with a recording surface and a scripted raster pool: no flashes (old
 * pixels stay until the new ones cover the visible part, then swap in one step), the keystroke
 * path, zoom, the cache cap, the page count, staleness, follow and inverse search.
 */
import { describe, expect, it } from 'vitest';
import type { Page, Request, View } from '@texforge/protocol';
import { ResourceStore } from '../src/raster/store.ts';
import type { Tile } from '../src/raster/types.ts';
import { screenCacheCap } from '../src/viewer/cache.ts';
import { scaleRect, ViewerController, type Layer, type PageView, type Surface, type Viewport } from '../src/viewer/controller.ts';
import { covers, intersect, type PlanOptions } from '../src/viewer/plan.ts';
import type { RasterPool } from '../src/viewer/pool.ts';
import { PRIORITY, type RenderRequest, type ToWorker } from '../src/worker/messages.ts';
import { fakePage, fakeSync, invalidated, status } from './viewer-helpers.ts';

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

class FakeSurface implements Surface {
  vp: Viewport = { top: 0, left: 0, width: 900, height: 700 };
  content = { width: 0, height: 0 };
  placed = new Map<number, PageView>();
  layers = new Map<number, readonly Layer[]>();
  released: Layer[] = [];
  scrolls: Array<{ top: number; smooth: boolean }> = [];
  /** False: a smooth scroll is only recorded, and the test moves the viewport step by step. */
  smoothInstant = true;
  marks: Array<{ kind: string; marks: unknown[] }> = [];
  /** Called after every change of a page's layers. */
  onLayers: ((index: number) => void) | null = null;
  setLayersCalls = 0;

  viewport(): Viewport {
    return { ...this.vp };
  }
  dpr(): number {
    return 2;
  }
  setContent(width: number, height: number): void {
    this.content = { width, height };
  }
  scrollTo(top: number, left: number | null, smooth: boolean): void {
    if (smooth && !this.smoothInstant) {
      this.scrolls.push({ top, smooth });
      return;
    }
    this.vp.top = top;
    if (left !== null) this.vp.left = left;
    this.scrolls.push({ top, smooth });
  }
  place(view: PageView): void {
    this.placed.set(view.index, view);
  }
  remove(index: number): void {
    this.placed.delete(index);
    this.layers.delete(index);
  }
  setLayers(index: number, layers: readonly Layer[]): void {
    this.setLayersCalls++;
    this.layers.set(index, [...layers]);
    this.onLayers?.(index);
  }
  release(layer: Layer): void {
    this.released.push(layer);
    layer.bitmap = null;
  }
  setText(): void {}
  links = new Map<number, readonly unknown[]>();
  setLinks(index: number, links: readonly unknown[] | null): void {
    this.links.set(index, links ?? []);
  }
  highlight(kind: 'cursor' | 'find' | 'find-current', marks: ReadonlyArray<unknown>): void {
    this.marks.push({ kind, marks: [...marks] });
  }
  afterFrame(cb: () => void): void {
    queueMicrotask(cb);
  }
  hlock = false;
  lockHorizontal(locked: boolean): void {
    this.hlock = locked;
  }
}

interface Posted {
  worker: number;
  m: ToWorker;
}

class FakePool implements RasterPool {
  readonly size = 2;
  posts: Posted[] = [];
  /** Render requests not yet answered. */
  queue: RenderRequest[] = [];
  versions = new Map<number, number>();
  bitmapsMade = 0;
  closed = 0;

  home(index: number): number {
    return index % this.size;
  }
  post(worker: number, m: ToWorker): void {
    this.posts.push({ worker, m });
    if (m.type === 'page') {
      this.versions.set(m.index, m.version);
      this.queue = this.queue.filter((r) => r.index !== m.index || r.version === m.version);
      if (m.render) this.queue.push(m.render);
    } else if (m.type === 'render') this.queue.push(...m.requests);
    else if (m.type === 'cancel') this.queue = this.queue.filter((r) => !m.jobs.includes(r.job));
  }
  broadcast(m: ToWorker): void {
    for (let i = 0; i < this.size; i++) this.post(i, m);
  }
  dispose(): void {}

  /** Answers queued requests (all, or those matching), most urgent first, as the worker would. */
  answer(viewer: ViewerController, pick: (r: RenderRequest) => boolean = () => true, limit = Infinity): number {
    let n = 0;
    for (;;) {
      const candidates = this.queue.filter(pick).sort((a, b) => a.priority - b.priority);
      const r = candidates[0];
      if (!r || n >= limit) return n;
      this.queue.splice(this.queue.indexOf(r), 1);
      n++;
      if (this.versions.get(r.index) !== r.version) {
        viewer.workerMessage({ type: 'dropped', jobs: [r.job] }, this.home(r.index));
        continue;
      }
      const bitmap = { width: r.rect.width, height: r.rect.height, close: () => this.closed++ } as unknown as ImageBitmap;
      this.bitmapsMade++;
      const t = performance.timeOrigin + performance.now();
      viewer.workerMessage(
        { type: 'bitmap', job: r.job, index: r.index, version: r.version, scale: r.scale, rect: r.rect, bitmap, bounds: r.rect, timings: { startedAt: t, loadedAt: t, drawnAt: t, postedAt: t, purged: false } },
        this.home(r.index),
      );
    }
  }

  pagesPosted(): Array<Extract<ToWorker, { type: 'page' }>> {
    return this.posts.map((p) => p.m).filter((m): m is Extract<ToWorker, { type: 'page' }> => m.type === 'page');
  }
}

function setup(o: { pages?: number; plan?: PlanOptions; cacheBytes?: number } = {}) {
  const surface = new FakeSurface();
  const pool = new FakePool();
  const sent: Array<View | Request> = [];
  const viewer = new ViewerController({ pool, surface, send: (m) => sent.push(m), plan: o.plan, cacheBytes: o.cacheBytes, settleMs: 20 });
  return { surface, pool, sent, viewer };
}

async function open(viewer: ViewerController, pool: FakePool, pages: number): Promise<void> {
  viewer.receive(status('booting', 0, 0));
  viewer.receive(invalidated(1, 0, pages));
  for (let i = 0; i < pages; i++) viewer.receive(fakePage(i, 1));
  viewer.receive(status('settled', 1, pages, pages));
  await flush();
  // Answer until nothing more is asked for.
  for (let k = 0; k < 20 && pool.queue.length > 0; k++) {
    pool.answer(viewer);
    await flush();
  }
}

/** Every visible page is covered by layers, and by layers of one version (the newest there): no blank, no mixed frame. */
function checkVisible(viewer: ViewerController, surface: FakeSurface, index: number): string | null {
  const visible = viewer.visibleRect(index);
  if (!visible) return null;
  const scale = viewer.layout.scale;
  const layers = (surface.layers.get(index) ?? []).filter((l) => intersect(scaleRect(l.rect, scale / l.scale), visible));
  if (layers.length === 0) return `page ${index}: nothing on screen`;
  const all = layers.map((l) => scaleRect(l.rect, scale / l.scale));
  if (!covers(all, visible)) return `page ${index}: blank area`;
  const newest = Math.max(...layers.map((l) => l.version));
  const top = layers.filter((l) => l.version === newest).map((l) => scaleRect(l.rect, scale / l.scale));
  if (!covers(top, visible)) return `page ${index}: versions mixed on screen`;
  return null;
}

/** The bytes of the layers of pages within a screen of the viewport, either way: what the cache keeps whatever its cap. */
function nearBytes(viewer: ViewerController, surface: FakeSurface): number {
  const vp = surface.vp;
  const near = viewer.layout.range(Math.max(0, vp.top - vp.height), vp.top + 2 * vp.height);
  let bytes = 0;
  if (near) for (let i = near.first; i <= near.last; i++) for (const l of viewer.layers(i)) bytes += l.bytes;
  return bytes;
}

describe('the viewer controller', () => {
  it('opens a document: page boxes near the viewport, visible pages drawn first, then one screen ahead', async () => {
    const { surface, pool, viewer, sent } = setup();
    await open(viewer, pool, 10);
    expect(surface.content.height).toBeGreaterThan(10 * 800);
    const vis = viewer.visibleRange()!;
    expect(vis.first).toBe(0);
    for (let i = vis.first; i <= vis.last; i++) expect(checkVisible(viewer, surface, i)).toBeNull();
    // Only pages near the viewport have boxes.
    expect(Math.max(...surface.placed.keys())).toBeLessThan(5);
    // Each page went to its home worker.
    for (const p of pool.pagesPosted()) expect(p.index % 2).toBe(pool.posts.find((q) => q.m === p)!.worker);
    // The session is told what is visible.
    expect(sent.at(-1)).toMatchObject({ type: 'view', pages: vis, follow: true });
  });

  it('a page that changes on screen is sent with one drawing of its visible part (the keystroke path), and swaps without a blank or mixed frame', async () => {
    const { surface, pool, viewer } = setup();
    await open(viewer, pool, 10);
    surface.vp.top = viewer.layout.box(2).y + 300;
    viewer.scrolled();
    await flush();
    pool.answer(viewer);
    await flush();
    const failures: string[] = [];
    surface.onLayers = (i) => {
      const f = checkVisible(viewer, surface, i);
      if (f) failures.push(f);
    };
    const before = surface.layers.get(2)!;
    const posts = pool.posts.length;
    const metricsBefore = viewer.metrics.length;
    viewer.receive(invalidated(2, 2));
    viewer.receive(fakePage(2, 2, { content: 'edited' }));
    // Synchronously, before any microtask: the page and its drawing in one message to its home worker.
    const msg = pool.posts.slice(posts).find((p) => p.m.type === 'page' && p.m.index === 2)!;
    expect(msg.worker).toBe(0);
    const render = (msg.m as Extract<ToWorker, { type: 'page' }>).render!;
    expect(render.priority).toBe(PRIORITY.keystroke);
    expect(render.rect).toEqual(viewer.visibleRect(2));
    expect(render.list).toBe(false);
    await flush();
    // The old pixels are still there.
    expect(surface.layers.get(2)).toEqual(before);
    pool.answer(viewer, (r) => r.job === render.job);
    await flush();
    const now = surface.layers.get(2)!;
    expect(now.at(-1)!.version).not.toBe(before[0]!.version);
    expect(checkVisible(viewer, surface, 2)).toBeNull();
    // The rest of the page follows at a lower priority once the typing pauses (another key may
    // change the page again), and replaces the partial drawing.
    expect(pool.queue.some((r) => r.index === 2 && r.priority === PRIORITY.ahead)).toBe(false);
    await new Promise((r) => setTimeout(r, 320));
    expect(pool.queue.some((r) => r.index === 2 && r.priority === PRIORITY.ahead)).toBe(true);
    pool.answer(viewer);
    await flush();
    expect(failures).toEqual([]);
    expect(viewer.metrics.length).toBe(metricsBefore + 1);
    const m = viewer.metrics.at(-1)!;
    expect(m.index).toBe(2);
    expect(m.swappedAt).toBeGreaterThanOrEqual(m.arrivedAt);
    expect(m.frameAt).toBeGreaterThanOrEqual(m.swappedAt!);
  });

  it('while keys arrive only what is on screen is drawn: the rest of the page and the screen ahead wait for a pause', async () => {
    const { surface, pool, viewer } = setup();
    await open(viewer, pool, 10);
    surface.vp.top = viewer.layout.box(2).y + 300;
    viewer.scrolled();
    await flush();
    pool.answer(viewer);
    await flush();
    const ahead = () => pool.queue.filter((r) => r.priority >= PRIORITY.ahead);
    // Five keys 60 ms apart, each changing page 2 (on screen) and pages 3-5 (below it, partly ahead).
    for (let k = 0; k < 5; k++) {
      viewer.receive(invalidated(2 + k, 2));
      for (let i = 2; i < 6; i++) viewer.receive(fakePage(i, 2 + k, { content: `key ${k} page ${i}` }));
      await flush();
      expect(ahead(), `key ${k}`).toEqual([]);
      // the keystroke drawings are made
      pool.answer(viewer, (r) => r.priority < PRIORITY.ahead);
      await new Promise((r) => setTimeout(r, 60));
    }
    for (let i = 2; i <= viewer.visibleRange()!.last; i++) expect(checkVisible(viewer, surface, i)).toBeNull();
    // The pause: the rest is asked for.
    await new Promise((r) => setTimeout(r, 300));
    expect(ahead().length).toBeGreaterThan(0);
    expect(ahead().some((r) => r.index === 2)).toBe(true);
  });

  it('with tiles, a zoom keeps the old pixels until every visible tile at the new scale is in, then swaps at once', async () => {
    const plan = { wholePage: 200 * 200, tile: 256 };
    const { surface, pool, viewer } = setup({ plan });
    await open(viewer, pool, 4);
    const failures: string[] = [];
    surface.onLayers = (i) => {
      const f = checkVisible(viewer, surface, i);
      if (f) failures.push(f);
    };
    viewer.setZoom(viewer.layout.zoom * 1.25);
    await flush();
    const scale = viewer.layout.scale;
    const visible = viewer.visibleRect(0)!;
    const tiles = pool.queue.filter((r) => r.index === 0 && r.scale === scale && intersect(r.rect, visible));
    expect(tiles.length).toBeGreaterThan(4);
    // Deliver the visible tiles one by one: what covers the visible part is all old scale until
    // the last one, then all new scale.
    const shownScales = (): Set<number> =>
      new Set((surface.layers.get(0) ?? []).filter((l) => intersect(scaleRect(l.rect, scale / l.scale), visible)).map((l) => l.scale));
    let changes = 0;
    for (let k = 0; k < tiles.length; k++) {
      pool.answer(viewer, (r) => r.job === tiles[k]!.job);
      await flush();
      const s = shownScales();
      if (k < tiles.length - 1) expect(s.has(scale), `tile ${k} of ${tiles.length}`).toBe(false);
      else {
        expect(s.has(scale)).toBe(true);
        changes++;
      }
    }
    expect(changes).toBe(1);
    pool.answer(viewer);
    await flush();
    expect(failures).toEqual([]);
    expect(checkVisible(viewer, surface, 0)).toBeNull();
  });

  it('a bitmap for a part of the page that is off screen is shown at once', async () => {
    const { surface, pool, viewer } = setup();
    await open(viewer, pool, 10);
    // Page 1 is partly visible; the page after the visible ones is drawn ahead and attached.
    const vis = viewer.visibleRange()!;
    const ahead = vis.last + 1;
    expect(surface.layers.get(ahead)?.length ?? 0).toBeGreaterThan(0);
  });

  it('zooming shows the old bitmaps scaled until new ones cover the view', async () => {
    const { surface, pool, viewer } = setup();
    await open(viewer, pool, 6);
    const failures: string[] = [];
    surface.onLayers = (i) => {
      const f = checkVisible(viewer, surface, i);
      if (f) failures.push(f);
    };
    const oldScale = viewer.layout.scale;
    viewer.setZoom(viewer.layout.zoom * 1.5);
    await flush();
    expect(viewer.layout.scale).not.toBe(oldScale);
    const vis = viewer.visibleRange()!;
    for (let i = vis.first; i <= vis.last; i++) expect(checkVisible(viewer, surface, i)).toBeNull();
    for (let k = 0; k < 10 && pool.queue.length > 0; k++) {
      pool.answer(viewer);
      await flush();
    }
    for (let i = vis.first; i <= vis.last; i++) expect(surface.layers.get(i)!.every((l) => l.scale === viewer.layout.scale)).toBe(true);
    expect(failures).toEqual([]);
  });

  it('a pinch draws nothing until it rests', async () => {
    const { pool, viewer } = setup();
    await open(viewer, pool, 6);
    const asked = pool.queue.length + pool.bitmapsMade;
    viewer.pinch(1.1, { x: 450, y: 350 });
    viewer.pinch(1.1, { x: 450, y: 350 });
    await flush();
    expect(pool.queue.length + pool.bitmapsMade).toBe(asked);
    await new Promise((r) => setTimeout(r, 40));
    await flush();
    expect(pool.queue.length).toBeGreaterThan(0);
  });

  it('keeps the cache under its cap, never evicting what is on screen or within a screen of it', async () => {
    const pageBytes = 1300 * 1840 * 4; // about one page at this zoom
    const cap = pageBytes * 4;
    const { surface, pool, viewer } = setup({ cacheBytes: cap });
    await open(viewer, pool, 30);
    for (let i = 0; i < 30; i += 2) {
      surface.vp.top = viewer.layout.box(i).y;
      viewer.scrolled();
      await flush();
      pool.answer(viewer);
      await flush();
      const vis = viewer.visibleRange()!;
      for (let p = vis.first; p <= vis.last; p++) expect(checkVisible(viewer, surface, p)).toBeNull();
      expect(viewer.cache.bytes).toBeLessThanOrEqual(Math.max(cap, nearBytes(viewer, surface)));
    }
    expect(surface.released.length).toBeGreaterThan(10);
    expect(viewer.cache.evicted).toBeGreaterThan(0);
  });

  it('without a cap given, caps the cache by the size of the viewport, and follows it', async () => {
    const { surface, pool, viewer } = setup();
    expect(viewer.cache.cap).toBe(screenCacheCap(900, 700, 2));
    await open(viewer, pool, 10);
    surface.vp = { ...surface.vp, width: 1400, height: 1200 };
    viewer.scrolled();
    await flush();
    expect(viewer.cache.cap).toBe(screenCacheCap(1400, 1200, 2));
  });

  it('follows the page count: grows and shrinks the scroll extent, removes surplus pages', async () => {
    const { surface, pool, viewer } = setup();
    await open(viewer, pool, 10);
    const h10 = surface.content.height;
    viewer.receive(invalidated(2, 9, 12));
    await flush();
    expect(surface.content.height).toBeGreaterThan(h10);
    surface.vp.top = viewer.layout.box(8).y;
    viewer.scrolled();
    await flush();
    pool.answer(viewer);
    await flush();
    expect(surface.placed.has(9)).toBe(true);
    viewer.receive(invalidated(3, 2, 5));
    await flush();
    expect(viewer.layout.count).toBe(5);
    expect(surface.placed.has(9)).toBe(false);
    expect(pool.posts.some((p) => p.m.type === 'drop' && p.m.index === 9)).toBe(true);
    expect(surface.content.height).toBeLessThan(h10);
  });

  it('pages of another size than A4 arriving after the page count get boxes of their own size (a kept document shown again)', async () => {
    const { surface, pool, viewer } = setup();
    // The replay of a kept document: the total first, then the pages (US Letter).
    viewer.receive(invalidated(1, 0, 12));
    for (let i = 0; i < 12; i++) viewer.receive(fakePage(i, 1, { width: 612, height: 792 }));
    await flush();
    for (let k = 0; k < 20 && pool.queue.length > 0; k++) {
      pool.answer(viewer);
      await flush();
    }
    const scale = viewer.layout.scale;
    for (let i = 0; i < 12; i++) {
      const box = viewer.layout.box(i);
      expect([Math.round(box.width * 2), Math.round(box.height * 2)]).toEqual([Math.ceil(612 * scale), Math.ceil(792 * scale)]);
    }
    const vis = viewer.visibleRange()!;
    for (let i = vis.first; i <= vis.last; i++) expect(checkVisible(viewer, surface, i)).toBeNull();
    for (let i = vis.first; i <= vis.last; i++) expect(viewer.visibleCoverage(i)!.covered).toBe(true);
  });

  it('marks stale pages, and provisional ones until they come again complete', async () => {
    const { surface, pool, viewer } = setup();
    await open(viewer, pool, 4);
    viewer.receive(invalidated(2, 1));
    await flush();
    expect(surface.placed.get(0)!.state).toBe('current');
    expect(surface.placed.get(1)!.state).toBe('stale');
    viewer.receive(fakePage(1, 2, { provisional: true }));
    await flush();
    expect(surface.placed.get(1)!.state).toBe('stale');
    viewer.receive(fakePage(1, 2));
    await flush();
    expect(surface.placed.get(1)!.state).toBe('current');
  });

  it('a failed drawing keeps the last bitmap and shows a badge', async () => {
    const { surface, pool, viewer } = setup();
    await open(viewer, pool, 3);
    const before = surface.layers.get(0);
    viewer.receive(invalidated(2, 0));
    viewer.receive(fakePage(0, 2, { content: 'broken' }));
    const ks = pool.queue.find((r) => r.index === 0)!;
    pool.queue = pool.queue.filter((r) => r !== ks);
    viewer.workerMessage({ type: 'error', job: ks.job, index: 0, version: ks.version, message: 'syntax error in content stream' }, 0);
    await flush();
    expect(surface.placed.get(0)!.error).toMatch(/syntax error/);
    expect(surface.layers.get(0)).toEqual(before);
  });

  it('a forward reply outside the middle of the viewport scrolls to it and marks it', async () => {
    const { surface, pool, viewer } = setup();
    await open(viewer, pool, 10);
    viewer.receive({ type: 'forward', id: 0, hits: [{ page: 6, rect: [72, 300, 500, 312] }] });
    expect(surface.scrolls.length).toBe(1);
    const box = viewer.layout.box(6);
    const y = box.y + 300 * viewer.layout.zoom;
    expect(y).toBeGreaterThanOrEqual(surface.vp.top + 0.2 * surface.vp.height - 1);
    expect(y).toBeLessThanOrEqual(surface.vp.top + 0.8 * surface.vp.height + 1);
    expect(surface.marks.at(-1)).toMatchObject({ kind: 'cursor' });
    // Inside the band (the view stopped with the hit at the band's edge): no scroll, only the mark.
    viewer.receive({ type: 'forward', id: 0, hits: [{ page: 6, rect: [72, 280, 500, 292] }] });
    expect(surface.scrolls.length).toBe(1);
    // Not following: unasked replies are ignored, answers to requests are not.
    viewer.setFollow(false);
    viewer.receive({ type: 'forward', id: 0, hits: [{ page: 1, rect: [72, 300, 500, 312] }] });
    expect(surface.scrolls.length).toBe(1);
    viewer.receive({ type: 'forward', id: 7, hits: [{ page: 1, rect: [72, 300, 500, 312] }] });
    expect(surface.scrolls.length).toBe(2);
  });

  it('following the cursor marks a jump, not a keystroke: typing in one place does not flash the mark', async () => {
    const { surface, pool, viewer } = setup();
    await open(viewer, pool, 10);
    const cursorMarks = () => surface.marks.filter((m) => m.kind === 'cursor' && m.marks.length > 0).length;
    viewer.receive({ type: 'forward', id: 0, hits: [{ page: 6, rect: [72, 300, 500, 312] }] });
    expect(cursorMarks()).toBe(1);
    // key after key in the same place, the line growing and wrapping onto the next: no new mark
    for (let i = 0; i < 20; i++) viewer.receive({ type: 'forward', id: 0, hits: [{ page: 6, rect: [72, 300 + (i % 3) * 12, 100 + i * 20, 312 + (i % 3) * 12] }] });
    expect(cursorMarks()).toBe(1);
    // the cursor goes elsewhere: a jump, marked
    viewer.receive({ type: 'forward', id: 0, hits: [{ page: 6, rect: [72, 500, 500, 512] }] });
    expect(cursorMarks()).toBe(2);
    viewer.receive({ type: 'forward', id: 0, hits: [{ page: 7, rect: [72, 500, 500, 512] }] });
    expect(cursorMarks()).toBe(3);
    // an answer to a request (Show in Preview) is always marked
    viewer.receive({ type: 'forward', id: 9, hits: [{ page: 7, rect: [72, 500, 500, 512] }] });
    expect(cursorMarks()).toBe(4);
  });

  it('a hit more than two screens away is jumped to, a near one scrolled to smoothly', async () => {
    const { surface, pool, viewer } = setup();
    await open(viewer, pool, 10);
    viewer.receive({ type: 'forward', id: 3, hits: [{ page: 8, rect: [72, 300, 500, 312] }] });
    expect(surface.scrolls.at(-1)).toMatchObject({ smooth: false });
    viewer.receive({ type: 'forward', id: 4, hits: [{ page: 7, rect: [72, 600, 500, 612] }] });
    expect(surface.scrolls.at(-1)).toMatchObject({ smooth: true });
  });

  it('the horizontal lock: a link, Back and a jump move only down; a zoom still keeps the point under the pointer', async () => {
    const { surface, pool, viewer } = setup();
    await open(viewer, pool, 8);
    viewer.setZoom(3);
    expect(surface.content.width).toBeGreaterThan(surface.vp.width + 500);
    // unlocked: a place to the right of the view is brought into view across
    surface.vp.left = 100;
    viewer.goTo(2, 500, 100, false);
    expect(surface.vp.left).toBeGreaterThan(100);
    surface.vp.left = 100;
    viewer.setHorizontalLock(true);
    expect(surface.hlock).toBe(true);
    expect(viewer.horizontalLock).toBe(true);
    const top = surface.vp.top;
    viewer.followLink(5, 500, 100);
    expect(surface.vp.top).toBeGreaterThan(top);
    expect(surface.vp.left).toBe(100);
    expect(viewer.back()).toBe(true);
    expect(surface.vp.top).toBe(top);
    expect(surface.vp.left).toBe(100);
    expect(viewer.forward()).toBe(true);
    expect(surface.vp.left).toBe(100);
    // a zoom keeps the point under the pointer still, across too
    viewer.setZoom(4, { x: 600, y: 300 });
    expect(surface.vp.left).not.toBe(100);
    viewer.setHorizontalLock(false);
    expect(surface.hlock).toBe(false);
  });

  it('a place from an earlier session comes back across as well as down, locked or not, once its page is laid out', async () => {
    // where the view was left: zoomed past the pane's width, scrolled across, locked, a few pages down
    const first = setup();
    await open(first.viewer, first.pool, 8);
    first.viewer.setZoom(2.3456);
    first.viewer.goTo(4, 0, 200, false);
    first.surface.vp.left = 333;
    first.viewer.setHorizontalLock(true);
    const left = { top: first.surface.vp.top, left: first.surface.vp.left };
    const kept = first.viewer.place!;
    expect(kept.index).toBe(4);
    for (const lock of [true, false]) {
      // opened again in a pane of the same size: the zoom and the lock first, the place before any page
      const { surface, pool, viewer } = setup();
      viewer.setZoom(2.3456);
      viewer.setHorizontalLock(lock);
      viewer.restorePlace(kept);
      expect(surface.vp).toMatchObject({ top: 0, left: 0 });
      expect(viewer.place).toEqual(kept);
      await open(viewer, pool, 8);
      expect(surface.vp.top).toBeCloseTo(left.top, 6);
      expect(surface.vp.left).toBeCloseTo(left.left, 6);
      expect(viewer.horizontalLock).toBe(lock);
    }
    // a narrower pane, the page still wider: the same point of the page at its left edge
    const narrow = setup();
    narrow.surface.vp.width = 600;
    narrow.viewer.setZoom(2.3456);
    narrow.viewer.setHorizontalLock(true);
    narrow.viewer.restorePlace(kept);
    await open(narrow.viewer, narrow.pool, 8);
    expect(narrow.surface.vp.left).toBeCloseTo(left.left, 6);
    expect(narrow.viewer.place!.x).toBeCloseTo(kept.x, 6);
  });

  it('a modifier-click asks for inverse search in page coordinates', async () => {
    const { pool, viewer, sent } = setup();
    await open(viewer, pool, 3);
    const id = viewer.inverseAt(1, 100, 200);
    expect(sent.at(-1)).toEqual({ type: 'inverse', page: 1, x: 100, y: 200, id });
  });

  it('keeps the anchor through a page-count change before the viewport, by source line', async () => {
    const { surface, pool, viewer } = setup();
    viewer.receive(invalidated(1, 0, 20));
    for (let i = 0; i < 20; i++) {
      viewer.receive(fakePage(i, 1));
      viewer.receive(fakeSync(i, 1, Array.from({ length: 40 }, (_, k) => [1 + i * 40 + k, 72 + k * 17, 15] as [number, number, number])));
    }
    await flush();
    pool.answer(viewer);
    surface.vp.top = viewer.layout.box(10).y + 200;
    viewer.scrolled();
    await flush();
    const line = viewer.anchor!.source!.line;
    // A page inserted at 3: page i ≥ 4 shows what i − 1 showed; lines unchanged (no mapLine).
    viewer.receive(invalidated(2, 3, 21));
    for (let i = 3; i < 21; i++) {
      const src = i === 3 ? 1000 : i - 1;
      viewer.receive(fakePage(i, 2, { content: `p ${src}` }));
      viewer.receive(fakeSync(i, 2, Array.from({ length: 40 }, (_, k) => [i === 3 ? 5000 + k : 1 + src * 40 + k, 72 + k * 17, 15] as [number, number, number])));
    }
    await flush();
    const page = viewer.layout.pageAt(surface.vp.top);
    expect(page).toBe(11);
    expect(viewer.anchor!.source!.line).toBe(line);
    // (within a pixel: the records are 32-bit floats)
    expect(Math.abs(surface.vp.top - (viewer.layout.box(11).y + 200))).toBeLessThan(0.5);
  });
});

describe('anchoring and the follow', () => {
  // Page 5: source line 790 has two boxes far apart (a line of text above a figure), nothing between.
  const syncOf = (i: number, epoch: number, shift = 0) =>
    fakeSync(i, epoch, i === 5 ? [[789, 72, 15], [790, 100, 20], [790, 696, 20], [791, 740, 15]] : Array.from({ length: 40 }, (_, k) => [1 + (i + shift) * 40 + k, 72 + k * 17, 15] as [number, number, number]));
  async function deliver(viewer: ViewerController, pool: FakePool, epoch: number, from: number, n: number, height = (_i: number) => 842): Promise<void> {
    viewer.receive(invalidated(epoch, from, n));
    viewer.receive(status('typesetting', epoch, from));
    for (let i = from; i < n; i++) {
      viewer.receive(fakePage(i, epoch, { height: height(i) }));
      viewer.receive(syncOf(i, epoch));
    }
    viewer.receive(status('settled', epoch, n, n));
    await flush();
    pool.answer(viewer);
    await flush();
  }

  it('with nothing changed in the pages, a re-delivery moves the view by 0 px (the anchor keeps the box it was taken from)', async () => {
    const { surface, pool, viewer } = setup();
    viewer.receive(status('booting', 0, 0));
    await deliver(viewer, pool, 1, 0, 12);
    // The viewport's top edge at 526 pt on page 5, between line 790's two boxes: anchored to the lower one.
    surface.vp.top = viewer.layout.box(5).y + 526 * viewer.layout.zoom;
    viewer.scrolled();
    expect(viewer.anchor!.source).toMatchObject({ line: 790, top: 696 });
    const top = surface.vp.top;
    const scrolls = surface.scrolls.length;
    // Again from page 0, from the anchor's page, from a later page; final and provisional.
    for (const [e, from] of [[2, 0], [3, 5], [4, 8], [5, 0]] as const) await deliver(viewer, pool, e, from, 12);
    expect(surface.scrolls.length).toBe(scrolls);
    expect(surface.vp.top).toBe(top);
  });

  it('a follow on its way is not cut short by a restore: its end moves with the pages, and the user can take over', async () => {
    const { surface, pool, viewer } = setup();
    surface.smoothInstant = false;
    viewer.receive(status('booting', 0, 0));
    await deliver(viewer, pool, 1, 0, 12);
    // (the layout was made for the page size guessed before the pages came: make it again)
    viewer.resized();
    await new Promise((r) => setTimeout(r, 40));
    surface.vp.top = viewer.layout.box(3).y;
    viewer.scrolled();
    // The session's follow after a key: the cursor's line below the middle band, less than a screen away.
    viewer.receive({ type: 'forward', id: 0, hits: [{ page: 3, rect: [72, 700, 500, 712] }] });
    const go = surface.scrolls.at(-1)!;
    expect(go.smooth).toBe(true);
    const start = surface.vp.top;
    // The anchor is where the scroll ends.
    expect(viewer.anchor!.page).toBe(viewer.layout.pageAt(go.top));
    // On its way.
    surface.vp.top = (start + go.top) / 2;
    viewer.scrolled();
    const scrolls = surface.scrolls.length;
    // The same pages again (the session's final pass, say): nothing moves, the scroll goes on.
    await deliver(viewer, pool, 2, 0, 12);
    expect(surface.scrolls.length).toBe(scrolls);
    // Page 1 grows by 100 pt: everything after it moves down; the scroll's end moves with it, still smoothly.
    await deliver(viewer, pool, 3, 1, 12, (i) => (i === 1 ? 942 : 842));
    const moved = surface.scrolls.at(-1)!;
    expect(moved.smooth).toBe(true);
    expect(moved.top - go.top).toBeCloseTo(100 * viewer.layout.zoom, 0);
    expect(surface.scrolls.filter((s) => !s.smooth).length).toBe(0);
    // It arrives: the next restore of the same pages moves nothing.
    surface.vp.top = moved.top;
    viewer.scrolled();
    await deliver(viewer, pool, 4, 0, 12, (i) => (i === 1 ? 942 : 842));
    expect(surface.scrolls.at(-1)).toBe(moved);
    // Another follow, and the user scrolls up meanwhile: from then on the steps are the user's.
    viewer.receive({ type: 'forward', id: 0, hits: [{ page: 4, rect: [72, 600, 500, 612] }] });
    expect(surface.scrolls.at(-1)!.smooth).toBe(true);
    viewer.userScrolling();
    surface.vp.top = moved.top - 300;
    viewer.scrolled();
    expect(viewer.anchor!.page).toBe(viewer.layout.pageAt(moved.top - 300));
    const n = surface.scrolls.length;
    await deliver(viewer, pool, 5, 0, 12, (i) => (i === 1 ? 942 : 842));
    expect(surface.scrolls.length).toBe(n);
    expect(surface.vp.top).toBe(moved.top - 300);
  });
});

describe('shared objects while the user types', () => {
  /** What each fake worker holds, from what the controller posted: its store and its pages' epochs. */
  function workers(pool: FakePool): Array<{ store: ResourceStore; pages: Map<number, Page> }> {
    const w = Array.from({ length: pool.size }, () => ({ store: new ResourceStore(), pages: new Map<number, Page>() }));
    for (const { worker, m } of pool.posts) {
      if (m.type === 'resources') w[worker]!.store.add(m.epoch, m.objects);
      else if (m.type === 'prune') w[worker]!.store.prune(m.epochs);
      else if (m.type === 'page') w[worker]!.pages.set(m.index, m.page);
      else if (m.type === 'drop') w[worker]!.pages.delete(m.index);
    }
    return w;
  }
  const versionsIn = (store: ResourceStore): number => [...store.versions()].length;
  const font = (epoch: number) => [5, 7].map((num) => ({ num, bytes: new TextEncoder().encode(`${num} 0 obj\n<< /Font (${num}, written at the end of run ${epoch}) >>\nendobj\n`) }));

  it('are pruned at each new epoch, never one that a held page or a worker still needs (no settle; scrolling back mid-typing)', async () => {
    const { surface, pool, viewer } = setup();
    const N = 12;
    viewer.receive(status('booting', 0, 0));
    viewer.receive(invalidated(1, 0, N));
    for (let i = 0; i < N; i++) viewer.receive(fakePage(i, 1, { needs: [5, 7] }));
    viewer.receive({ type: 'resources', epoch: 1, objects: font(1) });
    viewer.receive(status('settled', 1, N, N));
    await flush();
    pool.answer(viewer);
    // The user reads page 8 and types there for 300 keys without a pause: every key a new epoch
    // from page 8, its pages again (page 8 changed), and the fonts again when the run reaches the end.
    surface.vp.top = viewer.layout.box(8).y;
    viewer.scrolled();
    await flush();
    pool.answer(viewer);
    let maxModel = 0;
    let maxWorker = 0;
    for (let k = 0; k < 300; k++) {
      const e = 2 + k;
      viewer.receive(invalidated(e, 8));
      viewer.receive(status('typesetting', e, 8));
      for (let i = 8; i < N; i++) viewer.receive(fakePage(i, e, { needs: [5, 7], content: i === 8 ? `page 8 after key ${k}` : undefined }));
      viewer.receive({ type: 'resources', epoch: e, objects: font(e) });
      if (k === 150) {
        // Back to the start of the document in the middle of it: pages 0-2 (epoch 1) are drawn.
        surface.vp.top = 0;
        viewer.scrolled();
      }
      if (k === 160) {
        surface.vp.top = viewer.layout.box(8).y;
        viewer.scrolled();
      }
      await flush();
      pool.answer(viewer);
      maxModel = Math.max(maxModel, versionsIn(viewer.model.store));
      for (const w of workers(pool)) maxWorker = Math.max(maxWorker, versionsIn(w.store));
    }
    // Bounded: two objects in at most the epochs held (1, the last ones), not 300 of each.
    expect(maxModel).toBeLessThanOrEqual(8);
    expect(maxWorker).toBeLessThanOrEqual(8);
    // Every page a worker holds can still be drawn with the objects it was typeset with.
    const w = workers(pool);
    let checked = 0;
    for (const { store, pages } of w) {
      for (const page of pages.values()) {
        const out = page.output as Extract<Page['output'], { kind: 'pdf-objects' }>;
        for (const n of out.needs) {
          const obj = store.resolve(n, page.epoch);
          expect(obj, `page ${page.index} of epoch ${page.epoch} lacks ${n}`).toBeDefined();
          expect(new TextDecoder().decode(obj!.bytes)).toContain(`end of run ${page.epoch === 1 ? 1 : page.epoch})`);
          checked++;
        }
      }
    }
    // pages 0-2 were drawn at key 150 with the fonts of epoch 1
    expect(w[0]!.pages.get(0)?.epoch).toBe(1);
    expect(checked).toBeGreaterThan(10);
    // And the model's held pages too.
    for (const held of viewer.model.pages()) {
      const out = held.page.output as Extract<Page['output'], { kind: 'pdf-objects' }>;
      for (const n of out.needs) expect(viewer.model.store.resolve(n, held.epoch), `held page ${held.index}`).toBeDefined();
    }
  });
});

describe('links', () => {
  it('a page on screen gets the links of its new version (a second pass adds hyperref’s internal links)', async () => {
    const { surface, pool, viewer } = setup();
    await open(viewer, pool, 2);
    expect(surface.links.get(0)).toEqual([]);
    // epoch 2: page 1 again, now with a link annotation to a named destination
    const enc = new TextEncoder();
    const p = fakePage(0, 2);
    const out = p.output as Extract<typeof p.output, { kind: 'pdf-objects' }>;
    const pageObj = new TextDecoder().decode(out.own[0]!.bytes).replace('/Contents', '/Annots [ 300 0 R ] /Contents');
    out.own[0] = { num: out.own[0]!.num, bytes: enc.encode(pageObj) };
    out.own.push({ num: 300, bytes: enc.encode('300 0 obj\n<< /Type /Annot /Subtype /Link /Rect [72 700 200 712] /A << /S /GoTo /D (section.2) >> >>\nendobj\n') });
    viewer.receive(invalidated(2, 0, 2));
    viewer.receive(p);
    await flush();
    expect(surface.links.get(0)).toEqual([expect.objectContaining({ target: { kind: 'named', name: 'section.2' } })]);
  });
});

// Keep the type import used.
export type { Tile };

describe('the bitmap cache: no page on screen is blank, at any cap', () => {
  /** Landscape pages: at fit width a page (631 px) is shorter than the screen (700 px), as in a wide preview. */
  async function openLandscape(viewer: ViewerController, pool: FakePool, pages: number): Promise<void> {
    viewer.receive(status('booting', 0, 0));
    viewer.receive(invalidated(1, 0, pages));
    for (let i = 0; i < pages; i++) viewer.receive(fakePage(i, 1, { width: 842, height: 595 }));
    viewer.receive(status('settled', 1, pages, pages));
    await flush();
    for (let k = 0; k < 20 && pool.queue.length > 0; k++) {
      pool.answer(viewer);
      await flush();
    }
  }

  /**
   * Scrolls to `to` in steps of `step` px, the drawing always keeping up (every request answered
   * after each step), and returns what was wrong on screen right after a step, before anything
   * was drawn for it: a page there without its pixels was drawn while it was ahead, or shown a
   * moment before, and evicted before it came on screen. Also checks the cache's size each step.
   */
  async function scroll(viewer: ViewerController, surface: FakeSurface, pool: FakePool, to: number, step: number): Promise<string[]> {
    const out: string[] = [];
    const dir = Math.sign(to - surface.vp.top);
    for (let k = 0; k < 10_000; k++) {
      const max = Math.max(0, surface.content.height - surface.vp.height);
      const next = Math.max(0, Math.min(max, surface.vp.top + dir * step));
      if (next === surface.vp.top) break;
      surface.vp.top = next;
      viewer.scrolled();
      await flush();
      const vis = viewer.visibleRange()!;
      for (let i = vis.first; i <= vis.last; i++) {
        const e = checkVisible(viewer, surface, i);
        if (e) out.push(`at ${Math.round(next)}: ${e}`);
      }
      pool.answer(viewer);
      await flush();
      const bound = Math.max(viewer.cache.cap, nearBytes(viewer, surface));
      if (viewer.cache.bytes > bound) out.push(`at ${Math.round(next)}: cache ${viewer.cache.bytes} over ${bound}`);
      if (dir > 0 ? next >= to : next <= to) break;
    }
    return out;
  }

  it('a cached page about to come on screen is not evicted when the next one arrives (the cache holds a few pages)', async () => {
    const { surface, pool, viewer } = setup({ cacheBytes: 1 });
    await openLandscape(viewer, pool, 40);
    const page = viewer.layers(0)[0]!.bytes;
    viewer.cache.cap = page * 6;
    const end = surface.content.height - surface.vp.height;
    // Steps under 69 px (the screen, 700, less a page and its gap, 631): there is always a moment
    // when the next page is ahead and the one before it is not yet on screen. Going back up, the
    // pages ahead are the cache's oldest (the release gate's page 51 of 60, 2026-12-18).
    expect(await scroll(viewer, surface, pool, end, 40)).toEqual([]);
    expect(await scroll(viewer, surface, pool, 0, 40)).toEqual([]);
    expect(await scroll(viewer, surface, pool, end, 40)).toEqual([]);
    expect(viewer.cache.evicted).toBeGreaterThan(0);
    expect(viewer.cache.bytes).toBeLessThanOrEqual(page * 6);
  });

  it('a cap too small for the pages on screen gives way to them, and to the screen either side', async () => {
    const { surface, pool, viewer } = setup({ cacheBytes: 1 });
    await openLandscape(viewer, pool, 40);
    const end = surface.content.height - surface.vp.height;
    expect(await scroll(viewer, surface, pool, end, 140)).toEqual([]);
    expect(await scroll(viewer, surface, pool, 0, 140)).toEqual([]);
    // A turn half way: what was just passed is on screen again at once.
    expect(await scroll(viewer, surface, pool, end / 2, 140)).toEqual([]);
    expect(await scroll(viewer, surface, pool, 0, 140)).toEqual([]);
    expect(viewer.cache.evicted).toBeGreaterThan(0);
  });

  it('a jump back to a cached place keeps its pages, though a bitmap for the place left arrives before the next update', async () => {
    const { surface, pool, viewer } = setup({ cacheBytes: 2 ** 40 });
    await openLandscape(viewer, pool, 40);
    // Pages 0–2 drawn and cached; down to page 20, its neighbour's drawing left unanswered.
    surface.vp.top = viewer.layout.box(20).y;
    viewer.scrolled();
    await flush();
    pool.answer(viewer, (r) => r.index !== 21);
    await flush();
    expect([0, 1, 2].every((i) => viewer.layers(i).length > 0)).toBe(true);
    // The cache full: the next bitmap evicts something.
    viewer.cache.cap = viewer.cache.bytes;
    // Back at the top, and page 21's bitmap arrives before the scroll event; then the scroll
    // event's update places the pages again (in the same frame), before anything is drawn.
    surface.vp.top = 0;
    pool.answer(viewer);
    viewer.scrolled();
    await flush();
    const vis = viewer.visibleRange()!;
    for (let i = vis.first; i <= vis.last; i++) expect(checkVisible(viewer, surface, i)).toBeNull();
    expect(viewer.cache.evicted).toBeGreaterThan(0);
  });
});

describe('pdf-file pages: a PDF sent to each worker once (the documentation window’s manuals)', () => {
  const filePage = (index: number, epoch: number, bytes: Uint8Array): Page => ({ ...fakePage(index, epoch), output: { kind: 'pdf-file', bytes, pageInFile: index } });
  const shape = (pool: FakePool): string[] =>
    pool.posts.filter((p) => ['file', 'forget-file', 'page'].includes(p.m.type)).map((p) => (p.m.type === 'page' ? `${p.worker}:page${p.m.index}${p.m.file !== undefined ? `@${p.m.file}` : ''}` : `${p.worker}:${p.m.type}${(p.m as { id: number }).id}`));

  it('pages of one bytes object name one file per worker, posted without the bytes; a new PDF is sent once and the old one forgotten after its last page', async () => {
    const { pool, viewer } = setup();
    const manual = new Uint8Array([1, 2, 3]);
    viewer.receive(status('booting', 0, 0));
    viewer.receive(invalidated(1, 0, 4));
    for (let i = 0; i < 4; i++) viewer.receive(filePage(i, 1, manual));
    await flush();
    expect(shape(pool)).toEqual(['0:file1', '0:page0@1', '1:file1', '1:page1@1', '0:page2@1', '1:page3@1']);
    const file = pool.posts.find((p) => p.m.type === 'file')!.m as Extract<ToWorker, { type: 'file' }>;
    expect(file.bytes).toBe(manual);
    for (const p of pool.pagesPosted()) expect(p.page.output).toEqual({ kind: 'pdf-file', bytes: new Uint8Array(0), pageInFile: p.index });

    pool.posts = [];
    const other = new Uint8Array([4, 5]);
    viewer.receive(invalidated(2, 0, 3));
    for (let i = 0; i < 3; i++) viewer.receive(filePage(i, 2, other));
    await flush();
    // page 3 went (the document has three pages now): worker 1 forgets the old PDF once page 1 is
    // replaced and page 3 dropped, worker 0 after page 2
    expect(shape(pool)).toEqual(['0:file2', '0:page0@2', '1:file2', '1:page1@2', '1:forget-file1', '0:page2@2', '0:forget-file1']);
  });

  it('pages each with their own bytes (the session’s pages) keep a PDF each, forgotten as the page is replaced; a restarted worker is sent its PDF again', async () => {
    const { pool, viewer } = setup();
    viewer.receive(status('booting', 0, 0));
    viewer.receive(invalidated(1, 0, 2));
    viewer.receive(filePage(0, 1, new Uint8Array([1])));
    viewer.receive(filePage(1, 1, new Uint8Array([2])));
    await flush();
    viewer.receive(filePage(0, 2, new Uint8Array([3])));
    await flush();
    expect(shape(pool)).toEqual(['0:file1', '0:page0@1', '1:file2', '1:page1@2', '0:file3', '0:page0@3', '0:forget-file1']);
    pool.posts = [];
    viewer.workerRestarted(1);
    expect(shape(pool)).toEqual(['1:file2', '1:page1@2']);
  });
});
