/**
 * A read-only git object store: loose objects and packfiles (index versions 1 and 2, offset and
 * reference deltas), with alternates. Written for the change marks (handover/project-tools.md):
 * the app reads a repository's files itself and never runs `git` (docs/11 §3). SHA-1 only; a
 * repository in SHA-256 format is refused by repo.ts before this is used.
 *
 * Every file read goes through `guard`, so a repository above the project follows the
 * outside-read rule (docs/11 §3, "Git").
 *
 * A repository may be made to do harm (someone else's, opened as a project), so nothing a file
 * says is taken on trust (docs/11 §3, "Git", the bounds):
 * - one size cap for every object, `maxObjectBytes` (the reader's `maxBytes`, 8 MB): checked
 *   against the size a delta, a pack entry or a loose object's file declares *before* anything is
 *   allocated or read, and given to zlib as its output limit;
 * - a delta chain at most `MAX_CHAIN` long, an offset delta that names itself refused, a cycle of
 *   deltas refused;
 * - a `Budget` per question (objects read, bytes made, wall time), after which it is not answered;
 * - every small file read with a cap (`readCapped`), and only if it is a regular file.
 */

import { constants, open, readdir, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const inflate = promisify(zlib.inflate);

export type ObjectType = 'commit' | 'tree' | 'blob' | 'tag';

export interface GitObject {
  type: ObjectType;
  data: Buffer;
}

/** May this absolute path be read (the outside-read rule)? */
export type Guard = (abs: string) => boolean;

/** `message` 'too large' reaches the window as `too-large` (repo.ts); `detail` says what. */
export class GitReadError extends Error {
  readonly detail: string | undefined;
  constructor(message: string, detail?: string) {
    super(message);
    this.name = 'GitReadError';
    this.detail = detail;
  }
}

export const tooLarge = (detail: string): GitReadError => new GitReadError('too large', detail);

const TYPES: Record<number, ObjectType> = { 1: 'commit', 2: 'tree', 3: 'blob', 4: 'tag' };
const OFS_DELTA = 6;
const REF_DELTA = 7;
/**
 * Longest delta chain followed: git's `pack.depth` (`--depth`) cannot exceed 4095 (git caps it
 * there since 2.18), so a longer chain was not written by git. Its default is 50.
 */
export const MAX_CHAIN = 4095;
/** A pack index bucket (objects sharing a first byte) read at once: 25 million objects make 2 MB. */
const MAX_BUCKET_BYTES = 32 * 1024 * 1024;

/**
 * What one question (`GitReader.head`) may cost: objects taken from the store (not its cache),
 * bytes made (inflated, and made by deltas: a chain re-makes its file at every step), wall time.
 * A full chain of 4095 deltas fits; so does a 1 MB file at git's `--aggressive` depth (250 × 1 MB).
 */
export const HEAD_BUDGET = { objects: 16_384, bytes: 512 * 1024 * 1024, ms: 5_000 } as const;

export class Budget {
  objects = 0;
  bytes = 0;
  readonly limits: { objects: number; bytes: number; ms: number };
  readonly deadline: number;

  constructor(limits: { objects: number; bytes: number; ms: number } = HEAD_BUDGET) {
    this.limits = limits;
    this.deadline = performance.now() + limits.ms;
  }

  /** Count an object read and the bytes it made; throws `too large` past any limit. */
  spend(bytes: number): void {
    this.objects++;
    this.bytes += bytes;
    if (this.objects > this.limits.objects) throw tooLarge(`over budget: more than ${this.limits.objects} objects for one file`);
    if (this.bytes > this.limits.bytes) throw tooLarge(`over budget: more than ${this.limits.bytes} bytes made for one file`);
    this.check();
  }

  check(): void {
    if (performance.now() > this.deadline) throw tooLarge(`over budget: more than ${this.limits.ms} ms for one file`);
  }
}

export const isObjectId = (s: string): boolean => /^[0-9a-f]{40}$/.test(s);

/** Open for reading without blocking on a named pipe; only a regular file is kept. */
async function openFile(file: string): Promise<FileHandle | null> {
  let fh: FileHandle;
  try {
    fh = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    if ((await fh.stat()).isFile()) return fh;
  } catch {
    // fall through
  }
  await fh.close().catch(() => undefined);
  return null;
}

/**
 * A file's bytes, at most `cap` of them: null if it is missing or not a regular file (a pipe, a
 * device), `too large` if it is longer. What it says about its own size is not believed: one
 * byte past the cap is read to know.
 */
export async function readCapped(file: string, cap: number): Promise<Buffer | null> {
  const fh = await openFile(file);
  if (!fh) return null;
  try {
    const buf = Buffer.alloc(Math.min((await fh.stat()).size, cap) + 1);
    let n = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
      if (bytesRead === 0) break;
      n += bytesRead;
      if (n > cap) throw tooLarge(`${path.basename(file)} is over ${cap} bytes`);
      if (n === buf.length) break;
    }
    return buf.subarray(0, n);
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/** Apply a git delta to `base` (pack-format.txt, "Deltified representation"); refused past `maxSize`. */
export function applyDelta(base: Buffer, delta: Buffer, maxSize = Number.MAX_SAFE_INTEGER): Buffer {
  let i = 0;
  const varint = (): number => {
    let n = 0;
    for (let shift = 0; shift < 64; shift += 7) {
      if (i >= delta.length) throw new GitReadError('delta ends early');
      const b = delta[i++]!;
      n += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) return n;
    }
    throw new GitReadError('delta size is malformed');
  };
  const baseSize = varint();
  if (baseSize !== base.length) throw new GitReadError(`delta base is ${base.length} bytes, expected ${baseSize}`);
  const size = varint();
  // before allocating: a megabyte of copy instructions could otherwise fill gigabytes
  if (size > maxSize) throw tooLarge(`a delta makes ${size} bytes (at most ${maxSize})`);
  const out = Buffer.allocUnsafe(size);
  let o = 0;
  while (i < delta.length) {
    const op = delta[i++]!;
    if (op & 0x80) {
      let off = 0;
      let len = 0;
      for (let b = 0; b < 4; b++) if (op & (1 << b)) off += (delta[i++] ?? 0) * 2 ** (8 * b);
      for (let b = 0; b < 3; b++) if (op & (0x10 << b)) len += (delta[i++] ?? 0) * 2 ** (8 * b);
      if (i > delta.length) throw new GitReadError('delta ends early');
      if (len === 0) len = 0x10000;
      if (off + len > base.length || o + len > size) throw new GitReadError('delta copies outside its base');
      base.copy(out, o, off, off + len);
      o += len;
    } else if (op > 0) {
      if (i + op > delta.length || o + op > size) throw new GitReadError('delta inserts past its end');
      delta.copy(out, o, i, i + op);
      i += op;
      o += op;
    } else throw new GitReadError('delta has a reserved instruction');
  }
  if (o !== size) throw new GitReadError(`delta made ${o} bytes, expected ${size}`);
  return out;
}

/** Inflate a zlib stream that may have bytes after it (a pack entry read with some slack). */
async function inflateTo(data: Buffer, expected: number): Promise<Buffer> {
  let out: Buffer;
  try {
    out = await inflate(data, { maxOutputLength: Math.max(expected, 1) + 1 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new GitReadError(`object inflates past its declared ${expected} bytes`);
    throw new GitReadError(`object does not inflate: ${(err as Error).message}`);
  }
  if (out.length !== expected) throw new GitReadError(`object inflated to ${out.length} bytes, expected ${expected}`);
  return out;
}

export type PackEntry = { type: ObjectType; data: Buffer } | { delta: Buffer; baseOffset: number } | { delta: Buffer; baseId: string };

/**
 * Parse a pack entry's header (the first bytes at its offset; `head` holds up to 32): its type,
 * declared size, where its data starts, and its base for a delta. Nothing past `head` is read:
 * a header that runs out of bytes is malformed.
 */
export function entryHeader(head: Buffer, offset: number): { type: number; size: number; at: number; baseOffset: number; baseId: string } {
  let i = 0;
  const next = (): number => {
    if (i >= head.length) throw new GitReadError('pack entry header is malformed');
    return head[i++]!;
  };
  let c = next();
  const type = (c >> 4) & 7;
  let size = c & 15;
  let shift = 4;
  while (c & 0x80) {
    if (shift > 53) throw new GitReadError('pack entry size is malformed');
    c = next();
    size += (c & 0x7f) * 2 ** shift;
    shift += 7;
  }
  let baseOffset = -1;
  let baseId = '';
  if (type === OFS_DELTA) {
    c = next();
    let rel = c & 0x7f;
    while (c & 0x80) {
      if (rel > 2 ** 46) throw new GitReadError('offset delta is malformed');
      c = next();
      rel = (rel + 1) * 128 + (c & 0x7f);
    }
    // a relative offset of 0 names the entry itself: it would be inflated again and again
    if (rel === 0) throw new GitReadError('offset delta names itself');
    baseOffset = offset - rel;
    if (baseOffset < 12) throw new GitReadError('offset delta points before the pack');
  } else if (type === REF_DELTA) {
    if (i + 20 > head.length) throw new GitReadError('pack entry header is malformed');
    baseId = head.subarray(i, i + 20).toString('hex');
    i += 20;
  } else if (!TYPES[type]) throw new GitReadError(`pack entry of unknown type ${type}`);
  return { type, size, at: i, baseOffset, baseId };
}

/** One packfile and its index. */
class Pack {
  readonly idxPath: string;
  readonly packPath: string;
  readonly maxObjectBytes: number;
  #index: Promise<{ version: 1 | 2; fanout: Uint32Array; count: number }> | null = null;
  #fh: Promise<FileHandle> | null = null;
  #idleTimer: NodeJS.Timeout | null = null;
  #size = -1;
  readonly guard: Guard;

  constructor(idxPath: string, guard: Guard, maxObjectBytes: number) {
    this.guard = guard;
    this.idxPath = idxPath;
    this.packPath = idxPath.replace(/\.idx$/, '.pack');
    this.maxObjectBytes = maxObjectBytes;
  }

  async #readIdx(at: number, length: number): Promise<Buffer> {
    if (!this.guard(this.idxPath)) throw new GitReadError('outside');
    const fh = await openFile(this.idxPath);
    if (!fh) throw Object.assign(new GitReadError(`${path.basename(this.idxPath)} is not there`), { code: 'ENOENT' });
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, at);
      if (bytesRead !== length) throw new GitReadError(`${path.basename(this.idxPath)} is shorter than expected`);
      return buf;
    } finally {
      await fh.close().catch(() => undefined);
    }
  }

  #header(): Promise<{ version: 1 | 2; fanout: Uint32Array; count: number }> {
    this.#index ??= (async () => {
      const head = await this.#readIdx(0, 8 + 1024);
      const v2 = head.readUInt32BE(0) === 0xff744f63;
      if (v2 && head.readUInt32BE(4) !== 2) throw new GitReadError(`pack index version ${head.readUInt32BE(4)} is not supported`);
      const base = v2 ? 8 : 0;
      const fanout = new Uint32Array(256);
      for (let b = 0; b < 256; b++) {
        fanout[b] = head.readUInt32BE(base + b * 4);
        if (b > 0 && fanout[b]! < fanout[b - 1]!) throw new GitReadError(`${path.basename(this.idxPath)} has a fan-out table that goes down`);
      }
      const count = fanout[255]!;
      // the tables the fan-out promises must be in the file (it is not believed otherwise)
      const size = (await stat(this.idxPath)).size;
      const need = v2 ? 8 + 1024 + count * (20 + 4 + 4) + 40 : 1024 + count * 24 + 40;
      if (need > size) throw new GitReadError(`${path.basename(this.idxPath)} is shorter than its fan-out table says`);
      return { version: v2 ? 2 : 1, fanout, count } as const;
    })();
    this.#index.catch(() => (this.#index = null));
    return this.#index;
  }

  /** The pack offset of an object, or -1 if this pack does not have it. */
  async find(id: Buffer): Promise<number> {
    const { version, fanout, count } = await this.#header();
    const first = id[0]!;
    const lo = first === 0 ? 0 : fanout[first - 1]!;
    const hi = fanout[first]!;
    if (hi <= lo) return -1;
    const width = version === 2 ? 20 : 24;
    const tableAt = version === 2 ? 8 + 1024 : 1024;
    if ((hi - lo) * width > MAX_BUCKET_BYTES) throw tooLarge(`${path.basename(this.idxPath)} has ${hi - lo} objects under one first byte`);
    const bucket = await this.#readIdx(tableAt + lo * width, (hi - lo) * width);
    let a = 0;
    let b = hi - lo;
    while (a < b) {
      const mid = (a + b) >>> 1;
      const at = mid * width + (version === 2 ? 0 : 4);
      const c = bucket.compare(id, 0, 20, at, at + 20) * -1;
      if (c === 0) {
        if (version === 1) return bucket.readUInt32BE(mid * width);
        const n = lo + mid;
        const offsetsAt = tableAt + count * 20 + count * 4;
        const off = (await this.#readIdx(offsetsAt + n * 4, 4)).readUInt32BE(0);
        if ((off & 0x80000000) === 0) return off;
        const large = await this.#readIdx(offsetsAt + count * 4 + (off & 0x7fffffff) * 8, 8);
        return Number(large.readBigUInt64BE(0));
      }
      if (c < 0) b = mid;
      else a = mid + 1;
    }
    return -1;
  }

  async #handle(): Promise<FileHandle> {
    if (!this.guard(this.packPath)) throw new GitReadError('outside');
    if (this.#idleTimer) clearTimeout(this.#idleTimer);
    // Close the pack a little after the last read: a repack elsewhere deletes it.
    this.#idleTimer = setTimeout(() => this.close(), 2_000);
    this.#idleTimer.unref();
    if (!this.#fh) {
      this.#fh = openFile(this.packPath).then((fh) => {
        if (!fh) throw Object.assign(new GitReadError(`${path.basename(this.packPath)} is not there`), { code: 'ENOENT' });
        return fh;
      });
      this.#fh.catch(() => (this.#fh = null));
      const fh = await this.#fh;
      this.#size = (await fh.stat()).size;
    }
    return this.#fh;
  }

  close(): void {
    const fh = this.#fh;
    this.#fh = null;
    if (this.#idleTimer) clearTimeout(this.#idleTimer);
    this.#idleTimer = null;
    void fh?.then((h) => h.close()).catch(() => undefined);
  }

  async #read(at: number, length: number): Promise<Buffer> {
    const fh = await this.#handle();
    const n = Math.max(0, Math.min(length, this.#size - at));
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, at);
    return bytesRead === n ? buf : buf.subarray(0, bytesRead);
  }

  /**
   * The entry at `offset`: a whole object, or a delta and where its base is (another offset in
   * this pack, or an object id anywhere in the store).
   */
  async entry(offset: number): Promise<PackEntry> {
    const h = entryHeader(await this.#read(offset, 32), offset);
    // before reading: the declared size sets how much is read and how far zlib may go
    if (h.size > this.maxObjectBytes) throw tooLarge(`a pack entry declares ${h.size} bytes (at most ${this.maxObjectBytes})`);
    // deflate never grows data by more than about 0.03% plus a few bytes of framing
    const slack = Math.ceil(h.size / 2048) + 64;
    const data = await inflateTo(await this.#read(offset + h.at, h.size + slack), h.size);
    if (h.type === OFS_DELTA) return { delta: data, baseOffset: h.baseOffset };
    if (h.type === REF_DELTA) return { delta: data, baseId: h.baseId };
    return { type: TYPES[h.type]!, data };
  }
}

/** A small cache of recent objects by key, bounded in bytes. */
class ByteLru<V extends { data: Buffer }> {
  #map = new Map<string, V>();
  #bytes = 0;
  readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  get(k: string): V | undefined {
    const v = this.#map.get(k);
    if (v) {
      this.#map.delete(k);
      this.#map.set(k, v);
    }
    return v;
  }
  set(k: string, v: V): void {
    if (v.data.length > this.limit / 4) return;
    const old = this.#map.get(k);
    if (old) {
      this.#bytes -= old.data.length;
      this.#map.delete(k);
    }
    this.#map.set(k, v);
    this.#bytes += v.data.length;
    for (const [key, val] of this.#map) {
      if (this.#bytes <= this.limit) break;
      this.#map.delete(key);
      this.#bytes -= val.data.length;
    }
  }
}

/** `objects/info/alternates`: a few paths in life. */
const MAX_ALTERNATES_BYTES = 64 * 1024;

export interface ObjectStoreOptions {
  /** The one cap on any object's size (default 8 MB, the reader's `maxBytes`). */
  maxObjectBytes?: number;
}

/** The objects of one repository: its `objects` folder and those its alternates name. */
export class ObjectStore {
  readonly dirs: string[];
  readonly maxObjectBytes: number;
  #packs = new Map<string, Pack>();
  #packDirStamp = new Map<string, number>();
  #cache = new ByteLru<GitObject>(24 * 1024 * 1024);
  #alternatesRead = false;
  readonly guard: Guard;

  constructor(objectsDir: string, guard: Guard, options: ObjectStoreOptions = {}) {
    this.guard = guard;
    this.dirs = [objectsDir];
    this.maxObjectBytes = options.maxObjectBytes ?? 8 * 1024 * 1024;
  }

  /** `objects/info/alternates`: more object folders, one per line, relative to `objects`. */
  async #alternates(): Promise<void> {
    if (this.#alternatesRead) return;
    this.#alternatesRead = true;
    const seen = new Set(this.dirs);
    for (let k = 0; k < this.dirs.length && k < 6; k++) {
      const file = path.join(this.dirs[k]!, 'info', 'alternates');
      if (!this.guard(file)) continue;
      const text = (await readCapped(file, MAX_ALTERNATES_BYTES).catch(() => null))?.toString('utf8') ?? '';
      for (const line of text.split('\n')) {
        const t = line.trim();
        if (t === '' || t.startsWith('#')) continue;
        const dir = path.resolve(this.dirs[k]!, t);
        if (!seen.has(dir) && this.guard(dir) && this.dirs.length < 16) {
          seen.add(dir);
          this.dirs.push(dir);
        }
      }
    }
  }

  /** Pick up packs added or removed since the last look (a fetch, gc or repack elsewhere). */
  async #scanPacks(force: boolean): Promise<void> {
    for (const dir of this.dirs) {
      const packDir = path.join(dir, 'pack');
      if (!this.guard(packDir)) continue;
      const st = await stat(packDir).catch(() => null);
      const stamp = st ? st.mtimeMs : -1;
      if (!force && this.#packDirStamp.get(packDir) === stamp) continue;
      this.#packDirStamp.set(packDir, stamp);
      const names = st ? await readdir(packDir).catch(() => [] as string[]) : [];
      const present = new Set(names.filter((n) => n.endsWith('.idx') && names.includes(n.replace(/\.idx$/, '.pack'))).map((n) => path.join(packDir, n)));
      for (const [p, pack] of this.#packs) {
        if (path.dirname(p) === packDir && !present.has(p)) {
          pack.close();
          this.#packs.delete(p);
        }
      }
      for (const p of present) if (!this.#packs.has(p)) this.#packs.set(p, new Pack(p, this.guard, this.maxObjectBytes));
    }
  }

  async #loose(id: string, budget: Budget): Promise<GitObject | null> {
    const cap = this.maxObjectBytes;
    for (const dir of this.dirs) {
      const file = path.join(dir, id.slice(0, 2), id.slice(2));
      if (!this.guard(file)) continue;
      // the file itself, then what it inflates to: both bounded (a small file can inflate to gigabytes)
      const raw = await readCapped(file, cap + Math.ceil(cap / 1000) + 1024).catch((err) => {
        if (err instanceof GitReadError) throw tooLarge(`loose object ${id} is over ${cap} bytes`);
        return null;
      });
      if (!raw) continue;
      let all: Buffer;
      try {
        all = await inflate(raw, { maxOutputLength: cap + 32 });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge(`loose object ${id} inflates past ${cap} bytes`);
        throw new GitReadError(`loose object ${id} does not inflate`);
      }
      budget.spend(all.length);
      const nul = all.subarray(0, 32).indexOf(0);
      const m = nul < 0 ? null : /^(commit|tree|blob|tag) (\d+)$/.exec(all.subarray(0, nul).toString('latin1'));
      if (!m) throw new GitReadError(`loose object ${id} has no valid header`);
      const data = all.subarray(nul + 1);
      if (data.length !== Number(m[2])) throw new GitReadError(`loose object ${id} has the wrong length`);
      return { type: m[1] as ObjectType, data };
    }
    return null;
  }

  async #resolve(pack: Pack, offset: number, depth: number, budget: Budget, resolving: Set<string>): Promise<GitObject> {
    const key = `${pack.packPath}:${offset}`;
    const hit = this.#cache.get(key);
    if (hit) return hit;
    if (depth > MAX_CHAIN) throw new GitReadError(`delta chain longer than ${MAX_CHAIN}`);
    if (resolving.has(key)) throw new GitReadError('deltas that are each other’s bases');
    resolving.add(key);
    try {
      const e = await pack.entry(offset);
      let obj: GitObject;
      if ('type' in e) {
        budget.spend(e.data.length);
        obj = e;
      } else {
        budget.spend(e.delta.length);
        const base = 'baseOffset' in e ? await this.#resolve(pack, e.baseOffset, depth + 1, budget, resolving) : await this.#read(e.baseId, depth + 1, budget, resolving);
        if (!base) throw new GitReadError(`delta base ${'baseId' in e ? e.baseId : ''} is missing`);
        budget.check();
        obj = { type: base.type, data: applyDelta(base.data, e.delta, this.maxObjectBytes) };
        budget.spend(obj.data.length);
      }
      this.#cache.set(key, obj);
      return obj;
    } finally {
      resolving.delete(key);
    }
  }

  async #read(id: string, depth: number, budget: Budget, resolving: Set<string>): Promise<GitObject | null> {
    const hit = this.#cache.get(id);
    if (hit) return hit;
    if (resolving.has(id)) throw new GitReadError('deltas that are each other’s bases');
    resolving.add(id);
    try {
      await this.#alternates();
      const bin = Buffer.from(id, 'hex');
      for (let attempt = 0; attempt < 2; attempt++) {
        await this.#scanPacks(attempt > 0);
        for (const pack of this.#packs.values()) {
          let at: number;
          try {
            at = await pack.find(bin);
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue; // removed by a repack
            throw err;
          }
          if (at >= 0) {
            const obj = await this.#resolve(pack, at, depth, budget, resolving);
            this.#cache.set(id, obj);
            return obj;
          }
        }
        const loose = await this.#loose(id, budget);
        if (loose) {
          this.#cache.set(id, loose);
          return loose;
        }
      }
      return null;
    } finally {
      resolving.delete(id);
    }
  }

  /** The object with this id, or null if the store does not have it; `budget` is the question's. */
  read(id: string, budget: Budget = new Budget()): Promise<GitObject | null> {
    if (!isObjectId(id)) return Promise.reject(new GitReadError(`not an object id: ${id}`));
    return this.#read(id, 0, budget, new Set());
  }

  close(): void {
    for (const p of this.#packs.values()) p.close();
  }
}
