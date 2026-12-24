// The parser, the finder and the marks, without TeX: the parser is lossless and never throws on any
// text (generated pictures, the corpus's pictures cut and spliced at random, random bytes); the finder
// skips comments, verbatim and definitions; marks change nothing but the marks.
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { children, flatItems, markPicture, parsePicture, pictureAt, picturesIn, print, THIS } from '../src/index.ts';
import type { Node, Picture, Statement } from '../src/index.ts';
import { CORPUS } from './typeset.ts';

const corpusPictures: string[] = fs
  .readdirSync(CORPUS)
  .filter((f) => f.endsWith('.tex'))
  .flatMap((f) => {
    const s = fs.readFileSync(path.join(CORPUS, f), 'utf8');
    return picturesIn(s).map((p) => s.slice(p.from, p.to));
  });

/** Every node's span is inside its parent's, children in order and apart. */
function wellFormed(n: Node, from: number, to: number): void {
  const s = (n as { span?: { from: number; to: number } }).span;
  if (!s) return;
  expect(s.from).toBeGreaterThanOrEqual(from);
  expect(s.to).toBeLessThanOrEqual(to);
  expect(s.from).toBeLessThanOrEqual(s.to);
  for (const c of children(n)) wellFormed(c, s.from, s.to);
}
function lossless(text: string): Picture {
  const pic = parsePicture(text);
  expect(print(pic)).toBe(text);
  wellFormed(pic, 0, text.length);
  return pic;
}

const num = fc.oneof(fc.integer({ min: -20, max: 20 }).map(String), fc.double({ min: -9, max: 9, noNaN: true }).map((x) => x.toFixed(2)));
const unit = fc.constantFrom('', '', 'cm', 'mm', 'pt');
const coord = fc.oneof(
  fc.tuple(fc.constantFrom('', '+', '++'), num, unit, num, unit).map(([r, a, u, b, v]) => `${r}(${a}${u},${b}${v})`),
  fc.tuple(num, num).map(([a, r]) => `(${a}:${r})`),
  fc.constantFrom('(a)', '(b.north)', '(a.30)', '($(a)!0.5!(b)$)', '(a -| b)', '(\\x,1)'),
);
const option = fc.constantFrom('draw', 'red', 'thick', '->', 'fill=blue!20', 'right=of a', 'below=2mm of b', 'shift={(1,2)}', 'rotate=30', 'label=above:$x$', 'x=8mm', 'text width=2cm');
const options = fc.array(option, { maxLength: 3 }).map((l) => (l.length ? `[${l.join(', ')}]` : ''));
const op = fc.oneof(
  coord.map((c) => ` -- ${c}`),
  coord.map((c) => ` |- ${c}`),
  fc.tuple(coord, coord).map(([a, b]) => ` .. controls ${a} and ${b} .. (1,1)`),
  num.map((r) => ` circle (${r})`),
  coord.map((c) => ` rectangle ${c}`),
  fc.tuple(options, fc.constantFrom('x', '$y_1$', '{nested}', '')).map(([o, t]) => ` node${o} {${t}}`),
  coord.map((c) => ` to[bend left] ${c}`),
  fc.constantFrom(' -- cycle', ' grid (2,2)', ' arc (0:90:1)', ' plot coordinates {(0,0) (1,1)}', ' \\mymacro', ' % a comment\n'),
);
const statement = fc.oneof(
  fc.tuple(fc.constantFrom('\\draw', '\\fill', '\\path', '\\filldraw', '\\shade'), options, coord, fc.array(op, { maxLength: 4 })).map(([c, o, p, ops]) => `${c}${o} ${p}${ops.join('')};`),
  fc.tuple(options, fc.constantFrom('', ' (n)', ' (m)'), coord, fc.constantFrom('x', '', '$a$')).map(([o, n, p, t]) => `\\node${o}${n} at ${p} {${t}};`),
  fc.constantFrom('\\coordinate (c) at (1,2);', '\\foreach \\x in {1,2} \\draw (\\x,0) circle (1pt);', '\\def\\r{1}', '\\tikzset{a/.style={red}}', '\\tick{1}{a}', '{\\draw (0,0);}', '\\matrix {\\node{a};\\\\};', 'stray text', '% only a comment'),
);
const body: fc.Arbitrary<string> = fc.letrec<{ items: string }>((tie) => ({
  items: fc
    .array(
      fc.oneof(
        { weight: 4, arbitrary: statement },
        { weight: 1, arbitrary: fc.tuple(options, tie('items')).map(([o, b]) => `\\begin{scope}${o}\n${b}\n\\end{scope}`) },
        { weight: 1, arbitrary: tie('items').map((b) => `\\begin{pgfonlayer}{back}\n${b}\n\\end{pgfonlayer}`) },
      ),
      { maxLength: 4 },
    )
    .map((l) => l.map((x) => `  ${x}`).join('\n')),
})).items;
const picture = fc.tuple(options, body).map(([o, b]) => `\\begin{tikzpicture}${o}\n${b}\n\\end{tikzpicture}`);

