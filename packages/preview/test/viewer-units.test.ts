/** The viewer's small parts: the byte-capped cache, tile planning and coverage, the layout, find. */
import { describe, expect, it } from 'vitest';
import type { TextLine } from '../src/raster/types.ts';
import { ByteCache, CACHE_MAX_BYTES, CACHE_MIN_BYTES, CACHE_SCREENS, screenCacheCap } from '../src/viewer/cache.ts';
import { findInPages } from '../src/viewer/find.ts';
import { computeLayout, stepZoom, zoomFor } from '../src/viewer/layout.ts';
import { covers, planPieces, subtract } from '../src/viewer/plan.ts';

describe('screenCacheCap', () => {
  it('is CACHE_SCREENS screens of device pixels, within its bounds', () => {
    expect(screenCacheCap(800, 1000, 2)).toBe(CACHE_SCREENS * 1600 * 2000 * 4);
    expect(screenCacheCap(300, 200, 1)).toBe(CACHE_MIN_BYTES);
    expect(screenCacheCap(0, 0, 2)).toBe(CACHE_MIN_BYTES);
    expect(screenCacheCap(3000, 1800, 2)).toBe(CACHE_MAX_BYTES);
  });
});

describe('ByteCache', () => {
  it('evicts the least recently used unpinned entries down to its cap, and reports them', () => {
    const evicted: string[] = [];
    const c = new ByteCache<string, string>(100, (k) => evicted.push(k));
    c.set('a', 'A', 40);
    c.set('b', 'B', 40);
    c.touch('a');
    c.set('c', 'C', 40); // over by 20: b goes (a was used more recently)
    expect(evicted).toEqual(['b']);
    expect(c.bytes).toBe(80);
    c.pin('a', true);
    c.set('d', 'D', 70, true); // a is pinned: c goes, and the cache stays over its cap while a and d are needed
    expect(evicted).toEqual(['b', 'c']);
    expect(c.bytes).toBe(110);
    c.pin('a', false); // unpinning does not trim by itself (the owner sets every pin first)
    expect(evicted).toEqual(['b', 'c']);
    c.trim(); // a goes, d is pinned
    expect(evicted).toEqual(['b', 'c', 'a']);
    expect(c.bytes).toBe(70);
    expect(c.evicted).toBe(120);
  });

  it('delete does not call back; clear does', () => {
    const evicted: string[] = [];
    const c = new ByteCache<string, number>(10, (k) => evicted.push(k));
    c.set('x', 1, 5);
    c.set('y', 2, 5);
    expect(c.delete('x')).toBe(1);
    expect(evicted).toEqual([]);
    c.clear();
    expect(evicted).toEqual(['y']);
    expect(c.bytes).toBe(0);
  });
});

describe('planning and coverage', () => {
  it('draws small pages whole and large ones in tiles of the visible area', () => {
    expect(planPieces({ width: 1000, height: 1400 }, { x: 0, y: 0, width: 10, height: 10 }, { wholePage: 2e6, tile: 512 })).toEqual([{ x: 0, y: 0, width: 1000, height: 1400 }]);
    const tiles = planPieces({ width: 3000, height: 4000 }, { x: 600, y: 100, width: 500, height: 500 }, { wholePage: 2e6, tile: 512 });
    expect(tiles).toEqual([
      { x: 512, y: 0, width: 512, height: 512 },
      { x: 1024, y: 0, width: 512, height: 512 },
      { x: 512, y: 512, width: 512, height: 512 },
      { x: 1024, y: 512, width: 512, height: 512 },
    ]);
    const edge = planPieces({ width: 1100, height: 2000 }, null, { wholePage: 1e6, tile: 512 });
    expect(edge.at(-1)).toEqual({ x: 1024, y: 1536, width: 76, height: 464 });
  });

  it('covers: a union of rectangles covering a target, or not', () => {
    const t = { x: 0, y: 0, width: 100, height: 100 };
    expect(covers([{ x: 0, y: 0, width: 50, height: 100 }, { x: 50, y: 0, width: 50, height: 100 }], t)).toBe(true);
    expect(covers([{ x: 0, y: 0, width: 50, height: 100 }, { x: 51, y: 0, width: 49, height: 100 }], t)).toBe(false);
    expect(covers([{ x: -10, y: -10, width: 200, height: 200 }], t)).toBe(true);
    expect(subtract(t, { x: 25, y: 25, width: 50, height: 50 }).reduce((n, r) => n + r.width * r.height, 0)).toBe(10000 - 2500);
  });
});

describe('layout', () => {
  const size = (i: number): { width: number; height: number } => (i === 2 ? { width: 842, height: 595 } : { width: 595, height: 842 });

  it('stacks pages, centred, snapped to device pixels, and finds pages by position', () => {
    const l = computeLayout({ count: 5, size, zoom: 1.25, dpr: 2, viewportWidth: 1200 });
    for (let i = 0; i < 5; i++) {
      const b = l.box(i);
      expect(Number.isInteger(b.y * 2)).toBe(true);
      expect(Number.isInteger(b.x * 2)).toBe(true);
      if (i > 0) expect(b.y).toBeGreaterThan(l.box(i - 1).y + l.box(i - 1).height);
    }
    expect(l.box(2).width).toBeGreaterThan(l.box(1).width);
    expect(l.pageAt(l.box(3).y + 10)).toBe(3);
    expect(l.range(l.box(1).y + 5, l.box(3).y + 5)).toEqual({ first: 1, last: 3 });
    expect(l.scale).toBe(2.5);
  });

  it('two-up puts pairs side by side', () => {
    const l = computeLayout({ count: 4, size: () => ({ width: 595, height: 842 }), zoom: 1, dpr: 1, viewportWidth: 1400, spread: 'pairs' });
    expect(l.box(0).y).toBe(l.box(1).y);
    expect(l.box(1).x).toBeGreaterThan(l.box(0).x);
    expect(l.box(2).y).toBeGreaterThan(l.box(0).y);
  });

  it('fit width and fit page; zoom steps', () => {
    const w = zoomFor('fit-width', { width: 619, height: 500 }, { width: 595, height: 842 });
    expect(w).toBeCloseTo((619 - 24) / 595, 5);
    const p = zoomFor('fit-page', { width: 2000, height: 866 }, { width: 595, height: 842 });
    expect(p).toBeCloseTo((866 - 24) / 842, 5);
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1.05, -1)).toBe(1);
  });
});

describe('find in preview', () => {
  const line = (text: string, y: number): TextLine => {
    const quads = new Float32Array(text.length * 8);
    for (let i = 0; i < text.length; i++) {
      const x0 = 72 + i * 5;
      quads.set([x0, y, x0 + 5, y, x0, y + 10, x0 + 5, y + 10], i * 8);
    }
    return { text, bbox: [72, y, 72 + text.length * 5, y + 10], quads };
  };

  it('finds across case, accents and a hyphenated line break', () => {
    const pages = new Map<number, TextLine[]>([
      [0, [line('Le Café de la Gare', 100), line('a long hyphen-', 120), line('ated word', 130)]],
      [3, [line('another cafe', 100)]],
    ]);
    const hits = findInPages(pages, 'café');
    expect(hits.map((h) => h.index)).toEqual([0, 3]);
    expect(findInPages(pages, 'hyphenated').length).toBe(1);
    expect(findInPages(pages, 'nothing here').length).toBe(0);
  });
});
