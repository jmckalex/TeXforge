/**
 * Writing in a `.bib` file, the pure parts (bib/types.ts, template.ts, complete.ts, values.ts,
 * paste.ts, tidy.ts, sort.ts), on made-up files in the styles of BibDesk, Better BibTeX (Zotero),
 * JabRef, Google Scholar and a hand-written file. Round trips: a tidy file stays as it is, and
 * text a command does not touch is never changed.
 */

import { describe, expect, it } from 'vitest';
import { bibPlaceAt, nameOptions, presentFields, typeOptions, valueOptions, type BibPlace } from '../../src/bib/complete.ts';
import { detectLayout, DEFAULT_LAYOUT, type BibLayout } from '../../src/bib/layout.ts';
import { pastedEntries, renamedWords, usableKey } from '../../src/bib/paste.ts';
import { scanBib, type BibBlock } from '../../src/bib/scan.ts';
import { sortEntries, sortedPosition } from '../../src/bib/sort.ts';
import { entryTemplate, newEntryPlace, stringTemplate } from '../../src/bib/template.ts';
import { fileLayout, layoutFor, parseFieldOrder, tidyFile, typeOrders, withFieldOrder, writeEntry } from '../../src/bib/tidy.ts';
import { entryTypes, templateFields, typeFields } from '../../src/bib/types.ts';
import { collectValues, mergeValues } from '../../src/bib/values.ts';
import { generatedBib } from './fixtures.ts';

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

const STYLES: Record<string, string> = { BibDesk: BIBDESK, 'Better BibTeX': BETTER_BIBTEX, JabRef: JABREF, 'Google Scholar': SCHOLAR, 'hand-written': HAND };

/** Apply changes (in file order, not overlapping) to a text. */
function applied(text: string, changes: ReadonlyArray<{ from: number; to: number; insert: string }>): string {
  let out = '';
  let at = 0;
  for (const c of changes) {
    out += text.slice(at, c.from) + c.insert;
    at = c.to;
  }
  return out + text.slice(at);
}

// ---------------------------------------------------------------- types and templates

