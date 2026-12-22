// A window keeps a session for each document it has shown (renderer/document-sessions.ts), and
// what each said (renderer/document-state.ts), so that going back to a document is instant.

import type { BuildSettings, ClientMessage, FileChange, Page, SessionMessage } from '@texforge/protocol';
import { describe, expect, it } from 'vitest';

import { DocumentSessions, KEPT_DOCUMENTS, type DocumentKey, type SessionsHost } from '../src/renderer/document-sessions.ts';
import { DocumentState } from '../src/renderer/document-state.ts';
import type { LinkEvent, SessionLink } from '../src/renderer/session-link.ts';

const page = (index: number, epoch: number, label = String(index + 1)): Page => ({
  type: 'page',
  index,
  epoch,
  label,
  box: [0, 0, 612, 792],
  output: { kind: 'pdf-objects', content: new Uint8Array([index, epoch]), objects: [] } as unknown as Page['output'],
  versions: {},
});

describe('DocumentState', () => {
  it('keeps the newest page of each index, within the newest count, and what they need', () => {
    const s = new DocumentState();
    s.record({ type: 'status', phase: 'booting', epoch: 0, current: 0 });
    s.record({ type: 'invalidated', epoch: 0, from: 0 });
    s.record({ type: 'resources', epoch: 0, objects: [{ num: 7, data: new Uint8Array([1]) }, { num: -1, data: new Uint8Array([2]) }] as never });
    for (let i = 0; i < 3; i++) s.record(page(i, 0));
    s.record({ type: 'sync', index: 1, epoch: 0, records: new Float32Array(8), files: ['a.tex'] });
    s.record({ type: 'status', phase: 'settled', epoch: 0, current: 3, total: 3 });
    // an edit: from page 1 on, two pages now
    s.record({ type: 'invalidated', epoch: 1, from: 1 });
    s.record({ type: 'resources', epoch: 1, objects: [{ num: 7, data: new Uint8Array([3]) }] as never });
    s.record(page(1, 1));
    s.record({ type: 'diagnostics', epoch: 1, from: 0, items: [{ severity: 'warning', kind: 'latex', message: 'one', order: 1 }] });
    s.record({ type: 'diagnostics', epoch: 1, from: 5, items: [{ severity: 'warning', kind: 'latex', message: 'two', order: 5 }] });
    s.record({ type: 'structure', outline: [], labels: [], citations: [], inputs: ['a.tex'] });
    s.record({ type: 'names', engine: 'pdftex', names: [{ name: 'old', kind: 'command', origin: 'preamble', how: 'macro' }], internal: [] });
    s.record({ type: 'names', engine: 'pdftex', names: [{ name: 'vect', kind: 'command', origin: 'preamble', how: 'macro', args: 'm' }], internal: [] });
    s.record({ type: 'forward', id: 3, hits: [] });
    s.record({ type: 'definition', id: 4, name: 'vect', definition: null });
    s.record({ type: 'status', phase: 'settled', epoch: 1, current: 2, total: 2 });

    const r = s.replay();
    expect(r[0]).toEqual({ type: 'invalidated', epoch: 0, from: 0, total: 2 });
    const pages = r.filter((m): m is Page => m.type === 'page').map((m) => [m.index, m.epoch]);
    expect(pages).toEqual([[0, 0], [1, 1]]);
    // the sync of page 1 was for its older version
    expect(r.filter((m) => m.type === 'sync')).toEqual([]);
    // object 7: the epoch-0 version for page 0, the epoch-1 one for page 1; no logs
    const objects = r.flatMap((m) => (m.type === 'resources' ? m.objects.map((o) => `${m.epoch}:${o.num}`) : []));
    expect(objects).toEqual(['0:7', '1:7']);
    const d = r.filter((m) => m.type === 'diagnostics');
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ from: 0, items: [{ message: 'one' }, { message: 'two' }] });
    expect(r.filter((m) => m.type === 'status')).toEqual([{ type: 'status', phase: 'settled', epoch: 1, current: 2, total: 2 }]);
    expect(r.filter((m) => m.type === 'structure')).toHaveLength(1);
    expect(r.some((m) => m.type === 'forward' || m.type === 'definition')).toBe(false);
    // the newest list of defined names (editor completion's)
    expect(r.filter((m) => m.type === 'names').map((m) => (m as { names: Array<{ name: string }> }).names[0]!.name)).toEqual(['vect']);
    // the invalidation that made page 1 stale stays while an older page is kept
    expect(r.filter((m) => m.type === 'invalidated')).toHaveLength(2);
  });

  it('stays small however long the session runs', () => {
    const s = new DocumentState();
    for (let e = 0; e < 2000; e++) {
      s.record({ type: 'invalidated', epoch: e, from: 0 });
      s.record({ type: 'resources', epoch: e, objects: [{ num: 1, data: new Uint8Array([e & 255]) }] as never });
      s.record(page(0, e));
      s.record(page(1, e));
      s.record({ type: 'status', phase: 'settled', epoch: e, current: 2, total: 2 });
    }
    const r = s.replay();
    expect(r.length).toBeLessThan(10);
    expect(r.filter((m) => m.type === 'page').map((m) => (m as Page).epoch)).toEqual([1999, 1999]);
  });
});

