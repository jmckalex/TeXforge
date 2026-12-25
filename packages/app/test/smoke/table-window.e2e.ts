/**
 * The table window in the real application (docs/25 §5; main/table-window.ts, src/table/,
 * renderer/table-links.ts): hidden windows, scratch user data, a made-up paper with tables.
 *
 *   open       the cursor in a table, Edit → Table → Edit Table: a window of its own (its own
 *              preload), the table typeset in the paper, its cells over it confirmed by TeX; the
 *              paper's table tinted; outside a table, no window
 *   select     a click on a cell selects it; ⇧-click a range; a column's strip the column; arrows
 *              and Tab move; the source grid has the same selection
 *   type       a key typed edits the cell in a field over it, typeset again as one types; Return
 *              writes it (one Undo), Esc does not
 *   sheet      rows inserted (as many as selected), a column deleted, sorted, filled down, a TSV
 *              block pasted, a column dragged to another place, find and replace in the cells;
 *              each one Undo
 *   borders    a preset previewed and set (\hline, \cline, |); booktabs' rules in a booktabs
 *              table; the painter; the packages a thick rule needs, added on Apply
 *   apply      Apply: the paper has the text, the packages in the preamble, one Undo in the main
 *              window takes both back, and the window follows
 *   structure  cells merged (\multicolumn), bold and turned headers, a cell's colour, stripes, the
 *              caption's text and side, a note (threeparttable), typeset with the packages they
 *              need; a text that would break a cell is not written; Rename Everywhere opens the
 *              main window's Rename for the label
 *   import     a CSV file chosen (main reads it) goes in at the selection; Export writes CSV
 *   long       a longtable: the paper's pages, its cells in the source grid
 *   close      Close with edits not applied asks; the session goes with the window
 *
 *   npm run e2e:table-window -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test as run } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';
import { TABLE_EDITOR } from '../../src/shared/features.ts';

// the table editor is held back from this release (src/shared/features.ts): its tests wait for it
const test = (name: string, fn: () => Promise<void>): void => {
  run(name, { skip: TABLE_EDITOR ? false : 'the table editor is off (src/shared/features.ts)' }, fn);
};

let tmp = '';
let a: App;

const PAPER = String.raw`\documentclass{article}
\usepackage{booktabs}
\begin{document}
A paper with tables.

\begin{table}[h]
\centering
\begin{tabular}{lrr}
\hline
Name & Count & Mass \\
\hline
Beta & 7 & 2.5 \\
Alpha & 12 & 1.25 \\
Gamma & 3 & 10.0 \\
\hline
\end{tabular}
\caption{Some counts.}\label{tab:counts}
\end{table}

Between the tables.

\begin{tabular}{ll}
\toprule
Key & Value \\
\midrule
a & one \\
b & two \\
\bottomrule
\end{tabular}

The end.
\end{document}
`;

const LONG = String.raw`\documentclass{article}
\usepackage{longtable}
\begin{document}
A long table.

\begin{longtable}{ll}
\hline
Head & Value \\
\hline
\endhead
r1 & 1 \\
r2 & 2 \\
r3 & 3 \\
\end{longtable}

After it.
\end{document}
`;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const ed = <T>(p: Page, fn: (e: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

interface Range {
  top: number;
  left: number;
  bottom: number;
  right: number;
}
interface Probe {
  text(): string;
  base(): string;
  view(): string;
  selection(): { anchor: { row: number; col: number }; active: { row: number; col: number }; ranges: Range[] };
  editing(): { row: number; col: number; value: string } | null;
  confirmed(): boolean;
  why(): string | null;
  typesetText(): string | null;
  current(): boolean;
  cells(): Array<{ key: string; rect: number[] }>;
  cellClient(row: number, col: number): { x: number; y: number } | null;
  stripClient(kind: 'row' | 'column', index: number): { x: number; y: number } | null;
  edgeClient(col: number): { x: number; y: number } | null;
  measures(): Array<{ col: number; box: number; content: number; paragraph: number | null }> | null;
  cellBox(row: number, col: number): { left: number; top: number; width: number; height: number } | null;
  rows(): number;
  columns(): number;
  needs(): string[];
  lastResult(): { id: number; outcome: string; pages: number; long: boolean } | null;
  menu(): Record<string, boolean>;
  dirty(): boolean;
  matches(): Array<{ row: number; col: number }>;
  painter(): boolean;
  preview(): number;
  run(c: string): void;
  select(r: Range): void;
  undo(): void;
}
const tp = <T>(p: Page, fn: (x: Probe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.evaluate(new Function('x', `return (${fn.toString()})(window.texforgeTable, x);`) as (x: unknown) => T, arg) as Promise<T>;

const tableWindows = (): Page[] => a.app.windows().filter((w) => !w.isClosed() && w.url().endsWith('/table.html'));
const counts = (): Promise<{ windows: number; sessions: number }> =>
  a.app.evaluate(() => {
    const g = (globalThis as unknown as { texforgeTables: { windows(): number; sessions(): number } }).texforgeTables;
    return { windows: g.windows(), sessions: g.sessions() };
  });

const paper = (): Promise<string> => ed(a.page, (e) => e.text());

async function cursorAt(needle: string, after = ''): Promise<void> {
  const t = await paper();
  const at = t.indexOf(needle, after ? t.indexOf(after) : 0);
  assert.ok(at >= 0, needle);
  await ed(a.page, (e, x: number) => e.select(x), at + needle.length);
}

async function current(p: Page): Promise<void> {
  await waitUntil('typeset as the window has it', () => tp(p, (x) => x.current()), 60_000);
}

async function confirmed(p: Page): Promise<void> {
  await current(p);
  await waitUntil('cells confirmed', () => tp(p, (x) => x.confirmed()), 20_000);
}

/** A key pressed in the table window, as the system gives it (main reads the window's keys first). */
async function key(title: string, keyCode: string, modifiers: string[] = []): Promise<void> {
  await a.app.evaluate(({ BrowserWindow }, [t, k, m]) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.getTitle().startsWith(t as string))!;
    w.webContents.sendInputEvent({ type: 'keyDown', keyCode: k as string, modifiers: m as never });
    w.webContents.sendInputEvent({ type: 'keyUp', keyCode: k as string, modifiers: m as never });
  }, [title, keyCode, modifiers] as const);
}

