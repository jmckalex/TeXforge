// The checkpoint store's edges and accounting: errors, sharing, the zero page, giant deltas,
// keyframe placement, and the eviction interface (docs/06 §2–§6).
import { describe, expect, it } from 'vitest';
import { LEAF_BYTES, PagedCheckpointStore } from '../../src/checkpoint/index.ts';
import { initialMemory, PAGE } from './model.ts';

const MiB = 1 << 20;
const xor = (a: Uint8Array, i: number, v: number): void => { a[i] = a[i]! ^ v; };
const LEAF = 256;

/** Dense memory: every page nonzero. */
function dense(pages: number, seed = 1): Uint8Array {
  const m = new Uint8Array(pages * PAGE);
  let x = seed | 1;
  for (let i = 0; i < m.length; i += 4) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; m[i] = x | 1; m[i + 1] = x >>> 8; }
  return m;
}

describe('checkpoint store: contract edges', () => {
  it('refuses memory that is not whole pages, memory smaller than its base, and too-small restore targets', () => {
    const s = new PagedCheckpointStore();
    expect(() => s.take(new Uint8Array(PAGE + 1), null)).toThrow(RangeError);
    const a = s.take(new Uint8Array(4 * PAGE), null);
    expect(() => s.take(new Uint8Array(3 * PAGE), a)).toThrow(/smaller than its base/);
    expect(() => s.restore(a, new Uint8Array(3 * PAGE), null)).toThrow(/grow it first/);
    expect(() => s.restore(a, new Uint8Array(4 * PAGE + 7), null)).toThrow(RangeError);
    expect(s.byteLength(a)).toBe(4 * PAGE);
  });

  it('unknown and released ids are errors; retain and release count', () => {
    const s = new PagedCheckpointStore();
    expect(() => s.release(1)).toThrow(/does not exist/);
    const a = s.take(dense(8), null);
    s.retain(a);
    s.release(a);
    expect(s.has(a)).toBe(true);
    s.release(a);
    expect(s.has(a)).toBe(false);
    expect(() => s.release(a)).toThrow();
    expect(() => s.restore(a, new Uint8Array(8 * PAGE), null)).toThrow();
    expect(() => s.byteLength(a)).toThrow();
    expect(s.stats().pagesLive).toBe(0);
  });

  it('a zero-length memory is a checkpoint like any other', () => {
    const s = new PagedCheckpointStore();
    const a = s.take(new Uint8Array(0), null);
    expect(s.byteLength(a)).toBe(0);
    expect(s.restore(a, new Uint8Array(0), null)).toBe(0);
    const b = s.deserialize(s.serialize(a));
    expect(s.byteLength(b)).toBe(0);
    s.release(a); s.release(b);
    s.audit();
  });
});

