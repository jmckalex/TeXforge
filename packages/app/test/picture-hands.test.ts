/**
 * The picture window's hands (src/picture/hands.ts) and its structure list's words (model.ts
 * describeItem) on a picture typeset by pdfLaTeX (packages/tikz/test/fixtures/hands.*): handles and
 * why some are fixed; a drag snapped to the grid in the coordinate's units, to another point, along
 * an axis, or not at all; the numbers written; a node placed by `right=of` given another distance;
 * a control; several items moved together, or not when one follows a node; nudges; the outline
 * drawn at once; the rows' labels and icons.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyReplacements, parsePicture, setStyle, styleOf } from '@texforge/tikz';
import type { ItemMatch, Pt, Statement } from '@texforge/tikz';
import { dragPlaced, dragVertex, handlesOf, moveItems, moveReference, movable, movedWith, niceStep, nodesByName, nudgeDelta, placedDistance, predictOutline, snapDelta, snapPoints, snapVertex, stepFor } from '../src/picture/hands.ts';
import { describeItem, itemsOf, structureRows, typesetOf } from '../src/picture/model.ts';

const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../tikz/test/fixtures');
const text = fs.readFileSync(path.join(dir, 'hands.tex'), 'utf8').trimEnd();
const capture = new Uint8Array(fs.readFileSync(path.join(dir, 'hands.tfcap')));
const t = typesetOf(text, capture, [0, 0, 106.5, 132.8]);
const CM = 72.27 / 2.54;

const item = (starts: string): ItemMatch => {
  const m = t.match.items.find((x) => text.slice(x.item.span.from, x.item.span.to).startsWith(starts));
  if (!m) throw new Error(starts);
  return m;
};
const nodes = nodesByName(t.match.items);
const free = { snap: false, axis: false, grid: 0.25, points: [] as Pt[], tolerance: 2 };
const snapping = { ...free, snap: true };
const at = (m: ItemMatch, k: number): Pt => m.vertices[k]!.canvas;
const plus = (p: Pt, dx: number, dy: number): Pt => [p[0] + dx, p[1] + dy];

describe('handles', () => {
  it('a path: each point draggable; an edge: its ends follow the nodes, its controls drag, with their lines', () => {
    const red = handlesOf(text, item('\\draw[red]'), nodes);
    expect(red.map((h) => [h.kind, h.draggable])).toEqual([['point', true], ['point', true], ['point', true]]);
    const curve = handlesOf(text, item('\\draw[->, thick]'), nodes);
    expect(curve.map((h) => [h.kind, h.draggable])).toEqual([['point', false], ['control', true], ['control', true], ['point', false]]);
    expect(curve[0]!.why).toBe('Follows the node A: move the node');
    expect(curve[1]!.toward).toBeDefined();
    expect(curve[2]!.toward).toBeDefined();
  });
  it('a node: its at, or (placed right=of A) a distance handle at its centre; a loop: none', () => {
    expect(handlesOf(text, item('\\node[draw] (A)'), nodes).map((h) => h.kind)).toEqual(['at']);
    const b = handlesOf(text, item('\\node[draw, right=of A]'), nodes);
    expect(b.map((h) => h.kind)).toEqual(['distance']);
    // 12 mm of node distance, between A's east and B's west
    expect(b[0]!.placed!.distance).toBeCloseTo(12 * (72.27 / 25.4), 1);
    expect(b[0]!.placed!.unit).toBe('mm');
    expect(handlesOf(text, item('\\foreach'), nodes)).toEqual([]);
  });
});

describe('snap points', () => {
  it("leave out the dragged items' own nodes, which move with the drag", () => {
    const a = item('\\node[draw] (A)');
    const east = nodes.get('A')!.anchors.east!;
    const has = (ps: readonly Pt[]): boolean => ps.some((p) => p[0] === east[0] && p[1] === east[1]);
    expect(has(snapPoints(t.match.items))).toBe(true);
    expect(has(snapPoints(t.match.items, () => false, [a]))).toBe(false);
    // another item's nodes stay
    expect(has(snapPoints(t.match.items, () => false, [item('\\draw[red]')]))).toBe(true);
  });
});

describe('dragging a point', () => {
  const m = item('\\draw[red]');
  it('snapped to the grid in the picture units: numbers on quarter units', () => {
    const to = snapVertex(m.vertices[1]!, plus(at(m, 1), 0.31 * CM, 0.12 * CM), snapping);
    const out = applyReplacements(text, dragVertex(text, m, 1, to)!);
    expect(out).toContain('\\draw[red] (0,-1) -- (2.25,-1) -- (2,-2);');
  });
  it('without snapping (⌥): where the pointer is, two decimals in units of a centimetre', () => {
    const to = snapVertex(m.vertices[1]!, plus(at(m, 1), 0.313 * CM, -0.128 * CM), free);
    expect(applyReplacements(text, dragVertex(text, m, 1, to)!)).toContain('-- (2.31,-1.13) --');
  });
  it('with ⇧: along one axis, the other number kept as written', () => {
    const to = snapVertex(m.vertices[1]!, plus(at(m, 1), 0.9 * CM, 0.2 * CM), { ...snapping, axis: true });
    const reps = dragVertex(text, m, 1, to)!;
    expect(reps).toHaveLength(1);
    expect(applyReplacements(text, reps)).toContain('-- (3,-1) --');
  });
  it('to another point within the tolerance, before the grid', () => {
    const points = snapPoints(t.match.items, (x, k) => x === m && k === 1);
    const target = at(item('\\draw (0,-3) rectangle'), 1);
    const to = snapVertex(m.vertices[1]!, plus(target, 0.8, -0.6), { ...snapping, points });
    expect(to).toEqual(target);
    expect(applyReplacements(text, dragVertex(text, m, 1, to)!)).toContain('-- (1,-2.5) --');
  });
  it('in millimetres: a round step of millimetres, and one decimal', () => {
    const mm = item('\\draw[blue]');
    expect(stepFor(mm.vertices[1]!, 0, 0.25)).toBe(2.5);
    const snapped = snapVertex(mm.vertices[1]!, plus(at(mm, 1), 3.1 * (72.27 / 25.4), 0), snapping);
    expect(applyReplacements(text, dragVertex(text, mm, 1, snapped)!)).toContain('(7.5mm,-10mm)');
    const loose = snapVertex(mm.vertices[1]!, plus(at(mm, 1), 3.14 * (72.27 / 25.4), 0), free);
    expect(applyReplacements(text, dragVertex(text, mm, 1, loose)!)).toContain('(8.1mm,-10mm)');
    expect(niceStep(7.11)).toBe(5);
    expect(niceStep(0.3)).toBe(0.25);
  });
  it('a control point of the labelled curve; a point that follows a node gives nothing', () => {
    const c = item('\\draw[->, thick]');
    const to = snapVertex(c.vertices[1]!, plus(at(c, 1), 0.5 * CM, -0.25 * CM), snapping);
    expect(applyReplacements(text, dragVertex(text, c, 1, to)!)).toContain('.. controls (1.5,1.25) and (2,1.5) .. node[above] {$q$} (B);');
    expect(dragVertex(text, c, 0, plus(at(c, 0), 10, 0))).toBeNull();
  });
  it('the outline drawn at once: the moved point and its neighbours\' segments', () => {
    const to = plus(at(m, 1), 10, 0);
    const o = predictOutline(m, movedWith(m, 1, to));
    expect(o.paths[0]).toContain(`L${Math.round(to[0] * 100) / 100} `);
  });
});

describe('a node placed by right=of A', () => {
  const b = item('\\node[draw, right=of A]');
  const h = handlesOf(text, b, nodes)[0]!;
  it('dragged along its direction: the distance written, snapped to the grid in millimetres', () => {
    const d = placedDistance(h.placed!, [8 * (72.27 / 25.4), 3], { snap: true, grid: 0.25, unitPt: CM });
    expect(applyReplacements(text, dragPlaced(text, h.placed!, d)!)).toContain('\\node[draw, right=20mm of A] (B) {B};');
    // across its direction: nothing changes
    expect(placedDistance(h.placed!, [0, 20], { snap: true, grid: 0.25, unitPt: CM })).toBeCloseTo(12 * (72.27 / 25.4), 3);
  });
});

describe('several items, and nudges', () => {
  const red = item('\\draw[red]');
  const rect = item('\\draw (0,-3) rectangle');
  const a = item('\\node[draw] (A)');
  const edge = item('\\draw (A) -- (B)');
  it('move together when every one can: the reference point lands on the grid', () => {
    expect([movable(text, red), movable(text, rect), movable(text, a), movable(text, edge)]).toEqual([true, true, true, false]);
    const delta = snapDelta(moveReference(red), [0.52 * CM, 0.1 * CM], snapping);
    const out = applyReplacements(text, moveItems(text, [red, rect], delta)!);
    expect(out).toContain('\\draw[red] (0.5,-1) -- (2.5,-1) -- (2.5,-2);');
    expect(out).toContain('\\draw (0.5,-3) rectangle (1.5,-2.5);');
    expect(moveItems(text, [red, edge], delta)).toBeNull();
  });
  it('an arrow key: the grid step in the item\'s units; with ⇧, a whole unit', () => {
    const f = moveReference(a)!.frame;
    expect(applyReplacements(text, moveItems(text, [a], nudgeDelta('ArrowRight', f, 0.25, false))!)).toContain('\\node[draw] (A) at (0.25,0) {$A$};');
    expect(applyReplacements(text, moveItems(text, [a], nudgeDelta('ArrowDown', f, 0.25, true))!)).toContain('(A) at (0,-1) {$A$}');
  });
  it('in a scope shifted 3 cm: the numbers are the scope\'s own', () => {
    const circle = item('\\draw (0,0) circle');
    expect(applyReplacements(text, moveItems(text, [circle], nudgeDelta('ArrowUp', moveReference(circle)!.frame, 0.25, false))!)).toContain('\\draw (0,0.25) circle (0.5);');
  });
});

describe('the Inspector', () => {
  const st = (starts: string): Statement => item(starts).item as Statement;
  it('reads and sets the style of the item selected', () => {
    const red = st('\\draw[red]');
    expect(styleOf(text, red).find((f) => f.field === 'color')!.value).toBe('red');
    expect(applyReplacements(text, setStyle(text, red, 'color', 'blue')!)).toContain('\\draw[blue] (0,-1)');
    expect(applyReplacements(text, setStyle(text, st('\\draw[->, thick]'), 'arrows', '<->')!)).toContain('\\draw[<->, thick] (A)');
  });
});

describe('the structure list', () => {
  it('labels and icons say what each item is', () => {
    const rows = structureRows(parsePicture(text), t);
    expect(rows.map((r) => [r.icon, r.label, r.detail])).toEqual([
      ['node', 'Node A ($A$)', 'at (0,0)'],
      ['node', 'Node B (B)', 'right of A'],
      ['edge', 'Edge A → B', 'curved, with a label'],
      ['path', 'Path, 3 points', ''],
      ['rectangle', 'Rectangle (0,-3) to (1,-2.5)', ''],
      ['loop', 'Loop \\foreach \\i', ''],
      ['edge', 'Edge A → B', ''],
      ['scope', 'Scope', 'xshift=3cm'],
      ['circle', 'Circle at (0,0)', ''],
      ['line', 'Line (0mm,-10mm) → (5mm,-10mm)', ''],
    ]);
    expect(rows.find((r) => r.icon === 'loop')!.status).toBe('shown');
  });
  it('other kinds', () => {
    const p = parsePicture(String.raw`\begin{tikzpicture}
  \fill[ink] (2,1.5) circle (2pt);
  \draw (0,0) -- (3,0) -- (1.5,2) -- cycle;
  \coordinate (m) at (1,1);
  \draw[domain=0:3] plot (\x, {sin(\x r)});
  \draw (4,0) sin (5,1) cos (6,0);
  \path (a) edge[->] (b) edge (c);
  \node {x};
  \tick{1}{$t_1$}
  \begin{pgfonlayer}{background}\end{pgfonlayer}
  \tikzset{a/.style=red}
  \draw (0,0) .. controls (1,1) .. (2,0);
\end{tikzpicture}`);
    expect(itemsOf(p).map(({ item: it }) => { const d = describeItem(p.text, it); return `${d.icon}: ${d.label}`; })).toEqual([
      'fill: Filled circle at (2,1.5)',
      'closed: Closed path, 3 points',
      'coordinate: Coordinate m',
      'plot: Plot (\\x, {sin(\\x r)})',
      'plot: Sine curve',
      'edge: Edge a → b, c',
      'node: Node (x)',
      'command: Command \\tick{1}{$t_1$}',
      'layer: Layer background',
      'definition: Definition \\tikzset',
      'curve: Curve (0,0) → (2,0)',
    ]);
  });
});
