/**
 * The bibliography panel's entries (docs/11 §5b): rows of the packed bibliographies main served
 * (editor/src/assist/bib.ts), made into what <bib-search> lists, and its search. Pure: no DOM.
 *
 * The search is bib-search's: the query is split at blanks, each word is a regular expression
 * (or, when it is not a valid one, the word itself), matched without regard to case, and an
 * entry is shown when every word matches. Accents are optional on both sides ("Godel" finds
 * Gödel), and an entry is matched by its key, every name, year, title and where it appeared.
 */

import { detailsOf, rowOf, searchRowOf, type PackedBib } from '@texforge/editor/bib';

export interface BibItem {
  /** Its place in the list, all files together. */
  index: number;
  key: string;
  /** Every name, given names first; "(ed.)" for editors. */
  names: string;
  year: string;
  title: string;
  /** The entry type, lower case. */
  type: string;
  container: string;
  details: string;
  /** Matched by the search: accents taken off, case kept (the expressions ignore it). */
  searchText: string;
}

/** Types whose title is a whole work, set in italics (an article's or a chapter's is quoted). */
const WHOLE_WORKS = new Set(['book', 'mvbook', 'booklet', 'manual', 'proceedings', 'mvproceedings', 'collection', 'mvcollection', 'reference', 'mvreference', 'periodical']);
/** Types that are part of a book, whose container reads "In …". */
const IN_BOOK = new Set(['incollection', 'inproceedings', 'inbook', 'conference', 'inreference', 'bookinbook', 'suppbook', 'suppcollection']);

export function wholeWork(type: string): boolean {
  return WHOLE_WORKS.has(type);
}

export function inBook(type: string): boolean {
  return IN_BOOK.has(type);
}

/** Accents taken off; case and everything else kept (a regular expression's `\D` stays `\D`). */
export function plain(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** Every entry of the bibliographies, in file order, files in the order given. */
export function itemsOf(bibs: readonly PackedBib[]): BibItem[] {
  const out: BibItem[] = [];
  for (const p of bibs) {
    for (let i = 0; i < p.count; i++) {
      const r = rowOf(p, i);
      const d = detailsOf(p, i);
      out.push({
        index: out.length,
        key: r.key,
        names: d.names || r.authors,
        year: r.year,
        title: r.title,
        type: d.type,
        container: d.container,
        details: d.details,
        searchText: plain(`${r.key} ${d.names} ${r.year} ${r.title} ${d.container} ${d.details} ${searchRowOf(p, i)}`),
      });
    }
  }
  return out;
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A word of the query as a case-blind expression; the word itself when it is not a valid one. */
export function searchRegex(term: string): RegExp {
  const t = plain(term);
  try {
    return new RegExp(t, 'i');
  } catch {
    return new RegExp(escapeRegex(t), 'i');
  }
}

/** The entries every word of the query matches (all of them for an empty query). */
export function filterItems(items: readonly BibItem[], query: string): BibItem[] {
  const terms = query.trim().split(/\s+/).filter((t) => t.length > 0);
  if (terms.length === 0) return [...items];
  const res = terms.map(searchRegex);
  return items.filter((e) => res.every((re) => re.test(e.searchText)));
}
