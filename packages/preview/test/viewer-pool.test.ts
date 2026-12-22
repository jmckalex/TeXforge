/**
 * The raster workers' pool (viewer/pool.ts): messages posted before a worker is ready wait in the
 * pool (a module worker still loading MuPDF has no handler yet and would lose them), in order,
 * and go out when it says `ready`; a replaced worker waits again.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { WorkerPool } from '../src/viewer/pool.ts';
import type { FromWorker, ToWorker } from '../src/worker/messages.ts';

class FakeWorker {
  static made: FakeWorker[] = [];
  received: string[] = [];
  onmessage: ((ev: MessageEvent<FromWorker>) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  constructor() {
    FakeWorker.made.push(this);
  }
  postMessage(m: ToWorker): void {
    this.received.push(m.type === 'drop' ? `drop${m.index}` : m.type);
  }
  terminate(): void {
    this.terminated = true;
  }
  say(m: FromWorker): void {
    this.onmessage?.({ data: m } as MessageEvent<FromWorker>);
  }
}

const real = (globalThis as { Worker?: unknown }).Worker;
afterEach(() => {
  (globalThis as { Worker?: unknown }).Worker = real;
  FakeWorker.made = [];
});

describe('WorkerPool', () => {
  it('holds messages until the worker is ready, then sends them in order; a replaced worker waits again', () => {
    (globalThis as { Worker?: unknown }).Worker = FakeWorker;
    const heard: string[] = [];
    const pool = new WorkerPool('raster-worker.js', 2, { message: (m, w) => heard.push(`${w}:${m.type}`), restarted: (w) => heard.push(`${w}:restarted`) });
    const [w0, w1] = FakeWorker.made;
    pool.post(0, { type: 'drop', index: 1 });
    pool.post(0, { type: 'drop', index: 2 });
    pool.post(1, { type: 'drop', index: 3 });
    expect(w0!.received).toEqual([]);
    w0!.say({ type: 'ready', warmMs: 1 });
    expect(w0!.received).toEqual(['drop1', 'drop2']);
    expect(w1!.received).toEqual([]);
    pool.post(0, { type: 'drop', index: 4 });
    expect(w0!.received).toEqual(['drop1', 'drop2', 'drop4']);
    w1!.say({ type: 'ready', warmMs: 1 });
    expect(w1!.received).toEqual(['drop3']);
    expect(heard).toEqual(['0:ready', '1:ready']);
    // worker 1 dies: its replacement waits for its own ready
    w1!.onerror?.({ preventDefault: () => undefined, message: 'boom' } as unknown as ErrorEvent);
    const w1b = FakeWorker.made[2]!;
    expect(w1!.terminated).toBe(true);
    pool.post(1, { type: 'drop', index: 5 });
    expect(w1b.received).toEqual([]);
    // the dead worker's late ready changes nothing
    w1!.say({ type: 'ready', warmMs: 1 });
    expect(w1b.received).toEqual([]);
    w1b.say({ type: 'ready', warmMs: 1 });
    expect(w1b.received).toEqual(['drop5']);
    pool.dispose();
    pool.post(0, { type: 'drop', index: 6 });
    expect(w0!.received).toEqual(['drop1', 'drop2', 'drop4']);
  });
});
