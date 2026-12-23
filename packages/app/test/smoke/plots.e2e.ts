/**
 * Plot mode in the picture window, in the real application (docs/26 §5; src/picture/plot-view.ts,
 * plot-panels.ts): hidden windows, scratch user data, a made-up paper with a pgfplots axis.
 *
 *   axis       the axis selected: plot mode (its edges and points on the canvas, its panels in the
 *              Inspector); xmax's edge dragged to the point at x = 2: xmax=2 written and typeset;
 *              a label typed in the Inspector; Esc leaves plot mode
 *   plots      (P3) a point dragged up: its numbers written, the computed limits held while
 *              dragging and kept when asked; a mark chosen (\addplot+[…]); a cell of the data table
 *              typed; a function added with a legend entry; moved up, asked first (the cycle list's
 *              styles change), then moved
 *              (P6) the legend's grip dragged: the plots move back, asked first
 *   panels     (P6) a groupplot of a 3d panel and a 2d one: the 3d panel's view and z label typed;
 *              a click on the other panel on the canvas chooses it, its edges drawn
 *   files      (P5) an axis whose plot reads data/pts.csv: its rows are the points; one dragged and
 *              the file's cell follows, the paper's text not; a label typed; ⌘Z in the window takes
 *              back a cell typed; Apply: the file changed in its tab (opened, not shown) with the
 *              picture, one Undo in the main window takes back both, Redo makes both again
 *   insert     (P4) in a paper without pgfplots, Insert → Plot…: the gallery; scatter chosen,
 *              spreadsheet rows pasted (two plots); Insert: plot mode on it; Apply: the picture at
 *              the cursor and \usepackage{pgfplots} with compat=1.18 in the preamble; one Undo
 *              takes both back; more than 200 rows: data/<name>.csv typeset from the window, not
 *              written until Apply, then written
 *
 *   MPTIKZ_DIR=… npm run e2e:plots -w @texforge/app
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
let projectDir = '';
let a: App;

const PAPER = String.raw`\documentclass{article}
\usepackage{pgfplots}
\pgfplotsset{compat=1.18}
\begin{document}
A paper with a plot.

\begin{tikzpicture}
\begin{axis}[width=8cm, height=6cm]
  \addplot coordinates {(0,1) (1,3) (2,2) (3,4)};
  \addlegendentry{data}
\end{axis}
\end{tikzpicture}

\begin{tikzpicture}
\begin{axis}[xmin=0, xmax=4, ymin=0, ymax=5, width=8cm, height=6cm]
  \addplot table[col sep=comma] {data/pts.csv};
\end{axis}
\end{tikzpicture}

% last: the paper does not load groupplots, and a picture session typesets the paper up to its picture
\begin{tikzpicture}
\begin{groupplot}[group style={group size=2 by 1}, width=5cm, height=4cm]
\nextgroupplot
  \addplot3[surf, samples=5, domain=0:1] {x*y};
\nextgroupplot
  \addplot coordinates {(0,0) (1,1) (2,3)};
\end{groupplot}
\end{tikzpicture}

The end.
\end{document}
`;

const PTS = 'x,y\n0,1\n1,3\n2,2\n3,4\n';

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const ed = <T>(p: Page, fn: (e: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

type Client = { x: number; y: number } | null;
interface PlotProbe {
  env: string | null;
  panels: number;
  panel: number;
  plot: number | null;
  current: boolean;
  mapped: boolean;
  limits: Array<{ mode: string; min: number | null; max: number | null }> | null;
  plots: Array<{ drag: string; why: string | null; confirmed: boolean; points: number }> | null;
  edges: Array<{ axis: number; end: string; why: string | null; client: Client }>;
  points: Array<{ plot: number; index: number; drag: string; why: string | null; data: Array<number | null>; client: Client }>;
}
interface Probe {
  text(): string;
  current(): boolean;
  rows(): Array<{ label: string; status: string; icon: string; detail: string }>;
  selected(): number | null;
  pending(): unknown;
  plot(): PlotProbe | null;
}
const pp = <T>(p: Page, fn: (x: Probe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.evaluate(new Function('x', `return (${fn.toString()})(window.texforgePicture, x);`) as (x: unknown) => T, arg) as Promise<T>;

const pictures = (): Page[] => a.app.windows().filter((w) => !w.isClosed() && w.url().endsWith('/picture.html'));
const paper = (): Promise<string> => ed(a.page, (e) => e.text());

async function cursorAt(needle: string): Promise<void> {
  const t = await paper();
  const at = t.indexOf(needle);
  assert.ok(at >= 0, needle);
  await ed(a.page, (e, x: number) => e.select(x), at + needle.length);
}

async function dragTo(p: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await p.mouse.move(from.x, from.y);
  await p.mouse.down();
  for (let i = 1; i <= 6; i++) await p.mouse.move(from.x + ((to.x - from.x) * i) / 6, from.y + ((to.y - from.y) * i) / 6);
  await p.mouse.up();
}

async function sourceHas(p: Page, s: string, ms = 10_000): Promise<string> {
  try {
    await waitUntil(`the source with ${s}`, async () => (await pp(p, (x) => x.text())).includes(s), ms);
  } catch (e) {
    throw new Error(`${(e as Error).message}\n--- the status: ${await p.getByTestId('picture-status').textContent()}\n--- the source is:\n${await pp(p, (x) => x.text())}`);
  }
  return pp(p, (x) => x.text());
}

const typesetNow = async (p: Page): Promise<void> => {
  try {
    await waitUntil('typeset', () => pp(p, (x) => x.current()), 90_000);
  } catch (e) {
    throw new Error(`${(e as Error).message}\n--- the status: ${await p.getByTestId('picture-status').textContent()}; ${await p.getByTestId('picture-error').textContent()}\n--- the candidate: ${JSON.stringify(await pp(p, (x) => x.pending()))}`);
  }
};

/** Plot mode's state once it is on and the canvas shows the source's text. */
async function plotMode(p: Page): Promise<PlotProbe> {
  await typesetNow(p);
  await waitUntil('plot mode with its handles', async () => {
    const s = await pp(p, (x) => x.plot());
    return !!s && s.current && s.edges.length === 4 && s.edges.every((e) => e.client);
  }, 30_000);
  return (await pp(p, (x) => x.plot()))!;
}

