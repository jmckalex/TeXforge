// A document's own engine: `.texforge.toml`'s `[engines]` table, keyed by the document's path.
// Parsing (bad values and paths), the choice of engine at every level, the TOML editor on quoted
// keys, Project Settings' rows, and the keys following a rename.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ADD_FILE_ENGINE, FILE_ENGINE, projectForm, projectSet, ROW_PER_DOCUMENT } from '../src/main/project-form.ts';
import { askedEnginesOf, moveEngineKeys, parseProjectToml } from '../src/main/project-settings.ts';
import { defaultUserSettings } from '../src/main/settings.ts';
import { renameTomlKey, setTomlValue, TomlEditRefused } from '../src/main/toml-edit.ts';
import { engineFor, engineForFile, engineKey, fileEngine, texFacts } from '../src/shared/standalone.ts';
import type { FormField } from '../src/shared/settings-window-api.ts';

const CONTENT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/help/content');
const info = { main: 'thesis.tex', build: { shellEscape: 'restricted' as const, bibliography: 'auto' as const, date: 'today' as const, nativePrograms: false, outside: 'any' as const } };
const user = defaultUserSettings();
const fields = (text: string | null, documents: string[], added?: string[]): FormField[] =>
  projectForm({ text, documents, info, user, ...(added ? { added } : {}) }).model.sections.find((s) => s.id === 'project')!.fields;
const ok = (r: ReturnType<typeof projectSet>): string | null => {
  if (!r.ok) throw new Error(r.message);
  return r.text;
};

