/**
 * Where labels and citation keys are written (key-sites.ts), for Edit → Rename Label or Citation
 * Key…: every occurrence in TeX sources and `.bib` files, comments marked, verbatim left out; the
 * key at the cursor; new names checked; the search pattern that finds the files.
 */

import { describe, expect, it } from 'vitest';
import { bibKeySites, keyProblem, keySearchPattern, keySiteAt, keySites, texKeySites, type KeySite } from '../src/key-sites.ts';

/** The sites of `key` in `text`, as `where:key` (with `%` for a comment and `!` for a definition), checked against the text. */
function sitesOf(text: string, key: string, kind?: 'label' | 'cite', file = 'a.tex'): string[] {
  const sites = keySites(text, file).filter((s) => s.key === key && (!kind || s.kind === kind));
  for (const s of sites) expect(text.slice(s.from, s.to)).toBe(s.key);
  return sites.map((s) => `${s.where}${s.role === 'definition' ? '!' : ''}${s.comment ? '%' : ''}`);
}

describe('labels in TeX sources', () => {
  it('finds the label and every kind of reference to it', () => {
    const text = String.raw`\section{Intro}\label{sec:a}
See \ref{sec:a}, \eqref{sec:a}, \pageref{sec:a}, \autoref{sec:a}, \nameref{sec:a},
\vref{sec:a}, \vpageref{sec:a}, \cref{sec:a}, \Cref{sec:a}, \labelcref{sec:a}, \zcref{sec:a}.
`;
    expect(sitesOf(text, 'sec:a')).toEqual(['label!', 'ref', 'eqref', 'pageref', 'autoref', 'nameref', 'vref', 'vpageref', 'cref', 'Cref', 'labelcref', 'zcref']);
  });

  it('finds keys in lists, ranges, optional arguments and starred forms', () => {
    const text = String.raw`\cref{a, sec:a ,b} \crefrange{sec:a}{z} \Crefrange{z}{sec:a} \ref*{sec:a} \autoref*{sec:a}
\hyperref[sec:a]{the section} \label[section]{sec:a} \zcref[S]{x,sec:a} \vrefrange{sec:a}{z}
\cref{a,
  sec:a}
`;
    expect(sitesOf(text, 'sec:a')).toEqual(['cref', 'crefrange', 'Crefrange', 'ref', 'autoref', 'hyperref', 'label!', 'zcref', 'vrefrange', 'cref']);
    // not a part of another key
    expect(sitesOf(text, 'sec')).toEqual([]);
  });

  it('marks keys in comments, and finds them there too', () => {
    const text = String.raw`\label{x} % was \ref{x}
%\label{x}
% \cref{a,
%   x}
\begin{comment}
\ref{x}
\end{comment}
50\% \ref{x}
`;
    expect(sitesOf(text, 'x')).toEqual(['label!', 'ref%', 'label!%', 'cref%', 'ref%', 'ref']);
  });

  it('reads a list broken by a comment', () => {
    expect(sitesOf('\\cref{a,% note\n  x}', 'x')).toEqual(['cref']);
    expect(sitesOf('\\cref{a,% note \\ref{x}\n  b}', 'x')).toEqual(['ref%']);
  });

  it('leaves verbatim text alone', () => {
    const text = String.raw`\begin{verbatim}
\label{x} \ref{x}
% \ref{x}
\end{verbatim}
\verb|\ref{x}| \verb*+\cite{x}+
\begin{lstlisting}[language=TeX]
\ref{x}
\end{lstlisting}
\begin{minted}{latex}
\ref{x}
\end{minted}
\ref{x}`;
    expect(sitesOf(text, 'x')).toEqual(['ref']);
  });

  it('finds labels given as label= in listings and tcolorbox options', () => {
    const text = String.raw`\begin{lstlisting}[language=C, label=lst:x, caption={A, B}]
int x; \label{no}
\end{lstlisting}
\lstinputlisting[label={lst:x}]{a.c}
\begin{tcolorbox}[title=T, label = lst:x]\end{tcolorbox}
\begin{Verbatim}[label=lst:x]
\end{Verbatim}
\begin{enumerate}[label=lst:x]\end{enumerate}
\ref{lst:x}`;
    expect(sitesOf(text, 'lst:x')).toEqual(['lstlisting label=!', 'lstinputlisting label=!', 'tcolorbox label=!', 'ref']);
    expect(sitesOf(text, 'no')).toEqual([]);
  });

  it('does not take macro parameters, stars or braces for keys', () => {
    expect(texKeySites('\\newcommand\\fig[1]{\\ref{fig:#1}} \\nocite{*} \\ref{\\x}').map((s) => s.key)).toEqual([]);
  });
});

