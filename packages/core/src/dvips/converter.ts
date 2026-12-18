/**
 * The dvips route's converter, on the calling thread's side: DVI pages to one-page PDFs for the
 * preview, and a whole DVI to a PDF for the export, with mp-tikz-wasm's dvips.wasm and its
 * Ghostscript (pdfwrite) in worker threads (worker.ts), so the session's thread never waits for
 * them. docs/10 §6a.
 *
 * - `page`: `DviPages.pageDvi(n)` → dvips `-p =n -l =n` → ps2pdf's arguments plus
 *   -dOmitInfoDate -dOmitID -dOmitXMP -dUseFastColor and every font embedded: the same bytes for
 *   the same input, in any order (dvips reads the skeletons of the pages before for what they
 *   carry over). dvips and Ghostscript start from snapshots of their start-ups (worker.ts;
 *   `snapshots: false` or TEXFORGE_DVIPS_SNAPSHOT=0: a fresh dvips per page).
 * - `document`: the whole DVI → dvips → ps2pdf exactly (the PDF has the clock's dates and an /ID,
 *   as TeX Live's ps2pdf gives).
 *
 * Files: each request brings its file view (`ToolWorld`, what the session's Vfs.view gives
 * bibtex). The worker asks this thread for what dvips opens outside the TeX trees (EPS figures,
 * header files) and waits for the answer (worker.ts), so this thread must keep turning its event
 * loop while a request runs, as the session does between slices. The trees the worker reads
 * itself, from the distribution the resources open, when it arrives at the session's trees.
 *
 * Workers are started on the first request (or `prepare`) and kept; each runs one request at a
 * time, first in, first out. A request never rejects: what went wrong is its result.
 *
 * The worker's file: beside this module when running from source (`worker.ts`), beside the bundle
 * in the application (`out/dvips-worker.cjs`, packages/app/bin/build.ts).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MessageChannel, Worker } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import type { ToolWorld } from '@texforge/texdist';
import { hereFile } from '../host/locate.ts';
import type { SessionResources } from '../host/resources.ts';
import type { TexTree } from '../host/tree.ts';
import type { DiskSource } from '../vfs/disk.ts';
import { hasGhostscript } from './ghostscript.ts';
import type { DvipsDiagnostic, DvipsJob, DvipsOutcome, DvipsStatus } from './run.ts';

export type { DvipsDiagnostic, DvipsStatus } from './run.ts';

/** dvips's PostScript is dated by this (SOURCE_DATE_EPOCH with FORCE_SOURCE_DATE): 1 January 2025. */
export const DVIPS_EPOCH = 1735689600;

export interface DvipsConverterOptions {
  /** `toolDir` (dvips.mjs, dvips.wasm), `ghostscriptDir` (gs.mjs, gs.wasm), and what opens the trees. */
  resources: SessionResources;
  /** The session's trees: their fingerprints (checked by the worker) and environment (TEXMFCNF). */
  tree: Pick<TexTree, 'fingerprints' | 'env' | 'texLiveDirs'>;
  /** As the session opened its distribution. Default 'auto'. */
  prefer?: 'auto' | 'builtin';
  /**
   * Worker threads, at most: a number, or 'auto' (the default), as many as `workerAllowance` gives
   * when one more is wanted (by the computer's cores, its load and its memory; at least 2). The
   * first starts with the first request (or `prepare`), another when requests wait that no ready or
   * starting worker will take. Each holds about 100 MB (Ghostscript's heap): the first two are
   * kept, the others stop after `idleMs` without work. TEXFORGE_DVIPS_WORKERS=<n> sets the number.
   */
  workers?: number | 'auto';
  /** How long a worker beyond the first two is kept without work. Default 30 s. */
  idleMs?: number;
  /** dvips's date. Default DVIPS_EPOCH. */
  epoch?: number;
  /**
   * The PDF step: 'wasm' (gs.wasm, the default) or 'native', a Ghostscript program on the computer,
   * a stand-in for tests only (TEXFORGE_DVIPS_PDF=native chooses it too).
   */
  pdf?: 'wasm' | 'native';
  /** The native stand-in's program. Default 'gs'. */
  nativeProgram?: string;
  /** Read the trees through each request's file view rather than in the worker (tests). */
  treesFromView?: boolean;
  /**
   * Pages' dvips from a snapshot of its start-up (texdist's PreparedTool), when dvips.wasm has
   * the entry points: the default. False: a fresh dvips per page (TEXFORGE_DVIPS_SNAPSHOT=0 too).
   */
  snapshots?: boolean;
}

