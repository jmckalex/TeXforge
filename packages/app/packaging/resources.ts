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
 *   tex/engine/    tfpdftex.{mjs,wasm,json}, tfluatex.{mjs,wasm,json}, tfluahbtex.{mjs,wasm,json},
 *                  tfluametatex.{mjs,wasm,json}, tf-lmtx.lua,
 *                  tfxetex.{mjs,wasm,json}                              engineDir
 *   tex/tools/     bibtex.{mjs,wasm}, makeindex.{mjs,wasm},
 *                  dvips.{mjs,wasm}, mf.{mjs,wasm}, gftopk.{mjs,wasm}   toolDir
 *                  biblify.wasm, BibTeX, biber and CSL (engines/dist,
 *                  pinned in engines/SOURCES.lock)                      biblify
 *                  chktex.{mjs,wasm}, chktexrc: ChkTeX, the editor's lint, which main
 *                  runs (main/assist/chktex-service.ts; engines/dist, pinned)
 *   tex/tools/metafont/  the Metafont base (mf.base) and what it was dumped
 *                  from (mf.ini, plain.mf, modes.mf, cp227.tcx): fonts
 *                  that exist only as Metafont source are made with them
 *                  (core host/font-maker.ts); pinned in engines/SOURCES.lock
 *   tex/ghostscript/  gs.{mjs,wasm}, Ghostscript with pdfwrite (13.6 MB),
 *                  the dvips route's PDF step                           ghostscriptDir
 *   tex/texdist/   texmf-tl2025.cnf                                     texdistData
 *   tex/xetex/     icu/icudt76l.dat, ICU's data (21 MB), which TeX
 *                  Live's xetex has compiled in and so does not ship   xetexSupport
 *   tex/tikz/      tfcapture.tex, the picture editor's capture macros
 *                  (packages/tikz/tex; docs/22 §1.3)                    tikzDir
 *   tex/licenses/  the licences of the programs above, and a README naming which is whose
 *
 * The sources are the development layout's, as core works it out (`developmentResources()`,
 * the same function and overrides the development session uses): no other way of finding them.
 *
 * Not shipped in this beta: the built-in tree (`texmf/`, 107 MB in 4803 files, 55.5 MiB
 * compressed), so the machine's TeX Live is required; and LuaTeX's and XeTeX's cache trees
 * (texmf-var/luatex, texmf-var/xetex), which live in the per-user data directory and are made for
 * the TeX Live found, at its first use.
 *
 * They stay outside the asar because the engines read the tree through the core's file system
 * and because the core imports the engines' .mjs by file URL.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { METAFONT_KIT_DIR, METAFONT_KIT_FILES } from '../../core/src/host/font-maker.ts';
import { developmentResources, ICU_DATA_FILE, TIKZ_CAPTURE_FILE } from '../../core/src/host/resources.ts';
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

/** The MCP server's launcher, in Contents/Resources/bin (packaging/bin/texforge-mcp; main/mcp-mode.ts). */
export const MCP_LAUNCHER = 'texforge-mcp';
/** Windows' launcher instead, in resources\bin (packaging/bin/texforge-mcp.cmd; package-other.ts). */
export const MCP_LAUNCHER_WIN = 'texforge-mcp.cmd';
/** The launchers' sources. */
export const mcpLauncherSource = (name: string): string => path.join(repoRoot, 'packages', 'app', 'packaging', 'bin', name);

export function stageOneResources(): StagedResource[] {
  return [
    { from: path.join(repoRoot, 'LICENSE'), to: 'LICENSE', why: "TeXforge's licence, AGPL-3.0 (docs/11 §6)" },
    { from: path.join(repoRoot, 'NOTICES'), to: 'NOTICES', why: 'third-party components and their licences (packaging/notices.ts)' },
    {
      from: path.join(electronPackageDir, 'dist', 'LICENSES.chromium.html'),
      to: 'LICENSES.chromium.html',
      why: "Chromium's and its components' licences, as Electron distributes them (named in NOTICES)",
    },
    {
      from: path.join(repoRoot, 'packages', 'app', 'packaging', 'bin', MCP_LAUNCHER),
      to: `bin/${MCP_LAUNCHER}`,
      why: "the MCP server's launcher: the app's own binary without a window, for an AI assistant (docs/23-mcp.md)",
    },
  ];
}

/** The directory under Contents/Resources that the core is pointed at. */
export const TEX_DIR = 'tex';

/**
 * ConTeXt LMTX's engine, LuaMetaTeX (docs/20-context.md): in engine/ beside the others, with the
 * Lua module of its live mode (`tf-lmtx.lua`, context-live.ts `contextLiveEngine`): without it,
 * ConTeXt is typeset in whole runs only.
 */
