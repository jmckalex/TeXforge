/**
 * DirFs: a simple EngineFs for tests and tools. Not the core's VFS (packages/core/src/vfs), but
 * the same contract (packages/protocol/src/engine.ts) with the same rules where they matter to
 * an engine run (docs/05-vfs-and-journal.md §2-3):
 *
 *  - the world is read-only directories on disk, mounted at paths of the engine's namespace
 *    (`mounts`), shadowed by in-memory files (`files`, changeable with setFile and deleteFile);
 *  - what the engine writes goes to an overlay in memory, never to disk; a path the run has
 *    written reads back from the overlay; opening for writing truncates the overlay's copy,
 *    never the file it shadows;
 *  - a read handle is bound at open to its layer (overlay, file or disk) and reads that layer's
 *    current content, so after a rollback it continues in the current version of the file;
 *  - texInput handles are read by `readLine`, one line per call, and the handle keeps the
 *    frontier; every line handed out is recorded in `lines`;
 *  - `mark` and `rollback` save and restore the overlay and the handle table, which is what a
 *    checkpoint needs from the VFS side (the core's Timeline does this for real).
 */
import fs from 'node:fs';
import nodePath from 'node:path';
import type { EngineFs, FileStat, Handle, OpenFlags, StatReason } from '@texforge/protocol';
import { Errno } from '@texforge/protocol';

export interface DirFsOptions {
  /** Read-only directories on disk, by mount path: `{ '/t/0': '/path/to/texmf' }`. */
  mounts?: Record<string, string>;
  /** Files by absolute path. They shadow the mounts. */
  files?: Record<string, string | Uint8Array>;
  /** Directories that exist even when empty (mount points such as /p, /v, /tmp). */
  dirs?: string[];
  /** The modification time reported for in-memory and written files. Default 2025-01-01. */
  mtime?: number;
}

type Layer = 'overlay' | 'file' | 'disk';

interface HandleState {
  path: string;
  flags: OpenFlags;
  /** Where reads come from, bound at open. Writes always go to the overlay. */
  layer: Layer;
  /** The frontier of a texInput handle: the offset of the first byte not yet handed out. */
  pos: number;
}

interface OverlayFile {
  data: Uint8Array;
  length: number;
}

/** One line handed to the engine. */
export interface LineRead {
  handle: Handle;
  path: string;
  /** Offset of the line's first byte. */
  start: number;
  /** The frontier after it: the offset after its terminator. */
  end: number;
  /** The line as handed out, without its terminator. */
  bytes: Uint8Array;
  terminated: boolean;
}

/** One stat, as asked. */
export interface StatRecord {
  path: string;
  reason: StatReason;
  found: boolean;
}

export interface DirFsMark {
  overlay: Map<string, Uint8Array>;
  handles: Map<Handle, HandleState>;
  nextHandle: number;
  lines: number;
}

const diskCache = new Map<string, Uint8Array>();
const enc = new TextEncoder();
const bytesOf = (d: string | Uint8Array) => (typeof d === 'string' ? enc.encode(d) : d);

function norm(p: string): string {
  const n = nodePath.posix.normalize(p);
  return n.length > 1 && n.endsWith('/') ? n.slice(0, -1) : n;
}

export class DirFs implements EngineFs {
  readonly lines: LineRead[] = [];
  readonly stats: StatRecord[] = [];
  /** Paths opened with texInput, in order. */
  readonly texInputs: string[] = [];
  private readonly mounts: [string, string][];
  private readonly files = new Map<string, Uint8Array>();
  private readonly overlay = new Map<string, OverlayFile>();
  private readonly dirs = new Set<string>();
  private handles = new Map<Handle, HandleState>();
  private nextHandle = 1;
  private readonly mtime: number;

  constructor(opts: DirFsOptions = {}) {
    this.mounts = Object.entries(opts.mounts ?? {})
      .map(([m, d]): [string, string] => [norm(m), d])
      .sort((a, b) => b[0].length - a[0].length);
    for (const [p, d] of Object.entries(opts.files ?? {})) this.files.set(norm(p), bytesOf(d));
    for (const d of opts.dirs ?? []) this.dirs.add(norm(d));
    this.mtime = opts.mtime ?? 1735689600;
  }

  // ------------------------------------------------------------ the world, as a test changes it

  setFile(path: string, data: string | Uint8Array): void {
    this.files.set(norm(path), bytesOf(data));
  }

  deleteFile(path: string): void {
    this.files.delete(norm(path));
  }

  /** What the run has written to `path`, or undefined. */
  written(path: string): Uint8Array | undefined {
    const o = this.overlay.get(norm(path));
    return o ? o.data.slice(0, o.length) : undefined;
  }

  /** Every written path and its bytes. */
  outputs(): Map<string, Uint8Array> {
    const m = new Map<string, Uint8Array>();
    for (const [p, o] of this.overlay) m.set(p, o.data.slice(0, o.length));
    return m;
  }

