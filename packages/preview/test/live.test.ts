/**
 * What the live-document strategy relies on in MuPDF's JavaScript API, checked against a fresh
 * document as the reference.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import type { PdfObject } from '@texforge/protocol';
import { assemblePage } from '../src/assemble/assemble.ts';
import { scanObject } from '../src/assemble/scan.ts';
import { splitPdf, type SplitResult } from '../src/assemble/split.ts';
import { drawTile, pageTile } from '../src/raster/draw.ts';
import { cachedKind, LiveFeeder, type BundlePage } from '../src/raster/feed.ts';
import { MupdfRasteriser } from '../src/raster/rasteriser.ts';
import { ResourceStore } from '../src/raster/store.ts';
import { bytes, ensureDocs, latin1, readDoc, samePixels, text } from './helpers.ts';

const SCALE = 2;
let tikz: SplitResult;
let textDoc: SplitResult;

beforeAll(() => {
  ensureDocs();
  tikz = splitPdf(readDoc('tikz'));
  textDoc = splitPdf(readDoc('text'));
}, 300_000);

/** Draws a bundle the reference way: a fresh one-page document. */
function freshRender(page: BundlePage, shared: (n: number) => PdfObject | undefined): Uint8ClampedArray {
  const doc = mupdf.Document.openDocument(assemblePage(page.output, shared).bytes, 'application/pdf');
  const p = doc.loadPage(0);
  const out = drawTile(p, pageTile(p, SCALE), SCALE).pixels;
  p.destroy();
  doc.destroy();
  return out;
}

/** Replaces an object's bytes in a page's bundle or in the shared set; returns new copies. */
function withObject(page: BundlePage, shared: Map<number, PdfObject>, replacement: PdfObject): [BundlePage, Map<number, PdfObject>] {
  const own = page.output.own.map((o) => (o.num === replacement.num ? replacement : o));
  const sh = new Map(shared);
  if (sh.has(replacement.num)) sh.set(replacement.num, replacement);
  return [{ ...page, output: { ...page.output, own } }, sh];
}

function liveRender(r: MupdfRasteriser, index: number): Uint8ClampedArray {
  return r.renderNow(index, r.bounds(index, SCALE), SCALE).pixels;
}

function rewriteStream(o: PdfObject, body: string): PdfObject {
  const s = text(o.bytes);
  const head = s.slice(0, s.indexOf('stream')).replace(/\/Length\s+\d+/, `/Length ${body.length}`);
  return { num: o.num, bytes: latin1(`${head}stream\n${body}\nendstream\nendobj\n`) };
}

