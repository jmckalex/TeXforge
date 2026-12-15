/**
 * The editor's tabs and its header (docs/11 §5, packages/editor/src/tabs.ts), in the real app,
 * headless, as the beta and project suites are:
 *
 *   two files open give two tabs, and switching keeps each file's text, cursor and undo history;
 *   an outline entry and a problem pointing into another file open a tab, and the first stays;
 *   files with the same base name are told apart; the unsaved mark comes and goes; closing saves
 *   first, and a save that fails keeps the tab and says why; next and previous tab by
 *   Ctrl+Tab / Ctrl+Shift+Tab and ⇧⌘] / ⇧⌘[; the strip from the keyboard; a middle click closes;
 *   ⌘W with two tabs closes one, with one the window.
 *
 * Screenshots of the header (light, dark, overflowing) and of the change marks' gutter, at
 * device scale 2, go to TEXFORGE_SHOTS (default test/artifacts/).
 *
 *   npm run e2e:tabs -w @texforge/app
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, APP_DIR, sleep, waitUntil } from './harness.ts';

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const SHOTS = process.env.TEXFORGE_SHOTS ? path.resolve(process.env.TEXFORGE_SHOTS) : path.join(APP_DIR, 'test', 'artifacts');

const MAIN = `\\documentclass{article}
\\begin{document}
\\section{Opening}
The first paragraph of the main file.
Line to change: apples are red.
Unchanged line: one.
Line to delete: bananas are yellow.
Unchanged line: two.
Anchor line: cherries are dark.

\\input{chap}
\\end{document}
`;
const CHAP = `\\section{Chapter}
The chapter has a problem: \\undefinedcommandxyz here.
`;
const EXTRA = 'Extra notes, not typeset.\nA second line.\n';
const NOTES = 'Notes of the same name, in a folder.\n';

let tmp = '';
let proj = '';
let a: App;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

interface Tab {
  file: string;
  label: string;
  selected: boolean;
  dirty: boolean;
}
const tabs = (): Promise<Tab[]> =>
  a.page.locator('[data-testid="editor-tab"]').evaluateAll((es) =>
    es.map((e) => {
      const el = e as HTMLElement;
      return { file: el.dataset['file'] ?? '', label: el.dataset['label'] ?? '', selected: el.getAttribute('aria-selected') === 'true', dirty: el.dataset['dirty'] === 'true' };
    }),
  );
const files = async (): Promise<string[]> => (await tabs()).map((t) => t.file);
const active = async (): Promise<string | null> => (await tabs()).find((t) => t.selected)?.file ?? null;
const tab = (file: string) => a.page.locator(`[data-testid="editor-tab"][data-file="${file}"]`);
const disk = (rel: string): Promise<string> => readFile(path.join(proj, rel), 'utf8');

async function openFile(rel: string): Promise<void> {
  await a.path('open-file', path.join(proj, rel));
  await a.clickMenu('open-file');
  await waitUntil(`${rel} shown`, async () => (await active()) === rel && (await probe(a.page, (ed) => ed.file()).catch(() => null)) === rel, 30_000);
}

/** Type at the end of line `line` of the file on screen. */
async function typeAt(line: number, text: string): Promise<void> {
  const p = a.page;
  await probe(p, (ed, x: number) => ed.select(ed.pos(x, 10_000)), line);
  await p.getByTestId('editor-text').focus();
  await p.keyboard.insertText(text);
}

async function shot(name: string, height = 120): Promise<void> {
  const box = await a.page.getByTestId('editor-pane').boundingBox();
  assert.ok(box, 'the editor pane');
  await a.page.screenshot({ path: path.join(SHOTS, name), clip: { x: box.x, y: box.y, width: box.width, height }, scale: 'device', animations: 'disabled' });
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-tabs-')));
  proj = path.join(tmp, 'proj');
  await mkdir(path.join(proj, 'notes'), { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'chap.tex'), CHAP);
  await writeFile(path.join(proj, 'extra.tex'), EXTRA);
  await writeFile(path.join(proj, 'notes', 'chap.tex'), NOTES);
  for (let i = 1; i <= 9; i++) await writeFile(path.join(proj, `section-${i}.tex`), `Section ${i}.\n`);
  git(proj, 'init', '-q', '-b', 'main');
  git(proj, 'add', '.');
  git(proj, 'commit', '-q', '-m', 'start');
  await mkdir(SHOTS, { recursive: true });

  a = await App.launch({
    userData: path.join(tmp, 'user-data'),
    warmFormats: true,
    args: ['--force-device-scale-factor=2'],
    settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } }, ui: { theme: 'light' } },
  });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) {
    await chmod(path.join(proj, 'notes'), 0o755).catch(() => undefined);
    await rm(tmp, { recursive: true, force: true });
  }
});

