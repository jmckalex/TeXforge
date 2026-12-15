/**
 * Memory over a long typing session (handover/perf-app.md, "Memory"). The measured build
 * (test/perf/build.ts: its raster worker carries instr/worker-hook.js) launched hidden, without
 * the timing probe, on one document; keys typed at 150 ms in a prose line at half way, never
 * pausing long enough for the session to settle except where noted.
 *
 *   node test/perf/mem.ts <doc> <keys> <variant> [every=250]
 *
 *   PERF_TEXT=loop    (default) "the quick brown fox " typed and deleted again, over and over
 *   PERF_TEXT=prose   the document's own prose typed in, nothing deleted
 *
 * Variants (switched from outside at run time, nothing rebuilt):
 *   base      as built
 *   cap64     the viewer's bitmap cache capped at 64 MiB instead of 512
 *   pruneN    shared objects no held page can reach dropped every N keys, in the window's model
 *             and in every raster worker (what the controller does only when the session settles)
 *
 * Every `every` keys: per-process memory (Electron's app metrics; macOS footprint), the window's
 * JS heap and DOM counters, bitmap cache, canvases, the model's shared-object store, and per
 * raster worker its JS heap (CDP through the main process's debugger), wasm memory and live
 * MuPDF wrappers; vmmap summaries at the start, half way and the end. After the keys: settled,
 * 60 s idle, a forced collection in every isolate, then the bitmap cache emptied.
 * Writes $TEXFORGE_PERF_DIR/runs-mem/<doc>-<variant>-<text>/mem.json.
 */
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { _electron as electron, type Page } from 'playwright-core';
import { App, sleep, waitUntil } from '../smoke/harness.ts';
import { ensureDocument } from './docs.ts';
import { APP_DIR, cpuLine, DOCS, FORMATS_DIR, PERF_APP, PERF_DIR } from './paths.ts';

const electronPath = createRequire(path.join(APP_DIR, 'package.json'))('electron') as string;

const which = process.argv[2] ?? 'article';
const KEYS = Number(process.argv[3] ?? 3000);
const variant = process.argv[4] ?? 'base';
const EVERY = Number(process.argv[5] ?? 250);
// PERF_TEXT=prose: type the document's own prose (no deletions), not the 40-key loop
const TEXT = process.env.PERF_TEXT ?? 'loop';
const PRUNE_EVERY = /^prune(\d+)$/.exec(variant) ? Number(/^prune(\d+)$/.exec(variant)![1]) : 0;
const doc = DOCS[which];
if (!doc) throw new Error(`no document ${which}: ${Object.keys(DOCS).join(', ')}`);

const runDir = path.join(PERF_DIR, 'runs-mem', `${which}-${variant}-${TEXT}`);
await rm(runDir, { recursive: true, force: true });
await mkdir(runDir, { recursive: true });
const userData = path.join(runDir, 'user-data');
const project = path.join(runDir, 'project');
await cp(ensureDocument(which), project, { recursive: true });
const formats = FORMATS_DIR;
if (existsSync(formats)) await cp(formats, path.join(userData, 'texmf-var', 'formats'), { recursive: true });
await mkdir(userData, { recursive: true });
await writeFile(path.join(userData, 'settings.json'), JSON.stringify({ version: 1, editor: { autosave: 'off' } }));

console.log(`[mem ${which} ${variant}] cpu before: ${await cpuLine()}`);
const eapp = await electron.launch({
  executablePath: electronPath,
  args: ['--force-device-scale-factor=2', PERF_APP],
  cwd: APP_DIR,
  env: { ...process.env, TEXFORGE_HEADLESS: '1', TEXFORGE_HEADLESS_DIALOGS: '1', TEXFORGE_USER_DATA: userData },
  timeout: 60_000,
});
const p0 = await eapp.firstWindow();
await eapp.context().addInitScript(() => {
  // the raster workers, and per page the epoch last posted to its worker (the controller's sentEpoch)
  const w = window as unknown as { __workers: Set<Worker>; __sent: Map<number, number> };
  w.__workers = new Set();
  w.__sent = new Map();
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, m: { type?: string; index?: number; page?: { epoch: number } }, t?: unknown) {
    w.__workers.add(this);
    if (m && m.type === 'page' && m.page && m.index !== undefined) w.__sent.set(m.index, m.page.epoch);
    return (post as (this: Worker, m: unknown, t?: unknown) => void).call(this, m, t as never);
  } as typeof Worker.prototype.postMessage;
});
await p0.reload();
await p0.getByTestId('app').waitFor({ state: 'attached' });
const a = new (App as unknown as new (app: unknown, page: Page, userData: string) => App)(eapp, p0, userData);
await a.installSeams();
const p = a.page;
await eapp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1680, 1050));

