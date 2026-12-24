/**
 * The picture window's diagram mode in the real application (docs/24-tikz-cd.md §4;
 * src/picture/diagram-mode.ts): hidden windows, scratch user data, a made-up paper with two
 * tikz-cd diagrams.
 *
 *   open      the cursor in a diagram, Edit → Edit Picture: the picture window in its diagram mode
 *             (the chip "commutative diagram, 2 × 2"), typeset in the paper; its rows, cells and
 *             arrows listed; the grid's lines, the headings and the empty places drawn; only the
 *             Select tool, no Arrange tab, no snapping
 *   select    a cell clicked on the canvas: its text selected in the source pane, its Inspector, its
 *             row in the list; an arrow clicked: its \arrow selected, its ends and label in the
 *             Inspector; a row's heading; the cursor in the source selects the arrow there; the
 *             arrow keys go from place to place, Escape selects nothing
 *   switches  Grid and Places hide the grid's lines and the empty places' dots
 *   type      a label changed in the source pane: typeset again, still a diagram; Apply, then one
 *             Undo in the main window takes it back
 *   shown     a cell whose arrows a command adds to: its arrow shown, with the reason, in the list
 *             and the Inspector; the run's arrows there drawn by TeX alone, not selectable
 *   grid      (C3) a cell double-clicked and typed over; typing with an empty place selected, Tab
 *             to the next place; the headings' + inserts a row (checked against TeX), the
 *             Inspector's Remove takes it out; a selected cell dragged to an empty place; the line
 *             between two column headings dragged: column sep; Apply, then one Undo takes it all
 *   taken back  an edit of the grid TeX refuses (a column inserted where a command's arrow points):
 *             the text as it was, "Taken back: …" in the status line
 *   arrows    (C4) the Arrow tool's drag from a cell to a cell; ⌥↑ from a cell; the target's handle
 *             dragged to another cell; the diamond dragged across (a shift) and with Shift (a bend);
 *             the Inspector's Reverse; Delete; Apply, one Undo
 *   labels    (C5) L types a new label; ' flips the first; a label double-clicked and typed over,
 *             dragged along its arrow; the head and line pickers, crossing over, a colour; the
 *             Arrow tool from one arrow to another: a 2-cell; Apply, one Undo
 *   insert    (a second application, a paper without tikz-cd) Insert → Commutative Diagram…, the
 *             square: the window on the template, its first cell selected, typeset with tikz-cd
 *             loaded by the session; typed over, applied: \usepackage{tikz-cd} and the diagram in
 *             \[ … \], one Undo takes both back
 *
 *   MPTIKZ_DIR=… npm run e2e:diagrams -w @texforge/app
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

const PAPER = String.raw`\documentclass{article}
\usepackage{tikz-cd}
\newcommand{\iso}[1]{\arrow[#1, "\sim"]}
\begin{document}
A paper with two diagrams.
\[
\begin{tikzcd}
  A \arrow[r, "f"] \arrow[d, "g"'] & B \arrow[d, "h"] \\
  C \arrow[r, "k"'] & D
\end{tikzcd}
\]
Between them.
\[
\begin{tikzcd}
  X \iso{r} \arrow[d] & Y \\
  Z &
\end{tikzcd}
\]
The end.
\end{document}
`;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const ed = <T>(p: Page, fn: (e: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

type Client = { x: number; y: number } | null;
interface DiagramProbe {
  chip: string;
  selection: { kind: string; row?: number; column?: number; index?: number } | null;
  mode: string;
  why: string | null;
  current: boolean;
  rows: number;
  columns: number;
  list: Array<{ kind: string; label: string; detail: string; status: string; why: string; labelsShown: string | null }>;
  arrows: Array<{ status: string; why: string | null; labels: string; drawn: boolean }>;
  places: number;
  dots: number;
  lines: number;
  inspector: { head: string; detail: string; fields: Record<string, string>; why: string[] };
  cellClient(row: number, column: number): Client;
  arrowClient(index: number): Client;
  headingClient(kind: 'row' | 'column', n: number): Client;
  unread: number;
  tool: string;
  pending: boolean;
  field: string | null;
  handleClient(name: string): Client;
  alongClient(t: number, off?: number): Client;
}
interface Probe {
  text(): string;
  base(): string;
  typesetText(): string | null;
  current(): boolean;
  sourceSelection(): { from: number; to: number };
  type(from: number, to: number, insert: string): void;
  cursor(at: number): void;
  diagram(): DiagramProbe | null;
  pending(): unknown;
}
const pp = <T>(p: Page, fn: (x: Probe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.evaluate(new Function('x', `return (${fn.toString()})(window.texforgePicture, x);`) as (x: unknown) => T, arg) as Promise<T>;
/** The diagram mode's probe, with the client points it gives asked for in the page. */
const dg = (p: Page): Promise<DiagramProbe> => pp(p, (x) => JSON.parse(JSON.stringify(x.diagram())) as DiagramProbe);
const at = (p: Page, kind: 'cell' | 'arrow' | 'row' | 'column', ...n: number[]): Promise<Client> =>
  pp(p, (x, v: [string, number[]]) => {
    const d = x.diagram()!;
    return v[0] === 'cell' ? d.cellClient(v[1][0]!, v[1][1]!) : v[0] === 'arrow' ? d.arrowClient(v[1][0]!) : d.headingClient(v[0] as 'row' | 'column', v[1][0]!);
  }, [kind, n]);

