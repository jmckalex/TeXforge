// Raw DEFLATE (src/io/inflate.ts) against node:zlib: whatever zlib compresses, at every level and
// strategy, inflates back byte for byte; damaged data gives an error value, never an exception, and
// never more bytes than declared.
import zlib from 'node:zlib';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { inflateRaw } from '../../src/io/inflate.ts';

const deflate = (data: Uint8Array, o: zlib.ZlibOptions = {}): Uint8Array => new Uint8Array(zlib.deflateRawSync(data, o));
const enc = new TextEncoder();

/** Bits written least significant first, as DEFLATE packs them; codes are written most significant bit first by `code`. */
class Bits {
  bytes: number[] = [];
  acc = 0;
  n = 0;
  put(v: number, n: number): this {
    for (let k = 0; k < n; k++) {
      this.acc |= ((v >> k) & 1) << this.n;
      if (++this.n === 8) {
        this.bytes.push(this.acc);
        this.acc = 0;
        this.n = 0;
      }
    }
    return this;
  }
  code(c: number, n: number): this {
    for (let k = n - 1; k >= 0; k--) this.put((c >> k) & 1, 1);
    return this;
  }
  done(): Uint8Array {
    return Uint8Array.from(this.n ? [...this.bytes, this.acc] : this.bytes);
  }
}

/** Text with repeats, so that matches of every length and distance turn up. */
const texty = fc.array(fc.oneof(fc.constantFrom('<c r="A1"><v>', '</v></c>', 'a', 'ab', ' ', '\n', 'xyzzy'), fc.string({ maxLength: 20 })), { maxLength: 400 }).map((a) => enc.encode(a.join('')));

describe('inflateRaw', () => {
  it('inflates what zlib deflates, at every level', () => {
    fc.assert(
      fc.property(fc.oneof(fc.uint8Array({ maxLength: 4000 }), texty), fc.integer({ min: 0, max: 9 }), (data, level) => {
        const r = inflateRaw(deflate(data, { level }), data.length);
        expect(r.ok && Buffer.from(r.value).equals(Buffer.from(data))).toBe(true);
      }),
      { numRuns: 400 },
    );
  });

  it('inflates fixed-code, Huffman-only and run-length blocks', () => {
    const { Z_FIXED, Z_HUFFMAN_ONLY, Z_RLE, Z_FILTERED } = zlib.constants;
    fc.assert(
      fc.property(texty, fc.constantFrom(Z_FIXED, Z_HUFFMAN_ONLY, Z_RLE, Z_FILTERED), (data, strategy) => {
        const r = inflateRaw(deflate(data, { strategy }), data.length);
        expect(r.ok && Buffer.from(r.value).equals(Buffer.from(data))).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it('inflates long matches and big inputs quickly', () => {
    let s = '';
    for (let i = 0; i < 50_000; i++) s += `<row r="${i}"><c r="A${i}"><v>${i % 97}</v></c></row>`;
    const data = enc.encode(s);
    const t0 = performance.now();
    const r = inflateRaw(deflate(data), data.length);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(r.ok && Buffer.from(r.value).equals(Buffer.from(data))).toBe(true);
    const zeros = new Uint8Array(3_000_000);
    const z = inflateRaw(deflate(zeros, { level: 9 }), zeros.length);
    expect(z.ok && z.value.every((b) => b === 0)).toBe(true);
  });

  it('inflates nothing to nothing', () => {
    const r = inflateRaw(deflate(new Uint8Array(0)), 0);
    expect(r.ok && r.value.length).toBe(0);
  });

  it('refuses more or less than the declared size', () => {
    const data = enc.encode('hello hello hello hello');
    const c = deflate(data);
    expect(inflateRaw(c, data.length - 1)).toEqual({ ok: false, why: 'more data than the entry declares' });
    expect(inflateRaw(c, data.length + 1)).toEqual({ ok: false, why: 'less data than the entry declares' });
    expect(inflateRaw(c, -1).ok).toBe(false);
    expect(inflateRaw(c, 1.5).ok).toBe(false);
  });

  it('refuses what the format forbids', () => {
    // a reserved block type (3)
    expect(inflateRaw(new Bits().put(1, 1).put(3, 2).done(), 10)).toEqual({ ok: false, why: 'compressed data with a reserved block type' });
    // a stored block whose length check fails
    expect(inflateRaw(Uint8Array.from([0x01, 0x05, 0x00, 0x00, 0x00, 1, 2, 3, 4, 5]), 5)).toEqual({ ok: false, why: 'a stored block whose length check fails' });
    // a fixed block whose first symbol is a match: back before the start
    const back = new Bits().put(1, 1).put(1, 2).code(1, 7).code(0, 5).code(0, 7).done();
    expect(inflateRaw(back, 3)).toEqual({ ok: false, why: 'a distance back before the start' });
    // a length symbol the format forbids (286, an 8-bit code 11000110)
    const bad = new Bits().put(1, 1).put(1, 2).code(0x30 + 0, 8).code(0b11000110, 8).done();
    expect(inflateRaw(bad, 2).ok).toBe(false);
    // a dynamic block with an over-subscribed code length code: every one of 19 lengths 1
    const over = new Bits().put(1, 1).put(2, 2).put(0, 5).put(0, 5).put(15, 4);
    for (let k = 0; k < 19; k++) over.put(1, 3);
    expect(inflateRaw(over.done(), 10)).toEqual({ ok: false, why: 'an incomplete code length code' });
    // a stored block running past the data
    expect(inflateRaw(Uint8Array.from([0x01, 0x05, 0x00, 0xfa, 0xff, 1, 2]), 5)).toEqual({ ok: false, why: 'the compressed data ends early' });
  });

  it('gives an error, never an exception, for truncated or damaged data', () => {
    const data = enc.encode('The quick brown fox jumps over the lazy dog. '.repeat(40));
    const c = deflate(data);
    for (let n = 0; n < c.length - 1; n++) {
      const r = inflateRaw(c.subarray(0, n), data.length);
      expect(r.ok, `truncated to ${n}`).toBe(false);
    }
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.nat(), fc.integer({ min: 0, max: 255 })), { minLength: 1, maxLength: 8 }), fc.nat({ max: 20_000 }), (flips, expected) => {
        const d = c.slice();
        for (const [at, v] of flips) d[at % d.length] = v;
        const r = inflateRaw(d, expected);
        if (r.ok) expect(r.value.length).toBe(expected);
        else expect(typeof r.why).toBe('string');
      }),
      { numRuns: 2000 },
    );
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 2000 }), fc.nat({ max: 100_000 }), (junk, expected) => {
        const r = inflateRaw(junk, expected);
        if (r.ok) expect(r.value.length).toBe(expected);
      }),
      { numRuns: 2000 },
    );
  });
});
