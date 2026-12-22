/**
 * Finding the machine's TeX Live (docs/10 §1), without assuming this machine's paths.
 *
 * Order: a tree named in settings (`TEXFORGE_TEXMF` or the preference); then `kpsewhich` on the
 * PATH (asked for TEXMFROOT); then the usual places for the platform. The trees of an
 * installation are what its own texmf.cnf files say `TEXMF` is, read the way kpathsea reads them
 * from the binary's location (SELFAUTOLOC and friends), so the TeX Live layout, Debian's split
 * layout and a user installation are all handled by the same code.
 *
 * The user's own TEXMFVAR and TEXMFCONFIG (caches and generated files of the native programs:
 * luaotfload's cache, formats, mktex fonts) are left out: TeXforge's engines have their own
 * writable cache tree (/v). TEXMFHOME, the user's own files, is kept.
 */
import { Cnf, DEFAULT_TEXMFCNF } from './cnf.ts';
import { findMiKTeX } from './miktex.ts';
import type { MiKTeXInstall, MiKTeXRegistry } from './miktex.ts';
import type { HostEnv } from './platform.ts';

/** `fonts`: one of the computer's font folders, named by OSFONTDIR only (system-fonts.ts). */
export type TreeRole = 'config' | 'user' | 'builtin' | 'settings' | 'home' | 'local' | 'sysconfig' | 'sysvar' | 'dist' | 'main' | 'other' | 'fonts';

export interface FoundTree {
  role: TreeRole;
  /** Absolute host path. */
  path: string;
  /** `!!` in TEXMF: only its ls-R is searched. */
  dbOnly: boolean;
  /** It has an `ls-R`. */
  hasLsR: boolean;
}

export interface TexLiveInstall {
  /** TEXMFROOT. */
  root: string;
  /** The directory holding kpsewhich and the other programs (SELFAUTOLOC), if found. */
  binDir: string | null;
  /** From release-texlive.txt, or the root's last path component. */
  year: number | null;
  /** The first line of release-texlive.txt, if any. */
  version: string | null;
  foundBy: 'settings' | 'kpsewhich' | 'search';
  /** The installation's texmf.cnf files, in the order kpathsea reads them. */
  cnfFiles: string[];
  /** Their merged content, with SELFAUTO* set. */
  cnf: Cnf;
  /** The trees, in TEXMF order, existing ones only, without the user's TEXMFVAR/TEXMFCONFIG. */
  trees: FoundTree[];
  /** tlpkg/texlive.tlpdb, if present (part of the fingerprint). */
  tlpdb: string | null;
  /** The path of the base texmf.cnf (TEXMFDIST/web2c/texmf.cnf, or the last cnf read). */
  baseCnf: string | null;
}

export interface FindOptions {
  /** A tree or TeX Live root named in settings. Default: `TEXFORGE_TEXMF` from the environment. */
  settingsPath?: string | null;
  /** Skip `kpsewhich` on the PATH (as when the app is started from the desktop). */
  ignorePath?: boolean;
  /** MiKTeX: whether to look for it when no TeX Live is found (default true), or before TeX Live ('first'). */
  miktex?: boolean | 'first';
  /** Windows: a reader of MiKTeX's registry key (miktex.ts); none by default. */
  registry?: MiKTeXRegistry | null;
}

export type Discovery =
  | { kind: 'texlive'; texlive: TexLiveInstall; searched: string[] }
  | { kind: 'miktex'; miktex: MiKTeXInstall; searched: string[] }
  | { kind: 'settings-tree'; path: string; searched: string[] }
  | { kind: 'none'; searched: string[] };

const KNOWN_ARCH_DIRS = [
  'universal-darwin', 'x86_64-darwinlegacy', 'x86_64-darwin', 'aarch64-darwin',
  'x86_64-linux', 'aarch64-linux', 'x86_64-linuxmusl', 'aarch64-linuxmusl', 'armhf-linux', 'i386-linux',
  'windows', 'win64', 'win32', 'amd64-freebsd', 'x86_64-solaris',
];

function exeNames(host: HostEnv, name: string): string[] {
  if (host.platform !== 'win32') return [name];
  const exts = (host.env.PATHEXT ?? '.EXE;.BAT;.CMD').split(';').filter(Boolean);
  return [name + '.exe', ...exts.map((e) => name + e.toLowerCase())];
}

function isFile(host: HostEnv, p: string): boolean {
  return host.fs.stat(p)?.kind === 'file';
}

function isDir(host: HostEnv, p: string): boolean {
  return host.fs.stat(p)?.kind === 'dir';
}

/** The first `name` executable in `dir`, or null. */
export function findProgramIn(host: HostEnv, dir: string, name: string): string | null {
  for (const n of exeNames(host, name)) {
    const p = host.path.join(dir, n);
    if (isFile(host, p)) return p;
  }
  return null;
}

