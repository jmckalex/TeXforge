// The checkpoint store: snapshots of an engine's linear memory as shared 4 KiB pages.
// Specification: docs/06-checkpoints.md. Contract: CheckpointStore in packages/protocol/src/engine.ts.
// It knows nothing about TeX.
//
// Representation (§2). A raw checkpoint is a two-level table: one leaf per MiB of memory, each leaf
// 256 slot numbers. Leaves are immutable and reference-counted; a checkpoint that leaves a MiB
// untouched shares its base's leaf. Slots are reference-counted by the leaves that name them.
//
// Every checkpoint has a parent: the base it was taken against (null for a take without a base and
// for a deserialized one). The parent is what a cold checkpoint is stored relative to (§6). Along
// parent links lengths never decrease, because memory only grows between a restore and a take; the
// store enforces it. Pages beyond a checkpoint's length read as zero.
//
// A cold checkpoint holds, instead of a table, the XOR of its pages with its parent's (only the pages
// that differ), compressed with zstd level 1. It is restored by decompressing along the chain to the
// nearest raw ancestor. At most `maxColdRun` (15 by default; the session leaves it unbounded) cold
// checkpoints lie between any checkpoint and a raw one.
//
// Adaptive compression (§6): near the cap, cold forms are made ahead in a worker thread
// (compressor.ts) for the checkpoints the caller's eviction would take next, and freezeReady makes
// one cold at once instead of its release.
import type { CheckpointId, CheckpointStats, CheckpointStore, DirtyHint } from '@texforge/protocol';
import os from 'node:os';
import { PAGE_WORDS, pageIsZero, sha256, unzstd, words, xorPage, xorPageInto, zstd } from './cold.ts';
import { Compressor } from './compressor.ts';
import type { CompressorMode, DeltaBlob } from './compressor.ts';
import { DEFAULT_SLAB_BYTES, PAGE_SHIFT, PAGE_SIZE, SlabPool } from './slabs.ts';

export const LEAF_PAGES = 256;
const LEAF_SHIFT = 8;
const LEAF_MASK = LEAF_PAGES - 1;
/** Bytes of slot numbers in one leaf, counted in bytesLive. */
export const LEAF_BYTES = LEAF_PAGES * 4;

interface Leaf {
  readonly slots: Uint32Array;
  refs: number;
}

interface Cold {
  /** Ascending page indices whose XOR with the parent is stored. */
  readonly pages: Uint32Array;
  /** zstd level 1 of those XOR pages, concatenated in the order of `pages`. */
  readonly blob: Uint8Array;
}

/** A cold form made ahead for a raw checkpoint (§6): its delta against `parent`. */
/** A delta job out for a raw checkpoint: its pins, until it is back or no longer wanted. */
interface DeltaJob {
  readonly parent: Node;
  pins: Leaf[] | null;
  readonly saving: number;
  /** The compressor's number for it (to cancel it). */
  id: number;
}

interface Ready {
  /** Valid while this is still the checkpoint's parent (contents never change, links may). */
  readonly parent: Node;
  readonly cold: Cold;
}

interface Node {
  readonly id: CheckpointId;
  refs: number;
  readonly bytes: number;
  readonly pages: number;
  /** The table, when raw. */
  leaves: Leaf[] | null;
  /** The delta against `parent`, when cold. Exactly one of `leaves` and `cold` is set. */
  cold: Cold | null;
  parent: Node | null;
  readonly children: Set<Node>;
  /** Never made cold: a take with no base, a giant delta, a deserialized checkpoint. */
  keyframe: boolean;
  /** Parent links from the take that made it, at that time. Orders batch compression. */
  readonly depth: number;
  /** Tick of the last take, restore, or use as a base. */
  used: number;
  /** Its cold form, made ahead while raw: made cold, it takes this at once. */
  ready: Ready | null;
  /** Compression jobs out for it (the compressor's thread). */
  jobs: number;
  /** Its delta job, while out and wanted. */
  delta: DeltaJob | null;
}

export interface CheckpointStoreOptions {
  /** Bytes per slab, a power of two (default 64 MiB). Small values are for tests. */
  slabBytes?: number;
  /** The cap on bytesLive + bytesCold (default 2 GiB). The store reports it; the conductor evicts. */
  capBytes?: number;
  /** Most cold checkpoints between any checkpoint and a raw one (default 15: every sixteenth stays raw). */
  maxColdRun?: number;
  /** Zero memory above a smaller target's length on restore (debug builds and tests). Default false. */
  zeroExcess?: boolean;
  /** A take that changes more than this fraction of pages is a giant delta, kept as a keyframe (0.25). */
  giantFraction?: number;
  /**
   * Where compress() makes cold forms (§6): a worker thread ('worker', the session's), this thread
   * at once ('inline', the default: deterministic, for tests and replays on the virtual clock), or
   * nowhere ('off').
   */
  compressor?: CompressorMode | 'off';
  /** compress() works above this fraction of the cap (0.9). */
  compressAbove?: number;
  /** The most pages of cold forms a cold form against a cold parent folds in (8192; prepare). For tests. */
  maxFoldPages?: number;
}

/** stats(), with more than the contract asks. */
export interface StoreStats extends CheckpointStats {
  /** Of `checkpoints`, how many are cold. */
  coldCheckpoints: number;
  leaves: number;
  slabs: number;
  /** Slab memory allocated, used or not. */
  bytesReserved: number;
  /** The cap (§6). */
  capBytes: number;
  /** Cold forms made ahead for raw checkpoints (counted in overCap and in memory). */
  bytesReady: number;
  /** compress() is at work (the store is above compressAbove of its cap). */
  compressing: boolean;
  /** Compression jobs out. */
  jobs: number;
}

/** What compress() has done since the store was made, for measurements. */
export interface CompressCounts {
  /** Cold forms made (jobs that came back with one). */
  made: number;
  /** Checkpoints made cold from their cold form. */
  frozen: number;
  /** Cold checkpoints made raw again (restore, take). */
  thawed: number;
  /** Cold forms of raw checkpoints folded onto a new parent. */
  merged: number;
  /** Cold checkpoints rebased in this thread when a checkpoint between went (§6). */
  rebased: number;
  rebasedMs: number;
}

export interface TakeReport {
  id: CheckpointId;
  pages: number;
  /** Pages stored anew (they differed from the base). */
  changedPages: number;
  /** Pages compared one by one (inside 1 MiB regions that differed, or flagged by the hint). */
  comparedPages: number;
  sharedLeaves: number;
  newLeaves: number;
  /** More than `giantFraction` of the pages changed: stored as a keyframe. The conductor doubles its spacing (§6). */
  giant: boolean;
  hinted: boolean;
}

export type RestoreStrategy = 'full' | 'compare' | 'hint';

export interface RestoreReport {
  id: CheckpointId;
  strategy: RestoreStrategy;
  bytesWritten: number;
  /** The target was cold and was made raw first. */
  thawed: boolean;
}

export interface CheckpointInfo {
  id: CheckpointId;
  byteLength: number;
  retains: number;
  cold: boolean;
  keyframe: boolean;
  parent: CheckpointId | null;
  depth: number;
  /** Decompressions a restore needs: cold checkpoints from this one up to a raw one. */
  chain: number;
  lastUsed: number;
  /** Raw bytes held by this checkpoint alone (pages and leaves no other checkpoint names). */
  ownBytes: number;
  coldBytes: number;
  /** Estimate of what release() would free now. */
  freed: number;
  /** Cold checkpoints that release() would rebase or rebuild in this thread (§6). */
  rebases: number;
}

const toBuffer = (m: Uint8Array): Buffer => Buffer.from(m.buffer, m.byteOffset, m.byteLength);

const SERIAL_MAGIC = Buffer.from('TFCKPT01', 'latin1');
const SERIAL_HEADER = 68;
const SERIAL_VERSION = 1;

export class PagedCheckpointStore implements CheckpointStore {
  readonly pool: SlabPool;
  readonly capBytes: number;
  readonly maxColdRun: number;
  readonly zeroExcess: boolean;
  readonly giantFraction: number;
  readonly compressAbove: number;
  private readonly maxFoldPages: number;
  lastTake: TakeReport | null = null;
  lastRestore: RestoreReport | null = null;
  readonly counts: CompressCounts = { made: 0, frozen: 0, thawed: 0, merged: 0, rebased: 0, rebasedMs: 0 };

  private readonly zeroLeaf: Leaf;
  private readonly nodes = new Map<CheckpointId, Node>();
  private nextId = 1;
  private tick = 0;
  private leafCount = 0;
  private coldBytes = 0;
  private coldCount = 0;
  private readyBytes = 0;
  // compression (§6)
  private readonly compressor: Compressor | null;
  private compressingNow = false;
  /** compress()'s last order, least wanted first; of it, the spare ones; those to keep raw. */
  private order: Node[] = [];
  private spare = new Set<Node>();
  private keepRaw = new Set<Node>();
  private runningNow = false;
  /** The checkpoint last taken or restored (the instance's base) and the one last restored. */
  private recent: Node | null = null;
  private restored: Node | null = null;
  /** What the jobs out are expected to free once their checkpoints are made cold. */
  private savingsOut = 0;
  private thawRate = 0.004;
  /** Leaves held by jobs out (their slots must stay put), with counts. */
  private readonly pins = new Map<Leaf, number>();
  // counters of the take in progress
  private nChanged = 0;
  private nCompared = 0;
  private nShared = 0;
  /** One page of scratch, as words. */
  private readonly scratch = new Int32Array(PAGE_WORDS);

