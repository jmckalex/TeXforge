/**
 * Link annotations, read from a page's own objects (docs/08 §5: annotations are objects of their
 * page). Read here rather than asked of MuPDF because a page's bundle cannot resolve its internal
 * links: a named destination lives in a name tree written at the end of the job, and an explicit
 * one names another page's object, which is not in the bundle (handover/preview.md). The viewer
 * resolves both itself: explicit ones by the page object numbers of the pages it holds, named ones
 * through the destination table the session provides.
 *
 * No DOM, no MuPDF.
 */
import type { Page, PdfObject } from '@texforge/protocol';
import { isDict, parseObject, type PdfDict, type PdfValue } from '../assemble/value.ts';
import { userRectToDisplay, type PageGeometry } from './geometry.ts';

export type LinkTarget =
  | { kind: 'uri'; uri: string }
  | { kind: 'named'; name: string }
  /** An explicit destination: another page's object number, and the top and left of the view in user space (null: unchanged). */
  | { kind: 'page'; object: number; left: number | null; top: number | null }
  | { kind: 'unsupported'; what: string };

export interface PageLink {
  /** Display points. */
  rect: [number, number, number, number];
  target: LinkTarget;
}

/** A named destination resolved by the session: a page index and a point in page coordinates. */
export interface Destination {
  page: number;
  x: number;
  y: number;
}

const latin1 = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!);
  return s;
};

/** A PDF text string: UTF-16BE with a byte-order mark, else PDFDocEncoding (taken as Latin-1). */
function textString(b: Uint8Array): string {
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  return latin1(b);
}

const num = (v: PdfValue | undefined): number | null => (typeof v === 'number' ? v : v && typeof v === 'object' && 'real' in v ? v.real : null);

export function pageLinks(page: Page, geometry: PageGeometry, resolveShared?: (num: number) => PdfObject | undefined): PageLink[] {
  if (page.output.kind !== 'pdf-objects') return [];
  const out = page.output;
  const own = new Map(out.own.map((o) => [o.num, o]));
  const cache = new Map<number, PdfValue>();
  const deref = (v: PdfValue | undefined, depth = 0): PdfValue | undefined => {
    if (!v || typeof v !== 'object' || !('ref' in v) || depth > 8) return v;
    const n = v.ref;
    if (!cache.has(n)) {
      const o = own.get(n) ?? resolveShared?.(n);
      if (!o) return undefined;
      try {
        cache.set(n, parseObject(o.bytes).value);
      } catch {
        return undefined;
      }
    }
    return deref(cache.get(n), depth + 1);
  };
  const pageDict = deref({ ref: out.page, gen: 0 });
  if (!pageDict || !isDict(pageDict)) return [];
  const annots = deref(pageDict.dict.get('Annots'));
  if (!Array.isArray(annots)) return [];
  const found: Array<{ rect: [number, number, number, number]; target: LinkTarget }> = [];
  for (const a of annots) {
    const d = deref(a);
    if (!d || !isDict(d)) continue;
    const sub = d.dict.get('Subtype');
    if (!sub || typeof sub !== 'object' || !('name' in sub) || sub.name !== 'Link') continue;
    const r = deref(d.dict.get('Rect'));
    if (!Array.isArray(r) || r.length !== 4) continue;
    const n = r.map((x) => num(deref(x)));
    if (n.some((x) => x === null)) continue;
    const [x0, y0, x1, y1] = n as number[];
    found.push({ rect: [Math.min(x0!, x1!), Math.min(y0!, y1!), Math.max(x0!, x1!), Math.max(y0!, y1!)], target: targetOf(d, deref) });
  }
  const stray = strayLinkRects(found.map((f) => ({ rect: f.rect, key: JSON.stringify(f.target) })));
  return found.filter((_, i) => !stray.has(i)).map((f) => ({ rect: userRectToDisplay(geometry, f.rect), target: f.target }));
}

/**
 * pdfTeX's stray link rectangles, which the viewer leaves out (the PDF keeps them: TeX Live's
 * pdfTeX writes the same; the right fix is in the engine, handover/viewer.md).
 *
 * A link that a line break cuts is continued by pdfTeX on every later line box at the box depth
 * where it started (pdftex.web, "Create link annotations for the current hbox"), until
 * `\pdfendlink`, and the link stays open from one shipout to the next. So a link cut by a page
 * break inside a footnote also covers the page's foot line, and on the next page the head line
 * and every line of the main text, which come before the rest of the footnote at that depth.
 * Each of those rectangles is the whole width of its line box.
 *
 * Here, per target in annotation order (the order pdfTeX wrote them), the rectangles are cut into
 * runs of lines that follow each other closely; a run made only of whole-width rectangles is
 * stray when another run of the same target holds the link's own start or end (a rectangle not
 * the whole width, on a line of its own). One run, or no such start or end: all kept.
 *
 * Rectangles in PDF user space ([x0, y0, x1, y1], y up). Returns the indices to leave out.
 */
