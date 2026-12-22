/**
 * The preview as it was left, measured in pixels at the same window size (help 11-projects,
 * "Opening a project again"; docs/11 §5e), in the real app, headless:
 *
 *   a zoom between the steps (a pinch), the page wider than the pane, scrolled across and locked,
 *   down a few pages: after TeXforge starts again, the same zoom, the same horizontal and vertical
 *   scroll, and the horizontal position held while the new run's pages replace the last
 *   session's (saved typesetting off, so that they do);
 *   the same in a new window of the same TeXforge, after the project's window closed;
 *   Fit Page and Fit Width, each in a new window: the same zoom mode and vertical place.
 *
 *   npm run e2e:preview-restore -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import { App, sleep, waitUntil } from './harness.ts';

const PAGES = 6;
const para = (n: number): string =>
  `Paragraph ${n} of a made-up document about a preview put back as it was. It has enough words to fill a few lines of a page, and nothing else of note.`;
const MAIN = `\\documentclass{article}
\\begin{document}
${Array.from({ length: PAGES }, (_, i) => `\\section{Part ${i + 1}}\n${para(i * 2)}\n\n${para(i * 2 + 1)}`).join('\n\\newpage\n')}
\\end{document}
`;

let tmp = '';
let paper = '';
let other = '';
let userData = '';
let a: App | null = null;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const viewer = <T>(p: Page, body: string, arg?: unknown): Promise<T> =>
  p.getByTestId('viewer').evaluate(compose(`const v = el.texforgeViewer; ${body}`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

interface Seen {
  zoom: number;
  mode: number | string;
  lock: boolean;
  left: number;
  top: number;
  page: number;
  /** The pane's and the pages' widths, CSS pixels. */
  pane: number;
  content: number;
}
const seen = (p: Page): Promise<Seen> =>
  viewer(
    p,
    `const c = v.controller; const s = v.view.scroller; const pl = c.place;
     return { zoom: c.layout.zoom, mode: c.zoomMode, lock: c.horizontalLock, left: s.scrollLeft, top: s.scrollTop, page: pl ? pl.index : -1, pane: s.clientWidth, content: s.scrollWidth };`,
  );
const pages = (p: Page): Promise<{ count: number; held: number; stale: number }> =>
  viewer(p, 'const m = v.controller.model; const all = [...Array(m.count).keys()]; return { count: m.count, held: all.filter((i) => m.page(i) !== undefined).length, stale: all.filter((i) => m.isStale(i)).length };');

/** Every page in, none of them the last session's. */
async function allPages(p: Page, timeout = 240_000): Promise<void> {
  await waitUntil('every page typeset', async () => {
    const n = await pages(p).catch(() => null);
    return n !== null && n.count === PAGES && n.held === PAGES && n.stale === 0;
  }, timeout);
}

async function launch(): Promise<App> {
  return App.launch({
    userData,
    warmFormats: true,
    // saved typesetting off: the new session typesets from the beginning, and its pages replace the last session's
    settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } }, ui: { theme: 'light' }, savedTypesetting: { enabled: false } },
  });
}

/** Opens a folder from the first window: there, if it has no project, else in a new window (returned). */
async function open(app: App, folder: string, newWindow: boolean): Promise<Page> {
  await app.path('open-folder', folder);
  if (!newWindow) {
    await app.clickMenu('open-folder');
    return app.page;
  }
  const [w] = await Promise.all([app.app.waitForEvent('window'), app.clickMenu('open-folder')]);
  await w.getByTestId('app').waitFor({ state: 'attached' });
  const name = path.basename(folder);
  await waitUntil(`${name} open`, async () => (await w.title()).startsWith(name), 30_000);
  return w;
}

async function closeWindow(app: App, title: string): Promise<void> {
  const before = app.app.windows().length;
  await app.app.evaluate(({ BrowserWindow }, t) => BrowserWindow.getAllWindows().find((w) => w.getTitle().startsWith(t))?.close(), title);
  await waitUntil(`${title} closed`, () => app.app.windows().length < before, 15_000);
}