describe('entry types and their fields', () => {
  it('knows BibTeX’s standard types and their required fields, with either/or groups', () => {
    expect(typeFields('article', 'bibtex')!.required).toEqual([['author'], ['title'], ['journal'], ['year']]);
    expect(typeFields('Book', 'bibtex')!.required[0]).toEqual(['author', 'editor']);
    expect(typeFields('inbook', 'bibtex')!.required).toContainEqual(['chapter', 'pages']);
    expect(typeFields('misc', 'bibtex')!.required).toEqual([]);
    expect(typeFields('online', 'bibtex')).toBeNull();
    expect(entryTypes('bibtex')).not.toContain('online');
  });

  it('knows biblatex’s: date or year, journaltitle or journal, its own types', () => {
    expect(typeFields('article', 'biblatex')!.required).toEqual([['author'], ['title'], ['journaltitle', 'journal'], ['year', 'date']]);
    expect(typeFields('online', 'biblatex')!.required).toContainEqual(['url', 'doi', 'eprint']);
    expect(entryTypes('biblatex')).toEqual(expect.arrayContaining(['online', 'thesis', 'report', 'article']));
    // the optional fields leave out the required ones
    expect(typeFields('article', 'biblatex')!.optional).not.toContain('title');
  });

  it('a template takes, of each group, the field the file uses most', () => {
    expect(templateFields('article', 'biblatex')).toEqual(['author', 'title', 'journaltitle', 'year']);
    expect(templateFields('article', 'biblatex', new Map([['journal', 12], ['date', 3], ['year', 1]]))).toEqual(['author', 'title', 'journal', 'date']);
    expect(templateFields('book', 'bibtex', new Map([['editor', 2]]))).toEqual(['editor', 'title', 'publisher', 'year']);
    // a biblatex type in a file without biblatex: its biblatex fields
    expect(templateFields('online', 'bibtex')).toEqual(['author', 'title', 'year', 'url']);
  });

  it('writes the template in each style’s layout, the key and values empty, with their places', () => {
    for (const [name, text] of Object.entries(STYLES)) {
      const layout = detectLayout(text);
      const t = entryTemplate('article', ['author', 'title', 'journal', 'year'], layout);
      // what a fill would give is a well-formed entry in the file's layout
      const filled = applied(t.text, [{ from: t.key[0], to: t.key[1], insert: 'k' }, ...t.values.map((v) => ({ from: v.range[0], to: v.range[1], insert: 'x' }))]);
      const scan = scanBib(filled);
      expect(scan.errors, name).toEqual([]);
      expect(writeEntry(scan.entries[0]!, filled, { ...layout, bareNumbers: false }), name).toBe(filled);
    }
    const jab = entryTemplate('article', ['author', 'title', 'journal', 'year'], detectLayout(JABREF));
    expect(jab.text).toBe('@Article{,\n  author  = {},\n  journal = {},\n  title   = {},\n  year    = {},\n}');
    expect(jab.text.slice(jab.key[0] - 9, jab.key[0])).toBe('@Article{');
    expect(jab.values.map((v) => v.name)).toEqual(['author', 'journal', 'title', 'year']);
    const hand = entryTemplate('book', ['author', 'title', 'publisher', 'year'], detectLayout(HAND));
    expect(hand.text).toBe('@BOOK{,\n    AUTHOR      = "",\n    TITLE       = "",\n    PUBLISHER   = "",\n    YEAR        = "",\n    }');
    const desk = entryTemplate('misc', ['title', 'author'], detectLayout(BIBDESK));
    expect(desk.text).toBe('@misc{,\n\tauthor = {},\n\ttitle = {}}');
  });

  it('writes @string in the layout', () => {
    const t = stringTemplate(detectLayout(HAND));
    expect(t.text).toBe('@STRING{ = ""}');
    expect(t.text.slice(0, t.name)).toBe('@STRING{');
    expect(t.text.slice(t.value)).toBe('"}');
  });
});

// ---------------------------------------------------------------- completion

/** Where the cursor `|` is in `text`. */
function place(textWithBar: string): { place: BibPlace | null; text: string; pos: number } {
  const pos = textWithBar.indexOf('|');
  const text = textWithBar.slice(0, pos) + textWithBar.slice(pos + 1);
  const scan = scanBib(text);
  const block: BibBlock | null = scan.blocks.find((b) => b.from <= pos && pos <= b.to) ?? null;
  const ls = text.lastIndexOf('\n', pos - 1) + 1;
  let le = text.indexOf('\n', pos);
  if (le < 0) le = text.length;
  return { place: bibPlaceAt(block, pos, text.slice(ls, pos), text.slice(pos, le), (at) => (at < 0 ? '' : text.charAt(at))), text, pos };
}

describe('completion: where the cursor is', () => {
  it('an entry type at a line’s start, outside entries; a template only with nothing after it', () => {
    expect(place('@book{a, title={x}}\n\n@art|\n').place).toMatchObject({ kind: 'type', from: 21, template: true });
    expect(place('@|').place).toMatchObject({ kind: 'type', from: 0, to: 1, template: true });
    expect(place('@art|icle{a, title={x}}').place).toMatchObject({ kind: 'type', from: 0, to: 8, template: false });
    expect(place('@book{a, title={x @|}}').place).toMatchObject({ kind: 'value', field: 'title' });
  });

  it('a field name after a comma or at a line’s start after a value', () => {
    expect(place('@article{k,\n  author = {A},\n  jou|\n}').place).toMatchObject({ kind: 'name', equals: false });
    expect(place('@article{k,\n  author = {A}\n  jou|\n}').place).toMatchObject({ kind: 'name' });
    expect(place('@article{k,\n  jou|rnal = {J},\n}').place).toMatchObject({ kind: 'name', equals: true });
    expect(place('@article{k, jou|}').place).toMatchObject({ kind: 'name' });
    // in the key, or after a value on its line: nothing
    expect(place('@article{k|,\n  author = {A},\n}').place).toBeNull();
    expect(place('@article{k,\n  author = {A} x|\n}').place).toBeNull();
  });

  it('a value: inside braces or quotes, a bare word, or nothing yet after =', () => {
    expect(place('@article{k,\n  author = {Nash, J|},\n}').place).toMatchObject({ kind: 'value', field: 'author', braced: true });
    expect(place('@article{k,\n  journal = "Pro|",\n}').place).toMatchObject({ kind: 'value', field: 'journal', braced: true });
    expect(place('@article{k,\n  month = ja|,\n}').place).toMatchObject({ kind: 'value', field: 'month', braced: false });
    expect(place('@article{k,\n  month = |\n}').place).toMatchObject({ kind: 'value', field: 'month', braced: false, from: 22 });
    expect(place('@article{k,\n  title = {x}|,\n}').place).toBeNull();
  });
});

