/**
 * The graphics session's worker, on the session's side: one job at a time in a worker thread
 * (worker.ts), each with a time limit. A job that passes its limit (an endless `forever:` loop in
 * MetaPost, `{} loop` in PostScript) is stopped by ending the thread: the WebAssembly code cannot
 * be interrupted otherwise. The next job starts a new thread, from the modules compiled here once.
 *
 * While a job runs, the worker asks this thread for files (protocol.ts `FsAsk`), which the job's
 * `JobFiles` answer; this thread must keep turning its event loop meanwhile, as the core's does.
 *
 * A job can also be waited for on this thread (`runSync`: epstopdf's Ghostscript, asked from inside
 * the engine's synchronous `tf_system`): the same worker, the same time limit, the worker's
 * questions answered while this thread waits on a shared counter, as the worker itself waits.
 *
 * The worker's file: beside this module when running from source (`worker.ts`), beside the bundle
 * in the application (`out/graphics-worker.cjs`, packages/app/bin/build.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import { hasGhostscript } from '../dvips/ghostscript.ts';
import { metafontAvailable } from '../host/font-maker.ts';
import { hereFile } from '../host/locate.ts';
import type { SessionResources } from '../host/resources.ts';
import { hasMplib } from './mplib.ts';
import type { Found, FromWorker, FsAsk, FsReply, FsValue, GraphicsOutcome, GraphicsRequest, WorkerSetup } from './protocol.ts';

/** What a job's questions are answered from: the session's file view. */
export interface JobFiles {
  find(name: string, ftype: number): Found;
  read(path: string): Uint8Array | null;
  kind(path: string): 'file' | 'dir' | null;
  list(dir: string): string[] | null;
  /** A path outside the project that may not be read: its host path, else null. */
  denied?(path: string): string | null;
}

export type JobResult<T extends GraphicsOutcome> = { ok: true; out: T; ms: number } | { ok: false; error: string; timedOut: boolean; ms: number; cancelled?: boolean };

type Request = GraphicsRequest extends infer R ? (R extends GraphicsRequest ? Omit<R, 'id'> : never) : never;

interface Pending {
  id: number;
  req: Request;
  files: JobFiles;
  limitMs: number;
  started: number;
  timer: ReturnType<typeof setTimeout> | null;
  resolve: (r: JobResult<GraphicsOutcome>) => void;
}

interface Thread {
  worker: Worker;
  ctl: Int32Array;
  replies: MessagePort;
  ready: boolean;
  dead: boolean;
  /** A thread for `runSync`: what the worker says comes here, announced on `ctl`. */
  outbox?: { port: MessagePort; ctl: Int32Array };
}

/** How long a thread for `runSync` may take to start (Ghostscript's module compiled in it). */
const SYNC_START_MS = 30_000;

/** The worker's file, or null when there is none. */
export function graphicsWorkerFile(): string | null {
  const here = hereFile();
  if (!here) return null;
  // from source, hereFile() is host/locate.ts; in the application, out/core.cjs
  const f = here.endsWith('.ts') ? path.join(path.dirname(here), '..', 'graphics', 'worker.ts') : path.join(path.dirname(here), 'graphics-worker.cjs');
  return fs.existsSync(f) ? f : null;
}

/** mplib's folder among the resources (mp-tikz-wasm's tools), or null. */
export function mplibDirOf(r: SessionResources): string | null {
  return hasMplib(r.toolDir) ? r.toolDir : null;
}

export interface GraphicsRunnerOptions {
  resources: SessionResources;
  /** What the worker loads at once. */
  preload: 'metapost' | 'metafont' | 'postscript' | null;
}

/** The modules compiled once per process, shared by every runner; `done`, those compiled already. */
const compiled = new Map<string, Promise<WebAssembly.Module | undefined>>();
const done = new Map<string, WebAssembly.Module>();
function compile(file: string | null): Promise<WebAssembly.Module | undefined> {
  if (!file) return Promise.resolve(undefined);
  let p = compiled.get(file);
  if (!p) {
    p = fs.promises.readFile(file).then(
      (b) => WebAssembly.compile(b),
      () => undefined,
    );
    p.then((m) => void (m && done.set(file, m)));
    compiled.set(file, p);
  }
  return p;
}