  constructor(opts: CheckpointStoreOptions = {}) {
    this.pool = new SlabPool(opts.slabBytes ?? DEFAULT_SLAB_BYTES);
    this.capBytes = opts.capBytes ?? 2 * 1024 ** 3;
    this.maxColdRun = opts.maxColdRun ?? 15;
    this.zeroExcess = opts.zeroExcess ?? false;
    this.giantFraction = opts.giantFraction ?? 0.25;
    this.compressAbove = opts.compressAbove ?? 0.9;
    this.maxFoldPages = opts.maxFoldPages ?? MAX_FOLD_PAGES;
    this.zeroLeaf = { slots: new Uint32Array(LEAF_PAGES), refs: Infinity };
    const mode = opts.compressor ?? 'inline';
    this.compressor = mode === 'off' ? null : new Compressor(mode, this.pool);
    // A slab dropped is forgotten by the compressor at once: holding it would keep its memory.
    if (this.compressor !== null) this.pool.onDrop = () => this.compressor?.sync();
  }

  // ------------------------------------------------------------------ the contract

  take(memory: Uint8Array, baseId: CheckpointId | null, hint?: DirtyHint): CheckpointId {
    return this.takeWith(memory, baseId, hint, false);
  }

  /**
   * take() of memory that is zeros outside `nonzero` (byte ranges): an instance a checkpoint has just
   * been copied into with copyInto's `fresh`, nothing run since (a picture session started from its
   * paper's checkpoint, core picture/fork.ts). The pages outside are not read, so they stay out of
   * the process's resident memory (as copyInto leaves them); a keyframe.
   */
  takeKnown(memory: Uint8Array, nonzero: ReadonlyArray<readonly [number, number]>): CheckpointId {
    const pages = memory.byteLength >>> PAGE_SHIFT;
    const cards = new Uint8Array(pages);
    for (const [from, to] of nonzero) cards.fill(1, Math.floor(from / PAGE_SIZE), Math.min(pages, Math.ceil(to / PAGE_SIZE)));
    return this.takeWith(memory, null, { cards }, true);
  }

  /** `zeroBase`: with no base, the cards speak for zeros (a clear card: a page of zeros, not read). */
  private takeWith(memory: Uint8Array, baseId: CheckpointId | null, hint: DirtyHint | undefined, zeroBase: boolean): CheckpointId {
    const bytes = memory.byteLength;
    checkLength(bytes);
    const base = baseId === null ? null : this.get(baseId);
    if (base !== null && bytes < base.bytes) {
      throw new RangeError(`take: memory (${bytes} bytes) is smaller than its base ${base.id} (${base.bytes}); memory never shrinks`);
    }
    if (base?.cold) this.thaw(base);
    const pages = bytes >>> PAGE_SHIFT;
    const nLeaves = (pages + LEAF_MASK) >>> LEAF_SHIFT;
    const mem = toBuffer(memory);
    const baseLeaves = base === null ? [] : base.leaves!;
    // Cards speak only for pages below the base's length: above it memory may hold bytes left by a
    // restore of a smaller checkpoint, which no card table would flag. Those pages are compared.
    const cards = hint?.cards;
    const clean = base === null ? (zeroBase ? (cards?.length ?? 0) : 0) : Math.min(base.pages, cards?.length ?? 0);
    const leaves: Leaf[] = new Array(nLeaves);
    this.nChanged = this.nCompared = this.nShared = 0;
    for (let L = 0; L < nLeaves; L++) {
      const bl = L < baseLeaves.length ? baseLeaves[L]! : this.zeroLeaf;
      const first = L << LEAF_SHIFT;
      const n = Math.min(LEAF_PAGES, pages - first);
      leaves[L] = cards === undefined ? this.takeLeaf(mem, bl, first, n) : this.takeLeafHinted(mem, bl, first, n, cards, clean);
    }
    const giant = base !== null && this.nChanged > pages * this.giantFraction;
    if (base !== null) base.used = ++this.tick;
    const node: Node = {
      id: this.nextId++, refs: 1, bytes, pages, leaves, cold: null, parent: base, children: new Set(),
      keyframe: base === null || giant, depth: base === null ? 0 : base.depth + 1, used: ++this.tick,
      ready: null, jobs: 0, delta: null,
    };
    base?.children.add(node);
    this.nodes.set(node.id, node);
    this.recent = node;
    this.lastTake = {
      id: node.id, pages, changedPages: this.nChanged, comparedPages: this.nCompared,
      sharedLeaves: this.nShared, newLeaves: nLeaves - this.nShared, giant, hinted: cards !== undefined,
    };
    return node.id;
  }

  restore(id: CheckpointId, memory: Uint8Array, currentId: CheckpointId | null, hint?: DirtyHint): number {
    let strategy: RestoreStrategy = 'full';
    if (currentId !== null && hint !== undefined) strategy = 'hint';
    return this.restoreUsing(strategy, id, memory, currentId, hint);
  }

  byteLength(id: CheckpointId): number {
    return this.get(id).bytes;
  }

  retain(id: CheckpointId): void {
    this.get(id).refs++;
  }

  release(id: CheckpointId): void {
    const n = this.get(id);
    if (--n.refs > 0) return;
    this.drop(n);
  }

  stats(): StoreStats {
    return {
      checkpoints: this.nodes.size - (this.zeroRoot !== null && this.nodes.has(this.zeroRoot.id) ? 1 : 0),
      pagesLive: this.pool.live,
      bytesLive: this.pool.live * PAGE_SIZE + this.leafCount * LEAF_BYTES,
      bytesCold: this.coldBytes,
      coldCheckpoints: this.coldCount,
      leaves: this.leafCount,
      slabs: this.pool.slabCount,
      bytesReserved: this.pool.bytesReserved,
      capBytes: this.capBytes,
      bytesReady: this.readyBytes,
      compressing: this.compressingNow,
      jobs: this.compressor?.busy ?? 0,
    };
  }

  /**
   * The checkpoint as a self-contained file (§7): a header with a SHA-256 of the rest, then zstd
   * level 1 of the nonzero pages in order followed by a bitmap saying which pages they are.
   *
   *   0  magic "TFCKPT01"         8  SHA-256 of bytes 40..end   40 u32 version (1)   44 u32 flags (0)
   *   48 u32 byteLength low       52 u32 byteLength high        56 u32 pages         60 u32 nonzero pages
   *   64 u32 compressed length    68 compressed body
   */
  serialize(id: CheckpointId): Uint8Array {
    const x = this.get(id);
    const { root, acc } = this.sparse(x);
    const pages = x.pages;
    const bitmapLen = (pages + 7) >>> 3;
    /** Write page p's content at out[at..]; false (and nothing useful written) if it is zero. */
    const content = (p: number, out: Int32Array, at: number): boolean => {
      const s = p < root.pages ? root.leaves![p >>> LEAF_SHIFT]!.slots[p & LEAF_MASK]! : 0;
      const a = acc.get(p);
      const w = this.pool.offset(s) >>> 2;
      if (a === undefined) {
        if (s === 0) return false;              // a nonzero slot never holds a zero page
        out.set(this.pool.slab(s).i32.subarray(w, w + PAGE_WORDS), at);
        return true;
      }
      xorPage(out, at, this.pool.slab(s).i32, w, a, 0);
      return !pageIsZero(out, at);
    };
    let nonzero = 0;
    for (let p = 0; p < pages; p++) if (content(p, this.scratch, 0)) nonzero++;
    const payload = new Uint8Array(nonzero * PAGE_SIZE + bitmapLen);
    const pw = new Int32Array(payload.buffer, 0, nonzero * PAGE_WORDS);
    const bitmap = payload.subarray(nonzero * PAGE_SIZE);
    let k = 0;
    for (let p = 0; p < pages; p++) {
      if (k < nonzero && content(p, pw, k * PAGE_WORDS)) { bitmap[p >>> 3] = bitmap[p >>> 3]! | (1 << (p & 7)); k++; }
    }
    const z = zstd(payload);
    const out = new Uint8Array(SERIAL_HEADER + z.length);
    out.set(SERIAL_MAGIC, 0);
    const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
    dv.setUint32(40, SERIAL_VERSION, true);
    dv.setUint32(44, 0, true);
    dv.setUint32(48, x.bytes >>> 0, true);
    dv.setUint32(52, Math.floor(x.bytes / 2 ** 32), true);
    dv.setUint32(56, pages, true);
    dv.setUint32(60, nonzero, true);
    dv.setUint32(64, z.length, true);
    out.set(z, SERIAL_HEADER);
    out.set(sha256([out.subarray(40)]), 8);
    return out;
  }

  /** A checkpoint from serialize()'s output, as a new keyframe. Throws on any damage. */
  deserialize(bytes: Uint8Array): CheckpointId {
    if (bytes.byteLength < SERIAL_HEADER) throw new Error('deserialize: too short to be a checkpoint');
    if (Buffer.compare(toBuffer(bytes.subarray(0, 8)), SERIAL_MAGIC) !== 0) throw new Error('deserialize: not a checkpoint (bad magic)');
    const digest = sha256([bytes.subarray(40)]);
    if (Buffer.compare(toBuffer(digest), toBuffer(bytes.subarray(8, 40))) !== 0) throw new Error('deserialize: checksum mismatch');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = dv.getUint32(40, true);
    if (version !== SERIAL_VERSION) throw new Error(`deserialize: version ${version} not supported`);
    const byteLen = dv.getUint32(48, true) + dv.getUint32(52, true) * 2 ** 32;
    const pages = dv.getUint32(56, true);
    const nonzero = dv.getUint32(60, true);
    const zlen = dv.getUint32(64, true);
    if (byteLen !== pages * PAGE_SIZE || nonzero > pages || zlen !== bytes.byteLength - SERIAL_HEADER) {
      throw new Error('deserialize: inconsistent header');
    }
    const bitmapLen = (pages + 7) >>> 3;
    const payload = unzstd(bytes.subarray(SERIAL_HEADER), bitmapLen + nonzero * PAGE_SIZE);
    const bitmap = payload.subarray(nonzero * PAGE_SIZE);
    let count = 0;
    for (let p = 0; p < bitmapLen * 8; p++) {
      if ((bitmap[p >>> 3]! & (1 << (p & 7))) === 0) continue;
      if (p >= pages) throw new Error('deserialize: page bitmap names a page beyond the length');
      count++;
    }
    if (count !== nonzero) throw new Error('deserialize: page bitmap disagrees with header');
    const src = toBuffer(payload);
    const nLeaves = (pages + LEAF_MASK) >>> LEAF_SHIFT;
    const leaves: Leaf[] = new Array(nLeaves);
    let k = 0;
    for (let L = 0; L < nLeaves; L++) {
      const out = new Uint32Array(LEAF_PAGES);
      const first = L << LEAF_SHIFT;
      const n = Math.min(LEAF_PAGES, pages - first);
      for (let i = 0; i < n; i++) {
        const p = first + i;
        if ((bitmap[p >>> 3]! & (1 << (p & 7))) === 0) continue;
        const ns = this.pool.alloc();
        const at = k * PAGE_SIZE;
        src.copy(this.pool.slab(ns).buf, this.pool.offset(ns), at, at + PAGE_SIZE);
        out[i] = ns;
        k++;
      }
      leaves[L] = this.makeLeaf(out);
    }
    const node: Node = {
      id: this.nextId++, refs: 1, bytes: byteLen, pages, leaves, cold: null, parent: null,
      children: new Set(), keyframe: true, depth: 0, used: ++this.tick, ready: null, jobs: 0, delta: null,
    };
    this.nodes.set(node.id, node);
    return node.id;
  }

