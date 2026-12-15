/**
 * The side bar's file icons (src/renderer/file-icons.ts): which of Material Icon Theme's icons a
 * file's or a folder's name gets, that every one the table can give is in vendor/material-icons/
 * and nothing else is, and that every kind of file a TeX project holds has an icon of its own.
 * The first part is ported from the owner's Clew, tests/file-icons.test.js (GPL-3.0-or-later),
 * whose table TeXforge's is (scripts/vendor-file-icons.ts).
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { copyFileIcons } from '../bin/copy-file-icons.ts';
import { kindOf } from '../src/main/files.ts';
import { FILE_ICONS } from '../src/renderer/file-icons-data.ts';
import { fileIconName, fileIconUrl, folderIconName, isGeneratedFile } from '../src/renderer/file-icons.ts';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const iconDir = path.join(appDir, 'vendor', 'material-icons');
/** A URL file-icons.ts gives, as a path in the vendored folder (the build copies it whole). */
const vendored = (url: string): string => path.join(iconDir, url.replace(/^file-icons\//, ''));

describe('the lookup, as Clew has it', () => {
  test('a file gets its icon by its whole name, else its longest known extension, else the plain file', () => {
    const cases: Record<string, string> = {
      'Week 3 discussion notes.md': 'markdown',
      'Chapter.JMD': 'markdown',
      'Sketch.excalidraw.md': 'excalidraw', // a drawing before it is markdown
      'Sketch.excalidraw': 'excalidraw',
      'Board.canvas': 'drawio',
      'Reading list.base': 'database',
      'ph426-week-7-handout.pdf': 'pdf',
      'Essay.docx': 'word',
      'Essay.odt': 'word',
      'Marks.xlsx': 'table',
      'Slides.pptx': 'powerpoint',
      'seminar-plan.tex': 'tex',
      'references.bib': 'bibliography',
      'index.php': 'php',
      'Week 3 discussion notes.html': 'html',
      'Photo.JPG': 'image',
      'diagram.svg': 'svg',
      'site.tar.gz': 'zip',
      'README.md': 'readme', // the theme's whole-name table wins
      Makefile: 'makefile',
      'CLAUDE.md': 'claude', // the theme's mixed-case keys, matched lowercased
      CNAME: 'http',
      Caddyfile: 'caddy',
      'grammar.tmLanguage': 'xml',
      'notes.xyzzy': 'file',
      'LICENCE-ish': 'file',
      '': 'file',
    };
    for (const [name, want] of Object.entries(cases)) expect(fileIconName(name), name).toBe(want);
    expect(fileIconName(undefined)).toBe('file');
    // Inherited keys are not names: a file called "constructor" is a file.
    expect(fileIconName('constructor')).toBe('file');
    expect(fileIconName('x.__proto__')).toBe('file');
  });

  test('every key in the table is lowercase, as the lookup asks for it', () => {
    for (const table of ['fileNames', 'extensions', 'folderNames'] as const) {
      const mixed = Object.keys(FILE_ICONS[table]).filter((key) => key !== key.toLowerCase());
      expect(mixed, `${table}: a key the lowercased name never matches`).toEqual([]);
    }
  });

  test('a folder gets the icon the theme gives its name, open or closed, else the plain folder', () => {
    const cases: Record<string, string> = {
      src: 'folder-src',
      SRC: 'folder-src', // case ignored
      test: 'folder-test',
      tests: 'folder-test',
      images: 'folder-images',
      figures: 'folder-images',
      Pictures: 'folder-images',
      docs: 'folder-docs',
      Attachments: 'folder-attachment',
      'META-INF': 'folder-config', // a key the theme writes in capitals
      jinja: 'folder-jinja',
    };
    for (const [name, want] of Object.entries(cases)) {
      expect(folderIconName(name, false), name).toBe(want);
      expect(folderIconName(name, true), `${name}, open`).toBe(`${want}-open`);
    }
    for (const name of ['Week 3', 'chapters', 'Plain', '', undefined, 'constructor', '__proto__']) {
      expect(folderIconName(name, false), String(name)).toBe('folder');
      expect(folderIconName(name, true), `${name}, open`).toBe('folder-open');
    }
    expect(fileIconName('graphics'), 'a folder name is never looked up as a file').toBe('file');
    expect(fileIconName('src'), 'nor a file name as a folder').toBe('file');
  });

  test("a light page takes an icon's light variant where the set has one", () => {
    const withLight = FILE_ICONS.light[0];
    expect(withLight, 'the set has light variants').toBeTruthy();
    expect(fileIconUrl(withLight!, 'light')).toBe(`file-icons/${withLight}_light.svg`);
    expect(fileIconUrl(withLight!, 'dark')).toBe(`file-icons/${withLight}.svg`);
    expect(fileIconUrl('markdown', 'light')).toBe('file-icons/markdown.svg');
    expect(fileIconUrl('markdown')).toBe('file-icons/markdown.svg');
    // A named folder's too, open and closed.
    expect(fileIconUrl(folderIconName('jinja', false), 'light')).toBe('file-icons/folder-jinja_light.svg');
    expect(fileIconUrl(folderIconName('jinja', true), 'light')).toBe('file-icons/folder-jinja-open_light.svg');
    expect(fileIconUrl(folderIconName('jinja', true), 'dark')).toBe('file-icons/folder-jinja-open.svg');
    expect(fileIconUrl(folderIconName('src', false), 'light')).toBe('file-icons/folder-src.svg');
  });

  test('every icon the table can give is vendored, and nothing else is', () => {
    const folders = Object.values(FILE_ICONS.folderNames);
    const given = new Set([
      FILE_ICONS.file,
      FILE_ICONS.folder,
      FILE_ICONS.folderOpen,
      ...Object.values(FILE_ICONS.extensions),
      ...Object.values(FILE_ICONS.fileNames),
      ...folders,
      ...folders.map((icon) => `${icon}-open`),
    ]);
    const want = new Set<string>();
    for (const icon of given) {
      want.add(`${icon}.svg`);
      if (FILE_ICONS.light.includes(icon)) want.add(`${icon}_light.svg`);
    }
    for (const icon of FILE_ICONS.light) expect(given.has(icon), `light variant of an icon never given: ${icon}`).toBe(true);
    const have = new Set(readdirSync(iconDir).filter((f) => f.endsWith('.svg')));
    expect([...want].filter((f) => !have.has(f)), 'missing from vendor/material-icons').toEqual([]);
    expect([...have].filter((f) => !want.has(f)), 'vendored and never given').toEqual([]);
    for (const file of have) expect(readFileSync(path.join(iconDir, file), 'utf8'), file).toMatch(/^\s*<svg\b[^>]*\bviewBox="/);
    expect(readFileSync(path.join(iconDir, 'LICENSE'), 'utf8')).toMatch(/MIT License/);
  });

  test('every kind of file the side bar lists has an icon of its own', () => {
    // The kinds of src/main/files.ts (kindOf) and a sample of each.
    const samples = ['png', 'jpg', 'jpeg', 'gif', 'svg', 'eps', 'webp', 'pdf', 'tex', 'bib', 'toml', 'txt', 'md', 'json', 'yaml', 'lua', 'csv'].map(
      (ext) => `Sample.${ext}`,
    );
    for (const name of samples) {
      const icon = fileIconName(name);
      expect(icon, `${name} is drawn as a plain file`).not.toBe(FILE_ICONS.file);
      if (kindOf(name) === 'image') expect(['image', 'svg'], `${name}: ${icon}`).toContain(icon);
      if (kindOf(name) === 'pdf') expect(icon, name).toBe('pdf');
    }
  });

  test("the side bar asks for a folder's icon by the folder's own name", () => {
    // The lookup is pure; what it is given is the side bar's (a DOM component, measured by
    // test/smoke/file-icons.e2e.ts). Held here so that a call that dropped the name, every
    // folder the plain one again, fails a unit test.
    const sidebar = readFileSync(path.join(appDir, 'src', 'renderer', 'sidebar.ts'), 'utf8');
    const calls = [...sidebar.matchAll(/\bfolderIconName\(([^)]*)\)/g)].map((m) => m[1]!.split(',').map((a) => a.trim()));
    expect(calls, "one call, with the row's name").toEqual([['row.name', 'row.open']]);
    expect(sidebar).toMatch(/fileIconName\(row\.name\)/);
    expect(sidebar).toMatch(/isGeneratedFile\(row\.name\)/);
  });
});

/** TeX's kinds, as the owner's brief lists them (2026-12-13). */
const TEX = {
  sources: ['tex', 'ltx', 'sty', 'cls', 'dtx', 'ins', 'def', 'fd', 'cfg', 'clo', 'tikz', 'pgf', 'mp', 'mf'],
  bibliography: ['bib', 'bst', 'bbx', 'cbx', 'lbx', 'bbl'],
  generated: [
    'aux', 'toc', 'lof', 'lot', 'out', 'idx', 'ind', 'ilg', 'glo', 'gls', 'glg', 'blg', 'bcf', 'run.xml', 'fls', 'fdb_latexmk', 'synctex',
    'synctex.gz', 'nav', 'snm', 'vrb', 'log',
  ],
  fonts: ['fmt', 'tfm', 'vf', 'pfb', 'otf', 'ttf', 'map', 'enc'],
};
const TEX_NAMES = ['.texforge.toml', 'latexmkrc'];
const allTexNames = [...Object.values(TEX).flat().map((ext) => `main.${ext}`), ...TEX_NAMES];

describe("TeX's kinds", () => {
  test('every one resolves to an icon of its own, vendored, in both themes', () => {
    for (const name of allTexNames) {
      const icon = fileIconName(name);
      expect(icon, `${name} is drawn as a plain file`).not.toBe(FILE_ICONS.file);
      for (const theme of ['light', 'dark'] as const) expect(existsSync(vendored(fileIconUrl(icon, theme))), `${name} → ${icon} (${theme})`).toBe(true);
      // Case is ignored, as for every other name.
      expect(fileIconName(name.toUpperCase()), name.toUpperCase()).toBe(icon);
    }
  });

  test('the longest extension wins, and the project file goes by its whole name', () => {
    expect(fileIconName('main.synctex.gz')).toBe(fileIconName('main.synctex'));
    expect(fileIconName('main.synctex.gz')).not.toBe(fileIconName('archive.gz'));
    expect(fileIconName('main.run.xml')).toBe('xml');
    expect(fileIconName('.texforge.toml')).not.toBe(fileIconName('other.toml'));
    expect(fileIconName('latexmkrc')).toBe('latexmk');
    expect(fileIconName('.latexmkrc')).toBe('latexmk');
    // The theme's icons for other uses of these extensions are replaced.
    expect(fileIconName('t1enc.def')).not.toBe('dotjs');
    expect(fileIconName('t1.enc')).not.toBe('audio');
  });

  test('what a run writes is dimmed; what is written by hand is not', () => {
    for (const ext of [...TEX.generated, 'bbl']) expect(isGeneratedFile(`main.${ext}`), ext).toBe(true);
    for (const ext of [...TEX.sources, ...TEX.bibliography.filter((e) => e !== 'bbl'), ...TEX.fonts]) {
      expect(isGeneratedFile(`main.${ext}`), ext).toBe(false);
    }
    for (const name of [...TEX_NAMES, 'figure.pdf', 'photo.png', 'data.xml', 'archive.gz', 'notes', '']) expect(isGeneratedFile(name), name).toBe(false);
    expect(isGeneratedFile('MAIN.LOG')).toBe(true);
    // Every generated extension is in the table, so it can be found at all.
    for (const ext of FILE_ICONS.generated) expect(Object.hasOwn(FILE_ICONS.extensions, ext), ext).toBe(true);
  });

  test('every entry of the table resolves to a vendored file, in both themes', () => {
    const icons = new Set([
      FILE_ICONS.file,
      FILE_ICONS.folder,
      FILE_ICONS.folderOpen,
      ...Object.values(FILE_ICONS.fileNames),
      ...Object.values(FILE_ICONS.extensions),
    ]);
    for (const name of Object.keys(FILE_ICONS.folderNames)) {
      icons.add(folderIconName(name, false));
      icons.add(folderIconName(name, true));
    }
    const missing = [...icons].flatMap((icon) => (['light', 'dark'] as const).map((t) => fileIconUrl(icon, t))).filter((url) => !existsSync(vendored(url)));
    expect(missing).toEqual([]);
  });
});

describe('the build', () => {
  test('copies every icon and the LICENSE into the renderer bundle, where the lookup asks', async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), 'texforge-icons-copy-'));
    try {
      const n = await copyFileIcons(out);
      const copied = await readdir(path.join(out, 'file-icons'));
      const source = readdirSync(iconDir).filter((f) => f.endsWith('.svg') || f === 'LICENSE');
      expect(n).toBe(source.length);
      expect(copied.sort()).toEqual(source.sort());
      expect(copied).toContain('LICENSE');
      expect(existsSync(path.join(out, fileIconUrl(fileIconName('main.tex'), 'light')))).toBe(true);
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });
});
