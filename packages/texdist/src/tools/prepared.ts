/**
 * A tool started once and put back to just after its start-up for every run: mp-tikz-wasm's
 * dvips.wasm built with `tf_dvips_prepare` and `tf_dvips_finish` (its patch
 * patches/dvips/0001-prepare-finish-entry-points.patch, whose header says what each does). Most of
 * a short dvips job is its start-up (kpathsea reading texmf.cnf and the trees' ls-R, config.ps,
 * ~/.dvipsrc, psfonts.map); here it is done once per instance:
 *
 *  1. `tf_dvips_prepare(argv)` runs the start-up in an instance whose memory is as it was made
 *     (`#pristine`), with the job's world mounted (wasm.ts `WorldMount`). The questions the start-up
 *     asks of the world outside the trees are kept, with their answers, in order (`Snapshot.asked`).
 *  2. The module's state is then copied (`Snapshot.image`): its linear memory (the pieces that are
 *     not all zero), the C stack pointer, and what the start-up printed, the lines and the partial
 *     lines stdout's and stderr's terminals hold.
 *  3. Each run puts that state back and calls `tf_dvips_finish(argv)` with the job's own options
 *     (-p, -l, -o, the DVI file), with the job's world mounted afresh.
 *
 * What makes a run from the snapshot the run a fresh instance makes:
 *
 * - **The module's state.** dvips's and kpathsea's state, malloc's heap and its break, `environ`
 *   and the stdio buffers are in linear memory; besides it the module has two mutable globals, the
 *   stack pointer (put back) and the setjmp lowering's temporary (written before every read). The
 *   JavaScript side holds the file system, the terminals' partial lines and the open streams:
 *   `WorldMount.unmount` closes every stream above 2 and takes out every node a run made, so
 *   each run mounts its own world into the file system as a fresh instance's; the partial lines are
 *   the snapshot's. Memory beyond the snapshot's size (grown by an earlier run) is zeroed, as a
 *   fresh instance's is, so calloc's assumptions hold.
 * - **The start-up's inputs.** The trees are the caller's `key` (their fingerprints, and the
 *   environment, PRINTER among it): the caller makes a new PreparedTool when they change. Mount
 *   points, root and working directory are in the snapshot's key. Everything else the start-up read
 *   (~/.dvipsrc, a config.ps or psfonts.map in the project's folder, folders outside the trees) is
 *   in `asked`: before each run the same questions are put to the run's world in the same order, and
 *   only if every answer is the same is the snapshot used (the start-up is deterministic, so with the
 *   same answers it would ask the same questions). Otherwise the start-up runs again, from
 *   `#pristine`, on this run's world, and its snapshot replaces the old.
 * - **What the run reports.** Asking those questions again puts them to the run's world, so a
 *   caller that records what a run read (core's dvips/ worker, for a page's dependencies) sees the
 *   start-up's questions as a fresh run asks them; their reads under /p and refusals come first in
 *   the result, as a fresh run's do. Messages the start-up printed come first in the log.
 * - **The order of the arguments.** `%DVIPSCommandLine` is prepare's argv then finish's argv[1..]:
 *   the start-up's options (none so far) come first, the job's after, as `dvipsArgs` has them.
 *
 * When in doubt the run is a fresh instance's (`WasmTools.runSync`): the start-up failed (its
 * snapshot keeps the failure, so that later runs with the same answers go straight to a fresh
 * instance); finish said it was misused (exit 64 with its own message); or the module trapped. In
 * the last two the instance is dropped and a new one made for the next run (after three, every run
 * is a fresh instance's). A question the world refused to answer (it threw: a cancelled job) leaves
 * the instance as it is: what that leaves behind, a stack pointer mid-call and open streams, the
 * next run puts back or closes anyway.
 *
 * One instance per PreparedTool, its snapshot, and the image of its memory as made: with TeX Live
 * 2025's trees a dvips instance after the start-up has 19.25 MiB of memory, and its snapshot holds
 * 15.9 MiB (`memoryBytes`, `snapshotBytes`); the image as made, the module's data, a few hundred KiB.
 */
import type { EmModule, Instance, WasmRunRequest, WasmRunResult, WasmToolName, WasmTools, WorldQuestion } from './wasm.ts';
import { sameBytes, WorldMount } from './wasm.ts';

/** The module, as far as runs from a snapshot use it. */
interface PrepModule extends EmModule {
  HEAPU8: Uint8Array;
  stackSave(): number;
  stackRestore(sp: number): void;
  stackAlloc(n: number): number;
}

type Entry = (argc: number, argv: number) => number;

