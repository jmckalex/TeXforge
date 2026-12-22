/**
 * One-time preparation in worker threads (docs/10 §3a): the formats, and LuaLaTeX's font cache (its
 * names database and Latin Modern's faces, then each new face a document loads). The core's thread
 * serves every window's session, so a format build or a face's cache made there pauses or slows
 * every window; made in a worker, only the session that needs it waits. Each is made once per
 * process however many ask: a session that asks while one is being made waits for the same one.
 *
 * Two ways in:
 * - a session that needs one (session.ts): `prepareFormat`, `prepareLuaSeed`, `prepareLuaFaces`;
 * - ahead of time (`prepareAhead`, the application's core at start): the formats and font caches
 *   of every engine, in an order, the first at once and the rest when the core has been idle for a
 *   moment and the machine is not busy (or after a while regardless), one at a time on a computer
 *   with little memory, where a session's own request stops a background one (started again
 *   after it), so that memory stays what one build needs.
 *
 * The worker opens the same distribution again from the session's resources (texdist's discovery
 * is cached) and checks that it arrives at the same format key or cache tree. When it cannot (a
 * session given trees of its own: tests, `tf`) or there is no worker file, these return null and
 * the session does the work in its own thread, a slice at a time, as before.
 *
 * What a worker makes is what the session would make: the same code, on the same trees, with the
 * same clock (formats: FORMAT_DATE; font caches: the session's), written to the same places,
 * atomically (FormatCache.put; NodeDisk writes a file under a temporary name and renames it).
 *
 * The worker's file: beside this module from source (`prepare-worker.ts`), beside the bundle in
 * the application (`out/prepare-worker.cjs`, packages/app/bin/build.ts).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { FormatCache, FormatResult } from './format.ts';
import { engineBuildId, formatKey, formatRecipe } from './format.ts';
import { hereFile } from './locate.ts';
import { takeLock } from './prepare-lock.ts';
import type { CacheMiss, FaceRequest, LuaFormat } from './luatex-var.ts';
import type { SessionResources } from './resources.ts';
import type { FormatKind, TexTree } from './tree.ts';
import { formatBuild } from './tree.ts';

export type { FaceRequest } from './luatex-var.ts';

export type PrepareRequest =
  | { job: 'format'; resources: SessionResources; prefer: 'auto' | 'builtin'; kind: FormatKind; key: string | null; cacheDir: string }
  | { job: 'luaseed'; resources: SessionResources; prefer: 'auto' | 'builtin'; dir: string | null; refresh: boolean | null; now: number; cacheDir: string; format: LuaFormat }
  | { job: 'luaface'; resources: SessionResources; prefer: 'auto' | 'builtin'; dir: string; faces: FaceRequest[]; now: number; cacheDir: string; format: LuaFormat }
  | { job: 'xeseed'; resources: SessionResources; prefer: 'auto' | 'builtin' }
  | { job: 'context'; resources: SessionResources; prefer: 'auto' | 'builtin'; dir: string };

/** What a worker posts while it works. */
export type PrepareProgress = { type: 'alias'; id: string } | { type: 'miss'; miss: CacheMiss };

export interface PrepareOutcome {
  ok: boolean;
  ms: number;
  error?: string;
  /** The worker opened other trees than the session's (or none): the session works in its own thread. */
  elsewhere?: boolean;
  /** Nothing was needed (already made). */
  ready?: boolean;
  /** format: the format's bytes, transferred. */
  bytes?: Uint8Array;
  key?: string;
  name?: string;
  /** luaseed: luaotfload saved no names database (luatex-var.ts `namesMissingWords`). */
  namesMissing?: boolean;
  refresh?: boolean;
  /** luaface: the faces whose cache file is there now. */
  made?: string[];
}

/** The worker's file, or null when there is none (then the session works in its own thread). */
export function prepareWorkerFile(): string | null {
  if (process.env.TEXFORGE_PREPARE_WORKER === '0') return null;
  const here = hereFile();
  if (!here) return null;
  const f = here.endsWith('.ts') ? path.join(path.dirname(here), 'prepare-worker.ts') : path.join(path.dirname(here), 'prepare-worker.cjs');
  return fs.existsSync(f) ? f : null;
}

// ------------------------------------------------------------------ activity

