/**
 * The preview pane the shell mounts (`@texforge/preview/pane`): the viewer of docs/08 §3–6 behind
 * the shell's `PreviewPane` interface (packages/app/src/renderer/panes.ts), which it satisfies
 * structurally without importing the app.
 *
 * It owns the raster workers, a toolbar (zoom, fit, horizontal lock, two-up, follow, find, inspector), the find
 * bar, the confirmation for external links, and the session inspector. Everything else is the
 * controller's (viewer/controller.ts) and the DOM surface's (viewer/view.ts).
 *
 * This module and what it imports never load MuPDF: that happens only in the workers
 * (`@texforge/preview/worker`, served as `raster-worker.js` beside the page).
 */
import './viewer/viewer.css';
import './viewer/layout/thumbnails.css';

import type { FileId, Request, SessionMessage, View } from '@texforge/protocol';
import type { MapLine } from './viewer/anchor.ts';
import { now, ViewerController, type Metric, type SourcePoint } from './viewer/controller.ts';
import { DragSelect } from './viewer/drag-select.ts';
import { Inspector } from './viewer/inspector.ts';
import { stepZoom, type Spread, type ZoomMode } from './viewer/layout.ts';
import { ThumbnailStrip } from './viewer/layout/thumbnails.ts';
import type { PreviewViewApi, PreviewViewState } from './viewer/layout/view-state.ts';
import type { PageLink } from './viewer/links.ts';
import type { Highlight } from './viewer/page-select.ts';
import { NIGHT_FILTER, Peek, type PeekAnswer, type PeekRequest } from './viewer/peek.ts';
import { defaultWorkerCount, WorkerPool, type RasterPool } from './viewer/pool.ts';
import { ProgressPanel, type PagesShown, type ProgressView } from './viewer/progress.ts';
import { isMac, ViewerView } from './viewer/view.ts';

/** What the pane needs of the shell: `PreviewHost` in packages/app/src/renderer/panes.ts, plus optional extras. */
export interface PreviewPaneHost {
  send(message: View | Request): void;
  reveal(file: FileId, line: number, column?: number): void;
  /**
   * Select in the editor the source of what a drag over the pages highlighted (viewer/drag-select.ts).
   * False: the text where it began has no place of its own in the sources, and the pane does what a
   * click there does.
   */
  select?(page: Highlight): Promise<boolean>;
  /**
   * Open a URL in the system browser. The shell does it (only the main process can), and main
   * asks the user first, in a native dialog (docs/11 §3: trust is granted by main, never on the
   * renderer's word), so the pane does not ask as well. Absent: the pane says the link cannot be
   * opened here and offers to copy the address.
   */
  openExternal?(url: string): void;
  /**
   * Carry a source line between file versions (anchor.ts); the editor has the history for it.
   * Used when `PreviewPaneOptions.mapLine` is not given.
   */
  mapLine?: MapLine;
  /** Whether a page is on screen yet, each time that changes (viewer/progress.ts `pagesShown`). */
  pagesShown?(state: PagesShown): void;
  /**
   * A right click on a page: what it is on in the source (controller.ts `placeUnder`: the line
   * under the point, and the page's lines). The host shows a menu for it (the window's: Edit
   * Picture, docs/22 §3.1) and returns true, or false to leave the click alone. Absent: no menu.
   */
  contextMenu?(point: SourcePoint): boolean;
}

/** Commands the shell's menus send to the preview. */
export type PreviewCommand =
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-actual'
  | 'zoom-fit-width'
  | 'zoom-fit-page'
  | 'find'
  | 'toggle-follow'
  // the spread and the thumbnails strip (handover/project-tools.md)
  | 'spread-single'
  | 'spread-pairs'
  | 'spread-book'
  | 'toggle-thumbnails'
  // the session inspector: a panel for bug reports (View → Session Inspector)
  | 'toggle-inspector'
  // the horizontal lock: a zoomed page scrolls only up and down (controller.setHorizontalLock)
  | 'toggle-horizontal-lock'
  // back and forward through the internal links followed (docs/08 §5)
  | 'go-back'
  | 'go-forward';

