/**
 * A list to choose from, in the command palette's form (docs/18 §5): Snippets Here… (each
 * snippet with what it gives), Why Didn't It Expand? (each candidate with its reasons), and a
 * script's `tf.choose`. Typing filters (fuzzy, as the palette); the row's preview shows below;
 * Return chooses, Escape closes and gives the focus back.
 */

import { fuzzyScore } from '../command-palette.ts';
import { h } from '../dom.ts';
import { deepActive } from '../popover.ts';

export interface PickItem {
  label: string;
  /** Beside the label, quieter (a description). */
  detail?: string;
  /** At the row's end (where it comes from). */
  aside?: string;
  /** Under the list while the row is active (a body, reasons). */
  preview?: string;
  /** Shown but not chosen (a candidate that would not expand). */
  muted?: boolean;
}

export class ListPicker {
  readonly element: HTMLElement;
  readonly #title: HTMLElement;
  readonly #input: HTMLInputElement;
  readonly #list: HTMLElement;
  readonly #preview: HTMLElement;
  readonly #note: HTMLElement;
  #items: PickItem[] = [];
  #shown: number[] = [];
  #active = 0;
  #resolve: ((i: number | null) => void) | null = null;
  #returnFocus: HTMLElement | null = null;

  constructor() {
    this.#title = h('div', { class: 'sp-title' });
    this.#input = h('input', { class: 'cp-input', type: 'text', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Filter', 'data-testid': 'picker-input' });
    this.#note = h('div', { class: 'sp-note', hidden: true });
    this.#list = h('ul', { class: 'cp-list', role: 'listbox', 'data-testid': 'picker-list' });
    this.#preview = h('pre', { class: 'sp-preview', 'data-testid': 'picker-preview' });
    const box = h('div', { class: 'cp-box sp-box', role: 'dialog', 'aria-modal': 'true', 'data-testid': 'picker-box' }, this.#title, this.#input, this.#note, this.#list, this.#preview);
    this.element = h('div', { class: 'cp-overlay', hidden: true, 'data-testid': 'picker' }, box);
    this.element.addEventListener('pointerdown', (e) => {
      if (e.target === this.element) this.#close(null);
    });
    this.#input.addEventListener('input', () => this.#filter());
    this.#input.addEventListener('keydown', (e) => this.#key(e));
  }

  get open(): boolean {
    return !this.element.hidden;
  }

  /** Show the items; the index chosen, or null. */
  pick(title: string, items: readonly PickItem[], o: { placeholder?: string; note?: string } = {}): Promise<number | null> {
    this.#close(null);
    this.#returnFocus = deepActive();
    this.#items = [...items];
    this.#title.textContent = title;
    this.#input.value = '';
    this.#input.placeholder = o.placeholder ?? 'Type to filter';
    this.#note.textContent = o.note ?? '';
    this.#note.hidden = !o.note;
    this.element.hidden = false;
    this.#filter();
    this.#input.focus();
    return new Promise((resolve) => (this.#resolve = resolve));
  }

  #close(result: number | null): void {
    if (this.element.hidden) return;
    this.element.hidden = true;
    this.#list.replaceChildren();
    const r = this.#resolve;
    this.#resolve = null;
    const back = this.#returnFocus;
    this.#returnFocus = null;
    if (back?.isConnected) back.focus();
    r?.(result);
  }

  #filter(): void {
    const q = this.#input.value;
    const score = (it: PickItem): number => {
      if (!q.trim()) return 0;
      const label = fuzzyScore(q, it.label);
      return label >= 0 ? label + 50 : fuzzyScore(q, `${it.label} ${it.detail ?? ''} ${it.aside ?? ''}`);
    };
    const scored = this.#items.map((it, i) => ({ i, s: score(it) }));
    this.#shown = scored.filter((x) => x.s >= 0).sort((a, b) => (q.trim() ? b.s - a.s : 0) || a.i - b.i).map((x) => x.i);
    this.#active = Math.max(0, this.#shown.findIndex((i) => !this.#items[i]!.muted));
    this.#render();
  }

  #render(): void {
    const rows = this.#shown.slice(0, 300).map((index, k) => {
      const it = this.#items[index]!;
      const li = h(
        'li',
        { class: `cp-row${k === this.#active ? ' active' : ''}${it.muted ? ' disabled' : ''}`, role: 'option', 'aria-selected': k === this.#active ? 'true' : 'false', 'data-testid': 'picker-row' },
        h('span', { class: 'cp-title sp-label' }, it.label),
        it.detail ? h('span', { class: 'cp-path' }, it.detail) : null,
        it.aside ? h('span', { class: 'cp-key sp-aside' }, it.aside) : null,
      );
      li.addEventListener('pointerdown', (ev) => ev.preventDefault());
      li.addEventListener('click', () => {
        this.#active = k;
        this.#choose();
      });
      li.addEventListener('pointermove', () => {
        if (this.#active === k) return;
        this.#active = k;
        this.#mark();
      });
      return li;
    });
    this.#list.replaceChildren(...(rows.length ? rows : [h('li', { class: 'cp-none' }, 'Nothing matches')]));
    this.#mark();
  }

  #mark(): void {
    this.#list.querySelectorAll('.cp-row').forEach((el, k) => {
      el.classList.toggle('active', k === this.#active);
      el.setAttribute('aria-selected', k === this.#active ? 'true' : 'false');
    });
    this.#list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
    const it = this.#items[this.#shown[this.#active] ?? -1];
    this.#preview.textContent = it?.preview ?? '';
    this.#preview.hidden = !it?.preview;
  }

  #choose(): void {
    const i = this.#shown[this.#active];
    if (i === undefined || this.#items[i]!.muted) return;
    this.#close(i);
  }

  #key(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.#close(null);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = Math.min(this.#shown.length, 300);
      if (!n) return;
      this.#active = (this.#active + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      this.#mark();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      this.#choose();
    }
  }
}
