/**
 * The files that ship in Contents/Resources beside app.asar, outside the archive. Staged into
 * dist-app/stage/resources by stage.ts and copied whole by electron-builder (`extraResources`).
 *
 * Stage 1: LICENSE, NOTICES, LICENSES.chromium.html.
 *
 * Stage 2: what the core typesets with, under `tex/`, in the layout of core's `resourcesIn()`
 * (packages/core/src/host/resources.ts). The main process points the core at it, from
 * `process.resourcesPath` only (src/main/packaged-resources.ts):
 *
 *   tex/engine/    tfpdftex.{mjs,wasm,json}, tfluatex.{mjs,wasm,json}   engineDir
 *   tex/tools/     bibtex.{mjs,wasm}, makeindex.{mjs,wasm}              toolDir
 *   tex/texdist/   texmf-tl2025.cnf                                     texdistData
 *   tex/licenses/  the licences of the programs above, and a README naming which is whose
 *
 * The sources are the development layout's, as core works it out (`developmentResources()`,
 * the same function and overrides the development session uses): no other way of finding them.
 *
 * Not shipped in this beta: the built-in tree (`texmf/`, 107 MB in 4803 files, 55.5 MiB
 * compressed), so the machine's TeX Live is required; and LuaTeX's cache tree (luatex-var/),
 * which lives in the per-user data directory.
 *
 * They stay outside the asar because the engines read the tree through the core's file system
 * and because the core imports the engines' .mjs by file URL.
 */

import { existsSync } from 'node:fs';
import path from 'node:path';

import { developmentResources } from '../../core/src/host/resources.ts';
import { electronPackageDir, repoRoot } from './identity.ts';
import { mptikzDir } from './notices.ts';

export interface StagedResource {
  /** Absolute source path (a file, or a directory copied whole). */
  from: string;
  /** Path under Contents/Resources. */
  to: string;
  /** Why it ships. */
  why: string;
}

export function stageOneResources(): StagedResource[] {
  return [
    { from: path.join(repoRoot, 'LICENSE'), to: 'LICENSE', why: "TeXforge's licence, AGPL-3.0 (docs/11 §6)" },
    { from: path.join(repoRoot, 'NOTICES'), to: 'NOTICES', why: 'third-party components and their licences (packaging/notices.ts)' },
    {
      from: path.join(electronPackageDir, 'dist', 'LICENSES.chromium.html'),
      to: 'LICENSES.chromium.html',
      why: "Chromium's and its components' licences, as Electron distributes them (named in NOTICES)",
    },
  ];
}

/** The directory under Contents/Resources that the core is pointed at. */
export const TEX_DIR = 'tex';

export const ENGINE_FILES = ['tfpdftex.mjs', 'tfpdftex.wasm', 'tfpdftex.json', 'tfluatex.mjs', 'tfluatex.wasm', 'tfluatex.json'] as const;
export const TOOL_FILES = ['bibtex.mjs', 'bibtex.wasm', 'makeindex.mjs', 'makeindex.wasm'] as const;
export const TEXDIST_FILES = ['texmf-tl2025.cnf'] as const;

/** The licence texts in tex/licenses/, where each comes from, and whose it is. */
export function licenceFiles(): Array<{ name: string; from: string; covers: string }> {
  const mp = mptikzDir();
  const tl = path.join(mp, 'vendor', 'texlive-source');
  return [
    { name: 'GPL-2.0.txt', from: path.join(tl, 'texk/web2c/pdftexdir/COPYINGv2'), covers: 'pdfTeX and LuaTeX (engine/), web2c' },
    { name: 'LGPL-2.1.txt', from: path.join(tl, 'texk/kpathsea/COPYING.LESSERv2'), covers: 'kpathsea, built into both engines' },
    { name: 'GPL-3.0.txt', from: path.join(mp, 'licenses', 'GPL-3.0.txt'), covers: "mp-tikz-wasm's build of BibTeX and makeindex (tools/)" },
    { name: 'LGPL-3.0.txt', from: path.join(mp, 'licenses', 'LGPL-3.0.txt'), covers: 'components of the engines under the LGPL-3.0 (NOTICES)' },
    { name: 'COPYING.makeindex', from: path.join(mp, 'licenses', 'COPYING.makeindex'), covers: 'makeindex (tools/makeindex.*)' },
  ];
}

/** The README written into tex/licenses/. */
export function licenceReadme(): string {
  const lines = [
    'The programs in this directory tree (Contents/Resources/tex) and their licences.',
    '',
    'engine/    pdfTeX and LuaTeX with kpathsea, compiled to WebAssembly (TeXforge engines/)',
    'tools/     BibTeX and makeindex, compiled to WebAssembly (mp-tikz-wasm)',
    'texdist/   texmf-tl2025.cnf, TeX Live 2025\'s texmf.cnf (public domain)',
    '',
    ...licenceFiles().map((l) => `licenses/${l.name.padEnd(18)} ${l.covers}`),
    '',
    'The complete notices, with the sources of each program and how to obtain them,',
    'are in NOTICES, in Contents/Resources beside this directory.',
  ];
  return `${lines.join('\n')}\n`;
}

export function texResources(env: Readonly<Record<string, string | undefined>> = process.env): StagedResource[] {
  const dev = developmentResources(env);
  const out: StagedResource[] = [];
  const need = (dir: string | null, files: readonly string[], to: string, what: string): void => {
    if (!dir) throw new Error(`resources: no ${what} in the development layout (core's developmentResources)`);
    for (const f of files) {
      const from = path.join(dir, f);
      if (!existsSync(from)) throw new Error(`resources: ${from} is missing (${what})`);
      out.push({ from, to: path.posix.join(TEX_DIR, to, f), why: what });
    }
  };
  need(dev.engineDir, ENGINE_FILES, 'engine', 'the engines, pdfTeX and LuaTeX');
  need(dev.toolDir, TOOL_FILES, 'tools', 'BibTeX and makeindex in WebAssembly');
  need(dev.texdistData, TEXDIST_FILES, 'texdist', "texdist's base texmf.cnf");
  for (const l of licenceFiles()) {
    if (!existsSync(l.from)) throw new Error(`resources: ${l.from} is missing (licence of ${l.covers})`);
    out.push({ from: l.from, to: path.posix.join(TEX_DIR, 'licenses', l.name), why: `licence: ${l.covers}` });
  }
  return out;
}
