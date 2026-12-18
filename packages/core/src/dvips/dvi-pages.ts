/**
 * A DVI file as it arrives, page by page, for dvips's page mode. From mp-tikz-wasm's
 * src/ts/dvi-pages.ts (LGPL-3.0-or-later), the same algorithm and API, typed for this repository.
 *
 * TeX writes its DVI one page at a time (preamble, then each page from bop to eop with the fnt_defs
 * it needs inline) and the postamble only at the end. A live preview wants each page the moment TeX
 * ships it. DviPages takes the bytes as they come and gives, for any complete page N, a
 * self-contained DVI file from which the unchanged dvips (`-p =N -l =N`) writes page N alone:
 *
 *   preamble, then pages 1..N-1 as skeletons, then page N whole, then a postamble.
 *
 * dvips reads the pages it does not print too, for what carries over to later pages: header= and
 * literal (!) headers, papersize and landscape specials, background and colour-stack specials, and
 * font definitions (dvipsk's prescan.c, skippage.c). Nothing else in a skipped page matters to it,
 * so a skeleton keeps exactly those parts, in order: every special and every fnt_def, between a bop
 * (with its \count registers) and an eop.
 *
 * State is explicit: `state` (the preamble and every complete page as a skeleton: itself a valid
 * DVI prefix) is all a later page needs. A host that keeps it with a checkpoint, or converts pages
 * out of order after an edit, gets the same bytes for the same input; `truncate(k)` drops pages k
 * and on. dvips never reads a postamble (it scans forward from the preamble; only -r follows the
 * bop back-pointers), but the one written here is valid: l and u (the tallest and widest page) are
 * 0, since only TeX knows them.
 */

const BOP = 139;
const EOP = 140;
const PUSH = 141;
const POP = 142;
const PRE = 247;
const POST = 248;
const POST_POST = 249;

/** One complete page: its bytes from the end of the previous page (nops, fnt_defs or specials between pages included) to its eop. */
interface Page {
  /** The page's bytes, lead-in included. */
  full: Uint8Array;
  /** Offset of the bop within `full`. */
  bop: number;
  /** The skeleton: the lead-in's specials and fnt_defs, the bop, the page's specials and fnt_defs, the eop. */
  skeleton: Uint8Array;
  /** Offset of the bop within `skeleton`. */
  skeletonBop: number;
  /** \count0 .. \count9. */
  counts: number[];
  /** The deepest push nesting on the page. */
  depth: number;
  /** The fnt_def commands met on the page (lead-in included), the first definition of each font number. */
  fontDefs: Map<number, Uint8Array>;
}

export class DviError extends Error {}

/** Bytes of the DVI command at `at` in `b`, or -1 if `b` ends before the command does. Throws on an opcode no DVI file has. */
export function commandLength(b: Uint8Array, at: number): number {
  const n = b.length - at;
  if (n < 1) return -1;
  const op = b[at]!;
  const need = (k: number) => (n >= k ? k : -1);
  const u = (off: number, k: number) => {
    let v = 0;
    for (let i = 0; i < k; i++) v = v * 256 + b[at + off + i]!;
    return v;
  };
  if (op <= 127) return 1;
  if (op <= 131) return need(1 + (op - 127)); // set1..set4
  if (op === 132 || op === 137) return need(9); // set_rule, put_rule
  if (op <= 136) return need(1 + (op - 132)); // put1..put4
  if (op === 138) return 1; // nop
  if (op === BOP) return need(45);
  if (op === EOP || op === PUSH || op === POP) return 1;
  if (op >= 143 && op <= 146) return need(1 + (op - 142)); // right1..right4
  if (op >= 147 && op <= 151) return need(1 + (op - 147)); // w0, w1..w4
  if (op >= 152 && op <= 156) return need(1 + (op - 152)); // x0, x1..x4
  if (op >= 157 && op <= 160) return need(1 + (op - 156)); // down1..down4
  if (op >= 161 && op <= 165) return need(1 + (op - 161)); // y0, y1..y4
  if (op >= 166 && op <= 170) return need(1 + (op - 166)); // z0, z1..z4
  if (op >= 171 && op <= 234) return 1; // fnt_num_0..63
  if (op >= 235 && op <= 238) return need(1 + (op - 234)); // fnt1..fnt4
  if (op >= 239 && op <= 242) {
    // xxx1..xxx4
    const k = op - 238;
    if (n < 1 + k) return -1;
    return need(1 + k + u(1, k));
  }
  if (op >= 243 && op <= 246) {
    // fnt_def1..fnt_def4
    const k = op - 242;
    if (n < 1 + k + 14) return -1;
    const a = b[at + 1 + k + 12]!;
    const l = b[at + 1 + k + 13]!;
    return need(1 + k + 14 + a + l);
  }
  if (op === 255) return need(2); // pTeX's dir, as dvips reads it
  throw new DviError(`DVI: unexpected command ${op} at byte ${at}`);
}

