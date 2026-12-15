/**
 * One anchored popover at a time (the toolbar's dropdowns, its "more", the table size picker),
 * after Clew's: below its button, kept on screen; Escape or a click outside closes it; arrow
 * keys move through its rows. Opened with the mouse it leaves the keyboard focus where it was
 * (the editor); opened with the keyboard it takes the focus and gives it back when closed.
 */

import { h } from './dom.ts';

export interface MenuRow {
  label: string;
  /** The key, for people (⌘B). */
  key?: string;
  detail?: string;
  disabled?: boolean;
  testid?: string;
  run: () => void;
}

/**
 * The element that has the focus, inside shadow roots too (the editor lives in one: the
 * document's activeElement is only its host, and focusing the host gives nothing back).
 */
export function deepActive(): HTMLElement | null {
  let el = document.activeElement as HTMLElement | null;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement as HTMLElement;
  return el;
}

export class Popover {
  readonly element: HTMLElement;
  #anchor: HTMLElement | null = null;
  #returnFocus: HTMLElement | null = null;
  #onClose: (() => void) | null = null;
  readonly #outside = (e: PointerEvent): void => {
    const t = e.composedPath();
    if (t.includes(this.element) || (this.#anchor && t.includes(this.#anchor))) return;
    this.close(false);
  };

  constructor() {
    this.element = h('div', { class: 'tb-popover', role: 'dialog', hidden: true, 'data-testid': 'popover' });
    this.element.addEventListener('keydown', (e) => this.#key(e));
    // a press inside never takes the focus from the editor (rows run on click)
    this.element.addEventListener('pointerdown', (e) => {
      if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
    });
  }

  get isOpen(): boolean {
    return !this.element.hidden;
  }

  get anchor(): HTMLElement | null {
    return this.isOpen ? this.#anchor : null;
  }

  open(anchor: HTMLElement | null, content: HTMLElement, opts: { label: string; keyboard: boolean; onClose?: () => void; at?: { x: number; y: number } }): void {
    this.close(false);
    this.#anchor = anchor;
    this.#onClose = opts.onClose ?? null;
    this.#returnFocus = opts.keyboard ? deepActive() : null;
    this.element.setAttribute('aria-label', opts.label);
    this.element.replaceChildren(content);
    this.element.hidden = false;
    anchor?.setAttribute('aria-expanded', 'true');
    this.#place(anchor, opts.at);
    document.addEventListener('pointerdown', this.#outside, true);
    if (opts.keyboard) (this.element.querySelector<HTMLElement>('.tb-grid-cell[tabindex="0"]') ?? this.#focusables()[0])?.focus();
  }

  close(restore = true): void {
    if (this.element.hidden) return;
    this.element.hidden = true;
    this.element.replaceChildren();
    this.#anchor?.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', this.#outside, true);
    const back = this.#returnFocus;
    this.#returnFocus = null;
    const done = this.#onClose;
    this.#onClose = null;
    this.#anchor = null;
    if (restore && back && back.isConnected) back.focus();
    done?.();
  }

  #place(anchor: HTMLElement | null, at?: { x: number; y: number }): void {
    const el = this.element;
    el.style.left = '0px';
    el.style.top = '0px';
    const r = anchor?.getBoundingClientRect() ?? { left: at?.x ?? window.innerWidth / 2 - 120, bottom: at?.y ?? 80 };
    const w = el.offsetWidth;
    const hgt = el.offsetHeight;
    const x = Math.max(4, Math.min(r.left, window.innerWidth - w - 4));
    const y = Math.max(4, Math.min(r.bottom + 4, window.innerHeight - hgt - 4));
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(y)}px`;
  }

  #focusables(): HTMLElement[] {
    return [...this.element.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"]), .tb-grid-cell, input')];
  }

  #key(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close(true);
      return;
    }
    const items = this.#focusables();
    const i = items.indexOf(document.activeElement as HTMLElement);
    const grid = this.element.querySelector('.tb-grid');
    if (grid && i >= 0 && items[i]?.classList.contains('tb-grid-cell')) return; // the grid moves itself
    let next = -1;
    if (e.key === 'ArrowDown') next = i < 0 ? 0 : (i + 1) % items.length;
    else if (e.key === 'ArrowUp') next = i <= 0 ? items.length - 1 : i - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    if (next >= 0 && items[next]) {
      e.preventDefault();
      items[next]!.focus();
    }
  }
}

/** A list of commands, as menu rows. */
export function menuList(rows: readonly MenuRow[], onRun: () => void): HTMLElement {
  const list = h('div', { class: 'tb-menu', role: 'menu' });
  for (const r of rows) {
    const row = h(
      'div',
      {
        class: 'tb-menu-row',
        role: 'menuitem',
        tabindex: -1,
        'aria-disabled': r.disabled ? 'true' : undefined,
        title: r.detail,
        'data-testid': r.testid,
      },
      h('span', { class: 'tb-menu-label' }, r.label),
      r.key ? h('span', { class: 'tb-menu-key' }, r.key) : null,
    );
    const go = (): void => {
      if (r.disabled) return;
      onRun();
      r.run();
    };
    row.addEventListener('click', go);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        go();
      }
    });
    list.append(row);
  }
  return list;
}

/** The rows × columns picker: hover (or arrows) to size, click (or Return) to choose. */
export function gridPicker(onPick: (rows: number, cols: number) => void, max = 8): HTMLElement {
  let rows = 2;
  let cols = 2;
  const caption = h('div', { class: 'tb-grid-caption', 'aria-live': 'polite', 'data-testid': 'grid-caption' });
  const grid = h('div', { class: 'tb-grid', role: 'grid', 'aria-label': 'Table size' });
  const cells: HTMLElement[] = [];
  const paint = (): void => {
    caption.textContent = `${rows} × ${cols}`;
    cells.forEach((c, i) => c.classList.toggle('on', Math.floor(i / max) < rows && i % max < cols));
  };
  for (let r = 1; r <= max; r++) {
    for (let c = 1; c <= max; c++) {
      const cell = h('div', { class: 'tb-grid-cell', role: 'gridcell', tabindex: r === 2 && c === 2 ? 0 : -1, 'aria-label': `${r} rows, ${c} columns`, 'data-testid': `grid-${r}-${c}` });
      cell.addEventListener('pointerenter', () => {
        rows = r;
        cols = c;
        paint();
      });
      cell.addEventListener('click', () => onPick(r, c));
      cell.addEventListener('keydown', (e) => {
        let nr = rows;
        let nc = cols;
        if (e.key === 'ArrowRight') nc = Math.min(max, cols + 1);
        else if (e.key === 'ArrowLeft') nc = Math.max(1, cols - 1);
        else if (e.key === 'ArrowDown') nr = Math.min(max, rows + 1);
        else if (e.key === 'ArrowUp') nr = Math.max(1, rows - 1);
        else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPick(rows, cols);
          return;
        } else return;
        e.preventDefault();
        rows = nr;
        cols = nc;
        paint();
        cells[(rows - 1) * max + (cols - 1)]?.focus();
      });
      cells.push(cell);
      grid.append(cell);
    }
  }
  paint();
  return h('div', { class: 'tb-grid-wrap' }, grid, caption);
}
