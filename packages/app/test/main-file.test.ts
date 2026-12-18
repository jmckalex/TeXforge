// The document a project opens with, and the engine (docs/01 §4).

import { describe, expect, it } from 'vitest';

import type { FileEntry } from '../src/shared/api.ts';
import { detectMainAndEngine, isLatexMain, magicProgram, magicRoot, type DetectInput } from '../src/main/main-file.ts';
import { parseProjectToml } from '../src/main/project-settings.ts';

function project(files: Record<string, string>, toml = ''): DetectInput {
  const entries: FileEntry[] = Object.keys(files).map((p) => ({ path: p, size: files[p]!.length, kind: p.endsWith('.tex') ? 'tex' : 'other' }));
  return {
    folderName: 'thesis',
    files: entries,
    settings: parseProjectToml(toml).settings,
    read: async (rel, max) => (rel in files ? files[rel]!.slice(0, max) : null),
    exists: async (rel) => rel in files,
  };
}

const doc = (body = 'Hello.') => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

describe('magic comments', () => {
  it('are read in the usual spellings', () => {
    expect(magicRoot('% !TeX root = ../main.tex\n')).toBe('../main.tex');
    expect(magicRoot('%!TEX root=book.tex')).toBe('book.tex');
    expect(magicProgram('% !TeX program = LuaLaTeX\n')).toBe('lualatex');
    expect(magicProgram('% !TEX TS-program = pdflatex')).toBe('pdflatex');
    expect(magicRoot('no comment')).toBeNull();
  });

  it('a commented-out \\documentclass does not make a main file', () => {
    expect(isLatexMain('% \\documentclass{article}\n\\begin{document}')).toBe(false);
    expect(isLatexMain(doc())).toBe(true);
  });
});

describe('main file', () => {
  it('comes from .texforge.toml first', async () => {
    const d = await detectMainAndEngine(project({ 'a.tex': doc(), 'book.tex': doc() }, '[project]\nmain = "book.tex"\n'));
    expect(d).toMatchObject({ main: 'book.tex', mainSource: 'toml', warnings: [] });
  });

  it('falls through, with a warning, when .texforge.toml names a missing file', async () => {
    const d = await detectMainAndEngine(project({ 'a.tex': doc() }, '[project]\nmain = "gone.tex"\n'));
    expect(d.main).toBe('a.tex');
    expect(d.warnings[0]).toMatch(/gone\.tex/);
  });

  it('then from % !TeX root, resolved from the file that says it', async () => {
    const d = await detectMainAndEngine(
      project({ 'book.tex': doc(), 'other.tex': doc(), 'chapters/one.tex': '% !TeX root = ../book.tex\n\\chapter{One}' }),
    );
    expect(d).toMatchObject({ main: 'book.tex', mainSource: 'magic-root' });
  });

  it('then the only file with \\documentclass and \\begin{document}', async () => {
    const d = await detectMainAndEngine(project({ 'paper.tex': doc(), 'macros.tex': '\\newcommand\\x{}' }));
    expect(d).toMatchObject({ main: 'paper.tex', mainSource: 'documentclass' });
  });

  it('several documents: no question; the one named after the folder, then main.tex, then the shallowest', async () => {
    const files = { 'notes.tex': doc(), 'main.tex': doc(), 'thesis.tex': doc(), 'chapters/one.tex': '\\chapter{One}' };
    expect(await detectMainAndEngine(project(files))).toMatchObject({ main: 'thesis.tex', mainSource: 'guess', warnings: [] });
    const { 'thesis.tex': _, ...rest } = files;
    expect(await detectMainAndEngine(project(rest))).toMatchObject({ main: 'main.tex', mainSource: 'guess' });
    expect(await detectMainAndEngine(project({ 'deep/a.tex': doc(), 'b.tex': doc() }))).toMatchObject({ main: 'b.tex' });
  });

  it('the document shown last time, while it is still one; .texforge.toml still comes first', async () => {
    const files = { 'notes.tex': doc(), 'main.tex': doc(), 'thesis.tex': doc(), 'story.tex': 'Once.\n\\bye\n', 'part.tex': '\\section{A}' };
    expect(await detectMainAndEngine({ ...project(files), remembered: 'notes.tex' })).toMatchObject({ main: 'notes.tex', mainSource: 'remembered' });
    expect(await detectMainAndEngine({ ...project(files), remembered: 'story.tex' })).toMatchObject({ main: 'story.tex', mainSource: 'remembered', engine: 'pdftex' });
    expect(await detectMainAndEngine({ ...project(files), remembered: 'deleted.tex' })).toMatchObject({ main: 'thesis.tex', mainSource: 'guess' });
    expect(await detectMainAndEngine({ ...project(files), remembered: 'part.tex' })).toMatchObject({ main: 'thesis.tex' });
    const toml = await detectMainAndEngine({ ...project(files, '[project]\nmain = "main.tex"\n'), remembered: 'notes.tex' });
    expect(toml).toMatchObject({ main: 'main.tex', mainSource: 'toml' });
  });

  it('plain TeX ending in \\bye is a document, typeset with pdfTeX', async () => {
    const d = await detectMainAndEngine(project({ 'story.tex': 'Hello.\n\\bye\n', 'macros.tex': '\\def\\x{}', 'README.md': '' }));
    expect(d).toMatchObject({ main: 'story.tex', mainSource: 'documentclass', engine: 'pdftex', engineSource: 'plain', warnings: [] });
  });

  it('failing a document, a .tex file, with a warning when there are several', async () => {
    expect(await detectMainAndEngine(project({ 'only.tex': 'Hello.' }))).toMatchObject({ main: 'only.tex', mainSource: 'only-tex', warnings: [] });
    const d = await detectMainAndEngine(project({ 'a.tex': 'A', 'main.tex': 'M' }));
    expect(d).toMatchObject({ main: 'main.tex', mainSource: 'only-tex' });
    expect(d.warnings[0]).toMatch(/no file looks like a document/);
  });

  it('none when there is no .tex file', async () => {
    const d = await detectMainAndEngine(project({ 'README.md': '' }));
    expect(d).toMatchObject({ main: null, mainSource: 'none' });
  });
});

