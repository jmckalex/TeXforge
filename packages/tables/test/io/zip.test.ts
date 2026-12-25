// The bounded ZIP reader (src/io/zip.ts): archives written by the fixture script's own writer are
// read back; every refusal of the security note is tried; CRC-32 agrees with zlib's.
import zlib from 'node:zlib';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { crc32, openZip } from '../../src/io/zip.ts';
import type { ZipArchive } from '../../src/io/zip.ts';
import { buildZip } from '../fixtures/make-xlsx.ts';
import type { ZipItem } from '../fixtures/make-xlsx.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();
const open = (b: Uint8Array, limits = {}): ZipArchive => {
  const r = openZip(b, { limits });
  if (!r.ok) throw new Error(r.why);
  return r.value;
};
const why = (b: Uint8Array, limits = {}): string => {
  const r = openZip(b, { limits });
  return r.ok ? 'opened' : r.why;
};
const text = (z: ZipArchive, name: string): string => {
  const r = z.read(name);
  if (!r.ok) throw new Error(r.why);
  return dec.decode(r.value);
};
const items: ZipItem[] = [
  { name: 'a.xml', data: '<a>' + 'x'.repeat(1000) + '</a>' },
  { name: 'dir/b.txt', data: 'stored', method: 0 },
  { name: 'ü.txt', data: 'unicode name' },
];
const u32At = (b: Uint8Array, i: number): number => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;
const put32 = (b: Uint8Array, i: number, v: number): void => {
  b[i] = v & 0xff;
  b[i + 1] = (v >>> 8) & 0xff;
  b[i + 2] = (v >>> 16) & 0xff;
  b[i + 3] = (v >>> 24) & 0xff;
};
/** Offsets of the central directory records (signature PK\1\2) and of the end record. */
const records = (b: Uint8Array): { central: number[]; end: number } => {
  const central: number[] = [];
  let end = -1;
  for (let i = 0; i + 4 <= b.length; i++) {
    const s = u32At(b, i);
    if (s === 0x02014b50) central.push(i);
    if (s === 0x06054b50) end = i;
  }
  return { central, end };
};

