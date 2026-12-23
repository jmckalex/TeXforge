// tikz-cd labels and styles (docs/24 §3.6, §3.8; stage C5's model): labels added, retyped, put on the
// other side, on the arrow, along it, removed; the head, tail and line pickers over whole names;
// colour; crossing over and the order it makes; 2-cells; the diagram's options. Over the corpus, a
// label added to and removed from every arrow, and every picker's choice, keep every arrow whole and
// the graph as asked. With TeX: these edits typeset with the graph as asked, a 2-cell's arrow joins the
// two names, and crossing over draws the arrow after the one it crosses.
import { describe, expect, it } from 'vitest';
import {
  addLabel, arrowColour, arrowParts, arrowsCrossed, checkEdit, diagramGraph, diagramOption, drawTwoCell, labelPosition, labelUsers, matchDiagram, quotedText, readCapture,
  removeLabel, setArrowColour, setArrowPart, setCellColour, setCrossingOver, setDiagramOption, setLabelColour, setLabelDescription, setLabelOption, setLabelPosition, setLabelSide, setLabelText,
} from '../src/index.ts';
import type { Place, Replacement } from '../src/index.ts';
import { apply, arrowEntry, corpusDiagrams, graphOf, labelTexts, paragraph, random, read } from './cdtext.ts';
import { available, typesetPicture } from './typeset.ts';

const P = (row: number, column: number): Place => ({ row, column });
const SQ = '\\begin{tikzcd}\n  A \\arrow[r, "f"] \\arrow[d] & B \\arrow[d, "h" near end] \\\\\n  C \\arrow[r, "k"\' {pos=0.3, red}] & D\n\\end{tikzcd}';
const OLD = '\\begin{tikzcd} A \\arrow{r}{f} \\rar[swap]{g} \\arrow{d} & B \\end{tikzcd}';
const edit = (t: string, reps: Replacement[] | null): string | null => (reps ? apply(t, reps) : null);
const arrowsOf = (t: string | null): string[] => (t ? read(t).arrows.map((a) => t.slice(a.span.from, a.span.to)) : []);

