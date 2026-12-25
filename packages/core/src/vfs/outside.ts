/**
 * Files outside the project folder (docs/03 "Files outside the project", `BuildSettings.outside`).
 *
 * The engine names them by host path: an absolute path the document wrote
 * (`\bibliography{/Users/me/refs/all.bib}`), a relative one that climbs out of the project
 * (`../shared/macros`, resolved from the project folder), or `~/…` (kpathsea expands it with
 * `HOME`, which the session sets to the user's home). In the engine's namespace such a path is
 * itself: anything not under /p, /t, /tmp or /v (vfs/paths.ts, mount 'o').
 *
 * Two modes:
 * - `'any'` (what the application sends by default, the owner's choice): any file the user can
 *   read, as TeX Live does with `openin_any = a`. Symbolic links are followed, inside the project
 *   and out of it.
 * - a list (possibly empty): only real paths within the allowed files and folders. The rest is
 *   "not found", and reported once per path (`needs: 'outside-file'`). Symbolic links are resolved
 *   before comparing, on both sides: a link inside an allowed folder, or inside the project, that
 *   leads elsewhere is not followed.
 *
 * In both modes nothing outside the project is ever written (the VFS refuses: EROFS).
 *
 * TeX Live's own folders the engines are told of by host path (its variable font caches, texdist
 * font-caches.ts) are TeX Live's, not the document's: they may be read in both modes
 * (`texLive`), and are never reported.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import type { DiskSource, DiskStat } from './disk.ts';
import { NodeDisk } from './disk.ts';

export type OutsideSetting = readonly string[] | 'any';

/** The message of an `outside-file` diagnostic (confined mode). */
export function outsideMessage(path: string): string {
  return `This document reads ${path}, which is outside the project folder. TeXforge only reads outside a project when you allow it.`;
}

/** Whether `p` is `dir` or below it (both absolute, normalised). */
export function within(p: string, dir: string): boolean {
  return p === dir || dir === '/' || p.startsWith(dir + '/');
}

/**
 * The real path of `abs` (symbolic links resolved), also for a path that does not exist: the real
 * path of its nearest existing ancestor with the rest appended.
 */
export function realNearest(abs: string): string {
  let head = nodePath.resolve(abs);
  const rest: string[] = [];
  for (;;) {
    try {
      const r = fs.realpathSync(head);
      return rest.length === 0 ? r : nodePath.join(r, ...rest.reverse());
    } catch {
      const parent = nodePath.dirname(head);
      if (parent === head) return nodePath.resolve(abs);
      rest.push(nodePath.basename(head));
      head = parent;
    }
  }
}

export class OutsideAccess {
  readonly mode: 'any' | 'confined';
  /** The project folder, as given (resolved), and its real path. */
  readonly root: string;
  readonly realRoot: string;
  /** The host's file system from '/', read only (rel = the absolute path without its leading '/'). */
  readonly disk: DiskSource;
  /** The user's home: the engine's HOME, for kpathsea's `~`. */
  readonly home: string;
  /** Folders the tools search besides the project's (`ToolWorld.also`; session/paper-folder.ts). */
  also: readonly string[] = [];
  readonly #grants: Array<{ lexical: string; real: string }>;
  /** TeX Live's folders, readable in either mode (not grants: never listed as the user's). */
  readonly #texLive: Array<{ lexical: string; real: string }>;
  #reals = new Map<string, string>();

  constructor(root: string, setting: OutsideSetting, disk: DiskSource = new NodeDisk('/'), home: string = os.homedir(), texLive: readonly string[] = []) {
    this.root = nodePath.resolve(root);
    this.home = home;
    this.realRoot = realNearest(this.root);
    this.disk = disk;
    this.mode = setting === 'any' ? 'any' : 'confined';
    const absolute = (list: readonly string[]) => list.filter((g) => nodePath.isAbsolute(g)).map((g) => ({ lexical: nodePath.resolve(g), real: realNearest(g) }));
    this.#grants = setting === 'any' ? [] : absolute(setting);
    this.#texLive = setting === 'any' ? [] : absolute(texLive);
  }

  /** The allowed paths, as given (resolved), for reports. */
  get grants(): string[] {
    return this.#grants.map((g) => g.lexical);
  }

  /** Cached: answers are stable until `forget` (the VFS's view of the world is too). */
  real(abs: string): string {
    let r = this.#reals.get(abs);
    if (r === undefined) {
      r = realNearest(abs);
      this.#reals.set(abs, r);
    }
    return r;
  }

  /** Real paths may have changed (a link was retargeted, a file appeared). */
  forget(): void {
    this.#reals.clear();
  }

