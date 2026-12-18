/**
 * The reference mode of the master oracle (docs/12 §2): typeset a given world and generation from
 * scratch, with no checkpoints, in slices of its own length (slicing is not observable).
 *
 * A Reference keeps its engine between checks while the world and the generation stay the same
 * and the clock asked for only grows: running a clean run further is still a clean run.
 */
import type { Diagnostic, FileChange } from '@texforge/protocol';
import { PagedCheckpointStore } from '../../checkpoint/store.ts';
import { Generation } from '../../generation/generation.ts';
import { EngineHost } from '../../host/engine-host.ts';
import type { EngineFactory } from '../../host/engine-host.ts';
import type { FormatKind, TexTree } from '../../host/tree.ts';
import type { DiskSource, WritableDisk } from '../../vfs/disk.ts';
import type { OutsideAccess } from '../../vfs/outside.ts';

export interface ReferenceSpec {
  project: DiskSource;
  main: string;
  now: number;
  tree: TexTree;
  jobname?: string;
  format?: FormatKind;
  /** The engine's cache tree /v (LuaLaTeX's or XeTeX's: the session's, luatex-var.ts, xetex-var.ts). */
  cache?: WritableDisk;
  /** Preview mode, as the session runs (default true). */
  preview?: boolean;
  engine?: EngineFactory;
  pollLimit?: number;
  loopLimit?: number;
  /**
   * Files outside the project, as the session has them: a fresh access for each run (it reads the
   * disk anew), and a key that changes whenever a file outside changes, so that no run is reused
   * across such a change.
   */
  outside?: { make: () => OutsideAccess; key: () => string };
  /**
   * Shell escape, and TikZ's figures as a synchronous `\write18` would give them (docs/19 §5.5): a
   * run's requests go to the session's runner over the run's VFS, and its figure requests are
   * answered by figure jobs of the reference's own (wait mode), made afresh for each world. A run
   * that asked for a figure not made yet is thrown away once its figures are made, and the run
   * starts again from nothing; so the reference never shows a picture inline that the command line
   * would have made. A factory: each Reference has its own (the clean build's is not the
   * comparison's). Absent: no shell escape (the engine's requests fail).
   */
  figures?: () => ReferenceFigures;
}

/** What the reference's runs need for shell escape and TikZ's figures (ReferenceSpec.figures). */
export interface ReferenceFigures {
  /** A run's `system` handler (EngineEvents.system), over its VFS; refusals become its `shell` diagnostics. */
  system(host: EngineHost): (command: string) => number;
  /** Every figure job asked for, run to its end. */
  runAll(): Promise<void>;
  /** A new world: nothing made for another world is used in it. */
  fresh(): void;
  /** A diagnostic of run `host` as the session shows it (FigureWork.shown: TikZ's error for a figure whose job failed). */
  shown(d: Diagnostic, host: EngineHost): Diagnostic | null;
  /** Whether every figure job of this world made its figure. */
  allMade(): boolean;
  dispose(): void;
}

const BIG = 1 << 22;

