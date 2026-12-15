// TeXforge feasibility spike, LuaTeX: can a running LuaLaTeX (wasm, PDF mode, luaotfload shaping OpenType text)
// be paused, snapshotted, rolled back and resumed -- in place and in a fresh instance -- with output
// byte-identical to an uninterrupted run?
//
//   A  reference: uninterrupted run (+ a second one: is the engine deterministic at all?)
//   B  pause/resume in place at many quiescent points (no memory copy)
//   C  rollback in place: snapshot after page p1, run on to page p2, restore the snapshot, finish
//   D  fresh instance: snapshot in one instance, restore into a new one that never ran main(), finish
//   E  memory touched per typeset page (4 KiB granularity), snapshot/restore copy times
//
// Reads mp-tikz-wasm's built texmf tree; writes nothing outside this directory.
//   node spike-lua.mjs [lm|garamond|all]
import createLuaTeX from './build/luatex-tf.mjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const TEXMF = (process.env.MPTIKZ_DIR ?? new URL('../../../../mp-tikz-wasm', import.meta.url).pathname) + '/build/texmf';
const FONT_DB = 'luaotfload-names.lua.gz';
const sha = (u8) => createHash('sha256').update(u8).digest('hex').slice(0, 16);
const YIELD = 'unwind';   // Emscripten's own "unwind the stack, keep the runtime alive" signal
const ROOTS = ['/work', '/texmf-var'];   // everything the engine can write: host-side state

const para = 'The quick brown fox jumps over the lazy dog, while the philosopher considers whether a paragraph, once broken into lines, can ever truly be said to be the same paragraph again. Efficient typesetting, it turns out, is a matter of difficult office affairs and fjords; see Section~\\ref{s:NN} on page~\\pageref{s:NN}. ';
function makeDoc(nsec, preamble) {
  let s = '\\documentclass{article}\n' + preamble + '\\usepackage{amsmath}\\usepackage{hyperref}\n' +
    '\\newtoks\\mytoks \\newcount\\nest \\mytoks={\\setbox0\\hbox{nested \\the\\nest}\\global\\advance\\nest by 1 }\n' +
    '\\begin{document}\n\\tableofcontents\n';
  for (let i = 0; i < nsec; i++) {
    s += `\\section{Section number ${i}}\\label{s:${i}}\n`;
    for (let p = 0; p < 6; p++) s += para.replaceAll('NN', String((i * 7 + p) % nsec)).repeat(3) + '\n\n';
    s += `\\begin{equation} e^{i\\pi} + ${i} = \\int_0^1 x^{${i}}\\,dx \\end{equation}\n\n`;
    // a nested main loop run from Lua (local_control), and Lua printing back into TeX
    s += `Nested: \\directlua{tex.runtoks("mytoks") tex.sprint("lua says " .. tostring(tex.count.nest))}, width \\the\\wd0.\n\n`;
    if (i % 5 === 2) s += `Some text\\footnote{A footnote in section ${i}, to keep the insert machinery honest.} and a list:\\begin{itemize}\\item one \\item two $x^2$\\end{itemize}\n\n`;
  }
  return s + '\\typeout{NESTED-RUNS=\\the\\nest}\\end{document}\n';
}

function mkdirp(FS, dir) { let cur = ''; for (const p of dir.split('/').filter(Boolean)) { cur += '/' + p; if (!FS.analyzePath(cur).exists) FS.mkdir(cur); } }
function writeDeep(FS, path, data) { mkdirp(FS, path.slice(0, path.lastIndexOf('/'))); FS.writeFile(path, data); }
function listFiles(FS, dir) {
  const out = [];
  const walk = (d) => { for (const n of FS.readdir(d)) { if (n === '.' || n === '..') continue; const p = d + '/' + n; if (FS.isDir(FS.stat(p).mode)) walk(p); else out.push(p); } };
  if (FS.analyzePath(dir).exists) walk(dir);
  return out;
}
const readTree = (M) => { const t = {}; for (const r of ROOTS) for (const p of listFiles(M.FS, r)) t[p] = M.FS.readFile(p).slice(); return t; };

