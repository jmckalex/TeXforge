// Stage 6's edit functions without TeX (docs/22 §7): each gives replacements that do not overlap,
// none when nothing changes, and text the parser reads back losslessly; an edit and its inverse give
// the text back; the transformations written are the ones meant (their matrices compared); and every
// edit is tried on every picture of the corpus and on generated text. The runs are in
// stage6-run.test.ts.
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  about, absoluteAngles, applyAffine, applyReplacements, bendHandle, bendThrough, bringToFront, clearDecoration, clipsOf, compose, declareLayer, decorationOf, flatItems, frameOf, IDENTITY,
  invert, isNodeStatement, layerOf, layersOf, libraryFor, moveAsBlock, moveToLayer, parsePicture, picturesIn, pointIn, pointValue, polygonPath, print, removeClip, rotateAbout, rotation, scaleAbout, scaling,
  sendToBack, setBend, setClip, setDecoration, setLooseness, setToAngle, shiftBy, smartGuides, snapAngle, starPath, toAnglesOf, transformsOf, translation, unwrapScope, wrapItems,
} from '../src/index.ts';
import type { Affine, Frame, Item, Picture, Pt, Replacement, Scope, Statement, ToOp } from '../src/index.ts';
import { CORPUS } from './typeset.ts';

const CM = 7227 / 254;
const ID: Frame = frameOf(IDENTITY);
const pictureOf = (body: string): Picture => parsePicture(`\\begin{tikzpicture}\n${body}\n\\end{tikzpicture}`);
const st = (p: Picture, starts: string): Statement => {
  const s = flatItems(p.items).map((x) => x.item).find((i) => p.text.slice(i.span.from, i.span.to).startsWith(starts));
  if (!s || s.kind !== 'statement') throw new Error(starts);
  return s;
};
const scope = (p: Picture, k = 0): Scope => flatItems(p.items).map((x) => x.item).filter((i): i is Scope => i.kind === 'scope')[k]!;
const toOf = (s: Statement): ToOp => s.ops.find((o): o is ToOp => o.kind === 'to')!;

/** The replacements are apart and the result prints back; the edited text. */
function edited(text: string, reps: readonly Replacement[] | null): string {
  expect(reps).not.toBeNull();
  const sorted = [...reps!].sort((a, b) => a.from - b.from);
  for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.from).toBeGreaterThanOrEqual(sorted[i - 1]!.to);
  const out = applyReplacements(text, reps!);
  expect(print(parsePicture(out))).toBe(out);
  return out;
}
const near = (a: Affine | null, b: Affine, eps = 1e-3): boolean => !!a && a.every((v, i) => Math.abs(v - b[i]!) <= eps * Math.max(1, Math.abs(b[i]!)));

describe('transformations read', () => {
  it('reads each key into its matrix', () => {
    const p = pictureOf('  \\draw[red, shift={(1,2)}, rotate=30, xscale=2, yscale=-1, xshift=1cm, yshift=5mm, scale=0.5, xslant=0.5, yslant=0.25] (0,0);');
    const tr = transformsOf(p.text, st(p, '\\draw'));
    expect(tr.keys.map((k) => k.kind)).toEqual(['shift', 'rotate', 'xscale', 'yscale', 'xshift', 'yshift', 'scale', 'xslant', 'yslant']);
    let m: Affine = translation(CM, 2 * CM);
    for (const n of [rotation(30), scaling(2, 1), scaling(1, -1), translation(CM, 0), translation(0, CM / 2), scaling(0.5), [1, 0, 0.5, 1, 0, 0] as Affine, [1, 0.25, 0, 1, 0, 0] as Affine]) m = compose(m, n);
    expect(near(tr.matrix, m)).toBe(true);
  });
  it('rotate around, scale around, cm, units and polar shifts, x vectors', () => {
    const p = pictureOf('  \\draw[rotate around={45:(1,1)}, scale around={2:(0,1cm)}, cm={1,0,0.5,1,(1,0)}, shift={(30:2)}, shift={(1pt,2pt)}] (0,0);');
    const tr = transformsOf(p.text, st(p, '\\draw'), [2 * CM, 0, 0, CM]);
    expect(tr.keys.map((k) => k.at)).toEqual([[2 * CM, CM], [0, CM], [2 * CM, 0], [Math.cos(Math.PI / 6) * 2 * 2 * CM, Math.sin(Math.PI / 6) * 2 * CM], [1, 2]].map((x) => expect.arrayContaining(x.map((v) => expect.closeTo(v, 6)))));
    expect(near(tr.keys[0]!.matrix, about(rotation(45), [2 * CM, CM]))).toBe(true);
    expect(near(tr.keys[1]!.matrix, about(scaling(2), [0, CM]))).toBe(true);
  });
  it('an expression, a macro, reset cm: no matrix', () => {
    const p = pictureOf('  \\draw[rotate=30+15, shift={(a)}, reset cm] (0,0);');
    const tr = transformsOf(p.text, st(p, '\\draw'));
    expect(tr.keys.map((k) => k.matrix)).toEqual([null, null, null]);
    expect(tr.matrix).toBeNull();
  });
  it('points', () => {
    const t = 'shift={(1.5,-2cm)}';
    const pt = pointIn(t, 0, t.length)!;
    expect(pt.form).toBe('xy');
    expect(pointValue(pt)).toEqual([1.5 * CM, -2 * CM]);
  });
});

