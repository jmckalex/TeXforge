/**
 * The session (docs/03): the engine-neutral interface the rest of the application sees, over the
 * WebAssembly pdfTeX. `createSession` is a `SessionFactory` (packages/protocol/src/host.ts): the
 * app's core process, `tf watch` and the tests plug it in the same way.
 *
 * Opening a project:
 *   1. the distribution (host/distribution.ts): texdist's trees (TeX Live, else the built-in tree),
 *      its tools for the rerun loop, the project folder confined to itself;
 *   2. the format (host/format.ts): from the cache, or built by the engine in `-ini` mode, a slice
 *      per step, with `status: booting` saying so;
 *   3. the engine host in preview mode and the conductor: pages go out as `pdf-objects` bundles
 *      with `Resources` before them and `Sync` after them.
 *
 * Forward and inverse search are answered from the SyncTeX records of the pages the client holds,
 * with line numbers mapped through the file versions each page was typeset from (lines.ts). With
 * `View.follow` set, when the page holding the cursor's line has just been delivered, an unasked
 * `forward` reply (`id: 0`) says where the cursor is, once per page and position. At each settle
 * the `Structure` (structure.ts) is sent if it changed.
 *
 * Where the engine, the tools, the trees and the caches are comes from one `SessionResources`
 * value (host/resources.ts), given to `createSession`; the development layout is the default.
 * Which engine a project names is host/engines.ts's. An `export` runs in its own engine instance
 * (export.ts), interleaved with the live session's steps.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import type {
  ClientMessage,
  FileChange,
  FileId,
  OpenProject,
  SessionContext,
  SessionFactory,
  SessionHost,
  SessionMessage,
} from '@texforge/protocol';
import { localNoonAsUtc } from '@texforge/engine-wasm';
import { Actor } from '../actor/actor.ts';
import type { Clock, CostModel } from '../conductor/clock.ts';
import { RealClock } from '../conductor/clock.ts';
import { Conductor, diagnosticOf, fileIdOf } from '../conductor/conductor.ts';
import type { ConductorOptions, StepResult } from '../conductor/conductor.ts';
import type { PagedCheckpointStore } from '../checkpoint/store.ts';
import type { Generation } from '../generation/generation.ts';
import type { Tool } from '../generation/tools.ts';
import { PagedCheckpointStore as CheckpointStore } from '../checkpoint/store.ts';
import { EngineHost } from '../host/engine-host.ts';
import type { EngineFactory } from '../host/engine-host.ts';
import type { Distribution, DistributionOptions } from '../host/distribution.ts';
import { homeTreeState, NoTexLive, openDistribution } from '../host/distribution.ts';
import { engineFor } from '../host/engines.ts';
import type { EngineProfile } from '../host/engines.ts';
import { FormatBuild, formatKey, formatRecipe, engineBuildId, mountFormat } from '../host/format.ts';
import type { FormatCache, FormatResult } from '../host/format.ts';
import { defaultResources } from '../host/resources.ts';
import type { SessionResources } from '../host/resources.ts';
import type { FormatKind, TexTree } from '../host/tree.ts';
import { formatEngine } from '../host/tree.ts';
import { cacheMissDetail, LuaVarSeed, luaVarDir, luaVarDisk, luaVarSeeded, prepareLuaVar } from '../host/luatex-var.ts';
import type { CacheMiss } from '../host/luatex-var.ts';
import { forwardSearch, inverseSearch } from '../sync/search.ts';
import type { SyncData } from '../sync/search.ts';
import type { SyncPage } from '../sync/synctex.ts';
import { RECORD } from '../sync/synctex.ts';
import type { DiskSource, WritableDisk } from '../vfs/disk.ts';
import { NodeDisk } from '../vfs/disk.ts';
import { OutsideAccess } from '../vfs/outside.ts';
import { OutsideWatcher } from './outside-watch.ts';
import type { OutsideWatchOptions } from './outside-watch.ts';
import { ExportJob } from './export.ts';
import { DISK, LineHistory } from './lines.ts';
import { structureOf } from './structure.ts';
import { Logs } from './logs.ts';

export interface SessionOptions {
  /** Where the engine, the tools, the trees and the caches are. Default: the development layout. */
  resources?: SessionResources;
  clock?: Clock;
  /** The engine; default the WebAssembly pdfTeX. */
  engine?: EngineFactory;
  /**
   * The trees, with the format the engine needs among their `formats` (the oracle and tests pass
   * them resolved). Default: the distribution's trees and a built or cached format.
   */
  tree?: TexTree;
  /** The distribution (trees, tools, project disk, format cache); default `openDistribution()`. */
  distribution?: Distribution | ((o: DistributionOptions) => Promise<Distribution>);
  /** The project folder as a disk source; default the distribution's (a ConfinedDisk). */
  project?: (root: string) => DiskSource;
  store?: PagedCheckpointStore;
  generation?: Generation;
  /** The rerun-loop tools; default the distribution's (BibTeX, makeindex, biber per BuildSettings). */
  tools?: Tool[];
  /** Preview mode: pages as `pdf-objects`, SyncTeX by page. Default true. */
  preview?: boolean;
  costs?: CostModel;
  pollLimit?: number;
  loopLimit?: number;
  conductor?: Omit<ConductorOptions, 'host' | 'emit'>;
  /** Run the actor loop on the event loop (default). False: the caller drives `step()`. */
  autoRun?: boolean;
  /**
   * Watch the files outside the project the document read, and project files it read through a
   * symbolic link out of the folder (session/outside-watch.ts). Default: with `autoRun`. Without,
   * the caller reports changes with `outsideChanged` (the oracle does, at points of its script).
   */
  watchOutside?: boolean | OutsideWatchOptions;
  /**
   * Forward search (asked, and following the cursor) puts first the place the cursor's column is
   * typeset in, when its line is typeset in several (sync/search.ts). Default false: the oracle's
   * follow check (`compareFollow`) expects the first place of the line, and is not changed without
   * the owner's word.
   */
  forwardColumns?: boolean;
  /** Slice length of a format build, in quiescent points. Default 2048 (a few ms). */
  formatSlice?: number;
  /**
   * LuaLaTeX's cache tree /v (luatex-var.ts): a directory. Default the data directory's for the
   * engine build and trees, made and seeded at the first open.
   */
  luaVar?: string;
}