describe('citations in TeX sources', () => {
  it('finds every citation command, after optional arguments and in lists', () => {
    const text = String.raw`\cite{k} \cite[p.~3]{k} \citep[see][12]{a,k} \citet*{k} \citealp{k} \citeauthor{k} \citeyear{k}
\parencite{k} \textcite{k} \autocite[3]{k} \footcite{k} \Textcite{k} \nocite{k} \citetalias{k} \bibentry{k}
\cites(see)()[1]{a}[2]{k} \textcites{a}{b}{k}
\cite[prefix={See }, page=42]{k}
`;
    expect(sitesOf(text, 'k', 'cite')).toEqual([
      'cite', 'cite', 'citep', 'citet', 'citealp', 'citeauthor', 'citeyear', 'parencite', 'textcite', 'autocite', 'footcite', 'Textcite', 'nocite', 'citetalias', 'bibentry', 'cites', 'textcites', 'cite',
    ]);
  });

  it('takes the key, not the volume, of a volume citation', () => {
    expect(sitesOf('\\volcite[see]{2}[45]{k} \\volcite{k}{a}', 'k')).toEqual(['volcite']);
    expect(sitesOf('\\volcite{2}[45]{k}', '2')).toEqual([]);
  });

  it('finds \\bibitem as a definition, and keeps labels and citations apart', () => {
    const text = '\\begin{thebibliography}{9}\n\\bibitem[Lewis(1969)]{k} D. Lewis.\n\\end{thebibliography}\n\\label{k}\\cite{k}';
    expect(sitesOf(text, 'k', 'cite')).toEqual(['bibitem!', 'cite']);
    expect(sitesOf(text, 'k', 'label')).toEqual(['label!']);
  });

  it('reads a .bib written by filecontents', () => {
    const text = '\\begin{filecontents}[overwrite]{refs.bib}\n@book{k, title = {T}}\n\\end{filecontents}\n\\begin{filecontents*}{x.txt}\n@book{k,}\n\\end{filecontents*}\\cite{k}';
    expect(sitesOf(text, 'k')).toEqual(['@book!', 'cite']);
  });
});

describe('.bib files', () => {
  it('finds entry keys and the fields that name other entries', () => {
    const bib = String.raw`@string{k = "not a key"}
@book{k,
  title = {Main},
}
@inbook{part,
  crossref = {k},
  note = {See \cite{k}},
}
@inbook{part2, crossref = "k", xref = k}
@article{x, xdata = {a, k}, related = {k,b}, ids = {k2, old}}
@set{s, entryset = {part, k}}
@comment{@book{k,}}
@preamble{"\newcommand{\k}{}"}
@Book(k3, title = "T")
`;
    expect(sitesOf(bib, 'k', 'cite', 'refs.bib')).toEqual(['@book!', 'crossref', 'cite', 'crossref', 'xref', 'xdata', 'related', 'entryset']);
    expect(sitesOf(bib, 'old', 'cite', 'refs.bib')).toEqual(['ids!']);
    expect(sitesOf(bib, 'k3', 'cite', 'refs.bib')).toEqual(['@book!']);
  });

  it('marks commented-out entries', () => {
    const bib = '% @book{k,\n%   crossref = {k},\n% }\n@book{k, year = 2000}\n';
    expect(sitesOf(bib, 'k', 'cite', 'refs.bib')).toEqual(['@book!%', 'crossref%', '@book!']);
  });

  it('gets past values with braces, quotes and concatenation', () => {
    const bib = '@article{a, title = {A {B} "c"}, author = "D {"}E" # " and F", month = jan,\n journal = {X}}\n@article{k, crossref={a}}';
    expect(bibKeySites(bib).map((s) => `${s.key}:${s.where}`)).toEqual(['a:@article', 'k:@article', 'a:crossref']);
  });
});