export const CONTEXT_ENGINE_FILES = ['tfluametatex.mjs', 'tfluametatex.wasm', 'tfluametatex.json', 'tf-lmtx.lua'] as const;
export const ENGINE_FILES = ['tfpdftex.mjs', 'tfpdftex.wasm', 'tfpdftex.json', 'tfluatex.mjs', 'tfluatex.wasm', 'tfluatex.json', 'tfluahbtex.mjs', 'tfluahbtex.wasm', 'tfluahbtex.json', 'tfxetex.mjs', 'tfxetex.wasm', 'tfxetex.json'] as const;
export const TOOL_FILES = ['bibtex.mjs', 'bibtex.wasm', 'makeindex.mjs', 'makeindex.wasm', 'dvips.mjs', 'dvips.wasm', 'mf.mjs', 'mf.wasm', 'gftopk.mjs', 'gftopk.wasm', 'mplib.mjs', 'mplib.wasm'] as const;
/**
 * In tex/tools/: biblify, which runs BibTeX's, biber's and CSL's jobs (texdist tools/biblify.ts),
 * from engines/dist as its gate installs it (engines/scripts/gate-biblify.sh), pinned by the
 * `biblify` line of engines/SOURCES.lock.
 */
export const BIBLIFY_FILE = 'biblify.wasm';

/** The sha256 engines/SOURCES.lock pins for biblify.wasm, or null. */
export function lockedBiblify(): string | null {
  for (const line of readFileSync(path.join(repoRoot, 'engines', 'SOURCES.lock'), 'utf8').split('\n')) {
    const m = /^biblify\s+([0-9a-f]{64})\s+biblify\.wasm\s*$/.exec(line);
    if (m) return m[1]!;
  }
  return null;
}
/**
 * In tex/tools/: ChkTeX, the editor's lint, which main (not the core) runs from there
 * (main/assist/chktex-service.ts `chktexDir`), from engines/dist as its gate installs it
 * (engines/scripts/gate-chktex.sh), each file pinned by a `chktex` line of engines/SOURCES.lock.
 */
export const CHKTEX_FILES = ['chktex.mjs', 'chktex.wasm', 'chktexrc'] as const;

/** The sha256 engines/SOURCES.lock pins for each of ChkTeX's files. */
export function lockedChktex(): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of readFileSync(path.join(repoRoot, 'engines', 'SOURCES.lock'), 'utf8').split('\n')) {
    const m = /^chktex\s+([0-9a-f]{64})\s+(\S+)\s*$/.exec(line);
    if (m) out.set(m[2]!, m[1]!);
  }
  return out;
}

/** ChkTeX's folder in development: TEXFORGE_CHKTEX_DIR, else engines/dist (as main's `chktexDir`). */
export function chktexSourceDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.TEXFORGE_CHKTEX_DIR || path.join(repoRoot, 'engines', 'dist');
}

/** In tex/tools/metafont/: the Metafont base and its sources (core's font-maker.ts). */
export const METAFONT_FILES = METAFONT_KIT_FILES.map((f) => `${METAFONT_KIT_DIR}/${f}`);

/**
 * The runtime files engines/SOURCES.lock pins (its `tool` lines: Metafont, GFtoPK, the
 * Metafont base and dvips), by path under the tool directory (mp-tikz-wasm's dist/), with their
 * sha256.
 */
export function lockedTools(): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of readFileSync(path.join(repoRoot, 'engines', 'SOURCES.lock'), 'utf8').split('\n')) {
    const m = /^tool\s+([0-9a-f]{64})\s+dist\/(\S+)\s*$/.exec(line);
    if (m) out.set(m[2]!, m[1]!);
  }
  return out;
}
/** In tex/ghostscript/, from mp-tikz-wasm's dist/ghostscript-pdf (core's ghostscriptDir). */
export const GHOSTSCRIPT_FILES = ['gs.mjs', 'gs.wasm'] as const;
export const TEXDIST_FILES = ['texmf-tl2025.cnf'] as const;
/** In tex/xetex/, from mp-tikz-wasm's `xetex` bundle (core's ICU_DATA_FILE). */
export const XETEX_FILES = [ICU_DATA_FILE] as const;
/** In tex/tikz/, from packages/tikz/tex (core's tikzDir): TeXforge's own, under its licence. */
export const TIKZ_FILES = [TIKZ_CAPTURE_FILE] as const;

/** Ghostscript's directory in the development layout (core's ghostscriptDir), for its licence files. */
function ghostscriptDir(): string {
  return developmentResources().ghostscriptDir ?? path.join(mptikzDir(), 'dist', 'ghostscript-pdf');
}

