// The checkpoint store's compressor (docs/06 §6): XOR deltas of 4 KiB pages, compressed with zstd
// level 1, made off the core's thread.
//
// Two kinds of job. `delta`: for (page, slot a, slot b) triples, the XOR of the two slots' pages
// read straight from the store's slabs (SharedArrayBuffers, shared with the worker), the zero ones
// left out, compressed; this is a checkpoint's cold form against its parent. When the parent is
// cold, b's slots are its nearest raw ancestor's and `parts` the cold forms between: they are
// folded in, so that the result is still against the parent, d(x, p) = (x ^ a) ^ d(p, ..) ^ .. .
// `merge`: deltas of adjacent steps folded into one, d(c, a) = d(c, b) ^ d(b, a); this is what a
// cold form made ahead becomes when the checkpoint it was relative to goes.
//
// The code is one CommonJS source, run either as a worker thread (`new Worker(source, { eval })`,
// which needs no file beside the bundle) or in this thread through `new Function` (mode 'inline':
// jobs finish within submit(), so that a replay on the virtual clock stays deterministic). Both run
// the same code to the same pages; the worker streams them through one zstd frame a chunk at a
// time (a giant delta never stands whole uncompressed), the inline one compresses them at once.
// The thread runs one job at a time; one cancelled before it starts is skipped.
//
// The slots a job names must stay as they are until it finishes, or until the store no longer
// wants its result: the store pins their leaves, and does not compact while a job is out.
import zlibModule from 'node:zlib';
import * as workerThreads from 'node:worker_threads';
import { Worker } from 'node:worker_threads';
import type { SlabPool } from './slabs.ts';

/** A delta: ascending page indices and zstd of their XOR pages, concatenated in that order. */
export interface DeltaBlob {
  pages: Uint32Array;
  blob: Uint8Array;
}

export type CompressJob =
  | { t: 'delta'; triples: Uint32Array; parts?: DeltaBlob[] }
  | { t: 'merge'; parts: DeltaBlob[] };

export type CompressorMode = 'worker' | 'inline';

