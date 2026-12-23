/**
 * A folder of papers opened as one project: a paper in a subfolder is typeset from its own folder
 * (docs/03 "A document in a subfolder"), and the window keeps the folder that was opened.
 *
 *   npm run e2e:paper -w @texforge/app
 */
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import * as mupdf from 'mupdf';
import type { Page } from 'playwright-core';
import type { EditorProbe } from '../../../editor/src/pane.ts';
import { App, REPO, sleep, waitUntil, type Recorded } from './harness.ts';

const BIB = (key: string, title: string): string => `@article{${key},
  author  = {Lee, Mina},
  title   = {${title}},
  journal = {Journal of Samples},
  year    = {2021}
}
`;

const FILES: Record<string, string> = {
  'shared/macros.tex': '\\newcommand{\\sharedwords}{Words from the shared folder}\n',
  'shared/refs.bib': BIB('shared2020', 'A shared entry'),
  'papers/one/main.tex': `\\documentclass{article}
\\usepackage{graphicx}
\\usepackage[backend=biber,style=authoryear]{biblatex}
\\addbibresource{references.bib}
\\input{../../shared/macros}
\\begin{document}
\\section{First}
\\sharedwords{} in \\parencite{one2021}.
\\input{part}
\\includegraphics[width=2cm]{picture.png}
\\printbibliography
\\end{document}
`,
  'papers/one/part.tex': '\\section{In a part}\nThe part says \\parencite{one2021}.\n',
  'papers/one/references.bib': BIB('one2021', 'Beside the paper'),
  'papers/two/main.tex': `\\documentclass{article}
\\input{../../shared/macros}
\\begin{document}
\\sharedwords{} as \\cite{shared2020} says.
\\nocite{*}
\\bibliographystyle{plain}
\\bibliography{../../shared/refs}
\\end{document}
`,
};

let tmp = '';
let top = '';
let a: App;

