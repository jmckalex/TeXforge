/**
 * Shared by the LuaTeX engine tests (luatex-*.test.ts): the reference engine (mp-tikz-wasm's stock
 * luatex.wasm), the seeded cache tree /v with lualatex.fmt and luaotfload's cache, runs of
 * tfluatex through Engine and DirFs, and the test documents.
 *
 * LuaTeX instances are large (128-650 MiB): a test keeps at most three alive, and the LuaTeX test
 * files run one at a time whatever the runner's parallelism: each takes LUA_TEST_LOCK for its
 * whole duration (lockLuaTests), so `npx vitest run packages/engine-wasm` stays safe.
 *
 * The cache tree. LuaLaTeX needs two things from a writable tree that the TeX tree does not have:
 * the format (built by the wasm engine itself: it holds Lua bytecode), and luaotfload's cache (the
 * names database and one file per font loaded). `ensureLuaVar()` makes both, with tfluatex in
 * TfMode.CLOCK (so luaotfload's timestamps are tf.now's), into engines/dist/luatex-var/:
 *
 *   web2c/lualatex.fmt                         -ini lualatex.ini, PDF mode (docs/04 §10)
 *   tex/luatex/luaotfload/luaotfload.conf      scan-local = false (see LUAOTFLOAD_CONF)
 *   luatex-cache/generic/names/...             luaotfload's names database
 *   luatex-cache/generic/fonts/otl/...         one cache file per font the seeding documents load
 *   texforge-luatex-var.json                   what made it: engine build id, inputs, file hashes
 *
 * Seeding runs the test documents until no run changes /v: from then on a run of one of them reads
 * the cache and leaves it as it is (luaotfload rewrites its lookup cache at the end of every run,
 * with the same bytes). Tests mount the tree read-only at /v; what a run writes there goes to
 * DirFs's overlay, where a test can see it.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { EngineEvents } from '@texforge/protocol';
import { DirFs, Engine, TF_MODE_DEFAULT, TfEvent, TfMode, defaultEngineDir } from '../src/index.ts';
import { wrapLuatexImports } from '../src/luatex-imports.ts';
import type { EngineOptions } from '../src/index.ts';
import { CNF, ENV, MPTIKZ, ROOT, SDE, TEXMF, sha } from './helpers.ts';
import type { Files, Outputs } from './helpers.ts';

/**
 * The build these tests run: tfluatex, or with TEXFORGE_LUATEX_BUILD=luahbtex tfluahbtex (LuaHBTeX,
 * the same patches), against mp-tikz-wasm's stock luahbtex.wasm (MPTIKZ_DIR: a built checkout of
 * its branch luahbtex-2) and with its own cache tree, engines/dist/luahbtex-var.
 */
export const LUA_BUILD: 'luatex' | 'luahbtex' = process.env.TEXFORGE_LUATEX_BUILD === 'luahbtex' ? 'luahbtex' : 'luatex';
export const STOCK_LUATEX = path.join(MPTIKZ, `dist/${LUA_BUILD}.mjs`);
let stockModule: Promise<WebAssembly.Module> | undefined;
export const LUAVAR = process.env.TEXFORGE_LUATEX_VAR ?? path.join(ROOT, `engines/dist/${LUA_BUILD}-var`);
export const haveLuaEngine = fs.existsSync(path.join(defaultEngineDir(), `tf${LUA_BUILD}.wasm`));
export const haveLuaReference = fs.existsSync(STOCK_LUATEX) && fs.existsSync(path.join(TEXMF, 'tex/latex/tex-ini-files/lualatex.ini'));

/** LuaLaTeX on `job`.tex. --utc: local time is UTC, as with TfMode.CLOCK; the stock run needs it to match. */
export function luaArgs(job = 'doc'): string[] {
  return ['-fmt=lualatex', '-progname=lualatex', '-interaction=nonstopmode', '--utc', '-output-format=pdf', `-jobname=${job}`, `${job}.tex`];
}

/** The format build: TeX Live's fmtutil line for lualatex, run in /p with US English hyphenation only. */
export const FMT_ARGS = ['-ini', '-jobname=lualatex', '-progname=lualatex', '-interaction=nonstopmode', '--utc', 'lualatex.ini'];
export const LANGUAGE_DAT = path.join(TEXMF, 'web2c/format-config/language.dat');