/**
 * Whether `dir` holds MiKTeX's programs (its `kpsewhich` is MiKTeX's emulation, and asking it would
 * run a MiKTeX program): `initexmf` or a `miktex-*` program beside it, or the file is a link to one.
 */
export function isMiKTeXProgram(host: HostEnv, file: string): boolean {
  const real = host.fs.realpath(file) ?? file;
  if (/^miktex-/i.test(host.path.basename(real))) return true;
  const dir = host.path.dirname(real);
  return findProgramIn(host, dir, 'initexmf') !== null || findProgramIn(host, dir, 'miktex-kpsewhich') !== null;
}

/** `name` on the PATH, or null. */
export function findOnPath(host: HostEnv, name: string): string | null {
  const PATH = host.env.PATH ?? host.env.Path ?? '';
  for (const dir of PATH.split(host.path.delimiter)) {
    if (!dir) continue;
    const p = findProgramIn(host, dir, name);
    if (p) return p;
  }
  return null;
}

/** Directories under `parent` named like a year (2008–2099), newest first. */
function yearDirs(host: HostEnv, parent: string): string[] {
  const names = host.fs.readdir(parent) ?? [];
  return names
    .filter((n) => /^20\d\d$/.test(n))
    .sort((a, b) => Number(b) - Number(a))
    .map((n) => host.path.join(parent, n))
    .filter((p) => isDir(host, p));
}

