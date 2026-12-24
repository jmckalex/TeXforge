// pgfplots axes without a run (docs/26-pgfplots.md): the axis reader over the corpus's axes (every
// byte in a part or trivia between parts), each edit's replacements on small axes, the map and its
// inverse, and the capture reader on made-up records.
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  addPlot, applyReplacements, canvasToData, dataPoints, dataText, dataToCanvas, deletePoint, dragLimit, flatItems, insertPoint, legendOf, movePlot, parsePicture, picturesIn, readAxis,
  readAxisCaptures, removeLegendEntry, removePlot, setAxisOption, setDomain, setExpression, setGrid, setLabel, setLegendEntry, setLegendPos, setLimit, setMode, setPlotStyle, setPoint,
  setSamples, setStacked, setTableCell, setTickDistance, setTicks, valueAt,
} from '../src/index.ts';
import type { AxisCapture, AxisText, Pt, Replacement } from '../src/index.ts';
import { CORPUS } from './typeset.ts';

/** The axes of a picture text (`\begin{tikzpicture}…`). */
function axesOf(text: string): AxisText[] {
  const pic = parsePicture(text);
  const out: AxisText[] = [];
  for (const { item } of flatItems(pic.items)) if (item.kind === 'opaque' && item.what === 'environment') out.push(...(readAxis(text, item.span) ?? []));
  return out;
}

const pic = (body: string, opts = ''): string => `\\begin{tikzpicture}\n  \\begin{axis}${opts}\n${body}\n  \\end{axis}\n\\end{tikzpicture}`;
const apply = (text: string, reps: Replacement[] | null): string => {
  if (reps === null) throw new Error('no edit');
  return applyReplacements(text, reps);
};
const only = (text: string): AxisText => {
  const a = axesOf(text);
  expect(a).toHaveLength(1);
  return a[0]!;
};

const PAPERS = ['pgfplots-lines.tex', 'pgfplots-scatter.tex', 'pgfplots-bars.tex', 'pgfplots-log.tex', 'pgfplots-more.tex', 'plots.tex', 'libraries.tex', path.join('pgfplots-files', 'paper.tex')];

