// Errors in beamer frames placed at their line (src/conductor/frame-lines.ts): the frames of a text,
// a fragile frame's `.vrb` lines, and an error TeX reported at a frame's \end{frame} found in its
// body from what TeX showed with it. The contexts are those pdfLaTeX gave for these papers (beamer
// 3.71, TeX Live 2025): with LaTeX's \errorcontextlines -1, and with it raised as the picture
// session raises it in a frame.
import { describe, expect, it } from 'vitest';
import type { ContextLevel, Diagnostic } from '@texforge/protocol';
import { contextLineText, framesIn, placeFrameDiagnostic, placeInFrame, vrbSourceLine, lineOf } from '../../src/conductor/frame-lines.ts';

const PAPER = String.raw`\documentclass{beamer}
\usepackage{tikz}
\begin{document}
\begin{frame}{A frame}
  Before the picture.
  \begin{tikzpicture}
    \draw (0,0) rectangle (4,2);
    \draw (0,0) -- \foo (1,1);
    \node<2-> at (2,1) {two};
  \end{tikzpicture}
  After \bar.
\end{frame}
\begin{frame}[fragile]{A fragile frame}
  \verb|verbatim| text.
  \begin{tikzpicture}
    \draw (0,0) rectangle (3,1.5);
    \draw[green] (0,0) -- \baz (3,1.5);
  \end{tikzpicture}
  Then \qux.
\end{frame}
\begin{frame}[fragile]
  \frametitle{Third}
  \begin{tikzpicture}
    \draw[nokey] (0,0) -- (1,1);
  \end{tikzpicture}
\end{frame}
\end{document}
`;

const TIKZ = String.raw`\documentclass{beamer}
\usepackage{tikz}
\begin{document}
\begin{frame}{A frame}
  \begin{tikzpicture}
    \draw (0,0) rectangle (4,2);
    \draw (0,0) -- \foo (1,1);
    \draw[nokey] (0,0) -- (1,1);
    \draw (0,0) -- (1,{foo(2)});
    \draw (zz) -- (1,1);
    \draw (0,0) -- (1,1)
    \draw (0,0) -- (2,2);
    \node at (1,1) {\unknownmacro};
    \draw (0,0) -- (1cmx,1);
  \end{tikzpicture}
\end{frame}
\end{document}
`;

const lvl = (where: string, before: string, after = ''): ContextLevel => ({ where, before, after });
const diag = (message: string, file: string, line: number, context: ContextLevel[]): Diagnostic => ({ severity: 'error', kind: 'tex', message, file, line, context });

describe('framesIn', () => {
  it('finds frames, whether fragile, and the .vrb lines of their \\begin line', () => {
    const f = framesIn(PAPER);
    expect(f.map((x) => [x.beginLine, x.endLine, x.fragile, x.vrbHead])).toEqual([
      [4, 12, false, 1],
      [13, 20, true, 1],
      [21, 26, true, 0],
    ]);
    expect(framesIn('%\\begin{frame}\n\\end{frame}\n')).toEqual([]);
    expect(framesIn('\\begin{frame}<2>[fragile=false]{T}{S} text\nx\n\\end{frame}')[0]).toMatchObject({ fragile: false, vrbHead: 1 });
    expect(framesIn('\\begin{frame}[t,fragile]\n\\end{frame}')[0]).toMatchObject({ fragile: true, vrbHead: 0 });
  });
});

describe('a fragile frame: lines of the .vrb file', () => {
  const [, second, third] = framesIn(PAPER);
  it('line k is the frame title, or the body line after the \\begin line, checked against the line TeX showed', () => {
    // measured: main.vrb line 5 is \draw[green]…, line 7 "Then \qux."
    expect(vrbSourceLine(PAPER, second!, 5, '    \\draw[green] (0,0) -- \\baz (3,1.5);')).toBe(17);
    expect(vrbSourceLine(PAPER, second!, 7, '  Then \\qux.')).toBe(19);
    expect(vrbSourceLine(PAPER, second!, 1, '\\frametitle{A fragile frame}')).toBe(13);
    // the third frame has no title on its \begin line: line 3 of its .vrb is the \draw
    expect(vrbSourceLine(PAPER, third!, 3, '    \\draw[nokey] (0,0) -- (1,1);')).toBe(24);
    // the text does not match: not this frame
    expect(vrbSourceLine(PAPER, second!, 3, '    \\draw[nokey] (0,0) -- (1,1);')).toBeNull();
    expect(vrbSourceLine(PAPER, second!, 99, null)).toBeNull();
  });

  it('the line TeX showed, without its cut marks', () => {
    expect(contextLineText([lvl('<recently read>', '\\baz '), lvl('l.5', '    \\draw[green] (0,0) -- \\baz', ' (3,1.5);')])).toBe('    \\draw[green] (0,0) -- \\baz (3,1.5);');
    expect(contextLineText([lvl('l.9', '...long line \\x', ' more...')])).toBe('long line \\x more');
    expect(contextLineText([lvl('<argument>', 'x')])).toBeNull();
  });
});