let lastActivity = 0;

/** A session did work (a step): background preparation waits until the core has been quiet for a moment. */
export function noteActivity(): void {
  lastActivity = performance.now();
}

/** How long since a session last did work, ms. */
export function quietFor(): number {
  return performance.now() - lastActivity;
}

// ------------------------------------------------------------------ jobs and workers

interface Job {
  id: string;
  req: PrepareRequest;
  /** Started by `prepareAhead`, and no session waits for it: may wait for idle, may be stopped. */
  background: boolean;
  promise: Promise<PrepareOutcome>;
  resolve(o: PrepareOutcome): void;
  listeners: Set<(p: PrepareProgress) => void>;
  worker: Worker | null;
  /** Made without a worker of this module's (XeTeX's font list): never stopped to make room. */
  run?: () => Promise<PrepareOutcome>;
  /** Ids it is known by besides `id` (a background format's key, once the worker has found it). */
  aliases: Set<string>;
  /** Releases the lock between processes (prepare-lock.ts) once taken; set while it is held. */
  unlock?: () => void;
  /** Waiting for another process's lock (or stopped meanwhile: preempt). */
  waiting?: boolean;
}

/**
 * What a job makes, for the lock between processes (prepare-lock.ts): a format of a kind, or
 * LuaLaTeX's, XeTeX's or ConTeXt's caches; coarse (a format's kind, not its key, which a
 * background job finds only in its worker), so that the window's ahead-of-time job and a server's
 * session's job for the same format wait for each other.
 */
export function lockName(req: PrepareRequest): string {
  return req.job === 'format' ? `format-${req.kind}` : req.job === 'luaface' ? 'luaseed' : req.job;
}

/** Workers at once: one on a computer with less than 12 GB (memory as one build needs), else two. */
export function workerLimit(totalBytes = os.totalmem()): number {
  return totalBytes >= 12 * 2 ** 30 ? 2 : 1;
}

const jobs = new Map<string, Job>();
const queue: Job[] = [];
const running = new Set<Job>();

function newJob(id: string, req: PrepareRequest, background: boolean): Job {
  let resolve!: (o: PrepareOutcome) => void;
  const promise = new Promise<PrepareOutcome>((r) => (resolve = r));
  const j: Job = { id, req, background, promise, resolve, listeners: new Set(), worker: null, aliases: new Set() };
  jobs.set(id, j);
  return j;
}

function finish(j: Job, o: PrepareOutcome): void {
  if (j.background) queuedAt = performance.now();
  j.unlock?.();
  delete j.unlock;
  running.delete(j);
  jobs.delete(j.id);
  for (const a of j.aliases) if (jobs.get(a) === j) jobs.delete(a);
  j.worker = null;
  j.resolve(o);
  pump();
}

function start(j: Job, file: string): void {
  running.add(j);
  if (j.unlock) {
    launch(j, file);
    return;
  }
  // first the lock between processes: another TeXforge making the same thing is waited for
  j.waiting = true;
  void takeLock(j.req.resources.dataDir, lockName(j.req)).then((unlock) => {
    const live = j.waiting && running.has(j);
    j.waiting = false;
    if (!live) {
      // stopped meanwhile (preempted, or every job forgotten)
      unlock();
      return;
    }
    j.unlock = unlock;
    launch(j, file);
  });
}