describe('the key at the cursor', () => {
  const at = (marked: string, file = 'a.tex'): KeySite | null => {
    const pos = marked.indexOf('|');
    return keySiteAt(marked.slice(0, pos) + marked.slice(pos + 1), pos, file);
  };
  it('finds labels, references, citations and entry keys', () => {
    expect(at('\\label{fi|g:a}')).toMatchObject({ kind: 'label', key: 'fig:a', role: 'definition' });
    expect(at('\\label{fig:a|}')).toMatchObject({ key: 'fig:a' });
    expect(at('\\cref{a,|b}')).toMatchObject({ kind: 'label', key: 'b' });
    expect(at('\\citep[p.~2]{x,|y}')).toMatchObject({ kind: 'cite', key: 'y' });
    expect(at('@book{le|wis,\n}', 'r.bib')).toMatchObject({ kind: 'cite', key: 'lewis', role: 'definition' });
    expect(at('@book{a, crossref = {le|wis}}', 'r.bib')).toMatchObject({ kind: 'cite', key: 'lewis', role: 'reference' });
    expect(at('plain| text')).toBeNull();
    expect(at('\\begin{verbatim}\\ref{|x}\\end{verbatim}')).toBeNull();
  });
});

describe('new names', () => {
  it('refuses characters that would break the key', () => {
    expect(keyProblem('label', 'fig:new-1')).toBeNull();
    expect(keyProblem('label', 'sec:é')).toBeNull();
    expect(keyProblem('label', '')).toMatch(/Type/);
    expect(keyProblem('label', 'a b')).toMatch(/spaces/);
    expect(keyProblem('label', 'a,b')).toMatch(/“,”/);
    expect(keyProblem('label', 'a}')).toMatch(/“}”/);
    expect(keyProblem('cite', 'lewis1969a')).toBeNull();
    expect(keyProblem('cite', 'Lewis:1969/conv')).toBeNull();
    expect(keyProblem('cite', 'a(b)')).toMatch(/“\(”/);
    expect(keyProblem('cite', 'a=b')).toMatch(/“=”/);
    expect(keyProblem('cite', 'a%b')).toMatch(/“%”/);
    expect(keyProblem('cite', 'x'.repeat(201))).toMatch(/200/);
  });
});

describe('the search pattern', () => {
  const matches = (text: string, key: string): number[] => [...text.matchAll(new RegExp(keySearchPattern(key), 'gmu'))].map((m) => m.index!);
  it('matches keys where keys are written, and nothing in running text', () => {
    const text = '\\cite{k} \\cite{a, k} @book{k,\n crossref = k,\n ids = {x,k}} a k b \\cite{kk} label=k] \\cite{a,% c\n  k}';
    const found = matches(text, 'k');
    expect(found.map((i) => text.slice(i - 1, i + 2))).toEqual(['{k}', ' k}', '{k,', ' k,', ',k}', '=k]', ' k}']);
    // every site of the scanner is among the matches (a closed file's replacement needs it)
    for (const s of texKeySites(text).filter((x) => x.key === 'k')) expect(found).toContain(s.from);
  });
  it('escapes the key', () => {
    expect(matches('\\ref{a.b} \\ref{axb}', 'a.b')).toEqual([5]);
  });
});
