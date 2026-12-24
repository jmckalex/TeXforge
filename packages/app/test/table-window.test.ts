/**
 * The table window's pure parts (docs/25 §5): what main takes from a project window and from a
 * table window (shared/table-api.ts, shared/table-menu-api.ts), the window's keys and its own menu
 * (main/table-menu.ts), Edit Table in the editor's context menu (main/editor-menu.ts), and the
 * page's model (src/table/model.ts): the working copy's table, the moves of the active cell, and
 * the cells' boxes read from SyncTeX.
 */

import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it } from 'vitest';

import { editorMenuItems, editorMenuTarget } from '../src/main/editor-menu.ts';
import { TABLE_KEY_ACCELERATORS, tableMenuId, tableMenuTemplate, type TableMenuOptions } from '../src/main/table-menu.ts';
import { checkPackages, checkTableOpenRequest, isLabelKey, isTableText, TABLE_KEYS, TABLE_TEXT_MAX, tableKey, tableTitle, type TableKey } from '../src/shared/table-api.ts';
import { checkTableMenuState, envOfSlug, isTableCommand, slugOfEnv, TABLE_COMMANDS, TABLE_MENU_KEYS, TABLE_MENU_START } from '../src/shared/table-menu-api.ts';
import { cellBoxes, cellsIn, columnName, grow, lookOf, moveCell, paperChanged, placeOf, rangeRect, slotAt, tabCell, tableOf, toWorking } from '../src/table/model.ts';
import { ChangeSet } from '@codemirror/state';

const REQUEST = { link: 3, file: 'main.tex', slot: 0, version: 4, from: 10, to: 60, text: '\\begin{tabular}{ll}a&b\\end{tabular}', line: 5, label: null, preamble: '\\documentclass{article}' };

describe('what main takes from a project window', () => {
  it('a request with every field of its shape', () => {
    expect(checkTableOpenRequest(REQUEST)).toEqual(REQUEST);
    expect(checkTableOpenRequest({ ...REQUEST, label: 'tab:x' })?.label).toBe('tab:x');
  });
  it('refuses a path out of the project, a bad range, text too long, a field of the wrong kind', () => {
    for (const bad of [
      { ...REQUEST, file: '../x.tex' },
      { ...REQUEST, file: '/etc/passwd' },
      { ...REQUEST, file: 'a\\b.tex' },
      { ...REQUEST, from: 60, to: 10 },
      { ...REQUEST, link: 0 },
      { ...REQUEST, slot: 65 },
      { ...REQUEST, text: '' },
      { ...REQUEST, text: 'x'.repeat(TABLE_TEXT_MAX + 1) },
      { ...REQUEST, text: 'a\0b' },
      { ...REQUEST, label: 7 },
      { ...REQUEST, preamble: 5 },
      null,
      'request',
    ])
      expect(checkTableOpenRequest(bad)).toBeNull();
  });
  it('the text limit is in UTF-8 bytes', () => {
    expect(isTableText('é'.repeat(TABLE_TEXT_MAX / 2))).toBe(true);
    expect(isTableText('é'.repeat(TABLE_TEXT_MAX / 2 + 1))).toBe(false);
  });
  it('packages from the fixed list only, each once', () => {
    expect(checkPackages(['booktabs', 'xcolor', 'booktabs'])).toEqual(['booktabs', 'xcolor']);
    expect(checkPackages(undefined)).toEqual([]);
    expect(checkPackages(['booktabs', 'evil'])).toBeNull();
    expect(checkPackages(['\\input{x}'])).toBeNull();
    expect(checkPackages('booktabs')).toBeNull();
  });
  it('the title: the label, else the line', () => {
    expect(tableTitle({ file: 'a.tex', line: 9, label: 'tab:r' })).toBe('Table: tab:r — a.tex');
    expect(tableTitle({ file: 'a.tex', line: 9, label: null })).toBe('Table: line 9 — a.tex');
  });
});

