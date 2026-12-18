/**
 * Scrolling, measured in the application (handover/app-memory.md): the built app launched hidden at
 * device scale 2 in a 1680 × 1050 window on one of the perf documents (docs.ts), fit-width. Wheel
 * events go through the browser (so the compositor scrolls, as for a trackpad), 100 px every 16 ms:
 *
 *   jump      before any scrolling, Go to Page 3/4 of the way: the time until the pages on screen
 *             have bitmaps
 *   preview   down through the document and back up, twice; after each, the window's and the
 *             GPU process's memory (phys_footprint), what the viewer's bitmap cache holds and has
 *             evicted so far (MB)
 *   editor    down through the main file and back up
 *
 * Per scroll: frames seen by requestAnimationFrame (interval p50/p95/max, share over 20 ms), long
 * animation frames, CPU seconds of the window's, GPU and main processes, and for the preview the
 * share of frames in which a page on screen had no bitmap yet (blank) or only an old one (stale). Prints a JSON line per scenario and writes them
 * to $TEXFORGE_PERF_DIR/<PERF_RUNS or runs>/<doc>/scroll.json.
 *
 *   node test/perf/scroll.ts [article|book|figures|tikz] [rounds=2]
 *
 * TEXFORGE_PERF_APP: the build to measure (default the plain app in packages/app, not the measured
 * copy); SCROLL_ARGS: Chromium switches; SCROLL_CORES: navigator.hardwareConcurrency as the window
 * sees it (builds before two fixed raster workers sized the pool from it); SCROLL_CACHE_MB: the
 * viewer cache's cap (it holds only in builds before the cap followed the screen); SCROLL_ZOOM: a
 * zoom instead of fit-width (2 = 200 %: an A4 page is drawn in tiles).
 */
import { createRequire } from 'node:module';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { _electron as electron, type Page } from 'playwright-core';
import { App, sleep, waitUntil } from '../smoke/harness.ts';
import { ensureDocument } from './docs.ts';
import { APP_DIR, DOCS, FORMATS_DIR, PERF_DIR } from './paths.ts';

const electronPath = createRequire(path.join(APP_DIR, 'package.json'))('electron') as string;
const which = process.argv[2] ?? 'article';
const ROUNDS = Number(process.argv[3] ?? 2);
const doc = DOCS[which];
if (!doc) throw new Error(`no document ${which}: ${Object.keys(DOCS).join(', ')}`);
const appDir = process.env.TEXFORGE_PERF_APP ?? APP_DIR;

const runDir = path.join(PERF_DIR, process.env.PERF_RUNS ?? 'runs', which);
const userData = path.join(runDir, 'user-data-scroll');
const project = path.join(runDir, 'project-scroll');
await rm(userData, { recursive: true, force: true });
await rm(project, { recursive: true, force: true });
await mkdir(runDir, { recursive: true });
await cp(ensureDocument(which), project, { recursive: true });
if (existsSync(FORMATS_DIR)) await cp(FORMATS_DIR, path.join(userData, 'texmf-var', 'formats'), { recursive: true });
await mkdir(userData, { recursive: true });
await writeFile(path.join(userData, 'settings.json'), JSON.stringify({ version: 1, editor: { autosave: 'off' } }));

const extra = (process.env.SCROLL_ARGS ?? '').split(/\s+/).filter(Boolean);
const eapp = await electron.launch({
  executablePath: electronPath,
  args: ['--force-device-scale-factor=2', ...extra, appDir],
  cwd: APP_DIR,
  env: { ...process.env, TEXFORGE_HEADLESS: '1', TEXFORGE_HEADLESS_DIALOGS: '1', TEXFORGE_USER_DATA: userData },
  timeout: 60_000,
});
const page0 = await eapp.firstWindow();
if (process.env.SCROLL_CORES) await eapp.context().addInitScript(`Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => ${Number(process.env.SCROLL_CORES)} })`);
await page0.reload();
await page0.getByTestId('app').waitFor({ state: 'attached' });
const a = new (App as unknown as new (app: unknown, page: Page, userData: string) => App)(eapp, page0, userData);
await a.installSeams();
const p = a.page;
await eapp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1680, 1050));

const phase = (): Promise<string | null> => p.getByTestId('status-phase').first().getAttribute('data-phase');
await a.path('open-folder', project);
await a.clickMenu('open-folder');
await waitUntil('first typeset', async () => (await phase()) === 'settled' && (await p.evaluate(() => document.querySelectorAll('[data-testid="viewer-page"]').length)) > 0, doc.openMs);
if (!existsSync(FORMATS_DIR)) await cp(path.join(userData, 'texmf-var', 'formats'), FORMATS_DIR, { recursive: true }).catch(() => undefined);
await p.evaluate(() => {
  const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { setZoom(z: string): void; setFollow(f: boolean): void } } }).texforgeViewer;
  v.controller.setZoom('fit-width');
  v.controller.setFollow(false);
});
if (process.env.SCROLL_ZOOM)
  await p.evaluate((z) => {
    const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { setZoom(z: number): void } } }).texforgeViewer;
    v.controller.setZoom(z);
  }, Number(process.env.SCROLL_ZOOM));
