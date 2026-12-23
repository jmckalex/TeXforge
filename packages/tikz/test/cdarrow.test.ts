// tikz-cd arrows edited (docs/24 §3.5, §3.6's shift and bend; stage C4's model): drawn in the diagram's
// own manner, retargeted, restarted, reversed with their labels' sides, removed with the arrows that
// end at their labels' names; shift, bend and any key. Over the corpus, every such edit on every arrow
// makes the graph asked for (by the cells' text) with every arrow whole. With TeX: the oracle (§3.9)
// on edits of the corpus, the edited arrow between the cells asked for and the others as they were.
import { describe, expect, it } from 'vitest';
import {
  arrowBend, arrowShift, boundPairs, checkEdit, diagramCells, drawArrow, matchDiagram, readCapture, removeArrow, restartArrow, retargetArrow, reverseArrow, setArrowBend, setArrowKey,
  setArrowShift, toggleLabelSide,
} from '../src/index.ts';
import type { Diagram, Place, Removal, Replacement } from '../src/index.ts';
import { apply, arrowEntry, cellText, corpusDiagrams, graphOf, paragraph, random, read } from './cdtext.ts';
import { available, typesetPicture } from './typeset.ts';

const P = (row: number, column: number): Place => ({ row, column });
const SQ = '\\begin{tikzcd}\n  A \\arrow[r, "f"] \\arrow[d, "g"\'] & B \\arrow[d, "h"] \\\\\n  C \\arrow[r, "k" swap] & D\n\\end{tikzcd}';
const OLD = '\\begin{tikzcd}\n  A \\arrow{r}{f} \\dar[swap]{g} & B \\dar{h} \\\\\n  C \\rar{k} & D\n\\end{tikzcd}';
const ABS = '\\begin{tikzcd}\n\tA & B \\\\\n\tC & D\n\t\\arrow["f", from=1-1, to=1-2]\n\t\\arrow["g"\', from=1-1, to=2-1]\n\\end{tikzcd}';
const TWO = '\\begin{tikzcd} A \\arrow[r, bend left, ""{name=U, below}] \\arrow[r, bend right, ""{name=D}] & B \\arrow[Rightarrow, from=U, to=D] \\end{tikzcd}';
const edit = (t: string, reps: Replacement[] | Removal | null): string | null => (reps ? apply(t, Array.isArray(reps) ? reps : reps.replacements) : null);
const line = (t: string | null, k: number): string | undefined => t?.split('\n')[k];

describe('drawing (§3.5)', () => {
  it("relative: in the start's cell after its last arrow, with letters; on a line of its own when its arrows are", () => {
    const d = read(SQ);
    expect(line(edit(SQ, drawArrow(d, P(1, 1), P(2, 2))), 1)).toBe('  A \\arrow[r, "f"] \\arrow[d, "g"\'] \\arrow[dr] & B \\arrow[d, "h"] \\\\');
    expect(line(edit(SQ, drawArrow(d, P(2, 2), P(1, 1))), 2)).toBe('  C \\arrow[r, "k" swap] & D \\arrow[ul]');
    const t = '\\begin{tikzcd}\n  A\n    \\arrow[r]\n    \\arrow[d]\n  & B \\\\\n  C\n\\end{tikzcd}';
    expect(edit(t, drawArrow(read(t), P(1, 1), P(2, 1)))).toBe('\\begin{tikzcd}\n  A\n    \\arrow[r]\n    \\arrow[d]\n    \\arrow[d]\n  & B \\\\\n  C\n\\end{tikzcd}');
    const ar = '\\begin{tikzcd} A \\ar[r] & B \\end{tikzcd}';
    expect(edit(ar, drawArrow(read(ar), P(1, 2), P(1, 1)))).toBe('\\begin{tikzcd} A \\ar[r] & B \\ar[l] \\end{tikzcd}');
  });
  it('a loop on the side asked; absolute: after the last arrow on a line of its own', () => {
    expect(line(edit(SQ, drawArrow(read(SQ), P(1, 2), P(1, 2), { loop: 'right' })), 1)).toContain('B \\arrow[d, "h"] \\arrow[loop right] \\\\');
    expect(edit(ABS, drawArrow(read(ABS), P(1, 2), P(2, 2)))).toBe(`${ABS.slice(0, -'\n\\end{tikzcd}'.length)}\n\t\\arrow[from=1-2, to=2-2]\n\\end{tikzcd}`);
  });
  it('nothing from or to a place without a cell', () => {
    const d = read('\\begin{tikzcd} A & \\\\ & B \\end{tikzcd}');
    expect(drawArrow(d, P(1, 1), P(1, 2))).toBeNull();
    expect(drawArrow(d, P(1, 1), P(3, 3))).toBeNull();
    expect(drawArrow(d, P(1, 1), P(2, 2))).not.toBeNull();
  });
});

