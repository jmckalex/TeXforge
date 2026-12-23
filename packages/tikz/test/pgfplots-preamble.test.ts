// pgfplots in the preamble (src/pgfplots-preamble.ts, docs/26 §6): the lines Apply adds for a
// picture's axes, where they go, and the session's line before the paper; one run shows the line
// makes a paper without pgfplots typeset an axis.
import { describe, expect, it } from 'vitest';
import { pgfplotsJobLine, pgfplotsLines, pgfplotsLinesChange, pgfplotsNeeded, pgfplotsPreambleLine, preambleChanges } from '../src/index.ts';
import { available, typesetPicture } from './typeset.ts';

const AXIS = '\\begin{tikzpicture}\n\\begin{axis}\n\\addplot coordinates {(0,0) (1,1)};\n\\end{axis}\n\\end{tikzpicture}';
const GROUP = '\\begin{tikzpicture}\n\\begin{groupplot}[group style={group size=2 by 1}]\n\\nextgroupplot\n\\addplot {x};\n\\end{groupplot}\n\\end{tikzpicture}';
const apply = (text: string, cs: ReadonlyArray<{ from: number; to: number; insert: string }>): string => [...cs].sort((a, b) => b.from - a.from).reduce((t, c) => t.slice(0, c.from) + c.insert + t.slice(c.to), text);

describe('pgfplots preamble lines', () => {
  it('only the exact lines and listed libraries', () => {
    for (const l of ['\\usepackage{pgfplots}', '\\pgfplotsset{compat=1.18}', '\\usepgfplotslibrary{groupplots}']) expect(pgfplotsPreambleLine(l)).toBe(l);
    for (const l of ['\\usepackage{pgfplots,evil}', '\\pgfplotsset{compat=newest}', '\\usepgfplotslibrary{external}', '\\usepgfplotslibrary{groupplots,statistics}', ' \\usepackage{pgfplots}']) expect(pgfplotsPreambleLine(l)).toBeNull();
  });

  it('what a picture needs: an axis, its libraries', () => {
    expect(pgfplotsNeeded('\\draw (0,0) -- (1,1);')).toEqual({ axis: false, libraries: [] });
    expect(pgfplotsNeeded(AXIS)).toEqual({ axis: true, libraries: [] });
    expect(pgfplotsNeeded(GROUP)).toEqual({ axis: true, libraries: ['groupplots'] });
    expect(pgfplotsNeeded('\\begin{axis}\\addplot[hist] table {d.dat};\\addplot fill between[of=a and b];\\end{axis}').libraries).toEqual(['statistics', 'fillbetween']);
  });

  it('the lines Apply adds: the package with compat only when missing; never a second compat', () => {
    expect(pgfplotsLines('\\documentclass{article}\n\\usepackage{tikz}\n', AXIS)).toEqual(['\\usepackage{pgfplots}', '\\pgfplotsset{compat=1.18}']);
    expect(pgfplotsLines('\\documentclass{article}\n\\usepackage{pgfplots}\n', AXIS)).toEqual([]);
    expect(pgfplotsLines('\\documentclass{article}\n\\usepackage{pgfplots}\n\\pgfplotsset{compat=1.16}\n', GROUP)).toEqual(['\\usepgfplotslibrary{groupplots}']);
    expect(pgfplotsLines('\\documentclass{article}\n%\\usepackage{pgfplots}\n', AXIS)).toEqual(['\\usepackage{pgfplots}', '\\pgfplotsset{compat=1.18}']);
    expect(pgfplotsLines('\\documentclass{article}\n\\usepackage{pgfplots}\n\\usepgfplotslibrary{groupplots}\n', GROUP)).toEqual([]);
    expect(pgfplotsLines('\\documentclass{article}\n', '\\draw (0,0) circle (1);')).toEqual([]);
  });

  it('placed after the last \\usepackage, in one change with the TikZ libraries and layers there', () => {
    const paper = '\\documentclass{article}\n\\usepackage{amsmath}\n\\usepackage{graphicx}\n\\begin{document}\nx\n\\end{document}\n';
    const c = pgfplotsLinesChange(paper, ['\\usepgfplotslibrary{groupplots}', '\\pgfplotsset{compat=1.18}', '\\usepackage{pgfplots}'])!;
    expect(apply(paper, [{ from: c.from, to: c.from, insert: c.insert }])).toBe('\\documentclass{article}\n\\usepackage{amsmath}\n\\usepackage{graphicx}\n\\usepackage{pgfplots}\n\\pgfplotsset{compat=1.18}\n\\usepgfplotslibrary{groupplots}\n\\begin{document}\nx\n\\end{document}\n');
    // a paper that loads pgfplots: nothing of the package, never its compat
    expect(pgfplotsLinesChange('\\documentclass{article}\n\\usepackage{pgfplots}\n\\begin{document}\n', ['\\usepackage{pgfplots}', '\\pgfplotsset{compat=1.18}'])).toBeNull();
    // compat alone is never written
    expect(pgfplotsLinesChange(paper, ['\\pgfplotsset{compat=1.18}'])).toBeNull();
    // with a layer line and a TikZ library: one insertion, pgfplots first
    const r = preambleChanges(paper, ['calc'], ['\\usepackage{pgfplots}', '\\pgfplotsset{compat=1.18}', '\\pgfdeclarelayer{background}', '\\pgfsetlayers{background,main}']);
    expect(r.changes).toHaveLength(1);
    expect(apply(paper, r.changes)).toContain('\\usepackage{graphicx}\n\\usepackage{pgfplots}\n\\pgfplotsset{compat=1.18}\n\\usetikzlibrary{calc}\n\\pgfdeclarelayer{background}\n\\pgfsetlayers{background,main}\n\\begin{document}');
    expect(r.lines).toEqual(['\\usepackage{pgfplots}', '\\pgfplotsset{compat=1.18}', '\\pgfdeclarelayer{background}', '\\pgfsetlayers{background,main}']);
  });

  it('the session’s line: at \\begin{document}, pgfplots only if nothing loaded it', () => {
    expect(pgfplotsJobLine('\\documentclass{article}\n\\usepackage{pgfplots}\n\\begin{document}', AXIS)).toBe('');
    expect(pgfplotsJobLine('\\documentclass{article}\n\\begin{document}', GROUP)).toBe(
      '\\ifdefined\\AddToHook\\AddToHook{begindocument/before}{\\ifdefined\\pgfplotsset\\else\\usepackage{pgfplots}\\pgfplotsset{compat=1.18}\\fi\\ifdefined\\pgfplotsset\\usepgfplotslibrary{groupplots}\\fi}\\fi',
    );
  });
});

describe.skipIf(!available())('the session’s line in a run', () => {
  it('a paper without pgfplots typesets an axis with the line before it', async () => {
    const paper = `\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\n${GROUP}\n\\end{document}\n`;
    const at = { from: paper.indexOf('\\begin{tikzpicture}'), to: paper.indexOf('\\end{tikzpicture}') + 17 };
    const r = await typesetPicture(pgfplotsJobLine(paper, GROUP) + paper, { from: at.from + pgfplotsJobLine(paper, GROUP).length, to: at.to + pgfplotsJobLine(paper, GROUP).length });
    expect(r.errors).toEqual([]);
    expect(r.page).not.toBeNull();
    expect(r.capture).toContain('AXIS');
  });
});