/** How a run went: from the snapshot, from a start-up just made, or on a fresh instance. */
export type PreparedVia = 'snapshot' | 'prepared' | 'fresh';

export interface PreparedRunResult extends WasmRunResult {
  via: PreparedVia;
}

/** Memory and stack pointer, the memory as its pieces that are not all zero. */
interface Image {
  length: number;
  chunks: Array<[number, Uint8Array]>;
  stack: number;
}

interface Snapshot {
  key: string;
  /** The start-up's arguments, argv[0] included. */
  start: string[];
  /** Whether the start-up succeeded (prepare returned 0); if not, runs with these answers are fresh. */
  ok: boolean;
  /** The start-up's questions to the world outside the trees, with their answers, in order. */
  asked: WorldQuestion[];
  /** What it printed: whole lines, and the partial lines stdout's and stderr's terminals held. */
  said: string[];
  partial: [number[], number[]];
  image: Image | null;
}

/** A snapshot keeps its memory in pieces of this size, leaving out those that are all zero. */
const CHUNK = 65536;
/** EX_USAGE: tf_dvips_* says it was misused. */
const MISUSE = 64;
/** Instances dropped in doubt before every run is a fresh instance's for good. */
const MAX_DROPS = 3;

/** Whether `p` is the mount point `dir` or below it. */
function within(p: string, dir: string): boolean {
  return p === dir || p.startsWith(dir + '/');
}

export class PreparedTool {
  readonly name: WasmToolName;
  /** The caller's part of the key: the trees (their fingerprints) and the environment. */
  readonly key: string;
  /** The start-up's arguments after argv[0]. */
  readonly start: readonly string[];
  readonly #tools: WasmTools;
  #inst: Instance | null = null;
  #making: Promise<void> | null = null;
  /** The instance's memory as it was made, for a start-up again. */
  #pristine: Image | null = null;
  #snap: Snapshot | null = null;
  /** The instance's state is not the snapshot's (a run used it) or not the pristine one. */
  #dirty = false;
  /** Runs by how they went, and start-ups made. */
  readonly counts = { snapshot: 0, prepared: 0, fresh: 0, startups: 0, dropped: 0 };

  constructor(tools: WasmTools, name: WasmToolName, key: string, start: readonly string[] = []) {
    this.#tools = tools;
    this.name = name;
    this.key = key;
    this.start = [...start];
  }

  /** Make the instance if there is none (after a trap, a new one). Resolves when `ready()`. */
  prepare(): Promise<void> {
    if (this.#inst || this.counts.dropped >= MAX_DROPS) return Promise.resolve();
    this.#making ??= this.#tools.instance(this.name).then(
      (inst) => {
        this.#making = null;
        this.#inst = inst;
        this.#pristine = capture(inst.module as PrepModule);
        this.#snap = null;
        this.#dirty = false;
      },
      (e: unknown) => {
        this.#making = null;
        throw e;
      },
    );
    return this.#making;
  }

  /** Whether `runSync` can run now without waiting for an instance (or will run fresh for good). */
  ready(): boolean {
    return this.#inst !== null || this.counts.dropped >= MAX_DROPS;
  }

  /** Bytes the snapshot holds (its memory's pieces that are not all zero). */
  get snapshotBytes(): number {
    return this.#snap?.image?.chunks.reduce((n, [, b]) => n + b.length, 0) ?? 0;
  }

