/**
 * xdvipdfmx as the XeTeX module's preview back end (docs/04-engine-abi.md §7.9), tested alone:
 * tfxdvtest.{mjs,wasm} (engines/scripts/build-xdvipdfmx.sh) is libtfxdv.a without XeTeX. Each
 * case is an XDV file XeTeX wrote and the PDF stock xdvipdfmx makes of it (`xdvipdfmx -q -E`,
 * SOURCE_DATE_EPOCH=1735689600, FORCE_SOURCE_DATE=1). The XDV goes through tf_xdv_pre and
 * tf_xdv_page one page at a time, as the engine feeds it, with the object store on the hooks.
 *
 *  1. pixels: every page drawn from its bundle is bit-identical to the stock PDF's page, at the
 *     end and at its page hook (a page that refers to an object the document writes at its end,
 *     pgf's, waits for it: counted, and drawn identical at the end);
 *  2. objects: every hook offset is where its object starts, and every object in the PDF's
 *     cross-reference table was announced at that offset;
 *  3. tf_xdv_convert: byte-identical to the stock PDF;
 *  4. restore: pages fed past a memory image taken after page j, the image restored, pages j+1..n
 *     fed again: the PDF and the hook records are the uninterrupted run's.
 *
 * Needs TF_XDV_CORPUS (a folder of cases: <case>/doc.xdv, ref.pdf and the files the XDV names,
 * made by make-xdv-corpus.mjs beside this file) and TF_XDV_TEXMF (the TeX tree the XDV was made
 * with, mounted at /texmf, with web2c/texmf.cnf and dvipdfmx/dvipdfmx.cfg); skipped without them.
 * TF_XDVTEST overrides the module's path. xetex-fidelity.test.ts runs the library in the engine.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as mupdf from 'mupdf';
import type { PageInfo, PdfObject } from '@texforge/protocol';
import { readPageInfo } from '../../../engine-wasm/src/engine.ts';
import { assemblePage } from '../../../preview/src/assemble/assemble.ts';
import { ObjectStore, type PdfObjectsOutput } from '../../src/objects/index.ts';

mupdf.setLog({ warning: () => {}, error: () => {} });

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const MOD = process.env.TF_XDVTEST ?? path.join(ROOT, 'engines/build/xdvipdfmx/tfxdvtest.mjs');
const CORPUS = process.env.TF_XDV_CORPUS ?? '';
const TEXMF = process.env.TF_XDV_TEXMF ?? '';
const READY = fs.existsSync(MOD) && !!CORPUS && fs.existsSync(CORPUS) && !!TEXMF && fs.existsSync(TEXMF);
const CASES = READY ? fs.readdirSync(CORPUS).filter((c) => fs.existsSync(path.join(CORPUS, c, 'doc.xdv'))).sort() : [];
const EPOCH = 1735689600;
const TF_MODE_CLOCK = 4;
const SCALE = 2;

// ---------------------------------------------------------------- the XDV, split as the engine ships it

/** The preamble (pre .. end of comment) and each page (bop .. eop, font definitions included). */
export function splitXdv(x: Uint8Array): { pre: Uint8Array; pages: Uint8Array[] } {
  if (x[0] !== 247) throw new Error('not a DVI/XDV file');
  const preLen = 15 + x[14]!;
  const pages: Uint8Array[] = [];
  const un = (p: number, k: number) => { let v = 0; for (let i = 0; i < k; i++) v = v * 256 + x[p + i]!; return v; };
  let p = preLen;
  for (;;) {
    while (x[p] === 138) p++; // nop
    if (x[p] === 248) break; // post
    if (x[p] !== 139) throw new Error(`bop expected at ${p}, found ${x[p]}`);
    const start = p;
    p += 45;
    for (;;) {
      const o = x[p]!;
      if (o === 140) { p++; break; }
      if (o <= 127 || o === 138 || o === 141 || o === 142 || o === 147 || o === 152 || o === 161 || o === 166 || (o >= 171 && o <= 234) || o === 250 || o === 251) p += 1;
      else if (o >= 128 && o <= 131) p += 1 + (o - 127);
      else if (o >= 133 && o <= 136) p += 1 + (o - 132);
      else if (o === 132 || o === 137) p += 9;
      else if (o >= 143 && o <= 146) p += 1 + (o - 142);
      else if (o >= 148 && o <= 151) p += 1 + (o - 147);
      else if (o >= 153 && o <= 156) p += 1 + (o - 152);
      else if (o >= 157 && o <= 160) p += 1 + (o - 156);
      else if (o >= 162 && o <= 165) p += 1 + (o - 161);
      else if (o >= 167 && o <= 170) p += 1 + (o - 166);
      else if (o >= 235 && o <= 238) p += 1 + (o - 234);
      else if (o >= 239 && o <= 242) { const k = o - 238; p += 1 + k + un(p + 1, k); }
      else if (o >= 243 && o <= 246) { const k = o - 242; const q = p + 1 + k + 12; p = q + 2 + x[q]! + x[q + 1]!; }
      else if (o === 252) {
        const flags = un(p + 9, 2);
        p += 1 + 4 + 4 + 2;
        p += 1 + x[p]! + 4;
        for (const f of [0x0200, 0x1000, 0x2000, 0x4000]) if (flags & f) p += 4;
      } else if (o === 253) { p += 1 + 4; p += 2 + un(p, 2) * 10; }
      else if (o === 254) { p += 1; p += 2 + un(p, 2) * 2; p += 4; p += 2 + un(p, 2) * 10; }
      else if (o === 255) p += 2;
      else throw new Error(`opcode ${o} at ${p}`);
    }
    pages.push(x.subarray(start, p));
  }
  return { pre: x.subarray(0, preLen), pages };
}

