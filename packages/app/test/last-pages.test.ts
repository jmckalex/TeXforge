// The last session's pages (main/last-pages.ts, renderer/last-pages.ts, document-sessions.ts
// `preload`): the file's layout and its checks, the folder's bound, which pages are kept and
// when they are shown.

import { mkdtemp, readdir, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BuildSettings, ClientMessage, Page, SessionMessage } from '@texforge/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkLastPages, decodeLastPages, encodeLastPages, LastPagesStore } from '../src/main/last-pages.ts';
import { DocumentSessions, type DocumentKey, type SessionsHost } from '../src/renderer/document-sessions.ts';
import { keptPages, LastPagesKeeper, sameDocument } from '../src/renderer/last-pages.ts';
import type { LinkEvent, SessionLink } from '../src/renderer/session-link.ts';
import type { LastPages } from '../src/shared/project-tools-api.ts';

const build: BuildSettings = { shellEscape: 'restricted', bibliography: 'auto', date: 'today', nativePrograms: false, outside: 'any', figures: 'write' };
const doc = { main: 'main.tex', engine: 'pdflatex' as const, build };

const page = (index: number, epoch: number, bytes = [index, epoch]): Page => ({
  type: 'page',
  index,
  epoch,
  label: String(index + 1),
  box: [0, 0, 612, 792],
  output: { kind: 'pdf-objects', page: 10 + index, parent: 1, own: [{ num: 10 + index, bytes: new Uint8Array(bytes) }], needs: [3], inherited: '' },
  versions: { 'main.tex': 0 },
});
const resources = (epoch: number, num: number, bytes: number[]): SessionMessage => ({ type: 'resources', epoch, objects: [{ num, bytes: new Uint8Array(bytes) }] });

/** Kept pages of a three-page document, typeset at epochs 4 and 6. */
function threePages(): LastPages {
  return { doc, messages: keptPages([{ type: 'invalidated', epoch: 4, from: 0, total: 3 }, resources(4, 3, [1, 2, 3]), page(0, 4), page(1, 4), resources(6, 3, [9]), page(2, 6)]) };
}

describe('which pages are kept, and as what', () => {
  it('the shared objects, then the pages in order, epochs from 0, the count first and a stale mark last', () => {
    const m = threePages().messages;
    expect(m.map((x) => `${x.type}:${'epoch' in x ? x.epoch : ''}${x.type === 'page' ? `#${x.index}` : ''}`)).toEqual([
      'invalidated:0',
      'resources:0',
      'resources:2',
      'page:0#0',
      'page:0#1',
      'page:2#2',
      'invalidated:3',
    ]);
    expect(m[0]).toEqual({ type: 'invalidated', epoch: 0, from: 0, total: 3 });
    expect(m.at(-1)).toEqual({ type: 'invalidated', epoch: 3, from: 0 });
    // the same again from what was kept
    expect(keptPages(m)).toEqual(m);
  });

  it('the newest page of each index within the count; logs, sync, status and the rest left out; none without a page', () => {
    const m = keptPages([
      { type: 'status', phase: 'settled', epoch: 1, current: 2, total: 2 },
      { type: 'resources', epoch: 0, objects: [{ num: -1, bytes: new Uint8Array([1]) }] },
      page(0, 0),
      page(0, 1, [7]),
      page(5, 1),
      { type: 'invalidated', epoch: 1, from: 0, total: 2 },
      { type: 'sync', index: 0, epoch: 1, records: new Float32Array(8), files: ['main.tex'] },
      { type: 'structure', outline: [], labels: [], citations: [], inputs: [] },
    ]);
    expect(m.filter((x) => x.type === 'page').map((x) => [(x as Page).index, (x as Page).epoch])).toEqual([[0, 0]]);
    expect(m.some((x) => x.type === 'resources' || x.type === 'sync' || x.type === 'status')).toBe(false);
    expect(keptPages([{ type: 'status', phase: 'settled', epoch: 1, current: 0, total: 0 }])).toEqual([]);
  });

  it('shown again only for the same main file, engine and build settings', () => {
    expect(sameDocument(doc, { ...doc, build: { ...build } })).toBe(true);
    expect(sameDocument(doc, { ...doc, build: { figures: 'write', outside: 'any', date: 'today', bibliography: 'auto', shellEscape: 'restricted' } })).toBe(true);
    expect(sameDocument(doc, { ...doc, main: 'other.tex' })).toBe(false);
    expect(sameDocument(doc, { ...doc, engine: 'lualatex' })).toBe(false);
    expect(sameDocument(doc, { ...doc, build: { ...build, shellEscape: 'off' } })).toBe(false);
    expect(sameDocument(doc, { ...doc, build: { ...build, nativePrograms: true } })).toBe(false);
    expect(sameDocument({ ...doc, build: { ...build, outside: ['/b', '/a'] } }, { ...doc, build: { ...build, outside: ['/a', '/b'] } })).toBe(true);
  });
});

