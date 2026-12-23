/**
 * The picture window's plot mode (src/picture/plot-mode.ts, docs/26 §5): what the canvas shows of
 * an axis and what its drags write, on axes typeset by TeXforge's own pdfTeX (packages/tikz
 * test/typeset.ts; needs MPTIKZ_DIR, else those tests are skipped), and the pure parts without TeX.
 */

import { describe, expect, it } from 'vitest';
import { applyReplacements, parsePicture, readAxis, type Pt } from '@texforge/tikz';
import { available, typesetPicture } from '../../tikz/test/typeset.ts';
import { axisShape, matchesFor, outlineOf, typesetOf, type Box, type Typeset } from '../src/picture/model.ts';
import { axisFields, axisSelection, chain, diffReplacement, dragEdge, dragPoint, edgeHandles, holdLimits, niceStep, plotLabel, pointHandles, snapToTicks, tableView, tickGrid, type AxisSel } from '../src/picture/plot-mode.ts';

const engine = available();
const paperOf = (pic: string): string => `\\documentclass{article}\n\\usepackage{pgfplots}\n\\pgfplotsset{compat=1.18}\n\\usepgfplotslibrary{groupplots}\n\\begin{document}\n${pic}\n\\end{document}\n`;

/** `files`: the project's other files TeX reads; `read`: those the window has read (all of them unless given). */
async function typeset(pic: string, files?: Record<string, string>, read: Record<string, string> | undefined = files): Promise<Typeset> {
  const paper = paperOf(pic);
  const from = paper.indexOf(pic);
  const r = await typesetPicture(paper, { from, to: from + pic.length }, files ? { files } : {});
  expect(r.errors).toEqual([]);
  const by = read ? { text: (n: string) => read[n] ?? null, why: (n: string) => (n in read ? null : 'not in the test') } : undefined;
  return typesetOf(pic, new TextEncoder().encode(r.capture), [0, 0, 400, 400], by);
}

/** The axis selection of the picture's first item, as the window makes it (its own parse, matched by order). */
function selOf(t: Typeset): AxisSel {
  const pic = parsePicture(t.text);
  const matches = matchesFor(pic, t);
  const sel = axisSelection(t.text, pic.items[0], t, matches);
  if (!sel) throw new Error('no axis');
  return sel;
}

const near = (a: Pt | null, b: Pt | null, tol = 0.3): boolean => !!a && !!b && Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;

const LINE = String.raw`\begin{tikzpicture}
\begin{axis}[width=8cm, height=6cm]
  \addplot coordinates {(0,1) (1,3) (2,2) (3,4)};
  \addlegendentry{data}
\end{axis}
\end{tikzpicture}`;