describe('the axis reader', () => {
  it('reads every axis of the corpus: parts in order, only blanks and comments between them', () => {
    let axes = 0;
    let plots = 0;
    for (const name of PAPERS) {
      const paper = fs.readFileSync(path.join(CORPUS, name), 'utf8');
      for (const f of picturesIn(paper)) {
        const text = paper.slice(f.from, f.to);
        for (const a of axesOf(text)) {
          axes++;
          plots += a.plots.length;
          let at = a.body.from;
          for (const p of a.parts) {
            expect(p.span.from).toBeGreaterThanOrEqual(at);
            // between parts: blanks and comments only
            expect(text.slice(at, p.span.from).replace(/%[^\n]*/g, '').trim()).toBe('');
            at = p.span.to;
          }
          expect(text.slice(at, a.body.to).replace(/%[^\n]*/g, '').trim()).toBe('');
          for (const p of a.plots) {
            expect(text.slice(p.span.from, p.span.to)).toMatch(/^\\addplot[\s\S]*;$/);
            expect(p.source.span.from).toBeGreaterThanOrEqual(p.command.to);
          }
        }
      }
    }
    expect(axes).toBeGreaterThanOrEqual(35);
    expect(plots).toBeGreaterThanOrEqual(45);
  });

  it('reads each kind of source', () => {
    const t = pic(
      [
        '    \\addplot coordinates {(0,1) (1,2) +- (0,0.5) (2,3) [4]};',
        '    \\addplot+[only marks] table {',
        '      a b',
        '      1 2',
        '      # a comment',
        '      3 4',
        '    };',
        '    \\addplot table[x=b, y=a, col sep=comma, row sep=\\\\] {a,b\\\\1,2\\\\};',
        '    \\addplot table {data.csv};',
        '    \\addplot table {\\loaded};',
        '    \\addplot[domain=0:1] {x^2};',
        '    \\addplot ({cos(x)}, {sin(x)});',
        '    \\addplot3[surf] {x*y};',
        '    \\addplot fill between[of=a and b];',
        '    \\addplot gnuplot {sin(x)};',
        '    \\addlegendentry{one}',
        '    \\legend{a, {b, c}, d}',
      ].join('\n'),
    );
    const a = only(t);
    expect(a.plots.map((p) => p.source.kind)).toEqual(['coordinates', 'table', 'table', 'table', 'table', 'expression', 'expression', 'expression', 'fill between', 'other']);
    const c = a.plots[0]!.source;
    expect(c.kind === 'coordinates' && c.points.map((p) => p.nums.map((n) => n.value))).toEqual([[0, 1], [1, 2], [2, 3]]);
    expect(c.kind === 'coordinates' && c.points[1]!.error?.kind).toBe('+-');
    expect(c.kind === 'coordinates' && t.slice(c.points[2]!.meta!.from, c.points[2]!.meta!.to)).toBe('[4]');
    const tb = a.plots[1]!.source;
    expect(tb.kind === 'table' && tb.inline?.header?.map((h) => h.text)).toEqual(['a', 'b']);
    expect(tb.kind === 'table' && tb.inline?.rows.map((r) => r.cells.map((x) => x.value))).toEqual([[1, 2], [3, 4]]);
    expect(a.plots[1]!.plus).toBe(true);
    const tc = a.plots[2]!.source;
    expect(tc.kind === 'table' && tc.inline?.rowSep).toBe('\\\\');
    expect(tc.kind === 'table' && tc.inline?.cols.slice(0, 2)).toEqual([1, 0]);
    expect(dataPoints(t, a.plots[2]!).points.map((p) => p.data)).toEqual([[2, 1]]);
    expect(a.plots[3]!.source.kind === 'table' && a.plots[3]!.source.file).toBe('data.csv');
    expect(a.plots[4]!.source.kind === 'table' && a.plots[4]!.source.macro).toBe('\\loaded');
    expect(a.plots[6]!.source.kind === 'expression' && a.plots[6]!.source.parametric).toBe(true);
    expect(a.plots[7]!.three).toBe(true);
    const lg = legendOf(t, a);
    expect(lg.manner).toBe('legend');
    expect(lg.entries.map((e) => e.text)).toEqual(['a', 'b, c', 'd']);
  });

  it('marks a row with a comment after it as not read (TeX takes its line end)', () => {
    const t = pic('    \\addplot table {\n      n u % units\n      1 2\n      3 4\n    };');
    const a = only(t);
    expect(dataPoints(t, a.plots[0]!).unread).toBe('a comment after a row');
  });

  it('reads a groupplot as one axis per \\nextgroupplot', () => {
    const t = '\\begin{tikzpicture}\n  \\begin{groupplot}[group style={group size=2 by 1}]\n    \\nextgroupplot[title=a]\n    \\addplot coordinates {(0,0) (1,1)};\n    \\nextgroupplot\n    \\addplot coordinates {(0,1) (1,0)};\n  \\end{groupplot}\n\\end{tikzpicture}';
    const a = axesOf(t);
    expect(a).toHaveLength(2);
    expect(a[0]!.plots).toHaveLength(1);
    expect(a[1]!.options).toBeNull();
    expect(apply(t, setLabel(t, a[1]!, 'title', 'b'))).toContain('\\nextgroupplot[title=b]\n');
    expect(apply(t, setLimit(t, { text: a[0]!, cap: null }, 0, 'max', 2))).toContain('\\nextgroupplot[title=a, xmax=2]');
  });

  it('counts loops and macros as plots it cannot see', () => {
    const t = pic('    \\foreach \\k in {1,2} {\\addplot {\\k*x};}\n    \\addplot {x};');
    const a = only(t);
    expect(a.loops).toBe(true);
    expect(a.plots).toHaveLength(1);
  });
});

