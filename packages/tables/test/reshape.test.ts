// Stage 2's edits (docs/25 §3.5–3.12) over the corpus (corpus/tables), on generated tables and on
// hand-made ones:
//
// - every result parses and prints back byte for byte;
// - an edit with an inverse has it: a row or column moved and moved back, an alignment set and set
//   back, a cell merged with an empty one and split, give the text byte for byte; transposing
//   twice gives the cells back; sorting twice changes nothing the second time;
// - an edit changes only what it means: the cells it does not move keep their text;
// - refusals say why, in words from a known list.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  alignmentOf, applyReplacements, cellAtOffset, cellText, deleteColumn, deleteRow, gridOf, insertColumn, insertRow, mergeDown, mergeRight, moveColumn, moveRow, newTable, nextCell, parseTable, pasteGrid,
  print, publicationStyle, setAlignment, setCells, sortGroups, sortRows, splitCell, transpose, numberOf, headerRows, escapeCell, mannerOf, leadsRow,
} from '../src/index.ts';
import type { EditResult, Grid } from '../src/index.ts';
import { corpusTables } from './corpus.ts';
import type { Case } from './corpus.ts';
import { tables } from './generated.ts';

const grid = (text: string, o: Case['o'] = {}): Grid => gridOf(parseTable(text, o), o);
const apply = (text: string, r: EditResult): string => {
  if (!r.ok) throw new Error(r.why);
  return applyReplacements(text, r.replacements);
};
const editable = (g: Grid): boolean => !g.uncounted && g.rows.every((r) => r.shown === null) && g.table.begin !== null;
/** Every cell's text by slot, '∅' for an absent slot. */
const texts = (g: Grid): string[][] => g.rows.map((_, r) => Array.from({ length: g.columns }, (_, c) => cellText(g, r, c) ?? '∅'));
/** The same, an absent slot read as empty and a first cell's guard (`{}` before `[`, `*`, `(` or a rule) left out: what a move or transpose keeps. */
const cellsOf = (g: Grid): string[][] => texts(g).map((r) => r.map((x) => (x === '∅' ? '' : x.replace(/^\{\}(?=\s*[[*(\\])/, ''))));
/** A pasted cell's text as the table has it: braced in an S column when it is not a number. */
const pastedAs = (g: Grid, col: number, t: string): string => (/^[Ss]$/.test(g.table.columns[col]?.entry.letter ?? '') && numberOf(t) === null ? `{${t}}` : t);
/** A row's text from its first cell to its row end, for comparing rows as wholes. */
const rowsOf = (g: Grid): string[] => g.rows.map((r) => g.table.text.slice(r.row.cells[0]!.span.from, r.row.end ? r.row.end.span.from : r.row.cells[r.row.cells.length - 1]!.content.to).trim());
const roundTrip = (text: string, o: Case['o'] = {}): Grid => {
  const g = grid(text, o);
  expect(print(g.table)).toBe(text);
  return g;
};

const WHY = /multirow|multicolumn|cmidrule|cline|section|caption|first|last|repeat|several|split|hhline|S column|not known|cell|kind|rule|short|empty|sort|booktabs|paragraph|span|shown|heads|no place|aligned here|breaks its lines|needs a width|verb|S column/;

describe('stage 2 edits over the corpus', () => {
  const cases = corpusTables().filter((c) => editable(grid(c.text, c.o)));
  it('has editable tables to try', () => expect(cases.length).toBeGreaterThan(40));
  for (const c of cases) {
    it(`${c.name}: rows moved and moved back`, () => {
      const g = grid(c.text, c.o);
      const before = texts(g);
      for (let r = 0; r + 1 < g.rows.length; r++) {
        const m = moveRow(g, r, r + 1);
        if (!m.ok) {
          expect(m.why).toMatch(WHY);
          continue;
        }
        const text = apply(c.text, m);
        const g2 = roundTrip(text, c.o);
        const want = [...before];
        [want[r], want[r + 1]] = [want[r + 1]!, want[r]!];
        expect(texts(g2), `cells after moving row ${r + 1} down`).toEqual(want);
        expect(apply(text, moveRow(g2, r + 1, r)), `row ${r + 1} moved back`).toBe(c.text);
      }
    });
    it(`${c.name}: columns moved and moved back`, () => {
      const g = grid(c.text, c.o);
      const before = texts(g);
      // a lined-up table is lined up again, and a short row gets the cells it lacked: then only the cells come back
      const exact = !mannerOf(g).aligned && g.rows.every((r) => r.cells.reduce((k, x) => k + x.colSpan, 0) >= g.columns);
      for (let col = 0; col + 1 < g.columns; col++) {
        const m = moveColumn(g, col, col + 1);
        if (!m.ok) {
          expect(m.why).toMatch(WHY);
          continue;
        }
        const text = apply(c.text, m);
        const g2 = roundTrip(text, c.o);
        const after = texts(g2);
        before.forEach((row, ri) => {
          if (g.rows[ri]!.cells.some((x) => x.whole)) return;
          const want = [...row];
          [want[col], want[col + 1]] = [want[col + 1]!, want[col]!];
          expect(after[ri]!.map((x) => (x === '∅' ? '' : x)), `row ${ri + 1} after moving column ${col + 1}`).toEqual(want.map((x) => (x === '∅' ? '' : x)));
        });
        const back = apply(text, moveColumn(g2, col + 1, col));
        if (exact) expect(back, `column ${col + 1} moved back`).toBe(c.text);
        else expect(texts(roundTrip(back, c.o)).map((r) => r.map((x) => (x === '∅' ? '' : x)))).toEqual(before.map((r) => r.map((x) => (x === '∅' ? '' : x))));
      }
    });
    it(`${c.name}: alignments set and set back`, () => {
      const g = grid(c.text, c.o);
      for (let col = 0; col < g.columns; col++) {
        const e = g.table.columns[col]!.entry;
        const was = alignmentOf(g.table.text, e);
        for (const a of ['l', 'c', 'r'] as const) {
          const r = setAlignment(g, col, a);
          if (!r.ok) {
            expect(r.why).toMatch(WHY);
            continue;
          }
          const text = apply(c.text, r);
          const g2 = roundTrip(text, c.o);
          expect(g2.columns).toBe(g.columns);
          expect(texts(g2)).toEqual(texts(g));
          expect(alignmentOf(text, g2.table.columns[col]!.entry), `column ${col + 1} set to ${a}`).toEqual(a);
          if (g.table.columns[col]!.repeats.length === 0 && was !== null && typeof was === 'string' && (e.letter === 'l' || e.letter === 'c' || e.letter === 'r')) {
            expect(apply(text, setAlignment(g2, col, was)), `column ${col + 1} back to ${was}`).toBe(c.text);
          }
        }
      }
    });
    it(`${c.name}: cells merged and split`, () => {
      const g = grid(c.text, c.o);
      for (let r = 0; r < g.rows.length; r++)
        for (let col = 0; col < g.columns; col++) {
          const sl = g.slots[r]![col]!;
          if (sl.kind !== 'cell') continue;
          const right = mergeRight(g, r, col);
          if (right.ok) {
            const text = apply(c.text, right);
            const g2 = roundTrip(text, c.o);
            const merged = g2.slots[r]![col]!;
            expect(merged.kind, `merged cell at ${r + 1},${col + 1}`).toBe('cell');
            const next = g.slots[r]![col + sl.cell.colSpan];
            const span = sl.cell.colSpan + (next && next.kind === 'cell' ? next.cell.colSpan : 0);
            if (merged.kind === 'cell') expect(merged.cell.colSpan).toBe(span);
            expect(g2.rows.length).toBe(g.rows.length);
            const split = splitCell(g2, r, col);
            expect(split.ok, split.ok ? '' : split.why).toBe(true);
            const g3 = roundTrip(apply(text, split), c.o);
            expect(g3.rows[r]!.cells.length).toBe(g.rows[r]!.cells.length + (sl.cell.colSpan > 1 ? sl.cell.colSpan - 1 : 0) + (next && next.kind === 'cell' && next.cell.colSpan > 1 ? next.cell.colSpan - 1 : 0) - 0);
          } else expect(right.why).toMatch(WHY);
          const down = mergeDown(g, r, col);
          if (down.ok) {
            const text = apply(c.text, down);
            const g2 = roundTrip(text, c.o);
            expect(down.packages).toEqual(['multirow']);
            const top = g2.slots[r]![col]!;
            expect(top.kind).toBe('cell');
            if (top.kind === 'cell') expect(top.cell.rowSpan).toBe(sl.cell.rowSpan + 1);
            expect(splitCell(g2, r, col).ok).toBe(true);
          } else expect(down.why).toMatch(WHY);
        }
    });
    it(`${c.name}: rows sorted by every column`, () => {
      const g = grid(c.text, c.o);
      for (let col = 0; col < g.columns; col++)
        for (const desc of [false, true]) {
          const r = sortRows(g, col, desc);
          if (!r.ok) {
            expect(r.why).toMatch(WHY);
            continue;
          }
          const text = apply(c.text, r);
          const g2 = roundTrip(text, c.o);
          expect([...rowsOf(g2)].sort(), `the rows sorted by column ${col + 1} are the rows`).toEqual([...rowsOf(g)].sort());
          // the header and the rows outside the groups stay where they were
          const inGroups = new Set(sortGroups(g, col).flatMap((x) => x.rows));
          rowsOf(g).forEach((row, k) => {
            if (!inGroups.has(k) && !g.rows.some((x) => x.cells.some((y) => y.rowSpan > 1))) expect(rowsOf(g2)[k], `row ${k + 1} stays`).toBe(row);
          });
          // a second sort finds the rows in order
          const again = sortRows(g2, col, desc);
          if (again.ok) expect(applyReplacements(text, again.replacements), `sorting by column ${col + 1} twice`).toBe(text);
        }
    });
    it(`${c.name}: transposed twice gives the cells back`, () => {
      const g = grid(c.text, c.o);
      const r = transpose(g);
      if (!r.ok) {
        expect(r.why).toMatch(WHY);
        return;
      }
      const text = apply(c.text, r);
      const g2 = roundTrip(text, c.o);
      expect(g2.columns).toBe(g.rows.length);
      expect(g2.rows.length).toBe(g.columns);
      const back = apply(text, transpose(g2));
      expect(texts(roundTrip(back, c.o))).toEqual(texts(g));
    });
    it(`${c.name}: made publication quality`, () => {
      const g = grid(c.text, c.o);
      const r = publicationStyle(g);
      if (!r.ok) {
        expect(r.why).toMatch(WHY);
        return;
      }
      const text = apply(c.text, r);
      const g2 = roundTrip(text, c.o);
      expect(texts(g2)).toEqual(texts(g));
      expect(r.packages).toEqual(['booktabs']);
      const rules = g2.boundaries.flat().map((x) => x.name);
      for (const old of ['hline', 'cline', 'firsthline', 'lasthline', 'hdashline', 'cdashline']) expect(rules, `no \\${old} left`).not.toContain(old);
      expect(g2.boundaries[0]!.map((x) => x.name)).toContain('toprule');
      expect(g2.boundaries[g2.rows.length]!.map((x) => x.name)).toContain('bottomrule');
      const spec = text.slice(g2.table.args[g2.table.specArg!]!.inner.from, g2.table.args[g2.table.specArg!]!.inner.to);
      expect(spec.replace(/\{[^{}]*\}/g, ''), 'no vertical rule in the spec').not.toMatch(/\|/);
      const twice = publicationStyle(g2);
      if (twice.ok) expect(applyReplacements(text, twice.replacements), 'publication quality twice').toBe(text);
    });
    it(`${c.name}: blocks pasted at every cell`, () => {
      const g = grid(c.text, c.o);
      const before = texts(g);
      for (let r = 0; r < g.rows.length; r++)
        for (let col = 0; col < g.columns; col++) {
          const block = [
            ['P1', 'P2'],
            ['P3', 'P4'],
          ];
          const p = pasteGrid(g, r, col, block, c.o);
          if (!p.ok) {
            expect(p.why).toMatch(WHY);
            continue;
          }
          const text = apply(c.text, p);
          const g2 = roundTrip(text, c.o);
          for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) expect(cellText(g2, r + i, col + j), `pasted cell ${r + i + 1},${col + j + 1}`).toBe(pastedAs(g, col + j, block[i]![j]!));
          before.forEach((row, ri) =>
            row.forEach((x, ci) => {
              if (ri >= r && ri < r + 2 && ci >= col && ci < col + 2) return;
              if (x === '∅' || g.slots[ri]![ci]!.kind !== 'cell') return;
              expect(cellText(g2, ri, ci), `cell ${ri + 1},${ci + 1} untouched by a paste at ${r + 1},${col + 1}`).toBe(x);
            }),
          );
        }
    });
    it(`${c.name}: every cell found by its offsets, and Tab's order`, () => {
      const g = grid(c.text, c.o);
      let seen = 0;
      for (const [ri, gr] of g.rows.entries())
        for (const gc of gr.cells) {
          for (const off of [gc.cell.content.from, gc.cell.content.to]) {
            const at = cellAtOffset(g, off);
            expect(at, `offset ${off} in cell ${ri + 1},${gc.col + 1}`).not.toBeNull();
            expect([at!.row, at!.col]).toEqual([ri, gc.col]);
          }
          seen++;
        }
      // Tab from the first cell visits every cell once
      let n = 0;
      let cur = g.rows.find((r) => r.cells.length)?.cells[0] ?? null;
      while (cur) {
        n++;
        cur = nextCell(g, cur.row, cur.col, 1);
      }
      expect(n).toBe(seen);
    });
  }
});

describe('stage 2 edits on generated tables', () => {
  it('keep the round trip, and their inverses hold', () => {
    fc.assert(
      fc.property(tables, fc.nat(), fc.nat(), (m, a, b) => {
        const g = grid(m.text);
        if (!editable(g) || g.rows.length === 0) return;
        const r = a % g.rows.length;
        const col = b % g.columns;
        const check = (e: EditResult): string | null => {
          if (!e.ok) {
            expect(e.why).toMatch(WHY);
            return null;
          }
          const text = apply(m.text, e);
          roundTrip(text);
          return text;
        };
        if (r + 1 < g.rows.length) {
          const t = check(moveRow(g, r, r + 1));
          if (t !== null) expect(apply(t, moveRow(grid(t), r + 1, r))).toBe(m.text);
        }
        if (col + 1 < g.columns) {
          const t = check(moveColumn(g, col, col + 1));
          // byte for byte where no row is short and no cell empty (an empty cell is written back in the separator's spacing)
          const guarded = (y: (typeof g.rows)[number]['cells'][number]): boolean => leadsRow(m.text.slice(y.cell.content.from, y.cell.content.to)) || /^\s*[[*]/.test(m.text.slice(y.cell.content.from, y.cell.content.to));
          const exact = !mannerOf(g).aligned && g.rows.every((x) => x.cells.reduce((k, y) => k + y.colSpan, 0) >= g.columns && x.cells.every((y) => y.cell.content.from < y.cell.content.to && !guarded(y)));
          if (t !== null) {
            const back = apply(t, moveColumn(grid(t), col + 1, col));
            if (exact) expect(back).toBe(m.text);
            else expect(cellsOf(grid(back))).toEqual(cellsOf(g));
          }
        }
        const sorted = check(sortRows(g, col));
        if (sorted !== null) {
          const again = sortRows(grid(sorted), col);
          if (again.ok) expect(applyReplacements(sorted, again.replacements)).toBe(sorted);
        }
        const tr = check(transpose(g));
        if (tr !== null) expect(cellsOf(grid(apply(tr, transpose(grid(tr)))))).toEqual(cellsOf(g));
        const pub = check(publicationStyle(g));
        if (pub !== null) expect(texts(grid(pub))).toEqual(texts(g));
        check(mergeRight(g, r, col));
        check(mergeDown(g, r, col));
        check(setAlignment(g, col, 'c'));
        check(setAlignment(g, col, { p: '2cm' }));
        const pasted = check(pasteGrid(g, r, col, [['x', 'y', 'z'], ['1', '2', '3']]));
        if (pasted !== null) {
          const g2 = grid(pasted);
          expect(cellText(g2, r, col)).toBe(pastedAs(g, col, 'x'));
          expect(cellText(g2, r + 1, col + 2)).toBe('3');
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe('stage 2 edits by hand', () => {
  const hl = '\\begin{tabular}{|l|c|r|}\n\\hline\nName & Kind & Size \\\\\n\\hline\nOak & tree & 12 \\\\\n\\hline\nAsh & tree & 3 \\\\\n\\hline\nFern & plant & 1.5 \\\\\n\\hline\n\\end{tabular}';
  const bt = '\\begin{tabular}{*{3}{c}}\n  \\toprule\n  Name & Low & High \\\\\n  \\midrule\n  Ash  & 2   & 14   \\\\ % ash\n  Fir  & 1   & 9    \\\\ % fir\n  Elm  & 10  & 9    \\\\\n  \\bottomrule\n\\end{tabular}';

  it('moves a row: the bodies change places, rules and row ends stay, comments travel', () => {
    expect(apply(bt, moveRow(grid(bt), 1, 3))).toBe('\\begin{tabular}{*{3}{c}}\n  \\toprule\n  Name & Low & High \\\\\n  \\midrule\n  Fir  & 1   & 9    \\\\ % fir\n  Elm  & 10  & 9    \\\\\n  Ash  & 2   & 14   \\\\ % ash\n  \\bottomrule\n\\end{tabular}');
    const ends = '\\begin{tabular}{ll}\na & b \\\\[2pt]\nc & d \\\\*\ne & f \\\\\n\\end{tabular}';
    expect(apply(ends, moveRow(grid(ends), 0, 2))).toBe('\\begin{tabular}{ll}\nc & d \\\\[2pt]\ne & f \\\\*\na & b \\\\\n\\end{tabular}');
    const guard = '\\begin{tabular}{ll}\n[c] & d \\\\\na & b \\\\\n\\end{tabular}';
    expect(apply(guard, moveRow(grid(guard), 0, 1))).toBe('\\begin{tabular}{ll}\na & b \\\\\n{}[c] & d \\\\\n\\end{tabular}');
    const mr = '\\begin{tabular}{ll}\n\\multirow{2}{*}{M} & a \\\\\n & b \\\\\nz & c \\\\\n\\end{tabular}';
    expect(moveRow(grid(mr), 1, 2)).toEqual({ ok: false, why: 'a \\multirow ties the row to another' });
    expect(moveRow(grid(hl), 0, -1)).toEqual({ ok: false, why: 'the row is the first' });
  });

  it('moves a column: cells, spec entries and partial rules follow; a lined-up table is lined up again', () => {
    const t = '\\begin{tabular}{l|cr}\nA & B & C \\\\\n\\cmidrule{3-3}\na & b & c \\\\\n\\end{tabular}';
    const moved = apply(t, moveColumn(grid(t), 2, 0));
    expect(moved).toBe('\\begin{tabular}{r|lc}\nC & A & B \\\\\n\\cmidrule{1-1}\nc & a & b \\\\\n\\end{tabular}');
    expect(apply(moved, moveColumn(grid(moved), 0, 2))).toBe(t);
    const split = '\\begin{tabular}{lcr}\nA & B & C \\\\\n\\cmidrule{2-3}\na & b & c \\\\\n\\end{tabular}';
    expect(moveColumn(grid(split), 2, 0)).toEqual({ ok: false, why: 'the rule over columns 2-3 would be split' });
    expect(apply(bt, moveColumn(grid(bt), 0, 2))).toBe('\\begin{tabular}{*{3}{c}}\n  \\toprule\n  Low & High & Name \\\\\n  \\midrule\n  2   & 14   & Ash  \\\\ % ash\n  1   & 9    & Fir  \\\\ % fir\n  10  & 9    & Elm  \\\\\n  \\bottomrule\n\\end{tabular}');
    const span = '\\begin{tabular}{lll}\n\\multicolumn{2}{c}{T} & x \\\\\na & b & c \\\\\n\\end{tabular}';
    expect(moveColumn(grid(span), 1, 2)).toEqual({ ok: false, why: 'a \\multicolumn in row 1 spans a column moved' });
  });

  it('sets an alignment: a letter, a paragraph column, a repeat opened', () => {
    expect(apply(hl, setAlignment(grid(hl), 1, 'r'))).toContain('{|l|r|r|}');
    expect(apply(hl, setAlignment(grid(hl), 1, { p: '3cm' }))).toContain('{|l|p{3cm}|r|}');
    expect(apply(bt, setAlignment(grid(bt), 1, 'l'))).toContain('{clc}');
    expect(apply(bt, setAlignment(grid(bt), 2, 'r'))).toContain('{*{2}{c}r}');
    const p = '\\begin{tabular}{lp{3cm}}\na & b \\\\\n\\end{tabular}';
    const c = setAlignment(grid(p), 1, 'c');
    expect(c.ok && c.packages).toEqual(['array']);
    const centred = apply(p, c);
    expect(centred).toContain('{l>{\\centering\\arraybackslash}p{3cm}}');
    expect(apply(centred, setAlignment(grid(centred), 1, { p: '3cm' }))).toBe(p);
    expect(apply(centred, setAlignment(grid(centred), 1, 'l'))).toContain('{l>{\\raggedright\\arraybackslash}p{3cm}}');
    const kept = '\\begin{tabular}{l>{\\raggedright}p{3cm}}\na & b\\\\c \\tabularnewline\n\\end{tabular}';
    expect(apply(kept, setAlignment(grid(kept), 1, 'r'))).toContain('{l>{\\raggedleft}p{3cm}}');
    const w = '\\begin{tabular}{w{l}{2cm}L}\na & b \\\\\n\\end{tabular}';
    expect(apply(w, setAlignment(grid(w), 0, 'r'))).toContain('{w{r}{2cm}L}');
    expect(apply(w, setAlignment(grid(w), 1, 'c'))).toContain('{w{l}{2cm}C}');
    const s = '\\begin{tabular}{lS}\na & 1.2 \\\\\n\\end{tabular}';
    expect(setAlignment(grid(s), 1, 'c')).toEqual({ ok: false, why: "an S column aligns its numbers by siunitx's options" });
  });

  it('merges right with the outer rules, merges down with \\multirow, and splits', () => {
    expect(apply(hl, mergeRight(grid(hl), 1, 0))).toContain('\\multicolumn{2}{|l|}{Oak tree} & 12 \\\\');
    expect(apply(hl, mergeRight(grid(hl), 1, 1))).toContain('Oak & \\multicolumn{2}{c|}{tree 12} \\\\');
    const once = apply(hl, mergeRight(grid(hl), 1, 0));
    expect(apply(once, mergeRight(grid(once), 1, 0))).toContain('\\multicolumn{3}{|l|}{Oak tree 12} \\\\');
    expect(mergeRight(grid(hl), 1, 2)).toEqual({ ok: false, why: 'the cell is the last of its row' });
    expect(mergeDown(grid(hl), 1, 1)).toEqual({ ok: false, why: 'a \\hline between the rows would cross the merged cell' });
    const down = apply(bt, mergeDown(grid(bt), 1, 0));
    expect(down).toBe('\\begin{tabular}{*{3}{c}}\n  \\toprule\n  Name                     & Low & High \\\\\n  \\midrule\n  \\multirow{2}{*}{Ash Fir} & 2   & 14   \\\\ % ash\n                           & 1   & 9    \\\\ % fir\n  Elm                      & 10  & 9    \\\\\n  \\bottomrule\n\\end{tabular}');
    const more = apply(down, mergeDown(grid(down), 1, 0));
    expect(more).toContain('\\multirow{3}{*}{Ash Fir Elm}');
    const e = '\\begin{tabular}{lll}\na & & c \\\\\n\\end{tabular}';
    const m = apply(e, mergeRight(grid(e), 0, 0));
    expect(m).toBe('\\begin{tabular}{lll}\n\\multicolumn{2}{l}{a} & c \\\\\n\\end{tabular}');
    expect(apply(m, splitCell(grid(m), 0, 0))).toBe(e);
    expect(splitCell(grid(e), 0, 0)).toEqual({ ok: false, why: 'the cell is not merged' });
    const verb = '\\begin{tabular}{ll}\n\\verb|&| & b \\\\\n\\end{tabular}';
    expect(mergeRight(grid(verb), 0, 0)).toEqual({ ok: false, why: 'a cell holds \\verb, which TeX refuses inside the merged cell’s argument' });
    const sc = '\\begin{tabular}{S}\n1.2 \\\\\n3.4 \\\\\n\\end{tabular}';
    expect(mergeDown(grid(sc), 0, 0)).toEqual({ ok: false, why: 'an S column reads its cells as numbers: a \\multirow in it is braced by hand' });
  });

  it('sorts the body by a column: numbers, text, header and groups kept, rows tied by \\multirow together', () => {
    expect(apply(bt, sortRows(grid(bt), 1))).toBe('\\begin{tabular}{*{3}{c}}\n  \\toprule\n  Name & Low & High \\\\\n  \\midrule\n  Fir  & 1   & 9    \\\\ % fir\n  Ash  & 2   & 14   \\\\ % ash\n  Elm  & 10  & 9    \\\\\n  \\bottomrule\n\\end{tabular}');
    const desc = sortRows(grid(bt), 0, true);
    expect(desc.ok && desc.kind).toBe('text');
    expect(apply(bt, desc)).toContain('Name & Low & High \\\\\n  \\midrule\n  Fir  & 1   & 9    \\\\ % fir\n  Elm  & 10  & 9    \\\\\n  Ash  & 2   & 14   \\\\ % ash');
    // the hline grid: the first row is the header
    expect(apply(hl, sortRows(grid(hl), 2))).toBe('\\begin{tabular}{|l|c|r|}\n\\hline\nName & Kind & Size \\\\\n\\hline\nFern & plant & 1.5 \\\\\n\\hline\nAsh & tree & 3 \\\\\n\\hline\nOak & tree & 12 \\\\\n\\hline\n\\end{tabular}');
    // groups divided by \addlinespace, a heading row spanning the key column
    const groups = '\\begin{tabular}{lr}\n\\toprule\nItem & N \\\\\n\\midrule\n\\multicolumn{2}{l}{Fruit} \\\\\npear & 3 \\\\\napple & 1 \\\\\n\\addlinespace\nleek & 9 \\\\\nbean & 2 \\\\\n\\bottomrule\n\\end{tabular}';
    expect(apply(groups, sortRows(grid(groups), 0))).toBe('\\begin{tabular}{lr}\n\\toprule\nItem & N \\\\\n\\midrule\n\\multicolumn{2}{l}{Fruit} \\\\\napple & 1 \\\\\npear & 3 \\\\\n\\addlinespace\nbean & 2 \\\\\nleek & 9 \\\\\n\\bottomrule\n\\end{tabular}');
    const only = sortRows(grid(groups), 1, true, { row: 6 });
    expect(apply(groups, only)).toBe(groups.replace('pear & 3 \\\\\napple & 1', 'pear & 3 \\\\\napple & 1'));
    const tied = '\\begin{tabular}{lll}\nK & A & B \\\\\n\\hline\n\\multirow{2}{*}{b} & 1 & 2 \\\\\n & 3 & 4 \\\\\na & 5 & 6 \\\\\n\\end{tabular}';
    expect(apply(tied, sortRows(grid(tied), 0))).toBe('\\begin{tabular}{lll}\nK & A & B \\\\\n\\hline\na & 5 & 6 \\\\\n\\multirow{2}{*}{b} & 1 & 2 \\\\\n & 3 & 4 \\\\\n\\end{tabular}');
  });

  it('reads numbers as tables write them', () => {
    for (const [t, v] of [['12', 12], ['-1.5', -1.5], ['$-3$', -3], ['\u22122', -2], ['1,234.5', 1234.5], ['1,5', 1.5], ['1.23(4)', 1.23], ['1.2 \\pm 0.1', 1.2], ['\\num{1.2e3}', 1200], ['12\\%', 12], ['\\SI{3}{\\metre}', 3], ['\\textbf{7}', 7], ['3 \\times 10^{4}', 30000]] as const) expect(numberOf(t), t).toBe(v);
    for (const t of ['', 'n/a', 'abc', '1-2', '--']) expect(numberOf(t), t).toBeNull();
    const head = '\\begin{tabular}{lr}\nName & Size \\\\\nOak & 12 \\\\\nAsh & 3 \\\\\n\\end{tabular}';
    expect(headerRows(grid(head))).toBe(1);
    const none = '\\begin{tabular}{lr}\nOak & 12 \\\\\nAsh & 3 \\\\\n\\end{tabular}';
    expect(headerRows(grid(none))).toBe(0);
  });

  it('transposes, the spec rebuilt and booktabs kept; refuses spans', () => {
    expect(apply(bt, transpose(grid(bt)))).toBe('\\begin{tabular}{cccc}\n  \\toprule\n  Name & Ash & Fir & Elm \\\\\n  \\midrule\n  Low  & 2   & 1   & 10  \\\\\n  High & 14  & 9   & 9   \\\\\n  \\bottomrule\n\\end{tabular}');
    expect(apply(hl, transpose(grid(hl)))).toBe('\\begin{tabular}{|l|c|c|c|}\n\\hline\nName & Oak & Ash & Fern \\\\\n\\hline\nKind & tree & tree & plant \\\\\n\\hline\nSize & 12 & 3 & 1.5 \\\\\n\\hline\n\\end{tabular}');
    const span = '\\begin{tabular}{ll}\n\\multicolumn{2}{c}{T} \\\\\na & b \\\\\n\\end{tabular}';
    expect(transpose(grid(span))).toEqual({ ok: false, why: 'a \\multicolumn or \\multirow would change kind: transposing it is ambiguous' });
  });

  it('makes an \\hline grid publication quality', () => {
    expect(apply(hl, publicationStyle(grid(hl)))).toBe('\\begin{tabular}{lcr}\n\\toprule\nName & Kind & Size \\\\\n\\midrule\nOak & tree & 12 \\\\\nAsh & tree & 3 \\\\\nFern & plant & 1.5 \\\\\n\\bottomrule\n\\end{tabular}');
    const part = '\\begin{tabular}{|c|c|c|}\n\\hline\n\\multicolumn{3}{|c|}{Top} \\\\\n\\hline\nA & B & C \\\\\n\\cline{2-3}\na & b & c \\\\\n\\hline\n\\hline\nx & y & z \\\\\n\\hline\n\\end{tabular}';
    expect(apply(part, publicationStyle(grid(part)))).toBe('\\begin{tabular}{ccc}\n\\toprule\n\\multicolumn{3}{c}{Top} \\\\\nA & B & C \\\\\n\\cmidrule(l){2-3}\na & b & c \\\\\n\\midrule\nx & y & z \\\\\n\\bottomrule\n\\end{tabular}');
    const bare = '\\begin{tabular}{lr}\n\\textbf{Name} & \\textbf{N} \\\\\na & 1 \\\\\nb & 2 \\\\\n\\end{tabular}';
    expect(apply(bare, publicationStyle(grid(bare)))).toBe('\\begin{tabular}{lr}\n\\toprule\n\\textbf{Name} & \\textbf{N} \\\\\n\\midrule\na & 1 \\\\\nb & 2 \\\\\n\\bottomrule\n\\end{tabular}');
    expect(publicationStyle(grid(bt))).toEqual({ ok: false, why: 'the table is in booktabs’ style already' });
  });

  it('pastes a block into a table, growing it, and escapes text', () => {
    const t = '\\begin{tabular}{ll}\na & b \\\\\nc & d \\\\\n\\end{tabular}';
    expect(apply(t, pasteGrid(grid(t), 1, 1, [['1', '2'], ['3', '4']]))).toBe('\\begin{tabular}{lll}\na & b & \\\\\nc & 1 & 2 \\\\\n& 3 & 4 \\\\\n\\end{tabular}');
    expect(apply(t, pasteGrid(grid(t), 0, 0, [['x']]))).toBe('\\begin{tabular}{ll}\nx & b \\\\\nc & d \\\\\n\\end{tabular}');
    const span = '\\begin{tabular}{ll}\n\\multicolumn{2}{c}{T} \\\\\na & b \\\\\n\\end{tabular}';
    expect(pasteGrid(grid(span), 0, 0, [['x']]).ok).toBe(false);
    const si = '\\begin{tabular}{lS}\na & 1.2 \\\\\n\\end{tabular}';
    expect(apply(si, pasteGrid(grid(si), 0, 0, [['Mean', 'n/a'], ['b', '3.4']]))).toBe('\\begin{tabular}{lS}\nMean & {n/a} \\\\\nb & 3.4 \\\\\n\\end{tabular}');
    expect(escapeCell('50% of $x_1 & {y}~^\\')).toBe('50\\% of \\$x\\_1 \\& \\{y\\}\\textasciitilde{}\\textasciicircum{}\\textbackslash{}');
    const cells = setCells(grid(t), [
      { row: 0, col: 0, text: 'A' },
      { row: 1, col: 1, text: '' },
    ]);
    expect(apply(t, cells)).toBe('\\begin{tabular}{ll}\nA & b \\\\\nc & \\\\\n\\end{tabular}');
  });

  it('finds the cell at an offset, and the next one', () => {
    const g = grid(bt);
    const at = (needle: string, d = 0): [number, number, boolean] | null => {
      const p = cellAtOffset(g, bt.indexOf(needle) + d);
      return p && [p.row, p.col, p.after === true];
    };
    expect(at('Ash')).toEqual([1, 0, false]);
    expect(at('Ash', -2)).toEqual([1, 0, false]);
    expect(at('14')).toEqual([1, 2, false]);
    expect(at('% ash')).toEqual([1, 2, true]);
    expect(at('\\midrule')).toBeNull();
    expect(nextCell(g, 1, 2, 1)).toMatchObject({ row: 2, col: 0 });
    expect(nextCell(g, 2, 0, -1)).toMatchObject({ row: 1, col: 2 });
    expect(nextCell(g, 3, 2, 1)).toBeNull();
  });

  it('writes the gallery’s tables', () => {
    const b = newTable({ style: 'booktabs', rows: 3, columns: 2 });
    expect(b.text).toBe('\\begin{table}[htbp]\n\t\\centering\n\t\\caption{${1}}\n\t\\label{tab:${2}}\n\t\\begin{tabular}{ll}\n\t\t\\toprule\n\t\t${3} & ${4} \\\\\n\t\t\\midrule\n\t\t${5} & ${6} \\\\\n\t\t${7} & ${8} \\\\\n\t\t\\bottomrule\n\t\\end{tabular}\n\\end{table}');
    expect(b.packages).toEqual(['booktabs']);
    const below = newTable({ style: 'plain', rows: 2, columns: 2, caption: 'below', fields: false, cells: [['a', 'b'], ['c', 'd']] });
    expect(below.text).toBe('\\begin{table}[htbp]\n  \\centering\n  \\begin{tabular}{ll}\n    a & b \\\\\n    c & d \\\\\n  \\end{tabular}\n  \\caption{}\n  \\label{tab:}\n\\end{table}');
    expect(newTable({ style: 'striped', rows: 2, columns: 2, float: false }).text).toBe('\\rowcolors{2}{gray!10}{}\n\\begin{tabular}{ll}\n\t\\toprule\n\t${1} & ${2} \\\\\n\t\\midrule\n\t${3} & ${4} \\\\\n\t\\bottomrule\n\\end{tabular}');
    expect(newTable({ style: 'numeric', rows: 2, columns: 2, float: false }).text).toContain('{lS[table-format=3.2]}\n\t\\toprule\n\t${1} & {${2}} \\\\');
    const long = newTable({ style: 'long', rows: 2, columns: 2 });
    expect(long.packages).toEqual(['booktabs', 'longtable']);
    expect(long.text).toContain('\\endfirsthead\n\t\\toprule\n\t${3} & ${4} \\\\\n\t\\midrule\n\t\\endhead');
    // every gallery table parses, prints back, and has the rows and columns asked for
    for (const style of ['plain', 'booktabs', 'striped', 'numeric', 'long'] as const) {
      const n = newTable({ style, rows: 4, columns: 3, fields: false, cells: [['a', 'b', 'c'], ['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9']] });
      const env = n.env;
      const from = n.text.indexOf(`\\begin{${env}}`);
      const to = n.text.indexOf(`\\end{${env}}`) + `\\end{${env}}`.length;
      const g = roundTrip(n.text.slice(from, to));
      expect(g.columns, style).toBe(3);
      expect(texts(g).filter((r) => !r[0]!.includes('caption') && r.some((x) => /[a-c1-9]/.test(x))).length, style).toBe(style === 'long' ? 5 : 4);
    }
  });
});

// A first cell that begins with `(`, `[` or `*`, and empty cells of every shape, through every edit
// (corpus/tables/numbers-regression.tex: ` & (1) & (2) & (3) \\` under `\toprule`). booktabs' rules
// take a `(trim)` only in a longtable; in a tabular the `(1)` is the cell's text.
describe('empty cells and guarded first cells, by hand', () => {
  const SHAPES: Record<string, string> = {
    'an empty first cell after a space': '\\begin{tabular}{lcc}\n\\toprule\n & (1) & (2) \\\\\n\\midrule\nAge & 0.12 & 0.11 \\\\\n & (0.03) & (0.04) \\\\\n\\bottomrule\n\\end{tabular}',
    'an empty first cell, no spaces': '\\begin{tabular}{lcc}\n&(1)&(2)\\\\\nAge&0.12&0.11\\\\\n&(0.03)&(0.04)\\\\\n\\end{tabular}',
    'an empty last cell after a space': '\\begin{tabular}{lcc}\na & b & \\\\\nc & d & e \\\\\n\\end{tabular}',
    'an empty last cell, no space': '\\begin{tabular}{lcc}\na & b &\\\\\nc & d & e\\\\\n\\end{tabular}',
    'an empty middle cell with spaces': '\\begin{tabular}{lcc}\na &  & c \\\\\nd & e & f \\\\\n\\end{tabular}',
    '&& with no spaces': '\\begin{tabular}{lcc}\na&&c\\\\\nd&e&f\\\\\n\\end{tabular}',
    'cells beginning with ( [ and * under rules': '\\begin{tabular}{lcc}\n\\toprule\n(a) & {}[b] & {}*c \\\\\n\\midrule\n{}[d] & (e) & f \\\\\n{}*g & h & (i) \\\\\n\\bottomrule\n\\end{tabular}',
    'a longtable with ( under its rules': '\\begin{longtable}{lcc}\n\\toprule\n & (1) & (2) \\\\\n\\midrule\nAge & 0.12 & 0.11 \\\\\n & (0.03) & (0.04) \\\\\n\\bottomrule\n\\end{longtable}',
  };
  const plain = cellsOf;
  /** Every cell, read as TeX reads it: what a guard keeps. */
  const sameCells = (a: Grid, b: Grid): void => expect(plain(b)).toEqual(plain(a));

  for (const [name, t] of Object.entries(SHAPES)) {
    describe(name, () => {
      const g = grid(t);
      it('reads every cell', () => {
        expect(print(g.table)).toBe(t);
        expect(g.rows.every((r) => r.cells.reduce((k, c) => k + c.colSpan, 0) === 3)).toBe(true);
        expect(plain(g).flat().filter((x) => x !== '').length).toBeGreaterThan(0);
      });
      it('columns moved and back: the cells go with them, and come back', () => {
        for (let col = 0; col + 1 < g.columns; col++) {
          const moved = apply(t, moveColumn(g, col, col + 1));
          const want = plain(g).map((r) => {
            const x = [...r];
            [x[col], x[col + 1]] = [x[col + 1]!, x[col]!];
            return x;
          });
          expect(plain(roundTrip(moved)), `column ${col + 1} moved`).toEqual(want);
          sameCells(g, grid(apply(moved, moveColumn(grid(moved), col + 1, col))));
        }
      });
      it('rows moved and back: the rows go with them, and come back', () => {
        for (let r = 0; r + 1 < g.rows.length; r++) {
          const m = moveRow(g, r, r + 1);
          if (!m.ok) continue;
          const moved = apply(t, m);
          const want = plain(g);
          [want[r], want[r + 1]] = [want[r + 1]!, want[r]!];
          expect(plain(roundTrip(moved)), `row ${r + 1} moved`).toEqual(want);
          expect(plain(grid(apply(moved, moveRow(grid(moved), r + 1, r))))).toEqual(plain(g));
        }
      });
      it('transposed twice: the cells come back', () => {
        const once = apply(t, transpose(g));
        roundTrip(once);
        expect(plain(grid(once))).toEqual(plain(g)[0]!.map((_, c) => plain(g).map((r) => r[c]!)));
        sameCells(g, grid(apply(once, transpose(grid(once)))));
      });
      it('every cell written and written back', () => {
        g.rows.forEach((_, r) => {
          for (let c = 0; c < g.columns; c++) {
            const was = cellText(g, r, c) ?? '';
            for (const x of ['X', '(x)', '[x]', '*x', '']) {
              const set = apply(t, setCells(g, [{ row: r, col: c, text: x }]));
              const g2 = roundTrip(set);
              expect(plain(g2)[r]![c], `cell ${r + 1},${c + 1} set to ${x}`).toBe(x);
              plain(g).forEach((row, ri) => row.forEach((y, ci) => ri === r && ci === c ? undefined : expect(plain(g2)[ri]![ci]).toBe(y)));
              expect(plain(grid(apply(set, setCells(g2, [{ row: r, col: c, text: was }]))))).toEqual(plain(g));
            }
          }
        });
      });
      it('a block pasted at every cell', () => {
        g.rows.forEach((_, r) => {
          for (let c = 0; c < g.columns; c++) {
            const p = apply(t, pasteGrid(g, r, c, [['(p)', '[q]'], ['*r', '']]));
            const g2 = roundTrip(p);
            expect(plain(g2)[r]![c]).toBe('(p)');
            expect(plain(g2)[r]![c + 1]).toBe('[q]');
            expect(plain(g2)[r + 1]![c]).toBe('*r');
            expect(plain(g2)[r + 1]![c + 1]).toBe('');
          }
        });
      });
      it('sorted by every column: the same rows', () => {
        for (let c = 0; c < g.columns; c++) {
          for (const desc of [false, true]) {
            const r = sortRows(g, c, desc);
            if (!r.ok) continue;
            const g2 = roundTrip(apply(t, r));
            expect(plain(g2).map((x) => x.join('|')).sort()).toEqual(plain(g).map((x) => x.join('|')).sort());
          }
        }
      });
      it('merged right and split, down and split: the cells come back', () => {
        g.rows.forEach((_, r) => {
          for (let c = 0; c + 1 < g.columns; c++) {
            if ((cellText(g, r, c + 1) ?? '') !== '') continue;
            const merged = mergeRight(g, r, c);
            if (!merged.ok) continue;
            const m = apply(t, merged);
            roundTrip(m);
            sameCells(g, grid(apply(m, splitCell(grid(m), r, c))));
          }
          for (let c = 0; c < g.columns && r + 1 < g.rows.length; c++) {
            if ((cellText(g, r + 1, c) ?? '') !== '') continue;
            const merged = mergeDown(g, r, c);
            if (!merged.ok) continue;
            const m = apply(t, merged);
            roundTrip(m);
            const back = grid(apply(m, splitCell(grid(m), r, c)));
            expect(plain(back)[r]![c]).toBe(plain(g)[r]![c]);
          }
        });
      });
      it('every row deleted, every column deleted: the others stay as they were', () => {
        for (let r = 0; r < g.rows.length; r++) {
          const d = deleteRow(g, r);
          if (!d.ok) continue;
          expect(plain(roundTrip(apply(t, d))), `row ${r + 1} deleted`).toEqual(plain(g).filter((_, k) => k !== r));
        }
        for (let c = 0; c < g.columns; c++) {
          const d = deleteColumn(g, c);
          if (!d.ok) continue;
          expect(plain(roundTrip(apply(t, d))), `column ${c + 1} deleted`).toEqual(plain(g).map((x) => x.filter((_, k) => k !== c)));
        }
      });
      it('a row inserted above and below every row: the others stay as they were', () => {
        for (let r = 0; r < g.rows.length; r++) {
          for (const side of ['above', 'below'] as const) {
            const e = insertRow(g, r, { side, cells: ['(n)', '[m]', '*k'] });
            if (!e.ok) continue;
            const g2 = roundTrip(apply(t, e));
            const want = plain(g);
            expect(plain(g2).filter((x) => x.join('|') !== '(n)|[m]|*k')).toEqual(want);
            expect(plain(g2).some((x) => x.join('|') === '(n)|[m]|*k')).toBe(true);
          }
        }
      });
      it('a column inserted first, of ( [ * cells: the others stay', () => {
        const e = insertColumn(g, 0, { cells: g.rows.map((_, r) => ['(c)', '[c]', '*c'][r % 3]!) });
        if (!e.ok) return;
        const g2 = roundTrip(apply(t, e));
        expect(plain(g2).map((x) => x.slice(1))).toEqual(plain(g));
        expect(plain(g2).map((x) => x[0])).toEqual(g.rows.map((_, r) => ['(c)', '[c]', '*c'][r % 3]));
      });
      it('in booktabs’ style, every cell as it was', () => {
        const r = publicationStyle(g);
        if (!r.ok) return;
        sameCells(g, roundTrip(apply(t, r)));
      });
    });
  }

  it('on random tables of such cells under booktabs’ rules, no edit loses a cell', () => {
    const cell = fc.constantFrom('', ' ', 'a', '(1)', '[x]', '*y', '(0.03)');
    fc.assert(
      fc.property(
        fc.constantFrom('tabular', 'longtable'),
        fc.integer({ min: 2, max: 4 }),
        fc.array(fc.array(cell, { minLength: 4, maxLength: 4 }), { minLength: 2, maxLength: 4 }),
        fc.constantFrom(' & ', '&'),
        fc.nat(),
        fc.nat(),
        (env, n, rows, sep, a, b) => {
          const lines = rows.map((r) => r.slice(0, n).map((x, k) => (k === 0 && x !== '' && x.trim() !== 'a' ? `{}${x}` : x)).join(sep) + ' \\\\');
          const t = `\\begin{${env}}{${'l'.repeat(n)}}\n\\toprule\n${lines[0]}\n\\midrule\n${lines.slice(1).join('\n')}\n\\bottomrule\n\\end{${env}}`;
          const g = grid(t);
          expect(print(g.table)).toBe(t);
          const want = plain(g);
          const r = a % g.rows.length;
          const c = b % n;
          const check = (e: EditResult): Grid | null => (e.ok ? roundTrip(apply(t, e)) : null);
          /** `xs` with its item `from` moved to `to`. */
          const moved = <T,>(xs: readonly T[], from: number, to: number): T[] => {
            const y = [...xs];
            y.splice(to, 0, ...y.splice(from, 1));
            return y;
          };
          const col = check(moveColumn(g, c, (c + 1) % n));
          if (col) expect(plain(col)).toEqual(want.map((x) => moved(x, c, (c + 1) % n)));
          const row = check(moveRow(g, r, (r + 1) % g.rows.length));
          if (row) expect(plain(row)).toEqual(moved(want, r, (r + 1) % g.rows.length));
          const tr = check(transpose(g));
          if (tr) expect(plain(tr)).toEqual(want[0]!.map((_, k) => want.map((x) => x[k]!)));
          for (const x of ['(z)', '[z]', '*z', '']) {
            const set = check(setCells(g, [{ row: r, col: c, text: x }]));
            if (set) expect(plain(set)[r]![c]).toBe(x);
          }
          const sorted = check(sortRows(g, c));
          if (sorted) expect(plain(sorted).map((x) => x.join('|')).sort()).toEqual(want.map((x) => x.join('|')).sort());
          const pasted = check(pasteGrid(g, r, c, [['(p)'], ['[q]']]));
          if (pasted) expect(plain(pasted)[r]![c]).toBe('(p)');
          const noRow = check(deleteRow(g, r));
          if (noRow) expect(plain(noRow)).toEqual(want.filter((_, k) => k !== r));
          const noCol = check(deleteColumn(g, c));
          if (noCol) expect(plain(noCol)).toEqual(want.map((x) => x.filter((_, k) => k !== c)));
          const newCol = check(insertColumn(g, c, { cells: want.map((_, k) => ['(c)', '[c]', '*c'][k % 3]!) }));
          if (newCol) expect(plain(newCol)).toEqual(want.map((x, k) => moved([...x, ['(c)', '[c]', '*c'][k % 3]!], x.length, c)));
          for (const side of ['above', 'below'] as const) {
            const added = ['(n)', '[m]', '*k', ''].slice(0, n);
            const newRow = check(insertRow(g, r, { side, cells: added }));
            // the new row is row r either way; `side` says whether it goes under the row end before it or above the rules of row r
            if (newRow) expect(plain(newRow)).toEqual(moved([...want, added], want.length, r));
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('booktabs’ rules take ( only in a longtable', () => {
    const tab = grid('\\begin{tabular}{ll}\n\\toprule\n(1) & a \\\\\n\\midrule (2) & b \\\\\n\\end{tabular}');
    expect(plain(tab)).toEqual([['(1)', 'a'], ['(2)', 'b']]);
    const long = grid('\\begin{longtable}{ll}\n\\toprule\n(lr) x & a \\\\\n\\end{longtable}');
    expect(plain(long)).toEqual([['x', 'a']]);
    expect(long.rows[0]!.row.lead.some((l) => l.kind === 'lead' && l.name === 'toprule' && l.args.length === 1)).toBe(true);
  });

  it('a ( written under a booktabs rule is guarded in a longtable, not in a tabular', () => {
    const tab = '\\begin{tabular}{ll}\n\\midrule\nx & a \\\\\n\\end{tabular}';
    expect(apply(tab, setCells(grid(tab), [{ row: 0, col: 0, text: '(1)' }]))).toBe('\\begin{tabular}{ll}\n\\midrule\n(1) & a \\\\\n\\end{tabular}');
    const long = tab.replaceAll('tabular', 'longtable');
    expect(apply(long, setCells(grid(long), [{ row: 0, col: 0, text: '(1)' }]))).toBe('\\begin{longtable}{ll}\n\\midrule\n{}(1) & a \\\\\n\\end{longtable}');
  });

  it('a [ under a rule in the first row is guarded; after the spec alone it is not', () => {
    const ruled = '\\begin{tabular}{ll}\n\\toprule\nx & a \\\\\n\\end{tabular}';
    expect(apply(ruled, setCells(grid(ruled), [{ row: 0, col: 0, text: '[1]' }]))).toBe('\\begin{tabular}{ll}\n\\toprule\n{}[1] & a \\\\\n\\end{tabular}');
    const bare = '\\begin{tabular}{ll}\nx & a \\\\\n\\end{tabular}';
    expect(apply(bare, setCells(grid(bare), [{ row: 0, col: 0, text: '[1]' }]))).toBe('\\begin{tabular}{ll}\n[1] & a \\\\\n\\end{tabular}');
  });

  it('a row put above a * under a rule guards it from the new row end', () => {
    const t = '\\begin{tabular}{ll}\na & b \\\\\n\\midrule\n*c & d \\\\\n\\end{tabular}';
    expect(apply(t, insertRow(grid(t), 1, { side: 'above' }))).toBe('\\begin{tabular}{ll}\na & b \\\\\n\\midrule\n& \\\\\n{}*c & d \\\\\n\\end{tabular}');
  });

  it('a row or column deleted guards the first cell that now follows a rule or row end that would take it', () => {
    const long = '\\begin{longtable}{ll}\n\\toprule\nx & y \\\\\n(1) & z \\\\\n\\end{longtable}';
    expect(apply(long, deleteRow(grid(long), 0))).toBe('\\begin{longtable}{ll}\n\\toprule\n{}(1) & z \\\\\n\\end{longtable}');
    const tab = long.replaceAll('longtable', 'tabular');
    expect(apply(tab, deleteRow(grid(tab), 0))).toBe('\\begin{tabular}{ll}\n\\toprule\n(1) & z \\\\\n\\end{tabular}');
    const cols = '\\begin{tabular}{ll}\na & [x] \\\\\nb & *y \\\\\n\\end{tabular}';
    expect(apply(cols, deleteColumn(grid(cols), 0))).toBe('\\begin{tabular}{l}\n[x] \\\\\n{}*y \\\\\n\\end{tabular}');
  });

  it('\\hline made a booktabs rule guards the [ and ( it would take', () => {
    const t = '\\begin{longtable}{ll}\n\\hline\n(1) & a \\\\\n\\hline\n[2] & b \\\\\n\\hline\n\\end{longtable}';
    const out = apply(t, publicationStyle(grid(t)));
    expect(out).toBe('\\begin{longtable}{ll}\n\\toprule\n{}(1) & a \\\\\n\\midrule\n{}[2] & b \\\\\n\\bottomrule\n\\end{longtable}');
    expect(plain(grid(out))).toEqual([['(1)', 'a'], ['[2]', 'b']]);
  });
});
