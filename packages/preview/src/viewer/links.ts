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
  const links: PageLink[] = [];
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
    const rect = userRectToDisplay(geometry, [Math.min(x0!, x1!), Math.min(y0!, y1!), Math.max(x0!, x1!), Math.max(y0!, y1!)]);
    links.push({ rect, target: targetOf(d, deref) });
  }
  return links;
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
