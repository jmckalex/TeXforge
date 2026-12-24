// Stage 5's writing (docs/22 §2.3, §5): the drawing tools' statements in the picture's manner, node
// names, the style panel's new fields (corners, arrows.meta tips, a node's shape and its count, inner
// sep and minimum size, patterns, shadings), the libraries a picture needs and where Apply writes
// them, and the edits of whole items (delete, duplicate, order, group, ungroup). Every result parses
// back to itself (print ∘ parse), and, with a TeX tree, is typeset: the new item is editable and its
// points are where the tool meant them (the round trip of §7).
import { describe, expect, it } from 'vitest';
import {
  applyReplacements, coordText, deleteItems, duplicateItems, edgeStatement, ellipseStatement, flatItems, frameOfOptions, groupItems, insertNew, lengthText,
  librariesNeeded, lineStatement, mannerOf, matchPicture, nameNode, nodeSpecs, nodeStatement, parsePicture, penStatement, preambleLibraries, print, readCapture,
  rectangleStatement, reorder, setShading, setStyle, shadingOf, styleOf, styleOptions, TIKZ_LIBRARIES, ungroup, wrapItems, usetikzlibraryChange, UNIT,
} from '../src/index.ts';
import type { Frame, Item, Picture, PictureMatch, Pt, Replacement, Statement } from '../src/index.ts';
import { available, typesetPicture } from './typeset.ts';

const CM = UNIT.cm!;
const FRAME: Frame = [1, 0, 0, 1, 0, 0, CM, 0, 0, CM];
const PIC = String.raw`\begin{tikzpicture}
  \draw (0,0) rectangle (1,1);
  \node[draw] at (3,0.5) {Idle};
  \node[draw] (b) at (5,0.5) {B};
\end{tikzpicture}`;

const lossless = (t: string): string => {
  expect(print(parsePicture(t))).toBe(t);
  return t;
};
const edit = (pic: Picture, reps: Replacement[] | null): string => lossless(applyReplacements(pic.text, reps!));
const st = (pic: Picture, starts: string): Statement => {
  const it = flatItems(pic.items).find((x) => pic.text.slice(x.item.span.from, x.item.span.to).startsWith(starts))?.item;
  if (!it || it.kind !== 'statement') throw new Error(starts);
  return it;
};
const item = (pic: Picture, starts: string): Item => flatItems(pic.items).find((x) => pic.text.slice(x.item.span.from, x.item.span.to).startsWith(starts))!.item;
const p = parsePicture(PIC);
const m = mannerOf(p);
const at = (x: number, y: number): string => coordText(FRAME, [x * CM, y * CM], m.unit, 0.25)!;

