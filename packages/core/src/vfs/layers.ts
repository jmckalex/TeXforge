/**
 * The world's file layers below the overlay and the generation (docs/05 §1): the project
 * (editor buffers over the disk, one layer: a buffer is the newest version of its project file)
 * and the TeX trees.
 *
 * Both read their storage lazily and keep what they read, so that the world changes only when
 * the VFS is told: through `World.apply` for the project's files the editor sends, through
 * `outsideChanged` for its files on disk that another program changed (the client names them,
 * protocol `disk`; vfs.ts `diskPaths`), through `treeChanged` for a tree. Between those calls
 * every answer is stable, which is what makes a journal entry's answer comparable with the
 * world's later.
 *
 * Two exceptions, for the TeX trees only, whose files cannot change while their fingerprint
 * stands (docs/05 §2): a file's size is the disk's stat of it, so that looking a file up or
 * stating it does not read it (`size`); and a font file's bytes are kept only while among the
 * recently used (`RecentBytes`), then read again when wanted. Scanning the font folders for
 * luaotfload's name database, or a kpathsea search through a folder without an ls-R, otherwise
 * held every font file whole (3.2 GB).
 */
import { Content } from './content.ts';
import type { DiskSource } from './disk.ts';

export type Kind = 'file' | 'dir';

/** What a tree has read of its source (`CachedTree.snapshot`), plain data. */
export interface TreeRead {
  readonly kinds: ReadonlyMap<string, Kind | null>;
  readonly content: ReadonlyMap<string, Uint8Array | null>;
  readonly lists: ReadonlyMap<string, readonly string[] | null>;
  readonly mtimes: ReadonlyMap<string, number>;
  readonly sizes: ReadonlyMap<string, number>;
  readonly failures: ReadonlyMap<string, string>;
}

function parentRel(rel: string): string {
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i);
}

/** Font files, whose bytes a tree keeps only while recently used (as host/tree.ts `MemoDisk`). */
export const FONT_FILE = /\.(otf|ttf|ttc|otc|pfb|pfa|afm|dfont)$/i;

/** Bytes of recently used font files kept by default, across a VFS's trees. */
export const RECENT_FONT_BYTES = 64 * 1024 * 1024;

interface RecentEntry {
  readonly size: number;
  drop(): void;
}

/**
 * The font files a VFS's trees keep, least recently used first, bounded by their bytes: past
 * `budget` the oldest are dropped (and read again when wanted), but never the newest, whatever
 * its size. Files open in the engine are held by the VFS's handles besides (vfs.ts `#pins`).
 */
export class RecentBytes {
  readonly budget: number;
  #order = new Map<RecentEntry, true>();
  #bytes = 0;

  constructor(budget: number = RECENT_FONT_BYTES) {
    this.budget = budget;
  }

  /** Bytes kept now. */
  get bytes(): number {
    return this.#bytes;
  }

