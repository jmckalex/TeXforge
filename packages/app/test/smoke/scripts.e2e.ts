/**
 * Snippets and scripts (docs/18) in the real application, hidden, with a scratch data folder and
 * prompt.ts's seams answering every dialog; nothing is typeset (the window's sessions are held).
 *
 * Tab expansion with a mirrored field and one undo step; automatic expansion in mathematics only;
 * regular-expression triggers; a user's command on its key; a file added on disk and used without
 * a restart; a project's own snippets and their notice; an import from VS Code; a script's
 * `tf.run` of a permission command refused; a keyboard macro recorded and replayed; the Snippets
 * page opening on the user's file.
 *
 *   npm run e2e:scripts -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';

const MAIN = ['\\documentclass{article}', '\\usepackage{amsmath}', '\\begin{document}', 'Hello world.', '', '\\end{document}', ''].join('\n');

const MINE = [
  'snippet "(\\d+)pct" "percent" rA',
  '\\1\\,\\%',
  'endsnippet',
  '',
  'key Mod-Alt-u',
  'command shout "Shout the Selection"',
  'tf.selection.replace(tf.selection.text.toUpperCase());',
  'endcommand',
  '',
  'command try-grant "Try a Grant"',
  'await tf.run("project.settings");',
  'endcommand',
  '',
].join('\n');

let tmp = '';
let userData = '';
let proj = '';
let a: App;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const text = (): Promise<string> => probe(a.page, (ed) => ed.text());
async function waitText(what: string, ok: (t: string) => boolean, timeout = 5000): Promise<string> {
  let t = '';
  await waitUntil(what, async () => ok((t = await text())), timeout).catch((err: Error) => {
    throw new Error(`${err.message}; the text: ${JSON.stringify(t)}`);
  });
  return t;
}
async function setText(s: string): Promise<void> {
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+a');
  await a.page.keyboard.insertText(s);
  await waitText('the new text', (t) => t === s);
}
/** The text with `|` where the cursor is to be; the editor focused there. */
async function at(s: string): Promise<void> {
  const i = s.indexOf('|');
  await setText(s.replace('|', ''));
  await probe(a.page, (ed, x: number) => ed.select(x, x), i);
}
const notices = (): Promise<string[]> => a.page.getByTestId('notice-text').allTextContents();
const menuItem = (id: string): Promise<{ label: string; enabled: boolean } | null> =>
  a.app.evaluate(({ Menu }, itemId) => {
    const it = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    return it ? { label: it.label, enabled: it.enabled } : null;
  }, id);

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-scripts-')));
  userData = path.join(tmp, 'user-data');
  proj = path.join(tmp, 'paper');
  await mkdir(path.join(userData, 'snippets'), { recursive: true });
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(userData, 'snippets', 'mine.snippets'), MINE);
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  // snippets are off until turned on (settings.ts)
  a = await App.launch({ userData, settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } }, snippets: { enabled: true } } });
  await a.hold(['open']);
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
  await waitUntil('the user’s command in the menu', async () => (await menuItem('script:script.user.shout')) !== null, 20_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('Tab expands beg into an environment whose name is typed once; one undo step gives back the trigger', async () => {
  await at(MAIN.replace('Hello world.\n', 'Hello world.\n|'));
  await a.page.keyboard.type('beg');
  await a.page.keyboard.press('Tab');
  await waitText('the environment', (t) => t.includes('\\begin{environment}') && t.includes('\\end{environment}'));
  await a.page.keyboard.press('Meta+z');
  await waitText('beg again', (t) => t.includes('Hello world.\nbeg\n') && !t.includes('\\begin{environment}'));
  await a.page.keyboard.press('Tab');
  await a.page.keyboard.type('itemize');
  await waitText('the name mirrored', (t) => t.includes('\\begin{itemize}') && t.includes('\\end{itemize}'));
  await a.page.keyboard.press('Tab');
  await a.page.keyboard.type('one');
  await waitText('into the body', (t) => /\\begin\{itemize\}\n\s*one\n\\end\{itemize\}/.test(t));
});

test('snippets for mathematics expand as typed in mathematics only', async () => {
  await at(MAIN.replace('Hello world.', 'Text |.'));
  // in text a backtick opens TeX's quotes, and `a stays as typed
  await a.page.keyboard.type('`a');
  await waitText('TeX’s quotes in text', (t) => t.includes("Text `a'."));
  await a.page.keyboard.type("' x1 ");
  await waitText('nothing in text', (t) => t.includes("Text `a' x1 ."));
  // in mathematics a backtick is itself, and AUCTeX's keys give the Greek letters
  await a.page.keyboard.type('mk`a+x1+`j');
  await waitText('in mathematics', (t) => t.includes("Text `a' x1 $\\alpha+x_1+\\theta$."));
  // a fraction of what is before the slash
  await at(MAIN.replace('Hello world.', '$\\cdot |$'));
  await a.page.keyboard.type('a/b');
  await waitText('a fraction', (t) => t.includes('$\\cdot \\frac{a}{b}$'));
});

test('a regular-expression trigger of the user’s, with its group', async () => {
  await at(MAIN.replace('Hello world.', 'Up |.'));
  await a.page.keyboard.type('50pct');
  await waitText('50\\,\\%', (t) => t.includes('Up 50\\,\\%.'));
});

test('a user’s command runs on its key, as one undo step, and is in the Scripts menu', async () => {
  assert.equal((await menuItem('script:script.user.shout'))?.label, 'Shout the Selection');
  await setText(MAIN);
  const i = MAIN.indexOf('world');
  await probe(a.page, (ed, x: number) => ed.select(x, x + 5), i);
  await a.page.keyboard.press('Meta+Alt+u');
  await waitText('WORLD', (t) => t.includes('Hello WORLD.'));
  await a.page.keyboard.press('Meta+z');
  await waitText('world again', (t) => t.includes('Hello world.'));
});

test('a script cannot run a permission command: tf.run is refused and says so', async () => {
  const windows = a.app.windows().length;
  await a.clickMenu('script:script.user.try-grant');
  await waitUntil('the refusal', async () => (await notices()).some((n) => /project\.settings.*is not a command scripts may run/.test(n)), 10_000);
  assert.equal(a.app.windows().length, windows, 'no Project Settings window');
});

test('a snippet file added on disk is used without a restart; a project’s own file is announced', async () => {
  await writeFile(path.join(userData, 'snippets', 'added.snippets'), 'snippet zzq "added"\nADDED $1 HERE\nendsnippet\n');
  await at(MAIN.replace('Hello world.', 'X |'));
  await waitUntil('the new file read', async () => (await menuItem('scripts-file:added.snippets')) !== null, 10_000);
  await a.page.keyboard.type('zzq');
  await a.page.keyboard.press('Tab');
  await waitText('ADDED', (t) => t.includes('X ADDED  HERE'));

  await mkdir(path.join(proj, '.texforge', 'snippets'), { recursive: true });
  await writeFile(path.join(proj, '.texforge', 'snippets', 'paper.snippets'), 'snippet ppx "the paper’s"\nPAPER\nendsnippet\n\ncommand hello "Hello"\ntf.insert(tf.doc.name);\nendcommand\n');
  await waitUntil('the project’s notice', async () => (await notices()).some((n) => /This project has its own scripts: 1 snippet, 1 command, 1 with code/.test(n)), 10_000);
  await at(MAIN.replace('Hello world.', 'Y |'));
  await a.page.keyboard.type('ppx');
  await a.page.keyboard.press('Tab');
  await waitText('PAPER', (t) => t.includes('Y PAPER'));
});

test('Import Snippets… reads VS Code’s snippets into a file of the user’s, and they expand', async () => {
  const file = path.join(tmp, 'latex.json');
  await writeFile(file, JSON.stringify({ Vector: { prefix: 'vvq', body: ['\\\\mathbf{${1:v}}$0'], description: 'a vector' }, Py: { prefix: 'def', body: 'def', scope: 'python' } }));
  await a.path('import-snippets', file);
  await a.clickMenu('cmd:scripts.import');
  await waitUntil('the imported file', async () => (await readdir(path.join(userData, 'snippets'))).includes('latex.snippets'), 10_000);
  assert.match(await readFile(path.join(userData, 'snippets', 'latex.snippets'), 'utf8'), /snippet vvq "a vector" w\n\\mathbf\{\$\{1:v\}\}\$0/);
  await waitUntil('the report', async () => (await notices()).some((n) => /Imported 1 snippet from latex\.json into latex\.snippets; 1 note/.test(n)), 10_000);
  await at(MAIN.replace('Hello world.', '$|$'));
  await a.page.keyboard.type('vvq');
  await a.page.keyboard.press('Tab');
  await a.page.keyboard.type('w');
  await waitText('the vector', (t) => t.includes('$\\mathbf{w}$'));
});

test('a keyboard macro is recorded and replayed, once and on each line', async () => {
  await at(MAIN.replace('Hello world.', '|a\nb\nc'));
  assert.equal((await menuItem('cmd:scripts.replay-macro'))?.enabled, false, 'nothing to replay yet');
  await a.clickMenu('cmd:scripts.record-macro');
  await waitUntil('recording', async () => (await menuItem('cmd:scripts.record-macro'))?.label === 'Stop Recording Macro', 5000);
  await a.page.getByTestId('editor-text').focus();
  // a line's end and start (Home and End scroll, on the Mac)
  await a.page.keyboard.press('Meta+ArrowRight');
  await a.page.keyboard.type('!');
  await a.page.keyboard.press('Meta+ArrowLeft');
  await a.page.keyboard.type('- ');
  await a.clickMenu('cmd:scripts.record-macro');
  await waitUntil('stopped', async () => (await menuItem('cmd:scripts.replay-macro'))?.enabled === true, 5000);
  await waitText('recorded as typed', (t) => t.includes('- a!\nb\nc'));
  // on the next two lines: each line's start, the macro typed there
  const t = await text();
  await probe(a.page, (ed, [f, to]: [number, number]) => ed.select(f, to), [t.indexOf('b\nc'), t.indexOf('b\nc') + 3]);
  await a.clickMenu('cmd:scripts.replay-macro-lines');
  await waitText('replayed on each line', (s) => s.includes('- a!\n- b!\n- c!'));
  await a.page.keyboard.press('Meta+z');
  await waitText('one undo step', (s) => s.includes('- a!\nb\nc'));
});

test('the Snippets page opens on the user’s file and shows every snippet', async () => {
  await a.clickMenu('cmd:scripts.edit');
  await a.page.getByTestId('snippets-page').waitFor({ state: 'visible' });
  await waitUntil('a file of the user’s', async () => ((await a.page.getByTestId('snippets-status').textContent()) ?? '').includes('.snippets'), 5000);
  await a.page.getByTestId('snippets-tab-all').click();
  await a.page.getByTestId('snippets-all-filter').fill('pct');
  await waitUntil('the regex snippet listed', async () => (await a.page.getByTestId('snippets-all-row').count()) === 1, 5000);
  await a.page.getByTestId('snippets-close').click();
  await a.page.getByTestId('snippets-page').waitFor({ state: 'hidden' });
});