// CDP from the main process: the window and, flattened, its dedicated workers
await eapp.evaluate(async ({ BrowserWindow }) => {
  const wc = BrowserWindow.getAllWindows()[0]!.webContents;
  const g = globalThis as unknown as { __mem: { sessions: Map<string, string>; wc: Electron.WebContents } };
  g.__mem = { sessions: new Map(), wc };
  wc.debugger.attach('1.3');
  wc.debugger.on('message', (_e, method, params: { sessionId?: string; targetInfo?: { type: string; title: string; url: string } }) => {
    if (method === 'Target.attachedToTarget' && params.sessionId && params.targetInfo) g.__mem.sessions.set(params.sessionId, `${params.targetInfo.type}:${params.targetInfo.title || params.targetInfo.url}`);
    if (method === 'Target.detachedFromTarget' && params.sessionId) g.__mem.sessions.delete(params.sessionId);
  });
  await wc.debugger.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
});

const cdpHeaps = () =>
  eapp.evaluate(async () => {
    const g = globalThis as unknown as { __mem: { sessions: Map<string, string>; wc: Electron.WebContents } };
    const out: Array<{ who: string; used: number; total: number }> = [];
    const page = (await g.__mem.wc.debugger.sendCommand('Runtime.getHeapUsage', {})) as { usedSize: number; totalSize: number };
    out.push({ who: 'window', used: page.usedSize, total: page.totalSize });
    for (const [sid, who] of g.__mem.sessions) {
      try {
        const h = (await g.__mem.wc.debugger.sendCommand('Runtime.getHeapUsage', {}, sid)) as { usedSize: number; totalSize: number };
        out.push({ who, used: h.usedSize, total: h.totalSize });
      } catch (e) {
        out.push({ who: `${who} (${String(e).slice(0, 60)})`, used: -1, total: -1 });
      }
    }
    const dom = (await g.__mem.wc.debugger.sendCommand('Memory.getDOMCounters', {})) as { documents: number; nodes: number; jsEventListeners: number };
    return { heaps: out, dom };
  });
const collectEverywhere = () =>
  eapp.evaluate(async () => {
    const g = globalThis as unknown as { __mem: { sessions: Map<string, string>; wc: Electron.WebContents } };
    await g.__mem.wc.debugger.sendCommand('HeapProfiler.collectGarbage', {});
    for (const sid of g.__mem.sessions.keys()) await g.__mem.wc.debugger.sendCommand('HeapProfiler.collectGarbage', {}, sid).catch(() => undefined);
  });

