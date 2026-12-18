// make-xdv-corpus.mjs -- the XDV corpus of xdvipdfmx-fidelity.test.ts (docs/04-engine-abi.md §7.9):
// mp-tikz-wasm's ten golden XeTeX XDV files, and the documents of docs-xetex run through its stock
// xetex.wasm (two passes), each with the PDF its stock xdvipdfmx.wasm makes of it
// (`xdvipdfmx -q -E`, SOURCE_DATE_EPOCH=1735689600, FORCE_SOURCE_DATE=1) as ref.pdf.
//
//   node packages/core/test/preview-fidelity/make-xdv-corpus.mjs <out-dir> [case]
//
// then run the test with TF_XDV_CORPUS=<out-dir> TF_XDV_TEXMF=$MPTIKZ_DIR/build/texmf.
// Reads a built mp-tikz-wasm checkout ($MPTIKZ_DIR, default ../mp-tikz-wasm beside this
// repository; its golden XeTeX outputs, test/golden/_out/xetex, from its own golden test run) and
// never writes to it. Nothing it makes is committed.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '../../../..');
const MP = path.resolve(process.env.MPTIKZ_DIR ?? path.join(ROOT, '../mp-tikz-wasm'));
const TEXMF = path.join(MP, 'build/texmf');
const GOLDEN = path.join(MP, 'test/golden/xetex');
const GOLDEN_OUT = path.join(MP, 'test/golden/_out/xetex');
const OWN = path.join(HERE, 'docs-xetex');
const EPOCH = { SOURCE_DATE_EPOCH: '1735689600', FORCE_SOURCE_DATE: '1' };

const [out, only] = process.argv.slice(2);
if (!out) {
  console.error('usage: make-xdv-corpus.mjs <out-dir> [case]');
  process.exit(2);
}
const C = path.resolve(out);
for (const p of [TEXMF, GOLDEN, GOLDEN_OUT, path.join(MP, 'dist/xetex.mjs'), path.join(MP, 'dist/xdvipdfmx.mjs')]) {
  if (!fs.existsSync(p)) {
    console.error(`missing: ${p}`);
    process.exit(1);
  }
}

/** One run of mp-tikz-wasm's module `mod` (xetex or xdvipdfmx) in `cwd`, the tree at /texmf. */
async function runModule(mod, prog, args, cwd) {
  const create = (await import(pathToFileURL(path.join(MP, 'dist', `${mod}.mjs`)).href)).default;
  const lines = [];
  let code = -1;
  const M = await create({
    print: (s) => lines.push(s),
    printErr: (s) => lines.push(s),
    noInitialRun: true,
    thisProgram: `/bin/${prog}`,
    preRun: [(m) => Object.assign(m.ENV, { TEXMFCNF: '/texmf/web2c', ...EPOCH, FONTCONFIG_FILE: '/texmf/fonts/conf/fonts.conf', ICU_DATA: '/texmf/icu' })],
    onExit: (c) => { code = c; },
  });
  M.FS.mkdir('/bin');
  M.FS.writeFile(`/bin/${prog}`, '');
  M.FS.mkdir('/texmf');
  M.FS.mount(M.NODEFS, { root: TEXMF }, '/texmf');
  M.FS.mkdir('/work');
  M.FS.mount(M.NODEFS, { root: cwd }, '/work');
  M.FS.chdir('/work');
  try {
    const r = M.callMain(args);
    if (typeof r === 'number') code = r;
  } catch (e) {
    if (e?.name === 'ExitStatus') code = e.status;
    else throw e;
  }
  return { code, out: lines.join('\n') };
}

const want = (c) => !only || c === only;
fs.mkdirSync(C, { recursive: true });
const assets = (d) => {
  for (const a of ['pic.png', 'pic.jpg']) fs.copyFileSync(path.join(GOLDEN, a), path.join(d, a));
};
for (const g of fs.readdirSync(GOLDEN).filter((f) => f.endsWith('.tex')).map((f) => f.slice(0, -4)).filter(want)) {
  const d = path.join(C, g);
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d);
  fs.copyFileSync(path.join(GOLDEN_OUT, `${g}-wasm`, 'doc.xdv'), path.join(d, 'doc.xdv'));
  assets(d);
}
for (const own of fs.readdirSync(OWN).filter((f) => f.endsWith('.tex')).map((f) => f.slice(0, -4)).filter(want)) {
  const d = path.join(C, own);
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d);
  fs.copyFileSync(path.join(OWN, `${own}.tex`), path.join(d, 'doc.tex'));
  assets(d);
  fs.copyFileSync(path.join(GOLDEN_OUT, '05-tikz-wasm/doc.pdf'), path.join(d, 'inc.pdf'));
  for (let pass = 0; pass < 2; pass++) {
    const r = await runModule('xetex', 'xelatex', ['-fmt=xelatex', '-no-pdf', '-interaction=nonstopmode', 'doc.tex'], d);
    console.log(own, 'pass', pass, 'xetex exit', r.code);
  }
}
for (const c of fs.readdirSync(C).filter(want)) {
  const d = path.join(C, c);
  if (!fs.existsSync(path.join(d, 'doc.xdv'))) continue;
  const r = await runModule('xdvipdfmx', 'xdvipdfmx', ['-q', '-E', 'doc.xdv'], d);
  fs.renameSync(path.join(d, 'doc.pdf'), path.join(d, 'ref.pdf'));
  console.log(c, 'xdvipdfmx exit', r.code, r.out.slice(0, 300));
}
console.log(`TF_XDV_CORPUS=${C} TF_XDV_TEXMF=${TEXMF}`);