  /**
   * Where the engine runs, so that names resolve as natively (docs/04 §4.2): its working
   * directory is the project folder at its host path, not /p, so that a relative name climbing out
   * of it (`../shared/macros`, `../preamble`) reaches what lies beside it (the engine's file
   * system resolves `..` against the working directory before the VFS hears of the name). The
   * VFS's file system (TFFS) is mounted at every top-level entry of the host, so every host path
   * reaches the VFS, which maps the project folder's own paths to /p.
   *
   * `way` lists the folders from the top down to the project folder, the project folder last. TFFS
   * takes them for directories without asking (tffs.ts "The way down"): the VFS hears nothing of
   * them, in either mode, and whatever else lies in them is looked up when it is named: a file
   * beside the way down is a file, and one made while the engine runs is found.
   *
   * Names the engine's own file system keeps (/p, /t, /v, /tmp, /dev, /proc, /bin) hide host
   * entries of that name at the top. If the project folder's path starts with one, the real path
   * is tried; failing that, the engine stays in /p (a climbing name then does not leave /p).
   *
   * Windows: a host path (`C:\Users\…`) is not a path of the engine's POSIX file system, so the
   * engine stays in /p and nothing of the host is mounted: files outside the project are not
   * reached by name there (handover/win-linux.md).
   */
  engineLayout(platform: NodeJS.Platform = process.platform): { mounts: string[]; cwd: string; way: string[] } {
    const mounts = ['/p', '/t', '/v', '/tmp'];
    if (platform === 'win32') return { mounts, cwd: '/p', way: [] };
    const reserved = new Set(['p', 't', 'v', 'tmp', 'dev', 'proc', 'bin']);
    let top: string[] = [];
    try {
      top = fs.readdirSync('/').sort();
    } catch {
      // nothing listed: only the way down is mounted
    }
    for (const n of top) if (!reserved.has(n)) mounts.push('/' + n);
    const free = (p: string) => {
      const s = p.split('/').filter(Boolean);
      return s.length > 0 && !reserved.has(s[0]!);
    };
    const cwd = free(this.root) ? this.root : free(this.realRoot) ? this.realRoot : null;
    if (cwd === null) return { mounts, cwd: '/p', way: [] };
    const segs = cwd.split('/').filter(Boolean);
    const way = segs.map((_, i) => '/' + segs.slice(0, i + 1).join('/'));
    if (!mounts.includes(way[0]!)) mounts.push(way[0]!);
    return { mounts, cwd, way };
  }

  /** Whether host path `abs` may be read (it may still not exist). */
  allowed(abs: string): boolean {
    if (this.mode === 'any') return true;
    const r = this.real(abs);
    return this.#grants.some((g) => within(r, g.real)) || this.#texLive.some((g) => within(r, g.real));
  }

  /** Whether `abs`'s real path is in the project folder. */
  inProject(abs: string): boolean {
    return within(this.real(abs), this.realRoot);
  }

  /**
   * Confined mode: `abs` is a directory on the way to an allowed path or to the project folder (so
   * that a program walking down to it, as Emscripten's file system does, gets there). Its listing
   * holds only the names on the way.
   */
  leadsTo(abs: string): string[] | null {
    if (this.mode === 'any') return null;
    const names = new Set<string>();
    for (const g of [...this.#grants, ...this.#texLive, { lexical: this.root, real: this.realRoot }]) {
      for (const p of [g.lexical, g.real]) {
        if (p === abs || !within(p, abs)) continue;
        const rest = abs === '/' ? p.slice(1) : p.slice(abs.length + 1);
        names.add(rest.split('/')[0]!);
      }
    }
    return names.size > 0 ? [...names].sort() : null;
  }

  /**
   * The project folder as the VFS reads it. In 'any' mode, the disk itself (links followed). In
   * confined mode, a path whose real path leaves the project and is not allowed is absent; the VFS
   * asks `denied` for the path to report.
   */
  project(source: DiskSource): DiskSource & { denied(rel: string): string | null; failure(rel: string): string | null } {
    // A name with '..', '.' or an empty part is not the VFS's (it normalises): absent, as texdist's
    // ConfinedDisk has it, never a path outside the folder.
    const odd = (rel: string) => rel.startsWith('/') || rel.includes('\0') || rel.includes('//') || rel.endsWith('/') || rel.split('/').some((s) => s === '..' || s === '.');
    if (this.mode === 'any') return { stat: (r) => (odd(r) ? null : source.stat(r)), read: (r) => (odd(r) ? null : source.read(r)), list: (r) => (odd(r) ? null : source.list(r)), failure: (r) => (odd(r) ? null : (source.failure?.(r) ?? null)), denied: () => null };
    const root = this.root;
    const check = (rel: string): string | null => {
      if (odd(rel)) return '';
      const abs = rel === '' ? root : nodePath.join(root, ...rel.split('/'));
      const r = this.real(abs);
      return within(r, this.realRoot) || this.#grants.some((g) => within(r, g.real)) ? null : r;
    };
    return {
      // A directory reached through a link out is there but empty, so that a program walks down to
      // the file it wants, which is then reported (as for a host directory, vfs.ts #resolve).
      stat: (rel: string): DiskStat | null => {
        const r = check(rel);
        if (r === null) return source.stat(rel);
        const st = r === '' ? null : source.stat(rel);
        return st?.kind === 'dir' ? st : null;
      },
      read: (rel: string) => (check(rel) === null ? source.read(rel) : null),
      failure: (rel: string) => (check(rel) === null ? (source.failure?.(rel) ?? null) : null),
      list: (rel: string) => {
        const r = check(rel);
        if (r === null) return source.list(rel);
        return r !== '' && source.stat(rel)?.kind === 'dir' ? [] : null;
      },
      denied: (rel: string) => {
        const r = check(rel);
        return r !== null && r !== '' && source.stat(rel)?.kind === 'file' ? r : null;
      },
    };
  }
}
