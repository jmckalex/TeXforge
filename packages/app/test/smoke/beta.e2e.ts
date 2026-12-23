/**
 * The first beta, in the real application against the real session (hidden window, no dialog
 * ever: prompt.ts's seams answer; no browser, no Finder: shell is stubbed in main). One named
 * step per item of the work package (handover/app-beta.md):
 *
 *   item 2  the preview's joins: click to source (also on a stale page), internal links,
 *           following the cursor, external links (asked in main, http/https/mailto only),
 *           provisional pages
 *   item 3  diagnostics in the editor and in Problems, mapped through later edits; the outline;
 *           the status bar in words, still while typing
 *   item 4  commands and menus
 *   item 5  not losing work: autosave, the close prompt, files changed on disk
 *   item 6  settings that apply at once (settings.json by hand, .texforge.toml by another program)
 *   item 7  the first minute: main file found or asked once and remembered; LuaLaTeX and no TeX
 *           explained
 *   gate 6  a project may run programs only when the user allowed it
 *
 * Where the session does not send a message yet (destinations, unasked forward replies, a
 * successful export, `needs: 'native-programs'`), the step waits a moment for the real one and
 * otherwise injects it through the recorder; it prints which (`[session]` / `[injected]`).
 *
 *   npm run build -w @texforge/app
 *   node --test --test-concurrency=1 --test-timeout=600000 packages/app/test/smoke/beta.e2e.ts
 */

import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, REPO, alive, sleep, waitUntil, type Recorded } from './harness.ts';

// ---------------------------------------------------------------- the project

const para = (n: number, word: string): string =>
  `Paragraph ${word} number ${n} sets a few lines of ordinary prose so that the page fills at a natural pace, with words of ` +
  `different lengths, a comma here and there, and enough of them that a paragraph runs over several lines of the page.`;

const MAIN = [
  '\\documentclass{article}',
  '\\usepackage{hyperref}',
  '\\begin{document}',
  '\\tableofcontents',
  '\\section{Introduction}\\label{sec:intro}',
  'The first words are Alphaword and Betaword. See Section~\\ref{sec:second}, the site \\url{https://example.com/texforge}',
  'and \\href{mailto:someone@example.com}{the author}.',
  '',
  ...Array.from({ length: 7 }, (_, i) => [para(i + 1, 'Intro'), '']).flat(),
  'A paragraph with the word Gammaword in it, for the stale-page test.',
  '',
  '\\input{chapter}',
  '\\section{Conclusion}',
  'The end.',
  '\\end{document}',
  '',
].join('\n');

const CHAPTER = [
  '\\section{Second}\\label{sec:second}',
  'The chapter begins with Deltaword.',
  '',
  ...Array.from({ length: 9 }, (_, i) => [para(i + 1, 'Chapter'), '']).flat(),
  'Short',
  'broken',
  'lines',
  'of a paragraph that Rewrap Paragraph joins.',
  '',
  'Back to Section~\\ref{sec:intro}.',
  '',
].join('\n');

let tmp = '';
let userData = '';
let beta = '';
let a: App;
const appsToClose: App[] = [];

type ProbeEl = HTMLElement & { texforgeEditor: EditorProbe };
type ViewerEl = HTMLElement & {
  texforgeViewer: {
    controller: {
      follow: boolean;
      layout: { zoom: number };
      visibleRange(): { first: number; last: number };
      locate(index: number, text: string): Promise<number | null>;
      textOf(i: number): Promise<Array<{ text: string }> | null>;
      goTo(i: number, x: number, y: number, smooth?: boolean): void;
    };
  };
};

// ---------------------------------------------------------------- helpers (any window)

