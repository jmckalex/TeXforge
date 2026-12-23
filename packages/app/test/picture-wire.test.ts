/**
 * The picture window's stage 6 and 8a logic (src/picture/transform-hands.ts and the modules beside
 * it) on pictures typeset by TeXforge's own pdfTeX (packages/tikz/test/typeset.ts; needs
 * MPTIKZ_DIR, else skipped): what a handle's drag writes, and that TeX then puts the item where
 * the window drew it while dragging.
 */

import { describe, expect, it } from 'vitest';
import { applyAffine, applyReplacements, parsePicture, type Picture } from '@texforge/tikz';
import type { Item, ItemMatch, Pt } from '@texforge/tikz';
import { available, typesetPicture } from '../../tikz/test/typeset.ts';
import { matchesFor, outlineOf, typesetOf, type Typeset } from '../src/picture/model.ts';
import { guideItemsOf } from '../src/picture/smart.ts';
import { curveFields, curveHandles, dragCurve, setCurveAngle, setCurveBend, setCurveLooseness } from '../src/picture/curve-hands.ts';
import { cellAtPoint, matrixView, repeatView } from '../src/picture/structure-hands.ts';
import { layersUsed, preambleLinesFor } from '../src/picture/layer-lines.ts';
import { bringToFront, layersOf, sendToBack } from '@texforge/tikz';
import { clipHandles, clipSelection, clipTarget, clipToRemove, dragClip, removeClip } from '../src/picture/clip-hands.ts';
import { dragVertex } from '../src/picture/hands.ts';
import { insertRow, setCellText } from '@texforge/tikz';
import { dragAngle, dragScale, outlineBox, ownTransform, previewOf, rotateTarget, scaleTarget, setOwnRotation, setOwnScale, transformHandles, transformTarget, type TransformTarget } from '../src/picture/transform-hands.ts';

const engine = available();
const paperOf = (pic: string): string => `\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{matrix,decorations.pathmorphing,decorations.pathreplacing}\n\\begin{document}\n${pic}\n\\end{document}\n`;

async function typeset(pic: string): Promise<Typeset> {
  const paper = paperOf(pic);
  const from = paper.indexOf(pic);
  const r = await typesetPicture(paper, { from, to: from + pic.length });
  expect(r.errors).toEqual([]);
  return typesetOf(pic, new TextEncoder().encode(r.capture), [0, 0, 200, 200]);
}

/** The window's own parse of the text (its items are not the typeset's: they are matched by order, as in the window). */
const parsedOf = new WeakMap<Typeset, Picture>();
const own = (t: Typeset): Picture => {
  let p = parsedOf.get(t);
  if (!p) parsedOf.set(t, (p = parsePicture(t.text)));
  return p;
};

/** The typeset item whose text starts so, with its match. */
function itemOf(t: Typeset, starts: string): { item: Item; m: ItemMatch } {
  const matches = matchesFor(own(t), t);
  for (const [item, m] of matches) if (t.text.slice(item.span.from, item.span.to).startsWith(starts)) return { item, m };
  throw new Error(starts);
}

const near = (a: Pt, b: Pt, tol = 0.6): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) < tol;
const targetOf = (t: Typeset, starts: string): TransformTarget => {
  const { item, m } = itemOf(t, starts);
  const x = transformTarget(own(t), t.match, item, m);
  if ('why' in x) throw new Error(x.why);
  return x;
};
const points = (m: ItemMatch): Pt[] => m.vertices.filter((v) => v.role !== 'control').map((v) => v.canvas);

