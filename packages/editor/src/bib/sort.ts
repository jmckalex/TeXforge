/**
 * Sort Entries (docs/09 §7, "Bibliography files"): a file's entries put in order of their keys,
 * of first author then year, or of year then first author. Each entry moves whole, with the `%`
 * lines and other blocks between it and the entry before (so a comment directly above an entry
 * goes with it); `@string` and `@preamble` found among the entries go to the top of them, before
 * any use; what comes before the first entry (and its comment) and after the last stays where it
 * is. Entries are separated as the file separates them (its usual empty lines). The entries' own
 * text is not changed. Pure.
 */

import { cleanTeX, splitNames } from '../assist/bib.ts';
import { asciiFold, surnameOf } from './key.ts';
import { entrySeparator, type BibLayout } from './layout.ts';
import { fieldText, scanBib, stringMacros, type BibBlock, type BibEntry, type BibScan } from './scan.ts';

export type SortBy = 'key' | 'author' | 'year';

/** Mistakes that leave an entry's end unsure: sorting would move the wrong text. */
const UNSURE = new Set(['unclosed-entry', 'unbalanced-brace', 'unterminated-quote', 'bad-entry']);

export interface SortMove {
  /** The block's range in the old text. */
  from: number;
  to: number;
  /** Where it starts in the new text. */
  at: number;
}

export type SortResult =
  | { ok: false; reason: string }
  | {
      ok: true;
      /** False when the entries are in order already. */
      changed: boolean;
      /** The change, as the smallest range of the old text replaced. */
      from: number;
      to: number;
      insert: string;
      /** Entries now in another place. */
      moved: number;
      entries: number;
      /** The moved stretches, for a cursor to follow its entry. */
      moves: SortMove[];
    };

interface Unit {
  /** From the first block that travels with the entry. */
  from: number;
  to: number;
  entry: BibEntry;
  index: number;
}

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

/** The first author's (else editor's) surname, for sorting: its von part first, as BibTeX's styles sort, without accents or TeX. */
function authorKey(e: BibEntry, macros: ReadonlyMap<string, string>): string {
  const names = splitNames(fieldText(e, 'author', macros) || fieldText(e, 'editor', macros));
  if (names.length === 0) return '';
  return asciiFold(surnameOf(names[0]!)).replace(/[^a-z0-9 ]/g, '').trim();
}

function yearKey(e: BibEntry, macros: ReadonlyMap<string, string>): number {
  const m = /\d{4}/.exec(fieldText(e, 'year', macros)) ?? /\d{4}/.exec(fieldText(e, 'date', macros));
  return m ? Number(m[0]) : Number.POSITIVE_INFINITY;
}

const titleKey = (e: BibEntry, macros: ReadonlyMap<string, string>): string => cleanTeX(fieldText(e, 'title', macros));

/** Compare two entries for `by`: ties broken by the other fields, then by key. */
export function compareEntries(by: SortBy, macros: ReadonlyMap<string, string> = new Map()): (a: BibEntry, b: BibEntry) => number {
  const memo = new Map<BibEntry, { author: string; year: number; title: string }>();
  const of = (e: BibEntry): { author: string; year: number; title: string } => {
    let v = memo.get(e);
    if (!v) memo.set(e, (v = { author: authorKey(e, macros), year: yearKey(e, macros), title: titleKey(e, macros) }));
    return v;
  };
  const byKey = (a: BibEntry, b: BibEntry): number => collator.compare(a.key, b.key);
  const byAuthor = (a: BibEntry, b: BibEntry): number => {
    const x = of(a).author;
    const y = of(b).author;
    // an entry with no author or editor goes after those with one
    if (x === '' || y === '') return x === y ? 0 : x === '' ? 1 : -1;
    return collator.compare(x, y);
  };
  const byYear = (a: BibEntry, b: BibEntry): number => {
    const x = of(a).year;
    const y = of(b).year;
    return x === y ? 0 : x < y ? -1 : 1;
  };
  const byTitle = (a: BibEntry, b: BibEntry): number => collator.compare(of(a).title, of(b).title);
  if (by === 'key') return (a, b) => byKey(a, b);
  if (by === 'author') return (a, b) => byAuthor(a, b) || byYear(a, b) || byTitle(a, b) || byKey(a, b);
  return (a, b) => byYear(a, b) || byAuthor(a, b) || byTitle(a, b) || byKey(a, b);
}