  // ------------------------------------------------------------------ persistence (docs/06 §7)

  /**
   * A checkpoint as a delta, to be written out (core/src/persist/): its pages XORed with its
   * parent's, zstd level 1, the form of a cold checkpoint; with no parent, its nonzero pages (a
   * delta against zero pages). Changes nothing in the store. A cold checkpoint gives its cold
   * form, a raw one with a valid form made ahead gives that, any other is computed here (a page
   * table walk, the pages that differ XORed and compressed). `parent` is the checkpoint's own
   * parent in the store, always a live checkpoint, or null.
   */
  coldForm(id: CheckpointId): { parent: CheckpointId | null; bytes: number; pages: Uint32Array; blob: Uint8Array } {
    const x = this.get(id);
    const parentId = x.parent === null || x.parent === this.zeroRoot ? null : x.parent.id;
    const out = (c: Cold) => ({ parent: parentId, bytes: x.bytes, pages: c.pages, blob: c.blob });
    if (x.cold !== null) return out(x.cold);
    if (this.readyFor(x)) return out(x.ready!.cold);
    const pool = this.pool;
    const xl = x.leaves!;
    const { root, acc } = x.parent !== null ? this.sparse(x.parent) : { root: null, acc: new Map<number, Int32Array>() };
    const keys = [...acc.keys()].sort((a, b) => a - b);
    const rl = root?.leaves ?? [];
    const pagesOut: number[] = [];
    let buf = new Int32Array(64 * PAGE_WORDS);
    const room = (): Int32Array => {
      if ((pagesOut.length + 1) * PAGE_WORDS > buf.length) { const b = new Int32Array(buf.length * 2); b.set(buf); buf = b; }
      return buf;
    };
    let j = 0;
    for (let L = 0; L < xl.length; L++) {
      const lx = xl[L]!;
      const lr = L < rl.length ? rl[L]! : this.zeroLeaf;
      const first = L << LEAF_SHIFT;
      const limit = first + LEAF_PAGES;
      const j0 = j;
      while (j < keys.length && keys[j]! < limit) j++;
      if (lx === lr) {
        for (let q = j0; q < j; q++) {
          const a = acc.get(keys[q]!)!;
          if (pageIsZero(a, 0)) continue;
          room().set(a, pagesOut.length * PAGE_WORDS);
          pagesOut.push(keys[q]!);
        }
        continue;
      }
      const n = Math.min(LEAF_PAGES, x.pages - first);
      for (let i = 0; i < n; i++) {
        const p = first + i;
        const sx = lx.slots[i]!, sr = lr.slots[i]!;
        const a = acc.get(p);
        if (sx === sr && a === undefined) continue;
        const b = room();
        const at = pagesOut.length * PAGE_WORDS;
        xorPage(b, at, pool.slab(sx).i32, pool.offset(sx) >>> 2, pool.slab(sr).i32, pool.offset(sr) >>> 2);
        if (a !== undefined) xorPageInto(b, at, a, 0);
        if (pageIsZero(b, at)) continue;
        pagesOut.push(p);
      }
    }
    return out({ pages: Uint32Array.from(pagesOut), blob: zstd(new Uint8Array(buf.buffer, 0, pagesOut.length * PAGE_SIZE)) });
  }

  /** The checkpoint's parent in the store (what `coldForm` is a delta against), or null. */
  parentOf(id: CheckpointId): CheckpointId | null {
    const p = this.get(id).parent;
    return p === null || p === this.zeroRoot ? null : p.id;
  }

  /**
   * A checkpoint read back from `coldForm`'s output (core/src/persist/), as a cold checkpoint
   * against `parent` (a checkpoint of this store, adopted before it) or, for null, against zero
   * pages. Nothing is decompressed until it is restored or taken against, as for any cold
   * checkpoint; beyond the store's bound on cold runs it is made raw at once. The caller has
   * checked the bytes (persist/ keeps a hash of each); the shape is checked here.
   */
  adoptCold(parent: CheckpointId | null, bytes: number, pages: Uint32Array, blob: Uint8Array): CheckpointId {
    checkLength(bytes);
    const p = parent === null ? this.zeroRootNode() : this.get(parent);
    if (bytes < p.bytes) throw new RangeError(`adoptCold: ${bytes} bytes is shorter than its parent ${p.id} (${p.bytes})`);
    const count = bytes / PAGE_SIZE;
    for (let i = 0; i < pages.length; i++) {
      if (pages[i]! >= count || (i > 0 && pages[i]! <= pages[i - 1]!)) throw new Error('adoptCold: delta pages out of order or beyond the length');
    }
    const node: Node = {
      id: this.nextId++, refs: 1, bytes, pages: count, leaves: null, cold: null, parent: p,
      children: new Set(), keyframe: false, depth: p.depth + 1, used: ++this.tick, ready: null, jobs: 0, delta: null,
    };
    p.children.add(node);
    this.nodes.set(node.id, node);
    this.setCold(node, { pages, blob });
    if (this.coldRunAbove(node) > this.maxColdRun) this.thaw(node);
    return node.id;
  }

  /** The parent of checkpoints adopted against zero pages: an empty raw checkpoint, kept for the store's life. */
  private zeroRoot: Node | null = null;

  private zeroRootNode(): Node {
    if (this.zeroRoot !== null && this.nodes.get(this.zeroRoot.id) === this.zeroRoot) return this.zeroRoot;
    const n: Node = {
      id: this.nextId++, refs: 1, bytes: 0, pages: 0, leaves: [], cold: null, parent: null,
      children: new Set(), keyframe: true, depth: 0, used: ++this.tick, ready: null, jobs: 0, delta: null,
    };
    this.nodes.set(n.id, n);
    this.zeroRoot = n;
    return n;
  }

  // ------------------------------------------------------------------ beyond the contract

  /**
   * The memory of checkpoint `id` copied into `memory` (a whole copy, zeros above it), for an
   * instance other than the one the store serves: a side instance that reads a checkpoint
   * (core/src/names, the defined names after the preamble). Unlike `restore` it leaves the
   * store's own account of its instance alone: no use stamp, no `lastRestore`, and the checkpoint
   * is not taken for the instance's base (which keeps a checkpoint raw). A cold checkpoint is not
   * thawed: its raw ancestor is copied and the cold forms above it XORed in, in `memory` itself,
   * so the store's tables and pool are as they were. `fresh`: the memory is known to be zeros
   * outside `fresh.dirty` (byte ranges: an instance that has not run holds its module's data and
   * what its start-up wrote, nothing else); those ranges are made zeros first where they are not,
   * and elsewhere pages of zeros are skipped, never touched, so that they stay out of the
   * process's resident memory (a page read is a page made resident, on macOS as well). Absent:
   * pages are compared before they are written (as 'compare' restores). Returns the bytes of the
   * checkpoint.
   */
  copyInto(id: CheckpointId, memory: Uint8Array, fresh?: { dirty: ReadonlyArray<readonly [number, number]> }): number {
    const t = this.get(id);
    checkLength(memory.byteLength);
    const { root, acc } = this.sparse(t);
    const need = Math.max(t.bytes, root.bytes);
    if (memory.byteLength < need) throw new RangeError(`copyInto: memory (${memory.byteLength} bytes) is smaller than checkpoint ${id} (${need}); grow it first`);
    const mem = toBuffer(memory);
    if (fresh) {
      for (const [from, to] of fresh.dirty) {
        const a = Math.floor(from / PAGE_SIZE) * PAGE_SIZE;
        const b = Math.min(mem.byteLength, Math.ceil(to / PAGE_SIZE) * PAGE_SIZE);
        if (a < b) this.zeroRange(mem, a, b);
      }
      this.restoreFull(root, mem, true);
      if (acc.size > 0) {
        const w = new Int32Array(mem.buffer, mem.byteOffset, mem.byteLength >>> 2);
        for (const [p, a] of acc) if (p * PAGE_SIZE < t.bytes) xorPageInto(w, p * PAGE_WORDS, a, 0);
      }
      if (root.bytes > t.bytes) mem.fill(0, t.bytes, root.bytes);
      return t.bytes;
    }
    this.restoreCompare(root, mem);
    this.zeroRange(mem, root.bytes, mem.byteLength);
    if (acc.size > 0) {
      const w = new Int32Array(mem.buffer, mem.byteOffset, mem.byteLength >>> 2);
      for (const [p, a] of acc) xorPageInto(w, p * PAGE_WORDS, a, 0);
    }
    this.zeroRange(mem, t.bytes, mem.byteLength);
    return t.bytes;
  }

