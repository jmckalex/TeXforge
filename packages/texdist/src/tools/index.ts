/**
 * The rerun-loop tools for a session (docs/05 §7): which bibliography tool, makeindex, in the
 * order the rerun loop runs them. Pass the result as `createHost({ tools })`.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import type { generation } from '@texforge/core';
import { findProgramIn } from '../discover.ts';
import { Kpse } from '../kpse.ts';
import { texdistDir } from '../locate.ts';
import type { TreeSet } from '../trees.ts';
import { biberTool } from './biber.ts';
import { bibtexTool } from './bibtex.ts';
import { Biblify, BiblifyLookups, biblifyRunner } from './biblify.ts';
import { cslTool } from './csl.ts';
import { makeindexTool } from './makeindex.ts';
import type { NativeGrant } from './native.ts';
import { nativeProgramsUnavailable } from './native.ts';
import { WasmTools } from './wasm.ts';

export interface SessionToolsOptions {
  trees: TreeSet;
  /** BuildSettings.bibliography (docs/03): which bibliography tool. Default 'auto'. */
  bibliography?: 'auto' | 'bibtex' | 'biber' | 'none';
  /** BibTeX and makeindex in wasm. Default: mp-tikz-wasm's, located through MPTIKZ_DIR (development only: a session passes its resources' tool directory). */
  wasm?: WasmTools | null;
  /**
   * The project's grant to run native programs (`nativeProgramsGrant(settings)`). Absent or null:
   * biber is never started; a document that needs it gets one `needs: 'native-programs'`
   * diagnostic and the loop settles without it.
   */
  grant?: NativeGrant | null;
  indexStyle?: string;
  biberTimeoutMs?: number;
  /**
   * biblify.wasm (biblify.ts), which runs BibTeX's, biber's and CSL's jobs. Default: located
   * (`locateBiblify`: `TEXFORGE_BIBLIFY`, else the repository's engines/dist; development only: a
   * session passes its resources' file). null: none, so BibTeX runs as bibtex.wasm and biber as
   * the installed program.
   */
  biblify?: string | null;
  /** BuildSettings.biber: 'builtin' (default) TeXforge's own biber; 'native' the installed one (with the grant). */
  biber?: 'builtin' | 'native';
  /**
   * Which program runs BibTeX's jobs: 'biblify' (default) or 'wasm', bibtex.wasm, the route kept
   * for one release. Default: `TEXFORGE_BIBTEX=wasm` in the environment selects 'wasm'.
   */
  bibtex?: 'biblify' | 'wasm';
}

export interface SessionTools {
  tools: generation.Tool[];
  /** Why a tool is missing (no wasm build, no biber), for `doctor` and the status line. */
  notes: string[];
}

/** The biber executable of the trees' TeX Live, if any. */
export function biberProgram(trees: TreeSet): string | null {
  const bin = trees.texlive?.binDir;
  return bin ? findProgramIn(trees.host, bin, 'biber') : null;
}

/**
 * biblify.wasm for development and tests: `TEXFORGE_BIBLIFY` (a file; empty or `none`: none),
 * else engines/dist/biblify.wasm in the repository, if it is there.
 */
export function locateBiblify(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const given = env.TEXFORGE_BIBLIFY;
  if (given !== undefined) return given && given !== 'none' && fs.existsSync(given) ? given : null;
  const f = nodePath.join(texdistDir(), '..', '..', 'engines', 'dist', 'biblify.wasm');
  return fs.existsSync(f) ? f : null;
}

export function sessionTools(options: SessionToolsOptions): SessionTools {
  const mode = options.bibliography ?? 'auto';
  const wasm = options.wasm === undefined ? WasmTools.locate({ env: options.trees.env }) : options.wasm;
  const notes: string[] = [];
  const tools: generation.Tool[] = [];
  const file = options.biblify === undefined ? locateBiblify() : options.biblify;
  const runner = file ? biblifyRunner(file) : null;
  const biblify = runner?.available() ? new Biblify(runner, new BiblifyLookups(options.trees)) : null;
  if (!biblify) notes.push(file ? `biblify: ${file} or its worker is missing` : 'biblify: biblify.wasm not found');
  const bibtexRoute = options.bibtex ?? (process.env.TEXFORGE_BIBTEX === 'wasm' ? 'wasm' : 'biblify');
  if (mode === 'auto' || mode === 'biber') {
    const route = options.biber ?? 'builtin';
    const builtin = biblify !== null && route === 'builtin';
    const program = biberProgram(options.trees);
    if (builtin) {
      // TeXforge's own: nothing to say.
    } else if (!program) notes.push('biber: not available (it comes with a TeX Live installation)');
    else if (nativeProgramsUnavailable()) notes.push('biber: not run: TeXforge does not run programs installed on the computer on Windows yet');
    else if (!options.grant) notes.push('biber: not run: this project has not been allowed to run programs installed on the computer');
    tools.push(
      biberTool({
        program,
        grant: options.grant ?? null,
        binDir: options.trees.texlive?.binDir ?? null,
        mode: mode === 'biber' ? 'force' : 'auto',
        kpse: (ctx) => new Kpse(ctx, options.trees.engineCnf('biber')),
        biblify,
        route,
        ...(options.biberTimeoutMs ? { timeoutMs: options.biberTimeoutMs } : {}),
      }),
    );
  }
  if (mode === 'auto' && biblify) tools.push(cslTool({ biblify }));
  if (mode === 'auto' || mode === 'bibtex') {
    const viaBiblify = biblify !== null && (bibtexRoute === 'biblify' || !wasm?.has('bibtex'));
    if (viaBiblify) tools.push(bibtexTool({ biblify, mode: mode === 'bibtex' ? 'force' : 'auto' }));
    else if (wasm?.has('bibtex')) {
      tools.push(bibtexTool({ wasm, mode: mode === 'bibtex' ? 'force' : 'auto' }));
      notes.push(biblify ? 'bibtex: bibtex.wasm (TEXFORGE_BIBTEX=wasm)' : 'bibtex: bibtex.wasm (no biblify.wasm)');
    } else notes.push('bibtex: neither biblify.wasm nor bibtex.wasm was found');
  }
  if (wasm?.has('makeindex')) tools.push(makeindexTool({ wasm, ...(options.indexStyle ? { indexStyle: options.indexStyle } : {}) }));
  else notes.push('makeindex: makeindex.wasm not found (MPTIKZ_DIR)');
  return { tools, notes };
}

export { biberTool, bibtexTool, cslTool, makeindexTool, WasmTools };
