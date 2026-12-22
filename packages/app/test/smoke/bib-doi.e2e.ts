/**
 * Insert → References → Add Entry from DOI or arXiv… in the real application (docs/09 §7,
 * "Bibliography files"), with nothing sent anywhere: main's request is answered by the test seam
 * `texforgeLookupSeam` (main/bib-fetch.ts) from the answers Crossref and arXiv gave for Nash 1950
 * and hep-th/9711200 (editor/test/bib/lookup/). In a .bib: the entry in the file's layout, after
 * the entry at the cursor, one undo step, and only the ID in the request. In a .tex: the entry at
 * the end of the document's .bib, opened in a tab and not saved, and `\citep{…}` at the cursor.
 * The same paper again: refused, with Cite It and Go to It. No connection, and not an ID: plain
 * words. Patterns for keys set in settings.json (Settings → Bibliography Files): the keys in that
 * form, `b` after one already used.
 *
 * Hidden window, scratch user data.
 *
 *   npm run e2e:bib-doi -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, '../../../editor/test/bib/lookup');

let tmp = '';
let proj = '';
let a: App;
let version = '';

const MAIN = String.raw`\documentclass{article}
\usepackage{natbib}
\begin{document}
Conventions \citep{lewis1969convention} are equilibria. HERE
\bibliographystyle{plainnat}
\bibliography{refs}
\end{document}
`;

const REFS = `% Made-up references for a test.

@book{lewis1969convention,
\tauthor = {Lewis, David},
\ttitle = {Convention: A Philosophical Study},
\tyear = 1969,
\tpublisher = {Harvard University Press},
}

@book{skyrms2010signals,
\tauthor = {Skyrms, Brian},
\ttitle = {Signals: Evolution, Learning, and Information},
\tyear = 2010,
\tpublisher = {Oxford University Press},
}
`;

/** A made-up answer for the DOI that arXiv gives as hep-th/9711200's published version. */
const PUBLISHED = '@article{Maldacena_1999, title={The Large N Limit}, DOI={10.1023/A:1026654312961}, journal={Made-up Journal}, author={Maldacena, Juan}, year={1999}}';

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

async function openFile(file: string): Promise<void> {
  const p = a.page;
  if (!(await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).isVisible())) await a.clickMenu('show-files');
  await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).click();
  await waitUntil(`${file} in the editor`, async () => (await probe(p, (ed) => ed.file()).catch(() => null)) === file, 30_000);
}

/** The seam's answers by address, and the requests it was asked. */
async function answer(replies: Record<string, unknown>): Promise<void> {
  await a.app.evaluate((_e, r) => {
    (globalThis as unknown as { __lookupReplies: unknown }).__lookupReplies = r;
  }, replies);
}
const requests = (): Promise<Array<{ url: string; headers: Record<string, string> }>> =>
  a.app.evaluate(() => (globalThis as unknown as { __lookups: Array<{ url: string; headers: Record<string, string> }> }).__lookups.slice());

const dialog = (p: Page) => ({
  open: async (): Promise<void> => {
    await a.clickMenu('cmd:bib.add-from-id');
    await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'visible' });
  },
  fetch: async (input: string): Promise<void> => {
    await p.getByTestId('bib-fetch-input').fill(input);
    await p.getByTestId('bib-fetch-go').click();
  },
  shown: async (): Promise<void> => {
    await p.getByTestId('bib-fetch-preview').waitFor({ state: 'visible', timeout: 15_000 });
  },
});

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-bib-doi-')));
  proj = path.join(tmp, 'paper');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'refs.bib'), REFS);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', spellcheck: false, wrap: { mode: 'soft', column: 80 } } } });
  version = await a.app.evaluate(({ app }) => app.getVersion());
  await a.app.evaluate(() => {
    const g = globalThis as unknown as Record<string, unknown> & { __lookups: unknown[]; __lookupReplies: Record<string, unknown> };
    g.__lookups = [];
    g.__lookupReplies = {};
    g.texforgeLookupSeam = (url: string, headers: Record<string, string>) => {
      g.__lookups.push({ url, headers });
      return g.__lookupReplies[url] ?? 'offline';
    };
  });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('in a .bib: the entry in the file’s layout after the entry at the cursor, one undo step; only the DOI is sent', async () => {
  const p = a.page;
  const d = dialog(p);
  await answer({ 'https://doi.org/10.1073/pnas.36.1.48': { status: 200, body: await readFile(path.join(FIXTURES, 'crossref-nash1950.bib'), 'utf8') } });
  await openFile('refs.bib');
  const before = await probe(p, (ed) => ed.text());
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), before.indexOf('lewis1969convention'));
  await d.open();
  await p.getByTestId('bib-fetch-input').fill('https://www.pnas.org/doi/10.1073/pnas.36.1.48');
  assert.equal(await p.getByTestId('bib-fetch-hint').innerText(), 'DOI 10.1073/pnas.36.1.48 — only this is sent, to doi.org.');
  await p.getByTestId('bib-fetch-go').click();
  await d.shown();
  const entry = [
    '@article{nash1950equilibrium,',
    '\tauthor = {Nash, John F.},',
    '\ttitle = {Equilibrium points in \\textit{n}-person games},',
    '\tyear = 1950,',
    '\tpublisher = {National Academy of Sciences},',
    '\tjournal = {Proceedings of the National Academy of Sciences},',
    '\tmonth = jan,',
    '\tvolume = 36,',
    '\tnumber = 1,',
    '\tpages = {48--49},',
    '\tdoi = {10.1073/pnas.36.1.48},',
    '}',
  ].join('\n');
  assert.equal(await p.getByTestId('bib-fetch-preview').innerText(), entry);
  assert.equal(await p.getByTestId('bib-fetch-note').innerText(), 'Goes after lewis1969convention.');
  // what went out: the address with the DOI, and two headers naming nothing but TeXforge
  assert.deepEqual(await requests(), [{ url: 'https://doi.org/10.1073/pnas.36.1.48', headers: { 'User-Agent': `TeXforge/${version}`, Accept: 'application/x-bibtex' } }]);
  await p.getByTestId('bib-fetch-add').click();
  await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'hidden' });
  const end = before.indexOf('}\n\n@book{skyrms') + 1;
  assert.equal(await probe(p, (ed) => ed.text()), `${before.slice(0, end)}\n\n${entry}${before.slice(end)}`);
  const sel = await probe(p, (ed) => ed.selection());
  assert.equal((await probe(p, (ed) => ed.text())).slice(sel.anchor, sel.head), 'nash1950equilibrium', 'the new key is selected');
  assert.equal(await probe(p, (ed) => ed.dirty()), true, 'changed in the buffer, not saved');
  assert.equal(await readFile(path.join(proj, 'refs.bib'), 'utf8'), REFS, 'nothing written on disk');
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('one undo takes it out', async () => (await probe(p, (ed) => ed.text())) === before);
});

