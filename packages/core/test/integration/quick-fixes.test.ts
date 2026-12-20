// Real errors from made-up documents, through the session with the real engine: each diagnostic
// carries the error's context as TeX's terminal showed it (`Diagnostic.context`, innermost level
// first, down to `l.N`), and from it and the text the quick fixes (editor/src/fixes) offer the
// right fix, and only that one.
import { describe, expect, it } from 'vitest';

import type { Diagnostic } from '@texforge/protocol';
import { quickFixes, type FixWorld, type QuickFix } from '@texforge/editor/fixes';

import { open, project } from './stop-helpers.ts';

const MAIN = String.raw`\documentclass{article}
\newcommand{\vectorfield}[1]{\mathbf{#1}}
\begin{document}
Text \includegraphics{x} more.

Some \textbf{\fooz} words.

An index x_1 in text.

Smith & Jones.

Price #5.

\begin{itemize}
\item one
\end{enumerate}

Field $\vectrofield{v}$ here.

\begin{enumarate}
\item two
\end{enumarate}

Some \textbf{bold
text.

next} words.
\end{document}
`;

/** The line (1-based) of MAIN that is `text`. */
const L = (text: string): number => MAIN.split('\n').indexOf(text) + 1;

function world(text: string, diagnostics: readonly Diagnostic[], definers: Record<string, string[]>): FixWorld {
  return {
    text: (f) => (f === 'main.tex' ? text : null),
    lineNow: (d) => d.line ?? null,
    main: 'main.tex',
    packages: [],
    definers: (name, kind) => definers[`${kind}:${name}`] ?? [],
    files: () => ['main.tex'],
    all: diagnostics,
  };
}

