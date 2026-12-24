// Main's side of the memory limit (core-host.ts, docs/11 §2 "Memory"): it asks the core what the
// sessions hold only while some window has a hidden one, and asks a window to let a hidden session
// go when the total is over the budget, once, and never the shown one.

import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const children: FakeChild[] = [];

class FakeChild extends EventEmitter {
  readonly pid = 4242;
  readonly posted: Array<{ type: string }> = [];
  postMessage(m: { type: string }): void {
    this.posted.push(m);
  }
  kill(): void {}
}

vi.mock('electron', () => ({
  utilityProcess: {
    fork: () => {
      const c = new FakeChild();
      children.push(c);
      return c;
    },
  },
  MessageChannelMain: class {
    port1 = { close: () => undefined };
    port2 = {};
  },
}));

const { CoreHost } = await import('../src/main/core-host.ts');
const { CORE_SLOTS, coreSlot, EVENT } = await import('../src/shared/api.ts');
const { KEPT_DOCUMENTS } = await import('../src/renderer/document-sessions.ts');

const MiB = 1024 ** 2;

function contents() {
  const sent: unknown[][] = [];
  return { sent, isDestroyed: () => false, postMessage: () => undefined, send: (...a: unknown[]) => sent.push(a) };
}

const memoryAsks = (c: FakeChild): number => c.posted.filter((m) => m.type === 'memory').length;

describe('CoreHost grants', () => {
  beforeEach(() => {
    children.length = 0;
  });
  it('tells the core whether main allows the project programs, with each connection and when it changes', () => {
    const host = new CoreHost({ modulePath: 'core.cjs', dataDir: '/d', broadcast: () => undefined });
    host.start();
    const child = children[0]!;
    const posted = () => child.posted as unknown as Array<{ type: string; id: number; programs?: boolean }>;
    host.connect(1, '/p', contents() as never, 0, true);
    host.connect(1, '/p', contents() as never, 1, true);
    host.connect(2, '/q', contents() as never, 0);
    host.connectPicture(7, 1, 0, 'main.tex', contents() as never);
    const connects = posted().filter((m) => m.type === 'connect');
    expect(connects.map((m) => m.programs)).toEqual([true, true, false]);
    // withdrawn for window 1: each of its sessions (the picture's shares its parent's grant), no other window's
    host.allow(1, false);
    const grants = posted().filter((m) => m.type === 'grant');
    expect(grants).toEqual([
      { type: 'grant', id: connects[0]!.id, programs: false },
      { type: 'grant', id: connects[1]!.id, programs: false },
    ]);
    // told once; and a session reconnected after carries the grant as it is now
    host.allow(1, false);
    expect(posted().filter((m) => m.type === 'grant')).toHaveLength(2);
    host.connect(1, '/p', contents() as never, 0, false);
    expect(posted().filter((m) => m.type === 'connect').at(-1)!.programs).toBe(false);
  });
  it('takes only the slots a window keeps documents on', () => {
    expect(KEPT_DOCUMENTS).toBeLessThanOrEqual(CORE_SLOTS);
    for (let s = 0; s < CORE_SLOTS; s++) expect(coreSlot(s)).toBe(s);
    for (const bad of [CORE_SLOTS, (1 << 20) - 1, -1, 1.5, '1', null, undefined, Number.NaN]) expect(coreSlot(bad)).toBeNull();
  });
});

describe('CoreHost memory limit', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    children.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks only while a session is hidden, and asks a window for the hidden one when over', () => {
    const lines: string[] = [];
    const host = new CoreHost({ modulePath: 'core.cjs', dataDir: '/d', broadcast: () => undefined, log: (l) => lines.push(l), budget: 1000 * MiB, pollMs: 100 });
    host.start();
    const child = children[0]!;
    const w = contents();
    host.connect(1, '/p', w as never, 0);
    host.show(1, 0);
    vi.advanceTimersByTime(500);
    expect(memoryAsks(child)).toBe(0);

    host.connect(1, '/p', w as never, 1);
    host.show(1, 1);
    vi.advanceTimersByTime(100);
    expect(memoryAsks(child)).toBe(1);

    const ids = child.posted.filter((m) => m.type === 'connect').map((m) => (m as unknown as { id: number }).id);
    const report = { type: 'memory', sessions: [{ id: ids[0], engine: 382 * MiB, checkpoints: 512 * MiB }, { id: ids[1], engine: 128 * MiB, checkpoints: 64 * MiB }] };
    child.emit('message', report);
    expect(w.sent).toEqual([[EVENT.app, 'release-session', 0]]);
    expect(host.memory).toMatchObject({ budget: 1000 * MiB, total: 1086 * MiB });
    expect(lines.at(-1)).toMatch(/sessions hold 1086 MB, over 1000 MB: window 1 lets the session on slot 0 go \(894 MB\)/);
    // asked once
    child.emit('message', report);
    expect(w.sent).toHaveLength(1);

    // the window showed that document again instead: now the other is hidden, and goes
    host.show(1, 0);
    child.emit('message', report);
    expect(w.sent.at(-1)).toEqual([EVENT.app, 'release-session', 1]);

    // within the budget: nothing
    w.sent.length = 0;
    host.show(1, 1);
    child.emit('message', { type: 'memory', sessions: [{ id: ids[0], engine: 100 * MiB, checkpoints: 0 }, { id: ids[1], engine: 100 * MiB, checkpoints: 0 }] });
    expect(w.sent).toEqual([]);

    // one session left: no more asking
    host.disconnectSlot(1, 0);
    const n = memoryAsks(child);
    vi.advanceTimersByTime(1000);
    expect(memoryAsks(child)).toBe(n);
    host.stop();
  });

  it('a window that has not said what it shows keeps every session; no budget, no asking', () => {
    const host = new CoreHost({ modulePath: 'core.cjs', dataDir: '/d', broadcast: () => undefined, budget: 0, pollMs: 100 });
    host.start();
    const w = contents();
    host.connect(1, '/p', w as never, 0);
    host.connect(1, '/p', w as never, 1);
    vi.advanceTimersByTime(500);
    expect(memoryAsks(children[0]!)).toBe(0);
    host.stop();

    const unlimited = new CoreHost({ modulePath: 'core.cjs', dataDir: '/d', broadcast: () => undefined, pollMs: 100 });
    unlimited.start();
    unlimited.connect(2, '/p', w as never, 0);
    unlimited.connect(2, '/p', w as never, 1);
    unlimited.show(2, 1);
    vi.advanceTimersByTime(500);
    expect(memoryAsks(children[1]!)).toBe(0);
    unlimited.stop();
  });
});

