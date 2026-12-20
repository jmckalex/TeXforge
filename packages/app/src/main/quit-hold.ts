/**
 * Holding the quit for work that must finish first (the last session's pages, the core's sessions
 * saving their typesetting), for a moment at most. Each hold keeps `will-quit` from going on while
 * its work is busy and calls `app.quit()` again when it is done; a later `will-quit` that comes
 * while it still waits (another hold finished first) is held again, so no hold cuts another's work
 * short; past its deadline it holds nothing.
 */

export interface QuitEvents {
  on(event: 'will-quit', listener: (event: { preventDefault(): void }) => void): unknown;
  quit(): void;
}

export interface QuitHold {
  /** There is work the quit must wait for. */
  busy(): boolean;
  /** Resolves when it is done. */
  idle(): Promise<unknown>;
  /** The longest the quit waits for it, from the first `will-quit`. */
  maxMs: number;
}

export function holdQuit(app: QuitEvents, hold: QuitHold, now: () => number = Date.now): void {
  let deadline = 0;
  let waiting = false;
  app.on('will-quit', (event) => {
    if (!waiting && !hold.busy()) return;
    const t = now();
    if (deadline === 0) deadline = t + hold.maxMs;
    if (t >= deadline) return;
    event.preventDefault();
    if (waiting) return;
    waiting = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void Promise.race([hold.idle(), new Promise((r) => (timer = setTimeout(r, deadline - t)))]).finally(() => {
      clearTimeout(timer);
      waiting = false;
      app.quit();
    });
  });
}