describe('axis edits', () => {
  const base = pic('    \\addplot coordinates {(0,0) (1,2) (2,1)};\n    \\addlegendentry{first}', '[xmin=0, xmax=2, xlabel=$x$]');
  const a = only(base);

  it('sets and removes axis keys where they are, braces when a value needs them', () => {
    expect(apply(base, setLabel(base, a, 'xlabel', 'time'))).toContain('xlabel=time]');
    expect(apply(base, setLabel(base, a, 'ylabel', 'size, cm'))).toContain('xlabel=$x$, ylabel={size, cm}]');
    expect(apply(base, setLabel(base, a, 'xlabel', null))).toContain('[xmin=0, xmax=2]');
    expect(apply(base, setGrid(base, a, 'major'))).toContain('grid=major]');
    expect(setGrid(base, a, 'none')).toEqual([]);
    expect(apply(base, setLegendPos(base, a, 'north west'))).toContain('legend pos=north west]');
    expect(apply(base, setTickDistance(base, a, 0, 0.5))).toContain('xtick distance=0.5]');
    expect(apply(base, setTicks(base, a, 1, [0, 1, 2]))).toContain('ytick={0,1,2}]');
    const placed = pic('    \\addplot coordinates {(0,0)};', '[legend style={at={(0.5,1)}, anchor=south}]');
    expect(setLegendPos(placed, only(placed), 'north east')).toBeNull();
  });

  it('writes a new option list after \\begin{axis} when there is none', () => {
    const t = pic('    \\addplot coordinates {(0,0)};');
    expect(apply(t, setAxisOption(t, only(t), 'grid', 'both'))).toContain('\\begin{axis}[grid=both]\n');
  });

  it('writes limits as short as the scale allows, and keeps a limit whose value would not change', () => {
    const cap = fakeCap();
    const m = { text: a, cap };
    // 100 pt for 2 units: a step of 0.01 moves 0.5 pt, 0.001 moves 0.05 pt
    expect(apply(base, setLimit(base, m, 0, 'max', 2.123456))).toContain('xmax=2.123');
    expect(setLimit(base, m, 0, 'max', 2.0001)).toEqual([]);
    expect(apply(base, setLimit(base, m, 1, 'min', -1))).toContain('ymin=-1]');
    expect(apply(base, setLimit(base, m, 0, 'min', null))).toContain('[xmax=2,');
  });

  it('turns a dragged edge into the limit under the pointer, and refuses one past the other limit', () => {
    const cap = fakeCap();
    const m = { text: a, cap };
    // x: 0 → 0 pt, 2 → 100 pt: 75 pt is x = 1.5
    expect(apply(base, dragLimit(base, m, 0, 'max', [75, 30]))).toContain('xmax=1.5,');
    expect(dragLimit(base, m, 0, 'max', [-5, 30])).toBeNull();
  });

  it('sets log or linear by xmode, never renaming the environment', () => {
    expect(apply(base, setMode(base, a, 1, 'log'))).toContain('ymode=log]');
    const semi = '\\begin{tikzpicture}\n  \\begin{semilogyaxis}[ymode=linear]\n    \\addplot coordinates {(1,1)};\n  \\end{semilogyaxis}\n\\end{tikzpicture}';
    const s = only(semi);
    expect(apply(semi, setMode(semi, s, 1, 'log'))).toContain('\\begin{semilogyaxis}\n');
    expect(apply(semi, setMode(semi, s, 0, 'log'))).toContain('[ymode=linear, xmode=log]');
  });

  it('stacks and unstacks bars', () => {
    const t = pic('    \\addplot coordinates {(1,2)};', '[ybar, bar width=4pt]');
    const s = apply(t, setStacked(t, only(t), true));
    expect(s).toContain('[ybar stacked, bar width=4pt]');
    expect(apply(s, setStacked(s, only(s), false))).toBe(t);
  });
});

