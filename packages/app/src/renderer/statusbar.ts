/**
 * The status bar (docs/11 §5): engine, what the session is doing (in a writer's words, kept still
 * while typing: status-words.ts), pages, transient messages, wrap mode, the core process when it
 * is restarting, the active buffer's encoding and line ending.
 *
 * Tests read state from attributes (`data-phase`, `data-epoch`, …), which change without
 * changing what is shown.
 */

import { h } from './dom.ts';

export type StatusField = 'engine' | 'phase' | 'pages' | 'timing' | 'wrap' | 'core' | 'format' | 'message';

const ORDER: StatusField[] = ['engine', 'phase', 'pages', 'timing', 'message', 'wrap', 'format', 'core'];

export class StatusBar {
  readonly element: HTMLElement;
  readonly #fields = new Map<StatusField, HTMLElement>();

  constructor() {
    this.element = h('footer', { class: 'statusbar', 'data-testid': 'statusbar', role: 'status' });
    for (const f of ORDER) {
      const el = h('span', { class: `sf sf-${f}`, 'data-testid': `status-${f}` });
      if (f === 'message') this.element.append(h('span', { class: 'spacer' }));
      el.hidden = true;
      this.#fields.set(f, el);
      this.element.append(el);
    }
  }

  set(field: StatusField, text: string, title = '', attrs: Record<string, string> = {}): void {
    const el = this.#fields.get(field)!;
    if (el.textContent !== text) el.textContent = text;
    if (el.title !== title) el.title = title;
    el.hidden = text === '';
    this.attrs(field, attrs);
  }

  /** The end of the last message of `flash`. */
  #flashed: ReturnType<typeof setTimeout> | undefined;

  /** A message for a moment: gone after `ms`, unless another has taken its place. */
  flash(text: string, ms = 8000): void {
    this.set('message', text, text);
    // (the same words said again stay their whole time)
    clearTimeout(this.#flashed);
    this.#flashed = setTimeout(() => this.unflash(text), ms);
  }

  /** Takes a message of `flash` back, if it is still the one shown. */
  unflash(text: string): void {
    if (this.#fields.get('message')!.textContent === text) this.set('message', '');
  }

  /** Set attributes only: nothing visible changes. `'bar'` is the status bar itself. */
  attrs(field: StatusField | 'app', attrs: Record<string, string>): void {
    const el = field === 'app' ? this.element : this.#fields.get(field)!;
    for (const [k, v] of Object.entries(attrs)) if (el.getAttribute(k) !== v) el.setAttribute(k, v);
  }
}