describe('labels (§3.6)', () => {
  const d = read(SQ);
  const [f, g, h, k] = d.arrows as [never, never, never, never];
  it('added after the last label, else after the ends; braced when the text needs it; the older syntax gets a group', () => {
    expect(arrowsOf(edit(SQ, addLabel(d, f, 'x,y')))[0]).toBe('\\arrow[r, "f", "{x,y}"]');
    expect(arrowsOf(edit(SQ, addLabel(d, g, 'g', { swap: true, options: ['description'] })))[1]).toBe('\\arrow[d, "g"\' description]');
    expect(arrowsOf(edit(SQ, addLabel(d, g, 'g', { options: ['near end', 'red'] })))[1]).toBe('\\arrow[d, "g" {near end, red}]');
    expect(quotedText('a=b')).toBe('{a=b}');
    expect(quotedText('{a,b}')).toBe('{a,b}');
    expect(addLabel(d, f, '{x')).toBeNull();
    const o = read(OLD);
    expect(arrowsOf(edit(OLD, addLabel(o, o.arrows[2]!, 'x', { swap: true })))[2]).toBe('\\arrow{d}[swap]{x}');
    expect(arrowsOf(edit(OLD, addLabel(o, o.arrows[0]!, 'y')))[0]).toBe('\\arrow{r}{f}{y}');
    const bare = read('\\begin{tikzcd} A \\arrow[] & B \\end{tikzcd}');
    expect(arrowsOf(edit(bare.text, addLabel(bare, bare.arrows[0]!, 'f')))[0]).toBe('\\arrow["f"]');
  });
  it('retyped, put on either side, on the arrow, along it', () => {
    expect(arrowsOf(edit(SQ, setLabelText(d, f, 0, '\\phi')))[0]).toBe('\\arrow[r, "\\phi"]');
    expect(arrowsOf(edit(SQ, setLabelSide(d, f, 0, true)))[0]).toBe('\\arrow[r, "f"\']');
    expect(setLabelSide(d, f, 0, false)).toEqual([]);
    expect(arrowsOf(edit(SQ, setLabelSide(d, k, 0, false)))[3]).toBe('\\arrow[r, "k" {pos=0.3, red}]');
    expect(arrowsOf(edit(SQ, setLabelDescription(d, f, 0, true)))[0]).toBe('\\arrow[r, "f" description]');
    expect(arrowsOf(edit(SQ, setLabelDescription(d, h, 0, true)))[2]).toBe('\\arrow[d, "h" {near end, description}]');
    expect(arrowsOf(edit(SQ, setLabelPosition(d, h, 0, null)))[2]).toBe('\\arrow[d, "h"]');
    expect(arrowsOf(edit(SQ, setLabelPosition(d, f, 0, 0.3)))[0]).toBe('\\arrow[r, "f" {pos=0.3}]');
    expect(arrowsOf(edit(SQ, setLabelPosition(d, f, 0, 0.74, { snap: true })))[0]).toBe('\\arrow[r, "f" near end]');
    expect(arrowsOf(edit(SQ, setLabelPosition(d, k, 0, 'near start')))[3]).toBe('\\arrow[r, "k"\' {near start, red}]');
    expect(labelPosition(d, h, 0)).toEqual({ text: 'near end', pos: 0.75 });
    expect(labelPosition(d, k, 0)).toEqual({ text: 'pos=0.3', pos: 0.3 });
    expect(labelPosition(d, f, 0)).toEqual({ text: null, pos: 0.5 });
    expect(arrowsOf(edit(SQ, setLabelOption(d, k, 0, 'red', null)))[3]).toBe('\\arrow[r, "k"\' {pos=0.3}]');
    const o = read(OLD);
    expect(arrowsOf(edit(OLD, setLabelDescription(o, o.arrows[0]!, 0, true)))[0]).toBe('\\arrow{r}[description]{f}');
  });
  it('removed with its comma; the older group with its options; the arrows that end at its name listed first', () => {
    expect(arrowsOf(edit(SQ, removeLabel(d, k, 0)))[3]).toBe('\\arrow[r]');
    const o = read(OLD);
    expect(arrowsOf(edit(OLD, removeLabel(o, o.arrows[0]!, 0)))[0]).toBe('\\arrow{r}');
    const two = read('\\begin{tikzcd} A \\arrow[r, bend left, ""{name=U}] \\arrow[r, bend right, ""{name=D}] & B \\arrow[Rightarrow, from=U, to=D] \\end{tikzcd}');
    expect(labelUsers(two, two.arrows[0]!, 0)).toEqual([two.arrows[2]]);
    expect(labelUsers(two, two.arrows[2]!, 0)).toEqual([]);
  });
});

