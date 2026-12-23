// A document in a subfolder is typeset from its own folder (session/paper-folder.ts): the names at
// the edge of the session, both ways, for every message of the protocol, and nothing at all for a
// document at the top of the opened folder.
import type { ClientMessage, SessionContext, SessionHost, SessionMessage } from '@texforge/protocol';
import { describe, expect, it } from 'vitest';
import { PaperSession, clientName, openInPaperFolder, paperFolder, searchEnv, sessionName, toClient, toSession } from '../../src/session/paper-folder.ts';

const TOP = '/work/papers';
const P = paperFolder(TOP, 'one/draft/main.tex')!;
const settings = { shellEscape: 'off' as const, bibliography: 'auto' as const, date: 'today' as const };
const enc = new TextEncoder();

describe('paperFolder', () => {
  it('is the main file’s folder', () => {
    expect(P).toMatchObject({ top: TOP, dir: 'one/draft', root: '/work/papers/one/draft' });
  });

  it('is nothing for a main file at the top, or for what is not a project on this computer', () => {
    expect(paperFolder(TOP, 'main.tex')).toBeNull();
    expect(paperFolder('project', 'a/main.tex')).toBeNull();
    expect(paperFolder(TOP, '../main.tex')).toBeNull();
    expect(paperFolder(TOP, '/elsewhere/main.tex')).toBeNull();
    expect(paperFolder(TOP, './main.tex')).toBeNull();
  });
});

describe('names', () => {
  it.each([
    ['one/draft/main.tex', 'main.tex'],
    ['one/draft/figures/a.png', 'figures/a.png'],
    ['one/refs.bib', '../refs.bib'],
    ['shared/refs.bib', '../../shared/refs.bib'],
    ['refs.bib', '../../refs.bib'],
    ['two/main.tex', '../../two/main.tex'],
  ])('%s is %s to the session, and back', (client, session) => {
    expect(sessionName(P, client)).toBe(session);
    expect(clientName(P, session)).toBe(client);
  });

  it('are made whole: a name with dots comes out as the file it is', () => {
    expect(clientName(P, './main.tex')).toBe('one/draft/main.tex');
    expect(clientName(P, '../draft/part.tex')).toBe('one/draft/part.tex');
    expect(clientName(P, '../../shared/../shared/refs.bib')).toBe('shared/refs.bib');
  });

  it('outside the opened folder stay as the client has them', () => {
    expect(clientName(P, '/usr/share/x.sty')).toBe('/usr/share/x.sty');
    expect(clientName(P, '../../../x.tex')).toBe('../x.tex');
    expect(sessionName(P, '/usr/share/x.sty')).toBe('/usr/share/x.sty');
    expect(sessionName(P, '../x.tex')).toBe('../../../x.tex');
  });

  it('by the full path inside the opened folder are the folder’s', () => {
    expect(clientName(P, '/work/papers/shared/refs.bib')).toBe('shared/refs.bib');
    expect(sessionName(P, '/work/papers/shared/refs.bib')).toBe('../../shared/refs.bib');
  });

  it('empty stays empty (a place with no line)', () => {
    expect(clientName(P, '')).toBe('');
    expect(sessionName(P, '')).toBe('');
  });
});

describe('open', () => {
  it('opens the paper’s folder with its file as the main one, and leave to read the opened folder', () => {
    const m = openInPaperFolder(P, { type: 'open', root: TOP, main: 'one/draft/main.tex', engine: 'pdflatex', settings: { ...settings, outside: ['/usr/share/bib'], indexStyle: 'house.ist' } });
    expect(m).toEqual({ type: 'open', root: '/work/papers/one/draft', main: 'main.tex', engine: 'pdflatex', settings: { ...settings, outside: ['/usr/share/bib', TOP], indexStyle: 'house.ist' } });
  });

  it('keeps “any file”, and adds the folder where nothing outside was allowed', () => {
    const open = (outside?: string[] | 'any') => openInPaperFolder(P, { type: 'open', root: TOP, main: 'one/draft/main.tex', engine: 'pdflatex', settings: { ...settings, ...(outside !== undefined ? { outside } : {}) } }).settings.outside;
    expect(open('any')).toBe('any');
    expect(open()).toEqual([TOP]);
    expect(open([])).toEqual([TOP]);
  });
});