/** What the session knows of a page the client holds, for forward and inverse search. */
interface HeldPage {
  epoch: number;
  versions: Record<FileId, number>;
  sync: SyncPage | null;
  /** `sync` with files as FileIds and lines in the current versions, made on demand. */
  current: { at: number; data: SyncData } | null;
  /**
   * Per file, the lines its records hold (positive, ascending, each once): `raw` as sent, made once;
   * `lines` in the current versions, made on demand for change `linesAt`.
   */
  raw?: Map<FileId, number[]>;
  lines?: Map<FileId, number[]>;
  linesAt?: number;
}

type OpenState =
  | { kind: 'none' }
  | { kind: 'opening'; promise: Promise<void> }
  | { kind: 'format'; build: FormatBuild; base: TexTree; dist: Distribution | null; m: OpenProject }
  | { kind: 'seed'; seed: LuaVarSeed; tree: TexTree; dist: Distribution | null; m: OpenProject }
  | { kind: 'ready' }
  | { kind: 'failed' };

export class Session implements SessionHost {
  readonly context: SessionContext;
  readonly options: SessionOptions;
  readonly clock: Clock;
  conductor: Conductor | null = null;
  host: EngineHost | null = null;
  distribution: Distribution | null = null;
  /** The format the session runs with, once known (built, cached, or the tree's own). */
  format: FormatResult | null = null;
  readonly #actor: Actor | null;
  /** Messages before the conductor exists. */
  #early: ClientMessage[] = [];
  #disposed = false;
  #state: OpenState = { kind: 'none' };
  #lines: LineHistory | null = null;
  readonly #held = new Map<number, HeldPage>();
  /** Bumped at every change: cached current-version sync data is rebuilt after it. */
  #changeCount = 0;
  #structureKey = '';
  /** The logs served through `resource` (docs/03 "Logs"). */
  readonly #logs = new Logs();
  #openMessage: OpenProject | null = null;
  #profile: EngineProfile | null = null;
  /** LuaTeX's cache tree /v, once prepared (luatex-var.ts). */
  cache: WritableDisk | null = null;
  #restartPending = false;
  /** The epoch the client saw last from a conductor this session has dropped (#restart). */
  #lastEpoch = 0;
  /** The last unasked forward reply (page and position), so that it is not sent twice. */
  #followKey = '';
  #exports: Array<{ id: number; job: ExportJob }> = [];
  /** Requests from the engine's missing-file hook (patch 0012), for tests and the handover. */
  readonly missing: Array<{ name: string; format: number }> = [];
  /** Files outside the project (vfs/outside.ts), when the project is a folder on this computer. */
  outside: OutsideAccess | null = null;
  #watcher: OutsideWatcher | null = null;
  #watchSeen = -1;
  /** TEXMFHOME as the distribution found it (`homeTreeState`), and when it was last checked. */
  #home: string | null = null;
  #homeChecked = 0;

  constructor(context: SessionContext, options: SessionOptions = {}) {
    this.context = context;
    this.options = options;
    this.clock = options.clock ?? new RealClock();
    this.#actor = options.autoRun === false ? null : new Actor(() => this.step(), this.clock, (e) => this.#crash(e));
  }

  get resources(): SessionResources {
    return this.options.resources ?? this.distribution?.resources ?? defaultResources();
  }

  #emit(m: SessionMessage, transfer?: ArrayBuffer[]): void {
    if (this.#disposed) return;
    this.context.emit(m, transfer);
    this.#observe(m);
  }

