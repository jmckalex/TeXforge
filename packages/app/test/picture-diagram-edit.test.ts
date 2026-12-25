/**
 * The diagram mode's edits (src/picture/diagram-edit.ts; docs/24 §3, stages C3 to C5's window
 * halves): what each gesture, key and Inspector control writes, the words of the status line, what
 * stays selected, and the refusals; with TeX (needs MPTIKZ_DIR, else skipped), each edit of the grid
 * as the window makes it, held to the next run by tikz `checkEdit`, as the window holds it.
 */

import { describe, expect, it } from 'vitest';
import { applyReplacements, checkEdit, matchDiagram, readCapture, readDiagram, type Diagram } from '@texforge/tikz';
import { available, typesetPicture } from '../../tikz/test/typeset.ts';
import * as E from '../src/picture/diagram-edit.ts';


const SQUARE = String.raw`\begin{tikzcd}
  A \arrow[r, "f"] \arrow[d, "g"'] & B \arrow[d, "h"] \\
  C \arrow[r, "k"'] & D
\end{tikzcd}`;

const NONE: E.EditContext = { match: null };
const sq = (): Diagram => readDiagram(SQUARE)!;
/** The text after an edit, or the refusal's words. */
function after(d: Diagram, o: E.EditOutcome): string {
  if ('refused' in o) return `refused: ${o.refused}`;
  return applyReplacements(d.text, o.reps);
}
const ok = (o: E.EditOutcome): Exclude<E.EditOutcome, { refused: string }> => {
  if ('refused' in o) throw new Error(o.refused);
  return o;
};

describe('C3: the grid', () => {
  it('a cell’s text: in place, in a place beyond the grid, refused when it cannot be held', () => {
    const d = sq();
    expect(after(d, E.cellText(d, { row: 1, column: 2 }, 'B\'')).split('\n')[1]).toBe('  A \\arrow[r, "f"] \\arrow[d, "g"\'] & B\' \\arrow[d, "h"] \\\\');
    const o = ok(E.cellText(d, { row: 1, column: 3 }, 'E'));
    expect(o.words).toBe('Cell 1-3: E');
    expect(o.select).toEqual({ kind: 'cell', row: 1, column: 3 });
    expect(readDiagram(applyReplacements(d.text, o.reps))!.columns).toBe(3);
    expect(after(d, E.cellText(d, { row: 1, column: 1 }, 'x & y'))).toBe('refused: Not changed: a separator outside braces');
    expect(after(d, E.cellText(d, { row: 1, column: 1 }, '{x'))).toMatch(/^refused: Not changed: an opening brace/);
    // emptied: arrows touch it, so it keeps them as {}
    expect(after(d, E.cellText(d, { row: 2, column: 2 }, '')).split('\n')[2]).toBe('  C \\arrow[r, "k"\'] & {}');
    const mixed = readDiagram('\\begin{tikzcd} A \\arrow[r] x & B \\end{tikzcd}')!;
    expect(after(mixed, E.cellText(mixed, { row: 1, column: 1 }, 'Y'))).toMatch(/in pieces/);
  });

  it('rows and columns: inserted before one (the arrows across lengthened), removed with their arrows', () => {
    const d = sq();
    const ins = ok(E.insertLine(d, 'row', 2));
    expect(ins.words).toBe('A row inserted before row 2');
    expect(ins.check).toEqual({});
    const d2 = readDiagram(applyReplacements(d.text, ins.reps))!;
    expect(d2.rows.length).toBe(3);
    expect(d2.text).toContain('\\arrow[dd, "g"\']');
    expect(after(d, E.insertLine(d, 'column', 3))).toMatch(/^refused/);
    const rm = ok(E.removeLine(d, 'column', 2, NONE));
    expect(rm.words).toBe('Column 2 removed, with 3 arrows');
    expect(rm.check?.removed).toEqual([0, 2, 3]);
    expect(readDiagram(applyReplacements(d.text, rm.reps))!.columns).toBe(1);
    const one = readDiagram('\\begin{tikzcd} A \\end{tikzcd}')!;
    expect(after(one, E.removeLine(one, 'row', 1, NONE))).toBe('refused: The only row cannot be removed');
  });

  it('a cell moved to an empty place, or exchanged with another; emptied with its arrows', () => {
    const d = sq();
    const ex = ok(E.moveCell(d, { row: 1, column: 1 }, { row: 2, column: 2 }, NONE));
    expect(ex.words).toBe('Cells 1-1 and 2-2 exchanged');
    expect(ex.select).toEqual({ kind: 'cell', row: 2, column: 2 });
    expect(ex.check?.bound).toBeTypeOf('function');
    const mv = ok(E.moveCell(d, { row: 2, column: 2 }, { row: 2, column: 3 }, NONE));
    expect(mv.words).toBe('Cell 2-2 moved to 2-3');
    expect(E.moveCell(d, { row: 1, column: 1 }, { row: 1, column: 1 }, NONE)).toEqual({ reps: [], words: '' });
    const cl = ok(E.clearCell(d, { row: 1, column: 2 }, NONE));
    expect(cl.words).toBe('Cell 1-2 emptied, with 2 arrows');
  });

  it('separations, a gap, the diagram’s options', () => {
    const d = sq();
    expect(after(d, E.separation(d, 'column', 'large'))).toContain('\\begin{tikzcd}[column sep=large]');
    expect(ok(E.separation(d, 'row', null)).reps).toEqual([]);
    expect(after(d, E.gap(d, 'row', 1, '1ex'))).toContain('\\\\[1ex]');
    expect(after(d, E.gap(d, 'column', 1, '2em'))).toContain('&[2em]');
    expect(after(d, E.option(d, 'cramped', true))).toContain('\\begin{tikzcd}[cramped]');
  });
});

