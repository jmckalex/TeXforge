/**
 * biblify's worker thread (biblify.ts `BiblifyRunner`): runs `biblify.wasm` one request at a time
 * on an instance kept between runs. Bundled by the application as out/biblify-worker.cjs
 * (packages/app/bin/build.ts); from source it runs as it is (Node strips the types).
 *
 * Why a thread: BibTeX's interpreter allows a deep call depth (biblify's own limit, which it
 * reports as BibTeX does), and on the main thread V8's stack overflows first, so an infinitely
 * recursive `.bst` would end in a RangeError instead of biblify's message. The thread is made with
 * a 64 MiB stack (`resourceLimits.stackSizeMb`), where every depth biblify allows fits.
 *
 * Files: the module asks for every file synchronously (its imports `read`, `kind`, `find`,
 * `list`). Each question is posted to the calling thread, which answers from the run's world
 * (biblify.ts `biblifyFiles`); this thread waits on a shared counter and reads the answer off a
 * MessagePort without returning to its event loop, as the dvips converter's worker does.
 *
 * The instance: made on the first run and kept, so a run costs only its own work. It is replaced
 * after a trap (or a cancelled run, whose stack was unwound by an exception), and after a run that
 * left its memory above `maxMemoryBytes` (WebAssembly memory never shrinks).
 */
import { parentPort, receiveMessageOnPort, workerData } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';

export interface BiblifyWorkerSetup {
  module: WebAssembly.Module;
  /** Bumped by the calling thread after each answer it posts on `replies`. */
  ctl: SharedArrayBuffer;
  replies: MessagePort;
  /** An instance whose memory is above this after a run is replaced. */
  maxMemoryBytes: number;
}

/** A question the module asked, posted to the calling thread. */
export type BiblifyQuestion =
  | { op: 'read'; path: string }
  | { op: 'kind'; path: string }
  | { op: 'list'; path: string }
  | { op: 'find'; kind: number; path: string };

/** The calling thread's answer. `cancelled`: the run is over for the caller (its world refused). */
export interface BiblifyAnswer {
  value: Uint8Array | string | string[] | null;
  cancelled?: boolean;
}

export type ToBiblifyWorker = { type: 'run'; id: number; request: string };
export type FromBiblifyWorker =
  | { type: 'fs'; id: number; q: BiblifyQuestion }
  | { type: 'done'; id: number; body: ArrayBuffer; ms: number; memoryBytes: number; fresh: boolean }
  | { type: 'failed'; id: number; cancelled: boolean; message: string; ms: number };

const setup = workerData as BiblifyWorkerSetup;
const port = parentPort!;
const ctl = new Int32Array(setup.ctl);
const enc = new TextEncoder();
const dec = new TextDecoder();

class Cancelled extends Error {}

let instance: WebAssembly.Instance | null = null;
let job: { id: number; cancelled: boolean } | null = null;

interface Exports {
  memory: WebAssembly.Memory;
  biblify_alloc(len: number): number;
  biblify_free(ptr: number, len: number): void;
  biblify_run(ptr: number, len: number): number;
}

function exportsOf(): Exports {
  return instance!.exports as unknown as Exports;
}

function bytes(): Uint8Array {
  return new Uint8Array(exportsOf().memory.buffer);
}

function ask(q: BiblifyQuestion): BiblifyAnswer['value'] {
  const j = job;
  if (!j || j.cancelled) throw new Cancelled('cancelled');
  const seen = Atomics.load(ctl, 0);
  port.postMessage({ type: 'fs', id: j.id, q } satisfies FromBiblifyWorker);
  let v = seen;
  for (;;) {
    const m = receiveMessageOnPort(setup.replies) as { message: BiblifyAnswer } | undefined;
    if (m) {
      if (m.message.cancelled) {
        j.cancelled = true;
        throw new Cancelled('cancelled');
      }
      return m.message.value;
    }
    Atomics.wait(ctl, 0, v, 1000);
    v = Atomics.load(ctl, 0);
  }
}

/** The module's string at (p, n): paths are UTF-8. */
function str(p: number, n: number): string {
  return dec.decode(bytes().subarray(p, p + n));
}

/** Hands `b` to the module (memory from its allocator, which the module then owns), its address at `out`. */
function give(b: Uint8Array, out: number): number {
  const e = exportsOf();
  const p = e.biblify_alloc(b.length);
  if (p === 0 && b.length > 0) throw new Error('biblify could not allocate memory for a file');
  bytes().set(b, p);
  new DataView(e.memory.buffer).setUint32(out, p, true);
  return b.length;
}

const imports = {
  biblify_host: {
    read(p: number, n: number, out: number): number {
      const r = ask({ op: 'read', path: str(p, n) });
      if (r === null) return -1;
      if (r === 'unreadable' || !(r instanceof Uint8Array)) return -2;
      return give(r, out);
    },
    kind(p: number, n: number): number {
      const r = ask({ op: 'kind', path: str(p, n) });
      return r === 'file' ? 1 : r === 'dir' ? 2 : 0;
    },
    find(kind: number, p: number, n: number, out: number): number {
      const r = ask({ op: 'find', kind, path: str(p, n) });
      return typeof r === 'string' ? give(enc.encode(r), out) : -1;
    },
    list(p: number, n: number, out: number): number {
      const r = ask({ op: 'list', path: str(p, n) });
      return Array.isArray(r) ? give(enc.encode(r.map((x) => `${x}\n`).join('')), out) : -1;
    },
    now_ms: (): number => performance.now(),
  },
};

port.on('message', (m: ToBiblifyWorker) => {
  if (m.type !== 'run') return;
  job = { id: m.id, cancelled: false };
  const t0 = performance.now();
  const fresh = instance === null;
  try {
    instance ??= new WebAssembly.Instance(setup.module, imports);
    const e = exportsOf();
    const req = enc.encode(m.request);
    const rp = e.biblify_alloc(req.length);
    if (rp === 0) throw new Error('biblify could not allocate memory for the request');
    bytes().set(req, rp);
    const resp = e.biblify_run(rp, req.length);
    if (resp === 0) throw new Error('biblify could not allocate memory for its response');
    const len = new DataView(e.memory.buffer).getUint32(resp, true);
    const body = bytes().slice(resp + 4, resp + 4 + len);
    e.biblify_free(resp, len + 4);
    const memoryBytes = e.memory.buffer.byteLength;
    if (memoryBytes > setup.maxMemoryBytes) instance = null;
    port.postMessage({ type: 'done', id: m.id, body: body.buffer, ms: performance.now() - t0, memoryBytes, fresh } satisfies FromBiblifyWorker, [body.buffer]);
  } catch (err) {
    // A trap (or an exception that unwound the module's stack) leaves the instance unusable.
    instance = null;
    const cancelled = err instanceof Cancelled;
    const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    port.postMessage({ type: 'failed', id: m.id, cancelled, message, ms: performance.now() - t0 } satisfies FromBiblifyWorker);
  } finally {
    job = null;
  }
});
