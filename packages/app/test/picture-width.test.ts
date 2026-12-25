/**
 * A selected node's side handles (src/picture/width-hands.ts; docs/22 §8, "Node text width and
 * align, as built"): which nodes have them and why not, what a drag writes, and, on pictures
 * typeset by TeXforge's own pdfTeX (packages/tikz/test/typeset.ts; needs MPTIKZ_DIR, else those are
 * skipped), that TeX then puts the dragged side where the window drew it.
 */

import { describe, expect, it } from 'vitest';
import { applyReplacements, namedStyles, nodeTextKeys, parsePicture, UNIT, type Item, type ItemMatch, type Statement } from '@texforge/tikz';
import { available, typesetPicture } from '../../tikz/test/typeset.ts';
import { matchesFor, typesetOf, type Typeset } from '../src/picture/model.ts';
import { dragWidth, outlineFor, textWidthFor, widthHandles, widthTarget, type WidthTarget } from '../src/picture/width-hands.ts';

const CM = UNIT.cm!;

describe('the width a side handle sets', () => {
  const target = (o: Partial<WidthTarget> = {}): WidthTarget => {
    const t = '\\begin{tikzpicture}\n  \\node[draw] (a) at (0,0) {A};\n\\end{tikzpicture}';
    const st = parsePicture(t).items[0] as Statement;
    return { st, label: 'a', west: -20, east: 20, y: 0, south: -8, north: 8, fixed: 0.5, fixedX: 0, anchor: 'center', outer: 0.2, shape: 'rectangle', model: { kind: 'linear', k: 1, c: 6.667 }, minWidth: null, minText: null, textWidth: null, ...o };
  };
  const text = '\\begin{tikzpicture}\n  \\node[draw] (a) at (0,0) {A};\n\\end{tikzpicture}';
  it('the outline’s width and the text width are each other’s inverse, for each model', () => {
    for (const m of [{ kind: 'linear', k: 1, c: 6.667 }, { kind: 'linear', k: Math.SQRT2, c: 9.43 }, { kind: 'circle', s: 3.333, b: 7.78 }] as const) {
      for (const tw of [10, 56.9, 120]) expect(textWidthFor(m, outlineFor(m, tw))).toBeCloseTo(tw, 6);
    }
  });
  it('a centred node grows both ways: the east side at the pointer, in the grid’s steps of the picture’s unit', () => {
    const r = dragWidth(text, target(), 'east', 1.5 * CM, { snap: true, grid: 0.25, unitPt: CM, unit: 'cm' });
    // the box 3cm across its anchors: the text 3cm less the inner sep and the line
    expect(r.written).toBe('2.75cm');
    expect(applyReplacements(text, r.reps!)).toContain('\\node[draw, text width=2.75cm] (a)');
    expect((r.east + r.west) / 2).toBeCloseTo(0, 6);
    expect(r.words).toBe('a: text width 2.75cm');
    // ⌥: free, to 0.3 pt (two decimals of a centimetre)
    expect(dragWidth(text, target(), 'east', 1.5 * CM, { snap: false, grid: 0.25, unitPt: CM, unit: 'cm' }).written).toBe('2.75cm');
    expect(dragWidth(text, target(), 'east', 1.53 * CM, { snap: false, grid: 0, unitPt: CM, unit: 'cm' }).written).toBe('2.81cm');
    // millimetres in a picture written in them; never less than a step
    expect(dragWidth(text, target(), 'east', 1.5 * CM, { snap: true, grid: 0.25, unitPt: CM, unit: 'mm' }).written).toBe('27.5mm');
    expect(dragWidth(text, target(), 'west', 3, { snap: true, grid: 0.25, unitPt: CM, unit: 'cm' }).written).toBe('0.25cm');
  });
  it('the side it is placed by stays put: that handle is fixed, the other grows the box alone', () => {
    const t = target({ fixed: 0, fixedX: -20, anchor: 'west' });
    expect(widthHandles(t).map((h) => [h.side, h.draggable])).toEqual([['west', false], ['east', true]]);
    expect(widthHandles(t)[0]!.why).toBe('It is placed by its west (anchor=west), which stays put: drag the right handle');
    const r = dragWidth(text, t, 'east', -20 + 2 * CM + 0.4 + 6.667, { snap: true, grid: 0.25, unitPt: CM, unit: 'cm' });
    expect([r.written, r.west]).toEqual(['2cm', -20]);
  });
  it('stops at the minimum width, and says what a narrower text width would do', () => {
    const t = target({ minWidth: 4 * CM, minText: '4cm' });
    const r = dragWidth(text, t, 'east', 0.5 * CM, { snap: true, grid: 0.25, unitPt: CM, unit: 'cm' });
    expect(r.stopped).toBe(true);
    // the narrowest text width at which the box is still wider than its minimum: 4cm less the inner sep, in steps
    expect(r.written).toBe('4cm');
    expect(r.words).toBe('Its minimum width (4cm) keeps the box 4cm wide: the text width stops at 4cm. Narrower, its text would wrap inside a box that stays as wide');
    expect(r.outline).toBeGreaterThanOrEqual(4 * CM);
  });
});