export function strayLinkRects(links: ReadonlyArray<{ rect: readonly [number, number, number, number]; key: string }>): Set<number> {
  const stray = new Set<number>();
  const groups = new Map<string, number[]>();
  for (let i = 0; i < links.length; i++) {
    const k = links[i]!.key;
    const g = groups.get(k);
    if (g) g.push(i);
    else groups.set(k, [i]);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const r = g.map((i) => links[i]!.rect);
    const left = Math.min(...r.map((q) => q[0]));
    const right = Math.max(...r.map((q) => q[2]));
    const wide = r.map((q) => q[0] - left < 0.5 && right - q[2] < 0.5);
    if (!wide.some(Boolean)) continue;
    const height = (q: readonly number[]): number => q[3]! - q[1]!;
    // the space between a rectangle and the next one below it (negative: they overlap)
    const gaps = r.slice(1).map((q, k) => r[k]![1] - q[3]);
    const least = Math.max(0, Math.min(...gaps));
    const runs: number[][] = [[0]];
    for (let k = 1; k < r.length; k++) {
      const above = r[k]![1] > r[k - 1]![3]; // a new column, or the order is not top to bottom
      const gap = gaps[k - 1]!;
      const h = Math.max(height(r[k]!), height(r[k - 1]!));
      if (above || gap > 1.5 * h || (gap > 0.5 * h && gap > 1.5 * least + 1)) runs.push([k]);
      else runs.at(-1)!.push(k);
    }
    if (runs.length < 2) continue;
    // the link's own start or end: not the whole width, and not inside a whole-width line (that is another link to the same place)
    const own = (k: number): boolean =>
      !wide[k] && !r.some((q, j) => wide[j] && Math.min(q[3], r[k]![3]) - Math.max(q[1], r[k]![1]) > 0.5 * Math.min(height(q), height(r[k]!)));
    const anchored = runs.map((run) => run.some(own));
    if (!anchored.some(Boolean)) continue;
    runs.forEach((run, n) => {
      if (!anchored[n]) for (const k of run) if (wide[k]) stray.add(g[k]!);
    });
  }
  return stray;
}

function targetOf(annot: PdfDict, deref: (v: PdfValue | undefined) => PdfValue | undefined): LinkTarget {
  const dest = annot.dict.get('Dest');
  if (dest !== undefined) return destTarget(deref(dest), deref);
  const action = deref(annot.dict.get('A'));
  if (!action || !isDict(action)) return { kind: 'unsupported', what: 'no action' };
  const s = action.dict.get('S');
  const kind = s && typeof s === 'object' && 'name' in s ? s.name : '';
  if (kind === 'URI') {
    const u = deref(action.dict.get('URI'));
    if (u && typeof u === 'object' && 'str' in u) return { kind: 'uri', uri: latin1(u.str) };
    return { kind: 'unsupported', what: 'URI without a string' };
  }
  if (kind === 'GoTo') return destTarget(deref(action.dict.get('D')), deref);
  return { kind: 'unsupported', what: kind || 'unknown action' };
}

function destTarget(d: PdfValue | undefined, deref: (v: PdfValue | undefined) => PdfValue | undefined): LinkTarget {
  if (d && typeof d === 'object' && 'str' in d) return { kind: 'named', name: textString(d.str) };
  if (d && typeof d === 'object' && 'name' in d) return { kind: 'named', name: d.name };
  if (d && isDict(d)) return destTarget(deref(d.dict.get('D')), deref);
  if (Array.isArray(d) && d.length > 0) {
    const p = d[0];
    if (p && typeof p === 'object' && 'ref' in p) {
      const fit = d[1] && typeof d[1] === 'object' && 'name' in d[1] ? d[1].name : 'XYZ';
      let left: number | null = null;
      let top: number | null = null;
      if (fit === 'XYZ') {
        left = num(deref(d[2]));
        top = num(deref(d[3]));
      } else if (fit === 'FitH' || fit === 'FitBH') top = num(deref(d[2]));
      else if (fit === 'FitR') {
        left = num(deref(d[2]));
        top = num(deref(d[5]));
      }
      return { kind: 'page', object: p.ref, left, top };
    }
    if (typeof p === 'number') return { kind: 'unsupported', what: 'destination in another document' };
  }
  return { kind: 'unsupported', what: 'destination' };
}