describe('rotations, scalings and shifts written', () => {
  const p = pictureOf('  \\draw (0,0) rectangle (2,1);\n  \\draw[rotate=20, thick] (3,0) -- (4,1);\n  \\begin{scope}[shift={(1,-2)}, rotate=10]\n    \\draw (0,0) -- (1,0);\n  \\end{scope}\n  \\begin{scope}[xshift=1cm,yshift=-5mm]\n    \\draw (0,0) -- (1,0);\n  \\end{scope}');
  const rect = st(p, '\\draw (0,0) rectangle');
  const turned = st(p, '\\draw[rotate=20');
  it('rotation: a key added, merged, removed when it comes back to nothing', () => {
    const t1 = edited(p.text, rotateAbout(p.text, rect, 30, [CM, CM / 2], ID));
    expect(t1).toContain('\\draw[rotate around={30:(1,0.5)}] (0,0) rectangle (2,1);');
    const q = parsePicture(t1);
    const t2 = edited(t1, rotateAbout(t1, st(q, '\\draw[rotate around'), 15, [CM, CM / 2], ID));
    expect(t2).toContain('\\draw[rotate around={45:(1,0.5)}] (0,0)');
    expect(edited(t2, rotateAbout(t2, st(parsePicture(t2), '\\draw[rotate around'), -45, [CM, CM / 2], ID))).toBe(p.text);
    expect(edited(p.text, rotateAbout(p.text, turned, 25, [0, 0], ID))).toContain('\\draw[rotate=45, thick]');
    expect(edited(p.text, rotateAbout(p.text, turned, -20, [0, 0], ID))).toContain('\\draw[thick] (3,0)');
    expect(rotateAbout(p.text, turned, 0, [5, 5], ID)).toEqual([]);
    expect(rotateAbout(p.text, turned, 360, [5, 5], ID)).toEqual([]);
  });
  it('the written transformation is the canvas rotation seen from inside the frame', () => {
    // a frame turned and shifted: the rotation is conjugated, its centre taken inside
    const outer = frameOf(compose(translation(50, 20), rotation(35)));
    const s = scope(p);
    const before = transformsOf(p.text, s).matrix!;
    const t = edited(p.text, rotateAbout(p.text, s, 30, [80, 40], outer));
    const after = transformsOf(t, scope(parsePicture(t))).matrix!;
    const P = outer.slice(0, 6) as unknown as Affine;
    expect(near(compose(P, after), compose(about(rotation(30), [80, 40]), compose(P, before)), 1e-2)).toBe(true);
    // a frame that does not keep angles refuses a rotation
    expect(rotateAbout(p.text, s, 30, [0, 0], frameOf([2, 0, 0, 1, 0, 0]))).toBeNull();
  });
  it('scaling: about the origin merged with the scales there, about a point, unequal', () => {
    expect(edited(p.text, scaleAbout(p.text, rect, 2, 2, [0, 0], ID))).toContain('\\draw[scale=2] (0,0) rectangle');
    const q = pictureOf('  \\draw[scale=2, red] (0,0);\n  \\draw[xscale=2, yscale=3] (0,0);');
    expect(edited(q.text, scaleAbout(q.text, st(q, '\\draw[scale'), 1.5, 1.5, [0, 0], ID))).toContain('\\draw[scale=3, red]');
    expect(edited(q.text, scaleAbout(q.text, st(q, '\\draw[scale'), 0.5, 0.5, [0, 0], ID))).toContain('\\draw[red] (0,0);');
    expect(edited(q.text, scaleAbout(q.text, st(q, '\\draw[scale'), 1, 2, [0, 0], ID))).toContain('\\draw[xscale=2, yscale=4, red]');
    expect(edited(q.text, scaleAbout(q.text, st(q, '\\draw[xscale'), 0.5, 1, [0, 0], ID))).toContain('\\draw[yscale=3] (0,0);');
    const t = edited(p.text, scaleAbout(p.text, rect, 2, 2, [CM, CM], ID));
    expect(t).toContain('\\draw[scale around={2:(1,1)}] (0,0)');
    expect(edited(t, scaleAbout(t, st(parsePicture(t), '\\draw[scale around'), 0.5, 0.5, [CM, CM], ID))).toBe(p.text);
    const u = edited(p.text, scaleAbout(p.text, rect, 2, 0.5, [CM, CM], ID));
    expect(u).toContain('\\draw[shift={(-1,0.5)}, xscale=2, yscale=0.5] (0,0)');
    const m = transformsOf(u, st(parsePicture(u), '\\draw[shift')).matrix!;
    expect(near(m, about(scaling(2, 0.5), [CM, CM]))).toBe(true);
    expect(scaleAbout(p.text, rect, 0, 1, [0, 0], ID)).toBeNull();
  });
  it('a node or a matrix refuses the path edits: its options are read in the node\'s own frame', () => {
    const q = pictureOf('  \\matrix (m) [matrix of nodes] at (5,0.8) {\n    a & b \\\\\n  };\n  \\node[draw] at (1,1) {x};');
    for (const owner of [st(q, '\\matrix'), st(q, '\\node')]) {
      expect(isNodeStatement(owner)).toBe(true);
      expect(rotateAbout(q.text, owner, 20, [CM, CM], ID)).toBeNull();
      expect(scaleAbout(q.text, owner, 1.2, 1.2, [CM, CM], ID)).toBeNull();
      expect(shiftBy(q.text, owner, [CM, CM], ID)).toBeNull();
    }
    // moved as a block, a matrix goes into a scope with a shift (its own options would shift it in the node's frame)
    expect(edited(q.text, moveAsBlock(q, null, st(q, '\\matrix'), [CM, 0], ID))).toContain('\\begin{scope}[shift={(1,0)}]\n    \\matrix (m)');
    expect(isNodeStatement(rect)).toBe(false);
  });
  it('shift: a leading shift gets new numbers, xshift and yshift new lengths, else a shift goes first', () => {
    const s = scope(p);
    const t = edited(p.text, shiftBy(p.text, s, [CM / 2, CM / 4], ID));
    expect(t).toContain('\\begin{scope}[shift={(1.5,-1.75)}, rotate=10]');
    expect(edited(t, shiftBy(t, scope(parsePicture(t)), [-CM / 2, -CM / 4], ID))).toBe(p.text);
    const s2 = scope(p, 1);
    expect(edited(p.text, shiftBy(p.text, s2, [CM, CM], ID))).toContain('\\begin{scope}[xshift=2cm,yshift=5mm]');
    const q = pictureOf('  \\begin{scope}[xshift=1cm]\n  \\end{scope}\n  \\begin{scope}[rotate=10]\n  \\end{scope}');
    expect(edited(q.text, shiftBy(q.text, scope(q), [0, CM], ID))).toContain('[xshift=1cm, yshift=1cm]');
    expect(edited(q.text, shiftBy(q.text, scope(q, 1), [CM, 0], ID))).toContain('[shift={(1,0)}, rotate=10]');
    expect(shiftBy(q.text, scope(q), [0, 0], ID)).toEqual([]);
  });
  it('generated: the written options compose to the canvas transformation, and parse back', () => {
    const keys = fc.constantFrom('rotate=20', 'scale=2', 'xscale=0.5', 'shift={(1,2)}', 'xshift=3mm', 'rotate around={10:(1,0)}', 'red', 'thick', 'x=2cm');
    fc.assert(
      fc.property(fc.array(keys, { maxLength: 4 }), fc.integer({ min: -170, max: 170 }), fc.double({ min: 0.25, max: 4, noNaN: true }), fc.tuple(fc.integer({ min: -100, max: 100 }), fc.integer({ min: -100, max: 100 })), fc.integer({ min: 0, max: 2 }), (opts, angle, s, c, kind) => {
        const body = `  \\draw${opts.length ? `[${opts.join(', ')}]` : ''} (0,0) -- (1,1);`;
        const q = pictureOf(body);
        const d = st(q, '\\draw');
        const vec = opts.includes('x=2cm') ? [2 * CM, 0, 0, CM] : undefined;
        const outer = frameOf(compose(translation(7, -3), rotation(15)), vec);
        const before = transformsOf(q.text, d, outer.slice(6)).matrix!;
        const centre: Pt = [c[0], c[1]];
        const reps = kind === 0 ? rotateAbout(q.text, d, angle, centre, outer) : kind === 1 ? scaleAbout(q.text, d, s, s, centre, outer) : shiftBy(q.text, d, centre, outer);
        const t = edited(q.text, reps);
        const after = transformsOf(t, st(parsePicture(t), '\\draw'), outer.slice(6)).matrix!;
        const P = outer.slice(0, 6) as unknown as Affine;
        const C = kind === 0 ? about(rotation(angle), centre) : kind === 1 ? about(scaling(s), centre) : translation(centre[0], centre[1]);
        // the numbers are rounded as §2.2 writes them: compare where a point 2 cm out goes
        const probe: Pt = [2 * CM, CM];
        const got = applyAffine(compose(P, after), probe);
        const want = applyAffine(compose(C, compose(P, before)), probe);
        return Math.hypot(got[0] - want[0], got[1] - want[1]) < 0.6;
      }),
      { numRuns: 300 },
    );
  });
});

