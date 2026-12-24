/**
 * The picture editor's window in the real application (docs/22 §3; main/picture-window.ts,
 * src/picture/, renderer/picture-links.ts): hidden windows, scratch user data, a made-up paper with
 * two pictures.
 *
 *   open       the cursor in the first picture, Edit → Edit Picture: a window of its own (its own
 *              preload), the picture typeset in the paper on its canvas, its items listed
 *   select     an item chosen in the list: its text selected in the source pane, its outline over
 *              the canvas; a place in the source selects the item there
 *   type       a change in the source pane: typeset again, the canvas changes
 *   apply      Apply: the paper has the text; one Undo in the main window brings the old picture
 *              back, and the window follows
 *   second     the other picture in a window of its own; asked again, the first comes forward
 *   paper      the paper edited outside the picture: nothing; inside with no edits here: followed;
 *              inside, away from edits here: both kept; where edits here are: asked
 *   error      an error in the picture: said at its line, the last good picture kept, marked stale
 *   close      Close with edits not applied asks; the picture's session goes with the window
 *   hands      (stage 4) a node's at dragged: the source changes and TeX puts it within 1 pt of
 *              where it was dropped; a control point dragged; a point that follows a node fixed;
 *              an arrow key nudges; the Inspector's colour; ⌘Z and ⇧⌘Z in the window; Apply, then
 *              one Undo in the main window; a shown item has no handles
 *   draw       (stage 5) a rectangle and an arrow drawn with the tools: in the source and on the
 *              canvas; restyled (a fill as xcolor text, arrows.meta tips); a node's shape, a
 *              shading, an ellipse with a pattern: the source and the canvas change; a node drawn,
 *              two nodes aligned; an edge between two nodes, the unnamed one named; Apply adds the
 *              libraries to the preamble, and one Undo in the main window takes both back
 *   new        Insert → Picture…: an empty picture on a surface of its own; a rectangle drawn;
 *              Apply in a figure with a caption and a label; one Undo takes it back
 *   figure     Save as Figure File…: figures/x.tex written, \input{figures/x} in the picture's
 *              place, the window closed
 *   wire       (stage 6) a node turned by its rotation handle (⇧: 15° steps); a to-path's out
 *              handle dragged; a \foreach dragged as a block (a scope with a shift round it); a
 *              point dragged onto another item's level by a smart guide (not the grid); a snake
 *              decoration, its library added on Apply; a star drawn; (stage 8a) a point of plot
 *              coordinates dragged; a matrix cell's text edited and a row inserted: each written in
 *              the source and typeset (the canvas changes)
 *   inline     (stage 8a) a \tikz in a line: a node drawn goes in its braces; Apply keeps it inline
 *   slides     (stage 8b) a picture in a beamer frame: slide 1 of 2, the node of slide 2 faint and
 *              without handles; slide 2 shows it; the dot set to <2-> in the Inspector, gone from
 *              slide 1; Apply, one Undo
 *   styles     (named styles, the window's menu) its own menu while it has the focus, an Object
 *              item and its key; a document colour offered first; a named style put on and taken
 *              off, the canvas changes, the keys it covers dropped; Make Style from Selection…; a
 *              preamble style edited and a new colour picked, typeset before Apply; Apply changes
 *              the preamble, one Undo in the main window; the project windows' menu back on blur
 *
 *   MPTIKZ_DIR=… npm run e2e:picture -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test as run } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';
import { TIKZ_EDITOR } from '../../src/shared/features.ts';

// the TikZ picture editor is held back from this release (src/shared/features.ts): its tests wait for it
const test = (name: string, fn: () => Promise<void>): void => {
  run(name, { skip: TIKZ_EDITOR ? false : 'the TikZ editor is off (src/shared/features.ts)' }, fn);
};

let tmp = '';
let a: App;

const PAPER = String.raw`\documentclass{article}
\usepackage{tikz}
\begin{document}
A paper with two pictures.

\begin{figure}[h]
\centering
\begin{tikzpicture}
  \draw (0,0) -- (2,0) -- (2,1) -- cycle;
  \node[draw] (a) at (0,1.5) {Start};
  \fill (1,0.5) circle (2pt);
\end{tikzpicture}
\caption{A triangle.}\label{fig:triangle}
\end{figure}

Between the pictures.

\begin{tikzpicture}
  \draw (0,0) rectangle (1,1);
  \node[draw] (p) at (2,0.5) {P};
  \draw[->] (p) .. controls (3,1.5) and (4,1.5) .. (5,0.5);
  \draw[domain=0:1] plot (\x, {\x*\x});
\end{tikzpicture}

The end.

\begin{tikzpicture}
  \node[draw] (s) at (0,0) {S};
  \node[draw] (t) at (3,1.3) {T};
  \draw (s) to[bend left] (t);
  \foreach \i in {1,2,3} \fill (\i,-1) circle (2pt);
  \draw (0,-2) -- (2,-2);
  \draw plot coordinates {(0,-3) (1,-2.5) (2,-3)};
  \matrix (m) at (5,-2) {\node {a}; & \node {b}; \\ \node {c}; & \node {d}; \\};
\end{tikzpicture}

A dot \tikz \fill (0,0) circle (2pt); in a line.
\end{document}
`;

/** A made-up paper with a colour and a named style of its own (named styles, the window's menu). */
const STYLES = String.raw`\documentclass{article}
\usepackage{tikz}
\definecolor{ink}{RGB}{30,60,110}
\tikzset{box/.style={draw=ink}}
\begin{document}
\begin{tikzpicture}[warm/.style={red, very thick}]
  \draw[thick] (0,0) -- (2,0);
  \node[box] (n) at (1,1) {N};
  \draw (0,-1) rectangle (1,-0.5);
\end{tikzpicture}
\end{document}
`;

