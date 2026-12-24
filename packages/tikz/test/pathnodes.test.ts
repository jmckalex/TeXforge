// Labels on paths (pathnodes.ts): the nodes a path carries on its segments, read as TikZ places them
// (inside an operation: midway unless they say; after a segment's end: at the point unless a place key
// puts them on the segment), and their edits: text, place, side, sloped, text colour and fill, removed,
// added. Every result parses back to itself and keeps its labels. With a TeX tree, each edit is
// typeset: the statement stays editable and the label lands where the keys say.
import { describe, expect, it } from 'vitest';
import {
  addPathLabel, applyReplacements, flatItems, matchPicture, parsePicture, pathLabels, pathLabelTextProblem, labelSegments, print, readCapture, removePathLabel, setPathLabelColour, setPathLabelPlace, setPathLabelSide,
  setPathLabelSloped, setPathLabelText,
} from '../src/index.ts';
import type { ItemMatch, Picture, Pt, Replacement, Statement } from '../src/index.ts';
import { available, typesetPicture } from './typeset.ts';

const pic = (body: string, options = ''): Picture => parsePicture(`\\begin{tikzpicture}${options}\n  \\node (a) at (0,0) {A};\n  \\node (b) at (4,0) {B};\n  ${body}\n\\end{tikzpicture}`);
const last = (p: Picture): Statement => {
  const it = flatItems(p.items).map((x) => x.item).filter((x) => x.kind === 'statement').pop();
  if (!it || it.kind !== 'statement') throw new Error('no statement');
  return it;
};
const body = (p: Picture): string => p.text.slice(last(p).span.from, last(p).span.to);
/** The edit made, the text parsed back to itself; the statement's text after it. */
function edit(p: Picture, reps: Replacement[] | null | { why: string }): Picture {
  expect(reps).not.toBeNull();
  expect(Array.isArray(reps)).toBe(true);
  const t = applyReplacements(p.text, reps as Replacement[]);
  const q = parsePicture(t);
  expect(print(q)).toBe(t);
  expect(last(q).whole).toBe(true);
  return q;
}
const labels = (p: Picture) => pathLabels(p.text, p, last(p));
const one = (p: Picture, i = 0) => labels(p)[i]!;

describe('the segments of a path', () => {
  it('each operation with its ends in words; an edge leaves the point where it was', () => {
    const p = pic('\\draw (a) -- (1,1) .. controls (2,2) .. (b) to[bend left] (a) edge (b) -| (3,3) -- cycle;');
    const segs = labelSegments(p.text, last(p));
    expect(segs.map((s) => [s.kind, s.from, s.to])).toEqual([
      ['line', '(a)', '(1,1)'],
      ['curve', '(1,1)', '(b)'],
      ['to', '(b)', '(a)'],
      ['edge', '(a)', '(b)'],
      ['line', '(a)', '(3,3)'],
      ['line', '(3,3)', 'cycle'],
    ]);
    // a node's edges start at it
    const q = parsePicture('\\begin{tikzpicture}\n  \\node (c) at (0,0) {C} edge (1,0) edge (0,1);\n\\end{tikzpicture}');
    expect(labelSegments(q.text, last(q)).map((s) => `${s.from} → ${s.to}`)).toEqual(['(c) → (1,0)', '(c) → (0,1)']);
    // after a node on the path, an edge starts at that node (TikZ's last node), a line at the point
    const r = pic('\\draw (a) -- (b) node (n) {x} edge (1,1) -- (2,2) -- node {y} (3,3) edge (a);');
    expect(labelSegments(r.text, last(r)).map((s) => `${s.from} → ${s.to}`)).toEqual(['(a) → (b)', '(n) → (1,1)', '(b) → (2,2)', '(2,2) → (3,3)', '“y” → (a)']);
  });
});

