/**
 * Files of the TeX installation, read-only (docs/11 §5h; shared/tex-files-api.ts): a package's
 * `.sty` where an error is, the file a Metafont character was made in (TeX Live's `romanu.mf`),
 * a class chosen by name in File → Open TeX Installation File…. The window shows them in
 * read-only tabs; nothing here writes.
 *
 * What may be read: regular files whose real path (symbolic links followed) is inside one of the
 * TeX trees the session reads, as texdist finds them without running anything (`findTexLive`):
 * TeX Live's TEXMFDIST and TEXMFMAIN, TEXMFLOCAL, the other trees of its TEXMF, and TEXMFHOME
 * when TeX Live searches it (it exists, and TEXMF names it); MiKTeX's installation and TEXMF
 * roots (not its configuration and data roots); or the tree named in the settings. Not the
 * installation's generated trees (TEXMFSYSVAR, TEXMFSYSCONFIG, the user's TEXMFVAR and
 * TEXMFCONFIG), not TeXforge's own per-user tree, nothing else in the user's home. At most
 * `MAX_TREE_FILE` bytes, and text only (no NUL in its first 8 KiB, unless UTF-16).
 *
 * How a file is named: the window sends a name (`amsmath.sty`, found as kpsewhich would: the
 * first tree in search order that has it, in the folders TeX looks in for that kind of file) or a
 * path inside a tree (`fonts/source/public/cm/romanu.mf`, as the session reports a place: tried in
 * each tree in search order), both checked for their shape (shared/tex-files-api.ts), never a path
 * of its own on the computer. The answer carries the file's text and its real path, which the
 * window keeps only as the tab's key.
 *
 * The file list for names: each tree's `ls-R` (walked when it has none: a home tree, MiKTeX's
 * roots), parsed asynchronously in slices, for every folder but `doc/` and the fonts' binary
 * folders; kept ten minutes.
 */

