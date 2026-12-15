/**
 * Gate 1 of M7a (docs/13-milestones.md), the pixel oracle of docs/12-testing.md §3: every page of
 * each test document, drawn from its assembled bundle, is bit-identical to the same page drawn by
 * the same MuPDF from the whole original PDF. Checked for the plain assembler, and for each
 * feeding strategy through a keystroke (the variant build) and back.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import { assemblePage } from '../src/assemble/assemble.ts';
import { splitPdf, type SplitResult } from '../src/assemble/split.ts';
import { drawTile, pageTile } from '../src/raster/draw.ts';
import { MupdfRasteriser } from '../src/raster/rasteriser.ts';
import type { Strategy } from '../src/raster/types.ts';
import { ensureDocs, readDoc, samePixels, toPixmapRGB, wholeRenders } from './helpers.ts';

const DOCS = ['text', 'math', 'tikz', 'rotate'] as const;
const HAS_VARIANT = new Set(['text', 'math', 'tikz']);
const SCALE = 2; // 144 dpi

interface Fixture {
  versions: Array<{ bytes: Uint8Array; split: SplitResult; whole: Uint8ClampedArray[] }>;
}
const fixtures = new Map<string, Fixture>();

beforeAll(() => {
  ensureDocs();
  for (const d of DOCS) {
    const names = HAS_VARIANT.has(d) ? [d, `${d}-v`] : [d];
    fixtures.set(d, {
      versions: names.map((n) => {
        const bytes = readDoc(n);
        return { bytes, split: splitPdf(bytes), whole: wholeRenders(bytes, SCALE) };
      }),
    });
  }
}, 300_000);

describe('a page drawn from its bundle equals the page drawn from the whole PDF', () => {
  it.each(DOCS.flatMap((d) => (HAS_VARIANT.has(d) ? [d, `${d}-v`] : [d])))('%s, every page, page.toPixmap at 144 dpi', (name) => {
    const bytes = readDoc(name);
    const sp = splitPdf(bytes);
    const shared = new Map(sp.resources.objects.map((o) => [o.num, o]));
    const whole = mupdf.Document.openDocument(bytes, 'application/pdf');
    try {
      expect(sp.pages.length).toBe(whole.countPages());
      for (const p of sp.pages) {
        const doc = mupdf.Document.openDocument(assemblePage(p.output, (n) => shared.get(n)).bytes, 'application/pdf');
        try {
          expect(doc.asPDF()!.wasRepaired()).toBe(false);
          const a = toPixmapRGB(whole, p.index, SCALE);
          const b = toPixmapRGB(doc, 0, SCALE);
          expect([b.w, b.h]).toEqual([a.w, a.h]);
          expect(samePixels(a.pixels, b.pixels), `${name} page ${p.index}`).toBe(true);
        } finally {
          doc.destroy();
        }
      }
    } finally {
      whole.destroy();
    }
  });
});

describe.each(['fresh', 'incremental', 'live'] as Strategy[])('strategy %s', (strategy) => {
  it.each(DOCS)('%s: every page, through a keystroke and back, equals the whole PDF', (d) => {
    const fx = fixtures.get(d)!;
    for (const displayList of [false, true]) {
      const r = new MupdfRasteriser({ strategy, displayList });
      try {
        // original (epoch 0), variant (epoch 1), original again (epoch 0 pages, newest resources ≤ 0)
        const sequence = fx.versions.length > 1 ? [0, 1, 0] : [0];
        for (const v of sequence) {
          const { split, whole } = fx.versions[v]!;
          r.setResources(v, split.resources.objects);
          for (const p of split.pages) {
            r.setPage(p.index, { ...p, epoch: v });
            const bm = r.renderNow(p.index, r.bounds(p.index, SCALE), SCALE);
            expect(samePixels(bm.pixels, whole[p.index]!), `${d} v${v} page ${p.index} list=${displayList}`).toBe(true);
          }
        }
      } finally {
        r.dispose();
      }
    }
  });
});

describe('tiles', () => {
  it.each(DOCS)('%s: a 512-pixel tile from the bundle equals the same tile from the whole PDF', (d) => {
    const { bytes, split } = fixtures.get(d)!.versions[0]!;
    const whole = mupdf.Document.openDocument(bytes, 'application/pdf');
    const r = new MupdfRasteriser({ strategy: 'live', displayList: true });
    try {
      r.setResources(0, split.resources.objects);
      for (const p of split.pages) {
        r.setPage(p.index, p);
        const wp = whole.loadPage(p.index);
        const full = pageTile(wp, SCALE);
        for (let y = full.y; y < full.y + full.height; y += 512) {
          for (let x = full.x; x < full.x + full.width; x += 512) {
            const t = { x, y, width: 512, height: 512 };
            expect(samePixels(r.renderNow(p.index, t, SCALE).pixels, drawTile(wp, t, SCALE).pixels), `${d} p${p.index} ${x},${y}`).toBe(true);
          }
        }
        wp.destroy();
      }
    } finally {
      r.dispose();
      whole.destroy();
    }
  });

  // Not an oracle, a recorded property of MuPDF: text and line art drawn tile by tile are the
  // whole-page drawing cut up; shadings and scaled images are not quite (they are sampled over the
  // clipped area). handover/preview.md records the size of the difference.
  it('text pages drawn in tiles are the whole-page drawing cut up', () => {
    const { bytes } = fixtures.get('text')!.versions[0]!;
    const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
    try {
      const p = doc.loadPage(1);
      const full = pageTile(p, SCALE);
      const whole = drawTile(p, full, SCALE);
      for (let y = 0; y < full.height; y += 512) {
        for (let x = 0; x < full.width; x += 512) {
          const t = { x, y, width: Math.min(512, full.width - x), height: Math.min(512, full.height - y) };
          const bm = drawTile(p, t, SCALE);
          for (let row = 0; row < t.height; row++) {
            const a = bm.pixels.subarray(row * t.width * 4, (row + 1) * t.width * 4);
            const o = ((y + row) * full.width + x) * 4;
            expect(samePixels(a, whole.pixels.subarray(o, o + t.width * 4))).toBe(true);
          }
        }
      }
      p.destroy();
    } finally {
      doc.destroy();
    }
  });
});