/** A new engine instance with the tree mounted and the given files in place. Not started. */
async function newEngine(tree) {
  const lines = [];
  const M = await createLuaTeX({
    print: (s) => lines.push(s), printErr: (s) => lines.push(s), noInitialRun: true, thisProgram: '/bin/luatex',
    preRun: [(m) => { m.ENV.TEXMFCNF = '/texmf/web2c'; m.ENV.SOURCE_DATE_EPOCH = '1735689600'; m.ENV.FORCE_SOURCE_DATE = '1'; m.ENV.HOME = '/home'; }],
  });
  M.lines = lines;
  M.FS.mkdir('/bin'); M.FS.writeFile('/bin/luatex', '');
  M.FS.mkdir('/texmf'); M.FS.mount(M.NODEFS, { root: TEXMF }, '/texmf');
  M.FS.mkdir('/work'); M.FS.mkdir('/texmf-var');
  for (const [p, d] of Object.entries(tree)) writeDeep(M.FS, p, d);
  M.FS.chdir('/work');
  M.tfQP = () => {};
  return M;
}
const ARGS = ['-fmt=dvilualatex', '-progname=dvilualatex', '-interaction=nonstopmode', '--utc', '-output-format=pdf', '-jobname=doc', 'doc.tex'];

function drive(M, step) {
  const saved = process.exitCode;
  try { step(); return 'yield'; }                     // callMain swallows the 'unwind' throw itself
  catch (e) {
    if (e === YIELD) return 'yield';
    if (e && e.name === 'ExitStatus') return 'exit';
    throw e;
  } finally { process.exitCode = saved; }
}
const start = (M) => drive(M, () => { M.callMain([...ARGS]); });
const resume = (M) => drive(M, () => { M.stackRestore(M._tf_get_sp_base()); M._tf_resume(); });
const outputs = (M) => { const o = {}; for (const p of listFiles(M.FS, '/work')) if (p !== '/work/doc.tex') o[p.slice(6)] = M.FS.readFile(p); return o; };
const digest = (o) => Object.fromEntries(Object.entries(o).filter(([n]) => !n.endsWith('.log')).map(([n, d]) => [n, `${d.length}:${sha(d)}`]));
const varDigest = (M) => JSON.stringify(listFiles(M.FS, '/texmf-var').sort().map((p) => [p, sha(M.FS.readFile(p))]));

// ---- host-side state outside linear memory: open streams and every file the engine can write --------------
function snapshot(M) {
  const t0 = performance.now();
  const mem = M.HEAPU8.slice();
  const tMem = performance.now() - t0;
  const streams = [];
  for (let fd = 0; fd < M.FS.streams.length; fd++) {
    const s = M.FS.streams[fd];
    if (s) streams.push({ fd, path: s.path, flags: s.flags, position: s.position });
  }
  return { mem, streams, tree: readTree(M), cwd: M.FS.cwd(), qp: M._tf_get_qp(), tMem };
}
function restore(M, snap) {
  const t0 = performance.now();
  if (M.HEAPU8.length < snap.mem.length) { const p = M._malloc(snap.mem.length); M._free(p); }   // grow first: the break moves past the snapshot's size
  if (M.HEAPU8.length < snap.mem.length) throw new Error('could not grow memory to the snapshot size');
  M.HEAPU8.set(snap.mem);
  const tMem = performance.now() - t0;
  for (const r of ROOTS) for (const p of listFiles(M.FS, r)) if (!(p in snap.tree)) { try { M.FS.unlink(p); } catch {} }
  for (const [p, d] of Object.entries(snap.tree)) {
    if (!M.FS.analyzePath(p).exists) writeDeep(M.FS, p, '');
    const node = M.FS.lookupPath(p).node;
    node.contents = d.slice(); node.usedBytes = d.length;
  }
  for (let fd = 3; fd < M.FS.streams.length; fd++) if (M.FS.streams[fd] && !snap.streams.some((s) => s.fd === fd)) M.FS.close(M.FS.streams[fd]);
  for (const s of snap.streams) {
    if (s.fd < 3) continue;
    const cur = M.FS.streams[s.fd];
    if (cur && cur.path === s.path && cur.flags === s.flags) { cur.position = s.position; continue; }
    if (cur) M.FS.close(cur);
    const isWrite = (s.flags & 3) !== 0;
    const tmp = M.FS.open(s.path, isWrite ? (s.flags & ~(0o1000 | 0o100)) : s.flags);   // never truncate or create on reopen
    let st = tmp;
    if (tmp.fd !== s.fd) { st = M.FS.dupStream(tmp, s.fd); M.FS.close(tmp); }
    st.position = s.position;
  }
  M.FS.chdir(snap.cwd);
  return tMem;
}