describe('in and out, bend', () => {
  const p = pictureOf('  \\draw (a) to[bend left=20] (b);\n  \\draw (a) to[out=90, in=180] (b);\n  \\draw[->, bend right] (a) to (b);\n  \\draw (a) to (b);\n  \\draw (a) to[out=10+5] (b);\n  \\path (a) edge[bend left, looseness=1.5] (b) edge (c);');
  const g = { from: [0, 0] as Pt, to: [100, 0] as Pt, frame: ID };
  it('reads the keys, where they are and what they mean', () => {
    const r = (s: string) => toAnglesOf(p.text, st(p, s), toOf(st(p, s)));
    expect(r('\\draw (a) to[bend left=20]')).toMatchObject({ mode: 'bend', bend: 20, out: 20, in: 160, relative: true, home: 'to', editable: true });
    expect(r('\\draw (a) to[out=90')).toMatchObject({ mode: 'angles', out: 90, in: 180, relative: false });
    expect(r('\\draw[->, bend right]')).toMatchObject({ mode: 'bend', bend: -30, home: 'statement', editable: true });
    expect(r('\\draw (a) to (b)')).toMatchObject({ mode: 'straight', editable: true });
    expect(r('\\draw (a) to[out=10+5]').editable).toBe(false);
    expect(r('\\path (a) edge')).toMatchObject({ mode: 'bend', bend: 30, looseness: 1.5 });
    expect(absoluteAngles(r('\\draw (a) to[bend left=20]'), { ...g, to: [0, 100] })).toEqual({ out: 110, in: -110 });
  });
  it('drags an angle handle, snapped to 5°', () => {
    const io = st(p, '\\draw (a) to[out=90');
    expect(edited(p.text, setToAngle(p.text, io, toOf(io), 'out', 47))).toContain('to[out=45, in=180]');
    expect(edited(p.text, setToAngle(p.text, io, toOf(io), 'in', 271))).toContain('to[out=90, in=-90]');
    expect(setToAngle(p.text, io, toOf(io), 'out', 91)).toEqual([]);
    const bent = st(p, '\\draw (a) to[bend left=20]');
    expect(setToAngle(p.text, bent, toOf(bent), 'out', 45)).toBeNull();
    expect(edited(p.text, setToAngle(p.text, bent, toOf(bent), 'out', 33, g))).toContain('\\draw (a) to[out=35, in=160] (b);');
    const outer = st(p, '\\draw[->, bend right]');
    expect(edited(p.text, setToAngle(p.text, outer, toOf(outer), 'in', 200, g))).toContain('\\draw[->, out=-30, in=-160] (a) to (b);');
    const straight = st(p, '\\draw (a) to (b)');
    expect(edited(p.text, setToAngle(p.text, straight, toOf(straight), 'out', 30, g))).toContain('\\draw (a) to[out=30, in=180] (b);');
  });
  it('sets a bend and a looseness; the bend handle and the drag agree', () => {
    const io = st(p, '\\draw (a) to[out=90');
    const t = edited(p.text, setBend(p.text, io, toOf(io), 22));
    expect(t).toContain('\\draw (a) to[bend left=20] (b);\n  \\draw (a) to[bend left=20] (b);');
    const bent = st(p, '\\draw (a) to[bend left=20]');
    expect(edited(p.text, setBend(p.text, bent, toOf(bent), -40))).toContain('\\draw (a) to[bend right=40] (b);');
    expect(edited(p.text, setBend(p.text, bent, toOf(bent), 0))).toContain('\\draw (a) to (b);\n  \\draw (a) to[out');
    expect(setBend(p.text, bent, toOf(bent), 21)).toEqual([]);
    const edge = st(p, '\\path (a) edge');
    expect(setBend(p.text, edge, toOf(edge), 30)).toEqual([]);
    expect(edited(p.text, setLooseness(p.text, edge, toOf(edge), 1))).toContain('edge[bend left] (b)');
    expect(edited(p.text, setLooseness(p.text, bent, toOf(bent), 0.84))).toContain('to[bend left=20, looseness=0.8]');
    const h = bendHandle(g, 30)!;
    expect(bendThrough(g, h)).toBe(30);
    expect(bendThrough(g, [50, -10])).toBeLessThan(0);
    expect(snapAngle(182)).toBe(180);
    expect(snapAngle(-92)).toBe(-90);
  });
});

