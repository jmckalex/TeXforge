/**
 * Runs the git reader (git/repo.ts) in a worker thread (git-worker.ts), as Find in Project runs
 * its search (search-host.ts): main's thread only passes messages. A question that runs past
 * `TIMEOUT_MS` (the reader's own budget is 5 s; past this it is stuck in something no budget
 * reaches) is answered `too-large` and the worker is ended, to be started again for the next.
 *
 * A worker that cannot start is an error, logged, and the change marks are not shown: there is
 * no reading on main's thread to fall back to, and there must not be one.
 */

import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

import type { GitHeadReply } from '../../shared/project-tools-api.ts';
import type { GitHeadRequest, GitWorkerMessage, GitWorkerReply } from './git-worker.ts';

const TIMEOUT_MS = 10_000;

export class GitHost {
  readonly #file: string;
  readonly #timeoutMs: number;
  #worker: Worker | null = null;
  #next = 1;
  #logged = false;
  readonly #pending = new Map<number, { resolve: (r: GitHeadReply) => void; timer: NodeJS.Timeout; w: Worker }>();

  constructor(workerFile: string, options: { timeoutMs?: number } = {}) {
    this.#file = workerFile;
    this.#timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  }

  #start(): Worker | null {
    if (this.#worker) return this.#worker;
    let w: Worker;
    try {
      // Read through Electron's fs (the bundle may be inside app.asar) and run it as the worker's code.
      const code = readFileSync(this.#file, 'utf8');
      w = new Worker(code, { eval: true, name: 'texforge-git-reader' });
    } catch (err) {
      if (!this.#logged) console.error(`texforge: the git reader's worker could not be started (${this.#file}: ${(err as Error).message})`);
      this.#logged = true;
      return null;
    }
    w.unref();
    w.on('message', (m: GitWorkerReply) => {
      const p = this.#pending.get(m.id);
      if (!p) return;
      clearTimeout(p.timer);
      this.#pending.delete(m.id);
      p.resolve(m.answer);
    });
    w.on('error', (err) => this.#fail(`the git reader stopped: ${err.message}`, w));
    w.on('exit', () => {
      if (this.#worker === w) this.#worker = null;
      this.#fail('the git reader stopped', w);
    });
    this.#worker = w;
    return w;
  }

  /** Answer the questions put to worker `w` (all, without one) that will not be answered now. */
  #fail(detail: string, w?: Worker): void {
    for (const [id, p] of this.#pending) {
      if (w && p.w !== w) continue;
      clearTimeout(p.timer);
      p.resolve({ kind: 'none', reason: 'error', detail });
      this.#pending.delete(id);
    }
  }

  /** HEAD's copy of a file, read in the worker. Never rejects. */
  head(request: GitHeadRequest): Promise<GitHeadReply> {
    const w = this.#start();
    if (!w) return Promise.resolve({ kind: 'none', reason: 'error', detail: 'the git reader could not start its worker: the app is incomplete (see its log)' });
    const id = this.#next++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        resolve({ kind: 'none', reason: 'too-large', detail: `reading it took longer than ${this.#timeoutMs / 1000} s` });
        // stuck: end the worker (its other questions are answered by #fail), start afresh next time
        if (this.#worker === w) this.#worker = null;
        void w.terminate();
      }, this.#timeoutMs);
      this.#pending.set(id, { resolve, timer, w });
      w.postMessage({ type: 'head', id, ...request } satisfies GitWorkerMessage);
    });
  }

  /** The worker's thread id, if it runs (tests). */
  get threadId(): number | null {
    return this.#worker?.threadId ?? null;
  }

  dispose(): void {
    const w = this.#worker;
    this.#worker = null;
    this.#fail('closed');
    void w?.terminate();
  }
}
