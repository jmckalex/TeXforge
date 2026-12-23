/**
 * A press with the platform's modifier on a page and a drag (docs/08 §6, "From a drag on the
 * pages"): while the button is down, the text from where it began to where the pointer is is
 * highlighted on the pages, which scroll when the pointer goes past their upper or lower edge; at
 * the release that text is handed to the host with its source lines (page-select.ts), and the
 * highlight stays until the next press on a page or until its pages are drawn anew. Escape ends a
 * drag, and so does a page of the highlight drawn anew during it. A press without the modifier,
 * and a click with it (within 4 px), are left as they are.
 *
 * The pure parts (hit test, rectangles, text with places) are in page-select.ts.
 */
import type { ViewerController } from './controller.ts';
import type { PageLink } from './links.ts';
import { charAt, highlightText, orderOf, rectsOf, type CharAt, type Highlight, type PagePart } from './page-select.ts';
import { isMac, type ViewerView } from './view.ts';

export interface DragSelectOptions {
  view: ViewerView;
  controller: ViewerController;
  /** At the release. False: the text where the drag began has no place of its own in the sources. */
  select(page: Highlight): boolean | Promise<boolean>;
  /** What a click with the modifier does at a place of a page (display points), or on a link there. */
  click(index: number, x: number, y: number, link: PageLink | null): void;
}

/** A press becomes a drag when the pointer has moved farther than this (CSS pixels). */
const THRESHOLD = 4;
/** The scroll of each frame with the pointer `past` pixels beyond an edge. */
const speed = (past: number): number => Math.min(60, 4 + past / 3);

/** A page, and a point of it in display points. */
interface Point {
  index: number;
  x: number;
  y: number;
}

type Part = PagePart & { version: number };

interface Drag {
  start: Point & { link: PageLink | null };
  /** Where the press was, then where the pointer is (client coordinates). */
  pressX: number;
  pressY: number;
  clientX: number;
  clientY: number;
  /** Moved past the threshold: a drag, not a click. */
  moved: boolean;
  /** The button is up. */
  released: boolean;
  /** The pages' text as the drag first had it (null: a page without text). */
  parts: Map<number, Part | null>;
  loading: Map<number, Promise<void>>;
  from: CharAt | null;
  to: CharAt | null;
  /** What had the keyboard when the button went down. */
  focus: HTMLElement | null;
}

/** The element with the keyboard, inside shadow roots too (the editor is in one). */
function focused(): HTMLElement | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el as HTMLElement | null;
}

const outside = (v: number, lo: number, hi: number): number => (v < lo ? lo - v : v > hi ? v - hi : 0);

export class DragSelect {
  readonly #o: DragSelectOptions;
  /** The press or drag going on, or the one whose highlight is on the pages. */
  #drag: Drag | null = null;
  #frame = 0;
  /** A drag ended: the click the browser makes of it is not one. */
  #swallow = false;
  /** The window listeners of a press, while the button is down. */
  #held: AbortController | null = null;
  readonly #all = new AbortController();

