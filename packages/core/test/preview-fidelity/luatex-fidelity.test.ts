/**
 * The preview back end's gate (handover/preview-backend.md, docs/12-testing.md §3) for LuaTeX
 * (M9 stage B), on three LuaLaTeX documents:
 *   lm        LuaLaTeX's own fonts and every kind of font the back end writes: Latin Modern
 *             OpenType (Type 0, CFF), Computer Modern math (Type 1, built-in encodings, with
 *             ToUnicode), Latin Modern in T1 (Type 1 through lm-ec.enc, first used on page 3),
 *             URW Classico (Type 0, TrueType) and Times (virtual fonts over Type 1) first used
 *             on page 4; hyperref, a table of contents, and tex.runtoks from \directlua;
 *   garamond  EB Garamond and Garamond-Math (Type 0, CFF, large glyph sets), italic and bold
 *             italic first used on page 2;
 *   figures   the pdfTeX set's TikZ and image document (docs/figures.tex), unchanged: shadings
 *             and transparency (pgf writes its page resources at the end), a PNG and a JPEG.
 *
 * The ordinary run (A) carries \pdfvariable compresslevel=0 objcompresslevel=0 and is the
 * reference the preview run (B, object store and SyncTeX splitter on the hooks) is compared with:
 *  1. streams: content streams byte-identical, page count, .aux/.toc/.out identical, .log
 *     identical but for the lines that legitimately differ;
 *  2. pixels: each page drawn from its bundle (assembler, and the rasteriser) is bit-identical to
 *     the page drawn from A's whole PDF; at the end of the run, and at the page hook;
 *  3. fonts at first use: a font first used on a later page is in that page's resources when it
 *     ships, and text extracted from the bundle is A's (ToUnicode);
 *  4. rollback: checkpoint, run on, restore, re-run: the store equals the uninterrupted run's;
 *  5. the time from page hook to complete bundle;
 *  6. SyncTeX: the records split at each page hook equal the ordinary run's, and forward then
 *     inverse search returns the line.
 *
 * LuaTeX instances are large: at most two are alive at once here (each run's engine is dropped
 * when it finishes), and the file holds LUA_TEST_LOCK.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import type { PdfObject } from '@texforge/protocol';
import { assemblePage } from '../../../preview/src/assemble/assemble.ts';
import { splitPdf } from '../../../preview/src/assemble/split.ts';
import { drawTile, pageTile } from '../../../preview/src/raster/draw.ts';
import { MupdfRasteriser } from '../../../preview/src/raster/rasteriser.ts';
import { ensureLuaVar, gcNow, haveLuaEngine, lockLuaTests, LUA_LOCK_WAIT_MS, unlockLuaTests } from '../../../engine-wasm/test/luatex-helpers.ts';
import type { PdfObjectsOutput } from '../../src/objects/index.ts';
import { forwardSearch, inverseSearch, RECORD, splitWholeSynctex } from '../../src/sync/index.ts';
import { latin1, sharedMap, type DrivenRun, type Files, type RunResult } from './harness.ts';
import { luaDocFiles, luaSecondPass, NOCOMPRESS, openLuaDoc, ORDINARY, PREVIEW, runLuaDoc } from './luatex-harness.ts';

mupdf.setLog({ warning: () => {}, error: () => {} });

const DOCS = ['lm', 'garamond', 'figures'] as const;
type Doc = (typeof DOCS)[number];
const SCALE = 2;

interface Fixture {
  files: Files;
  a: RunResult;
  b: RunResult;
  source: string[];
}
const fx = new Map<Doc, Fixture>();

/** A finished run without its engine: the instance (128-650 MiB) can be collected. */
function done(r: RunResult): RunResult {
  (r as { engine: unknown }).engine = null;
  gcNow();
  return r;
}

beforeAll(lockLuaTests, LUA_LOCK_WAIT_MS);
afterAll(unlockLuaTests);

beforeAll(async () => {
  await ensureLuaVar();
  for (const d of DOCS) {
    const tex = NOCOMPRESS + (luaDocFiles(d)['doc.tex'] as string);
    const files = await luaSecondPass(luaDocFiles(d, tex));
    gcNow();
    const a = done(await runLuaDoc(files, { mode: ORDINARY, sync: true }));
    const b = done(await runLuaDoc(files, { mode: PREVIEW, store: true, sync: true }));
    fx.set(d, { files, a, b, source: tex.split('\n') });
  }
}, 600_000);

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
  const t = p.toStructuredText('').asText();
  p.destroy();
  return t;
}

/**
 * The log with what may differ removed: font file names (written with the page in preview mode,
 * at the end otherwise; they move the line wrapping, so lines are joined first), the encoding
 * files read for Type 1 fonts (likewise), image object numbers (`id=`), the output size and the
 * PDF statistics.
 */
