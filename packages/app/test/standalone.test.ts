// Is a TeX file a document of its own (shared/standalone.ts, docs/01 §4)?

import { describe, expect, it } from 'vitest';

import { engineFor, resolveRoot, texFacts, wantsDeep } from '../src/shared/standalone.ts';

const kind = (text: string) => texFacts(text).kind;

describe('a document of its own', () => {
  it('LaTeX: a class before \\begin{document}', () => {
    expect(kind('\\documentclass{article}\n\\begin{document}\nHi.\n\\end{document}\n')).toBe('latex');
    expect(kind('\\RequirePackage{fix-cm}\n\\documentclass[12pt]{report}\n\\usepackage{x}\n\\begin {document}\n')).toBe('latex');
    expect(kind('\\documentclass[../main.tex]{subfiles}\n\\begin{document}\nA chapter.\n\\end{document}')).toBe('latex');
    expect(kind('\\documentclass[tikz]{standalone}\n\\begin{document}\\tikz\\draw(0,0)--(1,1);\\end{document}')).toBe('latex');
    expect(kind('\\documentstyle{article}\n\\begin{document}\n\\end{document}')).toBe('latex');
    // all on one line
    expect(kind('\\documentclass{article}\\begin{document}A.\\end{document}\n')).toBe('latex');
    expect(kind('\\input{preamble}\\begin{document}A.\\end{document}')).toBe('latex');
    // a file written before the class (filecontents) is still a document
    expect(kind('\\begin{filecontents*}{x.bib}\n@book{a,}\n\\end{filecontents*}\n\\documentclass{article}\n\\begin{document}\n')).toBe('latex');
  });

  it('LaTeX: a preamble brought in with \\input, and the document ended', () => {
    expect(kind('\\input{preamble}\n\\begin{document}\nText.\n\\end{document}\n')).toBe('latex');
    expect(kind('\\input{preamble}\n\\begin{document}\nText still being written.\n')).toBe('part');
  });

  it('plain TeX: \\bye, or \\end alone at the end', () => {
    expect(kind('\\magnification=1200\nHello.\n\\bye\n')).toBe('plain');
    expect(kind('Hello.\n\\end\n')).toBe('plain');
    expect(kind('\\def\\x{}\n\\endinput\n')).toBe('part');
  });

  it('not commented out, and not shown in verbatim material', () => {
    expect(kind('% \\documentclass{article}\n\\begin{document}')).toBe('part');
    expect(kind('\\section{Use}\n\\begin{verbatim}\n\\documentclass{article}\n\\begin{document}\n\\end{verbatim}\n')).toBe('part');
    expect(kind('\\section{Use}\n\\begin{lstlisting}\n\\documentclass{article}\n\\begin{document}\n\\bye\n\\end{lstlisting}\n')).toBe('part');
    expect(kind('Write \\verb|\\documentclass{article}| then \\verb|\\begin{document}|.\n')).toBe('part');
    expect(kind('Escaped: 100\\% \\documentclass{article}\n\\begin{document}\n')).toBe('latex');
  });

  it('parts: a chapter, macros, a class shown after body material, a document still being written', () => {
    expect(kind('\\chapter{One}\nText.\n')).toBe('part');
    expect(kind('\\newcommand\\R{\\mathbb{R}}\n')).toBe('part');
    expect(kind('\\section{How to start}\nType \\documentclass{article} and then \\begin{document}.\n')).toBe('part');
    expect(kind('\\documentclass{article}\n\\usepackage{amsmath}\n')).toBe('part');
    expect(kind('\\startenvironment env\n\\setupbodyfont[11pt]\n\\stopenvironment\n')).toBe('part');
    expect(kind('')).toBe('part');
  });

  it('magic comments: % !TeX root and program', () => {
    const f = texFacts('% !TeX root = ../book.tex\n% !TeX program = lualatex\n\\chapter{One}');
    expect(f).toEqual({ kind: 'part', root: '../book.tex', program: 'lualatex', unicode: null, dvi: null, loads: [] });
  });
});

describe('the root a file names', () => {
  it('is resolved from the file’s folder, and never outside the project', () => {
    expect(resolveRoot('chapters/one.tex', '../book.tex')).toBe('book.tex');
    expect(resolveRoot('one.tex', './book.tex')).toBe('book.tex');
    expect(resolveRoot('a/b/c.tex', '../main.tex')).toBe('a/main.tex');
    expect(resolveRoot('one.tex', '../book.tex')).toBeNull();
    expect(resolveRoot('one.tex', '/etc/book.tex')).toBeNull();
  });
});