let w: Page;

before(async () => {
  if (!TABLE_EDITOR) return;
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-table-')));
  const project = path.join(tmp, 'paper');
  await mkdir(project);
  await writeFile(path.join(project, 'main.tex'), PAPER);
  await writeFile(path.join(project, 'long.tex'), LONG);
  await writeFile(path.join(tmp, 'data.csv'), 'x,y\n1,2\n3,4\n');
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', spellcheck: false } }, warmFormats: true });
  await a.path('open-folder', project);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await ed(a.page, (e) => e.file())) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('open: Edit Table shows the table at the cursor, typeset in the paper, its cells confirmed', async () => {
  const item = await a.menuItem('cmd:table.edit-window');
  assert.equal(item?.label, 'Edit Table');
  await cursorAt('A paper with');
  await a.clickMenu('cmd:table.edit-window');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(tableWindows().length, 0);

  await cursorAt('Alpha &');
  await a.clickMenu('cmd:table.edit-window');
  await waitUntil('a table window', () => tableWindows().length === 1, 15_000);
  w = tableWindows()[0]!;
  await w.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 90_000 });
  assert.equal(await w.title(), 'Table: tab:counts — main.tex');
  const shape = await w.evaluate(() => ({ table: typeof (window as unknown as { table?: unknown }).table, texforge: typeof (window as unknown as { texforge?: unknown }).texforge }));
  assert.deepEqual(shape, { table: 'object', texforge: 'undefined' });
  await confirmed(w);
  // the float is the link: its caption and label are the window's
  assert.ok((await tp(w, (x) => x.text())).startsWith('\\begin{table}[h]'));
  assert.equal(await tp(w, (x) => x.rows()), 4);
  assert.equal(await tp(w, (x) => x.columns()), 3);
  assert.equal((await tp(w, (x) => x.cells())).length, 12);
  assert.ok((await a.page.locator('.cm-tf-table-link').count()) > 0, 'the paper’s table tinted');
  assert.ok((await a.page.locator('.cm-tf-table-mark').count()) > 0, 'a gutter mark');
  assert.deepEqual(await counts(), { windows: 1, sessions: 1 });
});