describe('plot mode without TeX', () => {
  it('niceStep rounds as pgfplots does: 1, 2 or 5 times a power of ten', () => {
    expect([0.07, 0.16, 0.3, 0.9, 1, 1.2, 3, 3.6, 7.6, 12, 4000].map(niceStep)).toEqual([0.05, 0.2, 0.2, 1, 1, 1, 2, 5, 10, 10, 5000]);
  });

  it('chain makes two keys of one list one after the other, as one replacement', () => {
    const text = '\\begin{axis}[width=5cm]\n\\addplot {x};\n\\end{axis}';
    const span = { from: 0, to: text.length };
    const r = chain(text, span, 0, [
      (t, ax) => [{ from: ax.options!.span.to - 1, to: ax.options!.span.to - 1, insert: ', xmin=0' }],
      (t, ax) => [{ from: ax.options!.span.to - 1, to: ax.options!.span.to - 1, insert: ', xmax=4' }],
    ])!;
    expect(r.text).toBe('\\begin{axis}[width=5cm, xmin=0, xmax=4]\n\\addplot {x};\n\\end{axis}');
    expect(applyReplacements(text, r.reps)).toBe(r.text);
    expect(r.reps).toHaveLength(1);
    expect(chain(text, span, 0, [() => null])).toBeNull();
    expect(diffReplacement('abc', 'abc')).toEqual([]);
  });

  it('axisFields reads limits, labels, scales, grid, ticks, legend and stacking from the text', () => {
    const text = String.raw`\begin{semilogyaxis}[xmin=0, xmax=5, xlabel={$n$, steps}, grid=both, xtick distance=0.5, ytick={1,10,100}, legend pos=north west, ybar stacked]
  \addplot coordinates {(1,2) (2,20)};
  \addlegendentry{a}
  \addplot table {
    x y
    1 3
    2 30
  };
\end{semilogyaxis}`;
    const axis = readAxis(text, { from: 0, to: text.length })![0]!;
    const f = axisFields(text, axis, null);
    expect(f.limits.map((l) => [l.min, l.max])).toEqual([
      [0, 5],
      [null, null],
    ]);
    expect(f.labels).toEqual({ xlabel: '$n$, steps', ylabel: '', title: '' });
    expect(f.modes).toEqual(['linear', 'log']);
    expect(f.grid).toBe('both');
    expect(f.ticks).toEqual([
      { kind: 'every', value: '0.5' },
      { kind: 'at', value: '1,10,100' },
    ]);
    expect(f.legendPos).toBe('north west');
    expect([f.stackable, f.stacked]).toEqual([true, true]);
    expect(plotLabel(text, axis, 0)).toBe('a');
    expect(plotLabel(text, axis, 1)).toBe('a table of 2 rows');
    expect(tableView(text, axis.plots[0]!)).toMatchObject({ kind: 'coordinates', header: ['x', 'y'], rows: [['1', '2'], ['2', '20']], why: null });
    expect(tableView(text, axis.plots[1]!)).toMatchObject({ kind: 'table', header: ['x', 'y'], rows: [['1', '3'], ['2', '30']], cols: [0, 1], why: null });
  });

  it('a 3d axis’s fields: z limits and label, the view (pgfplots’ default when none; another form not written here)', () => {
    const text = String.raw`\begin{axis}[zmin=-1, zlabel={$z$}, view={60}{ 20 }]
  \addplot3[surf] {x*y};
\end{axis}`;
    const axis = readAxis(text, { from: 0, to: text.length })![0]!;
    const f = axisFields(text, axis, null);
    expect(f.three).toBe(true);
    expect(f.z).toEqual({ min: '-1', max: null, drawnMin: null, drawnMax: null, label: '$z$' });
    expect(f.view).toEqual({ az: '60', el: '20', why: null });
    const none = '\\begin{axis}\n\\addplot3 {x};\n\\end{axis}';
    expect(axisFields(none, readAxis(none, { from: 0, to: none.length })![0]!, null).view).toEqual({ az: '', el: '', why: null });
    const keys = '\\begin{axis}[view/h=40]\n\\addplot3 {x};\n\\end{axis}';
    expect(axisFields(keys, readAxis(keys, { from: 0, to: keys.length })![0]!, null).view?.why).toMatch(/view\/… keys/);
    const flat = '\\begin{axis}\n\\addplot {x};\n\\end{axis}';
    const f2 = axisFields(flat, readAxis(flat, { from: 0, to: flat.length })![0]!, null);
    expect([f2.three, f2.z, f2.view]).toEqual([false, null, null]);
  });

  it('limits of symbolic coordinates are not dragged', () => {
    const text = String.raw`\begin{axis}[symbolic x coords={a,b,c}, xtick=data]
  \addplot coordinates {(a,1) (b,2) (c,3)};
\end{axis}`;
    const axis = readAxis(text, { from: 0, to: text.length })![0]!;
    expect(axisFields(text, axis, null).limits[0]!.why).toMatch(/symbolic x coords/);
    expect(axisFields(text, axis, null).limits[1]!.why).toBeNull();
  });
});

