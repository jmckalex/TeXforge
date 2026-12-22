/**
 * The tree service (docs/10 §1–2): which trees the engines see, in which order, their
 * fingerprints, and the generated texmf.cnf that names them.
 *
 * The engines see the trees as /t/0, /t/1, …. /t/0 is a small in-memory tree holding only
 * `web2c/texmf.cnf` (the engine's TEXMFCNF is /t/0/web2c); /t/1 is the per-user tree; then the
 * machine's TeX Live trees in TEXMF order, or the built-in tree. The generated texmf.cnf puts
 * TeXforge's settings first and the base configuration after them: kpathsea takes the first
 * definition of a name, so ours win and every search path not named comes from TeX Live's own
 * file, unchanged.
 *
 * For LuaLaTeX the computer's font folders follow the TeX trees, one mount each, outside TEXMF and
 * named by OSFONTDIR only (system-fonts.ts, docs/10 §5).
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import type { vfs } from '@texforge/core';
import { FilesDisk } from './hash.ts';
import { Cnf, shellEscapeCommands } from './cnf.ts';
import { FIGURE_ENGINES } from './shell/figure.ts';
import { ConfinedDisk } from './confined-disk.ts';
import { findTexLive, hostPath } from './discover.ts';
import { MIKTEX_CNF, MiKTeXRootDisk, miktexRootStamp, walkMiKTeXRoot } from './miktex.ts';
import type { MiKTeXInstall, MiKTeXRootKind } from './miktex.ts';
import { findFontCaches, fontCacheEnv, NO_FONT_CACHES, withOwnFontCache } from './font-caches.ts';
import type { FontCaches } from './font-caches.ts';
import type { Discovery, FoundTree, TexLiveInstall, TreeRole } from './discover.ts';
import { parseLsR } from './lsr.ts';
import type { LsRIndex } from './lsr.ts';
import { builtinTreeDir } from './mptikz.ts';
import { texdistDir } from './locate.ts';
import { dataLayout, nodeHost } from './platform.ts';
import type { HostEnv } from './platform.ts';
import { fontFiles } from './system-fonts.ts';
import type { FontFiles } from './system-fonts.ts';
import { ensureUserTree, readUserTreeState, userTreeFingerprint } from './usertree.ts';

type DiskSource = vfs.DiskSource;

export type ShellEscapeLevel = 'off' | 'restricted' | 'full';

/** The engine path of the generated texmf.cnf's directory (the engines' TEXMFCNF). */
export const CNF_DIR = '/t/0/web2c';
/** The engines' writable cache tree (docs/04 §4.2). */
export const CACHE_ROOT = '/v';

/** Found when first needed, not while loading: inside a CommonJS bundle there is no import.meta.url. */
const baseCnfFile = (): string => nodePath.join(texdistDir(), 'data', 'texmf-tl2025.cnf');

export interface TreeEntry {
  /** n in /t/n. */
  index: number;
  enginePath: string;
  role: TreeRole;
  /** Where it is on disk; null for the in-memory config tree. */
  hostPath: string | null;
  source: DiskSource;
  fingerprint: string;
  /** Searched only through its ls-R (`!!`). */
  dbOnly: boolean;
  hasLsR: boolean;
}

export interface CnfSettings {
  /** The effective policy (a `full` request not granted is `restricted`). Default 'restricted'. */
  shellEscape?: ShellEscapeLevel;
  /**
   * For the engines only, by program name (ENGINE_PROGRAMS): default 10000, so that log lines are
   * not broken for parsing (docs/10 §1). Not for every program: BibTeX wraps the `.bbl` at
   * max_print_line, and its output must stay byte-identical to TeX Live's.
   */
  maxPrintLine?: number;
  /** Memory parameters the formats were built with (main_memory, …). Default: the base file's. */
  memory?: Record<string, string | number>;
  /** Further definitions, placed before the base (TEXFORMATS for the format cache, OSFONTDIR, …). */
  extra?: Record<string, string>;
}