  receive(m: ClientMessage): void {
    if (this.#disposed) return;
    switch (m.type) {
      case 'open':
        this.#open(m);
        break;
      case 'files':
        this.#changeCount++;
        if (this.conductor) {
          this.#lines?.apply(m.changes);
          this.conductor.filesChanged(m.changes);
        } else this.#early.push(m);
        break;
      case 'view':
        if (this.conductor) this.conductor.view(m);
        else this.#early.push(m);
        break;
      case 'settle':
        break; // a session always runs to a fixpoint
      case 'resource':
        this.#resources(m.objects);
        break;
      case 'clear-cache':
        // "Typeset from scratch" (docs/03 §2): see #restart. The format is kept.
        if (this.#openMessage) this.#restartPending = true;
        break;
      case 'forward':
        this.#emit({ type: 'forward', id: m.id, hits: this.#forward(m.file, m.offset) });
        // The place asked about is where the user is (docs/03, "Following the cursor").
        this.conductor?.placeAsked(m.file, m.offset);
        break;
      case 'inverse': {
        const hit = this.#inverse(m.page, m.x, m.y);
        this.#emit({ type: 'inverse', id: m.id, file: hit?.file ?? '', line: hit?.line ?? 0, version: hit?.version ?? 0 });
        break;
      }
      case 'export':
        this.#export(m);
        break;
    }
    this.#actor?.kick();
  }

  // ------------------------------------------------------------------ opening

  #fail(message: string, detail = message, kind: 'internal' | 'tool' = 'internal', help?: string): void {
    this.#state = { kind: 'failed' };
    this.#emit({ type: 'diagnostics', epoch: 0, from: 0, items: [{ severity: 'error', kind, message, ...(help ? { help } : {}) }] });
    this.#emit({ type: 'status', phase: 'failed', epoch: 0, current: 0, detail });
  }

  #open(m: OpenProject): void {
    if (this.#state.kind !== 'none') {
      this.#emit({ type: 'diagnostics', epoch: this.conductor?.epoch ?? 0, from: 0, items: [{ severity: 'error', kind: 'internal', message: 'this session already has a project open' }] });
      return;
    }
    const choice = engineFor(m.engine);
    if (!choice.ok) return this.#fail(choice.message, `${m.engine} is not available`, 'tool');
    this.#openMessage = m;
    this.#profile = choice.profile;
    const kind: FormatKind = choice.profile.format;
    const given = this.options.tree;
    if (given?.formats[kind]) {
      this.#ready(m, given, null);
      return;
    }
    this.#emit({ type: 'status', phase: 'booting', epoch: 0, current: 0, detail: 'opening the TeX distribution' });
    // The state is 'opening' before the body runs: with a distribution given (no await before
    // #start), the body sets the next state synchronously, and must not be overwritten.
    const opening: { kind: 'opening'; promise: Promise<void> } = { kind: 'opening', promise: Promise.resolve() };
    this.#state = opening;
    opening.promise = (async () => {
      try {
        const d = this.options.distribution;
        const dist = typeof d === 'function' || d === undefined
          ? await (d ?? openDistribution)({
              ...(this.options.resources ? { resources: this.options.resources } : {}),
              bibliography: m.settings.bibliography,
              shellEscape: m.settings.shellEscape,
              nativePrograms: m.settings.nativePrograms === true,
              engine: choice.profile.kind,
            })
          : d;
        this.distribution = dist;
        const base = given ?? dist.tree;
        const ready = this.#cachedFormat(base, kind, dist.formats);
        if (ready) {
          this.#ready(m, ready, dist);
          return;
        }
        const build = await FormatBuild.start(base, kind, { engineDir: this.resources.engineDir });
        this.#state = { kind: 'format', build, base, dist, m };
        this.#emit({ type: 'status', phase: 'booting', epoch: 0, current: 0, detail: `building ${build.recipe.name}.fmt, once for this TeX distribution (${base.label}); this takes a few seconds` });
      } catch (e) {
        const msg = (e as Error).message;
        if (e instanceof NoTexLive) this.#fail(msg, 'no TeX Live', 'tool', e.searched.length > 0 ? `Looked in: ${e.searched.join('; ')}.` : undefined);
        else if (/tfpdftex|tfluatex/.test(msg)) this.#fail(`the engine was not found (${msg}); build it, or point SessionResources.engineDir (TEXFORGE_ENGINE_DIR in development) at it`, 'no engine');
        else this.#fail(`the TeX distribution could not be opened: ${msg}`, 'no TeX distribution');
      }
    })();
  }

