/**
 * The picture editor from the main window (docs/22 §8 "Context menus, gutter mark and beamer
 * lines, as built"; editor picture-link.ts and context-menu.ts, renderer/picture-links.ts,
 * main/editor-menu.ts and picture-window.ts, core conductor/frame-lines.ts): hidden windows,
 * scratch user data, made-up papers. Main's menus answered by the seam (headless).
 *
 *   editor    a right click in a picture: Edit Picture first in main's menu, then Cut, Copy and
 *             Paste; chosen, the picture's window; on plain text no menu of ours
 *   mark      the gutter mark beside the picture while its window is open: pending (amber) after
 *             an edit in the window, not (blue) after Apply, in the light and the dark theme; a
 *             click on it brings the window forward; it follows an edit; gone when the window closes
 *   preview   a right click on a picture in the preview (a node's text): Edit Picture; chosen, the
 *             picture's window; on text outside pictures nothing
 *   beamer    a paper of slides with an error in a frame and one in a fragile frame: each marked at
 *             its line in the editor (not \end{frame}); a right click on a slide offers the frame's
 *             picture, and its window shows the error at its line in the picture
 *
 * While the TikZ editor is held back (src/shared/features.ts) only beamer's errors at their lines
 * are checked, and that a right click on a slide shows no menu; the rest skips.
 *
 *   MPTIKZ_DIR=… npm run e2e:picture-main -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Locator, Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';
import { TIKZ_EDITOR } from '../../src/shared/features.ts';

/** The picture window's ways in wait for the TikZ editor (src/shared/features.ts). */
const withEditor = { skip: TIKZ_EDITOR ? false : 'the TikZ editor is off (src/shared/features.ts)' };

let tmp = '';
let a: App;

const PAPER = String.raw`\documentclass{article}
\usepackage{tikz}
\begin{document}
A paper with two pictures.

\begin{tikzpicture}
  \draw (0,0) rectangle (3,1);
  \node[draw] (a) at (1.5,0.5) {Start};
\end{tikzpicture}

Between the pictures.

\begin{tikzpicture}
  \fill (0,0) circle (3pt);
\end{tikzpicture}
\end{document}
`;

