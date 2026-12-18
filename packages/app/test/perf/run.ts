/**
 * Mid-document keystrokes in the application, measured end to end (handover/perf-app.md). The
 * measured build (test/perf/build.ts) is launched hidden at device scale 2 with the window probe
 * (instr/probe.js), on one document, at fit-width in a 1680 × 1050 window; per scenario the raw
 * records go to $TEXFORGE_PERF_DIR/<PERF_RUNS or runs>/<doc>/<scenario>.json, which analyze.ts,
 * aggregate.ts and timeline.ts read.
 *
 *   node test/perf/run.ts <article|tikz|figures|book> [scenario,...]
 *
 * Scenarios: s25 s50 s90 (steady, 150 ms a key), b25 b50 b90 (bursts of 10 at 30 ms, 900 ms apart),
 * jump (the cursor jumps between 25% and 90%, 10 keys after each), rerun (a heading inserted, keys
 * typed during the rerun pass), tl-fill tl-sentence tl-off (80 keys at 50% with that wrap mode,
 * for timeline.ts), lurch (60 keys at 50% with the scroll position recorded; PERF_DROP=pages or
 * all keeps identical re-sends from the viewer), soak (500 keys, memory every 50; mem.ts is the
 * long one), whyscroll (8 keys; prints every scroll of the viewer with its caller), anchor (prints
 * the scroll anchor after a forward search and the boxes of its source line). Default: s25..rerun.
 * The run directory of the document is emptied first. PERF_CORES: navigator.hardwareConcurrency as
 * the window sees it (builds before two fixed raster workers sized the pool from it).
 */
import { createRequire } from 'node:module';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { _electron as electron, type Page } from 'playwright-core';
import { App, sleep, waitUntil } from '../smoke/harness.ts';
import { ensureDocument } from './docs.ts';
import { APP_DIR, cpuLine, DOCS, FORMATS_DIR, PERF_APP, PERF_DIR, PERF_SRC, type Place } from './paths.ts';

const electronPath = createRequire(path.join(APP_DIR, 'package.json'))('electron') as string;
const PROBE = await readFile(path.join(PERF_SRC, 'instr', 'probe.js'), 'utf8');

const which = process.argv[2] ?? 'article';
const ALL = ['s25', 's50', 's90', 'b25', 'b50', 'b90', 'jump', 'rerun'];
const scenarios = process.argv[3] ? process.argv[3].split(',') : ALL;

const doc = DOCS[which];
if (!doc) throw new Error(`no document ${which}: ${Object.keys(DOCS).join(', ')}`);

const runDir = path.join(PERF_DIR, process.env.PERF_RUNS ?? 'runs', which);
await rm(runDir, { recursive: true, force: true });
await mkdir(runDir, { recursive: true });
const userData = path.join(runDir, 'user-data');
const project = path.join(runDir, 'project');
await cp(ensureDocument(which), project, { recursive: true });
const coreLog = path.join(runDir, 'core.jsonl');
const formats = FORMATS_DIR;
if (existsSync(formats)) await cp(formats, path.join(userData, 'texmf-var', 'formats'), { recursive: true });
await mkdir(userData, { recursive: true });
await writeFile(path.join(userData, 'settings.json'), JSON.stringify({ version: 1, editor: { autosave: 'off' } }));

console.log(`[${which}] cpu before: ${await cpuLine()}`);
const eapp = await electron.launch({
  executablePath: electronPath,
  args: ['--force-device-scale-factor=2', PERF_APP],
  cwd: APP_DIR,
  env: { ...process.env, TEXFORGE_HEADLESS: '1', TEXFORGE_HEADLESS_DIALOGS: '1', TEXFORGE_USER_DATA: userData, PERF_CORE_LOG: coreLog },
  timeout: 60_000,
});
const page0 = await eapp.firstWindow();
await eapp.context().addInitScript(PROBE);
if (process.env.PERF_CORES) await eapp.context().addInitScript(`Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => ${Number(process.env.PERF_CORES)} })`);
await page0.reload();
await page0.getByTestId('app').waitFor({ state: 'attached' });
const a = new (App as unknown as new (app: unknown, page: Page, userData: string) => App)(eapp, page0, userData);
await a.installSeams();
const p = a.page;

