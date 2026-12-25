// tikz-cd edits of the grid (docs/24 §3, stage C3's model): rule R on every form of an end; rows and
// columns inserted and removed; cells moved and exchanged; a cell's text and options; separations.
// Over the corpus, every edit of the grid keeps the graph (by the cells' text) and the arrows whole,
// and a fuzzer runs random sequences of them under that check. With TeX: the oracle (§3.9) on edits
// of the corpus and on random sequences, and the oracle itself refuses a wrong edit and a bound pair
// drawn out of order.
import { describe, expect, it } from 'vitest';
import {
  arrowText, boundPairs, cellTextProblem, checkEdit, clearDiagramCell, combine, deleteDiagramColumn, deleteDiagramRow, diagramCell, diagramCells, diagramGraph, diagramSeparation,
  directionLetters, extendDiagramTo, fixedPlaces, separationText, insertDiagramColumn, insertDiagramRow, matchDiagram, moveDiagramCell, readCapture, setDiagramCellOption, setDiagramCellText, setDiagramGap,
  setDiagramSeparation,
} from '../src/index.ts';
import type { Diagram, Place, Removal, Replacement } from '../src/index.ts';
import { apply, corpusDiagrams, graphOf, median, paragraph, random, read, touched } from './cdtext.ts';
import { available, typesetPicture } from './typeset.ts';

const P = (row: number, column: number): Place => ({ row, column });
const SQ = '\\begin{tikzcd}\n  A \\arrow[r, "f"] \\arrow[d, "g"\'] & B \\arrow[d, "h"] \\\\\n  C \\arrow[r, "k"\'] & D\n\\end{tikzcd}';
const OLD = '\\begin{tikzcd}\n  A \\arrow{r}{f} \\dar[swap]{g} & B \\dar{h} \\\\\n  C \\rar{k} & D\n\\end{tikzcd}';
const ABS = '\\begin{tikzcd}\n\tA & B \\\\\n\tC & D\n\t\\arrow["f", from=1-1, to=1-2]\n\t\\arrow["g"\', from=1-1, to=2-1]\n\t\\arrow[from=1-2, to=2-2]\n\\end{tikzcd}';
const ONE = '\\begin{tikzcd}[ampersand replacement=\\&] A \\arrow[r] \\& B \\\\ C \\& D \\end{tikzcd}';
const edit = (t: string, reps: Replacement[] | Removal | null): string | null => (reps ? apply(t, Array.isArray(reps) ? reps : reps.replacements) : null);
const rule = (t: string, i: number, home: Place, start: Place | null, target: Place | null): string | null => {
  const d = read(t);
  return arrowText(d, d.arrows[i]!, home, start, target);
};

describe('rule R (§3.2)', () => {
  const T = '\\begin{tikzcd} A \\arrow[rd, "f"] \\arrow[r, to=Z] \\arrow[from=1-2, to=2-2] \\arrow{r}{g} \\rar{h} \\drar \\arrow[d] \\ar[r] & B \\\\ C & |[alias=Z]| D \\end{tikzcd}';
  it('letters kept when they make the step, else rewritten in the order the old ones began with', () => {
    expect(directionLetters(1, 2)).toBe('drr');
    expect(directionLetters(1, 2, 'rd')).toBe('rrd');
    expect(directionLetters(-1, -1, 'u')).toBe('ul');
    expect(rule(T, 0, P(1, 1), P(1, 1), P(2, 2))).toBe('\\arrow[rd, "f"]');
    expect(rule(T, 0, P(1, 1), P(1, 1), P(3, 2))).toBe('\\arrow[rdd, "f"]');
  });
  it('a zero step removes the direction entry; the older syntax and short commands cannot say it', () => {
    expect(rule(T, 0, P(1, 2), P(1, 2), P(1, 2))).toBe('\\arrow["f"]');
    expect(rule(T, 3, P(1, 1), P(1, 1), P(1, 1))).toBeNull();
    expect(rule(T, 4, P(1, 1), P(1, 1), P(1, 1))).toBeNull();
    expect(rule('\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}', 0, P(1, 2), P(1, 2), P(1, 2))).toBe('\\arrow[]');
  });
  it('a name is left alone, places renumbered, the older group rewritten in place', () => {
    expect(rule(T, 1, P(1, 1), P(1, 1), null)).toBe('\\arrow[r, to=Z]');
    expect(rule(T, 2, P(1, 1), P(1, 3), P(2, 3))).toBe('\\arrow[from=1-3, to=2-3]');
    expect(rule(T, 3, P(1, 1), P(1, 1), P(2, 1))).toBe('\\arrow{d}{g}');
  });
  it('a short command takes the other short name, else becomes \\arrow{letters} with its label groups', () => {
    expect(rule(T, 4, P(1, 1), P(1, 1), P(2, 2))).toBe('\\drar{h}');
    expect(rule(T, 4, P(1, 1), P(1, 1), P(1, 3))).toBe('\\arrow{rr}{h}');
    expect(rule(T, 5, P(1, 1), P(1, 1), P(1, 2))).toBe('\\rar');
  });
  it('an end the arrow needs is added: from= first, to= last; letters in a relative diagram, places where the arrow has one', () => {
    expect(rule(T, 6, P(1, 1), P(2, 2), P(2, 1))).toBe('\\arrow[from=dr, d]');
    expect(rule(T, 7, P(2, 2), P(1, 1), P(1, 2))).toBe('\\ar[from=ul, u]');
    expect(rule('\\begin{tikzcd} A & B \\arrow[] \\end{tikzcd}', 0, P(1, 2), P(1, 1), P(1, 2))).toBe('\\arrow[from=l]');
    expect(rule('\\begin{tikzcd} A & B \\arrow \\end{tikzcd}', 0, P(1, 2), P(1, 1), P(1, 2))).toBe('\\arrow[from=l]');
    expect(rule(ABS, 0, P(2, 2), P(1, 1), P(2, 1))).toBe('\\arrow["f", from=1-1, to=2-1]');
  });
  it('combine merges an insertion with a replacement at its offset and refuses overlaps', () => {
    expect(combine('abcdef', [{ from: 2, to: 4, insert: 'X' }, { from: 2, to: 2, insert: 'Y' }])).toEqual([{ from: 2, to: 4, insert: 'YX' }]);
    expect(combine('abcdef', [{ from: 2, to: 4, insert: 'X' }, { from: 3, to: 5, insert: 'Y' }])).toBeNull();
    expect(combine('abcdef', [{ from: 2, to: 4, insert: 'cd' }])).toEqual([]);
  });
});

