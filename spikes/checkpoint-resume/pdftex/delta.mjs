// How big is a per-page checkpoint really? Pages that differ, bytes that differ, and the stored size of the
// delta under a few encodings. Also: the cost of the quiescent-point hook, and of hashing memory.
import zlib from 'node:zlib';
process.env.MPTIKZ_DIR ??= new URL('../../../../mp-tikz-wasm', import.meta.url).pathname;   // the harness below is imported from a data: URL
import { createHash } from 'node:crypto';
const src = (await import('node:fs')).readFileSync(new URL('./spike.mjs', import.meta.url), 'utf8');
// reuse the harness: everything up to the first test
const head = src.slice(0, src.indexOf('// ---- 0. a first pass'));
const mod = await import('data:text/javascript,' + encodeURIComponent(head.replace("import createTex from './build/tex-tf.mjs';", `import createTex from '${new URL('./build/tex-tf.mjs', import.meta.url)}';`) + '\nexport { newEngine, makeDoc, start, resume, outputs, YIELD };'));
const { newEngine, makeDoc, start, resume, outputs, YIELD } = mod;
let files = { 'doc.tex': makeDoc(40) };
{ const M = await newEngine(files); start(M); const o = outputs(M); for (const n of ['doc.aux', 'doc.toc', 'doc.out']) files[n] = o[n]; }

const M = await newEngine(files);
const toPage = (page, first) => { M.tfShipout = (n) => { if (n === page) M._tf_set_countdown(1); }; M.tfQP = () => { M._tf_set_countdown(0x7fffffff); throw YIELD; }; return first ? start(M) : resume(M); };
const stats = { pages4k: [], pages1k: [], bytes: [], raw4k: [], zstdPages: [], zstdXor: [], lz: [] };
let prev = null, page = 1, r = toPage(page, true), tHash = 0, nHash = 0;
while (r === 'yield') {
  const cur = M.HEAPU8;
  if (prev && page > 3) {
    let p4 = 0, p1 = 0, nb = 0; const chunks = [], xors = [];
    for (let off = 0; off < cur.length; off += 4096) {
      const a = cur.subarray(off, off + 4096), b = prev.subarray(off, off + 4096);
      if (Buffer.compare(a, b) === 0) continue;
      p4++;
      const x = Buffer.alloc(4096);
      for (let i = 0; i < 4096; i++) { x[i] = a[i] ^ b[i]; if (x[i]) nb++; }
      for (let q = 0; q < 4096; q += 1024) if (Buffer.compare(a.subarray(q, q + 1024), b.subarray(q, q + 1024)) !== 0) p1++;
      chunks.push(Buffer.from(a)); xors.push(x);
    }
    stats.pages4k.push(p4 * 4); stats.pages1k.push(p1); stats.bytes.push(nb / 1024);
    stats.zstdPages.push(zlib.zstdCompressSync(Buffer.concat(chunks), { params: { [zlib.constants.ZSTD_c_compressionLevel]: 1 } }).length / 1024);
    stats.zstdXor.push(zlib.zstdCompressSync(Buffer.concat(xors), { params: { [zlib.constants.ZSTD_c_compressionLevel]: 1 } }).length / 1024);
  }
  if (page === 10) { const t = performance.now(); for (let off = 0; off < cur.length; off += 4096) createHash('md5').update(cur.subarray(off, off + 4096)).digest(); tHash = performance.now() - t; nHash = cur.length; }
  prev = cur.slice(); page++; r = toPage(page, false);
}
const med = (a) => { const s = [...a].sort((x, y) => x - y); return `${s[s.length >> 1].toFixed(0)} (max ${s[s.length - 1].toFixed(0)})`; };
console.log(`per typeset page, KiB, median (max), over ${stats.bytes.length} pages:`);
console.log(`  4 KiB pages that differ        ${med(stats.pages4k)}`);
console.log(`  1 KiB pages that differ        ${med(stats.pages1k)}`);
console.log(`  bytes that actually differ     ${med(stats.bytes)}`);
console.log(`  zstd-1 of the changed pages    ${med(stats.zstdPages)}`);
console.log(`  zstd-1 of their XOR with before ${med(stats.zstdXor)}`);
console.log(`md5 of every 4 KiB page of ${(nHash / 2 ** 20).toFixed(0)} MiB: ${tHash.toFixed(0)} ms (JS loop; a wasm SIMD compare or hash is several times faster)`);
// which regions of memory are touched? a coarse histogram by MiB
{
  const M2 = await newEngine(files);
  const tp = (page, first) => { M2.tfShipout = (n) => { if (n === page) M2._tf_set_countdown(1); }; M2.tfQP = () => { M2._tf_set_countdown(0x7fffffff); throw YIELD; }; return first ? start(M2) : resume(M2); };
  tp(30, true); const a = M2.HEAPU8.slice(); tp(31, false); const b = M2.HEAPU8;
  const hist = new Map();
  for (let off = 0; off < b.length; off += 4096) if (Buffer.compare(a.subarray(off, off + 4096), b.subarray(off, off + 4096)) !== 0) hist.set(off >> 20, (hist.get(off >> 20) || 0) + 4);
  console.log('page 30 -> 31, KiB touched per MiB of address space:', [...hist].map(([m, k]) => `${m}:${k}`).join(' '));
}
