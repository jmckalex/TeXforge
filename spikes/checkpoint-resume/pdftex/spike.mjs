// TeXforge feasibility spike: can a running pdfTeX (wasm) be paused, snapshotted, rolled back and resumed
// -- in place and in a fresh instance -- with output byte-identical to an uninterrupted run?
//
//   A  reference: uninterrupted run
//   B  pause/resume in place at thousands of quiescent points (no memory copy)
//   C  rollback in place: snapshot at page p1, run on to page p2, restore the snapshot, finish
//   D  fresh instance: snapshot at page p1 in one instance, restore into a new instance, finish
//
// Reads mp-tikz-wasm's built texmf tree (MPTIKZ_DIR, default ../../../../mp-tikz-wasm); writes nothing.
import createTex from './build/tex-tf.mjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const TEXMF = (process.env.MPTIKZ_DIR ?? new URL('../../../../mp-tikz-wasm', import.meta.url).pathname) + '/build/texmf';
const sha = (u8) => createHash('sha256').update(u8).digest('hex').slice(0, 16);
const YIELD = 'unwind';   // Emscripten's own "unwind the stack, keep the runtime alive" signal

const para = 'The quick brown fox jumps over the lazy dog, while the philosopher considers whether a paragraph, once broken into lines, can ever truly be said to be the same paragraph again. Efficient typesetting, it turns out, is a matter of difficult office affairs and fjords; see Section~\\ref{s:NN} on page~\\pageref{s:NN}. ';
function makeDoc(nsec) {
  let s = '\\documentclass{article}\n\\usepackage{lmodern}\\usepackage[T1]{fontenc}\n\\usepackage{amsmath}\\usepackage{hyperref}\n\\begin{document}\n\\tableofcontents\n';
  for (let i = 0; i < nsec; i++) {
    s += `\\section{Section number ${i}}\\label{s:${i}}\n`;
    for (let p = 0; p < 6; p++) s += para.replaceAll('NN', String((i * 7 + p) % nsec)).repeat(3) + '\n\n';
    s += `\\begin{equation} e^{i\\pi} + ${i} = \\int_0^1 x^{${i}}\\,dx \\end{equation}\n\n`;
    if (i % 5 === 2) s += `Some text\\footnote{A footnote in section ${i}, to keep the insert machinery honest.} and a list:\\begin{itemize}\\item one \\item two $x^2$\\end{itemize}\n\n`;
  }
  return s + '\\end{document}\n';
}

/** A new engine instance with the tree mounted and the job's files in /work. Not started. */
async function newEngine(files) {
  const lines = [];
  const M = await createTex({
    print: (s) => lines.push(s), printErr: (s) => lines.push(s), noInitialRun: true, thisProgram: '/bin/pdftex',
    preRun: [(m) => { m.ENV.TEXMFCNF = '/texmf/web2c'; m.ENV.SOURCE_DATE_EPOCH = '1735689600'; m.ENV.FORCE_SOURCE_DATE = '1'; m.ENV.HOME = '/home'; }],
  });
  M.lines = lines;
  M.FS.mkdir('/bin'); M.FS.writeFile('/bin/pdftex', '');
  M.FS.mkdir('/texmf'); M.FS.mount(M.NODEFS, { root: TEXMF }, '/texmf');
  M.FS.mkdir('/work');
  for (const [n, d] of Object.entries(files)) M.FS.writeFile('/work/' + n, d);
  M.FS.chdir('/work');
  M.tfQP = () => {};
  return M;
}
const ARGS = ['-fmt=latex', '-progname=latex', '-interaction=nonstopmode', '-parse-first-line', '-output-format=pdf', '-jobname=doc', 'doc.tex'];

/** Run `step` (callMain or tf_resume) until the engine yields or exits. Returns 'yield' | 'exit'. */
function drive(M, step) {
  const saved = process.exitCode;
  try { step(); return 'yield'; }                     // callMain swallows the 'unwind' throw itself
  catch (e) {
    if (e === YIELD) return 'yield';
    if (e && e.name === 'ExitStatus') return 'exit';
    throw e;
  } finally { process.exitCode = saved; }
}
const start = (M) => drive(M, () => { M.exited = false; const r = M.callMain([...ARGS]); if (typeof r === 'number' && M.tfDone) M.exited = true; });
const resume = (M) => drive(M, () => { M.stackRestore(M._tf_get_sp_base()); M._tf_resume(); });
const outputs = (M) => { const o = {}; for (const n of M.FS.readdir('/work')) if (!n.startsWith('.') && n !== 'doc.tex') o[n] = M.FS.readFile('/work/' + n); return o; };
const digest = (o) => Object.fromEntries(Object.entries(o).filter(([n]) => !n.endsWith('.log')).map(([n, d]) => [n, `${d.length}:${sha(d)}`]));

