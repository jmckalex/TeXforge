/**
 * The actor loop (docs/02 §2): one project's work done in short steps, returning to the event
 * loop between them so that a message that arrived during a slice is seen within one slice.
 *
 *   loop:
 *     take messages                   ← the event loop delivers them between steps
 *     conductor.step()                ← boot, apply changes and restore, one slice, or a checkpoint
 *     yield to the event loop
 *
 * Nothing is shared with another thread and nothing is locked.
 */
import type { StepResult } from '../conductor/conductor.ts';
import type { Clock } from '../conductor/clock.ts';

export class Actor {
  readonly #step: () => Promise<StepResult>;
  readonly #clock: Clock;
  readonly #onError: (e: unknown) => void;
  #running = false;
  /** A kick that came while a step was running: the loop takes another step before going idle. */
  #kicked = false;
  #disposed = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  /** Resolved whenever the loop goes idle. */
  #idleWaiters: Array<() => void> = [];

  constructor(step: () => Promise<StepResult>, clock: Clock, onError: (e: unknown) => void = (e) => console.error(e)) {
    this.#step = step;
    this.#clock = clock;
    this.#onError = onError;
  }

  /**
   * Something may have become ready (a message arrived): make sure the loop is running. While a
   * step runs, the kick is remembered: that step may already have looked at what this kick is
   * about, and report nothing to do, so the loop steps again rather than going idle with the
   * message unseen (an export asked for as the session settled waited for the next message).
   */
  kick(): void {
    if (this.#disposed) return;
    if (this.#running) {
      this.#kicked = true;
      return;
    }
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#running = true;
    setImmediate(() => void this.#loop());
  }

  /** A promise that resolves the next time the loop is idle (for `tf` and tests). */
  idle(): Promise<void> {
    if (!this.#running) return Promise.resolve();
    return new Promise((r) => this.#idleWaiters.push(r));
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    for (const w of this.#idleWaiters.splice(0)) w();
  }

  async #loop(): Promise<void> {
    try {
      for (;;) {
        if (this.#disposed) return;
        this.#kicked = false;
        const r = await this.#step();
        if (!r.busy && !this.#kicked) {
          this.#running = false;
          if (r.wakeAt !== undefined && !this.#disposed) {
            const ms = Math.max(1, r.wakeAt - this.#clock.now());
            this.#timer = setTimeout(() => {
              this.#timer = null;
              this.kick();
            }, ms);
          }
          for (const w of this.#idleWaiters.splice(0)) w();
          return;
        }
        // Let messages in: one slice at most between looks at the queue.
        await new Promise<void>((r) => setImmediate(r));
      }
    } catch (e) {
      this.#running = false;
      for (const w of this.#idleWaiters.splice(0)) w();
      this.#onError(e);
    }
  }
}
