/**
 * The dvips route's converter (core's dvips/, docs/10 §6a), on DVI files TeX Live's `latex` makes
 * of the documents in docs/ (made-up documents: Type 1 fonts, EPS through graphicx's dvips driver,
 * PSTricks drawing on page 3 with the headers page 1 brought in, colour across a page break and a
 * page colour, rotation, landscape A5, hyperref):
 *
 *  1. pages: the DVI is pushed into DviPages in small pieces, as pdfTeX hands it over, and each
 *     page converted as soon as it is complete. Each one-page PDF has one page, drawn (MuPDF, 2×)
 *     pixel for pixel as the same page of the whole document's PDF (dvips without -p, the same
 *     Ghostscript arguments), with the same text;
 *  2. reproducible: the same bytes on a rerun, in reverse order, from a DviPages restored from its
 *     `state`, and from a second converter (a fresh worker);
 *  3. links: a link within a page leads to its target; one to another page dangles (counted);
 *  4. the export: plain ps2pdf (the clock's dates are there), and run in this thread with a fixed
 *     clock, the same bytes as the worker's path gives with the same clock;
 *  5. the calling thread is never blocked: a 5 ms timer keeps firing while pages convert;
 *  6. cancelling: an aborted request resolves 'cancelled'; a missing font is an error with a PDF.
 *
 * Needs dvips.wasm and gs.wasm (SessionResources: toolDir, ghostscriptDir) and TeX Live's
 * `latex`; skipped without them. TEXFORGE_DVIPS_PDF=native runs the PDF step on the computer's
 * Ghostscript (a stand-in, for development only).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as mupdf from 'mupdf';
import * as texdist from '@texforge/texdist';
import { openDistribution } from '../../src/host/distribution.ts';
import type { Distribution } from '../../src/host/distribution.ts';
import { developmentResources } from '../../src/host/resources.ts';
import { NodeDisk } from '../../src/vfs/disk.ts';
import { diskView, DviPages, DVIPS_EPOCH, DvipsConverter, dvipsUnavailable, NativeGhostscript, WasmGhostscript } from '../../src/dvips/index.ts';
import type { DvipsResult, PdfStep } from '../../src/dvips/index.ts';
import { runDvipsJob } from '../../src/dvips/run.ts';

mupdf.setLog({ warning: () => {}, error: () => {} });

const DOCS = path.join(import.meta.dirname, 'docs');
const NATIVE = process.env.TEXFORGE_DVIPS_PDF === 'native';
const resources = developmentResources();
const missing = dvipsUnavailable(resources, NATIVE ? 'native' : 'wasm');
const hasLatex = spawnSync('latex', ['--version'], { encoding: 'utf8' }).status === 0;
const CASES = fs.readdirSync(DOCS).filter((f) => /^\d\d-.*\.tex$/.test(f)).map((f) => f.slice(0, -4)).sort();
const SCALE = 2;

function pixmap(doc: mupdf.Document, i: number): { w: number; h: number; px: Uint8ClampedArray } {
  const p = doc.loadPage(i);
  const pix = p.toPixmap(mupdf.Matrix.scale(SCALE, SCALE), mupdf.ColorSpace.DeviceRGB, false);
  const out = { w: pix.getWidth(), h: pix.getHeight(), px: pix.getPixels().slice() };
  pix.destroy();
  p.destroy();
  return out;
}
const samePixels = (a: ReturnType<typeof pixmap>, b: ReturnType<typeof pixmap>) => a.w === b.w && a.h === b.h && a.px.every((v, i) => v === b.px[i]);
function text(doc: mupdf.Document, i: number): string {
  const p = doc.loadPage(i);
  const t = p.toStructuredText('').asText();
  p.destroy();
  return t;
}
const open = (pdf: Uint8Array) => mupdf.Document.openDocument(pdf, 'application/pdf');
const sameBytes = (a: Uint8Array | null, b: Uint8Array | null) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);

/** The DVI in pieces of `size` bytes, as an engine would hand it over. */
function* pieces(dvi: Uint8Array, size: number): Generator<Uint8Array> {
  for (let i = 0; i < dvi.length; i += size) yield dvi.subarray(i, i + size);
}

