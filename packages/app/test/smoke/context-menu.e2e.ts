/**
 * The editor's context menu in the real application (editor/src/context-menu.ts,
 * main/editor-menu.ts): hidden window, scratch user data, a made-up paper and TeX Live
 * documentation root (fake-docs.ts), a made-up TeX tree as TEXMFHOME (as e2e:tex-files). Native
 * menus cannot be clicked: the seam main offers headless
 * records each menu and picks an item, as the documentation's and the spelling's tests do.
 *
 *   label     a right click on \ref{fig:a}: Rename Label ‘fig:a’…, and choosing it opens the Rename
 *             dialog on fig:a with the cursor put on the key
 *   cite      on \cite{lewis1969}, and on the entry's key in the .bib file: Rename Citation Key
 *   package   on \usepackage{demounits}: its documentation, as before; or its .sty from the TeX
 *             tree in a read-only tab
 *   spelling  on a misspelt word: the spelling menu with its suggestions, not this one; on plain
 *             text, no menu at all
 *   held back the table editor's and the TikZ picture editor's ways in gone while they are off
 *             (src/shared/features.ts), the app doing what 0.8.0 did
 *
 *   npm run e2e:context-menu -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';
import { DOC_PACKAGE, makeDocTree } from './fake-docs.ts';
import { TABLE_EDITOR, TIKZ_EDITOR } from '../../src/shared/features.ts';

let tmp = '';
let paper = '';
let a: App;

interface MenuRequest {
  kind?: string;
  key?: string;
  word?: string;
  items: string[];
}

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const ed = <T>(p: Page, fn: (e: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const marked = (p: Page): Promise<string[]> =>
  p.getByTestId('editor-text').evaluate((el) => (el as unknown as { texforgeAssist: { marked(): Array<{ word: string }> } }).texforgeAssist.marked().map((m) => m.word));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const MAIN = String.raw`\documentclass{article}
\usepackage{${DOC_PACKAGE}}
\usepackage{tikz}
\begin{document}
\begin{figure}\caption{A figure}\label{fig:a}\end{figure}
Figure~\ref{fig:a} shows it, as Lewis \cite{lewis1969} says. A wrnog word.
\begin{tabular}{lr}
Oak & 12 \\
Ash & 3 \\
\end{tabular}
\begin{tikzpicture}
  \draw (0,0) rectangle (3,1);
  \node at (1.5,0.5) {Seedling};
\end{tikzpicture}
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;
const REFS = String.raw`@book{lewis1969, author = {Lewis, David}, title = {Convention}, publisher = {Harvard University Press}, year = {1969}}
`;

/** What the menus asked (the editor's and the spelling's), and what the next one picks. */
const menus = (): Promise<MenuRequest[]> => a.app.evaluate(() => (globalThis as unknown as { __menus: MenuRequest[] }).__menus.slice());
const pick = (label: string | null): Promise<void> =>
  a.app.evaluate((_e, v) => {
    (globalThis as unknown as { __pick: string | null }).__pick = v;
  }, label);

/** A right click on the `offset`-th character of the first `needle` after `after` in the file on screen. */
async function rightClick(needle: string, offset: number, after = ''): Promise<void> {
  const t = await ed(a.page, (e) => e.text());
  const at = t.indexOf(needle, after ? t.indexOf(after) : 0);
  assert.ok(at >= 0, `${needle} is in the text`);
  const c = await ed(a.page, (e, x: number) => e.coords(x), at + offset);
  assert.ok(c, `${needle} is on screen`);
  await a.page.mouse.click(c.x, c.y, { button: 'right' });
}

const renameOpen = (): Promise<boolean> => a.page.getByTestId('rename-dialog').evaluate((e) => !(e as HTMLElement).hidden);

async function cancelRename(): Promise<void> {
  await a.page.getByTestId('rename-cancel').click();
  await waitUntil('the Rename dialog closed', async () => !(await renameOpen()), 5000);
}