type ViewerEl = HTMLElement & {
  texforgeViewer: {
    controller: {
      textOf(i: number): Promise<Array<{ text: string }> | null>;
      findOnPage(i: number, text: string): Promise<[number, number, number, number] | null>;
      hitRect(i: number, box: number[]): [number, number, number, number] | null;
    };
  };
};
// composed here, in Node: the page's CSP would refuse a `new Function` of its own
const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const viewer = <T>(p: Page, fn: (v: ViewerEl['texforgeViewer'], arg: never) => T | Promise<T>, arg?: unknown): Promise<T> =>
  p.locator('body').evaluate(compose(`return (${fn.toString()})([...document.querySelectorAll('*')].find((e) => e.texforgeViewer).texforgeViewer, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

const file = (): Promise<string | null> => probe(a.page, (ed) => ed.file()).catch(() => null);
const line = (): Promise<number> => probe(a.page, (ed) => ed.line());
const text = (): Promise<string> => probe(a.page, (ed) => ed.text());
const phase = (): Promise<string | null> => a.page.getByTestId('status-phase').getAttribute('data-phase');
const shownDocument = (): Promise<string | null> => a.page.getByTestId('status-engine').getAttribute('data-document');
/** The words of the pages now held, as one line. */
const pageText = async (): Promise<string> => {
  const pages = await a.page.getByTestId('viewer-page').count();
  let out = '';
  for (let i = 0; i < pages; i++) out += ` ${await viewer(a.page, async (v, k: number) => ((await v.controller.textOf(k)) ?? []).map((l) => l.text).join(' '), i).catch(() => '')}`;
  return out.replace(/\s+/g, ' ');
};
/** Errors and warnings in Problems (ChkTeX's hints apart). */
const problems = (): Promise<string[]> =>
  a.page.locator('[data-testid="problem"].error:not(.lint), [data-testid="problem"].warning:not(.lint)').evaluateAll((es) => es.map((e) => `${e.getAttribute('data-file')}:${e.getAttribute('data-line')} ${e.querySelector('[data-testid="problem-message"]')?.textContent ?? ''}`));

/** Open `rel` from the file list, as the user does: its folders first. */
async function show(rel: string): Promise<void> {
  const entry = a.page.locator(`[data-testid="file-entry"][data-path="${rel}"]`);
  if (!(await entry.isVisible())) {
    if (!(await a.page.locator('[data-testid="folder-entry"]').first().isVisible())) await a.clickMenu('show-files');
    const parts = rel.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      const folder = a.page.locator(`[data-testid="folder-entry"][data-path="${parts.slice(0, i).join('/')}"]`);
      if ((await folder.getAttribute('aria-expanded')) !== 'true') await folder.click();
    }
  }
  await entry.click();
  await waitUntil(`${rel} in the editor`, async () => (await file()) === rel, 30_000);
}

/** The document `rel` is typeset and at rest, and its pages have `words`. */
async function typeset(rel: string, words: RegExp, timeout = 180_000): Promise<void> {
  await waitUntil(`${rel} typeset with ${words}`, async () => (await shownDocument()) === rel && (await phase()) === 'settled' && words.test(await pageText()), timeout).catch(async (e: Error) => {
    throw new Error(`${e.message}: ${await shownDocument()}, ${await phase()}, ${JSON.stringify(await problems())}, ${await pageText()}`);
  });
}

/** Answer the next save dialog of `purpose` with `answer`; gives the place it proposed once asked. */
async function saveAs(purpose: string, answer: string): Promise<() => Promise<string>> {
  await a.app.evaluate(
    (_e, [want, out]) => {
      const g = globalThis as unknown as { texforgePathSeam: (p: string, o: { defaultPath?: string }) => unknown; __offered: string };
      const was = g.texforgePathSeam;
      g.__offered = '';
      g.texforgePathSeam = (p, options) => {
        if (p !== want) return was(p, options);
        g.__offered = options.defaultPath ?? '';
        return out;
      };
    },
    [purpose, answer] as const,
  );
  return () => a.app.evaluate(() => (globalThis as unknown as { __offered: string }).__offered);
}

/** What completion offers for `typed`, put at the end of the line `after`; the text is left as it was. */
async function offered(after: string, typed: string): Promise<string[]> {
  const was = await text();
  const at = was.indexOf(after) + after.length;
  assert.ok(at >= after.length, `“${after}” in the editor`);
  await a.page.getByTestId('editor-text').focus();
  await probe(a.page, (ed, p: number) => ed.select(p), at);
  await a.page.keyboard.type(` ${typed}`, { delay: 30 });
  const labels = a.page.locator('.cm-tooltip-autocomplete .cm-completionLabel');
  await waitUntil(`completion for ${typed}`, async () => (await labels.count()) > 0, 20_000);
  const got = await labels.allTextContents();
  await a.page.keyboard.press('Escape');
  for (let i = 0; i < 20 && (await text()) !== was; i++) await a.page.keyboard.press('Meta+z');
  assert.equal(await text(), was, 'the text as it was');
  return got;
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-paper-')));
  top = path.join(tmp, 'papers-folder');
  for (const [rel, content] of Object.entries(FILES)) {
    await mkdir(path.dirname(path.join(top, rel)), { recursive: true });
    await writeFile(path.join(top, rel), content);
  }
  await copyFile(path.join(REPO, 'corpus/graphics/figures/field.png'), path.join(top, 'papers/one/picture.png'));
  a = await App.launch({ userData: path.join(tmp, 'user-data'), warmFormats: true, settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } } });
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('a paper in a subfolder: its .bib, its parts and its picture are found, with no problem', async () => {
  await a.path('open-folder', top);
  await a.clickMenu('open-folder');
  await a.page.getByTestId('file-entry').or(a.page.getByTestId('folder-entry')).first().waitFor({ state: 'attached', timeout: 60_000 });
  await show('papers/one/main.tex');
  await typeset('papers/one/main.tex', /The part says \(Lee 2021\)/);
  const words = await pageText();
  assert.match(words, /Words from the shared folder in \(Lee 2021\)/);
  assert.match(words, /Beside the paper/);
  assert.deepEqual(await problems(), []);
});

test('completion offers the keys, and names files from the paper’s folder', async () => {
  const keys = await offered('\\section{First}', '\\parencite{');
  assert.ok(keys.includes('one2021'), `keys: ${keys.join(', ')}`);
  const files = await offered('\\section{First}', '\\input{');
  assert.ok(files.includes('part') && files.includes('../../shared/macros'), `files: ${files.join(', ')}`);
});

test('a click on the page opens the part at its line; a mistake there is listed under its path', async () => {
  const click = await viewer(a.page, async (v) => {
    const found = (await v.controller.findOnPage(0, 'The part says'))!;
    const box = (window as unknown as { __tf: { lastPage: Record<number, { box: number[] }> } }).__tf.lastPage[0]!.box;
    const page = v.controller.hitRect(0, box)!;
    const zoom = document.querySelector('[data-testid="viewer-page"][data-index="0"]')!.getBoundingClientRect().width / (page[2] - page[0]);
    return { x: ((found[0] + found[2]) / 2) * zoom, y: ((found[1] + found[3]) / 2) * zoom };
  });
  await a.page.locator('[data-testid="viewer-page"][data-index="0"]').click({ position: click, modifiers: ['Meta'] });
  await waitUntil('part.tex at the line', async () => (await file()) === 'papers/one/part.tex' && (await line()) === 2, 20_000);

  // Show Cursor in Preview from the part
  const mark = await a.logLength();
  await a.clickMenu('forward-search');
  await waitUntil('the place in the preview', async () => (await a.log(mark)).some((r: Recorded) => r.type === 'forward' && r.dir === 'in' && (r.m as { hits?: unknown[] }).hits!.length > 0), 10_000);

  // typed, not saved
  await a.page.getByTestId('editor-text').focus();
  await probe(a.page, (ed) => ed.select(ed.pos(2, 1) + 'The part says \\parencite{one2021}.'.length));
  await a.page.keyboard.insertText('\n\\nosuchthing');
  const row = a.page.locator('[data-testid="problem"].error[data-file="papers/one/part.tex"]');
  await waitUntil('the mistake in Problems', async () => (await row.count()) === 1, 60_000);
  assert.equal(await row.getAttribute('data-line'), '3');
  await show('papers/one/main.tex');
  await a.clickMenu('show-problems');
  await row.getByTestId('problem-where').click();
  await waitUntil('there again', async () => (await file()) === 'papers/one/part.tex' && (await line()) === 3, 10_000);
  // and the log's own link, which names the file as TeX does, from the paper's folder
  await show('papers/one/main.tex');
  await a.clickMenu('show-problems');
  await row.getByTestId('problem-show-log').click();
  await a.page.getByTestId('log-link').filter({ hasText: 'papers/one/part.tex:3' }).first().click();
  await waitUntil('there from the log', async () => (await file()) === 'papers/one/part.tex' && (await line()) === 3, 10_000);
  await a.page.getByTestId('log-close').click();
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('Problems clear', async () => (await problems()).length === 0 && (await phase()) === 'settled', 60_000);
});

test('Extract Cited References and Export PDF propose the paper’s folder', async () => {
  const bib = path.join(tmp, 'cited.bib');
  const offeredBib = await saveAs('extract-bib', bib);
  await a.clickMenu('cmd:bib.extract-cited');
  await waitUntil('the new .bib', async () => (await readFile(bib, 'utf8').catch(() => '')).includes('@article{one2021'), 30_000);
  assert.equal(await offeredBib(), path.join(top, 'papers/one/references-cited.bib'));

  const pdf = path.join(tmp, 'one.pdf');
  const offeredPdf = await saveAs('export', pdf);
  await a.clickMenu('export-pdf');
  await waitUntil('the PDF', async () => (await readFile(pdf).catch(() => null))?.includes('%%EOF') === true, 120_000);
  assert.equal(await offeredPdf(), path.join(top, 'papers/one/main.pdf'));
  const doc = mupdf.Document.openDocument(await readFile(pdf), 'application/pdf');
  assert.match(doc.loadPage(0).toStructuredText('').asText().replace(/\s+/g, ' '), /The part says \(Lee 2021\)/);
});

test('the bibliography panel lists the .bib beside the paper', async () => {
  const panel = (): Page | undefined => a.app.windows().find((w) => w.url().endsWith('/bib-panel.html'));
  await a.clickMenu('cmd:insert.bibliography');
  await waitUntil('the panel window', async () => panel() !== undefined, 10_000);
  const entries = panel()!.locator('[data-testid="bib-entry"]');
  // (the other paper's .bib is listed too: the editor asks for the names of every file in the project)
  await waitUntil('the entry', async () => (await entries.and(panel()!.locator('[data-key="one2021"]')).count()) === 1, 20_000);
  await a.clickMenu('cmd:insert.bibliography');
  await waitUntil('the panel closed', async () => !(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.webContents.getURL().endsWith('/bib-panel.html')))), 10_000);
});

test('the other paper’s tab typesets that one, and a .bib saved in the shared folder reaches it', async () => {
  await show('papers/two/main.tex');
  await typeset('papers/two/main.tex', /as \[1\] says/);
  assert.match(await pageText(), /Words from the shared folder.*A shared entry/);
  assert.deepEqual(await problems(), []);
  const keys = await offered('says.', '\\cite{');
  assert.ok(keys.includes('shared2020'), `keys: ${keys.join(', ')}`);

  await show('shared/refs.bib');
  await a.page.getByTestId('editor-text').focus();
  await probe(a.page, (ed) => ed.select(ed.text().length));
  await a.page.keyboard.insertText(BIB('added2026', 'Added while open'));
  await a.clickMenu('save');
  await waitUntil('refs.bib saved', async () => (await readFile(path.join(top, 'shared/refs.bib'), 'utf8')).includes('added2026'), 10_000);
  await typeset('papers/two/main.tex', /Added while open/, 60_000);
  assert.deepEqual(await problems(), []);

  // and back: the first paper, from its own folder again
  await show('papers/one/main.tex');
  await typeset('papers/one/main.tex', /The part says \(Lee 2021\)/, 60_000);
  assert.deepEqual(await problems(), []);
});

test('Inline Bibliography in a paper that names a shared .bib', async () => {
  await show('papers/two/main.tex');
  await typeset('papers/two/main.tex', /Added while open/, 60_000);
  await a.clickMenu('cmd:bib.inline');
  await waitUntil('the bibliography in the text', async () => (await text()).includes('\\begin{thebibliography}'), 30_000);
  await sleep(500);
  await typeset('papers/two/main.tex', /Added while open/, 60_000);
  assert.deepEqual(await problems(), []);
});