/** A made-up beamer frame (stage 8b): a node from slide 2 on, a dot on every slide. */
const SLIDES = String.raw`\documentclass{beamer}
\usepackage{tikz}
\begin{document}
\begin{frame}{A frame}
  \begin{tikzpicture}
    \draw (0,0) rectangle (4,2);
    \node<2->[draw] (two) at (2,1) {two};
    \fill[blue] (0.5,0.5) circle (0.2);
  \end{tikzpicture}
\end{frame}
\end{document}
`;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const ed = <T>(p: Page, fn: (e: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

interface Probe {
  text(): string;
  base(): string;
  selected(): number | null;
  typesetText(): string | null;
  rows(): Array<{ label: string; status: string; icon: string; detail: string }>;
  offSlide(): boolean[];
  current(): boolean;
  handles(): Array<{ kind: string; draggable: boolean; why: string | null; canvas: [number, number]; client: { x: number; y: number } | null }>;
  node(name: string): [number, number] | null;
  lastDrop(): [number, number] | null;
  sourceSelection(): { from: number; to: number };
  type(from: number, to: number, insert: string): void;
  cursor(at: number): void;
  tool(): string;
  free(): boolean;
  fresh(): boolean;
  clientOf(x: number, y: number): { x: number; y: number } | null;
  nodeClient(name: string): { x: number; y: number } | null;
  libraries(): string[];
  outlines(): string[] | null;
  transformHandles(): Array<{ role: string; client: { x: number; y: number } | null }>;
  transformCentre(): { x: number; y: number } | null;
  transformWhy(): string | null;
  cells(): Array<{ row: number; column: number; text: string | null; client: { x: number; y: number } | null }>;
  copies(): string[];
  pending(): unknown;
  slides(): { slide: number; count: number | null; asked: number | null } | null;
  matrix(): { rows: number; columns: number; why: string | null } | null;
  curveHandles(): Array<{ role: string; editable: boolean; client: { x: number; y: number } | null; anchor: { x: number; y: number } | null }>;
  chosen(): number[];
  work(): { styles: unknown[]; colours: unknown[] };
}
const pp = <T>(p: Page, fn: (x: Probe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.evaluate(new Function('x', `return (${fn.toString()})(window.texforgePicture, x);`) as (x: unknown) => T, arg) as Promise<T>;

const pictures = (): Page[] => a.app.windows().filter((w) => !w.isClosed() && w.url().endsWith('/picture.html'));
const counts = (): Promise<{ windows: number; sessions: number }> =>
  a.app.evaluate(() => {
    const g = (globalThis as unknown as { texforgePictures: { windows(): number; sessions(): number } }).texforgePictures;
    return { windows: g.windows(), sessions: g.sessions() };
  });

const paper = (): Promise<string> => ed(a.page, (e) => e.text());

/** The cursor just after `needle`'s first occurrence after `after`, in the main editor. */
async function cursorAt(needle: string, after = ''): Promise<void> {
  const t = await paper();
  const at = t.indexOf(needle, after ? t.indexOf(after) : 0);
  assert.ok(at >= 0, needle);
  await ed(a.page, (e, x: number) => e.select(x), at + needle.length);
}

/** Replace `from` with `to` in the main editor's text, as typed there. */
async function editPaper(from: string, to: string): Promise<void> {
  const t = await paper();
  const at = t.indexOf(from);
  assert.ok(at >= 0, from);
  await ed(a.page, (e, x: number[]) => e.select(x[0]!, x[1]), [at, at + from.length]);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.insertText(to);
}

async function typesetHas(p: Page, s: string): Promise<void> {
  await waitUntil(`typeset with ${s}`, async () => (await pp(p, (x) => x.typesetText()))?.includes(s) ?? false, 60_000);
}

async function pageWidth(p: Page): Promise<number> {
  return p.locator('.tfv-page[data-index="0"]').evaluate((el) => el.getBoundingClientRect().width);
}

let first: Page;
let projectDir = '';

/** The picture window closed as by its close button. */
const closeFirst = (): Promise<void> =>
  a.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((w) => w.getTitle().startsWith('Picture:'))
      ?.close();
  });

before(async () => {
  if (!TIKZ_EDITOR) return;
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-picture-')));
  const project = path.join(tmp, 'paper');
  projectDir = project;
  await mkdir(project);
  await writeFile(path.join(project, 'main.tex'), PAPER);
  await writeFile(path.join(project, 'slides.tex'), SLIDES);
  await writeFile(path.join(project, 'styles.tex'), STYLES);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', spellcheck: false } }, warmFormats: true });
  await a.path('open-folder', project);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await ed(a.page, (e) => e.file())) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('open: Edit → Edit Picture shows the picture at the cursor, typeset in the paper, with its items', async () => {
  const item = await a.menuItem('cmd:edit.picture');
  assert.equal(item?.label, 'Edit Picture');
  // outside a picture: no window
  await cursorAt('A paper with');
  await a.clickMenu('cmd:edit.picture');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(pictures().length, 0);

  await cursorAt('-- (2,0)');
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  first = pictures()[0]!;
  await first.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  assert.ok((await first.locator('.tfv-layer').count()) > 0, 'the picture is drawn');
  assert.equal(await first.title(), 'Picture: fig:triangle — main.tex');
  // its own preload: the picture's API and nothing of the project window's
  const shape = await first.evaluate(() => ({ picture: typeof (window as unknown as { picture?: unknown }).picture, texforge: typeof (window as unknown as { texforge?: unknown }).texforge }));
  assert.deepEqual(shape, { picture: 'object', texforge: 'undefined' });
  await typesetHas(first, '(2,1)');
  const rows = await pp(first, (x) => x.rows());
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => [r.icon, r.label]), [['closed', 'Closed path, 3 points'], ['node', 'Node a (Start)'], ['fill', 'Filled circle at (1,0.5)']]);
  assert.ok(rows.every((r) => r.status === 'editable' || r.status === 'shown'), JSON.stringify(rows));
  // the paper's picture is tinted while its window is open
  assert.ok((await a.page.locator('.cm-tf-picture-link').count()) > 0);
  assert.deepEqual(await counts(), { windows: 1, sessions: 1 });

  // the dividers: the side panel's width and the source pane's height dragged, the arrow keys, kept
  // for the next window, a double click back to the usual size
  const width = async (): Promise<number> => (await first.locator('aside.tp-side').boundingBox())!.width;
  const height = async (): Promise<number> => (await first.locator('.tp-source').boundingBox())!.height;
  const drag = async (id: string, dx: number, dy: number): Promise<void> => {
    const b = (await first.getByTestId(id).boundingBox())!;
    await first.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await first.mouse.down();
    await first.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy, { steps: 6 });
    await first.mouse.up();
  };
  const stored = (key: string): Promise<string | null> => first.evaluate((k) => localStorage.getItem(k), key);
  const w0 = await width();
  const h0 = await height();
  assert.ok(Math.abs(w0 - 280) <= 1, `the side panel is 280px wide at first: ${w0}`);
  await drag('picture-side-divider', -100, 0);
  assert.ok(Math.abs((await width()) - (w0 + 100)) <= 2, `dragged 100px left, the panel is wider: ${await width()}`);
  assert.equal(await stored('texforge.picture.sideWidth'), String(Math.round(await width())));
  await drag('picture-source-divider', 0, -80);
  assert.ok(Math.abs((await height()) - (h0 + 80)) <= 2, `dragged 80px up, the source pane is taller: ${await height()}`);
  assert.equal(await stored('texforge.picture.sourceHeight'), String(Math.round(await height())));
  const before = await width();
  await first.getByTestId('picture-side-divider').focus();
  await first.keyboard.press('ArrowLeft');
  assert.ok(Math.abs((await width()) - (before + 16)) <= 1, 'ArrowLeft widens the panel');
  await first.getByTestId('picture-side-divider').dblclick();
  assert.ok(Math.abs((await width()) - 280) <= 1, `a double click gives the usual width back: ${await width()}`);
  assert.equal(await stored('texforge.picture.sideWidth'), null);
  await first.getByTestId('picture-source-divider').dblclick();
  assert.ok(Math.abs((await height()) - h0) <= 1, 'and the usual height');
  assert.equal(await stored('texforge.picture.sourceHeight'), null);
  // the Inspector's share of the side panel: dragged up, it is taller and the structure list shorter;
  // no divider while the Inspector is folded away; a double click back
  const inspectorHeight = async (): Promise<number> => (await first.getByTestId('picture-inspector').boundingBox())!.height;
  const listHeight = async (): Promise<number> => (await first.getByTestId('picture-structure').boundingBox())!.height;
  const i0 = await inspectorHeight();
  const l0 = await listHeight();
  await drag('picture-inspector-divider', 0, -60);
  assert.ok(Math.abs((await inspectorHeight()) - (i0 + 60)) <= 2, `dragged 60px up, the Inspector is taller: ${i0} → ${await inspectorHeight()}`);
  assert.ok(Math.abs((await listHeight()) - (l0 - 60)) <= 2, `and the structure list shorter: ${l0} → ${await listHeight()}`);
  assert.equal(await stored('texforge.picture.inspectorHeight'), String(Math.round(await inspectorHeight())));
  await first.getByTestId('picture-inspector-fold').click();
  assert.equal(await first.getByTestId('picture-inspector-divider').isVisible(), false, 'no divider while the Inspector is folded');
  await first.getByTestId('picture-inspector-fold').click();
  assert.equal(await first.getByTestId('picture-inspector-divider').isVisible(), true);
  await first.getByTestId('picture-inspector-divider').dblclick();
  assert.ok(Math.abs((await inspectorHeight()) - i0) <= 1, `a double click gives the usual share back: ${await inspectorHeight()}`);
  assert.equal(await stored('texforge.picture.inspectorHeight'), null);
});

test('select: an item in the list selects its source and outline; a place in the source selects the item', async () => {
  await first.getByTestId('picture-structure').locator('li[data-index="1"]').click();
  const text = await pp(first, (x) => x.text());
  const sel = await pp(first, (x) => x.sourceSelection());
  assert.match(text.slice(sel.from, sel.to), /^\\node\[draw\] \(a\) at \(0,1\.5\) \{Start\};$/);
  assert.ok((await first.locator('.tp-overlay .sel, .tp-overlay .sel-box').count()) > 0, 'an outline over the canvas');
  assert.equal(await first.locator('.tp-tree li.sel').getAttribute('data-index'), '1');
  // the cursor put at the third item's place in the source
  await pp(first, (x, y: number) => x.cursor(y), text.indexOf('circle'));
  await waitUntil('the third item selected', async () => (await pp(first, (x) => x.selected())) === 2, 5000);
});

test('type: a change in the source pane is typeset, and the canvas changes', async () => {
  const before = await pageWidth(first);
  const text = await pp(first, (x) => x.text());
  const at = text.indexOf('(2,0) -- (2,1)');
  await pp(first, (x, y: number[]) => x.type(y[0]!, y[1]!, '(4,0) -- (4,1)'), [at, at + '(2,0) -- (2,1)'.length]);
  await typesetHas(first, '(4,1)');
  await waitUntil('a wider picture', async () => (await pageWidth(first)) > before * 1.3, 15_000);
  assert.equal(await first.getByTestId('picture-pending').isVisible(), true);
  // the paper does not have it yet
  assert.ok(!(await paper()).includes('(4,1)'));
});