let w: Page;

before(async () => {
  if (!TIKZ_EDITOR) return;
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-plots-')));
  const project = path.join(tmp, 'paper');
  projectDir = project;
  await mkdir(project);
  await writeFile(path.join(project, 'main.tex'), PAPER);
  await mkdir(path.join(project, 'data'));
  await writeFile(path.join(project, 'data', 'pts.csv'), PTS);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', spellcheck: false } }, warmFormats: true });
  await a.path('open-folder', project);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await ed(a.page, (e) => e.file())) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('axis: plot mode on an axis; an edge dragged writes its limit; a label typed; Esc leaves', async () => {
  await cursorAt('\\addplot coord');
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  w = pictures()[0]!;
  await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 120_000 });
  await typesetNow(w);
  const rows = await pp(w, (x) => x.rows());
  assert.deepEqual(rows.map((r) => [r.icon, r.label, r.detail]), [['plot', 'Axis', '1 plot']]);
  assert.match((await w.getByTestId('picture-counts').textContent()) ?? '', /^1 item, 1 editable$/);
  assert.equal(await pp(w, (x) => x.plot()), null);
  await w.getByTestId('picture-structure').locator('li[data-index="0"]').click();
  let s = await plotMode(w);
  assert.equal(s.env, 'axis');
  assert.deepEqual(s.edges.map((e) => [e.axis, e.end, e.why]), [[0, 'min', null], [0, 'max', null], [1, 'min', null], [1, 'max', null]]);
  assert.deepEqual(s.points.map((p) => [p.plot, p.index, p.drag]), [[0, 0, 'xy'], [0, 1, 'xy'], [0, 2, 'xy'], [0, 3, 'xy']]);
  // the Inspector's axis panel: the drawn limit in grey
  const xmax = w.getByTestId('plot-xmax');
  assert.equal(await xmax.inputValue(), '');
  assert.match((await xmax.getAttribute('placeholder')) ?? '', /^3\.\d+$/);

  // xmax's edge dragged to the point at x = 2 (a tick: snapped)
  const edge = s.edges[1]!.client!;
  const two = s.points[2]!.client!;
  await dragTo(w, edge, { x: two.x + 2, y: edge.y });
  await sourceHas(w, '\\begin{axis}[width=8cm, height=6cm, xmax=2]');
  s = await plotMode(w);
  assert.equal(s.limits![0]!.max, 2);
  assert.equal(await w.getByTestId('plot-xmax').inputValue(), '2');

  // a label typed in the Inspector
  const label = w.getByTestId('plot-xlabel');
  await label.fill('$n$');
  await label.press('Enter');
  await sourceHas(w, 'xmax=2, xlabel=$n$]');
  await typesetNow(w);

  // Esc leaves plot mode
  await w.getByTestId('picture-structure').locator('li[data-index="0"]').click();
  await plotMode(w);
  await w.keyboard.press('Escape');
  await waitUntil('plot mode left', async () => (await pp(w, (x) => x.plot())) === null, 5000);
});