function normalLog(log: string): string {
  return log
    .replace(/\n/g, '')
    .replace(/<<[^<>]*\.(pfb|ttf|otf)>>|<[^<>]*\.(pfb|ttf|otf)>|\{[^{}]*\.enc\}/g, '')
    .replace(/id=\d+/g, 'id=N')
    .replace(/Output written on doc\.pdf \(\d+ pages?, \d+ bytes\)\./, '')
    .replace(/PDF statistics: *\d+ PDF objects out of \d+ \(max\. \d+\)/, '')
    // Follows Lua's string-hash seed, which in preview mode is engine time, not the date (patch 0060,
    // docs/05 §5): luatex-parity.test.ts finds the same line moving with the memory layout.
    .replace(/ \d+ fonts using \d+ bytes/, '')
    .replace(/ *\d+ compressed objects within \d+ object streams?/, '')
    .replace(/ *\d+ named destinations out of \d+ \(max\. \d+\)/, '')
    .replace(/ *\d+ words of extra memory for PDF output out of \d+ \(max\. \d+\)/, '');
}

function lineDiff(a: string, b: string): { onlyA: string[]; onlyB: string[] } {
  const la = a.split('\n'), lb = b.split('\n');
  const sb = new Set(lb), sa = new Set(la);
  return { onlyA: la.filter((l) => !sb.has(l)), onlyB: lb.filter((l) => !sa.has(l)) };
}

/** The fonts among a page's newly given-out objects: "Subtype/BaseFont". */
function fontsGivenAt(b: RunResult): string[][] {
  return b.atPage.map((p) =>
    (p.resources?.objects ?? [])
      .map((o) => text(o.bytes))
      .filter((t) => /\/Type \/Font\b/.test(t) && !/\/Subtype \/CIDFontType/.test(t))
      .map((t) => `${/\/Subtype \/(\w+)/.exec(t)?.[1]}/${/\/BaseFont \/(\S+)/.exec(t)?.[1]}`),
  );
}

// ---------------------------------------------------------------- 1. streams

describe('1. streams', () => {
  it.skipIf(!haveLuaEngine).each(DOCS)('%s: same pages, content streams byte-identical, auxiliary files identical', (d) => {
    const { a, b } = fx.get(d)!;
    expect(a.history).toBeLessThanOrEqual(1);
    expect(b.history).toBe(a.history);
    const sa = splitPdf(a.pdf);
    expect(sa.pages.length).toBeGreaterThan(2);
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
    // Nothing deflated but what the document brought deflated: a PNG's image data goes in as it is.
    const pdf = text(b.pdf);
    expect(pdf).not.toContain('/ObjStm');
    b.objects.forEach((o, k) => {
      const obj = pdf.slice(o.offset, k + 1 < b.objects.length ? b.objects[k + 1]!.offset : undefined);
      if (obj.includes('/FlateDecode')) expect(obj, `object ${o.num}`).toMatch(/\/Subtype \/Image\b/);
    });
  });

  it.skipIf(!haveLuaEngine).each(DOCS)('%s: the log is identical but for font files, size and statistics', (d) => {
    const { a, b } = fx.get(d)!;
    expect(normalLog(b.log)).toBe(normalLog(a.log));
    const { onlyA, onlyB } = lineDiff(a.log, b.log);
    console.log(`[gate 1] ${d}: log lines only in the ordinary run (${onlyA.length}):\n  ${onlyA.join('\n  ')}\n` +
      `[gate 1] ${d}: log lines only in the preview run (${onlyB.length}):\n  ${onlyB.join('\n  ')}`);
  });
});

// ---------------------------------------------------------------- 2. pixels