  constructor(o: DragSelectOptions) {
    this.#o = o;
    const { scroller } = o.view;
    const signal = this.#all.signal;
    scroller.addEventListener('pointerdown', (ev) => this.#down(ev), { signal });
    // the browser's own selection does not go with the drag
    scroller.addEventListener('selectstart', (ev) => this.#held && ev.preventDefault(), { signal });
    scroller.addEventListener(
      'click',
      (ev) => {
        if (!this.#swallow) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
      },
      { capture: true, signal },
    );
    scroller.addEventListener('scroll', () => this.#dragging() && this.#schedule(), { passive: true, signal });
  }

  /** Pages may have been drawn anew: a drag or highlight of their old drawing ends. */
  pagesChanged(): void {
    const d = this.#drag;
    if (!d?.moved) return; // a press that may yet be a click stays one
    const changed = (i: number): boolean => {
      const part = d.parts.get(i);
      return !!part && this.#o.controller.model.page(i)?.version !== part.version;
    };
    const lo = Math.min(d.from?.page ?? d.start.index, d.to?.page ?? d.start.index);
    const hi = Math.max(d.from?.page ?? d.start.index, d.to?.page ?? d.start.index);
    for (let i = lo; i <= hi; i++) if (changed(i)) return d.released ? this.#clear() : this.#abandon(d);
    // a page it passed and left: taken as it is when it is needed again
    for (const i of d.parts.keys()) {
      if (!changed(i)) continue;
      d.parts.delete(i);
      d.loading.delete(i);
    }
  }

  dispose(): void {
    this.#letGo();
    this.#clear();
    this.#all.abort();
  }

  // ---------------------------------------------------------------- the pointer

  #dragging(): Drag | null {
    const d = this.#drag;
    return d && d.moved && !d.released ? d : null;
  }

  #down(ev: PointerEvent): void {
    const target = ev.target as Element;
    const root = target.closest('.tfv-page') as HTMLElement | null;
    if (!root) return;
    this.#letGo();
    this.#clear();
    this.#swallow = false;
    if (ev.button !== 0 || !(isMac ? ev.metaKey : ev.ctrlKey)) return;
    const index = Number(root.dataset.index);
    const r = root.getBoundingClientRect();
    const zoom = this.#o.controller.layout.zoom;
    // what was selected before is let go, as the press's own default would do
    window.getSelection()?.removeAllRanges();
    this.#drag = {
      start: { index, x: (ev.clientX - r.left) / zoom, y: (ev.clientY - r.top) / zoom, link: this.#o.view.linkAt(target, index) },
      pressX: ev.clientX,
      pressY: ev.clientY,
      clientX: ev.clientX,
      clientY: ev.clientY,
      moved: false,
      released: false,
      parts: new Map(),
      loading: new Map(),
      from: null,
      to: null,
      // (read before the press's default moves the keyboard to the pages)
      focus: focused(),
    };
    this.#held = new AbortController();
    const signal = this.#held.signal;
    const lost = (): void => {
      this.#letGo();
      this.#clear();
    };
    window.addEventListener('pointermove', (e) => ((e.buttons & 1) === 0 ? lost() : this.#move(e)), { signal });
    window.addEventListener('pointerup', (e) => this.#up(e), { signal });
    window.addEventListener('pointercancel', lost, { signal });
    window.addEventListener('blur', lost, { signal });
    // before the editor, which would take Escape for its own
    window.addEventListener('keydown', (e) => this.#key(e), { capture: true, signal });
  }

  #move(ev: PointerEvent): void {
    const d = this.#drag;
    if (!d) return; // ended (Escape, a page drawn anew), the button still down
    d.clientX = ev.clientX;
    d.clientY = ev.clientY;
    if (!d.moved && Math.hypot(ev.clientX - d.pressX, ev.clientY - d.pressY) <= THRESHOLD) return;
    d.moved = true;
    // (a drag is the user's: the view is not moved by a follow of the cursor meanwhile)
    this.#o.controller.userScrolling();
    this.#schedule();
  }

  #up(ev: PointerEvent): void {
    if (ev.button !== 0) return;
    const d = this.#drag;
    this.#letGo();
    if (d && !d.moved) {
      this.#drag = null; // a click: the view's own handler takes it
      return;
    }
    this.#swallow = true;
    setTimeout(() => (this.#swallow = false), 0);
    if (!d) return;
    d.clientX = ev.clientX;
    d.clientY = ev.clientY;
    d.released = true;
    void this.#release(d);
  }

  #key(ev: KeyboardEvent): void {
    const d = this.#dragging();
    if (ev.key !== 'Escape' || !d) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    // (the listeners stay until the button is up: its release is not a click)
    this.#abandon(d);
  }

  /** A drag ends without a change: the marks go, the keyboard is where it was. */
  #abandon(d: Drag): void {
    this.#clear();
    d.focus?.focus({ preventScroll: true });
  }

  /** The window listeners of a press go. */
  #letGo(): void {
    this.#held?.abort();
    this.#held = null;
  }

  /** The drag or highlight ends; the marks go. */
  #clear(): void {
    if (this.#frame) cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    const d = this.#drag;
    this.#drag = null;
    if (d?.moved) this.#o.view.highlight('select', [], this.#o.controller.layout.zoom);
  }

  // ---------------------------------------------------------------- the highlight

  #schedule(): void {
    if (!this.#frame) this.#frame = requestAnimationFrame(() => this.#step());
  }

  /** One frame of a drag: the pages scrolled if the pointer is past an edge, the highlight drawn. */
  #step(): void {
    this.#frame = 0;
    const d = this.#dragging();
    if (!d) return;
    const { scroller } = this.#o.view;
    const r = scroller.getBoundingClientRect();
    const past = d.clientY < r.top ? d.clientY - r.top : d.clientY > r.bottom ? d.clientY - r.bottom : 0;
    if (past !== 0) {
      const before = scroller.scrollTop;
      scroller.scrollTop = before + Math.sign(past) * speed(Math.abs(past));
      if (scroller.scrollTop !== before) {
        this.#o.controller.userScrolling();
        this.#schedule();
      }
    }
    this.#extend(d, this.#pageAt(d.clientX, d.clientY));
  }

  /** The page nearest a point of the window, with the point in its display points. */
  #pageAt(clientX: number, clientY: number): Point | null {
    const { layout } = this.#o.controller;
    const origin = this.#o.view.content.getBoundingClientRect();
    const x = clientX - origin.left;
    const y = clientY - origin.top;
    let best: Point | null = null;
    let distance = Infinity;
    for (let i = 0; i < layout.count; i++) {
      const b = layout.box(i);
      const d = Math.hypot(outside(x, b.x, b.x + b.width), outside(y, b.y, b.y + b.height));
      if (d >= distance) continue;
      best = { index: i, x: (x - b.x) / layout.zoom, y: (y - b.y) / layout.zoom };
      distance = d;
    }
    return best;
  }

  #load(d: Drag, index: number): Promise<void> {
    let p = d.loading.get(index);
    if (!p) d.loading.set(index, (p = this.#read(d, index)));
    return p;
  }

  async #read(d: Drag, index: number): Promise<void> {
    const lines = await this.#o.controller.textOf(index);
    const held = this.#o.controller.model.page(index);
    d.parts.set(index, lines && held ? { index, lines, geometry: held.geometry, sync: held.sync, versions: held.page.versions, version: held.version } : null);
    if (d === this.#dragging()) this.#schedule();
  }

  /** The highlight's ends: where the drag began, and `at`. */
  #extend(d: Drag, at: Point | null): void {
    if (!d.from) {
      const part = d.parts.get(d.start.index);
      if (part === undefined) void this.#load(d, d.start.index);
      const c = part && charAt(part.lines, d.start.x, d.start.y);
      if (c) d.from = { page: d.start.index, ...c };
    }
    if (at) {
      const part = d.parts.get(at.index);
      if (part === undefined) void this.#load(d, at.index);
      const c = part && charAt(part.lines, at.x, at.y);
      if (c) d.to = { page: at.index, ...c };
    }
    this.#paint(d);
  }

  #paint(d: Drag): void {
    const marks: Array<{ index: number; rect: [number, number, number, number] }> = [];
    if (d.from && d.to) {
      const [a, b] = orderOf(d.from, d.to) <= 0 ? [d.from, d.to] : [d.to, d.from];
      for (let i = a.page; i <= b.page; i++) {
        const part = d.parts.get(i);
        if (part === undefined) void this.#load(d, i);
        else if (part) for (const rect of rectsOf(part.lines, i === a.page ? a : null, i === b.page ? b : null)) marks.push({ index: i, rect });
      }
    }
    this.#o.view.highlight('select', marks, this.#o.controller.layout.zoom);
  }

