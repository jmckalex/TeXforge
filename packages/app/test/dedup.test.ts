// De-duplication of the session's re-sends on the core-to-window link (core/main.ts, session-link.ts):
// core/dedup.ts sends markers for identical pages and Syncs, renderer/dedup-receive.ts rebuilds
// the messages. Through both halves (with a structured clone between, as the port does) the
// window must see exactly what the session sent.

import type { Page, SessionMessage, Sync } from '@texforge/protocol';
import { describe, expect, it } from 'vitest';

import { pagePayload, samePayload, SendDedup, syncPayload } from '../src/core/dedup.ts';
import { ReceiveDedup } from '../src/renderer/dedup-receive.ts';
import type { LinkMessage } from '../src/shared/dedup-link.ts';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

function page(index: number, epoch: number, body: string, extra: Partial<Page> = {}): Page {
  return {
    type: 'page',
    index,
    epoch,
    label: String(index + 1),
    box: [0, 0, 612, 792],
    output: { kind: 'pdf-objects', page: 10 + index, parent: 2, own: [{ num: 10 + index, bytes: enc(`${10 + index} 0 obj\n<< /Type /Page >>\nendobj\n`) }, { num: 100 + index, bytes: enc(body) }], needs: [5, 6], inherited: '' },
    versions: { 'main.tex': epoch },
    ...extra,
  };
}

function sync(index: number, epoch: number, values: number[], files = ['main.tex']): Sync {
  return { type: 'sync', index, epoch, records: new Float32Array(values), files };
}

/** Both halves with a port between them; returns what went on the wire and what the window got. */
function link() {
  const send = new SendDedup();
  const recv = new ReceiveDedup();
  const wire: LinkMessage[] = [];
  const got: SessionMessage[] = [];
  return {
    send,
    recv,
    wire,
    got,
    emit(...ms: SessionMessage[]) {
      for (const m of ms)
        for (const w of send.outgoing(m)) {
          const cloned = structuredClone(w);
          wire.push(cloned);
          const out = recv.incoming(cloned);
          if (out) got.push(out);
        }
    },
  };
}

