/**
 * The graphics files' modes (docs/21) on editor states: MetaPost's, Metafont's and PostScript's tokens,
 * folding, indentation, completion, no hard wrap, spelling only in comments, and the language
 * chosen by a file's name.
 */
import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { ensureSyntaxTree, foldable, getIndentation } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { notProse } from '../src/assist/spelling.ts';
import { metafont, metafontCompletion } from '../src/metafont/index.ts';
import { metapost, metapostCompletion } from '../src/metapost/index.ts';
import { postscript, postscriptCompletion } from '../src/postscript/index.ts';
import { languageOfFile } from '../src/setup.ts';
import { wrapPaused, wrapSettings } from '../src/wrap.ts';

const tokenAt = (s: EditorState, at: number): string => ensureSyntaxTree(s, s.doc.length, 5000)!.resolveInner(at, 1).name;
const tokenOf = (s: EditorState, text: string, nth = 0): string => {
  let at = -1;
  for (let k = 0; k <= nth; k++) at = s.doc.toString().indexOf(text, at + 1);
  return tokenAt(s, at + Math.min(1, text.length - 1));
};
const complete = (s: EditorState, source: (cx: CompletionContext) => CompletionResult | null, pos = s.doc.length) => source(new CompletionContext(s, pos, false));

describe('the language of a file', () => {
  it('goes by its name', () => {
    expect(['a.tex', 'b.bib', 'c.mp', 'd.ps', 'e.EPS', 'f.sty', 'g.mf'].map(languageOfFile)).toEqual(['latex', 'bibtex', 'metapost', 'postscript', 'postscript', 'latex', 'metafont']);
  });
});

describe('MetaPost', () => {
  const doc = `% a figure
input boxes;
def mydot(expr p) =
  drawdot p withpen pencircle scaled 4pt
enddef;
beginfig(1);
  draw (0,0)--(3cm,1.5cm) withcolor red;
  label(btex $\\alpha$ draw etex, z1);
  for i=1 upto 3:
    mydot((i*1cm, 0));
  endfor
endfig;
end
`;
  const s = EditorState.create({ doc, extensions: [metapost()] });

  it('colours comments, keywords, commands, values, units, strings and TeX material', () => {
    expect(tokenOf(s, '% a figure')).toBe('comment');
    expect(tokenOf(s, 'beginfig')).toBe('keyword');
    expect(tokenOf(s, 'draw (0')).toBe('command');
    expect(tokenOf(s, 'pencircle')).toBe('atom');
    expect(tokenOf(s, 'cm,')).toBe('unit');
    expect(tokenOf(s, '1.5')).toBe('number');
    expect(tokenOf(s, '$\\alpha$')).toBe('tex');
    // a MetaPost word inside btex … etex is TeX's
    expect(tokenOf(s, 'draw etex')).toBe('tex');
    expect(tokenOf(s, 'z1')).toBe('variableName');
  });

  it('folds figures, macros and loops to their closing word, which stays in view', () => {
    const line = (n: number) => s.doc.line(n);
    const fig = foldable(s, line(6).from, line(6).to);
    expect(fig).toEqual({ from: line(6).to, to: line(11).to });
    expect(foldable(s, line(3).from, line(3).to)).toEqual({ from: line(3).to, to: line(4).to });
    expect(foldable(s, line(9).from, line(9).to)).toEqual({ from: line(9).to, to: line(10).to });
    expect(foldable(s, line(7).from, line(7).to)).toBeNull();
  });

  it('indents by blocks', () => {
    expect(getIndentation(s, s.doc.line(7).from)).toBe(2);
    expect(getIndentation(s, s.doc.line(10).from)).toBe(4);
    expect(getIndentation(s, s.doc.line(12).from)).toBe(0);
  });

  it("completes MetaPost's words and the file's own macros, not in a comment", () => {
    const t = EditorState.create({ doc: doc + 'myd', extensions: [metapost()] });
    expect(complete(t, metapostCompletion)!.options.map((o) => o.label)).toContain('mydot');
    const u = EditorState.create({ doc: 'beginfig(1); withc', extensions: [metapost()] });
    expect(complete(u, metapostCompletion)!.options.map((o) => o.label)).toContain('withcolor');
    const v = EditorState.create({ doc: '% withc', extensions: [metapost()] });
    expect(complete(v, metapostCompletion)).toBeNull();
  });

  it('is never hard-wrapped, and only its comments are prose', () => {
    expect(s.facet(wrapSettings).mode).toBe('soft');
    expect(s.facet(wrapPaused)).toMatch(/MetaPost/);
    const regions = notProse(s, 0, s.doc.length);
    // the comment's words are prose, the code's are not
    expect(regions.some((r) => r.from <= doc.indexOf('beginfig') && r.to >= doc.indexOf('beginfig') + 8)).toBe(true);
    expect(regions.some((r) => r.from <= 2 && r.to >= 10)).toBe(false);
  });
});