test('two files open give two tabs; switching keeps each file’s text, cursor and undo history', async () => {
  const p = a.page;
  assert.deepEqual(await tabs(), [{ file: 'main.tex', label: 'main.tex', selected: true, dirty: false }]);
  assert.equal(await p.getByTestId('editor-tabs').getAttribute('role'), 'tablist');
  assert.equal(await tab('main.tex').getAttribute('role'), 'tab');
  assert.equal(await tab('main.tex').getAttribute('title'), 'main.tex');

  await typeAt(4, ' ALPHA');
  const mainCursor = await probe(p, (ed) => ed.cursor());
  const mainText = await probe(p, (ed) => ed.text());
  assert.ok(mainText.includes('main file. ALPHA'));
  await waitUntil('main.tex marked unsaved', async () => (await tabs())[0]!.dirty);

  await openFile('extra.tex');
  assert.deepEqual(await files(), ['main.tex', 'extra.tex'], 'a second tab, after the first');
  assert.equal((await tabs()).find((t) => t.file === 'main.tex')?.dirty, true, 'the first keeps its mark');
  await typeAt(1, ' BETA');
  const extraCursor = await probe(p, (ed) => ed.cursor());

  // back by a click on the tab: the text, the cursor and the focus in the text
  await tab('main.tex').click();
  await waitUntil('main.tex shown', async () => (await probe(p, (ed) => ed.file())) === 'main.tex');
  assert.equal(await probe(p, (ed) => ed.text()), mainText);
  assert.equal(await probe(p, (ed) => ed.cursor()), mainCursor);
  assert.equal(await p.evaluate(() => document.activeElement?.className), 'ed-cm', 'the text has the focus after a click on a tab');
  // its own undo history: ALPHA goes, and the mark with it
  await p.keyboard.press('Meta+z');
  assert.equal(await probe(p, (ed) => ed.text()), MAIN);
  await waitUntil('main.tex clean again', async () => !(await tabs())[0]!.dirty);

  await tab('extra.tex').click();
  await waitUntil('extra.tex shown', async () => (await probe(p, (ed) => ed.file())) === 'extra.tex');
  assert.equal(await probe(p, (ed) => ed.cursor()), extraCursor);
  assert.ok((await probe(p, (ed) => ed.text())).includes('not typeset. BETA'));
  await p.keyboard.press('Meta+z');
  assert.equal(await probe(p, (ed) => ed.text()), EXTRA);
  await p.keyboard.press('Meta+Shift+z');
  assert.ok((await probe(p, (ed) => ed.text())).includes('BETA'), 'redo in the same file');
  await p.keyboard.press('Meta+z');
  assert.deepEqual((await tabs()).map((t) => t.dirty), [false, false]);
});

test('an outline entry and a problem pointing into another file open a tab; the first stays', async () => {
  const p = a.page;
  await tab('main.tex').click();
  await a.clickMenu('show-outline');
  const entry = p.locator('[data-testid="outline-entry"]', { hasText: 'Chapter' });
  await entry.waitFor({ timeout: 240_000 });
  await entry.locator('button').click();
  await waitUntil('chap.tex opened from the outline', async () => (await active()) === 'chap.tex', 30_000);
  assert.deepEqual(await files(), ['main.tex', 'extra.tex', 'chap.tex']);

  // closed (clean: no save), the tab before it is shown
  await tab('chap.tex').locator('[data-testid="editor-tab-close"]').click();
  await waitUntil('chap.tex closed', async () => !(await files()).includes('chap.tex'));
  assert.equal(await active(), 'extra.tex', 'the neighbour is shown');

  await tab('main.tex').click();
  await a.clickMenu('show-problems');
  const problem = p.locator('[data-testid="problem"][data-file="chap.tex"]').first();
  await problem.waitFor({ timeout: 240_000 });
  await problem.click();
  await waitUntil('chap.tex opened from Problems', async () => (await active()) === 'chap.tex', 30_000);
  assert.deepEqual(await files(), ['main.tex', 'extra.tex', 'chap.tex'], 'main.tex is still open, a click away');
  assert.equal(await probe(p, (ed) => ed.line()), 2, 'at the problem’s line');
  await tab('main.tex').click();
  assert.equal(await probe(p, (ed) => ed.text()), MAIN);
});