test('apply: the paper has the text; one Undo in the main window brings the old picture back', async () => {
  // ⌘S in the picture window, as the system gives it (not the page's own event): main takes it
  // before the menu's Save, which has no project window to act on there
  await a.app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith('Picture:'))!;
    w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 's', modifiers: ['meta'] });
    w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 's', modifiers: ['meta'] });
  });
  await waitUntil('the paper changed', async () => (await paper()).includes('(4,0) -- (4,1)'), 10_000);
  await waitUntil('nothing pending', async () => !(await first.getByTestId('picture-pending').isVisible()), 10_000);
  assert.equal(await pp(first, (x) => x.base()), await pp(first, (x) => x.text()));
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await paper()) === PAPER, 5000);
  // the window follows the paper: it had nothing of its own
  await waitUntil('the window follows', async () => (await pp(first, (x) => x.text())).includes('(2,0) -- (2,1)'), 15_000);
  await typesetHas(first, '(2,0) -- (2,1)');
});

test('second: the other picture in another window; asked again, no third', async () => {
  await cursorAt('rectangle');
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('two picture windows', () => pictures().length === 2, 15_000);
  const second = pictures().find((p) => p !== first)!;
  await second.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 60_000 });
  assert.match(await second.title(), /^Picture: line 18 — main\.tex$/);
  await typesetHas(second, 'rectangle');
  await cursorAt('circle');
  await a.clickMenu('cmd:edit.picture');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(pictures().length, 2);
  assert.deepEqual(await counts(), { windows: 2, sessions: 2 });
  await second.close();
  await waitUntil('its session gone', async () => (await counts()).sessions === 1, 5000);
});

test('paper: outside the picture nothing; inside with no edits followed; away from edits kept; where they are asked', async () => {
  const notice = first.getByTestId('picture-notice');
  await editPaper('Between the pictures.', 'Between the two pictures.');
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(await notice.isVisible(), false);
  assert.ok((await pp(first, (x) => x.text())).includes('(2,0) -- (2,1)'));

  // inside, nothing pending here: the window takes the paper's text
  await editPaper('{Start}', '{Begin}');
  await waitUntil('followed', async () => (await pp(first, (x) => x.text())).includes('{Begin}'), 10_000);
  assert.equal(await notice.isVisible(), false);

  // an edit here, then the paper's elsewhere in the picture: both kept
  let text = await pp(first, (x) => x.text());
  let at = text.indexOf('circle (2pt)');
  await pp(first, (x, y: number[]) => x.type(y[0]!, y[1]!, 'circle (3pt)'), [at, at + 'circle (2pt)'.length]);
  await editPaper('(0,1.5)', '(0,1.75)');
  await waitUntil('both kept', async () => {
    const t = await pp(first, (x) => x.text());
    return t.includes('(0,1.75)') && t.includes('circle (3pt)');
  }, 10_000);
  assert.match((await first.getByTestId('picture-notice-text').textContent()) ?? '', /both are kept/);

  // the paper's edit where this window's is: asked
  await editPaper('circle (2pt)', 'circle (5pt)');
  await notice.getByTestId('picture-keep-mine').waitFor({ state: 'visible', timeout: 10_000 });
  assert.match((await first.getByTestId('picture-notice-text').textContent()) ?? '', /where you have changes here too/);
  await first.getByTestId('picture-take-paper').click();
  text = await pp(first, (x) => x.text());
  assert.ok(text.includes('circle (5pt)') && !text.includes('circle (3pt)'));
  assert.equal(await notice.isVisible(), false);
  at = text.indexOf('(0,1.75)');
  assert.ok(at > 0);
  // typeset before the next step takes "the last good picture" (under load it came after)
  await typesetHas(first, 'circle (5pt)');
});

test('error: said at its line in the source pane; the last good picture stays, marked stale', async () => {
  const good = await pp(first, (x) => x.typesetText());
  const text = await pp(first, (x) => x.text());
  const at = text.indexOf('\\fill');
  await pp(first, (x, y: number) => x.type(y, y, '\\draw (0,0) -- (1,\\nosuchmacro);\n  '), at);
  await waitUntil('an error', async () => ((await first.getByTestId('picture-error').textContent()) ?? '') !== '', 60_000);
  assert.match((await first.getByTestId('picture-error').textContent()) ?? '', /^Line 4: /);
  assert.equal(await pp(first, (x) => x.typesetText()), good);
  await first.locator('.tfv-page[data-index="0"][data-state="stale"]').waitFor({ state: 'attached', timeout: 10_000 });
  assert.ok((await first.locator('.cm-lint-marker-error').count()) > 0, 'marked at its line');
  // taken out again: typeset, current
  await pp(first, (x, y: number) => x.type(y, y + '\\draw (0,0) -- (1,\\nosuchmacro);\n  '.length, ''), at);
  await waitUntil('no error', async () => ((await first.getByTestId('picture-error').textContent()) ?? '') === '', 60_000);
  await first.locator('.tfv-page[data-index="0"][data-state="current"]').waitFor({ state: 'attached', timeout: 10_000 });
});

test('close: with edits not applied it asks; the session goes with the window', async () => {
  const text = await pp(first, (x) => x.text());
  const at = text.indexOf('{Begin}');
  await pp(first, (x, y: number) => x.type(y, y + '{Begin}'.length, '{Go}'), at);
  // Cancel: the window stays (⌘W, taken by main before the menu's Close Tab)
  await a.answer('picture-close', 2);
  await a.app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith('Picture:'))!;
    w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'w', modifiers: ['meta'] });
    w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'w', modifiers: ['meta'] });
  });
  await waitUntil('asked', async () => (await a.prompts()).some((p) => p.purpose === 'picture-close'), 5000);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(pictures().length, 1);
  // Discard: it closes, the paper as it was, the session gone
  await a.answer('picture-close', 1);
  await closeFirst();
  await waitUntil('closed', () => pictures().length === 0, 5000);
  assert.ok(!(await paper()).includes('{Go}'));
  await waitUntil('no picture session', async () => (await counts()).sessions === 0, 5000);
  assert.equal(await a.page.locator('.cm-tf-picture-link').count(), 0);
});

/** A key in a picture window as the system gives it (main takes ⌘ keys before the menu). */
const windowKey = (keyCode: string, modifiers: string[]): Promise<void> =>
  a.app.evaluate(
    ({ BrowserWindow }, k) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith('Picture:'))!;
      w.webContents.sendInputEvent({ type: 'keyDown', keyCode: k.keyCode, modifiers: k.modifiers as Array<'meta'> });
      w.webContents.sendInputEvent({ type: 'keyUp', keyCode: k.keyCode, modifiers: k.modifiers as Array<'meta'> });
    },
    { keyCode, modifiers },
  );

/** A drag on the canvas with the mouse, in steps. */
async function dragBy(p: Page, from: { x: number; y: number }, dx: number, dy: number): Promise<void> {
  await p.mouse.move(from.x, from.y);
  await p.mouse.down();
  for (let i = 1; i <= 5; i++) await p.mouse.move(from.x + (dx * i) / 5, from.y + (dy * i) / 5);
  await p.mouse.up();
}

