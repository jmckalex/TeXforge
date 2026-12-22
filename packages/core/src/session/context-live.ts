/**
 * ConTeXt LMTX typeset live (docs/20-context.md §2a): the conductor's sliced, checkpointed timeline
 * (EngineHost, Conductor), as a LaTeX document has it, over tfluametatex with TeXforge's patch
 * series and its Lua module (engines/src/tf-lmtx.lua; docs/04, "LuaMetaTeX"). The module hands
 * the engine the project's lines (a change restores the checkpoint before the line it touches),
 * reports errors with their file and line, and hands over each page as it is made, its PDF
 * objects and its SyncTeX sheet, as pdfTeX's preview does.
 *
 * Between passes ConTeXt's `<job>.tua` becomes the `<job>.tuc` the next pass reads, as mtx-context
 * renames it (`tucTool`), and the rerun loop settles when the passes read what the last one wrote.
 * Every pass runs with the command line of a first pass (`--c:currentrun=1`): with checkpoints a
 * pass is a run resumed part way, whose number means nothing.
 *
 * What a whole run did is kept: the cache tree, the Outline from the `.tuc`, the logs, forward and
 * inverse search, and export, which is a whole run (context-run.ts) on the text as it stands, as
 * `context` makes it. Opened by ContextSession when the engine has the live mode
 * (`contextLiveEngine`).
 */
import fs from 'node:fs';
import nodePath from 'node:path';
import type { ClientMessage, FileId, SessionMemory, SessionMessage } from '@texforge/protocol';
import { Actor } from '../actor/actor.ts';
import { PagedCheckpointStore } from '../checkpoint/store.ts';
import type { Clock } from '../conductor/clock.ts';
import { RealClock } from '../conductor/clock.ts';
import type { ConductorOptions } from '../conductor/conductor.ts';
import { Conductor, diagnosticOf, fileIdOf } from '../conductor/conductor.ts';
import type { Tool } from '../generation/tools.ts';
import { contextVarDisk } from '../host/context-var.ts';
import type { EngineFactory, EngineHostOptions } from '../host/engine-host.ts';
import { EngineHost } from '../host/engine-host.ts';
import { checkpointAllowance } from '../host/engines.ts';
import type { TexTree } from '../host/tree.ts';
import { forwardSearch, inverseSearch } from '../sync/search.ts';
import type { SyncData } from '../sync/search.ts';
import { RECORD } from '../sync/synctex.ts';
import type { SyncPage } from '../sync/synctex.ts';
import type { DiskSource, WritableDisk } from '../vfs/disk.ts';
import { xxh64Hex } from '../vfs/hash.ts';
import { createHost } from '../vfs/host.ts';
import type { OutsideAccess } from '../vfs/outside.ts';
import { contextFileId } from './context-log.ts';
import { contextArgs, ContextJob } from './context-run.ts';
import { contextStructure } from './context-tuc.ts';
import { writeAtomically } from './export.ts';
import { DISK, LineHistory } from './lines.ts';
import { Logs } from './logs.ts';

/** TeXforge's Lua module for ConTeXt, beside the engine (build-luametatex.sh). */
export const CONTEXT_LUA_MODULE = 'tf-lmtx.lua';

/**
 * Whether the tfluametatex in `engineDir` has the live mode: built with the patch series (its
 * manifest lists them) and its Lua module beside it. Stage 1's build has neither: its documents
 * are typeset by whole runs (context-session.ts). `TEXFORGE_CONTEXT_LIVE=0` turns it off.
 */
export function contextLiveEngine(engineDir: string, env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  if (env.TEXFORGE_CONTEXT_LIVE === '0') return false;
  try {
    const m = JSON.parse(fs.readFileSync(nodePath.join(engineDir, 'tfluametatex.json'), 'utf8')) as { patches?: unknown; luaModuleSha256?: unknown };
    return Array.isArray(m.patches) && m.patches.length > 0 && typeof m.luaModuleSha256 === 'string' && fs.existsSync(nodePath.join(engineDir, CONTEXT_LUA_MODULE));
  } catch {
    return false;
  }
}

/**
 * The module where the engine can read it: the cache tree's `formats/` (/v/formats), beside the
 * format it loads, copied there from the engine's folder when it is not already the same. The
 * engine path is returned.
 */
