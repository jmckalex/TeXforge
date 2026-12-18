/**
 * A TikZ figure job (docs/19 §3): what `pdflatex -jobname <N> "\def\tikzexternalrealjob{J}\input{J}"`
 * does on the command line, done by a second instance of the document's own engine, in the ordinary
 * mode the export uses, over the world as the main run saw it when it asked (the main run's
 * outputs so far, the generation, the buffers at their versions, the disk, the trees).
 *
 * It writes only into its own overlay. What comes back is `<N>.pdf` and `<N>.dpth` with its log
 * and errors, and its record: every path it read outside its own overlay and the trees, with what
 * it found there (`Vfs.identity`), and whether it read the clock. Its other outputs are dropped.
 */
import type { Diagnostic, FileChange } from '@texforge/protocol';
import type { FigureRequest } from '@texforge/texdist';
import type { Clock } from '../conductor/clock.ts';
import { diagnosticOf } from '../conductor/conductor.ts';
import type { Generation } from '../generation/generation.ts';
import type { Entry } from '../journal/entries.ts';
import { EngineHost } from '../host/engine-host.ts';
import type { EngineFactory } from '../host/engine-host.ts';
import type { FormatKind, TexTree } from '../host/tree.ts';
import { xdvipdfmxInModule } from '../session/export.ts';
import type { XdvToPdf } from '../session/export.ts';
import type { DiskSource, WritableDisk } from '../vfs/disk.ts';
import type { OutsideAccess } from '../vfs/outside.ts';
import type { Vfs } from '../vfs/vfs.ts';

/** The world a job sees and how it runs: everything but the request, the same for each job of a session. */
export interface FigureEnv {
  /** The main job's name, J. */
  jobname: string;
  now: number;
  tree: TexTree;
  format: FormatKind;
  engine?: EngineFactory;
  engineDir?: string;
  clock?: Clock;
  cache?: WritableDisk;
  outside?: OutsideAccess;
  xdvToPdf?: XdvToPdf;
  /** Quiescent points per step. Default 4096. */
  slice?: number;
  /**
   * The job's own shell escape (a `\write18` inside a picture): a handler over the job's VFS, at
   * the session's level and grant, which refuses figure requests (no nesting). Absent: refused.
   */
  system?: (vfs: Vfs) => ((command: string) => number) | null;
}

/** The world as the main run saw it at the request. */
export interface FigureWorld {
  /** The project folder as the main run has read it (its cache, `CachedTree.asRead`). */
  project: DiskSource;
  /** The buffers at their versions, over the disk. */
  buffers: FileChange[];
  /** The main run's generation with its outputs so far on top (`<J>.auxlock`, `<N>.md5`, …). */
  generation: Generation;
}

export interface FigureResult {
  name: string;
  command: string;
  /** Whether it made a figure: `<N>.pdf` among the outputs. */
  made: boolean;
  /** The exit status a command-line run would have had: 0, or 1 after an error. */
  status: number;
  /** `/p/<N>.pdf` and `/p/<N>.dpth` (if written), as the job wrote them. */
  outputs: Array<[string, Uint8Array]>;
  /** Path (or `list:<dir>`) → `Vfs.identity` as the job found it. */
  record: Map<string, string>;
  /** It read the date or time. */
  clock: boolean;
  /** `<N>.log`, for the log view. */
  log: Uint8Array | null;
  /** Its errors and warnings, in its own order. */
  diagnostics: Diagnostic[];
  /** The `<N>.md5` the main run had written when it asked (docs/19 §6, W1). */
  md5: Uint8Array | null;
  /** Roughly what the result holds in memory. */
  bytes: number;
  ms: number;
}

/** Engine paths a record leaves out: the trees, the cache tree, /tmp (a tree change invalidates from boot). */
function unrecorded(p: string): boolean {
  return p.startsWith('/t/') || p === '/t' || p.startsWith('/v/') || p === '/v' || p.startsWith('/tmp/') || p === '/tmp';
}

/** The path of a journal FileKey (`proj:/p/x` → `/p/x`). */
function keyPath(k: string): string {
  return k.slice(k.indexOf(':') + 1);
}

export class FigureJob {
  readonly request: FigureRequest;
  readonly key: string;
  readonly env: FigureEnv;
  readonly world: FigureWorld;
  readonly md5: Uint8Array | null;
  /** When it was asked for (the session's clock), and when last asked again. */
  readonly asked: number;
  host: EngineHost | null = null;
  result: FigureResult | null = null;
  #started = 0;
  #system: ((command: string) => number) | null = null;

  constructor(o: { request: FigureRequest; key: string; env: FigureEnv; world: FigureWorld; md5: Uint8Array | null; asked: number }) {
    this.request = o.request;
    this.key = o.key;
    this.env = o.env;
    this.world = o.world;
    this.md5 = o.md5;
    this.asked = o.asked;
  }

  get name(): string {
    return this.request.name;
  }

  get done(): boolean {
    return this.result !== null;
  }

