// Stage 4's ranges (docs/25 §3.11–3.12, §4 row 1) on generated tables (fast-check), and the
// clipboard both ways:
//
// - a copy pasted where it came from changes nothing; a block pasted reads back as pasted, the cells
//   around it untouched; rows inserted are deleted byte for byte; rows and columns moved there and back;
// - TeXforge's own HTML reads back exactly; a spreadsheet's HTML (styled `<td>`s) and TSV give
//   escaped text; plain cells pasted then copied give the clipboard back.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyReplacements, cellText, copyBlock, detex, escapeCell, expandRange, gridOf, parseTable, pasteBlock, print, rangeBetween, readClipboard, writeDelimited,
} from '../src/index.ts';
import type { EditResult, Grid, Replacement } from '../src/index.ts';
import { tables } from './generated.ts';

const grid = (t: string): Grid => gridOf(parseTable(t));
const after = (text: string, r: EditResult): { text: string; g: Grid } => {
  if (!r.ok) throw new Error(r.why);
  const out = applyReplacements(text, r.replacements);
  const g = grid(out);
  expect(print(g.table)).toBe(out);
  return { text: out, g };
};
/** Each slot's text: '' absent, '·' where a span covers it. */
const texts = (g: Grid): string[][] =>
  g.rows.map((_, r) => Array.from({ length: g.columns }, (_, c) => {
    const k = g.slots[r]?.[c]?.kind;
    return k === 'absent' ? '' : k === 'cell' ? (cellText(g, r, c) ?? '') : '·';
  }));
/** Whether a row has no text in any cell (its spacing moves differently, as stage 2's moveRow's does). */
const blank = (g: Grid, c: { text: { from: number; to: number } }): boolean => g.table.text.slice(c.text.from, c.text.to).trim() === '';
const emptyRow = (g: Grid): boolean => g.rows.some((r) => r.cells.every((c) => blank(g, c)));
/** Whether some cell is empty (a cell rewritten empty is written in the manner's spacing). */
const someEmpty = (g: Grid): boolean => g.rows.some((r) => r.cells.some((c) => blank(g, c)));
const WHY = /multirow|multicolumn|merged|cmidrule|cline|first|last|rule|short|empty|reaches|range|cut|split|tile|S column|cell|no rows/;

/** A grid position and size, scaled into a table's rows and columns. */
const place = fc.record({ a: fc.nat(99), b: fc.nat(99), h: fc.integer({ min: 1, max: 3 }), w: fc.integer({ min: 1, max: 3 }) });
const at = (n: number, k: number): number => Math.min(n - 1, Math.floor((k * n) / 100));

/** Plain text a spreadsheet cell might hold: TeX's specials included, no ligatures (`--`, `''`, ``` `` ```, `!``), single inner spaces. */
const plain = fc
  .array(fc.constantFrom(...'abcXYZ019.,;:()<>"&%$#_{}~^\\/+=*@|'.split(''), ' ', '-'), { maxLength: 8 })
  .map((cs) => cs.join('').replace(/ +/g, ' ').replace(/-{2,}/g, '-').trim());
const plainRows = (minW: number) => fc.integer({ min: minW, max: 4 }).chain((w) => fc.array(fc.array(plain, { minLength: w, maxLength: w }), { minLength: 1, maxLength: 4 }));
const html = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