describe('rows and columns (§3.3)', () => {
  it('a column inserted: a separator in each row that reaches it, every arrow across it lengthened', () => {
    const d = read(SQ);
    expect(edit(SQ, insertDiagramColumn(d, 2))).toBe('\\begin{tikzcd}\n  A \\arrow[rr, "f"] \\arrow[d, "g"\'] & & B \\arrow[d, "h"] \\\\\n  C \\arrow[rr, "k"\'] & & D\n\\end{tikzcd}');
    expect(edit(SQ, insertDiagramColumn(d, 1))).toBe('\\begin{tikzcd}\n  & A \\arrow[r, "f"] \\arrow[d, "g"\'] & B \\arrow[d, "h"] \\\\\n  & C \\arrow[r, "k"\'] & D\n\\end{tikzcd}');
    expect(insertDiagramColumn(d, 3)).toBeNull();
    expect(edit(OLD, insertDiagramColumn(read(OLD), 2))).toBe('\\begin{tikzcd}\n  A \\arrow{rr}{f} \\dar[swap]{g} & & B \\dar{h} \\\\\n  C \\arrow{rr}{k} & & D\n\\end{tikzcd}');
    expect(edit(ABS, insertDiagramColumn(read(ABS), 2))).toBe('\\begin{tikzcd}\n\tA & & B \\\\\n\tC & & D\n\t\\arrow["f", from=1-1, to=1-3]\n\t\\arrow["g"\', from=1-1, to=2-1]\n\t\\arrow[from=1-3, to=2-3]\n\\end{tikzcd}');
    expect(edit(ONE, insertDiagramColumn(read(ONE), 1))).toBe('\\begin{tikzcd}[ampersand replacement=\\&] \\& A \\arrow[r] \\& B \\\\ \\& C \\& D \\end{tikzcd}');
  });
  it("a row inserted: a line of separators with the row's indentation, or in the line of a one-line diagram", () => {
    expect(edit(SQ, insertDiagramRow(read(SQ), 2))).toBe('\\begin{tikzcd}\n  A \\arrow[r, "f"] \\arrow[dd, "g"\'] & B \\arrow[dd, "h"] \\\\\n  & \\\\\n  C \\arrow[r, "k"\'] & D\n\\end{tikzcd}');
    expect(edit(SQ, insertDiagramRow(read(SQ), 1))).toBe('\\begin{tikzcd}\n  & \\\\\n  A \\arrow[r, "f"] \\arrow[d, "g"\'] & B \\arrow[d, "h"] \\\\\n  C \\arrow[r, "k"\'] & D\n\\end{tikzcd}');
    expect(edit(OLD, insertDiagramRow(read(OLD), 2))).toBe('\\begin{tikzcd}\n  A \\arrow{r}{f} \\arrow[swap]{dd}{g} & B \\arrow{dd}{h} \\\\\n  & \\\\\n  C \\rar{k} & D\n\\end{tikzcd}');
    expect(edit(ONE, insertDiagramRow(read(ONE), 2))).toBe('\\begin{tikzcd}[ampersand replacement=\\&] A \\arrow[r] \\& B \\\\ \\& \\\\ C \\& D \\end{tikzcd}');
  });
  it('a row or column removed with the arrows that touch it, which the removal names', () => {
    const d = read(SQ);
    const r = deleteDiagramRow(d, 1)!;
    expect(edit(SQ, r)).toBe('\\begin{tikzcd}\n  C \\arrow[r, "k"\'] & D\n\\end{tikzcd}');
    expect(r.removed.map((a) => d.arrows.indexOf(a))).toEqual([0, 1, 2]);
    expect(edit(SQ, deleteDiagramRow(d, 2))).toBe('\\begin{tikzcd}\n  A \\arrow[r, "f"] & B\n\\end{tikzcd}');
    expect(edit(SQ, deleteDiagramColumn(d, 1))).toBe('\\begin{tikzcd}\n  B \\arrow[d, "h"] \\\\\n  D\n\\end{tikzcd}');
    expect(edit(SQ, deleteDiagramColumn(d, 2))).toBe('\\begin{tikzcd}\n  A \\arrow[d, "g"\'] \\\\\n  C\n\\end{tikzcd}');
    expect(edit(ONE, deleteDiagramColumn(read(ONE), 2))).toBe('\\begin{tikzcd}[ampersand replacement=\\&] A \\\\ C \\end{tikzcd}');
    expect(deleteDiagramRow(read('\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}'), 1)).toBeNull();
  });
  it('a removal leaves no blank line (a paragraph in the matrix) and no line end that ends a comment', () => {
    const t = '\\begin{tikzcd}[column sep=large]\n  C \\arrow[r, "F"]\n    & D \\arrow[l, "G"]\n\\end{tikzcd}';
    expect(edit(t, deleteDiagramColumn(read(t), 2))).toBe('\\begin{tikzcd}[column sep=large]\n  C\n\\end{tikzcd}');
    const u = '\\begin{tikzcd}\n  A \\arrow[r] % f\n    & B \\\\\n  C\n\\end{tikzcd}';
    expect(edit(u, deleteDiagramColumn(read(u), 2))).toBe('\\begin{tikzcd}\n  A % f\n \\\\\n  C\n\\end{tikzcd}');
  });
  it("an absolute arrow written in a removed row gets a new home; an arrow ending at a removed cell's name goes too; a last row left empty goes", () => {
    expect(edit(ABS, deleteDiagramRow(read(ABS), 2))).toBe('\\begin{tikzcd}\n\tA & B\n\t\\arrow["f", from=1-1, to=1-2]\n\\end{tikzcd}');
    const t = '\\begin{tikzcd} |[alias=Y]| A & B \\arrow[to=Y] \\arrow[r] & C \\\\ D \\end{tikzcd}';
    const r = deleteDiagramColumn(read(t), 1)!;
    expect(r.removed.length).toBe(1);
    expect(edit(t, r)).toBe('\\begin{tikzcd} B \\arrow[r] & C \\end{tikzcd}');
  });
});

