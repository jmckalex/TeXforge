// Ways to find the 4 KiB pages of a 128 MiB image that differ from a base image.
//
//   node packages/core/bench/compare-kernels.ts [runs=15]
//
// Each kernel produces the list of differing pages, checked against the known answer. Two images:
// "dense" (every byte random, no zero pages: the worst case) and, if bench/build/pdftex/ exists
// (node packages/core/bench/pdftex-dump.mjs), "pdftex" (memory after page 10 and page 11 of the
// spike's document). Results are recorded in handover/core-checkpoint.md.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { denseImage, fmt, PAGE, MiB, timeIt, typesetOnePage } from './synthetic.ts';
import { instantiateSimd } from './wasm-simd.ts';

const RUNS = Number(process.argv[2] ?? 15);

interface Case { name: string; mem: Buffer; base: Buffer; expect: number[] }

function cases(): Case[] {
  const out: Case[] = [];
  const base = denseImage(128 * MiB, 7);
  const mem = Uint8Array.from(base);
  const m = typesetOnePage(mem, 42);
  out.push({ name: 'dense', mem: Buffer.from(mem.buffer), base: Buffer.from(base.buffer), expect: m.pages });
  const dir = new URL('./build/pdftex/', import.meta.url);
  const f10 = new URL('page-010.bin.zst', dir), f11 = new URL('page-011.bin.zst', dir);
  if (fs.existsSync(f10) && fs.existsSync(f11)) {
    const b = zlib.zstdDecompressSync(fs.readFileSync(f10));
    const a = zlib.zstdDecompressSync(fs.readFileSync(f11));
    const expect: number[] = [];
    for (let o = 0; o < a.length; o += PAGE) if (a.compare(b, o, o + PAGE, o, o + PAGE) !== 0) expect.push(o / PAGE);
    out.push({ name: 'pdftex', mem: a, base: b, expect });
  }
  return out;
}

type Kernel = (mem: Buffer, base: Buffer) => number[];

const kernels: Record<string, Kernel> = {
  'Buffer.compare on subarrays, per page': (mem, base) => {
    const d: number[] = [];
    for (let o = 0; o < mem.length; o += PAGE) if (Buffer.compare(mem.subarray(o, o + PAGE), base.subarray(o, o + PAGE)) !== 0) d.push(o / PAGE);
    return d;
  },
  'buf.compare with offsets, per page': (mem, base) => {
    const d: number[] = [];
    for (let o = 0; o < mem.length; o += PAGE) if (mem.compare(base, o, o + PAGE, o, o + PAGE) !== 0) d.push(o / PAGE);
    return d;
  },
  'buf.compare with offsets, 1 MiB then per page': (mem, base) => {
    const d: number[] = [];
    for (let r = 0; r < mem.length; r += MiB) {
      if (mem.compare(base, r, r + MiB, r, r + MiB) === 0) continue;
      for (let o = r; o < r + MiB; o += PAGE) if (mem.compare(base, o, o + PAGE, o, o + PAGE) !== 0) d.push(o / PAGE);
    }
    return d;
  },
  'buf.compare with offsets, 64 KiB then per page': (mem, base) => {
    const d: number[] = [];
    const C = 64 * 1024;
    for (let r = 0; r < mem.length; r += C) {
      if (mem.compare(base, r, r + C, r, r + C) === 0) continue;
      for (let o = r; o < r + C; o += PAGE) if (mem.compare(base, o, o + PAGE, o, o + PAGE) !== 0) d.push(o / PAGE);
    }
    return d;
  },
  'Int32Array loop, per page': (mem, base) => {
    const a = new Int32Array(mem.buffer, mem.byteOffset, mem.length >> 2);
    const b = new Int32Array(base.buffer, base.byteOffset, base.length >> 2);
    const d: number[] = [];
    const W = PAGE >> 2;
    for (let p = 0, w = 0; w < a.length; p++, w += W) {
      for (let i = w, e = w + W; i < e; i += 4) {
        if (((a[i]! ^ b[i]!) | (a[i + 1]! ^ b[i + 1]!) | (a[i + 2]! ^ b[i + 2]!) | (a[i + 3]! ^ b[i + 3]!)) !== 0) { d.push(p); break; }
      }
    }
    return d;
  },
  'BigUint64Array loop, per page': (mem, base) => {
    const a = new BigUint64Array(mem.buffer, mem.byteOffset, mem.length >> 3);
    const b = new BigUint64Array(base.buffer, base.byteOffset, base.length >> 3);
    const d: number[] = [];
    const W = PAGE >> 3;
    for (let p = 0, w = 0; w < a.length; p++, w += W) {
      for (let i = w, e = w + W; i < e; i++) if (a[i] !== b[i]) { d.push(p); break; }
    }
    return d;
  },
};

for (const c of cases()) {
  console.log(`\n== ${c.name}: ${c.mem.length / MiB} MiB, ${c.expect.length} pages differ (${(c.expect.length * PAGE / MiB).toFixed(2)} MiB)`);
  const want = c.expect.join(',');
  for (const [name, k] of Object.entries(kernels)) {
    const runs = name.startsWith('BigUint64') || name.startsWith('Int32') ? Math.min(RUNS, 5) : RUNS;
    if (k(c.mem, c.base).join(',') !== want) { console.log(`  ${name}: WRONG`); continue; }
    console.log(`  ${name.padEnd(48)} ${fmt(timeIt(runs, () => k(c.mem, c.base)))}`);
  }
  // wasm SIMD: both images copied into one wasm memory (not timed); the kernel alone is timed.
  const simd = instantiateSimd(c.mem.length * 2 + 65536 * 4);
  const A = 0, B = c.mem.length, OUT = c.mem.length * 2;
  simd.u8.set(c.mem, A); simd.u8.set(c.base, B);
  const pages = c.mem.length / PAGE;
  const scan = (): number[] => {
    const n = simd.scan(A, B, pages, OUT);
    return Array.from(new Uint32Array(simd.memory.buffer, OUT, n));
  };
  const perPage = (): number[] => {
    const d: number[] = [];
    for (let p = 0; p < pages; p++) if (simd.eq(A + p * PAGE, B + p * PAGE, PAGE) === 0) d.push(p);
    return d;
  };
  const coalesced = (): number[] => {
    const d: number[] = [];
    for (let r = 0; r < c.mem.length; r += MiB) {
      if (simd.eq(A + r, B + r, MiB) === 1) continue;
      for (let o = r; o < r + MiB; o += PAGE) if (simd.eq(A + o, B + o, PAGE) === 0) d.push(o / PAGE);
    }
    return d;
  };
  for (const [name, k] of [['wasm SIMD, whole scan in one call', scan], ['wasm SIMD, one call per page', perPage], ['wasm SIMD, 1 MiB then per page', coalesced]] as const) {
    if (k().join(',') !== want) { console.log(`  ${name}: WRONG`); continue; }
    console.log(`  ${name.padEnd(48)} ${fmt(timeIt(RUNS, k))}`);
  }
  // For scale: one straight copy and one straight compare of the whole image.
  const dst = Buffer.allocUnsafe(c.mem.length);
  dst.set(c.base);
  console.log(`  ${'(memcpy of the whole image, for scale)'.padEnd(48)} ${fmt(timeIt(RUNS, () => { dst.set(c.mem); }))}`);
  dst.set(c.base);   // equal images, so memcmp reads all of both
  console.log(`  ${'(one memcmp of two equal images, for scale)'.padEnd(48)} ${fmt(timeIt(RUNS, () => { if (dst.compare(c.base) !== 0) throw new Error('unequal'); }))}`);
}