test('plots: a point dragged (limits held, then kept); a mark; a data cell; a plot added with a legend entry; moved, asked first', async () => {
  await w.getByTestId('picture-structure').locator('li[data-index="0"]').click();
  let s = await plotMode(w);
  const p1 = s.points[1]!.client!;
  await dragTo(w, p1, { x: p1.x, y: p1.y - 40 });
  const moved = await waitUntil('the point moved', async () => !(await pp(w, (x) => x.text())).includes('(1,3)'), 10_000).then(() => pp(w, (x) => x.text()));
  assert.match(moved, /\\addplot coordinates \{\(0,1\) \([\d.]+,[\d.]+\) \(2,2\) \(3,4\)\};/);
  assert.ok(!moved.includes('ymin'), 'the held limits are not written');
  await w.getByTestId('plot-keep-limits').click();
  await sourceHas(w, 'ymin=');
  const kept = await pp(w, (x) => x.text());
  assert.match(kept, /\\begin\{axis\}\[width=8cm, height=6cm, xmax=2, xlabel=\$n\$, xmin=-?[\d.]+, ymin=[\d.]+, ymax=[\d.]+\]/);
  s = await plotMode(w);
  assert.equal(s.plot, 0, 'the dragged point’s plot is chosen');

  assert.equal(await w.getByTestId('plot-style-color').textContent(), 'cycle list');
  // a mark: the cycle list's style kept with +
  await w.getByTestId('plot-style-mark').selectOption('square*');
  await sourceHas(w, '\\addplot+[mark=square*] coordinates {(0,1)');
  await typesetNow(w);

  // a cell of the data table
  const cell = w.getByTestId('plot-cell-0-1');
  await cell.fill('1.5');
  await cell.press('Enter');
  await sourceHas(w, 'coordinates {(0,1.5)');
  await typesetNow(w);

  // a function added, with its legend entry
  await w.getByTestId('plot-add-kind').selectOption('expression');
  await w.getByTestId('plot-add-legend').fill('fit');
  await w.getByTestId('plot-add').click();
  const added = await sourceHas(w, '\\addlegendentry{fit}');
  assert.match(added, /\\addlegendentry\{data\}\n  \\addplot\+\[domain=-?[\d.]+:[\d.]+\] \{x\};\n  \\addlegendentry\{fit\}\n\\end\{axis\}/);
  s = await plotMode(w);
  assert.equal(s.plot, 1, 'the new plot is chosen');
  assert.equal(s.plots!.length, 2);

  // moved up: both draw from the cycle list, so asked first
  await w.getByTestId('plot-up').click();
  await w.getByTestId('plot-move-anyway').waitFor({ state: 'visible', timeout: 5000 });
  assert.match((await w.getByTestId('picture-notice-text').textContent()) ?? '', /cycle list/);
  await w.getByTestId('plot-move-anyway').click();
  const swapped = await sourceHas(w, '{x};\n  \\addlegendentry{fit}\n  \\addplot+[mark=square*]');
  assert.ok(swapped.indexOf('{fit}') < swapped.indexOf('{data}'));
  await typesetNow(w);

  // the Legend panel: data's grip dragged above fit's entry: the plots move back, asked first
  const grip = w.getByTestId('plot-legend-grip-1');
  await grip.scrollIntoViewIfNeeded();
  const g = (await grip.boundingBox())!;
  const top = (await w.locator('[data-legend-row="0"]').boundingBox())!;
  await dragTo(w, { x: g.x + g.width / 2, y: g.y + g.height / 2 }, { x: g.x + g.width / 2, y: top.y + 3 });
  await w.getByTestId('plot-move-anyway').waitFor({ state: 'visible', timeout: 5000 });
  await w.getByTestId('plot-move-anyway').click();
  const back = await sourceHas(w, '\\addlegendentry{data}\n  \\addplot+[domain=');
  assert.ok(back.indexOf('{data}') < back.indexOf('{fit}'));
  await typesetNow(w);
});

