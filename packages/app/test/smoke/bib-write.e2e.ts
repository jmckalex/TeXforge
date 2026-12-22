/**
 * Writing entries in a `.bib` file, in the built app (docs/09 §7, "Writing entries"; help
 * "Writing entries"), with made-up references in a scratch project and data folder, the window
 * hidden:
 *
 *   template    `@article` and Tab writes the type's template in the file's layout; Tab past the
 *               last value with the key empty makes the key, not one another file has; Return
 *               does the same as Tab (after an open completion list takes it)
 *   completion  `@` offers the types; in `author`, the names the project's `.bib` files use
 *   paste       a pasted entry is laid out, its taken key made anew; Paste as Is puts it back
 *   tidy, sort  Edit → BibTeX → Tidy File and Sort Entries, each one undo step
 *   make key    an uncited key is changed in place; a cited one opens Rename with the new key
 *   new entry   Edit → BibTeX → New Entry: the template after the entry at the cursor, Tab
 *               through its fields, the key from the patterns set, one undo; Other Type… offers
 *               the types
 *
 *   npm run e2e:bib-write -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, sleep, waitUntil } from './harness.ts';

let tmp = '';
let proj = '';
let a: App;

const MAIN = String.raw`\documentclass{article}
\begin{document}
Conventions \cite{lewis69} are equilibria \cite{nash1950equilibrium}.
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;

const REFS = `@article{nash1950equilibrium,
  author  = {Nash, John F.},
  title   = {Equilibrium Points in n-Person Games},
  journal = {Proceedings of the National Academy of Sciences},
  year    = {1950},
}

@book{lewis69,
  author    = {Lewis, David},
  title     = {Convention: A Philosophical Study},
  year      = {1969},
  publisher = {Harvard University Press},
}

@book{S96,
author={Skyrms, Brian},
    title = {Evolution of the Social Contract},
  year = {1996},
  publisher={Cambridge University Press}
}
`;

/** Another file of the project: its keys are taken too. */
const OTHER = `@book{skyrms2010signals,
  author = {Skyrms, Brian},
  title = {Signals},
  year = {2010},
}
`;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const text = (): Promise<string> => probe(a.page, (ed) => ed.text());
const options = (): Promise<string[]> => a.page.locator('.cm-tooltip-autocomplete li .cm-completionLabel').allTextContents();
const notice = (id: string) => a.page.locator(`[data-testid="notice"][data-id="${id}"]`);

async function openFile(file: string): Promise<void> {
  const p = a.page;
  if (!(await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).isVisible())) await a.clickMenu('show-files');
  await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).click();
  await waitUntil(`${file} in the editor`, async () => (await probe(p, (ed) => ed.file()).catch(() => null)) === file, 30_000);
}

/** The cursor at `at` in the editor, focused. */
async function cursorAt(at: number): Promise<void> {
  await a.page.getByTestId('editor-text').focus();
  await probe(a.page, (ed, x: number) => ed.select(x), at);
}

async function undoTo(t: string): Promise<void> {
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await text()) === t, 5000);
}

/** A paste in the editor with this text (a synthetic event: the computer's clipboard is not touched). */
async function paste(s: string): Promise<void> {
  await a.page.getByTestId('editor-text').evaluate((el, d) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', d);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, s);
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-bib-write-')));
  proj = path.join(tmp, 'paper');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'refs.bib'), REFS);
  await writeFile(path.join(proj, 'other.bib'), OTHER);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), warmFormats: true, settings: { editor: { autosave: 'off' } } });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
  await openFile('refs.bib');
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('@ offers the types; @article and Tab writes its template; the key is made at its end', async () => {
  const p = a.page;
  const before = await text();
  await cursorAt(before.length);
  await p.keyboard.press('Enter');
  await p.keyboard.type('@');
  await waitUntil('the types offered', async () => (await options()).includes('@article'), 10_000);
  assert.ok((await options()).includes('@book'));
  await p.keyboard.type('article');
  await p.keyboard.press('Escape');
  await p.keyboard.press('Tab');
  const start = before.length + 1;
  await waitUntil('the template', async () => (await text()).slice(start) === '@article{,\n  author  = {},\n  title   = {},\n  journal = {},\n  year    = {},\n}');
  assert.equal(await probe(p, (ed) => ed.cursor()), start + '@article{'.length, 'the cursor at the key');
  await p.keyboard.press('Tab');
  // in author: the names the project's .bib files use
  await p.keyboard.type('Sky');
  await waitUntil('the names offered', async () => (await options()).includes('Skyrms, Brian'), 10_000);
  await sleep(300); // completion ignores Return just after the list changes
  await p.keyboard.press('Enter');
  await p.keyboard.press('Tab');
  await p.keyboard.type('Signals and Their Kin');
  await p.keyboard.press('Tab');
  await p.keyboard.press('Tab'); // journal left empty
  await p.keyboard.type('2010');
  await p.keyboard.press('Tab');
  // skyrms2010signals is other.bib's
  await waitUntil('the key made', async () => (await text()).slice(start).startsWith('@article{skyrms2010signalsb,\n  author  = {Skyrms, Brian},'), 10_000).catch(async (e) => {
    throw new Error(`${(e as Error).message}: ${JSON.stringify((await text()).slice(start))}`);
  });
  for (let i = 0; i < 30 && (await text()) !== before; i++) await p.keyboard.press('Meta+z');
  assert.equal(await text(), before, 'undo takes it all back');
});

