/**
 * The project tools in the real application (handover/project-tools.md): Find in Project with
 * replacements in an open and a closed file and their undo; the preview's fit width kept as the
 * pane resizes, the two-page spread with the first page alone, a thumbnail click, the
 * horizontal lock, all remembered for the project; the side bar's width dragged and kept; change marks from git for an added, a changed and a deleted line
 * in a repository whose objects are in a packfile, a revert, and a commit made outside noticed;
 * the word count of the document, of a selection and of a section, and of inputs outside the
 * project in both modes of the user's `outsideFiles`; ⌘0, ⌘9, ⌘8 as the View menu says, with the
 * focus in the preview and in the editor.
 *
 * Hidden window, scratch user data, a project that is a subfolder of a repository made here with
 * the system's `git` (test set-up only: the app never runs git).
 *
 *   npm run e2e:project -w @texforge/app
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { countFragment, countWords, resolveInclude, words } from '../../src/shared/word-count.ts';
import { App, sleep, waitUntil } from './harness.ts';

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

let tmp = '';
let userData = '';
let repo = '';
let proj = '';
let a: App;
const timings: Record<string, string> = {};

const FILLER = (n: number, topic: string): string =>
  Array.from(
    { length: n },
    (_, k) =>
      `Paragraph ${k + 1} about ${topic}: the reasons for this are many and varied, and each of them deserves a sentence or two of its own before the argument moves on. ` +
      `A careful reader will notice that the claims made here are modest, that the evidence is mixed, and that nothing in the paragraph depends on the one before it.`,
  ).join('\n\n');

const MAIN = `\\documentclass{article}
\\begin{document}
\\section{Introduction}
The zebra crossed the road before anyone else did.
Line to change: apples are red.
Unchanged line: one.
Line to delete: bananas are yellow.
Unchanged line: two.
Anchor line: cherries are dark.
${FILLER(10, 'beginnings')}
\\begin{figure}[h]
\\centering
\\rule{2cm}{1cm}
\\caption{A zebra in a caption}
\\end{figure}
Some text with a note.\\footnote{The zebra in the footnote.}

\\input{chap1}
\\section{Methods}
alpha beta gamma delta epsilon are the five methods.
${FILLER(12, 'methods')}
\\input{chap2}
\\end{document}
`;
const CHAP1 = `\\section{Chapter One}
In chapter one a zebra appears once.
${FILLER(10, 'the first chapter')}
`;
const CHAP2 = `\\section{Chapter Two}
Chapter two has a zebra and another zebra.
${FILLER(10, 'the second chapter')}
`;

type Debug = {
  texforgeTools: {
    find: { stats: { searches: number; lastMs: number }; lastResponse: { matches: number; files: Array<{ path: string; matches: unknown[] }>; ms: number } | null };
    words: { result: { total: { text: number; headers: number; captions: number; notes: number }; sections: Array<{ title: string; counts: { text: number; headers: number } }> } | null; lastMs: number };
    git: { debug: { answers: Map<string, string>; diffs: number } };
    editor: { active: string | null; textOf(f: string): string | null };
  };
};

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const tools = <T>(p: Page, body: string, arg?: unknown): Promise<T> =>
  p.getByTestId('find-panel').evaluate(compose(`const t = el.texforgeTools; ${body}`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const viewer = <T>(p: Page, body: string, arg?: unknown): Promise<T> =>
  p.getByTestId('viewer').evaluate(compose(`const v = el.texforgeViewer; const s = el.texforgeThumbnails; ${body}`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const phase = (): Promise<string | null> => a.page.getByTestId('status-phase').getAttribute('data-phase');
const sent = (p: Page): Promise<Array<{ changes: Array<{ file: string; version: number; edits?: Array<{ insert: string }>; text?: string }> }>> =>
  p.evaluate(() => (window as unknown as { __tf: { files: never[] } }).__tf.files.slice());
void (null as unknown as Debug);

/** The View menu's checkboxes for the preview: they follow the focused window's preview. */
const menuChecks = async (): Promise<string> => {
  const ids = ['cmd:view.spread', 'cmd:view.spread-first-alone', 'cmd:view.thumbnails', 'cmd:view.horizontal-lock'];
  const on = await Promise.all(ids.map(async (id) => ((await a.menuItem(id))?.checked ? 1 : 0)));
  return `spread ${on[0]} first-alone ${on[1]} thumbnails ${on[2]} lock ${on[3]}`;
};

async function openFile(rel: string): Promise<void> {
  await a.path('open-file', path.join(proj, rel));
  await a.clickMenu('open-file');
  await waitUntil(`${rel} in the editor`, async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === rel, 30_000);
}

const viewState = async (): Promise<Record<string, unknown>> => {
  const raw = JSON.parse(await readFile(path.join(userData, 'project-view.json'), 'utf8').catch(() => '{"projects":{}}')) as { projects: Record<string, Record<string, unknown>> };
  return Object.values(raw.projects)[0] ?? {};
};