// ---------------------------------------------------------------- the module

interface Records {
  objects: Array<{ num: number; kind: number; offset: number }>;
  pages: Array<{ index: number; pageObject: number; parentObject: number; info: PageInfo }>;
  dests: Array<{ name: string; page: number; x: number; y: number }>;
}

interface AtHook { output: PdfObjectsOutput; resources: PdfObject[]; missing: number[] }

interface Lib {
  M: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  rec: Records;
  store: ObjectStore;
  atHook: AtHook[];
  stderr: string[];
  call(name: string, ...args: Array<number | string | Uint8Array>): number;
  pdf(): Uint8Array;
}

let wasmBinary: Uint8Array | undefined;

const latin1 = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };

async function load(caseName: string, clock: boolean): Promise<Lib> {
  const create = (await import(MOD)).default;
  wasmBinary ??= fs.readFileSync(MOD.replace(/\.mjs$/, '.wasm'));
  const rec: Records = { objects: [], pages: [], dests: [] };
  const stderr: string[] = [];
  const atHook: AtHook[] = [];
  let lib!: Lib;
  const M = await create({
    wasmBinary,
    noInitialRun: true,
    thisProgram: '/bin/xetex',
    print: () => {},
    printErr: (s: string) => stderr.push(s),
    preRun: [(m: any) => Object.assign(m.ENV, { TEXMFCNF: '/texmf/web2c', SOURCE_DATE_EPOCH: String(EPOCH), FORCE_SOURCE_DATE: '1' })], // eslint-disable-line @typescript-eslint/no-explicit-any
    tfHost: {
      pdfObject: (num: number, kind: number, offset: number) => { rec.objects.push({ num, kind, offset }); lib.store.pdfObject(num, kind, offset); },
      page: (index: number, pageObject: number, parentObject: number, ptr: number) => {
        const heap: Uint8Array = M.HEAPU8;
        const info = readPageInfo(new DataView(heap.buffer), heap, ptr);
        rec.pages.push({ index, pageObject, parentObject, info });
        lib.store.page(index, pageObject, parentObject, info);
        const ch = lib.store.takeChanges();
        atHook.push({ output: lib.store.pageOutput(index), resources: ch.resources?.objects ?? [], missing: lib.store.storedPage(index)!.missing.slice() });
      },
      dest: (ptr: number, len: number, page: number, x: number, y: number) => {
        const name = latin1(M.HEAPU8.subarray(ptr, ptr + len));
        rec.dests.push({ name, page, x, y });
        lib.store.destination(name, page, x, y);
      },
    },
  });
  M.FS.mkdir('/bin');
  M.FS.writeFile('/bin/xetex', '');
  M.FS.mkdir('/texmf');
  M.FS.mount(M.NODEFS, { root: TEXMF }, '/texmf');
  M.FS.mkdir('/work');
  for (const f of fs.readdirSync(path.join(CORPUS, caseName))) {
    if (/^(doc\.(xdv|png|jpe?g|pdf)|ref\.pdf)$/.test(f) || /\.(png|jpe?g|pdf)$/i.test(f)) M.FS.writeFile(`/work/${f}`, fs.readFileSync(path.join(CORPUS, caseName, f)));
  }
  M.FS.chdir('/work');
  const ctl = M._tf_ctl();
  const dv = () => new DataView(M.HEAPU8.buffer);
  if (clock) {
    dv().setInt32(ctl + 4, TF_MODE_CLOCK, true);
    dv().setBigInt64(ctl + 56, BigInt(EPOCH), true);
  }
  const call = (name: string, ...args: Array<number | string | Uint8Array>) => {
    const ptrs: number[] = [];
    const conv = args.map((a) => {
      if (typeof a === 'number') return a;
      const b = typeof a === 'string' ? new TextEncoder().encode(a + '\0') : a;
      const ptr = M._malloc(b.length + 1);
      M.HEAPU8.set(b, ptr);
      ptrs.push(ptr);
      return ptr;
    });
    const r = M[`_${name}`](...conv);
    for (const ptr of ptrs) M._free(ptr);
    return r;
  };
  const pdf = (): Uint8Array => {
    try { return M.FS.readFile('/work/doc.pdf'); } catch { return new Uint8Array(0); }
  };
  lib = { M, rec, store: new ObjectStore({ read: pdf }), atHook, stderr, call, pdf };
  call('tf_xdv_test_init', '/bin/xetex');
  return lib;
}