  /** Zeros in `mem` from `from` to `to` (page multiples), writing only the pages that are not zero already. */
  private zeroRange(mem: Buffer, from: number, to: number): void {
    const zeros = this.pool.zeros;
    for (let off = from; off < to; off += PAGE_SIZE) {
      const end = Math.min(off + PAGE_SIZE, to);
      if (mem.compare(zeros, 0, end - off, off, end) !== 0) mem.fill(0, off, end);
    }
  }

  /**
   * The byte ranges of checkpoint `id` that are not all zeros (whole pages, in order, adjacent ones
   * merged). A side reader searches these and nothing else, since reading a page of a fresh
   * instance's memory makes it resident. A cold checkpoint's are its raw ancestor's and the pages
   * its cold forms change (which may be zeros after all: a superset).
   */
  nonzeroRuns(id: CheckpointId): Array<[number, number]> {
    const t = this.get(id);
    const { root, acc } = this.sparse(t);
    const pages = new Uint8Array(t.pages);
    const leaves = root.leaves!;
    for (let L = 0; L < leaves.length; L++) {
      const slots = leaves[L]!.slots;
      const first = L << LEAF_SHIFT;
      const n = Math.min(LEAF_PAGES, t.pages - first, root.pages - first);
      for (let i = 0; i < n; i++) if (slots[i] !== 0) pages[first + i] = 1;
    }
    for (const p of acc.keys()) if (p < t.pages) pages[p] = 1;
    const runs: Array<[number, number]> = [];
    for (let p = 0; p < t.pages; p++) {
      if (!pages[p]) continue;
      let q = p + 1;
      while (q < t.pages && pages[q]) q++;
      runs.push([p << PAGE_SHIFT, q << PAGE_SHIFT]);
      p = q;
    }
    return runs;
  }

  /** The memory `copyInto(id, …)` needs: the checkpoint's bytes, or its raw ancestor's if larger. */
  copyBytes(id: CheckpointId): number {
    let n = this.get(id);
    let need = n.bytes;
    while (n.cold !== null) {
      n = n.parent!;
      need = Math.max(need, n.bytes);
    }
    return need;
  }

  /**
   * restore() with the strategy chosen by the caller (§4):
   * 'full' copies every page; 'compare' compares every page with the target and copies those that
   * differ (needs nothing about the instance); 'hint' copies the pages flagged in `hint` and those
   * where `current` and the target differ (needs both; trusts them).
   */
  restoreUsing(strategy: RestoreStrategy, id: CheckpointId, memory: Uint8Array, currentId: CheckpointId | null, hint?: DirtyHint): number {
    const t = this.get(id);
    checkLength(memory.byteLength);
    if (memory.byteLength < t.bytes) {
      throw new RangeError(`restore: memory (${memory.byteLength} bytes) is smaller than checkpoint ${id} (${t.bytes}); grow it first`);
    }
    let cur = currentId === null ? null : this.get(currentId);
    const thawed = t.cold !== null;
    if (thawed) this.thaw(t);
    if (cur?.cold) cur = null;                    // its table is not at hand
    if (strategy === 'hint' && (cur === null || hint === undefined)) strategy = 'full';
    const mem = toBuffer(memory);
    let written: number;
    if (strategy === 'hint') written = this.restoreHinted(t, cur!, mem, hint!.cards);
    else if (strategy === 'compare') written = this.restoreCompare(t, mem);
    else written = this.restoreFull(t, mem);
    if (this.zeroExcess && memory.byteLength > t.bytes) {
      mem.fill(0, t.bytes);
      written += memory.byteLength - t.bytes;
    }
    t.used = ++this.tick;
    this.recent = this.restored = t;
    this.lastRestore = { id, strategy, bytesWritten: written, thawed };
    return written;
  }

  /**
   * release() each of `ids`, deepest first. For discarding the tail of a timeline after a rollback
   * (§5): releasing a cold checkpoint before its cold successor would rebase the successor for
   * nothing.
   */
  releaseMany(ids: Iterable<CheckpointId>): void {
    const nodes = [...ids].map((id) => this.get(id));
    nodes.sort((a, b) => b.depth - a.depth);
    for (const n of nodes) this.release(n.id);
  }

  /** Every live checkpoint id, oldest first. */
  ids(): CheckpointId[] {
    const z = this.zeroRoot;
    return z === null ? [...this.nodes.keys()] : [...this.nodes.keys()].filter((id) => id !== z.id);
  }

  has(id: CheckpointId): boolean {
    return this.nodes.has(id);
  }

  info(id: CheckpointId): CheckpointInfo {
    const n = this.get(id);
    const own = this.ownBytes(n);
    let freed = own;
    if (n.cold !== null) freed = coldSize(n.cold);
    else for (const c of n.children) if (c.cold !== null) freed -= c.cold.pages.length * PAGE_SIZE - coldSize(c.cold);
    return {
      id: n.id, byteLength: n.bytes, retains: n.refs, cold: n.cold !== null, keyframe: n.keyframe,
      parent: n.parent?.id ?? null, depth: n.depth, chain: this.coldRunAbove(n), lastUsed: n.used,
      ownBytes: own, coldBytes: n.cold === null ? 0 : coldSize(n.cold), freed: Math.max(0, freed),
      rebases: this.rebasesOnRelease(id),
    };
  }

  /**
   * Bytes above the cap, or 0: bytesLive + bytesCold + bytesReady against capBytes, less what the
   * compression jobs out are expected to free (§6), up to a tenth of the cap, so that eviction
   * does not drop checkpoints that are about to be made cold.
   */
  overCap(): number {
    return Math.max(0, this.total() - Math.min(this.savingsOut, this.capBytes / 10) - this.capBytes);
  }

  /** What a thaw has cost lately, ms per page of the cold forms on the chain (measured; 0.004 to start). */
  get thawMsPerPage(): number {
    return this.thawRate;
  }

  /** Pages of cold forms a restore of `id` decompresses (0 when raw): what its thaw costs (§6). */
  thawPages(id: CheckpointId): number {
    let k = 0;
    for (let n: Node | null = this.get(id); n !== null && n.cold !== null; n = n.parent) k += n.cold.pages.length;
    return k;
  }

  /**
   * Pages of cold forms a restore of `id` would decompress were it made cold now from its cold form
   * made ahead (freezeReady); -1 if it has none.
   */
  thawPagesIfFrozen(id: CheckpointId): number {
    const n = this.get(id);
    if (!this.readyFor(n)) return -1;
    return n.ready!.cold.pages.length + (n.parent === null ? 0 : this.thawPages(n.parent.id));
  }

  /** The checkpoint is cold (cheap; info() counts its pages). */
  isCold(id: CheckpointId): boolean {
    return this.get(id).cold !== null;
  }

  /** Cold checkpoints that release(id) would rebase or rebuild in this thread now (§6). */
  rebasesOnRelease(id: CheckpointId): number {
    const n = this.get(id);
    if (n.refs > 1) return 0;
    let k = 0;
    for (const c of n.children) if (c.cold !== null) k++;
    return k;
  }

  /**
   * Checkpoints in the order the store would drop them, cheapest first: most bytes freed per
   * checkpoint lost, then least recently used. The conductor overlays its own order (kind, distance
   * from the cursor; never boot or preamble: §6) and calls release().
   */
  evictionCandidates(): CheckpointInfo[] {
    return [...this.nodes.keys()].map((id) => this.info(id)).sort((a, b) => b.freed - a.freed || a.lastUsed - b.lastUsed);
  }

  /**
   * Make a checkpoint cold (§6): its pages that differ from its parent's, XORed with them and zstd'd.
   * Returns false, and leaves it raw, if it is a keyframe or if compressing it would put more than
   * `maxColdRun` cold checkpoints in a row.
   */
  freeze(id: CheckpointId): boolean {
    return this.freezeNode(this.get(id));
  }

  /**
   * Idle-time compression: make cold every checkpoint that may be, except the `keepRecent` most
   * recently used, deepest first (so each is compressed against a raw parent), until `budgetMs`.
   * Checkpoints whose depth is a multiple of maxColdRun + 1 are left raw, so that keyframes sit at
   * fixed places along a chain and a chain that grows later still fits the pattern. `keep` names
   * checkpoints to leave raw as well (the conductor's, near the cursor: the next keystroke restores
   * one of them). Returns how many were compressed.
   */
  freezeIdle(opts: { keepRecent?: number; budgetMs?: number; keep?: Iterable<CheckpointId> } = {}): number {
    const keep = opts.keepRecent ?? 2;
    const t0 = performance.now();
    const period = this.maxColdRun + 1;
    const raw = [...this.nodes.values()].filter((n) => n.cold === null && !n.keyframe && n.parent !== null && n.depth % period !== 0);
    const recent = new Set([...this.nodes.values()].sort((a, b) => b.used - a.used).slice(0, keep));
    for (const id of opts.keep ?? []) {
      const n = this.nodes.get(id);
      if (n) recent.add(n);
    }
    const todo = raw.filter((n) => !recent.has(n)).sort((a, b) => b.depth - a.depth);
    let done = 0;
    for (const n of todo) {
      if (opts.budgetMs !== undefined && performance.now() - t0 > opts.budgetMs) break;
      if (this.freezeNode(n)) done++;
    }
    return done;
  }

