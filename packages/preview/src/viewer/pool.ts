/**
 * The raster workers (docs/08 §3): two Web Workers, each with its own live MuPDF document.
 * Every page has a home worker (its index modulo the number of workers), so that consecutive pages,
 * which are on screen together, are drawn in parallel, and a page's fonts stay loaded in the one
 * worker that draws it. Shared objects go to every worker.
 *
 * The pool only carries messages; the controller decides what to send. A worker that dies is
 * replaced and the controller is told, to send it its resources and pages again.
 */
import type { FromWorker, ToWorker } from '../worker/messages.ts';

export interface PoolEvents {
  message(m: FromWorker, worker: number): void;
  /** Worker `worker` died and has been replaced by a fresh one; whatever was queued on it is lost. */
  restarted(worker: number, reason: string): void;
}

export interface RasterPool {
  readonly size: number;
  home(index: number): number;
  post(worker: number, m: ToWorker, transfer?: Transferable[]): void;
  broadcast(m: ToWorker): void;
  dispose(): void;
}

/**
 * Two. Each worker holds a MuPDF instance (22 MB of WebAssembly memory once it has drawn) and its
 * own copy of the shared objects (fonts): 50–60 MB of the window's process. What is drawn at a
 * time is the pages on screen and a screen ahead, which two keep up with. Four (a quarter of the
 * logical processors, as it was on Macs with 16 or more) made the window's process 100–120 MB
 * larger and drew no faster: typing (key to pixel), scrolling the perf documents (120 frames a
 * second, no page blank) and a cold jump were the same (handover/app-memory.md).
 */
export function defaultWorkerCount(): number {
  return 2;
}

export class WorkerPool implements RasterPool {
  readonly size: number;
  readonly #url: string | URL;
  readonly #events: PoolEvents;
  readonly #workers: Worker[] = [];
  #disposed = false;

  constructor(url: string | URL, size: number, events: PoolEvents) {
    this.size = size;
    this.#url = url;
    this.#events = events;
    for (let i = 0; i < size; i++) this.#workers.push(this.#spawn(i));
  }

  home(index: number): number {
    return index % this.size;
  }

  post(worker: number, m: ToWorker, transfer?: Transferable[]): void {
    if (this.#disposed) return;
    this.#workers[worker]!.postMessage(m, transfer ?? []);
  }

  broadcast(m: ToWorker): void {
    for (let i = 0; i < this.size; i++) this.post(i, m);
  }

  dispose(): void {
    this.#disposed = true;
    for (const w of this.#workers) w.terminate();
  }

  #spawn(i: number): Worker {
    const w = new Worker(this.#url, { type: 'module', name: `texforge-raster-${i}` });
    w.onmessage = (ev: MessageEvent<FromWorker>) => this.#events.message(ev.data, i);
    const die = (reason: string): void => {
      if (this.#disposed || this.#workers[i] !== w) return;
      w.terminate();
      this.#workers[i] = this.#spawn(i);
      this.#events.restarted(i, reason);
    };
    w.onerror = (ev) => {
      ev.preventDefault();
      die(ev.message || 'worker error');
    };
    w.onmessageerror = () => die('message could not be read');
    return w;
  }
}
