// The core's per-window connection: a session may be opened only on the root main granted.

import type { ClientMessage, SessionHost, SessionMessage } from '@texforge/protocol';
import { describe, expect, it } from 'vitest';

import { Connection } from '../src/core/connection.ts';

function setup(behaviour: Partial<SessionHost> = {}) {
  const sent: SessionMessage[] = [];
  const received: ClientMessage[] = [];
  let closed = false;
  let disposed = false;
  let emit!: (m: SessionMessage) => void;
  const c = new Connection(
    { send: (m) => sent.push(m), close: () => (closed = true) },
    { root: '/granted', cacheDir: '/cache/abc' },
    (ctx) => {
      emit = (m) => ctx.emit(m);
      expect(ctx.cacheDir).toBe('/cache/abc');
      return {
        receive: (m) => {
          received.push(m);
          behaviour.receive?.(m);
        },
        dispose: () => {
          disposed = true;
        },
        ...(behaviour.memory ? { memory: behaviour.memory } : {}),
      };
    },
  );
  return { c, sent, received, emit: (m: SessionMessage) => emit(m), state: () => ({ closed, disposed }) };
}

const open = (root: string): ClientMessage => ({ type: 'open', root, main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'auto', date: 'today' } });

describe('Connection', () => {
  it('passes an open of the granted root to the session', () => {
    const { c, received, sent } = setup();
    c.receive(open('/granted'));
    expect(received).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  it('refuses an open of any other root, without involving the session', () => {
    const { c, received, sent } = setup();
    c.receive(open('/etc'));
    expect(received).toEqual([]);
    expect(sent.map((m) => m.type)).toEqual(['diagnostics', 'status']);
    expect(sent[1]).toMatchObject({ phase: 'failed' });
  });

  it('drops messages that are not client messages', () => {
    const { c, received, sent } = setup();
    for (const junk of [null, 42, 'open', { type: 'page' }, { nope: 1 }]) c.receive(junk);
    expect(received).toEqual([]);
    expect(sent.every((m) => m.type === 'diagnostics')).toBe(true);
  });

  it('reports a session that throws, and keeps going', () => {
    const { c, sent, received } = setup({
      receive: (m) => {
        if (m.type === 'view') throw new Error('boom');
      },
    });
    c.receive({ type: 'view', pages: null, cursor: null, follow: true });
    expect(sent.at(-1)).toMatchObject({ type: 'status', phase: 'failed' });
    c.receive({ type: 'settle' });
    expect(received.map((m) => m.type)).toEqual(['view', 'settle']);
  });

  it('on close disposes the session, closes the channel and drops later output', async () => {
    const { c, sent, emit, state } = setup();
    await c.close();
    expect(state()).toEqual({ closed: true, disposed: true });
    emit({ type: 'status', phase: 'settled', epoch: 1, current: 0 });
    c.receive(open('/granted'));
    expect(sent).toEqual([]);
  });

  it('reports what its session holds, if the session says; nothing once closed', async () => {
    expect(setup().c.memory()).toBeNull();
    expect(setup({ memory: () => { throw new Error('no'); } }).c.memory()).toBeNull();
    const { c } = setup({ memory: () => ({ engine: 128, checkpoints: 64 }) });
    expect(c.memory()).toEqual({ engine: 128, checkpoints: 64 });
    await c.close();
    expect(c.memory()).toBeNull();
  });
});