async function openFile(rel: string): Promise<void> {
  await a.path('open-file', path.join(paper, rel));
  await a.clickMenu('open-file');
  await waitUntil(`${rel} on screen`, async () => (await ed(a.page, (e) => e.file())) === rel);
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-context-menu-')));
  const tree = await makeDocTree(tmp);
  paper = path.join(tmp, 'paper');
  await mkdir(paper);
  await writeFile(path.join(paper, 'main.tex'), MAIN);
  await writeFile(path.join(paper, 'refs.bib'), REFS);
  await writeFile(path.join(paper, `${DOC_PACKAGE}.sty`), `\\ProvidesPackage{${DOC_PACKAGE}}\n`);
  // the package in a TeX tree too, for the menu's Open item (with an ls-R, as mktexlsr writes it)
  const texmf = path.join(tmp, 'texmf');
  await mkdir(path.join(texmf, 'tex', 'latex', DOC_PACKAGE), { recursive: true });
  await writeFile(path.join(texmf, 'tex', 'latex', DOC_PACKAGE, `${DOC_PACKAGE}.sty`), `% the tree's copy\n\\ProvidesPackage{${DOC_PACKAGE}}\n`);
  await writeFile(path.join(texmf, 'ls-R'), ['% ls-R -- filename database for kpathsea; do not change this line.', '', './:', 'ls-R', 'tex', '', `./tex/latex/${DOC_PACKAGE}:`, `${DOC_PACKAGE}.sty`, ''].join('\n'));
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', spellcheck: true } }, warmFormats: true, env: { TEXFORGE_DOC_TREE: tree, TEXMFHOME: texmf } });
  await a.app.evaluate(() => {
    const g = globalThis as unknown as { __menus: unknown[]; __pick: string | null; [seam: string]: unknown };
    g.__menus = [];
    g.__pick = null;
    const seam = (r: MenuRequest): string | null => {
      g.__menus.push(r);
      return g.__pick === 'first' ? (r.items[0] ?? null) : g.__pick;
    };
    g.texforgeEditorMenuSeam = seam;
    g.texforgeSpellMenuSeam = seam;
  });
  await a.path('open-folder', paper);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await ed(a.page, (e) => e.file())) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('label: a right click on \\ref{fig:a} offers Rename Label, which opens the Rename dialog on fig:a', async () => {
  const before = (await menus()).length;
  // the cursor is elsewhere: the command reads it, so the choice puts it on the key
  await ed(a.page, (e) => e.select(0));
  await pick('first');
  await rightClick('fig:a', 2, 'Figure~');
  await waitUntil('the Rename dialog', renameOpen, 10_000);
  const t = await ed(a.page, (e) => e.text());
  const ref = t.indexOf('fig:a', t.indexOf('Figure~'));
  assert.equal(await ed(a.page, (e) => e.cursor()), ref + 2, 'the cursor on the clicked key');
  assert.deepEqual((await menus()).slice(before), [{ kind: 'label', key: 'fig:a', items: ['Rename Label ‘fig:a’…', 'Cut', 'Copy', 'Paste'] }]);
  assert.equal(await a.page.getByTestId('rename-old').textContent(), 'fig:a');
  assert.equal(await a.page.getByTestId('rename-dialog').locator('.tf-rename-title').textContent(), 'Rename Label');
  await waitUntil('both places found', async () => (await a.page.getByTestId('rename-summary').getAttribute('data-changes')) === '2', 15_000);
  await cancelRename();
  // Copy (or closing the menu) runs nothing
  await pick('Copy');
  await rightClick('fig:a', 1, '\\label');
  await waitUntil('the menu asked', async () => (await menus()).length === before + 2, 5000);
  await sleep(300);
  assert.equal(await renameOpen(), false);
});

test('cite: a right click on a citation key, and on the entry’s key in the .bib file, offers Rename Citation Key', async () => {
  const before = (await menus()).length;
  await pick('first');
  await rightClick('lewis1969', 3);
  await waitUntil('the Rename dialog', renameOpen, 10_000);
  assert.deepEqual((await menus()).slice(before), [{ kind: 'cite', key: 'lewis1969', items: ['Rename Citation Key ‘lewis1969’…', 'Cut', 'Copy', 'Paste'] }]);
  assert.equal(await a.page.getByTestId('rename-old').textContent(), 'lewis1969');
  assert.equal(await a.page.getByTestId('rename-dialog').locator('.tf-rename-title').textContent(), 'Rename Citation Key');
  await cancelRename();
  await openFile('refs.bib');
  await rightClick('lewis1969', 5);
  await waitUntil('the Rename dialog from the .bib file', renameOpen, 10_000);
  assert.deepEqual((await menus()).slice(before + 1).map((m) => [m.kind, m.key, m.items[0]]), [['cite', 'lewis1969', 'Rename Citation Key ‘lewis1969’…']]);
  assert.equal(await a.page.getByTestId('rename-old').textContent(), 'lewis1969');
  await cancelRename();
  await openFile('main.tex');
});