describe.skipIf(!engine)('transform handles', () => {
  const PIC = '\\begin{tikzpicture}\n  \\draw (0,0) rectangle (2,1);\n  \\node[draw] (a) at (3,1) {A};\n  \\begin{scope}\n    \\draw (0,2) -- (1,3);\n  \\end{scope}\n\\end{tikzpicture}';

  it('a path turns about its outline’s centre: the text, and TeX puts it where the window drew it', async () => {
    const t = await typeset(PIC);
    const x = targetOf(t, '\\draw (0,0) rectangle');
    expect(x.kind).toBe('path');
    const CM = 72.27 / 2.54;
    expect(near(x.centre, [CM, CM / 2], 0.5)).toBe(true);
    // the handles: the knob above the top, the corners outside the box
    const hs = transformHandles(x, 5, 10);
    expect(hs.map((h) => h.role)).toEqual(['rotate', 'nw', 'ne', 'se', 'sw']);
    expect(hs[0]!.canvas[1]).toBeGreaterThan(x.box[3] + 14);
    // a drag a quarter turn round the centre (⇧: a multiple of 15°)
    const angle = dragAngle(x, [x.centre[0], x.centre[1] + 40], [x.centre[0] - 40, x.centre[1] + 2], true);
    expect(angle).toBe(90);
    const reps = rotateTarget(t.text, x, angle)!;
    const out = applyReplacements(t.text, reps);
    expect(out).toContain('\\draw[rotate around={90:(1,0.5)}] (0,0) rectangle (2,1);');
    const a = previewOf(x, { rotate: angle });
    const before = points(itemOf(t, '\\draw (0,0) rectangle').m).map((p) => applyAffine(a, p));
    const t2 = await typeset(out);
    const after = points(itemOf(t2, '\\draw[rotate').m);
    for (const p of before) expect(after.some((q) => near(p, q))).toBe(true);
    // the Inspector reads it, and sets it again about the same centre
    const x2 = targetOf(t2, '\\draw[rotate');
    expect(ownTransform(t2.text, x2).rotate).toBe(90);
    expect(applyReplacements(t2.text, setOwnRotation(t2.text, x2, 45)!)).toContain('\\draw[rotate around={45:(1,0.5)}] (0,0) rectangle (2,1);');
  });

  it('a path scales about its centre, across and down apart or (⇧) the same', async () => {
    const t = await typeset(PIC);
    const x = targetOf(t, '\\draw (0,0) rectangle');
    const ne = transformHandles(x, 5, 10)[2]!.canvas;
    const [sx, sy] = dragScale(x, ne, [x.centre[0] + 2 * (ne[0] - x.centre[0]), ne[1]], false);
    expect([sx, sy]).toEqual([2, 1]);
    expect(dragScale(x, ne, [x.centre[0] + 2 * (ne[0] - x.centre[0]), ne[1]], true)[0]).toBe(dragScale(x, ne, [x.centre[0] + 2 * (ne[0] - x.centre[0]), ne[1]], true)[1]);
    const out = applyReplacements(t.text, scaleTarget(t.text, x, 2, 1)!);
    expect(out).toContain('\\draw[shift={(-1,0)}, xscale=2] (0,0) rectangle (2,1);');
    const a = previewOf(x, { scale: [2, 1] });
    const before = points(itemOf(t, '\\draw (0,0) rectangle').m).map((p) => applyAffine(a, p));
    const t2 = await typeset(out);
    const after = points(itemOf(t2, '\\draw[shift').m);
    for (const p of before) expect(after.some((q) => near(p, q))).toBe(true);
    const u = applyReplacements(t.text, scaleTarget(t.text, x, 1.5, 1.5)!);
    expect(u).toContain('\\draw[scale around={1.5:(1,0.5)}] (0,0) rectangle (2,1);');
    expect(ownTransform(u, targetOf(await typeset(u), '\\draw[scale')).scale).toBe(1.5);
  });

  it('a node turns and scales in its own options, about where it is placed; one factor', async () => {
    const t = await typeset(PIC);
    const x = targetOf(t, '\\node');
    expect(x.kind).toBe('node');
    const { m } = itemOf(t, '\\node');
    expect(near(x.centre, m.nodeMatches[0]!.cap.anchors['center']!, 0.1)).toBe(true);
    const out = applyReplacements(t.text, rotateTarget(t.text, x, 30)!);
    expect(out).toContain('\\node[draw, rotate=30] (a) at (3,1) {A};');
    const t2 = await typeset(out);
    expect(near(itemOf(t2, '\\node').m.nodeMatches[0]!.cap.anchors['center']!, x.centre, 0.1)).toBe(true);
    // a corner dragged: one factor, by the distance from the centre
    const [s1, s2] = dragScale(x, [x.centre[0] + 10, x.centre[1] + 10], [x.centre[0] + 20, x.centre[1] + 20], false);
    expect([s1, s2]).toEqual([2, 2]);
    expect(applyReplacements(t.text, scaleTarget(t.text, x, 2, 2)!)).toContain('\\node[draw, scale=2] (a) at (3,1) {A};');
    const x2 = targetOf(t2, '\\node');
    expect(ownTransform(t2.text, x2)).toMatchObject({ rotate: 30, scale: 1 });
    expect(applyReplacements(t2.text, setOwnRotation(t2.text, x2, 0)!)).toContain('\\node[draw] (a) at (3,1) {A};');
    expect(applyReplacements(t2.text, setOwnScale(t2.text, x2, 0.5)!)).toContain('\\node[draw, scale=0.5, rotate=30] (a)');
  });

  it('a scope turns about the centre of what it holds; a coordinate and a shown item do not turn', async () => {
    const t = await typeset(PIC + '');
    const sc = own(t).items.find((it) => it.kind === 'scope')!;
    const inner = itemOf(t, '\\draw (0,2)');
    const x = transformTarget(own(t), t.match, sc, null, [inner.m]);
    if ('why' in x) throw new Error(x.why);
    expect(x.kind).toBe('scope');
    const box = outlineBox(inner.m)!;
    expect(near(x.centre, [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], 0.01)).toBe(true);
    expect(applyReplacements(t.text, rotateTarget(t.text, x, 15)!)).toContain('\\begin{scope}[rotate around={15:(0.5,2.5)}]');
    const c = await typeset('\\begin{tikzpicture}\n  \\coordinate (c) at (1,1);\n  \\foreach \\i in {1,2} \\fill (\\i,0) circle (1pt);\n\\end{tikzpicture}');
    const co = itemOf(c, '\\coordinate');
    expect(transformTarget(c.pic, c.match, co.item, co.m)).toEqual({ why: expect.stringMatching(/coordinate/) });
    const fe = c.pic.items[1]!;
    expect(transformTarget(c.pic, c.match, fe, matchesFor(c.pic, c).get(fe) ?? null)).toEqual({ why: expect.stringMatching(/editable/) });
  });

  it('a matrix turns as a node', async () => {
    const t = await typeset('\\begin{tikzpicture}\n  \\matrix (m) [matrix of nodes] at (2,0) {a & b \\\\ c & d \\\\};\n\\end{tikzpicture}');
    const x = targetOf(t, '\\matrix');
    expect(x.kind).toBe('node');
    expect(applyReplacements(t.text, rotateTarget(t.text, x, 90)!)).toContain('\\matrix (m) [matrix of nodes, rotate=90] at (2,0)');
  });
});