describe('checkpoint store: sharing', () => {
  it('an unchanged take shares every leaf and stores nothing new', () => {
    const s = new PagedCheckpointStore();
    const m = dense(3 * LEAF + 17);
    const a = s.take(m, null);
    const before = s.stats();
    const b = s.take(m, a);
    expect(s.lastTake).toMatchObject({ changedPages: 0, newLeaves: 0, sharedLeaves: 4 });
    expect(s.stats().pagesLive).toBe(before.pagesLive);
    expect(s.stats().bytesLive).toBe(before.bytesLive);
    s.release(a);
    const r = new Uint8Array(m.length);
    s.restore(b, r, null);
    expect(Buffer.compare(r, m)).toBe(0);
  });

  it('pages changed in thirteen 1 MiB regions allocate thirteen leaves and the changed pages (docs/06 §2)', () => {
    const s = new PagedCheckpointStore();
    const m = dense(128 * LEAF);          // 128 MiB
    const a = s.take(m, null);
    const before = s.stats();
    const regions = [0, 8, 9, 11, 16, 21, 55, 56, 57, 59, 62, 100, 127];
    let changed = 0;
    for (const g of regions) for (let k = 0; k < (g === 56 ? 150 : 7); k++) { xor(m, (g * LEAF + k * 1) * PAGE + 100, 0xff); changed++; }
    s.take(m, a);
    expect(s.lastTake).toMatchObject({ changedPages: changed, newLeaves: 13, sharedLeaves: 115, giant: false });
    const after = s.stats();
    expect(after.pagesLive - before.pagesLive).toBe(changed);
    expect(after.bytesLive - before.bytesLive).toBe(changed * PAGE + 13 * LEAF_BYTES);
  });

  it('a page that becomes zero is the zero page, not a copy', () => {
    const s = new PagedCheckpointStore();
    const m = dense(LEAF);
    const a = s.take(m, null);
    m.fill(0, 5 * PAGE, 9 * PAGE);
    const b = s.take(m, a);
    expect(s.lastTake!.changedPages).toBe(4);
    s.release(a);
    expect(s.stats().pagesLive).toBe(LEAF - 4);
    const r = new Uint8Array(m.length).fill(0x77);
    s.restore(b, r, null);
    expect(Buffer.compare(r, m)).toBe(0);
  });

  it('growth: new pages are stored, zero ones as the zero page; the length is recorded', () => {
    const s = new PagedCheckpointStore();
    const m = dense(100);
    const a = s.take(m, null);
    const g = new Uint8Array(400 * PAGE);
    g.set(m);
    g[300 * PAGE] = 1;
    const b = s.take(g, a);
    expect(s.lastTake!.changedPages).toBe(1);
    expect(s.byteLength(b)).toBe(400 * PAGE);
    const r = new Uint8Array(400 * PAGE).fill(9);
    s.restore(b, r, null);
    expect(Buffer.compare(r, g)).toBe(0);
    // Restoring the smaller one into the larger memory leaves the excess (zeroExcess is off).
    s.restore(a, r, null);
    expect(Buffer.compare(r.subarray(0, m.length), m)).toBe(0);
    expect(r[300 * PAGE]).toBe(1);
  });

  it('restore() picks the hinted differential path only with both current and a hint', () => {
    const s = new PagedCheckpointStore();
    const m = dense(600);
    const a = s.take(m, null);
    xor(m, 7, 1);
    const b = s.take(m, a);
    const r = m.slice();
    s.restore(a, r, null);
    expect(s.lastRestore).toMatchObject({ strategy: 'full', bytesWritten: 600 * PAGE });
    expect(s.restore(b, r, a, { cards: new Uint8Array(600) })).toBe(PAGE);
    expect(s.lastRestore!.strategy).toBe('hint');
    expect(Buffer.compare(r, m)).toBe(0);
    s.restore(a, r, b);
    expect(s.lastRestore!.strategy).toBe('full');
  });
});

