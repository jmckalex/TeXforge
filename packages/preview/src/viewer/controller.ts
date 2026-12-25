/**
 * The viewer's logic (docs/08 §3–6), without the DOM: it takes the session's messages, keeps the
 * document model, lays the pages out, decides what each raster worker draws and when a page's new
 * bitmaps replace its old ones, keeps the scroll anchored, and follows the cursor. A `Surface`
 * (the DOM in the app, a recorder in the tests) shows what it decides; a `RasterPool` draws.
 *
 * The rules it keeps:
 *
 *  - No flashes. A page's bitmaps ("layers") stay on screen until the new ones covering all of its
 *    visible part are ready; then those are put on top, in one task, so one frame shows the swap.
 *    A new bitmap that is entirely off screen is shown at once (nobody sees it arrive). Layers
 *    that the current ones cover entirely are released.
 *  - The keystroke path. A page that changes while it is on screen gets one drawing of exactly
 *    its visible part, in its home worker, sent together with the page itself; the rest of the
 *    page follows at a lower priority. Otherwise a page is drawn whole (or, at a large zoom, in
 *    tiles), visible pages first, then one screen ahead in the direction of scrolling.
 *  - Zooming shows the old bitmaps scaled until new ones arrive; a pinch draws nothing until it
 *    rests.
 *  - Staleness (docs/03 §5) is the model's; the surface draws a marker. A page that failed keeps
 *    its last bitmap and gets a badge.
 *  - Bitmaps are kept in a byte-capped cache; those of pages on screen are pinned.
 */
import type { FileId, Request, SessionMessage, Version, View } from '@texforge/protocol';
import type { TextLine, Tile } from '../raster/types.ts';
import { PRIORITY, type FromWorker, type RenderRequest, type RenderTimings, type ToWorker } from '../worker/messages.ts';
import { captureAnchor, restoreAnchor, type Anchor, type MapLine } from './anchor.ts';
import { ByteCache, screenCacheCap } from './cache.ts';
import { findInPages, type FindHit } from './find.ts';
import { deviceSize, displayToPage, pageRectToDisplay, pageToDisplay, type PageGeometry } from './geometry.ts';
import { clampZoom, computeLayout, zoomFor, type Box, type Layout, type Spread, type ZoomMode } from './layout.ts';
import { pageLinks, type Destination, type PageLink } from './links.ts';
import type { DocumentModel, HeldPage, ModelEvent } from './model.ts';
import { DocumentModel as Model } from './model.ts';
import { contains, covers, DEFAULT_PLAN, intersect, pixelRect, planPieces, sameTile, type PlanOptions } from './plan.ts';
import type { RasterPool } from './pool.ts';
import { recordAt, recordUnder, syncCount, syncRecord } from './sync.ts';

export const now = (): number => performance.timeOrigin + performance.now();

/** A bitmap of part of a page at one scale and one content version. */
export interface Layer {
  readonly id: number;
  readonly index: number;
  readonly version: number;
  readonly scale: number;
  /** Device pixels at `scale`. */
  readonly rect: Tile;
  readonly bytes: number;
  /** The bitmap until the surface takes it (a canvas consumes it). */
  bitmap: ImageBitmap | null;
  /** Whatever the surface made of it. */
  handle: unknown;
}

export type PageState = 'empty' | 'current' | 'stale';

export interface PageView {
  index: number;
  /** CSS pixels, layout coordinates. */
  box: Box;
  label: string | null;
  state: PageState;
  error: string | null;
  /** An SVG page (a session that sends `svg` output draws it itself). */
  svg: { version: number; bytes: Uint8Array } | null;
}

export interface Viewport {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface Surface {
  viewport(): Viewport;
  dpr(): number;
  setContent(width: number, height: number): void;
  /** Programmatic scroll; `left` null keeps the horizontal position. */
  scrollTo(top: number, left: number | null, smooth: boolean): void;
  place(view: PageView): void;
  remove(index: number): void;
  /** The page's layers, bottom to top; `scale` is the current drawing scale (older layers are shown scaled). */
  setLayers(index: number, layers: readonly Layer[], scale: number): void;
  /** A layer leaves the cache: free what the surface made of it. */
  release(layer: Layer): void;
  setText(index: number, lines: readonly TextLine[] | null, zoom: number): void;
  setLinks(index: number, links: readonly PageLink[] | null, zoom: number): void;
  /** Rectangles in display points; `ms` > 0 fades them out after that long. */
  highlight(kind: 'cursor' | 'find' | 'find-current' | 'select', marks: ReadonlyArray<{ index: number; rect: [number, number, number, number] }>, zoom: number, ms?: number): void;
  /** Calls back once the frame that shows the latest changes has been produced. */
  afterFrame(callback: () => void): void;
  /** The horizontal lock: the user's own sideways scrolling off (true) or on again. */
  lockHorizontal?(locked: boolean): void;
}

export interface ViewerOptions {
  pool: RasterPool;
  surface: Surface;
  send(m: View | Request): void;
  mapLine?: MapLine;
  /** The bitmap cache's cap; by default it follows the viewport (cache.ts `screenCacheCap`). */
  cacheBytes?: number;
  plan?: PlanOptions;
  zoom?: ZoomMode;
  spread?: Spread;
  follow?: boolean;
  /** The horizontal lock (`setHorizontalLock`). */
  horizontalLock?: boolean;
  /** The margin round the pages, CSS px (layout.ts's DEFAULT_PADDING when absent): the picture window's room to draw beside its page. */
  padding?: number;
  /** How long the viewer waits after a pinch or a resize before drawing at the new scale (ms). */
  settleMs?: number;
}

/** One page message on the keystroke path, timed end to end (handover/viewer.md, gate 3). */
export interface Metric {
  index: number;
  version: number;
  epoch: number;
  arrivedAt: number;
  postedAt: number;
  timings?: RenderTimings;
  gotAt?: number;
  swappedAt?: number;
  frameAt?: number;
  rect: Tile;
  scale: number;
}

interface Pending {
  job: number;
  index: number;
  version: number;
  scale: number;
  rect: Tile;
  priority: number;
  worker: number;
  metric?: Metric;
}

interface PageRecord {
  layers: Layer[];
  /** Arrived bitmaps that wait for the rest of the visible part. */
  back: Layer[];
  /** Keystroke-path measurements waiting for the swap. */
  metrics: Metric[];
  placed: boolean;
  /** What the page's home worker holds. */
  sentVersion: number | null;
  sentEpoch: number | null;
  text: { version: number; lines: TextLine[] } | null;
  textJob: number | null;
  links: { version: number; links: PageLink[] } | null;
  lastView: string;
}

const METRICS_KEPT = 2000;
/** Places kept for Back (`followLink`); the oldest go first. */
const HISTORY_LIMIT = 100;
/** A `pdf-file` page as posted to a worker that holds its PDF already (`ToWorker` `file`). */
const NO_BYTES = new Uint8Array(0);

/** A place in the document: a page and a point on it, in points from its top left. */
interface Place {
  index: number;
  x: number;
  y: number;
}
/** A followed hit this far (display points) from the last one is a jump, and is marked. */
const HIT_JUMP = 40;
/** A smooth scroll of the viewer's that has not moved for this long (ms) has ended. */
const SMOOTH_STALL_MS = 400;
/** The follow leaves the preview alone this long (ms) after the user scrolled it. */
const USER_SCROLL_QUIET_MS = 600;
/**
 * Typing has paused when no page on screen has changed through the keystroke path for this long
 * (ms); then the rest of the changed pages and the screen ahead are drawn. Under the thumbnails'
 * IDLE_MS (layout/thumbnails.ts), so these come before them.
 */
const TYPING_QUIET_MS = 300;

/** A place in the source with the version of its file a page was typeset from (`placeUnder`). */
export interface SourceLine {
  file: FileId;
  line: number;
  version: Version | undefined;
}

/** What a right click on a page is on (`placeUnder`): the line under the point, and the page's lines. */
export interface SourcePoint {
  at: SourceLine | null;
  page: SourceLine[];
}

export class ViewerController {
  readonly model: DocumentModel = new Model();
  readonly metrics: Metric[] = [];
  readonly #pool: RasterPool;
  readonly #surface: Surface;
  readonly #send: (m: View | Request) => void;
  readonly #mapLine: MapLine | undefined;
  readonly #plan: PlanOptions;
  readonly #settleMs: number;
  readonly #cache: ByteCache<number, Layer>;
  /** The cap was given (cacheBytes); otherwise it follows the viewport's size. */
  readonly #fixedCap: boolean;
  readonly #records = new Map<number, PageRecord>();
  readonly #pending = new Map<number, Pending>();
  readonly #textWaiters = new Map<number, Array<() => void>>();
  #layout: Layout;
  #zoomMode: ZoomMode;
  #spread: Spread;
  #padding: number | undefined;
  #follow: boolean;
  #hlock: boolean;
  #nextJob = 1;
  /** `pdf-file` PDFs by identity: pages sharing one bytes object (a manual's) share one id, and one document in each worker. */
  readonly #fileIds = new WeakMap<Uint8Array, number>();
  #nextFile = 1;
  /** Per worker: the PDFs it holds and the pages there that name each. */
  readonly #workerFiles = new Map<number, Map<number, Set<number>>>();
  /** Per worker: the PDF each page there names. */
  readonly #pageFiles = new Map<number, Map<number, number>>();
  #nextLayer = 1;
  #nextRequest = 1;
  #anchor: Anchor | null = null;
  #expectedTop: number | null = null;
  /**
   * A smooth scroll the viewer started (following the cursor, a link) and where it ends. Until it
   * arrives its steps are the viewer's, the anchor is at its end, and a restore moves the end
   * instead of cutting the scroll short with a jump.
   */
  #smooth: { target: number; timer: ReturnType<typeof setTimeout> | null } | null = null;
  /** When the user last scrolled the preview (performance.now()). */
  #userScrollAt = -Infinity;
  /** When a page on screen last changed through the keystroke path (performance.now()). */
  #typingAt = -Infinity;
  #typingTimer: ReturnType<typeof setTimeout> | null = null;
  #lastTop = 0;
  #direction = 1;
  #settleUntil = 0;
  #settleTimer: ReturnType<typeof setTimeout> | null = null;
  #updateQueued = false;
  #lastViewSent = '';
  #destinations = new Map<string, Destination>();
  /** Drawings asked for a hover preview (`drawCrop`), by job: answered once, never cached here. */
  readonly #crops = new Map<number, { worker: number; done(bitmap: ImageBitmap | null): void }>();
  /** Places left by following links, the latest last, and places `back` left (`followLink`). */
  readonly #backPlaces: Place[] = [];
  readonly #forwardPlaces: Place[] = [];
  /** The last forward hit shown: its page and top (display points). */
  #lastHit: { index: number; top: number } | null = null;
  /** A place from an earlier session to go back to once its page is laid out (`restorePlace`). */
  #wantedPlace: Place | null = null;
  #find: { query: string; hits: FindHit[]; current: number } | null = null;
  #ownInverse = new Set<number>();
  readonly #missing = new Map<number, Set<number>>();
  readonly #asked = new Set<number>();
  #disposed = false;

