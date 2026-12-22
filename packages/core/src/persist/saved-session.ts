/**
 * Saving a session's typesetting and reading it back (docs/06 §7, docs/07 §7).
 *
 * Saving: when the session is at rest (Conductor.persistable), its state is captured at once
 * (state.ts: a consistent copy), and its checkpoints are retained; their memory is then written a
 * checkpoint at a time, in steps the session runs when it has nothing else to do, each as the
 * store's delta against its parent (a file named by its hash: one written by an earlier save is not
 * written again); the manifest last. A change cancels the save; what was written stays for the
 * next. On close the save runs to its end. Nothing is saved while an editor buffer holds text the
 * disk does not (Vfs.hasUnsavedText).
 *
 * Reading back: `SavedRead` is the entry's state decoded for the new host; its checkpoints are put
 * into the store cold (a restore decompresses what it needs), parents first.
 */
import type { CheckpointId } from '@texforge/protocol';
import type { Conductor } from '../conductor/conductor.ts';
import type { EngineHost, HostCheckpoint } from '../host/engine-host.ts';
import type { PagedCheckpointStore } from '../checkpoint/store.ts';
import { TypesetCache } from './cache.ts';
import type { CacheEntry, DateRead, ManifestNode } from './cache.ts';
import { captureSession, decodeSession } from './state.ts';
import type { SavedNode, SessionImage } from './state.ts';

export interface SavedTypesettingOptions {
  /** The cache folder: `<data>/typeset-cache` (never a project's). */
  readonly dir: string;
  /** All saved sessions together, bytes (default 2 GiB): least recently used go first. */
  readonly capBytes?: number;
  /** One document's (default 512 MiB): its later checkpoints are not written beyond it. */
  readonly projectCapBytes?: number;
  /** Quiet this long after a run settles before saving (default 3000 ms). */
  readonly idleMs?: number;
}

/** The document's identity in the cache, and the key its saved session must have. */
export interface SavedIdentity {
  readonly name: string;
  readonly key: string;
  readonly root: string;
  readonly main: string;
  readonly engine: string;
}

/** What the last save did, for tests and the measurements. */
export interface SaveReport {
  readonly ms: number;
  readonly captureMs: number;
  readonly stateBytes: number;
  readonly total: number;
  readonly checkpoints: number;
  readonly written: number;
  readonly pages: number;
}

interface Job {
  readonly state: Uint8Array;
  readonly nodes: SavedNode[];
  readonly pages: number;
  readonly retained: CheckpointId[];
  readonly entries: ManifestNode[];
  next: number;
  total: number;
  written: number;
  readonly t0: number;
  readonly captureMs: number;
  /** Checkpoints beyond the per-project cap are left out: the first `kept`. */
  kept: number;
  /** The day typeset for, and the run's first dependence on it (Manifest.dateRead). */
  readonly now: number;
  readonly dateRead: DateRead | null;
}

export class SessionSaver {
  readonly cache: TypesetCache;
  readonly id: SavedIdentity;
  #host: EngineHost;
  #conductor: Conductor;
  /** Checkpoints written in this session: their file, for the parent they were a delta against. */
  readonly #written = new Map<CheckpointId, { parent: CheckpointId | null; entry: Omit<ManifestNode, 'parent'> }>();
  #job: Job | null = null;
  #release: () => void;
  last: SaveReport | null = null;
  /** The session's state when it was last saved or read back (epoch and edit count). */
  savedAt: string | null = null;

  constructor(cache: TypesetCache, id: SavedIdentity, host: EngineHost, conductor: Conductor) {
    this.cache = cache;
    this.id = id;
    this.#host = host;
    this.#conductor = conductor;
    this.#release = cache.hold(id.name);
  }

  /** What identifies the session's state now: saved again only when it differs. */
  stamp(): string {
    return `${this.#conductor.epoch}:${this.#host.vfs.editCount}:${this.#host.pages.length}`;
  }

  get busy(): boolean {
    return this.#job !== null;
  }

  /** Whether there is something new to save, and the session can be saved now. */
  get due(): boolean {
    return this.#job === null && this.savedAt !== this.stamp() && this.#conductor.persistable && !this.#host.vfs.hasUnsavedText();
  }

