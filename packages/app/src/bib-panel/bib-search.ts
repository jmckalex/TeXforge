/**
 * <bib-search>: a searchable bibliography with ticks and an action, adapted from the bib-search
 * web component (version 1.0.1, MIT licence) for the bibliography panel (docs/11 §5b).
 *
 * Kept from bib-search: the parts (a search field with a clear button; a status line with All and
 * None; the list of entries with a tick each; an action bar with the output choice and the
 * action), its search (entries.ts: every word a case-blind regular expression), its public
 * methods (setSearch, clearSearch, getSearch, selectAll, selectNone, selectByKey, getSelected)
 * and its `selection-change` event.
 *
 * Changed for TeXforge: the entries come from `setEntries` (the .bib files main read), not from a
 * pandoc HTML file fetched by URL; an entry is built from DOM nodes and text, never innerHTML, as
 * its text comes from the user's files; the output choice is the citation command
 * (`setCommands`), and the action fires `bib-action` with the keys; ticks are kept across
 * searches (cite works found by different searches at once) and are cited in the order ticked;
 * the keyboard works from the search field (↑ ↓ move the highlight, Return cites the ticked
 * entries or the highlighted one, Shift-Return ticks, Escape clears and then gives the keyboard
 * back); a double-click cites; long lists are drawn a page at a time as they are scrolled; the
 * styles are the app's (bib-search-styles.ts), adopted rather than inlined, as the window's CSP
 * allows no inline style.
 *
 * Events: `bib-action` {keys, command}, `command-change` {command}, `selection-change`
 * {selectedCount}, `search-focus` {on}, `search-escape`.
 */

import type { CiteChoice } from '../shared/bib-panel-api.ts';
import { BIB_SEARCH_STYLES } from './bib-search-styles.ts';
import { filterItems, inBook, wholeWork, type BibItem } from './entries.ts';

/** Entries drawn at a time; more as the list is scrolled near its end. */
const PAGE = 200;

let sheet: CSSStyleSheet | null = null;
function styles(): CSSStyleSheet {
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(BIB_SEARCH_STYLES);
  }
  return sheet;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const endsSentence = (s: string): boolean => /[.?!]$/.test(s);

export class BibSearch extends HTMLElement {
  /** Debounce delay for typing in the search field (ms). */
  static DEBOUNCE_MS = 120;

  /** All entries. */
  entries: BibItem[] = [];
  /** The entries the search shows. */
  filteredEntries: BibItem[] = [];
  /** Keys ticked, in the order ticked. */
  readonly selectedKeys = new Set<string>();

  readonly #root: ShadowRoot;
  readonly #input: HTMLInputElement;
  readonly #clear: HTMLButtonElement;
  readonly #status: HTMLSpanElement;
  readonly #list: HTMLDivElement;
  readonly #select: HTMLSelectElement;
  readonly #action: HTMLButtonElement;
  /** The highlighted entry: a position in filteredEntries, or -1. */
  #active = -1;
  /** How many of filteredEntries are drawn. */
  #drawn = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  /** Shown in the list while there are no entries. */
  #message = 'Reading the bibliographies…';
  #canInsert = true;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    this.#root.adoptedStyleSheets = [styles()];