test('Return in the template does what Tab does: the name chosen from the list first, then value to value; past the last the key is made', async () => {
  const p = a.page;
  const live = (): Promise<number> => p.locator('.cm-tf-fields-live').count();
  const before = await text();
  await cursorAt(before.length);
  await p.keyboard.press('Enter');
  await p.keyboard.type('@article');
  await p.keyboard.press('Escape');
  await p.keyboard.press('Tab');
  const start = before.length + 1;
  await waitUntil('the template', async () => (await text()).slice(start) === '@article{,\n  author  = {},\n  title   = {},\n  journal = {},\n  year    = {},\n}');
  await p.keyboard.press('Enter'); // past the key, left empty
  await p.keyboard.type('Sky');
  await waitUntil('the names offered', async () => (await options()).includes('Skyrms, Brian'), 10_000);
  await sleep(300); // completion ignores Return just after the list changes
  await p.keyboard.press('Enter');
  await waitUntil('the name taken', async () => (await text()).slice(start).includes('author  = {Skyrms, Brian},'), 5000);
  assert.equal(await live(), 1, 'still in the author field');
  await p.keyboard.press('Enter');
  await p.keyboard.type('Qwerty Signals');
  await p.keyboard.press('Enter');
  await p.keyboard.press('Enter'); // journal left empty
  await p.keyboard.type('1888');
  await p.keyboard.press('Enter');
  await waitUntil('the key made', async () => (await text()).slice(start).startsWith('@article{skyrms1888qwerty,\n  author  = {Skyrms, Brian},\n  title   = {Qwerty Signals},\n  journal = {},\n  year    = {1888},\n}'), 10_000).catch(async (e) => {
    throw new Error(`${(e as Error).message}: ${JSON.stringify((await text()).slice(start))}`);
  });
  assert.equal(await live(), 0, 'the fields ended');
  assert.equal(await probe(p, (ed) => ed.cursor()), (await text()).length, 'the cursor after the entry');
  for (let i = 0; i < 30 && (await text()) !== before; i++) await p.keyboard.press('Meta+z');
  assert.equal(await text(), before, 'undo takes it all back');
});

test('a pasted entry is laid out, its taken key made anew; Paste as Is puts it as copied', async () => {
  const before = await text();
  await cursorAt(before.length);
  const copied = '@article{nash1950equilibrium,\n  title={Non-cooperative games},\n  author={Nash, John},\n  journal={Annals of Mathematics},\n  pages={286--295},\n  year={1951},\n  publisher={JSTOR}\n}';
  await paste(copied);
  await waitUntil('laid out', async () => (await text()).includes('@article{nash1951noncooperative,\n  author    = {Nash, John},\n  title     = {Non-cooperative games},\n  journal   = {Annals of Mathematics},\n  year      = {1951},\n  publisher = {JSTOR},\n  pages     = {286--295},\n}'), 10_000);
  await waitUntil('the notice', async () => (await notice('bib-write').count()) === 1, 5000);
  assert.match((await notice('bib-write').textContent()) ?? '', /nash1950equilibrium was taken/);
  await a.page.getByTestId('paste-bib-as-is').click();
  await waitUntil('as copied', async () => (await text()) === before + copied, 5000);
  await undoTo(before);
});

test('Tidy File and Sort Entries: the file’s layout, each one undo step', async () => {
  const before = await text();
  await cursorAt(10);
  // S96 written by hand, the others as the file usually is
  await a.clickMenu('cmd:bib.tidy-file');
  await waitUntil('tidied', async () => (await text()).includes('@book{S96,\n  author    = {Skyrms, Brian},\n  title     = {Evolution of the Social Contract},\n  year      = {1996},\n  publisher = {Cambridge University Press},\n}'), 5000);
  assert.match((await notice('bib-write').textContent()) ?? '', /Tidied 1 of 3 entries/);
  const tidied = await text();
  await a.clickMenu('cmd:bib.sort-key');
  await waitUntil('sorted by key', async () => {
    const t = await text();
    return t.indexOf('@book{lewis69') < t.indexOf('@article{nash1950') && t.indexOf('@article{nash1950') < t.indexOf('@book{S96');
  }, 5000);
  assert.match((await notice('bib-write').textContent()) ?? '', /Sorted 3 entries by key/);
  const t1 = await text();
  // by year, they are as they were
  await a.clickMenu('cmd:bib.sort-year');
  await waitUntil('sorted by year', async () => (await text()) === tidied, 5000);
  await a.clickMenu('cmd:bib.sort-year');
  await waitUntil('in order already', async () => /in order by year and author already/.test((await notice('bib-write').textContent()) ?? ''), 5000);
  await undoTo(t1);
  await undoTo(tidied);
  await undoTo(before);
});