// main: lags of its event loop, and process memory
await eapp.evaluate(() => {
  const g = globalThis as unknown as { __lag: Array<[number, number]> };
  g.__lag = [];
  const t = () => performance.timeOrigin + performance.now();
  let last = t();
  setInterval(() => {
    const n = t();
    if (n - last > 25) g.__lag.push([n, n - last - 5]);
    last = n;
  }, 5);
});
const appMetrics = () =>
  eapp.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.name, ws: m.memory.workingSetSize, peak: m.memory.peakWorkingSetSize, cpu: m.cpu.percentCPUUsage })));

await eapp.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0]!;
  w.setContentSize(1680, 1050);
});

const probe = <T>(fn: string, arg?: unknown): Promise<T> =>
  p.locator('[data-testid="editor-text"]').evaluate((el, [body, x]) => new Function('ed', 'x', body as string)((el as unknown as { texforgeEditor: unknown }).texforgeEditor, x), [fn, arg] as const) as Promise<T>;
const phase = (): Promise<string | null> => p.getByTestId('status-phase').first().getAttribute('data-phase');
const settled = (what: string, timeout = 120_000) => waitUntil(what, async () => /^(settled|failed)$/.test((await phase()) ?? ''), timeout);

const t0open = Date.now();
await a.path('open-folder', project);
await a.clickMenu('open-folder');
await waitUntil('the main file in the editor', async () => (await probe<string | null>('return ed.file()').catch(() => null)) === doc.main, 120_000);
await waitUntil('first typeset', async () => {
  const ph = await phase();
  if (ph === 'failed') throw new Error(`${which}: the first typeset failed: ${await p.getByTestId('status-phase').first().innerText()}`);
  return ph === 'settled' && (await p.evaluate(() => document.querySelectorAll('[data-testid="viewer-page"]').length)) > 0;
}, doc.openMs);
console.log(`[${which}] opened and typeset in ${Math.round((Date.now() - t0open) / 1000)} s`);
if (!existsSync(formats)) await cp(path.join(userData, 'texmf-var', 'formats'), formats, { recursive: true }).catch(() => undefined);
await p.evaluate(() => (window as unknown as { __perf: { hookViewer(): boolean } }).__perf.hookViewer());
await observeEditor();
await p.evaluate(() => {
  const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { setZoom(z: string): void; setFollow(f: boolean): void } } }).texforgeViewer;
  v.controller.setZoom('fit-width');
});
await sleep(1500);
const env = await p.evaluate(() => {
  const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { workers: number; controller: { model: { count: number } } } }).texforgeViewer;
  const vp = document.querySelector('[data-testid="viewer"]')!.getBoundingClientRect();
  return { dpr: devicePixelRatio, inner: [innerWidth, innerHeight], viewer: [Math.round(vp.width), Math.round(vp.height)], workers: v.workers, pages: v.controller.model.count, follow: (document.querySelector('[data-testid="viewer-follow"]') as HTMLElement | null)?.getAttribute('aria-pressed') };
});
console.log(`[${which}] ${JSON.stringify(env)}`);

async function showFile(file: string): Promise<void> {
  if ((await probe<string>('return ed.file()')) === file) return;
  const entry = p.locator(`[data-testid="file-entry"][data-path="${file}"]`);
  if (!(await entry.isVisible())) await p.getByTestId('sidebar-tab-files').click();
  if (!(await entry.isVisible())) {
    for (const folder of file.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'))) {
      const f = p.locator(`[data-testid="folder-entry"][data-path="${folder}"]`);
      if ((await f.getAttribute('aria-expanded')) !== 'true') await f.click();
    }
  }
  await entry.click();
  await waitUntil(`${file} in the editor`, async () => (await probe<string>('return ed.file()')) === file);
  await observeEditor();
}
async function observeEditor(): Promise<void> {
  await p.locator('[data-testid="editor-text"]').evaluate((el) => (window as unknown as { __perf: { observeEditor(e: Element): void } }).__perf.observeEditor(el));
}

/** A prose line at about `frac` of the file. */
async function lineAt([file, frac]: Place): Promise<number> {
  await showFile(file);
  const lines = (await probe<string>('return ed.text()')).split('\n');
  let i = Math.floor(lines.length * frac);
  while (i < lines.length && !(/^[A-Z][a-z]+ [a-z]/.test(lines[i] ?? '') && (lines[i] ?? '').length > 40)) i++;
  return i + 1;
}