export interface DvipsRequest {
  /** The DVI file: `DviPages.pageDvi(page)` for a page, the whole file for the document. */
  dvi: Uint8Array;
  /** The file view dvips reads the project (and the trees, if the worker cannot) through. */
  files: ToolWorld;
  /** The DVI's name for dvips, `<jobName>.dvi` in the project folder. Default 'doc'. */
  jobName?: string;
  signal?: AbortSignal;
  /** Called when a worker begins the request (it has waited until then). */
  started?: () => void;
}

/**
 * What the worker took from the project's folder listings rather than asking (worker.ts
 * `surelyAbsent`): the paths it ruled out (no name in the listing equal to theirs, case ignored),
 * and the folders dvips listed itself (whose whole listing its result may depend on).
 */
export interface DvipsProbes {
  absent: string[];
  listed: string[];
}

export interface DvipsResult {
  status: DvipsStatus;
  /** A one-page PDF for `page`, the document's for `document`; null on 'error' (mostly) and 'cancelled'. */
  pdf: Uint8Array | null;
  diagnostics: DvipsDiagnostic[];
  /** dvips's terminal output, then Ghostscript's. */
  log: string;
  /** /p files dvips read: what the result depends on besides the DVI. */
  reads: string[];
  /** Host paths outside the project dvips asked for and may not read. */
  denied: string[];
  ms: { queued: number; dvips: number; pdf: number; total: number };
  probes?: DvipsProbes;
  /** How dvips ran: from its start-up's snapshot, after making it, or a fresh dvips (run.ts). */
  via?: 'snapshot' | 'prepared' | 'fresh';
}

/** The worker's start: workerData. */
export interface WorkerSetup {
  toolDir: string;
  ghostscriptDir: string | null;
  pdf: 'wasm' | 'native';
  nativeProgram?: string;
  /** dvips's environment. */
  env: Record<string, string>;
  /** Host folders Ghostscript may read besides the project's: TeX Live's (`TexTree.texLiveDirs`). */
  readable: string[];
  /** How the worker opens the trees itself, or null: through the view. */
  tree: { resources: SessionResources; prefer: 'auto' | 'builtin'; fingerprints: string[] } | null;
  /** The session's trees' fingerprints: what dvips's start-up snapshot is kept against. */
  treeKey: string[];
  /** Pages' dvips from a snapshot of its start-up (`DvipsConverterOptions.snapshots`). */
  snapshots: boolean;
  /** Int32Array(1): bumped after each answer is posted on `replies`. */
  ctl: SharedArrayBuffer;
  replies: MessagePort;
}

export type FsOp = 'read' | 'kind' | 'list' | 'denied';
export interface FsReply {
  value: Uint8Array | 'file' | 'dir' | string[] | string | null;
  cancelled?: true;
}
/**
 * A job. `pre`: questions the worker would ask of this thread, answered from the request's view
 * when the job was handed over (`#preAnswers`), so that it need not wait for them; the worker
 * asks anything else, as before.
 */
export type ToWorker = { type: 'job'; id: number; job: DvipsJob; root?: string; top: string[] | null; pre?: Array<[FsOp, string, FsReply['value']]> };
type FromWorker =
  | { type: 'ready'; error: string | null; trees: number; pdf: string | null }
  | { type: 'fs'; id: number; op: FsOp; path: string }
  | { type: 'pre-used'; id: number; op: FsOp; path: string }
  | { type: 'done'; id: number; out: DvipsOutcome & { probes?: DvipsProbes } };

/** Why the converter cannot run with these resources, or null when it can. */
export function dvipsUnavailable(resources: Pick<SessionResources, 'toolDir' | 'ghostscriptDir'>, pdf: 'wasm' | 'native' = 'wasm'): string | null {
  const dir = resources.toolDir;
  if (!dir || !fs.existsSync(path.join(dir, 'dvips.mjs')) || !fs.existsSync(path.join(dir, 'dvips.wasm'))) return `dvips.wasm is not in ${dir ?? 'the tools (none)'}`;
  if (pdf === 'wasm' && !hasGhostscript(resources.ghostscriptDir)) return `Ghostscript with pdfwrite (gs.wasm) is not in ${resources.ghostscriptDir ?? 'the resources (none)'}`;
  if (!workerFile()) return "the converter's worker file is missing";
  return null;
}

