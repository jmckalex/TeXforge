// copyInto and nonzeroRuns: a checkpoint read into another instance's memory (names/probe.ts),
// raw or cold, fresh or used memory, the store's own account of its instance left as it was; and
// takeKnown, that memory taken in another store reading only the pages the checkpoint may hold
// (picture/fork.ts).
import { describe, expect, it } from 'vitest';
import { PagedCheckpointStore } from '../../src/checkpoint/index.ts';
import { PAGE } from './model.ts';

/** Memory of `pages` pages, page p filled with p+1 where `filled(p)`, zeros elsewhere. */
function sparse(pages: number, filled: (p: number) => boolean): Uint8Array {
  const m = new Uint8Array(pages * PAGE);
  for (let p = 0; p < pages; p++) if (filled(p)) m.fill((p % 250) + 1, p * PAGE, (p + 1) * PAGE);
  return m;
}

describe('checkpoint store: copyInto', () => {
  it('copies a raw checkpoint into fresh and used memory, and leaves the store as it was', () => {
    const s = new PagedCheckpointStore();
    const m = sparse(600, (p) => p % 3 === 0);
    const a = s.take(m, null);
    const stats = JSON.stringify(s.stats());
    const before = s.lastRestore;
    const fresh = new Uint8Array(700 * PAGE);
    expect(s.copyInto(a, fresh, { dirty: [] })).toBe(600 * PAGE);
    expect(Buffer.compare(Buffer.from(fresh.subarray(0, 600 * PAGE)), Buffer.from(m))).toBe(0);
    expect(fresh.subarray(600 * PAGE).every((x) => x === 0)).toBe(true);
    // used memory: everything that differs is written, zeros above the checkpoint
    const used = new Uint8Array(700 * PAGE).fill(7);
    s.copyInto(a, used);
    expect(Buffer.compare(Buffer.from(used.subarray(0, 600 * PAGE)), Buffer.from(m))).toBe(0);
    expect(used.subarray(600 * PAGE).every((x) => x === 0)).toBe(true);
    expect(s.lastRestore).toBe(before);
    expect(JSON.stringify(s.stats())).toBe(stats);
    expect(() => s.copyInto(a, new Uint8Array(500 * PAGE))).toThrow(/grow it first/);
  });

  it('copies a cold checkpoint without thawing it', () => {
    const s = new PagedCheckpointStore();
    const m0 = sparse(600, (p) => p % 2 === 0);
    const a = s.take(m0, null);
    const m1 = m0.slice();
    for (const p of [1, 2, 3, 299, 598]) m1.fill(200, p * PAGE, p * PAGE + 100);
    m1.fill(0, 10 * PAGE, 11 * PAGE);   // a page made zeros
    const b = s.take(m1, a);
    const c = s.take(m1, b);            // something above b, so that b may be made cold
    void c;
    expect(s.freeze(b)).toBe(true);
    expect(s.isCold(b)).toBe(true);
    const thawed = s.counts.thawed;
    for (const fresh of [true, false]) {
      const into = fresh ? new Uint8Array(600 * PAGE) : new Uint8Array(600 * PAGE).fill(9);
      s.copyInto(b, into, fresh ? { dirty: [] } : undefined);
      expect(Buffer.compare(Buffer.from(into), Buffer.from(m1))).toBe(0);
    }
    // memory made with data in some pages (a module's data), zeros elsewhere
    const made = new Uint8Array(600 * PAGE);
    made.fill(7, 0, 20 * PAGE);
    made.fill(7, 300 * PAGE, 301 * PAGE);
    s.copyInto(b, made, { dirty: [[0, 20 * PAGE], [300 * PAGE, 301 * PAGE]] });
    expect(Buffer.compare(Buffer.from(made), Buffer.from(m1))).toBe(0);
    expect(s.isCold(b)).toBe(true);
    expect(s.counts.thawed).toBe(thawed);
    // its runs: a superset of its pages that are not zeros, whole pages, in order
    const runs = s.nonzeroRuns(b);
    const covered = new Uint8Array(600);
    for (const [x, y] of runs) for (let p = x / PAGE; p < y / PAGE; p++) covered[p] = 1;
    for (let p = 0; p < 600; p++) if (m1.subarray(p * PAGE, (p + 1) * PAGE).some((v) => v !== 0)) expect(covered[p]).toBe(1);
  });

  it("nonzeroRuns: a raw checkpoint's runs are exactly its pages that are not zeros", () => {
    const s = new PagedCheckpointStore();
    const m = sparse(1000, (p) => (p >= 5 && p < 9) || p === 300 || (p >= 700 && p < 1000));
    const a = s.take(m, null);
    expect(s.nonzeroRuns(a)).toEqual([
      [5 * PAGE, 9 * PAGE],
      [300 * PAGE, 301 * PAGE],
      [700 * PAGE, 1000 * PAGE],
    ]);
    expect(s.copyBytes(a)).toBe(1000 * PAGE);
  });

  it('takeKnown: memory copied in from another store, taken reading only the pages the checkpoint may hold', () => {
    const src = new PagedCheckpointStore();
    const m0 = sparse(800, (p) => p % 5 === 0 || (p >= 400 && p < 420));
    const a = src.take(m0, null);
    const m1 = m0.slice();
    m1.fill(3, 401 * PAGE, 401 * PAGE + 10);
    const b = src.take(m1, a);
    void src.take(m1, b);
    expect(src.freeze(b)).toBe(true);
    for (const id of [a, b]) {
      const want = id === a ? m0 : m1;
      const mem = new Uint8Array(900 * PAGE);
      src.copyInto(id, mem, { dirty: [] });
      const dst = new PagedCheckpointStore({ zeroExcess: true });
      const runs = src.nonzeroRuns(id);
      const k = dst.take(mem, null);
      const known = dst.takeKnown(mem, runs);
      expect(dst.lastTake!.comparedPages).toBeLessThan(900);
      // what it holds is what take() reads from all of the memory
      for (const x of [k, known]) {
        const back = new Uint8Array(900 * PAGE).fill(5);
        dst.restore(x, back, null);
        expect(Buffer.compare(Buffer.from(back.subarray(0, 800 * PAGE)), Buffer.from(want))).toBe(0);
        expect(back.subarray(800 * PAGE).every((v) => v === 0)).toBe(true);
      }
      // a page outside the runs is taken as zeros, unread (the caller's promise)
      const lie = mem.slice();
      lie.fill(9, 899 * PAGE, 900 * PAGE);
      const back = new Uint8Array(900 * PAGE);
      dst.restore(dst.takeKnown(lie, runs), back, null);
      expect(back.subarray(899 * PAGE).every((v) => v === 0)).toBe(true);
    }
  });
});
