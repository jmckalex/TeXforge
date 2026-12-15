/**
 * The engine host (docs/02 §4, docs/04): one engine instance booted against the file layer of
 * docs/05, run in slices, its pages and diagnostics drained after each slice, and checkpoints
 * taken and restored as the pair docs/06 §4 describes: the memory image in the checkpoint store,
 * the host state from the engine (its stream table) and from the timeline (the journal index,
 * the overlay's marks, the VFS's handles).
 *
 * It knows nothing about edits or priorities: that is the conductor's (docs/07). It keeps, for the
 * current timeline, what is outside both the engine's memory and the VFS: the pages shipped so
 * far (a page record is the bytes the engine wrote to its PDF stream between the quiescent point
 * after the previous page and the one after this page), and the diagnostics.
 *
 * In preview mode (docs/08, the default) the engine runs with TF_MODE_PREVIEW and -synctex=-1:
 * its object, page and destination hooks feed the object store (objects/store.ts), which turns
 * each page into a `pdf-objects` bundle, and at each page hook the SyncTeX splitter
 * (sync/synctex.ts) cuts the page's records from the uncompressed SyncTeX stream. Both are marked
 * with every checkpoint and rolled back with it; what the store has given out survives (the client
 * still holds it).
 *
 * Every quantity a checkpoint records is a function of the engine clock (quiescent points since
 * boot), never of how the run was sliced: pages are cut at the first quiescent point after each
 * shipout (where TF_EV_PAGE forces a yield), and the watchdogs fire at exact clocks. That is what
 * lets the master oracle compare an incremental session with a clean run point for point.
 */
import type {
  CheckpointId,
  EngineDiagnostic,
  EngineEvents,
  EngineFs,
  EngineHostState,
  EngineInstance,
  FileChange,
  YieldReason,
} from '@texforge/protocol';
import { Engine, EngineAbortError, EngineExitError, TF_MODE_DEFAULT, TfEvent, TfMode } from '@texforge/engine-wasm';
import { PagedCheckpointStore } from '../checkpoint/store.ts';
import type { Clock, CostModel } from '../conductor/clock.ts';
import { DEFAULT_COSTS, RealClock, timed } from '../conductor/clock.ts';
import type { Generation } from '../generation/generation.ts';
import type { RerunDecision } from '../generation/rerun.ts';
import type { Tool } from '../generation/tools.ts';
import type { DiskSource, WritableDisk } from '../vfs/disk.ts';
import { createHost } from '../vfs/host.ts';
import { outsideMessage } from '../vfs/outside.ts';
import type { OutsideAccess } from '../vfs/outside.ts';
import type { Host } from '../vfs/host.ts';
import type { HostState, Invalidation, Vfs, VfsTimeline } from '../vfs/vfs.ts';
import { ObjectStore, pageLabel } from '../objects/store.ts';
import type { StoreMark, StoreSave } from '../objects/store.ts';
import { SyncSplitter } from '../sync/synctex.ts';
import type { SyncMark, SyncSave } from '../sync/synctex.ts';
import type { RerunSave } from '../generation/rerun.ts';
import type { EngineKind, FormatKind, TexTree } from './tree.ts';
import { engineArgs, formatEngine, texEnvironment } from './tree.ts';
import { defaultResources } from './resources.ts';
import { Transcript, cleanLuatexError, crashOf, engineName, reasonFromTerminal, shorten } from './terminal.ts';
import type { TranscriptMark, TranscriptSave } from './terminal.ts';
import { AuxState } from './aux-state.ts';
import type { AuxSave, AuxTrack } from './aux-state.ts';

// ------------------------------------------------------------------ engines

export interface HostedEngineOptions {
  fs: EngineFs;
  events: Partial<EngineEvents>;
  /** `tf.now`, seconds since 1970. */
  now: number;
  env: Record<string, string>;
  /** `tf_ctl.mode`: TF_MODE_DEFAULT, with TfMode.PREVIEW in preview mode. */
  mode: number;
  /** Where the engine's `.mjs` and `.wasm` are (SessionResources.engineDir). */
  engineDir: string;
  /** Which engine build: `tf<kind>.{mjs,wasm}`. */
  kind: EngineKind;
  /** Where the VFS is mounted and the working directory (default /p, /t, /v, /tmp; /p). */
  mounts?: string[];
  cwd?: string;
  /** The engine's terminal (stdout and stderr), a line at a time. */
  print?: (line: string) => void;
}

/** Makes a fresh, unbooted engine instance. The real one is `wasmEngine`; tests pass a fake. */
export type EngineFactory = (o: HostedEngineOptions) => Promise<EngineInstance>;

export const wasmEngine: EngineFactory = (o) =>
  Engine.create({ kind: o.kind, fs: o.fs, events: o.events, now: o.now, env: o.env, mode: o.mode, engineDir: o.engineDir, ...(o.mounts ? { mounts: o.mounts } : {}), ...(o.cwd ? { cwd: o.cwd } : {}), ...(o.print ? { print: o.print, printErr: o.print } : {}) });

/**
 * The poll watchdog's default limit, by engine (`EngineHostOptions.pollLimit`). pdfTeX polls every
 * 4,096 macro expansions (about 41 µs): 120,000 is about 5 s. LuaTeX also polls from Lua's count
 * hook, about once a millisecond in luaotfload's code and 4.5 times in a tight loop, so 120,000
 * would be 27 to 100 s; 20,000 is 4.5 to 17 s, twenty times the most a cold font build was seen to
 * take (1,025 polls; handover/engine-luatex.md).
 */
export const POLL_LIMIT: Record<EngineKind, number> = { pdftex: 120_000, luatex: 20_000 };

/**
 * Where luaotfload finds its configuration (luaotfload.conf, `[db] scan-local = false`): in the
 * cache tree, through `$XDG_CONFIG_HOME/luaotfload/luaotfload.conf` (luatex-var.ts).
 */
export const LUATEX_ENV = { XDG_CONFIG_HOME: '/v/texmf-config' };

const EMPTY = new Uint8Array(0);

// ------------------------------------------------------------------ records

export interface PageRecord {
  /** 0-based. */
  index: number;
  /** PDF bytes written from the previous page's quiescent point to this page's. */
  bytes: Uint8Array;
  box: [number, number, number, number];
  label: string;
  /** Engine clock at the quiescent point after the shipout. */
  clock: number;
  /** Journal length at that point. */
  journalIndex: number;
}

export interface DiagRecord {
  /**
   * 'outside': the run asked for a file outside the project that it may not read (`path`, a host
   * path). 'exit': the engine ended the run itself, without TeX's error routine (pdftex_fail,
   * os.exit, any exit). 'crash': a WebAssembly trap or out of memory.
   */
  kind: EngineDiagnostic['kind'] | 'watchdog' | 'exit' | 'outside' | 'crash';
  message: string;
  help: string;
  /** Engine path of the innermost input file, or null. */
  path: string | null;
  line: number;
  lineTo?: number;
  /** Engine clock when it was reported. */
  clock: number;
  /** Pages shipped when it was reported. */
  page: number;
  /** Journal length when it was reported: its position in run order (`Diagnostic.order`). */
  order: number;
  /** The `.aux` shifts of the timeline it was stamped in, when not zero (AuxTrack.clockShift, entryShift). */
  auxShift?: { clock: number; entries: number };
  /**
   * The file LaTeX could not find, when this is the fatal error its missing-file prompt ends in
   * (nonstop mode cannot read the new name from the terminal): the project path last looked for
   * and absent, from the journal.
   */
  missing?: string;
  /** The text after "! " in the log, when `message` was made from it (LuaTeX's fatal errors). */
  logText?: string;
}

