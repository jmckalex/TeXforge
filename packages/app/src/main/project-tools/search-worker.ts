/**
 * Find in Project's worker thread (main/project-tools/search.ts starts it): reads the project's
 * text files and matches them, off main's event loop, so that a large project or a costly
 * regular expression never holds up the windows. It reads only the files main lists (the
 * project's listing, which follows the user's link policy) and writes nothing.
 *
 * Bundled to out/project-search-worker.cjs.
 */

import { open, realpath } from 'node:fs/promises';
import { constants as fsc } from 'node:fs';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';

import {
  compileQuery, findMatches, looksBinary, outsideReferences, searchableName, SEARCH_LIMITS, type FileResult, type SearchOptions, type SearchResponse,
} from '../../shared/project-search.ts';
import { decodeText } from '../../shared/text-format.ts';

export interface WorkerSearch {
  type: 'search';
  id: number;
  root: string;
  files: Array<{ path: string; size: number; outside: boolean }>;
  options: SearchOptions;
  replace?: string;
  buffers: Array<{ path: string; text: string }>;
  readsOutside: boolean;
}

export type WorkerMessage = WorkerSearch | { type: 'cancel'; id: number };
export type WorkerReply = { type: 'result'; id: number; response: SearchResponse };

/** Searches cancelled (by a newer search of the same window, or by the user). */
const cancelled = new Set<number>();

/**
 * Read a listed file. When the project may not read outside its folder (the user's "ask" mode),
 * its real path must still be inside: a link swapped in since the listing is not followed out.
 */
async function readFile(root: string, abs: string, confine: boolean): Promise<{ bytes: Uint8Array; stamp: { mtimeMs: number; size: number } } | null> {
  if (confine) {
    const real = await realpath(abs).catch(() => null);
    const rel = real === null ? '..' : path.relative(root, real);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  }
  let fh;
  try {
    fh = await open(abs, fsc.O_RDONLY);
  } catch {
    return null;
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) return null;
    const bytes = await fh.readFile();
    return { bytes, stamp: { mtimeMs: st.mtimeMs, size: st.size } };
  } catch {
    return null;
  } finally {
    await fh.close();
  }
}

async function search(m: WorkerSearch): Promise<SearchResponse> {
  const t0 = performance.now();
  const response: SearchResponse = {
    ok: true,
    files: [],
    searched: 0,
    skipped: { large: [], binary: 0, unreadable: 0 },
    matches: 0,
    truncated: false,
    outsideRefs: [],
    readsOutside: m.readsOutside,
    ms: 0,
  };
  const compiled = compileQuery(m.options);
  if (!compiled.ok) return { ...response, ok: compiled.error === '', ...(compiled.error ? { error: compiled.error } : {}), ms: 0 };
  const buffers = new Map(m.buffers.map((b) => [b.path, b.text]));
  const listed = new Set(m.files.map((f) => f.path));
  // open buffers not on disk (yet) are searched too
  const files = [...m.files, ...m.buffers.filter((b) => !listed.has(b.path)).map((b) => ({ path: b.path, size: b.text.length, outside: false }))].sort((a, b) =>
    a.path.localeCompare(b.path),
  );
  const refs = new Set<string>();
  let lastYield = performance.now();
  for (const f of files) {
    if (cancelled.has(m.id)) return { ...response, ok: false, error: 'cancelled', ms: performance.now() - t0 };
    let text = buffers.get(f.path);
    let stamp: FileResult['stamp'];
    const buffer = text !== undefined;
    if (text === undefined) {
      if (!searchableName(f.path)) continue;
      if (f.size > SEARCH_LIMITS.maxFileBytes) {
        response.skipped.large.push(f.path);
        continue;
      }
      const read = await readFile(m.root, path.join(m.root, ...f.path.split('/')), !m.readsOutside);
      if (!read) {
        response.skipped.unreadable++;
        continue;
      }
      if (read.bytes.length > SEARCH_LIMITS.maxFileBytes) {
        response.skipped.large.push(f.path);
        continue;
      }
      if (looksBinary(read.bytes)) {
        response.skipped.binary++;
        continue;
      }
      text = decodeText(read.bytes).text;
      stamp = read.stamp;
    }
    response.searched++;
    if (/\.(tex|ltx|sty|cls|bib)$/i.test(f.path)) for (const r of outsideReferences(text)) refs.add(r);
    const room = Math.min(SEARCH_LIMITS.maxMatchesPerFile, SEARCH_LIMITS.maxMatches - response.matches);
    const found = findMatches(text, compiled.re, room, m.replace !== undefined ? { text: m.replace, regex: m.options.regex } : undefined);
    if (found.matches.length > 0) {
      response.files.push({ path: f.path, matches: found.matches, truncated: found.truncated, buffer, outside: f.outside, ...(stamp ? { stamp } : {}) });
      response.matches += found.matches.length;
    }
    if (response.matches >= SEARCH_LIMITS.maxMatches) {
      response.truncated = true;
      break;
    }
    // let a cancel or a newer search in between files
    if (performance.now() - lastYield > 30) {
      await new Promise((r) => setImmediate(r));
      lastYield = performance.now();
    }
  }
  response.outsideRefs = [...refs].sort();
  response.ms = performance.now() - t0;
  return response;
}

parentPort?.on('message', (m: WorkerMessage) => {
  if (m.type === 'cancel') {
    cancelled.add(m.id);
    return;
  }
  void search(m).finally(() => cancelled.delete(m.id)).then(
    (response) => parentPort!.postMessage({ type: 'result', id: m.id, response } satisfies WorkerReply),
    (err: unknown) =>
      parentPort!.postMessage({
        type: 'result',
        id: m.id,
        response: { ok: false, error: (err as Error).message, files: [], searched: 0, skipped: { large: [], binary: 0, unreadable: 0 }, matches: 0, truncated: false, outsideRefs: [], readsOutside: m.readsOutside, ms: 0 },
      } satisfies WorkerReply),
  );
});
