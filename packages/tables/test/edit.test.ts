// The edit functions (docs/25 §3) over the corpus (corpus/tables) and on hand-made tables:
//
// - every edit's result parses and prints back byte for byte, and its grid has the rows and
//   columns the edit means;
// - every edit has its inverse: a row inserted then deleted, a column inserted then deleted, a
//   cell's text set then set back, give the text byte for byte;
// - an edit changes only what it means: the cells it does not touch keep their text.
import { describe, expect, it } from 'vitest';
import { applyReplacements, cellText, deleteColumn, deleteRow, gridOf, insertColumn, insertRow, parseTable, print, setCellText } from '../src/index.ts';
import type { EditResult, Grid } from '../src/index.ts';
import { corpusTables } from './corpus.ts';
import type { Case } from './corpus.ts';

const grid = (text: string, o: Case['o'] = {}): Grid => gridOf(parseTable(text, o), o);
const apply = (text: string, r: EditResult): string => {
  if (!r.ok) throw new Error(r.why);
  return applyReplacements(text, r.replacements);
};
const editable = (g: Grid): boolean => !g.uncounted && g.rows.every((r) => r.shown === null) && g.table.begin !== null;
/** Every cell's text by slot, '∅' for an absent slot. */
const texts = (g: Grid): string[][] => g.rows.map((_, r) => Array.from({ length: g.columns }, (_, c) => cellText(g, r, c) ?? '∅'));

describe('edits over the corpus', () => {
  const cases = corpusTables().filter((c) => editable(grid(c.text, c.o)));
  it('has editable tables to try', () => expect(cases.length).toBeGreaterThan(40));
  for (const c of cases) {
    it(`${c.name}: rows inserted and deleted`, () => {
      const g = grid(c.text, c.o);
      const before = texts(g);
      for (let at = 0; at <= g.rows.length; at++)
        for (const side of ['below', 'above'] as const) {
          const cells = Array.from({ length: g.columns }, (_, k) => (k === 0 ? `New${at}` : k === g.columns - 1 ? 'z' : ''));
          const text = apply(c.text, insertRow(g, at, { cells, side }));
          const g2 = grid(text, c.o);
          expect(print(g2.table), `round trip after inserting at ${at}`).toBe(text);
          expect(g2.rows.length, `rows after inserting at ${at} ${side}`).toBe(g.rows.length + 1);
          expect(texts(g2)[at], `the new row at ${at}`).toEqual(cells);
          const rest = texts(g2).filter((_, k) => k !== at);
          expect(rest, `the other rows after inserting at ${at}`).toEqual(before);
          expect(apply(text, deleteRow(g2, at)), `deleting the row inserted at ${at} (${side})`).toBe(c.text);
        }
    });
    it(`${c.name}: columns inserted and deleted`, () => {
      const g = grid(c.text, c.o);
      const before = texts(g);
      for (let at = 0; at <= g.columns; at++) {
        const cells = g.rows.map((_, r) => (r % 2 === 0 ? `Q${r}` : ''));
        const r = insertColumn(g, at, { cells });
        if (!r.ok) {
          expect(r.why, `${c.name}: why not at ${at}`).toMatch(/hhline|nested|several/);
          continue;
        }
        const text = apply(c.text, r);
        const g2 = grid(text, c.o);
        expect(print(g2.table)).toBe(text);
        expect(g2.columns, `columns after inserting at ${at}`).toBe(g.columns + 1);
        // the other cells keep their text (a spanned slot shows its spanning cell's)
        const after = texts(g2);
        g.rows.forEach((gr, ri) => {
          const across = gr.cells.some((x) => x.whole || (x.col < at && at < x.col + x.colSpan));
          if (across) return;
          const row = after[ri]!.filter((_, k) => k !== at);
          expect(row, `row ${ri + 1} after a column at ${at}`).toEqual(before[ri]);
          const short = gr.cells.reduce((k, x) => Math.max(k, x.col + x.colSpan), 0) < at;
          if (!short || cells[ri]) expect(after[ri]![at], `the new cell of row ${ri + 1}`).toBe(cells[ri]);
        });
        expect(apply(text, deleteColumn(g2, at)), `deleting the column inserted at ${at}`).toBe(c.text);
      }
    });
    it(`${c.name}: cell texts set and set back`, () => {
      const g = grid(c.text, c.o);
      for (let r = 0; r < g.rows.length; r++)
        for (let col = 0; col < g.columns; col++) {
          const old = cellText(g, r, col);
          if (old === null || g.slots[r]![col]!.kind !== 'cell') continue;
          const text = apply(c.text, setCellText(g, r, col, 'Zz'));
          const g2 = grid(text, c.o);
          expect(print(g2.table)).toBe(text);
          expect(cellText(g2, r, col)).toBe('Zz');
          expect(apply(text, setCellText(g2, r, col, old)), `cell ${r + 1},${col + 1} back`).toBe(c.text);
        }
    });
  }
});