// ---------------------------------------------------------------- set-up

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-project-')));
  userData = path.join(tmp, 'user-data');
  repo = path.join(tmp, 'repo');
  proj = path.join(repo, 'paper');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'chap1.tex'), CHAP1);
  await writeFile(path.join(proj, 'chap2.tex'), CHAP2);
  await writeFile(path.join(proj, 'notes.txt'), 'No match here.\n');
  await writeFile(path.join(repo, 'README'), 'The repository holds the paper in a subfolder.\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'first');
  // every object in a packfile, refs packed
  git(repo, 'gc', '-q', '--prune=now');
  const loose = (await readdir(path.join(repo, '.git', 'objects'))).filter((d) => /^[0-9a-f]{2}$/.test(d));
  assert.equal(loose.length, 0, 'no loose objects after gc');
  assert.ok((await readdir(path.join(repo, '.git', 'objects', 'pack'))).some((f) => f.endsWith('.pack')), 'a packfile');

  a = await App.launch({ userData, warmFormats: true, settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } } });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
  await waitUntil('first run settled', async () => (await phase()) === 'settled', 240_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
  console.log(`timings: ${JSON.stringify(timings)}`);
});

// ---------------------------------------------------------------- word count

test('word count: the document with its inputs, a selection, a section; captions and notes apart', async () => {
  const p = a.page;
  const files: Record<string, string> = { 'main.tex': MAIN, 'chap1.tex': CHAP1, 'chap2.tex': CHAP2 };
  const expected = countWords('main.tex', MAIN, { read: (n) => files[n] ?? null, resolve: resolveInclude });
  const status = p.getByTestId('status-wordcount');
  await waitUntil('the word count in the status bar', async () => (await status.getAttribute('data-words')) === String(words(expected.total)), 30_000);
  assert.equal(await status.getAttribute('data-captions'), String(expected.total.captions));
  assert.equal(await status.getAttribute('data-notes'), String(expected.total.notes));
  assert.ok(expected.total.captions >= 4 && expected.total.notes >= 3, 'captions and notes counted apart');
  assert.match(await status.innerText(), /^[\d,]+ words$/);
  timings['word count in the worker, ms'] = (await tools<number>(p, 'return t.words.lastMs;')).toFixed(1);

  // a selection: five words
  const text = await probe(p, (ed) => ed.text());
  const from = text.indexOf('alpha beta gamma delta epsilon');
  await probe(p, (ed, x: [number, number]) => ed.select(x[0], x[1]), [from, from + 'alpha beta gamma delta epsilon'.length]);
  await waitUntil('the selection counted', async () => (await status.getAttribute('data-selected')) === '5', 10_000);
  assert.match(await status.innerText(), /^5 of [\d,]+ words$/);

  // the table by section, the cursor's section marked
  await status.click();
  const table = p.getByTestId('wordcount-table');
  await table.waitFor();
  const rows = await table.locator('[data-testid=wordcount-row]').evaluateAll((rs) => rs.map((r) => ({ name: r.children[0]!.textContent, words: r.children[1]!.textContent, current: r.classList.contains('current') })));
  const methods = expected.sections.find((s) => s.title === 'Methods')!;
  const row = rows.find((r) => r.name === 'Methods');
  assert.ok(row, `a row for Methods: ${JSON.stringify(rows)}`);
  assert.equal(row!.words, words(methods.counts).toLocaleString('en-GB'));
  assert.ok(row!.current, 'the cursor is in Methods: its row is marked');
  assert.deepEqual(
    rows.map((r) => r.name),
    ['Introduction', 'Chapter One', 'Methods', 'Chapter Two'],
  );
  await p.keyboard.press('Escape');
  await table.waitFor({ state: 'detached' });
  await probe(p, (ed) => ed.select(0));
  await waitUntil('no selection count', async () => (await status.getAttribute('data-selected')) === '', 10_000);
});

// ---------------------------------------------------------------- find and replace

