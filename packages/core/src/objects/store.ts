/**
 * The object store (docs/08-preview.md §1): an index over the PDF stream the engine writes in
 * preview mode, built from the object, page and destination hooks (docs/04-engine-abi.md §7), that
 * turns each shipped page into a `pdf-objects` bundle and the shared objects into `Resources`.
 *
 * - A record per object-hook call: object number, offset, epoch, and the page during whose shipout
 *   it was written. The object runs to the next record's offset (or to the end of what has been
 *   written); the scanner finds its exact end, its /Type and its references, once.
 * - The latest record for a number is the object. A number a page refers to that has no record yet
 *   is *missing* (pdfTeX writes an object reserved with \pdfobj reserveobjnum when the document
 *   says so; pgf writes its page resources at the end of the document). When it is written, the
 *   pages waiting for it gain it as a shared object and are reported changed, unless it is a page
 *   or page-tree node, which a page never includes. Until then a version given out in an earlier
 *   run stands in for it (`standIns`), if there is one.
 * - At the page hook the page's closure is found: every object reachable from the Page dictionary
 *   other than through /Parent and other than through another Page or Pages node. An object in the
 *   closure is shared if it is a font (`/Type /Font`), if an earlier page's closure had it, or if a
 *   shared object reaches it; the rest are the page's own. Shared status is acquired as pages ship:
 *   an object own to page 3 becomes shared when page 7 needs it too (page 3's bundle, which carries
 *   its own copy, stays valid).
 * - Shared objects go out once per content. `takeChanges()` returns the shared objects whose bytes
 *   differ from the newest version already given out, stamped with the current epoch; the renderer
 *   keeps versions by number and epoch (§1, "Shared objects and epochs").
 * - `mark()` and `rollback()` follow checkpoints: rollback drops every record, page, destination
 *   and classification made after the mark. What has been given out is kept (the renderer still
 *   holds it).
 *
 * Bytes are read from the PDF stream through `read`, a view of the overlay file (core Vfs's
 * `overlayFile`), only at the page hook (after the engine's flush) and on demand; everything the
 * store returns is a copy.
 *
 * No Node APIs.
 */
import type { Page, PageInfo, PdfObject, Resources } from '@texforge/protocol';
import { ObjectScanError, scanObject, type ScannedObject } from './scan.ts';

/** The `pdf-objects` variant of `PageOutput`. */
export type PdfObjectsOutput = Extract<Page['output'], { kind: 'pdf-objects' }>;

export interface ObjectStoreOptions {
  /** The PDF stream as written so far (a view is fine; it is not kept). */
  read: () => Uint8Array;
  /** Epoch stamped on records, pages and given-out versions until `epoch` is set. Default 0. */
  epoch?: number;
}

/** One object-hook call. */
export interface ObjectRecord {
  num: number;
  kind: number;
  offset: number;
  /** Pages closed before this object was written: the index of the page being shipped. */
  page: number;
  epoch: number;
}

/** A shipped page, as the store keeps it. */
export interface StoredPage {
  index: number;
  pageObject: number;
  parentObject: number;
  info: PageInfo;
  epoch: number;
  /** Record indices of the page's own objects, in file order. */
  own: number[];
  /** Shared object numbers the page needs, in file order of their records. */
  needs: number[];
  /** Numbers the page refers to that had not been written when it shipped, and still are not. */
  missing: number[];
}

export interface Destination {
  name: string;
  page: number;
  /** Position in scaled points from the page's bottom left, before \mag, as the engine reports it (docs/04 §7.6). */
  x: number;
  y: number;
}

export interface StoreMark {
  records: number;
  pages: number;
  dests: number;
  log: number;
}

export interface StoreChanges {
  /** Shared objects to give out, or null if none. */
  resources: Resources | null;
  /** Indices of pages that are new or whose bundle changed (a missing object arrived). */
  pages: number[];
}

/** What `ObjectStore.save` records (opaque). */
export interface StoreSave {
  readonly records: ObjectRecord[];
  readonly prevOf: number[];
  readonly latest: Map<number, number>;
  readonly scans: Array<Scan | undefined>;
  readonly pages: Array<{ page: StoredPage; missing: number[]; needs: number[]; epoch: number }>;
  readonly dests: Destination[];
  readonly owner: Map<number, number>;
  readonly shared: Set<number>;
  readonly waiting: Array<{ num: number; list: number[]; items: number[] }>;
  readonly log: Undo[];
}

/**
 * One undo entry of the store (what `rollback` takes back, newest first): data rather than a
 * closure, so that a store's state can be written out and read back (persist/, docs/06 §7).
 * Pages and waiting lists are referred to by identity, as the store holds them.
 */