test('in a .tex: the entry at the end of the document’s .bib, in its tab; \\citep at the cursor', async () => {
  const p = a.page;
  const d = dialog(p);
  await answer({ 'https://export.arxiv.org/api/query?id_list=hep-th/9711200': { status: 200, body: await readFile(path.join(FIXTURES, 'arxiv-maldacena1997.xml'), 'utf8') } });
  await openFile('main.tex');
  const tex = await probe(p, (ed) => ed.text());
  const at = tex.indexOf('HERE');
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), at);
  await d.open();
  await d.fetch('arXiv:hep-th/9711200');
  await d.shown();
  const preview = await p.getByTestId('bib-fetch-preview').innerText();
  assert.match(preview, /^@misc\{maldacena1997large,\n\tauthor = \{Juan M\. Maldacena\},/);
  assert.match(preview, /\teprint = \{hep-th\/9711200\},\n\tarchiveprefix = \{arXiv\},\n\tprimaryclass = \{hep-th\},\n\}$/);
  assert.equal(await p.getByTestId('bib-fetch-note').innerText(), 'Goes at the end of refs.bib, opened in a tab (save it as usual); \\citep{maldacena1997large} goes at the cursor.');
  assert.equal(await p.getByTestId('bib-fetch-other').innerText(), 'Use Published Version');
  await p.getByTestId('bib-fetch-add').click();
  await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'hidden' });
  await waitUntil('back in main.tex with the citation', async () => (await probe(p, (ed) => ed.file())) === 'main.tex' && (await probe(p, (ed) => ed.text())).includes('\\citep{maldacena1997large}HERE'), 15_000);
  assert.equal(await probe(p, (ed) => ed.text()), tex.slice(0, at) + '\\citep{maldacena1997large}' + tex.slice(at));
  await waitUntil('the notice', async () => (await p.getByTestId('notice').allInnerTexts()).some((t) => t.includes('maldacena1997large is added to refs.bib (not saved yet) and cited here.')), 5000);
  // refs.bib: open in a tab, the entry at its end, not saved
  await openFile('refs.bib');
  const bib = await probe(p, (ed) => ed.text());
  assert.equal(bib, `${REFS}\n${preview}\n`);
  assert.equal(await probe(p, (ed) => ed.dirty()), true);
  assert.equal(await readFile(path.join(proj, 'refs.bib'), 'utf8'), REFS, 'nothing written on disk');
});