/** The program names the engines run under (kpathsea's progname), for engine-only settings. */
export const ENGINE_PROGRAMS = ['tex', 'etex', 'pdftex', 'pdfetex', 'latex', 'pdflatex', 'luatex', 'dviluatex', 'lualatex', 'dvilualatex', 'luahbtex', 'luahblatex', 'xetex', 'xelatex'];

export interface CnfBase {
  /** Where it came from, for the comment in the generated file. */
  label: string;
  text: string;
}

/** sha256 of the parts, hex, prefixed. */
function hashParts(prefix: string, ...parts: Array<string | Uint8Array>): string {
  const h = createHash('sha256');
  for (const p of parts) {
    const b = typeof p === 'string' ? Buffer.from(p, 'utf8') : p;
    h.update(`${b.length}:`);
    h.update(b);
  }
  return `${prefix}:${h.digest('hex').slice(0, 32)}`;
}

/**
 * A tree's fingerprint from its contents (docs/10 §2): the hash of its ls-R, or for a tree
 * without one (a TEXMFHOME, usually small) the hash of a listing of names, sizes and times.
 */
export function treeContentFingerprint(host: HostEnv, dir: string, limit = 50_000): string {
  const lsr = host.fs.readFile(host.path.join(dir, 'ls-R'));
  if (lsr) return hashParts('lsr', lsr);
  const lines: string[] = [];
  const walk = (rel: string) => {
    if (lines.length >= limit) return;
    const abs = rel ? host.path.join(dir, rel) : dir;
    for (const n of host.fs.readdir(abs) ?? []) {
      if (lines.length >= limit) return;
      const r = rel ? `${rel}/${n}` : n;
      const st = host.fs.stat(host.path.join(abs, n));
      if (!st) continue;
      lines.push(`${r}\t${st.kind}\t${st.size}\t${Math.floor(st.mtimeMs)}`);
      if (st.kind === 'dir' && !n.startsWith('.')) walk(r);
    }
  };
  walk('');
  return hashParts('walk', lines.join('\n'), lines.length >= limit ? 'truncated' : '');
}

/** The TeX Live part of every tree's fingerprint: tlpkg/texlive.tlpdb's time and size (docs/10 §2). */
export function tlpdbStamp(host: HostEnv, tl: TexLiveInstall): string {
  if (!tl.tlpdb) return 'no-tlpdb';
  const st = host.fs.stat(tl.tlpdb);
  return st ? `${Math.floor(st.mtimeMs)}:${st.size}` : 'no-tlpdb';
}

/** The base configuration's `shell_escape_commands` (TeX Live's restricted list). */
function baseShellEscapeCommands(bases: readonly CnfBase[]): string[] {
  const c = new Cnf();
  for (const b of bases) c.add(b.text, b.label);
  return shellEscapeCommands(c);
}

function withFigureEngines(list: readonly string[]): string[] {
  return [...list, ...FIGURE_ENGINES.filter((n) => !list.includes(n))];
}

/**
 * The texmf.cnf the engines are given (docs/10 §1): TeXforge's definitions (the trees, the
 * writable cache, no mktex, openout_any = p, the shell-escape level, max_print_line, memory),
 * then the base configuration.
 */