describe('moving a cell (§3.4)', () => {
  it('an exchange: the contents change places, every arrow that touches either gets new letters', () => {
    const d = read(SQ);
    expect(edit(SQ, moveDiagramCell(d, P(1, 2), P(2, 1)))).toBe('\\begin{tikzcd}\n  A \\arrow[d, "f"] \\arrow[r, "g"\'] & C \\arrow[d, "k"\'] \\\\\n  B \\arrow[r, "h"] & D\n\\end{tikzcd}');
    expect(edit(OLD, moveDiagramCell(read(OLD), P(1, 1), P(2, 2)))).toBe('\\begin{tikzcd}\n  D & B \\lar{h} \\\\\n  C \\uar{k} & A \\arrow{u}{f} \\lar[swap]{g}\n\\end{tikzcd}');
  });
  it('a move to an empty place, which extendDiagramTo makes past the end', () => {
    const t = '\\begin{tikzcd} A \\arrow[r] & B \\end{tikzcd}';
    const ext = edit(t, extendDiagramTo(read(t), P(2, 2)))!;
    expect(ext).toBe('\\begin{tikzcd} A \\arrow[r] & B \\\\ & \\end{tikzcd}');
    // the place B leaves at the end of its row goes with its separator
    expect(edit(ext, moveDiagramCell(read(ext), P(1, 2), P(2, 2)))).toBe('\\begin{tikzcd} A \\arrow[rd] \\\\ & B \\end{tikzcd}');
    // or in one edit
    expect(edit(t, moveDiagramCell(read(t), P(1, 2), P(2, 2)))).toBe('\\begin{tikzcd} A \\arrow[rd] \\\\ & B \\end{tikzcd}');
    expect(edit(t, moveDiagramCell(read(t), P(1, 1), P(1, 3)))).toBe('\\begin{tikzcd} & B & A \\arrow[l] \\end{tikzcd}');
    // a new row's first place, which cannot be written empty
    expect(edit(t, moveDiagramCell(read(t), P(1, 2), P(2, 1)))).toBe('\\begin{tikzcd} A \\arrow[d] \\\\ B \\end{tikzcd}');
    const u = '\\begin{tikzcd}\n  A \\arrow[r] & B \\\\\n\\end{tikzcd}';
    expect(edit(u, moveDiagramCell(read(u), P(1, 1), P(2, 1)))).toBe('\\begin{tikzcd}\n  & B \\\\\n  A \\arrow[ru]\n\\end{tikzcd}');
  });
  it("past the end of the last row: the text on the separator's line, before the line's end; moved back, the text as it was", () => {
    // the row's last cell on a line of its own before \end{tikzcd}, before \\, and in a one-line diagram
    const cases: Array<[string, Place, Place, string]> = [
      ['\\begin{tikzcd}\n  A \\arrow[r] & B \\\\\n  C \\arrow[r] & D\n\\end{tikzcd}', P(2, 2), P(2, 3), '\\begin{tikzcd}\n  A \\arrow[r] & B \\\\\n  C \\arrow[rr] & & D\n\\end{tikzcd}'],
      ['\\begin{tikzcd}\n  A \\arrow[r] & B \\\\\n  C \\arrow[r] & D\n\\end{tikzcd}', P(2, 1), P(2, 3), '\\begin{tikzcd}\n  A \\arrow[r] & B \\\\\n  & D & C \\arrow[l]\n\\end{tikzcd}'],
      ['\\begin{tikzcd}\n  A & B \\\\\n  C\n\\end{tikzcd}', P(2, 1), P(2, 3), '\\begin{tikzcd}\n  A & B \\\\\n  & & C\n\\end{tikzcd}'],
      ['\\begin{tikzcd}\n  A & B \\\\\n  C & D \\\\\n\\end{tikzcd}', P(2, 2), P(2, 3), '\\begin{tikzcd}\n  A & B \\\\\n  C & & D \\\\\n\\end{tikzcd}'],
      ['\\begin{tikzcd} A & B \\\\ C & D \\end{tikzcd}', P(2, 2), P(2, 3), '\\begin{tikzcd} A & B \\\\ C & & D \\end{tikzcd}'],
      ['\\begin{tikzcd}\n  A & B \\\\\n  C\n\\end{tikzcd}', P(1, 2), P(2, 2), '\\begin{tikzcd}\n  A \\\\\n  C & B\n\\end{tikzcd}'],
    ];
    for (const [t, from, to, moved] of cases) {
      const out = edit(t, moveDiagramCell(read(t), from, to));
      expect(out, `${from.row}-${from.column} to ${to.row}-${to.column}`).toBe(moved);
      expect(edit(out!, moveDiagramCell(read(out!), to, from)), `and back`).toBe(t);
    }
    // text typed in the last place of a row ending its line goes there too
    const z = '\\begin{tikzcd}\n  X & Y \\\\\n  Z &\n\\end{tikzcd}';
    expect(edit(z, setDiagramCellText(read(z), P(2, 2), 'W'))).toBe('\\begin{tikzcd}\n  X & Y \\\\\n  Z & W\n\\end{tikzcd}');
  });
  it('an absolute diagram: the places renumbered, the arrows stay on their lines', () => {
    expect(edit(ABS, moveDiagramCell(read(ABS), P(1, 1), P(2, 2)))).toBe('\\begin{tikzcd}\n\tD & B \\\\\n\tC & A\n\t\\arrow["f", from=2-2, to=1-2]\n\t\\arrow["g"\', from=2-2, to=2-1]\n\t\\arrow[from=1-2, to=1-1]\n\\end{tikzcd}');
  });
  it('a bound pair keeps its order: the cube idiom writes the later arrow away from its start', () => {
    const t = '\\begin{tikzcd} A \\arrow[d] \\arrow[r] & B \\\\ C \\arrow[from=u, crossing over] & D \\end{tikzcd}';
    const d = read(t);
    // without a run, any two arrows with ink keys are bound
    const out = edit(t, moveDiagramCell(d, P(1, 1), P(1, 2)))!;
    const e = read(out);
    expect(graphOf(e)).toEqual(graphOf(d));
    expect(e.arrows.map((a) => out.slice(a.span.from, a.span.to))).toEqual(['\\arrow[dl]', '\\arrow[l]', '\\arrow[from=ur, crossing over]']);
  });
  it('not offered for an empty source, a place outside the grid, or an arrow shown at either place', () => {
    const d = read(SQ);
    expect(moveDiagramCell(d, P(1, 1), P(4, 1))).toBeNull();
    expect(moveDiagramCell(d, P(1, 1), P(1, 1))).toBeNull();
    expect(moveDiagramCell(d, P(1, 1), P(2, 2), { shown: new Set([d.arrows[2]!]) })).toBeNull();
    expect(moveDiagramCell(d, P(1, 1), P(2, 1), { shown: new Set([d.arrows[2]!]) })).not.toBeNull();
  });
});

