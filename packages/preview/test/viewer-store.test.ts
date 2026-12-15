/**
 * Shared objects by number and epoch, end to end through the raster worker's core (one live MuPDF
 * document, as in the app): a font number the engine reused after a rollback must not corrupt a
 * stale page that is still displayed.
 *
 * The fixture's `long` and `long-grow` builds stand for the runs before and after a rollback: the
 * grow variant inserts text in section 1, so 56 shared objects (fonts among them) have other bytes
 * under the same numbers, and 13 numbers are new.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import type { Page, PdfObject } from '@texforge/protocol';
import { splitPdf, type SplitResult } from '../src/assemble/split.ts';
import { drawTile, pageTile } from '../src/raster/draw.ts';
import { danglingRefs } from '../src/raster/feed.ts';
import type { Tile } from '../src/raster/types.ts';
import type { RenderRequest } from '../src/worker/messages.ts';
import { RasterCore } from '../src/worker/core.ts';
import { DocumentModel } from '../src/viewer/model.ts';
import { buildFixtureDocs, fixturePath } from './fixture/build.ts';
import { samePixels } from './helpers.ts';

const SCALE = 1.5;
let base: SplitResult;
let grow: SplitResult;
let basePdf: Uint8Array;
let growPdf: Uint8Array;

beforeAll(() => {
  buildFixtureDocs();
  basePdf = new Uint8Array(readFileSync(fixturePath('long', 'pdf')));
  growPdf = new Uint8Array(readFileSync(fixturePath('long-grow', 'pdf')));
  base = splitPdf(basePdf);
  grow = splitPdf(growPdf);
}, 300_000);

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** The whole PDF's page, drawn the rasteriser's way: the oracle. */
function reference(pdf: Uint8Array, index: number): Uint8ClampedArray {
  const doc = mupdf.Document.openDocument(pdf, 'application/pdf');
  try {
    const p = doc.loadPage(index);
    const out = drawTile(p, pageTile(p, SCALE), SCALE).pixels;
    p.destroy();
    return out;
  } finally {
    doc.destroy();
  }
}

let job = 1;
let lastBounds: Tile | null = null;
function render(core: RasterCore, index: number, version: number, rect?: Tile, list = false): Uint8ClampedArray {
  const req: RenderRequest = { job: job++, index, version, scale: SCALE, rect: rect ?? { x: 0, y: 0, width: 0, height: 0 }, list, priority: 1 };
  if (!rect) {
    // the whole page: ask the core for its bounds first
    core.receive({ type: 'render', requests: [{ ...req, rect: { x: 0, y: 0, width: 1, height: 1 } }] });
    const probe = core.next();
    if (!probe || probe.kind !== 'render') throw new Error('no job');
    req.rect = core.render(probe, () => null).bounds;
    lastBounds = req.rect;
  }
  core.receive({ type: 'render', requests: [req] });
  const j = core.next();
  if (!j || j.kind !== 'render') throw new Error('no job');
  return core.render(j, (pixels) => pixels.slice()).value;
}

const pageAt = (s: SplitResult, i: number, epoch: number): Page => ({ ...s.pages[i]!, epoch });