if (process.env.SCROLL_CACHE_MB)
  await p.evaluate((mb) => {
    const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { cache: { cap: number } } } }).texforgeViewer;
    v.controller.cache.cap = mb * 1024 * 1024;
  }, Number(process.env.SCROLL_CACHE_MB));
await sleep(2000);
const env = await p.evaluate(() => {
  const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { workers: number; controller: { model: { count: number }; cache: { cap: number } } } }).texforgeViewer;
  return { dpr: devicePixelRatio, workers: v.workers, pages: v.controller.model.count, cacheCapMB: Math.round(v.controller.cache.cap / 1048576), args: '' };
});
env.args = extra.join(' ');
console.log(`[scroll ${which}] ${JSON.stringify(env)}`);

/** Starts recording frames (and, for the preview, what the visible pages show) in the window. */
const start = (preview: boolean) =>
  p.evaluate((preview) => {
    type Rec = { frames: number[]; blank: number; stale: number; loaf: number[]; stop: boolean; obs: PerformanceObserver | null };
    const s: Rec = { frames: [], blank: 0, stale: 0, loaf: [], stop: false, obs: null };
    (window as unknown as { __sc: Rec }).__sc = s;
    try {
      const obs = new PerformanceObserver((l) => {
        for (const e of l.getEntries()) s.loaf.push(e.duration);
      });
      obs.observe({ type: 'long-animation-frame', buffered: false });
      s.obs = obs;
    } catch {
      // not supported
    }
    const scroller = document.querySelector('[data-testid="viewer-scroll"]') as HTMLElement;
    const tick = (t: number): void => {
      if (s.stop) return;
      s.frames.push(t);
      if (preview) {
        const r = scroller.getBoundingClientRect();
        let blank = false;
        let stale = false;
        for (const el of scroller.querySelectorAll('[data-testid="viewer-page"]')) {
          const b = el.getBoundingClientRect();
          if (b.bottom <= r.top || b.top >= r.bottom) continue;
          const layers = el.querySelectorAll('canvas.tfv-layer');
          if (layers.length === 0) blank = true;
          else if ((el as HTMLElement).dataset.state === 'stale') stale = true;
        }
        if (blank) s.blank++;
        if (stale) s.stale++;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, preview);
const stop = () =>
  p.evaluate(() => {
    const w = window as unknown as { __sc: { frames: number[]; blank: number; stale: number; loaf: number[]; stop: boolean; obs: PerformanceObserver | null } };
    const s = w.__sc;
    s.stop = true;
    s.obs?.disconnect();
    const iv: number[] = [];
    for (let i = 1; i < s.frames.length; i++) iv.push(s.frames[i]! - s.frames[i - 1]!);
    iv.sort((x, y) => x - y);
    const q = (f: number): number => (iv.length ? Math.round(iv[Math.min(iv.length - 1, Math.floor(f * iv.length))]! * 10) / 10 : NaN);
    return {
      frames: s.frames.length,
      p50: q(0.5),
      p95: q(0.95),
      max: q(1),
      over20: Math.round((iv.filter((x) => x > 20).length / Math.max(1, iv.length)) * 1000) / 10,
      blankPct: Math.round((s.blank / Math.max(1, s.frames.length)) * 1000) / 10,
      stalePct: Math.round((s.stale / Math.max(1, s.frames.length)) * 1000) / 10,
      loaf: s.loaf.length,
      loafMax: Math.round(Math.max(0, ...s.loaf)),
    };
  });

async function wheelThrough(selector: string, total: () => Promise<number>, down: boolean): Promise<void> {
  const box = await p.locator(selector).first().boundingBox();
  if (!box) throw new Error(`no ${selector}`);
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const steps = Math.ceil((await total()) / 100);
  for (let i = 0; i < steps; i++) {
    await p.mouse.wheel(0, down ? 100 : -100);
    await sleep(16);
  }
  await sleep(400);
}

/** CPU seconds so far per process type (Electron's cumulative figure). */
const cpu = () =>
  eapp.evaluate(({ app }) => {
    const o: Record<string, number> = {};
    for (const m of app.getAppMetrics()) {
      const k = m.type === 'Utility' ? (m.name ?? 'Utility') : m.type;
      o[k] = (o[k] ?? 0) + ((m.cpu as unknown as { cumulativeCPUUsage?: number }).cumulativeCPUUsage ?? 0);
    }
    return o;
  });
const cpuSince = async (before: Record<string, number>) => {
  const after = await cpu();
  const o: Record<string, number> = {};
  for (const k of Object.keys(after)) if (/Tab|GPU|Browser/.test(k)) o[k] = Math.round(((after[k] ?? 0) - (before[k] ?? 0)) * 100) / 100;
  return o;
};
/** The window's and the GPU process's footprints now (MB), and what the viewer's cache holds. */
const tabPid = await eapp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getOSProcessId());
const gpuPid = await eapp.evaluate(({ app }) => app.getAppMetrics().find((m) => m.type === 'GPU')?.pid ?? 0);
const footprintMB = (pid: number): number => {
  try {
    const o = execFileSync('/usr/bin/footprint', ['-p', String(pid)], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = /^\s*phys_footprint:\s*([\d.]+)\s*(KB|MB|GB)/m.exec(o);
    return m ? Math.round(Number(m[1]) * (m[2] === 'GB' ? 1024 : m[2] === 'KB' ? 1 / 1024 : 1)) : NaN;
  } catch {
    return NaN;
  }
};
const memory = async () => {
  const tabMB = footprintMB(tabPid);
  const gpuMB = gpuPid ? footprintMB(gpuPid) : NaN;
  const cache = await p.evaluate(() => {
    const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { cache: { bytes: number; size: number; evicted: number } } } }).texforgeViewer;
    return { cacheMB: Math.round(v.controller.cache.bytes / 1048576), cacheLayers: v.controller.cache.size, evictedMB: Math.round(v.controller.cache.evicted / 1048576) };
  });
  return { tabMB, gpuMB, ...cache };
};
const results: Record<string, unknown> = { env };
// a jump: the time until the pages on screen have bitmaps of the current version
const jump = await p.evaluate(async () => {
  const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { goTo(i: number, x: number, y: number): void; model: { count: number } } } }).texforgeViewer;
  const c = v.controller;
  const target = Math.floor(c.model.count * 0.75);
  const scroller = document.querySelector('[data-testid="viewer-scroll"]') as HTMLElement;
  const t0 = performance.now();
  c.goTo(target, 0, 0);
  return await new Promise<number>((resolve) => {
    const check = (): void => {
      const r = scroller.getBoundingClientRect();
      let ok = true;
      let any = false;
      for (const el of scroller.querySelectorAll('[data-testid="viewer-page"]')) {
        const b = el.getBoundingClientRect();
        if (b.bottom <= r.top || b.top >= r.bottom) continue;
        any = true;
        if (el.querySelectorAll('canvas.tfv-layer').length === 0) ok = false;
      }
      if (any && ok) resolve(Math.round(performance.now() - t0));
      else if (performance.now() - t0 > 10_000) resolve(-1);
      else requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
});
results['jump-ms'] = jump;
console.log(`[scroll ${which}] jump to 3/4 (cold): visible pages drawn in ${jump} ms`);
await p.evaluate(() => {
  const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { goTo(i: number, x: number, y: number): void } } }).texforgeViewer;
  v.controller.goTo(0, 0, 0);
});
await sleep(1500);
results['before'] = await memory();


