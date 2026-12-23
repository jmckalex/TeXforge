// The edit functions, without TeX: each gives the fewest replacements its intent needs (none when the
// intent changes nothing), leaves every other byte alone, and the text stays a picture the parser reads
// back losslessly. Moves are checked against the frame the capture fixture reports: a point moved and
// moved back gives the text it started from.
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyReplacements, children, dist, expectedTokens, flatItems, fromCanvas, localOf, toCanvas, insertStatement, markPicture, matchPicture, moveVertex, nodeSpecs, parsePicture, placementOf, print, readCapture,
  replaceOption, setNodeText, setOption, setPlacementDistance, setStyle, styleOf, translateItem,
} from '../src/index.ts';
import type { Coord, Node, Picture, Pt, Scope, Statement } from '../src/index.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const text = fs.readFileSync(path.join(here, 'fixtures/spike-1.tex'), 'utf8');
const pic = parsePicture(text);
const match = matchPicture(pic, markPicture(pic), readCapture(fs.readFileSync(path.join(here, 'fixtures/spike-1.tfcap'))));

const st = (p: Picture, starts: string): Statement => {
  const s = flatItems(p.items).map((x) => x.item).find((i) => p.text.slice(i.span.from, i.span.to).startsWith(starts));
  if (!s || s.kind !== 'statement') throw new Error(starts);
  return s;
};
const pictureOf = (body: string): Picture => parsePicture(`\\begin{tikzpicture}\n${body}\n\\end{tikzpicture}`);
const edited = (p: Picture, reps: Parameters<typeof applyReplacements>[1]): string => {
  const out = applyReplacements(p.text, reps);
  expect(print(parsePicture(out))).toBe(out);
  return out;
};

describe('options', () => {
  const p = pictureOf('  \\draw[red, thick] (0,0) -- (1,1);\n  \\draw (0,0) -- (1,0);\n  \\node[draw] (a) at (0,0) {a};\n  \\draw[red] (0,0);');
  it('replaces, adds, removes, and does nothing when nothing changes', () => {
    const a = st(p, '\\draw[red, thick]');
    expect(edited(p, setOption(p.text, a, 'thick', null))).toContain('\\draw[red] (0,0) -- (1,1);');
    expect(edited(p, setOption(p.text, a, 'red', null))).toContain('\\draw[thick] (0,0) -- (1,1);');
    expect(edited(p, setOption(p.text, a, 'dashed', true))).toContain('\\draw[red, thick, dashed] (0,0)');
    expect(edited(p, setOption(p.text, a, 'line width', '2pt'))).toContain('\\draw[red, thick, line width=2pt]');
    expect(setOption(p.text, a, 'thick', true)).toEqual([]);
    expect(setOption(p.text, a, 'dotted', null)).toEqual([]);
    const b = st(p, '\\draw (0,0) -- (1,0)');
    expect(edited(p, setOption(p.text, b, 'blue', true))).toContain('\\draw[blue] (0,0) -- (1,0);');
    expect(edited(p, setOption(p.text, st(p, '\\draw[red] (0,0);'), 'red', null))).toContain('\\draw (0,0);');
    const n = st(p, '\\node');
    expect(edited(p, setOption(p.text, n, 'fill', 'gray'))).toContain('\\node[draw, fill=gray] (a)');
    const red = (a.ops[0]!.kind === 'options' ? a.ops[0]! : null)!.list[0]!;
    expect(replaceOption(p.text, red, 'red')).toEqual([]);
    expect(edited(p, replaceOption(p.text, red, 'blue!50'))).toContain('\\draw[blue!50, thick]');
  });
  it('on scopes and the picture', () => {
    const q = parsePicture('\\begin{tikzpicture}\n  \\begin{scope}\n    \\draw (0,0);\n  \\end{scope}\n\\end{tikzpicture}');
    const scope = q.items[0] as Scope;
    expect(edited(q, setOption(q.text, scope, 'xshift', '1cm'))).toContain('\\begin{scope}[xshift=1cm]');
    expect(edited(q, setOption(q.text, q, 'scale', '2'))).toContain('\\begin{tikzpicture}[scale=2]');
  });
});

