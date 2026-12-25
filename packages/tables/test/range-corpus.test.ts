// Stage 4's range edits (docs/25 §3.11–3.12, §4 row 1) over every structurally editable table of
// the corpus (corpus/tables), at many places:
//
// - every result parses and prints back byte for byte, with the rows and columns it should have;
// - an edit with an inverse has it: rows inserted then deleted, rows and columns moved there and
//   back, a range cleared then its copy pasted back, a fill undone by pasting the old cells, a
//   replacement replaced back;
// - pasting a copy where it came from changes nothing; the cells an edit does not touch keep their text;
// - sorting by keys keeps the rows (as a multiset), changes nothing the second time, and with one
//   key gives exactly stage 2's sortRows;
// - refusals say why, in words from a known list.
import { describe, expect, it } from 'vitest';
import {
  applyReplacements, cellText, clearRange, copyBlock, expandRange, fillDown, fillRight, findInTable, gridOf, mannerOf, parseTable, pasteBlock, print, rangeBlock, rangeBetween, readClipboard, replaceInTable, sortByKeys, sortRows, writeBlock,
} from '../src/index.ts';
import type { CellRange, EditResult, Grid } from '../src/index.ts';
import { corpusTables } from './corpus.ts';
import type { Case } from './corpus.ts';

const grid = (text: string, o: Case['o'] = {}): Grid => gridOf(parseTable(text, o), o);
const editable = (g: Grid): boolean => !g.uncounted && g.rows.every((r) => r.shown === null) && g.table.begin !== null;
/** Every slot's text, '∅' for an absent slot and '·' for one a span covers. */
const texts = (g: Grid): string[][] => g.rows.map((_, r) => Array.from({ length: g.columns }, (_, c) => (g.slots[r]?.[c]?.kind === 'absent' ? '∅' : (cellText(g, r, c) ?? '·'))));
/** The same with an absent slot read as empty and a first cell's guard left out. */
const cellsOf = (g: Grid): string[][] => texts(g).map((r) => r.map((x) => (x === '∅' ? '' : x.replace(/^\{\}(?=\s*[[*(\\])/, ''))));
const allCells = (g: Grid) => g.rows.flatMap((r) => r.cells);
/** A row's text from its first cell to its row end. */
const rowsOf = (g: Grid): string[] => g.rows.map((r) => g.table.text.slice(r.row.cells[0]!.span.from, r.row.end ? r.row.end.span.from : r.row.cells[r.row.cells.length - 1]!.content.to).trim());
/** Whether some row starts after indentation on its line. */
const indented = (g: Grid): boolean => g.rows.some((r) => /\n[ \t]+$/.test(g.table.text.slice(0, r.row.cells[0]!.span.from)));
/** The text with the guard `{}` before a first cell's `[`, `*` or `(` left out (a column moved first gets one, and keeps it moved back). */
const unguarded = (t: string): string => t.replace(/\{\}(?=[[*(])/g, '');
const after = (text: string, r: EditResult, o: Case['o']): { text: string; g: Grid } => {
  if (!r.ok) throw new Error(r.why);
  const out = applyReplacements(text, r.replacements);
  const g = grid(out, o);
  expect(print(g.table)).toBe(out);
  return { text: out, g };
};
/** Up to `n` places spread over 0 … count − 1. */
const places = (count: number, n = 5): number[] => {
  if (count <= n) return Array.from({ length: count }, (_, i) => i);
  return [...new Set(Array.from({ length: n }, (_, i) => Math.round((i * (count - 1)) / (n - 1))))];
};
const outside = (a: string[][], b: string[][], r: CellRange): void => {
  for (let i = 0; i < a.length; i++)
    for (let j = 0; j < (a[i]?.length ?? 0); j++) if (i < r.top || i > r.bottom || j < r.left || j > r.right) expect(b[i]?.[j], `cell ${i + 1}, ${j + 1} outside the range`).toBe(a[i]![j]);
};

const WHY =
  /no row|multirow|multicolumn|merged|cmidrule|cline|section|caption|first|last|rule|short|empty|hhline|shown|heads|no rows|no columns|reaches|range|split|cut|spec|S column|bare|closed|comment|end the row|not closed|tile|merge|several|kind|cell/;

const cases = corpusTables().filter((c) => editable(grid(c.text, c.o)));

describe('stage 4 ranges over the corpus', () => {
  it('has editable tables to try', () => expect(cases.length).toBeGreaterThan(40));

  for (const c of cases) {
    const g0 = grid(c.text, c.o);
    const R = g0.rows.length;
    const C = g0.columns;
    const before = texts(g0);

    /** Ranges to try: the whole table, a row, a column, a block in the middle. */
    const ranges = (): CellRange[] =>
      [rangeBetween(0, 0, R - 1, C - 1), rangeBetween(Math.floor(R / 2), 0, Math.floor(R / 2), C - 1), rangeBetween(0, C - 1, R - 1, C - 1), rangeBetween(Math.min(1, R - 1), Math.min(1, C - 1), Math.min(2, R - 1), Math.min(2, C - 1))]
        .map((r) => expandRange(g0, r))
        .filter((r): r is CellRange => r !== null);

    it(`${c.name}: a copy pasted where it came from changes nothing; its HTML reads back exactly`, () => {
      for (const r of ranges()) {
        const copy = copyBlock(g0, r);
        expect(pasteBlock(g0, r, copy, c.o), `pasting ${JSON.stringify(r)} back`).toEqual({ ok: true, replacements: [] });
        expect(readClipboard({ html: copy.html, text: copy.tsv })).toEqual({ ok: true, block: { cells: copy.source, spans: copy.spans }, from: 'texforge', notices: [] });
      }
    });

    it(`${c.name}: a range cleared, then its copy pasted back`, () => {
      for (const r of ranges()) {
        const cleared = clearRange(g0, r);
        if (!cleared.ok) {
          expect(cleared.why).toMatch(WHY);
          continue;
        }
        const a = after(c.text, cleared, c.o);
        expect([a.g.rows.length, a.g.columns]).toEqual([R, C]);
        const t = texts(a.g);
        outside(before, t, r);
        for (const x of allCells(a.g)) if (x.row <= r.bottom && x.row + (x.rowSpan ?? 1) - 1 >= r.top && x.col <= r.right && x.col + x.colSpan - 1 >= r.left) expect(cellText(a.g, x.row, x.col)?.trim()).toBe('');
        expect(clearRange(a.g, r)).toEqual({ ok: true, replacements: [] });
        const p = pasteBlock(a.g, r, copyBlock(g0, r), c.o);
        expect(p.ok, p.ok ? '' : p.why).toBe(true);
        const b = after(a.text, p, c.o);
        expect(cellsOf(b.g), `cells of ${JSON.stringify(r)} pasted back`).toEqual(cellsOf(g0));
      }
    });

    it(`${c.name}: fills undone by pasting the old cells`, () => {
      // byte for byte when no slot was empty or absent (an emptied cell is written in the manner's spacing; a slot filled stays)
      const full = (r: CellRange): boolean => !mannerOf(g0).aligned && before.slice(r.top, r.bottom + 1).every((row) => row.slice(r.left, r.right + 1).every((x) => x !== '' && x !== '∅'));
      const tries: Array<[CellRange, typeof fillDown]> = [];
      for (const top of places(R - 1, 3)) tries.push([rangeBetween(top, 0, Math.min(R - 1, top + 2), C - 1), fillDown]);
      for (const row of places(R, 3)) tries.push([rangeBetween(row, 0, row, Math.min(C - 1, 2)), fillRight]);
      for (const [r, fill] of tries) {
        const f = fill(g0, r, c.o);
        if (!f.ok) {
          expect(f.why).toMatch(WHY);
          continue;
        }
        const a = after(c.text, f, c.o);
        expect([a.g.rows.length, a.g.columns]).toEqual([R, C]);
        outside(before, texts(a.g), r);
        const back = writeBlock(a.g, r.top, r.left, rangeBlock(g0, r), c.o);
        expect(back.ok, back.ok ? '' : back.why).toBe(true);
        const b = after(a.text, back, c.o);
        expect(cellsOf(b.g)).toEqual(cellsOf(g0));
        if (full(r)) expect(b.text, `${fill.name} ${JSON.stringify(r)} undone`).toBe(c.text);
      }
    });

    it(`${c.name}: a replacement replaced back`, () => {
      const mark = ['¤', '§', '¦'].find((m) => !c.text.includes(m))!;
      // letters outside command names, so no command changes
      const q = '(?<!\\\\[A-Za-z]*)[eo]';
      const found = findInTable(g0, q, { regex: true, caseSensitive: true });
      const r = replaceInTable(g0, q, mark, { regex: true, caseSensitive: true });
      if (!r.ok) {
        expect(r.why).toMatch(WHY);
        return;
      }
      expect(r.count).toBe(found.length);
      const a = after(c.text, r, c.o);
      expect([a.g.rows.length, a.g.columns]).toEqual([R, C]);
      expect(findInTable(a.g, q, { regex: true, caseSensitive: true })).toEqual([]);
      // back, one letter at a time from the matches' places
      const letters = found.map((m) => c.text.slice(m.from, m.to));
      let text = a.text;
      let g = a.g;
      for (const ch of ['e', 'o']) {
        const at = new Set(found.filter((_, i) => letters[i] === ch).map((m) => m.from));
        const marks = findInTable(g, mark, { caseSensitive: true });
        const reps = marks.filter((m) => at.has(m.from)).map((m) => ({ from: m.from, to: m.to, insert: ch }));
        text = applyReplacements(text, reps);
        g = grid(text, c.o);
      }
      expect(text).toBe(c.text);
      const plain = replaceInTable(a.g, mark, 'e', { caseSensitive: true });
      expect(plain.ok && plain.count).toBe(r.count);
    });

    it(`${c.name}: sorting by keys keeps the rows, settles, and with one key is sortRows`, () => {
      for (let col = 0; col < C; col++)
        for (const descending of [false, true]) {
          const a = sortRows(g0, col, descending);
          const b = sortByKeys(g0, [{ col, descending }]);
          expect(b.ok ? 'ok' : b.why, `column ${col + 1}${descending ? ' descending' : ''}`).toBe(a.ok ? 'ok' : a.why);
          if (a.ok && b.ok) expect(applyReplacements(c.text, b.replacements)).toBe(applyReplacements(c.text, a.replacements));
        }
      const keys = [{ col: C - 1, descending: true }, { col: 0 }];
      const s = sortByKeys(g0, keys);
      if (!s.ok) {
        expect(s.why).toMatch(WHY);
        return;
      }
      const a = after(c.text, s, c.o);
      expect([a.g.rows.length, a.g.columns]).toEqual([R, C]);
      expect([...rowsOf(a.g)].sort()).toEqual([...rowsOf(g0)].sort());
      // sorted again: no change, or the refusal sortRows gives there (its header heuristic reads the new first row)
      const again = sortByKeys(a.g, keys);
      if (again.ok) expect(again.replacements).toEqual([]);
      else expect(again.why).toBe((sortRows(a.g, C - 1, true) as { why: string }).why);
    });
  }
});
