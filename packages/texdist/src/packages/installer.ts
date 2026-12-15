/**
 * Packages on demand (docs/10 §4): for the built-in tree, a file the engine cannot find is looked
 * up in the package index; with the user's consent the package and its hard dependencies are
 * downloaded from the pinned repository, verified against the database's size and SHA-512,
 * unpacked into the per-user tree, ls-R and pdftex.map are regenerated and the tree's fingerprint
 * is bumped.
 *
 * All-or-nothing: every archive is downloaded, verified and unpacked in memory first; files are
 * then staged inside the tree and moved into place, with everything they replace kept aside
 * until the new state is written. Any failure puts the tree back as it was.
 *
 * Only the archive's URL (`<repository>/archive/<package>.tar.xz`) is ever requested. No file
 * name, document content or project name is sent.
 */
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { ensureUserTree, readUserTreeState, updateLsR, userTreeFingerprint, writeUserTreeState } from '../usertree.ts';
import type { InstalledPackage, UserTreeState } from '../usertree.ts';
import { readTar, xzDecompress } from './archive.ts';
import { PDFTEX_MAP, writeFontMap } from './fontmap.ts';
import type { BaseMap } from './fontmap.ts';
import type { PackageIndex, PackageInfo } from './index.ts';

/** TeX Live 2025, frozen (docs/10 §4: the tlnet-final of the year the engines come from). */
export const PINNED_REPOSITORY = 'https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final';

export interface PackageRequest {
  /** The file the engine asked for, if any. Shown to the user; never sent. */
  file: string | null;
  packages: Array<{ name: string; revision: number; size: number | null }>;
  repository: string;
}

/**
 * "TeXforge may download TeX packages from CTAN" (docs/10 §4). The app implements it (asking
 * once and remembering); the default answers no.
 */
export interface PackageConsent {
  ask(request: PackageRequest): Promise<boolean>;
}

export const denyPackages: PackageConsent = { ask: async () => false };

export type Fetch = (url: string, options: { maxBytes: number; timeoutMs: number }) => Promise<Uint8Array>;

