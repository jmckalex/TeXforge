/**
 * Entry types and their fields (docs/09 §7, "Bibliography files"): what each type requires and
 * allows, in BibTeX's standard styles (Patashnik's *BibTeXing*) and in biblatex (its manual,
 * §2.1 and §2.2), for templates and completion. A required field may be one of several
 * (`author` or `editor`, `year` or `date`): a group. Pure.
 */

/** Which fields a type takes. `required`: groups, each satisfied by any one of its names. */
export interface TypeFields {
  required: ReadonlyArray<readonly string[]>;
  optional: readonly string[];
}

export type Dialect = 'bibtex' | 'biblatex';

const g = (...names: string[]): readonly string[] => names;

// ---------------------------------------------------------------- BibTeX's standard types

const BT_COMMON = ['doi', 'url', 'isbn', 'issn', 'crossref', 'key', 'keywords', 'abstract'];

const BIBTEX: Record<string, TypeFields> = {
  article: { required: [g('author'), g('title'), g('journal'), g('year')], optional: ['volume', 'number', 'pages', 'month', 'note'] },
  book: { required: [g('author', 'editor'), g('title'), g('publisher'), g('year')], optional: ['volume', 'number', 'series', 'address', 'edition', 'month', 'note'] },
  booklet: { required: [g('title')], optional: ['author', 'howpublished', 'address', 'month', 'year', 'note'] },
  inbook: { required: [g('author', 'editor'), g('title'), g('chapter', 'pages'), g('publisher'), g('year')], optional: ['volume', 'number', 'series', 'type', 'address', 'edition', 'month', 'note'] },
  incollection: { required: [g('author'), g('title'), g('booktitle'), g('publisher'), g('year')], optional: ['editor', 'volume', 'number', 'series', 'type', 'chapter', 'pages', 'address', 'edition', 'month', 'note'] },
  inproceedings: { required: [g('author'), g('title'), g('booktitle'), g('year')], optional: ['editor', 'volume', 'number', 'series', 'pages', 'address', 'month', 'organization', 'publisher', 'note'] },
  manual: { required: [g('title')], optional: ['author', 'organization', 'address', 'edition', 'month', 'year', 'note'] },
  mastersthesis: { required: [g('author'), g('title'), g('school'), g('year')], optional: ['type', 'address', 'month', 'note'] },
  misc: { required: [], optional: ['author', 'title', 'howpublished', 'month', 'year', 'note'] },
  phdthesis: { required: [g('author'), g('title'), g('school'), g('year')], optional: ['type', 'address', 'month', 'note'] },
  proceedings: { required: [g('title'), g('year')], optional: ['editor', 'volume', 'number', 'series', 'address', 'month', 'organization', 'publisher', 'note'] },
  techreport: { required: [g('author'), g('title'), g('institution'), g('year')], optional: ['type', 'number', 'address', 'month', 'note'] },
  unpublished: { required: [g('author'), g('title'), g('note')], optional: ['month', 'year'] },
};
// BibTeX's own synonym
BIBTEX['conference'] = BIBTEX['inproceedings']!;

// ---------------------------------------------------------------- biblatex

const DATE = g('year', 'date');
const BL_COMMON = ['note', 'addendum', 'pubstate', 'language', 'doi', 'eprint', 'eprinttype', 'eprintclass', 'url', 'urldate', 'keywords', 'abstract', 'crossref', 'xref', 'related', 'ids', 'shorthand', 'sortkey', 'options'];
const TITLES = ['subtitle', 'titleaddon'];
const PEOPLE = ['editor', 'editora', 'editorb', 'editorc', 'translator', 'annotator', 'commentator', 'introduction', 'foreword', 'afterword'];
const BOOKISH = ['maintitle', 'mainsubtitle', 'maintitleaddon', 'volume', 'part', 'edition', 'volumes', 'series', 'number', 'publisher', 'location', 'isbn', 'eid', 'chapter', 'pages', 'pagetotal', 'month'];
const IN_BOOK = ['bookauthor', ...PEOPLE, 'booksubtitle', 'booktitleaddon', ...BOOKISH];

