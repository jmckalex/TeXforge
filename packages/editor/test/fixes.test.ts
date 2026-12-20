/**
 * The quick fixes (docs/09 §7 "Quick fixes"): the misspelling distance, the source scans, and
 * each fix's text edit, from diagnostics as the session reports them (message, line, and the
 * terminal's context).
 */

import type { ContextLevel, Diagnostic } from '@texforge/protocol';
import { describe, expect, it } from 'vitest';

import { closeMatches, corrections, nameDistance, quickFixes, type FixWorld, type QuickFix } from '../src/fixes/index.ts';
import { columnOf, lastControlSequence, matchingEnd, openEnvironments, ownDefinitions, unclosedBrace } from '../src/fixes/scan.ts';

const ctx = (...levels: Array<[string, string, string]>): ContextLevel[] => levels.map(([where, before, after]) => ({ where, before, after }));

function world(files: Record<string, string>, o: Omit<Partial<FixWorld>, 'definers'> & { definers?: Record<string, string[]> | FixWorld['definers'] } = {}): FixWorld {
  const { definers, ...rest } = o;
  return {
    text: (f) => files[f] ?? null,
    lineNow: (d) => d.line ?? null,
    main: 'main.tex',
    packages: [],
    definers: typeof definers === 'function' ? definers : (name, kind) => definers?.[`${kind}:${name}`] ?? [],
    files: () => Object.keys(files),
    all: [],
    ...rest,
  };
}

function diag(message: string, line: number, context?: ContextLevel[], extra: Partial<Diagnostic> = {}): Diagnostic {
  return { severity: 'error', kind: 'tex', message, file: 'main.tex', line, ...(context ? { context } : {}), ...extra };
}