  #cachedFormat(base: TexTree, kind: FormatKind, cache: FormatCache): TexTree | null {
    const recipe = formatRecipe(kind);
    const key = formatKey(base, recipe, engineBuildId(this.resources.engineDir, formatEngine(kind)));
    const bytes = cache.get(key, recipe.name);
    if (!bytes) return null;
    this.format = { kind, name: recipe.name, key, bytes, log: '', ms: 0, cached: true };
    return mountFormat(base, this.format);
  }

  /** One slice of the format build. */
  #formatStep(s: Extract<OpenState, { kind: 'format' }>): void {
    const r = s.build.step(this.options.formatSlice ?? 2048);
    if (r === 'running') return;
    if (r === 'failed') {
      this.#fail(`the format ${s.build.recipe.name}.fmt could not be built: ${s.build.error}`, `format ${s.build.recipe.name} failed`);
      return;
    }
    const result = s.build.result!;
    this.format = result;
    s.dist?.formats.put(result, s.base);
    this.#emit({ type: 'status', phase: 'booting', epoch: 0, current: 0, detail: `built ${result.name}.fmt in ${(result.ms / 1000).toFixed(1)} s` });
    this.#ready(s.m, mountFormat(s.base, result), s.dist);
  }

  /**
   * The format is mounted. LuaLaTeX also needs its cache tree /v (luatex-var.ts): made, and seeded
   * once (the font name database and Latin Modern's caches) before the document's first run.
   */
  #ready(m: OpenProject, tree: TexTree, dist: Distribution | null): void {
    const profile = this.#profile!;
    if (profile.kind !== 'luatex') return this.#start(m, tree, dist);
    const engineDir = this.resources.engineDir;
    let buildId: string;
    let dir: string;
    try {
      buildId = engineBuildId(engineDir, 'luatex');
      dir = this.options.luaVar ?? luaVarDir(this.resources, tree, buildId);
      prepareLuaVar(dir);
    } catch (e) {
      return this.#fail(`LuaLaTeX's font cache directory could not be made: ${(e as Error).message}`, 'no font cache');
    }
    this.cache = luaVarDisk(dir, (miss) => this.#cacheMiss(miss));
    if (luaVarSeeded(dir)) return this.#start(m, tree, dist);
    this.#emit({ type: 'status', phase: 'booting', epoch: 0, current: 0, detail: 'LuaLaTeX: preparing the font cache, once for this TeX distribution (the font name database and Latin Modern)' });
    const opening: { kind: 'opening'; promise: Promise<void> } = { kind: 'opening', promise: Promise.resolve() };
    this.#state = opening;
    opening.promise = (async () => {
      try {
        const seed = await LuaVarSeed.start({ dir, tree, cache: this.cache!, engineDir, now: this.#now(m), buildId });
        this.#state = { kind: 'seed', seed, tree, dist, m };
      } catch (e) {
        this.#fail(`LuaLaTeX could not be started: ${(e as Error).message}`, 'no engine');
      }
    })();
  }

  /** One slice of seeding LuaLaTeX's cache tree. A failure is reported, and the document runs anyway. */
  #seedStep(s: Extract<OpenState, { kind: 'seed' }>): void {
    const r = s.seed.step();
    if (r === 'running') return;
    if (r === 'failed') {
      this.#emit({ type: 'diagnostics', epoch: 0, from: 0, items: [{ severity: 'warning', kind: 'tool', message: `${s.seed.error}; the document's first run builds what it needs` }] });
    } else {
      this.#emit({ type: 'status', phase: 'booting', epoch: 0, current: 0, detail: `LuaLaTeX: font cache ready in ${(s.seed.ms / 1000).toFixed(1)} s` });
    }
    this.#start(s.m, s.tree, s.dist);
  }

  /** luaotfload is about to build a cache file (luatex-var.ts `CacheWatch`): say why the preview pauses. */
  #cacheMiss(miss: CacheMiss): void {
    const c = this.conductor;
    const phase = !c ? 'booting' : c.phase === 'settled' || c.phase === 'failed' ? 'typesetting' : c.phase;
    this.#emit({ type: 'status', phase, epoch: c?.epoch ?? 0, current: c?.deliveredUpTo ?? 0, detail: cacheMissDetail(miss) });
  }

  #now(m: OpenProject): number {
    return typeof m.settings.date === 'object' ? m.settings.date.fixed : localNoonAsUtc();
  }

  #start(m: OpenProject, tree: TexTree, dist: Distribution | null): void {
    const now = this.#now(m);
    const projectOf = this.options.project ?? dist?.project;
    if (!projectOf) {
      this.#fail('no project folder source (no distribution was opened and none was given)');
      return;
    }
    this.#home = dist ? homeTreeState(dist) : null;
    const outside = this.#outsideAccess(m);
    // The distribution's project source refuses every link out of the folder (texdist
    // ConfinedDisk). With files outside the project the VFS reads the folder itself, following
    // links, and confines it as BuildSettings.outside says (OutsideAccess.project).
    const project = outside && !this.options.project ? new NodeDisk(outside.root) : projectOf(m.root);
    this.outside = outside;
    const profile = this.#profile!;
    this.host = new EngineHost({
      project,
      ...(outside ? { outside } : {}),
      main: m.main,
      now,
      tree,
      format: profile.format,
      preview: this.options.preview ?? true,
      // A seed for the first open only: a restart starts with nothing generated.
      generation: this.#lastEpoch === 0 ? this.options.generation : undefined,
      tools: this.options.tools ?? dist?.tools ?? [],
      ...(this.cache ? { cache: this.cache } : {}),
      store: this.options.store ?? (profile.checkpointBytes !== undefined ? new CheckpointStore({ zeroExcess: true, capBytes: profile.checkpointBytes }) : undefined),
      engine: this.options.engine,
      engineDir: this.resources.engineDir,
      clock: this.clock,
      costs: this.options.costs,
      pollLimit: this.options.pollLimit,
      loopLimit: this.options.loopLimit,
      missing: (name, format) => this.#missing(name, format),
    });
    const host = this.host;
    this.#lines = new LineHistory((f) => host.vfs.project.disk.file(f)?.bytes ?? null);
    this.conductor = new Conductor({
      ...this.options.conductor,
      epoch: this.#lastEpoch,
      host: this.host,
      emit: (x, t) => this.#emit(x, t),
      delivered: (p) => {
        this.#held.set(p.index, { epoch: p.epoch, versions: p.versions, sync: p.sync, current: null });
        this.#follow(p.index);
      },
    });
    this.#state = { kind: 'ready' };
    const w = this.options.watchOutside ?? this.options.autoRun !== false;
    if (outside && w) this.#watcher = new OutsideWatcher((paths) => this.outsideChanged(paths), typeof w === 'object' ? w : {});
    for (const e of this.#early.splice(0)) this.receive(e);
  }

  /**
   * BuildSettings.outside for a project that is a folder on this computer; null otherwise (a
   * project given as a disk source with no folder behind it reads nothing outside, as before).
   * Absent means an empty list (protocol); the application and `tf` send 'any' by default.
   */
  #outsideAccess(m: OpenProject): OutsideAccess | null {
    if (!nodePath.isAbsolute(m.root) || !fs.existsSync(m.root)) return null;
    return new OutsideAccess(m.root, m.settings.outside ?? []);
  }

  /**
   * Files outside the project may have changed on disk (engine paths, as `EngineHost.vfs.watched()`
   * lists them): the watcher calls this, and so may a caller that drives the session itself. Those
   * that really changed are applied as an edit; how many is returned.
   */
  outsideChanged(paths: readonly string[]): number {
    const host = this.host;
    const c = this.conductor;
    if (!host || !c || this.#disposed) return 0;
    const changed = host.vfs.outsideDiffers(paths);
    if (changed.length === 0) return 0;
    this.#changeCount++;
    c.outsideChanged(changed);
    this.#actor?.kick();
    return changed.length;
  }

  /**
   * After a miss: if TEXMFHOME changed since the distribution was opened (a file added, the
   * folder made), start again, which opens the distribution anew (as after an install). At most
   * every two seconds.
   */
  #homeCheck(): void {
    const dist = this.distribution;
    const now = Date.now();
    if (!dist || this.#home === null || now - this.#homeChecked < 2000) return;
    this.#homeChecked = now;
    if (homeTreeState(dist) === this.#home) return;
    this.#restartPending = true;
    this.#actor?.kick();
  }

  /** Watch what the run has read outside since the last time; check those for a change meanwhile. */
  #syncWatch(): void {
    const host = this.host;
    const w = this.#watcher;
    if (!host || !w || host.vfs.seenCount === this.#watchSeen) return;
    this.#watchSeen = host.vfs.seenCount;
    const before = new Set(w.paths);
    const list = host.vfs.watched();
    w.add(list);
    const fresh = list.map((x) => x.path).filter((p) => !before.has(p));
    if (fresh.length > 0) this.outsideChanged(fresh);
  }

  /**
   * `EngineEvents.missing` (docs/04 §8). The engine does not call it yet (patch 0012 is not built):
   * a missing file is reported from the error TeX gives (conductor.ts `missingFileOf`). When it
   * does, this is where the packages-on-demand service is reached (texdist `onMissing`, through the
   * distribution): the run gives up on the file now; an install restarts the session.
   */
  #missing(name: string, format: number): 'give-up' | 'retry' {
    this.missing.push({ name, format });
    const dist = this.distribution;
    if (dist) {
      void dist.onMissing(name, format).then(
        (o) => {
          if (o.action !== 'restart') return;
          // Not now: a step may be in flight (the hook is called from inside the engine).
          this.#restartPending = true;
          this.#actor?.kick();
        },
        () => {},
      );
    }
    return 'give-up';
  }

  /** Start again from nothing with the same project (after the per-user tree changed). */
  /**
   * Start again on the same project: a new distribution (discovery again: a package installed,
   * TEXMFHOME changed), engine host and conductor; the editor's text is kept. Nothing typeset is
   * kept: no checkpoint, no generated file (`.aux`, `.bbl`, `.toc` …), no object given out (the
   * pages and their resources are sent again). Formats and font caches are kept: they depend on
   * the trees only, and are checked against them as at every open. `clear-cache` ("Typeset from
   * scratch") comes here too. Epochs go on from the last one the client saw.
   */
  #restart(): void {
    const m = this.#openMessage;
    if (!m || this.#disposed) return;
    this.#lastEpoch = Math.max(this.#lastEpoch, this.conductor?.epoch ?? 0);
    // The editor's text as the session has it: what the host applied (with the versions of files
    // reported unchanged), then what the conductor still holds (a keystroke just before).
    const changes = [...(this.host?.projectChanges() ?? []), ...(this.conductor?.unappliedChanges ?? [])];
    this.#watcher?.dispose();
    this.#watcher = null;
    this.#watchSeen = -1;
    this.conductor?.dispose();
    this.host?.dispose();
    this.conductor = null;
    this.host = null;
    this.#held.clear();
    this.#state = { kind: 'none' };
    this.distribution = null;
    this.#open(m);
    if (changes.length > 0) this.receive({ type: 'files', changes });
  }

  // ------------------------------------------------------------------ the step

  /** One actor step. Called by the actor loop, or directly when `autoRun` is false. */
  async step(): Promise<StepResult> {
    if (this.#disposed) return { busy: false };
    if (this.#restartPending) {
      this.#restartPending = false;
      this.#restart();
      return { busy: true };
    }
    const s = this.#state;
    if (s.kind === 'opening') {
      await s.promise;
      return { busy: this.#state.kind !== 'failed' };
    }
    if (s.kind === 'format') {
      this.#formatStep(s);
      return { busy: this.#state.kind !== 'failed' };
    }
    if (s.kind === 'seed') {
      this.#seedStep(s);
      return { busy: this.#state.kind !== 'failed' };
    }
    if (!this.conductor) return { busy: false };
    const job = this.#exports[0];
    // An export's step when the live session has nothing urgent: no keystroke's page to come.
    if (job && !this.conductor.targetPending && this.conductor.pendingChanges === 0) {
      const r = this.conductor.quiet ? { busy: false } : await this.conductor.step();
      await this.#exportStep(job);
      return { busy: true, ...(r.wakeAt !== undefined ? { wakeAt: r.wakeAt } : {}) };
    }
    return this.conductor.step();
  }

  /** Resolves when the actor loop is next idle (autoRun only). */
  idle(): Promise<void> {
    return this.#actor?.idle() ?? Promise.resolve();
  }

  // ------------------------------------------------------------------ what the client holds

  #observe(m: SessionMessage): void {
    switch (m.type) {
      case 'invalidated':
        if (m.total !== undefined) for (const i of [...this.#held.keys()]) if (i >= m.total) this.#held.delete(i);
        break;
      case 'diagnostics':
        // A file not found may be one just put in TEXMFHOME, which has no ls-R and is read once.
        if (m.items.some((d) => (d.kind === 'file' && d.needs === undefined) || (d.kind === 'tool' && /couldn't open|not found/i.test(d.message)))) this.#homeCheck();
        break;
      case 'status':
        if (m.phase === 'failed' && this.host && (this.host.status === 'dead' || this.host.stopReason !== null)) this.#logs.keepFailed(this.host, m.epoch);
        if (m.phase === 'settled' || m.phase === 'failed') this.#syncWatch();
        if (m.phase === 'settled') {
          if (m.total !== undefined) for (const i of [...this.#held.keys()]) if (i >= m.total) this.#held.delete(i);
          this.#structure();
          this.#prune();
        }
        break;
    }
  }

  #structure(): void {
    const host = this.host;
    if (!host) return;
    const s = structureOf(host);
    const key = JSON.stringify(s);
    if (key === this.#structureKey || this.#disposed) return;
    this.#structureKey = key;
    this.context.emit(s);
  }

  /** Line changes older than every page's version are no longer needed. */
  #prune(): void {
    const lines = this.#lines;
    if (!lines) return;
    lines.prune((f) => {
      let oldest = lines.version(f);
      for (const p of this.#held.values()) oldest = Math.min(oldest, p.versions[f] ?? DISK);
      return oldest;
    });
  }

  /** A held page's records with files as FileIds and lines mapped to the current versions. */
  #current(index: number, p: HeldPage): SyncData | null {
    if (!p.sync) return null;
    if (p.current && p.current.at === this.#changeCount) return p.current.data;
    const lines = this.#lines!;
    const files = p.sync.files.map(fileIdOf);
    let records = p.sync.records;
    const stale = files.map((f) => {
      const from = p.versions[f] ?? DISK;
      return from !== lines.version(f) ? from : null;
    });
    if (stale.some((x) => x !== null)) {
      records = records.slice();
      for (let i = 0; i < records.length; i += RECORD) {
        const ref = records[i + 5]!;
        const from = stale[ref];
        if (from === null || from === undefined || !(records[i + 6]! > 0)) continue;
        records[i + 6] = lines.map(files[ref]!, records[i + 6]!, from, lines.version(files[ref]!));
      }
    }
    const data: SyncData = { index, records, files };
    p.current = { at: this.#changeCount, data };
    return data;
  }

  /**
   * The lines of `file` a held page's current records hold (#current's records): positive,
   * ascending, each once. Made from the lines as sent, mapped to the current version as #current
   * maps each record's line, so that a change does not make every page's records be read again.
   */
  #linesOf(p: HeldPage, file: FileId): readonly number[] {
    if (!p.sync) return [];
    if (p.linesAt !== this.#changeCount) {
      p.lines = new Map();
      p.linesAt = this.#changeCount;
    }
    const known = p.lines!.get(file);
    if (known) return known;
    let raw = p.raw?.get(file);
    if (!raw) {
      raw = [];
      // The file's records as search.ts reads them: the first entry naming the file.
      const ref = p.sync.files.findIndex((f) => fileIdOf(f) === file);
      if (ref >= 0) {
        const r = p.sync.records;
        const all: number[] = [];
        for (let i = 0; i < r.length; i += RECORD) if (r[i + 5] === ref && r[i + 6]! > 0) all.push(r[i + 6]!);
        raw = sortedUnique(all);
      }
      (p.raw ??= new Map()).set(file, raw);
    }
    const lines = this.#lines!;
    const from = p.versions[file] ?? DISK;
    const now = lines.version(file);
    const out = from === now ? raw : sortedUnique(raw.map((l) => lines.map(file, l, from, now)).filter((l) => l > 0));
    p.lines!.set(file, out);
    return out;
  }

  /**
   * Whether forward search for `line` of `file` can put held page `index` first. Search looks for
   * one line: `line` itself if some held page has records of it, else the nearest line of the
   * file that has records, the earlier on a tie (search.ts forwardHits); every place it returns
   * is on a page with records of that line. So the page can come first only if it has them. This
   * is that necessary condition, from each page's lines (made once per change), so that the
   * search over every held page runs for the pages that hold the cursor and not for each page
   * delivered.
   */
  #mayLead(index: number, p: HeldPage, file: FileId, line: number): boolean {
    const own = this.#linesOf(p, file);
    if (hasSorted(own, line)) return true;
    let dist = nearestDistance(own, line);
    for (const [i, q] of this.#held) {
      if (i === index) continue;
      const s = this.#linesOf(q, file);
      if (hasSorted(s, line)) return false;
      dist = Math.min(dist, nearestDistance(s, line));
    }
    if (!Number.isFinite(dist)) return false;
    return hasSorted(own, line - dist) || hasSorted(own, line + dist);
  }

  #forward(file: FileId, offset: number): Array<{ page: number; rect: [number, number, number, number] }> {
    const lines = this.#lines;
    if (!lines) return [];
    const line = lines.lineOfOffset(file, offset);
    const column = this.options.forwardColumns ? columnOf(lines.text(file), offset) : undefined;
    const pages: SyncData[] = [];
    for (const [i, p] of [...this.#held].sort((a, b) => a[0] - b[0])) {
      const d = this.#current(i, p);
      if (d) pages.push(d);
    }
    return forwardSearch(pages, file, line, column).map((h) => ({ page: h.page, rect: h.rect }));
  }

  #inverse(page: number, x: number, y: number): { file: FileId; line: number; version: number } | null {
    const p = this.#held.get(page);
    const lines = this.#lines;
    if (!p?.sync || !lines) return null;
    const files = p.sync.files.map(fileIdOf);
    const hit = inverseSearch({ index: page, records: p.sync.records, files }, x, y);
    if (!hit) return null;
    if (hit.file.startsWith('/')) return { file: hit.file, line: hit.line, version: 0 };
    const now = lines.version(hit.file);
    return { file: hit.file, line: lines.map(hit.file, hit.line, p.versions[hit.file] ?? DISK, now), version: Math.max(0, now) };
  }

  /**
   * Following the cursor (docs/03): page `index` has just been delivered. If `View.follow` is set
   * and this is the page that holds the cursor's line (the first page forward search finds it on),
   * send where it is, unless that page and position were the last ones sent.
   */
  #follow(index: number): void {
    const v = this.conductor?.currentView;
    if (!v?.follow || !v.cursor) return;
    const held = this.#held.get(index);
    if (!held?.sync || !held.sync.files.some((f) => fileIdOf(f) === v.cursor!.file)) return;
    const lines = this.#lines;
    if (!lines || !this.#mayLead(index, held, v.cursor.file, lines.lineOfOffset(v.cursor.file, v.cursor.offset))) return;
    const hits = this.#forward(v.cursor.file, v.cursor.offset);
    if (hits.length === 0 || hits[0]!.page !== index) return;
    const key = JSON.stringify([hits[0]!.page, hits[0]!.rect]);
    if (key === this.#followKey) return;
    this.#followKey = key;
    this.#emit({ type: 'forward', id: 0, hits });
  }

  // ------------------------------------------------------------------ export

  #export(m: Extract<ClientMessage, { type: 'export' }>): void {
    const refuse = (message: string, needs?: 'native-programs') =>
      this.#emit({ type: 'export', id: m.id, ok: false, diagnostics: [{ severity: 'error', kind: 'tool', message, ...(needs ? { needs } : {}) }] });
    if (m.engine === 'native') {
      if (this.#openMessage?.settings.nativePrograms !== true) {
        return refuse(
          'Exporting with the TeX Live programs runs latexmk, a program installed on this computer, which also executes the project\'s latexmkrc files. This project has not been allowed to run programs.',
          'native-programs',
        );
      }
      return refuse('Exporting with the TeX Live programs (latexmk) is not available in this version: export with the built-in engine.');
    }
    const host = this.host;
    const m0 = this.#openMessage;
    if (!host || !m0 || !this.#lines || this.#state.kind !== 'ready') return refuse('The project is not open yet: nothing to export.');
    const job = new ExportJob({
      to: m.to,
      project: host.options.project,
      main: m0.main,
      now: host.options.now,
      tree: host.options.tree,
      format: this.#profile!.format,
      changes: this.#lines.changes(),
      generation: host.vfs.generation,
      tools: host.options.tools ?? [],
      engine: this.options.engine,
      engineDir: this.resources.engineDir,
      clock: this.clock,
      ...(this.cache ? { cache: this.cache } : {}),
      ...(this.outside ? { outside: this.outside } : {}),
    });
    this.#exports.push({ id: m.id, job });
    this.#exportStatus(job);
  }

  async #exportStep(e: { id: number; job: ExportJob }): Promise<void> {
    const before = e.job.passes;
    await e.job.step();
    const o = e.job.outcome;
    if (!o) {
      if (e.job.passes !== before) this.#exportStatus(e.job);
      return;
    }
    this.#exports.shift();
    this.#emit(o.ok ? { type: 'export', id: e.id, ok: true, path: o.path, diagnostics: o.diagnostics } : { type: 'export', id: e.id, ok: false, diagnostics: o.diagnostics });
  }

  /** A status message saying how the export is going, in the live session's phase and epoch. */
  #exportStatus(job: ExportJob): void {
    const c = this.conductor;
    if (!c || c.pendingChanges > 0) return;
    this.#emit({ type: 'status', phase: c.phase, epoch: c.epoch, current: c.deliveredUpTo, detail: job.detail });
  }

  /** `resource`: the client lacks these shared objects (after a reload): their latest versions. */
  #resources(nums: number[]): void {
    const host = this.host;
    const epoch = this.conductor?.epoch ?? 0;
    // Numbers below zero are logs (docs/03 "Logs"); the others PDF objects.
    const logs = nums.filter((n) => n < 0);
    const objects = [
      ...(host && this.conductor ? nums.filter((n) => n >= 0).map((n) => host.objects.object(n)).filter((o): o is NonNullable<typeof o> => !!o) : []),
      ...(logs.length > 0 ? this.#logs.objects(logs, host, epoch, (d) => diagnosticOf(d, () => undefined).message) : []),
    ];
    if (objects.length > 0) this.#emit({ type: 'resources', epoch, objects }, objects.map((o) => o.bytes.buffer as ArrayBuffer));
  }

  #crash(e: unknown): void {
    const message = `internal error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`;
    this.#emit({ type: 'status', phase: 'failed', epoch: this.conductor?.epoch ?? 0, current: 0, detail: 'internal error' });
    this.#emit({ type: 'diagnostics', epoch: this.conductor?.epoch ?? 0, from: 0, items: [{ severity: 'error', kind: 'internal', message }] });
  }

  dispose(): void {
    this.#disposed = true;
    this.#watcher?.dispose();
    this.#watcher = null;
    for (const e of this.#exports.splice(0)) e.job.dispose();
    this.#actor?.dispose();
    this.conductor?.dispose();
    this.host?.dispose();
    if (this.#state.kind === 'format') this.#state.build.dispose();
  }
}

/**
 * The `SessionFactory` for the app's core process and `tf` (packages/protocol/src/host.ts). With
 * options (the resources, above all), a session that uses them; `sessionFactory(options)` makes a
 * factory of that.
 */
export const createSession = (context: SessionContext, options: SessionOptions = {}): Session => new Session(context, options);

/** A `SessionFactory` whose sessions are made with `options` (their resources). */
export function sessionFactory(options: SessionOptions): SessionFactory {
  return (context) => new Session(context, options);
}

export type { FileChange };

/** The share of the cursor's line before it, leading and trailing blanks left out (0 to 1), or undefined. */
export function columnOf(text: Uint8Array | null, offset: number): number | undefined {
  if (!text) return undefined;
  let s = Math.min(offset, text.length);
  while (s > 0 && text[s - 1] !== 0x0a) s--;
  let e = Math.min(offset, text.length);
  while (e < text.length && text[e] !== 0x0a && text[e] !== 0x0d) e++;
  const blank = (b: number | undefined) => b === 0x20 || b === 0x09;
  while (s < e && blank(text[s])) s++;
  while (e > s && blank(text[e - 1])) e--;
  if (e <= s) return undefined;
  return Math.min(1, Math.max(0, (offset - s) / (e - s)));
}

/** `a` sorted ascending, each value once. */
function sortedUnique(a: number[]): number[] {
  a.sort((x, y) => x - y);
  const out: number[] = [];
  for (const l of a) if (out.length === 0 || out[out.length - 1] !== l) out.push(l);
  return out;
}

/** Index of the first element of ascending `s` that is at least `x`. */
function lowerBound(s: readonly number[], x: number): number {
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (s[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function hasSorted(s: readonly number[], x: number): boolean {
  const i = lowerBound(s, x);
  return i < s.length && s[i] === x;
}

/** The least |l − x| over ascending `s`, Infinity if it is empty. */
function nearestDistance(s: readonly number[], x: number): number {
  const i = lowerBound(s, x);
  let d = Infinity;
  if (i < s.length) d = s[i]! - x;
  if (i > 0) d = Math.min(d, x - s[i - 1]!);
  return d;
}
