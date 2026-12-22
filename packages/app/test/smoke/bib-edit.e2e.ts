/**
 * Editing a `.bib` file in the real application (docs/09 §7, "Bibliography files"): a made-up
 * bibliography opens in the BibTeX mode (its parts coloured by class, hard wrap paused); View →
 * Fold All Entries shows each entry as one line, its columns aligned, and a click opens one;
 * the Outline lists the entries, sorts and filters them, jumps to one and follows typing;
 * opening, folding and saving leave the bytes as they were (CRLF, tabs, odd spacing); and
 * Rename (F2) on a key in the `.bib` still works.
 *
 * Hidden window, scratch user data.
 *
 *   npm run e2e:bib-edit -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';

let tmp = '';
let proj = '';
let a: App;

const MAIN = String.raw`\documentclass{article}
\begin{document}
Conventions \cite{lewis1969convention} are equilibria \cite{nash1950equilibrium}.
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;

const REFS = `% Made-up references for a test.
@string{pnas = "Proceedings of the National Academy of Sciences"}

@article{nash1950equilibrium,
  author  = {Nash, John F.},
  title   = {Equilibrium Points in {$n$}-Person Games},
  journal = pnas,
  year    = 1950,
}

@book{lewis1969convention,
  author    = {Lewis, David},
  title     = {Convention: A Philosophical Study},
  publisher = {Harvard University Press},
  year      = {1969},
}

@book{skyrms2010signals,
  author    = {Skyrms, Brian and Smith, Anna},
  title     = {Signals: Evolution, Learning, and Information},
  year      = {2010},
}

@incollection{vanfraassen1980image,
  author    = {van Fraassen, Bas C. and Nash, John F. and Lewis, David},
  title     = {The Scientific Image, with a Made-up Subtitle Long Enough to Run Past the Right-hand Edge of the Editor},
  booktitle = {Collected Made-up Essays},
  year      = {1980},
}
`;

/** Bytes nothing may change: CRLF, tabs, trailing blanks, an accent, odd spacing, no final line end. */
const ODD = '%  kept as it is\r\n@ARTICLE{g\u00f6del1931,\r\n\tAUTHOR={G\\"{o}del, Kurt}  ,\r\n  TITLE =    "\u00dcber formal unentscheidbare S\u00e4tze",   \r\n\tYEAR=1931}\r\n\r\n\r\n@misc{plain, note = {one line}}';

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const keys = (): Promise<string[]> => a.page.locator('[data-testid=bib-outline-entry]').evaluateAll((rs) => rs.map((r) => r.getAttribute('data-key') ?? ''));

async function openFile(file: string): Promise<void> {
  const p = a.page;
  if (!(await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).isVisible())) await a.clickMenu('show-files');
  await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).click();
  await waitUntil(`${file} in the editor`, async () => (await probe(p, (ed) => ed.file()).catch(() => null)) === file, 30_000);
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-bib-edit-')));
  proj = path.join(tmp, 'paper');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'refs.bib'), REFS);
  await writeFile(path.join(proj, 'odd.bib'), ODD);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), warmFormats: true, settings: { editor: { autosave: 'off', wrap: { mode: 'fill', column: 40 } } } });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('a .bib opens in the BibTeX mode: its parts coloured, hard wrap paused', async () => {
  const p = a.page;
  await openFile('refs.bib');
  await waitUntil('the colours', async () => (await p.locator('.tf-bib-key').count()) >= 4);
  assert.equal(await p.locator('.tf-bib-key').first().innerText(), 'nash1950equilibrium');
  assert.equal(await p.locator('.tf-bib-type').first().innerText(), '@string');
  assert.ok((await p.locator('.tf-bib-field').allInnerTexts()).includes('author'));
  assert.equal(await p.locator('.tf-bib-comment').first().innerText(), '% Made-up references for a test.');
  assert.equal(await p.locator('.tf-bib-string-name').first().innerText(), 'pnas');
  assert.ok((await p.locator('.tf-bib-macro').allInnerTexts()).includes('pnas'));
  const colour = (sel: string): Promise<string> => p.locator(sel).first().evaluate((e) => getComputedStyle(e).color);
  assert.notEqual(await colour('.tf-bib-key'), await colour('.tf-bib-field'), 'keys and field names look different');
  // hard wrap leaves the file alone: a long line typed stays one line
  const wrap = await probe(p, (ed) => ed.wrap());
  assert.equal(wrap.active, false);
  assert.match(wrap.reason ?? '', /\.bib file/);
  assert.equal(await p.getByTestId('editor-wrap').getAttribute('data-active'), 'false');
  assert.equal(await p.getByTestId('editor-wrap').innerText(), 'paused', 'the header says hard wrap is paused here');
  const before = await probe(p, (ed) => ed.text());
  const at = before.indexOf('Philosophical Study') + 'Philosophical Study'.length;
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), at);
  await p.keyboard.type(' and a few more words, enough to pass the fill column');
  const after1 = await probe(p, (ed) => ed.text());
  assert.equal(after1.split('\n').length, before.split('\n').length, 'no line was broken');
  for (let i = 0; i < 2; i++) await p.keyboard.press('Meta+z');
  await waitUntil('undone', async () => (await probe(p, (ed) => ed.text())) === before);
});

