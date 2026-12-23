// Markdown pipe tables and HTML tables (docs/25 stage 9): reading (alignment, inline Markdown,
// spans, `<th>`, entities, hidden cells, Excel's class styles), writing Markdown, the limits, and
// that adversarial inputs (unclosed tags, quotes and brackets by the thousand) are read in linear
// time. The clipboard function gives what the editor's paste reader gives on the same HTML.
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { htmlGrid } from '../../../editor/src/assist/table-read.ts';
import { clipboardHtmlTable, inlineText, readHtml, readHtmlTable, readMarkdownTable, writeMarkdown } from '../../src/index.ts';
import type { DataGrid } from '../../src/index.ts';

const FIX = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../fixtures');
const text = (f: string): string => fs.readFileSync(path.join(FIX, f), 'utf8');
const ms = (f: () => void): number => {
  const t0 = performance.now();
  f();
  return performance.now() - t0;
};

describe('Markdown', () => {
  it('reads a pipe table outside fenced code, with alignment and inline Markdown', () => {
    const r = readMarkdownTable(text('planets.md'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.tables).toBe(2);
    expect(r.value.align).toEqual(['l', 'r', 'c', null]);
    expect(r.value.rows).toEqual([
      ['Planet', 'Mass (10^24 kg)', 'Moons', 'Notes'],
      ['Mercury', '0.330', '0', 'closest to the Sun'],
      ['Venus', '4.87', '0', 'hot | bright'],
      ['Earth', '5.97', '1', 'home'],
      ['Mars', '0.642', '2', 'red & dusty'],
    ]);
    expect(r.value.emphasis?.[1]?.[0]).toBe('b');
    expect(r.value.kinds).toEqual(['text', 'number', 'number', 'text']);
    const second = readMarkdownTable(text('planets.md'), { index: 1 });
    expect(second.ok && second.value.rows).toEqual([['A', 'B'], ['second', 'table']]);
    expect(readMarkdownTable(text('planets.md'), { index: 2 }).ok).toBe(false);
  });
  it('follows GitHub: rows cut or filled to the header, outer pipes optional', () => {
    const r = readMarkdownTable('a | b\n--|--\n1 | 2 | 3\n4\n');
    // a line without a pipe ends the table
    expect(r.ok && r.value.rows).toEqual([['a', 'b'], ['1', '2']]);
    const s = readMarkdownTable('| a | b |\n|---|---|\n| 1 |\n');
    expect(s.ok && s.value.rows).toEqual([['a', 'b'], ['1', '']]);
    expect(readMarkdownTable('a\n---\n').ok).toBe(false); // a heading's underline
    expect(readMarkdownTable('| a |\n|---|\n| 1 |\n').ok).toBe(true);
  });
  it('makes inline Markdown plain', () => {
    expect(inlineText('**bold**')).toEqual({ text: 'bold', bold: true, italic: false });
    expect(inlineText('***both***')).toEqual({ text: 'both', bold: true, italic: true });
    expect(inlineText('_it_')).toEqual({ text: 'it', bold: false, italic: true });
    expect(inlineText('snake_case_name').text).toBe('snake_case_name');
    expect(inlineText('a **b** c').text).toBe('a b c');
    expect(inlineText('2 * 3 * 4').text).toBe('2 * 3 * 4');
    expect(inlineText('![alt](x.png) and [t](u)').text).toBe('alt and t');
    expect(inlineText('`a|b` \\* &lt;x&gt; <br> <span>s</span>').text).toBe('a|b * <x> s');
  });
  it('writes a pipe table and reads it back', () => {
    const g: DataGrid = { rows: [['Name', 'Value'], ['a|b', '1.5'], ['*x*', '-2']], columns: 2, spans: [], header: 1, align: [null, null], kinds: ['text', 'number'] };
    const md = writeMarkdown(g);
    expect(md).toBe('| Name  | Value |\n| ----- | ----: |\n| a\\|b  | 1.5   |\n| \\*x\\* | -2    |\n');
    const back = readMarkdownTable(md);
    expect(back.ok && back.value.rows).toEqual(g.rows);
  });
  it('round-trips plain cells (fast-check)', () => {
    const cell = fc.string({ unit: fc.constantFrom('a', 'b', ' ', '|', '*', '_', '`', '[', ']', '<', '>', '\\', '1', '&', '#'), minLength: 1, maxLength: 8 }).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s !== '');
    fc.assert(
      fc.property(fc.array(fc.array(cell, { minLength: 2, maxLength: 2 }), { minLength: 2, maxLength: 5 }), (rows) => {
        const g: DataGrid = { rows, columns: 2, spans: [], header: 1, align: [null, null], kinds: ['text', 'text'] };
        const back = readMarkdownTable(writeMarkdown(g));
        expect(back.ok && back.value.rows).toEqual(rows);
      }),
      { numRuns: 400 },
    );
  });
  it('is linear on adversarial cells', () => {
    const cell = '['.repeat(20_000) + '`'.repeat(3) + '&'.repeat(20_000) + '<'.repeat(20_000) + '*a'.repeat(10_000);
    expect(ms(() => inlineText(cell))).toBeLessThan(500);
    const many = `| a | b |\n|---|---|\n${'| x | y |\n'.repeat(50_000)}`;
    expect(ms(() => expect(readMarkdownTable(many).ok).toBe(true))).toBeLessThan(3_000);
    expect(readMarkdownTable(many, { limits: { maxRows: 1000 } })).toEqual({ ok: false, why: 'a table has more than 1000 rows' });
  });
});

