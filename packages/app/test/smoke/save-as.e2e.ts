/**
 * File → Save As… (docs/11 §5k) in the real app, headless, on a made-up paper and a made-up TeX
 * tree (given as TEXMFHOME), the save panel answered through the path seam:
 *
 *   the document typeset, with unsaved text: the tab follows the new file, which a new session
 *   typesets under its own name (its pages have the text), the old file is unchanged on disk, and
 *   the project stays first in Open Recent;
 *   a chapter, with unsaved text: the tab follows, the document stays, the session gets the old
 *   chapter back as it is on disk, and the preview reads it (`\input` is not rewritten);
 *   a name open in another tab is refused, with a notice and nothing written; a file not open is
 *   replaced; the tab's own file chosen is a plain Save;
 *   a read-only tab of the TeX installation (Save disabled, Save As enabled) becomes an editable
 *   copy in the project, in an ordinary tab in its place;
 *   saved outside the project: the new file opens in a window of its own, the first window keeps
 *   the old file, its unsaved text taken back in one Undo step, and the new folder is first in
 *   Open Recent.
 *
 *   npm run e2e:save-as -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';

const MAIN = `\\documentclass{article}
\\begin{document}
\\section{Opening}
The paper begins here.
\\input{chap}
\\end{document}
`;
const CHAP = 'The chapter says hello.\n';
const NOTES = 'Old notes, never opened.\n';
const CLS = `% a made-up class
\\ProvidesClass{madeart}
\\LoadClass{article}
`;

let tmp = '';
let proj = '';
let tree = '';
let a: App;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const viewer = <T>(p: Page, fn: (v: { controller: { textOf(i: number): Promise<Array<{ text: string }> | null> } }, arg: never) => T | Promise<T>, arg?: unknown): Promise<T> =>
  p.locator('body').evaluate(compose(`return (${fn.toString()})([...document.querySelectorAll('*')].find((e) => e.texforgeViewer).texforgeViewer, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const pageText = (i = 0): Promise<string> => viewer(a.page, async (v, k: number) => ((await v.controller.textOf(k)) ?? []).map((l) => l.text).join(' '), i).catch(() => '');
const phase = (): Promise<string | null> => a.page.getByTestId('status-phase').getAttribute('data-phase');
const disk = (rel: string): Promise<string> => readFile(path.join(proj, rel), 'utf8');

interface Tab {
  file: string;
  selected: boolean;
  dirty: boolean;
}
const tabs = (p: Page = a.page): Promise<Tab[]> =>
  p.locator('[data-testid="editor-tab"]').evaluateAll((es) =>
    es.map((e) => {
      const el = e as HTMLElement;
      return { file: el.dataset['file'] ?? '', selected: el.getAttribute('aria-selected') === 'true', dirty: el.dataset['dirty'] === 'true' };
    }),
  );
const files = async (): Promise<string[]> => (await tabs()).map((t) => t.file);
const active = async (): Promise<string | null> => (await tabs()).find((t) => t.selected)?.file ?? null;
const dirty = async (file: string): Promise<boolean | undefined> => (await tabs()).find((t) => t.file === file)?.dirty;
const sentFiles = (from: number): Promise<Array<{ file: string; text?: string; deleted?: boolean }>> =>
  a.page.evaluate((n) => (window as unknown as { __tf: { files: Array<{ changes: Array<{ file: string; text?: string; deleted?: boolean }> }> } }).__tf.files.slice(n).flatMap((m) => m.changes), from);
const sentCount = (): Promise<number> => a.page.evaluate(() => (window as unknown as { __tf: { files: unknown[] } }).__tf.files.length);
const recent = async (): Promise<string[]> => (JSON.parse(await readFile(path.join(a.userData, 'settings.json'), 'utf8')) as { recentProjects?: string[] }).recentProjects ?? [];
/** Where each save panel started (main's `defaultPath`), in order. */
const panels = (): Promise<string[]> => a.app.evaluate(() => (globalThis as unknown as { __saveAsAt: string[] }).__saveAsAt.slice());
const savedAs = (): Promise<string | null> => a.page.getByTestId('status-message').getAttribute('data-saved-as');

/** Type at the end of line `line` of the file on screen. */
async function typeAt(line: number, text: string): Promise<void> {
  await probe(a.page, (ed, x: number) => ed.select(ed.pos(x, 10_000)), line);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.insertText(text);
}