/** The text after applying an edit fix. */
function applied(text: string, f: QuickFix | undefined): string {
  if (!f || f.kind !== 'edit') throw new Error(`not an edit: ${JSON.stringify(f)}`);
  let out = text;
  for (const c of [...f.changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
}

const titles = (fs: QuickFix[]): string[] => fs.map((f) => f.title);

describe('nameDistance', () => {
  it('counts edits, a swap once and a change of case half', () => {
    expect(nameDistance('textbf', 'textbf')).toBe(0);
    expect(nameDistance('textbf', 'testbf')).toBe(1);
    expect(nameDistance('textbf', 'txetbf')).toBe(1);
    expect(nameDistance('textbf', 'textb')).toBe(1);
    expect(nameDistance('section', 'Section')).toBe(0.5);
    expect(nameDistance('begin', 'nigeb')).toBe(4);
    expect(nameDistance('includegraphics', 'includegraphic')).toBe(1);
  });

  it('stops past its limit', () => {
    expect(nameDistance('alpha', 'omega', 1)).toBe(2);
  });
});

describe('corrections', () => {
  const known = ['textbf', 'textit', 'texttt', 'section', 'subsection', 'emph', 'alpha', 'beta', 'label', 'ref', 'cite', 'includegraphics'];

  it('offers the nearest names when they are close and few', () => {
    expect(corrections('txetbf', known)).toEqual(['textbf']);
    expect(corrections('sectoin', known)).toEqual(['section']);
    expect(corrections('Section', known)).toEqual(['section']);
    expect(corrections('includegrahpics', known)).toEqual(['includegraphics']);
  });

  it('offers none when far, ambiguous or too short to tell', () => {
    expect(corrections('foobarbaz', known)).toEqual([]);
    expect(corrections('textxx', known)).toEqual([]);
    expect(corrections('rf', known)).toEqual([]);
  });

  it('looks at the common names first', () => {
    expect(corrections('emhp', [...known, 'empf'], new Set(known))).toEqual(['emph']);
  });
});

describe('scans', () => {
  it('finds the column TeX stood at from its context', () => {
    expect(columnOf('Text \\includegraphics{x} more.', { before: 'Text \\includegraphics', after: '{x} more.' })).toBe(21);
    expect(columnOf('Text \\includegraphics{x} more.', { before: 'Other', after: '' })).toBeNull();
    const long = `${'a'.repeat(60)} \\foo and the rest of a long line that TeX cuts at the end`;
    expect(columnOf(long, { before: `...${'a'.repeat(30)} \\foo`, after: ' and the rest...' })).toBe(65);
  });

  it('takes the last control sequence read', () => {
    expect(lastControlSequence(ctx(['l.3', 'Text \\includegraphics', '{x}']))).toBe('includegraphics');
    expect(lastControlSequence(ctx(['<recently read>', '\\fooz ', ''], ['l.4', '\\textbf{\\fooz}', '']))).toBe('fooz');
    expect(lastControlSequence(ctx(['l.3', 'no command', '']))).toBeNull();
  });

  it('finds the brace no } closes, passing over escaped braces and comments', () => {
    const t = 'a \\textbf{b \\{ c % }\nd \\} e';
    expect(unclosedBrace(t, t.length)).toBe(t.indexOf('{'));
    expect(unclosedBrace('{a} {b}', 7)).toBeNull();
    const para = 'x {\n\ny z';
    expect(unclosedBrace(para, para.length, { paragraph: true })).toBeNull();
  });

  it('knows the environments open at a place', () => {
    const t = '\\begin{document}\n\\begin{itemize}\n\\item a\n\\end{itemize}\n\\begin{center}\nx';
    expect(openEnvironments(t, t.length).map((e) => e.name)).toEqual(['document', 'center']);
    const v = '\\begin{verbatim}\n\\begin{x}\n\\end{verbatim}\n';
    expect(openEnvironments(v, v.length)).toEqual([]);
  });

  it('finds the matching \\end', () => {
    const t = '\\begin{a}\\begin{a}x\\end{a}\\end{a}';
    expect(matchingEnd(t, 9, 'a')).toEqual({ from: 26, to: 33 });
  });

  it("reads a document's own definitions", () => {
    const d = ownDefinitions('\\newcommand{\\R}{x}\n\\def\\foo{}\n\\DeclareMathOperator{\\Tr}{Tr}\n\\newtheorem{lemma}{Lemma}\n% \\newcommand{\\no}{}');
    expect([...d.commands].sort()).toEqual(['R', 'Tr', 'foo']);
    expect([...d.environments]).toEqual(['lemma']);
  });
});

describe('an undefined command', () => {
  const doc = '\\documentclass{article}\n\\begin{document}\nText \\includegraphics{x} more.\n\\end{document}\n';
  const d = diag('Undefined control sequence', 3, ctx(['l.3', 'Text \\includegraphics', '{x} more.']));

  it('offers the package that defines it', () => {
    const fixes = quickFixes(d, world({ 'main.tex': doc }, { definers: { 'command:includegraphics': ['graphicx', 'graphics'] } }));
    expect(fixes).toEqual([{ id: 'package:graphicx', title: 'Add \\usepackage{graphicx}', kind: 'package', package: 'graphicx', options: '' }]);
  });

  it('offers nothing while the definers are not known, or when one is loaded', () => {
    expect(quickFixes(d, world({ 'main.tex': doc }, { definers: () => undefined }))).toEqual([]);
    expect(quickFixes(d, world({ 'main.tex': doc }, { packages: ['graphicx'], definers: { 'command:includegraphics': ['graphicx'] } }))).toEqual([]);
  });

  it('offers nothing for a name the document does not write (a package\'s inner command)', () => {
    const inner = diag('Undefined control sequence', 3, ctx(['\\foo #1->', '\\@inner@thing ', ''], ['l.3', 'Text \\includegraphics', '{x} more.']));
    expect(quickFixes(inner, world({ 'main.tex': doc }, { definers: { 'command:@inner@thing': ['x'] } }))).toEqual([]);
  });

  it('offers a package with its options', () => {
    const t = '\\begin{document}\nA \\sout{word}.\n';
    const f = quickFixes(diag('Undefined control sequence', 2, ctx(['l.2', 'A \\sout', '{word}.'])), world({ 'main.tex': t }, { definers: { 'command:sout': ['ulem'] } }));
    expect(titles(f)).toEqual(['Add \\usepackage[normalem]{ulem}']);
  });

  it('corrects a misspelling where TeX stood', () => {
    const t = '\\begin{document}\nSome \\txetbf{bold} and \\txetbf{more}.\n';
    const dd = diag('Undefined control sequence', 2, ctx(['l.2', 'Some \\txetbf', '{bold} and \\txetbf{more}.']));
    const f = quickFixes(dd, world({ 'main.tex': t }));
    expect(titles(f)).toEqual(['Change to \\textbf']);
    expect(applied(t, f[0])).toBe('\\begin{document}\nSome \\textbf{bold} and \\txetbf{more}.\n');
  });

  it('corrects to the document\'s own commands and to the live engine\'s names', () => {
    const t = '\\newcommand{\\vectorfield}[1]{#1}\n\\begin{document}\n$\\vectrofield{x}$\n';
    const dd = diag('Undefined control sequence', 3, ctx(['l.3', '$\\vectrofield', '{x}$']));
    expect(titles(quickFixes(dd, world({ 'main.tex': t })))).toEqual(['Change to \\vectorfield']);
    const t2 = '\\begin{document}\n\\myfancymacor\n';
    const d2 = diag('Undefined control sequence', 2, ctx(['l.2', '\\myfancymacor', '']));
    expect(titles(quickFixes(d2, world({ 'main.tex': t2 })))).toEqual([]);
    expect(titles(quickFixes(d2, world({ 'main.tex': t2 }, { defined: () => ({ commands: ['myfancymacro'] }) })))).toEqual(['Change to \\myfancymacro']);
  });

  it('does not offer a correction to a command of a package not loaded', () => {
    const t = '\\begin{document}\n$\\mathbbb{R}$\n';
    const dd = diag('Undefined control sequence', 2, ctx(['l.2', '$\\mathbbb', '{R}$']));
    expect(titles(quickFixes(dd, world({ 'main.tex': t })))).toEqual([]);
    expect(titles(quickFixes(dd, world({ 'main.tex': t }, { packages: ['amssymb'] })))).toEqual(['Change to \\mathbb']);
  });

  it('puts the curated packages first, keeps out conflicting ones, and lists at most three found', () => {
    const t = '\\begin{document}\n\\citep{x}\n';
    const dd = diag('Undefined control sequence', 2, ctx(['l.2', '\\citep', '{x}']));
    expect(titles(quickFixes(dd, world({ 'main.tex': t }, { definers: { 'command:citep': ['natbib', 'other'] } })))).toEqual(['Add \\usepackage{natbib}']);
    expect(titles(quickFixes(dd, world({ 'main.tex': t }, { packages: ['biblatex'], definers: { 'command:citep': ['natbib'] } })))).toEqual([]);
    const t2 = '\\begin{document}\n\\zork\n';
    const d2 = diag('Undefined control sequence', 2, ctx(['l.2', '\\zork', '']));
    expect(titles(quickFixes(d2, world({ 'main.tex': t2 }, { definers: { 'command:zork': ['a', 'b', 'c', 'd'] } })))).toEqual([]);
    expect(titles(quickFixes(d2, world({ 'main.tex': t2 }, { definers: { 'command:zork': ['a', 'b'] } })))).toEqual(['Add \\usepackage{a}', 'Add \\usepackage{b}']);
  });

  it('puts a near miss of a common command before a package only the tree index knows', () => {
    const t = '\\begin{document}\n\\section{A}\\lable{sec:a}\n';
    const dd = diag('Undefined control sequence', 2, ctx(['l.2', '\\section{A}\\lable', '{sec:a}']));
    const f = quickFixes(dd, world({ 'main.tex': t }, { definers: { 'command:lable': ['obscure'] } }));
    expect(titles(f)).toEqual(['Change to \\label', 'Add \\usepackage{obscure}']);
    expect(applied(t, f[0])).toBe('\\begin{document}\n\\section{A}\\label{sec:a}\n');
  });

  it('offers amssymb or latexsym for a symbol "not provided in base LaTeX2e"', () => {
    const t = '\\begin{document}\n$\\Box$\n';
    const dd = diag('LaTeX Error: Command \\Box not provided in base LaTeX2e', 2, undefined, { kind: 'latex' });
    expect(titles(quickFixes(dd, world({ 'main.tex': t }, { definers: { 'command:Box': ['amssymb', 'latexsym'] } })))).toEqual(['Add \\usepackage{amssymb}', 'Add \\usepackage{latexsym}']);
  });
});

describe('an undefined environment', () => {
  it('offers its package', () => {
    const t = '\\begin{document}\n\\begin{align}\nx\n\\end{align}\n';
    const dd = diag('LaTeX Error: Environment align undefined', 2, undefined, { kind: 'latex' });
    expect(titles(quickFixes(dd, world({ 'main.tex': t }, { definers: { 'environment:align': ['amsmath'] } })))).toEqual(['Add \\usepackage{amsmath}']);
  });

  it('corrects a misspelling, its \\end too', () => {
    const t = '\\begin{document}\n\\begin{enumarate}\n\\item a\n\\end{enumarate}\n';
    const dd = diag('LaTeX Error: Environment enumarate undefined', 2, undefined, { kind: 'latex' });
    const f = quickFixes(dd, world({ 'main.tex': t }));
    expect(titles(f)).toEqual(['Change to enumerate']);
    expect(applied(t, f[0])).toBe('\\begin{document}\n\\begin{enumerate}\n\\item a\n\\end{enumerate}\n');
  });
});

describe('a missing file', () => {
  const t = '\\begin{document}\n\\includegraphics[width=3cm]{figs/Plot}\n\\input{chap1}\n';
  const files = { 'main.tex': t, 'figs/plot.pdf': '', 'chapters/chap1.tex': '', 'other.png': '' };

  it('offers the close match in the project, and Choose File', () => {
    const dd = diag("File `figs/Plot' not found", 2, undefined, { kind: 'file' });
    const f = quickFixes(dd, world(files));
    expect(titles(f)).toEqual(['Use figs/plot', 'Choose File…']);
    expect(applied(t, f[0])).toBe('\\begin{document}\n\\includegraphics[width=3cm]{figs/plot}\n\\input{chap1}\n');
    expect(f[1]).toMatchObject({ kind: 'choose-file', purpose: 'graphics', dropTex: false, from: t.indexOf('figs/Plot'), to: t.indexOf('figs/Plot') + 9 });
  });

  it('for \\input, a .tex file elsewhere, without its ending', () => {
    const dd = diag("File `chap1.tex' not found", 3, undefined, { kind: 'file' });
    expect(titles(quickFixes(dd, world(files)))).toEqual(['Use chapters/chap1', 'Choose File…']);
  });

  it('names a match relative to the main file\'s folder', () => {
    expect(closeMatches('logo', true, 'paper/main.tex', ['paper/main.tex', 'images/logo.png'])).toEqual(['../images/logo']);
    expect(closeMatches('logo.jpg', true, 'main.tex', ['logo.png'])).toEqual(['logo.png']);
    expect(closeMatches('a', true, 'main.tex', ['1/a.pdf', '2/a.pdf', '3/a.pdf', '4/a.pdf'])).toEqual([]);
  });
});

describe('groups and environments', () => {
  it('goes to the brace a runaway argument began with', () => {
    const t = '\\begin{document}\nSome \\textbf{bold\ntext.\n\nnext}\n';
    const dd = diag('Paragraph ended before \\text@command was complete', 5, ctx(['<to be read again>', '\\par ', ''], ['l.5', '', 'next}']));
    const f = quickFixes(dd, world({ 'main.tex': t }));
    expect(f).toEqual([{ id: 'goto-open', title: 'Go to the Unclosed Brace', kind: 'goto', file: 'main.tex', from: t.indexOf('{bold'), to: t.indexOf('{bold') + 1 }]);
  });

  it('goes to the unmatched } only when the source confirms it', () => {
    const t = '\\begin{document}\nA} b\n';
    const dd = diag("Too many }'s", 2, ctx(['l.2', 'A}', ' b']));
    expect(quickFixes(dd, world({ 'main.tex': t }))).toMatchObject([{ kind: 'goto', from: t.lastIndexOf('}'), title: 'Go to the Unmatched Brace' }]);
    const t2 = '\\begin{document}\n{A} b\n';
    expect(quickFixes(diag("Too many }'s", 2, ctx(['l.2', '{A}', ' b'])), world({ 'main.tex': t2 }))).toEqual([]);
  });

  it('changes an \\end that names the wrong environment', () => {
    const t = '\\begin{document}\n\\begin{itemize}\n\\item a\n\\end{enumerate}\n\\end{document}\n';
    const dd = diag('LaTeX Error: \\begin{itemize} on input line 2 ended by \\end{enumerate}', 4, undefined, { kind: 'latex' });
    const f = quickFixes(dd, world({ 'main.tex': t }));
    expect(titles(f)).toEqual(['Change to \\end{itemize}']);
    expect(applied(t, f[0])).toBe('\\begin{document}\n\\begin{itemize}\n\\item a\n\\end{itemize}\n\\end{document}\n');
  });

  it('inserts the missing \\end when the one met closes an outer environment', () => {
    const t = '\\begin{document}\n\\begin{center}\n  \\begin{tabular}{c}\n  x\n\\end{center}\n\\end{document}\n';
    const dd = diag('LaTeX Error: \\begin{tabular} on input line 3 ended by \\end{center}', 5, undefined, { kind: 'latex' });
    const f = quickFixes(dd, world({ 'main.tex': t }));
    expect(titles(f)).toEqual(['Insert \\end{tabular} Before']);
    expect(applied(t, f[0])).toBe('\\begin{document}\n\\begin{center}\n  \\begin{tabular}{c}\n  x\n  \\end{tabular}\n\\end{center}\n\\end{document}\n');
  });

  it('leaves alone a \\begin{document} or an environment that is itself undefined', () => {
    const t = '\\begin{document}\n\\end{itemize}\n';
    expect(quickFixes(diag('LaTeX Error: \\begin{document} on input line 1 ended by \\end{itemize}', 2, undefined, { kind: 'latex' }), world({ 'main.tex': t }))).toEqual([]);
  });
});

describe('characters that need escaping', () => {
  it('writes an index as mathematics', () => {
    const t = '\\begin{document}\nAn index x_1 in text.\n';
    const dd = diag('Missing $ inserted', 2, ctx(['<inserted text>', '', '$'], ['l.2', 'An index x_', '1 in text.']));
    const f = quickFixes(dd, world({ 'main.tex': t }));
    expect(titles(f)).toEqual(['Write $x_1$']);
    expect(applied(t, f[0])).toBe('\\begin{document}\nAn index $x_1$ in text.\n');
  });

  it('escapes the underscores of a name', () => {
    const t = '\\begin{document}\nSee my_file_name.txt here.\n';
    const dd = diag('Missing $ inserted', 2, ctx(['<inserted text>', '', '$'], ['l.2', 'See my_', 'file_name.txt here.']));
    const f = quickFixes(dd, world({ 'main.tex': t }));
    expect(titles(f)).toEqual(['Escape as \\_']);
    expect(applied(t, f[0])).toBe('\\begin{document}\nSee my\\_file\\_name.txt here.\n');
  });

  it('offers nothing when either reading may be meant', () => {
    const t = '\\begin{document}\nWater H_2O here.\n';
    const dd = diag('Missing $ inserted', 2, ctx(['<inserted text>', '', '$'], ['l.2', 'Water H_', '2O here.']));
    expect(quickFixes(dd, world({ 'main.tex': t }))).toEqual([]);
  });

  it('escapes an & in running text, not in a table', () => {
    const t = '\\begin{document}\nSmith & Jones.\n';
    const dd = diag('Misplaced alignment tab character &', 2, ctx(['l.2', 'Smith &', ' Jones.']));
    const f = quickFixes(dd, world({ 'main.tex': t }));
    expect(titles(f)).toEqual(['Escape as \\&']);
    expect(applied(t, f[0])).toBe('\\begin{document}\nSmith \\& Jones.\n');
    const t2 = '\\begin{document}\n\\begin{figure}\nSmith & Jones.\n';
    expect(quickFixes(diag('Misplaced alignment tab character &', 3, ctx(['l.3', 'Smith &', ' Jones.'])), world({ 'main.tex': t2 }))).toEqual([]);
  });

  it('escapes a #', () => {
    const t = '\\begin{document}\nPrice #5.\n';
    const dd = diag("You can't use `macro parameter character #' in horizontal mode", 2, ctx(['l.2', 'Price #', '5.']));
    expect(applied(t, quickFixes(dd, world({ 'main.tex': t }))[0])).toBe('\\begin{document}\nPrice \\#5.\n');
  });

  it('offers nothing when the line no longer reads as TeX showed it', () => {
    const t = '\\begin{document}\nSmith and Jones.\n';
    expect(quickFixes(diag('Misplaced alignment tab character &', 2, ctx(['l.2', 'Smith &', ' Jones.'])), world({ 'main.tex': t }))).toEqual([]);
  });
});

describe('the error mark', () => {
  it('carries the fixes as buttons of its tooltip', async () => {
    const { EditorState, Text } = await import('@codemirror/state');
    const { forEachDiagnostic, lintGutter } = await import('@codemirror/lint');
    const { FileBuffer } = await import('../src/buffer.ts');
    const { lintSpec } = await import('../src/diagnostics.ts');
    const doc = Text.of(['\\begin{document}', 'Smith & Jones.']);
    const buffer = new FileBuffer('main.tex', doc, { encoding: 'utf-8', bom: false, eol: '\n', mixedEol: false });
    let state = EditorState.create({ doc, extensions: [lintGutter()] });
    const d = diag('Misplaced alignment tab character &', 2, ctx(['l.2', 'Smith &', ' Jones.']));
    const ran: string[] = [];
    state = state.update(lintSpec(buffer, state, [d, { ...d, line: 1, message: 'other' }], (x) => (x.message === 'other' ? [] : [{ name: 'Escape as \\&', run: () => ran.push('escape') }]))).state;
    const marks: Array<{ message: string; actions?: readonly { name: string; apply(v: never, f: number, t: number): void }[] }> = [];
    forEachDiagnostic(state, (m) => marks.push(m as never));
    expect(marks.map((m) => [m.message.split('\n')[0], m.actions?.map((a) => a.name)])).toEqual([['other', undefined], ['Misplaced alignment tab character &', ['Escape as \\&']]]);
    marks[1]!.actions![0]!.apply(undefined as never, 0, 0);
    expect(ran).toEqual(['escape']);
  });
});

describe('many problems in a long file', () => {
  it('are each worked out from scans made once per text', () => {
    const para = 'Plain running text of a long document, a line of a paragraph of it.\n';
    const lines: string[] = ['\\documentclass{article}', '\\begin{document}'];
    const problems: Diagnostic[] = [];
    for (let i = 0; i < 200; i++) {
      for (let k = 0; k < 60; k++) lines.push(para.trimEnd());
      lines.push('Smith & Jones.');
      problems.push(diag('Misplaced alignment tab character &', lines.length, ctx([`l.${lines.length}`, 'Smith &', ' Jones.'])));
      lines.push('A \\zorkle{x} here.');
      problems.push(diag('Undefined control sequence', lines.length, ctx([`l.${lines.length}`, 'A \\zorkle', '{x} here.'])));
      lines.push('');
    }
    const text = lines.join('\n');
    expect(text.length).toBeGreaterThan(800_000);
    const w = world({ 'main.tex': text }, { all: problems });
    const t0 = performance.now();
    const all = problems.map((d) => quickFixes(d, w));
    const ms = performance.now() - t0;
    expect(all.filter((f) => f.length === 1).length).toBe(200);
    // eslint-disable-next-line no-console
    console.log(`${problems.length} problems in ${(text.length / 1e6).toFixed(1)} MB: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(2000);
  });
});
