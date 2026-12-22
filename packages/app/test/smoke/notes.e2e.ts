/**
 * The Notes panel (docs/11 §5d "Notes") in the real application: hidden window, scratch user
 * data, a made-up paper with a chapter, a figure brought in inside a float, and a file the
 * document does not read.
 *
 *   open      View → Notes shows the side bar's Notes tab: the document's notes, file by file in
 *             the order they are brought in, their number in the summary and the tab's tooltip;
 *             the file the document does not read is not listed; the five tabs fit the side bar,
 *             with a number on Problems
 *   click     a note opens its file at the note, its tag selected; Return on a row does too
 *   editing   a note typed (not saved) is listed after a pause; Undo takes it away again
 *   filter    a tag's button shows its notes alone; All shows them all
 *   setting   `notes.commands` names the paper's own commands (`\rec`, also in a comment); the
 *             project's `[notes]` adds one for everyone; taken away, they go
 *
 *   npm run e2e:notes -w @texforge/app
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
let paper = '';
let a: App;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

const MAIN = String.raw`\documentclass{article}
\newcommand{\todo}[2][]{\marginpar{#2}}
\newcommand{\rec}[2]{#2}
\newcommand{\fix}[1]{#1}
\begin{document}
% TODO: write the introduction
The introduction. \todo{Cite the survey here}
\input{chapter}
\begin{figure}
  \input{figure}
\end{figure}
\end{document}
`;

const CHAPTER = String.raw`% FIXME: the second example is wrong
Body text of the chapter.
% \rec{CUT: the long footnote}{Too much.}
Text with \fix{the date} in it.
\todo{
  A note on a line of its own
}
`;

const FIGURE = '% XXX: the axis labels\n\\rule{1cm}{1cm}\n';

/** The notes listed, as `file:line tag text`, in order. */
const listed = (p: Page): Promise<string[]> =>
  p.getByTestId('note').evaluateAll((rows) => rows.map((r) => `${(r as HTMLElement).dataset['file']}:${(r as HTMLElement).dataset['line']} ${(r as HTMLElement).dataset['tag']} ${r.querySelector('[data-testid=note-text]')?.textContent ?? ''}`));
