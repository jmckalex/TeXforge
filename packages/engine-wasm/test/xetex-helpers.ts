/**
 * Shared by the XeTeX engine tests (xetex-*.test.ts): the reference engine (mp-tikz-wasm's stock
 * xetex.wasm), runs of tfxetex through Engine and DirFs, the golden documents and the XDV
 * comparisons.
 *
 * Both engines see the same paths: the tree at /t/0 (texmf.cnf as helpers' CNF), the job in /p,
 * a writable /v, and fontconfig's configuration with its directories moved as the tree is
 * (/texmf to /t/0, /texmf-var to /v): XDV names native fonts by file path, so the paths are part
 * of the output. fontconfig's cache directory is /v/fonts/cache; with none there, the first font
 * lookup of a run scans the tree's font directories (some 340 files, half a second), and it
 * writes no cache.
 *
 * Every run is XeLaTeX (or plain XeTeX) with -no-pdf: the engine writes XDV, as TeXforge always
 * runs it (docs/04 "XeTeX").
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { EngineEvents } from '@texforge/protocol';
import { DirFs, Engine, TF_MODE_DEFAULT, defaultEngineDir } from '../src/index.ts';
import type { EngineOptions } from '../src/index.ts';
import { CNF, ENV, MPTIKZ, SDE, TEXMF } from './helpers.ts';
import type { Files, Outputs } from './helpers.ts';

export const STOCK_XETEX = path.join(MPTIKZ, 'dist/xetex.mjs');
export const GOLDEN_XETEX = path.join(MPTIKZ, 'test/golden/xetex');
export const haveXeEngine = fs.existsSync(path.join(defaultEngineDir(), 'tfxetex.wasm'));
/** The engine has xdvipdfmx linked (not the stub or the probe of the tests' builds): its record says so. */
export const haveXeBackEnd =
  haveXeEngine && /\blibtfxdv\.a\b/.test(fs.readFileSync(path.join(defaultEngineDir(), 'tfxetex.json'), 'utf8'));
export const haveXeReference =
  fs.existsSync(STOCK_XETEX) && fs.existsSync(path.join(TEXMF, 'web2c/xelatex.fmt')) && fs.existsSync(path.join(TEXMF, 'icu'));

/** mp-tikz-wasm's fonts.conf with its directories where the tests mount them. */
export const FONTS_CONF = haveXeReference
  ? fs.readFileSync(path.join(TEXMF, 'fonts/conf/fonts.conf'), 'utf8').replaceAll('/texmf-var', '/v').replaceAll('/texmf', '/t/0')
  : '';

/** What both engines get besides Emscripten's defaults: helpers' ENV and XeTeX's three. */
export const XE_ENV = {
  ...ENV,
  TEXMFCNF: '/t/0/web2c',
  FONTCONFIG_FILE: '/t/0/fonts/conf/fonts.conf',
  ICU_DATA: '/t/0/icu',
};

/** XeLaTeX (or plain XeTeX) on `job`.tex, writing XDV. */
export function xeArgs(job = 'doc', fmt: 'xelatex' | 'xetex' = 'xelatex'): string[] {
  return [`-fmt=${fmt}`, '-no-pdf', '-interaction=nonstopmode', `-jobname=${job}`, `${job}.tex`];
}

/** argv[0]: kpathsea's program name picks TEXINPUTS.xelatex or .xetex from texmf.cnf. */
export function xeProgram(fmt: 'xelatex' | 'xetex' = 'xelatex'): string {
  return `/bin/${fmt}`;
}

// ---------------------------------------------------------------- the stock engine

interface StockModule {
  FS: {
    mkdirTree(p: string): void;
    writeFile(p: string, d: string | Uint8Array): void;
    readFile(p: string): Uint8Array;
    readdir(p: string): string[];
    stat(p: string): { mode: number };
    isDir(mode: number): boolean;
    mount(t: unknown, o: object, p: string): void;
    chdir(p: string): void;
  };
  NODEFS: unknown;
  ENV: Record<string, string | undefined>;
  callMain(args: string[]): number;
}

let stockModule: Promise<WebAssembly.Module> | undefined;

function walkEm(M: StockModule, dir: string, into: Outputs = new Map(), rel = ''): Outputs {
  for (const n of M.FS.readdir(dir)) {
    if (n === '.' || n === '..') continue;
    const p = `${dir}/${n}`;
    if (M.FS.isDir(M.FS.stat(p).mode)) walkEm(M, p, into, rel + n + '/');
    else into.set(rel + n, M.FS.readFile(p));
  }
  return into;
}

