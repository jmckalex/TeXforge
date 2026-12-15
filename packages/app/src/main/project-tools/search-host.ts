/**
 * Runs Find in Project's searches in a worker thread (search-worker.ts), one search at a time per
 * window: a newer search cancels the older one. A search that runs past its time (a regular
 * expression that backtracks without end) is stopped by ending the worker, which is started
 * again for the next search.
 */

import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

import type { SearchResponse } from '../../shared/project-search.ts';
import type { WorkerMessage, WorkerReply, WorkerSearch } from './search-worker.ts';

const TIMEOUT_MS = 20_000;

export class SearchHost {
  readonly #file: string;
  #worker: Worker | null = null;
  #next = 1;
  readonly #pending = new Map<number, { resolve: (r: SearchResponse) => void; timer: NodeJS.Timeout; owner: number }>();

  constructor(workerFile: string) {
    this.#file = workerFile;
  }

  #start(): Worker | null {
    if (this.#worker) return this.#worker;
    let w: Worker;
    try {
      // Read through Electron's fs (the bundle may be inside app.asar) and run it as the worker's code.
      const code = readFileSync(this.#file, 'utf8');
      w = new Worker(code, { eval: true, name: 'texforge-project-search' });
    } catch (err) {
      // loudly: there is no search on main's thread to fall back to, and there must not be one
      console.error(`texforge: Find in Project's worker could not be started (${this.#file}: ${(err as Error).message})`);
      return null;
    }
    w.unref();
    w.on('message', (m: WorkerReply) => {
      const p = this.#pending.get(m.id);
      if (!p) return;
      clearTimeout(p.timer);
      this.#pending.delete(m.id);
      p.resolve({ ...m.response, thread: w.threadId });
    });
    w.on('error', (err) => this.#fail(`the search stopped: ${err.message}`));
    w.on('exit', () => {
      if (this.#worker === w) this.#worker = null;
      this.#fail('the search stopped');
    });
    this.#worker = w;
    return w;
  }

  #fail(error: string): void {
    for (const [id, p] of this.#pending) {
      clearTimeout(p.timer);
      p.resolve(emptyResponse(false, error));
      this.#pending.delete(id);
    }
  }

  /** Run a search for window `owner`; a search of the same window still running is cancelled. */
  search(owner: number, request: Omit<WorkerSearch, 'type' | 'id'>): Promise<SearchResponse> {
    this.cancel(owner);
    const id = this.#next++;
    const w = this.#start();
    if (!w) return Promise.resolve(emptyResponse(false, 'Find in Project could not start its worker: the app is incomplete (see its log).'));
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        resolve(emptyResponse(false, `The search took longer than ${TIMEOUT_MS / 1000} s and was stopped (a regular expression that backtracks a great deal?).`));
        // the worker may be stuck in a regular expression: end it, start afresh next time
        const stuck = this.#worker;
        this.#worker = null;
        void stuck?.terminate();
      }, TIMEOUT_MS);
      this.#pending.set(id, { resolve, timer, owner });
      w.postMessage({ type: 'search', id, ...request } satisfies WorkerMessage);
    });
  }

  cancel(owner: number): void {
    for (const [id, p] of this.#pending) {
      if (p.owner !== owner) continue;
      this.#worker?.postMessage({ type: 'cancel', id } satisfies WorkerMessage);
    }
  }

  dispose(): void {
    this.#fail('closed');
    void this.#worker?.terminate();
    this.#worker = null;
  }
}

export function emptyResponse(ok: boolean, error?: string): SearchResponse {
  return {
    ok,
    ...(error ? { error } : {}),
    files: [],
    searched: 0,
    skipped: { large: [], binary: 0, unreadable: 0 },
    matches: 0,
    truncated: false,
    outsideRefs: [],
    readsOutside: false,
    ms: 0,
  };
}