describe('the statements each tool writes', () => {
  it('in the picture manner: bare numbers, two spaces, a comma and a space', () => {
    expect(m).toEqual({ unit: '', indent: '  ', comma: ', ' });
    expect(mannerOf(parsePicture('\\begin{tikzpicture}\n\t\\draw[red,thick] (0cm,0cm) -- (1cm,2cm);\n\\end{tikzpicture}'))).toEqual({ unit: 'cm', indent: '\t', comma: ',' });
  });
  it('coordinates from canvas points: on the grid when snapping, else to 0.3 pt', () => {
    expect(at(1.13, 2.4)).toBe('(1.25,2.5)');
    expect(coordText(FRAME, [1.13 * CM, 2.4 * CM], '')).toBe('(1.13,2.4)');
    expect(coordText(FRAME, [10 * UNIT.mm!, 5 * UNIT.mm!], 'mm')).toBe('(10mm,5mm)');
    expect(lengthText(FRAME, 0.74 * CM, '', 0.25)).toBe('0.75');
    // x=8mm, scale=2: a picture's own vectors
    const xs = parsePicture('\\begin{tikzpicture}[x=8mm, scale=2]\\end{tikzpicture}');
    expect(frameOfOptions(xs.text, xs)).toEqual([2, 0, 0, 2, 0, 0, 8 * UNIT.mm!, 0, 0, CM]);
    expect(frameOfOptions(PIC, p)).toEqual(FRAME);
  });
  it('line, rectangle, ellipse, circle, pen, node and edge; colour first, then line, tips, the rest', () => {
    const style = { color: 'blue!60', width: 'thick', arrows: '-Stealth', fill: null, opacity: '0.5' };
    expect(lineStatement('(0,0)', '(2,1)', style, m)).toBe('\\draw[blue!60, thick, -Stealth, opacity=0.5] (0,0) -- (2,1);');
    expect(rectangleStatement('(0,0)', '(2,1)', { corners: 'rounded corners=2pt' }, m)).toBe('\\draw[rounded corners=2pt] (0,0) rectangle (2,1);');
    expect(ellipseStatement('(1,1)', '1', '0.5', {}, m)).toBe('\\draw (1,1) ellipse [x radius=1, y radius=0.5];');
    expect(ellipseStatement('(1,1)', '1', null, { fill: 'red!20' }, m)).toBe('\\draw[fill=red!20] (1,1) circle [radius=1];');
    expect(penStatement([{ at: '(0,0)' }, { at: '(1,1)', in: '(0.5,1)', out: '(1.5,1)' }, { at: '(2,0)' }], true, {}, m)).toBe('\\draw (0,0) .. controls (0,0) and (0.5,1) .. (1,1) .. controls (1.5,1) and (2,0) .. (2,0) -- cycle;');
    expect(penStatement([{ at: '(0,0)' }, { at: '(1,1)' }, { at: '(2,0)', out: '(2.5,0)' }], true, {}, m)).toBe('\\draw (0,0) -- (1,1) -- (2,0) .. controls (2.5,0) and (0,0) .. (0,0) -- cycle;');
    expect(nodeStatement('(1,2)', '$x$', { shape: 'star', sides: '6', fill: 'yellow' }, m)).toBe('\\node[star, star points=6, draw, fill=yellow] at (1,2) {$x$};');
    expect(edgeStatement('(a)', '(b.west)', 'bend left', { arrows: '->' }, m)).toBe('\\draw[->] (a) to[bend left] (b.west);');
    expect(edgeStatement('(a)', '(b)', '-|', {}, m)).toBe('\\draw (a) -| (b);');
    expect(styleOptions({ pattern: 'north east lines', patternColor: 'blue', shading: { kind: 'vertical', from: 'red', to: 'white', middle: null } }, 'path')).toEqual(['pattern=north east lines', 'pattern color=blue', 'top color=red', 'bottom color=white']);
  });
  it('inserted after the item drawn after, or at the end, on a line of its own', () => {
    expect(edit(p, insertNew(p, '\\draw (0,0) -- (1,1);', item(p, '\\draw')))).toContain('rectangle (1,1);\n  \\draw (0,0) -- (1,1);\n  \\node[draw] at');
    expect(edit(p, insertNew(p, '\\draw (0,0) -- (1,1);', null))).toContain('{B};\n  \\draw (0,0) -- (1,1);\n\\end{tikzpicture}');
    const empty = parsePicture('\\begin{tikzpicture}\n\\end{tikzpicture}');
    expect(edit(empty, insertNew(empty, '\\draw (0,0) -- (1,1);', null))).toBe('\\begin{tikzpicture}\n  \\draw (0,0) -- (1,1);\n\\end{tikzpicture}');
  });
  it('a node an edge refers to gets a name from its text, else n1', () => {
    const spec = nodeSpecs(st(p, '\\node[draw] at'))[0]!;
    const named = nameNode(p, spec)!;
    expect(named.name).toBe('idle');
    expect(edit(p, named.reps)).toContain('\\node[draw] (idle) at (3,0.5) {Idle};');
    expect(nameNode(p, nodeSpecs(st(p, '\\node[draw] (b)'))[0]!)).toBeNull();
    const bare = parsePicture('\\begin{tikzpicture}\n  \\node at (0,0) {$\\alpha$};\n  \\node (n1) at (1,0) {};\n\\end{tikzpicture}');
    const r = nameNode(bare, nodeSpecs(st(bare, '\\node at'))[0]!)!;
    expect(r.name).toBe('alpha');
    expect(edit(bare, r.reps)).toContain('\\node (alpha) at (0,0)');
    expect(nameNode(bare, nodeSpecs(st(parsePicture('\\begin{tikzpicture}\\node at (0,0) {};\\node (n1) at (1,0) {};\\end{tikzpicture}'), '\\node at'))[0]!)?.name).toBe('n2');
  });
});