export interface PreviewPaneOptions {
  /** The raster worker's script (default: `raster-worker.js` beside the page). */
  workerUrl?: string | URL;
  workers?: number;
  /** Carry a source line between file versions, for scroll anchoring (anchor.ts). The editor has the history for it. */
  mapLine?: MapLine;
  cacheBytes?: number;
  zoom?: ZoomMode;
  spread?: Spread;
  horizontalLock?: boolean;
  /** The margin round the pages, CSS px (the picture window's room beside its page). */
  padding?: number;
}

/** The structural shape of the shell's `PreviewPane`. */
export interface PreviewPaneLike {
  mount(element: HTMLElement): void;
  receive(message: SessionMessage): void;
  focus(): void;
  dispose(): void;
  /** A menu command; false if it did nothing. */
  command(name: PreviewCommand): boolean;
  /** Whether the preview follows the cursor (the toolbar's Follow). */
  readonly follow: boolean;
  /** Scroll to a page (0-based), its top near the top of the viewport. */
  goToPage(index: number): void;
  /** Find `text` on page `index` and ask the session for its source (inverse search); false if not found. */
  locate(index: number, text: string): Promise<boolean>;
  /** Whether a double click on a page goes to its source (a graphics file's drawing; off for a document's pages, whose words it selects). */
  setDoubleClickToSource?(on: boolean): void;
  /**
   * The top (display points) of each heading on its page, found by its text (the last match, as
   * a table of contents comes first), or null where it is not found.
   */
  headingTops(entries: ReadonlyArray<{ page: number; titles: readonly string[] }>): Promise<Array<number | null>>;
  /** The top of a forward-search hit in display points, or null if its page is not held. */
  hitTop(page: number, rect: readonly [number, number, number, number]): number | null;
  /** What to show while no page is: a spinner and words, a failure, a quiet line, or nothing (viewer/progress.ts). */
  progress?(view: ProgressView | null): void;
  /**
   * A picture of a reference's target, cut from its page, for a hover preview elsewhere (the
   * editor's; viewer/peek.ts): found by a destination, the label's source lines or a forward-search
   * hit; or why there is none.
   */
  peek?(request: PeekRequest): Promise<PeekAnswer>;
  /** Where the view is: the page (0-based) at its top and the view's top left on it, in points; null with no page. */
  place?(): { page: number; x: number; y: number } | null;
  /**
   * Go back to a place from an earlier session: at once if its page is there, else as soon as it
   * arrives, unless the user scrolls or the viewer moves the view first.
   */
  restorePlace?(place: { page: number; x: number; y: number }): void;
}

export const RASTER_WORKER_FILE = 'raster-worker.js';
export { viewStateOf, type PreviewViewApi, type PreviewViewState } from './viewer/layout/view-state.ts';
export type { PagesShown, ProgressAction, ProgressView } from './viewer/progress.ts';
export type { PeekAnswer, PeekPicture, PeekRequest } from './viewer/peek.ts';
export type { SourceLine, SourcePoint } from './viewer/controller.ts';

export function createPreviewPane(host: PreviewPaneHost, options: PreviewPaneOptions = {}): PreviewPaneLike {
  return new PreviewPane(host, options);
}

/** What tests and the measurements reach through the pane's root element (`texforgeViewer`). */
export interface ViewerDebug {
  controller: ViewerController;
  view: ViewerView;
  metrics: Metric[];
  workers: number;
  readyWorkers(): number;
  /** Sends a message to the session through the shell, as the pane does (tests). */
  send(message: View | Request): void;
  /** The hover previews' pictures (tests and measurements read how many are kept). */
  peek: Peek;
}

function button(label: string, title: string, onClick: () => void, testId?: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.title = title;
  if (testId) b.dataset.testid = testId;
  b.addEventListener('click', onClick);
  return b;
}

