// The window as it was left, per project (renderer/session-view.ts; main/project-tools/view-state.ts):
// what is kept and how it is checked, the tabs of files that are gone, and opening the tabs again.

import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { existingSessionView, sanitizeSessionView, SESSION_VIEW_LIMITS, VIEW_STATE_FILE, ViewStateStore } from '../src/main/project-tools/view-state.ts';
import { setLinkPolicy } from '../src/main/paths.ts';
import type { FileRead } from '../src/shared/api.ts';
import type { SessionView } from '../src/shared/project-tools-api.ts';
import { restoreView, SessionViewKeeper, type RestoreHost } from '../src/renderer/session-view.ts';

const tab = (file: string, line = 1, column = 0) => ({ file, anchor: { line, column }, head: { line, column } });

describe('the kept view: its shape and its checks', () => {
  it('keeps a whole view as it is', () => {
    const view: SessionView = {
      tabs: [
        { file: 'main.tex', anchor: { line: 3, column: 2 }, head: { line: 5, column: 0 }, top: { line: 1, offset: 4 } },
        { file: 'chapters/one.tex', anchor: { line: 10, column: 7 }, head: { line: 10, column: 7 } },
      ],
      active: 'chapters/one.tex',
      preview: { page: 2, x: -12.5, y: 300 },
      folders: ['chapters'],
    };
    expect(sanitizeSessionView(view)).toEqual(view);
    // through JSON, as the file has it
    expect(sanitizeSessionView(JSON.parse(JSON.stringify(view)))).toEqual(view);
  });

  it('drops what is not a view, a bad path or place, a repeated tab; `active` only among the tabs', () => {
    expect(sanitizeSessionView(null)).toBeNull();
    expect(sanitizeSessionView({ tabs: 'main.tex' })).toBeNull();
    expect(sanitizeSessionView([])).toBeNull();
    const v = sanitizeSessionView({
      tabs: [
        tab('main.tex'),
        tab('../outside.tex'),
        tab('/etc/passwd'),
        tab('a\\b.tex'),
        { file: 'bad-line.tex', anchor: { line: 0, column: 0 }, head: { line: 0, column: 0 } },
        { file: 'bad-column.tex', anchor: { line: 1, column: -1 }, head: { line: 1, column: 1.5 } },
        { file: 'no-head.tex' },
        tab('./main.tex', 9),
        { file: 'anchorless.tex', head: { line: 4, column: 1 }, top: { line: 2, offset: Number.NaN } },
        tab('sub/../x.tex'),
      ],
      active: 'gone.tex',
      preview: { page: -1, x: 0, y: 0 },
      folders: ['sub', '../up', 'sub', 3],
    });
    expect(v).toEqual({
      tabs: [tab('main.tex'), { file: 'anchorless.tex', anchor: { line: 4, column: 1 }, head: { line: 4, column: 1 } }, tab('x.tex')],
      active: null,
      folders: ['sub'],
    });
  });

  it('keeps the AI side bar’s APA 7th switch only while it is on', () => {
    expect(sanitizeSessionView({ tabs: [], active: null, ai: { style: 'apa7', other: 1 } })).toEqual({ tabs: [], active: null, ai: { style: 'apa7' } });
    for (const ai of [{ style: null }, { style: 'chicago' }, 'apa7', null, undefined]) {
      expect(sanitizeSessionView({ tabs: [], active: null, ai }), JSON.stringify(ai)).toEqual({ tabs: [], active: null });
    }
  });

  it('keeps at most so many tabs and folders', () => {
    const many = Array.from({ length: SESSION_VIEW_LIMITS.tabs + 10 }, (_, i) => tab(`f${i}.tex`));
    expect(sanitizeSessionView({ tabs: many, active: null })!.tabs).toHaveLength(SESSION_VIEW_LIMITS.tabs);
  });
});

