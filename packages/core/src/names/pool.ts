/**
 * TeX's string pool read from an instance's memory (pdfTeX and XeTeX; LuaTeX lists its names
 * itself, `tex.hashtokens()`). Every name of two or more characters in TeX's hash is a pool
 * string (tex.web §259, `id_lookup` makes one), so the pool's strings are a superset of the names
 * defined; the probe then asks the engine which of them are defined (names/job.ts). Nothing in the
 * engine build says where the pool is: it is found here, in an instance restored from a
 * checkpoint, from three fresh names the probe has just entered into the hash (by injecting them):
 * their strings are the last three of the pool, next to each other, and their entries are the
 * last three of `str_start`, with these exact lengths.
 *
 *   pdfTeX: `str_pool` is bytes, `str_start[s]` the offset of string s (0 to 255 are the single
 *           characters), and pool string 258 is "buffer size" (engines/patches/pdftex/0018).
 *   XeTeX:  `str_pool` is UTF-16, `str_start[s - 65536]` the offset in code units of string s
 *           (strings below 65536 are single characters and not in the pool), and string 65538 is
 *           "buffer size" (engines/patches/xetex/0018).
 *
 * A match is accepted only when `str_start` read back from it reaches 0 at its start, is
 * monotonic all the way, and string 258 (65538) read through it is "buffer size": a run of three
 * strings of the same lengths elsewhere in the pool (expl3's `\tex_…:D` names have such runs)
 * fails that test.
 */

export interface PoolLayout {
  /** Byte address of `str_start[0]`. */
  start: number;
  /** Byte address of `str_pool[0]`. */
  base: number;
  /** Bytes per pool character: 1 (pdfTeX) or 2 (XeTeX). */
  unit: 1 | 2;
}

/** Names the probe enters to find the pool; their lengths make an unlikely run. */
export const POOL_PROBES = ['tfpoolQzJxWw', 'tfpoolQzJxWwKv', 'tfpoolQzJxWwKvTqYyPh'] as const;

const KNOWN = 'buffer size';

function encode(s: string, unit: 1 | 2): Uint8Array {
  if (unit === 1) return new TextEncoder().encode(s);
  const u = new Uint16Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return new Uint8Array(u.buffer);
}

/** Index in `str_start` of "buffer size", by engine. */
function knownIndex(unit: 1 | 2): number {
  return unit === 1 ? 258 : 2;
}

/**
 * Whether `layout` holds in `mem` with the probes at the end: returns the index of the first probe
 * in `str_start` (the number of strings before them), or -1.
 */
function check(mem: Uint8Array, i32: Int32Array, layout: PoolLayout, k: number): number {
  const { base, unit } = layout;
  const s0 = layout.start >> 2;
  if (k <= s0 + knownIndex(unit)) return -1;
  if (i32[s0] !== 0) return -1;
  // monotonic from the start to the probes (cheap enough: tens of thousands of entries)
  for (let j = s0; j < k; j++) if (i32[j + 1]! < i32[j]!) return -1;
  const a = i32[s0 + knownIndex(unit)]!;
  const b = i32[s0 + knownIndex(unit) + 1]!;
  if (decode(mem, base + a * unit, base + b * unit, unit) !== KNOWN) return -1;
  return k - s0;
}

function decode(mem: Uint8Array, from: number, to: number, unit: 1 | 2): string {
  if (from < 0 || to > mem.length || to < from) return '';
  const bytes = mem.subarray(from, to);
  if (unit === 2) {
    let s = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode(bytes[i]! | (bytes[i + 1]! << 8));
    return s;
  }
  return latin1.decode(bytes);
}

const latin1 = new TextDecoder('latin1');

/**
 * The search for the pool in `mem`, whose last three strings are `POOL_PROBES`, in steps (the
 * whole of memory is read when no hint holds: tens of milliseconds). `hint`: a layout found
 * before (the arrays are allocated when the format is loaded, so the same build and format put
 * them at the same place), tried first. A result is the layout and the number of strings before
 * the probes.
 */
export class PoolSearch {
  readonly #mem: Uint8Array;
  readonly #i32: Int32Array;
  readonly #unit: 1 | 2;
  readonly #hits: number[] = [];
  readonly #lens: [number, number, number];
  #k = 0;
  result: { layout: PoolLayout; count: number } | null = null;
  done = false;

  /** Word ranges searched: the checkpoint's runs of pages that are not zeros, each with a page after it. */
  readonly #runs: Array<[number, number]>;
  #run = 0;