describe('[engines] in .texforge.toml', () => {
  it('reads quoted paths, ./ taken out, beside [project] engine', () => {
    const { settings, warnings } = parseProjectToml(`
[project]
engine = "pdflatex"

[engines]
"slides.tex" = "lualatex"            # the talk
"./figures//plot.tex" = 'latex'
'Notes Ünïcode.ltx' = "xelatex"
`);
    expect(warnings).toEqual([]);
    expect(settings.engines).toEqual({ 'slides.tex': 'lualatex', 'figures/plot.tex': 'latex', 'Notes Ünïcode.ltx': 'xelatex' });
    expect(askedEnginesOf(settings)).toEqual({ project: 'pdflatex', files: settings.engines });
    expect(askedEnginesOf(parseProjectToml('').settings)).toEqual({ files: {} });
  });

  it('ignores, with a warning each, a bad value, a path that is not a document’s, an unquoted name and a second key for one document', () => {
    const { settings, warnings } = parseProjectToml(`
[engines]
"a.tex" = "optex"
"b.tex" = 3
"/abs/c.tex" = "lualatex"
"../up.tex" = "lualatex"
"sub\\\\d.tex" = "lualatex"
"refs.bib" = "lualatex"
"" = "lualatex"
"./" = "lualatex"
slides.tex = "lualatex"
"e.tex" = "lualatex"
"./E.tex" = "pdflatex"
`);
    expect(settings.engines).toEqual({ 'e.tex': 'lualatex' });
    expect(warnings).toHaveLength(10);
    expect(warnings.every((w) => w.startsWith('.texforge.toml: [engines] ') && w.endsWith('; ignored'))).toBe(true);
    expect(warnings.join('\n')).toMatch(/"a\.tex" = "optex" is not valid \(expected pdflatex \| lualatex/);
    expect(warnings.join('\n')).toMatch(/"\/abs\/c\.tex" is not a path from the project’s folder/);
    expect(warnings.join('\n')).toMatch(/"\.\.\/up\.tex" has “\.\.”/);
    expect(warnings.join('\n')).toMatch(/has a “\\”: write the path with “\/”/);
    expect(warnings.join('\n')).toMatch(/"refs\.bib" is not a \.tex file/);
    expect(warnings.join('\n')).toMatch(/slides\.tex: a file name with a dot is written in quotes, as "slides\.tex" = "lualatex"/);
    expect(warnings.join('\n')).toMatch(/"\.\/E\.tex" names the same document as "e\.tex"/);
    // not a table at all
    expect(parseProjectToml('engines = "lualatex"\n').warnings).toEqual(['.texforge.toml: engines = "lualatex" is not valid (expected a table of documents and their engines); ignored']);
    // and nothing in it reaches the build settings or grants anything
    const odd = parseProjectToml('[engines]\n"native-programs.tex" = "lualatex"\n');
    expect(odd.settings.build).toEqual(parseProjectToml('').settings.build);
  });

  it('engineKey normalises and refuses', () => {
    expect(engineKey('./a/./b//c.tex')).toEqual({ ok: true, file: 'a/b/c.tex' });
    expect(engineKey('C:/x.tex').ok).toBe(false);
    expect(engineKey('~/x.tex').ok).toBe(false);
    expect(engineKey('x.TEX')).toEqual({ ok: true, file: 'x.TEX' });
  });
});

describe('the engine of a document, strongest first', () => {
  const doc = (head: string, preamble = ''): ReturnType<typeof texFacts> => texFacts(`${head}\\documentclass{article}\n${preamble}\\begin{document}\nHi.\n\\end{document}\n`);
  const all = doc('% !TeX program = xelatex\n', '\\usepackage{fontspec}\n');

  it('1. its own [engines] entry, 2. [project] engine, 3. % !TeX program, 4. what the preamble needs, 5. the default', () => {
    expect(engineFor(all, 'pdflatex', 'latex')).toEqual({ engine: 'latex', source: 'toml-file', unsupported: null });
    expect(engineFor(all, 'pdflatex', undefined)).toEqual({ engine: 'pdflatex', source: 'toml', unsupported: null });
    expect(engineFor(all, undefined, undefined)).toEqual({ engine: 'xelatex', source: 'magic', unsupported: null });
    expect(engineFor(doc('', '\\usepackage{fontspec}\n'), undefined)).toMatchObject({ engine: 'lualatex', source: 'package', found: 'fontspec' });
    expect(engineFor(doc('', '\\usepackage{pstricks}\n'), undefined)).toMatchObject({ engine: 'latex', source: 'pstricks' });
    expect(engineFor(texFacts('Hi.\n\\bye\n'), undefined)).toMatchObject({ engine: 'pdftex', source: 'plain' });
    expect(engineFor(texFacts('Hi \\directlua{tex.sprint(1)}.\n\\bye\n'), undefined)).toMatchObject({ engine: 'luatex', source: 'plain', found: '\\directlua' });
    expect(engineFor(doc(''), undefined)).toEqual({ engine: 'pdflatex', source: 'default', unsupported: null });
    // an entry for plain TeX wins over \bye too
    expect(engineFor(texFacts('Hi.\n\\bye\n'), undefined, 'luatex')).toMatchObject({ engine: 'luatex', source: 'toml-file' });
  });

  it('looks the document up as the disk compares names: case and Unicode normalisation ignored', () => {
    const asked = { project: 'pdflatex' as const, files: { 'Talks/Slides.tex': 'lualatex' as const, 'café.tex': 'xelatex' as const } };
    expect(fileEngine(asked, 'talks/slides.tex')).toBe('lualatex');
    expect(fileEngine(asked, 'cafe\u0301.tex')).toBe('xelatex');
    expect(fileEngine(asked, 'Slides.tex')).toBeUndefined();
    expect(engineForFile(all, asked, 'talks/SLIDES.tex')).toMatchObject({ engine: 'lualatex', source: 'toml-file' });
    expect(engineForFile(all, asked, 'main.tex')).toMatchObject({ engine: 'pdflatex', source: 'toml' });
    expect(engineForFile(all, { files: {} }, null)).toMatchObject({ engine: 'xelatex', source: 'magic' });
  });
});

describe('the TOML editor on quoted keys', () => {
  const FILE = '# Engines\n[project]\nengine = "pdflatex"   # all of them\n\n[engines]  # by document\n"slides.tex" = "lualatex"  # the talk\n';

  it('adds a quoted key, never a dotted one, keeping comments; changes and removes one in place', () => {
    const added = setTomlValue(FILE, 'engines', 'figures/plot.tex', 'latex');
    expect(added).toBe(FILE + '"figures/plot.tex" = "latex"\n');
    const changed = setTomlValue(added, 'engines', 'slides.tex', 'xelatex');
    expect(changed).toBe(added.replace('"slides.tex" = "lualatex"  # the talk', '"slides.tex" = "xelatex"  # the talk'));
    const removed = setTomlValue(changed, 'engines', 'slides.tex', undefined);
    expect(removed).toBe('# Engines\n[project]\nengine = "pdflatex"   # all of them\n\n[engines]  # by document\n"figures/plot.tex" = "latex"\n');
    // a key with a dot, alone in a new table
    expect(setTomlValue('', 'engines', 'a.tex', 'lualatex')).toBe('[engines]\n"a.tex" = "lualatex"\n');
    expect(setTomlValue('[engines]\nx = "pdftex"\n', 'engines', 'y', 'lualatex')).toBe('[engines]\nx = "pdftex"\ny = "lualatex"\n');
  });

  it('takes the [engines] table out with its last entry, unless a comment is left in it', () => {
    const one = '[project]\nmain = "a.tex"\n\n[engines]\n"a.tex" = "lualatex"\n';
    expect(setTomlValue(one, 'engines', 'a.tex', undefined)).toBe('[project]\nmain = "a.tex"\n');
    const kept = '[engines]\n# per document\n"a.tex" = "lualatex"\n';
    expect(setTomlValue(kept, 'engines', 'a.tex', undefined)).toBe('[engines]\n# per document\n');
  });

  it('renames a key where it stands, its value and comment kept', () => {
    const text = '[engines]\n  "slides.tex"   = "lualatex"  # talk\n"b.tex" = "latex"\n';
    expect(renameTomlKey(text, 'engines', 'slides.tex', 'talks/slides.tex')).toBe('[engines]\n  "talks/slides.tex"   = "lualatex"  # talk\n"b.tex" = "latex"\n');
    // onto a key already there: it takes the value, the old one goes
    expect(renameTomlKey(text, 'engines', 'slides.tex', 'b.tex')).toBe('[engines]\n"b.tex" = "lualatex"\n');
    expect(() => renameTomlKey(text, 'engines', 'none.tex', 'x.tex')).toThrow(TomlEditRefused);
    expect(() => renameTomlKey('engines = { "a.tex" = "latex" }\n', 'engines', 'a.tex', 'b.tex')).toThrow(TomlEditRefused);
    expect(renameTomlKey('[engines]\r\n"a.tex" = "latex"\r\n', 'engines', 'a.tex', 'b.tex')).toBe('[engines]\r\n"b.tex" = "latex"\r\n');
  });
});

describe('a rename in the file list moves the keys', () => {
  const FILE = '[engines]\n"slides.tex" = "lualatex"  # talk\n"./talks/a.tex" = "latex"\n"talks/b/c.tex" = "xelatex"\n"other.tex" = "pdftex"\n';

  it('a document, and the documents in a folder; others, and names that only start alike, stay', () => {
    expect(moveEngineKeys(FILE, 'slides.tex', 'keynote.tex')).toBe(FILE.replace('"slides.tex"', '"keynote.tex"'));
    expect(moveEngineKeys(FILE, 'talks', 'old talks')).toBe(FILE.replace('"./talks/a.tex"', '"old talks/a.tex"').replace('"talks/b/c.tex"', '"old talks/b/c.tex"'));
    expect(moveEngineKeys(FILE, 'talks/b', 'talks/d')).toBe(FILE.replace('"talks/b/c.tex"', '"talks/d/c.tex"'));
    expect(moveEngineKeys(FILE, 'tal', 'x')).toBeNull();
    expect(moveEngineKeys(FILE, 'notes.tex', 'n.tex')).toBeNull();
    // the disk ignores case: a key written otherwise still names the file
    expect(moveEngineKeys('[engines]\n"Slides.TEX" = "lualatex"\n', 'slides.tex', 'talk.tex')).toBe('[engines]\n"talk.tex" = "lualatex"\n');
    expect(moveEngineKeys('[project]\nmain = "a.tex"\n', 'a.tex', 'b.tex')).toBeNull();
    expect(moveEngineKeys('not toml [', 'a.tex', 'b.tex')).toBeNull();
    expect(() => moveEngineKeys('engines = { "a.tex" = "latex" }\n', 'a.tex', 'b.tex')).toThrow(TomlEditRefused);
  });
});

describe('Project Settings: a document’s own engine', () => {
  const DOCS = ['main.tex', 'slides.tex'];

  it('a row for each document, “As the project” first, the file’s entry shown', () => {
    const f = fields('[project]\nengine = "pdflatex"\n[engines]\n"./slides.tex" = "lualatex"\n', DOCS);
    const rows = f.filter((x) => x.id.startsWith(FILE_ENGINE));
    expect(rows.map((r) => [r.id, r.label, r.value])).toEqual([
      ['engines:main.tex', 'Engine for main.tex', ''],
      ['engines:slides.tex', 'Engine for slides.tex', 'lualatex'],
    ]);
    const c = rows[0]!.control;
    expect(c.kind === 'choice' && c.choices[0]).toEqual({ value: '', label: 'As the project: pdfLaTeX' });
    expect(c.kind === 'choice' && c.choices.length).toBe(9);
    expect(fields(null, DOCS).some((x) => x.id === ADD_FILE_ENGINE)).toBe(false);
    const none = fields(null, DOCS).find((x) => x.id === 'engines:main.tex')!.control;
    expect(none.kind === 'choice' && none.choices[0]!.label).toBe('As the project: from the document');
  });

  it('a bad value and an entry for a file that is not a document have rows, with what is wrong', () => {
    const f = fields('[engines]\n"slides.tex" = "optex"\n"gone.tex" = "latex"\n', DOCS);
    expect(f.find((x) => x.id === 'engines:slides.tex')).toMatchObject({ value: '', problem: expect.stringMatching(/"slides\.tex" = "optex" is not valid/) });
    expect(f.find((x) => x.id === 'engines:gone.tex')).toMatchObject({ value: 'latex', label: 'Engine for gone.tex (not a document of the project)' });
  });

  it('past a few documents, rows only for those named or added, and Add a file…', () => {
    const many = Array.from({ length: ROW_PER_DOCUMENT + 3 }, (_, i) => `sheet${i}.tex`);
    const f = fields('[engines]\n"sheet4.tex" = "latex"\n', many, ['sheet7.tex']);
    expect(f.filter((x) => x.id.startsWith(FILE_ENGINE)).map((x) => x.id)).toEqual(['engines:sheet4.tex', 'engines:sheet7.tex']);
    const add = f.find((x) => x.id === ADD_FILE_ENGINE)!;
    expect(add.control.kind === 'choice' && add.control.choices.map((c) => c.value)).toEqual(['', ...many.filter((d) => d !== 'sheet4.tex' && d !== 'sheet7.tex')]);
    expect(add.control.kind === 'choice' && add.control.choices[0]!.label).toBe('Add a file…');
  });

  it('writes the entry through the TOML editor, comments kept; As the project takes it out, and the table with it', () => {
    const FILE = '# shared settings\n[project]\nengine = "pdflatex"  # most of them\n';
    const one = ok(projectSet(FILE, 'engines:slides.tex', 'lualatex', DOCS))!;
    expect(one).toBe(`${FILE}\n[engines]\n"slides.tex" = "lualatex"\n`);
    expect(parseProjectToml(one).settings.engines).toEqual({ 'slides.tex': 'lualatex' });
    const two = ok(projectSet(one, 'engines:main.tex', 'xelatex', DOCS))!;
    expect(two).toBe(`${one}"main.tex" = "xelatex"\n`);
    expect(ok(projectSet(two, 'engines:slides.tex', 'latex', DOCS))).toBe(two.replace('"slides.tex" = "lualatex"', '"slides.tex" = "latex"'));
    expect(ok(projectSet(ok(projectSet(two, 'engines:slides.tex', '', DOCS))!, 'engines:main.tex', '', DOCS))).toBe(FILE);
    // a file made from nothing
    expect(ok(projectSet(null, 'engines:slides.tex', 'lualatex', DOCS))).toBe('[engines]\n"slides.tex" = "lualatex"\n');
    expect(ok(projectSet(null, 'engines:slides.tex', '', DOCS))).toBeNull();
  });

  it('changes the key as the file writes it, and a second key for the document goes', () => {
    const text = '[engines]\n"./Slides.tex" = "lualatex" # talk\n"slides.tex" = "latex"\n';
    expect(ok(projectSet(text, 'engines:slides.tex', 'xelatex', DOCS))).toBe('[engines]\n"./Slides.tex" = "xelatex" # talk\n');
  });

  it('refuses an engine it does not have, a file that is not a document, and a file it cannot edit', () => {
    expect(projectSet(null, 'engines:slides.tex', 'optex', DOCS)).toMatchObject({ ok: false });
    expect(projectSet(null, 'engines:slides.tex', true, DOCS)).toMatchObject({ ok: false });
    expect(projectSet(null, 'engines:macros.tex', 'lualatex', DOCS)).toEqual({ ok: false, message: 'Choose a document of the project.' });
    expect(projectSet('[engines\n', 'engines:slides.tex', 'lualatex', DOCS)).toMatchObject({ ok: false, message: expect.stringMatching(/not valid TOML/) });
    expect(projectSet('engines = { "slides.tex" = "latex" }\n', 'engines:slides.tex', 'lualatex', DOCS)).toMatchObject({ ok: false, message: expect.stringMatching(/was not changed/) });
    // a stale entry, for a file that is gone, may still be changed or taken out
    expect(ok(projectSet('[engines]\n"gone.tex" = "latex"\n', 'engines:gone.tex', '', DOCS))).toBe('');
  });
});

describe('the help', () => {
  it('documents [engines] in the project file’s table, and the order the engine is chosen in', async () => {
    const projects = await readFile(path.join(CONTENT, '11-projects.md'), 'utf8');
    expect(projects).toMatch(/^\| `\[engines\]` \| .* \|$/m);
    expect(projects).toContain('"figures/plot.tex" = "latex"');
    const example = /```\n(\[project\][\s\S]*?)```/.exec(projects)![1]!;
    expect(parseProjectToml(example)).toMatchObject({ warnings: [], settings: { engines: { 'slides.tex': 'lualatex', 'figures/plot.tex': 'latex' } } });
    const engines = await readFile(path.join(CONTENT, '08-engines.md'), 'utf8');
    const list = engines.slice(engines.indexOf('Each document of a project is typeset with its own engine'));
    let at = 0;
    for (const [n, w] of ['`[engines]`', '`engine` under `[project]`', '`% !TeX program', 'what the document needs', 'pdfLaTeX.'].entries()) {
      at = list.indexOf(`${n + 1}. `, at);
      expect(list.slice(at, list.indexOf('\n', at)), `step ${n + 1}`).toContain(w);
    }
  });
});
