/**
 * MiKTeX as the TeX installation (docs/10 §1b), found by reading files only: no MiKTeX program is
 * ever run to find it, and nothing is written into it.
 *
 * MiKTeX keeps its files in several TDS trees, its "root directories": per user a configuration,
 * a data and an installation root (and roots the user registered), and, in a shared setup, the
 * same three for everyone. Where they are comes from, in MiKTeX's own order (first answer wins,
 * MiKTeX's `Session/StartupConfig.cpp`): the `MIKTEX_USERCONFIG`-style environment variables, its
 * startup files (`miktexstartup.ini`, `[Paths]`), on Windows the registry
 * (`Software\MiKTeX.org\MiKTeX\2.9\Core`, read only through a reader the caller gives: Node has
 * none, and running `reg.exe` is a program), and the platform's defaults:
 *
 * - Linux: `~/.miktex/texmfs/{config,data,install}`; shared `/var/lib/miktex-texmf`,
 *   `/var/cache/miktex-texmf`, `/usr/local/share/miktex-texmf` (or `<prefix>/texmfs/…` for a
 *   self-contained one under /opt).
 * - macOS: `~/Library/Application Support/MiKTeX/texmfs/{config,data,install}`; shared
 *   `/Library/Application Support/MiKTeX/texmfs/{config,data,install}`.
 * - Windows: config `%APPDATA%\MiKTeX`, data `%LOCALAPPDATA%\MiKTeX`, installation
 *   `%LOCALAPPDATA%\Programs\MiKTeX` (the installer's default "for me only"), or wherever its
 *   programs are (`<install>\miktex\bin\x64`, found on the PATH); shared `%ProgramFiles%\MiKTeX`
 *   and `%ProgramData%\MiKTeX`. A portable MiKTeX is `<dir>\texmfs\{install,config,data}`.
 *
 * The roots are searched in MiKTeX's order: user config, user data, the user's own roots, user
 * installation, then (shared setups) common config, common data, common roots, common
 * installation, then the "other" roots.
 *
 * MiKTeX has no ls-R: its own file name database (`.fndb-5`, one per root, in the data root's
 * `miktex/data/le/<md5 of the root's path>.fndb-5`, with a change log beside it) is what it
 * searches. TeXforge walks each root once and writes an ls-R of its own, kept in the data folder
 * under the root's fingerprint, which is the FNDB file's and its change log's size and time: MiKTeX
 * rewrites them whenever it installs a package or makes a file there, so the walk is made again
 * only then (`MiKTeXRootDisk`).
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import type { vfs } from '@texforge/core';
import type { HostEnv } from './platform.ts';
import { LS_R_HEADER } from './lsr.ts';

type DiskSource = vfs.DiskSource;
type DiskStat = vfs.DiskStat;

export type MiKTeXRootKind =
  | 'user-config'
  | 'user-data'
  | 'user-root'
  | 'user-install'
  | 'common-config'
  | 'common-data'
  | 'common-root'
  | 'common-install'
  | 'other-user-root'
  | 'other-common-root';

export interface MiKTeXRoot {
  kind: MiKTeXRootKind;
  /** Host path. */
  path: string;
  /** Its file name database, if found (`…/miktex/data/le/<md5>.fndb-5`): with its change log, the root's fingerprint. */
  fndb: string | null;
}

export interface MiKTeXInstall {
  /** The roots that exist, in MiKTeX's search order. */
  roots: MiKTeXRoot[];
  /** The first installation root (user, else common): where MiKTeX's own configuration and package database are. */
  installRoot: string;
  /** The directory holding MiKTeX's programs, if found (only reported: none is ever run). */
  binDir: string | null;
  /** A shared (administrator's) setup: the common roots are searched after the user's. */
  shared: boolean;
  portable: boolean;
  foundBy: 'settings' | 'environment' | 'path' | 'search';
  /** The startup files read, in order. */
  startupFiles: string[];
  /** `[Setup] Version` of a startup file (the MiKTeX version that set it up), if any. */
  version: string | null;
  /** `<install>/miktex/config/package-manifests.ini`: every package of the repository and its files. */
  packageManifests: string | null;
}