describe('openZip', () => {
  it('reads stored and deflated entries by name, in the central directory order', () => {
    for (const zip64 of [false, true]) {
      const z = open(buildZip(items, { zip64 }));
      expect([...z.entries.keys()]).toEqual(['a.xml', 'dir/b.txt', 'ü.txt']);
      expect(text(z, 'a.xml')).toBe(items[0]!.data);
      expect(text(z, 'dir/b.txt')).toBe('stored');
      expect(text(z, 'ü.txt')).toBe('unicode name');
      expect(text(z, 'A.XML')).toBe(items[0]!.data); // part names ignore case
      expect(z.read('nope').ok).toBe(false);
    }
  });

  it('agrees with zlib on CRC-32', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 3000 }), (d) => {
        expect(crc32(d)).toBe(zlib.crc32(d) >>> 0);
      }),
    );
  });

  it('refuses what is not an archive', () => {
    expect(why(new Uint8Array(0))).toBe('not a ZIP archive (too short)');
    expect(why(enc.encode('x'.repeat(100)))).toBe('not a ZIP archive (no central directory)');
    expect(why(buildZip(items), { maxBytes: 100 })).toMatch(/larger than 100 bytes/);
  });

  it('refuses encryption, several disks, a misplaced directory, duplicate names', () => {
    expect(why(buildZip([{ name: 'a', data: 'x', flags: 1 }]))).toBe('an encrypted archive (not read)');
    expect(why(buildZip([{ name: 'a', data: 'x', flags: 0x40 }]))).toBe('an encrypted archive (not read)');
    const multi = buildZip(items);
    multi[records(multi).end + 4] = 1;
    expect(why(multi)).toBe('an archive on several disks (not read)');
    const moved = buildZip(items);
    const e = records(moved).end;
    put32(moved, e + 16, u32At(moved, e + 16) + 1);
    expect(why(moved)).toBe('a central directory that is not where the archive says');
    expect(why(buildZip([{ name: 'a.xml', data: '1' }, { name: 'A.xml', data: '2' }]))).toMatch(/two entries named/);
  });

  it('refuses a local header that disagrees, data past the directory, overlapping entries', () => {
    const b = buildZip(items);
    b[30] = 'z'.charCodeAt(0); // the first local header's name
    expect(why(b)).toBe('an entry whose local header disagrees with the central directory');
    const long = buildZip(items);
    const c0 = records(long).central[0]!;
    put32(long, c0 + 20, u32At(long, c0 + 20) + 10_000);
    expect(why(long)).toBe('an entry whose data run past the archive');
    // the first entry's data made to cover the second's local header
    const over = buildZip(items);
    const cs = records(over).central;
    const second = u32At(over, cs[1]! + 42);
    put32(over, cs[0]! + 20, second - 30 - 5 + 10);
    expect(why(over)).toBe('entries that overlap in the archive');
  });

  it('refuses too many entries, too big entries, too much in all, and zip bombs', () => {
    expect(why(buildZip(items), { maxEntries: 2 })).toBe('an archive of more than 2 entries');
    const z = open(buildZip(items), { maxEntryBytes: 100 });
    expect(z.read('a.xml')).toEqual({ ok: false, why: 'an entry larger than 100 bytes' });
    expect(z.read('dir/b.txt').ok).toBe(true);
    const total = open(buildZip([{ name: 'a', data: 'x'.repeat(600) }, { name: 'b', data: 'y'.repeat(600) }]), { maxTotalBytes: 1000 });
    expect(total.read('a').ok).toBe(true);
    expect(total.read('b')).toEqual({ ok: false, why: 'more than 1000 bytes in all once uncompressed' });
    const bomb = open(buildZip([{ name: 'bomb', data: new Uint8Array(2_000_000) }]));
    const t0 = performance.now();
    expect(bomb.read('bomb')).toEqual({ ok: false, why: 'an entry that expands more than 250 times (a zip bomb?)' });
    expect(performance.now() - t0).toBeLessThan(50);
  });

  it('checks sizes and checksums when an entry is read', () => {
    expect(open(buildZip([{ name: 'a', data: 'hello', crc: 1 }])).read('a')).toEqual({ ok: false, why: 'an entry whose checksum is wrong: "a"' });
    expect(open(buildZip([{ name: 'a', data: 'hello', size: 4 }])).read('a')).toEqual({ ok: false, why: 'more data than the entry declares' });
    expect(open(buildZip([{ name: 'a', data: 'hello', size: 9 }])).read('a')).toEqual({ ok: false, why: 'less data than the entry declares' });
    expect(open(buildZip([{ name: 'a', data: 'hello', method: 0, size: 4 }])).read('a')).toEqual({ ok: false, why: 'a stored entry whose sizes disagree' });
    expect(open(buildZip([{ name: 'a', data: 'hello', method: 12, raw: enc.encode('BZh9') }])).read('a')).toEqual({ ok: false, why: 'an entry compressed by method 12 (only stored and deflate are read)' });
  });

  it('takes ZIP64 within the limits and refuses its values beyond them', () => {
    const b = buildZip(items, { zip64: true });
    expect(open(b).entries.size).toBe(3);
    // the first entry's ZIP64 size made larger than 2^53
    const huge = b.slice();
    const c0 = records(huge).central[0]!;
    const nameLen = huge[c0 + 28]! | (huge[c0 + 29]! << 8);
    put32(huge, c0 + 46 + nameLen + 4 + 4, 0x00400000);
    expect(why(huge)).toBe('a ZIP64 value beyond the limits');
    // a ZIP64 entry count beyond the limit
    expect(why(b, { maxEntries: 1 })).toBe('an archive of more than 1 entries');
  });

  it('never throws on damaged archives', () => {
    const b = buildZip(items, { zip64: true });
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.nat(), fc.integer({ min: 0, max: 255 })), { minLength: 1, maxLength: 6 }), (flips) => {
        const d = b.slice();
        for (const [at, v] of flips) d[at % d.length] = v;
        const r = openZip(d);
        if (r.ok) for (const name of r.value.entries.keys()) r.value.read(name);
      }),
      { numRuns: 2000 },
    );
  });
});
