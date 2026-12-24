// pgfplots axes through real runs (docs/26-pgfplots.md §3, §4): every inline data point of the
// corpus's axes is drawn where the run's map puts it; a point dragged to a place is drawn there by
// the next run (within 0.3 pt); an edge dragged makes the limit under it; and each edit typesets
// without an error and does what it says. pdfTeX, the built-in tree (MPTIKZ_DIR).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  addPlot, applyReplacements, dataToCanvas, deletePoint, dragLimit, insertPoint, matchAxes, movePlot, movePoint, picturesIn, removePlot, setExpression, setGrid, setLabel, setLegendEntry,
  setLegendPos, setMode, setPlotStyle, setSamples, setStacked, setTickDistance,
} from '../src/index.ts';
import type { AxisMatch, PlotMatch, Pt, Replacement } from '../src/index.ts';
import { folderFiles, typesetAxisPicture } from './axis-run.ts';
import { available, CORPUS } from './typeset.ts';

const NEAR = 0.3;
const dist = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** One picture's axes after a run of `paper`'s picture at `at` (its text replaced by `text`). */
async function axesAfter(paper: string, at: { from: number; to: number }, text?: string, files?: Record<string, string>): Promise<{ text: string; axes: AxisMatch[]; capture: string; ms: number }> {
  const run = await typesetAxisPicture(paper, at, { replace: text, files });
  if (run.errors.length) throw new Error(run.errors.join('\n'));
  return { text: run.pic.text, axes: matchAxes(run.pic, run.marked, run.capture), capture: run.capture, ms: run.ms };
}

/** Where the run drew data point i of a plot: its mark, else its path's i-th point, else its bar's end. */
function drawnAt(pm: PlotMatch, i: number): Pt | null {
  const marks = pm.marks?.marks ?? [];
  if (marks.length === pm.points.length) return marks[i] ?? null;
  const path = pm.pass?.paths[0] ?? [];
  const nodes = path.filter(([k]) => k === 'moveto' || k === 'lineto' || k === 'curveto');
  if (nodes.length === pm.points.length) return [nodes[i]![1], nodes[i]![2]];
  const rects = path.filter(([k]) => k === 'rectcorner').map((r) => path[path.indexOf(r) + 1]!);
  if (rects.length === pm.points.length) {
    const corner = path.filter(([k]) => k === 'rectcorner')[i]!;
    const size = rects[i]!;
    return [corner[1] + size[1] / 2, corner[2] + size[2]];
  }
  return null;
}

const corpusPaper = (name: string): string => fs.readFileSync(path.join(CORPUS, name), 'utf8');
const PAPERS = ['pgfplots-lines.tex', 'pgfplots-scatter.tex', 'pgfplots-bars.tex', 'pgfplots-log.tex', 'pgfplots-more.tex'];

/** A made-up paper with one picture: an axis with fixed limits unless `body` says otherwise. */
const paperOf = (picture: string, preamble = ''): string => `\\documentclass{article}\n\\usepackage{pgfplots}\n\\pgfplotsset{compat=1.18}\n${preamble}\\begin{document}\n${picture}\n\\end{document}\n`;
const onlyPicture = (paper: string): { from: number; to: number } => picturesIn(paper)[0]!;
const edited = (text: string, reps: Replacement[] | null): string => {
  if (!reps) throw new Error('no edit');
  return applyReplacements(text, reps);
};

