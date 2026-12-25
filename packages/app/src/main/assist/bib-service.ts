/**
 * Bibliographies for citation completion (docs/09 §7 "Assistance"; shared/assist-api.ts).
 *
 * A window sends the names its document gives `\bibliography` / `\addbibresource`; main finds
 * each file the way TeX would be pointed at it (a full path, `~/`, or relative to the main file's
 * folder, then the project's), applies the same rules as every other read (links follow the user's
 * `outsideFiles` setting; outside the project, `allow` reads anything and `ask` what the user has
 * allowed), parses it in a worker thread, caches it by path, modification time and size, and
 * watches it. The window gets the packed index (bib.ts in the editor), or `same` when it already
 * has this version. Reading only: nothing is written.
 */

import fs from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import type { BibResult } from '../../shared/assist-api.ts';
import { isWithin, linkPolicy } from '../paths.ts';
import { parseFile, type BibDone } from './bib-worker.ts';

export interface BibContext {
  /** The project's real root. */
  root: string;
  /** The main file (project-relative), or null. */
  main: string | null;
  /** `any` (the user's `outsideFiles: allow`), or the paths allowed outside the project. */
  outside: readonly string[] | 'any';
  /** Whether a path outside the project is covered by the project's grants. */
  covers(p: string): boolean;
}

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_NAMES = 64;
/**
 * Bibliographies watched for one window: a document that names different .bib files over time
 * (typing `\bibliography{…}`) keeps only the most recently named; the others stop being watched
 * (and leave the cache) once no window names them.
 */
export const MAX_WATCHED_PER_WINDOW = 16;

/** `lexical`: the path the name was found by (`path`: where it leads). */
type Found = { path: string; lexical: string; stamp: string; size: number } | { status: 'missing' | 'refused' | 'error'; message: string; path: string | null };

export class BibService {
  readonly #workerFile: string | null;
  readonly #notify: (windowId: number, path: string) => void;
  #worker: Worker | null = null;
  /** Why the worker cannot be started (it is not tried again), or null. */
  #workerError: string | null = null;
  /** Times the worker stopped while parsing; after three it is not started again. */
  #crashes = 0;
  readonly #jobs = new Map<number, (d: BibDone) => void>();
  #next = 1;
  readonly #cache = new Map<string, { stamp: string; packed: NonNullable<BibDone['packed']>; parseMs: number }>();
  readonly #watchers = new Map<string, Set<number>>();
  /** For each window, the files it named, the least recently named first. */
  readonly #named = new Map<number, string[]>();
  /**
   * Parse times of this run, for the handover's numbers (TEXFORGE_TRACE); `thread` is the
   * worker's thread id (0: parsed on main's thread, as only the unit tests do).
   */
  readonly timings: Array<{ path: string; bytes: number; entries: number; ms: number; thread: number }> = [];

  constructor(o: { workerFile: string | null; notify: (windowId: number, path: string) => void }) {
    this.#workerFile = o.workerFile;
    this.#notify = o.notify;
  }

