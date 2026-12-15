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
  /** The engine: `tfpdftex.mjs` and `tfpdftex.wasm` (and `tfluatex.*` once LuaTeX is connected). */
  engineDir: string;
  /** BibTeX and makeindex in WebAssembly: `bibtex.{mjs,wasm}`, `makeindex.{mjs,wasm}`. null: none (the tools are left out, with a note). */
  toolDir: string | null;
  /** texdist's data: `texmf-tl2025.cnf`, the base texmf.cnf for trees that bring none. */
  texdistData: string;
  /** The built-in TeX tree (a texmf tree with its ls-R), used when no TeX Live is found. null: none. */
  builtinTree: string | null;
  /**
   * The per-user writable directory (docs/10 §8): `texmf-local/` (packages installed on demand),
   * `texmf-var/formats/` (the format cache), `texmf-var/discovery.json` (where TeX Live was
   * found), `index/` (the package index).
   */
  dataDir: string;
}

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
 *   texdistData  $TEXFORGE_TEXDIST_DIR/data, else <repo>/packages/texdist/data
 *   builtinTree  $MPTIKZ_DIR/build/texmf, else <repo>/../mp-tikz-wasm/build/texmf (if its ls-R is there)
 *   dataDir      $TEXFORGE_DATA_DIR, else the platform's (~/Library/Application Support/TeXforge)
 */
export function developmentResources(env: Readonly<Record<string, string | undefined>> = process.env, repo: string | null = repoRoot()): SessionResources {
  const root = repo ?? path.resolve('.');
  const mptikz = env.MPTIKZ_DIR || path.resolve(root, '..', 'mp-tikz-wasm');
  const tools = path.join(mptikz, 'dist');
  const tree = path.join(mptikz, 'build', 'texmf');
  return {
    engineDir: env.TEXFORGE_ENGINE_DIR || path.join(root, 'engines', 'dist'),
    toolDir: fs.existsSync(path.join(tools, 'bibtex.mjs')) ? tools : null,
    texdistData: env.TEXFORGE_TEXDIST_DIR ? path.join(env.TEXFORGE_TEXDIST_DIR, 'data') : path.join(root, 'packages', 'texdist', 'data'),
    builtinTree: fs.existsSync(path.join(tree, 'ls-R')) ? tree : null,
    dataDir: defaultDataDir(env),
  };
}

/**
 * A packaged layout: one directory holding
 *
 *   engine/    tfpdftex.mjs, tfpdftex.wasm
 *   tools/     bibtex.mjs, bibtex.wasm, makeindex.mjs, makeindex.wasm
 *   texdist/   texmf-tl2025.cnf
 *   texmf/     the built-in tree, with its ls-R
 *
 * A part that is missing is null where the value allows it (tools, tree).
 */
export function resourcesIn(dir: string, dataDir: string = defaultDataDir()): SessionResources {
  const tools = path.join(dir, 'tools');
  const tree = path.join(dir, 'texmf');
  return {
    engineDir: path.join(dir, 'engine'),
    toolDir: fs.existsSync(path.join(tools, 'bibtex.mjs')) ? tools : null,
    texdistData: path.join(dir, 'texdist'),
    builtinTree: fs.existsSync(path.join(tree, 'ls-R')) ? tree : null,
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
  return JSON.stringify([r.engineDir, r.toolDir, r.texdistData, r.builtinTree, r.dataDir]);
}