test('package: a right click on \\usepackage{…} still offers its documentation, and its file read-only', async () => {
  const before = (await menus()).length;
  await pick('first');
  await rightClick(DOC_PACKAGE, 2);
  const docs = (): Page[] => a.app.windows().filter((w) => !w.isClosed() && w.url().endsWith('/docs.html'));
  await waitUntil('a documentation window', () => docs().length === 1, 15_000);
  const open = `Open ‘${DOC_PACKAGE}.sty’ (Read-Only)`;
  assert.deepEqual((await menus()).slice(before), [{ kind: 'package', key: DOC_PACKAGE, items: [`Show Documentation for ‘${DOC_PACKAGE}’`, open, 'Cut', 'Copy', 'Paste'] }]);
  await docs()[0]!.locator('#root[data-state="pdf"]').waitFor({ state: 'attached', timeout: 15_000 });
  for (const p of docs()) await p.close();
  // Open: the tree's file in a read-only tab (main reads it, as File → Open TeX Installation File…)
  await pick(open);
  await rightClick(DOC_PACKAGE, 2);
  const shown = (): Promise<string | null> => ed(a.page, (e) => e.readOnly()?.shown ?? null).catch(() => null);
  await waitUntil('the .sty in a read-only tab', async () => (await shown()) === `TEXMFHOME: tex/latex/${DOC_PACKAGE}/${DOC_PACKAGE}.sty`, 10_000);
  await openFile('main.tex');
});

test('spelling: a misspelt word still gets the spelling menu; plain text gets none', async () => {
  await waitUntil('wrnog marked', async () => (await marked(a.page)).includes('wrnog'), 15_000);
  const before = (await menus()).length;
  await pick(null);
  await rightClick('wrnog', 2);
  await waitUntil('the spelling menu', async () => (await menus()).length === before + 1, 5000);
  const [spell] = (await menus()).slice(before);
  assert.equal(spell!.word, 'wrnog');
  assert.equal(spell!.kind, undefined);
  assert.ok(spell!.items.includes('wrong'), JSON.stringify(spell!.items));
  assert.ok(spell!.items.includes('Learn Spelling'), JSON.stringify(spell!.items));
  // on plain text: neither menu
  await rightClick('shows it', 2);
  await sleep(400);
  assert.equal((await menus()).length, before + 1);
});

// the table editor held back from this release (src/shared/features.ts): its ways in are gone, and the
// app does here what 0.8.0 did; while it is on, its own suites (e2e:tables, e2e:table-window) test it
test('table held back: no Edit → Table, Tidy Table in Edit; Insert → Table… asks rows × columns; no menu on a cell, and Tab does not move between cells', { skip: TABLE_EDITOR ? 'the table editor is on' : false }, async () => {
  const edit = await a.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find((i) => i.label === 'Edit')?.submenu?.items.map((i) => i.label) ?? []);
  assert.ok(!edit.includes('Table'), `no Edit → Table: ${edit.join(', ')}`);
  assert.ok(edit.includes('Tidy Table'), `Tidy Table in the Edit menu: ${edit.join(', ')}`);
  assert.equal(await a.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('cmd:table.edit-window') === null), true, 'no Edit Table item');
  // Insert → Table…: the rows × columns picker, not the gallery
  await a.page.getByTestId('editor-text').focus();
  await a.clickMenu('cmd:insert.table');
  await a.page.getByTestId('grid-2-3').waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await a.page.getByTestId('table-gallery').count(), 0, 'no gallery');
  await a.page.keyboard.press('Escape');
  // a right click in a cell: no menu (Edit Table would be one)
  const before = (await menus()).length;
  await pick(null);
  await rightClick('Oak', 1);
  await sleep(400);
  assert.equal((await menus()).length, before, 'no menu on a table’s cell');
  // Tab in a cell: not the next cell's text selected, as Tab between cells would
  const t = await ed(a.page, (e) => e.text());
  const at = t.indexOf('Oak') + 3;
  await ed(a.page, (e, x: number) => e.select(x, x), at);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Tab');
  await sleep(200);
  const sel = await ed(a.page, (e) => e.selection());
  const now = await ed(a.page, (e) => e.text());
  assert.notEqual(now.slice(Math.min(sel.anchor, sel.head), Math.max(sel.anchor, sel.head)), '12', 'Tab did not move to the next cell');
  if (now !== t) await a.page.keyboard.press('Meta+z');
});