export interface StockXeRun {
  status: number;
  outputs: Outputs;
  /** Everything under /v at the end (fontconfig's cache, when the run made it). */
  v: Outputs;
  terminal: string[];
}

/**
 * One run of mp-tikz-wasm's xetex.wasm: the tree on NODEFS at /t/0 (texmf.cnf and fonts.conf
 * from /cnf, the same files ours reads at /t/0), `vfiles` copied into /v, the job in /p.
 */
export async function runStockXe(
  files: Files,
  args: string[] = xeArgs(),
  opts: { fmt?: 'xelatex' | 'xetex'; vfiles?: Map<string, Uint8Array> } = {},
): Promise<StockXeRun> {
  const create = (await import(pathToFileURL(STOCK_XETEX).href)).default as (o: object) => Promise<StockModule>;
  const terminal: string[] = [];
  const M = await create({
    instantiateWasm(imports: WebAssembly.Imports, receive: (i: WebAssembly.Instance, m: WebAssembly.Module) => void) {
      stockModule ??= WebAssembly.compile(fs.readFileSync(STOCK_XETEX.replace(/\.mjs$/, '.wasm')));
      void stockModule.then((m) => WebAssembly.instantiate(m, imports).then((inst) => receive(inst, m)));
      return {};
    },
    noInitialRun: true,
    thisProgram: xeProgram(opts.fmt),
    print: (s: string) => terminal.push(s),
    printErr: (s: string) => terminal.push(s),
    preRun: [(m: StockModule) => Object.assign(m.ENV, XE_ENV, { TEXMFCNF: '/cnf', FONTCONFIG_FILE: '/cnf/fonts.conf' })],
  });
  M.FS.mkdirTree('/bin');
  M.FS.writeFile(xeProgram(opts.fmt), '');
  M.FS.mkdirTree('/t/0');
  M.FS.mount(M.NODEFS, { root: TEXMF }, '/t/0');
  M.FS.mkdirTree('/cnf');
  M.FS.writeFile('/cnf/texmf.cnf', CNF);
  M.FS.writeFile('/cnf/fonts.conf', FONTS_CONF);
  for (const d of ['/p', '/v', '/tmp', '/home']) M.FS.mkdirTree(d);
  for (const [rel, d] of opts.vfiles ?? []) {
    M.FS.mkdirTree(path.posix.dirname('/v/' + rel));
    M.FS.writeFile('/v/' + rel, d);
  }
  for (const [n, d] of Object.entries(files)) {
    M.FS.mkdirTree(path.posix.dirname('/p/' + n));
    M.FS.writeFile('/p/' + n, d);
  }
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
  return { status, outputs: walkEm(M, '/p'), v: walkEm(M, '/v'), terminal };
}

export const STOCK_XDVIPDFMX = path.join(MPTIKZ, 'dist/xdvipdfmx.mjs');
export const haveXdvipdfmxReference = fs.existsSync(STOCK_XDVIPDFMX) && fs.existsSync(path.join(TEXMF, 'dvipdfmx/dvipdfmx.cfg'));

/**
 * mp-tikz-wasm's stock xdvipdfmx.wasm on `xdv` as `xdvipdfmx -q -E -o doc.pdf doc.xdv`, in /p with
 * `files` beside it (the images and PDFs the XDV names) and the tree at /t/0, as runStockXe sees
 * them: the PDF, or null if it made none.
 */
export async function runStockXdvipdfmx(xdv: Uint8Array, files: Files = {}): Promise<{ status: number; pdf: Uint8Array | null; terminal: string[] }> {
  const create = (await import(pathToFileURL(STOCK_XDVIPDFMX).href)).default as (o: object) => Promise<StockModule>;
  const terminal: string[] = [];
  const M = await create({
    noInitialRun: true,
    thisProgram: '/bin/xdvipdfmx',
    print: (s: string) => terminal.push(s),
    printErr: (s: string) => terminal.push(s),
    preRun: [(m: StockModule) => Object.assign(m.ENV, XE_ENV, { TEXMFCNF: '/cnf' })],
  });
  M.FS.mkdirTree('/bin');
  M.FS.writeFile('/bin/xdvipdfmx', '');
  M.FS.mkdirTree('/t/0');
  M.FS.mount(M.NODEFS, { root: TEXMF }, '/t/0');
  M.FS.mkdirTree('/cnf');
  M.FS.writeFile('/cnf/texmf.cnf', CNF);
  for (const d of ['/p', '/v', '/tmp', '/home']) M.FS.mkdirTree(d);
  for (const [n, d] of Object.entries(files)) {
    M.FS.mkdirTree(path.posix.dirname('/p/' + n));
    M.FS.writeFile('/p/' + n, d);
  }
  M.FS.writeFile('/p/doc.xdv', xdv);
  M.FS.chdir('/p');
  const saved = process.exitCode;
  let status: number;
  try {
    status = M.callMain(['-q', '-E', '-o', 'doc.pdf', 'doc.xdv']);
  } catch (e) {
    if ((e as { name?: string }).name === 'ExitStatus') status = (e as { status: number }).status;
    else throw e;
  } finally {
    process.exitCode = saved;
  }
  let pdf: Uint8Array | null = null;
  try {
    pdf = M.FS.readFile('/p/doc.pdf');
  } catch {
    pdf = null;
  }
  return { status, pdf, terminal };
}

