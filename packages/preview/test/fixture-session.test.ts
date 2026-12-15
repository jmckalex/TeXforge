/**
 * The fixture session follows the protocol's ordering rules (docs/03 §4), gives shared objects out
 * the way the engine's object store does, and its SyncTeX records, destinations and searches are
 * usable by the viewer.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { ClientMessage, Page, SessionMessage } from '@texforge/protocol';
import { pageGeometry } from '../src/viewer/geometry.ts';
import { pageLinks } from '../src/viewer/links.ts';
import { DocumentModel } from '../src/viewer/model.ts';
import { recordFor } from '../src/viewer/sync.ts';
import { buildFixtureDocs, FIXTURE_BUILD_DIR, FIXTURE_DOCS_DIR } from './fixture/build.ts';
import type { DestinationsMessage } from './fixture/destinations.ts';
import { createFixtureSession, type FixtureSession } from './fixture/fixture-session.ts';

type Any = SessionMessage | DestinationsMessage;

beforeAll(() => {
  buildFixtureDocs();
}, 300_000);

function start(cycle?: string[]): { session: FixtureSession; log: Any[]; send: (m: ClientMessage) => void; until: (pred: (m: Any) => boolean) => Promise<void> } {
  const log: Any[] = [];
  const waiters: Array<{ pred: (m: Any) => boolean; resolve: () => void }> = [];
  const session = createFixtureSession(
    {
      emit: (m) => {
        log.push(m);
        for (const w of [...waiters]) if (w.pred(m)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve();
        }
      },
      cacheDir: '',
    },
    { dir: FIXTURE_BUILD_DIR, editDelayMs: 5, pageMs: 0, bootMs: 0, ...(cycle ? { cycle } : {}) },
  );
  const until = (pred: (m: Any) => boolean): Promise<void> => new Promise((resolve) => waiters.push({ pred, resolve }));
  return { session, log, send: (m) => session.receive(m), until };
}

const openMsg: ClientMessage = { type: 'open', root: FIXTURE_DOCS_DIR, main: 'long.tex', engine: 'pdflatex', settings: { shellEscape: 'off', bibliography: 'none', date: 'today' } };
const settled = (m: Any): boolean => m.type === 'status' && m.phase === 'settled';

/** The ordering rules every run must keep. */
function checkOrder(log: Any[]): void {
  let epoch = -1;
  const given = new Map<number, number>(); // shared number → epoch given
  for (const m of log) {
    if ('epoch' in m) {
      if (m.type === 'page') expect(m.epoch).toBeGreaterThanOrEqual(epoch);
      if (m.type === 'invalidated') expect(m.epoch).toBeGreaterThan(epoch);
      epoch = Math.max(epoch, m.epoch);
    }
    if (m.type === 'resources') for (const o of m.objects) given.set(o.num, m.epoch);
    if (m.type === 'page' && m.output.kind === 'pdf-objects') {
      for (const n of m.output.needs) {
        expect(given.has(n), `page ${m.index} needs ${n} before it was given`).toBe(true);
        expect(given.get(n)!).toBeLessThanOrEqual(m.epoch);
      }
    }
  }
}