function launch(j: Job, file: string): void {
  if (j.run) {
    // Made in this thread's way (XeTeX's font list has a worker and a registry of its own: xetex-seed.ts).
    const t0 = performance.now();
    j.run().then(
      (o) => finish(j, o),
      (e: unknown) => finish(j, { ok: false, ms: performance.now() - t0, error: e instanceof Error ? e.message : String(e) }),
    );
    return;
  }
  let w: Worker;
  try {
    // The bundle's code is read and evaluated rather than the file named: that works inside
    // app.asar too (as the application's other workers do). Source runs as it is (Node strips the types).
    w = file.endsWith('.ts') ? new Worker(file, { workerData: j.req, name: 'texforge-prepare' }) : new Worker(fs.readFileSync(file, 'utf8'), { eval: true, workerData: j.req, name: 'texforge-prepare' });
  } catch (e) {
    finish(j, { ok: false, ms: 0, elsewhere: true, error: `the preparation thread could not start: ${(e as Error).message}` });
    return;
  }
  j.worker = w;
  let done = false;
  w.on('message', (m: PrepareProgress | { type: 'done'; outcome: PrepareOutcome }) => {
    if (j.worker !== w) return; // stopped to make room (preempt)
    if (m.type === 'done') {
      done = true;
      finish(j, m.outcome);
      void w.terminate();
    } else if (m.type === 'alias') {
      // A background job's key, found by the worker: a session asking for it now waits for this one.
      if (!jobs.has(m.id)) {
        jobs.set(m.id, j);
        j.aliases.add(m.id);
      }
    } else for (const l of j.listeners) l(m);
  });
  w.once('error', (e) => {
    if (done || j.worker !== w) return;
    done = true;
    finish(j, { ok: false, ms: 0, elsewhere: true, error: `the preparation thread stopped: ${e.message}` });
  });
  w.once('exit', (code) => {
    if (done || j.worker !== w) return;
    done = true;
    finish(j, { ok: false, ms: 0, elsewhere: true, error: `the preparation thread ended (${code})` });
  });
}

/** Stop a background job to make room (a computer with little memory): it goes back to the front of the queue. */
function preempt(j: Job): void {
  const w = j.worker;
  if (!w && !j.waiting) return;
  j.worker = null;
  j.waiting = false;
  j.unlock?.();
  delete j.unlock;
  running.delete(j);
  queue.unshift(j);
  if (w) void w.terminate();
}

/**
 * A job a session waits for, started at once (or the one already asked for). On a computer with
 * little memory a background job running then is stopped first, and started again afterwards.
 */
function sessionJob(id: string, req: PrepareRequest, listen?: (p: PrepareProgress) => void): Promise<PrepareOutcome> | null {
  const file = prepareWorkerFile();
  if (!file) return null;
  let j = jobs.get(id);
  if (j) {
    j.background = false;
    const q = queue.indexOf(j);
    if (q >= 0) {
      queue.splice(q, 1);
      makeRoom();
      start(j, file);
    }
  } else {
    j = newJob(id, req, false);
    makeRoom();
    start(j, file);
  }
  if (listen) j.listeners.add(listen);
  return j.promise;
}

function makeRoom(): void {
  if (running.size < workerLimit()) return;
  const bg = [...running].find((r) => r.background && !r.run);
  if (bg) preempt(bg);
}

// ------------------------------------------------------------------ the background queue

/** How long the core must have been quiet before a background job starts, and the longest it waits for a quiet machine. */
export const AHEAD_QUIET_MS = 1500;
export const AHEAD_MAX_WAIT_MS = 30_000;
let timer: ReturnType<typeof setTimeout> | null = null;
/** When the queue last moved (a background job started or finished): the longest wait counts from then. */
let queuedAt = 0;
let firstAtOnce = false;
let maxWaitMs = AHEAD_MAX_WAIT_MS;

/** The machine is not busy: its load per core is under 0.6 (macOS and Linux; Windows has no load average and counts as quiet). */
function machineQuiet(): boolean {
  const cores = os.availableParallelism?.() ?? os.cpus().length;
  return os.loadavg()[0]! / Math.max(1, cores) < 0.6;
}

function pump(): void {
  if (timer) return;
  if (queue.length === 0) return;
  const file = prepareWorkerFile();
  if (!file && !queue[0]!.run) {
    finish(queue.shift()!, { ok: false, ms: 0, elsewhere: true, error: 'no preparation thread' });
    pump();
    return;
  }
  const now = performance.now();
  const next = queue[0]!;
  const quiet = now - lastActivity >= AHEAD_QUIET_MS && (machineQuiet() || now - queuedAt >= maxWaitMs);
  if (running.size < workerLimit() && (firstAtOnce || quiet)) {
    firstAtOnce = false;
    queue.shift();
    queuedAt = now;
    start(next, file ?? '');
    if (running.size < workerLimit()) pump();
    return;
  }
  timer = setTimeout(() => {
    timer = null;
    pump();
  }, 500);
  timer.unref?.();
}

/** What `prepareAhead` can make. */
export type AheadItem = 'latex' | 'lualatex' | 'luaseed' | 'xelatex' | 'xeseed' | 'dvilatex' | 'plain' | 'xetex';

