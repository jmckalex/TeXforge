/**
 * Where mp-tikz-wasm's built artefacts are, for now the source of the built-in tree
 * (`build/texmf`) and of `bibtex.wasm` / `makeindex.wasm` (`dist/`). Located through
 * `MPTIKZ_DIR`; failing that, a checkout beside this repository (as engine-wasm's tests do).
 * Only ever read. The packaged app will carry these files itself and pass their location.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { texdistDir } from './locate.ts';

export function mptikzDir(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const repo = nodePath.resolve(texdistDir(), '../..');
  const candidates = [env.MPTIKZ_DIR, nodePath.resolve(repo, '../mp-tikz-wasm')].filter((x): x is string => !!x);
  for (const c of candidates) {
    if (fs.existsSync(nodePath.join(c, 'dist')) || fs.existsSync(nodePath.join(c, 'build', 'texmf'))) return c;
  }
  return null;
}

/** mp-tikz-wasm's built texmf tree, if it has been built (it has an ls-R). */
export function builtinTreeDir(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const d = mptikzDir(env);
  if (!d) return null;
  const t = nodePath.join(d, 'build', 'texmf');
  return fs.existsSync(nodePath.join(t, 'ls-R')) ? t : null;
}

/** The directory holding `<name>.mjs` and `<name>.wasm` (mp-tikz-wasm's dist/), if present. */
export function wasmToolDir(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const d = mptikzDir(env);
  if (!d) return null;
  const dist = nodePath.join(d, 'dist');
  return fs.existsSync(nodePath.join(dist, 'bibtex.mjs')) ? dist : null;
}
