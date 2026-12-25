/**
 * File → Save As… (docs/11 §5): the text of the tab on screen written to a file the user names
 * in main's own save panel. The window sends the text, its format and which file the tab has;
 * that file only says where the panel starts, and nothing the window sends is ever a path that is
 * written. The panel asks before replacing a file (each platform's own question).
 *
 * The file is written atomically, as Save writes (files.ts `atomicWrite`; through a symbolic link
 * to the file it names), and the tab's own file is left as it is on disk. The answer says where
 * the new file is: in the window's project (the window follows it: renderer/shell.ts
 * `#saveAs`), or outside it (windows.ts opens it as File → Open File… opens a file).
 *
 * Refused, with nothing written: a file open in another tab of the window (its tab would be
 * overwritten under it: close it first, or choose another name), a folder, a broken link, and
 * for a read-only tab of the TeX installation the installation's file itself. The tab's own file
 * chosen again is `same`: the window saves it as File → Save does (with its check for a change on
 * disk).
 */

import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import type { FileId } from '@texforge/protocol';
import type { FileStamp, SaveAsRequest, SaveAsResult } from '../shared/api.ts';
import { encodeText, NEW_FILE_FORMAT, UnencodableError, type TextFormat } from '../shared/text-format.ts';
import { atomicWrite, MAX_EDITABLE_BYTES, normalizeFileId, stampOf } from './files.ts';
import { isWithin, linkPolicy, PathRefused, resolveInside, toFileId } from './paths.ts';

/** What the panel is given (Electron's `SaveDialogOptions`, the part used here). */
export interface SaveAsPanel {
  title: string;
  buttonLabel: string;
  defaultPath: string;
  properties: Array<'createDirectory' | 'showOverwriteConfirmation'>;
}

export interface SaveAsHost {
  /** The window's project folder, real (paths.ts `resolveRoot`). */
  root: string;
  /** Main's save panel (prompt.ts `pickSave`, the test seam when headless): the path chosen, or null. */
  pick(panel: SaveAsPanel): Promise<string | null>;
  /** A project file was written by the app with this stamp (watch.ts `ownWrite`). */
  ownWrite(file: FileId, stamp: FileStamp): void;
}

/** How many open tabs the window may name; more are left out (they only refuse). */
const MAX_OPEN = 1000;

const ENCODINGS: readonly string[] = ['utf-8', 'utf-16le', 'utf-16be', 'latin1'];
const EOLS: readonly string[] = ['\n', '\r\n', '\r'];

function textFormatOf(v: unknown): TextFormat | null {
  if (typeof v !== 'object' || v === null) return null;
  const f = v as Record<string, unknown>;
  if (!ENCODINGS.includes(f.encoding as string) || typeof f.bom !== 'boolean' || !EOLS.includes(f.eol as string) || typeof f.mixedEol !== 'boolean') return null;
  return { encoding: f.encoding as TextFormat['encoding'], bom: f.bom, eol: f.eol as TextFormat['eol'], mixedEol: f.mixedEol };
}

/** A file name for the panel to suggest: the last part, no control characters, at most 200 characters. */
function suggestedName(raw: string): string {
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, '').split(/[\\/]/).pop()!.trim().slice(0, 200);
  return name === '' || name === '.' || name === '..' ? 'untitled.tex' : name;
}

/** The request in `raw`, if it has the shape of one (main checks everything the window sends). */
export function saveAsRequestOf(raw: unknown): SaveAsRequest | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.file !== null && typeof r.file !== 'string') return null;
  if (r.key !== null && typeof r.key !== 'string') return null;
  // a project file, or a read-only tab: one of the two
  if ((r.file === null) === (r.key === null)) return null;
  if (typeof r.key === 'string' && (!path.isAbsolute(r.key) || r.key.length > 4096)) return null;
  if (typeof r.name !== 'string' || typeof r.text !== 'string' || r.text.length > MAX_EDITABLE_BYTES) return null;
  const format = r.format === null ? null : textFormatOf(r.format);
  if (r.format !== null && format === null) return null;
  if (!Array.isArray(r.open)) return null;
  const open = r.open.filter((o): o is string => typeof o === 'string' && o.length <= 4096).slice(0, MAX_OPEN).map(normalizeFileId);
  return {
    file: typeof r.file === 'string' ? normalizeFileId(r.file) : null,
    key: typeof r.key === 'string' ? r.key : null,
    name: suggestedName(r.name),
    text: r.text,
    format,
    open,
  };
}