test('select: a click, a ⇧-click, a column strip, the arrows and Tab; the grid shares the selection', async () => {
  const c = (await tp(w, (x) => x.cellClient(2, 0)))!;
  await w.mouse.click(c.x, c.y);
  assert.deepEqual((await tp(w, (x) => x.selection())).active, { row: 2, col: 0 });
  const d = (await tp(w, (x) => x.cellClient(3, 2)))!;
  await w.keyboard.down('Shift');
  await w.mouse.click(d.x, d.y);
  await w.keyboard.up('Shift');
  assert.deepEqual((await tp(w, (x) => x.selection())).ranges, [{ top: 2, left: 0, bottom: 3, right: 2 }]);
  const s = (await tp(w, (x) => x.stripClient('column', 1)))!;
  const hit = await w.evaluate((p) => { const e = document.elementFromPoint(p.x, p.y); return e ? `${e.tagName}.${e.getAttribute('class')} in ${e.parentElement?.tagName}.${e.parentElement?.getAttribute('class')}` : 'none'; }, s);
  await w.mouse.click(s.x, s.y);
  assert.deepEqual((await tp(w, (x) => x.selection())).ranges, [{ top: 0, left: 1, bottom: 3, right: 1 }], hit);
  await w.mouse.click(c.x, c.y);
  await w.keyboard.press('ArrowRight');
  await w.keyboard.press('ArrowDown');
  assert.deepEqual((await tp(w, (x) => x.selection())).active, { row: 3, col: 1 });
  await w.keyboard.press('Tab');
  assert.deepEqual((await tp(w, (x) => x.selection())).active, { row: 3, col: 2 });
  await w.keyboard.press('Shift+Tab');
  await w.keyboard.press('Shift+Tab');
  assert.deepEqual((await tp(w, (x) => x.selection())).active, { row: 3, col: 0 });
  // the source grid: the same cell is the active one
  await w.getByTestId('table-view-grid').click();
  assert.equal(await w.locator('.tt-sg td.active').textContent(), 'Gamma');
  await w.locator('.tt-sg td[data-row="1"][data-col="1"]').click();
  assert.deepEqual((await tp(w, (x) => x.selection())).active, { row: 1, col: 1 });
  await w.getByTestId('table-view-typeset').click();
});

test('type: a key edits the cell in place, typeset as one types; Return writes it, Esc does not', async () => {
  const c = (await tp(w, (x) => x.cellClient(1, 1)))!;
  await w.mouse.click(c.x, c.y);
  await w.keyboard.type('70');
  assert.deepEqual(await tp(w, (x) => x.editing()), { row: 1, col: 1, value: '70' });
  await waitUntil('typeset with the field’s text', async () => (await tp(w, (x) => x.typesetText()))?.includes('Beta & 70 &') ?? false, 30_000);
  // not in the working copy until Return
  assert.ok(!(await tp(w, (x) => x.text())).includes('Beta & 70'));
  await w.keyboard.press('Enter');
  assert.ok((await tp(w, (x) => x.text())).includes('Beta & 70 & 2.5'));
  assert.deepEqual((await tp(w, (x) => x.selection())).active, { row: 2, col: 1 });
  assert.equal(await tp(w, (x) => x.dirty()), true);
  // Esc leaves the cell as it was
  await w.keyboard.type('99');
  await w.keyboard.press('Escape');
  assert.ok(!(await tp(w, (x) => x.text())).includes('99'));
  // one Undo takes the edit back
  await key('Table:', 'z', ['meta']);
  await waitUntil('undone', async () => (await tp(w, (x) => x.text())).includes('Beta & 7 & 2.5'), 5000);
  await confirmed(w);
});

