/**
 * The math symbol palette's page (docs/11 §5b; main/palette.ts): tabs, groups of symbols in a
 * grid, a search over names and commands, the symbols used last. A click inserts at the project
 * window's cursor; this window never has the keyboard unless the search field asks for it, and
 * gives it back after a click or Escape. An entry whose package the document does not load says
 * so, and offers the `\usepackage` line (never added without being asked).
 *
 * Modelled on Folio's LaTeX symbol window (docs/latex-symbols.html), from the same table.
 */

import './palette.css';

import type { PaletteApi, PaletteState } from '../shared/palette-api.ts';
import { searchSymbols, SYMBOL_TABS, SYMBOLS, symbolById, type MathSymbol } from '../shared/symbols.ts';

declare global {
  interface Window {
    palette: PaletteApi;
  }
}

type Attrs = Record<string, string | number | boolean | undefined | ((ev: Event) => void)>;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Array<Node | string | null | false>): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, '').toLowerCase(), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== false) el.append(c);
  return el;
}

const api = window.palette;
let state: PaletteState = { dark: false, packages: [], recent: [], tab: 'greek', canInsert: true, mac: true };
let query = '';
let hintTimer: ReturnType<typeof setTimeout> | null = null;

const root = document.getElementById('root')!;
const tabs = h('nav', { class: 'tabs', role: 'tablist', 'aria-label': 'Symbol groups' });
const search = h('input', {
  class: 'search',
  type: 'search',
  placeholder: 'Search: arrow, subset, \\mapsto',
  'aria-label': 'Search symbols by name or command',
  spellcheck: 'false',
  autocomplete: 'off',
  'data-testid': 'palette-search',
});
const recentRow = h('section', { class: 'recent', 'aria-label': 'Used last', 'data-testid': 'palette-recent' });
const body = h('main', { class: 'body', 'data-testid': 'palette-body' });
const hint = h('footer', { class: 'hint', role: 'status', 'aria-live': 'polite', 'data-testid': 'palette-hint' });
root.append(h('header', { class: 'top' }, tabs, search), recentRow, body, hint);

/** Whether the document loads what the entry needs (amsmath and amssymb are also implied by others). */
const loaded = (s: MathSymbol): boolean => !s.package || state.packages.includes(s.package);

function cell(s: MathSymbol): HTMLButtonElement {
  const missing = !loaded(s);
  const glyph = s.preview || s.label;
  const b = h(
    'button',
    {
      class: `sym${s.wide || !s.preview ? ' wide' : ''}${missing ? ' needs' : ''}`,
      type: 'button',
      tabindex: -1,
      title: `${s.label}${s.name ? ` — ${s.name}` : ''}${s.package ? `\nneeds ${s.package}${missing ? ' (not loaded)' : ''}` : ''}`,
      'aria-label': `${s.label}, ${s.name}${missing ? `, needs ${s.package}` : ''}`,
      'data-id': s.id,
      'data-testid': 'palette-symbol',
    },
    s.preview ? h('span', { class: 'glyph' }, glyph) : null,
    h('span', { class: 'label' }, s.label),
  );
  // never take the focus from the editor: insert on the press, before any focus change
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => choose(s));
  return b;
}

function choose(s: MathSymbol): void {
  if (!state.canInsert) {
    showHint('Open a project to insert symbols', false);
    return;
  }
  api.insert(s.id);
  if (document.activeElement === search) search.blur();
  if (!loaded(s)) {
    const add = h('button', { class: 'add', type: 'button', 'data-testid': 'palette-add-package' }, `Add \\usepackage{${s.package}}`);
    add.addEventListener('mousedown', (e) => e.preventDefault());
    add.addEventListener('click', () => {
      api.addPackage(s.id);
      showHint(`Added \\usepackage{${s.package}} to the main file`, false);
    });
    showHint(h('span', {}, `Inserted ${s.label} — it needs ${s.package}, which this document does not load. `, add), true);
  } else showHint(`Inserted ${s.label}`, false);
}

function showHint(content: string | Node, sticky: boolean): void {
  hint.replaceChildren(content);
  hint.classList.add('shown');
  if (hintTimer) clearTimeout(hintTimer);
  hintTimer = setTimeout(() => hint.classList.remove('shown'), sticky ? 8000 : 1500);
}

function renderTabs(): void {
  tabs.replaceChildren(
    ...SYMBOL_TABS.map((t) => {
      const selected = !query && t.id === state.tab;
      const b = h('button', { class: 'tab', type: 'button', role: 'tab', 'aria-selected': selected ? 'true' : 'false', tabindex: -1, 'data-tab': t.id }, t.title);
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        query = '';
        search.value = '';
        state.tab = t.id;
        api.setTab(t.id);
        render();
      });
      return b;
    }),
  );
}

function groupsOf(list: readonly MathSymbol[]): HTMLElement[] {
  const out: HTMLElement[] = [];
  let group = '';
  let grid: HTMLElement | null = null;
  for (const s of list) {
    if (s.group !== group || !grid) {
      group = s.group;
      grid = h('div', { class: 'grid' });
      out.push(h('section', { class: 'group' }, h('h2', {}, s.group), grid));
    }
    grid.append(cell(s));
  }
  return out;
}

function render(): void {
  renderTabs();
  const recent = state.recent.map((id) => symbolById(id)).filter((s): s is MathSymbol => s !== undefined);
  recentRow.replaceChildren(...(recent.length ? [h('h2', {}, 'Used last'), h('div', { class: 'grid' }, ...recent.map(cell))] : []));
  recentRow.hidden = recent.length === 0 || query !== '';
  if (query) {
    const found = searchSymbols(query);
    body.replaceChildren(...(found.length ? groupsOf(found) : [h('p', { class: 'none' }, `Nothing matches “${query}”`)]));
  } else body.replaceChildren(...groupsOf(SYMBOLS.filter((s) => s.tab === state.tab)));
}

// The search field: the only thing here that takes the keyboard, and only while it is used.
search.addEventListener('mousedown', () => api.searchFocus(true));
search.addEventListener('input', () => {
  query = search.value.trim();
  render();
});
search.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    if (search.value) {
      search.value = '';
      query = '';
      render();
    }
    search.blur();
  } else if (e.key === 'Enter') {
    const first = query ? searchSymbols(query)[0] : undefined;
    if (first) choose(first);
  }
});
search.addEventListener('blur', () => api.searchFocus(false));

function apply(s: PaletteState): void {
  state = s;
  document.documentElement.dataset['theme'] = s.dark ? 'dark' : 'light';
  render();
}

api.onState(apply);
void api.state().then(apply);