    const container = el('div', 'container');
    // search bar
    const searchBar = el('div', 'search-bar');
    const wrapper = el('div', 'search-wrapper');
    this.#input = el('input', 'search-input');
    this.#input.type = 'text';
    this.#input.placeholder = 'Search: author, title, year, key';
    this.#input.title = 'Every word must match; each word may be a regular expression (^lewis, skyrms|lewis, 19[0-4]\\d)';
    this.#input.spellcheck = false;
    this.#input.autocomplete = 'off';
    this.#input.setAttribute('aria-label', 'Search the bibliography');
    this.#input.setAttribute('aria-controls', 'entries');
    this.#input.dataset['testid'] = 'bib-search-input';
    this.#clear = el('button', 'clear-btn', '×');
    this.#clear.type = 'button';
    this.#clear.title = 'Clear the search';
    this.#clear.setAttribute('aria-label', 'Clear the search');
    this.#clear.tabIndex = -1;
    wrapper.append(this.#input, this.#clear);
    searchBar.append(wrapper);
    // toolbar: status and selection controls
    const toolbar = el('div', 'toolbar');
    this.#status = el('span', 'status');
    this.#status.setAttribute('role', 'status');
    this.#status.setAttribute('aria-live', 'polite');
    this.#status.dataset['testid'] = 'bib-status';
    const controls = el('div', 'selection-controls');
    const all = el('button', 'secondary select-all', 'All');
    all.type = 'button';
    all.title = 'Tick every entry shown';
    const none = el('button', 'secondary select-none', 'None');
    none.type = 'button';
    none.title = 'Untick every entry';
    controls.append(all, none);
    toolbar.append(this.#status, controls);
    // the list
    this.#list = el('div', 'entry-list');
    this.#list.id = 'entries';
    this.#list.setAttribute('role', 'listbox');
    this.#list.setAttribute('aria-multiselectable', 'true');
    this.#list.setAttribute('aria-label', 'Bibliography entries');
    this.#list.dataset['testid'] = 'bib-entries';
    // action bar: the citation command and Insert
    const actionBar = el('div', 'action-bar');
    const mode = el('label', 'output-mode', 'Cite with');
    this.#select = el('select');
    this.#select.dataset['testid'] = 'bib-command';
    mode.append(this.#select);
    this.#action = el('button', 'action-btn', 'Insert');
    this.#action.type = 'button';
    this.#action.disabled = true;
    this.#action.dataset['testid'] = 'bib-insert';
    actionBar.append(mode, this.#action);

    container.append(searchBar, toolbar, this.#list, actionBar);
    this.#root.append(container);

    // never take the keyboard from where it is on a click (the search field, or the editor)
    for (const b of [this.#clear, all, none, this.#action]) b.addEventListener('mousedown', (e) => e.preventDefault());
    this.#input.addEventListener('mousedown', () => this.#emit('search-focus', { on: true }));
    this.#input.addEventListener('blur', () => this.#emit('search-focus', { on: false }));
    this.#input.addEventListener('input', () => {
      this.#clear.classList.toggle('visible', this.#input.value.length > 0);
      if (this.#timer) clearTimeout(this.#timer);
      this.#timer = setTimeout(() => this.#search(this.#input.value), BibSearch.DEBOUNCE_MS);
    });
    this.#input.addEventListener('keydown', (e) => this.#key(e));
    this.#clear.addEventListener('click', () => this.clearSearch());
    all.addEventListener('click', () => this.selectAll());
    none.addEventListener('click', () => this.selectNone());
    this.#action.addEventListener('click', () => this.#cite());
    this.#select.addEventListener('change', () => this.#emit('command-change', { command: this.#select.value }));
    this.#list.addEventListener('mousedown', (e) => e.preventDefault());
    this.#list.addEventListener('click', (e) => {
      const pos = this.#posOf(e.target);
      if (pos < 0) return;
      this.#setActive(pos, false);
      this.#toggle(pos);
    });
    this.#list.addEventListener('dblclick', (e) => {
      const pos = this.#posOf(e.target);
      if (pos < 0) return;
      const key = this.filteredEntries[pos]!.key;
      if (!this.selectedKeys.has(key)) this.#toggle(pos);
      this.#cite();
    });
    this.#list.addEventListener('scroll', () => {
      const l = this.#list;
      if (this.#drawn < this.filteredEntries.length && l.scrollTop + l.clientHeight > l.scrollHeight - 600) this.#drawMore();
    });
    this.#render();
  }

  // ---------------------------------------------------------------- public API

  /** The entries to list (the search and the ticks of keys still there are kept). */
  setEntries(items: BibItem[]): void {
    this.entries = items;
    const keys = new Set(items.map((e) => e.key));
    for (const k of [...this.selectedKeys]) if (!keys.has(k)) this.selectedKeys.delete(k);
    this.#search(this.#input.value, false);
  }

  /** What the list says while there are no entries (reading, nothing named, nothing readable). */
  setMessage(text: string): void {
    this.#message = text;
    if (this.entries.length === 0) this.#render();
  }