/** A zoom between the steps, as a pinch leaves it: a ctrl-wheel over the pane. */
async function pinch(p: Page, deltaY: number): Promise<void> {
  await viewer(
    p,
    `const s = v.view.scroller; const r = s.getBoundingClientRect();
     s.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: x, clientX: r.left + 100, clientY: r.top + 100, bubbles: true, cancelable: true }));
     return null;`,
    deltaY,
  );
}

/** Scrolls across to a fraction of the way, as the user would before locking. */
async function across(p: Page, fraction: number): Promise<number> {
  return viewer<number>(p, 'const s = v.view.scroller; s.scrollLeft = Math.round((s.scrollWidth - s.clientWidth) * x); return s.scrollLeft;', fraction);
}

/** A page wider than the pane, at a zoom no step gives, a page down, scrolled across. */
async function zoomInAcross(app: App, p: Page, title: string | undefined, page: number, fraction: number, wheel: number): Promise<Seen> {
  await app.clickMenu('zoom-actual', title);
  await waitUntil('actual size', async () => (await seen(p)).mode === 1);
  for (let i = 0; i < 8 && (await seen(p)).content < (await seen(p)).pane * 1.8; i++) {
    await app.clickMenu('zoom-in', title);
    await sleep(50);
  }
  await pinch(p, wheel);
  await waitUntil('a zoom between the steps', async () => {
    const z = (await seen(p)).zoom;
    return ![0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8].includes(z);
  });
  await viewer(p, `v.controller.goTo(${page}, 0, 230, false); return null;`);
  await waitUntil(`page ${page + 1} at the top`, async () => (await seen(p)).page === page, 10_000);
  await across(p, fraction);
  await sleep(200);
  return seen(p);
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-preview-restore-')));
  paper = path.join(tmp, 'paper');
  other = path.join(tmp, 'other');
  userData = path.join(tmp, 'user-data');
  await mkdir(paper, { recursive: true });
  await mkdir(other, { recursive: true });
  await writeFile(path.join(paper, 'main.tex'), MAIN);
  await writeFile(path.join(other, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nAnother made-up document.\n\\end{document}\n');
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

const near = (now: number, was: number, what: string, within = 1): void => assert.ok(Math.abs(now - was) <= within, `${what}: ${now}, was ${was}`);

function same(now: Seen, was: Seen, where: string): void {
  console.log(`# ${where}: was ${JSON.stringify(was)}`);
  console.log(`# ${where}: now ${JSON.stringify(now)}`);
  assert.equal(now.pane, was.pane, `${where}: the same pane width`);
  // a scale is kept to 1/10000
  if (typeof was.mode === 'number' && typeof now.mode === 'number') near(now.mode, was.mode, `${where}: the zoom`, 0.00005);
  else assert.equal(now.mode, was.mode, `${where}: the zoom mode`);
  near(now.zoom, was.zoom, `${where}: the zoom`, 0.00005);
  assert.equal(now.lock, was.lock, `${where}: the lock`);
  assert.equal(now.page, was.page, `${where}: the page at the top`);
  near(now.top, was.top, `${where}: the vertical scroll (px)`);
  near(now.left, was.left, `${where}: the horizontal scroll (px)`);
}

/** What the first launch left. */
let left: Seen | null = null;

test('zoomed between the steps, scrolled across and locked: after TeXforge starts again, the same picture, held while the new pages come', async () => {
  a = await launch();
  const p = a.page;
  await open(a, paper, false);
  await allPages(p);

  const was = await zoomInAcross(a, p, undefined, 2, 0.6, -9);
  assert.ok(was.content > was.pane * 1.5, `the page wider than the pane: ${was.content} > ${was.pane}`);
  assert.ok(was.left > 50, `scrolled across: ${was.left}`);
  await a.clickMenu('cmd:view.horizontal-lock');
  await waitUntil('locked', async () => (await seen(p)).lock);
  await sleep(300);
  left = await seen(p);
  near(left.left, was.left, 'the lock leaves the view where it was');
  await waitUntil('the pages kept', async () => {
    const { readdir } = await import('node:fs/promises');
    return (await readdir(path.join(userData, 'last-pages')).catch(() => [] as string[])).some((n) => n.endsWith('.pages'));
  }, 30_000);
  await a.close();
  a = null;

  a = await launch();
  const q = a.page;
  await q.waitForSelector('[data-testid="viewer"]', { state: 'attached' });
  // the horizontal scroll and the page count, sampled from before the project opens
  await viewer(q, `
    const s = v.view.scroller;
    const samples = window.__hpos = [];
    const tick = () => {
      const m = document.querySelector('[data-testid="last-session"]');
      samples.push({ at: Date.now(), left: s.scrollLeft, top: s.scrollTop, count: v.controller.model.count, mark: !!m && !m.hidden });
      if (samples.length < 40000) setTimeout(tick, 5);
    };
    tick();
    return null;`);
  await open(a, paper, false);
  await allPages(q);
  await waitUntil('the last session’s mark gone', async () => (await q.getByTestId('last-session').getAttribute('hidden')) !== null, 15_000);
  await sleep(500);
  same(await seen(q), left, 'started again');

  // From the moment the last session's pages were shown, across the new run's: never anywhere else.
  const samples = await q.evaluate(() => (window as unknown as { __hpos: Array<{ at: number; left: number; top: number; count: number; mark: boolean }> }).__hpos.slice());
  const shown = samples.findIndex((s) => s.mark && s.count === PAGES && Math.abs(s.left - left!.left) <= 1);
  const marked = samples.filter((s) => s.mark);
  console.log(`# ${samples.length} samples, ${marked.length} with the last session's pages; horizontal while marked: ${[...new Set(marked.map((s) => Math.round(s.left)))].join(', ')}`);
  assert.ok(shown >= 0, 'the last session’s pages shown at the horizontal position left');
  const later = samples.slice(shown).map((s) => s.left);
  assert.ok(later.every((l) => Math.abs(l - left!.left) <= 1), `held across the new run’s pages: ${[...new Set(later.map(Math.round))].join(', ')}`);
});

let w3: Page | null = null;

test('the same in a new window of the same TeXforge, after the project’s window closed', async () => {
  assert.ok(a && left, 'the test before ran');
  const p = a.page;
  // another zoom and place, still locked
  const was = await zoomInAcross(a, p, undefined, 4, 0.3, 7);
  assert.ok(was.lock, 'still locked');
  const other2 = await open(a, other, true);
  assert.ok(other2);
  await closeWindow(a, 'paper');
  a.page = other2;
  w3 = await open(a, paper, true);
  await allPages(w3, 120_000);
  await sleep(500);
  same(await seen(w3), was, 'a new window');
});

test('Fit Page and Fit Width, each in a new window: the same zoom mode and vertical place', async () => {
  assert.ok(a && w3, 'the test before ran');
  let w = w3;
  for (const [mode, item] of [['fit-page', 'zoom-fit-page'], ['fit-width', 'zoom-fit-width']] as const) {
    await a.clickMenu(item, 'paper');
    await waitUntil(mode, async () => (await seen(w)).mode === mode);
    await viewer(w, 'v.controller.goTo(3, 0, 300, false); return null;');
    await waitUntil('page 4 at the top', async () => (await seen(w)).page === 3, 10_000);
    await sleep(300);
    const was = await seen(w);
    await closeWindow(a, 'paper');
    w = await open(a, paper, true);
    await allPages(w, 120_000);
    await sleep(500);
    same(await seen(w), was, mode);
  }
});
