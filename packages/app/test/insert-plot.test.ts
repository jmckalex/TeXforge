/**
 * Insert → Plot… (docs/26 §6; src/picture/plot-templates.ts, the window's API): pasted data read,
 * the gallery's pictures (each typeset by TeXforge's pdfTeX when MPTIKZ_DIR is set), and main's
 * checks of what the window sends (the pgfplots preamble lines, a data file's name and text).
 */

import { describe, expect, it } from 'vitest';
import { matchAxes, PGFPLOTS_LIBRARIES as TIKZ_PGFPLOTS_LIBRARIES, pgfplotsLines, pgfplotsPreambleLine } from '@texforge/tikz';
import { available, typesetPicture } from '../../tikz/test/typeset.ts';
import { dataCsv, INLINE_ROWS, PLOT_KINDS, plotPicture, readPasted, texWords } from '../src/picture/plot-templates.ts';
import { checkApplyExtra, checkDataName, checkOpenRequest, checkPreambleLines, isDataText, PGFPLOTS_LIBRARIES } from '../src/shared/picture-api.ts';

const TSV = 'Year\tSales (€)\tCosts\n2020\t10\t7\n2021\t12.5\t8\n2022\t15\t9\n';

describe('pasted data', () => {
  it('tab-separated with a header: x and two plots, plain column names, the words kept', () => {
    const r = readPasted(TSV);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data).toEqual({ names: ['Year', 'Sales', 'Costs'], words: ['Year', 'Sales (€)', 'Costs'], rows: [['2020', '10', '7'], ['2021', '12.5', '8'], ['2022', '15', '9']], symbolic: null, ys: [1, 2] });
    const pic = plotPicture('line', r.data);
    expect(pic).toBe(
      [
        '\\begin{tikzpicture}',
        '\\begin{axis}[xlabel={Year}, legend pos=north west]',
        '  \\addplot table {',
        '    Year Sales',
        '    2020 10',
        '    2021 12.5',
        '    2022 15',
        '  };',
        '  \\addlegendentry{Sales (€)}',
        '  \\addplot table {',
        '    Year Costs',
        '    2020 7',
        '    2021 8',
        '    2022 9',
        '  };',
        '  \\addlegendentry{Costs}',
        '\\end{axis}',
        '\\end{tikzpicture}',
      ].join('\n'),
    );
  });

  it('comma-separated without a header; names for x; nothing to plot', () => {
    const r = readPasted('1,2\n2,4\n3,9');
    expect(r.ok && r.data.names).toEqual(['x', 'y']);
    const s = readPasted('Month,Rain\nJan 2020,30\nFeb 2020,x\nMar 2020,12');
    expect(s.ok && s.data.symbolic).toEqual(['Jan-2020', 'Feb-2020', 'Mar-2020']);
    expect(s.ok && s.data.rows[1]).toEqual(['Feb-2020', 'nan']);
    expect(readPasted('a\nb')).toMatchObject({ ok: false });
    expect(readPasted('a,b\nc,d')).toMatchObject({ ok: false, why: 'No column after the first holds numbers.' });
    expect(readPasted('   ')).toMatchObject({ ok: false });
  });

  it('more rows than go inline: a CSV file read with col sep=comma', () => {
    const rows = Array.from({ length: INLINE_ROWS + 1 }, (_, i) => `${i}\t${i * i}`).join('\n');
    const r = readPasted(`n\tsquare\n${rows}`);
    if (!r.ok) throw new Error(r.why);
    expect(plotPicture('scatter', r.data, 'data/paper-data.csv')).toContain('\\addplot+[only marks] table[x=n, y=square, col sep=comma] {data/paper-data.csv};');
    expect(dataCsv(r.data).split('\n').slice(0, 3)).toEqual(['n,square', '0,0', '1,1']);
  });

  it('TeX’s special characters escaped in labels', () => {
    expect(texWords('a_b & 50% #1 {x} ~ ^ \\')).toBe('a\\_b \\& 50\\% \\#1 \\{x\\} \\textasciitilde{} \\textasciicircum{} \\textbackslash{}');
  });
});