  /** The citation commands offered, the one selected, and the packages the document loads. */
  setCommands(choices: readonly CiteChoice[], command: string, packages: readonly string[]): void {
    const have = new Set(packages);
    this.#select.replaceChildren(
      ...choices.map((c) => {
        const o = el('option', undefined, c.package && !have.has(c.package) ? `${c.label} (${c.package})` : c.label);
        o.value = c.command;
        return o;
      }),
    );
    this.#select.value = command;
  }

  get command(): string {
    return this.#select.value;
  }

  /** Whether Insert can do anything (a project window with a project). */
  setCanInsert(on: boolean): void {
    this.#canInsert = on;
    this.#updateStatus();
  }

  setSearch(query: string): void {
    this.#input.value = query;
    this.#clear.classList.toggle('visible', query.length > 0);
    this.#search(query);
  }

  clearSearch(): void {
    this.setSearch('');
  }

  getSearch(): string {
    return this.#input.value;
  }

  /** Put the caret in the search field, its text selected. */
  focusSearch(): void {
    this.#input.focus();
    this.#input.select();
  }

  /** Tick every entry shown. */
  selectAll(): void {
    for (const e of this.filteredEntries) this.selectedKeys.add(e.key);
    this.#marks();
  }

  /** Untick every entry. */
  selectNone(): void {
    this.selectedKeys.clear();
    this.#marks();
  }

  selectByKey(keys: readonly string[]): void {
    const present = new Set(this.entries.map((e) => e.key));
    for (const k of keys) if (present.has(k)) this.selectedKeys.add(k);
    this.#marks();
  }

  /** The ticked entries, in the order ticked. */
  getSelected(): BibItem[] {
    const byKey = new Map(this.entries.map((e) => [e.key, e]));
    return [...this.selectedKeys].map((k) => byKey.get(k)).filter((e): e is BibItem => e !== undefined);
  }

  // ---------------------------------------------------------------- internals

  #emit(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  #search(query: string, toTop = true): void {
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    const before = this.filteredEntries[this.#active]?.key;
    this.filteredEntries = filterItems(this.entries, query);
    const kept = toTop ? -1 : this.filteredEntries.findIndex((e) => e.key === before);
    this.#active = kept >= 0 ? kept : this.filteredEntries.length > 0 ? 0 : -1;
    if (toTop) this.#list.scrollTop = 0;
    this.#render();
  }

  #render(): void {
    this.#drawn = 0;
    if (this.filteredEntries.length === 0) {
      const text = this.entries.length === 0 ? this.#message : 'No entry matches the search.';
      const empty = el('div', 'empty', text);
      empty.dataset['testid'] = 'bib-empty';
      this.#list.replaceChildren(empty);
    } else {
      this.#list.replaceChildren();
      this.#drawMore(Math.max(PAGE, this.#active + 1));
    }
    this.#updateStatus();
  }

  #drawMore(atLeast = PAGE): void {
    this.#list.querySelector('.more')?.remove();
    const to = Math.min(this.filteredEntries.length, this.#drawn + atLeast);
    const frag = document.createDocumentFragment();
    for (let pos = this.#drawn; pos < to; pos++) frag.append(this.#entry(pos));
    this.#drawn = to;
    if (to < this.filteredEntries.length) frag.append(el('div', 'more', `${(this.filteredEntries.length - to).toLocaleString()} more: scroll down, or narrow the search`));
    this.#list.append(frag);
  }

  #entry(pos: number): HTMLDivElement {
    const e = this.filteredEntries[pos]!;
    const ticked = this.selectedKeys.has(e.key);
    const div = el('div', `entry${ticked ? ' selected' : ''}${pos === this.#active ? ' active' : ''}`);
    div.id = `entry-${pos}`;
    div.dataset['pos'] = String(pos);
    div.dataset['key'] = e.key;
    div.dataset['testid'] = 'bib-entry';
    div.setAttribute('role', 'option');
    div.setAttribute('aria-selected', ticked ? 'true' : 'false');
    const box = el('span', `checkbox${ticked ? ' checked' : ''}`);
    box.setAttribute('aria-hidden', 'true');
    div.append(box, this.#content(e));
    return div;
  }

  /** "Names (Year). “Title”. In Container, details." and the key below, all as text. */
  #content(e: BibItem): HTMLSpanElement {
    const c = el('span', 'entry-content');
    if (e.names) c.append(el('span', 'names', e.names), ' ');
    c.append(el('span', 'year', `(${e.year || 'n.d.'})`), '. ');
    if (e.title) {
      c.append(wholeWork(e.type) ? el('span', 'title-whole', e.title) : el('span', 'title', `“${e.title}”`));
      c.append(endsSentence(e.title) ? ' ' : '. ');
    }
    if (e.container) {
      if (inBook(e.type)) c.append('In ');
      c.append(el('span', 'venue', e.container), e.details ? ', ' : endsSentence(e.container) ? '' : '.');
    }
    if (e.details) c.append(el('span', 'details', e.details), endsSentence(e.details) ? '' : '.');
    c.append(el('span', 'key', e.key));
    return c;
  }

  #posOf(target: EventTarget | null): number {
    const entry = target instanceof Element ? target.closest('.entry') : null;
    const pos = entry instanceof HTMLElement ? Number(entry.dataset['pos']) : NaN;
    return Number.isInteger(pos) && pos >= 0 && pos < this.filteredEntries.length ? pos : -1;
  }

  #elementAt(pos: number): HTMLElement | null {
    return pos >= 0 && pos < this.#drawn ? (this.#list.querySelector(`#entry-${pos}`) as HTMLElement | null) : null;
  }

  #setActive(pos: number, scroll: boolean): void {
    if (pos < 0 || pos >= this.filteredEntries.length) return;
    this.#elementAt(this.#active)?.classList.remove('active');
    this.#active = pos;
    if (pos >= this.#drawn) this.#drawMore(pos + 1 - this.#drawn + PAGE);
    const node = this.#elementAt(pos);
    node?.classList.add('active');
    this.#input.setAttribute('aria-activedescendant', `entry-${pos}`);
    if (scroll) node?.scrollIntoView({ block: 'nearest' });
  }

  #toggle(pos: number): void {
    const key = this.filteredEntries[pos]!.key;
    if (this.selectedKeys.has(key)) this.selectedKeys.delete(key);
    else this.selectedKeys.add(key);
    this.#marks();
    this.#emit('selection-change', { selectedCount: this.selectedKeys.size });
  }

  /** The ticks drawn again from selectedKeys (an entry may be listed twice, from two files). */
  #marks(): void {
    for (const node of this.#list.querySelectorAll<HTMLElement>('.entry')) {
      const on = this.selectedKeys.has(node.dataset['key'] ?? '');
      node.classList.toggle('selected', on);
      node.setAttribute('aria-selected', on ? 'true' : 'false');
      node.querySelector('.checkbox')?.classList.toggle('checked', on);
    }
    this.#updateStatus();
  }

  /** The keys an Insert would cite: the ticked ones, or else the highlighted one. */
  #keysToCite(): string[] {
    if (this.selectedKeys.size > 0) return [...this.selectedKeys];
    const e = this.filteredEntries[this.#active];
    return e ? [e.key] : [];
  }

  #cite(): void {
    const keys = this.#keysToCite();
    if (keys.length === 0 || !this.#canInsert) return;
    this.#emit('bib-action', { keys, command: this.#select.value });
  }

  #key(e: KeyboardEvent): void {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (this.#timer) this.#search(this.#input.value);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      this.#setActive(Math.min(this.filteredEntries.length - 1, Math.max(0, this.#active + step)), true);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (this.#timer) this.#search(this.#input.value);
      if (e.shiftKey) {
        if (this.#active >= 0) this.#toggle(this.#active);
      } else this.#cite();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (this.#input.value) this.clearSearch();
      else {
        this.#input.blur();
        this.#emit('search-escape', null);
      }
    }
  }

  #updateStatus(): void {
    const total = this.entries.length;
    const showing = this.filteredEntries.length;
    const ticked = this.selectedKeys.size;
    let text = total === 0 ? '' : showing === total ? `${total.toLocaleString()} ${total === 1 ? 'entry' : 'entries'}` : `Showing ${showing.toLocaleString()} of ${total.toLocaleString()}`;
    if (ticked > 0) text += ` · ${ticked.toLocaleString()} ticked`;
    this.#status.textContent = text;
    this.#action.textContent = ticked > 1 ? `Insert ${ticked.toLocaleString()}` : 'Insert';
    this.#action.disabled = !this.#canInsert || this.#keysToCite().length === 0;
  }
}