test('Make Key: an uncited key changed in place; a cited one through Rename, the new key filled in', async () => {
  const p = a.page;
  const before = await text();
  await cursorAt(before.indexOf('@book{S96') + 3);
  await a.clickMenu('cmd:bib.make-key');
  await waitUntil('the key made', async () => (await text()).includes('@book{skyrms1996evolution,'), 15_000);
  await undoTo(before);
  await cursorAt(before.indexOf('@book{lewis69') + 3);
  await a.clickMenu('cmd:bib.make-key');
  await p.getByTestId('rename-dialog').waitFor({ state: 'visible', timeout: 15_000 });
  assert.equal(await p.getByTestId('rename-key-input').inputValue(), 'lewis1969convention');
  await p.getByTestId('rename-cancel').click();
  await p.getByTestId('rename-dialog').waitFor({ state: 'hidden' });
  assert.equal(await text(), before, 'nothing changed until Rename is pressed');
  // outside a .bib file the commands say so
  await openFile('main.tex');
  await a.clickMenu('cmd:bib.tidy-file');
  await waitUntil('said so', async () => /\.bib file/.test((await notice('bib-write').textContent().catch(() => '')) ?? ''), 5000);
});

test('Edit → BibTeX → New Entry: after the entry at the cursor, Tab through it, the key from the patterns, one undo', async () => {
  const p = a.page;
  // the submenu: the types, then Other Type…, first in Edit → BibTeX
  const labels = await a.app.evaluate(({ Menu }) => {
    const bib = Menu.getApplicationMenu()?.items.find((m) => m.label === 'Edit')?.submenu?.items.find((m) => m.label === 'BibTeX');
    const first = bib?.submenu?.items[0];
    return { first: first?.label, items: first?.submenu?.items.map((m) => (m.type === 'separator' ? '-' : m.label)) ?? [] };
  });
  assert.equal(labels.first, 'New Entry');
  assert.deepEqual(labels.items.slice(0, 3), ['@article', '@book', '@incollection']);
  assert.deepEqual(labels.items.slice(-2), ['-', 'Other Type…']);
  await openFile('refs.bib');
  const before = await text();
  const end = before.indexOf('}\n\n@book{lewis69') + 1;
  const start = end + 2;
  const template = '@article{,\n  author  = {},\n  title   = {},\n  journal = {},\n  year    = {},\n}';
  const written = `${before.slice(0, end)}\n\n${template}${before.slice(end)}`;
  await cursorAt(before.indexOf('Equilibrium'));
  await a.clickMenu('cmd:bib.new-entry.article');
  await waitUntil('the template after the entry', async () => (await text()) === written, 5000);
  assert.equal(await probe(p, (ed) => ed.cursor()), start + '@article{'.length, 'the cursor at the key');
  await undoTo(before);
  // a key pattern of its own (the window hears of settings.json's change)
  const file = path.join(tmp, 'user-data', 'settings.json');
  const settings = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  await writeFile(file, JSON.stringify({ ...settings, bib: { keyPattern: '%A:%y' } }, null, 2));
  let key = '';
  await waitUntil('the key from the pattern', async () => {
    await cursorAt(before.indexOf('Equilibrium'));
    await a.clickMenu('cmd:bib.new-entry.article');
    await waitUntil('the template', async () => (await text()) === written, 5000);
    await p.keyboard.press('Tab');
    assert.equal(await probe(p, (ed) => ed.cursor()), start + template.indexOf('{}') + 1, 'Tab: in author');
    await p.keyboard.type('Skyrms, Brian');
    await p.keyboard.press('Tab');
    await p.keyboard.type('Evolution of the Social Contract');
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab'); // journal left empty
    await p.keyboard.type('1996');
    await p.keyboard.press('Tab');
    await waitUntil('a key made', async () => /^@article\{[^,]+,/.test((await text()).slice(start)), 5000);
    key = /^@article\{([^,]+),/.exec((await text()).slice(start))![1]!;
    if (key === 'Skyrms:1996') return true;
    for (let i = 0; i < 30 && (await text()) !== before; i++) await p.keyboard.press('Meta+z');
    await sleep(500);
    return false;
  }, 20_000).catch((e: Error) => {
    throw new Error(`${e.message}: the last key ${key}`);
  });
  assert.ok((await text()).slice(start).startsWith('@article{Skyrms:1996,\n  author  = {Skyrms, Brian},\n  title   = {Evolution of the Social Contract},\n  journal = {},\n  year    = {1996},\n}\n\n@book{lewis69'));
  for (let i = 0; i < 30 && (await text()) !== before; i++) await p.keyboard.press('Meta+z');
  assert.equal(await text(), before, 'undo takes it all back');
  // Other Type…: @ in the same place, the types offered
  await cursorAt(before.indexOf('Equilibrium'));
  await a.clickMenu('cmd:bib.new-entry.other');
  await waitUntil('the types offered', async () => (await options()).includes('@article'), 10_000);
  assert.equal(await text(), `${before.slice(0, end)}\n\n@${before.slice(end)}`);
  await p.keyboard.press('Escape');
  await undoTo(before);
});
