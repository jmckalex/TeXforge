/**
 * Opening a project again (help 11-projects, "Opening a project again"; docs/11 §5e), in the
 * real app, headless, launched three times on the same user data:
 *
 *   the tabs come back in their order with the one in front, each with its cursor, selection and
 *   the line at the top of its view; the preview at its page and place, at its zoom, locked
 *   across; the file list's open folders;
 *   a tab whose file was deleted while the project was closed is left out without a word;
 *   the pages the last session settled on are in the preview before the new session sends its
 *   first page, marked, stale, and replaced (the page count never drops), the mark gone after
 *   (with saved typesetting off, so that the new session typesets from the beginning);
 *   saved typesetting (help 11-projects, "Saved typesetting"): saved on quitting, read back when
 *   the project opens again, its pages live at once with no run, and a keystroke updates them.
 *
 *   npm run e2e:restore -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';

const PAGES = 6;
const para = (n: number): string =>
  `Paragraph ${n} of a made-up document about restoring a window. It has enough words to fill a few lines of a page, and nothing else of note.`;
const MAIN = `\\documentclass{article}
\\begin{document}
${Array.from({ length: PAGES - 2 }, (_, i) => `\\section{Part ${i + 1}}\n${para(i * 2)}\n\n${para(i * 2 + 1)}\n\\newpage`).join('\n')}
\\input{chapters/one}
\\newpage
\\input{chapters/two}
\\end{document}
`;
const ONE = `\\section{Chapter one}\n${para(100)}\n\n${para(101)}\n`;
const TWO = `\\section{Chapter two}\n${para(200)}\n`;
const NOTES = Array.from({ length: 160 }, (_, i) => `Note ${i + 1}: not typeset.`).join('\n') + '\n';

let tmp = '';
let proj = '';
let userData = '';
let a: App | null = null;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const viewer = <T>(p: Page, body: string, arg?: unknown): Promise<T> =>
  p.getByTestId('viewer').evaluate(compose(`const v = el.texforgeViewer; ${body}`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

interface Tab {
  file: string;
  selected: boolean;
}
const tabs = (p: Page): Promise<Tab[]> =>
  p.locator('[data-testid="editor-tab"]').evaluateAll((es) => es.map((e) => ({ file: (e as HTMLElement).dataset['file'] ?? '', selected: e.getAttribute('aria-selected') === 'true' })));
const active = async (p: Page): Promise<string | null> => (await tabs(p)).find((t) => t.selected)?.file ?? null;
const folderOpen = (p: Page, folder: string): Promise<string | null> => p.locator(`[data-testid="folder-entry"][data-path="${folder}"]`).getAttribute('aria-expanded');
type Place = { page: number; x: number; y: number };
/** Where the preview is: the page at its top (from 0), and the view's top left on it in points. */
const place = (p: Page): Promise<Place | null> => viewer(p, 'const c = v.controller.place; return c && { page: c.index, x: c.x, y: c.y };');

async function launch(saved = true): Promise<App> {
  const app = await App.launch({
    userData,
    warmFormats: true,
    settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } }, ui: { theme: 'light' }, savedTypesetting: { enabled: saved } },
  });
  return app;
}

async function openProject(app: App): Promise<void> {
  await app.path('open-folder', proj);
  await app.clickMenu('open-folder');
}

/** The session's run settled with every page. */
async function settled(app: App, from = 0): Promise<void> {
  await waitUntil(
    'typeset and settled',
    async () => (await app.log(from)).some((r) => r.dir === 'in' && r.type === 'status' && (r.m as { phase?: string; total?: number }).phase === 'settled' && (r.m as { total?: number }).total === PAGES),
    240_000,
  );
}

async function openFile(app: App, rel: string): Promise<void> {
  await app.path('open-file', path.join(proj, rel));
  await app.clickMenu('open-file');
  await waitUntil(`${rel} shown`, async () => (await active(app.page)) === rel && (await probe(app.page, (ed) => ed.file()).catch(() => null)) === rel, 30_000);
}

const keptPages = async (): Promise<string[]> => (await readdir(path.join(userData, 'last-pages')).catch(() => [] as string[])).filter((n) => n.endsWith('.pages'));

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-restore-')));
  proj = path.join(tmp, 'proj');
  userData = path.join(tmp, 'user-data');
  await mkdir(path.join(proj, 'chapters'), { recursive: true });
  await mkdir(path.join(proj, 'figures'), { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'chapters', 'one.tex'), ONE);
  await writeFile(path.join(proj, 'chapters', 'two.tex'), TWO);
  await writeFile(path.join(proj, 'figures', 'plot.tex'), '% a figure, not typeset\n');
  await writeFile(path.join(proj, 'notes.tex'), NOTES);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

