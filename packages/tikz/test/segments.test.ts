// A path's segments (docs/22 §8, "Segments, as built"): read from the parse, and the Inspector's
// edits (Curve, Straighten, Split, Remove Point, Add Segment) made on a made-up picture. Every result
// parses back to itself; with a TeX tree each is typeset again with pdfTeX: TeX accepts it, the
// statement stays editable, and the shapes and nodes are where the edit meant them.
import { describe, expect, it } from 'vitest';
import {
  addSegment, applyReplacements, curveSegment, EDGE_WHY, flatItems, mannerOf, matchPicture, parsePicture, pathSegments, print, readCapture, removePoint, segmentContext, softPath,
  splitCubic, splitSegment, straightenSegment, UNIT,
} from '../src/index.ts';
import type { ItemMatch, Picture, PictureMatch, Pt, SegmentContext, SegmentEdit, Statement } from '../src/index.ts';
import { available, typesetPicture } from './typeset.ts';

const CM = UNIT.cm!;
const PIC = String.raw`\begin{tikzpicture}
  \node[draw] (a) at (0,0) {Alpha};
  \node[draw] (b) at (4,1) {B};
  \draw[->] (a) -- node[auto] {$x$} (b);
  \draw (a) to[bend left] (b);
  \draw (0,-1) -- (2,-1) -- (2,-2) node[pos=.25, below] {p} -- (4,-2);
  \draw (0,-3) .. controls (1,-2) and (3,-4) .. node[near end, above] {c} (4,-3);
  \draw (0,-5) -| (3,-4);
  \draw (a) edge (b);
  \draw (0,-6) -- ++(1,0) -- (3,-6) -- cycle;
  \draw[bend right] (0,-7) to (2,-7);
\end{tikzpicture}`;

const lossless = (t: string): string => {
  expect(print(parsePicture(t))).toBe(t);
  return t;
};
const stOf = (pic: Picture, starts: string): Statement => {
  const it = flatItems(pic.items).find((x) => pic.text.slice(x.item.span.from, x.item.span.to).startsWith(starts))?.item;
  if (!it || it.kind !== 'statement') throw new Error(starts);
  return it;
};
const reps = (e: SegmentEdit): Exclude<SegmentEdit, { why: string }>['reps'] => {
  if ('why' in e) throw new Error(e.why);
  return e.reps;
};
const why = (e: SegmentEdit): string => ('why' in e ? e.why : `edited: ${JSON.stringify(e.reps)}`);
const statementText = (t: string, starts: string): string => {
  const p = parsePicture(t);
  const st = stOf(p, starts);
  return t.slice(st.span.from, st.span.to);
};

describe('segments read from the parse', () => {
  const pic = parsePicture(PIC);
  it('each operation that joins two points, its kind, its ends and the nodes on it', () => {
    const edge = pathSegments(PIC, stOf(pic, '\\draw[->] (a)'));
    expect(edge.map((s) => [s.kind, s.start?.node, s.target?.node])).toEqual([['line', 'a', 'b']]);
    expect(edge[0]!.nodes.map((n) => [n.inside, n.pos, n.key, n.known])).toEqual([[true, 0.5, null, true]]);
    const poly = pathSegments(PIC, stOf(pic, '\\draw (0,-1)'));
    expect(poly.map((s) => s.kind)).toEqual(['line', 'line', 'line']);
    expect(poly[1]!.nodes.map((n) => [n.inside, n.pos, n.key?.key])).toEqual([[false, 0.25, 'pos']]);
    const curve = pathSegments(PIC, stOf(pic, '\\draw (0,-3)'));
    expect(curve.map((s) => s.kind)).toEqual(['curve']);
    expect(curve[0]!.nodes.map((n) => [n.inside, n.pos, n.key?.key])).toEqual([[true, 0.75, 'near end']]);
    expect(pathSegments(PIC, stOf(pic, '\\draw (0,-5)')).map((s) => s.kind)).toEqual(['corner']);
    expect(pathSegments(PIC, stOf(pic, '\\draw (a) edge')).map((s) => s.kind)).toEqual(['edge']);
    const rel = pathSegments(PIC, stOf(pic, '\\draw (0,-6)'));
    expect(rel.map((s) => [s.kind, s.from])).toEqual([['line', 0], ['line', 1], ['cycle', 2]]);
    const bent = pathSegments(PIC, stOf(pic, '\\draw (a) to'))[0]!;
    expect([bent.kind, bent.angles?.mode, bent.angles?.bend]).toEqual(['to', 'bend', 30]);
    // a node statement is no path of segments
    expect(pathSegments(PIC, stOf(pic, '\\node[draw] (a)'))).toEqual([]);
  });
  it('a pos written as an expression, or set by the path, is not known', () => {
    const t = String.raw`\begin{tikzpicture}\draw (0,0) -- node[pos=\p] {x} (1,0) -- node {y} (2,0);\draw[pos=.2] (0,1) -- node {z} (1,1);\end{tikzpicture}`;
    const p = parsePicture(t);
    const a = pathSegments(t, stOf(p, '\\draw (0,0)'));
    expect(a.map((s) => s.nodes.map((n) => n.known))).toEqual([[false], [true]]);
    expect(pathSegments(t, stOf(p, '\\draw[pos')).map((s) => s.nodes.map((n) => n.known))).toEqual([[false]]);
  });
});