export type CheckpointKind = 'boot' | 'preamble' | 'page' | 'time' | 'line' | 'edit';

/**
 * A whole timeline kept by `saveTimeline` (opaque): everything the host knows of the run as it
 * stands. The engine's memory is in the checkpoints the conductor keeps with it, and in `memory`
 * once `keepMemory` has kept it as the run left it.
 */
export interface HostTimeline {
  readonly owner: object;
  readonly vfs: VfsTimeline;
  readonly objects: StoreSave | null;
  readonly sync: SyncSave | null;
  readonly terminal: TranscriptSave;
  readonly rerun: RerunSave;
  readonly pages: PageRecord[];
  readonly diagnostics: DiagRecord[];
  readonly pdfMark: number;
  readonly lastBox: [number, number, number, number];
  readonly base: CheckpointId | null;
  readonly activity: number;
  readonly pdfView: Uint8Array;
  readonly cacheMisses: Map<string, number>;
  readonly cacheBuilt: Map<string, number>;
  readonly status: EngineStatus;
  readonly death: EngineHost['death'];
  readonly stopReason: string | null;
  readonly history: number;
  readonly clock: number;
  /** Uses, clock offset and `.aux` track (aux-state.ts). */
  readonly aux: AuxSave;
  /** The engine's memory as the run left it (keepMemory). */
  memory: KeptMemory | null;
}

interface KeptMemory {
  id: CheckpointId;
  engine: EngineHostState;
}

/** Restoring a checkpoint failed to bring it up to date (an injection did not go through): use an earlier one. */
export class InjectFailed extends Error {}

/** Both halves of a checkpoint, plus what the host keeps per timeline. */
export interface HostCheckpoint {
  readonly id: CheckpointId;
  kind: CheckpointKind;
  readonly clock: number;
  readonly journalIndex: number;
  readonly pages: number;
  readonly diags: number;
  readonly pdfMark: number;
  readonly lastBox: [number, number, number, number];
  readonly lastActivity: number;
  readonly vfs: HostState;
  readonly engine: EngineHostState;
  /** The object store and the SyncTeX splitter (preview mode). */
  readonly objects: StoreMark | null;
  readonly sync: SyncMark | null;
  /** The terminal transcript (terminal.ts). */
  readonly terminal: TranscriptMark;
  /** Where the run was in reading the generation's `.aux` files, and what its memory reflects (aux-state.ts). */
  readonly aux: AuxTrack;
  /** Clock time (ms) of the take. */
  readonly takenAt: number;
  /** For line checkpoints: the line it precedes. */
  line?: { path: string; offset: number };
  lastUsed: number;
}

export type EngineStatus = 'none' | 'ready' | 'finished' | 'dead';
export type SliceStatus = 'yield' | 'end' | 'exit' | 'abort' | 'watchdog';

export interface SliceResult {
  status: SliceStatus;
  reason: YieldReason;
  page: PageRecord | null;
  /** Quiescent points passed. */
  points: number;
  ms: number;
  /** At reason 'line': the handle's path and the line about to be read. */
  line?: { path: string | null; number: number };
}

export interface EngineHostOptions {
  /** The project folder, /p. */
  project: DiskSource;
  /**
   * Files outside the project (vfs/outside.ts; `BuildSettings.outside`). Absent: none is read (as
   * a session without the setting did before).
   */
  outside?: OutsideAccess;
  /** The main file, project-relative. */
  main: string;
  jobname?: string;
  /** `tf.now`, seconds since 1970. */
  now: number;
  /** The trees, with the format named by `format` among their `formats`. */
  tree: TexTree;
  /**
   * 'latex' (pdfLaTeX, the default), 'plain' (pdfTeX with e-TeX's format) or 'lualatex' (LuaLaTeX:
   * tfluatex, which also wants `cache`).
   */
  format?: FormatKind;
  /**
   * The engine's writable cache tree /v (docs/04 §4.2): LuaTeX's luaotfload keeps its font cache
   * there. Written through, never journalled, never rolled back (luatex-var.ts).
   */
  cache?: WritableDisk;
  /**
   * Preview mode (docs/08): object, page and destination hooks into the object store, SyncTeX
   * split by page. Default true. False: an ordinary run, pages as the bytes of the PDF stream.
   */
  preview?: boolean;
  /** `EngineEvents.missing` (docs/04 §8, patch 0012): an input file was not found. */
  missing?: (name: string, format: number) => 'give-up' | 'retry';
  /** Added to the engine's environment, after texEnvironment's and LUATEX_ENV. */
  env?: Record<string, string>;
  /** `EngineEvents.system` (shell escape, docs/10 §6). Default: refused. */
  system?: (command: string) => number;
  generation?: Generation;
  tools?: Tool[];
  store?: PagedCheckpointStore;
  engine?: EngineFactory;
  /** Where the engine is (SessionResources.engineDir). Default: the development layout's. */
  engineDir?: string;
  clock?: Clock;
  costs?: CostModel;
  /**
   * Endless expansion with no quiescent point (docs/04 §3): abort after this many calls of `poll`
   * at one engine clock. Default `POLL_LIMIT` for the engine (pdfTeX 120,000 ≈ 5 s; LuaTeX 20,000).
   */
  pollLimit?: number;
  /**
   * An endless loop that does pass quiescent points: stop the run when this many quiescent points
   * pass without a journal entry or a page. Default 50,000,000 (≈ 30 s of pdfTeX).
   */
  loopLimit?: number;
}

const DEFAULT_BOX: [number, number, number, number] = [0, 0, 612, 792];
const latin1 = new TextDecoder('latin1');

/** The last /MediaBox in a page's bytes, or null. */
export function mediaBox(bytes: Uint8Array): [number, number, number, number] | null {
  const s = latin1.decode(bytes);
  const i = s.lastIndexOf('/MediaBox');
  if (i < 0) return null;
  const m = /^\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(s.slice(i, i + 120));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : null;
}

export class EngineHost {
  readonly options: EngineHostOptions;
  readonly host: Host;
  readonly vfs: Vfs;
  readonly store: PagedCheckpointStore;
  readonly clock: Clock;
  readonly costs: CostModel;
  readonly jobname: string;
  readonly pdfPath: string;
  readonly args: string[];
  readonly preview: boolean;
  /** Which engine build runs the format. */
  readonly kind: EngineKind;
  /** Preview mode: the object store over the PDF stream, and SyncTeX by page. */
  readonly objects: ObjectStore;
  readonly sync: SyncSplitter;
  /** The engine's mounts and working directory, with files outside the project. */
  readonly #layout: { mounts: string[]; cwd: string } | null;