describe('the parser', () => {
  it('prints every corpus picture back, byte for byte, and its spans nest', () => {
    for (const t of corpusPictures) lossless(t);
  });

  it('is lossless on generated pictures, and reads their statements whole', () => {
    fc.assert(
      fc.property(picture, (t) => {
        const pic = lossless(t);
        expect(pic.end).not.toBeNull();
        for (const { item } of flatItems(pic.items)) expect(t.slice(item.span.from, item.span.to).length).toBeGreaterThan(0);
      }),
      { numRuns: 400 },
    );
  });

  it('never throws and stays lossless on corpus pictures cut and spliced at random', () => {
    const src = fc.constantFrom(...corpusPictures);
    fc.assert(
      fc.property(src, src, fc.nat(), fc.nat(), fc.nat(), fc.string({ maxLength: 8 }), (a, b, i, j, k, junk) => {
        const cut = a.slice(0, i % (a.length + 1)) + junk + b.slice(j % (b.length + 1));
        lossless(cut);
        lossless(a.slice(k % (a.length + 1)));
      }),
      { numRuns: 600 },
    );
  });

  it('never throws on random text with TeX in it', () => {
    const tex = fc.array(fc.constantFrom('\\begin{tikzpicture}', '\\end{tikzpicture}', '\\begin{scope}', '\\end{scope}', '{', '}', '[', ']', '(', ')', ';', '%', '\n', '\\draw', '\\node', ' at ', '--', 'node', '\\foreach', '\\', ' ', 'x', '1', ',', '=', '$', '#', '\\verb|', '^^'), { maxLength: 60 }).map((l) => l.join(''));
    fc.assert(fc.property(fc.oneof(tex, fc.string({ maxLength: 200 }), fc.string({ unit: 'grapheme', maxLength: 100 })), (t) => void lossless(t)), { numRuns: 1000 });
  });

  it('reads the parts of a statement with their spans', () => {
    const t = '\\begin{tikzpicture}\n  \\draw[red, ->] (0,0) -- ++(1cm,2) node[above] (n) {$x$} .. controls (1,1) and (2,2) .. (30:1);\n\\end{tikzpicture}';
    const st = parsePicture(t).items[0] as Statement;
    expect(st.command).toBe('draw');
    expect(st.ops.map((o) => o.kind)).toEqual(['options', 'coord', 'line', 'nodespec', 'curve']);
    const line = st.ops[2]!;
    const c = line.kind === 'line' && line.target !== 'cycle' ? line.target : null;
    expect(c!.rel).toBe('++');
    expect(c!.nums!.map((n) => t.slice(n.span.from, n.span.to))).toEqual(['1cm', '2']);
    const n = st.ops[3]!;
    expect(n.kind === 'nodespec' && t.slice(n.text!.inner.from, n.text!.inner.to)).toBe('$x$');
    const curve = st.ops[4]!;
    expect(curve.kind === 'curve' && t.slice(curve.target.span.from, curve.target.span.to)).toBe('(30:1)');
    expect(curve.kind === 'curve' && curve.target.form).toBe('polar');
  });
});

