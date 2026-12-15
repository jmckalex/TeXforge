// Synthetic memory and mutations for the checkpoint store's property tests (docs/06 §8).
import { createHash } from 'node:crypto';
import fc from 'fast-check';

export const PAGE = 4096;

export type MutationKind = 'bytes' | 'zero' | 'fill' | 'span' | 'revert';

export interface Mutation {
  kind: MutationKind;
  /** Position as a fraction of memory. */
  at: number;
  /** Bytes, for 'bytes' (capped at 64) and 'span' (up to three pages). */
  len: number;
  value: number;
  seed: number;
}

export const mutationArb: fc.Arbitrary<Mutation> = fc.record({
  kind: fc.constantFrom<MutationKind>('bytes', 'bytes', 'bytes', 'zero', 'fill', 'span', 'revert'),
  at: fc.double({ min: 0, max: 1, noNaN: true, maxExcluded: true }),
  len: fc.integer({ min: 1, max: 3 * PAGE }),
  value: fc.integer({ min: 0, max: 255 }),
  seed: fc.integer(),
});

/**
 * Apply `m` to `mem` in place and add every page it touched to `dirty`. 'revert' copies a page back
 * from `base` (so it is flagged dirty but may equal the base again).
 */
export function applyMutation(mem: Uint8Array, m: Mutation, dirty: Set<number>, base: Uint8Array | null): void {
  if (mem.length === 0) return;
  const pages = mem.length / PAGE;
  const page = Math.min(pages - 1, Math.floor(m.at * pages));
  const off = page * PAGE;
  let x = m.seed | 1;
  const next = (): number => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return x & 0xff; };
  switch (m.kind) {
    case 'bytes': {
      const start = off + (Math.abs(m.seed) % PAGE);
      const end = Math.min(start + Math.min(m.len, 64), off + PAGE);
      for (let i = start; i < end; i++) mem[i] = next();
      dirty.add(page);
      break;
    }
    case 'zero':
      mem.fill(0, off, off + PAGE);
      dirty.add(page);
      break;
    case 'fill':
      mem.fill(m.value, off, off + PAGE);
      dirty.add(page);
      break;
    case 'span': {
      const start = Math.min(mem.length - 1, Math.floor(m.at * mem.length));
      const end = Math.min(mem.length, start + m.len);
      for (let i = start; i < end; i++) mem[i] = m.value ^ (i & 0xff);
      for (let p = Math.floor(start / PAGE); p * PAGE < end; p++) dirty.add(p);
      break;
    }
    case 'revert':
      if (base !== null && off + PAGE <= base.length) mem.set(base.subarray(off, off + PAGE), off);
      else mem.fill(0, off, off + PAGE);
      dirty.add(page);
      break;
  }
}

/** A buffer with the old contents and `extra` zero pages more, as wasm memory.grow gives. */
export function grow(mem: Uint8Array, extraPages: number): Uint8Array {
  const out = new Uint8Array(mem.length + extraPages * PAGE);
  out.set(mem);
  return out;
}

/** Memory of `pages` pages with some structure: zero stretches, random pages, repeated pages. */
export function initialMemory(pages: number, seed: number): Uint8Array {
  const mem = new Uint8Array(pages * PAGE);
  let x = seed | 1;
  const next = (): number => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return x >>> 0; };
  for (let p = 0; p < pages; p++) {
    const r = next() % 8;
    if (r < 3) continue;                       // zero page
    const off = p * PAGE;
    if (r === 3) { mem.fill(next() & 0xff, off, off + PAGE); continue; }
    for (let i = 0; i < PAGE; i += 4) {
      const v = next();
      mem[off + i] = v; mem[off + i + 1] = v >>> 8; mem[off + i + 2] = v >>> 16; mem[off + i + 3] = v >>> 24;
    }
  }
  return mem;
}

export function cardsFor(pages: number, dirty: Set<number>): Uint8Array {
  const c = new Uint8Array(pages);
  for (const p of dirty) if (p < pages) c[p] = 1;
  return c;
}

export function digest(b: Uint8Array): string {
  return createHash('sha1').update(b).digest('hex');
}

/** True if a equals b on b's length and a is zero beyond it. */
export function sameImage(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length < b.length) return false;
  if (Buffer.compare(a.subarray(0, b.length), b) !== 0) return false;
  for (let i = b.length; i < a.length; i++) if (a[i] !== 0) return false;
  return true;
}