const xy = (c: Client): [number, number] => {
  assert.ok(c, 'a point on the canvas');
  return [c.x, c.y];
};
const pictures = (): Page[] => a.app.windows().filter((w) => !w.isClosed() && w.url().endsWith('/picture.html'));
const paper = (): Promise<string> => ed(a.page, (e) => e.text());

async function cursorAt(needle: string, after = ''): Promise<void> {
  const t = await paper();
  const i = t.indexOf(needle, after ? t.indexOf(after) : 0);
  assert.ok(i >= 0, needle);
  await ed(a.page, (e, x: number) => e.select(x), i + needle.length);
}

const windowKey = (keyCode: string, modifiers: string[]): Promise<void> =>
  a.app.evaluate(
    ({ BrowserWindow }, k) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith('Picture:'))!;
      w.webContents.sendInputEvent({ type: 'keyDown', keyCode: k.keyCode, modifiers: k.modifiers as Array<'meta'> });
      w.webContents.sendInputEvent({ type: 'keyUp', keyCode: k.keyCode, modifiers: k.modifiers as Array<'meta'> });
    },
    { keyCode, modifiers },
  );

const closeAll = (): Promise<void> =>
  a.app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.getTitle().startsWith('Picture:')) w.close();
  });

const typesetNow = async (p: Page): Promise<void> => {
  try {
    await waitUntil('typeset', () => pp(p, (x) => x.current()), 60_000);
  } catch (e) {
    throw new Error(`${(e as Error).message}\n--- the status: ${await p.getByTestId('picture-status').textContent()}; ${await p.getByTestId('picture-error').textContent()}\n--- the candidate: ${JSON.stringify(await pp(p, (x) => x.pending()))}`);
  }
};

/** The source pane's selected text. */
const selectedText = async (p: Page): Promise<string> => {
  const t = await pp(p, (x) => x.text());
  const s = await pp(p, (x) => x.sourceSelection());
  return t.slice(s.from, s.to);
};

async function openDiagram(needle: string): Promise<Page> {
  await cursorAt(needle);
  await a.clickMenu('cmd:edit.picture');
  await waitUntil('a picture window', () => pictures().length === 1, 15_000);
  const w = pictures()[0]!;
  try {
    await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  } catch (e) {
    throw new Error(`${(e as Error).message}\n--- the status: ${await w.getByTestId('picture-status').textContent()}; the notice: ${await w.getByTestId('picture-notice-text').textContent()}`);
  }
  await typesetNow(w);
  await waitUntil('the diagram read', async () => (await dg(w)).mode === 'editable', 10_000);
  return w;
}

let w: Page;

