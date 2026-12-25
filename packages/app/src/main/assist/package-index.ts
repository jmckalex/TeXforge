/**
 * Which installed packages define a command or an environment, for the quick fixes' "Add
 * `\usepackage{…}`" (docs/09 §7 "Quick fixes"; editor/src/fixes). Two sources:
 *
 * - the curated table (editor/src/fixes/packages.ts), for the common names: answered at once,
 *   with the packages that are installed;
 * - for the rest, an index of the TeX trees' `.sty` files (under `tex/latex` and `tex/generic`,
 *   the per-user tree first, as kpathsea finds them): the names each defines at its top level
 *   (`\newcommand{\x}`, `\def\x`, `\DeclareRobustCommand\x`, `\NewDocumentCommand\x`,
 *   `\DeclareMathOperator{\x}`, `\newenvironment{x}`…). Made the first time a name the table
 *   does not know is asked about, reading the files asynchronously and giving way between them;
 *   kept in the data folder (`package-index-v1.json`) under the trees' identity (their paths and
 *   `ls-R` times, the list of files of a tree without one), and made again when that changes.
 *
 * The trees are only read, never written. A package that is not installed is never answered.
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { curatedDefiners, popularity } from '@texforge/editor/fixes';
import { builtinTreeDir } from '@texforge/texdist';

import { defaultTrees, giveWay, indexLsR, indexWalk, type SearchTree } from '../engine-scan.ts';

export type NameKind = 'command' | 'environment';

export interface PackageIndexOptions {
  /** The trees, in kpathsea's order. Default: the per-user tree and TeX Live's (engine-scan.ts). */
  trees?: () => SearchTree[];
  /** The data folder: holds the per-user tree and the index's cache. Undefined: no cache. */
  dataDir?: string;
  /** How long the trees' identity is trusted before it is looked at again (ms). */
  recheckMs?: number;
  now?: () => number;
}

/** What one `.sty` file defines at its top level (letters-only names). */
export interface Definitions {
  commands: string[];
  environments: string[];
}

interface Installed {
  /** The trees' identity. */
  key: string;
  checked: number;
  /** Package name → its file (absolute), the first tree's. */
  files: Map<string, string>;
}

interface NameIndex {
  key: string;
  /** `command:name` / `environment:name` → packages, unordered. */
  names: Map<string, string[]>;
}

const CACHE_FILE = 'package-index-v1.json';
const MAX_FILE = 4 * 1024 * 1024;

/**
 * Commands that define a command named next (`\newcommand{\x}`, `\def\x`); `\renewcommand` and
 * its kin are not among them (the name exists elsewhere already).
 */
const COMMAND_DEFINERS = new Set([
  'newcommand', 'providecommand', 'DeclareRobustCommand', 'NewDocumentCommand', 'ProvideDocumentCommand', 'DeclareDocumentCommand', 'NewExpandableDocumentCommand',
  'ProvideExpandableDocumentCommand', 'DeclareExpandableDocumentCommand', 'NewCommandCopy', 'DeclareMathOperator', 'DeclareMathSymbol', 'DeclareMathAlphabet',
  'DeclareSymbolFontAlphabet', 'DeclareMathDelimiter', 'DeclareMathAccent', 'DeclareMathRadical', 'DeclareTextCommand', 'DeclareTextSymbol',
  'DeclareTextCommandDefault', 'DeclareTextSymbolDefault', 'DeclareTextAccent', 'DeclarePairedDelimiter', 'DeclarePairedDelimiterX', 'DeclarePairedDelimiterXPP',
  'newrobustcmd', 'providerobustcmd', 'newcommandx', 'providecommandx', 'def', 'gdef', 'edef', 'xdef', 'let', 'chardef', 'mathchardef', 'newlength', 'newdimen',
  'newskip', 'newcount', 'newtoks', 'newsavebox',
]);

const ENVIRONMENT_DEFINERS = new Set([
  'newenvironment', 'NewDocumentEnvironment', 'ProvideDocumentEnvironment', 'DeclareDocumentEnvironment', 'newenvironmentx', 'newfloat', 'DeclareFloatingEnvironment',
  'lstnewenvironment', 'newtcolorbox', 'DeclareTColorBox', 'NewTColorBox', 'newlist', 'newtheorem', 'newmdenv', 'DeclareNewTOC',
]);

/** What `\let\x` to these leaves undefined: not a definition. */
const UNDEFINING = new Set(['relax', 'undefined', '@undefined', '@empty']);

const TOKEN = /%[^\n]*|\\([A-Za-z@_:]+|[^A-Za-z@_:])|([{}])/g;
const NEXT_CS = /^\*?\s*\{?\s*\\([A-Za-z@_:]+)/;
const NEXT_NAME = /^\*?\s*(?:\[[^\]\n]*\]\s*)?\{([A-Za-z*]+)\}/;
const LET_RHS = /^\s*=?\s*\\([A-Za-z@_:]+|.)/;
const LETTERS = /^[A-Za-z]+$/;

