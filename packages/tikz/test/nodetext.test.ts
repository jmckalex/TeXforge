// A node's text over several lines (docs/22 §8, "Node text width and align, as built"): the
// Inspector's Text width and Align fields (style.ts), the keys a node inherits (nodetext.ts
// `nodeTextKeys`), a text set in place with a line break (`setNodeTextBreaking`), the text width
// taken away (`clearTextWidth`); and, with a TeX tree, what TikZ does with `\\` and these keys.
import { describe, expect, it } from 'vitest';
import {
  applyReplacements, clearTextWidth, flatItems, lengthPt, lineBreaks, namedStyles, nodeSpecs, nodeTextKeys, parsePicture, print, readCapture,
  setNodeTextBreaking, setStyle, styleOf, UNIT, type CapNode, type Statement,
} from '../src/index.ts';
import { available, typesetPicture } from './typeset.ts';

const pic = (...lines: string[]): string => `\\begin{tikzpicture}\n${lines.map((l) => `  ${l}`).join('\n')}\n\\end{tikzpicture}`;
const statements = (t: string): Statement[] => flatItems(parsePicture(t).items).flatMap((x) => (x.item.kind === 'statement' ? [x.item] : []));
const node = (t: string, i = 0): Statement => statements(t).filter((s) => s.command === 'node')[i]!;
const lossless = (t: string): string => {
  expect(print(parsePicture(t))).toBe(t);
  return t;
};
const lineOf = (t: string, starts: string): string => t.split('\n').find((l) => l.trim().startsWith(starts))!.trim();

describe('the Inspector’s Text width and Align', () => {
  it('a node has both fields, after Inner sep and Min. size; a path has neither', () => {
    const t = pic('\\node[draw, text width=3cm, align=center] (a) at (0,0) {A};', '\\draw (0,0) -- (1,0);');
    const fields = styleOf(t, node(t)).map((f) => f.field);
    expect(fields.slice(-4)).toEqual(['innerSep', 'minSize', 'textWidth', 'align']);
    expect(styleOf(t, node(t)).filter((f) => f.field === 'textWidth' || f.field === 'align').map((f) => f.value)).toEqual(['3cm', 'center']);
    expect(styleOf(t, statements(t)[1]!).map((f) => f.field)).not.toContain('textWidth');
  });
  it('writes text width=… and align=…, in place or at the end; the default takes the key away', () => {
    const t = pic('\\node[draw] (a) at (0,0) {A};');
    const w = lossless(applyReplacements(t, setStyle(t, node(t), 'textWidth', '3cm')!));
    expect(lineOf(w, '\\node')).toBe('\\node[draw, text width=3cm] (a) at (0,0) {A};');
    const a = lossless(applyReplacements(w, setStyle(w, node(w), 'align', 'center')!));
    expect(lineOf(a, '\\node')).toBe('\\node[draw, text width=3cm, align=center] (a) at (0,0) {A};');
    const b = applyReplacements(a, setStyle(a, node(a), 'textWidth', '2.5cm')!);
    expect(lineOf(b, '\\node')).toBe('\\node[draw, text width=2.5cm, align=center] (a) at (0,0) {A};');
    const c = applyReplacements(b, setStyle(b, node(b), 'align', null)!);
    expect(lineOf(c, '\\node')).toBe('\\node[draw, text width=2.5cm] (a) at (0,0) {A};');
    const bare = pic('\\node (a) at (0,0) {A};');
    expect(lineOf(applyReplacements(bare, setStyle(bare, node(bare), 'align', 'right')!), '\\node')).toBe('\\node[align=right] (a) at (0,0) {A};');
  });
  it('takes a length or a part of the line’s width; not a bare number or another word', () => {
    const t = pic('\\node[draw] (a) at (0,0) {A};');
    for (const v of ['3cm', '25mm', '4.5em', '120pt', '0.4\\linewidth', '\\textwidth']) expect(setStyle(t, node(t), 'textWidth', v)).not.toBeNull();
    for (const v of ['3', 'wide', '3 cm wide', '{3cm}']) expect(setStyle(t, node(t), 'textWidth', v)).toBeNull();
    for (const v of ['left', 'center', 'right', 'justify']) expect(setStyle(t, node(t), 'align', v)).not.toBeNull();
    for (const v of ['middle', 'centre', 'none']) expect(setStyle(t, node(t), 'align', v)).toBeNull();
  });
  it('a named style’s Text width and Align are read like its other fields', () => {
    const t = pic('\\node[note] (a) at (0,0) {A};');
    const styles = namedStyles(parsePicture(t), '\\tikzset{note/.style={draw, text width=4cm, align=left}}');
    expect(styles.find((s) => s.name === 'note')!.sets.filter((x) => x.field === 'textWidth' || x.field === 'align')).toEqual([
      { field: 'textWidth', value: '4cm' },
      { field: 'align', value: 'left' },
    ]);
  });
});

