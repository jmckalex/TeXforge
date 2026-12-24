/**
 * The package a new diagram needs (cdpackage.ts; docs/24 §5): tikz-cd when the paper loads neither
 * it nor TikZ's `cd` library, amssymb for a pullback's corner when nothing gives it, where the
 * lines go, TikZ's babel library with babel, and both made one insertion with the libraries.
 */

import { describe, expect, it } from 'vitest';
import { diagramLibraries, isDiagramPicture, librariesNeeded, loadsTikzcd, packagesNeeded, preambleChanges, preambleEdits, usepackageChangeFor } from '../src/index.ts';

const SQUARE = '\\begin{tikzcd}\n  A \\arrow[r] & B\n\\end{tikzcd}';
const PULLBACK = '\\begin{tikzcd}\n  P \\arrow[r] \\arrow[dr, phantom, "\\lrcorner", very near start] & B\n\\end{tikzcd}';
const insert = (text: string, c: { from: number; insert: string }): string => text.slice(0, c.from) + c.insert + text.slice(c.from);

describe('the packages a new diagram needs', () => {
  it('tikz-cd when neither the package nor the cd library is loaded; amssymb for the corner when nothing gives it', () => {
    expect(isDiagramPicture(SQUARE)).toBe(true);
    expect(isDiagramPicture('\\tikzcd A \\endtikzcd')).toBe(true);
    expect(isDiagramPicture('\\begin{tikzpicture}\\end{tikzpicture}')).toBe(false);
    const plain = '\\documentclass{article}\n\\begin{document}\n\\end{document}\n';
    expect(packagesNeeded(plain, SQUARE)).toEqual(['tikz-cd']);
    expect(packagesNeeded(plain, PULLBACK)).toEqual(['tikz-cd', 'amssymb']);
    expect(packagesNeeded('\\documentclass{article}\n\\usepackage{amsmath,tikz-cd}\n\\begin{document}\n', SQUARE)).toEqual([]);
    expect(loadsTikzcd('\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{arrows.meta, cd}\n\\begin{document}\n')).toBe(true);
    // commented out, or in the body: not loaded
    expect(loadsTikzcd('\\documentclass{article}\n% \\usepackage{tikz-cd}\n\\begin{document}\n\\usepackage{tikz-cd}\n')).toBe(false);
    expect(packagesNeeded('\\documentclass{article}\n\\usepackage{tikz-cd}\n\\usepackage{newtxmath}\n\\begin{document}\n', PULLBACK)).toEqual([]);
    expect(packagesNeeded('\\documentclass{article}\n\\usepackage{tikz-cd}\n\\newcommand{\\lrcorner}{\\lrcorner}\n\\begin{document}\n', PULLBACK)).toEqual([]);
    // never for a picture that is not a diagram
    expect(packagesNeeded(plain, '\\begin{tikzpicture}\\node {$\\lrcorner$};\\end{tikzpicture}')).toEqual([]);
  });

  it('after the tikz line, else the last \\usepackage, else \\documentclass; babel’s TikZ library with babel', () => {
    const withTikz = '\\documentclass{article}\n\\usepackage{tikz}\n\\usepackage{xcolor}\n\\begin{document}\n';
    expect(insert(withTikz, usepackageChangeFor(withTikz, ['tikz-cd'])!)).toBe('\\documentclass{article}\n\\usepackage{tikz}\n\\usepackage{tikz-cd}\n\\usepackage{xcolor}\n\\begin{document}\n');
    const bare = '\\documentclass{article}\n\\begin{document}\n';
    const c = usepackageChangeFor(bare, ['tikz-cd', 'amssymb'])!;
    expect(insert(bare, c)).toBe('\\documentclass{article}\n\\usepackage{tikz-cd}\n\\usepackage{amssymb}\n\\begin{document}\n');
    expect(c.lines).toEqual(['\\usepackage{tikz-cd}', '\\usepackage{amssymb}']);
    const french = '\\documentclass{article}\n\\usepackage[french]{babel}\n\\begin{document}\n';
    expect(insert(french, usepackageChangeFor(french, ['tikz-cd'])!)).toBe('\\documentclass{article}\n\\usepackage[french]{babel}\n\\usepackage{tikz-cd}\n\\usetikzlibrary{babel}\n\\begin{document}\n');
    expect(usepackageChangeFor('\\documentclass{article}\n\\usepackage{tikz-cd}\n\\begin{document}\n', ['tikz-cd'])).toBeNull();
    // only names of the list
    expect(usepackageChangeFor(bare, ['hyperref'])).toBeNull();
    expect(usepackageChangeFor('no main file', ['tikz-cd'])).toBeNull();
  });

  it('with the libraries: one insertion where both go, the package first', () => {
    const main = '\\documentclass{article}\n\\usepackage{xcolor}\n\\begin{document}\n';
    const pre = preambleChanges(main, ['arrows.meta'], [], ['tikz-cd']);
    expect(pre.changes).toHaveLength(1);
    expect(pre.packages).toEqual(['\\usepackage{tikz-cd}']);
    expect(pre.libraries).toEqual(['arrows.meta']);
    expect(insert(main, pre.changes[0]!)).toBe('\\documentclass{article}\n\\usepackage{xcolor}\n\\usepackage{tikz-cd}\n\\usetikzlibrary{arrows.meta}\n\\begin{document}\n');
    expect(preambleChanges(main, [], []).packages).toEqual([]);
  });

  it('with a new colour (preambleEdits, the path Apply takes): the package and the colour in one change', () => {
    const main = '\\documentclass{article}\n\\usepackage{xcolor}\n\\begin{document}\n';
    const pre = preambleEdits(main, { packages: ['tikz-cd'], colours: [{ name: 'sea', hex: '#2e8b57' }] });
    if ('error' in pre) throw new Error(pre.error);
    expect(pre.changes).toHaveLength(1);
    expect(pre.packages).toEqual(['\\usepackage{tikz-cd}']);
    expect(pre.colours).toEqual(['sea']);
    const out = insert(main, pre.changes[0]!);
    expect(out).toContain('\\usepackage{tikz-cd}');
    expect(out).toMatch(/\\definecolor\{sea\}/);
    expect(preambleEdits(main, { packages: ['tikz-cd'] })).toMatchObject({ packages: ['\\usepackage{tikz-cd}'], styles: [], colours: [] });
  });

  it('a diagram’s squiggly arrow needs decorations.pathmorphing (librariesNeeded counts it)', () => {
    const pic = '\\begin{tikzcd} A \\arrow[r, squiggly] & B \\arrow[r, rightsquigarrow] & C \\end{tikzcd}';
    expect(diagramLibraries(pic)).toEqual(['decorations.pathmorphing']);
    expect(librariesNeeded(pic)).toContain('decorations.pathmorphing');
    expect(diagramLibraries('\\begin{tikzcd} A \\arrow[r, dashed] & B \\end{tikzcd}')).toEqual([]);
    expect(diagramLibraries('\\begin{tikzpicture} \\draw (0,0) -- (1,1); \\end{tikzpicture}')).toEqual([]);
  });
});