describe.skipIf(!!missing || !hasLatex)('the dvips route', () => {
  let work: string;
  let dist: Distribution;
  let conv: DvipsConverter;
  let files: texdist.ToolWorld;
  const dvis = new Map<string, Uint8Array>();
  /** Each case's one-page PDFs, in page order, from the first pass. */
  const firstPass = new Map<string, Uint8Array[]>();

  beforeAll(async () => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-dvips-'));
    for (const f of fs.readdirSync(DOCS)) fs.copyFileSync(path.join(DOCS, f), path.join(work, f));
    // a longer document, for the timer and for the pool: text and a picture on every page
    const long = ['\\documentclass{article}', '\\usepackage{pstricks,lipsum}', '\\begin{document}'];
    for (let i = 1; i <= 16; i++) long.push(`\\lipsum[${i}]`, '\\begin{pspicture}(0,0)(3,2)\\pscircle[fillstyle=solid,fillcolor=blue](1.5,1){0.8}\\end{pspicture}', '\\newpage');
    long.push('\\end{document}');
    fs.writeFileSync(path.join(work, '99-long.tex'), long.join('\n'));
    for (const c of [...CASES, '99-long']) {
      for (let pass = 0; pass < 2; pass++) {
        const r = spawnSync('latex', ['-interaction=nonstopmode', `${c}.tex`], { cwd: work, encoding: 'utf8', env: { ...process.env, SOURCE_DATE_EPOCH: String(DVIPS_EPOCH), FORCE_SOURCE_DATE: '1' } });
        if (r.status !== 0) throw new Error(`latex ${c}: ${r.stdout.slice(-400)}`);
      }
      dvis.set(c, new Uint8Array(fs.readFileSync(path.join(work, `${c}.dvi`))));
    }
    dist = await openDistribution({ resources, engine: 'pdftex' });
    files = diskView(new NodeDisk(work), dist.tree.disks);
    conv = new DvipsConverter({ resources, tree: dist.tree });
  }, 180_000);

  afterAll(async () => {
    await conv?.close();
    if (work) fs.rmSync(work, { recursive: true, force: true });
  });

  it.each(CASES)('%s: every page alone is the whole document\'s page', async (c) => {
    const dvi = dvis.get(c)!;
    const pages = new DviPages();
    const asked: Array<Promise<DvipsResult>> = [];
    for (const piece of pieces(dvi, 97)) {
      const before = pages.pageCount;
      const now = pages.push(piece);
      for (let n = before + 1; n <= now; n++) asked.push(conv.page({ dvi: pages.pageDvi(n), page: n, files, jobName: c }));
    }
    expect(pages.complete).toBe(true);
    const results = await Promise.all(asked);
    const whole = await conv.document({ dvi, files, jobName: c, plain: false });
    expect(whole.status, whole.diagnostics.map((d) => d.message).join('; ')).not.toBe('error');
    const ref = open(whole.pdf!);
    expect(results.length).toBe(ref.countPages());
    results.forEach((r, i) => {
      expect(r.status, `${c} page ${i + 1}: ${r.diagnostics.map((d) => d.message).join('; ')}`).not.toBe('error');
      const one = open(r.pdf!);
      expect(one.countPages()).toBe(1);
      expect(samePixels(pixmap(one, 0), pixmap(ref, i)), `${c} page ${i + 1}: pixels`).toBe(true);
      expect(text(one, 0), `${c} page ${i + 1}: text`).toBe(text(ref, i));
    });
    firstPass.set(
      c,
      results.map((r) => r.pdf!),
    );
    if (c.includes('eps')) expect(results.every((r) => r.reads.includes(`/p/square.eps`))).toBe(true);
  });

  it('the same bytes on a rerun, in reverse order, from a restored state, and from a second worker', async () => {
    const other = new DvipsConverter({ resources, tree: dist.tree });
    try {
      for (const c of CASES) {
        const dvi = dvis.get(c)!;
        const want = firstPass.get(c)!;
        const pages = new DviPages(dvi);
        const n = pages.pageCount;
        // reverse order, on this converter
        for (let k = n; k >= 1; k--) {
          const r = await conv.page({ dvi: pages.pageDvi(k), page: k, files, jobName: c });
          expect(sameBytes(r.pdf, want[k - 1]!), `${c} page ${k} reversed`).toBe(true);
        }
        // from the state as it stood after page 1, the later pages pushed again; on a fresh worker
        const upTo1 = new DviPages(dvi);
        upTo1.truncate(2);
        const again = new DviPages(upTo1.state);
        again.push(dvi.subarray(upTo1.preamble!.length + upTo1.pageBytes(1).length));
        expect(again.pageCount).toBe(n);
        // (page 1 itself is only a skeleton in the state: the pages after it)
        for (let k = 2; k <= n; k++) {
          expect(sameBytes(again.pageDvi(k), pages.pageDvi(k)), `${c} page ${k}: DVI from the state`).toBe(true);
          const r = await other.page({ dvi: again.pageDvi(k), page: k, files, jobName: c });
          expect(sameBytes(r.pdf, want[k - 1]!), `${c} page ${k} from the state, second worker`).toBe(true);
        }
      }
    } finally {
      await other.close();
    }
  });

  it('a link within a page leads there; links to other pages dangle', async () => {
    const pdfs = firstPass.get('07-hyperref')!;
    const doc = open(pdfs[0]!);
    const page = doc.loadPage(0);
    const links = page.getLinks();
    const within = links.filter((l) => !l.isExternal() && doc.resolveLink(l) === 0);
    const dangling = links.filter((l) => !l.isExternal() && doc.resolveLink(l) < 0);
    const uris = links.filter((l) => l.isExternal()).map((l) => l.getURI());
    expect(within.length).toBeGreaterThanOrEqual(1);
    expect(uris).toContain('https://example.org/');
    expect(dangling.length).toBeGreaterThanOrEqual(1);
    page.destroy();
  });

  it('the export: plain ps2pdf, and the same bytes as dvips and Ghostscript run here with the same clock', async () => {
    const c = '02-eps';
    const dvi = dvis.get(c)!;
    const plain = await conv.document({ dvi, files, jobName: c });
    expect(plain.status).toBe('ok');
    expect(/\/CreationDate\s*\(D:/.test(new TextDecoder('latin1').decode(plain.pdf!))).toBe(true);
    // in this thread: the same code the worker runs, with Date.now fixed for both runs
    const tools = new texdist.WasmTools(resources.toolDir!, { env: { ...dist.tree.env, SOURCE_DATE_EPOCH: String(DVIPS_EPOCH), FORCE_SOURCE_DATE: '1' }, poolSize: 1 });
    await tools.prepare('dvips');
    const step: PdfStep = NATIVE ? new NativeGhostscript() : await WasmGhostscript.create(resources.ghostscriptDir!);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_765_000_000_000);
    try {
      const a = runDvipsJob({ kind: 'document', dvi, jobName: c }, tools, files, step);
      await tools.prepare('dvips');
      const b = runDvipsJob({ kind: 'document', dvi, jobName: c }, tools, files, step);
      expect(a.status).toBe('ok');
      if (!NATIVE) expect(sameBytes(a.pdf, b.pdf), 'two runs at one clock').toBe(true);
      // the export's pages are the preview's pages, drawn
      const ref = open(firstPass.get(c)![0]!);
      expect(samePixels(pixmap(open(a.pdf!), 0), pixmap(ref, 0))).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  it('never blocks the calling thread: a timer keeps firing while pages convert', async () => {
    const c = '99-long';
    const pages = new DviPages(dvis.get(c)!);
    let ticks = 0;
    let last = performance.now();
    let gap = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      gap = Math.max(gap, now - last);
      last = now;
      ticks++;
    }, 5);
    const t0 = performance.now();
    try {
      const all = [];
      for (let k = 1; k <= pages.pageCount; k++) all.push(conv.page({ dvi: pages.pageDvi(k), page: k, files, jobName: c }));
      const rs = await Promise.all(all);
      expect(rs.every((r) => r.status !== 'error' && r.pdf)).toBe(true);
    } finally {
      clearInterval(timer);
    }
    const ms = performance.now() - t0;
    console.log(`99-long: ${pages.pageCount} pages in ${ms.toFixed(0)} ms (up to two workers); the 5 ms timer fired ${ticks} times, longest gap ${gap.toFixed(1)} ms`);
    expect(ticks).toBeGreaterThan(ms / 5 / 3);
    expect(gap).toBeLessThan(100);
  }, 120_000);

  it('a request aborted while waiting or running resolves as cancelled', async () => {
    const pages = new DviPages(dvis.get('99-long')!);
    const ac = new AbortController();
    const reqs = [1, 2, 3, 4].map((k) => conv.page({ dvi: pages.pageDvi(k), page: k, files, jobName: '99-long', signal: ac.signal }));
    ac.abort();
    const rs = await Promise.all(reqs);
    expect(rs.map((r) => r.status)).toEqual(['cancelled', 'cancelled', 'cancelled', 'cancelled']);
    // aborted while running, when dvips asks for the figure: the worker refuses it and goes on
    const eps = new DviPages(dvis.get('02-eps')!);
    const ac2 = new AbortController();
    const running = conv.page({ dvi: eps.pageDvi(1), page: 1, files, jobName: '02-eps', signal: ac2.signal });
    ac2.abort();
    expect((await running).status).toBe('cancelled');
    // the converter goes on with the next requests
    const r = await conv.page({ dvi: pages.pageDvi(5), page: 5, files, jobName: '99-long' });
    expect(r.status).not.toBe('error');
    const again = await conv.page({ dvi: eps.pageDvi(1), page: 1, files, jobName: '02-eps' });
    expect(sameBytes(again.pdf, firstPass.get('02-eps')![0]!)).toBe(true);
  });

  it.each(['off', 'full'] as const)('shell escape %s: the worker reads the trees itself, but for the configuration tree', async (shellEscape) => {
    // The session's configuration tree (/t/0, its texmf.cnf) differs from the worker's own when
    // shell escape is not the default; the other trees are the same and are read in the worker.
    const d = await openDistribution({ resources, engine: 'pdftex', shellEscape });
    expect(d.tree.fingerprints[0]).not.toBe(dist.tree.fingerprints[0]);
    expect(d.tree.fingerprints.slice(1)).toEqual(dist.tree.fingerprints.slice(1));
    const asked: string[] = [];
    const view = diskView(new NodeDisk(work), d.tree.disks);
    const counted: texdist.ToolWorld = {
      read: (p) => (asked.push(`read ${p}`), view.read(p)),
      kind: (p) => (asked.push(`kind ${p}`), view.kind(p)),
      list: (p) => (asked.push(`list ${p}`), view.list(p)),
    };
    const own = new DvipsConverter({ resources, tree: d.tree });
    try {
      const pages = new DviPages(dvis.get('99-long')!);
      const r = await own.page({ dvi: pages.pageDvi(2), page: 2, files: counted, jobName: '99-long' });
      expect(r.status, r.diagnostics.map((x) => x.message).join('; ')).not.toBe('error');
      expect(own.info?.treesInWorker).toBe(true);
      const trees = asked.filter((a) => / \/t\/\d+\//.test(a));
      // only the configuration tree's files, its texmf.cnf among them, came through the view
      expect(trees.length).toBeGreaterThan(0);
      expect(trees.filter((a) => !/ \/t\/0\//.test(a))).toEqual([]);
      const same = await conv.page({ dvi: pages.pageDvi(2), page: 2, files, jobName: '99-long' });
      expect(sameBytes(r.pdf, same.pdf)).toBe(true);
    } finally {
      await own.close();
    }
  });

  it('a font with no file is an error, with the PDF', async () => {
    // a font with metrics and nothing else (cmr10's TFM under another name): no map entry, no
    // Type 1 file, no PK, no METAFONT source
    const tfm = spawnSync('kpsewhich', ['cmr10.tfm'], { encoding: 'utf8' }).stdout.trim();
    fs.copyFileSync(tfm, path.join(work, 'tfmonly.tfm'));
    fs.writeFileSync(path.join(work, 'nofont.tex'), '\\font\\x=tfmonly \\x A\\bye');
    const r0 = spawnSync('tex', ['-interaction=nonstopmode', 'nofont.tex'], { cwd: work, encoding: 'utf8' });
    expect(r0.status).toBe(0);
    const dvi = new Uint8Array(fs.readFileSync(path.join(work, 'nofont.dvi')));
    const r = await conv.page({ dvi: new DviPages(dvi).pageDvi(1), page: 1, files, jobName: 'nofont' });
    expect(r.status, r.log).toBe('error');
    expect(r.pdf).not.toBeNull();
    expect(r.diagnostics.map((d) => d.message).join('\n')).toMatch(/dvips found no font file for tfmonly/);
  });
});
