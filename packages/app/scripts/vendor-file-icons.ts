/**
 * Writes the side bar's file icons: `packages/app/vendor/material-icons/` (the SVGs a file or a
 * folder can be given, and the set's LICENSE) and `packages/app/src/renderer/file-icons-data.ts`
 * (which name gets which icon). Asked for by the owner (2026-12-13): the side bar's file explorer
 * uses the file type icons of the Clew project.
 *
 * The icons are Material Icon Theme's (MIT, Material Extensions,
 * https://github.com/material-extensions/vscode-material-icon-theme), as the owner's Clew
 * vendors them from his jmacs. The source here is Clew's committed output, read and never
 * written: the SVGs in `~/Source/Clew/Clew-app/vendor/material-icons/` and the table in
 * `~/Source/Clew/Clew-app/src/renderer/lib/file-icons-data.js`. The table is taken whole, Clew's
 * own five kinds included (`.jmd`, `.excalidraw.md`, `.canvas`, `.base`, `.ogg`), and TeX's kinds
 * are added below, as table entries, the way Clew adds its own. Only what the resulting table can
 * give a file or a folder is copied, with the `_light` variant of any icon that has one: a file's
 * icon by its whole name or its extension, the plain file, the plain folder open and closed, and
 * the theme's per-name folder icons (`src`, `figures`, `test`, …) open and closed.
 *
 * Run by hand after the source changes; other machines build from the committed output:
 *
 *   node packages/app/scripts/vendor-file-icons.ts
 *
 * Override the source with TEXFORGE_FILE_ICONS (the SVG folder) and TEXFORGE_FILE_ICONS_DATA
 * (the table, an ES module exporting FILE_ICONS as Clew's does).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const clew = path.join(os.homedir(), 'Source/Clew/Clew-app');
const srcDir = process.env.TEXFORGE_FILE_ICONS ?? path.join(clew, 'vendor/material-icons');
const srcData = process.env.TEXFORGE_FILE_ICONS_DATA ?? path.join(clew, 'src/renderer/lib/file-icons-data.js');
const outDir = path.join(appDir, 'vendor', 'material-icons');
const outData = path.join(appDir, 'src', 'renderer', 'file-icons-data.ts');

/*
 * TeX's kinds, by extension: lowercased, without the first dot. The lookup takes the longest
 * extension it knows, so `synctex.gz` wins over `gz` (a zip) and `run.xml` over `xml`. One line
 * per kind: change an icon here and re-run. Each must be an icon Clew vendors (the run refuses
 * otherwise). Where the theme already gives a kind a fitting icon it is repeated, so that these
 * lists are the whole story; where it gives another, the run says so.
 */

/** Sources: written by hand, typeset. */
const TEX_SOURCES: Record<string, string> = {
  tex: 'tex',
  ltx: 'tex',
  sty: 'sty',
  cls: 'sty', // the theme: tex. A class is code, as a package is.
  dtx: 'dtx',
  ins: 'doctex-installer',
  def: 'sty', // the theme: dotjs (doT.js templates)
  fd: 'font', // a font definition
  cfg: 'settings',
  clo: 'sty', // a class option file
  tikz: 'drawio', // a picture in TikZ
  pgf: 'drawio', // the theme: image
  mp: 'drawio', // MetaPost
  mf: 'font', // METAFONT
};

/** The bibliography's sources (`.bbl`, which BibTeX and biber write, is with the generated). */
const TEX_BIBLIOGRAPHY: Record<string, string> = {
  bib: 'bibliography',
  bst: 'bibtex-style',
  bbx: 'bbx',
  cbx: 'cbx',
  lbx: 'lbx',
};

/** Written by a run, not by hand: drawn dimmed (the table's `generated`). */
const TEX_GENERATED: Record<string, string> = {
  bbl: 'bibliography',
  aux: 'tex',
  toc: 'toc',
  lof: 'toc',
  lot: 'toc',
  out: 'toc', // hyperref's bookmarks, an outline
  idx: 'label',
  ind: 'toc',
  ilg: 'log',
  glo: 'label',
  gls: 'toc',
  glg: 'log',
  blg: 'log',
  bcf: 'bibliography', // biblatex's control file for biber
  'run.xml': 'xml',
  fls: 'log', // the recorder's list of files read and written
  fdb_latexmk: 'latexmk',
  synctex: 'url', // links between source and PDF
  'synctex.gz': 'url',
  nav: 'toc', // beamer
  snm: 'tex', // beamer
  vrb: 'tex', // beamer
  log: 'log',
};

/** Formats and fonts. */
const TEX_FONTS: Record<string, string> = {
  fmt: 'disc', // a dump of TeX's memory
  tfm: 'font',
  vf: 'font',
  pfb: 'font',
  otf: 'font',
  ttf: 'font',
  map: 'font', // a font map
  enc: 'font', // the theme: audio. A font encoding here.
};

/** By the whole name, lowercased. */
const TEX_FILE_NAMES: Record<string, string> = {
  '.texforge.toml': 'settings', // the project file (docs/01 §4)
  latexmkrc: 'latexmk',
  '.latexmkrc': 'latexmk',
};

interface SourceTable {
  version: string;
  file: string;
  folder: string;
  folderOpen: string;
  light: string[];
  fileNames: Record<string, string>;
  extensions: Record<string, string>;
  folderNames: Record<string, string>;
}