describe('scopes', () => {
  const body = '  \\draw (0,0) -- (1,0);\n  % the loop\n  \\foreach \\i in {1,2}\n    \\fill (\\i,0) circle (1pt);\n  \\draw (0,1) -- (1,1); \\draw (2,1) -- (3,1); % two\n  \\begin{scope}\n    \\draw (0,2) -- (1,2);\n  \\end{scope}';
  const p = pictureOf(body);
  const items = p.items;
  it('wraps consecutive items, shown ones too, indenting the lines between; unwraps back', () => {
    const t = edited(p.text, wrapItems(p, [items[0]!, items[1]!], { options: 'shift={(1,0)}' }));
    expect(t).toContain('  \\begin{scope}[shift={(1,0)}]\n    \\draw (0,0) -- (1,0);\n    % the loop\n    \\foreach \\i in {1,2}\n      \\fill (\\i,0) circle (1pt);\n  \\end{scope}\n');
    const q = parsePicture(t);
    expect(edited(t, unwrapScope(q, scope(q), { force: true }))).toBe(p.text);
    expect(unwrapScope(q, scope(q))).toBeNull();
  });
  it('items sharing a line: the scope opens and closes inside it', () => {
    const second = items.find((it) => p.text.slice(it.span.from, it.span.to) === '\\draw (2,1) -- (3,1);')!;
    const t = edited(p.text, wrapItems(p, [second]));
    expect(t).toContain('  \\draw (0,1) -- (1,1);\n  \\begin{scope}\n    \\draw (2,1) -- (3,1); % two\n  \\end{scope}\n');
  });
  it('refuses items that are not consecutive in one container; unwraps a plain scope', () => {
    expect(wrapItems(p, [items[0]!, items[3]!])).toBeNull();
    expect(wrapItems(p, [items[0]!, scope(p).items[0]!])).toBeNull();
    expect(edited(p.text, unwrapScope(p, scope(p)))).toContain('  \\draw (0,1) -- (1,1); \\draw (2,1) -- (3,1); % two\n  \\draw (0,2) -- (1,2);\n\\end{tikzpicture}');
  });
  it('moves a shown item as a block with a frame given', () => {
    const t = edited(p.text, moveAsBlock(p, null, items[1]!, [CM, 0], ID));
    expect(t).toContain('  \\begin{scope}[shift={(1,0)}]\n    \\foreach');
    const q = parsePicture(t);
    const loop = flatItems(q.items).find((x) => x.item.kind === 'opaque' && x.item.what === 'foreach')!.item;
    expect(edited(t, moveAsBlock(q, null, loop, [CM, CM], ID))).toContain('\\begin{scope}[shift={(2,1)}]\n    \\foreach');
  });
});