before(async () => {
  if (!TIKZ_EDITOR) return;
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-diagram-')));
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

test('open: Edit Picture on a diagram opens the window in its diagram mode', async () => {
  w = await openDiagram('\\arrow[r, "f"]');
  assert.match(await w.title(), /^Picture: line 7 — main\.tex$/);
  assert.equal(await w.getByTestId('picture-diagram-chip').textContent(), 'commutative diagram, 2 × 2');
  const d = await dg(w);
  assert.equal(d.chip, 'commutative diagram, 2 × 2');
  assert.deepEqual(
    d.list.map((r) => [r.kind, r.label, r.status]),
    [
      ['row', 'Row 1', 'none'],
      ['cell', 'A', 'editable'],
      ['arrow', 'A → B', 'editable'],
      ['arrow', 'A → C', 'editable'],
      ['cell', 'B', 'editable'],
      ['arrow', 'B → D', 'editable'],
      ['row', 'Row 2', 'none'],
      ['cell', 'C', 'editable'],
      ['arrow', 'C → D', 'editable'],
      ['cell', 'D', 'editable'],
    ],
  );
  assert.ok(d.arrows.every((x) => x.status === 'editable' && x.drawn), JSON.stringify(d.arrows));
  // 3 × 3 places (the row and column beyond), 5 of them empty; a line through each origin and the ones beyond
  assert.equal(d.places, 9);
  assert.equal(d.dots, 5);
  assert.equal(d.lines, 6);
  assert.equal(await w.getByTestId('picture-counts').textContent(), '4 cells, 4 arrows');
  // the mode's tools instead of the drawing tools; no Arrange, no snapping
  for (const t of ['select', 'arrow', 'text']) assert.equal(await w.getByTestId(`picture-diagram-tool-${t}`).isVisible(), true);
  assert.equal(await w.getByTestId('picture-tool-select').isVisible(), false);
  assert.equal(await w.getByTestId('picture-tool-rect').isVisible(), false);
  assert.equal(await w.getByTestId('picture-tab-arrange').isVisible(), false);
  assert.equal(await w.getByTestId('picture-snap-grid').isVisible(), false);
  assert.equal(await w.getByTestId('picture-diagram-head').textContent(), 'Commutative diagram, 2 × 2');
});

test('select: canvas, list and source select together; the arrow keys go from place to place', async () => {
  // a cell clicked on the canvas
  const b = await at(w, 'cell', 1, 2);
  assert.ok(b);
  await w.mouse.click(b.x, b.y);
  await waitUntil('cell 1-2 selected', async () => JSON.stringify((await dg(w)).selection) === JSON.stringify({ kind: 'cell', row: 1, column: 2 }), 5000);
  assert.equal(await selectedText(w), 'B');
  assert.equal(await w.getByTestId('picture-diagram-head').textContent(), 'Cell 1-2');
  assert.equal(await w.getByTestId('diagram-cell-place').textContent(), 'row 1, column 2 (1-2)');
  assert.equal(await w.locator('.tp-tree li.sel').getAttribute('data-cd'), 'cell:1-2');
  // an arrow clicked on the canvas
  const f = await at(w, 'arrow', 0);
  assert.ok(f);
  await w.mouse.click(f.x, f.y);
  await waitUntil('arrow 0 selected', async () => (await dg(w)).selection?.index === 0, 5000);
  assert.equal(await selectedText(w), '\\arrow[r, "f"]');
  const ins = (await dg(w)).inspector;
  assert.equal(ins.head, 'Arrow A → B');
  assert.equal(ins.fields['diagram-arrow-from'], '1-1 (A)');
  assert.equal(ins.fields['diagram-arrow-to'], '1-2 (B)');
  assert.equal(ins.fields['diagram-arrow-label-0'], 'on its left, the middle');
  assert.ok((await w.locator('.cd-sel .sel').count()) > 0, 'its path outlined');
  // a row's heading
  const r2 = await at(w, 'row', 2);
  assert.ok(r2);
  await w.mouse.click(r2.x, r2.y);
  await waitUntil('row 2 selected', async () => (await dg(w)).selection?.kind === 'row', 5000);
  assert.equal(await selectedText(w), 'C \\arrow[r, "k"\'] & D');
  assert.equal(await w.getByTestId('picture-diagram-head').textContent(), 'Row 2');
  // the list
  await w.locator('.tp-tree li[data-cd="cell:2-1"]').click();
  await waitUntil('cell 2-1 selected', async () => JSON.stringify((await dg(w)).selection) === JSON.stringify({ kind: 'cell', row: 2, column: 1 }), 5000);
  // the cursor in the source: the arrow there
  const text = await pp(w, (x) => x.text());
  await pp(w, (x, y: number) => x.cursor(y), text.indexOf('"h"'));
  await waitUntil('the arrow at the cursor', async () => (await dg(w)).selection?.index === 2, 5000);
  // the arrow keys: from the arrow to its cell, then a place to the left; Escape: nothing
  await w.getByTestId('picture-canvas').focus();
  await w.keyboard.press('ArrowLeft');
  await waitUntil('its cell', async () => JSON.stringify((await dg(w)).selection) === JSON.stringify({ kind: 'cell', row: 1, column: 2 }), 5000);
  await w.keyboard.press('ArrowLeft');
  await waitUntil('a place left', async () => JSON.stringify((await dg(w)).selection) === JSON.stringify({ kind: 'cell', row: 1, column: 1 }), 5000);
  assert.equal(await selectedText(w), 'A');
  await w.keyboard.press('Escape');
  await waitUntil('nothing', async () => (await dg(w)).selection === null, 5000);
});

test('switches: Grid and Places hide the lines and the dots', async () => {
  await w.getByTestId('picture-diagram-grid').uncheck();
  await waitUntil('no lines', async () => (await dg(w)).lines === 0, 5000);
  await w.getByTestId('picture-diagram-places').uncheck();
  await waitUntil('no dots', async () => (await dg(w)).dots === 0, 5000);
  await w.getByTestId('picture-diagram-grid').check();
  await w.getByTestId('picture-diagram-places').check();
  await waitUntil('both back', async () => {
    const d = await dg(w);
    return d.lines === 6 && d.dots === 5;
  }, 5000);
});

test('type: a label changed in the source is typeset; Apply, then one Undo in the main window', async () => {
  const before = await paper();
  const text = await pp(w, (x) => x.text());
  const i = text.indexOf('"f"');
  await pp(w, (x, y: number) => x.type(y, y + 3, '"\\varphi"'), i);
  await waitUntil('typeset with \\varphi', async () => (await pp(w, (x) => x.typesetText()))?.includes('\\varphi') ?? false, 60_000);
  await typesetNow(w);
  const d = await dg(w);
  assert.equal(d.mode, 'editable');
  assert.equal(d.list.find((r) => r.kind === 'arrow')!.detail, '\\varphi');
  await windowKey('s', ['meta']);
  await waitUntil('applied', async () => (await paper()).includes('\\arrow[r, "\\varphi"]'), 10_000);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await paper()) === before, 5000);
  await waitUntil('the window follows', async () => (await pp(w, (x) => x.text())).includes('"f"'), 15_000);
  await closeAll();
  await waitUntil('closed', () => pictures().length === 0, 5000);
});

