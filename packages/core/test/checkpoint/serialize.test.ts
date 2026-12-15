// serialize / deserialize (docs/06 §7, §8): round trips, across processes, and damaged files rejected.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import { PagedCheckpointStore } from '../../src/checkpoint/index.ts';
import { applyMutation, digest, grow, initialMemory, PAGE } from './model.ts';

/** CKPT_SCALE=10 multiplies every property's runs, for a soak. */
const runs = (n: number): number => Math.max(1, Math.round(n * Number(process.env.CKPT_SCALE ?? 1)));
const timeout = 60_000 * Math.max(1, Number(process.env.CKPT_SCALE ?? 1));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-ckpt-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A store with a short chain on random memory; some checkpoints cold. Returns the ids and their images. */
function chain(pages: number, seed: number, steps: number, cold: boolean): { store: PagedCheckpointStore; ids: number[]; snaps: Uint8Array[] } {
  const store = new PagedCheckpointStore({ slabBytes: 1 << 17 });
  let mem = initialMemory(pages, seed);
  const ids: number[] = [], snaps: Uint8Array[] = [];
  let base: number | null = null;
  let x = seed | 1;
  const rnd = (): number => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
  for (let i = 0; i < steps; i++) {
    for (let k = 0; k < 8; k++) applyMutation(mem, { kind: rnd() < 0.8 ? 'bytes' : 'zero', at: rnd(), len: 64, value: 0, seed: Math.floor(rnd() * 2 ** 31) }, new Set(), null);
    if (i === 2) mem = grow(mem, 5);
    base = store.take(mem, base);
    ids.push(base); snaps.push(mem.slice());
  }
  if (cold) store.freezeIdle({ keepRecent: 0 });
  return { store, ids, snaps };
}

describe('serialize and deserialize', () => {
  it('round-trip into the same store and into a new one, raw or cold', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1100 }), fc.integer(), fc.integer({ min: 1, max: 6 }), fc.boolean(), fc.nat(), (pages, seed, steps, cold, pick) => {
        const { store, ids, snaps } = chain(pages, seed, steps, cold);
        const i = pick % ids.length;
        const bytes = store.serialize(ids[i]!);
        for (const into of [store, new PagedCheckpointStore()]) {
          const id = into.deserialize(bytes);
          expect(into.byteLength(id)).toBe(snaps[i]!.length);
          const mem = new Uint8Array(snaps[i]!.length + 3 * PAGE).fill(0xa5);
          into.restore(id, mem, null);
          expect(Buffer.compare(mem.subarray(0, snaps[i]!.length), snaps[i]!)).toBe(0);
          // A deserialized checkpoint is a base like any other.
          applyMutation(mem, { kind: 'bytes', at: 0.5, len: 64, value: 1, seed }, new Set(), null);
          const next = into.take(mem.subarray(0, snaps[i]!.length), id);
          const back = new Uint8Array(snaps[i]!.length);
          into.restore(next, back, null);
          expect(Buffer.compare(back, mem.subarray(0, snaps[i]!.length))).toBe(0);
          into.release(next);
          into.release(id);
          into.audit();
        }
      }),
      { numRuns: runs(80) },
    );
  }, timeout);

  it('a damaged file is rejected: any flipped byte, truncation, or extension', () => {
    const { store, ids } = chain(400, 99, 3, false);
    const good = store.serialize(ids[2]!);
    fc.assert(
      fc.property(fc.nat(), fc.integer({ min: 1, max: 255 }), (at, flip) => {
        const bad = good.slice();
        const i = at % bad.length;
        bad[i] = bad[i]! ^ flip;
        expect(() => store.deserialize(bad)).toThrow();
      }),
      { numRuns: runs(400) },
    );
    fc.assert(
      fc.property(fc.nat(), (cut) => {
        expect(() => store.deserialize(good.subarray(0, cut % good.length))).toThrow();
      }),
      { numRuns: runs(200) },
    );
    const longer = new Uint8Array(good.length + 1);
    longer.set(good);
    expect(() => store.deserialize(longer)).toThrow();
    expect(() => store.deserialize(new Uint8Array(0))).toThrow();
    // Nothing was allocated by the failed attempts.
    const before = store.stats();
    for (let i = 0; i < 20; i++) expect(() => store.deserialize(good.subarray(0, good.length - 1 - i))).toThrow();
    expect(store.stats()).toEqual(before);
    store.audit();
  });

  it('round-trip across processes', () => {
    const child = path.join(import.meta.dirname, 'child-roundtrip.ts');
    for (const [pages, cold] of [[1, false], [300, false], [1100, true], [257, true]] as const) {
      const { store, ids, snaps } = chain(pages, pages * 31 + 7, 5, cold);
      const i = ids.length - 2;
      const file = path.join(tmp, `ckpt-${pages}.bin`);
      const back = path.join(tmp, `ckpt-${pages}-back.bin`);
      fs.writeFileSync(file, store.serialize(ids[i]!));
      const r = spawnSync(process.execPath, ['--no-warnings', child, file, back], { encoding: 'utf8' });
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
      expect(r.stdout.trim()).toBe(`${snaps[i]!.length} ${digest(snaps[i]!)}`);
      // And back: what the other process wrote restores here.
      const id = store.deserialize(fs.readFileSync(back));
      const mem = new Uint8Array(store.byteLength(id));
      store.restore(id, mem, null);
      expect(digest(mem)).toBe(digest(snaps[i]!));
    }
  });

  it('serialized size reflects content: zero pages cost nothing, random pages their size', () => {
    const store = new PagedCheckpointStore();
    const zero = store.serialize(store.take(new Uint8Array(64 * PAGE * 256), null));   // 64 MiB of zeros
    expect(zero.length).toBeLessThan(4096);
    const rnd = initialMemory(256, 5);
    const r = store.serialize(store.take(rnd, null));
    expect(r.length).toBeGreaterThan(256 * PAGE * 0.4);
  });
});