  /** The instance's memory, in bytes. */
  get memoryBytes(): number {
    return (this.#inst?.module as PrepModule | undefined)?.HEAPU8.length ?? 0;
  }

  /**
   * Run with `req.args` (the job's options) after the start-up: from the snapshot when it holds,
   * else after the start-up made again. A fresh instance's run when in doubt (see the top of this
   * file); null only when that is needed and none is ready, as `WasmTools.runSync`.
   */
  runSync(req: WasmRunRequest): PreparedRunResult | null {
    const inst = this.#inst;
    if (!inst || this.counts.dropped >= MAX_DROPS) return this.#fresh(req);
    const world = req.world;
    const t0 = performance.now();
    // The mount points, found as a run's mount finds them, and the snapshot's key.
    const trees = req.trees ?? (() => {
      const out: string[] = [];
      for (let i = 0; world.kind(`/t/${i}`) === 'dir'; i++) out.push(`/t/${i}`);
      return out;
    })();
    const start = [`/bin/${this.name}`, ...this.start];
    const key = JSON.stringify([this.key, start, world.root ?? null, req.cwd ?? '/p', trees, world.kind('/p')]);
    const run = { ...req, trees };
    let snap = this.#snap && this.#snap.key === key ? this.#snap : null;
    let via: PreparedVia = 'snapshot';
    let before: { reads: string[]; denied: string[] } | null = null;
    if (snap) {
      before = replay(snap.asked, world);
      if (!before) snap = null;
    }
    if (!snap) {
      via = 'prepared';
      const made = this.#startUp(inst, run, key, start, trees);
      if (made === 'dropped') return this.#fresh(req);
      snap = made.snap;
      before = made.before;
    }
    if (!snap.ok) return this.#fresh(req);
    return this.#finish(inst, run, snap, before!, via, t0);
  }

  /** The start-up on `run`'s world, from the pristine memory; its snapshot (failed or not) kept. */
  #startUp(inst: Instance, run: WasmRunRequest & { trees: string[] }, key: string, start: string[], trees: string[]): { snap: Snapshot; before: { reads: string[]; denied: string[] } } | 'dropped' {
    const M = inst.module as PrepModule;
    if (this.#dirty) restore(M, this.#pristine!);
    this.#snap = null;
    this.#dirty = true;
    const terminals = ttys(M);
    for (const t of terminals) if (t) t.output = [];
    inst.sink.lines = [];
    inst.sink.exit = null;
    const mount = new WorldMount(this.name, M, { ...run, inputs: new Map() });
    mount.unrecorded = (p) => trees.some((t) => within(p, t));
    this.counts.startups++;
    let status: number;
    try {
      // what mounting asks, every run asks; the start-up's own questions are what is kept
      mount.mount();
      mount.recording = [];
      status = call(M, entry(M, `_tf_${this.name}_prepare`), start);
    } catch (e) {
      mount.unmount();
      if (mount.worldThrew === e) throw e;
      this.#drop();
      return 'dropped';
    }
    mount.unmount();
    const ok = status === 0;
    const snap: Snapshot = {
      key,
      start,
      ok,
      asked: mount.recording ?? [],
      said: [...inst.sink.lines],
      partial: [terminals[0]?.output.slice() ?? [], terminals[1]?.output.slice() ?? []],
      image: ok ? capture(M) : null,
    };
    mount.recording = null;
    this.#snap = snap;
    if (ok) this.#dirty = false;
    return { snap, before: { reads: mount.reads, denied: mount.denied } };
  }

  /** The job, on the snapshot's state (put back unless it is there already). */
  #finish(inst: Instance, run: WasmRunRequest & { trees: string[] }, snap: Snapshot, before: { reads: string[]; denied: string[] }, via: PreparedVia, t0: number): PreparedRunResult | null {
    const M = inst.module as PrepModule;
    if (this.#dirty) restore(M, snap.image!);
    this.#dirty = true;
    const terminals = ttys(M);
    terminals.forEach((t, i) => {
      if (t) t.output = snap.partial[i]!.slice();
    });
    inst.sink.lines = [...snap.said];
    inst.sink.exit = null;
    const mount = new WorldMount(this.name, M, run);
    mount.note(before.reads, before.denied);
    let status: number;
    try {
      mount.mount();
      status = call(M, entry(M, `_tf_${this.name}_finish`), [`/bin/${this.name}`, ...run.args]);
    } catch (e) {
      mount.unmount();
      if (mount.worldThrew === e) throw e;
      this.#drop();
      return this.#fresh(run);
    }
    // The end of a fresh run (exit, FS.quit) flushes stdio, which finish has done, and then closes
    // stdin (stdout's terminal) and stderr: their partial lines come out, in that order.
    for (const t of terminals) if (t?.output.length) t.ops.fsync(t);
    const outputs = mount.outputs();
    mount.unmount();
    const log = inst.sink.lines.join('\n');
    if (status === MISUSE && new RegExp(`tf_${this.name}_(finish|prepare)`).test(log)) {
      this.#drop();
      return this.#fresh(run);
    }
    this.counts[via]++;
    return { exitCode: status, log, outputs, reads: mount.reads, denied: mount.denied, ms: performance.now() - t0, via };
  }

  /**
   * The instance is in doubt: dropped, and a new one made for the next run; after MAX_DROPS,
   * none (every run a fresh instance's).
   */
  #drop(): void {
    this.counts.dropped++;
    this.#inst = null;
    this.#pristine = null;
    this.#snap = null;
    this.#dirty = false;
    if (this.counts.dropped < MAX_DROPS) void this.prepare().catch(() => {});
  }

  /** On a fresh instance, as WasmTools runs it. */
  #fresh(req: WasmRunRequest): PreparedRunResult | null {
    const r = this.#tools.runSync(this.name, req);
    if (!r) return null;
    this.counts.fresh++;
    return { ...r, via: 'fresh' };
  }
}