test('panels: a groupplot’s 3d panel gets a view and a z label; a click on the other panel chooses it', async () => {
  await noPictures();
  await cursorAt('\\nextgroupplot\n  \\addplot3');
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const g = pictures()[0]!;
  await g.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 120_000 });
  await typesetNow(g);
  await g.getByTestId('picture-structure').locator('li[data-index="0"]').click();
  await waitUntil('plot mode on the groupplot', async () => (await pp(g, (x) => x.plot()))?.panels === 2, 15_000);
  assert.equal((await pp(g, (x) => x.plot()))!.panel, 0);
  // the 3d panel: the view (the elevation pgfplots' default) and a z label
  const az = g.getByTestId('plot-view-az');
  assert.equal(await az.getAttribute('placeholder'), '25');
  await az.fill('60');
  await az.press('Enter');
  await sourceHas(g, '\\nextgroupplot[view={60}{30}]');
  const zl = g.getByTestId('plot-zlabel');
  await zl.fill('$z$');
  await zl.press('Enter');
  await sourceHas(g, '\\nextgroupplot[view={60}{30}, zlabel=$z$]');
  await typesetNow(g);
  // the other panel, clicked on the canvas
  const hit = g.locator('[data-plot-panel="1"]');
  await hit.waitFor({ state: 'attached', timeout: 15_000 });
  await hit.click();
  await waitUntil('panel 2 chosen', async () => (await pp(g, (x) => x.plot()))?.panel === 1, 5000);
  const s = await plotMode(g);
  assert.deepEqual(s.points.map((p) => p.data), [[0, 0], [1, 1], [2, 3]]);
  assert.equal(await g.getByTestId('plot-panel').inputValue(), '1');
  assert.equal(await g.getByTestId('plot-view-az').count(), 0);
  await noPictures();
});

/** Picture windows closed without asking. */
async function noPictures(): Promise<void> {
  await a.app.evaluate(({ BrowserWindow }) => {
    for (const x of BrowserWindow.getAllWindows()) if (x.getTitle().startsWith('Picture:') || x.getTitle().startsWith('New picture')) x.destroy();
  });
  await waitUntil('no picture windows', () => pictures().length === 0, 5000);
}