describe('checkpoint store: giant deltas and keyframes (docs/06 §6)', () => {
  it('a take changing more than a quarter of memory is a giant delta, kept raw; a take with no base is not giant', () => {
    const s = new PagedCheckpointStore();
    const m = dense(400);
    const a = s.take(m, null);
    expect(s.lastTake!.giant).toBe(false);
    for (let p = 0; p < 101; p++) xor(m, p * PAGE, 0x55);
    const b = s.take(m, a);
    expect(s.lastTake!.giant).toBe(true);
    expect(s.info(b).keyframe).toBe(true);
    expect(s.freeze(b)).toBe(false);
    xor(m, 0, 1);
    const c = s.take(m, b);
    expect(s.lastTake!.giant).toBe(false);
    expect(s.freeze(c)).toBe(true);
  });

  it('every sixteenth checkpoint of a frozen chain stays raw', () => {
    const s = new PagedCheckpointStore({ slabBytes: 1 << 17 });
    const m = initialMemory(300, 3);
    const ids: number[] = [];
    let base: number | null = null;
    for (let i = 0; i < 40; i++) {
      xor(m, (i * 37 % 300) * PAGE + i, 0x5a);
      base = s.take(m, base);
      ids.push(base);
    }
    expect(s.freezeIdle({ keepRecent: 0 })).toBe(37);
    const raw = ids.filter((id) => !s.info(id).cold).map((id) => s.info(id).depth);
    expect(raw).toEqual([0, 16, 32]);
    expect(Math.max(...ids.map((id) => s.info(id).chain))).toBe(15);
    // The chain grows and is frozen again: the pattern continues.
    for (let i = 40; i < 70; i++) {
      xor(m, (i * 37 % 300) * PAGE + i, 0x5a);
      base = s.take(m, base);
      ids.push(base);
    }
    s.freezeIdle({ keepRecent: 0 });
    expect(ids.filter((id) => !s.info(id).cold).map((id) => s.info(id).depth)).toEqual([0, 16, 32, 48, 64]);
    s.audit();
  });

  it('freezeIdle keeps the most recently used raw and respects its time budget', () => {
    const s = new PagedCheckpointStore({ slabBytes: 1 << 17 });
    const m = initialMemory(300, 4);
    let base: number | null = null;
    const ids: number[] = [];
    for (let i = 0; i < 10; i++) { xor(m, i * PAGE, 1); base = s.take(m, base); ids.push(base); }
    s.restore(ids[3]!, new Uint8Array(m.length), null);
    s.freezeIdle({ keepRecent: 2 });
    expect(s.info(ids[3]!).cold).toBe(false);       // used last
    expect(s.info(ids[9]!).cold).toBe(false);       // taken last
    expect(s.info(ids[5]!).cold).toBe(true);
    expect(s.freezeIdle({ keepRecent: 0, budgetMs: -1 })).toBe(0);
  });

  it('freezeIdle leaves raw the checkpoints it is told to keep (the conductor\'s, near the cursor)', () => {
    const s = new PagedCheckpointStore({ slabBytes: 1 << 17 });
    const m = initialMemory(300, 4);
    let base: number | null = null;
    const ids: number[] = [];
    for (let i = 0; i < 10; i++) { xor(m, i * PAGE, 1); base = s.take(m, base); ids.push(base); }
    s.freezeIdle({ keepRecent: 0, keep: [ids[4]!, ids[7]!] });
    expect(s.info(ids[4]!).cold).toBe(false);
    expect(s.info(ids[7]!).cold).toBe(false);
    expect(s.info(ids[5]!).cold).toBe(true);
    s.audit();
  });
});

describe('checkpoint store: cap and eviction (docs/06 §6)', () => {
  it('reports bytes over the cap and frees what it is told to; freed estimates are exact for raw checkpoints', () => {
    const s = new PagedCheckpointStore({ capBytes: 2 * MiB, slabBytes: 1 << 17 });
    const m = initialMemory(512, 11);
    let base: number | null = null;
    const ids: number[] = [];
    for (let i = 0; i < 8; i++) {
      for (let k = 0; k < 40; k++) xor(m, ((i * 97 + k * 13) % 512) * PAGE + k, 0xa5);
      base = s.take(m, base);
      ids.push(base);
    }
    const st = s.stats();
    expect(s.overCap()).toBe(st.bytesLive + st.bytesCold - 2 * MiB);
    const order = s.evictionCandidates();
    expect(order.map((c) => c.id).sort()).toEqual([...ids].sort());
    for (let i = 1; i < order.length; i++) expect(order[i - 1]!.freed).toBeGreaterThanOrEqual(order[i]!.freed);
    // Release the cheapest until under the cap; each release frees exactly its estimate.
    while (s.overCap() > 0) {
      const victim = s.evictionCandidates()[0]!;
      const before = s.stats().bytesLive;
      s.release(victim.id);
      expect(before - s.stats().bytesLive).toBe(victim.freed);
    }
    expect(s.stats().bytesLive + s.stats().bytesCold).toBeLessThanOrEqual(2 * MiB);
    s.audit();
  });

  it('a cold checkpoint costs far less than its raw pages, and info() says what it holds', () => {
    const s = new PagedCheckpointStore();
    const m = initialMemory(2048, 12);
    const a = s.take(m, null);
    for (let k = 0; k < 400; k++) xor(m, ((k * 131) % 2048) * PAGE + (k % 4000), 0x11);
    const b = s.take(m, a);
    xor(m, 0, 1);
    s.take(m, b);
    const raw = s.info(b);
    expect(raw.cold).toBe(false);
    expect(s.freeze(b)).toBe(true);
    const cold = s.info(b);
    expect(cold).toMatchObject({ cold: true, chain: 1, ownBytes: 0 });
    expect(cold.coldBytes).toBeGreaterThan(0);
    expect(cold.coldBytes).toBeLessThan(400 * PAGE / 20);
    expect(s.stats().bytesCold).toBe(cold.coldBytes);
  });
});