describe('edits that need no run', () => {
  const pic = parsePicture(PIC);
  const ctx = (starts: string): SegmentContext => segmentContext(PIC, stOf(pic, starts), null, { unit: '', grid: 0.25 });
  const edited = (e: SegmentEdit): string => lossless(applyReplacements(PIC, reps(e)));
  it('Straighten: a curve, a bent to-path and a corner become --, their nodes and targets kept', () => {
    expect(statementText(edited(straightenSegment(ctx('\\draw (0,-3)'), 0)), '\\draw (0,-3)')).toBe('\\draw (0,-3) -- node[near end, above] {c} (4,-3);');
    expect(statementText(edited(straightenSegment(ctx('\\draw (a) to'), 0)), '\\draw (a) --')).toBe('\\draw (a) -- (b);');
    expect(statementText(edited(straightenSegment(ctx('\\draw (0,-5)'), 0)), '\\draw (0,-5)')).toBe('\\draw (0,-5) -- (3,-4);');
    // the statement's own bend goes with its only to-path
    expect(statementText(edited(straightenSegment(ctx('\\draw[bend right]'), 0)), '\\draw (0,-7)')).toBe('\\draw (0,-7) -- (2,-7);');
    expect(why(straightenSegment(ctx('\\draw[->] (a)'), 0))).toBe('Already straight');
  });
  it('what cannot apply says why', () => {
    for (const f of [curveSegment, straightenSegment, splitSegment]) expect(why(f(ctx('\\draw (a) edge'), 0))).toBe(EDGE_WHY);
    expect(why(addSegment(ctx('\\draw (a) edge')))).toBe(EDGE_WHY);
    expect(why(curveSegment(ctx('\\draw (0,-3)'), 0))).toBe('Already a curve: drag its control points');
    expect(why(splitSegment(ctx('\\draw (0,-6)'), 0))).toBe('Its end is relative (++(1,0)): it would count from the new point');
    expect(why(removePoint(ctx('\\draw (0,-6)'), 0))).toBe('A relative point: the points after it count from it');
    expect(why(addSegment(ctx('\\draw (0,-6)')))).toBe('The path is closed (cycle)');
    expect(why(addSegment(ctx('\\draw[->] (a)')))).toBe('It ends at the node b: draw on from it with the Edge tool');
    expect(why(curveSegment(ctx('\\draw (0,-6)'), 2))).toMatch(/^It closes the path/);
    // without a run there is no shape to work from
    expect(why(splitSegment(ctx('\\draw (0,-3)'), 0))).toMatch(/^Not typeset as this text yet/);
    const t = String.raw`\begin{tikzpicture}\draw (0,0) to[red, bend left] (1,0) -- (2,0);\draw (0,1) -- node[pos=\p] {x} (1,1);\draw (0,2) -- (1,2) -- ++(1,0);\end{tikzpicture}`;
    const p = parsePicture(t);
    expect(why(removePoint(segmentContext(t, stOf(p, '\\draw (0,2)'), null, { unit: '', grid: 0 }), 0))).toBe('The next point counts from it (++(1,0))');
    expect(why(straightenSegment(segmentContext(t, stOf(p, '\\draw (0,0)'), null, { unit: '', grid: 0 }), 0))).toBe('The to-path has options of its own (red): change it in the source pane');
    expect(why(removePoint(segmentContext(t, stOf(p, '\\draw (0,0)'), null, { unit: '', grid: 0 }), 0))).toBe('Next to a to-path or a corner: Straighten or Curve that first');
    expect(why(splitSegment(segmentContext(t, stOf(p, '\\draw (0,1)'), null, { unit: '', grid: 0 }), 0))).toBe('A node on it is placed at pos=\\p, which TeX computes: change it in the source pane');
  });
  it('de Casteljau: two halves that meet at the middle and keep the curve', () => {
    const c: [Pt, Pt, Pt, Pt] = [[0, 0], [1, 2], [3, -2], [4, 0]];
    const [l, r] = splitCubic(c, 0.5);
    expect(l[3]).toEqual(r[0]);
    expect(l[3]).toEqual([2, 0]);
    expect(l[1]).toEqual([0.5, 1]);
    expect(r[2]).toEqual([3.5, -1]);
  });
});