function cat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const be32 = (v: number) => new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);

/** A copy of a page's bytes with its bop's back-pointer set to `prev` (-1 for the first page). */
function withBackPointer(bytes: Uint8Array, bop: number, prev: number): Uint8Array {
  const out = bytes.slice();
  out.set(be32(prev >>> 0), bop + 41);
  return out;
}

export class DviPages {
  #buf = new Uint8Array(0);
  /** Parse position in #buf. */
  #pos = 0;
  #pre: Uint8Array | null = null;
  #pages: Page[] = [];
  /** The postamble has begun. */
  #ended = false;

  /** Start from bytes already received (the whole of a DVI file so far, or a `state`). */
  constructor(bytes?: Uint8Array) {
    if (bytes) this.push(bytes);
  }

  /** Add the next bytes of the DVI file; returns how many pages are complete. Bytes after the postamble begins are ignored. */
  push(bytes: Uint8Array): number {
    if (this.#ended || !bytes.length) return this.#pages.length;
    const rest = this.#buf.subarray(this.#pos);
    const b = new Uint8Array(rest.length + bytes.length);
    b.set(rest);
    b.set(bytes, rest.length);
    this.#buf = b;
    this.#pos = 0;
    this.#parse();
    return this.#pages.length;
  }

  /** Complete pages so far. */
  get pageCount(): number {
    return this.#pages.length;
  }

  /** Whether the postamble has begun: no more pages will come. */
  get complete(): boolean {
    return this.#ended;
  }

  /** The preamble (pre ... k bytes of comment), once it has arrived. */
  get preamble(): Uint8Array | null {
    return this.#pre;
  }

  /** Page n's bytes (1-based) as they stand in the DVI file: from the end of page n-1 to page n's eop. */
  pageBytes(n: number): Uint8Array {
    return this.#page(n).full.slice();
  }

  /** \count0..\count9 of page n (1-based). */
  counts(n: number): number[] {
    return this.#page(n).counts.slice();
  }

  /**
   * Page n's skeleton (1-based), as `pageDvi` gives it for a page before the one asked for, its
   * bop's back-pointer as it stands in the file: the lead-in's specials and fnt_defs, the bop, the
   * page's specials and fnt_defs, the eop. Not a copy: do not change it. (TeXforge's addition, for
   * the key a page's PDF is kept under: conductor/dvi-delivery.ts `DviFeed.key`.)
   */
  skeleton(n: number): { bytes: Uint8Array; bop: number } {
    const p = this.#page(n);
    return { bytes: p.skeleton, bop: p.skeletonBop };
  }

  /**
   * What a later page needs, and no more: the preamble and every complete page as a skeleton, as
   * one DVI prefix. `new DviPages(state)` continues from it; push the next pages' bytes after it.
   */
  get state(): Uint8Array {
    if (!this.#pre) return new Uint8Array(0);
    const parts: Uint8Array[] = [this.#pre];
    let off = this.#pre.length;
    let prev = -1;
    for (const p of this.#pages) {
      parts.push(withBackPointer(p.skeleton, p.skeletonBop, prev));
      prev = off + p.skeletonBop;
      off += p.skeleton.length;
    }
    return cat(parts);
  }

  /** Forget pages n and later (1-based), and any partial page after them: TeX is about to write page n again. */
  truncate(n: number): void {
    if (n < 1) n = 1;
    this.#pages.length = Math.min(this.#pages.length, n - 1);
    this.#buf = new Uint8Array(0);
    this.#pos = 0;
    this.#ended = false;
  }

  /**
   * A DVI file for page n alone (1-based): the preamble, pages 1..n-1 as skeletons (or whole, with
   * `{ whole: true }`), page n whole, and a postamble naming every font defined so far. Give it to
   * dvips with `-p =n -l =n`.
   */
  pageDvi(n: number, o: { whole?: boolean } = {}): Uint8Array {
    const pre = this.#pre;
    if (!pre) throw new DviError('DVI: no preamble yet');
    const target = this.#page(n);
    const parts: Uint8Array[] = [pre];
    let off = pre.length;
    let prev = -1;
    let depth = target.depth;
    const fonts = new Map<number, Uint8Array>();
    for (let i = 0; i < n; i++) {
      const p = this.#pages[i]!;
      const whole = i === n - 1 || o.whole;
      const bytes = whole ? p.full : p.skeleton;
      const bop = whole ? p.bop : p.skeletonBop;
      parts.push(withBackPointer(bytes, bop, prev));
      prev = off + bop;
      off += bytes.length;
      for (const [k, v] of p.fontDefs) if (!fonts.has(k)) fonts.set(k, v);
      if (o.whole) depth = Math.max(depth, p.depth);
    }
    const post: Uint8Array[] = [
      new Uint8Array([POST]),
      be32(prev >>> 0),
      pre.subarray(2, 14), // num, den, mag, as in the preamble
      be32(0), // l, u: only TeX knows them
      be32(0),
      new Uint8Array([(depth >> 8) & 255, depth & 255, (n >> 8) & 255, n & 255]),
      ...[...fonts.keys()].sort((a, b) => a - b).map((k) => fonts.get(k)!),
    ];
    const postAt = off;
    const tail = [new Uint8Array([POST_POST]), be32(postAt), new Uint8Array([pre[1]!])];
    let len = off;
    for (const p of post) len += p.length;
    for (const t of tail) len += t.length;
    const pad = 4 + ((4 - ((len + 4) % 4)) % 4); // 4 to 7 bytes of 223, to a multiple of 4
    return cat([...parts, ...post, ...tail, new Uint8Array(pad).fill(223)]);
  }

  #page(n: number): Page {
    if (!Number.isInteger(n) || n < 1 || n > this.#pages.length) throw new DviError(`DVI: no complete page ${n} (${this.#pages.length} so far)`);
    return this.#pages[n - 1]!;
  }

  #parse(): void {
    const b = this.#buf;
    if (!this.#pre) {
      if (b.length < 15) return;
      if (b[0] !== PRE) throw new DviError('DVI: the file does not start with a preamble');
      const len = 15 + b[14]!;
      if (b.length < len) return;
      this.#pre = b.slice(0, len);
      this.#pos = len;
    }
    // one page at a time, from the end of the last one: lead-in, bop, ..., eop
    for (;;) {
      const start = this.#pos;
      let at = start;
      let bop = -1;
      let depth = 0;
      let maxDepth = 0;
      /** [from, to) ranges of the skeleton, in order. */
      const keep: Array<[number, number]> = [];
      const fontDefs = new Map<number, Uint8Array>();
      let done = false;
      for (;;) {
        if (at >= b.length) return; // the page is not complete yet
        const op = b[at]!;
        if (bop < 0 && op === POST) {
          this.#ended = true;
          this.#pos = at;
          return;
        }
        if (bop < 0 && op !== BOP && op !== 138 && !(op >= 239 && op <= 246)) throw new DviError(`DVI: expected bop, found command ${op} at byte ${at}`);
        if (bop >= 0 && (op === BOP || op === PRE || op === POST || op === POST_POST)) throw new DviError(`DVI: unexpected command ${op} inside a page, at byte ${at}`);
        const len = commandLength(b, at);
        if (len < 0) return;
        if (op === BOP) {
          bop = at - start;
          keep.push([at, at + len]);
        } else if (op === EOP) {
          keep.push([at, at + len]);
          at += len;
          done = true;
        } else if (op >= 239 && op <= 242) keep.push([at, at + len]);
        else if (op >= 243 && op <= 246) {
          keep.push([at, at + len]);
          const k = op - 242;
          let num = 0;
          for (let i = 0; i < k; i++) num = num * 256 + b[at + 1 + i]!;
          if (!fontDefs.has(num)) fontDefs.set(num, b.slice(at, at + len));
        } else if (op === PUSH) maxDepth = Math.max(maxDepth, ++depth);
        else if (op === POP) depth--;
        if (done) break;
        at += len;
      }
      const full = b.slice(start, at);
      const skeleton = cat(keep.map(([f, t]) => b.subarray(f, t)));
      let skeletonBop = 0;
      for (const [f, t] of keep) {
        if (b[f] === BOP && f - start === bop) break;
        skeletonBop += t - f;
      }
      const counts: number[] = [];
      const dv = new DataView(full.buffer, full.byteOffset, full.byteLength);
      for (let i = 0; i < 10; i++) counts.push(dv.getInt32(bop + 1 + 4 * i));
      this.#pages.push({ full, bop, skeleton, skeletonBop, counts, depth: maxDepth, fontDefs });
      this.#pos = at;
    }
  }
}