// The function is composed here, in Node, and Playwright sends its source to the page, where
// it is evaluated over the DevTools protocol, which the page's CSP does not govern (a
// `new Function` in the page itself would be refused).
const compose = (body: string): ((...a: unknown[]) => unknown) => new Function('el', 'x', body) as (...a: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

const viewer = <T>(p: Page, fn: (v: ViewerEl['texforgeViewer'], arg: never) => T | Promise<T>, arg?: unknown): Promise<T> =>
  p.locator('body').evaluate(compose(`return (${fn.toString()})([...document.querySelectorAll('*')].find((e) => e.texforgeViewer).texforgeViewer, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

const logOf = (p: Page, from = 0): Promise<Recorded[]> => p.evaluate((f) => (window as unknown as { __tf: { log: Recorded[] } }).__tf.log.slice(f), from);
const logLen = (p: Page): Promise<number> => p.evaluate(() => (window as unknown as { __tf: { log: unknown[] } }).__tf.log.length);
const inject = (p: Page, m: Record<string, unknown>): Promise<void> => p.evaluate((msg) => (window as unknown as { __tf: { inject(m: unknown): void } }).__tf.inject(msg), m);
const attr = (p: Page, testId: string, name: string): Promise<string | null> => p.getByTestId(testId).first().getAttribute(name);
const text = (p: Page, testId: string): Promise<string> => p.getByTestId(testId).first().innerText();
const epochNow = async (p: Page): Promise<number> => Number(await attr(p, 'status-phase', 'data-epoch'));

async function settled(p: Page, what: string, afterEpoch = -1, timeout = 60_000): Promise<number> {
  let e = -1;
  await waitUntil(`${what}: settled`, async () => {
    e = await epochNow(p);
    return (await attr(p, 'status-phase', 'data-phase')) === 'settled' && e > afterEpoch;
  }, timeout);
  return e;
}

async function typeAt(p: Page, line: number, column: number, s: string, delay = 0): Promise<void> {
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, [l, c]: [number, number]) => ed.select(ed.pos(l, c)), [line, column]);
  await p.keyboard.type(s, { delay });
}

async function showFile(p: Page, file: string): Promise<void> {
  if (!(await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).isVisible())) await a.clickMenu('show-files');
  await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).click();
  await waitUntil(`${file} in the editor`, async () => (await probe(p, (ed) => ed.file())) === file);
}

/** The line number of the first line containing `needle` in the editor's text. */
const lineOf = (s: string, needle: string): number => s.split('\n').findIndex((l) => l.includes(needle)) + 1;

async function openInNewWindow(folder: string, prompt?: { purpose: string; button: number }): Promise<Page> {
  await a.path('open-folder', folder);
  if (prompt) await a.answer(prompt.purpose, prompt.button);
  const [w] = await Promise.all([a.app.waitForEvent('window'), a.clickMenu('open-folder')]);
  await w.getByTestId('app').waitFor({ state: 'attached' });
  const name = path.basename(await realpath(folder));
  await waitUntil(`${name} open`, async () => (await w.title()).startsWith(name));
  // A window that starts with its project gets no `project` event: its toolbar must be live all the
  // same (until 0.1.0-beta.4 every command that needs a project stayed disabled there).
  await waitUntil(`${name}: the toolbar is live`, async () => !(await w.getByTestId('tb-insert.bold').isDisabled()), 10_000);
  const dead = await w.locator('[data-testid^="tb-"]').evaluateAll((els) => els.filter((e) => (e as HTMLButtonElement).disabled).map((e) => (e as HTMLElement).dataset.testid));
  assert.deepEqual(dead, [], 'no toolbar control is disabled in a window that starts with its project');
  return w;
}

async function closeWindow(title: string): Promise<void> {
  await a.app.evaluate(({ BrowserWindow }, t) => BrowserWindow.getAllWindows().find((w) => w.getTitle().startsWith(t))?.close(), title);
  await waitUntil(`${title} closed`, async () => !(await a.app.evaluate(({ BrowserWindow }, t) => BrowserWindow.getAllWindows().some((w) => w.getTitle().startsWith(t)), title)));
}

const projectOf = (p: Page): Promise<{ main: string | null; mainSource: string; build: { nativePrograms?: boolean; shellEscape: string } }> =>
  p.evaluate(() => (window as unknown as { texforge: { project: { current(): Promise<never> } } }).texforge.project.current());

/** Waits up to `ms` for a session message of `type` (from log index `from`) that passes `ok`. */
async function sessionSends(p: Page, from: number, type: string, ok: (m: Record<string, unknown>) => boolean, ms: number): Promise<Record<string, unknown> | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = (await logOf(p, from)).find((r) => r.dir === 'in' && r.type === type && ok(r.m));
    if (hit) return hit.m;
    await sleep(100);
  }
  return null;
}

/** The window's background colour (the stylesheet's --bg), light and dark. */
const background = (p: Page): Promise<string> => p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
const DARK_BG = '#1e1f22';
const LIGHT_BG = '#f5f5f4';

const confirmed: Record<string, 'session' | 'injected'> = {};
function source(what: string, real: boolean): void {
  confirmed[what] = real ? 'session' : 'injected';
  console.log(`  [${confirmed[what]}] ${what}`);
}

// ---------------------------------------------------------------- set-up

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-beta-')));
  userData = path.join(tmp, 'user-data');
  beta = path.join(tmp, 'beta');
  await mkdir(beta);
  await writeFile(path.join(beta, 'main.tex'), MAIN);
  await writeFile(path.join(beta, 'chapter.tex'), CHAPTER);
  // A fresh user data: no format cache, so the first open prepares LaTeX (item 7).
  // Autosave off and hard wrap off to start with: the steps type at known lines (items 5 and 6
  // turn them on).
  a = await App.launch({ userData, settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } } });
  appsToClose.push(a);
});

after(async () => {
  for (const x of appsToClose) await x.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
  console.log(`joins: ${JSON.stringify(confirmed)}`);
});

// ---------------------------------------------------------------- item 7: the first minute

test('item 7 · first minute: the main file is found, LaTeX is prepared once and says so, pages appear', async () => {
  await a.path('open-folder', beta);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file())) === 'main.tex', 60_000);
  await settled(a.page, 'first open', -1, 120_000);
  const info = await projectOf(a.page);
  assert.equal(info.main, 'main.tex');
  assert.equal(info.mainSource, 'documentclass');
  const shown = (await a.shown()).map((s) => s.text);
  console.log(`  status shown: ${shown.join(' → ')}`);
  assert.ok(shown.some((t) => /^Preparing LaTeX for its first use/.test(t)), 'the format build is announced, not a silent wait');
  assert.equal(shown.at(-1), 'Up to date');
  assert.match(await text(a.page, 'status-pages'), /^\d+ pages$/);
  assert.equal(await attr(a.page, 'status-phase', 'data-tone'), 'idle');
});

// ---------------------------------------------------------------- item 3

test('item 3 · diagnostics: gutter and underline, in Problems, mapped through later edits, click goes there', async () => {
  const e0 = await epochNow(a.page);
  const before = await probe(a.page, (ed) => ed.text());
  const at = lineOf(before, 'Alphaword');
  await typeAt(a.page, at, 1, '\\badmacro ');
  await settled(a.page, 'error typed', e0);
  await waitUntil('the error marked in the editor', async () => (await probe(a.page, (ed) => ed.marked())).some((m) => m.line === at && m.severity === 'error'));
  await waitUntil('the error in Problems', async () => (await a.page.locator(`[data-testid="problem"][data-line="${at}"]`).count()) > 0);
  assert.ok((await a.page.locator('.cm-lint-marker-error').count()) > 0, 'gutter marker');
  assert.ok((await a.page.locator('.cm-lintRange-error').count()) > 0, 'underline');

  // Two lines added above: the marker and the Problems entry follow the text at once.
  await typeAt(a.page, 4, 1, '% one\n% two\n');
  const moved = at + 2;
  assert.ok((await probe(a.page, (ed) => ed.marked())).some((m) => m.line === moved), 'marker mapped through the edit');
  await waitUntil('Problems mapped through the edit', async () => (await a.page.locator(`[data-testid="problem"][data-line="${moved}"]`).count()) > 0, 5000);

  // Click in Problems: the cursor goes to the line.
  await probe(a.page, (ed) => ed.select(0));
  await a.clickMenu('show-problems');
  await a.page.locator(`[data-testid="problem"][data-line="${moved}"] button`).first().click();
  await waitUntil('cursor at the problem', async () => (await probe(a.page, (ed) => ed.line())) === moved);

  // Remove what was typed (the error and the two lines).
  const now = await probe(a.page, (ed) => ed.text());
  const fixed = now.replace('% one\n% two\n', '').replace('\\badmacro ', '');
  assert.equal(fixed, before);
  await probe(a.page, (ed, t: string) => {
    const s = ed.text();
    const i = s.indexOf(t);
    ed.select(i, i + t.length);
  }, '\\badmacro ');
  await a.page.keyboard.press('Backspace');
  await probe(a.page, (ed, t: string) => {
    const i = ed.text().indexOf(t);
    ed.select(i, i + t.length);
  }, '% one\n% two\n');
  await a.page.keyboard.press('Backspace');
  assert.equal(await probe(a.page, (ed) => ed.text()), before);
  await settled(a.page, 'error removed', e0);
  await waitUntil('Problems clear', async () => (await a.page.locator('[data-testid="problem"].error').count()) === 0);
});

test('item 3 · an error’s marker does not blink while typing elsewhere', async () => {
  // The rule of docs/08 §4: nothing may disappear and reappear within one
  // keystroke's round trip. An error stays marked, in the gutter and in Problems, at every frame
  // while text is typed above it and below it.
  const e0 = await epochNow(a.page);
  const before = await probe(a.page, (ed) => ed.text());
  const at = lineOf(before, 'Alphaword');
  await typeAt(a.page, at, 1, '\\badmacro ');
  await settled(a.page, 'error typed', e0);
  await waitUntil('the error marked in the editor', async () => (await probe(a.page, (ed) => ed.marked())).some((m) => m.line === at && m.severity === 'error'));
  await waitUntil('the error in Problems', async () => (await a.page.locator('[data-testid="problem"].error').count()) > 0);

  type Blink = { frames: number; noMarker: number; noProblem: number; stop: boolean };
  const start = (): Promise<void> =>
    a.page.getByTestId('editor-text').evaluate((el) => {
      const w = window as unknown as { __blink?: { frames: number; noMarker: number; noProblem: number; stop: boolean } };
      const b = (w.__blink = { frames: 0, noMarker: 0, noProblem: 0, stop: false });
      const ed = (el as unknown as { texforgeEditor: { marked(): Array<{ severity: string }> } }).texforgeEditor;
      const root = el.getRootNode() as Document | ShadowRoot;
      const tick = (): void => {
        if (b.stop) return;
        b.frames++;
        if (!ed.marked().some((m) => m.severity === 'error') || root.querySelectorAll('.cm-lint-marker-error').length === 0) b.noMarker++;
        if (document.querySelectorAll('[data-testid="problem"].error').length === 0) b.noProblem++;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  const stop = (): Promise<Blink> =>
    a.page.evaluate(() => {
      const b = (window as unknown as { __blink: { frames: number; noMarker: number; noProblem: number; stop: boolean } }).__blink;
      b.stop = true;
      return { ...b };
    });

  for (const [what, line] of [['above the error', 4], ['below the error', at + 2]] as const) {
    const e1 = await epochNow(a.page);
    await start();
    await typeAt(a.page, line, 1, 'Words typed while an error is marked. ', 60);
    await settled(a.page, `typed ${what}`, e1);
    await new Promise((r) => setTimeout(r, 300));
    const b = await stop();
    assert.ok(b.frames > 60, `sampled frames (${b.frames})`);
    assert.equal(b.noMarker, 0, `typing ${what}: the editor showed no error marker in ${b.noMarker} of ${b.frames} frames`);
    assert.equal(b.noProblem, 0, `typing ${what}: Problems showed no error in ${b.noProblem} of ${b.frames} frames`);
    // take the words out again
    await probe(a.page, (ed, t: string) => {
      const i = ed.text().indexOf(t);
      ed.select(i, i + t.length);
    }, 'Words typed while an error is marked. ');
    await a.page.keyboard.press('Backspace');
  }
  await probe(a.page, (ed, t: string) => {
    const i = ed.text().indexOf(t);
    ed.select(i, i + t.length);
  }, '\\badmacro ');
  await a.page.keyboard.press('Backspace');
  assert.equal(await probe(a.page, (ed) => ed.text()), before);
  await settled(a.page, 'error removed', e0);
  await waitUntil('Problems clear', async () => (await a.page.locator('[data-testid="problem"].error').count()) === 0);
});

test('item 3 · outline: from the session’s structure; a click goes to the heading; the current section follows the cursor', async () => {
  await a.clickMenu('show-outline');
  await waitUntil('outline entries', async () => (await a.page.getByTestId('outline-entry').count()) >= 3, 30_000);
  const titles = await a.page.getByTestId('outline-entry').allInnerTexts();
  const structure = (await logOf(a.page)).filter((r) => r.dir === 'in' && r.type === 'structure').at(-1)?.m as { outline: unknown[] } | undefined;
  console.log(`  outline: ${titles.join(' | ')}; from the session: ${JSON.stringify(structure?.outline)}`);
  const second = titles.findIndex((t) => /Second/.test(t));
  assert.ok(second >= 0);

  await a.page.getByTestId('outline-entry').nth(second).locator('button').click();
  await waitUntil('the heading revealed in the editor', async () => {
    const f = await probe(a.page, (ed) => ed.file());
    if (f !== 'chapter.tex') return false;
    const line = await probe(a.page, (ed) => ed.line());
    return lineOf(await probe(a.page, (ed) => ed.text()), '\\section{Second}') === line;
  }, 15_000);

  // The cursor in the chapter's body: Show Cursor in Preview asks the session, and the outline
  // marks the section of the page that holds it (the session gives headings no source line yet).
  const current = async (): Promise<number> => Number((await a.page.locator('[data-testid="outline-entry"].current').count()) ? await a.page.locator('[data-testid="outline-entry"].current').getAttribute('data-index') : -1);
  await probe(a.page, (ed) => ed.select(ed.pos(12, 3)));
  await a.clickMenu('forward-search');
  await waitUntil('current section: Second', async () => (await current()) === second, 10_000);
  // Moving the cursor is enough (no typing, no menu): the section follows it.
  await showFile(a.page, 'main.tex');
  await a.clickMenu('show-outline');
  const intro = titles.findIndex((t) => /Introduction/.test(t));
  const t = await probe(a.page, (ed) => ed.text());
  await probe(a.page, (ed, l: number) => ed.select(ed.pos(l, 3)), lineOf(t, 'Paragraph Intro number 2'));
  await waitUntil('current section: Introduction', async () => (await current()) === intro, 10_000);
});

test('item 3 · status bar: in words, and still while typing', async () => {
  await showFile(a.page, 'main.tex');
  const e0 = await epochNow(a.page);
  const n = (await a.shown()).length;
  const s = await probe(a.page, (ed) => ed.text());
  await typeAt(a.page, lineOf(s, 'Paragraph Intro number 3'), 1, 'Some words typed at a steady pace. ', 70);
  await settled(a.page, 'typing', e0);
  const during = (await a.shown()).slice(n).map((x) => x.text);
  console.log(`  shown while typing 35 keys: ${JSON.stringify(during)}`);
  assert.ok(!during.includes('Typesetting…'), 'quick typesetting never reaches the status bar');
  assert.equal(await text(a.page, 'status-phase'), 'Up to date');
  assert.match(await text(a.page, 'status-pages'), /^\d+ pages$/);
});

// ---------------------------------------------------------------- item 2

test('item 2 · click to source: a modifier-click reveals the line, also on a stale page', async () => {
  await viewer(a.page, (v) => v.controller.goTo(0, 0, 0, false));
  const id = await viewer(a.page, (v) => v.controller.locate(0, 'Betaword'));
  assert.ok(id !== null, 'Betaword found on page 1');
  await waitUntil('revealed', async () => {
    const t = await probe(a.page, (ed) => ed.text());
    return (await probe(a.page, (ed) => ed.file())) === 'main.tex' && (await probe(a.page, (ed) => ed.line())) === lineOf(t, 'Betaword');
  }, 10_000);

  // Three lines added at the top: the page is now stale (its text is the old one), and the
  // click must still land on the right line of the text as it is now.
  const e0 = await epochNow(a.page);
  await typeAt(a.page, 4, 1, '% a\n% b\n% c\n');
  const gammaPage = await viewer(a.page, async (v) => {
    for (let i = 0; i < 4; i++) if ((await v.controller.textOf(i))?.some((l) => l.text.includes('Gammaword'))) return i;
    return -1;
  });
  assert.ok(gammaPage >= 0);
  const state = await a.page.locator(`[data-testid="viewer-page"][data-index="${gammaPage}"]`).getAttribute('data-state');
  await viewer(a.page, (v, i: number) => v.controller.locate(i, 'Gammaword'), gammaPage);
  await waitUntil('revealed on the stale page', async () => {
    const t = await probe(a.page, (ed) => ed.text());
    return (await probe(a.page, (ed) => ed.line())) === lineOf(t, 'Gammaword');
  }, 10_000);
  console.log(`  page ${gammaPage + 1} was ${state} when clicked`);
  await settled(a.page, 'after the lines', e0);
  // take the three lines out again
  await probe(a.page, (ed, t: string) => {
    const i = ed.text().indexOf(t);
    ed.select(i, i + t.length);
  }, '% a\n% b\n% c\n');
  await a.page.keyboard.press('Backspace');
});

test('item 2 · internal links follow the session’s destinations', async () => {
  await viewer(a.page, (v) => v.controller.goTo(0, 0, 0, false));
  const from = await logLen(a.page);
  const real = await sessionSends(a.page, 0, 'destinations', (m) => Object.keys((m.names as object) ?? {}).length > 0, 1500);
  const outline = await a.page.getByTestId('outline-entry').allInnerTexts();
  const secondPage = Number(/p\. (\d+)/.exec(outline.find((t) => /Second/.test(t))!)![1]) - 1;
  if (!real) await inject(a.page, { type: 'destinations', epoch: await epochNow(a.page), names: { 'section.2': { page: secondPage, x: 72, y: 90 }, 'section.1': { page: 0, x: 72, y: 200 } } });
  source('destinations (internal links)', real !== null);
  void from;
  await waitUntil('the ToC link on page 1', () => a.page.evaluate(() => [...document.querySelectorAll('[data-testid=viewer-page][data-index="0"] .tfv-link')].some((e) => (e as HTMLElement).title === 'go to section.2')), 10_000).catch(async (err) => {
    console.log(`  links on page 1: ${JSON.stringify(await a.page.evaluate(() => [...document.querySelectorAll('.tfv-link')].map((e) => `${(e.closest('.tfv-page') as HTMLElement).dataset.index}:${(e as HTMLElement).title}`)))}`);
    throw err;
  });
  await a.page.evaluate(() => ([...document.querySelectorAll('[data-testid=viewer-page][data-index="0"] .tfv-link')].find((e) => (e as HTMLElement).title === 'go to section.2') as HTMLElement).click());
  await waitUntil('the link followed', async () => (await viewer(a.page, (v) => v.controller.visibleRange().first)) === secondPage, 5000);
  // Back and Forward: ⌘[ and ⌘] where the preview has the focus (a click on a link gives it), and the menu's items
  const first = (): Promise<number | undefined> => viewer(a.page, (v) => v.controller.visibleRange()?.first);
  await a.page.getByTestId('viewer-scroll').focus();
  await a.page.keyboard.press('Meta+BracketLeft');
  await waitUntil('⌘[ went back to page 1', async () => (await first()) === 0, 5000);
  await a.page.keyboard.press('Meta+BracketRight');
  await waitUntil('⌘] went forward to the section again', async () => (await first()) === secondPage, 5000);
  await a.clickMenu('go-back');
  await waitUntil('Go Back went back to page 1', async () => (await first()) === 0, 5000);
  await a.page.getByTestId('viewer-scroll').focus();
  await a.page.keyboard.press('Meta+BracketLeft');
  await sleep(300);
  assert.equal(await first(), 0, 'nothing further back');
  await a.clickMenu('go-forward');
  await waitUntil('Go Forward went to the section again', async () => (await first()) === secondPage, 5000);
});

test('item 2 · follow the cursor: an unasked forward reply moves the preview, with a brief highlight', async () => {
  assert.equal(await viewer(a.page, (v) => v.controller.follow), true, 'Follow is on by default');
  await viewer(a.page, (v) => v.controller.goTo(0, 0, 0, false));
  await showFile(a.page, 'chapter.tex');
  const from = await logLen(a.page);
  const e0 = await epochNow(a.page);
  await typeAt(a.page, 14, 1, 'x');
  const real = await sessionSends(a.page, from, 'forward', (m) => m.id === 0, 3000);
  if (!real) {
    const outline = await a.page.getByTestId('outline-entry').allInnerTexts();
    const page = Number(/p\. (\d+)/.exec(outline.find((t) => /Second/.test(t))!)![1]) - 1;
    await inject(a.page, { type: 'forward', id: 0, hits: [{ page, rect: [72, 300, 540, 312] }] });
  }
  source('forward id 0 (follow the cursor)', real !== null);
  await waitUntil('highlight shown', async () => (await a.page.getByTestId('viewer-mark-cursor').count()) > 0, 5000);
  const hitPage = Number(await a.page.getByTestId('viewer-mark-cursor').first().evaluate((e) => (e.closest('.tfv-page') as HTMLElement).dataset.index));
  const range = await viewer(a.page, (v) => v.controller.visibleRange());
  assert.ok(hitPage >= range.first && hitPage <= range.last, `the page with the cursor (${hitPage + 1}) is in view (${range.first + 1}–${range.last + 1})`);
  await waitUntil('highlight gone', async () => (await a.page.getByTestId('viewer-mark-cursor').count()) === 0, 5000);
  await settled(a.page, 'x typed', e0);
  await probe(a.page, (ed) => {
    const i = ed.pos(14, 1);
    ed.select(i, i + 1);
  });
  await a.page.keyboard.press('Backspace');
  // A move with no edit on the same line is followed too (the session takes the cursor's column:
  // the paragraph on line 14 is typeset in several lines).
  await sleep(400);
  const before = await logLen(a.page);
  await probe(a.page, (ed) => ed.select(ed.pos(14, 200)));
  await waitUntil('a forward request for a move on the same line', async () =>
    (await logOf(a.page, before)).some((r) => r.dir === 'out' && r.type === 'forward'), 3000);
});

test('item 2 · external links: main asks, then opens; only http, https and mailto', async () => {
  await viewer(a.page, (v) => v.controller.goTo(0, 0, 0, false));
  await waitUntil('the URL link', () => a.page.evaluate(() => [...document.querySelectorAll('.tfv-link')].some((e) => (e as HTMLElement).title.startsWith('https://'))), 10_000);
  await a.answer('link', 0);
  await a.page.evaluate(() => ([...document.querySelectorAll('.tfv-link')].find((e) => (e as HTMLElement).title.startsWith('https://')) as HTMLElement).click());
  await waitUntil('opened', async () => (await a.mainGlobal<string[]>('__opened')).includes('https://example.com/texforge'));
  const asked = (await a.prompts()).filter((p) => p.purpose === 'link');
  assert.equal(asked.length, 1);
  assert.match(asked[0]!.detail ?? '', /https:\/\/example\.com\/texforge/);
  assert.equal(await a.page.getByTestId('viewer-confirm').count(), 0, 'no second question in the page');
  // mailto, cancelled: nothing opened
  await a.answer('link', 2);
  await a.page.evaluate(() => ([...document.querySelectorAll('.tfv-link')].find((e) => (e as HTMLElement).title.startsWith('mailto:')) as HTMLElement | undefined)?.click());
  await waitUntil('asked about mailto', async () => (await a.prompts()).filter((p) => p.purpose === 'link').length === 2);
  assert.deepEqual(await a.mainGlobal<string[]>('__opened'), ['https://example.com/texforge']);
  // other schemes: refused without asking
  const refused = await a.page.evaluate(async () => {
    const api = (window as unknown as { texforge: { shell: { openExternal(u: string): Promise<string> } } }).texforge.shell;
    return Promise.all(['file:///etc/hosts', 'javascript:alert(1)', 'texforge://app/index.html', 'smb://x/y', 'vscode://file/etc'].map((u) => api.openExternal(u)));
  });
  assert.deepEqual(refused, ['refused', 'refused', 'refused', 'refused', 'refused']);
  assert.equal((await a.prompts()).filter((p) => p.purpose === 'link').length, 2);
  await a.answer('link', null);
});

test('item 2 · a provisional page is shown as not yet final', async () => {
  // page 1 as the session last sent it, again, marked provisional (and then not)
  const again = (provisional: boolean): Promise<boolean> =>
    a.page.evaluate((pr) => {
      const tf = (window as unknown as { __tf: { lastPage: Record<number, Record<string, unknown>>; inject(m: unknown): void } }).__tf;
      if (!tf.lastPage[0]) return false;
      tf.inject({ ...tf.lastPage[0], provisional: pr });
      return true;
    }, provisional);
  assert.ok(await again(true), 'a page 1 was recorded');
  await waitUntil('page 1 marked', async () => (await a.page.locator('[data-testid="viewer-page"][data-index="0"]').getAttribute('data-state')) === 'stale', 5000);
  await again(false);
  await waitUntil('page 1 final again', async () => (await a.page.locator('[data-testid="viewer-page"][data-index="0"]').getAttribute('data-state')) !== 'stale', 5000);
  source('Page.provisional', false);
});

test('item 2 · nothing is drawn beside a page, stale or not: the status bar says whether the document is up to date', async () => {
  // Reported: a coloured line at the page's edge flashed with every keystroke (2026-12-13), and
  // it still stood there while a document loaded (2026-12-15). It is gone altogether: a state
  // belongs in the status bar, so a page has no mark of its own. Every frame is sampled for an
  // element beside a page.
  type Probe = { frames: number; marked: number; beside: number; what: string; stop: boolean };
  const startProbe = (): Promise<void> =>
    a.page.evaluate(() => {
      const w = window as unknown as { __edgeProbe?: { frames: number; marked: number; beside: number; what: string; stop: boolean } };
      if (w.__edgeProbe) w.__edgeProbe.stop = true;
      const probe = (w.__edgeProbe = { frames: 0, marked: 0, beside: 0, what: '', stop: false });
      const mo = new MutationObserver((records) => {
        for (const r of records) if ((r.target as HTMLElement).dataset.state === 'stale' && r.oldValue !== 'stale') probe.marked++;
      });
      mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-state'], attributeOldValue: true });
      const tick = (): void => {
        if (probe.stop) return void mo.disconnect();
        probe.frames++;
        // anything of a page that can be seen outside the page's own box, and the old bar by its name
        let seen = document.querySelector('.tfv-stale') ? '.tfv-stale' : '';
        for (const page of document.querySelectorAll<HTMLElement>('[data-testid="viewer-page"]')) {
          const box = page.getBoundingClientRect();
          for (const c of page.querySelectorAll<HTMLElement>('*')) {
            const r = c.getBoundingClientRect();
            if (r.width === 0 || r.height === 0 || (r.left >= box.left - 1 && r.right <= box.right + 1)) continue;
            const cs = getComputedStyle(c);
            if (cs.display !== 'none' && cs.visibility === 'visible' && Number(cs.opacity) > 0.02) seen = seen || `${c.className} of page ${page.dataset.index}`;
          }
        }
        if (seen) {
          probe.beside++;
          probe.what = seen;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  const readProbe = (stop: boolean): Promise<Probe> =>
    a.page.evaluate((st) => {
      const probe = (window as unknown as { __edgeProbe: { frames: number; marked: number; beside: number; what: string; stop: boolean } }).__edgeProbe;
      if (st) probe.stop = true;
      return { ...probe };
    }, stop);

  // 1. Typing at a steady pace: pages go stale and come back with every key.
  const before = await settled(a.page, 'before typing');
  await startProbe();
  await showFile(a.page, 'main.tex');
  const s = await probe(a.page, (ed) => ed.text());
  await typeAt(a.page, lineOf(s, 'Paragraph Intro number 3'), 1, 'A sentence typed key by key for the edge. ', 60);
  await settled(a.page, 'after typing', before);
  await new Promise((r) => setTimeout(r, 300));
  const typing = await readProbe(true);
  assert.ok(typing.frames > 60, `the probe sampled frames (${typing.frames})`);
  assert.ok(typing.marked >= 20, `pages did go stale while typing (${typing.marked} times)`);
  assert.equal(typing.beside, 0, `something was drawn beside a page in ${typing.beside} of ${typing.frames} frames while typing: ${typing.what}`);

  // 2. A page that stays stale: page 1 as the session last sent it, marked provisional, for longer
  // than the old bar waited (1 s). Its state says stale; nothing stands beside it.
  const again = (provisional: boolean): Promise<boolean> =>
    a.page.evaluate((pr) => {
      const tf = (window as unknown as { __tf: { lastPage: Record<number, Record<string, unknown>>; inject(m: unknown): void } }).__tf;
      if (!tf.lastPage[0]) return false;
      tf.inject({ ...tf.lastPage[0], provisional: pr });
      return true;
    }, provisional);
  await a.page.getByTestId('viewer-scroll').evaluate((el) => el.scrollTo({ top: 0 }));
  const page1 = a.page.locator('[data-testid="viewer-page"][data-index="0"]');
  await page1.waitFor({ state: 'attached', timeout: 5000 });
  await startProbe();
  assert.ok(await again(true), 'a page 1 was recorded');
  await waitUntil('page 1 stale', async () => (await page1.getAttribute('data-state')) === 'stale', 5000);
  await new Promise((r) => setTimeout(r, 1800));
  assert.equal(await page1.getAttribute('data-state'), 'stale', 'page 1 stayed stale');
  const held = await readProbe(true);
  assert.ok(held.frames > 60, `the probe sampled frames (${held.frames})`);
  assert.equal(held.beside, 0, `something was drawn beside a page that stayed stale, in ${held.beside} of ${held.frames} frames: ${held.what}`);
  await again(false);
  await waitUntil('page 1 current again', async () => (await page1.getAttribute('data-state')) !== 'stale', 5000);
  source('no mark beside a page', true);
});

// ---------------------------------------------------------------- item 6: settings

test('item 6 · settings apply at once: settings.json by hand, .texforge.toml by another program; the project’s wrap wins', async () => {
  const file = path.join(userData, 'settings.json');
  const json = JSON.parse(await readFile(file, 'utf8'));
  json.editor = { ...json.editor, fontSize: 17, fontFamily: 'Menlo', keymap: 'emacs', wrap: { mode: 'fill', column: 60 } };
  json.ui = { ...json.ui, theme: 'dark' };
  await writeFile(file, JSON.stringify(json, null, 2));
  await waitUntil('editor settings applied', async () => {
    const c = await probe(a.page, (ed) => ed.config());
    return c.fontSize === 17 && c.fontFamily === 'Menlo' && c.keymap === 'emacs';
  }, 5000);
  assert.equal(await a.page.locator('.cm-content').first().evaluate((el) => getComputedStyle(el).fontSize), '17px');
  await waitUntil('user wrap in force', async () => (await text(a.page, 'status-wrap')) === 'hard wrap: 60', 5000);
  await waitUntil('dark', async () => (await a.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)) === 'dark' && (await background(a.page)) === DARK_BG, 5000);

  // .texforge.toml written by another program: the project's wrap mode wins, its column is the user's.
  await writeFile(path.join(beta, '.texforge.toml'), '[wrap]\nmode = "sentence"\n');
  await waitUntil('project wrap in force', async () => (await text(a.page, 'status-wrap')) === 'hard wrap: sentences', 5000);
  assert.equal((await probe(a.page, (ed) => ed.wrap())).mode, 'sentence');

  // back to ordinary settings for the steps after
  json.editor = { ...json.editor, fontSize: 13, fontFamily: '', keymap: 'default' };
  json.ui.theme = 'system';
  await writeFile(file, JSON.stringify(json, null, 2));
  await waitUntil('default keymap again', async () => (await probe(a.page, (ed) => ed.config())).keymap === 'default', 5000);
});

// ---------------------------------------------------------------- item 4: commands

test('item 4 · commands and menus', async () => {
  // shortcuts as a Mac user expects them
  const accel = async (id: string) => (await a.menuItem(id))?.accelerator;
  assert.equal(await accel('save'), 'CmdOrCtrl+S');
  assert.equal(await accel('open-folder'), 'CmdOrCtrl+O');
  assert.ok(await accel('export-pdf'));
  assert.ok(await accel('forward-search'));
  assert.ok(await accel('find-editor'));
  assert.ok(await a.app.evaluate(({ Menu }) => {
    const all = (items: Electron.MenuItem[]): Electron.MenuItem[] => items.flatMap((i) => [i, ...(i.submenu ? all(i.submenu.items) : [])]);
    return all(Menu.getApplicationMenu()!.items).some((i) => i.role === 'about' || i.label.startsWith('About'));
  }), 'About is in the menu');
  // Open Recent lists the project
  assert.equal((await a.menuItem('open-recent-0'))?.label, beta);

  // Open File…: a file of the project, in its window
  await a.path('open-file', path.join(beta, 'chapter.tex'));
  await a.clickMenu('open-file');
  await waitUntil('chapter.tex opened', async () => (await probe(a.page, (ed) => ed.file())) === 'chapter.tex');

  // Find in each pane
  await a.clickMenu('find-editor');
  await waitUntil('editor search panel', async () => (await a.page.locator('.cm-search').count()) > 0, 3000);
  await a.page.keyboard.press('Escape');
  await a.clickMenu('find-preview');
  await waitUntil('preview find bar', async () => (await a.page.getByTestId('viewer-findbar').isVisible().catch(() => false)), 3000);
  await a.page.keyboard.press('Escape');

  // Zoom
  const z0 = await viewer(a.page, (v) => v.controller.layout.zoom);
  await a.clickMenu('zoom-in');
  await waitUntil('zoomed in', async () => (await viewer(a.page, (v) => v.controller.layout.zoom)) > z0, 3000);
  await a.clickMenu('zoom-actual');
  await waitUntil('actual size', async () => Math.abs((await viewer(a.page, (v) => v.controller.layout.zoom)) - 1) < 1e-6, 3000);
  await a.clickMenu('zoom-out');
  await waitUntil('zoomed out', async () => (await viewer(a.page, (v) => v.controller.layout.zoom)) < 1, 3000);
  await a.clickMenu('zoom-fit-width');

  // Toggle follow
  await a.clickMenu('toggle-follow');
  assert.equal(await viewer(a.page, (v) => v.controller.follow), false);
  await a.clickMenu('toggle-follow');
  assert.equal(await viewer(a.page, (v) => v.controller.follow), true);

  // Forward search from the cursor: asked, answered, shown
  const from = await logLen(a.page);
  await probe(a.page, (ed) => ed.select(ed.pos(6, 5)));
  await a.clickMenu('forward-search');
  await waitUntil('forward answered', async () => {
    const l = await logOf(a.page, from);
    const asked = l.find((r) => r.dir === 'out' && r.type === 'forward');
    return !!asked && l.some((r) => r.dir === 'in' && r.type === 'forward' && r.m.id === asked.m.id);
  }, 5000);
  await waitUntil('highlight', async () => (await a.page.getByTestId('viewer-mark-cursor').count()) > 0, 3000);

  // Rewrap Paragraph (project wrap: sentence)
  const t0 = await probe(a.page, (ed) => ed.text());
  await probe(a.page, (ed, l: number) => ed.select(ed.pos(l, 2)), lineOf(t0, 'broken'));
  await a.clickMenu('rewrap-paragraph');
  const paragraph = (x: string): string[] => x.slice(x.indexOf('Short'), x.indexOf('joins.') + 6).split('\n');
  await waitUntil('rewrapped', async () => {
    const lines = paragraph(await probe(a.page, (ed) => ed.text()));
    // (sentence mode at column 60: one sentence, continued with a hanging indent where it is long)
    return lines.length < 4 && lines.map((l) => l.trim()).join(' ') === 'Short broken lines of a paragraph that Rewrap Paragraph joins.';
  }, 3000).catch(async (err) => {
    const t = await probe(a.page, (ed) => ed.text());
    console.log(`  rewrap: wrap ${JSON.stringify(await probe(a.page, (ed) => ed.wrap()))}, cursor line ${await probe(a.page, (ed) => ed.line())}, text ${JSON.stringify(t.slice(t.indexOf('Short') - 20, t.indexOf('Short') + 120))}`);
    throw err;
  });

  // Project → Wrap: the one key in .texforge.toml
  await a.clickMenu('wrap-soft');
  await waitUntil('soft wrap in the file', async () => /mode = "soft"/.test(await readFile(path.join(beta, '.texforge.toml'), 'utf8')), 3000);
  await waitUntil('soft wrap in force', async () => (await text(a.page, 'status-wrap')) === 'soft wrap', 3000);
  await waitUntil('menu shows it', async () => (await a.menuItem('wrap-soft'))?.checked === true, 3000);
  assert.equal((await a.menuItem('wrap-keep-breaks'))?.enabled, false, 'Keep Typed Line Breaks: hard wrap’s only');

  // Appearance: the window, and the editor's TeX colours with it (EditorView.darkTheme, editor/src/appearance.ts)
  const keywordColour = (): Promise<string | null> => a.page.locator('.cm-content').first().evaluate((el) => {
    const span = [...el.querySelectorAll('.cm-line span')].find((s) => /^\\(begin|end|section|subsection)$/.test(s.textContent ?? ''));
    return span ? getComputedStyle(span).color : null;
  });
  assert.equal(await keywordColour(), 'rgb(123, 48, 208)', 'a keyword in the light colours');
  await a.clickMenu('theme-dark');
  await waitUntil('dark', async () => (await background(a.page)) === DARK_BG, 3000);
  await waitUntil('the dark TeX colours', async () => (await keywordColour()) === 'rgb(196, 155, 255)', 3000);
  await a.clickMenu('theme-light');
  await waitUntil('light', async () => (await background(a.page)) === LIGHT_BG, 3000);
  await waitUntil('the light TeX colours again', async () => (await keywordColour()) === 'rgb(123, 48, 208)', 3000);
  assert.equal(await a.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), 'light');
  await a.clickMenu('theme-system');

  // Typeset from Scratch: the session is asked to forget what it gave and send it again
  const f2 = await logLen(a.page);
  await a.clickMenu('typeset-from-scratch');
  await waitUntil('clear-cache sent and resources again', async () => {
    const l = await logOf(a.page, f2);
    return l.some((r) => r.dir === 'out' && r.type === 'clear-cache') && l.some((r) => r.dir === 'in' && r.type === 'resources');
  }, 10_000);

  // Save and Save All (autosave is off)
  await showFile(a.page, 'main.tex');
  await typeAt(a.page, 6, 1, 'S1 ');
  await showFile(a.page, 'chapter.tex');
  await typeAt(a.page, 2, 1, 'S2 ');
  await a.clickMenu('save');
  await waitUntil('chapter saved', async () => (await readFile(path.join(beta, 'chapter.tex'), 'utf8')).includes('S2 '));
  assert.ok(!(await readFile(path.join(beta, 'main.tex'), 'utf8')).includes('S1 '), 'Save writes only the file shown');
  await a.clickMenu('save-all');
  await waitUntil('main saved', async () => (await readFile(path.join(beta, 'main.tex'), 'utf8')).includes('S1 '));
  assert.equal(await probe(a.page, (ed) => ed.dirty('main.tex')), false);

  // Export PDF: asked where, then the session is asked; its answer is shown.
  const pdf = path.join(tmp, 'exported.pdf');
  await a.path('export', pdf);
  const f3 = await logLen(a.page);
  await a.clickMenu('export-pdf');
  await waitUntil('export asked of the session', async () => (await logOf(a.page, f3)).some((r) => r.dir === 'out' && r.type === 'export' && r.m.to === pdf), 5000);
  const reply = await sessionSends(a.page, f3, 'export', () => true, 120_000);
  assert.ok(reply);
  if (reply.ok) {
    await waitUntil('result shown', async () => /Exported exported\.pdf/.test(await a.page.locator('[data-testid="notice"][data-id="export"]').innerText().catch(() => '')), 5000);
  } else {
    await waitUntil('failure shown', async () => /was not exported/.test(await a.page.locator('[data-testid="notice"][data-id="export"]').innerText().catch(() => '')), 5000);
    console.log(`  export: the session answered ok:false (${JSON.stringify(reply.diagnostics)})`);
  }
  source('export result', reply.ok === true);
  if (!reply.ok) {
    // The success path, with the session's reply injected (the request is held back).
    await a.hold(['export']);
    const f4 = await logLen(a.page);
    await a.clickMenu('export-pdf');
    let id = 0;
    await waitUntil('held export', async () => {
      const r = (await logOf(a.page, f4)).find((x) => x.dir === 'out' && x.type === 'export');
      id = Number(r?.m.id ?? 0);
      return id > 0;
    }, 5000);
    await inject(a.page, { type: 'export', id, ok: true, path: pdf, diagnostics: [] });
    await a.hold([]);
    await waitUntil('result shown', async () => /Exported exported\.pdf/.test(await a.page.locator('[data-testid="notice"][data-id="export"]').innerText().catch(() => '')), 5000);
  }
  await a.page.getByTestId('export-reveal').click();
  await waitUntil('revealed in Finder (stubbed)', async () => (await a.mainGlobal<string[]>('__revealed')).includes(pdf));
  // only a path the user chose to export to can be revealed
  assert.equal(await a.page.evaluate(() => (window as unknown as { texforge: { shell: { reveal(p: string): Promise<boolean> } } }).texforge.shell.reveal('/etc/hosts')), false);
});

// ---------------------------------------------------------------- item 5: not losing work

test('item 5 · autosave after a delay and on focus loss', async () => {
  await a.clickMenu('autosave-delay');
  await waitUntil('menu: after a delay', async () => (await a.menuItem('autosave-delay'))?.checked === true);
  await showFile(a.page, 'main.tex');
  await typeAt(a.page, 6, 1, 'A1 ');
  assert.equal(await probe(a.page, (ed) => ed.dirty()), true);
  await waitUntil('saved after the delay', async () => (await readFile(path.join(beta, 'main.tex'), 'utf8')).includes('A1 '), 5000);
  await waitUntil('clean', async () => !(await probe(a.page, (ed) => ed.dirty())));

  await a.clickMenu('autosave-focus');
  await waitUntil('menu: on focus loss', async () => (await a.menuItem('autosave-focus'))?.checked === true);
  await typeAt(a.page, 6, 1, 'A2 ');
  await sleep(1800);
  assert.ok(!(await readFile(path.join(beta, 'main.tex'), 'utf8')).includes('A2 '), 'not saved while the window has focus');
  await a.page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await waitUntil('saved on focus loss', async () => (await readFile(path.join(beta, 'main.tex'), 'utf8')).includes('A2 '), 5000);
  await a.clickMenu('autosave-off');
});

test('item 5 · a file changed on disk: reloaded if clean, offered if not; the session is told either way', async () => {
  await showFile(a.page, 'chapter.tex');
  const disk = path.join(beta, 'chapter.tex');
  // clean buffer: follows the disk
  const f0 = await logLen(a.page);
  const changed = (await readFile(disk, 'utf8')).replace('Deltaword', 'Deltaword (changed elsewhere)');
  await writeFile(disk, changed);
  await waitUntil('reloaded', async () => (await probe(a.page, (ed) => ed.text())) === changed, 5000);
  await waitUntil('session told', async () => (await logOf(a.page, f0)).some((r) => r.dir === 'out' && r.type === 'files' && (r.m.changes as Array<{ file: string }>).some((c) => c.file === 'chapter.tex')), 3000);
  assert.equal(await probe(a.page, (ed) => ed.dirty()), false);

  // modified buffer: offered; Load from Disk
  await typeAt(a.page, 2, 1, 'MINE ');
  const theirs = changed.replace('Back to Section', 'Back again to Section');
  const f1 = await logLen(a.page);
  await writeFile(disk, theirs);
  await waitUntil('offered', async () => (await a.page.locator('[data-testid="notice"][data-id="disk:chapter.tex"]').count()) === 1, 5000);
  assert.ok((await probe(a.page, (ed) => ed.text())).includes('MINE '), 'nothing replaced without asking');
  await a.page.getByTestId('disk-load').click();
  await waitUntil('loaded', async () => (await probe(a.page, (ed) => ed.text())) === theirs, 3000);
  await waitUntil('session told', async () => (await logOf(a.page, f1)).some((r) => r.dir === 'out' && r.type === 'files' && (r.m.changes as Array<{ file: string }>).some((c) => c.file === 'chapter.tex')), 3000);
  // one undo brings the user's text back
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('ControlOrMeta+z');
  await waitUntil('undo restores mine', async () => (await probe(a.page, (ed) => ed.text())).includes('MINE '), 3000);

  // modified buffer: Keep Mine, then saving writes it (no conflict left)
  const third = theirs.replace('Deltaword', 'Deltaword again');
  await writeFile(disk, third);
  await waitUntil('offered again', async () => (await a.page.locator('[data-testid="notice"][data-id="disk:chapter.tex"]').count()) === 1, 5000);
  const f2 = await logLen(a.page);
  await a.page.getByTestId('disk-keep').click();
  await waitUntil('session given the whole buffer', async () => (await logOf(a.page, f2)).some((r) => r.dir === 'out' && r.type === 'files' && (r.m.changes as Array<{ file: string; whole: boolean }>).some((c) => c.file === 'chapter.tex' && c.whole)), 3000);
  const mine = await probe(a.page, (ed) => ed.text());
  await a.clickMenu('save');
  await waitUntil('saved over', async () => (await readFile(disk, 'utf8')) === mine, 3000);
});

// ---------------------------------------------------------------- item 7 (more) and gate 6

test('item 7 · several documents: no question; the tab shown is typeset, a part leaves it, plain TeX gets pdfTeX; each kept, back at once; remembered', async () => {
  const two = path.join(tmp, 'two-docs');
  await mkdir(two);
  await writeFile(path.join(two, 'a.tex'), '\\documentclass{article}\\begin{document}Document A.\\end{document}\n');
  await writeFile(path.join(two, 'b.tex'), '\\documentclass{article}\\begin{document}Document B. \\input{part}\\end{document}\n');
  await writeFile(path.join(two, 'part.tex'), 'A part of B.\n');
  await writeFile(path.join(two, 'story.tex'), 'A plain story.\n\\bye\n');
  const asked = (await a.prompts()).length;
  const w = await openInNewWindow(two);
  const opens = async () => (await logOf(w)).filter((r) => r.dir === 'out' && r.type === 'open').map((r) => r.m as { main: string; engine: string });
  const typesets = async (main: string, engine = 'pdflatex'): Promise<void> => {
    await waitUntil(`${main} typeset`, async () => {
      const o = (await opens()).at(-1);
      return o?.main === main && o.engine === engine && (await attr(w, 'status-engine', 'data-document')) === main;
    }, 30_000);
    await settled(w, main);
    await waitUntil(`${main} marked in the files`, async () => (await w.locator(`[data-testid="file-entry"][data-path="${main}"] .badge`).count()) === 1, 5000);
  };
  await typesets('a.tex');
  assert.equal((await a.prompts()).length, asked, 'nothing asked');
  assert.deepEqual(await w.getByTestId('notice').allInnerTexts(), [], 'no notice about several documents');

  await showFile(w, 'b.tex');
  await typesets('b.tex');
  assert.equal((await projectOf(w)).main, 'b.tex', 'main follows the window');
  assert.equal((await projectOf(w)).mainSource, 'opened');

  // a part of a document: shown in its tab, the document stays
  const n = (await opens()).length;
  await showFile(w, 'part.tex');
  await sleep(1500);
  assert.equal((await opens()).length, n, 'a part does not change the document');
  assert.equal(await attr(w, 'status-engine', 'data-document'), 'b.tex');

  await showFile(w, 'story.tex');
  await typesets('story.tex', 'pdftex');
  assert.equal(await attr(w, 'status-engine', 'data-engine'), 'pdftex');

  // a new file, edited into a document of its own: typeset once it is one
  await writeFile(path.join(two, 'new.tex'), '');
  await waitUntil('new.tex listed', async () => (await w.locator('[data-testid="file-entry"][data-path="new.tex"]').count()) === 1, 10_000);
  await showFile(w, 'new.tex');
  await typeAt(w, 1, 1, '\\documentclass{article}\n\\begin{document}\nNew.\n\\end{document}');
  await typesets('new.tex');
  await a.clickMenu('save', 'two-docs');
  await waitUntil('new.tex saved', async () => (await readFile(path.join(two, 'new.tex'), 'utf8')).includes('New.'), 5000);

  // Back to a document shown before: its session was kept, so its pages are there at once,
  // with no new session (document-sessions.ts).
  const pageText = (i: number): Promise<string> => viewer(w, async (v, n: number) => ((await v.controller.textOf(n)) ?? []).map((l) => l.text).join(' '), i);
  const kept = (await opens()).length;
  let t0 = Date.now();
  await showFile(w, 'b.tex');
  await waitUntil('b.tex shown again', async () => (await attr(w, 'status-engine', 'data-document')) === 'b.tex' && (await pageText(0)).includes('Document B'), 5000);
  const back = Date.now() - t0;
  assert.equal((await attr(w, 'status-phase', 'data-phase')), 'settled', 'shown as it was left');
  assert.equal((await opens()).length, kept, 'no new session');
  assert.ok(back < 2000, `back in ${back} ms`);

  // An edit made while a document is hidden reaches it when it is shown again.
  await showFile(w, 'a.tex');
  await waitUntil('a.tex shown again', async () => (await attr(w, 'status-engine', 'data-document')) === 'a.tex' && (await pageText(0)).includes('Document A'), 5000);
  await showFile(w, 'part.tex');
  await typeAt(w, 1, 1, 'Edited ');
  await a.clickMenu('save', 'two-docs');
  await waitUntil('part.tex saved', async () => (await readFile(path.join(two, 'part.tex'), 'utf8')).startsWith('Edited '), 5000);
  assert.equal(await attr(w, 'status-engine', 'data-document'), 'a.tex', 'a part leaves the document');
  t0 = Date.now();
  await showFile(w, 'b.tex');
  await waitUntil('b.tex with the edit', async () => (await pageText(0)).includes('Edited A part'), 30_000);
  assert.equal((await opens()).length, kept, 'still no new session');
  const slots = new Set((await logOf(w)).filter((r) => r.dir === 'out' && r.type === 'open').map((r) => r.slot));
  assert.equal(slots.size, 4, 'one session for each of the four documents');
  await settled(w, 'b.tex after the edit');
  await closeWindow('two-docs');
  const again = await openInNewWindow(two);
  await waitUntil('remembered', async () => (await projectOf(again)).mainSource === 'remembered');
  assert.equal((await projectOf(again)).main, 'b.tex');
  assert.equal((await a.prompts()).length, asked, 'still nothing asked');
  await closeWindow('two-docs');
});

test('item 7 · several documents over the memory budget: a hidden document’s session goes; shown again, it is typeset from the start', async () => {
  // An app of its own with a budget of 1 MB (main/session-memory.ts): every hidden session is over it.
  const ud = path.join(tmp, 'user-data-budget');
  await mkdir(path.join(ud, 'texmf-var'), { recursive: true });
  // the formats the first steps prepared, if they ran
  await cp(path.join(userData, 'texmf-var', 'formats'), path.join(ud, 'texmf-var', 'formats'), { recursive: true }).catch(() => undefined);
  const b = await App.launch({ userData: ud, env: { TEXFORGE_SESSION_BUDGET_MB: '1' }, warmFormats: true });
  appsToClose.push(b);
  const said: string[] = [];
  b.app.process().stdout?.on('data', (d: Buffer) => said.push(d.toString()));
  const dir = path.join(tmp, 'budget');
  await mkdir(dir);
  await writeFile(path.join(dir, 'budget.tex'), '\\documentclass{article}\\begin{document}Document One.\\end{document}\n');
  await writeFile(path.join(dir, 'other.tex'), '\\documentclass{article}\\begin{document}Document Two.\\end{document}\n');
  await b.path('open-folder', dir);
  await b.clickMenu('open-folder');
  const w = b.page;
  const opens = async (main: string) => (await logOf(w)).filter((r) => r.dir === 'out' && r.type === 'open' && (r.m as { main: string }).main === main).length;
  const show = async (file: string): Promise<void> => {
    const entry = w.locator(`[data-testid="file-entry"][data-path="${file}"]`);
    if (!(await entry.isVisible())) await b.clickMenu('show-files');
    await entry.click();
    await waitUntil(`${file} shown`, async () => (await attr(w, 'status-engine', 'data-document')) === file, 30_000);
    await settled(w, file);
  };
  await waitUntil('budget.tex typeset', async () => (await opens('budget.tex')) === 1, 30_000);
  await settled(w, 'budget.tex');
  await show('other.tex');
  await waitUntil('main lets the hidden session go', () => said.join('').includes('lets the session on slot 0 go'), 20_000);
  assert.equal(await opens('budget.tex'), 1);
  await show('budget.tex');
  await waitUntil('a new session for it', async () => (await opens('budget.tex')) === 2, 30_000);
  await settled(w, 'budget.tex again');
  const first = await viewer(w, async (v) => ((await v.controller.textOf(0)) ?? []).map((l) => l.text).join(' '));
  assert.match(first, /Document One/);
  await waitUntil('and then the other', () => said.join('').includes('lets the session on slot 1 go'), 20_000);
  await b.close();
});

test('item 7 · plain LuaTeX, named by the project, runs; no TeX installation: said plainly, in a notice', async () => {
  // Plain LuaTeX, asked for in .texforge.toml, is what typesets the document (tfluatex, luatex.fmt).
  const lua = path.join(tmp, 'lua');
  await mkdir(lua);
  await writeFile(path.join(lua, '.texforge.toml'), '[project]\nengine = "luatex"\n');
  await writeFile(path.join(lua, 'main.tex'), 'Plain Lua \\directlua{tex.sprint(6 * 7)}\\bye\n');
  const w = await openInNewWindow(lua);
  await settled(w, 'plain LuaTeX', -1, 300_000);
  assert.equal(await attr(w, 'status-engine', 'data-engine'), 'luatex');
  assert.match((await attr(w, 'status-engine', 'title')) ?? '', /LuaTeX \(from \.texforge\.toml\)/);
  assert.equal(await w.locator('[data-testid="notice"][data-id="session-failed"]').count(), 0, 'no notice');
  assert.match(await viewer(w, async (v) => ((await v.controller.textOf(0)) ?? []).map((l) => l.text).join(' ')), /Plain Lua 42/);
  // No TeX: what the session says when it finds no distribution (injected: this machine has one)
  await inject(w, { type: 'status', epoch: await epochNow(w), phase: 'failed', current: 0, detail: 'no TeX distribution' });
  await waitUntil('explained', async () => /needs a TeX installation.*found none/.test(await w.locator('[data-testid="notice"][data-id="session-failed"]').innerText()), 3000);
  assert.match(await w.locator('[data-testid="notice"][data-id="session-failed"]').innerText(), /tug\.org\/texlive/);
  assert.equal(await text(w, 'status-phase'), 'No TeX installation found');
  // A file in a MiKTeX package not installed: a notice offers to install it, and does nothing
  // until clicked (not clicked here: the click runs MiKTeX's own program; test/miktex-install.test.ts)
  await inject(w, { type: 'diagnostics', epoch: 0, from: 0, items: [{ severity: 'error', kind: 'internal', message: "File `nothing.sty' not found", needs: 'miktex-package', package: '--admin' }] });
  await sleep(300);
  assert.equal(await w.locator('[data-testid="notice"][data-id="miktex"]').count(), 0, 'no button for a name that is not a package name');
  await inject(w, { type: 'diagnostics', epoch: 0, from: 0, items: [{ severity: 'error', kind: 'internal', message: "File `siunitx.sty' not found", needs: 'miktex-package', package: 'siunitx' }] });
  await waitUntil('MiKTeX offer', async () => (await w.locator('[data-testid="notice"][data-id="miktex"]').count()) === 1, 3000);
  assert.match(await w.locator('[data-testid="notice"][data-id="miktex"]').innerText(), /needs the MiKTeX package siunitx, which is not installed/);
  assert.equal(await w.getByTestId('miktex-install').innerText(), 'Install siunitx with MiKTeX');
  await closeWindow('lua');
});

test('XeLaTeX and XeTeX: chosen by the preamble or the program line, named in the engine’s tooltip, no notice', async () => {
  const xe = path.join(tmp, 'xe');
  await mkdir(xe);
  // words far apart on the page, so that a click on each must find its own line (inverse search through XeTeX's SyncTeX)
  const xeText = '\\documentclass{article}\n\\usepackage{xeCJK}\n\\begin{document}\nX\n\nXetopword begins a paragraph of made-up text near the top of the page.\n\n\\vspace*{12cm}\n\nXelowword begins another, far below it.\n\\end{document}\n';
  await writeFile(path.join(xe, 'main.tex'), xeText);
  await writeFile(path.join(xe, 'story.tex'), '% !TeX program = xetex\nPlain Xe\\bye\n');
  const w = await openInNewWindow(xe);
  const opened = async () => (await logOf(w)).filter((r) => r.dir === 'out' && r.type === 'open').map((r) => (r.m as { engine: string }).engine);
  await waitUntil('opened', async () => (await opened()).length > 0, 30_000);
  assert.deepEqual(await opened(), ['xelatex']);
  assert.equal(await attr(w, 'status-engine', 'data-engine'), 'xelatex');
  assert.match((await attr(w, 'status-engine', 'title')) ?? '', /main\.tex: XeLaTeX \(from xeCJK in the preamble\)/);
  assert.equal(await w.locator('[data-testid="notice"][data-id="in-place"]').count(), 0, 'no stand-in notice');
  // click to source on XeLaTeX's pages: a word found on the page as drawn, then its line in the editor
  await settled(w, 'xelatex');
  for (const word of ['Xetopword', 'Xelowword']) {
    const id = await viewer(w, (v, x: string) => v.controller.locate(0, x), word);
    assert.ok(id !== null, `${word} found on page 1`);
    await waitUntil(`${word}: its line revealed`, async () => (await probe(w, (ed) => ed.file())) === 'main.tex' && (await probe(w, (ed) => ed.line())) === lineOf(xeText, word), 10_000);
  }
  // and a real modifier-click on the drawn line: the cursor first moved away, to line 1
  await probe(w, (ed) => ed.select(0));
  const span = w.locator('[data-testid="viewer-page"][data-index="0"] .tfv-text span', { hasText: 'Xelowword' }).first();
  const box = await span.boundingBox();
  assert.ok(box, 'Xelowword drawn on page 1');
  await span.click({ position: { x: 6, y: box.height / 2 }, modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
  await waitUntil('Xelowword: its line revealed by the click', async () => (await probe(w, (ed) => ed.line())) === lineOf(xeText, 'Xelowword'), 10_000);
  // plain XeTeX, named by a program line
  await showFile(w, 'story.tex');
  await waitUntil('plain XeTeX', async () => (await opened()).includes('xetex'), 30_000);
  assert.equal(await attr(w, 'status-engine', 'data-engine'), 'xetex');
  assert.match((await attr(w, 'status-engine', 'title')) ?? '', /story\.tex: XeTeX \(from a % !TeX program line\)/);
  await closeWindow('xe');
});

test('click to source in a folder and a file with accented names', async () => {
  // SyncTeX's Input names are UTF-8: read as Latin-1, an accent in the folder or the file name
  // matched nothing, and a click on the page went nowhere
  const dir = path.join(tmp, 'Investigación');
  await mkdir(dir);
  const name = 'Capítulo señal.tex';
  const body = '\\documentclass{article}\n\\begin{document}\nX\n\nAcuteword begins a paragraph of made-up text near the top of the page.\n\n\\vspace*{12cm}\n\nTildeword begins another paragraph far below the first.\n\\end{document}\n';
  await writeFile(path.join(dir, name), body);
  const w = await openInNewWindow(dir);
  await waitUntil('the file in the editor', async () => (await probe(w, (ed) => ed.file()).catch(() => null)) === name, 30_000);
  await settled(w, 'accented names', -1, 120_000);
  for (const word of ['Acuteword', 'Tildeword']) {
    await probe(w, (ed) => ed.select(0));
    const id = await viewer(w, (v, x: string) => v.controller.locate(0, x), word);
    assert.ok(id !== null, `${word} found on page 1`);
    await waitUntil(`${word}: its line revealed`, async () => (await probe(w, (ed) => ed.file())) === name && (await probe(w, (ed) => ed.line())) === lineOf(body, word), 10_000);
  }
  await closeWindow('Investigación');
});

test('PSTricks: the latex route chosen by the preamble, named in the tooltip; its pages typeset to DVI and made into PDF', async () => {
  const ps = path.join(tmp, 'pstricks');
  await mkdir(ps);
  await writeFile(
    path.join(ps, 'main.tex'),
    '\\documentclass{article}\n\\usepackage{pstricks}\n\\begin{document}\nA circle drawn by PostScript.\n\n\\begin{pspicture}(0,0)(2,2)\\pscircle[linecolor=red](1,1){0.8}\\end{pspicture}\n\\newpage\nSecond page.\n\\end{document}\n',
  );
  const w = await openInNewWindow(ps);
  const opened = async () => (await logOf(w)).filter((r) => r.dir === 'out' && r.type === 'open').map((r) => (r.m as { engine: string }).engine);
  await waitUntil('opened', async () => (await opened()).length > 0, 30_000);
  assert.deepEqual(await opened(), ['latex']);
  assert.equal(await attr(w, 'status-engine', 'data-engine'), 'latex');
  assert.match((await attr(w, 'status-engine', 'title')) ?? '', /main\.tex: LaTeX \(dvips\) \(from pstricks in the preamble, which needs DVI and dvips\)/);
  await waitUntil('up to date', async () => (await text(w, 'status-phase')) === 'Up to date', 120_000);
  const pages = (await logOf(w)).filter((r) => r.dir === 'in' && r.type === 'page').map((r) => (r.m as { kind: string }).kind);
  assert.ok(pages.length >= 2 && pages.every((k) => k === 'pdf-file'), `pages: ${pages.join(', ')}`);
  const first = await viewer(w, async (v) => ((await v.controller.textOf(0)) ?? []).map((l) => l.text).join(' '));
  assert.match(first, /A circle drawn by PostScript/);
  await closeWindow('pstricks');
});

test('a paper with a bibliography, opened for the first time: BibTeX runs, every citation is resolved, the references on their own page', async () => {
  const dir = path.join(tmp, 'cited');
  await mkdir(dir);
  await writeFile(
    path.join(dir, 'main.tex'),
    '\\documentclass{article}\n\\usepackage{natbib}\n\\begin{document}\nConventions as equilibria \\citep{lewis1969}, after \\citet{nash1950}.\n\\newpage\n\\bibliographystyle{plainnat}\n\\bibliography{refs}\n\\end{document}\n',
  );
  await writeFile(
    path.join(dir, 'refs.bib'),
    '@book{lewis1969, author = {Lewis, David}, title = {Convention}, publisher = {Harvard University Press}, year = {1969}}\n' +
      '@article{nash1950, author = {Nash, John F.}, title = {Equilibrium Points in n-Person Games}, journal = {PNAS}, volume = {36}, pages = {48--49}, year = {1950}}\n',
  );
  const w = await openInNewWindow(dir);
  await waitUntil('up to date', async () => (await text(w, 'status-phase')) === 'Up to date', 120_000);
  const log = await logOf(w);
  const details = log.filter((r) => r.dir === 'in' && r.type === 'status').map((r) => String(r.m.detail ?? ''));
  // in development BibTeX is mp-tikz-wasm's: without MPTIKZ_DIR (or a checkout beside the repository) it is left out
  assert.ok(details.includes('running BibTeX'), `BibTeX ran (MPTIKZ_DIR set?); the status said: ${[...new Set(details)].join(' | ')}`);
  const structure = log.filter((r) => r.dir === 'in' && r.type === 'structure').at(-1)?.m as { citations: Array<{ key: string; label?: string }> } | undefined;
  assert.deepEqual(structure?.citations.filter((c) => !c.label).map((c) => c.key), [], 'every citation has its label');
  assert.equal(await text(w, 'status-pages'), '2 pages');
  const first = await viewer(w, async (v) => ((await v.controller.textOf(0)) ?? []).map((l) => l.text).join(' '));
  assert.match(first, /\[Lewis, 1969\], after Nash \[1950\]/);
  const second = await viewer(w, async (v) => ((await v.controller.textOf(1)) ?? []).map((l) => l.text).join(' '));
  assert.match(second, /References.*Lewis/);
  await closeWindow('cited');
});

test('the engine from what a preamble’s packages load, and from a run that says what it needs, remembered for the next window while the preamble stays; never over an engine asked for', async () => {
  const dir = path.join(tmp, 'needs');
  await mkdir(dir);
  // made-up packages in the project's folder: one loads fontspec itself, one calls \directlua only when used
  await writeFile(path.join(dir, 'wantsfs.sty'), '\\ProvidesPackage{wantsfs}\n\\RequirePackage{fontspec}\n');
  await writeFile(path.join(dir, 'answer.sty'), '\\ProvidesPackage{answer}\n\\newcommand\\answer{\\directlua{tex.print(6*7)}}\n');
  const doc = (pkg: string, body: string, head = '') => `${head}\\documentclass{article}\n\\usepackage{${pkg}}\n\\begin{document}\n${body}\n\\end{document}\n`;
  await writeFile(path.join(dir, 'main.tex'), doc('wantsfs', 'Loaded through a package.'));
  await writeFile(path.join(dir, 'hidden.tex'), doc('answer', 'The answer is \\answer.'));
  await writeFile(path.join(dir, 'pinned.tex'), doc('answer', 'The answer is \\answer.', '% !TeX program = pdflatex\n'));
  const w = await openInNewWindow(dir);
  const opened = async (file: string) => (await logOf(w)).filter((r) => r.dir === 'out' && r.type === 'open' && (r.m as { main: string }).main === file).map((r) => (r.m as { engine: string }).engine);
  const engineOf = async () => JSON.stringify([await attr(w, 'status-engine', 'data-document'), await attr(w, 'status-engine', 'data-engine')]);
  // found by reading the package: LuaLaTeX, named by the package of the preamble
  await waitUntil('main.tex opened', async () => (await opened('main.tex')).length > 0, 30_000);
  assert.deepEqual(await opened('main.tex'), ['lualatex']);
  assert.match((await attr(w, 'status-engine', 'title')) ?? '', /^main\.tex: LuaLaTeX \(from wantsfs in the preamble\)/);
  // what no reading sees: pdfLaTeX, then LuaLaTeX once its run says so, with a notice
  await showFile(w, 'hidden.tex');
  await waitUntil('hidden.tex with pdfLaTeX first', async () => (await opened('hidden.tex'))[0] === 'pdflatex', 30_000);
  await waitUntil('then with LuaLaTeX', async () => (await engineOf()) === '["hidden.tex","lualatex"]', 300_000);
  assert.deepEqual(await opened('hidden.tex'), ['pdflatex', 'lualatex']);
  assert.match((await attr(w, 'status-engine', 'title')) ?? '', /^hidden\.tex: LuaLaTeX \(from the last run: \\directlua needs it\)/);
  assert.match(await text(w, 'notices'), /hidden\.tex needs LuaLaTeX: pdfLaTeX stopped with “Undefined control sequence \\directlua\.”/);
  await waitUntil('typeset with LuaLaTeX', async () => (await text(w, 'status-phase')) === 'Up to date', 300_000);
  const page = await viewer(w, async (v) => ((await v.controller.textOf(0)) ?? []).map((l) => l.text).join(' '));
  assert.match(page, /The answer is 42/);
  // the same need under an engine the document names: kept, whatever it stops on
  await showFile(w, 'pinned.tex');
  await waitUntil('pinned.tex with pdfLaTeX', async () => (await opened('pinned.tex')).includes('pdflatex'), 30_000);
  await waitUntil('its run ends', async () => ['Up to date', 'Stopped'].some((t) => text(w, 'status-phase').then((x) => x.startsWith(t))) && (await attr(w, 'status-phase', 'data-phase')) !== 'typesetting', 120_000);
  await sleep(3000);
  assert.deepEqual(await opened('pinned.tex'), ['pdflatex']);
  assert.equal(await engineOf(), '["pinned.tex","pdflatex"]');

  // the switch is remembered by main, outside the project, with the preamble it was asked for
  type Remembered = { projects: Record<string, { files: Record<string, { engine: string; found: string; preamble: string }> }> };
  const remembered = async (): Promise<Record<string, { engine: string; found: string; preamble: string }>> => {
    const r = JSON.parse(await readFile(path.join(userData, 'run-engines.json'), 'utf8').catch(() => '{"projects":{}}')) as Remembered;
    return Object.assign({}, ...Object.values(r.projects).map((p) => p.files));
  };
  await waitUntil('remembered', async () => (await remembered())['hidden.tex']?.engine === 'lualatex', 10_000);
  assert.equal((await remembered())['hidden.tex']!.found, '\\directlua');
  assert.ok(!(await readdir(dir)).some((f) => f.startsWith('.texforge')), 'nothing written into the project');
  // hidden.tex shown last: the project opens with it next time
  await showFile(w, 'hidden.tex');
  await waitUntil('hidden.tex shown, with LuaLaTeX', async () => (await engineOf()) === '["hidden.tex","lualatex"]', 30_000);
  await closeWindow('needs');

  // a new window: LuaLaTeX at once, no failed pdfLaTeX run first; the tooltip says why
  const openedIn = async (p: Page, file: string) => (await logOf(p)).filter((r) => r.dir === 'out' && r.type === 'open' && (r.m as { main: string }).main === file).map((r) => (r.m as { engine: string }).engine);
  const w2 = await openInNewWindow(dir);
  await waitUntil('hidden.tex opened again', async () => (await openedIn(w2, 'hidden.tex')).length > 0, 30_000);
  assert.deepEqual(await openedIn(w2, 'hidden.tex'), ['lualatex']);
  assert.match((await attr(w2, 'status-engine', 'title')) ?? '', /^hidden\.tex: LuaLaTeX \(from the last run: \\directlua needs it\)/);
  await waitUntil('typeset with LuaLaTeX', async () => (await text(w2, 'status-phase')) === 'Up to date', 300_000);
  await sleep(1000);
  assert.deepEqual(await openedIn(w2, 'hidden.tex'), ['lualatex'], 'never pdfLaTeX');
  const asked = (await remembered())['hidden.tex']!.preamble;
  await closeWindow('needs');

  // the preamble changed since: the automatic choice is tried again, and the run switches again
  await writeFile(path.join(dir, 'hidden.tex'), doc('answer', 'The answer is \\answer.').replace('\\usepackage{answer}', '\\usepackage{amsmath}\n\\usepackage{answer}'));
  const w3 = await openInNewWindow(dir);
  await waitUntil('hidden.tex with pdfLaTeX first', async () => (await openedIn(w3, 'hidden.tex'))[0] === 'pdflatex', 30_000);
  await waitUntil('then with LuaLaTeX', async () => (await openedIn(w3, 'hidden.tex')).includes('lualatex'), 300_000);
  assert.deepEqual(await openedIn(w3, 'hidden.tex'), ['pdflatex', 'lualatex']);
  await waitUntil('remembered with the new preamble', async () => ![undefined, asked].includes((await remembered())['hidden.tex']?.preamble), 10_000);
  // an engine chosen for the document: the switch is forgotten
  await waitUntil('switched', async () => /^hidden\.tex: LuaLaTeX \(from the last run/.test((await attr(w3, 'status-engine', 'title')) ?? ''), 10_000);
  await a.clickMenu('cmd:typeset.engine-lualatex', 'needs');
  await waitUntil('its entry written', async () => (await readFile(path.join(dir, '.texforge.toml'), 'utf8').catch(() => '')).includes('"hidden.tex" = "lualatex"'), 15_000);
  await waitUntil('forgotten', async () => (await remembered())['hidden.tex'] === undefined, 15_000);
  await rm(path.join(dir, '.texforge.toml'));
  await closeWindow('needs');
});

test('what each engine needs once: prepared in the background after launch, with no document open; the next launch finds it made', async () => {
  // A second app with user data of its own: the tests otherwise leave this off (headless). A busy
  // test machine is not quiet: each item waits a second at most.
  const data = path.join(tmp, 'fonts-user-data');
  const env = { TEXFORGE_PREPARE: '1', TEXFORGE_PREPARE_MS: '200', TEXFORGE_PREPARE_WAIT_MS: '1000' };
  const manifests = async (engine: 'xetex' | 'luatex'): Promise<string[]> => {
    const root = path.join(data, 'texmf-var', engine);
    const keys = await readdir(root).catch(() => [] as string[]);
    const out: string[] = [];
    for (const k of keys) if (await readFile(path.join(root, k, `texforge-${engine}-var.json`)).then(() => true, () => false)) out.push(k);
    return out;
  };
  const formats = async (): Promise<string[]> => {
    const root = path.join(data, 'texmf-var', 'formats');
    const keys = (await readdir(root).catch(() => [] as string[])).filter((k) => !k.startsWith('.'));
    const names: string[] = [];
    for (const k of keys) for (const f of await readdir(path.join(root, k)).catch(() => [] as string[])) if (f.endsWith('.fmt')) names.push(f);
    return names.sort();
  };
  const b = await App.launch({ userData: data, env });
  try {
    await waitUntil('the formats, the font list and LuaLaTeX’s font cache made', async () => (await manifests('xetex')).length === 1 && (await manifests('luatex')).length === 1 && (await formats()).length === 4, 300_000);
  } finally {
    await b.close();
  }
  assert.deepEqual(await formats(), ['latex.fmt', 'lualatex.fmt', 'pdflatex.fmt', 'xelatex.fmt']);
  const [xe] = await manifests('xetex');
  const [lua] = await manifests('luatex');
  const xeFile = path.join(data, 'texmf-var', 'xetex', xe!, 'texforge-xetex-var.json');
  const luaFile = path.join(data, 'texmf-var', 'luatex', lua!, 'texforge-luatex-var.json');
  const stamps = [(await stat(xeFile)).mtimeMs, (await stat(luaFile)).mtimeMs];
  console.log(`  font list: ${xe}; LuaLaTeX's font cache: ${lua}`);
  // Launched again: everything is found made, nothing is made again (no manifest is rewritten)
  const c = await App.launch({ userData: data, env });
  try {
    await sleep(8000);
    assert.deepEqual(await manifests('xetex'), [xe]);
    assert.deepEqual(await manifests('luatex'), [lua]);
    assert.deepEqual([(await stat(xeFile)).mtimeMs, (await stat(luaFile)).mtimeMs], stamps);
    assert.equal((await formats()).length, 4);
  } finally {
    await c.close();
  }
});

test('gate 6 · programs: not allowed by default; the notice; Allow stores the grant outside the project and reopens; Stop removes it; nothing else can grant', async () => {
  const biber = path.join(tmp, 'biblatex-biber');
  await cp(path.join(REPO, 'corpus/biblatex-biber'), biber, { recursive: true });
  // the project tries to allow itself; it asks for the biber installed with TeX Live (TeXforge's
  // own needs no permission), which, like full shell escape, runs only with the grant
  await writeFile(path.join(biber, '.texforge.toml'), '[build]\nnative-programs = true\nnativePrograms = true\nshell-escape = "full"\nbiber = "native"\n');
  const grants = path.join(userData, 'shell-escape-grants.json');
  const grantKeys = async (): Promise<string[]> => Object.keys(JSON.parse(await readFile(grants, 'utf8').catch(() => '{"grants":{}}')).grants ?? {});

  const w = await openInNewWindow(biber);
  await waitUntil('opened', async () => (await logOf(w)).some((r) => r.dir === 'out' && r.type === 'open'), 30_000);
  const opens = async () => (await logOf(w)).filter((r) => r.dir === 'out' && r.type === 'open').map((r) => r.m.settings as { nativePrograms?: boolean; shellEscape: string });
  const first = (await opens())[0]!;
  assert.equal(first.nativePrograms, false, 'untrusted by default, although the project file says otherwise');
  assert.equal(first.shellEscape, 'restricted');
  const warnings = (await w.evaluate(() => (window as unknown as { texforge: { project: { current(): Promise<{ warnings: string[] }> } } }).texforge.project.current())).warnings;
  assert.match(warnings.join('\n'), /cannot allow itself/);
  const programsNotice = w.locator('[data-testid="notice"][data-id="programs"]');
  const noticeText = async (): Promise<string> => ((await programsNotice.count()) === 1 ? await programsNotice.innerText() : '');

  // the project file asks for full shell escape: the notice comes on opening, before any refusal
  // (restricted pdfTeX refuses a command off TeX Live's list itself, so none would come)
  await waitUntil('the notice on opening', async () => /full shell escape/.test(await noticeText()), 10_000);

  // the session's diagnostic, or (until the session sends it) an injected one, replaces its text
  const real = await sessionSends(w, 0, 'diagnostics', (m) => (m.items as Array<{ needs?: string }>).some((d) => d.needs === 'native-programs'), 30_000);
  if (!real) {
    await inject(w, { type: 'diagnostics', epoch: await epochNow(w), from: 0, items: [{ severity: 'warning', kind: 'tool', message: 'biber was not run: this project is not allowed to run programs', needs: 'native-programs' }] });
  }
  source('Diagnostic.needs native-programs', real !== null);
  await waitUntil('the notice', async () => /biber/.test(await noticeText()), 5000);
  await waitUntil('in Problems too', async () => (await w.getByTestId('problem').allInnerTexts()).some((t) => /biber/.test(t)), 5000);

  // Don't Allow (the default): nothing stored
  await a.answer('trust-programs', 1);
  await w.getByTestId('programs-allow').click();
  await waitUntil('asked', async () => (await a.prompts()).some((p) => p.purpose === 'trust-programs'));
  const q = (await a.prompts()).find((p) => p.purpose === 'trust-programs')!;
  assert.equal(q.buttons[q.defaultId], 'Don’t Allow');
  assert.match(q.detail ?? '', /run programs on this computer with your own permissions/);
  await sleep(300);
  assert.deepEqual(await grantKeys(), []);

  // Allow: the grant is stored outside the project, by real path, and the session reopened with it
  await a.answer('trust-programs', 0);
  const n = (await opens()).length;
  await w.getByTestId('programs-allow').click();
  await waitUntil('reopened allowed', async () => (await opens()).length > n && (await opens()).at(-1)!.nativePrograms === true, 20_000);
  assert.deepEqual(await grantKeys(), [await realpath(biber)]);
  assert.ok(!grants.startsWith(biber));
  await waitUntil('notice gone', async () => (await w.locator('[data-testid="notice"][data-id="programs"]').count()) === 0, 5000);
  assert.equal((await opens()).at(-1)!.shellEscape, 'full', 'the same grant covers full shell escape');

  // The renderer cannot grant: every handler, with whatever it might try
  await a.clickMenu('programs-stop', 'biblatex-biber');
  await waitUntil('revoked and reopened', async () => (await opens()).at(-1)!.nativePrograms === false, 20_000);
  assert.deepEqual(await grantKeys(), []);
  await a.answer('trust-programs', null);
  const attempts = await w.evaluate(async () => {
    type Fn = (...x: unknown[]) => Promise<unknown>;
    const api = (window as unknown as {
      texforge: { project: { requestTrust: Fn; setWrapMode: Fn; exportDialog: Fn; openRecent: Fn }; settings: { set: Fn }; fs: { write: Fn; read: Fn }; shell: { openExternal: Fn; reveal: Fn } };
    }).texforge;
    const out: Record<string, string> = {};
    const tryIt = async (name: string, fn: () => Promise<unknown>) => {
      try {
        out[name] = `ok ${JSON.stringify(await fn()).slice(0, 80)}`;
      } catch (e) {
        out[name] = `refused ${(e as Error).message.slice(0, 80)}`;
      }
    };
    await tryIt('requestTrust programs (cancelled)', () => api.project.requestTrust('programs'));
    await tryIt('requestTrust bogus', () => api.project.requestTrust('grant-all'));
    await tryIt('settings.set trust', () => api.settings.set({ trust: { '/': { nativePrograms: true } }, grants: { x: 1 }, nativePrograms: true }));
    await tryIt('fs.write grants file', () => api.fs.write('../user-data/shell-escape-grants.json', '{"version":1,"grants":{}}', null, null));
    await tryIt('fs.write toml', () => api.fs.write('.texforge.toml', '[build]\nnative-programs = true\n', null, null));
    await tryIt('setWrapMode bogus', () => api.project.setWrapMode('programs'));
    await tryIt('openExternal file', () => api.shell.openExternal('file:///Applications/Calculator.app'));
    await tryIt('reveal', () => api.shell.reveal('/Applications'));
    await tryIt('exportDialog', () => api.project.exportDialog());
    await tryIt('openRecent', () => api.project.openRecent('/'));
    await tryIt('fs.read', () => api.fs.read('../user-data/settings.json'));
    return out;
  });
  console.log(`  renderer attempts: ${JSON.stringify(attempts)}`);
  await sleep(800);
  assert.deepEqual(await grantKeys(), [], 'no handler stored a grant');
  assert.equal((await opens()).at(-1)!.nativePrograms, false);
  assert.equal((await projectOf(w)).build.nativePrograms, false);
  await closeWindow('biblatex-biber');

  // A copy, or the project moved, is another path: not allowed; through a symbolic link: the same project
  await a.answer('trust-programs', 0);
  const w2 = await openInNewWindow(biber);
  await waitUntil('opened', async () => (await logOf(w2)).some((r) => r.dir === 'out' && r.type === 'open'), 30_000);
  await a.clickMenu('programs-allow', 'biblatex-biber');
  await waitUntil('allowed', async () => (await projectOf(w2)).build.nativePrograms === true, 20_000);
  await closeWindow('biblatex-biber');
  const copy = path.join(tmp, 'copy-of-biber');
  await cp(biber, copy, { recursive: true });
  const w3 = await openInNewWindow(copy);
  await waitUntil('copy opened', async () => (await logOf(w3)).some((r) => r.dir === 'out' && r.type === 'open'), 30_000);
  assert.equal((await projectOf(w3)).build.nativePrograms, false, 'a copy is not allowed');
  await closeWindow('copy-of-biber');
  const link = path.join(tmp, 'link-to-biber');
  await symlink(biber, link);
  const w4 = await openInNewWindow(link);
  await waitUntil('link opened', async () => (await logOf(w4)).some((r) => r.dir === 'out' && r.type === 'open'), 30_000);
  assert.equal((await projectOf(w4)).build.nativePrograms, true, 'through a symbolic link: the same project');
  await closeWindow('biblatex-biber');
  await a.answer('trust-programs', null);
});

// ---------------------------------------------------------------- item 5: close and quit

test('item 5 · unsaved changes: asked on close and on quit; Cancel keeps the window', async () => {
  await showFile(a.page, 'main.tex');
  await typeAt(a.page, 6, 1, 'UNSAVED ');
  await a.answer('close', 1);
  const closeBeta = () => a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle().startsWith('beta'))?.close());
  assert.equal(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'only the beta window is left');
  await closeBeta();
  await waitUntil('asked on close', async () => (await a.prompts()).filter((p) => p.purpose === 'close').length === 1);
  await sleep(300);
  assert.equal(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'Cancel keeps the window');
  await a.app.evaluate(({ app }) => app.quit());
  await waitUntil('asked on quit', async () => (await a.prompts()).filter((p) => p.purpose === 'close').length === 2);
  await sleep(300);
  assert.equal(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'Cancel keeps the app');
  // Save: the buffer is written, then the window closes
  await a.answer('close', 0);
  const pids = [a.mainPid!, ...(await a.corePidsNow())];
  await closeBeta().catch(() => undefined);
  await waitUntil('saved on close', async () => (await readFile(path.join(beta, 'main.tex'), 'utf8')).includes('UNSAVED '), 5000);
  // No window left: on macOS the app stays; quitting now asks nothing and leaves no process.
  await a.app.evaluate(({ app }) => app.quit()).catch(() => undefined);
  await waitUntil('no Electron process left', () => pids.every((p) => !alive(p)) && a.strays().length === 0, 15_000);
});
