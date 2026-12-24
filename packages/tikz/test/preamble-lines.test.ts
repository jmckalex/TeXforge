/**
 * The layers' preamble lines (layers.ts `preambleLine`, `layersLine`; libraries.ts
 * `preambleLinesChange`, `preambleChanges`): which lines may be added, where they go in a main file,
 * the libraries' and the layers' insertions made one where both go, and what the picture session
 * puts before the job for a layer the paper does not have yet.
 */

import { describe, expect, it } from 'vitest';
import { applyReplacements, declareLayer, LAYER_NAME, layersLine, layersOf, preambleChanges, preambleLine, preambleLinesChange, usetikzlibraryChange } from '../src/index.ts';

const MAIN = '\\documentclass{article}\n\\usepackage{tikz}\n\\usepackage{xcolor}\n\\begin{document}\nText.\n\\end{document}\n';
const insert = (text: string, c: { from: number; insert: string }): string => text.slice(0, c.from) + c.insert + text.slice(c.from);

describe('preamble lines', () => {
  it('only a layer declared, or an order with main, of plain names', () => {
    expect(preambleLine('\\pgfdeclarelayer{background}')).toBe('\\pgfdeclarelayer{background}');
    expect(preambleLine('\\pgfdeclarelayer{ my layer }')).toBe('\\pgfdeclarelayer{my layer}');
    expect(preambleLine('\\pgfsetlayers{background, main ,front_2}')).toBe('\\pgfsetlayers{background,main,front_2}');
    for (const bad of [
      '\\pgfsetlayers{background}',
      '\\pgfsetlayers{background,,main}',
      ' \\pgfdeclarelayer{x}',
      '\\pgfdeclarelayer{x} ',
      '\\pgfdeclarelayer{x}\n\\input{evil}',
      '\\pgfdeclarelayer{x}\\input{evil}',
      '\\pgfdeclarelayer{\\x}',
      '\\pgfdeclarelayer{1x}',
      '\\pgfdeclarelayer{}',
      `\\pgfdeclarelayer{${'a'.repeat(41)}}`,
      '\\usetikzlibrary{backgrounds}',
      '\\pgfsetlayers{main,a\0}',
      `\\pgfsetlayers{main,${Array.from({ length: 32 }, (_, i) => `l${i}`).join(',')}}`,
    ])
      expect(preambleLine(bad), bad).toBeNull();
    expect(LAYER_NAME.test(`a${'b'.repeat(39)}`)).toBe(true);
  });

  it('go after the tikz line, else after the last layers line; only those not there yet', () => {
    const lines = declareLayer(layersOf(MAIN), 'background', 'back')!.lines;
    const c = preambleLinesChange(MAIN, lines)!;
    expect(c.added).toEqual(['\\pgfdeclarelayer{background}', '\\pgfsetlayers{background,main}']);
    const once = insert(MAIN, c);
    expect(once).toBe('\\documentclass{article}\n\\usepackage{tikz}\n\\pgfdeclarelayer{background}\n\\pgfsetlayers{background,main}\n\\usepackage{xcolor}\n\\begin{document}\nText.\n\\end{document}\n');
    // there already: nothing to add
    expect(preambleLinesChange(once, lines)).toBeNull();
    // a front layer: its order after the one there (TeX uses the last)
    const front = declareLayer(layersOf(once), 'foreground', 'front')!.lines;
    const twice = insert(once, preambleLinesChange(once, front)!);
    expect(twice).toContain('\\pgfsetlayers{background,main}\n\\pgfdeclarelayer{foreground}\n\\pgfsetlayers{background,main,foreground}\n\\usepackage{xcolor}');
    expect(layersOf(twice.slice(0, twice.indexOf('\\begin{document}'))).order).toEqual(['background', 'main', 'foreground']);
    // a line in a comment is not there; a declared one is; the backgrounds library declares background
    const commented = MAIN.replace('\\usepackage{xcolor}', '% \\pgfdeclarelayer{background}\n\\usepackage{xcolor}');
    expect(preambleLinesChange(commented, ['\\pgfdeclarelayer{background}'])?.added).toEqual(['\\pgfdeclarelayer{background}']);
    const lib = MAIN.replace('\\usepackage{xcolor}', '\\usetikzlibrary{backgrounds,calc}');
    expect(preambleLinesChange(lib, ['\\pgfdeclarelayer{background}', '\\pgfsetlayers{background, main}'])).toBeNull();
    const l2 = preambleLinesChange(lib, ['\\pgfdeclarelayer{front}', '\\pgfsetlayers{background,main,front}'])!;
    expect(insert(lib, l2)).toContain('\\usetikzlibrary{backgrounds,calc}\n\\pgfdeclarelayer{front}\n\\pgfsetlayers{background,main,front}\n');
    // a line that is not a layer's is left out; nothing else, nothing to do
    expect(preambleLinesChange(MAIN, ['\\input{x}', '\\pgfsetlayers{a}'])).toBeNull();
    expect(preambleLinesChange('No preamble here.', lines)).toBeNull();
    // a layer's line in the body is not the preamble's
    expect(preambleLinesChange(MAIN.replace('Text.', '\\pgfdeclarelayer{background}'), ['\\pgfdeclarelayer{background}'])?.added).toEqual(['\\pgfdeclarelayer{background}']);
  });

  it('with the libraries in one main file: one insertion where both go, the libraries first; apart otherwise', () => {
    const lines = ['\\pgfdeclarelayer{background}', '\\pgfsetlayers{background,main}'];
    const withLib = MAIN.replace('\\usepackage{xcolor}', '\\usetikzlibrary{calc}\n\\usepackage{xcolor}');
    const both = preambleChanges(withLib, ['patterns', 'calc'], lines);
    expect(both.libraries).toEqual(['patterns']);
    expect(both.lines).toEqual(lines);
    expect(both.changes).toHaveLength(1);
    expect(applyReplacements(withLib, both.changes)).toContain('\\usetikzlibrary{calc}\n\\usetikzlibrary{patterns}\n\\pgfdeclarelayer{background}\n\\pgfsetlayers{background,main}\n\\usepackage{xcolor}');
    // the layers' lines after an earlier layers line, the library after the later \usetikzlibrary
    const apart = MAIN.replace('\\usepackage{xcolor}', '\\pgfdeclarelayer{bg}\n\\pgfsetlayers{bg,main}\n\\usetikzlibrary{calc}');
    const two = preambleChanges(apart, ['patterns'], ['\\pgfdeclarelayer{front}', '\\pgfsetlayers{bg,main,front}']);
    expect(two.changes).toHaveLength(2);
    expect(two.changes[0]!.from).toBeLessThan(two.changes[1]!.from);
    expect(applyReplacements(apart, two.changes)).toContain('\\pgfsetlayers{bg,main}\n\\pgfdeclarelayer{front}\n\\pgfsetlayers{bg,main,front}\n\\usetikzlibrary{calc}\n\\usetikzlibrary{patterns}\n');
    // only one of them, or neither
    expect(preambleChanges(withLib, ['calc'], lines).changes).toEqual([{ from: preambleLinesChange(withLib, lines)!.from, to: preambleLinesChange(withLib, lines)!.from, insert: preambleLinesChange(withLib, lines)!.insert }]);
    const l = usetikzlibraryChange(MAIN, ['patterns'])!;
    expect(preambleChanges(MAIN, ['patterns'], [])).toEqual({ changes: [{ from: l.from, to: l.from, insert: l.insert }], libraries: ['patterns'], lines: [], packages: [] });
    expect(preambleChanges(withLib, ['calc'], [])).toEqual({ changes: [], libraries: [], lines: [], packages: [] });
  });
});

