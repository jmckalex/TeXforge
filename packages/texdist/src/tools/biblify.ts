/**
 * biblify (handover/biblify.md): the bibliography program that runs BibTeX's, biber's and
 * citeproc-lua's jobs, compiled to WebAssembly (`biblify.wasm`, engines/scripts/build-biblify.sh).
 * It reproduces `bibtex` 0.99d byte for byte, `bibtexu` and `bibtex8`, `biber` 2.21 (biblatex
 * 3.21's control files, version 3.11) and `citeproc-lua` 0.8.2.
 *
 * The module does no I/O of its own: a run is one request (the tool, the job, options), and the
 * module asks for every file it reads through four functions, which are answered here from the
 * run's world (`biblifyFiles`), so the project, its overlay, the trees and the rules for files
 * outside the project apply exactly as they do to the engines: a file the world does not give is
 * missing for biblify too, and one not allowed is reported (`needs: 'outside-file'`). What the run
 * writes comes back as bytes and goes into the generation as any tool's outputs; an output that
 * would leave the project folder is refused.
 *
 * Lookups (`find`) are kpathsea's, done by texdist's `Kpse` over the session's generated
 * texmf.cnf: BIBINPUTS and BSTINPUTS for BibTeX (progname `bibtex`), kpsewhich's own choice by
 * suffix for biber (progname `biber`), TEXINPUTS for CSL styles, locales and data (progname
 * `citeproc-lua`). The trees' ls-R files are read once per process and tree fingerprint, keeping
 * only the names these programs look for (`BIBLIOGRAPHY_SUFFIXES`).
 *
 * Running: one worker thread per process (`BiblifyRunner`, biblify-worker.ts) serves every
 * session, one run at a time, on an instance kept between runs and replaced after a trap. The
 * module is compiled once per process; the thread and its instance are let go after a quiet
 * period (`idleMs`) and made again by the next run.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageChannel, Worker } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import type { Cnf } from '../cnf.ts';
import { candidateNames, formatById, formatOfName, Kpse } from '../kpse.ts';
import type { FormatInfo } from '../kpse.ts';
import { parseLsR } from '../lsr.ts';
import type { LsRIndex } from '../lsr.ts';
import type { TreeEntry, TreeSet } from '../trees.ts';
import { projectRelative, toolPath } from './aux.ts';
import type { BiblifyAnswer, BiblifyQuestion, BiblifyWorkerSetup, FromBiblifyWorker, ToBiblifyWorker } from './biblify-worker.ts';
import type { ToolWorld } from './wasm.ts';

/** Which program a run reproduces. */
export type BiblifyMode = 'bibtex' | 'bibtexu' | 'bibtex8' | 'biber' | 'csl';

export interface BiblifyRequest {
  mode: BiblifyMode;
  /** The tool's argument: the job (`paper`, `sub/paper`), relative to /p. */
  job: string;
  /** Options as the tool's command line gives them (`-min-crossrefs=3`, `--sortlocale=de`). */
  args?: string[];
  /** What biber writes as the date at the top of its log. Default: now, as `date` would. */
  localTime?: string;
}

/** What the module returned, decoded. */
export interface BiblifyResponse {
  status: number;
  /** Files written, by name relative to the job's directory (/p), in order. */
  files: Array<[string, Uint8Array]>;
  /** Files to remove (biber removes the `.bbl` of a malformed control file). */
  remove: string[];
  stdout: Uint8Array;
  stderr: Uint8Array;
  /** biblify's own notes where it knowingly departs from the program (`severity code: message`). */
  departures: string[];
}

/** The answers to the module's questions (biblify-worker.ts), on the calling thread. */
export interface BiblifyFiles {
  read(path: string): Uint8Array | 'unreadable' | null;
  kind(path: string): 'file' | 'dir' | null;
  /** kpathsea's answer: 0 BIBINPUTS (`.bib`), 1 BSTINPUTS (`.bst`), 2 the format kpsewhich takes from the suffix. */
  find(kind: number, name: string): string | null;
  list(dir: string): string[] | null;
}

/** A run that did not produce a response: the module trapped, or its thread stopped. */
export class BiblifyFailure extends Error {
  readonly cancelled: boolean;
  constructor(message: string, cancelled = false) {
    super(message);
    this.name = 'BiblifyFailure';
    this.cancelled = cancelled;
  }
}

