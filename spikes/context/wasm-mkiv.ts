/**
 * ConTeXt MkIV on TeXforge's LuaTeX (tfluatex, engines/dist), through engine-wasm's Engine and
 * DirFs: no native program (mtxrun.lua only for the file database, inside the engine). A feasibility trial (handover/context-trial.md), not product code.
 *
 *   node --no-warnings spikes/context/wasm-mkiv.ts <scratch> generate|make|run|rerun|pass|sliced|error [...]
 *
 * <scratch>/override   a tree with fixed MkIV Lua files (fix-mkiv.sh), mounted at /t/1 (TEXMFHOME)
 * <scratch>/wasm/v     the cache tree, mounted at /v: ConTeXt's file database and Lua caches
 *                      (TEXMFCACHE=/v/cache), the format and its stub (/v/fmt)
 * <scratch>/wasm/job   the job folder, at /p (hello.tex copied in by `run`)
 *
 * What a run writes stays in DirFs's overlay; this script copies it back to disk afterwards, as the
 * session would keep its caches. The tree is TeX Live's texmf-dist, read-only, at /t/0.
 *
 *   generate  ConTeXt's file database: mtxrun.lua --generate, in LuaTeX's --luaonly mode
 *   make      luatex --ini --socket --lua=luat-cod.lua cont-en.mkiv (what `context --luatex --make` runs)
 *   run       the document, passes until the .tuc stops changing (as mtx-context does)
 *   rerun     one word changed, passes again
 *   pass      one more pass (CTX_RUN: its --c:currentrun)
 *   sliced    one pass in TeXforge's own mode (sliced, line input, clock, diagnostics; CTX_PREVIEW=1
 *             adds preview mode, CTX_COUNTDOWN the countdown), to see whether quiescent points,
 *             slicing, line input and the page hook survive ConTeXt
 *   error     an undefined command added: what tf_diag reports and what ConTeXt's log says
 *             (CTX_EXTRA: more arguments, e.g. --c:directives=system.quitonerror=no)
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DirFs, Engine, EngineExitError, TfMode } from '../../packages/engine-wasm/src/index.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TL = process.env.TL ?? '/usr/local/texlive/2025';
const [scratch, ...steps] = process.argv.slice(2);
if (!scratch || steps.length === 0) throw new Error('usage: wasm-mkiv.ts <scratch> generate|make|run|rerun|pass|sliced|error ...');
const V = path.join(scratch, 'wasm/v');
const JOB = path.join(scratch, 'wasm/job');
const OVERRIDE = path.join(scratch, 'override');
for (const d of [V, JOB, path.join(V, 'fmt'), path.join(V, 'cache')]) fs.mkdirSync(d, { recursive: true });

const MKIV = '/t/0/tex/context/base/mkiv';
/** ConTeXt reads the environment before texmfcnf.lua: point every tree at a mount. */
const ENV: Record<string, string> = {
  TEXMFCNF: '/t/0/web2c',
  TEXMFDIST: '/t/0',
  TEXMFLOCAL: '/t/none',
  TEXMFSYSCONFIG: '/t/none',
  TEXMFSYSVAR: '/t/none',
  TEXMFHOME: '/t/1',
  TEXMFCONFIG: '/v/config',
  TEXMFVAR: '/v/var',
  TEXMFCACHE: '/v/cache',
  OSFONTDIR: '/t/none',
  HOME: '/home',
  PATH: '/bin',
  LANG: 'C',
  SOURCE_DATE_EPOCH: '1735689600',
};

/**
 * The job folder goes in as in-memory files, not a mount: DirFs caches a mounted file's bytes for
 * the life of the process (it is meant for read-only trees), so a second pass in the same process
 * would read the first pass's .tuc.
 */
function newFs(): DirFs {
  const files: Record<string, Uint8Array> = {};
  for (const n of fs.readdirSync(JOB)) files[`/p/${n}`] = new Uint8Array(fs.readFileSync(path.join(JOB, n)));
  return new DirFs({
    mounts: { '/t/0': path.join(TL, 'texmf-dist'), '/t/1': OVERRIDE, '/v': V },
    files,
    dirs: ['/p', '/v', '/tmp', '/home', '/t/none'],
  });
}

/** Copy what the run wrote under /p and /v back to disk; returns the number of files and bytes. */
function persist(dfs: DirFs): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  for (const [p, d] of dfs.outputs()) {
    const to = p.startsWith('/v/') ? path.join(V, p.slice(3)) : p.startsWith('/p/') ? path.join(JOB, p.slice(3)) : null;
    if (!to) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, d);
    files++;
    bytes += d.length;
  }
  return { files, bytes };
}