/** The licence texts in tex/licenses/, where each comes from, and whose it is. */
export function licenceFiles(): Array<{ name: string; from: string; covers: string }> {
  const mp = mptikzDir();
  const tl = path.join(mp, 'vendor', 'texlive-source');
  const gs = ghostscriptDir();
  return [
    { name: 'GPL-2.0.txt', from: path.join(tl, 'texk/web2c/pdftexdir/COPYINGv2'), covers: 'pdfTeX, LuaTeX, LuaHBTeX and xdvipdfmx (engine/), dvips and ChkTeX (tools/), web2c' },
    { name: 'COPYING.dvips', from: path.join(mp, 'licenses', 'COPYING.dvips'), covers: 'dvips (tools/dvips.*): the Dvips copyright' },
    { name: 'COPYING.ghostscript', from: path.join(gs, 'COPYING'), covers: 'Ghostscript (ghostscript/): the GNU AGPL v3' },
    { name: 'LICENSE.ghostscript', from: path.join(gs, 'LICENSE'), covers: "Ghostscript (ghostscript/): which parts the AGPL covers, and its fonts' exception" },
    { name: 'LGPL-2.1.txt', from: path.join(tl, 'texk/kpathsea/COPYING.LESSERv2'), covers: 'kpathsea, built into the engines and tools; TECkit (XeTeX) and Graphite2 (XeTeX, LuaHBTeX)' },
    { name: 'COPYING.xetex', from: path.join(mp, 'licenses', 'COPYING.xetex'), covers: "XeTeX (engine/tfxetex.*), SIL International's X11 licence" },
    { name: 'LICENSE.icu', from: path.join(mp, 'licenses', 'LICENSE.icu'), covers: "ICU, in XeTeX, and its data (xetex/icu/icudt76l.dat)" },
    { name: 'COPYING.harfbuzz', from: path.join(mp, 'licenses', 'COPYING.harfbuzz'), covers: 'HarfBuzz, in XeTeX and LuaHBTeX' },
    { name: 'LICENSE.luaharfbuzz', from: path.join(tl, 'texk/web2c/luatexdir/luaharfbuzz/LICENSE'), covers: 'luaharfbuzz, in LuaHBTeX (engine/tfluahbtex.*), the MIT licence' },
    { name: 'COPYING.fontconfig', from: path.join(mp, 'licenses', 'COPYING.fontconfig'), covers: 'fontconfig, in XeTeX' },
    { name: 'COPYING.expat', from: path.join(mp, 'licenses', 'COPYING.expat'), covers: "expat, in XeTeX (fontconfig's XML parser)" },
    { name: 'FTL.TXT', from: path.join(tl, 'libs/freetype2/freetype-src/docs/FTL.TXT'), covers: 'FreeType, in XeTeX' },
    { name: 'GPL-3.0.txt', from: path.join(mp, 'licenses', 'GPL-3.0.txt'), covers: "mp-tikz-wasm's build of BibTeX, makeindex and dvips, and biblify (tools/)" },
    { name: 'LGPL-3.0.txt', from: path.join(mp, 'licenses', 'LGPL-3.0.txt'), covers: "components of the engines under the LGPL-3.0, mp-tikz-wasm's build of Metafont and GFtoPK, and MetaPost's mplib (tools/mplib.*) (NOTICES)" },
    { name: 'COPYING.makeindex', from: path.join(mp, 'licenses', 'COPYING.makeindex'), covers: 'makeindex (tools/makeindex.*)' },
  ];
}