/** A preview run of the whole XDV, page by page; `between(j)` runs after page j. */
async function preview(caseName: string, between?: (lib: Lib, j: number) => void): Promise<Lib & { n: number }> {
  const { pre, pages } = splitXdv(fs.readFileSync(path.join(CORPUS, caseName, 'doc.xdv')));
  const lib = await load(caseName, true);
  expect(lib.call('tf_xdv_open', 'doc.pdf')).toBe(0);
  expect(lib.call('tf_xdv_pre', pre, pre.length)).toBe(0);
  for (let j = 0; j < pages.length; j++) {
    expect(lib.call('tf_xdv_page', pages[j]!, pages[j]!.length), `${caseName} page ${j}: ${lib.stderr.join('\n')}`).toBe(0);
    between?.(lib, j);
  }
  expect(lib.call('tf_xdv_close')).toBe(0);
  lib.store.finish();
  return Object.assign(lib, { n: pages.length });
}

function pixmap(doc: mupdf.Document, i: number): Uint8ClampedArray {
  const p = doc.loadPage(i);
  const pix = p.toPixmap(mupdf.Matrix.scale(SCALE, SCALE), mupdf.ColorSpace.DeviceRGB, false);
  const px = pix.getPixels().slice();
  pix.destroy();
  p.destroy();
  return px;
}
const same = (a: Uint8ClampedArray, b: Uint8ClampedArray) => a.length === b.length && a.every((v, i) => v === b[i]);
const bundleDoc = (out: PdfObjectsOutput, shared: Map<number, PdfObject>) =>
  mupdf.Document.openDocument(assemblePage(out, (n) => shared.get(n)).bytes, 'application/pdf');

/** The in-use entries of the PDF's (last, classic) cross-reference table. */
function xref(pdf: Uint8Array): Map<number, number> {
  const t = latin1(pdf);
  const at = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(t)![1]);
  expect(t.slice(at, at + 4)).toBe('xref');
  const m = new Map<number, number>();
  const re = /(\d+) (\d+)\r?\n/y;
  re.lastIndex = at + 5;
  let sec: RegExpExecArray | null;
  while ((sec = re.exec(t))) {
    const first = Number(sec[1]), count = Number(sec[2]);
    let p = re.lastIndex;
    for (let i = 0; i < count; i++, p += 20) if (t[p + 17] === 'n') m.set(first + i, Number(t.slice(p, p + 10)));
    re.lastIndex = p;
  }
  return m;
}

const summary: string[] = [];

