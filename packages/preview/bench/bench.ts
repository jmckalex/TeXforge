/**
 * M7a's renderer benchmark (docs/13-milestones.md, docs/08-preview.md §2, §8).
 *
 *   node --expose-gc packages/preview/bench/bench.ts [--iterations 40] [--warmup 5] [--doc text] [--json <file>]
 *
 * For a text page, a mathematics page and a TikZ/pgfplots page, at 2× (144 dpi) and at 220 dpi,
 * and for each feeding strategy (fresh, incremental, live), measures:
 *
 *   first      a page never seen: build and open the document, draw the viewport;
 *   keystroke  the page's content stream changes (the variant build: same fonts, new content):
 *              bring MuPDF up to date and draw the viewport. Alternates between the two
 *              versions, so every iteration is a real change;
 *   new page   another page of the same document, never drawn by this rasteriser, after the
 *              keystroke page was drawn: what scrolling to the next page costs;
 *
 * and, in the keystroke case, how the visible part is drawn: as one viewport-sized pixmap, as
 * the 512-pixel tiles that cover it (each tile interpreting the page again, or all drawn from one
 * display list), or the whole page. Pixels are copied out of wasm memory into a buffer that is
 * reused; one row ('viewport, new array') copies into a new array every time, as a naive worker
 * would, to show what the garbage collector then adds.
 *
 * The viewport is a laptop's: 1400 × 1000 device pixels, centred on the page (clipped to the
 * page's width at 2×). Every measurement is repeated; the median and the best are reported,
 * because the machine is shared. With --expose-gc, the heap is collected before each
 * measurement (never inside one), so that one measurement's garbage is not charged to the next.
 *
 * Node-only.
 */
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import * as mupdf from 'mupdf';
import { assemblePage } from '../src/assemble/assemble.ts';
import { splitPdf, type SplitResult } from '../src/assemble/split.ts';
import { drawTile, pageTile } from '../src/raster/draw.ts';
import { MupdfRasteriser } from '../src/raster/rasteriser.ts';
import type { Strategy, Tile } from '../src/raster/types.ts';
import { BUILD_DIR, buildDocs, readDoc } from './build-docs.ts';

// ---------------------------------------------------------------- arguments

const argv = process.argv.slice(2);
const arg = (name: string, dflt: string): string => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1]! : dflt;
};
const ITER = Number(arg('iterations', '40'));
const WARMUP = Number(arg('warmup', '5'));
const ONLY_DOC = arg('doc', '');
const JSON_OUT = arg('json', join(BUILD_DIR, 'bench-results.json'));

const DOCS = ['text', 'math', 'tikz'].filter((d) => !ONLY_DOC || d === ONLY_DOC);
const SCALES: Array<[string, number]> = [
  ['2x (144 dpi)', 2],
  ['220 dpi', 220 / 72],
];
const STRATEGIES: Strategy[] = ['fresh', 'incremental', 'live'];
const VIEW_W = 1400;
const VIEW_H = 1000;
const TILE = 512;

mupdf.setLog({ warning: () => {}, error: () => {} });

// ---------------------------------------------------------------- statistics

interface Stat {
  median: number;
  best: number;
  p90: number;
  n: number;
}
function stat(xs: number[]): Stat {
  const s = xs.slice().sort((a, b) => a - b);
  const q = (f: number): number => s[Math.min(s.length - 1, Math.floor(f * (s.length - 1) + 0.5))]!;
  return { median: q(0.5), best: s[0]!, p90: q(0.9), n: s.length };
}
const fmt = (s: Stat): string => `${s.median.toFixed(2)} / ${s.best.toFixed(2)}`;

// ---------------------------------------------------------------- geometry

function viewport(page: Tile): Tile {
  const width = Math.min(VIEW_W, page.width);
  const height = Math.min(VIEW_H, page.height);
  return { x: page.x + Math.floor((page.width - width) / 2), y: page.y + Math.floor((page.height - height) / 2), width, height };
}

