// Generators of LaTeX-like text for the property tests (docs/12-testing.md §4): words,
// commands, braces, inline mathematics, comments at line ends, bare %, \verb, \\, \item,
// nested environments, protected environments, blank lines, Unicode of different widths,
// and the awkward cases: trailing blanks, tabs, a backslash or control space ending a
// line, unbalanced braces, ^^, \obeylines, texforge: off.

import fc from 'fast-check';

const pick = <T>(xs: readonly T[]): fc.Arbitrary<T> => fc.constantFrom(...xs);

const plainWord = fc.stringMatching(/^[a-z]{1,9}$/);
const capWord = fc.stringMatching(/^[A-Z][a-z]{0,8}$/);

export const atom: fc.Arbitrary<string> = fc.oneof(
  { weight: 30, arbitrary: plainWord },
  { weight: 6, arbitrary: capWord },
  { weight: 6, arbitrary: fc.tuple(plainWord, pick(['.', ',', ';', ':', '?', '!', '.)', '.\'\'', '."', '.}', '?)', '...'])).map(([w, p]) => w + p) },
  { weight: 4, arbitrary: pick(['e.g.', 'i.e.', 'cf.', 'etc.', 'vs.', 'Dr.', 'Prof.', 'Fig.', 'Eq.', 'pp.', 'p.', 'No.', 'et al.', 'et~al.', 'J.', 'U.S.', 'USA\\@.', 'A.', 'Fig.~3', 'e.g.\\ the', 'Mr.~Smith']) },
  { weight: 3, arbitrary: pick(['2020', '3.5', '42.', '(see', 'above)', '``quoted\'\'', '`single\'', '"plain"', '--', '---', '[1]', '[a,', 'b]', 'x/y']) },
  { weight: 4, arbitrary: pick(['漢字', '日本語の文', 'café', 'e\u0301te\u0301', 'naïve', '😀', 'ｆｕｌｌ', 'Ελληνικά', 'Привет.', '中文。', 'Äpfel.', 'œuvre', 'ﬁne', '\u00a0x']) },
  { weight: 6, arbitrary: fc.tuple(pick(['emph', 'textbf', 'textit', 'texttt', 'mbox']), fc.array(plainWord, { minLength: 1, maxLength: 3 })).map(([c, ws]) => `\\${c}{${ws.join(' ')}}`) },
  { weight: 4, arbitrary: pick(['\\foo', '\\LaTeX{}', '\\TeX', '\\ ', '~', '\\,', 'a~b', '\\%', '50\\%', '\\&', '\\$', '\\{', '\\}', '\\_', '\\ldots', '\\dots{}', '\\@', '\\/', '\\-', '{}', '\\relax', '\\hfill', '\\protect\\foo']) },
  { weight: 6, arbitrary: pick(['$x$', '$a + b = c$', '$x_1, \\ldots, x_n$', '\\(x^2\\)', '$\\text{a b}$', '$\\mbox{if $x$ then}$', '$a$$b$', '$f(x) = \\sum_{i=1}^{n} a_i x^i + \\int_0^1 g(t) \\, dt + \\frac{p}{q} - \\sqrt{2}$', '$a \\\\ b$', '$\\{x\\}$', '$100\\%$']) },
  { weight: 4, arbitrary: pick(['\\verb|a  b|', '\\verb+%x+', '\\verb*|a b|', '\\verb!{!', '\\url{http://a.b/%7E}', '\\url|x y|', '\\href{http://x/%y}{link text}', '\\lstinline{a  b}', '\\lstinline[x]|y|', '\\path{a b}', '\\mintinline{c}{int  x;}', '\\Verb|a  b|', '\\Verb*|a b|', '\\Verb[x=y]|{|', '\\Verb{a  b}', '\\Verb |}|', '\\spverb|a b|', '\\spverb*!{!']) },
  { weight: 4, arbitrary: pick(['\\label{sec:a b}', '\\cite{a, b}', '\\ref{x}', '\\cite[p.~5]{key}', '\\citep[see][ch. 2]{a,b}', '\\eqref{eq:1}', '\\autoref{a b}', '\\input{x}', '\\includegraphics[width=3cm]{a b}', '\\index{word}']) },
  { weight: 3, arbitrary: fc.array(fc.oneof(plainWord, capWord.map((w) => w + '.')), { minLength: 1, maxLength: 6 }).map((ws) => `\\footnote{${ws.join(' ')}}`) },
  // groups over several lines, nested, for brace indentation: a line may begin inside them or with their `}`
  { weight: 3, arbitrary: fc.tuple(pick(['\\footnote{', '\\emph{', '\\todo[inline]{', '{\\small ', '\\textbf{', '\\marginpar{']), fc.array(fc.tuple(fc.oneof(plainWord, capWord.map((w) => w + '.'), pick(['\\emph{a\nb}', '\\textbf{x \\emph{y\n  z}}', '$\\frac{a}{b}$', '\\cite{k}', '\\verb|{|', '\\{', '\\}'])), pick([' ', ' ', ' ', '\n', '\n  ', '\n    ', '%\n', '\t\n'])), { minLength: 1, maxLength: 10 }), pick(['}', '%\n}', '\n}', '\n}}{x}', '}.']))
    .map(([open, ws, close]) => open + ws.map(([w, sp]) => w + sp).join('') + close) },
  { weight: 3, arbitrary: pick(['\\\\', '\\\\[2pt]', '\\\\*', '\\newline', '\\par', '\\noindent', '\\item', '\\item[x.]', '\\begin{small}', '\\end{small}', '\\[x\\]', '$$y$$', '\\begin{tabular}{l}a\\end{tabular}', '\\begin{verbatim}  v \\end{verbatim}']) },
  { weight: 1, arbitrary: pick(['{', '}', '$', '\\verb|x', '\\(', '[', ']', '^^', 'x^^41', '{\\obeylines a}', '{\\obeyspaces b  c}', '\\begin{x}', '\\end{x}', '\\section{T}']) },
  // shapes found by the real-world sweep
  { weight: 2, arbitrary: pick(['\\verb mp ', '\\verb -x=y ', '\\uncover<2->{\\item One.}', '\\only<3>{\\item Two}', '\\index{a!b c}', '\\index{a\nb}', '\\onslide<3->{', '\\pause', '\\label{x}%', '$\\text{x', 'y} z$', '\\restorecr']) },
);