describe('live document', () => {
  it('a font replaced in place stays stale in MuPDF\'s store unless the store is emptied', () => {
    const page = textDoc.pages[1]!;
    const shared = new Map(textDoc.resources.objects.map((o) => [o.num, o]));
    const fonts = page.output.needs.filter((n) => scanObject(shared.get(n)!.bytes, 0).type === 'Font');
    const [f1, f2] = fonts as [number, number];
    // object f1 now holds f2's dictionary
    const swapped: PdfObject = { num: f1, bytes: latin1(text(shared.get(f2)!.bytes).replace(/^\d+ 0 obj/, `${f1} 0 obj`)) };
    const [, sh2] = withObject(page, shared, swapped);
    const expected = freshRender(page, (n) => sh2.get(n));

    for (const purge of [false, true]) {
      const r = new MupdfRasteriser({ strategy: 'live', feeder: new LiveFeeder({ purge }) });
      r.setResources(0, textDoc.resources.objects);
      r.setPage(1, page);
      const before = liveRender(r, 1);
      r.setResources(1, [swapped]);
      r.setPage(1, { ...page, epoch: 1 });
      const after = liveRender(r, 1);
      if (purge) {
        expect(samePixels(after, expected)).toBe(true);
        expect(r.feeder.last.purged).toBe(true);
      } else {
        // The canary: if this fails, pdf_update_object now evicts cached fonts and the purge in
        // LiveFeeder can be made unnecessary.
        expect(samePixels(after, before)).toBe(true);
        expect(samePixels(after, expected)).toBe(false);
      }
      r.dispose();
    }
  });

  it('a shading replaced in place is purged too; a form XObject and a content stream need no purge', () => {
    const page = tikz.pages[0]!;
    const shared = new Map(tikz.resources.objects.map((o) => [o.num, o]));
    const byKind = (pred: (i: ReturnType<typeof scanObject>) => boolean): PdfObject =>
      page.output.own.find((o) => pred(scanObject(o.bytes, 0)))!;
    const shading = byKind((i) => i.keys.has('ShadingType'));
    const form = byKind((i) => i.subtype === 'Form');
    const contents = page.output.own.find((o) => o.num === Number(/\/Contents (\d+) 0 R/.exec(text(page.output.own.find((x) => x.num === page.output.page)!.bytes))![1]))!;
    expect(cachedKind(shading.bytes)).toBe(true);
    expect(cachedKind(form.bytes)).toBe(false);
    expect(cachedKind(contents.bytes)).toBe(false);

    // shading: halve every colour coordinate's range by changing /Decode; any visible change will do
    const shadingText = text(shading.bytes);
    const newShading: PdfObject = { num: shading.num, bytes: latin1(shadingText.replace(/\/Decode\s*\[([^\]]*)\]/, (_m, d: string) => {
      const v = d.trim().split(/\s+/).map(Number);
      return `/Decode [${v.map((x, i) => (i >= 4 ? x / 2 : x)).join(' ')}]`;
    })) };
    expect(text(newShading.bytes)).not.toBe(shadingText);
    const newForm = rewriteStream(form, '0 0 1 rg 0 0 100 100 re f');
    const newContents = rewriteStream(contents, '1 0 0 rg 100 100 200 200 re f');

    for (const [label, replacement, needsPurge] of [
      ['shading', newShading, true],
      ['form', newForm, false],
      ['contents', newContents, false],
    ] as const) {
      const [p2, sh2] = withObject(page, shared, replacement);
      const expected = freshRender(p2, (n) => sh2.get(n));
      for (const purge of [false, true]) {
        const r = new MupdfRasteriser({ strategy: 'live', feeder: new LiveFeeder({ purge }) });
        r.setResources(0, tikz.resources.objects);
        r.setPage(0, page);
        liveRender(r, 0);
        r.setPage(0, p2);
        const after = liveRender(r, 0);
        const ok = samePixels(after, expected);
        if (purge || !needsPurge) expect(ok, `${label} purge=${purge}`).toBe(true);
        else expect(ok, `${label}: stale without purge (canary)`).toBe(false);
        expect(r.feeder.last.purged).toBe(purge && needsPurge);
        r.dispose();
      }
    }
  });

  it('moves its catalog when the engine uses that number, and switches pages in one document', () => {
    const shared = new Map(textDoc.resources.objects.map((o) => [o.num, o]));
    const store = new ResourceStore();
    store.add(0, textDoc.resources.objects);
    const feeder = new LiveFeeder();
    const p0 = textDoc.pages[2]!;
    const mu = feeder.load(2, p0, store);
    void mu;
    // The catalog is one above the highest number in page 2's PDF. Give page 3 an extra own
    // object with exactly that number (an unused dictionary): the live document must move its
    // catalog and still draw both pages right.
    const maxNum = Math.max(p0.output.parent, ...p0.output.own.map((o) => o.num), ...p0.output.needs);
    const extra: PdfObject = { num: maxNum + 1, bytes: bytes(`${maxNum + 1} 0 obj\n<< /Unused true >>\nendobj\n`) };
    const p3 = textDoc.pages[3]!;
    const p3x: BundlePage = { ...p3, output: { ...p3.output, own: [...p3.output.own, extra] } };
    const r = new MupdfRasteriser({ strategy: 'live', feeder });
    r.setResources(0, textDoc.resources.objects);
    r.setPage(2, p0);
    r.setPage(3, p3x);
    for (const i of [3, 2, 3]) {
      const page = i === 2 ? p0 : p3x;
      expect(samePixels(liveRender(r, i), freshRender(page, (n) => shared.get(n))), `page ${i}`).toBe(true);
    }
    r.dispose();
  });
});

describe('live document: the page tree', () => {
  it('moves its catalog when the page tree takes that number (a picture page whose font took the old tree number)', () => {
    const shared = new Map(textDoc.resources.objects.map((o) => [o.num, o]));
    const store = new ResourceStore();
    store.add(0, textDoc.resources.objects);
    const feeder = new LiveFeeder();
    const p0 = textDoc.pages[2]!;
    // The catalog is one above the highest number in the first page's PDF; the next page names
    // its parent (the /Pages the feeder writes) with exactly that number, as the picture session's
    // pages do when the engine's next object (a font) takes the old parent's number.
    const maxNum = Math.max(p0.output.parent, ...p0.output.own.map((o) => o.num), ...p0.output.needs);
    const p1: BundlePage = { ...p0, output: { ...p0.output, parent: maxNum + 1, own: p0.output.own.map((o) => (o.num === p0.output.page ? { num: o.num, bytes: latin1(text(o.bytes).replace(/\/Parent\s+\d+\s+0\s+R/, `/Parent ${maxNum + 1} 0 R`)) } : o)) } };
    const r = new MupdfRasteriser({ strategy: 'live', feeder });
    r.setResources(0, textDoc.resources.objects);
    r.setPage(2, p0);
    expect(samePixels(liveRender(r, 2), freshRender(p0, (n) => shared.get(n)))).toBe(true);
    r.setPage(2, p1);
    expect(samePixels(liveRender(r, 2), freshRender(p1, (n) => shared.get(n)))).toBe(true);
    r.dispose();
  });
});

describe('ResourceStore', () => {
  it('resolves the newest version not later than the epoch, and prunes', () => {
    const s = new ResourceStore();
    const v = (num: number, tag: string): PdfObject => ({ num, bytes: bytes(tag) });
    s.add(0, [v(5, 'a'), v(6, 'x')]);
    s.add(2, [v(5, 'b')]);
    s.add(4, [v(5, 'c')]);
    expect(text(s.resolve(5, 0)!.bytes)).toBe('a');
    expect(text(s.resolve(5, 3)!.bytes)).toBe('b');
    expect(text(s.resolve(5, 9)!.bytes)).toBe('c');
    expect(s.resolve(7, 9)).toBeUndefined();
    s.prune([3, 4]);
    expect(s.resolve(5, 0)).toBeUndefined();
    expect(text(s.resolve(5, 3)!.bytes)).toBe('b');
    expect(text(s.resolve(6, 3)!.bytes)).toBe('x');
  });
});
