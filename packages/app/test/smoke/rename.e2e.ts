/**
 * Edit → Rename Label or Citation Key… in the real application (docs/11 §5): a made-up paper in
 * two files with a bibliography inside the project and one outside it (a shared one). A label is
 * renamed from the menu, a citation key with F2: the preview lists every change by file and line
 * (comments marked, the outside bibliography apart and unticked), a name that exists and a bad
 * one are refused, the open file changes in the editor and the closed ones on disk (the session
 * told), the outside one only when ticked and after main's question; Undo puts everything back;
 * and the paper typesets to the same pages after each step.
 *
 * Hidden window, scratch user data; BibTeX needs MPTIKZ_DIR (handover/code-map.md, Traps).
 *
 *   npm run e2e:rename -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil, type Recorded } from './harness.ts';

let tmp = '';
let userData = '';
let proj = '';
let shared = '';
let a: App;

const MAIN = (bib: string): string => String.raw`\documentclass{article}
\begin{document}
\section{Introduction}\label{sec:intro}
Conventions are equilibria \cite{lewis1969}; see also Section~\ref{sec:more}.
% an old note: \cite{lewis1969} and \ref{sec:intro}
\input{chap}
\bibliographystyle{plain}
\bibliography{refs,${bib}}
\end{document}
`;
const CHAP = String.raw`\section{More}\label{sec:more}
As Section~\ref{sec:intro} on page~\pageref{sec:intro} says \cite{nash1950,lewis1969}, and \cite{lewis1969ch}.
`;
const REFS = String.raw`@article{nash1950, author = {Nash, John F.}, title = {Equilibrium Points in n-Person Games}, journal = {PNAS}, volume = {36}, pages = {48--49}, year = {1950}}
@incollection{lewis1969ch, author = {Lewis, David}, title = {Convention and Coordination}, pages = {5--8}, crossref = {lewis1969}}
`;
const MASTER = String.raw`@book{lewis1969, author = {Lewis, David}, title = {Convention}, booktitle = {Convention}, publisher = {Harvard University Press}, year = {1969}}
@misc{unrelated, title = {Not Cited Here}, year = {2001}}
`;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const tools = <T>(p: Page, body: string, arg?: unknown): Promise<T> =>
  p.getByTestId('find-panel').evaluate(compose(`const t = el.texforgeTools; ${body}`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const viewer = <T>(p: Page, fn: (v: { controller: { textOf(i: number): Promise<Array<{ text: string }> | null> } }, arg: never) => T | Promise<T>, arg?: unknown): Promise<T> =>
  p.locator('body').evaluate(compose(`return (${fn.toString()})([...document.querySelectorAll('*')].find((e) => e.texforgeViewer).texforgeViewer, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const phase = (): Promise<string | null> => a.page.getByTestId('status-phase').getAttribute('data-phase');
const sent = (p: Page): Promise<Array<{ changes: Array<{ file: string; text?: string }> }>> => p.evaluate(() => (window as unknown as { __tf: { files: never[] } }).__tf.files.slice());
const disk = (rel: string): Promise<string> => readFile(path.join(proj, rel), 'utf8');
const buffer = (rel: string): Promise<string | null> => tools<string | null>(a.page, `return t.editor.textOf(${JSON.stringify(rel)});`);
const summary = (): Promise<{ changes: string | null; files: string | null; text: string }> =>
  a.page.getByTestId('rename-summary').evaluate((e) => ({ changes: e.getAttribute('data-changes'), files: e.getAttribute('data-files'), text: (e as HTMLElement).innerText }));
/** The preview's rows: `file:line` with `%` for a comment, file by file. */
const rows = (): Promise<string[]> =>
  a.page.locator('[data-testid=rename-site]').evaluateAll((rs) => rs.map((r) => `${r.closest('[data-testid=rename-file]')!.getAttribute('data-path')!.split('/').pop()}:${r.getAttribute('data-line')}${r.getAttribute('data-comment') === 'true' ? '%' : ''}`));
const message = (): Promise<{ state: string | null; text: string }> => a.page.getByTestId('rename-message').evaluate((e) => ({ state: e.getAttribute('data-state'), text: (e as HTMLElement).innerText }));

/** The text of every page of the preview, once the session has settled after `from` with a structure that has `want`. */
async function pagesAfter(from: number, want: (s: { labels: Array<{ key: string }>; citations: Array<{ key: string; label?: string }> }) => boolean): Promise<string[]> {
  await waitUntil(
    'the run after the rename settled',
    async () => {
      const log: Recorded[] = await a.log(from);
      const s = log.filter((r) => r.dir === 'in' && r.type === 'structure').at(-1)?.m as Parameters<typeof want>[0] | undefined;
      return s !== undefined && want(s) && (await phase()) === 'settled';
    },
    240_000,
  );
  return pageTexts();
}

async function pageTexts(): Promise<string[]> {
  const n = Number((await a.page.getByTestId('status-pages').innerText()).replace(/\D+/g, ''));
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(await viewer(a.page, async (v, k: number) => ((await v.controller.textOf(k)) ?? []).map((l) => l.text).join(' '), i));
  return out;
}

