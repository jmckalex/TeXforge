/**
 * What the preview shows while it has no page (docs/08 §4, "Before the first page"): a spinner
 * with a line saying what TeXforge is doing, a failure with a way to its explanation, or a quiet
 * line. The words and when to show them are the application's (app/src/renderer/preview-progress.ts,
 * from the session's own status messages); this is only their place in the pane, over the pages'
 * area, and the pane's side of the question it needs answered: is a page on screen yet?
 *
 * - **No flash.** The panel stays over the pages' area until a page held is drawn on screen
 *   (`pagesShown`), so the spinner gives way to the page itself, never to a white box.
 * - **No layout jump.** It is laid over the pages' area: nothing under it moves when it goes.
 * - **VoiceOver.** The words are announced from a live region that is always in the page
 *   (`role="status"`, polite), so they are read when the panel appears; the seconds counted
 *   are not in it, so they are not read out every second.
 * - **Reduce Motion.** The spinner is a still indicator (progress.css).
 *
 * No timers here: the application sends the words again when the seconds change, and nothing at
 * all while the window is hidden.
 */
import './progress.css';

import type { ViewerController } from './controller.ts';

/**
 * Whether the pane shows a page: `empty`, it holds none; `drawing`, it holds a page in view that
 * is not drawn yet; `shown`, a page is on screen (or nothing held is in view, as when the pages
 * shown are the placeholders of pages still to come).
 */
export type PagesShown = 'empty' | 'drawing' | 'shown';

export interface ProgressAction {
  label: string;
  /** For tests: `data-action`. */
  id: string;
  run(): void;
}

export interface ProgressView {
  /** busy: a spinner; error: the run stopped before a page; quiet: nothing is under way. */
  tone: 'busy' | 'error' | 'quiet';
  /** What TeXforge is doing, or what went wrong. */
  title: string;
  /** A second line: how often and how long, or the error's own words; '' for none. */
  note: string;
  /** How long it has been going on ("12 s"); '' while it is short. Not announced. */
  elapsed: string;
  actions: readonly ProgressAction[];
}

/** The pane's answer for its controller, given what it answered last (`was`). */
export function pagesShown(c: ViewerController, was: PagesShown | null = null): PagesShown {
  const model = c.model;
  if (model.pages().next().done) return 'empty';
  // Once a page is up, only the pages' going away matters: scrolling to a page not drawn yet is the
  // viewer's own business, not a wait (and this keeps the check to one call while typing).
  if (was === 'shown') return 'shown';
  const vis = c.visibleRange();
  if (!vis) return 'shown';
  let held = false;
  for (let i = vis.first; i <= vis.last; i++) {
    const p = model.page(i);
    if (!p) continue;
    held = true;
    if (p.error !== null || p.page.output.kind === 'svg') return 'shown';
    if (c.visibleCoverage(i)?.covered) return 'shown';
  }
  return held ? 'drawing' : 'shown';
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

export class ProgressPanel {
  readonly element: HTMLDivElement;
  readonly #live: HTMLDivElement;
  readonly #indicator: HTMLDivElement;
  readonly #title: HTMLParagraphElement;
  readonly #note: HTMLParagraphElement;
  readonly #elapsed: HTMLParagraphElement;
  readonly #actions: HTMLDivElement;
  readonly #changed: (s: PagesShown) => void;
  #view: ProgressView | null = null;
  #pages: PagesShown | null = null;
  #actionsKey = '';
  #liveText = '';
  #liveTimer: ReturnType<typeof setTimeout> | null = null;

  /** `changed` hears each new answer of `check`. */
  constructor(parent: HTMLElement, changed: (s: PagesShown) => void) {
    this.#changed = changed;
    this.element = el('div', 'tfv-progress', { 'data-testid': 'viewer-progress' });
    this.element.hidden = true;
    const box = el('div', 'tfv-progress-box');
    this.#indicator = el('div', 'tfv-progress-indicator', { 'aria-hidden': 'true' });
    // the words are read from the live region below; these are what is seen
    const words = el('div', 'tfv-progress-words', { 'aria-hidden': 'true' });
    this.#title = el('p', 'tfv-progress-title', { 'data-testid': 'viewer-progress-title' });
    this.#note = el('p', 'tfv-progress-note', { 'data-testid': 'viewer-progress-note' });
    words.append(this.#title, this.#note);
    this.#elapsed = el('p', 'tfv-progress-elapsed', { 'data-testid': 'viewer-progress-elapsed' });
    this.#actions = el('div', 'tfv-progress-actions');
    box.append(this.#indicator, words, this.#elapsed, this.#actions);
    this.element.append(box);
    // Always in the page, so that what is put in it is announced (a region that appears with its
    // text is not reliably read).
    this.#live = el('div', 'tfv-progress-live', { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true', 'data-testid': 'viewer-progress-live' });
    parent.append(this.element, this.#live);
  }

  /** What the pane answers now; `changed` hears it when it differs from the last answer. */
  get pages(): PagesShown | null {
    return this.#pages;
  }

  /** Ask the controller again (the pane calls this once a frame while messages and bitmaps arrive). */
  check(c: ViewerController): void {
    const now = pagesShown(c, this.#pages);
    if (now === this.#pages) return;
    this.#pages = now;
    this.#changed(now);
  }

  set(view: ProgressView | null): void {
    const before = this.#view;
    this.#view = view;
    if (!view) {
      if (!before) return;
      this.element.hidden = true;
      this.#announce('');
      return;
    }
    const e = this.element;
    if (e.dataset['tone'] !== view.tone) e.dataset['tone'] = view.tone;
    if (this.#title.textContent !== view.title) this.#title.textContent = view.title;
    if (this.#note.textContent !== view.note) this.#note.textContent = view.note;
    this.#note.hidden = view.note === '';
    if (this.#elapsed.textContent !== view.elapsed) this.#elapsed.textContent = view.elapsed;
    // the buttons are made again only when they change: one with the keyboard's focus stays
    const key = view.actions.map((a) => `${a.id}\n${a.label}`).join('\n');
    if (key !== this.#actionsKey) {
      this.#actionsKey = key;
      this.#actions.replaceChildren(
        ...view.actions.map((a) => {
          const b = el('button', 'tfv-progress-action', { type: 'button', 'data-testid': 'viewer-progress-action', 'data-action': a.id });
          b.textContent = a.label;
          b.addEventListener('click', () => this.#run(a.id));
          return b;
        }),
      );
    }
    this.#actions.hidden = view.actions.length === 0;
    if (e.hidden) e.hidden = false;
    this.#announce(view.note ? `${view.title} ${view.note}` : view.title);
  }

  dispose(): void {
    if (this.#liveTimer) clearTimeout(this.#liveTimer);
    this.element.remove();
    this.#live.remove();
  }

  /** The action of that id in the view now (its function may have been replaced since the button was made). */
  #run(id: string): void {
    this.#view?.actions.find((a) => a.id === id)?.run();
  }

  /** Into the live region; only a change of words is announced, after the panel has appeared. */
  #announce(text: string): void {
    if (text === this.#liveText) return;
    this.#liveText = text;
    if (this.#liveTimer) clearTimeout(this.#liveTimer);
    this.#liveTimer = null;
    if (text === '') {
      this.#live.textContent = '';
      return;
    }
    // a moment later than the panel, so that the change is the region's own and is read
    this.#liveTimer = setTimeout(() => {
      this.#liveTimer = null;
      this.#live.textContent = this.#liveText;
    }, 50);
  }
}
