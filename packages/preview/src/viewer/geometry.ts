/**
 * A page's shape on screen and the coordinate systems the viewer converts between.
 *
 *  display   PDF points from the top-left corner of the page as drawn: the crop box, rotated by
 *            /Rotate. MuPDF's page bounds, structured text and the device pixels of `Tile`s
 *            (times the scale) are in this system.
 *  page      PDF points from the top-left corner of the unrotated crop box, y downwards. `Sync`
 *            records, `inverse` requests and `forward` hits are in this system (SyncTeX's,
 *            converted to points by the session).
 *  user      PDF user space, y upwards: link rectangles and destinations in the page's objects.
 *
 * The geometry is read from the page's own dictionary (and the inherited attributes), not asked
 * of MuPDF, so that the layout is known as soon as a page arrives; the worker reports MuPDF's
 * bounds with every bitmap and the viewer checks them.
 *
 * No DOM, no MuPDF.
 */
import type { Page } from '@texforge/protocol';
import { isDict, parseObject, type PdfValue } from '../assemble/value.ts';

export type Rotation = 0 | 90 | 180 | 270;

export interface PageGeometry {
  /** Size as drawn, in points. */
  width: number;
  height: number;
  /** The crop box (clipped to the media box), user space: [x0, y0, x1, y1]. */
  box: [number, number, number, number];
  rotate: Rotation;
}

const num = (v: PdfValue | undefined): number | null => (typeof v === 'number' ? v : v && typeof v === 'object' && 'real' in v ? v.real : null);

function rect(v: PdfValue | undefined): [number, number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 4) return null;
  const n = v.map(num);
  if (n.some((x) => x === null)) return null;
  const [a, b, c, d] = n as number[];
  return [Math.min(a!, c!), Math.min(b!, d!), Math.max(a!, c!), Math.max(b!, d!)];
}

const enc = new TextEncoder();

function dictOf(bytes: Uint8Array): Map<string, PdfValue> | null {
  try {
    const p = parseObject(bytes);
    return isDict(p.value) ? p.value.dict : null;
  } catch {
    return null;
  }
}

/** The geometry of a page message. Falls back to `Page.box`, unrotated, when the dictionary says nothing usable. */
export function pageGeometry(page: Page): PageGeometry {
  let media: [number, number, number, number] | null = null;
  let crop: [number, number, number, number] | null = null;
  let rotate = 0;
  if (page.output.kind === 'pdf-objects') {
    const out = page.output;
    const own = out.own.find((o) => o.num === out.page);
    const inherited = out.inherited ? dictOf(enc.encode(`0 0 obj\n<< ${out.inherited} >>\nendobj\n`)) : null;
    const dict = own ? dictOf(own.bytes) : null;
    const get = (k: string): PdfValue | undefined => dict?.get(k) ?? inherited?.get(k);
    media = rect(get('MediaBox'));
    crop = rect(get('CropBox'));
    rotate = num(get('Rotate')) ?? 0;
  }
  media ??= rect(page.box as unknown as PdfValue[]) ?? [0, 0, 612, 792];
  let box = media;
  if (crop) {
    const c: [number, number, number, number] = [Math.max(crop[0], media[0]), Math.max(crop[1], media[1]), Math.min(crop[2], media[2]), Math.min(crop[3], media[3])];
    if (c[2] > c[0] && c[3] > c[1]) box = c;
  }
  const r = ((((Math.round(rotate / 90) * 90) % 360) + 360) % 360) as Rotation;
  const w = box[2] - box[0];
  const h = box[3] - box[1];
  return r === 90 || r === 270 ? { width: h, height: w, box, rotate: r } : { width: w, height: h, box, rotate: r };
}

/** The page's size in device pixels at `scale`, rounded as MuPDF rounds a whole-page pixmap (draw.ts, pageTile). */
export function deviceSize(g: { width: number; height: number }, scale: number): { width: number; height: number } {
  return { width: Math.ceil(g.width * scale - 0.001), height: Math.ceil(g.height * scale - 0.001) };
}

/** page → display. */
export function pageToDisplay(g: PageGeometry, x: number, y: number): [number, number] {
  const w = g.box[2] - g.box[0];
  const h = g.box[3] - g.box[1];
  switch (g.rotate) {
    case 0:
      return [x, y];
    case 90:
      return [h - y, x];
    case 180:
      return [w - x, h - y];
    case 270:
      return [y, w - x];
  }
}

/** display → page. */
export function displayToPage(g: PageGeometry, dx: number, dy: number): [number, number] {
  const w = g.box[2] - g.box[0];
  const h = g.box[3] - g.box[1];
  switch (g.rotate) {
    case 0:
      return [dx, dy];
    case 90:
      return [dy, h - dx];
    case 180:
      return [w - dx, h - dy];
    case 270:
      return [w - dy, dx];
  }
}

/** user → display. */
export function userToDisplay(g: PageGeometry, x: number, y: number): [number, number] {
  return pageToDisplay(g, x - g.box[0], g.box[3] - y);
}

/** A rectangle [x0, y0, x1, y1] in page coordinates → the display rectangle that covers it. */
export function pageRectToDisplay(g: PageGeometry, r: readonly [number, number, number, number]): [number, number, number, number] {
  const [ax, ay] = pageToDisplay(g, r[0], r[1]);
  const [bx, by] = pageToDisplay(g, r[2], r[3]);
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}

/** A rectangle in user space → display. */
export function userRectToDisplay(g: PageGeometry, r: readonly [number, number, number, number]): [number, number, number, number] {
  const [ax, ay] = userToDisplay(g, r[0], r[1]);
  const [bx, by] = userToDisplay(g, r[2], r[3]);
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}

export function sameGeometry(a: PageGeometry, b: PageGeometry): boolean {
  return a.width === b.width && a.height === b.height && a.rotate === b.rotate && a.box.every((v, i) => v === b.box[i]);
}
