/** XXH64 (docs/05 §2): against `xxh64sum` and a BigInt transcription of the specification. */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { xxh64Hex } from '../../src/vfs/hash.ts';
import { enc, RUNS } from './support.ts';

const M = (1n << 64n) - 1n;
const P1 = 0x9e3779b185ebca87n, P2 = 0xc2b2ae3d27d4eb4fn, P3 = 0x165667b19e3779f9n, P4 = 0x85ebca77c2b2ae63n, P5 = 0x27d4eb2f165667c5n;
const rotl = (x: bigint, r: bigint) => ((x << r) | (x >> (64n - r))) & M;
const round = (acc: bigint, input: bigint) => (rotl((acc + input * P2) & M, 31n) * P1) & M;
const merge = (acc: bigint, v: bigint) => (((acc ^ round(0n, v)) * P1) + P4) & M;

/** The XXH64 specification, transcribed directly with BigInt. Slow; for checking only. */
function reference(b: Uint8Array): string {
  const r64 = (i: number) => new DataView(b.buffer, b.byteOffset).getBigUint64(i, true);
  const r32 = (i: number) => BigInt(new DataView(b.buffer, b.byteOffset).getUint32(i, true));
  let i = 0;
  let h: bigint;
  if (b.length >= 32) {
    let v1 = (P1 + P2) & M, v2 = P2, v3 = 0n, v4 = (M + 1n - P1) & M;
    while (i + 32 <= b.length) {
      v1 = round(v1, r64(i)); v2 = round(v2, r64(i + 8)); v3 = round(v3, r64(i + 16)); v4 = round(v4, r64(i + 24));
      i += 32;
    }
    h = (rotl(v1, 1n) + rotl(v2, 7n) + rotl(v3, 12n) + rotl(v4, 18n)) & M;
    h = merge(merge(merge(merge(h, v1), v2), v3), v4);
  } else h = P5;
  h = (h + BigInt(b.length)) & M;
  for (; i + 8 <= b.length; i += 8) h = ((rotl(h ^ round(0n, r64(i)), 27n) * P1) + P4) & M;
  if (i + 4 <= b.length) { h = ((rotl(h ^ ((r32(i) * P1) & M), 23n) * P2) + P3) & M; i += 4; }
  for (; i < b.length; i++) h = (rotl(h ^ ((BigInt(b[i]!) * P5) & M), 11n) * P1) & M;
  h ^= h >> 33n; h = (h * P2) & M; h ^= h >> 29n; h = (h * P3) & M; h ^= h >> 32n;
  return h.toString(16).padStart(16, '0');
}

describe('xxh64', () => {
  it('matches xxh64sum', () => {
    // printf '%s' "$s" | xxh64sum, xxHash 0.8.
    const vectors: Array<[string, string]> = [
      ['', 'ef46db3751d8e999'],
      ['a', 'd24ec4f1a98c6e5b'],
      ['abc', '44bc2cf5ad770999'],
      ['Nobody inspects the spammish repetition', 'fbcea83c8a378bf1'],
      ['0123456789abcdef0123456789abcdef', '642a94958e71e6c5'],
      ['0123456789abcdef0123456789abcdef0', 'e87684f08d6d0816'],
      ['The quick brown fox jumps over the lazy dog, again and again and again!!', '9b9a52953d115909'],
    ];
    for (const [s, h] of vectors) expect(xxh64Hex(enc(s))).toBe(h);
  });

  it('matches the specification on random input', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 200 }), (b) => {
        expect(xxh64Hex(b)).toBe(reference(b));
      }),
      { numRuns: RUNS },
    );
  });
});
