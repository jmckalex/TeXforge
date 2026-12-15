/**
 * Timestamps for every stage of every keystroke (docs/07 §9), and their distribution for
 * `tf bench` and the performance gates (docs/12 §5).
 */
import type { CheckpointKind } from '../host/engine-host.ts';

export interface KeystrokeTiming {
  /** Sequence number of the change batch. */
  seq: number;
  /** The change was received by the session. */
  received: number;
  /** It was applied to the world (later than `received` when held by the 50 ms rule). */
  applied?: number;
  /** The checkpoint was chosen and restored (equal to `applied` when nothing was restored). */
  restored?: number;
  /** The engine has read past the edit (the cursor's line). */
  reached?: number;
  /** The target page shipped. */
  shipped?: number;
  /** Its message was handed to the client. */
  posted?: number;
  /**
   * The first page whose bytes differ from the client's copy was handed to the client (often the
   * target, but not when the target's page is unchanged or an earlier page changed first): what
   * `Status.ms.keystrokeToPage` reports, from `received`. Unset if no page differed before the
   * next change.
   */
  changed?: number;
  changedPage?: number;
  /** Restore time, ms. */
  restoreMs: number;
  /** What was restored: none (the change was ahead of the engine), a checkpoint, or a fresh boot. */
  rollback: 'none' | 'checkpoint' | 'boot';
  cpKind?: CheckpointKind;
  /** Engine clock of the checkpoint restored, and of the first invalid journal entry. */
  cpClock?: number;
  editClock?: number;
  /** Quiescent points run from the restore to the target page. */
  points: number;
  /** Engine ms spent in slices from the restore to the target page. */
  engineMs: number;
  /** The run was abandoned for a newer change before its target shipped. */
  abandoned: boolean;
  /** The change waited for the previous target to ship (the 50 ms rule). */
  held: boolean;
  /** The target page index. */
  page?: number;
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i]!;
}

export interface Distribution {
  n: number;
  p50: number;
  p95: number;
  min: number;
  max: number;
  mean: number;
}

export function distribution(values: readonly number[]): Distribution {
  const s = [...values].filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / (s.length || 1);
  return { n: s.length, p50: percentile(s, 50), p95: percentile(s, 95), min: s[0] ?? NaN, max: s[s.length - 1] ?? NaN, mean };
}

/**
 * Keystroke-to-page and its stages, over the keystrokes whose target shipped (`total`: to the
 * target page, whether or not its bytes changed); `changed`: to the first page whose bytes differ.
 */
export function keystrokeStats(ts: readonly KeystrokeTiming[]) {
  const done = ts.filter((t) => t.shipped !== undefined && !t.abandoned);
  const d = (f: (t: KeystrokeTiming) => number | undefined) => distribution(done.map(f).filter((x): x is number => x !== undefined));
  return {
    keystrokes: ts.length,
    served: done.length,
    abandoned: ts.filter((t) => t.abandoned).length,
    held: ts.filter((t) => t.held).length,
    total: d((t) => t.shipped! - t.received),
    /** To the first page with different bytes (`Status.ms.keystrokeToPage`), over the keystrokes that had one. */
    changed: distribution(ts.filter((t) => t.changed !== undefined).map((t) => t.changed! - t.received)),
    unchanged: done.filter((t) => t.changed === undefined).length,
    wait: d((t) => (t.applied ?? t.received) - t.received),
    restore: d((t) => t.restoreMs),
    replay: d((t) => (t.reached !== undefined && t.restored !== undefined ? t.reached - t.restored : undefined)),
    target: d((t) => (t.reached !== undefined ? t.shipped! - t.reached : undefined)),
    points: d((t) => t.points),
    rollbacks: {
      none: done.filter((t) => t.rollback === 'none').length,
      checkpoint: done.filter((t) => t.rollback === 'checkpoint').length,
      boot: done.filter((t) => t.rollback === 'boot').length,
    },
    byKind: Object.fromEntries(
      ['boot', 'preamble', 'page', 'time', 'line', 'edit'].map((k) => [k, done.filter((t) => t.cpKind === k).length]),
    ) as Record<CheckpointKind, number>,
  };
}
