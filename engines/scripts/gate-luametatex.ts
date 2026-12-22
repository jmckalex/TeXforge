/**
 * gate-luametatex.ts <dir> <scratch> -- the runs of gate-luametatex.sh: each made-up document of
 * engines/test/context typeset by the tfluametatex in <dir> through core's ContextJob (the
 * session's passes, the clock fixed), twice, and by TeX Live's own `context` with the same dates.
 *
 *   - the two WebAssembly runs: byte-identical PDFs, `.tuc` and SyncTeX;
 *   - WebAssembly against native: the same pages and passes, and the same PDF once both are made
 *     comparable: qpdf's QDF form (objects uncompressed, in order), and what native ConTeXt makes
 *     at random in every run masked (the font subsets' six-letter tags, in names and CMaps, the XMP document and
 *     instance uuids, the trailer /ID). Two native runs differ by exactly these. One more is masked:
 *     the platform the engine names in the XMP metadata (`linux-64` here, Emscripten's, against the
 *     native binary's), with the length of its stream and the cross-reference offsets it moves.
 *
 * With a build that has the live mode (the patch series and tf-lmtx.lua: core's
 * `contextLiveEngine`), each document is typeset live as well, through core's EngineHost with the
 * options of a live session (context-live.ts `contextHostOptions`), sliced small, passes until the
 * rerun loop settles, each taken from the last checkpoint before what changed:
 *
 *   - live, preview off: the PDF and the `.tuc` byte-identical to the whole runs';
 *   - an edit (a word put into a line half-way through the document): typeset again from the last
 *     checkpoint before the line, not from the start, the PDF byte-identical to a live run of the
 *     edited document from the start;
 *   - preview: every page handed over, as many as the whole run's, each page's objects in the
 *     object store, the SyncTeX of each, and qpdf finds the PDF sound.
 *
 * Writes <scratch>/<doc>/{wasm-1,wasm-2,native,live}/ and a line per document; exits 1 on a
 * difference.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { developmentResources } from '../../packages/core/src/host/resources.ts';
import { openDistribution } from '../../packages/core/src/host/distribution.ts';
import { CONTEXT_TREES, contextBuildId, contextLayout, contextVarDir, contextVarDisk, prepareContextVar } from '../../packages/core/src/host/context-var.ts';
import { ContextJob } from '../../packages/core/src/session/context-run.ts';
import { pdfPages } from '../../packages/core/src/session/pdf-pages.ts';
import { contextHostOptions, contextLiveEngine } from '../../packages/core/src/session/context-live.ts';
import { EngineHost } from '../../packages/core/src/host/engine-host.ts';
import type { HostCheckpoint } from '../../packages/core/src/host/engine-host.ts';
import { createHost } from '../../packages/core/src/vfs/host.ts';
import { NodeDisk, MemoryDisk } from '../../packages/core/src/vfs/disk.ts';

const [dir, scratch] = process.argv.slice(2).map((p) => path.resolve(p!));
if (!dir || !scratch) throw new Error('usage: gate-luametatex.ts <dir> <scratch>');
const DOCS = path.resolve(import.meta.dirname, '..', 'test', 'context');
const DATE = '2025-01-01T12:00:00';
const NOW = Date.parse(`${DATE}Z`) / 1000;
const EXTRA = [`--c:directives=backend.date=${DATE},backend.trailerid=fixed`, `--c:nodates=${DATE}`, '--c:trailerid=fixed'];

const resources = { ...developmentResources(), engineDir: dir, dataDir: path.join(scratch, 'data') };
const dist = await openDistribution({ resources, engine: CONTEXT_TREES });
const tree = dist.tree;
const layout = contextLayout(tree);
if (!layout.ok) throw new Error(`${layout.message} ${layout.help}`);
const buildId = contextBuildId(dir);
const varDir = contextVarDir(resources, tree, buildId);
const prep = await prepareContextVar({ tree, dir: varDir, buildId, engineDir: dir });
if (!prep.ok) throw new Error(prep.error);
console.log(`cache tree ${varDir}: ${prep.ready ? 'ready' : `file database ${prep.generateMs} ms, format ${prep.formatMs} ms`}`);

async function wasm(doc: string, out: string): Promise<{ passes: number; ms: number }> {
  fs.mkdirSync(out, { recursive: true });
  const jobname = doc.replace(/\.tex$/, '');
  const host = createHost({ project: new NodeDisk(DOCS), trees: tree.disks, treeFingerprints: tree.fingerprints, jobname, clock: NOW, cache: contextVarDisk(varDir), generatedExtensions: ['tuc', 'tua', 'pdf', 'synctex'] });
  const job = new ContextJob({ host, main: doc, jobname, now: NOW, env: layout.ok ? layout.env : {}, fmt: '/v/formats/cont-en.fmt', lua: '/v/formats/cont-en.lui', engineDir: dir, layout: null, tuc: null, extra: EXTRA });
  const o = await job.runToEnd();
  if (o.end === 'failed') throw new Error(`${doc}: the run failed\n${o.terminal.slice(-20).join('\n')}`);
  for (const [ext, b] of [['pdf', o.pdf], ['tuc', o.tuc], ['synctex', o.synctex], ['log', o.log]] as const) if (b) fs.writeFileSync(path.join(out, `${jobname}.${ext}`), b);
  return { passes: o.passes.length, ms: Math.round(o.ms) };
}

const LIVE = contextLiveEngine(dir, {});
/** Engine clock between checkpoints, and a slice: small, so that a document has many. */
const SLICE = 997;