describe('labels read as TikZ places them', () => {
  it('inside an operation: midway unless it says; after a point: at it unless a place key says', () => {
    const p = pic("\\draw (a) -- node[above] {x} (b) node[pos=.3, below] {y} node[right] {z} (1,1) node {w};");
    const ls = labels(p);
    // `w` follows a coordinate that is not a segment's end: not a label; nor a node after a to-path
    // or an edge (TikZ keeps their segments to themselves: a place key does not reach them)
    const q = pic('\\draw (a) to[bend left] (b) node[pos=.3] {r} edge (a) node[pos=.3] {e};');
    expect(labels(q)).toEqual([]);
    expect(ls.map((l) => [l.text, l.segment, l.inside, l.pos, l.placeKey, l.side])).toEqual([
      ['x', 0, true, 0.5, null, 'above'],
      ['y', 0, false, 0.3, 'pos=.3', 'below'],
      ['z', 0, false, null, null, 'right'],
    ]);
  });
  it('to, edge and curve; the place words; auto, swap, its shorthand, sloped; distances', () => {
    const p = pic("\\draw (a) to[bend left] node[auto, near start] {f} (b) edge node['] {g} (a) .. controls (2,2) .. node[sloped, at end, auto=right] {h} (b) -- node[above=2pt, very near end] {k} (a);");
    expect(labels(p).map((l) => [l.text, labelSegments(p.text, last(p))[l.segment]!.kind, l.pos, l.side, l.sloped, l.distance])).toEqual([
      ['f', 'to', 0.25, 'auto', false, null],
      // `'` alone turns the side over but does not turn auto on
      ['g', 'edge', 0.5, 'on', false, null],
      ['h', 'curve', 1, 'swap', true, null],
      ['k', 'line', 0.875, 'above', false, '2pt'],
    ]);
  });
  it('the options around a label: the picture’s auto, a scope’s swap, a to-path’s', () => {
    const p = pic("\\draw (a) -- node {x} (b) to[swap] node {y} (a) -- node[anchor=center] {z} (b) -- node[above left] {w} (a);", '[auto]');
    expect(labels(p).map((l) => [l.side, l.sideText])).toEqual([
      ['auto', 'auto'],
      ['swap', 'auto, swapped'],
      ['on', 'anchor=center'],
      [null, 'above left'],
    ]);
  });
  it('a label’s text colour and fill', () => {
    const p = pic('\\draw (a) -- node[text=red!60, fill=white] {x} (b);');
    expect([one(p).textColour, one(p).fill]).toEqual(['red!60', 'white']);
  });
});