describe('the style panel', () => {
  const sp = parsePicture(String.raw`\begin{tikzpicture}
  \draw[red, thick] (0,0) -- (1,1);
  \node[draw, fill=yellow] (a) at (2,0) {A};
  \draw[left color=red, right color=blue, fill=green] (0,0) rectangle (1,1);
  \shade[inner color=red, outer color=white] (0,0) circle (1);
\end{tikzpicture}`);
  const line = st(sp, '\\draw[red');
  const node = st(sp, '\\node');
  const shaded = st(sp, '\\draw[left');
  it('corners and arrows.meta tips', () => {
    expect(edit(sp, setStyle(sp.text, line, 'arrows', '-Stealth'))).toContain('\\draw[red, thick, -Stealth] (0,0)');
    expect(edit(sp, setStyle(sp.text, line, 'corners', 'rounded corners=2pt'))).toContain('\\draw[red, thick, rounded corners=2pt]');
    const rounded = parsePicture(edit(sp, setStyle(sp.text, line, 'corners', 'rounded corners=2pt')));
    expect(styleOf(rounded.text, st(rounded, '\\draw[red')).find((f) => f.field === 'corners')!.value).toBe('rounded corners=2pt');
    expect(setStyle(sp.text, line, 'arrows', '-Nonsense')).toBeNull();
  });
  it('a node: its shape, a star points, inner sep, minimum size', () => {
    const star = parsePicture(edit(sp, setStyle(sp.text, node, 'shape', 'star')));
    expect(star.text).toContain('\\node[draw, fill=yellow, star] (a)');
    expect(styleOf(star.text, st(star, '\\node')).find((f) => f.field === 'sides')!.editable).toBe(true);
    expect(edit(star, setStyle(star.text, st(star, '\\node'), 'sides', '7'))).toContain('star, star points=7]');
    expect(styleOf(sp.text, node).find((f) => f.field === 'sides')!.editable).toBe(false);
    expect(edit(sp, setStyle(sp.text, node, 'shape', 'rounded rectangle'))).toContain('fill=yellow, rounded rectangle]');
    expect(edit(sp, setStyle(sp.text, node, 'innerSep', '4pt'))).toContain('fill=yellow, inner sep=4pt]');
    expect(edit(sp, setStyle(sp.text, node, 'minSize', '1cm'))).toContain('fill=yellow, minimum size=1cm]');
    expect(setStyle(sp.text, node, 'innerSep', '4 parsecs')).toBeNull();
  });
  it('a pattern and its colour', () => {
    const pat = parsePicture(edit(sp, setStyle(sp.text, line, 'pattern', 'north east lines')));
    expect(pat.text).toContain('\\draw[red, thick, pattern=north east lines]');
    expect(edit(pat, setStyle(pat.text, st(pat, '\\draw[red'), 'patternColor', 'blue!50'))).toContain('pattern=north east lines, pattern color=blue!50]');
    expect(edit(pat, setStyle(pat.text, st(pat, '\\draw[red'), 'pattern', null))).toContain('\\draw[red, thick] (0,0)');
  });
  it('a shading: set beside a fill, or in its place when asked; cleared, only its keys go', () => {
    expect(shadingOf(sp.text, shaded)).toEqual({ shading: { kind: 'horizontal', from: 'red', to: 'blue', middle: null, angle: null }, editable: true });
    expect(edit(sp, setShading(sp.text, node, { kind: 'vertical', from: 'white', to: 'blue!30', middle: 'red' }))).toContain('\\node[draw, fill=yellow, top color=white, middle color=red, bottom color=blue!30] (a)');
    expect(edit(sp, setShading(sp.text, node, { kind: 'ball', from: 'orange' }, true))).toContain('\\node[draw, ball color=orange] (a)');
    expect(edit(sp, setShading(sp.text, shaded, null))).toContain('\\draw[fill=green] (0,0) rectangle');
    expect(edit(sp, setShading(sp.text, shaded, { kind: 'vertical', from: 'red', to: 'blue', angle: '30' }))).toContain('\\draw[top color=red, bottom color=blue, shading angle=30, fill=green]');
    expect(shadingOf(sp.text, st(sp, '\\shade')).editable).toBe(false);
    expect(setShading(sp.text, node, { kind: 'ball', from: '\\evil' })).toBeNull();
  });
});