test('files of the same name told apart; the unsaved mark; closing saves first, and a failed save keeps the tab', async () => {
  const p = a.page;
  await openFile('notes/chap.tex');
  const labels = Object.fromEntries((await tabs()).map((t) => [t.file, t.label]));
  assert.equal(labels['chap.tex'], 'chap.tex');
  assert.equal(labels['notes/chap.tex'], 'notes/chap.tex');
  assert.equal(await tab('notes/chap.tex').locator('.ed-tab-dir').innerText(), 'notes/');

  // the mark comes with an edit and goes with a save
  await typeAt(1, ' SAVED');
  await waitUntil('marked', async () => (await tabs()).find((t) => t.file === 'notes/chap.tex')!.dirty);
  assert.match((await tab('notes/chap.tex').getAttribute('title')) ?? '', /unsaved/);
  await a.clickMenu('save');
  await waitUntil('mark gone after a save', async () => !(await tabs()).find((t) => t.file === 'notes/chap.tex')!.dirty);
  assert.ok((await disk('notes/chap.tex')).includes('SAVED'));

  // a save that fails (the folder cannot be written): the tab stays, still unsaved, and the status bar says why
  await typeAt(1, ' DELTA');
  await chmod(path.join(proj, 'notes'), 0o555);
  try {
    await tab('notes/chap.tex').locator('[data-testid="editor-tab-close"]').click();
    const status = p.getByTestId('status-message');
    await waitUntil('refused in the status bar', async () => (await status.getAttribute('data-close-refused')) === 'notes/chap.tex', 10_000);
    assert.match(await status.innerText(), /notes\/chap\.tex was not closed: it was not saved/);
    assert.ok((await files()).includes('notes/chap.tex'), 'the tab stays');
    assert.equal((await tabs()).find((t) => t.file === 'notes/chap.tex')?.dirty, true);
    assert.ok(!(await disk('notes/chap.tex')).includes('DELTA'));
  } finally {
    await chmod(path.join(proj, 'notes'), 0o755);
  }
  // now it can be saved: closing saves, then closes; the session was told nothing of a close
  const sentBefore = await p.evaluate(() => (window as unknown as { __tf: { files: unknown[] } }).__tf.files.length);
  await tab('notes/chap.tex').locator('[data-testid="editor-tab-close"]').click();
  await waitUntil('closed after saving', async () => !(await files()).includes('notes/chap.tex'), 10_000);
  assert.ok((await disk('notes/chap.tex')).includes('SAVED DELTA'), 'saved before it closed');
  assert.equal(await active(), 'chap.tex', 'the tab before it is shown');
  const sent = await p.evaluate((n) => (window as unknown as { __tf: { files: Array<{ changes: Array<{ deleted?: boolean }> }> } }).__tf.files.slice(n), sentBefore);
  assert.ok(!sent.some((m) => m.changes.some((c) => c.deleted)), 'no file reported gone');
  assert.equal((await tabs()).find((t) => t.file === 'chap.tex')?.label, 'chap.tex', 'alone with its name again, the bare name');
});