const SOURCE = String.raw`'use strict';
const zlib = require('node:zlib');
const PAGE = 4096, WORDS = 1024;
const LEVEL = { params: { [zlib.constants.ZSTD_c_compressionLevel]: 1 } };
const ZERO = new Int32Array(WORDS);
const slabs = [];
let shift = 0, mask = 0;
function isZero(w, x) {
  for (let i = 0; i < WORDS; i += 4) if ((w[x + i] | w[x + i + 1] | w[x + i + 2] | w[x + i + 3]) !== 0) return false;
  return true;
}
function words(part) {
  const raw = zlib.zstdDecompressSync(part.blob, { maxOutputLength: Math.max(1, part.pages.length * PAGE) });
  if (raw.length !== part.pages.length * PAGE) throw new Error('checkpoint: a delta decompressed to the wrong length');
  const b = (raw.byteOffset & 3) === 0 ? raw : Uint8Array.from(raw);
  return new Int32Array(b.buffer, b.byteOffset, b.byteLength >>> 2);
}
// Deltas' pages XOR-folded by page index (a cold parent's chain, or the parts of a merge).
function folded(parts) {
  const f = new Map();
  for (const part of parts) {
    const w = words(part), ps = part.pages;
    for (let j = 0; j < ps.length; j++) {
      const src = w.subarray(j * WORDS, (j + 1) * WORDS), have = f.get(ps[j]);
      if (have === undefined) f.set(ps[j], src.slice());
      else for (let i = 0; i < WORDS; i++) have[i] ^= src[i];
    }
  }
  return f;
}
// A job's output, a chunk at a time: fill(out, cap, pages) writes up to cap nonzero pages into
// out, their indices pushed on pages, ascending; it returns how many (fewer than cap: the end).
function deltaSource(triples, parts) {
  const fold = parts && parts.length > 0 ? folded(parts) : null;
  // With a fold: its pages in order, merged with the triples' (ascending, as the store lists them).
  const extra = fold === null ? [] : [...fold.keys()].sort((u, v) => u - v);
  const n = triples.length / 3;
  let j = 0, e = 0;
  return (out, cap, pages) => {
    let k = 0;
    while (k < cap && (j < n || e < extra.length)) {
      const tp = j < n ? triples[3 * j] : Infinity, ep = e < extra.length ? extra[e] : Infinity;
      const at = k * WORDS;
      let pg;
      if (ep < tp) {                // a page the fold changes where x and a share their slot
        pg = ep;
        out.set(fold.get(extra[e++]), at);
      } else {
        pg = tp;
        const a = triples[3 * j + 1], b = triples[3 * j + 2];
        j++;
        const A = a === 0 ? ZERO : slabs[a >>> shift], B = b === 0 ? ZERO : slabs[b >>> shift];
        const x = a === 0 ? 0 : (a & mask) << 10, y = b === 0 ? 0 : (b & mask) << 10;
        for (let i = 0; i < WORDS; i += 4) {
          out[at + i] = A[x + i] ^ B[y + i];
          out[at + i + 1] = A[x + i + 1] ^ B[y + i + 1];
          out[at + i + 2] = A[x + i + 2] ^ B[y + i + 2];
          out[at + i + 3] = A[x + i + 3] ^ B[y + i + 3];
        }
        if (ep === tp) {
          const f = fold.get(extra[e++]);
          for (let i = 0; i < WORDS; i++) out[at + i] ^= f[i];
        }
      }
      if (!isZero(out, at)) { pages.push(pg); k++; }
    }
    return k;
  };
}
function mergeSource(parts) {
  const fold = folded(parts);
  const keys = [...fold.keys()].sort((u, v) => u - v);
  let q = 0;
  return (out, cap, pages) => {
    let k = 0;
    while (k < cap && q < keys.length) {
      const pg = keys[q++], at = k * WORDS;
      out.set(fold.get(pg), at);
      if (!isZero(out, at)) { pages.push(pg); k++; }
    }
    return k;
  };
}
const CHUNK = 256;                  // pages per chunk (1 MiB)
function source(m) {
  return m.t === 'delta' ? deltaSource(m.triples, m.parts) : mergeSource(m.parts);
}
// In this thread (inline): the chunks gathered, compressed at once.
function runSync(m) {
  const fill = source(m), pages = [], chunks = [];
  for (;;) {
    const out = new Int32Array(CHUNK * WORDS);
    const k = fill(out, CHUNK, pages);
    if (k > 0) chunks.push(new Uint8Array(out.buffer, 0, k * PAGE));
    if (k < CHUNK) break;
  }
  const all = new Uint8Array(pages.length * PAGE);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  const z = zlib.zstdCompressSync(all, LEVEL);
  return { pages: Uint32Array.from(pages), blob: new Uint8Array(z.buffer, z.byteOffset, z.byteLength).slice() };
}
// In the worker: streamed through one zstd frame a chunk at a time, so that a giant delta never
// stands whole in memory uncompressed.
async function runStream(m) {
  const fill = source(m), pages = [], parts = [];
  const z = zlib.createZstdCompress(LEVEL);
  z.on('data', (d) => parts.push(d));
  const ended = new Promise((ok, fail) => { z.on('end', ok); z.on('error', fail); });
  for (;;) {
    const out = new Int32Array(CHUNK * WORDS);
    const k = fill(out, CHUNK, pages);
    if (k > 0 && !z.write(new Uint8Array(out.buffer, 0, k * PAGE))) await new Promise((r) => z.once('drain', r));
    if (k < CHUNK) break;
  }
  z.end();
  await ended;
  const blob = new Uint8Array(parts.reduce((t, p) => t + p.length, 0));
  let at = 0;
  for (const p of parts) { blob.set(p, at); at += p.length; }
  return { pages: Uint32Array.from(pages), blob };
}
function slab(m) {
  shift = m.shift; mask = m.mask;
  slabs[m.index] = m.sab === null ? undefined : new Int32Array(m.sab);
}
exports.run = (m) => {
  if (m.t === 'slab') { slab(m); return null; }
  return runSync(m);
};
const wt = require('node:worker_threads');
if (!wt.isMainThread && wt.parentPort) {
  // Slabs are taken at once (one is dropped only while no job is out); jobs one after another;
  // a job cancelled before it starts is skipped.
  let chain = Promise.resolve();
  const cancelled = new Set();
  wt.parentPort.on('message', (m) => {
    if (m.t === 'slab') { slab(m); return; }
    if (m.t === 'cancel') { cancelled.add(m.id); return; }
    chain = chain.then(async () => {
      if (cancelled.delete(m.id)) { wt.parentPort.postMessage({ id: m.id, error: 'cancelled' }); return; }
      try {
        const r = await runStream(m);
        wt.parentPort.postMessage({ id: m.id, pages: r.pages, blob: r.blob }, [r.pages.buffer, r.blob.buffer]);
      } catch (e) {
        wt.parentPort.postMessage({ id: m.id, error: String(e && e.message || e) });
      }
    });
  });
}
`;

type Run = (m: unknown) => DeltaBlob | null;
let inlineRun: Run | null = null;

function inline(): Run {
  if (inlineRun === null) {
    const exports: { run?: Run } = {};
    new Function('require', 'exports', SOURCE)(require_, exports);
    inlineRun = exports.run!;
  }
  return inlineRun;
}

// `require` for the inline source: node:zlib and node:worker_threads, whatever the module system.
function require_(name: string): unknown {
  if (name === 'node:zlib') return zlibModule;
  if (name === 'node:worker_threads') return workerThreads;
  throw new Error(`compressor: ${name} is not available`);
}

interface Pending {
  done: (r: DeltaBlob | null) => void;
}

/**
 * Jobs for the store, run in order. In mode 'worker' a job's `done` is called later, from the
 * event loop; in mode 'inline' before submit() returns. A job that fails calls `done(null)`. A
 * worker that cannot start or dies turns the compressor off (`broken`): jobs out are failed, and
 * the store keeps its checkpoints raw from then on.
 */
