/**
 * A file's layout (bib/layout.ts): learnt from made-up files in the styles of BibDesk, Better
 * BibTeX (Zotero), JabRef, Google Scholar and a hand-written file, and an entry written in each.
 * The strongest check: each file's entries, written again in the file's own layout, come out as
 * they are in the file.
 */

import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT, detectLayout, entrySeparator, formatEntry, formatEntryOf, orderFields, type BibLayout } from '../../src/bib/layout.ts';
import { scanBib } from '../../src/bib/scan.ts';

const BIBDESK = `%% This BibTeX bibliography file was created using BibDesk.

@article{Nash:1950aa,
\tauthor = {Nash, John F.},
\tjournal = {Proceedings of the National Academy of Sciences},
\ttitle = {Equilibrium Points in n-Person Games},
\tvolume = {36},
\tyear = {1950}}

@book{Lewis:1969aa,
\taddress = {Cambridge, MA},
\tauthor = {Lewis, David},
\tpublisher = {Harvard University Press},
\ttitle = {Convention},
\tyear = {1969}}
`;

const BETTER_BIBTEX = `@article{nashEquilibriumPointsNPerson1950,
  title = {Equilibrium Points in N-Person Games},
  author = {Nash, John F.},
  year = {1950},
  journal = {Proceedings of the National Academy of Sciences},
  volume = {36},
  number = {1},
  pages = {48--49},
  doi = {10.1073/pnas.36.1.48}
}

@book{lewisConvention1969,
  title = {Convention},
  author = {Lewis, David},
  year = {1969},
  publisher = {Harvard University Press},
  address = {Cambridge, MA}
}
`;

const JABREF = `@Article{Nash1950,
  author  = {Nash, John F.},
  journal = {Proceedings of the National Academy of Sciences},
  title   = {Equilibrium Points in n-Person Games},
  year    = {1950},
  number  = {1},
  pages   = {48--49},
  volume  = {36},
}

@Book{Lewis1969,
  author    = {Lewis, David},
  publisher = {Harvard University Press},
  title     = {Convention},
  year      = {1969},
}

@Comment{jabref-meta: databaseType:bibtex;}
`;

const SCHOLAR = `@article{nash1950equilibrium,
  title={Equilibrium points in n-person games},
  author={Nash Jr, John F},
  journal={Proceedings of the national academy of sciences},
  volume={36},
  number={1},
  pages={48--49},
  year={1950},
  publisher={National Acad Sciences}
}
@book{lewis1969convention,
  title={Convention: A philosophical study},
  author={Lewis, David},
  year={1969},
  publisher={Harvard University Press}
}
`;

const HAND = `% My references, kept by hand.
@STRING{pnas = "Proceedings of the National Academy of Sciences"}


@ARTICLE{nash50,
    AUTHOR      = "Nash, John F.",
    TITLE       = "Equilibrium Points in n-Person Games",
    JOURNAL     = pnas,
    YEAR        = 1950,
    VOLUME      = 36,
    }


@BOOK{lewis69,
    AUTHOR      = "Lewis, David",
    TITLE       = "Convention",
    PUBLISHER   = "Harvard University Press",
    YEAR        = 1969,
    }
`;

const ONE_LINE = `@misc{a, title = {First}, year = {2001}}
@misc{b, title = {Second}, author = {Smith, A.}, year = {2002}}
@misc{c, title = {Third}, year = {2003}}
`;

const pick = (l: BibLayout): Partial<BibLayout> => ({
  indent: l.indent, align: l.align, fieldCase: l.fieldCase, typeCase: l.typeCase, delimiter: l.delimiter, bareNumbers: l.bareNumbers,
  trailingComma: l.trailingComma, closing: l.closing, closingIndent: l.closingIndent, blankLines: l.blankLines, alphabetical: l.alphabetical, oneLine: l.oneLine,
});

/** Each entry written again in the file's layout is the entry as it is in the file. */
function roundTrips(text: string): void {
  const scan = scanBib(text);
  const layout = detectLayout(text, scan);
  for (const e of scan.entries) expect(formatEntry(formatEntryOf(e), layout)).toBe(text.slice(e.from, e.to));
}

const ADDED = { type: 'article', key: 'skyrms2010signals', fields: [{ name: 'title', value: 'Signals' }, { name: 'author', value: 'Skyrms, Brian' }, { name: 'year', value: '2010' }, { name: 'doi', value: '10.1093/acprof:oso/9780199580828.001.0001' }] };

