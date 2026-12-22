/**
 * Keystroke to new pixels, in the real application (work package "app beta", item 8): hidden
 * window, real editor, real session, real viewer. For each key typed it finds
 *
 *   t0  the keydown, in the page                                   (recorder, capture listener)
 *   t1  the `files` message leaving the page                       (recorder, port.postMessage)
 *   t2  that message arriving in the core                          (TEXFORGE_TRACE, core/trace.ts)
 *   t3  the core sending the first page typeset from that version  (TEXFORGE_TRACE)
 *   t4  that page arriving in the page                             (recorder, port listener)
 *   t5  the frame that presents its new bitmap                     (the viewer's own metrics)
 *
 * and reports median, p95 and worst of t5 − t0 with the breakdown: editor (t1−t0), IPC to the
 * core (t2−t1), session (t3−t2), IPC back (t4−t3), viewer (t5−t4). All times are
 * performance.timeOrigin + performance.now() of their process (one clock on one machine).
 *
 *   node packages/app/test/measure/keystroke.ts [article|book|fontspec|article-lua|article-xe|one|plain-lua|plain-pdf] [keys=120] [gap-ms=300]
 *
 * fontspec is LuaLaTeX (corpus/fontspec, typing on its first page); article-lua is the article
 * under LuaLaTeX (its first line made `% !TeX program = lualatex`), typing where article types;
 * article-xe is the article under XeLaTeX (`% !TeX program = xelatex`, and fontspec loaded, so
 * that its text is in Latin Modern OpenType).
 * MEASURE_AT=<fraction> types at that fraction of the file instead (0.1: the first page). one is a
 * made-up one-page article (pdfLaTeX): every key there runs again through the start of the body,
 * where pdfTeX reads its font map. plain-lua and plain-pdf are the same made-up plain TeX document of
 * a few pages (Computer Modern, no luaotfload) under plain LuaTeX and plain pdfTeX.
 *
 * The app must be built (npm run build -w @texforge/app). The format cache is taken from
 * TEXFORGE_E2E_FORMATS if set (else the first run builds it, which is not measured).
 */

import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { App, REPO, sleep, waitUntil, type Recorded } from '../smoke/harness.ts';

const which = (process.argv[2] ?? 'article') as 'article' | 'book' | 'fontspec' | 'article-lua' | 'article-xe' | 'one' | 'plain-lua' | 'plain-pdf';

/** `one`: a short article, all on its first page. */
const ONE_PAGE = String.raw`\documentclass{article}
\begin{document}
\section{One page}

Typing on a page that is the first one the engine ships means that everything the first shipout
does is done again after each key. The words do not matter; there should simply be enough of them
to fill a few lines of a paragraph, so that the line breaks and the interword glue are real.

Another paragraph follows, again of ordinary prose, with nothing special in it at all, so that a
line in the middle of the file is a line of text and the cursor can be put there by the test.
It goes on for a while longer so that the paragraph has several lines and some interword glue.

Third and last, a paragraph ends the page, and the document, with a few more words of the same
kind as the ones above, to give the page a little more weight before the end is reached.
\end{document}
`;
/** `plain-lua`, `plain-pdf`: a plain TeX document of a few pages, under plain LuaTeX or plain pdfTeX. */
const PLAIN_WORDS = [
  'Typing in a plain document means that every key is followed by a run from the checkpoint before it',
  'Words fill the lines of a paragraph so that the line breaks and the glue between them are real ones',
  'Another sentence follows with nothing special in it at all and then the paragraph goes on for a while',
  'Paragraphs of ordinary prose make the pages and a few of them together fill each page of the document',
];
const plainDoc = (engine: 'luatex' | 'pdftex'): string =>
  `% !TeX program = ${engine}\n\\centerline{\\bf A plain document}\\medskip\n` +
  Array.from({ length: 36 }, (_, i) => `${PLAIN_WORDS.map((_, k) => PLAIN_WORDS[(i + k) % PLAIN_WORDS.length]).join('.\n')}.\n`).join('\n') +
  '\\bye\n';