describe('the window’s menu state and commands', () => {
  it('a state of exactly its booleans', () => {
    expect(checkTableMenuState(TABLE_MENU_START)).toEqual(TABLE_MENU_START);
    expect(checkTableMenuState({ ...TABLE_MENU_START, extra: true })).toBeNull();
    expect(checkTableMenuState({ ...TABLE_MENU_START, apply: 'yes' })).toBeNull();
    const { apply: _a, ...short } = TABLE_MENU_START;
    expect(checkTableMenuState(short)).toBeNull();
    expect(checkTableMenuState([])).toBeNull();
    expect(TABLE_MENU_KEYS.length).toBe(Object.keys(TABLE_MENU_START).length);
  });
  it('label keys for Rename Everywhere: 1–200 units, none of what \\label refuses', () => {
    expect(isLabelKey('tab:results')).toBe(true);
    expect(isLabelKey('tab:é-2')).toBe(true);
    for (const bad of ['', 'a b', 'a{b', 'a}b', 'a\\b', 'a#b', 'a%b', 'a,b', 'a~b', 'a\nb', 'a\u0000b', 'x'.repeat(201), 3, null, ['tab:x']]) expect(isLabelKey(bad), String(bad)).toBe(false);
    expect(isLabelKey('x'.repeat(200))).toBe(true);
  });
  it('commands from the list only', () => {
    expect(isTableCommand('border-thick-box')).toBe(true);
    expect(isTableCommand('fill-down')).toBe(true);
    expect(isTableCommand('border-evil')).toBe(false);
    expect(isTableCommand(3)).toBe(false);
    expect(new Set(TABLE_COMMANDS).size).toBe(TABLE_COMMANDS.length);
  });
});

function build(o: Partial<TableMenuOptions> = {}) {
  const ran: string[] = [];
  const template = tableMenuTemplate({ state: TABLE_MENU_START, mac: true, appName: 'TeXforge', run: (c) => ran.push(c), close: () => ran.push('close'), help: () => ran.push('help'), dev: false, ...o });
  return { template, ran };
}
function items(t: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return t.flatMap((x) => [x, ...(Array.isArray(x.submenu) ? items(x.submenu) : [])]);
}
const byId = (t: readonly MenuItemConstructorOptions[], id: string): MenuItemConstructorOptions | undefined => items(t).find((x) => x.id === id);

function inputOf(acc: string): { type: string; key: string; meta: boolean; control: boolean; alt: boolean; shift: boolean } {
  const parts = acc.split('+');
  const key = parts.pop()!;
  return { type: 'keyDown', key: key === 'Enter' ? 'Enter' : key.toLowerCase(), meta: true, control: false, alt: parts.includes('Alt'), shift: parts.includes('Shift') };
}