describe('edits by hand', () => {
  it('a grid of \\hline gets its rule with a new row, and loses it with the row', () => {
    const t = '\\begin{tabular}{|l|l|}\n\\hline\na & b \\\\\n\\hline\nc & d \\\\\n\\hline\ne & f \\\\\n\\hline\n\\end{tabular}';
    const g = grid(t);
    const text = apply(t, insertRow(g, 1, { cells: ['x', 'y'] }));
    expect(text).toBe('\\begin{tabular}{|l|l|}\n\\hline\na & b \\\\\n\\hline\nx & y \\\\\n\\hline\nc & d \\\\\n\\hline\ne & f \\\\\n\\hline\n\\end{tabular}');
    expect(apply(text, deleteRow(grid(text), 1))).toBe(t);
    // two rows: a rule between them may be a header's, so no grid is assumed
    const two = '\\begin{tabular}{|l|l|}\n\\hline\na & b \\\\\n\\hline\nc & d \\\\\n\\hline\n\\end{tabular}';
    expect(apply(two, insertRow(grid(two), 1, { cells: ['x', 'y'] }))).toBe('\\begin{tabular}{|l|l|}\n\\hline\na & b \\\\\nx & y \\\\\n\\hline\nc & d \\\\\n\\hline\n\\end{tabular}');
  });
  it('booktabs: a row below the header goes above \\midrule; above the first body row, below it', () => {
    const t = '\\begin{tabular}{ll}\n\\toprule\nA & B \\\\\n\\midrule\na & b \\\\\n\\bottomrule\n\\end{tabular}';
    const g = grid(t);
    expect(apply(t, insertRow(g, 1, { cells: ['H', 'h'], side: 'below' }))).toBe('\\begin{tabular}{ll}\n\\toprule\nA & B \\\\\nH & h \\\\\n\\midrule\na & b \\\\\n\\bottomrule\n\\end{tabular}');
    expect(apply(t, insertRow(g, 1, { cells: ['x', 'y'], side: 'above' }))).toBe('\\begin{tabular}{ll}\n\\toprule\nA & B \\\\\n\\midrule\nx & y \\\\\na & b \\\\\n\\bottomrule\n\\end{tabular}');
    expect(apply(t, insertRow(g, 2, { cells: ['x', 'y'] }))).toBe('\\begin{tabular}{ll}\n\\toprule\nA & B \\\\\n\\midrule\na & b \\\\\nx & y \\\\\n\\bottomrule\n\\end{tabular}');
  });
  it('a column: the spec, a ruled spec, a repeat, spans and \\cmidrule ranges', () => {
    const t = '\\begin{tabular}{l*{2}{c}r}\n\\multicolumn{3}{c}{Top} & x \\\\\n\\cmidrule(lr){2-3}\na & b & c & d \\\\\n\\end{tabular}';
    const g = grid(t);
    expect(apply(t, insertColumn(g, 2, { cells: ['', 'N'] }))).toBe('\\begin{tabular}{l*{3}{c}r}\n\\multicolumn{4}{c}{Top} & x \\\\\n\\cmidrule(lr){2-4}\na & b & N & c & d \\\\\n\\end{tabular}');
    expect(apply(t, insertColumn(g, 4, { cells: ['e', 'f'] }))).toBe('\\begin{tabular}{l*{2}{c}rr}\n\\multicolumn{3}{c}{Top} & x & e \\\\\n\\cmidrule(lr){2-3}\na & b & c & d & f \\\\\n\\end{tabular}');
    expect(apply(t, deleteColumn(g, 1))).toBe('\\begin{tabular}{l*{1}{c}r}\n\\multicolumn{2}{c}{Top} & x \\\\\n\\cmidrule(lr){2-2}\na & c & d \\\\\n\\end{tabular}');
    const r = '\\begin{tabular}{|l|c|}\na & b \\\\\n\\end{tabular}';
    expect(apply(r, insertColumn(grid(r), 1, { spec: 'r', cells: ['x'] }))).toBe('\\begin{tabular}{|l|r|c|}\na & x & b \\\\\n\\end{tabular}');
    expect(apply(r, insertColumn(grid(r), 2, { spec: 'r', cells: ['x'] }))).toBe('\\begin{tabular}{|l|c|r|}\na & b & x \\\\\n\\end{tabular}');
  });
  it('a lined-up table stays lined up', () => {
    const t = '\\begin{tabular}{lrr}\n  Name   & Low & High \\\\\n  Ash    & 2   & 14   \\\\\n\\end{tabular}';
    const g = grid(t);
    expect(apply(t, insertRow(g, 2, { cells: ['Fir', '1', '9'] }))).toBe('\\begin{tabular}{lrr}\n  Name   & Low & High \\\\\n  Ash    & 2   & 14   \\\\\n  Fir    & 1   & 9    \\\\\n\\end{tabular}');
    expect(apply(t, insertColumn(g, 1, { cells: ['Mid', 'x'] }))).toBe('\\begin{tabular}{llrr}\n  Name   & Mid & Low & High \\\\\n  Ash    & x   & 2   & 14   \\\\\n\\end{tabular}');
    expect(apply(t, setCellText(g, 1, 0, 'Oak'))).toBe('\\begin{tabular}{lrr}\n  Name   & Low & High \\\\\n  Oak    & 2   & 14   \\\\\n\\end{tabular}');
  });
  it('the last row without \\\\ keeps the manner', () => {
    const t = '\\begin{tabular}{ll}\na & b \\\\\nc & d\n\\end{tabular}';
    const g = grid(t);
    const text = apply(t, insertRow(g, 2, { cells: ['e', 'f'] }));
    expect(text).toBe('\\begin{tabular}{ll}\na & b \\\\\nc & d \\\\\ne & f\n\\end{tabular}');
    expect(apply(text, deleteRow(grid(text), 2))).toBe(t);
  });
  it('a multirow counts the rows inserted and deleted inside it', () => {
    const t = '\\begin{tabular}{ll}\n\\multirow{2}{*}{M} & a \\\\\n & b \\\\\nz & c \\\\\n\\end{tabular}';
    const g = grid(t);
    const text = apply(t, insertRow(g, 1, { cells: ['', 'x'] }));
    expect(text).toBe('\\begin{tabular}{ll}\n\\multirow{3}{*}{M} & a \\\\\n& x \\\\\n & b \\\\\nz & c \\\\\n\\end{tabular}');
    expect(apply(t, deleteRow(g, 1))).toBe('\\begin{tabular}{ll}\n\\multirow{1}{*}{M} & a \\\\\nz & c \\\\\n\\end{tabular}');
  });
  it('a first cell starting with [ or * is guarded from the row end before it', () => {
    const t = '\\begin{tabular}{ll}\na & b \\\\\nc & d \\\\\n\\end{tabular}';
    const g = grid(t);
    const set = apply(t, setCellText(g, 1, 0, '[x]'));
    expect(set).toBe('\\begin{tabular}{ll}\na & b \\\\\n{}[x] & d \\\\\n\\end{tabular}');
    expect(cellText(grid(set), 1, 0)).toBe('{}[x]');
    expect(apply(t, insertRow(g, 1, { cells: ['*', 'y'] }))).toBe('\\begin{tabular}{ll}\na & b \\\\\n{}* & y \\\\\nc & d \\\\\n\\end{tabular}');
    // the first row follows the spec, which takes nothing: unguarded
    expect(apply(t, insertColumn(g, 0, { cells: ['[1]', '[2]'] }))).toBe('\\begin{tabular}{lll}\n[1] & a & b \\\\\n{}[2] & c & d \\\\\n\\end{tabular}');
  });
  it('refuses what it cannot vouch for', () => {
    const t = '\\begin{tabular}{\\cols}\na & b \\\\\n\\end{tabular}';
    expect(insertRow(grid(t), 0).ok).toBe(false);
    const u = '\\begin{tabular}{ll}\na & b \\\\\n\\input{rows}\n\\end{tabular}';
    const r = insertColumn(grid(u), 1);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toMatch(/\\input/);
  });
});
