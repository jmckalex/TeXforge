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
  Diagnostic,
  FileChange,
  FileId,
  OpenProject,
  SessionContext,
  SessionFactory,
  SessionHost,
  SessionMemory,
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
import { engineFor, enginePreviews } from '../host/engines.ts';
import type { EngineProfile } from '../host/engines.ts';
import { FormatBuild, formatKey, formatRecipe, engineBuildId, mountFormat } from '../host/format.ts';
import type { FormatCache, FormatResult } from '../host/format.ts';
import { defaultResources } from '../host/resources.ts';
import type { SessionResources } from '../host/resources.ts';
import type { FormatKind, TexTree } from '../host/tree.ts';
import { formatEngine } from '../host/tree.ts';
import { cacheMissDetail, LuaVarSeed, luaVarDir, luaVarDisk, luaVarState, prepareLuaVar } from '../host/luatex-var.ts';
import type { CacheMiss } from '../host/luatex-var.ts';
import { seedXeVar } from '../host/xetex-seed.ts';
import type { XeSeedResult } from '../host/xetex-seed.ts';
import { prepareXeVar, xeVarDir, xeVarDisk, xeVarState } from '../host/xetex-var.ts';
import { forwardSearch, has, insteadOf, inverseSearch, nearby, shownOf, solid } from '../sync/search.ts';
import { columnOf, readingOf } from '../sync/column.ts';
import type { Reading } from '../sync/column.ts';
import type { Nearby, SyncData } from '../sync/search.ts';
import type { SyncPage } from '../sync/synctex.ts';
import { RECORD } from '../sync/synctex.ts';
import type { DiskSource, WritableDisk } from '../vfs/disk.ts';
import { NodeDisk } from '../vfs/disk.ts';
import { OutsideAccess, within } from '../vfs/outside.ts';
import { isMetafontDiagnostic } from '../host/metafont.ts';
import { fontMakerFor } from '../host/font-maker.ts';
import { FigureWork } from '../figures/figure-work.ts';
import { FigureLedger, refusalMessage, writeFigures } from '../figures/write.ts';
import type { FigureFiles } from '../figures/write.ts';
import { sameBytes } from '../journal/change.ts';
import { FontWork } from '../conductor/font-work.ts';
import { OutsideWatcher } from './outside-watch.ts';
import type { OutsideWatchOptions } from './outside-watch.ts';
import { ExportJob } from './export.ts';
import { isFigureEngine } from '@texforge/texdist';
import { defaultDvips } from './dvips-route.ts';
import type { DvipsFactory, SessionConverter } from './dvips-route.ts';
import { DviDelivery, MadeCache } from '../conductor/dvi-delivery.ts';
import { engineHandsDvi } from '../host/engines.ts';
import type { ExportSpec, XdvToPdf } from './export.ts';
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
   * Project files changed on disk (`disk` messages, docs/03 §2) are gathered until none has come
   * for `quietMs`, and for at most `waitMs` after the first, then looked at together: a script
   * writing ten figures, or a save by rename, is one change and one run. Default 250 and 2000.
   */
  diskGather?: { quietMs?: number; waitMs?: number };
  /**
   * Forward search (asked, and following the cursor) puts first the place the cursor's column is
   * typeset in, when its line is typeset in several: a soft-wrapped paragraph, a line broken
   * across a page, a footnote (sync/search.ts, sync/column.ts). Default true; false: the first
   * place of the line. The oracle's follow check (`compareFollow`) takes the column as well.
   */
  forwardColumns?: boolean;
  /** Slice length of a format build, in quiescent points. Default 2048 (a few ms). */
  formatSlice?: number;
  /**
   * LuaLaTeX's cache tree /v (luatex-var.ts): a directory. Default the data directory's for the
   * engine build and trees, made and seeded at the first open.
   */
  luaVar?: string;
  /**
   * XeTeX's cache tree /v (xetex-var.ts): a directory. Default the data directory's for the engine
   * build and trees, made and filled at the first open (in a worker thread, xetex-seed.ts).
   */
  xeVar?: string;
  /** Fill XeTeX's font cache in this thread rather than a worker (tests that count what is read). */
  xeSeedInline?: boolean;
  /** XeTeX's exported PDF from its XDV (export.ts `XdvToPdf`). Default: the module's xdvipdfmx. */
  xdvToPdf?: XdvToPdf;
  /**
   * Fonts that exist only as Metafont source are made with TeXforge's own Metafont when the
   * resources have it (host/font-maker.ts). false: never (the run's diagnostic says what is missing).
   */
  metafont?: boolean;
  /**
   * The `latex` route's converter, dvips and Ghostscript (dvips-route.ts): its pages for the
   * preview, its PDF for the export. Default `defaultDvips`.
   */
  dvips?: DvipsFactory;
  /** The `latex` route: wait for each page's conversion in the step that asks for it (the oracle). */
  dvipsInline?: boolean;
  /**
   * TikZ's figures (docs/19 §4): made in the background while the picture is typeset in place
   * (the application, the default), or waited for before the run goes on (`tf`, the oracle).
   */
  figureMode?: 'background' | 'wait';
  /** The `latex` route: pages made, kept by their DVI (shared with the oracle's reference). */
  dvipsCache?: MadeCache;
}