/** The default order: pdfLaTeX's format first (most documents), then LuaLaTeX's, XeLaTeX's, and the dvips route's. */
export const AHEAD_ORDER: readonly AheadItem[] = ['latex', 'lualatex', 'luaseed', 'xelatex', 'xeseed', 'dvilatex'];

/**
 * Make what the engines need before any document asks (the application's core at start): each
 * item a background job, in order; the first starts at once (unless `atOnce` is false), the others when the core has been
 * quiet for AHEAD_QUIET_MS and the machine is not busy, or `maxWaitMs` (AHEAD_MAX_WAIT_MS) after
 * the one before regardless. What is made already costs a worker's look (the distribution opened, a file or two
 * read), nothing more. A session asking for one waits for it (and on a computer with little
 * memory stops any other running). Resolves when all have finished; never rejects.
 */
export function prepareAhead(o: { resources: SessionResources; prefer?: 'auto' | 'builtin'; items?: readonly AheadItem[]; now?: number; atOnce?: boolean; maxWaitMs?: number }): Promise<Array<{ item: AheadItem; outcome: PrepareOutcome }>> {
  maxWaitMs = o.maxWaitMs ?? AHEAD_MAX_WAIT_MS;
  const prefer = o.prefer ?? (process.env.TEXFORGE_TREE === 'builtin' ? 'builtin' : 'auto');
  const cacheDir = path.join(o.resources.dataDir, 'texmf-var', 'formats');
  const items = o.items ?? AHEAD_ORDER;
  firstAtOnce = o.atOnce !== false && queue.length === 0 && running.size === 0;
  queuedAt = performance.now();
  const promises = new Map<AheadItem, Promise<PrepareOutcome>>();
  const enqueue = (item: AheadItem): Promise<PrepareOutcome> => {
    const id = `ahead:${item}:${o.resources.dataDir}`;
    const known = jobs.get(id);
    if (known) return known.promise;
    const req: PrepareRequest =
      item === 'luaseed'
        ? { job: 'luaseed', resources: o.resources, prefer, dir: null, refresh: null, now: o.now ?? 1735732800, cacheDir, format: 'lualatex' }
        : item === 'xeseed'
          ? { job: 'xeseed', resources: o.resources, prefer }
          : { job: 'format', resources: o.resources, prefer, kind: item, key: null, cacheDir };
    const j = newJob(id, req, true);
    if (item === 'xeseed') j.run = () => xeSeedAhead(o.resources, prefer);
    queue.push(j);
    pump();
    return j.promise;
  };
  for (const item of items) {
    // LuaLaTeX's seeding run needs its format: queued once the format is made (not made twice).
    const before = item === 'luaseed' ? promises.get('lualatex') : undefined;
    promises.set(item, before ? before.then(() => enqueue(item)) : enqueue(item));
  }
  return Promise.all(items.map((item) => promises.get(item)!.then((outcome) => ({ item, outcome }))));
}

/** XeTeX's font list ahead of time, through xetex-seed.ts (its own worker; a session opened meanwhile waits for the same run). */
async function xeSeedAhead(resources: SessionResources, prefer: 'auto' | 'builtin'): Promise<PrepareOutcome> {
  const { prepareXeTeXFonts } = await import('./xetex-seed.ts');
  const r = await prepareXeTeXFonts({ resources, prefer });
  return r === 'ready' ? { ok: true, ms: 0, ready: true } : { ok: r.ok, ms: r.ms, ...(r.error ? { error: r.error } : {}) };
}

// ------------------------------------------------------------------ what sessions ask for

/** A preparation that did not happen in a worker: work in the session's own thread instead (`elsewhere`), or this failure. */
export class PrepareFailed extends Error {
  readonly elsewhere: boolean;
  readonly namesMissing: boolean;
  constructor(o: PrepareOutcome) {
    super(o.error ?? 'the preparation failed');
    this.elsewhere = o.elsewhere === true;
    this.namesMissing = o.namesMissing === true;
  }
}

/**
 * A format for `tree` (trees opened by openDistribution from `resources`), made in a worker and put
 * in `cache`; or the one being made. Null when there is no worker. Rejects with PrepareFailed.
 */