// (the editor is in a shadow root: a locator reaches it, document.querySelector does not)
const viewerHeight = () => p.evaluate(() => (document.querySelector('[data-testid="viewer-scroll"]') as HTMLElement).scrollHeight);
for (let r = 0; r < ROUNDS; r++) {
  const c0 = await cpu();
  await start(true);
  await wheelThrough('[data-testid="viewer-scroll"]', viewerHeight, true);
  await wheelThrough('[data-testid="viewer-scroll"]', viewerHeight, false);
  const res = { ...(await stop()), cpuSeconds: await cpuSince(c0), ...(await memory()) };
  results[`preview-${r + 1}`] = res;
  console.log(`[scroll ${which}] preview ${r + 1}: ${JSON.stringify(res)}`);
}

const editorHeight = () => p.locator('[data-testid="editor-text"]').evaluate((el) => (el.closest('.cm-scroller') as HTMLElement).scrollHeight);
const c1 = await cpu();
await start(false);
await wheelThrough('[data-testid="editor-text"]', editorHeight, true);
await wheelThrough('[data-testid="editor-text"]', editorHeight, false);
results['editor'] = { ...(await stop()), cpuSeconds: await cpuSince(c1) };
console.log(`[scroll ${which}] editor: ${JSON.stringify(results['editor'])}`);

await writeFile(path.join(runDir, 'scroll.json'), JSON.stringify(results, null, 1));
await a.close();