const appMetrics = () => eapp.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.name ?? m.serviceName ?? '', ws: m.memory.workingSetSize, peak: m.memory.peakWorkingSetSize })));
function footprint(pid: number): number | null {
  try {
    const out = execFileSync('/usr/bin/footprint', ['-p', String(pid)], { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = /phys_footprint:\s*([\d.]+)\s*(KB|MB|GB)/.exec(out) ?? /Footprint:\s*([\d.]+)\s*(KB|MB|GB)/.exec(out);
    if (!m) return null;
    return Number(m[1]) * (m[2] === 'GB' ? 1024 : m[2] === 'KB' ? 1 / 1024 : 1);
  } catch {
    return null;
  }
}
function vmmapSummary(pid: number, label: string): void {
  try {
    const out = execFileSync('/usr/bin/vmmap', ['--summary', String(pid)], { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
    void writeFile(path.join(runDir, `vmmap-${label}-${pid}.txt`), out);
  } catch (e) {
    console.log(`vmmap ${pid}: ${String(e).slice(0, 100)}`);
  }
}

const probe = <T>(fn: string, arg?: unknown): Promise<T> =>
  p.locator('[data-testid="editor-text"]').evaluate((el, [body, x]) => new Function('ed', 'x', body as string)((el as unknown as { texforgeEditor: unknown }).texforgeEditor, x), [fn, arg] as const) as Promise<T>;
const phase = (): Promise<string | null> => p.getByTestId('status-phase').first().getAttribute('data-phase');
const settled = (what: string, timeout = 120_000) => waitUntil(what, async () => /^(settled|failed)$/.test((await phase()) ?? ''), timeout);

await a.path('open-folder', project);
await a.clickMenu('open-folder');
await waitUntil('the main file', async () => (await probe<string | null>('return ed.file()').catch(() => null)) === doc.main, 120_000);
await waitUntil('first typeset', async () => (await phase()) === 'settled' && (await p.evaluate(() => document.querySelectorAll('[data-testid="viewer-page"]').length)) > 0, 600_000);
await p.evaluate(() => {
  const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { setZoom(z: string): void } } }).texforgeViewer;
  v.controller.setZoom('fit-width');
});
await sleep(1500);

// the place: a prose line at about half way, shown in the preview
const [file, frac] = doc.places['50'];
if ((await probe<string>('return ed.file()')) !== file) {
  for (const folder of file.split('/').slice(0, -1)) {
    await p.getByTestId('sidebar-tab-files').click();
    const f = p.locator(`[data-testid="folder-entry"][data-path="${folder}"]`);
    if ((await f.getAttribute('aria-expanded')) !== 'true') await f.click();
  }
  await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).click();
  await waitUntil(`${file}`, async () => (await probe<string>('return ed.file()')) === file);
}
const lines = (await probe<string>('return ed.text()')).split('\n');
let li = Math.floor(lines.length * frac);
while (li < lines.length && !(/^[A-Z][a-z]+ [a-z]/.test(lines[li] ?? '') && (lines[li] ?? '').length > 40)) li++;
await p.getByTestId('editor-text').focus();
await probe('ed.select(ed.pos(x[0], x[1]))', [li + 1, 1]);
await a.clickMenu('forward-search');
await sleep(2000);
await settled('settled before');

if (variant === 'cap64')
  await p.evaluate(() => {
    const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { cache: { cap: number; trim(): void } } } }).texforgeViewer;
    v.controller.cache.cap = 64 * 1024 * 1024;
    v.controller.cache.trim();
  });

const windowState = () =>
  p.evaluate(() => {
    const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as {
      texforgeViewer: { controller: { cache: { bytes: number; size: number; evicted: number; cap: number }; model: { count: number; store: { size: number; versions(): Iterable<{ epoch: number; obj: { bytes: Uint8Array } }> }; liveEpochs(): number[] } } };
    }).texforgeViewer;
    const c = v.controller;
    let versions = 0;
    let storeBytes = 0;
    const epochs = new Set<number>();
    for (const x of c.model.store.versions()) {
      versions++;
      storeBytes += x.obj.bytes.byteLength;
      epochs.add(x.epoch);
    }
    let canvases = 0;
    let canvasPx = 0;
    for (const cv of document.querySelectorAll('canvas')) {
      canvases++;
      canvasPx += cv.width * cv.height;
    }
    const m = (performance as unknown as { memory: { usedJSHeapSize: number; totalJSHeapSize: number } }).memory;
    return {
      heapUsed: m.usedJSHeapSize,
      heapTotal: m.totalJSHeapSize,
      cache: { bytes: c.cache.bytes, size: c.cache.size, evicted: c.cache.evicted, cap: c.cache.cap },
      canvases,
      canvasPx,
      pages: c.model.count,
      store: { nums: c.model.store.size, versions, bytes: storeBytes, epochs: epochs.size, live: c.model.liveEpochs().length },
    };
  });
const workerStats = async () => {
  const out: unknown[] = [];
  for (const w of p.workers()) out.push(await w.evaluate(() => (self as unknown as { __perfWorker?: { stats(): unknown } }).__perfWorker?.stats() ?? null).catch((e) => String(e).slice(0, 80)));
  return out;
};