describe('clips', () => {
  const p = pictureOf('  \\begin{scope}\n    \\clip (0,0) rectangle (2,2);\n    \\draw (0,0) circle (1);\n  \\end{scope}\n  \\draw[clip] (5,5) circle (1);\n  \\begin{scope}[shift={(1,1)}]\n    \\draw (0,0) -- (1,1);\n  \\end{scope}');
  it('reads them, with their shapes', () => {
    const cs = clipsOf(p);
    expect(cs.map((c) => [c.how, c.shape, c.first])).toEqual([['command', 'rectangle', true], ['option', 'circle', false]]);
  });
  it('sets one first in a scope, replaces it, removes it', () => {
    const s = scope(p, 1);
    const t = edited(p.text, setClip(p, s, { kind: 'ellipse', centre: [CM, 0], rx: CM, ry: CM / 2 }, ID));
    expect(t).toContain('  \\begin{scope}[shift={(1,1)}]\n    \\clip (1,0) ellipse [x radius=1, y radius=0.5];\n    \\draw');
    const q = parsePicture(t);
    expect(edited(t, removeClip(q, clipsOf(q)[2]!))).toBe(p.text);
    expect(edited(p.text, setClip(p, scope(p), { kind: 'ellipse', centre: [0, 0], rx: CM, ry: CM }, ID))).toContain('    \\clip (0,0) circle [radius=1];\n    \\draw (0,0) circle');
    expect(setClip(p, scope(p), { kind: 'rectangle', from: [0, 0], to: [2 * CM, 2 * CM] }, ID)).toEqual([]);
    expect(edited(p.text, removeClip(p, clipsOf(p)[1]!))).toContain('  \\draw (5,5) circle (1);');
  });
});

