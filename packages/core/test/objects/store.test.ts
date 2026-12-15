/**
 * The object store (docs/08-preview.md §1) on hand-written objects: closure, sharing, missing and
 * late objects, stand-ins, what is given out, and rollback. The engine-driven gates are in
 * ../preview-fidelity/.
 */
import { describe, expect, it } from 'vitest';
import type { PageInfo } from '@texforge/protocol';
import { ObjectStore, pageLabel, scanObject } from '../../src/objects/index.ts';

const enc = new TextEncoder();
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

/** A fake engine: appends objects to a growing stream and calls the hooks. */
class Writer {
  text = '%PDF-1.5\n%\xd0\xd4\xc5\xd8\n';
  bytes = enc.encode(this.text);
  readonly store = new ObjectStore({ read: () => this.bytes });
  obj(num: number, body: string): void {
    this.store.pdfObject(num, 1, this.bytes.length);
    this.append(`${num} 0 obj\n${body}\nendobj\n`);
  }
  append(s: string): void {
    this.text += s;
    this.bytes = enc.encode(this.text);
  }
  truncate(len: number): void {
    this.text = this.text.slice(0, len);
    this.bytes = enc.encode(this.text);
  }
  page(index: number, pageObj: number, max = 99): void {
    this.store.page(index, pageObj, 50, info(index + 1, max));
  }
}

function info(count0: number, max: number): PageInfo {
  return { box: [0, 0, 612, 792], counts: [count0, 0, 0, 0, 0, 0, 0, 0, 0, 0], maxObject: max, inherited: '' };
}

const font = (n: number, desc: number) => `<<\n/Type /Font\n/Subtype /Type1\n/BaseFont /CMR10\n/FontDescriptor ${desc} 0 R\n>>`;
const stream = (s: string) => `<<\n/Length ${s.length}\n>>\nstream\n${s}\nendstream`;
const pageDict = (contents: number, res: number, extra = '') =>
  `<<\n/Type /Page\n/Contents ${contents} 0 R\n/Resources ${res} 0 R\n/MediaBox [0 0 612 792]\n/Parent 50 0 R${extra}\n>>`;

describe('scanObject', () => {
  it('finds the end, the type and the references, not those under /Parent nor in a stream body', () => {
    const src = `7 0 obj\n<< /Type /Page /Parent 50 0 R /Kids [1 0 R 2 0 R] /A << /D [3 0 R /XYZ 1 2 null] >> /Length 12 >>\nstream\n9 0 R endobj\nendstream\nendobj\n8 0 obj`;
    const b = enc.encode(src);
    const s = scanObject(b, 0, src.indexOf('8 0 obj'));
    expect(s).toEqual({ num: 7, end: src.indexOf('8 0 obj'), type: 'Page', refs: [1, 2, 3] });
    const arr = enc.encode('4 0 obj\n[1 0 R 2.5 (a) 3 0 R]\nendobj\n');
    expect(scanObject(arr, 0, arr.length).refs).toEqual([1, 3]);
    const str = enc.encode('5 0 obj\n<< /T (a \\) 6 0 R \\( (>> 7 0 R)) /U <ab> /V 8 0 R >>\nendobj\n');
    expect(scanObject(str, 0, str.length).refs).toEqual([8]);
  });
});

