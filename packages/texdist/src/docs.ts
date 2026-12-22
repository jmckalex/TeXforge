/**
 * Package documentation: what `texdoc` does, reimplemented in simple form (docs/10 §9). Given a
 * package name (`siunitx`, `amssymb`, `tikz`), the manuals the TeX installation has for it, best
 * first, or why there are none.
 *
 * Where it looks: the `doc/` folders of the installation's trees, through their ls-R (walked when a
 * tree has none, as MiKTeX's roots), and the installation's package database, which says which
 * package a file belongs to and describes its documentation: TeX Live's `tlpkg/texlive.tlpdb`
 * (`docfiles` with `details="…"`, `runfiles` for `amssymb.sty` → package amsfonts), MiKTeX's
 * `package-manifests.ini` (`doc[]=`, `run[]=`). texdoc's own aliases (`texdoc.cnf`: `alias tikz =
 * pgfmanual`) are read too.
 *
 * How files are ranked, as texdoc's scores in simple form: an alias's target first (`amsmath` →
 * amsldoc), then the package's own `name.pdf`, then `name-doc.pdf` and the other doc suffixes
 * (`-manual`, `-guide`, …), then files the database describes as documentation, other PDFs of the
 * package, and its README last; sources, licences, pictures and tests are left out or pushed down.
 * Only PDFs and plain-text READMEs are offered: those are what TeXforge can show.
 *
 * Nothing is fetched and nothing is run: files are only listed and stat'ed here. Which of them may
 * be opened is the caller's decision, checked against `docFolders()`.
 */

import type { Discovery } from './discover.ts';
import type { HostEnv } from './platform.ts';

export type DocKind = 'pdf' | 'text';

export interface DocFile {
  /** Absolute host path. */
  path: string;
  /** Its path in its tree, '/'-separated (`doc/latex/siunitx/siunitx.pdf`), for people. */
  shown: string;
  /** The file name. */
  name: string;
  kind: DocKind;
  /** The package database's description (`details="User guide (English)"`), if any. */
  details: string | null;
  /** The database's `language="…"`, if any. */
  language: string | null;
  score: number;
}

/** Which kind of installation the documentation comes from. */
export type DocDistribution = 'texlive' | 'miktex' | 'tree' | 'builtin';

export interface DocSource {
  distribution: DocDistribution;
  /** The texmf trees whose `doc/` folders are read, in search order. */
  trees: Array<{ path: string; hasLsR: boolean }>;
  /** TeX Live's package database (its paths are relative to the folder above `tlpkg`). */
  tlpdb: string | null;
  /** texdoc's configuration files, for their `alias` lines. */
  texdocCnf: string[];
  /** MiKTeX's package database (`<install>/miktex/config/package-manifests.ini`). */
  manifests: string | null;
}

export type MissingReason =
  /** No TeX installation was found: TeXforge's own tree has no documentation. */
  | 'builtin'
  /** TeX Live was installed without documentation (its database says `opt_install_docfiles:0`). */
  | 'no-doc-install'
  /** The package database lists documentation, but the files are not there. */
  | 'files-missing'
  /** The package is known, but comes without documentation. */
  | 'none-in-package'
  /** No package or documentation file of that name. */
  | 'not-known';

export type DocLookup =
  | { status: 'found'; name: string; package: string | null; files: DocFile[] }
  | { status: 'missing'; name: string; package: string | null; reason: MissingReason; distribution: DocDistribution };

/** A package name as TeXforge accepts it: what `\usepackage` names, no paths. */
export const PACKAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/;

/** texdoc's suffixes (texdoc.cnf `suffix_list`), tried after the name: `siunitx-doc`, `pgfmanual`. */
const SUFFIXES = ['doc', '-doc', '_doc', '.doc', 'manual', '-manual', '_manual', 'userguide', '-userguide', '-guide', '-user', 'man', '-man', '-documentation', '-ref'];
/** The most files a lookup returns. */
const MAX_FILES = 12;
/** A doc tree walked without an ls-R stops after this many entries. */
const MAX_WALK = 300_000;

interface Listed {
  /** Relative to the tree, '/'-separated. */
  rel: string;
  details: string | null;
  language: string | null;
}

interface PackageEntry {
  name: string;
  docs: Listed[];
  /** Where its paths are relative to (TeX Live's root, or null for MiKTeX: any root). */
  base: string | null;
}