function tilesCovering(v: Tile, page: Tile): Tile[] {
  const out: Tile[] = [];
  const x0 = Math.floor((v.x - page.x) / TILE), x1 = Math.floor((v.x + v.width - 1 - page.x) / TILE);
  const y0 = Math.floor((v.y - page.y) / TILE), y1 = Math.floor((v.y + v.height - 1 - page.y) / TILE);
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const x = page.x + tx * TILE, y = page.y + ty * TILE;
      out.push({ x, y, width: Math.min(TILE, page.x + page.width - x), height: Math.min(TILE, page.y + page.height - y) });
    }
  }
  return out;
}

// ---------------------------------------------------------------- the measurements

type RenderMode = 'viewport' | 'viewport, new array' | 'tiles' | 'tiles+list' | 'page';
const MODES: RenderMode[] = ['viewport', 'viewport, new array', 'tiles', 'tiles+list', 'page'];

/** Destination buffers, reused across iterations: one per tile slot, one for the viewport, one for the page. */
class Pool {
  readonly #bufs = new Map<string, Uint8ClampedArray>();
  get(slot: string, t: Tile): Uint8ClampedArray {
    const n = t.width * t.height * 4;
    let b = this.#bufs.get(slot);
    if (!b || b.length < n) {
      b = new Uint8ClampedArray(n);
      this.#bufs.set(slot, b);
    }
    return b;
  }
}

interface Case {
  doc: string;
  pageIndex: number;
  scaleLabel: string;
  scale: number;
  A: SplitResult;
  V: SplitResult;
}

interface Row {
  doc: string;
  page: number;
  scale: string;
  strategy: Strategy;
  measure: string;
  mode?: RenderMode;
  ms: Stat;
  parts?: Record<string, Stat>;
  note?: string;
}
const rows: Row[] = [];

function now(): number {
  return performance.now();
}

/** Collects garbage between measurements, if node was started with --expose-gc. */
function settle(): void {
  (globalThis as { gc?: () => void }).gc?.();
}

/** Draws the visible part in one of the modes; returns the number of pixels drawn. */
function drawVisible(r: MupdfRasteriser, index: number, mode: RenderMode, v: Tile, tiles: Tile[], page: Tile, scale: number, pool: Pool): number {
  switch (mode) {
    case 'viewport':
      r.renderNow(index, v, scale, pool.get('v', v));
      return v.width * v.height;
    case 'viewport, new array':
      r.renderNow(index, v, scale);
      return v.width * v.height;
    case 'tiles':
    case 'tiles+list': {
      let n = 0;
      tiles.forEach((t, k) => {
        r.renderNow(index, t, scale, pool.get(`t${k}`, t));
        n += t.width * t.height;
      });
      return n;
    }
    case 'page':
      r.renderNow(index, page, scale, pool.get('p', page));
      return page.width * page.height;
  }
}

function newRasteriser(c: Case, strategy: Strategy, displayList: boolean): MupdfRasteriser {
  const r = new MupdfRasteriser({ strategy, displayList });
  r.setResources(0, c.A.resources.objects);
  return r;
}

/** A page never seen: build, open, draw the viewport. A new rasteriser (and document) each time. */
function measureFirst(c: Case, strategy: Strategy): void {
  const build: number[] = [], open: number[] = [], draw: number[] = [], total: number[] = [];
  const pageA = c.A.pages[c.pageIndex]!;
  const pool = new Pool();
  for (let i = 0; i < WARMUP + ITER; i++) {
    const r = newRasteriser(c, strategy, false);
    r.setPage(c.pageIndex, pageA);
    const t0 = now();
    const mu = r.prepare(c.pageIndex);
    const t1 = now();
    const v = viewport(pageTile(mu, c.scale));
    r.renderNow(c.pageIndex, v, c.scale, pool.get('v', v));
    const t2 = now();
    if (i >= WARMUP) {
      build.push(r.feeder.last.assemble);
      open.push(r.feeder.last.open);
      draw.push(t2 - t1);
      total.push(t2 - t0);
    }
    r.dispose();
  }
  rows.push({
    doc: c.doc, page: c.pageIndex, scale: c.scaleLabel, strategy, measure: 'first', mode: 'viewport',
    ms: stat(total), parts: { assemble: stat(build), open: stat(open), draw: stat(draw) },
  });
}

