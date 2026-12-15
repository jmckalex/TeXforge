/**
 * The thumbnails strip's cost to the keystroke path (handover/project-tools.md), and Find in
 * Project's time, on the 300-page book (corpus/.cache/book-300), in the real application.
 *
 * For each key typed: from its keydown to the frame that presents the visible page's new bitmap
 * (the viewer's own metrics), with the strip closed and then open, at two gaps between keys: one
 * shorter than the strip's idle wait (it draws nothing while the user types) and one longer (it
 * redraws the changed page's thumbnail between keys, so a key may arrive while one is drawn).
 *
 *   node packages/app/test/measure/thumbnails.ts [keys=60] [gaps-ms=300,700]
 *
 * The app must be built. TEXFORGE_E2E_FORMATS, if set, names a format cache to start from.
 */

import { cp, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { App, REPO, sleep, waitUntil } from '../smoke/harness.ts';

const KEYS = Number(process.argv[2] ?? 60);
const GAPS = (process.argv[3] ?? '300,700').split(',').map(Number);

interface Metric {
  index: number;
  arrivedAt: number;
  frameAt?: number;
}

const pct = (xs: number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] ?? NaN;
};
const r1 = (x: number): number => Math.round(x * 10) / 10;

async function main(): Promise<void> {
  const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-thumbs-')));
  const userData = path.join(tmp, 'user-data');
  const project = path.join(tmp, 'book');
  await cp(path.join(REPO, 'corpus/.cache/book-300'), project, { recursive: true });
  const app = await App.launch({ userData, mitm: false, warmFormats: true, settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } } });
  const p = app.page;
  const report: Record<string, unknown> = { cpus: os.cpus().length };
  try {
    await p.evaluate(() => {
      const w = window as unknown as { __keys: Array<{ at: number; key: string }> };
      w.__keys = [];
      document.addEventListener('keydown', (e) => w.__keys.push({ at: performance.timeOrigin + e.timeStamp, key: e.key }), true);
    });
    await app.path('open-folder', project);
    await app.clickMenu('open-folder');
    const settled = (what: string, timeout = 300_000): Promise<void> =>
      waitUntil(what, async () => (await p.getByTestId('status-phase').getAttribute('data-phase')) === 'settled', timeout);
    await waitUntil('editor', async () => (await p.locator('[data-testid="editor-tab"][aria-selected="true"]').count()) > 0, 120_000);
    await settled('first typeset');
    const pages = await p.getByTestId('viewer').evaluate((el) => (el as unknown as { texforgeViewer: { controller: { layout: { count: number } } } }).texforgeViewer.controller.layout.count);
    report.pages = pages;

    // Find in Project over the book (13 files): a common word and a rare one, three times each
    await app.clickMenu('cmd:find.in-project');
    const query = p.getByTestId('find-query');
    await query.waitFor({ state: 'visible' });
    const searches: Record<string, { matches: number; files: number; mainMs: number[]; roundTripMs: number[] }> = {};
    for (const q of ['the', 'Lemma', 'zzzzqx']) {
      const s = { matches: 0, files: 0, mainMs: [] as number[], roundTripMs: [] as number[] };
      for (let k = 0; k < 3; k++) {
        const r = await p.getByTestId('find-panel').evaluate(async (el, text) => {
          const t = (el as unknown as { texforgeTools: { find: { search(): Promise<{ matches: number; files: Array<{ matches: unknown[] }>; ms: number } | null> } } }).texforgeTools;
          (document.querySelector('[data-testid=find-query]') as HTMLInputElement).value = text;
          const t0 = performance.now();
          const res = await t.find.search();
          return { ms: res?.ms ?? NaN, rt: performance.now() - t0, matches: res?.matches ?? 0, files: res?.files.filter((f) => f.matches.length > 0).length ?? 0 };
        }, q);
        s.matches = r.matches;
        s.files = r.files;
        s.mainMs.push(r1(r.ms));
        s.roundTripMs.push(r1(r.rt));
      }
      searches[q] = s;
    }
    report.search = searches;

    // where to type: the middle of chapter 8, its page in view
    const file = 'chapters/ch08.tex';
    await app.path('open-file', path.join(project, file));
    await app.clickMenu('open-file');
    await waitUntil('chapter shown', async () => (await p.locator('[data-testid="editor-tab"][aria-selected="true"]').getAttribute('data-file')) === file);
    const text = (await readFile(path.join(project, file), 'utf8')).split('\n');
    let line = Math.floor(text.length * 0.5);
    while (line < text.length && !/^[A-Z][a-z]+ [a-z]/.test(text[line - 1] ?? '')) line++;
    const editor = p.getByTestId('editor-text');
    await editor.focus();
    await editor.evaluate((el, l) => {
      const ed = (el as unknown as { texforgeEditor: { select(a: number): void; pos(l: number, c: number): number } }).texforgeEditor;
      ed.select(ed.pos(l, 1));
    }, line);
    await app.clickMenu('forward-search');
    await sleep(1500);

    await p.evaluate(() => {
      const v = (document.querySelector('[data-testid=viewer]') as unknown as { texforgeViewer: { metrics: Metric[] } }).texforgeViewer;
      const w = window as unknown as { __allMetrics?: Metric[] };
      const all: Metric[] = [];
      w.__allMetrics = all;
      const push = v.metrics.push.bind(v.metrics);
      v.metrics.push = (...xs: Metric[]) => {
        all.push(...xs);
        return push(...xs);
      };
    });

    const phrase = 'the quick brown fox runs';
    const keysOf = (n: number): string[] => {
      const out: string[] = [];
      while (out.length < n) {
        for (const ch of phrase) out.push(ch);
        for (let i = 0; i < phrase.length; i++) out.push('Backspace');
      }
      return out.slice(0, n);
    };

    const strip = (on: boolean): Promise<void> =>
      p.getByTestId('viewer').evaluate((el, want) => {
        const s = (el as unknown as { texforgeThumbnails: { visible: boolean; setVisible(v: boolean): void } }).texforgeThumbnails;
        s.setVisible(want);
      }, on);
    const thumbsDrawn = (): Promise<number> => p.getByTestId('viewer').evaluate((el) => (el as unknown as { texforgeThumbnails: { drawnCount: number } }).texforgeThumbnails.drawnCount);

    const runs: Record<string, unknown> = {};
    for (const gap of GAPS) {
      for (const open of [false, true]) {
        await strip(open);
        await sleep(open ? 3000 : 500); // the strip's first drawings done
        await editor.focus();
        await p.keyboard.press('a');
        await sleep(gap);
        await p.keyboard.press('Backspace');
        await settled('before the run');
        await sleep(500);
        const drawnBefore = await thumbsDrawn();
        const keyFrom = await p.evaluate(() => (window as unknown as { __keys: unknown[] }).__keys.length);
        for (const k of keysOf(KEYS)) {
          await p.keyboard.press(k === ' ' ? 'Space' : k);
          await sleep(gap);
        }
        await settled('after the run');
        await sleep(800);
        const { keys, metrics, origin } = await p.evaluate((f) => {
          const w = window as unknown as { __keys: Array<{ at: number }>; __allMetrics: Metric[] };
          return { keys: w.__keys.slice(f), metrics: w.__allMetrics.slice(), origin: performance.timeOrigin };
        }, keyFrom);
        const abs = (t: number): number => (t > 1e12 ? t : origin + t);
        const lat: number[] = [];
        for (let i = 0; i < keys.length; i++) {
          const t0 = keys[i]!.at;
          const t1 = keys[i + 1]?.at ?? Infinity;
          const m = metrics.filter((x) => x.frameAt !== undefined && abs(x.arrivedAt) >= t0 && abs(x.arrivedAt) < t1).sort((a, b) => abs(a.frameAt!) - abs(b.frameAt!))[0];
          if (m) lat.push(abs(m.frameAt!) - t0);
        }
        runs[`gap ${gap} ms, strip ${open ? 'open' : 'closed'}`] = {
          keys: keys.length,
          measured: lat.length,
          p50: r1(pct(lat, 50)),
          p95: r1(pct(lat, 95)),
          worst: r1(Math.max(...lat)),
          thumbnailsDrawnDuringRun: (await thumbsDrawn()) - drawnBefore,
        };
        console.log(JSON.stringify(runs[`gap ${gap} ms, strip ${open ? 'open' : 'closed'}`]));
      }
    }
    report.keystrokeToPaint = runs;
    report.load = os.loadavg().map(r1);
    console.log(JSON.stringify(report, null, 1));
  } finally {
    await app.close();
    await rm(tmp, { recursive: true, force: true });
  }
}

await main();
