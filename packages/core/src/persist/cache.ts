/**
 * Saved typesetting on disk (docs/06 §7): one folder per document (project folder, main file,
 * engine) under `<data>/typeset-cache/`, never in the project. A folder holds
 *
 *   manifest.json   what the rest is, with a SHA-256 of every file: written last, by rename, so
 *                   that it names only files already complete; the folder's one entry point
 *   state-<h>.bin   the session's state (state.ts), zstd level 1
 *   <h>.ck          one checkpoint's memory: a delta against its parent's (or zero pages), the
 *                   store's cold form (checkpoint/store.ts `coldForm`), with its page list
 *   used            touched when the folder is read: least recently used goes first
 *
 * Files are named by their hash, so a checkpoint unchanged since the last save is not written
 * again, and a save that stops half-way leaves the last manifest's files as they were. Every file
 * read is checked against its hash before use; anything that does not check is not used (the
 * document is typeset from the beginning) and the folder is removed. The cache is TeXforge's own
 * data: no path in it comes from a document, and nothing is read from anywhere else.
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { unzstd, zstd } from '../checkpoint/cold.ts';

/** The manifest's own format; a reader refuses another. */
/** 2: the manifest has `now` and `dateRead`; a save of format 1 is not read (the key differs too). */
export const CACHE_FORMAT = 2;

export const DEFAULT_CAP_BYTES = 2 * 1024 ** 3;
export const DEFAULT_PROJECT_CAP_BYTES = 512 * 1024 ** 2;

const COLD_MAGIC = Buffer.from('TFCOLD01', 'latin1');
const NAME = /^[0-9a-f]{64}\.ck$|^state-[0-9a-f]{64}\.bin$/;

export interface ManifestNode {
  /** File name in the folder (`<sha256>.ck`). */
  readonly file: string;
  readonly sha256: string;
  readonly size: number;
  /** The parent node's place in `nodes`, or null. */
  readonly parent: number | null;
  /** The checkpoint's memory length. */
  readonly memory: number;
}

/** A journal entry's place and engine clock. */
export interface DateRead {
  readonly entry: number;
  readonly clock: number;
}

export interface Manifest {
  readonly format: number;
  /** SHA-256 of everything the saved state depends on beyond the files the run read (key.ts). */
  readonly key: string;
  /** What the folder is for, for a person looking (not compared: `key` is). */
  readonly root: string;
  readonly main: string;
  readonly engine: string;
  readonly saved: number;
  readonly state: { readonly file: string; readonly sha256: string; readonly size: number; readonly raw: number };
  readonly nodes: readonly ManifestNode[];
  /** Pages the saved run made. */
  readonly pages: number;
  /** The day it typeset for (`tf.now`). Not in the key: reopened on another day, it resumes before `dateRead`. */
  readonly now: number;
  /** The run's first dependence on the day (saved-session.ts `firstDateRead`), or null. */
  readonly dateRead: DateRead | null;
  /** Bytes of the files the manifest names. */
  readonly total: number;
}

/** A checkpoint's memory as written (`coldForm`'s output). */
export interface ColdFile {
  readonly bytes: number;
  readonly pages: Uint32Array;
  readonly blob: Uint8Array;
}

export function sha256Hex(b: Uint8Array): string {
  return createHash('sha256').update(b).digest('hex');
}

/** A checkpoint's memory as one file: magic, version, memory length, page count, the page list, the zstd delta. */
export function encodeCold(c: ColdFile): Uint8Array {
  const head = Buffer.alloc(32);
  COLD_MAGIC.copy(head, 0);
  head.writeUInt32LE(1, 8);
  head.writeUInt32LE(c.pages.length, 12);
  head.writeDoubleLE(c.bytes, 16);
  head.writeUInt32LE(c.blob.length, 24);
  const pages = Buffer.from(c.pages.buffer, c.pages.byteOffset, c.pages.byteLength);
  return Buffer.concat([head, pages, c.blob]);
}

