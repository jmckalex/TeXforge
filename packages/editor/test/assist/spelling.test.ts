/**
 * Which words are prose, over the real tokeniser (latex.ts): what the spell checker is asked
 * about, and what it never is (src/assist/spell-words.ts, src/assist/spelling.ts).
 */

import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { latex } from '../../src/latex.ts';
import { proseWords } from '../../src/assist/spell-words.ts';
import { markedWords, spellcheckOn, spelling, wordsOf, type SpellChecker } from '../../src/assist/spelling.ts';

function words(text: string): string[] {
  const state = EditorState.create({ doc: text, extensions: [latex()] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return wordsOf(state, 0, state.doc.length).map((w) => w.word);
}

describe('prose words', () => {
  it('running text is checked; command names are not', () => {
    expect(words('The \\emph{quick} brown fox \\textbf{jumps} over.')).toEqual(['The', 'quick', 'brown', 'fox', 'jumps', 'over']);
  });

  it('the arguments of \\ref, \\cite, \\label, \\input, \\includegraphics, \\usepackage, \\begin, \\end and their kind are not', () => {
    const text = [
      '\\documentclass[a4paper]{artcle}',
      '\\usepackage[utf8]{inputenc,amsmth}',
      'See \\ref{fig:plt} and \\eqref{eq:enrgy}, \\cref{sec:intro}, \\autoref{tab:resuts}.',
      'As \\cite[p.~5]{smth2001,jnes} and \\citep{knuh} and \\parencite[see][]{lampot} show.',
      '\\label{sec:concluson} \\input{chaptr} \\include{appendx} \\includegraphics[width=\\linewidth]{figres/plott.pdf}',
      '\\begin{figure}[htbp] Words here \\end{figure} \\bibliography{refrences}',
      '\\begin{tabular}{lrr} cell \\end{tabular}',
    ].join('\n');
    expect(words(text)).toEqual(['See', 'and', 'As', 'and', 'and', 'show', 'Words', 'here', 'cell']);
  });

  it('mathematics, verbatim, \\url and code environments are not', () => {
    const text = [
      'Let $x = \\alpha + bcd$ and \\(eff\\) and \\[ghij\\] be given.',
      '\\begin{equation} wxyz = \\mathrm{abcde} \\end{equation}',
      '\\begin{align} pqrs &= tuvw \\end{align}',
      'Code: \\verb|fnctn(x)| and \\url{http://example.org/pth} and \\href{http://x.org/qq}{the site}.',
      '\\begin{verbatim}',
      'nonsens wrds here',
      '\\end{verbatim}',
      '\\begin{tikzpicture} \\node[draw] at (0,0) {nde}; \\end{tikzpicture}',
      'Done.',
    ].join('\n');
    expect(words(text)).toEqual(['Let', 'and', 'and', 'be', 'given', 'Code', 'and', 'and', 'the', 'site', 'Done']);
  });

  it('comments are prose, their commands are not; magic comments are not', () => {
    expect(words('% !TEX program = lualatex\ntext % a remark about \\foo{bar} and \\ref{baz}\n')).toEqual(['text', 'a', 'remark', 'about', 'bar', 'and'].filter((w) => w.length > 1));
  });

  it('accents written in TeX make one word; discretionary hyphens are taken out', () => {
    const w = proseWords('G\\"odel and Erd\\H{o}s and {\\"U}ber and na\\"{\\i}ve and hy\\-phen\\-ation and stra\\ss e.');
    expect(w.map((x) => x.word)).toEqual(['Gödel', 'and', 'Erdős', 'and', 'Über', 'and', 'naïve', 'and', 'hyphenation', 'and', 'straße']);
    // the mark covers what is written
    expect(w[0]).toMatchObject({ from: 0, to: 7 });
  });

  it('names and paths are not: file names, dotted names, e-mail addresses, words next to digits, acronyms, CamelCase', () => {
    expect(words('Open main.tex or figures/plot.png, mail me@example.org, use MP3 and h264, NASA and TeXforge, www.example.org and https://x.org/abc.')).toEqual(['Open', 'or', 'mail', 'use', 'and', 'and', 'and']);
  });

  it("apostrophes inside words and TeX's quotes", () => {
    expect(words("``Don't'' it's the students' work")).toEqual(["Don't", "it's", 'the', 'students', 'work']);
  });

  it('short titles and item labels are prose; other options are not', () => {
    expect(words('\\section[Shrt]{Long titel} \\item[Trm] x \\foo[opton]{argment}')).toEqual(['Shrt', 'Long', 'titel', 'Trm', 'argment']);
  });

  it('definitions are not prose', () => {
    expect(words('\\newcommand{\\vect}[1]{\\mathbf{#1} blah} \\def\\foo#1{bar #1} after')).toEqual(['after']);
  });

  // 0.1.0-beta.2 to beta.4 hung the window here: the scan asked for a word where the word reader
  // read nothing, and asked again at the same place (found by the owner, in a figure's caption).
  it('a brace or a command that only looks like an accent or a letter command is passed, never read twice', () => {
    const raw = String.raw;
    expect(words(raw`\caption{\label{fig:basic}%` + '\n  Illustration of the model.}')).toEqual(['Illustration', 'of', 'the', 'model']);
    expect(words(raw`{\large A big title} and {\ldots} and {\linewidth} here`)).toEqual(['big', 'title', 'and', 'and', 'here']);
    expect(proseWords(raw`{\omega} {\oe} {\aa} {\l`).map((x) => x.word)).toEqual([]);
    // a document's own \v, \c, \t with an argument that is no single letter
    expect(proseWords(raw`a \c{abc} and \t{oo} and \v{xyz} end`).map((x) => x.word)).toEqual(['abc', 'and', 'oo', 'and', 'xyz', 'end']);
    expect(proseWords(raw`an accent \'{ol} and \"{} and \^{\prime} end`).map((x) => x.word)).toEqual(['an', 'accent', 'ol', 'and', 'and', 'end']);
    // the real accents still make one word
    expect(proseWords(raw`P\'olya and {\o}re and \c{c}a`).map((x) => x.word)).toEqual(['Pólya', 'and', 'øre', 'and', 'ça']);
  });

  it('the scan ends on any text: every string of TeX\'s awkward characters, 20,000 of them', () => {
    const alphabet = ['\\', '{', '}', '[', ']', "'", '"', '^', '`', '~', '=', '.', '%', '$', '-', ' ', '\n', 'a', 'o', 'l', 'c', 'v', 't', 'u', 'i', 's', 'e', 'L', 'O', 'begin', 'end', 'def', 'cite', 'ref', '1', ':', '/', '@', '_', '’'];
    let seed = 20261214;
    const rnd = (n: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    let total = 0;
    for (let k = 0; k < 20_000; k++) {
      let t = '';
      for (let j = 0, len = 1 + rnd(24); j < len; j++) t += alphabet[rnd(alphabet.length)];
      for (const w of proseWords(t)) {
        expect(w.from).toBeGreaterThanOrEqual(0);
        expect(w.to).toBeLessThanOrEqual(t.length);
        expect(w.to).toBeGreaterThan(w.from);
        total++;
      }
    }
    expect(total).toBeGreaterThan(1000);
  });
});

describe('the marks', () => {
  it('start empty and hold only words the checker refuses (a stub checker; the real one is in e2e:assist)', () => {
    const checker: SpellChecker = { misspelt: (ws) => ws.map((w) => w === 'wrod'), suggestions: () => ['word'], menu: async () => null };
    const state = EditorState.create({ doc: 'A wrod here.', extensions: [latex(), spelling(checker), spellcheckOn.of(true)] });
    expect(markedWords(state)).toEqual([]);
  });
});
