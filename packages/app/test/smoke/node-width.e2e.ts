/**
 * A node's text over several lines (docs/22 §8, "Node text width and align, as built"): the
 * Inspector's Text width and Align, a line break typed in place with ⇧Return, and the side handles
 * (src/picture/width-hands.ts), in the real application: hidden windows, scratch user data, a
 * made-up paper with three nodes.
 *
 *   width      Text width 3cm in the Inspector: written, and TeX wraps the text (the box narrower, taller)
 *   align      Align centre: align=center written
 *   break      a double-click on a node, ⇧Return in its text: `\\` and align=center, one Undo step
 *   drag       the right side handle dragged: the text width written while dragging is the one
 *              written, and TeX puts the side there
 *   remove     the side handle double-clicked: the text width taken away; ⌘Z brings it back
 *   refused    a turned node: its side handles are fixed, and say why
 *
 * After each step the source has the keys TikZ uses, and TeX typesets it (the canvas shows the
 * source pane's text, without an error).
 *
 *   MPTIKZ_DIR=… npm run e2e:node-width -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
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
let w: Page;
const errors: string[] = [];

const PAPER = String.raw`\documentclass{article}
\usepackage{tikz}
\begin{document}
A paper with a note.

\begin{tikzpicture}
  \node[draw] (a) at (0,0) {A note with words enough to wrap};
  \node[draw] (b) at (0,-2) {One};
  \node[draw, rotate=30] (c) at (4,-2) {Turned};
\end{tikzpicture}

The end.
\end{document}
`;

const CM = 7227 / 254;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const ed = <T>(p: Page, fn: (e: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

interface Box {
  width: number;
  height: number;
  text: { wd: number; ht: number; dp: number };
}
interface Probe {
  text(): string;
  current(): boolean;
  selected(): number | null;
  pending(): unknown;
  widthHandles(): Array<{ side: 'west' | 'east'; draggable: boolean; why: string | null; client: { x: number; y: number } | null }>;
  nodeBox(name: string): Box | null;
  nodeClient(name: string): { x: number; y: number } | null;
}
const pp = <T>(p: Page, fn: (x: Probe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.evaluate(new Function('x', `return (${fn.toString()})(window.texforgePicture, x);`) as (x: unknown) => T, arg) as Promise<T>;

const pictures = (): Page[] => a.app.windows().filter((x) => !x.isClosed() && x.url().endsWith('/picture.html'));
/** The source pane's line for node `name`. */
const line = async (name: string): Promise<string> => (await pp(w, (x) => x.text())).split('\n').find((l) => l.includes(`(${name}) at`))!.trim();
const box = async (name: string): Promise<Box> => (await pp(w, (x, n: string) => x.nodeBox(n), name))!;

/** Node `name` written so, then typeset: the canvas shows the source pane's text, without an error. */
async function written(name: string, want: string): Promise<void> {
  try {
    await waitUntil(`${name} written ${want}`, async () => (await line(name)) === want, 10_000);
    await waitUntil('typeset', () => pp(w, (x) => x.current()), 60_000);
  } catch (e) {
    throw new Error(`${(e as Error).message}\n--- the line: ${await line(name)}\n--- the status: ${await w.getByTestId('picture-status').textContent()}; ${await w.getByTestId('picture-error').textContent()}\n--- ${JSON.stringify(await pp(w, (x) => x.pending()))}`);
  }
  assert.equal(await w.getByTestId('picture-error').textContent(), '');
}

/** A key in the picture window as the system gives it (main takes ⌘ keys before the menu). */
const windowKey = (keyCode: string, modifiers: string[]): Promise<void> =>
  a.app.evaluate(
    ({ BrowserWindow }, k) => {
      const win = BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith('Picture:'))!;
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: k.keyCode, modifiers: k.modifiers as Array<'meta'> });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: k.keyCode, modifiers: k.modifiers as Array<'meta'> });
    },
    { keyCode, modifiers },
  );

const row = (i: number) => w.getByTestId('picture-structure').locator(`li[data-index="${i}"]`);
/** Item `i` chosen in the structure list, and the canvas drawn for it. */
async function pick(i: number): Promise<void> {
  await row(i).click();
  await waitUntil(`item ${i} selected`, async () => (await pp(w, (x) => x.selected())) === i, 5000);
}
const handles = (): Promise<ReturnType<Probe['widthHandles']>> => pp(w, (x) => x.widthHandles());

before(async () => {
  if (!TIKZ_EDITOR) return;
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-node-width-')));
  const project = path.join(tmp, 'paper');
  await mkdir(project);
  await writeFile(path.join(project, 'main.tex'), PAPER);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', spellcheck: false } }, warmFormats: true });
  await a.path('open-folder', project);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await ed(a.page, (e) => e.file())) === 'main.tex', 60_000);
  const t = await ed(a.page, (e) => e.text());
  await ed(a.page, (e, x: number) => e.select(x), t.indexOf('(a) at'));
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  w = pictures()[0]!;
  w.on('pageerror', (e) => errors.push(e.stack ?? e.message));
  await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  await waitUntil('typeset', () => pp(w, (x) => x.current()), 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

let wide: Box;

test('width: Text width 3cm in the Inspector wraps the text: the box narrower and taller', async () => {
  wide = await box('a');
  await pick(0);
  const field = w.getByTestId('picture-field-textWidth');
  await field.waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await field.inputValue(), '');
  assert.equal(await field.getAttribute('placeholder'), 'none');
  await field.fill('3cm');
  await field.press('Enter');
  await written('a', '\\node[draw, text width=3cm] (a) at (0,0) {A note with words enough to wrap};');
  const b = await box('a');
  assert.ok(Math.abs(b.text.wd - 3 * CM) < 0.05, `the text's box 3cm wide: ${b.text.wd}`);
  // the box: the text width, twice the inner sep, the line width
  assert.ok(Math.abs(b.width - (3 * CM + 2 * 3.3333 + 0.4)) < 0.2, `the box: ${b.width}`);
  assert.ok(b.width < wide.width, 'narrower');
  assert.ok(b.height > wide.height + 8, `taller (two lines or more): ${b.height} against ${wide.height}`);
});