// ---------------------------------------------------------------- typeset

const paperOf = (pic: string): string => `\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\nA paper.\n\n${pic}\n\nThe end.\n\\end{document}\n`;

interface Run {
  text: string;
  pic: Picture;
  match: PictureMatch;
}

async function typeset(text: string): Promise<Run> {
  lossless(text);
  const paper = paperOf(text);
  const from = paper.indexOf('\\begin{tikzpicture}');
  const run = await typesetPicture(paper, { from, to: from + text.length });
  if (run.errors.length) throw new Error(`${run.errors.join('\n')}\n${text}`);
  return { text, pic: run.pic, match: matchPicture(run.pic, run.marked, readCapture(run.capture)) };
}
const matchOf = (r: Run, starts: string): ItemMatch => {
  const m = r.match.items.find((x) => r.text.slice(x.item.span.from, x.item.span.to).startsWith(starts));
  if (!m) throw new Error(`no item starting ${starts}`);
  expect(m.status, `${starts}: ${m.why?.text}`).toBe('editable');
  return m;
};
const ctxOf = (r: Run, starts: string, grid = 0.25): SegmentContext => segmentContext(r.text, matchOf(r, starts).item as Statement, matchOf(r, starts), { unit: mannerOf(r.pic).unit, grid });
/** The edit made and typeset: TeX takes it, and the statement (found by its start) is editable. */
async function step(r: Run, e: SegmentEdit, starts: string): Promise<Run> {
  const next = await typeset(applyReplacements(r.text, reps(e)));
  matchOf(next, starts);
  return next;
}
const soft = (m: ItemMatch): Array<[string, number, number]> => softPath(m.statements[0]!.path ?? '');
const pts = (m: ItemMatch, kinds: string[]): Pt[] => soft(m).filter((e) => kinds.includes(e[0])).map((e) => [e[1], e[2]]);
const close = (a: Pt, b: Pt, eps = 0.5): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) < eps;
const labelAt = (m: ItemMatch, i = 0): Pt => m.nodeMatches[i]!.cap.anchors.center!;
const bez = ([p0, p1, p2, p3]: readonly Pt[], t: number): Pt => {
  const u = 1 - t;
  return [0, 1].map((k) => u * u * u * p0![k]! + 3 * u * u * t * p1![k]! + 3 * u * t * t * p2![k]! + t * t * t * p3![k]!) as Pt;
};

