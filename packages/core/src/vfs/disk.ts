/**
 * The VFS's only access to real storage: the project folder, the TeX trees and the engine's cache
 * tree. A real implementation over node:fs, and an in-memory one for tests.
 *
 * Paths are relative to the source's root, '/'-separated, without a leading slash; '' is the root.
 * The VFS normalises them before they get here, so they never contain '.' or '..'.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { toBytes } from './content.ts';

export interface DiskStat {
  kind: 'file' | 'dir';
  size: number;
  /** Seconds since 1970. */
  mtime: number;
}

/** Read-only storage: the project folder (read through the VFS, never written), a TeX tree. */
export interface DiskSource {
  stat(rel: string): DiskStat | null;
  /** The whole file, or null if it is not a readable file. */
  read(rel: string): Uint8Array | null;
  /** Names in a directory, or null if it is not one. */
  list(rel: string): string[] | null;
}

/** Writable storage: the cache tree `/v` (docs/04 §4.2). */
export interface WritableDisk extends DiskSource {
  /** Replace the whole file. Returns false if its directory does not exist. */
  write(rel: string, bytes: Uint8Array): boolean;
  /** False if it exists or its parent does not. */
  mkdir(rel: string): boolean;
  unlink(rel: string): boolean;
  rename(from: string, to: string): boolean;
}

function parentOf(rel: string): string {
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i);
}

/** In memory. Directories are implied by the files in them and can also be made empty. */
export class MemoryDisk implements WritableDisk {
  readonly files = new Map<string, Uint8Array>();
  readonly dirs = new Set<string>(['']);
  mtime: number;

  constructor(files: Record<string, string | Uint8Array> = {}, mtime = 0) {
    this.mtime = mtime;
    for (const [rel, data] of Object.entries(files)) this.put(rel, data);
  }

  /** Create or replace a file, making its directories. For setting up tests. */
  put(rel: string, data: string | Uint8Array): void {
    this.files.set(rel, toBytes(data));
    for (let p = parentOf(rel); !this.dirs.has(p); p = parentOf(p)) this.dirs.add(p);
  }

  /** Remove a file. For setting up tests. */
  remove(rel: string): void {
    this.files.delete(rel);
  }

  stat(rel: string): DiskStat | null {
    const f = this.files.get(rel);
    if (f) return { kind: 'file', size: f.length, mtime: this.mtime };
    if (this.dirs.has(rel)) return { kind: 'dir', size: 0, mtime: this.mtime };
    return null;
  }

  read(rel: string): Uint8Array | null {
    return this.files.get(rel) ?? null;
  }

  list(rel: string): string[] | null {
    if (!this.dirs.has(rel)) return null;
    const prefix = rel === '' ? '' : rel + '/';
    const names = new Set<string>();
    for (const p of [...this.files.keys(), ...this.dirs]) {
      if (p !== rel && p.startsWith(prefix)) {
        const rest = p.slice(prefix.length);
        if (rest !== '' && !rest.includes('/')) names.add(rest);
      }
    }
    return [...names].sort();
  }

  write(rel: string, bytes: Uint8Array): boolean {
    if (!this.dirs.has(parentOf(rel)) || this.dirs.has(rel)) return false;
    this.files.set(rel, bytes.slice());
    return true;
  }

  mkdir(rel: string): boolean {
    if (this.dirs.has(rel) || this.files.has(rel) || !this.dirs.has(parentOf(rel))) return false;
    this.dirs.add(rel);
    return true;
  }

  unlink(rel: string): boolean {
    return this.files.delete(rel);
  }

  rename(from: string, to: string): boolean {
    const f = this.files.get(from);
    if (!f || !this.dirs.has(parentOf(to)) || this.dirs.has(to)) return false;
    this.files.delete(from);
    this.files.set(to, f);
    return true;
  }
}

let tmpSerial = 0;

/** A directory on the local file system. Writes are refused unless `writable`. */
export class NodeDisk implements WritableDisk {
  readonly root: string;
  readonly writable: boolean;

  constructor(root: string, options: { writable?: boolean } = {}) {
    this.root = nodePath.resolve(root);
    this.writable = options.writable ?? false;
  }

  #abs(rel: string): string {
    if (rel.split('/').some((s) => s === '..')) throw new Error(`path escapes the root: ${rel}`);
    return rel === '' ? this.root : nodePath.join(this.root, ...rel.split('/'));
  }

  stat(rel: string): DiskStat | null {
    const abs = this.#abs(rel);
    let st: fs.Stats | undefined;
    try {
      st = fs.statSync(abs, { throwIfNoEntry: false });
    } catch {
      return null;
    }
    if (!st) return null;
    if (st.isDirectory()) return { kind: 'dir', size: 0, mtime: Math.floor(st.mtimeMs / 1000) };
    if (st.isFile()) return { kind: 'file', size: st.size, mtime: Math.floor(st.mtimeMs / 1000) };
    return null;
  }

  read(rel: string): Uint8Array | null {
    const abs = this.#abs(rel);
    try {
      const b = fs.readFileSync(abs);
      return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    } catch {
      return null;
    }
  }

  list(rel: string): string[] | null {
    const abs = this.#abs(rel);
    try {
      return fs.readdirSync(abs).sort();
    } catch {
      return null;
    }
  }

  /** `f` runs only if writable; the paths it uses must already have been checked by #abs. */
  #mutate(f: () => void): boolean {
    if (!this.writable) return false;
    try {
      f();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Whole, atomically: written under a temporary name in the same directory and renamed over the
   * file, so that a reader (another session, another process) never sees half a file and a
   * failure leaves the old one.
   */
  write(rel: string, bytes: Uint8Array): boolean {
    const abs = this.#abs(rel);
    const tmp = `${abs}.${process.pid}-${++tmpSerial}.tmp`;
    const ok = this.#mutate(() => {
      fs.writeFileSync(tmp, bytes);
      fs.renameSync(tmp, abs);
    });
    if (!ok && this.writable) this.#mutate(() => fs.rmSync(tmp, { force: true }));
    return ok;
  }

  mkdir(rel: string): boolean {
    const abs = this.#abs(rel);
    return this.#mutate(() => fs.mkdirSync(abs));
  }

  unlink(rel: string): boolean {
    const abs = this.#abs(rel);
    return this.#mutate(() => fs.unlinkSync(abs));
  }

  rename(from: string, to: string): boolean {
    const a = this.#abs(from);
    const b = this.#abs(to);
    return this.#mutate(() => fs.renameSync(a, b));
  }
}
