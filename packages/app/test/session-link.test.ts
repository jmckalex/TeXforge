// The renderer's link to the core: ports handed over by the preload, replaced on restart, with
// epochs kept increasing across sessions (docs/03 §4–5).

import type { SessionMessage } from '@texforge/protocol';
import { describe, expect, it } from 'vitest';

import { CORE_PORT_MESSAGE } from '../src/shared/api.ts';
import { SessionLink, type LinkEvent } from '../src/renderer/session-link.ts';

type Handler = (ev: { source: unknown; origin: string; data: unknown; ports: MessagePort[] }) => void;

function fakeWindow() {
  let handler: Handler = () => undefined;
  const win = {
    location: { origin: 'texforge://app' },
    addEventListener: (_type: string, h: Handler) => {
      handler = h;
    },
  };
  const deliver = (port: MessagePort, generation: number, opts: { source?: unknown; origin?: string; core?: number } = {}) =>
    handler({
      source: 'source' in opts ? opts.source : win,
      origin: opts.origin ?? 'texforge://app',
      data: { type: CORE_PORT_MESSAGE, generation, core: opts.core ?? generation, reason: generation > 1 ? 'restart' : 'connect' },
      ports: [port],
    });
  return { win: win as unknown as Window, deliver };
}

const tick = () => new Promise((r) => setTimeout(r, 10));

describe('SessionLink', () => {
  it('adopts a port, sends on it, and renumbers the epochs of a new session past the old ones', async () => {
    const { win, deliver } = fakeWindow();
    const link = new SessionLink(win);
    const events: LinkEvent[] = [];
    link.on((e) => events.push(e));

    expect(link.send({ type: 'settle' })).toBe(false);
    expect(link.dropped).toBe(1);

    const one = new MessageChannel();
    deliver(one.port2, 1);
    const fromClient: unknown[] = [];
    one.port1.addEventListener('message', (e) => fromClient.push(e.data));
    one.port1.start();
    link.send({ type: 'settle' });
    one.port1.postMessage({ type: 'invalidated', epoch: 0, from: 0 } satisfies SessionMessage);
    one.port1.postMessage({ type: 'status', phase: 'settled', epoch: 3, current: 1 } satisfies SessionMessage);
    await tick();
    expect(fromClient).toEqual([{ type: 'settle' }]);

    // The core restarts: a new port, a session counting from zero again.
    link.lost(1);
    expect(link.connected).toBe(false);
    const two = new MessageChannel();
    deliver(two.port2, 2);
    two.port1.postMessage({ type: 'invalidated', epoch: 0, from: 0 } satisfies SessionMessage);
    two.port1.postMessage({ type: 'page', epoch: 1, index: 0, label: '1', box: [0, 0, 1, 1], output: { kind: 'svg', svg: new Uint8Array() }, versions: {} } satisfies SessionMessage);
    // A late message on the old port is ignored.
    one.port1.postMessage({ type: 'status', phase: 'failed', epoch: 9, current: 0 } satisfies SessionMessage);
    await tick();

    const seen = events.map((e) => (e.kind === 'connected' ? `connected ${e.reason}` : `${e.message.type} ${'epoch' in e.message ? e.message.epoch : ''}`));
    expect(seen).toEqual(['connected connect', 'invalidated 0', 'status 3', 'connected restart', 'invalidated 4', 'page 5']);
    one.port1.close();
    two.port1.close();
  });

  it('turns the core\'s markers for pages and Syncs it holds back into the messages, one port at a time', async () => {
    const { win, deliver } = fakeWindow();
    const link = new SessionLink(win);
    const got: SessionMessage[] = [];
    link.on((e) => {
      if (e.kind === 'message') got.push(e.message);
    });
    const output = { kind: 'svg' as const, svg: new Uint8Array([1, 2, 3]) };
    const one = new MessageChannel();
    deliver(one.port2, 1);
    one.port1.postMessage({ type: 'page', epoch: 1, index: 0, label: '1', box: [0, 0, 1, 1], output, versions: { 'a.tex': 1 } } satisfies SessionMessage);
    one.port1.postMessage({ type: 'sync', epoch: 1, index: 0, records: new Float32Array([7]), files: ['a.tex'] } satisfies SessionMessage);
    one.port1.postMessage({ type: 'same-page', epoch: 2, index: 0, label: 'i', box: [0, 0, 2, 2], versions: { 'a.tex': 2 }, provisional: true });
    one.port1.postMessage({ type: 'same-sync', epoch: 2, index: 0 });
    await tick();
    expect(got.map((m) => `${m.type} ${'epoch' in m ? m.epoch : ''}`)).toEqual(['page 1', 'sync 1', 'page 2', 'sync 2']);
    const again = got[2] as Extract<SessionMessage, { type: 'page' }>;
    expect(again).toMatchObject({ index: 0, label: 'i', box: [0, 0, 2, 2], versions: { 'a.tex': 2 }, provisional: true });
    expect([...(again.output as { svg: Uint8Array }).svg]).toEqual([1, 2, 3]);
    expect([...(got[3] as Extract<SessionMessage, { type: 'sync' }>).records]).toEqual([7]);

    // A restarted core: the new port's receiver holds nothing, and a new session's epochs are
    // shifted after the marker is resolved.
    got.length = 0;
    link.lost(1);
    const two = new MessageChannel();
    deliver(two.port2, 2);
    two.port1.postMessage({ type: 'same-page', epoch: 0, index: 0, label: '1', box: [0, 0, 1, 1], versions: {} });
    two.port1.postMessage({ type: 'page', epoch: 0, index: 0, label: '1', box: [0, 0, 1, 1], output, versions: {} } satisfies SessionMessage);
    two.port1.postMessage({ type: 'same-page', epoch: 1, index: 0, label: '1', box: [0, 0, 1, 1], versions: {} });
    await tick();
    expect(got.map((m) => `${m.type} ${'epoch' in m ? m.epoch : ''}`)).toEqual(['page 3', 'page 4']);
    one.port1.close();
    two.port1.close();
  });

  it('ignores ports from elsewhere and stale generations', async () => {
    const { win, deliver } = fakeWindow();
    const link = new SessionLink(win);
    const events: LinkEvent[] = [];
    link.on((e) => events.push(e));
    const a = new MessageChannel();
    deliver(a.port2, 1, { source: {} });
    deliver(a.port2, 1, { origin: 'https://evil.example' });
    expect(link.connected).toBe(false);
    const b = new MessageChannel();
    deliver(b.port2, 5);
    const c = new MessageChannel();
    deliver(c.port2, 4);
    expect(events.filter((e) => e.kind === 'connected')).toHaveLength(1);
    for (const ch of [a, b, c]) ch.port1.close();
    link.lost(99);
  });

  it('keeps a port to a newer core when news of an older core going down arrives late', () => {
    const { win, deliver } = fakeWindow();
    const link = new SessionLink(win);
    const ch = new MessageChannel();
    deliver(ch.port2, 3, { core: 2 });
    link.lost(1);
    expect(link.connected).toBe(true);
    link.lost(2);
    expect(link.connected).toBe(false);
    ch.port1.close();
  });
});
