// Where one page's conversion goes, step by step: dvips's start-up and work, Ghostscript's
// start-up and work, and drawing the PDF (MuPDF, as the preview's workers draw it). Converts the
// page DVIs session.ts saved, in this thread, with the converter's own code (run.ts on WasmTools
// and the PDF step, as worker.ts sets them up).
//
//   node --no-warnings scripts/dvips-bench/split.ts <dvi dir> <project folder> [--runs 3]
//
// Start-up is measured on a blank page (no fonts, no specials): dvips's run on it is kpathsea
// reading the trees' ls-R, config.ps and the font map, and writing tex.pro; Ghostscript's is
// starting an interpreter and the pdfwrite device. A page's work is its time less that. The dvips
// instance is made ahead of time in the worker (texdist's pool), so it is given apart. When
// dvips.wasm has tf_dvips_prepare and tf_dvips_finish, pages run as the worker runs them, from the
// snapshot of dvips's start-up (texdist's PreparedTool; TEXFORGE_DVIPS_SNAPSHOT=0: fresh), and the
// start-up is then that run's (putting the snapshot back, and writing tex.pro); a fresh dvips's
// on the blank page is given beside it (dvipsStartFresh).
// Prints `RESULT {json}`.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as mupdf from 'mupdf';
import * as texdist from '@texforge/texdist';
import { developmentResources } from '@texforge/core';
import { openDistribution } from '../../packages/core/src/host/distribution.ts';
import { NodeDisk } from '../../packages/core/src/vfs/disk.ts';
import { diskView, DviPages, DVIPS_EPOCH, WasmGhostscript } from '../../packages/core/src/dvips/index.ts';
import type { PdfStep } from '../../packages/core/src/dvips/index.ts';
import { runDvipsJob } from '../../packages/core/src/dvips/run.ts';
import type { DvipsJob } from '../../packages/core/src/dvips/run.ts';

mupdf.setLog({ warning: () => {}, error: () => {} });
const argv = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1]! : d;
};
const dviDir = path.resolve(argv[0]!);
const project = path.resolve(argv[1]!);
const runs = Number(opt('runs', '3'));
const resources = developmentResources();
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : NaN;
};
const r1 = (x: number) => Math.round(x * 10) / 10;

const dist = await openDistribution({ resources, engine: 'pdftex' });
const tree = dist.tree;
const env = { ...tree.env, SOURCE_DATE_EPOCH: String(DVIPS_EPOCH), FORCE_SOURCE_DATE: '1' };
const tools = new texdist.WasmTools(resources.toolDir!, { env, poolSize: 2 });
await tools.prepare('dvips');
// pages' dvips as the worker runs it: from the snapshot of its start-up, when dvips.wasm can
const prepared = process.env.TEXFORGE_DVIPS_SNAPSHOT === '0' ? null : tools.prepared('dvips', JSON.stringify(tree.fingerprints));
if (prepared) await prepared.prepare();
const pdfStep: PdfStep = await WasmGhostscript.create(resources.ghostscriptDir!);
// The project at /p and at its host path, the trees at /t/<i>, any other host path as it is on
// disk (the session's view with outside reading allowed).
const inView = (p: string) => p === '/p' || p.startsWith('/p/') || p === '/t' || p.startsWith('/t/');
const view = diskView(new NodeDisk(project), tree.disks);
const host = <T>(p: string, f: (st: fs.Stats) => T): T | null => {
  try {
    return f(fs.statSync(p));
  } catch {
    return null;
  }
};
const world: texdist.ToolWorld = {
  read: (p) => (inView(p) ? view.read(p) : host(p, (st) => (st.isFile() ? new Uint8Array(fs.readFileSync(p)) : null))),
  kind: (p) => (inView(p) ? view.kind(p) : host(p, (st) => (st.isDirectory() ? 'dir' : st.isFile() ? 'file' : null))),
  list: (p) => (inView(p) ? view.list(p) : host(p, (st) => (st.isDirectory() ? fs.readdirSync(p) : null))),
  root: project,
};
const reads = { project: { at: project, files: world }, dirs: [...(tree.texLiveDirs ?? [])] };
const metafont = tree.metafontSource;

function convert(dvi: Uint8Array, page: number, fresh = false) {
  const job: DvipsJob = { kind: 'page', dvi, page, jobName: 'main' };
  if (!tools.ready('dvips')) throw new Error('no dvips instance ready');
  return runDvipsJob(job, tools, world, pdfStep, '/p', { ...(metafont ? { metafont } : {}), reads, prepared: fresh ? null : prepared });
}
/** Let the pool make its next instance between runs, as the worker's idle time does. */
const refill = () => tools.prepare('dvips');