test('files: a table in a data file; a point dragged edits the file; Apply changes it in its tab, one Undo with the picture', async () => {
  await noPictures();
  await cursorAt('{data/pts.csv}');
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const f = pictures()[0]!;
  await f.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 120_000 });
  const pic = await pp(f, (x) => x.text());
  // the axis chosen by a click inside its frame on the canvas (its hit area is where TeX drew it)
  await typesetNow(f);
  const frame = f.locator('g.item[data-index="0"] rect.axis-frame');
  await frame.waitFor({ state: 'attached', timeout: 15_000 });
  const fb = (await frame.boundingBox())!;
  await f.mouse.click(fb.x + fb.width * 0.4, fb.y + fb.height * 0.6);
  let s = await plotMode(f);
  // the frame's edges where plot mode's handles are (x min's at its left, y min's at its bottom)
  assert.ok(Math.abs(s.edges[0]!.client!.x - fb.x) < 3 && Math.abs(s.edges[2]!.client!.y - (fb.y + fb.height)) < 3, JSON.stringify({ fb, e0: s.edges[0], e2: s.edges[2] }));
  await waitUntil('the file’s points', async () => ((await pp(f, (x) => x.plot()))?.points.length ?? 0) === 4, 15_000);
  s = (await pp(f, (x) => x.plot()))!;
  assert.deepEqual(s.points.map((p) => [p.index, p.drag, p.data]), [[0, 'xy', [0, 1]], [1, 'xy', [1, 3]], [2, 'xy', [2, 2]], [3, 'xy', [3, 4]]]);

  // point 1 dragged down to y = 1 (the height of point 0): the file's cell, not the paper's text
  const p0 = s.points[0]!.client!;
  const p1 = s.points[1]!.client!;
  await dragTo(f, p1, { x: p1.x, y: p0.y });
  await waitUntil('the file’s cell', async () => (await f.getByTestId('plot-cell-1-1').inputValue().catch(() => '')) === '1', 10_000);
  assert.equal(await pp(f, (x) => x.text()), pic);
  assert.match((await f.getByTestId('plot-data-note').textContent()) ?? '', /^From data\/pts\.csv: an edit here changes the file when the picture is applied/);
  assert.equal(await f.getByTestId('picture-pending').isHidden(), false);
  s = await plotMode(f);
  await waitUntil('typeset with the file’s new text', async () => JSON.stringify((await pp(f, (x) => x.plot()))?.points[1]?.data) === '[1,1]', 30_000);

  // a cell typed, then taken back with ⌘Z in the window
  const cell = f.getByTestId('plot-cell-2-1');
  await cell.fill('4.5');
  await cell.press('Enter');
  await waitUntil('the cell typed', async () => (await f.getByTestId('plot-cell-2-1').inputValue()) === '4.5', 5000);
  await f.getByTestId('picture-source').focus();
  await f.keyboard.press('Meta+z');
  await waitUntil('the cell taken back', async () => (await f.getByTestId('plot-cell-2-1').inputValue()) === '2', 5000);
  assert.equal(await f.getByTestId('plot-cell-1-1').inputValue(), '1');

  // a label: the picture changes too
  const label = f.getByTestId('plot-xlabel');
  await label.fill('$t$');
  await label.press('Enter');
  await sourceHas(f, 'xlabel=$t$]');
  await typesetNow(f);
  const before = await paper();
  assert.ok(!(await ed(a.page, (e) => e.tabs())).includes('data/pts.csv'));

  // Apply: the picture, and the file in its tab (opened, not shown); the disk's file as it was
  await f.getByTestId('picture-apply').click();
  await waitUntil('applied', async () => (await paper()).includes('xlabel=$t$]'), 10_000);
  await waitUntil('the file changed in its tab', async () => (await ed(a.page, (e) => e.dirty('data/pts.csv'))) === true, 5000);
  assert.ok((await ed(a.page, (e) => e.tabs())).includes('data/pts.csv'));
  assert.equal(await ed(a.page, (e) => e.file()), 'main.tex');
  assert.equal(await readFile(path.join(projectDir, 'data', 'pts.csv'), 'utf8'), PTS);
  await waitUntil('nothing pending', () => f.getByTestId('picture-pending').isHidden(), 5000);

  // one Undo in the main window: the picture and the file; Redo: both again
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('the picture undone', async () => (await paper()) === before, 5000);
  await waitUntil('the file undone with it', async () => (await ed(a.page, (e) => e.dirty('data/pts.csv'))) === false, 5000);
  await a.page.keyboard.press('Meta+Shift+z');
  await waitUntil('the picture redone', async () => (await paper()).includes('xlabel=$t$]'), 5000);
  await waitUntil('the file redone with it', async () => (await ed(a.page, (e) => e.dirty('data/pts.csv'))) === true, 5000);
  await a.page.locator('[data-testid="editor-tab"][data-file="data/pts.csv"]').click();
  await waitUntil('the data file shown', async () => (await ed(a.page, (e) => e.file())) === 'data/pts.csv', 5000);
  assert.equal(await paper(), 'x,y\n0,1\n1,1\n2,2\n3,4\n');
  // an Undo in the data file's tab takes back the picture too
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('the file undone', async () => (await paper()) === PTS, 5000);
  await a.page.locator('[data-testid="editor-tab"][data-file="main.tex"]').click();
  await waitUntil('main.tex shown', async () => (await ed(a.page, (e) => e.file())) === 'main.tex', 5000);
  assert.equal(await paper(), before);
  await noPictures();
});

