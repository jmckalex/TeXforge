/**
 * The host machine as `dist` sees it: which operating system, its environment, the home
 * directory, and read-only file-system queries. Everything that looks at the machine goes through
 * a `HostEnv`, so that discovery can be tested against fake Windows and Linux layouts on any
 * machine (docs/10 §1).
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';

export type PlatformName = 'darwin' | 'win32' | 'linux';

export interface HostStat {
  kind: 'file' | 'dir' | 'other';
  size: number;
  mtimeMs: number;
}

/** Read-only file-system queries, in the host's own path syntax. */
export interface HostFs {
  /** Follows symbolic links; null if nothing is there. */
  stat(p: string): HostStat | null;
  readdir(p: string): string[] | null;
  readFile(p: string): Uint8Array | null;
  /** The canonical path (symbolic links resolved), or null if it does not exist. */
  realpath(p: string): string | null;
}

export interface HostEnv {
  platform: PlatformName;
  env: Readonly<Record<string, string | undefined>>;
  home: string;
  fs: HostFs;
  /** `node:path` for the platform's syntax (posix or win32). */
  path: nodePath.PlatformPath;
  /**
   * Run a program and return its standard output, or null if it could not be run or failed.
   * Used only to ask `kpsewhich` during discovery. Absent: never run anything. The program sees
   * PATH and `env` only (kpathsea's variables, when the answer depends on them).
   */
  run?(file: string, args: readonly string[], env?: Readonly<Record<string, string>>): string | null;
}

export const nodeFs: HostFs = {
  stat(p) {
    try {
      const st = fs.statSync(p, { throwIfNoEntry: false });
      if (!st) return null;
      return { kind: st.isFile() ? 'file' : st.isDirectory() ? 'dir' : 'other', size: st.size, mtimeMs: st.mtimeMs };
    } catch {
      return null;
    }
  },
  readdir(p) {
    try {
      return fs.readdirSync(p).sort();
    } catch {
      return null;
    }
  },
  readFile(p) {
    try {
      const b = fs.readFileSync(p);
      return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    } catch {
      return null;
    }
  },
  realpath(p) {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return null;
    }
  },
};

function currentPlatform(): PlatformName {
  const p = process.platform;
  return p === 'win32' ? 'win32' : p === 'darwin' ? 'darwin' : 'linux';
}

/** The machine this process runs on. */
export function nodeHost(options: { env?: Record<string, string | undefined>; allowRun?: boolean } = {}): HostEnv {
  const platform = currentPlatform();
  const host: HostEnv = {
    platform,
    env: options.env ?? process.env,
    home: os.homedir(),
    fs: nodeFs,
    path: platform === 'win32' ? nodePath.win32 : nodePath.posix,
  };
  if (options.allowRun !== false) {
    host.run = (file, args, env) => {
      const r = spawnSync(file, [...args], { encoding: 'utf8', timeout: 10_000, windowsHide: true, env: { ...env, PATH: process.env.PATH ?? '' } });
      if (r.error || r.status !== 0) return null;
      return r.stdout;
    };
  }
  return host;
}

// ------------------------------------------------------------------ fake layouts for tests

type FakeNode = { t: 'file'; bytes: Uint8Array; mtimeMs: number } | { t: 'dir'; mtimeMs: number } | { t: 'link'; to: string };

/**
 * An in-memory file system in either path syntax, for testing discovery against Windows and
 * Linux layouts. Paths are compared case-sensitively after normalisation (Windows: backslashes,
 * drive letter upper-cased).
 */
export class MemoryHostFs implements HostFs {
  readonly path: nodePath.PlatformPath;
  readonly #nodes = new Map<string, FakeNode>();
  mtimeMs = 1_700_000_000_000;

  constructor(path: nodePath.PlatformPath) {
    this.path = path;
  }

