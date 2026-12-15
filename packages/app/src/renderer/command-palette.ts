/**
 * The command palette (docs/11 §5a; ⇧⌘P, Help → Command Palette…): every command of the
 * registry and every item of the native menus, with its key; typing filters (fuzzy, on the title
 * and the menu path); Return runs; Escape closes and gives the focus back where it was.
 *
 * Nothing appears and then disappears as it opens (docs/08 §4): the menu's items are fetched
 * before the palette is shown (they are cached from the last time), and the list changes only as
 * the user types.
 */

import type { MenuItemInfo } from '../shared/commands-api.ts';
import { h } from './dom.ts';
import { deepActive } from './popover.ts';

export interface PaletteEntry {
  key: string;
  title: string;
  /** Where it is: 'Insert → Text', 'File'. */
  path: string;
  shortcut: string;
  enabled: boolean;
  run: () => void;
}

/** A fuzzy score of `query` in `text` (higher is better), or -1 when it does not match. */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase().replace(/\s+/g, '');
  const t = text.toLowerCase();
  if (!q) return 0;
  // 'save all' is 'Save All' as typed: the words as one, then the words anywhere
  const words = query.toLowerCase().trim();
  const whole = t.indexOf(words);
  if (whole >= 0) return 1100 - whole * 2 - (t.length - words.length) * 0.1 + (whole === 0 || /[\s\\→(]/.test(t[whole - 1] ?? '') ? 200 : 0);
  const direct = t.indexOf(q);
  if (direct >= 0) return 1000 - direct * 2 - (t.length - q.length) * 0.1 + (direct === 0 || /[\s\\→(]/.test(t[direct - 1] ?? '') ? 200 : 0);
  let score = 0;
  let ti = 0;
  let last = -2;
  for (const ch of q) {
    const at = t.indexOf(ch, ti);
    if (at < 0) return -1;
    score += at === last + 1 ? 8 : /[\s\\→(]/.test(t[at - 1] ?? ' ') || at === 0 ? 6 : 1;
    last = at;
    ti = at + 1;
  }
  return score;
}

export function filterEntries(entries: readonly PaletteEntry[], query: string): PaletteEntry[] {
  if (!query.trim()) return [...entries];
  const scored: Array<{ e: PaletteEntry; s: number }> = [];
  for (const e of entries) {
    const inTitle = fuzzyScore(query, e.title);
    const inPath = fuzzyScore(query, `${e.path} ${e.title}`);
    const s = Math.max(inTitle >= 0 ? inTitle + 50 : -1, inPath);
    if (s >= 0) scored.push({ e, s });
  }
  return scored.sort((a, b) => b.s - a.s).map((x) => x.e);
}

export interface CommandPaletteHost {
  /** The registry's entries now (titles, keys, enabled). */
  registry(): PaletteEntry[];
  menuItems(): Promise<MenuItemInfo[]>;
  runMenuItem(item: MenuItemInfo): void;
}

export class CommandPalette {
  readonly element: HTMLElement;
  readonly #host: CommandPaletteHost;
  readonly #input: HTMLInputElement;
  readonly #list: HTMLElement;
  #entries: PaletteEntry[] = [];
  #shown: PaletteEntry[] = [];
  #active = 0;
  #returnFocus: HTMLElement | null = null;
  #menuCache: MenuItemInfo[] = [];

  constructor(host: CommandPaletteHost) {
    this.#host = host;
    this.#input = h('input', {
      class: 'cp-input',
      type: 'text',
      placeholder: 'Type a command',
      'aria-label': 'Command',
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-controls': 'cp-list',
      'aria-autocomplete': 'list',
      spellcheck: 'false',
      autocomplete: 'off',
      'data-testid': 'command-palette-input',
    });
    this.#list = h('ul', { class: 'cp-list', id: 'cp-list', role: 'listbox', 'aria-label': 'Commands', 'data-testid': 'command-palette-list' });
    const box = h('div', { class: 'cp-box', role: 'dialog', 'aria-label': 'Command palette', 'aria-modal': 'true' }, this.#input, this.#list);
    this.element = h('div', { class: 'cp-overlay', hidden: true, 'data-testid': 'command-palette' }, box);
    this.element.addEventListener('pointerdown', (e) => {
      if (e.target === this.element) this.close();
    });
    this.#input.addEventListener('input', () => this.#filter());
    this.#input.addEventListener('keydown', (e) => this.#key(e));
    this.#input.addEventListener('blur', () => {
      // a click on a row first; then close if the focus went elsewhere
      setTimeout(() => {
        if (!this.element.hidden && !this.element.contains(document.activeElement)) this.close(false);
      }, 0);
    });
  }

  get open(): boolean {
    return !this.element.hidden;
  }

  async show(): Promise<void> {
    if (this.open) {
      this.#input.select();
      return;
    }
    // the editor's focus lives in its shadow root: remember the element itself, not the host
    this.#returnFocus = deepActive();
    const fresh = await Promise.race([this.#host.menuItems(), new Promise<null>((r) => setTimeout(() => r(null), 300))]);
    if (fresh) this.#menuCache = fresh;
    else void this.#host.menuItems().then((m) => (this.#menuCache = m));
    const menu: PaletteEntry[] = this.#menuCache.map((m) => ({
      key: `menu:${m.ref.join('.')}`,
      title: m.label,
      path: m.path.join(' → '),
      shortcut: m.key,
      enabled: m.enabled,
      run: () => this.#host.runMenuItem(m),
    }));
    const reg = this.#host.registry();
    const seen = new Set(reg.map((e) => `${e.path}|${e.title}`));
    this.#entries = [...reg, ...menu.filter((m) => !seen.has(`${m.path}|${m.title}`))];
    this.#input.value = '';
    this.element.hidden = false;
    this.#filter();
    this.#input.focus();
  }

  close(restore = true): void {
    if (this.element.hidden) return;
    this.element.hidden = true;
    this.#list.replaceChildren();
    const back = this.#returnFocus;
    this.#returnFocus = null;
    if (restore && back && back.isConnected) back.focus();
  }

  #filter(): void {
    this.#shown = filterEntries(this.#entries, this.#input.value);
    this.#active = this.#shown.findIndex((e) => e.enabled);
    if (this.#active < 0) this.#active = 0;
    this.#render();
  }

  #render(): void {
    const rows = this.#shown.slice(0, 200).map((e, i) => {
      const li = h(
        'li',
        {
          class: `cp-row${i === this.#active ? ' active' : ''}${e.enabled ? '' : ' disabled'}`,
          role: 'option',
          id: `cp-${i}`,
          'aria-selected': i === this.#active ? 'true' : 'false',
          'aria-disabled': e.enabled ? undefined : 'true',
          'data-testid': 'command-palette-row',
        },
        h('span', { class: 'cp-title' }, e.title),
        e.path ? h('span', { class: 'cp-path' }, e.path) : null,
        e.shortcut ? h('kbd', { class: 'cp-key' }, e.shortcut) : null,
      );
      li.addEventListener('pointerdown', (ev) => ev.preventDefault());
      li.addEventListener('click', () => this.#run(i));
      return li;
    });
    this.#list.replaceChildren(...(rows.length ? rows : [h('li', { class: 'cp-none' }, 'No command matches')]));
    this.#input.setAttribute('aria-activedescendant', `cp-${this.#active}`);
    this.#list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }

  #run(i: number): void {
    const e = this.#shown[i];
    if (!e || !e.enabled) return;
    this.close(true);
    e.run();
  }

  #key(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = this.#shown.length;
      if (n === 0) return;
      this.#active = (this.#active + (e.key === 'ArrowDown' ? 1 : n - 1)) % Math.min(n, 200);
      this.#render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      this.#run(this.#active);
    }
  }
}