async function openFile(rel: string): Promise<void> {
  await a.path('open-file', path.join(proj, rel));
  await a.clickMenu('open-file');
  await waitUntil(`${rel} shown`, async () => (await active()) === rel && (await probe(a.page, (ed) => ed.file()).catch(() => null)) === rel, 30_000);
}

/** File → Save As…, the panel answering `to`. */
async function saveAs(to: string): Promise<void> {
  await a.path('save-as', to);
  await a.clickMenu('save-as');
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-save-as-')));
  proj = path.join(tmp, 'paper');
  tree = path.join(tmp, 'texmf-home');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'paper.tex'), MAIN);
  await writeFile(path.join(proj, 'chap.tex'), CHAP);
  await writeFile(path.join(proj, 'notes.tex'), NOTES);
  await mkdir(path.join(tree, 'tex', 'latex', 'madeup'), { recursive: true });
  await writeFile(path.join(tree, 'tex', 'latex', 'madeup', 'madeart.cls'), CLS);
  await writeFile(path.join(tree, 'ls-R'), ['% ls-R -- filename database for kpathsea; do not change this line.', '', './:', 'ls-R', 'tex', '', './tex/latex/madeup:', 'madeart.cls', ''].join('\n'));
  a = await App.launch({ userData: path.join(tmp, 'user-data'), warmFormats: true, env: { TEXMFHOME: tree }, settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } }, ui: { theme: 'light' } } });
  // the save panel's seam, recording where each panel started
  await a.app.evaluate(() => {
    const g = globalThis as unknown as { texforgePathSeam: (purpose: string, o: { defaultPath?: string }) => string | null; __saveAsAt: string[] };
    const old = g.texforgePathSeam;
    g.__saveAsAt = [];
    g.texforgePathSeam = (purpose, o) => {
      if (purpose === 'save-as') g.__saveAsAt.push(o.defaultPath ?? '');
      return old(purpose, o);
    };
  });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('paper.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'paper.tex', 60_000);
  await waitUntil('paper.tex typeset', async () => (await phase()) === 'settled' && /The chapter says hello/.test(await pageText()), 180_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('the menu item: ⇧⌘S, enabled with a project', async () => {
  assert.deepEqual(await a.menuItem('save-as'), { label: 'Save As…', enabled: true, checked: false, accelerator: 'CmdOrCtrl+Shift+S' });
});

test('the document typeset: the tab follows the new file, typeset under its own name; the old file is unchanged on disk', async () => {
  const p = a.page;
  await typeAt(4, ' Unsaved words.');
  await waitUntil('paper.tex unsaved', async () => (await dirty('paper.tex')) === true);
  const text = await probe(p, (ed) => ed.text());
  const from = await a.logLength();
  await saveAs(path.join(proj, 'paper-csl.tex'));
  await waitUntil('the tab on paper-csl.tex', async () => (await active()) === 'paper-csl.tex' && !(await files()).includes('paper.tex'), 15_000);
  assert.equal((await panels()).at(-1), path.join(proj, 'paper.tex'), 'the panel started beside the file, with its name');
  assert.equal(await dirty('paper-csl.tex'), false, 'saved');
  assert.equal(await probe(p, (ed) => ed.text()), text, 'the same text, unsaved changes and all');
  assert.equal(await disk('paper-csl.tex'), text);
  assert.equal(await disk('paper.tex'), MAIN, 'the old file as it was last saved');
  assert.equal(await savedAs(), 'paper-csl.tex');

  // the typesetting follows: a session on the new file, whose pages have the text
  await waitUntil('typeset as paper-csl.tex', async () => (await p.getByTestId('status-engine').getAttribute('data-document')) === 'paper-csl.tex', 15_000);
  await waitUntil('a session opened on paper-csl.tex, and a page from it', async () => {
    const log = await a.log(from);
    const open = log.find((r) => r.dir === 'out' && r.type === 'open' && r.m['main'] === 'paper-csl.tex');
    return open !== undefined && log.some((r) => r.dir === 'in' && r.type === 'page' && r.slot === open.slot);
  }, 120_000);
  await waitUntil('its page, with the unsaved words', async () => (await phase()) === 'settled' && /Unsaved words/.test(await pageText()), 120_000);
  await a.clickMenu('show-files');
  await waitUntil('marked as the document typeset', async () => (await p.locator('[data-testid="file-entry"][data-path="paper-csl.tex"] .badge').innerText().catch(() => '')) === 'main', 10_000);
  assert.equal((await recent())[0], proj, 'the project first in Open Recent');
});

test('a chapter: the tab follows; the document stays and reads the old chapter, given back to the session as it is on disk', async () => {
  const p = a.page;
  await openFile('chap.tex');
  await typeAt(1, ' Unsaved chapter words.');
  await waitUntil('typeset with the unsaved words', async () => (await phase()) === 'settled' && /Unsaved chapter words/.test(await pageText()), 120_000);
  const before = await sentCount();
  await saveAs(path.join(proj, 'chap-v2.tex'));
  await waitUntil('the tab on chap-v2.tex', async () => (await active()) === 'chap-v2.tex' && !(await files()).includes('chap.tex'), 15_000);
  assert.deepEqual(await files(), ['paper-csl.tex', 'chap-v2.tex']);
  assert.equal(await dirty('chap-v2.tex'), false);
  assert.equal(await disk('chap-v2.tex'), 'The chapter says hello. Unsaved chapter words.\n');
  assert.equal(await disk('chap.tex'), CHAP, 'the old chapter as it was last saved');
  await waitUntil('the session told', async () => {
    const sent = await sentFiles(before);
    const chap = sent.filter((c) => c.file === 'chap.tex');
    return sent.some((c) => c.file === 'chap-v2.tex' && c.text === 'The chapter says hello. Unsaved chapter words.\n') && chap.at(-1)?.text === CHAP;
  }, 10_000);
  assert.equal(await p.getByTestId('status-engine').getAttribute('data-document'), 'paper-csl.tex', 'the document stays');
  // \input{chap} still reads chap.tex: the preview has its text as saved
  await waitUntil('the old chapter typeset', async () => (await phase()) === 'settled' && !/Unsaved chapter words/.test(await pageText()) && /The chapter says hello/.test(await pageText()), 120_000);
  assert.equal(await p.locator('[data-testid="notice"][data-id^="disk:"]').count(), 0, 'not taken for a change made by another program');
});

test('a name open in another tab is refused; a file not open is replaced; the tab’s own file is a plain Save', async () => {
  const p = a.page;
  // paper-csl.tex is open in the other tab
  await saveAs(path.join(proj, 'paper-csl.tex'));
  const notice = p.locator('[data-testid=notice][data-id=save-as]');
  await notice.waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await notice.getByTestId('notice-text').textContent(), 'chap-v2.tex was not saved under a new name.');
  assert.equal(await notice.getByTestId('notice-detail').textContent(), 'paper-csl.tex is open in another tab: close it first, or choose another name.');
  assert.deepEqual(await files(), ['paper-csl.tex', 'chap-v2.tex'], 'the tabs as they were');
  assert.match(await disk('paper-csl.tex'), /Unsaved words/);
  assert.doesNotMatch(await disk('paper-csl.tex'), /chapter says/, 'nothing written');
  await notice.getByTestId('notice-close').click();

  // notes.tex is on disk, not open: replaced (the panel asked first)
  await typeAt(1, ' More.');
  await saveAs(path.join(proj, 'notes.tex'));
  await waitUntil('the tab on notes.tex', async () => (await active()) === 'notes.tex', 15_000);
  assert.deepEqual(await files(), ['paper-csl.tex', 'notes.tex']);
  assert.equal(await disk('notes.tex'), 'The chapter says hello. Unsaved chapter words. More.\n');
  assert.equal(await disk('chap-v2.tex'), 'The chapter says hello. Unsaved chapter words.\n');

  // the file itself: saved as File → Save saves it
  await typeAt(1, ' Again.');
  await waitUntil('unsaved', async () => (await dirty('notes.tex')) === true);
  await saveAs(path.join(proj, 'notes.tex'));
  await waitUntil('saved', async () => (await dirty('notes.tex')) === false, 10_000);
  assert.equal(await disk('notes.tex'), 'The chapter says hello. Unsaved chapter words. More. Again.\n');
  assert.deepEqual(await files(), ['paper-csl.tex', 'notes.tex']);
});

test('a read-only tab of the TeX installation becomes an editable copy in the project', async () => {
  const p = a.page;
  const input = p.getByTestId('tex-file-input');
  await a.clickMenu('cmd:file.open-tex-file');
  await waitUntil('the field', () => p.getByTestId('tex-file-picker').isVisible(), 5000);
  await input.fill('madea');
  await waitUntil('madeart.cls offered', async () => (await p.locator('[data-testid="tex-file-row"][data-name="madeart.cls"]').count()) === 1, 15_000);
  await input.press('Enter');
  await waitUntil('madeart.cls open, read-only', async () => (await probe(p, (ed) => ed.readOnly()?.shown ?? null).catch(() => null)) === 'TEXMFHOME: tex/latex/madeup/madeart.cls', 10_000);
  await waitUntil('Save disabled, Save As enabled', async () => (await a.menuItem('save'))?.enabled === false && (await a.menuItem('save-as'))?.enabled === true, 5000);

  await saveAs(path.join(proj, 'madeart.cls'));
  await waitUntil('an ordinary tab of the copy', async () => (await probe(p, (ed) => ed.file()).catch(() => null)) === 'madeart.cls' && (await probe(p, (ed) => ed.readOnly()).catch(() => 1)) === null, 15_000);
  assert.equal((await panels()).at(-1), path.join(proj, 'madeart.cls'), 'the panel started in the project’s folder');
  assert.equal(await p.locator('.ed-tab[data-read-only="true"]').count(), 0, 'the read-only tab gone');
  assert.deepEqual(await files(), ['paper-csl.tex', 'notes.tex', 'madeart.cls']);
  assert.equal(await disk('madeart.cls'), CLS);
  assert.equal(await savedAs(), 'madeart.cls');
  await waitUntil('Save enabled again', async () => (await a.menuItem('save'))?.enabled === true, 5000);
  // editable, and saved where it now is; the installation's file is left alone
  await typeAt(1, ' (mine)');
  await waitUntil('unsaved', async () => (await dirty('madeart.cls')) === true);
  await a.clickMenu('save');
  await waitUntil('saved', async () => (await dirty('madeart.cls')) === false, 10_000);
  assert.equal(await disk('madeart.cls'), CLS.replace('% a made-up class', '% a made-up class (mine)'));
  assert.equal(await readFile(path.join(tree, 'tex', 'latex', 'madeup', 'madeart.cls'), 'utf8'), CLS);
});

test('outside the project: the new file opens in a window of its own; this one keeps the old file, its unsaved text taken back', async () => {
  const p = a.page;
  const elsewhere = path.join(tmp, 'elsewhere');
  await mkdir(elsewhere);
  await p.locator('[data-testid="editor-tab"][data-file="paper-csl.tex"]').click();
  await waitUntil('paper-csl.tex shown', async () => (await probe(p, (ed) => ed.file()).catch(() => null)) === 'paper-csl.tex');
  const saved = await disk('paper-csl.tex');
  await typeAt(4, ' Not for here.');
  await waitUntil('unsaved', async () => (await dirty('paper-csl.tex')) === true);
  const text = await probe(p, (ed) => ed.text());

  await saveAs(path.join(elsewhere, 'talk.tex'));
  let other: Page | undefined;
  await waitUntil('a window on elsewhere', async () => {
    for (const w of a.app.windows()) if (w !== p && (await w.title().catch(() => '')).startsWith('elsewhere')) other = w;
    return other !== undefined;
  }, 60_000);
  await waitUntil('talk.tex in its editor', async () => (await probe(other!, (ed) => ed.file()).catch(() => null)) === 'talk.tex', 60_000);
  assert.equal(await readFile(path.join(elsewhere, 'talk.tex'), 'utf8'), text);
  assert.equal(await probe(other!, (ed) => ed.text()), text);

  // this window: the old file, as it is on disk, not marked unsaved
  await waitUntil('taken back', async () => (await dirty('paper-csl.tex')) === false, 10_000);
  assert.equal(await active(), 'paper-csl.tex');
  assert.equal(await probe(p, (ed) => ed.text()), saved);
  assert.equal(await disk('paper-csl.tex'), saved, 'the old file left as it was');
  assert.equal(await savedAs(), path.join(elsewhere, 'talk.tex'));
  assert.equal((await recent())[0], elsewhere, 'the new folder first in Open Recent');
  assert.ok((await recent()).includes(proj));
  // one Undo step brings the text back (unsaved)
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('back', async () => (await probe(p, (ed) => ed.text())) === text, 5000);
  assert.equal(await dirty('paper-csl.tex'), true);
});