describe('plot style', () => {
  it('adds to the cycle list with \\addplot+ when the plot had no options', () => {
    const t = pic('    \\addplot coordinates {(0,0) (1,1)};');
    const a = only(t);
    expect(apply(t, setPlotStyle(t, a, a.plots[0]!, 'color', 'red'))).toContain('\\addplot+[red] coordinates');
    expect(apply(t, setPlotStyle(t, a, a.plots[0]!, 'mark', 'square*'))).toContain('\\addplot+[mark=square*] coordinates');
  });

  it('writes where the plot says it, and removes it', () => {
    const t = pic('    \\addplot[blue, mark=*, dashed, thick] coordinates {(0,0) (1,1)};');
    const a = only(t);
    const p = a.plots[0]!;
    expect(apply(t, setPlotStyle(t, a, p, 'color', 'red!50'))).toContain('[red!50, mark=*, dashed, thick]');
    expect(apply(t, setPlotStyle(t, a, p, 'mark', 'none'))).toContain('[blue, mark=none, dashed, thick]');
    expect(apply(t, setPlotStyle(t, a, p, 'line', 'dotted'))).toContain('[blue, mark=*, dotted, thick]');
    expect(apply(t, setPlotStyle(t, a, p, 'width', 'ultra thick'))).toContain('[blue, mark=*, dashed, ultra thick]');
    expect(apply(t, setPlotStyle(t, a, p, 'smooth', true))).toContain('thick, smooth]');
    expect(apply(t, setPlotStyle(t, a, p, 'onlyMarks', true))).toContain('thick, only marks]');
    expect(apply(t, setPlotStyle(t, a, p, 'line', null))).toContain('[blue, mark=*, thick]');
    expect(setPlotStyle(t, a, p, 'color', 'no colour')).toBeNull();
  });

  it('writes bar width in the axis unless the plot says it', () => {
    const t = pic('    \\addplot coordinates {(1,2)};', '[ybar]');
    const a = only(t);
    expect(apply(t, setPlotStyle(t, a, a.plots[0]!, 'barWidth', '6pt'))).toContain('[ybar, bar width=6pt]');
  });

  it('undoes an axis-wide smooth for one plot with sharp plot', () => {
    const t = pic('    \\addplot[red] coordinates {(1,2)};', '[smooth]');
    const a = only(t);
    expect(apply(t, setPlotStyle(t, a, a.plots[0]!, 'smooth', false))).toContain('[red, sharp plot]');
  });
});