describe('the keys a node inherits', () => {
  const keys = (t: string, pre = '', i = 0) => {
    const p = parsePicture(t);
    const st = node(t, i);
    return nodeTextKeys(t, p, st, namedStyles(p, pre, { at: st.span.from }));
  };
  it('its own first; else a style named in its options, every node, a scope’s, the picture’s', () => {
    expect(keys(pic('\\node[text width=3cm] (a) {A};')).textWidth).toEqual({ value: '3cm', own: true, from: 'its own options' });
    expect(keys(pic('\\node[note] (a) {A};'), '\\tikzset{note/.style={text width=4cm}}').textWidth).toEqual({ value: '4cm', own: false, from: 'style note' });
    expect(keys('\\begin{tikzpicture}[text width=2cm]\n  \\node (a) {A};\n\\end{tikzpicture}').textWidth).toEqual({ value: '2cm', own: false, from: 'the picture' });
    expect(keys('\\begin{tikzpicture}\n  \\begin{scope}[align=right]\n    \\node (a) {A};\n  \\end{scope}\n\\end{tikzpicture}').align).toEqual({ value: 'right', own: false, from: 'a scope' });
    expect(keys('\\begin{tikzpicture}[every node/.style={align=center}]\n  \\node (a) {A};\n\\end{tikzpicture}').align).toEqual({ value: 'center', own: false, from: 'every node' });
    expect(keys('\\begin{tikzpicture}[nodes={text width={2.5cm}}]\n  \\node (a) {A};\n\\end{tikzpicture}').textWidth).toEqual({ value: '2.5cm', own: false, from: 'the picture' });
    expect(keys(pic('\\node (a) {A};')).textWidth).toBeNull();
  });
  it('in TeX’s order: every node after the picture’s keys, the node’s own last; a style nested in a style', () => {
    const t = '\\begin{tikzpicture}[text width=2cm, every node/.style={text width=3cm}]\n  \\node (a) {A};\n  \\node[text width=1cm] (b) {B};\n\\end{tikzpicture}';
    expect(keys(t).textWidth?.value).toBe('3cm');
    expect(keys(t, '', 1).textWidth).toEqual({ value: '1cm', own: true, from: 'its own options' });
    expect(keys(pic('\\node[box] (a) {A};'), '\\tikzset{wide/.style={text width=5cm}, box/.style={draw, wide}}').textWidth).toEqual({ value: '5cm', own: false, from: 'style wide' });
  });
  it('minimum size is both minimums, inner sep both seps, whichever comes last', () => {
    const k = keys(pic('\\node[minimum size=2cm, minimum width=3cm, inner sep=1pt, inner ysep=4pt] (a) {A};'));
    expect([k.minWidth?.value, k.minHeight?.value, k.innerXsep?.value, k.innerYsep?.value]).toEqual(['3cm', '2cm', '1pt', '4pt']);
  });
  it('a node on a path takes the path’s options before it', () => {
    const t = pic('\\draw[align=left] (0,0) -- node {a} (1,0);');
    const p = parsePicture(t);
    const st = statements(t)[0]!;
    expect(nodeTextKeys(t, p, st, [], nodeSpecs(st)[0]!).align).toEqual({ value: 'left', own: false, from: 'the path' });
  });
});

