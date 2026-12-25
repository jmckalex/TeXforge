/**
 * The table editor, stage 2 (docs/25 §4; editor assist/table-edit.ts), in the real application
 * against the real session, hidden: Insert → Table…'s gallery writes a booktabs table and adds
 * booktabs, one Undo taking both away; Tab between cells, a row added past the last; Edit →
 * Table's Insert Column, Sort Rows and Make It Publication Quality; a block pasted into cells and
 * an HTML table pasted outside one. Each is checked in the text, and the paper typesets after it
 * with no error.
 *
 *   npm run e2e:tables -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test as run } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, sleep, waitUntil } from './harness.ts';
import { TABLE_EDITOR } from '../../src/shared/features.ts';

// the table editor is held back from this release (src/shared/features.ts): its tests wait for it
const test = (name: string, fn: () => Promise<void>): void => {
  run(name, { skip: TABLE_EDITOR ? false : 'the table editor is off (src/shared/features.ts)' }, fn);
};

const MAIN = ['\\documentclass{article}', '\\begin{document}', 'Results.', '', '\\end{document}', ''].join('\n');

let tmp = '';
let userData = '';
let proj = '';
let a: App;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const text = (): Promise<string> => probe(a.page, (ed) => ed.text());
const phase = (): Promise<string | null> => a.page.getByTestId('status-phase').getAttribute('data-phase');
const epoch = async (): Promise<number> => Number(await a.page.getByTestId('status-phase').getAttribute('data-epoch'));
const marked = (): Promise<Array<{ line: number; severity: string; message: string }>> => probe(a.page, (ed) => ed.marked());
const selection = async (): Promise<{ from: number; to: number }> => {
  const s = await probe(a.page, (ed) => ed.selection());
  return { from: Math.min(s.anchor, s.head), to: Math.max(s.anchor, s.head) };
};

async function focusEditor(): Promise<void> {
  await a.page.getByTestId('editor-text').focus();
}

/** Replace the whole text (one input, as a paste would be). */
async function setText(s: string): Promise<void> {
  await focusEditor();
  await a.page.keyboard.press('Meta+a');
  await a.page.keyboard.insertText(s);
  await waitUntil('the new text', async () => (await text()) === s);
}

/** The cursor at `needle`'s start, or after it. */
async function cursorAt(needle: string, afterIt = false): Promise<void> {
  await focusEditor();
  const t = await text();
  const at = t.indexOf(needle);
  assert.ok(at >= 0, `“${needle}” in the editor`);
  const x = afterIt ? at + needle.length : at;
  await probe(a.page, (ed, p: number) => ed.select(p, p), x);
}

async function waitText(what: string, ok: (t: string) => boolean, timeout = 5000): Promise<string> {
  let t = '';
  await waitUntil(what, async () => ok((t = await text())), timeout);
  return t;
}

/** A run after `e0` settled, with no error marked in the source and no error count. */
async function typesetClean(e0: number, what: string): Promise<void> {
  await waitUntil(`${what}: typeset`, async () => (await phase()) === 'settled' && (await epoch()) > e0, 120_000);
  await sleep(1200); // past the error count's own pause
  const errors = (await marked()).filter((m) => m.severity === 'error');
  assert.deepEqual(errors, [], `${what}: no error marked`);
  assert.equal(await a.page.getByTestId('log-badge').isVisible(), false, `${what}: no error count`);
}

