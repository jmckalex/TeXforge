/**
 * The editor's tabs and its header (docs/11 §5, packages/editor/src/tabs.ts), in the real app,
 * headless, as the beta and project suites are:
 *
 *   two files open give two tabs, and switching keeps each file's text, cursor and undo history;
 *   an outline entry and a problem pointing into another file open a tab, and the first stays;
 *   files with the same base name are told apart; the unsaved mark comes and goes; closing saves
 *   first, and a save that fails keeps the tab and says why; next and previous tab by
 *   Ctrl+Tab / Ctrl+Shift+Tab and ⇧⌘] / ⇧⌘[; the strip from the keyboard; a middle click closes;
 *   the side bar's file list renames in place (an open file's tab keeps its unsaved text, and the
 *   document typeset is typeset under its new name, `.texforge.toml`'s main and [engines] key
 *   following it, or left as they were with a notice when the file cannot be changed safely),
 *   makes folders and files, and moves to the Trash (a folder in the run's user data); ⌘W with
 *   two tabs closes one, with one the window.
 *
 * Screenshots of the header (light, dark, overflowing) and of the change marks' gutter, at
 * device scale 2, go to TEXFORGE_SHOTS (default test/artifacts/).
 *
 *   npm run e2e:tabs -w @texforge/app
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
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

/** An entry of the side bar's file list (a file's or a folder's row). */
const entry = (rel: string) => a.page.locator(`.sb-entry[data-path="${rel}"]`);
/** What the file list's context menu picks next (main's seam: file-menu.ts), and the menus asked for. */
const menuPicks = (label: string | null): Promise<void> =>
  a.app.evaluate((_e, l) => {
    const g = globalThis as unknown as { texforgeFileMenuSeam?: unknown; __fileMenus?: unknown[] };
    g.__fileMenus ??= [];
    g.texforgeFileMenuSeam = (r: unknown) => {
      g.__fileMenus!.push(r);
      return l;
    };
  }, label);
const sentFiles = (from: number): Promise<Array<{ file: string; text?: string; deleted?: boolean }>> =>
  a.page.evaluate((n) => (window as unknown as { __tf: { files: Array<{ changes: Array<{ file: string; text?: string; deleted?: boolean }> }> } }).__tf.files.slice(n).flatMap((m) => m.changes), from);
const sentCount = (): Promise<number> => a.page.evaluate(() => (window as unknown as { __tf: { files: unknown[] } }).__tf.files.length);
const exists = (rel: string): Promise<boolean> => stat(path.join(proj, rel)).then(() => true, () => false);

