/**
 * A project's `refs.bib` that is a symbolic link to a `.bib` file outside the project, in the real
 * application, with the user setting `bib.treatLinkedAsProject` off (the default) and on (main/
 * linked-bib.ts). Off: as before — Rename lists the file apart and unticked, Add Entry from DOI or
 * arXiv… offers the clipboard, and a document window cannot turn the setting on. On (set in
 * settings.json by hand, as only the user can): Rename ticks it and main writes its target without
 * asking, Add Entry (the lookup answered by the test seam) puts the entry in its buffer, and Save
 * writes the target, the link still a link. Off again: the editor still saves through the link.
 *
 * Made-up files in a scratch folder; hidden window, scratch user data.
 *
 *   npm run e2e:bib-linked -w @texforge/app
 */

import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, '../../../editor/test/bib/lookup');
const DOI = 'https://doi.org/10.1073/pnas.36.1.48';

let tmp = '';
let proj = '';
let library = '';
let userData = '';
let a: App;

const MAIN = String.raw`\documentclass{article}
\begin{document}
Conventions \cite{quill2019} are made up. HERE
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;
const SHARED = `@book{quill2019,
\tauthor = {Quill, Ada},
\ttitle = {A Made-Up Book},
\tyear = 2019,
\tpublisher = {Nowhere Press},
}
`;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const tools = <T>(p: Page, body: string, arg?: unknown): Promise<T> =>
  p.getByTestId('find-panel').evaluate(compose(`const t = el.texforgeTools; ${body}`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

type Api = { texforge: { settings: { set(p: unknown): Promise<unknown> }; rename: { bibliographies(n: string[]): Promise<Array<{ status: string; path: string | null }>> } } };
/** What main says of `\bibliography{refs}` now. */
const refsStatus = (): Promise<{ status: string; path: string | null } | undefined> =>
  a.page.evaluate(async () => (await (window as unknown as Api).texforge.rename.bibliographies(['refs']))[0]);
const target = (): Promise<string> => readFile(path.join(library, 'shared.bib'), 'utf8');
const stillALink = async (): Promise<boolean> => (await lstat(path.join(proj, 'refs.bib'))).isSymbolicLink();

/** The setting, by hand in settings.json, as the user would; then main says so. */
async function setLinked(on: boolean): Promise<void> {
  const file = path.join(userData, 'settings.json');
  const s = JSON.parse(await readFile(file, 'utf8')) as Record<string, Record<string, unknown>>;
  s.bib = { ...(s.bib ?? {}), treatLinkedAsProject: on };
  await writeFile(file, JSON.stringify(s, null, 2));
  await waitUntil(`main sees treatLinkedAsProject ${on}`, async () => (await refsStatus())?.status === (on ? 'inside' : 'outside'), 15_000);
}

async function openFile(file: string): Promise<void> {
  const p = a.page;
  if (!(await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).isVisible())) await a.clickMenu('show-files');
  await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).click();
  await waitUntil(`${file} in the editor`, async () => (await probe(p, (ed) => ed.file()).catch(() => null)) === file, 30_000);
}

async function cursorAt(text: string, offset = 0): Promise<void> {
  const p = a.page;
  const at = (await probe(p, (ed) => ed.text())).indexOf(text) + offset;
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), at);
}

/** Rename's dialog on the citation at the cursor, with its places found. */
async function openRename(): Promise<void> {
  const p = a.page;
  await p.keyboard.press('F2');
  await p.getByTestId('rename-dialog').waitFor({ state: 'visible' });
  await waitUntil('the places found', async () => (await p.getByTestId('rename-summary').getAttribute('data-changes')) !== null, 30_000);
}

async function fetchEntry(): Promise<void> {
  const p = a.page;
  await a.clickMenu('cmd:bib.add-from-id');
  await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'visible' });
  await p.getByTestId('bib-fetch-input').fill('10.1073/pnas.36.1.48');
  await p.getByTestId('bib-fetch-go').click();
  await p.getByTestId('bib-fetch-preview').waitFor({ state: 'visible', timeout: 15_000 });
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-bib-linked-')));
  proj = path.join(tmp, 'paper');
  library = path.join(tmp, 'library');
  userData = path.join(tmp, 'user-data');
  await mkdir(proj, { recursive: true });
  await mkdir(library, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(library, 'shared.bib'), SHARED);
  await symlink(path.join(library, 'shared.bib'), path.join(proj, 'refs.bib'));
  a = await App.launch({ userData, settings: { editor: { autosave: 'off', spellcheck: false, wrap: { mode: 'soft', column: 80 } } } });
  const body = await readFile(path.join(FIXTURES, 'crossref-nash1950.bib'), 'utf8');
  await a.app.evaluate((_e, [url, text]) => {
    const g = globalThis as unknown as Record<string, unknown>;
    g.texforgeLookupSeam = (u: string) => (u === url ? { status: 200, body: text } : 'offline');
  }, [DOI, body] as const);
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('off (the default): outside for Rename and Add Entry, as before; the window cannot turn it on', async () => {
  const p = a.page;
  assert.equal((await refsStatus())?.status, 'outside');
  await p.evaluate(() => (window as unknown as Api).texforge.settings.set({ bib: { treatLinkedAsProject: true } }));
  assert.equal((await refsStatus())?.status, 'outside', 'a document window’s settings patch changes nothing');

  await cursorAt('\\cite{quill2019}', '\\cite{qu'.length);
  await openRename();
  const outside = p.locator('[data-testid=rename-file][data-place=outside]');
  assert.equal(await outside.getAttribute('data-path'), path.join(library, 'shared.bib'));
  assert.equal(await outside.getByTestId('rename-tick').isChecked(), false, 'apart and unticked');
  assert.equal(await p.locator('[data-testid=rename-file][data-path="refs.bib"]').count(), 0);
  await p.getByTestId('rename-cancel').click();
  await p.getByTestId('rename-dialog').waitFor({ state: 'hidden' });

  await cursorAt('HERE');
  await fetchEntry();
  assert.match(await p.getByTestId('bib-fetch-note').innerText(), /outside the project folder, where TeXforge does not write: the entry goes on the clipboard/);
  await p.getByTestId('bib-fetch-cancel').click();
  await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'hidden' });
  assert.equal(await target(), SHARED);
});

test('on: Rename ticks it and main writes the target without asking; Add Entry fills its buffer; Save writes the target, the link kept', async () => {
  const p = a.page;
  await setLinked(true);
  assert.deepEqual(await refsStatus(), { name: 'refs', status: 'inside', path: 'refs.bib' });

  // Rename, refs.bib not open: main's replace writes the file the link points to
  await openFile('main.tex');
  await cursorAt('\\cite{quill2019}', '\\cite{qu'.length);
  await openRename();
  const linked = p.locator('[data-testid=rename-file][data-path="refs.bib"]');
  assert.equal(await linked.getAttribute('data-place'), 'project');
  assert.equal(await linked.getByTestId('rename-tick').isChecked(), true, 'ticked like the project’s own');
  assert.equal(await p.locator('[data-testid=rename-file][data-place=outside]').count(), 0);
  await p.getByTestId('rename-key-input').fill('quill2019book');
  await waitUntil('the check', async () => (await tools<string | null>(p, 'return t.rename.state.check && t.rename.state.check.key;')) === 'quill2019book', 15_000);
  const asked = (await a.prompts()).length;
  await p.getByTestId('rename-go').click();
  await waitUntil('the outcome', async () => (await p.getByTestId('rename-outcome').getAttribute('data-changed')) === '2', 15_000);
  assert.equal((await a.prompts()).slice(asked).filter((q) => q.purpose === 'rename-outside').length, 0, 'no question');
  assert.equal(await target(), SHARED.replace('quill2019', 'quill2019book'));
  assert.ok(await stillALink(), 'the link is still a link');
  await p.getByTestId('rename-cancel').click();
  await p.getByTestId('rename-dialog').waitFor({ state: 'hidden' });

  // Add Entry from a .tex: into refs.bib's buffer, not the clipboard
  await cursorAt('HERE');
  await fetchEntry();
  assert.equal(await p.getByTestId('bib-fetch-note').innerText(), 'Goes at the end of refs.bib, opened in a tab (save it as usual); \\cite{nash1950equilibrium} goes at the cursor.');
  await p.getByTestId('bib-fetch-add').click();
  await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'hidden' });
  await waitUntil('the notice', async () => (await p.getByTestId('notice').allInnerTexts()).some((t) => t.includes('nash1950equilibrium is added to refs.bib (not saved yet)')), 15_000);
  await openFile('refs.bib');
  assert.match(await probe(p, (ed) => ed.text()), /@article\{nash1950equilibrium,/);
  assert.equal(await probe(p, (ed) => ed.dirty()), true);
  assert.doesNotMatch(await target(), /nash1950equilibrium/, 'not saved yet');

  // Save: the target written, the link kept
  await a.clickMenu('save');
  await waitUntil('saved through the link', async () => /@article\{nash1950equilibrium,/.test(await target()), 10_000);
  assert.ok(await stillALink(), 'the link is still a link');
});

test('off again: the editor still opens and saves through the link, as before', async () => {
  const p = a.page;
  await setLinked(false);
  await openFile('refs.bib');
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), 0);
  await p.keyboard.type('% saved with the setting off\n');
  await a.clickMenu('save');
  await waitUntil('saved through the link', async () => (await target()).startsWith('% saved with the setting off\n'), 10_000);
  assert.ok(await stillALink(), 'the link is still a link');
});
