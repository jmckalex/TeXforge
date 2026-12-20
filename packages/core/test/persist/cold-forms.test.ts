// The store's side of saved typesetting (docs/06 §7): a checkpoint's cold form written out
// (`coldForm`, which changes nothing in the store) and read back into a new store (`adoptCold`),
// parents first, gives the same memory on restore, raw or cold, keyframe or delta, and serves as a
// base for takes; the store's invariants hold throughout (audit).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PagedCheckpointStore } from '../../src/checkpoint/index.ts';
import { applyMutation, grow, initialMemory, PAGE } from '../checkpoint/model.ts';

/** A tree of checkpoints on random memory: each taken against a random earlier one; some cold. */
function tree(pages: number, seed: number, steps: number, cold: boolean, maxColdRun = Infinity) {
  const store = new PagedCheckpointStore({ slabBytes: 1 << 17, maxColdRun });
  let x = seed | 1;
  const rnd = (): number => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
  const ids: number[] = [];
  const snaps: Uint8Array[] = [];
  let mem = initialMemory(pages, seed);
  for (let i = 0; i < steps; i++) {
    const from = ids.length > 0 && rnd() < 0.7 ? Math.floor(rnd() * ids.length) : -1;
    if (from >= 0) {
      mem = new Uint8Array(snaps[from]!.length);
      store.restore(ids[from]!, mem, null);
    }
    for (let k = 0; k < 6; k++) applyMutation(mem, { kind: rnd() < 0.8 ? 'bytes' : 'zero', at: rnd(), len: 64, value: 0, seed: Math.floor(rnd() * 2 ** 31) }, new Set(), null);
    if (rnd() < 0.2) mem = grow(mem, 2);
    ids.push(store.take(mem, from >= 0 ? ids[from]! : ids.at(-1) ?? null));
    snaps.push(mem.slice());
  }
  if (cold) store.freezeIdle({ keepRecent: 0 });
  return { store, ids, snaps };
}

describe('cold forms written and read back', () => {
  it('round-trip every checkpoint of a tree into a new store, parents first', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 700 }), fc.integer(), fc.integer({ min: 1, max: 7 }), fc.boolean(), fc.boolean(), (pages, seed, steps, cold, bounded) => {
        const { store, ids, snaps } = tree(pages, seed, steps, cold);
        const before = store.stats();
        // parents first: ids increase from parent to child
        const order = [...ids].sort((a, b) => a - b);
        const forms = order.map((id) => ({ id, ...store.coldForm(id) }));
        expect(store.stats()).toEqual(before);
        const into = new PagedCheckpointStore({ slabBytes: 1 << 17, maxColdRun: bounded ? 2 : Infinity });
        const mapped = new Map<number, number>();
        for (const f of forms) mapped.set(f.id, into.adoptCold(f.parent === null ? null : mapped.get(f.parent)!, f.bytes, f.pages, f.blob));
        into.audit();
        expect(into.ids().length).toBe(ids.length);
        for (let i = 0; i < ids.length; i++) {
          const id = mapped.get(ids[i]!)!;
          expect(into.byteLength(id)).toBe(snaps[i]!.length);
          const mem = new Uint8Array(snaps[i]!.length + 2 * PAGE).fill(0x5a);
          into.restore(id, mem, null);
          expect(Buffer.compare(mem.subarray(0, snaps[i]!.length), snaps[i]!), `checkpoint ${i}`).toBe(0);
          into.audit();
        }
        // a base for a take, and released in any order
        const last = mapped.get(ids.at(-1)!)!;
        const mem = new Uint8Array(snaps.at(-1)!.length);
        into.restore(last, mem, null);
        applyMutation(mem, { kind: 'bytes', at: 0.3, len: 64, value: 1, seed }, new Set(), null);
        const next = into.take(mem, last);
        const back = new Uint8Array(mem.length);
        into.restore(next, back, null);
        expect(Buffer.compare(back, mem)).toBe(0);
        into.release(next);
        for (const id of [...mapped.values()].reverse()) into.release(id);
        into.audit();
        expect(into.ids()).toEqual([]);
      }),
      { numRuns: 60 },
    );
  }, 120_000);

  it('a cold form read back takes no memory until restored, and its shape is checked', () => {
    const { store, ids } = tree(64, 7, 3, false);
    const f = store.coldForm(ids[1]!);
    const into = new PagedCheckpointStore({ slabBytes: 1 << 17 });
    const root = into.adoptCold(null, store.byteLength(ids[0]!), store.coldForm(ids[0]!).pages, store.coldForm(ids[0]!).blob);
    expect(into.stats().pagesLive).toBe(0);
    expect(into.isCold(root)).toBe(true);
    expect(() => into.adoptCold(root, 4096 * 3 + 1, f.pages, f.blob)).toThrow();
    expect(() => into.adoptCold(root, f.bytes, Uint32Array.from([5, 3]), f.blob)).toThrow();
    expect(() => into.adoptCold(root, 4096, Uint32Array.from([1]), f.blob)).toThrow();
    expect(store.parentOf(ids[1]!)).toBe(ids[0]);
    expect(into.parentOf(root)).toBeNull();
  });
});
