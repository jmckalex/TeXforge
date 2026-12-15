// Finding the main file and the engine (docs/01 §4).

import { describe, expect, it } from 'vitest';

import type { FileEntry } from '../src/shared/api.ts';
import { detectMainAndEngine, isLatexMain, magicProgram, magicRoot, type DetectInput } from '../src/main/main-file.ts';
import { parseProjectToml } from '../src/main/project-settings.ts';

function project(files: Record<string, string>, toml = '', ask?: DetectInput['ask']): DetectInput {
  const entries: FileEntry[] = Object.keys(files).map((p) => ({ path: p, size: files[p]!.length, kind: p.endsWith('.tex') ? 'tex' : 'other' }));
  return {
    folderName: 'thesis',
    files: entries,
    settings: parseProjectToml(toml).settings,
    read: async (rel, max) => (rel in files ? files[rel]!.slice(0, max) : null),
    exists: async (rel) => rel in files,
    ask,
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

  it('asks when there is a choice, and guesses with a warning when it cannot ask', async () => {
    const files = { 'notes.tex': doc(), 'main.tex': doc(), 'thesis.tex': doc() };
    const asked = await detectMainAndEngine(project(files, '', async (c) => c.find((x) => x === 'notes.tex') ?? null));
    expect(asked).toMatchObject({ main: 'notes.tex', mainSource: 'asked' });
    const guessed = await detectMainAndEngine(project(files));
    expect(guessed).toMatchObject({ main: 'thesis.tex', mainSource: 'guess' }); // named after the folder
    expect(guessed.warnings[0]).toMatch(/several files/);
  });

  it('remembers the choice: asked once, then the remembered file while it is still a candidate', async () => {
    const files = { 'notes.tex': doc(), 'main.tex': doc(), 'thesis.tex': doc() };
    let asked = 0;
    const ask: DetectInput['ask'] = async () => {
      asked++;
      return 'main.tex';
    };
    const again = await detectMainAndEngine({ ...project(files, '', ask), remembered: 'notes.tex' });
    expect(again).toMatchObject({ main: 'notes.tex', mainSource: 'remembered' });
    expect(asked).toBe(0);
    const gone = await detectMainAndEngine({ ...project(files, '', ask), remembered: 'deleted.tex' });
    expect(gone).toMatchObject({ main: 'main.tex', mainSource: 'asked' });
    expect(asked).toBe(1);
    // .texforge.toml still comes first
    const toml = await detectMainAndEngine({ ...project(files, '[project]\nmain = "thesis.tex"\n', ask), remembered: 'notes.tex' });
    expect(toml).toMatchObject({ main: 'thesis.tex', mainSource: 'toml' });
  });

  it('for plain TeX, the only .tex file', async () => {
    const d = await detectMainAndEngine(project({ 'story.tex': 'Hello.\n\\bye\n', 'README.md': '' }));
    expect(d).toMatchObject({ main: 'story.tex', mainSource: 'only-tex', engine: 'pdflatex' });
    expect(d.warnings.join()).toMatch(/plain TeX/);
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

  it('warns about an engine it does not have', async () => {
    const d = await detectMainAndEngine(project({ 'a.tex': '% !TeX program = xelatex\n' + doc() }));
    expect(d.engine).toBe('pdflatex');
    expect(d.warnings[0]).toMatch(/xelatex.*not supported/);
  });
});