export type Undo =
  | { readonly op: 'owner'; readonly r: number }
  | { readonly op: 'shared'; readonly r: number }
  | { readonly op: 'unwait'; readonly num: number }
  | { readonly op: 'pop'; readonly list: number[] }
  | { readonly op: 'rewait'; readonly num: number; readonly list: number[] }
  | { readonly op: 'page'; readonly page: StoredPage; readonly missing: number[]; readonly needs: number[]; readonly epoch: number };

/** Everything that defines the store's content, without epochs or what has been given out. */
export interface StoreSnapshot {
  records: Array<{ num: number; kind: number; offset: number; page: number; bytes: Uint8Array }>;
  pages: Array<Omit<StoredPage, 'epoch' | 'own'> & { own: number[] }>;
  shared: number[];
  destinations: Destination[];
}

interface Scan extends ScannedObject {
  /** Absolute offset just after the object. */
  absEnd: number;
}

export class ObjectStore {
  /** Epoch stamped on what happens from now on. The session sets it. */
  epoch: number;

  private readonly read: () => Uint8Array;
  private readonly records: ObjectRecord[] = [];
  /** For each record, the previous record of the same number, or -1. */
  private readonly prevOf: number[] = [];
  private readonly latest = new Map<number, number>();
  private readonly scans: Array<Scan | undefined> = [];
  private readonly pages: StoredPage[] = [];
  private readonly dests: Destination[] = [];
  /** Record index → index of the page that owns it (only for records not shared). */
  private readonly owner = new Map<number, number>();
  /** Shared records. */
  private readonly shared = new Set<number>();
  /** Missing number → pages waiting for it. */
  private readonly waiting = new Map<number, number[]>();
  /** Undo entries for everything that is not truncation. */
  private readonly log: Undo[] = [];
  /** Newest version given out, by number: its bytes. Survives rollback. */
  private readonly given = new Map<number, Uint8Array>();
  /** Shared records not yet compared with what has been given out. */
  private pendingShared: number[] = [];
  private changedPages = new Set<number>();

  constructor(options: ObjectStoreOptions) {
    this.read = options.read;
    this.epoch = options.epoch ?? 0;
  }

  // ------------------------------------------------------------ the engine's hooks

  /** `EngineEvents.pdfObject`. */
  pdfObject(num: number, kind: number, offset: number): void {
    const r = this.records.length;
    this.records.push({ num, kind, offset, page: this.pages.length, epoch: this.epoch });
    this.prevOf.push(this.latest.get(num) ?? -1);
    this.latest.set(num, r);
    // The previous record's end was not known while it was the last one.
    if (r > 0) this.scans[r - 1] = undefined;
  }

  /** `EngineEvents.page`: the page `index` is complete in the stream. */
  page(index: number, pageObject: number, parentObject: number, info: PageInfo): void {
    if (index !== this.pages.length) throw new Error(`ObjectStore: page ${index} shipped, expected ${this.pages.length}`);
    const bytes = this.read();
    this.settleMissing(bytes);
    const pr = this.latest.get(pageObject);
    if (pr === undefined) throw new Error(`ObjectStore: page ${index}: no Page object ${pageObject}`);

    // ---- closure
    const closure: number[] = [pr];
    const missing: number[] = [];
    const seen = new Set<number>([pageObject]);
    const stack = [...this.scan(pr, bytes).refs];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (seen.has(n)) continue;
      seen.add(n);
      const r = this.latest.get(n);
      if (r === undefined) {
        missing.push(n);
        continue;
      }
      const s = this.scan(r, bytes);
      if (s.type === 'Page' || s.type === 'Pages') continue;
      closure.push(r);
      for (const m of s.refs) if (!seen.has(m)) stack.push(m);
    }