/** The keystroke: the page's content stream changes, MuPDF is brought up to date, the visible part is drawn. */
function measureKeystroke(c: Case, strategy: Strategy, mode: RenderMode, reference: Map<string, Uint8ClampedArray>): void {
  // Every keystroke is a rollback and so a new epoch, with a new Page message (all the page's own
  // objects). The shared objects were written before the checkpoint and are not sent again; the
  // variant's are byte-identical to the original's (test/split.test.ts checks it).
  const r = newRasteriser(c, strategy, mode === 'tiles+list');
  const versions = [c.A.pages[c.pageIndex]!, c.V.pages[c.pageIndex]!];
  r.setPage(c.pageIndex, versions[0]!);
  const page = pageTile(r.prepare(c.pageIndex), c.scale);
  const v = viewport(page);
  const tiles = tilesCovering(v, page);
  const pool = new Pool();
  drawVisible(r, c.pageIndex, mode, v, tiles, page, c.scale, pool); // the page is on screen before the keystroke
  const build: number[] = [], open: number[] = [], draw: number[] = [], total: number[] = [];
  let written = 0, purges = 0, rebuilt = 0, pixels = 0;
  for (let i = 0; i < WARMUP + ITER; i++) {
    const next = { ...versions[(i + 1) % 2]!, epoch: i + 1 };
    const t0 = now();
    r.setPage(c.pageIndex, next);
    r.prepare(c.pageIndex);
    const t1 = now();
    pixels = drawVisible(r, c.pageIndex, mode, v, tiles, page, c.scale, pool);
    const t2 = now();
    if (i >= WARMUP) {
      build.push(r.feeder.last.assemble);
      open.push(r.feeder.last.open);
      draw.push(t2 - t1);
      total.push(t2 - t0);
      written += r.feeder.last.written;
      if (r.feeder.last.purged) purges++;
      if (r.feeder.last.rebuilt) rebuilt++;
    }
  }
  // Sanity: the document holds the right page version. Drawn directly, as the reference is (a
  // display list can differ from direct drawing in the last bits of shadings and images).
  const lastVersion = (WARMUP + ITER) % 2;
  r.displayList = false;
  const check = r.renderNow(c.pageIndex, v, c.scale).pixels;
  const ref = reference.get(`${c.scaleLabel}/${lastVersion}`)!;
  const ok = check.length === ref.length && check.every((x, k) => x === ref[k]);
  if (!ok) throw new Error(`${c.doc} ${strategy} ${mode}: keystroke drew the wrong pixels`);
  r.dispose();
  rows.push({
    doc: c.doc, page: c.pageIndex, scale: c.scaleLabel, strategy, measure: 'keystroke', mode,
    ms: stat(total), parts: { update: stat(build), open: stat(open), draw: stat(draw) },
    note: `${mode === 'tiles' || mode === 'tiles+list' ? `${tiles.length} tiles, ` : ''}${(pixels / 1e6).toFixed(2)} Mpx; ` +
      `${(written / ITER).toFixed(1)} objects written per keystroke${purges ? `, ${purges} purges` : ''}${rebuilt ? `, ${rebuilt} rebuilds` : ''}`,
  });
}