describe('SendDedup and ReceiveDedup', () => {
  it('give the window exactly the messages the session sent, re-sends going as markers', () => {
    const l = link();
    const stream: SessionMessage[] = [
      { type: 'status', phase: 'typesetting', epoch: 1, current: 0 },
      page(0, 1, 'BT (one) Tj ET'),
      sync(0, 1, [1, 2, 3, 4, 5, 0, 7, -1]),
      page(1, 1, 'BT (two) Tj ET'),
      sync(1, 1, [9, 9, 9, 9, 9, 0, 12, -1]),
      { type: 'invalidated', epoch: 2, from: 1 },
      page(0, 2, 'BT (one) Tj ET'), // identical
      sync(0, 2, [1, 2, 3, 4, 5, 0, 7, -1]), // identical
      page(1, 2, 'BT (two!) Tj ET'), // changed
      sync(1, 2, [9, 9, 9, 9, 9, 0, 13, -1]), // changed
      { type: 'forward', id: 0, hits: [{ page: 1, rect: [1, 2, 3, 4] }] },
      { type: 'status', phase: 'settled', epoch: 2, current: 2 },
    ];
    l.emit(...stream);
    expect(l.got).toEqual(structuredClone(stream));
    expect(l.wire.map((m) => m.type)).toEqual(['status', 'page', 'sync', 'page', 'sync', 'invalidated', 'same-page', 'same-sync', 'page', 'sync', 'forward', 'status']);
    expect(l.send.stats).toMatchObject({ pages: 4, samePages: 1, syncs: 4, sameSyncs: 1 });
    const p0 = stream[1] as Page;
    const ownBytes = p0.output.kind === 'pdf-objects' ? p0.output.own.reduce((n, o) => n + o.bytes.byteLength, 0) : 0;
    expect(l.send.stats.savedBytes).toBe(ownBytes + 8 * 4);
    expect(l.recv.stats).toEqual({ samePages: 1, sameSyncs: 1, missing: 0 });
  });

  it('carries what may differ on a marker: epoch, label, box, versions and the provisional flag', () => {
    const l = link();
    const stream: SessionMessage[] = [
      page(3, 4, 'x', { provisional: true }),
      page(3, 5, 'x'), // final, same bytes
      page(3, 6, 'x', { provisional: true, label: 'iv', box: [0, 0, 600, 800], versions: { 'main.tex': 9, 'a.tex': 2 } }),
    ];
    l.emit(...stream);
    expect(l.wire.map((m) => m.type)).toEqual(['page', 'same-page', 'same-page']);
    expect(l.got).toEqual(structuredClone(stream));
    expect('provisional' in l.got[1]!).toBe(false);
  });

  it('starts again after the client opens a new session, at the same point of the stream on both sides', () => {
    const l = link();
    l.emit(page(0, 1, 'a'), page(1, 1, 'b'));
    // a re-send of the old session still in flight when the client's open arrives
    l.emit(page(1, 2, 'b'));
    l.send.incoming({ type: 'open', root: '/p', main: 'main.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'auto', date: 'today' } });
    l.emit(page(0, 1, 'a')); // the new session's first page: identical bytes, but must go whole
    expect(l.wire.map((m) => m.type)).toEqual(['page', 'page', 'same-page', 'dedup-reset', 'page']);
    expect(l.got.map((m) => m.type)).toEqual(['page', 'page', 'page', 'page']);
    expect(l.got[2]).toEqual(structuredClone(page(1, 2, 'b')));
    expect(l.got[3]).toEqual(structuredClone(page(0, 1, 'a')));
  });

  it('forgets pages beyond a new total on both sides', () => {
    const l = link();
    l.emit(page(0, 1, 'a'), page(1, 1, 'b'), page(2, 1, 'c'), sync(2, 1, [1]));
    l.emit({ type: 'invalidated', epoch: 2, from: 0, total: 2 });
    l.emit(page(2, 3, 'c'), sync(2, 3, [1]), page(1, 3, 'b'));
    expect(l.wire.slice(-3).map((m) => m.type)).toEqual(['page', 'sync', 'same-page']);
    expect(l.got.at(-3)).toEqual(structuredClone(page(2, 3, 'c')));
  });

  it('tells a Sync apart by its records and by its file list', () => {
    const l = link();
    l.emit(sync(0, 1, [1, 2]), sync(0, 2, [1, 2], ['main.tex', 'b.tex']), sync(0, 3, [1, 2], ['main.tex', 'b.tex']), sync(0, 4, [1, 3], ['main.tex', 'b.tex']));
    expect(l.wire.map((m) => m.type)).toEqual(['sync', 'sync', 'same-sync', 'sync']);
    expect(l.got[2]).toEqual(structuredClone(sync(0, 3, [1, 2], ['main.tex', 'b.tex'])));
  });

  it('drops a marker it holds nothing for, and counts it', () => {
    const recv = new ReceiveDedup();
    expect(recv.incoming({ type: 'same-page', index: 4, epoch: 1, label: '5', box: [0, 0, 1, 1], versions: {} })).toBeNull();
    expect(recv.incoming({ type: 'same-sync', index: 4, epoch: 1 })).toBeNull();
    expect(recv.stats.missing).toBe(2);
  });
});

describe('the payload comparison', () => {
  const objects = (own: Array<[number, string]>, more: Partial<Extract<Page['output'], { kind: 'pdf-objects' }>> = {}): Page['output'] => ({ kind: 'pdf-objects', page: 1, parent: 2, own: own.map(([num, s]) => ({ num, bytes: enc(s) })), needs: [], inherited: '', ...more });
  const same = (a: Page['output'], b: Page['output']) => samePayload(pagePayload(a), pagePayload(b));

  it('tells apart the same bytes split into objects differently', () => {
    expect(same(objects([[1, 'ab'], [2, 'c']]), objects([[1, 'a'], [2, 'bc']]))).toBe(false);
    expect(same(objects([[1, 'ab']]), objects([[3, 'ab']]))).toBe(false);
  });

  it('covers every field of the output', () => {
    expect(same(objects([[1, 'ab']]), objects([[1, 'ab']]))).toBe(true);
    expect(same(objects([[1, 'ab']]), objects([[1, 'ac']]))).toBe(false);
    for (const more of [{ page: 9 }, { parent: 9 }, { needs: [4] }, { inherited: '/Rotate 90' }]) expect(same(objects([[1, 'ab']]), objects([[1, 'ab']], more))).toBe(false);
    const bytes = enc('<svg/>');
    expect(same({ kind: 'svg', svg: bytes }, { kind: 'pdf-file', bytes, pageInFile: 0 })).toBe(false);
    expect(same({ kind: 'pdf-file', bytes, pageInFile: 0 }, { kind: 'pdf-file', bytes, pageInFile: 1 })).toBe(false);
  });

  it('reads a Float32Array that is a view into a larger buffer as its own bytes only', () => {
    const big = new Float32Array([7, 1, 2, 7]);
    expect(samePayload(syncPayload({ records: big.subarray(1, 3), files: [] }), syncPayload({ records: new Float32Array([1, 2]), files: [] }))).toBe(true);
    expect(samePayload(syncPayload({ records: new Float32Array([1, 2]), files: ['a'] }), syncPayload({ records: new Float32Array([1, 2]), files: ['b'] }))).toBe(false);
  });

  it('keeps its own copy: a page changed in place after it was sent goes whole', () => {
    const l = link();
    const p = page(0, 1, 'BT (one) Tj ET');
    l.emit(p);
    if (p.output.kind === 'pdf-objects') p.output.own[1]!.bytes[4] = 0x58; // the session reuses its array
    l.emit({ ...p, epoch: 2 });
    expect(l.wire.map((m) => m.type)).toEqual(['page', 'page']);
    expect(l.send.stats.heldBytes).toBe(pagePayload(p.output).bytes);
    l.emit({ type: 'invalidated', epoch: 3, from: 0, total: 0 });
    expect(l.send.stats.heldBytes).toBe(0);
  });
});