class Refused extends Error {}

/** Where the chosen path writes: the name as it stands in its folder (`at`), and the file written (`writeAt`, a link's file). */
async function targetOf(chosen: string): Promise<{ at: string; writeAt: string; link: boolean; mode?: number }> {
  const name = path.basename(chosen);
  let dir: string;
  try {
    dir = await realpath(path.dirname(chosen));
  } catch {
    throw new Refused(`The folder ${path.dirname(chosen)} is not there.`);
  }
  const at = path.join(dir, name);
  const entry = await lstat(at).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (!entry) return { at, writeAt: at, link: false };
  let real: string;
  try {
    real = await realpath(at);
  } catch {
    throw new Refused(`${name} is a symbolic link to nothing.`);
  }
  const st = await stat(real);
  if (!st.isFile()) throw new Refused(`${name} is not a file.`);
  // a file there: its name as the disk has it (a case-insensitive disk may have it otherwise)
  return entry.isSymbolicLink() ? { at, writeAt: real, link: true, mode: st.mode & 0o7777 } : { at: real, writeAt: real, link: false, mode: st.mode & 0o7777 };
}

/**
 * Ask where, write there, and say where. Never writes before the panel's answer, and only to it.
 */
export async function saveAs(host: SaveAsHost, raw: unknown): Promise<SaveAsResult> {
  const refused = (message: string): SaveAsResult => ({ ok: false, reason: 'refused', message });
  const req = saveAsRequestOf(raw);
  if (!req) return refused('The request was not understood.');
  const root = host.root;

  // the panel starts beside the tab's file, with its name; a read-only tab's in the project's folder
  let source: string | null = null;
  let defaultPath: string;
  if (req.file !== null) {
    try {
      source = await resolveInside(root, req.file, { allowMissing: true });
    } catch (err) {
      if (err instanceof PathRefused) return refused(`${req.file} is not a file of the project.`);
      throw err;
    }
    defaultPath = path.join(root, ...req.file.split('/'));
  } else {
    source = await realpath(req.key!).catch(() => req.key);
    defaultPath = path.join(root, req.name);
  }

  const chosen = await host.pick({ title: 'Save As', buttonLabel: 'Save', defaultPath, properties: ['createDirectory', 'showOverwriteConfirmation'] });
  if (!chosen) return { ok: false, reason: 'cancelled' };
  if (!path.isAbsolute(chosen)) return refused('The panel gave no absolute path.');

  let target: Awaited<ReturnType<typeof targetOf>>;
  try {
    target = await targetOf(path.resolve(chosen));
  } catch (err) {
    return err instanceof Refused ? refused(err.message) : { ok: false, reason: 'io', message: (err as Error).message };
  }
  if (source !== null && target.writeAt === source) {
    if (req.file !== null) return { ok: false, reason: 'same' };
    return refused(`That is the TeX installation’s own ${req.name}: choose another place for the copy.`);
  }
  const inside = isWithin(root, target.at);
  const rel = inside ? toFileId(root, target.at) : null;
  if (rel !== null && req.open.includes(rel)) {
    return { ok: false, reason: 'open', message: `${rel} is open in another tab: close it first, or choose another name.` };
  }
  // projects that keep to their folder (outsideFiles "ask") do not follow a link out of it
  if (rel !== null && target.link && linkPolicy() === 'confine' && !isWithin(root, target.writeAt)) {
    return refused(`${rel} is a symbolic link that leads outside the project.`);
  }

  let bytes: Uint8Array;
  try {
    bytes = encodeText(req.text, req.format ?? NEW_FILE_FORMAT);
  } catch (err) {
    if (err instanceof UnencodableError) return { ok: false, reason: 'unencodable', message: err.message };
    throw err;
  }
  let stamp: FileStamp;
  try {
    await atomicWrite(target.writeAt, bytes, target.mode);
    stamp = stampOf(await stat(target.writeAt));
  } catch (err) {
    return { ok: false, reason: 'io', message: (err as Error).message };
  }
  if (rel !== null) {
    // not a change made by another program
    host.ownWrite(rel, stamp);
    return { ok: true, where: 'project', path: rel, stamp };
  }
  return { ok: true, where: 'outside', path: target.at };
}