interface Database {
  packages: Map<string, PackageEntry>;
  /** Lower-case `.sty`/`.cls` stem → packages that hold it. */
  owners: Map<string, string[]>;
  /** TeX Live installed without documentation. */
  noDocInstall: boolean;
}

interface FoundFile {
  path: string;
  shown: string;
}

interface FileIndex {
  /** Lower-case stem → files. */
  byStem: Map<string, FoundFile[]>;
  /** Lower-case name of a package folder (`doc/latex/<name>/`) → files in it. */
  byFolder: Map<string, FoundFile[]>;
  /** Package folder names, as written. */
  folders: Set<string>;
}

/** The documentation sources of a discovered installation (texdist `findTexLive`). */
export function docSource(host: HostEnv, d: Discovery): DocSource {
  const p = host.path;
  if (d.kind === 'texlive') {
    const trees = d.texlive.trees.filter((t) => !['sysvar', 'sysconfig', 'config', 'user', 'settings', 'fonts'].includes(t.role)).map((t) => ({ path: t.path, hasLsR: t.hasLsR }));
    const texdocCnf = trees.map((t) => p.join(t.path, 'texdoc', 'texdoc.cnf')).filter((f) => host.fs.stat(f)?.kind === 'file');
    return { distribution: 'texlive', trees, tlpdb: d.texlive.tlpdb, texdocCnf, manifests: null };
  }
  if (d.kind === 'miktex') {
    return { distribution: 'miktex', trees: d.miktex.roots.map((r) => ({ path: r.path, hasLsR: false })), tlpdb: null, texdocCnf: [], manifests: d.miktex.packageManifests };
  }
  if (d.kind === 'settings-tree') {
    const hasLsR = host.fs.stat(p.join(d.path, 'ls-R'))?.kind === 'file';
    return { distribution: 'tree', trees: [{ path: d.path, hasLsR }], tlpdb: null, texdocCnf: [], manifests: null };
  }
  return { distribution: 'builtin', trees: [], tlpdb: null, texdocCnf: [], manifests: null };
}

/** The documentation of a TeX Live root named directly (`texmf-dist`, `texmf-local`, `tlpkg/texlive.tlpdb`). */
export function texLiveRootSource(host: HostEnv, root: string): DocSource {
  const p = host.path;
  const trees = ['texmf-dist', 'texmf-local']
    .map((t) => p.join(root, t))
    .filter((t) => host.fs.stat(t)?.kind === 'dir')
    .map((t) => ({ path: t, hasLsR: host.fs.stat(p.join(t, 'ls-R'))?.kind === 'file' }));
  const tlpdb = p.join(root, 'tlpkg', 'texlive.tlpdb');
  const texdocCnf = trees.map((t) => p.join(t.path, 'texdoc', 'texdoc.cnf')).filter((f) => host.fs.stat(f)?.kind === 'file');
  return { distribution: 'texlive', trees, tlpdb: host.fs.stat(tlpdb)?.kind === 'file' ? tlpdb : null, texdocCnf, manifests: null };
}

const stemOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return (dot > 0 ? name.slice(0, dot) : name).toLowerCase();
};
const extOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};
const baseOf = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1);
const isReadme = (name: string): boolean => /^readme([._-].*)?$/i.test(name);

/** What TeXforge can show of a documentation file: a PDF, a plain-text README (or `name.txt`/`name.md`), else nothing. */
export function docKind(file: string, name?: string): DocKind | null {
  const base = baseOf(file.replace(/\\/g, '/'));
  const ext = extOf(base);
  if (ext === 'pdf') return 'pdf';
  if (isReadme(base)) return ['', 'md', 'txt', 'markdown', 'en'].includes(ext) || !base.includes('.') ? 'text' : null;
  if (name !== undefined && (ext === 'txt' || ext === 'md') && stemOf(base) === name.toLowerCase()) return 'text';
  return null;
}