describe('HTML', () => {
  it('reads a spreadsheet\u2019s table: header rows, spans, class styles, hidden rows, line breaks, scripts ignored', () => {
    const r = readHtmlTable(text('spreadsheet.html'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.tables).toBe(1);
    expect(r.value.header).toBe(2);
    expect(r.value.rows).toEqual([
      ['Item', 'Cost €', ''],
      ['', '2023', '2024'],
      ['Paper', '1,200', '2,400'],
      ['Ink black', '350', '410'],
      ['Total', '1,550', '2,810'],
    ]);
    expect(r.value.spans).toEqual([{ row: 0, col: 0, rows: 2, cols: 1 }, { row: 0, col: 1, rows: 1, cols: 2 }]);
    expect(r.value.emphasis?.[0]?.[1]).toBe('b');
    expect(r.value.emphasis?.[3]?.[1]).toBe('i');
    expect(r.value.emphasis?.[4]?.[0]).toBe('b');
    expect(r.value.align).toEqual([null, 'r', 'r']);
    expect(r.value.kinds).toEqual(['text', 'number', 'number']);
  });
  it('decodes entities, takes a nested table\u2019s text, and chooses among tables', () => {
    const html = '<p>x</p><table><tr><td>a &amp; b &#x263A; &#9731; &copy;</td><td><table><tr><td>in</td><td>ner</td></tr></table></td></tr></table><table><tr><td>2nd</td></tr></table>';
    const r = readHtmlTable(html);
    expect(r.ok && r.value.rows).toEqual([['a & b ☺ ☃ ©', 'in ner']]);
    expect(r.ok && r.notices.join(' ')).toMatch(/2 tables.*inside a cell/);
    const second = readHtmlTable(html, { index: 1 });
    expect(second.ok && second.value.rows).toEqual([['2nd']]);
  });
  it('reads rows with their end tags left out, and loose rows', () => {
    const r = readHtmlTable('<table><tr><td>1<td>2<tr><td>3<td>4</table>');
    expect(r.ok && r.value.rows).toEqual([['1', '2'], ['3', '4']]);
    const loose = readHtmlTable('<tr><td>a</td><td>b</td></tr>');
    expect(loose.ok && loose.value.rows).toEqual([['a', 'b']]);
  });
  it('clamps spans and keeps to its limits', () => {
    const r = readHtmlTable('<table><tr><td colspan=99999>x</td></tr><tr><td>y</td></tr></table>');
    expect(r.ok && r.value.columns).toBe(1000);
    expect(readHtmlTable('<table><tr><td colspan=999>x</td></tr><tr><td>y</td></tr></table>', { limits: { maxColumns: 100 } }).ok).toBe(false);
    expect(readHtml('<b>'.repeat(600)).ok).toBe(false);
    expect(readHtml('<table>'.repeat(70)).ok).toBe(false);
    expect(readHtml('<td>x'.repeat(2000), { maxCells: 1000 }).ok).toBe(false);
    expect(readHtml('x'.repeat(100), { maxBytes: 50 })).toEqual({ ok: false, why: 'the HTML is larger than 50 characters' });
  });
  it('is linear on adversarial markup', () => {
    for (const bad of ['<a'.repeat(200_000), '<a "'.repeat(100_000), "<td a='".repeat(100_000), '<!--'.repeat(100_000), '<style>'.repeat(50_000) + 'a{'.repeat(50_000), '<p>'.repeat(200_000), '&#'.repeat(200_000), '</td></tr>'.repeat(100_000)]) {
      const t = ms(() => {
        const r = readHtml(bad);
        expect(typeof r.ok).toBe('boolean');
      });
      expect(t, bad.slice(0, 12)).toBeLessThan(2_000);
    }
  });
  it('never throws (fast-check)', () => {
    const piece = fc.constantFrom('<table>', '</table>', '<tr>', '</tr>', '<td>', '</td>', '<th colspan=2>', '<td rowspan="3">', '<b>', '</b>', '<style>.a{font-weight:bold}</style>', '<td class=a>', 'text', '&amp;', '&#99999999;', '<', '>', '"', "'", '<!--', '-->', '<script>', '</script>', '<br>', '<td style="display:none">');
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 60 }), (parts) => {
        const html = parts.join('');
        const r = readHtmlTable(html);
        if (r.ok) for (const row of r.value.rows) expect(row.length).toBe(r.value.columns);
        clipboardHtmlTable(html);
      }),
      { numRuns: 2000 },
    );
  });
  it('gives the editor\u2019s clipboard reader\u2019s grid on clipboard HTML', () => {
    const samples = [
      text('spreadsheet.html'),
      '<table><tr><td><b>A</b></td><td>B</td></tr><tr><td>1</td><td><i>2</i></td></tr></table>',
      '<meta charset="utf-8"><table><tr><th colspan="2">Head</th></tr><tr><td rowspan="2">x</td><td>1</td></tr><tr><td>2</td></tr></table>',
      'Version:0.9\r\nStartHTML:0000000105\r\n<html><body><!--StartFragment--><table><tr><td style="font-weight:700">t</td><td>u</td></tr></table><!--EndFragment--></body></html>',
      '<tr><td>loose</td><td>rows</td></tr>',
      '<p>prose</p><table><tr><td>a</td></tr></table>',
      '<table><tr><td><table><tr><td>n</td></tr></table></td></tr></table>',
    ];
    for (const h of samples) {
      const mine = clipboardHtmlTable(h);
      const theirs = htmlGrid(h);
      // the same slots; this reader adds each cell's alignment, which the editor's does not read
      const withoutAlign = mine.ok ? { ...mine.value, rows: mine.value.rows.map((r) => r.map((s) => ('cell' in s ? { cell: (({ align: _, ...c }) => c)(s.cell) } : s))) } : null;
      expect(withoutAlign, h.slice(0, 40)).toEqual(theirs);
    }
  });
});