test('sheet: insert, delete, sort, fill, paste, move, find and replace; each one Undo', async () => {
  const text = (): Promise<string> => tp(w, (x) => x.text());
  const start = await text();
  // two rows selected: two rows inserted above
  await tp(w, (x) => x.select({ top: 1, left: 0, bottom: 2, right: 2 }));
  await tp(w, (x) => x.run('insert-row-above'));
  assert.equal(await tp(w, (x) => x.rows()), 6);
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  // sort by Count, descending (the header stays)
  await tp(w, (x) => x.select({ top: 1, left: 1, bottom: 1, right: 1 }));
  await tp(w, (x) => x.run('sort-descending'));
  const sorted = await text();
  assert.ok(sorted.indexOf('Alpha') < sorted.indexOf('Beta') && sorted.indexOf('Beta') < sorted.indexOf('Gamma'), sorted);
  assert.ok(sorted.indexOf('Name') < sorted.indexOf('Alpha'));
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  // fill down
  await tp(w, (x) => x.select({ top: 1, left: 2, bottom: 3, right: 2 }));
  await key('Table:', 'd', ['meta']);
  await waitUntil('filled', async () => (await text()).includes('Gamma & 3 & 2.5'), 5000);
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  // delete a column
  await tp(w, (x) => x.select({ top: 0, left: 2, bottom: 3, right: 2 }));
  await tp(w, (x) => x.run('delete-columns'));
  assert.equal(await tp(w, (x) => x.columns()), 2);
  assert.ok((await text()).includes('{lr}'));
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  // paste a block of TSV at a cell
  await tp(w, (x) => x.select({ top: 2, left: 1, bottom: 2, right: 1 }));
  await w.getByTestId('table-views').focus();
  await w.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/plain', '40\t4.5\n30\t3.5\n');
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
  });
  await waitUntil('pasted', async () => (await text()).includes('Alpha & 40 & 4.5') && (await text()).includes('Gamma & 30 & 3.5'), 5000);
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  // a column dragged by its strip to the front: the spec and every row
  await confirmed(w);
  await tp(w, (x) => x.select({ top: 0, left: 0, bottom: 0, right: 0 }));
  const from = (await tp(w, (x) => x.stripClient('column', 2)))!;
  const to = (await tp(w, (x) => x.stripClient('column', 0)))!;
  await w.mouse.move(from.x, from.y);
  await w.mouse.down();
  await w.mouse.move(from.x - 20, from.y, { steps: 4 });
  await w.mouse.move(to.x - 30, to.y, { steps: 6 });
  await w.mouse.up();
  await waitUntil('moved', async () => (await text()).includes('{rlr}') && (await text()).includes('Mass & Name & Count'), 5000);
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  // find and replace in the cells (one cell selected: the whole table)
  await tp(w, (x) => x.select({ top: 0, left: 0, bottom: 0, right: 0 }));
  await tp(w, (x) => x.run('replace'));
  await w.getByTestId('table-find-query').fill('a');
  await waitUntil('matches', async () => (await tp(w, (x) => x.matches())).length > 0, 2000);
  await w.getByTestId('table-replace-query').fill('A');
  await w.getByTestId('table-replace-all').click();
  assert.ok((await text()).includes('NAme'), await text());
  assert.ok((await text()).includes('\\begin{tabular}{lrr}'), 'the spec is not a cell');
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  await w.keyboard.press('Escape');
  await confirmed(w);
});

test('borders: a preset previewed then set; the painter; a thick rule needs makecell', async () => {
  const text = (): Promise<string> => tp(w, (x) => x.text());
  const start = await text();
  await tp(w, (x) => x.select({ top: 1, left: 0, bottom: 3, right: 2 }));
  await w.getByTestId('table-borders-menu').click();
  await w.locator('[data-preset="inside-h"]').hover();
  assert.ok((await tp(w, (x) => x.preview())) > 0, 'the edges it would set drawn');
  await w.locator('[data-preset="inside-h"]').click();
  await waitUntil('inside rules', async () => ((await text()).match(/\\hline/g) ?? []).length > (start.match(/\\hline/g) ?? []).length, 5000);
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  // all borders: verticals in the spec
  await tp(w, (x) => x.select({ top: 0, left: 0, bottom: 3, right: 2 }));
  await tp(w, (x) => x.run('border-all'));
  assert.match(await text(), /\{\|l\|r\|r\|\}/);
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  await confirmed(w);
  // the painter: the edge under the pointer, the bottom of Beta's cell, given a line
  await tp(w, (x) => x.run('border-painter'));
  assert.equal(await tp(w, (x) => x.painter()), true);
  const b = (await tp(w, (x) => x.cellBox(1, 0)))!;
  await w.mouse.move(b.left + b.width / 2, b.top + b.height - 1);
  assert.ok((await tp(w, (x) => x.preview())) > 0, 'the edge drawn under the pointer');
  await w.mouse.click(b.left + b.width / 2, b.top + b.height - 1);
  await waitUntil('a partial rule', async () => (await text()).includes('\\cline{1-1}'), 5000);
  await tp(w, (x) => x.run('border-painter'));
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  await confirmed(w);
});