export function generateTexmfCnf(trees: readonly TreeEntry[], bases: readonly CnfBase[], settings: CnfSettings = {}): string {
  const all = trees.filter((t) => t.index > 0);
  // The computer's font folders are found through OSFONTDIR only, never as TeX trees.
  const real = all.filter((t) => t.role !== 'fonts');
  const fonts = all.filter((t) => t.role === 'fonts');
  const absent = '/t/0/absent';
  const first = (...roles: TreeRole[]) => roles.map((r) => real.find((t) => t.role === r)).find(Boolean)?.enginePath;
  const dist = first('dist', 'builtin', 'settings', 'main') ?? absent;
  const main = first('main') ?? dist;
  const user = first('user') ?? absent;
  const local = first('local') ?? user;
  const lines: string[] = [
    '% texmf.cnf generated by TeXforge (docs/10-tex-distribution.md §1). Do not edit.',
    '% The definitions before the base file win: kpathsea takes the first definition of a name.',
    '% Trees:',
    ...real.map((t) => `%   ${t.enginePath}  ${t.role.padEnd(9)} ${t.hasLsR ? 'ls-R' : 'no ls-R'}  ${t.fingerprint}`),
    ...fonts.map((t) => `%   ${t.enginePath}  ${t.role.padEnd(9)} ${t.hostPath}`),
    `TEXMFCNF = ${CNF_DIR}`,
    'TEXMFROOT = /t',
    `TEXMFDIST = ${dist}`,
    `TEXMFMAIN = ${main}`,
    `TEXMFLOCAL = ${local}`,
    `TEXMFHOME = ${user}`,
    `TEXMFSYSCONFIG = ${first('sysconfig') ?? absent}`,
    `TEXMFSYSVAR = ${first('sysvar') ?? absent}`,
    `TEXMFVAR = ${CACHE_ROOT}/texmf-var`,
    `TEXMFCONFIG = ${CACHE_ROOT}/texmf-config`,
    `TEXMFCACHE = ${CACHE_ROOT}/texmf-var`,
    `VARTEXFONTS = ${CACHE_ROOT}/texmf-var/fonts`,
    'TEXMFAUXTREES = {}',
    `TEXMF = {${real.map((t) => (t.dbOnly ? '!!' : '') + t.enginePath).join(',')}}`,
    `TEXMFDBS = {${real.filter((t) => t.hasLsR).map((t) => '!!' + t.enginePath).join(',')}}`,
    `SYSTEXMF = ${real.filter((t) => t.role !== 'user' && t.role !== 'home').map((t) => t.enginePath).join(';') || absent}`,
    'TEXMFDOTDIR = .',
    '% Nothing may write into a tree, and nothing may start a program to make a file.',
    'MKTEXTEX = 0',
    'MKTEXPK = 0',
    'MKTEXTFM = 0',
    'MKTEXMF = 0',
    'MKTEXFMT = 0',
    'MKOCP = 0',
    'MKOFM = 0',
    'openin_any = a',
    'openout_any = p',
    // kpathsea's case-insensitive fallback lists the directory after every miss: with `.` first in
    // every path, a listing of the project folder for each file a document looks for and lacks.
    // The VFS must journal a listing (a file created later could match), so any new name in the
    // project folder, the first .aux included, would invalidate the run back to the first miss,
    // during the preamble. Off, as it is in effect on macOS's and Windows's case-insensitive file
    // systems (docs/05 §4).
    'texmf_casefold_search = 0',
    `shell_escape = ${{ off: 'f', restricted: 'p', full: 't' }[settings.shellEscape ?? 'restricted']}`,
    // TikZ's figures (docs/19 §2): the engines' own check lets the six engine names through to the
    // host, which answers them with a sub-job of TeXforge's own engine and never runs them.
    `shell_escape_commands = ${withFigureEngines(baseShellEscapeCommands(bases)).join(',')}`,
    ...ENGINE_PROGRAMS.map((p) => `max_print_line.${p} = ${settings.maxPrintLine ?? 10000}`),
  ];
  for (const [k, v] of Object.entries(settings.memory ?? {})) lines.push(`${k} = ${v}`);
  for (const [k, v] of Object.entries(settings.extra ?? {})) lines.push(`${k} = ${v}`);
  // TeX Live's font paths end in `$OSFONTDIR//`: braces, so that each folder gets the `//`.
  if (fonts.length > 0) lines.push(`OSFONTDIR = ${fonts.length === 1 ? fonts[0]!.enginePath : `{${fonts.map((t) => t.enginePath).join(',')}}`}`);
  let out = lines.join('\n') + '\n';
  for (const b of bases) out += `\n% ---------------------------------------------------------------- base: ${b.label}\n${b.text}\n`;
  return out;
}