describe('CoreHost restart', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    children.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a window whose page is gone (not destroyed) is dropped at a restart, not thrown from the timer', () => {
    const lines: string[] = [];
    const host = new CoreHost({ modulePath: 'core.cjs', dataDir: '/d', broadcast: () => undefined, log: (l) => lines.push(l) });
    host.start();
    const live = contents();
    let gone = false;
    const dying = {
      ...contents(),
      postMessage: () => {
        // What Electron throws for a window whose renderer was killed or crashed.
        if (gone) throw new Error('Render frame was disposed before WebFrameMain could be accessed');
      },
    };
    host.connect(1, '/a', live as never, 0);
    host.connect(2, '/b', dying as never, 0);
    expect(children[0]!.posted.filter((m) => m.type === 'connect')).toHaveLength(2);

    // The window's page and the core die together; the restart comes on its timer.
    gone = true;
    children[0]!.emit('exit', 9);
    expect(() => vi.runOnlyPendingTimers()).not.toThrow();
    const restarted = children[1]!;
    // Only the live window gets a session in the new core; the core is not given a dead port.
    expect(restarted.posted.filter((m) => m.type === 'connect').map((m) => (m as unknown as { root: string }).root)).toEqual(['/a']);
    expect(lines.some((l) => /window 2 slot 0 has no page for its port/.test(l))).toBe(true);

    // A page loads in it again and asks: it is connected.
    gone = false;
    host.connect(2, '/b', dying as never, 0);
    expect(restarted.posted.filter((m) => m.type === 'connect').map((m) => (m as unknown as { root: string }).root)).toEqual(['/a', '/b']);
    host.stop();
  });
});

describe('CoreHost and saved typesetting', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    children.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('tells the core the settings first, at each start, and again only when they change', () => {
    let s = { enabled: true, capBytes: 2048 * MiB };
    const host = new CoreHost({ modulePath: 'core.cjs', dataDir: '/d', broadcast: () => undefined, savedTypesetting: () => s });
    host.connect(1, '/p', contents() as never);
    host.start();
    const child = children[0]!;
    expect(child.posted[0]).toEqual({ type: 'saved-typesetting', enabled: true, capBytes: 2048 * MiB });
    expect(child.posted[1]).toMatchObject({ type: 'connect' });
    host.savedTypesettingChanged();
    expect(child.posted.filter((m) => m.type === 'saved-typesetting').length).toBe(1);
    s = { enabled: false, capBytes: 2048 * MiB };
    host.savedTypesettingChanged();
    expect(child.posted.at(-1)).toEqual({ type: 'saved-typesetting', enabled: false, capBytes: 2048 * MiB });
    // a restarted core is told again
    child.emit('exit', 1);
    vi.advanceTimersByTime(1);
    expect(children[1]!.posted[0]).toEqual({ type: 'saved-typesetting', enabled: false, capBytes: 2048 * MiB });
  });

  it('Clear and the quit wait for the core’s answer, or a moment at most', async () => {
    const host = new CoreHost({ modulePath: 'core.cjs', dataDir: '/d', broadcast: () => undefined });
    host.start();
    const child = children[0]!;
    let cleared = false;
    void host.clearSavedTypesetting().then(() => (cleared = true));
    expect(child.posted.at(-1)).toEqual({ type: 'clear-saved-typesetting' });
    await Promise.resolve();
    expect(cleared).toBe(false);
    child.emit('message', { type: 'saved-typesetting-cleared' });
    await Promise.resolve();
    expect(cleared).toBe(true);
    let flushed = false;
    void host.flush(5000).then(() => (flushed = true));
    expect(child.posted.at(-1)).toEqual({ type: 'flush' });
    vi.advanceTimersByTime(4999);
    await Promise.resolve();
    expect(flushed).toBe(false);
    vi.advanceTimersByTime(1);
    await Promise.resolve();
    expect(flushed).toBe(true);
    // a core that dies owes nothing
    let again = false;
    void host.flush(5000).then(() => (again = true));
    child.emit('exit', 0);
    await Promise.resolve();
    expect(again).toBe(true);
  });
});
