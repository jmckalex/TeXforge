/**
 * Edit → Rename Label or Citation Key…, main's part (shared/rename-api.ts): the bibliographies a
 * document names outside the project folder, read for the window's preview, and a citation key
 * renamed in one of them.
 *
 * That write is the one TeXforge makes outside the project (docs/11 §3), and it is held tight:
 * - the file is found again from the name the document gives, as citation completion finds it
 *   (bib-service.ts `resolve`: a `.bib` file by its path and its real path, under the outside-read
 *   rule), never taken from the window; it must be the file the window was given, and outside the
 *   project (a file inside is changed as Find in Project changes files);
 * - only a citation key is written, only where the file has that key (an entry's key, `ids`,
 *   `crossref` and the other fields naming entries, a citation in a field: key-sites.ts), and the
 *   new key must be a valid one;
 * - the file must not have changed since the window read it; it is written atomically in its own
 *   encoding and line endings (a file with mixed line endings is refused);
 * - main asks first, in its own dialog naming the file (`confirm`), whatever the window said;
 * - the bytes before are kept for one Undo, which writes them back only if nothing changed since.
 * No Electron here; main/rename.ts joins it to the windows.
 */

import { constants as fsc } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';

import { bibKeySites, keyProblem } from '@texforge/editor/key-sites';

import { RENAME_BIB_MAX_BYTES, type RenameBib, type RenameBibReply, type RenameBibWrite, type RenameUndoReply } from '../shared/rename-api.ts';
import { bytesEqual, decodeText, encodeText, UnencodableError } from '../shared/text-format.ts';
import type { BibContext, BibService } from './assist/bib-service.ts';
import { atomicWrite, stampOf } from './files.ts';
import { isWithin } from './paths.ts';

const MAX_NAMES = 64;
const MAX_PLACES = 10_000;

export interface RenameDone {
  path: string;
  before: Uint8Array;
  after: { mtimeMs: number; size: number };
  mode: number;
}

type Read = { bytes: Uint8Array; stamp: { mtimeMs: number; size: number }; mode: number };

async function readExact(abs: string): Promise<Read> {
  const flags = process.platform === 'win32' ? fsc.O_RDONLY : fsc.O_RDONLY | fsc.O_NOFOLLOW;
  const fh = await open(abs, flags);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Error('not a regular file');
    if (st.size > RENAME_BIB_MAX_BYTES) throw new Error(`larger than ${RENAME_BIB_MAX_BYTES / 1048576} MB`);
    return { bytes: await fh.readFile(), stamp: stampOf(st), mode: st.mode & 0o7777 };
  } finally {
    await fh.close();
  }
}

/** The text of a file read for a rename, or why it cannot be changed. */
function textOf(read: Read): { text: string; format: ReturnType<typeof decodeText>['format'] } | { problem: string } {
  const { text, format } = decodeText(read.bytes);
  if (format.mixedEol) return { problem: 'it has mixed line endings' };
  let same = false;
  try {
    same = bytesEqual(encodeText(text, format), read.bytes);
  } catch {
    same = false;
  }
  return same ? { text, format } : { problem: 'it would not be written back byte for byte' };
}

/**
 * The bibliographies `names` point to: inside the project, outside it with its text, or why not.
 * `linked` (only with the user's `bib.treatLinkedAsProject`): the project's links to `.bib` files
 * outside it, real path → project path (linked-bib.ts); a file one of them leads to is called
 * inside, under the link's path, and is changed through it as the project's files are.
 */
export async function renameBibliographies(ctx: BibContext, bibs: Pick<BibService, 'resolve'>, names: unknown, linked?: () => Promise<Map<string, string>>): Promise<RenameBib[]> {
  const list = Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string').slice(0, MAX_NAMES) : [];
  const out: RenameBib[] = [];
  const seen = new Set<string>();
  let links: Map<string, string> | null = null;
  for (const name of list) {
    const f = await bibs.resolve(ctx, name);
    if ('status' in f) {
      out.push({ name, status: f.status, path: f.path, message: f.message });
      continue;
    }
    if (seen.has(f.path)) continue;
    seen.add(f.path);
    if (isWithin(ctx.root, f.path)) {
      out.push({ name, status: 'inside', path: path.relative(ctx.root, f.path).split(path.sep).join('/') });
      continue;
    }
    if (linked) {
      links ??= await linked().catch(() => new Map<string, string>());
      const own = links.get(f.path);
      if (own !== undefined) {
        out.push({ name, status: 'inside', path: own });
        continue;
      }
    }
    try {
      const read = await readExact(f.path);
      const t = textOf(read);
      if ('problem' in t) out.push({ name, status: 'refused', path: f.path, message: `not changed: ${t.problem}` });
      else out.push({ name, status: 'outside', path: f.path, text: t.text, stamp: read.stamp });
    } catch (err) {
      out.push({ name, status: 'error', path: f.path, message: (err as Error).message });
    }
  }
  return out;
}

const stampLike = (v: unknown): v is { mtimeMs: number; size: number } => {
  const s = (v ?? {}) as Record<string, unknown>;
  return typeof s['mtimeMs'] === 'number' && Number.isFinite(s['mtimeMs']) && Number.isInteger(s['size']);
};

