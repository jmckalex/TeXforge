// The properties of docs/06-checkpoints.md §8, on synthetic memory, with fast-check.
//
//   npx vitest run packages/core/test/checkpoint
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import { PagedCheckpointStore } from '../../src/checkpoint/index.ts';
import type { RestoreStrategy } from '../../src/checkpoint/index.ts';
import { applyMutation, cardsFor, digest, grow, initialMemory, mutationArb, PAGE, sameImage } from './model.ts';
import type { Mutation } from './model.ts';

/** CKPT_SCALE=10 multiplies every property's runs, for a soak. */
const runs = (n: number): number => Math.max(1, Math.round(n * Number(process.env.CKPT_SCALE ?? 1)));
const timeout = 60_000 * Math.max(1, Number(process.env.CKPT_SCALE ?? 1));

const SMALL_SLAB = 1 << 17;     // 32 slots: many slabs, so slab hand-out and give-back are exercised
const MAX_PAGES = 1100;         // a little over four leaves

type Op =
  | { t: 'mutate'; muts: Mutation[] }
  | { t: 'grow'; pages: number }
  | { t: 'take'; hint: 'none' | 'exact' | 'superset' | 'short'; fresh: boolean; extra: number[] }
  | { t: 'restore'; pick: number; mode: RestoreStrategy | 'auto'; current: boolean }
  | { t: 'release'; pick: number }
  | { t: 'retain'; pick: number }
  | { t: 'freeze'; pick: number }
  | { t: 'freezeIdle'; keep: number }
  | { t: 'roundtrip'; pick: number }
  | { t: 'audit' };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ t: fc.constant('mutate' as const), muts: fc.array(mutationArb, { minLength: 1, maxLength: 8, size: 'max' }) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('grow' as const), pages: fc.integer({ min: 1, max: 160 }) }) },
  {
    weight: 5,
    arbitrary: fc.record({
      t: fc.constant('take' as const),
      hint: fc.constantFrom('none' as const, 'exact' as const, 'superset' as const, 'short' as const),
      fresh: fc.oneof({ weight: 9, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }),
      extra: fc.array(fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }), { maxLength: 6 }),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      t: fc.constant('restore' as const), pick: fc.nat(),
      mode: fc.constantFrom<RestoreStrategy | 'auto'>('full', 'compare', 'hint', 'auto'), current: fc.boolean(),
    }),
  },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('release' as const), pick: fc.nat() }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('retain' as const), pick: fc.nat() }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('freeze' as const), pick: fc.nat() }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('freezeIdle' as const), keep: fc.integer({ min: 0, max: 3 }) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('roundtrip' as const), pick: fc.nat() }) },
  { weight: 1, arbitrary: fc.constant({ t: 'audit' as const }) },
);

interface Config { slabBytes: number; zeroExcess: boolean; maxColdRun: number }

/** What the random runs exercised; printed when CKPT_STATS is set, to check the generators reach every path. */
const seen: Record<string, number> = {};
const saw = (k: string): void => { seen[k] = (seen[k] ?? 0) + 1; };