test('hands: drag a node and a control point, nudge, change a colour, Apply as one Undo; a shown item has none', async () => {
  const before = await paper();
  await cursorAt('rectangle');
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const w = pictures()[0]!;
  await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  await typesetHas(w, 'plot');
  assert.deepEqual(
    (await pp(w, (x) => x.rows())).map((r) => [r.icon, r.label, r.status]),
    [
      ['rectangle', 'Rectangle (0,0) to (1,1)', 'editable'],
      ['node', 'Node p (P)', 'editable'],
      ['curve', 'Curve (p) → (5,0.5)', 'editable'],
      ['plot', 'Plot (\\x, {\\x*\\x})', 'editable'],
    ],
  );
  const row = (i: number) => w.getByTestId('picture-structure').locator(`li[data-index="${i}"]`);
  const handles = () => pp(w, (x) => x.handles());

  // the node's at, dragged: the source changes, and TeX puts the node where it was dropped
  await row(1).click();
  await waitUntil('its handle', async () => (await handles()).length === 1, 15_000);
  const at = (await handles())[0]!;
  assert.equal(at.kind, 'at');
  await dragBy(w, at.client!, 45, -25);
  await waitUntil('the node moved in the source', async () => !(await pp(w, (x) => x.text())).includes('at (2,0.5)'), 10_000);
  await typesetNow(w);
  const drop = (await pp(w, (x) => x.lastDrop()))!;
  const centre = (await pp(w, (x, n: string) => x.node(n), 'p'))!;
  assert.ok(Math.hypot(centre[0] - drop[0], centre[1] - drop[1]) < 1, `dropped at ${drop}, typeset at ${centre}`);
  assert.equal(await pp(w, (x) => x.selected()), 1);

  // the curve: its end at the node fixed, with the reason; a control point dragged
  await row(2).click();
  await waitUntil('its handles', async () => (await handles()).length === 4, 15_000);
  const hs = await handles();
  assert.deepEqual(hs.map((x) => [x.kind, x.draggable]), [['point', false], ['control', true], ['control', true], ['point', true]]);
  assert.match(hs[0]!.why ?? '', /Follows the node p/);
  await dragBy(w, hs[1]!.client!, 0, 30);
  await waitUntil('the control moved', async () => {
    const t = await pp(w, (x) => x.text());
    return !t.includes('controls (3,1.5)') && t.includes('and (4,1.5)');
  }, 10_000);
  await typesetNow(w);

  // an arrow key nudges the rectangle by the grid's step; the Inspector sets its colour
  await row(0).click();
  await w.keyboard.press('ArrowRight');
  await waitUntil('nudged', async () => (await pp(w, (x) => x.text())).includes('\\draw (0.25,0) rectangle (1.25,1);'), 10_000);
  await w.getByTestId('picture-colour-color').click();
  await w.getByTestId('picture-colour-color-pop').locator('.tp-sw[data-value="red"]').click();
  await waitUntil('red', async () => (await pp(w, (x) => x.text())).includes('\\draw[red] (0.25,0) rectangle (1.25,1);'), 5000);
  // ⌘Z and ⇧⌘Z in the window: the source pane's history, wherever the focus is
  await windowKey('z', ['meta']);
  await waitUntil('undone', async () => (await pp(w, (x) => x.text())).includes('\\draw (0.25,0) rectangle'), 5000);
  await windowKey('z', ['meta', 'shift']);
  await waitUntil('redone', async () => (await pp(w, (x) => x.text())).includes('\\draw[red] (0.25,0) rectangle'), 5000);

  // a plot (stage 8a): no point of it to drag, its samples in the Inspector
  await typesetNow(w);
  await row(3).click();
  await waitUntil('selected', async () => (await pp(w, (x) => x.selected())) === 3, 5000);
  assert.ok((await handles()).every((x) => !x.draggable));
  const look = await shot(w);
  await w.getByTestId('picture-plot-samples').fill('5');
  await w.getByTestId('picture-plot-samples').press('Enter');
  await waitUntil('samples', async () => (await pp(w, (x) => x.text())).includes('\\draw[domain=0:1] plot[samples=5] (\\x, {\\x*\\x});'), 5000);
  await typesetNow(w);
  await waitUntil('the canvas changed', async () => !(await shot(w)).equals(look), 15_000);

  // Apply: the paper has it all; one Undo in the main window takes it all back
  const text = await pp(w, (x) => x.text());
  await windowKey('s', ['meta']);
  await waitUntil('applied', async () => (await paper()).includes(text), 10_000);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await paper()) === before, 5000);
  await closeFirst();
  await waitUntil('closed', () => pictures().length === 0, 5000);
});

/** A drag from one screen point to another, in steps. */
async function dragTo(p: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await dragBy(p, from, to.x - from.x, to.y - from.y);
}

/** The window's text, once it holds `s`. */
async function sourceHas(p: Page, s: string, ms = 10_000): Promise<string> {
  try {
    await waitUntil(`the source with ${s}`, async () => (await pp(p, (x) => x.text())).includes(s), ms);
  } catch (e) {
    const status = await p.getByTestId('picture-status').textContent();
    throw new Error(`${(e as Error).message}\n--- the status: ${status}; the tool: ${await pp(p, (x) => x.tool())}\n--- the source is:\n${await pp(p, (x) => x.text())}`);
  }
  return pp(p, (x) => x.text());
}

/** Points of the picture (its units) on the screen, the canvas zoomed to fit and then out until it shows them all. */
async function showing(p: Page, pts: Array<[number, number]>): Promise<Array<{ x: number; y: number }>> {
  await p.getByTestId('picture-zoom-fit').click();
  for (let i = 0; ; i++) {
    await new Promise((r) => setTimeout(r, 150));
    const box = (await p.getByTestId('picture-canvas').boundingBox())!;
    const cs = await Promise.all(pts.map(([x, y]) => pp(p, (q, v: number[]) => q.clientOf(v[0]!, v[1]!), [x, y])));
    const inside = cs.every((c) => c && c.x > box.x + 12 && c.x < box.x + box.width - 12 && c.y > box.y + 12 && c.y < box.y + box.height - 12);
    if (inside) return cs as Array<{ x: number; y: number }>;
    assert.ok(i < 6, `not on the canvas: ${JSON.stringify(cs)} in ${JSON.stringify(box)}`);
    await p.getByTestId('picture-zoom-out').click();
  }
}

/** The canvas as it looks. */
const shot = (p: Page): Promise<Buffer> => p.getByTestId('picture-canvas').screenshot();

/** The canvas looks other than it did (its page drawn again by the viewer). */
async function canvasChanged(p: Page, before: Buffer): Promise<void> {
  await waitUntil('the canvas changed', async () => !(await shot(p)).equals(before), 15_000);
}

/** The canvas shows the source pane's text, typeset. */
const typesetNow = async (p: Page): Promise<void> => {
  try {
    await waitUntil('typeset', () => pp(p, (x) => x.current()), 60_000);
  } catch (e) {
    throw new Error(`${(e as Error).message}\n--- the status: ${await p.getByTestId('picture-status').textContent()}; ${await p.getByTestId('picture-error').textContent()}\n--- the candidate: ${JSON.stringify(await pp(p, (x) => x.pending()))}`);
  }
};