export class Compressor {
  readonly mode: CompressorMode;
  #pool: SlabPool;
  #worker: Worker | null = null;
  #sent: (unknown | undefined)[] = [];
  #pending = new Map<number, Pending>();
  #next = 1;
  #idle: (() => void)[] = [];
  /** The thread holds a slab the pool has dropped (see sync). */
  #stale = false;
  broken = false;
  /** Threads stopped because they held dropped slabs (measurements). */
  recycled = 0;

  constructor(mode: CompressorMode, pool: SlabPool) {
    this.mode = mode;
    this.#pool = pool;
  }

  /** Jobs submitted and not finished. */
  get busy(): number {
    return this.#pending.size;
  }

  /** Returns the job's number, for cancel(). */
  submit(job: CompressJob, done: (r: DeltaBlob | null) => void): number {
    const id = this.#next++;
    if (this.broken) { done(null); return id; }
    this.sync();
    if (this.mode === 'inline') {
      let r: DeltaBlob | null = null;
      try { r = inline()(job); } catch { r = null; }
      done(r);
      return id;
    }
    const w = this.#start();
    if (w === null) { done(null); return id; }
    this.#pending.set(id, { done });
    // A delta's triples are the job's own; a merge's parts stay the store's.
    w.postMessage({ ...job, id }, job.t === 'delta' ? [job.triples.buffer as ArrayBuffer] : []);
    return id;
  }

  /** The job's result is not wanted: the thread skips it if it has not started it (done(null) follows). */
  cancel(id: number): void {
    if (this.#pending.has(id)) this.#worker?.postMessage({ t: 'cancel', id });
  }

  /**
   * Tell the compressor which slabs exist: new ones are shared with it, dropped ones forgotten. A
   * thread that held a dropped slab keeps its memory until its own garbage collector runs, which an
   * idle thread never does: once it has no job, it is stopped, and the next job starts another
   * (about 10 ms, in that thread).
   */
  sync(): void {
    const slabs = this.#pool.slabs;
    const n = Math.max(slabs.length, this.#sent.length);
    for (let i = 0; i < n; i++) {
      const s = slabs[i];
      if (this.#sent[i] === s) continue;
      if (this.#sent[i] !== undefined && this.#worker !== null) this.#stale = true;
      this.#sent[i] = s;
      const m = { t: 'slab', index: i, sab: s === undefined ? null : s.sab, shift: this.#pool.slabShift, mask: this.#pool.slotMask };
      if (this.mode === 'inline') inline()(m);
      else this.#worker?.postMessage(m);
    }
    this.#sent.length = slabs.length;
    if (this.#stale && this.#pending.size === 0) this.#recycle();
  }

  /** Stop the thread (it holds dropped slabs); the next job starts another, sharing every slab. */
  #recycle(): void {
    const w = this.#worker;
    this.#worker = null;
    this.#sent = [];
    this.#stale = false;
    this.recycled++;
    void w?.terminate();
  }

  /** Resolves once no job is out (tests, measurements). */
  idle(): Promise<void> {
    if (this.#pending.size === 0) return Promise.resolve();
    return new Promise((r) => this.#idle.push(r));
  }

  close(): void {
    const w = this.#worker;
    this.#worker = null;
    this.#fail();
    void w?.terminate();
  }

  #start(): Worker | null {
    if (this.#worker !== null) return this.#worker;
    let w: Worker;
    try {
      w = new Worker(SOURCE, { eval: true, name: 'texforge-checkpoints' });
    } catch (e) {
      this.#broken(`could not start (${(e as Error).message})`);
      return null;
    }
    w.unref();
    w.on('message', (m: { id: number; pages?: Uint32Array; blob?: Uint8Array; error?: string | null }) => {
      const p = this.#pending.get(m.id);
      if (p === undefined) return;
      this.#pending.delete(m.id);
      p.done(m.pages !== undefined && m.blob !== undefined ? { pages: m.pages, blob: m.blob } : null);
      this.#settle();
    });
    w.on('error', (e) => this.#broken(e.message));
    w.on('exit', () => { if (this.#worker === w) this.#broken('stopped'); });
    this.#worker = w;
    // Everything already shared went to an earlier worker, if any: share it all again.
    this.#sent = [];
    this.sync();
    return w;
  }

  #broken(why: string): void {
    if (!this.broken) console.error(`texforge: the checkpoints' compression thread ${why}; checkpoints stay uncompressed`);
    this.broken = true;
    this.#worker = null;
    this.#fail();
  }

  #fail(): void {
    const out = [...this.#pending.values()];
    this.#pending.clear();
    for (const p of out) p.done(null);
    this.#settle();
  }

  #settle(): void {
    if (this.#pending.size > 0) return;
    if (this.#stale) this.#recycle();
    for (const r of this.#idle.splice(0)) r();
  }
}
