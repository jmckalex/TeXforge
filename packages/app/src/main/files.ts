/**
 * Project files: reading with the format detected, atomic saves that preserve line endings,
 * encoding and permissions, and listing for the side bar (docs/11 §4). Every path goes through
 * `resolveInside`.
 */

import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { constants as fsc } from 'node:fs';
import path from 'node:path';

import type { FileId } from '@texforge/protocol';
import type { FileEntry, FileKind, FileRead, FileStamp, ProjectListing, WriteResult } from '../shared/api.ts';
import {
  bytesEqual,
  decodeText,
  encodeText,
  NEW_FILE_FORMAT,
  UnencodableError,
  type TextFormat,
} from '../shared/text-format.ts';
import { isWithin, linkPolicy, PathRefused, resolveInside, toFileId } from './paths.ts';

/** Larger files are not opened in the editor. */
export const MAX_EDITABLE_BYTES = 64 * 1024 * 1024;

/** The canonical form of a checked relative path: 'a/./b' → 'a/b', 'a/../b' → 'b'. */
export function normalizeFileId(rel: string): string {
  return path.posix.normalize(rel).replace(/^\.\//, '');
}

export function stampOf(st: { mtimeMs: number; size: number }): FileStamp {
  return { mtimeMs: st.mtimeMs, size: st.size };
}

/**
 * Write `data` to `target` atomically: a temporary file beside it, flushed, given the mode
 * wanted, then renamed over the target. A reader sees the old file or the new one, never part
 * of either. `target` must already be a resolved path (no symbolic link in it), so that the
 * rename replaces the file itself.
 */
export async function atomicWrite(target: string, data: Uint8Array, mode?: number): Promise<void> {
  const dir = path.dirname(target);
  const tmp = path.join(dir, `.${path.basename(target)}.${randomBytes(6).toString('hex')}.tf-save`);
  const fh = await open(tmp, 'wx', 0o600);
  try {
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
    // The mode is set explicitly: `open`'s mode is filtered by the umask.
    await chmod(tmp, mode ?? (0o666 & ~currentUmask()));
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  if (process.platform !== 'win32') {
    // Make the rename itself durable. Best effort: not every file system allows it.
    try {
      const d = await open(dir, 'r');
      try {
        await d.sync();
      } finally {
        await d.close();
      }
    } catch {
      /* ignore */
    }
  }
}

let umaskCache: number | undefined;
function currentUmask(): number {
  // process.umask() with no argument is deprecated for its race; read it once at start.
  if (umaskCache === undefined) {
    const old = process.umask(0o022);
    process.umask(old);
    umaskCache = old;
  }
  return umaskCache;
}

/** Read a project file for editing. Throws `PathRefused` or an I/O error. */
export async function readProjectFile(rootReal: string, rel: string): Promise<FileRead> {
  const abs = await resolveInside(rootReal, rel);
  const st = await stat(abs);
  if (!st.isFile()) throw new PathRefused('invalid', rel, 'not a regular file');
  if (st.size > MAX_EDITABLE_BYTES) throw new Error(`${rel} is too large to edit (${st.size} bytes)`);
  // `abs` has no symbolic link in it; O_NOFOLLOW makes a link swapped in since then fail.
  const flags = process.platform === 'win32' ? fsc.O_RDONLY : fsc.O_RDONLY | fsc.O_NOFOLLOW;
  const fh = await open(abs, flags);
  let bytes: Uint8Array;
  let after: { mtimeMs: number; size: number };
  try {
    bytes = await fh.readFile();
    after = await fh.stat();
  } finally {
    await fh.close();
  }
  const { text, format } = decodeText(bytes);
  let roundTrips: boolean;
  try {
    roundTrips = bytesEqual(encodeText(text, format), bytes);
  } catch {
    roundTrips = false;
  }
  return { path: normalizeFileId(rel), text, format, stamp: stampOf(after), roundTrips };
}

/** Larger files are not handed to the window as bytes (`readProjectBytes`). */
export const MAX_BYTES_READ = 16 * 1024 * 1024;

/** A project file's bytes as they are on disk (the session is given them under a new name). */
export async function readProjectBytes(rootReal: string, rel: string): Promise<Uint8Array> {
  const abs = await resolveInside(rootReal, rel);
  const st = await stat(abs);
  if (!st.isFile()) throw new PathRefused('invalid', rel, 'not a regular file');
  if (st.size > MAX_BYTES_READ) throw new Error(`${rel} is too large (${st.size} bytes)`);
  return new Uint8Array(await readFile(abs));
}

/**
 * Save editor text ('\n' line ends) to a project file, atomically, in `format` (null: a new
 * file, UTF-8 with LF). `expect`: the stamp the buffer was read or last saved with; a file
 * changed on disk since is not overwritten. null: the file must not exist.
 */
export async function writeProjectFile(
  rootReal: string,
  rel: string,
  text: string,
  format: TextFormat | null,
  expect: FileStamp | null,
): Promise<WriteResult> {
  let abs: string;
  try {
    abs = await resolveInside(rootReal, rel, { allowMissing: true });
  } catch (err) {
    if (err instanceof PathRefused) return { ok: false, reason: 'refused', message: err.message };
    throw err;
  }
  let bytes: Uint8Array;
  try {
    bytes = encodeText(text, format ?? NEW_FILE_FORMAT);
  } catch (err) {
    if (err instanceof UnencodableError) return { ok: false, reason: 'unencodable', message: err.message };
    throw err;
  }
  try {
    const existing = await stat(abs).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (existing && !existing.isFile()) return { ok: false, reason: 'refused', message: `${rel} is not a regular file` };
    if (expect === null && existing) {
      return { ok: false, reason: 'conflict', message: `${rel} already exists` };
    }
    if (expect !== null) {
      if (!existing) return { ok: false, reason: 'conflict', message: `${rel} was deleted on disk` };
      if (existing.mtimeMs !== expect.mtimeMs || existing.size !== expect.size) {
        return { ok: false, reason: 'conflict', message: `${rel} was changed on disk` };
      }
    }
    await mkdir(path.dirname(abs), { recursive: true });
    await atomicWrite(abs, bytes, existing ? existing.mode & 0o7777 : undefined);
    const st = await stat(abs);
    return { ok: true, stamp: stampOf(st) };
  } catch (err) {
    return { ok: false, reason: 'io', message: (err as Error).message };
  }
}

const KINDS: Array<[RegExp, FileKind]> = [
  [/\.(tex|ltx|sty|cls|dtx|ins|def|cfg|clo|fd|bbx|cbx|lbx|tikz|ldf)$/i, 'tex'],
  [/\.(bib|bst)$/i, 'bib'],
  // MetaPost, Metafont and PostScript are edited and drawn (docs/21)
  [/\.(toml|txt|md|markdown|json|yaml|yml|ist|mp|mf|ps|eps|epsf|epsi|lua|csv|dat|bbl)$|^\.?(latexmkrc|editorconfig)$/i, 'text'],
  [/\.(png|jpe?g|gif|svg|webp)$/i, 'image'],
  [/\.pdf$/i, 'pdf'],
];

export function kindOf(name: string): FileKind {
  for (const [re, kind] of KINDS) if (re.test(name)) return kind;
  return 'other';
}

const SKIP_DIRS = new Set(['node_modules', '__pycache__']);

/** A symbolic link in the project that leads out of it: watched too (watch.ts). */
export interface ProjectLink {
  /** The link's project-relative path. */
  rel: FileId;
  /** Its target, real path. */
  target: string;
  dir: boolean;
}

/**
 * The project's files for the side bar: breadth-first, at most `limit` entries and `maxDepth`
 * levels. Dot directories are skipped. Symbolic links follow the link policy (paths.ts): with
 * `follow` (the default) a link is listed wherever it leads and a linked folder is entered,
 * once (a folder already entered, or one that contains a folder entered, is not entered again:
 * no cycles); with `confine` only links that resolve inside the project are listed and linked
 * folders are not entered.
 */
export async function listProjectFiles(rootReal: string, limit = 5000, maxDepth = 8): Promise<FileEntry[]> {
  return (await walkProject(rootReal, limit, maxDepth)).files;
}

/** The side bar's listing: the files as `listProjectFiles` gives them, and every folder entered (empty ones too). */
export async function listProject(rootReal: string, limit = 5000, maxDepth = 8): Promise<ProjectListing> {
  const { files, folders } = await walkProject(rootReal, limit, maxDepth);
  return { files, folders };
}

/** The links in the project that lead out of it (none when links are confined). */
export async function projectLinks(rootReal: string): Promise<ProjectLink[]> {
  return (await walkProject(rootReal, 5000, 8)).links;
}

async function walkProject(rootReal: string, limit: number, maxDepth: number): Promise<{ files: FileEntry[]; folders: FileId[]; links: ProjectLink[] }> {
  const follow = linkPolicy() === 'follow';
  const out: FileEntry[] = [];
  const folders: FileId[] = [];
  const links: ProjectLink[] = [];
  // Real folders entered so far: a link into one of them, or to a folder holding one, is a cycle.
  const entered: string[] = [rootReal];
  // `dir` is the path through the links, `real` the folder's real one.
  const queue: Array<{ dir: string; real: string; depth: number; via?: FileId }> = [{ dir: rootReal, real: rootReal, depth: 0 }];
  while (queue.length > 0 && out.length < limit) {
    const { dir, real, depth, via } = queue.shift()!;
    if (depth > 0) folders.push(toFileId(rootReal, dir));
    let names: string[];
    try {
      names = (await readdir(dir)).sort((a, b) => a.localeCompare(b));
    } catch {
      continue;
    }
    for (const name of names) {
      if (out.length >= limit) break;
      const abs = path.join(dir, name);
      let st = await lstat(abs).catch(() => null);
      if (!st) continue;
      let link = false;
      let target: string | null = null;
      if (st.isSymbolicLink()) {
        link = true;
        target = await resolveInside(rootReal, toFileId(rootReal, abs)).catch(() => null);
        if (!target) continue;
        st = await stat(target).catch(() => null);
        if (!st) continue;
        if (st.isDirectory()) {
          if (!follow || name.startsWith('.') || depth + 1 > maxDepth) continue;
          if (entered.some((e) => isWithin(e, target!) || isWithin(target!, e))) continue;
          entered.push(target);
          const rel = toFileId(rootReal, abs);
          if (!isWithin(rootReal, target)) links.push({ rel, target, dir: true });
          queue.push({ dir: abs, real: target, depth: depth + 1, via: rel });
          continue;
        }
        if (st.isFile() && !isWithin(rootReal, target)) links.push({ rel: toFileId(rootReal, abs), target, dir: false });
      }
      if (st.isDirectory()) {
        if (name.startsWith('.') || SKIP_DIRS.has(name) || depth + 1 > maxDepth) continue;
        queue.push({ dir: abs, real: path.join(real, name), depth: depth + 1, ...(via ? { via } : {}) });
      } else if (st.isFile()) {
        if (name.endsWith('.tf-save') || name === '.DS_Store') continue;
        // where the file really is: behind a link of its own, or in the folder's real place
        const at = target ?? path.join(real, name);
        // a link to a hidden file of the project (.git/config, .env) counts as one out of it
        const outside = !isWithin(rootReal, at) ? kindOf(path.basename(at)) : (link || via) && path.relative(rootReal, at).split(path.sep).some((p) => p.startsWith('.')) ? 'other' : null;
        out.push({
          path: toFileId(rootReal, abs),
          size: st.size,
          kind: kindOf(name),
          ...(link ? { link: true as const } : {}),
          ...(via ? { via } : {}),
          ...(outside ? { outside } : {}),
        });
      }
    }
  }
  return { files: out, folders, links };
}

/** Read the start of a project file as text (for finding the main file). */
export async function readHead(rootReal: string, rel: string, maxBytes: number): Promise<string | null> {
  try {
    const abs = await resolveInside(rootReal, rel);
    const fh = await open(abs, 'r');
    try {
      const buf = new Uint8Array(maxBytes);
      const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
      return decodeText(buf.subarray(0, bytesRead)).text;
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

export async function readWhole(rootReal: string, rel: string): Promise<string | null> {
  try {
    return decodeText(await readFile(await resolveInside(rootReal, rel))).text;
  } catch {
    return null;
  }
}