  engine: EngineInstance | null = null;
  status: EngineStatus = 'none';
  /** Why the engine is dead: the exit status, 'abort', 'watchdog', or a crash. */
  death: { why: 'exit' | 'abort' | 'watchdog' | 'boot' | 'crash'; status?: number } | null = null;
  /**
   * Why the run stopped, in words, for the status (docs/03 "When the engine stops"): set when the
   * engine dies or a run ends in a fatal error; null otherwise.
   */
  stopReason: string | null = null;
  /** The engine's terminal in this timeline (docs/03 "Logs"). */
  readonly terminal = new Transcript();
  /** TeX's `history` from tf_finish, once the run has finished. */
  history = -1;

  /** The current timeline's pages and diagnostics. */
  readonly pages: PageRecord[] = [];
  readonly diagnostics: DiagRecord[] = [];

  #pdfMark = 0;
  /** /v paths the run looked for and did not find, with the journal length then (cacheInvalidation). */
  readonly #cacheMisses = new Map<string, number>();
  /** Of those, the ones the run then wrote and has not removed again. */
  readonly #cacheBuilt = new Map<string, number>();
  #lastBox: [number, number, number, number] = DEFAULT_BOX;
  #base: CheckpointId | null = null;
  #pollCount = 0;
  #pollClock = -1;
  #ownsStore: boolean;
  /** Clock of the last activity (journal entry, page, boot), for the loop watchdog. */
  #activity = 0;
  readonly #factory: EngineFactory;

  /** Counters for benchmarks: time spent in each operation. */
  readonly totals = { slices: 0, sliceMs: 0, points: 0, takes: 0, takeMs: 0, restores: 0, restoreMs: 0, boots: 0, bootMs: 0, storeMs: 0, syncMs: 0, injectMs: 0 };
  /**
   * Labels and citations (patches 0018, 0019; docs/05 §6 "Injectable lines"): the uses, the clock
   * offset and the `.aux` track of the timeline in force. Off unless `auxWanted` and the engine has
   * the hooks.
   */
  readonly aux = new AuxState();
  /** Use the hooks when the engine has them (ConductorOptions.auxInject). Read at boot. */
  auxWanted = false;
  /** The judge's shift for a decision without a pass, applied if the decision is to settle. */
  #settleShift: { clock: number; entries: number } | null = null;
  /** The engine's room for uses between takes (ConductorOptions.auxUseCapacity). */
  auxCapacity: number | undefined = undefined;
  /** Checkpoints an injection failed on, and what each needs under the generation it was asked for. */
  readonly #injectFailed = new WeakSet<HostCheckpoint>();
  readonly #needs = new WeakMap<HostCheckpoint, { gen: Generation; need: ReturnType<AuxState['need']> }>();
  readonly #objects0: StoreMark;
  #pdfView: Uint8Array = EMPTY;
  readonly #sync0: SyncMark;
  /**
   * After `restoreTimeline`: the engine's memory is still another timeline's, and the run (which
   * had finished or died) is at this clock. A checkpoint restore ends it.
   */
  #heldClock: number | null = null;
  /**
   * After `restoreTimeline` of a timeline with its memory kept: that memory, put back into the
   * engine by `restoreMemory` if the engine is to be as the run left it before a checkpoint is
   * restored (which makes it unneeded).
   */
  #heldMemory: KeptMemory | null = null;