describe('heads, tails, lines, colour', () => {
  it('the pickers write one key each, whole names shown and replaced by their parts', () => {
    const d = read(SQ);
    expect(arrowsOf(edit(SQ, setArrowPart(d, d.arrows[0]!, 'head', 'two heads')))[0]).toBe('\\arrow[r, "f", two heads]');
    expect(arrowsOf(edit(SQ, setArrowPart(d, d.arrows[1]!, 'line', 'dashed')))[1]).toBe('\\arrow[d, dashed]');
    expect(setArrowPart(d, d.arrows[0]!, 'head', 'hook')).toBeNull();
    const t = '\\begin{tikzcd} A \\arrow[r, hookrightarrow] \\arrow[d, leftarrow] \\arrow[d, dashed, two heads] & B \\\\ C \\end{tikzcd}';
    const w = read(t);
    expect(arrowParts(w, w.arrows[0]!)).toEqual({ head: null, tail: 'hook', line: null });
    expect(arrowParts(w, w.arrows[1]!)).toBeNull();
    expect(arrowParts(w, w.arrows[2]!)).toEqual({ head: 'two heads', tail: null, line: 'dashed' });
    expect(arrowsOf(edit(t, setArrowPart(w, w.arrows[0]!, 'head', 'two heads')))[0]).toBe('\\arrow[r, hook, two heads]');
    expect(arrowsOf(edit(t, setArrowPart(w, w.arrows[0]!, 'tail', null)))[0]).toBe('\\arrow[r]');
    expect(arrowsOf(edit(t, setArrowPart(w, w.arrows[2]!, 'line', 'squiggly')))[2]).toBe('\\arrow[d, squiggly, two heads]');
    expect(setArrowPart(w, w.arrows[1]!, 'head', 'harpoon')).toBeNull();
  });
  it("colour: the arrow's, a label's, a cell's; the document's colours recognised", () => {
    const d = read(SQ);
    expect(arrowsOf(edit(SQ, setArrowColour(d, d.arrows[0]!, 'blue')))[0]).toBe('\\arrow[r, "f", blue]');
    expect(arrowsOf(edit(SQ, setLabelColour(d, d.arrows[3]!, 0, 'blue!50')))[3]).toBe('\\arrow[r, "k"\' {pos=0.3, blue!50}]');
    expect(edit(SQ, setCellColour(d, P(1, 1), 'red'))).toContain('  |[red]| A \\arrow');
    const t = '\\begin{tikzcd} |[myred, alias=X]| A \\arrow[r, myred, dashed] & B \\end{tikzcd}';
    const e = read(t);
    expect(arrowColour(e, e.arrows[0]!, ['myred'])).toBe('myred');
    expect(arrowColour(e, e.arrows[0]!)).toBeNull();
    expect(arrowsOf(edit(t, setArrowColour(e, e.arrows[0]!, null, ['myred'])))[0]).toBe('\\arrow[r, dashed]');
    expect(edit(t, setCellColour(e, P(1, 1), 'teal', ['myred']))).toContain('|[teal, alias=X]| A');
    expect(edit(t, setCellColour(e, P(1, 1), null, ['myred']))).toContain('|[alias=X]| A');
    expect(setArrowColour(e, e.arrows[0]!, 'not a colour')).toBeNull();
  });
});

describe('crossing over, 2-cells, the diagram (§3.6, §3.8)', () => {
  it('crossing over: the key, and the arrow put after the last arrow it crosses', () => {
    const d = read(SQ);
    expect(arrowsOf(edit(SQ, setCrossingOver(d, d.arrows[0]!, true)))[0]).toBe('\\arrow[r, "f", crossing over]');
    // g (A to C) after h (B to D): written in C, its home, after the arrows before h
    expect(edit(SQ, setCrossingOver(d, d.arrows[1]!, true, [2]))).toContain('  C \\arrow[from=u, crossing over] \\arrow[r, "k"\' {pos=0.3, red}] & D');
    const on = read('\\begin{tikzcd} A \\arrow[r, crossing over] & B \\end{tikzcd}');
    expect(arrowsOf(edit(on.text, setCrossingOver(on, on.arrows[0]!, false)))[0]).toBe('\\arrow[r]');
    const named = read('\\begin{tikzcd} A \\arrow[d, ""{name=U}] & B \\arrow[from=U, to=1-1] \\arrow[d] \\\\ C & D \\end{tikzcd}');
    expect(setCrossingOver(named, named.arrows[0]!, true, [2])).toBeNull();
  });
  it("a 2-cell: each arrow named (or lending its label's name), the new arrow after the later one", () => {
    const d = read(SQ);
    expect(arrowsOf(edit(SQ, drawTwoCell(d, d.arrows[0]!, d.arrows[1]!, { label: '\\alpha' }))).slice(0, 3)).toEqual([
      '\\arrow[r, "f", ""{name=p, anchor=center, inner sep=0}]',
      '\\arrow[d, ""{name=q, anchor=center, inner sep=0}]',
      '\\arrow[Rightarrow, from=p, to=q, shorten <=2pt, shorten >=2pt, "\\alpha"]',
    ]);
    const t = '\\begin{tikzcd}\n\tA & B\n\t\\arrow["f", ""{name=p, below}, from=1-1, to=1-2]\n\t\\arrow["g"\', bend right, from=1-1, to=1-2]\n\\end{tikzcd}';
    const e = read(t);
    expect(edit(t, drawTwoCell(e, e.arrows[1]!, e.arrows[0]!))).toBe(
      '\\begin{tikzcd}\n\tA & B\n\t\\arrow["f", ""{name=p, below}, from=1-1, to=1-2]\n\t\\arrow["g"\', ""{name=p1, anchor=center, inner sep=0}, bend right, from=1-1, to=1-2]\n\t\\arrow[Rightarrow, from=p1, to=p, shorten <=2pt, shorten >=2pt]\n\\end{tikzcd}',
    );
    expect(drawTwoCell(d, d.arrows[0]!, d.arrows[0]!)).toBeNull();
  });
  it("the diagram's options: set, changed, removed with the brackets", () => {
    const d = read(SQ);
    expect(edit(SQ, setDiagramOption(d, 'cramped', true))).toMatch(/^\\begin\{tikzcd\}\[cramped\]\n/);
    expect(edit(SQ, setDiagramOption(d, 'cells', 'nodes={draw}'))).toMatch(/^\\begin\{tikzcd\}\[cells=\{nodes=\{draw\}\}\]\n/);
    const t = '\\begin{tikzcd}[cramped, arrow style=tikz] A \\end{tikzcd}';
    const e = read(t);
    expect(diagramOption(e, 'arrow style')).toBe('tikz');
    expect(diagramOption(e, 'cramped')).toBe(true);
    expect(edit(t, setDiagramOption(e, 'cramped', null))).toBe('\\begin{tikzcd}[arrow style=tikz] A \\end{tikzcd}');
    expect(edit(t, setDiagramOption(e, 'arrow style', 'math font'))).toBe('\\begin{tikzcd}[cramped, arrow style=math font] A \\end{tikzcd}');
    const one = read('\\begin{tikzcd}[cramped] A \\end{tikzcd}');
    expect(edit(one.text, setDiagramOption(one, 'cramped', null))).toBe('\\begin{tikzcd} A \\end{tikzcd}');
  });
});

