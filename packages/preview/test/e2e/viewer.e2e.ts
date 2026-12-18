/**
 * The M7 gate in the real Electron renderer, with the fixture session (docs/13 M7, gate 2 and 4):
 *
 *   open the project → pages appear;
 *   scroll the 60-page document → no blank page once loaded;
 *   go back over cached pages, the drawing always keeping up → no page about to come on screen
 *          is evicted (whatever the timing: the release gate's blank frames, 2026-12-18);
 *   edit → the edited page's visible part is replaced with no blank or mixed frame (the canvas
 *          composite is sampled every frame: before, during and after);
 *   pixel identity → what the canvases hold equals the Node `MupdfRasteriser`'s drawing of the
 *          same bundle at the same scale and region (SHA-256 of the RGBA pixels);
 *   a display with another scale factor (emulated) → drawn again at its scale, never blank.
 *
 * Hidden window, temporary user data, every process stopped (harness.ts).
 *
 *   node --test --test-concurrency=1 packages/preview/test/e2e/viewer.e2e.ts
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';

import type { Page as SessionPage } from '@texforge/protocol';
import { splitPdf } from '../../src/assemble/split.ts';
import { MupdfRasteriser } from '../../src/raster/rasteriser.ts';
import type { Tile } from '../../src/raster/types.ts';
import { fixturePath } from '../fixture/build.ts';
import { edit, launch, waitFor, type Launched } from './harness.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare function viewer(): any;

let L: Launched;
let edits = 0;

before(async () => {
  L = await launch();
});

after(async () => {
  await L?.close();
});

const idle = (what: string): Promise<void> =>
  waitFor(L.page, what, () => {
    const c = viewer().controller;
    const vis = c.visibleRange();
    if (!vis || c.pendingJobs() > 0) return false;
    for (let i = vis.first; i <= vis.last; i++) if (!c.visibleCoverage(i)?.covered) return false;
    return true;
  });

test('the document opens: 60 pages, raster workers ready, visible pages drawn; the worker alone may run wasm', async () => {
  const s = await L.page.evaluate(async () => {
    const d = viewer();
    const c = d.controller;
    const vis = c.visibleRange();
    const pageCsp = (await fetch(location.href)).headers.get('content-security-policy') ?? '';
    const workerCsp = (await fetch(new URL('raster-worker.js', location.href))).headers.get('content-security-policy') ?? '';
    return {
      count: c.layout.count,
      workers: d.workers,
      ready: d.readyWorkers(),
      vis,
      canvases: document.querySelectorAll('[data-testid=viewer] canvas.tfv-layer').length,
      boxes: document.querySelectorAll('[data-testid=viewer-page]').length,
      dpr: devicePixelRatio,
      pageCsp,
      workerCsp,
    };
  });
  assert.equal(s.count, 60);
  assert.ok(s.workers >= 2 && s.workers <= 4, `workers: ${s.workers}`);
  assert.equal(s.ready, s.workers);
  assert.equal(s.vis.first, 0);
  assert.ok(s.canvases >= s.vis.last - s.vis.first + 1);
  assert.ok(s.boxes < 10, `virtualised: ${s.boxes} page boxes`);
  assert.equal(s.dpr, 2);
  assert.doesNotMatch(s.pageCsp, /wasm-unsafe-eval|unsafe-inline|unsafe-eval/);
  assert.match(s.workerCsp, /script-src 'self' 'wasm-unsafe-eval'/);
});

test('scrolling the 60-page document shows no blank page once loaded', async () => {
  await idle('first view');
  const r = await L.page.evaluate(async () => {
    const d = viewer();
    const c = d.controller;
    const s: HTMLElement = d.view.scroller;
    const raf = (): Promise<number> => new Promise((r) => requestAnimationFrame(r));
    const blankNow = (): number[] => {
      const out: number[] = [];
      const vis = c.visibleRange();
      if (!vis) return out;
      for (let i = vis.first; i <= vis.last; i++) {
        const cov = c.visibleCoverage(i);
        const el = d.view.pageElement(i);
        if (!cov?.covered || !el || el.querySelectorAll('canvas.tfv-layer').length === 0) out.push(i);
      }
      return out;
    };
    const pass = async (to: number, step: number): Promise<{ frames: number; blankFrames: number; pages: number[]; ms: number }> => {
      const dir = Math.sign(to - s.scrollTop);
      let frames = 0;
      let blankFrames = 0;
      const pages = new Set<number>();
      const t0 = performance.now();
      for (;;) {
        const before = s.scrollTop;
        s.scrollTop = before + dir * step;
        await raf();
        frames++;
        const blank = blankNow();
        if (blank.length > 0) {
          blankFrames++;
          blank.forEach((p) => pages.add(p));
        }
        if (s.scrollTop === before || (dir > 0 ? s.scrollTop >= to : s.scrollTop <= to) || frames > 20000) break;
      }
      return { frames, blankFrames, pages: [...pages], ms: performance.now() - t0 };
    };
    const end = s.scrollHeight - s.clientHeight;
    s.scrollTop = 0;
    await raf();
    // First pass: loading, at about 3 600 px/s (120 Hz). Pages may be blank while they are drawn.
    const loading = await pass(end, 30);
    // Let the last pages finish.
    for (let k = 0; k < 600 && c.pendingJobs() > 0; k++) await raf();
    // Loaded: fast, both ways (about 18 000 px/s).
    const up = await pass(0, 150);
    const down = await pass(end, 150);
    return { loading, up, down, cached: c.cache.bytes, evicted: c.cache.evicted, scale: c.layout.scale };
  });
  console.log(`  scroll: loading pass ${r.loading.frames} frames, ${r.loading.blankFrames} with a page not yet drawn; loaded passes ${r.up.frames} + ${r.down.frames} frames, ${r.up.blankFrames + r.down.blankFrames} blank; cache ${(r.cached / 2 ** 20).toFixed(0)} MiB, evicted ${(r.evicted / 2 ** 20).toFixed(0)} MiB, scale ${r.scale.toFixed(3)}`);
  assert.equal(r.up.blankFrames, 0, `blank pages scrolling up: ${r.up.pages.join(', ')}`);
  assert.equal(r.down.blankFrames, 0, `blank pages scrolling down: ${r.down.pages.join(', ')}`);
  assert.ok(r.up.frames > 100 && r.down.frames > 100, 'the passes went through the document');
});

test('going back over cached pages at the cache\'s cap: no page on screen or near it is evicted (the drawing always keeps up)', async () => {
  // Steps smaller than the screen less a page: there is a moment when the next page is a screen
  // ahead and the one before it is not yet on screen. Every drawing is in before the next step, so
  // nothing is blank for want of time. What is checked, whatever the timing: no page on screen or
  // within a screen of it is evicted (each eviction is seen as the cache trims, against the
  // viewport of that moment), and none is blank right after a step. Before the fix, going back up,
  // the cache's oldest page, a screen ahead, was evicted when the page beyond it arrived; it was
  // drawn again before the next step here, but at 150 px a frame it came on screen first.
  await L.page.evaluate(() => viewer().controller.goTo(0, 0, 0, false));
  await idle('the first page');
  const r = await L.page.evaluate(async () => {
    const d = viewer();
    const c = d.controller;
    const s: HTMLElement = d.view.scroller;
    const raf = (): Promise<number> => new Promise((r) => requestAnimationFrame(r));
    const settle = async (): Promise<void> => {
      for (let k = 0; k < 600 && c.pendingJobs() > 0; k++) await raf();
      await raf();
    };
    const blankNow = (): number[] => {
      const out: number[] = [];
      const vis = c.visibleRange();
      if (!vis) return out;
      for (let i = vis.first; i <= vis.last; i++) {
        const cov = c.visibleCoverage(i);
        const el = d.view.pageElement(i);
        if (!cov?.covered || !el || el.querySelectorAll('canvas.tfv-layer').length === 0) out.push(i);
      }
      return out;
    };
    const pitch = c.layout.box(1).y - c.layout.box(0).y;
    const step = Math.max(20, Math.min(100, Math.floor((s.clientHeight - pitch) / 2)));
    const page = c.layers(0).reduce((n: number, l: { bytes: number }) => n + l.bytes, 0);
    // Over more pages than the cache holds, so that going back the pages ahead are its oldest.
    const pages = Math.min(c.layout.count - 2, Math.ceil(c.cache.cap / Math.max(1, page)) + 3);
    const span = pages * pitch;
    // Evictions of pages on screen or within a screen of it, as they happen.
    const cache = c.cache;
    const trim = cache.trim.bind(cache);
    const evictedNear: number[] = [];
    cache.trim = () => {
      const where = new Map<number, number>();
      for (const id of cache.keys()) where.set(id, cache.get(id).index);
      const out: number[] = trim();
      const vp = d.view.viewport();
      const near = c.layout.range(Math.max(0, vp.top - vp.height), vp.top + 2 * vp.height);
      for (const id of out) {
        const i = where.get(id)!;
        if (near && i >= near.first && i <= near.last) evictedNear.push(i);
      }
      return out;
    };
    let steps = 0;
    let blankSteps = 0;
    const blank = new Set<number>();
    const pass = async (to: number): Promise<void> => {
      const dir = Math.sign(to - s.scrollTop);
      for (;;) {
        const before = s.scrollTop;
        s.scrollTop = before + dir * step;
        await raf();
        steps++;
        const b = blankNow();
        if (b.length > 0) {
          blankSteps++;
          b.forEach((p) => blank.add(p));
        }
        await settle();
        if (s.scrollTop === before || (dir > 0 ? s.scrollTop >= to : s.scrollTop <= to)) break;
      }
    };
    try {
      await pass(span); // down: the cache fills, oldest first
      await pass(0); // back up: the pages ahead are the oldest
      await pass(span); // and down again
    } finally {
      delete (cache as { trim?: unknown }).trim;
    }
    return { steps, blankSteps, blank: [...blank], evictedNear, step, pages, cap: c.cache.cap, evicted: c.cache.evicted };
  });
  console.log(`  back over cached pages: ${r.steps} steps of ${r.step} px over ${r.pages} pages; ${r.evictedNear.length} evictions near the screen, ${r.blankSteps} steps with a page on screen blank; cap ${(r.cap / 2 ** 20).toFixed(0)} MiB, evicted ${(r.evicted / 2 ** 20).toFixed(0)} MiB in all`);
  assert.deepEqual(r.evictedNear, [], 'pages evicted while on screen or within a screen of it');
  assert.equal(r.blankSteps, 0, `pages on screen blank right after a step: ${r.blank.join(', ')}`);
});

test('an edit replaces the visible part of its page with no blank or mixed frame (canvas sampled every frame)', async () => {
  // Page 3 (index) is the one the fixture's edits change; show it, at fit-width.
  await L.page.evaluate(() => viewer().controller.goTo(3, 0, 120, false));
  await idle('page 3 shown');
  await L.page.evaluate(() => {
    const d = viewer();
    const w = window as unknown as Record<string, unknown>;
    const frames: Array<{ t: number; hash: number; blank: number; partial: boolean }> = [];
    w.__frames = frames;
    w.__sampling = true;
    const dpr = devicePixelRatio;
    const sample = (): void => {
      if (!w.__sampling) return;
      const el: HTMLElement = d.view.pageElement(3);
      const sc = (d.view.scroller as HTMLElement).getBoundingClientRect();
      const pr = el.getBoundingClientRect();
      const left = Math.max(sc.left, pr.left);
      const top = Math.max(sc.top, pr.top);
      const right = Math.min(sc.right, pr.right);
      const bottom = Math.min(sc.bottom, pr.bottom);
      const W = Math.round((right - left) * dpr);
      const H = Math.round((bottom - top) * dpr);
      const off = new OffscreenCanvas(W, H);
      const ctx = off.getContext('2d', { willReadFrequently: true })!;
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = 'rgb(255,0,255)'; // where no bitmap is: a blank frame
      ctx.fillRect(0, 0, W, H);
      for (const cv of el.querySelectorAll('canvas.tfv-layer') as NodeListOf<HTMLCanvasElement>) {
        const r = cv.getBoundingClientRect();
        ctx.drawImage(cv, 0, 0, cv.width, cv.height, Math.round((r.left - left) * dpr), Math.round((r.top - top) * dpr), Math.round(r.width * dpr), Math.round(r.height * dpr));
      }
      const px = new Uint32Array(ctx.getImageData(0, 0, W, H).data.buffer);
      let h = 0x811c9dc5;
      let blank = 0;
      const MAGENTA = 0xffff00ff; // ABGR, little-endian RGBA(255, 0, 255, 255)
      for (let i = 0; i < px.length; i++) {
        const v = px[i]!;
        if (v === MAGENTA) blank++;
        h = Math.imul(h ^ v, 0x01000193);
      }
      const cov = d.controller.visibleCoverage(3);
      frames.push({ t: performance.now(), hash: h >>> 0, blank, partial: !cov?.uniform });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const N = 8;
  for (let k = 0; k < N; k++) {
    const before = await L.page.evaluate(() => viewer().metrics.length);
    await edit(L.page);
    edits++;
    const end = Date.now() + 10_000;
    while ((await L.page.evaluate((n) => viewer().metrics.length > n && viewer().metrics.at(-1).frameAt !== undefined, before)) === false) {
      if (Date.now() > end) throw new Error(`edit ${k + 1}: the page was not replaced`);
      await new Promise((r) => setTimeout(r, 20));
    }
    await idle(`edit ${k + 1} complete`);
    await new Promise((r) => setTimeout(r, 120));
  }
  const frames = await L.page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__sampling = false;
    return w.__frames as Array<{ t: number; hash: number; blank: number; partial: boolean }>;
  });
  const hashes = [...new Set(frames.map((f) => f.hash))];
  let transitions = 0;
  for (let i = 1; i < frames.length; i++) if (frames[i]!.hash !== frames[i - 1]!.hash) transitions++;
  const blankFrames = frames.filter((f) => f.blank > 0).length;
  console.log(`  edit: ${frames.length} frames sampled over ${N} edits; ${hashes.length} distinct images, ${transitions} changes, ${blankFrames} with a blank area`);
  assert.equal(blankFrames, 0, 'no frame with a blank area');
  assert.equal(frames.filter((f) => f.partial).length, 0, 'no frame with two versions on screen');
  // Before, during and after: only the two versions of the page, alternating, each change one frame.
  assert.equal(hashes.length, 2, `distinct images on screen: ${hashes.length}`);
  assert.equal(transitions, N);
});

test('pixel identity: the canvases hold exactly what the Node rasteriser draws for the same bundle, scale and region', async () => {
  // What every visible page's layers hold, read synchronously (a layer may be released while
  // hashing), then hashed.
  const read = (): Promise<Array<{ index: number; version: number; scale: number; rect: Tile; sha: string }>> =>
    L.page.evaluate(async () => {
      const c = viewer().controller;
      const taken: Array<{ index: number; version: number; scale: number; rect: Tile; data: Uint8ClampedArray }> = [];
      const vis = c.visibleRange();
      for (let i = vis.first; i <= vis.last; i++) {
        for (const l of c.layers(i)) {
          const cv = l.handle as HTMLCanvasElement | null;
          if (!cv || cv.width === 0) continue;
          const off = new OffscreenCanvas(cv.width, cv.height);
          const ctx = off.getContext('2d')!;
          ctx.drawImage(cv, 0, 0);
          taken.push({ index: i, version: l.version, scale: l.scale, rect: l.rect, data: ctx.getImageData(0, 0, cv.width, cv.height).data });
        }
      }
      const out = [];
      for (const t of taken) {
        const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', t.data as Uint8ClampedArray<ArrayBuffer>))].map((b) => b.toString(16).padStart(2, '0')).join('');
        out.push({ index: t.index, version: t.version, scale: t.scale, rect: t.rect, sha });
      }
      return out;
    });
  const atFit = await read();
  const editsAtFit = edits;
  // A zoomed view, drawn in tiles.
  await L.page.evaluate(() => viewer().controller.setZoom(3));
  await idle('zoomed to 300 %');
  const zoomed = await read();
  // An edit at that zoom: the keystroke path's drawing of the visible region, read as soon as it is on screen.
  await L.page.evaluate(() => {
    (window as unknown as { __n: number }).__n = viewer().metrics.length;
  });
  await edit(L.page);
  edits++;
  await waitFor(L.page, 'the edit on screen', () => {
    const m = viewer().metrics;
    return m.length > (window as unknown as { __n: number }).__n && m.at(-1).swappedAt !== undefined;
  }, 10_000);
  const region = await read();
  await idle('the edit complete');

  const variants = new Map<string, ReturnType<typeof splitPdf>>();
  const split = (job: string): ReturnType<typeof splitPdf> => {
    if (!variants.has(job)) variants.set(job, splitPdf(new Uint8Array(readFileSync(fixturePath(job, 'pdf')))));
    return variants.get(job)!;
  };
  // The fixture alternates base and -v; after an odd number of edits page 3 is the -v build's.
  const jobFor = (index: number, after: number): string => (index === 3 && after % 2 === 1 ? 'long-v' : 'long');
  let checked = 0;
  let tiles = 0;
  const kinds = new Set<string>();
  // In the last read, a layer of page 3's previous version may still be under the new one.
  const newest3 = Math.max(...region.filter((x) => x.index === 3).map((x) => x.version));
  const all = [
    ...atFit.map((l) => ({ ...l, after: editsAtFit })),
    ...zoomed.map((l) => ({ ...l, after: editsAtFit })),
    ...region.map((l) => ({ ...l, after: l.index === 3 && l.version !== newest3 ? edits - 1 : edits })),
  ];
  for (const l of all) {
    const s = split(jobFor(l.index, l.after));
    const r = new MupdfRasteriser({ strategy: 'live' });
    try {
      r.setResources(1, s.resources.objects);
      r.setPage(l.index, { ...(s.pages[l.index] as SessionPage), epoch: 1 });
      const bounds = r.bounds(l.index, l.scale);
      const px = r.renderNow(l.index, l.rect, l.scale).pixels;
      const sha = createHash('sha256').update(px).digest('hex');
      assert.equal(l.sha, sha, `page ${l.index} at scale ${l.scale}, ${JSON.stringify(l.rect)}`);
      const whole = l.rect.x === 0 && l.rect.y === 0 && l.rect.width === bounds.width && l.rect.height === bounds.height;
      kinds.add(whole ? 'whole page' : region.some((x) => x.sha === l.sha) && !zoomed.some((x) => x.sha === l.sha) ? 'visible region' : 'tile');
      if (!whole) tiles++;
      checked++;
    } finally {
      r.dispose();
    }
  }
  console.log(`  pixel identity: ${checked} bitmaps identical (${[...kinds].join(', ')}; ${tiles} partial)`);
  assert.ok(checked >= 4);
  assert.ok(kinds.has('tile'), 'tiles were compared');
});

test('text layer, find in preview, internal and external links, inverse search', async () => {
  await L.page.evaluate(() => {
    const c = viewer().controller;
    c.setZoom('fit-width');
    c.goTo(0, 0, 0, false);
  });
  await idle('back to the first page');
  await waitFor(L.page, 'a text layer', () => document.querySelectorAll('[data-testid=viewer-page][data-index="0"] .tfv-text span').length > 10);
  const found = await L.page.evaluate(async () => {
    const c = viewer().controller;
    const n = await c.find('consectetuer adipiscing');
    const state = c.findState;
    c.findClear();
    return { n, state };
  });
  assert.ok(found.n > 20, `find: ${found.n} hits`);
  assert.equal(found.state.current >= 0, true);

  // The table of contents: "2 The edited paragraph" goes to page index 3.
  const before = await L.page.evaluate(() => viewer().controller.visibleRange());
  assert.equal(before.first, 0);
  const clicked = await L.page.evaluate(() => {
    const link = [...document.querySelectorAll('[data-testid=viewer-page][data-index="0"] .tfv-link')].find((e) => (e as HTMLElement).title === 'go to section.2') as HTMLElement | undefined;
    link?.click();
    return link !== undefined;
  });
  assert.ok(clicked, 'the table of contents has a link to section.2');
  await waitFor(L.page, 'the link followed', () => viewer().controller.visibleRange().first === 3);

  // The footnote's URL: asked first, not opened.
  await idle('page 3 shown');
  await waitFor(L.page, 'the URL link on screen', () => [...document.querySelectorAll('.tfv-link')].some((e) => (e as HTMLElement).title.startsWith('https://')), 10_000).catch(async () => {
    await L.page.evaluate(() => viewer().controller.goTo(4, 0, 0, false));
  });
  // (main asks, in its own dialog: here the harness's seam, which records and cancels)
  await L.page.evaluate(() => {
    const link = [...document.querySelectorAll('.tfv-link')].find((e) => (e as HTMLElement).title.startsWith('https://')) as HTMLElement | undefined;
    link?.click();
  });
  const askedFor = async (): Promise<string> => (await L.app.evaluate(() => (globalThis as { texforgeAsked?: Array<{ purpose: string; detail?: string }> }).texforgeAsked ?? [])).filter((a) => a.purpose === 'link').map((a) => a.detail ?? '').join(' ');
  for (let i = 0; i < 100 && !(await askedFor()); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(await askedFor(), /https:\/\/example\.org\/texforge/);

  // A modifier-click's request: the session answers with the source line, the shell reveals it.
  const id = await L.page.evaluate(() => viewer().controller.inverseAt(3, 200, 300));
  await waitFor(L.page, 'the inverse reply', `[...document.querySelectorAll('[data-testid=preview-log-entry]')].some((e) => e.textContent === 'reply inverse #${id}')` as never, 10_000);
});

test('a display with another scale factor: the pages are drawn again at its scale, the cap follows, nothing blank', async () => {
  await L.page.evaluate(() => viewer().controller.goTo(20, 0, 0, false));
  await idle('page 21 shown');
  // Every frame: pages on screen without pixels, and canvases that do not fit their page box (drawn
  // or placed at the old ratio).
  await L.page.evaluate(() => {
    const d = viewer();
    const w = window as unknown as Record<string, unknown>;
    const frames: Array<{ dpr: number; blank: number[]; misfit: number }> = [];
    w.__frames = frames;
    w.__sampling = true;
    const sample = (): void => {
      if (!w.__sampling) return;
      const c = d.controller;
      const vis = c.visibleRange();
      const blank: number[] = [];
      let misfit = 0;
      if (vis) {
        for (let i = vis.first; i <= vis.last; i++) {
          const el: HTMLElement | null = d.view.pageElement(i);
          const canvases = el ? [...el.querySelectorAll('canvas.tfv-layer')] : [];
          if (!c.visibleCoverage(i)?.covered || canvases.length === 0) blank.push(i);
          const box = el?.getBoundingClientRect();
          for (const cv of canvases) {
            const r = cv.getBoundingClientRect();
            if (box && (r.width > box.width + 1.5 || r.height > box.height + 1.5)) misfit++;
          }
        }
      }
      frames.push({ dpr: devicePixelRatio, blank, misfit });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const cdp = await L.page.context().newCDPSession(L.page);
  const state = (): Promise<{ dpr: number; layoutDpr: number; scale: number; cap: number; expected: number }> =>
    L.page.evaluate(() => {
      const c = viewer().controller;
      const s: HTMLElement = viewer().view.scroller;
      const screen = s.clientWidth * devicePixelRatio * s.clientHeight * devicePixelRatio * 4;
      const expected = Math.round(Math.min(512 * 2 ** 20, Math.max(64 * 2 ** 20, 8 * screen)));
      return { dpr: devicePixelRatio, layoutDpr: c.layout.dpr, scale: c.layout.scale, cap: c.cache.cap, expected };
    });
  const before = await state();
  try {
    // To a display at 1 (an external screen), a little scrolling there, and back to 2.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: 1, mobile: false });
    await waitFor(L.page, 'the layout at the new ratio', () => viewer().controller.layout.dpr === devicePixelRatio && devicePixelRatio === 1, 10_000);
    await idle('drawn at ratio 1');
    const at1 = await state();
    await L.page.evaluate(async () => {
      const s: HTMLElement = viewer().view.scroller;
      const raf = (): Promise<number> => new Promise((r) => requestAnimationFrame(r));
      for (let k = 0; k < 40; k++) {
        s.scrollTop += 60;
        await raf();
      }
    });
    await idle('scrolled at ratio 1');
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await waitFor(L.page, 'the layout back at ratio 2', () => viewer().controller.layout.dpr === devicePixelRatio && devicePixelRatio === 2, 10_000);
    await idle('drawn at ratio 2');
    const at2 = await state();
    const frames = await L.page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      w.__sampling = false;
      return w.__frames as Array<{ dpr: number; blank: number[]; misfit: number }>;
    });
    const blank = frames.filter((f) => f.blank.length > 0);
    const misfit = frames.filter((f) => f.misfit > 0);
    console.log(`  display change: ${frames.length} frames (${frames.filter((f) => f.dpr === 1).length} at ratio 1), ${blank.length} with a page blank, ${misfit.length} with a canvas larger than its page; scale ${before.scale.toFixed(3)} → ${at1.scale.toFixed(3)} → ${at2.scale.toFixed(3)}, cap ${(before.cap / 2 ** 20).toFixed(0)} → ${(at1.cap / 2 ** 20).toFixed(0)} → ${(at2.cap / 2 ** 20).toFixed(0)} MiB`);
    assert.equal(at1.layoutDpr, 1);
    assert.ok(Math.abs(at1.scale * 2 - before.scale) < 1e-9, 'drawn at half the scale');
    assert.equal(at1.cap, at1.expected, 'the cap follows the screen');
    assert.equal(at2.scale, before.scale);
    assert.equal(at2.cap, at2.expected);
    assert.equal(blank.length, 0, `frames with a page blank: pages ${[...new Set(blank.flatMap((f) => f.blank))].join(', ')}`);
    assert.equal(misfit.length, 0, 'frames with a canvas larger than its page');
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
});