test('the file list: rename in place (an open file keeps its unsaved text), New Folder, New File… in a folder, Move to Trash', async () => {
  const p = a.page;
  await writeFile(path.join(proj, 'draft.tex'), 'Draft text.\n');
  await writeFile(path.join(proj, 'trash-me.tex'), 'Old notes.\n');
  await a.clickMenu('show-files');
  await entry('trash-me.tex').waitFor({ timeout: 10_000 });
  await openFile('draft.tex');
  await typeAt(1, ' UNSAVED');
  await waitUntil('draft.tex unsaved', async () => (await tabs()).find((t) => t.file === 'draft.tex')?.dirty === true);
  const order = await files();

  // Return on its row: the name is typed in place, the part before the extension selected
  await entry('draft.tex').focus();
  await p.keyboard.press('Enter');
  const input = p.getByTestId('rename-input');
  await input.waitFor();
  assert.equal(await input.inputValue(), 'draft.tex');
  assert.deepEqual(await input.evaluate((e) => [(e as HTMLInputElement).selectionStart, (e as HTMLInputElement).selectionEnd]), [0, 5]);
  // a name that is taken is refused, with the reason, and nothing changes; Esc leaves it
  await p.keyboard.type('extra');
  await p.keyboard.press('Enter');
  await waitUntil('refused', async () => (await p.getByTestId('rename-error').count()) === 1, 5000);
  assert.match(await p.getByTestId('rename-error').innerText(), /“extra\.tex” is already taken/);
  assert.equal(await disk('extra.tex'), EXTRA);
  await p.keyboard.press('Escape');
  await waitUntil('back to its row', async () => (await input.count()) === 0, 5000);
  assert.equal(await p.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['path']), 'draft.tex', 'the keyboard on its row');

  // renamed: the tab keeps its place, its unsaved text and its undo; the session hears the old name is gone
  const before = await sentCount();
  await p.keyboard.press('Enter');
  await input.waitFor();
  await p.keyboard.type('final');
  await p.keyboard.press('Enter');
  await waitUntil('renamed', async () => (await files()).includes('final.tex'), 10_000);
  assert.deepEqual(await files(), order.map((f) => (f === 'draft.tex' ? 'final.tex' : f)), 'in the same place among the tabs');
  assert.equal(await active(), 'final.tex');
  assert.equal((await tabs()).find((t) => t.file === 'final.tex')?.dirty, true, 'still unsaved');
  assert.equal(await probe(p, (ed) => ed.text()), 'Draft text. UNSAVED\n');
  assert.equal(await disk('final.tex'), 'Draft text.\n', 'on disk as it was saved');
  assert.ok(!(await exists('draft.tex')));
  await entry('final.tex').waitFor({ timeout: 5000 });
  assert.equal(await entry('draft.tex').count(), 0);
  // the old name is gone for the session, and the new name has the editor's text
  await waitUntil('the session told', async () => {
    const sent = await sentFiles(before);
    return sent.some((c) => c.file === 'draft.tex' && c.deleted) && sent.some((c) => c.file === 'final.tex' && c.text === 'Draft text. UNSAVED\n');
  }, 5000).catch(async (err: Error) => {
    const log = (await a.log()).filter((r) => r.dir === 'out' && r.type === 'files').slice(-6);
    throw new Error(`${err.message}: sent ${JSON.stringify(await sentFiles(before))}; log ${JSON.stringify(log)}`);
  });
  await sleep(800);
  assert.equal(await p.locator('[data-testid="notice"][data-id^="disk:"]').count(), 0, 'not taken for a change made by another program');
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  assert.equal(await probe(p, (ed) => ed.text()), 'Draft text.\n', 'its undo history came with it');
  await p.keyboard.press('Meta+Shift+z');

  // New Folder, on the list below its entries: `untitled folder`, its name ready to be typed
  await menuPicks('New Folder');
  await p.getByTestId('sidebar-files').dispatchEvent('contextmenu');
  await input.waitFor({ timeout: 10_000 });
  assert.equal(await input.getAttribute('data-path'), 'untitled folder');
  assert.ok((await stat(path.join(proj, 'untitled folder'))).isDirectory());
  await p.keyboard.type('figures');
  await p.keyboard.press('Enter');
  await entry('figures').waitFor({ timeout: 10_000 });
  assert.ok((await stat(path.join(proj, 'figures'))).isDirectory(), 'made and renamed');
  assert.ok(!(await exists('untitled folder')));

  // New File… in that folder's menu: the panel starts there
  await a.app.evaluate((_e, file) => {
    const g = globalThis as unknown as { texforgePathSeam: (purpose: string, o: { defaultPath?: string }) => string | null; __newFileAt?: string };
    const old = g.texforgePathSeam;
    g.texforgePathSeam = (purpose, o) => {
      if (purpose !== 'new-file') return old(purpose, o);
      g.__newFileAt = o.defaultPath;
      return file;
    };
  }, path.join(proj, 'figures', 'plot.tex'));
  await menuPicks('New File…');
  await entry('figures').click({ button: 'right' });
  await waitUntil('figures/plot.tex open', async () => (await active()) === 'figures/plot.tex', 10_000);
  const startedAt = await a.app.evaluate(() => (globalThis as unknown as { __newFileAt?: string }).__newFileAt);
  assert.equal(path.dirname(startedAt ?? ''), path.join(proj, 'figures'));
  const menus = await a.app.evaluate(() => (globalThis as unknown as { __fileMenus: Array<{ path: string; items: string[] }> }).__fileMenus);
  assert.deepEqual(menus.at(-1), { path: 'figures', folder: true, items: ['New File…', 'New Folder', 'Reveal in Finder', 'Rename', 'Move to Trash'] });

  // Move to Trash, ⌘⌫ on a file not open: nothing asked; it goes to the run's own Trash, never the user's
  const asked = (await a.prompts()).length;
  const sentBefore = await sentCount();
  await entry('trash-me.tex').focus();
  await p.keyboard.press('Meta+Backspace');
  await waitUntil('trash-me.tex gone', async () => !(await exists('trash-me.tex')) && (await entry('trash-me.tex').count()) === 0, 10_000);
  assert.equal((await a.prompts()).length, asked, 'no question');
  const trashed = await readdir(path.join(a.userData, 'Trash'));
  assert.ok(trashed.some((f) => f.endsWith('-trash-me.tex')), 'in the run’s Trash folder');
  await waitUntil('the session hears it is gone', async () => (await sentFiles(sentBefore)).some((c) => c.file === 'trash-me.tex' && c.deleted), 5000);

  // an open file with unsaved changes: asked first; Cancel keeps everything
  await menuPicks('Move to Trash');
  await entry('final.tex').click({ button: 'right' });
  await waitUntil('asked', async () => (await a.prompts()).length === asked + 1, 10_000);
  const q = (await a.prompts()).at(-1)!;
  assert.equal(q.purpose, 'trash');
  assert.match(q.message, /Move “final\.tex” to the Trash\?/);
  assert.match(q.detail ?? '', /unsaved changes/);
  await sleep(300);
  assert.ok(await exists('final.tex'), 'cancelled: still there');
  assert.ok((await files()).includes('final.tex'));
  await a.answer('trash', 0);
  try {
    await entry('final.tex').click({ button: 'right' });
    await waitUntil('final.tex trashed, its tab closed', async () => !(await exists('final.tex')) && !(await files()).includes('final.tex'), 10_000);
  } finally {
    await a.answer('trash', null);
  }

  // a folder: its open files' tabs close (clean: nothing asked)
  const n = (await a.prompts()).length;
  await menuPicks('Move to Trash');
  await entry('figures').click({ button: 'right' });
  await waitUntil('figures trashed', async () => !(await exists('figures')) && !(await files()).includes('figures/plot.tex'), 10_000);
  assert.equal((await a.prompts()).length, n);
  await menuPicks(null);
});

