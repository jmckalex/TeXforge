/**
 * The bibliography parser, its packed index and the search over it (src/assist/bib.ts), with a
 * timing check on a generated 10 MB file.
 */

import { describe, expect, it } from 'vitest';

import { authorsLine, cleanTeX, detailsOf, familyName, namesLine, packBib, parseBib, readableName, rowOf, searchBib, searchRowOf, searchStep, splitNames } from '../../src/assist/bib.ts';

const SAMPLE = String.raw`
% a comment line with an @ sign: someone@example.org
@string{ jphil = "Journal of Philosophy" }
@string(mit = {MIT Press})
@preamble{ "\newcommand{\noop}[1]{}" }
@comment{ @article{ignored, title = {Not an entry}} }

@Article{lewis1969,
  Author  = {Lewis, David K.},
  Title   = {{Convention}: A Philosophical Study},
  journal = jphil # { (reprint)},
  YEAR    = 1969,
}

@book{ godel1931,
  author = {G{\"o}del, Kurt and von Neumann, John and {The Vienna Circle}},
  title = "{\"U}ber formal unentscheidbare S{\"a}tze",
  date = {1931-03},
  publisher = mit
}

@incollection{erdos:many, author = {Erd\H{o}s, Paul and others}, title={On graphs \& numbers --- a survey}, year={1959}}

@misc{broken, title = {missing its closing brace
@inproceedings{after-broken,
  editor = {Skyrms, Brian and Alexander, J. McKenzie and Nash, John and Smith, Adam},
  title = {Evolution of the Social Contract},
  year = {1996}
}
`;

describe('parseBib', () => {
  const entries = parseBib(SAMPLE);
  const byKey = new Map(entries.map((e) => [e.key, e]));

  it('reads entries, skips @string, @preamble and @comment, and recovers after a broken one', () => {
    expect(entries.map((e) => e.key)).toEqual(['lewis1969', 'godel1931', 'erdos:many', 'after-broken']);
  });

  it('expands macros, takes off TeX, finds the year in a date', () => {
    expect(byKey.get('lewis1969')!.title).toBe('Convention: A Philosophical Study');
    expect(byKey.get('lewis1969')!.year).toBe('1969');
    expect(byKey.get('godel1931')!.title).toBe('Über formal unentscheidbare Sätze');
    expect(byKey.get('godel1931')!.year).toBe('1931');
    expect(byKey.get('erdos:many')!.title).toBe('On graphs & numbers — a survey');
  });

  it('names: authors, or editors when there are none; family names and the authors line', () => {
    expect(byKey.get('godel1931')!.names).toHaveLength(3);
    expect(authorsLine(byKey.get('godel1931')!.names)).toBe('Gödel, von Neumann & The Vienna Circle');
    expect(authorsLine(byKey.get('erdos:many')!.names)).toBe('Erdős et al.');
    expect(authorsLine(byKey.get('after-broken')!.names)).toBe('Skyrms et al.');
    expect(familyName('David K. Lewis')).toBe('Lewis');
    expect(splitNames('A and {B and C} and D')).toEqual(['A', '{B and C}', 'D']);
    expect(cleanTeX('Erd\\H{o}s and \\c{C}elik, {\\o}ystein')).toBe('Erdős and Çelik, øystein');
  });
});