describe('libraries', () => {
  it('what a picture needs, from its options', () => {
    expect(librariesNeeded(PIC)).toEqual([]);
    expect(librariesNeeded('\\begin{tikzpicture}\\draw[-Stealth] (0,0) -- (1,0); \\node[diamond, draw] at (0,0) {}; \\node[right=of a] {}; \\fill[pattern=dots] (0,0) circle (1); \\node[rounded rectangle] {}; \\draw ($(a)!.5!(b)$) -- (0,0);\\end{tikzpicture}')).toEqual(['arrows.meta', 'positioning', 'shapes.geometric', 'shapes.misc', 'patterns', 'calc']);
    expect(librariesNeeded('\\begin{tikzpicture}[>=Latex]\\draw[->,stealth-] (0,0) ellipse (1 and 2);\\end{tikzpicture}')).toEqual(['arrows.meta']);
    // TikZ's own: none
    expect(librariesNeeded('\\begin{tikzpicture}\\draw[->, latex-] (0,0) -- (1,0) node[circle] {}; \\draw (0,0) ellipse [x radius=1, y radius=2];\\end{tikzpicture}')).toEqual([]);
    // a decoration's library, by its name (decorate.ts libraryFor); markings are read only, never added
    expect(librariesNeeded('\\begin{tikzpicture}\\draw[decorate, decoration={snake, amplitude=1mm}] (0,0) -- (1,0);\\end{tikzpicture}')).toEqual(['decorations.pathmorphing']);
    expect(librariesNeeded('\\begin{tikzpicture}\\draw[decorate, decoration=zigzag] (0,0) -- (1,0); \\draw[decorate, decoration={mirror, brace}] (0,1) -- (1,1);\\end{tikzpicture}')).toEqual(['decorations.pathmorphing', 'decorations.pathreplacing']);
    expect(librariesNeeded('\\begin{tikzpicture}\\draw[postaction={decorate}, decoration={markings, mark=at position 0.5 with {\\arrow{>}}}] (0,0) -- (1,0); \\draw[decorate] (0,1) -- (1,1);\\end{tikzpicture}')).toEqual([]);
    // every library at once still passes main's check (its length is the list's)
    expect(TIKZ_LIBRARIES).toContain('decorations.pathreplacing');
  });
  it('where Apply writes them: after the last \\usetikzlibrary, else after tikz, unless loaded', () => {
    const main = '\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{calc}\n% \\usetikzlibrary{patterns}\n\\begin{document}\nx\n\\end{document}\n';
    expect([...preambleLibraries(main)]).toEqual(['calc']);
    const c = usetikzlibraryChange(main, ['calc', 'arrows.meta', 'patterns'])!;
    expect(c.added).toEqual(['arrows.meta', 'patterns']);
    expect(applyReplacements(main, [{ from: c.from, to: c.from, insert: c.insert }])).toContain('\\usetikzlibrary{calc}\n\\usetikzlibrary{arrows.meta,patterns}\n%');
    expect(usetikzlibraryChange(main, ['calc'])).toBeNull();
    const plain = '\\documentclass{article}\n\\usepackage{amsmath}\n\\usepackage[x]{tikz}\n\\usepackage{xcolor}\n\\begin{document}\\end{document}';
    expect(applyReplacements(plain, [{ from: usetikzlibraryChange(plain, ['positioning'])!.from, to: usetikzlibraryChange(plain, ['positioning'])!.from, insert: '\n\\usetikzlibrary{positioning}' }])).toContain('\\usepackage[x]{tikz}\n\\usetikzlibrary{positioning}\n\\usepackage{xcolor}');
    expect(usetikzlibraryChange('no main file', ['calc'])).toBeNull();
    // `shapes` loads shapes.geometric and shapes.misc
    const shapes = '\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{shapes, arrows.meta}\n\\begin{document}\\end{document}';
    expect(usetikzlibraryChange(shapes, ['shapes.geometric', 'shapes.misc', 'arrows.meta'])).toBeNull();
  });
});