const KEYS = Number(process.argv[3] ?? 120);
const GAP = Number(process.argv[4] ?? 300);

interface Trace {
  d: 'recv' | 'send';
  c: number;
  at: number;
  type: string;
  versions?: Array<[string, number]> | Record<string, number>;
  index?: number;
  epoch?: number;
}

interface Metric {
  index: number;
  epoch: number;
  arrivedAt: number;
  postedAt: number;
  gotAt?: number;
  swappedAt?: number;
  frameAt?: number;
}

const pct = (xs: number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] ?? NaN;
};
const r1 = (x: number): number => Math.round(x * 10) / 10;

async function main(): Promise<void> {
  const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-measure-')));
  const userData = path.join(tmp, 'user-data');
  const project = path.join(tmp, which);
  const source = which === 'book' ? 'corpus/.cache/book-300' : which === 'fontspec' ? 'corpus/fontspec' : 'corpus/article';
  if (which === 'one' || which === 'plain-lua' || which === 'plain-pdf') {
    await mkdir(project, { recursive: true });
    await writeFile(path.join(project, 'main.tex'), which === 'one' ? ONE_PAGE : plainDoc(which === 'plain-lua' ? 'luatex' : 'pdftex'));
  } else await cp(path.join(REPO, source), project, { recursive: true });
  if (which === 'article-lua') {
    const main = path.join(project, 'main.tex');
    await writeFile(main, '% !TeX program = lualatex\n' + (await readFile(main, 'utf8')));
  }
  if (which === 'article-xe') {
    const main = path.join(project, 'main.tex');
    const text = (await readFile(main, 'utf8')).replace(/^(\\documentclass.*)$/m, '$1\n\\usepackage{fontspec}');
    await writeFile(main, '% !TeX program = xelatex\n' + text);
  }
  const traceFile = path.join(tmp, 'core-trace.jsonl');
  const app = await App.launch({
    userData,
    mitm: false,
    warmFormats: true,
    env: { TEXFORGE_TRACE: traceFile },
    settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } },
  });
  const p = app.page;
  try {
    await p.evaluate(() => {
      const w = window as unknown as { __keys: Array<{ at: number; key: string }> };
      w.__keys = [];
      document.addEventListener('keydown', (e) => w.__keys.push({ at: performance.timeOrigin + e.timeStamp, key: e.key }), true);
    });
    const keepMetrics = (): Promise<void> =>
      p.evaluate(() => {
        // The viewer keeps its last few metrics only; keep every one (the same objects, whose
        // frame time is filled in after they are pushed).
        const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { metrics: unknown[] } }).texforgeViewer;
        const w = window as unknown as { __allMetrics?: unknown[] };
        if (w.__allMetrics) return;
        const all: unknown[] = [];
        w.__allMetrics = all;
        const push = v.metrics.push.bind(v.metrics);
        v.metrics.push = (...xs: unknown[]) => {
          all.push(...xs);
          return push(...xs);
        };
      });
    await app.path('open-folder', project);
    await app.clickMenu('open-folder');
    const settled = async (what: string, timeout = 300_000): Promise<void> =>
      waitUntil(what, async () => (await p.getByTestId('status-phase').getAttribute('data-phase')) === 'settled', timeout);
    await waitUntil('editor', async () => (await p.locator('[data-testid="editor-tab"][aria-selected="true"]').count()) > 0, 120_000);
    await settled('first typeset');
    const coreAfterOpen = await coreMemory(app);
    await keepMetrics();

    const viewerState = (): Promise<string> =>
      p.evaluate(() => {
        const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { visibleRange(): unknown; visibleRect(i: number): unknown; pageState(i: number): string; model: { page(i: number): { version: number; epoch: number } | undefined } } } }).texforgeViewer;
        const r = v.controller.visibleRange() as { first: number; last: number } | null;
        const out: string[] = [JSON.stringify(r)];
        if (r) for (let i = r.first; i <= r.last; i++) {
          const held = v.controller.model.page(i);
          const canv = [...document.querySelectorAll(`[data-testid="viewer-page"][data-index="${i}"] canvas`)].map((c) => (c as HTMLElement).dataset['version']);
          out.push(`page ${i} ${v.controller.pageState(i)}: held v${held?.version}@${held?.epoch}, canvases ${canv.join(',')}, visible ${JSON.stringify(v.controller.visibleRect(i))}`);
        }
        return out.join(' | ');
      });

    // Where to type: article, a paragraph on page 3; book, the middle of chapter 8; fontspec, a
    // paragraph on page 1.
    let file = which === 'book' ? 'chapters/ch08.tex' : 'main.tex';
    if (which === 'book') {
      await app.clickMenu('show-files');
      if (!(await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).isVisible())) await p.locator('[data-testid="folder-entry"][data-path="chapters"]').click();
      await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).click();
      await waitUntil('chapter shown', async () => (await p.locator('[data-testid="editor-tab"][aria-selected="true"]').getAttribute('data-file')) === file);
    }
    const text = (await readFile(path.join(project, file), 'utf8')).split('\n');
    const at = Number(process.env.MEASURE_AT ?? (which === 'fontspec' ? 0.3 : which === 'book' ? 0.5 : 0.45));
    const start = Math.floor(text.length * at);
    let line = start;
    while (line < text.length && !/^[A-Z][a-z]+ [a-z]/.test(text[line - 1] ?? '')) line++;
    const editor = p.getByTestId('editor-text');
    await editor.focus();
    await editor.evaluate((el, l) => {
      const ed = (el as unknown as { texforgeEditor: { select(a: number): void; pos(l: number, c: number): number } }).texforgeEditor;
      ed.select(ed.pos(l, 1));
    }, line);
    // the page that holds it, in view
    await app.clickMenu('forward-search');
    await sleep(1500);
    console.log(`typing in ${file} at line ${line}: ${JSON.stringify((text[line - 1] ?? '').slice(0, 60))}`);

    // Typing and deleting in turn: a phrase of 24 characters, then 24 deletes, so that the text
    // typed stays on the page in view (forward search is by line, so the preview follows a long
    // source line only to the page where it starts).
    const phrases = ['the quick brown fox runs', ' over the lazy dog again', ' and then once more for ', 'luck and a little extra '];
    const keys: string[] = [];
    for (let c = 0; keys.length < KEYS; c++) {
      const ph = phrases[c % phrases.length]!;
      for (const ch of ph) keys.push(ch);
      for (let i = 0; i < ph.length; i++) keys.push('Backspace');
    }
    keys.length = KEYS;

    // two warm-up keys
    for (const k of ['a', 'Backspace']) {
      await p.keyboard.press(k);
      await sleep(GAP * 2);
    }
    await settled('warm-up');
    const logStart = await app.logLength();
    const keyStart = await p.evaluate(() => (window as unknown as { __keys: unknown[] }).__keys.length);
    const metricStart = await p.evaluate(() => ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { metrics: unknown[] } }).texforgeViewer.metrics.length);
    void metricStart;
    let n = 0;
    for (const k of keys) {
      await p.keyboard.press(k === ' ' ? 'Space' : k);
      await sleep(GAP);
      if (process.env.MEASURE_DEBUG && ++n % 20 === 0) console.log(`  after ${n} keys: ${await viewerState()}`);
    }
    await settled('after typing');
    if (process.env.MEASURE_DEBUG) {
      console.log(
        `  viewer state: ${await viewerState()}`,
      );
    }
    const results = await latencyOf(app, logStart, keyStart, traceFile, file);
    const unchangedTyping = unchanged;

    // New glyphs: characters the document does not print yet, in a font it uses (cmr), and a
    // font it does not use yet (sans serif bold, \textsf{\textbf{…}} is typed before it).
    const glyphRuns: Array<{ what: string; keys: string[] }> = [
      { what: 'new glyph in a font already used (@)', keys: ['@'] },
      { what: 'new glyph in a font already used (+)', keys: ['+'] },
      { what: 'new glyph in a font already used (*)', keys: ['*'] },
    ];
    const glyphResults: Array<{ what: string; ms: number | null; viewerMs?: number; rasterMs?: number; purged?: boolean }> = [];
    // and a font the document does not use yet: \textsf{Q} arrives as one change (pasted; the
    // time is from the paste, as there is no keydown).
    glyphRuns.push({ what: 'a font not used before (\\textsf{Q}, pasted)', keys: ['paste:\\textsf{Q}'] });
    for (const g of glyphRuns) {
      const before = await app.logLength();
      const kb = await p.evaluate(() => (window as unknown as { __keys: unknown[] }).__keys.length);
      for (const k of g.keys) {
        if (k.startsWith('paste:')) {
          await p.evaluate(() => (window as unknown as { __keys: Array<{ at: number; key: string }> }).__keys.push({ at: performance.timeOrigin + performance.now(), key: 'paste' }));
          await p.keyboard.insertText(k.slice(6));
        } else await p.keyboard.press(k);
      }
      await sleep(1500);
      await settled(g.what);
      const last = (await latencyOf(app, before, kb, traceFile, file)).at(-1);
      glyphResults.push({ what: g.what, ms: last ? r1(last.total) : null, viewerMs: last ? r1(last.viewer) : undefined, rasterMs: last?.v.raster !== undefined ? r1(last.v.raster) : undefined, purged: last?.v.purged });
    }

    const ok = results.filter((x) => Number.isFinite(x.total));
    const inserts = ok.filter((x) => x.key !== 'Backspace').map((x) => x.total);
    const deletes = ok.filter((x) => x.key === 'Backspace').map((x) => x.total);
    const parts = ['editor', 'toCore', 'session', 'back', 'viewer', 'total'] as const;
    const summary: Record<string, { p50: number; p95: number; worst: number }> = {};
    for (const part of parts) {
      const xs = ok.map((x) => x[part]).filter((v) => Number.isFinite(v));
      summary[part] = { p50: r1(pct(xs, 50)), p95: r1(pct(xs, 95)), worst: r1(Math.max(...xs)) };
    }
    const viewerParts = ['receive', 'raster', 'swap', 'frame'] as const;
    const vsum: Record<string, { p50: number; p95: number }> = {};
    for (const part of viewerParts) {
      const xs = ok.map((x) => x.v[part]).filter((v): v is number => v !== undefined && Number.isFinite(v));
      vsum[part] = { p50: r1(pct(xs, 50)), p95: r1(pct(xs, 95)) };
    }
    const report = {
      document: which,
      file,
      line,
      keys: KEYS,
      gapMs: GAP,
      measured: ok.length,
      unmatched: results.length - ok.length,
      unchangedOnScreen: unchangedTyping,
      summary,
      inserts: { n: inserts.length, p50: r1(pct(inserts, 50)), p95: r1(pct(inserts, 95)), worst: r1(Math.max(...inserts)) },
      deletes: { n: deletes.length, p50: r1(pct(deletes, 50)), p95: r1(pct(deletes, 95)), worst: r1(Math.max(...deletes)) },
      viewer: vsum,
      glyphs: glyphResults,
      // The core's working set in MB (Electron's app metrics): after the first typeset, at the end, and its peak.
      coreMB: { afterOpen: coreAfterOpen.now, end: (await coreMemory(app)).now, peak: (await coreMemory(app)).peak },
      load: os.loadavg().map(r1),
      cpus: os.cpus().length,
    };
    console.log(JSON.stringify(report, null, 1));
  } finally {
    await app.close();
    // Keep the formats built here for the next run, if a cache was named but is empty.
    const warm = process.env.TEXFORGE_E2E_FORMATS;
    if (warm && !existsSync(warm)) await cp(path.join(userData, 'texmf-var', 'formats'), warm, { recursive: true }).catch(() => undefined);
    if (process.env.MEASURE_KEEP) await cp(traceFile, process.env.MEASURE_KEEP).catch(() => undefined);
    await rm(tmp, { recursive: true, force: true });
  }
}

