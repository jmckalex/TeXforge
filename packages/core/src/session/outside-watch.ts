/**
 * Watching files outside the project (docs/03 "Files outside the project"): what the run read
 * there, and project files read through a symbolic link out of the project folder, are not the
 * editor's, so nothing tells the session when another program changes them. A `.bib` edited in a
 * reference manager must rerun BibTeX as an edit in the editor would.
 *
 * Each path is watched twice over:
 * - its directory, and the directory of its real path, and the directory of every symbolic link on
 *   the way (fs.watch): quick, and it sees a save that writes a temporary file and renames it over
 *   the old one, a file that appears, and a link given a new target;
 * - the path itself, by polling its status (fs.watchFile, about once a second): slower, but it
 *   survives what a directory watch may not (the directory removed and made again, a watcher the
 *   system dropped).
 * Events are gathered for a few milliseconds and reported together; the session asks the VFS which
 * of them really differ from what it read (vfs.ts `outsideDiffers`). Nothing keeps the process
 * alive: every watcher is unreferenced.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';

export interface OutsideWatchOptions {
  /** Gathering time before a report, ms. Default 30. */
  gatherMs?: number;
  /** Status polling interval, ms. Default 1000. */
  pollMs?: number;
  /** At most this many paths are polled (directories are watched for all). Default 200. */
  pollLimit?: number;
}

export class OutsideWatcher {
  readonly #report: (paths: string[]) => void;
  readonly #o: Required<OutsideWatchOptions>;
  /** Engine path → host path. */
  readonly #paths = new Map<string, string>();
  /** Host directory → its watcher and the engine paths it stands for. */
  readonly #dirs = new Map<string, { w: fs.FSWatcher | null; paths: Set<string> }>();
  readonly #polled = new Map<string, (cur: fs.Stats, prev: fs.Stats) => void>();
  readonly #pending = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #disposed = false;

  constructor(report: (paths: string[]) => void, options: OutsideWatchOptions = {}) {
    this.#report = report;
    this.#o = { gatherMs: options.gatherMs ?? 30, pollMs: options.pollMs ?? 1000, pollLimit: options.pollLimit ?? 200 };
  }

  /** The engine paths watched. */
  get paths(): string[] {
    return [...this.#paths.keys()];
  }

  /** Watch these too (engine path and host path each); paths already watched are kept. */
  add(list: ReadonlyArray<{ path: string; host: string }>): void {
    if (this.#disposed) return;
    for (const { path, host } of list) {
      if (this.#paths.has(path)) continue;
      this.#paths.set(path, host);
      for (const d of directoriesOf(host)) this.#watchDir(d, path);
      if (this.#polled.size < this.#o.pollLimit) {
        const fn = (cur: fs.Stats, prev: fs.Stats) => {
          if (cur.mtimeMs !== prev.mtimeMs || cur.size !== prev.size || cur.ino !== prev.ino || cur.nlink !== prev.nlink) this.#mark(path);
        };
        this.#polled.set(host, fn);
        fs.watchFile(host, { persistent: false, interval: this.#o.pollMs }, fn);
      }
    }
  }

  #watchDir(dir: string, path: string): void {
    let e = this.#dirs.get(dir);
    if (!e) {
      e = { w: null, paths: new Set() };
      this.#dirs.set(dir, e);
      const entry = e;
      try {
        entry.w = fs.watch(dir, { persistent: false }, () => {
          for (const p of entry.paths) this.#mark(p);
        });
        entry.w.on('error', () => {
          // The directory went away: polling still watches the files; a later `add` tries again.
          entry.w?.close();
          this.#dirs.delete(dir);
        });
      } catch {
        this.#dirs.delete(dir);
        return;
      }
    }
    e.paths.add(path);
  }

  #mark(path: string): void {
    if (this.#disposed) return;
    this.#pending.add(path);
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      const paths = [...this.#pending];
      this.#pending.clear();
      if (paths.length > 0 && !this.#disposed) this.#report(paths);
    }, this.#o.gatherMs);
    this.#timer.unref?.();
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer) clearTimeout(this.#timer);
    for (const e of this.#dirs.values()) e.w?.close();
    this.#dirs.clear();
    for (const [host, fn] of this.#polled) fs.unwatchFile(host, fn);
    this.#polled.clear();
    this.#paths.clear();
  }
}

/**
 * The directories whose changes can change what `host` reads: its own, its real path's, and for
 * every symbolic link on the way, the directory holding the link.
 */
export function directoriesOf(host: string): string[] {
  const out = new Set<string>([nodePath.dirname(host)]);
  try {
    out.add(nodePath.dirname(fs.realpathSync(host)));
  } catch {
    // Not there (yet): its directory is enough.
  }
  const parts = nodePath.resolve(host).split(nodePath.sep).filter(Boolean);
  let cur: string = nodePath.sep;
  for (const part of parts) {
    const next = nodePath.join(cur, part);
    try {
      if (fs.lstatSync(next).isSymbolicLink()) {
        out.add(cur);
        cur = fs.realpathSync(next);
        continue;
      }
    } catch {
      break;
    }
    cur = next;
  }
  return [...out];
}