describe('retarget, restart, reverse, remove (§3.5)', () => {
  it('retarget: rule R with the target moved and the home kept; a name becomes letters', () => {
    const d = read(SQ);
    expect(line(edit(SQ, retargetArrow(d, d.arrows[0]!, P(2, 2))), 1)).toBe('  A \\arrow[rd, "f"] \\arrow[d, "g"\'] & B \\arrow[d, "h"] \\\\');
    expect(retargetArrow(d, d.arrows[0]!, P(1, 1))).toBeNull();
    expect(retargetArrow(d, d.arrows[0]!, P(1, 2))).toEqual([]);
    const o = read(OLD);
    expect(line(edit(OLD, retargetArrow(o, o.arrows[0]!, P(2, 2))), 1)).toBe('  A \\arrow{rd}{f} \\dar[swap]{g} & B \\dar{h} \\\\');
    const n = '\\begin{tikzcd} A \\arrow[to=Z] & |[alias=Z]| B \\\\ C \\end{tikzcd}';
    const nd = read(n);
    expect(edit(n, retargetArrow(nd, nd.arrows[0]!, P(2, 1)))).toBe('\\begin{tikzcd} A \\arrow[to=d] & |[alias=Z]| B \\\\ C \\end{tikzcd}');
  });
  it("restart: written in the new start's cell; in an absolute diagram only from= changes", () => {
    const d = read(SQ);
    expect(edit(SQ, restartArrow(d, d.arrows[2]!, P(1, 1)))).toBe('\\begin{tikzcd}\n  A \\arrow[r, "f"] \\arrow[d, "g"\'] \\arrow[dr, "h"] & B \\\\\n  C \\arrow[r, "k" swap] & D\n\\end{tikzcd}');
    const a = read(ABS);
    expect(line(edit(ABS, restartArrow(a, a.arrows[0]!, P(2, 2))), 3)).toBe('\t\\arrow["f", from=2-2, to=1-2]');
    expect(restartArrow(d, d.arrows[0]!, P(1, 2))).toBeNull();
  });
  it('reverse: the ends exchanged, the old target its home, each label to the other side', () => {
    const d = read(SQ);
    expect(edit(SQ, reverseArrow(d, d.arrows[0]!))).toBe('\\begin{tikzcd}\n  A \\arrow[d, "g"\'] & B \\arrow[l, "f"\'] \\arrow[d, "h"] \\\\\n  C \\arrow[r, "k" swap] & D\n\\end{tikzcd}');
    expect(edit(SQ, reverseArrow(d, d.arrows[1]!))).toContain('  C \\arrow[u, "g"] \\arrow[r, "k" swap] & D');
    expect(edit(SQ, reverseArrow(d, d.arrows[3]!))).toContain('  C & D \\arrow[l, "k"]');
    const o = read(OLD);
    expect(edit(OLD, reverseArrow(o, o.arrows[0]!))).toContain('  A \\dar[swap]{g} & B \\arrow{l}[swap]{f} \\dar{h} \\\\');
    expect(edit(OLD, reverseArrow(o, o.arrows[1]!))).toContain('  C \\uar{g} \\rar{k} & D');
    const a = read(ABS);
    expect(line(edit(ABS, reverseArrow(a, a.arrows[0]!)), 3)).toBe('\t\\arrow["f"\', from=1-2, to=1-1]');
    const two = read(TWO);
    expect(edit(TWO, reverseArrow(two, two.arrows[2]!))).toContain('\\arrow[Rightarrow, from=D, to=U]');
  });
  it("a label's side: its ' or swap word, the older [swap]", () => {
    const t = '\\begin{tikzcd} A \\arrow[r, "a", "b"\', "c" swap, "d" {near end, swap}, "e" {swap, near end}] \\arrow{d}{x} \\arrow{d}[swap]{y} \\arrow{d}[red]{z} & B \\\\ C \\end{tikzcd}';
    const d = read(t);
    const flip = (i: number, k: number) => edit(t, toggleLabelSide(d, d.arrows[i]!.labels[k]!))!.slice(15, -12);
    expect(flip(0, 0)).toContain('"a"\', "b"\'');
    expect(flip(0, 1)).toContain('"a", "b", "c"');
    expect(flip(0, 2)).toContain('"c", "d"');
    expect(flip(0, 3)).toContain('"d" {near end}, "e"');
    expect(flip(0, 4)).toContain('"e" {near end}]');
    expect(flip(1, 0)).toContain('\\arrow{d}[swap]{x}');
    expect(flip(2, 0)).toContain('\\arrow{d}{y}');
    expect(flip(3, 0)).toContain('\\arrow{d}[swap, red]{z}');
  });
  it("remove: with the blanks before it, the arrows at its labels' names with it; a bare cell an arrow ends at keeps {}", () => {
    const d = read(SQ);
    expect(line(edit(SQ, removeArrow(d, d.arrows[2]!)), 1)).toBe('  A \\arrow[r, "f"] \\arrow[d, "g"\'] & B \\\\');
    const two = read(TWO);
    const r = removeArrow(two, two.arrows[0]!)!;
    expect(r.removed.length).toBe(2);
    expect(edit(TWO, r)).toBe('\\begin{tikzcd} A \\arrow[r, bend right, ""{name=D}] & B \\end{tikzcd}');
    const a = read(ABS);
    expect(edit(ABS, removeArrow(a, a.arrows[1]!))).toBe('\\begin{tikzcd}\n\tA & B \\\\\n\tC & D\n\t\\arrow["f", from=1-1, to=1-2]\n\\end{tikzcd}');
    const bare = '\\begin{tikzcd} A & \\arrow[l] \\\\ C \\arrow[ru] \\end{tikzcd}';
    const b = read(bare);
    expect(edit(bare, removeArrow(b, b.arrows[0]!))).toBe('\\begin{tikzcd} A & {} \\\\ C \\arrow[ru] \\end{tikzcd}');
  });
});