/** The worker's file, or null when there is none. */
export function workerFile(): string | null {
  const here = hereFile();
  if (!here) return null;
  // from source, hereFile() is host/locate.ts; in the application, out/core.cjs
  const f = here.endsWith('.ts') ? path.join(path.dirname(here), '..', 'dvips', 'worker.ts') : path.join(path.dirname(here), 'dvips-worker.cjs');
  return fs.existsSync(f) ? f : null;
}

interface Pending {
  id: number;
  kind: 'page' | 'document';
  job: DvipsJob;
  files: ToolWorld;
  signal?: AbortSignal;
  queuedAt: number;
  startedAt: number;
  started?: () => void;
  /** What the worker asked of this thread for it (`op path`). */
  asked: Set<string>;
  resolve: (r: DvipsResult) => void;
  done: boolean;
  onAbort?: () => void;
}

interface Slot {
  worker: Worker;
  ctl: Int32Array;
  replies: MessagePort;
  ready: boolean;
  running: Pending | null;
  dead: string | null;
  /** When it last finished a request (or became ready), for stopping a spare one. */
  idleSince: number;
  /** Stopped on purpose (a spare worker without work): not replaced. */
  retired?: true;
}

/** A file this size or smaller is read ahead for a job (`#preAnswers`); a larger one is asked. */
const PRE_READ_BYTES = 256 * 1024;
/** Workers kept however long they wait. */
const KEPT_WORKERS = 2;

/**
 * How many workers the converter may run now: the cores neither busy (the load average) nor kept
 * for the session's thread and the window (two), and no more than one per 4 GiB of the computer's
 * memory; at least 2, at most 8. TEXFORGE_DVIPS_WORKERS=<n> overrides it.
 */
export function workerAllowance(o: { cpus?: number; load?: number; totalBytes?: number; env?: string } = {}): number {
  const env = Number(o.env ?? process.env.TEXFORGE_DVIPS_WORKERS);
  if (Number.isInteger(env) && env >= 1) return env;
  const cpus = o.cpus ?? os.availableParallelism();
  const load = o.load ?? os.loadavg()[0] ?? 0;
  const total = o.totalBytes ?? os.totalmem();
  const idle = Math.floor(cpus - load) - 2;
  const memory = Math.floor(total / (4 * 1024 * 1024 * 1024));
  return Math.max(KEPT_WORKERS, Math.min(8, idle, memory));
}

export class DvipsConverter {
  readonly #o: DvipsConverterOptions;
  readonly #queue: Pending[] = [];
  #slots: Slot[] = [];
  #next = 1;
  #closed = false;
  #retireTimer: ReturnType<typeof setTimeout> | null = null;
  /** By project folder: what each of its last two pages asked of this thread (`#preAnswers`). */
  readonly #asked = new Map<string, Set<string>[]>();
  /** dvipsUnavailable's answer, worked out on the first request. */
  #missing: string | null | undefined;
  /** Questions the workers asked of this thread, and those answered before they were asked (`ToWorker.pre`). */
  readonly counts = { asked: 0, preAnswered: 0 };
  /** What the first worker said when it was ready: the PDF step's label and whether it reads the trees itself. */
  info: { pdf: string | null; treesInWorker: boolean } | null = null;

  constructor(o: DvipsConverterOptions) {
    this.#o = o;
  }