describe('data points', () => {
  it('sets, inserts and deletes points of coordinates, in the author’s manner', () => {
    const t = pic('    \\addplot coordinates {(0, 0) (1, 2) (2, 1)};');
    const p = only(t).plots[0]!;
    expect(apply(t, setPoint(t, p, 1, [1.5, null]))).toContain('{(0, 0) (1.5, 2) (2, 1)}');
    expect(apply(t, insertPoint(t, p, 1, [0.5, 1]))).toContain('{(0, 0) (0.5, 1) (1, 2) (2, 1)}');
    expect(apply(t, insertPoint(t, p, 3, [3, 0]))).toContain('(2, 1) (3, 0)}');
    expect(apply(t, deletePoint(t, p, 0))).toContain('{(1, 2) (2, 1)}');
    expect(apply(t, deletePoint(t, p, 2))).toContain('{(0, 0) (1, 2)}');
  });

  it('keeps a point per line when the author wrote them so', () => {
    const t = pic('    \\addplot coordinates {\n      (0,0)\n      (1,2)\n    };');
    const p = only(t).plots[0]!;
    expect(apply(t, insertPoint(t, p, 2, [2, 1]))).toContain('      (1,2)\n      (2,1)\n    }');
  });

  it('sets, inserts and deletes rows of an inline table, columns kept aligned', () => {
    const t = pic('    \\addplot table[x=n, y=t] {\n      n   t    w\n      1   0.5  9\n      2   1.1  9\n    };');
    const p = only(t).plots[0]!;
    expect(apply(t, setPoint(t, p, 0, [null, 0.75]))).toContain('      1   0.75 9\n');
    expect(apply(t, insertPoint(t, p, 2, [4, 2]))).toContain('      2   1.1  9\n      4   2    nan\n    }');
    expect(apply(t, insertPoint(t, p, 0, [0, 0.1]))).toContain('w\n      0   0.1  nan\n      1   0.5');
    expect(apply(t, deletePoint(t, p, 0))).toContain('w\n      2   1.1  9\n    }');
    expect(apply(t, setTableCell(t, p, 1, 2, '7'))).toContain('2   1.1  7\n');
    expect(setTableCell(t, p, 1, 2, 'a b')).toBeNull();
  });

  it('handles tables with row sep=\\\\ and the last row without a line end', () => {
    const t = pic('    \\addplot table[row sep=\\\\] {x y\\\\ 0 1\\\\ 1 2\\\\};');
    const p = only(t).plots[0]!;
    expect(dataPoints(t, p).points.map((q) => q.data)).toEqual([[0, 1], [1, 2]]);
    expect(apply(t, insertPoint(t, p, 2, [2, 3]))).toContain('{x y\\\\ 0 1\\\\ 1 2\\\\\n2 3\\\\}');
    expect(apply(t, deletePoint(t, p, 0))).toContain('{x y\\\\ 1 2\\\\}');
    const u = pic('    \\addplot table {\n      0 1\n      1 2};');
    const q = only(u).plots[0]!;
    expect(apply(u, deletePoint(u, q, 1))).toContain('{\n      0 1};');
    expect(apply(u, insertPoint(u, q, 2, [2, 3]))).toContain('      1 2\n      2 3};');
  });

  it('refuses points that are not numbers in the text', () => {
    const t = pic('    \\addplot coordinates {\\pts};\n    \\addplot coordinates {(a,1) (b,2)};');
    const a = only(t);
    expect(setPoint(t, a.plots[0]!, 0, [1, 1])).toBeNull();
    expect(setPoint(t, a.plots[1]!, 0, [1, 1])).toBeNull();
    expect(apply(t, setPoint(t, a.plots[1]!, 0, [null, 3]))).toContain('(a,3)');
  });

  it('insert then delete gives the text back; a set point reads back (generated points)', () => {
    const num = fc.integer({ min: -999, max: 999 }).map((n) => n / 10);
    fc.assert(
      fc.property(fc.array(fc.tuple(num, num), { minLength: 1, maxLength: 6 }), fc.tuple(num, num), fc.nat(), fc.constantFrom(' ', '\n      ', '  '), (pts, q, k, sep) => {
        const t = pic(`    \\addplot coordinates {${pts.map(([x, y]) => `(${x},${y})`).join(sep)}};`);
        const p = only(t).plots[0]!;
        const at = k % (pts.length + 1);
        const ins = apply(t, insertPoint(t, p, at, q));
        const p2 = only(ins).plots[0]!;
        const read = dataPoints(ins, p2).points.map((d) => d.data);
        expect(read).toHaveLength(pts.length + 1);
        expect(read[at]).toEqual(q);
        expect(apply(ins, deletePoint(ins, p2, at))).toBe(t);
        const set = apply(t, setPoint(t, p, at % pts.length, q) ?? []);
        expect(dataPoints(set, only(set).plots[0]!).points[at % pts.length]!.data).toEqual(q);
      }),
    );
  });

  it('insert then delete gives a table back (generated tables)', () => {
    const cell = fc.integer({ min: 0, max: 9999 }).map((n) => String(n / 100));
    fc.assert(
      fc.property(fc.array(fc.tuple(cell, cell), { minLength: 1, maxLength: 5 }), fc.tuple(cell, cell), fc.nat(), fc.boolean(), (rows, q, k, header) => {
        const lines = [...(header ? ['x y'] : []), ...rows.map(([x, y]) => `${x} ${y}`)];
        const t = pic(`    \\addplot table {\n${lines.map((l) => `      ${l}`).join('\n')}\n    };`);
        const p = only(t).plots[0]!;
        const at = k % (rows.length + 1);
        const values = q.map(Number);
        const ins = apply(t, insertPoint(t, p, at, values));
        const p2 = only(ins).plots[0]!;
        expect(dataPoints(ins, p2).points[at]!.data).toEqual(values);
        expect(apply(ins, deletePoint(ins, p2, at))).toBe(t);
      }),
    );
  });
});