describe('shift, bend and keys (§3.6)', () => {
  it("shift in tikz-cd's steps or free; read back; none at zero", () => {
    const d = read(SQ);
    const f = d.arrows[0]!;
    expect(edit(SQ, setArrowShift(d, f, 1))).toContain('\\arrow[r, "f", shift left]');
    expect(edit(SQ, setArrowShift(d, f, -2))).toContain('\\arrow[r, "f", shift right=2]');
    expect(edit(SQ, setArrowShift(d, f, '1.3ex'))).toContain('\\arrow[r, "f", shift left=1.3ex]');
    expect(edit(SQ, setArrowShift(d, f, '-1.3ex'))).toContain('\\arrow[r, "f", shift right=1.3ex]');
    expect(setArrowShift(d, f, 'wide')).toBeNull();
    const t = '\\begin{tikzcd} A \\arrow[r, shift left, shift left=2] \\arrow[r, shift right=0.5ex] \\arrow[r] & B \\end{tikzcd}';
    const e = read(t);
    expect(arrowShift(e, e.arrows[0]!)).toEqual({ steps: 3 });
    expect(arrowShift(e, e.arrows[1]!)).toEqual({ text: 'shift right=0.5ex' });
    expect(arrowShift(e, e.arrows[2]!)).toBeNull();
    expect(edit(t, setArrowShift(e, e.arrows[0]!, 0))).toBe('\\begin{tikzcd} A \\arrow[r] \\arrow[r, shift right=0.5ex] \\arrow[r] & B \\end{tikzcd}');
    expect(edit(t, setArrowShift(e, e.arrows[0]!, -1))).toBe('\\begin{tikzcd} A \\arrow[r, shift right] \\arrow[r, shift right=0.5ex] \\arrow[r] & B \\end{tikzcd}');
    const o = read(OLD);
    expect(edit(OLD, setArrowShift(o, o.arrows[2]!, 1))).toContain('B \\dar[shift left]{h}');
    const s = read('\\begin{tikzcd} A \\rar[shift left]{f} & B \\end{tikzcd}');
    expect(edit(s.text, setArrowShift(s, s.arrows[0]!, 0))).toBe('\\begin{tikzcd} A \\rar{f} & B \\end{tikzcd}');
  });
  it('bend in degrees, left positive; read back; any key set or removed', () => {
    const d = read(SQ);
    const f = d.arrows[0]!;
    expect(edit(SQ, setArrowBend(d, f, 40))).toContain('\\arrow[r, "f", bend left=40]');
    expect(edit(SQ, setArrowBend(d, f, -25))).toContain('\\arrow[r, "f", bend right=25]');
    const t = '\\begin{tikzcd} A \\arrow[r, bend left] \\arrow[r, bend right=50, dashed] & B \\end{tikzcd}';
    const e = read(t);
    expect(arrowBend(e, e.arrows[0]!)).toBe(30);
    expect(arrowBend(e, e.arrows[1]!)).toBe(-50);
    expect(arrowBend(d, f)).toBeNull();
    expect(edit(t, setArrowBend(e, e.arrows[1]!, 0))).toBe('\\begin{tikzcd} A \\arrow[r, bend left] \\arrow[r, dashed] & B \\end{tikzcd}');
    expect(edit(t, setArrowKey(e, e.arrows[1]!, 'dashed', null))).toBe('\\begin{tikzcd} A \\arrow[r, bend left] \\arrow[r, bend right=50] & B \\end{tikzcd}');
    expect(edit(t, setArrowKey(e, e.arrows[0]!, 'looseness', '1.5'))).toContain('\\arrow[r, bend left, looseness=1.5]');
    expect(edit(t, setArrowKey(e, e.arrows[0]!, 'start anchor', '{[xshift=1ex]east}'))).toContain('start anchor={[xshift=1ex]east}');
  });
});

