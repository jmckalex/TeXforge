// The xlsx reader (src/io/xlsx.ts) on the made-up workbooks of test/fixtures (make-xlsx.ts): what
// each cell shows, values, spans, header rows, kinds, the sheets; macros, external targets, bombs,
// DTDs, nesting and encryption refused or left unread; every limit kept.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cellRef, readXlsx, resolvePart, xlsxSheets } from '../../src/io/xlsx.ts';
import type { XlsxOptions, XlsxTable } from '../../src/io/xlsx.ts';
import { openZip } from '../../src/io/zip.ts';
import { buildZip, FIXTURES, fixtureFiles, fixtureItems, workbookItems } from '../fixtures/make-xlsx.ts';
import type { WorkbookSpec } from '../fixtures/make-xlsx.ts';

const file = (name: string): Uint8Array => new Uint8Array(fs.readFileSync(path.join(FIXTURES, name)));
const table = (b: Uint8Array, o: XlsxOptions = {}): { t: XlsxTable; notices: string[] } => {
  const r = readXlsx(b, o);
  if (!r.ok) throw new Error(r.why);
  return { t: r.value, notices: r.notices };
};
const why = (b: Uint8Array, o: XlsxOptions = {}): string => {
  const r = readXlsx(b, o);
  return r.ok ? 'read' : r.why;
};
const book = (w: WorkbookSpec): Uint8Array => buildZip(workbookItems(w));

describe('the fixtures', () => {
  it('are what make-xlsx.ts makes (entry by entry, as zlib may compress differently elsewhere)', () => {
    const made = fixtureFiles();
    const items = fixtureItems();
    for (const [name, bytes] of made) {
      const committed = file(name);
      const spec = items.get(name);
      if (!spec) {
        expect(Buffer.from(committed).equals(Buffer.from(bytes)), name).toBe(true);
        continue;
      }
      const z = openZip(committed, { limits: { maxRatio: Infinity } });
      if (!z.ok) {
        // archives refused as a whole (an encrypted entry): the same bytes
        expect(Buffer.from(committed).equals(Buffer.from(bytes)), name).toBe(true);
        continue;
      }
      expect([...z.value.entries.keys()], name).toEqual(spec.items.map((i) => i.name));
      for (const it of spec.items) {
        const e = z.value.entries.get(it.name)!;
        if (it.raw) expect(Buffer.from(committed.subarray(e.dataFrom, e.dataTo)).equals(Buffer.from(it.raw)), `${name} ${it.name}`).toBe(true);
        else {
          const r = z.value.read(it.name);
          expect(r.ok && Buffer.from(r.value).equals(Buffer.from(typeof it.data === 'string' ? new TextEncoder().encode(it.data) : it.data)), `${name} ${it.name}`).toBe(true);
        }
      }
    }
  });
});

