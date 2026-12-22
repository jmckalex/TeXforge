/**
 * Entries fetched by DOI or arXiv ID (bib/lookup.ts): the ID read from what was pasted, the
 * answers (Crossref's BibTeX for Nash 1950 and arXiv's Atom for hep-th/9711200, as the services
 * gave them; made-up DataCite and Crossref answers for the quirks) read into tidy entries,
 * duplicates, keys and where the entry goes.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  cleanValue,
  DEFAULT_LAYOUT,
  entryForFile,
  entryFromArxiv,
  entryFromBibtex,
  fetchedIds,
  findDuplicate,
  htmlToTeX,
  insertionFor,
  lookupRequest,
  monthMacro,
  parseWorkId,
  scanBib,
  type FetchedEntry,
} from '../../src/bib/index.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): string => readFileSync(path.join(HERE, 'lookup', name), 'utf8');

describe('parseWorkId', () => {
  const doi = (doi: string) => ({ kind: 'doi', doi });
  const ax = (id: string, version = '') => ({ kind: 'arxiv', id, version });
  test.each([
    ['10.1073/pnas.36.1.48', doi('10.1073/pnas.36.1.48')],
    ['  10.1073/pnas.36.1.48.  ', doi('10.1073/pnas.36.1.48')],
    ['doi:10.1073/pnas.36.1.48', doi('10.1073/pnas.36.1.48')],
    ['DOI: 10.1073/pnas.36.1.48', doi('10.1073/pnas.36.1.48')],
    ['https://doi.org/10.1073/pnas.36.1.48', doi('10.1073/pnas.36.1.48')],
    ['http://dx.doi.org/10.1073/pnas.36.1.48', doi('10.1073/pnas.36.1.48')],
    ['doi.org/10.1073%2Fpnas.36.1.48', doi('10.1073/pnas.36.1.48')],
    ['<https://doi.org/10.1023/A:1026654312961>', doi('10.1023/A:1026654312961')],
    ['https://www.pnas.org/doi/10.1073/pnas.36.1.48', doi('10.1073/pnas.36.1.48')],
    ['https://onlinelibrary.wiley.com/doi/full/10.1111/j.1468-0068.2008.00706.x', doi('10.1111/j.1468-0068.2008.00706.x')],
    ['https://onlinelibrary.wiley.com/doi/10.1111/phpr.12345/abstract', doi('10.1111/phpr.12345')],
    ['https://www.tandfonline.com/doi/abs/10.1080/00048402.2010.000000?journalCode=rajp20#x', doi('10.1080/00048402.2010.000000')],
    ['https://link.springer.com/content/pdf/10.1007/s11229-019-02131-1.pdf', doi('10.1007/s11229-019-02131-1')],
    ['Nash, J. F. (1950). Equilibrium points. PNAS 36(1). https://doi.org/10.1073/pnas.36.1.48', doi('10.1073/pnas.36.1.48')],
    ['(see doi:10.1016/0370-2693(82)90144-3)', doi('10.1016/0370-2693(82)90144-3')],
    ['10.1093/mind/LIX.236.433', doi('10.1093/mind/LIX.236.433')],
    ['2101.01234', ax('2101.01234')],
    ['2101.01234v2', ax('2101.01234', 'v2')],
    ['arXiv:2101.01234', ax('2101.01234')],
    ['arxiv: 0704.0001v1', ax('0704.0001', 'v1')],
    ['hep-th/9901001', ax('hep-th/9901001')],
    ['hep-th/9711200v3', ax('hep-th/9711200', 'v3')],
    ['math.GT/0309136', ax('math/0309136')],
    ['arXiv:cond-mat/0102536', ax('cond-mat/0102536')],
    ['https://arxiv.org/abs/2101.01234v2', ax('2101.01234', 'v2')],
    ['https://arxiv.org/pdf/2101.01234v2.pdf', ax('2101.01234', 'v2')],
    ['https://arxiv.org/pdf/2101.01234', ax('2101.01234')],
    ['arxiv.org/abs/hep-th/9901001', ax('hep-th/9901001')],
    ['https://export.arxiv.org/abs/1501.00001', ax('1501.00001')],
    ['https://doi.org/10.48550/arXiv.2101.01234', ax('2101.01234')],
    ['arXiv preprint arXiv:1706.03762', ax('1706.03762')],
  ])('%s', (input, want) => {
    expect(parseWorkId(input)).toEqual(want);
  });

  test.each([
    '',
    '   ',
    'Equilibrium points in n-person games',
    'nash1950equilibrium',
    '10.1073',
    '10./pnas',
    '11.1073/pnas.36.1.48',
    '2113.01234',
    '0703.0001',
    '1501.0001',
    '1412.00001',
    'https://arxiv.org/list/hep-th/new',
    'https://academic.oup.com/mind/article/LIX/236/433/986238',
    'x'.repeat(3000),
  ])('not an ID: %j', (input) => {
    expect(parseWorkId(input)).toBeNull();
  });
});

describe('lookupRequest', () => {
  test('only the ID varies in the address', () => {
    expect(lookupRequest({ kind: 'doi', doi: '10.1073/pnas.36.1.48' })).toEqual({ url: 'https://doi.org/10.1073/pnas.36.1.48', accept: 'application/x-bibtex', host: 'doi.org' });
    expect(lookupRequest({ kind: 'doi', doi: '10.1002/(SICI)1097-4571(199806)49:8<693::AID-ASI4>3.0.CO;2-0' }).url).toBe(
      'https://doi.org/10.1002/(SICI)1097-4571(199806)49%3A8%3C693%3A%3AAID-ASI4%3E3.0.CO%3B2-0',
    );
    expect(lookupRequest({ kind: 'arxiv', id: 'hep-th/9711200', version: '' })).toEqual({ url: 'https://export.arxiv.org/api/query?id_list=hep-th/9711200', accept: 'application/atom+xml', host: 'arxiv.org' });
    expect(lookupRequest({ kind: 'arxiv', id: '2101.01234', version: 'v2' }).url).toBe('https://export.arxiv.org/api/query?id_list=2101.01234v2');
  });
});

describe('cleaning', () => {
  test('HTML becomes TeX, Crossref’s line breaks around tags go', () => {
    expect(htmlToTeX('Equilibrium points in\n                    <i>n</i>\n                    -person games')).toBe('Equilibrium points in \\textit{n}-person games');
    expect(htmlToTeX('CO<sub>2</sub> and <b>bold <i>both</i></b>')).toBe('CO\\textsubscript{2} and \\textbf{bold \\textit{both}}');
    expect(htmlToTeX('A <scp>Note</scp> on <mml:math><mml:mi>x</mml:mi></mml:math>')).toBe('A \\textsc{Note} on x');
    expect(htmlToTeX('(\n  <i>a</i>\n  ) and\n  <i>b</i>\n  words')).toBe('(\\textit{a}) and \\textit{b} words');
  });
  test('entities, TeX’s specials, dashes in pages, Unicode kept', () => {
    expect(cleanValue('journal', 'Philosophy {\\&amp;} Public Affairs')).toBe('Philosophy {\\&} Public Affairs');
    expect(cleanValue('journal', 'Games &amp; Economic Behavior')).toBe('Games \\& Economic Behavior');
    expect(cleanValue('title', '50% of &#x201C;G&#246;del&#8221; #1')).toBe('50\\% of “Gödel” \\#1');
    expect(cleanValue('pages', '48–49')).toBe('48--49');
    expect(cleanValue('author', 'Łukasiewicz, Jan')).toBe('Łukasiewicz, Jan');
    expect(cleanValue('doi', 'https://doi.org/10.1073/pnas.36.1.48')).toBe('10.1073/pnas.36.1.48');
    expect(cleanValue('url', 'https://example.org/a_b?x=1&amp;y=2')).toBe('https://example.org/a_b?x=1&y=2');
  });
  test('months as BibTeX’s macros', () => {
    expect(['Jan', 'jun', 'June', 'sept', '6', '12', '{x}', '13', 'Ju'].map(monthMacro)).toEqual(['jan', 'jun', 'jun', 'sep', 'jun', 'dec', null, null, null]);
  });
});

describe('Crossref and DataCite BibTeX', () => {
  test('Nash 1950 as Crossref gives it: a tidy entry', () => {
    const e = entryFromBibtex(fixture('crossref-nash1950.bib'))!;
    expect(e.type).toBe('article');
    expect(e.doi).toBe('10.1073/pnas.36.1.48');
    expect(e.fields).toEqual([
      { name: 'author', value: 'Nash, John F.' },
      { name: 'title', value: 'Equilibrium points in \\textit{n}-person games' },
      { name: 'journal', value: 'Proceedings of the National Academy of Sciences' },
      { name: 'year', value: '1950' },
      { name: 'month', value: 'jan', raw: true },
      { name: 'volume', value: '36' },
      { name: 'number', value: '1' },
      { name: 'pages', value: '48--49' },
      { name: 'publisher', value: 'National Academy of Sciences' },
      { name: 'doi', value: '10.1073/pnas.36.1.48' },
    ]);
  });

  test('a made-up Crossref answer: quirks', () => {
    const text = ' @article{Doe_2020, title={On <i>Coordination</i> {\\&amp;} Conventions}, volume={12}, url={https://example.org/paper}, DOI={10.9999/made.up.1}, journal={Journal of Made-up Games &amp; Signals}, author={Doe, Jane and Øresund, Per}, year={2020}, month={jun}, pages={1-20}, ISSN={0000-0000} }';
    const e = entryFromBibtex(text)!;
    const v = Object.fromEntries(e.fields.map((f) => [f.name, f.value]));
    expect(v).toEqual({
      author: 'Doe, Jane and Øresund, Per',
      title: 'On \\textit{Coordination} {\\&} Conventions',
      journal: 'Journal of Made-up Games \\& Signals',
      year: '2020',
      month: 'jun',
      volume: '12',
      pages: '1--20',
      doi: '10.9999/made.up.1',
      url: 'https://example.org/paper',
    });
  });

  test('a made-up DataCite answer: the key with slashes, the DOI in capitals', () => {
    const text = `@misc{https://doi.org/10.5281/zenodo.0000001,
  doi = {10.5281/ZENODO.0000001},
  url = {https://zenodo.org/record/0000001},
  author = {Example, Robin},
  keywords = {games, signals},
  title = {Made-up Signalling Data},
  publisher = {Zenodo},
  year = {2021},
  copyright = {Creative Commons Attribution 4.0 International}
}`;
    const e = entryFromBibtex(text)!;
    expect(e.type).toBe('misc');
    expect(e.fields.map((f) => f.name)).toEqual(['author', 'title', 'year', 'publisher', 'doi', 'url']);
    expect(fetchedIds(e)).toEqual(new Set(['doi:10.5281/zenodo.0000001']));
  });

  test('no entry: null', () => {
    expect(entryFromBibtex('<html><body>Not found</body></html>')).toBeNull();
    expect(entryFromBibtex('')).toBeNull();
  });
});

describe('arXiv Atom', () => {
  test('hep-th/9711200 as arXiv gives it', () => {
    const r = entryFromArxiv(fixture('arxiv-maldacena1997.xml'));
    expect(r).not.toBe('none');
    const e = (r as { found: FetchedEntry }).found;
    expect(e.type).toBe('misc');
    expect(e.arxiv).toBe('hep-th/9711200');
    expect(e.doi).toBe('10.1023/A:1026654312961');
    expect(e.fields).toEqual([
      { name: 'author', value: 'Juan M. Maldacena' },
      { name: 'title', value: 'The Large N Limit of Superconformal Field Theories and Supergravity' },
      { name: 'year', value: '1997' },
      { name: 'note', value: 'Adv.Theor.Math.Phys.2:231-252,1998' },
      { name: 'doi', value: '10.1023/A:1026654312961' },
      { name: 'eprint', value: 'hep-th/9711200' },
      { name: 'archiveprefix', value: 'arXiv' },
      { name: 'primaryclass', value: 'hep-th' },
    ]);
    expect(fetchedIds(e)).toEqual(new Set(['arxiv:hep-th/9711200', 'doi:10.1023/a:1026654312961']));
  });

  const feed = (body: string): string =>
    `<?xml version='1.0' encoding='UTF-8'?>\n<feed xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/" xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns="http://www.w3.org/2005/Atom">\n  <id>https://arxiv.org/api/x</id>\n  <opensearch:totalResults>${body ? 1 : 0}</opensearch:totalResults>\n${body}</feed>\n`;

  test('a made-up record: several authors, a title over lines, an ampersand', () => {
    const xml = feed(`  <entry>
    <id>http://arxiv.org/abs/2101.01234v2</id>
    <title>Signals &amp; Conventions:
  a Made-up Study</title>
    <published>2021-01-04T00:00:00Z</published>
    <author><name>Robin Example</name></author>
    <author><name>Anna van Smith</name><arxiv:affiliation>Nowhere</arxiv:affiliation></author>
    <category term="cs.GT" scheme="http://arxiv.org/schemas/atom"/>
    <arxiv:primary_category xmlns:arxiv="http://arxiv.org/schemas/atom" term="cs.GT" scheme="http://arxiv.org/schemas/atom"/>
  </entry>
`);
    const e = (entryFromArxiv(xml) as { found: FetchedEntry }).found;
    expect(Object.fromEntries(e.fields.map((f) => [f.name, f.value]))).toEqual({
      author: 'Robin Example and Anna van Smith',
      title: 'Signals \\& Conventions: a Made-up Study',
      year: '2021',
      eprint: '2101.01234',
      archiveprefix: 'arXiv',
      primaryclass: 'cs.GT',
    });
    expect(e.doi).toBe('');
  });

  test('no such paper, an error entry, not a feed', () => {
    expect(entryFromArxiv(feed(''))).toBe('none');
    expect(entryFromArxiv(feed('  <entry><id>http://arxiv.org/api/errors#incorrect_id_format_for_2101.9</id><title>Error</title></entry>\n'))).toBe('none');
    expect(entryFromArxiv('<html>busy</html>')).toBeNull();
    expect(entryFromArxiv(feed('  <entry><id>http://arxiv.org/abs/2101.01234v1</id></entry>\n'))).toBeNull();
  });
});

describe('duplicates', () => {
  const FILE = `@string{pnas = "Proceedings of the National Academy of Sciences"}

@article{nash1950equilibrium,
  author = {Nash, John F.},
  title  = {Equilibrium Points in {$n$}-Person Games},
  journal = pnas,
  year   = 1950,
  doi    = {https://doi.org/10.1073/PNAS.36.1.48},
}

@misc{maldacena,
  author = {Maldacena, Juan},
  title = {The Large N Limit},
  eprint = {arXiv:hep-th/9711200v1},
}

@article{vaswani,
  title = {Attention},
  journal = {arXiv preprint arXiv:1706.03762},
}

@misc{scholar, url = {https://arxiv.org/abs/2101.01234v3}}

@misc{hal, eprint = {2101.05555}, eprinttype = {hal}}
`;
  const scan = scanBib(FILE);
  const key = (ids: string[]): string | null => findDuplicate(scan, new Set(ids))?.key ?? null;
  test('by DOI, eprint, url, Scholar’s journal; not another archive’s eprint', () => {
    expect(key(['doi:10.1073/pnas.36.1.48'])).toBe('nash1950equilibrium');
    expect(key(['arxiv:hep-th/9711200'])).toBe('maldacena');
    expect(key(['arxiv:1706.03762'])).toBe('vaswani');
    expect(key(['arxiv:2101.01234'])).toBe('scholar');
    expect(key(['arxiv:2101.05555'])).toBeNull();
    expect(key(['doi:10.1073/pnas.36.1.49'])).toBeNull();
    expect(key([])).toBeNull();
  });
  test('the Crossref and arXiv answers find theirs', () => {
    expect(findDuplicate(scan, fetchedIds(entryFromBibtex(fixture('crossref-nash1950.bib'))!))?.key).toBe('nash1950equilibrium');
    expect(findDuplicate(scan, fetchedIds((entryFromArxiv(fixture('arxiv-maldacena1997.xml')) as { found: FetchedEntry }).found))?.key).toBe('maldacena');
  });
});

describe('writing it into a file', () => {
  const nash = (): FetchedEntry => entryFromBibtex(fixture('crossref-nash1950.bib'))!;

  test('the key, and a clash with the file or the project', () => {
    expect(entryForFile(nash(), '').key).toBe('nash1950equilibrium');
    expect(entryForFile(nash(), '@misc{nash1950equilibrium, note = {x}}\n').key).toBe('nash1950equilibriumb');
    expect(entryForFile(nash(), '@misc{nash1950equilibrium, note = {x}}\n', ['Nash1950Equilibriumb']).key).toBe('nash1950equilibriumc');
    const arxiv = (entryFromArxiv(fixture('arxiv-maldacena1997.xml')) as { found: FetchedEntry }).found;
    expect(entryForFile(arxiv, '').key).toBe('maldacena1997large');
  });

  test('an empty file: the default layout', () => {
    expect(entryForFile(nash(), '').text).toBe(`@article{nash1950equilibrium,
  author    = {Nash, John F.},
  title     = {Equilibrium points in \\textit{n}-person games},
  journal   = {Proceedings of the National Academy of Sciences},
  year      = {1950},
  month     = jan,
  volume    = {36},
  number    = {1},
  pages     = {48--49},
  publisher = {National Academy of Sciences},
  doi       = {10.1073/pnas.36.1.48},
}`);
  });

  test('the file’s own layout: tabs, capitals, quotes, bare numbers, its field order, no trailing comma', () => {
    const file = '@ARTICLE{lewis1969,\n\tYEAR = 1969,\n\tAUTHOR = "Lewis, David",\n\tTITLE = "Convention",\n\tJOURNAL = "Made-up",\n\tDOI = "10.9999/x"\n}\n\n@BOOK{skyrms2010,\n\tYEAR = 2010,\n\tAUTHOR = "Skyrms, Brian",\n\tTITLE = "Signals",\n\tPUBLISHER = "Made-up Press"\n}\n';
    const { text, layout } = entryForFile(nash(), file);
    expect(layout.indent).toBe('\t');
    expect(text).toBe(
      '@ARTICLE{nash1950equilibrium,\n\tYEAR = 1950,\n\tAUTHOR = "Nash, John F.",\n\tTITLE = "Equilibrium points in \\textit{n}-person games",\n\tJOURNAL = "Proceedings of the National Academy of Sciences",\n\tDOI = "10.1073/pnas.36.1.48",\n\tPUBLISHER = "National Academy of Sciences",\n\tMONTH = jan,\n\tVOLUME = 36,\n\tNUMBER = 1,\n\tPAGES = "48--49"\n}',
    );
  });

  test('where it goes: after the entry at the cursor, else at the end', () => {
    const file = '@misc{a, note = {x}}\n\n@misc{b, note = {y}}\n';
    const layout = { ...DEFAULT_LAYOUT, blankLines: 1 };
    const inA = insertionFor(file, 5, 'NEW', layout);
    expect(file.slice(0, inA.from) + inA.insert + file.slice(inA.from)).toBe('@misc{a, note = {x}}\n\nNEW\n\n@misc{b, note = {y}}\n');
    expect(inA.entryFrom).toBe(22);
    const atEnd = insertionFor(file, null, 'NEW', layout);
    expect(file.slice(0, atEnd.from) + atEnd.insert + file.slice(atEnd.from)).toBe(`${file}\nNEW\n`);
    const between = insertionFor(file, file.indexOf('\n\n') + 1, 'NEW', layout);
    expect(between.from).toBe(atEnd.from);
    const noEol = insertionFor('@misc{a, note = {x}}', null, 'NEW', layout);
    expect(noEol.insert).toBe('\n\nNEW\n');
    expect(insertionFor('', null, 'NEW', layout)).toEqual({ from: 0, insert: 'NEW\n', entryFrom: 0 });
    const crlf = insertionFor('@misc{a, note = {x}}\r\n', null, 'NEW', { ...layout, eol: '\r\n' });
    expect(crlf.insert).toBe('\r\n\r\nNEW');
  });
});
