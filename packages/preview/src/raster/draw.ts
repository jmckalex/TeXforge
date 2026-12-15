/**
 * Drawing with MuPDF: a tile of a page (or of its display list) into RGBA pixels; structured text;
 * links. Works in a browser worker and in Node.
 */
import * as mupdf from 'mupdf';
import type { LinkInfo, RasterBitmap, Rect, TextLine, Tile } from './types.ts';

/** Anything MuPDF can run through a device: a page or a display list. */
export interface Drawable {
  run(device: mupdf.Device, matrix: mupdf.Matrix): void;
}

/**
 * Draws `tile` (device pixels at `scale`, page origin top-left) on opaque white and copies the
 * pixels out of wasm memory: into `into` if it is given and large enough (the result is then a
 * view of it), otherwise into a new array. Reusing the destination matters: a new array of
 * several megabytes for every drawing makes V8 collect garbage every frame or two (handover).
 * The same call draws a whole page when the tile is the page's bounds, which is what the
 * pixel-identity oracle compares.
 */
export function drawTile(target: Drawable, tile: Tile, scale: number, into?: Uint8ClampedArray): RasterBitmap {
  return drawTileWith(target, tile, scale, (samples) => {
    let pixels: Uint8ClampedArray;
    if (into && into.length >= samples.length) {
      into.set(samples);
      pixels = into.subarray(0, samples.length);
    } else pixels = samples.slice();
    return { x: tile.x, y: tile.y, width: tile.width, height: tile.height, pixels };
  });
}

/**
 * Draws `tile` as `drawTile` does and hands `use` the pixels as a view of wasm memory, valid only
 * during the call (the pixmap is destroyed afterwards, and wasm memory may move once MuPDF runs
 * again). The raster worker passes the view straight to `createImageBitmap`, which copies it
 * before returning (M7, measured in Electron): one copy instead of two.
 */
export function drawTileWith<T>(target: Drawable, tile: Tile, scale: number, use: (pixels: Uint8ClampedArray) => T): T {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [tile.x, tile.y, tile.x + tile.width, tile.y + tile.height], true);
  try {
    pix.clear(255);
    const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
    try {
      target.run(dev, mupdf.Matrix.scale(scale, scale));
      dev.close();
    } finally {
      dev.destroy();
    }
    return use(pix.getPixels());
  } finally {
    pix.destroy();
  }
}

/** The page's bounds in device pixels at `scale`, as MuPDF rounds them for a whole-page pixmap. */
export function pageTile(page: mupdf.Page, scale: number): Tile {
  const [x0, y0, x1, y1] = mupdf.Rect.transform(page.getBounds(), mupdf.Matrix.scale(scale, scale));
  const x = Math.floor(x0 + 0.001), y = Math.floor(y0 + 0.001);
  return { x, y, width: Math.ceil(x1 - 0.001) - x, height: Math.ceil(y1 - 0.001) - y };
}

export function pageText(page: mupdf.Page): TextLine[] {
  const st = page.toStructuredText('preserve-whitespace');
  const lines: TextLine[] = [];
  try {
    let text = '';
    let quads: number[] = [];
    let bbox: Rect = [0, 0, 0, 0];
    st.walk({
      beginLine(b) {
        text = '';
        quads = [];
        bbox = b as Rect;
      },
      onChar(c, _origin, _font, _size, quad) {
        text += c;
        for (let k = 0; k < c.length; k++) quads.push(...quad);
      },
      endLine() {
        lines.push({ text, bbox, quads: Float32Array.from(quads) });
      },
    });
  } finally {
    st.destroy();
  }
  return lines;
}

export function pageLinks(page: mupdf.Page): LinkInfo[] {
  return page.getLinks().map((l) => {
    const info: LinkInfo = { rect: l.getBounds() as Rect, uri: l.getURI(), external: l.isExternal() };
    l.destroy();
    return info;
  });
}