  // ---------------------------------------------------------------- the release

  async #release(d: Drag): Promise<void> {
    const { controller } = this.#o;
    const at = this.#pageAt(d.clientX, d.clientY);
    await Promise.all([this.#load(d, d.start.index), at ? this.#load(d, at.index) : null]);
    if (this.#drag !== d) return; // a new press, or its pages drawn anew
    this.#extend(d, at);
    const { from, to } = d;
    const click = (): void => {
      this.#clear();
      this.#o.click(d.start.index, d.start.x, d.start.y, d.start.link);
    };
    if (!from || !to) return click();
    // the pages of the highlight, and one on each side for the words around it
    const lo = Math.max(0, Math.min(from.page, to.page) - 1);
    const hi = Math.min(controller.layout.count - 1, Math.max(from.page, to.page) + 1);
    const indices = Array.from({ length: hi - lo + 1 }, (_, k) => lo + k);
    await Promise.all(indices.map((i) => this.#load(d, i)));
    if (this.#drag !== d) return;
    this.#paint(d);
    const parts = indices.flatMap((i) => {
      const part = d.parts.get(i);
      if (!part) return [];
      // records and versions as they are now, for a page drawn as it was
      const held = controller.model.page(i);
      return held?.version === part.version ? [{ ...part, sync: held.sync, versions: held.page.versions }] : [part];
    });
    if (!(await this.#o.select(highlightText(parts, from, to, orderOf(from, to) > 0))) && this.#drag === d) click();
  }
}
