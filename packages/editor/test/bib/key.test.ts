/** Keys made from entries (bib/key.ts): `nash1950equilibrium`, Google Scholar's pattern; and the one-line summaries (bib/summary.ts). */

import { describe, expect, it } from 'vitest';
import { asciiFold, asciiFoldCase, keyFieldsOf, keyPatternProblem, makeKey, surnameOf, titleWord, type KeyPatterns } from '../../src/bib/key.ts';
import { scanBib, stringMacros } from '../../src/bib/scan.ts';
import { shortAuthors, summaries, summaryOfText } from '../../src/bib/summary.ts';

describe('makeKey with patterns (Settings → Bibliography Files)', () => {
  const mine: KeyPatterns = { keyPattern: '%A:%y', keyPatternTwoAuthors: '%A/%B:%y', keyPatternManyAuthors: '%A/etal:%y' };
  const nash = { author: 'Nash, John F.', year: '1950', title: 'Equilibrium Points in {$n$}-Person Games' };
  const two = { author: 'David Lewis and Brian Skyrms', year: '1996', title: 'Signals and Conventions' };
  const three = { author: 'Nash, John and Shapley, Lloyd and Milnor, John', year: '1950', title: 'Five Games' };

  it('the default is Google Scholar’s form, with no patterns or empty ones', () => {
    for (const p of [undefined, {}, { keyPattern: '' }, { keyPattern: '%a%y%t', keyPatternTwoAuthors: '', keyPatternManyAuthors: ' ' }]) {
      expect(makeKey(nash, undefined, p)).toBe('nash1950equilibrium');
      expect(makeKey(two, undefined, p)).toBe('lewis1996signals');
      expect(makeKey(three, undefined, p)).toBe('nash1950five');
    }
  });

  it('one, two, three or more authors', () => {
    expect(makeKey(nash, undefined, mine)).toBe('Nash:1950');
    expect(makeKey(two, undefined, mine)).toBe('Lewis/Skyrms:1996');
    expect(makeKey(three, undefined, mine)).toBe('Nash/etal:1950');
    expect(makeKey({ author: 'Nash, John and others', year: '1950' }, undefined, mine)).toBe('Nash/etal:1950');
    // the two-author pattern empty: as the first
    expect(makeKey(two, undefined, { keyPattern: '%A:%y' })).toBe('Lewis:1996');
    expect(makeKey(three, undefined, { keyPattern: '%a-%b-%c_%y' })).toBe('nash-shapley-milnor_1950');
    expect(makeKey(nash, undefined, { keyPattern: '%A%T%y' })).toBe('NashEquilibrium1950');
  });

  it('all authors, with a separator or none', () => {
    const p = (keyPattern: string): KeyPatterns => ({ keyPattern });
    const lsn = { author: 'Lewis, David and Skyrms, Brian and Nash, John', year: '1950' };
    expect(makeKey(lsn, undefined, p('%N[/]:%y'))).toBe('Lewis/Skyrms/Nash:1950');
    expect(makeKey(lsn, undefined, p('%n[-]%y'))).toBe('lewis-skyrms-nash1950');
    expect(makeKey(lsn, undefined, p('%N:%y'))).toBe('LewisSkyrmsNash:1950');
    expect(makeKey(lsn, undefined, p('%N[]:%y'))).toBe('LewisSkyrmsNash:1950');
    expect(makeKey(nash, undefined, p('%N[/]:%y'))).toBe('Nash:1950');
    expect(makeKey({ editor: 'Hacking, Ian and van Fraassen, Bas', year: '1981' }, undefined, p('%N[+]%y'))).toBe('Hacking+VanFraassen1981');
    expect(makeKey({ author: 'Nash, John and others' }, undefined, p('%n[.]'))).toBe('nash');
  });

  it('surnames: particles joined, accents and TeX accents taken out, a hyphen kept when capitalised', () => {
    const a = (author: string, keyPattern = '%A'): string => makeKey({ author }, undefined, { keyPattern });
    expect(a('van Fraassen, Bas C.')).toBe('VanFraassen');
    expect(a('Jean de la Fontaine')).toBe('DeLaFontaine');
    expect(a('John von Neumann')).toBe('VonNeumann');
    expect(a('G{\\"o}del, Kurt')).toBe('Godel');
    expect(a('{\\L}ukasiewicz, Jan')).toBe('Lukasiewicz');
    expect(a('Gödel, Kurt')).toBe('Godel');
    expect(a("O'Neill, Onora")).toBe('ONeill');
    expect(a('McDonald, Ann')).toBe('McDonald');
    expect(a('Smith-Jones, Ann')).toBe('Smith-Jones');
    expect(a('Smith-Jones, Ann', '%a')).toBe('smithjones');
    expect(a('Nash Jr, John F')).toBe('Nash');
    expect(a('{World Health Organization}')).toBe('WorldHealthOrganization');
    expect(asciiFoldCase('Ærø Straße Łódź Þór')).toBe('Aero Strasse Lodz Thor');
  });

  it('editors stand in for authors', () => {
    expect(makeKey({ editor: 'Hacking, Ian', year: '1981' }, undefined, mine)).toBe('Hacking:1981');
    expect(makeKey({ editor: 'Hacking, Ian and Kitcher, Philip', year: '1981' }, undefined, mine)).toBe('Hacking/Kitcher:1981');
  });

  it('what is missing leaves no separator behind', () => {
    expect(makeKey({ author: 'Nash, John' }, undefined, mine)).toBe('Nash');
    expect(makeKey({ year: '1950' }, undefined, mine)).toBe('1950');
    expect(makeKey({ author: 'Nash, John' }, undefined, { keyPattern: '%A/%B:%y' })).toBe('Nash');
    expect(makeKey({ author: 'Nash, John', year: '1950' }, undefined, { keyPattern: '%A/%B:%y' })).toBe('Nash:1950');
    expect(makeKey({ author: 'Nash, John', title: 'Games' }, undefined, { keyPattern: '%a-%y-%t' })).toBe('nash-games');
    expect(makeKey({ year: '1950', title: 'Games' }, undefined, { keyPattern: '%y-%a' })).toBe('1950');
    expect(makeKey({ date: '2010-03', author: 'Skyrms, Brian' }, undefined, mine)).toBe('Skyrms:2010');
    // nothing at all from the pattern: Google Scholar's form, then `key`
    expect(makeKey({ title: 'The Convention' }, undefined, mine)).toBe('convention');
    expect(makeKey({}, undefined, mine)).toBe('key');
  });

  it('a key taken gets b, c, … at its end, compared without regard to case', () => {
    expect(makeKey(nash, ['Nash:1950'], mine)).toBe('Nash:1950b');
    expect(makeKey(nash, ['nash:1950', 'NASH:1950B'], mine)).toBe('Nash:1950c');
    expect(makeKey(nash, ['Nash:1951'], mine)).toBe('Nash:1950');
  });

  it('refuses what a pattern cannot be, in plain words', () => {
    for (const ok of ['', '%a%y%t', '%A:%y', '%A/%B:%y', '%A/etal:%y', '%N[/]:%y', '%n[-]%y', '%N%y', 'ref-%a', '[%A]%y', '%C%c%T%t%b%B']) expect(keyPatternProblem(ok), ok).toBeNull();
    expect(keyPatternProblem('%x%y')).toBe('%x is not a variable. The variables are %a, %A, %b, %B, %c, %C, %n, %N, %y, %t or %T.');
    expect(keyPatternProblem('%A%')).toMatch(/^A % is followed by a variable’s letter/);
    expect(keyPatternProblem('%A %y')).toBe('A key cannot hold a space.');
    expect(keyPatternProblem('%A,%y')).toBe('A key cannot hold ,.');
    expect(keyPatternProblem('{%A}(%y)')).toBe('A key cannot hold {, }, ( or ).');
    for (const ch of ['"', '#', "'", '=', '\\', '~', '\t']) expect(keyPatternProblem(`%A${ch}%y`), ch).not.toBeNull();
    expect(keyPatternProblem('%N[, ]%y')).toBe('A key cannot hold a space or ,.');
    expect(keyPatternProblem('%N[/')).toMatch(/^%N\[ needs its \]/);
    expect(keyPatternProblem('%N[%y]')).toBe('A key cannot hold %.');
    expect(keyPatternProblem('%a'.repeat(51))).toBe('Enter at most 100 characters.');
  });
});

