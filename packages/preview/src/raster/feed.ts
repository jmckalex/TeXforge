/**
 * The three ways of feeding MuPDF a page (docs/08-preview.md §2). Each keeps MuPDF's documents for
 * the pages it has been asked for and hands back a loaded page that is current for the page's
 * latest version.
 *
 *  fresh        a new one-page document for every version of a page;
 *  incremental  per page, one growing document: changed objects and a new cross-reference section
 *               are appended to a buffer in wasm memory and the document is reopened;
 *  live         one document for all pages, never reopened: changed objects are replaced through
 *               MuPDF's object API, and the page tree is pointed at the page being drawn, so
 *               that fonts and their glyphs stay loaded across keystrokes and across pages.
 *
 * Works in a browser worker and in Node.
 */
import * as mupdf from 'mupdf';
import type { Page, PdfObject } from '@texforge/protocol';
import { assemblePage, incrementalUpdate, type Assembled } from '../assemble/assemble.ts';
import type { PdfObjectsOutput } from '../assemble/split.ts';
import { scanObject } from '../assemble/scan.ts';
import { parseObject, type PdfValue } from '../assemble/value.ts';
import type { ResourceStore } from './store.ts';
import type { Strategy } from './types.ts';

export type BundlePage = Page & { output: PdfObjectsOutput };

/** What the last `load` that had work to do did, for the benchmark. Milliseconds. */
export interface FeedTimings {
  /** Building bytes or objects on the JavaScript side: assembling, an update section, parsing and writing objects. */
  assemble: number;
  /** MuPDF opening the document (if it did) and loading the page. */
  open: number;
  /** Objects written or appended (0 if the page was already current). */
  written: number;
  /** MuPDF's resource store was emptied because a cached kind of object was replaced. */
  purged: boolean;
  /** The document was built from scratch (first load, or compaction). */
  rebuilt: boolean;
}

export interface Feeder {
  readonly strategy: Strategy;
  /** A loaded MuPDF page, current for `page`. Valid until the next call for any index. */
  load(index: number, page: BundlePage, store: ResourceStore): mupdf.PDFPage;
  drop(index: number): void;
  dispose(): void;
  readonly last: FeedTimings;
}

const now = (): number => performance.now();

function objectsOf(page: BundlePage, store: ResourceStore): PdfObject[] {
  const out = page.output.own.slice();
  for (const n of page.output.needs) {
    const o = store.resolve(n, page.epoch);
    if (o) out.push(o);
  }
  return out;
}

function assembleFor(page: BundlePage, store: ResourceStore): Assembled {
  return assemblePage(page.output, (n) => store.resolve(n, page.epoch));
}

