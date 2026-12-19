/**
 * Hover previews of references (ref-preview.ts): the reference and the key under a position, and
 * the source block a label belongs to.
 */

import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { labelBlock, labelOffset, referenceAt } from '../src/ref-preview.ts';

/** The reference at the first `|` of `marked` (the mark taken out). */
function at(marked: string): ReturnType<typeof referenceAt> {
  const pos = marked.indexOf('|');
  return referenceAt(marked.slice(0, pos) + marked.slice(pos + 1), pos);
}
const keyAt = (marked: string): string | null => at(marked)?.key ?? null;

describe('referenceAt', () => {
  it('finds the key under the pointer in a cross-reference', () => {
    expect(at('see \\eqref{eq:|x} above')).toMatchObject({ kind: 'ref', command: 'eqref', key: 'eq:x' });
    expect(keyAt('see \\ref{|fig:a}.')).toBe('fig:a');
    expect(keyAt('see \\ref{fig:a|}.')).toBe('fig:a');
    expect(keyAt('\\autoref{sec:intro|}')).toBe('sec:intro');
    expect(keyAt('\\pageref{x|}')).toBe('x');
    expect(keyAt('\\nameref{x|}')).toBe('x');
    expect(keyAt('\\vref{x|}')).toBe('x');
    // the key's place, for the tooltip
    const r = referenceAt('see \\ref{fig:a}.', 10)!;
    expect([r.from, r.to]).toEqual([9, 14]);
    expect([r.spanFrom, r.spanTo]).toEqual([9, 14]);
  });

  it('takes the key under the pointer from a list of keys', () => {
    expect(keyAt('\\cref{a, |bb,c}')).toBe('bb');
    expect(keyAt('\\cref{a,b|b,c}')).toBe('bb');
    expect(keyAt('\\cref{a,bb,c|}')).toBe('c');
    expect(keyAt('\\Cref{|a,bb}')).toBe('a');
    // on a comma or a space: the nearest key
    expect(keyAt('\\cref{a,|  bb}')).toBe('a');
    expect(keyAt('\\cref{a,  |bb}')).toBe('bb');
  });

  it('on the command or its options: the first key', () => {
    const r = at('\\ci|tep[see][p.~3]{knuth,lamport}')!;
    expect(r).toMatchObject({ kind: 'cite', command: 'citep', key: 'knuth' });
    expect(r.spanFrom).toBe(0);
    expect(keyAt('\\citep[p.~|3]{knuth,lamport}')).toBe('knuth');
    expect(keyAt('\\cite[p.~3]{a,|b}')).toBe('b');
    expect(keyAt('\\cite[p.~3]{a|,b}')).toBe('a');
    expect(keyAt('|\\eqref{eq:x}')).toBe('eq:x');
  });

  it('knows starred forms, and natbib and biblatex citations', () => {
    expect(at('\\cref*{a|}')).toMatchObject({ command: 'cref', key: 'a' });
    expect(at('\\citet*{|k}')).toMatchObject({ kind: 'cite', command: 'citet', key: 'k' });
    for (const c of ['cite', 'citep', 'citet', 'citealp', 'citeauthor', 'citeyear', 'parencite', 'textcite', 'autocite', 'footcite', 'Textcite', 'smartcite', 'fullcite', 'Citep']) {
      expect(at(`\\${c}{x|y}`), c).toMatchObject({ kind: 'cite', key: 'xy' });
    }
    // biblatex: pre- and postnotes, several groups
    expect(keyAt('\\parencite[see][12]{|a}')).toBe('a');
    expect(keyAt('\\cites[12]{a}[34]{|b}')).toBe('b');
    expect(keyAt('\\cites{a}{b|}')).toBe('b');
    expect(keyAt('\\crefrange{a}{|b}')).toBe('b');
    // hyperref's \hyperref[label]{text}
    expect(keyAt('\\hyperref[sec:|x]{the section}')).toBe('sec:x');
  });

  it('a list of keys over two lines', () => {
    expect(keyAt('\\citep{alpha,\n  be|ta}')).toBe('beta');
  });

  it('nothing outside reference commands, in comments, or for no label', () => {
    expect(keyAt('plain |text')).toBeNull();
    expect(keyAt('\\textbf{bo|ld}')).toBeNull();
    expect(keyAt('% see \\ref{a|}')).toBeNull();
    expect(keyAt('\\% see \\ref{a|}')).toBe('a');
    expect(keyAt('\\nocite{|*}')).toBeNull();
    expect(keyAt('\\newcommand{\\eq}[1]{\\eqref{|#1}}')).toBeNull();
    expect(keyAt('\\ref{a} and |more')).toBeNull();
    expect(keyAt('\\citestyle{a|uthoryear}')).toBeNull();
    expect(keyAt('\\ref{}|')).toBeNull();
    // a paragraph's end between: not the reference's
    expect(keyAt('\\ref{a\n\nb|}')).toBeNull();
    // \\ref is a line break and the word "ref"; \\\ref is a line break and a reference
    expect(keyAt('a\\\\ref{x|}')).toBeNull();
    expect(keyAt('a\\\\\\ref{x|}')).toBe('x');
  });

  it('works on a CodeMirror document, far from its start', () => {
    const pad = 'x'.repeat(5000);
    const doc = Text.of([pad, 'as in \\eqref{eq:far} we see']);
    const pos = pad.length + 1 + 'as in \\eqref{eq:f'.length;
    expect(referenceAt(doc, pos)).toMatchObject({ key: 'eq:far', from: pad.length + 1 + 13 });
  });
});