describe.skipIf(!engine)('curve handles', () => {
  const PIC = '\\begin{tikzpicture}\n  \\node[draw] (a) at (0,0) {A};\n  \\node[draw] (b) at (3,0) {B};\n  \\draw (a) to[bend left] (b);\n  \\draw (0,-2) to[out=90, in=180] (3,-1);\n\\end{tikzpicture}';
  const stOf = (t: Typeset, starts: string) => {
    const { item, m } = itemOf(t, starts);
    if (item.kind !== 'statement') throw new Error(starts);
    return { st: item, m };
  };

  it('a bent to-path: out, in and bend handles; the bend dragged straight and further; TeX draws the curve the window drew', async () => {
    const t = await typeset(PIC);
    const { st, m } = stOf(t, '\\draw (a) to');
    const hs = curveHandles(t.text, st, m, t.match);
    expect(hs.map((h) => h.role)).toEqual(['out', 'in', 'bend']);
    const [out, inn, bend] = hs as [(typeof hs)[0], (typeof hs)[0], (typeof hs)[0]];
    // the out handle leaves the centre of A at 30° above the line
    const a = t.match.items.flatMap((x) => x.nodeMatches).find((n) => n.spec.name?.text === 'a')!.cap.anchors['center']!;
    expect(near(out.anchor, a, 0.01)).toBe(true);
    expect((Math.atan2(out.canvas[1] - a[1], out.canvas[0] - a[0]) * 180) / Math.PI).toBeCloseTo(30, 1);
    expect(inn.canvas[1]).toBeGreaterThan(inn.anchor[1]);
    // the bend dragged onto the line: straight; above it, further
    expect(applyReplacements(t.text, dragCurve(t.text, st, bend, bend.anchor).reps!)).toContain('\\draw (a) to (b);');
    const mid = bend.anchor;
    const far = dragCurve(t.text, st, bend, [mid[0], mid[1] + 30]);
    const bent = applyReplacements(t.text, far.reps!);
    expect(bent).toMatch(/\\draw \(a\) to\[bend left=\d+\] \(b\);/);
    // the out handle dragged straight up from A: absolute out and in
    const up = dragCurve(t.text, st, out, [a[0] + 1, a[1] + 40]);
    expect(up.words).toBe('Out 90°');
    const o = applyReplacements(t.text, up.reps!);
    expect(o).toContain('\\draw (a) to[out=90, in=150] (b);');
    // TeX's curve goes through the middle the window drew (TikZ starts at the nodes' borders, so the middle only)
    const t2 = await typeset(bent);
    const curve = far.curve!;
    const midDrawn: Pt = [0.125 * curve[0][0] + 0.375 * curve[1][0] + 0.375 * curve[2][0] + 0.125 * curve[3][0], 0.125 * curve[0][1] + 0.375 * curve[1][1] + 0.375 * curve[2][1] + 0.125 * curve[3][1]];
    const { m: m2 } = stOf(t2, '\\draw (a) to');
    const hs2 = curveHandles(t2.text, stOf(t2, '\\draw (a) to').st, m2, t2.match);
    expect(near(hs2.find((h) => h.role === 'bend')!.canvas, midDrawn, 1)).toBe(true);
  });

  it('out and in on absolute angles: the in handle measured from the target; the Inspector’s fields', async () => {
    const t = await typeset(PIC);
    const { st, m } = stOf(t, '\\draw (0,-2)');
    const hs = curveHandles(t.text, st, m, t.match);
    expect(hs.map((h) => h.role)).toEqual(['out', 'in']);
    const inn = hs[1]!;
    // dragged to below the target: in=-90 (5° steps)
    const r = dragCurve(t.text, st, inn, [inn.anchor[0] + 2, inn.anchor[1] - 50]);
    expect(applyReplacements(t.text, r.reps!)).toContain('to[out=90, in=-90] (3,-1)');
    const f = curveFields(t.text, st, m, t.match)!;
    expect([f.out, f.in, f.bend, f.looseness]).toEqual([90, 180, null, 1]);
    expect(applyReplacements(t.text, setCurveAngle(t.text, st, f, 'out', 47)!)).toContain('to[out=47, in=180]');
    expect(applyReplacements(t.text, setCurveLooseness(t.text, st, f, 1.5)!)).toContain('to[out=90, in=180, looseness=1.5]');
    expect(applyReplacements(t.text, setCurveBend(t.text, st, f, -20)!)).toContain('to[bend right=20] (3,-1)');
  });
});