describe('nodes', () => {
  const p = pictureOf('  \\node[draw, right=of a] (b) {old};\n  \\node[below=5pt of b] (c) {};\n  \\node[above right=1cm and 2cm of a] {x};');
  it('text, and the distance of a placement in its own unit', () => {
    const [b] = nodeSpecs(st(p, '\\node[draw'));
    expect(edited(p, setNodeText(p.text, b!, '$x^2$'))).toContain('(b) {$x^2$};');
    expect(setNodeText(p.text, b!, 'old')).toEqual([]);
    expect(edited(p, setPlacementDistance(p.text, b!, 28.45274)!)).toContain('right=10mm of a');
    const [c] = nodeSpecs(st(p, '\\node[below'));
    expect(edited(p, setPlacementDistance(p.text, c!, 7.5)!)).toContain('below=7.5pt of b');
    const [d] = nodeSpecs(st(p, '\\node[above right'));
    expect(setPlacementDistance(p.text, d!, 10)).toBeNull();
  });
});

describe('style (the Inspector)', () => {
  const p = pictureOf('  \\draw[red, thick, ->] (0,0) -- (1,1);\n  \\draw (0,0) -- (1,0);\n  \\node[draw=blue, fill=gray!20] (a) at (0,0) {a};\n  \\fill[ink] (0,0) circle (1pt);\n  \\draw[thin, very thick, opacity=0.5] (0,0) [blue] -- (1,0);\n  \\draw[flow] (0,0) -- (1,0);');
  const field = (starts: string, f: string): { value: string | null; editable: boolean } => {
    const v = styleOf(p.text, st(p, starts)).find((x) => x.field === f)!;
    return { value: v.value, editable: v.editable };
  };
  it('reads each field from the statement\'s own options', () => {
    expect(styleOf(p.text, st(p, '\\draw[red')).map((f) => [f.field, f.value])).toEqual([['color', 'red'], ['width', 'thick'], ['dash', null], ['arrows', '->'], ['fill', null], ['pattern', null], ['patternColor', null], ['opacity', null], ['corners', null]]);
    expect(field('\\node', 'color')).toEqual({ value: 'blue', editable: true });
    expect(field('\\node', 'fill')).toEqual({ value: 'gray!20', editable: true });
    expect(styleOf(p.text, st(p, '\\node')).map((f) => f.field)).not.toContain('arrows');
    // a colour of the document's own is not known as one: not set here
    expect(field('\\fill', 'color').value).toBeNull();
    expect(field('\\fill', 'fill').editable).toBe(false);
    // set again later in the path: read only
    expect(field('\\draw[thin', 'color').editable).toBe(false);
    expect(field('\\draw[thin', 'width').editable).toBe(true);
  });
  it('sets a value where its key is, adds at the end, removes with the comma; nothing for nothing', () => {
    const a = st(p, '\\draw[red');
    expect(edited(p, setStyle(p.text, a, 'color', 'blue!50')!)).toContain('\\draw[blue!50, thick, ->] (0,0)');
    expect(edited(p, setStyle(p.text, a, 'width', 'ultra thick')!)).toContain('\\draw[red, ultra thick, ->]');
    expect(edited(p, setStyle(p.text, a, 'width', null)!)).toContain('\\draw[red, ->] (0,0)');
    expect(edited(p, setStyle(p.text, a, 'arrows', '<->')!)).toContain('\\draw[red, thick, <->]');
    expect(edited(p, setStyle(p.text, a, 'arrows', null)!)).toContain('\\draw[red, thick] (0,0)');
    expect(edited(p, setStyle(p.text, a, 'dash', 'dashed')!)).toContain('\\draw[red, thick, ->, dashed]');
    expect(edited(p, setStyle(p.text, a, 'opacity', '0.4')!)).toContain('->, opacity=0.4]');
    expect(edited(p, setStyle(p.text, a, 'fill', 'yellow')!)).toContain('->, fill=yellow]');
    expect(setStyle(p.text, a, 'color', 'red')).toEqual([]);
    expect(setStyle(p.text, a, 'dash', null)).toEqual([]);
    // the only option, or none
    const b = st(p, '\\draw (0,0) -- (1,0)');
    expect(edited(p, setStyle(p.text, b, 'color', 'red')!)).toContain('\\draw[red] (0,0) -- (1,0);');
    expect(edited(p, setStyle(p.text, st(p, '\\draw[flow]'), 'color', 'red')!)).toContain('\\draw[flow, red] (0,0)');
    // two widths: the first replaced, the other removed; both removed; opacity 1 is the default
    const c = st(p, '\\draw[thin');
    expect(edited(p, setStyle(p.text, c, 'width', 'thick')!)).toContain('\\draw[thick, opacity=0.5] (0,0) [blue]');
    expect(edited(p, setStyle(p.text, c, 'width', null)!)).toContain('\\draw[opacity=0.5] (0,0) [blue]');
    expect(edited(p, setStyle(p.text, c, 'opacity', '1')!)).toContain('\\draw[thin, very thick] (0,0) [blue]');
    // the node: draw='s colour replaced; fill removed
    const n = st(p, '\\node');
    expect(edited(p, setStyle(p.text, n, 'color', 'red')!)).toContain('\\node[draw=red, fill=gray!20]');
    expect(edited(p, setStyle(p.text, n, 'fill', null)!)).toContain('\\node[draw=blue] (a)');
    // what is not taken: a read-only field, a value that is not a colour, tips that need a library
    expect(setStyle(p.text, c, 'color', 'red')).toBeNull();
    expect(setStyle(p.text, a, 'color', '\\mycolour')).toBeNull();
    expect(setStyle(p.text, a, 'arrows', '-Nonsense')).toBeNull();
  });
});

