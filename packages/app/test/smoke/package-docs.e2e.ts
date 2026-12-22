/**
 * Package documentation in the real application (main/package-docs.ts, src/docs/): hidden windows,
 * scratch user data, a made-up TeX Live root (fake-docs.ts) named by TEXFORGE_DOC_TREE; the
 * harness's seam records what would go to the browser, so nothing reaches the network.
 *
 *   cursor       the cursor on \usepackage{demounits}, Help → Documentation for Package at Cursor:
 *                a documentation window of its own (its own preload, no project), the manual's
 *                two pages drawn by the preview's viewer; the other files offered, the README
 *                shown as text; asked again, the same window comes forward
 *   menu         Help → Package Documentation…: a window with a field whose completion lists the
 *                made-up packages; a name typed shows its manual; the menu's zoom reaches it
 *   context      a right click on the name: the editor's menu (main/editor-menu.ts) offers its
 *                documentation
 *   missing      a package whose documentation is listed but not there: said so, with how to get
 *                it; the CTAN button gives the browser the package's page, and nothing else
 *   refused      a path for a name, a file index main did not find: refused
 *
 *   npm run e2e:docs -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';
import { DOC_PACKAGE, makeDocTree, MISSING_PACKAGE } from './fake-docs.ts';

let tmp = '';
let a: App;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const ed = <T>(p: Page, fn: (e: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

const docsPages = (): Page[] => a.app.windows().filter((w) => !w.isClosed() && w.url().endsWith('/docs.html'));
const opened = (): Promise<string[]> => a.mainGlobal<string[]>('__opened');

async function oneDocsWindow(): Promise<Page> {
  await waitUntil('a documentation window', () => docsPages().length === 1, 15_000);
  const page = docsPages()[0]!;
  await page.locator('#root[data-ready]').waitFor({ state: 'attached', timeout: 15_000 });
  return page;
}

/** The manual is in the viewer: its pages counted, one drawn. */
async function manualShown(page: Page, pages: number): Promise<void> {
  await page.locator('#root[data-state="pdf"]').waitFor({ state: 'attached', timeout: 15_000 });
  await waitUntil('the manual’s pages', async () => (await page.getByTestId('viewer').evaluate((el) => (el as unknown as { texforgeViewer: { controller: { model: { count: number } } } }).texforgeViewer.controller.model.count)) === pages, 15_000);
  await page.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 20_000 });
  assert.ok((await page.locator('.tfv-layer').count()) > 0, 'a page is drawn');
}

async function closeDocs(): Promise<void> {
  for (const p of docsPages()) await p.close();
  await waitUntil('the documentation windows closed', () => docsPages().length === 0, 5000);
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-docs-')));
  const tree = await makeDocTree(tmp);
  const project = path.join(tmp, 'paper');
  await mkdir(project);
  await writeFile(path.join(project, 'main.tex'), `\\documentclass{article}\n\\usepackage{amsmath,${DOC_PACKAGE}}\n\\begin{document}\nA quantity.\n\\end{document}\n`);
  // the made-up package, so that the document typesets
  await writeFile(path.join(project, `${DOC_PACKAGE}.sty`), `\\ProvidesPackage{${DOC_PACKAGE}}\n`);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', spellcheck: false } }, warmFormats: true, env: { TEXFORGE_DOC_TREE: tree } });
  await a.path('open-folder', project);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await ed(a.page, (e) => e.file())) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('cursor: \\usepackage{…} → the manual in a window of its own, drawn by the viewer; other files; the same window again', async () => {
  const item = await a.menuItem('cmd:help.package-docs-at-cursor');
  assert.equal(item?.label, 'Documentation for Package at Cursor');
  const t = await ed(a.page, (e) => e.text());
  await ed(a.page, (e, x: number) => e.select(x), t.indexOf(DOC_PACKAGE) + 3);
  await a.clickMenu('cmd:help.package-docs-at-cursor');
  const page = await oneDocsWindow();
  await manualShown(page, 2);
  assert.equal(await page.title(), `${DOC_PACKAGE} — Documentation`);
  assert.match(await page.getByTestId('docs-where').textContent() ?? '', new RegExp(`doc/latex/${DOC_PACKAGE}/${DOC_PACKAGE}\\.pdf$`));
  // its own preload: the documentation API and nothing of the project window's
  const shape = await page.evaluate(() => ({ docs: typeof (window as unknown as { docs?: unknown }).docs, texforge: typeof (window as unknown as { texforge?: unknown }).texforge }));
  assert.deepEqual(shape, { docs: 'object', texforge: 'undefined' });
  // the package's own PDF first, then the implementation's, the README last
  const files = await page.getByTestId('docs-files').locator('option').allTextContents();
  assert.deepEqual(files, [`${DOC_PACKAGE}.pdf — Package documentation`, `${DOC_PACKAGE}-code.pdf — The implementation`, 'README.md — Readme']);
  await page.getByTestId('docs-files').selectOption('2');
  await page.locator('#root[data-state="text"]').waitFor({ state: 'attached', timeout: 10_000 });
  assert.match(await page.getByTestId('docs-text').textContent() ?? '', /Quantities and units, typeset consistently/);
  await page.getByTestId('docs-files').selectOption('0');
  await manualShown(page, 2);
  // asked again: the same window, not another
  await a.clickMenu('cmd:help.package-docs-at-cursor');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(docsPages().length, 1);
  await closeDocs();
});