// ---------------------------------------------------------------- our engine

/** A DirFs with the tree at /t/0 (our texmf.cnf and fonts.conf over it), /v from `vfiles`, the job in /p. */
export function newXeFs(files: Files, vfiles: Map<string, Uint8Array> = new Map()): DirFs {
  const all: Files = { '/t/0/web2c/texmf.cnf': CNF, '/t/0/fonts/conf/fonts.conf': FONTS_CONF };
  for (const [rel, d] of vfiles) all['/v/' + rel] = d;
  for (const [n, d] of Object.entries(files)) all['/p/' + n] = d;
  return new DirFs({ mounts: { '/t/0': TEXMF }, files: all, dirs: ['/p', '/v', '/tmp'] });
}

export async function newXeEngine(dfs: DirFs, opts: Partial<EngineOptions> & { fmt?: 'xelatex' | 'xetex' } = {}): Promise<Engine> {
  const { fmt, ...rest } = opts;
  return Engine.create({
    fs: dfs,
    kind: 'xetex',
    program: xeProgram(fmt),
    env: { ...XE_ENV },
    now: SDE,
    ...rest,
  });
}

/** Engine in mode 0 (or another mode without SLICED): main runs the whole job. */
export async function runOursXeWhole(
  files: Files,
  mode = 0,
  args = xeArgs(),
  opts: { fmt?: 'xelatex' | 'xetex'; vfiles?: Map<string, Uint8Array> } = {},
): Promise<{ status: number; outputs: Outputs; e: Engine; dfs: DirFs }> {
  const dfs = newXeFs(files, opts.vfiles);
  const e = await newXeEngine(dfs, { mode, fmt: opts.fmt });
  const status = e.runWhole(args);
  return { status, outputs: dfs.contents('/p'), e, dfs };
}

/** Boot and run to the end in slices of `countdown`, clearing events as the host does. */
export async function runOursXeSliced(
  files: Files,
  countdown: number,
  opts: { mode?: number; args?: string[]; fmt?: 'xelatex' | 'xetex'; vfiles?: Map<string, Uint8Array>; events?: Partial<EngineEvents>; fs?: DirFs } = {},
): Promise<{ status: number; outputs: Outputs; slices: number; pages: number; e: Engine; dfs: DirFs }> {
  const dfs = opts.fs ?? newXeFs(files, opts.vfiles);
  const e = await newXeEngine(dfs, { mode: opts.mode ?? TF_MODE_DEFAULT, fmt: opts.fmt, events: opts.events });
  e.boot(opts.args ?? xeArgs('doc', opts.fmt));
  let slices = 0;
  for (;;) {
    slices++;
    const r = e.run(countdown);
    e.ctl.event = 0;
    if (r === 'end') break;
  }
  const status = e.finish();
  return { status, outputs: dfs.contents('/p'), slices, pages: e.ctl.pages, e, dfs };
}

// ---------------------------------------------------------------- the golden documents

export interface GoldenDoc {
  name: string;
  fmt: 'xelatex' | 'xetex';
  files: Files;
}

/** mp-tikz-wasm's XeTeX golden documents (test/golden/xetex), with the images they include. */
export function goldenDocs(): GoldenDoc[] {
  if (!fs.existsSync(GOLDEN_XETEX)) return [];
  const extra: Files = {};
  for (const n of fs.readdirSync(GOLDEN_XETEX)) if (!n.endsWith('.tex') && !n.endsWith('.json') && !n.endsWith('.md')) {
    const p = path.join(GOLDEN_XETEX, n);
    if (fs.statSync(p).isFile()) extra[n] = new Uint8Array(fs.readFileSync(p));
  }
  return fs
    .readdirSync(GOLDEN_XETEX)
    .filter((n) => n.endsWith('.tex'))
    .sort()
    .map((n) => {
      const src = fs.readFileSync(path.join(GOLDEN_XETEX, n));
      const first = src.subarray(0, 64).toString('latin1');
      return { name: n.replace(/\.tex$/, ''), fmt: /^% golden: xetex\b/.test(first) ? 'xetex' : 'xelatex', files: { ...extra, 'doc.tex': new Uint8Array(src) } };
    });
}

