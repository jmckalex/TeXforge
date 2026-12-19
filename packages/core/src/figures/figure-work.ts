/**
 * The session's TikZ figures (docs/19 §4): the answer to each figure request, the jobs that make
 * them, one at a time, and their results.
 *
 * A request (the runner's `FigureHook`) is answered from a result that is valid now: every path
 * its job read is as the job found it, in the main run's view (its outputs over the world). That
 * check, at use, is the guarantee: nothing else decides whether a figure is current. Otherwise a
 * job is queued with the world as the main run sees it at that moment, the request is pending
 * (TikZ typesets the picture inline), and when the job ends its key "lands": the conductor
 * invalidates the pending journal entries for it, the run goes back to the request, and finds the
 * result.
 *
 * Background mode (the application): jobs run while the conductor has nothing else to do and no
 * change has come for PASS_DELAY_MS. A change cancels the job running and drops those queued (their
 * world is no longer the main run's); their requests are asked again (they land with no result)
 * once changes pause. Wait mode (`tf`, the export, the oracle): the conductor runs every job to the
 * end at its next step, before the main run goes on.
 */
import type { Diagnostic, FileChange } from '@texforge/protocol';
import type { FigureAnswer, FigureHook, FigureRequest } from '@texforge/texdist';
import type { Generation } from '../generation/generation.ts';
import { sameBytes } from '../journal/change.ts';
import type { Vfs } from '../vfs/vfs.ts';
import { FigureJob } from './job.ts';
import type { FigureEnv, FigureResult } from './job.ts';

/** The journal key of a figure's pending request (`Vfs.recordPendingTool`). Not a path. */
export function figureKey(name: string): string {
  return `figure:${name}`;
}

export function figureOfKey(key: string): string | null {
  return key.startsWith('figure:') ? key.slice(7) : null;
}

/** Results kept, all figures together: least recently used first out. */
const RESULT_CAP_BYTES = 64 * 1024 * 1024;
/** Results kept per figure (the picture as it was, and as it is). */
const RESULTS_PER_FIGURE = 3;

export type FigureMode = 'background' | 'wait';

export interface FigureWorkOptions {
  /** The main run's VFS: its view decides whether a result is valid, and what a job sees. */
  main: Vfs;
  /** The document's own program name (`pdflatex`, …): the only one a request may name. */
  progname: string;
  env: FigureEnv;
  mode: FigureMode;
  /** The session's clock, for request times. */
  now: () => number;
}

export class FigureWork {
  readonly mode: FigureMode;
  readonly #o: FigureWorkOptions;
  /** By figure name, newest first; the map's order is use order (least recent first). */
  readonly #results = new Map<string, FigureResult[]>();
  #resultBytes = 0;
  /** Waiting to run, by figure name, in the order first asked. */
  readonly #queue = new Map<string, FigureJob>();
  #running: FigureJob | null = null;
  /** Keys whose answer is ready (or whose job was dropped): for the conductor's next batch. */
  #landed = new Set<string>();
  /** Keys whose job was cancelled or dropped by a change: asked again once changes pause. */
  #orphans = new Set<string>();
  /** Figures asked for and made since the last quiet moment, for the status line. */
  #asked = new Set<string>();
  #made = new Set<string>();
  /** Figures that did not make a figure, with their result. */
  readonly #failed = new Map<string, FigureResult>();
  /** The result each run's last request for a figure was answered with, by the run's VFS (`shown`). */
  readonly #answers = new WeakMap<Vfs, Map<string, FigureResult>>();
  /** Jobs run, for tests and the status. */
  jobsRun = 0;

  constructor(o: FigureWorkOptions) {
    this.#o = o;
    this.mode = o.mode;
  }