describe('main’s checks', () => {
  it('the pgfplots preamble lines pass, as packages/tikz has them; nothing else', () => {
    expect([...PGFPLOTS_LIBRARIES]).toEqual([...TIKZ_PGFPLOTS_LIBRARIES]);
    const good = ['\\usepackage{pgfplots}', '\\pgfplotsset{compat=1.18}', ...PGFPLOTS_LIBRARIES.map((l) => `\\usepgfplotslibrary{${l}}`)].slice(0, 8);
    expect(checkPreambleLines(good)).toEqual(good);
    for (const l of [...good, '\\usepackage{pgfplots,x}', '\\pgfplotsset{compat=newest}', '\\usepgfplotslibrary{external}', '\\usepgfplotslibrary{a,b}', '\\usepackage[x]{pgfplots}'])
      expect(checkPreambleLines([l])?.[0] ?? null, l).toBe(pgfplotsPreambleLine(l));
    expect(checkApplyExtra({ preamble: ['\\usepackage{pgfplots}', '\\pgfplotsset{compat=1.18}', '\\pgfdeclarelayer{background}'] })?.preamble).toEqual(['\\usepackage{pgfplots}', '\\pgfplotsset{compat=1.18}', '\\pgfdeclarelayer{background}']);
  });

  it('a new plot only at a new picture’s place; a data file’s name and text', () => {
    const req = { link: 1, file: 'main.tex', slot: 0, version: 1, from: 10, to: 10, text: '', line: 3, label: null, preamble: '' };
    expect(checkOpenRequest({ ...req, plot: true })?.plot).toBe(true);
    expect(checkOpenRequest(req)?.plot).toBeUndefined();
    expect(checkOpenRequest({ ...req, plot: 'yes' })).toBeNull();
    expect(checkOpenRequest({ ...req, to: 20, text: 'x', plot: true })).toBeNull();
    expect(checkDataName('paper-data.csv')).toBe('paper-data');
    for (const bad of ['../x', '.hidden', 'a/b', '', 'a b', 7]) expect(checkDataName(bad), String(bad)).toBeNull();
    expect(isDataText('x,y\n1,2\n')).toBe(true);
    for (const bad of ['', 'a\0b', 'x'.repeat((4 << 20) + 1), null]) expect(isDataText(bad)).toBe(false);
  });
});

describe.skipIf(!available())('the gallery’s pictures, typeset', () => {
  it('each kind, with and without data: no error, its axis matched, its points placed', async () => {
    const r = readPasted(TSV);
    if (!r.ok) throw new Error(r.why);
    const sym = readPasted('Month\tRain\nJan\t30\nFeb\t12\nMar\t20');
    if (!sym.ok) throw new Error(sym.why);
    // a log axis over years would be a range too narrow for TeX: decades instead
    const wide = readPasted('n\ttime\n1\t2\n10\t30\n100\t700\n1000\t9000');
    if (!wide.ok) throw new Error(wide.why);
    for (const k of PLOT_KINDS) {
      for (const data of [null, k.kind === 'loglog' ? wide.data : r.data, ...(k.kind === 'bar' ? [sym.data] : [])]) {
        const pic = plotPicture(k.kind, data);
        const head = `\\documentclass{article}\n${pgfplotsLines('', pic).join('\n')}\n\\begin{document}\n`;
        const paper = `${head}${pic}\n\\end{document}\n`;
        const run = await typesetPicture(paper, { from: head.length, to: head.length + pic.length });
        expect(run.errors, `${k.kind} ${data ? 'data' : 'example'}`).toEqual([]);
        const axes = matchAxes(run.pic, run.marked, run.capture);
        expect(axes.length, k.kind).toBe(k.kind === 'groupplot' ? 2 : 1);
        for (const a of axes)
          for (const p of a.plots) {
            if (p.plot.source.kind === 'expression') continue;
            // symbolic x: shown, its points fixed (docs/26 §4.7)
            if (data?.symbolic) expect(p.why, k.kind).toMatch(/symbolic x coords/);
            else expect(p.points.every((q) => q.canvas), `${k.kind}: points placed`).toBe(true);
          }
      }
    }
  });
});