const BIBLATEX: Record<string, TypeFields> = {
  article: { required: [g('author'), g('title'), g('journaltitle', 'journal'), DATE], optional: [...PEOPLE.filter((p) => p !== 'introduction' && p !== 'foreword' && p !== 'afterword'), ...TITLES, 'journalsubtitle', 'issuetitle', 'issuesubtitle', 'issue', 'series', 'volume', 'number', 'eid', 'month', 'pages', 'version', 'issn'] },
  book: { required: [g('author'), g('title'), DATE], optional: [...PEOPLE, ...TITLES, ...BOOKISH] },
  mvbook: { required: [g('author'), g('title'), DATE], optional: [...PEOPLE, ...TITLES, 'edition', 'volumes', 'series', 'number', 'publisher', 'location', 'isbn', 'pagetotal', 'month'] },
  inbook: { required: [g('author'), g('title'), g('booktitle'), DATE], optional: [...TITLES, ...IN_BOOK] },
  booklet: { required: [g('author', 'editor'), g('title'), DATE], optional: [...TITLES, 'howpublished', 'type', 'location', 'chapter', 'pages', 'pagetotal', 'month'] },
  collection: { required: [g('editor'), g('title'), DATE], optional: [...PEOPLE.filter((p) => p !== 'editor'), ...TITLES, ...BOOKISH] },
  mvcollection: { required: [g('editor'), g('title'), DATE], optional: [...PEOPLE.filter((p) => p !== 'editor'), ...TITLES, 'edition', 'volumes', 'series', 'number', 'publisher', 'location', 'isbn', 'pagetotal', 'month'] },
  incollection: { required: [g('author'), g('title'), g('booktitle'), DATE], optional: [...TITLES, ...IN_BOOK] },
  dataset: { required: [g('author', 'editor'), g('title'), DATE], optional: [...TITLES, 'edition', 'type', 'series', 'number', 'version', 'organization', 'publisher', 'location', 'month'] },
  manual: { required: [g('author', 'editor'), g('title'), DATE], optional: [...TITLES, 'edition', 'type', 'series', 'number', 'version', 'organization', 'publisher', 'location', 'isbn', 'chapter', 'pages', 'pagetotal', 'month'] },
  misc: { required: [g('author', 'editor'), g('title'), DATE], optional: [...TITLES, 'howpublished', 'type', 'version', 'organization', 'location', 'month'] },
  online: { required: [g('author', 'editor'), g('title'), DATE, g('url', 'doi', 'eprint')], optional: [...TITLES, 'version', 'organization', 'month'] },
  patent: { required: [g('author'), g('title'), g('number'), DATE], optional: ['holder', ...TITLES, 'type', 'version', 'location', 'month'] },
  periodical: { required: [g('editor'), g('title'), DATE], optional: ['editora', 'editorb', 'editorc', ...TITLES, 'issuetitle', 'issuesubtitle', 'issue', 'series', 'volume', 'number', 'month', 'issn'] },
  proceedings: { required: [g('title'), DATE], optional: ['editor', ...TITLES, 'eventtitle', 'eventdate', 'venue', ...BOOKISH, 'organization'] },
  mvproceedings: { required: [g('title'), DATE], optional: ['editor', ...TITLES, 'eventtitle', 'eventdate', 'venue', 'volumes', 'series', 'number', 'organization', 'publisher', 'location', 'isbn', 'pagetotal', 'month'] },
  inproceedings: { required: [g('author'), g('title'), g('booktitle'), DATE], optional: ['editor', ...TITLES, 'booksubtitle', 'booktitleaddon', 'eventtitle', 'eventdate', 'venue', ...BOOKISH, 'organization'] },
  reference: { required: [g('editor'), g('title'), DATE], optional: [...PEOPLE.filter((p) => p !== 'editor'), ...TITLES, ...BOOKISH] },
  inreference: { required: [g('author'), g('title'), g('booktitle'), DATE], optional: [...TITLES, ...IN_BOOK] },
  report: { required: [g('author'), g('title'), g('type'), g('institution'), DATE], optional: [...TITLES, 'number', 'version', 'location', 'month', 'isrn', 'chapter', 'pages', 'pagetotal'] },
  software: { required: [g('author', 'editor'), g('title'), DATE], optional: [...TITLES, 'version', 'organization', 'location', 'month'] },
  thesis: { required: [g('author'), g('title'), g('type'), g('institution'), DATE], optional: [...TITLES, 'location', 'month', 'isbn', 'chapter', 'pages', 'pagetotal'] },
  unpublished: { required: [g('author'), g('title'), DATE], optional: [...TITLES, 'type', 'eventtitle', 'eventdate', 'venue', 'howpublished', 'location', 'month'] },
  set: { required: [g('entryset')], optional: [] },
  xdata: { required: [], optional: [] },
};
BIBLATEX['bookinbook'] = BIBLATEX['inbook']!;
BIBLATEX['suppbook'] = BIBLATEX['inbook']!;
BIBLATEX['suppcollection'] = BIBLATEX['incollection']!;
BIBLATEX['suppperiodical'] = BIBLATEX['article']!;
BIBLATEX['mvreference'] = BIBLATEX['mvcollection']!;
// biblatex's aliases of BibTeX's types; `school` and `address` are its aliases of `institution` and `location`
BIBLATEX['conference'] = BIBLATEX['inproceedings']!;
BIBLATEX['electronic'] = BIBLATEX['online']!;
BIBLATEX['www'] = BIBLATEX['online']!;
const THESIS_ALIAS: TypeFields = { required: [g('author'), g('title'), g('institution', 'school'), DATE], optional: ['type', ...TITLES, 'location', 'address', 'month', 'isbn', 'chapter', 'pages', 'pagetotal'] };
BIBLATEX['mastersthesis'] = THESIS_ALIAS;
BIBLATEX['phdthesis'] = THESIS_ALIAS;
BIBLATEX['techreport'] = { required: [g('author'), g('title'), g('institution'), DATE], optional: ['type', ...TITLES, 'number', 'version', 'location', 'address', 'month', 'isrn', 'chapter', 'pages', 'pagetotal'] };

