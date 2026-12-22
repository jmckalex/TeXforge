/**
 * TFFS: the Emscripten file-system back end that forwards every operation to an EngineFs
 * (docs/04-engine-abi.md §4.2). Mounted at /p, /t, /v and /tmp; MEMFS keeps only the mount
 * points, /dev and the program's own path.
 *
 * The way down (`way`): when the engine works in the project folder at its host path, TFFS is
 * mounted at the top of that path and the folders from there down to the working directory are
 * known to be directories: a lookup of one, and a getattr of one above the working directory,
 * are answered here and never reach the VFS (the journal holds nothing about them, as when they
 * were MEMFS directories). Every other name in them is looked up like any name: a file beside the
 * way (`../preamble.tex`, a picture two folders up) is a file, and one made after the engine
 * started is found.
 *
 * Two departures from Emscripten's usual back ends, both for the journal's sake:
 *
 *  - Nodes are never cached. Emscripten keeps looked-up nodes in a name table and would then
 *    answer later lookups itself; after a rollback the engine would look up the same path again
 *    and the VFS would not hear of it, so a journal truncated by the rollback would miss the
 *    dependence. TFFS nodes are kept out of the table (see `install`), so every lookup reaches
 *    `EngineFs.stat`.
 *  - A lookup is a 'probe' (existence and kind only). Only a getattr that the engine has marked
 *    with tf_stat_hint (patch 0016: \pdffilesize, \pdffilemoddate) is a 'full' stat, a 'size'
 *    stat if it was marked as observing the size only (patch 0061), or a 'digits' stat if patch
 *    0015 showed that only the size's number of digits can matter.
 *
 * Positions: the VFS keeps the read position of a texInput handle (its frontier) itself, since
 * only it knows the length of each line's terminator; every other stream's position lives in the
 * Emscripten stream and is saved with the host state.
 *
 * Duplicated descriptors (dup, dup2, dup3) share the VFS handle of the stream they copy, and the
 * handle is closed when the last of them is: musl's freopen() opens the new file, dup3()s it onto
 * the old descriptor and closes the new one, and Lua's loadfile freopen()s every precompiled
 * chunk (luaotfload's .luc caches).
 *
 * mmap (XeTeX's ICU maps its data file, icudt*.dat; FreeType maps every font file it opens): a
 * private copy of the file's bytes, read through the VFS into memory from the engine's malloc,
 * which munmap frees (Emscripten's emscripten_builtin_free is the same allocator's free). A shared
 * writable mapping is refused (ENODEV): nothing would write it back.
 *
 * A read-only mapping of a whole TeX-tree file (`/t/…`) is shared while it lasts: a mapping of a
 * file already mapped is the same copy (`allocated: false`, so Emscripten's munmap leaves it),
 * counted, and the last munmap frees it (engine.ts wraps munmap to say so). FreeType maps a font
 * file again for each face and size XeTeX loads, and xdvipdfmx again for each page: a 26 MB CJK
 * collection was mapped 38 times in a two-page document, ten copies at once, 260 MiB of the
 * instance's memory for good. A scan that maps and unmaps one file after another keeps no more
 * than before. A tree file cannot change while the tree stands, and nothing writes a read-only
 * mapping. The copies and their counts are host state (`mappings`): a restore puts back the list
 * as it was when the checkpoint was taken, with the memory that holds them.
 */
import type { EngineFs, FileStat, OpenFlags, StatReason } from '@texforge/protocol';
import { Errno } from '@texforge/protocol';
import type { EmFS, EmNode, EmStream } from './emscripten.ts';

const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
export const DIR_MODE = S_IFDIR | 0o777;
export const FILE_MODE = S_IFREG | 0o666;

const O_ACCMODE = 3;
const O_RDONLY = 0;
const O_WRONLY = 1;
const O_RDWR = 2;
const O_CREAT = 0o100;
const O_APPEND = 0o2000;
const PROT_WRITE = 2;
const MAP_SHARED = 1;

