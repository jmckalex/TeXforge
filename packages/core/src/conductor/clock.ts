/**
 * Time as the conductor sees it. Real time for the app and `tf watch`; virtual time for the
 * deterministic tests of docs/07 §10 and for reproducible fuzzing with the real engine, where
 * every operation is charged a modelled cost instead of being measured.
 */

export interface Clock {
  /** Milliseconds, monotonic. */
  now(): number;
  /** True when durations are modelled, not measured. */
  readonly virtual: boolean;
  /**
   * Charge `ms` for an operation that has just been done. A real clock ignores it (the time has
   * passed); a virtual clock moves forward by it.
   */
  charge(ms: number): void;
}

export class RealClock implements Clock {
  readonly virtual = false;
  now(): number {
    return performance.now();
  }
  charge(_ms: number): void {}
}

export class VirtualClock implements Clock {
  readonly virtual = true;
  #t: number;
  constructor(start = 0) {
    this.#t = start;
  }
  now(): number {
    return this.#t;
  }
  charge(ms: number): void {
    if (ms > 0) this.#t += ms;
  }
  /** Move to `t` if it is later (the driver waiting for its next event). */
  advanceTo(t: number): void {
    if (t > this.#t) this.#t = t;
  }
}

/**
 * Modelled costs for a virtual clock (Apple M4 Max, measured in M1 and M3; docs/15). Real runs
 * measure instead.
 */
export interface CostModel {
  /** Engine time per quiescent point, ms (pdfTeX: about 0.65 µs). */
  perPoint: number;
  /** A full restore of a checkpoint. */
  restore: number;
  /** A checkpoint take by comparison. */
  take: number;
  /** Booting an engine (instance creation and the format). */
  boot: number;
  /** Fixed cost of one slice (the actor's own work between slices). */
  slice: number;
}

export const DEFAULT_COSTS: CostModel = { perPoint: 0.00065, restore: 1, take: 3, boot: 25, slice: 0.02 };

/**
 * Measure `f` on a real clock, or charge its modelled cost on a virtual one. Returns the result
 * and the duration in ms.
 */
export function timed<T>(clock: Clock, model: number | (() => number), f: () => T): { value: T; ms: number } {
  if (clock.virtual) {
    const value = f();
    const ms = typeof model === 'number' ? model : model();
    clock.charge(ms);
    return { value, ms };
  }
  const t0 = clock.now();
  const value = f();
  return { value, ms: clock.now() - t0 };
}
