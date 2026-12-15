/**
 * A small seeded pseudo-random generator (sfc32, seeded through splitmix32).
 *
 * Everything the corpus generates must be the same bytes on every machine, so this uses only
 * 32-bit integer arithmetic. No Math.random, and no transcendental functions (Math.log, Math.exp),
 * whose last bits the language does not pin down.
 */

function splitmix32(state: number): [number, number] {
  state = (state + 0x9e3779b9) | 0;
  let z = state;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  z ^= z >>> 16;
  return [state, z >>> 0];
}

/** Hash a string to 32 bits (FNV-1a), for deriving named sub-streams. */
export function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export class Rng {
  #a: number;
  #b: number;
  #c: number;
  #d: number;

  constructor(seed: number) {
    if (!Number.isInteger(seed)) throw new RangeError(`seed must be an integer, not ${seed}`);
    let s = seed | 0;
    let v: number;
    [s, v] = splitmix32(s);
    this.#a = v;
    [s, v] = splitmix32(s);
    this.#b = v;
    [s, v] = splitmix32(s);
    this.#c = v;
    [s, v] = splitmix32(s);
    this.#d = v;
    for (let i = 0; i < 12; i++) this.next();
  }

  /** A uniformly distributed unsigned 32-bit integer. */
  next(): number {
    const a = this.#a;
    const b = this.#b;
    const c = this.#c;
    const d = this.#d;
    const t = (((a + b) | 0) + d) | 0;
    this.#d = (d + 1) | 0;
    this.#a = b ^ (b >>> 9);
    this.#b = (c + (c << 3)) | 0;
    this.#c = ((c << 21) | (c >>> 11)) + t;
    this.#c |= 0;
    return t >>> 0;
  }

  /** A number in [0, 1). Exact: a 32-bit integer divided by 2^32. */
  float(): number {
    return this.next() / 4294967296;
  }

  /** An integer in [lo, hi], both inclusive. */
  int(lo: number, hi: number): number {
    if (hi < lo) throw new RangeError(`empty range [${lo}, ${hi}]`);
    const span = hi - lo + 1;
    if (span > 4294967296) throw new RangeError('range too large');
    // Rejection sampling, so that every value is equally likely.
    const limit = Math.floor(4294967296 / span) * span;
    let x = this.next();
    while (x >= limit) x = this.next();
    return lo + (x % span);
  }

  /** True with probability p. */
  chance(p: number): boolean {
    return this.float() < p;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new RangeError('pick from an empty list');
    return items[this.int(0, items.length - 1)] as T;
  }

  /** Pick by weight; weights need not sum to anything in particular. Zero weights are skipped. */
  weighted<T>(entries: ReadonlyArray<readonly [T, number]>): T {
    let total = 0;
    for (const [, w] of entries) total += Math.max(0, w);
    if (total <= 0) throw new RangeError('no positive weight');
    let x = this.float() * total;
    for (const [item, w] of entries) {
      if (w <= 0) continue;
      if (x < w) return item;
      x -= w;
    }
    // Rounding: return the last item with a positive weight.
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i] as readonly [T, number];
      if (e[1] > 0) return e[0];
    }
    throw new RangeError('unreachable');
  }

  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const t = items[i] as T;
      items[i] = items[j] as T;
      items[j] = t;
    }
    return items;
  }

  /** An independent stream derived from this one's seed and a label, without consuming this one. */
  static derive(seed: number, label: string): Rng {
    return new Rng((seed ^ hash32(label)) | 0);
  }
}