describe('completion: what is offered', () => {
  const values = mergeValues([collectValues(scanBib(SCHOLAR)), collectValues(scanBib(HAND)), collectValues(scanBib(generatedBib(30, 7)))]);

  it('entry types, with their required fields; biblatex’s only for biblatex', () => {
    const bt = typeOptions('bibtex');
    expect(bt.map((o) => o.label)).toContain('@article');
    expect(bt.find((o) => o.label === '@article')!.detail).toBe('author, title, journal, year');
    expect(bt.find((o) => o.label === '@book')!.detail).toBe('author or editor, title, publisher, year');
    expect(bt.map((o) => o.label)).not.toContain('@online');
    expect(typeOptions('biblatex').map((o) => o.label)).toContain('@online');
    expect(typeOptions('bibtex').at(-1)!.label).toBe('@string');
  });

  it('field names: required first, then optional, then others the file uses; none the entry has', () => {
    const e = scanBib('@article{k,\n  author = {A},\n  x\n}').entries[0]!;
    const opts = nameOptions('article', 'bibtex', presentFields(e, { from: e.fields[1]!.nameFrom, to: e.fields[1]!.nameTo }), new Map([['doi', 4], ['mrnumber', 2]]));
    const req = opts.filter((o) => o.section === 'Required').map((o) => o.label);
    expect(req).toEqual(['title', 'journal', 'year']);
    expect(opts.map((o) => o.label)).not.toContain('author');
    expect(opts.find((o) => o.label === 'volume')!.section).toBe('Optional');
    expect(opts.find((o) => o.label === 'mrnumber')!.section).toBe('In this file');
    // a group with one name present: the others are optional
    const book = scanBib('@book{k, editor = {E}}').entries[0]!;
    const bo = nameOptions('book', 'bibtex', presentFields(book), new Map());
    expect(bo.find((o) => o.label === 'author')).toMatchObject({ section: 'Optional', detail: 'or editor' });
  });

  it('names whole and as written, journals used, months and @string names, keys in crossref', () => {
    const author = place('@article{k,\n  author = {Na|},\n}').place as Extract<BibPlace, { kind: 'value' }>;
    const names = valueOptions(author, values).map((o) => o.label);
    expect(names).toContain('Nash Jr, John F');
    expect(names).toContain('Nash, John F.');
    expect(names).toContain('G{\\"o}del, Kurt');
    const journal = place('@article{k,\n  journal = {|},\n}').place as Extract<BibPlace, { kind: 'value' }>;
    expect(valueOptions(journal, values).map((o) => o.label)).toEqual(expect.arrayContaining(['Proceedings of the national academy of sciences', 'Journal of Examples']));
    const bare = place('@article{k,\n  journal = |\n}').place as Extract<BibPlace, { kind: 'value' }>;
    const bareOpts = valueOptions(bare, values);
    expect(bareOpts.find((o) => o.label === 'Journal of Examples')!.insert).toBe('{Journal of Examples}');
    expect(bareOpts.filter((o) => o.section === '@string').map((o) => o.label)).toEqual(['pnas', 'jgt']);
    const month = place('@article{k,\n  month = |\n}').place as Extract<BibPlace, { kind: 'value' }>;
    expect(valueOptions(month, values).slice(0, 12).map((o) => o.label)).toEqual(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']);
    const monthBraced = place('@article{k,\n  month = {|},\n}').place as Extract<BibPlace, { kind: 'value' }>;
    expect(valueOptions(monthBraced, values)[0]).toMatchObject({ label: 'jan', replacePart: true });
    const crossref = place('@inbook{k,\n  crossref = {|},\n}').place as Extract<BibPlace, { kind: 'value' }>;
    expect(valueOptions(crossref, values).map((o) => o.label)).toEqual(expect.arrayContaining(['nash50', 'lewis1969convention', 'key3']));
  });

  it('collects a large file quickly', () => {
    const big = generatedBib(5000, 3);
    const t0 = performance.now();
    const v = collectValues(scanBib(big));
    expect(v.keys.length).toBe(5000);
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

// ---------------------------------------------------------------- pastes

describe('pasted entries', () => {
  const PASTED = `@article{skyrms2010signals,
  title={Signals: Evolution, learning, and information},
  author={Skyrms, Brian},
  year={2010},
  publisher={Oxford University Press}
}
`;

  it('are written in the file’s layout, delimiters and numbers too, the values’ text kept', () => {
    const hf = fileLayout(HAND);
    const hand = pastedEntries(PASTED, (type) => layoutFor(hf, type), [])!;
    expect(hand.text).toBe('@ARTICLE{skyrms2010signals,\n    AUTHOR      = "Skyrms, Brian",\n    TITLE       = "Signals: Evolution, learning, and information",\n    YEAR        = 2010,\n    PUBLISHER   = "Oxford University Press",\n    }');
    const jf = fileLayout(JABREF);
    const jab = pastedEntries(PASTED, (type) => layoutFor(jf, type), [])!;
    // the file's articles' order; publisher, which they lack, after their fields
    expect(jab.text).toBe('@Article{skyrms2010signals,\n  author    = {Skyrms, Brian},\n  title     = {Signals: Evolution, learning, and information},\n  year      = {2010},\n  publisher = {Oxford University Press},\n}');
    expect(jab.renamed).toEqual([]);
  });

  it('make the keys they need from the user’s patterns', () => {
    const none = pastedEntries(PASTED.replace('skyrms2010signals', ''), DEFAULT_LAYOUT, [], { keyPattern: '%A:%y' })!;
    expect(none.keys).toEqual(['Skyrms:2010']);
    const kept = pastedEntries(PASTED, DEFAULT_LAYOUT, [], { keyPattern: '%A:%y' })!;
    expect(kept.keys).toEqual(['skyrms2010signals']);
  });

  it('keep their keys unless taken or unusable, then make one and say so', () => {
    const taken = pastedEntries(PASTED, DEFAULT_LAYOUT, ['Skyrms2010Signals'])!;
    expect(taken.keys).toEqual(['skyrms2010signalsb']);
    expect(taken.renamed).toEqual([{ from: 'skyrms2010signals', to: 'skyrms2010signalsb', why: 'taken' }]);
    const spaced = pastedEntries(PASTED.replace('skyrms2010signals', 'Skyrms 2010'), DEFAULT_LAYOUT, [])!;
    expect(spaced.keys).toEqual(['skyrms2010signals']);
    expect(spaced.renamed[0]!.why).toBe('unusable');
    const none = pastedEntries(PASTED.replace('skyrms2010signals', ''), DEFAULT_LAYOUT, [])!;
    expect(none.renamed[0]).toMatchObject({ from: '', why: 'empty' });
    // two pasted with the same key: the second gets another
    const twice = pastedEntries(PASTED + '\n' + PASTED, DEFAULT_LAYOUT, [])!;
    expect(twice.keys).toEqual(['skyrms2010signals', 'skyrms2010signalsb']);
    expect(renamedWords(twice.renamed)).toBe('Key made for one entry: skyrms2010signalsb (skyrms2010signals was taken).');
    expect(usableKey('a:b-c_d')).toBe(true);
    expect(usableKey('a b')).toBe(false);
  });

  it('are separated as the file separates entries; @string and comments kept', () => {
    const r = pastedEntries(`% from somewhere\n@string{oup = {Oxford University Press}}\n${PASTED}\n${PASTED.replace('skyrms2010signals', 'other')}`, detectLayout(SCHOLAR), [])!;
    expect(r.entries).toBe(2);
    expect(r.text.startsWith('@string{oup = {Oxford University Press}}\n@article{skyrms2010signals,\n  title={')).toBe(true);
    expect(r.text).toContain('}\n@article{other,');
  });

  it('only complete entries: anything else is the ordinary paste', () => {
    expect(pastedEntries('just some text', DEFAULT_LAYOUT, [])).toBeNull();
    expect(pastedEntries('author = {Nash, John},', DEFAULT_LAYOUT, [])).toBeNull();
    expect(pastedEntries(PASTED.slice(0, -3), DEFAULT_LAYOUT, [])).toBeNull();
    expect(pastedEntries(`See this reference:\n${PASTED}`, DEFAULT_LAYOUT, [])).toBeNull();
    expect(pastedEntries('send to me@example.org', DEFAULT_LAYOUT, [])).toBeNull();
  });
});

// ---------------------------------------------------------------- tidy

describe('Tidy', () => {
  it('a tidy file stays exactly as it is, in every style', () => {
    for (const [name, text] of Object.entries(STYLES)) expect(tidyFile(text).changes, name).toEqual([]);
    // JabRef keeps an order for each type: its articles and books each keep theirs
    expect(typeOrders(scanBib(JABREF)).get('article')).toEqual(['author', 'journal', 'title', 'year', 'number', 'pages', 'volume']);
    expect(layoutFor(fileLayout(JABREF), 'book').fieldOrder.slice(0, 4)).toEqual(['author', 'publisher', 'title', 'year']);
  });

  it('writes untidy entries in the file’s layout, values and comments kept', () => {
    // (more tidy entries than untidy ones, as in any file worth tidying: the layout is learnt from them)
    const more = '\n@Book{Skyrms2010,\n  author    = {Skyrms, Brian},\n  publisher = {Oxford University Press},\n  title     = {Signals},\n  year      = {2010},\n}\n';
    const messy = more + JABREF.replace('  author  = {Nash, John F.},\n  journal = {Proceedings of the National Academy of Sciences},', 'AUTHOR={Nash, John F.},\n% check the journal\n     journal =   "Proceedings of the {National} Academy of Sciences",');
    const r = tidyFile(messy);
    expect(r.changes.length).toBe(1);
    const out = applied(messy, r.changes);
    expect(out).toContain('@Article{Nash1950,\n  author  = {Nash, John F.},\n% check the journal\n  journal = "Proceedings of the {National} Academy of Sciences",\n  title   = {Equilibrium Points in n-Person Games},');
    // everything outside the changed entry is as it was
    expect(out.slice(out.indexOf('@Book{Lewis'))).toBe(JABREF.slice(JABREF.indexOf('@Book')));
    expect(out.startsWith(more)).toBe(true);
  });

  it('puts fields in the setting’s order, then the file’s; leaves an entry with a mistake alone', () => {
    const order = parseFieldOrder('year, title; author  ');
    expect(order).toEqual(['year', 'title', 'author']);
    const r = tidyFile(BETTER_BIBTEX, order);
    const out = applied(BETTER_BIBTEX, r.changes);
    expect(out).toContain('@book{lewisConvention1969,\n  year = {1969},\n  title = {Convention},\n  author = {Lewis, David},\n  publisher = {Harvard University Press},\n  address = {Cambridge, MA}\n}');
    const broken = `${SCHOLAR}@misc{x,\n  title = {a} b,\n}\n`;
    const b = tidyFile(broken);
    expect(b.skipped).toBe(1);
    expect(b.changes).toEqual([]);
    expect(withFieldOrder(DEFAULT_LAYOUT, []).fieldOrder).toBe(DEFAULT_LAYOUT.fieldOrder);
  });

  it('a generated file of 3,000 entries: one pass, quickly, every change inside an entry', () => {
    const text = generatedBib(3000, 11);
    const t0 = performance.now();
    const r = tidyFile(text);
    expect(performance.now() - t0).toBeLessThan(3000);
    const scan = scanBib(text);
    const starts = new Set(scan.entries.map((e) => `${e.from}:${e.to}`));
    for (const c of r.changes) expect(starts.has(`${c.from}:${c.to}`)).toBe(true);
    // tidying again changes nothing
    const once = applied(text, r.changes);
    expect(tidyFile(once).changes).toEqual([]);
    expect(fileLayout(once).layout.indent).toBe('  ');
  });
});

// ---------------------------------------------------------------- sort

describe('Sort Entries', () => {
  const FILE = `% Header comment, stays first.
@string{jgt = {Journal of Made-up Games}}

@article{zed2001,
  author = {Zed, Anna},
  title = {Last},
  year = {2001},
}

% about Able:
@book{able1999,
  author = {Able, Ben},
  title = {First},
  year = {1999},
}

@string{late = {A late abbreviation}}

@misc{mid2005,
  author = {van Mid, Carl},
  title = {Middle},
  year = {2005},
}
@comment{jabref-meta: keep me last;}
`;

  it('by key: comments directly above go with their entry; @string to the top; the tail stays', () => {
    const r = sortEntries(FILE, 'key', detectLayout(FILE));
    expect(r.ok && r.changed).toBe(true);
    if (!r.ok) return;
    const out = FILE.slice(0, r.from) + r.insert + FILE.slice(r.to);
    expect(out.startsWith('% Header comment, stays first.\n@string{jgt = {Journal of Made-up Games}}\n\n@string{late = {A late abbreviation}}\n\n% about Able:\n@book{able1999,')).toBe(true);
    expect(out.indexOf('@misc{mid2005')).toBeLessThan(out.indexOf('@article{zed2001'));
    expect(out.endsWith('@comment{jabref-meta: keep me last;}\n')).toBe(true);
    // every entry's text is unchanged
    for (const e of scanBib(FILE).entries) expect(out).toContain(FILE.slice(e.from, e.to));
    expect(r.moved).toBe(3);
    // the cursor in zed2001's title follows its entry
    const pos = FILE.indexOf('Last');
    expect(out.slice(sortedPosition(pos, r), sortedPosition(pos, r) + 4)).toBe('Last');
  });

  it('by author and year, by year and author; already in order: nothing', () => {
    const layout = detectLayout(FILE);
    const byAuthor = sortEntries(FILE, 'author', layout);
    const byYear = sortEntries(FILE, 'year', layout);
    const keys = (r: typeof byAuthor): string[] => (r.ok ? scanBib(FILE.slice(0, r.from) + r.insert + FILE.slice(r.to)).entries.map((e) => e.key) : []);
    // von first, as BibTeX's styles sort: van Mid under v
    expect(keys(byAuthor)).toEqual(['able1999', 'mid2005', 'zed2001']);
    expect(keys(byYear)).toEqual(['able1999', 'zed2001', 'mid2005']);
    const sorted = FILE.slice(0, byYear.ok ? byYear.from : 0) + (byYear.ok ? byYear.insert + FILE.slice(byYear.to) : '');
    expect(sortEntries(sorted, 'year', layout)).toMatchObject({ ok: true, changed: false });
  });

  it('refuses a file whose entries’ ends are unsure', () => {
    expect(sortEntries('@article{a, title = {x}\n\n@book{b, title={y}}\n', 'key', DEFAULT_LAYOUT)).toMatchObject({ ok: false });
  });

  it('sorts every style without changing an entry’s text', () => {
    for (const [name, text] of Object.entries(STYLES)) {
      const r = sortEntries(text, 'year', detectLayout(text));
      expect(r.ok, name).toBe(true);
      if (!r.ok || !r.changed) continue;
      const out = text.slice(0, r.from) + r.insert + text.slice(r.to);
      for (const e of scanBib(text).entries) expect(out, name).toContain(text.slice(e.from, e.to));
    }
  });

  it('3,000 entries quickly', () => {
    const text = generatedBib(3000, 5);
    const t0 = performance.now();
    const r = sortEntries(text, 'author', detectLayout(text));
    expect(r.ok).toBe(true);
    expect(performance.now() - t0).toBeLessThan(3000);
    if (r.ok && r.changed) expect(scanBib(text.slice(0, r.from) + r.insert + text.slice(r.to)).entries.length).toBe(3000);
  });
});

const _layout: BibLayout = DEFAULT_LAYOUT;
void _layout;

describe('New Entry: where it goes', () => {
  const FILE = `% made-up references

@article{a1,
  title = {One},
}

% about b2
@book{b2,
  title = {Two},
}
`;
  /** The text with `X` written where New Entry puts an entry, the cursor at `pos`. */
  const put = (text: string, pos: number): string => {
    const p = newEntryPlace(text, scanBib(text), pos, detectLayout(text));
    return text.slice(0, p.from) + p.before + 'X' + p.after + text.slice(p.to);
  };
  const afterA1 = FILE.replace('}\n\n% about', '}\n\nX\n\n% about');

  it('after the entry the cursor is in, set apart as the file sets entries apart', () => {
    expect(put(FILE, FILE.indexOf('One'))).toBe(afterA1);
    expect(put(FILE, FILE.indexOf('@article') + 1)).toBe(afterA1);
    // the last entry: at the end, the file's last line end kept
    expect(put(FILE, FILE.indexOf('Two'))).toBe(`${FILE}\nX\n`);
  });

  it('between entries: at the cursor, the blank space there made the file’s separation', () => {
    expect(put(FILE, FILE.indexOf('% about') - 1)).toBe(afterA1);
    expect(put(FILE, FILE.indexOf('@article'))).toBe(FILE.replace('\n\n@article', '\n\nX\n\n@article'));
    expect(put(FILE, FILE.length)).toBe(`${FILE}\nX\n`);
  });

  it('in text between entries: before it when it stands directly above an entry, else after it', () => {
    expect(put(FILE, FILE.indexOf('about b2') + 2)).toBe(afterA1);
    expect(put(FILE, FILE.indexOf('about b2') + 8)).toBe(afterA1);
    expect(put(FILE, 4)).toBe(FILE.replace('references\n\n', 'references\n\nX\n\n'));
  });

  it('an empty file, a file without a last line end, other separations', () => {
    expect(put('', 0)).toBe('X\n');
    expect(put('@misc{m,\n  title = {M},\n}', 5)).toBe('@misc{m,\n  title = {M},\n}\n\nX');
    const tight = '@misc{m1,\n  note = {1},\n}\n@misc{m2,\n  note = {2},\n}\n@misc{m3,\n  note = {3},\n}\n';
    expect(put(tight, 5)).toBe(tight.replace('}\n@misc{m2', '}\nX\n@misc{m2'));
    const crlf = '@misc{m1,\r\n  note = {1},\r\n}\r\n\r\n\r\n@misc{m2,\r\n  note = {2},\r\n}\r\n\r\n\r\n@misc{m3,\r\n  note = {3},\r\n}\r\n';
    expect(put(crlf, 5)).toBe(crlf.replace('}\r\n\r\n\r\n@misc{m2', '}\r\n\r\n\r\nX\r\n\r\n\r\n@misc{m2'));
  });
});