describe('the store: beside the preview’s view in project-view.json', () => {
  let dir = '';
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tf-view-')));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('keeps the view per project, leaves the preview’s settings alone, and gives the preview’s place to the project tools', async () => {
    const store = new ViewStateStore(dir);
    store.set('/p/one', { project: { zoom: { mode: 'fit-page' }, horizontalLock: true } });
    const view: SessionView = { tabs: [tab('a.tex', 2, 1)], active: 'a.tex', preview: { page: 3, x: 0, y: 10 } };
    store.setSession('/p/one', view);
    expect(store.getSession('/p/one')).toEqual(view);
    expect(store.getSession('/p/two')).toBeNull();
    // the preview's own settings are kept, and its place goes with them, after them
    expect(store.get('/p/one')).toEqual({ project: { zoom: { mode: 'fit-page' }, horizontalLock: true }, place: { page: 3, x: 0, y: 10 } });
    // a later change of the preview's settings leaves the view
    store.set('/p/one', { project: { spread: 'book' } });
    expect(store.getSession('/p/one')).toEqual(view);
    // a view that is not one is not kept
    store.setSession('/p/one', { tabs: 7 });
    expect(store.getSession('/p/one')).toEqual(view);
    const raw = JSON.parse(await readFile(path.join(dir, VIEW_STATE_FILE), 'utf8')) as { projects: Record<string, { session?: unknown }> };
    expect(Object.values(raw.projects)[0]!.session).toEqual(view);
  });

  it('gives back a scale and a place across exactly as kept (a locked preview comes back to the pixel)', () => {
    const store = new ViewStateStore(dir);
    store.set('/p', { project: { zoom: { mode: 'scale', scale: 1.6317 }, horizontalLock: true } });
    store.setSession('/p', { tabs: [], active: null, preview: { page: 4, x: 80.27, y: 184.53 } });
    const again = new ViewStateStore(dir).get('/p');
    expect(again.project.zoom).toEqual({ mode: 'scale', scale: 1.6317 });
    expect(again.place).toEqual({ page: 4, x: 80.27, y: 184.53 });
  });

  it('checks what the file holds when it reads it', async () => {
    await writeFile(path.join(dir, VIEW_STATE_FILE), JSON.stringify({ version: 1, projects: { '/p': { session: { tabs: [tab('ok.tex'), tab('../no.tex')], active: '../no.tex' } } } }));
    expect(new ViewStateStore(dir).getSession('/p')).toEqual({ tabs: [tab('ok.tex')], active: null });
  });
});

describe('the tabs of files that are gone, or outside the project', () => {
  let root = '';
  let outside = '';
  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tf-proj-')));
    outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tf-out-')));
    await mkdir(path.join(root, 'sub'));
    await writeFile(path.join(root, 'main.tex'), 'x');
    await writeFile(path.join(root, 'sub', 'b.tex'), 'y');
    await writeFile(path.join(outside, 'far.tex'), 'z');
    await symlink(path.join(outside, 'far.tex'), path.join(root, 'far.tex'));
  });
  afterEach(async () => {
    setLinkPolicy('follow');
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it('drops a missing file’s tab, a folder that is gone, and the front tab with them', async () => {
    const view: SessionView = { tabs: [tab('main.tex'), tab('gone.tex'), tab('sub/b.tex'), tab('sub')], active: 'gone.tex', folders: ['sub', 'old'] };
    expect(await existingSessionView(root, view)).toEqual({ tabs: [tab('main.tex'), tab('sub/b.tex')], active: null, folders: ['sub'] });
    expect(await existingSessionView(root, null)).toBeNull();
    expect(await existingSessionView(root, { tabs: [], active: null, ai: { style: 'apa7' } })).toEqual({ tabs: [], active: null, ai: { style: 'apa7' } });
  });

  it('keeps a file reached through a link out of the project while links may be followed, not while projects are confined', async () => {
    const view: SessionView = { tabs: [tab('main.tex'), tab('far.tex')], active: 'far.tex' };
    expect((await existingSessionView(root, view))!.tabs.map((t) => t.file)).toEqual(['main.tex', 'far.tex']);
    setLinkPolicy('confine');
    expect(await existingSessionView(root, view)).toEqual({ tabs: [tab('main.tex')], active: null });
  });
});