export interface BiblifyRunnerOptions {
  /** The worker's file. Default: biblify-worker.ts beside this file, or biblify-worker.cjs beside the bundle. */
  workerFile?: string | null;
  /** The thread and its instance are let go after this long without a run. Default 60 s. */
  idleMs?: number;
  /** A run taking longer is stopped (its thread terminated). Default 120 s, as native biber's limit. */
  timeoutMs?: number;
  /** An instance whose memory is above this after a run is replaced. Default 256 MiB. */
  maxMemoryBytes?: number;
  /** The thread's stack. Default 64 MiB (an infinitely recursive `.bst` must reach biblify's own limit). */
  stackSizeMb?: number;
}

/** This module's own file, from its ES module URL or, in the application's bundle, `__filename`. */
function hereFile(): string | null {
  try {
    const u = import.meta.url as string | undefined;
    if (typeof u === 'string' && u.startsWith('file:')) return fileURLToPath(u);
  } catch {
    // not an ES module
  }
  return typeof __filename === 'string' ? __filename : null;
}

/** The worker's file: from source biblify-worker.ts here; in the application out/biblify-worker.cjs beside out/core.cjs. */
export function biblifyWorkerFile(): string | null {
  const here = hereFile();
  if (!here) return null;
  const f = here.endsWith('.ts') ? nodePath.join(nodePath.dirname(here), 'biblify-worker.ts') : nodePath.join(nodePath.dirname(here), 'biblify-worker.cjs');
  return fs.existsSync(f) ? f : null;
}

interface Pending {
  id: number;
  request: string;
  files: BiblifyFiles;
  resolve(r: { body: ArrayBuffer; ms: number }): void;
  reject(e: unknown): void;
  /** What answering threw (the run's world refused): rethrown to the caller. */
  threw?: unknown;
  timer?: NodeJS.Timeout;
}

interface Slot {
  worker: Worker;
  ctl: Int32Array;
  replies: MessagePort;
  dead: string | null;
}

/** What the runner has done, for tests and measurements. */
export interface BiblifyStats {
  runs: number;
  /** Threads started (each compiles nothing: the module is shared). */
  threads: number;
  /** Runs that started on a fresh instance. */
  freshInstances: number;
  failures: number;
  /** The instance's memory after the last run, and the most seen. */
  memoryBytes: number;
  peakMemoryBytes: number;
  /** Questions answered for the module. */
  questions: number;
}

/**
 * biblify.wasm compiled once, run in one worker thread, one request at a time. `biblifyRunner()`
 * gives the process's runner for a module file; sessions share it.
 */
export class BiblifyRunner {
  readonly wasmFile: string;
  readonly idleMs: number;
  readonly timeoutMs: number;
  readonly maxMemoryBytes: number;
  readonly stackSizeMb: number;
  readonly #workerFile: string | null;
  #module: WebAssembly.Module | null = null;
  #slot: Slot | null = null;
  #queue: Pending[] = [];
  #running: Pending | null = null;
  #idle: NodeJS.Timeout | null = null;
  #nextId = 1;
  readonly stats: BiblifyStats = { runs: 0, threads: 0, freshInstances: 0, failures: 0, memoryBytes: 0, peakMemoryBytes: 0, questions: 0 };

  constructor(wasmFile: string, options: BiblifyRunnerOptions = {}) {
    this.wasmFile = wasmFile;
    this.#workerFile = options.workerFile === undefined ? biblifyWorkerFile() : options.workerFile;
    this.idleMs = options.idleMs ?? 60_000;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.maxMemoryBytes = options.maxMemoryBytes ?? 256 * 1024 * 1024;
    this.stackSizeMb = options.stackSizeMb ?? 64;
  }

  /** Whether the module and the worker's file are there. */
  available(): boolean {
    return fs.existsSync(this.wasmFile) && this.#workerFile !== null;
  }

  /** Whether a thread (with its instance) is alive now. */
  get live(): boolean {
    return this.#slot !== null && this.#slot.dead === null;
  }

