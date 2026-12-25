/**
 * The side bar's file operations in main (docs/11 §5): Rename, Move to Trash, New Folder. Each
 * works on an entry of the project named by its FileId, and only in the project's own folders:
 * the folder the entry is in (or, for New Folder, the folder made in) must be inside the project
 * once symbolic links are resolved, whatever the link policy. A file reached through a linked
 * folder outside the project may be read and saved there, but is never renamed or trashed there.
 * The entry itself is not followed: a symbolic link is renamed, or trashed, as the link.
 *
 * No Electron here (the Trash is passed in), so that the checks can be tested on a folder.
 */

import { lstat, mkdir, realpath, rename, stat } from 'node:fs/promises';
import path from 'node:path';

import type { FileId } from '@texforge/protocol';
import type { FileStamp } from '../shared/api.ts';
import { checkName, untitledFolder } from '../shared/file-names.ts';
import { atomicWrite, readWhole, stampOf } from './files.ts';
import { checkRelative, isWithin, PathRefused, resolveInside } from './paths.ts';
import { moveProjectPaths, PROJECT_FILE } from './project-settings.ts';

/** An entry of the project, checked. */
export interface ProjectEntry {
  /** Its FileId, normalised ('a/./b' → 'a/b'). */
  rel: FileId;
  /** The real path of the folder it is in. */
  dir: string;
  /** That folder and its own name (the entry itself is not resolved). */
  abs: string;
  /** A folder (not a link to one). */
  folder: boolean;
}

/** A refusal to show the user as it is (a name taken, a name not valid). */
export class FileOpRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FileOpRefused';
  }
}

function partsOf(rel: unknown): string[] {
  const parts = checkRelative(rel);
  // FileIds from the listing have none; refused rather than judged.
  if (parts.includes('..')) throw new PathRefused('escapes', String(rel));
  return parts;
}

/** A folder of the project's own, by FileId ('' the project's top): its real path. */
export async function projectFolder(rootReal: string, rel: unknown): Promise<string> {
  if (rel === '') return rootReal;
  const parts = partsOf(rel);
  const real = await realpath(path.join(rootReal, ...parts)).catch(() => {
    throw new PathRefused('missing', String(rel));
  });
  if (!isWithin(rootReal, real)) throw new PathRefused('symlink', String(rel), 'a linked folder outside the project');
  if (!(await stat(real)).isDirectory()) throw new PathRefused('invalid', String(rel), 'not a folder');
  return real;
}

/** The entry `rel`: it exists, and the folder it is in is the project's own. */
export async function projectEntry(rootReal: string, rel: unknown): Promise<ProjectEntry> {
  const parts = partsOf(rel);
  const name = parts[parts.length - 1]!;
  const dir = await projectFolder(rootReal, parts.length > 1 ? parts.slice(0, -1).join('/') : '');
  const abs = path.join(dir, name);
  const st = await lstat(abs).catch(() => null);
  if (!st) throw new PathRefused('missing', String(rel));
  return { rel: parts.join('/'), dir, abs, folder: st.isDirectory() };
}

/**
 * Where the entry `rel` of the file list is, to show it in the Finder ('' the folder opened).
 * Nothing is changed, so it may lie in a linked folder that leads out of the project, where the
 * list enters those (paths.ts, the link policy). A link is itself the entry: what it points to
 * is not looked at.
 */
export async function shownEntry(rootReal: string, rel: unknown): Promise<string> {
  const parts = rel === '' ? [] : partsOf(rel);
  const dir = parts.length > 1 ? await resolveInside(rootReal, parts.slice(0, -1).join('/')) : rootReal;
  const abs = parts.length > 0 ? path.join(dir, parts[parts.length - 1]!) : rootReal;
  if (!(await lstat(abs).catch(() => null))) throw new PathRefused('missing', String(rel));
  return abs;
}