/**
 * The names a `.sty` file defines at its top level (outside every group: a definition inside
 * another's body or an `\AtBeginDocument{…}` is passed over), letters-only (`\foo`, not `\foo@x`
 * or `\foo_bar:n`). Environments also by `\def\x` with `\def\endx`.
 */
export function definitionsOf(text: string): Definitions {
  const commands = new Set<string>();
  const environments = new Set<string>();
  let depth = 0;
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(text); m !== null; m = TOKEN.exec(text)) {
    if (m[2] === '{') depth++;
    else if (m[2] === '}') depth = Math.max(0, depth - 1);
    else if (m[1] !== undefined && depth === 0) {
      const cs = m[1];
      const rest = text.slice(TOKEN.lastIndex, TOKEN.lastIndex + 120);
      if (COMMAND_DEFINERS.has(cs)) {
        const n = NEXT_CS.exec(rest);
        if (!n || !LETTERS.test(n[1]!)) continue;
        if (cs === 'let') {
          const rhs = LET_RHS.exec(rest.slice(n[0].length));
          if (!rhs || UNDEFINING.has(rhs[1]!)) continue;
        }
        commands.add(n[1]!);
      } else if (ENVIRONMENT_DEFINERS.has(cs)) {
        const n = NEXT_NAME.exec(rest);
        if (n && /^[A-Za-z]+\*?$/.test(n[1]!)) environments.add(n[1]!);
      }
    }
  }
  for (const c of commands) if (c.startsWith('end') && c.length > 3 && commands.has(c.slice(3))) environments.add(c.slice(3));
  return { commands: [...commands], environments: [...environments] };
}

/** Folders of LaTeX's inputs: `tex/latex//` and `tex/generic//`. */
const isLatexDir = (dir: string): boolean => /^tex\/(?:latex|generic)(?:\/|$)/.test(dir);

export class PackageIndex {
  readonly #o: PackageIndexOptions;
  #installed: Promise<Installed> | null = null;
  #names: Promise<NameIndex> | null = null;
  /** How long the last index took to make (ms), and how many files it read; null when read from the cache. */
  lastBuild: { ms: number; files: number } | null = null;

  constructor(options: PackageIndexOptions = {}) {
    this.#o = options;
  }

