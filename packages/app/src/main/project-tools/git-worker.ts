/**
 * The git reader's worker thread (git-host.ts; handover/project-tools.md): the HEAD copy of a file
 * for the change marks, read here and not on main's thread, which is the interface thread of
 * every window. A cold question costs 3 to 19 ms of thread time on real repositories (Homebrew's,
 * with 36 packs, the most), and a repository made to do harm could make it cost far more before
 * a bound stops it (git/objects.ts, git/repo.ts).
 *
 * One reader per project and outside-read rule (its caches are only good under one rule), a few
 * kept. The rule comes as data: `roots` null for "allow" (read anywhere), else the folders that may
 * be read (the project and its grants).
 */

import { parentPort, threadId } from 'node:worker_threads';

import type { GitHeadReply } from '../../shared/project-tools-api.ts';
import { isWithin } from '../paths.ts';
import { GitReader } from './git/repo.ts';

export interface GitHeadRequest {
  root: string;
  /** null: the user's `outsideFiles: allow`; else the project and its grants. */
  roots: string[] | null;
  /** Absolute path of the file (inside `root`). */
  file: string;
  known?: string;
}

export type GitWorkerMessage = ({ type: 'head'; id: number } & GitHeadRequest) | { type: 'forget'; root: string };
export type GitWorkerReply = { id: number; answer: GitHeadReply };

const MAX_READERS = 16;
const readers = new Map<string, GitReader>();

function readerFor(root: string, roots: string[] | null): GitReader {
  const key = roots === null ? `${root}\0allow` : `${root}\0ask\0${roots.join('\0')}`;
  let reader = readers.get(key);
  if (reader) {
    readers.delete(key);
    readers.set(key, reader);
    return reader;
  }
  forget(root);
  const allowed = roots;
  reader = new GitReader({ guard: allowed === null ? () => true : (p) => allowed.some((g) => isWithin(g, p)) });
  readers.set(key, reader);
  for (const [k, old] of readers) {
    if (readers.size <= MAX_READERS) break;
    old.close();
    readers.delete(k);
  }
  return reader;
}

function forget(root: string): void {
  for (const [k, old] of readers) {
    if (k.startsWith(`${root}\0`)) {
      old.close();
      readers.delete(k);
    }
  }
}

/** One question, answered as the window gets it. */
export async function answerHead(req: GitHeadRequest): Promise<GitHeadReply> {
  const a = await readerFor(req.root, req.roots).head(req.file, req.known);
  if (a.kind === 'text') return { kind: 'text', blob: a.blob, commit: a.commit, text: a.text, path: a.path };
  return a;
}

parentPort?.on('message', (m: GitWorkerMessage) => {
  if (m.type === 'forget') return forget(m.root);
  void answerHead(m).then(
    (answer) => parentPort!.postMessage({ id: m.id, answer: { ...answer, thread: threadId } } satisfies GitWorkerReply),
    (err: unknown) => parentPort!.postMessage({ id: m.id, answer: { kind: 'none', reason: 'error', detail: (err as Error)?.message ?? String(err), thread: threadId } } satisfies GitWorkerReply),
  );
});
