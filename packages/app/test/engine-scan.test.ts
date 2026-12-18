// What a preamble's class and packages need of the engine, read from their own lines
// (main/engine-scan.ts), with made-up packages in a scratch tree and project.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { EngineScanner, sourceNeeds } from '../src/main/engine-scan.ts';
import { documentEngine } from '../src/main/main-file.ts';
import { automaticLabel } from '../src/shared/engine-menu.ts';

const scan = (text: string) => sourceNeeds(text);

describe('one file’s own lines', () => {
  it('what it loads outside any condition, in order', () => {
    expect(scan('\\NeedsTeXFormat{LaTeX2e}\\ProvidesPackage{x}\n\\RequirePackage{iftex}\n\\RequirePackage[opt]{a,b}[2020/01/01]\n\\LoadClass{article}\n').loads).toEqual(['iftex.sty', 'a.sty', 'b.sty', 'article.cls']);
    expect(scan('\\DeclareOption{lua}{\\RequirePackage{luacode}}\n\\newif\\if@lua\n\\if@lua\\RequirePackage{luacode}\\fi\n\\AtBeginDocument{\\RequirePackage{fontspec}}\n% \\RequirePackage{fontspec}\n').loads).toEqual([]);
    expect(scan('\\RequirePackage{a}\n\\endinput\n\\RequirePackage{b}\n').loads).toEqual(['a.sty']);
  });
  it('LuaTeX: \\directlua, \\RequireLuaTeX, an error on any other engine', () => {
    expect(scan('\\directlua{require("x")}').lua).toBe('\\directlua');
    expect(scan('\\RequirePackage{iftex}\\RequireLuaTeX').lua).toBe('\\RequireLuaTeX');
    expect(scan('\\RequirePackage{iftex}\n\\ifluatex\n  \\RequirePackage{luacode}\n\\else\n  {\\PackageError{x}{Not running under LuaLaTeX}{}}\n\\fi\n').lua).not.toBeNull();
    expect(scan('\\ifx\\directlua\\undefined\\PackageError{x}{LuaTeX needed}{}\\fi').lua).not.toBeNull();
    expect(scan('\\unless\\ifdefined\\directlua \\errmessage{LuaTeX needed}\\fi').lua).not.toBeNull();
    expect(scan('\\ExplSyntaxOn\n\\sys_if_engine_luatex:F { \\msg_error:nn {x} {luatex-required} }\n').lua).not.toBeNull();
    // either Unicode engine: LuaLaTeX, as fontspec's
    expect(scan('\\iftutex\\else\\PackageError{x}{LuaTeX or XeTeX required}{}\\fi')).toMatchObject({ lua: expect.any(String), xetex: null });
    expect(scan('\\ifpdftex\\PackageError{x}{Not for pdfTeX}{}\\fi').lua).not.toBeNull();
  });
  it('XeTeX: \\RequireXeTeX, its primitives, an error on any other engine', () => {
    expect(scan('\\RequireXeTeX').xetex).toBe('\\RequireXeTeX');
    expect(scan('\\XeTeXinterchartokenstate=1').xetex).toBe('\\XeTeXinterchartokenstate');
    expect(scan('\\ExplSyntaxOn\n\\cs_new_eq:NN \\my_charclass:D \\XeTeXcharclass\n').xetex).toBe('\\XeTeXcharclass');
    expect(scan('\\RequirePackage{iftex}\n\\ifXeTeX\\else\\ClassError{x}{XeLaTeX is required}{}\\fi\n').xetex).not.toBeNull();
  });
  it('what may never run is passed over: tests of the engine, definitions, groups, an early end on pdfTeX', () => {
    const none = { lua: null, xetex: null };
    expect(scan('\\RequirePackage{iftex}\\ifluatex\\directlua{x}\\RequirePackage{luacode}\\fi')).toMatchObject(none);
    expect(scan('\\ifx\\directlua\\undefined\\else\\directlua{x}\\fi')).toMatchObject(none);
    expect(scan('\\expandafter\\ifx\\csname directlua\\endcsname\\relax\\else\\directlua{x}\\fi')).toMatchObject(none);
    expect(scan('\\newcommand\\answer{\\directlua{tex.print(42)}}\\def\\b{\\XeTeXinterchartoks}')).toMatchObject(none);
    expect(scan('\\ifdef\\directlua{\\directlua{x}}{}')).toMatchObject(none);
    expect(scan('\\let\\ifluatex\\iffalse\n\\providecommand\\XeTeXinterchartoks{}\n\\let\\my@p\\protected\n')).toMatchObject(none);
    expect(scan('\\ifx\\pdfvariable\\undefined\\expandafter\\endinput\\fi\n\\directlua{x}\n')).toMatchObject(none);
    expect(scan('\\ifx\\my@loaded\\undefined\\else\\expandafter\\endinput\\fi\n\\directlua{x}\n')).toMatchObject(none);
    // an error only under LuaTeX, or inside a command defined for later, stops nothing
    expect(scan('\\ifluatex\\PackageError{x}{Not for LuaTeX}{}\\fi')).toMatchObject(none);
    expect(scan('\\newcommand\\needlua{\\ifluatex\\else\\PackageError{x}{Needs LuaTeX}{}\\fi}')).toMatchObject(none);
    // a test called by its name, and its \else
    expect(scan('\\csname if@my@T1\\endcsname\n\\RequirePackage{a}\n\\else\n\\RequirePackage{fontspec}\n\\fi\n\\RequirePackage{b}').loads).toEqual(['b.sty']);
    // a macro named like a XeTeX primitive, or the logo, is not one
    expect(scan('\\XeTeX\\XeTeXpar')).toMatchObject(none);
  });
});