describe('checkpoint store: slab compaction (docs/06 §2)', () => {
  it('released checkpoints leave sparse slabs; compaction empties them, gives them back and changes no checkpoint', () => {
    const SLAB = 1 << 17;                        // 32 slots
    const s = new PagedCheckpointStore({ slabBytes: SLAB });
    const m = dense(64, 31);
    const ids: number[] = [];
    const snaps: Uint8Array[] = [];
    let base: number | null = null;
    for (let i = 0; i < 40; i++) {
      // the same pages each time, so that each checkpoint's changed pages are its own
      for (let k = 0; k < 8; k++) xor(m, k * 8 * PAGE + i, 0x5a);
      base = s.take(m, base);
      ids.push(base);
      snaps.push(m.slice());
    }
    const full = s.stats();
    // Every other one goes: their private pages are scattered over every slab.
    s.releaseMany(ids.filter((_, i) => i % 2 === 1 && i < 39));
    const sparse = s.stats();
    expect(sparse.slabs).toBe(full.slabs);
    expect(sparse.pagesLive).toBeLessThan(full.pagesLive);
    const given = s.compact();
    const after = s.stats();
    expect(given).toBeGreaterThan(0);
    expect(after.slabs).toBe(sparse.slabs - given);
    expect(after.bytesReserved).toBe(sparse.bytesReserved - given * SLAB);
    expect(after.pagesLive).toBe(sparse.pagesLive);
    // The slabs left hold the live pages with less than a slab's worth of free slots besides the zero page.
    expect(after.bytesReserved - after.pagesLive * PAGE).toBeLessThan(2 * SLAB);
    s.audit();
    for (const [i, id] of ids.entries()) {
      if (!s.has(id)) continue;
      const r = new Uint8Array(m.length);
      s.restore(id, r, null);
      expect(Buffer.compare(r, snaps[i]!), `checkpoint ${i}`).toBe(0);
    }
    // Takes against a compacted base still share its pages.
    const last = ids[ids.length - 1]!;
    const again = s.take(snaps[snaps.length - 1]!, last);
    expect(s.lastTake!.changedPages).toBe(0);
    s.release(again);
    expect(s.compact()).toBe(0);                 // nothing more to give back
  });

  it('a budget of 0 empties one slab per call; an empty spare goes as it is', () => {
    const SLAB = 1 << 17;
    const s = new PagedCheckpointStore({ slabBytes: SLAB });
    const m = dense(96, 32);
    const ids: number[] = [];
    let base: number | null = null;
    for (let i = 0; i < 30; i++) { for (let k = 0; k < 8; k++) xor(m, k * 12 * PAGE + i, 0x33); base = s.take(m, base); ids.push(base); }
    s.releaseMany(ids.filter((_, i) => i % 3 !== 0 && i < 29));
    const before = s.stats().slabs;
    expect(s.compact({ budgetMs: 0 })).toBe(1);
    expect(s.stats().slabs).toBe(before - 1);
    while (s.compact({ budgetMs: 0 }) > 0);
    s.audit();
    // Releasing everything leaves a spare, which compaction drops: only slab 0 (the zero page) stays.
    s.releaseMany(s.ids());
    s.compact();
    expect(s.stats()).toMatchObject({ slabs: 1, pagesLive: 0 });
    s.audit();
  });
});

describe('checkpoint store: rollback', () => {
  it('releaseMany discards a cold tail without rebasing, and what remains restores', () => {
    const s = new PagedCheckpointStore({ slabBytes: 1 << 17 });
    const m = initialMemory(300, 21);
    const ids: number[] = [];
    const snaps: Uint8Array[] = [];
    let base: number | null = null;
    for (let i = 0; i < 30; i++) { xor(m, (i * 53 % 300) * PAGE + 9, 0x3c); base = s.take(m, base); ids.push(base); snaps.push(m.slice()); }
    s.freezeIdle({ keepRecent: 0 });
    s.releaseMany(ids.slice(10));
    expect(s.stats().checkpoints).toBe(10);
    s.audit();
    for (let i = 0; i < 10; i++) {
      const r = new Uint8Array(m.length);
      s.restore(ids[i]!, r, null);
      expect(Buffer.compare(r, snaps[i]!)).toBe(0);
    }
  });
});

