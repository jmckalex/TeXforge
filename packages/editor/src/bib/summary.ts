/**
 * One line about an entry, for a folded entry and the Outline (docs/09 §7, "Bibliography
 * files"): its key, its authors' surnames ("Lewis", "Skyrms and Smith", "Nash et al."), its year
 * and its title as a person reads it. Pure.
 */

import { cleanTeX, splitNames } from '../assist/bib.ts';
import { surnameOf } from './key.ts';
import { fieldText, scanBib, stringMacros, type BibEntry, type BibScan } from './scan.ts';

export interface EntrySummary {
  key: string;
  /** The type as written, without `@`. */
  type: string;
  authors: string;
  /** Every author's and editor's surname, for searching ("van Fraassen, Nash, Lewis"). */
  people: string;
  year: string;
  title: string;
  /** Where the entry starts and ends in the file. */
  from: number;
  to: number;
}

/** "Lewis", "Skyrms and Smith", "Nash et al.", "van Fraassen"; `others` makes it "et al." too. */
export function shortAuthors(names: readonly string[]): string {
  const fam = names.map((n) => (n.trim().toLowerCase() === 'others' ? 'others' : surnameOf(n)));
  const real = fam.filter((f) => f !== 'others' && f !== '');
  if (real.length === 0) return '';
  if (real.length > 2 || (real.length < fam.length && fam.includes('others'))) return `${real[0]} et al.`;
  return real.join(' and ');
}

/** The year of an entry: four digits of `year`, else of `date`; else `year` as written. */
export function yearOf(entry: Pick<BibEntry, 'fields'>, macros?: ReadonlyMap<string, string>): string {
  const year = fieldText(entry, 'year', macros);
  return /\d{4}/.exec(year)?.[0] ?? /\d{4}/.exec(fieldText(entry, 'date', macros))?.[0] ?? cleanTeX(year);
}

/** The summary of a scanned entry; editors stand in for authors (with "(ed.)" or "(eds.)"). */
export function summarize(entry: BibEntry, macros?: ReadonlyMap<string, string>): EntrySummary {
  const names = splitNames(fieldText(entry, 'author', macros));
  const editors = splitNames(fieldText(entry, 'editor', macros));
  let authors = shortAuthors(names);
  if (!authors) {
    const short = shortAuthors(editors);
    if (short) authors = `${short} (${editors.length > 1 ? 'eds.' : 'ed.'})`;
  }
  const people = [...names, ...editors].filter((n) => n.trim().toLowerCase() !== 'others').map(surnameOf).join(', ');
  return { key: entry.key, type: entry.type, authors, people, year: yearOf(entry, macros), title: cleanTeX(fieldText(entry, 'title', macros)), from: entry.from, to: entry.to };
}

/** Every entry of a scan, summarized (`@string` names expanded). */
export function summaries(scan: BibScan): EntrySummary[] {
  const macros = stringMacros(scan);
  return scan.entries.map((e) => summarize(e, macros));
}

/** The summary of the first entry in a piece of text (a folded range), or null. */
export function summaryOfText(text: string, offset = 0, macros?: ReadonlyMap<string, string>): EntrySummary | null {
  const e = scanBib(text).entries[0];
  if (!e) return null;
  const s = summarize(e, macros);
  return { ...s, from: s.from + offset, to: s.to + offset };
}