describe('engine', () => {
  it('comes from .texforge.toml, then % !TeX program, then pdflatex', async () => {
    const magic = '% !TeX program = lualatex\n' + doc();
    expect((await detectMainAndEngine(project({ 'a.tex': magic }, '[project]\nengine = "pdftex"\n'))).engine).toBe('pdftex');
    expect(await detectMainAndEngine(project({ 'a.tex': magic }))).toMatchObject({ engine: 'lualatex', engineSource: 'magic' });
    expect(await detectMainAndEngine(project({ 'a.tex': doc() }))).toMatchObject({ engine: 'pdflatex', engineSource: 'default' });
  });

  it('warns about an engine it does not know', async () => {
    const d = await detectMainAndEngine(project({ 'a.tex': '% !TeX program = context\n' + doc() }));
    expect(d.engine).toBe('pdflatex');
    expect(d.warnings[0]).toMatch(/context.*not supported/);
  });

  it('XeLaTeX, asked for or needed by the preamble, is XeLaTeX; fontspec alone is LuaLaTeX', async () => {
    const magic = await detectMainAndEngine(project({ 'a.tex': '% !TeX program = xelatex\n' + doc() }));
    expect(magic).toMatchObject({ engine: 'xelatex', engineSource: 'magic', warnings: [] });
    expect(magic.engineFound).toBeUndefined();
    const toml = await detectMainAndEngine(project({ 'a.tex': doc() }, '[project]\nengine = "xelatex"\n'));
    expect(toml).toMatchObject({ engine: 'xelatex', engineSource: 'toml', warnings: [] });
    const fontspec = doc().replace('\\begin{document}', '\\usepackage{fontspec}\n\\begin{document}');
    const found = await detectMainAndEngine(project({ 'a.tex': fontspec }));
    expect(found).toMatchObject({ engine: 'lualatex', engineSource: 'package', engineFound: 'fontspec', warnings: [] });
    expect(await detectMainAndEngine(project({ 'a.tex': fontspec.replace('fontspec', 'xeCJK') }))).toMatchObject({ engine: 'xelatex', engineSource: 'package', engineFound: 'xeCJK' });
    expect(await detectMainAndEngine(project({ 'a.tex': fontspec }, '[project]\nengine = "pdflatex"\n'))).toMatchObject({ engine: 'pdflatex', engineSource: 'toml' });
  });
});