class PreviewPane implements PreviewPaneLike, PreviewViewApi {
  readonly #host: PreviewPaneHost;
  readonly #options: PreviewPaneOptions;
  #root!: HTMLDivElement;
  #view!: ViewerView;
  #doubleClickToSource = false;
  #controller!: ViewerController;
  #pool!: RasterPool;
  #inspector!: Inspector;
  /** What is shown while there is no page (viewer/progress.ts). */
  #progress!: ProgressPanel;
  #zoomLabel!: HTMLButtonElement;
  #where!: HTMLSpanElement;
  #followButton!: HTMLButtonElement;
  #spreadButton!: HTMLButtonElement;
  #lockButton!: HTMLButtonElement;
  #findBar: HTMLDivElement | null = null;
  #confirm: HTMLDivElement | null = null;
  #ready = 0;
  #toolbarQueued = false;
  // the thumbnails strip and the remembered view (viewer/layout/)
  #strip: ThumbnailStrip | null = null;
  #thumbsButton: HTMLButtonElement | null = null;
  readonly #viewListeners = new Set<(s: PreviewViewState) => void>();
  #lastViewKey = '';
  /** Pictures of targets for hover previews (viewer/peek.ts). */
  #peek: Peek | null = null;
  /** The drag over the pages with the modifier (viewer/drag-select.ts). */
  #drag: DragSelect | null = null;

  constructor(host: PreviewPaneHost, options: PreviewPaneOptions) {
    this.#host = host;
    this.#options = options;
  }