/** Run `ops` against the store and a model (a copy of memory per checkpoint). Throws on any disagreement. */
function interpret(ops: Op[], pages0: number, seed: number, cfg: Config): void {
  const store = new PagedCheckpointStore(cfg);
  let mem = initialMemory(pages0, seed);
  let base: number | null = null;         // the checkpoint mem was last synchronised with
  const dirty = new Set<number>();        // pages written since
  const snaps = new Map<number, Uint8Array>();
  const refs = new Map<number, number>();
  const pick = (n: number): number | undefined => { const l = [...refs.keys()]; return l.length === 0 ? undefined : l[n % l.length]; };
  const check = (id: number): void => {
    const want = snaps.get(id)!;
    const ok = cfg.zeroExcess ? sameImage(mem, want) : Buffer.compare(mem.subarray(0, want.length), want) === 0;
    if (!ok) throw new Error(`restore of ${id} gave the wrong memory`);
  };

  for (const op of ops) {
    switch (op.t) {
      case 'mutate':
        for (const m of op.muts) applyMutation(mem, m, dirty, base === null ? null : snaps.get(base)!);
        break;
      case 'grow':
        if (mem.length / PAGE + op.pages <= MAX_PAGES) mem = grow(mem, op.pages);
        break;
      case 'take': {
        const pages = mem.length / PAGE;
        let id: number;
        if (op.fresh || base === null) id = store.take(mem, null);
        else if (op.hint === 'none') id = store.take(mem, base);
        else {
          const cards = cardsFor(pages, dirty);
          if (op.hint === 'superset') for (const x of op.extra) cards[Math.floor(x * pages)] = 1;
          id = store.take(mem, base, { cards: op.hint === 'short' ? cards.subarray(0, pages >> 1) : cards });
          expect(store.lastTake!.changedPages).toBeLessThanOrEqual(op.hint === 'exact' ? dirty.size + Math.max(0, pages - snaps.get(base)!.length / PAGE) : pages);
        }
        saw(`take:${store.lastTake!.hinted ? 'hinted' : 'compared'}${store.lastTake!.giant ? ':giant' : ''}`);
        snaps.set(id, mem.slice());
        refs.set(id, 1);
        base = id;
        dirty.clear();
        break;
      }
      case 'restore': {
        const id = pick(op.pick);
        if (id === undefined) break;
        const want = snaps.get(id)!;
        if (want.length > mem.length) mem = grow(mem, (want.length - mem.length) / PAGE);
        const current = op.current ? base : null;
        const hint = current !== null ? { cards: cardsFor(mem.length / PAGE, dirty) } : undefined;
        if (op.mode === 'auto') store.restore(id, mem, current, hint);
        else store.restoreUsing(op.mode, id, mem, current, hint);
        saw(`restore:${store.lastRestore!.strategy}${store.lastRestore!.thawed ? ':thawed' : ''}`);
        check(id);
        base = id;
        dirty.clear();
        break;
      }
      case 'release': {
        const id = pick(op.pick);
        if (id === undefined) break;
        const info = store.info(id);
        const coldChild = store.ids().some((c) => store.info(c).parent === id && store.info(c).cold);
        if (info.retains === 1) saw(`release:${info.cold ? 'cold' : 'raw'}${coldChild ? '-with-cold-child' : ''}`);
        store.release(id);
        const r = refs.get(id)! - 1;
        if (r > 0) refs.set(id, r);
        else {
          refs.delete(id);
          snaps.delete(id);
          if (base === id) base = null;
        }
        break;
      }
      case 'retain': {
        const id = pick(op.pick);
        if (id === undefined) break;
        store.retain(id);
        refs.set(id, refs.get(id)! + 1);
        break;
      }
      case 'freeze': {
        const id = pick(op.pick);
        if (id !== undefined) saw(store.freeze(id) ? 'freeze:cold' : 'freeze:kept-raw');
        break;
      }
      case 'freezeIdle':
        if (store.freezeIdle({ keepRecent: op.keep }) > 0) saw('freezeIdle:some');
        break;
      case 'roundtrip': {
        const id = pick(op.pick);
        if (id === undefined) break;
        saw(store.info(id).cold ? 'roundtrip:cold' : 'roundtrip:raw');
        const nid = store.deserialize(store.serialize(id));
        expect(store.byteLength(nid)).toBe(store.byteLength(id));
        snaps.set(nid, snaps.get(id)!);
        refs.set(nid, 1);
        break;
      }
      case 'audit':
        store.audit();
        break;
    }
  }
  store.audit();
  // Every surviving checkpoint restores exactly, into a fresh instance.
  for (const id of refs.keys()) {
    mem = new Uint8Array(snaps.get(id)!.length);
    store.restore(id, mem, null);
    check(id);
  }
  // Release everything: reference counts return to zero, slabs to empty.
  for (const [id, r] of refs) for (let i = 0; i < r; i++) store.release(id);
  const s = store.stats();
  expect(s).toMatchObject({ checkpoints: 0, pagesLive: 0, bytesLive: 0, bytesCold: 0, leaves: 0, coldCheckpoints: 0 });
  expect(s.slabs).toBeLessThanOrEqual(2);       // slab 0 (the zero page) and at most one spare
  store.audit();                                 // every slot of every slab is free
}

