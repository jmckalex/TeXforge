// Stage 8a, the model: repeats (\foreach), matrices, plots and inline \tikz. Reading and every edit
// on generated text and on the corpus, each edit through the round-trip oracle; then, with TeX,
// the copies of repeats, the places of matrix cells, the points of plots and the items of inline
// pictures against the capture.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Item, Picture, Replacement, Statement } from '../src/index.ts';
import {
  applyReplacements,
  copiesOf,
  cellsOf,
  deleteColumn,
  deletePlotPoint,
  deleteRow,
  flatItems,
  insertColumn,
  insertInlineStatement,
  insertPlotPoint,
  insertRow,
  iterations,
  listValues,
  makeRepeat,
  markPicture,
  matchPicture,
  nodeSpecs,
  matrixCells,
  movePlotPoint,
  parsePicture,
  picturesIn,
  plotsOf,
  print,
  printScaled,
  readCapture,
  readInline,
  readMatrix,
  readPlot,
  readRepeat,
  repeatCopies,
  setCellName,
  setCellText,
  setMatrixSep,
  setOption,
  setPlotDomain,
  setPlotExpression,
  setPlotSamples,
  setPlotSmooth,
  setRepeatCount,
  setRepeatRange,
  setRepeatStep,
  setRowGap,
  toEnvironment,
  toGroupForm,
  unrollRepeat,
} from '../src/index.ts';
import { available, CORPUS, typesetPicture } from './typeset.ts';

/** An edit applied: its replacements do not overlap, and the text parses and prints back. */
function apply(text: string, reps: readonly Replacement[] | null): string {
  expect(reps).not.toBeNull();
  const sorted = [...reps!].sort((a, b) => a.from - b.from || a.to - b.to);
  for (let k = 1; k < sorted.length; k++) expect(sorted[k]!.from).toBeGreaterThanOrEqual(sorted[k - 1]!.to);
  const out = applyReplacements(text, reps!);
  expect(print(parsePicture(out))).toBe(out);
  return out;
}

const pic = (body: string): string => `\\begin{tikzpicture}\n${body}\n\\end{tikzpicture}`;
const items = (t: string): Item[] => flatItems(parsePicture(t).items).map((x) => x.item);
const firstRepeat = (t: string) => readRepeat(t, items(t).find((i) => readRepeat(t, i))!)!;
const firstMatrix = (t: string) => readMatrix(t, items(t).find((i): i is Statement => i.kind === 'statement' && i.command === 'matrix')!)!;
const values = (t: string): string[] | undefined => iterations(firstRepeat(t))?.map((i) => i.bindings[firstRepeat(t).vars[0]!.name]!);
const corpusPictures = (): Array<{ name: string; text: string }> =>
  fs
    .readdirSync(CORPUS)
    .filter((f) => f.endsWith('.tex'))
    .flatMap((name) => {
      const paper = fs.readFileSync(path.join(CORPUS, name), 'utf8');
      return picturesIn(paper).map((f) => ({ name, text: paper.slice(f.from, f.to) }));
    });