describe('makeKey', () => {
  it('surname, year, first significant title word', () => {
    expect(makeKey({ author: 'Nash, John F.', year: '1950', title: 'Equilibrium Points in {$n$}-Person Games' })).toBe('nash1950equilibrium');
    expect(makeKey({ author: 'Alan M. Turing', year: '1936', title: 'On Computable Numbers, with an Application to the Entscheidungsproblem' })).toBe('turing1936computable');
    expect(makeKey({ author: 'David Lewis', year: '1969', title: 'Convention: A Philosophical Study' })).toBe('lewis1969convention');
  });

  it('joins the von part in and takes accents off', () => {
    expect(makeKey({ author: 'van Fraassen, Bas C.', year: '1980', title: 'The Scientific Image' })).toBe('vanfraassen1980scientific');
    expect(makeKey({ author: 'Bas C. van Fraassen', year: '1980', title: 'The Scientific Image' })).toBe('vanfraassen1980scientific');
    expect(makeKey({ author: 'John von Neumann and Oskar Morgenstern', year: '1944', title: 'Theory of Games and Economic Behavior' })).toBe('vonneumann1944theory');
    expect(makeKey({ author: 'G{\\"o}del, Kurt', year: '1931', title: '{\\"U}ber formal unentscheidbare S{\\"a}tze' })).toBe('godel1931uber');
    expect(makeKey({ author: 'Gödel, Kurt', year: '1931', title: 'Über formal unentscheidbare Sätze' })).toBe('godel1931uber');
    expect(makeKey({ author: '{\\L}ukasiewicz, Jan', year: '1951', title: 'Aristotle’s Syllogistic' })).toBe('lukasiewicz1951aristotles');
    expect(makeKey({ author: "O'Neill, Onora", year: '1996' })).toBe('oneill1996');
    expect(makeKey({ author: 'Jean de la Fontaine', year: '1668', title: 'Fables' })).toBe('delafontaine1668fables');
  });

  it('leaves out the generation Google Scholar writes into the surname', () => {
    expect(makeKey({ author: 'Nash Jr, John F', year: '1950', title: 'Equilibrium points in n-person games' })).toBe('nash1950equilibrium');
  });

  it('takes editors when there are no authors, a corporate author whole', () => {
    expect(makeKey({ editor: 'Hacking, Ian', year: '1981', title: 'Scientific Revolutions' })).toBe('hacking1981scientific');
    expect(makeKey({ author: '{World Health Organization}', year: '2020', title: 'Report' })).toBe('worldhealthorganization2020report');
    expect(makeKey({ author: 'others and Smith, A.', year: '2001' })).toBe('smith2001');
  });

  it('takes the year from date when there is no year', () => {
    expect(makeKey({ author: 'Skyrms, Brian', date: '2010-03', title: 'Signals' })).toBe('skyrms2010signals');
    expect(makeKey({ author: 'Skyrms, Brian', year: '{2010a}', title: 'Signals' })).toBe('skyrms2010signals');
  });

  it('skips short words and mathematics in the title', () => {
    expect(titleWord('The Logic of Scientific Discovery')).toBe('logic');
    expect(titleWord('A Theory of Justice')).toBe('theory');
    expect(titleWord('$\\pi$ and the {AGM} Model')).toBe('agm');
    expect(titleWord('An Essay on the Principle')).toBe('essay');
    expect(titleWord('')).toBe('');
  });

  it('leaves out what is missing', () => {
    expect(makeKey({ author: 'Lewis, David' })).toBe('lewis');
    expect(makeKey({ year: '1969', title: 'Convention' })).toBe('1969convention');
    expect(makeKey({ title: 'The Convention' })).toBe('convention');
    expect(makeKey({})).toBe('key');
  });

  it('adds b, c, … when the key is taken', () => {
    const f = { author: 'Lewis, David', year: '1969', title: 'Convention' };
    expect(makeKey(f, new Set(['lewis1969convention']))).toBe('lewis1969conventionb');
    expect(makeKey(f, ['lewis1969convention', 'Lewis1969Conventionb'])).toBe('lewis1969conventionc');
    expect(makeKey(f, new Set(['other']))).toBe('lewis1969convention');
    const many = ['lewis1969convention', ...'bcdefghijklmnopqrstuvwxyz'.split('').map((c) => `lewis1969convention${c}`)];
    expect(makeKey(f, many)).toBe('lewis1969conventionba');
  });

  it('reads the fields of a scanned entry, @string names expanded', () => {
    const s = scanBib('@string{nm = "Nash, John"}\n@article{x, author = nm, year = 1950, title = {Equilibrium}}');
    expect(makeKey(keyFieldsOf(s.entries[0]!, stringMacros(s)))).toBe('nash1950equilibrium');
  });

  it('folds letters to ASCII', () => {
    expect(asciiFold('Ærø Straße Łódź Þór')).toBe('aero strasse lodz thor');
  });

  it('splits names as BibTeX does', () => {
    expect(surnameOf('Charles Louis Xavier Joseph de la Vallée Poussin')).toBe('de la Vallée Poussin');
    expect(surnameOf('Ludwig van Beethoven')).toBe('van Beethoven');
    expect(surnameOf('von Neumann, Jr., John')).toBe('von Neumann');
    expect(surnameOf('Brian Skyrms')).toBe('Skyrms');
    expect(surnameOf('Plato')).toBe('Plato');
  });
});

