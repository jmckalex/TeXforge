/**
 * The Outline of a `.bib` file (renderer/bib-outline.ts): its rows filtered and sorted, and the
 * entry the cursor is in. No DOM.
 */

/** An entry as the Outline shows it (the editor pane's `bibOutline`). */
export interface BibOutlineRow {
  key: string;
  type: string;
  /** "Lewis", "Skyrms and Smith", "Nash et al." */
  authors: string;
  /** Every author's and editor's surname: the filter searches them too. */
  people: string;
  year: string;
  title: string;
  /** The entry's first line and the key's column there (1-based). */
  line: number;
  column: number;
  /** The entry's last line. */
  endLine: number;
  /** The document cites it (the "cited here" marks). */
  cited?: boolean;
}

export type BibSort = 'file' | 'key' | 'author' | 'year';

/** Lower case, accents taken off. */
function fold(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/**
 * The indices of the rows to show, in order: those matching every word of `filter` in their
 * key, authors (any of them), year, title or type (accents and case ignored), sorted by `sort`
 * (file order breaking ties; rows without the value sorted on go last).
 */
export function shownRows(rows: readonly BibOutlineRow[], filter: string, sort: BibSort): number[] {
  const words = fold(filter).split(/\s+/).filter(Boolean);
  const out: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (words.length === 0) {
      out.push(i);
      continue;
    }
    const r = rows[i]!;
    const hay = fold(`${r.key} ${r.authors} ${r.people} ${r.year} ${r.title} ${r.type}`);
    if (words.every((w) => hay.includes(w))) out.push(i);
  }
  if (sort === 'file') return out;
  const value = (r: BibOutlineRow): string => (sort === 'key' ? r.key : sort === 'author' ? r.authors : r.year);
  return out.sort((a, b) => {
    const ra = rows[a]!;
    const rb = rows[b]!;
    const va = value(ra);
    const vb = value(rb);
    if (!va !== !vb) return va ? -1 : 1;
    return collator.compare(va, vb) || (sort === 'author' ? collator.compare(ra.year, rb.year) : sort === 'year' ? collator.compare(ra.authors, rb.authors) : 0) || a - b;
  });
}

/** The row whose lines hold `line`, or -1 (rows in file order). */
export function rowAtLine(rows: readonly BibOutlineRow[], line: number): number {
  let lo = 0;
  let hi = rows.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = rows[mid]!;
    if (r.endLine < line) lo = mid + 1;
    else if (r.line > line) hi = mid - 1;
    else return mid;
  }
  return -1;
}