/** Set by the engine through its imports just before the operation they describe. */
export interface TffsHints {
  /** The next open is of TeX source, to be read by lines (patch 0004). */
  texInput: boolean;
  /** The next getattr observes size and time (patch 0016). */
  fullStat: boolean;
  /** With fullStat: only its size (tf_stat_hint(2), patch 0061). */
  sizeStat: boolean;
  /**
   * With fullStat: the path whose size only matters for its number of digits (patch 0015), so
   * that its getattr has reason 'digits'. Bound to the path, so that it cannot reach another stat.
   */
  digitsPath: string | null;
}

export interface Tffs {
  /** The object to pass to FS.mount. */
  type: object;
  stream_ops: object;
  /** Emscripten open flags for a stream restored from the host state. */
  rawFlags(flags: OpenFlags): number;
  /** A node for a stream restored from the host state; it is not in the directory tree. */
  detachedNode(): EmNode;
  /** After the stream table was rebuilt from a host state: the VFS handles of its streams, one per stream. */
  resetShared(handles: number[]): void;
  /** The shared read-only mappings of tree files: path, address, length (host state). */
  mappings(): TffsMapping[];
  /** After a restore: the shared mappings as they were when the state was taken. */
  setMappings(list: readonly TffsMapping[]): void;
  /** A munmap of `ptr` succeeded: one mapping fewer of a shared copy (engine.ts wraps munmap). */
  unmapped(ptr: number): void;
}

export interface TffsMapping {
  path: string;
  /** The copy in the engine's heap. */
  ptr: number;
  length: number;
  /** Its mappings not yet unmapped. */
  refs: number;
}

/** The engine's heap, for mmap: its malloc and its memory as it now is. */
export interface TffsHeap {
  malloc(bytes: number): number;
  free(ptr: number): void;
  bytes(): Uint8Array;
}

function join(dir: string, name: string): string {
  return dir === '/' ? '/' + name : dir + '/' + name;
}

function attr(node: EmNode, st: FileStat) {
  const t = new Date(st.mtime * 1000);
  const size = st.kind === 'dir' ? 4096 : st.size;
  return {
    dev: 1,
    ino: node.id,
    mode: st.kind === 'dir' ? DIR_MODE : FILE_MODE,
    nlink: 1,
    uid: 0,
    gid: 0,
    rdev: 0,
    size,
    atime: t,
    mtime: t,
    ctime: t,
    blksize: 4096,
    blocks: Math.ceil(size / 4096),
  };
}

