import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import * as mupdf from 'mupdf';
import type { PdfObject } from '@texforge/protocol';
import { assemblePage, incrementalUpdate, MissingObjectError } from '../src/assemble/assemble.ts';
import type { PdfObjectsOutput } from '../src/assemble/split.ts';
import { bytes, text } from './helpers.ts';

const obj = (num: number, body: string): PdfObject => ({ num, bytes: bytes(`${num} 0 obj\n${body}\nendobj\n`) });

/** A page with a base-14 font, so that no font file is needed. */
function page(nums: { page: number; contents: number; font: number; parent: number }, word = 'Hello'): {
  out: PdfObjectsOutput;
  shared: Map<number, PdfObject>;
} {
  const content = `BT /F1 24 Tf 72 720 Td (${word}) Tj ET`;
  return {
    out: {
      kind: 'pdf-objects',
      page: nums.page,
      parent: nums.parent,
      own: [
        obj(nums.contents, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`),
        obj(nums.page, `<< /Type /Page /Parent ${nums.parent} 0 R /Contents ${nums.contents} 0 R /Resources << /Font << /F1 ${nums.font} 0 R >> >> /MediaBox [0 0 612 792] >>`),
      ],
      needs: [nums.font],
      inherited: '',
    },
    shared: new Map([[nums.font, obj(nums.font, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')]]),
  };
}

/** Checks the cross-reference table of `pdf` against the objects in it; returns the listed numbers. */
function checkXref(pdf: Uint8Array): number[] {
  const s = text(pdf);
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(s)![1]);
  expect(s.slice(startxref, startxref + 5)).toBe('xref\n');
  let p = startxref + 5;
  const listed: number[] = [];
  let lastEnd = -1;
  while (!s.startsWith('trailer', p)) {
    const line = /^(\d+) (\d+)\n/.exec(s.slice(p))!;
    const first = Number(line[1]), count = Number(line[2]);
    expect(first).toBeGreaterThan(lastEnd); // ascending, non-overlapping
    p += line[0].length;
    for (let n = first; n < first + count; n++) {
      const e = s.slice(p, p + 20);
      expect(e).toMatch(/^\d{10} \d{5} [nf] \n$/);
      if (e[17] === 'n') {
        const off = Number(e.slice(0, 10));
        expect(s.slice(off, off + `${n} 0 obj`.length)).toBe(`${n} 0 obj`);
        listed.push(n);
      } else expect(n).toBe(0);
      p += 20;
    }
    lastEnd = first + count - 1;
  }
  // every object in the file is listed, and nothing else
  const present = [...s.matchAll(/(?:^|\n)(\d+) 0 obj/g)].map((m) => Number(m[1])).sort((a, b) => a - b);
  expect(listed.slice().sort((a, b) => a - b)).toEqual(present);
  return listed;
}

describe('assemblePage', () => {
  it('builds a one-page PDF that MuPDF opens without repair, numbers untouched', () => {
    const { out, shared } = page({ page: 40, contents: 41, font: 7, parent: 30 });
    const asm = assemblePage(out, (n) => shared.get(n));
    expect(asm.catalog).toBe(42);
    expect(asm.size).toBe(43);
    const s = text(asm.bytes);
    expect(s.startsWith('%PDF-1.7\n')).toBe(true);
    expect(s).toContain('30 0 obj\n<< /Type /Pages /Kids [ 40 0 R ] /Count 1 >>');
    expect(s).toContain('/Root 42 0 R');
    expect(checkXref(asm.bytes)).toEqual([7, 30, 40, 41, 42]);
    // own objects verbatim
    for (const o of out.own) expect(s).toContain(text(o.bytes));
    const doc = mupdf.Document.openDocument(asm.bytes, 'application/pdf').asPDF()!;
    expect(doc.wasRepaired()).toBe(false);
    expect(doc.countPages()).toBe(1);
    expect(doc.countObjects()).toBe(43);
    expect(doc.loadPage(0).toStructuredText('').asText().trim()).toBe('Hello');
    doc.destroy();
  });

  it('carries inherited attributes on the page-tree node it defines', () => {
    const { out, shared } = page({ page: 3, contents: 4, font: 5, parent: 2 });
    out.inherited = '/Rotate 90';
    const doc = mupdf.Document.openDocument(assemblePage(out, (n) => shared.get(n)).bytes, 'application/pdf');
    const b = doc.loadPage(0).getBounds();
    expect([b[2] - b[0], b[3] - b[1]]).toEqual([792, 612]); // rotated
    doc.destroy();
  });

  it('refuses a missing shared object and a catalog number in use', () => {
    const { out } = page({ page: 3, contents: 4, font: 5, parent: 2 });
    expect(() => assemblePage(out, () => undefined)).toThrow(MissingObjectError);
    const { out: o2, shared } = page({ page: 3, contents: 4, font: 5, parent: 2 });
    expect(() => assemblePage(o2, (n) => shared.get(n), { catalog: 4 })).toThrow();
  });

  it('property: for any sparse set of object numbers the xref is exact and MuPDF needs no repair', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 1, max: 3000 }), { minLength: 4, maxLength: 40 }), (nums) => {
        const [pg, contents, font, parent, ...extra] = nums as [number, number, number, number, ...number[]];
        const { out, shared } = page({ page: pg, contents, font, parent });
        for (const n of extra) out.own.push(obj(n, `<< /Filler ${n} >>`));
        const asm = assemblePage(out, (n) => shared.get(n));
        expect(checkXref(asm.bytes).length).toBe(nums.length + 1);
        const doc = mupdf.Document.openDocument(asm.bytes, 'application/pdf').asPDF()!;
        try {
          expect(doc.wasRepaired()).toBe(false);
          expect(doc.loadPage(0).toStructuredText('').asText().trim()).toBe('Hello');
          for (const n of extra) expect(doc.newIndirect(n).resolve().get('Filler').asNumber()).toBe(n);
        } finally {
          doc.destroy();
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe('incrementalUpdate', () => {
  it('appends sections that MuPDF reads as the newest version, without repair', () => {
    const { out, shared } = page({ page: 3, contents: 4, font: 5, parent: 2 });
    const asm = assemblePage(out, (n) => shared.get(n));
    let file = asm.bytes;
    let xref = asm.xref;
    for (const word of ['World', 'Again', 'Done']) {
      const { out: o2 } = page({ page: 3, contents: 4, font: 5, parent: 2 }, word);
      const upd = incrementalUpdate([o2.own[0]!], file.length, xref, asm.size, asm.catalog);
      const next = new Uint8Array(file.length + upd.bytes.length);
      next.set(file);
      next.set(upd.bytes, file.length);
      file = next;
      xref = upd.xref;
      expect(text(file.subarray(xref, xref + 5))).toBe('xref\n');
      const doc = mupdf.Document.openDocument(file, 'application/pdf').asPDF()!;
      expect(doc.wasRepaired()).toBe(false);
      expect(doc.loadPage(0).toStructuredText('').asText().trim()).toBe(word);
      doc.destroy();
    }
  });
});
