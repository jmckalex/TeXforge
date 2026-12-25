/**
 * Labels on an edge, in the picture window's Inspector (src/picture/labels-section.ts over packages/tikz
 * pathnodes.ts), in the real application: hidden windows, scratch user data, a made-up paper with
 * one picture of two nodes and an edge with a label.
 *
 *   section    the edge selected: its Labels section lists the segment "a → b" and its label
 *   text       the label's text changed (one Undo step); text with an unpaired brace refused, said why
 *   place      moved near the start (TeX puts it nearer A), then to pos=0.8
 *   side       swapped (TeX puts it below the edge), then sloped
 *   colours    its text colour and a fill behind it, from the colour chooser
 *   delete     taken out of the path
 *   add        Add Label: node[auto] {label} midway, its text field with the focus (kept when the
 *              typeset result comes), typed over
 *   canvas     a click on the label marks it in the section; a double-click edits its text in place
 *   many       a path of five segments: only those with labels listed, Add Label takes the segment
 *              from a list
 *
 * After each step the source has the keys TikZ uses, and TeX typesets it (the canvas shows the
 * source pane's text, the edge editable).
 *
 *   MPTIKZ_DIR=… npm run e2e:edge-labels -w @texforge/app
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

const PAPER = String.raw`\documentclass{article}
\usepackage{tikz}
\begin{document}
A paper with an edge.

\begin{tikzpicture}
  \node[draw] (a) at (0,0) {A};
  \node[draw] (b) at (4,0) {B};
  \draw[->] (a) -- node[auto] {$f$} (b);
\end{tikzpicture}

The end.
\end{document}
`;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const ed = <T>(p: Page, fn: (e: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

interface Label {
  text: string;
  segment: string;
  place: string;
  side: string;
  sloped: boolean;
  colour: string | null;
  fill: string | null;
  centre: [number, number] | null;
  client: { x: number; y: number } | null;
  chosen: boolean;
}
interface Probe {
  text(): string;
  current(): boolean;
  rows(): Array<{ label: string; status: string }>;
  labels(): Label[];
  node(name: string): [number, number] | null;
  pending(): unknown;
  type(from: number, to: number, insert: string): void;
  selected(): number | null;
}
const pp = <T>(p: Page, fn: (x: Probe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.evaluate(new Function('x', `return (${fn.toString()})(window.texforgePicture, x);`) as (x: unknown) => T, arg) as Promise<T>;

const EDGE = 2;
const edge = async (): Promise<string> => {
  const t = await pp(w, (x) => x.text());
  return t.slice(t.indexOf('\\draw[->]'), t.indexOf(';', t.indexOf('\\draw[->]')) + 1);
};
const labels = (): Promise<Label[]> => pp(w, (x) => x.labels());

/** The edge as written, then typeset: the canvas shows the source pane's text, the edge editable, its labels placed. */
async function written(want: string): Promise<void> {
  try {
    await waitUntil(`the edge written ${want}`, async () => (await edge()) === want, 10_000);
    await waitUntil('typeset', () => pp(w, (x) => x.current()), 60_000);
  } catch (e) {
    throw new Error(`${(e as Error).message}\n--- the edge: ${await edge()}\n--- the status: ${await w.getByTestId('picture-status').textContent()}; ${await w.getByTestId('picture-error').textContent()}\n--- ${JSON.stringify(await pp(w, (x) => x.pending()))}`);
  }
  const rows = await pp(w, (x) => x.rows());
  assert.equal(rows[EDGE]?.status, 'editable', JSON.stringify(rows[EDGE]));
  await waitUntil('its labels placed', async () => (await labels()).every((l) => l.centre !== null), 5000);
}

const windowKey = (keyCode: string, modifiers: string[]): Promise<void> =>
  a.app.evaluate(
    ({ BrowserWindow }, k) => {
      const win = BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith('Picture:'))!;
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: k.keyCode, modifiers: k.modifiers as Array<'meta'> });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: k.keyCode, modifiers: k.modifiers as Array<'meta'> });
    },
    { keyCode, modifiers },
  );

