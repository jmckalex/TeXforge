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
// nearest raw ancestor. At most `maxColdRun` (15) cold checkpoints lie between any checkpoint and a raw
// one, so at least every sixteenth stays raw: a keyframe.
import type { CheckpointId, CheckpointStats, CheckpointStore, DirtyHint } from '@texforge/protocol';
import { PAGE_WORDS, pageIsZero, sha256, unzstd, words, xorPage, xorPageInto, zstd } from './cold.ts';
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
  lastTake: TakeReport | null = null;
  lastRestore: RestoreReport | null = null;

  private readonly zeroLeaf: Leaf;
  private readonly nodes = new Map<CheckpointId, Node>();
  private nextId = 1;
  private tick = 0;
  private leafCount = 0;
  private coldBytes = 0;
  private coldCount = 0;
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
    this.zeroLeaf = { slots: new Uint32Array(LEAF_PAGES), refs: Infinity };
  }

  // ------------------------------------------------------------------ the contract

  take(memory: Uint8Array, baseId: CheckpointId | null, hint?: DirtyHint): CheckpointId {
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
    const clean = base === null ? 0 : Math.min(base.pages, cards?.length ?? 0);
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
    };
    base?.children.add(node);
    this.nodes.set(node.id, node);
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
      checkpoints: this.nodes.size,
      pagesLive: this.pool.live,
      bytesLive: this.pool.live * PAGE_SIZE + this.leafCount * LEAF_BYTES,
      bytesCold: this.coldBytes,
      coldCheckpoints: this.coldCount,
      leaves: this.leafCount,
      slabs: this.pool.slabCount,
      bytesReserved: this.pool.bytesReserved,
      capBytes: this.capBytes,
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
      children: new Set(), keyframe: true, depth: 0, used: ++this.tick,
    };
    this.nodes.set(node.id, node);
    return node.id;
  }

  // ------------------------------------------------------------------ beyond the contract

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
    return [...this.nodes.keys()];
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
    };
  }

  /** Bytes above the cap (bytesLive + bytesCold - capBytes), or 0. */
  overCap(): number {
    const s = this.stats();
    return Math.max(0, s.bytesLive + s.bytesCold - this.capBytes);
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
    const leafRefs = new Map<Leaf, number>();
    let cold = 0, coldBytes = 0;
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
  private restoreFull(t: Node, mem: Buffer): number {
    const pool = this.pool;
    const leaves = t.leaves!;
    let runPage = 0;        // first page of the pending run
    let runSlot = -1;       // its first slot (0: zeros); -1: none
    let last = -1;          // the run's last slot
    const flush = (endPage: number): void => {
      const off = runPage << PAGE_SHIFT;
      const end = endPage << PAGE_SHIFT;
      if (runSlot === 0) mem.fill(0, off, end);
      else {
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
    const { root, acc } = this.sparse(x);
    x.leaves = this.applyDelta(root, x.pages, acc);
    this.dropCold(x);
  }

  private freezeNode(x: Node): boolean {
    if (x.cold !== null) return true;
    if (x.keyframe || x.parent === null) return false;
    if (this.coldRunAbove(x.parent) + 1 + this.coldRunBelow(x) > this.maxColdRun) return false;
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
    for (const l of xl) this.releaseLeaf(l);
    x.leaves = null;
    this.setCold(x, cold);
    return true;
  }

  /** `c` is cold against `m`, and `m` (cold against its parent) is going: make `c` cold against m's parent. */
  private rebase(c: Node, m: Node): void {
    const cc = c.cold!, mc = m.cold!;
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
    const p = n.parent;
    p?.children.delete(n);
    for (const c of n.children) {
      if (c.cold !== null) {
        if (n.cold !== null) this.rebase(c, n);
        else {
          // n is raw: c becomes raw, built from n's table and its own delta.
          const { acc } = this.sparseOne(c);
          c.leaves = this.applyDelta(n, c.pages, acc);
          this.dropCold(c);
        }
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