  #startWorker(): Worker | null {
    if (this.#worker || this.#workerError !== null || this.#workerFile === null) return this.#worker;
    try {
      // the code is read and evaluated, rather than the file named: this works inside app.asar too
      const code = fs.readFileSync(this.#workerFile, 'utf8');
      const w = new Worker(code, { eval: true, name: 'texforge-bib' });
      w.unref();
      w.on('message', (d: BibDone) => {
        const done = this.#jobs.get(d.id);
        this.#jobs.delete(d.id);
        done?.(d);
      });
      const fail = (err: unknown): void => {
        if (this.#worker !== w) return;
        this.#worker = null;
        if (++this.#crashes >= 3) this.#gaveUp(`it stopped ${this.#crashes} times, last ${String(err)}`);
        for (const [id, done] of this.#jobs) done({ id, ok: false, error: `the bibliography worker stopped: ${String(err)}` });
        this.#jobs.clear();
      };
      w.on('error', fail);
      w.on('exit', (code) => code !== 0 && fail(`exit ${code}`));
      this.#worker = w;
    } catch (err) {
      this.#gaveUp(`${this.#workerFile}: ${(err as Error).message}`);
    }
    return this.#worker;
  }

  /**
   * Loudly: a build that has the worker parses there, never quietly on main's thread instead (a
   * large bibliography would hold every window up). Each parse then answers with the reason.
   */
  #gaveUp(why: string): void {
    this.#workerError = `the bibliography worker could not be started (${why})`;
    console.error(`texforge: ${this.#workerError}; citations are not completed from .bib files`);
  }

  async #parse(file: string): Promise<BibDone & { thread: number }> {
    // no worker file (the unit tests): here
    if (this.#workerFile === null) return { id: 0, ...(await parseFile(file)), thread: 0 };
    const w = this.#startWorker();
    if (!w) return { id: 0, ok: false, error: this.#workerError ?? 'the bibliography worker is not running', thread: 0 };
    const id = this.#next++;
    return new Promise((resolve) => {
      this.#jobs.set(id, (d) => resolve({ ...d, thread: w.threadId }));
      w.postMessage({ id, path: file });
    });
  }

  /** Where a name points, and whether it may be read. */
  async resolve(ctx: BibContext, raw: unknown): Promise<Found> {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096 || raw.includes('\0')) return { status: 'error', message: 'not a file name', path: null };
    let name = raw.trim().replace(/^"(.*)"$/, '$1');
    if (name.startsWith('~/') || name === '~') name = path.join(os.homedir(), name.slice(2));
    // BibTeX adds `.bib`, biblatex wants it written: only a `.bib` file is ever read, whatever
    // the window names (the real path too, so a link named `.bib` to another file is refused)
    const variants = [/\.bib$/i.test(name) ? name : name + '.bib'];
    const bases = path.isAbsolute(name) ? [''] : [...new Set([path.join(ctx.root, path.dirname(ctx.main ?? '.')), ctx.root])];
    for (const base of bases) {
      for (const v of variants) {
        const lexical = base === '' ? path.resolve(v) : path.resolve(base, v);
        if (!/\.bib$/i.test(lexical)) continue;
        let real: string;
        let st: fs.Stats;
        try {
          real = await realpath(lexical);
          st = await stat(real);
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        if (!/\.bib$/i.test(real)) return { status: 'refused', path: lexical, message: 'a link to a file that is not a .bib file' };
        const inside = isWithin(ctx.root, lexical) && (linkPolicy() === 'follow' || isWithin(ctx.root, real));
        if (!inside && ctx.outside !== 'any' && !ctx.covers(lexical) && !ctx.covers(real)) {
          return { status: 'refused', path: lexical, message: 'outside the project, and not among the files you allowed it to read' };
        }
        if (st.size > MAX_BYTES) return { status: 'error', path: real, message: `larger than ${MAX_BYTES / 1048576} MB` };
        return { path: real, lexical, stamp: `${st.mtimeMs}:${st.size}`, size: st.size };
      }
    }
    return { status: 'missing', path: null, message: 'not found beside the main file or in the project' };
  }

  /** The bibliographies a window's document names. */
  async load(windowId: number, ctx: BibContext, names: unknown, known: unknown): Promise<BibResult[]> {
    const list = Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string').slice(0, MAX_NAMES) : [];
    const have: Record<string, string> = {};
    if (known && typeof known === 'object') {
      for (const [k, v] of Object.entries(known as Record<string, unknown>).slice(0, MAX_NAMES)) if (typeof v === 'string') have[k] = v;
    }
    const out: BibResult[] = [];
    const seen = new Set<string>();
    for (const name of list) {
      const f = await this.resolve(ctx, name);
      if ('status' in f) {
        out.push({ name, path: f.path, status: f.status, message: f.message });
        continue;
      }
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      this.#watch(windowId, f.path);
      if (have[f.path] === f.stamp) {
        out.push({ name, path: f.path, status: 'same', stamp: f.stamp });
        continue;
      }
      let c = this.#cache.get(f.path);
      if (!c || c.stamp !== f.stamp) {
        const d = await this.#parse(f.path);
        if (!d.ok || !d.packed) {
          out.push({ name, path: f.path, status: 'error', message: d.error ?? 'could not be read' });
          continue;
        }
        c = { stamp: f.stamp, packed: d.packed, parseMs: d.parseMs ?? 0 };
        this.#cache.set(f.path, c);
        this.timings.push({ path: f.path, bytes: f.size, entries: d.packed.count, ms: c.parseMs, thread: d.thread });
      }
      out.push({ name, path: f.path, status: 'ok', stamp: c.stamp, packed: c.packed, count: c.packed.count, parseMs: c.parseMs });
    }
    return out;
  }

  /** Watch a file a window asked for; when it changes, drop it from the cache and tell the window. */
  #watch(windowId: number, file: string): void {
    let windows = this.#watchers.get(file);
    if (!windows) {
      windows = new Set();
      this.#watchers.set(file, windows);
      const ws = windows;
      // polling: editors save by replacing the file, which an inode watch would lose
      fs.watchFile(file, { interval: 1500, persistent: false }, (cur, prev) => {
        if (cur.mtimeMs === prev.mtimeMs && cur.size === prev.size) return;
        this.#cache.delete(file);
        for (const id of ws) this.#notify(id, file);
      });
    }
    windows.add(windowId);
    // the window's most recently named last; past MAX_WATCHED_PER_WINDOW the least recent is let go
    const named = (this.#named.get(windowId) ?? []).filter((f) => f !== file);
    named.push(file);
    while (named.length > MAX_WATCHED_PER_WINDOW) this.#unwatch(windowId, named.shift()!);
    this.#named.set(windowId, named);
  }

  /** Window `windowId` no longer needs `file`: stop watching it when no window does. */
  #unwatch(windowId: number, file: string): void {
    const ws = this.#watchers.get(file);
    if (!ws) return;
    ws.delete(windowId);
    if (ws.size === 0) {
      fs.unwatchFile(file);
      this.#watchers.delete(file);
      this.#cache.delete(file);
    }
  }

  /** Files watched, and for how many windows (tests). */
  get watched(): ReadonlyMap<string, ReadonlySet<number>> {
    return this.#watchers;
  }

  /** A window closed: stop telling it. */
  forget(windowId: number): void {
    this.#named.delete(windowId);
    for (const [file, ws] of this.#watchers) {
      ws.delete(windowId);
      if (ws.size === 0) {
        fs.unwatchFile(file);
        this.#watchers.delete(file);
      }
    }
  }

  dispose(): void {
    for (const file of this.#watchers.keys()) fs.unwatchFile(file);
    this.#watchers.clear();
    void this.#worker?.terminate();
    this.#worker = null;
  }
}
