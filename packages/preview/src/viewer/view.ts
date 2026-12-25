/**
 * The viewer's DOM: a scrolling area with absolutely placed page boxes, each holding its bitmaps
 * (canvases drawn by the CPU, each composited from its own buffer: `layer2d`),
 * an SVG image for sessions that send SVG, a transparent text layer for selection and copy, a link
 * layer, highlights and an error badge. It implements the
 * controller's `Surface` and turns the user's gestures into controller calls.
 *
 * Every change the controller asks for is made at once, in the task that asked: the browser shows
 * all of a task's DOM changes in the same frame, which is what makes a swap of several bitmaps
 * atomic.
 */
import type { TextLine } from '../raster/types.ts';
import type { Layer, PageView, Surface, Viewport } from './controller.ts';
import type { PageLink } from './links.ts';

export interface ViewEvents {
  scrolled(): void;
  /** The user started scrolling (wheel, touch, a key, the scroll bar), as opposed to the viewer. */
  userScrolling?(): void;
  resized(): void;
  pinch(factor: number, around: { x: number; y: number }): void;
  /** A click with the platform's modifier on a page, in display points. */
  inverse(index: number, x: number, y: number): void;
  /** A right click on a page, in display points (the preview's context menu); true if it was taken (the browser's menu does not show). */
  contextMenu?(index: number, x: number, y: number): boolean;
  link(index: number, link: PageLink, modifier: boolean): void;
}

type MarkKind = 'cursor' | 'find' | 'find-current' | 'select';

interface PageEl {
  root: HTMLDivElement;
  layers: HTMLDivElement;
  text: HTMLDivElement;
  links: HTMLDivElement;
  marks: HTMLDivElement;
  svg: HTMLImageElement | null;
  svgVersion: number | null;
  badge: HTMLDivElement | null;
  label: HTMLDivElement;
  linkData: readonly PageLink[];
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

const px = (v: number): string => `${v}px`;

/**
 * The 2D context of a canvas that shows a worker's bitmap: drawn by the CPU, opaque. Such a canvas
 * is composited directly from its one shared buffer; an accelerated one (the default) or a
 * `bitmaprenderer` one costs GPU memory several times the bitmap's size (handover/app-memory.md).
 */
export function layer2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  return canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
}

const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

export class ViewerView implements Surface {
  readonly scroller: HTMLDivElement;
  readonly content: HTMLDivElement;
  readonly #pages = new Map<number, PageEl>();
  readonly #marks = new Map<MarkKind, ReadonlyArray<{ index: number; rect: [number, number, number, number] }>>();
  readonly #markTimers = new Map<MarkKind, ReturnType<typeof setTimeout>>();
  #zoom = 1;
  #scale = 1;
  readonly #events: ViewEvents;
  readonly #resize: ResizeObserver;
  /** Stops the watch on the device pixel ratio. */
  readonly #unwatch = new AbortController();
  readonly #measure: CanvasRenderingContext2D | null;
  /**
   * A double click on a page goes to its source, as a click with the modifier does: set while the
   * pages are a graphics file's drawing (docs/21), where a double click has no word to select.
   */
  doubleClickToSource = false;