/** Plain HTTP(S) GET with Node's fetch: no cookies, no extra headers, a size and time limit. */
export const httpFetch: Fetch = async (url, { maxBytes, timeoutMs }) => {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal, redirect: 'follow', credentials: 'omit' });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const len = Number(res.headers.get('content-length') ?? 'NaN');
    if (len > maxBytes) throw new Error(`${url} is larger than ${maxBytes} bytes`);
    const reader = res.body!.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`${url} is larger than ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } finally {
    clearTimeout(timer);
  }
};

export interface InstallerOptions {
  /** The per-user tree (created if missing). */
  userTree: string;
  index: PackageIndex;
  /** Default PINNED_REPOSITORY. */
  repository?: string;
  consent?: PackageConsent;
  fetch?: Fetch;
  /** Whether a dependency is already provided by the other trees (presentIn). Default: never. */
  present?: (p: PackageInfo) => boolean;
  /** The base pdftex.map the per-user one extends (the next tree's). */
  baseMap?: () => BaseMap | null;
  /** A map file named by a package but not shipped in its archive. */
  findMap?: (file: string) => Uint8Array | null;
  /** Per download. Default 60 s. */
  timeoutMs?: number;
  /** Per archive, and for its unpacked contents ×8. Default 64 MiB. */
  maxBytes?: number;
  onStatus?: (s: { phase: 'downloading' | 'installing'; package: string }) => void;
}

export type InstallStatus = 'installed' | 'already-installed' | 'not-found' | 'declined' | 'failed';

export interface InstallResult {
  status: InstallStatus;
  /** Packages installed by this call. */
  packages: string[];
  /** The package that provides the requested file (provide()). */
  provider?: { package: string; path: string };
  /** The per-user tree's fingerprint after the call (docs/10 §2). */
  fingerprint: string | null;
  diagnostics: string[];
}

interface Prepared {
  pkg: PackageInfo;
  files: Array<{ rel: string; data: Uint8Array }>;
}

function sha512(b: Uint8Array): string {
  return createHash('sha512').update(b).digest('hex');
}

/** One installer per per-user tree; requests are handled one at a time. */
export class PackageInstaller {
  readonly options: InstallerOptions;
  readonly repository: string;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: InstallerOptions) {
    this.options = options;
    this.repository = (options.repository ?? PINNED_REPOSITORY).replace(/\/+$/, '');
  }

  get fingerprint(): string | null {
    const s = readUserTreeState(this.options.userTree);
    return s ? userTreeFingerprint(s) : null;
  }

  /** `tf_missing(name, format)`: find the package that provides the file, ask, install. */
  provide(file: string, format?: number): Promise<InstallResult> {
    const p = this.options.index.resolve(file, format);
    if (!p) return Promise.resolve({ status: 'not-found', packages: [], fingerprint: this.fingerprint, diagnostics: [`no TeX Live package provides ${file}`] });
    return this.#serial(() => this.#install([p.package], file)).then((r) => ({ ...r, provider: p }));
  }

  /** Install packages by name, with their hard dependencies. */
  install(names: readonly string[]): Promise<InstallResult> {
    return this.#serial(() => this.#install(names, null));
  }

  #serial<T>(f: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(f, f);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #install(names: readonly string[], file: string | null): Promise<InstallResult> {
    const o = this.options;
    const diagnostics: string[] = [];
    const unknown = names.filter((n) => !o.index.package(n));
    if (unknown.length) return { status: 'not-found', packages: [], fingerprint: this.fingerprint, diagnostics: unknown.map((n) => `no package ${n} in the package index`) };
    const state0 = readUserTreeState(o.userTree);
    const installed = (p: PackageInfo) => state0?.packages[p.name]?.revision === p.revision;
    const wanted = o.index.closure(names, (p) => installed(p) || !!o.present?.(p)).filter((p) => !installed(p));
    if (wanted.length === 0) return { status: 'already-installed', packages: [], fingerprint: this.fingerprint, diagnostics };

    const request: PackageRequest = { file, packages: wanted.map((p) => ({ name: p.name, revision: p.revision, size: p.containersize })), repository: this.repository };
    if (!(await (o.consent ?? denyPackages).ask(request))) {
      return { status: 'declined', packages: [], fingerprint: this.fingerprint, diagnostics: [`downloading ${wanted.map((p) => p.name).join(', ')} was not allowed`] };
    }

    // 1. Download, verify and unpack everything in memory.
    const prepared: Prepared[] = [];
    try {
      for (const pkg of wanted) prepared.push(await this.#prepare(pkg, diagnostics));
    } catch (e) {
      diagnostics.push(`installing ${wanted.map((p) => p.name).join(', ')} failed: ${(e as Error).message}; nothing was changed`);
      return { status: 'failed', packages: [], fingerprint: this.fingerprint, diagnostics };
    }

    // 2. Commit to the tree.
    try {
      for (const p of prepared) o.onStatus?.({ phase: 'installing', package: p.pkg.name });
      const state = commit(o.userTree, prepared, o.baseMap?.() ?? null, o.findMap, diagnostics);
      return { status: 'installed', packages: prepared.map((p) => p.pkg.name), fingerprint: userTreeFingerprint(state), diagnostics };
    } catch (e) {
      diagnostics.push(`installing ${wanted.map((p) => p.name).join(', ')} failed: ${(e as Error).message}; the per-user tree was left as it was`);
      return { status: 'failed', packages: [], fingerprint: this.fingerprint, diagnostics };
    }
  }

  async #prepare(pkg: PackageInfo, diagnostics: string[]): Promise<Prepared> {
    const o = this.options;
    const maxBytes = o.maxBytes ?? 64 * 1024 * 1024;
    if (!pkg.containerchecksum) throw new Error(`the package database gives no checksum for ${pkg.name}`);
    if (!/^[A-Za-z0-9._+-]+$/.test(pkg.name)) throw new Error(`unusable package name ${JSON.stringify(pkg.name)}`);
    o.onStatus?.({ phase: 'downloading', package: pkg.name });
    const url = `${this.repository}/archive/${pkg.name}.tar.xz`;
    const bytes = await (o.fetch ?? httpFetch)(url, { maxBytes, timeoutMs: o.timeoutMs ?? 60_000 });
    const from = o.index.source === this.repository ? '' : ` (the package index comes from ${o.index.source}, not from ${this.repository})`;
    if (pkg.containersize !== null && bytes.length !== pkg.containersize) throw new Error(`${pkg.name}.tar.xz has ${bytes.length} bytes, the database says ${pkg.containersize}${from}`);
    if (sha512(bytes) !== pkg.containerchecksum) throw new Error(`${pkg.name}.tar.xz does not match the checksum in the package database${from}`);
    const tar = await xzDecompress(bytes, maxBytes * 8);
    const { files, skipped } = readTar(tar);
    for (const s of skipped) diagnostics.push(`${pkg.name}: ${s.path} not installed (${s.reason})`);
    const out: Prepared['files'] = [];
    for (const f of files) {
      // texmf-dist/… goes into the tree; tlpkg/ (the package's tlpobj) and anything else stays out.
      if (!f.path.startsWith('texmf-dist/')) continue;
      const rel = f.path.slice('texmf-dist/'.length);
      if (!rel || rel === 'ls-R' || rel.split('/').some((s) => s.startsWith('.')) || rel === PDFTEX_MAP) {
        diagnostics.push(`${pkg.name}: ${rel || f.path} not installed (reserved name)`);
        continue;
      }
      out.push({ rel, data: f.data });
    }
    return { pkg, files: out };
  }
}

/** Write the prepared packages into the tree, or leave it as it was. Returns the new state. */
function commit(tree: string, prepared: Prepared[], baseMap: BaseMap | null, findMap: ((f: string) => Uint8Array | null) | undefined, diagnostics: string[]): UserTreeState {
  const state0 = ensureUserTree(tree);
  const txid = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const staging = nodePath.join(tree, '.staging', txid);
  const backup = nodePath.join(tree, '.backup', txid);
  const lock = nodePath.join(tree, '.staging', 'lock');
  fs.mkdirSync(nodePath.dirname(lock), { recursive: true });
  let lockFd: number;
  try {
    lockFd = fs.openSync(lock, 'wx');
  } catch {
    throw new Error('another installation into the per-user tree is in progress');
  }
  const abs = (rel: string) => nodePath.join(tree, ...rel.split('/'));
  /** Paths placed (to remove on rollback) and paths moved aside (to restore). */
  const placed: string[] = [];
  const movedAside: Array<{ from: string; to: string }> = [];
  const madeDirs: string[] = [];
  const mkdirs = (dir: string) => {
    const missing: string[] = [];
    for (let d = dir; !fs.existsSync(d); d = nodePath.dirname(d)) missing.unshift(d);
    for (const d of missing) {
      fs.mkdirSync(d);
      madeDirs.push(d);
    }
  };
  const realTree = fs.realpathSync(tree);
  const setAside = (file: string) => {
    if (!fs.existsSync(file)) return;
    const to = nodePath.join(backup, nodePath.relative(tree, file));
    fs.mkdirSync(nodePath.dirname(to), { recursive: true });
    fs.renameSync(file, to);
    movedAside.push({ from: file, to });
  };
  try {
    // Who owns what: a file of another package, or one the user put there, is not overwritten.
    const owner = new Map<string, string>();
    for (const [name, p] of Object.entries(state0.packages)) for (const f of p.files) owner.set(f, name);
    const replacing = new Set(prepared.map((p) => p.pkg.name));
    for (const p of prepared) {
      for (const f of p.files) {
        const own = owner.get(f.rel);
        const target = abs(f.rel);
        // Never through a symbolic link that leads out of the tree.
        let parent = nodePath.dirname(target);
        while (!fs.existsSync(parent)) parent = nodePath.dirname(parent);
        const rp = fs.realpathSync(parent);
        if (rp !== realTree && !rp.startsWith(realTree + nodePath.sep)) throw new Error(`${f.rel} would be written outside the per-user tree`);
        if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${f.rel} is a symbolic link in the per-user tree`);
        if (own && !replacing.has(own)) throw new Error(`${f.rel} belongs to the installed package ${own}`);
        if (!own && fs.existsSync(target)) throw new Error(`${f.rel} already exists in the per-user tree and is not from a package`);
      }
    }
    // Stage.
    for (const p of prepared) {
      for (const f of p.files) {
        const s = nodePath.join(staging, ...f.rel.split('/'));
        fs.mkdirSync(nodePath.dirname(s), { recursive: true });
        fs.writeFileSync(s, f.data);
      }
    }
    // Old files of the packages being replaced (a newer revision may drop some).
    for (const p of prepared) for (const f of state0.packages[p.pkg.name]?.files ?? []) setAside(abs(f));
    // Move into place.
    for (const p of prepared) {
      for (const f of p.files) {
        const t = abs(f.rel);
        mkdirs(nodePath.dirname(t));
        setAside(t);
        fs.renameSync(nodePath.join(staging, ...f.rel.split('/')), t);
        placed.push(t);
      }
    }
    // New state, font map, ls-R; the previous versions are set aside first.
    const state: UserTreeState = { id: state0.id, generation: state0.generation + 1, packages: { ...state0.packages } };
    const now = new Date().toISOString();
    for (const p of prepared) {
      const entry: InstalledPackage = { revision: p.pkg.revision, files: p.files.map((f) => f.rel), maps: p.pkg.maps, installed: now };
      state.packages[p.pkg.name] = entry;
    }
    for (const rel of [PDFTEX_MAP, 'ls-R']) {
      const f = abs(rel);
      if (fs.existsSync(f)) {
        const to = nodePath.join(backup, rel);
        fs.mkdirSync(nodePath.dirname(to), { recursive: true });
        fs.copyFileSync(f, to);
        movedAside.push({ from: f, to });
      } else placed.push(f);
    }
    const stateFile = abs('texforge-tree.json');
    const stateBackup = nodePath.join(backup, 'texforge-tree.json');
    fs.mkdirSync(backup, { recursive: true });
    fs.copyFileSync(stateFile, stateBackup);
    movedAside.push({ from: stateFile, to: stateBackup });
    mkdirs(nodePath.dirname(abs(PDFTEX_MAP)));
    const missing = writeFontMap(tree, state, baseMap, findMap);
    for (const m of missing) diagnostics.push(`font map ${m} was not found; fonts it names will be missing`);
    updateLsR(tree);
    writeUserTreeState(tree, state); // the commit point
    fs.rmSync(backup, { recursive: true, force: true });
    return state;
  } catch (e) {
    // Roll back: remove what was placed, put back what was set aside, remove new directories.
    for (const p of placed.reverse()) fs.rmSync(p, { force: true });
    for (const m of movedAside.reverse()) {
      try {
        fs.mkdirSync(nodePath.dirname(m.from), { recursive: true });
        fs.renameSync(m.to, m.from);
      } catch {
        /* keep going: restore as much as possible */
      }
    }
    for (const d of madeDirs.reverse()) {
      try {
        fs.rmdirSync(d);
      } catch {
        /* not empty: something was restored into it */
      }
    }
    fs.rmSync(backup, { recursive: true, force: true });
    throw e;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
    fs.closeSync(lockFd);
    fs.rmSync(lock, { force: true });
    for (const d of ['.staging', '.backup']) {
      try {
        fs.rmdirSync(nodePath.join(tree, d));
      } catch {
        /* not empty or absent */
      }
    }
  }
}

/**
 * A `present` test for dependencies against ls-R basenames of the other trees: a package counts
 * as present when most of a sample of its run files are found.
 */
export function presentIn(basenames: (name: string) => boolean): (p: PackageInfo) => boolean {
  return (p) => {
    const sample = p.runfiles.filter((f) => !/\/(README|LICENSE|NOTICE|CHANGES)[^/]*$/i.test(f)).slice(0, 8);
    if (sample.length === 0) return true; // nothing to install that TeX could find
    const found = sample.filter((f) => basenames(f.slice(f.lastIndexOf('/') + 1))).length;
    return found * 2 > sample.length;
  };
}
