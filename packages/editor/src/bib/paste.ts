/**
 * Entries pasted into a `.bib` file (docs/09 §7, "Bibliography files"): text that reads as one or
 * more complete entries (from Google Scholar, a publisher's page, Zotero, another file) is written
 * in the file's layout before it goes in. Each pasted key is kept unless it is taken (by an entry
 * of the project's `.bib` files, or by one pasted before it) or cannot be a key (empty, a space, a
 * character BibTeX's keys cannot hold); then the entry gets a key made from it (`makeKey`), and
 * the result says so. Text that is not complete entries is not touched here. Pure.
 */

import { keyFieldsOf, makeKey, type KeyPatterns } from './key.ts';
import { entrySeparator, type BibLayout } from './layout.ts';
import { scanBib, stringMacros } from './scan.ts';
import { writeEntry } from './tidy.ts';

export interface RenamedKey {
  /** The key as pasted ('' when there was none). */
  from: string;
  to: string;
  why: 'taken' | 'unusable' | 'empty';
}

export interface PastedEntries {
  /** The entries (and any `@string`, `@preamble`, `@comment` with them) in the layout, separated as the file separates entries. */
  text: string;
  entries: number;
  renamed: RenamedKey[];
  /** The keys the pasted entries have now. */
  keys: string[];
}

const PLACEHOLDER = 'tfPastedKeyNotUsable';
/** An entry's head up to its key's comma: `@type{key,` (types of blocks without keys left out). */
const HEAD = /@[ \t]*([A-Za-z][\w:-]*)[ \t]*([{(])([^,\n{}()=]*),/g;
/** Characters a key cannot hold. */
const BAD_KEY = /[\s,{}()="#%\\~]/;

/** Whether `key` can be a BibTeX key: not empty, and none of the characters BibTeX's keys cannot hold. */
export function usableKey(key: string): boolean {
  return key !== '' && !BAD_KEY.test(key);
}

/**
 * The pasted text in the file's layout, or null when it is not complete entries: one entry at
 * least, nothing BibTeX would read as a mistake, and nothing but `%` lines and blank space
 * between them. `taken`: the keys in use (compared without regard to case); `patterns`: the user's
 * key patterns, for the keys made here.
 */
export function pastedEntries(pasted: string, layout: BibLayout | ((type: string) => BibLayout), taken: Iterable<string>, patterns?: KeyPatterns): PastedEntries | null {
  const layoutOf = typeof layout === 'function' ? layout : (): BibLayout => layout;
  const common = layoutOf('');
  if (!pasted.includes('@')) return null;
  // keys that cannot be read as keys (a space in them, nothing at all) are put aside first, so
  // that the rest reads; they get a key of their own below
  const asPasted: string[] = [];
  const text = pasted.replace(HEAD, (m, type: string, open: string, key: string) => {
    if (/^(string|preamble|comment)$/i.test(type)) return m;
    const k = key.trim();
    if (usableKey(k)) return m;
    asPasted.push(k);
    return `@${type}${open}${PLACEHOLDER}${asPasted.length - 1},`;
  });
  const scan = scanBib(text);
  if (scan.entries.length === 0 || scan.errors.length > 0) return null;
  for (const b of scan.blocks) {
    if (b.kind === 'text' && !text.slice(b.from, b.to).split('\n').every((l) => /^\s*(%.*)?$/.test(l))) return null;
  }
  const macros = stringMacros(scan);
  const inUse = new Set<string>();
  for (const k of taken) inUse.add(k.toLowerCase());
  const renamed: RenamedKey[] = [];
  const keys: string[] = [];
  const parts: string[] = [];
  for (const b of scan.blocks) {
    if (b.kind === 'text') continue;
    if (b.kind !== 'entry') {
      parts.push(text.slice(b.from, b.to).replace(/\r?\n/g, common.eol));
      continue;
    }
    const placeholder = b.key.startsWith(PLACEHOLDER) ? asPasted[Number(b.key.slice(PLACEHOLDER.length))] ?? '' : null;
    let key = b.key;
    if (placeholder !== null || inUse.has(key.toLowerCase())) {
      key = makeKey(keyFieldsOf(b, macros), inUse, patterns);
      renamed.push({ from: placeholder ?? b.key, to: key, why: placeholder === null ? 'taken' : placeholder === '' ? 'empty' : 'unusable' });
    }
    inUse.add(key.toLowerCase());
    keys.push(key);
    const written = writeEntry(b, text, layoutOf(b.type), { key, redelimit: true });
    if (written === null) return null;
    parts.push(written);
  }
  return { text: parts.join(entrySeparator(common)), entries: keys.length, renamed, keys };
}

/** What the notice says of the keys: "Key made for one entry: smith2020signals (smith2020 was taken)." */
export function renamedWords(renamed: readonly RenamedKey[]): string {
  if (renamed.length === 0) return '';
  const why = (r: RenamedKey): string => (r.why === 'taken' ? `${r.from} was taken` : r.why === 'empty' ? 'it had none' : `“${r.from}” cannot be a key`);
  const list = renamed.slice(0, 4).map((r) => `${r.to} (${why(r)})`).join(', ');
  const more = renamed.length > 4 ? `, and ${renamed.length - 4} more` : '';
  return `${renamed.length === 1 ? 'Key made for one entry' : `Keys made for ${renamed.length} entries`}: ${list}${more}.`;
}