/** Parts of a path that make a file unlikely to be the manual (texdoc.cnf's `adjscore` lines, in short). */
function adjustment(rel: string): number | null {
  const l = `/${rel.toLowerCase()}`;
  if (/\/(src|source)\//.test(l) || /\/(copying|license|licence|gpl|lppl|ofl)[^/]*$/.test(l)) return null;
  let a = 0;
  if (/example|sample|demo/.test(l)) a -= 1.5;
  if (/\/latex-dev\//.test(l)) a -= 2;
  if (/(^|[/_.-])tests?([/_.-]|$)/.test(l)) a -= 3;
  if (/\/(figures|images|img|pics)\//.test(l)) a -= 3;
  return a;
}

/**
 * The score of a file for `name` (lower case), or null to leave it out. `alias` is the alias
 * score when the file is an alias's target; `inPackage`: it belongs to the package (database,
 * or its folder).
 */
function scoreOf(name: string, rel: string, kind: DocKind, details: string | null, language: string | null, inPackage: boolean, alias: number | null): number | null {
  const adj = adjustment(rel);
  if (adj === null) return null;
  const base = baseOf(rel);
  const stem = stemOf(base);
  let s: number;
  if (alias !== null) s = alias;
  else if (stem === name) s = kind === 'pdf' ? 10 : 2;
  else if (SUFFIXES.some((x) => stem === name + x)) s = /doc$/.test(stem) ? 9 : 8.5;
  else if (kind === 'text') s = inPackage && isReadme(base) ? 3 : -1;
  else if (inPackage && details && /(documentation|manual|guide|user)/i.test(details)) s = 7;
  else if (inPackage) s = 4;
  else return null;
  if (s < 0) return null;
  // the package's own file before one of the same name in another package's folder
  if (inPackage) s += 0.25;
  if (language && !/^en\b/i.test(language)) s -= 0.5;
  return s + adj;
}

/** Lines `alias NAME = TARGET` and `alias(SCORE) NAME = TARGET` of texdoc.cnf files. */
export function parseAliases(text: string): Map<string, Array<{ target: string; score: number }>> {
  const out = new Map<string, Array<{ target: string; score: number }>>();
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*alias(?:\(([-+]?[0-9.]+)\))?\s+([^\s=]+)\s*=\s*([^\s#]+)/.exec(raw);
    if (!m) continue;
    const name = m[2]!.toLowerCase();
    const score = m[1] !== undefined ? Number(m[1]) : 10.5;
    if (!Number.isFinite(score)) continue;
    const list = out.get(name) ?? [];
    list.push({ target: m[3]!, score });
    out.set(name, list);
  }
  return out;
}

/** The parts of TeX Live's package database documentation lookup needs: docfiles, run-file owners, the installation's options. */
export function parseTlpdbDocs(text: string, base: string | null): Database {
  const packages = new Map<string, PackageEntry>();
  const owners = new Map<string, string[]>();
  let noDocInstall = false;
  let cur: PackageEntry | null = null;
  let list: 'doc' | 'run' | null = null;
  let start = 0;
  const n = text.length;
  while (start < n) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = n;
    const line = text.charCodeAt(end - 1) === 13 ? text.slice(start, end - 1) : text.slice(start, end);
    start = end + 1;
    if (line === '') {
      cur = null;
      list = null;
      continue;
    }
    if (line.charCodeAt(0) === 32) {
      if (!cur || list === null) continue;
      const body = line.slice(1);
      const sp = body.indexOf(' ');
      const file = sp < 0 ? body : body.slice(0, sp);
      if (list === 'doc') {
        const details = /details="([^"]*)"/.exec(body)?.[1] ?? null;
        const language = /language="([^"]*)"/.exec(body)?.[1] ?? null;
        cur.docs.push({ rel: file, details, language });
      } else {
        const ext = extOf(file);
        if (ext !== 'sty' && ext !== 'cls') continue;
        const stem = stemOf(baseOf(file));
        const o = owners.get(stem);
        if (!o) owners.set(stem, [cur.name]);
        else if (!o.includes(cur.name)) o.push(cur.name);
      }
      continue;
    }
    const sp = line.indexOf(' ');
    const key = sp < 0 ? line : line.slice(0, sp);
    const value = sp < 0 ? '' : line.slice(sp + 1);
    if (key === 'name') {
      cur = { name: value, docs: [], base };
      packages.set(value.toLowerCase(), cur);
      list = null;
    } else if (key === 'docfiles') list = 'doc';
    else if (key === 'runfiles') list = 'run';
    else if (key === 'srcfiles' || key === 'binfiles') list = null;
    else if (key === 'depend' && value === 'opt_install_docfiles:0') noDocInstall = true;
    else list = null;
  }
  return { packages, owners, noDocInstall };
}

