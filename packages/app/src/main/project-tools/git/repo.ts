/**
 * The HEAD copy of a file, read from its git repository by main itself (handover/project-tools.md,
 * docs/11 §3 "Git"): the app never runs `git`, nor anything else a repository's configuration
 * names (hooks, filters, `core.fsmonitor`, credential helpers). Nothing here writes.
 *
 * Supported: a work tree with a `.git` folder or a `.git` file (linked worktrees with
 * `commondir`, submodules), the project anywhere inside the work tree, symbolic and detached
 * HEAD, loose refs and `packed-refs`, loose objects and packfiles (objects.ts), alternates.
 * Not supported (nothing is shown): SHA-256 repositories, the reftable ref store, `core.worktree`
 * pointing elsewhere, files under a filter, `ident` or `working-tree-encoding` (attributes.ts).
 *
 * Bounds (a repository may be made to do harm; docs/11 §3 "Git"): every file read with a cap and
 * only if it is a regular file (`CAPS`); ref names checked before they become paths; the trees
 * kept are bounded in bytes; each question has a budget (objects.ts `Budget`). Past a bound the
 * answer is `too-large`, never a hang. In the app this runs in a worker thread (git-host.ts).
 */

import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { decodeText } from '../../../shared/text-format.ts';
import { attributesOf, conversionOf, GlobBudget, MAX_ATTRIBUTE_RULES, parseAttributes, type AttrRule, type AttrValue } from './attributes.ts';
import { Budget, GitReadError, HEAD_BUDGET, isObjectId, ObjectStore, readCapped, tooLarge, type Guard } from './objects.ts';

export type NoneReason =
  | 'no-repo'
  | 'outside'
  | 'untracked'
  | 'unborn'
  | 'filtered'
  | 'binary'
  | 'symlink'
  | 'submodule'
  | 'too-large'
  | 'unsupported'
  | 'error';

export type HeadAnswer =
  | { kind: 'text'; blob: string; commit: string; text: string; repo: string; path: string }
  | { kind: 'same'; blob: string; commit: string }
  | { kind: 'none'; reason: NoneReason; detail?: string };

interface Repo {
  /** The folder holding the work tree's files (where `.git` is). */
  workTree: string;
  /** The `.git` folder, or the one a `.git` file names. */
  gitDir: string;
  /** Where shared refs and objects are (`commondir`), else `gitDir`. */
  commonDir: string;
  objects: ObjectStore;
}

interface TreeEntry {
  mode: string;
  id: string;
}

const PER_WORKTREE = /^(HEAD|refs\/bisect\/|refs\/worktree\/|refs\/rewritten\/)/;
const NEGATIVE_TTL = 5_000;

/**
 * The most read of each small file. In life: `.git` as a file, `HEAD`, a loose ref and
 * `commondir` are one line (a path at most 4 KB); `config` is under a kilobyte to tens of
 * kilobytes with many remotes and branches; `packed-refs` is 70 bytes a ref, so a mirror with
 * every pull request's refs of a project with 100,000 of them is about 14 MB; `.gitattributes`
 * files are a few kilobytes.
 */
export const CAPS = {
  line: 16 * 1024,
  config: 1024 * 1024,
  packedRefs: 32 * 1024 * 1024,
  attributes: 64 * 1024,
} as const;
/** The trees kept between questions, in bytes (a tree of a 20,000-file folder is about 1 MB). */
const TREE_CACHE_BYTES = 16 * 1024 * 1024;

/** The `gitdir:` line of a `.git` file, found without a regular expression that could backtrack. */
export function gitdirOf(text: string): string | null {
  for (const line of text.split('\n')) {
    if (!line.startsWith('gitdir:')) continue;
    const p = line.slice(7).trim();
    return p === '' ? null : p;
  }
  return null;
}

/**
 * The file of a ref, or `bad ref name`: git's rules for ref names (check-ref-format), with no
 * backslash and no colon either, so that no ref names a path that climbs out of the git folder
 * on any platform (`refs/a\..\..\x` would on Windows) or onto another drive. `p` is the path
 * module (path.win32 in the tests).
 */