describe('curves with nodes, placements, whole statements', () => {
  it('a curve reads its nodes after either ..; TikZ will act on them after it', () => {
    const p = pictureOf('  \\draw (B) .. node {a} controls (3.4,1.6) and (2.6,2.4) .. node[right] {$q$} coordinate (k) (C);');
    const s = st(p, '\\draw');
    expect(s.whole).toBe(true);
    expect(nodeSpecs(s).map((n) => n.word)).toEqual(['node', 'node', 'coordinate']);
    expect(expectedTokens(s).map((t) => t.token).join(' ')).toBe('[ ( . n n n ;');
  });
  it('a placement: its key, distance as written, and node', () => {
    const p = pictureOf('  \\node[draw, right=of a] (b) {old};\n  \\node[below=5pt of b, on grid] (c) {};\n  \\node[above right=1cm and 2cm of a] {x};\n  \\node at (1,1) {y};');
    const spec = (k: string) => nodeSpecs(st(p, k))[0]!;
    expect(placementOf(p.text, spec('\\node[draw'))).toEqual({ key: 'right', distance: null, of: 'a', onGrid: false });
    expect(placementOf(p.text, spec('\\node[below'))).toEqual({ key: 'below', distance: { value: 5, unit: 'pt' }, of: 'b', onGrid: true });
    expect(placementOf(p.text, spec('\\node[above'))).toBeNull();
    expect(placementOf(p.text, spec('\\node at'))).toBeNull();
  });
  it('a whole statement moved: its absolute points by the same amount, relative ones left; not when a point follows a node', () => {
    const arrow = match.items.find((x) => text.slice(x.item.span.from, x.item.span.to).startsWith('\\draw[->, thick]'))!;
    const reps = translateItem(text, arrow, [28.45274, 0])!;
    // (4.5,0.5) is the only absolute point; the ++ and + ones go with it
    expect(reps).toHaveLength(1);
    expect(applyReplacements(text, reps)).toContain('\\draw[->, thick] (5.5,0.5) -- ++(1,0)');
    const curve = match.items.find((x) => text.slice(x.item.span.from, x.item.span.to).startsWith('\\draw[blue'))!;
    expect(applyReplacements(text, translateItem(text, curve, [0, 28.45274])!)).toContain('(0.5,1.5) .. controls (1.5,3.5) and (2.5,1.2) .. (3.5,3.5)');
    const follows = match.items.find((x) => text.slice(x.item.span.from, x.item.span.to).startsWith('\\draw[->] (lab.south)'))!;
    expect(translateItem(text, follows, [5, 0])).toBeNull();
  });
  it('a number whose value would not change keeps its text', () => {
    const curve = match.items.find((x) => text.slice(x.item.span.from, x.item.span.to).startsWith('\\draw[blue'))!;
    const v = curve.vertices[0]!;
    const reps = moveVertex(text, curve, v, [v.canvas[0] + 28.45274, v.canvas[1] + 0.001])!;
    expect(reps).toHaveLength(1);
    expect(text.slice(reps[0]!.from, reps[0]!.to)).toBe('0.5');
    expect(reps[0]!.insert).toBe('1.5');
  });
});