test('align: Align centre writes align=center', async () => {
  await w.getByTestId('picture-field-align').selectOption('center');
  await written('a', '\\node[draw, text width=3cm, align=center] (a) at (0,0) {A note with words enough to wrap};');
  assert.equal(await w.getByTestId('picture-field-align').inputValue(), 'center');
});

test('break: ⇧Return in a node’s text puts in \\\\, and align=center with it, one Undo step', async () => {
  const one = await box('b');
  const c = (await pp(w, (x) => x.nodeClient('b')))!;
  await w.mouse.dblclick(c.x, c.y);
  const field = w.getByTestId('picture-node-text');
  await field.waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await field.inputValue(), 'One');
  await field.press('End');
  await field.press('Shift+Enter');
  assert.equal(await field.inputValue(), 'One\\\\', 'one line of source text, the break written');
  await field.pressSequentially('two');
  await field.press('Enter');
  await written('b', '\\node[draw, align=center] (b) at (0,-2) {One\\\\two};');
  assert.match((await w.getByTestId('picture-status').textContent()) ?? '', /align=center put in too/);
  const two = await box('b');
  assert.ok(two.height > one.height + 8, `two lines: ${two.height} against ${one.height}`);
  // the text and the align are one change
  await windowKey('z', ['meta']);
  await written('b', '\\node[draw] (b) at (0,-2) {One};');
  await windowKey('z', ['meta', 'shift']);
  await written('b', '\\node[draw, align=center] (b) at (0,-2) {One\\\\two};');
});

let dragged = '';

test('drag: the right side handle sets the text width; what it shows while dragging is what is written', async () => {
  await pick(0);
  await waitUntil('its side handles', async () => (await handles()).length === 2, 15_000);
  const hs = await handles();
  assert.deepEqual(hs.map((h) => [h.side, h.draggable]), [['west', true], ['east', true]]);
  const east = hs[1]!.client!;
  await w.mouse.move(east.x, east.y);
  await w.mouse.down();
  for (let i = 1; i <= 6; i++) await w.mouse.move(east.x + 10 * i, east.y);
  const label = w.getByTestId('picture-width-label');
  await label.waitFor({ state: 'attached', timeout: 5000 });
  const shown = (await label.textContent()) ?? '';
  assert.match(shown, /^\d+(\.\d+)?cm$/);
  // (the status line says it too, until the candidate's run says "Typesetting…")
  await w.mouse.up();
  await written('a', `\\node[draw, text width=${shown}, align=center] (a) at (0,0) {A note with words enough to wrap};`);
  dragged = shown;
  const cm = Number(shown.slice(0, -2));
  assert.ok(cm > 3, `wider than 3cm: ${shown}`);
  const b = await box('a');
  assert.ok(Math.abs(b.text.wd - cm * CM) < 0.05, `TeX's text box ${b.text.wd} for ${shown}`);
});

test('remove: a double-click on a side handle takes the text width away; ⌘Z brings it back', async () => {
  await waitUntil('its side handles', async () => (await handles()).length === 2, 15_000);
  const east = (await handles())[1]!.client!;
  await w.mouse.dblclick(east.x, east.y);
  await written('a', '\\node[draw, align=center] (a) at (0,0) {A note with words enough to wrap};');
  const b = await box('a');
  assert.ok(Math.abs(b.width - wide.width) < 0.2, `one line again: ${b.width} against ${wide.width}`);
  assert.equal(await w.getByTestId('picture-node-text').count(), 0, 'no text field opened');
  await windowKey('z', ['meta']);
  await written('a', `\\node[draw, text width=${dragged}, align=center] (a) at (0,0) {A note with words enough to wrap};`);
});

test('refused: a turned node’s side handles are fixed, and say why', async () => {
  await pick(2);
  await waitUntil('its side handles', async () => (await handles()).length === 2, 15_000);
  const hs = await handles();
  assert.deepEqual(hs.map((h) => h.draggable), [false, false]);
  assert.match(hs[0]!.why ?? '', /^It is turned or scaled/);
  await w.mouse.click(hs[1]!.client!.x, hs[1]!.client!.y);
  assert.equal(await pp(w, (x) => x.selected()), 2, 'still selected');
  assert.match((await w.getByTestId('picture-status').textContent()) ?? '', /^It is turned or scaled/);
  try {
    await waitUntil('the Inspector’s Fixed line', async () => /Fixed: the side handles: It is turned or scaled/.test((await w.locator('.why.fixed').allTextContents()).join(' ')), 5000);
  } catch (e) {
    throw new Error(`${(e as Error).message}\n--- selected: ${await pp(w, (x) => x.selected())}\n--- the Inspector: ${await w.locator('.tp-inspector').textContent()}\n--- errors: ${errors.join('\n')}`);
  }
  assert.equal(await line('c'), '\\node[draw, rotate=30] (c) at (4,-2) {Turned};');
});