// ---- host-side state that lives outside linear memory: open streams and the files being written -----------
function snapshot(M) {
  const t0 = performance.now();
  const mem = M.HEAPU8.slice();                                   // the whole linear memory
  const tMem = performance.now() - t0;
  const streams = [];
  for (let fd = 0; fd < M.FS.streams.length; fd++) {
    const s = M.FS.streams[fd];
    if (s) streams.push({ fd, path: s.path, flags: s.flags, position: s.position });
  }
  const work = {};
  for (const n of M.FS.readdir('/work')) if (!n.startsWith('.')) work[n] = M.FS.readFile('/work/' + n).slice();
  return { mem, streams, work, sp: M._tf_get_sp_base(), qp: M._tf_get_qp(), tMem };
}
function restore(M, snap) {
  const t0 = performance.now();
  if (M.HEAPU8.length < snap.mem.length) { const p = M._malloc(snap.mem.length - M.HEAPU8.length + 65536); M._free(p); }   // grow first
  M.HEAPU8.set(snap.mem);
  const tMem = performance.now() - t0;
  // files in /work as they were (those created since are removed)
  for (const n of M.FS.readdir('/work')) if (!n.startsWith('.') && !(n in snap.work)) { try { M.FS.unlink('/work/' + n); } catch {} }
  // contents of the job's files first, written ones included (a fresh instance has none of them yet)
  for (const [n, d] of Object.entries(snap.work)) {
    if (!M.FS.analyzePath('/work/' + n).exists) M.FS.writeFile('/work/' + n, '');
    const node = M.FS.lookupPath('/work/' + n).node;
    node.contents = d.slice(); node.usedBytes = d.length;
  }
  // streams: close what the snapshot does not have, then make each fd what it was
  for (let fd = 3; fd < M.FS.streams.length; fd++) if (M.FS.streams[fd] && !snap.streams.some((s) => s.fd === fd)) M.FS.close(M.FS.streams[fd]);
  for (const s of snap.streams) {
    if (s.fd < 3) continue;                                        // stdin/stdout/stderr
    const cur = M.FS.streams[s.fd];
    if (cur && cur.path === s.path && cur.flags === s.flags) { cur.position = s.position; continue; }
    if (cur) M.FS.close(cur);
    const isWrite = (s.flags & 3) !== 0;
    const tmp = M.FS.open(s.path, isWrite ? (s.flags & ~(0o1000 | 0o100)) : s.flags);   // never truncate or create on reopen
    let st = tmp;
    if (tmp.fd !== s.fd) { st = M.FS.dupStream(tmp, s.fd); M.FS.close(tmp); }
    st.position = s.position;
  }
  return tMem;
}

// ---- 0. a first pass to get an .aux, .toc and .out, so the measured runs read them -------------------------
const doc = makeDoc(40);
let files = { 'doc.tex': doc };
{
  const M = await newEngine(files);
  const r = start(M);
  const o = outputs(M);
  for (const n of ['doc.aux', 'doc.toc', 'doc.out']) files[n] = o[n];
  console.log(`pass 0 (${r}): ${(M.lines.join('\n').match(/Output written on .*/) || ['no output'])[0]}`);
}

// ---- A. reference ------------------------------------------------------------------------------------------
let refDigest, refQP, refPages = 0;
{
  const M = await newEngine(files);
  M.tfShipout = (n) => { refPages = n; };
  const t = performance.now();
  const r = start(M);
  const ms = performance.now() - t;
  refDigest = digest(outputs(M)); refQP = M._tf_get_qp();
  console.log(`A reference (${r}): ${ms.toFixed(0)} ms, ${refPages} pages, ${refQP} quiescent points, memory ${(M.HEAPU8.length / 2 ** 20).toFixed(0)} MiB`);
  console.log('  ', JSON.stringify(refDigest));
  const M2 = await newEngine(files); start(M2);
  console.log(`   control, a second uninterrupted run: ${JSON.stringify(digest(outputs(M2))) === JSON.stringify(refDigest) ? 'identical' : 'DIFFERENT (engine is not deterministic)'}`);
}
const same = (M) => JSON.stringify(digest(outputs(M))) === JSON.stringify(refDigest);