test('Fold All Entries: one line each, in columns; a click opens one; Unfold All', async () => {
  const p = a.page;
  const before = await probe(p, (ed) => ed.text());
  await a.clickMenu('cmd:view.fold-entries');
  await waitUntil('four entries folded', async () => (await p.locator('.cm-bib-fold').count()) === 4);
  const first = p.locator('.cm-bib-fold').first();
  assert.equal(await first.locator('.cm-bib-fold-key').innerText(), 'nash1950equilibrium');
  assert.equal(await first.locator('.cm-bib-fold-authors').innerText(), 'Nash');
  assert.equal(await first.locator('.cm-bib-fold-year').innerText(), '1950');
  assert.equal(await first.locator('.cm-bib-fold-title').innerText(), 'Equilibrium Points in n-Person Games');
  const authors = await p.locator('.cm-bib-fold-authors').allInnerTexts();
  assert.deepEqual(authors, ['Nash', 'Lewis', 'Skyrms and Smith', 'van Fraassen et al.']);
  const lefts = await p.locator('.cm-bib-fold-year').evaluateAll((es) => es.map((e) => Math.round(e.getBoundingClientRect().left)));
  assert.equal(new Set(lefts).size, 1, `the years in one column: ${lefts.join(', ')}`);
  // a long title is cut short on its line: the editor scrolls no wider, each entry is one row
  const fit = await p.getByTestId('editor-text').evaluate((el) => {
    const sc = el.closest('.cm-scroller')!;
    const rows = [...(el.getRootNode() as Document).querySelectorAll('.cm-bib-fold')].map((f) => Math.round(f.getBoundingClientRect().height));
    return { wider: sc.scrollWidth - sc.clientWidth, rows, line: Math.round(el.querySelector('.cm-line')!.getBoundingClientRect().height) };
  });
  assert.ok(fit.wider <= 1, `the editor scrolls sideways by ${fit.wider}px`);
  assert.ok(fit.rows.every((h) => h <= fit.line + 2), `each folded entry one row: ${fit.rows.join(', ')}`);
  assert.equal(await probe(p, (ed) => ed.text()), before, 'folding changes no text');
  assert.equal(await probe(p, (ed) => ed.dirty()), false);
  await p.locator('.cm-bib-fold').nth(1).click();
  await waitUntil('one opened', async () => (await p.locator('.cm-bib-fold').count()) === 3);
  await a.clickMenu('cmd:view.unfold-entries');
  await waitUntil('all open', async () => (await p.locator('.cm-bib-fold').count()) === 0);
});

