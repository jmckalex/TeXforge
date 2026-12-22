/**
 * Add Entry from DOI or arXiv…: main's rules (main/bib-fetch-rules.ts: where a lookup may go,
 * what an answer means, in plain words) and the window's pure part
 * (renderer/project-tools/bib-fetch-plan.ts: the citation command, the searches).
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { compileQuery, findMatches } from '../src/shared/project-search.ts';
import { lookupAllowed, lookupReply } from '../src/main/bib-fetch-rules.ts';
import { citeCommandBefore, idSearch, keyOfMatch, keySearch, lineColumn } from '../src/renderer/project-tools/bib-fetch-plan.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): string => readFileSync(path.join(HERE, '../../editor/test/bib/lookup', name), 'utf8');
const DOI = { kind: 'doi' as const, doi: '10.1073/pnas.36.1.48' };
const ARXIV = { kind: 'arxiv' as const, id: 'hep-th/9711200', version: '' };

describe('where a lookup may go', () => {
  test.each([
    ['https://doi.org/10.1073/pnas.36.1.48', true],
    ['https://api.crossref.org/v1/works/10.1073%2Fpnas.36.1.48/transform', true],
    ['https://data.datacite.org/application/x-bibtex/10.5281/zenodo.1', true],
    ['https://api.datacite.org/dois/application/x-bibtex/10.5281/zenodo.1', true],
    ['https://export.arxiv.org/api/query?id_list=2101.01234', true],
    ['http://doi.org/10.1073/pnas.36.1.48', false],
    ['https://doi.org:8443/10.1/x', false],
    ['https://user:pw@doi.org/10.1/x', false],
    ['https://www.pnas.org/doi/10.1073/pnas.36.1.48', false],
    ['https://doi.org.example.com/x', false],
    ['https://arxiv.org/abs/2101.01234', false],
    ['file:///etc/passwd', false],
    ['not an address', false],
  ])('%s: %s', (url, ok) => {
    expect(lookupAllowed(url)).toBe(ok);
  });
});

describe('what an answer means', () => {
  test('Crossref’s BibTeX and arXiv’s Atom give entries', () => {
    const d = lookupReply(DOI, { status: 200, body: fixture('crossref-nash1950.bib') });
    expect(d.ok && d.entry.doi).toBe('10.1073/pnas.36.1.48');
    const a = lookupReply(ARXIV, { status: 200, body: fixture('arxiv-maldacena1997.xml') });
    expect(a.ok && a.host).toBe('arxiv.org');
    expect(a.ok && a.entry.arxiv).toBe('hep-th/9711200');
  });

  const why = (id: typeof DOI | typeof ARXIV, answer: Parameters<typeof lookupReply>[1]) => {
    const r = lookupReply(id, answer);
    return r.ok ? 'ok' : `${r.why}: ${r.message}`;
  };
  test('failures in plain words', () => {
    expect(why(DOI, { status: 404, body: '<html>' })).toBe('not-found: doi.org has no DOI 10.1073/pnas.36.1.48. Check it for a typing mistake.');
    expect(why(ARXIV, { status: 200, body: '<feed xmlns="http://www.w3.org/2005/Atom"></feed>' })).toBe('not-found: arXiv has no paper hep-th/9711200.');
    expect(why(DOI, { failed: 'offline' })).toMatch(/^offline: TeXforge could not reach doi\.org\. Check that this computer is connected to the internet/);
    expect(why(ARXIV, { failed: 'offline' })).toMatch(/could not reach arxiv\.org/);
    expect(why(DOI, { failed: 'timeout' })).toBe('timeout: doi.org did not answer within 20 seconds. Try again in a moment.');
    expect(why(DOI, { failed: 'redirect', to: 'https://www.example-publisher.com/article/1' })).toBe(
      'unexpected: doi.org knows 10.1073/pnas.36.1.48, but its registry offers no BibTeX record for it (it sent TeXforge on to www.example-publisher.com, which TeXforge does not ask).',
    );
    expect(why(DOI, { status: 200, body: '<html><body>Welcome</body></html>' })).toBe('unexpected: doi.org’s answer for 10.1073/pnas.36.1.48 is not a BibTeX entry.');
    expect(why(DOI, { status: 503, body: '' })).toBe('unexpected: doi.org is busy (it answered 503). Try again in a minute.');
    expect(why(ARXIV, { status: 500, body: '' })).toBe('unexpected: arXiv answered with an error (500) for hep-th/9711200.');
    expect(why(ARXIV, { status: 200, body: 'garbage' })).toBe('unexpected: arXiv’s answer for hep-th/9711200 is not one TeXforge understands.');
    expect(why(DOI, { failed: 'too-big' })).toMatch(/^unexpected: doi\.org sent far more than one record/);
  });
});

describe('the window’s part', () => {
  test('the citation command the document last used', () => {
    const doc = 'As \\citet{a} and \\citep[p.~3]{b} say,\n% \\parencite{c}\nhere ';
    expect(citeCommandBefore(doc, doc.length)).toBe('citep');
    expect(citeCommandBefore(doc, doc.indexOf('and'))).toBe('citet');
    expect(citeCommandBefore('Nothing cited yet ', 18)).toBe('cite');
    expect(citeCommandBefore('\\citeauthor{x} and \\nocite{y} ', 30)).toBe('cite');
    expect(citeCommandBefore('\\textcite{x}, then \\autocite*{y} ', 33)).toBe('autocite');
  });

  test('the key search finds the base key and its clashes, in any case, in .bib text', () => {
    const text = '@article{nash1950equilibrium,\n}\n@MISC( Nash1950Equilibriumb ,\n)\n@book{nash1950equilibria,}\n@misc{other, note = {nash1950equilibrium}}';
    const c = compileQuery(keySearch('nash1950equilibri'));
    expect(c.ok).toBe(true);
    const keys = findMatches(text, (c as { re: RegExp }).re).matches.map((m) => keyOfMatch(m.text));
    expect(keys).toEqual(['nash1950equilibrium', 'Nash1950Equilibriumb', 'nash1950equilibria']);
  });

  test('the ID search', () => {
    const s = idSearch(new Set(['doi:10.1073/pnas.36.1.48', 'arxiv:hep-th/9711200']))!;
    const c = compileQuery(s);
    const re = (c as { re: RegExp }).re;
    expect(findMatches('doi = {10.1073/PNAS.36.1.48}', re).matches).toHaveLength(1);
    expect(findMatches('eprint = {hep-th/9711200v1}', re).matches).toHaveLength(1);
    expect(findMatches('doi = {10.1073/pnasX36.1.48}', re).matches).toHaveLength(0);
    expect(idSearch([])).toBeNull();
  });

  test('line and column', () => {
    expect(lineColumn('ab\ncd\nef', 4)).toEqual({ line: 2, column: 2 });
    expect(lineColumn('ab', 0)).toEqual({ line: 1, column: 1 });
  });
});