  constructor(o: EngineHostOptions) {
    this.options = o;
    this.clock = o.clock ?? new RealClock();
    this.costs = o.costs ?? DEFAULT_COSTS;
    this.jobname = o.jobname ?? o.main.replace(/^.*\//, '').replace(/\.tex$/, '');
    this.pdfPath = `/p/${this.jobname}.pdf`;
    this.preview = o.preview ?? true;
    const kind = o.format ?? 'latex';
    const format = o.tree.formats[kind];
    if (!format) throw new Error(`EngineHost: the trees (${o.tree.label}) have no ${kind} format`);
    this.kind = formatEngine(kind);
    this.args = engineArgs(format, o.main, this.jobname, { synctex: this.preview, engine: this.kind });
    this.store = o.store ?? new PagedCheckpointStore({ zeroExcess: true });
    this.#ownsStore = !o.store;
    if (!this.store.zeroExcess) throw new Error('EngineHost: the checkpoint store must zero memory above a smaller checkpoint (zeroExcess)');
    this.#factory = o.engine ?? wasmEngine;
    this.host = createHost({
      project: o.outside ? o.outside.project(o.project) : o.project,
      ...(o.outside ? { outside: o.outside, onOutsideMiss: (p: string) => this.#outsideMiss(p) } : {}),
      trees: o.tree.disks,
      treeFingerprints: o.tree.fingerprints,
      jobname: this.jobname,
      clock: o.now,
      generation: o.generation,
      tools: o.tools,
      ...(o.cache ? { cache: this.#recordCache(o.cache) } : {}),
      // Never promoted (docs/05 §6): outputs no run reads back. The log is among them: TeX looks it
      // up at boot before opening it for writing, so a generation holding it would change that
      // answer and send the first pass back to boot.
      promoteExclude: ['pdf', 'synctex', 'synctex(busy)', 'synctex.gz', 'log'].map((x) => `${this.jobname}.${x}`),
      engineClock: () => this.clockNow,
    });
    this.vfs = this.host.vfs;
    const vfs = this.vfs;
    const pdf = this.pdfPath;
    // After a fatal error pdfTeX deletes its partial PDF ("no output PDF file produced"), but the
    // pages it shipped before were delivered: the store keeps reading the stream as it last was.
    // A rollback restores the file, and with it the view.
    this.objects = new ObjectStore({
      read: () => {
        const v = vfs.overlayFile(pdf);
        if (v) this.#pdfView = v;
        return v ?? this.#pdfView;
      },
    });
    // SyncTeX writes <job>.synctex(busy) and renames it at the end of the job.
    const busy = `/p/${this.jobname}.synctex(busy)`;
    const done = `/p/${this.jobname}.synctex`;
    // With files outside the project the engine runs in the project folder at its host path
    // (OutsideAccess.engineLayout): SyncTeX names its files there, which are /p's.
    this.#layout = o.outside ? o.outside.engineLayout() : null;
    const root = this.#layout && this.#layout.cwd !== '/p' ? this.#layout.cwd : null;
    this.sync = new SyncSplitter({ read: () => vfs.overlayFile(busy) ?? vfs.overlayFile(done) ?? EMPTY, ...(root ? { root } : {}) });
    this.#objects0 = this.objects.mark();
    this.#sync0 = this.sync.mark();
  }

  get clockNow(): number {
    if (this.#heldClock !== null) return this.#heldClock;
    // A clean run's clock: injected stretches pass quiescent points it does not have.
    return this.engine ? Number(this.engine.ctl.clock) - this.aux.offset : 0;
  }

  /**
   * The cache tree as the VFS is given it, noting each path the run looks for and does not find,
   * and each it then writes. luaotfload takes another way through the world when it builds a
   * font's cache than when it reads it (it reads the font file, and stats it at another point), so
   * a run that built a cache has a journal no later run of the same text has: the conductor runs
   * it again from before the miss (`cacheInvalidation`), with the cache now there. A file written
   * and removed again is no cache: luaotfload tests at every run that the tree is writable by
   * making and removing `m_t_x_t_e_s_t.tmp`, the same in every run.
   */
  #recordCache(base: WritableDisk): WritableDisk {
    const miss = (rel: string) => {
      if (!this.#cacheMisses.has(rel)) this.#cacheMisses.set(rel, this.journalLength);
    };
    return {
      stat: (rel) => {
        const st = base.stat(rel);
        if (!st) miss(rel);
        return st;
      },
      read: (rel) => {
        const b = base.read(rel);
        if (!b) miss(rel);
        return b;
      },
      list: (rel) => base.list(rel),
      write: (rel, bytes) => {
        const ok = base.write(rel, bytes);
        const j = this.#cacheMisses.get(rel);
        if (ok && j !== undefined) this.#cacheBuilt.set(rel, j);
        return ok;
      },
      mkdir: (rel) => base.mkdir(rel),
      unlink: (rel) => {
        this.#cacheBuilt.delete(rel);
        return base.unlink(rel);
      },
      rename: (from, to) => {
        const j = this.#cacheBuilt.get(from) ?? this.#cacheMisses.get(to);
        this.#cacheBuilt.delete(from);
        const ok = base.rename(from, to);
        if (ok && j !== undefined) this.#cacheBuilt.set(to, j);
        return ok;
      },
    };
  }

  /**
   * The journal index from which this run's timeline is one no run would take again: the run
   * looked for a cache file there, did not find it, and wrote it (`#recordCache`). Null if none.
   */
  get cacheInvalidation(): number | null {
    let min: number | null = null;
    for (const j of this.#cacheBuilt.values()) if (min === null || j < min) min = j;
    return min;
  }

  clearCacheInvalidation(): void {
    this.#cacheBuilt.clear();
  }

  /** Misses of a timeline abandoned at journal index `index` are forgotten. */
  #forgetCacheMisses(index: number): void {
    for (const [rel, j] of this.#cacheMisses) if (j > index) this.#cacheMisses.delete(rel);
    for (const [rel, j] of this.#cacheBuilt) if (j > index) this.#cacheBuilt.delete(rel);
  }

  get journalLength(): number {
    return this.vfs.journal.length;
  }

  // ------------------------------------------------------------------ engine events

  #events(): Partial<EngineEvents> {
    const o = this.options;
    const ev: Partial<EngineEvents> = {
      diagnostic: (d) => this.#diagnostic(d),
      clockRead: () => void this.vfs.clockRead(),
      poll: () => this.#poll(),
    };
    if (o.missing) ev.missing = o.missing;
    if (o.system) ev.system = o.system;
    if (this.preview) {
      ev.pdfObject = (num, kind, offset) => this.objects.pdfObject(num, kind, offset);
      ev.page = (index, pageObject, parentObject, info) => {
        const t0 = performance.now();
        this.sync.page(index);
        const t1 = performance.now();
        this.objects.page(index, pageObject, parentObject, info);
        this.totals.syncMs += t1 - t0;
        this.totals.storeMs += performance.now() - t1;
      };
      ev.destination = (name, page, x, y) => this.objects.destination(name, page, x, y);
    }
    return ev;
  }

  #pathOf(handle: number): string | null {
    if (handle < 0) return null;
    for (const h of this.vfs.handles()) if (h.handle === handle) return h.path;
    return null;
  }

  #diagnostic(d: EngineDiagnostic): void {
    const message = this.kind === 'luatex' && d.kind === 'fatal' ? cleanLuatexError(d.message) : d.message;
    const r: DiagRecord = {
      kind: d.kind,
      message,
      help: d.help,
      path: this.#pathOf(d.handle),
      line: d.line,
      clock: this.clockNow,
      page: this.engine ? this.engine.ctl.pages : 0,
      order: this.journalLength + this.aux.track.entryShift, ...this.#auxStamp(),
    };
    if (d.lineTo !== undefined) r.lineTo = d.lineTo;
    if (message !== d.message) r.logText = d.message;
    if (d.kind === 'fatal' && /cannot \\read from terminal/.test(d.help)) {
      const m = this.#lastMissing();
      if (m) r.missing = m;
    }
    this.diagnostics.push(r);
  }

  /**
   * LaTeX's missing-file error is no TeX error: `\@missingfileerror` types the message and reads
   * a new name from the terminal, which nonstop mode turns into a fatal error. The file is the
   * last one looked for in the project folder and absent, with no line read since (patch 0012
   * will report it from kpathsea directly, docs/04 §8).
   */
  #lastMissing(): string | null {
    const j = this.vfs.journal.entries;
    // LaTeX names the file with its default extension (`x.tex` for \input{x}), which kpathsea
    // looks for first: of the names looked for since, the last with an extension.
    let last: string | null = null;
    for (let i = j.length - 1; i >= Math.max(0, j.length - 200); i--) {
      const e = j[i]!;
      if (e.kind === 'line' || e.kind === 'eof' || e.kind === 'whole') break;
      const p = (e.kind === 'probe' && e.answer === 'absent') || (e.kind === 'open' && e.answer.layer === 'absent') ? e.path : null;
      if (p === null || !p.startsWith('/p/')) continue;
      const name = p.slice(3);
      if (/\.[^/.]+$/.test(name)) return name;
      last ??= name;
    }
    return last;
  }

  #poll(): 'continue' | 'abort' {
    const c = this.clockNow;
    if (c !== this.#pollClock) {
      this.#pollClock = c;
      this.#pollCount = 0;
      return 'continue';
    }
    return ++this.#pollCount > (this.options.pollLimit ?? POLL_LIMIT[this.kind]) ? 'abort' : 'continue';
  }

  // ------------------------------------------------------------------ boot

  /** Boot a fresh instance from nothing: the timeline starts again at the VFS's initial state. */
  async boot(): Promise<void> {
    const t0 = this.clock.now();
    const engine = await this.#factory({
      fs: this.host.fs,
      events: this.#events(),
      now: this.options.now,
      // With files outside the project, HOME is the user's: kpathsea expands `~/refs` with it.
      env: { ...texEnvironment(this.options.now, this.options.tree), ...(this.options.outside ? { HOME: this.options.outside.home } : {}), ...(this.kind === 'luatex' ? LUATEX_ENV : {}), ...this.options.env },
      mode: TF_MODE_DEFAULT | (this.preview ? TfMode.PREVIEW : 0),
      engineDir: this.options.engineDir ?? defaultResources().engineDir,
      kind: this.kind,
      ...(this.#layout ?? {}),
      print: (line) => this.terminal.push(line),
    });
    this.engine?.dispose();
    this.engine = engine;
    this.#heldClock = null;
    this.#dropHeldMemory();
    this.terminal.reset();
    this.stopReason = null;
    this.vfs.rollback(this.vfs.initial);
    this.#forgetCacheMisses(0);
    this.#pdfView = EMPTY;
    this.objects.rollback(this.#objects0);
    this.sync.rollback(this.#sync0);
    this.pages.length = 0;
    this.diagnostics.length = 0;
    this.#pdfMark = 0;
    this.#lastBox = DEFAULT_BOX;
    this.#base = null;
    this.#activity = 0;
    this.history = -1;
    this.death = null;
    this.aux.reset();
    this.aux.enabled = false;
    this.host.rerun.judge = null;
    try {
      engine.boot(this.args);
      this.status = 'ready';
      if (this.auxWanted && engine.hasAuxHooks && engine.setUsePrefixes) {
        // Every checkpoint from boot on keeps the prefixes: a restore brings them back.
        engine.setUsePrefixes(['r@', 'b@'], this.auxCapacity);
        this.aux.enabled = true;
        this.aux.luatex = this.kind === 'luatex';
        this.host.rerun.judge = (old, next) => {
          const j = this.aux.judge(old, next, this.vfs);
          this.#settleShift = j?.shift ?? null;
          return j;
        };
      }
    } catch (e) {
      this.#died(e, 'boot');
    }
    if (this.clock.virtual) this.clock.charge(this.costs.boot);
    this.totals.boots++;
    this.totals.bootMs += this.clock.now() - t0;
  }

  #died(e: unknown, during: 'boot' | 'run'): void {
    this.status = 'dead';
    if (e instanceof EngineExitError || (e as { type?: string })?.type === 'exit') {
      this.death = { why: during === 'boot' ? 'boot' : 'exit', status: (e as EngineExitError).status };
      this.#missingFromLog();
      this.#stopped((e as EngineExitError).status);
    } else if (e instanceof EngineAbortError || (e as { type?: string })?.type === 'abort') {
      this.death = { why: 'abort' };
      this.#pushStop('watchdog', 'the document seems to be in an endless loop: the run was stopped (no return to the main loop)', 'stopped: the document seems to be in an endless loop');
    } else {
      const crash = crashOf(e);
      if (crash === null) throw e;
      this.death = { why: 'crash' };
      this.#pushStop('crash', crash, crash);
    }
  }

  /**
   * The run ended before \end{document}, by TeX's fatal error routine or an exit: one diagnostic
   * says why, in the engine's words, where it was reading, with the end of the terminal
   * (docs/03 "When the engine stops"). TeX's own fatal errors come through the error hook and are
   * that diagnostic; otherwise the reason is read from the terminal (pdftex_fail), or it is said
   * that there was none.
   */
  #stopped(status?: number): void {
    const name = engineName(this.kind);
    const last = this.diagnostics.at(-1);
    if (last && last.kind === 'fatal') {
      this.#finishStop(last);
      this.stopReason = shorten(`${name} stopped: ${last.missing !== undefined ? `File \`${last.missing}' not found` : last.message}`, 120);
      return;
    }
    const r = reasonFromTerminal(this.terminal.last(40, this.engine));
    const what = r ? r.message : `${name} stopped (exit status ${status ?? '?'}) without saying why`;
    this.#pushStop('exit', r ? what : `${what}; its last output is in the help`, r ? `${name} stopped: ${what}` : what);
  }

  #pushStop(kind: DiagRecord['kind'], message: string, reason: string): void {
    this.#finishStop(this.#push(kind, message));
    this.stopReason = shorten(reason, 120);
  }

  /** The end of the terminal in the help, and the place in the project. */
  #finishStop(d: DiagRecord): void {
    const tail = this.terminal.last(15, this.engine);
    const t = tail.length > 0 ? `Last lines of the terminal:\n${tail.join('\n')}` : 'The terminal shows nothing.';
    d.help = d.help ? `${d.help}\n\n${t}` : t;
    if (d.path?.startsWith('/p/') && !this.vfs.isGenerated(d.path) && d.line > 0) return;
    const at = this.#readingAt();
    if (at) {
      d.path = at.path;
      d.line = at.line;
      delete d.lineTo;
    }
  }

  /**
   * The project file and line the engine was reading: of the files still open, the one whose line
   * was read last, among the project's own (so an error inside a package points at the document
   * line that led there). After a run's files are closed, the project line read last.
   */
  #readingAt(): { path: string; line: number } | null {
    const open = new Set(this.vfs.handles().map((h) => h.handle));
    const j = this.vfs.journal.entries;
    for (let i = j.length - 1; i >= 0; i--) {
      const e = j[i]!;
      if (e.kind !== 'line' || (open.size > 0 && !open.has(e.handle))) continue;
      const key = String(e.file);
      if (!key.startsWith('proj:/p/')) continue;
      const rel = key.slice('proj:/p/'.length);
      const bytes = this.vfs.project.file(rel)?.bytes;
      if (!bytes) continue;
      let line = 1;
      for (let k = 0; k < e.s && k < bytes.length; k++) if (bytes[k] === 0x0a) line++;
      return { path: `/p/${rel}`, line };
    }
    return null;
  }

  /**
   * The engine has stopped, its log closed: LaTeX's own line, "! LaTeX Error: File `x.tex' not
   * found.", names the file of a missing-file prompt exactly (typed with \typeout, so no error
   * hook saw it). It replaces the guess from the journal.
   */
  #missingFromLog(): void {
    const d = this.diagnostics.at(-1);
    if (!d || d.missing === undefined) return;
    const log = this.vfs.overlayFile(`/p/${this.jobname}.log`);
    if (!log) return;
    const all = [...new TextDecoder('latin1').decode(log).matchAll(/^! LaTeX Error: File `(.+?)' not found\./gm)];
    if (all.length > 0) d.missing = all.at(-1)![1]!;
  }

  /**
   * Confined mode: the run asked for `path`, outside the project and not allowed, and was told it
   * does not exist. Reported once per path in a run (kpathsea asks again for each suffix it tries).
   */
  #outsideMiss(path: string): void {
    if (this.diagnostics.some((d) => d.kind === 'outside' && d.path === path)) return;
    this.diagnostics.push({ kind: 'outside', message: outsideMessage(path), help: '', path, line: 0, clock: this.clockNow, page: this.engine?.ctl.pages ?? 0, order: this.journalLength + this.aux.track.entryShift, ...this.#auxStamp() });
  }

  #push(kind: DiagRecord['kind'], message: string): DiagRecord {
    const d: DiagRecord = { kind, message, help: '', path: null, line: 0, clock: this.clockNow, page: this.engine?.ctl.pages ?? 0, order: this.journalLength + this.aux.track.entryShift, ...this.#auxStamp() };
    this.diagnostics.push(d);
    return d;
  }

  // ------------------------------------------------------------------ slices

  #lastActivity(): number {
    const j = this.vfs.journal.entries;
    const a = j.length > 0 ? j[j.length - 1]!.clock : 0;
    const p = this.pages.length > 0 ? this.pages[this.pages.length - 1]!.clock : 0;
    return Math.max(a, p, this.#activity);
  }

  /**
   * One slice of at most `countdown` quiescent points. The page shipped in it, if any, is recorded
   * and returned; a finished run is closed with tf_finish (its outputs are then complete).
   *
   * With `watchFor`, `ctl.watch` must be on: line boundaries of other files and of earlier lines
   * are passed over inside the slice, and the slice returns with reason 'line' at the first
   * boundary at or after line `watchFor.line` of the file open as `watchFor.handle`, or of the
   * file `watchFor.path` (an engine path; for a file not open yet, such as an `\input` file).
   */
  slice(countdown: number, watchFor?: { handle?: number; path?: string; line: number }): SliceResult {
    const e = this.engine;
    if (!e || this.status !== 'ready') throw new Error(`slice: engine is ${this.status}`);
    // An unfinished run's timeline brought back with its memory: the engine runs on from there.
    if (this.#heldMemory) this.restoreMemory();
    if (this.#heldClock !== null) throw new Error('slice: the engine holds another timeline (restore a checkpoint first)');
    const c0 = this.clockNow;
    const limit = this.options.loopLimit ?? 50_000_000;
    const deadline = this.#lastActivity() + limit;
    const n = Math.max(1, Math.min(countdown, deadline - c0));
    let status = 'yield' as SliceStatus;
    let matched = false;
    this.#pollClock = -1;
    this.aux.beforeRun(e);
    const { ms } = timed(
      this.clock,
      () => (this.clockNow - c0) * this.costs.perPoint + this.costs.slice,
      () => {
        try {
          let left = n;
          for (;;) {
            status = e.run(left) === 'end' ? 'end' : 'yield';
            if (status !== 'yield' || !watchFor || e.ctl.reason !== 'line' || e.ctl.event !== 0) break;
            if (e.ctl.lineNumber >= watchFor.line && (watchFor.handle !== undefined ? e.ctl.lineHandle === watchFor.handle : this.#pathOf(e.ctl.lineHandle) === watchFor.path)) {
              matched = true;
              break;
            }
            left = n - (this.clockNow - c0);
            if (left <= 0) break;
          }
        } catch (err) {
          this.#died(err, 'run');
          status = this.death?.why === 'abort' ? 'abort' : 'exit';
        }
      },
    );
    if (this.aux.enabled) {
      this.aux.take(e);
      this.aux.scan(this.vfs, this.clockNow);
    }
    const points = this.clockNow - c0;
    this.totals.slices++;
    this.totals.sliceMs += ms;
    this.totals.points += points;
    const ev = e.ctl.event;
    e.ctl.event = 0;
    const reason = status === 'yield' ? e.ctl.reason : 'end';
    let page: PageRecord | null = null;
    if (ev & TfEvent.PAGE || e.ctl.pages > this.pages.length) page = this.#recordPages(e);
    const r: SliceResult = { status, reason, page, points, ms };
    if (matched) r.line = { path: this.#pathOf(e.ctl.lineHandle), number: e.ctl.lineNumber };
    if (status === 'end') {
      try {
        this.history = e.finish();
        this.status = 'finished';
        // TeX's fatal_error_stop, the run ended by TeX itself (its files closed): said as a stop.
        if (this.history >= 3 && this.diagnostics.at(-1)?.kind === 'fatal') this.#stopped();
        if (this.preview) {
          // Objects written after the last page (pgf's resources at \end{document}) complete pages.
          const t0 = performance.now();
          this.objects.finish();
          this.totals.storeMs += performance.now() - t0;
        }
      } catch (err) {
        this.#died(err, 'run');
        r.status = 'exit';
      }
    } else if (status === 'yield' && this.clockNow >= this.#lastActivity() + limit) {
      this.status = 'dead';
      this.death = { why: 'watchdog' };
      this.#pushStop('watchdog', `the document seems to be in an endless loop: ${limit} quiescent points without reading input or shipping a page`, 'stopped: the document seems to be in an endless loop');
      r.status = 'watchdog';
    }
    return r;
  }

  #recordPages(e: EngineInstance): PageRecord | null {
    let first: PageRecord | null = null;
    while (e.ctl.pages > this.pages.length) {
      const pdf = this.vfs.overlayFile(this.pdfPath);
      const len = pdf ? pdf.length : 0;
      const bytes = pdf && len > this.#pdfMark ? pdf.slice(this.#pdfMark, len) : new Uint8Array(0);
      this.#pdfMark = Math.max(this.#pdfMark, len);
      const index = this.pages.length;
      const info = this.preview ? this.objects.storedPage(index)?.info : undefined;
      const box = info ? ([...info.box] as PageRecord['box']) : (mediaBox(bytes) ?? this.#lastBox);
      this.#lastBox = box;
      const label = info ? pageLabel(info.counts[0] ?? index + 1) : String(index + 1);
      const rec: PageRecord = { index, bytes, box, label, clock: this.clockNow, journalIndex: this.journalLength };
      this.pages.push(rec);
      first ??= rec;
    }
    return first;
  }

  // ------------------------------------------------------------------ checkpoints

  /** Take a checkpoint here (the engine must be at a quiescent point: ready). */
  take(kind: CheckpointKind): HostCheckpoint {
    const e = this.engine;
    if (!e || this.status !== 'ready') throw new Error(`take: engine is ${this.status}`);
    const base = this.#base !== null && this.store.has(this.#base) ? this.#base : null;
    const { value: id, ms } = timed(this.clock, () => this.costs.take, () => this.store.take(new Uint8Array(e.memory.buffer), base));
    this.totals.takes++;
    this.totals.takeMs += ms;
    this.#base = id;
    const now = this.clock.now();
    return {
      id,
      kind,
      clock: this.clockNow,
      journalIndex: this.journalLength,
      pages: this.pages.length,
      diags: this.diagnostics.length,
      pdfMark: this.#pdfMark,
      lastBox: this.#lastBox,
      lastActivity: this.#activity,
      vfs: this.host.timeline.mark(),
      engine: e.hostState(),
      objects: this.preview ? this.objects.mark() : null,
      sync: this.preview ? this.sync.mark() : null,
      terminal: this.terminal.mark(),
      aux: this.aux.track,
      takenAt: now,
      lastUsed: now,
    };
  }

  /**
   * Whether `cp` can be restored under the generation in force: a checkpoint whose memory reflects
   * an older `.aux` is brought up to date by an injection when the difference is injectable, and
   * cannot be used otherwise (docs/05 §6 "Injectable lines").
   */
  restorable(cp: HostCheckpoint): boolean {
    if (!this.aux.enabled) return true;
    if (this.#injectFailed.has(cp)) return false;
    return this.#need(cp).kind !== 'no';
  }

  #need(cp: HostCheckpoint): ReturnType<AuxState['need']> {
    const gen = this.vfs.generation;
    const c = this.#needs.get(cp);
    if (c && c.gen === gen) return c.need;
    const need = this.aux.need(cp.aux, gen);
    this.#needs.set(cp, { gen, need });
    return need;
  }

  /**
   * Bring the engine, just restored to `cp`, up to date with the generation's `.aux`: inject the
   * difference and run through the injected stretch one quiescent point at a time, until the
   * sentinel's record says it is over. The engine is then where `cp` was, its clock ahead by the
   * stretch: the offset takes it back. Throws InjectFailed, the engine left to be restored again.
   */
  #bringUpToDate(cp: HostCheckpoint): void {
    // The diagnostics kept are this timeline's, as a later one may have moved them (#shiftAfterAux).
    this.#shiftAfterAux(cp.aux);
    const need = this.#need(cp);
    if (need.kind === 'none') return;
    const e = this.engine!;
    const fail = (why: string): never => {
      this.#injectFailed.add(cp);
      throw new InjectFailed(`checkpoint at clock ${cp.clock}: ${why}`);
    };
    if (need.kind === 'no') fail(need.why);
    if (need.kind !== 'inject') return;
    const diags = this.diagnostics.length;
    const r = e.inject!(need.text);
    if (r !== 'ok') fail(`inject: ${r}`);
    const t0 = performance.now();
    const r0 = Number(e.ctl.clock);
    let sentinel: number | null = null;
    for (let n = 0; sentinel === null; n++) {
      let s: 'yield' | 'end';
      try {
        s = e.run(1);
      } catch (err) {
        this.#died(err, 'run');
        return fail(`the engine stopped in the injected text`);
      }
      sentinel = this.aux.take(e, true);
      if (sentinel === null && (s === 'end' || n > 1_000_000)) fail('no end of the injected text');
    }
    const now = Number(e.ctl.clock);
    if (now !== sentinel + 1 || this.diagnostics.length !== diags || e.ctl.event !== 0) fail(`the injected text did not end cleanly (clock ${now}, sentinel ${sentinel})`);
    // The reading of the new `.aux` costs `shift` points more than the old one's: the clock goes on
    // from where a run reading it would be, and what was stamped after the reading moves with it.
    this.aux.offset = now - (cp.clock + need.shift.clock);
    const t = this.aux.track;
    this.aux.track = { ...t, basis: this.vfs.generation, entryShift: t.entryShift + need.shift.entries, clockShift: t.clockShift + need.shift.clock };
    this.#shiftAfterAux(this.aux.track);
    this.aux.counts.injections++;
    this.aux.counts.injectedLines += need.change.define.length;
    this.aux.counts.injectedPoints += now - r0;
    this.totals.injectMs += performance.now() - t0;
  }

  /**
   * What was stamped after the reading of the `.aux` (at clock `after`) moves as a clean run's
   * would with the new `.aux`: the diagnostics' clocks and journal positions (`order`).
   */
  #shiftAfterAux(t: AuxTrack): void {
    if (!t.closed) return;
    for (let i = 0; i < this.diagnostics.length; i++) {
      const d = this.diagnostics[i]!;
      if (d.clock <= t.closedClock) continue;
      const c = (d.auxShift?.clock ?? 0) - t.clockShift;
      const e = (d.auxShift?.entries ?? 0) - t.entryShift;
      if (c === 0 && e === 0) continue;
      const { auxShift: _, ...rest } = d;
      this.diagnostics[i] = { ...rest, clock: d.clock - c, order: d.order - e, ...(t.clockShift || t.entryShift ? { auxShift: { clock: t.clockShift, entries: t.entryShift } } : {}) };
    }
  }

  #auxStamp(): { auxShift?: { clock: number; entries: number } } {
    const t = this.aux.track;
    return t.clockShift || t.entryShift ? { auxShift: { clock: t.clockShift, entries: t.entryShift } } : {};
  }

  /** Make the engine and the timeline what they were at `cp` (full copy, version 1). */
  restore(cp: HostCheckpoint): number {
    const e = this.engine;
    if (!e) throw new Error('restore: no engine');
    this.#dropHeldMemory();
    const { ms } = timed(this.clock, () => this.costs.restore, () => {
      e.ensureMemory(this.store.byteLength(cp.id));
      this.store.restore(cp.id, new Uint8Array(e.memory.buffer), null);
      this.host.timeline.rollback(cp.vfs);
      this.#forgetCacheMisses(cp.journalIndex);
      e.setHostState(cp.engine);
      e.ctl.event = 0;
      this.aux.restored(cp.aux, cp.clock, Number(e.ctl.clock));
      this.#pdfView = this.vfs.overlayFile(this.pdfPath) ?? EMPTY;
      if (cp.objects) this.objects.rollback(cp.objects);
      if (cp.sync) this.sync.rollback(cp.sync);
      this.terminal.truncate(cp.terminal);
    });
    this.totals.restores++;
    this.totals.restoreMs += ms;
    this.pages.length = cp.pages;
    this.diagnostics.length = cp.diags;
    this.#pdfMark = cp.pdfMark;
    this.#lastBox = cp.lastBox;
    this.#activity = cp.lastActivity;
    this.#base = cp.id;
    this.#heldClock = null;
    this.status = 'ready';
    this.death = null;
    this.stopReason = null;
    this.history = -1;
    cp.lastUsed = this.clock.now();
    if (this.aux.enabled) {
      const t0 = this.clock.now();
      this.#bringUpToDate(cp);
      return ms + (this.clock.now() - t0);
    }
    return ms;
  }

  /**
   * Keep the timeline as it stands until `restoreTimeline` or `dropTimeline`: a rerun pass runs on
   * a new timeline from one of its checkpoints, and a change that abandons the pass comes back to
   * this one, with its checkpoints (docs/05 §6). The run has finished or died, or (a pass started
   * before the run's end: the conductor's speculation) is unfinished, the engine at a quiescent
   * point. The engine's memory is not kept: after `restoreTimeline` a checkpoint is restored before
   * the engine runs, or `keepMemory` keeps it and `restoreMemory` puts it back.
   */
  saveTimeline(): HostTimeline {
    if (this.status === 'none') throw new Error(`saveTimeline: engine is ${this.status}`);
    return {
      owner: this,
      vfs: this.vfs.saveTimeline(),
      objects: this.preview ? this.objects.save() : null,
      sync: this.preview ? this.sync.save() : null,
      terminal: this.terminal.save(this.engine),
      rerun: this.host.rerun.save(),
      pages: this.pages.slice(),
      diagnostics: this.diagnostics.slice(),
      pdfMark: this.#pdfMark,
      lastBox: this.#lastBox,
      base: this.#base,
      activity: this.#activity,
      pdfView: this.#pdfView,
      cacheMisses: new Map(this.#cacheMisses),
      cacheBuilt: new Map(this.#cacheBuilt),
      status: this.status,
      death: this.death,
      stopReason: this.stopReason,
      history: this.history,
      clock: this.clockNow,
      aux: this.aux.save(),
      memory: null,
    };
  }

  /**
   * Keep the engine's memory with `t`, a timeline `saveTimeline` kept whose run is the last the
   * engine ran (nothing has run since): when `restoreTimeline` brings `t` back, `restoreMemory`
   * can make the engine as that run left it without running it again: finished, or, for an
   * unfinished run, ready to run on.
   */
  keepMemory(t: HostTimeline): void {
    const e = this.engine;
    if (!e || t.owner !== this || t.memory) return;
    this.restoreMemory();
    const base = this.#base !== null && this.store.has(this.#base) ? this.#base : null;
    const { value: id, ms } = timed(this.clock, () => this.costs.take, () => this.store.take(new Uint8Array(e.memory.buffer), base));
    this.totals.takes++;
    this.totals.takeMs += ms;
    t.memory = { id, engine: e.hostState() };
  }

  /**
   * After `restoreTimeline` of a timeline with its memory kept: put that memory back. The engine is
   * then the timeline's own again: its clock is the engine's (an unfinished run runs on from it),
   * and the line it had begun on the terminal is in its host state again (terminal.ts).
   */
  restoreMemory(): void {
    const m = this.#heldMemory;
    const e = this.engine;
    if (!m) return;
    this.#heldMemory = null;
    if (e) {
      const { ms } = timed(this.clock, () => this.costs.restore, () => {
        e.ensureMemory(this.store.byteLength(m.id));
        this.store.restore(m.id, new Uint8Array(e.memory.buffer), null);
        e.setHostState(m.engine);
      });
      this.totals.restores++;
      this.totals.restoreMs += ms;
      this.#heldClock = null;
      this.terminal.engineRestored();
    }
    this.store.release(m.id);
  }

  /**
   * Back to `t`, a timeline `saveTimeline` kept of the run the engine still holds (nothing has run
   * since, only the rerun loop decided): the engine is as that run left it, with no restore.
   */
  resumeTimeline(t: HostTimeline): void {
    this.restoreTimeline(t);
    this.#dropHeldMemory();
    this.#heldClock = null;
    this.terminal.engineRestored();
  }

  #dropHeldMemory(): void {
    if (this.#heldMemory) this.store.release(this.#heldMemory.id);
    this.#heldMemory = null;
  }

  /**
   * Back to a timeline `saveTimeline` kept. The engine is not run until a checkpoint is restored.
   * With `keep`, the timeline stays kept, to be restored again or dropped later.
   */
  restoreTimeline(t: HostTimeline, keep = false): void {
    if (t.owner !== this) throw new Error('restoreTimeline: a timeline of another host');
    this.#dropHeldMemory();
    if (t.memory && !keep) {
      this.#heldMemory = t.memory;
      t.memory = null;
    }
    this.vfs.restoreTimeline(t.vfs, keep);
    if (t.objects) this.objects.restore(t.objects);
    if (t.sync) this.sync.restore(t.sync);
    this.terminal.restore(t.terminal);
    this.host.rerun.restore(t.rerun);
    this.aux.restore(t.aux);
    this.pages.length = 0;
    for (const p of t.pages) this.pages.push(p);
    this.diagnostics.length = 0;
    for (const d of t.diagnostics) this.diagnostics.push(d);
    this.#pdfMark = t.pdfMark;
    this.#lastBox = t.lastBox;
    this.#base = t.base !== null && this.store.has(t.base) ? t.base : null;
    this.#activity = t.activity;
    this.#pdfView = t.pdfView;
    this.#cacheMisses.clear();
    for (const [k, v] of t.cacheMisses) this.#cacheMisses.set(k, v);
    this.#cacheBuilt.clear();
    for (const [k, v] of t.cacheBuilt) this.#cacheBuilt.set(k, v);
    this.status = t.status;
    this.death = t.death;
    this.stopReason = t.stopReason;
    this.history = t.history;
    this.#heldClock = t.clock;
  }

  /** The kept timeline will not come back (the pass it made way for was adopted). */
  dropTimeline(t: HostTimeline): void {
    if (t.owner !== this) return;
    this.vfs.dropTimeline();
    if (t.memory) this.store.release(t.memory.id);
    t.memory = null;
  }

  release(cps: Iterable<HostCheckpoint>): void {
    const ids = [...cps].map((c) => c.id);
    if (ids.length === 0) return;
    if (this.#base !== null && ids.includes(this.#base)) this.#base = null;
    this.store.releaseMany(ids);
  }

  /** Set `ctl.watch` (line boundaries: docs/04 §2.3). Restored with memory, so set it after a restore. */
  set watch(on: boolean) {
    if (this.engine && this.status === 'ready') this.engine.ctl.watch = on ? 1 : 0;
  }

  // ------------------------------------------------------------------ the world

  apply(changes: readonly FileChange[]): Invalidation {
    return this.host.world.apply(changes);
  }

  /** Files outside the project changed on disk (vfs.ts `outsideChanged`). */
  outsideChanged(paths: readonly string[]): Invalidation {
    return this.vfs.outsideChanged(paths);
  }

  /**
   * The rerun loop's decision on this run's outputs, or on `outputs` given in their place (a
   * predicted generation, for a pass started before the run's end: the conductor's speculation).
   */
  async finishRun(outputs?: Array<[string, Uint8Array | null]>): Promise<RerunDecision> {
    this.#settleShift = null;
    const d = await this.host.timeline.finishRun(outputs);
    const shift = this.#settleShift as { clock: number; entries: number } | null;
    this.#settleShift = null;
    // Settled with no pass: the finished run stands for a clean run reading the new lines. Not when
    // the pass limit settled it: the generation stays the one it read.
    if (shift && d.kind === 'settled' && !d.unconverged && this.status === 'finished') {
      this.aux.offset -= shift.clock;
      const t = this.aux.track;
      // Its shifts are now the generation's: a later decision on this run counts from it.
      this.aux.track = { ...t, basis: this.vfs.generation, entryShift: t.entryShift + shift.entries, clockShift: t.clockShift + shift.clock };
      this.#shiftAfterAux(this.aux.track);
    }
    return d;
  }

  /** Every file this run has written under /p, as it stands (copies). */
  overlaySnapshot(): Map<string, Uint8Array> {
    const out = new Map<string, Uint8Array>();
    for (const [p, node] of [...this.vfs.overlay.paths].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      if (node && p.startsWith('/p/')) out.set(p, node.stream.view().slice());
    }
    return out;
  }

  /**
   * The project as the session has been told it: per file, its text (or deleted) and version. A
   * file whose reported text was what the folder already held has a version but no override: it
   * is listed too, with that text, so that a host given these changes knows the version (the
   * version a diagnostic's line refers to, `Page.versions`).
   */
  projectChanges(): FileChange[] {
    const out: FileChange[] = [];
    const p = this.vfs.project;
    const files = new Set([...p.overrides.keys(), ...p.versions.keys()]);
    for (const rel of [...files].sort()) {
      const version = p.versions.get(rel) ?? 1;
      const o = p.overrides.get(rel);
      const c = o === undefined ? p.file(rel) : o;
      out.push(c ? { file: rel, version, text: c.bytes } : { file: rel, version, deleted: true });
    }
    return out;
  }

  dispose(): void {
    this.#dropHeldMemory();
    this.engine?.dispose();
    this.engine = null;
    this.status = 'none';
    if (this.#ownsStore) for (const id of this.store.ids()) this.store.release(id);
  }
}