test('the Outline lists the entries, sorts, filters, jumps to one and follows typing', async () => {
  const p = a.page;
  await a.clickMenu('show-outline');
  await p.getByTestId('bib-outline').waitFor({ state: 'visible' });
  await waitUntil('four entries', async () => (await keys()).length === 4);
  assert.deepEqual(await keys(), ['nash1950equilibrium', 'lewis1969convention', 'skyrms2010signals', 'vanfraassen1980image']);
  const row = p.locator('[data-testid=bib-outline-entry][data-key=skyrms2010signals]');
  assert.match(await row.innerText(), /skyrms2010signals\s+2010\s+Skyrms and Smith · Signals: Evolution, Learning, and Information/);
  await p.getByTestId('bib-outline-sort').selectOption('year');
  assert.deepEqual(await keys(), ['nash1950equilibrium', 'lewis1969convention', 'vanfraassen1980image', 'skyrms2010signals']);
  await p.getByTestId('bib-outline-sort').selectOption('key');
  assert.deepEqual(await keys(), ['lewis1969convention', 'nash1950equilibrium', 'skyrms2010signals', 'vanfraassen1980image']);
  await p.getByTestId('bib-outline-filter').fill('nash');
  await waitUntil('filtered', async () => (await keys()).length === 2);
  assert.deepEqual(await keys(), ['nash1950equilibrium', 'vanfraassen1980image']);
  assert.equal(await p.getByTestId('bib-outline-count').innerText(), '2 of 4');
  await p.getByTestId('bib-outline-filter').fill('');
  await p.getByTestId('bib-outline-sort').selectOption('file');
  // a click: the cursor on the entry's key
  await p.locator('[data-testid=bib-outline-entry][data-key=vanfraassen1980image]').click();
  await waitUntil('the cursor there', async () => (await probe(p, (ed) => ed.line())) === 24);
  const text = await probe(p, (ed) => ed.text());
  assert.equal(await probe(p, (ed) => ed.cursor()), text.indexOf('vanfraassen1980image'));
  await waitUntil('marked as the current entry', async () => (await p.locator('[data-testid=bib-outline-entry].current').getAttribute('data-key').catch(() => null)) === 'vanfraassen1980image');
  // a folded entry opens when the Outline goes to it
  await a.clickMenu('cmd:view.fold-entries');
  await waitUntil('folded', async () => (await p.locator('.cm-bib-fold').count()) === 4);
  await p.locator('[data-testid=bib-outline-entry][data-key=lewis1969convention]').click();
  await waitUntil('that one open', async () => (await p.locator('.cm-bib-fold').count()) === 3);
  await a.clickMenu('cmd:view.unfold-entries');
  // typing a new entry: the Outline follows when the typing pauses
  const end = text.length;
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), end);
  await p.keyboard.type('\n@misc{turing1936computable, author = {Turing, Alan M.}, year = 1936}');
  await waitUntil('five entries', async () => (await keys()).length === 5, 5000);
  assert.equal((await keys())[4], 'turing1936computable');
  await p.keyboard.press('Meta+z');
  await waitUntil('back to four', async () => (await probe(p, (ed) => ed.text())) === text && (await keys()).length === 4, 5000);
});

test('Return after the key indents as the file’s fields are', async () => {
  const p = a.page;
  const text = await probe(p, (ed) => ed.text());
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), text.length);
  // typing { closes it: Return puts the } on a line of its own
  await p.keyboard.type('\n@misc{k2001,');
  await p.keyboard.press('Enter');
  await p.keyboard.type('title = {T},');
  assert.equal(await probe(p, (ed) => ed.text()), `${text}\n@misc{k2001,\n  title = {T},\n}`);
  while ((await probe(p, (ed) => ed.text())) !== text) await p.keyboard.press('Meta+z');
});

test('opening, folding and saving leave the bytes as they were', async () => {
  const p = a.page;
  const original = await readFile(path.join(proj, 'odd.bib'));
  await openFile('odd.bib');
  assert.equal(await probe(p, (ed) => ed.dirty()), false, 'opened clean');
  await a.clickMenu('cmd:view.fold-entries');
  await waitUntil('folded', async () => (await p.locator('.cm-bib-fold').count()) === 1);
  await a.clickMenu('cmd:view.unfold-entries');
  // an edit and its removal, each saved: what is written is the text in the file's own format
  const doc = await probe(p, (ed) => ed.text());
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), doc.length);
  await p.keyboard.type('x');
  await a.clickMenu('save');
  await waitUntil('saved with the x', async () => (await readFile(path.join(proj, 'odd.bib'))).equals(Buffer.concat([original, Buffer.from('x')])), 10_000);
  await p.keyboard.press('Backspace');
  await a.clickMenu('save');
  await waitUntil('saved without it', async () => (await readFile(path.join(proj, 'odd.bib'))).equals(original), 10_000);
  assert.equal(await probe(p, (ed) => ed.dirty()), false);
});

test('Rename (F2) on a key in the .bib renames it there and in the document', async () => {
  const p = a.page;
  await openFile('refs.bib');
  const text = await probe(p, (ed) => ed.text());
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), text.indexOf('lewis1969convention') + 3);
  await p.keyboard.press('F2');
  await p.getByTestId('rename-dialog').waitFor({ state: 'visible' });
  assert.equal(await p.getByTestId('rename-old').innerText(), 'lewis1969convention');
  await p.getByTestId('rename-key-input').fill('lewis1969');
  await waitUntil('two changes', async () => (await p.getByTestId('rename-summary').getAttribute('data-changes')) === '2', 30_000);
  await p.getByTestId('rename-go').click();
  await waitUntil('renamed', async () => (await p.getByTestId('rename-outcome').getAttribute('data-changed')) === '2', 15_000);
  const after1 = await probe(p, (ed) => ed.text());
  assert.equal(after1, text.replace('lewis1969convention', 'lewis1969'));
});