async function goTo(place: Place, waitMs = 1800): Promise<number> {
  const line = await lineAt(place);
  await p.getByTestId('editor-text').focus();
  await probe('ed.select(ed.pos(x[0], x[1]))', [line, 1]);
  // a cursor move alone does not move the preview (docs/03, following the cursor): show it there
  await a.clickMenu('forward-search');
  if (waitMs > 0) await sleep(waitMs);
  return line;
}

const PHRASE = 'the quick brown fox ';
function keySeq(n: number): string[] {
  const out: string[] = [];
  while (out.length < n) {
    for (const ch of PHRASE) out.push(ch);
    for (let i = 0; i < PHRASE.length; i++) out.push('Backspace');
  }
  return out.slice(0, n);
}
async function press(k: string): Promise<void> {
  if (k === 'Backspace') await p.keyboard.press('Backspace');
  else await p.keyboard.type(k);
}
async function steady(n: number, gap = 150): Promise<void> {
  for (const k of keySeq(n)) {
    const t = Date.now();
    await press(k);
    await sleep(Math.max(0, gap - (Date.now() - t)));
  }
}
async function bursts(n: number, size = 10, gap = 30, pause = 900): Promise<void> {
  const ks = keySeq(n);
  for (let i = 0; i < ks.length; i++) {
    const t = Date.now();
    await press(ks[i]!);
    await sleep(Math.max(0, ((i + 1) % size === 0 ? pause : gap) - (Date.now() - t)));
  }
}

const nowAbs = (): Promise<number> => p.evaluate(() => performance.timeOrigin + performance.now());
async function drain(): Promise<unknown> {
  return p.evaluate(() => {
    const P = (window as unknown as { __perf: Record<string, unknown[]> }).__perf;
    const take = (k: string) => P[k]!.splice(0);
    return {
      coreIds: P.coreIds,
      msgs: take('msgs'),
      out: take('out'),
      keys: take('keys'),
      frames: take('frames'),
      longtasks: take('longtasks'),
      loafs: take('loafs'),
      worker: take('worker'),
      ctrl: take('ctrl'),
      bitmaps: take('bitmaps'),
      metrics: take('metrics').map((m) => ({ ...(m as object) })),
      mem: take('mem'),
      mut: (() => { const m = { ...(P.mut as unknown as Record<string, number>) }; for (const k of Object.keys(P.mut as object)) (P.mut as unknown as Record<string, number>)[k] = 0; return m; })(),
    };
  });
}
async function mark(label: string): Promise<void> {
  await p.evaluate((l) => (window as unknown as { __perf: { memory(l: string): void } }).__perf.memory(l), label);
}
async function visible(): Promise<unknown> {
  return p.evaluate(() => {
    const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { visibleRange(): unknown } } }).texforgeViewer;
    return v.controller.visibleRange();
  });
}

