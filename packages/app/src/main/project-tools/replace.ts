/**
 * Replace in a project file that is not open in the editor (Find in Project): main reads the
 * file, replaces the matches the user saw (each must still be there), and writes it atomically,
 * in its own encoding and line endings. Only a file whose real path is inside the project is
 * written: a symbolic link that leads out is refused whatever the link policy (docs/11 §3: the
 * app never writes outside the project), except, when the caller passes `linked` (the user's
 * `bib.treatLinkedAsProject`), a `.bib` link in the project to a `.bib` file outside it, judged by
 * linked-bib.ts from real paths at the moment of each write. The bytes before are kept, for one
 * Undo per file.
 */

import { constants as fsc } from 'node:fs';
import { open, stat } from 'node:fs/promises';

import { applyEdits, replacementEdits, type ReplaceRequest } from '../../shared/project-search.ts';
import type { ReplaceReply, UndoReplaceReply } from '../../shared/project-tools-api.ts';
import { bytesEqual, decodeText, encodeText, UnencodableError } from '../../shared/text-format.ts';
import { atomicWrite, MAX_EDITABLE_BYTES, normalizeFileId, stampOf } from '../files.ts';
import { PathRefused, resolveInside } from '../paths.ts';

export interface ReplaceDone {
  path: string;
  before: Uint8Array;
  after: { mtimeMs: number; size: number };
  mode: number;
}

async function readExact(abs: string): Promise<{ bytes: Uint8Array; stamp: { mtimeMs: number; size: number }; mode: number }> {
  const flags = process.platform === 'win32' ? fsc.O_RDONLY : fsc.O_RDONLY | fsc.O_NOFOLLOW;
  const fh = await open(abs, flags);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new PathRefused('invalid', abs, 'not a regular file');
    if (st.size > MAX_EDITABLE_BYTES) throw new Error('the file is too large');
    const bytes = await fh.readFile();
    return { bytes, stamp: stampOf(st), mode: st.mode & 0o7777 };
  } finally {
    await fh.close();
  }
}

/** A project path's real path for writing: inside the project, or a linked `.bib` file that `linked` allows. */
export type LinkedBib = (rel: string) => Promise<string | null>;

async function writable(root: string, rel: string, linked: LinkedBib | undefined): Promise<string> {
  try {
    return await resolveInside(root, rel, { links: 'confine' });
  } catch (err) {
    if (linked && err instanceof PathRefused && err.reason === 'symlink') {
      const real = await linked(rel);
      if (real !== null) return real;
    }
    throw err;
  }
}

/** Replace in a closed file. `done` receives what to keep for Undo. */
export async function replaceInFile(root: string, req: ReplaceRequest, done: (d: ReplaceDone) => void, linked?: LinkedBib): Promise<ReplaceReply> {
  const rel = normalizeFileId(req.path);
  let abs: string;
  try {
    abs = await writable(root, rel, linked);
  } catch (err) {
    if (err instanceof PathRefused) {
      return { path: rel, ok: false, reason: err.reason === 'symlink' ? 'outside' : 'refused', message: err.reason === 'symlink' ? `${rel} leads outside the project: it is not changed` : err.message };
    }
    return { path: rel, ok: false, reason: 'io', message: (err as Error).message };
  }
  let read: Awaited<ReturnType<typeof readExact>>;
  try {
    read = await readExact(abs);
  } catch (err) {
    return { path: rel, ok: false, reason: 'io', message: (err as Error).message };
  }
  const { text, format } = decodeText(read.bytes);
  if (format.mixedEol) return { path: rel, ok: false, reason: 'mixed-eol', message: `${rel} has mixed line endings; open it to replace there` };
  let roundTrips = false;
  try {
    roundTrips = bytesEqual(encodeText(text, format), read.bytes);
  } catch {
    roundTrips = false;
  }
  if (!roundTrips) return { path: rel, ok: false, reason: 'refused', message: `${rel} would not be written back byte for byte; open it to replace there` };
  const edits = replacementEdits(text, req.options, req.replace, req.only);
  if ('error' in edits) return { path: rel, ok: false, reason: 'refused', message: edits.error };
  if (edits.edits.length === 0) return { path: rel, ok: false, reason: edits.missed > 0 ? 'changed' : 'nothing', message: edits.missed > 0 ? `${rel} changed since the search` : `nothing to replace in ${rel}` };
  let bytes: Uint8Array;
  try {
    bytes = encodeText(applyEdits(text, edits.edits), format);
  } catch (err) {
    if (err instanceof UnencodableError) return { path: rel, ok: false, reason: 'unencodable', message: `${rel}: ${err.message}` };
    throw err;
  }
  try {
    // unchanged since it was read (another program, a save from the editor)?
    const now = await stat(abs);
    if (now.mtimeMs !== read.stamp.mtimeMs || now.size !== read.stamp.size) return { path: rel, ok: false, reason: 'changed', message: `${rel} changed on disk; search again` };
    await atomicWrite(abs, bytes, read.mode);
    const after = stampOf(await stat(abs));
    done({ path: rel, before: read.bytes, after, mode: read.mode });
    return { path: rel, ok: true, count: edits.edits.length, missed: edits.missed, stamp: after, bytes };
  } catch (err) {
    return { path: rel, ok: false, reason: 'io', message: (err as Error).message };
  }
}

/** Put a closed file back as it was before the last replace, if nothing changed it since. */
export async function undoReplace(root: string, d: ReplaceDone, linked?: LinkedBib): Promise<UndoReplaceReply> {
  let abs: string;
  try {
    abs = await writable(root, d.path, linked);
  } catch (err) {
    return { path: d.path, ok: false, message: (err as Error).message };
  }
  try {
    const now = await stat(abs);
    if (now.mtimeMs !== d.after.mtimeMs || now.size !== d.after.size) return { path: d.path, ok: false, message: `${d.path} changed since the replace; not undone` };
    await atomicWrite(abs, d.before, d.mode);
    return { path: d.path, ok: true, stamp: stampOf(await stat(abs)), bytes: d.before };
  } catch (err) {
    return { path: d.path, ok: false, message: (err as Error).message };
  }
}