// A blank page: the preamble, one page with nothing on it.
function blankDvi(): Uint8Array {
  const b: number[] = [247, 2, ...u32(25400000), ...u32(473628672), ...u32(1000), 0];
  b.push(139, ...new Array(40).fill(0), ...u32(0xffffffff), 140);
  const pages = new DviPages();
  pages.push(new Uint8Array(b));
  return pages.pageDvi(1);
}
function u32(n: number): number[] {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}

// dvips's instance, made as texdist's pool makes one.
async function instanceMs(): Promise<number> {
  const factory = ((await import(pathToFileURL(path.join(resources.toolDir!, 'dvips.mjs')).href)) as { default: (o: object) => Promise<unknown> }).default;
  const compiled = new WebAssembly.Module(fs.readFileSync(path.join(resources.toolDir!, 'dvips.wasm')));
  const xs: number[] = [];
  for (let i = 0; i < 7; i++) {
    const t = performance.now();
    await factory({
      noInitialRun: true,
      print: () => {},
      printErr: () => {},
      instantiateWasm: (imports: WebAssembly.Imports, receive: (i: WebAssembly.Instance, m: WebAssembly.Module) => void) => {
        const inst = new WebAssembly.Instance(compiled, imports);
        receive(inst, compiled);
        return inst.exports;
      },
    });
    xs.push(performance.now() - t);
  }
  return median(xs);
}

function draw(pdf: Uint8Array): number {
  const t = performance.now();
  const doc = mupdf.Document.openDocument(pdf, 'application/pdf');
  const p = doc.loadPage(0);
  const pix = p.toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, false);
  pix.getPixels();
  const ms = performance.now() - t;
  pix.destroy();
  p.destroy();
  doc.destroy();
  return ms;
}

// first a conversion to warm up (compilation, the trees' files in the OS's cache)
const blank = blankDvi();
convert(blank, 1);
await refill();
const startDvips: number[] = [];
const startPdf: number[] = [];
for (let i = 0; i < Math.max(5, runs); i++) {
  const o = convert(blank, 1);
  startDvips.push(o.ms.dvips);
  startPdf.push(o.ms.pdf);
  await refill();
}
const startFresh: number[] = [];
for (let i = 0; i < Math.max(5, runs); i++) {
  startFresh.push(convert(blank, 1, true).ms.dvips);
  await refill();
}
const fixed = { dvipsInstance: r1(await instanceMs()), dvipsStart: r1(median(startDvips)), dvipsStartFresh: r1(median(startFresh)), dvipsSnapshot: !!prepared, pdfStart: r1(median(startPdf)) };

const files = fs.readdirSync(dviDir).filter((f) => /^p\d+\.dvi$/.test(f)).sort();
const pages: Array<Record<string, number | string>> = [];
for (const f of files) {
  const n = Number(f.slice(1, -4));
  const dvi = new Uint8Array(fs.readFileSync(path.join(dviDir, f)));
  const d: number[] = [];
  const g: number[] = [];
  const w: number[] = [];
  let bytes = 0;
  let status = '';
  for (let i = 0; i < runs; i++) {
    const o = convert(dvi, n);
    status = o.status;
    d.push(o.ms.dvips);
    g.push(o.ms.pdf);
    if (o.pdf) {
      bytes = o.pdf.length;
      w.push(draw(o.pdf));
    }
    await refill();
  }
  pages.push({
    page: n,
    status,
    dvips: r1(median(d)),
    dvipsWork: r1(median(d) - fixed.dvipsStart),
    pdf: r1(median(g)),
    pdfWork: r1(median(g) - fixed.pdfStart),
    draw: r1(median(w)),
    bytes,
  });
}
// Ghostscript's memory in this thread (a worker's), and what its snapshot holds, if it keeps one
const gs = pdfStep as { memoryBytes?: number; snapshotBytes?: number };
const memory = {
  ghostscriptMiB: r1((gs.memoryBytes ?? 0) / 1048576),
  snapshotMiB: r1((gs.snapshotBytes ?? 0) / 1048576),
  // dvips's instance kept for pages, and its start-up's snapshot (none: a fresh dvips per page)
  dvipsMiB: r1((prepared?.memoryBytes ?? 0) / 1048576),
  dvipsSnapshotMiB: r1((prepared?.snapshotBytes ?? 0) / 1048576),
};
console.log('RESULT ' + JSON.stringify({ fixed, pages, memory }));
process.exit(0);