/**
 * Put `asked` to `world` again, in order: null as soon as an answer differs, else what a run
 * reports of them (the files read under /p, the refusals), as WorldMount records them.
 */
function replay(asked: readonly WorldQuestion[], world: WasmRunRequest['world']): { reads: string[]; denied: string[] } | null {
  const reads: string[] = [];
  const denied: string[] = [];
  for (const q of asked) {
    switch (q.op) {
      case 'read': {
        const b = world.read(q.path);
        if (b === null || q.answer === null ? b !== q.answer : !sameBytes(b, q.answer)) return null;
        if (b && q.path.startsWith('/p/') && !reads.includes(q.path)) reads.push(q.path);
        break;
      }
      case 'kind':
        if (world.kind(q.path) !== q.answer) return null;
        break;
      case 'list': {
        const l = world.list(q.path);
        if (l === null || q.answer === null ? l !== q.answer : !sameNames(l, q.answer)) return null;
        break;
      }
      case 'denied': {
        const d = world.denied?.(q.path) ?? null;
        if (d !== q.answer) return null;
        if (d) denied.push(d);
        break;
      }
    }
  }
  return { reads, denied };
}

/** The same names, in any order (the file system sorts a listing). */
function sameNames(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((n, i) => n === y[i]);
}

function entry(M: PrepModule, name: string): Entry {
  const f = (M as unknown as Record<string, unknown>)[name];
  if (typeof f !== 'function') throw new Error(`${name} is not in this module`);
  return f as Entry;
}

/** Call `f(argc, argv)` with `args` (argv[0] first) on the C stack, which is left as it was. */
function call(M: PrepModule, f: Entry, args: string[]): number {
  const enc = new TextEncoder();
  const strs = args.map((a) => enc.encode(a));
  const sp = M.stackSave();
  try {
    const size = 4 * (strs.length + 1) + strs.reduce((n, s) => n + s.length + 1, 0);
    const argv = M.stackAlloc((size + 15) & ~15);
    let p = argv + 4 * (strs.length + 1);
    const view = new DataView(M.HEAPU8.buffer);
    strs.forEach((s, i) => {
      view.setUint32(argv + 4 * i, p, true);
      M.HEAPU8.set(s, p);
      M.HEAPU8[p + s.length] = 0;
      p += s.length + 1;
    });
    view.setUint32(argv + 4 * strs.length, 0, true);
    return f(strs.length, argv);
  } finally {
    M.stackRestore(sp);
  }
}

/** stdout's and stderr's terminals (stdin shares stdout's). */
function ttys(M: PrepModule): [Tty | null, Tty | null] {
  const s = M.FS.streams as Array<{ tty?: Tty } | null>;
  return [s[1]?.tty ?? null, s[2]?.tty ?? null];
}

interface Tty {
  output: number[];
  ops: { fsync(t: Tty): void };
}

function capture(M: PrepModule): Image {
  const heap = M.HEAPU8;
  const chunks: Array<[number, Uint8Array]> = [];
  for (let at = 0; at < heap.length; at += CHUNK) {
    const piece = heap.subarray(at, Math.min(at + CHUNK, heap.length));
    if (!allZero(piece)) chunks.push([at, piece.slice()]);
  }
  return { length: heap.length, chunks, stack: M.stackSave() };
}

/** Put `image` back: its pieces, zero between and after them (past its size too), the stack pointer. */
function restore(M: PrepModule, image: Image): void {
  const heap = M.HEAPU8;
  let zeroFrom = 0;
  for (const [at, bytes] of image.chunks) {
    if (at > zeroFrom) zero(heap, zeroFrom, at);
    heap.set(bytes, at);
    zeroFrom = at + bytes.length;
  }
  zero(heap, zeroFrom, heap.length);
  M.stackRestore(image.stack);
}

/** Zero `heap` from `from` to `to`, writing only the pieces that are not zero already. */
function zero(heap: Uint8Array, from: number, to: number): void {
  for (let at = from; at < to; ) {
    const end = Math.min((Math.floor(at / CHUNK) + 1) * CHUNK, to);
    const piece = heap.subarray(at, end);
    if (!allZero(piece)) piece.fill(0);
    at = end;
  }
}

const ZEROS = new Uint8Array(CHUNK);

function allZero(bytes: Uint8Array): boolean {
  for (let at = 0; at < bytes.length; at += CHUNK) {
    const piece = bytes.subarray(at, Math.min(at + CHUNK, bytes.length));
    if (Buffer.compare(piece, ZEROS.subarray(0, piece.length)) !== 0) return false;
  }
  return true;
}
