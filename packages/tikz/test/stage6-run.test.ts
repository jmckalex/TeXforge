// Stage 6's edits against TeX (docs/22 §7, the round trip): each edit is made on a picture of a
// made-up paper (fixtures/stage6.tex), the edited picture typeset again with pdfTeX, and the new run
// must put things where the edit meant them, within 0.3 pt, with everything else where it was.
// Rotations and scalings use the frame the capture reports (frameBefore), as stage 1's moves do.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  about, applyAffine, applyReplacements, clipsOf, dist, frameBefore, frameInside, insertStatement, layersOf, matchPicture, moveAsBlock, moveToLayer, parsePicture, picturesIn,
  polygonPath, print, readCapture, rotateAbout, rotateNode, rotation, scaleAbout, scaling, setBend, setClip, setDecoration, setToAngle, shapeStatement, shiftBy, softPath, starPath,
  toGeometry, translation, wrapItems,
} from '../src/index.ts';
import type { Affine, ItemMatch, Picture, PictureMatch, Pt, Replacement, Scope, Statement } from '../src/index.ts';
import { available, typesetPicture } from './typeset.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const paper = fs.readFileSync(path.join(here, 'fixtures/stage6.tex'), 'utf8');
const at = picturesIn(paper)[0]!;

interface Read {
  text: string;
  pic: Picture;
  match: PictureMatch;
}

async function read(text = paper.slice(at.from, at.to)): Promise<Read> {
  expect(print(parsePicture(text))).toBe(text);
  const run = await typesetPicture(paper, at, { replace: text });
  if (run.errors.length) throw new Error(`${run.errors.join('\n')}\n${text}`);
  return { text, pic: run.pic, match: matchPicture(run.pic, run.marked, readCapture(run.capture)) };
}

function item(r: Read, starts: string): ItemMatch {
  const m = r.match.items.find((x) => r.text.slice(x.item.span.from, x.item.span.to).startsWith(starts));
  if (!m) throw new Error(`no item starting ${starts}`);
  return m;
}
const scopeOf = (r: Read, starts: string): Scope => {
  const s = r.match.scopes.find((x) => r.text.slice(x.span.from, x.span.to).startsWith(starts));
  if (!s) throw new Error(`no scope starting ${starts}`);
  return s;
};
const edit = (r: Read, reps: Replacement[] | null): string => {
  expect(reps).not.toBeNull();
  expect(reps!.length).toBeGreaterThan(0);
  return applyReplacements(r.text, reps!);
};
/** The points a statement's run drew (its soft paths), on the canvas. */
const drawn = (m: ItemMatch): Pt[] => m.statements.flatMap((s) => (s.path ? softPath(s.path) : s.drawn.flatMap((d) => softPath(d)))).map((t) => [t[1], t[2]] as Pt);
const vertices = (m: ItemMatch): Pt[] => m.vertices.map((v) => v.canvas);
const box = (ps: Pt[]): Pt => [(Math.min(...ps.map((p) => p[0])) + Math.max(...ps.map((p) => p[0]))) / 2, (Math.min(...ps.map((p) => p[1])) + Math.max(...ps.map((p) => p[1]))) / 2];

function mapped(before: Pt[], after: Pt[], m: Affine, eps = 0.3): string[] {
  if (before.length !== after.length) return [`${before.length} points before, ${after.length} after`];
  const off: string[] = [];
  before.forEach((p, i) => {
    const want = applyAffine(m, p);
    const d = dist(want, after[i]!);
    if (d >= eps) off.push(`point ${i}: ${d.toFixed(3)} pt off`);
  });
  return off;
}
/** Every item but the ones named drew the same points. */
function othersStill(a: Read, b: Read, except: string[]): void {
  a.match.items.forEach((m, k) => {
    const src = a.text.slice(m.item.span.from, m.item.span.to);
    if (except.some((e) => src.startsWith(e))) return;
    const n = b.match.items.find((x) => b.text.slice(x.item.span.from, x.item.span.to) === src) ?? b.match.items[k]!;
    expect(mapped(drawn(m), drawn(n), [1, 0, 0, 1, 0, 0], 0.01), src).toEqual([]);
  });
}