describe('a label’s edits', () => {
  const base = pic('\\draw[->] (a) -- node[auto] {$f$} (b);');
  it('text: replaced; text that would break TeX refused, with the reason', () => {
    expect(body(edit(base, setPathLabelText(base.text, base, last(base), 0, '$g\\circ f$')))).toBe('\\draw[->] (a) -- node[auto] {$g\\circ f$} (b);');
    expect(setPathLabelText(base.text, base, last(base), 0, '{x')).toBeNull();
    expect(pathLabelTextProblem('{x')).toMatch(/opening brace/);
    expect(pathLabelTextProblem('x}')).toMatch(/closing brace/);
    expect(pathLabelTextProblem('50%')).toMatch(/%/);
    expect(pathLabelTextProblem('a\\')).toMatch(/backslash/);
    expect(pathLabelTextProblem('50\\% {a}')).toBeNull();
  });
  it('place: words and pos replacing what is written; midway inside is TikZ’s own', () => {
    const near = edit(base, setPathLabelPlace(base.text, base, last(base), 0, 'near start'));
    expect(body(near)).toBe('\\draw[->] (a) -- node[auto, near start] {$f$} (b);');
    const pos = edit(near, setPathLabelPlace(near.text, near, last(near), 0, 0.3));
    expect(body(pos)).toBe('\\draw[->] (a) -- node[auto, pos=0.3] {$f$} (b);');
    expect(one(pos).pos).toBe(0.3);
    const mid = edit(pos, setPathLabelPlace(pos.text, pos, last(pos), 0, 'midway'));
    expect(body(mid)).toBe(body(base));
    expect(setPathLabelPlace(base.text, base, last(base), 0, 1.5)).toBeNull();
    expect(setPathLabelPlace(base.text, base, last(base), 0, 'nowhere')).toBeNull();
    // after a point: midway is written; null puts it back at the point
    const after = pic('\\draw (a) -- (b) node[below] {x};');
    const m = edit(after, setPathLabelPlace(after.text, after, last(after), 0, 'midway'));
    expect(body(m)).toBe('\\draw (a) -- (b) node[below, midway] {x};');
    expect(body(edit(m, setPathLabelPlace(m.text, m, last(m), 0, null)))).toBe(body(after));
  });
  it('side: each choice replaces the side keys written; a distance kept among above, below, left, right', () => {
    const steps: Array<[Parameters<typeof setPathLabelSide>[4], string]> = [
      ['swap', 'node[auto, swap]'],
      ['above', 'node[above]'],
      ['below', 'node[below]'],
      ['on', 'node'],
      ['auto', 'node[auto]'],
    ];
    let p = base;
    for (const [side, want] of steps) {
      p = edit(p, setPathLabelSide(p.text, p, last(p), 0, side));
      expect(body(p)).toBe(`\\draw[->] (a) -- ${want} {$f$} (b);`);
      expect(one(p).side).toBe(side);
    }
    const d = pic('\\draw (a) -- node[above=2pt, red] {x} (b);');
    expect(body(edit(d, setPathLabelSide(d.text, d, last(d), 0, 'left')))).toBe('\\draw (a) -- node[red, left=2pt] {x} (b);');
    // the shorthand kept when turning a label over again
    const q = pic("\\draw (a) -- node[auto, '] {x} (b);");
    const back = edit(q, setPathLabelSide(q.text, q, last(q), 0, 'auto'));
    expect(body(back)).toBe('\\draw (a) -- node[auto] {x} (b);');
    expect(body(edit(q, setPathLabelSide(q.text, q, last(q), 0, 'below')))).toBe('\\draw (a) -- node[below] {x} (b);');
  });
  it('side where the picture sets auto: only what it does not give is written', () => {
    const p = pic('\\draw (a) -- node {x} (b);', '[auto]');
    const sw = edit(p, setPathLabelSide(p.text, p, last(p), 0, 'swap'));
    expect(body(sw)).toBe('\\draw (a) -- node[swap] {x} (b);');
    const on = edit(sw, setPathLabelSide(sw.text, sw, last(sw), 0, 'on'));
    expect(body(on)).toBe('\\draw (a) -- node[auto=false] {x} (b);');
    expect(one(on).side).toBe('on');
    expect(body(edit(on, setPathLabelSide(on.text, on, last(on), 0, 'auto')))).toBe(body(p));
  });
  it('sloped, text colour and fill; the keys taken out again leave the label as it was', () => {
    const s = edit(base, setPathLabelSloped(base.text, base, last(base), 0, true));
    expect(body(s)).toBe('\\draw[->] (a) -- node[auto, sloped] {$f$} (b);');
    const c = edit(s, setPathLabelColour(s.text, s, last(s), 0, 'text', 'blue!70'));
    const f = edit(c, setPathLabelColour(c.text, c, last(c), 0, 'fill', 'white'));
    expect(body(f)).toBe('\\draw[->] (a) -- node[auto, sloped, text=blue!70, fill=white] {$f$} (b);');
    expect([one(f).sloped, one(f).textColour, one(f).fill]).toEqual([true, 'blue!70', 'white']);
    let p = f;
    p = edit(p, setPathLabelColour(p.text, p, last(p), 0, 'fill', null));
    p = edit(p, setPathLabelColour(p.text, p, last(p), 0, 'text', null));
    p = edit(p, setPathLabelSloped(p.text, p, last(p), 0, false));
    expect(body(p)).toBe(body(base));
    expect(setPathLabelColour(base.text, base, last(base), 0, 'text', 'red;')).toBeNull();
  });
  it('a label with no options gets a list after the word node; one with a second list keeps both', () => {
    const p = pic('\\draw (a) -- node {x} (b);');
    expect(body(edit(p, setPathLabelSloped(p.text, p, last(p), 0, true)))).toBe('\\draw (a) -- node[sloped] {x} (b);');
    const q = pic('\\draw (a) -- node[red] (l) [above] {x} (b);');
    expect(body(edit(q, setPathLabelSide(q.text, q, last(q), 0, 'auto')))).toBe('\\draw (a) -- node[red, auto] (l) {x} (b);');
  });
  it('removed with its blank; refused when its name is used', () => {
    expect(body(edit(base, removePathLabel(base.text, base, last(base), 0)))).toBe('\\draw[->] (a) -- (b);');
    const after = pic('\\draw (a) -- (b) node[pos=.3] {x};');
    expect(body(edit(after, removePathLabel(after.text, after, last(after), 0)))).toBe('\\draw (a) -- (b);');
    const named = pic('\\draw (a) -- node (m) {x} (b);\n  \\draw (m) -- (2,2);');
    const st = flatItems(named.items).map((x) => x.item).filter((x): x is Statement => x.kind === 'statement')[2]!;
    expect(removePathLabel(named.text, named, st, 0)).toEqual({ why: 'its name (m) is used elsewhere in the picture' });
  });
  it('added on each kind of segment: node[auto] before its target, after the labels there', () => {
    const p = pic('\\draw (a) -- node {x} (b) to[bend left] (a) edge (b) .. controls (2,2) .. (a) --(b) -- cycle;');
    const st = last(p);
    const segs = labelSegments(p.text, st);
    const wants = [
      '-- node {x} node[auto] {label} (b)',
      'to[bend left] node[auto] {label} (a)',
      'edge node[auto] {label} (b)',
      '.. node[auto] {label} (a)',
      '-- node[auto] {label} (b)',
      '-- node[auto] {label} cycle',
    ];
    segs.forEach((_, k) => {
      const r = addPathLabel(p.text, p, st, k)!;
      const q = edit(p, r.reps);
      expect(body(q)).toContain(wants[k]);
      expect(one(q, r.index).text).toBe('label');
      expect(one(q, r.index).segment).toBe(k);
      expect(labels(q).length).toBe(labels(p).length + 1);
    });
    expect(addPathLabel(p.text, p, st, 0, '{')).toBeNull();
  });
});