test('menu: Help → Package Documentation… gives a field with completion; a name shows its manual; the menu’s zoom reaches the viewer', async () => {
  const item = await a.menuItem('cmd:help.package-docs');
  assert.equal(item?.label, 'Package Documentation…');
  await a.clickMenu('cmd:help.package-docs');
  const page = await oneDocsWindow();
  assert.equal(await page.title(), 'Package Documentation');
  const completion = await page.locator('#dz-names option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  assert.deepEqual(completion, [MISSING_PACKAGE, DOC_PACKAGE]);
  await page.getByTestId('docs-name').fill(DOC_PACKAGE);
  await page.getByTestId('docs-name').press('Enter');
  await manualShown(page, 2);
  // View → Zoom In, chosen while the documentation window is in front: its viewer zooms
  const zoom = (): Promise<string> => page.getByTestId('viewer-zoom').textContent().then((s) => s ?? '');
  const before = await zoom();
  await a.clickMenu('zoom-in', DOC_PACKAGE);
  await waitUntil('zoomed', async () => (await zoom()) !== before, 5000);
  // the menu again: the same window, its field ready
  await a.clickMenu('cmd:help.package-docs');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(docsPages().length, 1);
  await closeDocs();
});

test('context: a right click on the name offers its documentation in main’s menu', async () => {
  await a.app.evaluate(() => {
    const g = globalThis as unknown as { __docsMenus: unknown[]; texforgeEditorMenuSeam: (r: { kind: string; key: string; items: string[] }) => string | null };
    g.__docsMenus = [];
    g.texforgeEditorMenuSeam = (r) => {
      g.__docsMenus.push(r);
      return r.items[0] ?? null;
    };
  });
  const t = await ed(a.page, (e) => e.text());
  const c = await ed(a.page, (e, x: number) => e.coords(x), t.indexOf(DOC_PACKAGE) + 2);
  assert.ok(c, 'the name is on screen');
  await a.page.mouse.click(c.x, c.y, { button: 'right' });
  const page = await oneDocsWindow();
  await manualShown(page, 2);
  const menus = await a.app.evaluate(() => (globalThis as unknown as { __docsMenus: unknown[] }).__docsMenus);
  assert.deepEqual(menus, [{ kind: 'package', key: DOC_PACKAGE, items: [`Show Documentation for ‘${DOC_PACKAGE}’`, `Open ‘${DOC_PACKAGE}.sty’ (Read-Only)`, 'Cut', 'Copy', 'Paste'] }]);
  // elsewhere in the text: no such menu
  const plain = await ed(a.page, (e, x: number) => e.coords(x), t.indexOf('A quantity') + 2);
  await a.page.mouse.click(plain!.x, plain!.y, { button: 'right' });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await a.app.evaluate(() => (globalThis as unknown as { __docsMenus: unknown[] }).__docsMenus)).length, 1);
  await a.page.keyboard.press('Escape');
  await closeDocs();
});

test('missing: listed but not installed — said so, how to get it; CTAN’s page only on a click', async () => {
  await a.clickMenu('cmd:help.package-docs');
  const page = await oneDocsWindow();
  const before = (await opened()).length;
  await page.getByTestId('docs-name').fill(MISSING_PACKAGE);
  await page.getByTestId('docs-name').press('Enter');
  await page.locator('#root[data-state="missing"]').waitFor({ state: 'attached', timeout: 10_000 });
  assert.equal(await page.getByTestId('docs-message-title').textContent(), `The documentation of ‘${MISSING_PACKAGE}’ is not on this computer.`);
  assert.match(await page.getByTestId('docs-message-detail').textContent() ?? '', new RegExp(`tlmgr install --reinstall ${MISSING_PACKAGE}`));
  assert.equal(await page.getByTestId('docs-viewer').isHidden(), true);
  // nothing went to the browser by itself
  assert.equal((await opened()).length, before);
  await page.getByTestId('docs-ctan').click();
  await waitUntil('the browser asked', async () => (await opened()).length > before, 5000);
  assert.deepEqual((await opened()).slice(before), [`https://ctan.org/pkg/${MISSING_PACKAGE}`]);
  // an unknown name
  await page.getByTestId('docs-name').fill('nosuchpackage');
  await page.getByTestId('docs-name').press('Enter');
  await waitUntil('said so', async () => /No documentation found for ‘nosuchpackage’/.test((await page.getByTestId('docs-message-title').textContent()) ?? ''), 10_000);
  await closeDocs();
});

test('refused: a path for a name, a file main did not find', async () => {
  await a.clickMenu('cmd:help.package-docs');
  const page = await oneDocsWindow();
  const answers = await page.evaluate(async (name) => {
    const d = (window as unknown as { docs: { lookup(n: string): Promise<{ status: string; reason?: string }>; load(n: string, i: number): Promise<{ kind: string }> } }).docs;
    return {
      path: (await d.lookup('../../../etc/passwd')).reason,
      index: (await d.load(name, 7)).kind,
      negative: (await d.load(name, -1)).kind,
      pathLoad: (await d.load('/etc/passwd', 0)).kind,
    };
  }, DOC_PACKAGE);
  assert.deepEqual(answers, { path: 'not-known', index: 'error', negative: 'error', pathLoad: 'error' });
  // the project window may ask for a package, by name only
  assert.equal(await a.page.evaluate(() => (window as unknown as { texforge: { docs: { open(n: string): Promise<string> } } }).texforge.docs.open('../x')), 'refused');
  await closeDocs();
});