  /** The current bytes of every file directly in `dir` (overlay, then files; not mounts), by name. */
  contents(dir: string): Map<string, Uint8Array> {
    const prefix = norm(dir) + '/';
    const m = new Map<string, Uint8Array>();
    const add = (p: string, d: Uint8Array) => {
      if (p.startsWith(prefix) && !p.slice(prefix.length).includes('/')) m.set(p.slice(prefix.length), d);
    };
    for (const [p, d] of this.files) add(p, d.slice());
    for (const [p, o] of this.overlay) add(p, o.data.slice(0, o.length));
    return m;
  }

  /** Make the overlay the next generation: written files become ordinary files; the overlay empties. */
  promoteOverlay(filter: (path: string) => boolean = () => true): void {
    for (const [p, o] of this.overlay) if (filter(p)) this.files.set(p, o.data.slice(0, o.length));
    this.overlay.clear();
  }

  openHandles(): number {
    return this.handles.size;
  }

  /** The path a handle was opened on, or undefined if it is not open. */
  pathOf(handle: Handle): string | undefined {
    return this.handles.get(handle)?.path;
  }

  /** The lines handed out from `path`, in order. */
  linesOf(path: string): LineRead[] {
    const p = norm(path);
    return this.lines.filter((l) => l.path === p);
  }

  mark(): DirFsMark {
    const overlay = new Map<string, Uint8Array>();
    for (const [p, o] of this.overlay) overlay.set(p, o.data.slice(0, o.length));
    const handles = new Map<Handle, HandleState>();
    for (const [h, s] of this.handles) handles.set(h, { ...s, flags: { ...s.flags } });
    return { overlay, handles, nextHandle: this.nextHandle, lines: this.lines.length };
  }

  rollback(m: DirFsMark): void {
    this.overlay.clear();
    for (const [p, d] of m.overlay) this.overlay.set(p, { data: d.slice(), length: d.length });
    this.handles = new Map();
    for (const [h, s] of m.handles) this.handles.set(h, { ...s, flags: { ...s.flags } });
    this.nextHandle = m.nextHandle;
    this.lines.length = m.lines;
  }

  // ------------------------------------------------------------ resolution

  private diskPath(path: string): string | null {
    for (const [m, d] of this.mounts) {
      if (path === m) return d;
      if (path.startsWith(m + '/')) return nodePath.join(d, path.slice(m.length + 1));
    }
    return null;
  }

  private isVirtualDir(path: string): boolean {
    if (path === '/' || this.dirs.has(path)) return true;
    const prefix = path + '/';
    for (const [m] of this.mounts) if (m === path || m.startsWith(prefix)) return true;
    for (const p of this.files.keys()) if (p.startsWith(prefix)) return true;
    for (const p of this.overlay.keys()) if (p.startsWith(prefix)) return true;
    for (const d of this.dirs) if (d.startsWith(prefix)) return true;
    return false;
  }

  private layerOf(path: string): Layer | 'dir' | null {
    if (this.overlay.has(path)) return 'overlay';
    if (this.files.has(path)) return 'file';
    if (this.isVirtualDir(path)) return 'dir';
    const dp = this.diskPath(path);
    if (dp) {
      try {
        const st = fs.statSync(dp);
        return st.isDirectory() ? 'dir' : 'disk';
      } catch {
        return null;
      }
    }
    return null;
  }

  private content(path: string, layer: Layer): Uint8Array | null {
    if (layer === 'overlay') {
      const o = this.overlay.get(path);
      return o ? o.data.subarray(0, o.length) : null;
    }
    if (layer === 'file') return this.files.get(path) ?? null;
    const dp = this.diskPath(path);
    if (!dp) return null;
    let d = diskCache.get(dp);
    if (!d) {
      try {
        d = new Uint8Array(fs.readFileSync(dp));
      } catch {
        return null;
      }
      diskCache.set(dp, d);
    }
    return d;
  }

  // ------------------------------------------------------------ EngineFs

  stat(path: string, reason: StatReason): FileStat | null {
    const p = norm(path);
    const layer = this.layerOf(p);
    this.stats.push({ path: p, reason, found: layer !== null });
    if (layer === null) return null;
    if (layer === 'dir') return { kind: 'dir', size: 0, mtime: this.mtime };
    if (layer === 'disk') {
      const st = fs.statSync(this.diskPath(p)!);
      // st.mtime, not st.mtimeMs: Node rounds the Date to the millisecond, and Emscripten's NODEFS
      // (the reference engines' file system) takes its seconds from that Date.
      return { kind: 'file', size: st.size, mtime: Math.floor(st.mtime.getTime() / 1000) };
    }
    return { kind: 'file', size: this.content(p, layer)!.length, mtime: this.mtime };
  }