before(async () => {
  if (!TIKZ_EDITOR) return;
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-edge-labels-')));
  const project = path.join(tmp, 'paper');
  await mkdir(project);
  await writeFile(path.join(project, 'main.tex'), PAPER);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', spellcheck: false } }, warmFormats: true });
  await a.path('open-folder', project);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await ed(a.page, (e) => e.file())) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('section: the edge selected, its Labels section lists the segment and its label', async () => {
  const t = await ed(a.page, (e) => e.text());
  await ed(a.page, (e, x: number) => e.select(x), t.indexOf('node[auto]'));
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => a.app.windows().some((p) => !p.isClosed() && p.url().endsWith('/picture.html')), 15_000);
  w = a.app.windows().find((p) => !p.isClosed() && p.url().endsWith('/picture.html'))!;
  await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  await waitUntil('typeset', () => pp(w, (x) => x.current()), 60_000);
  assert.equal((await pp(w, (x) => x.rows()))[EDGE]?.label, 'Edge a → b');
  await w.getByTestId('picture-structure').locator(`li[data-index="${EDGE}"]`).click();
  await w.getByTestId('picture-labels').waitFor({ timeout: 5000 });
  assert.equal(await w.getByTestId('picture-label-segment-0').locator('.tp-lab-words').textContent(), 'a → b');
  assert.equal(await w.getByTestId('picture-label-text-0').inputValue(), '$f$');
  assert.equal(await w.getByTestId('picture-label-place-0').inputValue(), 'midway');
  assert.equal(await w.getByTestId('picture-label-side-0').inputValue(), 'auto');
  await written('\\draw[->] (a) -- node[auto] {$f$} (b);');
  const [l] = await labels();
  // auto, on a segment going right: above it, midway between A and B
  const A = (await pp(w, (x) => x.node('a')))!;
  const B = (await pp(w, (x) => x.node('b')))!;
  assert.ok(Math.abs(l!.centre![0] - (A[0] + B[0]) / 2) < 1 && l!.centre![1] > A[1], JSON.stringify(l));
});

test('text: changed as one Undo step; text with an unpaired brace refused, with the reason', async () => {
  const field = w.getByTestId('picture-label-text-0');
  await field.fill('$g$');
  await field.press('Enter');
  await written('\\draw[->] (a) -- node[auto] {$g$} (b);');
  await windowKey('z', ['meta']);
  await written('\\draw[->] (a) -- node[auto] {$f$} (b);');
  await windowKey('z', ['meta', 'shift']);
  await written('\\draw[->] (a) -- node[auto] {$g$} (b);');
  await w.getByTestId('picture-label-text-0').fill('{g');
  await w.getByTestId('picture-label-text-0').press('Enter');
  await waitUntil('refused', async () => /Not changed: an opening brace has no closing one/.test((await w.getByTestId('picture-status').textContent()) ?? ''), 5000);
  assert.equal(await edge(), '\\draw[->] (a) -- node[auto] {$g$} (b);');
  await w.getByTestId('picture-label-text-0').press('Escape');
});

test('place: near the start (nearer A), then pos=0.8', async () => {
  const mid = (await labels())[0]!.centre!;
  await w.getByTestId('picture-label-place-0').selectOption('near start');
  await written('\\draw[->] (a) -- node[auto, near start] {$g$} (b);');
  const near = (await labels())[0]!.centre!;
  assert.ok(near[0] < mid[0] - 10, `${near} ${mid}`);
  const pos = w.getByTestId('picture-label-pos-0');
  await pos.fill('0.8');
  await pos.press('Enter');
  await written('\\draw[->] (a) -- node[auto, pos=0.8] {$g$} (b);');
  assert.ok((await labels())[0]!.centre![0] > mid[0] + 10);
  assert.equal(await w.getByTestId('picture-label-place-0').inputValue(), 'pos');
});

test('side: swapped below the edge, then sloped', async () => {
  const above = (await labels())[0]!.centre!;
  await w.getByTestId('picture-label-side-0').selectOption('swap');
  await written('\\draw[->] (a) -- node[pos=0.8, auto, swap] {$g$} (b);');
  const A = (await pp(w, (x) => x.node('a')))!;
  const below = (await labels())[0]!.centre!;
  assert.ok(below[1] < A[1] && above[1] > A[1], `${below} ${above}`);
  await w.getByTestId('picture-label-sloped-0').check();
  await written('\\draw[->] (a) -- node[pos=0.8, auto, swap, sloped] {$g$} (b);');
  assert.equal((await labels())[0]!.sloped, true);
});

test('colours: its text colour and a fill behind it', async () => {
  await w.getByTestId('picture-label-colour-0').click();
  await w.getByTestId('picture-label-colour-0-pop').locator('.tp-sw[data-value="red"]').click();
  await written('\\draw[->] (a) -- node[pos=0.8, auto, swap, sloped, text=red] {$g$} (b);');
  await w.getByTestId('picture-label-fill-0').click();
  await w.getByTestId('picture-label-fill-0-pop').locator('.tp-sw[data-value="yellow"]').click();
  await written('\\draw[->] (a) -- node[pos=0.8, auto, swap, sloped, text=red, fill=yellow] {$g$} (b);');
  assert.equal(await w.getByTestId('picture-label-fill-0').textContent(), 'yellow');
});