describe('the finder', () => {
  it('finds environments and inline pictures, not those in comments or verbatim, and marks definitions', () => {
    const s = [
      '% \\begin{tikzpicture}\\end{tikzpicture}',
      '\\newcommand{\\pic}{\\begin{tikzpicture}\\draw (0,0);\\end{tikzpicture}}',
      '\\verb|\\tikz \\draw (0,0);|',
      '\\begin{verbatim}\n\\begin{tikzpicture}\\end{tikzpicture}\n\\end{verbatim}',
      'Text \\tikz \\draw (0,0) circle (1pt); more \\tikz{\\fill (0,0);}.',
      '\\begin{tikzpicture}\n\\node {\\begin{tikzpicture}\\end{tikzpicture}};\n\\end{tikzpicture}',
      '\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}',
      '\\begin{tikzpicture} unclosed',
    ].join('\n');
    const found = picturesIn(s);
    expect(found.map((f) => [f.kind, f.inDefinition, f.closed, f.line])).toEqual([
      ['environment', true, true, 2],
      ['inline', false, true, 7],
      ['inline', false, true, 7],
      ['environment', false, true, 8],
      ['diagram', false, true, 11],
      ['environment', false, false, 12],
    ]);
    expect(s.slice(found[1]!.from, found[1]!.to)).toBe('\\tikz \\draw (0,0) circle (1pt);');
    expect(s.slice(found[2]!.from, found[2]!.to)).toBe('\\tikz{\\fill (0,0);}');
    expect(pictureAt(s, found[3]!.from + 30)).toEqual(found[3]);
  });
  it('never throws on random text', () => {
    fc.assert(fc.property(fc.string({ maxLength: 300 }), (t) => void picturesIn(t)), { numRuns: 500 });
  });
  it("finds plain TeX's \\tikzpicture … \\endtikzpicture, nested ones inside, and reads it as a picture", () => {
    const s = '\\input tikz\n\\tikzpicture[scale=2]\n  \\scope[red] \\draw (0,0) -- (1,1); \\endscope\n  \\pgfonlayer{main}\\fill (0,0) circle (1pt);\\endpgfonlayer\n  \\node {\\tikzpicture\\draw (0,0);\\endtikzpicture};\n\\endtikzpicture\n\\tikzpicturex \\bye';
    const found = picturesIn(s);
    expect(found.map((f) => [f.kind, f.closed, f.line])).toEqual([['environment', true, 2]]);
    const text = s.slice(found[0]!.from, found[0]!.to);
    expect(text.endsWith('\\endtikzpicture};\n\\endtikzpicture')).toBe(true);
    const p = parsePicture(text);
    expect(print(p)).toBe(text);
    expect(p.options && text.slice(p.options.span.from, p.options.span.to)).toBe('[scale=2]');
    expect(flatItems(p.items).map((x) => [x.item.kind, x.scopes.length])).toEqual([
      ['scope', 0],
      ['statement', 1],
      ['scope', 0],
      ['statement', 1],
      ['statement', 0],
    ]);
  });
});

describe("beamer's overlay specifications in the parse", () => {
  it('are part of the statement, before or after its options; beamer commands are one item with theirs', () => {
    const p = parsePicture('\\begin{tikzpicture}\n\\node<2-> at (0,0) {a};\n\\draw<3>[red] (0,0) -- (1,1);\n\\draw[blue]<1,3> (0,0) -- (1,0);\n\\only<2>{\\draw (0,0) -- (0,1);}\n\\uncover{\\fill (0,0) circle (1pt);}<3->\n\\onslide<+->\n\\draw (2,2) -- (3,3);\n\\end{tikzpicture}');
    expect(print(p)).toBe(p.text);
    const got = flatItems(p.items).map(({ item }) => [item.kind, item.kind === 'statement' && item.overlay ? p.text.slice(item.overlay.from, item.overlay.to) : null, p.text.slice(item.span.from, item.span.to).slice(0, 13)]);
    expect(got).toEqual([
      ['statement', '<2->', '\\node<2-> at '],
      ['statement', '<3>', '\\draw<3>[red]'],
      ['statement', '<1,3>', '\\draw[blue]<1'],
      ['opaque', null, '\\only<2>{\\dra'],
      ['opaque', null, '\\uncover{\\fil'],
      ['opaque', null, '\\onslide<+->'],
      ['statement', null, '\\draw (2,2) -'],
    ]);
    const node = flatItems(p.items)[0]!.item as Statement;
    expect(node.ops[0]?.kind).toBe('nodespec');
    expect(p.text.slice(flatItems(p.items)[4]!.item.span.from, flatItems(p.items)[4]!.item.span.to)).toBe('\\uncover{\\fill (0,0) circle (1pt);}<3->');
  });
});

describe('marks', () => {
  it('add only \\tfthis and the marks, and map offsets both ways', () => {
    for (const t of corpusPictures) {
      const pic = parsePicture(t);
      const m = markPicture(pic);
      expect(m.text.startsWith(THIS)).toBe(true);
      expect(m.text.slice(THIS.length).replace(/\\tfmark\{\d+\}/g, '')).toBe(t);
      expect(m.marks.length).toBe(m.at.length);
      for (let k = 0; k <= t.length; k += 7) expect(m.fromJob(m.toJob(k))).toBe(k);
      for (const [k, at] of m.at.entries()) expect(m.text.slice(m.toJob(at) - `\\tfmark{${k}}`.length, m.toJob(at))).toBe(`\\tfmark{${k}}`);
      expect(markPicture(pic, { marks: false }).text).toBe(THIS + t);
    }
  });
});