export interface OpenTreesOptions {
  host?: HostEnv;
  /** A tree or TeX Live root named in settings; default `TEXFORGE_TEXMF`. */
  settingsPath?: string | null;
  /** The per-user tree. Default: under the data directory (docs/10 §8). null: none. */
  userTree?: string | null;
  /** Create the per-user tree if missing. Default true. */
  createUserTree?: boolean;
  /** The built-in tree. Default: mp-tikz-wasm's build/texmf, via MPTIKZ_DIR (development only). */
  builtinTree?: string | null;
  /**
   * The bundled TeX Live texmf.cnf, the base for trees that bring none. Default
   * `<texdist>/data/texmf-tl2025.cnf` (development only: a session passes its resources').
   */
  baseCnfFile?: string;
  /** 'builtin': ignore any TeX Live (as if hidden). Default 'auto'. */
  prefer?: 'auto' | 'builtin';
  /** Do not look for kpsewhich on the PATH. */
  ignorePath?: boolean;
  /** A discovery already made (skips findTexLive). */
  discovery?: Discovery;
  cnf?: CnfSettings;
  /**
   * The computer's font folders (system-fonts.ts `systemFontDirs`), mounted after the trees and
   * named by OSFONTDIR: for LuaLaTeX. Default none.
   */
  systemFonts?: readonly string[] | null;
  /**
   * TeXforge's own font cache (font-caches.ts `withOwnFontCache`), searched after TeX Live's, where
   * fonts made with its Metafont go: `<data>/texmf-var/fonts`. Default none.
   */
  fontCache?: string | null;
  /**
   * Where the ls-R files TeXforge makes for MiKTeX's roots are kept (miktex.ts `MiKTeXRootDisk`).
   * Default `<data>/texmf-var/ls-R`; null: kept in memory only.
   */
  indexCache?: string | null;
}

/** The trees one session uses, with their fingerprints and generated texmf.cnf. */
export class TreeSet {
  readonly kind: 'texlive' | 'miktex' | 'builtin' | 'settings' | 'none';
  readonly trees: readonly TreeEntry[];
  readonly texlive: TexLiveInstall | null;
  /** The MiKTeX installation, when the trees are its roots (miktex.ts). */
  readonly miktex: MiKTeXInstall | null;
  readonly discovery: Discovery;
  readonly bases: readonly CnfBase[];
  readonly settings: CnfSettings;
  readonly texmfCnf: string;
  readonly host: HostEnv;
  /**
   * TeX Live's variable font caches outside the trees (font-caches.ts): PK and TFM files native
   * runs made from Metafont sources, read as files outside the project. Not in the generated
   * texmf.cnf, so not in any fingerprint: the engines find them through `env`.
   */
  readonly fontCaches: FontCaches;

  constructor(init: { kind: TreeSet['kind']; trees: TreeEntry[]; texlive: TexLiveInstall | null; miktex?: MiKTeXInstall | null; discovery: Discovery; bases: CnfBase[]; settings: CnfSettings; host: HostEnv; fontCaches?: FontCaches }) {
    this.kind = init.kind;
    this.miktex = init.miktex ?? null;
    this.fontCaches = init.fontCaches ?? NO_FONT_CACHES;
    this.texlive = init.texlive;
    this.discovery = init.discovery;
    this.bases = init.bases;
    this.settings = init.settings;
    this.host = init.host;
    const real = init.trees.filter((t) => t.index > 0);
    this.texmfCnf = generateTexmfCnf(real, init.bases, init.settings);
    const cnfBytes = new TextEncoder().encode(this.texmfCnf);
    const config: TreeEntry = {
      index: 0,
      enginePath: '/t/0',
      role: 'config',
      hostPath: null,
      source: new FilesDisk({ 'web2c/texmf.cnf': cnfBytes }),
      fingerprint: hashParts('cnf', cnfBytes),
      dbOnly: false,
      hasLsR: false,
    };
    this.trees = [config, ...real];
  }