describe('2. pixels', () => {
  it.skipIf(!haveLuaEngine).each(DOCS)('%s: every page drawn from its bundle at the end of the run equals the whole PDF', (d) => {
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

  it.skipIf(!haveLuaEngine).each(DOCS)('%s: the rasteriser (live) draws every page as the whole PDF, from Page and Resources messages', (d) => {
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

  it.skipIf(!haveLuaEngine).each(['lm', 'garamond'] as const)('%s: every page is complete and identical at its page hook', (d) => {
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

  it.skipIf(!haveLuaEngine)('figures: pgf writes its page resources at the end of the document; pages wait for them (provisional)', () => {
    const { b } = fx.get('figures')!;
    for (const p of b.atPage) expect(p.missing.length).toBe(3);
    for (let i = 0; i < b.atPage.length; i++) expect(b.store!.pageMessage(i).provisional).toBeUndefined(); // settled by now
    expect(b.atEnd!.changed).toEqual(b.atPage.map((_, i) => i));
    expect(b.atEnd!.resources!.objects.length).toBe(3);
  });
});

// ---------------------------------------------------------------- 3. fonts at first use

describe('3. fonts at first use', () => {
  it.skipIf(!haveLuaEngine)('lm: each kind of font is in the resources of the page that first uses it, whole', () => {
    const { b } = fx.get('lm')!;
    const at = fontsGivenAt(b);
    console.log(`[gate 3] lm: fonts given out at each page hook:\n  ${at.map((f, i) => `${i}: ${f.join(' ')}`).join('\n  ')}`);
    expect(at[0]).toEqual(expect.arrayContaining(['Type0/LMRoman10-Regular', 'Type0/LMRoman10-Bold', 'Type0/LMRoman10-Italic']));
    expect(at[1]).toEqual(expect.arrayContaining(['Type1/CMMI10', 'Type1/CMR10', 'Type1/CMSY10', 'Type1/CMEX10']));
    expect(at[2]).toEqual(expect.arrayContaining(['Type1/LMRoman10-Regular', 'Type1/LMRoman10-Italic', 'Type1/LMRoman10-Bold']));
    expect(at[3]).toEqual(expect.arrayContaining(['Type0/URWClassico-Regular']));
    expect(at[3]!.some((f) => /^Type1\/Nimbus/.test(f))).toBe(true);
    for (let i = 0; i < 3; i++) expect(at[i]!.some((f) => /Classico|Nimbus/.test(f)), `page ${i}`).toBe(false);
    expect(at.flat().some((f) => /\/[A-Z]{6}\+/.test(f)), 'no subset tags').toBe(false);
    for (const p of b.atPage) expect(p.missing).toEqual([]);
    // The TrueType font went in as CIDFontType2 with its glyph program (FontFile2) at page 4.
    const objs = (b.atPage[3]!.resources?.objects ?? []).map((o) => text(o.bytes));
    expect(objs.some((t) => /\/Subtype \/CIDFontType2\b/.test(t) && /\/BaseFont \/URWClassico-Regular/.test(t))).toBe(true);
    expect(objs.some((t) => /\/FontFile2 \d+ 0 R/.test(t))).toBe(true);
  });

  it.skipIf(!haveLuaEngine)('garamond: the italic and bold italic, first used on page 2, are in page 2\'s resources', () => {
    const { b } = fx.get('garamond')!;
    const at = fontsGivenAt(b);
    console.log(`[gate 3] garamond: fonts given out at each page hook:\n  ${at.map((f, i) => `${i}: ${f.join(' ')}`).join('\n  ')}`);
    expect(at[0]).toEqual(expect.arrayContaining(['Type0/EBGaramond-Regular', 'Type0/Garamond-Math']));
    expect(at[0]).toContain('Type0/EBGaramond-Bold'); // the headings and the table of contents
    expect(at[1]).toEqual(expect.arrayContaining(['Type0/EBGaramond-Italic', 'Type0/EBGaramond-BoldItalic']));
    expect(at[0]!.some((f) => /Italic/.test(f))).toBe(false);
  });

  it.skipIf(!haveLuaEngine).each([
    ['lm', 0, ['Latin Modern OpenType', 'difficult office affairs and fjords', 'naïve café', 'Æsop', '“quoted”']],
    ['lm', 1, ['α + β = γ', '√', 'π', 'ζ(s)', '∇×', 'ε > 0']],
    ['lm', 2, ['Latin Modern in T1', 'naïve café']],
    ['lm', 3, ['Classico, a TrueType font.', 'Times shapes:']],
    ['garamond', 0, ['ligatures (ff, fi, fl, ffi)', '“quotes” — and dashes', '𝛼+ 𝛽= 𝛾', '(1 + 𝑥)𝑛']],
    ['garamond', 1, ['Italic text in EB Garamond, bold text, both.', '𝐯⋅∇𝑓', '∀𝜀> 0 ∃𝛿> 0']],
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

function runOn(run: DrivenRun): void {
  for (;;) {
    const s = run.engine.run(1 << 20);
    run.engine.ctl.event = 0;
    if (s === 'end') return;
  }
}

describe('4. rollback', () => {
  it.skipIf(!haveLuaEngine)('lm: checkpoint after page 2, run on, restore, re-run: the store equals the uninterrupted run\'s', async () => {
    const { files, b } = fx.get('lm')!;
    const run = await openLuaDoc(files, { mode: PREVIEW, store: true, sync: true });
    expect(run.runToPage(2)).toBe('yield');
    const c = run.checkpoint();
    expect(c.atPage).toBe(2); // Latin Modern OpenType and CM math given out; T1, TrueType and Times come later
    runOn(run);
    expect(run.result.atPage.length).toBe(b.atPage.length);
    run.restore(c, 1);
    expect(run.result.store!.pageCount).toBe(2);
    const r = done(run.finish());
    expect(r.store!.snapshot()).toEqual(b.store!.snapshot());
    expect(r.syncAtPage).toEqual(b.syncAtPage);
    // Nothing new to give out: every shared object's bytes are what went out before the rollback.
    for (const p of r.atPage.slice(2)) expect(p.resources).toBeNull();
    expect(r.store!.pageMessage(3).epoch).toBe(1);
    expect(r.store!.pageMessage(1).epoch).toBe(0);
  }, 180_000);

  it.skipIf(!haveLuaEngine)('figures: restore to boot and re-run: same store, and pages draw at their hook with stand-ins', async () => {
    const { files, a, b } = fx.get('figures')!;
    const run = await openLuaDoc(files, { mode: PREVIEW, store: true });
    const c = run.checkpoint();
    const firstRun = run.finish().atEnd!;
    run.restore(c, 1);
    const r = done(run.finish());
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
  }, 180_000);
});

// ---------------------------------------------------------------- 5. go/no-go

describe('5. page hook to complete bundle', () => {
  it.skipIf(!haveLuaEngine)('lm and garamond: at most 1 ms for a page that brings no new font; the cost of new fonts recorded', () => {
    const rows: string[] = [];
    const noNew: number[] = [];
    for (const d of ['lm', 'garamond'] as const) {
      fx.get(d)!.b.atPage.forEach((p, i) => {
        const objs = p.resources?.objects ?? [];
        const fonts = objs.filter((o) => /\/Type \/Font\b/.test(text(o.bytes.subarray(0, 200))) && !/CIDFontType/.test(text(o.bytes.subarray(0, 200)))).length;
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

// ---------------------------------------------------------------- 6. SyncTeX

describe('6. sync', () => {
  it.skipIf(!haveLuaEngine).each(DOCS)('%s: the records split at each page hook are those of the ordinary run\'s .synctex', (d) => {
    const { a, b } = fx.get(d)!;
    const whole = splitWholeSynctex(a.out('doc.synctex')!);
    expect(whole.length).toBe(b.store!.pageCount);
    expect(b.syncAtPage.length).toBe(whole.length);
    expect(b.syncAtPage).toEqual(whole);
    // The files differ at most in form references (`f` records name a form by object number).
    const la = latin1(a.out('doc.synctex')!).split('\n'), lb = latin1(b.out('doc.synctex')!).split('\n');
    expect(lb.length).toBe(la.length);
    const differ = la.flatMap((l, i) => (l === lb[i] ? [] : [[l, lb[i]!]]));
    for (const [x, y] of differ) {
      expect(x).toMatch(/^f\d+:/);
      expect(y!.replace(/^f\d+/, '')).toBe(x!.replace(/^f\d+/, ''));
    }
  });

  it.skipIf(!haveLuaEngine).each(DOCS)('%s: forward search then inverse search returns the line, for every line typeset as text', (d) => {
    const { b, source } = fx.get(d)!;
    const pages = b.syncAtPage;
    const file = pages.flatMap((p) => p.files).find((f) => f.endsWith('/doc.tex'))!;
    expect(file).toBeDefined();
    let tried = 0, back = 0;
    const failures: string[] = [], skipped: number[] = [];
    for (let line = 1; line <= source.length; line++) {
      const clickable = pages.some((p) => {
        const ref = p.files.indexOf(file);
        for (let i = 0; i < p.records.length; i += RECORD) {
          if (p.records[i + 5] === ref && p.records[i + 6] === line && p.records[i + 2]! > 0 && p.records[i + 3]! + p.records[i + 4]! > 0) return true;
        }
        return false;
      });
      if (!clickable) continue;
      tried++;
      const hit = forwardSearch(pages, file, line)[0]!;
      const inv = inverseSearch(pages[hit.page]!, (hit.rect[0] + hit.rect[2]) / 2, (hit.rect[1] + hit.rect[3]) / 2);
      if (inv?.file === file && inv.line === line) back++;
      else if (d === 'figures') skipped.push(line);
      else failures.push(`${line} -> ${inv?.line}`);
    }
    console.log(`[gate 6] ${d}: ${back} of ${tried} lines come back${skipped.length ? `; not: ${skipped.join(', ')}` : ''}`);
    expect(failures).toEqual([]);
    expect(tried).toBeGreaterThan(10);
    if (d === 'figures') for (const l of skipped) expect(source[l - 1]).toMatch(/^\s*\\(shade|fill|draw|node)\b/);
  });
});
