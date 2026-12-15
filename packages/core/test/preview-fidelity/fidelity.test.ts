/**
 * M5's gate (docs/13-milestones.md), the preview checks of docs/12-testing.md §3 and docs/08 §7,
 * on three documents (docs/): text in Latin Modern, Computer Modern, Times and Helvetica with
 * hyperref links and a table of contents; heavy mathematics with the AMS fonts; a TikZ picture with
 * shadings and transparency, and a PNG and a JPEG.
 *
 * Every document carries \pdfcompresslevel=0 \pdfobjcompresslevel=0, so the ordinary run (A) is
 * the reference the preview run (B, object store on the hooks) is compared with.
 *
 *  1. streams: content streams byte-identical, page count, .aux/.toc/.out identical, .log
 *     identical but for the lines that legitimately differ (listed);
 *  2. pixels: each page drawn from its bundle (assembler, and the rasteriser) is bit-identical to
 *     the page drawn from A's whole PDF; at the end of the run, and at the page hook;
 *  3. fonts at first use: Times first appears on page 5, whose bundle is complete when it ships;
 *     text extraction from a CM page and math pages is A's (ToUnicode);
 *  4. rollback: checkpoint after page 3, run on, restore, re-run: the store equals the
 *     uninterrupted run's, object for object (fonts first used before and after the checkpoint);
 *  5. the time from page hook to complete bundle.
 * Gate 6 (SyncTeX) is in ../sync/.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import type { PdfObject } from '@texforge/protocol';
import { assemblePage } from '../../../preview/src/assemble/assemble.ts';
import { splitPdf } from '../../../preview/src/assemble/split.ts';
import { drawTile, pageTile } from '../../../preview/src/raster/draw.ts';
import { MupdfRasteriser } from '../../../preview/src/raster/rasteriser.ts';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { docFiles, latin1, openDoc, ORDINARY, PREVIEW, runDoc, secondPass, sharedMap, type DrivenRun, type Files, type RunResult } from './harness.ts';

mupdf.setLog({ warning: () => {}, error: () => {} });

const DOCS = ['text', 'math', 'figures'] as const;
type Doc = (typeof DOCS)[number];
const SCALE = 2;
const NOCOMPRESS = '\\pdfcompresslevel=0 \\pdfobjcompresslevel=0\n';

interface Fixture {
  files: Files;
  a: RunResult;
  b: RunResult;
}
const fx = new Map<Doc, Fixture>();

beforeAll(async () => {
  for (const d of DOCS) {
    const tex = NOCOMPRESS + (docFiles(d)['doc.tex'] as string);
    const files = await secondPass(docFiles(d, tex));
    const a = await runDoc(files, { mode: ORDINARY, sync: true });
    const b = await runDoc(files, { mode: PREVIEW, store: true, sync: true });
    fx.set(d, { files, a, b });
  }
}, 300_000);

// ---------------------------------------------------------------- helpers

const text = (b: Uint8Array) => latin1(b);

/** The content stream body of a bundle's page. */
function contentStream(out: PdfObjectsOutput, shared?: Map<number, PdfObject>): string {
  const all = new Map(out.own.map((o) => [o.num, o.bytes]));
  for (const n of out.needs) if (shared?.has(n)) all.set(n, shared.get(n)!.bytes);
  const page = text(all.get(out.page)!);
  const c = Number(/\/Contents (\d+) 0 R/.exec(page)![1]);
  const obj = text(all.get(c)!);
  return obj.slice(obj.indexOf('stream\n') + 7, obj.lastIndexOf('endstream'));
}

function pixmap(doc: mupdf.Document, i: number): Uint8ClampedArray {
  const p = doc.loadPage(i);
  const pix = p.toPixmap(mupdf.Matrix.scale(SCALE, SCALE), mupdf.ColorSpace.DeviceRGB, false);
  const px = pix.getPixels().slice();
  pix.destroy();
  p.destroy();
  return px;
}