describe('the picture session’s layers line', () => {
  const pre = '\\documentclass{article}\n\\usepackage{tikz}\n';
  it('declares what the body uses and the paper does not have: background at the back, others at the front', () => {
    expect(layersLine(pre, '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}')).toBe('');
    const bg = '\\begin{tikzpicture}\n  \\begin{pgfonlayer}{background}\n    \\fill (0,0) rectangle (1,1);\n  \\end{pgfonlayer}\n\\end{tikzpicture}';
    expect(layersLine(pre, bg)).toBe('\\AtBeginDocument{\\ifdefined\\pgfdeclarelayer\\pgfdeclarelayer{background}\\pgfsetlayers{background,main}\\fi}');
    const both = bg.replace('\\end{tikzpicture}', '  \\begin{pgfonlayer} { foreground }\\draw (0,0) -- (1,0);\\end{pgfonlayer}\n\\end{tikzpicture}');
    expect(layersLine(pre, both)).toBe('\\AtBeginDocument{\\ifdefined\\pgfdeclarelayer\\pgfdeclarelayer{background}\\pgfdeclarelayer{foreground}\\pgfsetlayers{background,main,foreground}\\fi}');
    // as the window's own lines would order them
    const lines = declareLayer(layersOf(pre), 'background', 'back')!.lines;
    expect(layersLine(pre, bg)).toContain(lines[1]!);
  });

  it('nothing for a layer the paper has; the order kept for one it declares but does not set; the whole main file may be given', () => {
    const declared = `${pre}\\pgfdeclarelayer{background}\n\\pgfsetlayers{background,main}\n`;
    const bg = '\\begin{tikzpicture}\\begin{pgfonlayer}{background}\\fill (0,0) circle (1);\\end{pgfonlayer}\\end{tikzpicture}';
    expect(layersLine(declared, bg)).toBe('');
    expect(layersLine(`${pre}\\usetikzlibrary{backgrounds}\n`, bg)).toBe('');
    expect(layersLine(`${pre}\\pgfdeclarelayer{background}\n`, bg)).toBe('\\AtBeginDocument{\\ifdefined\\pgfdeclarelayer\\pgfsetlayers{background,main}\\fi}');
    expect(layersLine(`${declared}\\begin{document}\n${bg}\n\\end{document}\n`, bg.replace(/background/g, 'front'))).toBe('\\AtBeginDocument{\\ifdefined\\pgfdeclarelayer\\pgfdeclarelayer{front}\\pgfsetlayers{background,main,front}\\fi}');
    // a layer's lines after \begin{document} are not the preamble's
    expect(layersLine(`${pre}\\begin{document}\\pgfdeclarelayer{background}\\pgfsetlayers{background,main}`, bg)).not.toBe('');
    // declared in the picture itself
    expect(layersLine(pre, bg.replace('\\begin{pgfonlayer}', '\\pgfdeclarelayer{background}\\pgfsetlayers{background,main}\\begin{pgfonlayer}'))).toBe('');
  });

  it('ignores main, names that are not plain, comments and on background layer', () => {
    const body = '\\begin{tikzpicture}\n  % \\begin{pgfonlayer}{background}\n  \\begin{pgfonlayer}{main}\\end{pgfonlayer}\n  \\begin{pgfonlayer}{\\mylayer}\\end{pgfonlayer}\n  \\begin{scope}[on background layer]\\end{scope}\n\\end{tikzpicture}';
    expect(layersLine(pre, body)).toBe('');
  });
});