/** A value of the registry key MiKTeX keeps its settings in, `Software\MiKTeX.org\MiKTeX\2.9\Core` (Windows only). */
export type MiKTeXRegistry = (hive: 'HKCU' | 'HKLM', value: string) => string | null;

/** MiKTeX's startup configuration, as far as TeXforge needs it (MiKTeX's `InternalStartupConfig`). */
interface Startup {
  commonRoots?: string;
  otherCommonRoots?: string;
  commonInstall?: string;
  commonData?: string;
  commonConfig?: string;
  userRoots?: string;
  otherUserRoots?: string;
  userInstall?: string;
  userData?: string;
  userConfig?: string;
  shared?: boolean;
  portable?: boolean;
  version?: string;
}

const PATH_KEYS: Array<[keyof Startup, string, 'common' | 'user']> = [
  ['commonRoots', 'CommonRoots', 'common'],
  ['otherCommonRoots', 'OtherCommonRoots', 'common'],
  ['commonInstall', 'CommonInstall', 'common'],
  ['commonData', 'CommonData', 'common'],
  ['commonConfig', 'CommonConfig', 'common'],
  ['userRoots', 'UserRoots', 'user'],
  ['otherUserRoots', 'OtherUserRoots', 'user'],
  ['userInstall', 'UserInstall', 'user'],
  ['userData', 'UserData', 'user'],
  ['userConfig', 'UserConfig', 'user'],
];

/** Fill what `into` lacks from `from` (MiKTeX's MergeStartupConfig: the first source to answer wins). */
function merge(into: Startup, from: Startup): void {
  for (const k of Object.keys(from) as Array<keyof Startup>) {
    if (into[k] === undefined && from[k] !== undefined) (into as Record<string, unknown>)[k] = from[k];
  }
}

/** An INI file as MiKTeX writes them: `[Section]`, `key=value`, `key[]=value` (repeated), `;` comments. */
export function parseIni(text: string): Map<string, Map<string, string[]>> {
  const out = new Map<string, Map<string, string[]>>();
  let section = out.get('') ?? new Map<string, string[]>();
  out.set('', section);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const s = /^\[(.*)\]$/.exec(line);
    if (s) {
      const name = s[1]!.trim();
      section = out.get(name) ?? new Map<string, string[]>();
      out.set(name, section);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    let key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    const array = key.endsWith('[]');
    if (array) key = key.slice(0, -2);
    const list = section.get(key);
    if (list && array) list.push(value);
    else section.set(key, [value]);
  }
  return out;
}

function iniValue(ini: Map<string, Map<string, string[]>>, section: string, key: string): string | undefined {
  return ini.get(section)?.get(key)?.[0];
}

function triState(v: string | undefined): boolean | undefined {
  if (v === undefined) return undefined;
  const s = v.trim().toLowerCase();
  if (['1', 't', 'true', 'y', 'yes', 'on'].includes(s)) return true;
  if (['0', 'f', 'false', 'n', 'no', 'off'].includes(s)) return false;
  return undefined;
}

function readText(host: HostEnv, p: string): string | null {
  const b = host.fs.readFile(p);
  return b ? new TextDecoder().decode(b) : null;
}

const isDir = (host: HostEnv, p: string) => host.fs.stat(p)?.kind === 'dir';
const isFile = (host: HostEnv, p: string) => host.fs.stat(p)?.kind === 'file';

/** A startup file's paths (`[Paths]`, the given scopes' keys), version, portable flag and SharedSetup. */
function readStartupFile(host: HostEnv, file: string, scopes: ReadonlyArray<'common' | 'user'>): Startup | null {
  const text = readText(host, file);
  if (text === null) return null;
  const ini = parseIni(text);
  const out: Startup = {};
  for (const [field, key, scope] of PATH_KEYS) {
    if (!scopes.includes(scope)) continue;
    const v = iniValue(ini, 'Paths', key);
    if (v) (out as Record<string, unknown>)[field] = v;
  }
  const version = iniValue(ini, 'Setup', 'Version');
  if (version) out.version = version;
  const config = iniValue(ini, 'Auto', 'Config');
  if (config === 'Portable') out.portable = true;
  else if (config === 'Regular') out.portable = false;
  const shared = triState(iniValue(ini, 'Core', 'SharedSetup'));
  if (shared !== undefined) out.shared = shared;
  return out;
}

