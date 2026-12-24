/**
 * Where a session's files are: the one value every run-time lookup goes through
 * (handover/session-beta.md, "Resources", is the complete list the packaging uses).
 *
 * `createSession` takes it (the app's core process and `tf` pass one); without it the development
 * layout is used: this repository and an mp-tikz-wasm checkout beside it, each place overridable
 * by an environment variable. No other code finds a file by a path relative to the repository.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from './locate.ts';

export interface SessionResources {
  /** The engines: `tf<build>.{mjs,wasm,json}` for pdftex, luatex, luahbtex (LuaLaTeX's) and xetex. */
  engineDir: string;
  /**
   * BibTeX, makeindex and dvips in WebAssembly: `bibtex.{mjs,wasm}`, `makeindex.{mjs,wasm}`,
   * `dvips.{mjs,wasm}`; and Metafont, when `mf.{mjs,wasm}`, `gftopk.{mjs,wasm}` and
   * `metafont/mf.base` are there too (font-maker.ts; without them, fonts that exist only as
   * Metafont source are not made). null: none (the tools are left out, with a note).
   */
  toolDir: string | null;
  /**
   * Ghostscript in WebAssembly with the pdfwrite device (`gs.mjs`, `gs.wasm`), the PDF step of the
   * dvips route (core's dvips/). Absent or null: none, and DVI documents get no preview or PDF.
   */
  ghostscriptDir?: string | null;
  /**
   * biblify (`biblify.wasm`), the bibliography program that runs BibTeX's, biber's and CSL's jobs
   * (texdist tools/biblify.ts). Absent or null: none, so BibTeX runs as bibtex.wasm and biber
   * only as the installed program; a session never looks for it elsewhere.
   */
  biblify?: string | null;
  /** texdist's data: `texmf-tl2025.cnf`, the base texmf.cnf for trees that bring none. */
  texdistData: string;
  /** The built-in TeX tree (a texmf tree with its ls-R), used when no TeX Live is found. null: none. */
  builtinTree: string | null;
  /**
   * What XeTeX needs besides a TeX tree: `icu/icudt76l.dat`, ICU's data, which TeX Live's own
   * xetex has compiled in and so does not ship (xetex-var.ts). Absent or null: none, and XeTeX
   * runs without ICU's data (no line breaking by locale, no bidi).
   */
  xetexSupport?: string | null;
  /**
   * The picture editor's capture macros (`tfcapture.tex`, packages/tikz/tex; docs/22 §1.3), which a
   * picture session serves in its own VFS, in no tree. Absent or null: none, and pictures open as
   * blocks.
   */
  tikzDir?: string | null;
  /**
   * The per-user writable directory (docs/10 §8): `texmf-local/` (packages installed on demand),
   * `texmf-var/formats/` (the format cache), `texmf-var/discovery.json` (where TeX Live was
   * found), `index/` (the package index).
   */
  dataDir: string;
}

/** The capture macros' file in `tikzDir` (packages/tikz's CAPTURE_MACROS). */
export const TIKZ_CAPTURE_FILE = 'tfcapture.tex';

/** ICU's data in XeTeX's support directory (ICU 76, little-endian: what tfxetex links). */
export const ICU_DATA_FILE = 'icu/icudt76l.dat';

/** The format cache in a data directory. */
export function formatCacheDir(r: SessionResources): string {
  return path.join(r.dataDir, 'texmf-var', 'formats');
}

/** The platform's per-user data directory for TeXforge (as texdist's appDirs, without its host). */
export function defaultDataDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  if (env.TEXFORGE_DATA_DIR) return env.TEXFORGE_DATA_DIR;
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'TeXforge');
  if (process.platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'TeXforge');
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'texforge');
}

/**
 * The development layout: the repository this code is in and `../mp-tikz-wasm` beside it.
 *
 *   engineDir    $TEXFORGE_ENGINE_DIR, else <repo>/engines/dist
 *   toolDir      $MPTIKZ_DIR/dist, else <repo>/../mp-tikz-wasm/dist (if bibtex.mjs is there)
 *   ghostscriptDir  <that mp-tikz-wasm>/dist/ghostscript-pdf (if its gs.wasm is there)
 *   biblify      $TEXFORGE_BIBLIFY, else <repo>/engines/dist/biblify.wasm (if it is there)
 *   texdistData  $TEXFORGE_TEXDIST_DIR/data, else <repo>/packages/texdist/data
 *   builtinTree  $MPTIKZ_DIR/build/texmf, else <repo>/../mp-tikz-wasm/build/texmf (if its ls-R is there)
 *   xetexSupport $MPTIKZ_DIR/dist/bundles/xetex/files (mp-tikz-wasm's `xetex` bundle), if its ICU data is there
 *   tikzDir      <repo>/packages/tikz/tex (if its tfcapture.tex is there)
 *   dataDir      $TEXFORGE_DATA_DIR, else the platform's (~/Library/Application Support/TeXforge)
 */