test('draw: tools draw a rectangle, an arrow, a node, an edge; restyle, shape, shading, pattern; align; Apply adds the libraries, one Undo', async () => {
  const before = await paper();
  await cursorAt('rectangle');
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const w = pictures()[0]!;
  await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  await typesetHas(w, 'plot');
  const rows = () => pp(w, (x) => x.rows());
  const shown = (...pts: Array<[number, number]>) => showing(w, pts);

  // a rectangle (M): in the source after the last item, then on the canvas
  await w.keyboard.press('m');
  assert.equal(await pp(w, (x) => x.tool()), 'rect');
  {
    const [p, q] = await shown([0, -1], [1.5, -2]);
    await dragTo(w, p!, q!);
  }
  await sourceHas(w, '  \\draw (0,-1) rectangle (1.5,-2);\n\\end{tikzpicture}');
  await typesetNow(w);
  assert.deepEqual((await rows()).at(-1), { label: 'Rectangle (0,-1) to (1.5,-2)', status: 'editable', icon: 'rectangle', detail: '' });

  // an arrow (\ then Tips): after the rectangle, which is selected
  await w.getByTestId('picture-tool-line').click();
  {
    const [p, q] = await shown([2, -1], [3.5, -1]);
    await dragTo(w, p!, q!);
  }
  await sourceHas(w, '\\draw (0,-1) rectangle (1.5,-2);\n  \\draw (2,-1) -- (3.5,-1);');
  await typesetNow(w);
  await w.getByTestId('picture-field-arrows').selectOption('-Stealth');
  await sourceHas(w, '\\draw[-Stealth] (2,-1) -- (3.5,-1);');
  await typesetNow(w);
  assert.equal((await rows()).at(-1)!.status, 'editable');

  // restyled: the rectangle's fill from the colour chooser (one well; its popover holds the choices)
  await w.keyboard.press('Escape');
  assert.equal(await pp(w, (x) => x.tool()), 'select');
  const row = (i: number) => w.getByTestId('picture-structure').locator(`li[data-index="${i}"]`);
  const n = (await rows()).length;
  await row(n - 2).click();
  const fillWell = w.getByTestId('picture-colour-fill');
  const fillPop = w.getByTestId('picture-colour-fill-pop');
  assert.equal(await fillWell.textContent(), 'none');
  assert.equal(await fillPop.isVisible(), false, 'the choices are not shown until the well is clicked');
  for (const f of ['color', 'fill', 'patternColor']) {
    const shown = w.locator(`[data-testid="picture-style"] [data-field="${f}"]`).locator('button:visible, input:visible, select:visible');
    assert.deepEqual(await shown.evaluateAll((els) => els.map((e) => e.className)), ['tp-cc-well'], `${f}: one control, the chooser's well`);
  }
  // no shading yet: its colours are not shown
  for (const part of ['from', 'middle', 'to']) assert.equal(await w.locator(`[data-testid="picture-style"] [data-testid="picture-shading-${part}"]`).isVisible(), false, `the shading's ${part} hidden while there is none`);
  await fillWell.click();
  await fillPop.waitFor({ state: 'visible', timeout: 5000 });
  await w.keyboard.press('Escape');
  await fillPop.waitFor({ state: 'hidden', timeout: 5000 });
  assert.equal(await pp(w, (x) => x.selected()), n - 2, 'Escape closed the choices, and kept the selection');
  await fillWell.click();
  await fillPop.locator('.tp-sw[data-value="blue!30"]').click();
  await sourceHas(w, '\\draw[fill=blue!30] (0,-1) rectangle (1.5,-2);');
  await fillPop.waitFor({ state: 'hidden', timeout: 5000 });
  await waitUntil('the well shows the colour', async () => (await w.getByTestId('picture-colour-fill').textContent()) === 'blue!30', 5000);
  await typesetNow(w);

  // a shading beside the fill (the fill stays unless chosen): the source and the canvas change
  let look = await shot(w);
  await w.getByTestId('picture-shading').selectOption('vertical');
  await sourceHas(w, '\\draw[fill=blue!30, top color=white, bottom color=blue!30] (0,-1) rectangle (1.5,-2);');
  await typesetNow(w);
  await canvasChanged(w, look);

  // a node's shape: the source and the canvas change (the outline is TeX's diamond)
  await row(1).click();
  await waitUntil('its outline', async () => (await pp(w, (x) => x.outlines()))?.[1] !== undefined, 5000);
  const square = (await pp(w, (x) => x.outlines()))![1]!;
  look = await shot(w);
  await w.getByTestId('picture-field-shape').selectOption('diamond');
  await sourceHas(w, '\\node[draw, diamond] (p) at (2,0.5) {P};');
  await typesetNow(w);
  const diamond = (await pp(w, (x) => x.outlines()))![1]!;
  assert.ok(square !== '' && diamond !== '' && diamond !== square, `${square} → ${diamond}`);
  await canvasChanged(w, look);

  // an ellipse (the palette) with a pattern: after the selected node
  await w.getByTestId('picture-tool-ellipse').click();
  {
    const [p, q] = await shown([4.5, -1.5], [5, -1.75]);
    await dragTo(w, p!, q!);
  }
  await sourceHas(w, '{P};\n  \\draw (4.5,-1.5) ellipse [x radius=0.5, y radius=0.25];');
  await typesetNow(w);
  look = await shot(w);
  await w.getByTestId('picture-field-pattern').selectOption('north east lines');
  await sourceHas(w, '\\draw[pattern=north east lines] (4.5,-1.5) ellipse');
  await typesetNow(w);
  await canvasChanged(w, look);
  assert.deepEqual(await pp(w, (x) => x.libraries()), ['arrows.meta', 'shapes.geometric', 'patterns']);

  // a node: typed in place
  await w.getByTestId('picture-tool-node').click();
  const field = w.getByTestId('picture-node-text');
  const [place] = await shown([3, -1.5]);
  await w.mouse.click(place!.x, place!.y);
  await field.waitFor({ state: 'visible', timeout: 5000 });
  await field.fill('R');
  await field.press('Enter');
  await sourceHas(w, '\\node[draw] at (3,-1.5) {R};');
  await typesetNow(w);

  // two nodes aligned: P (a diamond now) and R by their centres down
  await w.getByTestId('picture-tool-select').click();
  const rs = await rows();
  const r = rs.findIndex((x) => x.label.includes('(R)'));
  await row(1).click();
  await row(r).click({ modifiers: ['Shift'] });
  await w.getByTestId('picture-tab-arrange').click();
  await w.getByTestId('picture-align-vcenter').click();
  await sourceHas(w, '\\node[draw] at (3,-0.5) {R};');
  assert.ok((await pp(w, (x) => x.text())).includes('(p) at (2,-0.5) {P};'));
  await typesetNow(w);
  await w.getByTestId('picture-tab-inspector').click();

  // an edge from P to R: R is given a name
  await w.getByTestId('picture-tool-edge').click();
  const [, rc] = await shown([2, -0.5], [3, -0.5]);
  const pc = (await pp(w, (x) => x.nodeClient('p')))!;
  await dragTo(w, pc, rc!);
  await sourceHas(w, '\\draw (p) -- (r);');
  assert.ok((await pp(w, (x) => x.text())).includes('\\node[draw] (r) at (3,-0.5) {R};'));
  await typesetNow(w);
  assert.equal((await rows()).find((x) => x.label.startsWith('Edge'))?.status, 'editable');

  // Apply: the picture and the libraries in the preamble; one Undo in the main window takes both back
  const text = await pp(w, (x) => x.text());
  await windowKey('s', ['meta']);
  await waitUntil('applied', async () => (await paper()).includes(text), 10_000);
  assert.ok((await paper()).includes('\\usepackage{tikz}\n\\usetikzlibrary{arrows.meta,shapes.geometric,patterns}\n'));
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await paper()) === before, 5000);
  await closeFirst();
  await waitUntil('closed', () => pictures().length === 0, 5000);
});

test('new: Insert → Picture… opens an empty picture; drawn in, applied in a figure; one Undo takes it back', async () => {
  const before = await paper();
  const item = await a.menuItem('cmd:insert.picture');
  assert.equal(item?.label, 'Picture…');
  // the end of the line between the pictures (the paper test made it "Between the two pictures.")
  await cursorAt('pictures.', 'Between');
  await a.clickMenu('cmd:insert.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const w = pictures()[0]!;
  await waitUntil('its probe', () => w.evaluate(() => 'texforgePicture' in window), 15_000);
  assert.equal(await pp(w, (x) => x.fresh()), true);
  assert.equal(await pp(w, (x) => x.text()), '\\begin{tikzpicture}\n\\end{tikzpicture}');
  await waitUntil('the empty surface', () => pp(w, (x) => x.free()), 60_000);
  const at = async (x: number, y: number) => (await pp(w, (q, v: number[]) => q.clientOf(v[0]!, v[1]!), [x, y]))!;
  // its zoom said (it was blank), its buttons off: there is no page to zoom
  assert.equal(await w.getByTestId('picture-zoom').textContent(), '200%');
  assert.equal(await w.getByTestId('picture-zoom-in').isDisabled(), true);
  // the canvas bar's hint whole in a narrow window, for the longest hints (it was cut below about 1,160 px)
  const size = await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('/picture.html'))!.getContentSize());
  const resize = async (wd: number, ht: number): Promise<void> => {
    await a.app.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().endsWith('/picture.html'))!.setContentSize(x!, y!), [wd, ht]);
    await waitUntil('the window’s new size', () => w.evaluate((x) => window.innerWidth === x, wd), 5000);
    await new Promise((r) => setTimeout(r, 300));
  };
  for (const width of [1100, 900, 700]) {
    await resize(width, 760);
    const heights: number[] = [];
    for (const key of ['g', 'v', 'm']) {
      await w.keyboard.press(key);
      await new Promise((r) => setTimeout(r, 150));
      const cut = await w.getByTestId('picture-hint').evaluate((el) => ({ h: el.scrollHeight - el.clientHeight, w: el.scrollWidth - el.clientWidth, right: el.getBoundingClientRect().right, bar: el.parentElement!.getBoundingClientRect().right, height: el.parentElement!.getBoundingClientRect().height }));
      assert.ok(cut.h <= 1 && cut.w <= 1 && cut.right <= cut.bar + 1, `the hint is cut at ${width} px (${key}): ${JSON.stringify(cut)}`);
      heights.push(cut.height);
    }
    // where there is room for two lines, a tool's hint does not move the canvas
    if (width >= 900) assert.ok(Math.max(...heights) - Math.min(...heights) < 1, `the bar's height changes with the tool at ${width} px: ${heights.join(', ')}`);
  }
  await resize(size[0]!, size[1]!);
  await w.keyboard.press('m');
  await dragTo(w, await at(0, 0), await at(2, 1));
  await sourceHas(w, '\\begin{tikzpicture}\n  \\draw (0,0) rectangle (2,1);\n\\end{tikzpicture}');
  await typesetNow(w);
  await waitUntil('a page to show', async () => !(await pp(w, (x) => x.free())), 30_000);
  // a node in it: its text drawn, the page without an error badge (it once said "invalid page number: 1")
  await w.getByTestId('picture-tool-node').click();
  const field = w.getByTestId('picture-node-text');
  await w.mouse.click((await at(3, 0.5)).x, (await at(3, 0.5)).y);
  await field.waitFor({ state: 'visible', timeout: 5000 });
  await field.fill('Box');
  await field.press('Enter');
  await sourceHas(w, '{Box};');
  await typesetNow(w);
  await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 30_000 });
  await new Promise((r) => setTimeout(r, 500));
  const badge = await w.locator('.tfv-badge').getAttribute('title', { timeout: 1000 }).catch(() => null);
  assert.equal(badge, null, `the page has an error badge: ${badge}`);
  assert.ok((await w.locator('.tfv-text, .tfv-layer').count()) > 0);
  // in a figure, with a caption and a label
  await w.getByTestId('picture-wrap-figure').check();
  await w.getByTestId('picture-caption').fill('A new box.');
  await w.getByTestId('picture-label').fill('box');
  await w.getByTestId('picture-apply').click();
  await waitUntil('applied', async () => (await paper()).includes('\\label{fig:box}'), 10_000);
  const t = await paper();
  assert.ok(/pictures\.\n\\begin\{figure\}\[htbp\]\n( +)\\centering\n\1\\begin\{tikzpicture\}\n\1  \\draw \(0,0\) rectangle \(2,1\);\n\1  \\node(\[draw\])? at \(3,0\.5\) \{Box\};\n\1\\end\{tikzpicture\}\n\1\\caption\{A new box\.\}\n\1\\label\{fig:box\}\n\\end\{figure\}\n\n\\begin\{tikzpicture\}/.test(t), t);
  assert.equal(await pp(w, (x) => x.fresh()), false);
  // the window now has the picture as the paper has it
  await waitUntil('the paper’s text', async () => t.includes(await pp(w, (x) => x.base())) && (await pp(w, (x) => x.base())).startsWith('\\begin{tikzpicture}'), 30_000).catch(async (e: Error) => {
    throw new Error(`${e.message}: the window's is ${JSON.stringify(await pp(w, (x) => x.base()))}`);
  });
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await paper()) === before, 5000);
  await closeFirst();
  await waitUntil('closed', () => pictures().length === 0, 5000);
});

