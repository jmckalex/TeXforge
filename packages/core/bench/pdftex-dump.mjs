// Realistic memory images for the checkpoint benchmark: run the pdfTeX spike (read-only) and write
// its linear memory after each shipped page, zstd-compressed, to bench/build/pdftex/page-NNN.bin.zst.
//
//   node packages/core/bench/pdftex-dump.mjs [lastPage=24]
//
// Uses the spike's harness exactly as spikes/checkpoint-resume/pdftex/delta.mjs does: the source
// of spike.mjs up to its first test is imported as a module. Nothing in the spike is written to.
import fs from 'node:fs';
import zlib from 'node:zlib';

const spikeDir = new URL('../../../spikes/checkpoint-resume/pdftex/', import.meta.url);
const outDir = new URL('./build/pdftex/', import.meta.url);
process.env.MPTIKZ_DIR ??= new URL('../../../../mp-tikz-wasm', import.meta.url).pathname;
const lastPage = Number(process.argv[2] ?? 24);

const src = fs.readFileSync(new URL('./spike.mjs', spikeDir), 'utf8');
const head = src.slice(0, src.indexOf('// ---- 0. a first pass'));
const code = head.replace("import createTex from './build/tex-tf.mjs';", `import createTex from '${new URL('./build/tex-tf.mjs', spikeDir)}';`)
  + '\nexport { newEngine, makeDoc, start, resume, outputs, YIELD };';
const { newEngine, makeDoc, start, resume, outputs, YIELD } = await import('data:text/javascript,' + encodeURIComponent(code));

// A first pass for .aux, .toc and .out, as the spike does, so the measured run reads them.
const files = { 'doc.tex': makeDoc(40) };
{ const M = await newEngine(files); start(M); const o = outputs(M); for (const n of ['doc.aux', 'doc.toc', 'doc.out']) files[n] = o[n]; }

fs.mkdirSync(outDir, { recursive: true });
const M = await newEngine(files);
const toPage = (page, first) => {
  M.tfShipout = (n) => { if (n === page) M._tf_set_countdown(1); };
  M.tfQP = () => { M._tf_set_countdown(0x7fffffff); throw YIELD; };
  return first ? start(M) : resume(M);
};
let page = 1;
let r = toPage(page, true);
while (r === 'yield' && page <= lastPage) {
  const mem = M.HEAPU8;
  const z = zlib.zstdCompressSync(mem, { params: { [zlib.constants.ZSTD_c_compressionLevel]: 1 } });
  const name = `page-${String(page).padStart(3, '0')}.bin.zst`;
  fs.writeFileSync(new URL(name, outDir), z);
  console.log(`${name}: ${(mem.length / 2 ** 20).toFixed(0)} MiB -> ${(z.length / 2 ** 20).toFixed(1)} MiB`);
  page++;
  r = toPage(page, false);
}