describe('expressions, plots and the legend', () => {
  it('sets an expression, its domain and samples where they are written', () => {
    const t = pic('    \\addplot[samples=20] {x^2};', '[domain=0:1]');
    const a = only(t);
    const p = a.plots[0]!;
    expect(apply(t, setExpression(t, p, 'sin(deg(x))'))).toContain('{sin(deg(x))};');
    expect(apply(t, setDomain(t, a, p, -1, 2))).toContain('[domain=-1:2]');
    expect(apply(t, setSamples(t, a, p, 50))).toContain('[samples=50]');
    expect(setDomain(t, a, p, 2, 1)).toBeNull();
  });

  it('adds a plot after the last, with its legend entry as the legend is written', () => {
    const t = pic('    \\addplot coordinates {(0,0)};\n    \\addlegendentry{a}');
    const a = only(t);
    const s = apply(t, addPlot(t, a, { kind: 'coordinates', points: [[1, 1], [2, 2]] }, { legend: 'b' }));
    expect(s).toContain('\\addlegendentry{a}\n    \\addplot coordinates {(1,1) (2,2)};\n    \\addlegendentry{b}\n');
    const l = pic('    \\addplot {x};\n    \\legend{a}');
    const s2 = apply(l, addPlot(l, only(l), { kind: 'expression', expr: 'x^2', domain: [0, 2] }, { options: ['red'], legend: 'b' }));
    expect(s2).toContain('\\addplot+[red, domain=0:2] {x^2};');
    expect(s2).toContain('\\legend{a,b}');
    const e = pic('');
    expect(apply(e, addPlot(e, only(e), { kind: 'table', header: ['x', 'y'], rows: [['1', '2'], ['10', '3']] }))).toContain('\\addplot table {\n      x  y\n      1  2\n      10 3\n    };');
  });

  it('removes a plot with its line and its legend entry', () => {
    const t = pic('    \\addplot coordinates {(0,0)};\n    \\addlegendentry{a}\n    \\addplot coordinates {(1,1)};\n    \\addlegendentry{b}');
    const s = apply(t, removePlot(t, only(t), 0));
    expect(s).toBe(pic('    \\addplot coordinates {(1,1)};\n    \\addlegendentry{b}'));
    const l = pic('    \\addplot {x};\n    \\addplot {2*x};\n    \\legend{a, b}');
    expect(apply(l, removePlot(l, only(l), 1))).toBe(pic('    \\addplot {x};\n    \\legend{a}'));
    expect(apply(l, removePlot(l, only(l), 0))).toBe(pic('    \\addplot {2*x};\n    \\legend{b}'));
  });

  it('sets legend entries in each manner, and refuses one that would label another plot', () => {
    const t = pic('    \\addplot {x};\n    \\addlegendentry{a}\n    \\addplot {2*x};');
    const a = only(t);
    expect(apply(t, setLegendEntry(t, a, 0, 'A'))).toContain('\\addlegendentry{A}');
    expect(apply(t, setLegendEntry(t, a, 1, 'b'))).toContain('\\addplot {2*x};\n    \\addlegendentry{b}');
    const n = pic('    \\addplot {x};\n    \\addplot {2*x};');
    expect(setLegendEntry(n, only(n), 1, 'b')).toBeNull();
    const l = pic('    \\addplot {x};\n    \\addplot {2*x};', '[legend entries={a}]');
    expect(apply(l, setLegendEntry(l, only(l), 1, 'b, c'))).toContain('legend entries={a,{b, c}}');
    expect(apply(l, removeLegendEntry(l, only(l), 0))).toContain('legend entries={}');
    const img = pic('    \\addlegendimage{red, mark=*}\n    \\addlegendentry{image}\n    \\addplot {x};');
    expect(only(img).loops).toBe(false);
    expect(apply(img, setLegendEntry(img, only(img), 0, 'x'))).toContain('\\addplot {x};\n    \\addlegendentry{x}');
    const f = pic('    \\addplot[forget plot] {x};\n    \\addplot {2*x};\n    \\legend{b}');
    expect(apply(f, setLegendEntry(f, only(f), 1, 'B'))).toContain('\\legend{B}');
    expect(setLegendEntry(f, only(f), 0, 'x')).toBeNull();
  });

  it('moves a plot with its entry, reordering a \\legend list, and says which plots change style', () => {
    const t = pic('    \\addplot {x};\n    \\addlegendentry{a}\n    \\addplot[red] {2*x};\n    \\addlegendentry{b}\n    \\addplot+[dashed] {3*x};\n    \\addlegendentry{c}');
    const r = movePlot(t, only(t), 0, 2)!;
    expect(applyReplacements(t, r.reps)).toBe(pic('    \\addplot[red] {2*x};\n    \\addlegendentry{b}\n    \\addplot+[dashed] {3*x};\n    \\addlegendentry{c}\n    \\addplot {x};\n    \\addlegendentry{a}'));
    expect(r.restyled).toEqual([0, 2]);
    const l = pic('    \\addplot {x};\n    \\addplot {2*x};\n    \\legend{a, b}');
    const r2 = movePlot(l, only(l), 1, 0)!;
    expect(applyReplacements(l, r2.reps)).toBe(pic('    \\addplot {2*x};\n    \\addplot {x};\n    \\legend{b, a}'));
  });
});

