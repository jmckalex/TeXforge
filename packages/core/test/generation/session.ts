/**
 * A minimal conductor for the scripted engine (docs/07 §2, §6): checkpoints between lines, apply
 * changes and roll back to the latest valid checkpoint, run to the end, and follow the rerun loop.
 */
import type { FileChange } from '@texforge/protocol';
import type { Generation } from '../../src/generation/generation.ts';
import type { RerunDecision } from '../../src/generation/rerun.ts';
import type { Tool } from '../../src/generation/tools.ts';
import { MemoryDisk } from '../../src/vfs/disk.ts';
import { createHost } from '../../src/vfs/host.ts';
import type { Host } from '../../src/vfs/host.ts';
import type { HostState, Invalidation } from '../../src/vfs/vfs.ts';
import type { MiniState } from './minitex.ts';
import { initialState, MiniTeX } from './minitex.ts';

export interface SessionOptions {
  files: Record<string, string | Uint8Array>;
  generation?: Generation;
  tools?: Tool[];
  clock?: number;
  /** Whether to take a checkpoint before the next step. Default: always. */
  checkpointWhen?: () => boolean;
}

export class Session {
  readonly host: Host;
  readonly engine: MiniTeX;
  readonly checkpoints: Array<{ host: HostState; engine: MiniState }>;
  readonly decisions: RerunDecision[] = [];
  readonly checkpointWhen: () => boolean;
  rollbacks = 0;

  constructor(o: SessionOptions) {
    this.host = createHost({
      project: new MemoryDisk(o.files),
      jobname: 'doc',
      generation: o.generation,
      tools: o.tools,
      clock: o.clock ?? 0,
      writeBelowMark: 'assert',
    });
    this.engine = new MiniTeX(this.host.vfs);
    this.checkpoints = [{ host: this.host.timeline.initial, engine: initialState() }];
    this.checkpointWhen = o.checkpointWhen ?? (() => true);
  }

  get vfs() {
    return this.host.vfs;
  }

  /** Restore the latest checkpoint at or before a journal index. */
  restoreTo(journalIndex: number): void {
    let i = this.checkpoints.length - 1;
    while (this.checkpoints[i]!.host.journalIndex > journalIndex) i--;
    const cp = this.checkpoints[i]!;
    this.host.timeline.rollback(cp.host);
    this.engine.restore(cp.engine);
    this.checkpoints.length = i + 1;
    this.rollbacks++;
  }

  #handle(inv: Invalidation): void {
    if (inv) this.restoreTo(inv.journalIndex);
  }

  apply(changes: FileChange[]): Invalidation {
    const inv = this.host.world.apply(changes);
    this.#handle(inv);
    return inv;
  }

  setClock(t: number): Invalidation {
    const inv = this.host.world.setClock(t);
    this.#handle(inv);
    return inv;
  }

  /** One step of the engine, with a checkpoint before it if the policy says so. */
  step(): boolean {
    if (this.engine.state.done) return false;
    if (this.checkpointWhen()) this.checkpoints.push({ host: this.host.timeline.mark(), engine: this.engine.snapshot() });
    return this.engine.step();
  }

  runToEnd(): void {
    while (this.step());
  }

  /** At the end of a run: the rerun loop's decision, followed (rollback on 'rerun'). */
  async finish(): Promise<RerunDecision> {
    const d = await this.host.timeline.finishRun();
    this.decisions.push(d);
    if (d.kind === 'rerun') this.restoreTo(d.journalIndex);
    return d;
  }

  /** Run and rerun until settled. */
  async settle(): Promise<RerunDecision> {
    for (;;) {
      this.runToEnd();
      const d = await this.finish();
      if (d.kind === 'settled') return d;
    }
  }

  file(path: string): string | null {
    const b = this.vfs.overlayFile(path);
    return b && new TextDecoder().decode(b);
  }

  genFile(path: string): string | null {
    const c = this.vfs.generation.get(path);
    return c ? new TextDecoder().decode(c.bytes) : null;
  }
}