test('the file list’s Reveal in Finder: the entry clicked, a link as itself, the folder opened for the list; one gone is said', async () => {
  const p = a.page;
  await writeFile(path.join(proj, 'photo.png'), 'not really a picture');
  await symlink(path.join(proj, 'extra.tex'), path.join(proj, 'alias.tex'));
  await a.clickMenu('show-files');
  await entry('photo.png').waitFor({ timeout: 10_000 });
  await entry('alias.tex').waitFor({ timeout: 10_000 });
  // headless there is no Finder: main keeps what it would have shown (windows.ts)
  const revealed = (): Promise<string[]> => a.app.evaluate(() => (globalThis as { texforgeRevealed?: string[] }).texforgeRevealed ?? []);
  const items = async (): Promise<string[]> => (await a.app.evaluate(() => (globalThis as unknown as { __fileMenus: Array<{ items: string[] }> }).__fileMenus)).at(-1)!.items;
  const shows = async (rel: string, rightClick: () => Promise<unknown>): Promise<void> => {
    const n = (await revealed()).length;
    await rightClick();
    await waitUntil(`${rel || 'the folder opened'} shown`, async () => (await revealed()).length === n + 1, 5000);
    assert.equal((await revealed()).at(-1), path.join(proj, rel));
  };
  await menuPicks('Reveal in Finder');
  // one the editor does not open, too (its row is aria-disabled, which takes the right click all the same)
  await shows('photo.png', () => entry('photo.png').click({ button: 'right', force: true }));
  assert.deepEqual(await items(), ['Open', 'Reveal in Finder', 'Rename', 'Move to Trash']);
  await shows('alias.tex', () => entry('alias.tex').click({ button: 'right' })); // the link, not extra.tex
  await shows('notes', () => entry('notes').click({ button: 'right' }));
  await shows('', () => p.getByTestId('sidebar-files').dispatchEvent('contextmenu'));
  assert.deepEqual(await items(), ['New File…', 'New Folder', 'Reveal in Finder']);
  // gone between the right click and the choice: the usual words, and no Finder
  const n = (await revealed()).length;
  await a.app.evaluate((_e, file) => {
    (globalThis as { texforgeFileMenuSeam?: unknown }).texforgeFileMenuSeam = () => {
      process.getBuiltinModule('node:fs').rmSync(file);
      return 'Reveal in Finder';
    };
  }, path.join(proj, 'photo.png'));
  await entry('photo.png').click({ button: 'right', force: true });
  await waitUntil('said', async () => (await p.getByTestId('status-message').innerText()).includes('photo.png is not there any more.'), 5000);
  assert.equal((await revealed()).length, n);
  await menuPicks(null);
  await rm(path.join(proj, 'alias.tex'));
});