describe('the engine', () => {
  const latex = texFacts('\\documentclass{article}\\begin{document}\\end{document}');
  const plain = texFacts('Hi.\\bye');
  it('the project’s setting, then the document’s program line, then pdfTeX for plain TeX, else pdfLaTeX', () => {
    expect(engineFor(plain, 'lualatex')).toMatchObject({ engine: 'lualatex', source: 'toml' });
    expect(engineFor(texFacts('% !TeX program = lualatex\nHi.\\bye'), undefined)).toMatchObject({ engine: 'lualatex', source: 'magic' });
    expect(engineFor(plain, undefined)).toMatchObject({ engine: 'pdftex', source: 'plain' });
    expect(engineFor(latex, undefined)).toMatchObject({ engine: 'pdflatex', source: 'default' });
  });
  it('a program it does not know is named, and passed over', () => {
    expect(engineFor(texFacts('% !TeX program = optex\n\\documentclass{article}\\begin{document}'), undefined)).toEqual({ engine: 'pdflatex', source: 'default', unsupported: 'optex' });
    expect(engineFor(texFacts('% !TeX program = latexmk\nHi.\\bye'), undefined)).toEqual({ engine: 'pdftex', source: 'plain', unsupported: 'latexmk' });
  });
  it('ConTeXt: by its program line, or by \\starttext, \\startcomponent or \\startproduct with no \\documentclass', () => {
    expect(texFacts('\\starttext\nConTeXt.\n\\stoptext\n').kind).toBe('context');
    expect(texFacts('\\environment env\n\\startcomponent one\nText.\n\\stopcomponent\n').kind).toBe('context');
    expect(texFacts('\\startproduct book\n\\component one\n\\stopproduct\n').kind).toBe('context');
    expect(engineFor(texFacts('\\setuppapersize[A5]\n\\starttext\nHi.\n\\stoptext\n'), undefined)).toEqual({ engine: 'context', source: 'context', unsupported: null });
    expect(engineFor(texFacts('% !TeX program = context\nHi.\n'), undefined)).toEqual({ engine: 'context', source: 'magic', unsupported: null });
    // a LaTeX document that mentions \starttext stays LaTeX
    expect(engineFor(texFacts('\\documentclass{article}\n\\begin{document}\nType \\verb|\\starttext|.\n\\end{document}\n'), undefined).engine).toBe('pdflatex');
    expect(engineFor(texFacts('\\starttext\nHi.\n\\stoptext\n'), 'lualatex')).toMatchObject({ engine: 'lualatex', source: 'toml' });
  });
  it('XeLaTeX and XeTeX, asked for by name, are what runs', () => {
    const asked = (program: string, body = '\\documentclass{article}\\begin{document}') => engineFor(texFacts(`% !TeX ${program}\n${body}`), undefined);
    expect(asked('program = xelatex')).toEqual({ engine: 'xelatex', source: 'magic', unsupported: null });
    expect(asked('TS-program = XeLaTeX')).toEqual({ engine: 'xelatex', source: 'magic', unsupported: null });
    expect(asked('TS-program = xelatexmk')).toMatchObject({ engine: 'xelatex' });
    expect(asked('program = xetex', 'Hi.\\bye')).toEqual({ engine: 'xetex', source: 'magic', unsupported: null });
    expect(asked('TS-program = lualatexmk')).toEqual({ engine: 'lualatex', source: 'magic', unsupported: null });
    expect(engineFor(latex, 'xelatex')).toEqual({ engine: 'xelatex', source: 'toml', unsupported: null });
    expect(engineFor(plain, 'xetex')).toEqual({ engine: 'xetex', source: 'toml', unsupported: null });
  });
  it('plain LuaTeX: asked for by name, or given to plain TeX that uses it (Lua primitives, luaotfload, luamplib, ltluatex)', () => {
    expect(engineFor(texFacts('% !TeX program = luatex\nHi.\\bye'), undefined)).toEqual({ engine: 'luatex', source: 'magic', unsupported: null });
    expect(engineFor(plain, 'luatex')).toEqual({ engine: 'luatex', source: 'toml', unsupported: null });
    const auto = (text: string) => engineFor(texFacts(text), undefined);
    expect(auto('Lua says \\directlua{tex.sprint(6*7)}.\n\\bye\n')).toEqual({ engine: 'luatex', source: 'plain', unsupported: null, found: '\\directlua' });
    expect(auto('\\input luaotfload.sty\n\\font\\x={name:TeX Gyre Pagella}\\x Hi.\\bye')).toEqual({ engine: 'luatex', source: 'plain', unsupported: null, found: 'luaotfload' });
    expect(auto('\\input{luamplib}\nHi.\\bye')).toMatchObject({ engine: 'luatex', found: 'luamplib' });
    expect(auto('Hi.\\latelua{x()}\\bye')).toMatchObject({ engine: 'luatex', found: '\\latelua' });
    // a test of the engine is not a need; nor a comment; nor a LaTeX document
    expect(auto('\\ifx\\directlua\\undefined pdfTeX\\else LuaTeX\\fi\\bye')).toMatchObject({ engine: 'pdftex', source: 'plain' });
    expect(auto('\\ifdefined\\directlua LuaTeX\\fi\\bye')).toMatchObject({ engine: 'pdftex' });
    expect(auto('% \\directlua{}\nHi.\\bye')).toMatchObject({ engine: 'pdftex' });
    expect(auto('\\documentclass{article}\\begin{document}\\directlua{x()}\\end{document}')).toMatchObject({ engine: 'pdflatex', source: 'default' });
    expect(texFacts('\\documentclass{article}\\begin{document}\\directlua{x()}\\end{document}').lua).toBeUndefined();
  });
});