// ---------------------------------------------------------------- XDV

/**
 * Walk the opcodes of an XDV page, bop to eop, checking that every font is defined (fnt_def1..4,
 * or XDV's define_native_font) before set_char, fnt_num, fnt1..4 or a glyph run uses it. `known`:
 * the fonts defined so far (earlier pages); the page's definitions are added. Returns the first
 * problem, or null.
 */
export function checkXdvPage(page: Uint8Array, known: Set<number>): string | null {
  let i = 0;
  let cur = -1;
  // Big-endian n bytes at i, advancing i (so never `i += u(n)`: i would be read before the call).
  const u = (n: number) => {
    let v = 0;
    for (let k = 0; k < n; k++) v = v * 256 + page[i + k]!;
    i += n;
    return v;
  };
  const use = (what: string) => (known.has(cur) ? null : `${what} at ${i} uses font ${cur} before its definition`);
  if (page[0] !== 139) return 'no bop';
  i = 45;
  while (i < page.length) {
    const op = page[i++]!;
    let p: string | null = null;
    if (op <= 127) p = use('set_char');
    else if (op <= 131) p = (u(op - 127), use('set'));
    else if (op === 132 || op === 137) i += 8;   // set_rule, put_rule
    else if (op <= 136) p = (u(op - 132), use('put'));
    else if (op === 140) return i === page.length ? null : `eop at ${i - 1} before the end`;
    else if (op === 138 || op === 141 || op === 142) {
      // nop, push, pop
    } else if (op >= 143 && op <= 170) {
      // right1-4, w0, w1-4, x0, x1-4, down1-4, y0, y1-4, z0, z1-4: the number of parameter bytes
      const first = [143, 147, 152, 157, 161, 166].filter((b) => b <= op).pop()!;
      i += first === 143 || first === 157 ? op - first + 1 : op - first;
    } else if (op >= 171 && op <= 234) {
      cur = op - 171;
      p = use('fnt_num');
    } else if (op >= 235 && op <= 238) {
      cur = u(op - 234);
      p = use('fnt');
    } else if (op >= 239 && op <= 242) {
      const k = u(op - 238);   // xxx
      i += k;
    } else if (op >= 243 && op <= 246) {
      const f = u(op - 242);
      i += 12;
      i += 2 + page[i]! + page[i + 1]!;
      known.add(f);
    } else if (op === 252) {
      // define_native_font: k[4] s[4] flags[2] l[1] n[l] i[4], then rgba, extend, slant, embolden as flagged
      const f = u(4);
      i += 4;
      const flags = u(2);
      const l = u(1);
      i += l + 4;
      for (const bit of [0x0200, 0x1000, 0x2000, 0x4000]) if (flags & bit) i += 4;
      known.add(f);
    } else if (op === 253) {
      // set_glyphs: w[4] k[2] xy[8k] g[2k]
      i += 4;
      const k = u(2);
      i += k * 10;
      p = use('set_glyphs');
    } else if (op === 254) {
      // set_text_and_glyphs: l[2] t[2l] w[4] k[2] xy[8k] g[2k]
      const l = u(2);
      i += 2 * l + 4;
      const k = u(2);
      i += k * 10;
      p = use('set_text_and_glyphs');
    } else return `unknown opcode ${op} at ${i - 1}`;
    if (p) return p;
  }
  return 'no eop';
}

/** An XDV file split as the preview hook hands it over: the preamble, then each page, bop .. eop. */
export function splitXdv(xdv: Uint8Array): { pre: Uint8Array; pages: Uint8Array[] } {
  const dv = new DataView(xdv.buffer, xdv.byteOffset, xdv.byteLength);
  let j = xdv.length - 1;
  while (j > 0 && xdv[j] === 223) j--;   // post_post q[4] i[1] 223...
  const post = dv.getUint32(j - 4, false);
  const bops: number[] = [];
  for (let b = dv.getInt32(post + 1, false); b >= 0; b = dv.getInt32(b + 41, false)) bops.unshift(b);
  // Pages follow each other, and the postamble follows the last eop.
  const pages = bops.map((b, k) => xdv.subarray(b, k + 1 < bops.length ? bops[k + 1] : post));
  return { pre: xdv.subarray(0, bops[0] ?? post), pages };
}