describe('the corpus without TeX', () => {
  it('a label added to and removed from every arrow, every picker choice and colour: every arrow whole, the graph as asked', () => {
    let checked = 0;
    for (const x of corpusDiagrams()) {
      const d = x.d;
      const g0 = graphOf(d);
      const check = (why: string, res: Replacement[] | null, expected: string[]) => {
        if (!res) return;
        const e = read(apply(x.text, res));
        expect(e.arrows.every((a) => a.whole), why).toBe(true);
        expect(paragraph(e), why).toBe(false);
        expect(graphOf(e), why).toEqual([...expected].sort());
        checked++;
      };
      d.arrows.forEach((a, i) => {
        const why = (s: string) => `${x.name} #${x.n} arrow ${i + 1}: ${s}`;
        const without = [...g0];
        without.splice(without.indexOf(arrowEntry(d, a)), 1);
        const labels = labelTexts(d, a);
        // a label is added after the bracket's labels, which come before the older syntax's groups
        const quoted = a.labels.filter((l) => l.form === 'quotes').length;
        const added = a.syntax === 'current' ? [...labels.slice(0, quoted), 'x', ...labels.slice(quoted)] : [...labels, 'x'];
        check(why('label added'), addLabel(d, a, 'x'), [...without, arrowEntry(d, a, added)]);
        a.labels.forEach((_l, k) => {
          if (labelUsers(d, a, k).length === 0) check(why(`label ${k + 1} removed`), removeLabel(d, a, k), [...without, arrowEntry(d, a, [...labels.slice(0, k), ...labels.slice(k + 1)])]);
          check(why(`label ${k + 1} to the right`), setLabelSide(d, a, k, true), g0);
          check(why(`label ${k + 1} on the arrow`), setLabelDescription(d, a, k, true), g0);
          check(why(`label ${k + 1} near end`), setLabelPosition(d, a, k, 0.75, { snap: true }), g0);
        });
        for (const [group, key] of [['head', 'two heads'], ['tail', 'hook'], ['line', 'dashed'], ['line', null]] as const) check(why(`${group} ${key}`), setArrowPart(d, a, group, key), g0);
        check(why('colour'), setArrowColour(d, a, 'blue'), g0);
        check(why('crossing over'), setCrossingOver(d, a, true), g0);
      });
    }
    expect(checked).toBeGreaterThan(2500);
  });
});