function same(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function bundleDoc(out: PdfObjectsOutput, shared: Map<number, PdfObject>): mupdf.Document {
  return mupdf.Document.openDocument(assemblePage(out, (n) => shared.get(n)).bytes, 'application/pdf');
}

function pageText(doc: mupdf.Document, i: number): string {
  const p = doc.loadPage(i);
  const t = p.toStructuredText('').asText(); // '' is the default
  p.destroy();
  return t;
}

/**
 * The log with what may differ removed: font file names (written with the page in preview mode,
 * at the end otherwise; they move the 79-column wrapping, so lines are joined first), image object
 * numbers (`id=`), the output size and the PDF statistics.
 */
function normalLog(log: string): string {
  return log
    .replace(/\n/g, '')
    .replace(/<<[^<>]*\.(pfb|ttf|otf)>>|<[^<>]*\.(pfb|ttf|otf)>/g, '')
    .replace(/id=\d+/g, 'id=N')
    .replace(/Output written on doc\.pdf \(\d+ pages?, \d+ bytes\)\./, '')
    .replace(/ *\d+ PDF objects out of \d+ \(max\. \d+\)/, '')
    .replace(/ *\d+ compressed objects within \d+ object streams?/, '')
    .replace(/ *\d+ named destinations out of \d+ \(max\. \d+\)/, '')
    .replace(/ *\d+ words of extra memory for PDF output out of \d+ \(max\. \d+\)/, '');
}

function lineDiff(a: string, b: string): { onlyA: string[]; onlyB: string[] } {
  const la = a.split('\n'), lb = b.split('\n');
  const sb = new Set(lb), sa = new Set(la);
  return { onlyA: la.filter((l) => !sb.has(l)), onlyB: lb.filter((l) => !sa.has(l)) };
}

// ---------------------------------------------------------------- 1. streams

describe('1. streams', () => {
  it.each(DOCS)('%s: same pages, content streams byte-identical, auxiliary files identical', (d) => {
    const { a, b } = fx.get(d)!;
    expect(a.history).toBeLessThanOrEqual(1);
    expect(b.history).toBe(a.history);
    const sa = splitPdf(a.pdf);
    expect(b.store!.pageCount).toBe(sa.pages.length);
    expect(splitPdf(b.pdf).pages.length).toBe(sa.pages.length);
    const sharedA = new Map(sa.resources.objects.map((o) => [o.num, o]));
    for (let i = 0; i < sa.pages.length; i++) {
      const ca = contentStream(sa.pages[i]!.output, sharedA);
      const cb = contentStream(b.store!.pageOutput(i));
      expect(cb === ca, `${d} page ${i} content stream`).toBe(true);
    }
    for (const f of ['doc.aux', 'doc.toc', 'doc.out']) {
      const fa = a.out(f), fb = b.out(f);
      expect(fb === undefined, f).toBe(fa === undefined);
      if (fa) expect(text(fb!), f).toBe(text(fa));
    }
  });

  it.each(DOCS)('%s: the log is identical but for font files, image ids, size and statistics', (d) => {
    const { a, b } = fx.get(d)!;
    expect(normalLog(b.log)).toBe(normalLog(a.log));
    const { onlyA, onlyB } = lineDiff(a.log, b.log);
    console.log(`[gate 1] ${d}: log lines only in the ordinary run (${onlyA.length}):\n  ${onlyA.join('\n  ')}\n` +
      `[gate 1] ${d}: log lines only in the preview run (${onlyB.length}):\n  ${onlyB.join('\n  ')}`);
  });
});

// ---------------------------------------------------------------- 2. pixels

describe('2. pixels', () => {
  it.each(DOCS)('%s: every page drawn from its bundle at the end of the run equals the whole PDF', (d) => {
    const { a, b } = fx.get(d)!;
    const whole = mupdf.Document.openDocument(a.pdf, 'application/pdf');
    const shared = sharedMap(b);
    try {
      for (let i = 0; i < b.store!.pageCount; i++) {
        expect(b.store!.storedPage(i)!.missing, `${d} page ${i} missing`).toEqual([]);
        const doc = bundleDoc(b.store!.pageOutput(i), shared);
        try {
          expect(doc.asPDF()!.wasRepaired()).toBe(false);
          expect(same(pixmap(doc, 0), pixmap(whole, i)), `${d} page ${i}`).toBe(true);
        } finally {
          doc.destroy();
        }
      }
    } finally {
      whole.destroy();
    }
  });

  it.each(DOCS)('%s: the rasteriser (live) draws every page as the whole PDF, from Page and Resources messages', (d) => {
    const { a, b } = fx.get(d)!;
    const whole = mupdf.Document.openDocument(a.pdf, 'application/pdf');
    const r = new MupdfRasteriser({ strategy: 'live' });
    try {
      r.setResources(0, [...sharedMap(b).values()]);
      for (let i = 0; i < b.store!.pageCount; i++) {
        r.setPage(i, b.store!.pageMessage(i));
        const bm = r.renderNow(i, r.bounds(i, SCALE), SCALE);
        const p = whole.loadPage(i);
        const ref = drawTile(p, pageTile(p, SCALE), SCALE).pixels;
        p.destroy();
        expect(same(bm.pixels, ref), `${d} page ${i}`).toBe(true);
      }
    } finally {
      r.dispose();
      whole.destroy();
    }
  });

  it.each(['text', 'math'] as const)('%s: every page is complete and identical at its page hook', (d) => {
    const { a, b } = fx.get(d)!;
    const whole = mupdf.Document.openDocument(a.pdf, 'application/pdf');
    const shared = new Map<number, PdfObject>();
    try {
      b.atPage.forEach((p, i) => {
        for (const o of p.resources?.objects ?? []) shared.set(o.num, o);
        expect(p.missing, `${d} page ${i}`).toEqual([]);
        const doc = bundleDoc(p.output, shared);
        try {
          expect(same(pixmap(doc, 0), pixmap(whole, i)), `${d} page ${i} at its hook`).toBe(true);
        } finally {
          doc.destroy();
        }
      });
    } finally {
      whole.destroy();
    }
  });

  it('figures: pgf writes its page resources at the end of the document; pages wait for them', () => {
    const { b } = fx.get('figures')!;
    // ExtGState, Pattern and ColorSpace dictionaries: reserved by pgf, written by \pdfobj useobjnum
    // at \end{document}. Every page refers to them; the first run has no stand-in.
    for (const p of b.atPage) expect(p.missing.length).toBe(3);
    expect(b.atEnd!.changed).toEqual(b.atPage.map((_, i) => i));
    expect(b.atEnd!.resources!.objects.length).toBe(3);
  });
});

// ---------------------------------------------------------------- 3. fonts at first use

describe('3. fonts at first use', () => {
  it('text: Times and Helvetica, first used on page 5, are in page 5\'s resources when it ships', () => {
    const { b } = fx.get('text')!;
    const fontsAt = b.atPage.map((p) => (p.resources?.objects ?? []).map((o) => text(o.bytes)).filter((t) => /\/Type \/Font\b/.test(t)).map((t) => /\/BaseFont \/(\S+)/.exec(t)?.[1]));
    expect(fontsAt[4]).toEqual(expect.arrayContaining(['NimbusRomNo9L-Regu', 'NimbusSanL-Regu']));
    for (let i = 0; i < 4; i++) expect(fontsAt[i]!.some((f) => f!.startsWith('Nimbus'))).toBe(false);
    expect(b.atPage[4]!.missing).toEqual([]);
  });

  it.each([
    ['text', 1, ['Computer Modern shapes:', 'italic, bold, slanted, Small Caps, sans,', 'difficult office affairs and fjords']],
    ['math', 0, ['α + β = γ', 'ligatures fi, fl, ff, ffi and ffl', '√π', 'ζ(s)', '∇×', 'ℵ0']],
    ['math', 1, ['ε > 0', 'δ', '∈', '∥x−y∥', 'ℵ0']],
  ] as const)('%s page %i: text extracted from the bundle is the ordinary PDF\'s (ToUnicode)', (d, i, expected) => {
    const { a, b } = fx.get(d)!;
    const whole = mupdf.Document.openDocument(a.pdf, 'application/pdf');
    const doc = bundleDoc(b.store!.pageOutput(i), sharedMap(b));
    try {
      const t = pageText(doc, 0);
      expect(t).toBe(pageText(whole, i));
      for (const s of expected) expect(t, s).toContain(s);
    } finally {
      doc.destroy();
      whole.destroy();
    }
  });
});

// ---------------------------------------------------------------- 4. rollback

describe('4. rollback', () => {
  it('text: checkpoint after page 3, run on, restore, re-run: the store equals the uninterrupted run\'s', async () => {
    const { files, b } = fx.get('text')!;
    const run = await openDoc(files, { mode: PREVIEW, store: true, sync: true });
    expect(run.runToPage(3)).toBe('yield');
    const c = run.checkpoint();
    expect(c.atPage).toBe(3); // LM and CM fonts already given out; Times comes on page 5
    runOn(run);
    expect(run.result.atPage.length).toBe(b.atPage.length);
    run.restore(c, 1);
    expect(run.result.store!.pageCount).toBe(3);
    const r = run.finish();
    expect(r.store!.snapshot()).toEqual(b.store!.snapshot());
    expect(r.syncAtPage).toEqual(b.syncAtPage);
    // Nothing new to give out: every shared object's bytes are what went out before the rollback.
    for (const p of r.atPage.slice(3)) expect(p.resources).toBeNull();
    expect(r.store!.pageMessage(4).epoch).toBe(1);
    expect(r.store!.pageMessage(2).epoch).toBe(0);
  }, 120_000);

  it('figures: restore to boot and re-run: same store, and pages draw at their hook with stand-ins', async () => {
    const { files, a, b } = fx.get('figures')!;
    const run = await openDoc(files, { mode: PREVIEW, store: true });
    const c = run.checkpoint();
    const firstRun = run.finish().atEnd!; // gives out pgf's dictionaries at the end
    run.restore(c, 1);
    const r = run.finish();
    expect(r.store!.snapshot()).toEqual(b.store!.snapshot());
    const whole = mupdf.Document.openDocument(a.pdf, 'application/pdf');
    const shared = sharedMap(b);
    for (const o of firstRun.resources?.objects ?? []) shared.set(o.num, o);
    try {
      r.atPage.forEach((p, i) => {
        expect(p.missing.length).toBe(3);
        const doc = bundleDoc(p.output, shared);
        try {
          expect(same(pixmap(doc, 0), pixmap(whole, i)), `figures page ${i} at its hook, second run`).toBe(true);
        } finally {
          doc.destroy();
        }
      });
    } finally {
      whole.destroy();
    }
  }, 120_000);
});

function runOn(run: DrivenRun): void {
  for (;;) {
    const s = run.engine.run(1 << 20);
    run.engine.ctl.event = 0;
    if (s === 'end') return;
  }
}

// ---------------------------------------------------------------- 5. go/no-go

describe('5. page hook to complete bundle', () => {
  it('text and math: at most 1 ms for a page that brings no new font; the cost of new fonts recorded', () => {
    const rows: string[] = [];
    const noNew: number[] = [];
    for (const d of ['text', 'math'] as const) {
      fx.get(d)!.b.atPage.forEach((p, i) => {
        const objs = p.resources?.objects ?? [];
        const fonts = objs.filter((o) => /\/Type \/Font\b/.test(text(o.bytes.subarray(0, 200)))).length;
        const kb = objs.reduce((s, o) => s + o.bytes.length, 0) / 1024;
        rows.push(`${d} page ${i}: ${p.ms.toFixed(3)} ms, ${fonts} new fonts, ${objs.length} shared objects (${kb.toFixed(0)} KB), ${p.output.own.length} own`);
        if (fonts === 0) noNew.push(p.ms);
      });
    }
    noNew.sort((x, y) => x - y);
    console.log(`[gate 5]\n  ${rows.join('\n  ')}\n  no new font: median ${noNew[noNew.length >> 1]!.toFixed(3)} ms, max ${noNew.at(-1)!.toFixed(3)} ms over ${noNew.length} pages`);
    expect(noNew.length).toBeGreaterThan(3);
    expect(noNew.at(-1)!).toBeLessThanOrEqual(1);
  });
});