describe.skipIf(!engine)('matrices, repeats and plots on the canvas', () => {
  const PIC = '\\begin{tikzpicture}\n  \\matrix (m) [matrix of nodes, column sep=4mm] {\n    a & b \\\\\n    c &   \\\\\n  };\n  \\draw (m-2-1) -- (m-1-2);\n  \\foreach \\i in {1,2,3} \\fill (\\i,-2) circle (2pt);\n  \\draw plot coordinates {(0,-3) (1,-2.5) (2,-3)};\n\\end{tikzpicture}';

  it('a matrix away from the origin: its outline, box and guides are its own node’s, not its cells’ records (in their own coordinates)', async () => {
    const t = await typeset('\\begin{tikzpicture}\n  \\matrix (m) at (5,-2) [matrix of nodes] {a & b \\\\ c & d \\\\};\n  \\fill (0,0) circle (2pt);\n\\end{tikzpicture}');
    const { m } = itemOf(t, '\\matrix');
    const box = outlineBox(m)!;
    const CM = 72.27 / 2.54;
    // the matrix is about (5,-2): nothing of its box near the origin
    expect(box[0]).toBeGreaterThan(4 * CM);
    expect(box[3]).toBeLessThan(-1 * CM);
    const o = outlineOf(m);
    expect(o.paths).toEqual([]);
    expect(o.boxes).toEqual([box]);
    const g = guideItemsOf([[0, m]]);
    expect(g[0]!.box).toEqual(box);
    for (const q of g[0]!.points!) expect(q[0]).toBeGreaterThan(4 * CM);
    // its turn and scale handles are round that box
    const target = transformTarget(own(t), t.match, itemOf(t, '\\matrix').item, m);
    if ('why' in target) throw new Error(target.why);
    expect(target.box).toEqual(box);
  });

  it('a matrix’s cells outlined where TeX put them, an empty one from its row and column; a cell’s text; a row inserted renumbers the references', async () => {
    const t = await typeset(PIC);
    const { item, m } = itemOf(t, '\\matrix');
    const v = matrixView(t.text, item, m)!;
    expect(v.why).toBeNull();
    expect(v.cells.map((c) => [c.row, c.column, c.text, c.empty])).toEqual([[1, 1, 'a', false], [1, 2, 'b', false], [2, 1, 'c', false], [2, 2, '', true]]);
    const [ca, b, c, e] = [v.cells[0]!, v.cells[1]!, v.cells[2]!, v.cells[3]!];
    expect(ca.box[2]).toBeLessThan(b.box[0]);
    expect(ca.box[1]).toBeGreaterThanOrEqual(c.box[3] - 1e-6);
    // TeX's line from m-2-1 to m-1-2 runs from inside c's box to inside b's
    const line = itemOf(t, '\\draw (m-2-1)').m.vertices.filter((x) => x.role === 'point').map((x) => x.canvas);
    const inside = (p: Pt, bx: readonly number[]): boolean => p[0] >= bx[0]! - 1 && p[0] <= bx[2]! + 1 && p[1] >= bx[1]! - 1 && p[1] <= bx[3]! + 1;
    expect(inside(line[0]!, c.box)).toBe(true);
    expect(inside(line[line.length - 1]!, b.box)).toBe(true);
    const a: Pt = [(ca.box[0] + ca.box[2]) / 2, (ca.box[1] + ca.box[3]) / 2];
    // the empty cell lies under b and right of c
    expect(e.box[0]).toBeCloseTo(b.box[0], 3);
    expect(e.box[1]).toBeCloseTo(c.box[1], 3);
    expect(cellAtPoint(v.cells, a, 1)).toBe(ca);
    // a double-click's edit
    expect(applyReplacements(t.text, setCellText(t.text, v.matrix, 2, 2, 'd')!)).toContain('c & d \\\\');
    // a row above the second: the reference to m-2-1 follows its cell
    const out = applyReplacements(t.text, insertRow(t.text, v.matrix, 2)!);
    expect(out).toContain('\\draw (m-3-1) -- (m-1-2);');
    const t2 = await typeset(out);
    expect(itemOf(t2, '\\draw (m-3-1)').m.vertices.length).toBeGreaterThan(0);
  });

  it('a \\foreach’s copies, each outlined; a point of plot coordinates dragged', async () => {
    const t = await typeset(PIC);
    const { item, m } = itemOf(t, '\\foreach');
    const v = repeatView(t.text, item, m)!;
    expect(v.why).toBeNull();
    expect(v.copies.map((c) => c.words)).toEqual(['\\i=1', '\\i=2', '\\i=3']);
    const CM = 72.27 / 2.54;
    v.copies.forEach((c, i) => expect(near([(c.box[0] + c.box[2]) / 2, (c.box[1] + c.box[3]) / 2], [(i + 1) * CM, -2 * CM], 0.6)).toBe(true));
    const p = itemOf(t, '\\draw plot');
    const k = p.m.vertices.findIndex((x) => x.plot === 1);
    const reps = dragVertex(t.text, p.m, k, [CM, -3.5 * CM])!;
    expect(applyReplacements(t.text, reps)).toContain('\\draw plot coordinates {(0,-3) (1,-3.5) (2,-3)};');
  });
});