describe('a preamble that needs a Unicode engine', () => {
  const doc = (preamble: string, body = 'Text.') => `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`;
  const unicode = (preamble: string, body?: string) => texFacts(doc(preamble, body)).unicode;
  const engine = (preamble: string) => engineFor(texFacts(doc(preamble)), undefined);

  it('fontspec, polyglossia, unicode-math and LuaTeX’s own packages give LuaLaTeX, saying which', () => {
    expect(engine('\\usepackage{fontspec}\n\\setmainfont{TeX Gyre Pagella}')).toEqual({ engine: 'lualatex', source: 'package', unsupported: null, found: 'fontspec' });
    expect(unicode('\\usepackage{amsmath,  unicode-math}')).toEqual({ found: 'unicode-math', xetexOnly: false });
    expect(unicode('\\usepackage[\n  Scale=MatchLowercase,\n]{fontspec}')).toEqual({ found: 'fontspec', xetexOnly: false });
    expect(unicode('\\RequirePackage{polyglossia}\\setdefaultlanguage{greek}')).toEqual({ found: 'polyglossia', xetexOnly: false });
    expect(unicode('\\usepackage{luacode}')).toEqual({ found: 'luacode', xetexOnly: false });
    expect(unicode('\\RequireLuaTeX')).toEqual({ found: '\\RequireLuaTeX', xetexOnly: false });
    expect(engine('\\usepackage[T1]{fontenc}\n\\usepackage{lmodern,amsmath}')).toEqual({ engine: 'pdflatex', source: 'default', unsupported: null });
  });

  it('a package or primitive only XeTeX has: written for XeLaTeX, and typeset with it', () => {
    expect(engine('\\usepackage{fontspec}\n\\usepackage{xeCJK}')).toEqual({ engine: 'xelatex', source: 'package', unsupported: null, found: 'xeCJK' });
    expect(engine('\\usepackage{bidi}')).toEqual({ engine: 'xelatex', source: 'package', unsupported: null, found: 'bidi' });
    expect(engine('\\usepackage{ucharclasses}')).toMatchObject({ engine: 'xelatex', found: 'ucharclasses' });
    expect(unicode('\\usepackage{xltxtra}')).toEqual({ found: 'xltxtra', xetexOnly: true });
    expect(unicode('\\usepackage{bidi}')).toEqual({ found: 'bidi', xetexOnly: true });
    expect(unicode('\\usepackage{fontspec}\\XeTeXlinebreaklocale "zh"')).toEqual({ found: '\\XeTeXlinebreaklocale', xetexOnly: true });
    expect(unicode('\\usepackage{iftex}\\RequireXeTeX')).toEqual({ found: '\\RequireXeTeX', xetexOnly: true });
    // the logos are not XeTeX's primitives
    expect(unicode('\\usepackage{metalogo}\\newcommand\\eng{\\XeTeX{} and \\XeLaTeX}')).toBeNull();
  });

  it('read as texFacts reads: not in comments, verbatim material or the body', () => {
    expect(unicode('% \\usepackage{fontspec}\n\\usepackage{graphicx}% fontspec under XeLaTeX')).toBeNull();
    expect(unicode('\\begin{filecontents*}{my.sty}\n\\RequirePackage{fontspec}\n\\end{filecontents*}')).toBeNull();
    expect(unicode('\\newcommand\\pkg{\\verb|\\usepackage{fontspec}|}')).toBeNull();
    expect(unicode('', '\\begin{verbatim}\n\\usepackage{fontspec}\n\\end{verbatim}\nLoad \\texttt{fontspec}.')).toBeNull();
    // only LaTeX documents: a part or plain TeX is left as it was
    expect(texFacts('\\usepackage{fontspec}\n\\section{A}').unicode).toBeNull();
    expect(texFacts('\\input fontspec\nHi.\\bye').unicode).toBeNull();
  });

  it('a preamble that tests the engine runs under pdfLaTeX too, and keeps it', () => {
    expect(unicode('\\usepackage{iftex}\n\\iftutex\n  \\usepackage{fontspec}\n\\else\n  \\usepackage[T1]{fontenc}\n\\fi')).toBeNull();
    expect(unicode('\\ifPDFTeX\\usepackage[utf8]{inputenc}\\else\\usepackage{unicode-math}\\fi')).toBeNull();
    expect(unicode('\\ifx\\XeTeXrevision\\undefined\\else\n\\ifnum1>0 \\fi\n\\usepackage{fontspec}\\XeTeXlinebreaklocale "zh"\n\\fi')).toBeNull();
    expect(unicode('\\ifdefined\\directlua \\usepackage{luacode}\\fi')).toBeNull();
    // after the test, a package counts again
    expect(unicode('\\ifxetex\\usepackage{xltxtra}\\fi\n\\usepackage{polyglossia}')).toEqual({ found: 'polyglossia', xetexOnly: false });
  });

  it('the document’s program line and the project’s setting come first', () => {
    const facts = texFacts('% !TeX program = pdflatex\n' + doc('\\usepackage{fontspec}'));
    expect(facts.unicode).toEqual({ found: 'fontspec', xetexOnly: false });
    expect(engineFor(facts, undefined)).toMatchObject({ engine: 'pdflatex', source: 'magic' });
    expect(engineFor(texFacts(doc('\\usepackage{xeCJK}')), 'pdflatex')).toEqual({ engine: 'pdflatex', source: 'toml', unsupported: null });
  });
});