describe('layers', () => {
  const preamble = '\\usepackage{tikz}\n\\usetikzlibrary{backgrounds}\n% \\pgfdeclarelayer{old}\n\\pgfdeclarelayer{front}\n';
  const p = pictureOf('  \\draw (0,0) -- (1,0);\n  \\begin{pgfonlayer}{background}\n    \\fill (0,0) rectangle (1,1);\n    \\node (a) at (0,0) {a};\n    \\draw (a) -- (1,1);\n  \\end{pgfonlayer}\n  \\begin{scope}[on background layer]\n    \\draw (2,2) -- (3,3);\n  \\end{scope}');
  it('reads the declared layers and their order', () => {
    expect(layersOf(preamble)).toEqual({ declared: ['main', 'background', 'front'], order: ['background', 'main'], backgrounds: true });
    expect(layersOf('\\pgfdeclarelayer{bg}\n\\pgfsetlayers{bg,main}').order).toEqual(['bg', 'main']);
    expect(layerOf(p, st(p, '\\fill'))).toBe('background');
    expect(layerOf(p, st(p, '\\draw (2,2)'))).toBe('background');
    expect(layerOf(p, st(p, '\\draw (0,0) -- (1,0)'))).toBe('main');
    expect(declareLayer(layersOf(preamble), 'front', 'front')).toEqual({ lines: ['\\pgfsetlayers{background,main,front}'] });
    expect(declareLayer(layersOf(''), 'background', 'back')).toEqual({ lines: ['\\pgfdeclarelayer{background}', '\\pgfsetlayers{background,main}'] });
  });
  it('moves a statement onto a layer, splitting a block, and back', () => {
    const layers = layersOf(preamble);
    const e = moveToLayer(p, st(p, '\\draw (0,0) -- (1,0)'), 'background', layers)!;
    expect(e.preamble).toBeNull();
    expect(edited(p.text, e.reps)).toContain('  \\begin{pgfonlayer}{background}\n    \\draw (0,0) -- (1,0);\n  \\end{pgfonlayer}\n  \\begin{pgfonlayer}{background}');
    const mid = moveToLayer(p, st(p, '\\node (a)'), 'main', layers)!;
    const t = edited(p.text, mid.reps);
    expect(t).toContain('    \\fill (0,0) rectangle (1,1);\n  \\end{pgfonlayer}\n  \\node (a) at (0,0) {a};\n  \\begin{pgfonlayer}{background}\n    \\draw (a) -- (1,1);\n  \\end{pgfonlayer}');
    const first = moveToLayer(p, st(p, '\\fill'), 'front', layers)!;
    expect(first.preamble).toEqual({ lines: ['\\pgfsetlayers{front,background,main}'] });
    expect(edited(p.text, first.reps)).toContain('  \\begin{pgfonlayer}{front}\n    \\fill (0,0) rectangle (1,1);\n  \\end{pgfonlayer}\n  \\begin{pgfonlayer}{background}\n    \\node (a)');
    const last = moveToLayer(p, st(p, '\\draw (a)'), 'main', layers)!;
    expect(edited(p.text, last.reps)).toContain('    \\node (a) at (0,0) {a};\n  \\end{pgfonlayer}\n  \\draw (a) -- (1,1);\n  \\begin{scope}');
  });
  it('sends to the back and brings to the front across layers', () => {
    const e = sendToBack(p, st(p, '\\draw (0,0) -- (1,0)'), layersOf(''))!;
    expect(e.preamble).toEqual({ lines: ['\\pgfdeclarelayer{background}', '\\pgfsetlayers{background,main}'] });
    expect(sendToBack(p, st(p, '\\fill'), layersOf(preamble))!.reps).toEqual([]);
    const f = bringToFront(p, st(p, '\\fill'), layersOf(preamble))!;
    expect(f.preamble).toEqual({ lines: ['\\pgfdeclarelayer{foreground}', '\\pgfsetlayers{background,main,foreground}'] });
  });
});