describe('checkpoint store (docs/06 §8)', () => {
  afterAll(() => { if (process.env.CKPT_STATS) console.log(JSON.stringify(seen, Object.keys(seen).sort(), 1)); });
  it('take and restore round-trip under random mutations, growth, hints, releases, cold storage and serialization', () => {
    fc.assert(
      fc.property(
        fc.array(opArb, { minLength: 1, maxLength: 80, size: 'max' }),
        fc.integer({ min: 1, max: 700 }),
        fc.integer(),
        fc.record({
          slabBytes: fc.constantFrom(SMALL_SLAB, 1 << 20),
          zeroExcess: fc.boolean(),
          maxColdRun: fc.constantFrom(1, 3, 15),
        }),
        (ops, pages, seed, cfg) => interpret(ops, pages, seed, cfg),
      ),
      { numRuns: runs(300) },
    );
  }, timeout);

  it('differential restore equals full restore for random bases', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 900 }),
        fc.integer(),
        fc.array(fc.array(mutationArb, { minLength: 0, maxLength: 12, size: 'max' }), { minLength: 2, maxLength: 12, size: 'max' }),
        fc.array(fc.tuple(fc.nat(), fc.nat(), fc.array(mutationArb, { maxLength: 10 }), fc.nat({ max: 40 })), { minLength: 1, maxLength: 10 }),
        (pages, seed, steps, trials) => {
          const store = new PagedCheckpointStore({ slabBytes: SMALL_SLAB });
          let mem = initialMemory(pages, seed);
          const ids: number[] = [];
          const snaps: Uint8Array[] = [];
          let base: number | null = null;
          for (const [i, muts] of steps.entries()) {
            if (i % 4 === 3) mem = grow(mem, 1 + (i % 50));     // growth along the chain
            for (const m of muts) applyMutation(mem, m, new Set(), null);
            const id = store.take(mem, base);
            ids.push(id); snaps.push(mem.slice()); base = id;
          }
          for (const [a, b, muts, grown] of trials) {
            const ti = a % ids.length, ci = b % ids.length;
            // The instance: synchronised with `current`, maybe larger, with whatever an earlier life
            // left above current's length (a restore leaves the excess alone), then written to.
            const size = Math.max(snaps[ci]!.length, snaps[ti]!.length) + grown * PAGE;
            const inst = initialMemory(size / PAGE, a ^ b);
            store.restore(ids[ci]!, inst, null);
            const dirty = new Set<number>();
            for (const m of muts) applyMutation(inst, m, dirty, null);
            const viaHint = inst.slice();
            const viaCompare = inst.slice();
            const viaFull = inst.slice();
            store.restoreUsing('hint', ids[ti]!, viaHint, ids[ci]!, { cards: cardsFor(size / PAGE, dirty) });
            expect(store.lastRestore!.strategy).toBe('hint');
            store.restoreUsing('compare', ids[ti]!, viaCompare, ids[ci]!);
            store.restoreUsing('full', ids[ti]!, viaFull, null);
            const want = snaps[ti]!;
            for (const got of [viaHint, viaCompare, viaFull]) {
              expect(Buffer.compare(got.subarray(0, want.length), want)).toBe(0);
            }
            // Beyond the target: all three leave the instance's own bytes, identically.
            expect(Buffer.compare(viaHint.subarray(want.length), viaFull.subarray(want.length))).toBe(0);
            expect(Buffer.compare(viaCompare.subarray(want.length), viaFull.subarray(want.length))).toBe(0);
          }
          for (const id of ids) store.release(id);
          expect(store.stats().pagesLive).toBe(0);
          store.audit();
        },
      ),
      { numRuns: runs(150) },
    );
  }, timeout);

  it('a chain of 1,000 checkpoints with random releases and branches round-trips; counts return to zero', () => {
    fc.assert(
      fc.property(fc.integer(), fc.double({ min: 0.5, max: 0.97, noNaN: true }), (seed, releaseRate) => {
        let x = seed | 1;
        const rnd = (): number => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
        const store = new PagedCheckpointStore({ slabBytes: SMALL_SLAB });
        let mem = initialMemory(300, seed);
        const want = new Map<number, string>();
        let base: number | null = null;
        let dirty = new Set<number>();
        for (let step = 0; step < 1000; step++) {
          const nm = 1 + Math.floor(rnd() * 6);
          for (let k = 0; k < nm; k++) {
            applyMutation(mem, { kind: rnd() < 0.8 ? 'bytes' : 'zero', at: rnd(), len: 64, value: 0, seed: Math.floor(rnd() * 2 ** 31) }, dirty, null);
          }
          if (rnd() < 0.01 && mem.length < MAX_PAGES * PAGE) mem = grow(mem, 1 + Math.floor(rnd() * 64));
          const hinted = base !== null && rnd() < 0.5;
          const id = store.take(mem, base, hinted ? { cards: cardsFor(mem.length / PAGE, dirty) } : undefined);
          want.set(id, digest(mem));
          base = id;
          dirty = new Set();
          // Release a random older checkpoint now and then (never boot, the first).
          if (rnd() < releaseRate && want.size > 2) {
            const ids = [...want.keys()];
            const victim = ids[1 + Math.floor(rnd() * (ids.length - 1))]!;
            store.release(victim);
            want.delete(victim);
            if (victim === base) base = null;
          }
          // Branch: roll back to a random survivor and carry on from there.
          if (rnd() < 0.02) {
            const ids = [...want.keys()];
            const target = ids[Math.floor(rnd() * ids.length)]!;
            mem = new Uint8Array(Math.max(mem.length, store.byteLength(target)));
            store.restore(target, mem, null);
            mem = mem.subarray(0, store.byteLength(target)).slice();
            if (digest(mem) !== want.get(target)) throw new Error(`restore of ${target} at step ${step} is wrong`);
            base = target;
          }
          if (step % 250 === 249) store.audit();
        }
        expect(store.stats().checkpoints).toBe(want.size);
        for (const [id, d] of want) {
          const m = new Uint8Array(store.byteLength(id));
          store.restore(id, m, null);
          if (digest(m) !== d) throw new Error(`checkpoint ${id} restores wrongly`);
        }
        for (const id of want.keys()) store.release(id);
        expect(store.stats()).toMatchObject({ checkpoints: 0, pagesLive: 0, bytesLive: 0, leaves: 0 });
        expect(store.stats().slabs).toBeLessThanOrEqual(2);
        store.audit();
      }),
      { numRuns: runs(6) },
    );
  }, timeout);

  it('cold storage round-trips across keyframes and after releases of intermediate checkpoints', () => {
    fc.assert(
      fc.property(
        fc.integer(),
        fc.integer({ min: 20, max: 60 }),
        fc.array(fc.nat(), { maxLength: 40, size: 'max' }),
        fc.array(fc.record({ at: fc.nat(), freezeAgain: fc.boolean(), takeFrom: fc.boolean() }), { maxLength: 8 }),
        (seed, n, victims, later) => {
          let x = seed | 1;
          const rnd = (): number => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
          const store = new PagedCheckpointStore({ slabBytes: SMALL_SLAB });
          let mem = initialMemory(600, seed);
          const snaps = new Map<number, Uint8Array>();
          let base: number | null = null;
          for (let i = 0; i < n; i++) {
            for (let k = 0; k < 20; k++) applyMutation(mem, { kind: 'bytes', at: rnd(), len: 64, value: 0, seed: Math.floor(rnd() * 2 ** 31) }, new Set(), null);
            if (i % 7 === 6) mem = grow(mem, 3);
            const id = store.take(mem, base);
            snaps.set(id, mem.slice());
            base = id;
          }
          store.freezeIdle({ keepRecent: 0 });
          store.audit();
          // Every sixteenth stays raw: along the chain, raw checkpoints are at most 16 apart.
          const infos = [...snaps.keys()].map((id) => store.info(id));
          expect(infos.filter((i) => i.cold).length).toBeGreaterThan(0);
          for (const i of infos) expect(i.chain).toBeLessThanOrEqual(15);
          expect(Math.max(...infos.map((i) => i.chain))).toBe(Math.min(15, n - 1));
          const verify = (): void => {
            for (const [id, want] of snaps) {
              const m = new Uint8Array(want.length);
              store.restoreUsing('full', id, m, null);
              expect(Buffer.compare(m, want)).toBe(0);
            }
          };
          // Restoring thaws; freeze again so the releases below meet cold checkpoints.
          verify();
          store.freezeIdle({ keepRecent: 0 });
          // Release intermediates, cold and raw, keyframes included.
          for (const v of victims) {
            if (snaps.size <= 1) break;
            const ids = [...snaps.keys()];
            const id = ids[v % ids.length]!;
            store.release(id);
            snaps.delete(id);
            store.audit();
          }
          verify();
          // Interleave: freeze, restore a cold one, take from it, release more.
          for (const l of later) {
            const ids = [...snaps.keys()];
            if (ids.length === 0) break;
            if (l.freezeAgain) store.freezeIdle({ keepRecent: 0 });
            const id = ids[l.at % ids.length]!;
            const want = snaps.get(id)!;
            mem = new Uint8Array(want.length);
            store.restore(id, mem, null);
            expect(Buffer.compare(mem, want)).toBe(0);
            if (l.takeFrom) {
              for (let k = 0; k < 10; k++) applyMutation(mem, { kind: 'bytes', at: rnd(), len: 64, value: 0, seed: Math.floor(rnd() * 2 ** 31) }, new Set(), null);
              const nid = store.take(mem, id);
              snaps.set(nid, mem.slice());
            } else if (ids.length > 1) {
              store.release(id);
              snaps.delete(id);
            }
            store.audit();
          }
          store.freezeIdle({ keepRecent: 0 });
          verify();
          for (const id of snaps.keys()) store.release(id);
          expect(store.stats()).toMatchObject({ checkpoints: 0, pagesLive: 0, bytesCold: 0, coldCheckpoints: 0, leaves: 0 });
          store.audit();
        },
      ),
      { numRuns: runs(60) },
    );
  }, timeout);
});
