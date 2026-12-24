/**
 * A bounded ZIP reader for the xlsx reader (docs/25 §4, §9 "Stage 9, the model": the security
 * note). It works from the end of central directory record and the central directory only, and
 * reads an entry into memory by its name when asked:
 *
 * - limits on the input's bytes, the entries, each entry's compressed and uncompressed size, the
 *   total uncompressed size read, and the expansion ratio of large entries (zip bombs);
 * - refused: an archive with an encrypted entry (flag bits 0 and 6), several disks, duplicate
 *   names, entries whose data run past the file or into the central directory or overlap another
 *   entry's (overlapping zip bombs), a local header that disagrees with the central directory, a
 *   ZIP64 value beyond the limits; an entry stored by a method other than stored or deflate is
 *   refused when it is read;
 * - each entry read is inflated to exactly its declared size and its CRC-32 checked.
 *
 * Names are only keys: nothing is written to disk and no name is ever used as a path.
 */
import type { Deadline, IoResult } from './data.ts';
import { done, fail } from './data.ts';
import { inflateRaw } from './inflate.ts';

export interface ZipLimits {
  /** Bytes of the archive. */
  maxBytes: number;
  maxEntries: number;
  /** Uncompressed bytes of one entry read. */
  maxEntryBytes: number;
  /** Uncompressed bytes of all the entries read from one archive. */
  maxTotalBytes: number;
  /** Uncompressed ÷ compressed, for entries larger than `ratioFloor`. */
  maxRatio: number;
  ratioFloor: number;
}

export const DEFAULT_ZIP_LIMITS: Readonly<ZipLimits> = {
  maxBytes: 32 * 1024 * 1024,
  maxEntries: 2_000,
  maxEntryBytes: 32 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  maxRatio: 250,
  ratioFloor: 64 * 1024,
};

export interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  size: number;
  /** Where the entry's data start and end in the archive (after its local header). */
  dataFrom: number;
  dataTo: number;
}

export interface ZipArchive {
  /** The entries by name, in the central directory's order. */
  entries: ReadonlyMap<string, ZipEntry>;
  /** The entry of a name, matched as OPC matches part names (ignoring case; no two may differ only by it). */
  entry(name: string): ZipEntry | null;
  /** An entry's bytes, inflated and checked, within the limits (counting every entry read so far). */
  read(name: string): IoResult<Uint8Array>;
}

let crcTable: Int32Array | null = null;

/** CRC-32 (ISO 3309, as ZIP uses it), unsigned. */
export function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

const u16 = (b: Uint8Array, i: number): number => b[i]! | (b[i + 1]! << 8);
const u32 = (b: Uint8Array, i: number): number => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;
/** An 8-byte little-endian value, or -1 when it is beyond 2^53. */
const u64 = (b: Uint8Array, i: number): number => {
  const lo = u32(b, i);
  const hi = u32(b, i + 4);
  return hi > 0x1fffff ? -1 : hi * 0x100000000 + lo;
};

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const SIG_END64 = 0x06064b50;
const SIG_LOCATOR64 = 0x07064b50;

const latin1 = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!);
  return s;
};

export interface OpenZipOptions {
  limits?: Partial<ZipLimits>;
  deadline?: Deadline;
}

/** Open an archive from its bytes: the central directory is read and checked; no entry is inflated yet. */
export function openZip(bytes: Uint8Array, o: OpenZipOptions = {}): IoResult<ZipArchive> {
  const lim: ZipLimits = { ...DEFAULT_ZIP_LIMITS, ...o.limits };
  try {
    return open(bytes, lim, o.deadline);
  } catch {
    return fail('an archive that could not be read');
  }
}