describe('client to session', () => {
  it('changes: the paper’s own files by their names, the others as files changed on disk', () => {
    const change = (file: string, version: number) => ({ file, version, text: enc.encode(file) });
    const out = toSession(P, { type: 'files', changes: [change('one/draft/part.tex', 1), change('shared/refs.bib', 2), change('one/draft/main.tex', 3)] });
    expect(out).toEqual([
      { type: 'files', changes: [{ ...change('one/draft/part.tex', 1), file: 'part.tex' }, { ...change('one/draft/main.tex', 3), file: 'main.tex' }] },
      { type: 'disk', files: ['../../shared/refs.bib'] },
    ]);
    expect(toSession(P, { type: 'files', changes: [change('shared/refs.bib', 2)] })).toEqual([{ type: 'disk', files: ['../../shared/refs.bib'] }]);
  });

  it.each<[ClientMessage, ClientMessage]>([
    [{ type: 'disk', files: ['one/draft/a.tex', 'shared/refs.bib'] }, { type: 'disk', files: ['a.tex', '../../shared/refs.bib'] }],
    [{ type: 'view', pages: { first: 0, last: 1 }, cursor: { file: 'one/draft/part.tex', offset: 3 }, follow: true }, { type: 'view', pages: { first: 0, last: 1 }, cursor: { file: 'part.tex', offset: 3 }, follow: true }],
    [{ type: 'view', pages: null, cursor: null, follow: false }, { type: 'view', pages: null, cursor: null, follow: false }],
    [{ type: 'forward', file: 'shared/a.tex', offset: 9, id: 4 }, { type: 'forward', file: '../../shared/a.tex', offset: 9, id: 4 }],
  ])('%j', (from, to) => {
    expect(toSession(P, from)).toEqual([to]);
  });

  it.each<ClientMessage>([
    { type: 'settle' },
    { type: 'inverse', page: 0, x: 1, y: 2, id: 1 },
    { type: 'export', to: '/work/papers/out.pdf', engine: 'wasm', id: 2 },
    { type: 'resource', objects: [-1] },
    { type: 'clear-cache' },
    { type: 'definition', name: 'vect', id: 3 },
  ])('%j names no file: the same message', (m) => {
    expect(toSession(P, m)[0]).toBe(m);
  });
});

describe('session to client', () => {
  const box: [number, number, number, number] = [0, 0, 1, 1];
  const output = { kind: 'svg' as const, svg: enc.encode('<svg/>') };
  const records = new Float32Array(8);

  it.each<[SessionMessage, SessionMessage]>([
    [
      { type: 'page', index: 0, epoch: 1, label: '1', box, output, versions: { 'part.tex': 2, '../../shared/a.tex': 1 } },
      { type: 'page', index: 0, epoch: 1, label: '1', box, output, versions: { 'one/draft/part.tex': 2, 'shared/a.tex': 1 } },
    ],
    [
      { type: 'sync', index: 0, epoch: 1, records, files: ['main.tex', '../../shared/a.tex', '/usr/share/x.sty'] },
      { type: 'sync', index: 0, epoch: 1, records, files: ['one/draft/main.tex', 'shared/a.tex', '/usr/share/x.sty'] },
    ],
    [
      { type: 'diagnostics', epoch: 1, from: 0, items: [{ severity: 'error', kind: 'tex', message: 'm', file: 'part.tex', line: 2 }, { severity: 'warning', kind: 'file', message: 'o', needs: 'outside-file', path: '/usr/x' }, { severity: 'error', kind: 'tex', message: 't', treeFile: 'tex/latex/a.sty' }] },
      { type: 'diagnostics', epoch: 1, from: 0, items: [{ severity: 'error', kind: 'tex', message: 'm', file: 'one/draft/part.tex', line: 2 }, { severity: 'warning', kind: 'file', message: 'o', needs: 'outside-file', path: '/usr/x' }, { severity: 'error', kind: 'tex', message: 't', treeFile: 'tex/latex/a.sty' }] },
    ],
    [
      { type: 'structure', outline: [{ level: 1, title: 'A', page: 0, file: 'part.tex', line: 1 }, { level: 1, title: 'B', page: 1, elsewhere: { path: 'fonts/a.mf', line: 1, tree: true } }], labels: [{ key: 'k', text: '1', page: '1' }], citations: [{ key: 'c' }], inputs: ['main.tex', '../../shared/refs.bib'] },
      { type: 'structure', outline: [{ level: 1, title: 'A', page: 0, file: 'one/draft/part.tex', line: 1 }, { level: 1, title: 'B', page: 1, elsewhere: { path: 'fonts/a.mf', line: 1, tree: true } }], labels: [{ key: 'k', text: '1', page: '1' }], citations: [{ key: 'c' }], inputs: ['one/draft/main.tex', 'shared/refs.bib'] },
    ],
    [
      { type: 'inverse', id: 1, file: '../../shared/a.tex', line: 3, version: 0, elsewhere: { path: '/usr/x.mf', line: null, tree: false } },
      { type: 'inverse', id: 1, file: 'shared/a.tex', line: 3, version: 0, elsewhere: { path: '/usr/x.mf', line: null, tree: false } },
    ],
    [
      { type: 'export', id: 1, ok: true, path: '/work/papers/out.pdf', diagnostics: [{ severity: 'warning', kind: 'tex', message: 'w', file: 'main.tex' }] },
      { type: 'export', id: 1, ok: true, path: '/work/papers/out.pdf', diagnostics: [{ severity: 'warning', kind: 'tex', message: 'w', file: 'one/draft/main.tex' }] },
    ],
  ])('%j', (from, to) => {
    expect(toClient(P, from)).toEqual(to);
  });

  it.each<SessionMessage>([
    { type: 'resources', epoch: 1, objects: [] },
    { type: 'invalidated', epoch: 1, from: 0, total: 2 },
    { type: 'status', phase: 'settled', epoch: 1, current: 2, detail: 'File `part.tex\' not found' },
    { type: 'destinations', epoch: 1, names: { 'section.1': { page: 0, x: 1, y: 2 } } },
    { type: 'names', engine: 'pdftex', names: [], internal: [] },
    { type: 'forward', id: 1, hits: [{ page: 0, rect: [0, 0, 1, 1] }] },
    { type: 'definition', id: 1, name: 'vect', definition: null },
    { type: 'inverse', id: 2, file: '', line: 0, version: 0 },
  ])('%j names no file', (m) => {
    expect(toClient(P, m)).toEqual(m);
  });
});