  /**
   * Slab compaction (§2): give back the slab memory that freed slots still hold. Empties the slab
   * cheapest to empty (SlabPool.compactionCandidate), moving its live pages into free slots of the
   * others and rewriting every leaf that names them, and goes on with the next until none can be
   * emptied or `budgetMs` has passed (one at least). Pages are copied whole and every table is
   * rewritten before anything reads it, so no checkpoint's content changes. Returns the slabs
   * given back.
   */
  compact(opts: { budgetMs?: number } = {}): number {
    // A job out names slots by number: nothing moves until it is back.
    if ((this.compressor?.busy ?? 0) > 0) return 0;
    const t0 = performance.now();
    let n = 0;
    for (;;) {
      if (n > 0 && performance.now() - t0 >= (opts.budgetMs ?? Infinity)) break;
      const s = this.pool.compactionCandidate();
      if (s === null) break;
      const moved = this.pool.liveIn(s) > 0;
      const map = this.pool.evacuate(s);
      if (moved) this.renumber(s.index, map);
      n++;
    }
    // The compressor forgets the slabs that went (holding one would keep its memory).
    if (n > 0) this.compressor?.sync();
    return n;
  }

  /** Every leaf that names a slot of slab `index` names its new slot instead (`map`, by local slot). */
  private renumber(index: number, map: Uint32Array): void {
    const shift = this.pool.slabShift, mask = this.pool.slotMask;
    const seen = new Set<Leaf>();
    for (const n of this.nodes.values()) {
      if (n.leaves === null) continue;
      for (const l of n.leaves) {
        if (l === this.zeroLeaf || seen.has(l)) continue;
        seen.add(l);
        const sl = l.slots;
        for (let i = 0; i < LEAF_PAGES; i++) {
          const s = sl[i]!;
          if (s !== 0 && s >>> shift === index) sl[i] = map[s & mask]!;
        }
      }
    }
  }

  /**
   * Adaptive compression (§6). Nothing happens while the store is under `compressAbove` of its cap
   * (0.9). Above it, cold forms are made ahead for the first AHEAD (4) raw checkpoints in `order`
   * (least wanted first: the caller's, the order its eviction takes them in), so that eviction can
   * make them cold at once (freezeReady) instead of releasing them. Before them come those in
   * `spare`, wanted only if something unlikely happens (the timeline kept for a rerun pass, which a
   * change during the pass brings back): these are made cold here, even keyframes (which stop
   * being keyframes). Never made cold here: the checkpoints in `keep` (the caller's, near the
   * cursor), the one last taken (the instance's base: a take against a cold base would thaw it)
   * and the one last restored. With chains bounded, checkpoints whose depth is a multiple of
   * `maxColdRun` + 1 go last, so that they are not held up.
   *
   * A cold form (the delta against the parent) is made by the compressor, in a worker thread; the
   * thread reads the pages from the slabs, which it shares, and the leaves it reads are pinned
   * until it is done (or its result is no longer wanted). A cold parent is not thawed for it: see
   * prepare. Nothing here waits for the thread; a job's result is taken up when it comes back (and
   * the next jobs started). `running` says the instance is typesetting: on a machine of one or two
   * cores no job is started then.
   *
   * Returns the checkpoints made cold in this call.
   */
  compress(opts: { order: Iterable<CheckpointId>; spare?: Iterable<CheckpointId>; keep?: Iterable<CheckpointId>; running?: boolean }): number {
    const c = this.compressor;
    if (c === null || c.broken) return 0;
    if (this.total() <= this.capBytes * this.compressAbove) {
      this.compressingNow = false;
      return 0;
    }
    // Keyframe places, when chains are bounded: every maxColdRun + 1.
    const period = Number.isFinite(this.maxColdRun) ? this.maxColdRun + 1 : 0;
    const first: Node[] = [], last: Node[] = [];
    this.spare = new Set();
    for (const id of opts.spare ?? []) {
      const n = this.nodes.get(id);
      if (n === undefined || n.parent === null) continue;
      first.push(n);
      this.spare.add(n);
    }
    for (const id of opts.order) {
      const n = this.nodes.get(id);
      if (n === undefined || n.keyframe || n.parent === null || this.spare.has(n)) continue;
      (period > 0 && n.depth % period === 0 ? last : first).push(n);
    }
    this.order = first.concat(last);
    this.keepRaw = new Set();
    for (const id of opts.keep ?? []) {
      const n = this.nodes.get(id);
      if (n !== undefined) this.keepRaw.add(n);
    }
    this.runningNow = opts.running ?? false;
    this.compressingNow = true;
    return this.pump();
  }

  /**
   * Make `id` cold now if its cold form is ready (made ahead by compress): what the caller's
   * eviction does instead of releasing it (§6). False, and nothing done, if it is not ready (or,
   * chains bounded, would make one too long).
   */
  freezeReady(id: CheckpointId): boolean {
    const n = this.get(id);
    if (!this.readyFor(n)) return false;
    if (Number.isFinite(this.maxColdRun) && this.coldRunAbove(n.parent!) + 1 + this.coldRunBelow(n) > this.maxColdRun) return false;
    this.install(n, true);
    return true;
  }

  /** compress() would do something: the store is over compressAbove of its cap. */
  compressionDue(): boolean {
    const c = this.compressor;
    return c !== null && !c.broken && (this.compressingNow || this.total() > this.capBytes * this.compressAbove);
  }

  /** Resolves once no compression job is out (tests and measurements). */
  compressed(): Promise<void> {
    return this.compressor?.idle() ?? Promise.resolve();
  }

  /** Stop the compressor's thread (it starts again if wanted). The engine host calls this when it goes. */
  close(): void {
    this.compressor?.close();
  }

  /** Make a cold checkpoint raw again. restore() and take() do this to their target and base. */
  thawId(id: CheckpointId): void {
    const n = this.get(id);
    if (n.cold !== null) this.thaw(n);
  }

  /**
   * Check every invariant by recounting from scratch; throws on the first violation. For tests:
   * leaf and slot reference counts, free lists, the zero leaf, lengths along parent links, the
   * cold-run bound, parent and child links.
   */
  audit(): void {
    const leafRefs = new Map<Leaf, number>(this.pins);
    let cold = 0, coldBytes = 0, readyBytes = 0;
    for (const n of this.nodes.values()) {
      if ((n.leaves === null) === (n.cold === null)) throw new Error(`audit: checkpoint ${n.id} is neither or both raw and cold`);
      if (n.refs < 1) throw new Error(`audit: checkpoint ${n.id} is live with ${n.refs} references`);
      if (n.parent !== null) {
        if (!this.nodes.has(n.parent.id) || this.nodes.get(n.parent.id) !== n.parent) throw new Error(`audit: checkpoint ${n.id} has a dead parent`);
        if (!n.parent.children.has(n)) throw new Error(`audit: checkpoint ${n.id} missing from its parent's children`);
        if (n.parent.pages > n.pages) throw new Error(`audit: checkpoint ${n.id} is shorter than its parent`);
      }
      for (const c of n.children) if (c.parent !== n) throw new Error(`audit: checkpoint ${c.id} listed as a child of ${n.id}`);
      if (n.cold !== null) {
        if (n.ready !== null) throw new Error(`audit: cold checkpoint ${n.id} has a cold form made ahead`);
        cold++;
        coldBytes += coldSize(n.cold);
        if (n.parent === null) throw new Error(`audit: cold checkpoint ${n.id} has no parent`);
        if (n.keyframe) throw new Error(`audit: keyframe ${n.id} is cold`);
        const run = this.coldRunAbove(n);
        if (run > this.maxColdRun) throw new Error(`audit: checkpoint ${n.id} is ${run} cold steps from a raw one`);
        const ps = n.cold.pages;
        for (let i = 0; i < ps.length; i++) if (ps[i]! >= n.pages || (i > 0 && ps[i]! <= ps[i - 1]!)) throw new Error(`audit: bad delta pages in ${n.id}`);
        continue;
      }
      const leaves = n.leaves!;
      if (n.ready !== null) readyBytes += coldSize(n.ready.cold);
      if (leaves.length !== (n.pages + LEAF_MASK) >>> LEAF_SHIFT) throw new Error(`audit: checkpoint ${n.id} has ${leaves.length} leaves`);
      for (let L = 0; L < leaves.length; L++) {
        const l = leaves[L]!;
        if (l === this.zeroLeaf) continue;
        leafRefs.set(l, (leafRefs.get(l) ?? 0) + 1);
        const valid = Math.min(LEAF_PAGES, n.pages - (L << LEAF_SHIFT));
        for (let k = valid; k < LEAF_PAGES; k++) if (l.slots[k] !== 0) throw new Error(`audit: checkpoint ${n.id} leaf ${L} names a page beyond its length`);
      }
    }
    if (cold !== this.coldCount) throw new Error(`audit: ${cold} cold checkpoints, counter says ${this.coldCount}`);
    if (coldBytes !== this.coldBytes) throw new Error(`audit: ${coldBytes} cold bytes, counter says ${this.coldBytes}`);
    if (readyBytes !== this.readyBytes) throw new Error(`audit: ${readyBytes} bytes made ahead, counter says ${this.readyBytes}`);
    if (leafRefs.size !== this.leafCount) throw new Error(`audit: ${leafRefs.size} leaves reachable, counter says ${this.leafCount}`);
    if (this.zeroLeaf.slots.some((s) => s !== 0)) throw new Error('audit: the zero leaf was written');
    const slotRefs = new Map<number, number>();
    for (const [l, refs] of leafRefs) {
      if (l.refs !== refs) throw new Error(`audit: a leaf has ${l.refs} references, expected ${refs}`);
      let any = false;
      for (const s of l.slots) if (s !== 0) { any = true; slotRefs.set(s, (slotRefs.get(s) ?? 0) + 1); }
      if (!any) throw new Error('audit: an all-zero leaf that is not the zero leaf');
    }
    this.pool.audit(slotRefs);
  }

  // ------------------------------------------------------------------ take