  /** `e` was used: kept, as the newest. */
  use(e: RecentEntry): void {
    if (!this.#order.delete(e)) this.#bytes += e.size;
    this.#order.set(e, true);
    for (const old of this.#order.keys()) {
      if (this.#bytes <= this.budget || this.#order.size <= 1) break;
      this.#order.delete(old);
      this.#bytes -= old.size;
      old.drop();
    }
  }

  /** `e` is gone (its tree forgot it). */
  forget(e: RecentEntry): void {
    if (this.#order.delete(e)) this.#bytes -= e.size;
  }
}

/** A read-only directory tree, cached as it is read. */
export class CachedTree {
  readonly source: DiskSource;
  #kinds = new Map<string, Kind | null>();
  #content = new Map<string, Content | null>();
  #lists = new Map<string, string[] | null>();
  #mtimes = new Map<string, number>();
  /** Files' sizes from the disk's stat, read with their kind. */
  #sizes = new Map<string, number>();
  /** With `recent`: font files' content, while `recent` keeps them. */
  readonly #recent: RecentBytes | null;
  #fonts = new Map<string, { content: Content; entry: RecentEntry }>();
  /**
   * Files that are there and could not be read (`DiskSource.failure`), whose content is null: why.
   * Kept with that answer until `forget`, which is how such a file is read again (vfs.ts
   * `outsideChanged`, after the session's watcher saw it change; a tree's, at a new session).
   */
  #failures = new Map<string, string>();

  /**
   * `recent`: keep font files' bytes only while `recent` does (a tree's files cannot change while
   * its fingerprint stands; not for the project or files outside it, whose changes are found by
   * comparing what was read with what is on disk).
   */
  constructor(source: DiskSource, o: { recent?: RecentBytes } = {}) {
    this.source = source;
    this.#recent = o.recent ?? null;
  }

  kind(rel: string): Kind | null {
    let k = this.#kinds.get(rel);
    if (k === undefined) {
      const st = this.source.stat(rel);
      k = st ? st.kind : null;
      this.#kinds.set(rel, k);
      if (st) this.#mtimes.set(rel, st.mtime);
      if (st?.kind === 'file') this.#sizes.set(rel, st.size);
    }
    return k;
  }

  mtime(rel: string): number {
    this.kind(rel);
    return this.#mtimes.get(rel) ?? 0;
  }

  /**
   * A file's size without reading it: the length of what was read if it was, else the disk's
   * stat (0 if it is not a file).
   */
  size(rel: string): number {
    const c = this.#content.get(rel) ?? this.#fonts.get(rel)?.content;
    if (c) return c.length;
    if (this.kind(rel) !== 'file') return 0;
    return this.#sizes.get(rel) ?? 0;
  }

  file(rel: string): Content | null {
    if (this.#recent && FONT_FILE.test(rel)) return this.#font(rel, this.#recent);
    let c = this.#content.get(rel);
    if (c === undefined) {
      const bytes = this.kind(rel) === 'file' ? this.#read(rel) : null;
      c = bytes ? new Content(bytes) : null;
      this.#content.set(rel, c);
    }
    return c;
  }

  /** The source's bytes of a file, noting why there are none if it could not be read. */
  #read(rel: string): Uint8Array | null {
    const bytes = this.source.read(rel);
    const why = bytes ? null : (this.source.failure?.(rel) ?? null);
    if (why === null) this.#failures.delete(rel);
    else this.#failures.set(rel, why);
    return bytes;
  }

  /** Why the file at `rel`, which is there, could not be read (`DiskSource.failure`), or null. */
  failure(rel: string): string | null {
    return this.#failures.get(rel) ?? null;
  }

  #font(rel: string, recent: RecentBytes): Content | null {
    const f = this.#fonts.get(rel);
    if (f) {
      recent.use(f.entry);
      return f.content;
    }
    const bytes = this.kind(rel) === 'file' ? this.#read(rel) : null;
    if (!bytes) return null;
    const content = new Content(bytes);
    const entry: RecentEntry = { size: bytes.length, drop: () => void this.#fonts.delete(rel) };
    this.#fonts.set(rel, { content, entry });
    recent.use(entry);
    return content;
  }

  list(rel: string): string[] | null {
    let l = this.#lists.get(rel);
    if (l === undefined) {
      l = this.kind(rel) === 'dir' ? this.source.list(rel) : null;
      this.#lists.set(rel, l);
    }
    return l;
  }

  /**
   * The disk as this tree has read it, and as it is where it has not read it (nothing is kept): the
   * world a run in step with this tree's reader sees (the oracle's reference, for files outside the
   * project that change on disk; conductor/oracle/replay.ts).
   */
  asRead(): DiskSource {
    return {
      stat: (rel) => {
        const k = this.#kinds.get(rel);
        if (k === undefined) return this.source.stat(rel);
        if (k === null) return null;
        const mtime = this.#mtimes.get(rel) ?? 0;
        if (k === 'dir') return { kind: 'dir', size: 0, mtime };
        const c = this.#content.get(rel);
        return { kind: 'file', size: c !== undefined ? (c?.length ?? 0) : (this.#sizes.get(rel) ?? this.source.stat(rel)?.size ?? 0), mtime };
      },
      read: (rel) => {
        const c = this.#content.get(rel) ?? this.#fonts.get(rel)?.content;
        if (c !== undefined) return c?.bytes ?? null;
        const k = this.#kinds.get(rel);
        return k === null || k === 'dir' ? null : this.source.read(rel);
      },
      list: (rel) => {
        const l = this.#lists.get(rel);
        if (l !== undefined) return l;
        const k = this.#kinds.get(rel);
        return k === null || k === 'file' ? null : this.source.list(rel);
      },
      failure: (rel) => (this.#content.has(rel) || this.#fonts.has(rel) ? this.failure(rel) : (this.source.failure?.(rel) ?? null)),
    };
  }

  /**
   * What this tree has read of its source, for persist/ (docs/06 §7): kinds, bytes, listings and
   * failures as they were answered. Not for a tree that keeps font files by recent use.
   */
  snapshot(): TreeRead {
    if (this.#recent) throw new Error('snapshot: a tree that keeps font files by recent use');
    const content = new Map<string, Uint8Array | null>();
    for (const [rel, c] of this.#content) content.set(rel, c?.bytes ?? null);
    return { kinds: new Map(this.#kinds), content, lists: new Map(this.#lists), mtimes: new Map(this.#mtimes), sizes: new Map(this.#sizes), failures: new Map(this.#failures) };
  }

  /**
   * Take `s` as what was read (persist/): the tree answers as it did when `s` was made, until it is
   * told which paths changed on disk since (vfs.ts `outsideDiffers` compares them with the disk).
   */
  seed(s: TreeRead): void {
    this.clear();
    for (const [k, v] of s.kinds) this.#kinds.set(k, v);
    for (const [k, v] of s.content) this.#content.set(k, v === null ? null : new Content(v));
    for (const [k, v] of s.lists) this.#lists.set(k, v === null ? null : [...v]);
    for (const [k, v] of s.mtimes) this.#mtimes.set(k, v);
    for (const [k, v] of s.sizes) this.#sizes.set(k, v);
    for (const [k, v] of s.failures) this.#failures.set(k, v);
  }

  /** Every path this tree has looked at (`looked`). */
  lookedPaths(): Set<string> {
    return new Set([...this.#kinds.keys(), ...this.#content.keys(), ...this.#lists.keys(), ...this.#fonts.keys()]);
  }

  /** Whether this tree has looked at `rel` on its source: stated it (there or not), read it or listed it. */
  looked(rel: string): boolean {
    return this.#kinds.has(rel) || this.#content.has(rel) || this.#lists.has(rel) || this.#fonts.has(rel);
  }

  /** Whether this tree has read the listing of the directory `rel`. */
  listed(rel: string): boolean {
    return this.#lists.has(rel);
  }

  /** Forget what was read of one path (it changed on disk), and its directory's listing. */
  forget(rel: string): void {
    this.#kinds.delete(rel);
    this.#content.delete(rel);
    this.#lists.delete(rel);
    this.#mtimes.delete(rel);
    this.#sizes.delete(rel);
    this.#failures.delete(rel);
    this.#dropFont(rel);
    this.#lists.delete(parentRel(rel));
  }

  #dropFont(rel: string): void {
    const f = this.#fonts.get(rel);
    if (!f) return;
    this.#fonts.delete(rel);
    this.#recent?.forget(f.entry);
  }

  /** Forget everything read (a tree's fingerprint changed). */
  clear(): void {
    this.#kinds.clear();
    this.#content.clear();
    this.#lists.clear();
    this.#mtimes.clear();
    this.#sizes.clear();
    this.#failures.clear();
    for (const rel of [...this.#fonts.keys()]) this.#dropFont(rel);
  }
}

/**
 * The project folder: the disk as first read, overridden by every change reported to the VFS.
 * Paths are relative to /p.
 */
export class ProjectLayer {
  readonly disk: CachedTree;
  /** Reported changes: the file's current content, or null for deleted. */
  readonly overrides = new Map<string, Content | null>();
  /** The client's version number per file (docs/03 §2). */
  readonly versions = new Map<string, number>();

  constructor(source: DiskSource) {
    this.disk = new CachedTree(source);
  }

  /** The file's current content, or null if there is no file. */
  file(rel: string): Content | null {
    const o = this.overrides.get(rel);
    if (o !== undefined) return o;
    return this.disk.file(rel);
  }

  /** Why the file on disk at `rel` could not be read (CachedTree.failure); null for a reported change. */
  failure(rel: string): string | null {
    return this.overrides.get(rel) !== undefined ? null : this.disk.failure(rel);
  }

  /** Whether a reported file lies below `rel`, which makes it a directory. */
  #impliesDir(rel: string): boolean {
    const prefix = rel === '' ? '' : rel + '/';
    for (const [p, c] of this.overrides) if (c && p.startsWith(prefix)) return true;
    return false;
  }

  kind(rel: string): Kind | null {
    if (rel === '') return 'dir';
    const o = this.overrides.get(rel);
    if (o) return 'file';
    if (o === null) return this.#impliesDir(rel) ? 'dir' : null;
    const k = this.disk.kind(rel);
    if (k) return k;
    return this.#impliesDir(rel) ? 'dir' : null;
  }

  /** Names in a directory, or null if it is not one. */
  list(rel: string): string[] | null {
    if (this.kind(rel) !== 'dir') return null;
    const names = new Set(this.disk.list(rel) ?? []);
    const prefix = rel === '' ? '' : rel + '/';
    for (const [p, c] of this.overrides) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (slash >= 0) {
        if (c) names.add(rest.slice(0, slash));
      } else if (c) names.add(rest);
      else if (this.kind(p) === null) names.delete(rest);
    }
    return [...names].sort();
  }

  /** Record a reported change. */
  set(rel: string, content: Content | null): void {
    this.overrides.set(rel, content);
  }

  /** Ancestors of `rel`, nearest first, excluding the root. */
  static ancestors(rel: string): string[] {
    const out: string[] = [];
    for (let p = parentRel(rel); p !== ''; p = parentRel(p)) out.push(p);
    return out;
  }
}