/** The binary directory of a TeX Live root: bin/<arch> containing kpsewhich. */
export function binDirOfRoot(host: HostEnv, root: string): string | null {
  const bin = host.path.join(root, 'bin');
  const archs = host.fs.readdir(bin);
  if (!archs) return null;
  const ordered = [...archs].sort((a, b) => {
    const ia = KNOWN_ARCH_DIRS.indexOf(a);
    const ib = KNOWN_ARCH_DIRS.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  for (const a of ordered) {
    const d = host.path.join(bin, a);
    if (findProgramIn(host, d, 'kpsewhich')) return d;
  }
  return null;
}

/** The candidate binary directories and roots to try, in order, for the platform (docs/10 §1). */
export function usualPlaces(host: HostEnv): Array<{ bin?: string; root?: string }> {
  const p = host.path;
  const out: Array<{ bin?: string; root?: string }> = [];
  const roots = (parent: string) => yearDirs(host, parent).forEach((r) => out.push({ root: r }));
  if (host.platform === 'darwin') {
    out.push({ bin: '/Library/TeX/texbin' });
    roots('/usr/local/texlive');
    roots(p.join(host.home, 'texlive'));
  } else if (host.platform === 'win32') {
    const drive = host.env.SystemDrive || 'C:';
    roots(drive + '\\texlive');
    roots(p.join(host.home, 'texlive'));
  } else {
    roots('/usr/local/texlive');
    roots(p.join(host.home, 'texlive'));
    roots('/opt/texlive');
    // Distribution packages (Debian, Ubuntu, Fedora, Arch): programs in /usr/bin, trees in /usr/share.
    if (isDir(host, '/usr/share/texlive') || isDir(host, '/usr/share/texmf')) out.push({ bin: '/usr/bin' });
  }
  return out;
}

/** kpathsea's SELFAUTO* for a program in `binDir`, in kpathsea's own syntax (forward slashes). */
export function selfAuto(host: HostEnv, binDir: string): Record<string, string> {
  const p = host.path;
  const loc = binDir;
  const dir = p.dirname(loc);
  const parent = p.dirname(dir);
  const grand = p.dirname(parent);
  const fwd = (s: string) => (host.platform === 'win32' ? s.replace(/\\/g, '/') : s);
  return { SELFAUTOLOC: fwd(loc), SELFAUTODIR: fwd(dir), SELFAUTOPARENT: fwd(parent), SELFAUTOGRANDPARENT: fwd(grand) };
}

/** A path kpathsea produced, in the host's syntax. */
export function hostPath(host: HostEnv, s: string): string {
  if (host.platform !== 'win32') return host.path.normalize(s);
  const p = host.path.normalize(s.replace(/\//g, '\\'));
  return /^[a-z]:/.test(p) ? p[0]!.toUpperCase() + p.slice(1) : p;
}

/**
 * Where distributions' kpathsea is compiled to look for texmf.cnf, before TeX Live's own default
 * (Debian and Ubuntu: /etc/texmf/web2c; Fedora: /usr/share/texlive/texmf-dist/web2c; Arch:
 * /usr/share/texmf-dist/web2c). Used for programs in /usr/bin.
 */
export const DISTRIBUTION_CNF_DIRS = ['/etc/texmf/web2c', '/usr/share/texmf/web2c', '/usr/share/texlive/texmf-dist/web2c', '/usr/share/texmf-dist/web2c'];

/**
 * Variables kpathsea takes from the environment before texmf.cnf (an environment variable wins
 * over the file for every variable): those that move the trees, so that `TEXMFHOME=… tf` finds the
 * trees `TEXMFHOME=… kpsewhich` would.
 */
export const CNF_ENVIRONMENT = ['TEXMFHOME', 'TEXMFVAR', 'TEXMFCONFIG', 'TEXMFLOCAL', 'TEXMFSYSVAR', 'TEXMFSYSCONFIG', 'TEXMFDIST', 'TEXMFMAIN', 'TEXMFAUXTREES'];

/** Read an installation's texmf.cnf files from its binary directory (or root), as kpathsea would. */
export function loadInstallationCnf(host: HostEnv, binDir: string): { cnf: Cnf; files: string[] } {
  const overrides: Record<string, string> = selfAuto(host, binDir);
  for (const v of CNF_ENVIRONMENT) {
    const e = host.env[v];
    if (e !== undefined && e !== '') overrides[v] = e;
  }
  const cnf = new Cnf({ overrides, home: host.home, separator: host.platform === 'win32' ? ';' : ':', progname: 'kpsewhich' });
  const seen = new Set<string>();
  const files: string[] = [];
  const distro = host.platform === 'linux' && (binDir === '/usr/bin' || binDir === '/bin') ? DISTRIBUTION_CNF_DIRS.map((dir) => ({ dir })) : [];
  for (const e of [...distro, ...cnf.expandPath(DEFAULT_TEXMFCNF)]) {
    const dir = hostPath(host, e.dir);
    const f = host.path.join(dir, 'texmf.cnf');
    const real = host.fs.realpath(f);
    if (!real || seen.has(real) || !isFile(host, f)) continue;
    seen.add(real);
    const bytes = host.fs.readFile(f);
    if (!bytes) continue;
    cnf.add(new TextDecoder().decode(bytes), f);
    files.push(f);
  }
  return { cnf, files };
}

function samePath(host: HostEnv, a: string | undefined, b: string): boolean {
  if (a === undefined || a === '') return false;
  const na = hostPath(host, a);
  const nb = hostPath(host, b);
  return host.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/** The installation described by the cnf files found from `binDir`. Null if no texmf.cnf is found. */
export function describeInstallation(host: HostEnv, binDir: string, foundBy: TexLiveInstall['foundBy'], rootHint?: string): TexLiveInstall | null {
  const { cnf, files } = loadInstallationCnf(host, binDir);
  if (files.length === 0) return null;
  const rootRaw = cnf.value('TEXMFROOT') ?? rootHint;
  if (!rootRaw) return null;
  const root = hostPath(host, rootRaw);
  const vars: Record<string, string | undefined> = {};
  for (const v of ['TEXMFHOME', 'TEXMFVAR', 'TEXMFCONFIG', 'TEXMFSYSVAR', 'TEXMFSYSCONFIG', 'TEXMFLOCAL', 'TEXMFDIST', 'TEXMFMAIN']) vars[v] = cnf.value(v);
  const trees: FoundTree[] = [];
  const seen = new Set<string>();
  for (const e of cnf.path('TEXMF')) {
    if (!e.dir) continue;
    const path = hostPath(host, e.dir);
    if (samePath(host, vars.TEXMFVAR, path) || samePath(host, vars.TEXMFCONFIG, path)) continue;
    const key = host.platform === 'win32' ? path.toLowerCase() : path;
    if (seen.has(key) || !isDir(host, path)) continue;
    seen.add(key);
    let role: TreeRole = 'other';
    if (samePath(host, vars.TEXMFHOME, path)) role = 'home';
    else if (samePath(host, vars.TEXMFLOCAL, path)) role = 'local';
    else if (samePath(host, vars.TEXMFSYSCONFIG, path)) role = 'sysconfig';
    else if (samePath(host, vars.TEXMFSYSVAR, path)) role = 'sysvar';
    else if (samePath(host, vars.TEXMFDIST, path)) role = 'dist';
    else if (samePath(host, vars.TEXMFMAIN, path)) role = 'main';
    trees.push({ role, path, dbOnly: e.dbOnly, hasLsR: isFile(host, host.path.join(path, 'ls-R')) });
  }
  const dist = trees.find((t) => t.role === 'dist') ?? trees.find((t) => t.role === 'main');
  const baseCnfCandidate = dist ? host.path.join(dist.path, 'web2c', 'texmf.cnf') : null;
  const baseCnf = baseCnfCandidate && isFile(host, baseCnfCandidate) ? baseCnfCandidate : files[files.length - 1] ?? null;
  const tlpdbPath = host.path.join(root, 'tlpkg', 'texlive.tlpdb');
  let version: string | null = null;
  let year: number | null = null;
  const rel = host.fs.readFile(host.path.join(root, 'release-texlive.txt'));
  if (rel) {
    version = new TextDecoder().decode(rel).split(/\r?\n/)[0]?.trim() || null;
    const m = version ? /version (\d{4})/.exec(version) : null;
    if (m) year = Number(m[1]);
  }
  if (year === null) {
    const m = /^(20\d\d)$/.exec(host.path.basename(root));
    if (m) year = Number(m[1]);
  }
  const binOk = findProgramIn(host, binDir, 'kpsewhich') ? binDir : null;
  return {
    root,
    binDir: binOk,
    year,
    version,
    foundBy,
    cnfFiles: files,
    cnf,
    trees,
    tlpdb: isFile(host, tlpdbPath) ? tlpdbPath : null,
    baseCnf,
  };
}

/** Whether `dir` is a TeX Live root (has texmf-dist and a bin directory with kpsewhich, or at least texmf-dist/web2c/texmf.cnf). */
function looksLikeRoot(host: HostEnv, dir: string): boolean {
  return isFile(host, host.path.join(dir, 'texmf-dist', 'web2c', 'texmf.cnf'));
}

/**
 * Find the TeX tree to use, in the order of docs/10 §1 (the built-in tree, the last resort, is
 * the caller's: see `trees.ts`).
 */
export function findTexLive(host: HostEnv, options: FindOptions = {}): Discovery {
  const searched: string[] = [];
  const settings = options.settingsPath === undefined ? host.env.TEXFORGE_TEXMF : options.settingsPath;
  // TEXFORGE_MIKTEX=first prefers MiKTeX to a TeX Live on the same computer; =off never looks for it.
  const miktex = options.miktex ?? (host.env.TEXFORGE_MIKTEX === 'first' ? 'first' : host.env.TEXFORGE_MIKTEX === 'off' ? false : true);
  const lookForMiKTeX = (): Discovery | null => {
    const m = findMiKTeX(host, { settingsPath: null, ...(options.ignorePath ? { ignorePath: true } : {}), ...(options.registry ? { registry: options.registry } : {}) });
    searched.push(`MiKTeX: ${m ? m.installRoot : 'none'}`);
    return m ? { kind: 'miktex', miktex: m, searched } : null;
  };
  if (settings) {
    searched.push(`settings: ${settings}`);
    if (looksLikeRoot(host, settings)) {
      const bin = binDirOfRoot(host, settings) ?? host.path.join(settings, 'bin', 'none');
      const t = describeInstallation(host, bin, 'settings', settings);
      if (t) return { kind: 'texlive', texlive: t, searched };
    } else {
      // A MiKTeX installation root, or its texmfs folder, named in settings; else any TeX tree.
      const m = findMiKTeX(host, { settingsPath: settings });
      if (m) return { kind: 'miktex', miktex: m, searched };
      if (isDir(host, settings)) return { kind: 'settings-tree', path: settings, searched };
    }
  }
  if (miktex === 'first') {
    const m = lookForMiKTeX();
    if (m) return m;
  }
  if (!options.ignorePath) {
    const found = findOnPath(host, 'kpsewhich');
    // MiKTeX's kpsewhich is not TeX Live's, and asking it would run a MiKTeX program.
    const kpse = found && isMiKTeXProgram(host, found) ? null : found;
    searched.push(`PATH: ${kpse ?? (found ? `${found} (MiKTeX's)` : 'no kpsewhich')}`);
    if (kpse) {
      const real = host.fs.realpath(kpse) ?? kpse;
      const bin = host.path.dirname(real);
      let rootHint: string | undefined;
      const out = host.run?.(kpse, ['-var-value=TEXMFROOT']);
      if (out && out.trim()) rootHint = out.trim().split(/\r?\n/)[0];
      const t = describeInstallation(host, bin, 'kpsewhich', rootHint);
      if (t) {
        // kpsewhich's own answer is authoritative for the root.
        if (rootHint) t.root = hostPath(host, rootHint);
        return { kind: 'texlive', texlive: t, searched };
      }
    }
  }
  for (const place of usualPlaces(host)) {
    if (place.bin) {
      searched.push(place.bin);
      const real = host.fs.realpath(place.bin);
      if (!real || !findProgramIn(host, real, 'kpsewhich')) continue;
      const t = describeInstallation(host, real, 'search');
      if (t) return { kind: 'texlive', texlive: t, searched };
    } else if (place.root) {
      searched.push(place.root);
      const bin = binDirOfRoot(host, place.root);
      if (!bin) continue;
      const t = describeInstallation(host, bin, 'search', place.root);
      if (t) return { kind: 'texlive', texlive: t, searched };
    }
  }
  if (miktex === true) {
    const m = lookForMiKTeX();
    if (m) return m;
  }
  return { kind: 'none', searched };
}