  /** One leaf by comparison: compare runs of the base's slots with memory, then pages in runs that differ. */
  private takeLeaf(mem: Buffer, bl: Leaf, first: number, n: number): Leaf {
    const pool = this.pool;
    const zeros = pool.zeros;
    const bs = bl.slots;
    let out: Uint32Array | null = null;
    let k = 0;
    while (k < n) {
      const s0 = bs[k]!;
      let e = k + 1;
      if (s0 === 0) {
        while (e < n && bs[e] === 0) e++;
      } else {
        let s = s0;
        while (e < n && pool.adjacent(s, bs[e]!)) { s = bs[e]!; e++; }
      }
      const off = (first + k) << PAGE_SHIFT;
      const len = (e - k) << PAGE_SHIFT;
      let equal: boolean;
      if (s0 === 0) equal = mem.compare(zeros, 0, len, off, off + len) === 0;
      else {
        const so = pool.offset(s0);
        equal = mem.compare(pool.slab(s0).buf, so, so + len, off, off + len) === 0;
      }
      if (equal) {
        if (out !== null) for (let i = k; i < e; i++) { out[i] = bs[i]!; pool.incRef(bs[i]!); }
      } else {
        if (out === null) {
          out = new Uint32Array(LEAF_PAGES);
          for (let i = 0; i < k; i++) { out[i] = bs[i]!; pool.incRef(bs[i]!); }
        }
        for (let i = k; i < e; i++) out[i] = this.takePage(mem, bs[i]!, (first + i) << PAGE_SHIFT);
      }
      k = e;
    }
    if (out === null) {
      this.retainLeaf(bl);
      this.nShared++;
      return bl;
    }
    return this.makeLeaf(out);
  }

  /** One leaf with a hint: pages below `clean` whose card is clear are the base's; the others are compared. */
  private takeLeafHinted(mem: Buffer, bl: Leaf, first: number, n: number, cards: Uint8Array, clean: number): Leaf {
    const end = first + n;
    let any = end > clean;
    for (let p = first; !any && p < end; p++) if (cards[p] !== 0) any = true;
    if (!any) {
      this.retainLeaf(bl);
      this.nShared++;
      return bl;
    }
    const pool = this.pool;
    const bs = bl.slots;
    const out = new Uint32Array(LEAF_PAGES);
    const before = this.nChanged;
    for (let i = 0; i < n; i++) {
      const p = first + i;
      if (p < clean && cards[p] === 0) { out[i] = bs[i]!; pool.incRef(bs[i]!); }
      else out[i] = this.takePage(mem, bs[i]!, p << PAGE_SHIFT);
    }
    if (this.nChanged === before) {
      // Flagged but unchanged: share the base's leaf after all.
      for (let i = 0; i < n; i++) pool.decRef(out[i]!);
      this.retainLeaf(bl);
      this.nShared++;
      return bl;
    }
    return this.makeLeaf(out);
  }

  /** The slot for the memory page at `off`, whose base page is `s`: `s` itself if equal, else a new slot or 0. */
  private takePage(mem: Buffer, s: number, off: number): number {
    const pool = this.pool;
    this.nCompared++;
    const zeros = pool.zeros;
    if (s === 0) {
      if (mem.compare(zeros, 0, PAGE_SIZE, off, off + PAGE_SIZE) === 0) return 0;
    } else {
      const so = pool.offset(s);
      if (mem.compare(pool.slab(s).buf, so, so + PAGE_SIZE, off, off + PAGE_SIZE) === 0) { pool.incRef(s); return s; }
      if (mem.compare(zeros, 0, PAGE_SIZE, off, off + PAGE_SIZE) === 0) { this.nChanged++; return 0; }
    }
    this.nChanged++;
    const ns = pool.alloc();
    mem.copy(pool.slab(ns).buf, pool.offset(ns), off, off + PAGE_SIZE);
    return ns;
  }

  // ------------------------------------------------------------------ restore

  /** Copy every page, as runs of adjacent slots (and runs of zero pages, as fills). */
  private restoreFull(t: Node, mem: Buffer, skipZeros = false): number {
    const pool = this.pool;
    const leaves = t.leaves!;
    let runPage = 0;        // first page of the pending run
    let runSlot = -1;       // its first slot (0: zeros); -1: none
    let last = -1;          // the run's last slot
    const flush = (endPage: number): void => {
      const off = runPage << PAGE_SHIFT;
      const end = endPage << PAGE_SHIFT;
      if (runSlot === 0) {
        if (!skipZeros) mem.fill(0, off, end);
      } else {
        const so = pool.offset(runSlot);
        pool.slab(runSlot).buf.copy(mem, off, so, so + (end - off));
      }
    };
    for (let L = 0; L < leaves.length; L++) {
      const slots = leaves[L]!.slots;
      const first = L << LEAF_SHIFT;
      const n = Math.min(LEAF_PAGES, t.pages - first);
      for (let i = 0; i < n; i++) {
        const s = slots[i]!;
        if (runSlot >= 0 && (s === 0 ? last === 0 : last !== 0 && pool.adjacent(last, s))) { last = s; continue; }
        if (runSlot >= 0) flush(first + i);
        runPage = first + i;
        runSlot = last = s;
      }
    }
    if (runSlot >= 0) flush(t.pages);
    return t.bytes;
  }

  /** Compare every page of memory with the target and copy those that differ. */
  private restoreCompare(t: Node, mem: Buffer): number {
    const pool = this.pool;
    const zeros = pool.zeros;
    const leaves = t.leaves!;
    let written = 0;
    for (let L = 0; L < leaves.length; L++) {
      const bs = leaves[L]!.slots;
      const first = L << LEAF_SHIFT;
      const n = Math.min(LEAF_PAGES, t.pages - first);
      let k = 0;
      while (k < n) {
        const s0 = bs[k]!;
        let e = k + 1;
        if (s0 === 0) while (e < n && bs[e] === 0) e++;
        else { let s = s0; while (e < n && pool.adjacent(s, bs[e]!)) { s = bs[e]!; e++; } }
        const off = (first + k) << PAGE_SHIFT;
        const len = (e - k) << PAGE_SHIFT;
        const src = s0 === 0 ? zeros : pool.slab(s0).buf;
        const so = s0 === 0 ? 0 : pool.offset(s0);
        if (mem.compare(src, so, so + len, off, off + len) !== 0) {
          for (let i = k; i < e; i++) {
            const po = (first + i) << PAGE_SHIFT;
            const s = bs[i]!;
            const pbuf = s === 0 ? zeros : pool.slab(s).buf;
            const ps = s === 0 ? 0 : pool.offset(s);
            if (mem.compare(pbuf, ps, ps + PAGE_SIZE, po, po + PAGE_SIZE) !== 0) {
              if (s === 0) mem.fill(0, po, po + PAGE_SIZE);
              else pbuf.copy(mem, po, ps, ps + PAGE_SIZE);
              written += PAGE_SIZE;
            }
          }
        }
        k = e;
      }
    }
    return written;
  }

  /**
   * Copy the pages flagged in `cards`, those where `cur` and `t` name different slots, and those at
   * or beyond cur's length (which no card table speaks for: see take()).
   */
  private restoreHinted(t: Node, cur: Node, mem: Buffer, cards: Uint8Array): number {
    const pool = this.pool;
    const tl = t.leaves!;
    const cl = cur.leaves!;
    const clean = Math.min(cur.pages, cards.length);
    let written = 0;
    let runPage = -1, runSlot = 0, last = 0, runLen = 0;
    const flush = (): void => {
      if (runLen === 0) return;
      const off = runPage << PAGE_SHIFT;
      const len = runLen << PAGE_SHIFT;
      if (runSlot === 0) mem.fill(0, off, off + len);
      else { const so = pool.offset(runSlot); pool.slab(runSlot).buf.copy(mem, off, so, so + len); }
      written += len;
      runLen = 0;
    };
    const copy = (p: number, s: number): void => {
      if (runLen > 0 && p === runPage + runLen && (s === 0 ? last === 0 : last !== 0 && pool.adjacent(last, s))) { runLen++; last = s; return; }
      flush();
      runPage = p; runSlot = last = s; runLen = 1;
    };
    for (let L = 0; L < tl.length; L++) {
      const a = tl[L]!;
      const b = L < cl.length ? cl[L]! : this.zeroLeaf;
      const first = L << LEAF_SHIFT;
      const n = Math.min(LEAF_PAGES, t.pages - first);
      const end = first + n;
      if (a === b) {
        let any = end > clean;
        for (let p = first; !any && p < end; p++) if (cards[p] !== 0) any = true;
        if (!any) continue;
      }
      const as = a.slots, bs = b.slots;
      for (let i = 0; i < n; i++) {
        const p = first + i;
        if (p >= clean || cards[p] !== 0 || as[i] !== bs[i]) copy(p, as[i]!);
      }
    }
    flush();
    return written;
  }

  // ------------------------------------------------------------------ cold storage

  /** Cold checkpoints from `n` upwards until a raw one (0 if `n` is raw). */
  private coldRunAbove(n: Node | null): number {
    let c = 0;
    while (n !== null && n.cold !== null) { c++; n = n.parent; }
    return c;
  }

  /** Longest run of cold checkpoints hanging directly below `n`. */
  private coldRunBelow(n: Node): number {
    let m = 0;
    for (const c of n.children) if (c.cold !== null) m = Math.max(m, 1 + this.coldRunBelow(c));
    return m;
  }

  /**
   * The content of `x` as a raw ancestor plus a sparse XOR: content(p) = root(p) ^ acc(p), with root
   * pages beyond root's length reading as zero. For a raw `x`, root is `x` and acc is empty.
   */
  private sparse(x: Node): { root: Node; acc: Map<number, Int32Array> } {
    const acc = new Map<number, Int32Array>();
    let n = x;
    while (n.cold !== null) {
      const c = n.cold;
      const data = words(unzstd(c.blob, c.pages.length * PAGE_SIZE));
      for (let j = 0; j < c.pages.length; j++) {
        const p = c.pages[j]!;
        const a = acc.get(p);
        if (a === undefined) acc.set(p, data.subarray(j * PAGE_WORDS, (j + 1) * PAGE_WORDS));   // data is ours alone
        else xorPageInto(a, 0, data, j * PAGE_WORDS);
      }
      n = n.parent!;
    }
    return { root: n, acc };
  }