    // ---- classification
    const page: StoredPage = { index, pageObject, parentObject, info, epoch: this.epoch, own: [], needs: [], missing };
    this.pages.push(page);
    for (const r of closure) {
      if (this.shared.has(r)) continue;
      const o = this.owner.get(r);
      if (o !== undefined || this.scan(r, bytes).type === 'Font') this.markShared(r, bytes);
    }
    for (const r of closure) {
      if (this.shared.has(r)) continue;
      this.owner.set(r, index);
      this.log.push({ op: 'owner', r });
    }
    closure.sort((a, b) => a - b);
    for (const r of closure) {
      if (this.shared.has(r)) page.needs.push(this.records[r]!.num);
      else page.own.push(r);
    }
    for (const n of missing) this.wait(n, index);
    this.changedPages.add(index);
  }

  /** `EngineEvents.destination`. */
  destination(name: string, page: number, x: number, y: number): void {
    this.dests.push({ name, page, x, y });
  }

  /** The job has ended: objects written after the last page may complete earlier pages. */
  finish(): void {
    this.settleMissing(this.read());
  }

  // ------------------------------------------------------------ checkpoints

  mark(): StoreMark {
    return { records: this.records.length, pages: this.pages.length, dests: this.dests.length, log: this.log.length };
  }

  #undo(u: Undo): void {
    switch (u.op) {
      case 'owner':
        this.owner.delete(u.r);
        break;
      case 'shared':
        this.shared.delete(u.r);
        break;
      case 'unwait':
        this.waiting.delete(u.num);
        break;
      case 'pop':
        u.list.pop();
        break;
      case 'rewait':
        this.waiting.set(u.num, u.list);
        break;
      case 'page':
        u.page.missing = u.missing;
        u.page.needs = u.needs;
        u.page.epoch = u.epoch;
        break;
    }
  }

  rollback(m: StoreMark): void {
    if (m.records > this.records.length || m.pages > this.pages.length) throw new Error('ObjectStore: mark is in the future');
    while (this.log.length > m.log) this.#undo(this.log.pop()!);
    for (let r = this.records.length - 1; r >= m.records; r--) {
      const num = this.records[r]!.num;
      const prev = this.prevOf[r]!;
      if (prev < 0) this.latest.delete(num);
      else this.latest.set(num, prev);
    }
    this.records.length = m.records;
    this.prevOf.length = m.records;
    this.scans.length = m.records;
    // The last surviving record's extent was found against later bytes.
    if (m.records > 0) this.scans[m.records - 1] = undefined;
    this.pages.length = m.pages;
    this.dests.length = m.dests;
    this.pendingShared = this.pendingShared.filter((r) => r < m.records && this.shared.has(r));
    this.changedPages = new Set([...this.changedPages].filter((p) => p < m.pages));
  }

  /**
   * Everything the store holds now, to come back to with `restore` after rollbacks and a run on
   * another timeline (an abandoned rerun pass: docs/05 §6). What has been given out is not part of
   * it: the renderer holds what it holds. Pages and waiting lists keep their identity (the undo
   * log refers to them); their fields are copied and put back.
   */
  save(): StoreSave {
    return {
      records: this.records.slice(),
      prevOf: this.prevOf.slice(),
      latest: new Map(this.latest),
      scans: this.scans.slice(),
      pages: this.pages.map((p) => ({ page: p, missing: p.missing.slice(), needs: p.needs.slice(), epoch: p.epoch })),
      dests: this.dests.slice(),
      owner: new Map(this.owner),
      shared: new Set(this.shared),
      waiting: [...this.waiting].map(([num, list]) => ({ num, list, items: list.slice() })),
      log: this.log.slice(),
    };
  }

  /**
   * Back to what `save` recorded. Every shared object is compared again with what has been given
   * out (the abandoned run may have given out other versions), at the next `takeChanges`.
   */
  restore(s: StoreSave): void {
    const refill = <T>(a: T[], b: readonly T[]) => {
      a.length = b.length;
      for (let i = 0; i < b.length; i++) a[i] = b[i]!;
    };
    refill(this.records, s.records);
    refill(this.prevOf, s.prevOf);
    refill(this.scans, s.scans);
    refill(this.dests, s.dests);
    refill(this.log, s.log);
    this.latest.clear();
    for (const [k, v] of s.latest) this.latest.set(k, v);
    this.owner.clear();
    for (const [k, v] of s.owner) this.owner.set(k, v);
    this.shared.clear();
    for (const r of s.shared) this.shared.add(r);
    this.pages.length = 0;
    for (const x of s.pages) {
      x.page.missing = x.missing.slice();
      x.page.needs = x.needs.slice();
      x.page.epoch = x.epoch;
      this.pages.push(x.page);
    }
    this.waiting.clear();
    for (const w of s.waiting) {
      refill(w.list, w.items);
      this.waiting.set(w.num, w.list);
    }
    this.pendingShared = [...this.shared].filter((r) => this.latest.get(this.records[r]!.num) === r);
    this.changedPages = new Set();
  }

  /**
   * Shared object numbers whose latest version differs from the one given out last: what a page
   * the renderer holds would draw with the wrong version of (after `restore`).
   */
  differsFromGiven(): Set<number> {
    const out = new Set<number>();
    const bytes = this.read();
    for (const r of this.shared) {
      const num = this.records[r]!.num;
      if (this.latest.get(num) !== r) continue;
      const old = this.given.get(num);
      if (!old || !sameBytes(old, this.copy(r, bytes).bytes)) out.add(num);
    }
    return out;
  }

  // ------------------------------------------------------------ output

  get pageCount(): number {
    return this.pages.length;
  }

  /** The store's view of page `index`. */
  storedPage(index: number): StoredPage | undefined {
    return this.pages[index];
  }

  /** The page's bundle; its objects are copies. */
  pageOutput(index: number): PdfObjectsOutput {
    const p = this.pages[index];
    if (!p) throw new RangeError(`ObjectStore: no page ${index}`);
    const bytes = this.read();
    return {
      kind: 'pdf-objects',
      page: p.pageObject,
      parent: p.parentObject,
      own: p.own.map((r) => this.copy(r, bytes)),
      needs: [...p.needs, ...this.standIns(index)],
      inherited: p.info.inherited,
    };
  }

  /**
   * Missing objects of page `index` for which a version from an earlier run has been given out:
   * the bundle names them in `needs`, so the renderer draws the page with the newest version it
   * has (pgf's resource dictionaries, written at the end of the document, are usually unchanged by
   * an edit). The page stays provisional until the object is written; then it is reported changed.
   */
  standIns(index: number): number[] {
    const p = this.pages[index];
    return p ? p.missing.filter((n) => this.given.has(n)) : [];
  }

  /** A `Page` message for page `index`; `versions` are the session's. */
  pageMessage(index: number, versions: Page['versions'] = {}): Page {
    const p = this.pages[index];
    if (!p) throw new RangeError(`ObjectStore: no page ${index}`);
    return {
      type: 'page',
      index,
      epoch: p.epoch,
      label: pageLabel(p.info.counts[0] ?? index + 1),
      box: [...p.info.box] as Page['box'],
      output: this.pageOutput(index),
      versions,
      ...(p.missing.length > 0 ? { provisional: true as const } : {}),
    };
  }

  /**
   * What to send since the last call: shared objects whose bytes differ from the newest version
   * given out (as one `Resources` at the current epoch), and the pages that are new or changed.
   * Send the resources before the pages.
   */
  takeChanges(): StoreChanges {
    let resources: Resources | null = null;
    if (this.pendingShared.length > 0) {
      const bytes = this.read();
      const objects: PdfObject[] = [];
      const order = [...new Set(this.pendingShared)].sort((a, b) => a - b);
      for (const r of order) {
        if (!this.shared.has(r) || this.latest.get(this.records[r]!.num) !== r) continue;
        const o = this.copy(r, bytes);
        const old = this.given.get(o.num);
        if (old && sameBytes(old, o.bytes)) continue;
        this.given.set(o.num, o.bytes);
        objects.push(o);
      }
      if (objects.length > 0) resources = { type: 'resources', epoch: this.epoch, objects };
    }
    this.pendingShared = [];
    const pages = [...this.changedPages].sort((a, b) => a - b);
    this.changedPages.clear();
    return { resources, pages };
  }

  /** Forget what has been given out (the renderer cleared its cache): everything shared goes again. */
  forgetGiven(): void {
    this.given.clear();
    this.pendingShared = [...this.shared].filter((r) => this.latest.get(this.records[r]!.num) === r);
  }

  /** The latest version of object `num`, as a copy (for a `resource` request), or undefined. */
  object(num: number): PdfObject | undefined {
    const r = this.latest.get(num);
    return r === undefined ? undefined : this.copy(r, this.read());
  }

  /** The highest object number with a record. */
  get highestObject(): number {
    let h = 0;
    for (const n of this.latest.keys()) if (n > h) h = n;
    return h;
  }

  /** Named destinations, the latest placement of each name winning. */
  destinations(): Map<string, Destination> {
    const m = new Map<string, Destination>();
    for (const d of this.dests) m.set(d.name, d);
    return m;
  }

  get recordCount(): number {
    return this.records.length;
  }

  record(r: number): ObjectRecord | undefined {
    return this.records[r];
  }

  /**
   * `withBytes: false` leaves each record's bytes empty: for a snapshot between page hooks, when the
   * engine may not have flushed the objects it has begun (the PDF stream itself is compared whole).
   */
  snapshot(withBytes = true): StoreSnapshot {
    const bytes = withBytes ? this.read() : new Uint8Array(0);
    return {
      records: this.records.map((rec, r) => ({ num: rec.num, kind: rec.kind, offset: rec.offset, page: rec.page, bytes: withBytes ? this.copy(r, bytes).bytes : new Uint8Array(0) })),
      pages: this.pages.map((p) => ({
        index: p.index,
        pageObject: p.pageObject,
        parentObject: p.parentObject,
        info: p.info,
        own: p.own.map((r) => this.records[r]!.num),
        needs: p.needs.slice(),
        missing: p.missing.slice(),
      })),
      shared: [...this.shared].sort((a, b) => a - b).map((r) => this.records[r]!.num),
      destinations: this.dests.slice(),
    };
  }

  // ------------------------------------------------------------ inside

  private scan(r: number, bytes: Uint8Array): Scan {
    let s = this.scans[r];
    if (s) return s;
    const rec = this.records[r]!;
    const bound = r + 1 < this.records.length ? this.records[r + 1]!.offset : bytes.length;
    if (bound > bytes.length) throw new Error(`ObjectStore: object ${rec.num} extends past the written stream`);
    const found = scanObject(bytes, rec.offset, bound);
    if (found.num !== rec.num) throw new ObjectScanError(`object ${rec.num} expected, found ${found.num}`, rec.offset);
    s = { ...found, absEnd: found.end };
    this.scans[r] = s;
    return s;
  }

  private copy(r: number, bytes: Uint8Array): PdfObject {
    const rec = this.records[r]!;
    return { num: rec.num, bytes: bytes.slice(rec.offset, this.scan(r, bytes).absEnd) };
  }

  /** Marks `start` and everything it reaches (not through page-tree nodes) shared. */
  private markShared(start: number, bytes: Uint8Array): void {
    const stack = [start];
    while (stack.length > 0) {
      const r = stack.pop()!;
      if (this.shared.has(r)) continue;
      const s = this.scan(r, bytes);
      if (s.type === 'Page' || s.type === 'Pages') continue;
      this.shared.add(r);
      this.pendingShared.push(r);
      this.log.push({ op: 'shared', r });
      for (const n of s.refs) {
        const m = this.latest.get(n);
        if (m !== undefined && !this.shared.has(m)) stack.push(m);
      }
    }
  }

  private wait(num: number, page: number): void {
    let w = this.waiting.get(num);
    if (!w) {
      w = [];
      this.waiting.set(num, w);
      this.log.push({ op: 'unwait', num });
    }
    w.push(page);
    const list = w;
    this.log.push({ op: 'pop', list });
  }

  /** Objects that have been written since pages found them missing. */
  private settleMissing(bytes: Uint8Array): void {
    if (this.waiting.size === 0) return;
    for (const [num, waiters] of [...this.waiting]) {
      const r = this.latest.get(num);
      if (r === undefined) continue;
      const list = waiters.slice();
      this.waiting.delete(num);
      this.log.push({ op: 'rewait', num, list });
      const s = this.scan(r, bytes);
      const isNode = s.type === 'Page' || s.type === 'Pages';
      if (!isNode) this.markShared(r, bytes);
      for (const pi of list) {
        const p = this.pages[pi];
        if (!p) continue;
        const oldMissing = p.missing, oldNeeds = p.needs;
        p.missing = p.missing.filter((n) => n !== num);
        if (!isNode) {
          // The new object and everything shared it reaches.
          const add = new Set(p.needs);
          const stack = [r];
          while (stack.length > 0) {
            const q = stack.pop()!;
            const qn = this.records[q]!.num;
            if (add.has(qn) || !this.shared.has(q)) continue;
            add.add(qn);
            for (const n of this.scan(q, bytes).refs) {
              const m = this.latest.get(n);
              if (m === undefined) {
                if (!p.missing.includes(n)) {
                  p.missing.push(n);
                  this.wait(n, pi);
                }
              } else stack.push(m);
            }
          }
          p.needs = [...add].sort((a, b) => this.latest.get(a)! - this.latest.get(b)!);
        }
        // The page now refers to versions given out at the current epoch.
        const oldEpoch = p.epoch;
        p.epoch = this.epoch;
        this.log.push({ op: 'page', page: p, missing: oldMissing, needs: oldNeeds, epoch: oldEpoch });
        this.changedPages.add(pi);
      }
    }
  }
}

/** Byte equality, by Buffer's native compare: a font program written whole runs to megabytes. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(b);
}

const ROMAN: Array<[number, string]> = [
  [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'],
  [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
];

/** The printed page number from \count0, plain TeX's convention: negative means roman. */
export function pageLabel(count0: number): string {
  if (count0 >= 0) return String(count0);
  let n = -count0, s = '';
  for (const [v, r] of ROMAN) while (n >= v) {
    s += r;
    n -= v;
  }
  return s;
}
