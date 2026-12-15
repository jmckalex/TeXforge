/**
 * The world's file layers below the overlay and the generation (docs/05 §1): the project
 * (editor buffers over the disk, one layer: a buffer is the newest version of its project file)
 * and the TeX trees.
 *
 * Both read their storage lazily and keep what they read, so that the world changes only when
 * the VFS is told: through `World.apply` for the project (the editor, and the session's watcher
 * for files on disk), through `treeChanged` for a tree. Between those calls every answer is
 * stable, which is what makes a journal entry's answer comparable with the world's later.
 */
import { Content } from './content.ts';
import type { DiskSource } from './disk.ts';

export type Kind = 'file' | 'dir';

function parentRel(rel: string): string {
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i);
}

/** A read-only directory tree, cached as it is read. */
export class CachedTree {
  readonly source: DiskSource;
  #kinds = new Map<string, Kind | null>();
  #content = new Map<string, Content | null>();
  #lists = new Map<string, string[] | null>();
  #mtimes = new Map<string, number>();

  constructor(source: DiskSource) {
    this.source = source;
  }

  kind(rel: string): Kind | null {
    let k = this.#kinds.get(rel);
    if (k === undefined) {
      const st = this.source.stat(rel);
      k = st ? st.kind : null;
      this.#kinds.set(rel, k);
      if (st) this.#mtimes.set(rel, st.mtime);
    }
    return k;
  }

  mtime(rel: string): number {
    this.kind(rel);
    return this.#mtimes.get(rel) ?? 0;
  }

  file(rel: string): Content | null {
    let c = this.#content.get(rel);
    if (c === undefined) {
      const bytes = this.kind(rel) === 'file' ? this.source.read(rel) : null;
      c = bytes ? new Content(bytes) : null;
      this.#content.set(rel, c);
    }
    return c;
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
        return { kind: 'file', size: c !== undefined ? (c?.length ?? 0) : (this.source.stat(rel)?.size ?? 0), mtime };
      },
      read: (rel) => {
        const c = this.#content.get(rel);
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
    };
  }

  /** Forget what was read of one path (it changed on disk), and its directory's listing. */
  forget(rel: string): void {
    this.#kinds.delete(rel);
    this.#content.delete(rel);
    this.#lists.delete(rel);
    this.#mtimes.delete(rel);
    this.#lists.delete(parentRel(rel));
  }

  /** Forget everything read (a tree's fingerprint changed). */
  clear(): void {
    this.#kinds.clear();
    this.#content.clear();
    this.#lists.clear();
    this.#mtimes.clear();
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
