/**
 * Add Entry from DOI or arXiv…, the window's pure part (bib-fetch.ts is the dialog): the
 * citation command a document uses, and the searches that find the keys a new key must not take
 * and an entry already there for the same paper. No DOM.
 */

import type { SearchOptions } from '../../shared/project-search.ts';

/** Citation commands a new citation may copy (not `\nocite`, `\citeauthor` and the like). */
const CITES = /\\(cite|citep|citet|citealp|citealt|parencite|Parencite|textcite|Textcite|autocite|Autocite|footcite|smartcite|Smartcite|supercite|Cite|Citep|Citet)\*?(?=\s*[[{(])/g;
/** How far back the document is read for one. */
const LOOK_BACK = 20_000;

/** The citation command the document last used before `pos` (not in a comment), else `cite`. */
export function citeCommandBefore(text: string, pos: number): string {
  const from = Math.max(0, pos - LOOK_BACK);
  const part = text.slice(from, pos);
  let found = 'cite';
  for (const m of part.matchAll(CITES)) {
    const lineStart = part.lastIndexOf('\n', m.index) + 1;
    if (/(?<!\\)%/.test(part.slice(lineStart, m.index))) continue;
    found = m[1]!;
  }
  return found;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** Entry heads whose key is `base` or `base` with letters after it (`nash1950equilibriumb`), in any case. */
export function keySearch(base: string): SearchOptions {
  return { query: `@\\s*[A-Za-z]+\\s*[{(]\\s*${escape(base)}[A-Za-z]*\\s*,`, regex: true, matchCase: false, wholeWord: false };
}

/** The key in one of `keySearch`'s matches. */
export function keyOfMatch(text: string): string | null {
  return /[{(]\s*([^\s,]+)\s*,$/.exec(text)?.[1] ?? null;
}

/** Any of the IDs (`doi:…`, `arxiv:…` as `fetchedIds` gives them) written anywhere, in any case. */
export function idSearch(ids: Iterable<string>): SearchOptions | null {
  const parts = [...ids].map((k) => k.replace(/^(?:doi|arxiv):/, '')).filter(Boolean);
  if (parts.length === 0) return null;
  return { query: parts.map(escape).join('|'), regex: true, matchCase: false, wholeWord: false };
}

/** A position's line (1-based) and column (1-based). */
export function lineColumn(text: string, pos: number): { line: number; column: number } {
  let line = 1;
  let start = 0;
  for (let i = text.indexOf('\n'); i !== -1 && i < pos; i = text.indexOf('\n', i + 1)) {
    line++;
    start = i + 1;
  }
  return { line, column: pos - start + 1 };
}
