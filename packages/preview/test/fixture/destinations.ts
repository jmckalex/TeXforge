/**
 * Named destinations of an ordinary PDF (the catalog's /Names /Dests tree, or the older /Dests
 * dictionary), as the fixture session sends them to the viewer: name → page index and a point in
 * page coordinates (points from the top-left corner of the unrotated media box).
 *
 * The real session has these from the engine's destination hook (docs/04 §7.6,
 * `ObjectStore.destinations()`), in scaled points from the bottom left; it would convert them the
 * same way. No MuPDF, no Node APIs.
 */
import type { Page } from '@texforge/protocol';
import { indexPdf, refAt } from '../../src/assemble/scan.ts';
import { isDict, parseObject, type PdfValue } from '../../src/assemble/value.ts';
import type { Destination } from '../../src/viewer/links.ts';

/** The non-protocol message the viewer accepts for them (handover/viewer.md). */
export interface DestinationsMessage {
  type: 'destinations';
  epoch: number;
  names: Record<string, Destination>;
}

const latin1 = (b: Uint8Array): string => {
  let s = '';
  for (const c of b) s += String.fromCharCode(c);
  return s;
};

export function namedDestinations(bytes: Uint8Array, pages: ReadonlyArray<Pick<Page, 'box' | 'output'>>): Record<string, Destination> {
  const index = indexPdf(bytes);
  const objects = index.objects;
  const parsed = new Map<number, PdfValue>();
  const value = (v: PdfValue | undefined, depth = 0): PdfValue | undefined => {
    if (v && typeof v === 'object' && 'ref' in v && depth < 8) {
      let p = parsed.get(v.ref);
      if (p === undefined) {
        const info = objects.get(v.ref);
        if (!info) return undefined;
        p = parseObject(bytes.subarray(info.start, info.end)).value;
        parsed.set(v.ref, p);
      }
      return value(p, depth + 1);
    }
    return v;
  };
  const get = (v: PdfValue | undefined, key: string): PdfValue | undefined => {
    const d = value(v);
    return d && isDict(d) ? value(d.dict.get(key)) : undefined;
  };

  const pageOf = new Map<number, number>();
  pages.forEach((p, i) => {
    if (p.output.kind === 'pdf-objects') pageOf.set(p.output.page, i);
  });

  const out: Record<string, Destination> = {};
  const add = (name: string, dest: PdfValue | undefined): void => {
    let d = value(dest);
    if (d && isDict(d)) d = value(d.dict.get('D'));
    if (!Array.isArray(d) || d.length < 2) return;
    const target = d[0];
    if (!target || typeof target !== 'object' || !('ref' in target)) return;
    const index = pageOf.get(target.ref);
    if (index === undefined) return;
    const box = pages[index]!.box;
    const num = (v: PdfValue | undefined): number | null => (typeof v === 'number' ? v : v && typeof v === 'object' && 'real' in v ? v.real : null);
    const kind = (d[1] && typeof d[1] === 'object' && 'name' in d[1] ? d[1].name : 'XYZ') as string;
    let left: number | null = null;
    let top: number | null = null;
    if (kind === 'XYZ') {
      left = num(d[2]);
      top = num(d[3]);
    } else if (kind === 'FitH' || kind === 'FitBH') top = num(d[2]);
    else if (kind === 'FitR') {
      left = num(d[2]);
      top = num(d[5]);
    }
    out[name] = { page: index, x: left === null ? 0 : left - box[0], y: top === null ? 0 : box[3] - top };
  };

  const walk = (node: PdfValue | undefined, depth: number): void => {
    if (depth > 32) return;
    const names = get(node, 'Names');
    if (Array.isArray(names)) {
      for (let i = 0; i + 1 < names.length; i += 2) {
        const k = value(names[i]);
        if (k && typeof k === 'object' && 'str' in k) add(latin1(k.str), names[i + 1]);
      }
    }
    const kids = get(node, 'Kids');
    if (Array.isArray(kids)) for (const kid of kids) walk(kid, depth + 1);
  };

  const root = refAt(bytes, index.trailer.get('Root'));
  if (root === null) return out;
  const catalog: PdfValue = { ref: root, gen: 0 };
  walk(get(get(catalog, 'Names'), 'Dests'), 0);
  const old = get(catalog, 'Dests');
  if (old && isDict(old)) for (const [k, v] of old.dict) add(k, v);
  return out;
}