test('shown: an arrow a command adds to its cell; its arrows shown with the reason; the run’s drawn alone', async () => {
  const v = await openDiagram('\\iso{r}');
  const d = await dg(v);
  const arrow = d.list.find((r) => r.kind === 'arrow')!;
  assert.equal(arrow.status, 'shown');
  assert.equal(arrow.why, 'an arrow here is made by a command (\\iso)');
  assert.equal(await v.locator('.tp-tree li.cd-arrow .tp-pill').textContent(), 'shown');
  assert.equal(d.unread, 2);
  assert.ok(d.list.some((r) => r.kind === 'note' && r.label === 'Drawn by TeX alone'));
  assert.ok((await v.locator('.cd-items .cd-unread').count()) === 2);
  await v.locator('.tp-tree li.cd-arrow').click();
  await waitUntil('the shown arrow selected', async () => (await dg(v)).selection?.index === 0, 5000);
  assert.deepEqual((await dg(v)).inspector.why, ['Shown: an arrow here is made by a command (\\iso).']);
  assert.equal(await v.getByTestId('picture-why').textContent(), 'Shown: an arrow here is made by a command (\\iso).');
  await closeAll();
  await waitUntil('closed', () => pictures().length === 0, 5000);
});

/** A drag on the page from one client point to another, in steps (the pointer events the canvas listens for). */
async function drag(p: Page, from: Client, to: Client, mods: string[] = []): Promise<void> {
  assert.ok(from && to, 'the drag’s ends');
  for (const m of mods) await p.keyboard.down(m);
  await p.mouse.move(from.x, from.y);
  await p.mouse.down();
  await p.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await p.mouse.move(to.x, to.y, { steps: 4 });
  await p.mouse.up();
  for (const m of mods) await p.keyboard.up(m);
}
const handle = (p: Page, name: string): Promise<Client> => pp(p, (x, n: string) => x.diagram()!.handleClient(n), name);
const along = (p: Page, t: number, off = 0): Promise<Client> => pp(p, (x, v: [number, number]) => x.diagram()!.alongClient(v[0], v[1]), [t, off]);
const status = async (p: Page): Promise<string> => (await p.getByTestId('picture-status').textContent()) ?? '';
/** An edit made on the canvas: the text changes, then the run comes back for it and the grid's check (if any) passes. */
async function settled(p: Page, what: string, test: (text: string) => boolean): Promise<string> {
  try {
    await waitUntil(what, async () => test(await pp(p, (x) => x.text())), 10_000);
  } catch (e) {
    throw new Error(`${(e as Error).message}\n--- the status: ${await status(p)}\n--- the text: ${await pp(p, (x) => x.text())}`);
  }
  await typesetNow(p);
  await waitUntil(`${what}: checked`, async () => !(await dg(p)).pending, 10_000);
  const s = await status(p);
  assert.ok(!s.includes('Taken back'), `${what}: ${s}`);
  return pp(p, (x) => x.text());
}
/** No picture window open (a step before that failed leaves its window with changes: reverted first). */
async function fresh(): Promise<void> {
  for (const p of pictures()) {
    await p.getByTestId('picture-revert').click().catch(() => undefined);
    await waitUntil('reverted', async () => pp(p, (x) => x.text() === x.base()), 5000).catch(() => undefined);
  }
  await closeAll();
  await waitUntil('closed', () => pictures().length === 0, 5000);
}
/** Apply, then one Undo in the main window takes every edit of the window back. */
async function applyAndUndo(p: Page, before: string, want: (paperText: string) => boolean): Promise<void> {
  await windowKey('s', ['meta']);
  await waitUntil('applied', async () => want(await paper()), 10_000);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await paper()) === before, 5000);
  await waitUntil('the window follows', async () => pp(p, (x) => x.text() === x.base()), 15_000);
  await closeAll();
  await waitUntil('closed', () => pictures().length === 0, 5000);
}