  mount(element: HTMLElement): void {
    this.#root = document.createElement('div');
    this.#root.className = 'tfv-root';
    this.#root.dataset.testid = 'viewer';
    const toolbar = this.#toolbar();
    this.#root.append(toolbar);
    // the strip and the pages side by side (the strip hidden until asked for)
    const body = document.createElement('div');
    body.className = 'tfv-body';
    this.#root.append(body);
    element.append(this.#root);

    const size = this.#options.workers ?? defaultWorkerCount();
    const url = this.#options.workerUrl ?? new URL(RASTER_WORKER_FILE, document.baseURI);
    // The controller and the pool refer to each other through these closures.
    let controller: ViewerController | null = null;
    this.#pool = new WorkerPool(url, size, {
      message: (m, w) => {
        if (m.type === 'ready') this.#ready++;
        if (this.#strip?.take(m)) return;
        controller?.workerMessage(m, w);
        if (m.type === 'bitmap') this.#queueToolbar();
      },
      restarted: (w) => {
        this.#strip?.restarted(w);
        controller?.workerRestarted(w);
      },
    });
    this.#view = new ViewerView(body, {
      scrolled: () => {
        controller?.scrolled();
        this.#queueToolbar();
      },
      userScrolling: () => controller?.userScrolling(),
      resized: () => controller?.resized(),
      pinch: (f, at) => {
        controller?.pinch(f, at);
        this.#queueToolbar();
      },
      inverse: (i, x, y) => controller?.inverseAt(i, x, y),
      link: (i, l, mod) => this.#link(i, l, mod),
      contextMenu: (i, x, y) => {
        const point = this.#host.contextMenu ? controller?.placeUnder(i, x, y) : null;
        return point ? this.#host.contextMenu!(point) : false;
      },
    });
    this.#view.doubleClickToSource = this.#doubleClickToSource;
    controller = new ViewerController({
      pool: this.#pool,
      surface: this.#view,
      send: (m) => this.#host.send(m),
      mapLine: this.#options.mapLine ?? this.#host.mapLine,
      cacheBytes: this.#options.cacheBytes,
      zoom: this.#options.zoom,
      spread: this.#options.spread,
      horizontalLock: this.#options.horizontalLock,
      ...(this.#options.padding !== undefined ? { padding: this.#options.padding } : {}),
    });
    this.#controller = controller;
    this.#drag = new DragSelect({
      view: this.#view,
      controller,
      select: (page) => this.#host.select?.(page) ?? false,
      // (what the view's own click does: a link's target's source, else the source there)
      click: (i, x, y, link) => (link ? this.#link(i, link, true) : void controller?.inverseAt(i, x, y)),
    });
    this.#peek = new Peek(controller, { mapLine: this.#options.mapLine ?? this.#host.mapLine, dpr: () => this.#view.dpr() });
    this.#inspector = new Inspector(controller.model);
    this.#root.append(this.#inspector.element);
    this.#view.scroller.addEventListener('keydown', (ev) => this.#key(ev));
    const debug: ViewerDebug = { controller, view: this.#view, metrics: controller.metrics, workers: size, readyWorkers: () => this.#ready, send: (m) => this.#host.send(m), peek: this.#peek };
    Object.defineProperty(this.#root, 'texforgeViewer', { value: debug });
    this.#strip = new ThumbnailStrip({ pool: this.#pool, controller, pick: (i) => this.#controller.goTo(i, 0, 0) });
    body.prepend(this.#strip.element);
    Object.defineProperty(this.#root, 'texforgeThumbnails', { get: () => this.#strip });
    this.#progress = new ProgressPanel(body, (s) => this.#host.pagesShown?.(s));
    this.#updateToolbar();
  }

  // ---------------------------------------------------------------- the remembered view (viewer/layout/view-state.ts)

  viewState(): PreviewViewState {
    const c = this.#controller;
    return { zoom: c.zoomMode, spread: c.spread, thumbnails: this.#strip?.visible ?? false, horizontalLock: c.horizontalLock };
  }

  setViewState(s: Partial<PreviewViewState>): void {
    const c = this.#controller;
    if (s.spread !== undefined && s.spread !== c.spread) c.setSpread(s.spread);
    if (s.zoom !== undefined && s.zoom !== c.zoomMode) c.setZoom(s.zoom);
    if (s.thumbnails !== undefined) this.#strip?.setVisible(s.thumbnails);
    if (s.horizontalLock !== undefined) c.setHorizontalLock(s.horizontalLock);
    this.#updateToolbar();
  }

  onViewChange(listener: (s: PreviewViewState) => void): () => void {
    this.#viewListeners.add(listener);
    return () => this.#viewListeners.delete(listener);
  }

  receive(message: SessionMessage): void {
    // The arrival time first, and the controller before anything else: on the keystroke path the
    // page goes to its worker within this call.
    const arrivedAt = now();
    const epoch = this.#controller.model.epoch;
    this.#controller.receive(message, arrivedAt);
    // pictures of pages typeset again are not shown again
    if (this.#controller.model.epoch !== epoch || message.type === 'page') this.#peek?.prune();
    // nor a highlight of what they said before (a page replaced, or gone)
    if (message.type === 'page' || message.type === 'invalidated' || message.type === 'status') this.#drag?.pagesChanged();
    if (message.type === 'page' || message.type === 'invalidated') this.#strip?.pageArrived();
    this.#inspector.receive(message);
    this.#queueToolbar();
  }

  focus(): void {
    this.#view.scroller.focus();
  }

  get follow(): boolean {
    return this.#controller.follow;
  }

  command(name: PreviewCommand): boolean {
    const c = this.#controller;
    switch (name) {
      case 'zoom-in':
        c.setZoom(stepZoom(c.layout.zoom, 1));
        break;
      case 'zoom-out':
        c.setZoom(stepZoom(c.layout.zoom, -1));
        break;
      case 'zoom-actual':
        c.setZoom(1);
        break;
      case 'zoom-fit-width':
        c.setZoom('fit-width');
        break;
      case 'zoom-fit-page':
        c.setZoom('fit-page');
        break;
      case 'find':
        this.#openFind();
        break;
      case 'toggle-follow':
        c.setFollow(!c.follow);
        break;
      case 'spread-single':
        c.setSpread('single');
        break;
      case 'spread-pairs':
        c.setSpread('pairs');
        break;
      case 'spread-book':
        c.setSpread('book');
        break;
      case 'toggle-thumbnails':
        this.#strip?.setVisible(!this.#strip.visible);
        break;
      case 'toggle-inspector':
        this.#inspector.toggle();
        break;
      case 'toggle-horizontal-lock':
        c.setHorizontalLock(!c.horizontalLock);
        break;
      case 'go-back':
        c.back();
        break;
      case 'go-forward':
        c.forward();
        break;
    }
    this.#updateToolbar();
    return true;
  }

  setDoubleClickToSource(on: boolean): void {
    this.#doubleClickToSource = on;
    if (this.#view) this.#view.doubleClickToSource = on;
  }

  goToPage(index: number): void {
    this.#controller.goTo(index, 0, 0);
  }

  place(): { page: number; x: number; y: number } | null {
    const p = this.#controller.place;
    // to a hundredth of a point: under a device pixel at the largest zoom
    return p ? { page: p.index, x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 } : null;
  }

  restorePlace(place: { page: number; x: number; y: number }): void {
    this.#controller.restorePlace({ index: place.page, x: place.x, y: place.y });
    this.#queueToolbar();
  }

  async locate(index: number, text: string): Promise<boolean> {
    return (await this.#controller.locate(index, text, 'last')) !== null;
  }

  async headingTops(entries: ReadonlyArray<{ page: number; titles: readonly string[] }>): Promise<Array<number | null>> {
    return Promise.all(
      entries.map(async (e) => {
        for (const t of e.titles) {
          const r = await this.#controller.findOnPage(e.page, t, 'last');
          if (r) return r[1];
        }
        return null;
      }),
    );
  }

  hitTop(page: number, rect: readonly [number, number, number, number]): number | null {
    return this.#controller.hitRect(page, rect)?.[1] ?? null;
  }

  progress(view: ProgressView | null): void {
    this.#progress.set(view);
  }

  async peek(request: PeekRequest): Promise<PeekAnswer> {
    if (!this.#peek) return { ok: false, reason: 'no-pages' };
    const a = await this.#peek.peek(request);
    // in the night theme (viewer.css `.night .tfv-layers`) the picture looks as the pages do
    if (a.ok) a.canvas.style.filter = this.#root?.closest('.night') ? NIGHT_FILTER : '';
    return a;
  }

  dispose(): void {
    this.#drag?.dispose();
    this.#peek?.clear();
    this.#progress.dispose();
    this.#strip?.dispose();
    this.#viewListeners.clear();
    this.#controller.dispose();
    this.#pool.dispose();
    this.#view.dispose();
    this.#root.remove();
  }

  // ---------------------------------------------------------------- toolbar

  #toolbar(): HTMLDivElement {
    const bar = document.createElement('div');
    bar.className = 'tfv-toolbar';
    const zoomBy = (dir: 1 | -1): void => {
      this.#controller.setZoom(stepZoom(this.#controller.layout.zoom, dir));
      this.#updateToolbar();
    };
    this.#zoomLabel = button('100%', 'Zoom: actual size', () => {
      this.#controller.setZoom(1);
      this.#updateToolbar();
    }, 'viewer-zoom');
    this.#zoomLabel.classList.add('tfv-zoom');
    this.#followButton = button('Follow', 'Follow the cursor', () => {
      this.#controller.setFollow(!this.#controller.follow);
      this.#updateToolbar();
    }, 'viewer-follow');
    this.#spreadButton = button('Two-up', 'Two pages side by side', () => {
      this.#controller.setSpread(this.#controller.spread === 'single' ? 'pairs' : 'single');
      this.#updateToolbar();
    }, 'viewer-spread');
    this.#lockButton = button('Lock ↔', 'Lock the horizontal position: a page wider than the pane scrolls only up and down', () => this.command('toggle-horizontal-lock'), 'viewer-hlock');
    this.#where = document.createElement('span');
    this.#where.className = 'tfv-where';
    this.#where.dataset.testid = 'viewer-where';
    const spacer = document.createElement('span');
    spacer.className = 'tfv-spacer';
    bar.append(
      button('−', 'Zoom out', () => zoomBy(-1), 'viewer-zoom-out'),
      this.#zoomLabel,
      button('+', 'Zoom in', () => zoomBy(1), 'viewer-zoom-in'),
      button('Width', 'Fit the width', () => {
        this.#controller.setZoom('fit-width');
        this.#updateToolbar();
      }, 'viewer-fit-width'),
      button('Page', 'Fit the page', () => {
        this.#controller.setZoom('fit-page');
        this.#updateToolbar();
      }, 'viewer-fit-page'),
      this.#lockButton,
      this.#spreadButton,
      (this.#thumbsButton = button('Pages', 'Show or hide the page thumbnails', () => this.command('toggle-thumbnails'), 'viewer-thumbnails-toggle')),
      this.#followButton,
      spacer,
      this.#where,
      button('Find', 'Find in preview', () => this.#openFind(), 'viewer-find'),
    );
    return bar;
  }

  #queueToolbar(): void {
    if (this.#toolbarQueued) return;
    this.#toolbarQueued = true;
    requestAnimationFrame(() => {
      this.#toolbarQueued = false;
      this.#updateToolbar();
    });
  }

  #updateToolbar(): void {
    const c = this.#controller;
    if (!c) return;
    const mode = c.zoomMode;
    this.#zoomLabel.textContent = `${Math.round(c.layout.zoom * 100)}%`;
    this.#zoomLabel.title = mode === 'fit-width' ? 'Fitting the width; click for actual size' : mode === 'fit-page' ? 'Fitting the page; click for actual size' : 'Zoom; click for actual size';
    this.#followButton.setAttribute('aria-pressed', String(c.follow));
    this.#spreadButton.setAttribute('aria-pressed', String(c.spread !== 'single'));
    this.#lockButton.setAttribute('aria-pressed', String(c.horizontalLock));
    const vis = c.visibleRange();
    const count = c.layout.count;
    const label = vis ? c.model.page(vis.first)?.page.label : undefined;
    this.#where.textContent = count === 0 ? '' : vis ? `${label ? `p. ${label} · ` : ''}${vis.first + 1}${vis.last > vis.first ? `–${vis.last + 1}` : ''} of ${count}` : `${count} pages`;
    this.#viewChanged();
    this.#progress.check(c);
  }

  /** The strip follows the pages; the shell hears of a changed zoom mode, spread or strip. */
  #viewChanged(): void {
    const strip = this.#strip;
    if (strip) {
      strip.update();
      this.#thumbsButton?.setAttribute('aria-pressed', String(strip.visible));
    }
    const s = this.viewState();
    const key = `${s.zoom}|${s.spread}|${s.thumbnails}|${s.horizontalLock}`;
    if (key === this.#lastViewKey) return;
    const first = this.#lastViewKey === '';
    this.#lastViewKey = key;
    if (!first) for (const f of this.#viewListeners) f(s);
  }

  // ---------------------------------------------------------------- keys, find, links

  #key(ev: KeyboardEvent): void {
    const mod = isMac ? ev.metaKey : ev.ctrlKey;
    if (mod && (ev.key === '=' || ev.key === '+')) {
      ev.preventDefault();
      this.#controller.setZoom(stepZoom(this.#controller.layout.zoom, 1));
    } else if (mod && ev.key === '-') {
      ev.preventDefault();
      this.#controller.setZoom(stepZoom(this.#controller.layout.zoom, -1));
      // ⌘0, ⌘9, ⌘8 (Actual Size, Fit Width, Fit Page) are the View menu's keys: the app's command
      // runner takes them wherever the focus is and calls `command()` (handover/project-tools.md).
    } else if (mod && ev.key.toLowerCase() === 'f') {
      ev.preventDefault();
      this.#openFind();
    } else if (mod && !ev.shiftKey && !ev.altKey && (ev.key === '[' || ev.key === ']')) {
      // Back and Forward through the links followed, as in a browser; only here, where the
      // focus is after a link is clicked (in the editor the keys indent)
      ev.preventDefault();
      if (ev.key === '[') this.#controller.back();
      else this.#controller.forward();
    } else if (ev.key === 'Escape') {
      this.#closeFind();
      this.#closeConfirm();
    } else return;
    this.#updateToolbar();
  }

  #openFind(): void {
    if (this.#findBar) {
      this.#findBar.querySelector('input')?.select();
      return;
    }
    const bar = document.createElement('div');
    bar.className = 'tfv-findbar';
    bar.dataset.testid = 'viewer-findbar';
    const input = document.createElement('input');
    input.type = 'search';
    input.placeholder = 'Find in preview';
    input.dataset.testid = 'viewer-find-input';
    const count = document.createElement('span');
    count.dataset.testid = 'viewer-find-count';
    const show = (s: { current: number; total: number }): void => {
      count.textContent = s.total === 0 ? (input.value ? 'no matches' : '') : `${s.current + 1} of ${s.total}`;
    };
    let seq = 0;
    input.addEventListener('input', () => {
      const mine = ++seq;
      const q = input.value;
      if (q.trim() === '') {
        this.#controller.findClear();
        show({ current: -1, total: 0 });
        return;
      }
      void this.#controller.find(q).then(() => {
        if (mine === seq) show(this.#controller.findState);
      });
    });
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') show(this.#controller.findStep(ev.shiftKey ? -1 : 1));
      else if (ev.key === 'Escape') this.#closeFind();
    });
    bar.append(
      input,
      count,
      button('↑', 'Previous match', () => show(this.#controller.findStep(-1))),
      button('↓', 'Next match', () => show(this.#controller.findStep(1))),
      button('×', 'Close', () => this.#closeFind()),
    );
    this.#root.append(bar);
    this.#findBar = bar;
    input.focus();
  }

  #closeFind(): void {
    this.#findBar?.remove();
    this.#findBar = null;
    this.#controller.findClear();
    this.#view.scroller.focus();
  }

  #link(index: number, link: PageLink, modifier: boolean): void {
    const t = link.target;
    if (t.kind === 'uri') {
      this.#confirmExternal(t.uri);
      return;
    }
    const to = this.#controller.resolveLink(link);
    if (!to) {
      this.#notice(t.kind === 'named' ? `The destination “${t.name}” is not known yet.` : t.kind === 'unsupported' ? `This kind of link is not supported (${t.what}).` : 'The page this link goes to is not loaded.');
      return;
    }
    // With the modifier: the source of the target, in the editor (through inverse search).
    if (modifier) this.#controller.inverseAt(to.index, to.x, to.y + 1);
    else this.#controller.followLink(to.index, to.x, to.y);
    void index;
  }

  #confirmExternal(url: string): void {
    this.#closeConfirm();
    if (this.#host.openExternal) {
      // main asks, in a native dialog, and opens
      this.#host.openExternal(url);
      return;
    }
    const box = document.createElement('div');
    box.className = 'tfv-confirm';
    box.dataset.testid = 'viewer-confirm';
    const text = document.createElement('span');
    const code = document.createElement('code');
    code.textContent = url;
    text.append('Links cannot be opened from this window. ', code);
    box.append(text);
    box.append(
      button('Copy', 'Copy the address', () => {
        copyText(url);
        this.#closeConfirm();
      }, 'viewer-confirm-copy'),
      button('Cancel', 'Do nothing', () => this.#closeConfirm(), 'viewer-confirm-cancel'),
    );
    this.#root.append(box);
    this.#confirm = box;
  }

  #notice(text: string): void {
    this.#closeConfirm();
    const box = document.createElement('div');
    box.className = 'tfv-confirm';
    box.dataset.testid = 'viewer-notice';
    box.append(text, button('OK', 'Close', () => this.#closeConfirm()));
    this.#root.append(box);
    this.#confirm = box;
    setTimeout(() => {
      if (this.#confirm === box) this.#closeConfirm();
    }, 4000);
  }

  #closeConfirm(): void {
    this.#confirm?.remove();
    this.#confirm = null;
  }
}

/** Copies text with a user gesture, without the clipboard permission (the shell grants no permissions). */
function copyText(text: string): void {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.append(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}