describe.skipIf(!engine)('clipping', () => {
  const PIC = '\\begin{tikzpicture}\n  \\draw (0,0) rectangle (2,1);\n  \\fill (3,0) circle (0.5);\n\\end{tikzpicture}';
  const CM = 72.27 / 2.54;

  it('Clip to Rectangle: a scope whose first statement clips the items to their outline; its corner dragged; removed', async () => {
    const t = await typeset(PIC);
    const a = itemOf(t, '\\draw (0,0)');
    const b = itemOf(t, '\\fill');
    const r = clipSelection(own(t), t.match, [a.item, b.item], [a.m, b.m], 'rectangle');
    if (!Array.isArray(r)) throw new Error(r.why);
    const out = applyReplacements(t.text, r);
    expect(out).toMatch(/\\begin\{scope\}\n    \\clip \([-\d.]+,-0\.5\) rectangle \(3\.5,1\);\n    \\draw \(0,0\) rectangle \(2,1\);/);
    // TeX's clip lies round what was drawn
    const t2 = await typeset(out);
    const c = itemOf(t2, '\\clip');
    const ct = clipTarget(own(t2), t2.match, c.item, c.m)!;
    expect(ct.shape).toBe('rectangle');
    expect(ct.box[2]).toBeCloseTo(3.5 * CM, 0);
    expect(ct.box[1]).toBeCloseTo(-0.5 * CM, 0);
    // its north east corner dragged to (2,0.5): the south west stays
    const ne = clipHandles(ct).find((h) => h.role === 'ne')!;
    expect(near(ne.canvas, [3.5 * CM, 1 * CM], 1)).toBe(true);
    const moved = applyReplacements(out, dragClip(own(t2), ct, 'ne', [2 * CM, 0.5 * CM], false)!);
    expect(moved).toMatch(/\\clip \([-\d.]+,-0\.5\) rectangle \(2,0\.5\);/);
    // removed with its line
    const p2 = own(t2);
    const back = applyReplacements(out, removeClip(p2, clipToRemove(p2, c.item)!));
    expect(back).not.toContain('\\clip');
  });

  it('Clip to Ellipse on a scope: an ellipse through the corners of what it holds; ⇧ on its radius makes a circle', async () => {
    const pic = '\\begin{tikzpicture}\n  \\begin{scope}[shift={(1,0)}]\n    \\draw (0,0) rectangle (2,1);\n  \\end{scope}\n\\end{tikzpicture}';
    const t = await typeset(pic);
    const sc = own(t).items.find((x) => x.kind === 'scope')!;
    const inner = itemOf(t, '\\draw');
    const r = clipSelection(own(t), t.match, [sc], [inner.m], 'ellipse');
    if (!Array.isArray(r)) throw new Error(r.why);
    const out = applyReplacements(t.text, r);
    // in the scope's own numbers: centred on (1,0.5), not (2,0.5)
    expect(out).toContain('\\begin{scope}[shift={(1,0)}]\n    \\clip (1,0.5) ellipse [x radius=1.41, y radius=0.71];');
    const t2 = await typeset(out);
    const c = itemOf(t2, '\\clip');
    const ct = clipTarget(own(t2), t2.match, c.item, c.m)!;
    expect(ct.shape).toBe('ellipse');
    const e = clipHandles(ct).find((h) => h.role === 'e')!;
    const circle = applyReplacements(out, dragClip(own(t2), ct, 'e', [e.canvas[0] - 0.414 * CM, e.canvas[1]], true)!);
    expect(circle).toContain('\\clip (1,0.5) circle [radius=1];');
  });
});