describe('the table window’s menu and keys', () => {
  it('has File, Edit, Table, View, Window and Help', () => {
    expect(build().template.map((m) => m.label ?? m.role)).toEqual(['TeXforge', 'File', 'Edit', 'Table', 'View', 'windowMenu', 'Help']);
    expect(build({ mac: false }).template.map((m) => m.label ?? m.role)).toEqual(['File', 'Edit', 'Table', 'View', 'windowMenu', 'Help']);
  });
  it('every key is an item’s, shown with the accelerator tableKey reads, not registered', () => {
    const t = build().template;
    for (const k of TABLE_KEYS) {
      const it = byId(t, tableMenuId(k));
      expect(it, k).toBeDefined();
      expect(it!.accelerator).toBe(TABLE_KEY_ACCELERATORS[k]);
      expect(it!.registerAccelerator).toBe(false);
      expect(tableKey(inputOf(TABLE_KEY_ACCELERATORS[k]), true)).toBe(k as TableKey);
    }
    expect(tableKey(inputOf(TABLE_KEY_ACCELERATORS.close), true)).toBe('close');
    // Ctrl off the Mac; a key with no modifier is the page's
    expect(tableKey({ type: 'keyDown', key: 'd', meta: false, control: true, alt: false, shift: false }, false)).toBe('fill-down');
    expect(tableKey({ type: 'keyDown', key: 'd', meta: false, control: false, alt: false, shift: false }, true)).toBeNull();
    expect(tableKey({ type: 'keyUp', key: 's', meta: true, control: false, alt: false, shift: false }, true)).toBeNull();
  });
  it('the Borders submenu has Word’s fourteen presets and the painter', () => {
    const t = build({ state: { ...TABLE_MENU_START, cells: true } }).template;
    const borders = byId(t, 'table:borders')!.submenu as MenuItemConstructorOptions[];
    const named = borders.filter((x) => x.id?.startsWith('table:border-') && x.id !== 'table:border-painter');
    expect(named.length).toBe(14);
    expect(named.map((x) => x.label)).toContain('Top and Thick Bottom Border');
    expect(named.every((x) => x.enabled)).toBe(true);
  });
  it('items follow the state; a click sends its command', () => {
    const { template, ran } = build({ state: { ...TABLE_MENU_START, apply: true, structure: true, painter: true, grid: true, typeset: false } });
    expect(byId(template, 'table:apply')!.enabled).toBe(true);
    expect(byId(template, 'table:merge')!.enabled).toBe(false);
    expect(byId(template, 'table:border-painter')!.checked).toBe(true);
    expect(byId(template, 'table:view-grid')!.checked).toBe(true);
    (byId(template, 'table:transpose')!.click as unknown as () => void)();
    (byId(template, 'table:close')!.click as unknown as () => void)();
    (byId(template, 'table:help')!.click as unknown as () => void)();
    expect(ran).toEqual(['transpose', 'close', 'help']);
  });
  it('Format checks the active cell’s look; Caption, Add Note and Repeat Header follow the table', () => {
    const plain = build({ state: { ...TABLE_MENU_START, cells: true } }).template;
    const format = byId(plain, 'table:format')!.submenu as MenuItemConstructorOptions[];
    expect(format.filter((x) => x.id).map((x) => x.label)).toEqual(['Bold', 'Italic', 'Small Capitals', 'Turn Text Upward', 'Cell Colour…']);
    expect(byId(plain, 'table:bold')!.checked).toBe(false);
    expect(byId(plain, 'table:caption')!.enabled).toBe(false);
    expect(byId(plain, 'table:add-note')!.enabled).toBe(false);
    expect(byId(plain, 'table:repeat-head')).toBeUndefined();
    const { template, ran } = build({ state: { ...TABLE_MENU_START, cells: true, bold: true, turned: true, float: true, notes: true, long: true, head: true, stripes: true } });
    expect(byId(template, 'table:bold')!.checked).toBe(true);
    expect(byId(template, 'table:turn')!.checked).toBe(true);
    expect(byId(template, 'table:caption')!.enabled).toBe(true);
    expect(byId(template, 'table:add-note')!.enabled).toBe(true);
    expect(byId(template, 'table:stripes')!.checked).toBe(true);
    expect(byId(template, 'table:repeat-head')!.checked).toBe(true);
    (byId(template, 'table:smallcaps')!.click as unknown as () => void)();
    (byId(template, 'table:stripes')!.click as unknown as () => void)();
    expect(ran).toEqual(['smallcaps', 'stripes']);
  });
  it('the layout items (stage 7): Unfit when fitted, Landscape checked, Join with two tables, Convert To’s environments as offered', () => {
    const plain = build({ state: { ...TABLE_MENU_START, structure: true } }).template;
    expect(byId(plain, 'table:fit')!.enabled).toBe(true);
    expect(byId(plain, 'table:unfit')!.enabled).toBe(false);
    expect(byId(plain, 'table:landscape')!.checked).toBe(false);
    expect(byId(plain, 'table:split-table')!.enabled).toBe(true);
    expect(byId(plain, 'table:join-tables')!.enabled).toBe(false);
    const convert = byId(plain, 'table:convert')!.submenu as MenuItemConstructorOptions[];
    expect(convert.map((x) => x.label)).toEqual(['tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable', 'xltabular', 'array', 'tblr']);
    expect(convert.every((x) => x.enabled === false)).toBe(true);
    const { template, ran } = build({ state: { ...TABLE_MENU_START, structure: true, fitted: true, landscape: true, two: true, 'convert-tabularx': true, 'convert-tabular-star': true } });
    expect(byId(template, 'table:unfit')!.enabled).toBe(true);
    expect(byId(template, 'table:landscape')!.checked).toBe(true);
    expect(byId(template, 'table:split-table')!.enabled).toBe(false);
    expect(byId(template, 'table:join-tables')!.enabled).toBe(true);
    expect(byId(template, 'table:convert-tabularx')!.enabled).toBe(true);
    expect(byId(template, 'table:convert-tabular-star')!.enabled).toBe(true);
    expect(byId(template, 'table:convert-tblr')!.enabled).toBe(false);
    (byId(template, 'table:convert-tabular-star')!.click as unknown as () => void)();
    (byId(template, 'table:fit')!.click as unknown as () => void)();
    expect(ran).toEqual(['convert-tabular-star', 'fit']);
    expect(envOfSlug('tabular-star')).toBe('tabular*');
    expect(slugOfEnv('tabular*')).toBe('tabular-star');
    expect(slugOfEnv('NiceTabular')).toBeNull();
    expect(checkTableMenuState({ ...TABLE_MENU_START, 'convert-tblr': 'yes' })).toBeNull();
  });
});

describe('Edit Table in the editor’s context menu', () => {
  it('a click in a table offers Edit Table; with a label in it, both', () => {
    expect(editorMenuTarget({ kind: 'table', key: '' })).toEqual({ kind: 'table', key: '' });
    expect(editorMenuTarget({ kind: 'table', key: 'x' })).toBeNull();
    expect(editorMenuItems({ kind: 'table', key: '' }).map((i) => i.label)).toEqual(['Edit Table']);
    const both = editorMenuTarget({ kind: 'label', key: 'tab:x', table: true })!;
    expect(editorMenuItems(both, 'darwin').map((i) => i.choice)).toEqual(['table', 'rename']);
    const pic = editorMenuTarget({ kind: 'picture', key: '', table: true })!;
    expect(editorMenuItems(pic).map((i) => i.choice)).toEqual(['picture', 'table']);
  });
});