export function developmentResources(env: Readonly<Record<string, string | undefined>> = process.env, repo: string | null = repoRoot()): SessionResources {
  const root = repo ?? path.resolve('.');
  const mptikz = env.MPTIKZ_DIR || path.resolve(root, '..', 'mp-tikz-wasm');
  const tools = path.join(mptikz, 'dist');
  const tree = path.join(mptikz, 'build', 'texmf');
  const xetex = path.join(mptikz, 'dist', 'bundles', 'xetex', 'files');
  const gs = path.join(mptikz, 'dist', 'ghostscript-pdf');
  const biblify = env.TEXFORGE_BIBLIFY !== undefined ? env.TEXFORGE_BIBLIFY : path.join(root, 'engines', 'dist', 'biblify.wasm');
  const tikz = path.join(root, 'packages', 'tikz', 'tex');
  return {
    engineDir: env.TEXFORGE_ENGINE_DIR || path.join(root, 'engines', 'dist'),
    toolDir: fs.existsSync(path.join(tools, 'bibtex.mjs')) ? tools : null,
    ghostscriptDir: fs.existsSync(path.join(gs, 'gs.wasm')) ? gs : null,
    biblify: biblify && fs.existsSync(biblify) ? biblify : null,
    texdistData: env.TEXFORGE_TEXDIST_DIR ? path.join(env.TEXFORGE_TEXDIST_DIR, 'data') : path.join(root, 'packages', 'texdist', 'data'),
    builtinTree: fs.existsSync(path.join(tree, 'ls-R')) ? tree : null,
    xetexSupport: fs.existsSync(path.join(xetex, ICU_DATA_FILE)) ? xetex : null,
    tikzDir: fs.existsSync(path.join(tikz, TIKZ_CAPTURE_FILE)) ? tikz : null,
    dataDir: defaultDataDir(env),
  };
}

/**
 * A packaged layout: one directory holding
 *
 *   engine/    tfpdftex.mjs, tfpdftex.wasm
 *   tools/     biblify.wasm, bibtex.mjs, bibtex.wasm, makeindex.mjs, makeindex.wasm, dvips.mjs,
 *              dvips.wasm, mf.mjs, mf.wasm, gftopk.mjs, gftopk.wasm, metafont/ (mf.base and its sources)
 *   ghostscript/  gs.mjs, gs.wasm (Ghostscript with pdfwrite)
 *   texdist/   texmf-tl2025.cnf
 *   texmf/     the built-in tree, with its ls-R
 *   xetex/     icu/icudt76l.dat
 *   tikz/      tfcapture.tex (the picture editor's capture macros)
 *
 * A part that is missing is null where the value allows it (tools, biblify, Ghostscript, tree,
 * XeTeX's support, the capture macros).
 */
export function resourcesIn(dir: string, dataDir: string = defaultDataDir()): SessionResources {
  const tools = path.join(dir, 'tools');
  const tree = path.join(dir, 'texmf');
  const xetex = path.join(dir, 'xetex');
  const gs = path.join(dir, 'ghostscript');
  const tikz = path.join(dir, 'tikz');
  return {
    engineDir: path.join(dir, 'engine'),
    toolDir: fs.existsSync(path.join(tools, 'bibtex.mjs')) ? tools : null,
    ghostscriptDir: fs.existsSync(path.join(gs, 'gs.wasm')) ? gs : null,
    biblify: fs.existsSync(path.join(tools, 'biblify.wasm')) ? path.join(tools, 'biblify.wasm') : null,
    texdistData: path.join(dir, 'texdist'),
    builtinTree: fs.existsSync(path.join(tree, 'ls-R')) ? tree : null,
    xetexSupport: fs.existsSync(path.join(xetex, ICU_DATA_FILE)) ? xetex : null,
    tikzDir: fs.existsSync(path.join(tikz, TIKZ_CAPTURE_FILE)) ? tikz : null,
    dataDir,
  };
}

let dev: SessionResources | null = null;

/** The development layout, worked out once per process (the default when none is given). */
export function defaultResources(): SessionResources {
  dev ??= developmentResources();
  return dev;
}

/** A stable key for memoising by resources. */
export function resourcesKey(r: SessionResources): string {
  return JSON.stringify([r.engineDir, r.toolDir, r.ghostscriptDir ?? null, r.biblify ?? null, r.texdistData, r.builtinTree, r.xetexSupport ?? null, r.dataDir]);
}