describe('the fixture session', () => {
  it('opens: booting, invalidated, typesetting, then resources before the pages that need them, sync after each page, destinations, settled', async () => {
    const { session, log, send, until } = start();
    send(openMsg);
    await until(settled);
    session.dispose();
    expect(log[0]).toMatchObject({ type: 'status', phase: 'booting', epoch: 0 });
    expect(log[1]).toMatchObject({ type: 'invalidated', epoch: 1, from: 0, total: 60 });
    expect(log[2]).toMatchObject({ type: 'status', phase: 'typesetting', epoch: 1 });
    const pages = log.filter((m): m is Page => m.type === 'page');
    expect(pages.map((p) => p.index)).toEqual([...Array(60).keys()]);
    expect(log.filter((m) => m.type === 'sync').length).toBe(60);
    checkOrder(log);
    const dests = log.find((m): m is DestinationsMessage => m.type === 'destinations')!;
    expect(Object.keys(dests.names)).toEqual(expect.arrayContaining(['section.1', 'section.2', 'equation.1']));
    expect(dests.names['section.2']!.page).toBe(3);
    // A page's objects are copies of their own (not views of the whole PDF).
    const own = pages[0]!.output.kind === 'pdf-objects' ? pages[0]!.output.own[0]! : null;
    expect(own!.bytes.buffer.byteLength).toBe(own!.bytes.byteLength);
  });

  it('an edit: new epoch, invalidated from the page that changed, that page first, the rest re-sent with unchanged content', async () => {
    const { session, log, send, until } = start();
    send(openMsg);
    await until(settled);
    const n = log.length;
    send({ type: 'files', changes: [{ file: 'long.tex', version: 1, edits: [{ from: 0, to: 0, insert: new TextEncoder().encode('%') }] }] });
    await until(settled);
    session.dispose();
    const run = log.slice(n);
    expect(run[0]).toMatchObject({ type: 'invalidated', epoch: 2, from: 3, total: 60 });
    const pages = run.filter((m): m is Page => m.type === 'page');
    expect(pages[0]!.index).toBe(3);
    expect(pages[0]!.versions['long.tex']).toBe(1);
    checkOrder(log);
    // The model sees one new content version (page 3), the rest are the same.
    const model = new DocumentModel();
    for (const m of log) if (m.type !== 'destinations') model.apply(m);
    for (const p of model.pages()) {
      if (p.index === 3) expect(p.version).toBe(61);
      else expect(p.version).toBeLessThanOrEqual(60);
    }
  });

  it('a rollback that moves fonts to other numbers: shared objects are given again at the new epoch', async () => {
    const { session, log, send, until } = start(['', '-grow']);
    send(openMsg);
    await until(settled);
    const n = log.length;
    send({ type: 'files', changes: [{ file: 'long.tex', version: 1, text: new TextEncoder().encode('% grow') }] });
    await until(settled);
    session.dispose();
    const run = log.slice(n);
    expect(run[0]).toMatchObject({ type: 'invalidated', epoch: 2, from: 0, total: 61 });
    const resent = run.filter((m) => m.type === 'resources').flatMap((m) => (m.type === 'resources' ? m.objects : []));
    expect(resent.length).toBeGreaterThan(20);
    checkOrder(log);
  });

  it('SyncTeX records put the lines of the source on the pages; forward and inverse search agree', async () => {
    const { session, log, send, until } = start();
    send({ type: 'view', pages: null, cursor: null, follow: true });
    send(openMsg);
    await until(settled);
    const sync = log.filter((m) => m.type === 'sync');
    const p3 = sync.find((m) => m.type === 'sync' && m.index === 3);
    expect(p3 && p3.type === 'sync' && p3.files).toEqual(['long.tex']);
    // The edited paragraph of section 2 is on page index 3 (line of "\lipsum[10][1-4] …").
    const text = (await import('node:fs')).readFileSync(`${FIXTURE_DOCS_DIR}/long.tex`, 'latin1');
    const line = text.split('\n').findIndex((l) => l.startsWith('\\lipsum[10][1-4]')) + 1;
    const rec = p3 && p3.type === 'sync' ? recordFor(p3, 'long.tex', line) : null;
    expect(rec).not.toBeNull();
    // forward: offset of that line
    const offset = Buffer.from(text.split('\n').slice(0, line - 1).join('\n') + '\n', 'latin1').length;
    send({ type: 'forward', file: 'long.tex', offset, id: 5 });
    const fwd = log.at(-1)!;
    expect(fwd).toMatchObject({ type: 'forward', id: 5 });
    const hit = fwd.type === 'forward' ? fwd.hits[0]! : null;
    expect(hit!.page).toBe(3);
    // inverse at the middle of the hit
    send({ type: 'inverse', page: 3, x: (hit!.rect[0] + hit!.rect[2]) / 2, y: (hit!.rect[1] + hit!.rect[3]) / 2, id: 6 });
    expect(log.at(-1)).toMatchObject({ type: 'inverse', id: 6, file: 'long.tex', line });
    // Following: after an edit with the cursor on that line, an unasked reply (id 0) comes with the page.
    send({ type: 'view', pages: { first: 3, last: 3 }, cursor: { file: 'long.tex', offset }, follow: true });
    const n = log.length;
    send({ type: 'files', changes: [{ file: 'long.tex', version: 1, edits: [{ from: offset, to: offset, insert: new TextEncoder().encode(' ') }] }] });
    await until(settled);
    session.dispose();
    const after = log.slice(n);
    const iPage = after.findIndex((m) => m.type === 'page' && m.index === 3);
    const iFwd = after.findIndex((m) => m.type === 'forward' && m.id === 0);
    expect(iFwd).toBeGreaterThan(iPage);
  });

  it('links on the fixture pages: internal ones name destinations the session sends, the external one is a URI', async () => {
    const { session, log, send, until } = start();
    send(openMsg);
    await until(settled);
    session.dispose();
    const dests = log.find((m): m is DestinationsMessage => m.type === 'destinations')!.names;
    const model = new DocumentModel();
    for (const m of log) if (m.type !== 'destinations') model.apply(m);
    const all = [...model.pages()].flatMap((p) => pageLinks(p.page, pageGeometry(p.page), (num) => model.store.resolve(num, p.epoch)).map((l) => ({ index: p.index, l })));
    const named = all.filter((x) => x.l.target.kind === 'named');
    expect(named.length).toBeGreaterThan(10);
    for (const x of named) if (x.l.target.kind === 'named') expect(dests[x.l.target.name], x.l.target.name).toBeDefined();
    const uri = all.find((x) => x.l.target.kind === 'uri');
    expect(uri?.l.target).toEqual({ kind: 'uri', uri: 'https://example.org/texforge' });
    // The table of contents links are on the first page, inside it.
    const toc = named.filter((x) => x.index === 0);
    expect(toc.length).toBeGreaterThan(5);
    for (const x of toc) {
      const [x0, y0, x1, y1] = x.l.rect;
      expect(x0).toBeGreaterThanOrEqual(0);
      expect(y0).toBeGreaterThanOrEqual(0);
      expect(x1).toBeLessThanOrEqual(595.3);
      expect(y1).toBeLessThanOrEqual(841.9);
    }
  });
});