interface RunResult {
  status: number;
  ms: number;
  createMs: number;
  memMiB: number;
  terminal: string[];
  slices?: number;
  pages?: number;
  /** Lines handed out through tf_read_line (TfMode.LINES), by file. */
  lineReads?: Record<string, number>;
  /** What the engine reported through tf_diag (TfMode.DIAG). */
  diagnostics: unknown[];
  /** Pages reported through the page hook (docs/04 §7.3). */
  pageEvents: number[];
}

async function runEngine(args: string[], opts: { cwd?: string; mode?: number; quiet?: boolean } = {}): Promise<RunResult> {
  const dfs = newFs();
  const terminal: string[] = [];
  const diagnostics: unknown[] = [];
  const pageEvents: number[] = [];
  const t0 = performance.now();
  const e = await Engine.create({
    kind: 'luatex',
    fs: dfs,
    env: ENV,
    mode: opts.mode ?? 0,
    cwd: opts.cwd ?? '/p',
    print: (s) => terminal.push(s),
    printErr: (s) => terminal.push(s),
    events: { diagnostic: (d) => diagnostics.push(d), page: (i) => pageEvents.push(i) },
  });
  const t1 = performance.now();
  let status: number;
  let slices: number | undefined;
  if ((opts.mode ?? 0) & TfMode.SLICED) {
    e.boot(args);
    slices = 0;
    try {
      for (;;) {
        slices++;
        const r = e.run(Number(process.env.CTX_COUNTDOWN ?? 1 << 16));
        e.ctl.event = 0;
        if (r === 'end') break;
      }
      status = e.finish();
    } catch (x) {
      if (!(x instanceof EngineExitError)) throw x;
      status = x.status;   // ConTeXt ends the run with os.exit on its first error
    }
  } else {
    status = e.runWhole(args);
  }
  const t2 = performance.now();
  const memMiB = e.memory.buffer.byteLength / 2 ** 20;
  const pages = e.ctl.pages;
  const lineReads: Record<string, number> = {};
  for (const l of dfs.lines) lineReads[l.path] = (lineReads[l.path] ?? 0) + 1;
  e.dispose();
  const w = persist(dfs);
  if (!opts.quiet) console.log(`  wrote ${w.files} files, ${(w.bytes / 1e6).toFixed(1)} MB`);
  return { status, ms: t2 - t1, createMs: t1 - t0, memMiB, terminal, slices, pages, lineReads, diagnostics, pageEvents };
}

function report(what: string, r: RunResult): void {
  console.log(
    `${what}: exit ${r.status}, ${(r.ms / 1000).toFixed(2)} s run + ${(r.createMs / 1000).toFixed(2)} s instantiate, memory ${r.memMiB.toFixed(0)} MiB` +
      (r.slices !== undefined ? `, ${r.slices} slices, ${r.pages} pages` : ''),
  );
}

/** mtx-context's flags for a pass (its `--c:` options are read by cont-run.lua). */
function passArgs(run: number, kind: number): string[] {
  return [
    '--jobname=hello',
    '--socket',   // ConTeXt MkIV requires socket.core at load time (util-soc-imp-socket.lua)
    '--fmt=/v/fmt/cont-en.fmt',
    '--lua=/v/fmt/cont-en.lui',
    'cont-yes.mkiv',
    `--c:currentrun=${run}`,
    '--c:engine=luatex',
    '--c:fulljobname=./hello.tex',
    '--c:input=./hello.tex',
    `--c:kindofrun=${kind}`,
    '--c:luatex',
    '--c:maxnofruns=9',
    '--c:synctex',
  ];
}

/** mtx-context's multipass_hashfiles: the md5 of the whole .tuc. */
const tucHash = () => {
  const p = path.join(JOB, 'hello.tuc');
  return fs.existsSync(p) ? createHash('md5').update(fs.readFileSync(p)).digest('hex') : '';
};

async function passes(label: string): Promise<void> {
  let total = 0;
  for (let run = 1; run <= 9; run++) {
    const before = tucHash();
    const r = await runEngine(passArgs(run, run === 1 ? 1 : 2), { quiet: true });
    total += r.ms + r.createMs;
    report(`  ${label} pass ${run}`, r);
    // mtx-context's multipass_copyluafile: the run writes hello.tua; the driver makes it hello.tuc
    const tua = path.join(JOB, 'hello.tua');
    if (fs.existsSync(tua)) fs.renameSync(tua, path.join(JOB, 'hello.tuc'));
    const syncctx = path.join(JOB, 'hello.syncctx');
    if (fs.existsSync(syncctx)) fs.renameSync(syncctx, path.join(JOB, 'hello.synctex'));
    if (r.status !== 0) {
      console.log(r.terminal.slice(-40).join('\n'));
      break;
    }
    if (process.env.CTX_DEBUG) console.log(`  tuc ${before} -> ${tucHash()}`);
    if (tucHash() === before) break;
  }
  console.log(`${label}: ${(total / 1000).toFixed(2)} s in all`);
}