export function prepareFormat(o: { tree: TexTree; kind: FormatKind; cache: FormatCache; resources: SessionResources }): Promise<FormatResult> | null {
  const recipe = formatRecipe(o.kind);
  const key = formatKey(o.tree, recipe, engineBuildId(o.resources.engineDir, formatBuild(o.kind)));
  const p = sessionJob(`format:${key}`, { job: 'format', resources: o.resources, prefer: o.tree.kind === 'builtin' ? 'builtin' : 'auto', kind: o.kind, key, cacheDir: o.cache.dir });
  if (!p) return null;
  return p.then((r) => {
    if (r.ok && r.key === key) {
      const bytes = r.bytes ?? o.cache.get(key, recipe.name);
      if (bytes) return { kind: o.kind, name: recipe.name, key, bytes, log: '', ms: r.ms, cached: r.ready === true };
    }
    throw new PrepareFailed(r.ok ? { ok: false, ms: r.ms, elsewhere: true, error: 'the preparation thread made another format' } : r);
  });
}

/**
 * A LuaTeX cache tree `dir` for `tree` (the format of `format`, default lualatex, mounted and in
 * `cache`), seeded or brought up to date in a worker (luatex-var.ts `LuaVarSeed`); `onMiss` hears
 * each cache file the seeding run builds. Null when there is no worker. Rejects with PrepareFailed.
 */
export function prepareLuaSeed(o: { tree: TexTree; dir: string; refresh: boolean; now: number; resources: SessionResources; cacheDir: string; onMiss?: (m: CacheMiss) => void; format?: LuaFormat }): Promise<PrepareOutcome> | null {
  const listen = o.onMiss ? (p: PrepareProgress) => p.type === 'miss' && o.onMiss!(p.miss) : undefined;
  const p = sessionJob(`luaseed:${o.dir}`, { job: 'luaseed', resources: o.resources, prefer: o.tree.kind === 'builtin' ? 'builtin' : 'auto', dir: o.dir, refresh: o.refresh, now: o.now, cacheDir: o.cacheDir, format: o.format ?? 'lualatex' }, listen);
  if (!p) return null;
  return p.then((r) => {
    if (r.ok) return r;
    throw new PrepareFailed(r);
  });
}

/**
 * The caches of faces a LuaLaTeX (or plain LuaTeX: `format`) run is about to build
 * (conductor/face-work.ts), made in a worker in the cache tree `dir`. Null when there is no
 * worker. Resolves with the faces whose cache file is there now; rejects with PrepareFailed.
 */
export function prepareLuaFaces(o: { tree: TexTree; dir: string; faces: FaceRequest[]; now: number; resources: SessionResources; cacheDir: string; format?: LuaFormat }): Promise<string[]> | null {
  const id = `luaface:${o.dir}:${o.faces.map((f) => f.face).join(',')}`;
  const p = sessionJob(id, { job: 'luaface', resources: o.resources, prefer: o.tree.kind === 'builtin' ? 'builtin' : 'auto', dir: o.dir, faces: o.faces, now: o.now, cacheDir: o.cacheDir, format: o.format ?? 'lualatex' });
  if (!p) return null;
  return p.then((r) => {
    if (r.ok) return r.made ?? [];
    throw new PrepareFailed(r);
  });
}

/**
 * ConTeXt LMTX's cache tree `dir` for `tree` (context-var.ts: the file database and the format),
 * made in a worker. Null when there is no worker. Rejects with PrepareFailed.
 */
export function prepareContext(o: { tree: TexTree; dir: string; resources: SessionResources }): Promise<PrepareOutcome> | null {
  const p = sessionJob(`context:${o.dir}`, { job: 'context', resources: o.resources, prefer: o.tree.kind === 'builtin' ? 'builtin' : 'auto', dir: o.dir });
  if (!p) return null;
  return p.then((r) => {
    if (r.ok) return r;
    throw new PrepareFailed(r);
  });
}

/** Forget every job (tests). Running workers are stopped. */
export function resetPreparation(): void {
  for (const j of running) {
    void j.worker?.terminate();
    j.waiting = false;
    j.unlock?.();
  }
  running.clear();
  queue.length = 0;
  jobs.clear();
  if (timer) clearTimeout(timer);
  timer = null;
}