const FLOAT = String.raw`\begin{table}[h]
\centering
\begin{tabular}{lr}
\hline
Name & Count \\
\hline
Beta & 7 \\
\multicolumn{2}{c}{All} \\
\hline
\end{tabular}
\caption{C.}\label{tab:c}
\end{table}`;

describe('the page’s model', () => {
  it('finds the one table of the working copy, or says why not', () => {
    const p = placeOf(FLOAT);
    expect(p).toMatchObject({ env: 'tabular' });
    expect(FLOAT.slice((p as { from: number }).from, (p as { to: number }).to)).toMatch(/^\\begin\{tabular\}[\s\S]*\\end\{tabular\}$/);
    expect(placeOf('\\caption{x}')).toHaveProperty('why');
    // two tables (a split): the first, with the second beside it; three: why not
    const two = placeOf(`${FLOAT}\n\\begin{tabular}{l}x\\end{tabular}`);
    expect(two).not.toHaveProperty('why');
    expect((two as { second?: { env: string } }).second?.env).toBe('tabular');
    expect(placeOf(`${FLOAT}\n\\begin{tabular}{l}x\\end{tabular}\n\\begin{tabular}{l}y\\end{tabular}`)).toHaveProperty('why');
    // a table in a cell: the outer one
    expect(placeOf('\\begin{tabular}{l}\\begin{tabular}{c}x\\end{tabular}\\end{tabular}')).toMatchObject({ from: 0 });
  });
  it('carries an edit of the table into the working copy', () => {
    const t = tableOf(FLOAT, '');
    if ('why' in t) throw new Error(t.why);
    const at = t.grid.table.text.indexOf('Beta');
    const changes = toWorking(t.place, [{ from: at, to: at + 4, insert: 'Gamma' }]);
    const out = FLOAT.slice(0, changes[0]!.from) + changes[0]!.insert + FLOAT.slice(changes[0]!.to);
    expect(out).toContain('Gamma & 7');
  });
  it('moves the active cell past merged cells; Tab in reading order; a range grows to whole spans', () => {
    const t = tableOf(FLOAT, '');
    if ('why' in t) throw new Error(t.why);
    const g = t.grid;
    expect(moveCell(g, { row: 1, col: 1 }, 1, 0)).toEqual({ row: 2, col: 0 });
    expect(moveCell(g, { row: 2, col: 0 }, 0, 1)).toEqual({ row: 2, col: 0 });
    expect(moveCell(g, { row: 0, col: 0 }, -1, -1)).toEqual({ row: 0, col: 0 });
    expect(tabCell(g, { row: 0, col: 1 }, 1)).toEqual({ row: 1, col: 0 });
    expect(tabCell(g, { row: 1, col: 1 }, 1)).toEqual({ row: 2, col: 0 });
    expect(tabCell(g, { row: 2, col: 0 }, 1)).toBeNull();
    expect(tabCell(g, { row: 0, col: 0 }, -1)).toBeNull();
    expect(grow(g, { top: 2, left: 1, bottom: 2, right: 1 })).toEqual({ top: 2, left: 0, bottom: 2, right: 1 });
  });
  it('the cells a selection meets, a merged cell once; a cell’s look, a style inside a turn', () => {
    const t = tableOf('\\begin{tabular}{lll}\n\\multicolumn{2}{c}{\\rotatebox{90}{\\textbf{H}}} & \\textit{x} \\\\\na & b & c \\\\\n\\end{tabular}', '');
    if ('why' in t) throw new Error(t.why);
    expect(cellsIn(t.grid, [{ top: 0, left: 0, bottom: 1, right: 1 }, { top: 0, left: 1, bottom: 0, right: 2 }])).toEqual([
      { row: 0, col: 0 },
      { row: 1, col: 0 },
      { row: 1, col: 1 },
      { row: 0, col: 2 },
    ]);
    expect(lookOf(t.grid, 0, 1)).toEqual({ turned: true, style: 'bold' });
    expect(lookOf(t.grid, 0, 2)).toEqual({ turned: false, style: 'italic' });
    expect(lookOf(t.grid, 1, 0)).toEqual({ turned: false, style: null });
  });
  it('takes the paper’s change as a picture window does', () => {
    expect(paperChanged('abc', 'abc', ChangeSet.empty(3), 'abd')).toEqual({ kind: 'follow', text: 'abd' });
    expect(paperChanged('abc', 'abc', ChangeSet.empty(3), 'abc')).toEqual({ kind: 'same' });
    const mine = ChangeSet.of([{ from: 0, to: 1, insert: 'X' }], 3);
    expect(paperChanged('abc', 'Xbc', mine, 'abZ').kind).toBe('merged');
    expect(paperChanged('abc', 'Xbc', mine, 'Ybc').kind).toBe('conflict');
  });
  it('column names as a spreadsheet’s', () => {
    expect([0, 1, 25, 26, 27, 701, 702].map(columnName)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
  });
});

/** A made-up SyncTeX sheet: a tabular of 2 rows × 2 columns, its `\end{tabular}` at line 7 of input 1. */
const SP = 65781.76;
function sheet(rows: number[][]): string {
  // positions in bp, written in sp; rows: [y, H, D], cells: x widths
  const lines = ['SyncTeX Version:1', 'Input:1:/p/main.tex', 'Output:pdf', 'Magnification:1000', 'Unit:1', 'X Offset:0', 'Y Offset:0', 'Content:', '{1', `(1,7:0,${Math.round(40 * SP)}:${Math.round(100 * SP)},${Math.round(10 * SP)},${Math.round(30 * SP)}`];
  lines.push(`[1,7:0,${Math.round(40 * SP)}:${Math.round(100 * SP)},${Math.round(40 * SP)},0`);
  for (const [y, H, D] of rows) {
    lines.push(`(1,5:0,${Math.round(y! * SP)}:${Math.round(100 * SP)},${Math.round(H! * SP)},${Math.round(D! * SP)}`);
    lines.push(`(1,5:0,${Math.round(y! * SP)}:${Math.round(60 * SP)},${Math.round(H! * SP)},${Math.round(D! * SP)}`, ')');
    lines.push(`(1,5:${Math.round(60 * SP)},${Math.round(y! * SP)}:${Math.round(40 * SP)},${Math.round(H! * SP)},${Math.round(D! * SP)}`, ')');
    lines.push(')');
  }
  lines.push(']', ')', '}1', 'Postamble:');
  return lines.join('\n');
}

describe('the cells’ boxes from SyncTeX', () => {
  const TEXT = '\\begin{tabular}{lr}\nName & Count \\\\\n\nBeta & 7 \\\\\n\n\n\\end{tabular}';
  it('each cell’s box once the measured shape is the predicted one', () => {
    const t = tableOf(TEXT, '');
    if ('why' in t) throw new Error(t.why);
    const m = cellBoxes(sheet([[12, 9, 3], [27, 9, 3]]), 1, 1, TEXT, t.place, t.grid);
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    const b = m.measured.cells.get('1,1')!;
    expect(b.map((n) => Math.round(n))).toEqual([60, 18, 100, 30]);
    expect(m.measured.rows.length).toBe(2);
    expect(m.measured.columns.map((c) => [Math.round(c[0]), Math.round(c[2])])).toEqual([[0, 60], [60, 100]]);
    expect(slotAt(m.measured, 70, 20)).toEqual({ row: 1, col: 1 });
    expect(slotAt(m.measured, 500, 20)).toBeNull();
    expect(rangeRect(m.measured, { top: 0, left: 0, bottom: 1, right: 1 })!.map((n) => Math.round(n))).toEqual([0, 3, 100, 30]);
  });
  it('says why not: another shape, another line, no SyncTeX, a longtable', () => {
    const t = tableOf(TEXT, '');
    if ('why' in t) throw new Error(t.why);
    const one = cellBoxes(sheet([[12, 9, 3]]), 1, 1, TEXT, t.place, t.grid);
    expect(one.ok).toBe(false);
    expect(one.ok ? '' : one.why).toMatch(/rows/);
    const moved = cellBoxes(sheet([[12, 9, 3], [27, 9, 3]]), 1, 3, TEXT, t.place, t.grid);
    expect(moved.ok ? '' : moved.why).toMatch(/no alignment/);
    expect(cellBoxes(null, null, 1, TEXT, t.place, t.grid)).toEqual({ ok: false, why: 'the run wrote no SyncTeX for the table' });
    const long = tableOf('\\begin{longtable}{l}\na \\\\\n\\end{longtable}', '');
    if ('why' in long) throw new Error(long.why);
    const lm = cellBoxes(sheet([[12, 9, 3]]), 1, 1, '', long.place, long.grid);
    expect(lm.ok ? '' : lm.why).toMatch(/longtable/);
  });
});