/** MiKTeX's package-manifests.ini, as the same database: `doc[]=` and `run[]=` per `[package]`. */
export function parseManifestDocs(text: string): Database {
  const packages = new Map<string, PackageEntry>();
  const owners = new Map<string, string[]>();
  let cur: PackageEntry | null = null;
  for (const raw of text.split(/\r?\n/)) {
    if (raw.startsWith('[')) {
      const m = /^\[([^\]]+)\]/.exec(raw);
      cur = m ? { name: m[1]!, docs: [], base: null } : null;
      if (cur && !cur.name.startsWith('_')) packages.set(cur.name.toLowerCase(), cur);
      continue;
    }
    if (!cur) continue;
    const doc = raw.startsWith('doc[]=');
    if (!doc && !raw.startsWith('run[]=')) continue;
    // `texmf/doc/latex/siunitx/siunitx.pdf` (backslashes on Windows), relative to a root
    const file = raw.slice(6).trim().replace(/\\/g, '/').replace(/^texmf\//, '');
    if (doc) cur.docs.push({ rel: file, details: null, language: null });
    else {
      const ext = extOf(file);
      if (ext !== 'sty' && ext !== 'cls') continue;
      const stem = stemOf(baseOf(file));
      const o = owners.get(stem);
      if (!o) owners.set(stem, [cur.name]);
      else if (!o.includes(cur.name)) o.push(cur.name);
    }
  }
  return { packages, owners, noDocInstall: false };
}

/**
 * One installation's documentation. Built lazily: the database and the file listings are read at
 * the first lookup and kept (the caller makes a new one when the installation changes).
 */
export class PackageDocs {
  readonly #host: HostEnv;
  readonly source: DocSource;
  #db: Database | null | undefined;
  #files: FileIndex | undefined;
  #aliases: Map<string, Array<{ target: string; score: number }>> | undefined;

  constructor(host: HostEnv, source: DocSource) {
    this.#host = host;
    this.source = source;
  }