  /** For `createHost({ trees, treeFingerprints })`. */
  get sources(): DiskSource[] {
    return this.trees.map((t) => t.source);
  }

  get fingerprints(): string[] {
    return this.trees.map((t) => t.fingerprint);
  }

  /** One fingerprint for the whole set: everything cached against the trees is keyed by it. */
  get fingerprint(): string {
    return hashParts('trees', ...this.fingerprints);
  }

  /** The environment the engines and wasm tools need: TEXMFCNF, and the font caches' search paths. */
  get env(): Record<string, string> {
    return { TEXMFCNF: CNF_DIR, ...fontCacheEnv(this.fontCaches) };
  }

  /**
   * TeX Live's folders on this computer, host paths, none inside another: its trees (not
   * TeXforge's per-user tree, not the computer's font folders), its variable trees (TEXMFVAR,
   * TEXMFCONFIG, TEXMFSYSVAR, TEXMFSYSCONFIG) and its font caches. What a program TeX Live runs
   * natively may read, and Ghostscript on the dvips route reads (core dvips/ghostscript.ts).
   */
  get texLiveDirs(): string[] {
    // MiKTeX: its roots (a native program of MiKTeX's would read them all).
    if (this.kind === 'miktex') return this.trees.filter((t) => t.role !== 'user' && t.role !== 'fonts' && t.hostPath).map((t) => t.hostPath!);
    if (this.kind !== 'texlive') return [];
    const c = this.fontCaches;
    const own = c.own ? [`${c.own}/pk`, `${c.own}/tfm`] : [];
    const all = [...this.trees.filter((t) => t.role !== 'user' && t.role !== 'fonts' && t.hostPath).map((t) => t.hostPath!), ...c.vars, ...c.pk, ...c.tfm].filter((d) => !own.includes(d));
    const within = (p: string, d: string) => p === d || p.startsWith(d.endsWith('/') ? d : d + '/');
    return [...new Set(all)].filter((d, i, a) => !a.some((e, j) => j !== i && within(d, e)));
  }

  get userTree(): TreeEntry | null {
    return this.trees.find((t) => t.role === 'user') ?? null;
  }

  /** The computer's font folders mounted (OSFONTDIR), in order. */
  get fontTrees(): TreeEntry[] {
    return this.trees.filter((t) => t.role === 'fonts');
  }

  #fontFiles: FontFiles | null = null;