describe('layers: Send to Back, Bring to Front, and the lines Apply sends', () => {
  const PIC = '\\begin{tikzpicture}\n  \\draw (0,0) rectangle (2,1);\n  \\fill (3,0) circle (0.5);\n\\end{tikzpicture}';
  const PRE = '\\documentclass{article}\n\\usepackage{tikz}\n';
  it('a paper without layers: background declared at the back, foreground at the front, the order once', () => {
    const pic = parsePicture(PIC);
    const back = sendToBack(pic, pic.items[0]!, layersOf(PRE, pic))!;
    const t1 = applyReplacements(PIC, back.reps);
    expect(t1).toContain('\\begin{pgfonlayer}{background}\n    \\draw (0,0) rectangle (2,1);\n  \\end{pgfonlayer}');
    const p1 = parsePicture(t1);
    const front = bringToFront(p1, p1.items[1]!, layersOf(PRE, p1))!;
    const t2 = applyReplacements(t1, front.reps);
    const p2 = parsePicture(t2);
    expect(layersUsed(p2)).toEqual(['background', 'foreground']);
    expect(preambleLinesFor(PRE, p2, new Map([['background', 'back'], ['foreground', 'front']]))).toEqual(['\\pgfdeclarelayer{background}', '\\pgfdeclarelayer{foreground}', '\\pgfsetlayers{background,main,foreground}']);
  });
  it('a paper that has them: nothing; one that has the backgrounds library: only the foreground', () => {
    const t = '\\begin{tikzpicture}\n  \\begin{pgfonlayer}{background}\n    \\draw (0,0) rectangle (2,1);\n  \\end{pgfonlayer}\n  \\begin{pgfonlayer}{foreground}\n    \\fill (3,0) circle (0.5);\n  \\end{pgfonlayer}\n\\end{tikzpicture}';
    const p = parsePicture(t);
    expect(preambleLinesFor(PRE + '\\pgfdeclarelayer{background}\\pgfdeclarelayer{foreground}\\pgfsetlayers{background,main,foreground}\n', p)).toEqual([]);
    expect(preambleLinesFor(PRE + '\\usetikzlibrary{backgrounds}\n', p)).toEqual(['\\pgfdeclarelayer{foreground}', '\\pgfsetlayers{background,main,foreground}']);
    // a name main would refuse is not used
    expect(layersUsed(parsePicture('\\begin{tikzpicture}\\begin{pgfonlayer}{a\\b}\\draw (0,0)--(1,1);\\end{pgfonlayer}\\end{tikzpicture}'))).toEqual([]);
  });
});