const { FILE_ICONS: S } = (await import(pathToFileURL(srcData).href)) as { FILE_ICONS: SourceTable };
for (const key of ['version', 'file', 'folder', 'folderOpen'] as const) {
  if (typeof S?.[key] !== 'string') throw new Error(`${srcData}: FILE_ICONS.${key} is not a string`);
}
for (const key of ['fileNames', 'extensions', 'folderNames'] as const) {
  if (typeof S[key] !== 'object' || S[key] === null) throw new Error(`${srcData}: FILE_ICONS.${key} is not a table`);
}

/** Keys as the lookup asks for them: lowercased. Two that differ only in case would hide one. */
function lowerKeys(table: Record<string, string>, what: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, icon] of Object.entries(table)) {
    const lower = key.toLowerCase();
    if (Object.hasOwn(out, lower) && out[lower] !== icon) throw new Error(`Two ${what} keys differ only in case (${lower}): ${out[lower]} and ${icon}`);
    out[lower] = icon;
  }
  return out;
}

const texExtensions = { ...TEX_SOURCES, ...TEX_BIBLIOGRAPHY, ...TEX_GENERATED, ...TEX_FONTS };
const changed: string[] = [];
for (const [key, icon] of Object.entries(texExtensions)) {
  const was = S.extensions[key];
  if (was !== undefined && was !== icon) changed.push(`.${key} ${was} → ${icon}`);
}
for (const [key, icon] of Object.entries(TEX_FILE_NAMES)) {
  const was = S.fileNames[key];
  if (was !== undefined && was !== icon) changed.push(`${key} ${was} → ${icon}`);
}
const extensions = lowerKeys({ ...S.extensions, ...texExtensions }, 'extension');
const fileNames = lowerKeys({ ...S.fileNames, ...TEX_FILE_NAMES }, 'whole-name');
const folderNames = lowerKeys(S.folderNames, 'folder-name');
const generated = Object.keys(TEX_GENERATED).sort();

const folderIcons = [...new Set(Object.values(folderNames))];
const used = new Set([
  S.file,
  S.folder,
  S.folderOpen,
  ...Object.values(extensions),
  ...Object.values(fileNames),
  ...folderIcons,
  ...folderIcons.map((icon) => `${icon}-open`),
]);

// Every icon is `<icon>.svg` (and `<icon>_light.svg`), so the URL is the name. Only .svg files
// are removed first, never the folder, so that a stale icon cannot linger.
fs.mkdirSync(outDir, { recursive: true });
for (const file of fs.readdirSync(outDir)) if (file.endsWith('.svg')) fs.unlinkSync(path.join(outDir, file));
const light: string[] = [];
let bytes = 0;
for (const icon of [...used].sort()) {
  const from = path.join(srcDir, `${icon}.svg`);
  if (!fs.existsSync(from)) throw new Error(`No SVG for the icon "${icon}" in ${srcDir}`);
  fs.copyFileSync(from, path.join(outDir, `${icon}.svg`));
  bytes += fs.statSync(from).size;
  const lightFrom = path.join(srcDir, `${icon}_light.svg`);
  if (fs.existsSync(lightFrom)) {
    fs.copyFileSync(lightFrom, path.join(outDir, `${icon}_light.svg`));
    bytes += fs.statSync(lightFrom).size;
    light.push(icon);
  }
}
fs.copyFileSync(path.join(srcDir, 'LICENSE'), path.join(outDir, 'LICENSE'));

const sortKeys = (o: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const table = {
  version: S.version,
  file: S.file,
  folder: S.folder,
  folderOpen: S.folderOpen,
  light,
  generated,
  fileNames: sortKeys(fileNames),
  extensions: sortKeys(extensions),
  folderNames: sortKeys(folderNames),
};
fs.writeFileSync(
  outData,
  `// GENERATED by packages/app/scripts/vendor-file-icons.ts: do not edit by hand.
//
// Which file gets which of Material Icon Theme ${S.version}'s icons (MIT, Material Extensions;
// packages/app/vendor/material-icons/LICENSE). Derived from the table of the owner's Clew,
// src/renderer/lib/file-icons-data.js (Copyright © 2026 J. McKenzie Alexander,
// GPL-3.0-or-later), itself generated from the theme's manifest; TeX's kinds added by the script.
//
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * \`fileNames\` by the whole name, then \`extensions\` by what follows a dot, both lowercased; a
 * folder by \`folderNames\`, its whole name lowercased, open the icon's name and \`-open\` (else
 * \`folder\` and \`folderOpen\`); \`light\` the icons with a \`_light\` variant for a light page;
 * \`generated\` the extensions of files a run writes, drawn dimmed. The SVGs are
 * packages/app/vendor/material-icons/<icon>.svg, served as file-icons/<icon>.svg.
 */
export interface FileIconTable {
  version: string;
  file: string;
  folder: string;
  folderOpen: string;
  light: string[];
  generated: string[];
  fileNames: Record<string, string>;
  extensions: Record<string, string>;
  folderNames: Record<string, string>;
}

export const FILE_ICONS: FileIconTable = ${JSON.stringify(table, null, 2)};
`,
);
console.log(
  `Wrote ${path.relative(process.cwd(), outDir)} (${used.size} icons, ${light.length} light variants, ${bytes} bytes; ` +
    `Material Icon Theme ${S.version}, from ${srcDir}) and ${path.relative(process.cwd(), outData)}`,
);
if (changed.length > 0) console.log(`TeX kinds that replace the theme's icon: ${changed.join(', ')}`);
