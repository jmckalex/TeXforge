/**
 * The Outline of a `.bib` file (docs/11 §5): the open file's entries, each its key, year, short
 * authors and title; a filter box; sorting by file order, key, author or year; a click puts the
 * cursor on the entry's key (unfolding it if it is folded). The rows are drawn only where they
 * are on screen, so a file of thousands of entries costs a few dozen rows. The entry the
 * cursor is in is marked. The side bar shows this instead of the document's headings while a
 * `.bib` file is on screen (sidebar.ts `setBibOutline`).
 */

import { h } from './dom.ts';
import { rowAtLine, shownRows, type BibOutlineRow, type BibSort } from './bib-outline-order.ts';
import './bib-outline.css';

const ROW_HEIGHT = 36;
const OVERSCAN = 6;

const SORTS: Array<[BibSort, string]> = [['file', 'File order'], ['key', 'Key'], ['author', 'Author'], ['year', 'Year']];

export class BibOutlineView {
  readonly element: HTMLElement;
  readonly #jump: (row: BibOutlineRow) => void;
  readonly #filter: HTMLInputElement;
  readonly #sort: HTMLSelectElement;
  readonly #count: HTMLElement;
  readonly #list: HTMLElement;
  readonly #spacer: HTMLElement;
  #rows: BibOutlineRow[] = [];
  #shown: number[] = [];
  /** The row (index in `#rows`) the cursor is in, or -1. */
  #current = -1;
  #drawn = '';

  constructor(jump: (row: BibOutlineRow) => void) {
    this.#jump = jump;
    this.#filter = h('input', { type: 'search', class: 'bo-filter', placeholder: 'Filter entries', 'aria-label': 'Filter entries', spellcheck: 'false', 'data-testid': 'bib-outline-filter' });
    this.#filter.addEventListener('input', () => this.#refresh());
    this.#sort = h('select', { class: 'bo-sort', 'aria-label': 'Sort entries by', 'data-testid': 'bib-outline-sort' });
    for (const [value, label] of SORTS) this.#sort.append(h('option', { value }, label));
    this.#sort.addEventListener('change', () => this.#refresh());
    this.#count = h('span', { class: 'bo-count', 'data-testid': 'bib-outline-count' });
    this.#spacer = h('div', { class: 'bo-spacer' });
    this.#list = h('div', { class: 'bo-list', role: 'list', 'data-testid': 'bib-outline-list' }, this.#spacer);
    this.#list.addEventListener('scroll', () => this.#draw(), { passive: true });
    this.element = h(
      'div',
      { class: 'bo', 'data-testid': 'bib-outline' },
      h('div', { class: 'bo-head' }, this.#filter, h('div', { class: 'bo-row-tools' }, h('label', { class: 'bo-sort-label' }, 'Sort ', this.#sort), this.#count)),
      this.#list,
    );
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.#draw()).observe(this.#list);
  }

  /** The file's entries, in file order (drawn again only where they changed). */
  set(rows: BibOutlineRow[]): void {
    this.#rows = rows;
    this.#refresh(false);
  }

  /** The cursor is on this line (1-based): its entry is marked, and brought into view. */
  setCurrentLine(line: number): void {
    const i = rowAtLine(this.#rows, line);
    if (i === this.#current) return;
    this.#current = i;
    this.#drawn = '';
    const at = this.#shown.indexOf(i);
    if (at >= 0 && this.element.offsetParent !== null) {
      const top = at * ROW_HEIGHT;
      const view = this.#list;
      if (top < view.scrollTop) view.scrollTop = top;
      else if (top + ROW_HEIGHT > view.scrollTop + view.clientHeight) view.scrollTop = top + ROW_HEIGHT - view.clientHeight;
    }
    this.#draw();
  }

  get sort(): BibSort {
    return this.#sort.value as BibSort;
  }

  #refresh(toTop = true): void {
    this.#shown = shownRows(this.#rows, this.#filter.value, this.#sort.value as BibSort);
    const n = this.#rows.length;
    this.#count.textContent = this.#shown.length === n ? `${n.toLocaleString()} ${n === 1 ? 'entry' : 'entries'}` : `${this.#shown.length.toLocaleString()} of ${n.toLocaleString()}`;
    this.#spacer.style.height = `${this.#shown.length * ROW_HEIGHT}px`;
    if (toTop) this.#list.scrollTop = 0;
    this.#drawn = '';
    this.#draw();
  }

  /** The rows on screen, and a few either side. */
  #draw(): void {
    const view = this.#list;
    const height = view.clientHeight || 600;
    const first = Math.max(0, Math.floor(view.scrollTop / ROW_HEIGHT) - OVERSCAN);
    const last = Math.min(this.#shown.length, Math.ceil((view.scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
    const sig = `${first}:${last}:${this.#shown.length}:${this.#current}:${this.#rows.length}`;
    if (sig === this.#drawn) return;
    this.#drawn = sig;
    const rows: HTMLElement[] = [];
    for (let k = first; k < last; k++) {
      const i = this.#shown[k]!;
      const r = this.#rows[i]!;
      const sub = [r.authors, r.title].filter(Boolean).join(' · ');
      const el = h(
        'button',
        {
          type: 'button', class: `bo-entry${i === this.#current ? ' current' : ''}`, role: 'listitem', 'data-testid': 'bib-outline-entry', 'data-key': r.key,
          title: `@${r.type}{${r.key}} — line ${r.line}`, onclick: () => this.#jump(r),
        },
        h(
          'span',
          { class: 'bo-line1' },
          h('span', { class: 'bo-key' }, r.key || '(no key)'),
          r.cited ? h('span', { class: 'bo-cited', title: 'Cited in the document', 'aria-label': 'cited', 'data-testid': 'bib-outline-cited' }, '●') : null,
          h('span', { class: 'bo-year' }, r.year),
        ),
        h('span', { class: 'bo-line2' }, sub || '\u00a0'),
      );
      el.style.top = `${k * ROW_HEIGHT}px`;
      if (i === this.#current) el.setAttribute('aria-current', 'true');
      rows.push(el);
    }
    this.#spacer.replaceChildren(...rows);
  }
}