// the TikZ picture editor held back from this release (src/shared/features.ts): no way in reaches a picture
// window, and TikZ is typeset and previewed as before; while it is on, e2e:picture and e2e:picture-main test it
test('tikz editor held back: no Edit Picture, no Insert → Picture…, Commutative Diagram… or Plot…; no Edit Picture on a right click in the editor or the preview; main refuses a window; the picture typeset', { skip: TIKZ_EDITOR ? 'the TikZ editor is on' : false }, async () => {
  await openFile('main.tex');
  type Item = { label: string; type: string; id: string | null; sub: Item[] | null };
  const tree = (): Promise<Item[]> =>
    a.app.evaluate(({ Menu }) => {
      const walk = (items: Electron.MenuItem[]): Item[] => items.map((i) => ({ label: i.label, type: i.type, id: i.id ?? null, sub: i.submenu ? walk(i.submenu.items) : null }));
      return walk(Menu.getApplicationMenu()!.items);
    });
  const menu = await tree();
  const all = (items: Item[]): Item[] => items.flatMap((i) => [i, ...(i.sub ? all(i.sub) : [])]);
  for (const id of ['cmd:edit.picture', 'cmd:insert.picture', 'cmd:insert.diagram', 'cmd:insert.plot']) assert.ok(!all(menu).some((i) => i.id === id), `no ${id}`);
  const edit = menu.find((i) => i.label === 'Edit')!.sub!;
  assert.ok(!edit.some((i) => i.label === 'Edit Picture'), `no Edit → Edit Picture: ${edit.map((i) => i.label).join(', ')}`);
  const figures = menu.find((i) => i.label === 'Insert')!.sub!.find((i) => i.label === 'Figures and Tables')!.sub!;
  const labels = figures.map((i) => i.label);
  for (const gone of ['Picture…', 'Commutative Diagram…', 'Plot…']) assert.ok(!labels.includes(gone), `no Insert → Figures and Tables → ${gone}: ${labels.join(', ')}`);
  assert.deepEqual(labels.slice(0, 2), ['Figure…', 'Graphics…'], labels.join(', '));
  // the menus' separators still between items: none first, last or doubled where the items went
  for (const [name, items] of [['Edit', edit], ['Figures and Tables', figures]] as const) {
    const kinds = items.map((i) => i.type);
    assert.notEqual(kinds[0], 'separator', `${name} starts with an item`);
    assert.notEqual(kinds.at(-1), 'separator', `${name} ends with an item`);
    assert.ok(!kinds.some((k, n) => k === 'separator' && kinds[n + 1] === 'separator'), `${name}: no two separators together`);
  }

  const windows = (): Promise<number> => a.app.evaluate(() => (globalThis as unknown as { texforgePictures: { windows(): number } }).texforgePictures.windows());
  // a right click in the picture (on \draw, and on its \end line): no menu, so no Edit Picture
  const before = (await menus()).length;
  await pick('first');
  await rightClick('\\draw', 3);
  await sleep(400);
  await rightClick('\\end{tikzpicture}', 6);
  await sleep(400);
  assert.equal((await menus()).length, before, 'no menu in a picture');
  // Edit Picture's key in the picture: nothing
  const t = await ed(a.page, (e) => e.text());
  const inside = t.indexOf('\\node at');
  await ed(a.page, (e, x: number) => e.select(x, x), inside);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+Alt+o');
  await sleep(600);
  assert.equal(await windows(), 0, 'no picture window from ⌥⌘O');
  assert.equal(await ed(a.page, (e) => e.text()), t, 'the text as it was');

  // the picture typeset and previewed: its node's text on the page; a right click on it, no menu
  const span = a.page.locator('.tfv-page[data-index="0"] .tfv-text span', { hasText: 'Seedling' }).first();
  await waitUntil('the picture’s node in the preview', async () => (await span.count()) > 0, 90_000);
  await span.scrollIntoViewIfNeeded();
  const r = (await span.boundingBox())!;
  await a.page.mouse.click(r.x + Math.min(r.width / 2, 12), r.y + r.height / 2, { button: 'right' });
  await sleep(600);
  assert.equal((await menus()).length, before, 'no menu on the picture in the preview');
  await pick(null);

  // main's picture:open refused, though the request is one it takes when the editor is on
  const answer = await a.page.evaluate(() =>
    (window as unknown as { texforge: { picture: { open(r: unknown): Promise<string> } } }).texforge.picture.open({ link: 9999, file: 'main.tex', slot: 0, version: 1, from: 10, to: 10, text: '', line: 1, label: null, preamble: '' }),
  );
  assert.equal(answer, 'refused');
  assert.equal(await windows(), 0, 'no picture window');
});