const count = async (p: Page): Promise<number> => Number(await p.getByTestId('notes-summary').getAttribute('data-notes'));
const waitCount = (p: Page, n: number, what: string): Promise<void> => waitUntil(`${what}: ${n} notes`, async () => (await count(p)) === n, 20_000);
const setSettings = (p: Page, patch: unknown): Promise<unknown> =>
  p.evaluate((x) => (window as never as { texforge: { settings: { set(v: unknown): Promise<unknown> } } }).texforge.settings.set(x), patch);

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-notes-')));
  paper = path.join(tmp, 'paper');
  await mkdir(paper);
  await writeFile(path.join(paper, 'main.tex'), MAIN);
  await writeFile(path.join(paper, 'chapter.tex'), CHAPTER);
  await writeFile(path.join(paper, 'figure.tex'), FIGURE);
  await writeFile(path.join(paper, 'unused.tex'), '% TODO: in a file the document does not read\n');
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', wrap: { mode: 'soft', column: 80 } } } });
  await a.path('open-folder', paper);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file())) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('open: View → Notes lists the document’s notes file by file, with their number', async () => {
  const p = a.page;
  const item = await a.menuItem('cmd:view.notes');
  assert.ok(item, 'View → Notes is in the menu');
  assert.equal(item.label, 'Notes');
  assert.match(item.accelerator ?? '', /Shift\+(Cmd|CmdOrCtrl|Ctrl)\+D/i);
  await a.clickMenu('cmd:view.notes');
  await p.getByTestId('notes-panel').waitFor({ state: 'visible' });
  await waitCount(p, 5, 'the paper');
  assert.deepEqual(await listed(p), [
    'main.tex:6 TODO write the introduction',
    'main.tex:7 \\todo Cite the survey here',
    'chapter.tex:1 FIXME the second example is wrong',
    'chapter.tex:5 \\todo A note on a line of its own',
    'figure.tex:1 XXX the axis labels',
  ]);
  assert.deepEqual(await p.getByTestId('notes-file').evaluateAll((g) => g.map((x) => (x as HTMLElement).dataset['path'])), ['main.tex', 'chapter.tex', 'figure.tex']);
  assert.equal((await p.getByTestId('sidebar-tab-notes').textContent())?.trim(), 'Notes');
  assert.equal(await p.getByTestId('sidebar-tab-notes').getAttribute('title'), 'Notes: 5');
  assert.equal(await p.getByTestId('sidebar-tab-notes').getAttribute('aria-selected'), 'true');
  assert.match((await p.getByTestId('notes-summary').textContent()) ?? '', /^5 notes in 3 files/);
  // five tabs, Problems with a two-digit number (written in here if the paper has no problems),
  // in a side bar of the usual width: none cut off
  await p.evaluate(() => {
    const tab = document.querySelector('[data-testid=sidebar-tab-problems]');
    if (tab && !/\(/.test(tab.textContent ?? '')) tab.textContent = 'Problems (12)';
  });
  const strip = await p.locator('.sb-tabs').evaluate((e) => ({ width: e.clientWidth, needed: e.scrollWidth, tabs: [...e.children].map((t) => [t.textContent, (t as HTMLElement).scrollWidth, (t as HTMLElement).clientWidth]) }));
  console.log(`  the side bar's tabs: ${JSON.stringify(strip)}`);
  assert.ok(strip.needed <= strip.width, `the tabs fit: ${JSON.stringify(strip)}`);
  for (const [label, needed, has] of strip.tabs) assert.ok((needed as number) <= (has as number), `${label} is not cut off`);
});

test('click: a note opens its file at the note, its tag selected', async () => {
  const p = a.page;
  await p.getByTestId('note').filter({ hasText: 'the second example is wrong' }).click();
  await waitUntil('chapter.tex shown', async () => (await probe(p, (ed) => ed.file())) === 'chapter.tex', 10_000);
  await waitUntil('the cursor on line 1', async () => (await probe(p, (ed) => ed.line())) === 1, 5000);
  const sel = await probe(p, (ed) => ed.selection());
  const text = await probe(p, (ed) => ed.text());
  assert.equal(text.slice(Math.min(sel.anchor, sel.head), Math.max(sel.anchor, sel.head)), 'FIXME');
  // Return on a focused row: the note in main.tex
  const row = p.getByTestId('note').filter({ hasText: 'Cite the survey here' });
  await row.focus();
  await p.keyboard.press('Enter');
  await waitUntil('main.tex shown', async () => (await probe(p, (ed) => ed.file())) === 'main.tex', 10_000);
  await waitUntil('the cursor on line 7', async () => (await probe(p, (ed) => ed.line())) === 7, 5000);
  // the figure brought in inside a float, which the word count does not follow
  await p.getByTestId('note').filter({ hasText: 'the axis labels' }).click();
  await waitUntil('figure.tex shown', async () => (await probe(p, (ed) => ed.file())) === 'figure.tex', 10_000);
});

test('editing: a note typed and not saved is listed; Undo takes it away', async () => {
  const p = a.page;
  await p.getByTestId('note').filter({ hasText: 'the second example is wrong' }).click();
  await waitUntil('chapter.tex shown', async () => (await probe(p, (ed) => ed.file())) === 'chapter.tex', 10_000);
  const end = (await probe(p, (ed) => ed.text())).length;
  await probe(p, (ed, x: number) => ed.select(x, x), end);
  await p.getByTestId('editor-text').focus();
  await p.keyboard.type('% TODO: typed just now\n');
  await waitCount(p, 6, 'after typing');
  assert.ok(await probe(p, (ed) => ed.dirty()), 'not saved');
  assert.ok((await listed(p)).includes('chapter.tex:8 TODO typed just now'), (await listed(p)).join(' | '));
  assert.equal(await p.getByTestId('sidebar-tab-notes').getAttribute('title'), 'Notes: 6');
  for (let i = 0; i < 10 && (await probe(p, (ed) => ed.text())) !== CHAPTER; i++) {
    await p.getByTestId('editor-text').focus();
    await p.keyboard.press('Meta+z');
  }
  assert.equal(await probe(p, (ed) => ed.text()), CHAPTER);
  await waitCount(p, 5, 'after Undo');
});

test('filter: a tag’s button shows its notes alone', async () => {
  const p = a.page;
  const filters = await p.getByTestId('notes-filter').evaluateAll((b) => b.map((x) => `${(x as HTMLElement).dataset['tag'] || 'All'} ${x.querySelector('.tf-notes-filter-count')?.textContent}`));
  assert.deepEqual(filters, ['All 5', 'TODO 1', 'FIXME 1', 'XXX 1', '\\todo 2']);
  await p.locator('[data-testid=notes-filter][data-tag="\\\\todo"]').click();
  await waitUntil('only \\todo', async () => (await listed(p)).every((l) => l.includes(' \\todo ')) && (await listed(p)).length === 2, 5000);
  assert.equal(await p.locator('[data-testid=notes-filter][data-tag="\\\\todo"]').getAttribute('aria-pressed'), 'true');
  assert.match((await p.getByTestId('notes-summary').textContent()) ?? '', /^2 notes of 5 \(\\todo\)/);
  await p.locator('[data-testid=notes-filter][data-tag=""]').click();
  await waitUntil('all again', async () => (await listed(p)).length === 5, 5000);
});

test('setting: the user’s own note commands, and the project’s', async () => {
  const p = a.page;
  await setSettings(p, { notes: { commands: 'todo, missingfigure, \\rec' } });
  await waitCount(p, 6, 'with \\rec');
  assert.ok((await listed(p)).includes('chapter.tex:3 \\rec CUT: the long footnote'), 'the command in a comment, its first argument as its text');
  // the project adds \fix for everyone (.texforge.toml, read again when it changes)
  await writeFile(path.join(paper, '.texforge.toml'), '[notes]\ncommands = ["fix"]\n');
  await waitCount(p, 7, 'with the project’s \\fix');
  assert.ok((await listed(p)).includes('chapter.tex:4 \\fix the date'));
  await rm(path.join(paper, '.texforge.toml'));
  await waitCount(p, 6, 'without the project file');
  await setSettings(p, { notes: { commands: 'todo, missingfigure' } });
  await waitCount(p, 5, 'the defaults again');
  // no tags at all: only the commands
  await setSettings(p, { notes: { tags: '' } });
  await waitCount(p, 2, 'no tags');
  await setSettings(p, { notes: { tags: 'TODO, FIXME, FIX, XXX' } });
  await waitCount(p, 5, 'the tags again');
});