function worldKey(changes: readonly FileChange[], generation: Generation): string {
  // FNV-1a over every byte: cheap next to a run, and exact enough to decide reuse (a collision
  // would only make a reference run from a stale start, which the comparison would then report).
  let h = 0x811c9dc5;
  const mix = (b: number) => {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  const parts: string[] = [];
  for (const c of changes) {
    parts.push(`${c.file}:${c.version}:${c.deleted ? 'd' : (c.text?.length ?? -1)}`);
    if (c.text) for (const b of c.text) mix(b);
  }
  return `${generation.id}|${parts.join(',')}|${h}`;
}

export class Reference {
  readonly spec: ReferenceSpec;
  host: EngineHost | null = null;
  /** Shell escape and TikZ's figures (ReferenceSpec.figures), this reference's own. */
  readonly figures: ReferenceFigures | null;
  #key: string | null = null;
  /** The world the figures were made for (ReferenceFigures.fresh). */
  #figuresKey: string | null = null;
  /** Runs started from nothing, for reports. */
  boots = 0;
  readonly #store = new PagedCheckpointStore({ zeroExcess: true });

  constructor(spec: ReferenceSpec) {
    this.spec = spec;
    this.figures = spec.figures?.() ?? null;
  }

  /**
   * A world (whole-text changes over the project on disk) and a generation to typeset from. With
   * `atMost`, the run is to be compared at that clock: the current one is reused only if it has not
   * gone beyond it, and a run that ended or died at that very clock has gone beyond it unless
   * `past` (the comparison is with a session that has ended or died there too). A run is never
   * taken back, so a session parked just before its end at the clock where the reference already
   * ended gets a fresh reference (tikz-reference-past-end.json). Nor is a run reused that built a
   * font cache (LuaTeX, run on past the session's point): its journal from there is one no later
   * run takes, and the session never keeps such a timeline (EngineHost.cacheInvalidation).
   */
  async use(changes: readonly FileChange[], generation: Generation, atMost?: number, past = false): Promise<EngineHost> {
    const key = worldKey(changes, generation) + (this.spec.outside ? `|${this.spec.outside.key()}` : '');
    const h = this.host;
    if (h && this.#key === key && h.cacheInvalidation === null && (atMost === undefined || h.clockNow < atMost || (h.clockNow === atMost && (past || h.status === 'ready')))) return h;
    this.host?.dispose();
    this.host = null;
    const f = this.figures;
    if (f && key !== this.#figuresKey) {
      f.fresh();
      this.#figuresKey = key;
    }
    let host = await this.#make(changes, generation);
    if (f) {
      // Figures first: the run goes to its end; if it asked for figures not made yet, they are
      // made and the run starts again from nothing, until a run asks for none (five rounds at
      // most, as the export's).
      for (let round = 1; ; round++) {
        while (host.status === 'ready') host.slice(BIG);
        if (host.vfs.pendingTools.length === 0 || round === 5) break;
        await f.runAll();
        host.dispose();
        host = await this.#make(changes, generation);
      }
      // That run is the one to compare if it is compared at its end; otherwise it starts again,
      // every figure it asks for made.
      if (atMost !== undefined) {
        host.dispose();
        host = await this.#make(changes, generation);
      }
    }
    this.host = host;
    this.#key = key;
    return host;
  }

  async #make(changes: readonly FileChange[], generation: Generation): Promise<EngineHost> {
    const s = this.spec;
    let system: ((command: string) => number) | null = null;
    const host = new EngineHost({
      project: s.project,
      main: s.main,
      now: s.now,
      tree: s.tree,
      jobname: s.jobname,
      format: s.format,
      ...(s.cache ? { cache: s.cache } : {}),
      preview: s.preview ?? true,
      generation,
      store: this.#store,
      engine: s.engine,
      pollLimit: s.pollLimit,
      loopLimit: s.loopLimit,
      ...(s.outside ? { outside: s.outside.make() } : {}),
      ...(this.figures ? { system: (command: string) => system?.(command) ?? -1 } : {}),
    });
    system = this.figures?.system(host) ?? null;
    if (changes.length > 0) host.apply(changes);
    await host.boot();
    this.boots++;
    return host;
  }

  /**
   * Run on to engine clock `clock` (or to the end, or to the engine's death, if sooner). With
   * `past`, go one step beyond it: a run ends, or dies, after its last quiescent point, at the
   * same clock.
   */
  runTo(clock: number, past = false): EngineHost {
    const h = this.host!;
    while (h.status === 'ready' && h.clockNow < clock) h.slice(Math.min(BIG, clock - h.clockNow));
    if (past && h.status === 'ready' && h.clockNow === clock) h.slice(1);
    return h;
  }

  runToEnd(): EngineHost {
    const h = this.host!;
    while (h.status === 'ready') h.slice(BIG);
    return h;
  }

  dispose(): void {
    this.host?.dispose();
    this.host = null;
    this.#key = null;
    this.figures?.dispose();
    this.#figuresKey = null;
  }
}

/**
 * A clean build from no generated files, looped until the generation is stable (as latexmk does):
 * the last check of docs/12 §2 for documents marked convergent.
 */
export async function cleanBuild(spec: ReferenceSpec, changes: readonly FileChange[], maxPasses = 6): Promise<{ ref: Reference; host: EngineHost; passes: number; settled: boolean }> {
  let generation = Generation.empty();
  const ref = new Reference(spec);
  for (let pass = 1; ; pass++) {
    const host = await ref.use(changes, generation);
    ref.runToEnd();
    if (host.status !== 'finished') return { ref, host, passes: pass, settled: false };
    const d = await host.finishRun();
    if (d.kind === 'settled') return { ref, host, passes: pass, settled: !d.unconverged };
    if (pass >= maxPasses) return { ref, host, passes: pass, settled: false };
    generation = host.vfs.generation;
  }
}