  constructor(o: ViewerOptions) {
    this.#pool = o.pool;
    this.#surface = o.surface;
    this.#send = o.send;
    this.#mapLine = o.mapLine;
    this.#plan = o.plan ?? DEFAULT_PLAN;
    this.#settleMs = o.settleMs ?? 150;
    this.#zoomMode = o.zoom ?? 'fit-width';
    this.#spread = o.spread ?? 'single';
    this.#follow = o.follow ?? true;
    this.#hlock = o.horizontalLock ?? false;
    this.#padding = o.padding;
    if (this.#hlock) this.#surface.lockHorizontal?.(true);
    this.#fixedCap = o.cacheBytes !== undefined;
    this.#cache = new ByteCache<number, Layer>(o.cacheBytes ?? this.#screenCap(), (_id, layer) => this.#evicted(layer));
    this.#layout = this.#computeLayout();
  }

  // ---------------------------------------------------------------- state for the surface and the tests

  get layout(): Layout {
    return this.#layout;
  }

  get zoomMode(): ZoomMode {
    return this.#zoomMode;
  }

  get spread(): Spread {
    return this.#spread;
  }

  get follow(): boolean {
    return this.#follow;
  }

  get horizontalLock(): boolean {
    return this.#hlock;
  }

  #screenCap(): number {
    const vp = this.#surface.viewport();
    return screenCacheCap(vp.width, vp.height, this.#surface.dpr());
  }

  get cache(): ByteCache<number, Layer> {
    return this.#cache;
  }

  get anchor(): Anchor | null {
    return this.#anchor;
  }

  layers(index: number): readonly Layer[] {
    return this.#records.get(index)?.layers ?? [];
  }

  pendingJobs(): number {
    return this.#pending.size;
  }

  pageState(index: number): PageState {
    const held = this.model.page(index);
    return !held ? 'empty' : this.model.isStale(index) ? 'stale' : 'current';
  }

  /** Visible pages, inclusive, or null. */
  visibleRange(): { first: number; last: number } | null {
    const vp = this.#surface.viewport();
    return this.#layout.range(vp.top, vp.top + vp.height);
  }

  /** The visible part of a page in device pixels at the current scale, or null. */
  visibleRect(index: number): Tile | null {
    if (index < 0 || index >= this.#layout.count) return null;
    const vp = this.#surface.viewport();
    const box = this.#layout.box(index);
    const dpr = this.#layout.dpr;
    const size = { width: Math.round(box.width * dpr), height: Math.round(box.height * dpr) };
    return pixelRect(size, (vp.left - box.x) * dpr, (vp.top - box.y) * dpr, (vp.left + vp.width - box.x) * dpr, (vp.top + vp.height - box.y) * dpr);
  }

  /**
   * What the surface shows of a page's visible part (the inspector and the end-to-end tests):
   * whether its layers cover it, and the versions and scales of the layers on top there.
   */
  visibleCoverage(index: number): { covered: boolean; uniform: boolean; versions: number[]; scales: number[] } | null {
    const visible = this.visibleRect(index);
    if (!visible) return null;
    const scale = this.#layout.scale;
    const layers = (this.#records.get(index)?.layers ?? []).filter((l) => intersect(scaleRect(l.rect, scale / l.scale), visible));
    const rects = layers.map((l) => scaleRect(l.rect, scale / l.scale));
    const newest = layers.reduce((v, l) => Math.max(v, l.version), -1);
    const top = layers.filter((l) => l.version === newest).map((l) => scaleRect(l.rect, scale / l.scale));
    return {
      covered: rects.length > 0 && covers(rects, visible),
      uniform: top.length > 0 && covers(top, visible),
      versions: [...new Set(layers.map((l) => l.version))],
      scales: [...new Set(layers.map((l) => l.scale))],
    };
  }

  // ---------------------------------------------------------------- session messages

  receive(m: SessionMessage, arrivedAt: number = now()): void {
    if (this.#disposed) return;
    if ((m as { type: string }).type === 'destinations') {
      this.setDestinations((m as unknown as { names: Record<string, Destination> }).names);
      return;
    }
    if (m.type === 'forward') {
      this.#forward(m);
      return;
    }
    if (m.type === 'inverse') {
      this.#ownInverse.delete(m.id);
      return;
    }
    const epochBefore = this.model.epoch;
    const events = this.model.apply(m);
    let relayout = false;
    let restaleFrom = Infinity;
    let syncNearAnchor = false;
    for (const ev of events) {
      switch (ev.kind) {
        case 'resources':
          this.#pool.broadcast({ type: 'resources', epoch: ev.epoch, objects: ev.objects });
          this.#resourcesArrived(ev.objects, arrivedAt);
          break;
        case 'page': {
          if (ev.resized || this.#misplaced(ev.index)) relayout = true;
          if (ev.changed) this.#pageChanged(ev.index, arrivedAt);
          this.#refreshPage(ev.index);
          // A new version's links (a second pass adds hyperref's internal links to a page on screen).
          const rec = ev.changed ? this.#records.get(ev.index) : undefined;
          if (rec?.placed) this.#placeLinks(ev.index, rec);
          break;
        }
        case 'count':
          relayout = true;
          this.#dropBeyond(ev.count);
          break;
        case 'stale':
          restaleFrom = Math.min(restaleFrom, ev.from);
          break;
        case 'sync':
          // The records near the anchor changed: the anchor's line may be somewhere else now.
          if (this.#anchor?.source && Math.abs(ev.index - this.#anchor.page) <= 4) syncNearAnchor = true;
          break;
        case 'error':
          this.#refreshPage(ev.index);
          break;
      }
    }
    if (restaleFrom < Infinity) for (const i of this.#records.keys()) if (i >= restaleFrom) this.#refreshPage(i);
    if (relayout) this.#relayout();
    else if (syncNearAnchor) this.#restore(false);
    // Shared objects are pruned whenever a pass begins, not only when the session settles: while
    // the user types it never settles, and every run that reaches the end brings that epoch's
    // fonts again (handover/perf-app.md, "Memory").
    if (this.model.epoch > epochBefore || (m.type === 'status' && m.phase === 'settled')) this.#prune();
    this.#scheduleUpdate();
  }

  setDestinations(names: Record<string, Destination>): void {
    this.#destinations = new Map(Object.entries(names));
  }

  /** A named destination as the session last placed it (page and point in page coordinates), or undefined. */
  destination(name: string): Destination | undefined {
    return this.#destinations.get(name);
  }

  /** Every named destination, for a lookup by a part of its name (biblatex's `cite.0@key`). */
  destinations(): ReadonlyMap<string, Destination> {
    return this.#destinations;
  }

  // ---------------------------------------------------------------- worker messages

  workerMessage(m: FromWorker, worker: number): void {
    if (this.#disposed) {
      if (m.type === 'bitmap') m.bitmap.close();
      return;
    }
    if (this.#crops.size > 0 && this.#cropMessage(m)) return;
    switch (m.type) {
      case 'bitmap':
        this.#bitmap(m);
        break;
      case 'text':
        this.#text(m);
        break;
      case 'dropped':
        for (const j of m.jobs) this.#forget(j);
        this.#scheduleUpdate();
        break;
      case 'error':
        if (m.job !== undefined) this.#forget(m.job);
        if (m.index !== undefined) {
          const held = this.model.page(m.index);
          if (held && (m.version === undefined || m.version === held.version) && this.model.setError(m.index, m.message)) this.#refreshPage(m.index);
        }
        break;
      case 'ready':
        void worker;
        break;
    }
  }

  /** A worker was replaced: send it everything it held, and draw again what it was drawing. */
  workerRestarted(worker: number): void {
    // a fresh worker holds no PDF: each is sent again with the first page that names it
    this.#workerFiles.delete(worker);
    this.#pageFiles.delete(worker);
    for (const [job, c] of [...this.#crops]) {
      if (c.worker !== worker) continue;
      this.#crops.delete(job);
      c.done(null);
    }
    const byEpoch = new Map<number, Array<{ num: number; bytes: Uint8Array }>>();
    for (const { epoch, obj } of this.model.store.versions()) {
      const list = byEpoch.get(epoch) ?? [];
      list.push(obj);
      byEpoch.set(epoch, list);
    }
    for (const [epoch, objects] of [...byEpoch].sort((a, b) => a[0] - b[0])) this.#pool.post(worker, { type: 'resources', epoch, objects });
    for (const [job, p] of [...this.#pending]) if (p.worker === worker) this.#pending.delete(job);
    for (const [index, rec] of this.#records) {
      if (this.#pool.home(index) !== worker) continue;
      rec.sentVersion = null;
      rec.sentEpoch = null;
      rec.textJob = null;
      const held = this.model.page(index);
      if (held) this.#sendPage(index, held);
    }
    this.#scheduleUpdate();
  }

  // ---------------------------------------------------------------- the user

  /** The surface scrolled. Scrolling the viewer did not cause is the user's: it moves the anchor. */
  scrolled(): void {
    const vp = this.#surface.viewport();
    const prev = this.#lastTop;
    if (vp.top !== this.#lastTop) this.#direction = vp.top > this.#lastTop ? 1 : -1;
    this.#lastTop = vp.top;
    const s = this.#smooth;
    if (s) {
      // A step of the viewer's own smooth scroll: the anchor is at its end already. One that moves
      // away from the end is the user's (who has taken over).
      const moved = vp.top - prev;
      if (Math.abs(vp.top - s.target) < 1) {
        this.#endSmooth();
        this.#expectedTop = vp.top;
      } else if (moved !== 0 && Math.sign(moved) !== Math.sign(s.target - prev)) {
        this.#endSmooth();
        this.#captureAnchor();
      } else this.#armSmooth();
      this.#scheduleUpdate();
      return;
    }
    const ours = this.#expectedTop !== null && Math.abs(vp.top - this.#expectedTop) < 1;
    if (!ours) {
      this.#expectedTop = null;
      // (a scroll the user started goes on: a scroll bar dragged, momentum)
      if (performance.now() - this.#userScrollAt < USER_SCROLL_QUIET_MS) this.#userScrollAt = performance.now();
      this.#captureAnchor();
    }
    this.#scheduleUpdate();
  }

  /**
   * The user is scrolling (wheel, touch, a key, the scroll bar): a smooth scroll of the viewer's in
   * flight is the user's from now on, and its steps move the anchor.
   */
  userScrolling(): void {
    this.#userScrollAt = performance.now();
    this.#wantedPlace = null;
    if (!this.#smooth) return;
    this.#endSmooth();
    this.#expectedTop = null;
  }

  /** The viewport changed size (the window, or the split between the panes). */
  resized(): void {
    this.#settle();
    this.#relayout();
    this.#scheduleUpdate();
  }

  setZoom(mode: ZoomMode, around?: { x: number; y: number }): void {
    this.#zoomMode = typeof mode === 'number' ? clampZoom(mode) : mode;
    this.#rezoom(around);
  }

  /** A pinch (or ctrl-wheel) step: multiply the zoom, keeping the point under the pointer still; draw once it rests. */
  pinch(factor: number, around: { x: number; y: number }): void {
    this.#zoomMode = clampZoom(this.#layout.zoom * factor);
    this.#settle();
    this.#rezoom(around);
  }

  /**
   * The horizontal lock, for a zoomed page wider than the pane: the user scrolls only up and down
   * (the wheel's and the trackpad's sideways part, the arrow keys and the scroll bar do nothing
   * across), and the viewer's own moves (a link, a find hit, Back and Forward, a thumbnail) keep
   * the horizontal position. A zoom still keeps the point under the pointer (or the middle) still,
   * in both directions; the view is locked again where that leaves it. A place from an earlier
   * session (`restorePlace`) comes back across too: it is where the view was locked.
   */
  setHorizontalLock(locked: boolean): void {
    if (locked === this.#hlock) return;
    this.#hlock = locked;
    this.#surface.lockHorizontal?.(locked);
  }

  setSpread(spread: Spread): void {
    this.#spread = spread;
    this.#rezoom();
  }

  setFollow(follow: boolean): void {
    this.#follow = follow;
    this.#sendView(true);
  }

  /** A click with the platform's modifier: ask where in the source this is (docs/08 §6). */
  inverseAt(index: number, displayX: number, displayY: number): number | null {
    const held = this.model.page(index);
    if (!held) return null;
    const [x, y] = displayToPage(held.geometry, displayX, displayY);
    const id = this.#nextRequest++;
    this.#ownInverse.add(id);
    this.#send({ type: 'inverse', page: index, x, y, id });
    return id;
  }

  /**
   * What a right click on a page is on in the source, from the sync records alone (the preview's
   * context menu: Edit Picture): the line under the point (sync.ts `recordUnder`) and the page's
   * source lines, those with the most records first (at most eight), each with the version of its
   * file the page was typeset from. Null without the page's records.
   */
  placeUnder(index: number, displayX: number, displayY: number): SourcePoint | null {
    const held = this.model.page(index);
    if (!held?.sync) return null;
    const [x, y] = displayToPage(held.geometry, displayX, displayY);
    const r = recordUnder(held.sync, x, y);
    const versions = held.page.versions;
    const counts = new Map<string, { file: FileId; line: number; n: number }>();
    for (let i = 0; i < syncCount(held.sync); i++) {
      const s = syncRecord(held.sync, i);
      if (s.line <= 0 || !s.file) continue;
      const key = `${s.line}:${s.file}`;
      const c = counts.get(key);
      if (c) c.n++;
      else counts.set(key, { file: s.file, line: s.line, n: 1 });
    }
    const page = [...counts.values()].sort((a, b) => b.n - a.n).slice(0, 8).map((c) => ({ file: c.file, line: c.line, version: versions[c.file] }));
    return { at: r ? { file: r.file, line: r.line, version: versions[r.file] } : null, page };
  }

  /** The source line under a point, from the sync records alone (no round trip), or null. */
  sourceAt(index: number, displayX: number, displayY: number): { file: FileId; line: number } | null {
    const held = this.model.page(index);
    if (!held?.sync) return null;
    const [x, y] = displayToPage(held.geometry, displayX, displayY);
    const r = recordAt(held.sync, x, y);
    return r ? { file: r.file, line: r.line } : null;
  }

  /** Where an internal link goes: a page index and a display point, or null if it cannot be resolved. */
  resolveLink(link: PageLink): { index: number; x: number; y: number } | null {
    const t = link.target;
    if (t.kind === 'named') {
      const d = this.#destinations.get(t.name);
      if (!d) return null;
      const held = this.model.page(d.page);
      const [x, y] = held ? pageToDisplay(held.geometry, d.x, d.y) : [d.x, d.y];
      return { index: d.page, x, y };
    }
    if (t.kind === 'page') {
      for (const held of this.model.pages()) {
        if (held.page.output.kind !== 'pdf-objects' || held.page.output.page !== t.object) continue;
        const g = held.geometry;
        const ux = t.left ?? g.box[0];
        const uy = t.top ?? g.box[3];
        const [x, y] = pageToDisplay(g, ux - g.box[0], g.box[3] - uy);
        return { index: held.index, x, y };
      }
    }
    return null;
  }

  /**
   * Follows an internal link: the place the view leaves is kept for `back`, as a browser keeps
   * it (docs/08 §5), and what `forward` held is dropped.
   */
  followLink(index: number, x: number, y: number): void {
    const here = this.#place();
    if (here) {
      this.#backPlaces.push(here);
      if (this.#backPlaces.length > HISTORY_LIMIT) this.#backPlaces.shift();
      this.#forwardPlaces.length = 0;
    }
    this.goTo(index, x, y);
  }

  /**
   * Follows a link to a part of a page shown elsewhere (a hover preview's crop): as `followLink`,
   * Back included, and the part is marked for a moment. `rect` in display points.
   */
  showTarget(index: number, rect: readonly [number, number, number, number]): void {
    if (index < 0 || index >= this.#layout.count) return;
    this.followLink(index, rect[0], rect[1]);
    this.#surface.highlight('cursor', [{ index, rect: [rect[0], rect[1], rect[2], rect[3]] }], this.#layout.zoom, 1200);
  }

  /**
   * A drawing of part of a page for a hover preview (crop.ts): `rect` in display points at `scale`
   * device pixels a point, made by the page's home worker as any tile is, and handed over as it is:
   * the caller draws it where it shows it and closes it. Not cached, not counted in the bitmap cache.
   * Null when the page is not held (or is an SVG page), or the drawing failed or was dropped.
   */
  drawCrop(index: number, rect: readonly [number, number, number, number], scale: number, timeoutMs = 8000): Promise<ImageBitmap | null> {
    const held = this.model.page(index);
    if (this.#disposed || !held || held.page.output.kind === 'svg') return Promise.resolve(null);
    const tile = pixelRect(deviceSize(held.geometry, scale), rect[0] * scale, rect[1] * scale, rect[2] * scale, rect[3] * scale);
    if (!tile) return Promise.resolve(null);
    const rec = this.#record(index);
    if (rec.sentVersion !== held.version) this.#sendPage(index, held);
    const worker = this.#pool.home(index);
    const job = this.#nextJob++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.#crops.delete(job)) resolve(null);
      }, timeoutMs);
      this.#crops.set(job, {
        worker,
        done: (bitmap) => {
          clearTimeout(timer);
          resolve(bitmap);
        },
      });
      this.#pool.post(worker, { type: 'render', requests: [{ job, index, version: held.version, scale, rect: tile, list: false, priority: PRIORITY.visible }] });
    });
  }

  /** A worker's answer to a `drawCrop` job: taken here (true), or not one (false). */
  #cropMessage(m: FromWorker): boolean {
    if (m.type === 'dropped') {
      let mine = false;
      for (const j of m.jobs) {
        const c = this.#crops.get(j);
        if (!c) continue;
        this.#crops.delete(j);
        c.done(null);
        mine = true;
      }
      return mine && m.jobs.every((j) => !this.#pending.has(j));
    }
    if (m.type !== 'bitmap' && m.type !== 'error') return false;
    const job = m.job;
    const c = job === undefined ? undefined : this.#crops.get(job);
    if (!c) return false;
    this.#crops.delete(job!);
    if (m.type === 'bitmap') c.done(m.bitmap);
    else c.done(null);
    return true;
  }

  get canGoBack(): boolean {
    return this.#backPlaces.length > 0;
  }

  get canGoForward(): boolean {
    return this.#forwardPlaces.length > 0;
  }

  /** Back to where the view was before the last link it followed; false if there is no such place. */
  back(): boolean {
    return this.#step(this.#backPlaces, this.#forwardPlaces);
  }

  /** Forward again to where `back` came from; false if there is no such place. */
  forward(): boolean {
    return this.#step(this.#forwardPlaces, this.#backPlaces);
  }

  #step(from: Place[], to: Place[]): boolean {
    this.#wantedPlace = null;
    const p = from.pop();
    if (!p) return false;
    const here = this.#place();
    if (here) to.push(here);
    const count = this.#layout.count;
    if (count === 0) return true;
    const index = Math.min(p.index, count - 1);
    const box = this.#layout.box(index);
    const z = this.#layout.zoom;
    this.#scrollTo(Math.max(0, box.y + p.y * z), this.#hlock ? null : Math.max(0, box.x + p.x * z), true, true);
    return true;
  }

  /** Where the view is: the page at its top, and its top left on that page in points. */
  #place(): Place | null {
    if (this.#layout.count === 0) return null;
    const vp = this.#surface.viewport();
    const index = this.#layout.pageAt(vp.top);
    const box = this.#layout.box(index);
    const z = this.#layout.zoom;
    return { index, x: (vp.left - box.x) / z, y: (vp.top - box.y) / z };
  }

  /**
   * Where the view is: the page at its top, and the view's top left on that page in points (null
   * with no page); a place still to be gone back to (`restorePlace`) while it is.
   */
  get place(): Place | null {
    return this.#wantedPlace ? { ...this.#wantedPlace } : this.#place();
  }

  /**
   * Go back to a place from an earlier session (the app keeps it per project): at once if its
   * page is laid out, else as soon as it is. While the content below it is too short to bring the
   * place to the top (later pages still to come), it is tried again as pages arrive. Given up when
   * the user scrolls, or the viewer moves the view itself (a link, a forward-search hit, a page
   * chosen). Across as well as down, locked or not: `x` is the page's point (in points) at the
   * view's left edge, so the same pane at the same zoom shows the same picture to the pixel, and
   * a pane of another width keeps the same left edge of the page in view.
   */
  restorePlace(p: Place): void {
    this.#wantedPlace = { index: p.index, x: p.x, y: p.y };
    this.#toWantedPlace();
  }

  #toWantedPlace(): void {
    const p = this.#wantedPlace;
    if (!p || p.index >= this.#layout.count) return;
    const box = this.#layout.box(p.index);
    const z = this.#layout.zoom;
    const top = Math.max(0, box.y + p.y * z);
    const vp = this.#surface.viewport();
    // all the way only once the pages below make room for it
    if (top <= Math.max(0, this.#layout.height - vp.height)) this.#wantedPlace = null;
    // across even while locked: the lock keeps the view where it was across, and this is where
    this.#scrollTo(top, Math.max(0, box.x + p.x * z), false, true);
  }

  /** Scrolls so that a display point of a page is near the top of the viewport. */
  goTo(index: number, x: number, y: number, smooth = true): void {
    this.#wantedPlace = null;
    if (index < 0 || index >= this.#layout.count) return;
    const box = this.#layout.box(index);
    const z = this.#layout.zoom;
    const vp = this.#surface.viewport();
    const top = Math.max(0, box.y + y * z - vp.height * 0.1);
    const left = !this.#hlock && (box.x + x * z < vp.left || box.x + x * z > vp.left + vp.width) ? Math.max(0, box.x + x * z - vp.width / 2) : null;
    this.#scrollTo(top, left, smooth, true);
  }

  /**
   * Shows a forward-search hit: scrolls only if it is outside the middle 60 % of the viewport, then
   * marks it briefly. `mark: 'jump'` (the preview following the cursor as the user types) marks it
   * only when it is a jump: the hit is on another page or more than a few lines from the last one,
   * so that typing in one place does not flash the mark with every key.
   */
  showHit(index: number, pageRect: readonly [number, number, number, number], smooth = true, mark: 'always' | 'jump' = 'always'): void {
    this.#wantedPlace = null;
    const held = this.model.page(index);
    if (!held || index >= this.#layout.count) return;
    const r = pageRectToDisplay(held.geometry, pageRect);
    const box = this.#layout.box(index);
    const z = this.#layout.zoom;
    const vp = this.#surface.viewport();
    // Measured from where the view is going if a smooth scroll is on its way.
    const from = this.#smooth?.target ?? vp.top;
    const top = box.y + r[1] * z;
    const bottom = box.y + r[3] * z;
    const bandTop = from + vp.height * 0.2;
    const bandBottom = from + vp.height * 0.8;
    let target: number | null = null;
    if (top < bandTop) target = from - (bandTop - top);
    else if (bottom > bandBottom) target = from + Math.min(bottom - bandBottom, top - bandTop);
    if (target !== null) this.#scrollTo(Math.max(0, target), null, smooth, true);
    const last = this.#lastHit;
    this.#lastHit = { index, top: r[1] };
    // (a scroll that only keeps the typing in view is not a jump)
    const jump = !last || last.index !== index || Math.abs(last.top - r[1]) > HIT_JUMP;
    if (mark === 'always' || jump) this.#surface.highlight('cursor', [{ index, rect: r }], z, 900);
  }

  /** Structured text of a page (asked of its worker if need be). */
  async textOf(index: number): Promise<readonly TextLine[] | null> {
    const held = this.model.page(index);
    if (!held || held.page.output.kind === 'svg') return null;
    const rec = this.#record(index);
    if (rec.text?.version === held.version) return rec.text.lines;
    await new Promise<void>((resolve) => {
      const list = this.#textWaiters.get(index) ?? [];
      list.push(resolve);
      this.#textWaiters.set(index, list);
      this.#requestText(index, held);
    });
    return this.#records.get(index)?.text?.lines ?? null;
  }

  /**
   * Finds `text` on page `index` and asks the session where its source is (an inverse search at
   * the match), as a click with the modifier there would. The id of the request, or null if the
   * text is not on the page. The outline uses it for headings the session gave no source line
   * for; with `last`, the last match is taken, since a table of contents on the heading's page
   * lists it before the heading itself.
   */
  async locate(index: number, text: string, which: 'first' | 'last' = 'first'): Promise<number | null> {
    const r = await this.findOnPage(index, text, which);
    return r ? this.inverseAt(index, (r[0] + r[2]) / 2, (r[1] + r[3]) / 2) : null;
  }

  /** Where `text` is on page `index` (display points), the first or last match, or null. */
  async findOnPage(index: number, text: string, which: 'first' | 'last' = 'first'): Promise<[number, number, number, number] | null> {
    const lines = await this.textOf(index);
    if (!lines) return null;
    const hits = findInPages(new Map([[index, lines]]), text);
    const hit = which === 'last' ? hits.at(-1) : hits[0];
    return hit ? hit.rects[0]! : null;
  }

  /** A rectangle of a forward-search hit (page coordinates) in display points, or null if the page is not held. */
  hitRect(index: number, pageRect: readonly [number, number, number, number]): [number, number, number, number] | null {
    const held = this.model.page(index);
    return held ? pageRectToDisplay(held.geometry, pageRect) : null;
  }

  /** Finds `query` in every page's text; returns the number of hits and shows the first after the viewport's top. */
  async find(query: string): Promise<number> {
    const texts = new Map<number, readonly TextLine[]>();
    await Promise.all([...this.model.pages()].map(async (p) => {
      const lines = await this.textOf(p.index);
      if (lines) texts.set(p.index, lines);
    }));
    const hits = findInPages(texts, query);
    const vp = this.#surface.viewport();
    const first = this.#layout.count > 0 ? this.#layout.pageAt(vp.top) : 0;
    const start = Math.max(0, hits.findIndex((h) => h.index >= first));
    this.#find = { query, hits, current: hits.length > 0 ? start : -1 };
    this.#showFind();
    return hits.length;
  }

  findStep(dir: 1 | -1): { current: number; total: number } {
    const f = this.#find;
    if (!f || f.hits.length === 0) return { current: -1, total: 0 };
    f.current = (f.current + dir + f.hits.length) % f.hits.length;
    this.#showFind();
    return { current: f.current, total: f.hits.length };
  }

  findClear(): void {
    this.#find = null;
    this.#surface.highlight('find', [], this.#layout.zoom);
    this.#surface.highlight('find-current', [], this.#layout.zoom);
  }

  get findState(): { current: number; total: number } {
    return this.#find ? { current: this.#find.current, total: this.#find.hits.length } : { current: -1, total: 0 };
  }

  dispose(): void {
    this.#disposed = true;
    for (const c of this.#crops.values()) c.done(null);
    this.#crops.clear();
    if (this.#settleTimer) clearTimeout(this.#settleTimer);
    if (this.#typingTimer) clearTimeout(this.#typingTimer);
    this.#endSmooth();
    this.#cache.clear();
    this.#pending.clear();
  }

  // ---------------------------------------------------------------- pages arriving

  #record(index: number): PageRecord {
    let r = this.#records.get(index);
    if (!r) {
      r = { layers: [], back: [], metrics: [], placed: false, sentVersion: null, sentEpoch: null, text: null, textJob: null, links: null, lastView: '' };
      this.#records.set(index, r);
    }
    return r;
  }

  /** A page's content changed: send it to its home worker, with a drawing of its visible part if it is on screen. */
  #pageChanged(index: number, arrivedAt: number): void {
    const held = this.model.page(index)!;
    const rec = this.#record(index);
    // Bitmaps of the old version wait for their replacement; text and links go with the version.
    if (rec.back.length > 0) for (const l of rec.back.splice(0)) this.#discard(l);
    rec.metrics = [];
    if (held.page.output.kind === 'svg') return;
    this.#checkNeeds(index, held);
    let render: RenderRequest | undefined;
    const visible = this.#layout.count > index ? this.visibleRect(index) : null;
    if (visible && !this.#settling()) {
      const scale = this.#layout.scale;
      const shown = rec.layers.some((l) => intersect(scaleRect(l.rect, scale / l.scale), visible));
      // The keystroke path: something is on screen there, so draw exactly what is visible.
      const rect = shown ? visible : planPieces(deviceSize(held.geometry, scale), visible, this.#plan).length === 1 ? { x: 0, y: 0, ...deviceSize(held.geometry, scale) } : null;
      if (rect) render = this.#newRequest(index, held.version, scale, rect, shown ? PRIORITY.keystroke : PRIORITY.visible, false, arrivedAt);
      if (shown) this.#typingAt = performance.now();
    }
    this.#sendPage(index, held, render);
  }

  /** Shared objects a page needs that the viewer does not have are asked for (after a reload, say; docs/03 §3). */
  #checkNeeds(index: number, held: HeldPage): void {
    if (held.page.output.kind !== 'pdf-objects') return;
    const missing = held.page.output.needs.filter((n) => !this.model.store.resolve(n, held.epoch));
    if (missing.length === 0) {
      this.#missing.delete(index);
      return;
    }
    this.#missing.set(index, new Set(missing));
    const ask = missing.filter((n) => !this.#asked.has(n));
    for (const n of ask) this.#asked.add(n);
    if (ask.length > 0) this.#send({ type: 'resource', objects: ask });
  }

  /** Pages that were drawn without some of their shared objects are drawn again once those arrive. */
  #resourcesArrived(objects: readonly { num: number }[], arrivedAt: number): void {
    if (this.#missing.size === 0) return;
    const nums = new Set(objects.map((o) => o.num));
    for (const n of nums) this.#asked.delete(n);
    for (const [index, set] of [...this.#missing]) {
      if (![...set].some((n) => nums.has(n))) continue;
      if (this.model.bump(index)) this.#pageChanged(index, arrivedAt);
    }
  }

  #sendPage(index: number, held: HeldPage, render?: RenderRequest): void {
    const rec = this.#record(index);
    const worker = this.#pool.home(index);
    const msg: ToWorker = { type: 'page', index, version: held.version, page: held.page, sentAt: now() };
    const before = this.#pageFiles.get(worker)?.get(index);
    const out = held.page.output;
    let file: number | undefined;
    if (out.kind === 'pdf-file') {
      // the PDF once per worker, the page without it (worker/messages.ts `file`)
      file = this.#fileIds.get(out.bytes);
      if (file === undefined) this.#fileIds.set(out.bytes, (file = this.#nextFile++));
      const files = this.#workerFiles.get(worker) ?? new Map<number, Set<number>>();
      this.#workerFiles.set(worker, files);
      if (!files.has(file)) {
        this.#pool.post(worker, { type: 'file', id: file, bytes: out.bytes });
        files.set(file, new Set());
      }
      files.get(file)!.add(index);
      const pages = this.#pageFiles.get(worker) ?? new Map<number, number>();
      this.#pageFiles.set(worker, pages);
      pages.set(index, file);
      msg.page = { ...held.page, output: { kind: 'pdf-file', bytes: NO_BYTES, pageInFile: out.pageInFile } };
      msg.file = file;
    }
    if (render) {
      msg.render = render;
      const p = this.#pending.get(render.job)!;
      if (p.metric) p.metric.postedAt = msg.sentAt;
    }
    this.#pool.post(worker, msg);
    // after the page that replaces it: the worker lets a PDF go only when no page names it
    if (before !== undefined && before !== file) this.#releaseFile(worker, index, before);
    rec.sentVersion = held.version;
    rec.sentEpoch = held.epoch;
  }

  /** Page `index` on `worker` no longer names PDF `file`; the worker forgets it when no page does. */
  #releaseFile(worker: number, index: number, file: number): void {
    const pages = this.#pageFiles.get(worker);
    if (pages?.get(index) === file) pages.delete(index);
    const files = this.#workerFiles.get(worker);
    const users = files?.get(file);
    if (!files || !users) return;
    users.delete(index);
    if (users.size > 0) return;
    files.delete(file);
    this.#pool.post(worker, { type: 'forget-file', id: file });
  }

  #newRequest(index: number, version: number, scale: number, rect: Tile, priority: number, list: boolean, arrivedAt?: number): RenderRequest {
    const job = this.#nextJob++;
    const req: RenderRequest = { job, index, version, scale, rect, list, priority };
    const pending: Pending = { job, index, version, scale, rect, priority, worker: this.#pool.home(index) };
    if (arrivedAt !== undefined) {
      req.arrivedAt = arrivedAt;
      pending.metric = { index, version, epoch: this.model.page(index)?.epoch ?? -1, arrivedAt, postedAt: now(), rect, scale };
    }
    this.#pending.set(job, pending);
    return req;
  }

  #dropBeyond(count: number): void {
    for (const [index, rec] of [...this.#records]) {
      if (index < count) continue;
      for (const l of [...rec.layers, ...rec.back]) this.#discard(l);
      if (rec.placed) this.#surface.remove(index);
      this.#records.delete(index);
      const worker = this.#pool.home(index);
      this.#pool.post(worker, { type: 'drop', index });
      const file = this.#pageFiles.get(worker)?.get(index);
      if (file !== undefined) this.#releaseFile(worker, index, file);
    }
    for (const [job, p] of [...this.#pending]) if (p.index >= count) this.#pending.delete(job);
  }

  // ---------------------------------------------------------------- bitmaps arriving

  #bitmap(m: Extract<FromWorker, { type: 'bitmap' }>): void {
    const gotAt = now();
    const p = this.#pending.get(m.job);
    this.#pending.delete(m.job);
    const held = this.model.page(m.index);
    if (!p || !held || held.version !== m.version || m.index >= this.#layout.count) {
      m.bitmap.close();
      this.#scheduleUpdate();
      return;
    }
    const rec = this.#record(m.index);
    const scale = this.#layout.scale;
    const layer: Layer = { id: this.#nextLayer++, index: m.index, version: m.version, scale: m.scale, rect: m.rect, bytes: m.rect.width * m.rect.height * 4, bitmap: m.bitmap, handle: null };
    if (m.scale !== scale && rec.layers.length > 0) {
      // Drawn for a zoom that has passed; the page has something to show already.
      m.bitmap.close();
      this.#scheduleUpdate();
      return;
    }
    // The pins from the viewport as it is now, not as it was at the last update (a scroll since,
    // whose event has not come yet, may have brought a cached page on screen); then the new
    // bitmap goes in pinned (it is not placed yet; the update after this unpins it if it is not
    // near), and the cache trims what is left.
    this.#protect(false);
    this.#cache.set(layer.id, layer, layer.bytes, true);
    if (p.metric) {
      p.metric.timings = m.timings;
      p.metric.gotAt = gotAt;
      rec.metrics.push(p.metric);
    }
    const visible = this.visibleRect(m.index);
    if (!visible || !intersect(scaleRect(layer.rect, scale / layer.scale), visible)) {
      rec.layers.push(layer);
      this.#pruneLayers(m.index, rec);
      this.#showLayers(m.index, rec);
      this.#finishMetrics(rec);
    } else {
      rec.back.push(layer);
      this.#trySwap(m.index, rec, visible);
    }
    this.#scheduleUpdate();
  }

  /** The page's measured bitmaps are on screen as of this task. */
  #finishMetrics(rec: PageRecord): void {
    if (rec.metrics.length === 0) return;
    const done = rec.metrics.splice(0);
    const swappedAt = now();
    for (const metric of done) {
      metric.swappedAt = swappedAt;
      this.metrics.push(metric);
    }
    if (this.metrics.length > METRICS_KEPT) this.metrics.splice(0, this.metrics.length - METRICS_KEPT);
    this.#surface.afterFrame(() => {
      const frameAt = now();
      for (const metric of done) metric.frameAt = frameAt;
    });
  }

  /** If the page's current bitmaps (shown and waiting) cover its visible part, put the waiting ones on top. */
  #trySwap(index: number, rec: PageRecord, visible: Tile): boolean {
    const held = this.model.page(index);
    if (!held || rec.back.length === 0) return false;
    const scale = this.#layout.scale;
    const good = [...rec.layers, ...rec.back].filter((l) => l.version === held.version && l.scale === scale).map((l) => l.rect);
    if (!covers(good, visible)) return false;
    rec.layers.push(...rec.back);
    rec.back = [];
    this.#pruneLayers(index, rec);
    this.#showLayers(index, rec);
    this.#finishMetrics(rec);
    return true;
  }

  /** Releases layers that layers above them cover entirely. */
  #pruneLayers(index: number, rec: PageRecord): void {
    const held = this.model.page(index);
    const scale = this.#layout.scale;
    const keep: Layer[] = [];
    const above: Tile[] = [];
    // What a layer shows of the page at the current scale (rounding outward may overshoot the page).
    const page: Tile | null = held ? { x: 0, y: 0, ...deviceSize(held.geometry, scale) } : null;
    for (let i = rec.layers.length - 1; i >= 0; i--) {
      const l = rec.layers[i]!;
      const scaled = scaleRect(l.rect, scale / l.scale);
      const r = page ? intersect(scaled, page) : scaled;
      if (!r || (above.length > 0 && covers(above, r))) {
        this.#discard(l);
        continue;
      }
      keep.push(l);
      // Only bitmaps of the current version and scale hide what is under them for good.
      if (held && l.version === held.version && l.scale === scale) above.push(l.rect);
    }
    rec.layers = keep.reverse();
  }

  #showLayers(index: number, rec: PageRecord): void {
    if (rec.placed) this.#surface.setLayers(index, rec.layers, this.#layout.scale);
  }

  #discard(layer: Layer): void {
    if (this.#cache.delete(layer.id)) this.#surface.release(layer);
    else if (layer.bitmap) layer.bitmap.close();
  }

  /** The cache evicted a layer (its page is off screen). */
  #evicted(layer: Layer): void {
    const rec = this.#records.get(layer.index);
    if (rec) {
      const before = rec.layers.length;
      rec.layers = rec.layers.filter((l) => l !== layer);
      rec.back = rec.back.filter((l) => l !== layer);
      if (rec.layers.length !== before) this.#showLayers(layer.index, rec);
    }
    this.#surface.release(layer);
  }

  #forget(job: number): void {
    this.#pending.delete(job);
    for (const [index, rec] of this.#records) {
      if (rec.textJob === job) {
        rec.textJob = null;
        this.#wakeText(index);
      }
    }
  }

  // ---------------------------------------------------------------- text

  #requestText(index: number, held: HeldPage): void {
    const rec = this.#record(index);
    if (rec.textJob !== null) return;
    if (rec.sentVersion !== held.version) this.#sendPage(index, held);
    const job = this.#nextJob++;
    rec.textJob = job;
    this.#pool.post(this.#pool.home(index), { type: 'text', job, index, version: held.version });
  }

  #text(m: Extract<FromWorker, { type: 'text' }>): void {
    const rec = this.#records.get(m.index);
    const held = this.model.page(m.index);
    if (!rec) return;
    if (rec.textJob === m.job) rec.textJob = null;
    if (held && held.version === m.version) {
      rec.text = { version: m.version, lines: m.lines };
      if (rec.placed) this.#surface.setText(m.index, m.lines, this.#layout.zoom);
    }
    this.#wakeText(m.index);
  }

  #wakeText(index: number): void {
    const waiters = this.#textWaiters.get(index);
    if (!waiters) return;
    this.#textWaiters.delete(index);
    for (const w of waiters) w();
  }

  #showFind(): void {
    const f = this.#find;
    const z = this.#layout.zoom;
    if (!f) return;
    const all = f.hits.flatMap((h) => h.rects.map((rect) => ({ index: h.index, rect })));
    this.#surface.highlight('find', all, z);
    const cur = f.hits[f.current];
    this.#surface.highlight('find-current', cur ? cur.rects.map((rect) => ({ index: cur.index, rect })) : [], z);
    if (cur) {
      const box = this.#layout.box(cur.index);
      const vp = this.#surface.viewport();
      const top = box.y + cur.rects[0]![1] * z;
      const bottom = box.y + cur.rects.at(-1)![3] * z;
      if (top < vp.top || bottom > vp.top + vp.height) this.#scrollTo(Math.max(0, top - vp.height / 3), null, false, true);
    }
  }

  // ---------------------------------------------------------------- forward search

  #forward(m: Extract<SessionMessage, { type: 'forward' }>): void {
    const hit = m.hits[0];
    if (!hit) return;
    // A reply to a request (an explicit "show in preview") is always shown; one the session sends
    // after a keystroke only when the preview follows the cursor, and not while the user is
    // scrolling the preview (the follow does not fight the user).
    if (m.id === 0 && (!this.#follow || performance.now() - this.#userScrollAt < USER_SCROLL_QUIET_MS)) return;
    this.showHit(hit.page, hit.rect, true, m.id === 0 ? 'jump' : 'always');
  }

  // ---------------------------------------------------------------- layout, zoom, anchoring

  #computeLayout(): Layout {
    const vp = this.#surface.viewport();
    const count = this.model.count;
    const size = (i: number): PageGeometry | { width: number; height: number } => this.#sizeOf(i);
    let zoom: number;
    if (typeof this.#zoomMode === 'number') zoom = this.#zoomMode;
    else {
      let w = 0;
      let h = 0;
      for (const p of this.model.pages()) {
        w = Math.max(w, p.geometry.width);
        h = Math.max(h, p.geometry.height);
      }
      zoom = zoomFor(this.#zoomMode, vp, w > 0 ? { width: w, height: h } : { width: 595.28, height: 841.89 }, this.#spread, undefined, this.#padding);
    }
    return computeLayout({ count, size, zoom, dpr: this.#surface.dpr(), viewportWidth: vp.width, spread: this.#spread, ...(this.#padding !== undefined ? { padding: this.#padding } : {}) });
  }

  /**
   * A page whose box was laid out for another size: it had not arrived (a neighbour's size, or
   * A4), as when the page count comes before the pages (a kept document shown again replays its
   * total first). Its bitmap would not fill the box: a blank strip along an edge, the rest cut.
   */
  #misplaced(index: number): boolean {
    const held = this.model.page(index);
    if (!held || index >= this.#layout.count) return false;
    const box = this.#layout.box(index);
    const dpr = this.#layout.dpr;
    const d = deviceSize(held.geometry, this.#layout.scale);
    return Math.abs(box.width * dpr - d.width) > 0.5 || Math.abs(box.height * dpr - d.height) > 0.5;
  }

  /** A page's size, or for a page not yet received the nearest received page's. */
  #sizeOf(i: number): { width: number; height: number } {
    const held = this.model.page(i);
    if (held) return held.geometry;
    for (let d = 1; d < 64; d++) {
      const a = this.model.page(i - d) ?? this.model.page(i + d);
      if (a) return a.geometry;
    }
    for (const p of this.model.pages()) return p.geometry;
    return { width: 595.28, height: 841.89 };
  }

  #relayout(): void {
    const old = this.#layout;
    this.#layout = this.#computeLayout();
    this.#surface.setContent(this.#layout.width, this.#layout.height);
    const all = old.scale !== this.#layout.scale || old.count !== this.#layout.count;
    for (const i of this.#records.keys()) this.#refreshPage(i, all);
    this.#restore();
    this.#toWantedPlace();
  }

  #rezoom(around?: { x: number; y: number }): void {
    const vp = this.#surface.viewport();
    const at = around ?? { x: vp.width / 2, y: vp.height / 2 };
    const old = this.#layout;
    // The point under `at`, as a page and a position on it in points.
    let keep: { index: number; px: number; py: number } | null = null;
    if (old.count > 0) {
      const index = old.pageAt(vp.top + at.y);
      const box = old.box(index);
      keep = { index, px: (vp.left + at.x - box.x) / old.zoom, py: (vp.top + at.y - box.y) / old.zoom };
    }
    this.#layout = this.#computeLayout();
    this.#surface.setContent(this.#layout.width, this.#layout.height);
    for (const [i, rec] of this.#records) if (rec.placed) this.#refreshPage(i, true);
    if (keep) {
      const box = this.#layout.box(keep.index);
      const z = this.#layout.zoom;
      this.#scrollTo(Math.max(0, box.y + keep.py * z - at.y), Math.max(0, box.x + keep.px * z - at.x), false, true);
    }
    this.#scheduleUpdate();
  }

  #captureAnchor(): void {
    const vp = this.#surface.viewport();
    this.#anchor = captureAnchor(this.#layout, this.model, vp.top);
  }

  /**
   * Puts the anchor back where the user had it. `fallback`: also by page and fraction if the
   * source line is not found (after a layout change); otherwise only a found line moves the view,
   * so that records arriving one page at a time do not make it jump back and forth.
   */
  #restore(fallback = true): void {
    if (!this.#anchor) return;
    const r = restoreAnchor(this.#anchor, this.#layout, this.model, this.#mapLine);
    if (!r || (!r.bySource && !fallback)) return;
    const s = this.#smooth;
    if (s) {
      // A smooth scroll on its way (the follow): the anchor is its end, so the end moves with the
      // pages and the scroll goes on there; a jump would cut it short.
      const vp = this.#surface.viewport();
      const t = Math.max(0, Math.min(r.y, Math.max(0, this.#layout.height - vp.height)));
      if (Math.abs(t - s.target) >= 0.5) this.#scrollTo(t, null, true, false);
      return;
    }
    const vp = this.#surface.viewport();
    if (Math.abs(r.y - vp.top) >= 0.5) this.#scrollTo(Math.max(0, r.y), null, false, false);
  }

  /**
   * A programmatic scroll. `recapture`: the anchor is taken again where the scroll ends (a jump at
   * once, a smooth scroll at its end); otherwise it stays (a restore).
   */
  #scrollTo(top: number, left: number | null, smooth: boolean, recapture: boolean): void {
    const vp = this.#surface.viewport();
    const max = Math.max(0, this.#layout.height - vp.height);
    const t = Math.max(0, Math.min(top, max));
    // Far away (more than two screens): a jump. A smooth scroll there shows nothing useful on
    // the way, takes long, and is cut short when a keystroke's pages arrive in the meantime.
    if (smooth && Math.abs(t - vp.top) > vp.height * 2) smooth = false;
    // Nowhere to go: nothing to animate.
    if (smooth && Math.abs(t - vp.top) < 1 && (left === null || left === vp.left)) smooth = false;
    if (smooth) {
      this.#expectedTop = null;
      this.#smooth = { target: t, timer: this.#smooth?.timer ?? null };
      this.#armSmooth();
      this.#surface.scrollTo(t, left, true);
      if (recapture) this.#anchor = captureAnchor(this.#layout, this.model, t);
    } else {
      this.#endSmooth();
      this.#expectedTop = t;
      this.#surface.scrollTo(t, left, false);
      if (recapture) this.#captureAnchor();
    }
    this.#scheduleUpdate();
  }

  /**
   * (Re)starts the watch on a smooth scroll: one that has not moved for a while has ended short of
   * its end (the user took over, or the browser stopped it), and the anchor is taken where it is.
   */
  #armSmooth(): void {
    const s = this.#smooth;
    if (!s) return;
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      if (this.#smooth !== s || this.#disposed) return;
      this.#smooth = null;
      const vp = this.#surface.viewport();
      if (Math.abs(vp.top - s.target) >= 1) this.#captureAnchor();
      else this.#expectedTop = vp.top;
    }, SMOOTH_STALL_MS);
  }

  #endSmooth(): void {
    const s = this.#smooth;
    if (!s) return;
    if (s.timer) clearTimeout(s.timer);
    this.#smooth = null;
  }

  #settle(): void {
    this.#settleUntil = performance.now() + this.#settleMs;
    if (this.#settleTimer) clearTimeout(this.#settleTimer);
    this.#settleTimer = setTimeout(() => {
      this.#settleTimer = null;
      this.#scheduleUpdate();
    }, this.#settleMs + 5);
  }

  #settling(): boolean {
    return performance.now() < this.#settleUntil;
  }

  /** Keys are arriving (fix 5): if so, an update is due when they pause, to draw what waited. */
  #typing(): boolean {
    const left = this.#typingAt + TYPING_QUIET_MS - performance.now();
    if (left <= 0) return false;
    if (!this.#typingTimer) {
      this.#typingTimer = setTimeout(() => {
        this.#typingTimer = null;
        this.#scheduleUpdate();
      }, left + 1);
    }
    return true;
  }

  // ---------------------------------------------------------------- the page boxes

  #refreshPage(index: number, layersToo = false): void {
    const rec = this.#records.get(index);
    if (!rec?.placed || index >= this.#layout.count) return;
    const view = this.#viewOf(index);
    const key = `${view.box.x},${view.box.y},${view.box.width},${view.box.height},${view.label},${view.state},${view.error},${view.svg?.version}`;
    if (key !== rec.lastView) {
      rec.lastView = key;
      this.#surface.place(view);
    }
    if (layersToo) {
      this.#surface.setLayers(index, rec.layers, this.#layout.scale);
      const held = this.model.page(index);
      if (rec.text && held && rec.text.version === held.version) this.#surface.setText(index, rec.text.lines, this.#layout.zoom);
      this.#placeLinks(index, rec);
    }
  }

  #viewOf(index: number): PageView {
    const held = this.model.page(index);
    const svg = held?.page.output.kind === 'svg' ? { version: held.version, bytes: held.page.output.svg } : null;
    return { index, box: this.#layout.box(index), label: held?.page.label ?? null, state: this.pageState(index), error: held?.error ?? null, svg };
  }

  #placeLinks(index: number, rec: PageRecord): void {
    const held = this.model.page(index);
    if (!held) return;
    if (rec.links?.version !== held.version) {
      let links: PageLink[] = [];
      try {
        links = pageLinks(held.page, held.geometry, (n) => this.model.store.resolve(n, held.epoch));
      } catch {
        links = [];
      }
      rec.links = { version: held.version, links };
    }
    this.#surface.setLinks(index, rec.links.links, this.#layout.zoom);
  }

  // ---------------------------------------------------------------- the update loop

  #scheduleUpdate(): void {
    if (this.#updateQueued || this.#disposed) return;
    this.#updateQueued = true;
    queueMicrotask(() => {
      this.#updateQueued = false;
      if (!this.#disposed) this.update();
    });
  }

  /** Brings the page boxes and the drawing requests in line with the viewport. Public for the tests. */
  update(): void {
    const layout = this.#layout;
    const vp = this.#surface.viewport();
    const visible = layout.range(vp.top, vp.top + vp.height);
    const aheadTop = this.#direction >= 0 ? vp.top + vp.height : vp.top - vp.height;
    const ahead = layout.range(Math.max(0, aheadTop), aheadTop + vp.height);
    const lo = Math.max(0, Math.min(visible?.first ?? 0, ahead?.first ?? Infinity) - 1);
    const hi = Math.min(layout.count - 1, Math.max(visible?.last ?? -1, ahead?.last ?? -1) + 1);

    // Page boxes: only those near the viewport exist in the surface.
    for (const [i, rec] of this.#records) {
      if (rec.placed && (i < lo || i > hi)) {
        rec.placed = false;
        rec.lastView = '';
        this.#surface.remove(i);
      }
    }
    for (let i = lo; i <= hi; i++) {
      const rec = this.#record(i);
      if (!rec.placed) {
        rec.placed = true;
        this.#refreshPage(i, true);
      }
    }

    // Drawing: visible pages first, then the screen ahead. While keys arrive (a page on screen
    // changed through the keystroke path less than TYPING_QUIET_MS ago) only what is on screen is
    // drawn: the rest of a changed page and the screen ahead wait until the typing pauses (they
    // were 2.3 whole-page drawings a key, most superseded by the next key; handover/perf-app.md).
    const wanted = new Set<number>();
    const settling = this.#settling();
    const typing = this.#typing();
    if (visible) for (let i = visible.first; i <= visible.last; i++) this.#ensureVisible(i, wanted, settling, typing);
    if (ahead && !typing) for (let i = ahead.first; i <= ahead.last; i++) if (!visible || i < visible.first || i > visible.last) this.#ensureAhead(i, wanted, settling);

    // The cache: what is on screen or within a screen of it stays; the rest may be evicted,
    // oldest first.
    if (!this.#fixedCap) this.#cache.cap = screenCacheCap(vp.width, vp.height, layout.dpr);
    this.#protect(true);

    // Requests no longer wanted (the page left, or the scale changed) are cancelled.
    const cancel = new Map<number, number[]>();
    for (const [job, p] of this.#pending) {
      if (wanted.has(job) || p.priority === PRIORITY.keystroke) continue;
      if (p.scale === layout.scale && visible && p.index >= visible.first && p.index <= visible.last) continue;
      this.#pending.delete(job);
      const list = cancel.get(p.worker) ?? [];
      list.push(job);
      cancel.set(p.worker, list);
    }
    for (const [w, jobs] of cancel) this.#pool.post(w, { type: 'cancel', jobs });

    // Display lists: kept for the pages on screen.
    if (visible) {
      const keep = new Map<number, number[]>();
      for (let w = 0; w < this.#pool.size; w++) keep.set(w, []);
      for (let i = visible.first; i <= visible.last; i++) keep.get(this.#pool.home(i))!.push(i);
      const key = [...keep.values()].map((v) => v.join(',')).join('|');
      if (key !== this.#retained) {
        this.#retained = key;
        for (const [w, indexes] of keep) this.#pool.post(w, { type: 'retain', indexes });
      }
    }

    // Text layers for the pages on screen, once their bitmaps are in.
    if (visible) {
      for (let i = visible.first; i <= visible.last; i++) {
        const held = this.model.page(i);
        const rec = this.#records.get(i);
        if (!held || !rec || held.page.output.kind === 'svg' || rec.text?.version === held.version) continue;
        if ([...this.#pending.values()].some((p) => p.index === i)) continue;
        this.#requestText(i, held);
      }
    }

    this.#sendView(false);
  }

  #retained = '';

  /**
   * Pins the bitmaps the cache keeps whatever its cap, unpins the rest, then (with `trim`) evicts
   * down to the cap. Kept: every bitmap of a page on screen (`update` completes those pages, so
   * they would be drawn again at once), and every bitmap within a screen of the viewport, in any
   * direction: the screen ahead is drawn before it comes on screen, and the one behind has just
   * been shown and comes back at once if the scrolling turns. Recency alone does not do: going back
   * over cached pages, the next ones to come on screen are the cache's oldest, and a page arriving
   * ahead of them evicted the one about to show (the release gate's blank frames, 2026-12-18).
   * When these do not fit the cap, the cap gives way to them; they are what `update` draws anyway
   * (the screen ahead), or has just shown. From the viewport as it is now.
   */
  #protect(trim: boolean): void {
    const layout = this.#layout;
    const vp = this.#surface.viewport();
    const visible = layout.range(vp.top, vp.top + vp.height);
    // Within a screen of the viewport, layout coordinates.
    const near: Tile = { x: vp.left - vp.width, y: vp.top - vp.height, width: 3 * vp.width, height: 3 * vp.height };
    const range = layout.range(Math.max(0, near.y), near.y + near.height);
    const z = layout.zoom;
    for (const id of [...this.#cache.keys()]) {
      const l = this.#cache.get(id)!;
      let keep = false;
      if (l.index < layout.count) {
        if (visible && l.index >= visible.first && l.index <= visible.last) keep = true;
        else if (range && l.index >= range.first && l.index <= range.last) {
          const box = layout.box(l.index);
          const k = z / l.scale; // device pixels at the layer's scale → CSS pixels now
          keep = intersect({ x: box.x + l.rect.x * k, y: box.y + l.rect.y * k, width: l.rect.width * k, height: l.rect.height * k }, near) !== null;
        }
      }
      this.#cache.pin(id, keep);
    }
    if (trim) this.#cache.trim();
  }

  /** `typing`: keys are arriving; the visible part is drawn, the rest of the page waits. */
  #ensureVisible(index: number, wanted: Set<number>, settling: boolean, typing: boolean): void {
    const held = this.model.page(index);
    const rec = this.#records.get(index);
    if (!held || !rec || held.page.output.kind === 'svg') return;
    if (rec.sentVersion !== held.version) this.#sendPage(index, held);
    const visible = this.visibleRect(index);
    if (!visible) return;
    const scale = this.#layout.scale;
    // Waiting bitmaps that are now off screen can be shown.
    if (rec.back.length > 0) {
      const off = rec.back.filter((l) => !intersect(scaleRect(l.rect, scale / l.scale), visible));
      if (off.length > 0) {
        rec.back = rec.back.filter((l) => !off.includes(l));
        rec.layers.push(...off);
        this.#pruneLayers(index, rec);
        this.#showLayers(index, rec);
      }
      if (this.#trySwap(index, rec, visible)) {
        // a swap that completed because the viewport moved
      }
    }
    const good = (l: { version: number; scale: number }): boolean => l.version === held.version && l.scale === scale;
    const have = [...rec.layers, ...rec.back].filter(good).map((l) => l.rect);
    const pending = [...this.#pending.values()].filter((p) => p.index === index && good(p));
    for (const p of pending) wanted.add(p.job);
    const size = deviceSize(held.geometry, scale);
    const whole: Tile = { x: 0, y: 0, ...size };
    if (!covers(have, visible)) {
      if (settling || covers([...have, ...pending.map((p) => p.rect)], visible)) return;
      const shownOld = rec.layers.some((l) => !good(l) && l.version !== held.version && intersect(scaleRect(l.rect, scale / l.scale), visible));
      if (shownOld) {
        // The content changed while on screen and the keystroke drawing was not made (or was
        // lost): draw the visible part now.
        this.#request(index, held.version, scale, [visible], PRIORITY.keystroke, false, wanted);
      } else {
        const pieces = planPieces(size, visible, this.#plan).filter((t) => !have.some((h) => contains(h, t)) && !pending.some((p) => sameTile(p.rect, t)));
        this.#request(index, held.version, scale, pieces, PRIORITY.visible, pieces.length > 1 || !sameTile(pieces[0] ?? whole, whole), wanted);
      }
      return;
    }
    // The visible part is right; complete the page (the screen may move onto the rest).
    if (settling || typing || covers(have, whole)) return;
    const missing = planPieces(size, null, this.#plan).filter((t) => !covers(have, t) && !pending.some((p) => sameTile(p.rect, t)));
    if (pending.length > 0 && missing.length === 0) return;
    if (missing.length > 0) this.#request(index, held.version, scale, missing, PRIORITY.ahead, missing.length > 1 || !sameTile(missing[0]!, whole), wanted);
  }

  #ensureAhead(index: number, wanted: Set<number>, settling: boolean): void {
    if (settling) return;
    const held = this.model.page(index);
    const rec = this.#records.get(index);
    if (!held || !rec || held.page.output.kind === 'svg') return;
    if (rec.sentVersion !== held.version) this.#sendPage(index, held);
    const scale = this.#layout.scale;
    const size = deviceSize(held.geometry, scale);
    const vp = this.#surface.viewport();
    const box = this.#layout.box(index);
    const dpr = this.#layout.dpr;
    const top = this.#direction >= 0 ? vp.top + vp.height : vp.top - vp.height;
    const area = pixelRect(size, (vp.left - box.x) * dpr, (top - box.y) * dpr, (vp.left + vp.width - box.x) * dpr, (top + vp.height - box.y) * dpr) ?? { x: 0, y: 0, ...size };
    const have = [...rec.layers, ...rec.back].filter((l) => l.version === held.version && l.scale === scale).map((l) => l.rect);
    const pending = [...this.#pending.values()].filter((p) => p.index === index && p.version === held.version && p.scale === scale);
    for (const p of pending) wanted.add(p.job);
    if (covers([...have, ...pending.map((p) => p.rect)], area)) return;
    const pieces = planPieces(size, area, this.#plan).filter((t) => !covers(have, t) && !pending.some((p) => sameTile(p.rect, t)));
    this.#request(index, held.version, scale, pieces, PRIORITY.ahead, pieces.length > 1 || (pieces.length === 1 && !sameTile(pieces[0]!, { x: 0, y: 0, ...size })), wanted);
  }

  #request(index: number, version: number, scale: number, rects: Tile[], priority: number, list: boolean, wanted: Set<number>): void {
    if (rects.length === 0) return;
    const requests = rects.map((rect) => this.#newRequest(index, version, scale, rect, priority, list));
    for (const r of requests) wanted.add(r.job);
    this.#pool.post(this.#pool.home(index), { type: 'render', requests });
  }

  #sendView(force: boolean): void {
    const vis = this.visibleRange();
    const key = `${vis?.first},${vis?.last},${this.#follow}`;
    if (!force && key === this.#lastViewSent) return;
    this.#lastViewSent = key;
    this.#send({ type: 'view', pages: vis, cursor: null, follow: this.#follow });
  }

  /**
   * Shared objects no held page can reach are dropped, here and in the workers. Live: the epochs
   * of the pages held, the newest epoch (its `resources` may arrive before its pages: a page of
   * epoch e resolves each number to the newest version not later than e), and the epoch of the
   * page each worker holds (an unchanged page is not sent again, so a worker may hold an older
   * epoch than the model).
   */
  #prune(): void {
    const epochs = new Set(this.model.liveEpochs());
    for (const rec of this.#records.values()) if (rec.sentEpoch !== null) epochs.add(rec.sentEpoch);
    const list = [...epochs];
    this.model.store.prune(list);
    this.#pool.broadcast({ type: 'prune', epochs: list });
  }
}

/** A rectangle at one scale expressed at another (k = new / old), rounded outward. */
export function scaleRect(r: Tile, k: number): Tile {
  if (k === 1) return r;
  const x = Math.floor(r.x * k);
  const y = Math.floor(r.y * k);
  return { x, y, width: Math.ceil((r.x + r.width) * k) - x, height: Math.ceil((r.y + r.height) * k) - y };
}