describe('checkpoint store: adaptive compression (docs/06 §6)', () => {
  /** A chain of `n` checkpoints of a dense memory, each rewriting a few pages; their contents. */
  function chain(s: PagedCheckpointStore, n: number, seed = 3): { ids: number[]; snaps: Uint8Array[]; m: Uint8Array } {
    const m = dense(64, seed);
    const ids: number[] = [];
    const snaps: Uint8Array[] = [];
    let base: number | null = null;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 4; k++) xor(m, ((i * 7 + k * 13) % 64) * PAGE + i, 0x5a);
      base = s.take(m, base);
      ids.push(base);
      snaps.push(m.slice());
    }
    return { ids, snaps, m };
  }
  function restoresExactly(s: PagedCheckpointStore, ids: number[], snaps: Uint8Array[]): void {
    ids.forEach((id, i) => {
      if (!s.has(id)) return;
      const r = new Uint8Array(snaps[i]!.length);
      s.restore(id, r, null);
      expect(Buffer.compare(r, snaps[i]!)).toBe(0);
    });
  }

  it('does nothing under compressAbove of the cap; above it, makes cold forms ahead for the first four of the order, which freezeReady makes cold at once', () => {
    const roomy = new PagedCheckpointStore({ slabBytes: 1 << 17, maxColdRun: Infinity });
    const r = chain(roomy, 12);
    expect(roomy.compress({ order: r.ids.slice(1, 11) })).toBe(0);
    expect(roomy.stats()).toMatchObject({ bytesReady: 0, compressing: false, jobs: 0 });
    expect(roomy.freezeReady(r.ids[3]!)).toBe(false);

    const s = new PagedCheckpointStore({ slabBytes: 1 << 17, maxColdRun: Infinity, capBytes: 32 * PAGE });
    const { ids, snaps } = chain(s, 12);
    const order = ids.slice(1, 11).reverse();                  // least wanted first
    expect(s.compress({ order, keep: [order[1]!] })).toBe(0);  // nothing made cold here
    const ready = order.filter((id) => s.thawPagesIfFrozen(id) >= 0);
    expect(ready).toEqual([order[0], order[2], order[3], order[4]]);
    expect(s.stats().bytesReady).toBeGreaterThan(0);
    for (const id of ready) {
      expect(s.freezeReady(id)).toBe(true);
      expect(s.info(id).cold).toBe(true);
      expect(s.thawPages(id)).toBeGreaterThan(0);
    }
    expect(s.thawPages(ids[11]!)).toBe(0);
    s.audit();
    restoresExactly(s, ids, snaps);
    s.audit();
  });

  it('makes spare checkpoints cold at once, a keyframe too; never the one last taken', () => {
    const s = new PagedCheckpointStore({ slabBytes: 1 << 17, maxColdRun: Infinity, capBytes: 32 * PAGE });
    const { ids, snaps, m } = chain(s, 6);
    for (let p = 0; p < 64; p++) xor(m, p * PAGE + 100, 0x77);
    const g = s.take(m, ids[5]!);
    const gs = m.slice();
    expect(s.info(g).keyframe).toBe(true);
    xor(m, 5 * PAGE + 7, 0x11);
    const h = s.take(m, g);
    expect(s.compress({ order: [], spare: [g, ids[2]!, h] })).toBe(2);
    expect(s.info(g)).toMatchObject({ cold: true, keyframe: false });
    expect(s.info(ids[2]!).cold).toBe(true);
    expect(s.info(h).cold).toBe(false);
    s.audit();
    restoresExactly(s, [...ids, g, h], [...snaps, gs, m.slice()]);
  });

  it('a cold form against a cold parent folds in its chain; too large a fold moves a giant checkpoint under its raw ancestor', () => {
    // Fold: the two newest stay raw, the newer's parent is cold and has no cold form made ahead.
    const s = new PagedCheckpointStore({ slabBytes: 1 << 17, maxColdRun: Infinity, capBytes: 32 * PAGE });
    const { ids, snaps } = chain(s, 8);
    s.freezeIdle({ keepRecent: 2 });
    expect(s.info(ids[5]!).cold).toBe(true);
    expect(s.info(ids[6]!).cold).toBe(false);
    s.compress({ order: [ids[6]!] });
    expect(s.thawPagesIfFrozen(ids[6]!)).toBeGreaterThan(s.thawPages(ids[5]!));
    expect(s.freezeReady(ids[6]!)).toBe(true);
    expect(s.info(ids[6]!).parent).toBe(ids[5]);
    s.audit();
    restoresExactly(s, ids, snaps);

    // No fold allowed: a keyframe whose parent is cold goes under the root, raw.
    const t = new PagedCheckpointStore({ slabBytes: 1 << 17, maxColdRun: Infinity, capBytes: 32 * PAGE, maxFoldPages: 0 });
    const c = chain(t, 6);
    for (let p = 0; p < 64; p++) xor(c.m, p * PAGE + 200, 0x2d);
    const g = t.take(c.m, c.ids[5]!);
    const gs = c.m.slice();
    xor(c.m, 9 * PAGE + 3, 0x44);
    const h = t.take(c.m, g);
    t.freezeIdle({ keepRecent: 0 });
    expect(t.info(g)).toMatchObject({ cold: false, keyframe: true });
    expect(t.info(h).cold).toBe(true);
    t.compress({ order: [], spare: [g] });
    expect(t.info(g)).toMatchObject({ cold: true, parent: c.ids[0] });
    t.audit();
    restoresExactly(t, [...c.ids, g, h], [...c.snaps, gs, c.m.slice()]);
    t.audit();
  });

  it('a thread that holds a slab the store has dropped is stopped once it has no job; the next job starts another', async () => {
    const s = new PagedCheckpointStore({ slabBytes: 1 << 17, maxColdRun: Infinity, capBytes: 8 * PAGE, compressor: 'worker' });
    try {
      const { ids } = chain(s, 12);
      s.compress({ order: ids.slice(1, 11).reverse() });
      await s.compressed();
      const c = (s as unknown as { compressor: { recycled: number } }).compressor;
      expect(c.recycled).toBe(0);
      // Slabs that empty are dropped (all but one spare): the thread is told, and stopped.
      s.releaseMany(ids);
      expect(c.recycled).toBe(1);
      const more = chain(s, 12, 5);
      s.compress({ order: more.ids.slice(1, 11).reverse() });
      expect(s.stats().jobs).toBeGreaterThan(0);
      await s.compressed();
      for (const id of more.ids) if (s.thawPagesIfFrozen(id) >= 0) s.freezeReady(id);
      expect(s.stats().coldCheckpoints).toBeGreaterThan(0);
      s.audit();
      restoresExactly(s, more.ids, more.snaps);
    } finally {
      s.close();
    }
  });

  it('in a worker thread: the same contents, and a job whose checkpoint goes meanwhile lets its pins go', async () => {
    const s = new PagedCheckpointStore({ slabBytes: 1 << 17, maxColdRun: Infinity, capBytes: 32 * PAGE, compressor: 'worker' });
    try {
      const { ids, snaps } = chain(s, 12);
      const order = ids.slice(1, 11).reverse();
      s.compress({ order });
      expect(s.stats().jobs).toBeGreaterThan(0);
      s.release(order[0]!);                      // its job is out
      s.audit();                                 // pins accounted for
      await s.compressed();
      for (const id of order.slice(1)) if (s.thawPagesIfFrozen(id) >= 0) expect(s.freezeReady(id)).toBe(true);
      expect(s.stats().coldCheckpoints).toBeGreaterThan(0);
      s.audit();
      restoresExactly(s, ids, snaps);
      s.releaseMany(s.ids());
      await s.compressed();
      expect(s.stats()).toMatchObject({ checkpoints: 0, pagesLive: 0, bytesCold: 0, bytesReady: 0, leaves: 0, jobs: 0 });
      s.audit();
    } finally {
      s.close();
    }
  });
});
