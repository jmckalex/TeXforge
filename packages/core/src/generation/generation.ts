/**
 * A generation (docs/05 §6): one immutable set of generated files that runs read as input.
 * Generation 0 is what the cache held for the project, or nothing; each promotion makes the next.
 *
 * A generation also carries every path any generation has ever held. Such a path is *generated*
 * (docs/05 §1, hidden files): it resolves through the overlay and the generation only, never the
 * project folder, even after a later generation dropped it.
 */
import { sameBytes } from '../journal/change.ts';
import { Content } from '../vfs/content.ts';

let nextId = 0;

export class Generation {
  /** 0 for the first generation of a session; increasing. */
  readonly id: number;
  readonly #files: ReadonlyMap<string, Content>;
  readonly #held: ReadonlySet<string>;
  #dirs: Set<string> | undefined;

  private constructor(files: ReadonlyMap<string, Content>, held: ReadonlySet<string>, id: number) {
    this.#files = files;
    this.#held = held;
    this.id = id;
  }

  static empty(): Generation {
    return new Generation(new Map(), new Set(), nextId++);
  }

  /** From engine paths ('/p/doc.aux') to bytes, as persisted (docs/06 §7). */
  static from(files: Iterable<[string, Uint8Array]>): Generation {
    const m = new Map<string, Content>();
    for (const [p, b] of files) m.set(p, new Content(b));
    return new Generation(m, new Set(m.keys()), nextId++);
  }

  /**
   * A generation read back from persist/ (docs/06 §7): its files, Content objects shared with
   * other generations read back with it as they were shared when written, and its held paths.
   */
  static revive(files: ReadonlyMap<string, Content>, held: ReadonlySet<string>): Generation {
    return new Generation(new Map(files), new Set(held), nextId++);
  }

  /** The files and held paths, for persist/ (`revive` makes the generation again). */
  persisted(): { files: ReadonlyMap<string, Content>; held: ReadonlySet<string> } {
    return { files: this.#files, held: this.#held };
  }

  get(path: string): Content | undefined {
    return this.#files.get(path);
  }

  has(path: string): boolean {
    return this.#files.has(path);
  }

  /** Whether any generation up to this one held `path`. */
  everHeld(path: string): boolean {
    return this.#held.has(path);
  }

  paths(): IterableIterator<string> {
    return this.#files.keys();
  }

  heldPaths(): IterableIterator<string> {
    return this.#held.values();
  }

  get size(): number {
    return this.#files.size;
  }

  /** Directories implied by the files (every ancestor of a file, below '/'). */
  #dirSet(): Set<string> {
    if (!this.#dirs) {
      this.#dirs = new Set();
      for (const p of this.#files.keys()) {
        for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) this.#dirs.add(p.slice(0, i));
      }
    }
    return this.#dirs;
  }

  isDir(path: string): boolean {
    return this.#dirSet().has(path);
  }

  /** Names directly under `dir`. */
  children(dir: string): string[] {
    const prefix = dir + '/';
    const out = new Set<string>();
    for (const p of this.#files.keys()) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      const slash = rest.indexOf('/');
      out.add(slash < 0 ? rest : rest.slice(0, slash));
    }
    return [...out];
  }

  /**
   * The next generation: these paths replaced (bytes) or removed (null). Unchanged bytes keep
   * their Content, so identity survives. Every path named becomes held.
   */
  withChanges(changes: Iterable<readonly [string, Uint8Array | null]>): Generation {
    const files = new Map(this.#files);
    const held = new Set(this.#held);
    for (const [p, bytes] of changes) {
      held.add(p);
      if (bytes === null) files.delete(p);
      else {
        const old = files.get(p);
        if (!old || !sameBytes(old.bytes, bytes)) files.set(p, new Content(bytes));
      }
    }
    return new Generation(files, held, nextId++);
  }

  /**
   * The next generation without these paths, as if no generation had held them: they resolve to
   * the project folder again (a TikZ figure deleted or replaced on disk, docs/19 §6.5).
   */
  without(paths: Iterable<string>): Generation {
    const files = new Map(this.#files);
    const held = new Set(this.#held);
    for (const p of paths) {
      files.delete(p);
      held.delete(p);
    }
    return new Generation(files, held, nextId++);
  }

  /** Paths whose content differs between two generations, including added and removed ones. */
  static changedPaths(a: Generation, b: Generation): string[] {
    const out: string[] = [];
    for (const [p, c] of a.#files) if (b.#files.get(p) !== c) out.push(p);
    for (const p of b.#files.keys()) if (!a.#files.has(p)) out.push(p);
    return out;
  }

  /** Paths held by `b` and not by `a`. */
  static newlyHeld(a: Generation, b: Generation): string[] {
    const out: string[] = [];
    for (const p of b.#held) if (!a.#held.has(p)) out.push(p);
    return out;
  }

  /** The files, for persisting. */
  entries(): Array<[string, Uint8Array]> {
    return [...this.#files].map(([p, c]) => [p, c.bytes]);
  }
}
