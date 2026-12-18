// Slabs: where page contents live (docs/06-checkpoints.md §2).
//
// A slab is a SharedArrayBuffer of 64 MiB (by default) cut into 4 KiB slots. A page is addressed by
// a 32-bit slot number: slab = slot >>> slabShift, offset = (slot & slotMask) << 12. Slot 0 is the
// canonical zero page: it is never handed out, never written and never counted.
//
// Each slot has a reference count (the number of distinct leaves that name it). Each slab's free
// list is kept as a bitmap, and allocation returns the lowest free slot of the lowest slab that has
// one, so pages allocated together stay contiguous (restore and comparison then work on long runs),
// and high slabs drain first and can be given back. A slab that becomes empty is dropped, except
// one spare kept to absorb churn. A freed slot's page stays resident until its slab goes, so
// compaction (`evacuate`) moves the live pages of a sparse slab into free slots of the others and
// drops it; the store rewrites its tables.

export const PAGE_SIZE = 4096;
export const PAGE_SHIFT = 12;
export const DEFAULT_SLAB_BYTES = 64 * 1024 * 1024;

export class Slab {
  readonly index: number;
  readonly sab: SharedArrayBuffer;
  /** A Node Buffer over the slab, for compare and copy with offsets (no subarray allocation). */
  readonly buf: Buffer;
  /** The same bytes as 32-bit words, for XOR. */
  readonly i32: Int32Array;
  /** Reference count per slot. */
  readonly refs: Uint32Array;
  /** Free bitmap: bit set = slot free. */
  readonly free: Uint32Array;
  freeCount: number;
  /** Lowest bitmap word that may hold a free bit. */
  cursor: number;

  constructor(index: number, slots: number) {
    this.index = index;
    this.sab = new SharedArrayBuffer(slots * PAGE_SIZE);
    this.buf = Buffer.from(this.sab);
    this.i32 = new Int32Array(this.sab);
    this.refs = new Uint32Array(slots);
    this.free = new Uint32Array(slots >>> 5).fill(0xffffffff);
    this.freeCount = slots;
    this.cursor = 0;
  }
}

export class SlabPool {
  readonly slotsPerSlab: number;
  readonly slabShift: number;
  readonly slotMask: number;
  readonly slabs: (Slab | undefined)[] = [];
  /** Slots in use, not counting the zero page. */
  live = 0;
  /** A Buffer of zeros at least one leaf (1 MiB) long, for comparisons against the zero page. */
  readonly zeros: Buffer;

  constructor(slabBytes = DEFAULT_SLAB_BYTES) {
    const slots = slabBytes / PAGE_SIZE;
    if (!Number.isInteger(slots) || slots < 32 || (slots & (slots - 1)) !== 0) {
      throw new RangeError(`slab size must be a power of two of at least 128 KiB, not ${slabBytes}`);
    }
    this.slotsPerSlab = slots;
    this.slabShift = Math.log2(slots);
    this.slotMask = slots - 1;
    this.zeros = Buffer.alloc(Math.max(1 << 20, PAGE_SIZE));
    const s0 = this.addSlab(0);
    // Slot 0: the zero page. Reserved for ever.
    s0.free[0] = s0.free[0]! & ~1;
    s0.freeCount--;
  }

  private addSlab(index: number): Slab {
    const s = new Slab(index, this.slotsPerSlab);
    this.slabs[index] = s;
    return s;
  }

  /**
   * A fresh slot with reference count 1. Its contents are unspecified until written. `avoid` names
   * a slab not to take it from (compaction's, which is being emptied).
   */
  alloc(avoid = -1): number {
    let s: Slab | undefined;
    for (let i = 0; i < this.slabs.length; i++) {
      const c = this.slabs[i];
      if (c !== undefined && c.freeCount > 0 && i !== avoid) { s = c; break; }
    }
    if (s === undefined) {
      let i = this.slabs.findIndex((c) => c === undefined);
      if (i < 0) i = this.slabs.length;
      s = this.addSlab(i);
    }
    const free = s.free;
    let w = s.cursor;
    while (free[w] === 0) w++;
    const word = free[w]!;
    const bit = 31 - Math.clz32(word & -word);
    free[w] = word & ~(1 << bit);
    s.cursor = w;
    s.freeCount--;
    const local = (w << 5) | bit;
    s.refs[local] = 1;
    this.live++;
    return (s.index << this.slabShift) | local;
  }

  incRef(slot: number): void {
    if (slot === 0) return;
    const refs = this.slabs[slot >>> this.slabShift]!.refs;
    const local = slot & this.slotMask;
    refs[local] = refs[local]! + 1;
  }

  decRef(slot: number): void {
    if (slot === 0) return;
    const s = this.slabs[slot >>> this.slabShift]!;
    const local = slot & this.slotMask;
    const r = s.refs[local]! - 1;
    s.refs[local] = r;
    if (r !== 0) return;
    const w = local >>> 5;
    s.free[w] = s.free[w]! | (1 << (local & 31));
    if (w < s.cursor) s.cursor = w;
    s.freeCount++;
    this.live--;
    if (s.freeCount === this.slotsPerSlab && s.index !== 0) this.maybeDropSlab(s);
  }

  /** Called when an emptied slab has been dropped (the store: so that the compressor forgets it). */
  onDrop: (() => void) | null = null;