export function installContextModule(engineDir: string, varDir: string): string {
  const bytes = fs.readFileSync(nodePath.join(engineDir, CONTEXT_LUA_MODULE));
  const to = nodePath.join(varDir, 'formats', CONTEXT_LUA_MODULE);
  let now: Buffer | null = null;
  try {
    now = fs.readFileSync(to);
  } catch {
    // not there yet
  }
  if (!now || !now.equals(bytes)) {
    fs.mkdirSync(nodePath.dirname(to), { recursive: true });
    writeAtomically(to, bytes);
  }
  return `/v/formats/${CONTEXT_LUA_MODULE}`;
}

/**
 * Between passes, ConTeXt's `<job>.tua` becomes the `<job>.tuc` the next pass reads (mtx-context's
 * `multipass_copyluafile`). As a tool (generation/tools.ts), the rerun loop sees the `.tuc` change
 * as it sees a `.bbl` change, and takes the next pass from the checkpoint before it was read.
 */
export function tucTool(jobname: string): Tool {
  const tua = `/p/${jobname}.tua`;
  const tuc = `/p/${jobname}.tuc`;
  return {
    name: 'tuc',
    fingerprint: (ctx) => {
      const b = ctx.read(tua);
      return b ? xxh64Hex(b) : null;
    },
    run: (ctx) => ({ outputs: [[tuc, ctx.read(tua)], [tua, null]] }),
    // A pass looks for the `.tua`: left in the generation, it would call for another.
    everyPass: true,
  };
}

export interface ContextHostSetup {
  project: DiskSource;
  outside: OutsideAccess | null;
  main: string;
  jobname: string;
  /** `tf.now` (TfMode.CLOCK). */
  now: number;
  tree: TexTree;
  /** ConTeXt's environment (context-var.ts `contextLayout`). */
  env: Record<string, string>;
  /** The cache tree (context-var.ts `contextVarDir`), prepared. */
  varDir: string;
  /**
   * The session's view of it (context-var.ts `contextVarDisk`: read, its runs' writes kept in
   * memory), shared by every run of the session. Default: one made for these options.
   */
  cache?: WritableDisk;
  engineDir: string;
  /** Preview mode (pages as PDF objects, SyncTeX by page). Default true. */
  preview?: boolean;
  /** ConTeXt flags after TeXforge's (tests, the gate). */
  extra?: string[];
  clock?: Clock;
  store?: PagedCheckpointStore;
  engine?: EngineFactory;
}

/**
 * An EngineHost's options for a ConTeXt document: the command line of a first pass with the module
 * for `--lua` (it loads ConTeXt's own start-up, `cont-en.lui`, itself), going on past errors as
 * the whole runs do (`system.quitonerror=no`), the `.tua` tool, the cache tree as /v.
 */
export function contextHostOptions(s: ContextHostSetup): EngineHostOptions {
  const lua = installContextModule(s.engineDir, s.varDir);
  return {
    project: s.project,
    ...(s.outside ? { outside: s.outside } : {}),
    main: s.main,
    jobname: s.jobname,
    now: s.now,
    tree: s.tree,
    run: {
      kind: 'luametatex',
      args: contextArgs({ main: s.main, fmt: '/v/formats/cont-en.fmt', lua, carryOn: true, ...(s.extra ? { extra: s.extra } : {}) }, 1),
      generatedExtensions: ['tuc', 'tua', 'pdf', 'synctex'],
    },
    preview: s.preview ?? true,
    tools: [tucTool(s.jobname)],
    cache: s.cache ?? contextVarDisk(s.varDir),
    env: s.env,
    engineDir: s.engineDir,
    store: s.store ?? new PagedCheckpointStore({ zeroExcess: true, capBytes: checkpointAllowance('luametatex'), compressor: 'worker', maxColdRun: Infinity }),
    ...(s.clock ? { clock: s.clock } : {}),
    ...(s.engine ? { engine: s.engine } : {}),
  };
}

type ExportRequest = Extract<ClientMessage, { type: 'export' }>;