describe('repeats', () => {
  it('nested repeats share one budget of copies: beyond it none, and the reason (review #14)', () => {
    const t = pic('\\foreach \\x in {1,...,100} \\foreach \\y in {1,...,100} \\fill (\\x,\\y) circle (1pt);');
    const r = firstRepeat(t);
    expect(copiesOf(t, r)).toBeNull();
    expect(unrollRepeat(t, r)).toBeNull();
    expect(unrollRepeat(t, r, { deep: false })).not.toBeNull();
    const fake = { statements: [] } as unknown as Parameters<typeof repeatCopies>[2];
    expect(repeatCopies(t, r, fake).why).toMatch(/more than 2000 copies/);
    // within it, as before
    const small = pic('\\foreach \\x in {1,...,40} \\foreach \\y in {1,...,40} \\fill (\\x,\\y) circle (1pt);');
    expect(copiesOf(small, firstRepeat(small))).toHaveLength(1600);
  });

  it('reads variables, options, list and body', () => {
    const t = pic('  \\foreach \\x/\\c [count=\\i from 0, evaluate=\\x as \\h using \\x/2] in {0/red, 1.5/blue} { \\fill[\\c] (\\x,0) circle (\\h); }');
    const r = firstRepeat(t);
    expect(r.vars.map((v) => v.name)).toEqual(['\\x', '\\c']);
    expect(r.count).toMatchObject({ variable: '\\i', from: 0 });
    expect(r.evaluate.map((e) => [e.variable, e.using])).toEqual([['\\h', '\\x/2']]);
    expect(r.list.entries.map((e) => e.value)).toEqual(['0/red', '1.5/blue']);
    expect(r.body.braced).toBe(true);
    expect(r.body.items).toHaveLength(1);
    expect(iterations(r)!.map((i) => i.bindings)).toEqual([
      { '\\x': '0', '\\c': 'red', '\\i': '0', '\\h': '0' },
      { '\\x': '1.5', '\\c': 'blue', '\\i': '1', '\\h': '0.75' },
    ]);
  });

  it('counts ranges as pgffor does', () => {
    expect(values(pic('\\foreach \\x in {0,1,...,4} \\fill (\\x,0) circle (1pt);'))).toEqual(['0', '1', '2', '3', '4']);
    expect(values(pic('\\foreach \\x in {1,...,4} \\fill (\\x,0) circle (1pt);'))).toEqual(['1', '2', '3', '4']);
    expect(values(pic('\\foreach \\x in {10,...,7} \\fill (\\x,0) circle (1pt);'))).toEqual(['10', '9', '8', '7']);
    expect(values(pic('\\foreach \\x in {1,3,...,8,20} \\fill (\\x,0) circle (1pt);'))).toEqual(['1', '3', '5', '7', '20']);
    // 0.1 is 6554sp: TeX prints 13108sp as 0.20001, and the fifth step passes 0.5, so pgffor stops at 0.40002
    expect(values(pic('\\foreach \\x in {0,0.1,...,0.5} \\fill (\\x,0) circle (1pt);'))).toEqual(['0', '0.1', '0.20001', '0.30002', '0.40002']);
    expect(values(pic('\\foreach \\x in {a,...,e} \\node at (0,0) {\\x};'))).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(values(pic('\\foreach \\x in {2^1,2^...,2^4} \\node at (0,0) {$\\x$};'))).toEqual(['2^1', '2^2', '2^3', '2^4']);
    expect(values(pic('\\foreach \\p in {(0,0),(1,{2}),{x}} \\fill \\p circle (1pt);'))).toEqual(['(0,0)', '(1,{2})', 'x']);
    expect(printScaled(19662)).toBe('0.30002');
    expect(listValues([{ span: { from: 0, to: 0 }, text: '...', value: '...', dots: true }])).toBeNull();
  });

  it('edits the range, the step and the count', () => {
    const t = pic('  \\foreach \\x in {0, 1, ..., 4} \\fill (\\x,0) circle (1pt);');
    const r = firstRepeat(t);
    expect(apply(t, setRepeatRange(t, r, 2, 6))).toContain('{2, 3, ..., 6}');
    const one = pic('  \\foreach \\x in {1,...,4} \\fill (\\x,0) circle (1pt);');
    expect(apply(one, setRepeatRange(one, firstRepeat(one), 2, 6))).toContain('{2,...,6}');
    expect(apply(t, setRepeatRange(t, r, 0, 1, 0.25))).toContain('{0, 0.25, ..., 1}');
    expect(apply(t, setRepeatStep(t, r, 2))).toContain('{0, 2, ..., 4}');
    expect(apply(t, setRepeatCount(t, r, 3))).toContain('{0, 1, ..., 2}');
    // a list pgffor would count otherwise is written out
    expect(apply(t, setRepeatRange(t, r, 0, 0.5, 0.1))).toContain('{0, 0.1, 0.2, 0.3, 0.4, 0.5}');
    const u = pic('  \\foreach \\c in {red,green,blue} \\fill[\\c] (0,0) circle (1pt);');
    const ru = firstRepeat(u);
    expect(apply(u, setRepeatCount(u, ru, 2))).toContain('{red,green}');
    expect(setRepeatCount(u, ru, 4)).toBeNull();
    expect(setRepeatCount(u, ru, 3)).toEqual([]);
    expect(setRepeatRange(t, r, 0, 4, -1)).toBeNull();
  });

  it('makes a repeat from one statement', () => {
    const t = pic('  \\draw (0,0) circle (0.2);');
    const st = items(t)[0] as Statement;
    const c = st.ops.find((o) => o.kind === 'coord')!;
    expect(c.kind).toBe('coord');
    const out = apply(t, makeRepeat(t, st, [{ coord: c as never, axis: 0 }]));
    expect(out).toContain('\\foreach \\x in {0,1,...,4} \\draw (\\x,0) circle (0.2);');
    // two numbers moving together, a step of a half
    const u = pic('  \\draw (1,0) -- (3,1);');
    const su = items(u)[0] as Statement;
    const pts = su.ops.flatMap((o) => (o.kind === 'coord' ? [o] : o.kind === 'line' && o.target !== 'cycle' ? [o.target] : []));
    const out2 = apply(u, makeRepeat(u, su, [{ coord: pts[0]!, axis: 0 }, { coord: pts[1]!, axis: 0 }], { count: 3, step: 0.5 }));
    expect(out2).toContain('\\foreach \\x in {1,1.5,...,2} \\draw (\\x,0) -- (\\x+2,1);');
    // the variable the statement already uses is not taken
    const v = pic('  \\node at (2,0) {\\x};');
    const sv = items(v)[0] as Statement;
    const at = nodeSpecs(sv)[0]!.at!;
    expect(apply(v, makeRepeat(v, sv, [{ coord: at, axis: 0 }], { count: 2 }))).toContain('\\foreach \\y in {2,3} \\node at (\\y,0) {\\x};');
  });

  it('unrolls into plain statements', () => {
    const t = pic('  \\foreach \\x in {0,1,2} \\draw (\\x,0) -- (\\x+1, {2*\\x});\n  \\draw (0,0) -- (1,1);');
    const out = apply(t, unrollRepeat(t, firstRepeat(t)));
    expect(out).toBe(pic('  \\draw (0,0) -- (1, 0);\n  \\draw (1,0) -- (2, 2);\n  \\draw (2,0) -- (3, 4);\n  \\draw (0,0) -- (1,1);'));
    const n = pic('  \\foreach \\i in {1,2} \\foreach \\j in {1,...,\\i} \\fill (\\i,\\j) circle (1pt);');
    expect(apply(n, unrollRepeat(n, firstRepeat(n)))).toBe(pic('  \\fill (1,1) circle (1pt);\n  \\fill (2,1) circle (1pt);\n  \\fill (2,2) circle (1pt);'));
    const shallow = apply(n, unrollRepeat(n, firstRepeat(n), { deep: false }));
    expect(shallow).toBe(pic('  \\foreach \\j in {1,...,1} \\fill (1,\\j) circle (1pt);\n  \\foreach \\j in {1,...,2} \\fill (2,\\j) circle (1pt);'));
  });

  it('reads every \\foreach of the corpus, and its list edits print back', () => {
    let n = 0;
    for (const { text } of corpusPictures()) {
      const p = parsePicture(text);
      for (const { item } of flatItems(p.items)) {
        const r = readRepeat(text, item);
        if (!r) continue;
        n++;
        if (!iterations(r)) continue;
        const reps = setRepeatCount(text, r, 1);
        if (reps) apply(text, reps);
        const un = unrollRepeat(text, r);
        if (un) apply(text, un);
      }
    }
    expect(n).toBeGreaterThanOrEqual(8);
  });
});

