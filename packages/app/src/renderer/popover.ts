/**
 * One anchored popover at a time (the toolbar's dropdowns, its "more", the table size picker),
 * after Clew's: below its button, kept on screen; Escape or a click outside closes it; arrow
 * keys move through its rows. Opened with the mouse it leaves the keyboard focus where it was
 * (the editor); opened with the keyboard it takes the focus and gives it back when closed.
 *
 * A row may have an item beside it (`data-beside`, its next sibling: the AI side bar's stars):
 * Right goes from the row to it and Left back, and Up and Down go on from its row.
 *
 * A popover whose rows arrive after it opens (`fillsLater`: the AI side bar's model menu, whose
 * button may stand low) is placed again whenever its size changes, and never over its button where
 * there is room beside it: below if it fits, else on the side with more room, no higher than that
 * room, so that it scrolls. Once above its button it stays there while it is open. Where its first
 * rows must not move as the rest arrive (`keepTop`: the model menu's favorites), the side is
 * chosen at once for the height the stylesheet lets it grow to, and above its button, where it
 * grows upward, it takes its whole height at once. After a change the user has made in it
 * (`placeAgain`) it keeps its side, so that what is under the pointer does not jump.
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

/** The least room above or below a button, in px, that a popover is fitted into: some four rows. */
const ROOM_PX = 120;

/** Whether all of `row` shows in `box`, which scrolls. */
function within(box: Element, row: Element): boolean {
  const outer = box.getBoundingClientRect();
  const inner = row.getBoundingClientRect();
  return inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
}

export class Popover {
  readonly element: HTMLElement;
  #anchor: HTMLElement | null = null;
  #at: { x: number; y: number } | undefined;
  /** It has gone above its button, and stays there while it is open. */
  #above = false;
  /** Opened with `keepTop`. */
  #keepTop = false;
  /** The user has changed what is in it: it keeps the side it is on. */
  #changed = false;
  /** Places a popover that fills later again as its size changes (in the next frame); else null. */
  readonly #sized: ResizeObserver | null;
  #returnFocus: HTMLElement | null = null;
  #onClose: (() => void) | null = null;
  readonly #outside = (e: PointerEvent): void => {
    const t = e.composedPath();
    if (t.includes(this.element) || (this.#anchor && t.includes(this.#anchor))) return;
    this.close(false);
  };

  constructor({ fillsLater = false }: { fillsLater?: boolean } = {}) {
    this.element = h('div', { class: 'tb-popover', role: 'dialog', hidden: true, 'data-testid': 'popover' });
    this.element.addEventListener('keydown', (e) => this.#key(e));
    // a press inside never takes the focus from the editor (rows run on click)
    this.element.addEventListener('pointerdown', (e) => {
      if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
    });
    this.#sized = fillsLater ? new ResizeObserver(() => requestAnimationFrame(() => this.isOpen && this.#place())) : null;
  }

  get isOpen(): boolean {
    return !this.element.hidden;
  }

  get anchor(): HTMLElement | null {
    return this.isOpen ? this.#anchor : null;
  }

  open(anchor: HTMLElement | null, content: HTMLElement, opts: { label: string; keyboard: boolean; onClose?: () => void; at?: { x: number; y: number }; keepTop?: boolean }): void {
    this.close(false);
    this.#anchor = anchor;
    this.#onClose = opts.onClose ?? null;
    this.#returnFocus = opts.keyboard ? deepActive() : null;
    this.element.setAttribute('aria-label', opts.label);
    this.element.replaceChildren(content);
    this.element.hidden = false;
    anchor?.setAttribute('aria-expanded', 'true');
    this.#at = opts.at;
    this.#above = false;
    this.#changed = false;
    this.#keepTop = opts.keepTop === true;
    this.#place();
    this.#sized?.observe(this.element);
    document.addEventListener('pointerdown', this.#outside, true);
    if (opts.keyboard) (this.element.querySelector<HTMLElement>('.tb-grid-cell[tabindex="0"]') ?? this.#focusables()[0])?.focus();
  }

  close(restore = true): void {
    if (this.element.hidden) return;
    this.#sized?.disconnect();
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

  /**
   * Places it now, on the side it is on and scrolled as it is: after a change the user made in it,
   * the view does not go to the row with the keyboard, which may be far from what was clicked.
   */
  placeAgain(): void {
    this.#changed = true;
    if (!this.isOpen) return;
    const scrolled = this.element.scrollTop;
    this.#place();
    this.element.scrollTop = scrolled;
  }

  /** Below the anchor (or at the point), kept on screen; one that fills later, clear of its button (see the top). */
  #place(): void {
    const el = this.element;
    const anchor = this.#anchor;
    const scrolled = el.scrollTop;
    // the row with the keyboard, if it is to be kept in view (at the end): after the user has
    // changed something in here, only if it was in view, so that the menu does not go back to a
    // row he has scrolled away from, which would move what is under the pointer
    const held = document.activeElement;
    const keep = this.#sized !== null && held !== null && held !== el && el.contains(held) && (!this.#changed || within(el, held));
    el.style.left = '0px';
    el.style.top = '0px';
    el.style.minHeight = '';
    el.style.maxHeight = ''; // the stylesheet's, to measure what it asks for
    const r = anchor?.getBoundingClientRect() ?? { left: this.#at?.x ?? window.innerWidth / 2 - 120, top: 0, bottom: this.#at?.y ?? 80 };
    const w = el.offsetWidth;
    let hgt = el.offsetHeight;
    const x = Math.max(4, Math.min(r.left, window.innerWidth - w - 4));
    let y = Math.max(4, Math.min(r.bottom + 4, window.innerHeight - hgt - 4));
    if (this.#sized && anchor) {
      const above = r.top - 8;
      const below = window.innerHeight - r.bottom - 8;
      // the height it has, or with keepTop the most that it may come to have
      const most = this.#keepTop ? parseFloat(getComputedStyle(el).maxHeight) || window.innerHeight : hgt;
      if (!this.#changed) this.#above = above >= ROOM_PX && (this.#above || (most > below && above > below));
      const room = this.#above ? above : below;
      // with less room than that on both sides it stays where it is, over its button
      if (room >= ROOM_PX) {
        if (hgt > room) el.style.maxHeight = `${(hgt = room)}px`;
        // above its button it grows upward: at its whole height at once, its top stays
        if (this.#keepTop && this.#above) el.style.minHeight = el.style.maxHeight = `${(hgt = Math.min(room, most))}px`;
        y = this.#above ? r.top - 4 - hgt : r.bottom + 4;
      }
    }
    el.style.left = `${Math.round(x)}px`;
    el.style.top = `${Math.round(y)}px`;
    el.scrollTop = scrolled;
    // made lower, it must not leave the row with the keyboard out of view
    if (keep) held!.scrollIntoView({ block: 'nearest' });
  }

  #focusables(): HTMLElement[] {
    // (a dim row with an item beside it is reached too: what stands beside it can be used)
    return [...this.element.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"]), [role="menuitem"]:has(+ [data-beside]), .tb-grid-cell, input')];
  }

  #key(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close(true);
      return;
    }
    const held = document.activeElement as HTMLElement;
    const beside = held.dataset['beside'] !== undefined;
    const row = beside ? (held.previousElementSibling as HTMLElement) : held;
    const across = e.key === 'ArrowRight' && !beside ? (held.nextElementSibling as HTMLElement | null) : e.key === 'ArrowLeft' && beside ? row : null;
    if (across && (beside || across.dataset['beside'] !== undefined)) {
      e.preventDefault();
      across.focus();
      return;
    }
    const items = this.#focusables();
    const i = items.indexOf(row);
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
