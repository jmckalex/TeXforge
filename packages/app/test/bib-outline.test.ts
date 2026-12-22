/** The Outline of a `.bib` file (renderer/bib-outline-order.ts): filtering, sorting, the entry at a line. */

import { describe, expect, it } from 'vitest';
import { rowAtLine, shownRows, type BibOutlineRow } from '../src/renderer/bib-outline-order.ts';

const row = (key: string, authors: string, year: string, title: string, line: number, people = authors): BibOutlineRow => ({ key, type: 'article', authors, people, year, title, line, column: 10, endLine: line + 4 });

const ROWS = [
  row('nash1950equilibrium', 'Nash', '1950', 'Equilibrium Points', 1),
  row('godel1931', 'Gödel', '1931', 'Über formal unentscheidbare Sätze', 7),
  row('skyrms2010signals', 'Skyrms and Smith', '2010', 'Signals', 13),
  row('vanfraassen1980', 'van Fraassen et al.', '1980', 'The Scientific Image', 19, 'van Fraassen, Nash, Lewis'),
  row('anon', '', '', 'Anonymous', 25),
];

describe('shownRows', () => {
  it('file order, every row, without a filter', () => {
    expect(shownRows(ROWS, '', 'file')).toEqual([0, 1, 2, 3, 4]);
  });

  it('filters by every word, accents and case ignored, any author', () => {
    expect(shownRows(ROWS, 'godel', 'file')).toEqual([1]);
    expect(shownRows(ROWS, 'NASH', 'file')).toEqual([0, 3]);
    expect(shownRows(ROWS, 'nash 1980', 'file')).toEqual([3]);
    expect(shownRows(ROWS, 'über', 'file')).toEqual([1]);
    expect(shownRows(ROWS, 'nothing', 'file')).toEqual([]);
  });

  it('sorts by key, author (then year) and year (then author), rows without the value last', () => {
    expect(shownRows(ROWS, '', 'key')).toEqual([4, 1, 0, 2, 3]);
    expect(shownRows(ROWS, '', 'author')).toEqual([1, 0, 2, 3, 4]);
    expect(shownRows(ROWS, '', 'year')).toEqual([1, 0, 3, 2, 4]);
  });
});

describe('rowAtLine', () => {
  it('the entry whose lines hold the line', () => {
    expect(rowAtLine(ROWS, 1)).toBe(0);
    expect(rowAtLine(ROWS, 5)).toBe(0);
    expect(rowAtLine(ROWS, 6)).toBe(-1);
    expect(rowAtLine(ROWS, 21)).toBe(3);
    expect(rowAtLine(ROWS, 99)).toBe(-1);
  });
});