describe('cells (§3.7)', () => {
  it("a cell's text set; emptied to {} while arrows touch it; text in a new place adds separators and rows", () => {
    const d = read(SQ);
    expect(edit(SQ, setDiagramCellText(d, P(1, 1), 'X^2'))).toContain('  X^2 \\arrow[r, "f"]');
    expect(edit(SQ, setDiagramCellText(d, P(1, 1), ''))).toContain('  {} \\arrow[r, "f"]');
    expect(edit(SQ, setDiagramCellText(d, P(1, 3), 'E'))).toContain('B \\arrow[d, "h"] & E \\\\');
    expect(edit(SQ, setDiagramCellText(d, P(4, 2), 'F'))).toBe('\\begin{tikzcd}\n  A \\arrow[r, "f"] \\arrow[d, "g"\'] & B \\arrow[d, "h"] \\\\\n  C \\arrow[r, "k"\'] & D \\\\\n  \\\\\n  & F\n\\end{tikzcd}');
    const e = read('\\begin{tikzcd} A & \\arrow[l] \\\\ & C \\end{tikzcd}');
    expect(edit(e.text, setDiagramCellText(e, P(1, 2), 'B'))).toBe('\\begin{tikzcd} A & B \\arrow[l] \\\\ & C \\end{tikzcd}');
    expect(edit(e.text, setDiagramCellText(e, P(2, 1), 'D'))).toBe('\\begin{tikzcd} A & \\arrow[l] \\\\ D & C \\end{tikzcd}');
  });
  it('text a cell cannot hold is not sent; a cell in two pieces is edited in the source', () => {
    const d = read(SQ);
    expect(cellTextProblem(d, 'a & b')).not.toBeNull();
    expect(cellTextProblem(d, '{a & b}')).toBeNull();
    expect(cellTextProblem(d, 'a \\\\ b')).not.toBeNull();
    expect(cellTextProblem(d, '\\frac{a}{b')).not.toBeNull();
    expect(cellTextProblem(d, 'a}')).not.toBeNull();
    expect(setDiagramCellText(d, P(1, 1), '{x')).toBeNull();
    const m = read('\\begin{tikzcd} A \\arrow[r] B & C \\end{tikzcd}');
    expect(diagramCell(m, 1, 1)!.mixed).toBe(true);
    expect(setDiagramCellText(m, P(1, 1), 'X')).toBeNull();
  });
  it('a cell cleared with the arrows that touch it; one written there joining other cells moves', () => {
    const d = read(SQ);
    const r = clearDiagramCell(d, P(1, 2))!;
    expect(edit(SQ, r)).toBe('\\begin{tikzcd}\n  A \\arrow[d, "g"\'] & \\\\\n  C \\arrow[r, "k"\'] & D\n\\end{tikzcd}');
    expect(r.removed.length).toBe(2);
    const t = '\\begin{tikzcd} A & B \\arrow[from=1-1, to=2-1] \\\\ C \\end{tikzcd}';
    expect(edit(t, clearDiagramCell(read(t), P(1, 2)))).toBe('\\begin{tikzcd} A & \\\\ C \\arrow[from=1-1, to=2-1] \\end{tikzcd}');
  });
  it("a cell's options: added, changed, removed with the prefix when the last goes", () => {
    const d = read(SQ);
    expect(edit(SQ, setDiagramCellOption(d, P(1, 1), 'red', true))).toContain('  |[red]| A \\arrow');
    const t = '\\begin{tikzcd} |[alias=X, blue]| A & B \\end{tikzcd}';
    const e = read(t);
    expect(edit(t, setDiagramCellOption(e, P(1, 1), 'alias', 'Y'))).toBe('\\begin{tikzcd} |[alias=Y, blue]| A & B \\end{tikzcd}');
    expect(edit(t, setDiagramCellOption(e, P(1, 1), 'blue', null))).toBe('\\begin{tikzcd} |[alias=X]| A & B \\end{tikzcd}');
    expect(edit(t, setDiagramCellOption(e, P(1, 1), 'draw', true))).toBe('\\begin{tikzcd} |[alias=X, blue, draw]| A & B \\end{tikzcd}');
    const f = read('\\begin{tikzcd} |[red]| A & B \\end{tikzcd}');
    expect(edit(f.text, setDiagramCellOption(f, P(1, 1), 'red', null))).toBe('\\begin{tikzcd} A & B \\end{tikzcd}');
    expect(setDiagramCellOption(d, P(3, 3), 'red', true)).toBeNull();
  });
});