/** Another page of the same document, never drawn by this rasteriser, after the keystroke page was. */
function measureNewPage(c: Case, strategy: Strategy): void {
  const other = (c.pageIndex + 1) % c.A.pages.length;
  const build: number[] = [], open: number[] = [], draw: number[] = [], total: number[] = [];
  const pool = new Pool();
  let written = 0;
  for (let i = 0; i < WARMUP + ITER; i++) {
    const r = newRasteriser(c, strategy, false);
    r.setPage(c.pageIndex, c.A.pages[c.pageIndex]!);
    r.setPage(other, c.A.pages[other]!);
    const v0 = viewport(r.bounds(c.pageIndex, c.scale));
    r.renderNow(c.pageIndex, v0, c.scale, pool.get('v', v0));
    const t0 = now();
    const mu = r.prepare(other);
    const t1 = now();
    const v = viewport(pageTile(mu, c.scale));
    r.renderNow(other, v, c.scale, pool.get('v', v));
    const t2 = now();
    if (i >= WARMUP) {
      build.push(r.feeder.last.assemble);
      open.push(r.feeder.last.open);
      draw.push(t2 - t1);
      total.push(t2 - t0);
      written += r.feeder.last.written;
    }
    r.dispose();
  }
  rows.push({
    doc: c.doc, page: other, scale: c.scaleLabel, strategy, measure: 'new page', mode: 'viewport',
    ms: stat(total), parts: { assemble: stat(build), open: stat(open), draw: stat(draw) },
    note: `page ${other + 1}; ${(written / ITER).toFixed(1)} objects written`,
  });
}

/** Where the time goes for a page never seen (fresh document): assembling, opening, interpreting (with font loading), rasterising cold, rasterising warm. */
function measureColdBreakdown(c: Case): void {
  const parts: Record<string, number[]> = { assemble: [], open: [], 'interpret+fonts': [], 'raster (cold glyphs)': [], 'raster (warm)': [], 'interpret (warm)': [] };
  const pageA = c.A.pages[c.pageIndex]!;
  const shared = new Map(c.A.resources.objects.map((o) => [o.num, o]));
  for (let i = 0; i < WARMUP + ITER; i++) {
    const t0 = now();
    const asm = assemblePage(pageA.output, (n) => shared.get(n));
    const t1 = now();
    const doc = mupdf.Document.openDocument(asm.bytes, 'application/pdf');
    const page = doc.loadPage(0);
    const t2 = now();
    const list = page.toDisplayList(true);
    const t3 = now();
    const v = viewport(pageTile(page, c.scale));
    drawTile(list, v, c.scale);
    const t4 = now();
    drawTile(list, v, c.scale);
    const t5 = now();
    page.toDisplayList(true).destroy();
    const t6 = now();
    if (i >= WARMUP) {
      parts.assemble!.push(t1 - t0);
      parts.open!.push(t2 - t1);
      parts['interpret+fonts']!.push(t3 - t2);
      parts['raster (cold glyphs)']!.push(t4 - t3);
      parts['raster (warm)']!.push(t5 - t4);
      parts['interpret (warm)']!.push(t6 - t5);
    }
    list.destroy();
    page.destroy();
    doc.destroy();
  }
  const s: Record<string, Stat> = {};
  for (const [k, v] of Object.entries(parts)) s[k] = stat(v);
  rows.push({ doc: c.doc, page: c.pageIndex, scale: c.scaleLabel, strategy: 'fresh', measure: 'breakdown', mode: 'viewport', ms: s['raster (cold glyphs)']!, parts: s });
}

// ---------------------------------------------------------------- main

function keystrokePage(A: SplitResult, V: SplitResult): number {
  const eq = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
  for (let i = 0; i < A.pages.length; i++) {
    const a = A.pages[i]!.output.own, b = V.pages[i]!.output.own;
    if (a.length !== b.length || a.some((o, k) => !eq(o.bytes, b[k]!.bytes))) return i;
  }
  throw new Error('the variant changes no page');
}

function referenceRenders(c: Omit<Case, 'scale' | 'scaleLabel'>): Map<string, Uint8ClampedArray> {
  const out = new Map<string, Uint8ClampedArray>();
  for (const [label, scale] of SCALES) {
    for (const [v, name] of [[0, c.doc], [1, `${c.doc}-v`]] as const) {
      const doc = mupdf.Document.openDocument(readDoc(name), 'application/pdf');
      const p = doc.loadPage(c.pageIndex);
      out.set(`${label}/${v}`, drawTile(p, viewport(pageTile(p, scale)), scale).pixels);
      p.destroy();
      doc.destroy();
    }
  }
  return out;
}

