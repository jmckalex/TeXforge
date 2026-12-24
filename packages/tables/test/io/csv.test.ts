// Delimited text (docs/25 stage 9): RFC 4180 with quotes, line breaks and doubled quotes inside;
// the separator sniffed; the header guessed; encodings by byte order mark, UTF-16 without one, and
// Windows-1252; the limits; and, with fast-check, that writing then reading gives the fields back,
// that nothing throws, and that CSV → a new LaTeX table → CSV gives the same strings.
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  columnKind, decodeText, gridOfText, guessHeader, latexTable, limitsWith, readDate, readDelimited, readNumber, sniffSeparator, splitRecords, tableToDelimited, writeDelimited,
} from '../../src/index.ts';

const FIX = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../fixtures');
const bytes = (f: string): Uint8Array => new Uint8Array(fs.readFileSync(path.join(FIX, f)));
const L = limitsWith({});
const split = (t: string, sep = ','): string[][] => {
  const r = splitRecords(t, sep, L);
  if (!r.ok) throw new Error(r.why);
  return r.value;
};

describe('RFC 4180', () => {
  it('splits fields and records', () => {
    expect(split('a,b,c\n1,2,3\n')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
    expect(split('a,b\r\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(split('a,b\r1,2\r')).toEqual([['a', 'b'], ['1', '2']]);
    expect(split('a,,c,\n')).toEqual([['a', '', 'c', '']]);
  });
  it('reads quoted fields with separators, line breaks and doubled quotes', () => {
    expect(split('"a,b","c\nd","say ""hi"""\n')).toEqual([['a,b', 'c\nd', 'say "hi"']]);
    expect(split('"",x\n')).toEqual([['', 'x']]);
    expect(split('"a\r\nb",c')).toEqual([['a\r\nb', 'c']]);
  });
  it('is lenient as spreadsheets are', () => {
    // a quote inside an unquoted field is a character; text after a closing quote is kept
    expect(split('5" screen,x\n')).toEqual([['5" screen', 'x']]);
    expect(split('"a"b,c\n')).toEqual([['ab', 'c']]);
    // blank lines are skipped
    expect(split('a,b\n\n1,2\n\n')).toEqual([['a', 'b'], ['1', '2']]);
    const open = splitRecords('a,"open\nrest,of,file', ',', L);
    expect(open.ok && open.value).toEqual([['a', 'open\nrest,of,file']]);
    expect(open.ok && open.notices[0]).toMatch(/not closed/);
  });
});

describe('sniffing and guessing', () => {
  it('finds the separator', () => {
    expect(sniffSeparator('a,b,c\n1,2,3\n')).toBe(',');
    expect(sniffSeparator('a\tb\n1\t2\n')).toBe('\t');
    expect(sniffSeparator('a;b\n1,5;2,25\n3,0;4\n')).toBe(';');
    expect(sniffSeparator('a|b|c\n1|2|3\n')).toBe('|');
    expect(sniffSeparator('name,tags\nA,x;y\nB,z;w\n')).toBe(',');
    expect(sniffSeparator('just one column\nof text\n')).toBeNull();
    // a quoted separator does not count
    expect(sniffSeparator('"a;b",c\n"d;e",f\n')).toBe(',');
  });
  it('guesses the header', () => {
    expect(guessHeader([['Name', 'Score'], ['A', '1'], ['B', '2']], 2)).toBe(1);
    expect(guessHeader([['1', '2'], ['3', '4']], 2)).toBe(0);
    expect(guessHeader([['x', 'x'], ['1', '2']], 2)).toBe(0);
    expect(guessHeader([['when', 'what'], ['2024-01-02', 'a'], ['2024-02-03', 'b']], 2)).toBe(1);
    expect(guessHeader([['only']], 1)).toBe(0);
  });
  it('recognises numbers and dates', () => {
    expect(readNumber('1,234.5')).toBe(1234.5);
    expect(readNumber('1,5')).toBe(1.5);
    expect(readNumber('-3')).toBe(-3);
    expect(readNumber('(12)')).toBe(-12);
    expect(readNumber('12%')).toBeCloseTo(0.12);
    expect(readNumber('$3.50')).toBe(3.5);
    expect(readNumber('1e-3')).toBe(0.001);
    expect(readNumber('\u22122')).toBe(-2);
    expect(readNumber('1 234,5')).toBe(1234.5);
    expect(readNumber('12a')).toBeNull();
    expect(readNumber('1.234,5')).toBeNull();
    expect(readDate('2024-03-15')).toEqual({ year: 2024, month: 3, day: 15 });
    expect(readDate('15/03/2024')).toEqual({ year: 2024, month: 3, day: 15 });
    expect(readDate('3/15/2024')).toEqual({ year: 2024, month: 3, day: 15 });
    expect(readDate('15 Mar 2024')).toEqual({ year: 2024, month: 3, day: 15 });
    expect(readDate('March 15, 2024')).toEqual({ year: 2024, month: 3, day: 15 });
    expect(readDate('2023-02-29')).toBeNull();
    expect(columnKind(['1', '', '2.5'])).toBe('number');
    expect(columnKind(['2024-01-01', '2024-01-02'])).toBe('date');
    expect(columnKind(['1', 'x'])).toBe('text');
    expect(columnKind(['', ' '])).toBe('empty');
  });
});

describe('files', () => {
  it('reads a plain CSV', () => {
    const r = readDelimited(bytes('grades.csv'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.separator).toBe(',');
    expect(r.value.header).toBe(1);
    expect(r.value.rows[3]).toEqual(['Weißbäck', 'Werner', '34567', 'm', '5.0']);
    expect(r.value.kinds).toEqual(['text', 'text', 'number', 'text', 'number']);
  });
  it('reads a semicolon CSV with decimal commas, CRLF and quoted line breaks', () => {
    const r = readDelimited(bytes('rainfall-semicolon.csv'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.separator).toBe(';');
    expect(r.value.rows).toEqual([
      ['Region', 'Q1', 'Q2', 'Notes'],
      ['North', '1,5', '2,25', 'Wet; windy'],
      ['South', '3,0', '4', 'Line one\r\nline two'],
      ['East', '-0,5', '1', 'He said "no"'],
    ]);
    expect(r.value.kinds.slice(1, 3)).toEqual(['number', 'number']);
  });
  it('reads encodings: UTF-8 with a mark, UTF-16 both ways, Windows-1252', () => {
    for (const f of ['counts-utf16le.txt', 'counts-utf16be.txt', 'counts-bom.csv']) {
      const r = readDelimited(bytes(f));
      expect(r.ok, f).toBe(true);
      if (!r.ok) continue;
      expect(r.value.rows[0], f).toEqual(['Year', 'Count', 'Share']);
      expect(r.value.rows[3], f).toEqual(['2023', '9', '0.19']);
    }
    expect(decodeText(bytes('counts-utf16le.txt')).encoding).toBe('utf-16le');
    expect(decodeText(bytes('counts-utf16be.txt')).encoding).toBe('utf-16be');
    const cp = readDelimited(bytes('menu-cp1252.csv'));
    expect(cp.ok).toBe(true);
    if (!cp.ok) return;
    expect(cp.value.encoding).toBe('windows-1252');
    expect(cp.value.rows[1]).toEqual(['Crème brûlée', '4,50 €', 'petit']);
    expect(cp.value.rows[2]![0]).toBe('Naïve “quote”');
    expect(cp.notices.join(' ')).toMatch(/Windows-1252/);
    // UTF-16 without a mark, by its zero bytes
    const bare = new Uint8Array([...new TextEncoder().encode('a,b\n1,2\n')].flatMap((b) => [b, 0]));
    expect(decodeText(bare)).toEqual({ text: 'a,b\n1,2\n', encoding: 'utf-16le' });
  });
  it('pads short rows and says so', () => {
    const r = readDelimited('a,b,c\n1,2\n3,4,5\n');
    expect(r.ok && r.value.rows[1]).toEqual(['1', '2', '']);
    expect(r.ok && r.notices[0]).toMatch(/short rows/);
  });
});

describe('limits', () => {
  it('stops with the reason past each limit', () => {
    expect(readDelimited('a,b\n'.repeat(11), { limits: { maxRows: 10 } })).toEqual({ ok: false, why: 'the file has more than 10 rows' });
    expect(readDelimited('a,b,c,d\n', { limits: { maxColumns: 3 } })).toEqual({ ok: false, why: 'row 1 has more than 3 columns' });
    expect(readDelimited(`a,${'x'.repeat(101)}\n`, { limits: { maxCellLength: 100 } }).ok).toBe(false);
    expect(readDelimited('a,b\n'.repeat(100), { limits: { maxBytes: 100 } })).toEqual({ ok: false, why: 'the file is larger than 100 bytes' });
    expect(readDelimited('a,b,c\n'.repeat(4), { limits: { maxCells: 10 } })).toEqual({ ok: false, why: 'the table has more than 10 cells' });
  });
  it('keeps to its time on big inputs', () => {
    const big = `${'1,"two, quoted",3.5,four\n'.repeat(40_000)}`;
    const t0 = performance.now();
    const r = readDelimited(big);
    expect(r.ok && r.value.rows.length).toBe(40_000);
    expect(performance.now() - t0).toBeLessThan(3_000);
    // a quote opened and never closed: one scan, not one per line
    const open = `"${'x,y\n'.repeat(100_000)}`;
    const t1 = performance.now();
    readDelimited(open, { limits: { maxCellLength: 1e6 } });
    expect(performance.now() - t1).toBeLessThan(2_000);
  });
});

describe('properties', () => {
  const field = fc.string({ unit: fc.constantFrom('a', 'b', ' ', ',', ';', '"', '\n', '\r\n', '\t', 'é', '|', '1', '.') , maxLength: 8 });
  it('writing then reading gives the fields back', () => {
    fc.assert(
      fc.property(fc.array(fc.array(field, { minLength: 2, maxLength: 5 }), { minLength: 1, maxLength: 8 }), fc.constantFrom(',', ';', '\t', '|'), (rows, sep) => {
        // a row that is one empty field would be a blank line, which the reader skips
        const text = writeDelimited(rows, { separator: sep });
        const r = splitRecords(text, sep, L);
        expect(r.ok && r.value).toEqual(rows);
      }),
      { numRuns: 500 },
    );
  });
  it('never throws, whatever the bytes', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 400 }), (b) => {
        const r = readDelimited(b);
        expect(typeof r.ok).toBe('boolean');
      }),
      { numRuns: 1000 },
    );
    fc.assert(
      fc.property(fc.string({ unit: fc.constantFrom('a', ',', ';', '"', '\n', '\r', '\t', '|', ' ', '1'), maxLength: 200 }), (t) => {
        const r = readDelimited(t);
        if (r.ok) for (const row of r.value.rows) expect(row.length).toBe(r.value.columns);
      }),
      { numRuns: 1000 },
    );
  });
  it('CSV → a new LaTeX table → CSV gives the same strings for plain data', () => {
    const plain = fc.string({ unit: fc.constantFrom('a', 'B', 'z', '0', '7', '.', '-', ' ', 'é', '&', '%', '$', '#', '_', '{', '}', '~', '^', '\\', '<', '>', '|', ',', '"'), minLength: 1, maxLength: 10 })
      // plain data: TeX makes a run of blanks one space, so the strings have single spaces
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter((s) => s !== '');
    fc.assert(
      fc.property(fc.array(fc.array(plain, { minLength: 3, maxLength: 3 }), { minLength: 2, maxLength: 6 }), fc.constantFrom('booktabs', 'plain', 'ruled', 'striped') as fc.Arbitrary<'booktabs' | 'plain' | 'ruled' | 'striped'>, (rows, style) => {
        const csv = writeDelimited(rows);
        const r = readDelimited(csv, { separator: ',', header: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const tex = latexTable(r.value, { style }).text;
        const at = tex.indexOf('\\begin{tabular}');
        const g = gridOfText(tex.slice(at, tex.indexOf('\\end{tabular}') + '\\end{tabular}'.length));
        const back = tableToDelimited(g);
        expect(back.text).toBe(csv);
      }),
      { numRuns: 300 },
    );
  });
});