/** The environment variables MiKTeX reads first (`MIKTEX_COMMONROOTS`, …, `MIKTEX_USERCONFIG`). */
function readEnvironment(host: HostEnv): Startup {
  const out: Startup = {};
  for (const [field, key] of PATH_KEYS) {
    const v = host.env[`MIKTEX_${key.toUpperCase()}`];
    if (v) (out as Record<string, unknown>)[field] = v;
  }
  return out;
}

function readRegistry(reg: MiKTeXRegistry, hive: 'HKCU' | 'HKLM'): Startup {
  const out: Startup = {};
  for (const [field, key, scope] of PATH_KEYS) {
    if (hive === 'HKLM' && scope === 'user') continue;
    const v = reg(hive, key);
    if (v) (out as Record<string, unknown>)[field] = v;
  }
  const shared = triState(reg(hive, 'SharedSetup') ?? undefined);
  if (shared !== undefined) out.shared = shared;
  return out;
}

/** Where MiKTeX's programs are on the PATH: the directory of `initexmf` (or `miktex-pdftex`), or null. */
function binOnPath(host: HostEnv): string | null {
  const PATH = host.env.PATH ?? host.env.Path ?? '';
  const names = host.platform === 'win32' ? ['initexmf.exe', 'miktex-pdftex.exe', 'miktex.exe'] : ['initexmf', 'miktex-pdftex'];
  for (const dir of PATH.split(host.path.delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      const p = host.path.join(dir, n);
      if (isFile(host, p)) {
        const real = host.fs.realpath(p) ?? p;
        return host.path.dirname(real);
      }
    }
  }
  return null;
}

/** The installation root a Windows (or portable) program directory belongs to: `<root>\miktex\bin[\x64]`. */
function installOfBin(host: HostEnv, binDir: string): string | null {
  const parts = binDir.split(/[/\\]+/);
  const i = parts.map((s) => s.toLowerCase()).lastIndexOf('miktex');
  if (i <= 0 || parts[i + 1]?.toLowerCase() !== 'bin') return null;
  const root = parts.slice(0, i).join(host.path.sep) || host.path.sep;
  return isDir(host, host.path.join(root, 'miktex', 'config')) ? root : null;
}

/** `<p>/texmfs/install`: a portable (or self-contained) MiKTeX's installation root, with config and data beside it. */
function portableTexmfs(host: HostEnv, install: string): { config: string; data: string } | null {
  const p = host.path;
  if (p.basename(install).toLowerCase() !== 'install') return null;
  const texmfs = p.dirname(install);
  if (p.basename(texmfs).toLowerCase() !== 'texmfs') return null;
  return { config: p.join(texmfs, 'config'), data: p.join(texmfs, 'data') };
}