async function suite(name, preamble, nsec, spans) {
  console.log(`\n===== ${name} =====`);
  const doc = makeDoc(nsec, preamble);
  // ---- 0. warm-up passes: the .aux/.toc/.out, and luaotfload's cache in /texmf-var, until both are stable -----
  let tree = { '/work/doc.tex': doc, [`/texmf-var/luatex-cache/generic/names/${FONT_DB}`]: fs.readFileSync(`${TEXMF}/luaotfload/${FONT_DB}`) };
  for (let pass = 0; pass < 3; pass++) {
    const M = await newEngine(tree);
    const t = performance.now();
    const r = start(M);
    const before = JSON.stringify(Object.keys(tree).sort().map((p) => [p, sha(tree[p])]));
    const o = outputs(M);
    const next = { '/work/doc.tex': doc };
    for (const n of ['doc.aux', 'doc.toc', 'doc.out']) if (o[n]) next['/work/' + n] = o[n];
    for (const p of listFiles(M.FS, '/texmf-var')) next[p] = M.FS.readFile(p).slice();
    tree = next;
    const after = JSON.stringify(Object.keys(tree).sort().map((p) => [p, sha(tree[p])]));
    const log = M.lines.join('\n');
    console.log(`pass ${pass} (${r}): ${(performance.now() - t).toFixed(0)} ms, ${(log.match(/Output written on .*/) || ['NO OUTPUT'])[0]}, memory ${(M.HEAPU8.length / 2 ** 20).toFixed(0)} MiB, cache files ${listFiles(M.FS, '/texmf-var').length}, inputs ${before === after ? 'stable' : 'changed'}`);
    if (pass === 0) {
      const texlog = new TextDecoder().decode(o['doc.log'] ?? new Uint8Array());
      const fonts = [...new Set((texlog + log).match(/[\w-]+\.otf/g) || [])];
      console.log(`   OpenType faces in the log: ${fonts.join(', ') || 'none'}`);
      if (!/Output written/.test(log)) { console.log(log.split('\n').slice(-25).join('\n')); return; }
    }
  }

  // ---- A. reference ----------------------------------------------------------------------------------------
  let refDigest, refVar, refPages = 0, refQP;
  {
    const M = await newEngine(tree);
    M.tfShipout = (n) => { refPages = n; };
    const t = performance.now();
    const r = start(M);
    const ms = performance.now() - t;
    refDigest = JSON.stringify(digest(outputs(M))); refVar = varDigest(M); refQP = M._tf_get_qp();
    console.log(`A reference (${r}): ${ms.toFixed(0)} ms, ${refPages} pages, ${refQP} quiescent points, memory ${(M.HEAPU8.length / 2 ** 20).toFixed(0)} MiB; ${(M.lines.join('\n').match(/NESTED-RUNS=\d+/) || ['no nested-run count'])[0]}; errors in log: ${(M.lines.join('\n').match(/^!.*/gm) || []).length}`);
    console.log('  ', refDigest);
    const M2 = await newEngine(tree); start(M2);
    console.log(`   control, a second uninterrupted run: ${JSON.stringify(digest(outputs(M2))) === refDigest ? 'identical' : 'DIFFERENT (engine is not deterministic)'}; cache dir ${varDigest(M2) === refVar ? 'identical' : 'different'}`);
  }
  const verdict = (M) => {
    const d = JSON.stringify(digest(outputs(M)));
    if (d === refDigest && varDigest(M) === refVar) return 'IDENTICAL to reference';
    return `DIFFERENT ${d === refDigest ? '(outputs same, cache dir differs)' : d}`;
  };

  // ---- B. pause and resume in place, many times -------------------------------------------------------------
  for (const every of [100000, 9973, 997, 97]) {
    const M = await newEngine(tree);
    let yields = 0;
    M.tfQP = () => { M._tf_set_countdown(every); yields++; throw YIELD; };
    M._tf_set_countdown(every);
    const t = performance.now();
    let r = start(M);
    while (r === 'yield') r = resume(M);
    console.log(`B pause/resume every ${every} points: ${yields} pauses (${M._tf_get_blocked()} deferred by the nesting guard), ${(performance.now() - t).toFixed(0)} ms -> ${verdict(M)}`);
  }

  // ---- C. rollback in place ---------------------------------------------------------------------------------
  const runToPage = (M, page, first = true) => {
    M.tfShipout = (n) => { if (n === page) M._tf_set_countdown(1); };
    M.tfQP = () => { M._tf_set_countdown(0x7fffffff); throw YIELD; };
    return first ? start(M) : resume(M);
  };
  let snapD;
  for (const [p1, p2] of spans) {
    const M = await newEngine(tree);
    runToPage(M, p1);
    const snap = snapshot(M);
    if (!snapD) { snapD = snap; console.log('   open streams at the snapshot: ' + snap.streams.map((x) => `${x.fd}:${x.path.replace(/^.*\//, '')}${(x.flags & 3) ? '(w)' : ''}@${x.position}`).join(' ')); }
    const r2 = runToPage(M, p2, false);
    const qpThere = M._tf_get_qp();
    const memThere = M.HEAPU8.length;
    const tR = restore(M, snap);
    M.tfShipout = null; M.tfQP = () => {};
    const t = performance.now();
    const r = resume(M);
    console.log(`C snapshot after page ${p1} (point ${snap.qp}), ran on to page ${p2} (${r2}, point ${qpThere}), rolled back, finished (${r}) in ${(performance.now() - t).toFixed(0)} ms -> ${verdict(M)}   [snapshot copy ${snap.tMem.toFixed(1)} ms, restore copy ${tR.toFixed(1)} ms, ${(snap.mem.length / 2 ** 20).toFixed(0)} MiB at snapshot, ${(memThere / 2 ** 20).toFixed(0)} MiB at rollback, ${snap.streams.length} open streams]`);
    if (!verdict(M).startsWith('IDENT')) console.log('   log tail:\n' + M.lines.slice(-8).join('\n'));
  }

  // ---- D. restore into a fresh instance ----------------------------------------------------------------------
  {
    const M = await newEngine({});                                // nothing but the mounted tree; main() never runs here
    const t0 = performance.now();
    restore(M, snapD);
    const tR = performance.now() - t0;
    const t = performance.now();
    let r;
    try { r = resume(M); } catch (e) { r = `THREW ${e && (e.message || e.name || e)}`; }
    console.log(`D snapshot after page ${spans[0][0]} restored into a FRESH instance (${tR.toFixed(1)} ms), finished (${r}) in ${(performance.now() - t).toFixed(0)} ms -> ${verdict(M)}`);
    if (!verdict(M).startsWith('IDENT')) console.log('   log tail:\n' + M.lines.slice(-12).join('\n'));
    // and again, pausing often after the transplant
    const M2 = await newEngine({});
    restore(M2, snapD);
    let yields = 0;
    M2.tfQP = () => { M2._tf_set_countdown(4999); yields++; throw YIELD; };
    M2._tf_set_countdown(4999);
    let r2 = resume(M2);
    while (r2 === 'yield') r2 = resume(M2);
    console.log(`D' the same, then ${yields} pauses on the way to the end -> ${verdict(M2)}`);
  }

  // ---- E. how much memory does a page of typesetting touch? --------------------------------------------------
  {
    const PAGE = 4096;
    const M = await newEngine(tree);
    let prev = null; const dirty = []; let tCmp = 0;
    let page = 1; let r = runToPage(M, page);
    while (r === 'yield') {
      const cur = M.HEAPU8;
      if (prev) {
        const t = performance.now();
        let d = 0;
        const n = Math.min(cur.length, prev.length);
        for (let off = 0; off < n; off += PAGE) if (Buffer.compare(cur.subarray(off, off + PAGE), prev.subarray(off, off + PAGE)) !== 0) d++;
        d += (cur.length - n) / PAGE;
        tCmp += performance.now() - t; dirty.push(d);
      }
      prev = cur.slice();
      page++; r = runToPage(M, page, false);
    }
    const seq = dirty.slice();
    dirty.sort((a, b) => a - b);
    const kb = (n) => (n * PAGE / 1024).toFixed(0);
    console.log(`E memory touched per page (4 KiB granularity, ${dirty.length} pages): median ${kb(dirty[dirty.length >> 1])} KiB, 90th pct ${kb(dirty[Math.floor(dirty.length * 0.9)])} KiB, max ${kb(dirty[dirty.length - 1])} KiB of ${(M.HEAPU8.length / 2 ** 20).toFixed(0)} MiB; whole-memory compare ${(tCmp / dirty.length).toFixed(1)} ms each -> ${verdict(M)}`);
    console.log(`   per page, MiB: ${seq.map((d) => (d * PAGE / 2 ** 20).toFixed(1)).join(' ')}`);
  }
}

const which = process.argv[2] ?? 'all';
if (which === 'lm' || which === 'all')
  await suite('LuaLaTeX, default fonts (Latin Modern OpenType through luaotfload)', '', 40, [[3, 20], [30, 31], [1, 60]]);
if (which === 'garamond' || which === 'all')
  await suite('LuaLaTeX, fontspec + EB Garamond + unicode-math (Garamond-Math)',
    '\\usepackage{fontspec}\\usepackage{unicode-math}\\setmainfont{EB Garamond}\\setmathfont{Garamond-Math.otf}\n', 20, [[2, 12], [20, 21], [1, 28]]);
