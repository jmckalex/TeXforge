/** Shared by the preview tests. Node-only. */
import * as mupdf from 'mupdf';
import { buildDocs, readDoc } from '../bench/build-docs.ts';
import { drawTile, pageTile } from '../src/raster/draw.ts';

let built = false;
/** Builds the test documents with the native TeX Live if they are missing or stale. */
export function ensureDocs(): void {
  if (!built) buildDocs();
  built = true;
}

export { readDoc };

/** Silences MuPDF's warnings, collecting them. */
export const warnings: string[] = [];
mupdf.setLog({ warning: (m) => warnings.push(m), error: (m) => warnings.push(m) });

export function samePixels(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Every page of a whole PDF drawn by drawTile at `scale` (the rasteriser's own drawing call). */
export function wholeRenders(bytes: Uint8Array, scale: number): Uint8ClampedArray[] {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const out: Uint8ClampedArray[] = [];
  try {
    for (let i = 0; i < doc.countPages(); i++) {
      const p = doc.loadPage(i);
      out.push(drawTile(p, pageTile(p, scale), scale).pixels);
      p.destroy();
    }
  } finally {
    doc.destroy();
  }
  return out;
}

/** A page drawn the plain way, `page.toPixmap` in RGB, as docs/12-testing.md §3 states the oracle. */
export function toPixmapRGB(doc: mupdf.Document, index: number, scale: number): { w: number; h: number; pixels: Uint8ClampedArray } {
  const p = doc.loadPage(index);
  const pix = p.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false);
  const out = { w: pix.getWidth(), h: pix.getHeight(), pixels: pix.getPixels().slice() };
  pix.destroy();
  p.destroy();
  return out;
}

const enc = new TextEncoder();
export const bytes = (s: string): Uint8Array => enc.encode(s);
/** One character per byte (not TextDecoder('latin1'), which is windows-1252). */
export const text = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
};
/** The inverse of `text`: one byte per character (for binary objects edited as text). */
export const latin1 = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** A PDF from object sources (each "N 0 obj … endobj"), with a correct xref, catalog `root`. */
export function makePdf(objects: string[], root: number): Uint8Array {
  let s = '%PDF-1.7\n';
  const offsets = new Map<number, number>();
  for (const o of objects) {
    const n = Number(/^(\d+)/.exec(o)![1]);
    offsets.set(n, s.length);
    s += o.endsWith('\n') ? o : o + '\n';
  }
  const size = Math.max(...offsets.keys()) + 1;
  const xref = s.length;
  s += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let n = 1; n < size; n++) {
    const off = offsets.get(n);
    s += off === undefined ? '0000000000 65535 f \n' : `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  s += `trailer\n<< /Size ${size} /Root ${root} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