describe.skipIf(!engine)('plot mode on axes TeX typeset', () => {
  it('an axis selected: its run, its four edges and its points, all draggable', async () => {
    const t = await typeset(LINE);
    const sel = selOf(t);
    expect(sel.current).toBe(true);
    expect(sel.texts).toHaveLength(1);
    const run = sel.runs[0]!;
    expect(run.mapped).toBe(true);
    const edges = edgeHandles(t.text, sel.texts[0]!, run);
    expect(edges.map((e) => `${'xy'[e.axis]}${e.end}`)).toEqual(['xmin', 'xmax', 'ymin', 'ymax']);
    // xmin's edge is left of xmax's, ymin's below ymax's
    expect(edges[0]!.at[0]).toBeLessThan(edges[1]!.at[0]);
    expect(edges[2]!.at[1]).toBeLessThan(edges[3]!.at[1]);
    const points = pointHandles(run);
    expect(points.map((p) => [p.plot, p.index, p.drag])).toEqual([
      [0, 0, 'xy'],
      [0, 1, 'xy'],
      [0, 2, 'xy'],
      [0, 3, 'xy'],
    ]);
    expect(axisFields(t.text, sel.texts[0]!, run).limits[0]!.drawnMin).toBeLessThan(0);
  });

  it('an edge dragged writes the limit under the pointer (snapped to a tick); TeX draws the axis to it, the frame where it was', async () => {
    const t = await typeset(LINE);
    const sel = selOf(t);
    const run = sel.runs[0]!;
    const xmax = edgeHandles(t.text, sel.texts[0]!, run)[1]!;
    // the point drawn at x = 2 (the third point), a little off: snapped to the tick at 2
    const target = run.plots[0]!.points[2]!.canvas!;
    const r = dragEdge(t.text, { span: sel.item.span, panel: 0 }, run, xmax, [target[0] + 1.5, xmax.at[1]], { pan: false, snap: true, tolPt: 6 });
    expect(r.words).toBe('xmax = 2');
    const out = applyReplacements(t.text, r.reps!);
    expect(out).toContain('\\begin{axis}[width=8cm, height=6cm, xmax=2]');
    const t2 = await typeset(out);
    const run2 = selOf(t2).runs[0]!;
    expect(run2.cap!.scales[0].max).toBeCloseTo(2, 6);
    // the frame keeps its size: x = 2 is drawn where the edge was
    expect(near(run2.plots[0]!.points[2]!.canvas, [xmax.at[0], run2.plots[0]!.points[2]!.canvas![1]], 0.3)).toBe(true);
    // past the other limit: nothing
    const xmin = edgeHandles(t.text, sel.texts[0]!, run)[0]!;
    expect(dragEdge(t.text, { span: sel.item.span, panel: 0 }, run, xmin, [xmax.at[0] + 20, xmin.at[1]], { pan: false, snap: false, tolPt: 6 }).reps).toBeNull();
  });

  it('⇧: an edge dragged moves both limits (a pan)', async () => {
    const pic = LINE.replace('[width=8cm, height=6cm]', '[width=8cm, height=6cm, xmin=0, xmax=4]');
    const t = await typeset(pic);
    const sel = selOf(t);
    const run = sel.runs[0]!;
    const xmin = edgeHandles(t.text, sel.texts[0]!, run)[0]!;
    const one = run.plots[0]!.points[1]!.canvas!;
    const r = dragEdge(t.text, { span: sel.item.span, panel: 0 }, run, xmin, [one[0], xmin.at[1]], { pan: true, snap: true, tolPt: 6 });
    expect(r.words).toBe('x from 1 to 5');
    expect(applyReplacements(t.text, r.reps!)).toContain('xmin=1, xmax=5]');
  });

  it('a point dragged with the computed limits held: the frame stays, the point lands where it was dropped; released, the limits go', async () => {
    const t = await typeset(LINE);
    const sel = selOf(t);
    const run = sel.runs[0]!;
    const h = pointHandles(run)[1]!;
    const drop: Pt = [h.at[0] + 14, h.at[1] + 18];
    const r = dragPoint(t.text, { span: sel.item.span, panel: 0 }, run, h, drop, { snap: false, tolPt: 6, hold: true });
    expect(r.reps).not.toBeNull();
    // the edit alone: the point's numbers
    const edited = applyReplacements(t.text, r.reps!);
    expect(edited).toMatch(/\\addplot coordinates \{\(0,1\) \([\d.]+,[\d.]+\) \(2,2\) \(3,4\)\};/);
    expect(edited).not.toContain('xmin');
    // the candidate holds the drawn limits
    expect(r.candidate).toMatch(/xmin=-?[\d.]+, xmax=[\d.]+, ymin=[\d.]+, ymax=[\d.]+\]/);
    const held = await typeset(r.candidate!);
    const run2 = selOf(held).runs[0]!;
    // the same frame (the probes), and the point where the overlay drew it
    run.cap!.probes.forEach((p, i) => expect(near(p, run2.cap!.probes[i]!, 0.05)).toBe(true));
    expect(near(run2.plots[0]!.points[1]!.canvas, r.at, 0.3)).toBe(true);
    expect(near(r.at, drop, 0.3)).toBe(true);
    // the others where they were
    for (const i of [0, 2, 3]) expect(near(run2.plots[0]!.points[i]!.canvas, run.plots[0]!.points[i]!.canvas, 0.05)).toBe(true);
    // all limits written: nothing to hold
    expect(holdLimits(r.candidate!, { from: 0, to: r.candidate!.length }, 0, run.cap!)).toBeNull();
  });

  it('a bar is dragged along its length only; a point snaps to a tick when near one', async () => {
    const pic = String.raw`\begin{tikzpicture}
\begin{axis}[ybar, ymin=0, ymax=10, width=8cm, height=6cm]
  \addplot coordinates {(1,3) (2,5) (3,4)};
\end{axis}
\end{tikzpicture}`;
    const t = await typeset(pic);
    const sel = selOf(t);
    const run = sel.runs[0]!;
    const h = pointHandles(run)[0]!;
    expect(h.drag).toBe('y');
    const g = tickGrid(t.text, sel.texts[0]!, run.cap!, 1);
    expect(g).toEqual({ step: 2 });
    // up by about 2.9 units: snapped to 6 (a tick)
    const per = (run.cap!.probes[2]![1] - run.cap!.probes[0]![1]) / 10;
    const r = dragPoint(t.text, { span: sel.item.span, panel: 0 }, run, h, [h.at[0] + 30, h.at[1] + 2.9 * per], { snap: true, tolPt: 0.2 * per, hold: false });
    expect(r.data).toEqual([1, 6]);
    expect(applyReplacements(t.text, r.reps!)).toContain('coordinates {(1,6) (2,5) (3,4)}');
    expect(r.candidate).toBe(applyReplacements(t.text, r.reps!));
    expect(snapToTicks(t.text, sel.texts[0]!, run.cap!, 1, 6.6, 0.2 * per)).toBe(6.6);
  });

  it('a table in a file (docs/26 P5): its rows are the points; a drag edits the file’s text, the paper’s not', async () => {
    const pic = String.raw`\begin{tikzpicture}
\begin{axis}[xmin=0, xmax=4, ymin=0, ymax=5, width=8cm, height=6cm]
  \addplot table[col sep=comma] {data/a.csv};
  \addplot table {data/far.dat};
\end{axis}
\end{tikzpicture}`;
    const csv = 'x,y\n0,1\n1,3\n2,2\n3,4\n';
    const t = await typeset(pic, { 'data/a.csv': csv, 'data/far.dat': 'x y\n1 1\n2 2\n' }, { 'data/a.csv': csv });
    const sel = selOf(t);
    const run = sel.runs[0]!;
    const pm = run.plots[0]!;
    expect(pm.data?.file).toBe('data/a.csv');
    expect(pm.points.map((p) => p.data)).toEqual([[0, 1], [1, 3], [2, 2], [3, 4]]);
    expect(pm.drag).toBe('xy');
    // the second file is not given (as one outside the project is not read): its reason, no points
    expect(run.plots[1]!.points).toEqual([]);
    expect(run.plots[1]!.why).toBe('data/far.dat: not in the test');
    const h = pointHandles(run).find((x) => x.plot === 0 && x.index === 1)!;
    const per = (run.cap!.probes[2]![1] - run.cap!.probes[0]![1]) / 5;
    const r = dragPoint(t.text, { span: sel.item.span, panel: 0 }, run, h, [h.at[0], h.at[1] - 2 * per], { snap: true, tolPt: 0.2 * per, hold: false, files: (n) => (n === 'data/a.csv' ? csv : null) });
    expect(r.data![0]).toBe(1);
    expect(r.data![1]).toBeCloseTo(1, 6);
    expect(r.reps).toEqual([]);
    expect(r.candidate).toBe(t.text);
    expect(r.file?.name).toBe('data/a.csv');
    expect(r.file?.text).toBe('x,y\n0,1\n1,1\n2,2\n3,4\n');
    // TeX typesets the edited file: the point is drawn where it was dropped
    const t2 = await typeset(pic, { 'data/a.csv': r.file!.text, 'data/far.dat': 'x y\n1 1\n2 2\n' });
    expect(near(selOf(t2).runs[0]!.plots[0]!.points[1]!.canvas, r.at, 0.3)).toBe(true);
    // a file not read: the point is not dragged
    expect(dragPoint(t.text, { span: sel.item.span, panel: 0 }, run, h, h.at, { snap: false, tolPt: 1, hold: false }).words).toMatch(/data\/a\.csv, which is not read/);
  });

  it('an axis item’s outline is put where pgfplots placed the axis (the room of its labels); its frame is a hit area; a groupplot’s panels: their frames', async () => {
    const pic = String.raw`\begin{tikzpicture}
\begin{axis}[width=8cm, height=6cm, ylabel={A long label}, xlabel={x}]
  \addplot coordinates {(0,1) (1,3)};
\end{axis}
\end{tikzpicture}`;
    const t = await typeset(pic);
    const m = t.match.items[0]!;
    const shape = axisShape(t, m)!;
    const place = shape.place!;
    // a shift by the labels' room, left and below
    expect(place.slice(0, 4)).toEqual([1, 0, 0, 1]);
    expect(place[4]).toBeGreaterThan(10);
    expect(place[5]).toBeGreaterThan(5);
    expect(shape.drop).toBe(false);
    const frame = shape.frames[0]!;
    // as captured the drawing is off the frame by the shift; placed, its frame is the run's
    const raw = boxOfPaths(outlineOf(m).paths);
    const placed = boxOfPaths(shape.inner.paths, place);
    expect(Math.abs(raw[0] - frame[0])).toBeGreaterThan(10);
    for (let k = 0; k < 4; k++) expect(Math.abs(placed[k]! - frame[k]!)).toBeLessThan(0.5);
    within(t, onCanvas(t, m));

    const group = String.raw`\begin{tikzpicture}
\begin{groupplot}[group style={group size=2 by 1}, width=5cm, height=4cm, ylabel=y]
\nextgroupplot
  \addplot coordinates {(0,0) (1,1)};
\nextgroupplot
  \addplot coordinates {(0,0) (2,3)};
\end{groupplot}
\end{tikzpicture}`;
    const g = await typeset(group);
    const gs = axisShape(g, g.match.items[0]!)!;
    expect(gs.drop).toBe(true);
    expect(gs.frames).toHaveLength(2);
    expect(gs.frames[1]![0]).toBeGreaterThan(gs.frames[0]![2]);
    // what is drawn of it (the frames, and the nodes the panels were put in) is on the panels
    const gb = onCanvas(g, g.match.items[0]!);
    expect(gb.length).toBeGreaterThan(2);
    within(g, gb);
  });

  it('every box of an axis’s outline lies on what TeX drew: one with a legend, a function and labels, and a 3d one', async () => {
    const pic = String.raw`\begin{tikzpicture}
\begin{axis}[width=8cm, height=5.5cm, xlabel={Round}, ylabel={Share choosing A}, legend pos=south east]
  \addplot coordinates {(0,0.5) (1,0.62) (2,0.74) (3,0.83) (4,0.9)};
  \addlegendentry{observed}
  \addplot[red, domain=0:4, samples=40] {1/(1+exp(-0.9*x))};
  \addlegendentry{model}
\end{axis}
\end{tikzpicture}`;
    const t = await typeset(pic);
    const m = t.match.items[0]!;
    const boxes = onCanvas(t, m);
    within(t, boxes);
    // inside the frame there is only the legend: its box and its entries' (none at the first point,
    // where a legend's cells are captured before pgf moves them), each in the frame's lower right
    const frame = axisShape(t, m)!.frames[0]!;
    const inside = onCanvas(t, m, true).filter((b) => b[0] > frame[0] + 1 && b[1] > frame[1] + 1 && b[2] < frame[2] - 1 && b[3] < frame[3] - 1);
    expect(inside.length).toBeGreaterThanOrEqual(3);
    for (const b of inside) {
      expect(b[0]).toBeGreaterThan((frame[0] + frame[2]) / 2);
      expect(b[3]).toBeLessThan((frame[1] + frame[3]) / 2);
    }
    // no box is the frame moved: those of its size are on it
    for (const b of boxes.filter((b) => Math.abs(b[2] - b[0] - (frame[2] - frame[0])) < 1 && Math.abs(b[3] - b[1] - (frame[3] - frame[1])) < 1))
      for (let k = 0; k < 4; k++) expect(Math.abs(b[k]! - frame[k]!)).toBeLessThan(0.5);

    const three = String.raw`\begin{tikzpicture}
\begin{axis}[view={60}{30}, xlabel={x}, ylabel={y}, zlabel={z}, width=7cm]
  \addplot3[surf, samples=5, domain=0:1] {x*y};
\end{axis}
\end{tikzpicture}`;
    const d = await typeset(three);
    const ds = axisShape(d, d.match.items[0]!)!;
    expect(ds.frames).toEqual([]);
    const db = onCanvas(d, d.match.items[0]!);
    expect(db.length).toBeGreaterThan(3);
    within(d, db);
  });
});