test('figure: Save as Figure File… writes figures/x.tex and puts \\input in the picture’s place', async () => {
  await cursorAt('-- (2,0)');
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const w = pictures()[0]!;
  await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  const text = await pp(w, (x) => x.text());
  await w.getByTestId('picture-save-figure').click();
  const name = w.getByTestId('picture-figure-name');
  assert.equal(await name.inputValue(), 'triangle');
  await name.fill('x');
  await w.getByTestId('picture-figure-save').click();
  await waitUntil('the window closed', () => pictures().length === 0, 10_000);
  assert.equal(await readFile(path.join(projectDir, 'figures', 'x.tex'), 'utf8'), `${text}\n`);
  const t = await paper();
  assert.ok(t.includes('\\centering\n\\input{figures/x}\n\\caption{A triangle.}'), t);
  assert.ok(!t.includes('-- (2,1) -- cycle'));
  // the paper as it was
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone', async () => (await paper()).includes('-- (2,1) -- cycle'), 5000);
});


/** A drag with the mouse, ⇧ held. */
async function shiftDrag(p: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await p.keyboard.down('Shift');
  try {
    await dragTo(p, from, to);
  } finally {
    await p.keyboard.up('Shift');
  }
}

test('wire: turn a node, an out angle, a \\foreach as a block, a smart guide, a snake, a star', async () => {
  const before = await paper();
  await cursorAt('(s) at');
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const w = pictures()[0]!;
  await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  await typesetHas(w, 'foreach');
  await typesetNow(w);
  const row = (i: number) => w.getByTestId('picture-structure').locator(`li[data-index="${i}"]`);
  await showing(w, [[-0.5, -2.5], [6, 2]]);

  // the node S turned a quarter by its rotation handle, ⇧ held: rotate=90 in its own options
  await row(0).click();
  await waitUntil('its transform handles', async () => (await pp(w, (x) => x.transformHandles())).length === 5, 15_000);
  const knob = (await pp(w, (x) => x.transformHandles())).find((h) => h.role === 'rotate')!.client!;
  const c = (await pp(w, (x) => x.transformCentre()))!;
  let look = await shot(w);
  const r = Math.hypot(knob.x - c.x, knob.y - c.y);
  await shiftDrag(w, knob, { x: c.x - r, y: c.y + 2 });
  await sourceHas(w, '\\node[draw, rotate=90] (s) at (0,0) {S};');
  await typesetNow(w);
  await canvasChanged(w, look);

  // the to-path's out handle dragged straight up from S: out=90, and in as it was drawn
  await row(2).click();
  await waitUntil('its curve handles', async () => (await pp(w, (x) => x.curveHandles())).length === 3, 15_000);
  const out = (await pp(w, (x) => x.curveHandles())).find((h) => h.role === 'out')!;
  look = await shot(w);
  await dragTo(w, out.client!, { x: out.anchor!.x + 1, y: out.anchor!.y - 60 });
  const curved = await sourceHas(w, '\\draw (s) to[out=90, in=');
  assert.match(curved, /\\draw \(s\) to\[out=90, in=\d+\] \(t\);/);
  await typesetNow(w);
  await canvasChanged(w, look);

  // the \foreach (shown only) dragged by one unit to the right: a scope with a shift round it
  await row(3).click();
  await waitUntil('selected', async () => (await pp(w, (x) => x.selected())) === 3, 5000);
  const [dot, right] = await showing(w, [[1, -1], [2, -1]]);
  look = await shot(w);
  await dragTo(w, dot!, right!);
  await sourceHas(w, '\\begin{scope}[shift={(1,0)}]\n    \\foreach \\i in {1,2,3} \\fill (\\i,-1) circle (2pt);\n  \\end{scope}');
  await typesetNow(w);
  await canvasChanged(w, look);

  // a smart guide: the line's start dragged near T's level (1.3, off the 0.25 grid) lines up with it
  const rows = await pp(w, (x) => x.rows());
  const line = rows.findIndex((x) => x.label.startsWith('Line'));
  await row(line).click();
  await waitUntil('its handles', async () => (await pp(w, (x) => x.handles())).length === 2, 15_000);
  // the grid alone would put it at (1.5,1.25); the guide to T's centre makes it 1.3
  const [near] = await showing(w, [[1.52, 1.31]]);
  const start = (await pp(w, (x) => x.handles()))[0]!.client!;
  await dragTo(w, start, near!);
  await sourceHas(w, '\\draw (1.5,1.3) -- (2,-2);');
  await typesetNow(w);

  // a snake: the Decoration section; its library on Apply
  look = await shot(w);
  await w.getByTestId('picture-decoration').selectOption('snake');
  await sourceHas(w, '\\draw[decorate, decoration=snake] (1.5,1.3) -- (2,-2);');
  await typesetNow(w);
  await canvasChanged(w, look);
  assert.ok((await pp(w, (x) => x.libraries())).includes('decorations.pathmorphing'));

  // a point of `plot coordinates` dragged down a unit
  const plotRow = (await pp(w, (x) => x.rows())).findIndex((x) => x.label.startsWith('Plot of 3 points'));
  await row(plotRow).click();
  await waitUntil('its points', async () => (await pp(w, (x) => x.handles())).filter((h) => h.draggable).length === 3, 15_000);
  const [, down] = await showing(w, [[1, -2.5], [1, -3.5]]);
  const mid = (await pp(w, (x) => x.handles())).filter((h) => h.draggable)[1]!.client!;
  look = await shot(w);
  await dragTo(w, mid, down!);
  await sourceHas(w, '\\draw plot coordinates {(0,-3) (1,-3.5) (2,-3)};');
  await typesetNow(w);
  await canvasChanged(w, look);

  // the \foreach's copies, each outlined
  const loop = (await pp(w, (x) => x.rows())).findIndex((x) => x.label.startsWith('Loop'));
  await row(loop).click();
  await waitUntil('its copies', async () => (await pp(w, (x) => x.copies())).length === 3, 15_000);
  assert.deepEqual(await pp(w, (x) => x.copies()), ['\\i=1', '\\i=2', '\\i=3']);
  // the Inspector's words fit the Repeat fields above them (it once said "will not change it by hand")
  const note = await w.getByTestId('picture-inspector-note').textContent();
  assert.match(note ?? '', /list, range, step or copies/);
  assert.doesNotMatch(note ?? '', /will not change it/);

  // a matrix: a cell's text edited in place, then a row inserted below the chosen cell's
  const mrow = (await pp(w, (x) => x.rows())).findIndex((x) => x.label.startsWith('Matrix m'));
  await row(mrow).click();
  await waitUntil('its cells', async () => (await pp(w, (x) => x.cells())).length === 4, 15_000);
  const d = (await pp(w, (x) => x.cells())).find((x) => x.row === 2 && x.column === 2)!;
  assert.equal(d.text, 'd');
  look = await shot(w);
  await w.mouse.dblclick(d.client!.x, d.client!.y);
  await w.getByTestId('picture-node-text').fill('D');
  await w.getByTestId('picture-node-text').press('Enter');
  await sourceHas(w, '\\node {c}; & \\node {D}; \\\\};');
  await typesetNow(w);
  await canvasChanged(w, look);
  const a1 = (await pp(w, (x) => x.cells())).find((x) => x.row === 1 && x.column === 1)!;
  await w.mouse.click(a1.client!.x, a1.client!.y);
  await waitUntil('the chosen cell', async () => (await w.getByTestId('picture-matrix-cell').textContent()) === 'row 1, column 1', 5000);
  look = await shot(w);
  await w.getByTestId('picture-matrix-row-below').click();
  const grown = await sourceHas(w, '\\matrix (m) at (5,-2) {\\node {a}; & \\node {b}; \\\\ ');
  assert.equal(/\\matrix[^\n]*/.exec(grown)![0].split('\\\\').length - 1, 3);
  await typesetNow(w);
  // TeX made three rows (an empty row has no height to see: its cells are placed when the run agrees with the text)
  await waitUntil('three rows typeset', async () => JSON.stringify(await pp(w, (x) => x.matrix())) === JSON.stringify({ rows: 3, columns: 2, why: null }), 15_000);

  // a star (S), dragged from its centre to its top point
  await w.getByTestId('picture-canvas').focus();
  await w.keyboard.press('s');
  assert.equal(await pp(w, (x) => x.tool()), 'star');
  // (its top may line up with another item's edge: the guides go before the grid, so its radius is not checked)
  const [centre, top] = await showing(w, [[7, 0], [7, 0.75]]);
  look = await shot(w);
  await dragTo(w, centre!, top!);
  const starred = await sourceHas(w, '\\draw (7,0.');
  assert.match(starred, /\\draw \(7,0\.\d+\)( -- \([-\d.]+,[-\d.]+\)){9} -- cycle;/);
  await typesetNow(w);
  await canvasChanged(w, look);
  assert.equal((await pp(w, (x) => x.rows())).at(-1)!.status, 'editable');

  // Apply: the picture and \usetikzlibrary{decorations.pathmorphing}; one Undo takes both back
  const text = await pp(w, (x) => x.text());
  await windowKey('s', ['meta']);
  await waitUntil('applied', async () => (await paper()).includes(text), 10_000);
  assert.match(await paper(), /\\usetikzlibrary\{[^}]*decorations\.pathmorphing[^}]*\}/);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await paper()) === before, 5000);
  await closeFirst();
  await waitUntil('closed', () => pictures().length === 0, 5000);
});