for (const step of steps) {
  if (step === 'generate') {
    // ConTeXt never scans a `!!` tree (TEXMFDIST) at run time: it needs the file database that
    // `mtxrun --generate` writes into TEXMFCACHE. Run mtxrun.lua itself, in LuaTeX's texlua mode.
    const r = await runEngine(['--luaonly', '/t/0/scripts/context/lua/mtxrun.lua', '--generate']);
    report('generate', r);
    fs.writeFileSync(path.join(scratch, 'wasm/generate.log'), r.terminal.join('\n'));
    if (r.status !== 0) console.log(r.terminal.slice(-30).join('\n'));
  } else if (step === 'make') {
    const r = await runEngine([...(process.env.CTX_TRACK ? [`--c:trackers=${process.env.CTX_TRACK}`] : []), '--ini', '--socket', `--lua=${MKIV}/luat-cod.lua`, `${MKIV}/cont-en.mkiv`]);
    report('make', r);
    fs.writeFileSync(path.join(scratch, 'wasm/make.log'), r.terminal.join('\n'));
    for (const n of ['cont-en.fmt', 'cont-en.lui', 'cont-en.luv', 'cont-en.log']) {
      const from = path.join(JOB, n);
      if (fs.existsSync(from)) fs.renameSync(from, path.join(V, 'fmt', n));
    }
    if (r.status !== 0) console.log(r.terminal.slice(-30).join('\n'));
  } else if (step === 'run') {
    fs.copyFileSync(path.join(HERE, 'hello.tex'), path.join(JOB, 'hello.tex'));
    for (const n of ['hello.tuc', 'hello.pdf', 'hello.log', 'hello.synctex']) fs.rmSync(path.join(JOB, n), { force: true });
    await passes('run');
  } else if (step === 'rerun') {
    const p = path.join(JOB, 'hello.tex');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('This paragraph', 'This one paragraph'));
    await passes('rerun');
  } else if (step === 'pass') {
    const r = await runEngine(passArgs(Number(process.env.CTX_RUN ?? 2), 2), { quiet: true });
    report('pass', r);
    const tua = path.join(JOB, 'hello.tua');
    if (fs.existsSync(tua)) fs.renameSync(tua, path.join(JOB, 'hello.tuc'));
  } else if (step === 'error') {
    // An undefined command in the document: what tf_diag reports and what ConTeXt's log says.
    const p = path.join(JOB, 'hello.tex');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('\\stopsection\n\n\\startsection[title={A table}', '\\undefinedcommand\n\\stopsection\n\n\\startsection[title={A table}'));
    const r = await runEngine([...passArgs(1, 2), ...(process.env.CTX_EXTRA ? process.env.CTX_EXTRA.split(" ") : [])], { mode: TfMode.SLICED | TfMode.LINES | TfMode.CLOCK | TfMode.DIAG, quiet: true });
    report('error', r);
    for (const d of r.diagnostics) console.log('  diagnostic:', JSON.stringify(d).slice(0, 400));
    const log = fs.readFileSync(path.join(JOB, 'hello.log'), 'utf8').split('\n');
    const i = log.findIndex((l) => /error/i.test(l));
    console.log(log.slice(Math.max(0, i - 1), i + 12).join('\n'));
    fs.copyFileSync(path.join(HERE, 'hello.tex'), p);
  } else if (step === 'sliced') {
    const preview = process.env.CTX_PREVIEW ? TfMode.PREVIEW : 0;
    const r = await runEngine(passArgs(1, 2), { mode: TfMode.SLICED | TfMode.LINES | TfMode.CLOCK | TfMode.DIAG | preview, quiet: true });
    report(preview ? 'sliced, preview mode' : 'sliced', r);
    console.log('  page events:', JSON.stringify(r.pageEvents));
    console.log('  lines read through tf_read_line:', JSON.stringify(r.lineReads));
    for (const d of r.diagnostics) console.log('  diagnostic:', JSON.stringify(d).slice(0, 300));
    if (r.status !== 0) console.log(r.terminal.slice(-30).join('\n'));
  } else {
    throw new Error(`unknown step ${step}`);
  }
}
