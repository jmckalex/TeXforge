/**
 * The pages a project's last session settled on, kept in TeXforge's own data folder
 * (`<userData>/last-pages/`, one file per project, named by a hash of its folder) so that a
 * project opened again shows them at once while it is typeset from the beginning
 * (renderer/last-pages.ts). Nothing in the project is written for it.
 *
 * A file holds the session's messages for those pages (an `invalidated` with the page count, the
 * shared objects, the pages: what the preview needs to draw them, nothing else), with what they
 * were typeset as (main file, engine, build settings), which the window compares before showing
 * them. Its layout: a first line naming the format, the length of a JSON header (4 bytes, big
 * endian), the header (the messages with each byte array replaced by its place among the bytes
 * that follow, and the SHA-256 of those bytes), then the bytes. A file that does not read back
 * exactly (cut short, changed, another format) is damaged: it is removed and nothing is shown.
 *
 * Bounded: a project's pages are kept only up to LAST_PAGES_LIMITS.fileBytes (larger, nothing
 * is kept for it), and the folder holds at most LAST_PAGES_LIMITS.totalBytes, the files written
 * least recently removed first.
 */

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { DocumentEngine as EngineName, SessionMessage } from '@texforge/protocol';
import { projectKey } from '@texforge/texdist';

import type { LastPages, LastPagesDocument } from '../shared/project-tools-api.ts';

export const LAST_PAGES_DIR = 'last-pages';
export const LAST_PAGES_LIMITS = { fileBytes: 64 * 1024 * 1024, totalBytes: 256 * 1024 * 1024, messages: 200_000 } as const;

const MAGIC = Buffer.from('TeXforge last pages 1\n', 'utf8');
const ENGINES: ReadonlySet<string> = new Set<EngineName>(['pdflatex', 'lualatex', 'xelatex', 'latex', 'pdftex', 'luatex', 'xetex', 'context']);

// ---------------------------------------------------------------- checking

const whole = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= Number.MAX_SAFE_INTEGER;
const bytes = (v: unknown): v is Uint8Array => v instanceof Uint8Array;
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array);

function pdfObject(v: unknown): boolean {
  return object(v) && whole(v['num']) && bytes(v['bytes']);
}

function pageOutput(v: unknown): boolean {
  if (!object(v)) return false;
  switch (v['kind']) {
    case 'pdf-objects':
      return whole(v['page']) && whole(v['parent']) && Array.isArray(v['own']) && v['own'].every(pdfObject) && Array.isArray(v['needs']) && v['needs'].every((n) => whole(n)) && typeof v['inherited'] === 'string';
    case 'pdf-file':
      return bytes(v['bytes']) && whole(v['pageInFile']);
    case 'svg':
      return bytes(v['svg']);
    default:
      return false;
  }
}

/** One of the messages a file may hold, in the shape the preview expects. */
function lastPagesMessage(m: unknown): boolean {
  if (!object(m) || !whole(m['epoch'])) return false;
  switch (m['type']) {
    case 'invalidated':
      return whole(m['from']) && (m['total'] === undefined || whole(m['total']));
    case 'resources':
      return Array.isArray(m['objects']) && m['objects'].every(pdfObject);
    case 'page': {
      const box = m['box'];
      const versions = m['versions'];
      return (
        whole(m['index']) &&
        typeof m['label'] === 'string' &&
        m['label'].length <= 256 &&
        Array.isArray(box) &&
        box.length === 4 &&
        box.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
        object(versions) &&
        Object.values(versions).every((n) => whole(n)) &&
        (m['provisional'] === undefined || m['provisional'] === true) &&
        pageOutput(m['output'])
      );
    }
    default:
      return false;
  }
}

function lastPagesDocument(v: unknown): v is LastPagesDocument {
  return object(v) && typeof v['main'] === 'string' && v['main'].length > 0 && v['main'].length <= 4096 && typeof v['engine'] === 'string' && ENGINES.has(v['engine']) && object(v['build']);
}

/** Pages as the window sent them, or as a file had them: the right messages, in the right shape; null otherwise. */
export function checkLastPages(raw: unknown): LastPages | null {
  if (!object(raw) || !lastPagesDocument(raw['doc']) || !Array.isArray(raw['messages'])) return null;
  const messages = raw['messages'];
  if (messages.length === 0 || messages.length > LAST_PAGES_LIMITS.messages || !messages.every(lastPagesMessage)) return null;
  if (!messages.some((m) => (m as { type: string }).type === 'page')) return null;
  const doc = raw['doc'];
  return { doc: { main: doc.main, engine: doc.engine, build: JSON.parse(JSON.stringify(doc.build)) as LastPagesDocument['build'] }, messages: messages as SessionMessage[] };
}

// ---------------------------------------------------------------- the file's layout

interface Header {
  root: string;
  doc: LastPagesDocument;
  written: number;
  /** The length and SHA-256 of the bytes after the header. */
  size: number;
  sha256: string;
  messages: unknown[];
}