test('apply: the paper has the text; one Undo in the main window takes it back, and the window follows', async () => {
  const c = (await tp(w, (x) => x.cellClient(3, 0)))!;
  await w.mouse.click(c.x, c.y);
  await w.keyboard.type('Delta');
  await w.keyboard.press('Enter');
  await key('Table:', 's', ['meta']);
  await waitUntil('the paper changed', async () => (await paper()).includes('Delta & 3 & 10.0'), 10_000);
  await waitUntil('nothing pending', async () => !(await tp(w, (x) => x.dirty())), 10_000);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone in one step', async () => (await paper()) === PAPER, 5000);
  await waitUntil('the window follows', async () => (await tp(w, (x) => x.text())).includes('Gamma & 3'), 15_000);
  await waitUntil('nothing pending', async () => !(await tp(w, (x) => x.dirty())), 10_000);
  // a thick box needs makecell's \Xhline: typeset with it before Apply, in the preamble on Apply, in the same Undo
  await tp(w, (x) => x.select({ top: 0, left: 0, bottom: 3, right: 2 }));
  await tp(w, (x) => x.run('border-thick-box'));
  const needs = await tp(w, (x) => x.needs());
  assert.ok(needs.length > 0, 'packages asked for');
  await current(w);
  assert.equal((await tp(w, (x) => x.lastResult()))?.outcome, 'ok');
  await key('Table:', 's', ['meta']);
  await waitUntil('applied with the packages', async () => {
    const p = await paper();
    return p !== PAPER && needs.every((n) => p.includes(n === 'xcolor' ? '\\usepackage[table]{xcolor}' : `\\usepackage{${n}}`));
  }, 10_000);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+z');
  await waitUntil('both undone in one step', async () => (await paper()) === PAPER, 5000);
  await waitUntil('the window follows again', async () => !(await tp(w, (x) => x.dirty())), 15_000);
});

test('booktabs and a second window: booktabs’ rules, verticals said to go against them; asked again, no third', async () => {
  await cursorAt('a & one');
  await a.clickMenu('cmd:table.edit-window');
  await waitUntil('two table windows', () => tableWindows().length === 2, 15_000);
  const second = tableWindows().find((p) => p !== w)!;
  await second.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 60_000 });
  assert.match(await second.title(), /^Table: line \d+ — main\.tex$/);
  await confirmed(second);
  const start = await tp(second, (x) => x.text());
  await tp(second, (x) => x.select({ top: 0, left: 0, bottom: 2, right: 1 }));
  await tp(second, (x) => x.run('border-inside-h'));
  const t = await tp(second, (x) => x.text());
  assert.ok((t.match(/\\midrule/g) ?? []).length >= 2, t);
  assert.ok(!t.includes('\\hline'), 'no \\hline in a booktabs table');
  await tp(second, (x) => x.undo());
  await tp(second, (x) => x.run('border-all'));
  await waitUntil('said', async () => /booktabs/.test((await second.getByTestId('table-notice').textContent()) ?? ''), 5000);
  await tp(second, (x) => x.undo());
  assert.equal(await tp(second, (x) => x.text()), start);
  // asked again for the same table: its window comes forward, no third
  await cursorAt('b & two');
  await a.clickMenu('cmd:table.edit-window');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(tableWindows().length, 2);
  assert.deepEqual(await counts(), { windows: 2, sessions: 2 });
  await second.close();
  await waitUntil('its session gone', async () => (await counts()).sessions === 1, 5000);
});