export class GraphicsRunner {
  readonly #o: GraphicsRunnerOptions;
  #thread: Thread | null = null;
  #starting: Promise<Thread | null> | null = null;
  readonly #queue: Pending[] = [];
  #running: Pending | null = null;
  #next = 1;
  #closed = false;
  /** Threads ended because a job passed its limit (for tests). */
  stopped = 0;

  constructor(o: GraphicsRunnerOptions) {
    this.#o = o;
  }

  /** Start the thread now, so that the first job does not wait for it. */
  prepare(): void {
    void this.#ensure();
  }

  /** Run a job; never rejects. */
  run<T extends GraphicsOutcome>(req: Request, files: JobFiles, limitMs: number): Promise<JobResult<T>> {
    if (this.#closed) return Promise.resolve({ ok: false, error: 'closed', timedOut: false, ms: 0 });
    return new Promise((resolve) => {
      this.#queue.push({ id: this.#next++, req, files, limitMs, started: 0, timer: null, resolve: resolve as Pending['resolve'] });
      void this.#pump();
    });
  }

  /**
   * Run a job and wait for it on this thread (never returns to the event loop meanwhile): for a
   * caller that cannot wait otherwise, the engine's `tf_system`. The job has its limit as `run`
   * gives it, and a thread that passes it is ended; the first job also waits for the thread to
   * start. Only for a runner that `run` does not use: `busy` otherwise.
   */
  runSync<T extends GraphicsOutcome>(req: Request, files: JobFiles, limitMs: number): JobResult<T> {
    const fail = (error: string, ms = 0, timedOut = false): JobResult<T> => ({ ok: false, error, timedOut, ms });
    if (this.#closed) return fail('closed');
    if (this.#running || this.#queue.length > 0 || this.#starting || (this.#thread && !this.#thread.outbox)) return fail('busy');
    let t = this.#thread;
    if (!t || t.dead) {
      t = this.#startSync();
      if (!t) return fail('the graphics worker could not start (its file is missing)');
    }
    if (!t.ready) {
      const r = this.#wait(t, null, files, performance.now() + SYNC_START_MS);
      if (r.kind !== 'ready') {
        this.#end(t);
        return fail(r.kind === 'timeout' ? 'the graphics worker did not start in time' : 'the graphics worker could not start');
      }
      t.ready = true;
    }
    const id = this.#next++;
    const started = performance.now();
    t.worker.postMessage({ ...req, id } as GraphicsRequest);
    const r = this.#wait(t, id, files, started + limitMs);
    const ms = performance.now() - started;
    if (r.kind === 'done') return { ok: true, out: r.out as T, ms };
    // past its limit, or failed: the thread is not used again
    this.#end(t);
    if (r.kind === 'timeout') {
      this.stopped++;
      return fail('time limit', ms, true);
    }
    return fail(r.kind === 'failed' ? r.error : 'the graphics thread stopped', ms);
  }

  /** A thread for `runSync`, started now; it compiles what was not compiled already itself. */
  #startSync(): Thread | null {
    const file = graphicsWorkerFile();
    if (!file) return null;
    const r = this.#o.resources;
    const mplibDir = mplibDirOf(r);
    const gsDir = hasGhostscript(r.ghostscriptDir) ? r.ghostscriptDir : null;
    const mplib = mplibDir ? done.get(path.join(mplibDir, 'mplib.wasm')) : undefined;
    const ghostscript = gsDir ? done.get(path.join(gsDir, 'gs.wasm')) : undefined;
    const ctl = new SharedArrayBuffer(4);
    const channel = new MessageChannel();
    const out = new MessageChannel();
    const outCtl = new SharedArrayBuffer(4);
    const setup: WorkerSetup = {
      mplibDir,
      ...(mplib ? { mplib } : {}),
      ghostscriptDir: gsDir,
      ...(ghostscript ? { ghostscript } : {}),
      metafontDir: metafontAvailable(r.toolDir) ? r.toolDir : null,
      preload: this.#o.preload,
      ctl,
      replies: channel.port2,
      outbox: out.port2,
      outboxCtl: outCtl,
    };
    const options = { workerData: setup, transferList: [channel.port2, out.port2], name: 'texforge-graphics' };
    const worker = file.endsWith('.ts') ? new Worker(file, options) : new Worker(fs.readFileSync(file, 'utf8'), { ...options, eval: true });
    worker.unref();
    const t: Thread = { worker, ctl: new Int32Array(ctl), replies: channel.port1, ready: false, dead: false, outbox: { port: out.port1, ctl: new Int32Array(outCtl) } };
    const died = () => {
      t.dead = true;
      if (this.#thread === t) this.#thread = null;
    };
    worker.on('error', died);
    worker.on('exit', died);
    this.#thread = t;
    return t;
  }

  /**
   * Wait on this thread for what `t`'s worker says: questions about files are answered from
   * `files` as they come, until `ready` (id null), the job's end, or `deadline`.
   */
  #wait(t: Thread, id: number | null, files: JobFiles, deadline: number): { kind: 'ready' } | { kind: 'done'; out: GraphicsOutcome } | { kind: 'failed'; error: string } | { kind: 'timeout' } {
    const box = t.outbox!;
    for (;;) {
      const seen = Atomics.load(box.ctl, 0);
      const m = receiveMessageOnPort(box.port) as { message: FromWorker } | undefined;
      if (m) {
        const msg = m.message;
        if (msg.type === 'ready') {
          if (id === null) return { kind: 'ready' };
          continue;
        }
        if (msg.type === 'fs') {
          let reply: FsReply;
          if (msg.id !== id) reply = { value: null, cancelled: true };
          else {
            try {
              reply = { value: answer(files, msg) };
            } catch {
              reply = { value: null };
            }
          }
          t.replies.postMessage(reply);
          Atomics.add(t.ctl, 0, 1);
          Atomics.notify(t.ctl, 0);
          continue;
        }
        if (msg.id !== id) continue;
        return msg.type === 'done' ? { kind: 'done', out: msg.out } : { kind: 'failed', error: msg.error };
      }
      const left = deadline - performance.now();
      if (left <= 0) return { kind: 'timeout' };
      Atomics.wait(box.ctl, 0, seen, Math.min(left, 1000));
    }
  }

  /** End `t`'s worker: the WebAssembly code stops wherever it is. */
  #end(t: Thread): void {
    t.dead = true;
    if (this.#thread === t) this.#thread = null;
    void t.worker.terminate();
  }

  /**
   * How long the job running has run, ms (null: none runs). The session ends a job a newer change
   * has made pointless (`cancel`) when it has run long enough that a new thread costs less.
   */
  get runningFor(): number | null {
    const p = this.#running;
    return p && p.started > 0 ? performance.now() - p.started : null;
  }

  /** End the job running (its thread with it), answered `cancelled`; the next job starts a new thread. */
  cancel(): void {
    const p = this.#running;
    const t = this.#thread;
    if (!p || p.started === 0 || !t) return;
    t.dead = true;
    this.#thread = null;
    void t.worker.terminate();
    this.#finish(p, { ok: false, error: 'cancelled', timedOut: false, ms: performance.now() - p.started, cancelled: true });
  }

  async dispose(): Promise<void> {
    this.#closed = true;
    const t = this.#thread;
    this.#thread = null;
    if (this.#running) this.#finish(this.#running, { ok: false, error: 'closed', timedOut: false, ms: 0 });
    for (const p of this.#queue.splice(0)) p.resolve({ ok: false, error: 'closed', timedOut: false, ms: 0 });
    if (t) await t.worker.terminate();
  }

  #ensure(): Promise<Thread | null> {
    if (this.#thread && !this.#thread.dead) return Promise.resolve(this.#thread);
    return (this.#starting ??= this.#start().finally(() => {
      this.#starting = null;
    }));
  }

  async #start(): Promise<Thread | null> {
    const file = graphicsWorkerFile();
    if (!file) return null;
    const r = this.#o.resources;
    const mplibDir = mplibDirOf(r);
    const gsDir = hasGhostscript(r.ghostscriptDir) ? r.ghostscriptDir : null;
    const [mplib, ghostscript] = await Promise.all([
      compile(mplibDir ? path.join(mplibDir, 'mplib.wasm') : null),
      this.#o.preload === 'postscript' || this.#o.preload === null ? compile(gsDir ? path.join(gsDir, 'gs.wasm') : null) : Promise.resolve(undefined),
    ]);
    if (this.#closed) return null;
    const ctl = new SharedArrayBuffer(4);
    const channel = new MessageChannel();
    const setup: WorkerSetup = {
      mplibDir,
      ...(mplib ? { mplib } : {}),
      ghostscriptDir: gsDir,
      ...(ghostscript ? { ghostscript } : {}),
      metafontDir: metafontAvailable(r.toolDir) ? r.toolDir : null,
      preload: this.#o.preload,
      ctl,
      replies: channel.port2,
    };
    // The bundle's code is read and evaluated rather than the file named: that works inside app.asar
    // too (as the application's other workers do). Source runs as it is (Node strips the types).
    const worker = file.endsWith('.ts')
      ? new Worker(file, { workerData: setup, transferList: [channel.port2], name: 'texforge-graphics' })
      : new Worker(fs.readFileSync(file, 'utf8'), { eval: true, workerData: setup, transferList: [channel.port2], name: 'texforge-graphics' });
    worker.unref();
    const t: Thread = { worker, ctl: new Int32Array(ctl), replies: channel.port1, ready: false, dead: false };
    this.#thread = t;
    return new Promise((resolve) => {
      const died = (why: string) => {
        if (t.dead) return;
        t.dead = true;
        if (this.#thread === t) this.#thread = null;
        resolve(null);
        const p = this.#running;
        if (p && p.started > 0) this.#finish(p, { ok: false, error: why, timedOut: false, ms: performance.now() - p.started });
      };
      worker.on('message', (m: FromWorker) => {
        if (m.type === 'ready') {
          t.ready = true;
          resolve(t);
        } else this.#message(t, m);
      });
      worker.on('error', (e) => died(`the graphics thread stopped: ${e.message}`));
      worker.on('exit', (code) => died(`the graphics thread ended (${code})`));
    });
  }

  async #pump(): Promise<void> {
    if (this.#running || this.#closed) return;
    const p = this.#queue.shift();
    if (!p) return;
    this.#running = p;
    const t = await this.#ensure();
    if (this.#running !== p) return;
    if (!t) {
      this.#finish(p, { ok: false, error: this.#closed ? 'closed' : 'the graphics worker could not start (its file is missing)', timedOut: false, ms: 0 });
      return;
    }
    p.started = performance.now();
    p.timer = setTimeout(() => {
      // past its limit: the thread is ended, which stops the WebAssembly code wherever it is
      if (this.#running !== p) return;
      this.stopped++;
      t.dead = true;
      if (this.#thread === t) this.#thread = null;
      void t.worker.terminate();
      this.#finish(p, { ok: false, error: 'time limit', timedOut: true, ms: performance.now() - p.started });
    }, p.limitMs);
    t.worker.postMessage({ ...p.req, id: p.id } as GraphicsRequest);
  }

  #message(t: Thread, m: Exclude<FromWorker, { type: 'ready' }>): void {
    const p = this.#running;
    if (m.type === 'fs') {
      let reply: FsReply;
      if (!p || p.id !== m.id) reply = { value: null, cancelled: true };
      else {
        try {
          reply = { value: answer(p.files, m) };
        } catch {
          reply = { value: null };
        }
      }
      t.replies.postMessage(reply);
      Atomics.add(t.ctl, 0, 1);
      Atomics.notify(t.ctl, 0);
      return;
    }
    if (!p || p.id !== m.id) return;
    const ms = performance.now() - p.started;
    if (m.type === 'done') this.#finish(p, { ok: true, out: m.out, ms });
    else {
      // a module that failed (an abort: out of memory, say) is not used again: a new thread next time
      t.dead = true;
      if (this.#thread === t) this.#thread = null;
      void t.worker.terminate();
      this.#finish(p, { ok: false, error: m.error, timedOut: false, ms });
    }
  }

  #finish(p: Pending, r: JobResult<GraphicsOutcome>): void {
    if (p.timer) clearTimeout(p.timer);
    p.timer = null;
    if (this.#running === p) this.#running = null;
    p.resolve(r);
    void this.#pump();
  }
}

function answer(files: JobFiles, m: FsAsk): FsValue {
  switch (m.op) {
    case 'find':
      return files.find(m.path, m.ftype ?? 0);
    case 'read':
      return files.read(m.path);
    case 'kind':
      return files.kind(m.path);
    case 'list':
      return files.list(m.path);
    case 'denied':
      return files.denied?.(m.path) ?? null;
  }
}