describe('the packed index and the search', () => {
  const packed = packBib(parseBib(SAMPLE));

  it('finds by key, by any author or editor (accents optional), by year, by title words', () => {
    const keys = (q: string): string[] => searchBib([packed], q).map((h) => rowOf(h.bib, h.index).key);
    expect(keys('lew')).toEqual(['lewis1969']);
    expect(keys('godel')).toEqual(['godel1931']);
    expect(keys('neumann')).toEqual(['godel1931']);
    expect(keys('vienna')).toEqual(['godel1931']);
    expect(keys('erdos')).toEqual(['erdos:many']);
    expect(keys('alexander')).toEqual(['after-broken']);
    expect(keys('1996')).toEqual(['after-broken']);
    expect(keys('social contract')).toEqual(['after-broken']);
    expect(keys('contract skyrms')).toEqual(['after-broken']);
    expect(keys('contract lewis')).toEqual([]);
    expect(keys('ber formal')).toEqual([]); // words are matched from their beginning
  });

  it('ranks a key match above a name match above a title match', () => {
    const p = packBib(parseBib('@a{conv1, title={x}}\n@a{z1, author={Conv, A}}\n@a{z2, title={Conventions}}\n@a{convention2, title={y}}'));
    expect(searchBib([p], 'conv').map((h) => rowOf(h.bib, h.index).key)).toEqual(['conv1', 'convention2', 'z1', 'z2']);
  });

  it('rows carry key, authors, year and title', () => {
    expect(rowOf(packed, 0)).toEqual({ key: 'lewis1969', authors: 'Lewis', year: '1969', title: 'Convention: A Philosophical Study', index: 0 });
  });

  it('details for the bibliography panel: every name given names first, the type, where it appeared', () => {
    expect(detailsOf(packed, 0)).toEqual({ names: 'David K. Lewis', type: 'article', container: 'Journal of Philosophy (reprint)', details: '' });
    expect(detailsOf(packed, 1)).toEqual({ names: 'Kurt Gödel, John von Neumann and The Vienna Circle', type: 'book', container: '', details: 'MIT Press' });
    expect(detailsOf(packed, 2).names).toBe('Paul Erdős et al.');
    expect(detailsOf(packed, 3).names).toBe('Brian Skyrms, J. McKenzie Alexander, John Nash and Adam Smith (eds.)');
    const p = packBib(
      parseBib(String.raw`@article{a, author={Ford, Jr., Henry}, journal={Synth{\`e}se}, volume=12, number={3}, pages={45--67}, year=2001}
        @incollection{b, author={Doe, Jane}, booktitle={The Book}, pages={1--9}, publisher={Press}, year=2002}
        @phdthesis{c, author={Roe, R.}, school={The University}, year=2003}`),
    );
    expect(detailsOf(p, 0)).toEqual({ names: 'Henry Ford, Jr.', type: 'article', container: 'Synthèse', details: '12(3), 45–67' });
    expect(detailsOf(p, 1)).toMatchObject({ container: 'The Book', details: '1–9, Press' });
    expect(detailsOf(p, 2)).toMatchObject({ container: '', details: 'The University' });
    // completion's row is as it was
    expect(rowOf(p, 0)).toEqual({ key: 'a', authors: 'Ford', year: '2001', title: '', index: 0 });
    expect(searchRowOf(p, 1)).toContain(' doe ');
  });

  it('names: given names first, and et al. past eight or for "others"', () => {
    expect(readableName('von Neumann, John')).toBe('John von Neumann');
    expect(readableName('{Barnes and Noble}')).toBe('Barnes and Noble');
    expect(readableName('Ludwig Wittgenstein')).toBe('Ludwig Wittgenstein');
    expect(namesLine(['A, B', 'C, D'])).toBe('B A and D C');
    expect(namesLine(Array.from({ length: 9 }, (_, i) => `N${i}`))).toBe('N0, N1, N2, N3, N4, N5, N6, N7 et al.');
    expect(namesLine(['X', 'others'])).toBe('X et al.');
  });
});

describe('a 10 MB bibliography', () => {
  // generated: authors with accents, braced titles, abstracts (which are not read)
  const fam = ['Smith', 'G{\\"o}del', 'Erd\\H{o}s', 'Turing', 'von Neumann', 'Lewis', 'Skyrms', 'Nash', 'M{\\"u}ller', 'Lakatos', 'Kuhn', 'Popper'];
  const wordsList = 'evolution convention signalling games dynamics structure social contract theory logic proof computation learning network inference explanation'.split(' ');
  let seed = 7;
  const r = (n: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const parts: string[] = [];
  let size = 0;
  let count = 0;
  while (size < 10 * 1024 * 1024) {
    const authors = Array.from({ length: 1 + r(4) }, () => `${fam[r(fam.length)]}, A.`).join(' and ');
    const title = Array.from({ length: 4 + r(8) }, () => wordsList[r(wordsList.length)]).join(' ');
    const abstract = Array.from({ length: 20 + r(60) }, () => wordsList[r(wordsList.length)]).join(' ');
    const e = `@article{key${count},\n  author = {${authors}},\n  title = {{${title}}},\n  year = ${1900 + r(125)},\n  journal = {J},\n  abstract = {${abstract}},\n}\n\n`;
    parts.push(e);
    size += e.length;
    count++;
  }
  const text = parts.join('');

  it('parses, packs and searches in the time the brief allows', () => {
    let t = performance.now();
    const entries = parseBib(text);
    const parseMs = performance.now() - t;
    t = performance.now();
    const packed = packBib(entries);
    const packMs = performance.now() - t;
    expect(entries).toHaveLength(count);
    // off the interface thread, but still: well under a second on this machine
    expect(parseMs + packMs).toBeLessThan(2000);
    // one slice of the search: what a keystroke may have to wait for
    const st = { bib: 0, from: 0, hits: [], done: false };
    t = performance.now();
    searchStep([packed], 'turing', st, 1 << 20);
    const sliceMs = performance.now() - t;
    expect(sliceMs).toBeLessThan(15);
    expect(searchBib([packed], 'godel turing').length).toBeGreaterThan(0);
    console.log(`10 MB bib: ${count} entries, parse ${parseMs.toFixed(0)} ms, pack ${packMs.toFixed(0)} ms, one 1M-char search slice ${sliceMs.toFixed(2)} ms`);
  });
});