// ---- B. pause and resume in place, many times ---------------------------------------------------------------
for (const every of [100000, 9973, 997]) {
  const M = await newEngine(files);
  let yields = 0;
  M.tfQP = () => { M._tf_set_countdown(every); yields++; throw YIELD; };
  M._tf_set_countdown(every);
  const t = performance.now();
  let r = start(M);
  while (r === 'yield') r = resume(M);
  console.log(`B pause/resume every ${every} points: ${yields} pauses, ${(performance.now() - t).toFixed(0)} ms -> ${same(M) ? 'IDENTICAL to reference' : 'DIFFERENT'}`);
}

// ---- C. rollback in place -----------------------------------------------------------------------------------
// A checkpoint is taken at the first quiescent point after page p ships: the shipout hook arms the countdown.
async function runToPage(M, page, first = true) {
  M.tfShipout = (n) => { if (n === page) M._tf_set_countdown(1); };
  M.tfQP = () => { M._tf_set_countdown(0x7fffffff); throw YIELD; };
  return first ? start(M) : resume(M);
}
let snapD;
for (const [p1, p2] of [[3, 20], [30, 31], [1, 60]]) {
  const M = await newEngine(files);
  await runToPage(M, p1);
  const snap = snapshot(M);
  if (p1 === 3) snapD = snap;
  await runToPage(M, p2, false);
  const qpThere = M._tf_get_qp();
  const tR = restore(M, snap);
  M.tfShipout = null; M.tfQP = () => {};
  const t = performance.now();
  const r = resume(M);
  console.log(`C snapshot after page ${p1} (point ${snap.qp}), ran on to page ${p2} (point ${qpThere}), rolled back, finished (${r}) in ${(performance.now() - t).toFixed(0)} ms -> ${same(M) ? 'IDENTICAL to reference' : 'DIFFERENT'}   [snapshot copy ${snap.tMem.toFixed(1)} ms, restore copy ${tR.toFixed(1)} ms, ${(snap.mem.length / 2 ** 20).toFixed(0)} MiB]`);
}

// ---- D. restore into a fresh instance ------------------------------------------------------------------------
{
  const M = await newEngine(files);                               // never started: no callMain here at all
  const t0 = performance.now();
  restore(M, snapD);
  const tR = performance.now() - t0;
  const t = performance.now();
  const r = resume(M);
  console.log(`D snapshot after page 3 restored into a FRESH instance (${tR.toFixed(1)} ms), finished (${r}) in ${(performance.now() - t).toFixed(0)} ms -> ${same(M) ? 'IDENTICAL to reference' : 'DIFFERENT'}`);
  if (!same(M)) console.log('   ', JSON.stringify(digest(outputs(M))), '\n', M.lines.slice(-12).join('\n'));
}

// ---- E. how much memory does a page of typesetting touch? ----------------------------------------------------
{
  const PAGE = 4096;
  const M = await newEngine(files);
  let prev = null; const dirty = []; let tCmp = 0;
  let page = 1; let r = await runToPage(M, page);
  while (r === 'yield') {
    const cur = M.HEAPU8;
    if (prev) {
      const t = performance.now();
      let d = 0;
      for (let off = 0; off < cur.length; off += PAGE) {
        if (Buffer.compare(cur.subarray(off, off + PAGE), prev.subarray(off, off + PAGE)) !== 0) d++;
      }
      tCmp += performance.now() - t; dirty.push(d);
    }
    prev = cur.slice();
    page++; r = await runToPage(M, page, false);
  }
  dirty.sort((a, b) => a - b);
  const kb = (n) => (n * PAGE / 1024).toFixed(0);
  console.log(`E memory touched per page of typesetting (4 KiB granularity, ${dirty.length} pages): median ${kb(dirty[dirty.length >> 1])} KiB, 90th pct ${kb(dirty[Math.floor(dirty.length * 0.9)])} KiB, max ${kb(dirty[dirty.length - 1])} KiB of ${(M.HEAPU8.length / 2 ** 20).toFixed(0)} MiB; whole-memory compare ${(tCmp / dirty.length).toFixed(1)} ms each`);
}