/** What the session knows of a page the client holds, for forward and inverse search. */
interface HeldPage {
  epoch: number;
  versions: Record<FileId, number>;
  sync: SyncPage | null;
  /** `sync` with files as FileIds and lines in the current versions, made on demand. */
  current: { at: number; data: SyncData } | null;
  /**
   * Per file, the lines its records hold (positive, ascending, each once), all and those of
   * records with an area: `raw` as sent, made once; `lines` in the current versions, made on
   * demand for change `linesAt`.
   */
  raw?: Map<FileId, LinesHeld>;
  lines?: Map<FileId, LinesHeld>;
  linesAt?: number;
}

/** The lines a page's records of a file hold: every record's, those of records with an area, those the page shows (search.ts linesShown). */
interface LinesHeld {
  all: number[];
  solid: number[];
  shown: number[];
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
  /** LuaTeX's or XeTeX's cache tree /v, once prepared (luatex-var.ts, xetex-var.ts). */
  cache: WritableDisk | null = null;
  /** XeTeX's cache tree and its filling, started as soon as the trees are known (xetex-seed.ts). */
  #xe: { dir: string; seed: Promise<XeSeedResult> | null; refresh: boolean } | null = null;
  /** The last filling of XeTeX's font cache this session waited for (tests, the handover). */
  xeSeed: XeSeedResult | null = null;
  #restartPending = false;
  /** The epoch the client saw last from a conductor this session has dropped (#restart). */
  #lastEpoch = 0;
  /** The last unasked forward reply (page and position), so that it is not sent twice. */
  #followKey = '';
  #exports: Array<{ id: number; job: ExportJob }> = [];
  /** The `latex` route's converter, while the session runs on it. */
  converter: SessionConverter | null = null;
  /** Requests from the engine's missing-file hook (patch 0012), for tests and the handover. */
  readonly missing: Array<{ name: string; format: number }> = [];
  /** Files outside the project (vfs/outside.ts), when the project is a folder on this computer. */
  outside: OutsideAccess | null = null;
  #watcher: OutsideWatcher | null = null;
  #watchSeen = -1;
  /** TEXMFHOME as the distribution found it (`homeTreeState`), and when it was last checked. */
  #home: string | null = null;
  #homeChecked = 0;
  /** The last run said a font made only from Metafont was missing (#fontCheck). */
  #fontMiss = false;
  /** Fonts made from Metafont for this session's runs (conductor/font-work.ts), or null without Metafont. */
  #fontWork: FontWork | null = null;
  /** TikZ's figures (figures/figure-work.ts): made when shell escape is on. */
  #figureWork: FigureWork | null = null;

  #exportFigures: ExportSpec['figures'] | null = null;
  /** TikZ figure files not saved, said once each in this session (docs/19 §6): file → warning. */
  readonly #figureNotes = new Map<string, Diagnostic>();
  readonly #figuresWarned = new Set<string>();
  /** What was last saved of each figure, so that an unchanged figure is not looked at again. */
  readonly #figuresSaved = new Map<string, Uint8Array>();
  /** Project files changed on disk, heard and not yet looked at (#diskHeard). */
  readonly #disk = new Set<FileId>();
  #diskTimer: ReturnType<typeof setTimeout> | null = null;
  #diskSince = 0;