/** Type a name in the dialog's field and wait for its check. */
async function typeName(name: string): Promise<{ state: string | null; text: string }> {
  await a.page.getByTestId('rename-key-input').fill(name);
  await waitUntil(`the check of “${name}”`, async () => (await tools<string | null>(a.page, 'return t.rename.state.check && t.rename.state.check.key;')) === name, 15_000);
  return message();
}

let pages0: string[] = [];

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-rename-')));
  userData = path.join(tmp, 'user-data');
  proj = path.join(tmp, 'paper');
  shared = path.join(tmp, 'shared');
  await mkdir(proj, { recursive: true });
  await mkdir(shared, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN(path.join(shared, 'master')));
  await writeFile(path.join(proj, 'chap.tex'), CHAP);
  await writeFile(path.join(proj, 'refs.bib'), REFS);
  await writeFile(path.join(shared, 'master.bib'), MASTER);
  a = await App.launch({ userData, warmFormats: true, settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } } });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
  pages0 = await pagesAfter(0, (s) => s.citations.length === 3 && s.citations.every((c) => c.label) && s.labels.some((l) => l.key === 'sec:intro'));
  assert.match(pages0.join(' '), /Section 2/, 'the reference is resolved');
  assert.match(pages0.join(' '), /References.*Harvard University Press/, 'the bibliography, with the entry from outside the project');
  assert.doesNotMatch(pages0.join(' '), /\?\?|\[\?\]/, 'nothing unresolved');
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('a label: the preview by file and line, a taken and a bad name refused, the open file changed in the editor and the closed one on disk', async () => {
  const p = a.page;
  const text = await probe(p, (ed) => ed.text());
  const at = text.indexOf('\\label{sec:intro}') + '\\label{sec:in'.length;
  await probe(p, (ed, x: number) => ed.select(x), at);
  await a.clickMenu('cmd:edit.rename-key');
  const dialog = p.getByTestId('rename-dialog');
  await dialog.waitFor({ state: 'visible' });
  assert.equal(await p.getByTestId('rename-old').innerText(), 'sec:intro');
  await waitUntil('the places found', async () => (await summary()).changes !== null, 30_000);
  assert.deepEqual(await rows(), ['main.tex:3', 'main.tex:5%', 'chap.tex:2', 'chap.tex:2']);
  assert.deepEqual(await summary(), { changes: '4', files: '2', text: '4 changes in 2 files, 1 of them in comments (renamed too).' });
  assert.equal(await p.locator('[data-testid=rename-outside-head]').count(), 0, 'nothing outside the project for a label');

  // a name that exists, and one that cannot be a label
  assert.deepEqual(await typeName('sec:more'), { state: 'error', text: '“sec:more” is already a label: chap.tex, line 1. Choose another name.' });
  assert.equal(await p.getByTestId('rename-go').isDisabled(), true);
  assert.match((await typeName('sec intro')).text, /cannot contain spaces/);
  assert.equal(await p.getByTestId('rename-go').isDisabled(), true);

  const before = (await sent(p)).length;
  const logFrom = await a.logLength();
  assert.equal((await typeName('sec:introduction')).state, 'ok');
  await waitUntil('Rename enabled', async () => !(await p.getByTestId('rename-go').isDisabled()));
  // the rows show the new name
  assert.equal(await p.locator('.tf-rename-new').first().innerText(), 'sec:introduction');
  await p.getByTestId('rename-go').click();
  await waitUntil('the outcome', async () => (await p.getByTestId('rename-outcome').getAttribute('data-changed')) === '4');
  assert.match(await p.getByTestId('rename-outcome-text').innerText(), /^Renamed “sec:intro” to “sec:introduction”: 4 changes in 2 files\./);

  // main.tex: open, changed in the editor (unsaved); chap.tex: closed, written, the session told
  const main = (await buffer('main.tex'))!;
  assert.ok(main.includes('\\label{sec:introduction}') && main.includes('and \\ref{sec:introduction}'), 'the open file and its comment');
  assert.ok((await disk('main.tex')).includes('\\label{sec:intro}'), 'the open file is not saved for you');
  assert.equal(await disk('chap.tex'), CHAP.replaceAll('{sec:intro}', '{sec:introduction}'));
  await waitUntil('the session has chap.tex', async () => (await sent(p)).slice(before).some((f) => f.changes.some((c) => c.file === 'chap.tex' && c.text?.includes('{sec:introduction}'))));
  await p.getByTestId('rename-cancel').click();
  await dialog.waitFor({ state: 'hidden' });

  const pages = await pagesAfter(logFrom, (s) => s.labels.some((l) => l.key === 'sec:introduction') && !s.labels.some((l) => l.key === 'sec:intro'));
  assert.deepEqual(pages, pages0, 'the same pages');
});