  readdir(path: string): string[] | null {
    const p = norm(path);
    if (this.layerOf(p) !== 'dir') return null;
    const names = new Set<string>();
    const prefix = p === '/' ? '/' : p + '/';
    const child = (q: string) => {
      if (q.startsWith(prefix) && q.length > prefix.length) names.add(q.slice(prefix.length).split('/')[0]!);
    };
    for (const [m] of this.mounts) child(m);
    for (const q of this.files.keys()) child(q);
    for (const q of this.overlay.keys()) child(q);
    for (const q of this.dirs) child(q);
    const dp = this.diskPath(p);
    if (dp) {
      try {
        for (const n of fs.readdirSync(dp)) names.add(n);
      } catch {
        /* not on disk */
      }
    }
    return [...names].sort();
  }

  open(path: string, flags: OpenFlags): number {
    const p = norm(path);
    const layer = this.layerOf(p);
    if (layer === 'dir') return -Errno.EISDIR;
    if (flags.write) {
      if (layer === null && !flags.create) return -Errno.ENOENT;
      if (!this.isVirtualDir(nodePath.posix.dirname(p)) && this.layerOf(nodePath.posix.dirname(p)) !== 'dir') {
        return -Errno.ENOENT;
      }
      if (flags.truncate || layer === null) {
        this.overlay.set(p, { data: new Uint8Array(4096), length: 0 });
      } else if (layer !== 'overlay') {
        const c = this.content(p, layer)!;
        const data = new Uint8Array(Math.max(4096, c.length));
        data.set(c);
        this.overlay.set(p, { data, length: c.length });
      }
    } else if (layer === null) {
      return -Errno.ENOENT;
    }
    const h = this.nextHandle++;
    this.handles.set(h, { path: p, flags: { ...flags }, layer: flags.write ? 'overlay' : (layer as Layer), pos: 0 });
    if (flags.texInput) this.texInputs.push(p);
    return h;
  }

  close(handle: Handle): void {
    this.handles.delete(handle);
  }

  private state(handle: Handle): HandleState {
    const s = this.handles.get(handle);
    if (!s) throw new Error(`DirFs: no handle ${handle}`);
    return s;
  }

  read(handle: Handle, into: Uint8Array, position: number): number {
    const s = this.state(handle);
    const c = this.content(s.path, s.layer);
    if (!c) return -Errno.EIO;
    if (position >= c.length) return 0;
    const n = Math.min(into.length, c.length - position);
    into.set(c.subarray(position, position + n));
    return n;
  }

  readLine(handle: Handle, into: Uint8Array): number {
    const s = this.state(handle);
    const c = this.content(s.path, s.layer);
    if (!c) return -Errno.EIO;
    const start = s.pos;
    if (start >= c.length) return -1;
    let t = start;
    while (t < c.length && c[t] !== 0x0a && c[t] !== 0x0d) t++;
    const n = t - start;
    if (n > into.length) return -2;
    let end = t;
    if (t < c.length) end = c[t] === 0x0d && c[t + 1] === 0x0a ? t + 2 : t + 1;
    into.set(c.subarray(start, t));
    s.pos = end;
    this.lines.push({ handle, path: s.path, start, end, bytes: c.slice(start, t), terminated: t < c.length });
    return n;
  }

  write(handle: Handle, from: Uint8Array, position: number): number {
    const s = this.state(handle);
    if (!s.flags.write) return -Errno.EBADF;
    const o = this.overlay.get(s.path);
    if (!o) return -Errno.EIO;
    const end = position + from.length;
    if (end > o.data.length) {
      const data = new Uint8Array(Math.max(end, o.data.length * 2));
      data.set(o.data.subarray(0, o.length));
      o.data = data;
    }
    if (position > o.length) o.data.fill(0, o.length, position);
    o.data.set(from, position);
    o.length = Math.max(o.length, end);
    return from.length;
  }

  size(handle: Handle): number {
    const s = this.state(handle);
    return this.content(s.path, s.layer)?.length ?? 0;
  }

  truncate(handle: Handle, size: number): number {
    const s = this.state(handle);
    const o = this.overlay.get(s.path);
    if (!s.flags.write || !o) return -Errno.EBADF;
    if (size < o.length) o.length = size;
    return 0;
  }

  unlink(path: string): number {
    const p = norm(path);
    if (this.overlay.delete(p)) return 0;
    if (this.dirs.has(p)) {
      // A directory made by mkdir (LuaTeX's lfs.rmdir, os.remove): only if nothing is in it.
      const pre = p + '/';
      for (const q of [...this.files.keys(), ...this.overlay.keys(), ...this.dirs]) if (q.startsWith(pre)) return -Errno.ENOTEMPTY;
      this.dirs.delete(p);
      return 0;
    }
    return this.layerOf(p) === null ? -Errno.ENOENT : -Errno.EROFS;
  }

  rename(from: string, to: string): number {
    const f = norm(from);
    const o = this.overlay.get(f);
    if (!o) return this.layerOf(f) === null ? -Errno.ENOENT : -Errno.EROFS;
    this.overlay.delete(f);
    this.overlay.set(norm(to), o);
    return 0;
  }

  mkdir(path: string): number {
    const p = norm(path);
    if (this.layerOf(p) !== null) return -Errno.EEXIST;
    this.dirs.add(p);
    return 0;
  }
}