test('find in project: three files, unsaved text searched; replace in an open and a closed file, then undo', async () => {
  const p = a.page;
  // chap1 open, with an unsaved zebra of its own
  await openFile('chap1.tex');
  const editor = p.getByTestId('editor-text');
  await editor.focus();
  const at = await probe(p, (ed) => ed.pos(2, 1));
  await probe(p, (ed, x: number) => ed.select(x), at);
  await p.keyboard.insertText('Unsaved zebra here. ');
  assert.equal(await probe(p, (ed) => ed.dirty()), true);

  await a.clickMenu('cmd:find.in-project');
  const query = p.getByTestId('find-query');
  await query.waitFor({ state: 'visible' });
  await waitUntil('the query field has the focus', () => query.evaluate((e) => document.activeElement === e));
  const t0 = Date.now();
  await query.fill('zebra');
  const summary = p.getByTestId('find-summary');
  // main: text, caption, footnote = 3; chap1: 2 (one unsaved); chap2: 2
  await waitUntil('7 matches in 3 files', async () => (await summary.getAttribute('data-matches')) === '7' && (await summary.getAttribute('data-files')) === '3', 15_000);
  timings['find: typing to results, ms'] = String(Date.now() - t0);
  timings['find: search in main, ms'] = (await tools<number>(p, 'return t.find.lastResponse.ms;')).toFixed(1);
  const fileOrder = await p.locator('[data-testid=find-file]').evaluateAll((fs) => fs.map((f) => f.getAttribute('data-path')));
  assert.deepEqual([...fileOrder].sort(), ['chap1.tex', 'chap2.tex', 'main.tex']);

  // whole word and case
  await p.getByTestId('find-case').check();
  await query.fill('Zebra');
  await waitUntil('no match with case', async () => (await summary.getAttribute('data-matches')) === '0', 15_000);
  await p.getByTestId('find-case').uncheck();
  await query.fill('zebra');
  await waitUntil('7 again', async () => (await summary.getAttribute('data-matches')) === '7', 15_000);

  // the replacement, previewed in every row
  await p.getByTestId('find-replace').fill('okapi');
  await waitUntil('previews', async () => (await p.getByTestId('find-preview').count()) === 7, 15_000);

  // open file: through the editor, one undo step
  const chap1Group = p.locator('[data-testid=find-file][data-path="chap1.tex"]');
  await chap1Group.getByTestId('find-replace-file').click();
  await waitUntil('chap1 replaced in the editor', async () => {
    const t = await tools<string | null>(p, 'return t.editor.textOf("chap1.tex");');
    return t !== null && !t.includes('zebra') && (t.match(/okapi/g) ?? []).length === 2;
  });
  assert.equal(await readFile(path.join(proj, 'chap1.tex'), 'utf8'), CHAP1, 'an open file is changed in the editor, not on disk');

  // closed file: by main, the session told
  const before = (await sent(p)).length;
  const chap2Group = p.locator('[data-testid=find-file][data-path="chap2.tex"]');
  await chap2Group.getByTestId('find-replace-file').click();
  await waitUntil('chap2 written', async () => (await readFile(path.join(proj, 'chap2.tex'), 'utf8')).includes('okapi and another okapi'));
  await waitUntil('the session has chap2', async () =>
    (await sent(p)).slice(before).some((f) => f.changes.some((c) => c.file === 'chap2.tex' && c.text?.includes('okapi and another okapi'))),
  );
  await waitUntil('results again: main only', async () => (await summary.getAttribute('data-matches')) === '3', 15_000);
  assert.match(await p.getByTestId('find-outcome').innerText(), /Replaced 2 matches/);

  // undo: the closed file from the panel, the open one in the editor
  await p.getByTestId('find-undo').click();
  await waitUntil('chap2 back', async () => (await readFile(path.join(proj, 'chap2.tex'), 'utf8')) === CHAP2);
  await waitUntil('the session has chap2 back', async () => {
    const last = (await sent(p)).flatMap((f) => f.changes).filter((c) => c.file === 'chap2.tex').at(-1);
    return last?.text === CHAP2;
  });
  await editor.focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('chap1 back as typed', async () => {
    const t = await tools<string | null>(p, 'return t.editor.textOf("chap1.tex");');
    return t !== null && (t.match(/zebra/g) ?? []).length === 2 && t.includes('Unsaved zebra here. ');
  });
  // the typing before it is a separate step
  await p.keyboard.press('Meta+z');
  await waitUntil('the typing undone too', async () => (await tools<string | null>(p, 'return t.editor.textOf("chap1.tex");')) === CHAP1);
  // main 3, chap1 1 (the unsaved one undone), chap2 2
  await waitUntil('6 matches once more', async () => (await tools<number | null>(p, 'return t.find.search().then((r) => r && r.matches);')) === 6, 15_000);
  await p.getByTestId('find-replace').fill('');
  await openFile('main.tex');
});

// ---------------------------------------------------------------- change marks

