/**
 * The pane's answer to "is a page on screen yet?" (viewer/progress.ts `pagesShown`), which the
 * application's panel waits on (app/src/renderer/preview-progress.ts): empty while no page is
 * held, drawing while a page in view is held and not drawn, shown once one is drawn, and empty
 * again only when the pages go (a document switch clears the pane).
 */
import { describe, expect, it } from 'vitest';
import { ViewerController, type Layer, type PageView, type Surface, type Viewport } from '../src/viewer/controller.ts';
import type { RasterPool } from '../src/viewer/pool.ts';
import { pagesShown, type PagesShown } from '../src/viewer/progress.ts';
import type { RenderRequest, ToWorker } from '../src/worker/messages.ts';
import { fakePage, invalidated, status } from './viewer-helpers.ts';

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

class Surf implements Surface {
  vp: Viewport = { top: 0, left: 0, width: 900, height: 700 };
  viewport(): Viewport {
    return { ...this.vp };
  }
  dpr(): number {
    return 2;
  }
  setContent(): void {}
  scrollTo(top: number, left: number | null): void {
    this.vp.top = top;
    if (left !== null) this.vp.left = left;
  }
  place(_v: PageView): void {}
  remove(): void {}
  setLayers(_i: number, _l: readonly Layer[]): void {}
  release(layer: Layer): void {
    layer.bitmap = null;
  }
  setText(): void {}
  setLinks(): void {}
  highlight(): void {}
  afterFrame(cb: () => void): void {
    queueMicrotask(cb);
  }
}

class Pool implements RasterPool {
  readonly size = 2;
  queue: RenderRequest[] = [];
  versions = new Map<number, number>();
  home(index: number): number {
    return index % this.size;
  }
  post(_w: number, m: ToWorker): void {
    if (m.type === 'page') {
      this.versions.set(m.index, m.version);
      if (m.render) this.queue.push(m.render);
    } else if (m.type === 'render') this.queue.push(...m.requests);
    else if (m.type === 'cancel') this.queue = this.queue.filter((r) => !m.jobs.includes(r.job));
  }
  broadcast(m: ToWorker): void {
    for (let i = 0; i < this.size; i++) this.post(i, m);
  }
  dispose(): void {}
  /** Answers every request asked for (bitmaps of the requested size); `error`: a worker's error for that page instead. */
  answer(viewer: ViewerController, error?: number): void {
    for (let k = 0; k < 20 && this.queue.length > 0; k++) {
      const r = this.queue.shift()!;
      if (this.versions.get(r.index) !== r.version) continue;
      if (r.index === error) {
        viewer.workerMessage({ type: 'error', job: r.job, index: r.index, version: r.version, message: 'cannot draw' }, this.home(r.index));
        continue;
      }
      const bitmap = { width: r.rect.width, height: r.rect.height, close: () => undefined } as unknown as ImageBitmap;
      const t = performance.now();
      viewer.workerMessage({ type: 'bitmap', job: r.job, index: r.index, version: r.version, scale: r.scale, rect: r.rect, bitmap, bounds: r.rect, timings: { startedAt: t, loadedAt: t, drawnAt: t, postedAt: t, purged: false } }, this.home(r.index));
    }
  }
}

function setup() {
  const surface = new Surf();
  const pool = new Pool();
  const viewer = new ViewerController({ pool, surface, send: () => undefined, settleMs: 20 });
  let was: PagesShown | null = null;
  const ask = (): PagesShown => (was = pagesShown(viewer, was));
  return { surface, pool, viewer, ask };
}

describe('the pane: is a page on screen yet', () => {
  it('empty, then drawing while the first page is held and not drawn, then shown', async () => {
    const { pool, viewer, ask } = setup();
    expect(ask()).toBe('empty');
    viewer.receive(status('booting', 0, 0));
    // a page count before any page: placeholders, still nothing held
    viewer.receive(invalidated(1, 0, 3));
    expect(ask()).toBe('empty');
    viewer.receive(fakePage(0, 1));
    await flush();
    expect(ask()).toBe('drawing');
    pool.answer(viewer);
    await flush();
    expect(ask()).toBe('shown');
  });

  it('a page that cannot be drawn counts as shown (its badge is): nothing waits on it for ever', async () => {
    const { pool, viewer, ask } = setup();
    viewer.receive(invalidated(1, 0, 1));
    viewer.receive(fakePage(0, 1));
    await flush();
    expect(ask()).toBe('drawing');
    pool.answer(viewer, 0);
    await flush();
    expect(ask()).toBe('shown');
  });

  it('once shown, scrolling to pages not drawn yet is not a wait; the pages going is', async () => {
    const { surface, pool, viewer, ask } = setup();
    viewer.receive(invalidated(1, 0, 20));
    for (let i = 0; i < 20; i++) viewer.receive(fakePage(i, 1));
    await flush();
    pool.answer(viewer);
    await flush();
    expect(ask()).toBe('shown');
    // far down, nothing drawn there yet
    surface.vp.top = 12_000;
    viewer.scrolled();
    expect(ask()).toBe('shown');
    // another document is shown: the panes are cleared at a new epoch (document-sessions.ts)
    viewer.receive(invalidated(2, 0, 0));
    expect(ask()).toBe('empty');
  });

  it('pages held but none in view (placeholders on screen) is not a wait', async () => {
    const { surface, viewer, ask } = setup();
    viewer.receive(invalidated(1, 0, 20));
    viewer.receive(fakePage(15, 1));
    surface.vp.top = 0;
    viewer.scrolled();
    await flush();
    expect(ask()).toBe('shown');
  });
});