  constructor(parent: HTMLElement, events: ViewEvents) {
    this.#events = events;
    this.scroller = el('div', 'tfv-scroll', { 'data-testid': 'viewer-scroll', tabindex: '0' });
    this.content = el('div', 'tfv-content');
    this.scroller.append(this.content);
    parent.append(this.scroller);
    this.#measure = document.createElement('canvas').getContext('2d');
    this.scroller.addEventListener('scroll', () => events.scrolled(), { passive: true });
    // What starts a scroll of the user's own (the controller then stops treating a smooth scroll
    // of its own as its own).
    const user = (): void => events.userScrolling?.();
    this.scroller.addEventListener('wheel', (ev) => !ev.ctrlKey && user(), { passive: true });
    this.scroller.addEventListener('touchstart', user, { passive: true });
    this.scroller.addEventListener('pointerdown', user, { passive: true });
    this.scroller.addEventListener('keydown', (ev) => SCROLL_KEYS.has(ev.key) && user(), { passive: true });
    this.#resize = new ResizeObserver(() => events.resized());
    this.#resize.observe(this.scroller);
    this.#watchPixelRatio();
    this.scroller.addEventListener(
      'wheel',
      (ev) => {
        if (!ev.ctrlKey) return; // a trackpad pinch arrives as ctrl + wheel
        ev.preventDefault();
        const r = this.scroller.getBoundingClientRect();
        const dy = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
        events.pinch(Math.exp(-dy * 0.01), { x: ev.clientX - r.left, y: ev.clientY - r.top });
      },
      { passive: false },
    );
    this.scroller.addEventListener('click', (ev) => this.#click(ev));
    this.scroller.addEventListener('dblclick', (ev) => this.#doubleClick(ev));
    this.scroller.addEventListener('contextmenu', (ev) => this.#contextMenu(ev));
  }

  // ---------------------------------------------------------------- Surface

  viewport(): Viewport {
    const s = this.scroller;
    return { top: s.scrollTop, left: s.scrollLeft, width: s.clientWidth, height: s.clientHeight };
  }

  dpr(): number {
    return window.devicePixelRatio || 1;
  }

  setContent(width: number, height: number): void {
    this.content.style.width = px(width);
    this.content.style.height = px(height);
  }

  lockHorizontal(locked: boolean): void {
    // overflow-x: hidden (viewer.css): the user cannot scroll across; scrollTo still can
    this.scroller.classList.toggle('tfv-hlock', locked);
    this.scroller.dataset['hlock'] = String(locked);
  }

  scrollTo(top: number, left: number | null, smooth: boolean): void {
    const opts: ScrollToOptions = { top, behavior: smooth ? 'smooth' : 'instant' };
    if (left !== null) opts.left = left;
    this.scroller.scrollTo(opts);
  }

  place(view: PageView): void {
    let p = this.#pages.get(view.index);
    if (!p) {
      const root = el('div', 'tfv-page', { 'data-testid': 'viewer-page', 'data-index': String(view.index) });
      p = {
        root,
        layers: el('div', 'tfv-layers'),
        text: el('div', 'tfv-text'),
        links: el('div', 'tfv-links'),
        marks: el('div', 'tfv-marks'),
        svg: null,
        svgVersion: null,
        badge: null,
        label: el('div', 'tfv-label'),
        linkData: [],
      };
      root.append(p.layers, p.marks, p.text, p.links, p.label);
      this.#pages.set(view.index, p);
    }
    const { root } = p;
    if (!root.isConnected) this.content.append(root);
    const s = root.style;
    s.left = px(view.box.x);
    s.top = px(view.box.y);
    s.width = px(view.box.width);
    s.height = px(view.box.height);
    root.dataset.state = view.state;
    root.classList.toggle('empty', view.state === 'empty');
    p.label.textContent = view.state === 'empty' ? `page ${view.index + 1}` : '';
    if (view.error) {
      if (!p.badge) {
        p.badge = el('div', 'tfv-badge', { 'data-testid': 'viewer-error' });
        p.badge.textContent = '!';
        root.append(p.badge);
      }
      p.badge.title = view.error;
    } else if (p.badge) {
      p.badge.remove();
      p.badge = null;
    }
    this.#placeSvg(p, view.svg);
    this.#renderMarks(view.index);
  }

  remove(index: number): void {
    const p = this.#pages.get(index);
    if (!p) return;
    p.root.remove();
    this.#pages.delete(index);
    if (p.svg?.src.startsWith('blob:')) URL.revokeObjectURL(p.svg.src);
  }

  setLayers(index: number, layers: readonly Layer[], scale: number): void {
    this.#scale = scale;
    const p = this.#pages.get(index);
    if (!p) return;
    const dpr = this.dpr();
    const box = p.layers;
    layers.forEach((layer, i) => {
      const canvas = this.#canvasOf(layer);
      const k = scale / layer.scale / dpr;
      const s = canvas.style;
      s.left = px(layer.rect.x * k);
      s.top = px(layer.rect.y * k);
      s.width = px(layer.rect.width * k);
      s.height = px(layer.rect.height * k);
      canvas.dataset.version = String(layer.version);
      canvas.dataset.scale = String(layer.scale);
      if (box.children[i] !== canvas) box.insertBefore(canvas, box.children[i] ?? null);
    });
    while (box.children.length > layers.length) box.lastElementChild!.remove();
  }

  release(layer: Layer): void {
    const c = layer.handle as HTMLCanvasElement | null;
    if (c) {
      c.remove();
      c.width = 0;
      c.height = 0;
      layer.handle = null;
    }
    layer.bitmap?.close();
    layer.bitmap = null;
  }

  setText(index: number, lines: readonly TextLine[] | null, zoom: number): void {
    this.#zoom = zoom;
    const p = this.#pages.get(index);
    if (!p) return;
    const frag = document.createDocumentFragment();
    for (const line of lines ?? []) {
      const [x0, y0, x1, y1] = line.bbox;
      const h = (y1 - y0) * zoom;
      const w = (x1 - x0) * zoom;
      if (h <= 0 || w <= 0 || line.text.trim() === '') continue;
      const span = document.createElement('span');
      span.textContent = line.text + '\n';
      const s = span.style;
      s.left = px(x0 * zoom);
      s.top = px(y0 * zoom);
      s.fontSize = px(h);
      if (this.#measure) {
        this.#measure.font = `${h}px sans-serif`;
        const natural = this.#measure.measureText(line.text).width;
        if (natural > 0) s.transform = `scaleX(${w / natural})`;
      }
      frag.append(span);
    }
    p.text.replaceChildren(frag);
  }

  setLinks(index: number, links: readonly PageLink[] | null, zoom: number): void {
    this.#zoom = zoom;
    const p = this.#pages.get(index);
    if (!p) return;
    p.linkData = links ?? [];
    p.links.replaceChildren(
      ...p.linkData.map((l, i) => {
        const a = el('div', 'tfv-link', { 'data-link': String(i), role: 'link' });
        a.title = l.target.kind === 'uri' ? l.target.uri : l.target.kind === 'named' ? `go to ${l.target.name}` : l.target.kind === 'page' ? 'go to page' : `unsupported link (${l.target.what})`;
        const s = a.style;
        s.left = px(l.rect[0] * zoom);
        s.top = px(l.rect[1] * zoom);
        s.width = px((l.rect[2] - l.rect[0]) * zoom);
        s.height = px((l.rect[3] - l.rect[1]) * zoom);
        return a;
      }),
    );
  }

  highlight(kind: MarkKind, marks: ReadonlyArray<{ index: number; rect: [number, number, number, number] }>, zoom: number, ms?: number): void {
    this.#zoom = zoom;
    const old = this.#marks.get(kind) ?? [];
    this.#marks.set(kind, marks);
    const touched = new Set([...old.map((m) => m.index), ...marks.map((m) => m.index)]);
    for (const i of touched) this.#renderMarks(i);
    const t = this.#markTimers.get(kind);
    if (t) clearTimeout(t);
    if (ms && ms > 0) {
      this.#markTimers.set(
        kind,
        setTimeout(() => {
          this.#markTimers.delete(kind);
          for (const m of this.#marks.get(kind) ?? []) this.#pages.get(m.index)?.marks.querySelectorAll(`.tfv-mark-${kind}`).forEach((e) => e.classList.add('fading'));
          setTimeout(() => this.highlight(kind, [], this.#zoom), 400);
        }, ms),
      );
    }
  }

  afterFrame(callback: () => void): void {
    requestAnimationFrame(() => {
      // A message posted from an animation-frame callback is delivered after that frame's
      // style, layout, paint and commit: the frame showing the change has been produced.
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.close();
        callback();
      };
      ch.port2.postMessage(0);
    });
  }

  // ---------------------------------------------------------------- for the pane and the tests

  pageElement(index: number): HTMLDivElement | null {
    return this.#pages.get(index)?.root ?? null;
  }

  /** The link whose area `target` lies in, on page `index`, or null. */
  linkAt(target: Element, index: number): PageLink | null {
    const a = target.closest('.tfv-link') as HTMLElement | null;
    return (a && this.#pages.get(index)?.linkData[Number(a.dataset.link)]) || null;
  }

  /** The page under a point of the viewport (client coordinates), with the point in display points. */
  pageAtClient(clientX: number, clientY: number): { index: number; x: number; y: number } | null {
    for (const [index, p] of this.#pages) {
      const r = p.root.getBoundingClientRect();
      if (clientX >= r.left && clientX < r.right && clientY >= r.top && clientY < r.bottom) {
        return { index, x: (clientX - r.left) / this.#zoomOf(), y: (clientY - r.top) / this.#zoomOf() };
      }
    }
    return null;
  }

  dispose(): void {
    this.#resize.disconnect();
    this.#unwatch.abort();
    for (const t of this.#markTimers.values()) clearTimeout(t);
    for (const i of [...this.#pages.keys()]) this.remove(i);
    this.scroller.remove();
  }

  // ---------------------------------------------------------------- internals

  /**
   * The window moved to a display with another scale factor (a Retina screen and an external one,
   * a projector): the pane keeps its size in CSS pixels, so the resize observer says nothing, but
   * the pages must be drawn at the new scale and the cache's cap follows the screen. The
   * controller takes it as a resize. A media query holds for one ratio, so it is renewed at each
   * change.
   */
  #watchPixelRatio(): void {
    if (typeof matchMedia !== 'function') return;
    const query = matchMedia(`(resolution: ${this.dpr()}dppx)`);
    query.addEventListener(
      'change',
      () => {
        this.#events.resized();
        this.#watchPixelRatio();
      },
      { once: true, signal: this.#unwatch.signal },
    );
  }

  #zoomOf(): number {
    return this.#scale / this.dpr();
  }

  #canvasOf(layer: Layer): HTMLCanvasElement {
    let c = layer.handle as HTMLCanvasElement | null;
    if (c) return c;
    c = document.createElement('canvas');
    c.className = 'tfv-layer';
    c.width = layer.rect.width;
    c.height = layer.rect.height;
    const bitmap = layer.bitmap;
    if (bitmap) {
      // A canvas drawn by the CPU (willReadFrequently) is composited as it is, from one buffer the
      // GPU reads. A `bitmaprenderer` canvas holding the same bitmap is painted into the page's
      // tiles as an image instead: the GPU process uploaded every bitmap shown into its image
      // caches (256 MB each, kept for a minute) and rasterised tiles from it, which made it about
      // 1 GB while typing (handover/app-memory.md).
      layer2d(c).drawImage(bitmap, 0, 0);
      bitmap.close();
      layer.bitmap = null;
    }
    layer.handle = c;
    return c;
  }

  #placeSvg(p: PageEl, svg: PageView['svg']): void {
    if (!svg) {
      if (p.svg) {
        p.svg.remove();
        p.svg = null;
        p.svgVersion = null;
      }
      return;
    }
    if (p.svgVersion === svg.version) return;
    p.svgVersion = svg.version;
    const url = URL.createObjectURL(new Blob([svg.bytes as Uint8Array<ArrayBuffer>], { type: 'image/svg+xml' }));
    const img = el('img', 'tfv-svg', { alt: '', draggable: 'false' });
    img.src = url;
    // No flash: the old image stays until the new one is decoded.
    void img.decode().catch(() => undefined).then(() => {
      if (p.svgVersion !== svg.version) {
        URL.revokeObjectURL(url);
        return;
      }
      const old = p.svg;
      p.svg = img;
      p.root.insertBefore(img, p.layers);
      if (old) {
        old.remove();
        URL.revokeObjectURL(old.src);
      }
    });
  }

  #renderMarks(index: number): void {
    const p = this.#pages.get(index);
    if (!p) return;
    const z = this.#zoom;
    const frag = document.createDocumentFragment();
    for (const [kind, marks] of this.#marks) {
      for (const m of marks) {
        if (m.index !== index) continue;
        const d = el('div', `tfv-mark tfv-mark-${kind}`, { 'data-testid': `viewer-mark-${kind}` });
        const s = d.style;
        s.left = px(m.rect[0] * z - 1);
        s.top = px(m.rect[1] * z - 1);
        s.width = px((m.rect[2] - m.rect[0]) * z + 2);
        s.height = px((m.rect[3] - m.rect[1]) * z + 2);
        frag.append(d);
      }
    }
    p.marks.replaceChildren(frag);
  }

  #click(ev: MouseEvent): void {
    const target = ev.target as HTMLElement;
    const pageRoot = target.closest('.tfv-page') as HTMLElement | null;
    if (!pageRoot) return;
    const index = Number(pageRoot.dataset.index);
    const modifier = isMac ? ev.metaKey : ev.ctrlKey;
    const linkEl = target.closest('.tfv-link') as HTMLElement | null;
    if (linkEl) {
      const link = this.#pages.get(index)?.linkData[Number(linkEl.dataset.link)];
      if (link) {
        ev.preventDefault();
        this.#events.link(index, link, modifier);
        return;
      }
    }
    if (!modifier) return;
    // Do not take a click that ends a text selection.
    if (window.getSelection()?.type === 'Range') return;
    const r = pageRoot.getBoundingClientRect();
    const z = this.#zoomOf();
    ev.preventDefault();
    this.#events.inverse(index, (ev.clientX - r.left) / z, (ev.clientY - r.top) / z);
  }

  #contextMenu(ev: MouseEvent): void {
    const pageRoot = (ev.target as HTMLElement).closest('.tfv-page') as HTMLElement | null;
    if (!pageRoot || !this.#events.contextMenu) return;
    const r = pageRoot.getBoundingClientRect();
    const z = this.#zoomOf();
    if (this.#events.contextMenu(Number(pageRoot.dataset.index), (ev.clientX - r.left) / z, (ev.clientY - r.top) / z)) ev.preventDefault();
  }

  #doubleClick(ev: MouseEvent): void {
    // with the modifier, each of its clicks went to the source already
    if (!this.doubleClickToSource || (isMac ? ev.metaKey : ev.ctrlKey)) return;
    const target = ev.target as HTMLElement;
    const pageRoot = target.closest('.tfv-page') as HTMLElement | null;
    if (!pageRoot || target.closest('.tfv-link')) return;
    const r = pageRoot.getBoundingClientRect();
    const z = this.#zoomOf();
    ev.preventDefault();
    // the word a double click selects on a page with text (a PostScript file's)
    window.getSelection()?.removeAllRanges();
    this.#events.inverse(Number(pageRoot.dataset.index), (ev.clientX - r.left) / z, (ev.clientY - r.top) / z);
  }
}