test('the same paper again: nothing added; Cite It in a .tex, Go to It in a .bib (by the published DOI too)', async () => {
  const p = a.page;
  const d = dialog(p);
  const atom = { status: 200, body: await readFile(path.join(FIXTURES, 'arxiv-maldacena1997.xml'), 'utf8') };
  await answer({ 'https://export.arxiv.org/api/query?id_list=hep-th/9711200v3': atom });
  await openFile('main.tex');
  const tex = await probe(p, (ed) => ed.text());
  const at = tex.indexOf('equilibria') + 'equilibria'.length;
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), at);
  await d.open();
  await d.fetch('https://arxiv.org/abs/hep-th/9711200v3');
  await waitUntil('refused', async () => (await p.getByTestId('bib-fetch-message').innerText()) === 'refs.bib already has this paper, as maldacena1997large: nothing is added.', 15_000);
  assert.equal(await p.getByTestId('bib-fetch-add').isVisible(), false);
  assert.match(await p.getByTestId('bib-fetch-preview').innerText(), /^@misc\{maldacena1997large,/);
  await p.getByTestId('bib-fetch-other').click();
  await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'hidden' });
  await waitUntil('cited', async () => (await probe(p, (ed) => ed.text())) === tex.slice(0, at) + '\\citep{maldacena1997large}' + tex.slice(at));
  // in the .bib, the published version's DOI finds the arXiv entry that names it
  await answer({ 'https://doi.org/10.1023/A%3A1026654312961': { status: 200, body: PUBLISHED } });
  await openFile('refs.bib');
  const bib = await probe(p, (ed) => ed.text());
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), 0);
  await d.open();
  await d.fetch('doi:10.1023/A:1026654312961');
  await waitUntil('refused', async () => (await p.getByTestId('bib-fetch-other').innerText().catch(() => '')) === 'Go to It', 15_000);
  await p.getByTestId('bib-fetch-other').click();
  await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'hidden' });
  await waitUntil('on the key', async () => {
    const s = await probe(p, (ed) => ed.selection());
    return bib.slice(s.anchor, s.head) === 'maldacena1997large';
  });
  assert.equal(await probe(p, (ed) => ed.text()), bib, 'nothing added');
});

test('no connection, and not an ID: plain words, nothing added', async () => {
  const p = a.page;
  const d = dialog(p);
  await answer({});
  const bib = await probe(p, (ed) => ed.text());
  await d.open();
  await d.fetch('Equilibrium points in n-person games');
  await waitUntil('not an ID', async () => (await p.getByTestId('bib-fetch-message').innerText()).startsWith('That is not a DOI or an arXiv ID.'));
  const asked = (await requests()).length;
  await d.fetch('10.1073/pnas.36.1.48');
  await waitUntil('offline', async () => (await p.getByTestId('bib-fetch-message').innerText()) === 'TeXforge could not reach doi.org. Check that this computer is connected to the internet, then try again.', 15_000);
  assert.equal(await p.getByTestId('bib-fetch-message').getAttribute('data-state'), 'error');
  assert.equal((await requests()).length, asked + 1, 'one request, for the DOI; none for the words');
  assert.equal(await p.getByTestId('bib-fetch-preview').isVisible(), false);
  await p.keyboard.press('Escape');
  await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'hidden' });
  assert.equal(await probe(p, (ed) => ed.text()), bib);
});

test('patterns for keys from the settings: Nash:1950, Lewis/Skyrms:1996, and Nash:1950b when Nash:1950 is used', async () => {
  const p = a.page;
  const d = dialog(p);
  const made = (doi: string, author: string, year: string): string => `@article{x, title={A Made-up Paper}, DOI={${doi}}, journal={Made-up Journal}, author={${author}}, year={${year}}}`;
  await answer({
    'https://doi.org/10.1073/pnas.36.1.48': { status: 200, body: await readFile(path.join(FIXTURES, 'crossref-nash1950.bib'), 'utf8') },
    'https://doi.org/10.5555/made-up.2': { status: 200, body: made('10.5555/made-up.2', 'Lewis, David and Skyrms, Brian', '1996') },
    'https://doi.org/10.5555/made-up.3': { status: 200, body: made('10.5555/made-up.3', 'Nash, John', '1950') },
  });
  const file = path.join(tmp, 'user-data', 'settings.json');
  const settings = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  await writeFile(file, JSON.stringify({ ...settings, bib: { keyPattern: '%A:%y', keyPatternTwoAuthors: '%A/%B:%y', keyPatternManyAuthors: '%A/etal:%y' } }, null, 2));
  await openFile('refs.bib');
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), (await probe(p, (ed) => ed.text())).length);
  // the window has the settings once a fetched entry shows the new form
  const keyOf = async (id: string): Promise<string> => {
    await d.open();
    await d.fetch(id);
    await d.shown();
    return /^@\w+\{([^,]*),/.exec(await p.getByTestId('bib-fetch-preview').innerText())?.[1] ?? '';
  };
  await waitUntil('the patterns in use', async () => {
    if ((await keyOf('10.1073/pnas.36.1.48')) === 'Nash:1950') return true;
    await p.keyboard.press('Escape');
    await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'hidden' });
    return false;
  }, 15_000);
  await p.getByTestId('bib-fetch-add').click();
  await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'hidden' });
  assert.match(await probe(p, (ed) => ed.text()), /\n@article\{Nash:1950,\n\tauthor = \{Nash, John F\.\},/);
  assert.equal(await keyOf('10.5555/made-up.2'), 'Lewis/Skyrms:1996');
  await p.keyboard.press('Escape');
  await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'hidden' });
  assert.equal(await keyOf('10.5555/made-up.3'), 'Nash:1950b', 'Nash:1950 is taken');
  await p.keyboard.press('Escape');
  await p.getByTestId('bib-fetch-dialog').waitFor({ state: 'hidden' });
  await writeFile(file, JSON.stringify(settings, null, 2));
});
