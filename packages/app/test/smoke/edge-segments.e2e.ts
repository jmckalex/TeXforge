/**
 * The picture window's Segments section (docs/22 §8, "Segments, as built"; src/picture/
 * segments-section.ts) in the real application: hidden windows, scratch user data, a made-up paper
 * with an edge between two nodes. After each step the source pane has the TeX the step writes, and
 * TeX takes it: the canvas shows the new text, typeset, without an error.
 *
 *   edge       the edge selected: its Segments section lists one straight segment, a → b
 *   curve      Curve: `.. controls (…) and (…) ..`, the label kept; its controls have handles to drag
 *   drag       a control handle dragged: its numbers change
 *   split      Split: two curves through a new point, the label at the end of the first
 *   remove     Remove Point: one curve again, the label back at its middle
 *   straighten Straighten: `--` again, as it was; ⌘Z takes back one step at a time
 *   others     an edge operation's row says why it takes nothing; Add Segment goes on from a line
 *
 *   MPTIKZ_DIR=… npm run e2e:edge-segments -w @texforge/app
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
  \node[draw] (a) at (0,0) {Start};
  \node[draw] (b) at (4,1) {End};
  \draw[->] (a) -- node[auto] {$f$} (b);
  \draw (a) edge (b);
  \draw (0,-1) -- (2,-1);
\end{tikzpicture}

The end.
\end{document}
`;

const EDGE = '\\draw[->] (a) -- node[auto] {$f$} (b);';

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const ed = <T>(p: Page, fn: (e: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

interface Probe {
  text(): string;
  selected(): number | null;
  current(): boolean;
  handles(): Array<{ kind: string; draggable: boolean; why: string | null; canvas: [number, number]; client: { x: number; y: number } | null }>;
}
const pp = <T>(p: Page, fn: (x: Probe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.evaluate(new Function('x', `return (${fn.toString()})(window.texforgePicture, x);`) as (x: unknown) => T, arg) as Promise<T>;

const pictures = (): Page[] => a.app.windows().filter((x) => !x.isClosed() && x.url().endsWith('/picture.html'));
const source = (): Promise<string> => pp(w, (x) => x.text());
/** The edge's statement in the source pane. */
const edge = async (): Promise<string> => {
  const t = await source();
  const at = t.indexOf('\\draw[->] (a)');
  return t.slice(at, t.indexOf(';', at) + 1);
};

/** The canvas shows the source pane's text, typeset, and TeX said no error. */
async function typeset(): Promise<void> {
  try {
    await waitUntil('typeset', () => pp(w, (x) => x.current()), 60_000);
  } catch (e) {
    throw new Error(`${(e as Error).message}\n--- the status: ${await w.getByTestId('picture-status').textContent()}; ${await w.getByTestId('picture-error').textContent()}`);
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
const sectionText = async (): Promise<string> => ((await w.getByTestId('picture-segments').textContent()) ?? '').replace(/\s+/g, ' ');

before(async () => {
  if (!TIKZ_EDITOR) return;
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-segments-')));
  const project = path.join(tmp, 'paper');
  await mkdir(project);
  await writeFile(path.join(project, 'main.tex'), PAPER);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', spellcheck: false } }, warmFormats: true });
  await a.path('open-folder', project);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await ed(a.page, (e) => e.file())) === 'main.tex', 60_000);
  const t = await ed(a.page, (e) => e.text());
  await ed(a.page, (e, x: number) => e.select(x), t.indexOf('-- node'));
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  w = pictures()[0]!;
  await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  await typeset();
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('edge: selected, its Segments section lists one straight segment from a to b', async () => {
  await row(2).click();
  await w.getByTestId('picture-segments').waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await w.getByTestId('picture-seg-kind-1').textContent(), 'straight');
  assert.match(await sectionText(), /1a → bstraight/);
  assert.equal(await w.getByTestId('picture-seg-straighten-1').count(), 0, 'no Straighten on a straight segment');
  assert.equal(await w.getByTestId('picture-seg-add').isDisabled(), true);
  assert.match((await w.getByTestId('picture-seg-add').getAttribute('title')) ?? '', /^It ends at the node b/);
});

test('curve: Curve writes absolute controls, keeps the label, and the controls have handles', async () => {
  await w.getByTestId('picture-seg-curve-1').click();
  await waitUntil('curved in the source', async () => /^\\draw\[->\] \(a\) \.\. controls \(-?[\d.]+,-?[\d.]+\) and \(-?[\d.]+,-?[\d.]+\) \.\. node\[auto\] \{\$f\$\} \(b\);$/.test(await edge()), 10_000);
  await typeset();
  assert.equal(await pp(w, (x) => x.selected()), 2);
  assert.equal(await w.getByTestId('picture-seg-kind-1').textContent(), 'curve');
  await waitUntil('its handles', async () => (await pp(w, (x) => x.handles())).length === 4, 15_000);
  assert.deepEqual((await pp(w, (x) => x.handles())).map((h) => [h.kind, h.draggable]), [['point', false], ['control', true], ['control', true], ['point', false]]);
});

test('drag: a control handle dragged changes its numbers', async () => {
  const was = await edge();
  const c = (await pp(w, (x) => x.handles()))[1]!;
  await w.mouse.move(c.client!.x, c.client!.y);
  await w.mouse.down();
  for (let i = 1; i <= 5; i++) await w.mouse.move(c.client!.x + 6 * i, c.client!.y - 6 * i);
  await w.mouse.up();
  await waitUntil('the control moved', async () => (await edge()) !== was, 10_000);
  assert.match(await edge(), /^\\draw\[->\] \(a\) \.\. controls \([^)]*\) and \([^)]*\) \.\. node\[auto\] \{\$f\$\} \(b\);$/);
  await typeset();
});