describe('decorations', () => {
  const p = pictureOf('  \\draw[decorate, decoration={zigzag, amplitude=2pt, segment length=5pt}] (0,0) -- (4,0);\n  \\draw[decorate, decoration=snake] (0,1) -- (4,1);\n  \\draw[thick] (0,2) -- (4,2);\n  \\draw[postaction={decorate}, decorate, decoration={markings, mark=at position 0.5 with {\\arrow{>}}}] (0,3) -- (1,3);\n  \\draw[decorate, decoration={brace, mirror, raise=2pt}] (0,4) -- (1,4);');
  it('reads them, with their libraries', () => {
    expect(decorationOf(p.text, st(p, '\\draw[decorate, decoration={zigzag'))).toMatchObject({ name: 'zigzag', amplitude: '2pt', segmentLength: '5pt', library: 'decorations.pathmorphing', editable: true });
    expect(decorationOf(p.text, st(p, '\\draw[decorate, decoration=snake'))).toMatchObject({ name: 'snake', editable: true });
    expect(decorationOf(p.text, st(p, '\\draw[postaction'))).toMatchObject({ name: 'markings', editable: false, library: 'decorations.markings' });
    expect(decorationOf(p.text, st(p, '\\draw[decorate, decoration={brace'))).toMatchObject({ name: 'brace', mirror: true, raise: '2pt', library: 'decorations.pathreplacing' });
    expect(decorationOf(p.text, st(p, '\\draw[thick'))).toBeNull();
    expect(libraryFor('random steps')).toBe('decorations.pathmorphing');
  });
  it('sets and clears one; markings stay read only', () => {
    const thick = st(p, '\\draw[thick');
    const t = edited(p.text, setDecoration(p.text, thick, { name: 'random steps', amplitude: '1pt', segmentLength: '3pt' }));
    expect(t).toContain('\\draw[thick, decorate, decoration={random steps, amplitude=1pt, segment length=3pt}] (0,2)');
    expect(edited(t, clearDecoration(t, st(parsePicture(t), '\\draw[thick')))).toBe(p.text);
    const z = st(p, '\\draw[decorate, decoration={zigzag');
    expect(edited(p.text, setDecoration(p.text, z, { name: 'coil', amplitude: null }))).toContain('decoration={coil, segment length=5pt}');
    expect(edited(p.text, setDecoration(p.text, st(p, '\\draw[decorate, decoration=snake'), { name: 'snake', amplitude: '1pt' }))).toContain('decoration={snake, amplitude=1pt}');
    expect(setDecoration(p.text, z, { name: 'zigzag' })).toEqual([]);
    expect(edited(p.text, setDecoration(p.text, st(p, '\\draw[decorate, decoration={brace'), { name: 'brace', mirror: false, amplitude: '4pt' }))).toContain('decoration={brace, raise=2pt, amplitude=4pt}');
    expect(setDecoration(p.text, st(p, '\\draw[postaction'), { name: 'snake' })).toBeNull();
    expect(setDecoration(p.text, z, { name: 'zigzag', amplitude: '\\x' })).toBeNull();
    expect(setDecoration(p.text, z, { name: 'markings' })).toBeNull();
  });
});

describe('polygons and stars', () => {
  it('writes plain paths of absolute points', () => {
    expect(polygonPath({ centre: [0, 0], radius: 1, sides: 4, rotation: 0 })).toBe('(1,0) -- (0,1) -- (-1,0) -- (0,-1) -- cycle');
    expect(polygonPath({ centre: [2, 1], radius: 1, sides: 3 })).toBe('(2,2) -- (1.13,0.5) -- (2.87,0.5) -- cycle');
    expect(polygonPath({ centre: [0, 0], radius: 10, sides: 6, unit: 'mm', rotation: 0 })).toBe('(10mm,0mm) -- (5mm,8.7mm) -- (-5mm,8.7mm) -- (-10mm,0mm) -- (-5mm,-8.7mm) -- (5mm,-8.7mm) -- cycle');
    expect(starPath({ centre: [0, 0], radius: 1, inner: 0.5, points: 4, rotation: 0 })).toBe('(1,0) -- (0.35,0.35) -- (0,1) -- (-0.35,0.35) -- (-1,0) -- (-0.35,-0.35) -- (0,-1) -- (0.35,-0.35) -- cycle');
    expect(polygonPath({ centre: [0, 0], radius: 1, sides: 2 })).toBeNull();
    const t = `\\begin{tikzpicture}\n  \\draw ${starPath({ centre: [1, 1], radius: 2, points: 7 })};\n\\end{tikzpicture}`;
    const q = parsePicture(t);
    expect(print(q)).toBe(t);
    expect((q.items[0] as Statement).whole).toBe(true);
  });
});