const samples: unknown[] = [];
let typed = 0;
async function sample(label: string, deep = false): Promise<void> {
  const t = Date.now();
  const app = await appMetrics();
  const fp: Record<number, number | null> = {};
  for (const m of app) if (/Tab|GPU|Utility|Browser/.test(m.type)) fp[m.pid] = footprint(m.pid);
  const s = { label, keys: typed, at: t, phase: await phase(), app, fp, window: await windowState(), workers: await workerStats(), cdp: await cdpHeaps().catch((e) => String(e).slice(0, 120)) };
  samples.push(s);
  if (deep) for (const m of app) if (m.type === 'Tab' || m.type === 'GPU') vmmapSummary(m.pid, label);
  const tab = app.find((m) => m.type === 'Tab');
  const gpu = app.find((m) => m.type === 'GPU');
  const core = app.find((m) => m.type === 'Utility' && /core|TeXforge|node/i.test(m.name)) ?? app.find((m) => m.type === 'Utility');
  const ws = s.workers as Array<{ wasm: number } | null>;
  console.log(
    `[mem ${variant}] ${label} keys=${typed} tab=${Math.round((tab?.ws ?? 0) / 1024)}MB fp=${Math.round(fp[tab?.pid ?? 0] ?? -1)}MB gpu=${Math.round((gpu?.ws ?? 0) / 1024)}MB core=${Math.round((core?.ws ?? 0) / 1024)}MB heap=${Math.round(s.window.heapUsed / 1048576)}MB cache=${Math.round(s.window.cache.bytes / 1048576)}MB/${s.window.cache.size} store=${s.window.store.versions}v/${Math.round(s.window.store.bytes / 1048576)}MB/${s.window.store.epochs}e wasm=${ws.map((w) => (w && typeof w === 'object' ? Math.round(w.wasm / 1048576) : '?')).join(',')} (${Date.now() - t} ms)`,
  );
}

const PHRASE = 'the quick brown fox ';
const seq: string[] = [];
if (TEXT === 'prose') {
  // the document's own prose, from a quarter of the way on: a writer's mix of letters, nothing repeated
  const src = lines.slice(Math.floor(lines.length / 4)).filter((l) => /^[A-Z][a-z]+ [a-z]/.test(l) && l.length > 40).join(' ').replace(/\\[a-zA-Z]+(\{[^}]*\})?/g, '').replace(/[^A-Za-z0-9 .,;:'-]/g, '').replace(/ +/g, ' ');
  for (const ch of src.slice(0, KEYS + 10)) seq.push(ch);
} else {
  for (const ch of PHRASE) seq.push(ch);
  for (let i = 0; i < PHRASE.length; i++) seq.push('Backspace');
}

const pruneNow = () =>
  p.evaluate(() => {
    const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: unknown } }).texforgeViewer;
    // #prune is private: the same thing through the public parts, as the settled status does it
    const c = v.controller as { model: { liveEpochs(): number[]; store: { prune(e: number[]): void; versions(): Iterable<{ epoch: number }> } } };
    const w = window as unknown as { __workers: Set<Worker>; __sent: Map<number, number> };
    let newest = -1;
    for (const x of c.model.store.versions()) newest = Math.max(newest, x.epoch);
    const epochs = [...new Set([...c.model.liveEpochs(), ...w.__sent.values(), newest])];
    c.model.store.prune(epochs);
    for (const wk of w.__workers) wk.postMessage({ type: 'prune', epochs });
  });

await sample('start', true);
const t0 = Date.now();
while (typed < KEYS) {
  const k = seq[typed % seq.length]!;
  const t = Date.now();
  if (k === 'Backspace') await p.keyboard.press('Backspace');
  else await p.keyboard.type(k);
  typed++;
  await sleep(Math.max(0, 150 - (Date.now() - t)));
  if (PRUNE_EVERY > 0 && typed % PRUNE_EVERY === 0) await pruneNow();
  if (typed % EVERY === 0) {
    await sample(`k${typed}`, typed === KEYS / 2);
  }
}
console.log(`[mem ${variant}] typed ${KEYS} keys in ${Math.round((Date.now() - t0) / 1000)} s; cpu ${await cpuLine()}`);
await settled('settled after', 300_000).catch(() => console.log('not settled'));
await sleep(2000);
await sample('settled', true);
await sleep(60_000);
await sample('idle60');
await collectEverywhere();
await sleep(2000);
await collectEverywhere();
await sleep(5000);
await sample('gc', true);
await p.evaluate(() => {
  const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { cache: { cap: number; trim(): void } } } }).texforgeViewer;
  v.controller.cache.cap = 0;
  v.controller.cache.trim();
});
await collectEverywhere();
await sleep(5000);
await sample('cache-emptied', true);

await writeFile(path.join(runDir, 'mem.json'), JSON.stringify({ doc: which, variant, keys: KEYS, every: EVERY, samples }));
await a.close();
console.log(`[mem ${variant}] done; cpu after: ${await cpuLine()}`);