test('change marks from git: added, changed and deleted lines from a packfile; revert; a commit made outside', async () => {
  const p = a.page;
  await openFile('main.tex');
  await waitUntil('HEAD read for main.tex', async () => (await tools<string | undefined>(p, 'return t.git.debug.answers.get("main.tex");')) !== undefined, 15_000);
  assert.equal(await p.locator('.cm-tf-change').count(), 0, 'no marks while the text is HEAD’s');
  // read in main's worker thread (git-host.ts), never on main's own
  const direct = await p.evaluate(() => (window as unknown as { texforge: { projectTools: { gitHead(f: string): Promise<{ kind: string; thread?: number }> } } }).texforge.projectTools.gitHead('main.tex'));
  assert.equal(direct.kind, 'text');
  assert.ok(typeof direct.thread === 'number' && direct.thread > 0, `read in a worker thread (thread ${direct.thread})`);
  const editor = p.getByTestId('editor-text');
  await editor.focus();
  const text = await probe(p, (ed) => ed.text());
  // changed: apples → green apples
  const ch = text.indexOf('apples are red');
  await probe(p, (ed, x: [number, number]) => ed.select(x[0], x[1]), [ch, ch + 'apples are red'.length]);
  await p.keyboard.insertText('apples are green');
  // deleted: the bananas line
  const t2 = await probe(p, (ed) => ed.text());
  const del = t2.indexOf('Line to delete');
  const delEnd = t2.indexOf('\n', del) + 1;
  await probe(p, (ed, x: [number, number]) => ed.select(x[0], x[1]), [del, delEnd]);
  await p.keyboard.press('Backspace');
  // added: a line after the anchor
  const t3 = await probe(p, (ed) => ed.text());
  const anchorEnd = t3.indexOf('\n', t3.indexOf('Anchor line'));
  await probe(p, (ed, x: number) => ed.select(x), anchorEnd);
  await p.keyboard.press('Enter');
  await p.keyboard.insertText('A new line about dates.');
  await waitUntil('three kinds of mark', async () => {
    const kinds = await p.locator('.cm-tf-change').evaluateAll((es) => es.map((e) => e.className));
    return kinds.some((k) => k.includes('cm-tf-change-changed')) && kinds.some((k) => k.includes('cm-tf-change-added')) && kinds.some((k) => k.includes('cm-tf-change-deleted'));
  }, 10_000).catch(async (err: Error) => {
    const why = await tools<string>(p, 'return JSON.stringify({ answers: [...t.git.debug.answers], diffs: t.git.debug.diffs, last: t.git.debug.last });');
    const marks = await p.locator('.cm-tf-change').evaluateAll((es) => es.map((e) => e.className));
    throw new Error(`${err.message}: ${why} ${JSON.stringify(marks)}`);
  });
  const kinds = await p.locator('.cm-tf-change').evaluateAll((es) => es.map((e) => e.className.replace('cm-tf-change ', '')));
  console.log(`  marks: ${kinds.join(', ')}`);

  // the changed line's mark: the old text, and Revert This Change (one undo step)
  const changedMark = p.locator('.cm-tf-change-changed').first();
  await changedMark.click();
  const popup = p.getByTestId('git-hunk');
  await popup.waitFor();
  assert.match(await popup.innerText(), /apples are red/);
  await p.getByTestId('git-revert').click();
  await waitUntil('reverted', async () => (await probe(p, (ed) => ed.text())).includes('apples are red'));
  await waitUntil('its mark gone', async () => (await p.locator('.cm-tf-change-changed').count()) === 0, 10_000);
  await editor.focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('undo brings the change back in one step', async () => (await probe(p, (ed) => ed.text())).includes('apples are green'));
  await waitUntil('and its mark', async () => (await p.locator('.cm-tf-change-changed').count()) > 0, 10_000);

  // saved, and committed outside the app: the marks go once HEAD has the text
  await a.clickMenu('save');
  await waitUntil('saved', async () => (await readFile(path.join(proj, 'main.tex'), 'utf8')).includes('apples are green'));
  const marksBefore = await p.locator('.cm-tf-change').count();
  assert.ok(marksBefore > 0);
  const t0 = Date.now();
  git(repo, 'commit', '-q', '-am', 'second');
  await waitUntil('the commit noticed: no marks', async () => (await p.locator('.cm-tf-change').count()) === 0, 15_000);
  timings['commit outside noticed after, ms'] = String(Date.now() - t0);

  // View → Show Changes from Git off and on
  const item = await a.menuItem('cmd:view.git-marks');
  assert.equal(item?.checked, true);
  await a.clickMenu('cmd:view.git-marks');
  await waitUntil('menu unchecked', async () => (await a.menuItem('cmd:view.git-marks'))?.checked === false);
  await editor.focus();
  await p.keyboard.insertText('x');
  await sleep(800);
  assert.equal(await p.locator('.cm-tf-changes').count(), 0, 'no gutter while off');
  await a.clickMenu('cmd:view.git-marks');
  await waitUntil('a mark again when on', async () => (await p.locator('.cm-tf-change').count()) > 0, 10_000);
  await p.keyboard.press('Backspace');
  await waitUntil('clean again', async () => (await p.locator('.cm-tf-change').count()) === 0, 10_000);
});

// ---------------------------------------------------------------- the zoom keys

test('⌘0, ⌘9, ⌘8 do what their menu items say, with the focus in the preview and in the editor', async () => {
  const p = a.page;
  await waitUntil('pages', async () => (await viewer<number>(p, 'return v.controller.layout.count;')) >= 1, 60_000);
  const mode = (): Promise<unknown> => viewer(p, 'return v.controller.zoomMode;');
  const items = [
    ['zoom-actual', 1],
    ['zoom-fit-width', 'fit-width'],
    ['zoom-fit-page', 'fit-page'],
  ] as const;
  const menuThen = async (id: string, want: unknown): Promise<void> => {
    await a.clickMenu(id);
    await waitUntil(`${id} from the menu`, async () => (await mode()) === want, 10_000);
  };
  const focused = {
    preview: () => p.getByTestId('viewer-scroll').evaluate((el) => document.activeElement === el),
    editor: () => p.getByTestId('editor-text').evaluate((el) => (el.getRootNode() as Document | ShadowRoot).activeElement === el),
  };
  const text = await probe(p, (ed) => ed.text());
  for (const where of ['preview', 'editor'] as const) {
    for (const [id, want] of items) {
      // the key named by the menu item itself (View → Actual Size: CmdOrCtrl+0)
      const accel = (await a.menuItem(id))?.accelerator as string | undefined;
      assert.ok(accel, `${id} has a key`);
      const key = accel!.replace('CmdOrCtrl', process.platform === 'darwin' ? 'Meta' : 'Control');
      const [otherId, otherMode] = items.find(([i]) => i !== id)!;
      await menuThen(otherId, otherMode);
      await p.getByTestId(where === 'preview' ? 'viewer-scroll' : 'editor-text').focus();
      assert.ok(await focused[where](), `the focus is in the ${where}`);
      await p.keyboard.press(key);
      await waitUntil(`${key} in the ${where} does what ${id} does (${String(want)})`, async () => (await mode()) === want, 5_000);
      assert.ok(await focused[where](), `the focus stays in the ${where}`);
    }
  }
  assert.equal(await probe(p, (ed) => ed.text()), text, 'no key typed into the editor');
  await menuThen('zoom-fit-width', 'fit-width');
});

