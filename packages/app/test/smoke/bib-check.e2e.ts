/**
 * The `.bib` checks and "cited here" marks in the real application (docs/09 §7, "Bibliography
 * files"): a made-up bibliography's mistakes are underlined and listed in Problems; a quick fix
 * from a Problems row and one from the underline's tooltip each change the text in one undo step;
 * the entries the document cites have a mark in the margin, whose list goes to the citation, and
 * a citation typed in the `.tex` file (unsaved) gives its entry a mark; Settings' `bib.hints`
 * turns the hints off.
 *
 * Hidden window, scratch user data.
 *
 *   npm run e2e:bib-check -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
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
Equilibria \cite{nash1950equilibrium} and conventions \cite{lewis1969convention}.
% \cite{skyrms2010signals} is only a comment

Again \citep{nash1950equilibrium}.
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;

const REFS = `% Made-up references for a test.

@article{nash1950equilibrium,
  author  = {Nash, John F.},
  title   = {Equilibrium points in games of Nash type},
  year    = {1950},
  pages   = {48--49},
}

@book{lewis1969convention,
  author    = {Lewis, David},
  title     = {Convention},
  publisher = {Harvard University Press},
  year      = {1969},
}

@book{skyrms2010signals,
  author    = {Skyrms, Brian},
  title     = {Signals},
  publisher = {Oxford University Press},
  year      = {2010},
}

@misc{Lewis1969Convention,
  note = {the same key in other capitals},
}
`;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

async function openFile(file: string): Promise<void> {
  const p = a.page;
  if (!(await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).isVisible())) await a.clickMenu('show-files');
  await p.locator(`[data-testid="file-entry"][data-path="${file}"]`).click();
  await waitUntil(`${file} in the editor`, async () => (await probe(p, (ed) => ed.file()).catch(() => null)) === file, 30_000);
}

const bibRows = (): Promise<string[]> => a.page.locator('[data-testid=problem][data-file="refs.bib"] [data-testid=problem-message]').allInnerTexts();

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-bib-check-')));
  proj = path.join(tmp, 'paper');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'refs.bib'), REFS);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), warmFormats: true, settings: { editor: { autosave: 'off' } } });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('mistakes are underlined and listed in Problems; hints are only underlined', async () => {
  const p = a.page;
  await openFile('refs.bib');
  await waitUntil('the marks', async () => (await p.locator('.tf-bib-missing-field').count()) > 0, 15_000);
  assert.ok((await p.locator('.cm-lintRange-error.tf-bib-duplicate-key').count()) >= 2, 'both keys of the duplicate are marked as errors');
  assert.equal(await p.locator('.cm-lintRange-hint.tf-bib-title-capital').first().innerText(), 'Nash');
  await a.clickMenu('show-problems');
  await waitUntil('the Problems rows', async () => (await bibRows()).length >= 3);
  const rows = await bibRows();
  assert.ok(rows.some((r) => /has no “journal”/.test(r)), rows.join('\n'));
  assert.ok(rows.some((r) => /“Lewis1969Convention” is already used/.test(r)), rows.join('\n'));
  assert.ok(!rows.some((r) => /lower-cases titles/.test(r)), 'hints are not listed');
  // a click on a row goes to its line
  await p.locator('[data-testid=problem][data-file="refs.bib"]', { hasText: 'is already used' }).locator('[data-testid=problem-message]').click();
  await waitUntil('the cursor on the entry', async () => (await probe(p, (ed) => ed.line())) === 24);
});

test('a fix from a Problems row: the field added in the entry’s layout, one undo step', async () => {
  const p = a.page;
  const before = await probe(p, (ed) => ed.text());
  const row = p.locator('[data-testid=problem][data-file="refs.bib"]', { hasText: 'has no “journal”' });
  await row.getByTestId('problem-fix').click();
  await waitUntil('the field added', async () => (await probe(p, (ed) => ed.text())).includes('  journal = {},\n  year    = {1950},'));
  // the cursor is between the braces, and the row now says the field is empty
  const at = await probe(p, (ed) => ({ text: ed.text(), cursor: ed.cursor() }));
  assert.equal(at.text.slice(at.cursor - 1, at.cursor + 1), '{}');
  await waitUntil('the empty field listed', async () => (await bibRows()).some((r) => /it is empty here/.test(r)));
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await probe(p, (ed) => ed.text())) === before);
});

test('a fix from the underline’s tooltip', async () => {
  const p = a.page;
  const before = await probe(p, (ed) => ed.text());
  const nash = p.locator('.cm-lintRange-hint.tf-bib-title-capital').first();
  await nash.scrollIntoViewIfNeeded();
  await nash.hover();
  const button = p.locator('.cm-tooltip-lint .cm-diagnosticAction', { hasText: 'Protect “Nash” with Braces' });
  await waitUntil('the tooltip', async () => (await button.count()) > 0, 10_000);
  await button.first().click();
  await waitUntil('the word in braces', async () => (await probe(p, (ed) => ed.text())).includes('games of {Nash} type'));
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await probe(p, (ed) => ed.text())) === before);
});

test('cited entries have a mark; its list goes to the citation', async () => {
  const p = a.page;
  const nash = p.locator('[data-testid=bib-cited][data-key=nash1950equilibrium]');
  await waitUntil('the cited marks', async () => (await nash.count()) === 1, 15_000);
  assert.equal(await p.locator('[data-testid=bib-cited][data-key=lewis1969convention]').count(), 1);
  assert.equal(await p.locator('[data-testid=bib-cited][data-key=skyrms2010signals]').count(), 0, 'a key cited only in a comment has no mark');
  // the Outline shows the same marks
  await a.clickMenu('show-outline');
  await waitUntil('the Outline marks', async () => (await p.locator('[data-testid=bib-outline-entry][data-key=nash1950equilibrium] [data-testid=bib-outline-cited]').count()) === 1);
  assert.equal(await p.locator('[data-testid=bib-outline-entry][data-key=skyrms2010signals] [data-testid=bib-outline-cited]').count(), 0);
  await nash.hover();
  const places = p.locator('[data-testid=bib-cited-tip] [data-testid=bib-cited-place]');
  await waitUntil('the list of places', async () => (await places.count()) === 2, 10_000);
  assert.deepEqual(await places.evaluateAll((bs) => bs.map((b) => `${b.getAttribute('data-file')}:${b.getAttribute('data-line')}`)), ['main.tex:3', 'main.tex:6']);
  assert.match(await places.nth(1).innerText(), /Again \\citep\{nash1950equilibrium\}/);
  await places.nth(1).click();
  await waitUntil('main.tex at the citation', async () => (await probe(p, (ed) => ed.file())) === 'main.tex' && (await probe(p, (ed) => ed.line())) === 6, 15_000);
});

test('a citation typed (unsaved) gives its entry a mark', async () => {
  const p = a.page;
  const end = await probe(p, (ed) => ed.text().indexOf('\\bibliographystyle'));
  await probe(p, (ed, at: number) => ed.select(at), end);
  await p.getByTestId('editor-text').focus();
  await p.keyboard.type('Signals \\cite{skyrms2010signals}.\n');
  assert.equal(await probe(p, (ed) => ed.dirty()), true);
  await openFile('refs.bib');
  await waitUntil('the new mark', async () => (await p.locator('[data-testid=bib-cited][data-key=skyrms2010signals]').count()) === 1, 15_000);
});

test('bib.hints off takes the hints away; the checks stay', async () => {
  const p = a.page;
  await p.evaluate(() => (window as unknown as { texforge: { settings: { set(x: unknown): Promise<unknown> } } }).texforge.settings.set({ bib: { hints: false } }));
  await waitUntil('no hints', async () => (await p.locator('.tf-bib-title-capital').count()) === 0, 10_000);
  assert.ok((await p.locator('.tf-bib-missing-field').count()) > 0);
  await p.evaluate(() => (window as unknown as { texforge: { settings: { set(x: unknown): Promise<unknown> } } }).texforge.settings.set({ bib: { hints: true } }));
  await waitUntil('the hints again', async () => (await p.locator('.tf-bib-title-capital').count()) > 0, 10_000);
});