/** The environment both engines get: helpers' ENV, PATH (Engine's default for LuaTeX), TEXMFCNF as each mounts it, nothing else. */
export const LUA_ENV = { ...ENV, PATH: '/bin', TEXMFCNF: '/t/0/web2c' };

// ---------------------------------------------------------------- test documents

// ---------------------------------------------------------------- one LuaTeX test file at a time

/** A directory made atomically by the file that holds the lock; `pid` in it names the holder. */
export const LUA_TEST_LOCK = path.join(os.tmpdir(), 'texforge-luatex-tests.lock');
let lockHeld = false;

function holderAlive(): boolean {
  let pid: number;
  try {
    pid = Number(fs.readFileSync(path.join(LUA_TEST_LOCK, 'pid'), 'utf8'));
  } catch {
    return true;   // being made right now, or unreadable: assume held
  }
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Wait until no other process runs a LuaTeX test file, then hold the lock until unlockLuaTests (or
 * the process ends: a holder that died leaves a lock the next one takes over). For beforeAll, with
 * a timeout long enough to wait for another file (LUA_LOCK_WAIT_MS).
 */
export async function lockLuaTests(): Promise<void> {
  if (lockHeld) return;
  for (;;) {
    try {
      fs.mkdirSync(LUA_TEST_LOCK);
      fs.writeFileSync(path.join(LUA_TEST_LOCK, 'pid'), String(process.pid));
      lockHeld = true;
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    if (!holderAlive()) {
      fs.rmSync(LUA_TEST_LOCK, { recursive: true, force: true });
      continue;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

export function unlockLuaTests(): void {
  if (!lockHeld) return;
  lockHeld = false;
  fs.rmSync(LUA_TEST_LOCK, { recursive: true, force: true });
}

export const LUA_LOCK_WAIT_MS = 1_800_000;

// ---------------------------------------------------------------- the test documents

/** Plain LuaLaTeX with Latin Modern (the default fonts: luaotfload loads lmroman10-regular etc.). */
export function lmDoc(nsec: number): string {
  const para =
    'The quick brown fox jumps over the lazy dog, while the philosopher considers whether a paragraph, once broken into lines, can ever truly be said to be the same paragraph again. Efficient typesetting is a matter of difficult office affairs and fjords; see Section~\\ref{s:NN} on page~\\pageref{s:NN}. ';
  let s = '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n\\tableofcontents\n';
  for (let i = 0; i < nsec; i++) {
    s += `\\section{Section number ${i}}\\label{s:${i}}\n`;
    for (let p = 0; p < 5; p++) s += para.replaceAll('NN', String((i * 7 + p) % nsec)).repeat(2) + '\n\n';
    s += `\\begin{equation} e^{i\\pi} + ${i} = \\int_0^1 x^{${i}}\\,dx \\end{equation}\n\n`;
    if (i % 5 === 2) s += `Text\\footnote{A footnote in section ${i}.} and a list:\\begin{itemize}\\item one \\item two $x^2$\\end{itemize}\n\n`;
  }
  return s + '\\end{document}\n';
}

/** fontspec with EB Garamond (OpenType, from the TeX tree) and unicode-math with Garamond-Math. */
export function garamondDoc(nsec: number): string {
  const para =
    'Some text in EB Garamond, with ligatures (ff, fi, fl, ffi) and old-style figures 1234567890, “quotes” — and dashes. Efficient typesetting is a matter of difficult office affairs; see Section~\\ref{s:NN} on page~\\pageref{s:NN}. ';
  let s =
    '\\documentclass{article}\n\\usepackage{fontspec}\n\\usepackage{unicode-math}\n\\setmainfont{EB Garamond}\n\\setmathfont{Garamond-Math.otf}\n\\begin{document}\n\\tableofcontents\n';
  for (let i = 0; i < nsec; i++) {
    s += `\\section{Section ${i}}\\label{s:${i}}\n`;
    for (let p = 0; p < 4; p++) s += para.replaceAll('NN', String((i * 5 + p) % nsec)).repeat(2) + '\n\n';
    s += `\\[ \\sum_{k=0}^{${i + 1}} \\binom{n}{k} x^k = \\int_0^1 \\symbf{v}\\cdot\\nabla f\\,\\mathrm{d}x + α + ${i} \\]\n\n`;
  }
  return s + '\\end{document}\n';
}

/** \directlua that writes a file and reads it back (through io.open, the host's file system). */
export function directluaDoc(): string {
  return [
    '\\documentclass{article}',
    '\\begin{document}',
    '\\directlua{',
    '  local f = assert(io.open("written-by-lua.txt", "w"))',
    '  f:write("first line\\string\\n", "second line\\string\\n")',
    '  f:close()',
    '}',
    'Read back: \\directlua{',
    '  local f = assert(io.open("written-by-lua.txt", "r"))',
    '  local n = 0',
    '  for line in f:lines() do n = n + 1; tex.sprint(line .. ". ") end',
    '  f:close()',
    '  tex.sprint("(" .. n .. " lines)")',
    '}',
    '\\end{document}',
    '',
  ].join('\n');
}

/**
 * The document of the LuaTeX checkpoint-resume spike (spikes/checkpoint-resume/luatex/spike-lua.mjs),
 * unchanged: article, amsmath, hyperref, a table of contents, sections of six paragraphs with \ref
 * and \pageref, an equation each, and in every section a nested main loop run from Lua
 * (tex.runtoks, LuaTeX's local_control) with Lua printing back into TeX.
 */
export function spikeLuaDoc(nsec: number, preamble = ''): string {
  const para =
    'The quick brown fox jumps over the lazy dog, while the philosopher considers whether a paragraph, once broken into lines, can ever truly be said to be the same paragraph again. Efficient typesetting, it turns out, is a matter of difficult office affairs and fjords; see Section~\\ref{s:NN} on page~\\pageref{s:NN}. ';
  let s =
    '\\documentclass{article}\n' +
    preamble +
    '\\usepackage{amsmath}\\usepackage{hyperref}\n' +
    '\\newtoks\\mytoks \\newcount\\nest \\mytoks={\\setbox0\\hbox{nested \\the\\nest}\\global\\advance\\nest by 1 }\n' +
    '\\begin{document}\n\\tableofcontents\n';
  for (let i = 0; i < nsec; i++) {
    s += `\\section{Section number ${i}}\\label{s:${i}}\n`;
    for (let p = 0; p < 6; p++) s += para.replaceAll('NN', String((i * 7 + p) % nsec)).repeat(3) + '\n\n';
    s += `\\begin{equation} e^{i\\pi} + ${i} = \\int_0^1 x^{${i}}\\,dx \\end{equation}\n\n`;
    s += `Nested: \\directlua{tex.runtoks("mytoks") tex.sprint("lua says " .. tostring(tex.count.nest))}, width \\the\\wd0.\n\n`;
    if (i % 5 === 2) s += `Some text\\footnote{A footnote in section ${i}, to keep the insert machinery honest.} and a list:\\begin{itemize}\\item one \\item two $x^2$\\end{itemize}\n\n`;
  }
  return s + '\\typeout{NESTED-RUNS=\\the\\nest}\\end{document}\n';
}

export const GARAMOND_PREAMBLE = '\\usepackage{fontspec}\\usepackage{unicode-math}\\setmainfont{EB Garamond}\\setmathfont{Garamond-Math.otf}\n';

// ---------------------------------------------------------------- comparisons

const dec = new TextDecoder();
const logLines = (o: Outputs) => dec.decode(o.get('doc.log') ?? new Uint8Array()).split('\n');

/** Lines of a log that differ between two runs (of the stock program, with different memory layouts). */
export function layoutLines(a: Outputs, b: Outputs): Set<number> {
  const x = logLines(a);
  const y = logLines(b);
  const s = new Set<number>();
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) s.add(i);
  return s;
}

/**
 * Every file of `a` and `b` equal, the logs line by line except the lines in `allowed` (see
 * luatex-parity.test.ts for why there may be such lines). Returns a description of every
 * difference that is not allowed (empty: equal), and the allowed lines that did differ.
 */
export function compareRuns(a: Outputs, b: Outputs, allowed = new Set<number>()): { bad: string[]; moved: number[] } {
  const bad: string[] = [];
  const moved: number[] = [];
  const da = digestMap(new Map([...a].filter(([n]) => n !== 'doc.log')));
  const db = digestMap(new Map([...b].filter(([n]) => n !== 'doc.log')));
  for (const n of new Set([...Object.keys(da), ...Object.keys(db)])) if (da[n] !== db[n]) bad.push(`${n}: ${da[n]} vs ${db[n]}`);
  const la = logLines(a);
  const lb = logLines(b);
  if (la.length !== lb.length) bad.push(`doc.log: ${la.length} vs ${lb.length} lines`);
  for (let i = 0; i < Math.min(la.length, lb.length); i++) {
    if (la[i] === lb[i]) continue;
    if (allowed.has(i)) moved.push(i);
    else bad.push(`doc.log line ${i + 1}: ${JSON.stringify(la[i])} vs ${JSON.stringify(lb[i])}`);
  }
  return { bad, moved };
}

// ---------------------------------------------------------------- the reference: stock luatex.wasm

type StockModule = {
  FS: {
    mkdir(p: string): void;
    mkdirTree(p: string): void;
    mount(t: unknown, o: object, p: string): void;
    writeFile(p: string, d: string | Uint8Array): void;
    readFile(p: string): Uint8Array;
    readdir(p: string): string[];
    stat(p: string): { mode: number };
    isDir(mode: number): boolean;
    chdir(p: string): void;
  };
  NODEFS: unknown;
  ENV: Record<string, string | undefined>;
  callMain(args: string[]): number;
};

/** Every file under `dir` of an Emscripten FS, by path relative to it. */
function walkEm(M: StockModule, dir: string, into = new Map<string, Uint8Array>(), rel = ''): Map<string, Uint8Array> {
  for (const n of M.FS.readdir(dir)) {
    if (n === '.' || n === '..') continue;
    const p = `${dir}/${n}`;
    if (M.FS.isDir(M.FS.stat(p).mode)) walkEm(M, p, into, rel + n + '/');
    else into.set(rel + n, M.FS.readFile(p));
  }
  return into;
}

/** Every file under `dir` on disk, by path relative to it. */
export function walkDisk(dir: string, into = new Map<string, Uint8Array>(), rel = ''): Map<string, Uint8Array> {
  if (!fs.existsSync(dir)) return into;
  for (const n of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, n);
    if (fs.statSync(p).isDirectory()) walkDisk(p, into, rel + n + '/');
    else into.set(rel + n, new Uint8Array(fs.readFileSync(p)));
  }
  return into;
}

export interface StockLuaRun {
  status: number;
  /** Everything in /p afterwards, inputs included. */
  outputs: Outputs;
  /** Everything in /v afterwards, by path relative to /v. */
  v: Map<string, Uint8Array>;
  terminal: string[];
}

/**
 * One run of mp-tikz-wasm's luatex.wasm: the tree on NODEFS at /t/0 (texmf.cnf from helpers' CNF
 * at /cnf), a copy of `vfiles` in MEMFS at /v, the job in MEMFS at /p. The environment is LUA_ENV
 * and nothing else (Emscripten's defaults removed, as Engine does for LuaTeX).
 */
export async function runStockLua(
  files: Files,
  args: string[] = luaArgs(),
  vfiles = new Map<string, Uint8Array>(),
  opts: { clock?: number | null; env?: Record<string, string> } = {},
): Promise<StockLuaRun> {
  const create = (await import(pathToFileURL(STOCK_LUATEX).href)).default as (o: object) => Promise<StockModule>;
  const terminal: string[] = [];
  const fixed = opts.clock === undefined ? BigInt(SDE) : opts.clock === null ? undefined : BigInt(opts.clock);
  let memory: WebAssembly.Memory | undefined;
  const M = await create({
    // The clock fixed at SDE (UTC) through the same import replacements Engine uses: the stock
    // program reads the host's clock for Lua's hash seed and luaotfload's timestamps, so without
    // this two stock runs of the same job differ. clock: null leaves the host's clock.
    instantiateWasm(imports: WebAssembly.Imports, receive: (i: WebAssembly.Instance, m: WebAssembly.Module) => void) {
      const wrapped =
        fixed === undefined
          ? imports
          : wrapLuatexImports(imports, { ctl: () => ({ mode: TfMode.CLOCK, now: fixed, clock: 0n }), memory: () => memory!.buffer });
      stockModule ??= WebAssembly.compile(fs.readFileSync(STOCK_LUATEX.replace(/\.mjs$/, '.wasm')));
      void stockModule.then((m) =>
        WebAssembly.instantiate(m, wrapped).then((inst) => {
          memory = Object.values(inst.exports).find((v) => v instanceof WebAssembly.Memory) as WebAssembly.Memory;
          receive(inst, m);
        }),
      );
      return {};
    },
    noInitialRun: true,
    thisProgram: '/bin/luatex',
    print: (s: string) => terminal.push(s),
    printErr: (s: string) => terminal.push(s),
    preRun: [
      (m: StockModule) => {
        for (const k of ['USER', 'LOGNAME', 'PATH', 'PWD', 'HOME', 'LANG', '_']) m.ENV[k] = undefined;
        Object.assign(m.ENV, LUA_ENV, { TEXMFCNF: '/cnf' }, opts.env);
      },
    ],
  });
  M.FS.mkdirTree('/bin');
  M.FS.writeFile('/bin/luatex', '');
  M.FS.mkdirTree('/t/0');
  M.FS.mount(M.NODEFS, { root: TEXMF }, '/t/0');
  M.FS.mkdirTree('/cnf');
  M.FS.writeFile('/cnf/texmf.cnf', CNF);
  for (const d of ['/p', '/v', '/tmp', '/home']) M.FS.mkdirTree(d);
  for (const [rel, d] of vfiles) {
    M.FS.mkdirTree(path.posix.dirname('/v/' + rel));
    M.FS.writeFile('/v/' + rel, d);
  }
  for (const [n, d] of Object.entries(files)) M.FS.writeFile('/p/' + n, d);
  M.FS.chdir('/p');
  const saved = process.exitCode;
  let status: number;
  try {
    status = M.callMain([...args]);
  } catch (e) {
    if ((e as { name?: string }).name === 'ExitStatus') status = (e as { status: number }).status;
    else throw e;
  } finally {
    process.exitCode = saved;
  }
  // Every file under /p, by path relative to it (as DirFs.contents('/p') gives them).
  return { status, outputs: walkEm(M, '/p'), v: walkEm(M, '/v'), terminal };
}

// ---------------------------------------------------------------- our engine

export interface LuaFsOptions {
  /** The directory mounted read-only at /v. Default LUAVAR; null for none. */
  luavar?: string | null;
  /** Files in /v (by path relative to it), shadowing the mount: a cold cache tree, say. */
  vfiles?: Map<string, Uint8Array>;
}

/** A DirFs with the tree at /t/0 (our texmf.cnf in it), the cache tree at /v (read-only, writes to the overlay), the job in /p. */
export function newLuaFs(files: Files, opts: LuaFsOptions = {}): DirFs {
  const all: Files = { '/t/0/web2c/texmf.cnf': CNF };
  for (const [n, d] of Object.entries(files)) all['/p/' + n] = d;
  for (const [rel, d] of opts.vfiles ?? []) all['/v/' + rel] = d;
  const mounts: Record<string, string> = { '/t/0': TEXMF };
  const luavar = opts.luavar === undefined ? LUAVAR : opts.luavar;
  if (luavar) mounts['/v'] = luavar;
  return new DirFs({ mounts, files: all, dirs: ['/p', '/v', '/tmp', '/home'] });
}

export async function newLuaEngine(dfs: DirFs, opts: Partial<EngineOptions> = {}): Promise<Engine> {
  return Engine.create({ kind: 'luatex', build: LUA_BUILD, fs: dfs, env: LUA_ENV, now: SDE, ...opts });
}

/** What a run wrote under /v (DirFs's overlay), by path relative to /v. */
export function vWrites(dfs: DirFs): Map<string, Uint8Array> {
  const m = new Map<string, Uint8Array>();
  for (const [p, d] of dfs.outputs()) if (p.startsWith('/v/')) m.set(p.slice(3), d);
  return m;
}

/** /v as a run left it: the mounted tree and the given files, with the run's writes over them. */
export function vAfter(dfs: DirFs, opts: LuaFsOptions = {}): Map<string, Uint8Array> {
  const luavar = opts.luavar === undefined ? LUAVAR : opts.luavar;
  const m = luavar ? walkDisk(luavar) : new Map<string, Uint8Array>();
  m.delete(MANIFEST);
  for (const [p, d] of opts.vfiles ?? []) m.set(p, d);
  for (const [p, d] of vWrites(dfs)) m.set(p, d);
  return m;
}

export interface LuaRun {
  status: number;
  outputs: Outputs;
  v: Map<string, Uint8Array>;
  engine: Engine;
  fs: DirFs;
}

/** Engine in a mode without SLICED: main runs the whole job. */
export async function runLuaWhole(
  files: Files,
  mode = 0,
  args = luaArgs(),
  opts: LuaFsOptions & { events?: Partial<EngineEvents>; hostClock?: number | null } = {},
): Promise<LuaRun> {
  const dfs = newLuaFs(files, opts);
  // In mode 0 the clock is fixed at SDE as for the stock run (hostClock: null for the host's).
  const hostClock = opts.hostClock === undefined ? SDE : opts.hostClock === null ? undefined : opts.hostClock;
  const e = await newLuaEngine(dfs, { mode, events: opts.events, hostClock });
  const status = e.runWhole(args);
  return { status, outputs: dfs.contents('/p'), v: vAfter(dfs, opts), engine: e, fs: dfs };
}

export interface LuaSlicedRun extends LuaRun {
  slices: number;
  clock: bigint;
  pages: number;
}

/** Boot and run to the end in slices of `countdown`, clearing events as the host does. */
export async function runLuaSliced(
  files: Files,
  countdown: number,
  opts: LuaFsOptions & { mode?: number; args?: string[]; events?: Partial<EngineEvents>; fs?: DirFs } = {},
): Promise<LuaSlicedRun> {
  const dfs = opts.fs ?? newLuaFs(files, opts);
  const e = await newLuaEngine(dfs, { mode: opts.mode ?? TF_MODE_DEFAULT, events: opts.events });
  e.boot(opts.args ?? luaArgs());
  let slices = 0;
  for (;;) {
    slices++;
    const r = e.run(countdown);
    e.ctl.event = 0;
    if (r === 'end') break;
  }
  const status = e.finish();
  return { status, outputs: dfs.contents('/p'), v: vAfter(dfs, opts), slices, clock: e.ctl.clock, pages: e.ctl.pages, engine: e, fs: dfs };
}

/** Run until the next yield whose reason is `page` with ctl.pages >= page (or the end). */
export function runLuaToPage(e: Engine, page: number, countdown = 1 << 20): 'yield' | 'end' {
  for (;;) {
    const r = e.run(countdown);
    const ev = e.ctl.event;
    e.ctl.event = 0;
    if (r === 'end') return 'end';
    if (ev & TfEvent.PAGE && e.ctl.pages >= page) return 'yield';
  }
}

/** name → "length:sha" for every entry, for readable comparisons. */
export function digestMap(o: Map<string, Uint8Array>): Record<string, string> {
  return Object.fromEntries([...o].sort(([a], [b]) => a.localeCompare(b)).map(([n, d]) => [n, `${d.length}:${sha(d)}`]));
}

// ---------------------------------------------------------------- the cache tree /v

export const MANIFEST = 'texforge-luatex-var.json';

/**
 * luaotfload's configuration, found by kpathsea in /v before the tree's own (TEXMFVAR comes first
 * in TEXMF). mp-tikz-wasm's tree turns scan-local on (it indexes fonts in the working directory),
 * and luaotfload refuses to save a names database built with it ("table contains local entries"),
 * so every run would index every font again. TeX Live's default is off.
 */
export const LUAOTFLOAD_CONF = '; TeXforge: the TeX Live default; see packages/engine-wasm/test/luatex-helpers.ts\n[db]\n  scan-local = false\n';

export interface LuaVarManifest {
  /** tfluatex's build id when the tree was made. */
  engine: string;
  /** sha256 of texmf.cnf as mounted, of lualatex.ini and of language.dat. */
  inputs: Record<string, string>;
  /** Seeding runs, in order: the document, how many files it wrote to /v, how many of them were new or changed. */
  seeding: { doc: string; wrote: number; changed: number; ms: number }[];
  /** Every file of the tree and its sha256. */
  files: Record<string, string>;
}

const sha256 = (d: Uint8Array | string) => createHash('sha256').update(d).digest('hex');

/** The documents the cache is seeded with: every font the LuaTeX tests load. */
export function seedDocs(): Record<string, string> {
  return { lm: lmDoc(6), garamond: garamondDoc(6), directlua: directluaDoc() };
}

/** Collect garbage now, if node runs with --expose-gc: a dropped LuaTeX instance holds 128-650 MiB. */
export function gcNow(): void {
  (globalThis as { gc?: () => void }).gc?.();
}

/**
 * Make engines/dist/luatex-var (or TEXFORGE_LUATEX_VAR) if it is missing or was made by another
 * tfluatex build: the format, then luaotfload's cache, seeded until stable. Returns its manifest.
 */
export async function ensureLuaVar(log: (s: string) => void = () => {}): Promise<LuaVarManifest> {
  const engineId = createHash('sha256').update(fs.readFileSync(path.join(defaultEngineDir(), `tf${LUA_BUILD}.wasm`))).digest('hex');
  const manifestPath = path.join(LUAVAR, MANIFEST);
  if (fs.existsSync(manifestPath)) {
    const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as LuaVarManifest;
    if (m.engine === engineId) return m;
  }
  const tmp = `${LUAVAR}.tmp-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(path.join(tmp, 'web2c'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'tex/luatex/luaotfload'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tex/luatex/luaotfload/luaotfload.conf'), LUAOTFLOAD_CONF);

  // 1. The format, in mode 0 (the stock program), with nothing mounted at /v.
  let t0 = performance.now();
  const fmtRun = await runLuaWhole({ 'language.dat': fs.readFileSync(LANGUAGE_DAT) }, 0, FMT_ARGS, { luavar: null });
  const fmt = fmtRun.outputs.get('lualatex.fmt');
  if (fmtRun.status !== 0 || !fmt) throw new Error(`lualatex.fmt: exit ${fmtRun.status}\n${fmtRun.engine.terminal.slice(-20).join('\n')}`);
  fs.writeFileSync(path.join(tmp, 'web2c/lualatex.fmt'), fmt);
  log(`lualatex.fmt: ${fmt.length} bytes, ${(performance.now() - t0).toFixed(0)} ms`);

  // 2. luaotfload's cache: run the seeding documents with the clock fixed until nothing is written.
  const seeding: LuaVarManifest['seeding'] = [];
  const jobs = new Map(Object.entries(seedDocs()).map(([n, d]): [string, Files] => [n, { 'doc.tex': d }]));
  for (let round = 0; round < 4; round++) {
    let wrote = 0;
    for (const [name, job] of jobs) {
      t0 = performance.now();
      const r = await runLuaWhole(job, 4 /* TfMode.CLOCK */, luaArgs(), { luavar: tmp });
      for (const n of ['doc.aux', 'doc.toc']) {   // the next round is the second pass: fonts of the table of contents
        const d = r.outputs.get(n);
        if (d) job[n] = d;
      }
      if (r.status !== 0) throw new Error(`seeding ${name}: exit ${r.status}\n${r.engine.terminal.slice(-30).join('\n')}`);
      const w = vWrites(r.fs);
      let changed = 0;
      for (const [rel, d] of w) {
        const to = path.join(tmp, rel);
        if (fs.existsSync(to) && Buffer.from(d).equals(fs.readFileSync(to))) continue;
        changed++;
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, d);
      }
      seeding.push({ doc: name, wrote: w.size, changed, ms: Math.round(performance.now() - t0) });
      log(`seeding ${name}: ${w.size} files written to /v, ${changed} new or changed, ${(performance.now() - t0).toFixed(0)} ms`);
      wrote += changed;
    }
    if (wrote === 0) break;
    if (round === 3) throw new Error('luaotfload cache: still changing after 4 rounds');
  }
  const files = Object.fromEntries([...walkDisk(tmp)].map(([rel, d]) => [rel, sha256(d)]));
  const manifest: LuaVarManifest = {
    engine: engineId,
    inputs: {
      'texmf.cnf': sha256(CNF),
      'lualatex.ini': sha256(fs.readFileSync(path.join(TEXMF, 'tex/latex/tex-ini-files/lualatex.ini'))),
      'language.dat': sha256(fs.readFileSync(LANGUAGE_DAT)),
    },
    seeding,
    files,
  };
  fs.writeFileSync(path.join(tmp, MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  fs.rmSync(LUAVAR, { recursive: true, force: true });
  fs.renameSync(tmp, LUAVAR);
  return manifest;
}