describe.skipIf(!available())('stage 6 against TeX (pdfLaTeX)', () => {
  it('rotates a statement about its middle, and one with rotate= about the origin and about a point', async () => {
    const r = await read();
    const rect = item(r, '\\draw (0,0) rectangle');
    const c = box(vertices(rect));
    const f = frameBefore(r.match, r.pic, rect.item)!;
    const t1 = edit(r, rotateAbout(r.text, rect.item as Statement, 30, c, f));
    expect(t1).toContain('\\draw[rotate around={30:(1,0.5)}] (0,0) rectangle (2,1);');
    const r1 = await read(t1);
    expect(mapped(drawn(rect), drawn(item(r1, '\\draw[rotate around')), about(rotation(30), c))).toEqual([]);
    othersStill(r, r1, ['\\draw (0,0) rectangle', '\\draw[rotate around']);

    const turned = item(r, '\\draw[rotate=20]');
    const g = frameBefore(r.match, r.pic, turned.item)!;
    const t2 = edit(r, rotateAbout(r.text, turned.item as Statement, 25, [g[4], g[5]], g));
    expect(t2).toContain('\\draw[rotate=45] (3,0)');
    const r2 = await read(t2);
    expect(mapped(drawn(turned), drawn(item(r2, '\\draw[rotate=45]')), rotation(25))).toEqual([]);

    const p: Pt = [100, 20];
    const t3 = edit(r, rotateAbout(r.text, turned.item as Statement, -40, p, g));
    expect(t3).toMatch(/\\draw\[rotate around=\{-40:\([\d.]+,[\d.]+\)\}, rotate=20\]/);
    const r3 = await read(t3);
    expect(mapped(drawn(turned), drawn(item(r3, '\\draw[rotate around')), about(rotation(-40), p))).toEqual([]);
  });

  it('scales and shifts a scope; what it holds, shown items too, follows', async () => {
    const r = await read();
    const s = scopeOf(r, '\\begin{scope}[shift');
    const f = frameBefore(r.match, r.pic, s)!;
    const inner = ['\\draw (0,0) -- (1,0) -- (1,1);', '\\foreach'];
    const before = inner.map((k) => drawn(item(r, k)));
    const c: Pt = [40, -60];
    const t1 = edit(r, scaleAbout(r.text, s, 1.5, 1.5, c, f));
    expect(t1).toMatch(/\\begin\{scope\}\[scale around=\{1\.5:\([-\d.]+,[-\d.]+\)\}, shift=\{\(1,-2\)\}, rotate=10\]/);
    const r1 = await read(t1);
    inner.forEach((k, i) => expect(mapped(before[i]!, drawn(item(r1, k)), about(scaling(1.5), c)), k).toEqual([]));

    const t2 = edit(r, shiftBy(r.text, s, [14.226, -7.113], f));
    expect(t2).toContain('\\begin{scope}[shift={(1.5,-2.25)}, rotate=10]');
    const r2 = await read(t2);
    inner.forEach((k, i) => expect(mapped(before[i]!, drawn(item(r2, k)), translation(14.226, -7.113)), k).toEqual([]));
    othersStill(r, r2, inner);

    const t3 = edit(r, scaleAbout(r.text, s, 2, 0.5, c, f));
    const r3 = await read(t3);
    // unequal factors along the frame's axes (the canvas's here: the scope's own rotation comes after)
    inner.forEach((k, i) => expect(mapped(before[i]!, drawn(item(r3, k)), about(scaling(2, 0.5), c)), k).toEqual([]));
  });

  it('moves shown items as blocks: a \\foreach wrapped in a scope with a shift, a plot by its options', async () => {
    const r = await read();
    const loop = item(r, '\\foreach');
    const t1 = edit(r, moveAsBlock(r.pic, r.match, loop.item, [20, 10]));
    expect(t1).toContain('    % dots along the base\n    \\begin{scope}[shift={(0.7');
    expect(t1).toContain('      \\foreach \\i in {0,1,2} \\fill (\\i,0.5) circle (2pt);\n    \\end{scope}\n');
    const r1 = await read(t1);
    expect(mapped(drawn(loop), drawn(item(r1, '\\foreach')), translation(20, 10))).toEqual([]);
    othersStill(r, r1, ['\\foreach']);
    // again: the scope round it alone takes the move
    const again = moveAsBlock(r1.pic, r1.match, item(r1, '\\foreach').item, [-20, -10])!;
    expect(again.length).toBeGreaterThan(0);
    expect(applyReplacements(r1.text, again)).toContain('\\begin{scope}[shift={(0,0)}]');

    const plot = item(r, '\\draw[domain');
    const t2 = edit(r, moveAsBlock(r.pic, r.match, plot.item, [-10, 5]));
    expect(t2).toContain('\\draw[domain=0:2, samples=10, shift={(-0.35,0.18)}] plot');
    const r2 = await read(t2);
    expect(mapped(drawn(plot), drawn(item(r2, '\\draw[domain')), translation(-10, 5))).toEqual([]);
  });

  it('a scope with x=, yscale and xshift: shifts in its units, rotations refused where angles are not kept', async () => {
    const r = await read();
    const s = scopeOf(r, '\\begin{scope}[x=8mm');
    const f = frameBefore(r.match, r.pic, s)!;
    const line = item(r, '\\draw (6,-4)');
    const t1 = edit(r, shiftBy(r.text, s, [UNIT_MM * 5, 0], f));
    expect(t1).toContain('\\begin{scope}[x=8mm, yscale=0.5, xshift=1.5cm]');
    const r1 = await read(t1);
    expect(mapped(drawn(line), drawn(item(r1, '\\draw (6,-4)')), translation(UNIT_MM * 5, 0))).toEqual([]);
    // the line's own frame is squashed: a rotation inside it would shear, so it is refused
    const g = frameBefore(r.match, r.pic, line.item)!;
    expect(rotateAbout(r.text, line.item as Statement, 30, [0, 0], g)).toBeNull();
    // the scope's own frame keeps angles: rotating the scope is fine
    const t2 = edit(r, rotateAbout(r.text, s, 90, [0, 0], f));
    const r2 = await read(t2);
    expect(mapped(drawn(line), drawn(item(r2, '\\draw (6,-4)')), rotation(90))).toEqual([]);
  });

  it('rotates a node about its centre, and about another point', async () => {
    const r = await read();
    const a = item(r, '\\node[draw] (a)');
    const spec = a.nodeMatches[0]!.spec;
    const centre = a.nodeMatches[0]!.cap.anchors.center!;
    const north = a.nodeMatches[0]!.cap.anchors.north!;
    const t1 = edit(r, rotateNode(r.text, a, spec, 30));
    expect(t1).toContain('\\node[draw, rotate=30] (a) at (5,0) {a};');
    const r1 = await read(t1);
    const n1 = item(r1, '\\node[draw, rotate=30').nodeMatches[0]!.cap;
    expect(dist(n1.anchors.north!, applyAffine(about(rotation(30), centre), north))).toBeLessThan(0.3);
    const p: Pt = [centre[0] - 20, centre[1]];
    const t2 = edit(r, rotateNode(r.text, a, spec, 90, p));
    const r2 = await read(t2);
    const n2 = r2.match.items.find((m) => m.nodeMatches[0]?.spec.name?.text === 'a')!.nodeMatches[0]!.cap;
    expect(dist(n2.anchors.north!, applyAffine(about(rotation(90), p), north))).toBeLessThan(0.3);
  });

  it('drags a bent edge’s out handle, and bends an out/in edge', async () => {
    const r = await read();
    const bent = item(r, '\\draw (a) to[bend left');
    const st = bent.item as Statement;
    const op = st.ops.find((o) => o.kind === 'to')!;
    const g = toGeometry(bent, st, op as never, r.match)!;
    expect(g).not.toBeNull();
    const t1 = edit(r, setToAngle(r.text, st, op as never, 'out', 47, g));
    // α = the line a → b, 26.57°: in = α + 160, to the degree
    expect(t1).toContain('\\draw (a) to[out=45, in=-173] (b);');
    const r1 = await read(t1);
    const curve = softPath(item(r1, '\\draw (a) to[out=45').statements[0]!.path!);
    const start = curve[0]!;
    const sa = curve.find((s) => s[0] === 'curvetosupporta')!;
    const sb = curve.find((s) => s[0] === 'curvetosupportb')!;
    const end = curve[curve.length - 1]!;
    expect((Math.atan2(sa[2] - start[2], sa[1] - start[1]) * 180) / Math.PI).toBeCloseTo(45, 0);
    expect((Math.atan2(sb[2] - end[2], sb[1] - end[1]) * 180) / Math.PI).toBeCloseTo(-173, 0);
    // the bent edge before had its in-direction there too (within the degree written)
    const old = softPath(bent.statements[0]!.path!);
    const ob = old.find((s) => s[0] === 'curvetosupportb')!;
    const oe = old[old.length - 1]!;
    expect(Math.abs((Math.atan2(ob[2] - oe[2], ob[1] - oe[1]) * 180) / Math.PI + 173)).toBeLessThan(1.5);

    const io = item(r, '\\draw (a) to[out=90');
    const st2 = io.item as Statement;
    const t2 = edit(r, setBend(r.text, st2, st2.ops.find((o) => o.kind === 'to') as never, -32));
    expect(t2).toContain('\\draw (a) to[bend right=30] (b);');
    const r2 = await read(t2);
    expect(item(r2, '\\draw (a) to[bend right').status).toBe('editable');
  });

  it('clips a scope by an ellipse and by a rectangle; wraps items with one', async () => {
    const r = await read();
    const s = scopeOf(r, '\\begin{scope}[shift');
    const inside = frameInside(r.match, r.pic, s)!;
    const c = applyAffine([inside[0], inside[1], inside[2], inside[3], inside[4], inside[5]], [28.45274, 0]);
    const t1 = edit(r, setClip(r.pic, s, { kind: 'ellipse', centre: c, rx: 28.45274, ry: 14.22637 }, inside));
    expect(t1).toContain('  \\begin{scope}[shift={(1,-2)}, rotate=10]\n    \\clip (1,0) ellipse [x radius=1, y radius=0.5];\n    \\draw (0,0)');
    const r1 = await read(t1);
    const clip = item(r1, '\\clip');
    expect(clip.status).toBe('editable');
    // its ends lie on the ellipse's axes, 1 cm and 0.5 cm from its centre, turned with the scope
    const pts = softPath(clip.statements[0]!.path!).filter((t) => !t[0].startsWith('curvetosupport')).map((t) => [t[1], t[2]] as Pt);
    expect(Math.max(...pts.map((p) => dist(p, c)))).toBeCloseTo(28.45274, 1);
    expect(clipsOf(r1.pic)[0]!.first).toBe(true);
    // set again: the first \clip is replaced
    const r1s = scopeOf(r1, '\\begin{scope}[shift');
    const t2 = applyReplacements(r1.text, setClip(r1.pic, r1s, { kind: 'rectangle', from: applyAffine([inside[0], inside[1], inside[2], inside[3], inside[4], inside[5]], [0, 0]), to: applyAffine([inside[0], inside[1], inside[2], inside[3], inside[4], inside[5]], [56.9, 28.45]) }, inside)!);
    expect(t2).toContain('    \\clip (0,0) rectangle (2,1);\n');
    await read(t2);
    const pic = r.pic;
    const two = pic.items.filter((x) => x.kind === 'statement').slice(0, 2);
    const t3 = applyReplacements(r.text, wrapItems(pic, two, { first: '\\clip (0,0) rectangle (3,1);' })!);
    expect(t3).toContain('  \\begin{scope}\n    \\clip (0,0) rectangle (3,1);\n    \\draw (0,0) rectangle (2,1);\n    \\draw[rotate=20] (3,0) -- (4,1);\n  \\end{scope}\n');
    await read(t3);
  });

  it('moves items to layers, sends to back and brings to front; the run accepts them', async () => {
    const r = await read();
    const layers = layersOf(paper.slice(0, at.from));
    expect(layers.order).toEqual(['background', 'main', 'foreground']);
    const rect = item(r, '\\draw (0,0) rectangle').item;
    const e1 = moveToLayer(r.pic, rect, 'foreground', layers)!;
    expect(e1.preamble).toBeNull();
    const t1 = applyReplacements(r.text, e1.reps);
    expect(t1).toContain('  \\begin{pgfonlayer}{foreground}\n    \\draw (0,0) rectangle (2,1);\n  \\end{pgfonlayer}\n');
    const r1 = await read(t1);
    expect(r1.match.items.find((m) => r1.text.slice(m.item.span.from, m.item.span.to).startsWith('\\draw (0,0) rectangle'))!.status).toBe('editable');
    const e2 = moveToLayer(r1.pic, item(r1, '\\draw (0,0) rectangle').item, 'background', layers)!;
    expect(applyReplacements(r1.text, e2.reps)).toContain('\\begin{pgfonlayer}{background}\n    \\draw (0,0) rectangle');
    const e3 = moveToLayer(r1.pic, item(r1, '\\draw (0,0) rectangle').item, 'main', layers)!;
    expect(applyReplacements(r1.text, e3.reps)).toBe(r.text);
  });

  it('decorates a path, and draws a polygon and a star as plain paths', async () => {
    const r = await read();
    const line = item(r, '\\draw (0,0) -- (1,0) -- (1,1);').item as Statement;
    const t1 = edit(r, setDecoration(r.text, line, { name: 'zigzag', amplitude: '2pt', segmentLength: '4pt' }));
    expect(t1).toContain('\\draw[decorate, decoration={zigzag, amplitude=2pt, segment length=4pt}] (0,0) -- (1,0) -- (1,1);');
    const r1 = await read(t1);
    expect(item(r1, '\\draw[decorate').status).toBe('editable');

    const hex = polygonPath({ centre: [2, 3], radius: 1, sides: 6, rotation: 0 })!;
    const star = starPath({ centre: [5, 3], radius: 1, points: 5 })!;
    const t2 = applyReplacements(r.text, [...insertStatement(r.pic, shapeStatement(hex)), ...[]]);
    const t3 = applyReplacements(t2, insertStatement(parsePicture(t2), shapeStatement(star, 'fill=yellow')));
    const r3 = await read(t3);
    const h = item(r3, '\\draw (3,3) -- (2.5,3.87)');
    expect(h.status).toBe('editable');
    expect(h.vertices.filter((v) => v.draggable).length).toBe(6);
    expect(dist(h.vertices[1]!.canvas, [2.5 * 28.45274, 3.87 * 28.45274])).toBeLessThan(0.3);
    const s = item(r3, '\\draw[fill=yellow]');
    expect(s.status).toBe('editable');
    expect(s.vertices.filter((v) => v.draggable).length).toBe(10);
  });
});

const UNIT_MM = 7227 / 2540;