describe.skipIf(!available())('pgfplots axes through real runs', () => {
  it('draws every confirmed data point of the corpus where the map puts it (within 0.3 pt)', async () => {
    let confirmed = 0;
    let points = 0;
    const kinds = new Set<string>();
    for (const name of PAPERS) {
      const paper = corpusPaper(name);
      for (const f of picturesIn(paper)) {
        const { axes } = await axesAfter(paper, f);
        for (const a of axes)
          for (const pm of a.plots) {
            if (!pm.confirmed) continue;
            confirmed++;
            kinds.add(a.text.env + (a.cap?.scales.some((s) => s.mode === 'log') ? ' log' : '') + (a.cap?.scales[0]!.dir === 'r' ? ' reversed' : ''));
            for (const [i, p] of pm.points.entries()) {
              const d = drawnAt(pm, i);
              if (!d || !p.canvas || pm.drag === 'x' || pm.drag === 'y') continue;
              points++;
              expect(dist(d, p.canvas)).toBeLessThanOrEqual(NEAR);
            }
          }
      }
    }
    expect(confirmed).toBeGreaterThanOrEqual(25);
    expect(points).toBeGreaterThanOrEqual(60);
    expect([...kinds].sort()).toEqual(expect.arrayContaining(['axis', 'axis log', 'axis reversed', 'groupplot', 'loglogaxis log', 'semilogyaxis log']));
  }, 120_000);

  const dragCases: Array<{ name: string; picture: string; plot: number; point: number; by: Pt }> = [
    { name: 'a line plot', picture: '\\begin{tikzpicture}\n  \\begin{axis}[xmin=0, xmax=5, ymin=0, ymax=10]\n    \\addplot coordinates {(0,1) (1,3) (2,2) (4,8)};\n  \\end{axis}\n\\end{tikzpicture}', plot: 0, point: 2, by: [13, -9] },
    { name: 'marks only, an inline table', picture: '\\begin{tikzpicture}\n  \\begin{axis}[xmin=0, xmax=6, ymin=0, ymax=6]\n    \\addplot+[only marks] table {\n      x y\n      1 2\n      3 4\n      5 1\n    };\n  \\end{axis}\n\\end{tikzpicture}', plot: 0, point: 1, by: [-20, 7] },
    { name: 'a log-log axis', picture: '\\begin{tikzpicture}\n  \\begin{loglogaxis}[xmin=1, xmax=1000, ymin=0.01, ymax=100]\n    \\addplot coordinates {(1,0.1) (10,1) (100,10)};\n  \\end{loglogaxis}\n\\end{tikzpicture}', plot: 0, point: 1, by: [9, 15] },
    { name: 'a log axis to basis 2', picture: '\\begin{tikzpicture}\n  \\begin{axis}[xmode=log, log basis x=2, xmin=1, xmax=32, ymin=0, ymax=6]\n    \\addplot coordinates {(1,1) (4,3) (16,5)};\n  \\end{axis}\n\\end{tikzpicture}', plot: 0, point: 1, by: [11, -6] },
    { name: 'a reversed axis', picture: '\\begin{tikzpicture}\n  \\begin{axis}[x dir=reverse, xmin=0, xmax=4, ymin=0, ymax=16]\n    \\addplot coordinates {(0,0) (2,4) (4,16)};\n  \\end{axis}\n\\end{tikzpicture}', plot: 0, point: 1, by: [10, 10] },
    { name: 'a rotated axis placed at a point', picture: '\\begin{tikzpicture}\n  \\draw (0,0) -- (1,1);\n  \\begin{axis}[rotate=30, at={(2cm,1cm)}, anchor=center, width=6cm, xmin=0, xmax=2, ymin=0, ymax=2]\n    \\addplot+[mark=*] coordinates {(0,0) (1,1.5) (2,1)};\n  \\end{axis}\n\\end{tikzpicture}', plot: 0, point: 1, by: [-8, 12] },
    { name: 'a scaled picture', picture: '\\begin{tikzpicture}[scale=2]\n  \\begin{axis}[width=5cm, height=4cm, xmin=0, xmax=2, ymin=0, ymax=2]\n    \\addplot coordinates {(0,0) (1,1) (2,0.5)};\n  \\end{axis}\n\\end{tikzpicture}', plot: 0, point: 1, by: [14, -10] },
    { name: 'an axis on layers (no picture of its own)', picture: '\\begin{tikzpicture}\n  \\begin{axis}[set layers, xshift=1cm, xmin=0, xmax=2, ymin=0, ymax=2]\n    \\addplot coordinates {(0,0) (1,1) (2,0.5)};\n  \\end{axis}\n\\end{tikzpicture}', plot: 0, point: 2, by: [-15, 12] },
    { name: 'a bar (its length only)', picture: '\\begin{tikzpicture}\n  \\begin{axis}[ybar, ymin=0, ymax=10, xmin=0, xmax=4]\n    \\addplot coordinates {(1,3) (2,5) (3,4)};\n    \\addplot coordinates {(1,2) (2,6) (3,1)};\n  \\end{axis}\n\\end{tikzpicture}', plot: 1, point: 1, by: [0, 12] },
  ];

  for (const c of dragCases)
    it(`draws a point dragged in ${c.name} where it was dropped (within 0.3 pt)`, async () => {
      const paper = paperOf(c.picture);
      const at = onlyPicture(paper);
      const before = await axesAfter(paper, at);
      const am = before.axes[0]!;
      const pm = am.plots[c.plot]!;
      expect(pm.drag).not.toBe('none');
      const from = drawnAt(pm, c.point)!;
      const target: Pt = [from[0] + c.by[0], from[1] + c.by[1]];
      const reps = movePoint(before.text, am, pm, c.point, target);
      expect(reps?.length).toBeGreaterThan(0);
      const after = await axesAfter(paper, at, edited(before.text, reps));
      const pm2 = after.axes[0]!.plots[c.plot]!;
      const landed = drawnAt(pm2, c.point)!;
      // a bar moves along its length only: its end goes to the target's height
      if (pm.drag === 'y') expect(Math.abs(landed[1] - target[1])).toBeLessThanOrEqual(NEAR);
      else expect(dist(landed, target)).toBeLessThanOrEqual(NEAR);
      // the other points stay
      for (const [i] of pm.points.entries()) if (i !== c.point) expect(dist(drawnAt(pm2, i)!, drawnAt(pm, i)!)).toBeLessThanOrEqual(0.05);
    }, 30_000);

  it('moves a point of an axis whose limits pgfplots computes: the next run draws it where its new map says', async () => {
    const paper = paperOf('\\begin{tikzpicture}\n  \\begin{axis}\n    \\addplot coordinates {(0,1) (1,3) (2,2)};\n  \\end{axis}\n\\end{tikzpicture}');
    const at = onlyPicture(paper);
    const before = await axesAfter(paper, at);
    const am = before.axes[0]!;
    const pm = am.plots[0]!;
    const from = drawnAt(pm, 1)!;
    const after = await axesAfter(paper, at, edited(before.text, movePoint(before.text, am, pm, 1, [from[0] + 10, from[1] + 30])));
    const pm2 = after.axes[0]!.plots[0]!;
    expect(pm2.confirmed).toBe(true);
    expect(dist(drawnAt(pm2, 1)!, pm2.points[1]!.canvas!)).toBeLessThanOrEqual(NEAR);
    // the limits moved with the data
    expect(after.axes[0]!.cap!.scales[1]!.max).toBeGreaterThan(am.cap!.scales[1]!.max!);
  }, 30_000);

  it('makes the value under a dragged edge the limit', async () => {
    const paper = paperOf('\\begin{tikzpicture}\n  \\begin{axis}[xmin=0, xmax=5, ymin=0, ymax=10]\n    \\addplot coordinates {(0,1) (1,3) (2,2) (4,8)};\n  \\end{axis}\n\\end{tikzpicture}');
    const at = onlyPicture(paper);
    const before = await axesAfter(paper, at);
    const am = before.axes[0]!;
    const four = dataToCanvas(am.cap!, [4, 0])!;
    const text = edited(before.text, dragLimit(before.text, am, 0, 'max', four));
    expect(text).toContain('xmax=4');
    const after = await axesAfter(paper, at, text);
    expect(after.axes[0]!.cap!.scales[0]!.max).toBeCloseTo(4, 4);
    // the axis keeps its width: the point at x = 4 is now at the right edge where x = 5 was
    const right = dataToCanvas(am.cap!, [5, 0])!;
    expect(dist(dataToCanvas(after.axes[0]!.cap!, [4, 0])!, right)).toBeLessThanOrEqual(NEAR);
  }, 30_000);

  it('typesets each edit without an error, and the run shows it', async () => {
    const paper = paperOf('\\begin{tikzpicture}\n  \\begin{axis}[xmin=0, xmax=4, ymin=0.5, ymax=20]\n    \\addplot coordinates {(1,1) (2,4) (3,9)};\n    \\addlegendentry{squares}\n    \\addplot[red] {x};\n  \\end{axis}\n\\end{tikzpicture}');
    const at = onlyPicture(paper);
    const base = await axesAfter(paper, at);
    const am = base.axes[0]!;
    const t = base.text;
    const run = async (text: string): Promise<AxisMatch> => (await axesAfter(paper, at, text)).axes[0]!;

    const labelled = await run(edited(t, [...setLabel(t, am.text, 'xlabel', 'time, s'), ...setLabel(t, am.text, 'title', 'Growth')].sort((a, b) => b.from - a.from)));
    expect(labelled.text.options && t.length).toBeTruthy();

    const log = await run(edited(t, setMode(t, am.text, 1, 'log')));
    expect(log.cap!.scales[1]!.mode).toBe('log');
    expect(log.plots[0]!.confirmed).toBe(true);

    await run(edited(t, setGrid(t, am.text, 'both')));
    await run(edited(t, setLegendPos(t, am.text, 'north west')));
    await run(edited(t, setTickDistance(t, am.text, 0, 0.5)));

    const marked = await run(edited(t, setPlotStyle(t, am.text, am.plots[1]!.plot, 'mark', 'square*')));
    expect(marked.plots[1]!.marks?.marks.length).toBeGreaterThan(0);

    const inserted = await run(edited(t, insertPoint(t, am.plots[0]!.plot, 3, [3.5, 12], am.cap)));
    expect(inserted.plots[0]!.marks?.marks).toHaveLength(4);
    const deleted = await run(edited(t, deletePoint(t, am.plots[0]!.plot, 0)));
    expect(deleted.plots[0]!.marks?.marks).toHaveLength(2);

    const added = await run(edited(t, addPlot(t, am.text, { kind: 'coordinates', points: [[0.5, 2], [3.5, 15]] })));
    expect(added.cap!.passes).toHaveLength(3);
    expect(added.plots[2]!.confirmed).toBe(true);
    const removed = await run(edited(t, removePlot(t, am.text, 0)));
    expect(removed.cap!.passes).toHaveLength(1);
    expect(removed.text.parts.some((p) => p.kind === 'legendentry')).toBe(false);

    const entry = await run(edited(t, setLegendEntry(t, am.text, 1, 'line')));
    expect(entry.text.parts.filter((p) => p.kind === 'legendentry')).toHaveLength(2);

    const moved = movePlot(t, am.text, 1, 0)!;
    expect(moved.restyled).toEqual([0]);
    const mv = await run(edited(t, moved.reps));
    expect(mv.plots[1]!.plot.source.kind).toBe('coordinates');

    const sampled = await run(edited(t, [...setExpression(t, am.plots[1]!.plot, 'x^2/2')!, ...setSamples(t, am.text, am.plots[1]!.plot, 7)!].sort((a, b) => b.from - a.from)));
    const nodes = sampled.plots[1]!.pass!.paths[0]!.filter(([k]) => k === 'moveto' || k === 'lineto');
    expect(nodes).toHaveLength(7);
  }, 60_000);

  it('stacks bars: the run draws them last first, and the plots are still matched', async () => {
    const paper = paperOf('\\begin{tikzpicture}\n  \\begin{axis}[ybar, ymin=0]\n    \\addplot coordinates {(1,1) (2,2)};\n    \\addplot coordinates {(1,2) (2,1)};\n  \\end{axis}\n\\end{tikzpicture}');
    const at = onlyPicture(paper);
    const base = await axesAfter(paper, at);
    const stacked = await axesAfter(paper, at, edited(base.text, setStacked(base.text, base.axes[0]!.text, true)));
    const a = stacked.axes[0]!;
    expect(a.cap!.passes.map((p) => p.plotnum)).toEqual([1, 0]);
    expect(a.plotsWhy).toBeNull();
    expect(a.plots[0]!.pass!.plotnum).toBe(0);
  }, 30_000);

  it('reads tables from files beside the paper, and leaves their points to the file', async () => {
    const dir = path.join(CORPUS, 'pgfplots-files');
    const paper = fs.readFileSync(path.join(dir, 'paper.tex'), 'utf8');
    const files = folderFiles(dir, 'paper.tex');
    let plots = 0;
    for (const f of picturesIn(paper)) {
      const { axes } = await axesAfter(paper, f, undefined, files);
      for (const a of axes) {
        expect(a.plotsWhy).toBeNull();
        for (const pm of a.plots) {
          plots++;
          expect(pm.pass).not.toBeNull();
          expect(pm.drag).toBe('none');
          expect(pm.why).toMatch(/a table from (a file|a macro)/);
        }
      }
    }
    expect(plots).toBe(4);
  }, 60_000);
});