// ---------------------------------------------------------------- typeset: where TeX puts them

const CM = 72.27 / 2.54;
const paperOf = (pic: string): string => `\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\nA paper.\n\n${pic}\n\nThe end.\n\\end{document}\n`;

async function typeset(text: string): Promise<{ pic: Picture; m: ItemMatch }> {
  const paper = paperOf(text);
  const from = paper.indexOf('\\begin{tikzpicture}');
  const run = await typesetPicture(paper, { from, to: from + text.length });
  expect(run.errors, text).toEqual([]);
  const match = matchPicture(run.pic, run.marked, readCapture(run.capture));
  const m = match.items[match.items.length - 1]!;
  expect(m.status, `${text}: ${m.why?.text}`).toBe('editable');
  return { pic: run.pic, m };
}
/** The centre TeX gave a label (its index among the statement's labels). */
const centre = (r: { pic: Picture; m: ItemMatch }, i = 0): Pt => {
  const l = labels(r.pic)[i]!;
  return r.m.nodeMatches[l.node]!.cap.anchors['center']!;
};

describe.runIf(available())('typeset: each edit is accepted by TikZ, and the label lands where it says', () => {
  // two points 4 cm apart on the x axis, so that a place along the segment is its x
  const start = String.raw`\begin{tikzpicture}
  \draw[->] (0,0) -- node[auto] {$f$} (4,0);
\end{tikzpicture}`;
  it('place, side, sloped, colours, removed and added', { timeout: 600_000 }, async () => {
    let p = parsePicture(start);
    const step = async (reps: Replacement[] | null | { why: string }): Promise<{ pic: Picture; m: ItemMatch }> => {
      p = edit(p, reps);
      return typeset(p.text);
    };
    let r = await typeset(start);
    // auto, along a segment going right: above it, midway
    expect(centre(r)[0]).toBeCloseTo(2 * CM, 0);
    expect(centre(r)[1]).toBeGreaterThan(2);
    r = await step(setPathLabelText(p.text, p, last(p), 0, '$g$'));
    r = await step(setPathLabelPlace(p.text, p, last(p), 0, 'near start'));
    expect(centre(r)[0]).toBeCloseTo(1 * CM, 0);
    r = await step(setPathLabelPlace(p.text, p, last(p), 0, 0.8));
    expect(centre(r)[0]).toBeCloseTo(3.2 * CM, 0);
    r = await step(setPathLabelSide(p.text, p, last(p), 0, 'swap'));
    expect(centre(r)[1]).toBeLessThan(-2);
    r = await step(setPathLabelSide(p.text, p, last(p), 0, 'on'));
    expect(Math.abs(centre(r)[1])).toBeLessThan(0.5);
    r = await step(setPathLabelSide(p.text, p, last(p), 0, 'above'));
    expect(centre(r)[1]).toBeGreaterThan(2);
    r = await step(setPathLabelSide(p.text, p, last(p), 0, 'left'));
    expect(centre(r)[0]).toBeLessThan(3.2 * CM - 2);
    r = await step(setPathLabelColour(p.text, p, last(p), 0, 'text', 'blue!70'));
    r = await step(setPathLabelColour(p.text, p, last(p), 0, 'fill', 'white'));
    r = await step(setPathLabelSide(p.text, p, last(p), 0, 'auto'));
    r = await step(setPathLabelSloped(p.text, p, last(p), 0, true));
    expect(body(p)).toBe('\\draw[->] (0,0) -- node[pos=0.8, text=blue!70, fill=white, auto, sloped] {$g$} (4,0);');
    r = await step(removePathLabel(p.text, p, last(p), 0));
    expect(r.m.nodeMatches.length).toBe(0);
    const add = addPathLabel(p.text, p, last(p), 0)!;
    r = await step(add.reps);
    expect(centre(r, add.index)[0]).toBeCloseTo(2 * CM, 0);
    expect(centre(r, add.index)[1]).toBeGreaterThan(2);
  });
  it('a sloped label on a rising segment is turned with it; on a bent to-path and a curve, midway is on the curve', { timeout: 600_000 }, async () => {
    const text = String.raw`\begin{tikzpicture}
  \node (a) at (0,0) {A};
  \node (b) at (4,0) {B};
  \draw (0,1) -- node[sloped, above] {s} (2,3);
  \draw (a) to[bend left] node[auto] {t} (b);
  \draw (a) .. controls (0,-2) and (4,-2) .. node[below] {c} (b);
  \draw (a) edge[bend right] node[swap, auto] {e} (b);
\end{tikzpicture}`;
    const paper = paperOf(text);
    const from = paper.indexOf('\\begin{tikzpicture}');
    const run = await typesetPicture(paper, { from, to: from + text.length });
    expect(run.errors).toEqual([]);
    const match = matchPicture(run.pic, run.marked, readCapture(run.capture));
    const items = match.items.slice(2);
    for (const m of items) expect(m.status, m.why?.text).toBe('editable');
    // sloped: its own matrix turned by 45°
    const s = items[0]!.nodeMatches[0]!.cap.matrix!;
    expect(Math.abs(s[0] - s[1])).toBeLessThan(0.01);
    // bend left from a to b (rightwards): above the axis, and the label above that
    const t = items[1]!.nodeMatches[0]!.cap.anchors['center']!;
    expect(t[0]).toBeCloseTo(2 * CM, 0);
    expect(t[1]).toBeGreaterThan(0.3 * CM);
    // the curve's midpoint is at y = -1.5 cm; below it
    const c = items[2]!.nodeMatches[0]!.cap.anchors['center']!;
    expect(c[1]).toBeLessThan(-1.5 * CM);
    expect(c[0]).toBeCloseTo(2 * CM, 0);
    // an edge with swap: on the right of its way, below its bend
    const e = items[3]!.nodeMatches[0]!.cap.anchors['center']!;
    expect(e[1]).toBeLessThan(-0.3 * CM);
  });
});