/** The platform's defaults (MiKTeX's DefaultConfig), given where its programs are. */
function defaults(host: HostEnv, binDir: string | null): Startup {
  const p = host.path;
  const home = host.home;
  if (host.platform === 'win32') {
    const env = host.env;
    const appData = env.APPDATA || p.join(home, 'AppData', 'Roaming');
    const localAppData = env.LOCALAPPDATA || p.join(home, 'AppData', 'Local');
    const programFiles = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
    const programData = env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData';
    const out: Startup = {
      userConfig: p.join(appData, 'MiKTeX'),
      userData: p.join(localAppData, 'MiKTeX'),
      commonInstall: p.join(programFiles, 'MiKTeX'),
      commonData: p.join(programData, 'MiKTeX'),
      commonConfig: p.join(programData, 'MiKTeX'),
    };
    const fromBin = binDir ? installOfBin(host, binDir) : null;
    const underProgramFiles = (d: string) => d.toLowerCase().startsWith(programFiles.toLowerCase() + '\\');
    if (fromBin && underProgramFiles(fromBin)) {
      out.commonInstall = fromBin;
      out.shared = true;
    } else if (fromBin) out.userInstall = fromBin;
    const programs = p.join(localAppData, 'Programs', 'MiKTeX');
    out.userInstall ??= isDir(host, programs) ? programs : out.userConfig;
    return out;
  }
  const texmfs = (base: string) => ({ config: p.join(base, 'texmfs', 'config'), data: p.join(base, 'texmfs', 'data'), install: p.join(base, 'texmfs', 'install') });
  const user = texmfs(host.platform === 'darwin' ? p.join(home, 'Library', 'Application Support', 'MiKTeX') : p.join(home, '.miktex'));
  const out: Startup = { userConfig: user.config, userData: user.data, userInstall: user.install };
  if (host.platform === 'darwin') {
    const common = texmfs('/Library/Application Support/MiKTeX');
    return { ...out, commonConfig: common.config, commonData: common.data, commonInstall: common.install };
  }
  // Linux: the prefix is the programs' parent; /usr and /usr/local give the FHS places, anything else <prefix>/texmfs.
  const prefix = binDir ? p.dirname(binDir) : '/usr';
  if (prefix === '/usr' || prefix === '/usr/local') {
    return { ...out, commonConfig: '/var/lib/miktex-texmf', commonData: '/var/cache/miktex-texmf', commonInstall: '/usr/local/share/miktex-texmf' };
  }
  const common = texmfs(prefix);
  return { ...out, commonConfig: common.config, commonData: common.data, commonInstall: common.install };
}

/** The startup files MiKTeX would look for (Session/StartupConfig.cpp `FindStartupConfigFile`). */
function startupFiles(host: HostEnv, binDir: string | null, base: Startup): Array<{ file: string; scopes: Array<'common' | 'user'> }> {
  const p = host.path;
  const out: Array<{ file: string; scopes: Array<'common' | 'user'> }> = [];
  const rel = ['miktex', 'config', 'miktexstartup.ini'];
  const envCommon = host.env.MIKTEX_COMMONSTARTUPFILE;
  const envUser = host.env.MIKTEX_USERSTARTUPFILE;
  // Common: the environment, beside the programs (portable), the common config root, Linux's package prefix.
  if (envCommon) out.push({ file: envCommon, scopes: ['common', 'user'] });
  else {
    const install = binDir ? (installOfBin(host, binDir) ?? (host.platform !== 'win32' ? p.dirname(binDir) : null)) : null;
    if (install) out.push({ file: p.join(install, ...rel), scopes: ['common', 'user'] });
    if (base.commonConfig) out.push({ file: p.join(base.commonConfig, ...rel), scopes: ['common', 'user'] });
    if (host.platform === 'linux') out.push({ file: p.join(binDir ? p.dirname(binDir) : '/usr', 'share', 'miktex-texmf', ...rel), scopes: ['common', 'user'] });
  }
  if (envUser) out.push({ file: envUser, scopes: ['user'] });
  else if (base.userConfig) out.push({ file: p.join(base.userConfig, ...rel), scopes: ['user'] });
  return out;
}

/** Whether `dir` is a MiKTeX installation root: TDS with MiKTeX's own `miktex/config` (and its package records). */
export function isMiKTeXInstallRoot(host: HostEnv, dir: string): boolean {
  const p = host.path;
  return isDir(host, p.join(dir, 'miktex', 'config')) && (isFile(host, p.join(dir, 'miktex', 'config', 'package-manifests.ini')) || isDir(host, p.join(dir, 'tpm')) || isDir(host, p.join(dir, 'tex')));
}

