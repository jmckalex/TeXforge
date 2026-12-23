/**
 * Raw DEFLATE (RFC 1951), read for the xlsx reader's ZIP entries (docs/25 §4, stage 9). Pure
 * TypeScript in the manner of zlib's puff.c, so that it runs in the window, a worker or main alike
 * (the package uses no Node).
 *
 * Bounded by construction: the output is preallocated to the size the ZIP's central directory
 * declares, and a stream that would write past it, refer back before its start, use a code the
 * format forbids, end early, or carry a stored block whose length check fails is an error value.
 * Each symbol either writes at least one byte or ends a block; the blocks are counted and the
 * deadline is checked between them, so the time is bounded by the input and the declared size.
 */
import type { Deadline, IoResult } from './data.ts';
import { done, fail } from './data.ts';

const MAXBITS = 15;
const FAST = 9;
const FAST_SIZE = 1 << FAST;

class InflateError extends Error {}

const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
/** The order code length codes are sent in. */
const CLORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** A canonical Huffman code: counts per length, symbols by code, and a table for codes of up to FAST bits. */
interface Huffman {
  count: Uint16Array;
  symbol: Uint16Array;
  /** By the next FAST bits (least significant first): (length << 16) | symbol, or 0 for a longer or unused code. */
  fast: Int32Array;
}

/**
 * The code for `n` code lengths: 0 when complete, > 0 when incomplete (codes left over), < 0 when
 * over-subscribed (then the code is unusable).
 */
function construct(lengths: ArrayLike<number>, n: number): { h: Huffman; left: number } {
  const count = new Uint16Array(MAXBITS + 1);
  for (let s = 0; s < n; s++) count[lengths[s]!]!++;
  const h: Huffman = { count, symbol: new Uint16Array(n), fast: new Int32Array(FAST_SIZE) };
  if (count[0] === n) return { h, left: 0 }; // no codes: complete, but decoding with it fails
  let left = 1;
  for (let len = 1; len <= MAXBITS; len++) {
    left <<= 1;
    left -= count[len]!;
    if (left < 0) return { h, left };
  }
  const offs = new Uint16Array(MAXBITS + 1);
  for (let len = 1; len < MAXBITS; len++) offs[len + 1] = offs[len]! + count[len]!;
  for (let s = 0; s < n; s++) if (lengths[s] !== 0) h.symbol[offs[lengths[s]!]!++] = s;
  // the fast table: each code's bits reversed (DEFLATE sends codes most significant bit first)
  const next = new Uint16Array(MAXBITS + 2);
  let code = 0;
  for (let len = 1; len <= MAXBITS; len++) {
    next[len] = code;
    code = (code + count[len]!) << 1;
  }
  for (let s = 0; s < n; s++) {
    const len = lengths[s]!;
    if (len === 0) continue;
    const c = next[len]!++;
    if (len > FAST) continue;
    let r = 0;
    for (let k = 0; k < len; k++) r |= ((c >> k) & 1) << (len - 1 - k);
    for (let k = r; k < FAST_SIZE; k += 1 << len) h.fast[k] = (len << 16) | s;
  }
  return { h, left };
}

let fixedLen: Huffman | null = null;
let fixedDist: Huffman | null = null;

function fixedCodes(): [Huffman, Huffman] {
  if (!fixedLen || !fixedDist) {
    const l = new Uint8Array(288);
    for (let s = 0; s < 144; s++) l[s] = 8;
    for (let s = 144; s < 256; s++) l[s] = 9;
    for (let s = 256; s < 280; s++) l[s] = 7;
    for (let s = 280; s < 288; s++) l[s] = 8;
    fixedLen = construct(l, 288).h;
    const d = new Uint8Array(30).fill(5);
    fixedDist = construct(d, 30).h;
  }
  return [fixedLen, fixedDist];
}

export interface InflateOptions {
  deadline?: Deadline;
}

/**
 * Inflate raw DEFLATE data to exactly `expected` bytes. More output than that, or less, is an
 * error, as is anything the format forbids. Never throws.
 */