describe('ObjectStore', () => {
  it('splits pages into own objects and shared fonts, excluding /Parent and other pages', () => {
    const w = new Writer();
    w.obj(4, stream('BT /F1 10 Tf (a) Tj ET'));
    w.obj(5, '<<\n/Type /Annot\n/Subtype /Link\n/Dest [20 0 R /Fit]\n>>'); // names page 2 by reference
    w.obj(3, pageDict(4, 6, '\n/Annots [5 0 R]'));
    w.obj(10, font(10, 11));
    w.obj(11, '<<\n/Type /FontDescriptor\n/FontFile 12 0 R\n>>');
    w.obj(12, stream('font program'));
    w.obj(6, '<<\n/Font << /F1 10 0 R >>\n>>');
    w.page(0, 3);
    let ch = w.store.takeChanges();
    expect(ch.pages).toEqual([0]);
    expect(ch.resources!.objects.map((o) => o.num)).toEqual([10, 11, 12]);
    const out0 = w.store.pageOutput(0);
    expect(out0.own.map((o) => o.num)).toEqual([4, 5, 3, 6]);
    expect(out0.needs).toEqual([10, 11, 12]);
    expect(out0.parent).toBe(50);
    expect(dec(out0.own[2]!.bytes)).toMatch(/^3 0 obj\n[\s\S]*endobj\n$/);
    // Page 2 is missing when page 1 ships; once written it is a page, so never part of page 1.
    expect(w.store.storedPage(0)!.missing).toEqual([20]);

    w.obj(21, stream('BT /F1 10 Tf (b) Tj ET'));
    w.obj(20, pageDict(21, 22));
    w.obj(22, '<<\n/Font << /F1 10 0 R >>\n>>');
    w.page(1, 20);
    ch = w.store.takeChanges();
    expect(ch.resources).toBeNull(); // the font went out with page 1
    expect(ch.pages).toEqual([0, 1]); // page 1 changed: its missing page 2 is settled
    expect(w.store.storedPage(0)!.missing).toEqual([]);
    expect(w.store.pageOutput(1).own.map((o) => o.num)).toEqual([21, 20, 22]);
  });

  it('makes an object shared when a second page needs it, with everything it reaches', () => {
    const w = new Writer();
    w.obj(30, '<<\n/Type /XObject\n/Subtype /Form\n/Resources 31 0 R\n/Length 0\n>>\nstream\n\nendstream');
    w.obj(31, '<<\n/ProcSet [/PDF]\n>>');
    w.obj(4, stream('/Fm1 Do'));
    w.obj(3, pageDict(4, 6));
    w.obj(6, '<<\n/XObject << /Fm1 30 0 R >>\n>>');
    w.page(0, 3);
    expect(w.store.pageOutput(0).own.map((o) => o.num)).toEqual([30, 31, 4, 3, 6]);
    expect(w.store.takeChanges().resources).toBeNull();
    w.obj(8, stream('/Fm1 Do'));
    w.obj(7, pageDict(8, 9));
    w.obj(9, '<<\n/XObject << /Fm1 30 0 R >>\n>>');
    w.page(1, 7);
    expect(w.store.takeChanges().resources!.objects.map((o) => o.num)).toEqual([30, 31]);
    expect(w.store.pageOutput(1).needs).toEqual([30, 31]);
    expect(w.store.pageOutput(0).own.map((o) => o.num)).toEqual([30, 31, 4, 3, 6]); // still drawable alone
  });

  it('waits for objects written later, then gives them out and reports the page changed', () => {
    const w = new Writer();
    w.obj(4, stream('/GS1 gs'));
    w.obj(3, pageDict(4, 6));
    w.obj(6, '<<\n/ExtGState 1 0 R\n>>'); // reserved early, written at the end (pgf)
    w.page(0, 3);
    expect(w.store.storedPage(0)!.missing).toEqual([1]);
    expect(w.store.pageOutput(0).needs).toEqual([]);
    w.store.takeChanges();
    w.obj(1, '<< /GS1 << /ca 0.5 >> >>');
    w.store.finish();
    const ch = w.store.takeChanges();
    expect(ch.pages).toEqual([0]);
    expect(ch.resources!.objects.map((o) => o.num)).toEqual([1]);
    expect(w.store.pageOutput(0).needs).toEqual([1]);
    expect(w.store.storedPage(0)!.missing).toEqual([]);
  });

  it('snapshot without bytes: between page hooks, an object begun but not yet flushed (integration)', () => {
    const w = new Writer();
    w.obj(4, stream('BT /F1 10 Tf (a) Tj ET'));
    w.obj(3, pageDict(4, 6));
    w.obj(6, '<<\n>>');
    w.page(0, 3);
    // The engine has announced object 7 but its bytes are still in pdfTeX's buffer.
    w.store.pdfObject(7, 1, w.bytes.length + 40);
    expect(() => w.store.snapshot()).toThrow(/past the written stream/);
    const s = w.store.snapshot(false);
    expect(s.records.map((r) => [r.num, r.offset, r.bytes.length])).toEqual([[4, s.records[0]!.offset, 0], [3, s.records[1]!.offset, 0], [6, s.records[2]!.offset, 0], [7, w.bytes.length + 40, 0]]);
    expect(s.pages.map((p) => p.pageObject)).toEqual([3]);
  });

  it('rolls back to a mark, and a re-run gives out only what changed', () => {
    const w = new Writer();
    w.obj(4, stream('BT /F1 10 Tf (a) Tj ET'));
    w.obj(3, pageDict(4, 6));
    w.obj(10, font(10, 11));
    w.obj(11, '<<\n/Type /FontDescriptor\n>>');
    w.obj(6, '<<\n/Font << /F1 10 0 R >>\n>>');
    w.page(0, 3);
    w.store.takeChanges();
    const mark = w.store.mark();
    const len = w.text.length;
    const after = () => {
      w.obj(8, stream('BT /F2 10 Tf (b) Tj ET'));
      w.obj(7, pageDict(8, 9));
      w.obj(12, font(12, 11)); // a second font sharing the descriptor
      w.obj(9, '<<\n/Font << /F2 12 0 R >>\n>>');
      w.page(1, 7);
      w.obj(1, '<< /Pages 50 0 R >>');
      w.store.finish();
    };
    after();
    const first = w.store.snapshot();
    expect(w.store.takeChanges().resources!.objects.map((o) => o.num)).toEqual([12]);
    w.truncate(len);
    w.store.rollback(mark);
    expect(w.store.pageCount).toBe(1);
    expect(w.store.object(12)).toBeUndefined();
    expect(w.store.snapshot().records.length).toBe(5);
    w.store.epoch = 1;
    after();
    expect(w.store.snapshot()).toEqual(first);
    const ch = w.store.takeChanges();
    expect(ch.resources).toBeNull(); // font 12's bytes are what was given out at epoch 0
    expect(ch.pages).toEqual([1]);
    expect(w.store.pageMessage(1).epoch).toBe(1);
    expect(w.store.pageMessage(0).epoch).toBe(0);

    // A stand-in: a page missing an object given out earlier names it in needs.
    w.truncate(len);
    w.store.rollback(mark);
    w.obj(8, stream('/GS1 gs'));
    w.obj(7, pageDict(8, 9));
    w.obj(9, '<<\n/Font << /F2 12 0 R >>\n>>'); // 12 not written this time
    w.page(1, 7);
    expect(w.store.storedPage(1)!.missing).toEqual([12]);
    expect(w.store.standIns(1)).toEqual([12]);
    expect(w.store.pageOutput(1).needs).toEqual([12]);
  });

  it('labels pages from \\count0', () => {
    expect([pageLabel(12), pageLabel(-4), pageLabel(-1994), pageLabel(0)]).toEqual(['12', 'iv', 'mcmxciv', '0']);
  });
});