describe('a line break typed in place', () => {
  const typed = (t: string, value: string, pre = '', i = 0) => {
    const p = parsePicture(t);
    const st = node(t, i);
    const r = setNodeTextBreaking(t, p, st, nodeSpecs(st)[0]!, value, namedStyles(p, pre, { at: st.span.from }));
    return { line: lineOf(lossless(applyReplacements(t, r.reps)), '\\node'), aligned: r.aligned };
  };
  it('counts \\\\ as TeX reads it', () => {
    expect([lineBreaks('a\\\\b'), lineBreaks('a\\\\[2pt]b\\\\c'), lineBreaks('50\\%'), lineBreaks('\\\\\\\\'), lineBreaks('\\textbf{x}')]).toEqual([1, 2, 0, 2, 0]);
  });
  it('with neither align nor text width: align=center in the same change', () => {
    expect(typed(pic('\\node[draw] (a) at (0,0) {One};'), 'One\\\\two')).toEqual({ line: '\\node[draw, align=center] (a) at (0,0) {One\\\\two};', aligned: true });
    expect(typed(pic('\\node (a) at (0,0) {One};'), 'One\\\\two').line).toBe('\\node[align=center] (a) at (0,0) {One\\\\two};');
    // align=none breaks nothing either
    expect(typed(pic('\\node[align=none] (a) {One};'), 'One\\\\two').line).toBe('\\node[align=center] (a) {One\\\\two};');
  });
  it('not when one is in force, nor when the text has no new break', () => {
    expect(typed(pic('\\node[text width=2cm] (a) {One};'), 'One\\\\two')).toEqual({ line: '\\node[text width=2cm] (a) {One\\\\two};', aligned: false });
    expect(typed(pic('\\node[align=left] (a) {One};'), 'One\\\\two').aligned).toBe(false);
    expect(typed(pic('\\node[note] (a) {One};'), 'One\\\\two', '\\tikzset{note/.style={text width=3cm}}').aligned).toBe(false);
    expect(typed('\\begin{tikzpicture}[align=right]\n  \\node (a) {One};\n\\end{tikzpicture}', 'One\\\\two').aligned).toBe(false);
    expect(typed(pic('\\node (a) {One\\\\two};'), 'One\\\\three').aligned).toBe(false);
    expect(typed(pic('\\node (a) {One};'), 'Two')).toEqual({ line: '\\node (a) {Two};', aligned: false });
  });
  it('a label on a path gets it in its own options', () => {
    const t = pic('\\draw (0,0) -- node[above] {a} (1,0);');
    const p = parsePicture(t);
    const st = statements(t)[0]!;
    const r = setNodeTextBreaking(t, p, st, nodeSpecs(st)[0]!, 'a\\\\b');
    expect(lineOf(applyReplacements(t, r.reps), '\\draw')).toBe('\\draw (0,0) -- node[above, align=center] {a\\\\b} (1,0);');
  });
});

describe('the text width taken away', () => {
  const cleared = (t: string, pre = '') => {
    const p = parsePicture(t);
    const st = node(t);
    return clearTextWidth(t, p, st, namedStyles(p, pre, { at: st.span.from }));
  };
  it('the key goes; with \\\\ in its text and no align, it becomes align=left', () => {
    const t = pic('\\node[draw, text width=3cm] (a) {A long text};');
    const r = cleared(t);
    expect('reps' in r && lineOf(applyReplacements(t, r.reps), '\\node')).toBe('\\node[draw] (a) {A long text};');
    const u = pic('\\node[draw, text width=3cm] (a) {One\\\\two};');
    const s = cleared(u);
    expect('reps' in s && [lineOf(applyReplacements(u, s.reps), '\\node'), s.aligned]).toEqual(['\\node[draw, align=left] (a) {One\\\\two};', true]);
    const v = pic('\\node[draw, text width=3cm, align=center] (a) {One\\\\two};');
    const q = cleared(v);
    expect('reps' in q && lineOf(applyReplacements(v, q.reps), '\\node')).toBe('\\node[draw, align=center] (a) {One\\\\two};');
  });
  it('says why when it has none of its own', () => {
    expect(cleared(pic('\\node[draw] (a) {A};'))).toEqual({ why: 'It has no text width' });
    expect(cleared(pic('\\node[note] (a) {A};'), '\\tikzset{note/.style={text width=4cm}}')).toEqual({ why: 'Its text width (4cm) comes from style note: it has none of its own to take away' });
  });
});

describe('lengths', () => {
  it('in pt, em at the font’s em', () => {
    expect(lengthPt('3cm')).toBeCloseTo(3 * UNIT.cm!, 6);
    expect(lengthPt(' 2.5 mm ')).toBeCloseTo(2.5 * UNIT.mm!, 6);
    expect(lengthPt('.3333em')).toBeCloseTo(3.333, 3);
    expect(lengthPt('1em', 12)).toBe(12);
    expect(lengthPt('\\linewidth')).toBeNull();
    expect(lengthPt('2cm+1pt')).toBeNull();
  });
});

// ---------------------------------------------------------------- what TikZ does, typeset

const paperOf = (p: string): string => `\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{shapes.geometric}\n\\begin{document}\n${p}\n\\end{document}\n`;
async function nodesOf(p: string): Promise<Map<string, CapNode>> {
  const paper = paperOf(p);
  const from = paper.indexOf(p);
  const r = await typesetPicture(paper, { from, to: from + p.length });
  expect(r.errors).toEqual([]);
  const out = new Map<string, CapNode>();
  for (const seg of readCapture(r.capture).segments) for (const st of seg.statements) for (const n of st.nodes) out.set(n.name, n);
  return out;
}
const across = (n: CapNode): number => n.anchors.east![0] - n.anchors.west![0];
const down = (n: CapNode): number => n.anchors.north![1] - n.anchors.south![1];

