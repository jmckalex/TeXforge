/**
 * The table of handover/perf-app.md: one row per document and kind of typing, over the scenarios
 * of that kind that run.ts recorded.
 *   node test/perf/aggregate.ts [doc ...]
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { analyse } from './analyze.ts';
import { PERF_DIR } from './paths.ts';

const RUNS = path.join(PERF_DIR, process.env.PERF_RUNS ?? 'runs');
type Any = Record<string, any>;
const pct = (xs: number[], p: number): number => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]! : NaN;
};
const r = (x: number): string => (Number.isFinite(x) ? String(Math.round(x)) : '-');
const r1 = (x: number): string => (Number.isFinite(x) ? (Math.round(x * 10) / 10).toString() : '-');
const groups: Record<string, string[]> = { steady: ['s25', 's50', 's90'], bursts: ['b25', 'b50', 'b90'], jump: ['jump'], rerun: ['rerun'], soak: ['soak'] };
const rows: string[] = [];
rows.push(['doc', 'typing', 'keys', 'px p50', 'p95', 'max', 'edit-pass p50', 'rerun-pass p50 (n)', 'glyph p50/p95', 'app ms p50', 'pages/key (same%)', 'MB/key page+sync (same)', 'win dispatch ms/key', 'core post ms/key', 'dedup ms/key (markers)', 'rasters/key Mpx', 'redundant', 'longtasks', 'dropped/s', 'cpu idle'].join(' | '));
for (const doc of process.argv.slice(2).length ? process.argv.slice(2) : ['article', 'tikz', 'figures', 'book']) {
  for (const [g, names] of Object.entries(groups)) {
    const ss: Any[] = [];
    for (const n of names) {
      try {
        ss.push(analyse(JSON.parse(await readFile(path.join(RUNS, doc, `${n}.json`), 'utf8'))));
      } catch {
        // not recorded
      }
    }
    if (ss.length === 0) continue;
    const keys = ss.flatMap((s) => s.perKey);
    const px = keys.map((k) => k.pixel);
    const app = keys.map((k) => (k.hop ?? 0) + (k.dispatch ?? 0) + (k.toWorker ?? 0) + (k.workerQueue ?? 0) + (k.load ?? 0) + (k.draw ?? 0) + (k.bitmap ?? 0) + (k.back ?? 0) + (k.swap ?? 0) + (k.frame ?? 0) + (k.editor ?? 0) + (k.toCore ?? 0));
    const nk = keys.length;
    const tot = (f: (s: Any) => number) => ss.reduce((a, s) => a + f(s) * s.keys, 0) / nk;
    const pageN = tot((s) => s.pages.perKey);
    const samePct = ss.reduce((a, s) => a + s.pages.samePct * s.pages.perKey * s.keys, 0) / (pageN * nk || 1);
    const mb = tot((s) => s.pages.MBperKey + s.syncs.MBperKey);
    const mbSame = tot((s) => s.pages.sameMBperKey + s.syncs.sameMBperKey);
    const disp = tot((s) => s.allMsgs.dispatchMsPerKey);
    const post = tot((s) => s.pages.postMsPerKey + s.syncs.postMsPerKey);
    const dd = tot((s) => s.dedup?.msPerKey ?? 0);
    const markers = tot((s) => s.dedup?.markersPerKey ?? 0);
    const ras = tot((s) => s.rasters.perKey);
    const mpx = tot((s) => s.rasters.MpxPerKey);
    const red = ss.reduce((a, s) => a + s.rasters.sameVersionAgain + s.rasters.sameContentAgain, 0);
    const rast = ss.reduce((a, s) => a + s.rasters.perKey * s.keys, 0);
    const lt = ss.reduce((a, s) => a + s.longtasks.n, 0);
    const ltMax = Math.max(...ss.map((s) => s.longtasks.max));
    const dps = ss.reduce((a, s) => a + s.frames.droppedPerSec, 0) / ss.length;
    const byPass = (ph: string) => keys.filter((k) => k.pass === ph).map((k) => k.pixel);
    const idle = ss.map((s) => /idle=([\d.]+)/.exec(s.cpu)?.[1]).filter(Boolean).map(Number);
    rows.push([doc, g, nk, r(pct(px, 50)), r(pct(px, 95)), r(pct(px, 100)), r(pct(byPass('typesetting'), 50)), `${r(pct(byPass('settling'), 50))} (${byPass('settling').length})`, `${r1(pct(keys.map((k) => k.glyph), 50))}/${r1(pct(keys.map((k) => k.glyph), 95))}`, r1(pct(app, 50)), `${r1(pageN)} (${r(samePct)}%)`, `${r1(mb)} (${r1(mbSame)})`, r1(disp), r1(post), `${Math.round(dd * 100) / 100} (${r1(markers)})`, `${r1(ras)} / ${r1(mpx)}`, `${red}/${Math.round(rast)}`, `${lt} (max ${ltMax})`, r1(dps), `${Math.min(...idle)}–${Math.max(...idle)}%`].join(' | '));
  }
}
console.log(rows.join('\n'));