  /** Drop an empty slab unless it is the only empty one. */
  private maybeDropSlab(s: Slab): void {
    for (const c of this.slabs) {
      if (c !== undefined && c !== s && c.index !== 0 && c.freeCount === this.slotsPerSlab) {
        // Another spare exists: drop the higher of the two.
        const drop = c.index > s.index ? c : s;
        this.slabs[drop.index] = undefined;
        while (this.slabs.length > 0 && this.slabs[this.slabs.length - 1] === undefined) this.slabs.length--;
        this.onDrop?.();
        return;
      }
    }
  }

  /** Slots in use in `s` (slab 0's zero page not counted). */
  liveIn(s: Slab): number {
    return this.slotsPerSlab - s.freeCount - (s.index === 0 ? 1 : 0);
  }

  /**
   * Compaction (docs/06 §2): the slab that is cheapest to empty, if one can be. A slot freed in a
   * slab stays resident (its page was written), so memory comes back only when a whole slab is
   * dropped. An empty slab (the spare) goes first, as it is; otherwise the slab with the fewest
   * live pages (the highest of equals), if the free slots of the other slabs that are in use can
   * take them. Slab 0 (the zero page) never goes.
   */
  compactionCandidate(): Slab | null {
    let best: Slab | null = null;
    let free = 0;
    for (const s of this.slabs) {
      if (s === undefined || s.index === 0) continue;
      if (best === null || this.liveIn(s) <= this.liveIn(best)) best = s;
    }
    if (best === null) return null;
    const live = this.liveIn(best);
    if (live === 0) return best;
    for (const s of this.slabs) if (s !== undefined && s !== best && this.liveIn(s) > 0) free += s.freeCount;
    return free >= live ? best : null;
  }

  /**
   * Move every live slot of `s` into free slots of the other slabs, content and reference count,
   * and drop `s`. Returns, for each local slot of `s`, its new slot number (0 where it was free).
   * The caller rewrites every table that names the moved slots, before anything else reads them.
   */
  evacuate(s: Slab): Uint32Array {
    if (s.index === 0) throw new Error('evacuate: slab 0 holds the zero page');
    const map = new Uint32Array(this.slotsPerSlab);
    for (let w = 0; w < s.free.length; w++) {
      let used = ~s.free[w]! >>> 0;
      while (used !== 0) {
        const bit = 31 - Math.clz32(used & -used);
        used &= ~(1 << bit);
        const local = (w << 5) | bit;
        const ns = this.alloc(s.index);
        const d = this.slab(ns);
        s.buf.copy(d.buf, this.offset(ns), local << PAGE_SHIFT, (local + 1) << PAGE_SHIFT);
        d.refs[ns & this.slotMask] = s.refs[local]!;
        this.live--;                              // alloc() counted the new one
        map[local] = ns;
      }
    }
    this.slabs[s.index] = undefined;
    while (this.slabs.length > 0 && this.slabs[this.slabs.length - 1] === undefined) this.slabs.length--;
    return map;
  }

  refCount(slot: number): number {
    if (slot === 0) return Infinity;
    return this.slabs[slot >>> this.slabShift]!.refs[slot & this.slotMask]!;
  }

  slab(slot: number): Slab {
    return this.slabs[slot >>> this.slabShift]!;
  }

  offset(slot: number): number {
    return (slot & this.slotMask) << PAGE_SHIFT;
  }

  /** True if `next` follows `slot` in the same slab, so the two pages can be copied as one run. */
  adjacent(slot: number, next: number): boolean {
    return next === slot + 1 && (next & this.slotMask) !== 0;
  }

  get slabCount(): number {
    let n = 0;
    for (const s of this.slabs) if (s !== undefined) n++;
    return n;
  }

  get bytesReserved(): number {
    return this.slabCount * this.slotsPerSlab * PAGE_SIZE;
  }

  /** Every slot's free bit agrees with its reference count. Throws otherwise. For tests. */
  audit(expected: Map<number, number>): void {
    let live = 0;
    for (const s of this.slabs) {
      if (s === undefined) continue;
      let free = 0;
      for (let local = 0; local < this.slotsPerSlab; local++) {
        const slot = (s.index << this.slabShift) | local;
        const isFree = (s.free[local >>> 5]! & (1 << (local & 31))) !== 0;
        if (slot === 0) {
          if (isFree) throw new Error('audit: the zero page is on a free list');
          continue;
        }
        const want = expected.get(slot) ?? 0;
        const have = isFree ? 0 : s.refs[local]!;
        if (want !== have) throw new Error(`audit: slot ${slot} has ${have} references, expected ${want}`);
        if (isFree) free++;
        else live++;
      }
      // (slab 0's zero page is neither free nor live; its freeCount already excludes it)
      if (free !== s.freeCount) throw new Error(`audit: slab ${s.index} free count ${s.freeCount}, bitmap says ${free}`);
      for (let w = 0; w < s.cursor; w++) if (s.free[w] !== 0) throw new Error(`audit: slab ${s.index} cursor ${s.cursor} skips a free slot`);
    }
    for (const slot of expected.keys()) {
      const s = this.slabs[slot >>> this.slabShift];
      if (s === undefined) throw new Error(`audit: slot ${slot} referenced but its slab is gone`);
    }
    if (live !== this.live) throw new Error(`audit: ${live} live slots, counter says ${this.live}`);
  }
}