describe('smart guides', () => {
  const items = [
    { id: 'a', box: [0, 0, 20, 10] as const },
    { id: 'b', box: [50, 0, 70, 10] as const, points: [[60, 40] as Pt] },
    { id: 'c', box: [100, 30, 110, 40] as const },
  ];
  it('aligns a box with centres and edges, a point with points', () => {
    const g = smartGuides(items, { box: [21, 31, 41, 41] }, { ptPerPx: 1 });
    expect(g.x[0]).toMatchObject({ kind: 'edge', part: 'low', value: 20, delta: -1 });
    // a tie: b's point (40) by the box's top before c's bottom edge (30) by its bottom
    expect(g.y.slice(0, 2)).toMatchObject([{ kind: 'point', value: 40, part: 'high', delta: -1 }, { kind: 'edge', value: 30, part: 'low', delta: -1 }]);
    expect(g.snap).toEqual([-1, -1]);
    const p = smartGuides(items, { point: [62, 38] }, { ptPerPx: 1 });
    expect(p.x[0]).toMatchObject({ kind: 'point', value: 60, delta: -2, with: ['b'] });
    expect(smartGuides(items, { point: [62, 38] }, { ptPerPx: 0.25 }).snap).toEqual([0, 0]);
  });
  it('equal spacing in a row, its own origin, and the dragged item left out', () => {
    const row = [{ id: 'a', box: [0, 0, 10, 10] as const }, { id: 'b', box: [30, 0, 40, 10] as const }, { id: 'c', box: [100, 0, 110, 10] as const }];
    const g = smartGuides(row, { box: [62, 0, 72, 10] }, { ptPerPx: 1, tolerance: 4 });
    // 20 pt after b, as between a and b; between b and c the middle is at 65
    const kinds = g.x.filter((x) => x.kind === 'spacing').map((x) => x.value);
    expect(kinds).toEqual(expect.arrayContaining([60, 65]));
    const o = smartGuides(row, { point: [203, 52], origin: [200, 0] }, { ptPerPx: 1 });
    expect(o.x[0]).toMatchObject({ kind: 'origin', delta: -3 });
    expect(smartGuides(row, { box: [1, 0, 11, 10], exclude: ['a'] }, { ptPerPx: 1, spacing: false }).x).toEqual([]);
  });
});

describe('every edit on every corpus picture', () => {
  const papers = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.tex')).sort();
  it('gives replacements apart and text that prints back', () => {
    let tried = 0;
    for (const name of papers) {
      const paper = fs.readFileSync(path.join(CORPUS, name), 'utf8');
      for (const f of picturesIn(paper)) {
        if (f.kind !== 'environment') continue;
        const pic = parsePicture(paper.slice(f.from, f.to));
        const text = pic.text;
        const layers = layersOf(paper.slice(0, f.from));
        const all = flatItems(pic.items);
        const owners: Array<Statement | Scope | Picture> = [pic, ...all.map((x) => x.item).filter((it): it is Statement | Scope => it.kind === 'scope' || (it.kind === 'statement' && it.command !== 'node' && it.command !== 'coordinate'))];
        const check = (reps: Replacement[] | null): void => {
          if (reps === null) return;
          tried++;
          edited(text, reps);
        };
        for (const o of owners) {
          check(rotateAbout(text, o, 15, [10, 10], ID));
          check(scaleAbout(text, o, 1.5, 0.75, [5, 5], ID));
          check(shiftBy(text, o, [3, 4], ID));
        }
        for (const { item } of all) {
          check(moveAsBlock(pic, null, item, [5, 0], ID));
          check(wrapItems(pic, [item]));
          check(moveToLayer(pic, item, 'background', layers)?.reps ?? null);
          check(sendToBack(pic, item, layers)?.reps ?? null);
          if (item.kind === 'scope') check(unwrapScope(pic, item, { force: true }));
          if (item.kind === 'statement') {
            check(setDecoration(text, item, { name: 'snake', amplitude: '1pt' }));
            check(clearDecoration(text, item));
            for (const op of item.ops) if (op.kind === 'to') {
              check(setToAngle(text, item, op, 'out', 30, { from: [0, 0], to: [10, 5], frame: ID }));
              check(setBend(text, item, op, 25));
              check(setLooseness(text, item, op, 2));
            }
          }
        }
        for (const s of [null, ...all.map((x) => x.item).filter((it): it is Scope => it.kind === 'scope')]) check(setClip(pic, s, { kind: 'rectangle', from: [0, 0], to: [20, 10] }, ID));
        for (const c of clipsOf(pic)) check(removeClip(pic, c));
        // wrapping every run of two neighbours
        const runs = (items: readonly Item[]): void => {
          for (let i = 0; i + 1 < items.length; i++) check(wrapItems(pic, [items[i]!, items[i + 1]!], { options: 'red' }));
          for (const it of items) if (it.kind === 'scope') runs(it.items);
        };
        runs(pic.items);
      }
    }
    expect(tried).toBeGreaterThan(1000);
  });
});

describe('affine helpers', () => {
  it('invert and compose', () => {
    const m = compose(translation(3, 4), compose(rotation(30), scaling(2, 0.5)));
    expect(near(compose(m, invert(m)!), IDENTITY, 1e-9)).toBe(true);
    expect(invert([1, 0, 0, 0, 0, 0])).toBeNull();
  });
});