/** Picture windows left open by a step that failed, closed without asking (each step after starts with none). */
async function noPictures(): Promise<void> {
  if (pictures().length === 0) return;
  await a.app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.getTitle().startsWith('Picture:')) w.destroy();
  });
  await waitUntil('no picture windows', () => pictures().length === 0, 5000);
}

test('inline: Edit Picture opens a \\tikz in a line; a node drawn goes in its braces; Apply keeps it inline, one Undo', async () => {
  await noPictures();
  const before = await paper();
  await cursorAt('\\fill (0,0) circle', 'A dot');
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const w = pictures()[0]!;
  await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  assert.equal(await pp(w, (x) => x.text()), '\\tikz \\fill (0,0) circle (2pt);');
  await typesetNow(w);
  // a node, typed in place, to the right of the dot
  await w.getByTestId('picture-tool-node').click();
  const field = w.getByTestId('picture-node-text');
  const [place] = await showing(w, [[1, 0]]);
  const look = await shot(w);
  await w.mouse.click(place!.x, place!.y);
  await field.waitFor({ state: 'visible', timeout: 5000 });
  await field.fill('N');
  await field.press('Enter');
  // the `;` form put in braces (the space after \tikz kept)
  const text = await sourceHas(w, '{\\fill (0,0) circle (2pt); \\node');
  assert.match(text, /^\\tikz ?\{\\fill \(0,0\) circle \(2pt\); \\node(\[draw\])? at \(1,0\) \{N\};\}$/);
  await typesetNow(w);
  await canvasChanged(w, look);
  // Apply: still in its line
  await windowKey('s', ['meta']);
  await waitUntil('applied', async () => (await paper()).includes(`A dot ${text} in a line.`), 10_000);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await paper()) === before, 5000);
  await closeFirst();
  await waitUntil('closed', () => pictures().length === 0, 5000);
});

test('slides: a picture in a beamer frame; slide 2 shows its node; an item set to <2->; Apply', async () => {
  await noPictures();
  // the slides' document in the editor: the window typesets it
  if (!(await a.page.locator('[data-testid="file-entry"][data-path="slides.tex"]').isVisible())) await a.clickMenu('show-files');
  await a.page.locator('[data-testid="file-entry"][data-path="slides.tex"]').click();
  await waitUntil('slides.tex in the editor', async () => (await ed(a.page, (e) => e.file()).catch(() => null)) === 'slides.tex', 30_000);
  // the window typesets it (a document of its own), to the end
  const status = (name: string): Promise<string | null> => a.page.getByTestId(name).first().getAttribute(name === 'status-engine' ? 'data-document' : 'data-phase');
  await waitUntil('slides.tex the document', async () => (await status('status-engine')) === 'slides.tex', 30_000);
  await waitUntil('slides.tex typeset', async () => (await status('status-phase')) === 'settled', 90_000);
  const before = await paper();
  await cursorAt('rectangle (4,2)');
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const w = pictures()[0]!;
  const row = (i: number) => w.getByTestId('picture-structure').locator(`li[data-index="${i}"]`);
  try {
    await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  } catch (e) {
    throw new Error(`${(e as Error).message}\n--- the status: ${await w.getByTestId('picture-status').textContent()}; the notice: ${await w.getByTestId('picture-notice-text').textContent()}\n--- the candidate: ${JSON.stringify(await pp(w, (x) => x.pending()))}`);
  }
  await typesetNow(w);
  // slide 1 of 2 (the count learnt after the first result): the node is not on it, faint, no handles
  await waitUntil('slide 1 of 2', async () => JSON.stringify(await pp(w, (x) => x.slides())) === JSON.stringify({ slide: 1, count: 2, asked: null }), 30_000);
  assert.equal(await w.getByTestId('picture-slides').isVisible(), true);
  assert.deepEqual((await pp(w, (x) => x.offSlide())), [false, true, false]);
  assert.equal(await row(1).locator('[data-testid="picture-slide-note"]').textContent(), 'slide 2');
  await row(1).click();
  await waitUntil('selected', async () => (await pp(w, (x) => x.selected())) === 1, 5000);
  assert.equal((await pp(w, (x) => x.handles())).length, 0);
  assert.match((await w.getByTestId('picture-slide-words').textContent()) ?? '', /^Not on slide 1: on slide 2$/);

  // slide 2: the node appears, with its handles
  let look = await shot(w);
  await w.getByTestId('picture-slide').selectOption('2');
  await waitUntil('slide 2', async () => (await pp(w, (x) => x.slides()))?.slide === 2, 30_000);
  await canvasChanged(w, look);
  assert.deepEqual((await pp(w, (x) => x.offSlide())), [false, false, false]);
  await waitUntil('its handles', async () => (await pp(w, (x) => x.handles())).length > 0, 10_000);

  // the dot from slide 2 on: its specification in the Inspector
  await row(2).click();
  await waitUntil('selected', async () => (await pp(w, (x) => x.selected())) === 2, 5000);
  const spec = w.getByTestId('picture-overlay-spec');
  assert.equal(await spec.inputValue(), '');
  await spec.fill('2-');
  await spec.press('Enter');
  const text = await sourceHas(w, '\\fill<2->[blue] (0.5,0.5) circle (0.2);');
  await typesetNow(w);
  // still on slide 2; on slide 1 it is gone (faint)
  assert.equal((await pp(w, (x) => x.slides()))?.slide, 2);
  look = await shot(w);
  await w.getByTestId('picture-slide-prev').click();
  await waitUntil('slide 1', async () => (await pp(w, (x) => x.slides()))?.slide === 1, 30_000);
  await canvasChanged(w, look);
  await waitUntil('the dot faint', async () => JSON.stringify((await pp(w, (x) => x.offSlide()))) === JSON.stringify([false, true, true]), 10_000);

  // Apply: the paper has it; one Undo takes it back
  await windowKey('s', ['meta']);
  await waitUntil('applied', async () => (await paper()).includes('\\fill<2->[blue] (0.5,0.5) circle (0.2);'), 10_000);
  assert.equal(await pp(w, (x) => x.base()), text);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await paper()) === before, 5000);
  await closeFirst();
  await waitUntil('closed', () => pictures().length === 0, 5000);
});

/** The application menu's item, its enabled and checked state (null: not in the menu shown). */
const appItem = (id: string): Promise<{ enabled: boolean; checked: boolean } | null> =>
  a.app.evaluate(({ Menu }, i) => {
    const it = Menu.getApplicationMenu()?.getMenuItemById(i);
    return it ? { enabled: it.enabled, checked: it.checked } : null;
  }, id);

/** The picture window's focus come or gone, as the system tells it (hidden windows get none). */
const pictureFocus = (on: boolean): Promise<void> =>
  a.app.evaluate(({ BrowserWindow }, f) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith('Picture:'))!;
    w.emit(f ? 'focus' : 'blur');
  }, on);