/**
 * A live run to the end: passes until the rerun loop settles, each from the last checkpoint at or
 * before the journal entry the decision names (the boot if none). `edit`: once the first run has
 * settled, the document with a word put into a line is typeset again the same way, from the last
 * checkpoint before the line; `from` says where that was (engine clock; 0 is the boot).
 */
async function live(doc: string, text: string, o: { preview: boolean; edit?: (text: string) => string }): Promise<{ host: EngineHost; passes: number; from: number | null; ms: number }> {
  const t0 = performance.now();
  const project = new MemoryDisk({ [doc]: text });
  const jobname = doc.replace(/\.tex$/, '');
  const host = new EngineHost(contextHostOptions({ project, outside: null, main: doc, jobname, now: NOW, tree, env: layout.ok ? layout.env : {}, varDir, engineDir: dir, preview: o.preview, extra: EXTRA }));
  let cps: HostCheckpoint[] = [];
  let passes = 0;
  const run = async (): Promise<void> => {
    for (;;) {
      passes++;
      while (host.status === 'ready') {
        host.slice(SLICE);
        if (host.status === 'ready') cps.push(host.take('page'));
      }
      if (host.status !== 'finished') throw new Error(`${doc}: the live run stopped (${host.status}, ${host.stopReason ?? ''})\n${host.terminal.last(20, host.engine).join('\n')}`);
      const d = await host.finishRun();
      if (d.kind === 'settled') return;
      if (passes > 9) throw new Error(`${doc}: the live run did not settle`);
      cps = cps.filter((c) => c.journalIndex <= d.journalIndex);
      const cp = cps.at(-1);
      if (cp) host.restore(cp);
      else {
        cps = [];
        await host.boot();
      }
    }
  };
  await host.boot();
  await run();
  let from: number | null = null;
  if (o.edit) {
    const inv = host.apply([{ file: doc, version: 1, text: new TextEncoder().encode(o.edit(text)) }]);
    if (!inv) throw new Error(`${doc}: the edit invalidated nothing`);
    cps = cps.filter((c) => c.journalIndex <= inv.journalIndex);
    const cp = cps.at(-1);
    from = cp ? cp.clock : 0;
    if (cp) host.restore(cp);
    else await host.boot();
    passes = 0;
    await run();
  }
  return { host, passes, from, ms: Math.round(performance.now() - t0) };
}

/** A word put into the text line half-way through the document. */
function editOf(text: string): (t: string) => string {
  const lines = text.split('\n');
  const words = lines.map((l, i) => [l, i] as const).filter(([l]) => /^[A-Z][a-z]/.test(l));
  const [, at] = words[Math.floor(words.length / 2)]!;
  return (t) => t.split('\n').map((l, i) => (i === at ? l.replace(' ', ' gated ') : l)).join('\n');
}