describe.skipIf(!READY)('xdvipdfmx library (tfxdvtest)', () => {
  it.each(CASES)('%s: 1-2. every page drawn from its bundle is the stock page; objects and offsets', async (c) => {
    const lib = await preview(c);
    const ref = mupdf.Document.openDocument(fs.readFileSync(path.join(CORPUS, c, 'ref.pdf')), 'application/pdf');
    try {
      expect(lib.store.pageCount).toBe(ref.countPages());
      expect(lib.rec.pages.map((p) => p.index)).toEqual([...Array(lib.n).keys()]);
      // 1. at the end
      const shared = new Map<number, PdfObject>();
      for (const h of lib.atHook) for (const o of h.resources) shared.set(o.num, o);
      for (const o of lib.store.takeChanges().resources?.objects ?? []) shared.set(o.num, o);
      for (let i = 0; i < lib.n; i++) {
        const doc = bundleDoc(lib.store.pageOutput(i), shared);
        try {
          expect(doc.asPDF()!.wasRepaired()).toBe(false);
          expect(same(pixmap(doc, 0), pixmap(ref, i)), `${c} page ${i}`).toBe(true);
        } finally {
          doc.destroy();
        }
      }
      // 1. at the page hook: what has been given out by then; for a page waiting for late
      // objects, those as a later run has them (the store's stand-ins), and nothing else
      const given = new Map<number, PdfObject>();
      let atHookSame = 0, waiting = 0;
      lib.atHook.forEach((h, i) => {
        for (const o of h.resources) given.set(o.num, o);
        const resolve = new Map(given);
        for (const n of h.missing) resolve.set(n, shared.get(n)!);
        if (h.missing.length) waiting++;
        const doc = bundleDoc({ ...h.output, needs: [...h.output.needs, ...h.missing] }, resolve);
        try {
          expect(same(pixmap(doc, 0), pixmap(ref, i)), `${c} page ${i} at its hook`).toBe(true);
          atHookSame++;
        } finally {
          doc.destroy();
        }
      });
      // 2. offsets and announcements
      const pdf = lib.pdf();
      const t = latin1(pdf);
      for (const r of lib.rec.objects) expect(t.startsWith(`${r.num} 0 obj`, r.offset), `object ${r.num} at ${r.offset}`).toBe(true);
      const latest = new Map(lib.rec.objects.map((r) => [r.num, r.offset]));
      const table = xref(pdf);
      let announced = 0;
      for (const [num, off] of table) { expect(latest.get(num), `object ${num}`).toBe(off); announced++; }
      expect(latest.size).toBe(table.size);
      expect(lib.rec.objects.length).toBe(table.size); // each written once
      summary.push(`${c}: ${lib.n} pages, all identical at the end; ${atHookSame} identical at their hook (${waiting} of them waiting for late objects, drawn with stand-ins) (${[...new Set(lib.atHook.map((h) => h.missing.length))].join('/')} missing); ${announced} objects announced at their offsets; ${lib.rec.dests.length} destinations`);
    } finally {
      ref.destroy();
    }
  }, 120_000);

  it.each(CASES)('%s: 3. tf_xdv_convert is byte-identical to stock xdvipdfmx', async (c) => {
    for (const clock of [false, true]) {
      const lib = await load(c, clock);
      expect(lib.call('tf_xdv_convert', 'doc.xdv', 'doc.pdf'), lib.stderr.join('\n')).toBe(0);
      const ref = fs.readFileSync(path.join(CORPUS, c, 'ref.pdf'));
      expect(Buffer.from(lib.pdf()).equals(ref), `${c}${clock ? ' (TF_MODE_CLOCK)' : ''}`).toBe(true);
      expect(lib.call('tf_xdv_convert', 'doc.xdv', 'doc.pdf')).toBe(1); // once per memory image
    }
  }, 120_000);

  it.each(CASES)('%s: 4. restore a memory image taken between pages and feed the rest again', async (c) => {
    const clean = await preview(c);
    const { pre, pages } = splitXdv(fs.readFileSync(path.join(CORPUS, c, 'doc.xdv')));
    const n = pages.length;
    let runs = 0;
    // The image is taken after page j (j = -1: after the preamble), pages up to k are fed, the
    // image is restored, and pages j+1..n are fed again.
    for (let j = -1; j < n; j++) {
      for (const k of new Set([j + 1, n])) {
        if (k < 0 || k > n || (k === j + 1 && k === 0)) continue;
        const lib = await load(c, true);
        lib.call('tf_xdv_open', 'doc.pdf');
        lib.call('tf_xdv_pre', pre, pre.length);
        const stream = () => Object.values(lib.M.FS.streams as Record<string, { path: string; position: number }>).find((s) => s?.path === '/work/doc.pdf');
        const exists = () => { try { lib.M.FS.stat('/work/doc.pdf'); return true; } catch { return false; } };
        const take = () => ({ mem: lib.M.HEAPU8.slice() as Uint8Array, len: exists() ? lib.pdf().length : -1, pos: stream()?.position ?? -1, objects: lib.rec.objects.length, pages: lib.rec.pages.length, dests: lib.rec.dests.length, store: lib.store.mark(), atHook: lib.atHook.length });
        let image = j < 0 ? take() : undefined;
        for (let q = 0; q < k; q++) {
          expect(lib.call('tf_xdv_page', pages[q]!, pages[q]!.length)).toBe(0);
          if (q === j) image = take();
        }
        const im = image!;
        // restore: memory (zero above the image's size), the stream's length and position, the records
        const heap: Uint8Array = lib.M.HEAPU8;
        heap.set(im.mem);
        heap.fill(0, im.mem.length);
        // (the host's stream table and file journal: the PDF is opened at the first page)
        if (im.pos < 0 && stream()) lib.M.FS.close(stream());
        if (im.len < 0) { if (exists()) lib.M.FS.unlink('/work/doc.pdf'); } else lib.M.FS.truncate('/work/doc.pdf', im.len);
        if (im.pos >= 0) stream()!.position = im.pos;
        lib.rec.objects.length = im.objects;
        lib.rec.pages.length = im.pages;
        lib.rec.dests.length = im.dests;
        lib.store.rollback(im.store);
        lib.atHook.length = im.atHook;
        for (let q = j + 1; q < n; q++) expect(lib.call('tf_xdv_page', pages[q]!, pages[q]!.length), `page ${q} after restore`).toBe(0);
        expect(lib.call('tf_xdv_close')).toBe(0);
        lib.store.finish();
        const what = `${c}: image after page ${j + 1}, fed to page ${k}`;
        expect(Buffer.from(lib.pdf()).equals(Buffer.from(clean.pdf())), what).toBe(true);
        expect(lib.store.snapshot(), what).toEqual(clean.store.snapshot());
        expect(lib.rec.objects, what).toEqual(clean.rec.objects);
        expect(lib.rec.pages, what).toEqual(clean.rec.pages);
        expect(lib.rec.dests, what).toEqual(clean.rec.dests);
        runs++;
      }
    }
    summary.push(`${c}: ${runs} restores (every image point, fed one page or all pages past it): same PDF, same ${clean.rec.objects.length} object records`);
  }, 300_000);

  it('5. a fatal error returns -1, and so does every later call until a restore', async () => {
    const c = CASES[0]!;
    const { pre, pages } = splitXdv(fs.readFileSync(path.join(CORPUS, c, 'doc.xdv')));
    const lib = await load(c, true);
    expect(lib.call('tf_xdv_page', pages[0]!, pages[0]!.length)).toBe(-1); // out of order
    expect(lib.call('tf_xdv_open', 'doc.pdf')).toBe(0);
    expect(lib.call('tf_xdv_pre', pre, pre.length)).toBe(0);
    const image = lib.M.HEAPU8.slice() as Uint8Array;
    const bad = new Uint8Array(47);
    bad[0] = 139; bad[45] = 249; bad[46] = 140; // bop, post_post, eop
    expect(lib.call('tf_xdv_page', bad, bad.length)).toBe(-1);
    expect(lib.stderr.join('\n')).toMatch(/xdvipdfmx:fatal/);
    expect(lib.call('tf_xdv_page', pages[0]!, pages[0]!.length)).toBe(-1);
    expect(lib.call('tf_xdv_close')).toBe(-1);
    const heap: Uint8Array = lib.M.HEAPU8;
    heap.set(image);
    heap.fill(0, image.length);
    for (const p of pages) expect(lib.call('tf_xdv_page', p, p.length)).toBe(0);
    expect(lib.call('tf_xdv_close')).toBe(0);
    expect(lib.pdf().length).toBeGreaterThan(0);
  });

  it('summary', () => {
    console.log(`[xdvipdfmx]\n  ${summary.join('\n  ')}`);
  });
});