describe('what the preamble loads, read further by main (TexFacts.loads, deep)', () => {
  const doc = (preamble: string) => `\\documentclass[a4paper]{bjclass}\n${preamble}\n\\begin{document}\nX\n\\end{document}\n`;
  it('the class, then each package, as the files TeX looks for; not in a test of the engine, a comment or the body', () => {
    expect(texFacts(doc('\\usepackage{amsmath, mypkg}\n\\RequirePackage[x]{other}\n% \\usepackage{hidden}')).loads).toEqual(['bjclass.cls', 'amsmath.sty', 'mypkg.sty', 'other.sty']);
    expect(texFacts(doc('\\usepackage{iftex}\\ifluatex\\usepackage{luastuff}\\fi')).loads).toEqual(['bjclass.cls', 'iftex.sty']);
    expect(texFacts('\\documentclass[\n  twoside,\n]{longclass}\n\\begin{document}\\usepackage{late}\\end{document}').loads).toEqual(['longclass.cls']);
    expect(texFacts(doc('\\usepackage{../up/pkg}')).loads).toEqual(['bjclass.cls']);
    expect(texFacts('Plain.\\bye').loads).toEqual([]);
  });
  const deep = (preamble: string, need: { found: string; xetexOnly: boolean } | null) => ({ ...texFacts(doc(preamble)), deep: need });
  it('a need found in what it loads chooses the engine, named by the package of the preamble', () => {
    expect(engineFor(deep('\\usepackage{luacas}', { found: 'luacas', xetexOnly: false }), undefined)).toEqual({ engine: 'lualatex', source: 'package', unsupported: null, found: 'luacas' });
    expect(engineFor(deep('', { found: 'bjclass', xetexOnly: true }), undefined)).toMatchObject({ engine: 'xelatex', found: 'bjclass' });
    // the preamble's own reason first; XeTeX wherever it is found
    expect(engineFor(deep('\\usepackage{fontspec}', { found: 'other', xetexOnly: false }), undefined)).toMatchObject({ engine: 'lualatex', found: 'fontspec' });
    expect(engineFor(deep('\\usepackage{fontspec}', { found: 'interchar', xetexOnly: true }), undefined)).toMatchObject({ engine: 'xelatex', found: 'interchar' });
    expect(engineFor(deep('\\usepackage{xeCJK}', { found: 'luacas', xetexOnly: false }), undefined)).toMatchObject({ engine: 'xelatex', found: 'xeCJK' });
    // over PSTricks, as a Unicode package of the preamble is
    expect(engineFor(deep('\\usepackage{pstricks}', { found: 'luacas', xetexOnly: false }), undefined)).toMatchObject({ engine: 'lualatex', found: 'luacas' });
  });
  it('never over .texforge.toml or a % !TeX program line', () => {
    const f = deep('\\usepackage{luacas}', { found: 'luacas', xetexOnly: false });
    expect(engineFor(f, undefined, 'pdflatex')).toMatchObject({ engine: 'pdflatex', source: 'toml-file' });
    expect(engineFor(f, 'pdflatex')).toMatchObject({ engine: 'pdflatex', source: 'toml' });
    expect(engineFor({ ...f, program: 'pdflatex' }, undefined)).toMatchObject({ engine: 'pdflatex', source: 'magic' });
  });
  it('looked for only when it can matter', () => {
    expect(wantsDeep(texFacts(doc('\\usepackage{luacas}')))).toBe(true);
    expect(wantsDeep(texFacts(`% !TeX program = pdflatex\n${doc('\\usepackage{luacas}')}`))).toBe(false);
    expect(wantsDeep(texFacts(doc('\\usepackage{xeCJK}')))).toBe(false);
    expect(wantsDeep(deep('\\usepackage{luacas}', null))).toBe(false);
    expect(wantsDeep(texFacts('Plain.\\bye'))).toBe(false);
  });
});