export function inflateRaw(data: Uint8Array, expected: number, o: InflateOptions = {}): IoResult<Uint8Array> {
  if (!Number.isSafeInteger(expected) || expected < 0) return fail('a compressed entry with an impossible size');
  const out = new Uint8Array(expected);
  const len = data.length;
  let pos = 0;
  let bitbuf = 0;
  let bitcnt = 0;
  let op = 0;

  const need = (n: number): void => {
    while (bitcnt < n) {
      if (pos >= len) throw new InflateError('the compressed data ends early');
      bitbuf |= data[pos++]! << bitcnt;
      bitcnt += 8;
    }
  };
  const bits = (n: number): number => {
    need(n);
    const v = bitbuf & ((1 << n) - 1);
    bitbuf >>>= n;
    bitcnt -= n;
    return v;
  };
  const decode = (h: Huffman): number => {
    while (bitcnt < FAST && pos < len) {
      bitbuf |= data[pos++]! << bitcnt;
      bitcnt += 8;
    }
    const e = h.fast[bitbuf & (FAST_SIZE - 1)]!;
    if (e !== 0 && e >>> 16 <= bitcnt) {
      const l = e >>> 16;
      bitbuf >>>= l;
      bitcnt -= l;
      return e & 0xffff;
    }
    // a longer code, bit by bit (puff's decode)
    let code = 0;
    let first = 0;
    let index = 0;
    for (let l = 1; l <= MAXBITS; l++) {
      code |= bits(1);
      const count = h.count[l]!;
      if (code - count < first) return h.symbol[index + (code - first)]!;
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new InflateError('a code the data does not define');
  };
  const codes = (lc: Huffman, dc: Huffman): void => {
    for (;;) {
      const sym = decode(lc);
      if (sym < 256) {
        if (op >= expected) throw new InflateError('more data than the entry declares');
        out[op++] = sym;
      } else if (sym === 256) return;
      else {
        const k = sym - 257;
        if (k >= 29) throw new InflateError('a length code the format forbids');
        const length = LBASE[k]! + bits(LEXT[k]!);
        const ds = decode(dc);
        if (ds >= 30) throw new InflateError('a distance code the format forbids');
        const dist = DBASE[ds]! + bits(DEXT[ds]!);
        if (dist > op) throw new InflateError('a distance back before the start');
        if (op + length > expected) throw new InflateError('more data than the entry declares');
        if (dist >= length) {
          out.copyWithin(op, op - dist, op - dist + length);
          op += length;
        } else for (let k2 = 0; k2 < length; k2++, op++) out[op] = out[op - dist]!;
      }
    }
  };
  const stored = (): void => {
    // to the byte boundary: the partial byte goes, whole bytes in the buffer are read again
    bitbuf = 0;
    pos -= bitcnt >> 3;
    bitcnt = 0;
    if (pos + 4 > len) throw new InflateError('the compressed data ends early');
    const n = data[pos]! | (data[pos + 1]! << 8);
    const nc = data[pos + 2]! | (data[pos + 3]! << 8);
    pos += 4;
    if (n !== (~nc & 0xffff)) throw new InflateError('a stored block whose length check fails');
    if (pos + n > len) throw new InflateError('the compressed data ends early');
    if (op + n > expected) throw new InflateError('more data than the entry declares');
    out.set(data.subarray(pos, pos + n), op);
    pos += n;
    op += n;
  };
  const dynamic = (): void => {
    const nlen = bits(5) + 257;
    const ndist = bits(5) + 1;
    const ncode = bits(4) + 4;
    if (nlen > 286 || ndist > 30) throw new InflateError('a block with too many codes');
    const lengths = new Uint8Array(320);
    for (let k = 0; k < ncode; k++) lengths[CLORDER[k]!] = bits(3);
    const cl = construct(lengths, 19);
    if (cl.left !== 0) throw new InflateError('an incomplete code length code');
    let index = 0;
    lengths.fill(0);
    while (index < nlen + ndist) {
      const sym = decode(cl.h);
      if (sym < 16) lengths[index++] = sym;
      else {
        let value = 0;
        let repeat: number;
        if (sym === 16) {
          if (index === 0) throw new InflateError('a repeat with nothing before it');
          value = lengths[index - 1]!;
          repeat = 3 + bits(2);
        } else if (sym === 17) repeat = 3 + bits(3);
        else repeat = 11 + bits(7);
        if (index + repeat > nlen + ndist) throw new InflateError('code lengths past the codes');
        while (repeat-- > 0) lengths[index++] = value;
      }
    }
    if (lengths[256] === 0) throw new InflateError('a block without an end code');
    const lc = construct(lengths, nlen);
    // an incomplete code is allowed only for a single code of length 1 (puff's rule)
    if (lc.left < 0 || (lc.left > 0 && nlen - lc.h.count[0]! !== 1)) throw new InflateError('a bad literal/length code');
    const dl = lengths.subarray(nlen, nlen + ndist);
    const dc = construct(dl, ndist);
    if (dc.left < 0 || (dc.left > 0 && ndist - dc.h.count[0]! !== 1)) throw new InflateError('a bad distance code');
    codes(lc.h, dc.h);
  };

  try {
    const maxBlocks = 64 + Math.ceil(expected / 4);
    let blocks = 0;
    for (let last = 0; !last; ) {
      if (++blocks > maxBlocks) return fail('compressed data with more blocks than its size allows');
      if ((blocks & 255) === 0 && o.deadline?.over()) return fail('the compressed data took too long to read');
      last = bits(1);
      const type = bits(2);
      if (type === 0) stored();
      else if (type === 1) {
        const [lc, dc] = fixedCodes();
        codes(lc, dc);
      } else if (type === 2) dynamic();
      else return fail('compressed data with a reserved block type');
    }
  } catch (e) {
    return fail(e instanceof InflateError ? e.message : 'compressed data that could not be read');
  }
  if (op !== expected) return fail('less data than the entry declares');
  return done(out);
}