/** What the first launch left; what the second should find. */
let left: {
  tabs: Tab[];
  places: Array<{ file: string; anchor: unknown; head: unknown; top?: { line: number; offset: number } }>;
  place: Place;
} | null = null;

test('three tabs, their cursors, the preview’s place, zoom and lock, an open folder: closed and opened again, all are back', async () => {
  a = await launch();
  const p = a.page;
  await openProject(a);
  await waitUntil('main.tex in the editor', async () => (await probe(p, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
  await settled(a);

  // the cursor in main.tex; a selection in chapters/one.tex; notes.tex scrolled down, its cursor in view
  await probe(p, (ed) => ed.select(ed.pos(5, 4)));
  await openFile(a, 'chapters/one.tex');
  await probe(p, (ed) => ed.select(ed.pos(2, 10), ed.pos(2, 25)));
  await openFile(a, 'notes.tex');
  await probe(p, (ed) => ed.select(ed.pos(120, 3)));
  await waitUntil('notes.tex scrolled to its cursor', async () => ((await probe(p, (ed) => ed.places())).find((t) => t.file === 'notes.tex')?.top?.line ?? 0) > 60, 5_000);
  await p.locator('[data-testid="editor-tab"][data-file="chapters/one.tex"]').click();
  await waitUntil('chapters/one.tex in front', async () => (await probe(p, (ed) => ed.file())) === 'chapters/one.tex');

  // a folder of the file list opened
  await p.locator('[data-testid="folder-entry"][data-path="figures"]').click();
  await waitUntil('figures open', async () => (await folderOpen(p, 'figures')) === 'true');

  // the preview: actual size, locked across, down to page 4
  await a.clickMenu('zoom-actual');
  await waitUntil('actual size', async () => (await viewer<unknown>(p, 'return v.controller.zoomMode;')) === 1);
  await a.clickMenu('cmd:view.horizontal-lock');
  await waitUntil('locked', async () => viewer<boolean>(p, 'return v.controller.horizontalLock;'));
  await viewer(p, 'v.controller.goTo(3, 0, 150, false); return null;');
  await waitUntil('page 4 at the top', async () => (await place(p))?.page === 3, 10_000);

  // the last session's pages are kept soon after the run settled
  await waitUntil('pages kept', async () => (await keptPages()).length === 1, 30_000);

  left = { tabs: await tabs(p), places: await probe(p, (ed) => ed.places()), place: (await place(p))! };
  assert.deepEqual(left.tabs.map((t) => t.file), ['main.tex', 'chapters/one.tex', 'notes.tex']);
  assert.equal(left.place.page, 3);
  await a.close();
  a = null;

  a = await launch();
  const q = a.page;
  await openProject(a);
  await waitUntil('three tabs again', async () => (await tabs(q)).length === 3, 60_000);
  assert.deepEqual(await tabs(q), left.tabs, 'the same tabs, in their order, the same in front');
  await waitUntil('chapters/one.tex in the editor', async () => (await probe(q, (ed) => ed.file()).catch(() => null)) === 'chapters/one.tex', 30_000);
  const places = await probe(q, (ed) => ed.places());
  for (const was of left.places) {
    const now = places.find((t) => t.file === was.file);
    assert.ok(now, `${was.file} open`);
    assert.deepEqual([now.anchor, now.head], [was.anchor, was.head], `${was.file}: its cursor and selection`);
    if (was.file !== 'chapters/one.tex') assert.equal(now.top?.line, was.top?.line, `${was.file}: the line at the top of its view`);
  }
  assert.deepEqual(await probe(q, (ed) => ed.selection()), { anchor: await probe(q, (ed) => ed.pos(2, 10)), head: await probe(q, (ed) => ed.pos(2, 25)) }, 'the selection on screen');
  assert.equal(await folderOpen(q, 'figures'), 'true', 'the folder opened in the file list');
  assert.equal(await folderOpen(q, 'chapters'), 'true', 'the front tab’s folder');

  // the preview: at its zoom and lock, at its page and place once the pages are in
  await waitUntil('actual size again', async () => (await viewer<unknown>(q, 'return v.controller.zoomMode;')) === 1, 30_000);
  assert.equal(await viewer<boolean>(q, 'return v.controller.horizontalLock;'), true);
  await settled(a);
  await waitUntil('page 4 at the top again', async () => {
    const now = await place(q);
    return now !== null && now.page === left!.place.page && Math.abs(now.y - left!.place.y) < 2;
  }, 15_000);

  // notes.tex shown: its view where it was
  await q.locator('[data-testid="editor-tab"][data-file="notes.tex"]').click();
  await waitUntil('notes.tex in the editor', async () => (await probe(q, (ed) => ed.file())) === 'notes.tex');
  const notes = (await probe(q, (ed) => ed.places())).find((t) => t.file === 'notes.tex')!;
  const wasTop = left.places.find((t) => t.file === 'notes.tex')!.top!;
  assert.ok(Math.abs(notes.top!.line - wasTop.line) <= 1, `notes.tex's top line ${notes.top!.line}, was ${wasTop.line}`);
  await q.locator('[data-testid="editor-tab"][data-file="chapters/one.tex"]').click();
  await waitUntil('chapters/one.tex in front again', async () => (await probe(q, (ed) => ed.file())) === 'chapters/one.tex');
});

test('a tab whose file was deleted while the project was closed is left out without a word', async () => {
  assert.ok(a && left, 'the test before ran');
  await a.close();
  a = null;
  await rm(path.join(proj, 'notes.tex'));

  a = await launch();
  const p = a.page;
  await openProject(a);
  await waitUntil('the tabs again', async () => (await tabs(p)).length > 0 && (await probe(p, (ed) => ed.file()).catch(() => null)) !== null, 60_000);
  await settled(a);
  assert.deepEqual(await tabs(p), [
    { file: 'main.tex', selected: false },
    { file: 'chapters/one.tex', selected: true },
  ]);
  const notices = await p.locator('[data-testid="notice"]').allTextContents();
  assert.ok(!notices.some((t) => t.includes('notes')), `no notice of the missing file: ${JSON.stringify(notices)}`);
});

test('the last session’s pages are shown before the new session’s first page, marked and stale, then replaced', async () => {
  assert.ok(a, 'the test before ran');
  await waitUntil('pages kept', async () => (await keptPages()).length === 1, 30_000);
  await a.close();
  a = null;

  // saved typesetting off: the new session typesets from the beginning, and the last session's pages are what is read meanwhile
  a = await launch(false);
  const p = a.page;
  // the page count, sampled from before the project opens: it never drops below the document's
  await p.waitForSelector('[data-testid="viewer"]', { state: 'attached' });
  await viewer(p, `
    const samples = window.__restoreSamples = [];
    const tick = () => {
      const m = document.querySelector('[data-testid="last-session"]');
      samples.push({ at: Date.now(), count: v.controller.model.count, mark: !!m && !m.hidden });
      if (samples.length < 20000) setTimeout(tick, 5);
    };
    tick();
    return null;`);
  const from = await a.logLength();
  await openProject(a);

  // the mark, and the pages under it: all of them, stale
  const first = await p.waitForFunction(() => {
    const m = document.querySelector<HTMLElement>('[data-testid="last-session"]');
    if (!m || m.hidden) return null;
    const v = (document.querySelector('[data-testid="viewer"]') as unknown as { texforgeViewer: { controller: { model: { count: number; isStale(i: number): boolean; page(i: number): unknown } } } }).texforgeViewer.controller;
    const model = v.model;
    return { at: Number(m.dataset['at']), text: m.textContent, count: model.count, held: [...Array(model.count).keys()].filter((i) => model.page(i) !== undefined).length, stale: [...Array(model.count).keys()].filter((i) => model.isStale(i)).length };
  }, null, { timeout: 60_000, polling: 'raf' });
  const seen = (await first.jsonValue())!;
  assert.equal(seen.count, PAGES, 'every page of the last session');
  assert.equal(seen.held, PAGES);
  assert.equal(seen.stale, PAGES, 'shown as stale until replaced');
  assert.match(seen.text ?? '', /last session/);

  await settled(a, from);
  const log = await a.log(from);
  const firstPage = log.find((r) => r.dir === 'in' && r.type === 'page');
  assert.ok(firstPage, 'the new session sent pages');
  assert.ok(seen.at < firstPage.at, `shown at ${seen.at}, before the first new page at ${firstPage.at}`);
  const settledAt = log.find((r) => r.dir === 'in' && r.type === 'status' && (r.m as { phase?: string }).phase === 'settled')?.at ?? Number.NaN;
  console.log(`# the last session's ${PAGES} pages shown ${Math.round(firstPage.at - seen.at)} ms before the new session's first page, ${Math.round(settledAt - seen.at)} ms before it settled`);

  // replaced: none stale, the mark gone, and the count never dropped once they were shown
  await waitUntil('the mark gone', async () => (await p.getByTestId('last-session').getAttribute('hidden')) !== null, 15_000);
  await waitUntil('no page stale', async () => (await viewer<number>(p, 'const m = v.controller.model; return [...Array(m.count).keys()].filter((i) => m.isStale(i)).length;')) === 0, 15_000);
  const samples = await p.evaluate(() => (window as unknown as { __restoreSamples: Array<{ at: number; count: number; mark: boolean }> }).__restoreSamples.slice());
  const after = samples.filter((s) => s.at >= seen.at);
  assert.ok(after.length > 0);
  assert.equal(Math.min(...after.map((s) => s.count)), PAGES, 'the page count never dropped');
});

/** The saved typesetting's entries: folders with a manifest, in the data folder (userData on a Mac). */
const savedEntries = async (): Promise<string[]> => {
  const dir = path.join(userData, 'typeset-cache');
  const out: string[] = [];
  for (const n of await readdir(dir).catch(() => [] as string[])) if ((await readdir(path.join(dir, n)).catch(() => [] as string[])).includes('manifest.json')) out.push(n);
  return out;
};

test('saved typesetting: saved as the app quits, read back as the project opens, its pages live at once, and a keystroke updates them', async () => {
  assert.ok(a, 'the test before ran');
  await a.close();
  a = null;
  // a session with saved typesetting on, closed by quitting: saved as it closes
  a = await launch();
  await openProject(a);
  await settled(a);
  await a.close();
  a = null;
  assert.equal((await savedEntries()).length, 1, 'one document saved');

  a = await launch();
  const p = a.page;
  const from = await a.logLength();
  await openProject(a);
  await settled(a, from);
  const log = await a.log(from);
  const open = log.find((r) => r.dir === 'out' && r.type === 'open');
  const firstPage = log.find((r) => r.dir === 'in' && r.type === 'page');
  const settledAt = log.find((r) => r.dir === 'in' && r.type === 'status' && (r.m as { phase?: string }).phase === 'settled');
  assert.ok(open && firstPage && settledAt);
  // read back: no run, the pages and then settled; every page once
  const before = log.filter((r) => r.at <= settledAt.at);
  assert.deepEqual(before.filter((r) => r.dir === 'in' && r.type === 'status').map((r) => (r.m as { phase: string }).phase).filter((ph) => ph !== 'booting'), ['settled'], 'no typesetting before the pages');
  assert.equal(before.filter((r) => r.dir === 'in' && r.type === 'page').length, PAGES, 'each page once');
  console.log(`# read back: the first live page ${Math.round(firstPage.at - open.at)} ms after the open, settled ${Math.round(settledAt.at - open.at)} ms after it`);
  assert.equal(await p.getByTestId('status-phase').first().getAttribute('data-phase'), 'settled');
  await waitUntil('the mark gone', async () => (await p.getByTestId('last-session').getAttribute('hidden')) !== null, 15_000);

  // a keystroke at once: its page comes, and the run settles again with every page
  await waitUntil('chapters/one.tex in the editor', async () => (await probe(p, (ed) => ed.file()).catch(() => null)) === 'chapters/one.tex', 30_000);
  const k = await a.logLength();
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed) => ed.select(ed.pos(2, 0)));
  await p.keyboard.type('Typed after reopening. ');
  await waitUntil('the edited page', async () => (await a!.log(k)).some((r) => r.dir === 'in' && r.type === 'page'), 30_000);
  await settled(a, k);
  const typed = await a.log(k);
  const edit = typed.find((r) => r.dir === 'out' && r.type === 'files');
  const page = typed.find((r) => r.dir === 'in' && r.type === 'page');
  assert.ok(edit && page);
  console.log(`# a keystroke after reading back: its page ${Math.round(page.at - edit.at)} ms later`);
});