describe('the file', () => {
  it('reads back exactly what was written', () => {
    const pages = threePages();
    const file = encodeLastPages('/p', pages)!;
    const back = decodeLastPages(file, '/p')!;
    expect(back).toEqual(pages);
    // each byte array its own copy, not a view of the whole file
    const own = (back.messages[3] as Page).output as Extract<Page['output'], { kind: 'pdf-objects' }>;
    expect(own.own[0]!.bytes.buffer.byteLength).toBe(own.own[0]!.bytes.byteLength);
  });

  it('is damaged if a byte changes, if it is cut short, if it is another project’s or another format', () => {
    const file = encodeLastPages('/p', threePages())!;
    expect(decodeLastPages(file, '/q')).toBeNull();
    const changed = Uint8Array.from(file);
    changed[changed.length - 2]! ^= 0xff;
    expect(decodeLastPages(changed, '/p')).toBeNull();
    expect(decodeLastPages(file.subarray(0, file.length - 1), '/p')).toBeNull();
    expect(decodeLastPages(file.subarray(0, 30), '/p')).toBeNull();
    expect(decodeLastPages(new TextEncoder().encode('not this'), '/p')).toBeNull();
  });

  it('is not written past its limit', () => {
    expect(encodeLastPages('/p', threePages(), 64)).toBeNull();
  });

  it('holds only pages, in the shape the preview expects', () => {
    expect(checkLastPages(threePages())).not.toBeNull();
    expect(checkLastPages({ doc, messages: [] })).toBeNull();
    expect(checkLastPages({ doc, messages: [{ type: 'invalidated', epoch: 0, from: 0 }] })).toBeNull();
    expect(checkLastPages({ doc: { ...doc, engine: 'troff' }, messages: threePages().messages })).toBeNull();
    expect(checkLastPages({ doc, messages: [...threePages().messages, { type: 'status', phase: 'settled', epoch: 1, current: 0 }] })).toBeNull();
    const bad = { ...page(0, 0), output: { kind: 'pdf-file', bytes: [1, 2], pageInFile: 0 } };
    expect(checkLastPages({ doc, messages: [bad] })).toBeNull();
    expect(checkLastPages({ doc, messages: [{ ...page(0, 0), box: [0, 0, 1] }] })).toBeNull();
    expect(checkLastPages({ doc, messages: [{ ...page(0, 0), epoch: -1 }] })).toBeNull();
  });
});

describe('the store: one file per project, bounded', () => {
  let dir = '';
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tf-pages-')));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('keeps a project’s pages and gives them back; none for another project', async () => {
    const store = new LastPagesStore(dir);
    expect(await store.write('/p', threePages())).toBe(true);
    expect(await store.read('/p')).toEqual(threePages());
    expect(await store.read('/q')).toBeNull();
    expect((await stat(store.fileFor('/p'))).mode & 0o777).toBe(0o600);
  });

  it('removes a damaged file and shows nothing; a missing one is nothing', async () => {
    const store = new LastPagesStore(dir);
    await store.write('/p', threePages());
    const file = store.fileFor('/p');
    const data = await readFile(file);
    data[data.length - 1]! ^= 1;
    await writeFile(file, data);
    expect(await store.read('/p')).toBeNull();
    await expect(stat(file)).rejects.toThrow();
    expect(await store.read('/p')).toBeNull();
  });

  it('keeps nothing for a project whose pages are past the limit, the older ones removed', async () => {
    const small = new LastPagesStore(dir);
    await small.write('/p', threePages());
    const big = new LastPagesStore(dir, { fileBytes: 100 });
    expect(await big.write('/p', threePages())).toBe(false);
    expect(await small.read('/p')).toBeNull();
  });

  it('holds at most so many bytes, the files written least recently removed first', async () => {
    const size = encodeLastPages('/x', threePages())!.length;
    const store = new LastPagesStore(dir, { totalBytes: size * 2 + 10 });
    await store.write('/a', threePages());
    await utimes(store.fileFor('/a'), new Date(1000), new Date(1000));
    await store.write('/b', threePages());
    await utimes(store.fileFor('/b'), new Date(2000), new Date(2000));
    await store.write('/c', threePages());
    expect((await readdir(store.dir)).sort()).toEqual([path.basename(store.fileFor('/b')), path.basename(store.fileFor('/c'))].sort());
    expect(await store.read('/a')).toBeNull();
    expect(await store.read('/c')).not.toBeNull();
  });

  it('ignores what is not pages', async () => {
    const store = new LastPagesStore(dir);
    expect(await store.write('/p', { doc, messages: [{ type: 'diagnostics' }] })).toBe(false);
    expect(await readdir(dir)).toEqual([]);
  });
});