export interface ContextLiveOptions extends ContextHostSetup {
  emit: (m: SessionMessage, transfer?: ArrayBuffer[]) => void;
  conductor?: Partial<ConductorOptions>;
  /** Tests drive the steps themselves. Default true. */
  autoRun?: boolean;
}

interface Held {
  epoch: number;
  versions: Record<FileId, number>;
  sync: SyncPage | null;
}

/** The project's FileId for a SyncTeX name, or the engine path for a file outside the project. */
function syncFileId(name: string): FileId {
  const f = fileIdOf(name);
  return contextFileId(f, null) ?? f;
}

export class ContextLive {
  readonly options: ContextLiveOptions;
  readonly clock: Clock;
  host: EngineHost;
  conductor: Conductor;
  readonly #lines: LineHistory;
  readonly #logs = new Logs();
  readonly #actor: Actor | null;
  readonly #held = new Map<number, Held>();
  #exports: ExportRequest[] = [];
  #structureKey = '';
  #disposed = false;
  #restart = false;

  constructor(o: ContextLiveOptions) {
    // One view of the cache tree for the live runs, their restarts and the exports.
    this.options = o.cache ? o : { ...o, cache: contextVarDisk(o.varDir) };
    this.clock = o.clock ?? new RealClock();
    const made = this.#make(0);
    this.host = made.host;
    this.conductor = made.conductor;
    this.#lines = new LineHistory((f) => this.host.vfs.project.disk.file(f)?.bytes ?? null);
    this.#actor = o.autoRun === false ? null : new Actor(() => this.step(), this.clock, (e) => this.#crash(e));
    this.#actor?.kick();
  }