  /** The folders documentation is read from (`<tree>/doc`), existing ones only. */
  docFolders(): string[] {
    const p = this.#host.path;
    return this.source.trees.map((t) => p.join(t.path, 'doc')).filter((d) => this.#host.fs.stat(d)?.kind === 'dir');
  }

  /** Package names with documentation, sorted, for completion. */
  names(): string[] {
    const out = new Set<string>();
    const db = this.#database();
    if (db) for (const e of db.packages.values()) if (e.docs.length > 0 && !/^(collection|scheme)-|^00texlive|\./.test(e.name)) out.add(e.name);
    for (const f of this.#index().folders) out.add(f);
    for (const a of this.#aliasMap().keys()) if (PACKAGE_NAME.test(a)) out.add(a);
    return [...out].filter((n) => PACKAGE_NAME.test(n)).sort((a, b) => a.localeCompare(b));
  }

  lookup(raw: string): DocLookup {
    const name = raw.trim();
    const n = name.toLowerCase();
    const distribution = this.source.distribution;
    if (!PACKAGE_NAME.test(name)) return { status: 'missing', name, package: null, reason: 'not-known', distribution };
    if (distribution === 'builtin') return { status: 'missing', name, package: null, reason: 'builtin', distribution };
    const found = new Map<string, DocFile>();
    const add = (path: string, shown: string, score: number | null, kind: DocKind, details: string | null, language: string | null): void => {
      if (score === null) return;
      // the database's path and the listing's may be spelt differently: the same file once
      const key = this.#host.fs.realpath(path) ?? path;
      const was = found.get(key);
      if (was && was.score >= score) return;
      found.set(key, { path, shown, name: baseOf(shown), kind, details: details ?? was?.details ?? null, language: language ?? was?.language ?? null, score });
    };

    // the package database: the package of that name, and the packages holding name.sty or name.cls
    const db = this.#database();
    const packages: PackageEntry[] = [];
    if (db) {
      const own = db.packages.get(n);
      if (own) packages.push(own);
      for (const o of db.owners.get(n) ?? []) {
        const e = db.packages.get(o.toLowerCase());
        if (e && !packages.includes(e)) packages.push(e);
      }
    }
    let listed = 0;
    for (const e of packages) {
      for (const d of e.docs) {
        const kind = docKind(d.rel, n);
        if (!kind) continue;
        listed++;
        const located = this.#locate(e, d.rel);
        if (located) add(located.path, located.shown, scoreOf(n, located.shown, kind, d.details, d.language, true, null), kind, d.details, d.language);
      }
    }

    const ix = this.#index();
    // doc/<area>/<folder>/…: a file in the folder of the name or of one of its packages is the package's
    const ownFolders = new Set([n, ...packages.map((e) => e.name.toLowerCase())]);
    const inOwn = (shown: string): boolean => ownFolders.has(shown.split('/')[2]?.toLowerCase() ?? '');
    // texdoc's aliases: `amsmath` → amsldoc, `tikz` → pgfmanual
    for (const a of this.#aliasMap().get(n) ?? []) {
      // `pgfmanual`, `hyperref.pdf`, `startex/guide`: a stem or a file name, perhaps in a folder
      const target = a.target.toLowerCase();
      const tb = baseOf(target);
      const folder = target.includes('/') ? `/${target.slice(0, target.lastIndexOf('/'))}/` : null;
      for (const f of ix.byStem.get(stemOf(tb)) ?? []) {
        const lower = `/${f.shown.toLowerCase()}`;
        const fits = (baseOf(lower) === tb || stemOf(baseOf(lower)) === tb) && (folder === null || lower.includes(folder));
        const kind = docKind(f.shown, n);
        if (fits && kind) add(f.path, f.shown, scoreOf(n, f.shown, kind, null, null, inOwn(f.shown), a.score), kind, null, null);
      }
    }
    // files named after it, anywhere in the doc folders: name.pdf, name-doc.pdf, …
    for (const stem of [n, ...SUFFIXES.map((x) => n + x)]) {
      for (const f of ix.byStem.get(stem) ?? []) {
        const kind = docKind(f.shown, n);
        if (kind) add(f.path, f.shown, scoreOf(n, f.shown, kind, null, null, inOwn(f.shown), null), kind, null, null);
      }
    }
    // the package's own folder: doc/latex/<name>/
    for (const f of ix.byFolder.get(n) ?? []) {
      const kind = docKind(f.shown, n);
      if (kind) add(f.path, f.shown, scoreOf(n, f.shown, kind, null, null, true, null), kind, null, null);
    }

    const pkg = packages[0]?.name ?? null;
    if (found.size > 0) {
      const files = [...found.values()].sort((a, b) => b.score - a.score || (a.kind === b.kind ? 0 : a.kind === 'pdf' ? -1 : 1) || a.shown.length - b.shown.length || a.shown.localeCompare(b.shown)).slice(0, MAX_FILES);
      return { status: 'found', name, package: pkg, files };
    }
    let reason: MissingReason;
    if (db?.noDocInstall) reason = 'no-doc-install';
    else if (listed > 0) reason = 'files-missing';
    else if (packages.length > 0) reason = 'none-in-package';
    else reason = 'not-known';
    return { status: 'missing', name, package: pkg, reason, distribution };
  }

  /** A database path on disk, in a doc folder of one of the trees; null if absent. */
  #locate(e: PackageEntry, rel: string): FoundFile | null {
    const p = this.#host.path;
    const parts = rel.split('/');
    if (e.base !== null) {
      // TeX Live: `texmf-dist/doc/…` under the root; the tree is its first part
      if (parts.length < 3 || parts[1] !== 'doc' || parts.includes('..')) return null;
      const path = p.join(e.base, ...parts);
      return this.#host.fs.stat(path)?.kind === 'file' ? { path, shown: parts.slice(1).join('/') } : null;
    }
    // MiKTeX: `doc/…` under any root
    if (parts[0] !== 'doc' || parts.includes('..')) return null;
    for (const t of this.source.trees) {
      const path = p.join(t.path, ...parts);
      if (this.#host.fs.stat(path)?.kind === 'file') return { path, shown: rel };
    }
    return null;
  }

  #database(): Database | null {
    if (this.#db !== undefined) return this.#db;
    this.#db = null;
    const s = this.source;
    try {
      if (s.tlpdb) {
        const bytes = this.#host.fs.readFile(s.tlpdb);
        if (bytes) this.#db = parseTlpdbDocs(new TextDecoder().decode(bytes), this.#host.path.dirname(this.#host.path.dirname(s.tlpdb)));
      } else if (s.manifests) {
        const bytes = this.#host.fs.readFile(s.manifests);
        if (bytes) this.#db = parseManifestDocs(new TextDecoder().decode(bytes));
      }
    } catch {
      this.#db = null;
    }
    return this.#db;
  }

  #aliasMap(): Map<string, Array<{ target: string; score: number }>> {
    if (this.#aliases) return this.#aliases;
    const all = new Map<string, Array<{ target: string; score: number }>>();
    for (const f of this.source.texdocCnf) {
      const bytes = this.#host.fs.readFile(f);
      if (!bytes) continue;
      for (const [k, v] of parseAliases(new TextDecoder().decode(bytes))) all.set(k, [...(all.get(k) ?? []), ...v]);
    }
    this.#aliases = all;
    return all;
  }

  /** Every file of the doc folders, by stem and by package folder: from the trees' ls-R, else walked. */
  #index(): FileIndex {
    if (this.#files) return this.#files;
    const ix: FileIndex = { byStem: new Map(), byFolder: new Map(), folders: new Set() };
    const p = this.#host.path;
    const put = (map: Map<string, FoundFile[]>, key: string, f: FoundFile): void => {
      const l = map.get(key);
      if (l) l.push(f);
      else map.set(key, [f]);
    };
    const note = (tree: string, dir: string, name: string): void => {
      // dir: `doc/latex/siunitx` (relative to the tree)
      const shown = `${dir}/${name}`;
      const f: FoundFile = { path: p.join(tree, ...shown.split('/')), shown };
      put(ix.byStem, stemOf(name), f);
      const parts = dir.split('/');
      // doc/<area>/<package>/…: the package's folder
      if (parts.length >= 3) {
        put(ix.byFolder, parts[2]!.toLowerCase(), f);
        ix.folders.add(parts[2]!);
      }
    };
    for (const t of this.source.trees) {
      const lsR = t.hasLsR ? this.#host.fs.readFile(p.join(t.path, 'ls-R')) : null;
      if (lsR) this.#fromLsR(new TextDecoder().decode(lsR), (dir, name) => note(t.path, dir, name));
      else this.#walk(t.path, (dir, name) => note(t.path, dir, name));
    }
    this.#files = ix;
    return ix;
  }

  /** The files under `doc/` of an ls-R, as (directory, name); an entry that is a listed directory is not a file. */
  #fromLsR(text: string, each: (dir: string, name: string) => void): void {
    let cur: string | null = null;
    const dirs = new Set<string>();
    const pending: Array<[string, string]> = [];
    let start = 0;
    const n = text.length;
    while (start < n) {
      let end = text.indexOf('\n', start);
      if (end < 0) end = n;
      const line = text.charCodeAt(end - 1) === 13 ? text.slice(start, end - 1) : text.slice(start, end);
      start = end + 1;
      if (line.length > 1 && line.endsWith(':') && (line.startsWith('./') || line.startsWith('/'))) {
        const d = line.slice(line.startsWith('./') ? 2 : 0, -1).replace(/\/+$/, '');
        cur = d === 'doc' || d.startsWith('doc/') ? d : null;
        if (cur) dirs.add(cur);
        continue;
      }
      if (cur === null || line === '' || line === '.' || line === '..') continue;
      pending.push([cur, line]);
    }
    // an entry that is itself a listed directory is not a file
    for (const [d, name] of pending) if (!dirs.has(`${d}/${name}`)) each(d, name);
  }

  #walk(tree: string, each: (dir: string, name: string) => void): void {
    const p = this.#host.path;
    let seen = 0;
    const visit = (rel: string, depth: number): void => {
      if (depth > 10 || seen > MAX_WALK) return;
      const names = this.#host.fs.readdir(p.join(tree, ...rel.split('/')));
      if (!names) return;
      for (const name of names) {
        if (name.startsWith('.')) continue;
        if (++seen > MAX_WALK) return;
        const kind = this.#host.fs.stat(p.join(tree, ...rel.split('/'), name))?.kind;
        if (kind === 'dir') visit(`${rel}/${name}`, depth + 1);
        else if (kind === 'file') each(rel, name);
      }
    };
    visit('doc', 0);
  }
}