describe('whole items', () => {
  const g = parsePicture(String.raw`\begin{tikzpicture}
  \draw (0,0) -- (1,0); % first
  \node[draw] (a) at (2,0) {A};
  \fill (3,0) circle (2pt);
  \begin{scope}
    \draw (0,1) -- (1,1);
    \draw (0,2) -- (1,2);
  \end{scope}
  \begin{scope}[red]
    \draw (0,3) -- (1,3);
  \end{scope}
\end{tikzpicture}`);
  it('delete: an item and its line; a scope with its items', () => {
    expect(edit(g, deleteItems(g, [item(g, '\\node')]))).not.toContain('\\node');
    expect(edit(g, deleteItems(g, [item(g, '\\node')]))).toContain('% first\n  \\fill');
    const sc = g.items.find((x) => x.kind === 'scope')!;
    const out = edit(g, deleteItems(g, [sc, item(g, '\\draw (0,1)')]));
    expect(out).not.toContain('(0,1)');
    expect(out).toContain('\\fill (3,0) circle (2pt);\n  \\begin{scope}[red]');
    // a statement sharing its line: only it, with the blanks before it
    const two = parsePicture('\\begin{tikzpicture}\n  \\draw (0,0) -- (1,0); \\draw (2,0) -- (3,0);\n\\end{tikzpicture}');
    expect(edit(two, deleteItems(two, [two.items[1]!]))).toBe('\\begin{tikzpicture}\n  \\draw (0,0) -- (1,0);\n\\end{tikzpicture}');
  });
  it('duplicate: after the original, moved, its node names new', () => {
    const a = item(g, '\\node');
    const shift = (it: Item): Replacement[] => (it === a ? [{ from: g.text.indexOf('(2,0)', a.span.from) + 1, to: g.text.indexOf('(2,0)', a.span.from) + 4, insert: '2.25,-0.25' }] : []);
    const d = duplicateItems(g, [a], shift);
    const out = edit(g, d.reps);
    expect(out).toContain('{A};\n  \\node[draw] (a1) at (2.25,-0.25) {A};\n  \\fill');
    expect(out.slice(d.starts[0]!)).toMatch(/^\\node\[draw\] \(a1\)/);
  });
  it('order: forward, backward, to the front and back, the lines between kept', () => {
    const fwd = edit(g, reorder(g, item(g, '\\draw (0,0)'), 'forward'));
    expect(fwd).toContain('\\begin{tikzpicture}\n  \\node[draw] (a) at (2,0) {A}; % first\n  \\draw (0,0) -- (1,0);\n  \\fill');
    expect(edit(g, reorder(g, item(g, '\\fill'), 'back'))).toMatch(/^\\begin\{tikzpicture\}\n {2}\\fill \(3,0\) circle \(2pt\); % first\n {2}\\draw \(0,0\) -- \(1,0\);\n {2}\\node/);
    expect(edit(g, reorder(g, item(g, '\\draw (0,1)'), 'forward'))).toContain('\\begin{scope}\n    \\draw (0,2) -- (1,2);\n    \\draw (0,1) -- (1,1);\n  \\end{scope}');
    expect(reorder(g, item(g, '\\draw (0,2)'), 'forward')).toBeNull();
    expect(reorder(g, item(g, '\\draw (0,0)'), 'backward')).toBeNull();
  });
  it('group in a scope where the last was; ungroup a scope without options', () => {
    const r = groupItems(g, [item(g, '\\draw (0,0)'), item(g, '\\fill')])!;
    const out = edit(g, r.reps);
    expect(out).toContain('\\begin{tikzpicture}\n  \\node[draw] (a) at (2,0) {A};\n  \\begin{scope}\n    \\draw (0,0) -- (1,0); % first\n    \\fill (3,0) circle (2pt);\n  \\end{scope}\n  \\begin{scope}\n');
    expect(out.slice(r.at)).toMatch(/^\\begin\{scope\}\n/);
    expect(groupItems(g, [item(g, '\\node'), item(g, '\\draw (0,1)')])).toBeNull();
    const plainScope = g.items.find((x) => x.kind === 'scope' && !x.options)!;
    const un = edit(g, ungroup(g, plainScope as Extract<Item, { kind: 'scope' }>) as Replacement[]);
    expect(un).toContain('\\fill (3,0) circle (2pt);\n  \\draw (0,1) -- (1,1);\n  \\draw (0,2) -- (1,2);\n  \\begin{scope}[red]');
    expect(ungroup(g, g.items.find((x) => x.kind === 'scope' && !!x.options) as Extract<Item, { kind: 'scope' }>)).toEqual({ why: expect.stringMatching(/options/) });
    // grouped, then ungrouped: the text again
    const back = parsePicture(out);
    expect(edit(back, ungroup(back, flatItems(back.items).map((x) => x.item).find((x) => x.kind === 'scope' && x.span.from === r.at) as Extract<Item, { kind: 'scope' }>) as Replacement[])).toContain('\\node[draw] (a) at (2,0) {A};\n  \\draw (0,0) -- (1,0); % first\n  \\fill (3,0) circle (2pt);\n  \\begin{scope}\n');
  });
  it('group is scope.ts wrapItems: side by side, a comment line between kept; an inner scope ungrouped by unwrapScope', () => {
    const q = parsePicture('\\begin{tikzpicture}\n  \\draw (0,0) -- (1,0);\n  % the dot\n  \\fill (3,0) circle (2pt); \\draw (5,0) -- (6,0);\n\\end{tikzpicture}');
    const r = groupItems(q, [q.items[0]!, q.items[1]!])!;
    expect(r.reps).toEqual(wrapItems(q, [q.items[0]!, q.items[1]!]));
    const out = edit(q, r.reps);
    expect(out).toBe('\\begin{tikzpicture}\n  \\begin{scope}\n    \\draw (0,0) -- (1,0);\n    % the dot\n    \\fill (3,0) circle (2pt);\n  \\end{scope}\n  \\draw (5,0) -- (6,0);\n\\end{tikzpicture}');
    expect(out.slice(r.at)).toMatch(/^\\begin\{scope\}\n/);
    const back = parsePicture(out);
    expect(edit(back, ungroup(back, back.items[0] as Extract<Item, { kind: 'scope' }>) as Replacement[])).toBe('\\begin{tikzpicture}\n  \\draw (0,0) -- (1,0);\n  % the dot\n  \\fill (3,0) circle (2pt);\n  \\draw (5,0) -- (6,0);\n\\end{tikzpicture}');
    // not side by side, the earlier sharing its line: gathered before the last, then wrapped
    const g2 = groupItems(q, [q.items[0]!, q.items[2]!])!;
    const out2 = edit(q, g2.reps);
    expect(out2).toBe('\\begin{tikzpicture}\n  % the dot\n  \\fill (3,0) circle (2pt);\n  \\begin{scope}\n    \\draw (0,0) -- (1,0);\n    \\draw (5,0) -- (6,0);\n  \\end{scope}\n\\end{tikzpicture}');
    expect(out2.slice(g2.at)).toMatch(/^\\begin\{scope\}\n/);
  });
});