describe('matrices', () => {
  const m = pic('  \\matrix (m) [matrix of nodes, row sep=2mm] {\n    a  & bb & c \\\\\n    d  &    & f \\\\\n  };');

  it('reads the grid', () => {
    const mx = firstMatrix(m);
    expect(mx.kind).toBe('nodes');
    expect(mx.name).toBe('m');
    expect(mx.rows.map((r) => r.cells.map((c) => (c.empty ? '' : m.slice(c.text!.from, c.text!.to))))).toEqual([
      ['a', 'bb', 'c'],
      ['d', '', 'f'],
    ]);
    expect(mx.columns).toBe(3);
  });

  it('edits cells, names, rows, columns and separations', () => {
    const mx = firstMatrix(m);
    expect(apply(m, setCellText(m, mx, 1, 2, 'xyz'))).toContain('    a  & xyz & c \\\\');
    expect(apply(m, setCellText(m, mx, 2, 2, 'e'))).toContain('    d  & e  & f \\\\');
    expect(apply(m, setCellName(m, mx, 1, 1, 'top'))).toContain('|(top)| a  & bb & c');
    expect(apply(m, insertRow(m, mx, 2, ['p', 'q', 'r']))).toContain('    a  & bb & c \\\\\n    p  & q  & r \\\\\n    d  &    & f \\\\');
    expect(apply(m, deleteRow(m, mx, 1))).toBe(pic('  \\matrix (m) [matrix of nodes, row sep=2mm] {\n    d  &    & f \\\\\n  };'));
    expect(apply(m, insertColumn(m, mx, 2, ['1', '2']))).toContain('    a  & 1 & bb & c \\\\\n    d  & 2 &    & f \\\\');
    expect(apply(m, deleteColumn(m, mx, 2))).toContain('    a  & c \\\\\n    d  & f \\\\');
    expect(apply(m, deleteColumn(m, mx, 3))).toContain('    a  & bb \\\\\n    d  &    \\\\');
    expect(apply(m, setMatrixSep(m, mx, 'column', '3mm'))).toContain('[matrix of nodes, row sep=2mm, column sep=3mm]');
    expect(apply(m, setMatrixSep(m, mx, 'row', null))).toContain('[matrix of nodes]');
    expect(apply(m, setRowGap(m, mx, 1, '1ex'))).toContain('c \\\\[1ex]');
    const cells = pic('  \\matrix {\n    \\node (l) {left}; & \\node {right}; \\\\\n  };');
    const cx = firstMatrix(cells);
    expect(cx.kind).toBe('cells');
    expect(apply(cells, setCellText(cells, cx, 1, 2, 'R'))).toContain('\\node {R};');
    expect(apply(cells, setCellName(cells, cx, 1, 2, 'r'))).toContain('\\node (r) {right};');
  });

  it('reads every matrix of the corpus; every row and column edit prints back', () => {
    let n = 0;
    for (const { text } of corpusPictures()) {
      for (const { item } of flatItems(parsePicture(text).items)) {
        if (item.kind !== 'statement' || item.command !== 'matrix') continue;
        const mx = readMatrix(text, item);
        expect(mx, text.slice(item.span.from, item.span.to)).not.toBeNull();
        n++;
        for (let r = 1; r <= mx!.rows.length + 1; r++) apply(text, insertRow(text, mx!, r));
        // the only row is not deleted (the matrix would be empty)
        if (mx!.rows.length === 1) expect(deleteRow(text, mx!, 1)).toBeNull();
        else
          for (let r = 1; r <= mx!.rows.length; r++) {
            const out = apply(text, deleteRow(text, mx!, r));
            const again = flatItems(parsePicture(out).items).find((x) => x.item.kind === 'statement' && x.item.command === 'matrix');
            expect(readMatrix(out, again!.item as Statement)!.rows.length).toBe(mx!.rows.length - 1);
          }
        for (let c = 1; c <= mx!.columns + 1; c++) apply(text, insertColumn(text, mx!, c));
        for (let c = 1; c <= mx!.columns; c++) apply(text, deleteColumn(text, mx!, c));
        for (const cl of cellsOf(mx!)) {
          const reps = setCellText(text, mx!, cl.row, cl.column, 'T');
          if (reps) apply(text, reps);
        }
      }
    }
    expect(n).toBeGreaterThanOrEqual(6);
  });
});