export function refFile(dir: string, name: string, p: path.PlatformPath = path): string {
  const bad = (): never => {
    throw new GitReadError(`bad ref name ${JSON.stringify(name.slice(0, 200))}`);
  };
  if (name.length > 1024 || !(name === 'HEAD' || name.startsWith('refs/'))) bad();
  if (/[\x00-\x20\x7f\\:?*[~^]/.test(name) || name.includes('..') || name.includes('@{') || name.endsWith('.')) bad();
  const parts = name.split('/');
  if (parts.some((s) => s === '' || s.startsWith('.') || s.endsWith('.lock'))) bad();
  return p.join(dir, ...parts);
}

/** A small INI reader for `.git/config`: `section.key` (and `section.sub.key`) → last value. */
export function parseGitConfig(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let section = '';
  for (const raw of text.split('\n')) {
    const line = raw.replace(/[;#].*$/, '').trim();
    if (line === '') continue;
    const s = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]$/.exec(line);
    if (s) {
      section = s[1]!.toLowerCase() + (s[2] !== undefined ? `.${s[2]}` : '');
      continue;
    }
    const kv = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/.exec(line);
    if (kv && section) out.set(`${section}.${kv[1]!.toLowerCase()}`, (kv[2] ?? 'true').replace(/^"(.*)"$/, '$1').trim());
  }
  return out;
}

/** Parse a tree object's entries. */
export function parseTree(data: Buffer): Map<string, TreeEntry> {
  const out = new Map<string, TreeEntry>();
  let i = 0;
  while (i < data.length) {
    const sp = data.indexOf(0x20, i);
    const nul = data.indexOf(0, sp);
    if (sp < 0 || nul < 0 || nul + 21 > data.length) throw new GitReadError('tree object is malformed');
    const mode = data.toString('latin1', i, sp);
    const name = data.toString('utf8', sp + 1, nul);
    out.set(name, { mode, id: data.toString('hex', nul + 1, nul + 21) });
    i = nul + 21;
  }
  return out;
}

const exists = (p: string): Promise<boolean> =>
  stat(p).then(
    () => true,
    () => false,
  );

export class GitReader {
  readonly guard: Guard;
  /** A blob over this is not shown; it is also the cap on every object (objects.ts). */
  readonly maxBytes: number;
  readonly budget: { objects: number; bytes: number; ms: number };
  #repos = new Map<string, { repo: Repo | null; reason?: NoneReason; detail?: string; at: number }>();
  #trees = new Map<string, { entries: Map<string, TreeEntry>; bytes: number }>();
  #treeBytes = 0;
  #packedRefs = new Map<string, { stamp: number; refs: Map<string, string> }>();
  #attrFiles = new Map<string, { stamp: number; text: string }>();

  constructor(options: { guard: Guard; maxBytes?: number; budget?: { objects: number; bytes: number; ms: number } }) {
    this.guard = options.guard;
    this.maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
    this.budget = options.budget ?? HEAD_BUDGET;
  }

  async #readText(file: string, cap: number = CAPS.line): Promise<string | null> {
    if (!this.guard(file)) throw new GitReadError('outside');
    return (await readCapped(file, cap))?.toString('utf8') ?? null;
  }

  /** The repository whose work tree holds `dir` (a real path), searching upwards as git does. */
  async #discover(dir: string): Promise<{ repo: Repo | null; reason?: NoneReason; detail?: string }> {
    const cached = this.#repos.get(dir);
    if (cached && (cached.repo || Date.now() - cached.at < NEGATIVE_TTL)) {
      // a known repository: still there?
      if (!cached.repo || (await exists(path.join(cached.repo.gitDir, 'HEAD')))) return cached;
    }
    const found = await this.#search(dir);
    this.#repos.set(dir, { ...found, at: Date.now() });
    return found;
  }

  async #search(start: string): Promise<{ repo: Repo | null; reason?: NoneReason; detail?: string }> {
    for (let d = start; ; d = path.dirname(d)) {
      const dotGit = path.join(d, '.git');
      // A folder the project may not read (the user's "ask" mode, no grant): show nothing.
      if (!this.guard(dotGit)) return { repo: null, reason: 'outside' };
      const st = await lstat(dotGit).catch(() => null);
      if (st) {
        let gitDir: string | null = null;
        if (st.isDirectory()) gitDir = dotGit;
        else if (st.isFile()) {
          const named = gitdirOf((await this.#readText(dotGit)) ?? '');
          if (named) gitDir = path.resolve(d, named);
        }
        if (gitDir && this.guard(gitDir) && (await exists(path.join(gitDir, 'HEAD')))) {
          const common = (await this.#readText(path.join(gitDir, 'commondir')))?.trim();
          const commonDir = common ? path.resolve(gitDir, common) : gitDir;
          if (!this.guard(commonDir)) return { repo: null, reason: 'outside' };
          if (!(await exists(path.join(commonDir, 'objects')))) return { repo: null, reason: 'unsupported', detail: 'no objects folder' };
          const config = parseGitConfig((await this.#readText(path.join(commonDir, 'config'), CAPS.config)) ?? '');
          const format = config.get('extensions.objectformat');
          if (format && format.toLowerCase() !== 'sha1') return { repo: null, reason: 'unsupported', detail: `object format ${format}` };
          const refs = config.get('extensions.refstorage');
          if (refs && refs.toLowerCase() !== 'files') return { repo: null, reason: 'unsupported', detail: `ref storage ${refs}` };
          if (config.get('core.bare') === 'true' && gitDir === dotGit) return { repo: null, reason: 'unsupported', detail: 'bare repository' };
          const wt = config.get('core.worktree');
          if (wt && gitDir === commonDir && path.resolve(gitDir, wt) !== d) return { repo: null, reason: 'unsupported', detail: 'core.worktree' };
          return { repo: { workTree: d, gitDir, commonDir, objects: new ObjectStore(path.join(commonDir, 'objects'), this.guard, { maxObjectBytes: this.maxBytes }) } };
        }
      }
      if (path.dirname(d) === d) return { repo: null, reason: 'no-repo' };
    }
  }

  async #packed(repo: Repo): Promise<Map<string, string>> {
    const file = path.join(repo.commonDir, 'packed-refs');
    if (!this.guard(file)) return new Map();
    const st = await stat(file).catch(() => null);
    const stamp = st ? st.mtimeMs * 1e3 + st.size : -1;
    const hit = this.#packedRefs.get(file);
    if (hit && hit.stamp === stamp) return hit.refs;
    const refs = new Map<string, string>();
    for (const line of ((st && (await this.#readText(file, CAPS.packedRefs))) || '').split('\n')) {
      const m = /^([0-9a-f]{40}) (\S+)$/.exec(line.trim());
      if (m) refs.set(m[2]!, m[1]!);
    }
    this.#packedRefs.set(file, { stamp, refs });
    return refs;
  }

  /** The commit a ref names (following symbolic refs), or null if it names none yet. */
  async #resolve(repo: Repo, name: string, depth = 0): Promise<string | null> {
    if (depth > 8) throw new GitReadError('symbolic refs loop');
    const file = refFile(PER_WORKTREE.test(name) ? repo.gitDir : repo.commonDir, name);
    const loose = (await this.#readText(file))?.trim();
    if (loose) {
      if (loose.startsWith('ref:')) return this.#resolve(repo, loose.slice(4).trim(), depth + 1);
      if (isObjectId(loose)) return loose;
      throw new GitReadError(`ref ${name} is not readable`);
    }
    if (name === 'HEAD') return null;
    return (await this.#packed(repo)).get(name) ?? null;
  }

  async #tree(repo: Repo, id: string, budget: Budget): Promise<Map<string, TreeEntry>> {
    const hit = this.#trees.get(id);
    if (hit) {
      this.#trees.delete(id);
      this.#trees.set(id, hit);
      return hit.entries;
    }
    const obj = await repo.objects.read(id, budget);
    if (!obj || obj.type !== 'tree') throw new GitReadError(`tree ${id} is missing`);
    budget.check();
    const entries = parseTree(obj.data);
    const bytes = obj.data.length;
    this.#trees.set(id, { entries, bytes });
    this.#treeBytes += bytes;
    for (const [k, v] of this.#trees) {
      if (this.#treeBytes <= TREE_CACHE_BYTES && this.#trees.size <= 512) break;
      this.#trees.delete(k);
      this.#treeBytes -= v.bytes;
    }
    return entries;
  }

  /** The tree entry at `rel` in `commit`, or null. */
  async #lookup(repo: Repo, commit: string, rel: string, budget: Budget): Promise<TreeEntry | null> {
    let obj = await repo.objects.read(commit, budget);
    for (let k = 0; obj && obj.type === 'tag' && k < 8; k++) {
      const m = /^object ([0-9a-f]{40})$/m.exec(obj.data.toString('latin1', 0, Math.min(obj.data.length, 200)));
      obj = m ? await repo.objects.read(m[1]!, budget) : null;
    }
    if (!obj || obj.type !== 'commit') throw new GitReadError(`commit ${commit} is missing`);
    const m = /^tree ([0-9a-f]{40})$/m.exec(obj.data.toString('latin1', 0, Math.min(obj.data.length, 200)));
    if (!m) throw new GitReadError(`commit ${commit} has no tree`);
    let entry: TreeEntry = { mode: '40000', id: m[1]! };
    const parts = rel.split('/');
    for (let k = 0; k < parts.length; k++) {
      if (entry.mode !== '40000') return entry.mode === '160000' ? entry : null;
      const tree = await this.#tree(repo, entry.id, budget);
      const name = parts[k]!;
      const next = tree.get(name) ?? tree.get(name.normalize('NFC')) ?? tree.get(name.normalize('NFD'));
      if (!next) return null;
      entry = next;
    }
    return entry;
  }

  async #attrText(file: string): Promise<string> {
    if (!this.guard(file)) return '';
    const st = await stat(file).catch(() => null);
    if (!st) return '';
    const stamp = st.mtimeMs * 1e3 + st.size;
    const hit = this.#attrFiles.get(file);
    if (hit && hit.stamp === stamp) return hit.text;
    const text = (await readCapped(file, CAPS.attributes))?.toString('utf8') ?? '';
    if (this.#attrFiles.size > 256) this.#attrFiles.delete(this.#attrFiles.keys().next().value!);
    this.#attrFiles.set(file, { stamp, text });
    return text;
  }

  async #attributes(repo: Repo, rel: string): Promise<Map<string, AttrValue>> {
    const macros: Record<string, Array<[string, AttrValue | null]>> = Object.create(null);
    const rules: AttrRule[] = [];
    const add = (more: AttrRule[]): void => {
      rules.push(...more);
      if (rules.length > MAX_ATTRIBUTE_RULES) throw tooLarge(`more than ${MAX_ATTRIBUTE_RULES} attribute rules`);
    };
    const dirs = rel.split('/').slice(0, -1);
    for (let k = 0; k <= dirs.length; k++) {
      const base = dirs.slice(0, k).join('/');
      const text = await this.#attrText(path.join(repo.workTree, ...dirs.slice(0, k), '.gitattributes'));
      if (text) add(parseAttributes(text, base, macros, k === 0));
    }
    const info = await this.#attrText(path.join(repo.commonDir, 'info', 'attributes'));
    if (info) add(parseAttributes(info, '', macros, true));
    return attributesOf(rel, rules, new GlobBudget());
  }

  /**
   * The HEAD copy of `file` (an absolute real path), decoded with '\n' line ends; or `same` if its
   * blob is still `known`; or why there is none. Never throws.
   */
  async head(file: string, known?: string): Promise<HeadAnswer> {
    const budget = new Budget(this.budget);
    try {
      if (!this.guard(file)) return { kind: 'none', reason: 'outside' };
      const real = await realpath(file).catch(() => null);
      if (real === null) return { kind: 'none', reason: 'untracked' };
      if (real !== path.resolve(file)) return { kind: 'none', reason: 'symlink' };
      const found = await this.#discover(path.dirname(real));
      if (!found.repo) return { kind: 'none', reason: found.reason ?? 'no-repo', ...(found.detail ? { detail: found.detail } : {}) };
      const repo = found.repo;
      const rel = path.relative(repo.workTree, real).split(path.sep).join('/');
      if (rel === '' || rel.startsWith('../') || rel === '.git' || rel.startsWith('.git/')) return { kind: 'none', reason: 'untracked' };
      const conversion = conversionOf(await this.#attributes(repo, rel));
      if (conversion) return { kind: 'none', reason: conversion };
      const commit = await this.#resolve(repo, 'HEAD');
      if (!commit) return { kind: 'none', reason: 'unborn' };
      const entry = await this.#lookup(repo, commit, rel, budget);
      if (!entry) return { kind: 'none', reason: 'untracked' };
      if (entry.mode === '120000') return { kind: 'none', reason: 'symlink' };
      if (entry.mode === '160000') return { kind: 'none', reason: 'submodule' };
      if (entry.mode === '40000') return { kind: 'none', reason: 'untracked' };
      if (entry.id === known) return { kind: 'same', blob: entry.id, commit };
      const blob = await repo.objects.read(entry.id, budget);
      if (!blob || blob.type !== 'blob') return { kind: 'none', reason: 'error', detail: `blob ${entry.id} is missing` };
      if (blob.data.length > this.maxBytes) return { kind: 'none', reason: 'too-large' };
      if (blob.data.subarray(0, 200).toString('latin1').startsWith('version https://git-lfs.github.com/spec/')) return { kind: 'none', reason: 'filtered', detail: 'Git LFS pointer' };
      const head = blob.data.subarray(0, 8000);
      const utf16 = head.length >= 2 && ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff));
      if (!utf16 && head.includes(0)) return { kind: 'none', reason: 'binary' };
      return { kind: 'text', blob: entry.id, commit, text: decodeText(blob.data).text, repo: repo.workTree, path: rel };
    } catch (err) {
      const message = (err as Error).message;
      if (message === 'outside') return { kind: 'none', reason: 'outside' };
      if (message === 'too large') return { kind: 'none', reason: 'too-large', ...((err as GitReadError).detail ? { detail: (err as GitReadError).detail! } : {}) };
      return { kind: 'none', reason: 'error', detail: message };
    }
  }

  close(): void {
    for (const r of this.#repos.values()) r.repo?.objects.close();
    this.#repos.clear();
  }
}
