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
  /**
   * Why the last `read` of `rel` gave null though a file is there: the host's error code
   * (`EACCES`, `EPERM`, `ETIMEDOUT` …, or `NOT_LOCAL`, a cloud provider's file not on this
   * computer yet); null if it was read, or is not a file. `unreadableReason` words it. Optional: a
   * source without it never fails so.
   */
  failure?(rel: string): string | null;
}

/** `DiskSource.failure` of a cloud provider's file whose bytes are not on this computer yet (NodeDisk). */
export const NOT_LOCAL = 'NOT_LOCAL';

/**
 * The code of a read error that leaves a file there but unread, or null for one that means there
 * is no file to read (`ENOENT`, `ENOTDIR`, `EISDIR`, a loop of links, a name too long).
 */
export function readFailureCode(err: unknown): string | null {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code !== 'string') return 'EIO';
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR' || code === 'ELOOP' || code === 'ENAMETOOLONG' ? null : code;
}

/** Why a file cannot be read (`DiskSource.failure`), in plain words, for a message. */
export function unreadableReason(code: string): string {
  switch (code) {
    case 'EACCES':
      return "permission denied (the file's permissions do not let you read it)";
    case 'EPERM':
      return 'macOS did not allow TeXforge to read it (a protected folder, or a file only some programs may read)';
    case NOT_LOCAL:
      return 'it is kept online by a cloud service and is not on this computer yet';
    case 'ETIMEDOUT':
    case 'EDEADLK':
    case 'ECANCELED':
    case 'ENETDOWN':
    case 'ENETUNREACH':
    case 'EHOSTUNREACH':
    case 'ENOTCONN':
    case 'ESTALE':
      return `it could not be fetched (${code}): it may be kept online by a cloud service, or be on a network disk that did not answer`;
    case 'EIO':
      return 'the disk reported an error while reading it (EIO)';
    case 'EBUSY':
    case 'EAGAIN':
      return `it is busy or locked by another program (${code})`;
    default:
      return `the system refused to read it (${code})`;
  }
}