test('styles: its own menu, a document colour first, a named style on and off, Make Style, a preamble style and a new colour applied', async () => {
  await noPictures();
  if (!(await a.page.locator('[data-testid="file-entry"][data-path="styles.tex"]').isVisible())) await a.clickMenu('show-files');
  await a.page.locator('[data-testid="file-entry"][data-path="styles.tex"]').click();
  await waitUntil('styles.tex in the editor', async () => (await ed(a.page, (e) => e.file()).catch(() => null)) === 'styles.tex', 30_000);
  const status = (name: string): Promise<string | null> => a.page.getByTestId(name).first().getAttribute(name === 'status-engine' ? 'data-document' : 'data-phase');
  await waitUntil('styles.tex the document', async () => (await status('status-engine')) === 'styles.tex', 30_000);
  await waitUntil('styles.tex typeset', async () => (await status('status-phase')) === 'settled', 90_000);
  const before = await paper();
  await cursorAt('(2,0)');
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const w = pictures()[0]!;
  const row = (i: number) => w.getByTestId('picture-structure').locator(`li[data-index="${i}"]`);
  await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  await typesetNow(w);

  // its own menu while it has the focus: File, Edit, Object, View; the project windows' items gone
  assert.notEqual(await appItem('cmd:edit.picture'), null);
  await pictureFocus(true);
  await waitUntil('the window’s menu', async () => (await appItem('picture:make-style')) !== null, 5000);
  assert.equal(await appItem('cmd:edit.picture'), null);
  assert.equal((await appItem('picture:group'))?.enabled, false);
  assert.equal((await appItem('picture:snap-grid'))?.checked, true);

  // a document colour offered first: the paper's ink before xcolor's, in the chooser's swatches and its list
  await row(0).click();
  await waitUntil('selected', async () => (await pp(w, (x) => x.selected())) === 0, 5000);
  const stroke = w.locator('[data-testid="picture-style"] [data-field="color"]');
  assert.equal(await stroke.locator('.tp-sw.own').first().getAttribute('data-value'), 'ink');
  assert.equal(await stroke.locator('datalist option').first().getAttribute('value'), 'ink');
  const palette = await w.evaluate(() => (window as unknown as { texforgePicture: { palette(): Array<{ name: string; source: string }> } }).texforgePicture.palette());
  assert.deepEqual(palette[0], { name: 'ink', source: 'preamble', cannotDraw: false });

  // a named style on: the source, the canvas; the keys it covers offered and dropped; off again
  let look = await shot(w);
  await w.getByTestId('picture-style-warm').check();
  await sourceHas(w, '\\draw[warm, thick] (0,0)');
  await typesetNow(w);
  await canvasChanged(w, look);
  await w.getByTestId('picture-style-offer').waitFor({ state: 'visible', timeout: 5000 });
  assert.match((await w.getByTestId('picture-style-offer').textContent()) ?? '', /thick/);
  await w.getByTestId('picture-style-drop').click();
  await sourceHas(w, '\\draw[warm] (0,0)');
  look = await shot(w);
  await typesetNow(w);
  await w.getByTestId('picture-style-warm').uncheck();
  await sourceHas(w, '\\draw (0,0) -- (2,0)');
  await typesetNow(w);
  await canvasChanged(w, look);

  // an Object item from the window's menu: Group the two paths; its key too; Undo from the menu and by key
  await row(2).click({ modifiers: ['Shift'] });
  await waitUntil('two selected', async () => (await pp(w, (x) => x.chosen())).length === 2, 5000);
  await waitUntil('Group enabled', async () => (await appItem('picture:group'))?.enabled === true, 5000);
  await a.clickMenu('picture:group', 'Picture:');
  await sourceHas(w, '\\begin{scope}');
  await a.clickMenu('picture:undo', 'Picture:');
  await waitUntil('undone', async () => !(await pp(w, (x) => x.text())).includes('\\begin{scope}'), 5000);
  await row(0).click();
  await row(2).click({ modifiers: ['Shift'] });
  await windowKey('g', ['meta']);
  await sourceHas(w, '\\begin{scope}');
  await windowKey('z', ['meta']);
  await waitUntil('undone by key', async () => !(await pp(w, (x) => x.text())).includes('\\begin{scope}'), 5000);

  // Make Style from Selection… (the Object menu): a name checked as typed, the keys ticked, in the picture
  await pp(w, (x, y: number[]) => x.type(y[0]!, y[1]!, '\\draw[dashed, blue] (0,0)'), await pp(w, (x) => [x.text().indexOf('\\draw (0,0)'), x.text().indexOf('\\draw (0,0)') + '\\draw (0,0)'.length]));
  await row(0).click();
  await waitUntil('selected', async () => (await pp(w, (x) => x.selected())) === 0, 5000);
  await waitUntil('Make Style enabled', async () => (await appItem('picture:make-style'))?.enabled === true, 5000);
  await a.clickMenu('picture:make-style', 'Picture:');
  await w.getByTestId('picture-make-panel').waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await w.getByTestId('picture-make-name').inputValue(), 'line');
  assert.deepEqual(await w.getByTestId('picture-make-key').evaluateAll((els) => els.map((e) => [e.getAttribute('data-key'), (e as HTMLInputElement).checked])), [['dashed', true], ['blue', true]]);
  await w.getByTestId('picture-make-name').fill('box');
  assert.match((await w.getByTestId('picture-make-problem').textContent()) ?? '', /already/);
  assert.equal(await w.getByTestId('picture-make-ok').isDisabled(), true);
  await w.getByTestId('picture-make-name').fill('rule');
  assert.equal(await w.getByTestId('picture-make-ok').isDisabled(), false);
  await w.getByTestId('picture-make-ok').click();
  await sourceHas(w, 'rule/.style={dashed, blue}');
  await sourceHas(w, '\\draw[rule] (0,0)');
  await typesetNow(w);

  // a preamble style edited (box's fill) and a new colour picked for the line: typeset before Apply
  await row(1).click();
  await waitUntil('the node selected', async () => (await pp(w, (x) => x.selected())) === 1, 5000);
  await w.getByTestId('picture-style-edit-box').click();
  const editor = w.getByTestId('picture-style-editor');
  await editor.waitFor({ state: 'visible', timeout: 5000 });
  look = await shot(w);
  // a colour typed: any xcolor colour, in the chooser's field
  await editor.getByTestId('picture-colour-fill').click();
  await editor.getByTestId('picture-colour-fill-text').fill('yellow');
  await editor.getByTestId('picture-colour-fill-text').press('Enter');
  await waitUntil('held for Apply', async () => JSON.stringify(await pp(w, (x) => x.work())) === JSON.stringify({ styles: [{ kind: 'set', name: 'box', field: 'fill', value: 'yellow' }], colours: [] }), 5000);
  assert.equal(await w.getByTestId('picture-pending').isVisible(), true);
  await canvasChanged(w, look);
  await row(0).click();
  await waitUntil('the line selected', async () => (await pp(w, (x) => x.selected())) === 0, 5000);
  const line = w.locator('[data-testid="picture-style"] [data-field="color"]');
  // the chooser offers the document's own colours first; Other Colour… is the system's panel (not
  // opened here: its input is given the colour, as the panel would)
  await line.getByTestId('picture-colour-color').click();
  const linePop = line.getByTestId('picture-colour-color-pop');
  await linePop.waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await linePop.locator('.tp-sw.own[data-value="ink"]').count(), 1, 'the document’s ink among its own colours');
  assert.equal(await linePop.getByTestId('picture-colour-color-other').isVisible(), true);
  await linePop.getByTestId('picture-colour-color-pick').evaluate((el) => {
    (el as HTMLInputElement).value = '#2e8b57';
    el.dispatchEvent(new Event('change'));
  });
  await waitUntil('the new colour set', async () => /\\draw\[rule, colour\d+\] \(0,0\)/.test(await pp(w, (x) => x.text())), 10_000);
  const sea = /\\draw\[rule, (colour\d+)\] \(0,0\)/.exec(await pp(w, (x) => x.text()))![1]!;
  await typesetNow(w);
  assert.equal(await w.getByTestId('picture-error').textContent(), '');
  const text = await pp(w, (x) => x.text());

  // Apply: the picture and the preamble in one step; one Undo in the main window takes both back
  await windowKey('s', ['meta']);
  await waitUntil('applied', async () => (await paper()).includes(`\\draw[rule, ${sea}] (0,0)`), 10_000);
  const after = await paper();
  assert.ok(after.includes('\\tikzset{box/.style={draw=ink, fill=yellow}}'), after);
  assert.ok(after.includes(`\\definecolor{${sea}}{HTML}{2E8B57}`), after);
  await waitUntil('nothing pending', async () => !(await w.getByTestId('picture-pending').isVisible()), 10_000);
  assert.equal(await pp(w, (x) => x.base()), text);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await paper()) === before, 5000);

  // the focus gone: the project windows' menu again
  await pictureFocus(false);
  await waitUntil('the project windows’ menu', async () => (await appItem('cmd:edit.picture')) !== null, 5000);
  assert.equal(await appItem('picture:make-style'), null);
  await a.answer('picture-close', 1);
  await closeFirst();
  await waitUntil('closed', () => pictures().length === 0, 5000);
});