test('delete: the label taken out of the path', async () => {
  await w.getByTestId('picture-label-delete-0').click();
  await written('\\draw[->] (a) -- (b);');
  assert.deepEqual(await labels(), []);
  assert.equal(await w.getByTestId('picture-label-text-0').count(), 0);
});

test('add: a new label midway, its text field with the focus through the typeset result, typed over', async () => {
  await w.getByTestId('picture-label-add-0').click();
  await written('\\draw[->] (a) -- node[auto] {label} (b);');
  // the typeset result drew the Inspector again: the field kept the focus and its selection
  const focus = await w.evaluate(() => {
    const el = document.activeElement as HTMLInputElement | null;
    return { id: el?.dataset['testid'], selected: el ? el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0) : '' };
  });
  assert.deepEqual(focus, { id: 'picture-label-text-0', selected: 'label' });
  await w.keyboard.type('$h$');
  await w.keyboard.press('Enter');
  await written('\\draw[->] (a) -- node[auto] {$h$} (b);');
  const [l] = await labels();
  const A = (await pp(w, (x) => x.node('a')))!;
  const B = (await pp(w, (x) => x.node('b')))!;
  assert.ok(Math.abs(l!.centre![0] - (A[0] + B[0]) / 2) < 1 && l!.centre![1] > A[1], JSON.stringify(l));
});

test('canvas: a click on the label marks it in the section; a double-click edits its text in place', async () => {
  // something else first, then the label clicked on the canvas
  await w.getByTestId('picture-structure').locator('li[data-index="0"]').click();
  const at = (await pp(w, (x) => x.labels())).length;
  assert.equal(at, 0);
  await w.getByTestId('picture-structure').locator(`li[data-index="${EDGE}"]`).click();
  const c = (await labels())[0]!.client!;
  await w.getByTestId('picture-structure').locator('li[data-index="0"]').click();
  await w.mouse.click(c.x, c.y);
  await waitUntil('the edge selected, its label marked', async () => (await labels())[0]?.chosen === true, 5000);
  assert.match((await w.getByTestId('picture-label-0').getAttribute('class')) ?? '', /\bsel\b/);
  await w.mouse.dblclick(c.x, c.y);
  await w.getByTestId('picture-node-text').fill('$k}$');
  await w.getByTestId('picture-node-text').press('Enter');
  await waitUntil('refused', async () => /Not changed: a closing brace/.test((await w.getByTestId('picture-status').textContent()) ?? ''), 5000);
  assert.equal(await edge(), '\\draw[->] (a) -- node[auto] {$h$} (b);');
  await w.mouse.dblclick(c.x, c.y);
  await w.getByTestId('picture-node-text').fill('$k$');
  await w.getByTestId('picture-node-text').press('Enter');
  await written('\\draw[->] (a) -- node[auto] {$k$} (b);');
});

test('many: a path of five segments lists those with labels, and Add Label takes the segment from a list', async () => {
  const t = await pp(w, (x) => x.text());
  const at = t.indexOf('\\end{tikzpicture}');
  await pp(w, (x, y: number) => x.type(y, y, '  \\draw (0,-2) -- (1,-2) -- (2,-2) -- (3,-2) -- (4,-2) -- (5,-2);\n'), at);
  await waitUntil('typeset', () => pp(w, (x) => x.current()), 60_000);
  const i = (await pp(w, (x) => x.rows())).findIndex((r) => r.label.startsWith('Path, 6 points'));
  assert.ok(i >= 0, JSON.stringify(await pp(w, (x) => x.rows())));
  await w.getByTestId('picture-structure').locator(`li[data-index="${i}"]`).click();
  await w.getByTestId('picture-label-new').waitFor({ timeout: 5000 });
  assert.equal(await w.locator('.tp-lab-seg[data-testid^="picture-label-segment-"]').count(), 0, 'no segment listed: none has a label');
  await w.getByTestId('picture-label-segment-list').selectOption({ label: '(2,-2) → (3,-2)' });
  await w.getByTestId('picture-label-add').click();
  const want = '\\draw (0,-2) -- (1,-2) -- (2,-2) -- node[auto] {label} (3,-2) -- (4,-2) -- (5,-2);';
  await waitUntil('added', async () => (await pp(w, (x) => x.text())).includes(want), 10_000);
  await waitUntil('typeset', () => pp(w, (x) => x.current()), 60_000);
  assert.equal((await pp(w, (x) => x.rows()))[i]?.status, 'editable');
  assert.equal(await w.getByTestId('picture-label-segment-2').locator('.tp-lab-words').textContent(), '(2,-2) → (3,-2)');
  assert.equal(await w.getByTestId('picture-label-text-0').inputValue(), 'label');
});