describe('statements', () => {
  it('a new one after the last, or first in an empty scope, at the indentation', () => {
    const p = pictureOf('  \\draw (0,0);');
    expect(edited(p, insertStatement(p, '\\fill (1,1) circle (1pt);'))).toBe('\\begin{tikzpicture}\n  \\draw (0,0);\n  \\fill (1,1) circle (1pt);\n\\end{tikzpicture}');
    const q = parsePicture('\\begin{tikzpicture}\n  \\begin{scope}[red]\n  \\end{scope}\n\\end{tikzpicture}');
    expect(edited(q, insertStatement(q, '\\draw (0,0);', q.items[0] as Scope))).toBe('\\begin{tikzpicture}\n  \\begin{scope}[red]\n    \\draw (0,0);\n  \\end{scope}\n\\end{tikzpicture}');
    const e = parsePicture('\\begin{tikzpicture}[x=1cm]\n\\end{tikzpicture}');
    expect(edited(e, insertStatement(e, '\\draw (0,0);'))).toBe('\\begin{tikzpicture}[x=1cm]\n  \\draw (0,0);\n\\end{tikzpicture}');
  });
});

describe('moves through the frame the run reported', () => {
  const draggable = match.items.flatMap((m) => m.vertices.filter((v) => v.draggable).map((v) => ({ m, v })));
  it('a point put where it is changes nothing', () => {
    expect(draggable.length).toBe(20);
    for (const { m, v } of draggable) expect(moveVertex(text, m, v, v.canvas)).toEqual([]);
  });
  it('moved anywhere: only its own numbers change, and they mean the place within 0.3 pt', () => {
    fc.assert(
      fc.property(fc.nat({ max: draggable.length - 1 }), fc.integer({ min: -400, max: 400 }), fc.integer({ min: -400, max: 400 }), (k, dx, dy) => {
        const { m, v } = draggable[k]!;
        const target: Pt = [v.canvas[0] + dx / 10, v.canvas[1] + dy / 10];
        const reps = moveVertex(text, m, v, target)!;
        expect(reps).not.toBeNull();
        for (const r of reps) expect(v.coord.nums!.some((n) => n.span.from === r.from && n.span.to === r.to)).toBe(true);
        const out = applyReplacements(text, reps);
        expect(print(parsePicture(out))).toBe(out);
        // the coordinate as written now (it starts where it did: the replacements are inside it)
        const c = coordAt(parsePicture(out), v.coord.span.from)!;
        const base = v.base ? fromCanvas(v.frame, v.base)! : ([0, 0] as Pt);
        const local = localOf(v.frame, c)!;
        expect(dist(toCanvas(v.frame, [base[0] + local[0], base[1] + local[1]]), target)).toBeLessThan(0.3);
      }),
      { numRuns: 300 },
    );
  });
  it('alone: a ++ point rewrites the + after it, and nothing else', () => {
    const m = match.items.find((x) => text.slice(x.item.span.from, x.item.span.to).startsWith('\\draw[->, thick]'))!;
    const v = m.vertices[2]!;
    const reps = moveVertex(text, m, v, [v.canvas[0] + 5, v.canvas[1] + 5], { alone: true })!;
    const touched = new Set(reps.map((r) => m.vertices.findIndex((w) => w.coord.nums?.some((n) => n.span.from === r.from))));
    expect([...touched].sort()).toEqual([2, 3]);
  });
});

function coordAt(n: Node, from: number): Coord | null {
  if (n.kind === 'coord' && n.span.from === from) return n;
  for (const c of children(n)) {
    const f = coordAt(c, from);
    if (f) return f;
  }
  return null;
}