async function coreMemory(app: App): Promise<{ now: number; peak: number }> {
  const m = (await app.metrics()).find((x) => x.name === 'TeXforge Core');
  return { now: m ? Math.round(m.workingSetKB / 1024) : NaN, peak: m ? Math.round(m.peakKB / 1024) : NaN };
}

interface Latency {
  key: string;
  editor: number;
  toCore: number;
  session: number;
  back: number;
  viewer: number;
  total: number;
  v: { receive?: number; raster?: number; swap?: number; frame?: number; purged?: boolean };
}

async function latencyOf(app: App, logFrom: number, keyFrom: number, traceFile: string, file: string): Promise<Latency[]> {
  await sleep(500); // the core flushes its trace every 200 ms
  const p = app.page;
  const log: Recorded[] = await app.log(logFrom);
  const keys: Array<{ at: number; key: string }> = await p.evaluate((f) => (window as unknown as { __keys: Array<{ at: number; key: string }> }).__keys.slice(f), keyFrom);
  const { metrics, origin } = await p.evaluate(() => {
    return { metrics: (window as unknown as { __allMetrics: Metric[] }).__allMetrics, origin: performance.timeOrigin };
  });
  const trace: Trace[] = (await readFile(traceFile, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Trace);
  const out: Latency[] = [];
  const files = log.filter((r) => r.dir === 'out' && r.type === 'files');
  const pages = log.filter((r) => r.dir === 'in' && r.type === 'page');
  for (const k of keys) {
    const sent = files.find((r) => r.at >= k.at - 1);
    if (!sent) continue;
    const change = (sent.m.changes as Array<{ file: string; version: number }>).find((c) => c.file === file);
    if (!change) continue;
    const v = change.version;
    const recv = trace.find((t) => t.d === 'recv' && t.type === 'files' && (t.versions as Array<[string, number]>).some(([f, n]) => f === file && n === v));
    // The first new pixels: of the pages typeset from this version (or a later one), the one
    // whose frame came first (usually the edited page; the next one if the preview followed the
    // cursor there).
    // Pages typeset from exactly this version; if there are some but none was drawn, the key
    // changed nothing on screen (a second space, say): no new pixels to wait for.
    const exact = pages.filter((r) => r.at >= sent.at && (r.m.versions as Record<string, number>)[file] === v);
    if (exact.length > 0 && !exact.some((r) => metrics.some((x) => x.index === r.m.index && x.epoch === r.m.epoch))) {
      unchanged++;
      if (process.env.MEASURE_DEBUG) unchangedAt.push(v);
      if (process.env.MEASURE_DEBUG && unchanged <= 2) console.log(`  unchanged key ${JSON.stringify(k.key)} v${v}: exact pages ${exact.map((r) => `${r.m.index}@${r.m.epoch}`).join(' ')}; later metrics ${metrics.filter((x) => x.arrivedAt >= sent.at && x.arrivedAt < sent.at + 700).map((x) => `${x.index}@${x.epoch}+${(x.arrivedAt - sent.at).toFixed(0)}`).join(' ')}`);
      continue;
    }
    let best: { metric: Metric; pageIn: Recorded } | null = null;
    for (const r of pages) {
      if (r.at < sent.at || ((r.m.versions as Record<string, number>)[file] ?? 0) < v) continue;
      const m = metrics.find((x) => x.index === r.m.index && x.epoch === r.m.epoch && x.frameAt !== undefined);
      if (m && (!best || m.frameAt! < best.metric.frameAt!)) best = { metric: m, pageIn: r };
      if (best && r.at > best.metric.frameAt! + 1) break;
    }
    const pageIn = best?.pageIn ?? pages.find((r) => r.at >= sent.at && ((r.m.versions as Record<string, number>)[file] ?? 0) >= v);
    const metric = best?.metric;
    const pageSent = pageIn ? trace.find((t) => t.d === 'send' && t.type === 'page' && t.index === pageIn.m.index && t.epoch === pageIn.m.epoch) : undefined;
    if (!recv) missing.recv++;
    else if (!pageSent) missing.pageSent++;
    else if (!pageIn) missing.pageIn++;
    else if (!metric) {
      missing.metric++;
      if (process.env.MEASURE_DEBUG && missing.metric <= 6) {
        const near = pages.filter((r) => r.at >= sent.at && r.at < sent.at + 400).map((r) => `${r.m.index}@${r.m.epoch} v${(r.m.versions as Record<string, number>)[file]} +${(r.at - sent.at).toFixed(1)}${r.m.provisional ? ' prov' : ''}`);
        const abs = (t: number): number => (t > 1e12 ? t : origin + t);
        const ms = metrics.filter((x) => abs(x.arrivedAt) >= sent.at - 5 && abs(x.arrivedAt) < sent.at + 400).map((x) => `${x.index}@${x.epoch}${x.frameAt === undefined ? ' no-frame' : ''}`);
        console.log(`  all metrics: ${metrics.length}, last ${JSON.stringify(metrics.at(-1))}, sent at ${sent.at}`);
        const others = log.filter((r) => r.dir === 'in' && r.at >= sent.at && r.at < sent.at + 400 && r.type !== 'page').map((r) => `${r.type}${r.type === 'status' ? ':' + String(r.m.phase) : ''}`);
        console.log(`  key ${JSON.stringify(k.key)} v${v}: pages ${near.join(', ')} | metrics ${ms.join(', ')} | ${others.join(' ')}`);
      }
    }
    const t5 = metric?.frameAt !== undefined ? (metric.frameAt > 1e12 ? metric.frameAt : origin + metric.frameAt) : NaN;
    if (process.env.MEASURE_DEBUG && t5 - k.at > 120 && slowShown++ < 4) {
      const seen = log.filter((r) => r.at >= sent.at && r.at <= t5).map((r) => `${r.dir}:${r.type}${r.type === 'page' ? `#${r.m.index}@${r.m.epoch}` : r.type === 'status' ? `:${r.m.phase}` : r.type === 'resources' ? `(${(r.m.objects as unknown[]).length})` : ''}+${(r.at - k.at).toFixed(0)}`);
      const sends = trace.filter((t) => t.d === 'send' && t.at >= sent.at && t.at <= t5).map((t) => `${t.type}${t.type === 'page' ? `#${t.index}` : ''}+${(t.at - k.at).toFixed(0)}`);
      console.log(`  slow key ${JSON.stringify(k.key)} ${(t5 - k.at).toFixed(0)} ms, page ${metric?.index}@${metric?.epoch}: ${seen.join(' ')}\n    core sends: ${sends.join(' ')}\n    metric ${JSON.stringify(metric)}`);
    }
    out.push({
      key: k.key,
      editor: sent.at - k.at,
      toCore: recv ? recv.at - sent.at : NaN,
      session: recv && pageSent ? pageSent.at - recv.at : NaN,
      back: pageSent && pageIn ? pageIn.at - pageSent.at : NaN,
      viewer: pageIn ? t5 - pageIn.at : NaN,
      total: t5 - k.at,
      v: metric
        ? {
            receive: metric.postedAt - metric.arrivedAt,
            raster: metric.gotAt !== undefined ? metric.gotAt - metric.postedAt : undefined,
            swap: metric.swappedAt !== undefined && metric.gotAt !== undefined ? metric.swappedAt - metric.gotAt : undefined,
            frame: metric.frameAt !== undefined && metric.swappedAt !== undefined ? metric.frameAt - metric.swappedAt : undefined,
            purged: (metric as Metric & { timings?: { purged?: boolean } }).timings?.purged,
          }
        : {},
    });
  }
  if (Object.values(missing).some((n) => n > 0)) console.log(`unmatched: ${JSON.stringify(missing)}`);
  if (unchangedAt.length > 0) console.log(`  unchanged versions: ${unchangedAt.join(' ')}`);
  return out;
}

const missing = { recv: 0, pageSent: 0, pageIn: 0, metric: 0 };
let unchanged = 0;
let slowShown = 0;
const unchangedAt: number[] = [];

await main();