function applied(text: string, f: QuickFix | undefined): string {
  if (!f || f.kind !== 'edit') throw new Error(`not an edit: ${JSON.stringify(f)}`);
  let out = text;
  for (const c of [...f.changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
}

const lineOf = (text: string, n: number): string => text.split('\n')[n - 1]!;

describe('quick fixes from real errors', () => {
  it('each error carries its context, and the fix it calls for', { timeout: 300_000 }, async () => {
    const r = await open(project('quick-fixes', { 'main.tex': MAIN }));
    try {
      const all = r.diagnostics().filter((d) => d.severity === 'error');
      const at = (line: number, message: RegExp): Diagnostic => {
        const d = all.find((x) => x.line === line && message.test(x.message));
        if (!d) throw new Error(`no error ${message} at line ${line}: ${JSON.stringify(all.map((x) => [x.line, x.message]))}`);
        return d;
      };
      const w = world(MAIN, all, { 'command:includegraphics': ['graphicx'], 'command:fooz': [], 'command:vectrofield': [], 'environment:enumarate': [] });
      const fixes = (d: Diagnostic) => quickFixes(d, w);

      // an undefined command at file level: TeX stood just after it
      const graphics = at(L('Text \\includegraphics{x} more.'), /^Undefined control sequence/);
      expect(graphics.context).toEqual([{ where: `l.${graphics.line}`, before: 'Text \\includegraphics', after: '{x} more.' }]);
      expect(fixes(graphics)).toEqual([{ id: 'package:graphicx', title: 'Add \\usepackage{graphicx}', kind: 'package', package: 'graphicx', options: '' }]);

      // inside an argument: the innermost level is what was read last
      const fooz = at(L('Some \\textbf{\\fooz} words.'), /^Undefined control sequence/);
      expect(fooz.context?.[0]).toEqual({ where: '<recently read>', before: '\\fooz ', after: '' });
      expect(fooz.context?.at(-1)?.where).toBe(`l.${fooz.line}`);
      expect(fixes(fooz)).toEqual([]);

      const index = at(L('An index x_1 in text.'), /^Missing \$ inserted/);
      expect(index.context).toEqual([
        { where: '<inserted text>', before: '', after: '$' },
        { where: `l.${index.line}`, before: 'An index x_', after: '1 in text.' },
      ]);
      expect(lineOf(applied(MAIN, fixes(index)[0]), index.line!)).toBe('An index $x_1$ in text.');

      const amp = at(L('Smith & Jones.'), /^Misplaced alignment tab character &/);
      expect(lineOf(applied(MAIN, fixes(amp)[0]), amp.line!)).toBe('Smith \\& Jones.');

      const hash = at(L('Price #5.'), /^You can't use `macro parameter character #'/);
      expect(lineOf(applied(MAIN, fixes(hash)[0]), hash.line!)).toBe('Price \\#5.');

      const end = at(L('\\end{enumerate}'), new RegExp(`\\\\begin\\{itemize\\} on input line ${L('\\begin{itemize}')} ended by \\\\end\\{enumerate\\}`));
      expect(fixes(end).map((f) => f.title)).toEqual(['Change to \\end{itemize}']);
      expect(lineOf(applied(MAIN, fixes(end)[0]), end.line!)).toBe('\\end{itemize}');

      const typo = at(L('Field $\\vectrofield{v}$ here.'), /^Undefined control sequence/);
      expect(fixes(typo).map((f) => f.title)).toEqual(['Change to \\vectorfield']);
      expect(lineOf(applied(MAIN, fixes(typo)[0]), typo.line!)).toBe('Field $\\vectorfield{v}$ here.');

      const env = at(L('\\begin{enumarate}'), /Environment enumarate undefined/);
      const envFix = fixes(env);
      expect(envFix.map((f) => f.title)).toEqual(['Change to enumerate']);
      const fixed = applied(MAIN, envFix[0]);
      expect([lineOf(fixed, L('\\begin{enumarate}')), lineOf(fixed, L('\\end{enumarate}'))]).toEqual(['\\begin{enumerate}', '\\end{enumerate}']);

      // a runaway argument: TeX names the line after the blank one (as native pdflatex does:
      // the line read to its `}`, LaTeX's \textbf being \text@command); the fix goes to the brace
      const runaway = at(L('next} words.'), /^Paragraph ended before \\text@command was complete/);
      expect(runaway.context?.at(-1)).toEqual({ where: `l.${runaway.line}`, before: 'next}', after: ' words.' });
      const go = fixes(runaway);
      expect(go).toEqual([{ id: 'goto-open', title: 'Go to the Unclosed Brace', kind: 'goto', file: 'main.tex', from: MAIN.indexOf('{bold'), to: MAIN.indexOf('{bold') + 1 }]);
    } finally {
      r.session.dispose();
    }
  });

  it('a missing graphic, named without or with an extension, with Choose File', { timeout: 300_000 }, async () => {
    const text = String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
\includegraphics[width=2cm]{figures/Plot}

\includegraphics[width=2cm]{figures/plot.jpg}
\end{document}
`;
    const r = await open(project('quick-fixes-file', { 'main.tex': text }));
    try {
      const w: FixWorld = { ...world(text, r.diagnostics(), {}), files: () => ['main.tex', 'figures/plot.png'] };
      // without an extension the session names the file (kind 'file')
      const d = r.diagnostics().find((x) => x.line === 4);
      expect([d?.kind, d?.message]).toEqual(['file', "File `figures/Plot' not found"]);
      const fixes = quickFixes(d!, w);
      expect(fixes.map((f) => f.title)).toEqual(['Use figures/plot', 'Choose File…']);
      expect(lineOf(applied(text, fixes[0]), 4)).toBe('\\includegraphics[width=2cm]{figures/plot}');
      // with one, the graphics driver does
      const e = r.diagnostics().find((x) => x.line === 6);
      expect(e?.message).toMatch(/^Package pdftex\.def Error: File `figures\/plot\.jpg' not found: using draft setting/);
      const fixes2 = quickFixes(e!, w);
      expect(fixes2.map((f) => f.title)).toEqual(['Use figures/plot.png', 'Choose File…']);
      expect(lineOf(applied(text, fixes2[0]), 6)).toBe('\\includegraphics[width=2cm]{figures/plot.png}');
    } finally {
      r.session.dispose();
    }
  });
});