function open(b: Uint8Array, lim: ZipLimits, dl: Deadline | undefined): IoResult<ZipArchive> {
  const n = b.length;
  if (n > lim.maxBytes) return fail(`the file is larger than ${lim.maxBytes} bytes`);
  if (n < 22) return fail('not a ZIP archive (too short)');
  // the end of central directory record: the last one, within the comment's reach of the end
  let end = -1;
  for (let i = n - 22; i >= Math.max(0, n - 22 - 0xffff); i--) {
    if (b[i] === 0x50 && u32(b, i) === SIG_END && i + 22 + u16(b, i + 20) <= n) {
      end = i;
      break;
    }
  }
  if (end < 0) return fail('not a ZIP archive (no central directory)');
  let disk = u16(b, end + 4);
  let cdDisk = u16(b, end + 6);
  let onDisk = u16(b, end + 8);
  let count = u16(b, end + 10);
  let cdSize = u32(b, end + 12);
  let cdOffset = u32(b, end + 16);
  let cdEnd = end;
  const zip64 = end >= 20 && u32(b, end - 20) === SIG_LOCATOR64;
  if (zip64 || count === 0xffff || onDisk === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff || disk === 0xffff || cdDisk === 0xffff) {
    // ZIP64: the locator just before, and the ZIP64 end record it points at
    const loc = end - 20;
    if (loc < 0 || u32(b, loc) !== SIG_LOCATOR64) return fail('a ZIP64 archive without its locator');
    if (u32(b, loc + 4) !== 0 || u32(b, loc + 16) !== 1) return fail('an archive on several disks (not read)');
    const at = u64(b, loc + 8);
    if (at < 0 || at + 56 > loc || u32(b, at) !== SIG_END64) return fail('a ZIP64 archive whose end record is missing');
    disk = u32(b, at + 16);
    cdDisk = u32(b, at + 20);
    onDisk = u64(b, at + 24);
    count = u64(b, at + 32);
    cdSize = u64(b, at + 40);
    cdOffset = u64(b, at + 48);
    if (onDisk < 0 || count < 0 || cdSize < 0 || cdOffset < 0) return fail('a ZIP64 value beyond the limits');
    cdEnd = at;
  }
  if (disk !== 0 || cdDisk !== 0 || onDisk !== count) return fail('an archive on several disks (not read)');
  if (count > lim.maxEntries) return fail(`an archive of more than ${lim.maxEntries} entries`);
  if (cdOffset + cdSize !== cdEnd) return fail('a central directory that is not where the archive says');
  const entries = new Map<string, ZipEntry>();
  const folded = new Map<string, ZipEntry>();
  const ranges: Array<[number, number]> = [];
  let p = cdOffset;
  for (let k = 0; k < count; k++) {
    if (dl && (k & 63) === 63 && dl.over()) return fail('the archive took too long to read');
    if (p + 46 > cdEnd || u32(b, p) !== SIG_CENTRAL) return fail('a damaged central directory');
    const flags = u16(b, p + 8);
    const method = u16(b, p + 10);
    const crc = u32(b, p + 16);
    let compressedSize = u32(b, p + 20);
    let size = u32(b, p + 24);
    const nameLen = u16(b, p + 28);
    const extraLen = u16(b, p + 30);
    const commentLen = u16(b, p + 32);
    let startDisk = u16(b, p + 34);
    let local = u32(b, p + 42);
    const next = p + 46 + nameLen + extraLen + commentLen;
    if (next > cdEnd) return fail('a damaged central directory');
    if (flags & 0x41) return fail('an encrypted archive (not read)');
    const nameBytes = b.subarray(p + 46, p + 46 + nameLen);
    // ZIP64's extra field: the 8-byte values whose 4-byte fields are full, in this order
    if (size === 0xffffffff || compressedSize === 0xffffffff || local === 0xffffffff || startDisk === 0xffff) {
      let e = p + 46 + nameLen;
      const eEnd = e + extraLen;
      let found = false;
      while (e + 4 <= eEnd) {
        const id = u16(b, e);
        const len = u16(b, e + 2);
        if (e + 4 + len > eEnd) break;
        if (id === 0x0001) {
          let q = e + 4;
          const qEnd = q + len;
          const take8 = (): number => {
            if (q + 8 > qEnd) return -2;
            const v = u64(b, q);
            q += 8;
            return v;
          };
          if (size === 0xffffffff) size = take8();
          if (compressedSize === 0xffffffff) compressedSize = take8();
          if (local === 0xffffffff) local = take8();
          if (startDisk === 0xffff) {
            if (q + 4 > qEnd) return fail('a damaged ZIP64 field');
            startDisk = u32(b, q);
          }
          found = true;
          break;
        }
        e += 4 + len;
      }
      if (!found) return fail('a ZIP64 entry without its sizes');
      if (size === -2 || compressedSize === -2 || local === -2) return fail('a damaged ZIP64 field');
      if (size < 0 || compressedSize < 0 || local < 0) return fail('a ZIP64 value beyond the limits');
    }
    if (startDisk !== 0) return fail('an archive on several disks (not read)');
    const name = flags & 0x800 ? new TextDecoder('utf-8').decode(nameBytes) : latin1(nameBytes);
    if (folded.has(name.toLowerCase())) return fail(`an archive with two entries named ${JSON.stringify(name.slice(0, 80))}`);
    // the local header: where the data start; it must agree with the central directory
    if (local + 30 > cdOffset || u32(b, local) !== SIG_LOCAL) return fail('an entry whose local header is missing');
    const lFlags = u16(b, local + 6);
    const lMethod = u16(b, local + 8);
    const lNameLen = u16(b, local + 26);
    const lExtraLen = u16(b, local + 28);
    if (lFlags & 0x41) return fail('an encrypted archive (not read)');
    if (lMethod !== method || lNameLen !== nameLen) return fail('an entry whose local header disagrees with the central directory');
    for (let i = 0; i < nameLen; i++) if (b[local + 30 + i] !== nameBytes[i]) return fail('an entry whose local header disagrees with the central directory');
    const dataFrom = local + 30 + lNameLen + lExtraLen;
    const dataTo = dataFrom + compressedSize;
    if (dataTo > cdOffset) return fail('an entry whose data run past the archive');
    const entry: ZipEntry = { name, method, flags, crc, compressedSize, size, dataFrom, dataTo };
    entries.set(name, entry);
    folded.set(name.toLowerCase(), entry);
    ranges.push([local, dataTo]);
    p = next;
  }
  // no two entries share bytes (an overlapping zip bomb points many entries at the same data)
  ranges.sort((x, y) => x[0] - y[0]);
  for (let k = 1; k < ranges.length; k++) if (ranges[k]![0] < ranges[k - 1]![1]) return fail('entries that overlap in the archive');
  let total = 0;
  const find = (name: string): ZipEntry | null => entries.get(name) ?? folded.get(name.toLowerCase()) ?? null;
  const read = (name: string): IoResult<Uint8Array> => {
    const e = find(name);
    if (!e) return fail(`no entry ${JSON.stringify(name.slice(0, 80))}`);
    if (e.method !== 0 && e.method !== 8) return fail(`an entry compressed by method ${e.method} (only stored and deflate are read)`);
    if (e.size > lim.maxEntryBytes) return fail(`an entry larger than ${lim.maxEntryBytes} bytes`);
    if (total + e.size > lim.maxTotalBytes) return fail(`more than ${lim.maxTotalBytes} bytes in all once uncompressed`);
    if (e.size > lim.ratioFloor && e.size > e.compressedSize * lim.maxRatio) return fail(`an entry that expands more than ${lim.maxRatio} times (a zip bomb?)`);
    if (dl?.over()) return fail('the archive took too long to read');
    const raw = b.subarray(e.dataFrom, e.dataTo);
    let data: Uint8Array;
    if (e.method === 0) {
      if (e.compressedSize !== e.size) return fail('a stored entry whose sizes disagree');
      data = raw.slice();
    } else {
      const r = inflateRaw(raw, e.size, dl ? { deadline: dl } : {});
      if (!r.ok) return r;
      data = r.value;
    }
    if (crc32(data) !== e.crc) return fail(`an entry whose checksum is wrong: ${JSON.stringify(name.slice(0, 80))}`);
    total += e.size;
    return done(data);
  };
  return done({
    entries,
    entry: find,
    read: (name) => {
      try {
        return read(name);
      } catch {
        return fail('an entry that could not be read');
      }
    },
  });
}