/** The file for `pages` of the project at `root` (its key, `projectKey`), or null past `limit` bytes. */
export function encodeLastPages(root: string, pages: LastPages, limit: number = LAST_PAGES_LIMITS.fileBytes): Buffer | null {
  const blobs: Uint8Array[] = [];
  let size = 0;
  let over = false;
  // (the holder's own value: a Buffer would come to the replacer already turned into JSON)
  const json = JSON.stringify(pages.messages, function (this: Record<string, unknown>, key: string, value: unknown) {
    const raw = this[key];
    if (!(raw instanceof Uint8Array)) return value;
    const at = size;
    blobs.push(raw);
    size += raw.byteLength;
    if (size > limit) over = true;
    return { $b: [at, raw.byteLength] };
  });
  if (over) return null;
  const hash = createHash('sha256');
  for (const b of blobs) hash.update(b);
  const header: Omit<Header, 'messages'> = { root, doc: pages.doc, written: Date.now(), size, sha256: hash.digest('hex') };
  const head = Buffer.from(`${JSON.stringify(header).slice(0, -1)},"messages":${json}}`, 'utf8');
  if (MAGIC.length + 4 + head.length + size > limit) return null;
  const length = Buffer.alloc(4);
  length.writeUInt32BE(head.length, 0);
  return Buffer.concat([MAGIC, length, head, ...blobs.map((b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength))]);
}

/** The pages in a file, if it reads back exactly and is for the project at `root`; null otherwise. */
export function decodeLastPages(file: Uint8Array, root: string): LastPages | null {
  try {
    const buf = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
    if (buf.length < MAGIC.length + 4 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) return null;
    const headLength = buf.readUInt32BE(MAGIC.length);
    const start = MAGIC.length + 4 + headLength;
    if (start > buf.length) return null;
    const header = JSON.parse(buf.subarray(MAGIC.length + 4, start).toString('utf8')) as Partial<Header>;
    if (header.root !== root || !whole(header.size) || typeof header.sha256 !== 'string' || !Array.isArray(header.messages)) return null;
    const body = buf.subarray(start);
    if (body.length !== header.size) return null;
    if (createHash('sha256').update(body).digest('hex') !== header.sha256) return null;
    // each byte array its own copy: a view of the whole file would carry all of it wherever it is sent
    const revive = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(revive);
      if (!object(v)) return v;
      const at = v['$b'];
      if (Array.isArray(at) && Object.keys(v).length === 1) {
        const [off, len] = at as [unknown, unknown];
        if (!whole(off) || !whole(len) || off + len > body.length) throw new Error('bad byte range');
        return new Uint8Array(body.subarray(off, off + len));
      }
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = revive(x);
      return out;
    };
    return checkLastPages({ doc: header.doc, messages: revive(header.messages) });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the store

export class LastPagesStore {
  readonly dir: string;
  readonly #limits: { fileBytes: number; totalBytes: number };
  /** Writes in order, one at a time. */
  #queue: Promise<unknown> = Promise.resolve();
  #writing = 0;

  constructor(dataDir: string, limits: Partial<{ fileBytes: number; totalBytes: number }> = {}) {
    this.dir = path.join(dataDir, LAST_PAGES_DIR);
    this.#limits = { fileBytes: limits.fileBytes ?? LAST_PAGES_LIMITS.fileBytes, totalBytes: limits.totalBytes ?? LAST_PAGES_LIMITS.totalBytes };
  }

  /** The file kept for the project at `root`. */
  fileFor(root: string): string {
    return path.join(this.dir, `${createHash('sha256').update(projectKey(root)).digest('hex').slice(0, 24)}.pages`);
  }

  /** The pages kept for the project, or null: none, or a damaged file (which is removed). */
  async read(root: string): Promise<LastPages | null> {
    const file = this.fileFor(root);
    let data: Buffer;
    try {
      data = await readFile(file);
    } catch {
      return null;
    }
    const pages = data.length <= this.#limits.fileBytes ? decodeLastPages(data, projectKey(root)) : null;
    if (!pages) await rm(file, { force: true }).catch(() => undefined);
    return pages;
  }

  /**
   * Keep the pages for the project, in place of what was kept. Pages that are not pages are
   * ignored; too many bytes, and nothing is kept for the project. Then the folder is trimmed to
   * its bound. True if they were written.
   */
  write(root: string, raw: unknown): Promise<boolean> {
    this.#writing++;
    const run = this.#queue.then(async () => {
      const pages = checkLastPages(raw);
      if (!pages) return false;
      const file = this.fileFor(root);
      const data = encodeLastPages(projectKey(root), pages, this.#limits.fileBytes);
      if (!data) {
        await rm(file, { force: true }).catch(() => undefined);
        return false;
      }
      await mkdir(this.dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, data, { mode: 0o600 });
      await rename(tmp, file);
      await this.#trim(file);
      return true;
    });
    this.#queue = run.catch(() => undefined).finally(() => this.#writing--);
    return run;
  }

  /** Whether a write is waiting or under way. */
  get busy(): boolean {
    return this.#writing > 0;
  }

  /** When every write asked for so far is done. */
  idle(): Promise<void> {
    return this.#queue.then(() => undefined);
  }

  /** Remove what is kept for the project. */
  async remove(root: string): Promise<void> {
    await rm(this.fileFor(root), { force: true }).catch(() => undefined);
  }

  /** The folder within its bound: the files written least recently go first (never `keep`). */
  async #trim(keep: string): Promise<void> {
    const names = (await readdir(this.dir).catch(() => [] as string[])).filter((n) => n.endsWith('.pages'));
    const files = (
      await Promise.all(
        names.map(async (n) => {
          const p = path.join(this.dir, n);
          const st = await stat(p).catch(() => null);
          return st ? { p, size: st.size, at: st.mtimeMs } : null;
        }),
      )
    ).filter((f): f is { p: string; size: number; at: number } => f !== null);
    let total = files.reduce((n, f) => n + f.size, 0);
    for (const f of files.sort((a, b) => a.at - b.at)) {
      if (total <= this.#limits.totalBytes) break;
      if (f.p === keep) continue;
      await rm(f.p, { force: true }).catch(() => undefined);
      total -= f.size;
    }
  }
}
