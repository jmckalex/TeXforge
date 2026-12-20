// Holding the quit (main/quit-hold.ts): each hold keeps `will-quit` back while its work is busy, for
// a moment at most, and quits again when done; one finishing first does not cut another short.

import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import { holdQuit } from '../src/main/quit-hold.ts';

class FakeApp extends EventEmitter {
  quits = 0;
  gone = false;
  quit(): void {
    this.quits++;
    let prevented = false;
    this.emit('will-quit', { preventDefault: () => (prevented = true) });
    if (!prevented) this.gone = true;
  }
}

function work() {
  let done!: () => void;
  const p = new Promise<void>((r) => (done = r));
  let busy = true;
  return { busy: () => busy, idle: () => p, finish: () => ((busy = false), done()) };
}

describe('holding the quit', () => {
  it('waits for every hold, whichever finishes first', async () => {
    const app = new FakeApp();
    const a = work(), b = work();
    holdQuit(app, { ...a, maxMs: 5000 });
    holdQuit(app, { ...b, maxMs: 5000 });
    app.quit();
    expect(app.gone).toBe(false);
    a.finish();
    await new Promise((r) => setTimeout(r, 0));
    expect(app.gone).toBe(false);
    b.finish();
    await new Promise((r) => setTimeout(r, 0));
    expect(app.gone).toBe(true);
  });

  it('nothing busy: nothing held; past the deadline: held no longer', async () => {
    vi.useFakeTimers();
    try {
      const idle = new FakeApp();
      holdQuit(idle, { busy: () => false, idle: () => Promise.resolve(), maxMs: 1000 });
      idle.quit();
      expect(idle.gone).toBe(true);
      const app = new FakeApp();
      const stuck = work();
      holdQuit(app, { ...stuck, maxMs: 1000 });
      app.quit();
      expect(app.gone).toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
      expect(app.gone).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
