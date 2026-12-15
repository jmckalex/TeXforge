/**
 * Shared by the engine tests: the TeX tree, the reference engine (mp-tikz-wasm's stock tex.wasm),
 * runs of tfpdftex through Engine and DirFs, and checkpoints as the tests take them.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { EngineEvents, EngineHostState } from '@texforge/protocol';
import { DirFs, Engine, TF_MODE_DEFAULT, TfEvent, TfMode, defaultEngineDir } from '../src/index.ts';
import type { DirFsMark, EngineOptions } from '../src/index.ts';

const HERE = path.dirname(new URL(import.meta.url).pathname);
export const ROOT = path.resolve(HERE, '../../..');
export const MPTIKZ = process.env.MPTIKZ_DIR ?? path.resolve(ROOT, '../mp-tikz-wasm');
export const TEXMF = path.join(MPTIKZ, 'build/texmf');
export const STOCK_TEX = path.join(MPTIKZ, 'dist/tex.mjs');
export const FIXTURES = path.join(HERE, 'fixtures');

/** SOURCE_DATE_EPOCH for the stock engine, and tf.now for ours: 2025-01-01T00:00:00Z. */
export const SDE = 1735689600;

export const haveEngine = fs.existsSync(path.join(defaultEngineDir(), 'tfpdftex.wasm'));
export const haveReference = fs.existsSync(STOCK_TEX) && fs.existsSync(path.join(TEXMF, 'web2c/latex.fmt'));

/**
 * mp-tikz-wasm's texmf.cnf with its tree moved from /texmf to /t/0 (docs/04 §4.2), so that the
 * stock engine and ours see the same paths and write the same logs.
 */
export const CNF = haveReference
  ? fs
      .readFileSync(path.join(TEXMF, 'web2c/texmf.cnf'), 'utf8')
      .replaceAll('/texmf-local', '/t/local')
      .replaceAll('/texmf-var', '/v')
      .replaceAll('/texmf', '/t/0')
  : '';

export const ENV = {
  SOURCE_DATE_EPOCH: String(SDE),
  FORCE_SOURCE_DATE: '1',
  HOME: '/home',
  LANG: 'C',
};

/** pdfLaTeX on doc.tex. -no-parse-first-line: the core never wants the main file read whole at boot. */
export function latexArgs(job = 'doc'): string[] {
  return ['-fmt=latex', '-interaction=nonstopmode', '-no-parse-first-line', '-output-format=pdf', `-jobname=${job}`, `${job}.tex`];
}

/**
 * The document of the checkpoint-resume spike (spikes/checkpoint-resume/pdftex/spike.mjs), unchanged:
 * article, lmodern, T1, amsmath, hyperref, a table of contents, sections of six paragraphs with
 * \ref and \pageref, an equation each, footnotes and lists. 40 sections make 67 pages.
 */
export function spikeDoc(nsec: number): string {
  const para =
    'The quick brown fox jumps over the lazy dog, while the philosopher considers whether a paragraph, once broken into lines, can ever truly be said to be the same paragraph again. Efficient typesetting, it turns out, is a matter of difficult office affairs and fjords; see Section~\\ref{s:NN} on page~\\pageref{s:NN}. ';
  let s =
    '\\documentclass{article}\n\\usepackage{lmodern}\\usepackage[T1]{fontenc}\n\\usepackage{amsmath}\\usepackage{hyperref}\n\\begin{document}\n\\tableofcontents\n';
  for (let i = 0; i < nsec; i++) {
    s += `\\section{Section number ${i}}\\label{s:${i}}\n`;
    for (let p = 0; p < 6; p++) s += para.replaceAll('NN', String((i * 7 + p) % nsec)).repeat(3) + '\n\n';
    s += `\\begin{equation} e^{i\\pi} + ${i} = \\int_0^1 x^{${i}}\\,dx \\end{equation}\n\n`;
    if (i % 5 === 2) {
      s += `Some text\\footnote{A footnote in section ${i}, to keep the insert machinery honest.} and a list:\\begin{itemize}\\item one \\item two $x^2$\\end{itemize}\n\n`;
    }
  }
  return s + '\\end{document}\n';
}

/** Run the stock engine once and return the job's files plus the generated ones a second pass reads. */
export async function withGeneration(files: Files, keep = ['doc.aux', 'doc.toc', 'doc.out']): Promise<Files> {
  const first = await runStock(files);
  const next: Files = { ...files };
  for (const n of keep) {
    const d = first.outputs.get(n);
    if (d) next[n] = d;
  }
  return next;
}

export function fixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES, name), 'utf8');
}

export type Files = Record<string, string | Uint8Array>;
export type Outputs = Map<string, Uint8Array>;

export const sha = (d: Uint8Array) => createHash('sha256').update(d).digest('hex').slice(0, 16);

/** name → "length:sha" for every output, for readable comparisons. */
export function digest(o: Outputs): Record<string, string> {
  return Object.fromEntries([...o].sort(([a], [b]) => a.localeCompare(b)).map(([n, d]) => [n, `${d.length}:${sha(d)}`]));
}

// ---------------------------------------------------------------- the reference: stock tex.wasm

type StockModule = {
  FS: {
    mkdir(p: string): void;
    mkdirTree(p: string): void;
    mount(t: unknown, o: object, p: string): void;
    writeFile(p: string, d: string | Uint8Array): void;
    readFile(p: string): Uint8Array;
    readdir(p: string): string[];
    chdir(p: string): void;
    analyzePath(p: string): { exists: boolean };
  };
  NODEFS: unknown;
  ENV: Record<string, string>;
  callMain(args: string[]): number;
};

