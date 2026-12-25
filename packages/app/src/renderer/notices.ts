/**
 * Notices: messages that must not be missed, in a strip above the panes, each with its own
 * buttons. Used where the status bar is too quiet: the project asks for an engine the preview
 * does not have yet, there is no TeX installation, a file changed on disk while it was being
 * edited, an export finished. Each has an id; showing an id again replaces it.
 */

import { clear, h } from './dom.ts';

export interface NoticeAction {
  label: string;
  /** `hadKeyboard`: the button had the keyboard when it was pressed, as with a key or by VoiceOver. */
  run(hadKeyboard?: boolean): void;
  /** The action closes the notice (default true). */
  closes?: boolean;
  testId?: string;
  /** The default action, drawn in the accent colour. */
  primary?: boolean;
  /** A click leaves the keyboard where it is, such as in the AI side bar's input. */
  keepsKeyboard?: boolean;
}

/** A line of a notice with its own buttons (several files, each with its own Allow or Remove). */
export interface NoticeRow {
  text: string;
  /** Set as `data-path` on the row (tests, and a path to select and copy). */
  path?: string;
  actions: NoticeAction[];
}

export interface Notice {
  id: string;
  tone: 'info' | 'warning' | 'error';
  text: string;
  detail?: string;
  actions?: NoticeAction[];
  rows?: NoticeRow[];
  /** Close by itself after this many ms. */
  timeoutMs?: number;
  /** No close button (the notice goes when its cause does). */
  sticky?: boolean;
  /** The user closed it with its close button. */
  onClose?: () => void;
  /** A progress bar: a fraction from 0 to 1, or null for one that only says work goes on. */
  progress?: number | null;
}

export class Notices {
  readonly element: HTMLElement;
  readonly #items = new Map<string, { el: HTMLElement; timer: ReturnType<typeof setTimeout> | null }>();

  constructor() {
    this.element = h('div', { class: 'notices', 'data-testid': 'notices', role: 'region', 'aria-label': 'Notices' });
    this.element.hidden = true;
  }

  show(n: Notice): void {
    const old = this.#items.get(n.id);
    if (old?.timer) clearTimeout(old.timer);
    const el = old?.el ?? h('div', { class: 'notice', 'data-testid': 'notice', 'data-id': n.id });
    clear(el);
    el.className = `notice ${n.tone}`;
    el.setAttribute('role', n.tone === 'error' ? 'alert' : 'status');
    el.append(h('span', { class: 'notice-text', 'data-testid': 'notice-text' }, n.text));
    if (n.detail) el.append(h('span', { class: 'notice-detail muted', 'data-testid': 'notice-detail' }, n.detail));
    if (n.progress !== undefined) el.append(progressBar(n.progress));
    el.append(h('span', { class: 'spacer' }));
    const button = (a: NoticeAction): HTMLElement =>
      h('button', {
        class: a.primary ? 'notice-action primary' : 'notice-action',
        'data-testid': a.testId ?? 'notice-action',
        onmousedown: a.keepsKeyboard && ((e) => e.preventDefault()),
        onclick: (e) => {
          const hadKeyboard = document.activeElement === e.currentTarget;
          if (a.closes !== false) this.close(n.id);
          a.run(hadKeyboard);
        },
      }, a.label);
    for (const a of n.actions ?? []) el.append(button(a));
    if (n.rows?.length) {
      el.classList.add('has-rows');
      const list = h('ul', { class: 'notice-rows' });
      for (const r of n.rows) {
        list.append(h('li', { class: 'notice-row', 'data-testid': 'notice-row', ...(r.path ? { 'data-path': r.path } : {}) }, h('span', { class: 'notice-row-text' }, r.text), ...r.actions.map(button)));
      }
      el.append(list);
    }
    if (!n.sticky) {
      el.append(h('button', { class: 'notice-close', 'data-testid': 'notice-close', title: 'Close', 'aria-label': 'Close', onclick: () => {
        this.close(n.id);
        n.onClose?.();
      } }, '×'));
    }
    if (!old) this.element.append(el);
    const timer = n.timeoutMs ? setTimeout(() => this.close(n.id), n.timeoutMs) : null;
    this.#items.set(n.id, { el, timer });
    this.element.hidden = false;
  }

  has(id: string): boolean {
    return this.#items.has(id);
  }

  /**
   * Move a shown notice's progress bar and change its detail, in place: its buttons stay the same
   * elements, so a click under way is not lost. False if the notice has no progress bar.
   */
  progress(id: string, fraction: number | null, detail?: string): boolean {
    const el = this.#items.get(id)?.el;
    const bar = el?.querySelector<HTMLProgressElement>('progress.notice-progress');
    if (!el || !bar) return false;
    setProgress(bar, fraction);
    const d = el.querySelector('.notice-detail');
    if (d && detail !== undefined) d.textContent = detail;
    return true;
  }

  close(id: string): void {
    const item = this.#items.get(id);
    if (!item) return;
    if (item.timer) clearTimeout(item.timer);
    item.el.remove();
    this.#items.delete(id);
    this.element.hidden = this.#items.size === 0;
  }

  /** Close every notice whose id starts with `prefix`. */
  closeAll(prefix = ''): void {
    for (const id of [...this.#items.keys()]) if (id.startsWith(prefix)) this.close(id);
  }
}

function progressBar(fraction: number | null): HTMLProgressElement {
  const bar = h('progress', { class: 'notice-progress', 'data-testid': 'notice-progress', max: 1 });
  setProgress(bar, fraction);
  return bar;
}

function setProgress(bar: HTMLProgressElement, fraction: number | null): void {
  if (fraction === null) bar.removeAttribute('value');
  else bar.value = Math.min(1, Math.max(0, fraction));
}