  /** What the shell-escape runner asks (texdist `FigureHook`). */
  get hook(): FigureHook {
    return this.hookFor(this.#o.main);
  }

  /** The hook for another run of the same document (the export's), checked against its own view. */
  hookFor(main: Vfs): FigureHook {
    return { progname: this.#o.progname, jobname: this.#o.env.jobname, request: (r) => this.request(r, main) };
  }

  // ------------------------------------------------------------------ requests

  request(r: FigureRequest, main: Vfs = this.#o.main): FigureAnswer {
    const found = this.#valid(r.name, main);
    let answers = this.#answers.get(main);
    if (!answers) this.#answers.set(main, (answers = new Map()));
    if (found) answers.set(r.name, found);
    else answers.delete(r.name);
    if (found) {
      const inputs = [...found.record.keys()].filter((p) => p.startsWith('/'));
      return { kind: 'made', status: found.status, outputs: found.outputs.map(([p, b]) => [p, b]), inputs, clock: found.clock };
    }
    const key = figureKey(r.name);
    this.#asked.add(r.name);
    this.#made.delete(r.name);
    this.#orphans.delete(key);
    this.#landed.delete(key);
    // A job already running for this figure goes on: its result is checked when asked for, like
    // any other. One queued is replaced: the newer request's world is the main run's now.
    if (this.#running?.name !== r.name) {
      const md5 = main.overlayFile(`/p/${r.name}.md5`);
      this.#queue.set(r.name, new FigureJob({ request: r, key, env: this.#o.env, world: this.#world(main), md5: md5 ? md5.slice() : null, asked: this.#o.now() }));
    }
    return { kind: 'pending', key, holdBack: [`/p/${r.name}.md5`] };
  }

  /** The newest result for `name` that is valid now, moved to the back of the use order. */
  #valid(name: string, main: Vfs): FigureResult | null {
    const list = this.#results.get(name);
    if (!list) return null;
    for (const res of list) {
      let ok = true;
      for (const [p, id] of res.record) {
        const now = p.startsWith('list:') ? main.identity(p.slice(5), { overlay: true, list: true }) : main.identity(p, { overlay: true });
        if (now !== id) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      this.#results.delete(name);
      this.#results.set(name, list);
      return res;
    }
    return null;
  }

  /** The world as the main run sees it now, for a job. */
  #world(v: Vfs): FigureJob['world'] {
    const buffers: FileChange[] = [];
    for (const [rel, c] of v.project.overrides) {
      const version = v.project.versions.get(rel) ?? 0;
      buffers.push(c ? { file: rel, version, text: c.bytes } : { file: rel, version, deleted: true });
    }
    return { project: v.project.disk.asRead(), buffers, generation: v.generation.withChanges(v.overlayOutputs()) };
  }

  // ------------------------------------------------------------------ jobs

  /** Whether any figure is queued, being made, or waits to be asked for again. */
  get busy(): boolean {
    return this.#running !== null || this.#queue.size > 0 || this.#orphans.size > 0;
  }

  /** Jobs to run (not counting requests to ask again). */
  get hasJobs(): boolean {
    return this.#running !== null || this.#queue.size > 0;
  }

  /** The words of the status line while figures are made. */
  get detail(): string {
    const n = this.#asked.size;
    return `Making TikZ figures: ${Math.min(this.#made.size + 1, n)} of ${n}`;
  }

  /** One bounded piece of a job; a job that ends lands its key. */
  async step(): Promise<void> {
    if (!this.#running) {
      const first = this.#queue.entries().next();
      if (first.done) return;
      const [name, job] = first.value;
      this.#queue.delete(name);
      this.#running = job;
      this.jobsRun++;
    }
    const job = this.#running;
    await job.step();
    if (!job.result) return;
    this.#running = null;
    this.#keep(job.result);
    this.#landed.add(job.key);
  }

  /** Wait mode: every job run to its end. */
  async runAll(): Promise<void> {
    while (this.hasJobs) await this.step();
  }

  #keep(res: FigureResult): void {
    const list = this.#results.get(res.name) ?? [];
    this.#results.delete(res.name);
    list.unshift(res);
    this.#resultBytes += res.bytes;
    for (const old of list.splice(RESULTS_PER_FIGURE)) this.#resultBytes -= old.bytes;
    this.#results.set(res.name, list);
    for (const [n, l] of this.#results) {
      if (this.#resultBytes <= RESULT_CAP_BYTES || n === res.name) break;
      this.#results.delete(n);
      for (const r of l) this.#resultBytes -= r.bytes;
    }
    if (res.made) {
      this.#made.add(res.name);
      this.#failed.delete(res.name);
    } else this.#failed.set(res.name, res);
  }

  /** The keys whose answer is ready, for the conductor's next batch (and then forgotten). */
  takeLanded(): string[] {
    const out = [...this.#landed];
    this.#landed.clear();
    return out;
  }

  /** Requests to ask again (their job was cancelled): landed, with no result, for the next batch. */
  askAgain(): void {
    for (const k of this.#orphans) this.#landed.add(k);
    this.#orphans.clear();
  }

  /** A pending request no job will answer: asked again once changes pause. */
  orphan(key: string): void {
    this.#orphans.add(key);
  }

  get landedCount(): number {
    return this.#landed.size;
  }

  get orphanCount(): number {
    return this.#orphans.size;
  }

  /**
   * The world changed (an edit, a file on disk): the job running and those queued were given the
   * world as it was. They stop; their requests are asked again once changes pause (`askAgain`).
   */
  changed(): void {
    const r = this.#running;
    if (r) {
      r.dispose();
      this.#running = null;
      this.#orphans.add(r.key);
    }
    for (const j of this.#queue.values()) this.#orphans.add(j.key);
    this.#queue.clear();
  }

  /** Nothing pending any more: the status line's count starts again. */
  quiet(): void {
    this.#asked.clear();
    this.#made.clear();
  }

  /** Whether `name`'s request is being answered (TikZ's error for it is not shown meanwhile). */
  pending(name: string): boolean {
    const k = figureKey(name);
    return this.#running?.name === name || this.#queue.has(name) || this.#orphans.has(k) || this.#landed.has(k);
  }

  /** How many figures' latest job made no figure. */
  get failedCount(): number {
    return this.#failed.size;
  }

  /** The last job for `name` that made no figure, if its result is the latest. */
  failure(name: string): FigureResult | null {
    return this.#failed.get(name) ?? null;
  }

  /**
   * docs/19 §6.5: of `changes` to the project, those that delete or replace a figure's file the
   * generation holds with other bytes. The figure's three paths are to leave the generation, so
   * that they resolve to the folder again (a figure deleted is made again; one brought in is used
   * if its `.md5` matches).
   */
  droppedBy(changes: readonly FileChange[], gen: Generation): string[] {
    return this.#dropped(
      changes.map((c) => ({ file: c.file, bytes: () => (c.deleted ? null : (c.text ?? undefined)) })),
      gen,
    );
  }

  /**
   * The same for project files another program changed on disk (protocol `disk`), read with
   * `read` (null: not there). Only a figure's file the generation holds is read. The writer's own
   * files hold the generation's bytes and drop nothing.
   */
  droppedOnDisk(files: readonly string[], gen: Generation, read: (file: string) => Uint8Array | null): string[] {
    return this.#dropped(files.map((file) => ({ file, bytes: () => read(file) })), gen);
  }

  /** `bytes`: the file's new bytes, null if it is gone, undefined if they are not known (an edit). */
  #dropped(files: ReadonlyArray<{ file: string; bytes: () => Uint8Array | null | undefined }>, gen: Generation): string[] {
    const out = new Set<string>();
    for (const c of files) {
      const m = /^(.*)\.(pdf|dpth|md5)$/.exec(c.file);
      if (!m || !this.#knows(m[1]!)) continue;
      const p = `/p/${c.file}`;
      const held = gen.get(p);
      if (!held) continue;
      const now = c.bytes();
      if (now && sameBytes(now, held.bytes)) continue;
      for (const x of ['pdf', 'dpth', 'md5']) out.add(`/p/${m[1]}.${x}`);
    }
    return [...out];
  }

  #knows(name: string): boolean {
    return this.#results.has(name) || this.#asked.has(name) || this.#failed.has(name);
  }

  /** The figures made by successful jobs, newest result each (for the writer, docs/19 §6). */
  madeResults(): FigureResult[] {
    const out: FigureResult[] = [];
    for (const list of this.#results.values()) for (const r of list) if (r.made) out.push(r);
    return out;
  }

  /** The engine instance of the job running, if any (memory accounting). */
  get instanceBytes(): number {
    return this.#running?.host?.engine?.memory.buffer.byteLength ?? 0;
  }

  /**
   * TikZ's error for a figure as the client sees it (docs/19 §4.5): none while the figure is being
   * made; with the job's first error when its job made none. The job is the one whose result
   * answered the request of the run `main` (the session's by default), which may have been made
   * for another world than the last job for that figure (an edit undone).
   */
  shown(d: Diagnostic, main: Vfs = this.#o.main): Diagnostic | null {
    const m = /did NOT result in a usable output file '([^']+)'/.exec(d.message);
    if (!m) return d;
    const name = m[1]!;
    if (this.pending(name)) return null;
    const f = this.#answers.get(main)?.get(name);
    if (!f || f.made) return d;
    const first = f.diagnostics.find((x) => x.severity === 'error');
    if (!first) return d;
    // The figure run's error, where it is: in the project, or the picture itself. Its file is as
    // the job read it (the result is valid), and its version the one it has now, as for the run's
    // own diagnostics: the job's may be older, the same text typed again since.
    const version = first.file !== undefined ? main.versionOf(first.file) : undefined;
    const at = first.file !== undefined ? { file: first.file, ...(first.line !== undefined ? { line: first.line } : {}), ...(version !== undefined ? { version } : {}) } : {};
    return {
      ...d,
      ...at,
      message: `TikZ figure ${name} was not made: ${first.message}`,
      help: `TeXforge made the figure with a separate run of the whole document, as pdflatex would, and that run stopped at this error: an error anywhere in the document means no figure. The picture is typeset in place meanwhile.\n\n${d.help ?? ''}`.trim(),
    };
  }

  dispose(): void {
    this.#running?.dispose();
    this.#running = null;
    this.#queue.clear();
  }
}