describe('a preamble that needs DVI (PSTricks)', () => {
  const doc = (preamble: string, body = 'Text.') => `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`;
  const dvi = (preamble: string) => texFacts(doc(preamble)).dvi;
  const engine = (preamble: string) => engineFor(texFacts(doc(preamble)), undefined);

  it('pstricks, pstricks-add and the pst- packages give the latex route, saying which', () => {
    expect(engine('\\usepackage{pstricks}')).toEqual({ engine: 'latex', source: 'pstricks', unsupported: null, found: 'pstricks' });
    expect(engine('\\usepackage{xcolor}\n\\usepackage{pst-plot,pst-node}')).toEqual({ engine: 'latex', source: 'pstricks', unsupported: null, found: 'pst-plot' });
    expect(dvi('\\usepackage{pstricks-add}')).toEqual({ found: 'pstricks-add' });
    expect(dvi('\\RequirePackage{pst-3dplot}')).toEqual({ found: 'pst-3dplot' });
    // not a PSTricks package
    expect(dvi('\\usepackage{pstool}')).toBeNull();
  });

  it('pst-pdf and auto-pst-pdf make PSTricks work under pdfLaTeX: no change', () => {
    expect(dvi('\\usepackage{pstricks}\n\\usepackage{auto-pst-pdf}')).toBeNull();
    expect(engine('\\usepackage{pst-pdf}\n\\usepackage{pst-plot}')).toEqual({ engine: 'pdflatex', source: 'default', unsupported: null });
  });

  it('the program line, the project’s setting and a Unicode package come first', () => {
    expect(engineFor(texFacts('% !TeX program = pdflatex\n' + doc('\\usepackage{pstricks}')), undefined)).toMatchObject({ engine: 'pdflatex', source: 'magic' });
    expect(engineFor(texFacts(doc('\\usepackage{pstricks}')), 'xelatex')).toMatchObject({ engine: 'xelatex', source: 'toml' });
    expect(engineFor(texFacts('% !TeX program = latex\n' + doc('')), undefined)).toEqual({ engine: 'latex', source: 'magic', unsupported: null });
    expect(engineFor(texFacts(doc('')), 'latex')).toEqual({ engine: 'latex', source: 'toml', unsupported: null });
    expect(engine('\\usepackage{fontspec}\n\\usepackage{pstricks}')).toMatchObject({ engine: 'lualatex', found: 'fontspec' });
  });

  it('read as texFacts reads: not in comments or the body, LaTeX documents only', () => {
    expect(dvi('% \\usepackage{pstricks}')).toBeNull();
    expect(texFacts(doc('', '\\begin{verbatim}\n\\usepackage{pstricks}\n\\end{verbatim}')).dvi).toBeNull();
    expect(texFacts('\\usepackage{pstricks}\n\\section{A}').dvi).toBeNull();
  });
});