class FakeLink {
  readonly sent: ClientMessage[] = [];
  connected = false;
  base = 0;
  closed = 0;
  #listeners = new Set<(e: LinkEvent) => void>();
  readonly slot: number;
  constructor(slot: number) {
    this.slot = slot;
  }
  on(l: (e: LinkEvent) => void): () => void {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  }
  send(m: ClientMessage): boolean {
    if (!this.connected) return false;
    this.sent.push(m);
    return true;
  }
  lost(): void {
    this.connected = false;
  }
  close(): void {
    this.connected = false;
    this.closed++;
  }
  /** A port arrives. */
  port(reason: 'connect' | 'restart' = 'connect'): void {
    this.connected = true;
    for (const l of this.#listeners) l({ kind: 'connected', reason, generation: 1 });
  }
  emit(message: SessionMessage): void {
    for (const l of this.#listeners) l({ kind: 'message', message });
  }
  opens(): string[] {
    return this.sent.filter((m) => m.type === 'open').map((m) => (m as { main: string }).main);
  }
}

const build: BuildSettings = { shellEscape: 'off', nativePrograms: false } as unknown as BuildSettings;
const doc = (main: string, more: Partial<DocumentKey> = {}): DocumentKey => ({ root: '/p', main, engine: 'pdflatex', build, ...more });

function setup() {
  const links = new Map<number, FakeLink>();
  const delivered: SessionMessage[] = [];
  const calls: string[] = [];
  const shown: number[] = [];
  const buffers = new Map<string, { version: number; text: Uint8Array }>();
  let top: number | null = null;
  const host: SessionsHost = {
    link: (slot) => {
      let l = links.get(slot);
      if (!l) links.set(slot, (l = new FakeLink(slot)));
      return l as unknown as SessionLink;
    },
    connect: (slot) => calls.push(`connect ${slot}`),
    disconnect: (slot) => calls.push(`disconnect ${slot}`),
    deliver: (m) => delivered.push(m),
    buffers: () => [...buffers].filter(([, b]) => b.version > 0).map(([file, b]) => ({ file, ...b })),
    buffer: (file) => buffers.get(file) ?? null,
    view: () => ({ type: 'view', pages: { first: 0, last: 0 }, cursor: null, follow: true }),
    changed: () => calls.push('changed'),
    switched: () => calls.push('switched'),
    shown: (slot) => shown.push(slot),
    restarted: () => calls.push('restarted'),
    top: () => top,
    goTo: (p) => calls.push(`goTo ${p}`),
  };
  const sessions = new DocumentSessions(host);
  return { sessions, links, delivered, calls, shown, buffers, setTop: (t: number | null) => (top = t) };
}

/** A document typeset to one settled page at `epoch`. */
function typeset(l: FakeLink, epoch: number, pages = 1): void {
  l.emit({ type: 'invalidated', epoch, from: 0 });
  for (let i = 0; i < pages; i++) l.emit(page(i, epoch));
  l.emit({ type: 'status', phase: 'settled', epoch, current: pages, total: pages });
}

const edit = (file: string, version: number): FileChange => ({ file, version, edits: [{ from: 0, to: 0, insert: new Uint8Array([65]) }] });

describe('DocumentSessions', () => {
  it('keeps each document’s session; going back replays it above every epoch shown, with no new session', () => {
    const { sessions, links, delivered, calls, setTop } = setup();
    sessions.show(doc('a.tex'));
    expect(calls).toEqual(['connect 0']);
    const a = links.get(0)!;
    a.port();
    expect(a.opens()).toEqual(['a.tex']);
    typeset(a, 0);
    typeset(a, 1);
    expect(delivered.at(-1)).toMatchObject({ type: 'status', epoch: 1 });

    setTop(0);
    sessions.show(doc('b.tex'));
    expect(calls.slice(1)).toEqual(['connect 1', 'switched']);
    // the panes are cleared at a new epoch
    expect(delivered.at(-3)).toEqual({ type: 'invalidated', epoch: 2, from: 0, total: 0 });
    const b = links.get(1)!;
    b.port();
    expect(b.opens()).toEqual(['b.tex']);
    typeset(b, 0);
    // shown above the clearing
    expect(delivered.at(-1)).toMatchObject({ type: 'status', epoch: 3 });
    // a hidden session's messages are kept, not shown
    const n = delivered.length;
    a.emit({ type: 'status', phase: 'settled', epoch: 1, current: 1, total: 1 });
    expect(delivered.length).toBe(n);

    calls.length = 0;
    sessions.show(doc('a.tex'));
    expect(calls).toEqual(['switched', 'goTo 0']);
    expect(a.opens()).toEqual(['a.tex']);
    const replay = delivered.slice(n);
    const epochs = replay.filter((m) => 'epoch' in m).map((m) => (m as { epoch: number }).epoch);
    expect(Math.min(...epochs)).toBeGreaterThan(3);
    expect(replay.filter((m) => m.type === 'page')).toHaveLength(1);
    expect(sessions.documents).toEqual(['a.tex', 'b.tex']);
  });

  it('forgets the hidden sessions of documents that are gone (renamed, trashed), never the shown one', () => {
    const { sessions, links, calls } = setup();
    sessions.show(doc('old.tex'));
    links.get(0)!.port();
    sessions.show(doc('new.tex'));
    links.get(1)!.port();
    sessions.show(doc('other.tex'));
    calls.length = 0;
    sessions.forget((m) => m === 'old.tex' || m === 'other.tex');
    expect(calls).toEqual(['disconnect 0']);
    expect(links.get(0)!.closed).toBe(1);
    expect(sessions.documents).toEqual(['other.tex', 'new.tex']);
  });

  it('gives a hidden session the edits made meanwhile when its document is shown again', () => {
    const { sessions, links, buffers } = setup();
    sessions.show(doc('a.tex'));
    const a = links.get(0)!;
    a.port();
    sessions.show(doc('b.tex'));
    const b = links.get(1)!;
    b.port();
    sessions.send({ type: 'files', changes: [edit('shared.tex', 1)] });
    sessions.send({ type: 'files', changes: [edit('shared.tex', 2)] });
    sessions.send({ type: 'files', changes: [{ file: 'other.tex', version: 4, text: new Uint8Array([66]) }] });
    expect(b.sent.filter((m) => m.type === 'files')).toHaveLength(3);
    expect(a.sent.filter((m) => m.type === 'files')).toHaveLength(0);
    buffers.set('shared.tex', { version: 2, text: new Uint8Array([67, 68]) });
    sessions.show(doc('a.tex'));
    const files = a.sent.filter((m) => m.type === 'files');
    expect(files).toHaveLength(1);
    expect(files[0]).toEqual({
      type: 'files',
      changes: [
        { file: 'shared.tex', version: 2, text: new Uint8Array([67, 68]) },
        { file: 'other.tex', version: 4, text: new Uint8Array([66]) },
      ],
    });
    // and nothing twice
    sessions.show(doc('b.tex'));
    sessions.show(doc('a.tex'));
    expect(a.sent.filter((m) => m.type === 'files')).toHaveLength(1);
  });

  it('tells a hidden session of files changed on disk (`disk`) when shown, after its edits, once', () => {
    const { sessions, links } = setup();
    sessions.show(doc('a.tex'));
    const a = links.get(0)!;
    a.port();
    sessions.show(doc('b.tex'));
    const b = links.get(1)!;
    b.port();
    sessions.send({ type: 'disk', files: ['refs.bib', 'fig.png'] });
    sessions.send({ type: 'files', changes: [{ file: 'shared.tex', version: 1, text: new Uint8Array([65]) }] });
    sessions.send({ type: 'disk', files: ['refs.bib', 'chapter.tex'] });
    expect(b.sent.filter((m) => m.type === 'disk')).toHaveLength(2);
    expect(a.sent.filter((m) => m.type === 'disk' || m.type === 'files')).toHaveLength(0);
    sessions.show(doc('a.tex'));
    const told = a.sent.filter((m) => m.type === 'disk' || m.type === 'files').map((m) => m.type);
    expect(told).toEqual(['files', 'disk']);
    expect(a.sent.find((m) => m.type === 'disk')).toEqual({ type: 'disk', files: ['refs.bib', 'fig.png', 'chapter.tex'] });
    sessions.show(doc('b.tex'));
    sessions.show(doc('a.tex'));
    expect(a.sent.filter((m) => m.type === 'disk')).toHaveLength(1);
    // a session opened afresh reads the disk as it is: nothing kept for it
    sessions.show(doc('b.tex'));
    sessions.send({ type: 'disk', files: ['late.tex'] });
    a.port('restart');
    sessions.show(doc('a.tex'));
    expect(a.sent.filter((m) => m.type === 'disk')).toHaveLength(1);
  });

  it(`keeps at most ${KEPT_DOCUMENTS}: the one shown least recently goes, and its slot is used again`, () => {
    const { sessions, links, calls } = setup();
    for (let i = 0; i < KEPT_DOCUMENTS; i++) {
      sessions.show(doc(`d${i}.tex`));
      links.get(i)!.port();
    }
    sessions.show(doc('d0.tex'));
    calls.length = 0;
    sessions.show(doc('new.tex'));
    // d1 was shown least recently
    expect(calls[0]).toBe('connect 1');
    expect(links.get(1)!.closed).toBe(1);
    links.get(1)!.port();
    expect(links.get(1)!.opens()).toEqual(['d1.tex', 'new.tex']);
    expect(sessions.documents).toHaveLength(KEPT_DOCUMENTS);
    expect(sessions.documents).not.toContain('d1.tex');
  });

  it('a new engine is a new session for that document; new build settings let the hidden ones go', () => {
    const { sessions, links, calls } = setup();
    sessions.show(doc('a.tex'));
    links.get(0)!.port();
    sessions.show(doc('b.tex'));
    links.get(1)!.port();
    calls.length = 0;
    sessions.show(doc('b.tex', { engine: 'lualatex' }));
    expect(calls).toEqual(['connect 1']);
    links.get(1)!.port();
    expect(links.get(1)!.sent.filter((m) => m.type === 'open').at(-1)).toMatchObject({ main: 'b.tex', engine: 'lualatex' });
    calls.length = 0;
    const other = { ...build, shellEscape: 'restricted' } as BuildSettings;
    sessions.show(doc('b.tex', { engine: 'lualatex', build: other }));
    expect(calls).toEqual(['disconnect 0', 'connect 1']);
    expect(sessions.documents).toEqual(['b.tex']);
  });

  it('the TeX installation changed (a MiKTeX package installed): the shown session opens again, with the edits; hidden ones go', () => {
    const { sessions, links, calls, buffers } = setup();
    sessions.show(doc('a.tex'));
    links.get(0)!.port();
    sessions.show(doc('b.tex'));
    const b = links.get(1)!;
    b.port();
    buffers.set('b.tex', { version: 3, text: new Uint8Array([66]) });
    calls.length = 0;
    sessions.reopen();
    expect(calls).toEqual(['disconnect 0', 'connect 1']);
    expect(sessions.documents).toEqual(['b.tex']);
    b.port();
    expect(b.opens()).toEqual(['b.tex', 'b.tex']);
    expect(b.sent.filter((m) => m.type === 'files').at(-1)).toMatchObject({ changes: [{ file: 'b.tex', version: 3 }] });
    // nothing shown: nothing to do
    const empty = setup();
    empty.sessions.reopen();
    expect(empty.calls).toEqual([]);
  });

  it('a core restart reopens the shown session at once and a hidden one when it is shown', () => {
    const { sessions, links, calls } = setup();
    sessions.show(doc('a.tex'));
    const a = links.get(0)!;
    a.port();
    sessions.show(doc('b.tex'));
    const b = links.get(1)!;
    b.port();
    sessions.lost(1);
    calls.length = 0;
    a.port('restart');
    b.port('restart');
    expect(calls).toEqual(['restarted']);
    expect(b.opens()).toEqual(['b.tex', 'b.tex']);
    expect(a.opens()).toEqual(['a.tex']);
    sessions.show(doc('a.tex'));
    expect(a.opens()).toEqual(['a.tex', 'a.tex']);
  });

  it('tells main which slot is shown; main may take a hidden session back, never the shown one', () => {
    const { sessions, links, calls, shown } = setup();
    sessions.show(doc('a.tex'));
    links.get(0)!.port();
    sessions.show(doc('b.tex'));
    links.get(1)!.port();
    sessions.show(doc('c.tex'));
    links.get(2)!.port();
    sessions.show(doc('a.tex'));
    expect(shown).toEqual([0, 1, 2, 0]);
    calls.length = 0;
    // the shown document's session stays; a slot with no session is nothing
    expect(sessions.release(0)).toBe(false);
    expect(sessions.release(7)).toBe(false);
    expect(calls).toEqual([]);
    // a hidden one goes, as one beyond the count does
    expect(sessions.release(1)).toBe(true);
    expect(calls).toEqual(['disconnect 1']);
    expect(links.get(1)!.closed).toBe(1);
    expect(sessions.documents).toEqual(['a.tex', 'c.tex']);
    expect(sessions.release(1)).toBe(false);
    // shown again: a new session, typeset from the start, on the free slot
    calls.length = 0;
    sessions.show(doc('b.tex'));
    expect(calls[0]).toBe('connect 1');
    expect(shown.at(-1)).toBe(1);
    links.get(1)!.port();
    expect(links.get(1)!.opens()).toEqual(['b.tex', 'b.tex']);
    expect(sessions.documents).toEqual(['b.tex', 'a.tex', 'c.tex']);
  });

  it('another project in the window: every session goes', () => {
    const { sessions, links, calls } = setup();
    sessions.show(doc('a.tex'));
    links.get(0)!.port();
    sessions.show(doc('b.tex'));
    calls.length = 0;
    sessions.show(doc('main.tex', { root: '/q' }));
    expect(calls.slice(0, 3)).toEqual(['disconnect 0', 'disconnect 1', 'connect 0']);
    expect(sessions.documents).toEqual(['main.tex']);
  });
});