// ---------------------------------------------------------------- typeset

const engine = available();
const paperOf = (pic: string): string => `\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{shapes.geometric}\n\\begin{document}\n${pic}\n\\end{document}\n`;

async function typeset(pic: string): Promise<Typeset> {
  const paper = paperOf(pic);
  const from = paper.indexOf(pic);
  const r = await typesetPicture(paper, { from, to: from + pic.length });
  expect(r.errors).toEqual([]);
  return typesetOf(pic, new TextEncoder().encode(r.capture), [0, 0, 200, 200]);
}

/** The node statement whose text starts so, in the window's own parse, with its match and target. */
function targetIn(t: Typeset, starts: string): { st: Statement; m: ItemMatch; target: ReturnType<typeof widthTarget> } {
  const pic = parsePicture(t.text);
  for (const [item, m] of matchesFor(pic, t)) {
    if (!t.text.slice(item.span.from, item.span.to).startsWith(starts)) continue;
    const st = item as Item as Statement;
    return { st, m, target: widthTarget(t.text, st, m, nodeTextKeys(t.text, pic, st, namedStyles(pic, '', { at: st.span.from }))) };
  }
  throw new Error(starts);
}

/** A side dragged by `dx` pt, written, typeset again: where TeX put that side against where the window drew it. */
async function dragged(pic: string, starts: string, side: 'west' | 'east', dx: number, name: string): Promise<{ written: string; drawn: number; typeset: number; text: string }> {
  const t = await typeset(pic);
  const { target } = targetIn(t, starts);
  if (!target || 'why' in target) throw new Error(target ? target.why : 'no target');
  const r = dragWidth(t.text, target, side, (side === 'east' ? target.east : target.west) + dx, { snap: false, grid: 0, unitPt: CM, unit: 'cm' });
  const text = applyReplacements(t.text, r.reps!);
  const after = await typeset(text);
  const n = [...matchesFor(parsePicture(text), after).values()].flatMap((m) => m.nodeMatches).find((x) => x.cap.name === name)!.cap;
  return { written: r.written, drawn: side === 'east' ? r.east : r.west, typeset: n.anchors[side]![0], text };
}

describe.skipIf(!engine)('side handles on typeset nodes', () => {
  it('a rectangle: the dragged side lands where it was drawn (inner sep and line width measured)', async () => {
    const r = await dragged('\\begin{tikzpicture}\n  \\node[draw, line width=1pt, inner sep=5pt] (a) at (0,0) {Alpha beta gamma delta};\n\\end{tikzpicture}', '\\node', 'east', -20, 'a');
    expect(r.text).toContain(`text width=${r.written}]`);
    expect(Math.abs(r.typeset - r.drawn)).toBeLessThan(0.3);
  });
  it('an inner sep from every node, and a node placed by its west side: the east side lands, the west stays', async () => {
    const pic = '\\begin{tikzpicture}[every node/.style={inner sep=6pt}]\n  \\node[draw, anchor=west] (a) at (0,0) {Alpha beta gamma};\n\\end{tikzpicture}';
    const t = await typeset(pic);
    const { target } = targetIn(t, '\\node');
    if (!target || 'why' in target) throw new Error('no target');
    expect(widthHandles(target).map((h) => h.draggable)).toEqual([false, true]);
    const r = await dragged(pic, '\\node', 'east', 30, 'a');
    expect(Math.abs(r.typeset - r.drawn)).toBeLessThan(0.3);
  });
  it('an ellipse and a circle (one line of text): the side lands where it was drawn', async () => {
    const e = await dragged('\\begin{tikzpicture}\n  \\node[draw, ellipse] (a) at (0,0) {Round};\n\\end{tikzpicture}', '\\node', 'east', 15, 'a');
    expect(Math.abs(e.typeset - e.drawn)).toBeLessThan(0.3);
    const c = await dragged('\\begin{tikzpicture}\n  \\node[draw, circle] (a) at (0,0) {Round};\n\\end{tikzpicture}', '\\node', 'west', -15, 'a');
    expect(Math.abs(c.typeset - c.drawn)).toBeLessThan(1);
  });
  it('refused, with the reason: turned, a star, a minimum width TeX computes', async () => {
    const t = await typeset(
      '\\begin{tikzpicture}\n  \\node[draw, rotate=30] (a) at (0,0) {A};\n  \\node[draw, star] (b) at (2,0) {B};\n  \\node[draw, minimum width=\\linewidth] (c) at (4,0) {C};\n  \\node[draw, diamond] (d) at (6,0) {D};\n\\end{tikzpicture}',
    );
    const why = (starts: string): string | null => {
      const x = targetIn(t, starts).target;
      return x && 'why' in x ? x.why : null;
    };
    expect(why('\\node[draw, rotate')).toMatch(/^It is turned or scaled/);
    expect(why('\\node[draw, star')).toMatch(/^A star grows round its text/);
    expect(why('\\node[draw, minimum')).toMatch(/^Its minimum size \(\\linewidth, from its own options\) is not a length/);
    expect(why('\\node[draw, diamond')).toBeNull();
  });
});
