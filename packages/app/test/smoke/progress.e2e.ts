/**
 * The preview before its first page (docs/08 §4, "Before the first page"; renderer/
 * preview-progress.ts, preview/src/viewer/progress.ts), in the real application against the real
 * session, hidden window:
 *
 * - a first open with an empty data folder (the format really is built): a spinner whose words
 *   follow the session (the format's first use, how long, then typesetting), the seconds counted
 *   once the wait is long, the words in a polite live region, a still indicator with Reduce
 *   Motion; then the page, the panel gone in the frame the page is drawn (no white page between),
 *   and nothing more;
 * - a run that stops before any page: no spinner left, the failure instead, with its first error
 *   and Show Problems and Show Log; after a fix, the page.
 *
 *   npm run e2e:progress -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, sleep, waitUntil } from './harness.ts';

const GOOD = String.raw`\documentclass{article}
\begin{document}
\section{Opening}
A first open makes the format, then the page.
\end{document}
`;

const STOPS = String.raw`\documentclass{article}
\begin{document}
\input{chapter-one}
The rest of the paper.
\end{document}
`;

const FIXED = String.raw`\documentclass{article}
\begin{document}
The chapter is written here instead.
The rest of the paper.
\end{document}
`;

let tmp = '';
let userData = '';
let a: App | null = null;

/** What the panel showed, each change as it happened (a MutationObserver in the page). */
interface Seen {
  at: number;
  hidden: boolean;
  tone: string;
  title: string;
  note: string;
  elapsed: string;
  /** When it was hidden: whether the first page in view was drawn over all its visible part. */
  covered?: boolean | null;
}

/** Records every change of the panel and of its live region into `window.__progress`. */
async function watch(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __progress: { seen: unknown[]; live: string[] } };
    w.__progress = { seen: [], live: [] };
    const panel = document.querySelector<HTMLElement>('[data-testid="viewer-progress"]')!;
    const live = document.querySelector<HTMLElement>('[data-testid="viewer-progress-live"]')!;
    const text = (id: string): string => panel.querySelector(`[data-testid="${id}"]`)?.textContent ?? '';
    let last = '';
    const note = (): void => {
      const s = { at: Date.now(), hidden: panel.hidden, tone: panel.dataset['tone'] ?? '', title: text('viewer-progress-title'), note: text('viewer-progress-note'), elapsed: text('viewer-progress-elapsed') } as Record<string, unknown>;
      const key = JSON.stringify({ ...s, at: 0 });
      if (key === last) return;
      last = key;
      if (panel.hidden) {
        const viewer = (document.querySelector('[data-testid="viewer"]') as unknown as { texforgeViewer: { controller: { visibleRange(): { first: number } | null; visibleCoverage(i: number): { covered: boolean } | null } } }).texforgeViewer.controller;
        const vis = viewer.visibleRange();
        s['covered'] = vis ? (viewer.visibleCoverage(vis.first)?.covered ?? null) : null;
      }
      w.__progress.seen.push(s);
    };
    new MutationObserver(note).observe(panel, { attributes: true, childList: true, subtree: true, characterData: true });
    new MutationObserver(() => w.__progress.live.push(live.textContent ?? '')).observe(live, { childList: true, subtree: true, characterData: true });
    note();
  });
}