  /** The paths the job has read so far (for cancellation): its journal's, outside the trees. */
  reads(): Set<string> {
    const out = new Set<string>();
    const h = this.host;
    if (!h) return out;
    for (const e of h.vfs.journal.entries) {
      for (const p of entryPaths(e)) if (!unrecorded(p)) out.add(p);
    }
    return out;
  }

  /** One bounded piece of work: the instance made and booted, a slice, or the result taken. */
  async step(): Promise<void> {
    if (this.result) return;
    const env = this.env;
    if (!this.host) {
      this.#started = performance.now();
      const r = this.request;
      const h = new EngineHost({
        project: this.world.project,
        main: r.source,
        jobname: r.name,
        figureOf: { jobname: env.jobname, ...(r.interaction ? { interaction: r.interaction } : {}), haltOnError: r.haltOnError },
        now: env.now,
        tree: env.tree,
        format: env.format,
        preview: false,
        generation: this.world.generation,
        tools: [],
        engine: env.engine,
        engineDir: env.engineDir,
        clock: env.clock,
        ...(env.cache ? { cache: env.cache } : {}),
        ...(env.outside ? { outside: env.outside } : {}),
        system: (command) => this.#system?.(command) ?? -1,
      });
      this.host = h;
      this.#system = env.system?.(h.vfs) ?? null;
      if (this.world.buffers.length > 0) h.apply(this.world.buffers);
      await h.boot();
      if (h.status !== 'ready') await this.#finish();
      return;
    }
    const h = this.host;
    if (h.status === 'ready') {
      h.slice(env.slice ?? 4096);
      if (h.status !== 'ready') await this.#finish();
      return;
    }
    await this.#finish();
  }

  /** Run to the end (wait mode, tests). */
  async run(): Promise<FigureResult> {
    while (!this.result) await this.step();
    return this.result;
  }

  /** Stop and let go of the instance (cancelled, or the result taken). */
  dispose(): void {
    this.host?.dispose();
    this.host = null;
    this.#system = null;
  }

  async #finish(): Promise<void> {
    const h = this.host!;
    const N = this.request.name;
    const pdfPath = `/p/${N}.pdf`;
    let pdf: Uint8Array | null = null;
    const extra: Diagnostic[] = [];
    if (h.status === 'finished' && h.history < 3) {
      if (h.kind === 'xetex') {
        const xdv = h.vfs.overlayFile(`/p/${N}.xdv`);
        if (xdv && xdv.length > 0) {
          const o = await (this.env.xdvToPdf ?? xdvipdfmxInModule)(xdv, h);
          if (o instanceof Uint8Array) pdf = o;
          else extra.push({ severity: 'error', kind: 'tool', message: o.error });
        }
      } else pdf = h.vfs.overlayFile(pdfPath);
    }
    if (pdf && pdf.length === 0) pdf = null;
    const outputs: Array<[string, Uint8Array]> = [];
    if (pdf) {
      outputs.push([pdfPath, pdf.slice()]);
      const dpth = h.vfs.overlayFile(`/p/${N}.dpth`);
      if (dpth) outputs.push([`/p/${N}.dpth`, dpth.slice()]);
    }
    const own = `/p/${N}.`;
    const record = new Map<string, string>();
    let clock = false;
    for (const e of h.vfs.journal.entries) {
      if (e.kind === 'clock') clock = true;
      if (e.kind === 'list') {
        if (!unrecorded(e.dir)) record.set(`list:${e.dir}`, h.vfs.identity(e.dir, { overlay: false, list: true }));
        continue;
      }
      for (const p of entryPaths(e)) {
        // Its own files (`<N>.log`, `<N>.pdf`, …) are its outputs, whatever was there before.
        if (unrecorded(p) || (p.startsWith(own) && !p.slice(own.length).includes('/')) || record.has(p)) continue;
        record.set(p, h.vfs.identity(p, { overlay: false }));
      }
    }
    const log = h.vfs.overlayFile(`/p/${N}.log`);
    const v = (f: string) => h.vfs.versionOf(f);
    const diagnostics = [...h.diagnostics.map((d) => diagnosticOf(d, v)), ...extra];
    const status = pdf && h.history < 2 ? 0 : 1;
    let bytes = 256;
    for (const [p, b] of outputs) bytes += p.length + b.length;
    for (const [p, id] of record) bytes += p.length + id.length + 32;
    bytes += log?.length ?? 0;
    this.result = {
      name: N,
      command: this.request.command,
      made: pdf !== null,
      status,
      outputs,
      record,
      clock,
      log: log ? log.slice() : null,
      diagnostics,
      md5: this.md5,
      bytes,
      ms: performance.now() - this.#started,
    };
    this.dispose();
  }
}

/** The world paths a journal entry depends on. */
function entryPaths(e: Entry): string[] {
  switch (e.kind) {
    case 'open':
    case 'probe':
      return [e.path];
    case 'stat':
      return [e.file ? keyPath(e.file) : e.path];
    case 'line':
    case 'eof':
    case 'whole':
      return [keyPath(e.file)];
    case 'list':
      return [e.dir];
    case 'tool':
      return e.inputs.map((i) => i.path).filter((p) => p.startsWith('/'));
    default:
      return [];
  }
}