// ---------------------------------------------------------------- the preview

test('preview: fit width kept as the pane resizes, fit page, actual size; spread with the first page alone; a thumbnail click; remembered', async () => {
  const p = a.page;
  await waitUntil('pages', async () => (await viewer<number>(p, 'return v.controller.layout.count;')) >= 4, 60_000);
  assert.equal((await a.menuItem('zoom-fit-page'))?.accelerator, 'CmdOrCtrl+8');

  await a.clickMenu('zoom-actual');
  await waitUntil('actual size', async () => (await viewer<unknown>(p, 'return v.controller.zoomMode;')) === 1);
  await a.clickMenu('zoom-fit-width');
  const fit = (): Promise<{ mode: unknown; zoom: number; pageWidth: number; viewport: number }> =>
    viewer(p, 'const c = v.controller; return { mode: c.zoomMode, zoom: c.layout.zoom, pageWidth: c.layout.box(0).width, viewport: v.view.scroller.clientWidth };');
  await waitUntil('fit width', async () => (await fit()).mode === 'fit-width');
  const f1 = await fit();
  assert.ok(Math.abs(f1.pageWidth - (f1.viewport - 24)) <= 2, `the page fills the width: ${JSON.stringify(f1)}`);
  // the pane narrower: the zoom follows, the mode stays
  await p.evaluate(() => (window as unknown as { texforge: { settings: { set(x: unknown): Promise<unknown> } } }).texforge.settings.set({ ui: { split: 0.62 } }));
  await waitUntil('a new width', async () => Math.abs((await fit()).viewport - f1.viewport) > 40, 10_000);
  await waitUntil('fit again', async () => {
    const f = await fit();
    return f.mode === 'fit-width' && Math.abs(f.pageWidth - (f.viewport - 24)) <= 2;
  }, 10_000);
  assert.notEqual((await fit()).zoom, f1.zoom);
  await a.clickMenu('zoom-fit-page');
  await waitUntil('fit page', async () => (await fit()).mode === 'fit-page');
  await a.clickMenu('zoom-fit-width');
  await waitUntil('fit width remembered', async () => ((await viewState()).zoom as { mode?: string } | undefined)?.mode === 'fit-width', 5_000);

  // two pages, the first alone on the right
  assert.equal(await menuChecks(), 'spread 0 first-alone 0 thumbnails 0 lock 0');
  await a.clickMenu('cmd:view.spread-first-alone');
  await waitUntil('book spread', async () => (await viewer<string>(p, 'return v.controller.spread;')) === 'book');
  await waitUntil('both spread items checked', async () => (await menuChecks()) === 'spread 1 first-alone 1 thumbnails 0 lock 0', 2_000);
  const boxes = await viewer<{ vw: number; b: Array<{ x: number; y: number; width: number }> }>(p, 'const l = v.controller.layout; return { vw: v.view.scroller.clientWidth, b: [0, 1, 2, 3].map((i) => l.box(i)) };');
  assert.ok(boxes.b[0]!.x >= boxes.vw / 2 - 1, `page 1 alone, on the right: ${JSON.stringify(boxes)}`);
  assert.equal(boxes.b[1]!.y, boxes.b[2]!.y, 'pages 2 and 3 side by side');
  assert.ok(boxes.b[1]!.x < boxes.b[2]!.x, 'page 2 on the left, 3 (odd) on the right');
  assert.ok(boxes.b[3]!.y > boxes.b[2]!.y, 'page 4 on the next row');
  await waitUntil('spread remembered', async () => (await viewState()).spread === 'book' && (await viewState()).firstAlone === true, 5_000);

  // forward search still lands in the spread
  await openFile('chap2.tex');
  await probe(p, (ed, x: number) => ed.select(ed.pos(x, 1)), 3);
  await a.clickMenu('forward-search');
  await waitUntil('forward search scrolled to chapter two', async () => {
    const r = await viewer<{ first: number; last: number } | null>(p, 'return v.controller.visibleRange();');
    return r !== null && r.last >= 3;
  }, 15_000);

  // thumbnails: every page, drawn after the visible ones; a click goes there
  await a.clickMenu('cmd:view.thumbnails');
  await p.getByTestId('viewer-thumbnails').waitFor({ state: 'visible' });
  const count = await viewer<number>(p, 'return v.controller.layout.count;');
  await waitUntil('every thumbnail drawn', async () => {
    const st = await viewer<{ count: number; drawn: number[] }>(p, 'return s.state();');
    return st.count === count && st.drawn.every((d) => d >= 0);
  }, 30_000);
  await p.locator('[data-testid=viewer-thumb][data-index="0"]').click();
  await waitUntil('page 1 in view and marked', async () => {
    const r = await viewer<{ first: number } | null>(p, 'return v.controller.visibleRange();');
    const st = await viewer<{ current: number[] }>(p, 'return s.state();');
    return r?.first === 0 && st.current.includes(0);
  }, 10_000);
  await waitUntil('thumbnails remembered', async () => (await viewState()).thumbnails === true, 5_000);
  await waitUntil('thumbnails checked', async () => (await menuChecks()) === 'spread 1 first-alone 1 thumbnails 1 lock 0', 2_000);
  // the strip took width: fit width still fits
  await waitUntil('fit with the strip', async () => {
    const f = await fit();
    return f.mode === 'fit-width' && f.pageWidth * 2 + 12 <= f.viewport;
  }, 10_000);
});

