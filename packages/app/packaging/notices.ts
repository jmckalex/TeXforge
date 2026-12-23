/**
 * Writes NOTICES at the repository root: every third-party component that ships inside
 * TeXforge.app, with its licence. Shipped in Contents/Resources beside LICENSE.
 *
 *   node packages/app/packaging/notices.ts            write NOTICES
 *   node packages/app/packaging/notices.ts --check    exit 1 if NOTICES is out of date
 *
 * Re-run after adding, removing or upgrading anything the app bundles; package.ts regenerates
 * it before every build and says so if it changed. The npm packages are not a hand-kept list:
 * they are the inputs of the app's own esbuild configurations (bin/build.ts `configs()`, built
 * in memory with a metafile), so a package is listed exactly when its code is in a bundle.
 * MIT, ISC and BSD require the copyright notice and the permission notice to travel with the
 * software, so each package's own licence file is reproduced (identical texts once, with the
 * packages that carry them).
 *
 * The TeX programs' notices are read from mp-tikz-wasm (MPTIKZ_DIR, default ../mp-tikz-wasm
 * beside the repository; read only): its NOTICE.md and licenses/, and the licence files of the
 * pinned TeX Live source in its vendor/ tree.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { developmentResources } from '../../core/src/host/resources.ts';
import { appDir, repoRoot } from './identity.ts';
import { chktexSourceDir } from './resources.ts';

/** biblify's public repository; the commit SOURCES.lock pins is on its main branch. */
const BIBLIFY_REPOSITORY = 'https://github.com/jmckalex/biblify';
const LICENCE_FILES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'LICENCE.md', 'License', 'license', 'COPYING', 'COPYING.md'];

export interface BundledPackage {
  name: string;
  version: string;
  licence: string;
  dir: string;
  bundles: string[];
  text: string | null;
}

const read = (file: string): string => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

function licenceFile(dir: string): string | null {
  for (const name of LICENCE_FILES) {
    const f = path.join(dir, name);
    if (existsSync(f) && statSync(f).isFile()) return f;
  }
  return null;
}

function spdx(pkg: Record<string, unknown>): string {
  const l = pkg.license as unknown;
  if (typeof l === 'string') return l;
  if (l && typeof l === 'object' && 'type' in l) return String((l as { type: unknown }).type);
  if (Array.isArray(pkg.licenses)) return (pkg.licenses as Array<{ type?: string }>).map((x) => x.type ?? String(x)).join(' OR ');
  return 'UNKNOWN';
}