describe('the search paths', () => {
  it('put the opened folder behind the paper’s own, before the trees', () => {
    expect(searchEnv(P)).toEqual({ TEXINPUTS: '.:/work/papers:', BIBINPUTS: '.:/work/papers:', BSTINPUTS: '.:/work/papers:', INDEXSTYLE: '.:/work/papers:' });
  });

  it('leave out a folder whose name kpathsea would read as more than a name', () => {
    for (const top of ['/work/a:b', '/work/$x', '/work/{a,b}']) expect(searchEnv(paperFolder(top, 'one/main.tex')!)).toEqual({});
  });
});

describe('PaperSession', () => {
  function run(main: string) {
    const got: ClientMessage[] = [];
    const sent: SessionMessage[] = [];
    let inner: SessionContext | null = null;
    let made = 0;
    let disposed = false;
    const session = new PaperSession({ emit: (m) => void sent.push(m), cacheDir: '/cache' }, (context): SessionHost & { diskChanged(files: readonly string[]): number } => {
      made++;
      inner = context;
      return {
        receive: (m) => void got.push(m),
        dispose: () => void (disposed = true),
        memory: () => ({ engine: 1, checkpoints: 2 }),
        diskChanged: (files) => {
          got.push({ type: 'disk', files: [...files] });
          return files.length;
        },
      };
    });
    const open: ClientMessage = { type: 'open', root: TOP, main, engine: 'pdflatex', settings };
    return { session, open, got, sent, emit: (m: SessionMessage) => inner!.emit(m), made: () => made, disposed: () => disposed };
  }

  it('changes nothing for a document at the top: the same objects, in and out', () => {
    const s = run('main.tex');
    const cursor: ClientMessage = { type: 'view', pages: null, cursor: { file: 'a/b.tex', offset: 0 }, follow: false };
    s.session.receive(s.open);
    s.session.receive(cursor);
    expect(s.got[0]).toBe(s.open);
    expect(s.got[1]).toBe(cursor);
    const page: SessionMessage = { type: 'sync', index: 0, epoch: 0, records: new Float32Array(0), files: ['a/b.tex'] };
    s.emit(page);
    expect(s.sent[0]).toBe(page);
    expect(s.session.diskChanged(['a/b.tex'])).toBe(1);
    expect(s.got[2]).toEqual({ type: 'disk', files: ['a/b.tex'] });
  });

  it('translates for a document in a subfolder, and keeps what came before the open', () => {
    const s = run('one/draft/main.tex');
    s.session.receive({ type: 'view', pages: null, cursor: { file: 'one/draft/main.tex', offset: 0 }, follow: false });
    expect(s.made()).toBe(0);
    s.session.receive(s.open);
    expect(s.got.map((m) => m.type)).toEqual(['open', 'view']);
    expect(s.got[0]).toMatchObject({ root: '/work/papers/one/draft', main: 'main.tex' });
    expect(s.got[1]).toMatchObject({ cursor: { file: 'main.tex' } });
    s.emit({ type: 'sync', index: 0, epoch: 0, records: new Float32Array(0), files: ['part.tex'] });
    expect(s.sent[0]).toMatchObject({ files: ['one/draft/part.tex'] });
    expect(s.session.diskChanged(['one/draft/part.tex', 'shared/a.tex'])).toBe(2);
    expect(s.got[2]).toEqual({ type: 'disk', files: ['part.tex', '../../shared/a.tex'] });
    expect(s.session.memory()).toEqual({ engine: 1, checkpoints: 2 });
    void s.session.dispose();
    expect(s.disposed()).toBe(true);
  });
});