describe('summaries', () => {
  it('short authors', () => {
    expect(shortAuthors(['Lewis, David'])).toBe('Lewis');
    expect(shortAuthors(['Brian Skyrms', 'Smith, A.'])).toBe('Skyrms and Smith');
    expect(shortAuthors(['Nash, J.', 'Lewis, D.', 'Skyrms, B.'])).toBe('Nash et al.');
    expect(shortAuthors(['Nash, J.', 'others'])).toBe('Nash et al.');
    expect(shortAuthors(['Bas C. van Fraassen'])).toBe('van Fraassen');
    expect(shortAuthors([])).toBe('');
  });

  it('an entry’s key, authors, year and title', () => {
    const text = `@string{jgt = "J"}
@article{nash1950equilibrium, author = {Nash, John F.}, title = {Equilibrium Points in {$n$}-Person Games}, year = 1950}
@book{hacking1981, editor = {Hacking, Ian}, title = {Scientific {R}evolutions}, date = {1981-05}}
@book{multi, editor = {A, B and C, D}, title = "T"}`;
    expect(summaries(scanBib(text)).map((s) => [s.key, s.authors, s.year, s.title])).toEqual([
      ['nash1950equilibrium', 'Nash', '1950', 'Equilibrium Points in n-Person Games'],
      ['hacking1981', 'Hacking (ed.)', '1981', 'Scientific Revolutions'],
      ['multi', 'A and C (eds.)', '', 'T'],
    ]);
  });

  it('the first entry of a folded range, at its place', () => {
    const s = summaryOfText('@misc{k, author = {Lewis, David}, year = {1969}}', 100);
    expect(s).toMatchObject({ key: 'k', authors: 'Lewis', year: '1969', from: 100 });
    expect(summaryOfText('% nothing')).toBeNull();
  });
});