describe('C4: arrows', () => {
  it('drawn cell to cell (the new arrow selected), a loop, refused to or from an empty place', () => {
    const d = sq();
    const o = ok(E.draw(d, { row: 1, column: 1 }, { row: 2, column: 2 }));
    expect(o.words).toBe('An arrow from 1-1 to 2-2');
    expect(o.check).toEqual({ added: 1, joins: [[{ row: 1, column: 1 }, { row: 2, column: 2 }]] });
    expect(o.select).toBe(E.WRITTEN);
    const d2 = readDiagram(applyReplacements(d.text, o.reps))!;
    const i = E.writtenArrow(d2, o.reps)!;
    expect(d2.text.slice(d2.arrows[i]!.span.from, d2.arrows[i]!.span.to)).toBe('\\arrow[dr]');
    const loop = ok(E.draw(d, { row: 2, column: 2 }, { row: 2, column: 2 }, 'above'));
    expect(loop.words).toBe('A loop at 2-2');
    expect(applyReplacements(d.text, loop.reps)).toContain('\\arrow[loop above]');
    expect(loop.check?.joins).toEqual([]);
    expect(after(d, E.draw(d, { row: 1, column: 1 }, { row: 3, column: 3 }))).toBe('refused: An arrow ends at a cell: 3-3 is empty');
  });

  it('an end moved, reversed, removed; shift and bend', () => {
    const d = sq();
    const t = ok(E.moveEnd(d, 0, 'target', { row: 2, column: 2 }, NONE));
    expect(t.words).toBe('The arrow’s target is 2-2 now');
    expect(t.check).toEqual({ changed: [0], joins: [[{ row: 1, column: 1 }, { row: 2, column: 2 }]] });
    expect(applyReplacements(d.text, t.reps)).toContain('\\arrow[rd, "f"]');
    expect(E.moveEnd(d, 0, 'target', { row: 1, column: 2 }, NONE)).toEqual({ reps: [], words: '' });
    const r = ok(E.reverse(d, 0, NONE));
    expect(r.check?.joins).toEqual([[{ row: 1, column: 2 }, { row: 1, column: 1 }]]);
    const rm = ok(E.removeOne(d, 3));
    expect(rm.check).toEqual({ removed: [3] });
    expect(after(d, E.shift(d, 0, 2))).toContain('\\arrow[r, "f", shift left=2]');
    expect(after(d, E.shift(d, 0, -1))).toContain('shift right');
    expect(ok(E.shift(d, 0, '1.3ex')).words).toBe('Shifted 1.3ex');
    expect(after(d, E.bend(d, 0, -30))).toContain('bend right=30');
    expect(ok(E.bend(d, 0, 0)).reps).toEqual([]);
  });
});