describe('a frame that is not fragile: the error found in its body', () => {
  const frame = framesIn(TIKZ)[0]!;
  const line = (d: Diagnostic): number | null => {
    const at = placeInFrame(TIKZ, frame, d);
    return at === null ? null : lineOf(TIKZ, at);
  };
  const end = lvl('l.16', '\\end{frame}');

  it('with LaTeX’s context (\\errorcontextlines -1): the undefined control sequence, or the name in the message', () => {
    expect(line(diag('Undefined control sequence', 'main.tex', 16, [lvl('<recently read>', '\\foo '), end]))).toBe(7);
    expect(line(diag("Package pgfkeys Error: I do not know the key '/tikz/nokey' and I am going to ignore it. Perhaps you misspelled it.", 'main.tex', 16, [lvl('...', ''), end]))).toBe(8);
    expect(line(diag("Package PGF Math Error: Unknown function `foo' (in '{foo(2)}').", 'main.tex', 16, [lvl('...', ''), end]))).toBe(9);
    expect(line(diag("Package pgf Error: No shape named `zz' is known.", 'main.tex', 16, [lvl('...', ''), end]))).toBe(10);
    expect(line(diag("Package PGF Math Error: Unknown operator `x' or `x@' (in '1cmx').", 'main.tex', 16, [lvl('...', ''), end]))).toBe(14);
    // the body's own level on top: its text
    expect(line(diag('Undefined control sequence', 'main.tex', 16, [lvl('\\beamer@doifinframe', '...de at (1,1) {\\unknownmacro ', '}; \\draw (0,0) -- (1cmx,1)...'), end]))).toBe(13);
    // nothing to go by
    expect(line(diag('Package tikz Error: Giving up on this path. Did you forget a semicolon?.', 'main.tex', 16, [lvl('...', ''), end]))).toBeNull();
  });

  it('with the context raised (the picture session): the body’s level places every one', () => {
    const body = (before: string, after: string): ContextLevel[] => [lvl('...', ''), lvl('\\pgfkeys@x', '#1->\\pgfkeys@y '), lvl('\\beamer@doifinframe', before, after), end];
    expect(line(diag('Undefined control sequence', 'main.tex', 16, body('...(4,2); \\draw (0,0) -- \\foo ', '(1,1); \\draw [nokey] (0,0)...')))).toBe(7);
    expect(line(diag("Package pgfkeys Error: I do not know the key '/tikz/nokey'", 'main.tex', 16, body('...- \\foo (1,1); \\draw [nokey]', ' (0,0) -- (1,1); \\draw (0,...')))).toBe(8);
    expect(line(diag('Package pgf Error: No shape named `zz\' is known.', 'main.tex', 16, body('...o(2)}); \\draw (zz) -- (1,1)', '; \\draw (0,0) -- (1,1) \\dr...')))).toBe(10);
    // a missing semicolon: where TikZ noticed it, the next statement (as in a document without frames)
    expect(line(diag('Package tikz Error: Giving up on this path. Did you forget a semicolon?.', 'main.tex', 16, body('...\\draw (0,0) -- (1,1) \\draw ', '(0,0) -- (2,2); \\node at (...')))).toBe(12);
    // the body's start, after the macro's own tokens
    expect(line(diag('Undefined control sequence', 'main.tex', 16, body('\\beamer@doifinframe ->\\begin {beamer@frameslide}\\begin {tikzpicture} \\draw (0,0) rectangle (4,2); \\draw (0,0) -- \\foo ', '')))).toBe(7);
  });
});

describe('placeFrameDiagnostic (the paper’s session)', () => {
  const src = (files: Record<string, string>) => ({ jobname: 'main', text: (f: string) => files[f] ?? null, files: () => Object.keys(files), versionOf: () => 3 });

  it('a frame’s end: the line found, with a note', () => {
    const d = placeFrameDiagnostic(diag('Undefined control sequence', 'main.tex', 12, [lvl('<recently read>', '\\foo '), lvl('l.12', '\\end{frame}')]), src({ 'main.tex': PAPER }));
    expect(d.line).toBe(8);
    expect(d.help).toMatch(/TeX gave line 12, the frame's \\end\{frame\}/);
  });

  it('not found: at the frame’s first picture, never at \\end{frame}', () => {
    const d = placeFrameDiagnostic(diag('Missing number, treated as zero', 'main.tex', 12, [lvl('...', ''), lvl('l.12', '\\end{frame}')]), src({ 'main.tex': PAPER }));
    expect(d.line).toBe(6);
    expect(d.help).toMatch(/shown at the frame's first picture/);
    // a frame without a picture: where TeX said, with the frame's lines
    const plain = '\\begin{frame}\n  \\oops\n\\end{frame}\n';
    const e = placeFrameDiagnostic(diag('Missing number, treated as zero', 'main.tex', 3, [lvl('l.3', '\\end{frame}')]), src({ 'main.tex': plain }));
    expect(e.line).toBe(3);
    expect(e.help).toMatch(/lines 1 to 3/);
  });

  it('a fragile frame’s .vrb line: the frame’s source line', () => {
    const d = placeFrameDiagnostic(diag('Undefined control sequence', 'main.vrb', 5, [lvl('<recently read>', '\\baz '), lvl('l.5', '    \\draw[green] (0,0) -- \\baz', ' (3,1.5);')]), src({ 'main.tex': PAPER }));
    expect([d.file, d.line, d.version]).toEqual(['main.tex', 17, 3]);
    const e = placeFrameDiagnostic(diag("Package pgfkeys Error: I do not know the key '/tikz/nokey'", 'main.vrb', 3, [lvl('...', ''), lvl('l.3', '    \\draw[nokey]', ' (0,0) -- (1,1);')]), src({ 'main.tex': PAPER }));
    expect([e.file, e.line]).toEqual(['main.tex', 24]);
  });

  it('anything else as it is', () => {
    const d = diag('Undefined control sequence', 'main.tex', 8, [lvl('l.8', '\\foo')]);
    expect(placeFrameDiagnostic(d, src({ 'main.tex': PAPER }))).toBe(d);
    const other = diag('x', 'other.vrb', 2, []);
    expect(placeFrameDiagnostic(other, src({ 'main.tex': PAPER }))).toBe(other);
  });
});