test('preview: the horizontal lock keeps a zoomed page where it is across, scrolling only up and down; remembered', async () => {
  const p = a.page;
  const sc = (): Promise<{ left: number; top: number; max: number; overflow: string; lock: boolean }> =>
    viewer(p, 'const e = v.view.scroller; return { left: e.scrollLeft, top: e.scrollTop, max: e.scrollWidth - e.clientWidth, overflow: getComputedStyle(e).overflowX, lock: v.controller.horizontalLock };');
  const pressed = (): Promise<string | null> => p.getByTestId('viewer-hlock').getAttribute('aria-pressed');
  await viewer(p, 'v.controller.setZoom(2.5); return null;');
  await waitUntil('wider than the pane', async () => (await sc()).max > 200, 10_000);
  await viewer(p, 'v.view.scroller.scrollLeft = 120; v.view.scroller.scrollTop = 400; return null;');
  const box = (await p.getByTestId('viewer-scroll').boundingBox())!;
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

  // the View menu's item is a checkbox that shows the lock, whichever way it was set
  const menuChecked = async (): Promise<boolean | undefined> => (await a.menuItem('cmd:view.horizontal-lock'))?.checked;
  // unlocked: a sideways wheel goes sideways
  assert.equal(await pressed(), 'false');
  assert.equal(await menuChecked(), false);
  await p.mouse.wheel(80, 0);
  await waitUntil('scrolled across', async () => (await sc()).left > 150, 5_000);

  // locked (View menu): across stays, down still goes; the viewer's own jumps keep it too
  await a.clickMenu('cmd:view.horizontal-lock');
  await waitUntil('locked', async () => (await sc()).lock && (await pressed()) === 'true');
  await waitUntil('checked in the menu', async () => (await menuChecked()) === true, 2_000);
  const at = await sc();
  assert.equal(at.overflow, 'hidden');
  await p.mouse.wheel(80, 200);
  await waitUntil('scrolled down', async () => (await sc()).top > at.top + 100, 5_000);
  await sleep(200);
  assert.equal((await sc()).left, at.left, 'not across');
  // (the spread is the book's from the test before: page 4 starts a row)
  await p.locator('[data-testid=viewer-thumb][data-index="3"]').click();
  await waitUntil('page 4 near the top', async () => {
    const r = await viewer<{ y: number; top: number; height: number }>(p, 'const e = v.view.scroller; return { y: v.controller.layout.box(3).y, top: e.scrollTop, height: e.clientHeight };');
    return r.y >= r.top && r.y < r.top + r.height / 2;
  }, 10_000);
  assert.equal((await sc()).left, at.left, 'a thumbnail click goes down only');
  await waitUntil('lock remembered', async () => (await viewState()).horizontalLock === true, 5_000);

  // the toolbar's button unlocks, and locks again (left locked for the next test)
  await p.getByTestId('viewer-hlock').click();
  await waitUntil('unlocked', async () => !(await sc()).lock && (await sc()).overflow !== 'hidden');
  await waitUntil('unchecked in the menu', async () => (await menuChecked()) === false, 2_000);
  await p.getByTestId('viewer-hlock').click();
  await waitUntil('locked again', async () => (await sc()).lock);
  await waitUntil('checked in the menu again', async () => (await menuChecked()) === true, 2_000);
  await a.clickMenu('zoom-fit-width');
  await waitUntil('fit width remembered', async () => ((await viewState()).zoom as { mode?: string } | undefined)?.mode === 'fit-width', 5_000);
});

test('the View menu’s spread and thumbnails checkboxes follow the toolbar’s Two-up and Pages', async () => {
  const p = a.page;
  const spread = (): Promise<string> => viewer<string>(p, 'return v.controller.spread;');
  assert.equal(await menuChecks(), 'spread 1 first-alone 1 thumbnails 1 lock 1');
  await p.getByTestId('viewer-spread').click(); // a spread: off
  await waitUntil('single', async () => (await spread()) === 'single');
  await waitUntil('spread unchecked', async () => (await menuChecks()) === 'spread 0 first-alone 0 thumbnails 1 lock 1', 2_000);
  await p.getByTestId('viewer-spread').click(); // on: two pages, the first not alone
  await waitUntil('pairs', async () => (await spread()) === 'pairs');
  await waitUntil('spread checked, first alone not', async () => (await menuChecks()) === 'spread 1 first-alone 0 thumbnails 1 lock 1', 2_000);
  await p.getByTestId('viewer-thumbnails-toggle').click();
  await waitUntil('thumbnails unchecked', async () => (await menuChecks()) === 'spread 1 first-alone 0 thumbnails 0 lock 1', 2_000);
  // back as the next test wants them: the first page alone, the strip shown
  await p.getByTestId('viewer-thumbnails-toggle').click();
  await a.clickMenu('cmd:view.spread-first-alone');
  await waitUntil('book again', async () => (await spread()) === 'book');
  await waitUntil('all checked', async () => (await menuChecks()) === 'spread 1 first-alone 1 thumbnails 1 lock 1', 2_000);
  await waitUntil('remembered', async () => (await viewState()).spread === 'book' && (await viewState()).thumbnails === true, 5_000);
});