describe('the files a preamble loads, found as TeX finds them', () => {
  let tmp = '';
  let tree = '';
  let home = '';
  let project = '';
  let clock = 0;
  let scanner: EngineScanner;
  const pkg = (dir: string, name: string, text: string) => writeFile(path.join(dir, name), `% made up for this test\n${text}\n`);

  beforeAll(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'texforge-engine-scan-'));
    tree = path.join(tmp, 'tree');
    home = path.join(tmp, 'home');
    project = path.join(tmp, 'project');
    const madeup = path.join(tree, 'tex', 'latex', 'madeup');
    await mkdir(madeup, { recursive: true });
    await mkdir(path.join(home, 'tex', 'latex', 'mine'), { recursive: true });
    await mkdir(path.join(project, 'sub'), { recursive: true });
    const files: Record<string, string> = {
      'fsload.sty': '\\ProvidesPackage{fsload}\n\\RequirePackage{fontspec}',
      'needlua.sty': '\\ProvidesPackage{needlua}\n\\RequirePackage{iftex}\n\\RequireLuaTeX',
      'xeprim.sty': '\\ProvidesPackage{xeprim}\n\\XeTeXinterchartokenstate=1',
      'xeclass.cls': '\\ProvidesClass{xeclass}\n\\LoadClass{article}\n\\RequirePackage{iftex}\n\\ifXeTeX\\else\\ClassError{xeclass}{XeLaTeX is required}{}\\fi',
      'wrapper.sty': '\\ProvidesPackage{wrapper}\n\\RequirePackage{fsload}',
      'deep1.sty': '\\RequirePackage{deep2}',
      'deep2.sty': '\\RequirePackage{deep3}',
      'deep3.sty': '\\RequirePackage{needlua}',
      'loop.sty': '\\RequirePackage{loop}\\RequirePackage{clean}',
      'clean.sty': '\\RequirePackage{iftex}\n\\ifluatex\\RequirePackage{luacode}\\directlua{x}\\fi',
      'portable.sty': '\\RequirePackage{iftex}\n\\ifluatex\\RequirePackage{luacode}\\directlua{x}\\fi\n\\newcommand\\x{\\directlua{}}',
      'both.sty': '\\RequirePackage{fsload}\n\\RequirePackage{xeprim}',
    };
    for (const [n, t] of Object.entries(files)) await pkg(madeup, n, t);
    await writeFile(path.join(tree, 'ls-R'), `% ls-R -- filename database for kpathsea; do not change this line.\n\n./tex/latex/madeup:\n${Object.keys(files).join('\n')}\n`);
    await pkg(path.join(home, 'tex', 'latex', 'mine'), 'homepkg.sty', '\\RequirePackage{fontspec}');
    // the project's own files come first, as TeX's current folder does
    await pkg(project, 'portable.sty', '\\RequirePackage{fontspec}');
    await pkg(path.join(project, 'sub'), 'subonly.sty', '\\RequireXeTeX');
    scanner = new EngineScanner({ trees: () => [{ path: tree, hasLsR: true }, { path: home, hasLsR: false }], now: () => clock });
  });
  afterAll(async () => {
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  const needs = (loads: string[], doc = 'main.tex') => scanner.needs(project, doc, loads);

  it('a package that loads fontspec, requires LuaTeX, uses a XeTeX primitive; a class that requires XeLaTeX', async () => {
    expect(await needs(['article.cls', 'fsload.sty'])).toEqual({ found: 'fsload', xetexOnly: false });
    expect(await needs(['needlua.sty'])).toEqual({ found: 'needlua', xetexOnly: false });
    expect(await needs(['xeprim.sty'])).toEqual({ found: 'xeprim', xetexOnly: true });
    expect(await needs(['xeclass.cls', 'amsmath.sty'])).toEqual({ found: 'xeclass', xetexOnly: true });
    expect(await needs(['homepkg.sty'])).toEqual({ found: 'homepkg', xetexOnly: false });
    expect(await needs(['unknown.sty', 'loop.sty'])).toBeNull();
  });
  it('named by the package of the preamble, however deep the need; XeTeX wins; three files deep at most', async () => {
    expect(await needs(['wrapper.sty'])).toEqual({ found: 'wrapper', xetexOnly: false });
    expect(await needs(['fsload.sty', 'xeprim.sty'])).toEqual({ found: 'xeprim', xetexOnly: true });
    expect(await needs(['both.sty'])).toEqual({ found: 'both', xetexOnly: true });
    expect(await needs(['deep2.sty'])).toEqual({ found: 'deep2', xetexOnly: false });
    expect(await needs(['deep1.sty'])).toBeNull();
  });
  it('the document’s folder, then the project’s, then the trees', async () => {
    expect(await needs(['portable.sty'])).toEqual({ found: 'portable', xetexOnly: false });
    expect(await needs(['clean.sty'])).toBeNull();
    expect(await needs(['subonly.sty'], 'sub/doc.tex')).toEqual({ found: 'subonly', xetexOnly: true });
    expect(await needs(['subonly.sty'], 'main.tex')).toBeNull();
  });
  it('the engine and Typeset → Engine’s label, from the document; never over .texforge.toml or its program line', async () => {
    const docText = '\\documentclass{article}\n\\usepackage{amsmath}\n\\usepackage{wrapper}\n\\begin{document}\nX\n\\end{document}\n';
    await writeFile(path.join(project, 'main.tex'), docText);
    await writeFile(path.join(project, 'pinned.tex'), `% !TeX program = pdflatex\n${docText}`);
    const read = async (rel: string) => (await import('node:fs/promises')).readFile(path.join(project, rel), 'utf8');
    const lookup = (doc: string, loads: readonly string[]) => scanner.needs(project, doc, loads);
    const { warnings: _w, ...auto } = await documentEngine('main.tex', { files: {} }, read, lookup);
    expect(auto).toEqual({ engine: 'lualatex', engineSource: 'package', engineFound: 'wrapper' });
    expect(automaticLabel({ file: 'main.tex', ...auto, automatic: auto })).toBe('Automatic: LuaLaTeX, for wrapper');
    expect(await documentEngine('main.tex', { files: { 'main.tex': 'pdflatex' } }, read, lookup)).toMatchObject({ engine: 'pdflatex', engineSource: 'toml-file' });
    expect(await documentEngine('main.tex', { project: 'pdflatex', files: {} }, read, lookup)).toMatchObject({ engine: 'pdflatex', engineSource: 'toml' });
    expect(await documentEngine('pinned.tex', { files: {} }, read, lookup)).toMatchObject({ engine: 'pdflatex', engineSource: 'magic' });
  });
  it('kept by path and modification time: a changed file is read again once the last reading is stale', async () => {
    expect(await needs(['needlua.sty'])).not.toBeNull();
    await pkg(path.join(tree, 'tex', 'latex', 'madeup'), 'needlua.sty', '\\ProvidesPackage{needlua}\n% portable now, and longer than before');
    expect(await needs(['needlua.sty'])).not.toBeNull();
    clock += 10_000;
    expect(await needs(['needlua.sty'])).toBeNull();
    // a file new in the project is found too
    await pkg(project, 'needlua.sty', '\\RequireXeTeX');
    clock += 10_000;
    expect(await needs(['needlua.sty'])).toEqual({ found: 'needlua', xetexOnly: true });
  });
});