// ---------------------------------------------------------------- typeset: the round trip

const paperOf = (libs: string[], pic: string): string => `\\documentclass{article}\n\\usepackage{tikz}\n${libs.length ? `\\usetikzlibrary{${libs.join(',')}}\n` : ''}\\begin{document}\nA paper.\n\n${pic}\n\nThe end.\n\\end{document}\n`;

async function typeset(text: string): Promise<{ match: PictureMatch; pic: Picture }> {
  const paper = paperOf(librariesNeeded(text), text);
  const from = paper.indexOf('\\begin{tikzpicture}');
  const run = await typesetPicture(paper, { from, to: from + text.length });
  expect(run.errors).toEqual([]);
  return { match: matchPicture(run.pic, run.marked, readCapture(run.capture)), pic: run.pic };
}
const near = (a: Pt, b: Pt): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.3;

describe.runIf(available())('typeset: what the tools write is editable, its points where they were meant', () => {
  const add = (statement: string): string => applyReplacements(PIC, insertNew(p, statement, null));
  const lastMatch = (r: { match: PictureMatch }) => r.match.items[r.match.items.length - 1]!;
  it('line, rectangle, ellipse, circle, pen', async () => {
    const cases: Array<[string, Pt[]]> = [
      [lineStatement(at(0.5, 2), at(2, 3), { arrows: '-Stealth', color: 'blue!60' }, m), [[0.5 * CM, 2 * CM], [2 * CM, 3 * CM]]],
      [rectangleStatement(at(-1, -1), at(0, -0.5), { corners: 'rounded corners=2pt', fill: 'red!20' }, m), [[-CM, -CM], [0, -0.5 * CM]]],
      [ellipseStatement(at(6, 1), lengthText(FRAME, CM, m.unit, 0.25), lengthText(FRAME, 0.5 * CM, m.unit, 0.25, 1), { pattern: 'crosshatch', patternColor: 'blue' }, m), [[6 * CM, CM]]],
      [ellipseStatement(at(6, 3), lengthText(FRAME, 0.5 * CM, m.unit, 0.25), null, { shading: { kind: 'ball', from: 'orange' } }, m), [[6 * CM, 3 * CM]]],
      [penStatement([{ at: at(0, 4) }, { at: at(1, 5), in: at(0.5, 5), out: at(1.5, 5) }, { at: at(2, 4) }], true, { dash: 'dashed' }, m), [[0, 4 * CM], [0.5 * CM, 5 * CM], [CM, 5 * CM], [1.5 * CM, 5 * CM], [2 * CM, 4 * CM]]],
    ];
    for (const [statement, points] of cases) {
      const text = lossless(add(statement));
      const r = await typeset(text);
      const last = lastMatch(r);
      expect(last.status, `${statement}: ${last.why?.text}`).toBe('editable');
      const got = last.vertices.map((v) => v.canvas);
      for (const want of points) expect(got.some((g2) => near(g2, want)), `${statement}: ${JSON.stringify(want)} in ${JSON.stringify(got)}`).toBe(true);
    }
  });
  it('nodes of every shape, and an edge from a node it named to another', async () => {
    for (const style of [{ shape: 'circle' }, { shape: 'ellipse' }, { shape: 'diamond', fill: 'yellow' }, { shape: 'regular polygon', sides: '5' }, { shape: 'star', sides: '6' }, { shape: 'trapezium' }, { shape: 'isosceles triangle' }, { shape: 'rounded rectangle', innerSep: '4pt', minSize: '1cm' }, { shading: { kind: 'vertical' as const, from: 'white', to: 'blue!30' } }]) {
      const text = lossless(add(nodeStatement(at(1, -2), '$x$', style, m)));
      const r = await typeset(text);
      const last = lastMatch(r);
      expect(last.status, `${JSON.stringify(style)}: ${last.why?.text}`).toBe('editable');
      expect(near(last.nodeMatches[0]!.cap.anchors.center!, [CM, -2 * CM])).toBe(true);
    }
    const named = nameNode(p, nodeSpecs(st(p, '\\node[draw] at'))[0]!)!;
    const text = lossless(applyReplacements(PIC, [...named.reps, ...insertNew(p, edgeStatement(`(${named.name})`, '(b)', '-|', { arrows: '->' }, m), null)]));
    const r = await typeset(text);
    expect(lastMatch(r).status).toBe('editable');
    expect(lastMatch(r).vertices.map((v) => v.draggable)).toEqual([false, false]);
  });
  it('group and ungroup, order: every point stays where it was', async () => {
    const g = parsePicture(PIC);
    const before = (await typeset(PIC)).match.items.flatMap((x) => x.vertices.map((v) => v.canvas));
    const grouped = lossless(applyReplacements(PIC, groupItems(g, [g.items[0]!, g.items[1]!])!.reps));
    const r = await typeset(grouped);
    expect(r.match.items.every((x) => x.status === 'editable')).toBe(true);
    const after = r.match.items.flatMap((x) => x.vertices.map((v) => v.canvas));
    expect(after.length).toBe(before.length);
    for (const v of before) expect(after.some((w) => near(v, w))).toBe(true);
    const ordered = lossless(applyReplacements(PIC, reorder(g, g.items[0]!, 'front')!));
    const o = (await typeset(ordered)).match.items.flatMap((x) => x.vertices.map((v) => v.canvas));
    for (const v of before) expect(o.some((w) => near(v, w))).toBe(true);
  });
});
