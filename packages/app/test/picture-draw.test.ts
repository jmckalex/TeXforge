/**
 * The picture window's drawing and arranging (src/picture/draw.ts) on a picture typeset by
 * pdfLaTeX (packages/tikz/test/fixtures/hands.*): the frame new statements are written in, a drawn
 * point snapped to the grid or to a point, ⇧'s constraints, the node under the pointer and its
 * anchor, the names an edge gives nodes without one, the statement each tool writes, and align and
 * distribute (a node placed `right=of` left out).
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyReplacements, mannerOf, parsePicture, print } from '@texforge/tikz';
import type { ItemMatch, Pt } from '@texforge/tikz';
import { alignItems, constrain, distributeItems, itemBox, nodeAt, nodeRefs, snapDraw, statementFor, toolOfKey, topFrame } from '../src/picture/draw.ts';
import { matchesFor, typesetOf } from '../src/picture/model.ts';

const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../tikz/test/fixtures');
const text = fs.readFileSync(path.join(dir, 'hands.tex'), 'utf8').trimEnd();
const capture = new Uint8Array(fs.readFileSync(path.join(dir, 'hands.tfcap')));
const t = typesetOf(text, capture, [0, 0, 106.5, 132.8]);
const pic = parsePicture(text);
const matches = matchesFor(pic, t);
const CM = 72.27 / 2.54;
const m = mannerOf(pic);

const item = (starts: string): ItemMatch => {
  const x = t.match.items.find((y) => text.slice(y.item.span.from, y.item.span.to).startsWith(starts));
  if (!x) throw new Error(starts);
  return x;
};
const near = (a: Pt, b: Pt): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05;

describe('where new statements are written', () => {
  it('the frame of the top level: TeX’s own for a statement with no transformation', () => {
    const f = topFrame(pic, matches);
    expect(f[6]).toBeCloseTo(CM, 3);
    expect(f[4]).toBeCloseTo(0, 3);
    // an empty picture: its options' vectors
    const empty = parsePicture('\\begin{tikzpicture}[x=5mm]\n\\end{tikzpicture}');
    expect(topFrame(empty, new Map())[6]).toBeCloseTo(CM / 2, 3);
  });
  it('a point on the grid in the picture’s units, or on a point near it; ⌥: where the pointer is', () => {
    const f = topFrame(pic, matches);
    const o = { snap: true, grid: 0.25, points: [] as Pt[], tolerance: 3 };
    expect(snapDraw(f, [0.3 * CM, 1.13 * CM], o).at.map((v) => Number((v / CM).toFixed(3)))).toEqual([0.25, 1.25]);
    const a = item('\\node[draw] (A)').nodeMatches[0]!.cap.anchors['east']!;
    expect(snapDraw(f, [a[0] + 1, a[1] - 1], { ...o, points: [a] })).toEqual({ at: a, onPoint: true });
    expect(snapDraw(f, [1, 2], { ...o, snap: false }).at).toEqual([1, 2]);
  });
  it('⇧: a line at a multiple of 45°, a rectangle a square', () => {
    expect(constrain('line', [0, 0], [10, 1])).toEqual([10.04987562112089, 0]);
    expect(near(constrain('line', [0, 0], [10, 9]), [Math.hypot(10, 9) / Math.SQRT2, Math.hypot(10, 9) / Math.SQRT2])).toBe(true);
    expect(constrain('rect', [0, 0], [10, -4])).toEqual([10, -10]);
  });
  it('the tools’ keys', () => {
    expect(['v', '\\', 'M', 'l', 'p', 't', 'c', 'g', 's', 'x'].map(toolOfKey)).toEqual(['select', 'line', 'rect', 'ellipse', 'pen', 'node', 'edge', 'polygon', 'star', null]);
  });
});

describe('edges and line ends on nodes', () => {
  const ms = [...matches.values()];
  it('the node under the pointer, and an anchor near it', () => {
    const a = item('\\node[draw] (A)').nodeMatches[0]!.cap;
    expect(nodeAt(ms, a.anchors['center']!, 3)).toMatchObject({ anchor: null, cap: { name: 'A' } });
    expect(nodeAt(ms, a.anchors['north east']!, 3)).toMatchObject({ anchor: 'north east' });
    expect(nodeAt(ms, [500, 500], 3)).toBeNull();
  });
  it('references: a name, or one given in the same transaction', () => {
    const a = nodeAt(ms, item('\\node[draw] (A)').nodeMatches[0]!.cap.anchors['center']!, 3)!;
    const q = item('\\draw[->, thick]').nodeMatches[0]!;
    const r = nodeRefs(pic, [a, { spec: q.spec, cap: q.cap, anchor: 'south' }]);
    expect(r.refs).toEqual(['(A)', '(q.south)']);
    const out = applyReplacements(text, r.reps);
    expect(out).toContain('node[above] (q) {$q$}');
    expect(print(parsePicture(out))).toBe(out);
  });
});

describe('what each tool writes', () => {
  const f = topFrame(pic, matches);
  const P = (x: number, y: number): Pt => [x * CM, y * CM];
  it('a line, a rectangle, an ellipse and a circle, a node, an edge, a pen path; on the grid', () => {
    expect(statementFor({ tool: 'line', points: [P(0, 1), P(2.25, 1)], onPoint: [false, false] }, { arrows: '-Stealth' }, f, m, 0.25)).toBe('\\draw[-Stealth] (0,1) -- (2.25,1);');
    expect(statementFor({ tool: 'line', points: [P(0, 1), P(2, 1)], onPoint: [false, false], refs: ['(A.north)', null] }, {}, f, m, 0.25)).toBe('\\draw (A.north) -- (2,1);');
    expect(statementFor({ tool: 'rect', points: [P(-1, -1), P(0.5, 0)], onPoint: [false, false] }, { fill: 'blue!20' }, f, m, 0.25)).toBe('\\draw[fill=blue!20] (-1,-1) rectangle (0.5,0);');
    expect(statementFor({ tool: 'ellipse', points: [P(1, 1), P(2, 1.5)], onPoint: [false, false] }, {}, f, m, 0.25)).toBe('\\draw (1,1) ellipse [x radius=1, y radius=0.5];');
    expect(statementFor({ tool: 'ellipse', points: [P(1, 1), P(1.5, 1.5)], onPoint: [false, false] }, {}, f, m, 0.25)).toBe('\\draw (1,1) circle [radius=0.5];');
    expect(statementFor({ tool: 'node', points: [P(3, 0)], onPoint: [false], text: 'Start' }, { shape: 'ellipse' }, f, m, 0.25)).toBe('\\node[ellipse, draw] at (3,0) {Start};');
    expect(statementFor({ tool: 'edge', points: [P(0, 0), P(1, 0)], onPoint: [true, true], refs: ['(A)', '(B)'], route: 'bend left' }, { arrows: '->' }, f, m, 0.25)).toBe('\\draw[->] (A) to[bend left] (B);');
    expect(statementFor({ tool: 'edge', points: [P(0, 0), P(1, 0)], onPoint: [true, true], refs: ['(A)', null] }, {}, f, m, 0.25)).toBeNull();
    // an edge with a label at its middle; braces that do not pair refuse it
    expect(statementFor({ tool: 'edge', points: [P(0, 0), P(1, 0)], onPoint: [true, true], refs: ['(A)', '(B)'], route: 'bend left', label: '$f$' }, { arrows: '->' }, f, m, 0.25)).toBe('\\draw[->] (A) to[bend left] node[auto] {$f$} (B);');
    expect(statementFor({ tool: 'edge', points: [P(0, 0), P(1, 0)], onPoint: [true, true], refs: ['(A)', '(B)'], route: '-|', label: 'x' }, {}, f, m, 0.25)).toBe('\\draw (A) -| node[auto] {x} (B);');
    expect(statementFor({ tool: 'edge', points: [P(0, 0), P(1, 0)], onPoint: [true, true], refs: ['(A)', '(B)'], label: 'a}' }, {}, f, m, 0.25)).toBeNull();
    // a polygon and a star by centre and radius (stage 6), their centre and radius on the grid
    expect(statementFor({ tool: 'polygon', points: [P(1, 1), P(1, 2.05)], onPoint: [false, false], sides: 4, rotation: 90 }, {}, f, m, 0.25)).toBe('\\draw (1,2) -- (0,1) -- (1,0) -- (2,1) -- cycle;');
    expect(statementFor({ tool: 'star', points: [P(0, 0), P(0, 1.5)], onPoint: [false, false], sides: 5 }, { fill: 'yellow' }, f, m, 0.25)).toMatch(/^\\draw\[fill=yellow\] \(0,1\.5\)( -- \([-\d.]+,[-\d.]+\)){9} -- cycle;$/);
    expect(statementFor({ tool: 'pen', points: [P(0, 0), P(1, 1), P(2, 0)], onPoint: [false, false, false], pen: { controls: [{}, { in: P(0.5, 1), out: P(1.5, 1) }, {}], closed: false } }, {}, f, m, 0.25)).toBe('\\draw (0,0) .. controls (0,0) and (0.5,1) .. (1,1) .. controls (1.5,1) and (2,0) .. (2,0);');
  });
});

describe('align and distribute', () => {
  const ms = ['\\node[draw] (A)', '\\node[draw, right=of A]', '\\draw (0,-3) rectangle', '\\draw[red]'].map(item);
  it('left edges: the leftmost stays; a node placed right=of A is left out', () => {
    const r = alignItems(text, ms, 'left')!;
    expect(r.left).toBe(1);
    const out = applyReplacements(text, r.reps);
    const left = itemBox(ms[0]!)![0] / CM;
    expect(left).toBeLessThan(0);
    expect(out).toContain(`\\draw (${Number(left.toFixed(2))},-3) rectangle (${Number((left + 1).toFixed(2))},-2.5);`);
    expect(out).toContain(`\\node[draw] (A) at (0,0)`);
  });
  it('centres down: the middle of all', () => {
    const r = alignItems(text, [ms[2]!, ms[3]!], 'vcenter')!;
    const out = applyReplacements(text, r.reps);
    // the rectangle's centre (-2.75) and the path's (-1.5): both to -2.125 (written to 0.3 pt, two decimals of a cm)
    expect(out).toMatch(/\\draw \(0,-2\.3[78]\) rectangle \(1,-1\.8[78]\);/);
    expect(out).toContain('\\draw[red] (0,-1.63) -- (2,-1.63) -- (2,-2.63);');
  });
  it('equal gaps down, the outermost staying; fewer than three: nothing', () => {
    const r = distributeItems(text, [ms[0]!, ms[2]!, ms[3]!], 'y')!;
    const out = applyReplacements(text, r.reps);
    expect(print(parsePicture(out))).toBe(out);
    expect(out).toContain('\\node[draw] (A) at (0,0)');
    expect(out).toContain('\\draw (0,-3) rectangle (1,-2.5);');
    expect(distributeItems(text, [ms[0]!, ms[2]!], 'x')).toBeNull();
  });
});