/** An axis's capture as tfcapture.tex writes it, made up: x 0..2 → 0..100 pt, y 0..4 → 0..60 pt, from (10, 20). */
function fakeCap(o: { log?: boolean; rotate?: number } = {}): AxisCapture {
  const r = ((o.rotate ?? 0) * Math.PI) / 180;
  const rot = (p: Pt): Pt => [10 + p[0] * Math.cos(r) - p[1] * Math.sin(r), 20 + p[0] * Math.sin(r) + p[1] * Math.cos(r)];
  return {
    line: 1,
    dim: 2,
    scales: [
      { mode: 'lin', dir: 'n', min: 0, max: 2, basis: Math.E },
      o.log ? { mode: 'log', dir: 'n', min: 0, max: Math.log(1000) / Math.log(10), basis: 10 } : { mode: 'lin', dir: 'n', min: 0, max: 4, basis: Math.E },
      { mode: 'lin', dir: 'n', min: null, max: null, basis: Math.E },
    ],
    probes: [rot([-10, -20]), rot([90, -20]), rot([-10, 40])],
    place: [1, 0, 0, 1, 0, 0],
    passes: [],
    marksAfter: [],
    inner: 0,
  };
}

describe('the map', () => {
  it('puts data on the canvas and back (linear, log, rotated)', () => {
    for (const cap of [fakeCap(), fakeCap({ log: true }), fakeCap({ rotate: 30 })]) {
      fc.assert(
        fc.property(fc.double({ min: -5, max: 5, noNaN: true }), fc.double({ min: 0.01, max: 900, noNaN: true }), (x, y) => {
          const c = dataToCanvas(cap, [x, y])!;
          const d = canvasToData(cap, c)!;
          expect(Math.abs(d[0] - x)).toBeLessThan(1e-6 * Math.max(1, Math.abs(x)));
          expect(Math.abs(d[1] - y)).toBeLessThan(1e-6 * Math.max(1, Math.abs(y)));
        }),
      );
    }
    expect(dataToCanvas(fakeCap(), [0, 0])).toEqual([0, 0]);
    expect(dataToCanvas(fakeCap({ log: true }), [1, -1])).toBeNull();
    expect(valueAt(fakeCap(), 1, [0, 30])).toBeCloseTo(2);
  });

  it('writes log data with significant digits by the scale at the value', () => {
    // 60 pt for 3 decades: at 0.001 one unit is ~8700 pt
    expect(dataText(0.0012345, 8686, true)).toBe('0.00123');
    expect(dataText(123.45, 0.0868, true)).toBe('123');
    expect(dataText(1.5, 50, false, 1.5002)).toBeNull();
    expect(dataText(1.5, 50, false, 1.502)).toBe('1.5');
  });
});