  #now(): number {
    return this.#o.now?.() ?? Date.now();
  }

  /** The installed packages (name → file), looked at again after `recheckMs`. */
  async installed(): Promise<Map<string, string>> {
    const now = this.#now();
    const kept = this.#installed && (await this.#installed.catch(() => null));
    if (kept && now - kept.checked < (this.#o.recheckMs ?? 60_000)) return kept.files;
    const next = this.#readInstalled(now);
    this.#installed = next;
    const got = await next;
    if (kept && kept.key !== got.key) this.#names = null;
    return got.files;
  }

  async #readInstalled(now: number): Promise<Installed> {
    const trees = (this.#o.trees ?? (() => defaultTrees(this.#o.dataDir)))();
    const files = new Map<string, string>();
    const identity: string[] = [];
    for (const t of trees) {
      let index: Map<string, string[]>;
      if (t.hasLsR) {
        const lsr = path.join(t.path, 'ls-R');
        const s = await stat(lsr).catch(() => null);
        identity.push(`${t.path}\n${s ? s.mtimeMs : -1}`);
        if (!s) continue;
        index = await indexLsR(await readFile(lsr, 'latin1').catch(() => ''));
      } else {
        index = await indexWalk(t.path);
        const listing = [...index].map(([n, d]) => `${n}:${d.join(',')}`).sort().join('\n');
        identity.push(`${t.path}\nwalk:${createHash('sha1').update(listing).digest('hex')}`);
      }
      for (const [name, dirs] of index) {
        if (!name.endsWith('.sty')) continue;
        const dir = dirs.find(isLatexDir);
        const pkg = name.slice(0, -4);
        if (dir !== undefined && !files.has(pkg)) files.set(pkg, path.join(t.path, ...dir.split('/'), name));
      }
    }
    return { key: identity.join('\n\n'), checked: now, files };
  }

  /** The name index: from the cache when it is the trees', else made (once at a time). */
  async #index(): Promise<NameIndex> {
    const files = await this.installed();
    const key = (await this.#installed!)!.key;
    const kept = this.#names && (await this.#names.catch(() => null));
    if (kept && kept.key === key) return kept;
    if (!this.#names || kept) this.#names = this.#load(key, files);
    return this.#names;
  }

  get #cachePath(): string | null {
    return this.#o.dataDir ? path.join(this.#o.dataDir, CACHE_FILE) : null;
  }

  async #load(key: string, files: Map<string, string>): Promise<NameIndex> {
    const cache = this.#cachePath;
    if (cache) {
      try {
        const data = JSON.parse(await readFile(cache, 'utf8')) as { key?: unknown; names?: unknown };
        if (data.key === key && data.names && typeof data.names === 'object') {
          this.lastBuild = null;
          return { key, names: new Map(Object.entries(data.names as Record<string, string[]>)) };
        }
      } catch {
        // no cache, or not readable: made again
      }
    }
    const started = this.#now();
    const names = new Map<string, string[]>();
    let n = 0;
    for (const [pkg, file] of files) {
      if (++n % 16 === 0) await giveWay();
      let text: string;
      try {
        const s = await stat(file);
        if (s.size > MAX_FILE) continue;
        text = await readFile(file, 'latin1');
      } catch {
        continue;
      }
      const d = definitionsOf(text);
      for (const c of d.commands) push(names, `command:${c}`, pkg);
      for (const e of d.environments) push(names, `environment:${e}`, pkg);
    }
    this.lastBuild = { ms: this.#now() - started, files: n };
    if (cache) {
      try {
        await mkdir(path.dirname(cache), { recursive: true });
        const tmp = `${cache}.${process.pid}.tmp`;
        await writeFile(tmp, JSON.stringify({ key, names: Object.fromEntries(names) }));
        await rename(tmp, cache);
      } catch {
        // kept in memory only
      }
    }
    return { key, names };
  }

  /**
   * The installed packages that define each name, best first: the curated table's (in its order)
   * when any of them is installed; else the index's (a package named as the name first, then the
   * commonly used, then by name). Keys `command:name` / `environment:name`.
   */
  async definers(queries: ReadonlyArray<{ name: string; kind: NameKind }>): Promise<Record<string, string[]>> {
    const installed = await this.installed();
    const out: Record<string, string[]> = {};
    const rest: Array<{ name: string; kind: NameKind }> = [];
    for (const q of queries) {
      const curated = curatedDefiners(q.name, q.kind).filter((p) => installed.has(p));
      if (curated.length > 0) out[`${q.kind}:${q.name}`] = [...curated];
      else rest.push(q);
    }
    if (rest.length === 0) return out;
    const index = await this.#index();
    for (const q of rest) {
      const found = (index.names.get(`${q.kind}:${q.name}`) ?? []).filter((p) => installed.has(p));
      const base = q.name.replace(/\*$/, '');
      out[`${q.kind}:${q.name}`] = [...new Set(found)].sort((a, b) => Number(b === base) - Number(a === base) || popularity(a) - popularity(b) || a.localeCompare(b));
    }
    return out;
  }
}

function push(map: Map<string, string[]>, key: string, pkg: string): void {
  const list = map.get(key);
  if (!list) map.set(key, [pkg]);
  else if (!list.includes(pkg)) list.push(pkg);
}

/** Names the renderer may ask about: letters, an optional star, at most 64 characters. */
export function validQueries(value: unknown): Array<{ name: string; kind: NameKind }> {
  if (!Array.isArray(value)) return [];
  const out: Array<{ name: string; kind: NameKind }> = [];
  for (const q of value.slice(0, 64)) {
    if (!q || typeof q !== 'object') continue;
    const { name, kind } = q as { name?: unknown; kind?: unknown };
    if (typeof name !== 'string' || !/^[A-Za-z]{1,63}\*?$/.test(name)) continue;
    if (kind !== 'command' && kind !== 'environment') continue;
    out.push({ name, kind });
  }
  return out;
}

/** Package names the renderer may ask about (Insert → Table…'s styles): letters, digits and hyphens, at most 32 names. */
export function validPackageNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.slice(0, 32).filter((n): n is string => typeof n === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(n)))];
}

/**
 * The trees the engine typesets with when it uses the built-in tree (`TEXFORGE_TREE=builtin`, or
 * no TeX installation found): the per-user tree, then the built-in one (TEXFORGE_RESOURCES_DIR's
 * texmf/ in a packaged app, mp-tikz-wasm's in development), when there is one.
 */
export function builtinTrees(dataDir: string | undefined, env: Readonly<Record<string, string | undefined>> = process.env): SearchTree[] {
  const user = defaultTrees(dataDir)[0]!;
  const packaged = env.TEXFORGE_RESOURCES_DIR ? path.join(env.TEXFORGE_RESOURCES_DIR, 'texmf') : null;
  const tree = packaged !== null ? (existsSync(path.join(packaged, 'ls-R')) ? packaged : null) : builtinTreeDir(env);
  return tree ? [user, { path: tree, hasLsR: true }] : [user];
}