describe('the corpus without TeX', () => {
  it('every arrow edit on every arrow makes the graph asked for, every arrow whole', () => {
    let checked = 0;
    for (const x of corpusDiagrams()) {
      const d = x.d;
      const cells = diagramCells(d).filter((c) => !c.empty);
      const g0 = graphOf(d);
      const entry = (s: Place, t: Place, labels: string) => `[${cellText(d, s.row, s.column)}] -> [${cellText(d, t.row, t.column)}] {${labels}}`;
      const check = (why: string, res: Replacement[] | Removal | null, expected: string[]) => {
        if (!res) return;
        const e = read(apply(x.text, Array.isArray(res) ? res : res.replacements));
        expect(e.arrows.every((a) => a.whole), why).toBe(true);
        expect(paragraph(e), why).toBe(false);
        expect(graphOf(e), why).toEqual([...expected].sort());
        checked++;
      };
      const why = (s: string) => `${x.name} #${x.n} ${s}`;
      for (const a of cells) for (const b of cells) check(why(`draw ${a.row}-${a.column} to ${b.row}-${b.column}`), drawArrow(d, a, b), [...g0, entry(a, b, '')]);
      d.arrows.forEach((a, i) => {
        const without = [...g0];
        without.splice(without.indexOf(arrowEntry(d, a)), 1);
        const labels = a.labels.map((l) => d.text.slice(l.text.from, l.text.to)).join('|');
        const s = a.start.kind === 'place' ? P(a.start.row, a.start.column) : null;
        const t = a.target.kind === 'place' ? P(a.target.row, a.target.column) : null;
        for (const c of cells) {
          if (s) check(why(`retarget ${i + 1} to ${c.row}-${c.column}`), retargetArrow(d, a, c), [...without, entry(s, c, labels)]);
          if (t) check(why(`restart ${i + 1} at ${c.row}-${c.column}`), restartArrow(d, a, c), [...without, entry(c, t, labels)]);
        }
        if (s && t) check(why(`reverse ${i + 1}`), reverseArrow(d, a), [...without, entry(t, s, labels)]);
        const r = removeArrow(d, a);
        check(why(`remove ${i + 1}`), r, r ? graphOf(d, new Set(r.removed)) : []);
        check(why(`shift ${i + 1}`), setArrowShift(d, a, -2), g0);
        check(why(`bend ${i + 1}`), setArrowBend(d, a, 35), g0);
      });
    }
    expect(checked).toBeGreaterThan(5000);
  });
});