function openPdf(source: Uint8Array | mupdf.Buffer): mupdf.PDFDocument {
  const doc = mupdf.Document.openDocument(source, 'application/pdf').asPDF();
  if (!doc) throw new Error('MuPDF did not open the page as a PDF');
  return doc;
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// ---------------------------------------------------------------- 1. fresh

interface FreshState {
  page: BundlePage;
  doc: mupdf.PDFDocument;
  mu: mupdf.PDFPage;
}

export class FreshFeeder implements Feeder {
  readonly strategy = 'fresh' as const;
  last: FeedTimings = { assemble: 0, open: 0, written: 0, purged: false, rebuilt: false };
  readonly #docs = new Map<number, FreshState>();

  load(index: number, page: BundlePage, store: ResourceStore): mupdf.PDFPage {
    const cur = this.#docs.get(index);
    if (cur && cur.page === page) {
      return cur.mu;
    }
    this.drop(index);
    const t0 = now();
    const asm = assembleFor(page, store);
    const t1 = now();
    const doc = openPdf(asm.bytes);
    const mu = doc.loadPage(0);
    const t2 = now();
    this.#docs.set(index, { page, doc, mu });
    this.last = { assemble: t1 - t0, open: t2 - t1, written: page.output.own.length + page.output.needs.length, purged: false, rebuilt: true };
    return mu;
  }

  drop(index: number): void {
    const cur = this.#docs.get(index);
    if (!cur) return;
    cur.mu.destroy();
    cur.doc.destroy();
    this.#docs.delete(index);
  }

  dispose(): void {
    for (const i of [...this.#docs.keys()]) this.drop(i);
  }
}

// ---------------------------------------------------------------- 2. incremental

interface IncrementalState {
  page: BundlePage;
  /** The growing file, in wasm memory. Never appended to while `doc` is open. */
  buf: mupdf.Buffer;
  length: number;
  baseLength: number;
  xref: number;
  size: number;
  root: number;
  /** The bytes in effect in the file for each object number. */
  written: Map<number, Uint8Array>;
  updates: number;
  doc: mupdf.PDFDocument | null;
  mu: mupdf.PDFPage | null;
}

export interface IncrementalOptions {
  /** Rebuild from scratch after this many updates (default 64)… */
  maxUpdates?: number;
  /** …or when the appended bytes exceed this multiple of the base file (default 1). */
  maxGrowth?: number;
}

export class IncrementalFeeder implements Feeder {
  readonly strategy = 'incremental' as const;
  last: FeedTimings = { assemble: 0, open: 0, written: 0, purged: false, rebuilt: false };
  readonly #docs = new Map<number, IncrementalState>();
  readonly #maxUpdates: number;
  readonly #maxGrowth: number;

  constructor(options: IncrementalOptions = {}) {
    this.#maxUpdates = options.maxUpdates ?? 64;
    this.#maxGrowth = options.maxGrowth ?? 1;
  }

  load(index: number, page: BundlePage, store: ResourceStore): mupdf.PDFPage {
    let st = this.#docs.get(index);
    if (st && st.page === page && st.mu) {
      return st.mu;
    }
    const t0 = now();
    let written = 0;
    let rebuilt = false;
    const tooBig = st !== undefined && (st.updates >= this.#maxUpdates || st.length - st.baseLength > this.#maxGrowth * st.baseLength);
    if (!st || tooBig || st.page.output.parent !== page.output.parent || st.page.output.inherited !== page.output.inherited || st.page.output.page !== page.output.page) {
      // From scratch. (A change of page object, parent or inherited attributes could be an update
      // too, but it does not happen on the keystroke path.)
      this.drop(index);
      const asm = assembleFor(page, store);
      const objs = objectsOf(page, store);
      st = {
        page,
        buf: new mupdf.Buffer(asm.bytes),
        length: asm.bytes.length,
        baseLength: asm.bytes.length,
        xref: asm.xref,
        size: asm.size,
        root: asm.catalog,
        written: new Map(objs.map((o) => [o.num, o.bytes])),
        updates: 0,
        doc: null,
        mu: null,
      };
      this.#docs.set(index, st);
      written = objs.length;
      rebuilt = true;
    } else {
      const delta: PdfObject[] = [];
      for (const o of objectsOf(page, store)) {
        const cur = st.written.get(o.num);
        if (cur && sameBytes(cur, o.bytes)) continue;
        if (o.num === st.root) throw new Error(`incremental: object ${o.num} collides with the catalog`);
        delta.push(o);
      }
      for (const o of delta) {
        st.written.set(o.num, o.bytes);
        if (o.num >= st.size) st.size = o.num + 1;
      }
      // MuPDF reads the buffer in place: close the document before the buffer grows.
      st.mu?.destroy();
      st.doc?.destroy();
      st.mu = null;
      st.doc = null;
      if (delta.length > 0) {
        const upd = incrementalUpdate(delta, st.length, st.xref, st.size, st.root);
        st.buf.writeBuffer(upd.bytes);
        st.xref = upd.xref;
        st.length += upd.bytes.length;
        st.updates++;
      }
      st.page = page;
      written = delta.length;
    }
    const t1 = now();
    st.doc = openPdf(st.buf);
    st.mu = st.doc.loadPage(0);
    const t2 = now();
    this.last = { assemble: t1 - t0, open: t2 - t1, written, purged: false, rebuilt };
    return st.mu;
  }

  drop(index: number): void {
    const st = this.#docs.get(index);
    if (!st) return;
    st.mu?.destroy();
    st.doc?.destroy();
    st.buf.destroy();
    this.#docs.delete(index);
  }

  dispose(): void {
    for (const i of [...this.#docs.keys()]) this.drop(i);
  }

  /** For tests: the current file of a page. */
  fileOf(index: number): Uint8Array | null {
    const st = this.#docs.get(index);
    return st ? st.buf.asUint8Array().slice(0, st.length) : null;
  }
}

// ---------------------------------------------------------------- 3. live

/** Builds a MuPDF object from a parsed PDF value, bound to `doc`. */
export function toMupdf(doc: mupdf.PDFDocument, v: PdfValue): mupdf.PDFObject {
  if (v === null) return doc.newNull();
  if (typeof v === 'boolean') return doc.newBoolean(v);
  if (typeof v === 'number') return doc.newInteger(v);
  if (Array.isArray(v)) {
    const a = doc.newArray();
    for (const x of v) a.push(toMupdf(doc, x));
    return a;
  }
  if ('real' in v) return doc.newReal(v.real);
  if ('name' in v) return doc.newName(v.name);
  if ('str' in v) return doc.newByteString(v.str);
  if ('ref' in v) return doc.newIndirect(v.ref);
  const d = doc.newDictionary();
  for (const [k, x] of v.dict) d.put(k, toMupdf(doc, x));
  return d;
}

const RESOURCE_KEYS = new Set(['Font', 'XObject', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading', 'ProcSet', 'Properties']);
const CONTENT_STREAM_KEYS = new Set(['Length', 'Filter', 'DecodeParms']);

/**
 * Whether replacing this object in a live document can leave MuPDF drawing a stale copy.
 *
 * MuPDF keeps fonts, images, shadings, functions, colour spaces and the like in its resource
 * store, keyed by object number, and `pdf_update_object` does not evict them (verified: a font
 * replaced in place is still drawn with the old font until `emptyStore()`). Objects that are read
 * afresh every time a page is loaded or run are safe: the Page dictionary, content streams,
 * resource dictionaries, annotations, form XObjects, arrays of references. Anything else is
 * treated as cached.
 */
export function cachedKind(bytes: Uint8Array): boolean {
  let info;
  try {
    info = scanObject(bytes, 0);
  } catch {
    return true;
  }
  if (info.type === 'Page' || info.type === 'Annot') return false;
  if (info.type === 'XObject' && info.subtype === 'Form') return false;
  if (info.keys.size === 0) {
    // not a dictionary: an array of references (/Annots) is safe; a colour space array is not
    return !onlyRefsArray(bytes, info.start, info.end);
  }
  const keys = [...info.keys.keys()];
  if (info.stream) return !keys.every((k) => CONTENT_STREAM_KEYS.has(k));
  if (info.type === null && keys.every((k) => RESOURCE_KEYS.has(k))) return false;
  return true;
}

function onlyRefsArray(bytes: Uint8Array, start: number, end: number): boolean {
  try {
    const p = parseObject(bytes.subarray(start, end));
    return Array.isArray(p.value) && p.value.every((x) => typeof x === 'object' && x !== null && 'ref' in x);
  } catch {
    return false;
  }
}

const danglingCache = new WeakMap<BundlePage, number[]>();

/** Numbers the page's own objects refer to that are neither its objects, its needs nor its parent. */
export function danglingRefs(page: BundlePage): number[] {
  const cached = danglingCache.get(page);
  if (cached) return cached;
  const out = page.output;
  const present = new Set<number>([out.parent, ...out.needs]);
  for (const o of out.own) present.add(o.num);
  const missing = new Set<number>();
  for (const o of out.own) {
    try {
      for (const r of scanObject(o.bytes, 0).refs) if (!present.has(r.num)) missing.add(r.num);
    } catch {
      // unreadable: MuPDF will say so when it draws
    }
  }
  const list = [...missing];
  danglingCache.set(page, list);
  return list;
}

export interface LiveOptions {
  /** Empty MuPDF's store when a cached kind of object is replaced (default true). Off only to demonstrate the stale-cache problem. */
  purge?: boolean;
}

export class LiveFeeder implements Feeder {
  readonly strategy = 'live' as const;
  last: FeedTimings = { assemble: 0, open: 0, written: 0, purged: false, rebuilt: false };
  #doc: mupdf.PDFDocument | null = null;
  #mu: mupdf.PDFPage | null = null;
  /** The bytes in effect in the document for each object number. */
  readonly #loaded = new Map<number, Uint8Array>();
  #catalog = 0;
  /** What the page tree currently shows. */
  #tree: { parent: number; pageNum: number; inherited: string } | null = null;
  #shown: { index: number; page: BundlePage } | null = null;
  readonly #purge: boolean;
  /** Times the store was emptied, for diagnostics. */
  purges = 0;

  constructor(options: LiveOptions = {}) {
    this.#purge = options.purge ?? true;
  }

  load(index: number, page: BundlePage, store: ResourceStore): mupdf.PDFPage {
    if (this.#shown && this.#shown.index === index && this.#shown.page === page && this.#mu) {
      return this.#mu;
    }
    const t0 = now();
    if (!this.#doc) {
      const asm = assembleFor(page, store);
      const t1 = now();
      this.#doc = openPdf(asm.bytes);
      this.#doc.setPageTreeCache(false);
      this.#catalog = asm.catalog;
      for (const o of objectsOf(page, store)) this.#loaded.set(o.num, o.bytes);
      this.#tree = { parent: page.output.parent, pageNum: page.output.page, inherited: page.output.inherited };
      this.#mu = this.#doc.loadPage(0);
      this.#shown = { index, page };
      const t2 = now();
      this.last = { assemble: t1 - t0, open: t2 - t1, written: this.#loaded.size, purged: false, rebuilt: true };
      return this.#mu;
    }
    const doc = this.#doc;
    let written = 0;
    let purge = false;
    for (const o of objectsOf(page, store)) {
      const cur = this.#loaded.get(o.num);
      if (cur && sameBytes(cur, o.bytes)) continue;
      if (o.num === this.#catalog) this.#moveCatalog();
      if (cur && !purge && cachedKind(cur)) purge = true;
      this.#write(o);
      written++;
    }
    // A number the page refers to without carrying it (an object the engine has not written yet,
    // on a provisional page; another page named by a link) must not find an object another page
    // or epoch left in this document under that number. (M7)
    for (const n of danglingRefs(page)) {
      const cur = this.#loaded.get(n);
      if (!cur) continue;
      if (!purge && cachedKind(cur)) purge = true;
      this.#ensureNumber(n);
      const ref = doc.newIndirect(n);
      ref.writeObject(doc.newNull());
      ref.destroy();
      this.#loaded.delete(n);
      written++;
    }
    const out = page.output;
    const tree = this.#tree!;
    if (tree.parent !== out.parent || tree.pageNum !== out.page || tree.inherited !== out.inherited) {
      // a page tree under the catalog's number would put the catalog over it (or it over the
      // catalog): no page at all ("invalid page number"). A picture session's page does it when
      // the engine's next object, a font, takes the old tree's number and the tree the next.
      if (out.parent === this.#catalog) this.#moveCatalog();
      this.#writeSource(out.parent, `<< /Type /Pages /Kids [ ${out.page} 0 R ] /Count 1${out.inherited ? ' ' + out.inherited : ''} >>`);
      if (tree.parent !== out.parent) this.#writeSource(this.#catalog, `<< /Type /Catalog /Pages ${out.parent} 0 R >>`);
      this.#tree = { parent: out.parent, pageNum: out.page, inherited: out.inherited };
    }
    if (purge && this.#purge) {
      mupdf.emptyStore();
      this.purges++;
    }
    const t1 = now();
    this.#mu?.destroy();
    this.#mu = doc.loadPage(0);
    this.#shown = { index, page };
    const t2 = now();
    this.last = { assemble: t1 - t0, open: t2 - t1, written, purged: purge && this.#purge, rebuilt: false };
    return this.#mu;
  }

  #ensureNumber(num: number): void {
    const doc = this.#doc!;
    while (doc.countObjects() <= num) doc.createObject();
  }

  #write(o: PdfObject): void {
    const doc = this.#doc!;
    const parsed = parseObject(o.bytes);
    if (parsed.num !== o.num) throw new Error(`live: object ${o.num} says it is ${parsed.num}`);
    this.#ensureNumber(o.num);
    const ref = doc.newIndirect(o.num);
    ref.writeObject(toMupdf(doc, parsed.value));
    if (parsed.stream) ref.writeRawStream(parsed.stream);
    ref.destroy();
    this.#loaded.set(o.num, o.bytes);
  }

  #writeSource(num: number, dict: string): void {
    const bytes = new TextEncoder().encode(`${num} 0 obj\n${dict}\nendobj\n`);
    this.#write({ num, bytes });
    this.#loaded.delete(num); // not one of the engine's objects
  }

  #moveCatalog(): void {
    const doc = this.#doc!;
    const old = this.#catalog;
    const num = Math.max(doc.countObjects(), old + 1);
    this.#catalog = num;
    this.#writeSource(num, `<< /Type /Catalog /Pages ${this.#tree!.parent} 0 R >>`);
    doc.getTrailer().put('Root', doc.newIndirect(num));
  }

  drop(index: number): void {
    if (this.#shown?.index === index) this.#shown = null;
  }

  dispose(): void {
    this.#mu?.destroy();
    this.#doc?.destroy();
    this.#mu = null;
    this.#doc = null;
    this.#loaded.clear();
    this.#shown = null;
    this.#tree = null;
  }
}

export function makeFeeder(strategy: Strategy): Feeder {
  switch (strategy) {
    case 'fresh':
      return new FreshFeeder();
    case 'incremental':
      return new IncrementalFeeder();
    case 'live':
      return new LiveFeeder();
  }
}