/**
 * A root's file name database: `<data>/miktex/data/le/<md5>.fndb-<n>`, the md5 of the root's path
 * as MiKTeX compares paths (`PathName::TransformForComparison`: on Windows forward slashes and
 * lower case, elsewhere as it is), else `<root>/miktex/config/texmf.fndb-<n>`. Null if none is
 * found (the root is then walked at each open). Other spellings are tried after MiKTeX's: its
 * lower-casing of a non-ASCII path may not be JavaScript's.
 */
export function fndbOf(host: HostEnv, root: string, dataRoot: string | null): string | null {
  const p = host.path;
  const forms = new Set<string>();
  if (host.platform === 'win32') {
    forms.add(root.replace(/\\/g, '/').toLowerCase());
    for (const f of [root, root.replace(/\//g, '\\'), root.replace(/\\/g, '/')]) {
      forms.add(f);
      forms.add(f.toLowerCase());
    }
  } else forms.add(root);
  const newest = (dir: string, stem: string): string | null => {
    const names = (host.fs.readdir(dir) ?? []).filter((n) => n.startsWith(`${stem}.fndb-`) && /^\d+$/.test(n.slice(stem.length + 6)));
    names.sort((a, b) => Number(b.slice(stem.length + 6)) - Number(a.slice(stem.length + 6)));
    return names[0] ? p.join(dir, names[0]) : null;
  };
  if (dataRoot) {
    const dir = p.join(dataRoot, 'miktex', 'data', 'le');
    for (const f of forms) {
      const found = newest(dir, createHash('md5').update(f).digest('hex'));
      if (found) return found;
    }
  }
  return newest(p.join(root, 'miktex', 'config'), 'texmf');
}

export interface FindMiKTeXOptions {
  /** A MiKTeX installation root, or a `texmfs` folder holding config, data and install, named in settings. */
  settingsPath?: string | null;
  /** Do not look for MiKTeX's programs on the PATH. */
  ignorePath?: boolean;
  /** Windows: the registry reader (none by default: reading the registry from Node needs a program or an addon). */
  registry?: MiKTeXRegistry | null;
}

/** `dir` as a MiKTeX named in settings: a `texmfs` folder, or an installation root (with its texmfs siblings if portable). */
function settingsStartup(host: HostEnv, dir: string): Startup | null {
  const p = host.path;
  if (isMiKTeXInstallRoot(host, p.join(dir, 'install'))) {
    return { userInstall: p.join(dir, 'install'), userConfig: p.join(dir, 'config'), userData: p.join(dir, 'data'), portable: true };
  }
  if (isMiKTeXInstallRoot(host, dir)) {
    const sib = portableTexmfs(host, dir);
    return sib ? { userInstall: dir, userConfig: sib.config, userData: sib.data, portable: true } : { userInstall: dir, portable: true };
  }
  return null;
}

/**
 * Find a MiKTeX installation by reading files (and the registry, when a reader is given). Null if
 * there is none. Never runs a program.
 */
export function findMiKTeX(host: HostEnv, options: FindMiKTeXOptions = {}): MiKTeXInstall | null {
  const p = host.path;
  const settings = options.settingsPath === undefined ? host.env.TEXFORGE_TEXMF : options.settingsPath;
  const startup: Startup = {};
  const files: string[] = [];
  let foundBy: MiKTeXInstall['foundBy'] = 'search';
  let binDir: string | null = null;
  if (settings) {
    const s = settingsStartup(host, settings);
    if (!s) return null;
    merge(startup, s);
    foundBy = 'settings';
  } else {
    const env = readEnvironment(host);
    if (Object.keys(env).length > 0) foundBy = 'environment';
    merge(startup, env);
    binDir = options.ignorePath ? null : binOnPath(host);
    if (binDir && foundBy === 'search') foundBy = 'path';
    const base = defaults(host, binDir);
    for (const { file, scopes } of startupFiles(host, binDir, { ...base, ...startup })) {
      const s = readStartupFile(host, file, scopes);
      if (!s) continue;
      files.push(file);
      merge(startup, s);
      // A portable MiKTeX's startup file beside its programs names its roots relative to the texmfs folder.
      if (s.portable && !startup.userInstall) {
        const install = p.dirname(p.dirname(p.dirname(file)));
        const sib = portableTexmfs(host, install);
        merge(startup, { userInstall: install, commonInstall: install, ...(sib ? { userConfig: sib.config, userData: sib.data } : {}) });
      }
    }
    // SharedSetup is kept in each config root's miktex.ini.
    for (const cfg of [startup.userConfig ?? base.userConfig, startup.commonConfig ?? base.commonConfig]) {
      if (!cfg || startup.shared !== undefined) continue;
      const text = readText(host, p.join(cfg, 'miktex', 'config', 'miktex.ini'));
      const shared = text !== null ? triState(iniValue(parseIni(text), 'Core', 'SharedSetup')) : undefined;
      if (shared !== undefined) startup.shared = shared;
    }
    if (host.platform === 'win32' && options.registry && !startup.portable) {
      merge(startup, readRegistry(options.registry, 'HKLM'));
      merge(startup, readRegistry(options.registry, 'HKCU'));
    }
    merge(startup, base);
  }

  const list = (v: string | undefined) => (v ?? '').split(host.platform === 'win32' ? ';' : ':').map((s) => s.trim()).filter(Boolean);
  const wanted: Array<{ kind: MiKTeXRootKind; path: string | undefined }> = [
    { kind: 'user-config', path: startup.userConfig },
    { kind: 'user-data', path: startup.userData },
    ...list(startup.userRoots).map((path) => ({ kind: 'user-root' as const, path })),
    { kind: 'user-install', path: startup.userInstall },
  ];
  // The common roots: a shared setup's, or whatever exists when nothing says (a user of a shared setup).
  if (!startup.portable && startup.shared !== false) {
    wanted.push(
      { kind: 'common-config', path: startup.commonConfig },
      { kind: 'common-data', path: startup.commonData },
      ...list(startup.commonRoots).map((path) => ({ kind: 'common-root' as const, path })),
      { kind: 'common-install', path: startup.commonInstall },
    );
  }
  wanted.push(...list(startup.otherUserRoots).map((path) => ({ kind: 'other-user-root' as const, path })));
  wanted.push(...list(startup.otherCommonRoots).map((path) => ({ kind: 'other-common-root' as const, path })));

  const key = (s: string) => (host.platform === 'win32' ? p.normalize(s).toLowerCase() : p.normalize(s)).replace(/[/\\]+$/, '');
  const seen = new Set<string>();
  const roots: MiKTeXRoot[] = [];
  for (const w of wanted) {
    if (!w.path || !p.isAbsolute(w.path)) continue;
    const path = p.normalize(w.path).replace(/[/\\]+$/, '') || p.sep;
    if (seen.has(key(path)) || !isDir(host, path)) continue;
    seen.add(key(path));
    const common = w.kind.startsWith('common') || w.kind === 'other-common-root';
    const data = common ? (startup.commonData ?? null) : (startup.userData ?? null);
    roots.push({ kind: w.kind, path, fndb: fndbOf(host, path, data) });
  }
  const install = roots.find((r) => r.kind === 'user-install' && isMiKTeXInstallRoot(host, r.path)) ?? roots.find((r) => r.kind === 'common-install' && isMiKTeXInstallRoot(host, r.path));
  if (!install) return null;
  // Without a LaTeX kernel there is nothing to typeset with (MiKTeX set up, no package installed yet).
  if (!roots.some((r) => isFile(host, p.join(r.path, 'tex', 'latex', 'base', 'latex.ltx')))) return null;
  const manifests = p.join(install.path, 'miktex', 'config', 'package-manifests.ini');
  return {
    roots,
    installRoot: install.path,
    binDir,
    shared: startup.shared === true,
    portable: startup.portable === true,
    foundBy,
    startupFiles: files,
    version: startup.version ?? null,
    packageManifests: isFile(host, manifests) ? manifests : null,
  };
}

// ------------------------------------------------------------------ fingerprints and the file index

function statPart(host: HostEnv, f: string): string {
  const st = host.fs.stat(f);
  return st ? `${st.size}:${Math.floor(st.mtimeMs)}` : 'absent';
}

/**
 * A root's fingerprint without walking it: its path and its FNDB's and change log's size and time
 * (MiKTeX rewrites one or the other whenever a file is added there). Null when the root has no FNDB
 * (the caller then fingerprints a listing).
 */
export function miktexRootStamp(host: HostEnv, root: MiKTeXRoot): string | null {
  if (!root.fndb) return null;
  return `${root.path}\n${statPart(host, root.fndb)}\n${statPart(host, `${root.fndb}.log`)}`;
}

/**
 * What TeXforge's ls-R of a MiKTeX root leaves out: the documentation and sources (no engine
 * searches them; `fonts/source`, Metafont's, is kept), and MiKTeX's own folder but its `config`
 * (where `cp227.tcx` and the other TCX files are; `bin`, `data`, `log`, `cache` and the FNDBs are
 * MiKTeX's working files).
 */
function walkExcluded(rel: string): boolean {
  return rel === 'doc' || rel === 'source' || (rel.startsWith('miktex/') && rel !== 'miktex/config' && !rel.startsWith('miktex/config/')) || rel.split('/').some((s) => s.startsWith('.'));
}

/**
 * An ls-R of a root, by walking it through the host, and a stamp of what was walked (names, sizes
 * and times: the fingerprint of a root without an FNDB).
 */
export function walkMiKTeXRoot(host: HostEnv, root: string): { lsR: string; stamp: string } {
  const p = host.path;
  const sections: string[] = [LS_R_HEADER];
  const h = createHash('sha256');
  const visit = (rel: string) => {
    const abs = rel ? p.join(root, ...rel.split('/')) : root;
    const names = host.fs.readdir(abs);
    if (!names) return;
    const dirs: string[] = [];
    const entries: string[] = [];
    for (const n of names) {
      const r = rel ? `${rel}/${n}` : n;
      const st = host.fs.stat(p.join(abs, n));
      if (!st) continue;
      if (st.kind === 'dir') {
        if (walkExcluded(r)) continue;
        dirs.push(n);
        entries.push(n);
      } else if (st.kind === 'file' && n !== 'ls-R' && n !== 'ls-r') {
        entries.push(n);
        h.update(`${r}\t${st.size}\t${Math.floor(st.mtimeMs)}\n`);
      }
    }
    sections.push(`./${rel}:`, ...entries.sort(), '');
    for (const d of dirs.sort()) visit(rel ? `${rel}/${d}` : d);
  };
  visit('');
  return { lsR: sections.join('\n'), stamp: h.digest('hex').slice(0, 32) };
}

/**
 * A MiKTeX root as the engines see it: the root, read-only and confined to itself (`base`), with an
 * `ls-R` TeXforge made, kept in `cacheDir` under the root's fingerprint and made by walking the
 * root when not there. Made on the first question about it: opening the trees for a report or a
 * scan walks nothing.
 */
export class MiKTeXRootDisk implements DiskSource {
  readonly base: DiskSource;
  readonly #host: HostEnv;
  readonly #root: string;
  readonly #file: string | null;
  #lsr: Uint8Array | null = null;
  /** How the ls-R was had, for tests and timings: 'cache' or the walk's milliseconds. */
  made: 'cache' | number | null = null;

  /** `walked`: the root's ls-R already made (a root without an FNDB is walked to fingerprint it). */
  constructor(host: HostEnv, root: string, base: DiskSource, fingerprint: string, cacheDir: string | null, walked?: string) {
    this.#host = host;
    this.#root = root;
    this.base = base;
    this.#file = walked !== undefined ? null : cacheDir ? nodePath.join(cacheDir, `miktex-${fingerprint.replace(/[^A-Za-z0-9_.-]/g, '_')}.ls-R`) : null;
    if (walked !== undefined) this.#lsr = new TextEncoder().encode(walked);
  }

  lsR(): Uint8Array {
    if (this.#lsr) return this.#lsr;
    if (this.#file) {
      try {
        this.#lsr = new Uint8Array(fs.readFileSync(this.#file));
        this.made = 'cache';
        return this.#lsr;
      } catch {
        // not made yet
      }
    }
    const t0 = performance.now();
    this.#lsr = new TextEncoder().encode(walkMiKTeXRoot(this.#host, this.#root).lsR);
    this.made = performance.now() - t0;
    if (this.#file) {
      try {
        fs.mkdirSync(nodePath.dirname(this.#file), { recursive: true });
        const tmp = `${this.#file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, this.#lsr);
        fs.renameSync(tmp, this.#file);
      } catch {
        // a cache: the next open walks again
      }
    }
    return this.#lsr;
  }

  stat(rel: string): DiskStat | null {
    if (rel === 'ls-R') return { kind: 'file', size: this.lsR().length, mtime: 0 };
    if (rel === 'ls-r') return null;
    return this.base.stat(rel);
  }

  read(rel: string): Uint8Array | null {
    if (rel === 'ls-R') return this.lsR();
    if (rel === 'ls-r') return null;
    return this.base.read(rel);
  }

  failure(rel: string): string | null {
    return rel === 'ls-R' ? null : (this.base.failure?.(rel) ?? null);
  }

  list(rel: string): string[] | null {
    const l = this.base.list(rel);
    if (rel !== '' || !l) return l;
    return l.includes('ls-R') ? l : [...l, 'ls-R'].sort();
  }
}

/**
 * Definitions placed before the base texmf.cnf (TeX Live 2025's, bundled) for MiKTeX's trees:
 * MiKTeX keeps the TCX files (`-translate-file=cp227.tcx`, every pdfTeX format) in
 * `miktex/config`, where TeX Live's WEB2C path does not look. Every other path of TeX Live's
 * texmf.cnf finds MiKTeX's files in their TDS places.
 */
export const MIKTEX_CNF = '% MiKTeX: TCX files are in miktex/config\nWEB2C = $TEXMF/web2c;$TEXMF/miktex/config\n';

// ------------------------------------------------------------------ the package database

/**
 * File name → MiKTeX packages, from `package-manifests.ini` (every package of the repository, with
 * its files as `run[]=texmf/tex/latex/…`), read only for advice: "install the MiKTeX package …".
 */
export class MiKTeXPackages {
  readonly #byName = new Map<string, string[]>();

  static parse(text: string): MiKTeXPackages {
    const ix = new MiKTeXPackages();
    let pkg: string | null = null;
    for (const raw of text.split(/\r?\n/)) {
      if (raw.startsWith('[')) {
        const m = /^\[([^\]]+)\]/.exec(raw);
        pkg = m ? m[1]! : null;
        continue;
      }
      if (!pkg || !raw.startsWith('run[]=')) continue;
      const path = raw.slice(6).trim();
      const name = path.slice(path.lastIndexOf('/') + 1);
      if (!name) continue;
      const list = ix.#byName.get(name);
      if (!list) ix.#byName.set(name, [pkg]);
      else if (!list.includes(pkg)) list.push(pkg);
    }
    return ix;
  }

  /** The packages providing a file of this name (MiKTeX's own `_miktex-…` collections left out). */
  providers(name: string): string[] {
    return (this.#byName.get(name) ?? []).filter((p) => !p.startsWith('_'));
  }

  get size(): number {
    return this.#byName.size;
  }
}

const packageCache = new Map<string, { stamp: string; ix: MiKTeXPackages }>();

/** The package database of an installation (parsed once per process and file state), or null. */
export function miktexPackages(host: HostEnv, m: MiKTeXInstall): MiKTeXPackages | null {
  if (!m.packageManifests) return null;
  const stamp = statPart(host, m.packageManifests);
  const hit = packageCache.get(m.packageManifests);
  if (hit && hit.stamp === stamp) return hit.ix;
  const text = readText(host, m.packageManifests);
  if (text === null) return null;
  const ix = MiKTeXPackages.parse(text);
  packageCache.set(m.packageManifests, { stamp, ix });
  return ix;
}