/** The file's entries in order of `by` (one change), or why not. */
export function sortEntries(text: string, by: SortBy, layout: BibLayout, scan: BibScan = scanBib(text)): SortResult {
  const unsure = scan.errors.find((e) => UNSURE.has(e.code));
  if (unsure) return { ok: false, reason: `the file has a mistake that leaves an entry’s end unsure (${unsure.message}); fix it first` };
  const blocks = scan.blocks;
  const firstEntry = blocks.findIndex((b) => b.kind === 'entry');
  if (firstEntry < 0) return { ok: true, changed: false, from: 0, to: 0, insert: '', moved: 0, entries: 0, moves: [] };
  let lastEntry = blocks.length - 1;
  while (blocks[lastEntry]!.kind !== 'entry') lastEntry--;

  // the first entry's unit starts at a comment directly above it (no empty line between)
  const directlyAbove = (b: BibBlock, next: BibBlock): boolean => (b.kind === 'text' || b.kind === 'comment') && !/\n[ \t]*\r?\n/.test(text.slice(b.to, next.from));
  let regionFrom = blocks[firstEntry]!.from;
  if (firstEntry > 0 && directlyAbove(blocks[firstEntry - 1]!, blocks[firstEntry]!)) regionFrom = blocks[firstEntry - 1]!.from;
  const regionTo = blocks[lastEntry]!.to;

  const hoisted: BibBlock[] = [];
  const units: Unit[] = [];
  let start = -1;
  for (let i = firstEntry; i <= lastEntry; i++) {
    const b = blocks[i]!;
    if (b.kind === 'string' || b.kind === 'preamble') {
      hoisted.push(b);
      continue;
    }
    if (start < 0) start = i === firstEntry ? regionFrom : b.from;
    if (b.kind === 'entry') {
      units.push({ from: start, to: b.to, entry: b, index: units.length });
      start = -1;
    }
  }
  // one comparator for the whole sort (its memo of each entry's author, year and title)
  const cmp = compareEntries(by, stringMacros(scan));
  const sorted = [...units].sort((a, b) => cmp(a.entry, b.entry) || a.index - b.index);
  const moved = sorted.filter((u, i) => u.index !== i).length;
  if (moved === 0) return { ok: true, changed: false, from: 0, to: 0, insert: '', moved: 0, entries: units.length, moves: [] };

  const sep = entrySeparator(layout);
  const pieces: Array<{ from: number; to: number }> = [...hoisted.map((b) => ({ from: b.from, to: b.to })), ...sorted.map((u) => ({ from: u.from, to: u.to }))];
  let region = '';
  const moves: SortMove[] = [];
  for (const p of pieces) {
    if (region !== '') region += sep;
    moves.push({ from: p.from, to: p.to, at: regionFrom + region.length });
    region += text.slice(p.from, p.to);
  }
  const old = text.slice(regionFrom, regionTo);
  // the smallest change: what differs between the old and new region
  let a = 0;
  while (a < old.length && a < region.length && old.charCodeAt(a) === region.charCodeAt(a)) a++;
  let z = 0;
  while (z < old.length - a && z < region.length - a && old.charCodeAt(old.length - 1 - z) === region.charCodeAt(region.length - 1 - z)) z++;
  return {
    ok: true,
    changed: true,
    from: regionFrom + a,
    to: regionTo - z,
    insert: region.slice(a, region.length - z),
    moved,
    entries: units.length,
    moves,
  };
}

/** Where a position of the old text is in the sorted text (inside a moved stretch: the same place in it; elsewhere: mapped by the change). */
export function sortedPosition(pos: number, r: Extract<SortResult, { ok: true }>): number {
  for (const m of r.moves) if (pos >= m.from && pos <= m.to) return m.at + (pos - m.from);
  if (pos <= r.from) return pos;
  if (pos >= r.to) return pos + r.insert.length - (r.to - r.from);
  return r.from;
}