describe('separations (§3.7)', () => {
  it('row sep and column sep of the whole diagram: set, changed, removed; after a sep that would override them', () => {
    const d = read(SQ);
    expect(edit(SQ, setDiagramSeparation(d, 'column', 'huge'))).toMatch(/^\\begin\{tikzcd\}\[column sep=huge\]\n/);
    const t = '\\begin{tikzcd}[column sep=large, row sep=2em] A & B \\end{tikzcd}';
    const e = read(t);
    expect(edit(t, setDiagramSeparation(e, 'column', 'small'))).toBe('\\begin{tikzcd}[column sep=small, row sep=2em] A & B \\end{tikzcd}');
    expect(edit(t, setDiagramSeparation(e, 'row', null))).toBe('\\begin{tikzcd}[column sep=large] A & B \\end{tikzcd}');
    const s = read('\\begin{tikzcd}[column sep=1em, sep=large] A & B \\end{tikzcd}');
    expect(edit(s.text, setDiagramSeparation(s, 'column', 'small'))).toBe('\\begin{tikzcd}[sep=large, column sep=small] A & B \\end{tikzcd}');
    expect(setDiagramSeparation(d, 'row', 'a,b')).toBeNull();
  });
  it('a separation in em when it can be said: a word, em, or a length with the em given', () => {
    expect(diagramSeparation(read(SQ), 'row')).toEqual({ text: 'normal', em: 1.8, written: false });
    expect(diagramSeparation(read('\\begin{tikzcd}[column sep=huge] A \\end{tikzcd}'), 'column')).toEqual({ text: 'huge', em: 4.8, written: true });
    expect(diagramSeparation(read('\\begin{tikzcd}[row sep={2.5em}] A \\end{tikzcd}'), 'row').em).toBe(2.5);
    expect(diagramSeparation(read('\\begin{tikzcd}[row sep=20pt] A \\end{tikzcd}'), 'row', 10).em).toBeCloseTo(2, 5);
    expect(diagramSeparation(read('\\begin{tikzcd}[sep=small] A \\end{tikzcd}'), 'column').em).toBe(1.2);
  });
  it('a drag snaps to the six words; free, em to one decimal or the unit the author wrote', () => {
    const d = read(SQ);
    expect(separationText(d, 'column', 3.9)).toBe('large');
    expect(separationText(d, 'column', 4.3)).toBe('huge');
    expect(separationText(d, 'row', 0.5)).toBe('tiny');
    expect(separationText(d, 'row', 2.34, { free: true })).toBe('2.3em');
    const pt = read('\\begin{tikzcd}[row sep=20pt] A \\end{tikzcd}');
    expect(separationText(pt, 'row', 3, { free: true, emPt: 10 })).toBe('30pt');
    expect(separationText(pt, 'row', 3, { free: true })).toBe('3em');
  });
  it("one gap: &[…] on the first row's separator, \\\\[…] on the row's end", () => {
    const d = read(SQ);
    expect(edit(SQ, setDiagramGap(d, 'column', 1, '2em'))).toContain('\\arrow[d, "g"\'] &[2em] B');
    expect(edit(SQ, setDiagramGap(d, 'row', 1, '1ex'))).toContain('\\arrow[d, "h"] \\\\[1ex]\n');
    const g = read('\\begin{tikzcd} A &[2em] B \\\\[1ex] C \\end{tikzcd}');
    expect(edit(g.text, setDiagramGap(g, 'column', 1, null))).toBe('\\begin{tikzcd} A & B \\\\[1ex] C \\end{tikzcd}');
    expect(edit(g.text, setDiagramGap(g, 'row', 1, null))).toBe('\\begin{tikzcd} A &[2em] B \\\\ C \\end{tikzcd}');
    expect(setDiagramGap(d, 'row', 2, '1ex')).toBeNull();
  });
});

