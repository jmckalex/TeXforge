// Synthetic memory for the checkpoint benchmarks: a 128 MiB image and a per-page-of-typesetting
// mutation shaped like docs/15-verified-findings.md §4 (pdfTeX): about 1.7 MiB of 4 KiB pages in
// thirteen 1 MiB regions, three of them heavily, with about 7 % of the bytes of a dirty page changed.

export const PAGE = 4096;
export const MiB = 1 << 20;

/** mulberry32: a small deterministic generator. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every byte pseudo-random: the worst case for comparison and copy (no zero pages). */
export function denseImage(bytes: number, seed = 1): Uint8Array {
  const m = new Uint8Array(bytes);
  const w = new Uint32Array(m.buffer);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < w.length; i++) {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    w[i] = x;
  }
  return m;
}

export interface Mutation {
  /** Sorted indices of the 4 KiB pages that were changed. */
  pages: number[];
  /** One byte per page, 1 where changed: a DirtyHint's cards. */
  cards: Uint8Array;
}

/**
 * Change about `targetPages` pages (default 435, 1.7 MiB) in place: thirteen distinct 1 MiB regions,
 * three heavy (about 28 % of their pages each) and ten light (7 or 8 pages each). Every chosen page
 * gets a few runs of changed bytes, about 7 % of the page in all.
 */
export function typesetOnePage(mem: Uint8Array, seed: number, targetPages = 435): Mutation {
  const r = rng(seed);
  const regions = mem.length / MiB;
  const chosen = new Set<number>();
  while (chosen.size < Math.min(13, regions)) chosen.add(Math.floor(r() * regions));
  const order = [...chosen];
  const heavy = order.slice(0, 3);
  const light = order.slice(3);
  const lightEach = Math.round((targetPages * 0.17) / Math.max(1, light.length));
  const heavyEach = Math.round((targetPages - lightEach * light.length) / Math.max(1, heavy.length));
  const dirty = new Set<number>();
  const pick = (region: number, n: number): void => {
    const base = region * (MiB / PAGE);
    const per = MiB / PAGE;
    let added = 0;
    while (added < n) {
      const p = base + Math.floor(r() * per);
      if (p * PAGE < mem.length && !dirty.has(p)) { dirty.add(p); added++; }
    }
  };
  for (const g of heavy) pick(g, heavyEach);
  for (const g of light) pick(g, lightEach);
  const pages = [...dirty].sort((a, b) => a - b);
  const cards = new Uint8Array(mem.length / PAGE);
  for (const p of pages) {
    cards[p] = 1;
    const off = p * PAGE;
    for (let run = 0; run < 4; run++) {
      const start = Math.floor(r() * (PAGE - 80));
      const len = 40 + Math.floor(r() * 64);
      for (let i = 0; i < len && start + i < PAGE; i++) mem[off + start + i] = (mem[off + start + i]! + 1 + Math.floor(r() * 255)) & 0xff;
    }
  }
  return { pages, cards };
}

export interface Timing { best: number; median: number; runs: number[] }

export function timeIt(runs: number, fn: () => void, setup?: () => void): Timing {
  const t: number[] = [];
  for (let i = 0; i < runs; i++) {
    setup?.();
    const t0 = performance.now();
    fn();
    t.push(performance.now() - t0);
  }
  const s = [...t].sort((a, b) => a - b);
  return { best: s[0]!, median: s[s.length >> 1]!, runs: t };
}

export const fmt = (t: Timing): string => `best ${t.best.toFixed(2)} ms, median ${t.median.toFixed(2)} ms (n=${t.runs.length})`;
