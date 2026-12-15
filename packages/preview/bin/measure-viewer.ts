/**
 * Gate 3 of M7: in the real renderer (hidden window, 2× device pixels), the time from a `Page`
 * message reaching the viewer to the frame that shows it, for a text page, a math page and a TikZ
 * page of the fixture document, with the breakdown of docs/13 (message to worker, assemble/mutate,
 * draw, transfer, present). Each edit is measured once; many edits per page; median, p95, best.
 *
 *   node packages/preview/bin/measure-viewer.ts [edits per page, default 100]
 *
 * Results: printed, and written to packages/preview/build/viewer-metrics.json.
 *
 * Clock: absolute milliseconds (performance.timeOrigin + performance.now()) in the window and in
 * the workers. The clock starts when the pane receives the message (after the shell has handed
 * it to the editor pane, which sees every message first) and stops when the frame that shows the
 * new bitmap has been produced (an animation-frame callback after the swap, then a message posted
 * from it: delivered once that frame's paint and commit are done). What the compositor and the
 * display add after that is outside what a page can observe.
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Metric } from '../src/viewer/controller.ts';
import { edit, launch, waitFor } from '../test/e2e/harness.ts';
import { previewDir } from './app-with-fixture.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare function viewer(): any;

const N = Number(process.argv[2] ?? 100);
const KINDS = [
  { kind: 'text', index: 3, cycle: 'base,-v' },
  { kind: 'math', index: 5, cycle: 'base,-math' },
  // The same page, but the edit uses a glyph the document did not: the font subsets change, the
  // live document's fonts are replaced and MuPDF's store is emptied. (With the engine's preview
  // back end fonts are written whole at first use, docs/04 §7.4, so this happens only when a font
  // is used for the first time, not at every keystroke.)
  { kind: 'math, new glyph', index: 5, cycle: 'base,-mathfont' },
  { kind: 'tikz', index: 8, cycle: 'base,-tikz' },
];

const STAGES = [
  ['ui', 'pane receives → page posted to worker', (m: Metric) => m.postedAt - m.arrivedAt],
  ['toWorker', 'posted → job starts in worker', (m: Metric) => m.timings!.startedAt - m.postedAt],
  ['mutate', 'objects into the live document, page loaded', (m: Metric) => m.timings!.loadedAt - m.timings!.startedAt],
  ['draw', 'MuPDF draws the region (+ createImageBitmap copy)', (m: Metric) => m.timings!.drawnAt - m.timings!.loadedAt],
  ['bitmap', 'ImageBitmap ready, posted', (m: Metric) => m.timings!.postedAt - m.timings!.drawnAt],
  ['transfer', 'worker → UI thread', (m: Metric) => m.gotAt! - m.timings!.postedAt],
  ['swap', 'UI: layers put on screen', (m: Metric) => m.swappedAt! - m.gotAt!],
  ['frame', 'swap → frame produced', (m: Metric) => m.frameAt! - m.swappedAt!],
  ['total', 'page message → frame produced', (m: Metric) => m.frameAt! - m.arrivedAt],
] as const;

function stats(xs: number[]): { median: number; p95: number; best: number; mean: number } {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number): number => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]!;
  return { median: q(0.5), p95: q(0.95), best: s[0]!, mean: s.reduce((a, b) => a + b, 0) / s.length };
}

const results: Record<string, unknown> = {};
for (const k of KINDS) {
  const L = await launch({ cycle: k.cycle });
  try {
    await L.page.evaluate((i) => viewer().controller.goTo(i, 0, 120, false), k.index);
    const idle = (): Promise<void> =>
      waitFor(L.page, 'idle', () => {
        const c = viewer().controller;
        const vis = c.visibleRange();
        if (!vis || c.pendingJobs() > 0) return false;
        for (let i = vis.first; i <= vis.last; i++) if (!c.visibleCoverage(i)?.covered) return false;
        return true;
      });
    await idle();
    const metrics: Metric[] = [];
    // Two edits to warm up (first drawing of the variant, JIT), not counted.
    for (let e = 0; e < N + 2; e++) {
      await L.page.evaluate((i) => {
        const w = window as unknown as { __n: number; __i: number };
        w.__n = viewer().metrics.length;
        w.__i = i;
      }, k.index);
      await edit(L.page);
      // (Other visible pages may change too: a shared object they use changed. The target page is measured.)
      const mine = (): Metric | undefined => {
        const w = window as unknown as { __n: number; __i: number };
        return (viewer().metrics as Metric[]).slice(w.__n).find((x) => x.index === w.__i && x.frameAt !== undefined);
      };
      await waitFor(L.page, 'the edit on screen', `(${mine.toString()})() !== undefined` as never, 15_000);
      const m = (await L.page.evaluate(`(${mine.toString()})()`)) as Metric;
      if (e >= 2) metrics.push(m);
      await idle();
      await new Promise((r) => setTimeout(r, 40));
    }
    const table: Record<string, ReturnType<typeof stats>> = {};
    for (const [name, , f] of STAGES) table[name] = stats(metrics.map(f));
    const purged = metrics.filter((m) => m.timings!.purged).length;
    const px = metrics[0]!.rect.width * metrics[0]!.rect.height;
    results[k.kind] = { index: k.index, edits: metrics.length, region: metrics[0]!.rect, scale: metrics[0]!.scale, purged, stages: table, raw: metrics };
    console.log(`\n${k.kind} page (index ${k.index}): ${metrics.length} edits, region ${metrics[0]!.rect.width}×${metrics[0]!.rect.height} px (${(px / 1e6).toFixed(2)} Mpx) at scale ${metrics[0]!.scale.toFixed(3)}, store purged in ${purged}`);
    console.log(`  ${'stage'.padEnd(9)} ${'median'.padStart(7)} ${'p95'.padStart(7)} ${'best'.padStart(7)}   ms`);
    for (const [name, what] of STAGES) {
      const s = table[name]!;
      console.log(`  ${name.padEnd(9)} ${s.median.toFixed(2).padStart(7)} ${s.p95.toFixed(2).padStart(7)} ${s.best.toFixed(2).padStart(7)}   ${what}`);
    }
  } finally {
    await L.close();
  }
}
const out = path.join(previewDir, 'build', 'viewer-metrics.json');
await writeFile(out, JSON.stringify({ when: new Date().toISOString(), edits: N, results }, null, 1));
console.log(`\nwritten ${path.relative(process.cwd(), out)}`);