test('structure: merge, bold, turn, colour, stripes, caption, a note; a breaking text refused; Rename Everywhere', async () => {
  await confirmed(w);
  const start = await tp(w, (x) => x.text());
  const text = (): Promise<string> => tp(w, (x) => x.text());
  // Merge Cells over two cells of a row: one \multicolumn (structure.ts mergeRange)
  await tp(w, (x) => x.select({ top: 0, left: 1, bottom: 0, right: 2 }));
  await tp(w, (x) => x.run('merge'));
  assert.match(await text(), /\\multicolumn\{2\}\{r\}\{Count Mass\}/);
  await tp(w, (x) => x.undo());
  // Bold on the header row, checked in the menu; again takes it away
  await tp(w, (x) => x.select({ top: 0, left: 0, bottom: 0, right: 2 }));
  await tp(w, (x) => x.run('bold'));
  assert.ok((await text()).includes('\\textbf{Name} & \\textbf{Count} & \\textbf{Mass}'), await text());
  assert.equal((await tp(w, (x) => x.menu())).bold, true);
  assert.equal(await w.getByTestId('table-tool-bold').getAttribute('aria-pressed'), 'true');
  await tp(w, (x) => x.run('bold'));
  assert.equal(await text(), start);
  // a turned header needs graphicx: typeset with it
  await tp(w, (x) => x.select({ top: 0, left: 1, bottom: 0, right: 1 }));
  await tp(w, (x) => x.run('turn'));
  assert.ok((await text()).includes('\\rotatebox{90}{Count}'));
  assert.ok((await tp(w, (x) => x.needs())).includes('graphicx'));
  await current(w);
  assert.equal((await tp(w, (x) => x.lastResult()))?.outcome, 'ok');
  await tp(w, (x) => x.undo());
  // a cell's colour, typed in the Inspector's field (Cell Colour… focuses it)
  await tp(w, (x) => x.select({ top: 1, left: 0, bottom: 1, right: 0 }));
  await tp(w, (x) => x.run('cell-colour'));
  const colour = w.getByTestId('table-inspector-cell-colour');
  await waitUntil('the colour field focused', () => colour.evaluate((el) => document.activeElement === el), 5000);
  await colour.fill('red!20');
  await colour.press('Enter');
  await waitUntil('coloured', async () => /\\cellcolor\{red!20\}\s*Beta/.test(await text()), 5000);
  assert.ok((await tp(w, (x) => x.needs())).includes('xcolor'));
  await current(w);
  assert.equal((await tp(w, (x) => x.lastResult()))?.outcome, 'ok');
  await tp(w, (x) => x.undo());
  // stripes before the table, and gone again
  await tp(w, (x) => x.run('stripes'));
  assert.match(await text(), /\\rowcolors\{\d+\}\{[^}]*\}\{[^}]*\}\s*\n?\s*\\begin\{tabular\}/);
  assert.equal((await tp(w, (x) => x.menu())).stripes, true);
  await tp(w, (x) => x.run('stripes'));
  assert.equal(await text(), start);
  // the caption's text, then above the table
  await tp(w, (x) => x.run('caption'));
  const caption = w.getByTestId('table-inspector-caption');
  await waitUntil('the caption field focused', () => caption.evaluate((el) => document.activeElement === el), 5000);
  assert.equal(await caption.inputValue(), 'Some counts.');
  await caption.fill('Counts and masses.');
  await caption.press('Enter');
  await waitUntil('captioned', async () => (await text()).includes('\\caption{Counts and masses.}\\label{tab:counts}'), 5000);
  await w.getByTestId('table-inspector-caption-above').click();
  await waitUntil('above', async () => {
    const t = await text();
    return t.indexOf('\\caption{Counts') >= 0 && t.indexOf('\\caption{Counts') < t.indexOf('\\begin{tabular}');
  }, 5000);
  await tp(w, (x) => x.undo());
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  // a note: threeparttable round the tabular, the marker in the cell, typeset
  await tp(w, (x) => x.select({ top: 1, left: 1, bottom: 1, right: 1 }));
  await tp(w, (x) => x.run('add-note'));
  const note = w.getByTestId('table-inspector-note');
  await waitUntil('the note field focused', () => note.evaluate((el) => document.activeElement === el), 5000);
  await note.fill('Estimated.');
  await note.press('Enter');
  await waitUntil('a note', async () => {
    const t = await text();
    return t.includes('\\begin{threeparttable}') && t.includes('7\\tnote{a}') && /\\item\s*\[a\]\s*Estimated\./.test(t);
  }, 5000);
  assert.ok((await tp(w, (x) => x.needs())).includes('threeparttable'));
  await current(w);
  assert.equal((await tp(w, (x) => x.lastResult()))?.outcome, 'ok');
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  // a text that would break the table is not written; the notice offers it again
  const c = (await tp(w, (x) => x.cellClient(2, 0)))!;
  await w.mouse.click(c.x, c.y);
  await w.keyboard.type('{Alpha');
  await w.keyboard.press('Enter');
  await w.getByTestId('table-edit-again').waitFor({ state: 'visible', timeout: 5000 });
  assert.match((await w.getByTestId('table-notice').textContent()) ?? '', /Not written/);
  // the typesetting of the text typed (TeX's error) does not take the refusal's place
  await waitUntil('the typed text typeset', () => tp(w, (x) => x.lastResult()?.outcome === 'error'), 3000).catch(() => undefined);
  assert.match((await w.getByTestId('table-notice').textContent()) ?? '', /Not written/);

  assert.equal(await text(), start);
  await w.getByTestId('table-edit-again').click();
  assert.equal((await tp(w, (x) => x.editing()))?.value, '{Alpha');
  await w.keyboard.press('Escape');
  // Rename Everywhere: the main window's Rename, for the label, the new key in its field
  await w.getByTestId('table-tab-table').click();
  const label = w.getByTestId('table-inspector-label');
  assert.equal(await label.inputValue(), 'tab:counts');
  await label.fill('tab:numbers');
  await w.getByTestId('table-inspector-label-rename').click();
  await a.page.getByTestId('rename-dialog').waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await a.page.getByTestId('rename-old').innerText(), 'tab:counts');
  assert.equal(await a.page.getByTestId('rename-key-input').inputValue(), 'tab:numbers');
  await a.page.getByTestId('rename-cancel').click();
  assert.equal(await text(), start);
  assert.equal(await tp(w, (x) => x.dirty()), false);
  await w.getByTestId('table-tab-cell').click();
});