test('the side bar is as wide as its edge is dragged; arrow keys; a double click gives the default back; remembered', async () => {
  const p = a.page;
  const width = (): Promise<number> => p.getByTestId('sidebar').evaluate((e) => Math.round(e.getBoundingClientRect().width));
  const saved = (): Promise<unknown> => p.evaluate(() => (window as unknown as { texforge: { settings: { get(): Promise<{ ui: { sidebarWidth?: number } }> } } }).texforge.settings.get().then((s) => s.ui.sidebarWidth));
  assert.equal(await width(), 230);
  const edge = (await p.getByTestId('sidebar-edge').boundingBox())!;
  const x = edge.x + edge.width / 2;
  const y = edge.y + 200;
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.mouse.move(x + 60, y, { steps: 4 });
  await p.mouse.move(x + 110, y, { steps: 4 });
  await p.mouse.up();
  await waitUntil('wider', async () => Math.abs((await width()) - 340) <= 2, 5_000);
  await waitUntil('saved', async () => Math.abs(Number(await saved()) - 340) <= 2, 5_000);
  // not past the bounds: at least 150, at most half the window
  await p.mouse.move(x + 110, y);
  await p.mouse.down();
  await p.mouse.move(x - 400, y, { steps: 4 });
  await p.mouse.up();
  await waitUntil('narrowest', async () => (await width()) === 150, 5_000);
  await p.getByTestId('sidebar-edge').focus();
  await p.keyboard.press('ArrowRight');
  await p.keyboard.press('ArrowRight');
  await waitUntil('arrow keys', async () => (await width()) === 170, 5_000);
  await p.getByTestId('sidebar-edge').dblclick();
  await waitUntil('the default again', async () => (await width()) === 230, 5_000);
  // a width to come back with (the next test)
  await p.getByTestId('sidebar-edge').focus();
  for (let i = 0; i < 5; i++) await p.keyboard.press('ArrowRight');
  await waitUntil('saved for the next launch', async () => (await saved()) === 280, 5_000);
});

// ---------------------------------------------------------------- inputs outside the project

test('word count: inputs outside the project counted by default; with outsideFiles: ask only under a grant, the rest named, no question', async () => {
  const p = a.page;
  const shared = path.join(tmp, 'shared');
  const target = path.join(tmp, 'link-target');
  await mkdir(shared, { recursive: true });
  await mkdir(target, { recursive: true });
  const EXTRA = 'Words kept outside the project: one two three four five six seven.\n';
  const MORE = 'More words through a link out of the project, eight of them.\n';
  await writeFile(path.join(shared, 'extra.tex'), EXTRA);
  await writeFile(path.join(target, 'more.tex'), MORE);
  await symlink(target, path.join(proj, 'linked'));
  const wE = words(countFragment(EXTRA));
  const wM = words(countFragment(MORE));
  const status = p.getByTestId('status-wordcount');
  const state = async (): Promise<{ words: number; uncounted: string | null }> => ({ words: Number(await status.getAttribute('data-words')), uncounted: await status.getAttribute('data-uncounted') });
  const promptsBefore = (await a.prompts()).length;

  await openFile('main.tex');
  const w0 = (await state()).words;
  assert.ok(w0 > 0);
  const text0 = await probe(p, (ed) => ed.text());
  const at = text0.lastIndexOf('\\end{document}');
  // one line: a synthetic multi-line insertText at the end of a long document loses a blank line
  // higher up (CodeMirror reading the page's DOM change; Enter typed is fine): reported, not ours
  const lines = `\\input{${path.join(shared, 'extra')}}\\input{linked/more} `;
  // the focus first: focusing the editor afterwards would put the cursor where the page's selection was
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: number) => ed.select(x), at);
  await p.keyboard.insertText(lines);
  await waitUntil('typed', async () => (await probe(p, (ed) => ed.text())) === text0.slice(0, at) + lines + text0.slice(at), 5_000);

  // allow (the default): both counted, through a full path and through a link out
  await waitUntil(`both outside inputs counted (${w0} + ${wE} + ${wM})`, async () => {
    const s = await state();
    return s.words === w0 + wE + wM && s.uncounted === '0';
  }, 20_000);
  await status.click();
  await p.getByTestId('wordcount-table').waitFor();
  assert.equal(await p.getByTestId('wordcount-uncounted').count(), 0);
  await p.keyboard.press('Escape');

  // ask, no grant: neither counted, the table says which and why, nothing asked
  await setOutsideFiles('ask');
  await waitUntil('ask: neither counted', async () => {
    const s = await state();
    return s.words === w0 && s.uncounted === '2';
  }, 20_000);
  await status.click();
  const note = p.getByTestId('wordcount-uncounted');
  await note.waitFor();
  const said = await note.innerText();
  assert.match(said, /^Some inputs were not counted: /);
  assert.ok(said.includes(path.join(shared, 'extra.tex')) && said.includes('linked/more.tex'), said);
  assert.match(said, /outsideFiles.*ask/);
  await p.keyboard.press('Escape');
  assert.equal((await a.prompts()).length, promptsBefore, 'the word count never asks');

  // ask, the full-path input granted (main's own question, answered here): that one counted
  await a.answer('trust-outside', 0);
  const granted = await p.evaluate((x) => (window as unknown as { texforge: { project: { allowOutside(p: string, s: string): Promise<boolean> } } }).texforge.project.allowOutside(x, 'file'), path.join(shared, 'extra.tex'));
  assert.equal(granted, true);
  await waitUntil('ask: the granted input counted', async () => {
    const s = await state();
    return s.words === w0 + wE && s.uncounted === '1';
  }, 20_000);
  await status.click();
  await note.waitFor();
  assert.ok(!(await note.innerText()).includes('extra.tex') && (await note.innerText()).includes('linked/more.tex'));
  await p.keyboard.press('Escape');

  // as it was: allow, no grant, the lines gone
  await a.answer('trust-outside', null);
  await p.evaluate((x) => (window as unknown as { texforge: { project: { removeOutside(p: string): Promise<boolean> } } }).texforge.project.removeOutside(x), path.join(shared, 'extra.tex'));
  await setOutsideFiles('allow');
  await p.getByTestId('editor-text').focus();
  await probe(p, (ed, x: [number, number]) => ed.select(x[0], x[1]), [at, at + lines.length]);
  await p.keyboard.press('Backspace');
  await waitUntil('the lines gone', async () => (await probe(p, (ed) => ed.text())) === text0, 5_000);
  await waitUntil('the count as before', async () => (await state()).words === w0, 20_000);
  await rm(path.join(proj, 'linked'));
});