  /** Runs `request`, answering the module's questions from `files`. */
  async run(request: BiblifyRequest, files: BiblifyFiles): Promise<BiblifyResponse & { ms: number }> {
    const json = JSON.stringify({
      mode: request.mode,
      job: request.job,
      localTime: request.localTime ?? biberDate(new Date()),
      tex: true,
      ...(request.args && request.args.length > 0 ? { args: request.args } : {}),
    });
    const r = await new Promise<{ body: ArrayBuffer; ms: number }>((resolve, reject) => {
      this.#queue.push({ id: this.#nextId++, request: json, files, resolve, reject });
      this.#pump();
    });
    return { ...decodeResponse(r.body), ms: r.ms };
  }

  /** Let the thread go now (tests; the idle timer does this by itself). */
  async release(): Promise<void> {
    if (this.#idle) clearTimeout(this.#idle);
    this.#idle = null;
    const s = this.#slot;
    this.#slot = null;
    if (s && !s.dead) {
      s.dead = 'released';
      s.replies.close();
      await s.worker.terminate();
    }
  }

  #compiled(): WebAssembly.Module {
    this.#module ??= new WebAssembly.Module(fs.readFileSync(this.wasmFile));
    return this.#module;
  }

  #start(): Slot {
    if (!this.#workerFile) throw new BiblifyFailure("biblify's worker file is missing");
    const ctl = new SharedArrayBuffer(4);
    const channel = new MessageChannel();
    const setup: BiblifyWorkerSetup = { module: this.#compiled(), ctl, replies: channel.port2, maxMemoryBytes: this.maxMemoryBytes };
    const options = { workerData: setup, transferList: [channel.port2], name: 'texforge-biblify', resourceLimits: { stackSizeMb: this.stackSizeMb } };
    // The bundle's code is read and evaluated rather than the file named: that works inside app.asar
    // too, as the application's other workers do. Source runs as it is.
    const worker = this.#workerFile.endsWith('.ts') ? new Worker(this.#workerFile, options) : new Worker(fs.readFileSync(this.#workerFile, 'utf8'), { ...options, eval: true });
    worker.unref();
    const slot: Slot = { worker, ctl: new Int32Array(ctl), replies: channel.port1, dead: null };
    this.stats.threads++;
    worker.on('message', (m: FromBiblifyWorker) => this.#message(slot, m));
    const died = (why: string) => {
      if (slot.dead) return;
      slot.dead = why;
      if (this.#slot === slot) this.#slot = null;
      const p = this.#running;
      if (p) {
        this.#running = null;
        this.#settle(p, null, new BiblifyFailure(why));
      }
      this.#pump();
    };
    worker.on('error', (e) => died(`biblify's thread stopped: ${e.message}`));
    worker.on('exit', (code) => died(`biblify's thread ended (${code})`));
    return slot;
  }

  #message(slot: Slot, m: FromBiblifyWorker): void {
    const p = this.#running;
    if (m.type === 'fs') {
      let answer: BiblifyAnswer;
      if (!p || p.id !== m.id || p.threw !== undefined) answer = { value: null, cancelled: true };
      else {
        this.stats.questions++;
        try {
          answer = { value: ask(p.files, m.q) };
        } catch (e) {
          p.threw = e;
          answer = { value: null, cancelled: true };
        }
      }
      slot.replies.postMessage(answer);
      Atomics.add(slot.ctl, 0, 1);
      Atomics.notify(slot.ctl, 0);
      return;
    }
    if (!p || p.id !== m.id) return;
    this.#running = null;
    this.stats.runs++;
    if (m.type === 'done') {
      if (m.fresh) this.stats.freshInstances++;
      this.stats.memoryBytes = m.memoryBytes;
      this.stats.peakMemoryBytes = Math.max(this.stats.peakMemoryBytes, m.memoryBytes);
      this.#settle(p, { body: m.body, ms: m.ms }, null);
    } else {
      this.stats.failures++;
      this.#settle(p, null, p.threw !== undefined ? p.threw : new BiblifyFailure(`biblify stopped: ${m.message}`, m.cancelled));
    }
    this.#pump();
  }

  #settle(p: Pending, ok: { body: ArrayBuffer; ms: number } | null, err: unknown): void {
    if (p.timer) clearTimeout(p.timer);
    if (ok) p.resolve(ok);
    else p.reject(err);
  }

  #pump(): void {
    if (this.#running) return;
    const p = this.#queue.shift();
    if (!p) {
      this.#armIdle();
      return;
    }
    if (this.#idle) clearTimeout(this.#idle);
    this.#idle = null;
    let slot: Slot;
    try {
      slot = this.#slot && !this.#slot.dead ? this.#slot : (this.#slot = this.#start());
    } catch (e) {
      p.reject(e);
      this.#pump();
      return;
    }
    this.#running = p;
    p.timer = setTimeout(() => {
      if (this.#running !== p) return;
      // A run that never ends (a style that loops): the thread is stopped, and a fresh one serves the next.
      this.#running = null;
      this.stats.failures++;
      this.#settle(p, null, new BiblifyFailure(`biblify did not finish within ${Math.round(this.timeoutMs / 1000)} s and was stopped`));
      if (this.#slot === slot) this.#slot = null;
      slot.dead = 'timed out';
      slot.replies.close();
      void slot.worker.terminate();
      this.#pump();
    }, this.timeoutMs);
    p.timer.unref?.();
    slot.worker.postMessage({ type: 'run', id: p.id, request: p.request } satisfies ToBiblifyWorker);
  }

  #armIdle(): void {
    if (this.#idle || !this.#slot) return;
    this.#idle = setTimeout(() => {
      this.#idle = null;
      if (this.#running || this.#queue.length > 0) return;
      void this.release();
    }, this.idleMs);
    this.#idle.unref?.();
  }
}

function ask(files: BiblifyFiles, q: BiblifyQuestion): BiblifyAnswer['value'] {
  switch (q.op) {
    case 'read':
      return files.read(q.path);
    case 'kind':
      return files.kind(q.path);
    case 'list':
      return files.list(q.path);
    case 'find':
      return files.find(q.kind, q.path);
  }
}

const runners = new Map<string, BiblifyRunner>();

/** The process's runner for `wasmFile` (one thread for every session). */
export function biblifyRunner(wasmFile: string, options: BiblifyRunnerOptions = {}): BiblifyRunner {
  let r = runners.get(wasmFile);
  if (!r) runners.set(wasmFile, (r = new BiblifyRunner(wasmFile, options)));
  return r;
}

/** The response buffer (biblify-wasm's `Response::encode`). */
export function decodeResponse(buf: ArrayBuffer): BiblifyResponse {
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  const dec = new TextDecoder();
  let o = 0;
  const u32 = () => {
    const v = dv.getUint32(o, true);
    o += 4;
    return v;
  };
  const blob = () => {
    const n = u32();
    const b = u8.slice(o, o + n);
    o += n;
    return b;
  };
  const status = dv.getInt32(o, true);
  o += 4;
  const files: Array<[string, Uint8Array]> = [];
  for (let i = u32(); i > 0; i--) files.push([dec.decode(blob()), blob()]);
  const remove: string[] = [];
  for (let i = u32(); i > 0; i--) remove.push(dec.decode(blob()));
  const stdout = blob();
  const stderr = blob();
  const departures: string[] = [];
  for (let i = u32(); i > 0; i--) departures.push(dec.decode(blob()));
  return { status, files, remove, stdout, stderr, departures };
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The date at the top of biber's log, local time, as `date '+%a %b %e, %Y, %H:%M:%S'` prints it. */
export function biberDate(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2, ' ')}, ${d.getFullYear()}, ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

// ---- lookups ------------------------------------------------------------------------------------

/**
 * The suffixes of the names biblify looks up in the trees: databases and styles (BibTeX, biber),
 * CSL styles, locales and data (citeproc-lua). A tree's ls-R is kept with only these names.
 */
export const BIBLIOGRAPHY_SUFFIXES = ['.bib', '.bst', '.csl', '.xml', '.json', '.yaml', '.yml', '.bltxml', '.ris'] as const;

const indexes = new Map<string, LsRIndex>();

/** A tree's ls-R with only the bibliography names, read once per process and tree fingerprint. */
export function bibliographyIndex(tree: Pick<TreeEntry, 'fingerprint' | 'source'>): LsRIndex | null {
  const hit = indexes.get(tree.fingerprint);
  if (hit) return hit;
  const bytes = tree.source.read('ls-R');
  if (!bytes) return null;
  const wanted = (name: string) => BIBLIOGRAPHY_SUFFIXES.some((s) => name.endsWith(s));
  const index = parseLsR(new TextDecoder().decode(bytes), undefined, wanted);
  // A few trees per process (a TeX Live, a home tree, the per-user tree, perhaps an older one).
  if (indexes.size >= 8) indexes.delete(indexes.keys().next().value!);
  indexes.set(tree.fingerprint, index);
  return index;
}

/** The kpathsea of each mode's program over the session's trees (`BiblifyLookups.kpse`). */
export class BiblifyLookups {
  readonly trees: TreeSet;
  readonly #cnfs = new Map<string, Cnf>();

  constructor(trees: TreeSet) {
    this.trees = trees;
  }

  #cnf(progname: string): Cnf {
    let c = this.#cnfs.get(progname);
    if (!c) this.#cnfs.set(progname, (c = this.trees.engineCnf(progname)));
    return c;
  }

  /** kpathsea for `progname` over `world`, with the trees' indexes kept between runs. */
  kpse(world: ToolWorld, progname: string): Kpse {
    const trees = this.trees.trees;
    return new Kpse(world, this.#cnf(progname), {
      lsR: (root) => {
        const m = /^\/t\/(\d+)$/.exec(root);
        const t = m ? trees[Number(m[1])] : undefined;
        if (!t) return undefined;
        return t.hasLsR ? bibliographyIndex(t) : null;
      },
    });
  }
}

/** The kpathsea program name of each mode (texmf.cnf's `.progname` values). */
export function prognameOf(mode: BiblifyMode): string {
  return mode === 'biber' ? 'biber' : mode === 'csl' ? 'citeproc-lua' : mode;
}

/** A run's answers from its world, and what it read and was refused. */
export interface WorldFiles extends BiblifyFiles {
  /** Project files read (engine paths), in order. */
  readonly reads: string[];
  /** Host paths outside the project that exist and may not be read. */
  readonly denied: Set<string>;
}

/**
 * The module's paths in the world: relative names from /p (a climbing one continues from the
 * project folder, as the world resolves '/p/../x'), `~/…` from the user's home, engine paths
 * (/p, /t/n) and host paths as they are; a host path inside the project folder is the project's.
 */
export function worldPathOf(world: Pick<ToolWorld, 'root'>, name: string): string | null {
  const root = world.root;
  if (root && (name === root || name.startsWith(root + '/'))) return '/p' + name.slice(root.length);
  if (/^[A-Za-z]:/.test(name)) return null;
  if (name.startsWith('/') || name === '~' || name.startsWith('~/')) return toolPath(name);
  const out: string[] = [];
  let climbs = 0;
  for (const seg of name.split(/[/\\]/)) {
    if (seg === '' || seg === '.') continue;
    if (seg !== '..') out.push(seg);
    else if (out.length > 0) out.pop();
    else climbs++;
  }
  if (climbs === 0) return out.length === 0 ? '/p' : `/p/${out.join('/')}`;
  // A name that climbs out of /p: the world continues from the project folder ('/p/../x').
  return `/p/${'../'.repeat(climbs)}${out.join('/')}`;
}

/** The answers to a run's questions from `world`, with `kpse` for the program's lookups. */
export function biblifyFiles(world: ToolWorld, kpse: Kpse, mode: BiblifyMode): WorldFiles {
  const reads: string[] = [];
  const seen = new Set<string>();
  const denied = new Set<string>();
  const absent = (p: string) => {
    const d = world.denied?.(p) ?? null;
    if (d) denied.add(d);
  };
  const note = (p: string) => {
    if (p.startsWith('/p/') && !seen.has(p)) {
      seen.add(p);
      reads.push(p);
    }
  };
  const formatFor = (kind: number, name: string): FormatInfo => (kind === 0 ? formatById(6)! : kind === 1 ? formatById(7)! : formatOfName(name));
  return {
    reads,
    denied,
    read(path) {
      const p = worldPathOf(world, path);
      if (!p) return null;
      const b = world.read(p);
      if (b) {
        note(p);
        return b;
      }
      const k = world.kind(p);
      if (k === 'dir') return 'unreadable';
      absent(p);
      return null;
    },
    kind(path) {
      const p = worldPathOf(world, path);
      if (!p) return null;
      const k = world.kind(p);
      if (k === 'file') note(p);
      if (!k) absent(p);
      return k;
    },
    list(dir) {
      const p = worldPathOf(world, dir === '' ? '.' : dir);
      return p ? world.list(p) : null;
    },
    find(kind, name) {
      const format = formatFor(kind, name);
      // An absolute, `~` or explicitly relative name is not searched for (kpathsea's absolute_p): it
      // is looked at where it says, which may be outside the project.
      if (name.startsWith('/') || name.startsWith('~') || name.startsWith('./') || name.startsWith('../')) {
        const names = candidateNames(name, format);
        for (const n of names) {
          const p = worldPathOf(world, n);
          if (p && world.kind(p) === 'file') return n.startsWith('~') ? p : n;
        }
        const first = names[0] ? worldPathOf(world, names[0]) : null;
        if (first) absent(first);
        return null;
      }
      // A plain name: the project's own, then the other folders searched (ToolWorld.also), then
      // kpathsea's path, which has the project (.) and the trees.
      for (const dir of world.also ? ['', ...world.also] : []) {
        for (const n of candidateNames(name, format)) {
          const at = dir === '' ? n : `${dir}/${n}`;
          const p = worldPathOf(world, at);
          if (p && world.kind(p) === 'file') return at;
        }
      }
      const found = kpse.findOne(name, format);
      if (!found) return null;
      // A project file by its name in the project, as kpathsea's `.` gives it; a tree's by engine path.
      return found.startsWith('/p/') ? found.slice(3) : found;
    },
  };
}

/** biblify for one session: the process's runner, and the session's trees for its lookups. */
export class Biblify {
  readonly runner: BiblifyRunner;
  readonly lookups: BiblifyLookups;
  constructor(runner: BiblifyRunner, lookups: BiblifyLookups) {
    this.runner = runner;
    this.lookups = lookups;
  }
  run(world: ToolWorld, request: BiblifyRequest): Promise<BiblifyRun> {
    return runBiblify(this.runner, this.lookups, world, request);
  }
}

/**
 * biblify's notes where it knowingly departs from the program (`severity code: message`, with
 * indented notes) as diagnostics: errors and warnings as they are, notes as information.
 */
export function departureDiagnostics(lines: readonly string[]): string[] {
  return lines.map((l) => {
    const m = /^(note|warning|error) ([^:\s]+): ([\s\S]*)$/.exec(l);
    if (!m) return `info: ${l}`;
    const severity = m[1] === 'note' ? 'info' : m[1];
    return `${severity}: ${m[3]!.replace(/\n\s*/g, ' ')}`;
  });
}

/** What a run in a world produced, in the world's terms. */
export interface BiblifyRun {
  status: number;
  /** Files written or removed under /p (engine paths; null: removed), only those that changed. */
  outputs: Map<string, Uint8Array | null>;
  /** Every file the run wrote under /p, changed or not. */
  files: Map<string, Uint8Array>;
  /** stdout then stderr, as text. */
  log: string;
  stdout: string;
  departures: string[];
  /** Outputs not taken: names that leave the project folder. */
  refused: string[];
  reads: string[];
  denied: string[];
  ms: number;
}

/**
 * Runs `request` with the world's files: its outputs are mapped into /p, an output that is
 * unchanged is left out (as the wasm tools' are), and one that would leave /p is refused.
 */
export async function runBiblify(runner: BiblifyRunner, lookups: BiblifyLookups, world: ToolWorld, request: BiblifyRequest): Promise<BiblifyRun> {
  const files = biblifyFiles(world, lookups.kpse(world, prognameOf(request.mode)), request.mode);
  const r = await runner.run(request, files);
  const outputs = new Map<string, Uint8Array | null>();
  const written = new Map<string, Uint8Array>();
  const refused: string[] = [];
  for (const name of r.remove) {
    const p = projectRelative(name);
    if (!p) refused.push(name);
    else if (world.kind(p) === 'file') outputs.set(p, null);
  }
  for (const [name, bytes] of r.files) {
    const p = projectRelative(name);
    if (!p) {
      refused.push(name);
      continue;
    }
    written.set(p, bytes);
    const old = world.read(p);
    if (old && Buffer.compare(Buffer.from(old.buffer, old.byteOffset, old.byteLength), Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)) === 0) {
      outputs.delete(p);
      continue;
    }
    outputs.set(p, bytes);
  }
  const dec = new TextDecoder();
  const stdout = dec.decode(r.stdout);
  const stderr = dec.decode(r.stderr);
  return { status: r.status, outputs, files: written, log: stdout + stderr, stdout, departures: r.departures, refused, reads: files.reads, denied: [...files.denied], ms: r.ms };
}