describe('shared objects by number and epoch', () => {
  it('the grow build reuses shared numbers with other bytes (the situation under test)', () => {
    const b = new Map(base.resources.objects.map((o) => [o.num, o.bytes]));
    const reused = grow.resources.objects.filter((o) => b.has(o.num) && !same(b.get(o.num)!, o.bytes));
    const fonts = reused.filter((o) => /\/Type\s*\/Font/.test(new TextDecoder('latin1').decode(o.bytes.subarray(0, 400))));
    expect(reused.length).toBeGreaterThan(20);
    expect(fonts.length).toBeGreaterThan(0);
  });

  it('a stale page still displayed draws exactly as before after the rollback reused its font numbers', () => {
    const core = new RasterCore();
    try {
      const STALE = 30;
      core.receive({ type: 'resources', epoch: 1, objects: base.resources.objects });
      core.receive({ type: 'page', index: STALE, version: 1, page: pageAt(base, STALE, 1), sentAt: 0 });
      const before = render(core, STALE, 1);
      expect(samePixels(before, reference(basePdf, STALE))).toBe(true);

      // Rollback to epoch 2: the store gives out, at the new epoch, every shared object whose
      // bytes differ from the newest given out (handover/preview-backend.md, takeChanges).
      const given = new Map(base.resources.objects.map((o) => [o.num, o.bytes]));
      const changed: PdfObject[] = grow.resources.objects.filter((o) => !given.has(o.num) || !same(given.get(o.num)!, o.bytes));
      core.receive({ type: 'resources', epoch: 2, objects: changed });
      for (const i of [0, 1, 2]) {
        core.receive({ type: 'page', index: i, version: 10 + i, page: pageAt(grow, i, 2), sentAt: 0 });
        expect(samePixels(render(core, i, 10 + i), reference(growPdf, i)), `new page ${i}`).toBe(true);
      }

      // The stale page (epoch 1) is drawn again, as after a zoom: same pixels, whole and as a tile.
      const again = render(core, STALE, 1);
      expect(samePixels(again, before)).toBe(true);
      const tile = { x: 100, y: 300, width: 400, height: 250 };
      const t = render(core, STALE, 1, tile, true);
      const expected = new Uint8ClampedArray(tile.width * tile.height * 4);
      const w = lastBounds!.width;
      for (let y = 0; y < tile.height; y++) expected.set(before.subarray(((tile.y + y) * w + tile.x) * 4, ((tile.y + y) * w + tile.x + tile.width) * 4), y * tile.width * 4);
      expect(samePixels(t, expected)).toBe(true);

      // The grow build's reused numbers happen to draw page 30 the same either way, so: a second
      // rollback (epoch 3) after which the engine gave the number of one of page 30's fonts to
      // another font. A page of epoch 3 that uses it is drawn, then the stale page again.
      const dec = new TextDecoder('latin1');
      const isFont = (o: PdfObject): boolean => /\/Type\s*\/Font\b/.test(dec.decode(o.bytes.subarray(0, 300))) && /\/BaseFont/.test(dec.decode(o.bytes.subarray(0, 300)));
      const baseFont = (o: PdfObject): string => /\/BaseFont\s*\/([^\s/<>\[\]]+)/.exec(dec.decode(o.bytes.subarray(0, 300)))?.[1] ?? '';
      const a = base.pages[STALE]!.output.needs.map((n) => base.resources.objects.find((o) => o.num === n)!).find(isFont)!;
      const b = base.resources.objects.find((o) => isFont(o) && baseFont(o) !== baseFont(a))!;
      expect(a && b).toBeTruthy();
      const reused: PdfObject = { num: a.num, bytes: Uint8Array.from(dec.decode(b.bytes).replace(/^\d+ 0 obj/, `${a.num} 0 obj`), (c) => c.charCodeAt(0)) };
      core.receive({ type: 'resources', epoch: 3, objects: [reused] });
      core.receive({ type: 'page', index: 58, version: 20, page: pageAt(base, STALE, 3), sentAt: 0 });
      const wrong = render(core, 58, 20);
      // The check has teeth: resolved at the new epoch (what a store by number alone would do),
      // the page draws something else.
      expect(samePixels(wrong, before)).toBe(false);
      expect(samePixels(render(core, STALE, 1), before)).toBe(true);

      // And the new run's page at that index, once it comes, is the grow build's.
      core.receive({ type: 'page', index: STALE, version: 2, page: pageAt(grow, STALE, 2), sentAt: 0 });
      expect(samePixels(render(core, STALE, 2), reference(growPdf, STALE))).toBe(true);
    } finally {
      core.dispose();
    }
  }, 120_000);

  it('pruning keeps what held pages can reach and drops the superseded versions', () => {
    const model = new DocumentModel();
    model.apply({ type: 'resources', epoch: 1, objects: base.resources.objects });
    model.apply(pageAt(base, 30, 1));
    const given = new Map(base.resources.objects.map((o) => [o.num, o.bytes]));
    const changed = grow.resources.objects.filter((o) => !given.has(o.num) || !same(given.get(o.num)!, o.bytes));
    model.apply({ type: 'invalidated', epoch: 2, from: 0, total: 61 });
    model.apply({ type: 'resources', epoch: 2, objects: changed });
    model.apply(pageAt(grow, 0, 2));
    const font = changed.find((o) => given.has(o.num))!;
    // While page 30 of epoch 1 is held, both versions resolve.
    model.store.prune(model.liveEpochs());
    expect(same(model.store.resolve(font.num, 1)!.bytes, given.get(font.num)!)).toBe(true);
    expect(same(model.store.resolve(font.num, 2)!.bytes, font.bytes)).toBe(true);
    // Page 30 re-sent at epoch 2: epoch 1 is no longer live, its version goes.
    model.apply(pageAt(grow, 30, 2));
    for (let i = 1; i < 61; i++) if (model.page(i)?.epoch === 1) model.apply(pageAt(grow, i, 2));
    expect(model.liveEpochs()).toEqual([2]);
    model.store.prune(model.liveEpochs());
    expect(model.store.resolve(font.num, 1)).toBeUndefined();
    expect(same(model.store.resolve(font.num, 2)!.bytes, font.bytes)).toBe(true);
  });

  it('a reference to a number the page does not carry finds nothing, not what another page left there', () => {
    // A page that names an object it does not carry (a provisional page's late ExtGState) must
    // draw as if the object were absent, even when the live document holds another object under
    // that number.
    const core = new RasterCore();
    try {
      const p = base.pages[3]!;
      const out = p.output;
      // Point the page's /Resources at a fake extra ExtGState number that is some other page's own object.
      const other = base.pages[4]!.output.own.find((o) => o.num !== base.pages[4]!.output.page)!;
      const dict = out.own.find((o) => o.num === out.page)!;
      const src = new TextDecoder('latin1').decode(dict.bytes);
      const patched = src.replace('/Resources', `/TFMissing ${other.num} 0 R /Resources`);
      const bytesOf = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
      const page3: Page = { ...p, epoch: 1, output: { ...out, own: out.own.map((o) => (o === dict ? { num: o.num, bytes: bytesOf(patched) } : o)) } };
      expect(danglingRefs(page3 as Page & { output: typeof out })).toContain(other.num);
      core.receive({ type: 'resources', epoch: 1, objects: base.resources.objects });
      core.receive({ type: 'page', index: 4, version: 1, page: pageAt(base, 4, 1), sentAt: 0 });
      render(core, 4, 1);
      core.receive({ type: 'page', index: 3, version: 2, page: page3, sentAt: 0 });
      expect(samePixels(render(core, 3, 2), reference(basePdf, 3))).toBe(true);
      // and page 4, drawn again, has its object back
      expect(samePixels(render(core, 4, 1), reference(basePdf, 4))).toBe(true);
    } finally {
      core.dispose();
    }
  }, 120_000);
});
