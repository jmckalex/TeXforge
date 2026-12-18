/**
 * The bibliography panel's pure parts: its entries made from packed bibliographies and bib-search's
 * search over them (src/bib-panel/entries.ts), the command it starts with (shared/bib-panel-api.ts),
 * and the `bibPanel` setting's validation (main/settings.ts).
 */

import { describe, expect, it } from 'vitest';
import { packBib, parseBib } from '@texforge/editor/bib';

import { filterItems, itemsOf, plain, searchRegex } from '../src/bib-panel/entries.ts';
import { CITE_CHOICES, defaultCite } from '../src/shared/bib-panel-api.ts';
import { sanitizeUserSettings } from '../src/main/settings.ts';

const A = packBib(
  parseBib(String.raw`
@book{skyrms2004, author={Skyrms, Brian}, title={The Stag Hunt and the Evolution of Social Structure}, publisher={Cambridge University Press}, year=2004}
@article{godel1931, author={G{\"o}del, Kurt}, title={{\"U}ber formal unentscheidbare S{\"a}tze}, journal={Monatshefte f{\"u}r Mathematik und Physik}, volume=38, pages={173--198}, year=1931}
`),
);
const B = packBib(parseBib('@misc{lewis1969, author={Lewis, David}, title={Convention}, year=1969}'));

describe('the panel entries', () => {
  const items = itemsOf([A, B]);
  const keys = (q: string): string[] => filterItems(items, q).map((e) => e.key);

  it('lists every entry of every file in order, with what it shows', () => {
    expect(items.map((e) => e.key)).toEqual(['skyrms2004', 'godel1931', 'lewis1969']);
    expect(items[1]).toMatchObject({ index: 1, names: 'Kurt Gödel', year: '1931', title: 'Über formal unentscheidbare Sätze', type: 'article', container: 'Monatshefte für Mathematik und Physik', details: '38, 173–198' });
  });

  it('searches as bib-search does: every word must match, as a case-blind expression', () => {
    expect(keys('')).toEqual(['skyrms2004', 'godel1931', 'lewis1969']);
    expect(keys('stag')).toEqual(['skyrms2004']);
    expect(keys('SKYRMS 2004')).toEqual(['skyrms2004']);
    expect(keys('skyrms 1931')).toEqual([]);
    expect(keys('^lewis')).toEqual(['lewis1969']);
    expect(keys('19[36]')).toEqual(['godel1931', 'lewis1969']);
    expect(keys('cambridge')).toEqual(['skyrms2004']);
    expect(keys('monatshefte')).toEqual(['godel1931']);
  });

  it('accents optional on both sides; an invalid expression is taken literally', () => {
    expect(keys('godel')).toEqual(['godel1931']);
    expect(keys('Gödel uber')).toEqual(['godel1931']);
    expect(searchRegex('(').test('a (b')).toBe(true);
    expect(plain('\\D é')).toBe('\\D e');
  });
});

describe('the command the panel starts with', () => {
  it('the one chosen last when the document loads its package, else by the packages', () => {
    expect(defaultCite(undefined, [])).toBe('cite');
    expect(defaultCite(undefined, ['natbib'])).toBe('citep');
    expect(defaultCite(undefined, ['biblatex'])).toBe('autocite');
    expect(defaultCite('citet', ['natbib'])).toBe('citet');
    expect(defaultCite('citet', [])).toBe('cite');
    expect(defaultCite('', [])).toBe('');
    expect(defaultCite('nocite', ['biblatex'])).toBe('nocite');
    expect(CITE_CHOICES.every((c) => c.command === '' || /^[a-z]+$/.test(c.command))).toBe(true);
  });
});

describe('the bibPanel setting', () => {
  it('keeps a place and a known command, drops the rest', () => {
    const { settings } = sanitizeUserSettings({ bibPanel: { x: 10.4, y: -5, width: 'wide', command: 'citep' } });
    expect(settings.bibPanel).toEqual({ x: 10, y: -5, command: 'citep' });
    expect(sanitizeUserSettings({ bibPanel: { command: 'input' } }).settings.bibPanel).toEqual({});
  });
});