export function createTffs(FS: EmFS, fs: EngineFs, hints: TffsHints, way: readonly string[] = [], heap?: TffsHeap): Tffs {
  /** The directories on the way down, the working directory (the last) included. */
  const onTheWay = new Set(way);
  /** Those above the working directory: nothing about them is asked of the VFS. */
  const above = new Set(way.slice(0, -1));

  const err = (errno: number) => new FS.ErrnoError(errno);
  /** Read-only whole-file mappings of tree files, one copy each while mapped (mmap below). */
  const mapped = new Map<string, TffsMapping>();
  const check = (r: number) => {
    if (r < 0) throw err(-r);
    return r;
  };

  const makeNode = (parent: EmNode | null, name: string, mode: number, path: string): EmNode => {
    const node = new FS.FSNode(parent, name, mode, 0);
    node.node_ops = node_ops;
    node.stream_ops = stream_ops;
    node.tfPath = path;
    return node;
  };

  const node_ops = {
    getattr(node: EmNode) {
      const reason: StatReason = !hints.fullStat ? 'probe'
        : hints.digitsPath === node.tfPath ? 'digits' : hints.sizeStat ? 'size' : 'full';
      hints.fullStat = false;
      hints.sizeStat = false;
      hints.digitsPath = null;
      if (above.has(node.tfPath!)) return attr(node, { kind: 'dir', size: 0, mtime: 0 });
      const st = fs.stat(node.tfPath!, reason);
      if (!st) throw err(Errno.ENOENT);
      return attr(node, st);
    },
    setattr(node: EmNode, a: { size?: number }) {
      // FS.open truncates (size 0) before it calls stream_ops.open, and strips O_TRUNC from the
      // stream's flags, so the request is remembered here and passed on by the open.
      if (a.size !== undefined) {
        if (a.size !== 0) throw err(Errno.EPERM);
        node.tfTruncate = true;
      }
    },
    lookup(parent: EmNode, name: string) {
      const path = join(parent.tfPath!, name);
      if (onTheWay.has(path)) return makeNode(parent, name, DIR_MODE, path);
      const st = fs.stat(path, 'probe');
      if (!st) throw err(Errno.ENOENT);
      return makeNode(parent, name, st.kind === 'dir' ? DIR_MODE : FILE_MODE, path);
    },
    mknod(parent: EmNode, name: string, mode: number) {
      const path = join(parent.tfPath!, name);
      if (FS.isDir(mode)) {
        check(fs.mkdir(path));
        return makeNode(parent, name, DIR_MODE, path);
      }
      if (!FS.isFile(mode)) throw err(Errno.EPERM);
      // The file comes into being with the open that follows (OpenFlags.create).
      return makeNode(parent, name, FILE_MODE, path);
    },
    rename(node: EmNode, newDir: EmNode, newName: string) {
      const to = join(newDir.tfPath!, newName);
      check(fs.rename(node.tfPath!, to));
      node.tfPath = to;
    },
    unlink(parent: EmNode, name: string) {
      check(fs.unlink(join(parent.tfPath!, name)));
    },
    rmdir(parent: EmNode, name: string) {
      check(fs.unlink(join(parent.tfPath!, name)));
    },
    readdir(node: EmNode) {
      const names = fs.readdir(node.tfPath!);
      if (!names) throw err(Errno.ENOTDIR);
      return ['.', '..', ...names];
    },
    symlink() {
      throw err(Errno.EPERM);
    },
    /**
     * No hard links: EPERM, what POSIX says for a file system without them. Without this node op
     * Emscripten's FS.link answers EMLINK, and fontconfig, which takes its cache lock with link()
     * and falls back to a lock directory only on EPERM, ENOTSUP or EACCES, would never write its
     * cache (XeTeX; core's xetex-var.ts).
     */
    link() {
      throw err(Errno.EPERM);
    },
    readlink() {
      throw err(Errno.EINVAL);
    },
  };

  const handleOf = (stream: EmStream) => {
    const h = stream.tfHandle;
    if (h === undefined || h < 0) throw err(Errno.EBADF);
    return h;
  };

  /** Streams per VFS handle, where more than one (dup'd descriptors). */
  const shared = new Map<number, number>();

  const stream_ops = {
    open(stream: EmStream) {
      const node = stream.node;
      const texInput = hints.texInput;
      hints.texInput = false;
      const truncate = node.tfTruncate === true;
      node.tfTruncate = false;
      if (FS.isDir(node.mode)) {
        stream.tfHandle = -1;   // listed through node_ops.readdir; nothing to open in the VFS
        return;
      }
      const acc = stream.flags & O_ACCMODE;
      const flags: OpenFlags = {
        read: acc === O_RDONLY || acc === O_RDWR,
        write: acc === O_WRONLY || acc === O_RDWR,
        create: (stream.flags & O_CREAT) !== 0,
        truncate,
        append: (stream.flags & O_APPEND) !== 0,
      };
      if (texInput && acc === O_RDONLY) flags.texInput = true;
      stream.tfHandle = check(fs.open(node.tfPath!, flags));
      stream.tfFlags = flags;
    },
    dup(stream: EmStream) {
      const h = stream.tfHandle;
      if (h !== undefined && h >= 0) shared.set(h, (shared.get(h) ?? 1) + 1);
    },
    close(stream: EmStream) {
      const h = stream.tfHandle;
      if (h === undefined || h < 0) return;
      const n = shared.get(h) ?? 1;
      if (n > 2) shared.set(h, n - 1);
      else shared.delete(h);
      if (n === 1) fs.close(h);
    },
    read(stream: EmStream, buffer: Int8Array, offset: number, length: number, position: number) {
      const into = new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length);
      return check(fs.read(handleOf(stream), into, position));
    },
    write(stream: EmStream, buffer: Int8Array, offset: number, length: number, position: number) {
      const from = new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length);
      return check(fs.write(handleOf(stream), from, position));
    },
    llseek(stream: EmStream, offset: number, whence: number) {
      let position = offset;
      if (whence === 1) position += stream.position;
      else if (whence === 2) position += fs.size(handleOf(stream));
      if (position < 0) throw err(Errno.EINVAL);
      return position;
    },
    /** A private copy of `length` bytes from `position` (zeros past the end of the file). */
    mmap(stream: EmStream, length: number, position: number, prot: number, flags: number) {
      if (!heap) throw err(Errno.ENODEV);
      if (prot & PROT_WRITE && flags & MAP_SHARED) throw err(Errno.ENODEV);
      const h = handleOf(stream);
      const path = stream.node?.tfPath;
      const share = !(prot & PROT_WRITE) && position === 0 && path !== undefined && path.startsWith('/t/') && length === fs.size(h);
      const m = share ? mapped.get(path) : undefined;
      if (m && m.length === length) {
        m.refs++;
        return { ptr: m.ptr, allocated: false };
      }
      const ptr = heap.malloc(length);
      if (!ptr) throw err(Errno.ENOMEM);
      const into = heap.bytes().subarray(ptr, ptr + length);
      into.fill(0);
      for (let done = 0; done < length; ) {
        const n = check(fs.read(h, into.subarray(done), position + done));
        if (n === 0) break;
        done += n;
      }
      if (share && !m) {
        mapped.set(path, { path, ptr, length, refs: 1 });
        return { ptr, allocated: false };
      }
      return { ptr, allocated: true };
    },
    msync() {
      return 0;
    },
    /** fstat: by handle, so that it also works on streams restored from a host state. */
    getattr(stream: EmStream) {
      const size = stream.tfHandle !== undefined && stream.tfHandle >= 0 ? fs.size(stream.tfHandle) : 0;
      return attr(stream.node, { kind: FS.isDir(stream.node.mode) ? 'dir' : 'file', size, mtime: 0 });
    },
  };

  const type = {
    mount(mount: { mountpoint: string }) {
      const root = makeNode(null, '/', DIR_MODE, mount.mountpoint);
      return root;
    },
  };

  let detachedParent: EmNode | null = null;
  return {
    type,
    stream_ops,
    rawFlags(flags) {
      const acc = flags.read && flags.write ? O_RDWR : flags.write ? O_WRONLY : O_RDONLY;
      return acc | (flags.create ? O_CREAT : 0) | (flags.append ? O_APPEND : 0);
    },
    detachedNode() {
      detachedParent ??= makeNode(null, '/', DIR_MODE, '');
      return makeNode(detachedParent, '(restored)', FILE_MODE, '');
    },
    resetShared(handles: number[]) {
      shared.clear();
      for (const h of handles) shared.set(h, (shared.get(h) ?? 0) + 1);
      for (const [h, n] of shared) if (n < 2) shared.delete(h);
    },
    /** After a successful munmap (engine.ts): the last mapping of a shared copy frees it. */
    unmapped(ptr: number) {
      for (const m of mapped.values()) {
        if (m.ptr !== ptr) continue;
        if (--m.refs <= 0) {
          mapped.delete(m.path);
          heap?.free(ptr);
        }
        return;
      }
    },
    mappings() {
      return [...mapped.values()].map((m) => ({ ...m }));
    },
    setMappings(list) {
      mapped.clear();
      for (const m of list) mapped.set(m.path, { ...m });
    },
  };
}

/**
 * Keep TFFS nodes out of Emscripten's name table (see the header). FS.createNode and FS.rename
 * add nodes through FS.hashAddNode; nodes of other back ends are cached as usual.
 */
export function keepTffsNodesUncached(FS: EmFS, isTffs: (node: EmNode) => boolean): void {
  const add = FS.hashAddNode.bind(FS);
  FS.hashAddNode = (node: EmNode) => {
    if (!isTffs(node)) add(node);
  };
}
