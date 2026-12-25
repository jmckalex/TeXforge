// Stage 6's edits over the corpus (corpus/tables), at every column of every editable table:
//
// - conversions to S and to D and back (text → S → text, text → D → text, S → D → S, D → S → D):
//   the result parses and prints back byte for byte, the column is of the kind meant, its numbers
//   keep their values row by row, and the way back gives the text byte for byte when the column
//   writes its numbers alike (one sign style, one exponent style…);
// - rounding as text (values rounded exactly) and as siunitx's options;
// - sign styles and uncertainty styles, there and back;
// - a unit moved into the header and back;
// - a computed row added, recognised and deleted; a computed column added and deleted.
import { describe, expect, it } from 'vitest';
import { analyzeColumn, bodyNumbers, headerRowsOf } from '../src/columns.ts';
import type { ColumnNumbers } from '../src/columns.ts';
import { addComputedColumn, addComputedRow, recognizeComputed, updateComputed } from '../src/computed.ts';
import { convertColumn } from '../src/convert.ts';
import type { ConvertOptions, NumbersEdit } from '../src/convert.ts';
import { formatDec, roundPlaces } from '../src/decimal.ts';
import { applyReplacements, deleteColumn, deleteRow, gridOf, parseTable, print } from '../src/index.ts';
import type { EditResult, Grid } from '../src/index.ts';
import { roundColumn, setSignStyle, setUncertaintyStyle, unitToCells, unitToHeader } from '../src/numedit.ts';
import type { NumbersResult } from '../src/numedit.ts';
import { valueOf } from '../src/numbers.ts';
import { corpusTables } from './corpus.ts';
import type { Case } from './corpus.ts';

const grid = (text: string, o: Case['o']): Grid => gridOf(parseTable(text, o), o);
const apply = (text: string, r: EditResult | NumbersEdit | NumbersResult): string => {
  if (!r.ok) throw new Error(r.why);
  return applyReplacements(text, r.replacements);
};
const editable = (g: Grid): boolean => !g.uncounted && g.rows.every((r) => r.shown === null) && g.table.begin !== null;
/** The column's body numbers' values by row. */
const values = (a: ColumnNumbers): string[] => bodyNumbers(a).map((x) => `${x.row}:${formatDec(valueOf(x.n))}`);
/** Whether the column writes its numbers alike, so that a way back can be exact. */
function alike(a: ColumnNumbers): boolean {
  const ns = bodyNumbers(a).map((x) => x.n);
  const one = <T>(xs: T[]): boolean => new Set(xs.map((x) => JSON.stringify(x))).size <= 1;
  return (
    one(ns.filter((n) => n.sign?.char === '-').map((n) => n.sign!.style)) &&
    one(ns.map((n) => n.math)) &&
    one(ns.filter((n) => n.exponent).map((n) => [n.exponent!.style, n.text.slice(n.exponent!.part.from, n.exponent!.valuePart.from)])) &&
    one(ns.filter((n) => n.uncertainty).map((n) => [n.uncertainty!.style, n.uncertainty!.pm ?? '', n.text.slice(n.uncertainty!.part.from, n.uncertainty!.valuePart.from)])) &&
    one(ns.filter((n) => n.group).map((n) => n.group)) &&
    one(ns.map((n) => n.wrappers.map((w) => w.name).join())) &&
    one(ns.filter((n) => n.suffix).map((n) => n.text.slice(n.suffix!.part.from, n.suffix!.part.to))) &&
    ns.every((n) => !n.sign || n.sign.char === '-') &&
    ns.every((n) => n.decor === null && n.comparator === null)
  );
}
/** The text after the spec (the body and the end). */
const afterSpec = (text: string, o: Case['o']): string => text.slice(parseTable(text, o).body.from);

const cases = corpusTables().filter((c) => editable(grid(c.text, c.o)));