test('split: two curves through a new point, the label at the end of the first; Remove Point joins them', async () => {
  const curved = await edge();
  await w.getByTestId('picture-seg-split-1').click();
  await waitUntil('split in the source', async () => ((await edge()).match(/controls/g) ?? []).length === 2, 10_000);
  assert.match(await edge(), /^\\draw\[->\] \(a\) \.\. controls \([^)]*\) and \([^)]*\) \.\. node\[auto, pos=1\] \{\$f\$\} \((-?[\d.]+,-?[\d.]+)\) \.\. controls \([^)]*\) and \([^)]*\) \.\. \(b\);$/);
  await typeset();
  assert.equal(await w.getByTestId('picture-seg-kind-2').textContent(), 'curve');
  assert.equal(await w.getByTestId('picture-seg-remove-1').isEnabled(), true);
  // the new point has a handle of its own
  await waitUntil('its handles', async () => (await pp(w, (x) => x.handles())).filter((h) => h.kind === 'point' && h.draggable).length === 1, 15_000);

  await w.getByTestId('picture-seg-remove-1').click();
  await waitUntil('joined in the source', async () => ((await edge()).match(/controls/g) ?? []).length === 1, 10_000);
  const joined = await edge();
  assert.match(joined, /^\\draw\[->\] \(a\) \.\. controls \([^)]*\) and \([^)]*\) \.\. node\[auto\] \{\$f\$\} \(b\);$/);
  // the curve it was, to its numbers' last place
  const nums = (s: string): number[] => [...s.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  nums(joined).forEach((n, i) => assert.ok(Math.abs(n - nums(curved)[i]!) <= 0.05, `${joined} for ${curved}`));
  await typeset();
});

test('straighten: back to the edge as it was; ⌘Z takes back one step at a time', async () => {
  await w.getByTestId('picture-seg-straighten-1').click();
  await waitUntil('straight in the source', async () => (await edge()) === EDGE, 10_000);
  await typeset();
  assert.equal(await w.getByTestId('picture-seg-kind-1').textContent(), 'straight');
  await windowKey('z', ['meta']);
  await waitUntil('Straighten undone', async () => ((await edge()).match(/controls/g) ?? []).length === 1, 5000);
  await windowKey('z', ['meta']);
  await waitUntil('Remove Point undone', async () => ((await edge()).match(/controls/g) ?? []).length === 2, 5000);
  await windowKey('z', ['meta', 'shift']);
  await windowKey('z', ['meta', 'shift']);
  await waitUntil('redone', async () => (await edge()) === EDGE, 5000);
  await typeset();
});

test('others: an edge operation says why it takes nothing; Add Segment goes on from a line', async () => {
  await row(3).click();
  await waitUntil('the edge operation’s section', async () => (await sectionText()).includes('An edge operation draws a path of its own'), 10_000);
  assert.equal(await w.getByTestId('picture-seg-curve-1').count(), 0);
  assert.equal(await w.getByTestId('picture-seg-kind-1').textContent(), 'edge');

  await row(4).click();
  await waitUntil('the line’s section', async () => (await sectionText()).includes('(0,-1) → (2,-1)'), 10_000);
  assert.equal(await w.getByTestId('picture-seg-add').isEnabled(), true);
  await w.getByTestId('picture-seg-add').click();
  await waitUntil('a segment added', async () => (await source()).includes('\\draw (0,-1) -- (2,-1) -- (4,-1);'), 10_000);
  await typeset();
  assert.match(await sectionText(), /2\(2,-1\) → \(4,-1\)straight/);
});
