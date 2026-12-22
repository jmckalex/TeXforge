/**
 * The interface thread's side of the tools worker (tools-worker.ts): requests as promises. A
 * worker that dies is started again once. One that cannot be started is an error, said loudly
 * (the console, `failure`, and every request rejected with the reason; the word count says so),
 * never a quiet fall-back to counting and diffing on the interface thread.
 */

import type { ChangeHunk } from '../../shared/line-diff.ts';
import type { CollectedNotes, NoteOptions } from '../../shared/notes.ts';
import type { CountResult, Counts } from '../../shared/word-count.ts';
import type { FromToolsWorker, ToToolsWorker } from './tools-worker.ts';

export const TOOLS_WORKER_FILE = 'tools-worker.js';

type Pending = { resolve(m: FromToolsWorker): void; reject(e: Error): void };

/** Distributes Omit over a union (TypeScript's Omit does not). */
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

export class ToolsClient {
  #worker: Worker | null = null;
  #failures = 0;
  #nextId = 1;
  readonly #pending = new Map<number, Pending>();
  /** Bases the worker has been sent, by key. */
  readonly #sent = new Set<string>();

  constructor(url: string | URL = new URL(TOOLS_WORKER_FILE, document.baseURI)) {
    this.#start(url);
  }

  #failure: string | null = null;

  /** The worker is running (false after it failed for good). */
  get offThread(): boolean {
    return this.#worker !== null;
  }

  /** Why the worker cannot run, or null. */
  get failure(): string | null {
    return this.#failure;
  }

  async count(main: string, text: string, files: Record<string, string | null>): Promise<{ result: CountResult; wanted: string[]; ms: number }> {
    const r = await this.#ask({ type: 'count', main, text, files });
    if (r.type !== 'count') throw new Error(r.type === 'error' ? r.message : 'unexpected answer');
    return r;
  }

  async notes(main: string, files: Record<string, string | null>, options: NoteOptions): Promise<{ result: CollectedNotes; ms: number }> {
    const r = await this.#ask({ type: 'notes', main, files, options });
    if (r.type !== 'notes') throw new Error(r.type === 'error' ? r.message : 'unexpected answer');
    return r;
  }

  async fragment(text: string): Promise<Counts> {
    const r = await this.#ask({ type: 'fragment', text });
    if (r.type !== 'fragment') throw new Error(r.type === 'error' ? r.message : 'unexpected answer');
    return r.counts;
  }

  async diff(key: string, base: string, text: string): Promise<ChangeHunk[]> {
    let r = await this.#ask(this.#sent.has(key) ? { type: 'diff', key, text } : { type: 'diff', key, base, text });
    this.#sent.add(key);
    if (r.type === 'need-base') r = await this.#ask({ type: 'diff', key, base, text });
    if (r.type !== 'diff') throw new Error(r.type === 'error' ? r.message : 'unexpected answer');
    return r.hunks;
  }

  dispose(): void {
    this.#worker?.terminate();
    this.#worker = null;
    for (const p of this.#pending.values()) p.reject(new Error('closed'));
    this.#pending.clear();
  }

  #start(url: string | URL): void {
    try {
      const w = new Worker(url, { type: 'module', name: 'texforge-tools' });
      w.onmessage = (ev: MessageEvent<FromToolsWorker>) => {
        const p = this.#pending.get(ev.data.id);
        this.#pending.delete(ev.data.id);
        p?.resolve(ev.data);
      };
      w.onerror = (ev) => {
        ev.preventDefault();
        this.#died(url, ev instanceof ErrorEvent && ev.message ? ev.message : 'it did not load');
      };
      this.#worker = w;
    } catch (err) {
      this.#worker = null;
      this.#gaveUp(url, String(err));
    }
  }

  #died(url: string | URL, why: string): void {
    this.#worker?.terminate();
    this.#worker = null;
    this.#sent.clear();
    const lost = [...this.#pending.values()];
    this.#pending.clear();
    for (const p of lost) p.reject(new Error('the tools worker stopped'));
    if (++this.#failures < 2) this.#start(url);
    else this.#gaveUp(url, why);
  }

  #gaveUp(url: string | URL, why: string): void {
    this.#failure = `the tools worker (${String(url)}) could not be started: ${why}`;
    console.error(`texforge: ${this.#failure}; no word count, change marks or notes in this window`);
  }

  #ask(m: WithoutId<ToToolsWorker>): Promise<FromToolsWorker> {
    const id = this.#nextId++;
    const msg = { ...m, id } as ToToolsWorker;
    const w = this.#worker;
    if (!w) return Promise.reject(new Error(this.#failure ?? 'the tools worker is not running'));
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      w.postMessage(msg);
    });
  }
}
