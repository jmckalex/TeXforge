/**
 * Pages as pictures for the MCP tools (docs/23-mcp.md §3): a one-page PDF (the preview's
 * assembler, or a PDF the session sent whole) drawn by MuPDF, in this thread, at a resolution
 * the caller chooses within a cap on the number of pixels.
 */
import './mupdf-setup.ts';
import * as mupdf from 'mupdf';

import type { Rgb } from './png.ts';

/** A rectangle in PDF points from the page's top left: x, y, width, height. */
export type Region = [number, number, number, number];

export interface Drawn {
  img: Rgb;
  /** Pixels per point actually used (lower than asked when the pixel cap applied). */
  scale: number;
  /** The page's size in points. */
  page: [number, number];
  /** The part drawn, in points from the page's top left (the region, clipped to the page). */
  region: Region;
}

/** Draws page `index` of `pdf` (or a region of it) at `scale` pixels per point, at most `maxPixels` pixels. */
export function drawPdfPage(pdf: Uint8Array, index: number, scale: number, maxPixels: number, region?: Region): Drawn {
  const doc = mupdf.Document.openDocument(pdf, 'application/pdf');
  try {
    if (index < 0 || index >= doc.countPages()) throw new Error(`the PDF has no page ${index + 1}`);
    const page = doc.loadPage(index);
    try {
      const [bx0, by0, bx1, by1] = page.getBounds();
      const pw = bx1 - bx0, ph = by1 - by0;
      let [rx, ry, rw, rh] = region ?? [0, 0, pw, ph];
      // clipped to the page
      const x0 = Math.max(0, rx), y0 = Math.max(0, ry), x1 = Math.min(pw, rx + rw), y1 = Math.min(ph, ry + rh);
      if (!(x1 > x0 && y1 > y0)) throw new Error(`the region lies outside the page (${pw.toFixed(1)} × ${ph.toFixed(1)} pt)`);
      [rx, ry, rw, rh] = [x0, y0, x1 - x0, y1 - y0];
      let s = scale;
      if (rw * rh * s * s > maxPixels) s = Math.sqrt(maxPixels / (rw * rh));
      const left = Math.floor((bx0 + rx) * s), top = Math.floor((by0 + ry) * s);
      const right = Math.max(left + 1, Math.ceil((bx0 + rx + rw) * s)), bottom = Math.max(top + 1, Math.ceil((by0 + ry + rh) * s));
      const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [left, top, right, bottom], false);
      try {
        pix.clear(255);
        const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
        try {
          page.run(dev, mupdf.Matrix.scale(s, s));
          dev.close();
        } finally {
          dev.destroy();
        }
        const width = right - left, height = bottom - top, stride = pix.getStride(), n = pix.getNumberOfComponents();
        const px = pix.getPixels();
        const data = new Uint8Array(width * height * 3);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const i = y * stride + x * n, o = (y * width + x) * 3;
            data[o] = px[i]!;
            data[o + 1] = px[i + 1]!;
            data[o + 2] = px[i + 2]!;
          }
        }
        return { img: { width, height, data }, scale: s, page: [pw, ph], region: [rx, ry, rw, rh] };
      } finally {
        pix.destroy();
      }
    } finally {
      page.destroy();
    }
  } finally {
    doc.destroy();
  }
}

/** The text of pages `from`..`to` (0-based, inclusive) of a PDF file, and how many pages it has. */
export function pdfText(pdf: Uint8Array, from: number, to: number): { pages: number; text: Array<{ page: number; text: string }> } {
  const doc = mupdf.Document.openDocument(pdf, 'application/pdf');
  try {
    const pages = doc.countPages();
    const text: Array<{ page: number; text: string }> = [];
    for (let i = Math.max(0, from); i <= Math.min(to, pages - 1); i++) {
      const page = doc.loadPage(i);
      try {
        const st = page.toStructuredText('preserve-whitespace');
        try {
          text.push({ page: i, text: st.asText() });
        } finally {
          st.destroy();
        }
      } finally {
        page.destroy();
      }
    }
    return { pages, text };
  } finally {
    doc.destroy();
  }
}