/** BibTeX's types, in the order the completion list offers them (most used first). */
export const BIBTEX_TYPES: readonly string[] = ['article', 'book', 'incollection', 'inproceedings', 'inbook', 'phdthesis', 'mastersthesis', 'techreport', 'misc', 'unpublished', 'proceedings', 'booklet', 'manual', 'conference'];

/**
 * Edit → BibTeX → New Entry's types, in its order: the common ones, one list for BibTeX and
 * biblatex (a template takes the fields of the project's dialect; `online` is biblatex's, and a
 * BibTeX file gets biblatex's fields for it).
 */
export const NEW_ENTRY_TYPES: readonly string[] = ['article', 'book', 'incollection', 'inproceedings', 'inbook', 'phdthesis', 'mastersthesis', 'techreport', 'misc', 'unpublished', 'proceedings', 'online'];

/** biblatex's types besides BibTeX's (which it takes too, some as aliases). */
export const BIBLATEX_TYPES: readonly string[] = [
  'online', 'thesis', 'report', 'collection', 'reference', 'inreference', 'periodical', 'patent', 'dataset', 'software', 'mvbook', 'mvcollection',
  'mvproceedings', 'mvreference', 'bookinbook', 'suppbook', 'suppcollection', 'suppperiodical', 'set', 'xdata', 'electronic', 'www',
];

/** The types a file of this dialect may use, in the completion list's order. */
export function entryTypes(dialect: Dialect): readonly string[] {
  return dialect === 'biblatex' ? [...BIBTEX_TYPES, ...BIBLATEX_TYPES] : BIBTEX_TYPES;
}

/** A type's fields in a dialect (any case), or null for a type it does not know. */
export function typeFields(type: string, dialect: Dialect): TypeFields | null {
  const t = type.toLowerCase();
  const own = dialect === 'biblatex' ? BIBLATEX[t] : BIBTEX[t];
  if (!own) return null;
  const common = dialect === 'biblatex' ? BL_COMMON : BT_COMMON;
  const req = new Set(own.required.flat());
  const optional = [...new Set([...own.optional, ...common])].filter((f) => !req.has(f));
  return { required: own.required, optional };
}

/** `author or editor`, for the completion list's detail. */
export function groupWords(group: readonly string[]): string {
  return group.length <= 1 ? (group[0] ?? '') : `${group.slice(0, -1).join(', ')} or ${group[group.length - 1]}`;
}

/**
 * Of a required group, the field to write: the one the file uses most (`counts`, field names in
 * lower case), else the first. So a biblatex file that writes `journal` and `year` gets those.
 */
export function pickOf(group: readonly string[], counts?: ReadonlyMap<string, number>): string {
  let best = group[0]!;
  let n = 0;
  for (const f of group) {
    const c = counts?.get(f) ?? 0;
    if (c > n) {
      best = f;
      n = c;
    }
  }
  return best;
}

/** The fields a type's template has: one of each required group, in the group's order. */
export function templateFields(type: string, dialect: Dialect, counts?: ReadonlyMap<string, number>): string[] {
  const t = typeFields(type, dialect) ?? typeFields(type, dialect === 'biblatex' ? 'bibtex' : 'biblatex');
  return t ? t.required.map((grp) => pickOf(grp, counts)) : [];
}

/** Whether a type is one of the dialect's (or the other's). */
export function knownType(type: string): boolean {
  const t = type.toLowerCase();
  return t in BIBTEX || t in BIBLATEX;
}
