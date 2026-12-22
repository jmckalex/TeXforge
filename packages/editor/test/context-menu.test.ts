/**
 * What a right click is on (src/context-menu.ts), for the editor's one context menu: a package or
 * class name, a label or a reference to one, a citation key; else nothing. `|` marks the position.
 */
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { contextTargetAt } from '../src/context-menu.ts';

const at = (marked: string, file = 'main.tex'): string | null => {
  const pos = marked.indexOf('|');
  const t = contextTargetAt(EditorState.create({ doc: marked.slice(0, pos) + marked.slice(pos + 1) }), pos, file);
  return t ? `${t.kind}:${t.key}` : null;
};

describe('contextTargetAt', () => {
  it('a label and every kind of reference to one', () => {
    expect(at('\\label{fig:|a}')).toBe('label:fig:a');
    expect(at('see \\ref{f|ig:a}.')).toBe('label:fig:a');
    expect(at('\\eqref{eq:|1}')).toBe('label:eq:1');
    expect(at('\\pageref{|sec:x}')).toBe('label:sec:x');
    expect(at('\\autoref{sec:x|}')).toBe('label:sec:x');
    expect(at('\\cref{a,|b}')).toBe('label:b');
    expect(at('\\Cref{a|,b}')).toBe('label:a');
    expect(at('\\nameref{s|ec}')).toBe('label:sec');
    expect(at('\\vref{tab:|t}')).toBe('label:tab:t');
    expect(at('\\begin{lstlisting}[label=lst:|one]\nx\n\\end{lstlisting}')).toBe('label:lst:one');
  });

  it('a citation key, in a list and in the .bib file', () => {
    expect(at('\\cite{lewis|1969}')).toBe('cite:lewis1969');
    expect(at('\\citep[p.~3]{nash1950, lew|is1969}')).toBe('cite:lewis1969');
    expect(at('\\textcites{a}{|b}')).toBe('cite:b');
    expect(at('@book{lewis|1969,\n  title = {Convention},\n}\n', 'refs.bib')).toBe('cite:lewis1969');
    expect(at('@incollection{ch, crossref = {lew|is1969}}\n', 'refs.bib')).toBe('cite:lewis1969');
  });

  it('a package or class name', () => {
    expect(at('\\usepackage{amsmath,sius|nitx}')).toBe('package:siusnitx');
    expect(at('\\RequirePackageWithOptions{x|color}')).toBe('package:xcolor');
    expect(at('\\PassOptionsToPackage{names}{xco|lor}')).toBe('package:xcolor');
    expect(at('\\documentclass[11pt]{art|icle}')).toBe('class:article');
    expect(at('\\LoadClassWithOptions{rep|ort}')).toBe('class:report');
    expect(at('\\PassOptionsToClass{a4paper}{art|icle}')).toBe('class:article');
  });

  it('elsewhere: nothing (the browser’s click)', () => {
    expect(at('Some pl|ain text.')).toBeNull();
    expect(at('\\section{Intro|duction}')).toBeNull();
    expect(at('\\r|ef{fig:a}')).toBeNull();
    expect(at('\\cite{lewis1969} a|nd')).toBeNull();
    expect(at('@book{x, title = {Conv|ention}}\n', 'refs.bib')).toBeNull();
    // a key in a file that is neither TeX nor a bibliography
    expect(at('\\ref{fig:|a}', 'notes.txt')).toBeNull();
  });
});
