// Helpers for cold storage and persistence: zstd level 1, XOR of 4 KiB pages, checksums.
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { PAGE_SIZE } from './slabs.ts';

export const PAGE_WORDS = PAGE_SIZE >>> 2;

const ZSTD_LEVEL_1 = { params: { [zlib.constants.ZSTD_c_compressionLevel]: 1 } };

export function zstd(data: Uint8Array): Uint8Array {
  return zlib.zstdCompressSync(data, ZSTD_LEVEL_1);
}

/** Decompress, refusing anything but exactly `length` bytes. */
export function unzstd(data: Uint8Array, length: number): Uint8Array {
  const out = zlib.zstdDecompressSync(data, { maxOutputLength: Math.max(length, 1) });
  if (out.length !== length) throw new Error(`checkpoint: decompressed ${out.length} bytes, expected ${length}`);
  return aligned(out);
}

/** The same bytes in a buffer whose offset allows an Int32Array view. */
export function aligned(b: Uint8Array): Uint8Array {
  return (b.byteOffset & 7) === 0 ? b : Uint8Array.from(b);
}

export function words(b: Uint8Array): Int32Array {
  return new Int32Array(b.buffer, b.byteOffset, b.byteLength >>> 2);
}

/** dst[d..] = a[x..] ^ b[y..] for one page; any of the three may alias. Offsets in words. */
export function xorPage(dst: Int32Array, d: number, a: Int32Array, x: number, b: Int32Array, y: number): void {
  for (let i = 0; i < PAGE_WORDS; i += 4) {
    dst[d + i] = a[x + i]! ^ b[y + i]!;
    dst[d + i + 1] = a[x + i + 1]! ^ b[y + i + 1]!;
    dst[d + i + 2] = a[x + i + 2]! ^ b[y + i + 2]!;
    dst[d + i + 3] = a[x + i + 3]! ^ b[y + i + 3]!;
  }
}

/** dst[d..] ^= a[x..] for one page. Offsets in words. */
export function xorPageInto(dst: Int32Array, d: number, a: Int32Array, x: number): void {
  for (let i = 0; i < PAGE_WORDS; i += 4) {
    dst[d + i] = dst[d + i]! ^ a[x + i]!;
    dst[d + i + 1] = dst[d + i + 1]! ^ a[x + i + 1]!;
    dst[d + i + 2] = dst[d + i + 2]! ^ a[x + i + 2]!;
    dst[d + i + 3] = dst[d + i + 3]! ^ a[x + i + 3]!;
  }
}

export function pageIsZero(w: Int32Array, x: number): boolean {
  for (let i = 0; i < PAGE_WORDS; i += 4) {
    if ((w[x + i]! | w[x + i + 1]! | w[x + i + 2]! | w[x + i + 3]!) !== 0) return false;
  }
  return true;
}

export function sha256(parts: Uint8Array[]): Uint8Array {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
}