/** The request, checked for its shape; or why it is refused. */
function writeRequest(raw: unknown): RenameBibWrite | string {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (typeof r['name'] !== 'string' || r['name'].length === 0 || r['name'].length > 4096) return 'not a bibliography name';
  if (typeof r['path'] !== 'string' || !path.isAbsolute(r['path'])) return 'not a path';
  if (!stampLike(r['stamp'])) return 'no stamp';
  if (typeof r['from'] !== 'string' || r['from'] === '' || r['from'].length > 1000 || /[\n{}]/.test(r['from'])) return 'not a key';
  if (typeof r['to'] !== 'string') return 'not a key';
  const why = keyProblem('cite', r['to']);
  if (why) return why;
  if (!Array.isArray(r['places']) || r['places'].length === 0 || r['places'].length > MAX_PLACES) return 'no places';
  const places: Array<{ from: number; to: number }> = [];
  for (const p of r['places'] as unknown[]) {
    const pp = (p ?? {}) as Record<string, unknown>;
    if (!Number.isInteger(pp['from']) || !Number.isInteger(pp['to'])) return 'not a place';
    places.push({ from: pp['from'] as number, to: pp['to'] as number });
  }
  return { name: r['name'], path: r['path'], stamp: r['stamp'], from: r['from'], to: r['to'], places };
}

/**
 * Rename a citation key in a bibliography outside the project (the checks are this module's
 * comment's). `confirm` asks the user, naming the file; `done` keeps what Undo needs.
 */
export async function renameInBibliography(
  ctx: BibContext,
  bibs: Pick<BibService, 'resolve'>,
  raw: unknown,
  confirm: (o: { path: string; count: number; from: string; to: string }) => Promise<boolean>,
  done: (d: RenameDone) => void,
): Promise<RenameBibReply> {
  const req = writeRequest(raw);
  const shownPath = typeof (raw as { path?: unknown } | null)?.path === 'string' ? ((raw as { path: string }).path) : '';
  if (typeof req === 'string') return { ok: false, path: shownPath, reason: 'refused', message: req };
  const refuse = (message: string, reason: 'refused' | 'changed' | 'io' = 'refused'): RenameBibReply => ({ ok: false, path: req.path, reason, message });
  const f = await bibs.resolve(ctx, req.name);
  if ('status' in f) return refuse(f.message);
  if (f.path !== req.path) return refuse('the document names another file now');
  if (isWithin(ctx.root, f.path)) return refuse('the file is inside the project');
  let read: Read;
  try {
    read = await readExact(f.path);
  } catch (err) {
    return refuse((err as Error).message, 'io');
  }
  if (read.stamp.mtimeMs !== req.stamp.mtimeMs || read.stamp.size !== req.stamp.size) return refuse(`${path.basename(f.path)} changed since it was read; try again`, 'changed');
  const t = textOf(read);
  if ('problem' in t) return refuse(`not changed: ${t.problem}`);
  // every place must be one where the file has that key
  const keys = new Set(bibKeySites(t.text).filter((s) => s.kind === 'cite' && s.key === req.from).map((s) => `${s.from}:${s.to}`));
  const places = [...req.places].sort((a, b) => a.from - b.from);
  for (let i = 0; i < places.length; i++) {
    const p = places[i]!;
    if (!keys.has(`${p.from}:${p.to}`) || (i > 0 && places[i - 1]!.to > p.from)) return refuse(`${path.basename(f.path)} has no key “${req.from}” at one of the places; read it again`, 'changed');
  }
  let bytes: Uint8Array;
  try {
    let text = '';
    let at = 0;
    for (const p of places) {
      text += t.text.slice(at, p.from) + req.to;
      at = p.to;
    }
    bytes = encodeText(text + t.text.slice(at), t.format);
  } catch (err) {
    if (err instanceof UnencodableError) return refuse(err.message);
    throw err;
  }
  if (!(await confirm({ path: f.path, count: places.length, from: req.from, to: req.to }))) return { ok: false, path: f.path, reason: 'cancelled', message: 'not changed' };
  try {
    const now = await stat(f.path);
    if (now.mtimeMs !== read.stamp.mtimeMs || now.size !== read.stamp.size) return refuse(`${path.basename(f.path)} changed while you were asked; try again`, 'changed');
    await atomicWrite(f.path, bytes, read.mode);
    done({ path: f.path, before: read.bytes, after: stampOf(await stat(f.path)), mode: read.mode });
    return { ok: true, path: f.path, count: places.length };
  } catch (err) {
    return refuse((err as Error).message, 'io');
  }
}

/** Put a bibliography back as it was before the last rename, if nothing changed it since. */
export async function undoRenameInBibliography(d: RenameDone): Promise<RenameUndoReply> {
  try {
    const now = await stat(d.path);
    if (now.mtimeMs !== d.after.mtimeMs || now.size !== d.after.size) return { ok: false, path: d.path, message: `${path.basename(d.path)} changed since the rename; not undone` };
    await atomicWrite(d.path, d.before, d.mode);
    return { ok: true, path: d.path };
  } catch (err) {
    return { ok: false, path: d.path, message: (err as Error).message };
  }
}
