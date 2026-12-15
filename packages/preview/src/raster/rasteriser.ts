/**
 * `Rasteriser` (docs/08-preview.md §3) over MuPDF, with one of the three feeding strategies.
 *
 * Everything is synchronous underneath (MuPDF in wasm is); the `Rasteriser` methods wrap the
 * synchronous ones in promises because the real one lives in a worker. The synchronous methods
 * are public for the benchmark.
 *
 * Works in a browser worker and in Node.
 */
import type * as mupdf from 'mupdf';
import type { Page, PdfObject } from '@texforge/protocol';
import { drawTile, pageLinks, pageText, pageTile, type Drawable } from './draw.ts';
import { makeFeeder, type BundlePage, type Feeder } from './feed.ts';
import { ResourceStore } from './store.ts';
import type { LinkInfo, RasterBitmap, Rasteriser, Strategy, TextLine, Tile } from './types.ts';

export interface MupdfRasteriserOptions {
  strategy: Strategy;
  /**
   * Record a display list for each page version and draw tiles from it, so that the page is
   * interpreted once however many tiles are drawn (default false).
   */
  displayList?: boolean;
  /** Supply a feeder instead of the default for `strategy` (tests). */
  feeder?: Feeder;
}

interface ListCache {
  page: BundlePage;
  list: mupdf.DisplayList;
}

export class MupdfRasteriser implements Rasteriser {
  readonly store = new ResourceStore();
  readonly feeder: Feeder;
  displayList: boolean;
  readonly #pages = new Map<number, BundlePage>();
  readonly #lists = new Map<number, ListCache>();

  constructor(options: MupdfRasteriserOptions) {
    this.feeder = options.feeder ?? makeFeeder(options.strategy);
    this.displayList = options.displayList ?? false;
  }

  get strategy(): Strategy {
    return this.feeder.strategy;
  }

  setResources(epoch: number, objects: PdfObject[]): void {
    this.store.add(epoch, objects);
  }

  setPage(index: number, page: Page): void {
    if (page.output.kind !== 'pdf-objects') throw new Error(`MupdfRasteriser: page ${index} is ${page.output.kind}, not pdf-objects`);
    this.#pages.set(index, page as BundlePage);
  }

  /** Brings MuPDF up to date for the page's latest version; returns the loaded page. */
  prepare(index: number): mupdf.PDFPage {
    const page = this.#pages.get(index);
    if (!page) throw new Error(`MupdfRasteriser: no page ${index}`);
    return this.feeder.load(index, page, this.store);
  }

  /** The page's bounds in device pixels at `scale`. */
  bounds(index: number, scale: number): Tile {
    return pageTile(this.prepare(index), scale);
  }

  /** Draws a tile. With `into`, the pixels are copied into it and the result is a view of it. */
  renderNow(index: number, tile: Tile, scale: number, into?: Uint8ClampedArray): RasterBitmap {
    return drawTile(this.drawable(index), tile, scale, into);
  }

  /**
   * What to draw the page's latest version from: the loaded page, or (with `list`, by default
   * the `displayList` option) its display list, recorded once per page version and kept until
   * the page changes or `dropList`. For callers that draw themselves (the raster worker).
   */
  drawable(index: number, list: boolean = this.displayList): Drawable {
    const mu = this.prepare(index);
    if (!list) return mu;
    const page = this.#pages.get(index)!;
    let cached = this.#lists.get(index);
    if (!cached || cached.page !== page) {
      cached?.list.destroy();
      cached = { page, list: mu.toDisplayList(true) };
      this.#lists.set(index, cached);
    }
    return cached.list;
  }

  /** Frees the page's display list, if it has one (the page left the screen). */
  dropList(index: number): void {
    this.#lists.get(index)?.list.destroy();
    this.#lists.delete(index);
  }

  /** Pages that have a display list. */
  listed(): number[] {
    return [...this.#lists.keys()];
  }

  textNow(index: number): TextLine[] {
    return pageText(this.prepare(index));
  }

  linksNow(index: number): LinkInfo[] {
    return pageLinks(this.prepare(index));
  }

  async render(index: number, tile: Tile, scale: number): Promise<RasterBitmap> {
    return this.renderNow(index, tile, scale);
  }

  async text(index: number): Promise<TextLine[]> {
    return this.textNow(index);
  }

  async links(index: number): Promise<LinkInfo[]> {
    return this.linksNow(index);
  }

  drop(index: number): void {
    this.#pages.delete(index);
    this.#lists.get(index)?.list.destroy();
    this.#lists.delete(index);
    this.feeder.drop(index);
  }

  dispose(): void {
    for (const c of this.#lists.values()) c.list.destroy();
    this.#lists.clear();
    this.#pages.clear();
    this.feeder.dispose();
  }
}
