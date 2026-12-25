/**
 * What a right click is on (src/context-menu.ts), for the editor's one context menu: a package or
 * class name, a label or a reference to one, a citation key; else nothing. And whether it is in a
 * picture Edit Picture opens (or one whose window is open). `|` marks the position.
 */
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { contextPictureAt, contextTargetAt } from '../src/context-menu.ts';
import { addPictureLink, pictureLinks, setPictureEditing } from '../src/picture-link.ts';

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

describe('contextPictureAt (Edit Picture in the menu)', () => {
  const pic = (marked: string, file = 'main.tex'): string | null => {
    const pos = marked.indexOf('|');
    const doc = marked.slice(0, pos) + marked.slice(pos + 1);
    const r = contextPictureAt(EditorState.create({ doc, extensions: [pictureLinks] }), pos, file);
    return r ? doc.slice(r.from, r.to) : null;
  };

  it('a tikzpicture, an inline \\tikz, plain TeX’s \\tikzpicture, its \\end line too', () => {
    expect(pic('A\n\\begin{tikzpicture}\n  \\draw (0,0) -- (1|,1);\n\\end{tikzpicture}\n')).toBe('\\begin{tikzpicture}\n  \\draw (0,0) -- (1,1);\n\\end{tikzpicture}');
    expect(pic('\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikz|picture}')).toBe('\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}');
    expect(pic('Text \\tikz \\fi|ll (0,0) circle (1pt); more.')).toBe('\\tikz \\fill (0,0) circle (1pt);');
    expect(pic('\\tikzpicture \\draw (0,0) -- (1|,1); \\endtikzpicture')).toBe('\\tikzpicture \\draw (0,0) -- (1,1); \\endtikzpicture');
  });

  it('a tikz-cd diagram (docs/24 stage C2)', () => {
    expect(pic('\\begin{tikzcd} A \\arr|ow[r] & B \\end{tikzcd}')).toBe('\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}');
  });

  it('not elsewhere, not another library’s diagram, a definition’s picture or a .bib file', () => {
    expect(pic('Plain| text.')).toBeNull();
    expect(pic('\\begin{circuitikz} \\dra|w (0,0) to[R] (2,0); \\end{circuitikz}')).toBeNull();
    expect(pic('\\newcommand{\\dot}{\\tikz \\fi|ll (0,0) circle (1pt);}')).toBeNull();
    expect(pic('\\begin{tikzpicture}\\draw (0,0) -- (1|,1);\\end{tikzpicture}', 'refs.bib')).toBeNull();
  });

  it('a picture whose window is open: its link’s range, as the window has it', () => {
    const doc = 'A \\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture} B';
    const from = doc.indexOf('\\begin');
    let s = EditorState.create({ doc, extensions: [pictureLinks] });
    s = s.update({ effects: addPictureLink.of({ id: 3, from, to: doc.indexOf(' B') }) }).state;
    // the \\end deleted meanwhile: the finder sees no picture, the link still holds the range
    s = s.update({ changes: { from: doc.indexOf('\\end'), to: doc.indexOf(' B') } }).state;
    expect(contextPictureAt(s, from + 5, 'main.tex')).toEqual({ from, to: doc.indexOf('\\end') });
  });

  it('none while the app holds the picture editor back (setPictureEditing), a window’s link included', () => {
    const doc = 'A \\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture} B';
    const from = doc.indexOf('\\begin');
    const s = EditorState.create({ doc, extensions: [pictureLinks] }).update({ effects: addPictureLink.of({ id: 3, from, to: doc.indexOf(' B') }) }).state;
    setPictureEditing(false);
    try {
      expect(contextPictureAt(s, from + 5, 'main.tex')).toBeNull();
      expect(pic('\\begin{tikzpicture}\\draw (0,0) -- (1|,1);\\end{tikzpicture}')).toBeNull();
    } finally {
      setPictureEditing(true);
    }
    expect(contextPictureAt(s, from + 5, 'main.tex')).toEqual({ from, to: doc.indexOf(' B') });
  });
});
