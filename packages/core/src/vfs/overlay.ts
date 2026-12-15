/**
 * The overlay (docs/05 §3): the files this run has written, in memory, layered over the world.
 *
 * Each written path has a node (an inode: every handle on the path shares it) whose bytes are a
 * stream. A mark records, per node, which stream it had and how long it was, plus which paths
 * existed and which directories the run made. Rollback puts every node back on its marked stream,
 * truncated to the marked length, and removes paths created later.
 *
 * Writes are positional, as on a real file system: each handle writes at its own position, so two
 * write streams on one path interleave exactly as POSIX would interleave them. A write below the
 * length a live mark recorded would destroy bytes the mark needs. Under the default policy the
 * node gets a private copy of its stream first (copy on write), so rollback stays exact; under
 * 'assert' it throws, for tests and for engines that promise never to do it. A truncating open
 * likewise gives the node a fresh stream rather than cutting the marked one.
 */

let nextNodeId = 1;

export class Stream {
  bytes: Uint8Array;
  length: number;
  /** The longest length any live mark recorded for this stream: bytes below it are frozen. */
  frozen = 0;

  constructor(bytes: Uint8Array = new Uint8Array(64), length = 0) {
    this.bytes = bytes;
    this.length = length;
  }

  view(): Uint8Array {
    return this.bytes.subarray(0, this.length);
  }

  /** A stream holding a copy of the first `length` bytes. */
  copy(length = this.length): Stream {
    const n = Math.min(length, this.length);
    const b = new Uint8Array(Math.max(64, length));
    b.set(this.bytes.subarray(0, n));
    return new Stream(b, length);
  }

  ensure(capacity: number): void {
    if (capacity <= this.bytes.length) return;
    const b = new Uint8Array(Math.max(capacity, this.bytes.length * 2));
    b.set(this.bytes.subarray(0, this.length));
    this.bytes = b;
  }
}

export class OverlayNode {
  readonly id = nextNodeId++;
  stream: Stream;

  constructor(stream = new Stream()) {
    this.stream = stream;
  }
}

export type WriteBelowMark = 'copy' | 'assert';

export class WriteBelowMarkError extends Error {}

export interface OverlayMark {
  readonly paths: ReadonlyMap<string, OverlayNode | null>;
  readonly dirs: ReadonlySet<string>;
  readonly streams: ReadonlyMap<OverlayNode, { stream: Stream; length: number }>;
}

export class Overlay {
  /** Path → node, or null for a path this run deleted (a whiteout). */
  paths = new Map<string, OverlayNode | null>();
  /** Directories this run made. */
  dirs = new Set<string>();
  policy: WriteBelowMark;
  /** Writes that went below a mark and were served by copying (diagnostics). */
  copiesOnWrite = 0;
  /**
   * Marks kept across rollbacks (`keep`): while any is, a rollback does not lower a stream's frozen
   * length, so the bytes those marks recorded stay as they were (written over by copy only).
   */
  #kept = 0;

  constructor(policy: WriteBelowMark = 'copy') {
    this.policy = policy;
  }

  /** The node at `path`, null if this run deleted it, undefined if the overlay has no say. */
  lookup(path: string): OverlayNode | null | undefined {
    return this.paths.get(path);
  }

  create(path: string, stream?: Stream): OverlayNode {
    const node = new OverlayNode(stream);
    this.paths.set(path, node);
    return node;
  }

  whiteout(path: string): void {
    this.paths.set(path, null);
  }

  /** Set a node's length; a cut below the frozen length gives it a fresh copy instead. */
  truncate(node: OverlayNode, size: number): void {
    const s = node.stream;
    if (size < s.frozen) {
      node.stream = s.copy(size);
      return;
    }
    if (size > s.length) {
      s.ensure(size);
      s.bytes.fill(0, s.length, size);
    }
    s.length = size;
  }

  write(node: OverlayNode, from: Uint8Array, position: number): number {
    let s = node.stream;
    if (position < s.frozen && from.length > 0) {
      if (this.policy === 'assert' && this.#kept === 0) {
        throw new WriteBelowMarkError(`write at ${position} below a checkpoint mark at ${s.frozen}`);
      }
      this.copiesOnWrite++;
      node.stream = s = s.copy();
    }
    const end = position + from.length;
    s.ensure(end);
    if (position > s.length) s.bytes.fill(0, s.length, position);
    s.bytes.set(from, position);
    if (end > s.length) s.length = end;
    return from.length;
  }

  /** Names this run added under `dir` (null entries are names it deleted). */
  children(dir: string): Map<string, boolean> {
    const prefix = dir === '/' ? '/' : dir + '/';
    const out = new Map<string, boolean>();
    for (const [p, node] of this.paths) {
      if (p.startsWith(prefix) && !p.slice(prefix.length).includes('/')) out.set(p.slice(prefix.length), node !== null);
    }
    for (const d of this.dirs) {
      if (d.startsWith(prefix) && !d.slice(prefix.length).includes('/')) out.set(d.slice(prefix.length), true);
    }
    return out;
  }

  /** Record the overlay's state. `extra` are nodes held by open handles but no longer at a path. */
  mark(extra: Iterable<OverlayNode>): OverlayMark {
    const streams = new Map<OverlayNode, { stream: Stream; length: number }>();
    const note = (n: OverlayNode): void => {
      if (streams.has(n)) return;
      streams.set(n, { stream: n.stream, length: n.stream.length });
      if (n.stream.length > n.stream.frozen) n.stream.frozen = n.stream.length;
    };
    for (const n of this.paths.values()) if (n) note(n);
    for (const n of extra) note(n);
    return { paths: new Map(this.paths), dirs: new Set(this.dirs), streams };
  }

  /** Return to a mark: streams truncated to their marked lengths, later paths removed. */
  rollback(mark: OverlayMark): void {
    this.paths = new Map(mark.paths);
    this.dirs = new Set(mark.dirs);
    for (const [node, { stream, length }] of mark.streams) {
      node.stream = stream;
      stream.length = length;
      // Later marks are discarded with the rollback; this one is now the latest that knows the
      // stream. Unless a later one is kept (a timeline to come back to): then it stays frozen.
      stream.frozen = this.#kept > 0 ? Math.max(stream.frozen, length) : length;
    }
  }

  /**
   * Keep a mark taken now across the rollbacks that follow, until `release`: a timeline to come
   * back to with `rollback(mark)` (an abandoned rerun pass: docs/05 §6).
   */
  keep(): void {
    this.#kept++;
  }

  release(): void {
    if (this.#kept > 0) this.#kept--;
  }
}
