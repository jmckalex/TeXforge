/**
 * A least-recently-used cache capped by bytes (docs/08 §3: bitmaps by page, version, scale and
 * tile, default cap 512 MiB). Entries in use on screen are pinned and never evicted, so the total
 * may exceed the cap while they are (a page at a very large zoom); everything else goes oldest
 * first as soon as the total is over.
 *
 * No DOM.
 */

interface Entry<T> {
  value: T;
  bytes: number;
  pinned: boolean;
}

export const DEFAULT_CACHE_BYTES = 512 * 1024 * 1024;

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

  pin(key: K, pinned: boolean): void {
    const e = this.#entries.get(key);
    if (!e || e.pinned === pinned) return;
    e.pinned = pinned;
    if (pinned) this.touch(key);
    else this.trim();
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