  /** A table of `pages` pages whose content is root's XOR acc. */
  private applyDelta(root: Node, pages: number, acc: Map<number, Int32Array>): Leaf[] {
    const pool = this.pool;
    const keys = [...acc.keys()].sort((a, b) => a - b);
    const rl = root.leaves!;
    const nLeaves = (pages + LEAF_MASK) >>> LEAF_SHIFT;
    const leaves: Leaf[] = new Array(nLeaves);
    let j = 0;
    for (let L = 0; L < nLeaves; L++) {
      const base = L < rl.length ? rl[L]! : this.zeroLeaf;
      const limit = (L + 1) << LEAF_SHIFT;
      if (j >= keys.length || keys[j]! >= limit) {
        this.retainLeaf(base);
        leaves[L] = base;
        continue;
      }
      const out = Uint32Array.from(base.slots);
      for (const s of out) pool.incRef(s);
      for (; j < keys.length && keys[j]! < limit; j++) {
        const p = keys[j]!;
        const a = acc.get(p)!;
        if (pageIsZero(a, 0)) continue;
        const k = p & LEAF_MASK;
        const s = out[k]!;
        const ns = pool.alloc();
        const sl = pool.slab(ns);
        const at = pool.offset(ns) >>> 2;
        xorPage(sl.i32, at, pool.slab(s).i32, pool.offset(s) >>> 2, a, 0);
        pool.decRef(s);
        if (pageIsZero(sl.i32, at)) { pool.decRef(ns); out[k] = 0; }
        else out[k] = ns;
      }
      leaves[L] = this.makeLeaf(out);
    }
    return leaves;
  }

  private thaw(x: Node): void {
    const t0 = performance.now();
    const pages = this.thawPages(x.id);
    const { root, acc } = this.sparse(x);
    x.leaves = this.applyDelta(root, x.pages, acc);
    if (pages >= 1000) this.thawRate = 0.7 * this.thawRate + 0.3 * ((performance.now() - t0) / pages);
    // Its cold form stays as made ahead: made cold again, it costs nothing.
    const c = x.cold!;
    this.dropCold(x);
    this.setReady(x, { parent: x.parent!, cold: c });
    this.counts.thawed++;
  }

  private freezeNode(x: Node): boolean {
    if (x.cold !== null) return true;
    if (x.keyframe || x.parent === null) return false;
    if (this.coldRunAbove(x.parent) + 1 + this.coldRunBelow(x) > this.maxColdRun) return false;
    if (this.readyFor(x)) {
      this.install(x);
      return true;
    }
    const pool = this.pool;
    const { root, acc } = this.sparse(x.parent);
    const keys = [...acc.keys()].sort((a, b) => a - b);
    const xl = x.leaves!;
    const rl = root.leaves!;
    const pagesOut: number[] = [];
    let buf = new Int32Array(64 * PAGE_WORDS);
    const room = (): Int32Array => {
      if ((pagesOut.length + 1) * PAGE_WORDS > buf.length) { const b = new Int32Array(buf.length * 2); b.set(buf); buf = b; }
      return buf;
    };
    const emit = (p: number): void => { pagesOut.push(p); };
    let j = 0;
    for (let L = 0; L < xl.length; L++) {
      const lx = xl[L]!;
      const lr = L < rl.length ? rl[L]! : this.zeroLeaf;
      const first = L << LEAF_SHIFT;
      const limit = first + LEAF_PAGES;
      const j0 = j;
      while (j < keys.length && keys[j]! < limit) j++;
      if (lx === lr) {
        // Same slots: the delta is acc itself.
        for (let q = j0; q < j; q++) {
          const a = acc.get(keys[q]!)!;
          if (pageIsZero(a, 0)) continue;
          room().set(a, pagesOut.length * PAGE_WORDS);
          emit(keys[q]!);
        }
        continue;
      }
      const n = Math.min(LEAF_PAGES, x.pages - first);
      for (let i = 0; i < n; i++) {
        const p = first + i;
        const sx = lx.slots[i]!, sr = lr.slots[i]!;
        const a = acc.get(p);
        if (sx === sr && a === undefined) continue;
        const b = room();
        const at = pagesOut.length * PAGE_WORDS;
        xorPage(b, at, pool.slab(sx).i32, pool.offset(sx) >>> 2, pool.slab(sr).i32, pool.offset(sr) >>> 2);
        if (a !== undefined) xorPageInto(b, at, a, 0);
        if (pageIsZero(b, at)) continue;
        emit(p);
      }
    }
    const raw = new Uint8Array(buf.buffer, 0, pagesOut.length * PAGE_SIZE);
    const cold: Cold = { pages: Uint32Array.from(pagesOut), blob: zstd(raw) };
    this.dropReady(x);
    for (const l of xl) this.releaseLeaf(l);
    x.leaves = null;
    this.setCold(x, cold);
    return true;
  }

  // ------------------------------------------------------------------ compression (§6)

  private total(): number {
    return this.pool.live * PAGE_SIZE + this.leafCount * LEAF_BYTES + this.coldBytes + this.readyBytes;
  }

  /** Kept raw by compress(): told to, or the instance's base, or the last restored. */
  private kept(n: Node): boolean {
    return n === this.recent || n === this.restored || this.keepRaw.has(n);
  }

  /** `x` is raw and has a cold form against its parent. */
  private readyFor(x: Node): boolean {
    return x.cold === null && x.ready !== null && x.ready.parent === x.parent;
  }

  /**
   * Make the spare ones cold, and cold forms ahead for the next AHEAD of the rest; start the jobs
   * that needs.
   */
  private pump(): number {
    const c = this.compressor;
    if (c === null || c.broken || !this.compressingNow) return 0;
    if (this.total() <= this.capBytes * this.compressAbove) {
      this.compressingNow = false;
      return 0;
    }
    const wait = this.runningNow && FEW_CORES;
    let frozen = 0, ahead = 0;
    for (const n of this.order) {
      if (!this.nodes.has(n.id) || n.cold !== null || n.parent === null || this.kept(n)) continue;
      const spare = this.spare.has(n);
      if (!spare && ahead++ >= AHEAD) break;
      if (Number.isFinite(this.maxColdRun) && this.coldRunAbove(n.parent) + 1 + this.coldRunBelow(n) > this.maxColdRun) continue;
      if (!this.readyFor(n)) {
        if (n.jobs > 0 || wait || c.busy >= MAX_JOBS || !this.prepare(n)) continue;
        if (!this.readyFor(n)) continue;          // the thread's: taken up when it comes back
      }
      if (spare) {
        this.install(n, true);
        frozen++;
      }
    }
    return frozen;
  }

  /**
   * For a cold form against x's cold parent: the parent's nearest raw ancestor and the cold forms
   * on the way to it, or null if they hold more than maxFoldPages pages (the thread holds them
   * decompressed while it works).
   */
  private foldTo(x: Node): { a: Node; parts: Cold[] } | null {
    const parts: Cold[] = [];
    let q = x.parent, held = 0;
    while (q !== null && q.cold !== null) {
      held += q.cold.pages.length;
      if (held > this.maxFoldPages || q.pages > x.pages) return null;
      parts.push(q.cold);
      q = q.parent;
    }
    return q === null || q.pages > x.pages ? null : { a: q, parts };
  }

  /** x's nearest raw ancestor, if no larger than x. */
  private rawAncestor(x: Node): Node | null {
    let q = x.parent;
    while (q !== null && q.cold !== null) q = q.parent;
    return q !== null && q.pages <= x.pages ? q : null;
  }

  /**
   * Start making `x`'s cold form: the XOR of its pages with its parent's where their slots differ.
   * Both tables are pinned until the job is back, so that their slots stay as they are. A cold
   * parent is not thawed: the XOR is with its nearest raw ancestor's pages, and the thread folds in
   * the cold forms between (foldTo).
   */
  private prepare(x: Node): boolean {
    let p = x.parent!;
    const c = this.compressor!;
    const fold = p.cold === null ? null : this.foldTo(x);
    if (p.cold !== null && fold === null) {
      // A giant one (a keyframe, or one that holds as many pages of its own as a giant delta
      // changes) is about as large against any ancestor: it moves to its nearest raw one.
      const a = this.rawAncestor(x);
      if (a === null || (!x.keyframe && this.ownBytes(x) < x.bytes * this.giantFraction)) return false;
      this.dropReady(x);
      p.children.delete(x);
      a.children.add(x);
      x.parent = p = a;
    }
    const xl = x.leaves!, pl = (fold?.a ?? p).leaves!;
    const triples: number[] = [];
    for (let L = 0; L < xl.length; L++) {
      const a = xl[L]!, b = L < pl.length ? pl[L]! : this.zeroLeaf;
      if (a === b) continue;
      const first = L << LEAF_SHIFT;
      const n = Math.min(LEAF_PAGES, x.pages - first);
      for (let i = 0; i < n; i++) {
        const sa = a.slots[i]!, sb = b.slots[i]!;
        if (sa !== sb) triples.push(first + i, sa, sb);
      }
    }
    // What making it cold would free: its own pages, less about a fifth of them kept compressed.
    const saving = Math.round(this.ownBytes(x) * 0.8);
    const job: DeltaJob = { parent: p, pins: [...xl, ...pl], saving, id: 0 };
    for (const l of job.pins!) this.pin(l);
    this.savingsOut += saving;
    x.jobs++;
    x.delta = job;
    job.id = c.submit({ t: 'delta', triples: Uint32Array.from(triples), ...(fold ? { parts: fold.parts } : {}) }, (r) => {
      x.jobs--;
      if (x.delta === job) x.delta = null;
      if (job.pins === null) return;            // let go (unwanted) before it came back
      this.letGo(job);
      if (r === null) return;
      this.counts.made++;
      // Contents never change: the delta stands while p is still x's parent, raw or cold.
      if (!this.nodes.has(x.id) || x.cold !== null || x.parent !== p) return;
      this.dropReady(x);
      this.setReady(x, { parent: p, cold: toCold(r) });
      if (c.mode === 'worker') this.pump();
    });
    return true;
  }