/** A separator between two atoms: blanks, line ends with indentation, comments. */
export const sep: fc.Arbitrary<string> = fc.oneof(
  { weight: 40, arbitrary: fc.constant(' ') },
  { weight: 6, arbitrary: pick(['  ', '\t', ' \t ', '   ']) },
  { weight: 12, arbitrary: pick(['\n', '\n  ', '\n\t', ' \n', '\t\n    ', '  \n ']) },
  { weight: 3, arbitrary: pick(['%\n', ' % note\n', '% a comment. With Sentences.\n  ', '\t%\n\t']) },
  { weight: 1, arbitrary: pick(['\\\n', '\\ \n', '\\  \n', '\\\t\n']) },
);

/** A paragraph: atoms and separators. */
export const paragraph: fc.Arbitrary<string> = fc
  .array(fc.tuple(atom, sep), { minLength: 1, maxLength: 40 })
  .map((xs) => xs.map(([a, s]) => a + s).join('').replace(/[ \t\n%\\]+$/, (m) => (m.includes('\\') ? m : '')));

const indent = pick(['', '', '', ' ', '  ', '    ', '\t']);
const commentLine = fc.tuple(indent, pick(['%', '% ', '%% ', '%  ', '%%%']), fc.oneof(
  fc.array(fc.oneof(plainWord, capWord, atom), { minLength: 1, maxLength: 12 }).map((ws) => ws.join(' ')),
  pick(['\\begin{figure}', '  \\centering', '----------', 'TODO: fix', 'Note: this. And that.', 'texforge: offx', '']),
)).map(([i, p, b]) => i + p + b);

const verbatimBody = pick(['  a   b\n\tc\n', 'x % not a comment\n\n  y\n', '\\end{verb}\n  \\begin{itemize}\n', '']);

type Gen = fc.Arbitrary<string>;