describe('detectLayout', () => {
  it('BibDesk: a tab, alphabetical fields, the closing brace after the last field', () => {
    const l = detectLayout(BIBDESK);
    expect(pick(l)).toEqual({ indent: '\t', align: 'none', fieldCase: 'lower', typeCase: 'lower', delimiter: '{', bareNumbers: false, trailingComma: false, closing: 'last', closingIndent: '', blankLines: 1, alphabetical: true, oneLine: false });
    expect(l.spaceBefore).toBe(' ');
    roundTrips(BIBDESK);
    expect(formatEntry(ADDED, l, { sort: true })).toBe(`@article{skyrms2010signals,
\tauthor = {Skyrms, Brian},
\tdoi = {10.1093/acprof:oso/9780199580828.001.0001},
\ttitle = {Signals},
\tyear = {2010}}`);
  });

  it('Better BibTeX: two spaces, no comma after the last field, its field order', () => {
    const l = detectLayout(BETTER_BIBTEX);
    expect(pick(l)).toEqual({ indent: '  ', align: 'none', fieldCase: 'lower', typeCase: 'lower', delimiter: '{', bareNumbers: false, trailingComma: false, closing: 'line', closingIndent: '', blankLines: 1, alphabetical: false, oneLine: false });
    expect(l.fieldOrder.slice(0, 3)).toEqual(['title', 'author', 'year']);
    roundTrips(BETTER_BIBTEX);
    expect(formatEntry(ADDED, l, { sort: true })).toBe(`@article{skyrms2010signals,
  title = {Signals},
  author = {Skyrms, Brian},
  year = {2010},
  doi = {10.1093/acprof:oso/9780199580828.001.0001}
}`);
  });

  it('JabRef: capitalised types, = aligned within each entry, a comma after the last field', () => {
    const l = detectLayout(JABREF);
    expect(pick(l)).toEqual({ indent: '  ', align: 'entry', fieldCase: 'lower', typeCase: 'capital', delimiter: '{', bareNumbers: false, trailingComma: true, closing: 'line', closingIndent: '', blankLines: 1, alphabetical: false, oneLine: false });
    roundTrips(JABREF);
    expect(formatEntry(ADDED, l)).toBe(`@Article{skyrms2010signals,
  title  = {Signals},
  author = {Skyrms, Brian},
  year   = {2010},
  doi    = {10.1093/acprof:oso/9780199580828.001.0001},
}`);
  });

  it('Google Scholar: no space around =, no empty line between entries', () => {
    const l = detectLayout(SCHOLAR);
    expect(pick(l)).toEqual({ indent: '  ', align: 'none', fieldCase: 'lower', typeCase: 'lower', delimiter: '{', bareNumbers: false, trailingComma: false, closing: 'line', closingIndent: '', blankLines: 0, alphabetical: false, oneLine: false });
    expect([l.spaceBefore, l.spaceAfter]).toEqual(['', '']);
    roundTrips(SCHOLAR);
    expect(formatEntry({ type: 'misc', key: 'k', fields: [{ name: 'title', value: 'T' }] }, l)).toBe('@misc{k,\n  title={T}\n}');
  });

  it('by hand: upper case, quotes, bare numbers, = at one column, an indented closing brace, two empty lines', () => {
    const l = detectLayout(HAND);
    expect(pick(l)).toEqual({ indent: '    ', align: 'file', fieldCase: 'upper', typeCase: 'upper', delimiter: '"', bareNumbers: true, trailingComma: true, closing: 'line', closingIndent: '    ', blankLines: 2, alphabetical: false, oneLine: false });
    expect(l.eqOffset).toBe(12);
    roundTrips(HAND);
    expect(formatEntry(ADDED, l)).toBe(`@ARTICLE{skyrms2010signals,
    TITLE       = "Signals",
    AUTHOR      = "Skyrms, Brian",
    YEAR        = 2010,
    DOI         = "10.1093/acprof:oso/9780199580828.001.0001",
    }`);
    // a value quotes cannot hold gets braces
    expect(formatEntry({ type: 'misc', key: 'q', fields: [{ name: 'title', value: 'Say "hi"' }] }, l)).toContain('TITLE       = {Say "hi"},');
    expect(entrySeparator(l)).toBe('\n\n\n');
  });

  it('entries on one line', () => {
    const l = detectLayout(ONE_LINE);
    expect(l.oneLine).toBe(true);
    expect(l.blankLines).toBe(0);
    roundTrips(ONE_LINE);
  });

  it('an empty file: the default', () => {
    expect(detectLayout('')).toEqual(DEFAULT_LAYOUT);
    expect(detectLayout('% only a comment\n')).toEqual(DEFAULT_LAYOUT);
    expect(formatEntry(ADDED, DEFAULT_LAYOUT)).toBe(`@article{skyrms2010signals,
  title  = {Signals},
  author = {Skyrms, Brian},
  year   = {2010},
  doi    = {10.1093/acprof:oso/9780199580828.001.0001},
}`);
    expect(formatEntry({ type: 'misc', key: 'e', fields: [] }, DEFAULT_LAYOUT)).toBe('@misc{e,\n}');
  });

  it('line endings', () => {
    const crlf = BETTER_BIBTEX.replace(/\n/g, '\r\n');
    const l = detectLayout(crlf);
    expect(l.eol).toBe('\r\n');
    expect(formatEntry(ADDED, l)).toContain('{skyrms2010signals,\r\n  title = {Signals},\r\n');
  });

  it('writes raw values as they are', () => {
    const l = detectLayout(HAND);
    expect(formatEntry({ type: 'article', key: 'r', fields: [{ name: 'journal', value: 'pnas', raw: true }, { name: 'note', value: '{A} # " b"', raw: true }] }, l))
      .toBe('@ARTICLE{r,\n    JOURNAL     = pnas,\n    NOTE        = {A} # " b",\n    }');
  });

  it('orders fields, unknown ones last in their own order', () => {
    const l = { ...DEFAULT_LAYOUT, fieldOrder: ['author', 'title', 'year'] };
    expect(orderFields([{ name: 'zeta' }, { name: 'Year' }, { name: 'alpha' }, { name: 'author' }], l).map((f) => f.name)).toEqual(['author', 'Year', 'zeta', 'alpha']);
    expect(orderFields([{ name: 'year' }, { name: 'Author' }, { name: 'doi' }], { ...l, alphabetical: true }).map((f) => f.name)).toEqual(['Author', 'doi', 'year']);
  });
});