test('layout: a column edge dragged to a width; Fit to Line; spacing; Landscape; Split and Join', async () => {
  await confirmed(w);
  const start = await tp(w, (x) => x.text());
  const text = (): Promise<string> => tp(w, (x) => x.text());
  // the first column's right edge, dragged right: a paragraph column that wide, in cm (stage 7 dragColumnWidth)
  const before = await tp(w, (x) => x.measures());
  assert.ok(before && before.length === 3, JSON.stringify(before));
  const edge = await tp(w, (x) => x.edgeClient(0));
  assert.ok(edge, 'the first column’s edge');
  await w.mouse.move(edge.x, edge.y);
  await w.mouse.down();
  await w.mouse.move(edge.x + 30, edge.y, { steps: 6 });
  await waitUntil('the edge’s line drawn', () => w.getByTestId('table-edge-line').count().then((n) => n === 1), 5000);
  await w.mouse.up();
  await waitUntil('a width written', async () => /\\begin\{tabular\}\{>\{\\raggedright\\arraybackslash\}p\{[\d.]+cm\}rr\}/.test(await text()), 5000);
  assert.ok((await tp(w, (x) => x.needs())).includes('array'));
  await current(w);
  assert.equal((await tp(w, (x) => x.lastResult()))?.outcome, 'ok');
  await confirmed(w);
  // the column came out wider than it was
  const after = await tp(w, (x) => x.measures());
  assert.ok(after && after[0]!.box > before[0]!.box + 10, `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  // Fit to Line from the toolbar's Layout popup: tabularx recommended, \resizebox discouraged
  await w.getByTestId('table-tool-layout').click();
  await w.getByTestId('table-layout').waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await w.getByTestId('table-layout').innerText(), /Discouraged/);
  await w.getByTestId('table-fit-tabularx').click();
  await waitUntil('fitted', async () => /\\begin\{tabularx\}\{\\linewidth\}/.test(await text()), 5000);
  assert.ok((await tp(w, (x) => x.needs())).includes('tabularx'));
  assert.equal((await tp(w, (x) => x.menu())).fitted, true);
  await current(w);
  assert.equal((await tp(w, (x) => x.lastResult()))?.outcome, 'ok');
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  // \arraystretch in the Table Inspector, kept in the float
  await w.getByTestId('table-tab-table').click();
  const stretch = w.getByTestId('table-inspector-arraystretch');
  await stretch.fill('1.3');
  await stretch.press('Enter');
  await waitUntil('stretched', async () => /\\renewcommand\{?\\arraystretch\}?\{1\.3\}/.test(await text()), 5000);
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  await w.getByTestId('table-tab-cell').click();
  // Landscape: the float a sidewaystable (rotating)
  await tp(w, (x) => x.run('landscape'));
  assert.match(await text(), /\\begin\{sidewaystable\}/);
  assert.ok((await tp(w, (x) => x.needs())).includes('rotating'));
  assert.equal((await tp(w, (x) => x.menu())).landscape, true);
  await tp(w, (x) => x.undo());
  // Split Table…: the key column in both, the last column in the second table; Join puts them back
  await tp(w, (x) => x.run('split-table'));
  await w.getByTestId('table-split').waitFor({ state: 'visible', timeout: 5000 });
  await w.getByTestId('table-split-ok').click();
  await waitUntil('two tables', async () => ((await text()).match(/\\begin\{tabular\}/g) ?? []).length === 2, 5000);
  assert.equal((await tp(w, (x) => x.menu())).two, true);
  assert.equal(await tp(w, (x) => x.columns()), 2);
  await tp(w, (x) => x.run('join-tables'));
  await waitUntil('one table', async () => ((await text()).match(/\\begin\{tabular\}/g) ?? []).length === 1, 5000);
  assert.equal(await tp(w, (x) => x.columns()), 3);
  await tp(w, (x) => x.undo());
  await tp(w, (x) => x.undo());
  assert.equal(await text(), start);
  assert.equal(await tp(w, (x) => x.dirty()), false);
});

test('import and export: a CSV file read by main goes in at the selection; the table written as CSV', async () => {
  await tp(w, (x) => x.select({ top: 1, left: 1, bottom: 1, right: 1 }));
  await a.path('import-table', path.join(tmp, 'data.csv'));
  await tp(w, (x) => x.run('import-delimited'));
  await waitUntil('imported', async () => (await tp(w, (x) => x.text())).includes('Beta & x & y'), 5000);
  await tp(w, (x) => x.undo());
  const out = path.join(tmp, 'out.csv');
  await a.path('export-table', out);
  await tp(w, (x) => x.run('export-csv'));
  await waitUntil('exported', async () => (await readFile(out, 'utf8').catch(() => '')).includes('Alpha,12,1.25'), 5000);
});

test('long: a longtable shows the paper’s pages; its cells are edited in the source grid', async () => {
  if (!(await a.page.locator('[data-testid="file-entry"][data-path="long.tex"]').isVisible())) await a.clickMenu('show-files');
  await a.page.locator('[data-testid="file-entry"][data-path="long.tex"]').click();
  await waitUntil('long.tex in the editor', async () => (await ed(a.page, (e) => e.file()).catch(() => null)) === 'long.tex', 30_000);
  const status = (name: string): Promise<string | null> => a.page.getByTestId(name).first().getAttribute(name === 'status-engine' ? 'data-document' : 'data-phase');
  await waitUntil('long.tex the document', async () => (await status('status-engine')) === 'long.tex', 30_000);
  await waitUntil('long.tex typeset', async () => (await status('status-phase')) === 'settled', 90_000);
  await cursorAt('r2 &');
  await a.clickMenu('cmd:table.edit-window');
  await waitUntil('a table window for it', () => tableWindows().some((p) => p !== w), 15_000);
  const lw = tableWindows().find((p) => p !== w)!;
  await lw.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 60_000 });
  await current(lw);
  const r = await tp(lw, (x) => x.lastResult());
  assert.equal(r?.long, true);
  assert.equal(await tp(lw, (x) => x.confirmed()), false);
  assert.match((await tp(lw, (x) => x.why())) ?? '', /longtable/);
  await lw.getByTestId('table-view-grid').click();
  await lw.locator('.tt-sg td[data-row="2"][data-col="1"]').dblclick();
  await lw.keyboard.type('twenty');
  await lw.keyboard.press('Enter');
  assert.ok((await tp(lw, (x) => x.text())).includes('r2 & twenty'));
  await a.answer('table-close', 1);
  await lw.close();
  await waitUntil('closed', () => tableWindows().length === 1, 5000);
  await a.answer('table-close', null);
  await a.page.locator('[data-testid="file-entry"][data-path="main.tex"]').click();
  await waitUntil('main.tex in the editor', async () => (await ed(a.page, (e) => e.file()).catch(() => null)) === 'main.tex', 30_000);
});

test('close: with edits not applied Close asks; the session goes with the window', async () => {
  const c = (await tp(w, (x) => x.cellClient(1, 0)))!;
  await w.mouse.click(c.x, c.y);
  await w.keyboard.type('Zeta');
  await w.keyboard.press('Enter');
  await a.answer('table-close', 2);
  await key('Table:', 'w', ['meta']);
  await waitUntil('asked', async () => (await a.prompts()).some((p) => p.purpose === 'table-close'), 5000);
  assert.equal(tableWindows().length, 1);
  await a.answer('table-close', 1);
  await key('Table:', 'w', ['meta']);
  await waitUntil('closed', () => tableWindows().length === 0, 5000);
  await waitUntil('its session gone', async () => (await counts()).sessions === 0, 5000);
  await waitUntil('the tint gone', async () => (await a.page.locator('.cm-tf-table-link').count()) === 0, 5000);
  assert.equal(await paper(), PAPER);
});