describe('stage 6 over the corpus', () => {
  it('has numeric columns to try', () => {
    let n = 0;
    for (const c of cases) {
      const g = grid(c.text, c.o);
      for (let k = 0; k < g.columns; k++) if (analyzeColumn(g, k, { types: c.o.types }).numbers > 0) n++;
    }
    expect(n).toBeGreaterThan(60);
  });

  for (const c of cases) {
    const o = { types: c.o.types };
    it(`${c.name}: conversions to S and D and back`, () => {
      const g = grid(c.text, c.o);
      const head = headerRowsOf(g);
      for (let col = 0; col < g.columns; col++) {
        const a = analyzeColumn(g, col, { ...o, headerRows: head });
        if (a.numbers === 0 && a.kind.kind === 'text') continue;
        const from = a.kind.kind;
        const targets = from === 'text' ? (['S', 'D'] as const) : from === 'S' ? (['D', 'text'] as const) : (['S', 'text'] as const);
        for (const to of targets) {
          const where = `column ${col + 1} ${from} → ${to}`;
          const r = convertColumn(g, col, to, o);
          if (!r.ok) {
            // only a spec the grid cannot rewrite is refused
            expect(r.why, where).toMatch(/column type|repeated|nested|counted|shown|multicolumn/);
            continue;
          }
          const out = apply(c.text, r);
          const g2 = grid(out, c.o);
          expect(print(g2.table), `${where}: round trip`).toBe(out);
          expect(g2.columns, `${where}: columns`).toBe(g.columns);
          expect(g2.rows.length, `${where}: rows`).toBe(g.rows.length);
          const b = analyzeColumn(g2, col, { ...o, headerRows: head });
          expect(b.kind.kind, `${where}: kind`).toBe(to);
          expect(values(b), `${where}: values`).toEqual(values(a));
          // and back
          const back: ConvertOptions = from === 'text'
            ? { ...o, letter: a.letter ?? 'r', unwrap: r.wrapped, ...(a.manner.sign ? { sign: a.manner.sign } : {}), ...(a.manner.exponent ? { exponent: a.manner.exponent.style } : {}), marker: a.manner.marker, group: a.manner.group, ...(a.manner.uncertainty ? { uncertainty: { style: a.manner.uncertainty, pm: a.manner.pm } } : {}) }
            : o;
          const r2 = convertColumn(g2, col, from, back);
          expect(r2.ok, `${where}: the way back (${r2.ok ? '' : r2.why})`).toBe(true);
          const out2 = apply(out, r2);
          const g3 = grid(out2, c.o);
          expect(print(g3.table), `${where}: round trip back`).toBe(out2);
          expect(values(analyzeColumn(g3, col, { ...o, headerRows: head })), `${where}: values back`).toEqual(values(a));
          // a column inside *{n}{…} comes back unrolled: its cells exactly
          const rolled = g.table.columns[col]!.repeats.length > 0;
          if (alike(a) && from === 'text' && !rolled) expect(out2, `${where}: back exactly`).toBe(c.text);
          if (alike(a) && from === 'text' && rolled) expect(afterSpec(out2, c.o), `${where}: the cells back exactly`).toBe(afterSpec(c.text, c.o));
          if (alike(a) && from !== 'text') expect(afterSpec(out2, c.o), `${where}: the cells back exactly`).toBe(afterSpec(c.text, c.o));
        }
      }
    });

    it(`${c.name}: rounding, signs, uncertainties`, () => {
      const g = grid(c.text, c.o);
      const head = headerRowsOf(g);
      for (let col = 0; col < g.columns; col++) {
        const a = analyzeColumn(g, col, { ...o, headerRows: head });
        if (a.numbers === 0) continue;
        const where = `column ${col + 1}`;
        // rounding as text to one decimal fewer
        const places = Math.max(0, a.manner.decimals - 1);
        const r = roundColumn(g, col, { mode: 'places', precision: places }, { ...o, how: 'text' });
        expect(r.ok, `${where}: rounding (${r.ok ? '' : r.why})`).toBe(true);
        const out = apply(c.text, r);
        const g2 = grid(out, c.o);
        expect(print(g2.table), `${where}: round trip after rounding`).toBe(out);
        const before = bodyNumbers(a);
        const after = bodyNumbers(analyzeColumn(g2, col, { ...o, headerRows: head }));
        expect(after.map((x) => x.row), `${where}: rows after rounding`).toEqual(before.map((x) => x.row));
        after.forEach((x, i) => {
          const n = before[i]!.n;
          if ((n.decimals ?? '').length <= places && !n.uncertainty) return;
          if (a.kind.kind === 'D' && /\\mathbf/.test(n.text.slice(n.digits.from, n.digits.to))) return;
          expect(formatDec(x.n.mantissa), `${where} row ${x.row + 1}: rounded`).toBe(formatDec(roundPlaces(n.mantissa, places)));
        });
        // rounding as siunitx's options
        if (a.kind.kind === 'S' && !g.table.columns[col]!.repeats.length) {
          const s = roundColumn(g, col, { mode: 'figures', precision: 2 }, o);
          const t = apply(c.text, s);
          expect(print(grid(t, c.o).table)).toBe(t);
          expect(t).toContain('round-mode=figures');
        }
        // sign styles there and back
        const negs = before.filter((x) => x.n.sign?.char === '-');
        if (negs.length && a.kind.kind === 'text') {
          const style0 = negs[0]!.n.sign!.style;
          const other = style0 === 'math' ? 'textminus' : 'math';
          const s1 = setSignStyle(g, col, other, o);
          expect(s1.ok, `${where}: sign style`).toBe(true);
          const t1 = apply(c.text, s1);
          const g3 = grid(t1, c.o);
          expect(print(g3.table)).toBe(t1);
          expect(values(analyzeColumn(g3, col, { ...o, headerRows: head })), `${where}: values after the sign style`).toEqual(values(a));
          const s2 = setSignStyle(g3, col, style0, o);
          const t2 = apply(t1, s2);
          if (alike(a) && s1.ok && s1.notes.every((x) => !x.includes('kept in math')) && style0 !== 'inmath') expect(t2, `${where}: sign style back`).toBe(c.text);
        }
        // uncertainty styles there and back
        const uncs = before.filter((x) => x.n.uncertainty);
        if (uncs.length && a.kind.kind !== 'D') {
          const style0 = uncs[0]!.n.uncertainty!.style;
          const u1 = setUncertaintyStyle(g, col, style0 === 'compact' ? 'separate' : 'compact', o);
          const t1 = apply(c.text, u1);
          const g3 = grid(t1, c.o);
          expect(print(g3.table)).toBe(t1);
          const u2 = setUncertaintyStyle(g3, col, style0, o);
          const t2 = apply(t1, u2);
          expect(values(analyzeColumn(grid(t2, c.o), col, { ...o, headerRows: head }))).toEqual(values(a));
          if (alike(a) && style0 === 'compact') expect(t2, `${where}: uncertainty style back`).toBe(c.text);
        }
      }
    });

    it(`${c.name}: units, computed rows and columns`, () => {
      const g = grid(c.text, c.o);
      const head = headerRowsOf(g);
      for (let col = 0; col < g.columns; col++) {
        const a = analyzeColumn(g, col, { ...o, headerRows: head });
        if (a.numbers === 0) continue;
        const u = unitToHeader(g, col, o);
        if (u.ok) {
          const t1 = apply(c.text, u);
          const g2 = grid(t1, c.o);
          expect(print(g2.table)).toBe(t1);
          expect(values(analyzeColumn(g2, col, { ...o, headerRows: head }))).toEqual(values(a));
          const u2 = unitToCells(g2, col, { ...o, sep: u.move!.sep });
          expect(u2.ok, `column ${col + 1}: the unit back (${u2.ok ? '' : u2.why})`).toBe(true);
          const t2 = apply(t1, u2);
          expect(print(grid(t2, c.o).table)).toBe(t2);
        }
      }
      // a computed row at the body's end, recognised, then deleted
      const found = recognizeComputed(g, o);
      if (found.rows.length || found.columns.length) {
        const up = updateComputed(g, found, o);
        expect(up.ok && up.replacements, 'computed values already agree').toEqual([]);
      }
      const r = addComputedRow(g, 'sum', { ...o, rule: 'none' });
      if (!r.ok) return;
      const t1 = apply(c.text, r);
      const g2 = grid(t1, c.o);
      expect(print(g2.table)).toBe(t1);
      const computable = found.rows.length === 0 && r.notes.length === 0;
      if (computable && g2.rows.length === g.rows.length + 1) {
        const again = recognizeComputed(g2, o);
        if (again.rows.length) expect(again.rows.map((x) => x.row)).toContain(r.row);
      }
      expect(apply(t1, deleteRow(g2, r.row!)), 'the computed row deleted').toBe(c.text);
      const ruled = addComputedRow(g, 'mean', o);
      if (ruled.ok) {
        const t = apply(c.text, ruled);
        expect(print(grid(t, c.o).table)).toBe(t);
      }
      const k = addComputedColumn(g, 'sum', o);
      if (k.ok) {
        const t = apply(c.text, k);
        const g3 = grid(t, c.o);
        expect(print(g3.table)).toBe(t);
        expect(g3.columns).toBe(g.columns + 1);
        expect(apply(t, deleteColumn(g3, k.col!)), 'the computed column deleted').toBe(c.text);
      }
    });
  }
});