function element(depth: number): Gen {
  const leaf: Array<{ weight: number; arbitrary: Gen }> = [
    { weight: 20, arbitrary: fc.tuple(indent, paragraph).map(([i, p]) => i + p) },
    { weight: 6, arbitrary: fc.array(commentLine, { minLength: 1, maxLength: 4 }).map((ls) => ls.join('\n')) },
    { weight: 6, arbitrary: fc.tuple(indent, pick(['\\section{Introduction}', '\\subsection*{A long title here}', '\\label{x}', '\\noindent', '\\par', '\\vspace{1em}', '\\centering', '\\caption{A caption. With a sentence.}', '\\maketitle', '\\newpage', '\\[', '\\]', '$$', '\\label{a} Text after a label.', '\\noindent Text after noindent.', '\\section{Multi\n  line} title', '\\newcommand{\\x}{%\n  y%\n}'])).map(([i, s]) => i + s) },
    // captions, a block of their own when their arguments close (docs/09 §3.2), structural when not
    { weight: 3, arbitrary: fc.tuple(indent, pick(['\\caption', '\\caption*', '\\caption[Short form]', '\\caption[A\nshort]', '\\captionof{figure}', '\\subcaption', '\\caption ', '\\caption *', '\\captionbox{x}[1cm]']), paragraph, pick(['}', '}', '}\\label{fig:a}', '} \\label{b}', '}%\n', '} and text after', '\n}', '\n  }\\label{c}', '}{\\includegraphics{a}}', '']))
      .map(([i, c, p, close]) => `${i}${c}{${p}${close}`) },
    { weight: 3, arbitrary: fc.tuple(indent, pick(['verbatim', 'lstlisting', 'comment', 'Verbatim', 'alltt']), verbatimBody, indent).map(([i, e, b, j]) => `${i}\\begin{${e}}\n${b}${j}\\end{${e}}`) },
    { weight: 3, arbitrary: fc.tuple(indent, pick(['equation', 'align*', 'tabular}{ll', 'tikzpicture', 'gather']), pick(['  a &= b \\\\\n  c &= d\n', 'x  =  y\n', '\n  z\n\n  w\n']), indent).map(([i, e, b, j]) => `${i}\\begin{${e}}\n${b}${j}\\end{${e.split('}')[0]}}`) },
    { weight: 2, arbitrary: fc.tuple(indent, pick(['\\[\n  a = b\n\\]', '$$\n  a  =  b\n$$', 'Text \\[ x \\] more text.', 'Before $$ y $$ after.', '\\[\n  x\n  \\] and text'])).map(([i, s]) => i + s) },
    { weight: 1, arbitrary: fc.tuple(paragraph, paragraph).map(([a, b]) => `% texforge: off\n${a}\n% texforge: on\n${b}`) },
    { weight: 1, arbitrary: paragraph.map((p) => `{\\obeylines\n${p}\n}`) },
  ];
  if (depth <= 0) return fc.oneof(...leaf);
  const inner = fc.array(element(depth - 1), { minLength: 1, maxLength: 3 }).map((es) => es.join('\n'));
  const list = fc.tuple(pick(['itemize', 'enumerate', 'description']), fc.array(fc.tuple(indent, pick(['\\item', '\\item[Label.]', '\\item ']), sep, paragraph, fc.option(inner, { freq: 3 })), { minLength: 1, maxLength: 4 }), indent, indent)
    .map(([env, items, i, j]) => `${i}\\begin{${env}}\n` + items.map(([ii, it, s, p, sub]) => `${ii}${it}${s.includes('%') ? ' ' : s}${p}` + (sub !== null ? '\n' + sub : '')).join('\n') + `\n${j}\\end{${env}}`);
  const env = fc.tuple(indent, pick(['quote', 'center', 'theorem', 'proof', 'small', 'minipage}{3cm']), inner, indent)
    .map(([i, e, body, j]) => `${i}\\begin{${e}}\n${body}\n${j}\\end{${e.split('}')[0]}}`);
  return fc.oneof(...leaf, { weight: 6, arbitrary: list }, { weight: 4, arbitrary: env });
}

const blankRun = pick(['\n\n', '\n\n', '\n  \n', '\n\n\n', '\n']);

/** A document body: elements separated by blank lines (or not). */
export const body: Gen = fc
  .array(fc.tuple(element(2), blankRun), { minLength: 1, maxLength: 6 })
  .map((es) => es.map(([e, b]) => e + b).join(''));

/** A whole document, sometimes with a preamble. */
export const doc: Gen = fc.oneof(
  { weight: 3, arbitrary: body },
  {
    weight: 1,
    arbitrary: fc.tuple(body, pick(['', '  \\usepackage{x}\n', '\\newenvironment{code}{\\verbatim}{\\endverbatim}\n', '\\MakeShortVerb{\\|}\n', '\\lstMakeShortInline[moredelim={[s][\\itshape]{<}{>}}]{|}\n', '{\\def\\x{\\lstMakeShortInline[a]}\\x |}\n'])).map(
      ([b, pre]) => `\\documentclass{article}\n${pre}\\begin{document}\n${b}\n\\end{document}\nafter  the end\n`,
    ),
  },
);

export const settingsArb = fc.record({
  column: fc.oneof(fc.constant(80), fc.integer({ min: 12, max: 100 })),
  indent: pick([2, 2, 0, 4, 1]),
  overflow: pick(['break', 'keep'] as const),
  indentStyle: pick(['space', 'space', 'space', 'tab'] as const),
  braceIndent: pick([true, true, true, false]),
  itemIndent: pick(['hanging', 'hanging', 'nested'] as const),
});