const seen = (page: Page): Promise<Seen[]> => page.evaluate(() => (window as unknown as { __progress: { seen: Seen[] } }).__progress.seen);
const liveTexts = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __progress: { live: string[] } }).__progress.live);
const panel = (page: Page) => page.getByTestId('viewer-progress');
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(new Function('el', 'x', `return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg);

/** A page of the document drawn on screen: the first page in view covered by its bitmaps. */
async function pageDrawn(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const viewer = (document.querySelector('[data-testid="viewer"]') as unknown as { texforgeViewer: { controller: { visibleRange(): { first: number } | null; visibleCoverage(i: number): { covered: boolean } | null } } }).texforgeViewer.controller;
    const vis = viewer.visibleRange();
    return vis !== null && viewer.visibleCoverage(vis.first)?.covered === true;
  });
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-progress-')));
  // an empty data folder: the first open builds the format, as a new user's does
  userData = path.join(tmp, 'user-data');
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('a first open with an empty data folder: the spinner says what is done, counts the seconds, and gives way to the page', async () => {
  const proj = path.join(tmp, 'first-open');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), GOOD);
  a = await App.launch({ userData, settings: { editor: { autosave: 'off' } } });
  const page = a.page;
  await watch(page);
  assert.equal(await page.evaluate(() => document.hidden), false, 'the hidden test window counts as seen (backgroundThrottling off)');
  // the live region is in the page before anything is said in it
  const live = page.getByTestId('viewer-progress-live');
  assert.equal(await live.getAttribute('role'), 'status');
  assert.equal(await live.getAttribute('aria-live'), 'polite');
  await a.path('open-folder', proj);
  const opened = Date.now();
  await a.clickMenu('open-folder');
  await waitUntil('the spinner', async () => (await panel(page).isVisible()) && (await panel(page).getAttribute('data-tone')) === 'busy', 20_000);
  // a turning ring; a still one with Reduce Motion
  const animation = (): Promise<string> => page.locator('.tfv-progress-indicator').evaluate((e) => getComputedStyle(e).animationName);
  assert.equal(await animation(), 'tfv-progress-turn');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await animation(), 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await waitUntil('the page', async () => (await panel(page).isHidden()) && (await pageDrawn(page)), 180_000);
  const doneAt = Date.now();
  await sleep(2000);
  const all = await seen(page);
  const shown = all.filter((s) => !s.hidden);
  const titles = [...new Set(shown.map((s) => s.title))];
  console.log(`  ${((doneAt - opened) / 1000).toFixed(1)} s to the page; titles: ${titles.join(' → ')}`);
  console.log(`  seconds shown: ${[...new Set(shown.map((s) => s.elapsed).filter(Boolean))].join(', ') || 'none'}`);
  assert.ok(titles.includes('Preparing LaTeX for its first use…'), `the format's first use is said: ${titles.join(' | ')}`);
  const format = shown.find((s) => s.title === 'Preparing LaTeX for its first use…')!;
  assert.match(format.note, /^About 5 seconds\. This happens once for each TeX installation; later opens start at once\.$/);
  assert.ok(titles.indexOf('Preparing LaTeX for its first use…') < titles.lastIndexOf('Typesetting…') || !titles.includes('Typesetting…'), 'in order');
  // the seconds, once the wait passed 5 s
  const firstShown = shown[0]!.at;
  const hiddenAt = all.filter((s) => s.hidden).at(-1)!.at;
  if (hiddenAt - firstShown > 6500) assert.ok(shown.some((s) => /^\d+ s$/.test(s.elapsed)), 'the seconds are counted');
  assert.ok(shown.every((s) => s.tone === 'busy'), 'busy all the way');
  // gone in the frame the page was drawn: no white page between
  const end = all.at(-1)!;
  assert.equal(end.hidden, true);
  assert.equal(end.covered, true, 'the page was drawn when the panel went');
  // nothing came back
  assert.equal(all.filter((s) => s.at > hiddenAt).length, 0);
  assert.equal(await panel(page).isHidden(), true);
  // VoiceOver heard the words, not the seconds
  const heard = await liveTexts(page);
  assert.ok(heard.some((t) => t.startsWith('Preparing LaTeX for its first use…')), `announced: ${heard.join(' | ')}`);
  assert.ok(heard.every((t) => !/\b\d+ s$/.test(t)), 'the seconds are not announced');
  assert.equal(await live.textContent(), '', 'nothing left in the live region');
  await a.close();
  a = null;
});

test('a run that stops before any page: the failure, its first error, Show Problems and Show Log; then a fix brings the page', async () => {
  const proj = path.join(tmp, 'stops');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), STOPS);
  // the format is made now (the first test): the run stops at once
  await a?.close();
  a = await App.launch({ userData, settings: { editor: { autosave: 'off' } } });
  const page = a.page;
  await watch(page);
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('the failure', async () => (await panel(page).isVisible()) && (await panel(page).getAttribute('data-tone')) === 'error', 120_000);
  await sleep(1500);
  const title = (await page.getByTestId('viewer-progress-title').textContent()) ?? '';
  const note = (await page.getByTestId('viewer-progress-note').textContent()) ?? '';
  console.log(`  failure: ${title} / ${note}`);
  // the session's words ("pdfTeX stopped: File `chapter-one.tex' not found"), and where
  assert.match(title, /stopped/i);
  assert.match(`${title} ${note}`, /chapter-one/);
  assert.match(note, /main\.tex, line 3/);
  assert.equal(await panel(page).getAttribute('data-tone'), 'error', 'no spinner came back');
  assert.equal(await page.locator('.tfv-progress-indicator').evaluate((e) => getComputedStyle(e).animationName), 'none');
  // Show Problems: the side bar's Problems tab
  await page.locator('[data-testid="viewer-progress-action"][data-action="problems"]').click();
  await waitUntil('Problems shown', async () => (await page.getByTestId('sidebar-tab-problems').getAttribute('aria-selected')) === 'true', 5000);
  // Show Log: the Log panel
  await page.locator('[data-testid="viewer-progress-action"][data-action="log"]').click();
  await waitUntil('the log', async () => page.getByTestId('log-panel').isVisible(), 5000);
  // VoiceOver heard the failure
  assert.ok((await liveTexts(page)).some((t) => t.startsWith(title)));
  // the fix: the page, the panel gone
  await page.getByTestId('editor-text').focus();
  await page.keyboard.press('Meta+a');
  await page.keyboard.insertText(FIXED);
  await waitUntil('the text', async () => (await probe(page, (ed) => ed.text())) === FIXED);
  await waitUntil('the page', async () => (await panel(page).isHidden()) && (await pageDrawn(page)), 60_000);
  const end = (await seen(page)).at(-1)!;
  assert.equal(end.covered, true, 'the page was drawn when the panel went');
  await sleep(1500);
  assert.equal(await panel(page).isHidden(), true);
  await a.close();
  a = null;
});
