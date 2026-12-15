// The rule that predicts a `\bibcite` line from a `.bbl` (docs/05 §6 "Injectable lines"): it is
// used only when it gives back the lines the generation already has.
import { describe, expect, it } from 'vitest';
import { predictBibcites } from '../../src/generation/aux-lines.ts';

const bytes = (s: string) => new TextEncoder().encode(s);
const bbl = (items: string[]) => bytes(`\\begin{thebibliography}{9}\n\n${items.map((i) => `${i}\nText.\n`).join('\n')}\n\\end{thebibliography}\n`);

const alpha = '\\bibitem[Alpha(2001)]{alpha}';
const beta = '\\bibitem[{Beta \\emph{et~al.}(2002)Beta, Gamma, and\n  Delta}]{beta}';
const eps = '\\bibitem[Epsilon and Zeta(2003{\\natexlab{a}})]{eps}';
const lineAlpha = (n: number) => `\\bibcite{alpha}{{${n}}{2001}{{Alpha}}{{}}}`;
const lineBeta = (n: number) => `\\bibcite{beta}{{${n}}{2002}{{Beta \\emph  {et~al.}}}{{Beta, Gamma, and Delta}}}`;
const lineEps = (n: number) => `\\bibcite{eps}{{${n}}{2003{a}}{{Epsilon and Zeta}}{{}}}`;

describe('The rule for \\bibcite lines', () => {
  it('learns how a command of the labels is written, and gives the line of a new entry that uses it', () => {
    const next = bbl([alpha, '\\bibitem[{Aleph \\emph{et~al.}(1999)Aleph, Beth, and Gimel}]{aleph}', beta]);
    const got = predictBibcites(bbl([alpha, beta]), [lineAlpha(1), lineBeta(2)], next);
    expect(got?.get('b@aleph')).toBe('\\bibcite{aleph}{{2}{1999}{{Aleph \\emph  {et~al.}}}{{Aleph, Beth, and Gimel}}}');
    expect(got?.get('b@beta')).toBe(lineBeta(3));
    expect(got?.get('b@alpha')).toBe(lineAlpha(1));
  });

  it('leaves out an entry with a command it has not learnt, and still gives the others', () => {
    // \natexlab expands when written: neither way of writing a command gives the generation's line.
    const next = bbl([alpha, beta, eps, '\\bibitem[Eta(2004{\\natexlab{b}})]{eta}', '\\bibitem[Theta(2005)]{theta}']);
    const got = predictBibcites(bbl([alpha, beta, eps]), [lineAlpha(1), lineBeta(2), lineEps(3)], next);
    expect(got?.has('b@eta')).toBe(false);
    expect(got?.has('b@eps')).toBe(false);
    expect(got?.get('b@theta')).toBe('\\bibcite{theta}{{5}{2005}{{Theta}}{{}}}');
  });

  it('does not stand when a line it gives differs from the generation\'s', () => {
    expect(predictBibcites(bbl([alpha, beta]), [lineAlpha(1).replace('{Alpha}', '{ALPHA}'), lineBeta(2)], bbl([alpha, beta]))).toBeNull();
    // A label that is not natbib's, under the kernel's \bibitem: the label itself is the value.
    const got = predictBibcites(bbl(['\\bibitem[Kn84]{knuth}']), ['\\bibcite{knuth}{Kn84}'], bbl(['\\bibitem[La94]{lamport}', '\\bibitem[Kn84]{knuth}']));
    expect(got?.get('b@lamport')).toBe('\\bibcite{lamport}{La94}');
  });

  it('compares without the numbers when a .bbl taken early has moved them', () => {
    // The generation: the .bbl with `aleph` already in it, its line predicted, beta's line still the old one.
    const gen = bbl([alpha, '\\bibitem[Aleph(1999)]{aleph}', beta]);
    const have = [lineAlpha(1), '\\bibcite{aleph}{{2}{1999}{{Aleph}}{{}}}', lineBeta(2)];
    const got = predictBibcites(gen, have, bbl([alpha, '\\bibitem[Aleph(1999)]{aleph}', '\\bibitem[Bet(2000)]{bet}', beta]));
    expect(got?.get('b@bet')).toBe('\\bibcite{bet}{{3}{2000}{{Bet}}{{}}}');
    expect(got?.get('b@beta')).toBe(lineBeta(4));
  });

  it('numbers the kernel\'s entries, and refuses a .bbl whose entries are not all in the generation', () => {
    const k = (keys: string[]) => bbl(keys.map((x) => `\\bibitem{${x}}`));
    expect(predictBibcites(k(['a', 'c']), ['\\bibcite{a}{1}', '\\bibcite{c}{2}'], k(['a', 'b', 'c']))?.get('b@b')).toBe('\\bibcite{b}{2}');
    expect(predictBibcites(k(['a', 'c']), ['\\bibcite{a}{1}'], k(['a', 'b', 'c']))).toBeNull();
  });
});