async function setOutsideFiles(mode: 'allow' | 'ask'): Promise<void> {
  // By hand, as the user would: the setting is not the renderer's to change.
  const file = path.join(userData, 'settings.json');
  const s = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  s.outsideFiles = mode;
  await writeFile(file, JSON.stringify(s, null, 2));
}

test('File → New File…: an empty file in the project, opened in a tab; one already there opened, not replaced', async () => {
  const p = a.page;
  const shown = (): Promise<string | null> => probe(p, (ed) => ed.file()).catch(() => null);
  await a.path('new-file', path.join(proj, 'letter.tex'));
  await a.clickMenu('new-file');
  await waitUntil('letter.tex in the editor', async () => (await shown()) === 'letter.tex', 30_000);
  assert.equal(await readFile(path.join(proj, 'letter.tex'), 'utf8'), '');
  // an empty file is no document of its own: main.tex is still typeset
  assert.equal(await p.getByTestId('status-engine').getAttribute('data-document'), 'main.tex');

  await a.path('new-file', path.join(proj, 'chap2.tex'));
  await a.clickMenu('new-file');
  await waitUntil('chap2.tex in the editor', async () => (await shown()) === 'chap2.tex', 30_000);
  assert.equal(await readFile(path.join(proj, 'chap2.tex'), 'utf8'), CHAP2, 'not replaced');

  // cancelled: nothing made, nothing opened
  await a.path('new-file', null);
  await a.clickMenu('new-file');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(await shown(), 'chap2.tex');
  assert.deepEqual((await readdir(proj)).filter((f) => f.startsWith('untitled')), []);
});

test('the view comes back with the project', async () => {
  await a.close();
  a = await App.launch({ userData, warmFormats: true, settings: undefined });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  const p = a.page;
  await p.getByTestId('viewer').waitFor({ state: 'attached', timeout: 60_000 });
  await waitUntil('spread and strip restored', async () => {
    const s = await viewer<{ spread: string; strip: boolean; mode: unknown; lock: boolean; hidden: boolean }>(
      p,
      'return { spread: v.controller.spread, strip: s.visible, mode: v.controller.zoomMode, lock: v.controller.horizontalLock, hidden: getComputedStyle(v.view.scroller).overflowX === "hidden" };',
    ).catch(() => null);
    return s?.spread === 'book' && s.strip && s.mode === 'fit-width' && s.lock && s.hidden;
  }, 60_000);
  assert.equal(await p.getByTestId('sidebar').evaluate((e) => Math.round(e.getBoundingClientRect().width)), 280, 'the side bar as wide as it was');
  await waitUntil('the menu shows the view', async () => (await menuChecks()) === 'spread 1 first-alone 1 thumbnails 1 lock 1', 5_000);
  await waitUntil('settled', async () => (await phase()) === 'settled', 240_000);
});

test('Open Folder, then at once one of its files: one window, the file shown in it', async () => {
  await a.close();
  a = await App.launch({ userData, warmFormats: true, settings: undefined });
  await a.path('open-folder', proj);
  await a.path('open-file', path.join(proj, 'chap1.tex'));
  // both before the folder is open: the second finds no window with the project yet
  await a.app.evaluate(({ Menu, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    Menu.getApplicationMenu()!.getMenuItemById('open-folder')!.click(undefined, win, undefined);
    Menu.getApplicationMenu()!.getMenuItemById('open-file')!.click(undefined, win, undefined);
  });
  await waitUntil('chap1.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'chap1.tex', 60_000);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'no second window on the same project');
  await waitUntil('settled', async () => (await phase()) === 'settled', 240_000);
});