function main(): void {
  buildDocs();
  const started = new Date();
  const load0 = os.loadavg();
  console.log(`# M7a renderer benchmark\n`);
  console.log(`${started.toISOString()}  ${os.cpus()[0]?.model ?? '?'} (${os.cpus().length} cores)  Node ${process.version}  mupdf ${'1.28.6'}`);
  const gcNote = (globalThis as { gc?: unknown }).gc ? 'heap collected before each measurement' : 'run with --expose-gc to collect the heap between measurements';
  console.log(`iterations ${ITER} after ${WARMUP} warm-up; ${gcNote}; load average at start ${load0.map((x) => x.toFixed(1)).join(' ')}\n`);

  for (const doc of DOCS) {
    const A = splitPdf(readDoc(doc));
    const V = splitPdf(readDoc(`${doc}-v`));
    const pageIndex = keystrokePage(A, V);
    const reference = referenceRenders({ doc, pageIndex, A, V });
    for (const [scaleLabel, scale] of SCALES) {
      const c: Case = { doc, pageIndex, scaleLabel, scale, A, V };
      process.stderr.write(`${doc} p${pageIndex} ${scaleLabel} …\n`);
      settle();
      measureColdBreakdown(c);
      for (const strategy of STRATEGIES) {
        settle();
        measureFirst(c, strategy);
        for (const mode of MODES) {
          settle();
          measureKeystroke(c, strategy, mode, reference);
        }
        settle();
        measureNewPage(c, strategy);
      }
    }
  }
  const load1 = os.loadavg();

  // ---- report
  const out: string[] = [];
  out.push(`Times in ms, "median / best" of ${ITER}.\n`);
  for (const doc of DOCS) {
    for (const [scaleLabel] of SCALES) {
      const rs = rows.filter((r) => r.doc === doc && r.scale === scaleLabel);
      if (rs.length === 0) continue;
      out.push(`## ${doc} (keystroke on page ${rs[0]!.page + 1}), ${scaleLabel}\n`);
      out.push('| strategy | measure | draw | total | update or assemble | open / load | draw only | notes |');
      out.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
      for (const r of rs) {
        if (r.measure === 'breakdown') continue;
        const p = r.parts!;
        const upd = p.update ?? p.assemble!;
        out.push(`| ${r.strategy} | ${r.measure} | ${r.mode} | **${fmt(r.ms)}** | ${fmt(upd)} | ${fmt(p.open!)} | ${fmt(p.draw!)} | ${r.note ?? ''} |`);
      }
      const b = rs.find((r) => r.measure === 'breakdown');
      if (b) {
        out.push('');
        out.push(`Fresh document, viewport, where the time goes: ${Object.entries(b.parts!).map(([k, s]) => `${k} ${fmt(s)}`).join('; ')}.`);
      }
      out.push('');
    }
  }
  // the gate
  const gateRows = rows.filter((r) => r.doc === 'text' && r.scale === SCALES[0]![0] && r.measure === 'keystroke');
  if (gateRows.length > 0) {
    out.push('## Gate: visible part of a text page at 2×, keystroke, ≤ 15 ms\n');
    for (const s of STRATEGIES) {
      for (const mode of ['viewport', 'viewport, new array', 'tiles', 'tiles+list'] as const) {
        const r = gateRows.find((x) => x.strategy === s && x.mode === mode);
        if (r) out.push(`- ${s}, ${mode}: median ${r.ms.median.toFixed(2)} ms, best ${r.ms.best.toFixed(2)} ms, p90 ${r.ms.p90.toFixed(2)} ms → ${r.ms.median <= 15 ? 'meets' : 'misses'} the target`);
      }
    }
    out.push('');
  }
  out.push(`Load average at end ${load1.map((x) => x.toFixed(1)).join(' ')}.`);
  console.log(out.join('\n'));
  writeFileSync(JSON_OUT, JSON.stringify({ started, machine: os.cpus()[0]?.model, cores: os.cpus().length, node: process.version, iterations: ITER, warmup: WARMUP, load: [load0, load1], rows }, null, 1));
  console.log(`\n(results also in ${JSON_OUT})`);
}

main();