/**
 * One run of mp-tikz-wasm's tex.wasm: the tree on NODEFS at /t/0, the job in MEMFS at /p.
 * Returns everything in /p afterwards, inputs included (a run rewrites some of its inputs).
 */
export async function runStock(files: Files, args: string[] = latexArgs()): Promise<{ status: number; outputs: Outputs }> {
  const create = (await import(pathToFileURL(STOCK_TEX).href)).default as (o: object) => Promise<StockModule>;
  const M = await create({
    noInitialRun: true,
    thisProgram: '/bin/pdftex',
    print: () => {},
    printErr: () => {},
    preRun: [(m: StockModule) => Object.assign(m.ENV, ENV, { TEXMFCNF: '/cnf' })],
  });
  M.FS.mkdirTree('/bin');
  M.FS.writeFile('/bin/pdftex', '');
  M.FS.mkdirTree('/t/0');
  M.FS.mount(M.NODEFS, { root: TEXMF }, '/t/0');
  M.FS.mkdirTree('/cnf');
  M.FS.writeFile('/cnf/texmf.cnf', CNF);
  for (const d of ['/p', '/v']) M.FS.mkdirTree(d);
  for (const [n, d] of Object.entries(files)) M.FS.writeFile('/p/' + n, d);
  M.FS.chdir('/p');
  // callMain catches the ExitStatus that exit() throws and returns the status; on the way, the
  // module sets process.exitCode, which must not leak into the test runner.
  const saved = process.exitCode;
  let status: number;
  try {
    status = M.callMain([...args]);   // callMain unshifts argv[0] into the array it is given
  } finally {
    process.exitCode = saved;
  }
  const outputs: Outputs = new Map();
  for (const n of M.FS.readdir('/p')) {
    if (n === '.' || n === '..') continue;
    outputs.set(n, M.FS.readFile('/p/' + n));
  }
  return { status, outputs };
}

// ---------------------------------------------------------------- our engine

/** A DirFs with the tree at /t/0 (and our texmf.cnf in it) and the job's files in /p. */
export function newFs(files: Files): DirFs {
  const all: Files = { '/t/0/web2c/texmf.cnf': CNF };
  for (const [n, d] of Object.entries(files)) all['/p/' + n] = d;
  return new DirFs({ mounts: { '/t/0': TEXMF }, files: all, dirs: ['/p', '/v', '/tmp'] });
}

/** Everything in /p at the end of a run, inputs included, as the stock runner reports it. */
export function outputsOf(dfs: DirFs): Outputs {
  return dfs.contents('/p');
}

export async function newEngine(dfs: DirFs, opts: Partial<EngineOptions> = {}): Promise<Engine> {
  return Engine.create({
    fs: dfs,
    env: { ...ENV, TEXMFCNF: '/t/0/web2c' },
    now: SDE,
    ...opts,
  });
}

/** Engine in mode 0 (or another mode without SLICED): main runs the whole job. */
export async function runOursWhole(files: Files, mode = 0, args = latexArgs()): Promise<{ status: number; outputs: Outputs }> {
  const dfs = newFs(files);
  const e = await newEngine(dfs, { mode });
  const status = e.runWhole(args);
  return { status, outputs: outputsOf(dfs) };
}

export interface SlicedRun {
  status: number;
  outputs: Outputs;
  slices: number;
  clock: bigint;
  pages: number;
  engine: Engine;
  fs: DirFs;
}

/** Boot and run to the end in slices of `countdown`, clearing events as the host does. */
export async function runOursSliced(
  files: Files,
  countdown: number,
  opts: { mode?: number; args?: string[]; events?: Partial<EngineEvents>; fs?: DirFs } = {},
): Promise<SlicedRun> {
  const dfs = opts.fs ?? newFs(files);
  const e = await newEngine(dfs, { mode: opts.mode ?? TF_MODE_DEFAULT, events: opts.events });
  e.boot(opts.args ?? latexArgs());
  let slices = 0;
  for (;;) {
    slices++;
    const r = e.run(countdown);
    e.ctl.event = 0;
    if (r === 'end') break;
  }
  const status = e.finish();
  return { status, outputs: outputsOf(dfs), slices, clock: e.ctl.clock, pages: e.ctl.pages, engine: e, fs: dfs };
}

/** Run until the next yield whose reason is `page` with ctl.pages === page (or the end). */
export function runToPage(e: Engine, page: number, countdown = 1 << 20): 'yield' | 'end' {
  for (;;) {
    const r = e.run(countdown);
    const ev = e.ctl.event;
    e.ctl.event = 0;
    if (r === 'end') return 'end';
    if (ev & TfEvent.PAGE && e.ctl.pages >= page) return 'yield';
  }
}

export function runToEnd(e: Engine, countdown = 1 << 20): void {
  for (;;) {
    const r = e.run(countdown);
    e.ctl.event = 0;
    if (r === 'end') return;
  }
}

// ---------------------------------------------------------------- checkpoints, as the tests take them

export interface Checkpoint {
  memory: Uint8Array;
  host: EngineHostState;
  fs: DirFsMark;
  clock: bigint;
}

export function checkpoint(e: Engine, dfs: DirFs): Checkpoint {
  return { memory: new Uint8Array(e.memory.buffer).slice(), host: e.hostState(), fs: dfs.mark(), clock: e.ctl.clock };
}

/** Restore memory (growing first, zeroing any excess), the VFS side, then the engine's host state. */
export function restore(e: Engine, dfs: DirFs, cp: Checkpoint): void {
  e.ensureMemory(cp.memory.length);
  const mem = new Uint8Array(e.memory.buffer);
  mem.set(cp.memory);
  mem.fill(0, cp.memory.length);
  dfs.rollback(cp.fs);
  e.setHostState(cp.host);
}

export { TfMode };