describe.runIf(available())('typeset: what the edits write, TeX takes, where they meant', () => {
  it('an edge between two nodes: Curve, a control dragged, Split, Remove Point, Straighten', async () => {
    const r0 = await typeset(PIC);
    const before = matchOf(r0, '\\draw[->] (a)');
    const label0 = labelAt(before);
    // Curve: controls left of the way from a to b, on the grid; the label at the curve's middle
    const r1 = await step(r0, curveSegment(ctxOf(r0, '\\draw[->] (a)'), 0), '\\draw[->] (a)');
    const st1 = statementText(r1.text, '\\draw[->] (a)');
    expect(st1).toMatch(/^\\draw\[->\] \(a\) \.\. controls \(-?[\d.]+,-?[\d.]+\) and \(-?[\d.]+,-?[\d.]+\) \.\. node\[auto\] \{\$x\$\} \(b\);$/);
    const m1 = matchOf(r1, '\\draw[->] (a)');
    const controls = m1.vertices.filter((v) => v.role === 'control');
    expect(controls.map((v) => v.draggable)).toEqual([true, true]);
    const [a, b] = [r0.match.items[0]!.nodeMatches[0]!.cap.anchors.center!, r0.match.items[1]!.nodeMatches[0]!.cap.anchors.center!];
    const left = (p: Pt): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    for (const c of controls) expect(left(c.canvas)).toBeGreaterThan(0);
    const label1 = labelAt(m1);
    expect(left(label1)).toBeGreaterThan(left(label0));
    // Split: the shape kept (the first half's supports are de Casteljau's), the label at the new point
    const curve1 = pts(m1, ['moveto', 'curvetosupporta', 'curvetosupportb', 'curveto']);
    const r2 = await step(r1, splitSegment(ctxOf(r1, '\\draw[->] (a)'), 0), '\\draw[->] (a)');
    expect(statementText(r2.text, '\\draw[->] (a)')).toMatch(/node\[auto, pos=1\] \{\$x\$\} \(-?[\d.]+,-?[\d.]+\) \.\. controls/);
    const m2 = matchOf(r2, '\\draw[->] (a)');
    const [l, rr] = splitCubic(curve1 as [Pt, Pt, Pt, Pt], 0.5);
    const got = pts(m2, ['curvetosupporta', 'curvetosupportb', 'curveto']);
    [l[1], l[2], l[3], rr[1], rr[2], rr[3]].forEach((p, i) => expect(close(got[i]!, p), `point ${i}: ${got[i]} for ${p}`).toBe(true));
    expect(close(labelAt(m2), label1)).toBe(true);
    // Remove Point: the curve it came from, the label back at its middle
    const r3 = await step(r2, removePoint(ctxOf(r2, '\\draw[->] (a)'), 0), '\\draw[->] (a)');
    expect(statementText(r3.text, '\\draw[->] (a)')).toMatch(/^\\draw\[->\] \(a\) \.\. controls \([^)]*\) and \([^)]*\) \.\. node\[auto\] \{\$x\$\} \(b\);$/);
    const m3 = matchOf(r3, '\\draw[->] (a)');
    const got3 = pts(m3, ['curvetosupporta', 'curvetosupportb', 'curveto']);
    curve1.slice(1).forEach((p, i) => expect(close(got3[i]!, p, 1), `point ${i}: ${got3[i]} for ${p}`).toBe(true));
    expect(close(labelAt(m3), label1, 1)).toBe(true);
    // Straighten: back to --, the label at the line's middle
    const r4 = await step(r3, straightenSegment(ctxOf(r3, '\\draw[->] (a)'), 0), '\\draw[->] (a)');
    expect(statementText(r4.text, '\\draw[->] (a)')).toBe('\\draw[->] (a) -- node[auto] {$x$} (b);');
    expect(close(labelAt(matchOf(r4, '\\draw[->] (a)')), label0)).toBe(true);
  });

  it('a straight edge split: two lines through the middle, the label kept', async () => {
    const r0 = await typeset(PIC);
    const m0 = matchOf(r0, '\\draw[->] (a)');
    const r1 = await step(r0, splitSegment(ctxOf(r0, '\\draw[->] (a)'), 0), '\\draw[->] (a)');
    const m1 = matchOf(r1, '\\draw[->] (a)');
    expect(close(labelAt(m1), labelAt(m0))).toBe(true);
    const ends0 = pts(m0, ['moveto', 'lineto']);
    const ends1 = pts(m1, ['lineto']);
    expect(close(ends1[ends1.length - 1]!, ends0[1]!)).toBe(true);
    expect(close(ends1[0]!, [(ends0[0]![0] + ends0[1]![0]) / 2, (ends0[0]![1] + ends0[1]![1]) / 2])).toBe(true);
  });

  it('a bent to-path made a curve keeps its shape; Straighten takes its bend away', async () => {
    const r0 = await typeset(PIC);
    const m0 = matchOf(r0, '\\draw (a) to');
    const r1 = await step(r0, curveSegment(ctxOf(r0, '\\draw (a) to'), 0), '\\draw (a) ..');
    expect(statementText(r1.text, '\\draw (a) ..')).toMatch(/^\\draw \(a\) \.\. controls \([^)]*\) and \([^)]*\) \.\. \(b\);$/);
    const before = pts(m0, ['moveto', 'curvetosupporta', 'curvetosupportb', 'curveto']);
    const after = pts(matchOf(r1, '\\draw (a) ..'), ['moveto', 'curvetosupporta', 'curvetosupportb', 'curveto']);
    before.forEach((p, i) => expect(close(after[i]!, p, 1), `point ${i}: ${after[i]} for ${p}`).toBe(true));
    // split exactly in the same step as a curve
    const r2 = await step(r0, splitSegment(ctxOf(r0, '\\draw (a) to'), 0), '\\draw (a) ..');
    expect((statementText(r2.text, '\\draw (a) ..').match(/controls/g) ?? []).length).toBe(2);
  });

  it('a polyline: a node after a point moved into the half that holds it; a point removed; a segment added', async () => {
    const r0 = await typeset(PIC);
    const m0 = matchOf(r0, '\\draw (0,-1)');
    const r1 = await step(r0, splitSegment(ctxOf(r0, '\\draw (0,-1)'), 1), '\\draw (0,-1)');
    expect(statementText(r1.text, '\\draw (0,-1)')).toBe('\\draw (0,-1) -- (2,-1) -- node[below] {p} (2,-1.5) -- (2,-2) -- (4,-2);');
    expect(close(labelAt(matchOf(r1, '\\draw (0,-1)')), labelAt(m0))).toBe(true);
    const r2 = await step(r1, removePoint(ctxOf(r1, '\\draw (0,-1)'), 0), '\\draw (0,-1)');
    // the point was 0.8 of the way along (2 of 2.5): the node at the second half's middle goes to 0.9
    expect(statementText(r2.text, '\\draw (0,-1)')).toBe('\\draw (0,-1) -- node[below, pos=0.9] {p} (2,-1.5) -- (2,-2) -- (4,-2);');
    const r3 = await step(r2, addSegment(ctxOf(r2, '\\draw (0,-1)')), '\\draw (0,-1)');
    expect(statementText(r3.text, '\\draw (0,-1)')).toBe(statementText(r2.text, '\\draw (0,-1)').replace(/;$/, ' -- (6,-2);'));
    // a point the path closes on, removed: the closing segment goes on from the point before
    const r4 = await step(r0, removePoint(ctxOf(r0, '\\draw (0,-6)'), 1), '\\draw (0,-6)');
    expect(statementText(r4.text, '\\draw (0,-6)')).toBe('\\draw (0,-6) -- ++(1,0) -- cycle;');
  });

  it('a curve: split exactly, the node near its end on the second half; joined back to the curve it was', async () => {
    const r0 = await typeset(PIC);
    const m0 = matchOf(r0, '\\draw (0,-3)');
    const r1 = await step(r0, splitSegment(ctxOf(r0, '\\draw (0,-3)'), 0), '\\draw (0,-3)');
    expect(statementText(r1.text, '\\draw (0,-3)')).toBe('\\draw (0,-3) .. controls (0.5,-2.5) and (1.25,-2.75) .. (2,-3) .. controls (2.75,-3.25) and (3.5,-3.5) .. node[midway, above] {c} (4,-3);');
    expect(close(labelAt(matchOf(r1, '\\draw (0,-3)')), labelAt(m0))).toBe(true);
    const r2 = await step(r1, removePoint(ctxOf(r1, '\\draw (0,-3)'), 0), '\\draw (0,-3)');
    expect(statementText(r2.text, '\\draw (0,-3)')).toBe('\\draw (0,-3) .. controls (1,-2) and (3,-4) .. node[near end, above] {c} (4,-3);');
    // the curve's shape, at a few times, against the original
    const orig: Pt[] = [[0, -3 * CM], [CM, -2 * CM], [3 * CM, -4 * CM], [4 * CM, -3 * CM]];
    const halves = pts(matchOf(r1, '\\draw (0,-3)'), ['curvetosupporta', 'curvetosupportb', 'curveto']);
    const first = [orig[0]!, halves[0]!, halves[1]!, halves[2]!];
    for (const t of [0.2, 0.5, 0.8]) expect(close(bez(first, t), bez(orig, t / 2))).toBe(true);
    const r3 = await step(r0, straightenSegment(ctxOf(r0, '\\draw (0,-3)'), 0), '\\draw (0,-3)');
    expect(statementText(r3.text, '\\draw (0,-3)')).toBe('\\draw (0,-3) -- node[near end, above] {c} (4,-3);');
  });

  it('a curve with short controls between nodes, split and joined: the same curve, its label as it was', async () => {
    for (const controls of ['(1.72,1.29) and (2.23,1.29)', '(1.79,1.28) and (2.52,1.24)']) {
      const pic = String.raw`\begin{tikzpicture}
  \node[draw] (a) at (0,0) {Start};
  \node[draw] (b) at (4,1) {End};
  \draw[->] (a) .. controls ${controls} .. node[auto] {$f$} (b);
\end{tikzpicture}`;
      const r0 = await typeset(pic);
      const r1 = await step(r0, splitSegment(ctxOf(r0, '\\draw[->]'), 0), '\\draw[->]');
      expect(statementText(r1.text, '\\draw[->]')).toMatch(/node\[auto, pos=1\] \{\$f\$\} \([\d.]+,[\d.]+\) \.\. controls/);
      const r2 = await step(r1, removePoint(ctxOf(r1, '\\draw[->]'), 0), '\\draw[->]');
      const joined = statementText(r2.text, '\\draw[->]');
      expect(joined).toMatch(/^\\draw\[->\] \(a\) \.\. controls \([\d.]+,[\d.]+\) and \([\d.]+,[\d.]+\) \.\. node\[auto\] \{\$f\$\} \(b\);$/);
      const nums = (t: string): number[] => [...t.matchAll(/\d+(?:\.\d+)?/g)].map((x) => Number(x[0]));
      nums(joined).forEach((n, i) => expect(Math.abs(n - nums(controls)[i]!), `${joined} for ${controls}`).toBeLessThanOrEqual(0.03));
      expect(close(labelAt(matchOf(r2, '\\draw[->]')), labelAt(matchOf(r0, '\\draw[->]')), 1)).toBe(true);
    }
  });

  it('Curve on a segment whose end is relative: the end stays where it was, and so do the points after it', async () => {
    const pic = String.raw`\begin{tikzpicture}
  \draw (0,0) -- ++(2,0) -- ++(0,1);
\end{tikzpicture}`;
    const r0 = await typeset(pic);
    const ends = (r: Run): Pt[] => pts(matchOf(r, '\\draw'), ['lineto', 'curveto']);
    const r1 = await step(r0, curveSegment(ctxOf(r0, '\\draw'), 0), '\\draw');
    expect(statementText(r1.text, '\\draw')).toBe('\\draw (0,0) .. controls (0.75,0.5) and (1.25,0.5) .. ++(2,0) -- ++(0,1);');
    const [a, b] = [ends(r0), ends(r1)];
    expect(b.length).toBe(2);
    b.forEach((p, i) => expect(close(p, a[i]!), `${p} for ${a[i]}`).toBe(true));
  });

  it('a corner: curved round its turn, split at its turn', async () => {
    const r0 = await typeset(PIC);
    const r1 = await step(r0, curveSegment(ctxOf(r0, '\\draw (0,-5)'), 0), '\\draw (0,-5)');
    expect(statementText(r1.text, '\\draw (0,-5)')).toBe('\\draw (0,-5) .. controls (2,-5) and (3,-4.67) .. (3,-4);');
    const r2 = await step(r0, splitSegment(ctxOf(r0, '\\draw (0,-5)'), 0), '\\draw (0,-5)');
    expect(statementText(r2.text, '\\draw (0,-5)')).toBe('\\draw (0,-5) -- (3,-5) -- (3,-4);');
  });

  it('Curve on a plain line: on the grid, to the left; in millimetres when the line is', async () => {
    const t = String.raw`\begin{tikzpicture}
  \draw (0,0) -- (4,0);
  \draw (0mm,10mm) -- (40mm,10mm);
\end{tikzpicture}`;
    const r0 = await typeset(t);
    const r1 = await step(r0, curveSegment(ctxOf(r0, '\\draw (0,0)'), 0), '\\draw (0,0)');
    expect(statementText(r1.text, '\\draw (0,0)')).toBe('\\draw (0,0) .. controls (1.25,0.75) and (2.75,0.75) .. (4,0);');
    const r2 = await step(r0, curveSegment(ctxOf(r0, '\\draw (0mm'), 0), '\\draw (0mm');
    expect(statementText(r2.text, '\\draw (0mm')).toBe('\\draw (0mm,10mm) .. controls (12.5mm,17.5mm) and (27.5mm,17.5mm) .. (40mm,10mm);');
    // without snapping, where bend left puts them
    const r3 = await step(r0, curveSegment(ctxOf(r0, '\\draw (0,0)', 0), 0), '\\draw (0,0)');
    expect(statementText(r3.text, '\\draw (0,0)')).toBe('\\draw (0,0) .. controls (1.36,0.78) and (2.64,0.78) .. (4,0);');
  });
});