test('grid: a cell typed in place; a row inserted by the headings’ + and removed; a cell moved; the column sep dragged; Apply, one Undo', async () => {
  await fresh();
  const before = await paper();
  const v = await openDiagram('\\arrow[r, "f"]');
  // double-click a cell: its text in a field over it; Return sets it
  await v.mouse.dblclick(...xy(await at(v, 'cell', 1, 2)));
  await waitUntil('the field', async () => (await dg(v)).field === 'B', 5000);
  await v.keyboard.type("B'");
  await v.keyboard.press('Enter');
  let text = await settled(v, "B'", (t) => t.includes("& B' \\arrow[d, \"h\"]"));
  // typing with an empty place selected: its text, the separators it lacks added; Tab goes on to the next place
  await v.mouse.click(...xy(await at(v, 'cell', 1, 3)));
  await waitUntil('place 1-3', async () => JSON.stringify((await dg(v)).selection) === JSON.stringify({ kind: 'cell', row: 1, column: 3 }), 5000);
  await v.getByTestId('picture-canvas').focus();
  await v.keyboard.press('E');
  await waitUntil('the field with E', async () => (await dg(v)).field === 'E', 5000);
  await v.keyboard.press('Tab');
  await waitUntil('on to 2-1', async () => (await dg(v)).field === 'C', 5000);
  await v.keyboard.press('Escape');
  text = await settled(v, 'E in 1-3', (t) => /B' \\arrow\[d, "h"\] & E/.test(t));
  assert.equal((await dg(v)).chip, 'commutative diagram, 2 × 3');
  // the + by the headings: a row before row 2, the arrows across it lengthened; checked against TeX
  await v.mouse.click(...xy(await handle(v, 'plus-row:2')));
  text = await settled(v, 'a row inserted', (t) => t.includes('\\arrow[dd, "g"\']'));
  assert.equal((await dg(v)).rows, 3);
  // its heading, then the Inspector's Remove
  await v.mouse.click(...xy(await at(v, 'row', 2)));
  await waitUntil('row 2', async () => (await dg(v)).selection?.kind === 'row', 5000);
  await v.getByTestId('diagram-remove-line').click();
  text = await settled(v, 'the row removed', (t) => t.includes('\\arrow[d, "g"\']'));
  assert.equal((await dg(v)).rows, 2);
  // a selected cell dragged to an empty place: moved, its arrows rewritten
  await v.mouse.click(...xy(await at(v, 'cell', 2, 2)));
  await waitUntil('cell 2-2', async () => JSON.stringify((await dg(v)).selection) === JSON.stringify({ kind: 'cell', row: 2, column: 2 }), 5000);
  await drag(v, await at(v, 'cell', 2, 2), await at(v, 'cell', 2, 3));
  text = await settled(v, 'D moved to 2-3', (t) => /C \\arrow\[rr, "k"'\] & & D\n\\end\{tikzcd\}/.test(t));
  assert.match(text, /B' \\arrow\[dr, "h"\]/);
  // the line between two column headings: the column sep of the whole diagram, one of tikz-cd's words
  const sep = await handle(v, 'sep-column:1');
  assert.ok(sep);
  await drag(v, sep, { x: sep.x + 60, y: sep.y });
  text = await settled(v, 'the column sep', (t) => /\\begin\{tikzcd\}\[column sep=(large|huge)\]/.test(t));
  await applyAndUndo(v, before, (t) => t.includes("B' \\arrow[dr, \"h\"]") && t.includes('column sep='));
});

test('taken back: an edit of the grid that TeX refuses (an arrow a command writes left pointing at an empty place)', async () => {
  await fresh();
  const v = await openDiagram('\\iso{r}');
  const text = await pp(v, (x) => x.text());
  await v.mouse.click(...xy(await handle(v, 'plus-column:2')));
  await waitUntil('taken back', async () => (await status(v)).startsWith('Taken back:'), 60_000);
  assert.equal(await pp(v, (x) => x.text()), text);
  await closeAll();
  await waitUntil('closed', () => pictures().length === 0, 5000);
});

test('arrows: drawn cell to cell, ⌥ + an arrow key; an end dragged to another cell; shifted and bent by the diamond; reversed; removed; Apply, one Undo', async () => {
  await fresh();
  const before = await paper();
  const v = await openDiagram('\\arrow[r, "f"]');
  // the Arrow tool: a drag from A to D
  await v.getByTestId('picture-diagram-tool-arrow').click();
  assert.equal((await dg(v)).tool, 'arrow');
  await drag(v, await at(v, 'cell', 1, 1), await at(v, 'cell', 2, 2));
  let text = await settled(v, 'an arrow drawn', (t) => t.includes('\\arrow[d, "g"\'] \\arrow[dr]'));
  assert.equal((await dg(v)).selection?.kind, 'arrow');
  // V: the Select tool; a cell, then ⌥↑: an arrow to the nearest cell above
  await v.getByTestId('picture-canvas').focus();
  await v.keyboard.press('v');
  assert.equal((await dg(v)).tool, 'select');
  await v.mouse.click(...xy(await at(v, 'cell', 2, 1)));
  await waitUntil('cell 2-1', async () => JSON.stringify((await dg(v)).selection) === JSON.stringify({ kind: 'cell', row: 2, column: 1 }), 5000);
  await v.getByTestId('picture-canvas').focus();
  await v.keyboard.press('Alt+ArrowUp');
  text = await settled(v, 'an arrow up', (t) => t.includes('C \\arrow[r, "k"\'] \\arrow[u]'));
  // the first arrow: its target's handle dragged to D
  await v.mouse.click(...xy(await at(v, 'arrow', 0)));
  await waitUntil('arrow 0', async () => (await dg(v)).selection?.index === 0, 5000);
  await drag(v, await handle(v, 'target'), await at(v, 'cell', 2, 2));
  text = await settled(v, 'retargeted', (t) => t.includes('A \\arrow[rd, "f"]'));
  // the diamond across the arrow: a shift in tikz-cd's steps; with Shift, a bend
  await waitUntil('arrow 0 again', async () => (await dg(v)).selection?.index === 0 && (await handle(v, 'middle')) !== null, 5000);
  await drag(v, await handle(v, 'middle'), await along(v, 0.5, 6));
  text = await settled(v, 'shifted', (t) => /\\arrow\[rd, "f", shift (left|right)(=\d+)?\]/.test(t));
  await drag(v, await handle(v, 'middle'), await along(v, 0.5, 14), ['Shift']);
  text = await settled(v, 'bent', (t) => /\\arrow\[rd, "f", shift (left|right)(=\d+)?, bend (left|right)=\d+\]/.test(t));
  // the Inspector's Reverse; Delete
  await v.getByTestId('diagram-arrow-reverse').click();
  text = await settled(v, 'reversed', (t) => !t.includes('A \\arrow[rd, "f"'));
  assert.equal((await dg(v)).selection?.kind, 'arrow');
  await v.getByTestId('picture-canvas').focus();
  await v.keyboard.press('Delete');
  text = await settled(v, 'removed', (t) => !t.includes('"f"'));
  await applyAndUndo(v, before, (t) => t.includes('\\arrow[u]') && !t.includes('"f"'));
});

test('labels and styles: L, \', a label typed over and dragged along; the pickers, crossing over, colour; a 2-cell; Apply, one Undo', async () => {
  await fresh();
  const before = await paper();
  const v = await openDiagram('\\arrow[r, "f"]');
  await v.mouse.click(...xy(await at(v, 'arrow', 0)));
  await waitUntil('arrow 0', async () => (await dg(v)).selection?.index === 0, 5000);
  // L: a new label, typed at once
  await v.getByTestId('picture-canvas').focus();
  await v.keyboard.press('l');
  await waitUntil('the label field', async () => (await dg(v)).field === '', 5000);
  await v.keyboard.type('u');
  await v.keyboard.press('Enter');
  let text = await settled(v, 'a label added', (t) => t.includes('\\arrow[r, "f", "u"]'));
  // ': the first label to the other side
  await v.getByTestId('picture-canvas').focus();
  await v.keyboard.press("'");
  text = await settled(v, 'flipped', (t) => t.includes('\\arrow[r, "f"\', "u"]'));
  // the label double-clicked: typed over in place
  await waitUntil('its handle', async () => (await handle(v, 'label:0')) !== null, 5000);
  await v.mouse.dblclick(...xy(await handle(v, 'label:0')));
  await waitUntil('the label field', async () => (await dg(v)).field === 'f', 5000);
  await v.keyboard.type('\\varphi');
  await v.keyboard.press('Enter');
  text = await settled(v, 'typed over', (t) => t.includes('\\arrow[r, "\\varphi"\', "u"]'));
  // dragged along the arrow: near its start
  await waitUntil('its handle', async () => (await handle(v, 'label:0')) !== null, 5000);
  const l0 = await handle(v, 'label:0');
  const near = await along(v, 0.25);
  await drag(v, l0, near);
  text = await settled(v, 'moved along', (t) => /"\\varphi"' (near start|\{pos=0\.[0-9]+\})/.test(t));
  // the pickers, crossing over, colour
  await v.getByTestId('diagram-arrow-head-field').selectOption('two heads');
  text = await settled(v, 'two heads', (t) => /\\arrow\[r, [^\]]*two heads\]/.test(t));
  await v.getByTestId('diagram-arrow-line-field').selectOption('dashed');
  text = await settled(v, 'dashed', (t) => /\\arrow\[r, [^\]]*dashed/.test(t));
  await v.getByTestId('diagram-arrow-crossing-field').check();
  text = await settled(v, 'crossing over', (t) => t.includes('crossing over'));
  await v.getByTestId('diagram-arrow-colour-field').click();
  await v.getByTestId('diagram-arrow-colour-field-pop').locator('.tp-sw[data-value="red"]').click();
  text = await settled(v, 'red', (t) => /\\arrow\[r, [^\]]*red/.test(t));
  // the Arrow tool from one arrow's middle to another's: a 2-cell
  await v.getByTestId('picture-diagram-tool-arrow').click();
  await drag(v, await at(v, 'arrow', 0), await at(v, 'arrow', 3));
  text = await settled(v, 'a 2-cell', (t) => /\\arrow\[Rightarrow, from=[^,]+, to=/.test(t));
  await applyAndUndo(v, before, (t) => t.includes('Rightarrow') && t.includes('two heads'));
});

test('insert: Insert → Commutative Diagram… in a paper without tikz-cd; typeset before Apply; Apply adds the package and the display, one Undo takes both', async () => {
  // a paper of its own, without tikz or tikz-cd, in a second application
  const project = path.join(tmp, 'plain');
  await mkdir(project);
  const plain = '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\nBefore the diagram.\n\nAfter it.\n\\end{document}\n';
  await writeFile(path.join(project, 'main.tex'), plain);
  const b = await App.launch({ userData: path.join(tmp, 'user-data-2'), settings: { editor: { autosave: 'off', spellcheck: false } }, warmFormats: true });
  try {
    await b.path('open-folder', project);
    await b.clickMenu('open-folder');
    const text = (): Promise<string> => ed(b.page, (e) => e.text());
    await waitUntil('main.tex in the editor', async () => (await ed(b.page, (e) => e.file())) === 'main.tex', 60_000);
    await waitUntil('typeset', async () => (await b.page.getByTestId('status-phase').first().getAttribute('data-phase')) === 'settled', 90_000);
    const at = plain.indexOf('\n\nAfter') + 1;
    await ed(b.page, (e, x: number) => e.select(x), at);
    await b.clickMenu('cmd:insert.diagram');
    await b.page.getByTestId('diagram-gallery').waitFor({ timeout: 10_000 });
    assert.equal(await b.page.getByTestId('diagram-gallery').locator('button').count(), 5);
    await b.page.getByTestId('diagram-template-square').click();
    const wins = (): Page[] => b.app.windows().filter((x) => !x.isClosed() && x.url().endsWith('/picture.html'));
    await waitUntil('a picture window', () => wins().length === 1, 15_000);
    const v = wins()[0]!;
    await v.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
    assert.match(await v.title(), /^New diagram — main\.tex$/);
    assert.match((await v.getByTestId('picture-fresh').textContent()) ?? '', /^A new diagram: Apply puts it at the cursor/);
    // the template, the first cell's text selected; typeset with tikz-cd the paper does not load
    assert.match(await pp(v, (x) => x.text()), /^\\begin\{tikzcd\}\n {2}A \\arrow\[r\] \\arrow\[d\] & B \\arrow\[d\] \\\\\n {2}C \\arrow\[r\] & D\n\\end\{tikzcd\}$/);
    assert.equal(await selectedText(v), 'A');
    await typesetNow(v);
    await waitUntil('read as a diagram', async () => (await dg(v)).mode === 'editable', 15_000);
    const d = await dg(v);
    assert.equal(d.chip, 'commutative diagram, 2 × 2');
    assert.deepEqual(d.selection, { kind: 'cell', row: 1, column: 1 });
    assert.equal(d.arrows.length, 4);
    assert.ok(d.arrows.every((x) => x.status === 'editable' && x.drawn), JSON.stringify(d.arrows));
    // typed over in the source pane, then Apply
    const s = await pp(v, (x) => x.sourceSelection());
    await pp(v, (x, y: [number, number]) => x.type(y[0], y[1], 'X'), [s.from, s.to]);
    await typesetNow(v);
    await v.getByTestId('picture-apply').click();
    await waitUntil('applied', async () => (await text()).includes('\\usepackage{tikz-cd}'), 10_000);
    // (the indent is the editor's unit: compared without it)
    assert.equal(
      (await text()).replace(/^[ \t]+/gm, ''),
      plain
        .replace('\\usepackage{amsmath}\n', '\\usepackage{amsmath}\n\\usepackage{tikz-cd}\n')
        .replace('\n\nAfter', '\n\\[\n\\begin{tikzcd}\nX \\arrow[r] \\arrow[d] & B \\arrow[d] \\\\\nC \\arrow[r] & D\n\\end{tikzcd}\n\\]\nAfter'),
    );
    // the link is the diagram: a later Apply replaces it alone
    await waitUntil('not new any more', async () => (await v.getByTestId('picture-fresh').isHidden()), 5000);
    await b.page.getByTestId('editor-text').focus();
    await b.page.keyboard.press('Meta+z');
    await waitUntil('undone in one step', async () => (await text()) === plain, 5000);
  } finally {
    await b.close().catch(() => undefined);
  }
});
