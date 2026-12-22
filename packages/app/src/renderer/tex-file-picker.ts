/**
 * File → Open TeX Installation File… (docs/11 §5h): a field over the window, as the command
 * palette's, that completes package and class names from the installation's file list (main
 * tex-files.ts) and takes any other file by its full name (`size10.clo`, `romanu.mf`). Return
 * opens the chosen name, or what was typed, in a read-only tab; Escape closes and gives the focus
 * back. If the file cannot be opened, the field stays with the reason under it.
 */

import type { TexFileChoice } from '../shared/tex-files-api.ts';
import { h } from './dom.ts';
import { deepActive } from './popover.ts';

export interface TexFilePickerHost {
  complete(prefix: string): Promise<TexFileChoice[]>;
  /** Open the file of that name: null when it is open, else why not. */
  open(name: string): Promise<string | null>;
}

export class TexFilePicker {
  readonly element: HTMLElement;
  readonly #host: TexFilePickerHost;
  readonly #input: HTMLInputElement;
  readonly #list: HTMLElement;
  #choices: TexFileChoice[] = [];
  #active = -1;
  #message: string | null = null;
  #returnFocus: HTMLElement | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  /** The newest completion asked for: an older answer arriving late is dropped. */
  #asked = 0;

  constructor(host: TexFilePickerHost) {
    this.#host = host;
    this.#input = h('input', {
      class: 'cp-input',
      type: 'text',
      placeholder: 'A package, class or file name: amsmath, article, size10.clo',
      'aria-label': 'TeX installation file',
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-controls': 'tf-list',
      'aria-autocomplete': 'list',
      spellcheck: 'false',
      autocomplete: 'off',
      'data-testid': 'tex-file-input',
    });
    this.#list = h('ul', { class: 'cp-list', id: 'tf-list', role: 'listbox', 'aria-label': 'Files', 'data-testid': 'tex-file-list' });
    const box = h('div', { class: 'cp-box', role: 'dialog', 'aria-label': 'Open TeX installation file', 'aria-modal': 'true' }, this.#input, this.#list);
    this.element = h('div', { class: 'cp-overlay', hidden: true, 'data-testid': 'tex-file-picker' }, box);
    this.element.addEventListener('pointerdown', (e) => {
      if (e.target === this.element) this.close();
    });
    this.#input.addEventListener('input', () => this.#typed());
    this.#input.addEventListener('keydown', (e) => this.#key(e));
    this.#input.addEventListener('blur', () => {
      setTimeout(() => {
        if (!this.element.hidden && !this.element.contains(document.activeElement)) this.close(false);
      }, 0);
    });
  }

  get open(): boolean {
    return !this.element.hidden;
  }

  show(): void {
    if (this.open) {
      this.#input.select();
      return;
    }
    // the editor's focus lives in its shadow root: remember the element itself, not the host
    this.#returnFocus = deepActive();
    this.#input.value = '';
    this.#choices = [];
    this.#active = -1;
    this.#message = null;
    this.element.hidden = false;
    this.#render();
    this.#input.focus();
  }

  close(restore = true): void {
    if (this.element.hidden) return;
    this.element.hidden = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#asked++;
    this.#list.replaceChildren();
    const back = this.#returnFocus;
    this.#returnFocus = null;
    if (restore && back && back.isConnected) back.focus();
  }

  #typed(): void {
    this.#message = null;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#complete(), 80);
  }

  async #complete(): Promise<void> {
    this.#timer = null;
    const asked = ++this.#asked;
    const prefix = this.#input.value.trim();
    const choices = prefix ? await this.#host.complete(prefix).catch(() => []) : [];
    if (asked !== this.#asked || this.element.hidden) return;
    this.#choices = choices;
    this.#active = choices.length > 0 ? 0 : -1;
    this.#render();
  }

  #render(): void {
    const rows = this.#choices.map((c, i) => {
      const li = h(
        'li',
        { class: `cp-row${i === this.#active ? ' active' : ''}`, role: 'option', id: `tf-${i}`, 'aria-selected': i === this.#active ? 'true' : 'false', 'data-testid': 'tex-file-row', 'data-name': c.name },
        h('span', { class: 'cp-title' }, c.name),
        h('span', { class: 'cp-path' }, c.shown),
      );
      li.addEventListener('pointerdown', (ev) => ev.preventDefault());
      li.addEventListener('click', () => void this.#openName(c.name));
      return li;
    });
    const note = this.#message ?? (this.#input.value.trim() && rows.length === 0 ? 'No package or class of that name: Return opens a file by its full name' : null);
    this.#list.replaceChildren(...rows, ...(note ? [h('li', { class: 'cp-none', 'data-testid': 'tex-file-message' }, note)] : []));
    if (this.#active >= 0) this.#input.setAttribute('aria-activedescendant', `tf-${this.#active}`);
    else this.#input.removeAttribute('aria-activedescendant');
    this.#list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }

  async #openName(name: string): Promise<void> {
    if (!name) return;
    const why = await this.#host.open(name);
    if (why === null) {
      // the read-only tab has the focus now
      this.close(false);
      return;
    }
    this.#message = why;
    this.#render();
    this.#input.focus();
  }

  #key(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = this.#choices.length;
      if (n === 0) return;
      this.#active = (this.#active + (e.key === 'ArrowDown' ? 1 : n - 1) + n) % n;
      this.#render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // the row chosen, else the name as typed (a file by its full name; `amsmath` finds amsmath.sty)
      const row = this.#choices[this.#active];
      void this.#openName(row ? row.name : this.#input.value.trim());
    }
  }
}