describe('Metafont', () => {
  const doc = `% a made-up character
mode_setup; font_size 10pt#;
def stem(suffix a, b) =
  pickup pencircle scaled 1pt
enddef;
beginchar("A", 9pt#, 7pt#, 0);
  "The letter A";
  penpos1(.8pt, 0); z1r = (0, 0);
  for i=1 upto 2:
    stem(1, 2);
  endfor
  penlabels(1); labels(2, 3);
endchar;
end
`;
  const s = EditorState.create({ doc, extensions: [metafont()] });

  it("colours Metafont's own words as MetaPost's are, and btex is no TeX here", () => {
    expect(tokenOf(s, '% a made-up')).toBe('comment');
    expect(tokenOf(s, 'beginchar')).toBe('keyword');
    expect(tokenOf(s, 'endchar')).toBe('keyword');
    expect(tokenOf(s, 'mode_setup')).toBe('keyword');
    expect(tokenOf(s, 'font_size')).toBe('command');
    expect(tokenOf(s, 'penpos')).toBe('command');
    expect(tokenOf(s, 'penlabels')).toBe('command');
    expect(tokenOf(s, 'pencircle')).toBe('atom');
    expect(tokenOf(s, 'pt#')).toBe('unit');
    expect(tokenOf(s, '"The letter A"')).toBe('string');
    const t = EditorState.create({ doc: 'x := btex; draw z1;\n', extensions: [metafont()] });
    expect(tokenOf(t, 'draw')).toBe('command');
  });

  it('folds characters, macros and loops, and indents by them', () => {
    const line = (n: number) => s.doc.line(n);
    expect(foldable(s, line(6).from, line(6).to)).toEqual({ from: line(6).to, to: line(12).to });
    expect(foldable(s, line(3).from, line(3).to)).toEqual({ from: line(3).to, to: line(4).to });
    expect(foldable(s, line(9).from, line(9).to)).toEqual({ from: line(9).to, to: line(10).to });
    expect(getIndentation(s, line(7).from)).toBe(2);
    expect(getIndentation(s, line(10).from)).toBe(4);
    expect(getIndentation(s, line(13).from)).toBe(0);
  });

  it("completes plain Metafont's words and the file's own macros", () => {
    const t = EditorState.create({ doc: doc + 'ste', extensions: [metafont()] });
    expect(complete(t, metafontCompletion)!.options.map((o) => o.label)).toContain('stem');
    const u = EditorState.create({ doc: 'beginchar("a",1,1,0); penst', extensions: [metafont()] });
    const labels = complete(u, metafontCompletion)!.options.map((o) => o.label);
    expect(labels).toContain('penstroke');
    expect(labels).toContain('proofrule');
    // MetaPost's own words are not Metafont's
    expect(labels).not.toContain('withcolor');
    expect(s.facet(wrapPaused)).toMatch(/Metafont/);
  });
});

describe('PostScript', () => {
  const doc = `%!PS-Adobe-3.0
%%BoundingBox: 0 0 100 100
%%BeginProlog
/box { % w h
  newpath 0 0 moveto
  (a (nested) string) show
  <48656c6c6f> pop
  [1 2.5 -3e2 16#FF] pop
} def
%%EndProlog
<< /PageSize [100 100] >> setpagedevice
10 20 box stroke
showpage
`;
  const s = EditorState.create({ doc, extensions: [postscript()] });

  it('colours DSC comments, names, strings, numbers, operators and brackets', () => {
    expect(tokenOf(s, '%!PS')).toBe('meta');
    expect(tokenOf(s, '% w h')).toBe('comment');
    expect(tokenOf(s, '/box')).toBe('labelName');
    expect(tokenOf(s, 'moveto')).toBe('command');
    expect(tokenOf(s, 'nested')).toBe('string');
    expect(tokenOf(s, '<4865')).toBe('hexString');
    expect(tokenOf(s, '2.5')).toBe('number');
    expect(tokenOf(s, '-3e2')).toBe('number');
    expect(tokenOf(s, '16#FF')).toBe('number');
    expect(tokenOf(s, 'def')).toBe('keyword');
    expect(tokenAt(s, doc.indexOf('{ %'))).toBe('brace');
    expect(tokenOf(s, 'box stroke')).toBe('variableName');
  });

  it('folds procedures and DSC sections', () => {
    const line = (n: number) => s.doc.line(n);
    expect(foldable(s, line(4).from, line(4).to)).toEqual({ from: line(4).to, to: line(8).to });
    expect(foldable(s, line(3).from, line(3).to)).toEqual({ from: line(3).to, to: line(9).to });
    expect(foldable(s, line(5).from, line(5).to)).toBeNull();
  });

  it('indents inside brackets', () => {
    expect(getIndentation(s, s.doc.line(5).from)).toBe(2);
    expect(getIndentation(s, s.doc.line(9).from)).toBe(0);
  });

  it('completes operators and the names the file defines', () => {
    const t = EditorState.create({ doc: doc + 'bo', extensions: [postscript()] });
    expect(complete(t, postscriptCompletion)!.options.map((o) => o.label)).toContain('box');
    const u = EditorState.create({ doc: 'newpath 0 0 movet', extensions: [postscript()] });
    expect(complete(u, postscriptCompletion)!.options.map((o) => o.label)).toContain('moveto');
  });

  it('is never hard-wrapped', () => {
    expect(s.facet(wrapSettings).mode).toBe('soft');
    expect(s.facet(wrapPaused)).toMatch(/PostScript/);
  });
});