  /**
   * `runs`: the byte ranges of memory that are not zeros (`store.nonzeroRuns`); the search reads
   * nothing else (a page of a fresh instance read is a page made resident), but the page after
   * each, where the probe names may have gone. Without them, the whole of memory.
   */
  constructor(mem: Uint8Array, unit: 1 | 2, hint?: PoolLayout | null, runs?: ReadonlyArray<readonly [number, number]>) {
    this.#mem = mem;
    this.#unit = unit;
    this.#i32 = new Int32Array(mem.buffer, mem.byteOffset, mem.byteLength >> 2);
    const l = POOL_PROBES.map((p) => p.length);
    this.#lens = [l[0]!, l[0]! + l[1]!, l[0]! + l[1]! + l[2]!];
    const ranges: Array<[number, number]> = [];
    for (const [a, b] of runs ?? [[0, mem.byteLength]]) {
      const end = Math.min(mem.byteLength, b + 4096);
      const last = ranges[ranges.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], end);
      else ranges.push([a, end]);
    }
    this.#runs = ranges.map(([a, b]) => [a >> 2, b >> 2]);
    this.#k = this.#runs[0]?.[0] ?? 0;
    const joined = Buffer.from(encode(POOL_PROBES.join(''), unit));
    const buf = Buffer.from(mem.buffer, mem.byteOffset, mem.byteLength);
    for (const [a, b] of ranges) {
      const part = buf.subarray(a, b);
      for (let i = part.indexOf(joined); i >= 0 && this.#hits.length < 16; i = part.indexOf(joined, i + 1)) this.#hits.push(a + i);
    }
    if (this.#hits.length === 0) {
      this.done = true;
      return;
    }
    if (hint && hint.unit === unit) this.#tryHint(hint);
  }

  #matchAt(k: number, base: number): { layout: PoolLayout; count: number } | null {
    const i32 = this.#i32;
    // back to the first entry that is 0: str_start of the first string
    let j = k;
    while (j > 0 && i32[j]! > 0 && i32[j - 1]! <= i32[j]! && i32[j - 1]! >= 0) j--;
    // the first strings may be empty (more entries 0): a few steps back, no further
    for (let z = 0; z < 4 && j >= 0 && i32[j] === 0; z++, j--) {
      const layout: PoolLayout = { start: j * 4, base, unit: this.#unit };
      const count = check(this.#mem, i32, layout, k);
      if (count >= 0) return { layout, count };
    }
    return null;
  }

  #tryHint(hint: PoolLayout): void {
    const i32 = this.#i32;
    const [la, lb, lc] = this.#lens;
    // the probes' entries are where the monotonic run from the hint's start ends
    const v0 = (this.#hits[0]! - hint.base) / this.#unit;
    const s0 = hint.start >> 2;
    let k = s0;
    // (only the first entry is 0: a wrong hint over pages of zeros stops at once, reading no further)
    while (k < i32.length - 3 && (k === s0 || i32[k]! > 0) && i32[k]! < v0 && i32[k + 1]! >= i32[k]!) k++;
    if (i32[k] === v0 && i32[k + 1] === v0 + la && i32[k + 2] === v0 + lb && i32[k + 3] === v0 + lc) {
      const r = this.#matchAt(k, hint.base);
      if (r && r.layout.start === hint.start) {
        this.result = r;
        this.done = true;
      }
    }
  }

  /** Search on until `deadline` (performance.now()); true when done (`result` may still be null). */
  step(deadline: number): boolean {
    const i32 = this.#i32;
    const [la, lb, lc] = this.#lens;
    const unit = this.#unit;
    while (!this.done) {
      const run = this.#runs[this.#run];
      if (!run) {
        this.done = true;
        break;
      }
      const end = Math.min(run[1], i32.length - 3);
      const stop = Math.min(end, this.#k + (1 << 20));
      for (let k = this.#k; k < stop; k++) {
        const v = i32[k]!;
        if (i32[k + 1] !== v + la || i32[k + 2] !== v + lb || i32[k + 3] !== v + lc) continue;
        for (const h of this.#hits) {
          const base = h - v * unit;
          if (base < 0) continue;
          const r = this.#matchAt(k, base);
          if (r) {
            this.result = r;
            this.done = true;
            return true;
          }
        }
      }
      this.#k = stop;
      if (stop >= end) {
        this.#run++;
        this.#k = this.#runs[this.#run]?.[0] ?? 0;
      }
      if (!this.done && performance.now() >= deadline) return false;
    }
    return true;
  }
}

/** The whole search at once (tests). */
export function findPool(mem: Uint8Array, unit: 1 | 2, hint?: PoolLayout | null, runs?: ReadonlyArray<readonly [number, number]>): { layout: PoolLayout; count: number } | null {
  const s = new PoolSearch(mem, unit, hint, runs);
  s.step(Infinity);
  return s.result;
}

/** The pool's strings before the probes, in order (index 0 is string 0, or 65536 in XeTeX). */
export function poolStrings(mem: Uint8Array, layout: PoolLayout, count: number): string[] {
  const i32 = new Int32Array(mem.buffer, mem.byteOffset, mem.byteLength >> 2);
  const s0 = layout.start >> 2;
  const out: string[] = new Array(count);
  for (let s = 0; s < count; s++) out[s] = decode(mem, layout.base + i32[s0 + s]! * layout.unit, layout.base + i32[s0 + s + 1]! * layout.unit, layout.unit);
  return out;
}