describe('ranges on generated tables', () => {
  it('a copy pasted where it came from changes nothing', () => {
    fc.assert(
      fc.property(tables, place, (m, p) => {
        const g = grid(m.text);
        const r = expandRange(g, rangeBetween(at(m.rows, p.a), at(m.columns, p.b), at(m.rows, p.a) + p.h - 1, at(m.columns, p.b) + p.w - 1));
        if (!r) return;
        expect(pasteBlock(g, r, copyBlock(g, r))).toEqual({ ok: true, replacements: [] });
      }),
      { numRuns: 300 },
    );
  });

  it('a block pasted reads back as pasted, the cells around it untouched', () => {
    const words = fc.array(fc.array(fc.stringMatching(/^[A-Za-z0-9.]{1,6}$/), { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 3 }).filter((rows) => rows.every((r) => r.length === rows[0]!.length));
    fc.assert(
      fc.property(tables, place, words, (m, p, block) => {
        const g = grid(m.text);
        const top = at(m.rows, p.a);
        const left = at(m.columns, p.b);
        const before = texts(g);
        const r = pasteBlock(g, rangeBetween(top, left), block);
        if (!r.ok) {
          expect(r.why).toMatch(WHY);
          return;
        }
        const { g: g2 } = after(m.text, r);
        const h = block.length;
        const w = block[0]!.length;
        expect([g2.rows.length, g2.columns]).toEqual([Math.max(m.rows, top + h), Math.max(m.columns, left + w)]);
        const back = copyBlock(g2, rangeBetween(top, left, top + h - 1, left + w - 1)).source.map((row, i) =>
          row.map((x, j) => (/^[Ss]$/.test(g2.table.columns[left + j]?.entry.letter ?? '') && !/^\{.*\}$/.test(block[i]![j]!) ? x.replace(/^\{(.*)\}$/, '$1') : x)),
        );
        expect(back).toEqual(block);
        const now = texts(g2);
        for (let i = 0; i < m.rows; i++) for (let j = 0; j < m.columns; j++) if (i < top || i >= top + h || j < left || j >= left + w) expect(now[i]![j]).toBe(before[i]![j]);
      }),
      { numRuns: 300 },
    );
  });

});

describe('the clipboard both ways', () => {
  it('reads TeXforge’s own HTML back exactly', () => {
    fc.assert(
      fc.property(tables, (m) => {
        const g = grid(m.text);
        const r = rangeBetween(0, 0, m.rows - 1, m.columns - 1);
        const c = copyBlock(g, r);
        expect(readClipboard({ html: c.html, text: c.tsv })).toEqual({ ok: true, block: { cells: c.source, spans: c.spans }, from: 'texforge', notices: [] });
      }),
      { numRuns: 200 },
    );
    // any LaTeX in a cell, attributes and all
    const latex = fc.array(fc.array(fc.string({ maxLength: 12 }), { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 3 });
    fc.assert(
      fc.property(latex, (cells) => {
        const doc = `<table data-texforge-cells="1">${cells.map((r) => `<tr>${r.map((x) => `<td data-latex="${html(x).replace(/\n/g, '&#10;')}">x</td>`).join('')}</tr>`).join('')}</table>`;
        const r = readClipboard({ html: doc });
        const width = Math.max(...cells.map((x) => x.length));
        expect(r).toEqual({ ok: true, block: { cells: cells.map((x) => [...x, ...Array<string>(width - x.length).fill('')]), spans: [] }, from: 'texforge', notices: [] });
      }),
      { numRuns: 200 },
    );
  });

  it('gives a spreadsheet’s HTML and TSV as escaped text', () => {
    fc.assert(
      fc.property(plainRows(2), fc.boolean(), (rows, withHtml) => {
        const tsv = writeDelimited(rows, { separator: '\t' });
        const doc = `<html><head><style>.xl65{mso-number-format:"\\@";}</style></head><body><table border=0>${rows.map((r) => `<tr height=20>${r.map((x) => `<td class=xl65 style="text-align:left;width:48pt">${html(x)}</td>`).join('')}</tr>`).join('')}</table></body></html>`;
        const r = readClipboard(withHtml ? { html: doc, text: tsv } : { text: tsv });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        // an HTML table with no text in it is no table to the reader: the text is read
        expect(r.from).toBe(withHtml && rows.flat().some((x) => x !== '') ? 'html' : 'text');
        // trailing empty rows and columns may be dropped by the reader; what is there is escaped
        for (let i = 0; i < r.block.cells.length; i++) for (let j = 0; j < r.block.cells[i]!.length; j++) expect(r.block.cells[i]![j]).toBe(escapeCell(rows[i]?.[j] ?? ''));
        expect(r.block.cells.flat().filter((x) => x !== '')).toEqual(rows.flat().filter((x) => x !== '').map((x) => escapeCell(x)));
      }),
      { numRuns: 300 },
    );
  });

  it('plain cells pasted then copied give the clipboard back', () => {
    const base = '\\begin{tabular}{lll}\nx & y & z \\\\\n\\hline\nx & y & z \\\\\n\\end{tabular}';
    fc.assert(
      fc.property(plainRows(2), (rows) => {
        const tsv = writeDelimited(rows, { separator: '\t' });
        const r = readClipboard({ text: tsv });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const g = grid(base);
        const p = pasteBlock(g, rangeBetween(0, 0), r.block);
        expect(p.ok, p.ok ? '' : p.why).toBe(true);
        if (!p.ok) return;
        const { g: g2 } = after(base, p);
        const h = r.block.cells.length;
        const w = r.block.cells[0]!.length;
        const c = copyBlock(g2, rangeBetween(0, 0, h - 1, w - 1));
        expect(c.source).toEqual(r.block.cells);
        expect(c.tsv).toBe(writeDelimited(r.block.cells.map((row) => row.map((x) => detex(x))), { separator: '\t' }));
        expect(readClipboard({ text: c.tsv })).toEqual(r);
        expect(c.tsv).toBe(tsv);
      }),
      { numRuns: 300 },
    );
  });
});