/** `name` and `other` name the same entry on a disk that ignores case and Unicode normalisation. */
function sameName(name: string, other: string): boolean {
  return name.normalize('NFC').toLowerCase() === other.normalize('NFC').toLowerCase();
}

/**
 * Rename the entry `rel` to `name`, in the same folder. Refused (`FileOpRefused`) for a name not
 * valid, or one taken by another entry; a change of case alone is allowed (the same entry on a
 * disk that ignores case). Returns the entry as it was and its new FileId. `before` is called
 * just before the rename itself, once everything is checked.
 */
export async function renameEntry(
  rootReal: string,
  rel: unknown,
  rawName: unknown,
  options: { platform?: string; before?: (from: FileId, to: FileId) => void } = {},
): Promise<{ entry: ProjectEntry; to: FileId }> {
  const entry = await projectEntry(rootReal, rel);
  const check = checkName(typeof rawName === 'string' ? rawName : '', { folder: entry.folder, platform: options.platform ?? process.platform });
  if (!check.ok) throw new FileOpRefused(check.message);
  const name = check.name;
  const slash = entry.rel.lastIndexOf('/');
  const to = slash < 0 ? name : `${entry.rel.slice(0, slash + 1)}${name}`;
  const old = path.basename(entry.abs);
  if (name === old) return { entry, to };
  const target = path.join(entry.dir, name);
  const there = await lstat(target).catch(() => null);
  if (there) {
    const self = await lstat(entry.abs);
    if (!(there.ino === self.ino && there.dev === self.dev && sameName(name, old))) throw new FileOpRefused(`The name “${name}” is already taken.`);
  }
  options.before?.(entry.rel, to);
  await rename(entry.abs, target);
  return { entry, to };
}

/**
 * `.texforge.toml` after the entry `from` was renamed `to`: its `[project] main` and its
 * `[engines]` keys that name the entry, or a document inside it, name it where it is now
 * (project-settings.ts `moveProjectPaths`: each changed where it stands, comments and the rest of
 * the file kept). The file is written whole and atomically, or not at all. Its new stamp, or null
 * when nothing in it names the entry or the project has no such file. Throws with the file as it
 * was when it cannot be changed safely (`TomlEditRefused`) or written.
 */
export async function followRenameInProjectFile(rootReal: string, from: FileId, to: FileId): Promise<FileStamp | null> {
  const text = await readWhole(rootReal, PROJECT_FILE);
  const moved = text === null ? null : moveProjectPaths(text, from, to);
  if (moved === null) return null;
  const abs = await resolveInside(rootReal, PROJECT_FILE);
  await atomicWrite(abs, new TextEncoder().encode(moved));
  return stampOf(await stat(abs));
}

/** Move the entry `rel` to the Trash, with `trash` (Electron's `shell.trashItem`, or a test's). */
export async function trashEntry(rootReal: string, rel: unknown, trash: (abs: string) => Promise<void>): Promise<ProjectEntry> {
  const entry = await projectEntry(rootReal, rel);
  await trash(entry.abs);
  return entry;
}

/** Make `untitled folder` (or the first of `untitled folder 2`, … not taken) in a folder of the project. Its FileId. */
export async function makeFolder(rootReal: string, parent: unknown): Promise<FileId> {
  const dir = await projectFolder(rootReal, parent);
  const prefix = parent === '' ? '' : `${partsOf(parent).join('/')}/`;
  for (let n = 1; n < 1000; n++) {
    const name = untitledFolder(n);
    try {
      await mkdir(path.join(dir, name));
      return prefix + name;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
  throw new FileOpRefused('There are too many untitled folders here.');
}

/**
 * The Trash of a headless run (the tests): entries are moved into `dir` (in the run's own user
 * data), never into the user's Trash.
 */
export function folderTrash(dir: string): (abs: string) => Promise<void> {
  let n = 0;
  return async (abs) => {
    await mkdir(dir, { recursive: true });
    await rename(abs, path.join(dir, `${Date.now()}-${++n}-${path.basename(abs)}`));
  };
}