function qpdfSound(file: string): boolean {
  try {
    execFileSync('qpdf', ['--check', file], { stdio: 'ignore' });
    return true;
  } catch (e) {
    return (e as { status?: number }).status === 3;
  }
}

/** TeX Live's own ConTeXt, with caches of its own in the scratch folder (its file database and format made first). */
const nativeEnv = { ...process.env, TEXMFCACHE: path.join(scratch, 'native-cache') };
const sh = (cmd: string, args: string[], cwd: string): string => execFileSync(cmd, args, { cwd, env: nativeEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
fs.mkdirSync(nativeEnv.TEXMFCACHE, { recursive: true });
sh('mtxrun', ['--generate'], scratch);
sh('context', ['--make', 'en'], scratch);

function native(doc: string, out: string): number {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  fs.copyFileSync(path.join(DOCS, doc), path.join(out, doc));
  const log = sh('context', ['--synctex', `--nodates=${DATE}`, '--trailerid=fixed', doc], out);
  fs.writeFileSync(path.join(out, 'run.out'), log);
  if (!fs.existsSync(path.join(out, doc.replace(/\.tex$/, '.pdf')))) throw new Error(`${doc}: native context wrote no PDF (${out}/run.out)`);
  return (log.match(/executing runner 'run luametatex format'/g) ?? []).length;
}

/** The PDF in QDF form with the randomness of a native run masked. */
function comparable(pdf: string): string {
  const qdf = `${pdf}.qdf`;
  try {
    execFileSync('qpdf', ['--qdf', '--object-streams=disable', '--decode-level=all', '--deterministic-id', pdf, qdf], { stdio: 'ignore' });
  } catch (e) {
    // qpdf exits 3 for warnings, having written the file
    if ((e as { status?: number }).status !== 3) throw e;
  }
  return fs.readFileSync(qdf, 'latin1')
    .replace(/[A-Z]{6}([+-])(?=TeX|[A-Z][a-z])/g, 'SUBSET$1')
    .replace(/uuid:[0-9a-f-]{36}/g, 'uuid:X')
    .replace(/\/ID \[<[0-9a-fA-F]*><[0-9a-fA-F]*>\]/g, '/ID [<X><X>]')
    // the platform the engine reports in the XMP metadata: `linux-64` (Emscripten's) against the native binary's
    // the cross-reference table's offsets, which the platform's name moves
    .replace(/\nxref\n[\s\S]*?\ntrailer/, '\nxref\nOFFSETS\ntrailer')
    .replace(/\nstartxref\n\d+\n/, '\nstartxref\nOFFSET\n')
    // and the length of the metadata stream that holds it, QDF's object after the stream
    .replace(/<pdfx:LuaTeX\.Platform>[^<]*<\/pdfx:LuaTeX\.Platform>([\s\S]*?\nendstream\nendobj\n\n(?:%QDF:[^\n]*\n)?\d+ 0 obj\n)\d+\n/, '<pdfx:LuaTeX.Platform>X</pdfx:LuaTeX.Platform>$1LENGTH\n');
}

let failed = false;
for (const doc of fs.readdirSync(DOCS).filter((f) => f.endsWith('.tex')).sort()) {
  const job = doc.replace(/\.tex$/, '');
  const base = path.join(scratch, job);
  const a = await wasm(doc, path.join(base, 'wasm-1'));
  const b = await wasm(doc, path.join(base, 'wasm-2'));
  const runs = native(doc, path.join(base, 'native'));
  const same = (x: string, y: string) => fs.existsSync(x) && fs.existsSync(y) && Buffer.compare(fs.readFileSync(x), fs.readFileSync(y)) === 0;
  const twice = ['pdf', 'tuc', 'synctex'].every((ext) => same(path.join(base, 'wasm-1', `${job}.${ext}`), path.join(base, 'wasm-2', `${job}.${ext}`)));
  const w = comparable(path.join(base, 'wasm-1', `${job}.pdf`));
  const n = comparable(path.join(base, 'native', `${job}.pdf`));
  fs.writeFileSync(path.join(base, 'wasm.qdf.txt'), w, 'latin1');
  fs.writeFileSync(path.join(base, 'native.qdf.txt'), n, 'latin1');
  const vsNative = w === n;
  const size = fs.statSync(path.join(base, 'wasm-1', `${job}.pdf`)).size;
  console.log(`${doc}: wasm ${a.passes} passes ${a.ms} ms; twice ${twice ? 'byte-identical' : 'DIFFERENT'}; native (${runs} runs) ${vsNative ? 'identical after normalisation' : 'DIFFERENT'}; ${size} bytes`);
  if (!twice || !vsNative) failed = true;
  void b;
  if (!LIVE) continue;

  const text = fs.readFileSync(path.join(DOCS, doc), 'utf8');
  const out = path.join(base, 'live');
  fs.mkdirSync(out, { recursive: true });
  const pdfOf = (h: EngineHost) => h.vfs.overlayFile(`/p/${job}.pdf`);
  const tucOf = (h: EngineHost) => h.vfs.generation.get(`/p/${job}.tuc`)?.bytes ?? null;
  const eq = (x: Uint8Array | null, y: Uint8Array | null) => !!x && !!y && Buffer.compare(x, y) === 0;
  // live, preview off: as the whole runs
  const l = await live(doc, text, { preview: false });
  const whole = fs.readFileSync(path.join(base, 'wasm-1', `${job}.pdf`));
  const lp = pdfOf(l.host);
  if (lp) fs.writeFileSync(path.join(out, `${job}.pdf`), lp);
  const asWhole = eq(lp, whole) && eq(tucOf(l.host), fs.readFileSync(path.join(base, 'wasm-1', `${job}.tuc`)));
  l.host.dispose();
  // an edit, from its checkpoint, against the edited document typeset live from the start
  const edit = editOf(text);
  const e = await live(doc, text, { preview: false, edit });
  const f = await live(doc, edit(text), { preview: false });
  const ep = pdfOf(e.host);
  if (ep) fs.writeFileSync(path.join(out, `${job}-edited.pdf`), ep);
  const editSame = eq(ep, pdfOf(f.host));
  const fromCheckpoint = e.from !== null && e.from > 0;
  e.host.dispose();
  f.host.dispose();
  // preview: every page handed over with its objects and its SyncTeX
  const p = await live(doc, text, { preview: true });
  const pages = p.host.pages.length;
  const wholePages = pdfPages(new Uint8Array(whole))?.length ?? -1;
  let missing = 0;
  for (let i = 0; i < pages; i++) {
    const m = p.host.objects.pageMessage(i);
    if (m.output.kind !== 'pdf-objects') {
      missing++;
      continue;
    }
    const own = new Set(m.output.own.map((x) => x.num));
    for (const n of [m.output.page, ...m.output.needs]) if (!own.has(n) && !p.host.objects.object(n)) missing++;
  }
  const synced = p.host.sync.pageCount === pages;
  const pp = pdfOf(p.host);
  if (pp) fs.writeFileSync(path.join(out, `${job}-preview.pdf`), pp);
  const sound = !!pp && qpdfSound(path.join(out, `${job}-preview.pdf`));
  p.host.dispose();
  const previewOk = pages > 0 && pages === wholePages && missing === 0 && synced && sound;
  console.log(`${doc}: live ${l.passes} passes ${l.ms} ms ${asWhole ? 'byte-identical to the whole run' : 'DIFFERENT from the whole run'}; edit from ${fromCheckpoint ? `the checkpoint at clock ${e.from}` : 'THE START'} ${e.ms} ms ${editSame ? 'byte-identical to the edited document typeset from the start' : 'DIFFERENT from the edited document'}; preview ${pages} pages (whole ${wholePages}), ${missing} objects missing, SyncTeX ${synced ? 'for each' : 'MISSING'}, qpdf ${sound ? 'sound' : 'FAILS'}`);
  if (!asWhole || !editSame || !fromCheckpoint || !previewOk) failed = true;
}
process.exit(failed ? 1 : 0);