export function decodeCold(b: Uint8Array): ColdFile {
  const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  if (buf.length < 32 || !buf.subarray(0, 8).equals(COLD_MAGIC) || buf.readUInt32LE(8) !== 1) throw new Error('not a checkpoint file');
  const n = buf.readUInt32LE(12);
  const bytes = buf.readDoubleLE(16);
  const blobLength = buf.readUInt32LE(24);
  if (32 + 4 * n + blobLength !== buf.length || !Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('checkpoint file of the wrong length');
  const pages = new Uint32Array(n);
  for (let i = 0; i < n; i++) pages[i] = buf.readUInt32LE(32 + 4 * i);
  return { bytes, pages, blob: Uint8Array.prototype.slice.call(buf, 32 + 4 * n) };
}

/** Write `data` to `file` whole or not at all: a temporary file beside it, then a rename. */
export function writeAtomic(file: string, data: Uint8Array | string): void {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** The folder for one document: a hash of its project folder, main file and engine. */
export function entryName(root: string, main: string, engine: string): string {
  return createHash('sha256').update(JSON.stringify([root, main, engine])).digest('hex').slice(0, 32);
}

export interface CacheOptions {
  /** `<data>/typeset-cache`. */
  readonly dir: string;
  readonly capBytes?: number;
  readonly projectCapBytes?: number;
}

/** What `TypesetCache.read` found: the manifest and its state's bytes, checked; checkpoints are read on demand. */
export interface CacheEntry {
  readonly name: string;
  readonly folder: string;
  readonly manifest: Manifest;
  readonly state: Uint8Array;
}

/** Folders a live session uses in this process: never evicted from under it. */
const inUse = new Map<string, number>();

export class TypesetCache {
  readonly dir: string;
  readonly capBytes: number;
  readonly projectCapBytes: number;

  constructor(o: CacheOptions) {
    this.dir = o.dir;
    this.capBytes = o.capBytes ?? DEFAULT_CAP_BYTES;
    this.projectCapBytes = o.projectCapBytes ?? DEFAULT_PROJECT_CAP_BYTES;
  }

  folderOf(name: string): string {
    if (!/^[0-9a-f]{32}$/.test(name)) throw new Error(`not a cache entry name: ${name}`);
    return path.join(this.dir, name);
  }

  /** A session of this process uses the folder (released with the returned function). */
  hold(name: string): () => void {
    inUse.set(name, (inUse.get(name) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const n = (inUse.get(name) ?? 1) - 1;
      if (n <= 0) inUse.delete(name);
      else inUse.set(name, n);
    };
  }

  /**
   * The entry `name` if it was saved for `key` and its manifest and state check; null otherwise
   * (none, another key, or damaged: then the folder is removed).
   */
  read(name: string, key: string): CacheEntry | null {
    const folder = this.folderOf(name);
    let text: string;
    try {
      text = fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8');
    } catch {
      return null;
    }
    try {
      const manifest = parseManifest(text);
      if (manifest.key !== key) return null;
      const raw = fs.readFileSync(path.join(folder, manifest.state.file));
      if (raw.length !== manifest.state.size || sha256Hex(raw) !== manifest.state.sha256) throw new Error('the state does not check');
      const state = unzstd(raw, manifest.state.raw);
      this.#touch(folder);
      return { name, folder, manifest, state };
    } catch {
      this.remove(name);
      return null;
    }
  }

  /** Checkpoint `i` of an entry, checked against its hash; throws if it does not check. */
  readNode(e: CacheEntry, i: number): ColdFile {
    const n = e.manifest.nodes[i];
    if (!n) throw new Error(`no checkpoint ${i}`);
    const b = fs.readFileSync(path.join(e.folder, n.file));
    if (b.length !== n.size || sha256Hex(b) !== n.sha256) throw new Error(`checkpoint ${i} does not check`);
    const c = decodeCold(b);
    if (c.bytes !== n.memory) throw new Error(`checkpoint ${i} is of another length`);
    return c;
  }

  /** Whether the folder has a file of this name and size (a checkpoint written before). */
  has(name: string, file: string, size: number): boolean {
    try {
      return fs.statSync(path.join(this.folderOf(name), file)).size === size;
    } catch {
      return false;
    }
  }

  /** Write a checkpoint's file (named by its hash) unless it is there; its manifest entry, less the parent. */
  writeNode(name: string, c: ColdFile): { file: string; sha256: string; size: number; memory: number } {
    const folder = this.folderOf(name);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const data = encodeCold(c);
    const sha = sha256Hex(data);
    const file = `${sha}.ck`;
    if (!this.has(name, file, data.length)) writeAtomic(path.join(folder, file), data);
    return { file, sha256: sha, size: data.length, memory: c.bytes };
  }

  /**
   * Commit a save: the state written, then the manifest naming it and `nodes` (written already);
   * files of the folder no manifest names are removed, then folders beyond the caps.
   */
  commit(name: string, m: Omit<Manifest, 'format' | 'state' | 'total' | 'saved'>, state: Uint8Array): Manifest {
    const folder = this.folderOf(name);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const packed = zstd(state);
    const sha = sha256Hex(packed);
    const file = `state-${sha}.bin`;
    if (!this.has(name, file, packed.length)) writeAtomic(path.join(folder, file), packed);
    const total = packed.length + m.nodes.reduce((n, x) => n + x.size, 0);
    const manifest: Manifest = { format: CACHE_FORMAT, ...m, saved: Date.now(), state: { file, sha256: sha, size: packed.length, raw: state.length }, total };
    writeAtomic(path.join(folder, 'manifest.json'), JSON.stringify(manifest));
    this.#touch(folder);
    const keep = new Set([file, ...m.nodes.map((x) => x.file)]);
    for (const f of safeList(folder)) if (NAME.test(f) && !keep.has(f)) fs.rmSync(path.join(folder, f), { force: true });
    this.evict();
    return manifest;
  }

  /** Remove one entry. */
  remove(name: string): void {
    try {
      fs.rmSync(this.folderOf(name), { recursive: true, force: true });
    } catch {
      // gone, or never there
    }
  }

  /** Remove every entry (Settings: Clear). Folders in use are emptied as well: their sessions save again. */
  clear(): void {
    for (const name of safeList(this.dir)) if (/^[0-9a-f]{32}$/.test(name)) this.remove(name);
    for (const f of safeList(this.dir)) if (f.endsWith('.tmp')) fs.rmSync(path.join(this.dir, f), { force: true });
  }

  /** Every entry with its size and when it was last used, newest first. */
  entries(): Array<{ name: string; bytes: number; used: number; manifest: Manifest | null }> {
    const out: Array<{ name: string; bytes: number; used: number; manifest: Manifest | null }> = [];
    for (const name of safeList(this.dir)) {
      if (!/^[0-9a-f]{32}$/.test(name)) continue;
      const folder = path.join(this.dir, name);
      let manifest: Manifest | null = null;
      try {
        manifest = parseManifest(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8'));
      } catch {
        // half-made, or damaged: counted by its files, evicted first
      }
      let bytes = 0;
      for (const f of safeList(folder)) {
        try {
          bytes += fs.statSync(path.join(folder, f)).size;
        } catch {
          // gone meanwhile
        }
      }
      let used = 0;
      try {
        used = fs.statSync(path.join(folder, 'used')).mtimeMs;
      } catch {
        used = manifest?.saved ?? 0;
      }
      out.push({ name, bytes, used, manifest });
    }
    return out.sort((a, b) => b.used - a.used);
  }

  /** Bytes the cache holds. */
  size(): number {
    return this.entries().reduce((n, e) => n + e.bytes, 0);
  }

  /**
   * Keep within the caps: an entry over the per-project cap goes, then the least recently used
   * until the whole is within the total cap. Entries a session of this process uses stay, as long
   * as they are within the per-project cap.
   */
  evict(): void {
    const all = this.entries();
    let total = 0;
    for (const e of all) {
      if (e.bytes > this.projectCapBytes || (e.manifest === null && !inUse.has(e.name))) {
        this.remove(e.name);
        continue;
      }
      total += e.bytes;
    }
    for (const e of [...all].reverse()) {
      if (total <= this.capBytes) break;
      if (inUse.has(e.name) || e.bytes > this.projectCapBytes || (e.manifest === null && !inUse.has(e.name))) continue;
      this.remove(e.name);
      total -= e.bytes;
    }
  }

  #touch(folder: string): void {
    const f = path.join(folder, 'used');
    const now = new Date();
    try {
      fs.utimesSync(f, now, now);
    } catch {
      try {
        fs.writeFileSync(f, '', { mode: 0o600 });
      } catch {
        // the folder went away: nothing to mark
      }
    }
  }
}

function safeList(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

const HEX64 = /^[0-9a-f]{64}$/;

/** A manifest, checked for shape: every file name one this module makes (no path from anywhere else). */
export function parseManifest(text: string): Manifest {
  const m = JSON.parse(text) as Manifest;
  const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
  if (!m || m.format !== CACHE_FORMAT || typeof m.key !== 'string' || !HEX64.test(m.key)) throw new Error('not a manifest of this format');
  const s = m.state;
  if (!s || s.file !== `state-${s.sha256}.bin` || !HEX64.test(s.sha256) || !isInt(s.size) || !isInt(s.raw)) throw new Error('bad state entry');
  if (!Array.isArray(m.nodes)) throw new Error('bad nodes');
  if (typeof m.now !== 'number' || !Number.isFinite(m.now)) throw new Error('bad day');
  if (m.dateRead !== null && (!m.dateRead || !isInt(m.dateRead.entry) || !isInt(m.dateRead.clock))) throw new Error('bad date read');
  m.nodes.forEach((n, i) => {
    if (!n || n.file !== `${n.sha256}.ck` || !HEX64.test(n.sha256) || !isInt(n.size) || !isInt(n.memory) || n.memory === 0) throw new Error('bad node');
    if (n.parent !== null && (!isInt(n.parent) || n.parent >= i)) throw new Error('bad node parent');
  });
  return m;
}