  /** TikZ's figures, when shell escape is on (tests, the oracle). */
  get figures(): FigureWork | null {
    return this.#figureWork;
  }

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
    // TikZ's figures are saved before the settled state is told (`tf watch --once` ends there).
    if (m.type === 'status' && m.phase === 'settled') this.#writeFigures();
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
        if (this.#fontMiss) this.#fontCheck();
        // A TikZ figure's file changed on disk: looked at again when next saved.
        for (const c of m.changes) {
          const f = /^(.*)\.(pdf|dpth|md5)$/.exec(c.file);
          if (f) this.#figuresSaved.delete(f[1]!);
        }
        if (this.conductor) {
          this.#lines?.apply(m.changes);
          this.conductor.filesChanged(m.changes);
        } else this.#early.push(m);
        break;
      case 'disk':
        this.#diskHeard(m.files);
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
      // The trees given with their format (the oracle, tests), and the distribution when it is
      // given as one: its shell-escape runner (the oracle's TikZ figures, docs/19 §5.5).
      const d = this.options.distribution;
      this.#ready(m, given, d && typeof d !== 'function' ? d : null);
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
        // XeTeX: fontconfig's cache is filled (in a worker) while the format is built.
        if (choice.profile.kind === 'xetex') this.#xeStart(base, m);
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
        else if (/tfpdftex|tfluatex|tfxetex/.test(msg)) this.#fail(`the engine was not found (${msg}); build it, or point SessionResources.engineDir (TEXFORGE_ENGINE_DIR in development) at it`, 'no engine');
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
   * once (the font name database and Latin Modern's caches) before the document's first run; and
   * when the computer's fonts have changed since, its names database brought up to date first.
   */
  #ready(m: OpenProject, tree: TexTree, dist: Distribution | null): void {
    const profile = this.#profile!;
    if (profile.kind === 'xetex') return this.#readyXe(m, tree, dist);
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
    const state = luaVarState(dir, tree.systemFonts?.fingerprint() ?? null);
    if (state === 'ready') return this.#start(m, tree, dist);
    const refresh = state === 'fonts-changed';
    this.#emit({
      type: 'status',
      phase: 'booting',
      epoch: 0,
      current: 0,
      detail: refresh
        ? "LuaLaTeX: the computer's fonts have changed; bringing the font name database up to date"
        : `LuaLaTeX: preparing the font cache, once for this TeX distribution${tree.systemFonts ? " and the computer's fonts" : ''} (the font name database and Latin Modern)`,
    });
    const opening: { kind: 'opening'; promise: Promise<void> } = { kind: 'opening', promise: Promise.resolve() };
    this.#state = opening;
    opening.promise = (async () => {
      try {
        const seed = await LuaVarSeed.start({ dir, tree, cache: this.cache!, engineDir, now: this.#now(m), buildId, refresh });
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
      this.#emit({ type: 'status', phase: 'booting', epoch: 0, current: 0, detail: `LuaLaTeX: ${s.seed.refresh ? 'font name database up to date' : 'font cache ready'} in ${(s.seed.ms / 1000).toFixed(1)} s` });
    }
    this.#start(s.m, s.tree, s.dist);
  }

  /**
   * XeTeX's cache tree: made, and fontconfig's cache filled before the document's first run, once
   * per distribution, and again for the computer's font folders when their fonts have changed
   * (xetex-var.ts). Started by #open while the format is built; here the session waits for it,
   * without blocking the thread: the scan runs in a worker (xetex-seed.ts). Returns the run, or
   * null when the cache is ready.
   */
  #xeStart(tree: TexTree, m: OpenProject): Promise<XeSeedResult> | null {
    if (this.#xe) return this.#xe.seed;
    const dir = this.options.xeVar ?? xeVarDir(this.resources, tree, engineBuildId(this.resources.engineDir, 'xetex'));
    prepareXeVar(dir, tree);
    const state = xeVarState(dir, tree.systemFonts?.fingerprint() ?? null);
    const refresh = state === 'fonts-changed';
    const seed = state === 'ready' ? null : seedXeVar({ tree, dir, resources: this.resources, refresh, now: this.#now(m), ...(this.options.xeSeedInline ? { inline: true } : {}) });
    this.#xe = { dir, seed, refresh };
    return seed;
  }

  #readyXe(m: OpenProject, tree: TexTree, dist: Distribution | null): void {
    let seed: Promise<XeSeedResult> | null;
    try {
      seed = this.#xeStart(tree, m);
    } catch (e) {
      return this.#fail(`XeTeX's font cache directory could not be made: ${(e as Error).message}`, 'no font cache');
    }
    const xe = this.#xe!;
    this.cache = xeVarDisk(xe.dir, () => this.#xeCacheMiss());
    if (!seed) return this.#start(m, tree, dist);
    this.#emit({
      type: 'status',
      phase: 'booting',
      epoch: 0,
      current: 0,
      detail: xe.refresh
        ? "XeLaTeX: the computer's fonts have changed; reading them again for the font list"
        : `XeLaTeX: preparing the font list, once for this TeX distribution${tree.systemFonts ? " and the computer's fonts" : ''}`,
    });
    const opening: { kind: 'opening'; promise: Promise<void> } = { kind: 'opening', promise: Promise.resolve() };
    this.#state = opening;
    opening.promise = seed.then((r) => {
      // Disposed, or started again meanwhile (#restart): that open waits for the same filling.
      if (this.#disposed || this.#state !== opening) return;
      this.xeSeed = r;
      if (!r.ok) {
        this.#emit({ type: 'diagnostics', epoch: 0, from: 0, items: [{ severity: 'warning', kind: 'tool', message: `${r.error ?? "XeTeX's font list could not be prepared"}; the document's first run reads the fonts it needs` }] });
      } else {
        this.#emit({ type: 'status', phase: 'booting', epoch: 0, current: 0, detail: `XeLaTeX: ${xe.refresh ? 'font list up to date' : 'font list ready'} in ${(r.ms / 1000).toFixed(1)} s` });
      }
      this.#xe = { ...xe, seed: null };
      this.#start(m, tree, dist);
    });
  }

  /** fontconfig is about to read a font folder for its cache during a document run: say why the preview pauses. */
  #xeCacheMiss(): void {
    const c = this.conductor;
    const phase = !c ? 'booting' : c.phase === 'settled' || c.phase === 'failed' ? 'typesetting' : c.phase;
    this.#emit({ type: 'status', phase, epoch: c?.epoch ?? 0, current: c?.deliveredUpTo ?? 0, detail: 'XeLaTeX: reading the fonts in a folder that changed, for the font list' });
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
    const outside = this.#outsideAccess(m, tree);
    // The `latex` route: pdfTeX hands its DVI pages over (preview mode), dvips and Ghostscript make
    // them PDF. Without either, the route cannot run.
    if (this.#profile!.format === 'dvilatex') {
      if (this.options.preview === false) return this.#fail('the latex route runs in preview mode only', 'latex is not available', 'tool');
      if (!this.options.engine && !engineHandsDvi(this.resources.engineDir)) {
        return this.#fail('this build of the pdfTeX engine does not hand its DVI pages over (patch 0020): DVI documents cannot be previewed', 'latex is not available', 'tool');
      }
      if (!this.converter) {
        const c = (this.options.dvips ?? defaultDvips)({ resources: this.resources, tree, prefer: process.env.TEXFORGE_TREE === 'builtin' ? 'builtin' : 'auto' });
        if (typeof c === 'string') return this.#fail(`DVI documents cannot be previewed: ${c}`, 'latex is not available', 'tool');
        this.converter = c;
        c.prepare?.();
      }
    }
    // The distribution's project source refuses every link out of the folder (texdist
    // ConfinedDisk). With files outside the project the VFS reads the folder itself, following
    // links, and confines it as BuildSettings.outside says (OutsideAccess.project).
    const project = outside && !this.options.project ? new NodeDisk(outside.root, { onFetched: (rel) => this.#fetched(`/p/${rel}`) }) : projectOf(m.root);
    this.outside = outside;
    const profile = this.#profile!;
    // Shell escape (docs/10 §6): the engine's \write18 reaches the runner, made below over the
    // host's VFS for the level the project was opened with.
    let shell: ReturnType<NonNullable<Distribution['shellEscape']>> | null = null;
    let heard: string[] = [];
    let needsGrant = false;
    this.host = new EngineHost({
      project,
      ...(outside ? { outside } : {}),
      main: m.main,
      now,
      tree,
      format: profile.format,
      // XeTeX's preview needs the xdvipdfmx linked into the engine (engines.ts `enginePreviews`).
      preview: this.options.preview ?? enginePreviews(this.resources.engineDir, profile.kind),
      // A seed for the first open only: a restart starts with nothing generated.
      generation: this.#lastEpoch === 0 ? this.options.generation : undefined,
      tools: this.options.tools ?? dist?.tools ?? [],
      ...(this.cache ? { cache: this.cache } : {}),
      store: this.options.store ?? (profile.checkpointBytes !== undefined ? new CheckpointStore({ zeroExcess: true, capBytes: profile.checkpointBytes, compressor: 'worker', maxColdRun: Infinity }) : undefined),
      engine: this.options.engine,
      engineDir: this.resources.engineDir,
      clock: this.clock,
      costs: this.options.costs,
      pollLimit: this.options.pollLimit,
      loopLimit: this.options.loopLimit,
      missing: (name, format) => this.#missing(name, format),
      // A request's messages, all marked when it was refused for want of the programs grant.
      system: (command) => {
        if (!shell) return -1;
        heard = [];
        needsGrant = false;
        const status = shell.system(command);
        for (const msg of heard) host.shellNote(msg, needsGrant);
        return status;
      },
    });
    const host = this.host;
    const progname = profile.format === 'lualatex' || profile.format === 'xelatex' || profile.format === 'xetex' ? profile.format : profile.format === 'plain' ? 'pdftex' : profile.format === 'dvilatex' ? 'latex' : 'pdflatex';
    // TikZ's figures (docs/19): figure jobs of the document's own engine, which answer the requests
    // `\tikzexternalize` makes through shell escape. A job's own shell escape has the session's
    // level and grant, and no figures (no nesting).
    const level = m.settings.shellEscape;
    const figures =
      level !== 'off' && dist?.shellEscape
        ? new FigureWork({
            main: host.vfs,
            progname,
            mode: this.options.figureMode ?? 'background',
            now: () => this.clock.now(),
            env: {
              jobname: host.jobname,
              now,
              tree,
              format: profile.format,
              engine: this.options.engine,
              engineDir: this.resources.engineDir,
              clock: this.clock,
              ...(this.cache ? { cache: this.cache } : {}),
              ...(outside ? { outside } : {}),
              ...(this.options.xdvToPdf ? { xdvToPdf: this.options.xdvToPdf } : {}),
              system: (vfs) => {
                const r = dist.shellEscape!(vfs, level, progname, { diagnostic: () => undefined, needsGrant: () => undefined });
                return (command) => r.system(command);
              },
            },
          })
        : null;
    this.#figureWork?.dispose();
    this.#figureWork = figures;
    // The export's figure requests (export.ts): only those; any other request of the export's is refused.
    this.#exportFigures = figures
      ? {
          system: (vfs) => {
            const r = dist!.shellEscape!(vfs, level, progname, { diagnostic: () => undefined, needsGrant: () => undefined, figures: figures.hookFor(vfs) });
            return (command) => (isFigureEngine((command.trim().split(/[\s'"]+/).find(Boolean) ?? '').replace(/^.*\//, '')) ? r.system(command) : -1);
          },
          runAll: () => figures.runAll(),
        }
      : null;
    shell = level !== 'off' ? (dist?.shellEscape?.(host.vfs, level, progname, {
            diagnostic: (msg) => void heard.push(msg),
            needsGrant: () => void (needsGrant = true),
            ...(figures ? { figures: figures.hook } : {}),
          }) ?? null) : null;
    void shell?.prepare().catch(() => undefined);
    this.#lines = new LineHistory((f) => host.vfs.project.disk.file(f)?.bytes ?? null);
    const conv = this.converter;
    const dvi = conv && host.output === 'dvi' && host.preview
      ? new DviDelivery({
          converter: conv,
          files: () => host.vfs.view(),
          jobName: host.jobname,
          wake: () => this.#actor?.kick(),
          ...(this.options.dvipsInline ? { inline: true } : {}),
          ...(this.options.dvipsCache ? { cache: this.options.dvipsCache } : {}),
        })
      : null;
    // Fonts that exist only as Metafont source, made with TeXforge's own Metafont (docs/10 §1a).
    const maker = this.options.metafont === false ? null : fontMakerFor(this.resources.toolDir, tree);
    this.#fontWork = maker ? new FontWork(maker, (f, why, log) => host.metafontFailureWords(f, why, log)) : null;
    this.conductor = new Conductor({
      ...this.options.conductor,
      ...(dvi ? { dvi } : {}),
      fonts: this.#fontWork,
      figures: this.#figureWork,
      epoch: this.#lastEpoch,
      host: this.host,
      emit: (x, t) => this.#emit(x, t),
      delivered: (p) => {
        this.#held.set(p.index, { epoch: p.epoch, versions: p.versions, sync: p.sync, current: null });
        this.#follow(p.index);
      },
      repositioning: () => {
        if (this.host && this.conductor) this.#logs.keepReached(this.host, this.conductor.epoch);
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
  #outsideAccess(m: OpenProject, tree: TexTree): OutsideAccess | null {
    if (!nodePath.isAbsolute(m.root) || !fs.existsSync(m.root)) return null;
    // TeX Live's font caches are read by host path whatever the setting (texdist font-caches.ts).
    const disk = new NodeDisk('/', { onFetched: (rel) => this.#fetched(`/${rel}`) });
    return new OutsideAccess(m.root, m.settings.outside ?? [], disk, undefined, tree.fontCaches ?? []);
  }

  /**
   * A cloud provider's file the run could not read, because it was not on this computer, has come
   * (or failed to) after a fetch in the background (vfs/disk.ts `NodeDiskOptions.onFetched`): looked
   * at again, as a change on disk, so the run reads it.
   */
  #fetched(path: string): void {
    if (this.#disposed) return;
    this.outsideChanged([path]);
  }

  /**
   * A font made only from Metafont was missing in the last run (host/metafont.ts): before the next
   * change is applied, what the run looked at in TeX Live's font caches is looked at again, so a
   * bitmap or metric file a native run made meanwhile is found even if no watcher saw it come
   * (those folders have no ls-R; an absence is never kept beyond this).
   */
  #fontCheck(): void {
    this.#fontMiss = false;
    const host = this.host;
    const caches = host?.options.tree.fontCaches ?? [];
    if (!host || caches.length === 0) return;
    const paths = host.vfs
      .watched()
      // in a cache, or on the way down to one (a cache folder made since is a folder that came)
      .filter((w) => caches.some((c) => within(w.host, c) || within(c, w.host)))
      .map((w) => w.path);
    if (paths.length > 0) this.outsideChanged(paths);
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
   * Project files changed on disk, as the client's watcher saw them (protocol `disk`): gathered
   * (SessionOptions.diskGather), then looked at again (`diskChanged`). Heard before anything was
   * read, they change nothing: the disk is read as it is.
   */
  #diskHeard(files: unknown): void {
    if (!Array.isArray(files) || this.#disposed) return;
    for (const f of files) if (typeof f === 'string' && f !== '') this.#disk.add(f);
    if (this.#disk.size === 0) return;
    const quiet = this.options.diskGather?.quietMs ?? 250;
    const wait = this.options.diskGather?.waitMs ?? 2000;
    const now = Date.now();
    if (this.#diskTimer === null) this.#diskSince = now;
    else clearTimeout(this.#diskTimer);
    this.#diskTimer = setTimeout(() => {
      this.#diskTimer = null;
      const heard = [...this.#disk];
      this.#disk.clear();
      this.diskChanged(heard);
    }, Math.max(0, Math.min(quiet, this.#diskSince + wait - now)));
    this.#diskTimer.unref?.();
  }

  /**
   * Project files another program may have changed on disk (FileIds; `disk` messages after
   * gathering, or a caller that drives the session itself). Of those the document looked at (vfs.ts
   * `diskPaths`), the ones that really differ from what was read are applied as an edit, from the
   * first journal entry they answer differently, as a file outside the project is
   * (`outsideChanged`). A TikZ figure's file the generation holds, replaced with other bytes or
   * deleted, takes its figure out of it (docs/19 §6.5). How many files changed is returned.
   */
  diskChanged(files: readonly FileId[]): number {
    const host = this.host;
    const c = this.conductor;
    if (!host || !c || this.#disposed) return 0;
    const figures: FileId[] = [];
    for (const f of files) {
      const m = /^(.*)\.(pdf|dpth|md5)$/.exec(f);
      if (!m) continue;
      // looked at again when next saved, as for a `files` change
      this.#figuresSaved.delete(m[1]!);
      figures.push(f);
    }
    const read = (f: string): Uint8Array | null => {
      try {
        return host.vfs.project.disk.source.read(f);
      } catch {
        return null;
      }
    };
    const dropped = figures.length > 0 && this.#figureWork ? this.#figureWork.droppedOnDisk(figures, host.vfs.generation, read).length : 0;
    if (dropped > 0) {
      this.#changeCount++;
      c.figureFilesOnDisk(figures);
      this.#actor?.kick();
    }
    return this.outsideChanged(host.vfs.diskPaths(files)) + (dropped > 0 ? 1 : 0);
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
    void this.converter?.close();
    this.converter = null;
    this.#held.clear();
    this.#state = { kind: 'none' };
    this.distribution = null;
    // XeTeX's font list is looked at again (a filling still running is joined: xetex-seed.ts).
    this.#xe = null;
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
      const r: StepResult = this.conductor.quiet ? { busy: false } : await this.conductor.step();
      await this.#exportStep(job);
      // The `latex` route's export waits for its conversion (in a worker): the loop looks again
      // soon, and when it is done (the job's wake), rather than turning meanwhile.
      if (job.job.waiting && !r.busy) {
        const poll = this.clock.now() + 20;
        return { busy: false, wakeAt: r.wakeAt === undefined ? poll : Math.min(r.wakeAt, poll) };
      }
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
        if (m.items.some((d) => isMetafontDiagnostic(d.message))) this.#fontMiss = true;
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
   * ascending, each once; all, and those of records with an area (search.ts `solid`). Made from
   * the lines as sent, mapped to the current version as #current maps each record's line, so that
   * a change does not make every page's records be read again.
   */
  #linesOf(p: HeldPage, file: FileId): LinesHeld {
    if (!p.sync) return { all: [], solid: [], shown: [] };
    if (p.linesAt !== this.#changeCount) {
      p.lines = new Map();
      p.linesAt = this.#changeCount;
    }
    const known = p.lines!.get(file);
    if (known) return known;
    let raw = p.raw?.get(file);
    if (!raw) {
      // The file's records as search.ts reads them: the first entry naming the file.
      const ref = p.sync.files.findIndex((f) => fileIdOf(f) === file);
      const all: number[] = [], text: number[] = [];
      if (ref >= 0) {
        const r = p.sync.records;
        for (let i = 0; i < r.length; i += RECORD) {
          if (r[i + 5] !== ref || !(r[i + 6]! > 0)) continue;
          all.push(r[i + 6]!);
          if (solid(r, i)) text.push(r[i + 6]!);
        }
      }
      raw = shownOf(sortedUnique(all), sortedUnique(text));
      (p.raw ??= new Map()).set(file, raw);
    }
    const lines = this.#lines!;
    const from = p.versions[file] ?? DISK;
    const now = lines.version(file);
    const map = (s: readonly number[]) => sortedUnique(s.map((l) => lines.map(file, l, from, now)).filter((l) => l > 0));
    const out = from === now ? raw : shownOf(map(raw.all), map(raw.solid));
    p.lines!.set(file, out);
    return out;
  }

  /**
   * Whether forward search for `line` of `file` can put held page `index` first. Search looks for
   * one line: `line` itself if a held page shows it (search.ts linesShown), else the one
   * `insteadOf` gives (search.ts forwardHits), from the lines the held pages show; every place it
   * returns is on a page that shows that line, with an area when another page has such. So the
   * page can come first only if it shows it. This is that necessary condition, from each page's
   * lines (made once per change), so that the search over every held page runs for the pages
   * that hold the cursor and not for each page delivered. All the held pages count, those after
   * `index` still the run before's: a page of that run with the line keeps an earlier page
   * delivered now from showing a line near it instead.
   */
  #mayLead(index: number, p: HeldPage, file: FileId, line: number, reading: Reading | undefined): boolean {
    const own = this.#linesOf(p, file);
    if (has(own.solid, line)) return true;
    let shown = false, any = false;
    const held: LinesHeld[] = [];
    for (const [i, q] of this.#held) {
      const s = i === index ? own : this.#linesOf(q, file);
      if (has(s.solid, line)) return false; // another page has it with an area
      shown ||= has(s.shown, line);
      any ||= has(s.all, line);
      held.push(s);
    }
    if (shown) return has(own.shown, line);
    const near: Nearby = { before: 0, after: Infinity, reads: false };
    if (any) reading = undefined;
    for (const s of held) nearby(s.shown, line, reading, near);
    const t = insteadOf(line, near, reading);
    return t !== null && has(own.shown, t);
  }

  /** Forward search over the pages held, up to page `upTo`. */
  #forward(file: FileId, offset: number, upTo = Infinity): Array<{ page: number; rect: [number, number, number, number] }> {
    const lines = this.#lines;
    if (!lines) return [];
    const line = lines.lineOfOffset(file, offset);
    const columns = this.options.forwardColumns !== false;
    const column = columns ? columnOf(lines.text(file), offset) : undefined;
    const reading = this.#reading(file, offset);
    const pages: SyncData[] = [];
    for (const [i, p] of [...this.#held].sort((a, b) => a[0] - b[0])) {
      if (i > upTo) continue;
      const d = this.#current(i, p);
      if (d) pages.push(d);
    }
    return forwardSearch(pages, file, line, column, reading && !columns ? { ahead: reading.ahead, column: undefined } : reading).map((h) => ({ page: h.page, rect: h.rect }));
  }

  /** Where the text at the cursor is recorded (sync/column.ts `readingOf`). */
  #reading(file: FileId, offset: number): Reading | undefined {
    return readingOf(this.#lines?.text(file) ?? null, offset);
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
    if (!lines || !this.#mayLead(index, held, v.cursor.file, lines.lineOfOffset(v.cursor.file, v.cursor.offset), this.#reading(v.cursor.file, v.cursor.offset))) return;
    // The pages up to the one delivered: those after it are still the run before's (with the
    // column, one of them could take the cursor's place), and a clean run that has delivered
    // this page has made no other (compareFollow).
    const hits = this.#forward(v.cursor.file, v.cursor.offset, index);
    if (hits.length === 0 || hits[0]!.page !== index) return;
    const key = JSON.stringify([hits[0]!.page, hits[0]!.rect]);
    if (key === this.#followKey) return;
    this.#followKey = key;
    this.#emit({ type: 'forward', id: 0, hits });
  }

  // ------------------------------------------------------------------ TikZ figures

  /**
   * docs/19 §6: at a settled state, with BuildSettings.figures = 'write', each figure a job of this
   * session made and that the settled generation holds exactly (its `.pdf` and `.dpth`, and the
   * `.md5` the main run wrote when it asked) is saved into the project folder (figures/write.ts).
   * A figure not saved is said once in the session, by a warning that names the file.
   */
  #writeFigures(): void {
    const fw = this.#figureWork;
    const host = this.host;
    const m = this.#openMessage;
    if (!fw || !host || !m || m.settings.figures !== 'write' || !nodePath.isAbsolute(m.root)) return;
    const gen = host.vfs.generation;
    const want: FigureFiles[] = [];
    const seen = new Set<string>();
    const held = (p: string) => gen.get(p)?.bytes;
    for (const r of fw.madeResults()) {
      if (seen.has(r.name) || !r.md5) continue;
      const pdf = r.outputs.find(([p]) => p === `/p/${r.name}.pdf`)?.[1];
      const dpth = r.outputs.find(([p]) => p === `/p/${r.name}.dpth`)?.[1] ?? null;
      const g = { pdf: held(`/p/${r.name}.pdf`), md5: held(`/p/${r.name}.md5`), dpth: held(`/p/${r.name}.dpth`) };
      if (!pdf || !g.pdf || !g.md5 || !sameBytes(g.pdf, pdf) || !sameBytes(g.md5, r.md5) || (dpth && (!g.dpth || !sameBytes(g.dpth, dpth)))) continue;
      seen.add(r.name);
      // Saved before as it is now: not looked at again (a change on disk drops it from the generation).
      if (this.#figuresSaved.get(r.name) === pdf) continue;
      want.push({ name: r.name, pdf, dpth, md5: r.md5 });
    }
    if (want.length === 0) return;
    const ledger = FigureLedger.at(nodePath.join(this.resources.dataDir, 'tikz-figures.json'));
    let out;
    try {
      out = writeFigures(m.root, host.jobname, want, ledger);
    } catch (e) {
      out = { written: [], refused: [{ file: want[0]!.name, why: (e as Error).message, foreign: false }] };
    }
    const figureOf = (file: string) => file.replace(/\.(pdf|dpth|md5)$/, '');
    const refusedNames = new Set(out.refused.map((r) => figureOf(r.file)));
    let changed = false;
    for (const f of want) {
      if (refusedNames.has(f.name)) continue;
      this.#figuresSaved.set(f.name, f.pdf);
      changed = this.#figureNotes.delete(f.name) || changed;
    }
    // Each file is warned of once in the session (one warning names all of a figure's files).
    for (const r of out.refused) {
      const files = r.files ?? [r.file];
      if (files.every((f) => this.#figuresWarned.has(f))) continue;
      for (const f of files) this.#figuresWarned.add(f);
      const w = refusalMessage(r);
      this.#figureNotes.set(figureOf(r.file), { severity: 'warning', kind: 'tool', message: w.message, help: w.help });
      changed = true;
    }
    if (changed) this.conductor?.setNotes('TikZ figures', [...this.#figureNotes.values()]);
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
      ...(this.options.xdvToPdf ? { xdvToPdf: this.options.xdvToPdf } : {}),
      ...(this.converter ? { dvips: this.converter, wake: () => this.#actor?.kick() } : {}),
      ...(this.#fontWork ? { fonts: this.#fontWork.maker } : {}),
      ...(this.#exportFigures ? { figures: this.#exportFigures } : {}),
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

  /**
   * The engine's memory and the checkpoint store's (docs/11 §2, "Memory"); both O(1). The store
   * counts its slabs whole: a slab's pages, once written, stay resident when their checkpoints go,
   * until compaction (docs/06 §2) empties the slab and drops it.
   */
  memory(): SessionMemory {
    const h = this.host;
    if (!h || this.#disposed) return { engine: 0, checkpoints: 0 };
    const s = h.store.stats();
    // A TikZ figure job's instance counts with the engine's (docs/19 §8).
    return { engine: (h.engine?.memory.buffer.byteLength ?? 0) + (this.#figureWork?.instanceBytes ?? 0), checkpoints: s.bytesReserved + s.bytesCold };
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#diskTimer) clearTimeout(this.#diskTimer);
    this.#diskTimer = null;
    this.#watcher?.dispose();
    this.#watcher = null;
    for (const e of this.#exports.splice(0)) e.job.dispose();
    this.#figureWork?.dispose();
    this.#actor?.dispose();
    this.conductor?.dispose();
    this.host?.dispose();
    void this.converter?.close();
    this.converter = null;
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

/** `a` sorted ascending, each value once. */
function sortedUnique(a: number[]): number[] {
  a.sort((x, y) => x - y);
  const out: number[] = [];
  for (const l of a) if (out.length === 0 || out[out.length - 1] !== l) out.push(l);
  return out;
}