  /**
   * The font files in the font folders, as one fingerprint (system-fonts.ts `fontFiles`): walked
   * when first asked, once for this set (a set is opened afresh for every session).
   */
  fontFiles(): FontFiles {
    return (this.#fontFiles ??= fontFiles(this.host, this.fontTrees.map((t) => t.hostPath!)));
  }

  /** The base configuration, merged (host side), e.g. for `shell_escape_commands`. */
  baseCnf(): Cnf {
    const c = new Cnf();
    for (const b of this.bases) c.add(b.text, b.label);
    return c;
  }

  /**
   * TeX Live's restricted list, read from the tree's texmf.cnf (docs/10 §6). Without the engine
   * names the generated texmf.cnf adds for TikZ's figures (docs/19 §2), which the runner answers
   * itself and never runs.
   */
  get shellEscapeCommands(): string[] {
    return shellEscapeCommands(this.engineCnf('pdftex')).filter((n) => !FIGURE_ENGINES.includes(n) || baseShellEscapeCommands(this.bases).includes(n));
  }

  /** The configuration as the engines read it (engine paths), for a program name. */
  engineCnf(progname = 'kpsewhich', engine = ''): Cnf {
    return new Cnf({ progname, engine, separator: ':', home: '/home' }).add(this.texmfCnf, `${CNF_DIR}/texmf.cnf`);
  }

  /** The same trees with another shell-escape level (only /t/0 changes). */
  withSettings(settings: CnfSettings): TreeSet {
    return new TreeSet({ kind: this.kind, trees: [...this.trees], texlive: this.texlive, miktex: this.miktex, discovery: this.discovery, bases: [...this.bases], settings: { ...this.settings, ...settings }, host: this.host, fontCaches: this.fontCaches });
  }

  /**
   * The same trees with the per-user tree's fingerprint read again: after the installer changed
   * it (docs/10 §4, step 4: the session restarts with the new fingerprint).
   */
  reopened(): TreeSet {
    const trees = this.trees.filter((t) => t.index > 0).map((t) => {
      if (t.role !== 'user' || !t.hostPath) return t;
      const state = readUserTreeState(t.hostPath);
      const hasLsR = this.host.fs.stat(this.host.path.join(t.hostPath, 'ls-R'))?.kind === 'file';
      return { ...t, fingerprint: state ? userTreeFingerprint(state) : t.fingerprint, hasLsR, dbOnly: hasLsR };
    });
    return new TreeSet({ kind: this.kind, trees, texlive: this.texlive, miktex: this.miktex, discovery: this.discovery, bases: [...this.bases], settings: this.settings, host: this.host, fontCaches: this.fontCaches });
  }

  #lsr = new Map<number, LsRIndex | null>();

  /** A tree's parsed ls-R (host side), or null. */
  lsR(index: number): LsRIndex | null {
    if (this.#lsr.has(index)) return this.#lsr.get(index)!;
    const t = this.trees[index];
    const b = t?.source.read('ls-R') ?? null;
    const ix = b ? parseLsR(new TextDecoder().decode(b)) : null;
    this.#lsr.set(index, ix);
    return ix;
  }

  /** Whether a file of this name is in any tree but the per-user one (ls-R), for the installer. */
  hasBasename(name: string): boolean {
    return this.trees.some((t) => t.index > 0 && t.role !== 'user' && !!this.lsR(t.index)?.has(name));
  }

  /** The first file of a name in the trees after the per-user one, by ls-R: [host path, bytes]. */
  findInBaseTrees(name: string, preferDir?: (dir: string) => boolean): { path: string; bytes: Uint8Array } | null {
    for (const t of this.trees) {
      if (t.index === 0 || t.role === 'user') continue;
      const dirs = this.lsR(t.index)?.get(name);
      if (!dirs?.length) continue;
      const dir = dirs.find((d) => preferDir?.(d)) ?? dirs[0]!;
      const rel = dir ? `${dir}/${name}` : name;
      const bytes = t.source.read(rel);
      if (bytes) return { path: t.hostPath ? this.host.path.join(t.hostPath, ...rel.split('/')) : `${t.enginePath}/${rel}`, bytes };
    }
    return null;
  }

  /** The host path of an engine path under a tree, or null (config tree, or not a tree path). */
  hostPathOf(enginePath: string): string | null {
    const m = /^\/t\/(\d+)(?:\/(.*))?$/.exec(enginePath);
    if (!m) return null;
    const t = this.trees[Number(m[1])];
    if (!t?.hostPath) return null;
    return m[2] ? this.host.path.join(t.hostPath, ...m[2].split('/')) : t.hostPath;
  }
}

function readText(host: HostEnv, p: string): string | null {
  const b = host.fs.readFile(p);
  return b ? new TextDecoder().decode(b) : null;
}

/** The variables naming an installation's own trees (not the user's TEXMFHOME, TEXMFVAR, TEXMFCONFIG). */
export const INSTALLATION_TREE_VARS = ['TEXMFDIST', 'TEXMFMAIN', 'TEXMFLOCAL', 'TEXMFSYSVAR', 'TEXMFSYSCONFIG', 'TEXMFDEBIAN'] as const;

/**
 * Where a file of a TeX Live tree may lead by symbolic link and still be read: TEXMFROOT and the
 * installation's own trees, as its texmf.cnf names them (INSTALLATION_TREE_VARS, expanded as
 * kpathsea does, and the trees of TEXMF but the user's). Debian and Ubuntu link a tree's ls-R,
 * `language.dat` and `fmtutil.cnf` into TEXMFSYSVAR (/var/lib/texmf), outside TEXMFROOT; with
 * only TEXMFROOT allowed, those were refused and nothing of the distribution's TeX Live was found,
 * not even latex.ltx. Nothing else is added: not the user's trees, and not a folder fewer than two
 * levels down (`/`, `/usr`, `/var`, `/etc`), whatever a texmf.cnf says. Reading only: the trees
 * are read-only disks.
 */
export function installationRoots(host: HostEnv, texlive: TexLiveInstall): string[] {
  const out = [texlive.root];
  const add = (p: string) => {
    if (!host.path.isAbsolute(p)) return;
    const n = host.path.normalize(p).replace(/[/\\]+$/, '');
    const levels = n.slice(host.path.parse(n).root.length).split(/[/\\]+/).filter(Boolean);
    if (levels.length >= 2 && !out.includes(n)) out.push(n);
  };
  for (const t of texlive.trees) if (t.role !== 'home') add(t.path);
  for (const v of INSTALLATION_TREE_VARS) for (const e of texlive.cnf.path(v)) if (e.dir) add(hostPath(host, e.dir));
  return out;
}

/**
 * The role a MiKTeX root plays in the generated texmf.cnf (TEXMFDIST is the first installation
 * root, and so on). Only names: every root is in TEXMF, in MiKTeX's order.
 */
function miktexRole(kind: MiKTeXRootKind): TreeRole {
  if (kind.endsWith('install')) return 'dist';
  if (kind.endsWith('config')) return 'sysconfig';
  if (kind.endsWith('data')) return 'sysvar';
  return kind.startsWith('other') ? 'other' : 'local';
}

/** The bundled TeX Live 2025 texmf.cnf: the base for trees that bring none. */
export function bundledBaseCnf(file: string = baseCnfFile()): CnfBase {
  return { label: 'TeX Live 2025 texmf.cnf (bundled)', text: fs.readFileSync(file, 'utf8') };
}

/**
 * Open the trees for a session (docs/10 §1): settings, else TeX Live, else the built-in tree;
 * the per-user tree on top of each.
 */
export function openTrees(options: OpenTreesOptions = {}): TreeSet {
  const host = options.host ?? nodeHost();
  const discovery: Discovery =
    options.prefer === 'builtin'
      ? { kind: 'none', searched: ['TeX Live ignored: built-in tree preferred'] }
      : options.discovery ?? findTexLive(host, { ...(options.settingsPath !== undefined ? { settingsPath: options.settingsPath } : {}), ...(options.ignorePath ? { ignorePath: true } : {}) });

  const entries: TreeEntry[] = [];
  const add = (role: TreeRole, hostPath: string, fingerprint: string, hasLsR: boolean, dbOnly: boolean, alsoAllow: string[] = []) => {
    const index = entries.length + 1;
    entries.push({ index, enginePath: `/t/${index}`, role, hostPath, source: new ConfinedDisk(hostPath, { alsoAllow }), fingerprint, dbOnly: dbOnly && hasLsR, hasLsR });
  };

  // The per-user tree.
  const userDir = options.userTree === undefined ? dataLayout(host).userTree : options.userTree;
  if (userDir) {
    let state = readUserTreeState(userDir);
    if (!state && options.createUserTree !== false) state = ensureUserTree(userDir);
    if (state) add('user', userDir, userTreeFingerprint(state), host.fs.stat(host.path.join(userDir, 'ls-R'))?.kind === 'file', true);
  }

  let kind: TreeSet['kind'] = 'none';
  let texlive: TexLiveInstall | null = null;
  let miktex: MiKTeXInstall | null = null;
  let fontCaches: FontCaches = NO_FONT_CACHES;
  const bases: CnfBase[] = [];
  if (discovery.kind === 'texlive') {
    kind = 'texlive';
    texlive = discovery.texlive;
    const stamp = tlpdbStamp(host, texlive);
    const own = installationRoots(host, texlive);
    for (const t of texlive.trees as FoundTree[]) {
      add(t.role, t.path, hashParts('tl', treeContentFingerprint(host, t.path), stamp), t.hasLsR, t.dbOnly, own);
    }
    for (const f of texlive.cnfFiles) {
      const text = readText(host, f);
      if (text !== null) bases.push({ label: f, text });
    }
    fontCaches = findFontCaches(host, texlive, entries.map((t) => t.hostPath!));
  } else if (discovery.kind === 'miktex') {
    // MiKTeX's roots in its own order, each with an ls-R TeXforge makes (miktex.ts); TeX Live's
    // texmf.cnf, bundled, gives the search paths, which find MiKTeX's TDS files where TeX Live's are.
    kind = 'miktex';
    miktex = discovery.miktex;
    const cacheDir = options.indexCache === undefined ? host.path.join(dataLayout(host).texmfVar, 'ls-R') : options.indexCache;
    for (const r of miktex.roots) {
      const stamp = miktexRootStamp(host, r);
      const index = entries.length + 1;
      const confined = new ConfinedDisk(r.path);
      let source: MiKTeXRootDisk;
      let fingerprint: string;
      if (stamp) {
        fingerprint = hashParts('mk', stamp);
        source = new MiKTeXRootDisk(host, r.path, confined, fingerprint, cacheDir);
      } else {
        // No FNDB found (a root MiKTeX never indexed, or a copy elsewhere): walked now, its listing the fingerprint.
        const walked = walkMiKTeXRoot(host, r.path);
        fingerprint = hashParts('mkwalk', r.path, walked.stamp);
        source = new MiKTeXRootDisk(host, r.path, confined, fingerprint, cacheDir, walked.lsR);
      }
      entries.push({ index, enginePath: `/t/${index}`, role: miktexRole(r.kind), hostPath: r.path, source, fingerprint, dbOnly: true, hasLsR: true });
    }
    bases.push({ label: 'TeXforge: MiKTeX layout', text: MIKTEX_CNF }, bundledBaseCnf(options.baseCnfFile));
  } else if (discovery.kind === 'settings-tree') {
    kind = 'settings';
    const p = discovery.path;
    const lsr = host.fs.stat(host.path.join(p, 'ls-R'))?.kind === 'file';
    add('settings', p, treeContentFingerprint(host, p), lsr, true);
    const own = readText(host, host.path.join(p, 'web2c', 'texmf.cnf'));
    bases.push(own !== null && /^\s*TEXINPUTS/m.test(own) ? { label: host.path.join(p, 'web2c', 'texmf.cnf'), text: own } : bundledBaseCnf(options.baseCnfFile));
  } else {
    const b = options.builtinTree === undefined ? builtinTreeDir(host.env) : options.builtinTree;
    if (b && host.fs.stat(b)?.kind === 'dir') {
      kind = 'builtin';
      add('builtin', b, treeContentFingerprint(host, b), host.fs.stat(host.path.join(b, 'ls-R'))?.kind === 'file', true);
    }
    // mp-tikz-wasm's own texmf.cnf is written for its single-tree layout; TeX Live's is the base.
    bases.push(bundledBaseCnf(options.baseCnfFile));
  }
  // The computer's font folders, read-only, links followed (a font folder may hold links to fonts
  // kept elsewhere). The fingerprint names the folder, not its contents: the texmf.cnf, and with it
  // the formats, stay as they are when a font is installed (TreeSet.fontFiles says that).
  if (kind !== 'none') {
    for (const dir of options.systemFonts ?? []) {
      const index = entries.length + 1;
      entries.push({ index, enginePath: `/t/${index}`, role: 'fonts', hostPath: dir, source: new ConfinedDisk(dir, { followLinks: true }), fingerprint: hashParts('fonts', dir), dbOnly: false, hasLsR: false });
    }
  }
  if (options.fontCache) fontCaches = withOwnFontCache(fontCaches, options.fontCache);
  return new TreeSet({ kind, trees: entries, texlive, miktex, discovery, bases, settings: options.cnf ?? {}, host, fontCaches });
}