  #make(epoch: number): { host: EngineHost; conductor: Conductor } {
    const o = this.options;
    const host = new EngineHost(contextHostOptions({ ...o, clock: this.clock }));
    const conductor = new Conductor({
      ...o.conductor,
      // No `\begin{document}`: the first checkpoints are the boot's and the lines'.
      watchPreamble: false,
      fonts: null,
      faces: null,
      figures: null,
      epoch,
      host,
      emit: (m, t) => this.#emit(m, t),
      delivered: (p) => this.#held.set(p.index, { epoch: p.epoch, versions: p.versions, sync: p.sync }),
      repositioning: () => this.#logs.keepReached(this.host, this.conductor.epoch),
    });
    return { host, conductor };
  }

  #emit(m: SessionMessage, transfer?: ArrayBuffer[]): void {
    if (this.#disposed) return;
    this.options.emit(m, transfer);
    switch (m.type) {
      case 'invalidated':
        if (m.total !== undefined) for (const i of [...this.#held.keys()]) if (i >= m.total) this.#held.delete(i);
        break;
      case 'status':
        if (m.phase === 'failed' && (this.host.status === 'dead' || this.host.stopReason !== null)) this.#logs.keepFailed(this.host, m.epoch);
        if (m.phase === 'settled') {
          if (m.total !== undefined) for (const i of [...this.#held.keys()]) if (i >= m.total) this.#held.delete(i);
          this.#structure();
        }
        break;
    }
  }

  // ------------------------------------------------------------------ messages

  receive(m: ClientMessage): void {
    if (this.#disposed) return;
    switch (m.type) {
      case 'files':
        this.#lines.apply(m.changes);
        this.conductor.filesChanged(m.changes);
        break;
      case 'disk': {
        if (!Array.isArray(m.files)) return;
        const vfs = this.host.vfs;
        const changed = vfs.outsideDiffers(vfs.diskPaths(m.files.filter((f): f is string => typeof f === 'string' && f !== '')));
        if (changed.length > 0) this.conductor.outsideChanged(changed);
        break;
      }
      case 'view':
        this.conductor.view(m);
        break;
      case 'clear-cache':
        // Typeset from Scratch: a new timeline with no `.tuc` (the cache tree, ConTeXt's own, stays).
        this.#restart = true;
        break;
      case 'forward':
        this.options.emit({ type: 'forward', id: m.id, hits: this.#forward(m.file, m.offset) });
        this.conductor.placeAsked(m.file, m.offset);
        break;
      case 'inverse': {
        const hit = this.#inverse(m.page, m.x, m.y);
        this.options.emit({ type: 'inverse', id: m.id, file: hit?.file ?? '', line: hit?.line ?? 0, version: hit?.version ?? 0 });
        break;
      }
      case 'resource':
        this.#resources(m.objects);
        break;
      case 'export':
        this.#exports.push(m);
        break;
      case 'definition':
        this.options.emit({ type: 'definition', id: m.id, name: m.name, definition: null });
        return;
      default:
        return;
    }
    this.#actor?.kick();
  }

  /** One step of the actor loop: a restart, an export once the timeline is at rest, or the conductor's. */
  async step(): Promise<{ busy: boolean; wakeAt?: number }> {
    if (this.#disposed) return { busy: false };
    if (this.#restart) {
      this.#restart = false;
      this.#renew();
      return { busy: true };
    }
    const c = this.conductor;
    if (this.#exports.length > 0 && c.quiet && !c.targetPending && c.pendingChanges === 0) {
      await this.#exportStep(this.#exports.shift()!);
      return { busy: true };
    }
    return c.step();
  }

  /** A new timeline (Typeset from Scratch): the editor's text and changes carried over, nothing generated. */
  #renew(): void {
    const old = { host: this.host, conductor: this.conductor };
    const text = old.host.projectChanges();
    const pending = old.conductor.unappliedChanges;
    const made = this.#make(old.conductor.epoch + 1);
    old.conductor.dispose();
    old.host.dispose();
    this.host = made.host;
    this.conductor = made.conductor;
    this.#held.clear();
    if (text.length > 0) this.host.apply(text);
    if (pending.length > 0) this.conductor.filesChanged(pending);
  }

  // ------------------------------------------------------------------ the Outline

  #structure(): void {
    const host = this.host;
    const inputs: FileId[] = [];
    const sources: Array<{ file: FileId; text: string }> = [];
    const seen = new Set<string>();
    for (const e of host.vfs.journal.entries) {
      if (e.kind !== 'open' || e.answer.layer !== 'proj' || !e.path.startsWith('/p/')) continue;
      const f = e.path.slice(3);
      if (seen.has(f) || host.vfs.isGenerated(e.path)) continue;
      seen.add(f);
      inputs.push(f);
      const t = this.#lines.text(f);
      if (t && /\.(tex|mkxl|mkiv|mkvi)$/i.test(f)) sources.push({ file: f, text: new TextDecoder('utf-8').decode(t) });
    }
    const tuc = host.vfs.generation.get(`/p/${host.jobname}.tuc`)?.bytes ?? null;
    const s = contextStructure(tuc, sources, inputs);
    const key = JSON.stringify(s);
    if (key === this.#structureKey) return;
    this.#structureKey = key;
    this.options.emit(s);
  }

  // ------------------------------------------------------------------ search

  /** Page `p`'s SyncTeX, its lines moved to the text as it is now. */
  #current(p: Held): SyncData | null {
    if (!p.sync) return null;
    const lines = this.#lines;
    const files = p.sync.files.map(syncFileId);
    let records = p.sync.records;
    const from = files.map((f) => (f.startsWith('/') ? null : (p.versions[f] ?? DISK)));
    if (files.some((f, i) => from[i] !== null && from[i] !== lines.version(f))) {
      records = records.slice();
      for (let i = 0; i < records.length; i += RECORD) {
        const ref = records[i + 5]!;
        const v = from[ref];
        const f = files[ref];
        if (v === null || v === undefined || f === undefined || v === lines.version(f)) continue;
        records[i + 6] = lines.map(f, records[i + 6]!, v, lines.version(f));
      }
    }
    return { index: p.sync.index, records, files };
  }

  #forward(file: FileId, offset: number): Array<{ page: number; rect: [number, number, number, number] }> {
    const line = this.#lines.lineOfOffset(file, offset);
    const pages: SyncData[] = [];
    for (const [, p] of [...this.#held].sort((a, b) => a[0] - b[0])) {
      const d = this.#current(p);
      if (d) pages.push(d);
    }
    return forwardSearch(pages, file, line).map((h) => ({ page: h.page, rect: h.rect }));
  }

  #inverse(page: number, x: number, y: number): { file: FileId; line: number; version: number } | null {
    const p = this.#held.get(page);
    if (!p?.sync) return null;
    const hit = inverseSearch({ index: page, records: p.sync.records, files: p.sync.files.map(syncFileId) }, x, y);
    if (!hit) return null;
    if (hit.file.startsWith('/')) return { file: hit.file, line: hit.line, version: 0 };
    const now = this.#lines.version(hit.file);
    return { file: hit.file, line: this.#lines.map(hit.file, hit.line, p.versions[hit.file] ?? DISK, now), version: Math.max(0, now) };
  }

  // ------------------------------------------------------------------ resources, export

  #resources(nums: number[]): void {
    const host = this.host;
    const epoch = this.conductor.epoch;
    const logs = nums.filter((n) => n < 0);
    const objects = [
      ...nums.filter((n) => n >= 0).map((n) => host.objects.object(n)).filter((x): x is NonNullable<typeof x> => !!x),
      ...(logs.length > 0 ? this.#logs.objects(logs, host, epoch, (d) => diagnosticOf(d, () => undefined).message) : []),
    ];
    if (objects.length > 0) this.options.emit({ type: 'resources', epoch, objects }, objects.map((x) => x.bytes.buffer as ArrayBuffer));
  }

  /**
   * An export is a whole run, as `context` makes it (context-run.ts), on the text as the session
   * has it, starting from the `.tuc` of the live passes: in a VFS of its own, so that the
   * timeline is not touched.
   */
  async #exportStep(m: ExportRequest): Promise<void> {
    const refuse = (message: string) => this.options.emit({ type: 'export', id: m.id, ok: false, diagnostics: [{ severity: 'error', kind: 'tool', message }] });
    if (m.engine === 'native') return refuse('A ConTeXt document is exported with the built-in engine only.');
    const o = this.options;
    const live = this.host;
    try {
      const host = createHost({
        project: o.outside ? o.outside.project(o.project) : o.project,
        ...(o.outside ? { outside: o.outside } : {}),
        trees: o.tree.disks,
        treeFingerprints: o.tree.fingerprints,
        jobname: o.jobname,
        clock: o.now,
        cache: o.cache ?? contextVarDisk(o.varDir),
        generatedExtensions: ['tuc', 'tua', 'pdf', 'synctex'],
        promoteExclude: ['pdf', 'synctex', 'log', 'tua'].map((x) => `${o.jobname}.${x}`),
      });
      host.vfs.apply(live.projectChanges());
      const job = new ContextJob({
        host,
        main: o.main,
        jobname: o.jobname,
        now: o.now,
        env: o.env,
        fmt: '/v/formats/cont-en.fmt',
        lua: '/v/formats/cont-en.lui',
        engineDir: o.engineDir,
        layout: o.outside ? o.outside.engineLayout() : null,
        tuc: live.vfs.generation.get(`/p/${o.jobname}.tuc`)?.bytes ?? null,
        ...(o.extra ? { extra: [...o.extra] } : {}),
        carryOn: true,
      });
      const out = await job.runToEnd();
      if (!out.pdf) return refuse('ConTeXt wrote no PDF: nothing to export.');
      writeAtomically(m.to, out.pdf);
      this.options.emit({ type: 'export', id: m.id, ok: true, path: m.to, diagnostics: out.diagnostics });
    } catch (e) {
      refuse(`The PDF could not be made: ${(e as Error).message}`);
    }
  }

  // ------------------------------------------------------------------ the end

  #crash(e: unknown): void {
    const message = `internal error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`;
    this.options.emit({ type: 'status', phase: 'failed', epoch: this.conductor.epoch, current: 0, detail: 'internal error' });
    this.options.emit({ type: 'diagnostics', epoch: this.conductor.epoch, from: 0, items: [{ severity: 'error', kind: 'internal', message }] });
  }

  idle(): Promise<void> {
    return this.#actor?.idle() ?? Promise.resolve();
  }

  memory(): SessionMemory {
    if (this.#disposed) return { engine: 0, checkpoints: 0 };
    const s = this.host.store.stats();
    return { engine: this.host.engine?.memory.buffer.byteLength ?? 0, checkpoints: s.bytesReserved + s.bytesCold };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#actor?.dispose();
    this.conductor.dispose();
    this.host.dispose();
  }
}