test('next and previous tab by key; the strip from the keyboard; a middle click closes', async () => {
  const p = a.page;
  await tab('main.tex').click();
  assert.deepEqual(await files(), ['main.tex', 'extra.tex', 'chap.tex']);
  const step = async (key: string, to: string): Promise<void> => {
    await p.keyboard.press(key);
    await waitUntil(`${key} → ${to}`, async () => (await active()) === to && (await probe(p, (ed) => ed.file())) === to, 5000);
  };
  await step('Control+Tab', 'extra.tex');
  await step('Control+Tab', 'chap.tex');
  await step('Control+Tab', 'main.tex');
  await step('Control+Shift+Tab', 'chap.tex');
  await step('Meta+Shift+BracketLeft', 'extra.tex');
  await step('Meta+Shift+BracketRight', 'chap.tex');
  assert.equal(await p.evaluate(() => document.activeElement?.className), 'ed-cm', 'the text keeps the focus');

  // the menu: Close Window keeps a key of its own, Close Tab has ⌘W
  assert.equal((await a.menuItem('close-window'))?.accelerator, 'CmdOrCtrl+Shift+W');
  assert.match((await a.menuItem('cmd:file.close-tab'))?.accelerator ?? '', /^(Cmd|CmdOrCtrl|Command)\+W$/);
  assert.equal((await a.menuItem('cmd:view.next-tab'))?.label, 'Next Tab');

  // the keyboard: the active tab is the one tab stop; arrows move and show; Enter goes to the text
  await tab('chap.tex').focus();
  assert.deepEqual(await p.locator('[data-testid="editor-tab"]').evaluateAll((es) => es.map((e) => (e as HTMLElement).tabIndex)), [-1, -1, 0]);
  await p.keyboard.press('ArrowRight');
  await waitUntil('wrapped round to main.tex', async () => (await active()) === 'main.tex');
  assert.equal(await p.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['file']), 'main.tex', 'the focus moves with it');
  await p.keyboard.press('End');
  await waitUntil('End', async () => (await active()) === 'chap.tex');
  await p.keyboard.press('Enter');
  assert.equal(await p.evaluate(() => document.activeElement?.className), 'ed-cm');

  // a middle click closes (clean: at once)
  await tab('extra.tex').click({ button: 'middle' });
  await waitUntil('extra.tex closed', async () => !(await files()).includes('extra.tex'));
  assert.equal(await active(), 'chap.tex', 'closing another tab leaves the active one');
  await openFile('extra.tex');
  assert.deepEqual(await files(), ['main.tex', 'chap.tex', 'extra.tex'], 'opened again, at the end');
  // Delete on a focused tab closes it, and the focus stays in the strip
  await tab('extra.tex').focus();
  await p.keyboard.press('Delete');
  await waitUntil('closed by Delete', async () => !(await files()).includes('extra.tex'));
  assert.equal(await p.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['file']), 'chap.tex');
});