  #norm(p: string): string {
    let n = this.path.normalize(p);
    if (this.path === nodePath.win32 && /^[a-z]:/.test(n)) n = n[0]!.toUpperCase() + n.slice(1);
    if (n.length > 1 && (n.endsWith('/') || n.endsWith('\\')) && !/^[A-Za-z]:\\$/.test(n)) n = n.slice(0, -1);
    return n;
  }

  #mkdirs(dir: string): void {
    const d = this.#norm(dir);
    if (this.#nodes.has(d)) return;
    const parent = this.path.dirname(d);
    if (parent !== d) this.#mkdirs(parent);
    this.#nodes.set(d, { t: 'dir', mtimeMs: this.mtimeMs });
  }

  /** Create a file (and its directories). */
  file(p: string, content: string | Uint8Array = ''): this {
    const n = this.#norm(p);
    this.#mkdirs(this.path.dirname(n));
    this.#nodes.set(n, { t: 'file', bytes: typeof content === 'string' ? new TextEncoder().encode(content) : content, mtimeMs: this.mtimeMs });
    return this;
  }

  dir(p: string): this {
    this.#mkdirs(p);
    return this;
  }

  /** A symbolic link at `p` to the absolute path `to`. */
  link(p: string, to: string): this {
    const n = this.#norm(p);
    this.#mkdirs(this.path.dirname(n));
    this.#nodes.set(n, { t: 'link', to });
    return this;
  }

  #resolve(p: string, depth = 0): { path: string; node: FakeNode } | null {
    if (depth > 20) return null;
    const n = this.#norm(p);
    // Resolve links in each prefix, from the root down.
    const root = this.path.parse(n).root;
    const parts = n.slice(root.length).split(this.path.sep).filter(Boolean);
    let cur = root;
    let node: FakeNode | undefined = this.#nodes.get(this.#norm(root)) ?? { t: 'dir', mtimeMs: this.mtimeMs };
    for (const part of parts) {
      cur = this.#norm(this.path.join(cur, part));
      node = this.#nodes.get(cur);
      if (!node) return null;
      if (node.t === 'link') {
        const r = this.#resolve(this.path.resolve(this.path.dirname(cur), node.to), depth + 1);
        if (!r) return null;
        cur = r.path;
        node = r.node;
      }
    }
    return { path: cur, node };
  }

  stat(p: string): HostStat | null {
    const r = this.#resolve(p);
    if (!r) return null;
    if (r.node.t === 'file') return { kind: 'file', size: r.node.bytes.length, mtimeMs: r.node.mtimeMs };
    if (r.node.t === 'dir') return { kind: 'dir', size: 0, mtimeMs: r.node.mtimeMs };
    return null;
  }

  readdir(p: string): string[] | null {
    const r = this.#resolve(p);
    if (!r || r.node.t !== 'dir') return null;
    const prefix = r.path.endsWith(this.path.sep) ? r.path : r.path + this.path.sep;
    const names = new Set<string>();
    for (const k of this.#nodes.keys()) {
      if (k.startsWith(prefix) && k !== r.path) {
        const rest = k.slice(prefix.length);
        if (rest && !rest.includes(this.path.sep)) names.add(rest);
      }
    }
    return [...names].sort();
  }

  readFile(p: string): Uint8Array | null {
    const r = this.#resolve(p);
    return r && r.node.t === 'file' ? r.node.bytes : null;
  }

  realpath(p: string): string | null {
    return this.#resolve(p)?.path ?? null;
  }
}

/** A fake host: a platform, a home directory, an environment and a `MemoryHostFs`. */
export function fakeHost(platform: PlatformName, options: { home?: string; env?: Record<string, string | undefined>; run?: HostEnv['run'] } = {}): HostEnv & { fs: MemoryHostFs } {
  const path = platform === 'win32' ? nodePath.win32 : nodePath.posix;
  const home = options.home ?? (platform === 'win32' ? 'C:\\Users\\user' : platform === 'darwin' ? '/Users/user' : '/home/user');
  const memfs = new MemoryHostFs(path);
  memfs.dir(home);
  const host: HostEnv & { fs: MemoryHostFs } = { platform, env: options.env ?? {}, home, fs: memfs, path };
  if (options.run) host.run = options.run;
  return host;
}

// ------------------------------------------------------------------ per-user directories

export interface AppDirs {
  /** Per-user data (docs/10 §8): texmf-local, texmf-var, cache, index live here. */
  data: string;
  /** User settings (docs/11 §4), including the shell-escape grants. */
  config: string;
}

/**
 * The platform's per-user directories for TeXforge. `TEXFORGE_DATA_DIR` / `TEXFORGE_CONFIG_DIR`
 * override them (tests, portable installs). The app may pass Electron's `userData` instead.
 */
export function appDirs(host: HostEnv): AppDirs {
  const { env, home, path } = host;
  let data: string;
  let config: string;
  if (host.platform === 'darwin') {
    data = config = path.join(home, 'Library', 'Application Support', 'TeXforge');
  } else if (host.platform === 'win32') {
    data = path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'TeXforge');
    config = path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'TeXforge');
  } else {
    data = path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'texforge');
    config = path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'texforge');
  }
  return { data: env.TEXFORGE_DATA_DIR || data, config: env.TEXFORGE_CONFIG_DIR || config };
}

/** The layout of the data directory (docs/10 §8). */
export function dataLayout(host: HostEnv, dataDir = appDirs(host).data) {
  const p = host.path;
  return {
    userTree: p.join(dataDir, 'texmf-local'),
    texmfVar: p.join(dataDir, 'texmf-var'),
    cache: p.join(dataDir, 'cache'),
    index: p.join(dataDir, 'index'),
  };
}