  /** Capture the session now (it is at rest); false if it cannot be saved. */
  begin(): boolean {
    if (this.#job) return true;
    const c = this.#conductor;
    if (!c.persistable) return false;
    // Unsaved text in an editor buffer: nothing is saved (Vfs.hasUnsavedText), on close too, so a
    // document closed with Don't Save, or a crash, leaves no trace of text never saved; the last
    // save made while the buffers matched the disk stays.
    if (this.#host.vfs.hasUnsavedText()) return false;
    const t0 = performance.now();
    let cap;
    try {
      cap = captureSession(this.#host, c);
    } catch (e) {
      this.last = null;
      // A state this module cannot write (a class it does not know): not saved, said once.
      process.emitWarning(`texforge: the session could not be saved: ${(e as Error).message}`);
      this.savedAt = this.stamp();
      return false;
    }
    const store = this.#host.store;
    for (const n of cap.nodes) store.retain(n.id);
    this.#job = {
      state: cap.state,
      nodes: cap.nodes,
      pages: cap.image.pages,
      retained: cap.nodes.map((n) => n.id),
      entries: [],
      next: 0,
      total: cap.state.length / 4,
      written: 0,
      t0,
      captureMs: performance.now() - t0,
      kept: cap.nodes.length,
      now: this.#host.options.now,
      dateRead: firstDateRead(this.#host),
    };
    this.savedAt = this.stamp();
    return true;
  }

  /** Write checkpoints for up to `budgetMs`, then the manifest when all are; true while there is more. */
  step(budgetMs = 8): boolean {
    const j = this.#job;
    if (!j) return false;
    const until = performance.now() + budgetMs;
    try {
      while (j.next < j.kept) {
        const n = j.nodes[j.next]!;
        const parent = n.parent === null ? null : j.nodes[n.parent]!.id;
        let w = this.#written.get(n.id);
        if (!w || w.parent !== parent || !this.cache.has(this.id.name, w.entry.file, w.entry.size)) {
          const cold = this.#host.store.coldForm(n.id);
          if (cold.parent !== parent) throw new Error(`checkpoint ${n.id}'s parent moved`);
          const entry = this.cache.writeNode(this.id.name, { bytes: cold.bytes, pages: cold.pages, blob: cold.blob });
          w = { parent, entry };
          this.#written.set(n.id, w);
          j.written++;
        }
        if (j.total + w.entry.size > this.cache.projectCapBytes * 0.9) {
          // The document's cap: the checkpoints after this one are not written (parents come first).
          j.kept = j.next;
          break;
        }
        j.entries.push({ ...w.entry, parent: n.parent });
        j.total += w.entry.size;
        j.next++;
        if (performance.now() >= until) return true;
      }
      const m = this.cache.commit(this.id.name, { key: this.id.key, root: this.id.root, main: this.id.main, engine: this.id.engine, nodes: j.entries, pages: j.pages, now: j.now, dateRead: j.dateRead }, j.state);
      this.last = { ms: performance.now() - j.t0, captureMs: j.captureMs, stateBytes: m.state.size, total: m.total, checkpoints: j.entries.length, written: j.written, pages: j.pages };
    } catch (e) {
      process.emitWarning(`texforge: the session could not be saved: ${(e as Error).message}`);
    }
    this.#finish();
    return false;
  }

  /** A change came: the save stops (what it wrote stays, for the next). */
  cancel(): void {
    if (!this.#job) return;
    this.savedAt = null;
    this.#finish();
  }

  /** The cache was cleared under the save: it stops, and the state counts as saved (nothing is written until it changes). */
  abandon(): void {
    this.#finish();
    this.#written.clear();
  }

  /** Save now, to the end (the session is closing). */
  flush(): void {
    if (this.#job === null && !this.due) return;
    if (!this.begin()) return;
    while (this.step(1e9)) {
      // to the end
    }
  }

  #finish(): void {
    const j = this.#job;
    this.#job = null;
    if (!j) return;
    const store = this.#host.store;
    for (const id of j.retained) if (store.has(id)) store.release(id);
  }

  dispose(): void {
    this.#finish();
    this.#release();
  }
}

/**
 * The first journal entry that depends on the day (a read of the date or time, the stat of a
 * project file, whose time is the day's), and its engine clock; null if the run has none. Saved in
 * the manifest; checked against the journal read back (session.ts `#adopt`).
 */
export function firstDateRead(host: EngineHost): DateRead | null {
  const j = host.vfs.journal;
  const i = j.firstClock();
  const e = i === undefined ? undefined : j.entries[i];
  return e ? { entry: e.index, clock: e.clock } : null;
}

/** A saved session found for the document, its state decoded for `host`. */
export interface SavedRead {
  readonly entry: CacheEntry;
  readonly image: SessionImage;
}

export function readSaved(cache: TypesetCache, id: SavedIdentity, host: EngineHost): SavedRead | null {
  const entry = cache.read(id.name, id.key);
  if (!entry) return null;
  try {
    return { entry, image: decodeSession(entry.state, host) };
  } catch {
    cache.remove(id.name);
    return null;
  }
}

/**
 * The saved checkpoints into `store`, cold, parents first; each checked against its hash. The
 * checkpoints the manifest has (a save beyond the per-project cap left the last ones out), with
 * their new ids, `now` the saved session's day, and taken now. Throws if a file does not check.
 */
export function adoptCheckpoints(cache: TypesetCache, saved: SavedRead, store: PagedCheckpointStore, now: number): HostCheckpoint[] {
  const nodes = saved.entry.manifest.nodes;
  const ids: CheckpointId[] = [];
  try {
    for (let i = 0; i < nodes.length; i++) {
      const c = cache.readNode(saved.entry, i);
      const parent = nodes[i]!.parent;
      ids.push(store.adoptCold(parent === null ? null : ids[parent]!, c.bytes, c.pages, c.blob));
    }
  } catch (e) {
    for (const id of ids.reverse()) store.release(id);
    throw e;
  }
  const out: HostCheckpoint[] = [];
  const used = new Set<number>();
  for (const cp of saved.image.checkpoints) {
    if (cp.id >= ids.length) continue;
    used.add(cp.id);
    out.push({ ...cp, id: ids[cp.id]!, now: saved.image.now, takenAt: now, lastUsed: now });
  }
  // Nodes that are no checkpoint's (none, as written): not kept.
  for (let i = ids.length - 1; i >= 0; i--) if (!used.has(i)) store.release(ids[i]!);
  return out;
}