test('screenshots: the header in both schemes and overflowing; the change marks', async () => {
  const p = a.page;
  // three tabs: one unsaved, one active
  await openFile('chap.tex');
  await openFile('extra.tex');
  await tab('chap.tex').click();
  await typeAt(1, ' (draft)');
  await tab('extra.tex').click();
  await p.mouse.move(0, 0);
  await sleep(200);
  await shot('header-light.png');
  await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await sleep(200);
  await shot('header-dark.png');
  await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));

  // the change marks: changed, deleted and added lines of main.tex
  await openFile('main.tex');
  const text = await probe(p, (ed) => ed.text());
  const ch = text.indexOf('apples are red');
  await probe(p, (ed, x: [number, number]) => ed.select(x[0], x[1]), [ch, ch + 'apples are red'.length]);
  await p.getByTestId('editor-text').focus();
  await p.keyboard.insertText('apples are green');
  const t2 = await probe(p, (ed) => ed.text());
  const del = t2.indexOf('Line to delete');
  await probe(p, (ed, x: [number, number]) => ed.select(x[0], x[1]), [del, t2.indexOf('\n', del) + 1]);
  await p.keyboard.press('Backspace');
  const t3 = await probe(p, (ed) => ed.text());
  await probe(p, (ed, x: number) => ed.select(x), t3.indexOf('\n', t3.indexOf('Anchor line')));
  await p.keyboard.press('Enter');
  await p.keyboard.insertText('A new line about dates.');
  await waitUntil('three kinds of mark', async () => {
    const kinds = await p.locator('.cm-tf-change').evaluateAll((es) => es.map((e) => e.className));
    return ['changed', 'added', 'deleted'].every((k) => kinds.some((c) => c.includes(`cm-tf-change-${k}`)));
  }, 20_000).catch(async (err: Error) => {
    const marks = await p.locator('.cm-tf-change').evaluateAll((es) => es.map((e) => e.className));
    const gutters = await p.locator('.cm-tf-changes').count();
    throw new Error(`${err.message}: gutters ${gutters}, marks ${JSON.stringify(marks)}, file ${await probe(p, (ed) => ed.file())}`);
  });
  // a few pixels of air between the bar and the gutter's border
  const gap = await p.locator('.cm-tf-change-changed').first().evaluate((e) => {
    const gutters = e.closest('.cm-gutters')!.getBoundingClientRect();
    return gutters.right - 1 - e.getBoundingClientRect().right;
  });
  assert.ok(gap >= 3, `the bar stands clear of the border (${gap}px)`);
  const gutter = await p.locator('.cm-gutters').boundingBox();
  const line = await p.locator('.cm-line', { hasText: 'Opening' }).boundingBox();
  assert.ok(gutter && line);
  const clip = { x: gutter.x, y: line.y - 4, width: 260, height: 150 };
  await p.mouse.move(0, 0);
  await p.screenshot({ path: path.join(SHOTS, 'gutter-light.png'), clip, scale: 'device', animations: 'disabled' });
  await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await sleep(200);
  await p.screenshot({ path: path.join(SHOTS, 'gutter-dark.png'), clip, scale: 'device', animations: 'disabled' });
  await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  for (let i = 0; i < 8 && (await tabs()).find((t) => t.file === 'main.tex')?.dirty; i++) await p.keyboard.press('Meta+z');
  assert.equal(await probe(p, (ed) => ed.text()), MAIN, 'main.tex as it was');

  // enough tabs to overflow: the strip scrolls, the active tab in view
  for (let i = 1; i <= 9; i++) await openFile(`section-${i}.tex`);
  const strip = p.getByTestId('editor-tabs');
  const geometry = await strip.evaluate((s) => {
    const act = s.querySelector('[aria-selected="true"]')!.getBoundingClientRect();
    const r = s.getBoundingClientRect();
    return { over: s.scrollWidth > s.clientWidth, inView: act.left >= r.left - 1 && act.right <= r.right + 1, right: s.dataset['moreRight'], left: s.dataset['moreLeft'] };
  });
  assert.ok(geometry.over, 'the strip overflows');
  assert.ok(geometry.inView, 'the active tab is in view');
  assert.equal(geometry.left, 'true', 'faded at the left, where tabs are scrolled out of view');
  await sleep(200);
  await shot('header-overflow-light.png');
  // the first tab, shown again, is scrolled into view
  await tab('main.tex').click();
  assert.ok(await strip.evaluate((s) => s.scrollLeft < 20));
});

test('⌘W: with two tabs or more it closes the tab on screen, saving it first; with one, the window', async () => {
  const p = a.page;
  await tab('extra.tex').click();
  await p.getByTestId('editor-text').focus();
  while ((await files()).length > 2) {
    const before = await files();
    const was = await active();
    await p.keyboard.press('Meta+w');
    await waitUntil('a tab closed by ⌘W', async () => (await files()).length === before.length - 1, 10_000);
    assert.ok(!(await files()).includes(was!), `${was} closed`);
  }
  // chap.tex had unsaved text: saved before it closed (if it is gone)
  if (!(await files()).includes('chap.tex')) assert.ok((await disk('chap.tex')).includes('(draft)'));
  const [first, second] = await files();
  await tab(second!).click();
  await typeAt(1, ' LAST');
  await p.keyboard.press('Meta+w');
  await waitUntil('down to one tab', async () => (await files()).length === 1, 10_000);
  assert.ok((await disk(second!)).includes('LAST'), 'saved first');
  assert.equal(await active(), first);
  const closed = p.waitForEvent('close', { timeout: 15_000 });
  // (the window may be gone before the key press is acknowledged)
  await p.keyboard.press('Meta+w').catch(() => undefined);
  await closed;
});