describe('plots', () => {
  const t = pic('  \\begin{scope}[samples=9]\n    \\draw[domain=0:2, smooth] plot (\\x, {\\x*\\x/4}) -- plot coordinates {(3,1) (4,0)};\n  \\end{scope}');
  const p = parsePicture(t);
  const st = flatItems(p.items).find((x) => x.item.kind === 'statement')!.item as Statement;
  const [expr, coords] = plotsOf(st);

  it('reads plots with the settings in force', () => {
    const e = readPlot(t, p, st, expr!.op);
    expect(e.source).toBe('expression');
    expect([e.domain.start, e.domain.end, e.domain.from]).toEqual(['0', '2', 'statement']);
    expect([e.samples.value, e.samples.from]).toEqual(['9', 'scope']);
    expect([e.handler.value, e.variable.value]).toEqual(['smooth', '\\x']);
    expect(t.slice(e.expression!.y.from, e.expression!.y.to)).toBe('{\\x*\\x/4}');
    const c = readPlot(t, p, st, coords!.op);
    expect(c.source).toBe('coordinates');
    expect(coords!.op.joined).toBe(true);
    expect(coords!.op.points!.map((q) => t.slice(q.span.from, q.span.to))).toEqual(['(3,1)', '(4,0)']);
  });

  it('edits domain, samples, smooth, the expression and the points', () => {
    const e = readPlot(t, p, st, expr!.op);
    expect(apply(t, setPlotDomain(t, e, -1, 1))).toContain('\\draw[domain=-1:1, smooth]');
    expect(apply(t, setPlotSamples(t, e, 30))).toContain('plot[samples=30] (\\x');
    expect(apply(t, setPlotSmooth(t, e, false))).toContain('\\draw[domain=0:2, sharp plot]');
    expect(setPlotSamples(t, e, 1)).toBeNull();
    expect(apply(t, setPlotExpression(t, e, { y: 'sin(\\x r)' }))).toContain('plot (\\x, {sin(\\x r)})');
    expect(apply(t, setPlotExpression(t, e, { x: '2*\\x' }))).toContain('plot (2*\\x, {\\x*\\x/4})');
    const op = coords!.op;
    expect(apply(t, insertPlotPoint(t, op, 1, '(3.5,2)'))).toContain('{(3,1) (3.5,2) (4,0)}');
    expect(apply(t, insertPlotPoint(t, op, 2, '(5,1)'))).toContain('{(3,1) (4,0) (5,1)}');
    expect(apply(t, deletePlotPoint(t, op, 0))).toContain('{(4,0)}');
    expect(apply(t, deletePlotPoint(t, op, 1))).toContain('{(3,1)}');
    const s = pic('  \\draw plot[smooth cycle] coordinates {(0,0) (1,1) (2,0)};');
    const sp = parsePicture(s);
    const sst = sp.items[0] as Statement;
    const info = readPlot(s, sp, sst, plotsOf(sst)[0]!.op);
    expect(apply(s, setPlotSmooth(s, info, false))).toContain('plot[sharp cycle]');
  });

  it('keeps plot file and plot function shown, with a reason', () => {
    const f = parsePicture(pic('  \\draw plot file {data.table};\n  \\draw plot function {x**2};'));
    expect(f.items.map((i) => (i.kind === 'statement' ? i.whole : null))).toEqual([false, false]);
    expect((f.items[0] as Statement).ops.some((o) => o.kind === 'unknown' && o.what === 'plot file')).toBe(true);
  });
});