describe('labelBlock', () => {
  const block = (src: string, key: string): ReturnType<typeof labelBlock> => labelBlock(src, src.indexOf(`\\label{${key}}`));

  it('an equation, an align, a figure, a table, a theorem', () => {
    const src = [
      '\\section{Intro}\\label{sec:a}', // 1
      'Text.', // 2
      '\\begin{equation}', // 3
      '  E = mc^2 \\label{eq:x}', // 4
      '\\end{equation}', // 5
      '\\begin{align}', // 6
      '  a &= b \\label{eq:a1} \\\\', // 7
      '  c &= d \\label{eq:a2}', // 8
      '\\end{align}', // 9
      '\\begin{figure}[t]', // 10
      '  \\centering', // 11
      '  \\begin{tabular}{c} x \\end{tabular}', // 12
      '  \\caption{A figure.}\\label{fig:a}', // 13
      '\\end{figure}', // 14
      '\\begin{table}', // 15
      '  \\begin{tabular}{cc}', // 16
      '  a & b \\label{tab:inner}\\\\', // 17
      '  \\end{tabular}', // 18
      '\\end{table}', // 19
      '\\begin{theorem}[Big]\\label{thm:a}', // 20
      '  Every thing.', // 21
      '\\end{theorem}', // 22
    ].join('\n');
    expect(block(src, 'eq:x')).toEqual({ kind: 'equation', from: 3, to: 5, line: 4 });
    expect(block(src, 'eq:a1')).toEqual({ kind: 'align', from: 6, to: 9, line: 7 });
    expect(block(src, 'eq:a2')).toEqual({ kind: 'align', from: 6, to: 9, line: 8 });
    expect(block(src, 'fig:a')).toEqual({ kind: 'figure', from: 10, to: 14, line: 13 });
    // a label in a table's body belongs to the table
    expect(block(src, 'tab:inner')).toEqual({ kind: 'table', from: 15, to: 19, line: 17 });
    expect(block(src, 'thm:a')).toEqual({ kind: 'theorem', from: 20, to: 22, line: 20 });
    expect(block(src, 'sec:a')).toEqual({ kind: 'section', from: 1, to: 1, line: 1 });
  });

  it('a heading with its label on the next line, a starred heading, a short title', () => {
    const src = 'Before.\n\n\\subsection*[Short]{A long\n  title}\n  \\label{sec:b}\nText after.';
    expect(block(src, 'sec:b')).toEqual({ kind: 'subsection', from: 3, to: 5, line: 5 });
    // text between the heading and the label: the label is in running text
    const src2 = '\\section{A}\nSome words. \\label{p:x}';
    expect(block(src2, 'p:x')).toEqual({ kind: '', from: 2, to: 2, line: 2 });
  });

  it('split and cases inside an equation; equations inside a theorem', () => {
    const src = '\\begin{theorem}\nWe have\n\\begin{equation}\n\\begin{split}\na &= b \\label{eq:s}\n\\end{split}\n\\end{equation}\n\\end{theorem}';
    expect(block(src, 'eq:s')).toEqual({ kind: 'equation', from: 3, to: 7, line: 5 });
  });

  it('an item of a list', () => {
    const src = '\\begin{enumerate}\n\\item First \\label{it:a}\n  more\n\\item Second\n\\end{enumerate}';
    expect(block(src, 'it:a')).toEqual({ kind: 'item', from: 2, to: 3, line: 2 });
    const nested = '\\begin{enumerate}\n\\item One\n\\begin{itemize}\n\\item in\n\\end{itemize}\n\\item Two \\label{it:b}\n\\end{enumerate}';
    expect(block(nested, 'it:b')).toEqual({ kind: 'item', from: 6, to: 6, line: 6 });
  });

  it('skips comments and verbatim', () => {
    const src = '% \\begin{figure}\n\\begin{verbatim}\n\\begin{table}\n\\end{verbatim}\nText \\label{p:y}';
    expect(block(src, 'p:y')).toEqual({ kind: '', from: 5, to: 5, line: 5 });
    const nested = '\\begin{equation}\n% \\end{equation}\nx \\label{eq:c}\n\\end{equation}';
    expect(block(nested, 'eq:c')).toEqual({ kind: 'equation', from: 1, to: 4, line: 3 });
  });

  it('labelOffset finds the label on its line, or anywhere', () => {
    const src = 'a\n% \\label{k}\n\\label{k}\nb \\label{ k }';
    expect(labelOffset(src, 'k', 3)).toBe(src.indexOf('\\label{k}\nb'));
    expect(labelOffset(src, 'k', 4)).toBe(src.indexOf('\\label{ k }'));
    expect(labelOffset(src, 'k', 9)).toBe(src.indexOf('\\label{k}\nb'));
    expect(labelOffset(src, 'z', 1)).toBe(-1);
    expect(labelOffset('\\label{a.b}', 'a.b', 1)).toBe(0);
    expect(labelOffset('\\label{axb}', 'a.b', 1)).toBe(-1);
  });
});