/** The npm packages whose code is in the app's bundles, from esbuild's metafiles. */
export async function bundledPackages(): Promise<BundledPackage[]> {
  const esbuild = await import('esbuild');
  const { configs } = await import('../bin/build.ts');
  const found = new Map<string, { dir: string; bundles: Set<string> }>();
  for (const { name, options } of configs()) {
    const result = await esbuild.build({ ...options, write: false, metafile: true, sourcemap: false, logLevel: 'error' });
    for (const input of Object.keys(result.metafile.inputs)) {
      const abs = path.resolve(appDir, input);
      // The innermost node_modules/<name> or node_modules/@scope/<name>.
      const m = /^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(abs);
      if (!m) continue; // the app's own code or another workspace package: TeXforge's own
      const dir = m[1]!;
      // Workspace packages are linked into node_modules; their real path is in the repository.
      if (!dir.includes('/node_modules/@texforge/')) {
        const entry = found.get(dir) ?? { dir, bundles: new Set<string>() };
        entry.bundles.add(name);
        found.set(dir, entry);
      }
    }
  }
  const out: BundledPackage[] = [];
  for (const { dir, bundles } of found.values()) {
    const pkg = JSON.parse(read(path.join(dir, 'package.json'))) as Record<string, unknown>;
    const lf = licenceFile(dir);
    out.push({
      name: String(pkg.name),
      version: String(pkg.version),
      licence: spdx(pkg),
      dir,
      bundles: [...bundles].sort(),
      text: lf ? read(lf).trim() : null,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function mptikzDir(): string {
  const dir = process.env.MPTIKZ_DIR ?? path.resolve(repoRoot, '../mp-tikz-wasm');
  if (!existsSync(path.join(dir, 'NOTICE.md'))) {
    throw new Error(`notices: mp-tikz-wasm not found at ${dir} (set MPTIKZ_DIR); the TeX programs' notices are read from it`);
  }
  return dir;
}

function rule(title: string): string {
  return `\n${'='.repeat(78)}\n${title}\n${'='.repeat(78)}\n`;
}

function sub(title: string): string {
  return `\n${title}\n${'-'.repeat(Math.min(78, title.length))}\n`;
}

/** A block of a source file between two marker lines (inclusive of the first). */
function excerpt(file: string, from: RegExp, to: RegExp): string {
  const lines = read(file).split('\n');
  const start = lines.findIndex((l) => from.test(l));
  if (start < 0) throw new Error(`notices: ${from} not found in ${file}`);
  let end = lines.findIndex((l, i) => i > start && to.test(l));
  if (end < 0) end = lines.length;
  return lines
    .slice(start, end)
    .map((l) => l.replace(/^\s*\*\s?/, '').trimEnd())
    .join('\n')
    .trim();
}

export async function generateNotices(): Promise<string> {
  const electronDir = path.join(repoRoot, 'node_modules', 'electron');
  const electronVersion = (JSON.parse(read(path.join(electronDir, 'package.json'))) as { version: string }).version;
  const mupdfDir = path.join(repoRoot, 'node_modules', 'mupdf');
  const mupdfVersion = (JSON.parse(read(path.join(mupdfDir, 'package.json'))) as { version: string }).version;
  const ownLicence = read(path.join(repoRoot, 'LICENSE'));
  const mupdfLicence = read(path.join(mupdfDir, 'LICENSE'));
  const iconsLicence = path.join(appDir, 'vendor', 'material-icons', 'LICENSE');
  const iconData = path.join(appDir, 'src', 'renderer', 'file-icons-data.ts');
  const iconVersion = existsSync(iconData) ? (/Material Icon Theme ([\d.]+)/.exec(read(iconData))?.[1] ?? '') : '';

  const mp = mptikzDir();
  const tl = path.join(mp, 'vendor', 'texlive-source');
  const gsDir = developmentResources().ghostscriptDir ?? path.join(mp, 'dist', 'ghostscript-pdf');
  const tlFile = (rel: string): string => {
    const f = path.join(tl, rel);
    if (!existsSync(f)) throw new Error(`notices: ${f} is missing (the TeX Live source in mp-tikz-wasm's vendor/)`);
    return f;
  };
  const sourcesLock = read(path.join(repoRoot, 'engines', 'SOURCES.lock'));
  const tlTarball = /^#\s+(texlive-\S+-source\.tar\.xz)\s*\n#\s+sha256 ([0-9a-f]{64})/m.exec(sourcesLock);
  const mpCommit = /^# mp-tikz-wasm (\S+), commit ([0-9a-f]{40})/m.exec(sourcesLock);
  const mfCommit = /branch `metafont` builds them, commit ([0-9a-f]{40})/.exec(sourcesLock.replace(/\n#\s*/g, ' '));
  const dvipsCommit = /branch `dvips-prepare` builds it, commit ([0-9a-f]{40})/.exec(sourcesLock.replace(/\n#\s*/g, ' '));
  const hbCommit = /branch `luahbtex-2` builds it, commit ([0-9a-f]{40})/.exec(sourcesLock.replace(/\n#\s*/g, ' '));
  const biblifyCommit = /^biblify-src\s+[0-9a-f]{40}\s+([0-9a-f]{40})\s*$/m.exec(sourcesLock)?.[1] ?? null;
  // biblify's notice, written by its build beside the module (engines/scripts/biblify-notice.ts).
  const biblifyWasm = developmentResources().biblify ?? path.join(repoRoot, 'engines', 'dist', 'biblify.wasm');
  const biblifyNotice = path.join(path.dirname(biblifyWasm), 'biblify-notice.txt');
  if (!existsSync(biblifyNotice)) throw new Error(`notices: ${biblifyNotice} is missing (engines/scripts/build-biblify.sh writes it, gate-biblify.sh installs it)`);
  if (!biblifyCommit) throw new Error('notices: engines/SOURCES.lock has no biblify-src line');
  // LuaMetaTeX's notice, written by its build beside the module (engines/scripts/luametatex-notice.py).
  const lmtxNotice = path.join(developmentResources().engineDir, 'tfluametatex-notice.txt');
  if (!existsSync(lmtxNotice)) throw new Error(`notices: ${lmtxNotice} is missing (engines/scripts/build-luametatex.sh writes it, gate-luametatex.sh installs it)`);
  const lmtxSource = /^luametatex-src\s+([0-9a-f]{64})\s+(\S+)\s*$/m.exec(sourcesLock);
  if (!lmtxSource) throw new Error('notices: engines/SOURCES.lock has no luametatex-src line');
  // ChkTeX's notice, written by its build beside the module (engines/scripts/build-chktex.sh).
  const chktexNotice = path.join(chktexSourceDir(), 'chktex-notice.txt');
  if (!existsSync(chktexNotice)) throw new Error(`notices: ${chktexNotice} is missing (engines/scripts/build-chktex.sh writes it, gate-chktex.sh installs it)`);
  const chktexSource = /^chktex-src\s+([0-9a-f]{64})\s+(\S+)\s+(\S+)\s*$/m.exec(sourcesLock);
  if (!chktexSource) throw new Error('notices: engines/SOURCES.lock has no chktex-src line');

  const packages = await bundledPackages();
  const out: string[] = [];
  const p = (s = ''): void => void out.push(s);

  p('TeXforge: third-party notices');
  p('=============================');
  p();
  p('TeXforge is free software, distributed under the GNU Affero General Public');
  p('License, version 3 or (at your option) any later version: see LICENSE, beside');
  p('this file. It is a combined work: MuPDF, which draws the preview, is under the');
  p('AGPL, and the GPL-2.0-or-later TeX programs permit distribution under it');
  p('(docs/11-app-shell.md section 6).');
  p();
  p('This file lists every third-party component inside TeXforge.app and gives its');
  p('licence. It is generated by packages/app/packaging/notices.ts from what the');
  p('app actually bundles; do not edit it by hand.');
  p();
  p('Contents');
  p('  1. Electron');
  p('  2. Chromium, V8, Node.js and the other components inside Electron');
  p('  3. MuPDF (the preview renderer) and the libraries inside it');
  p('  4. npm packages bundled into the application');
  p('  5. File icons (Material Icon Theme) and their lookup table');
  p('  5a. Code adapted from Hermes Agent (the colour themes)');
  p('  6. Program code highlighting (Pygments, latexminted)');
  p('  7. The TeX programs (the typesetting engines and tools)');
  p('  8. Licence texts');

  p(rule(`1. Electron ${electronVersion}`));
  p('https://www.electronjs.org/   MIT licence:');
  p();
  p(read(path.join(electronDir, 'dist', 'LICENSE')).trim());

  p(rule('2. Chromium, V8, Node.js and the other components inside Electron'));
  p('Electron contains Chromium, the V8 JavaScript engine, Node.js and several');
  p('hundred libraries they use, each under its own licence (BSD, MIT, Apache-2.0,');
  p('LGPL-2.1 and others). Their notices and licence texts are the file');
  p('LICENSES.chromium.html, as Electron distributes it, which ships beside this');
  p('file (TeXforge.app/Contents/Resources/LICENSES.chromium.html). Open it in a');
  p('web browser.');

  p(rule(`3. MuPDF ${mupdfVersion} (mupdf.js, the npm package \`mupdf\`)`));
  p('Copyright (C) Artifex Software, Inc.  https://mupdf.com/');
  p('Licence: GNU Affero General Public License, version 3 or later.');
  p(
    mupdfLicence === ownLicence
      ? 'Its licence file is identical to TeXforge\'s LICENSE, beside this file.'
      : 'Its licence file is reproduced in section 8.',
  );
  p();
  p('MuPDF is in the preview\'s raster worker (renderer/raster-worker.js and');
  p('renderer/mupdf-wasm.wasm inside app.asar). Its WebAssembly build contains these');
  p('third-party libraries, distributed with MuPDF under their own licences, all');
  p('compatible with the AGPL; their full texts are in MuPDF\'s source distribution');
  p('(thirdparty/ in https://mupdf.com/releases):');
  p();
  p('  FreeType       FreeType License (FTL) or GPL-2.0. Portions of this software');
  p('                 are copyright (C) The FreeType Project (www.freetype.org).');
  p('                 All rights reserved.');
  p('  HarfBuzz       MIT ("Old MIT") licence');
  p('  jbig2dec       GNU AGPL-3.0-or-later, Artifex Software, Inc.');
  p('  libjpeg        Independent JPEG Group\'s licence. This software is based in');
  p('                 part on the work of the Independent JPEG Group.');
  p('  Little CMS     MIT licence (lcms2mt, Marti Maria Saguer)');
  p('  OpenJPEG       BSD-2-Clause');
  p('  zlib           zlib licence (Jean-loup Gailly and Mark Adler)');
  p('  Brotli         MIT licence (The Brotli Authors)');
  p('  Gumbo          Apache-2.0 (Google Inc.)');
  p('  Extract        GNU AGPL-3.0-or-later, Artifex Software, Inc.');

  p(rule('4. npm packages bundled into the application'));
  p('These packages\' code is inside the JavaScript bundles in app.asar (out/*.cjs,');
  p('out/renderer/*.js). Listed from the bundler\'s own record of its inputs.');
  p();
  const width = Math.max(...packages.map((x) => `${x.name} ${x.version}`.length)) + 2;
  for (const x of packages) {
    p(`  ${`${x.name} ${x.version}`.padEnd(width)}${x.licence.padEnd(20)}${x.bundles.join(', ')}`);
  }
  const groups = new Map<string, { text: string; names: string[] }>();
  for (const x of packages) {
    if (x.name === 'mupdf') continue; // section 3
    const text = x.text ?? `(no licence file in the package; its package.json says ${x.licence})`;
    const g = groups.get(sha(text)) ?? { text, names: [] };
    g.names.push(`${x.name} ${x.version}`);
    groups.set(sha(text), g);
  }
  for (const g of groups.values()) {
    p(sub(g.names.join(', ')));
    p(g.text);
  }

  p(rule('5. File icons (Material Icon Theme) and their lookup table'));
  p(`The side bar's file icons are Material Icon Theme${iconVersion ? ` ${iconVersion}` : ''}'s`);
  p('(https://github.com/material-extensions/vscode-material-icon-theme), in');
  p('out/renderer/file-icons/ inside app.asar, with their licence file. MIT:');
  p();
  p(existsSync(iconsLicence) ? read(iconsLicence).trim() : '(packages/app/vendor/material-icons/LICENSE is missing)');
  p();
  p('Which file gets which icon is derived from the table and lookup of Clew,');
  p('Copyright (C) 2026 J. McKenzie Alexander, GPL-3.0-or-later, whose terms the');
  p('AGPL-3.0 permits combining with (section 13 of each).');
  p('');
  p("The capital Sigma in the application's icon is the outline of that glyph in");
  p('Latin Modern Roman 10 Bold (GUST e-foundry, B. Jackowski and J. M. Nowacki),');
  p('used under the GUST Font License, which is the LaTeX Project Public License,');
  p('version 1.3c or later.');

  // main/themes/{vsix,marketplace}.ts, shared/color-theme.ts and settings/themes-model.ts say so at
  // their heads; bundling drops those comments
  p(rule('5a. Code adapted from Hermes Agent (the colour themes)'));
  p('The conversion of VS Code colour themes, the reading of .vsix packages, the');
  p('Marketplace search and the Themes part of the Settings window, all inside the');
  p('JavaScript bundles, are adapted from the desktop app of Hermes Agent');
  p('(https://github.com/NousResearch/Hermes-Agent). MIT:');
  p();
  p(read(path.join(appDir, 'vendor', 'hermes-agent', 'LICENSE')).trim());

  const codehlVendor = path.join(repoRoot, 'packages', 'codehl', 'vendor');
  const codehlFile = (name: string): string => {
    const f = path.join(codehlVendor, name);
    if (!existsSync(f)) throw new Error(`notices: ${f} is missing`);
    return read(f).trim();
  };
  p(rule('6. Program code highlighting (Pygments, latexminted)'));
  p('TeXforge colours program code (minted, the editor) with its own package,');
  p('@texforge/codehl, inside the JavaScript bundles. It contains material from two');
  p('works, translated from Python to TypeScript:');
  p();
  p('- Pygments 2.19.1 (https://pygments.org/): its colour styles and standard');
  p('  token names, as data, and its LaTeX formatter (pygments/formatters/latex.py)');
  p('  and do_insertions, ported. BSD-2-Clause:');
  p();
  p(codehlFile('pygments-LICENSE'));
  p();
  p('- latexminted 0.6.0, the program minted 3 runs, whose commands TeXforge');
  p('  answers itself: its protocol, options and messages, ported. TeXforge\'s');
  p('  version is a modified one: it runs no Python, highlights with TeXforge\'s');
  p('  tokenizer in place of Pygments\' lexers, and refuses custom lexers. The');
  p('  changes are described at the head of packages/codehl/src/minted.ts in');
  p('  TeXforge\'s source. This version is TeXforge\'s, not its author\'s: report');
  p('  a problem with it to TeXforge, not to latexminted\'s maintainer, who does');
  p('  not support it. The unmodified latexminted is on CTAN:');
  p('  https://ctan.org/pkg/latexminted. The original\'s notice:');
  p();
  p(codehlFile('latexminted-LICENSE.txt'));

  p(rule('7. The TeX programs (the typesetting engines and tools)'));
  p('TeXforge typesets with WebAssembly builds of these programs from TeX Live 2025,');
  p('with TeXforge\'s patches (engines/patches/ in TeXforge\'s source) and the glue');
  p('and build of mp-tikz-wasm. Each keeps its licence:');
  p();
  p('  pdfTeX 1.40.27       GPL-2.0-or-later (Han The Thanh and the pdfTeX team)');
  p('  LuaTeX 1.21.0        GPL-2.0-or-later (the LuaTeX team); it contains Lua 5.3');
  p('                       (MIT, below), pplib (Pawel Jackowski, permissive),');
  p('                       zziplib (LGPL-2.1-or-later or MPL-1.1), a font loader');
  p('                       derived from FontForge (BSD-3-Clause), kpathsea, and');
  p('                       MetaPost\'s mplib (public domain; its avl.c is');
  p('                       LGPL-3.0-or-later)');
  p('  LuaHBTeX 1.21.0      GPL-2.0-or-later: LuaTeX, as above, with HarfBuzz 10.2.0');
  p('                       (Old MIT, below), Graphite2 1.3.14 (LGPL-2.1-or-later,');
  p('                       or MPL or GPL-2.0-or-later at the user\'s choice) and');
  p('                       luaharfbuzz (Deepak Jois; MIT, below), from the same');
  p('                       TeX Live source, unmodified; the engine LuaLaTeX runs on');
  p('  XeTeX 0.999997       the X11 licence (SIL International, Jonathan Kew and');
  p('                       others; below); it contains ICU 76.1 (Unicode License');
  p('                       v3, below; its data, icudt76l.dat, ships beside it under');
  p('                       the same licence), HarfBuzz (Old MIT, below), Graphite2');
  p('                       (LGPL-2.1-or-later), TECkit (LGPL-2.1-or-later),');
  p('                       FreeType (the FreeType License, below), fontconfig');
  p('                       2.18.4 (MIT-style, below), expat 2.11.0 (MIT, below),');
  p('                       pplib (permissive), libpng and zlib, and kpathsea');
  p('  xdvipdfmx 20250205   GPL-2.0-or-later (the DVIPDFMx project), with libpaper');
  p('                       1.1.29 (GPL-2.0, Yves Arrouye); linked into XeTeX\'s');
  p('                       engine, which is therefore under the GPL');
  p('  kpathsea 6.4.1       LGPL-2.1-or-later (Karl Berry, Olaf Weber and others)');
  p('  the web2c library    public domain and GPL-2.0-or-later, as marked in its files');
  p('  BibTeX 0.99d         "available under the same terms as Donald Knuth\'s TeX');
  p('                       program" (Oren Patashnik)');
  p('  makeindex 2.17       the MakeIndex Distribution Notice, below (Pehong Chen,');
  p('                       Nelson Beebe and the TeX Live project)');
  p('  dvips(k) 2025.1      the Dvips copyright (Tomas Rokicki, below) and');
  p('                       GPL-2.0-or-later (Karl Berry\'s files, and writet1.c from');
  p('                       pdfTeX), with kpathsea; distributed under the GPL');
  p('  Metafont 2.71828182  Knuth\'s terms (mf.web, D. E. Knuth): "Unlimited copying');
  p('                       and redistribution of this file are permitted as long as');
  p('                       this file is not modified"; TeX Live\'s changes are in');
  p('                       web2c\'s change files. With kpathsea and the web2c library');
  p('  GFtoPK 2.4           Tomas Rokicki\'s, of Knuth and Rokicki\'s METAFONTware,');
  p('                       which states no licence of its own and which TeX Live');
  p('                       distributes on the same terms as Metafont; with kpathsea');
  p('  the Metafont base    plain.mf (D. E. Knuth\'s plain base, unchanged under its');
  p('                       name), modes.mf (Karl Berry: "not copyrighted and may be');
  p('                       used freely"), mf.ini and cp227.tcx (public domain), and');
  p('                       mf.base, dumped from them');
  p('  MetaPost 2.11        mplib (mp.w, psout.w, svgout.w, mpxout.w with dvitomp),');
  p('                       public domain (Taco Hoekwater, Luigi Scarso, John Hobby);');
  p('                       it contains avl.c (LGPL-3.0-or-later) and decNumber (the');
  p('                       ICU License, in ICU\'s licence below), so mplib.wasm is');
  p('                       distributed under the LGPL-3.0-or-later');
  p('  texmf.cnf (TeX Live 2025, as texmf-tl2025.cnf)   public domain');
  p();
  p('mp-tikz-wasm makes its builds of Metafont and GFtoPK, which contain kpathsea,');
  p('distributable under the LGPL (3.0 or later). TeXforge runs them to make the');
  p('bitmaps (PK files) and metrics (TFM files) of fonts that TeX Live has only as');
  p('Metafont source, into TeXforge\'s own data folder, as TeX Live\'s mktexpk and');
  p('mktextfm would.');
  p();
  p('TeXforge runs mp-tikz-wasm\'s mplib.wasm to draw MetaPost files in the');
  p('preview; mplib.mjs and mplib.wasm are its build, unmodified.');
  p();
  p('Where they are in the application: Contents/Resources/tex, with engine/');
  p('(tfpdftex.*, tfluatex.*, tfluahbtex.* and tfxetex.*: pdfTeX, LuaTeX, LuaHBTeX');
  p('and XeTeX with xdvipdfmx, kpathsea and web2c), tools/ (bibtex.*, makeindex.*,');
  p('dvips.*, mf.*, gftopk.* and mplib.*, and metafont/, the Metafont base and its sources;');
  p('biblify.wasm, section 7b; chktex.* and chktexrc, section 7d), ghostscript/');
  p('(gs.*: Ghostscript, section 7a), texdist/ (texmf-tl2025.cnf),');
  p('xetex/ (icu/icudt76l.dat, ICU\'s data) and licenses/ (the licence texts that');
  p('apply, with a README naming whose each is). The TeX tree itself (macros,');
  p('fonts) is not shipped: TeXforge uses the TeX Live installed on the computer.');
  p();
  p('Complete corresponding source, as the GPL and the MakeIndex notice require:');
  if (tlTarball) p(`  ${tlTarball[1]}\n    (sha256 ${tlTarball[2]}),`);
  p('  from https://tug.org/texlive/ and its mirrors;');
  if (mpCommit) p(`  mp-tikz-wasm ${mpCommit[1]}, commit ${mpCommit[2]};`);
  if (mfCommit) p(`  Metafont, GFtoPK and the Metafont base: mp-tikz-wasm\'s branch metafont,\n    commit ${mfCommit[1]};`);
  if (dvipsCommit) p(`  dvips, with its patch patches/dvips/0001, and MetaPost (mplib):\n    mp-tikz-wasm\'s branch dvips-prepare, commit ${dvipsCommit[1]};`);
  if (hbCommit) p(`  LuaHBTeX\'s build (HarfBuzz, Graphite2 and luaharfbuzz with it): mp-tikz-wasm\'s\n    branch luahbtex-2, commit ${hbCommit[1]};`);
  p('  TeXforge\'s engine patches, glue and build scripts: engines/ in TeXforge\'s');
  p('  source, which is offered under the AGPL with every copy of the application.');
  p();
  p('mp-tikz-wasm\'s notice for these programs, reproduced from its NOTICE.md (the');
  p('rows for the programs above; its other rows are components TeXforge does not');
  p('ship):');
  p();
  const notice = read(path.join(mp, 'NOTICE.md')).split('\n');
  for (const line of notice) {
    if (/^\| (pdfTeX|LuaTeX|XeTeX|xdvipdfmx|BibTeX|makeindex|dvips \(|Metafont|MetaPost|`avl\.c`|decNumber)/.test(line)) p(line);
  }
  p(sub('dvips: the Dvips copyright'));
  p(read(path.join(mp, 'licenses', 'COPYING.dvips')).trim());
  p(sub('Lua 5.3 (in LuaTeX)'));
  p(excerpt(tlFile('libs/lua53/lua53-src/src/lua.h'), /^\* Copyright \(C\) \d{4}-\d{4} Lua\.org/, /^\*{10,}\/\s*$/));
  p(sub('makeindex: MakeIndex Distribution Notice'));
  p(read(path.join(mp, 'licenses', 'COPYING.makeindex')).trim());
  p(sub('XeTeX: the X11 licence'));
  p(read(path.join(mp, 'licenses', 'COPYING.xetex')).trim());
  p(sub('ICU (in XeTeX, and its data): Unicode License v3; decNumber (in mplib): the ICU License, within it'));
  p(read(path.join(mp, 'licenses', 'LICENSE.icu')).trim());
  p(sub('HarfBuzz (in XeTeX and LuaHBTeX)'));
  p(read(path.join(mp, 'licenses', 'COPYING.harfbuzz')).trim());
  p(sub('luaharfbuzz (in LuaHBTeX)'));
  p(read(tlFile('texk/web2c/luatexdir/luaharfbuzz/LICENSE')).trim());
  p(sub('fontconfig (in XeTeX)'));
  p(read(path.join(mp, 'licenses', 'COPYING.fontconfig')).trim());
  p(sub('expat (in XeTeX)'));
  p(read(path.join(mp, 'licenses', 'COPYING.expat')).trim());
  p(sub('FreeType (in XeTeX): the FreeType License'));
  p(read(tlFile('libs/freetype2/freetype-src/docs/FTL.TXT')).trim());
  p(sub('BibTeX'));
  p(excerpt(tlFile('texk/web2c/bibtex.web'), /^% This program is copyright/, /^\s*$/).replace(/^% ?/gm, ''));

  p(rule('7a. Ghostscript (the dvips route\'s PDF step)'));
  p('Ghostscript 10.08.0, Artifex Software, built to WebAssembly with the pdfwrite');
  p('device by mp-tikz-wasm\'s Ghostscript port (its lean-pdf variant): ghostscript/');
  p('gs.mjs and gs.wasm in Contents/Resources/tex. TeXforge runs it, as a separate');
  p('program, to turn the PostScript dvips writes into PDF. GNU Affero General Public');
  p('License, version 3 or later: its COPYING is identical to TeXforge\'s LICENSE,');
  p('beside this file. Its LICENSE says which parts that covers:');
  p();
  p(read(path.join(gsDir, 'LICENSE')).trim());
  p();
  p('Its corresponding source, as mp-tikz-wasm describes it (SOURCE.md beside the');
  p('module):');
  p();
  p(read(path.join(gsDir, 'SOURCE.md')).trim());
  p();
  p('mp-tikz-wasm\'s notice for it, reproduced from its NOTICE.md:');
  p();
  for (const line of notice) if (/^\| Ghostscript with `pdfwrite`/.test(line)) p(line);

  p(rule('7b. biblify (the bibliography program)'));
  p('biblify runs BibTeX\'s, biber\'s and citeproc-lua\'s jobs (bibtex 0.99d, bibtexu,');
  p('bibtex8, biber 2.21 and citeproc-lua 0.8.2, rewritten in Rust): tools/biblify.wasm');
  p('in Contents/Resources/tex. TeXforge runs every bibliography with it, unless a');
  p('project chooses the biber installed with TeX Live.');
  p();
  p('Copyright (C) 2026 J. McKenzie Alexander. GNU General Public License, version 3');
  p('or (at your option) any later version; its text is in section 8. The AGPL-3.0,');
  p('TeXforge\'s licence, permits combining it with work under the GPL-3.0 (section 13');
  p('of each), as for the file icons\' table (section 5).');
  p();
  p('Its corresponding source: biblify at commit');
  p(`  ${biblifyCommit},`);
  p(`  ${BIBLIFY_REPOSITORY},`);
  p('with TeXforge\'s patches and build (engines/patches/biblify/ and');
  p('engines/scripts/build-biblify.sh in TeXforge\'s source, pinned in');
  p('engines/SOURCES.lock). One of the patches changes what the BibTeX modes print');
  p('first: their logs and terminal output begin "This is biblify, compatible with');
  p('BibTeX 0.99d" (bibtexu and bibtex8 likewise), naming biblify, not BibTeX.');
  p();
  p('Its build leaves out the CSL styles and locales (CC BY-SA 3.0) that biblify can');
  p('compile in: TeXforge reads them from the citation-style-language package of the');
  p('TeX Live installed on the computer, and ships none.');
  p();
  p('biblify\'s notice for this module, as its build writes it (biblify-notice.txt):');
  p('its copyright, the third-party material compiled into it with its terms, and the');
  p('Rust crates compiled into it with their licence texts.');
  p();
  p(read(biblifyNotice).trim());

  p(rule('7c. LuaMetaTeX (ConTeXt LMTX\'s engine)'));
  p('LuaMetaTeX, the engine of ConTeXt LMTX (Hans Hagen, Taco Hoekwater, Wolfgang');
  p('Schuster and the ConTeXt development team), built for WebAssembly with');
  p('TeXforge\'s engine glue: engine/tfluametatex.mjs and tfluametatex.wasm in');
  p('Contents/Resources/tex, and TeXforge\'s Lua module for its live mode,');
  p('engine/tf-lmtx.lua (TeXforge\'s own, under TeXforge\'s licence). TeXforge');
  p('typesets ConTeXt documents with it, with the ConTeXt of the TeX Live');
  p('installed on the computer; no ConTeXt macros or fonts are shipped. GNU General');
  p('Public License, version 2 or later (its text is in section 8); the libraries');
  p('linked into it keep their own terms, below.');
  p();
  p('Its corresponding source: the LuaMetaTeX source TeX Live 2025 distributes,');
  p(`  ${lmtxSource[2]}`);
  p(`    (sha256 ${lmtxSource[1]}),`);
  p('in TeX Live and on CTAN (https://ctan.org/pkg/context), with TeXforge\'s glue and');
  p('build (engines/src/ and engines/scripts/build-luametatex.sh in TeXforge\'s');
  p('source, pinned in engines/SOURCES.lock).');
  p();
  p('The notice its build writes (tfluametatex-notice.txt): LuaMetaTeX\'s licence, and');
  p('each library linked into it with its terms as its source carries them.');
  p();
  p(read(lmtxNotice).trim());

  p(rule('7d. ChkTeX (the editor\'s lint)'));
  p('ChkTeX 1.7.9 (Jens T. Berger Thielemann; maintained by Ivan Andrus), which finds');
  p('typographic errors in LaTeX, compiled to WebAssembly: tools/chktex.mjs and');
  p('chktex.wasm in Contents/Resources/tex, with tools/chktexrc, its global settings');
  p('file made from its chktexrc.in. TeXforge runs it on the TeX file shown in the');
  p('editor and marks what it finds. GNU General Public License, version 2 or (at');
  p('your option) any later version; its text is in section 8.');
  p();
  p('Its corresponding source: ChkTeX\'s release');
  p(`  ${chktexSource[2]}`);
  p(`    (sha256 ${chktexSource[1]}),`);
  p(`  ${chktexSource[3]},`);
  p('compiled unchanged, with TeXforge\'s config.h and build (engines/src/chktex/ and');
  p('engines/scripts/build-chktex.sh in TeXforge\'s source, pinned in');
  p('engines/SOURCES.lock). TeX Live 2025 carries the same source (texk/chktex).');
  p();
  p('The notice its build writes (chktex-notice.txt):');
  p();
  p(read(chktexNotice).trim());

  p(rule('8. Licence texts'));
  p(sub('GNU General Public License, version 2 (pdfTeX, LuaTeX, xdvipdfmx, libpaper, the web2c library, ChkTeX)'));
  p('From the TeX Live source, texk/web2c/pdftexdir/COPYINGv2:');
  p();
  p(read(tlFile('texk/web2c/pdftexdir/COPYINGv2')).trim());
  p(sub('GNU Lesser General Public License, version 2.1 (kpathsea, TECkit, Graphite2)'));
  p('From the TeX Live source, texk/kpathsea/COPYING.LESSERv2:');
  p();
  p(read(tlFile('texk/kpathsea/COPYING.LESSERv2')).trim());
  p(sub('GNU Lesser General Public License, version 3 (mplib\'s avl.c)'));
  p('From mp-tikz-wasm, licenses/LGPL-3.0.txt:');
  p();
  p(read(path.join(mp, 'licenses', 'LGPL-3.0.txt')).trim());
  p(sub('GNU General Public License, version 3 (biblify; referred to by the LGPL-3.0)'));
  p('From mp-tikz-wasm, licenses/GPL-3.0.txt:');
  p();
  p(read(path.join(mp, 'licenses', 'GPL-3.0.txt')).trim());
  if (mupdfLicence !== ownLicence) {
    p(sub('MuPDF\'s licence file'));
    p(mupdfLicence.trim());
  }
  p(sub('GNU Affero General Public License, version 3 (TeXforge, MuPDF, jbig2dec, Extract, Ghostscript)'));
  p('The file LICENSE beside this one.');
  p();
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
}

export const noticesFile = path.join(repoRoot, 'NOTICES');

/** Write NOTICES if it differs; returns whether it changed. */
export async function updateNotices(): Promise<boolean> {
  const text = await generateNotices();
  const old = existsSync(noticesFile) ? readFileSync(noticesFile, 'utf8') : null;
  if (old === text) return false;
  writeFileSync(noticesFile, text);
  return true;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.includes('--check')) {
    const text = await generateNotices();
    const old = existsSync(noticesFile) ? readFileSync(noticesFile, 'utf8') : null;
    if (old !== text) {
      console.error('NOTICES is out of date: node packages/app/packaging/notices.ts');
      process.exit(1);
    }
    console.log('NOTICES is up to date');
  } else {
    const changed = await updateNotices();
    const lines = readFileSync(noticesFile, 'utf8').split('\n').length;
    console.log(`${changed ? 'wrote' : 'unchanged:'} ${path.relative(process.cwd(), noticesFile)} (${lines} lines)`);
  }
}