  /** Start a worker now (it compiles dvips.wasm and gs.wasm and opens the trees). */
  prepare(): void {
    if (this.#closed || this.#slots.length) return;
    this.#slots.push(this.#start());
  }

  /** One page, 1-based: `dvi` is `DviPages.pageDvi(page)`. A one-page PDF, its page at index 0. */
  page(req: DvipsRequest & { page: number }): Promise<DvipsResult> {
    return this.#submit({ kind: 'page', dvi: req.dvi, page: req.page, jobName: req.jobName ?? 'doc' }, req);
  }

  /**
   * The whole document, as `dvips` and then `ps2pdf` make it; `plain: false` gives the pages'
   * reproducible PDF instead (no dates, /ID or XMP, every font embedded, fast colour).
   */
  document(req: DvipsRequest & { plain?: boolean }): Promise<DvipsResult> {
    return this.#submit({ kind: 'document', dvi: req.dvi, jobName: req.jobName ?? 'doc', plain: req.plain ?? true }, req);
  }

  /** Requests waiting or running. */
  get pending(): number {
    return this.#queue.length + this.#slots.filter((s) => s.running).length;
  }

  /** Stop the workers; whatever is waiting or running resolves as 'cancelled'. */
  /** Workers started and not stopped (for tests). */
  get workers(): number {
    return this.#slots.filter((s) => !s.retired).length;
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#retireTimer) clearTimeout(this.#retireTimer);
    this.#retireTimer = null;
    for (const p of this.#queue.splice(0)) this.#finish(p, cancelled(p));
    const slots = this.#slots.splice(0);
    for (const s of slots) if (s.running) this.#finish(s.running, cancelled(s.running));
    await Promise.all(slots.map((s) => s.worker.terminate()));
  }

  #submit(job: DvipsJob, req: DvipsRequest): Promise<DvipsResult> {
    return new Promise<DvipsResult>((resolve) => {
      const p: Pending = { id: this.#next++, kind: job.kind, job, files: req.files, queuedAt: performance.now(), startedAt: 0, asked: new Set(), resolve, done: false, ...(req.signal ? { signal: req.signal } : {}), ...(req.started ? { started: req.started } : {}) };
      if (this.#closed) return this.#finish(p, failure(p, 'the dvips converter is closed'));
      if (this.#missing === undefined) this.#missing = dvipsUnavailable(this.#o.resources, this.#pdfKind());
      if (this.#missing) return this.#finish(p, failure(p, this.#missing));
      if (req.signal?.aborted) return this.#finish(p, cancelled(p));
      if (req.signal) {
        p.onAbort = () => this.#abort(p);
        req.signal.addEventListener('abort', p.onAbort, { once: true });
      }
      this.#queue.push(p);
      this.prepare();
      this.#pump();
    });
  }

  #pdfKind(): 'wasm' | 'native' {
    return this.#o.pdf ?? (process.env.TEXFORGE_DVIPS_PDF === 'native' ? 'native' : 'wasm');
  }

  #abort(p: Pending): void {
    const i = this.#queue.indexOf(p);
    if (i >= 0) this.#queue.splice(i, 1);
    // running: its result is dropped; the worker's next file request for it is refused
    this.#finish(p, cancelled(p));
  }

  #finish(p: Pending, r: DvipsResult): void {
    if (p.done) return;
    p.done = true;
    if (p.signal && p.onAbort) p.signal.removeEventListener('abort', p.onAbort);
    p.resolve(r);
  }

  #start(): Slot {
    const file = workerFile();
    const ctl = new SharedArrayBuffer(4);
    const channel = new MessageChannel();
    const o = this.#o;
    const setup: WorkerSetup = {
      toolDir: o.resources.toolDir ?? '',
      ghostscriptDir: o.resources.ghostscriptDir ?? null,
      pdf: this.#pdfKind(),
      ...(o.nativeProgram ? { nativeProgram: o.nativeProgram } : {}),
      env: { ...o.tree.env, SOURCE_DATE_EPOCH: String(o.epoch ?? DVIPS_EPOCH), FORCE_SOURCE_DATE: '1' },
      readable: [...(o.tree.texLiveDirs ?? [])],
      tree: o.treesFromView ? null : { resources: o.resources, prefer: o.prefer ?? 'auto', fingerprints: [...o.tree.fingerprints] },
      treeKey: [...o.tree.fingerprints],
      snapshots: o.snapshots ?? process.env.TEXFORGE_DVIPS_SNAPSHOT !== '0',
      ctl,
      replies: channel.port2,
    };
    // The bundle's code is read and evaluated rather than the file named: that works inside app.asar
    // too (as the application's other workers do). Source runs as it is (Node strips the types).
    const worker = !file
      ? null
      : file.endsWith('.ts')
        ? new Worker(file, { workerData: setup, transferList: [channel.port2], name: 'texforge-dvips' })
        : new Worker(fs.readFileSync(file, 'utf8'), { eval: true, workerData: setup, transferList: [channel.port2], name: 'texforge-dvips' });
    const slot: Slot = { worker: worker!, ctl: new Int32Array(ctl), replies: channel.port1, ready: false, running: null, dead: worker ? null : "the converter's worker file is missing", idleSince: performance.now() };
    if (!worker) return slot;
    worker.unref();
    worker.on('message', (m: FromWorker) => this.#message(slot, m));
    const died = (why: string) => {
      if (slot.dead) return;
      slot.dead = why;
      if (slot.running) this.#finish(slot.running, failure(slot.running, why));
      slot.running = null;
      const i = this.#slots.indexOf(slot);
      if (i < 0) return;
      // a fresh worker takes its place for what is waiting (a spare one stopped on purpose: none)
      if (slot.retired || this.#closed) this.#slots.splice(i, 1);
      else {
        this.#slots.splice(i, 1, this.#start());
        this.#pump();
      }
    };
    worker.on('error', (e) => died(`the dvips converter's thread stopped: ${e.message}`));
    worker.on('exit', (code) => died(`the dvips converter's thread ended (${code})`));
    return slot;
  }

  #message(slot: Slot, m: FromWorker): void {
    if (m.type === 'ready') {
      slot.ready = true;
      slot.idleSince = performance.now();
      this.info ??= { pdf: m.pdf, treesInWorker: m.trees > 0 };
      this.#pump();
    } else if (m.type === 'fs') {
      const p = slot.running;
      let reply: FsReply;
      if (!p || p.id !== m.id || p.done) reply = { value: null, cancelled: true };
      else {
        p.asked.add(`${m.op} ${m.path}`);
        this.counts.asked++;
        try {
          reply = { value: answer(p.files, m.op, m.path) };
        } catch {
          reply = { value: null };
        }
      }
      slot.replies.postMessage(reply);
      Atomics.add(slot.ctl, 0, 1);
      Atomics.notify(slot.ctl, 0);
    } else if (m.type === 'pre-used') {
      const p = slot.running;
      if (p && p.id === m.id) p.asked.add(`${m.op} ${m.path}`);
      this.counts.preAnswered++;
    } else if (m.type === 'done') {
      const p = slot.running;
      slot.running = null;
      slot.idleSince = performance.now();
      if (p && p.id === m.id) {
        if (p.kind === 'page' && !p.done && m.out.status !== 'cancelled') this.#noteAsked(p);
        const now = performance.now();
        this.#finish(p, { ...m.out, ms: { queued: p.startedAt - p.queuedAt, dvips: m.out.ms.dvips, pdf: m.out.ms.pdf, total: now - p.queuedAt } });
      }
      this.#pump();
    }
  }

  #pump(): void {
    for (const s of this.#slots) {
      if (!s.ready || s.running || s.dead || s.retired) continue;
      const p = this.#queue.shift();
      if (!p) break;
      s.running = p;
      p.startedAt = performance.now();
      p.started?.();
      let top: string[] | null = null;
      try {
        top = p.files.list('/p');
      } catch {
        top = null;
      }
      const pre = p.kind === 'page' ? this.#preAnswers(p) : [];
      const msg: ToWorker = { type: 'job', id: p.id, job: p.job, top, ...(p.files.root ? { root: p.files.root } : {}), ...(pre.length > 0 ? { pre } : {}) };
      s.worker.postMessage(msg);
    }
    if (this.#closed) return;
    // More workers while requests wait that no worker starting will take, as many as allowed.
    const live = this.#slots.filter((s) => !s.dead && !s.retired);
    const starting = live.filter((s) => !s.ready).length;
    let wanted = this.#queue.length - starting;
    if (wanted > 0) {
      const w = this.#o.workers ?? 'auto';
      const max = w === 'auto' ? workerAllowance() : Math.max(1, w);
      for (let n = live.length; wanted > 0 && n < max; n++, wanted--) this.#slots.push(this.#start());
    }
    this.#retireLater();
  }

  /**
   * What the last two pages of the same project both asked of this thread (outside the TeX
   * trees: the project's headers, `~/.dvipsrc`, …), answered now from this request's view, which
   * records them as it records the worker's own questions (so a page made with them is checked
   * against them, as with any read). A file read above PRE_READ_BYTES is left to be asked.
   */
  #preAnswers(p: Pending): Array<[FsOp, string, FsReply['value']]> {
    const [a, b] = this.#asked.get(p.files.root ?? '') ?? [];
    if (!a || !b) return [];
    const out: Array<[FsOp, string, FsReply['value']]> = [];
    for (const q of a) {
      if (!b.has(q)) continue;
      const at = q.indexOf(' ');
      const op = q.slice(0, at) as FsOp;
      const path = q.slice(at + 1);
      if (path.startsWith('/t/')) continue;
      try {
        const value = answer(p.files, op, path);
        if (value instanceof Uint8Array && value.length > PRE_READ_BYTES) continue;
        out.push([op, path, value]);
      } catch {
        // asked by the worker, as before
      }
    }
    return out;
  }

  /** A page's questions, for the next pages of its project (`#preAnswers`). */
  #noteAsked(p: Pending): void {
    const root = p.files.root ?? '';
    const last = this.#asked.get(root)?.[0];
    this.#asked.delete(root);
    this.#asked.set(root, last ? [p.asked, last] : [p.asked]);
    for (const k of this.#asked.keys()) {
      if (this.#asked.size <= 8) break;
      this.#asked.delete(k);
    }
  }

  /** Spare workers (beyond the first two) without work for `idleMs` stop. */
  #retireLater(): void {
    if (this.#retireTimer || this.#closed) return;
    const idleMs = this.#o.idleMs ?? 30_000;
    const spare = () => this.#slots.filter((s) => s.ready && !s.running && !s.dead && !s.retired);
    if (this.#slots.length <= KEPT_WORKERS) return;
    this.#retireTimer = setTimeout(() => {
      this.#retireTimer = null;
      const now = performance.now();
      let live = this.#slots.filter((s) => !s.dead && !s.retired).length;
      for (const s of spare()) {
        if (live <= KEPT_WORKERS) break;
        if (now - s.idleSince < idleMs || this.#queue.length > 0) continue;
        s.retired = true;
        live--;
        void s.worker.terminate();
      }
      if (this.#slots.filter((s) => !s.dead && !s.retired).length > KEPT_WORKERS) this.#retireLater();
    }, idleMs);
    this.#retireTimer.unref();
  }
}

function answer(files: ToolWorld, op: FsOp, p: string): FsReply['value'] {
  switch (op) {
    case 'read':
      return files.read(p);
    case 'kind':
      return files.kind(p);
    case 'list':
      return files.list(p);
    case 'denied':
      return files.denied?.(p) ?? null;
  }
}

function base(p: Pending): Omit<DvipsResult, 'status' | 'diagnostics'> {
  const now = performance.now();
  return { pdf: null, log: '', reads: [], denied: [], ms: { queued: (p.startedAt || now) - p.queuedAt, dvips: 0, pdf: 0, total: now - p.queuedAt } };
}

function cancelled(p: Pending): DvipsResult {
  return { ...base(p), status: 'cancelled', diagnostics: [] };
}

function failure(p: Pending, message: string): DvipsResult {
  return { ...base(p), status: 'error', diagnostics: [{ severity: 'error', source: 'converter', message }] };
}

/**
 * A file view without a session: the project folder at /p and the trees at /t/<i> (tests, `tf`).
 * The session's is its Vfs's `view(gen)`.
 */
export function diskView(project: DiskSource, trees: readonly DiskSource[]): ToolWorld {
  const at = (p: string): { disk: DiskSource; rel: string } | null => {
    if (p === '/p' || p.startsWith('/p/')) return { disk: project, rel: p.slice(3) };
    const m = /^\/t\/(\d+)(?:\/(.*))?$/.exec(p);
    const disk = m ? trees[Number(m[1])] : undefined;
    return disk ? { disk, rel: m![2] ?? '' } : null;
  };
  return {
    read: (p) => {
      const a = at(p);
      return a ? a.disk.read(a.rel) : null;
    },
    kind: (p) => {
      const a = at(p);
      return a ? (a.disk.stat(a.rel)?.kind ?? null) : null;
    },
    list: (p) => {
      const a = at(p);
      return a ? a.disk.list(a.rel) : null;
    },
  };
}