async function pasteData(data: { html?: string; text?: string }): Promise<void> {
  await a.page.getByTestId('editor-text').evaluate((el, d) => {
    const dt = new DataTransfer();
    if (d.text !== undefined) dt.setData('text/plain', d.text);
    if (d.html !== undefined) dt.setData('text/html', d.html);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, data);
}

before(async () => {
  if (!TABLE_EDITOR) return;
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-tables-')));
  userData = path.join(tmp, 'user-data');
  proj = path.join(tmp, 'paper');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  a = await App.launch({ userData, warmFormats: true, settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } } });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
  await waitUntil('first run settled', async () => (await phase()) === 'settled', 180_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('Insert → Table…: the gallery writes a booktabs table and adds booktabs; one Undo takes both away', async () => {
  await setText(MAIN);
  await cursorAt('Results.\n', true);
  const e0 = await epoch();
  await a.clickMenu('cmd:insert.table');
  await a.page.getByTestId('table-gallery').waitFor({ state: 'visible' });
  await a.page.getByTestId('gallery-style-booktabs').check();
  assert.equal(await a.page.getByTestId('gallery-float').isChecked(), true, 'Insert → Table… starts in a float');
  assert.equal(await a.page.getByTestId('gallery-caption-above').isChecked(), true, 'the caption above by default');
  await a.page.getByTestId('grid-3-2').hover();
  assert.equal(await a.page.getByTestId('grid-caption').innerText(), '3 × 2');
  await a.page.getByTestId('grid-3-2').click();
  const t = await waitText('the table', (s) => s.includes('\\begin{tabular}{ll}'));
  assert.ok(t.startsWith('\\documentclass{article}\n\\usepackage{booktabs}\n\\begin{document}'), `booktabs loaded:\n${t}`);
  const table = t.slice(t.indexOf('\\begin{table}'), t.indexOf('\\end{table}') + '\\end{table}'.length);
  assert.deepEqual(
    table.split('\n').map((l) => l.trim().replace(/\s+/g, ' ')),
    ['\\begin{table}[htbp]', '\\centering', '\\caption{}', '\\label{tab:}', '\\begin{tabular}{ll}', '\\toprule', '& \\\\', '\\midrule', '& \\\\', '& \\\\', '\\bottomrule', '\\end{tabular}', '\\end{table}'],
  );
  // the cursor in the caption, Tab to the label
  await a.page.keyboard.type('Yields');
  await a.page.keyboard.press('Tab');
  await a.page.keyboard.type('yields');
  await waitText('caption and label', (s) => s.includes('\\caption{Yields}') && s.includes('\\label{tab:yields}'));
  await a.page.keyboard.press('Escape');
  await typesetClean(e0, 'the new table');

  // a fresh table, then one Undo
  await setText(MAIN);
  await cursorAt('Results.\n', true);
  await a.clickMenu('cmd:insert.table');
  await a.page.getByTestId('grid-2-2').click();
  await waitText('the second table', (s) => s.includes('\\usepackage{booktabs}') && s.includes('\\begin{tabular}{ll}'));
  await a.page.keyboard.press('Escape');
  await a.page.keyboard.press('Meta+z');
  await waitText('one Undo: the table and the package gone', (s) => s === MAIN);
});

const GRID = [
  '\\documentclass{article}',
  '\\usepackage{booktabs}',
  '\\begin{document}',
  '\\begin{tabular}{lr}',
  '  \\toprule',
  '  Name & N \\\\',
  '  \\midrule',
  '  Oak & 12 \\\\',
  '  Ash & 3 \\\\',
  '  \\bottomrule',
  '\\end{tabular}',
  '\\end{document}',
  '',
].join('\n');

test('Tab between cells; past the last cell a new row', async () => {
  await setText(GRID);
  await cursorAt('Oak');
  await a.page.keyboard.press('Tab');
  let t = await text();
  let sel = await selection();
  assert.equal(t.slice(sel.from, sel.to), '12', 'Tab selects the next cell’s text');
  await a.page.keyboard.press('Tab');
  sel = await selection();
  assert.equal((await text()).slice(sel.from, sel.to), 'Ash', 'on to the next row');
  await a.page.keyboard.press('Shift+Tab');
  sel = await selection();
  assert.equal((await text()).slice(sel.from, sel.to), '12', '⇧Tab back');
  await a.page.keyboard.press('Tab');
  await a.page.keyboard.press('Tab');
  const e0 = await epoch();
  await a.page.keyboard.press('Tab');
  t = await waitText('a new row', (s) => s.includes('  Ash & 3 \\\\\n   & \\\\\n  \\bottomrule'));
  await a.page.keyboard.type('Fir');
  await a.page.keyboard.press('Tab');
  await a.page.keyboard.type('7');
  t = await waitText('the new row filled', (s) => s.includes('  Ash & 3 \\\\\n  Fir & 7 \\\\\n  \\bottomrule'));
  await typesetClean(e0, 'the row added by Tab');
  void t;
});

test('Edit → Table: Insert Column, Sort Rows', async () => {
  await setText(GRID);
  await cursorAt('12');
  let e0 = await epoch();
  await a.clickMenu('cmd:table.insert-column-right');
  // the cursor in the new cell, its blanks made so that typing keeps the spacing
  await waitText('a third column', (s) => s.includes('\\begin{tabular}{lrr}') && s.includes('  Name & N & \\\\') && s.includes('  Ash & 3 & \\\\'));
  await a.page.keyboard.type('x');
  await waitText('typed in the new cell', (s) => s.includes('  Oak & 12 & x \\\\'));
  await typesetClean(e0, 'the column inserted');

  await setText(GRID);
  await cursorAt('12');
  e0 = await epoch();
  await a.clickMenu('cmd:table.sort-ascending');
  await waitText('sorted by N', (s) => s.includes('  \\midrule\n  Ash & 3 \\\\\n  Oak & 12 \\\\\n  \\bottomrule'));
  const notice = a.page.locator('[data-testid="notice"][data-id="assist-table-edit"]');
  await notice.waitFor({ state: 'visible' });
  assert.match(await notice.innerText(), /Sorted 2 rows by column 2, as numbers, ascending; the header row stays\./);
  await typesetClean(e0, 'the rows sorted');
  await a.page.keyboard.press('Meta+z');
  await waitText('one Undo', (s) => s === GRID);
});

const HLINE = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\begin{tabular}{|l|r|}',
  '\\hline',
  'Name & N \\\\',
  '\\hline',
  'Oak & 12 \\\\',
  '\\hline',
  'Ash & 3 \\\\',
  '\\hline',
  '\\end{tabular}',
  '\\end{document}',
  '',
].join('\n');

test('Make It Publication Quality on an \\hline grid, booktabs added in the same Undo', async () => {
  await setText(HLINE);
  await cursorAt('Oak');
  const e0 = await epoch();
  await a.clickMenu('cmd:table.publication');
  const t = await waitText('booktabs’ rules', (s) => s.includes('\\toprule'));
  assert.equal(
    t,
    ['\\documentclass{article}', '\\usepackage{booktabs}', '\\begin{document}', '\\begin{tabular}{lr}', '\\toprule', 'Name & N \\\\', '\\midrule', 'Oak & 12 \\\\', 'Ash & 3 \\\\', '\\bottomrule', '\\end{tabular}', '\\end{document}', ''].join('\n'),
  );
  await typesetClean(e0, 'publication quality');
  await a.page.keyboard.press('Meta+z');
  await waitText('one Undo: rules and package back', (s) => s === HLINE);
});

test('a TSV block pasted into cells grows the table; an HTML table pasted outside one is a new table', async () => {
  await setText(GRID);
  await cursorAt('12');
  let e0 = await epoch();
  await pasteData({ text: '7\tx_1\n8\t50%' });
  await waitText('the cells filled, a column and a row added', (s) =>
    s.includes('\\begin{tabular}{lrr}') && s.includes('  Name & N & \\\\') && s.includes('  Oak & 7 & x\\_1 \\\\') && s.includes('  Ash & 8 & 50\\% \\\\'),
  );
  await typesetClean(e0, 'the block pasted into cells');

  await setText(MAIN);
  await cursorAt('Results.\n', true);
  e0 = await epoch();
  await pasteData({
    html: '<table><tr><th>Round</th><th>Payoff</th></tr><tr><td>1</td><td>0.96</td></tr><tr><td>5</td><td>1.42</td></tr></table>',
    text: 'Round\tPayoff\n1\t0.96\n5\t1.42',
  });
  const t = await waitText('a new table', (s) => s.includes('\\begin{table}[htbp]') && s.includes('1.42'));
  assert.ok(t.includes('\\usepackage{booktabs}'), 'booktabs loaded');
  await typesetClean(e0, 'the HTML table');
});