import { constants as fsc } from 'node:fs';
import { open, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';

import { findTexLive, nodeHost, type Discovery } from '@texforge/texdist';

import { decodeText } from '../shared/text-format.ts';
import { isTreePath, TEX_FILES_INVOKE, TEX_FILES_SEND, texFileRequestOf, type TexFileAnswer, type TexFileChoice, type TexFileRequest } from '../shared/tex-files-api.ts';
import { refreshRegistryMenu } from './registry-menu.ts';
import type { WindowManager, WindowRecord } from './windows.ts';

/** The largest file shown (hyperref.sty is 0.3 MB; unicode-data's UnicodeData.txt 2 MB). */
export const MAX_TREE_FILE = 8 * 1024 * 1024;
/** The installation and its file list are looked at again after this long. */
const FRESH_MS = 10 * 60 * 1000;
/** A tree without `ls-R` is walked to at most this many entries. */
const MAX_WALK = 200_000;
/** Names offered at most. */
const MAX_CHOICES = 30;

/** A TeX tree whose files may be read, in search order. */
export interface InstallationTree {
  /** Its folder (absolute). */
  path: string;
  /** For people: `TeX Live`, `texmf-local`, `TEXMFHOME`, `MiKTeX`, `TeX tree`. */
  label: string;
  hasLsR: boolean;
}

/** TeX Live's trees that are read: the distribution's, the local tree, the user's TEXMFHOME, other trees of TEXMF. */
const READABLE_ROLES = new Set(['dist', 'main', 'local', 'home', 'other']);

/** The trees whose files may be read, from texdist's discovery (no program run). */
export function installationTrees(d: Discovery): InstallationTree[] {
  if (d.kind === 'texlive') {
    return d.texlive.trees
      .filter((t) => READABLE_ROLES.has(t.role))
      .map((t) => ({ path: t.path, label: t.role === 'local' ? 'texmf-local' : t.role === 'home' ? 'TEXMFHOME' : 'TeX Live', hasLsR: t.hasLsR }));
  }
  if (d.kind === 'miktex') {
    // its installation and TEXMF roots; its configuration and data roots hold what it generated
    return d.miktex.roots.filter((r) => r.kind.endsWith('-install') || r.kind.endsWith('-root')).map((r) => ({ path: r.path, label: 'MiKTeX', hasLsR: false }));
  }
  if (d.kind === 'settings-tree') return [{ path: d.path, label: 'TeX tree', hasLsR: false }];
  return [];
}

/** The trees of the installation the session would use, found without running anything. */
export function defaultInstallationTrees(): InstallationTree[] {
  try {
    return installationTrees(findTexLive(nodeHost({ allowRun: false })));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- reading, confined

function inside(real: string, root: string): boolean {
  return real.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/** The trees' own real paths (a tree that is gone is left out). */
export async function realRoots(trees: readonly InstallationTree[]): Promise<string[]> {
  const out: string[] = [];
  for (const t of trees) {
    const r = await realpath(t.path).catch(() => null);
    if (r) out.push(r);
  }
  return out;
}

const refused = (message: string): TexFileAnswer => ({ ok: false, message });

/**
 * Read `rel` (a path inside a tree) from `tree`: null when the tree has no such entry; refused
 * when its real path is outside every tree of `roots`, it is not a regular file, too large, or
 * not text.
 */
export async function readTreeFile(tree: InstallationTree, rel: string, roots: readonly string[], max = MAX_TREE_FILE): Promise<TexFileAnswer | null> {
  if (!isTreePath(rel)) return refused(`${rel.slice(0, 200)} is not a path in a TeX tree.`);
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  let real: string;
  try {
    real = await realpath(path.join(tree.path, ...rel.split('/')));
  } catch {
    return null;
  }
  if (!roots.some((r) => inside(real, r))) return refused(`${rel} leads outside the TeX installation, so TeXforge does not open it.`);
  // `real` has no link in it: O_NOFOLLOW makes a link swapped in since fail, O_NONBLOCK keeps a
  // FIFO from holding the open; the handle's own stat decides
  const flags = fsc.O_RDONLY | (process.platform === 'win32' ? 0 : (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0));
  let fh;
  try {
    fh = await open(real, flags);
  } catch (err) {
    return refused(`${rel} cannot be read (${(err as NodeJS.ErrnoException).code ?? 'error'}).`);
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) return refused(`${rel} is not a file.`);
    if (st.size > max) return refused(`${name} is too large to show (${(st.size / 1024 / 1024).toFixed(1)} MB).`);
    const bytes = new Uint8Array(await fh.readFile());
    if (bytes.length > max) return refused(`${name} is too large to show.`);
    const utf16 = bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
    if (!utf16 && bytes.subarray(0, 8192).includes(0)) return refused(`${name} is not a text file.`);
    const { text, format } = decodeText(bytes);
    return { ok: true, path: real, name, tree: rel, shown: `${tree.label}: ${rel}`, text, format };
  } finally {
    await fh.close();
  }
}

/** `rel` from the first tree that has it, in search order. */
export async function findTreeFile(rel: string, trees: readonly InstallationTree[], max = MAX_TREE_FILE): Promise<TexFileAnswer> {
  if (trees.length === 0) return refused('No TeX installation was found, so there is no file of it to open.');
  if (!isTreePath(rel)) return refused(`${rel.slice(0, 200)} is not a path in a TeX tree.`);
  const roots = await realRoots(trees);
  for (const t of trees) {
    const r = await readTreeFile(t, rel, roots, max);
    if (r) return r;
  }
  return refused(`${rel} is not in the TeX installation.`);
}

// ---------------------------------------------------------------- the file list

/** Files with these endings are not offered (pictures, fonts, archives, programs). */
const BINARY = /\.(?:pdf|png|jpe?g|gif|bmp|tiff?|ico|tfm|vf|\d*pk|\d*gf|pfb|pfm|otf|ttf|ttc|woff2?|ofm|ovf|fmt|base|mem|zip|gz|xz|bz2|tgz|tar|exe|dll|so|dylib|jar|class|pyc)$/i;

/** Whether a tree's folder (relative, `/`-separated) is listed: not `doc/`, of `fonts/` only source, map and enc; nothing hidden. */
export function listedFolder(dir: string): boolean {
  if (dir === '') return false;
  const parts = dir.split('/');
  if (parts.some((p) => p === '' || p.startsWith('.'))) return false;
  if (parts[0] === 'doc') return false;
  if (parts[0] === 'fonts') return parts.length >= 2 && ['source', 'map', 'enc'].includes(parts[1]!);
  return true;
}

/** Where TeX looks for a file of this kind, best first (kpathsea's paths in short: TEXINPUTS, MFINPUTS, MPINPUTS, BSTINPUTS, …). */
function foldersFor(name: string): string[] {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (ext === 'mf') return ['metafont', 'fonts/source'];
  if (ext === 'mp' || ext === 'mpiv' || ext === 'mpxl') return ['metapost'];
  if (ext === 'bst') return ['bibtex/bst', 'bibtex'];
  if (ext === 'bib') return ['bibtex/bib', 'bibtex'];
  if (ext === 'ist') return ['makeindex'];
  if (ext === 'lua') return ['tex', 'scripts'];
  return ['tex/latex', 'tex/generic', 'tex'];
}

function rankIn(folders: readonly string[], dir: string): number {
  const i = folders.findIndex((f) => dir === f || dir.startsWith(`${f}/`));
  return i < 0 ? folders.length : i;
}

const giveWay = (): Promise<void> => new Promise((r) => setImmediate(r));

/** The listed files of an `ls-R` (name → folders), parsed in slices. */
export async function listLsR(text: string): Promise<Map<string, string[]>> {
  const files = new Map<string, string[]>();
  let dir: string | null = null;
  let at = 0;
  let n = 0;
  const dirs = new Set<string>();
  while (at < text.length) {
    let end = text.indexOf('\n', at);
    if (end < 0) end = text.length;
    let line = text.slice(at, end);
    at = end + 1;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (++n % 20000 === 0) await giveWay();
    if (line.length > 1 && line.endsWith(':') && line.startsWith('./')) {
      const d = line.slice(2, -1).replace(/\/+$/, '');
      dir = listedFolder(d) ? d : null;
      if (dir !== null) dirs.add(dir);
      continue;
    }
    if (dir === null || line === '' || line === '.' || line === '..' || line.startsWith('.') || BINARY.test(line)) continue;
    const l = files.get(line);
    if (l) l.push(dir);
    else files.set(line, [dir]);
  }
  // an entry that is a listed folder is no file
  for (const [name, list] of files) {
    const kept = list.filter((d) => !dirs.has(`${d}/${name}`));
    if (kept.length === 0) files.delete(name);
    else if (kept.length !== list.length) files.set(name, kept);
  }
  return files;
}

/** The listed files of a tree without `ls-R`, walked (asynchronously, at most `limit` entries). */
export async function listWalk(root: string, limit = MAX_WALK): Promise<Map<string, string[]>> {
  const files = new Map<string, string[]>();
  let seen = 0;
  const visit = async (rel: string): Promise<void> => {
    let ents;
    try {
      ents = await readdir(rel ? path.join(root, ...rel.split('/')) : root, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (++seen > limit) return;
      if (seen % 2000 === 0) await giveWay();
      if (e.name.startsWith('.')) continue;
      const sub = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        // `fonts` itself is not listed, but its source, map and enc folders are
        if (listedFolder(sub) || sub === 'fonts') await visit(sub);
      } else if ((e.isFile() || e.isSymbolicLink()) && rel && listedFolder(rel) && !BINARY.test(e.name)) {
        const l = files.get(e.name);
        if (l) l.push(rel);
        else files.set(e.name, [rel]);
      }
    }
  };
  await visit('');
  return files;
}

/** The trees' files by name: where a name is found, and the names that start with a prefix. */
export class InstallationIndex {
  readonly trees: readonly InstallationTree[];
  readonly #lists: Array<Map<string, string[]>>;
  /** Every name, lower case, sorted; and the name as written for each. */
  readonly #sorted: string[];
  readonly #written = new Map<string, string>();

  constructor(trees: readonly InstallationTree[], lists: Array<Map<string, string[]>>) {
    this.trees = trees;
    this.#lists = lists;
    for (const l of lists) for (const name of l.keys()) if (!this.#written.has(name.toLowerCase())) this.#written.set(name.toLowerCase(), name);
    this.#sorted = [...this.#written.keys()].sort();
  }

  static async build(trees: readonly InstallationTree[]): Promise<InstallationIndex> {
    const lists: Array<Map<string, string[]>> = [];
    for (const t of trees) {
      let list: Map<string, string[]> | null = null;
      if (t.hasLsR) {
        const text = await readFile(path.join(t.path, 'ls-R'), 'latin1').catch(() => null);
        if (text !== null) list = await listLsR(text);
      }
      lists.push(list ?? (await listWalk(t.path)));
    }
    return new InstallationIndex(trees, lists);
  }

  /**
   * Where `name` is, as kpsewhich finds it: the first tree in search order that has it in a
   * folder TeX looks in for its kind (the better folder first), else the first tree that has it
   * anywhere listed. Case is ignored when no file has the name as written.
   */
  find(name: string): { tree: InstallationTree; rel: string } | null {
    const exact = this.#find(name);
    if (exact) return exact;
    const written = this.#written.get(name.toLowerCase());
    return written && written !== name ? this.#find(written) : null;
  }

  #find(name: string): { tree: InstallationTree; rel: string } | null {
    const folders = foldersFor(name);
    let fallback: { tree: InstallationTree; rel: string } | null = null;
    for (let i = 0; i < this.trees.length; i++) {
      const dirs = this.#lists[i]!.get(name);
      if (!dirs) continue;
      let best: string | null = null;
      for (const d of dirs) if (rankIn(folders, d) < folders.length && (best === null || rankIn(folders, d) < rankIn(folders, best))) best = d;
      if (best !== null) return { tree: this.trees[i]!, rel: `${best}/${name}` };
      fallback ??= { tree: this.trees[i]!, rel: `${dirs[0]}/${name}` };
    }
    return fallback;
  }

  /** Names starting with `prefix` (case ignored): packages and classes; with a dot in it, any file. Best first. */
  complete(prefix: string, max = MAX_CHOICES): TexFileChoice[] {
    const p = prefix.trim().toLowerCase();
    if (!p || p.length > 100) return [];
    const any = p.includes('.');
    let lo = 0;
    let hi = this.#sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.#sorted[mid]! < p) lo = mid + 1;
      else hi = mid;
    }
    const found: string[] = [];
    for (let i = lo; i < this.#sorted.length && found.length < 2000; i++) {
      const n = this.#sorted[i]!;
      if (!n.startsWith(p)) break;
      if (any || n.endsWith('.sty') || n.endsWith('.cls')) found.push(this.#written.get(n)!);
    }
    const kind = (n: string): number => (n.toLowerCase().endsWith('.sty') ? 0 : n.toLowerCase().endsWith('.cls') ? 1 : 2);
    found.sort((a, b) => kind(a) - kind(b) || a.length - b.length || a.localeCompare(b));
    const out: TexFileChoice[] = [];
    for (const name of found) {
      if (out.length >= max) break;
      const at = this.find(name);
      if (at) out.push({ name, shown: `${at.tree.label}: ${at.rel}` });
    }
    return out;
  }
}

/** The files a name may be: itself, or without an ending `.sty`, `.cls`, `.tex` (as `\usepackage`, `\documentclass`, `\input` add). */
export function candidatesOf(name: string): string[] {
  return name.includes('.') ? [name] : [`${name}.sty`, `${name}.cls`, `${name}.tex`];
}

/** Read the file a request names (shared/tex-files-api.ts), or why not. */
export async function openRequest(request: TexFileRequest, trees: readonly InstallationTree[], index: () => Promise<InstallationIndex>, max = MAX_TREE_FILE): Promise<TexFileAnswer> {
  if ('tree' in request) return findTreeFile(request.tree, trees, max);
  if (trees.length === 0) return refused('No TeX installation was found, so there is no file of it to open.');
  const ix = await index();
  const roots = await realRoots(trees);
  for (const n of candidatesOf(request.name)) {
    const at = ix.find(n);
    if (!at) continue;
    const r = await readTreeFile(at.tree, at.rel, roots, max);
    if (r) return r;
  }
  return refused(`${request.name} is not in the TeX installation.`);
}

// ---------------------------------------------------------------- main's side of the window's API

/** Windows whose tab on screen is a read-only one (File → Save is disabled for them). */
const readOnlyIn = new Set<number>();

/** Whether a window shows a read-only tab now (main/menu.ts). */
export function readOnlyShown(record: WindowRecord | null): boolean {
  return record !== null && readOnlyIn.has(record.id);
}

export interface TexFilesOptions {
  windows: WindowManager;
  /** The trees to read (tests); default: the installation's, found again every ten minutes. */
  trees?: () => InstallationTree[];
}

export class TexFilesManager {
  readonly #o: TexFilesOptions;
  #state: { trees: InstallationTree[]; index: Promise<InstallationIndex> | null; at: number } | null = null;

  constructor(options: TexFilesOptions) {
    this.#o = options;
    const project = (event: IpcMainInvokeEvent | IpcMainEvent): WindowRecord | null => this.#o.windows.fromSender(event.sender, event.senderFrame?.url);
    ipcMain.handle(TEX_FILES_INVOKE.open, (event, raw: unknown) => {
      if (!project(event)) throw new Error('refused: not a TeXforge window');
      return this.open(raw);
    });
    ipcMain.handle(TEX_FILES_INVOKE.complete, (event, raw: unknown) => {
      if (!project(event)) throw new Error('refused: not a TeXforge window');
      return this.complete(raw);
    });
    ipcMain.on(TEX_FILES_SEND.shown, (event, raw: unknown) => {
      const r = project(event);
      if (!r) return;
      const was = readOnlyIn.has(r.id);
      if (raw === true) readOnlyIn.add(r.id);
      else readOnlyIn.delete(r.id);
      if (was !== readOnlyIn.has(r.id)) refreshRegistryMenu();
    });
  }

  /** A file for a read-only tab: its text, or why not. */
  async open(raw: unknown): Promise<TexFileAnswer> {
    const request = texFileRequestOf(raw);
    if (!request) return refused('TeXforge opens a file of the TeX installation only by its name or its path in a tree.');
    const s = this.#current();
    try {
      return await openRequest(request, s.trees, () => this.#index(), MAX_TREE_FILE);
    } catch (err) {
      return refused(`The file cannot be read: ${(err as Error).message}`);
    }
  }

  /** Names for the field of File → Open TeX Installation File…. */
  async complete(raw: unknown): Promise<TexFileChoice[]> {
    if (typeof raw !== 'string' || raw.length > 100) return [];
    if (this.#current().trees.length === 0) return [];
    return (await this.#index()).complete(raw);
  }

  #current(): { trees: InstallationTree[]; index: Promise<InstallationIndex> | null; at: number } {
    const now = Date.now();
    if (!this.#state || now - this.#state.at > FRESH_MS) this.#state = { trees: this.#o.trees ? this.#o.trees() : defaultInstallationTrees(), index: null, at: now };
    return this.#state;
  }

  #index(): Promise<InstallationIndex> {
    const s = this.#current();
    return (s.index ??= InstallationIndex.build(s.trees));
  }
}
