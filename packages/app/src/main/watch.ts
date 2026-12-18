/**
 * Watching a project folder for changes made by other programs (docs/01 §4: "Files changed
 * outside TeXforge … are picked up"; docs/09 §7: reloaded if the buffer is clean, offered if
 * not). Main watches; the window decides what to do with each file, because only it knows which
 * buffers are open and modified.
 *
 * Events are gathered for a short while and reported together (an editor's save or a
 * `git checkout` is a burst of them). The app's own saves are recognised by the stamp they left
 * and not reported. Dot folders (`.git`) and the atomic save's temporary files are ignored;
 * `.texforge.toml` is reported separately, since main itself reads it.
 */

import { watch, type FSWatcher } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';

import type { FileId } from '@texforge/protocol';
import type { FileStamp } from '../shared/api.ts';
import { PROJECT_FILE } from './project-settings.ts';

/** How long the events of a rename or a move to the Trash made by the app are taken as its own. */
const OWN_MOVE_MS = 3000;

export interface ProjectChanges {
  /** Files that changed, appeared or disappeared. */
  paths: FileId[];
  /** Files were added or removed (the side bar's listing is out of date). */
  listing: boolean;
  /** `.texforge.toml` changed. */
  settings: boolean;
}

export interface WatchOptions {
  /** Quiet time before a burst of events is reported (ms). */
  settleMs?: number;
  /**
   * Symbolic links in the project that lead out of it (files.ts `projectLinks`): their targets
   * are watched too, and a change there is reported under the link's path. Asked again when
   * files come or go.
   */
  links?: () => Promise<Array<{ rel: FileId; target: string; dir: boolean }>>;
}

/** Whether a changed path is one the window should hear about. */
export function relevant(rel: FileId): boolean {
  if (rel === '' || rel === PROJECT_FILE) return true;
  const parts = rel.split('/');
  if (parts.some((p) => p.startsWith('.') && p !== PROJECT_FILE)) return false;
  const base = parts[parts.length - 1]!;
  return !base.endsWith('.tf-save') && base !== '.DS_Store' && !base.endsWith('~') && !/^#.*#$/.test(base);
}

export class ProjectWatcher {
  readonly root: string;
  readonly #report: (changes: ProjectChanges) => void;
  readonly #settleMs: number;
  #watcher: FSWatcher | null = null;
  readonly #links: WatchOptions['links'];
  #linkWatchers: FSWatcher[] = [];
  #linkKey = '';
  #timer: ReturnType<typeof setTimeout> | null = null;
  #pending = new Map<FileId, string>();
  /** Stamps of files this app has just written, by FileId. */
  readonly #own = new Map<FileId, FileStamp>();
  /** Entries this app has just renamed or moved to the Trash (`ownMove`). */
  #moves: Array<{ from: FileId; to: FileId | null; until: number }> = [];

  constructor(root: string, report: (changes: ProjectChanges) => void, options: WatchOptions = {}) {
    this.root = root;
    this.#report = report;
    this.#settleMs = options.settleMs ?? 120;
    this.#links = options.links;
  }

  start(): void {
    if (this.#watcher) return;
    try {
      // Recursive watching is native on macOS and Windows, and supported on Linux since Node 20.
      this.#watcher = watch(this.root, { recursive: true, persistent: false }, (event, name) => {
        if (name === null) return;
        this.#event(event, String(name).split(path.sep).join('/'));
      });
      this.#watcher.on('error', () => this.stop());
    } catch {
      this.#watcher = null;
    }
    void this.#followLinks();
  }

  #event(event: string, rel: FileId): void {
    if (!relevant(rel)) return;
    const prev = this.#pending.get(rel);
    this.#pending.set(rel, prev === 'rename' ? prev : event);
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#flush(), this.#settleMs);
  }

  /** Watch where the project's links lead (a linked folder recursively, a linked file itself). */
  async #followLinks(): Promise<void> {
    if (!this.#links || !this.#watcher) return;
    const links = await this.#links().catch(() => []);
    const key = links.map((l) => `${l.rel}\0${l.target}`).join('\n');
    if (key === this.#linkKey || !this.#watcher) return;
    this.#linkKey = key;
    for (const w of this.#linkWatchers) w.close();
    this.#linkWatchers = [];
    for (const l of links) {
      try {
        const w = watch(l.target, { recursive: l.dir, persistent: false }, (event, name) => {
          if (!l.dir) return this.#event(event, l.rel);
          if (name === null) return;
          this.#event(event, `${l.rel}/${String(name).split(path.sep).join('/')}`);
        });
        w.on('error', () => w.close());
        this.#linkWatchers.push(w);
      } catch {
        /* gone, or not watchable: the rest still are */
      }
    }
  }

  /** The link policy changed (settings): watch the links that now lead out, or none. */
  relink(): void {
    this.#linkKey = '\u0001';
    void this.#followLinks();
  }

  /** The app wrote this file and left this stamp: an event that finds it so is not reported. */
  ownWrite(file: FileId, stamp: FileStamp): void {
    this.#own.set(file, stamp);
  }

  /**
   * The app is renaming the entry `from` to `to`, or moving it to the Trash (`to` null), and the
   * window follows by itself: for a few seconds an event that finds nothing at or below `from`,
   * or something at or below `to`, is not reported as a path (the listing still is).
   */
  ownMove(from: FileId, to: FileId | null): void {
    const until = Date.now() + OWN_MOVE_MS;
    this.#moves.push({ from, to, until });
  }

  #movedHere(rel: FileId, exists: boolean): boolean {
    const now = Date.now();
    this.#moves = this.#moves.filter((m) => m.until > now);
    const under = (p: FileId): boolean => rel === p || rel.startsWith(`${p}/`);
    return this.#moves.some((m) => (exists ? m.to !== null && under(m.to) : under(m.from)));
  }

  stop(): void {
    this.#watcher?.close();
    this.#watcher = null;
    for (const w of this.#linkWatchers) w.close();
    this.#linkWatchers = [];
    this.#linkKey = '';
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#pending.clear();
  }

  async #flush(): Promise<void> {
    this.#timer = null;
    const batch = [...this.#pending];
    this.#pending.clear();
    const paths: FileId[] = [];
    let listing = false;
    let settings = false;
    for (const [rel, event] of batch) {
      if (rel === '') continue;
      const st = await stat(path.join(this.root, rel)).catch(() => null);
      if (st?.isDirectory()) {
        listing = true;
        continue;
      }
      const own = this.#own.get(rel);
      if (own && st && st.mtimeMs === own.mtimeMs && st.size === own.size) continue;
      this.#own.delete(rel);
      if (this.#moves.length > 0 && this.#movedHere(rel, st !== null)) {
        listing = true;
        continue;
      }
      if (rel === PROJECT_FILE) settings = true;
      if (event === 'rename' || !st) listing = true;
      paths.push(rel);
    }
    if (paths.length > 0 || listing) this.#report({ paths, listing, settings });
    if (listing) void this.#followLinks();
  }
}