test('renaming the document being typeset: it is typeset under its new name; .texforge.toml’s main and [engines] key follow', async () => {
  const p = a.page;
  const toml = path.join(proj, '.texforge.toml');
  const settings = '# the paper’s settings\n[project]\nmain = "main.tex"   # the paper\n\n[engines]\n"main.tex" = "pdflatex"  # its own\n';
  await writeFile(toml, settings);
  await tab('main.tex').click();
  await waitUntil('main.tex typeset, its engine from .texforge.toml', async () => {
    const engine = p.getByTestId('status-engine');
    return (await engine.getAttribute('data-document')) === 'main.tex' && /for this file/.test((await engine.getAttribute('title')) ?? '');
  }, 10_000);
  const from = await a.logLength();
  await menuPicks('Rename');
  await entry('main.tex').click({ button: 'right' });
  const input = p.getByTestId('rename-input');
  await input.waitFor();
  await p.keyboard.type('paper');
  await p.keyboard.press('Enter');
  await waitUntil('renamed', async () => (await files()).includes('paper.tex') && (await exists('paper.tex')), 10_000);
  await waitUntil('typeset as paper.tex', async () => (await p.getByTestId('status-engine').getAttribute('data-document')) === 'paper.tex', 10_000);
  // a new session for it, which typesets it
  await waitUntil('a session opened on paper.tex, and a page from it', async () => {
    const log = await a.log(from);
    const open = log.find((r) => r.dir === 'out' && r.type === 'open' && r.m['main'] === 'paper.tex');
    return open !== undefined && log.some((r) => r.dir === 'in' && r.type === 'page' && r.slot === open.slot);
  }, 120_000);
  assert.equal(await p.locator('[data-testid="file-entry"][data-path="paper.tex"] .badge').innerText(), 'main', 'marked as the document typeset');
  // the project file names it by its new name, each where it stood, its comments and the rest kept
  await waitUntil('.texforge.toml follows', async () => (await disk('.texforge.toml')) !== settings, 10_000);
  assert.equal(await disk('.texforge.toml'), settings.replace('main = "main.tex"', 'main = "paper.tex"').replace('"main.tex" = "pdflatex"', '"paper.tex" = "pdflatex"'));
  await waitUntil('its engine still from .texforge.toml', async () => /^paper\.tex: pdfLaTeX \(from \.texforge\.toml, for this file\)/.test((await p.getByTestId('status-engine').getAttribute('title')) ?? ''), 10_000);
  assert.equal(await p.locator('[data-testid=notice][data-id=rename-toml]').count(), 0, 'no notice');
  await menuPicks(null);
});

test('a .texforge.toml that cannot be changed safely is left as it was, and a notice says it still names the old name', async () => {
  const p = a.page;
  const toml = path.join(proj, '.texforge.toml');
  // a dotted key, which the TOML editor does not change
  const byHand = 'project.main = "paper.tex"   # written by hand\n';
  await writeFile(toml, byHand);
  await waitUntil('read again', async () => !/for this file/.test((await p.getByTestId('status-engine').getAttribute('title')) ?? ''), 10_000);
  await menuPicks('Rename');
  await entry('paper.tex').click({ button: 'right' });
  await p.getByTestId('rename-input').waitFor();
  await p.keyboard.type('final');
  await p.keyboard.press('Enter');
  await waitUntil('renamed', async () => (await exists('final.tex')) && !(await exists('paper.tex')), 10_000);
  const notice = p.locator('[data-testid=notice][data-id=rename-toml]');
  await notice.waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await notice.getByTestId('notice-text').textContent(), '.texforge.toml still names paper.tex');
  assert.match((await notice.getByTestId('notice-detail').textContent()) ?? '', /^TeXforge could not change it safely: project\.main is written in a form this cannot change .*change it by hand\.$/);
  assert.equal(await disk('.texforge.toml'), byHand, 'byte for byte as it was');
  assert.deepEqual((await readdir(proj)).filter((n) => n.endsWith('.tf-save')), [], 'no temporary file left');
  await waitUntil('typeset as final.tex', async () => (await p.getByTestId('status-engine').getAttribute('data-document')) === 'final.tex', 10_000);
  await notice.getByTestId('notice-close').click();
  await rm(toml);
  await menuPicks(null);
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