describe('the capture reader', () => {
  it('places an axis drawn in a nested picture by its bounding box and its node', () => {
    const cap = [
      'TFCAP 1 pdftex 3.1.10',
      'M 0',
      'AXIS 3',
      '< 3',
      'AXL 2 lin,n,0,2, lin,n,0,4, lin,n,,,',
      'AXC 0pt 0pt 100pt 0pt 0pt 60pt',
      'AXP 0 v',
      'S 3',
      'P \\pgfsyssoftpath@movetotoken {0.0pt}{0.0pt}\\pgfsyssoftpath@linetotoken {50.0pt}{30.0pt}',
      'E 3',
      'AXQ',
      'AXP 0 m',
      'AXK 50.0pt 30.0pt',
      'AXQ',
      '> -20pt -10pt 110pt 70pt',
      'N tikz@f@1|pgfplots@low@level@shape|south west|3|0pt 0pt 0pt|{2.0}{0.0}{0.0}{2.0}{5pt}{7pt}|;',
      'AXE',
      'M 1',
    ].join('\n');
    const r = readAxisCaptures(cap);
    const a = r.byMark.get(0)![0]!;
    // nested (x, y) → node box (x + 20, y + 10) → 2·that + (5, 7)
    expect(a.probes[0]).toEqual([45, 27]);
    expect(a.probes[1]).toEqual([245, 27]);
    expect(a.marksAfter[0]!.marks[0]).toEqual([145, 87]);
    expect(a.passes[0]!.paths[0]![1]).toEqual(['lineto', 145, 87]);
    expect(dataToCanvas(a, [1, 2])).toEqual([145, 87]);
  });

  it('keeps an axis drawn on the picture itself (set layers) where it is, and leaves a colorbar out', () => {
    const cap = ['M 2', 'AXIS 3', 'AXL 2 lin,n,0,1, lin,n,0,1, lin,n,,,', 'AXC 1pt 2pt 3pt 2pt 1pt 4pt', 'AXIS 9', 'AXL 2 lin,n,0,1, lin,n,0,1, lin,n,,,', 'AXC 0pt 0pt 1pt 0pt 0pt 1pt', 'AXE', 'AXE'].join('\n');
    const r = readAxisCaptures(cap);
    expect(r.byMark.get(2)).toHaveLength(1);
    expect(r.byMark.get(2)![0]!.probes[0]).toEqual([1, 2]);
    expect(r.byMark.get(2)![0]!.inner).toBe(1);
    expect(readAxisCaptures('TFCAP 1\nAXUNSUPPORTED pgfplots 1.17\n').unsupported).toEqual(['pgfplots 1.17']);
    // an axis in a picture inside a node's picture: placed once, still not on the marked picture's canvas
    const deep = ['M 0', '< 1', 'AXIS 3', '< 3', 'AXL 2 lin,n,0,1, lin,n,0,1, lin,n,,,', 'AXC 0pt 0pt 1pt 0pt 0pt 1pt', '> 0pt 0pt 1pt 1pt', 'N tikz@f@1|pgfplots@low@level@shape|south west|3|0pt 0pt 0pt|{1.0}{0.0}{0.0}{1.0}{0pt}{0pt}|;', 'AXE', '> 0pt 0pt 1pt 1pt'].join('\n');
    expect(readAxisCaptures(deep).byMark.get(0)).toBeUndefined();
  });
});
