/**
 * TFFS: the Emscripten file-system back end that forwards every operation to an EngineFs
 * (docs/04-engine-abi.md §4.2). Mounted at /p, /t, /v and /tmp; MEMFS keeps only the mount
 * points, /dev and the program's own path.
 *
 * Two departures from Emscripten's usual back ends, both for the journal's sake:
 *
 *  - Nodes are never cached. Emscripten keeps looked-up nodes in a name table and would then
 *    answer later lookups itself; after a rollback the engine would look up the same path again
 *    and the VFS would not hear of it, so a journal truncated by the rollback would miss the
 *    dependence. TFFS nodes are kept out of the table (see `install`), so every lookup reaches
 *    `EngineFs.stat`.
 *  - A lookup is a 'probe' (existence and kind only). Only a getattr that the engine has marked
 *    with tf_stat_hint (patch 0016: \pdffilesize, \pdffilemoddate) is a 'full' stat, or a
 *    'digits' stat if patch 0015 showed that only the size's number of digits can matter.
 *
 * Positions: the VFS keeps the read position of a texInput handle (its frontier) itself, since
 * only it knows the length of each line's terminator; every other stream's position lives in the
 * Emscripten stream and is saved with the host state.
 *
 * Duplicated descriptors (dup, dup2, dup3) share the VFS handle of the stream they copy, and the
 * handle is closed when the last of them is: musl's freopen() opens the new file, dup3()s it onto
 * the old descriptor and closes the new one, and Lua's loadfile freopen()s every precompiled
 * chunk (luaotfload's .luc caches).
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

/** Set by the engine through its imports just before the operation they describe. */
export interface TffsHints {
  /** The next open is of TeX source, to be read by lines (patch 0004). */
  texInput: boolean;
  /** The next getattr observes size and time (patch 0016). */
  fullStat: boolean;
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

export function createTffs(FS: EmFS, fs: EngineFs, hints: TffsHints): Tffs {
  const err = (errno: number) => new FS.ErrnoError(errno);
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
      const reason: StatReason = !hints.fullStat ? 'probe' : hints.digitsPath === node.tfPath ? 'digits' : 'full';
      hints.fullStat = false;
      hints.digitsPath = null;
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
