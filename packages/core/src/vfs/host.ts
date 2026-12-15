/**
 * The three faces of docs/05 §8 over one VFS: `EngineFs` for the engine's file-system back end,
 * `World` and `Timeline` for the conductor.
 */
import type { EngineFs } from '@texforge/protocol';
import { RerunLoop } from '../generation/rerun.ts';
import type { RerunDecision, RerunOptions } from '../generation/rerun.ts';
import { Vfs } from './vfs.ts';
import type { HostState, VfsOptions, World } from './vfs.ts';

/** Called by the conductor around checkpoints (docs/05 §8). */
export interface Timeline {
  /** The host half of a checkpoint taken now: journal index, overlay marks, open handles with positions. */
  mark(): HostState;
  /** Return to a checkpoint's host state. Its `journalIndex` must not exceed the first invalid index. */
  rollback(state: HostState): void;
  /**
   * The run reached the end: tools, comparison, settled or a new pass (docs/05 §6). With
   * `outputs`, those stand for the run's (a predicted generation: RerunLoop.finishRun).
   */
  finishRun(outputs?: Array<[string, Uint8Array | null]>): Promise<RerunDecision>;
  /** The state before anything was read: rolling back to it starts the run from scratch. */
  readonly initial: HostState;
}

export interface Host {
  readonly vfs: Vfs;
  readonly fs: EngineFs;
  readonly world: World;
  readonly timeline: Timeline;
  readonly rerun: RerunLoop;
}

export function createHost(options: VfsOptions & RerunOptions): Host {
  const vfs = new Vfs(options);
  const rerun = new RerunLoop(vfs, options);
  const timeline: Timeline = {
    mark: () => vfs.mark(),
    rollback: (s) => vfs.rollback(s),
    finishRun: (outputs) => rerun.finishRun(outputs),
    initial: vfs.initial,
  };
  return { vfs, fs: vfs, world: vfs, timeline, rerun };
}