describe.skipIf(!available())('labels and styles under the oracle (§3.9), with TeX', () => {
  const doc = (body: string) => {
    const paper = `\\documentclass{article}\n\\usepackage{tikz-cd}\n\\begin{document}\n${body}\n\\end{document}\n`;
    const from = paper.indexOf('\\begin{tikzcd}');
    return { paper, at: { from, to: paper.indexOf('\\end{tikzcd}') + '\\end{tikzcd}'.length } };
  };
  const run = async (x: { paper: string; at: { from: number; to: number } }, text?: string) => {
    const out = await typesetPicture(x.paper, x.at, text === undefined ? {} : { replace: text });
    expect(out.errors).toEqual([]);
    return matchDiagram(read(text ?? x.paper.slice(x.at.from, x.at.to)), readCapture(out.capture));
  };

  it('a 2-cell joins the two names; crossing over draws the arrow after the one it crosses', async () => {
    const x = doc('\\begin{tikzcd} A \\arrow[r, bend left=40, "f"] \\arrow[r, bend right=40, "g"\'] & B \\end{tikzcd}');
    const t0 = x.paper.slice(x.at.from, x.at.to);
    const d = read(t0);
    const m0 = await run(x);
    const t1 = apply(t0, drawTwoCell(d, d.arrows[0]!, d.arrows[1]!, { label: '\\alpha' })!);
    const m1 = await run(x, t1);
    expect(checkEdit(m0, m1, { changed: [0, 1], added: 1 })).toEqual({ ok: true, why: null });
    expect(diagramGraph(m1.capture).filter((e) => e.startsWith('name:p -> name:q'))).toHaveLength(1);
    expect(m1.arrows.every((a) => a.status === 'editable')).toBe(true);
    // the square with crossing diagonals: B to C drawn after A to D, which it crosses
    const sq = doc('\\begin{tikzcd} A \\arrow[dr] & B \\arrow[dl] \\\\ C & D \\end{tikzcd}');
    const s0 = sq.paper.slice(sq.at.from, sq.at.to);
    const e = read(s0);
    const c0 = await run(sq);
    expect(arrowsCrossed(e, e.arrows[0]!, c0)).toEqual([1]);
    const s1 = apply(s0, setCrossingOver(e, e.arrows[0]!, true, arrowsCrossed(e, e.arrows[0]!, c0))!);
    // the first cell not before B's: the target's, as the cube idiom writes it
    expect(s1).toBe('\\begin{tikzcd} A & B \\arrow[dl] \\\\ C & D \\arrow[from=ul, crossing over] \\end{tikzcd}');
    const c1 = await run(sq, s1);
    expect(checkEdit(c0, c1)).toEqual({ ok: true, why: null });
    expect(diagramGraph(c1.capture)[1]).toBe(diagramGraph(c0.capture)[0]);
  }, 60_000);

  it('the corpus: label, side, place, picker and colour edits on diagrams of each paper', async () => {
    const r = random(5);
    let passed = 0;
    for (const [n, x] of corpusDiagrams().entries()) {
      if (n % 3 !== 0 || x.d.arrows.length === 0) continue;
      const d = x.d;
      const m0 = await run(x);
      if (m0.mode !== 'editable') continue;
      const i = r.int(0, d.arrows.length - 1);
      const a = d.arrows[i]!;
      const tries: Array<[string, Replacement[] | null, Parameters<typeof checkEdit>[2]]> = [
        ['label added', addLabel(d, a, 'x'), { changed: [i] }],
        ['head', setArrowPart(d, a, 'head', 'two heads'), {}],
        ['colour', setArrowColour(d, a, 'blue'), {}],
      ];
      if (a.labels.length) tries.push(['side', setLabelSide(d, a, 0, !a.labels[0]!.swap), {}], ['description', setLabelDescription(d, a, 0, true), {}], ['retyped', setLabelText(d, a, 0, 'yy'), { changed: [i] }]);
      for (const [what, res, o] of tries) {
        if (!res || res.length === 0) continue;
        const text = apply(x.text, res);
        const m1 = await run(x, text);
        expect(checkEdit(m0, m1, o), `${x.name} #${x.n} ${what} ${i + 1}\n${text}`).toEqual({ ok: true, why: null });
        passed++;
      }
    }
    expect(passed).toBeGreaterThan(60);
  }, 600_000);
});