describe('readXlsx', () => {
  it('shows each cell as Excel shows it, with its value', () => {
    const { t, notices } = table(file('basic.xlsx'));
    expect(t.sheet).toBe('Data');
    expect(t.rows).toEqual([
      ['Item', 'Count', 'Share', 'Date', 'Price', 'Done'],
      ['Apples', '12', '12.50%', '2024-03-15', '1,234.50', 'TRUE'],
      ['Pears', '7', '50.00%', '16-Mar-2024', '0.30', 'FALSE'],
      ['Figs', '19', '#DIV/0!', 'n/a', '', ''],
      ['東京', '1E-07', '1234567.891', '2024-03-17', '9,876.543', 'Café'],
      ['Tab\tend', '$(1,234.50)', '1.2E+05', 'Figs & dates <fresh>', '', ''],
    ]);
    expect(t.values[1]).toEqual(['Apples', 12, 0.125, 45366, 1234.5, true]);
    expect(t.values[3]![1]).toBe(19); // a formula's saved value
    expect(t.values[3]![4]).toBeNull(); // a formula without one: never computed
    expect(t.values[4]![3]).toBe(45368); // t="d"
    expect(t.header).toBe(1);
    expect(t.columns).toBe(6);
    expect(t.spans).toEqual([]);
    expect(t.emphasis![0]).toEqual(['b', 'b', 'b', 'b', 'b', 'b']);
    expect(t.emphasis![3]![0]).toBe('i');
    expect(t.macros).toBe(false);
    expect(t.sheets).toEqual([
      { name: 'Data', index: 0, hidden: false, kind: 'worksheet' },
      { name: 'Notes', index: 1, hidden: false, kind: 'worksheet' },
      { name: 'Secret', index: 2, hidden: true, kind: 'worksheet' },
    ]);
    expect(notices).toEqual(['the workbook has 3 sheets; "Data" is read', '1 formula has no saved value; left empty (formulas are never computed)']);
  });

  it('reads a named sheet, a sheet by index, a hidden one when asked', () => {
    expect(table(file('basic.xlsx'), { sheet: 'Notes' }).t.rows).toEqual([['Second sheet'], ['42']]);
    expect(table(file('basic.xlsx'), { sheet: 'notes' }).t.rows).toEqual([['Second sheet'], ['42']]);
    expect(table(file('basic.xlsx'), { sheet: 2 }).t.rows).toEqual([['hidden']]);
    expect(why(file('basic.xlsx'), { sheet: 'Nope' })).toBe('the workbook has no sheet named "Nope"');
    expect(why(file('basic.xlsx'), { sheet: 7 })).toBe('the workbook has no sheet 8');
    const s = xlsxSheets(file('basic.xlsx'));
    expect(s.ok && s.value.map((x) => x.name)).toEqual(['Data', 'Notes', 'Secret']);
  });

  it('counts dates in the 1904 system when the workbook says so', () => {
    const { t } = table(file('dates1904.xlsx'));
    expect(t.date1904).toBe(true);
    expect(t.rows).toEqual([
      ['When', 'Time'],
      ['2024-03-15', '12:00 PM'],
      ['2024-03-15 18:00', '36:00:00'],
      ['1-Jan-1904', '6:00 PM'],
    ]);
    expect(t.kinds).toEqual(['date', 'date']);
  });

  it('makes merged cells spans, trims empty rows and columns, ignores empty styled cells', () => {
    const { t } = table(file('merged.xlsx'));
    expect(t.rows).toEqual([
      ['Results', '', '', ''],
      ['Group', 'A', 'B', 'C'],
      ['G1', '1', '2', '3'],
      ['', '4', '5', '6'],
      ['G2', '7', '8', '9'],
    ]);
    expect(t.spans).toEqual([
      { row: 0, col: 0, rows: 1, cols: 4 },
      { row: 2, col: 0, rows: 2, cols: 1 },
    ]);
    expect(t.header).toBe(2);
    expect(t.kinds).toEqual(['text', 'number', 'number', 'number']);
  });

  it('reads a workbook without styles, shared strings, relationships or cell references', () => {
    const { t } = table(file('inline.xlsx'));
    expect(t.rows).toEqual([
      ['x', 'y'],
      ['1', '2.5'],
      ['3', '-4'],
    ]);
    expect(t.header).toBe(1);
    expect(table(file('zip64.xlsx')).t.rows).toEqual(t.rows);
  });

  it('reads an .xlsm as values only, never touching its macros', () => {
    const { t, notices } = table(file('macro.xlsm'));
    expect(t.macros).toBe(true);
    expect(t.rows[1]).toEqual(['1', '2.5']);
    expect(notices).toContain('the workbook has macros: its values are read, its macros never');
  });

  it('refuses hostile and unreadable files, quickly', () => {
    const t0 = performance.now();
    expect(why(file('bomb.xlsx'))).toBe('an entry that expands more than 250 times (a zip bomb?)');
    expect(why(file('doctype.xlsx'))).toBe('not well-formed XML: a DTD or declaration (<!DOCTYPE, <!ENTITY…), which is refused');
    expect(why(file('deep.xlsx'))).toBe('not well-formed XML: elements nested more than 256 deep');
    expect(why(file('encrypted-entry.xlsx'))).toBe('an encrypted archive (not read)');
    expect(why(file('encrypted.xlsx'))).toBe('an encrypted workbook or an old .xls file (a compound file), which is not read: save it as .xlsx without a password');
    expect(why(new TextEncoder().encode('a,b\n1,2\n'))).toBe('not an xlsx file (not a ZIP archive)');
    expect(why(buildZip([{ name: 'readme.txt', data: 'hello' }]))).toBe('not an xlsx file (no workbook in it)');
    expect(performance.now() - t0).toBeLessThan(500);
    // the bomb within a raised ratio limit: still refused, by the entry's size
    expect(why(file('bomb.xlsx'), { limits: { maxRatio: 1e9, maxEntryBytes: 1 << 20 } })).toBe('an entry larger than 1048576 bytes');
  });

  it('resolves relationships only to entries of the archive', () => {
    const { t, notices } = table(file('escape.xlsx'));
    expect(t.rows).toEqual([['1']]);
    expect(notices).toEqual(['the workbook has 3 sheets; "Fine" is read']);
    expect(why(file('escape.xlsx'), { sheet: 'Outside' })).toBe('"Outside" points outside the workbook (refused)');
    expect(why(file('escape.xlsx'), { sheet: 'External' })).toBe('"External" is an external link, which is not read');
    expect(resolvePart('xl/', 'worksheets/a.xml')).toBe('xl/worksheets/a.xml');
    expect(resolvePart('xl/', '/xl/b.xml')).toBe('xl/b.xml');
    expect(resolvePart('xl/', 'a/../b.xml')).toBe('xl/b.xml');
    expect(resolvePart('xl/', '../../x')).toBeNull();
    expect(resolvePart('xl/', 'http://example.com/x')).toBeNull();
    expect(resolvePart('xl/', 'file:///etc/passwd')).toBeNull();
    expect(resolvePart('xl/', '..\\..\\x')).toBeNull();
    expect(resolvePart('xl/', '//host/share')).toBeNull();
    expect(resolvePart('xl/', 'sheet%201.xml')).toBe('xl/sheet 1.xml');
  });

  it('refuses .xlsb, chart sheets, and grids beyond Excel’s', () => {
    expect(why(buildZip([...workbookItems({ sheets: [{ name: 'S', data: '' }] }), { name: 'xl/workbook.bin', data: 'x' }]))).toBe('an .xlsb (binary) workbook, which is not read: save it as .xlsx');
    const chart = workbookItems({ sheets: [{ name: 'Chart1', data: '' }] }).map((it) =>
      it.name === 'xl/_rels/workbook.xml.rels' ? { ...it, data: (it.data as string).replace('/worksheet"', '/chartsheet"') } : it,
    );
    expect(why(buildZip(chart), { sheet: 'Chart1' })).toBe('"Chart1" is a chart sheet, which holds no cells');
    expect(why(book({ sheets: [{ name: 'S', data: '<row r="1"><c r="XFE1"><v>1</v></c></row>' }] }))).toBe("a cell reference beyond the sheet's grid: XFE1");
    expect(cellRef('XFD1048576')).toEqual({ row: 1048575, col: 16383 });
    expect(cellRef('A0')).toBeNull();
    expect(cellRef('$B$3')).toEqual({ row: 2, col: 1 });
  });

  it('keeps every limit', () => {
    const b = file('basic.xlsx');
    expect(why(b, { limits: { maxRows: 5 } })).toBe('the sheet has more than 5 rows');
    expect(why(b, { limits: { maxColumns: 5 } })).toBe('the sheet has more than 5 columns');
    expect(why(b, { limits: { maxCells: 20 } })).toMatch(/more than 20 (cells|shared strings)/);
    expect(why(b, { limits: { maxCellLength: 5 } })).toBe('a cell longer than 5 characters');
    expect(why(b, { limits: { maxBytes: 1000 } })).toBe('the file is larger than 1000 bytes');
    expect(why(b, { limits: { maxEntries: 3 } })).toBe('an archive of more than 3 entries');
    expect(why(b, { limits: { maxTotalBytes: 2000 } })).toMatch(/bytes in all once uncompressed/);
    expect(why(b, { limits: { maxXmlDepth: 3 } })).toMatch(/nested more than 3 deep/);
    // overlapping merged ranges: the slots looked at are bounded
    const cells = Array.from({ length: 10 }, (_, r) => `<row r="${r + 1}">${Array.from({ length: 10 }, (_, c) => `<c r="${String.fromCharCode(65 + c)}${r + 1}"><v>1</v></c>`).join('')}</row>`).join('');
    const merges = `<mergeCells>${'<mergeCell ref="A1:J10"/>'.repeat(50)}</mergeCells>`;
    expect(why(book({ sheets: [{ name: 'M', data: cells, after: merges }] }), { limits: { maxCells: 100 } })).toBe('merged ranges that cover more than 400 cells in all');
    // a far cell with a value makes a grid too large: refused before anything is allocated
    const far = book({ sheets: [{ name: 'S', data: '<row r="1"><c r="A1"><v>1</v></c></row><row r="1048576"><c r="XFD1048576"><v>2</v></c></row>' }] });
    const t0 = performance.now();
    expect(why(far)).toBe('the sheet has more than 100000 rows');
    expect(performance.now() - t0).toBeLessThan(200);
  });

  it('reads parts with prefixed names (another namespace prefix) and _x escapes', () => {
    const items = workbookItems({ sheets: [{ name: 'S', data: '' }] }).map((it) =>
      it.name === 'xl/worksheets/sheet1.xml'
        ? { ...it, data: '<x:worksheet xmlns:x="http://purl.oclc.org/ooxml/spreadsheetml/main"><x:sheetData><x:row r="1"><x:c r="A1" t="inlineStr"><x:is><x:t>a_x000D__x000A_b</x:t></x:is></x:c></x:row></x:sheetData></x:worksheet>' }
        : it,
    );
    expect(table(buildZip(items)).t.rows).toEqual([['a\r\nb']]);
  });

  it('leaves a missing shared string empty, with a notice', () => {
    const { t, notices } = table(book({ shared: ['<t>a</t>'], sheets: [{ name: 'S', data: '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>5</v></c></row>' }] }));
    expect(t.rows).toEqual([['a']]);
    expect(notices).toContain('1 cell named a shared string the workbook lacks; left empty');
  });

  it('says so when the sheet has no values', () => {
    expect(why(book({ sheets: [{ name: 'Empty', data: '<row r="1"><c r="A1" s="0"/></row>' }] }))).toBe('the sheet "Empty" has no cells with values');
  });
});
