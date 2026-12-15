/**
 * The rasteriser's interface (docs/08-preview.md §3). All the viewer knows.
 *
 * `render` returns pixels, not an `ImageBitmap`: the worker that owns MuPDF turns them into an
 * `ImageBitmap` (`createImageBitmap(new ImageData(pixels, width, height))`) and transfers it, and
 * Node, where the benchmark runs, has no `ImageBitmap`. The pixels are RGBA, 8 bits a component,
 * opaque (the page is painted on white), which is what `ImageData` takes.
 */
import type { Page, PdfObject } from '@texforge/protocol';

/** A rectangle of device pixels at the requested scale; the page's top-left corner is (0, 0). */
export interface Tile {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RasterBitmap extends Tile {
  /** RGBA, `width * 4` bytes a row, opaque. */
  pixels: Uint8ClampedArray;
}

export type Rect = [number, number, number, number];

/** One line of structured text, in page points from the top-left corner. */
export interface TextLine {
  text: string;
  bbox: Rect;
  /** Eight numbers (a quadrilateral: ul, ur, ll, lr corners) for each UTF-16 code unit of `text`. */
  quads: Float32Array;
}

export interface LinkInfo {
  /** In page points from the top-left corner. */
  rect: Rect;
  /** As MuPDF reports it: 'https://…', '#nameddest=…', '#page=…'. */
  uri: string;
  external: boolean;
}

export interface Rasteriser {
  setResources(epoch: number, objects: PdfObject[]): void;
  /** Replaces any earlier version of the page. */
  setPage(index: number, page: Page): void;
  render(index: number, tile: Tile, scale: number): Promise<RasterBitmap>;
  /** For selection and search. */
  text(index: number): Promise<TextLine[]>;
  links(index: number): Promise<LinkInfo[]>;
  drop(index: number): void;
}

/** The three ways of feeding MuPDF (docs/08 §2). */
export type Strategy = 'fresh' | 'incremental' | 'live';