describe('keeping them after a settled run', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('soon after the first, then at most once in a while; not again unchanged; at once when the window closes', () => {
    let messages: SessionMessage[] = threePages().messages;
    const saved: LastPages[] = [];
    const k = new LastPagesKeeper({ snapshot: () => ({ root: '/p', doc, messages }), save: async (_root, p) => void saved.push(p) }, { first: 1000, every: 10_000 });
    k.settled();
    vi.advanceTimersByTime(900);
    expect(saved).toHaveLength(0);
    vi.advanceTimersByTime(200);
    expect(saved).toHaveLength(1);
    // changed soon after: kept once the while has passed, or when the window closes
    messages = [page(0, 9)];
    k.settled();
    vi.advanceTimersByTime(5000);
    expect(saved).toHaveLength(1);
    k.flush();
    expect(saved).toHaveLength(2);
    expect(saved[1]!.messages.filter((m) => m.type === 'page')).toHaveLength(1);
    // unchanged: not kept again
    k.settled();
    vi.advanceTimersByTime(30_000);
    k.flush();
    expect(saved).toHaveLength(2);
    // changed long after: soon
    messages = [page(0, 10)];
    k.settled();
    vi.advanceTimersByTime(1100);
    expect(saved).toHaveLength(3);
  });
});

// ---------------------------------------------------------------- shown before the session says anything

class FakeLink {
  readonly sent: ClientMessage[] = [];
  connected = false;
  base = 0;
  #listeners = new Set<(e: LinkEvent) => void>();
  on(l: (e: LinkEvent) => void): () => void {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  }
  send(m: ClientMessage): boolean {
    if (!this.connected) return false;
    this.sent.push(m);
    return true;
  }
  lost(): void {}
  close(): void {
    this.connected = false;
  }
  port(): void {
    this.connected = true;
    for (const l of this.#listeners) l({ kind: 'connected', reason: 'connect', generation: 1 });
  }
  emit(message: SessionMessage): void {
    for (const l of this.#listeners) l({ kind: 'message', message });
  }
}

function sessions() {
  const links = new Map<number, FakeLink>();
  const delivered: SessionMessage[] = [];
  const calls: string[] = [];
  const host: SessionsHost = {
    link: (slot) => {
      let l = links.get(slot);
      if (!l) links.set(slot, (l = new FakeLink()));
      return l as unknown as SessionLink;
    },
    connect: () => undefined,
    disconnect: () => undefined,
    deliver: (m) => delivered.push(m),
    buffers: () => [],
    buffer: () => null,
    view: () => null,
    changed: () => undefined,
    switched: () => calls.push('switched'),
    shown: () => undefined,
    restarted: () => undefined,
    top: () => null,
    goTo: () => undefined,
  };
  return { s: new DocumentSessions(host), links, delivered, calls };
}

const key = (main: string): DocumentKey => ({ root: '/p', main, engine: 'pdflatex', build });

describe('shown before the session says anything, then replaced', () => {
  it('before the document is shown: its session’s epochs come after them, the panes not cleared', () => {
    const { s, links, delivered, calls } = sessions();
    const kept = threePages().messages;
    expect(s.preload('main.tex', kept)).toBe(true);
    expect(delivered).toEqual(kept);
    s.show(key('main.tex'));
    expect(calls).toEqual([]);
    const l = links.get(0)!;
    l.port();
    l.emit({ type: 'invalidated', epoch: 0, from: 0 });
    l.emit(page(0, 0));
    const fresh = delivered.slice(kept.length);
    expect(fresh.map((m) => (m as { epoch: number }).epoch)).toEqual([4, 4]);
    expect(Math.min(...fresh.map((m) => (m as { epoch: number }).epoch))).toBeGreaterThan(Math.max(...kept.map((m) => (m as { epoch: number }).epoch)));
    // and they are not kept as the session's own
    expect(s.snapshot()!.messages.filter((m) => m.type === 'page')).toHaveLength(1);
  });

  it('after it is shown, while its session has said nothing; not once it has', () => {
    let t = sessions();
    t.s.show(key('main.tex'));
    expect(t.s.preload('main.tex', threePages().messages)).toBe(true);
    const l = t.links.get(0)!;
    l.port();
    l.emit(page(0, 0));
    expect((t.delivered.at(-1) as Page).epoch).toBe(4);

    t = sessions();
    t.s.show(key('main.tex'));
    t.links.get(0)!.port();
    t.links.get(0)!.emit({ type: 'status', phase: 'booting', epoch: 0, current: 0 });
    expect(t.s.preload('main.tex', threePages().messages)).toBe(false);
    expect(t.delivered).toHaveLength(1);
  });

  it('not for another document; and another document shown over them clears them', () => {
    let t = sessions();
    t.s.show(key('other.tex'));
    expect(t.s.preload('main.tex', threePages().messages)).toBe(false);
    expect(t.delivered).toEqual([]);

    t = sessions();
    t.s.preload('main.tex', threePages().messages);
    t.s.show(key('other.tex'));
    expect(t.calls).toEqual(['switched']);
    expect(t.delivered.at(-3)).toMatchObject({ type: 'invalidated', from: 0, total: 0 });
  });
});