test('a citation key with F2: the outside bibliography apart and unticked, changed when ticked after main asks; Undo puts every file back', async () => {
  const p = a.page;
  const mainBefore = (await buffer('main.tex'))!;
  const chapBefore = await disk('chap.tex');
  const at = mainBefore.indexOf('\\cite{lewis1969}') + '\\cite{lew'.length;
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), at);
  await p.keyboard.press('F2');
  const dialog = p.getByTestId('rename-dialog');
  await dialog.waitFor({ state: 'visible' });
  assert.equal(await p.getByTestId('rename-old').innerText(), 'lewis1969');
  await waitUntil('the places found', async () => (await summary()).changes !== null, 30_000);
  assert.deepEqual(await rows(), ['main.tex:4', 'main.tex:5%', 'chap.tex:2', 'refs.bib:2', 'master.bib:1']);
  assert.deepEqual(await summary(), { changes: '4', files: '3', text: '4 changes in 3 files, 1 of them in comments (renamed too) · 1 file left as it is.' });
  const outsideFile = p.locator('[data-testid=rename-file][data-place=outside]');
  assert.equal(await outsideFile.getAttribute('data-path'), path.join(shared, 'master.bib'));
  assert.equal(await outsideFile.getByTestId('rename-tick').isChecked(), false, 'outside the project: unticked');
  assert.equal(await p.locator('[data-testid=rename-file][data-place=project] [data-testid=rename-tick]:not(:checked)').count(), 0, 'inside: ticked');
  assert.match(await p.getByTestId('rename-outside-head').innerText(), /Outside the project/);

  // taken: in the project's bibliography, and in the one outside it
  assert.match((await typeName('nash1950')).text, /“nash1950” is already a citation key: refs\.bib, line 1/);
  assert.match((await typeName('unrelated')).text, /“unrelated” is already a citation key: .*master\.bib, line 2/);
  assert.match((await typeName('lewis(1969)')).text, /cannot contain “\(”/);

  assert.equal((await typeName('lewis1969conv')).state, 'ok');
  await outsideFile.getByTestId('rename-tick').check();
  await waitUntil('five changes', async () => (await summary()).changes === '5');
  await a.answer('rename-outside', 0);
  const logFrom = await a.logLength();
  await p.getByTestId('rename-go').click();
  await waitUntil('the outcome', async () => (await p.getByTestId('rename-outcome').getAttribute('data-changed')) === '5', 15_000);
  assert.match(await p.getByTestId('rename-outcome-text').innerText(), /5 changes in 4 files/);
  const asked = (await a.prompts()).filter((q) => q.purpose === 'rename-outside');
  assert.equal(asked.length, 1, 'main asked before writing outside the project');
  assert.match(asked[0]!.message, /master\.bib, outside the project/);

  assert.ok((await buffer('main.tex'))!.includes('\\cite{lewis1969conv}; see') && (await buffer('main.tex'))!.includes('note: \\cite{lewis1969conv}'));
  assert.equal(await disk('chap.tex'), chapBefore.replace('nash1950,lewis1969}', 'nash1950,lewis1969conv}'));
  assert.equal(await disk('refs.bib'), REFS.replace('crossref = {lewis1969}', 'crossref = {lewis1969conv}'));
  assert.equal(await readFile(path.join(shared, 'master.bib'), 'utf8'), MASTER.replace('@book{lewis1969,', '@book{lewis1969conv,'));
  const pages = await pagesAfter(logFrom, (s) => s.citations.some((c) => c.key === 'lewis1969conv' && c.label) && s.citations.every((c) => c.label && c.key !== 'lewis1969'));
  assert.deepEqual(pages, pages0, 'the same pages');

  // Undo: the files not open from the dialog, the open one in the editor
  const undoFrom = await a.logLength();
  await p.getByTestId('rename-undo').click();
  await waitUntil('undone', async () => /^Undone in 3 files\.$/.test(await p.getByTestId('rename-outcome-text').innerText()));
  assert.equal(await disk('chap.tex'), chapBefore);
  assert.equal(await disk('refs.bib'), REFS);
  assert.equal(await readFile(path.join(shared, 'master.bib'), 'utf8'), MASTER);
  await p.getByTestId('rename-cancel').click();
  await dialog.waitFor({ state: 'hidden' });
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('main.tex back, in one step', async () => (await buffer('main.tex')) === mainBefore);
  const back = await pagesAfter(undoFrom, (s) => s.citations.some((c) => c.key === 'lewis1969' && c.label) && !s.citations.some((c) => c.key === 'lewis1969conv'));
  assert.deepEqual(back, pages0, 'the same pages again');
});

test('no key at the cursor: a notice, no dialog', async () => {
  const p = a.page;
  await probe(p, (ed) => ed.select(0));
  await a.clickMenu('cmd:edit.rename-key');
  await waitUntil('the notice', async () => /Put the cursor on a \\label/.test(await p.getByTestId('notices').innerText().catch(() => '')), 5000);
  assert.equal(await p.getByTestId('rename-dialog').isVisible(), false);
});