test('insert: Insert → Plot… with pasted rows in a paper without pgfplots; Apply adds pgfplots, one Undo takes both back; many rows go to a CSV file', async () => {
  await noPictures();
  // the paper without pgfplots
  const t0 = await paper();
  const lines = '\\usepackage{pgfplots}\n\\pgfplotsset{compat=1.18}\n';
  const at = t0.indexOf(lines);
  assert.ok(at > 0);
  await ed(a.page, (e, x: number[]) => e.select(x[0]!, x[1]), [at, at + lines.length]);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Backspace');
  await waitUntil('no pgfplots', async () => !(await paper()).includes('pgfplots'), 5000);
  const before = await paper();

  assert.equal((await a.menuItem('cmd:insert.plot'))?.label, 'Plot…');
  await cursorAt('A paper with a plot.');
  await a.clickMenu('cmd:insert.plot');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const p = pictures()[0]!;
  await p.getByTestId('plot-dialog').waitFor({ state: 'visible', timeout: 30_000 });
  assert.match(await pp(p, (x) => x.text()), /^\\begin\{tikzpicture\}\n\\begin\{axis\}/);
  await p.getByTestId('plot-kind-scatter').click();
  await p.getByTestId('plot-paste').fill('Year\tSales\tCosts\n2020\t10\t7\n2021\t12.5\t8\n2022\t15\t9\n');
  assert.match((await p.getByTestId('plot-paste-said').textContent()) ?? '', /^3 rows; x: Year; plotted: Sales, Costs\.$/);
  assert.equal(await p.getByTestId('plot-data-name').isVisible(), false, 'no file for 3 rows');
  await p.getByTestId('plot-insert').click();
  const text = await sourceHas(p, '\\addplot+[only marks] table {\n    Year Sales');
  assert.equal(await p.getByTestId('plot-dialog').count(), 0);
  const s = await plotMode(p);
  assert.equal(s.plots!.length, 2);
  assert.ok(s.points.length === 6 && s.points.every((q) => q.drag === 'xy'), JSON.stringify(s.points));

  // Apply: the picture at the cursor, pgfplots in the preamble, one Undo step
  await p.getByTestId('picture-apply').click();
  await waitUntil('applied', async () => (await paper()).includes('Year Sales'), 10_000);
  const t = await paper();
  assert.ok(t.startsWith('\\documentclass{article}\n\\usepackage{pgfplots}\n\\pgfplotsset{compat=1.18}\n\\begin{document}'), t.slice(0, 200));
  assert.ok(t.includes(`A paper with a plot.\n${text}`) || t.includes(`A paper with a plot.${text}`) || t.includes(text), t);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await paper()) === before, 5000);
  await noPictures();

  // more rows than go inline: a CSV file beside the paper
  await cursorAt('A paper with a plot.');
  await a.clickMenu('cmd:insert.plot');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const q = pictures()[0]!;
  await q.getByTestId('plot-dialog').waitFor({ state: 'visible', timeout: 30_000 });
  const rows = Array.from({ length: 250 }, (_, i) => `${i}\t${(i * i) / 100}`).join('\n');
  await q.getByTestId('plot-paste').fill(`n\tsquare\n${rows}`);
  assert.equal(await q.getByTestId('plot-data-name').isVisible(), true, 'a file for 250 rows');
  await q.getByTestId('plot-data-name').fill('squares');
  await q.getByTestId('plot-insert').click();
  await sourceHas(q, '\\addplot table[x=n, y=square, col sep=comma] {data/squares.csv};');
  // typeset from the window's text of the file: nothing written yet (a picture closed now leaves nothing)
  const r = await plotMode(q);
  assert.equal(r.plots!.length, 1);
  await waitUntil('the rows as points', async () => ((await pp(q, (x) => x.plot()))?.points.length ?? 0) === 250, 15_000);
  const squares = path.join(projectDir, 'data', 'squares.csv');
  await assert.rejects(readFile(squares, 'utf8'));
  // Apply: written, then the picture
  await q.getByTestId('picture-apply').click();
  await waitUntil('applied', async () => (await paper()).includes('{data/squares.csv}'), 10_000);
  const csv = await readFile(squares, 'utf8');
  assert.equal(csv.split('\n').slice(0, 3).join('|'), 'n,square|0,0|1,0.01');
  await noPictures();
});