/** The box of path data's points, through `p` when given. */
function boxOfPaths(paths: string[], p?: number[]): Box {
  const n = paths.join(' ').match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)!.map(Number);
  const pts: Pt[] = [];
  for (let k = 0; k + 1 < n.length; k += 2) pts.push(p ? [p[0]! * n[k]! + p[2]! * n[k + 1]! + p[4]!, p[1]! * n[k]! + p[3]! * n[k + 1]! + p[5]!] : [n[k]!, n[k + 1]!]);
  const xs = pts.map((q) => q[0]);
  const ys = pts.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Every box the window draws for an axis item (its nodes' boxes, each path's box unless `nodes`, its frames), on the canvas. */
function onCanvas(t: Typeset, m: Typeset['match']['items'][number], nodes = false): Box[] {
  const s = axisShape(t, m)!;
  const p = s.place ?? [1, 0, 0, 1, 0, 0];
  const placed = (b: Box): Box => boxOfPaths([`${b[0]} ${b[1]} ${b[2]} ${b[1]} ${b[2]} ${b[3]} ${b[0]} ${b[3]}`], p);
  const paths = (o: { paths: string[] }): Box[] => (nodes ? [] : o.paths.map((d) => boxOfPaths([d])));
  const inner = s.drop ? [] : [...s.inner.boxes, ...paths(s.inner)].map(placed);
  return [...inner, ...s.outer.boxes, ...paths(s.outer), ...s.frames];
}

/** Each box lies in the picture's bounding box as TeX gave it (the axis and its labels). */
function within(t: Typeset, boxes: Box[]): void {
  const bb = t.match.capture.bbox!;
  for (const b of boxes) {
    expect(b[0]).toBeGreaterThan(bb[0] - 1);
    expect(b[1]).toBeGreaterThan(bb[1] - 1);
    expect(b[2]).toBeLessThan(bb[2] + 1);
    expect(b[3]).toBeLessThan(bb[3] + 1);
  }
}