describe('the corpus without TeX', () => {
  const all = corpusDiagrams();
  it('every edit of the grid keeps the graph by cell text and every arrow whole; insertions touch few characters', () => {
    let checked = 0;
    const sizes: number[] = [];
    for (const x of all) {
      const d = x.d;
      const cells = diagramCells(d);
      const edits: Array<[string, Replacement[] | Removal | null]> = [];
      for (let k = 1; k <= d.columns; k++) edits.push([`column ${k}`, insertDiagramColumn(d, k)], [`column ${k} removed`, deleteDiagramColumn(d, k)]);
      for (let k = 1; k <= d.rows.length; k++) edits.push([`row ${k}`, insertDiagramRow(d, k)], [`row ${k} removed`, deleteDiagramRow(d, k)]);
      for (const a of cells) for (const b of cells) if (a !== b && !a.empty) edits.push([`${a.row}-${a.column} to ${b.row}-${b.column}`, moveDiagramCell(d, a, b)]);
      for (const [what, res] of edits) {
        if (!res) continue;
        const reps = Array.isArray(res) ? res : res.replacements;
        if (Array.isArray(res) && !what.includes(' to ')) sizes.push(touched(res));
        const why = `${x.name} #${x.n} ${what}`;
        const e = read(apply(x.text, reps));
        expect(e.arrows.every((a) => a.whole), why).toBe(true);
        expect(paragraph(e), why).toBe(false);
        expect(graphOf(e), why).toEqual(graphOf(d, new Set(Array.isArray(res) ? [] : res.removed)));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(1900);
    // §3.3's measure: the median insertion of a row or column replaces or inserts few characters
    expect(median(sizes)).toBeLessThanOrEqual(12);
  });

  it('a fuzzer: random sequences of edits of the grid, each step checked', () => {
    const r = random(20261223);
    let steps = 0;
    for (const x of all) {
      if (diagramCells(x.d).some((c) => c.mixed)) continue;
      for (let seq = 0; seq < 3; seq++) {
        // each cell's text made unique (so that the graph by text names cells), with the cell edit itself
        let t = x.text;
        let token = 0;
        for (const c of diagramCells(x.d).filter((c) => !c.empty).reverse()) {
          const reps = setDiagramCellText(read(t), c, `X${++token}`);
          expect(reps, `${x.name} #${x.n}: cell ${c.row}-${c.column}`).not.toBeNull();
          t = apply(t, reps!);
        }
        for (let step = 0; step < 6; step++) {
          const d = read(t);
          const cells = diagramCells(d);
          const filled = cells.filter((c) => !c.empty);
          const kind = r.int(0, 7);
          let res: Replacement[] | Removal | null = null;
          let what = '';
          // the diagram the edit is made on
          let base = d;
          if (kind === 0) res = insertDiagramColumn(d, r.int(1, d.columns)), (what = 'column');
          else if (kind === 1) res = insertDiagramRow(d, r.int(1, d.rows.length)), (what = 'row');
          else if (kind === 2) res = deleteDiagramColumn(d, r.int(1, d.columns)), (what = 'column removed');
          else if (kind === 3) res = deleteDiagramRow(d, r.int(1, d.rows.length)), (what = 'row removed');
          else if (kind === 4 || kind === 5) {
            const a = r.pick(filled);
            let b: Place = r.pick(cells);
            if (r.next() < 0.25) {
              // past the end: the place made first, then the move
              b = r.next() < 0.5 ? P(d.rows.length + 1, r.int(1, d.columns)) : P(r.int(1, d.rows.length), d.columns + 1);
              t = apply(t, extendDiagramTo(d, b)!);
              base = read(t);
              expect(graphOf(base)).toEqual(graphOf(d));
              res = moveDiagramCell(base, a, b);
            } else res = moveDiagramCell(d, a, b);
            what = `move ${a.row}-${a.column} to ${b.row}-${b.column}`;
          } else if (kind === 6) {
            const empty = cells.filter((c) => c.empty);
            const p = empty.length && r.next() < 0.5 ? r.pick(empty) : P(r.int(1, d.rows.length + 1), r.int(1, d.columns + 1));
            if (diagramCell(d, p.row, p.column)?.empty === false) continue;
            res = setDiagramCellText(d, p, `X${++token}`);
            what = `text at ${p.row}-${p.column}`;
          } else {
            const c = r.pick(filled);
            res = filled.length > 1 ? clearDiagramCell(d, c) : null;
            what = `clear ${c.row}-${c.column}`;
          }
          if (!res) continue;
          const why = `${x.name} #${x.n} seq ${seq} step ${step}: ${what}\n${t}`;
          const out = apply(t, Array.isArray(res) ? res : res.replacements);
          const e = read(out);
          expect(e.arrows.every((a) => a.whole), why).toBe(true);
          expect(paragraph(e), why).toBe(false);
          // text typed in an empty place gives a cell the arrows there end at its text: their count stays
          if (kind === 6) expect(e.arrows.length, why).toBe(base.arrows.length);
          else expect(graphOf(e), why).toEqual(graphOf(base, new Set(Array.isArray(res) ? [] : res.removed)));
          t = out;
          steps++;
        }
      }
    }
    expect(steps).toBeGreaterThan(600);
  });
});

describe.skipIf(!available())('the oracle (§3.9), with TeX', () => {
  const run = async (paper: string, at: { from: number; to: number }, text?: string) => {
    const r = await typesetPicture(paper, at, text === undefined ? {} : { replace: text });
    expect(r.errors).toEqual([]);
    return matchDiagram(read(text ?? paper.slice(at.from, at.to)), readCapture(r.capture));
  };
  const doc = (body: string) => {
    const paper = `\\documentclass{article}\n\\usepackage{tikz-cd}\n\\begin{document}\n${body}\n\\end{document}\n`;
    const from = paper.indexOf('\\begin{tikzcd}');
    return { paper, at: { from, to: paper.indexOf('\\end{tikzcd}') + '\\end{tikzcd}'.length } };
  };

  it('passes an edit of the grid; refuses a wrong one and a bound pair drawn out of order', async () => {
    const { paper, at } = doc(SQ);
    const m0 = await run(paper, at);
    expect(diagramGraph(m0.capture).length).toBe(4);
    const d = read(SQ);
    const ok = await run(paper, at, apply(SQ, moveDiagramCell(d, P(1, 2), P(2, 1))!));
    expect(checkEdit(m0, ok, { bound: boundPairs(d, m0) })).toEqual({ ok: true, why: null });
    // a "move" that exchanged the text and left the arrows: another graph
    const wrong = await run(paper, at, SQ.replace('  A ', '  Bxx '));
    expect(checkEdit(m0, wrong).why).toBe('the run draws another graph');
    const two = doc('\\begin{tikzcd} A \\arrow[r, red, "f"] \\arrow[r, bend left, blue, "gg"] & B \\end{tikzcd}');
    const b0 = await run(two.paper, two.at);
    const swapped = two.paper.slice(two.at.from, two.at.to).replace('\\arrow[r, red, "f"] \\arrow[r, bend left, blue, "gg"]', '\\arrow[r, bend left, blue, "gg"] \\arrow[r, red, "f"]');
    const b1 = await run(two.paper, two.at, swapped);
    const bound = boundPairs(read(two.paper.slice(two.at.from, two.at.to)), b0);
    expect(bound(0, 1)).toBe(true);
    expect(checkEdit(b0, b1, { bound }).why).toBe('arrows 1 and 2 are drawn in the other order');
    expect(checkEdit(b0, b1).ok).toBe(true);
  }, 60_000);

  it('the corpus: one edit of each kind on each diagram, and a random sequence on some, under the oracle', async () => {
    const all = corpusDiagrams();
    const r = random(7);
    let passed = 0;
    for (const [n, x] of all.entries()) {
      const m0 = await run(x.paper, x.at);
      if (m0.mode !== 'editable') continue;
      const bound = boundPairs(x.d, m0);
      const fixed = fixedPlaces(x.d, m0);
      const cells = diagramCells(x.d);
      const filled = cells.filter((c) => !c.empty);
      // a diagram with arrows the editor does not edit, or code that names its cells, may refuse a row or
      // a column: the product's check takes such an edit back (§3.9); moves avoid the fixed places
      const clean = fixed.length === 0 && !/\\tikzcdmatrixname|execute at (begin|end) picture/.test(x.text);
      const tries: Array<[string, Replacement[] | Removal | null]> = [
        ['move', moveDiagramCell(x.d, r.pick(filled), r.pick(cells), { bound, fixed })],
      ];
      if (clean) tries.push(['column', insertDiagramColumn(x.d, r.int(1, x.d.columns))], ['row', insertDiagramRow(x.d, r.int(1, x.d.rows.length))]);
      if (clean && n % 4 === 0) tries.push(['row removed', deleteDiagramRow(x.d, r.int(1, x.d.rows.length), bound)], ['column removed', deleteDiagramColumn(x.d, r.int(1, x.d.columns), bound)]);
      for (const [what, res] of tries) {
        if (!res) continue;
        const removed = Array.isArray(res) ? [] : res.removed.map((a) => x.d.arrows.indexOf(a));
        const m1 = await run(x.paper, x.at, apply(x.text, Array.isArray(res) ? res : res.replacements));
        expect(checkEdit(m0, m1, { bound, removed }), `${x.name} #${x.n} ${what}`).toEqual({ ok: true, why: null });
        passed++;
      }
      if (n % 8 === 0) {
        // a sequence of three moves, each step against the run before it
        let t = x.text;
        let m = m0;
        for (let k = 0; k < 3; k++) {
          const d: Diagram = read(t);
          const cs = diagramCells(d);
          const b = boundPairs(d, m);
          const res = moveDiagramCell(d, r.pick(cs.filter((c) => !c.empty)), r.pick(cs), { bound: b, fixed: fixedPlaces(d, m) });
          if (!res) continue;
          const next = apply(t, res);
          const m1 = await run(x.paper, x.at, next);
          expect(checkEdit(m, m1, { bound: b }), `${x.name} #${x.n} sequence step ${k}\n${next}`).toEqual({ ok: true, why: null });
          t = next;
          m = m1;
          passed++;
        }
      }
    }
    expect(passed).toBeGreaterThan(150);
  }, 600_000);
});