describe('C5: labels and styles', () => {
  it('labels: added, typed over, put on a side or on the arrow, flipped, moved along, removed', () => {
    const d = sq();
    expect(after(d, E.labelAdd(d, 3, 'k\''))).toContain('\\arrow[r, "k"\', "k\'"]');
    expect(after(d, E.labelText(d, 0, 0, 'f,g'))).toContain('"{f,g}"');
    const on = after(d, E.labelSide(d, 0, 0, 'on'));
    expect(on).toContain('"f" description');
    const back = readDiagram(on)!;
    expect(after(back, E.labelSide(back, 0, 0, 'right'))).toContain('\\arrow[r, "f"\']');
    expect(after(d, E.flipLabel(d, 1))).toContain('\\arrow[d, "g"]');
    expect(after(d, E.flipLabel(d, 0, 0))).toContain('"f"\'');
    expect(after(d, E.labelPos(d, 0, 0, 0.27, true))).toContain('"f" near start');
    expect(after(d, E.labelPos(d, 0, 0, 0.4, true))).toContain('"f" {pos=0.4}');
    expect(after(d, E.labelRemove(d, 0, 0))).toContain('\\arrow[r]');
    expect(after(d, E.flipLabel(d, 0, 3))).toBe('refused: The arrow has no label to flip');
  });

  it('a label named by a 2-cell is not removed; a 2-cell drawn between two arrows', () => {
    const two = readDiagram(String.raw`\begin{tikzcd}
  A \arrow[r, bend left=50, "f", ""{name=U, below}] \arrow[r, bend right=50, "g"', ""{name=D}] & B
  \arrow[Rightarrow, from=U, to=D, "\alpha"]
\end{tikzcd}`)!;
    expect(after(two, E.labelRemove(two, 0, 1))).toMatch(/^refused: Not removed: its name is an end of 1 arrow/);
    const d = readDiagram(String.raw`\begin{tikzcd}
  A \arrow[r, bend left] \arrow[r, bend right] & B
\end{tikzcd}`)!;
    const o = ok(E.twoCell(d, 0, 1));
    expect(o.select).toBe(E.WRITTEN);
    expect(applyReplacements(d.text, o.reps)).toMatch(/\\arrow\[Rightarrow, from=[^,]+, to=[^\]]+\]/);
  });

  it('the pickers, colour, line width, crossing over', () => {
    const d = sq();
    expect(after(d, E.part(d, 0, 'tail', 'hook'))).toContain('\\arrow[r, "f", hook]');
    expect(after(d, E.part(d, 0, 'line', 'dashed'))).toContain('dashed');
    const named = readDiagram('\\begin{tikzcd} A \\arrow[r, hookrightarrow] & B \\end{tikzcd}')!;
    expect(after(named, E.part(named, 0, 'head', 'two heads'))).toContain('\\arrow[r, hook, two heads]');
    expect(after(d, E.arrowColour(d, 0, 'red', []))).toContain('red');
    expect(after(d, E.cellColour(d, { row: 1, column: 1 }, 'blue', []))).toContain('|[blue]|');
    expect(after(d, E.arrowKey(d, 0, 'line width', '1pt'))).toContain('line width=1pt');
    expect(after(d, E.crossing(d, 0, true, NONE))).toContain('crossing over');
  });

  it('composed: two texts as one replacement', () => {
    expect(E.composed('abcdef', 'abXYef')).toEqual([{ from: 2, to: 4, insert: 'XY' }]);
    expect(E.composed('same', 'same')).toEqual([]);
  });
});

const engine = available();
const paper = (pic: string): string => `\\documentclass{article}\n\\usepackage{tikz-cd}\n\\begin{document}\n\\[\n${pic}\n\\]\n\\end{document}\n`;

describe.skipIf(!engine)('with TeX: the window’s edits of the grid under the oracle', () => {
  async function matchOf(pic: string): Promise<ReturnType<typeof matchDiagram>> {
    const p = paper(pic);
    const from = p.indexOf('\\begin{tikzcd}');
    const r = await typesetPicture(p, { from, to: from + pic.length });
    expect(r.errors).toEqual([]);
    return matchDiagram(readDiagram(pic), readCapture(r.capture));
  }

  it('each edit as the window makes it: typeset, checked as the window checks it, and passed', { timeout: 300_000 }, async () => {
    let text = SQUARE;
    let match = await matchOf(text);
    expect(match.mode).toBe('editable');
    const steps: Array<[string, (d: Diagram, c: E.EditContext) => E.EditOutcome]> = [
      ['a row inserted', (d) => E.insertLine(d, 'row', 2)],
      ['a cell moved', (d, c) => E.moveCell(d, { row: 3, column: 2 }, { row: 2, column: 2 }, c)],
      ['an arrow drawn', (d) => E.draw(d, { row: 1, column: 1 }, { row: 2, column: 2 })],
      ['an end moved', (d, c) => E.moveEnd(d, 0, 'target', { row: 2, column: 2 }, c)],
      ['an arrow reversed', (d, c) => E.reverse(d, 1, c)],
      ['an arrow removed', (d) => E.removeOne(d, 2)],
      ['a column removed', (d, c) => E.removeLine(d, 'column', 2, c)],
    ];
    for (const [what, make] of steps) {
      const d = readDiagram(text)!;
      const o = ok(make(d, { match }));
      expect(o.check, what).toBeDefined();
      const next = applyReplacements(text, o.reps);
      const m2 = await matchOf(next);
      const r = checkEdit(match, m2, o.check!);
      expect(r, `${what}: ${next}`).toEqual({ ok: true, why: null });
      text = next;
      match = m2;
    }
    // an edit that changes what is drawn is refused by the check: a retarget asked of one arrow, checked as another
    const d = readDiagram(text)!;
    const wrong = ok(E.draw(d, { row: 1, column: 1 }, { row: 3, column: 1 }));
    const m3 = await matchOf(applyReplacements(text, wrong.reps));
    expect(checkEdit(match, m3, { added: 1, joins: [[{ row: 1, column: 1 }, { row: 1, column: 1 }]] }).ok).toBe(false);
  });
});