async function scenario(name: string, body: () => Promise<Record<string, unknown> | void>): Promise<void> {
  const cpu = await cpuLine();
  await drain(); // what came before is not this scenario's
  await eapp.evaluate(() => (globalThis as unknown as { __lag: unknown[] }).__lag.splice(0));
  const memBefore = await appMetrics();
  await mark('start');
  const start = await nowAbs();
  const extra = (await body()) ?? {};
  await settled(`${name}: settled after`, 180_000).catch(() => console.log(`[${which}] ${name}: not settled`));
  await sleep(1000);
  await mark('end');
  const end = await nowAbs();
  const data = (await drain()) as Record<string, unknown>;
  const lag = await eapp.evaluate(() => (globalThis as unknown as { __lag: unknown[] }).__lag.splice(0));
  const memAfter = await appMetrics();
  await sleep(400); // the core's log is written every 250 ms
  const core = (await readFile(coreLog, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { t0?: number; at?: number; received?: number })
    .filter((e) => (e.t0 ?? e.at ?? e.received ?? 0) >= start - 50 && (e.t0 ?? e.at ?? e.received ?? 0) <= end);
  await writeFile(path.join(runDir, `${name}.json`), JSON.stringify({ doc: which, name, cpu, env, start, end, ...extra, ...data, lag, memBefore, memAfter, core }));
  const keys = (data.keys as unknown[]).length;
  console.log(`[${which}] ${name}: ${keys} keys, ${(data.msgs as unknown[]).length} messages, ${core.length} core lines; cpu ${cpu}`);
}

for (const s of scenarios) {
  const m = /^([sb])(25|50|90)$/.exec(s);
  if (m) {
    const place = doc.places[m[2] as '25' | '50' | '90'];
    const line = await goTo(place);
    await settled(`${s}: settled before`);
    await sleep(500);
    await scenario(s, async () => {
      const vis = await visible();
      if (m[1] === 's') await steady(80);
      else await bursts(80);
      return { place, line, visibleAtStart: vis };
    });
  } else if (s === 'jump') {
    const lines = { from: await lineAt(doc.places['25']), to: await lineAt(doc.places['90']) };
    await goTo(doc.places['25']);
    await settled('jump: settled before');
    await scenario('jump', async () => {
      const jumps: Array<{ at: number; to: Place }> = [];
      for (let j = 0; j < 6; j++) {
        const to = j % 2 === 0 ? doc.places['90'] : doc.places['25'];
        await showFile(to[0]);
        await p.getByTestId('editor-text').focus();
        const at = await nowAbs();
        await probe('ed.select(ed.pos(x[0], x[1]))', [j % 2 === 0 ? lines.to : lines.from, 1]);
        jumps.push({ at, to });
        await steady(10);
        await settled('jump: settled', 120_000).catch(() => undefined);
        await sleep(800);
      }
      return { jumps };
    });
  } else if (s === 'rerun') {
    const place = doc.places['50'];
    await goTo(place);
    await settled('rerun: settled before');
    await scenario('rerun', async () => {
      const inserts: number[] = [];
      for (let j = 0; j < 4; j++) {
        // a new numbered heading above: every later number and reference changes, so a rerun pass follows
        const line = await lineAt(place);
        await probe('ed.select(ed.pos(x[0], x[1]))', [line, 1]);
        inserts.push(await nowAbs());
        await p.keyboard.insertText(`\\section{Inserted heading ${j + 1}}\n`);
        // wait for the pass, then type during it
        await waitUntil(
          'a rerun pass',
          () => p.evaluate(() => {
            const msgs = (window as unknown as { __perf: { msgs: Array<{ type: string; phase?: string }> } }).__perf.msgs;
            for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i]!.type === 'status') return msgs[i]!.phase === 'settling';
            return false;
          }),
          30_000,
        ).catch(() => console.log(`[${which}] rerun ${j}: no settling phase seen`));
        await steady(16);
        await settled('rerun: settled', 120_000).catch(() => undefined);
        await sleep(800);
      }
      return { inserts };
    });
  } else if (/^tl-(fill|sentence|off)$/.test(s)) {
    // one key's timeline, with the editor's wrap mode set for this session
    const mode = s.slice(3);
    await probe('ed.setWrap(x)', mode);
    await sleep(300);
    const place = doc.places['50'];
    const line = await goTo(place);
    await settled(`${s}: settled before`);
    await sleep(500);
    await scenario(s, async () => {
      const vis = await visible();
      const wrap = await probe('return ed.wrap()');
      await steady(80);
      return { place, line, visibleAtStart: vis, wrap };
    });
  } else if (s === 'anchor') {
    // the anchor after a forward search, and the boxes of its source line on its page
    await goTo(doc.places['50']);
    await settled('anchor: settled before');
    await sleep(500);
    console.log(JSON.stringify(await p.evaluate(() => {
      const v = ([...document.querySelectorAll('*')].find((e) => (e as any).texforgeViewer) as any).texforgeViewer;
      const c = v.controller;
      const a = c.anchor;
      const held = c.model.page(a.page);
      const s = held.sync;
      const ref = s.files.indexOf(a.source.file);
      const boxes: number[][] = [];
      for (let i = 0; i < s.records.length / 8; i++) {
        const o = i * 8;
        if (s.records[o + 5] === ref && s.records[o + 6] === a.source.line && s.records[o + 2] > 0) boxes.push([Math.round(s.records[o + 1] - s.records[o + 3]), Math.round(s.records[o + 3] + s.records[o + 4]), Math.round(s.records[o + 2])]);
      }
      const sc = document.querySelector('[data-testid="viewer-scroll"]') as HTMLElement;
      return { top: sc.scrollTop, anchor: a, zoom: c.layout?.zoom, boxesOfLine: boxes.slice(0, 12), nBoxes: boxes.length };
    })));
  } else if (s === 'whyscroll') {
    // who scrolls the viewer: every call of the surface's scrollTo with its caller, around 8 keys
    await goTo(doc.places['50']);
    await settled('whyscroll: settled before');
    await sleep(500);
    await p.evaluate((drop) => {
      const w = window as any;
      w.__perf.drop = drop || null;
      const v = ([...document.querySelectorAll('*')].find((e) => (e as any).texforgeViewer) as any).texforgeViewer;
      w.__calls = [];
      const orig = v.view.scrollTo.bind(v.view);
      v.view.scrollTo = (top: number, left: number | null, smooth: boolean) => {
        const st = (new Error().stack ?? '').split('\n').slice(2, 7).map((l: string) => l.trim().replace(/^at /, '').replace(/ \(.*\)$/, '')).join(' < ');
        w.__calls.push([performance.timeOrigin + performance.now(), Math.round(top), smooth, st]);
        return orig(top, left, smooth);
      };
      w.__scr = [];
      const sc = document.querySelector('[data-testid="viewer-scroll"]') as HTMLElement;
      sc.addEventListener('scroll', () => w.__scr.push([performance.timeOrigin + performance.now(), Math.round(sc.scrollTop)]), { passive: true });
    }, process.env.PERF_DROP ?? '');
    const t0 = await nowAbs();
    await steady(8);
    await sleep(1500);
    const r = await p.evaluate((t0) => {
      const w = window as any;
      const ev: Array<[number, string]> = [];
      for (const k of w.__perf.keys) ev.push([k.at, 'KEY']);
      for (const c of w.__calls) ev.push([c[0], `scrollTo(${c[1]}, ${c[2] ? 'smooth' : 'jump'}) by ${c[3]}`]);
      for (const m of w.__perf.msgs) if (m.at >= t0 && (m.type === 'forward' || m.type === 'invalidated' || m.type === 'status')) ev.push([m.at, `msg ${m.type}${m.phase ? ' ' + m.phase : ''}`]);
      let last = -1;
      for (const s of w.__scr) if (Math.abs(s[1] - last) > 60) { ev.push([s[0], `top=${s[1]}`]); last = s[1]; }
      ev.sort((a, b) => a[0] - b[0]);
      return ev.filter((e) => e[0] >= t0).map((e) => `${Math.round(e[0] - t0)} ${e[1]}`).join('\n');
    }, t0);
    console.log(r);
  } else if (s === 'lurch') {
    // the view's scroll position while typing, with identical re-sends delivered or not (PERF_DROP)
    const place = doc.places['50'];
    const line = await goTo(place);
    await settled('lurch: settled before');
    await sleep(500);
    const drop = process.env.PERF_DROP ?? '';
    await p.evaluate((drop) => {
      const w = window as any;
      w.__perf.drop = drop || null;
      w.__scr = [];
      const sc = document.querySelector('[data-testid="viewer-scroll"]') as HTMLElement;
      sc.addEventListener('scroll', () => w.__scr.push([performance.timeOrigin + performance.now(), Math.round(sc.scrollTop)]), { passive: true });
    }, drop);
    await scenario('lurch', async () => {
      const vis = await visible();
      const top0 = await p.evaluate(() => Math.round((document.querySelector('[data-testid="viewer-scroll"]') as HTMLElement).scrollTop));
      await steady(60);
      const r = await p.evaluate(() => ({ scr: (window as any).__scr.splice(0), dropped: (window as any).__perf.dropped }));
      return { place, line, visibleAtStart: vis, drop, top0, ...r };
    });
  } else if (s === 'soak') {
    const place = doc.places['50'];
    await goTo(place);
    await settled('soak: settled before');
    await scenario('soak', async () => {
      const mem: unknown[] = [];
      for (let i = 0; i < 10; i++) {
        await drain(); // the probe's own records are not the app's memory
        mem.push({ keys: i * 50, at: await nowAbs(), app: await appMetrics(), heap: await p.evaluate(() => (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize) });
        await steady(50);
      }
      await drain();
      await settled('soak: settled', 120_000).catch(() => undefined);
      await sleep(1500);
      await p.evaluate(() => (window as unknown as { gc?: () => void }).gc?.());
      mem.push({ keys: 500, at: await nowAbs(), app: await appMetrics(), heap: await p.evaluate(() => (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize) });
      return { soakMem: mem };
    });
  }
}

// the document is not saved: close without asking
await a.close();
console.log(`[${which}] done; cpu after: ${await cpuLine()}`);