/** Slides with an error in a frame (line 8) and in a fragile frame (line 13). */
const SLIDES = String.raw`\documentclass{beamer}
\usepackage{tikz}
\begin{document}
\begin{frame}{Plain frame}
  \begin{tikzpicture}
    \draw (0,0) rectangle (4,2);
    \node[draw] at (2,1) {Inside};
    \draw (0,0) -- \oops (1,1);
  \end{tikzpicture}
\end{frame}
\begin{frame}[fragile]{Fragile frame}
  \begin{tikzpicture}
    \draw (0,0) -- \oopsf (1,1);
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
  type(from: number, to: number, insert: string): void;
}
const pp = <T>(p: Page, fn: (x: Probe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.evaluate(new Function('x', `return (${fn.toString()})(window.texforgePicture, x);`) as (x: unknown) => T, arg) as Promise<T>;

interface MenuRequest {
  kind: string;
  key: string;
  items: string[];
}

const pictures = (): Page[] => a.app.windows().filter((w) => !w.isClosed() && w.url().endsWith('/picture.html'));
const counts = (): Promise<{ windows: number; sessions: number; forwarded: number }> =>
  a.app.evaluate(() => {
    const g = (globalThis as unknown as { texforgePictures: { windows(): number; sessions(): number; forwarded(): number } }).texforgePictures;
    return { windows: g.windows(), sessions: g.sessions(), forwarded: g.forwarded() };
  });
const menus = (): Promise<MenuRequest[]> => a.app.evaluate(() => (globalThis as unknown as { __menus: MenuRequest[] }).__menus);
const pick = (label: string | null): Promise<void> =>
  a.app.evaluate((_e, l) => {
    (globalThis as unknown as { __pick: string | null }).__pick = l;
  }, label);
const marks = (): Locator => a.page.locator('.cm-tf-picture-gutter [data-picture-mark]');

/** A right click in the main editor on `needle` (its first occurrence), `offset` characters in. */
async function rightClick(needle: string, offset: number): Promise<void> {
  const t = await ed(a.page, (e) => e.text());
  const at = t.indexOf(needle);
  assert.ok(at >= 0, `${needle} is in the text`);
  const c = await ed(a.page, (e, x: number) => e.coords(x), at + offset);
  assert.ok(c, `${needle} is on screen`);
  await a.page.mouse.click(c.x, c.y, { button: 'right' });
}

/** A right click in the preview on the text layer's line holding `words`, on page `index`. */
async function rightClickPreview(words: string, index: number): Promise<void> {
  const span = a.page.locator(`.tfv-page[data-index="${index}"] .tfv-text span`, { hasText: words }).first();
  await waitUntil(`“${words}” in the preview`, async () => (await span.count()) > 0, 60_000);
  await span.scrollIntoViewIfNeeded();
  const r = (await span.boundingBox())!;
  await a.page.mouse.click(r.x + Math.min(r.width / 2, 12), r.y + r.height / 2, { button: 'right' });
}

/** Every picture window closed, as by its close button (nothing pending in them). */
async function closePictures(): Promise<void> {
  await a.app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.getTitle().startsWith('Picture:')) w.close();
  });
  await waitUntil('no picture windows', async () => pictures().length === 0 && (await counts()).windows === 0, 10_000);
}

const status = (name: string): Promise<string | null> => a.page.getByTestId(name).first().getAttribute(name === 'status-engine' ? 'data-document' : 'data-phase');

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-picture-main-')));
  const project = path.join(tmp, 'paper');
  await mkdir(project);
  await writeFile(path.join(project, 'main.tex'), PAPER);
  await writeFile(path.join(project, 'slides.tex'), SLIDES);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', spellcheck: false } }, warmFormats: true });
  await a.app.evaluate(() => {
    const g = globalThis as unknown as { __menus: MenuRequest[]; __pick: string | null; texforgeEditorMenuSeam: (r: MenuRequest) => string | null };
    g.__menus = [];
    g.__pick = null;
    g.texforgeEditorMenuSeam = (r) => {
      g.__menus.push(r);
      return g.__pick;
    };
  });
  await a.path('open-folder', project);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await ed(a.page, (e) => e.file())) === 'main.tex', 60_000);
  await waitUntil('main.tex typeset', async () => (await status('status-phase')) === 'settled', 90_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

let first: Page;

test('editor: a right click in a picture offers Edit Picture first; chosen, the picture’s window', withEditor, async () => {
  // plain text: no menu of ours
  await rightClick('A paper with', 3);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await menus()).length, 0);
  await a.page.keyboard.press('Escape');

  // closed without a choice: nothing
  await rightClick('rectangle (3,1)', 2);
  await waitUntil('the menu', async () => (await menus()).length === 1, 5000);
  assert.deepEqual((await menus())[0], { kind: 'picture', key: '', items: ['Edit Picture', 'Cut', 'Copy', 'Paste'] });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(pictures().length, 0);

  await ed(a.page, (e) => e.select(0));
  await pick('Edit Picture');
  await rightClick('rectangle (3,1)', 2);
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  first = pictures()[0]!;
  await first.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  assert.equal(await first.title(), 'Picture: line 6 — main.tex');
  // the cursor was put where the click was
  const t = await ed(a.page, (e) => e.text());
  assert.equal(await ed(a.page, (e) => e.cursor()), t.indexOf('rectangle (3,1)') + 2);
});

test('mark: beside the picture while its window is open; pending after an edit there, not after Apply; a click brings the window forward; gone on Close', withEditor, async () => {
  // one on each of the picture's four lines (6 to 9), the window's link's, not pending
  await waitUntil('the marks', async () => (await marks().count()) === 4, 10_000);
  const shown = await marks().evaluateAll((els) => els.map((e) => [(e as HTMLElement).dataset.pictureMark, (e as HTMLElement).dataset.pending]));
  assert.ok(shown.every(([id, p]) => id === shown[0]![0] && p === 'false'), JSON.stringify(shown));
  // drawn: a bar, with its title
  assert.match((await marks().first().getAttribute('title')) ?? '', /^This picture is open in a picture window\. Click to bring the window forward\.$/);
  assert.ok(((await marks().first().boundingBox())?.width ?? 0) > 0);

  // an edit in the window: pending
  const text = await pp(first, (x) => x.text());
  const at = text.indexOf('(3,1)');
  await pp(first, (x, y: number) => x.type(y, y + 5, '(3,2)'), at);
  await waitUntil('pending', async () => (await marks().first().getAttribute('data-pending')) === 'true', 10_000);
  assert.match((await marks().first().getAttribute('title')) ?? '', /with changes not applied yet/);
  assert.ok((await marks().first().getAttribute('class'))?.includes('cm-tf-picture-mark-pending'));
  // amber, in the light and the dark theme
  const bar = (): Promise<string> => marks().first().evaluate((el) => getComputedStyle(el, '::before').backgroundColor);
  assert.equal(await bar(), 'rgb(217, 119, 6)');
  await a.clickMenu('theme-dark');
  await waitUntil('the dark amber', async () => (await bar()) === 'rgb(245, 165, 36)', 3000);
  await a.clickMenu('theme-light');
  await waitUntil('the light amber', async () => (await bar()) === 'rgb(217, 119, 6)', 3000);

  // a click on the mark: the window forward (counted headless: a hidden window is not shown)
  const before = (await counts()).forwarded;
  await marks().nth(1).click();
  await waitUntil('brought forward', async () => (await counts()).forwarded === before + 1, 5000);

  // Apply: the paper has it; not pending
  await first.getByTestId('picture-apply').click();
  await waitUntil('applied', async () => (await ed(a.page, (e) => e.text())).includes('rectangle (3,2)'), 10_000);
  await waitUntil('not pending', async () => (await marks().first().getAttribute('data-pending')) === 'false', 10_000);
  assert.equal(await marks().count(), 4);
  // blue, in the light and the dark theme
  assert.equal(await bar(), 'rgb(47, 111, 222)');
  await a.clickMenu('theme-dark');
  await waitUntil('the dark blue', async () => (await bar()) === 'rgb(110, 160, 255)', 3000);
  await a.clickMenu('theme-light');
  await waitUntil('the light blue', async () => (await bar()) === 'rgb(47, 111, 222)', 3000);

  // the mark follows an edit above the picture
  await ed(a.page, (e) => e.select(0));
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.insertText('One more line.\n');
  await waitUntil('moved with the text', async () => {
    const top = await marks().first().boundingBox();
    const c = await ed(a.page, (e) => e.coords(e.text().indexOf('\\begin{tikzpicture}')));
    return !!top && !!c && Math.abs(top.y + top.height / 2 - c.y) < 8;
  }, 5000);

  // closed: gone
  await closePictures();
  await waitUntil('no marks', async () => (await marks().count()) === 0, 5000);
  // the paper as it was, for what follows
  await ed(a.page, (e) => e.select(0, 'One more line.\n'.length));
  await a.page.keyboard.press('Backspace');
});

test('preview: a right click on a picture offers Edit Picture; chosen, the picture’s window; on other text nothing', withEditor, async () => {
  await waitUntil('main.tex typeset', async () => (await status('status-phase')) === 'settled', 90_000);
  const n = (await menus()).length;
  // text outside the pictures: no menu
  await pick(null);
  await rightClickPreview('Between the pictures', 0);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal((await menus()).length, n);

  // a node's text in the first picture
  await rightClickPreview('Start', 0);
  await waitUntil('the menu', async () => (await menus()).length === n + 1, 5000);
  assert.deepEqual((await menus())[n], { kind: 'preview', key: '', items: ['Edit Picture'] });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(pictures().length, 0);

  await pick('Edit Picture');
  await rightClickPreview('Start', 0);
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const w = pictures()[0]!;
  await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  assert.equal(await w.title(), 'Picture: line 6 — main.tex');
  assert.match(await pp(w, (x) => x.text()), /^\\begin\{tikzpicture\}\n {2}\\draw \(0,0\) rectangle \(3,2\);/);
  await closePictures();
});

test('beamer: errors at their line in a frame and a fragile frame; a right click on a slide opens the frame’s picture, its error at its line', async () => {
  if (!(await a.page.locator('[data-testid="file-entry"][data-path="slides.tex"]').isVisible())) await a.clickMenu('show-files');
  await a.page.locator('[data-testid="file-entry"][data-path="slides.tex"]').click();
  await waitUntil('slides.tex in the editor', async () => (await ed(a.page, (e) => e.file()).catch(() => null)) === 'slides.tex', 30_000);
  await waitUntil('slides.tex the document', async () => (await status('status-engine')) === 'slides.tex', 30_000);
  await waitUntil('slides.tex typeset', async () => ['settled', 'failed'].includes((await status('status-phase')) ?? ''), 90_000);
  // the errors at their lines: not at \end{frame} (10, 15) nor in main.vrb
  await waitUntil('the errors marked', async () => {
    const m = await ed(a.page, (e) => e.marked());
    return m.some((x) => x.line === 8 && x.severity === 'error') && m.some((x) => x.line === 13 && x.severity === 'error');
  }, 30_000);
  const marked = await ed(a.page, (e) => e.marked());
  assert.deepEqual([...new Set(marked.filter((x) => x.severity === 'error').map((x) => x.line))].sort((x, y) => x - y), [8, 13], JSON.stringify(marked));
  await waitUntil('in Problems at their lines', async () => (await a.page.locator('[data-testid="problem"][data-line="8"]').count()) > 0 && (await a.page.locator('[data-testid="problem"][data-line="13"]').count()) > 0, 10_000);

  // the plain frame's slide: every record has its \end{frame} line; the frame's one picture
  const n = (await menus()).length;
  if (!TIKZ_EDITOR) {
    // held back: no menu on the slide, and no window
    await pick('Edit Picture');
    await rightClickPreview('Plain frame', 0);
    await new Promise((r) => setTimeout(r, 600));
    assert.equal((await menus()).length, n, 'no menu on a slide');
    assert.equal(pictures().length + (await counts()).windows, 0, 'no picture window');
    await pick(null);
    return;
  }
  await pick('Edit Picture');
  await rightClickPreview('Plain frame', 0);
  await waitUntil('the menu', async () => (await menus()).length === n + 1, 10_000);
  assert.deepEqual((await menus())[n], { kind: 'preview', key: '', items: ['Edit Picture'] });
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  let w = pictures()[0]!;
  assert.equal(await w.title(), 'Picture: line 5 — slides.tex');
  // the error at its line of the picture (the frame's end in TeX's report)
  await waitUntil('the error at line 4', async () => /^Line 4: Undefined control sequence/.test((await w.getByTestId('picture-error').textContent()) ?? ''), 90_000);
  await closePictures();

  // the fragile frame's slide: its records are main.vrb's; the page's slides.tex lines hold its \end{frame}
  await rightClickPreview('Fragile frame', 1);
  await waitUntil('the menu', async () => (await menus()).length === n + 2, 10_000);
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  w = pictures()[0]!;
  assert.equal(await w.title(), 'Picture: line 12 — slides.tex');
  await waitUntil('the error at line 2', async () => /^Line 2: Undefined control sequence/.test((await w.getByTestId('picture-error').textContent()) ?? ''), 90_000);
  await closePictures();
});