  /**
   * Make raw `x` cold from its cold form. With `children`, first start the cold forms of its raw
   * children, which need x's pages and could not be made once x is cold.
   */
  private install(x: Node, children = false): void {
    if (children && this.compressor !== null && !this.compressor.broken) {
      for (const ch of x.children) {
        if (ch.cold === null && !ch.keyframe && ch.jobs === 0 && !this.readyFor(ch)) this.prepare(ch);
      }
    }
    const r = x.ready!;
    this.dropReady(x);
    for (const l of x.leaves!) this.releaseLeaf(l);
    x.leaves = null;
    x.keyframe = false;                           // a spare one (compress)
    this.setCold(x, r.cold);
    this.counts.frozen++;
  }

  /**
   * `c` is raw with a cold form against `m`, which is going: against m's parent `p` its cold form
   * is the two folded, d(c, p) = d(c, m) ^ d(m, p), made by the compressor.
   */
  private mergeReady(c: Node, a: Cold, b: Cold, p: Node): void {
    const k = this.compressor;
    if (k === null) return;
    c.jobs++;
    k.submit({ t: 'merge', parts: [a, b] }, (r) => {
      c.jobs--;
      if (r === null || !this.nodes.has(c.id) || c.cold !== null || c.parent !== p || c.ready !== null) return;
      this.counts.merged++;
      this.setReady(c, { parent: p, cold: toCold(r) });
      if (k.mode === 'worker') this.pump();
    });
  }

  /**
   * A delta job's pins and expected saving go: it is back, or its result is no longer wanted (its
   * checkpoint or its parent released). The thread may still read the slots, which may be used
   * again meanwhile; what it makes of them is not taken up. Slabs are not dropped while a job is
   * out (compact).
   */
  private letGo(job: DeltaJob): void {
    if (job.pins === null) return;
    this.compressor?.cancel(job.id);
    for (const l of job.pins) this.unpin(l);
    job.pins = null;
    this.savingsOut -= job.saving;
  }

  private setReady(n: Node, r: Ready): void {
    n.ready = r;
    this.readyBytes += coldSize(r.cold);
  }

  private dropReady(n: Node): void {
    if (n.ready === null) return;
    this.readyBytes -= coldSize(n.ready.cold);
    n.ready = null;
  }

  private pin(l: Leaf): void {
    if (l === this.zeroLeaf) return;
    this.retainLeaf(l);
    this.pins.set(l, (this.pins.get(l) ?? 0) + 1);
  }

  private unpin(l: Leaf): void {
    if (l === this.zeroLeaf) return;
    const k = this.pins.get(l)! - 1;
    if (k === 0) this.pins.delete(l);
    else this.pins.set(l, k);
    this.releaseLeaf(l);
  }

  /** `c` is cold against `m`, and `m` (whose delta against its parent is `mc`) is going: make `c` cold against m's parent. */
  private rebase(c: Node, mc: Cold): void {
    const t0 = performance.now();
    const cc = c.cold!;
    const dc = words(unzstd(cc.blob, cc.pages.length * PAGE_SIZE));
    const dm = words(unzstd(mc.blob, mc.pages.length * PAGE_SIZE));
    const out = new Int32Array((cc.pages.length + mc.pages.length) * PAGE_WORDS);
    const pages: number[] = [];
    let i = 0, j = 0;
    while (i < cc.pages.length || j < mc.pages.length) {
      const pc = i < cc.pages.length ? cc.pages[i]! : Infinity;
      const pm = j < mc.pages.length ? mc.pages[j]! : Infinity;
      const at = pages.length * PAGE_WORDS;
      let p: number;
      if (pc === pm) { xorPage(out, at, dc, i * PAGE_WORDS, dm, j * PAGE_WORDS); p = pc; i++; j++; }
      else if (pc < pm) { out.set(dc.subarray(i * PAGE_WORDS, (i + 1) * PAGE_WORDS), at); p = pc; i++; }
      else { out.set(dm.subarray(j * PAGE_WORDS, (j + 1) * PAGE_WORDS), at); p = pm; j++; }
      if (!pageIsZero(out, at)) pages.push(p);
    }
    const raw = new Uint8Array(out.buffer, 0, pages.length * PAGE_SIZE);
    this.dropCold(c);
    this.setCold(c, { pages: Uint32Array.from(pages), blob: zstd(raw) });
    this.counts.rebased++;
    this.counts.rebasedMs += performance.now() - t0;
  }

  private setCold(n: Node, c: Cold): void {
    n.cold = c;
    this.coldBytes += coldSize(c);
    this.coldCount++;
  }

  private dropCold(n: Node): void {
    if (n.cold === null) return;
    this.coldBytes -= coldSize(n.cold);
    this.coldCount--;
    n.cold = null;
  }

  // ------------------------------------------------------------------ release

  private drop(n: Node): void {
    this.nodes.delete(n.id);
    if (this.recent === n) this.recent = null;
    if (this.restored === n) this.restored = null;
    this.keepRaw.delete(n);
    const p = n.parent;
    p?.children.delete(n);
    // Delta jobs whose result is not wanted any more: n's own, and its children's against n.
    if (n.delta !== null) this.letGo(n.delta);
    n.delta = null;
    for (const c of n.children) {
      if (c.delta !== null && c.delta.parent === n) {
        this.letGo(c.delta);
        c.delta = null;
      }
    }
    // n's delta against its parent, if it has one: cold, or made ahead.
    const nd = n.cold ?? (this.readyFor(n) ? n.ready!.cold : null);
    for (const c of n.children) {
      if (c.cold !== null) {
        // Rebased, c stays cold: through a raw n's cold form only if that keeps its chain within
        // the bound (a chain never lengthens beyond it); otherwise it is rebuilt raw.
        const fold = nd !== null && p !== null && (n.cold !== null || !Number.isFinite(this.maxColdRun) || this.coldRunAbove(p) + 1 + this.coldRunBelow(c) <= this.maxColdRun);
        if (fold) this.rebase(c, nd!);
        else {
          // n is raw: c becomes raw, built from n's table and its own delta.
          const { acc } = this.sparseOne(c);
          c.leaves = this.applyDelta(n, c.pages, acc);
          this.dropCold(c);
        }
      } else if (c.ready !== null) {
        const cr = c.ready;
        this.dropReady(c);
        if (cr.parent === n && nd !== null && p !== null) this.mergeReady(c, cr.cold, nd, p);
      }
      c.parent = p;
      p?.children.add(c);
    }
    n.children.clear();
    if (n.leaves !== null) {
      for (const l of n.leaves) this.releaseLeaf(l);
      n.leaves = null;
    }
    this.dropCold(n);
    this.dropReady(n);
    n.parent = null;
  }

  /** The delta of one cold checkpoint as a map. */
  private sparseOne(c: Node): { acc: Map<number, Int32Array> } {
    const cc = c.cold!;
    const data = words(unzstd(cc.blob, cc.pages.length * PAGE_SIZE));
    const acc = new Map<number, Int32Array>();
    for (let j = 0; j < cc.pages.length; j++) acc.set(cc.pages[j]!, data.subarray(j * PAGE_WORDS, (j + 1) * PAGE_WORDS));
    return { acc };
  }

  // ------------------------------------------------------------------ leaves and lookup

  private makeLeaf(slots: Uint32Array): Leaf {
    for (let i = 0; i < LEAF_PAGES; i++) {
      if (slots[i] !== 0) {
        this.leafCount++;
        return { slots, refs: 1 };
      }
    }
    return this.zeroLeaf;
  }

  private retainLeaf(l: Leaf): void {
    if (l !== this.zeroLeaf) l.refs++;
  }

  private releaseLeaf(l: Leaf): void {
    if (l === this.zeroLeaf) return;
    if (--l.refs > 0) return;
    for (const s of l.slots) this.pool.decRef(s);
    this.leafCount--;
  }

  private ownBytes(n: Node): number {
    if (n.leaves === null) return 0;
    let b = 0;
    for (const l of n.leaves) {
      if (l === this.zeroLeaf || l.refs !== 1) continue;
      b += LEAF_BYTES;
      for (const s of l.slots) if (s !== 0 && this.pool.refCount(s) === 1) b += PAGE_SIZE;
    }
    return b;
  }

  private get(id: CheckpointId): Node {
    const n = this.nodes.get(id);
    if (n === undefined) throw new Error(`checkpoint ${id} does not exist (never taken, or released)`);
    return n;
  }
}

function checkLength(bytes: number): void {
  if (bytes % PAGE_SIZE !== 0) throw new RangeError(`memory length ${bytes} is not a multiple of ${PAGE_SIZE}`);
}

function coldSize(c: Cold): number {
  return c.blob.byteLength + c.pages.byteLength;
}

function toCold(r: DeltaBlob): Cold {
  return { pages: r.pages, blob: r.blob };
}

/** Compression jobs out at once. */
const MAX_JOBS = 4;
/** Cold forms made ahead (compress) for this many of the least wanted raw checkpoints. */
const AHEAD = 4;
/** The most pages of cold forms a delta job folds in to reach a cold parent's raw ancestor (foldTo): 32 MiB. */
const MAX_FOLD_PAGES = 8192;
/** On one or two cores the compressor would take the engine's: no job starts while it typesets. */
const FEW_CORES = os.availableParallelism() <= 2;