describe('opening the tabs again', () => {
  function host(files: Record<string, string>) {
    const tabs: string[] = [];
    const log: string[] = [];
    let current = true;
    const h: RestoreHost = {
      read: async (file) => (file in files ? ({ path: file, text: files[file]!, format: {}, stamp: { mtimeMs: 0, size: 0 }, roundTrips: true } as unknown as FileRead) : null),
      tabs: () => tabs.slice(),
      open: (read) => {
        tabs.push(read.path);
        log.push(`open ${read.path}`);
      },
      setPlace: (file, place) => log.push(`place ${file} ${place.head.line}:${place.head.column}`),
      show: (file) => log.push(`show ${file}`),
      openFolders: (folders) => log.push(`folders ${folders.join(',')}`),
      current: () => current,
    };
    return { h, tabs, log, leave: () => (current = false) };
  }

  it('opens them in their order with their places and shows the one in front; a file that cannot be read is left out quietly', async () => {
    const { h, tabs, log } = host({ 'a.tex': 'a', 'c.tex': 'c', 'b.tex': 'b' });
    const view: SessionView = { tabs: [tab('c.tex', 4, 2), tab('gone.tex'), tab('a.tex', 1, 0), tab('b.tex', 9, 3)], active: 'a.tex', folders: ['sub'] };
    expect(await restoreView(view, h)).toBe(true);
    expect(tabs).toEqual(['c.tex', 'a.tex', 'b.tex']);
    expect(log).toEqual(['folders sub', 'open c.tex', 'place c.tex 4:2', 'open a.tex', 'place a.tex 1:0', 'open b.tex', 'place b.tex 9:3', 'show a.tex']);
  });

  it('shows the first tab when the one in front is gone; nothing when no tab can be opened, or the window moved on', async () => {
    let t = host({ 'a.tex': 'a', 'b.tex': 'b' });
    expect(await restoreView({ tabs: [tab('b.tex'), tab('a.tex')], active: null }, t.h)).toBe(true);
    expect(t.log.at(-1)).toBe('show b.tex');

    t = host({});
    expect(await restoreView({ tabs: [tab('gone.tex')], active: 'gone.tex' }, t.h)).toBe(false);
    expect(t.log).toEqual([]);
    expect(await restoreView(null, t.h)).toBe(false);

    t = host({ 'a.tex': 'a' });
    t.leave();
    expect(await restoreView({ tabs: [tab('a.tex')], active: 'a.tex' }, t.h)).toBe(false);
    expect(t.tabs).toEqual([]);
  });

  it('leaves a tab that is open already (the main file, opened first) where it is', async () => {
    const t = host({ 'main.tex': 'm', 'a.tex': 'a' });
    t.tabs.push('main.tex');
    expect(await restoreView({ tabs: [tab('a.tex'), tab('main.tex', 5)], active: 'main.tex' }, t.h)).toBe(true);
    expect(t.tabs).toEqual(['main.tex', 'a.tex']);
    expect(t.log).toEqual(['open a.tex', 'place a.tex 1:0', 'show main.tex']);
  });
});

describe('keeping the view', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('keeps it a moment after the last change, never the same twice, at once when asked, and nothing before it is put back', () => {
    let view: SessionView | null = null;
    const saved: SessionView[] = [];
    const k = new SessionViewKeeper({ current: () => (view ? { root: '/p', view } : null), save: async (_root, v) => void saved.push(v) }, 500);
    k.changed();
    vi.advanceTimersByTime(600);
    expect(saved).toEqual([]);
    view = { tabs: [tab('a.tex')], active: 'a.tex' };
    k.changed();
    vi.advanceTimersByTime(300);
    k.changed();
    vi.advanceTimersByTime(300);
    expect(saved).toHaveLength(0);
    vi.advanceTimersByTime(300);
    expect(saved).toHaveLength(1);
    k.changed();
    vi.advanceTimersByTime(600);
    expect(saved).toHaveLength(1);
    view = { tabs: [tab('a.tex', 2)], active: 'a.tex' };
    k.flush();
    expect(saved).toHaveLength(2);
    k.reset();
    k.flush();
    expect(saved).toHaveLength(3);
  });
});