/** What a reader of an unreadable file can do about it, in plain words (`DiskSource.failure`'s code). */
export function unreadableHelp(code: string): string {
  switch (code) {
    case 'EACCES':
      return "Give yourself permission to read it: in the Finder, File → Get Info, under Sharing & Permissions; or in Terminal, chmod u+r and the file's path.";
    case 'EPERM':
      return 'If it is in a protected folder (Desktop, Documents, Downloads, a removable or network volume, iCloud Drive), allow TeXforge in System Settings → Privacy & Security → Files and Folders, or Full Disk Access.';
    case NOT_LOCAL:
      return 'TeXforge has asked for it in the background, without waiting; the document is typeset again when it has come. To keep it on this computer, choose Download Now or Keep Downloaded in the Finder.';
    default:
      return "Make sure it can be opened in another program: download it in the Finder if it is kept online, or check the disk or the network connection.";
  }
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

/**
 * A session's view of a shared cache tree (/v, docs/04 §10): `base` read and never written, the
 * session's own writes kept in memory over it. The cache tree is written only by preparation jobs
 * (fixed code on fixed inputs: host/prepare.ts and its in-thread fallbacks); a document's runs see
 * it through one of these, so what they write lasts as long as the session, is seen by no other
 * session and never reaches the disk. A file removed or renamed away is hidden from this view
 * only. Only files are renamed: a rename of a directory is refused (nothing that writes the cache
 * tree renames one).
 */
export class OverlayDisk implements WritableDisk {
  readonly base: DiskSource;
  readonly #files = new Map<string, { bytes: Uint8Array; mtime: number }>();
  /** Directories made here, with their time. */
  readonly #dirs = new Map<string, number>();
  /** Entries of `base` removed or renamed away in this view. */
  readonly #gone = new Set<string>();

  constructor(base: DiskSource) {
    this.base = base;
  }

  /** What this view holds of its own, files and directories (tests). */
  get written(): string[] {
    return [...this.#files.keys(), ...this.#dirs.keys()].sort();
  }

  /** `rel` or a directory above it was removed in this view. */
  #hidden(rel: string): boolean {
    if (this.#gone.size === 0) return false;
    for (let p = rel; ; p = parentOf(p)) {
      if (this.#gone.has(p)) return true;
      if (p === '') return false;
    }
  }

  #baseStat(rel: string): DiskStat | null {
    return this.#hidden(rel) ? null : this.base.stat(rel);
  }

  #parentIsDir(rel: string): boolean {
    const p = parentOf(rel);
    return p === '' || this.stat(p)?.kind === 'dir';
  }

  stat(rel: string): DiskStat | null {
    const f = this.#files.get(rel);
    if (f) return { kind: 'file', size: f.bytes.length, mtime: f.mtime };
    const d = this.#dirs.get(rel);
    if (d !== undefined) return { kind: 'dir', size: 0, mtime: d };
    return this.#baseStat(rel);
  }

  read(rel: string): Uint8Array | null {
    const f = this.#files.get(rel);
    if (f) return f.bytes;
    return this.#dirs.has(rel) || this.#hidden(rel) ? null : this.base.read(rel);
  }

  failure(rel: string): string | null {
    return this.#files.has(rel) || this.#hidden(rel) ? null : (this.base.failure?.(rel) ?? null);
  }

  list(rel: string): string[] | null {
    const below = this.#hidden(rel) ? null : this.base.list(rel);
    if (below === null && !this.#dirs.has(rel)) return null;
    const prefix = rel === '' ? '' : rel + '/';
    const names = new Set((below ?? []).filter((n) => !this.#gone.has(prefix + n)));
    for (const p of [...this.#files.keys(), ...this.#dirs.keys()]) {
      if (p.startsWith(prefix) && p !== rel && !p.slice(prefix.length).includes('/')) names.add(p.slice(prefix.length));
    }
    return [...names].sort();
  }

  write(rel: string, bytes: Uint8Array): boolean {
    if (!this.#parentIsDir(rel) || this.stat(rel)?.kind === 'dir') return false;
    this.#files.set(rel, { bytes: bytes.slice(), mtime: Math.floor(Date.now() / 1000) });
    this.#gone.delete(rel);
    return true;
  }

  mkdir(rel: string): boolean {
    if (this.stat(rel) !== null || !this.#parentIsDir(rel)) return false;
    this.#dirs.set(rel, Math.floor(Date.now() / 1000));
    this.#gone.delete(rel);
    return true;
  }

  /** A file, or an empty directory. */
  unlink(rel: string): boolean {
    const st = this.stat(rel);
    if (!st || (st.kind === 'dir' && (this.list(rel)?.length ?? 0) > 0)) return false;
    this.#files.delete(rel);
    this.#dirs.delete(rel);
    if (this.#baseStat(rel)) this.#gone.add(rel);
    return true;
  }

  rename(from: string, to: string): boolean {
    const st = this.stat(from);
    if (st?.kind !== 'file' || !this.#parentIsDir(to) || this.stat(to)?.kind === 'dir') return false;
    const bytes = this.read(from);
    if (!bytes) return false;
    this.#files.set(to, { bytes, mtime: st.mtime });
    this.#gone.delete(to);
    this.#files.delete(from);
    if (this.#baseStat(from)) this.#gone.add(from);
    return true;
  }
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

  /** Files that are there but cannot be read, with the host's error code (`failure`). For tests. */
  readonly unreadable = new Map<string, string>();

  read(rel: string): Uint8Array | null {
    if (this.unreadable.has(rel)) return null;
    return this.files.get(rel) ?? null;
  }

  failure(rel: string): string | null {
    return this.files.has(rel) ? (this.unreadable.get(rel) ?? null) : null;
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

export interface NodeDiskOptions {
  writable?: boolean;
  /**
   * A file a cloud provider keeps online and has not put on this computer (macOS shows it with
   * bytes but no blocks: iCloud Drive's, Dropbox's, OneDrive's placeholders): reading it would
   * wait, perhaps long, for its download, so it is not read now but fetched in the background.
   * Meanwhile `read` gives null and `failure` says `NOT_LOCAL`; this is called with its path when
   * it has come, or failed to, so that the owner looks at it again (Session.outsideChanged).
   * Without it such a file is read as any other.
   */
  onFetched?: (rel: string) => void;
  /**
   * The platform whose file system this is (default: this computer's). On Windows a file's blocks
   * say nothing of where it is: NTFS keeps a small file inside its own record, and Node reports
   * no blocks for it, so every small file looked like a cloud provider's placeholder and was read
   * as empty first (found in the Windows VM, 2026-12-20). There, files are read as any other.
   */
  platform?: NodeJS.Platform;
}

/** A background fetch of a file not on this computer (`NodeDiskOptions.onFetched`), by the file's stamp then. */
interface Fetch {
  readonly stamp: string;
  state: 'pending' | 'done' | 'failed';
  code?: string;
}

/** Read one byte of `abs` off the main thread, which brings the whole file to this computer; null or the error code. */
async function fetchFile(abs: string): Promise<string | null> {
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(abs, 'r');
    await fh.read(Buffer.alloc(1), 0, 1, 0);
    return null;
  } catch (e) {
    return readFailureCode(e) ?? 'ENOENT';
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** A directory on the local file system. Writes are refused unless `writable`. */
export class NodeDisk implements WritableDisk {
  readonly root: string;
  readonly writable: boolean;
  /** The last read error of a file that is there, by path (`failure`). */
  readonly #failures = new Map<string, string>();
  readonly #onFetched: ((rel: string) => void) | null;
  readonly #fetches = new Map<string, Fetch>();

  constructor(root: string, options: NodeDiskOptions = {}) {
    this.root = nodePath.resolve(root);
    this.writable = options.writable ?? false;
    // Windows: blocks tell nothing (NodeDiskOptions.platform), so no file is taken for a placeholder
    this.#onFetched = (options.platform ?? process.platform) === 'win32' ? null : (options.onFetched ?? null);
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
      if (this.#onFetched && this.#notLocal(rel, abs)) return null;
      const b = fs.readFileSync(abs);
      this.#failures.delete(rel);
      return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    } catch (e) {
      const code = readFailureCode(e);
      if (code) this.#failures.set(rel, code);
      else this.#failures.delete(rel);
      return null;
    }
  }

  failure(rel: string): string | null {
    return this.#failures.get(rel) ?? null;
  }

  /**
   * Whether `rel` is a file a cloud provider has not put on this computer, not to be read now
   * (`NodeDiskOptions.onFetched`): bytes but no blocks, unless a fetch of it as it is now has
   * already come (a file system that counts no blocks at all is then read as usual).
   */
  #notLocal(rel: string, abs: string): boolean {
    const st = fs.statSync(abs, { throwIfNoEntry: false });
    if (!st || !st.isFile() || st.size === 0 || st.blocks > 0) return false;
    const stamp = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`;
    const known = this.#fetches.get(rel);
    if (known?.stamp === stamp) {
      if (known.state === 'done') return false;
      this.#failures.set(rel, known.state === 'pending' ? NOT_LOCAL : (known.code ?? 'EIO'));
      return true;
    }
    const f: Fetch = { stamp, state: 'pending' };
    this.#fetches.set(rel, f);
    this.#failures.set(rel, NOT_LOCAL);
    void fetchFile(abs).then((code) => {
      if (this.#fetches.get(rel) !== f) return;
      f.state = code === null ? 'done' : 'failed';
      if (code !== null) f.code = code;
      this.#onFetched?.(rel);
    });
    return true;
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

  /** A file, or an empty directory (the engine's rmdir comes here too: fontconfig's lock directories). */
  unlink(rel: string): boolean {
    const abs = this.#abs(rel);
    return this.#mutate(() => (fs.lstatSync(abs).isDirectory() ? fs.rmdirSync(abs) : fs.unlinkSync(abs)));
  }

  rename(from: string, to: string): boolean {
    const a = this.#abs(from);
    const b = this.#abs(to);
    return this.#mutate(() => fs.renameSync(a, b));
  }
}