/** The README written into tex/licenses/. */
export function licenceReadme(): string {
  const lines = [
    'The programs in this directory tree (Contents/Resources/tex) and their licences.',
    '',
    'engine/    pdfTeX, LuaTeX, LuaHBTeX and XeTeX (with xdvipdfmx) with kpathsea, compiled to WebAssembly (TeXforge engines/)',
    'tools/     BibTeX, makeindex, dvips, Metafont, GFtoPK and MetaPost (mplib.*), compiled to WebAssembly (mp-tikz-wasm),',
    '           and in tools/metafont/ the Metafont base and its sources. Metafont (D. E. Knuth),',
    '           GFtoPK (T. Rokicki), plain.mf (D. E. Knuth) and modes.mf (K. Berry): their terms are in NOTICES',
    'tools/biblify.wasm  biblify, which runs BibTeX\'s, biber\'s and citeproc-lua\'s jobs, compiled to WebAssembly',
    '           (GPL-3.0-or-later; its dependencies and data, and their terms, are in NOTICES)',
    'tools/chktex.*, tools/chktexrc  ChkTeX 1.7.9, the editor\'s lint, compiled to WebAssembly, and its',
    '           global chktexrc (GPL-2.0-or-later; NOTICES, section 7d)',
    'ghostscript/  Ghostscript 10.08.0 with the pdfwrite device, compiled to WebAssembly (mp-tikz-wasm)',
    'texdist/   texmf-tl2025.cnf, TeX Live 2025\'s texmf.cnf (public domain)',
    'xetex/     icu/icudt76l.dat, the data of ICU 76 that XeTeX reads (Unicode License v3)',
    "tikz/      tfcapture.tex, TeXforge's capture macros for the picture editor (TeXforge's own, AGPL-3.0-or-later)",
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
  need(dev.engineDir, ENGINE_FILES, 'engine', 'the engines, pdfTeX, LuaTeX, LuaHBTeX and XeTeX');
  need(dev.engineDir, CONTEXT_ENGINE_FILES, 'engine', 'ConTeXt LMTX\'s engine, LuaMetaTeX');
  need(dev.toolDir, TOOL_FILES, 'tools', 'BibTeX, makeindex, dvips, Metafont, GFtoPK and MetaPost (mplib) in WebAssembly');
  need(dev.toolDir, METAFONT_FILES, 'tools', 'the Metafont base and its sources, for fonts made from Metafont');
  // Metafont's files, dvips and mplib as engines/SOURCES.lock pins them (`tool` lines).
  const locked = lockedTools();
  for (const f of [...TOOL_FILES, ...METAFONT_FILES].filter((x) => /^(mf|gftopk|dvips|mplib)\.|^metafont\//.test(x))) {
    const want = locked.get(f);
    if (!want) throw new Error(`resources: engines/SOURCES.lock pins no tools/${f} (a \`tool\` line for dist/${f})`);
    const got = createHash('sha256').update(readFileSync(path.join(dev.toolDir!, f))).digest('hex');
    if (got !== want) throw new Error(`resources: ${path.join(dev.toolDir!, f)} differs from engines/SOURCES.lock (sha256 ${got}, the lock ${want}): MPTIKZ_DIR should be a built checkout of mp-tikz-wasm's branch dvips-prepare`);
  }
  // biblify, as engines/SOURCES.lock pins it (its `biblify` line).
  const biblify = dev.biblify ?? null;
  if (!biblify || !existsSync(biblify)) throw new Error('resources: no biblify.wasm in the development layout (engines/dist/biblify.wasm, or TEXFORGE_BIBLIFY): engines/scripts/build-biblify.sh builds it and gate-biblify.sh installs it');
  const pinned = lockedBiblify();
  if (!pinned) throw new Error('resources: engines/SOURCES.lock pins no biblify.wasm (a `biblify` line)');
  const got = createHash('sha256').update(readFileSync(biblify)).digest('hex');
  if (got !== pinned) throw new Error(`resources: ${biblify} differs from engines/SOURCES.lock (sha256 ${got}, the lock ${pinned})`);
  out.push({ from: biblify, to: path.posix.join(TEX_DIR, 'tools', BIBLIFY_FILE), why: "biblify in WebAssembly: BibTeX's, biber's and CSL's jobs" });
  // ChkTeX, as engines/SOURCES.lock pins it (its `chktex` lines)
  const chktexDir = chktexSourceDir(env);
  const chktexPins = lockedChktex();
  for (const f of CHKTEX_FILES) {
    const from = path.join(chktexDir, f);
    if (!existsSync(from)) throw new Error(`resources: ${from} is missing (ChkTeX, the lint: engines/scripts/build-chktex.sh builds it and gate-chktex.sh installs it; TEXFORGE_CHKTEX_DIR names another folder)`);
    const want = chktexPins.get(f);
    if (!want) throw new Error(`resources: engines/SOURCES.lock pins no ${f} (a \`chktex\` line)`);
    const sum = createHash('sha256').update(readFileSync(from)).digest('hex');
    if (sum !== want) throw new Error(`resources: ${from} differs from engines/SOURCES.lock (sha256 ${sum}, the lock ${want})`);
    out.push({ from, to: path.posix.join(TEX_DIR, 'tools', f), why: 'ChkTeX in WebAssembly, the editor\'s lint' });
  }
  need(dev.texdistData, TEXDIST_FILES, 'texdist', "texdist's base texmf.cnf");
  need(dev.xetexSupport ?? null, XETEX_FILES, 'xetex', "ICU's data for XeTeX (mp-tikz-wasm's xetex bundle)");
  need(dev.ghostscriptDir ?? null, GHOSTSCRIPT_FILES, 'ghostscript', "Ghostscript with pdfwrite in WebAssembly, the dvips route's PDF step");
  need(dev.tikzDir ?? null, TIKZ_FILES, 'tikz', "the picture editor's capture macros (packages/tikz/tex)");
  for (const l of licenceFiles()) {
    if (!existsSync(l.from)) throw new Error(`resources: ${l.from} is missing (licence of ${l.covers})`);
    out.push({ from: l.from, to: path.posix.join(TEX_DIR, 'licenses', l.name), why: `licence: ${l.covers}` });
  }
  return out;
}