describe('inline pictures', () => {
  it('parses the three forms and prints back', () => {
    for (const s of ['\\tikz \\draw (0,0) circle (1ex);', '\\tikz[baseline]{\\draw (0,0) -- (1,0); \\fill (0,0) circle (1pt);}', '\\tikz[x=1em] \\node (q) at (1,0) {q};', '\\tikz{}']) {
      const p = parsePicture(s);
      expect(print(p)).toBe(s);
      expect(p.inline).toBeTruthy();
    }
    const g = parsePicture('\\tikz[baseline]{\\draw (0,0) -- (1,0); \\fill (0,0) circle (1pt);}');
    expect(g.inline!.form).toBe('group');
    expect(g.items).toHaveLength(2);
    expect(g.options).toBeTruthy();
    const one = parsePicture('\\tikz \\draw (0,0) circle (1ex);');
    expect(one.inline!.form).toBe('single');
    expect(one.items).toHaveLength(1);
  });

  it('is found in a paper with its range, and edits keep it inline', () => {
    const paper = 'A dot \\tikz \\fill (0,0) circle (2pt); and \\tikz[baseline]{\\draw (0,0) -- (1em,0);} here.';
    const found = picturesIn(paper);
    expect(found.map((f) => f.inline)).toEqual([true, true]);
    const a = readInline(paper, found[0]!)!;
    expect(a.form).toBe('single');
    expect(paper.slice(a.range.from, a.range.to)).toBe('\\tikz \\fill (0,0) circle (2pt);');
    const t = a.pic.text;
    expect(apply(t, insertInlineStatement(a.pic, '\\draw (0,0) -- (1,0);'))).toBe('\\tikz {\\fill (0,0) circle (2pt); \\draw (0,0) -- (1,0);}');
    expect(apply(t, toGroupForm(a.pic))).toBe('\\tikz {\\fill (0,0) circle (2pt);}');
    expect(applyReplacements(t, toEnvironment(a.pic))).toBe('\\begin{tikzpicture} \\fill (0,0) circle (2pt);\\end{tikzpicture}');
    const b = readInline(paper, found[1]!)!;
    expect(apply(b.pic.text, insertInlineStatement(b.pic, '\\fill (0,0) circle (1pt);'))).toBe('\\tikz[baseline]{\\draw (0,0) -- (1em,0); \\fill (0,0) circle (1pt);}');
    expect(apply(b.pic.text, setOption(b.pic.text, b.pic, 'baseline', '-0.5ex'))).toBe('\\tikz[baseline=-0.5ex]{\\draw (0,0) -- (1em,0);}');
    expect(applyReplacements(b.pic.text, toEnvironment(b.pic))).toBe('\\begin{tikzpicture}[baseline]\\draw (0,0) -- (1em,0);\\end{tikzpicture}');
  });

  it('is marked as an environment is: \\tfthis before \\tikz, marks inside', () => {
    expect(markPicture(parsePicture('\\tikz{\\draw (0,0) -- (1,0); \\fill (0,0) circle (1pt);}')).text).toBe('\\tfthis\\tikz{\\tfmark{0}\\draw (0,0) -- (1,0); \\tfmark{1}\\fill (0,0) circle (1pt);\\tfmark{2}}');
    expect(markPicture(parsePicture('\\tikz \\draw (0,0) circle (1ex);')).text).toBe('\\tfthis\\tikz \\tfmark{0}\\draw (0,0) circle (1ex);');
  });
});