describe.skipIf(!available())('what TikZ does with \\\\, text width and align (typeset)', () => {
  it('text width: the text’s box is that wide; the box wider by twice the inner sep and the line width; lines wrap', async () => {
    const n = await nodesOf(pic(
      '\\node[draw] (a) at (0,0) {Alpha beta gamma delta epsilon};',
      '\\node[draw, text width=2cm] (b) at (0,-2) {Alpha beta gamma delta epsilon};',
      '\\node[draw, text width=2cm, inner sep=0pt, line width=2pt] (c) at (0,-4) {Alpha beta};',
    ));
    const [a, b, c] = ['a', 'b', 'c'].map((x) => n.get(x)!);
    expect(b!.text.wd).toBeCloseTo(2 * UNIT.cm!, 2);
    expect(across(b!)).toBeCloseTo(2 * UNIT.cm! + 2 * 3.33333 + 0.4, 1);
    expect(across(c!)).toBeCloseTo(2 * UNIT.cm! + 0 + 2, 1);
    expect(across(b!)).toBeLessThan(across(a!));
    expect(down(b!)).toBeGreaterThan(2 * down(a!));
  });
  it('\\\\ with neither align nor text width breaks nothing: the words either side run together, on one line', async () => {
    const n = await nodesOf(pic('\\node (a) at (0,0) {Alpha\\\\ beta};', '\\node (b) at (0,-1) {Alphabeta};', '\\node[align=none] (c) at (0,-2) {Alpha\\\\beta};'));
    const [a, b, c] = ['a', 'b', 'c'].map((x) => n.get(x)!);
    expect(a!.text.wd).toBeCloseTo(b!.text.wd, 3);
    expect(c!.text.wd).toBeCloseTo(b!.text.wd, 3);
    expect(a!.text.ht + a!.text.dp).toBeCloseTo(b!.text.ht + b!.text.dp, 3);
  });
  it('align without text width: \\\\ breaks the line, the node as wide as its widest line', async () => {
    const n = await nodesOf(pic('\\node[align=center] (a) at (0,0) {Alpha\\\\be};', '\\node (b) at (0,-1) {Alpha};', '\\node (c) at (0,-2) {be};'));
    const [a, b, c] = ['a', 'b', 'c'].map((x) => n.get(x)!);
    expect(a!.text.wd).toBeCloseTo(b!.text.wd, 3);
    expect(a!.text.ht + a!.text.dp).toBeGreaterThan(b!.text.ht + b!.text.dp + c!.text.ht);
  });
  it('the line break typed in place (align=center added) typesets as two lines', async () => {
    const t = pic('\\node[draw] (a) at (0,0) {One};');
    const p = parsePicture(t);
    const st = node(t);
    const after = applyReplacements(t, setNodeTextBreaking(t, p, st, nodeSpecs(st)[0]!, 'One\\\\two').reps);
    const one = (await nodesOf(t)).get('a')!;
    const two = (await nodesOf(after)).get('a')!;
    expect(down(two)).toBeGreaterThan(down(one) + 8);
  });
  it('a minimum width larger keeps the box; a circle, an ellipse and a diamond grow round a text width', async () => {
    const n = await nodesOf(pic(
      '\\node[draw, minimum width=4cm, text width=2cm] (a) at (0,0) {Alpha beta};',
      '\\node[draw, circle, text width=2cm] (b) at (0,-3) {Alpha beta};',
      '\\node[draw, ellipse, text width=2cm] (c) at (0,-6) {Alpha beta};',
      '\\node[draw, diamond, text width=2cm] (d) at (0,-9) {Alpha beta};',
    ));
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((x) => n.get(x)!);
    expect(across(a!)).toBeCloseTo(4 * UNIT.cm! + 0.4, 1);
    expect(a!.text.wd).toBeCloseTo(2 * UNIT.cm!, 2);
    // the ellipse: √2 times the text's box and its inner sep
    expect(across(c!) - 0.4).toBeCloseTo(Math.SQRT2 * (2 * UNIT.cm! + 2 * 3.33333), 0);
    // the circle and the diamond round the text box's corners: wider than it by more than the inner sep
    for (const x of [b!, d!]) expect(across(x)).toBeGreaterThan(2 * UNIT.cm! + 2 * 3.33333 + 0.4);
  });
});
