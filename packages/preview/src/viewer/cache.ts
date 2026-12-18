/**
 * A least-recently-used cache capped by bytes (docs/08 §3: bitmaps by page, version, scale and
 * tile; the viewer's cap follows the size of its screen, `screenCacheCap`). Pinned entries are
 * never evicted, so the total may exceed the cap while they are: the cap gives way to them. The
 * viewer pins what is on screen or within a screen of it (controller `#protect`). Everything else
 * goes oldest first when the cache trims: when an entry is added, and when the owner calls `trim`.
 * Changing a pin does not trim, so that the owner can set every pin before anything is evicted.
 *
 * No DOM.
 */

interface Entry<T> {
  value: T;
  bytes: number;
  pinned: boolean;
}

const MiB = 1024 * 1024;

/**
 * The viewer's cap, when it is given none: this many screens of bitmaps (the viewport in device
 * pixels, 4 bytes each), within the bounds below. What the viewer draws at a time is the pages on
 * screen, a screen ahead and a page either side (controller `update`), about five screens at fit
 * width; the rest is for going back. A page is drawn again in a few milliseconds (plan.ts), and
 * the cap was 512 MiB: scrolling through a 74-page article at fit width in a 1680 × 1050 window
 * (a page 10.5 MB) filled it, and the window held 950 MB instead of 460–530 MB with a cap of 64 or
 * 128 MiB, which scrolled as smoothly, at 120 frames a second with no page ever blank
 * (handover/app-memory.md).
 */
export const CACHE_SCREENS = 8;
export const CACHE_MIN_BYTES = 64 * MiB;
export const CACHE_MAX_BYTES = 512 * MiB;

export function screenCacheCap(width: number, height: number, dpr: number): number {
  const screen = Math.max(0, width * dpr) * Math.max(0, height * dpr) * 4;
  return Math.round(Math.min(CACHE_MAX_BYTES, Math.max(CACHE_MIN_BYTES, CACHE_SCREENS * screen)));
}

export class ByteCache<K, T> {
  readonly #entries = new Map<K, Entry<T>>(); // Map order is the LRU order: oldest first
  readonly #evict: (key: K, value: T) => void;
  #bytes = 0;
  cap: number;
  /** Bytes evicted over the cache's life, for the tests and the inspector. */
  evicted = 0;

  constructor(cap: number, evict: (key: K, value: T) => void) {
    this.cap = cap;
    this.#evict = evict;
  }

  get bytes(): number {
    return this.#bytes;
  }

  get size(): number {
    return this.#entries.size;
  }

  has(key: K): boolean {
    return this.#entries.has(key);
  }

  /** Adds (or replaces) an entry as the most recently used, then evicts down to the cap. */
  set(key: K, value: T, bytes: number, pinned = false): void {
    const old = this.#entries.get(key);
    if (old) {
      this.#entries.delete(key);
      this.#bytes -= old.bytes;
      if (old.value !== value) this.#evict(key, old.value);
    }
    this.#entries.set(key, { value, bytes, pinned });
    this.#bytes += bytes;
    this.trim();
  }

  get(key: K): T | undefined {
    return this.#entries.get(key)?.value;
  }

  /** Marks an entry as just used. */
  touch(key: K): void {
    const e = this.#entries.get(key);
    if (!e) return;
    this.#entries.delete(key);
    this.#entries.set(key, e);
  }

  /** Pins or unpins an entry (pinning marks it as just used). Does not trim: call `trim` after. */
  pin(key: K, pinned: boolean): void {
    const e = this.#entries.get(key);
    if (!e || e.pinned === pinned) return;
    e.pinned = pinned;
    if (pinned) this.touch(key);
  }

  isPinned(key: K): boolean {
    return this.#entries.get(key)?.pinned ?? false;
  }

  /** Removes an entry without calling the eviction callback (the owner is discarding it itself). */
  delete(key: K): T | undefined {
    const e = this.#entries.get(key);
    if (!e) return undefined;
    this.#entries.delete(key);
    this.#bytes -= e.bytes;
    return e.value;
  }

  /** Evicts unpinned entries, oldest first, until the total is within the cap. Returns the keys evicted. */
  trim(): K[] {
    const out: K[] = [];
    if (this.#bytes <= this.cap) return out;
    for (const [key, e] of this.#entries) {
      if (this.#bytes <= this.cap) break;
      if (e.pinned) continue;
      this.#entries.delete(key);
      this.#bytes -= e.bytes;
      this.evicted += e.bytes;
      out.push(key);
      this.#evict(key, e.value);
    }
    return out;
  }

  keys(): IterableIterator<K> {
    return this.#entries.keys();
  }

  clear(): void {
    for (const [key, e] of this.#entries) this.#evict(key, e.value);
    this.#entries.clear();
    this.#bytes = 0;
  }
}
