import { beforeAll, describe, expect, it } from 'vitest';
import { scanObject } from '../src/assemble/scan.ts';
import { splitPdf, type SplitResult } from '../src/assemble/split.ts';
import { ensureDocs, readDoc, text } from './helpers.ts';

const DOCS = ['text', 'text-v', 'math', 'math-v', 'tikz', 'tikz-v', 'rotate'];
const splits = new Map<string, SplitResult>();

beforeAll(() => {
  ensureDocs();
  for (const d of DOCS) splits.set(d, splitPdf(readDoc(d)));
}, 300_000);

describe('splitPdf on pdfTeX output', () => {
  it.each(DOCS)('%s: bundles are closed, disjoint, and verbatim', (name) => {
    const sp = splits.get(name)!;
    const shared = new Map(sp.resources.objects.map((o) => [o.num, o]));
    const ownerOf = new Map<number, number>();
    expect(sp.dangling.size).toBe(0);
    for (const p of sp.pages) {
      const out = p.output;
      const own = new Map(out.own.map((o) => [o.num, o]));
      // the page dictionary and its contents are the page's own
      expect(own.has(out.page)).toBe(true);
      const pageInfo = scanObject(own.get(out.page)!.bytes, 0);
      expect(pageInfo.type).toBe('Page');
      for (const r of pageInfo.refs) if (r.key === 'Contents') expect(own.has(r.num)).toBe(true);
      // own objects belong to one page only and are never shared
      for (const n of own.keys()) {
        expect(shared.has(n)).toBe(false);
        expect(ownerOf.has(n)).toBe(false);
        ownerOf.set(n, p.index);
      }
      for (const n of out.needs) expect(shared.has(n)).toBe(true);
      // closure: everything an included object refers to is included, is the parent, or is
      // another page (or page-tree node), which a page never pulls in
      const included = new Set([...own.keys(), ...out.needs]);
      for (const n of included) {
        const o = own.get(n) ?? shared.get(n)!;
        const info = scanObject(o.bytes, 0);
        expect(info.num).toBe(n);
        expect(text(o.bytes)).toMatch(/endobj\r?\n?$/);
        for (const r of info.refs) {
          if (included.has(r.num)) continue;
          if (n === out.page && r.key === 'Parent') {
            expect(r.num).toBe(out.parent);
            continue;
          }
          const target = sp.index.objects.get(r.num)!;
          expect(['Page', 'Pages']).toContain(target.type);
        }
      }
      // fonts are shared, whatever their use
      for (const n of included) if (sp.index.objects.get(n)!.type === 'Font') expect(shared.has(n)).toBe(true);
    }
  });

  it('text: a two-level page tree (pdfTeX puts at most six kids on a node)', () => {
    const parents = new Set(splits.get('text')!.pages.map((p) => p.output.parent));
    expect(splits.get('text')!.pages.length).toBeGreaterThan(6);
    expect(parents.size).toBeGreaterThan(1);
  });

  it('rotate: inherited /Rotate from the root, an image shared by two pages, links to page 1 not pulled in', () => {
    const sp = splits.get('rotate')!;
    for (const p of sp.pages) expect(p.output.inherited).toBe('/Rotate 90');
    const image = sp.resources.objects.find((o) => scanObject(o.bytes, 0).subtype === 'Image');
    expect(image).toBeDefined();
    expect(sp.pages.filter((p) => p.output.needs.includes(image!.num)).map((p) => p.index)).toEqual([2, 5]);
    const first = sp.pages[0]!.output.page;
    for (const p of sp.pages.slice(1)) expect(p.output.own.some((o) => o.num === first)).toBe(false);
  });

  it('the keystroke variants change one content stream and nothing shared', () => {
    for (const d of ['text', 'math', 'tikz']) {
      const a = splits.get(d)!, b = splits.get(`${d}-v`)!;
      expect(b.pages.length).toBe(a.pages.length);
      const changed: number[] = [];
      for (let i = 0; i < a.pages.length; i++) {
        const x = a.pages[i]!.output, y = b.pages[i]!.output;
        expect(y.page).toBe(x.page);
        expect(y.needs).toEqual(x.needs);
        if (x.own.some((o, k) => text(o.bytes) !== text(y.own[k]!.bytes))) changed.push(i);
      }
      expect(changed.length).toBe(1);
      const sa = new Map(a.resources.objects.map((o) => [o.num, text(o.bytes)]));
      for (const o of b.resources.objects) expect(text(o.bytes)).toBe(sa.get(o.num));
    }
  });
});