describe.skipIf(!available())('with TeX: the run against the model', () => {
  const runAll = async (paper: string): Promise<Array<{ pic: Picture; match: ReturnType<typeof matchPicture> }>> => {
    const out = [];
    for (const f of picturesIn(paper)) {
      const run = await typesetPicture(paper, f, {});
      expect(run.errors).toEqual([]);
      out.push({ pic: run.pic, match: matchPicture(run.pic, run.marked, readCapture(run.capture)) });
    }
    return out;
  };

  it('ties every copy of the corpus repeats to its statements', { timeout: 300_000 }, async () => {
    const paper = fs.readFileSync(path.join(CORPUS, 'repeats.tex'), 'utf8');
    let n = 0;
    for (const { pic: p, match } of await runAll(paper))
      for (const m of match.items) {
        const r = readRepeat(p.text, m.item);
        if (!r) continue;
        const { copies, why } = repeatCopies(p.text, r, m);
        expect(why).toBeNull();
        expect(copies.every((c) => c.confirmed)).toBe(true);
        n += copies.length;
      }
    // 5 circles, 2 pairs, 4 rays, 6 squares, 5 dots (the drifting range stops at 0.40002)
    expect(n).toBe(5 + 3 + 4 + 6 + 5);
  });

  it('places matrix cells where TikZ puts them', { timeout: 300_000 }, async () => {
    const paper =
      '\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{matrix}\n\\begin{document}\n\\begin{tikzpicture}\n' +
      '  \\matrix (m) [matrix of nodes, row sep=2mm, column sep=3mm, nodes={draw}] at (1,0.5) {\n    a & bbb & c \\\\\n    dd & & f \\\\[4mm]\n    |[red] (g)| g & h & \\\\\n  };\n' +
      '  \\matrix[column sep=5mm, row sep=4pt, nodes={thick}] at (0,-3) {\n    \\node[draw] (l) {left}; & \\node (r) {right}; \\\\\n    \\draw (0,0) -- (1,1); & \\node[circle,draw] (o) {o}; \\\\\n  };\n' +
      '  \\foreach \\n in {m-1-1,m-1-2,m-1-3,m-2-1,m-2-3,g,m-3-2,l,r,o} \\coordinate (k-\\n) at (\\n.center);\n' +
      '\\end{tikzpicture}\n\\end{document}\n';
    const { pic: p, match } = (await runAll(paper))[0]!;
    const truth = new Map<string, number[]>();
    for (const m of match.items) for (const s of m.statements) for (const node of s.allNodes) if (node.name.startsWith('k-')) truth.set(node.name.slice(2), node.anchors.center!);
    let n = 0;
    for (const m of match.items) {
      if (m.item.kind !== 'statement' || m.item.command !== 'matrix') continue;
      expect(m.status).toBe('editable');
      const mm = matrixCells(p.text, readMatrix(p.text, m.item)!, m);
      expect(mm.placed).toBe('exact');
      for (const c of mm.cells)
        for (const node of c.nodes) {
          const want = truth.get(node.name);
          expect(want, node.name).toBeDefined();
          expect(node.anchors.center![0]).toBeCloseTo(want![0]!, 2);
          expect(node.anchors.center![1]).toBeCloseTo(want![1]!, 2);
          n++;
        }
    }
    expect(n).toBe(10);
  });

  it('gives the points of plot coordinates handles, and moves them', { timeout: 300_000 }, async () => {
    const paper = '\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\n\\begin{tikzpicture}\n  \\draw[mark=*] plot coordinates {(0,0) (1,0.5) (2,0)} -- +(1,0);\n  \\draw plot[smooth cycle] coordinates {(4,0) (5,1) (6,0) (5,-1)};\n\\end{tikzpicture}\n\\end{document}\n';
    const { pic: p, match } = (await runAll(paper))[0]!;
    const [a, b] = match.items;
    expect(a!.vertices.filter((v) => v.plot !== undefined && v.draggable).map((v) => v.plot)).toEqual([0, 1, 2]);
    expect(b!.vertices.filter((v) => v.plot !== undefined && v.draggable).map((v) => v.plot)).toEqual([0, 1, 2, 3]);
    const v = a!.vertices.find((x) => x.plot === 1)!;
    const moved = apply(p.text, movePlotPoint(p.text, a!, v, [v.canvas[0], v.canvas[1] + 28.45274], { alone: true }));
    expect(moved).toContain('{(0,0) (1,1.5) (2,0)} -- +(1,0)');
    const last = a!.vertices.find((x) => x.plot === 2)!;
    const moved2 = apply(p.text, movePlotPoint(p.text, a!, last, [last.canvas[0] + 28.45274, last.canvas[1]], { alone: true }));
    expect(moved2).toContain('{(0,0) (1,0.5) (3,0)} -- +(0,0)');
  });

  it('reads the items of inline pictures in a paragraph', { timeout: 300_000 }, async () => {
    const paper = fs.readFileSync(path.join(CORPUS, 'inline-text.tex'), 'utf8');
    const runs = await runAll(paper);
    const inline = picturesIn(paper).map((f, i) => ({ f, r: runs[i]! })).filter((x) => x.f.inline);
    expect(inline.length).toBe(5);
    for (const { r } of inline) {
      expect(r.pic.inline).toBeTruthy();
      expect(r.match.items.length).toBeGreaterThan(0);
      for (const m of r.match.items) if (m.item.kind === 'statement' && m.item.whole) expect(m.status, r.pic.text).toBe('editable');
    }
  });
});