describe.skipIf(!available())('the oracle (§3.9) on arrow edits, with TeX', () => {
  it('the corpus: a draw, a retarget, a restart, a reverse and a removal on diagrams of each paper', async () => {
    const r = random(11);
    const run = async (x: { paper: string; at: { from: number; to: number } }, text?: string) => {
      const out = await typesetPicture(x.paper, x.at, text === undefined ? {} : { replace: text });
      expect(out.errors).toEqual([]);
      return matchDiagram(read(text ?? x.paper.slice(x.at.from, x.at.to)), readCapture(out.capture));
    };
    let passed = 0;
    for (const [n, x] of corpusDiagrams().entries()) {
      if (n % 2 === 1 || x.d.arrows.length === 0) continue;
      const d: Diagram = x.d;
      const m0 = await run(x);
      if (m0.mode !== 'editable') continue;
      const bound = boundPairs(d, m0);
      const cells = diagramCells(d).filter((c) => !c.empty);
      const i = r.int(0, d.arrows.length - 1);
      const a = d.arrows[i]!;
      const s = a.start.kind === 'place' ? P(a.start.row, a.start.column) : null;
      const t = a.target.kind === 'place' ? P(a.target.row, a.target.column) : null;
      const c = r.pick(cells);
      const c2 = r.pick(cells);
      const tries: Array<[string, Replacement[] | Removal | null, Parameters<typeof checkEdit>[2]]> = [
        ['draw', drawArrow(d, c, c2), { added: 1, joins: [[c, c2]] }],
        ['retarget', s && retargetArrow(d, a, c), { changed: [i], joins: s ? [[s, c]] : [] }],
        ['restart', t && restartArrow(d, a, c, bound), { changed: [i], joins: t ? [[c, t]] : [] }],
        ['reverse', s && t && reverseArrow(d, a, bound), { changed: [i], joins: s && t ? [[t, s]] : [] }],
      ];
      const rm = removeArrow(d, a);
      if (rm) tries.push(['remove', rm, { removed: rm.removed.map((y) => d.arrows.indexOf(y)) }]);
      for (const [what, res, o] of tries) {
        if (!res || (Array.isArray(res) && res.length === 0)) continue;
        const text = apply(x.text, Array.isArray(res) ? res : res.replacements);
        const m1 = await run(x, text);
        expect(checkEdit(m0, m1, { ...o, bound: what === 'draw' ? undefined : bound }), `${x.name} #${x.n} ${what} ${i + 1}\n${text}`).toEqual({ ok: true, why: null });
        passed++;
      }
    }
    expect(passed).toBeGreaterThan(80);
  }, 600_000);
});
