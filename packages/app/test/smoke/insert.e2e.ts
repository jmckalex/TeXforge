/**
 * The UI pass (docs/11 §5a–c; handover/ui-insert.md) in the real application against the real
 * session, hidden, with prompt.ts's seams answering every dialog: the command registry's Insert
 * menu and keys (the selection wrapped, fields, one undo step, several cursors, the focus rule,
 * one run per keystroke), the toolbar (dropdowns, the table picker, keyboard, Hide Toolbar,
 * "more"), the symbol palette (a window that never takes the focus; the id-only channel; the
 * package offer; Insert → Symbol), figures and files from the picker, environments, the Log
 * panel and the Problems rows on a run that stops, the command palette, and rebinding keys.
 *
 *   npm run e2e:insert -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { SYMBOLS } from '../../src/shared/symbols.ts';
import { App, sleep, waitUntil } from './harness.ts';

const MAIN = [
  '\\documentclass{article}',
  '\\usepackage{amsmath}',
  '\\usepackage{booktabs}',
  '\\begin{document}',
  'Hello world and foo and foo.',
  '',
  '\\end{document}',
  '',
].join('\n');

// pdfTeX stops: TeX's own fatal error after an undefined command and a bad box (stops.test.ts)
const STOPS = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\hbox to 1in{A box far too narrow for these words}',
  '\\undefinedcommand',
  'First.',
  '\\newpage',
  '\\def\\x{\\x x}',
  'Second \\x.',
  '\\end{document}',
  '',
].join('\n');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

let tmp = '';
let userData = '';
let proj = '';
let a: App;
const timings: Record<string, string> = {};

// ---------------------------------------------------------------- helpers

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const text = (): Promise<string> => probe(a.page, (ed) => ed.text());
const phase = (): Promise<string | null> => a.page.getByTestId('status-phase').getAttribute('data-phase');
const epoch = async (): Promise<number> => Number(await a.page.getByTestId('status-phase').getAttribute('data-epoch'));
/** The focused element, inside shadow roots too (the editor is in one), described by `pick`. */
const focused = (): Promise<{ cm: boolean; name: string | null; testid: string | null; role: string | null }> =>
  a.page.evaluate(() => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return { cm: !!el?.closest('.cm-content'), name: el?.getAttribute('name') ?? null, testid: el?.getAttribute('data-testid') ?? null, role: el?.getAttribute('role') ?? null };
  });
const editorFocused = async (): Promise<boolean> => (await focused()).cm;

async function focusEditor(): Promise<void> {
  await a.page.getByTestId('editor-text').focus();
}

/** Select [from, to) of the first `needle` (or put the cursor after it when `cursorAfter`). */
async function select(needle: string, cursorAfter = false): Promise<void> {
  await focusEditor();
  const t = await text();
  const at = t.indexOf(needle);
  assert.ok(at >= 0, `“${needle}” in the editor`);
  await probe(a.page, (ed, [f, to]: [number, number]) => ed.select(f, to), cursorAfter ? [at + needle.length, at + needle.length] : [at, at + needle.length]);
}

/** Replace the whole text (one input, as a paste would be). */
async function setText(s: string): Promise<void> {
  await focusEditor();
  await a.page.keyboard.press('Meta+a');
  await a.page.keyboard.insertText(s);
  await waitUntil('the new text', async () => (await text()) === s);
}

async function waitText(what: string, ok: (t: string) => boolean, timeout = 5000): Promise<string> {
  let t = '';
  await waitUntil(what, async () => ok((t = await text())), timeout);
  return t;
}

/** A menu item chosen by its key: Electron's click with `triggeredByAccelerator`. */
async function menuByKey(id: string): Promise<void> {
  await a.app.evaluate(({ Menu, BrowserWindow }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    if (!item) throw new Error(`no menu item ${itemId}`);
    const win = BrowserWindow.getAllWindows().sort((x, y) => x.id - y.id)[0];
    (item.click as unknown as (e: unknown, w: unknown, c: unknown) => void)({ triggeredByAccelerator: true }, win, win?.webContents);
  }, id);
}

const menuInfo = (id: string): Promise<{ label: string; visible: boolean; enabled: boolean; accelerator: string | null } | null> =>
  a.app.evaluate(({ Menu }, itemId) => {
    const it = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    return it ? { label: it.label, visible: it.visible, enabled: it.enabled, accelerator: (it.accelerator as string | undefined) ?? null } : null;
  }, id);

const settingsFile = async (): Promise<Record<string, any>> => JSON.parse(await readFile(path.join(userData, 'settings.json'), 'utf8')) as Record<string, any>;

async function palettePage(): Promise<Page | null> {
  return a.app.windows().find((w) => w.url().endsWith('/palette.html')) ?? null;
}

const lineAtCursor = (): Promise<number> => probe(a.page, (ed) => ed.line());

// ---------------------------------------------------------------- set-up

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-insert-')));
  userData = path.join(tmp, 'user-data');
  proj = path.join(tmp, 'paper');
  await mkdir(path.join(proj, 'fig'), { recursive: true });
  await mkdir(path.join(proj, 'chap'), { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'fig', 'pic.png'), PNG);
  await writeFile(path.join(proj, 'chap', 'one.tex'), 'Chapter one.\n');
  await writeFile(path.join(tmp, 'outside.png'), PNG);
  a = await App.launch({ userData, warmFormats: true, settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } } });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
  await waitUntil('first run settled', async () => (await phase()) === 'settled', 180_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
  console.log(`timings: ${JSON.stringify(timings)}`);
});

// ---------------------------------------------------------------- menus

test('the Insert menu follows Edit, made from the registry; natbib-only items hidden; building it with Symbol is fast', async () => {
  const shape = await a.app.evaluate(({ Menu }) => {
    const m = Menu.getApplicationMenu()!;
    const ins = m.items.find((i) => i.id === 'menu-insert');
    return { top: m.items.map((i) => i.label), insert: ins?.submenu?.items.map((i) => i.label) ?? [] };
  });
  assert.equal(shape.top.indexOf('Insert'), shape.top.indexOf('Edit') + 1, `Insert after Edit: ${shape.top.join(', ')}`);
  for (const sub of ['Sectioning', 'Text', 'Mathematics', 'Lists and Environments', 'Figures and Tables', 'References', 'Files', 'Symbol']) assert.ok(shape.insert.includes(sub), `Insert → ${sub}`);
  assert.match((await menuInfo('cmd:insert.bold'))!.accelerator ?? '', /^(Cmd|CmdOrCtrl|Command)\+B$/i);
  assert.equal((await menuInfo('cmd:insert.citep'))!.visible, false, '\\citep needs natbib');
  assert.equal((await menuInfo('cmd:view.toolbar'))!.label, 'Hide Toolbar');
  assert.ok(await menuInfo('cmd:app.command-palette'), 'Help → Command Palette…');
  assert.ok(await menuInfo('cmd:typeset.show-log'), 'Typeset → Show Log');

  // Building and installing the whole menu, with and without Insert → Symbol's 360 items.
  const ms = await a.app.evaluate(({ Menu }) => {
    type T = Electron.MenuItemConstructorOptions;
    const orig = Menu.getApplicationMenu()!;
    const conv = (items: Electron.MenuItem[], skipSymbol: boolean): T[] =>
      items
        .filter((i) => !(skipSymbol && i.label === 'Symbol' && i.submenu))
        .map((i) => ({
          label: i.label,
          type: i.type === 'submenu' ? undefined : i.type,
          ...(i.accelerator ? { accelerator: i.accelerator } : {}),
          enabled: i.enabled,
          visible: i.visible,
          ...(i.submenu ? { submenu: conv(i.submenu.items, skipSymbol) } : {}),
        }) as T);
    const time = (skip: boolean): number => {
      const runs: number[] = [];
      for (let k = 0; k < 5; k++) {
        const t0 = performance.now();
        Menu.setApplicationMenu(Menu.buildFromTemplate(conv(orig.items, skip)));
        runs.push(performance.now() - t0);
      }
      Menu.setApplicationMenu(orig);
      return runs.sort((x, y) => x - y)[2]!;
    };
    return { withSymbol: time(false), without: time(true) };
  });
  timings['menu build+install, median ms'] = `${ms.withSymbol.toFixed(1)} with Symbol, ${ms.without.toFixed(1)} without`;
  console.log(`  menu: ${timings['menu build+install, median ms']}`);
  assert.ok(ms.withSymbol < 150, `the menu with Insert → Symbol builds in ${ms.withSymbol.toFixed(1)} ms`);
  assert.ok(await menuInfo('cmd:insert.bold'), 'the real menu is back');
});

// ---------------------------------------------------------------- inserting

test('a menu insertion wraps the selection and is one undo step', async () => {
  await setText(MAIN);
  await select('world');
  await a.clickMenu('cmd:insert.bold');
  await waitText('\\textbf{world}', (t) => t.includes('Hello \\textbf{world} and'));
  assert.ok(await editorFocused(), 'the editor has the focus after a menu insertion');
  await a.page.keyboard.press('Meta+z');
  await waitText('undone in one step', (t) => t === MAIN);
});

test('keys insert with fields: the cursor in the first, Tab to the next and out', async () => {
  await setText(MAIN);
  await select('foo.\n', true);
  await a.page.keyboard.press('Meta+b');
  await waitText('\\textbf{}', (t) => t.includes('\n\\textbf{}\n'));
  await a.page.keyboard.type('x');
  await a.page.keyboard.press('Tab');
  await a.page.keyboard.type('!');
  await waitText('typed in the field, then after it', (t) => t.includes('\n\\textbf{x}!\n'));
  await a.page.keyboard.press('Enter');
  await a.page.keyboard.press('Control+Meta+/');
  await waitText('\\frac{}{}', (t) => t.includes('\\frac{}{}'));
  await a.page.keyboard.type('a');
  await a.page.keyboard.press('Tab');
  await a.page.keyboard.type('b');
  await a.page.keyboard.press('Tab');
  await a.page.keyboard.type(' done');
  await waitText('\\frac{a}{b} done', (t) => t.includes('\\frac{a}{b} done'));
  // a block construct (⌃⌘U itemize) indents its body and keeps the text
  await a.page.keyboard.press('Enter');
  await a.page.keyboard.press('Control+Meta+u');
  const t = await waitText('itemize', (s) => s.includes('\\begin{itemize}'));
  assert.match(t, /\\begin\{itemize\}\n[ \t]+\\item ?\n\\end\{itemize\}/);
});

test('⌘I is Italic and ⌘E is Emphasis (taken on purpose from CodeMirror and macOS)', async () => {
  await setText(MAIN);
  await select('world');
  await a.page.keyboard.press('Meta+i');
  await waitText('\\textit{world}', (t) => t.includes('Hello \\textit{world} and'));
  await a.page.keyboard.press('Meta+z');
  await waitText('undone', (t) => t === MAIN);
  await select('world');
  await a.page.keyboard.press('Meta+e');
  await waitText('\\emph{world}', (t) => t.includes('Hello \\emph{world} and'));
  assert.match((await menuInfo('cmd:insert.italic'))!.accelerator ?? '', /^(Cmd|CmdOrCtrl|Command)\+I$/i);
});

test('with several cursors every selection is wrapped, in one undo step', async () => {
  await setText(MAIN);
  await select('foo');
  await a.page.keyboard.press('Meta+d');
  await a.page.keyboard.press('Meta+Shift+T');
  await waitText('both wrapped', (t) => t.includes('\\texttt{foo} and \\texttt{foo}.'));
  await a.page.keyboard.press('Meta+z');
  await waitText('both undone at once', (t) => t === MAIN);
});

test('editor commands act only when the source has the focus, and once per keystroke', async () => {
  await setText(MAIN);
  await select('world');
  // the editor's search field has the focus: ⌘B (here the menu's accelerator, as Electron sends it) does nothing
  await a.page.keyboard.press('Meta+f');
  await a.page.locator('.cm-search input[name="search"]').waitFor();
  await waitUntil('search field focused', async () => (await focused()).name === 'search');
  await a.page.keyboard.press('Meta+b');
  await menuByKey('cmd:insert.bold');
  await sleep(300);
  assert.equal(await text(), MAIN, 'nothing inserted from the search field');
  await a.page.keyboard.press('Escape');
  await waitUntil('back in the editor', editorFocused);
  // the editor has the focus: the menu's key acts
  await select('world');
  await menuByKey('cmd:insert.bold');
  await waitText('inserted by the menu key', (t) => t.includes('\\textbf{world}'));
  // the keymap ran it: the menu accelerator that follows is the same keystroke
  await setText(MAIN);
  await select('world');
  await a.page.keyboard.press('Meta+b');
  await menuByKey('cmd:insert.bold');
  await sleep(300);
  const t = await text();
  assert.equal(t.split('\\textbf').length - 1, 1, 'run once');
});

test('figures, graphics and files from the picker: relative inside the project, the full path outside; the package offer', async () => {
  await setText(MAIN);
  await select('foo.\n', true);
  await a.path('insert-file', path.join(proj, 'fig', 'pic.png'));
  await a.clickMenu('cmd:insert.figure');
  const t = await waitText('the figure', (s) => s.includes('\\includegraphics[width=0.8\\linewidth]{fig/pic.png}'));
  assert.match(t, /\\begin\{figure\}\[htbp\]\n[ \t]+\\centering\n[ \t]+\\includegraphics\[width=0\.8\\linewidth\]\{fig\/pic\.png\}\n[ \t]+\\caption\{\}\n[ \t]+\\label\{fig:\}\n\\end\{figure\}/);
  await a.page.locator('[data-testid="notice"][data-id="package-graphicx"]').waitFor({ timeout: 5000 });
  await a.page.locator('[data-testid="notice"][data-id="package-graphicx"] button', { hasText: 'Add \\usepackage{graphicx}' }).click();
  await waitText('\\usepackage{graphicx} added after the last \\usepackage', (s) => s.includes('\\usepackage{booktabs}\n\\usepackage{graphicx}\n'));

  await focusEditor();
  await a.path('insert-file', path.join(tmp, 'outside.png'));
  await a.clickMenu('cmd:insert.graphics');
  await waitText('the full path outside the project', (s) => s.includes(`{${path.join(tmp, 'outside.png')}}`));

  await a.path('insert-file', path.join(proj, 'chap', 'one.tex'));
  await a.clickMenu('cmd:insert.input');
  await waitText('\\input without .tex', (s) => s.includes('\\input{chap/one}'));
  await a.path('insert-file', null);
  const before = await text();
  await a.clickMenu('cmd:insert.include');
  await sleep(300);
  assert.equal(await text(), before, 'cancelled: nothing');
});

test('Environment… offers names and inserts; Close Environment ends the innermost open one; tables from the size picker with booktabs', async () => {
  await setText(MAIN);
  await select('foo.\n', true);
  await a.clickMenu('cmd:insert.environment');
  await a.page.getByTestId('name-prompt').waitFor({ state: 'visible' });
  const options = await a.page.locator('#np-suggestions option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  assert.ok(options.includes('itemize') && !options.includes('document'), `suggestions: ${options.slice(0, 8).join(', ')}`);
  await a.page.getByTestId('name-prompt-input').fill('quote');
  await a.page.keyboard.press('Enter');
  await waitText('quote', (s) => /\\begin\{quote\}\n[ \t]*\n\\end\{quote\}/.test(s));
  assert.ok(await editorFocused());

  await setText(MAIN.replace('foo.\n', 'foo.\n\\begin{center}\nx\n'));
  await select('\nx', true);
  await a.page.keyboard.press('Control+Meta+c');
  await waitText('\\end{center}', (s) => s.includes('\\begin{center}\nx\n\\end{center}'));

  await setText(MAIN);
  await select('foo.\n', true);
  await a.clickMenu('cmd:insert.tabular');
  await a.page.getByTestId('grid-3-2').waitFor({ state: 'visible' });
  await a.page.getByTestId('grid-3-2').hover();
  assert.equal(await a.page.getByTestId('grid-caption').innerText(), '3 × 2');
  await a.page.getByTestId('grid-3-2').click();
  const t = await waitText('the tabular', (s) => s.includes('\\begin{tabular}{ll}'));
  const body = t.slice(t.indexOf('\\begin{tabular}'), t.indexOf('\\end{tabular}'));
  assert.deepEqual(body.split('\n').map((l) => l.trim().replace(/\s+/g, ' ')), ['\\begin{tabular}{ll}', '\\toprule', '& \\\\', '\\midrule', '& \\\\', '& \\\\', '\\bottomrule', '']);
});

// ---------------------------------------------------------------- the toolbar

test('the toolbar: tooltips with keys, a click keeps the editor focused, dropdowns, keyboard, Hide Toolbar, "more"', async () => {
  // wide enough for every control (the editor pane is half the window)
  const size = await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().sort((x, y) => x.id - y.id)[0]!.getContentSize());
  await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().sort((x, y) => x.id - y.id)[0]!.setContentSize(1800, 1000));
  await waitUntil('everything on the bar', () => a.page.getByTestId('tb-more').isHidden());
  const bold = a.page.getByTestId('tb-insert.bold');
  await bold.waitFor({ state: 'visible' });
  assert.equal(await bold.getAttribute('aria-label'), 'Bold');
  assert.match((await bold.getAttribute('title')) ?? '', /^Bold \(⌘B\)/);
  for (const c of await a.page.locator('[data-testid="toolbar"] button').all()) {
    assert.ok(await c.getAttribute('aria-label'), 'every control has an accessible name');
  }
  await setText(MAIN);
  await select('world');
  await bold.click();
  await waitText('bold from the toolbar', (t) => t.includes('\\textbf{world}'));
  assert.ok(await editorFocused(), 'the editor keeps the focus');

  // a dropdown
  await select('foo.\n', true);
  await a.page.getByTestId('tb-menu-sectioning').click();
  await a.page.getByTestId('tb-dropdown-sectioning').waitFor({ state: 'visible' });
  assert.equal(await a.page.getByTestId('tb-menu-sectioning').getAttribute('aria-expanded'), 'true');
  await a.page.getByTestId('tb-row-insert.section').click();
  await waitText('\\section{}', (t) => t.includes('\\section{}'));
  assert.equal(await a.page.getByTestId('popover').isHidden(), true);

  // the table picker by its button
  await setText(MAIN);
  await select('foo.\n', true);
  await a.page.getByTestId('tb-insert.table').click();
  await a.page.getByTestId('grid-2-3').click();
  await waitText('the table', (t) => t.includes('\\begin{table}[htbp]') && t.includes('\\begin{tabular}{lll}') && t.includes('\\label{tab:}'));

  // keyboard: arrows along the bar, ↓ opens a dropdown, Escape back to the editor
  await a.page.getByTestId('tb-menu-sectioning').focus();
  await a.page.keyboard.press('ArrowRight');
  const next = await a.page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
  assert.notEqual(next, 'tb-menu-sectioning');
  await a.page.keyboard.press('ArrowLeft');
  await a.page.keyboard.press('ArrowDown');
  await a.page.getByTestId('tb-dropdown-sectioning').waitFor({ state: 'visible' });
  assert.equal(await a.page.evaluate(() => document.activeElement?.getAttribute('role')), 'menuitem');
  await a.page.keyboard.press('Escape');
  assert.equal(await a.page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'tb-menu-sectioning');
  await a.page.keyboard.press('Escape');
  await waitUntil('editor focused', editorFocused);

  // View → Hide Toolbar, remembered
  await a.clickMenu('cmd:view.toolbar');
  await waitUntil('toolbar hidden', () => a.page.getByTestId('toolbar').isHidden());
  await waitUntil('remembered', async () => (await settingsFile()).ui?.toolbar === false);
  await waitUntil('menu says Show', async () => (await menuInfo('cmd:view.toolbar'))?.label === 'Show Toolbar');
  await a.clickMenu('cmd:view.toolbar');
  await waitUntil('toolbar shown', () => a.page.getByTestId('toolbar').isVisible());

  // narrow: the rest goes into "more"
  await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().sort((x, y) => x.id - y.id)[0]!.setContentSize(700, 700));
  try {
    await waitUntil('"more" shown', () => a.page.getByTestId('tb-more').isVisible());
    await a.page.getByTestId('tb-more').click();
    await a.page.getByTestId('tb-more-list').waitFor({ state: 'visible' });
    assert.ok((await a.page.locator('[data-testid="tb-more-list"] [role="menuitem"]').count()) > 0);
    await a.page.getByTestId('tb-more').click();
    // the typeset side stays at the right end
    assert.ok(await a.page.getByTestId('tb-typeset.show-log').isVisible());
    await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().sort((x, y) => x.id - y.id)[0]!.setContentSize(1800, 1000));
    await waitUntil('"more" gone again', () => a.page.getByTestId('tb-more').isHidden());
  } finally {
    await a.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().sort((x, y) => x.id - y.id)[0]!.setContentSize(w!, h!), size as [number, number]);
  }
});

// ---------------------------------------------------------------- the symbol palette

test('the symbol palette: a window that never takes the focus; inserts by id only; the package offer; Insert → Symbol', async () => {
  await setText(MAIN);
  await select('foo.\n', true);
  await a.clickMenu('cmd:insert.symbols');
  await waitUntil('the palette window', async () => (await palettePage()) !== null, 10_000);
  const pal = (await palettePage())!;
  await pal.getByTestId('palette-symbol').first().waitFor({ state: 'attached' });

  const props = await a.app.evaluate(({ BrowserWindow, app }) => {
    const all = BrowserWindow.getAllWindows();
    const w = all.find((x) => x.webContents.getURL().endsWith('/palette.html'))!;
    const pid = w.webContents.getOSProcessId();
    const metric = app.getAppMetrics().find((m) => m.pid === pid);
    return { focusable: w.isFocusable(), onTop: w.isAlwaysOnTop(), parent: w.getParentWindow()?.webContents.getURL() ?? null, sandboxed: metric?.sandboxed };
  });
  assert.equal(props.focusable, false, 'never takes the focus');
  assert.equal(props.onTop, true);
  assert.match(props.parent ?? '', /^texforge:\/\/app\//);
  assert.notEqual(props.sandboxed, false, 'its renderer is sandboxed');
  // its own preload: window.palette and nothing else; no Node in the page
  assert.deepEqual(
    await pal.evaluate(() => [typeof (window as never as { texforge?: unknown }).texforge, typeof (window as never as { palette?: unknown }).palette, typeof (globalThis as never as { process?: unknown }).process, typeof (globalThis as never as { require?: unknown }).require]),
    ['undefined', 'object', 'undefined', 'undefined'],
  );
  const csp = await pal.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '');
  assert.match(csp, /default-src/);

  // a click inserts at the cursor, and the editor keeps the keyboard
  await pal.locator('[data-testid="palette-symbol"][data-id="greek.alpha"]').click();
  await waitText('\\alpha', (t) => t.includes('foo.\n\\alpha'));
  assert.ok(await editorFocused(), 'typing goes on in the editor');
  await a.page.keyboard.type('x');
  await waitText('typed after', (t) => t.includes('\\alpha x') || t.includes('\\alphax'));
  await pal.locator('[data-testid="palette-recent"] [data-id="greek.alpha"]').waitFor({ state: 'attached' });

  // only an id of the table is accepted from the window
  const before = await text();
  await pal.evaluate(() => (window as never as { palette: { insert(id: string): void } }).palette.insert('\\input{/etc/passwd}'));
  await sleep(300);
  assert.equal(await text(), before, 'an id not in the table inserts nothing');

  // tabs and search
  await pal.locator('[data-tab="arrows"]').click();
  await pal.locator('[data-testid="palette-symbol"][data-id^="arrows."]').first().waitFor({ state: 'attached' });
  await waitUntil('the tab remembered', async () => (await settingsFile()).palette?.tab === 'arrows', 5000);
  await pal.getByTestId('palette-search').fill('subset');
  await waitUntil('search results', async () => (await pal.locator('[data-testid="palette-symbol"]').count()) > 0 && (await pal.locator('[data-testid="palette-symbol"]').first().getAttribute('data-id'))!.length > 0);
  const found = await pal.locator('[data-testid="palette-body"] [data-testid="palette-symbol"]').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') ?? ''));
  assert.ok(found.every((l) => /subset|supset|sqsubset/i.test(l)), `found: ${found.slice(0, 5).join('; ')}`);
  await pal.getByTestId('palette-search').fill('');

  // a symbol whose package the document does not load: says so, offers the \usepackage line
  const needs = SYMBOLS.find((s) => s.package === 'amssymb' && !s.template)!;
  await pal.locator(`[data-tab="${needs.tab}"]`).click();
  await select('foo.\n', true);
  await pal.locator(`[data-testid="palette-symbol"][data-id="${needs.id}"]`).click();
  await waitText(needs.latex, (t) => t.includes(needs.latex));
  await pal.getByTestId('palette-add-package').waitFor({ state: 'visible' });
  assert.match(await pal.getByTestId('palette-hint').innerText(), /needs amssymb/);
  await pal.getByTestId('palette-add-package').click();
  await waitText('\\usepackage{amssymb}', (t) => t.includes('\\usepackage{amssymb}\n'));

  // Insert → Symbol → Greek
  await select('foo.\n', true);
  await a.clickMenu('symbol:greek.beta');
  await waitText('\\beta from the menu', (t) => t.includes('foo.\n\\beta'));

  // the same command closes it
  await a.clickMenu('cmd:insert.symbols');
  await waitUntil('palette closed', async () => !(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.webContents.getURL().endsWith('/palette.html')))));
});

// ---------------------------------------------------------------- logs and problems

test('a run that stops: the error count, the Log panel (tabs, colours, filters, search, links, Save Log As…), Problems rows explained, Next Problem', async () => {
  const e0 = await epoch();
  await setText(STOPS);
  await waitUntil('the run stopped', async () => (await phase()) === 'failed' && (await epoch()) > e0, 120_000);
  await waitUntil('the error count on Show Log', async () => (await a.page.getByTestId('log-badge').isVisible()) && Number(await a.page.getByTestId('log-badge').innerText()) >= 1, 10_000);
  assert.match((await a.page.getByTestId('tb-typeset.show-log').getAttribute('aria-label')) ?? '', /\d+ errors?/);

  await a.clickMenu('cmd:typeset.show-log');
  await a.page.getByTestId('log-panel').waitFor({ state: 'visible' });
  await waitUntil('the engine log', async () => (await a.page.getByTestId('log-body').innerText()).includes('Undefined control sequence'), 20_000);
  for (const tab of ['log-tab-engine', 'log-tab-terminal', 'log-tab-engine-failed', 'log-tab-terminal-failed']) assert.ok(await a.page.getByTestId(tab).isVisible(), tab);
  assert.ok((await a.page.locator('.log-line.error').count()) >= 2, 'errors coloured');
  assert.ok((await a.page.locator('.log-line.box').count()) >= 1, 'the bad box marked');

  await a.page.getByTestId('log-filter-errors').click();
  const kinds = await a.page.locator('.log-line').evaluateAll((ls) => ls.map((l) => l.className));
  // errors, and TeXforge's own note that the run stopped
  assert.ok(kinds.length > 0 && kinds.every((k) => / (error|note)\b/.test(k)), `only errors: ${kinds.join(', ')}`);
  await a.page.getByTestId('log-filter-all').click();

  // (a word the log has for certain: when the engine is stopped, its last lines may be only in the terminal)
  await a.page.getByTestId('log-search').fill('undefinedcommand');
  await waitUntil('marked', async () => (await a.page.locator('.log-line mark').count()) > 0).catch(async (e: unknown) => {
    await a.page.getByTestId('log-search').fill('');
    const tabs = await a.page.locator('.log-tab').evaluateAll((ts) => ts.map((t) => `${t.textContent}${t.getAttribute('aria-selected') === 'true' ? '*' : ''}`));
    console.log(`  tabs: ${tabs.join(' | ')}\n  log body: ${(await a.page.getByTestId('log-body').innerText()).slice(-2500)}`);
    throw e;
  });
  await a.page.getByTestId('log-search').fill('');

  // a position in the log goes to the source
  const link = a.page.locator('.log-line.error .log-link, .log-line .log-link').filter({ hasText: 'main.tex:4' }).first();
  await link.click();
  await waitUntil('cursor at line 4', async () => (await lineAtCursor()) === 4);

  // Save Log As…
  const saved = path.join(tmp, 'saved.log');
  await a.path('save-log', saved);
  await a.page.getByTestId('log-tab-engine').click();
  await a.page.getByTestId('log-save').click();
  await waitUntil('saved', async () => (await readFile(saved, 'utf8').catch(() => '')).startsWith('This is pdfTeX'));

  // Problems: the row opens on TeX's context, its help and two plain sentences; Show in Log
  await a.clickMenu('show-problems');
  const row = a.page.locator('[data-testid="problem"]', { hasText: 'Undefined control sequence' }).first();
  await row.getByTestId('problem-toggle').click();
  await row.getByTestId('problem-meaning').waitFor({ state: 'visible' });
  assert.match(await row.getByTestId('problem-meaning').innerText(), /command/i);
  await waitUntil('the log’s lines around it', async () => (await row.getByTestId('problem-context').innerText().catch(() => '')).includes('! Undefined control sequence.'), 10_000);
  await row.getByTestId('problem-show-log').click();
  await waitUntil('the line shown in the log', async () => (await a.page.locator('.log-line.flash').innerText().catch(() => '')).includes('Undefined control sequence'));
  const fatal = a.page.locator('[data-testid="problem"]', { hasText: 'capacity exceeded' }).first();
  assert.ok(await fatal.getByTestId('problem-show-log').isVisible(), 'a fatal row offers the log');

  // Next / Previous Problem
  await focusEditor();
  await probe(a.page, (ed) => ed.select(0));
  await waitUntil('three problems listed', async () => (await a.page.getByTestId('problem').count()) >= 3);
  await a.page.keyboard.press("Meta+'");
  await waitUntil('at the first problem', async () => (await lineAtCursor()) === 3, 10_000).catch(async (e: unknown) => {
    const notices = await a.page.getByTestId('notice').allInnerTexts();
    console.log(`  DEBUG line ${await lineAtCursor()}, focused ${JSON.stringify(await focused())}, phase ${await phase()}, problems ${await a.page.getByTestId('problem').count()}, notices ${JSON.stringify(notices)}`);
    throw e;
  });
  await a.page.keyboard.press("Meta+'");
  await waitUntil('at the next problem', async () => (await lineAtCursor()) === 4);
  await a.page.keyboard.press("Meta+Shift+'");
  await waitUntil('back', async () => (await lineAtCursor()) === 3);

  // recovered: the panel follows; the stopped run's tabs stay
  const e1 = await epoch();
  await setText(MAIN);
  await waitUntil('settled again', async () => (await phase()) === 'settled' && (await epoch()) > e1, 120_000);
  await a.page.getByTestId('log-tab-engine').click();
  await waitUntil('the new log', async () => (await a.page.getByTestId('log-body').innerText()).includes('Output written'), 20_000);
  assert.ok(await a.page.getByTestId('log-tab-engine-failed').isVisible(), 'the stopped run’s log stays');
  await waitUntil('the error count gone', () => a.page.getByTestId('log-badge').isHidden(), 10_000);
  await a.page.getByTestId('log-close').click();
  assert.ok(await a.page.getByTestId('log-panel').isHidden());
});

// ---------------------------------------------------------------- the command palette

test('the command palette: every command with its key, fuzzy filter, Return runs, Escape restores the focus; native items too', async () => {
  await setText(MAIN);
  await select('world');
  await a.page.keyboard.press('Meta+Shift+P');
  await a.page.getByTestId('command-palette').waitFor({ state: 'visible' });
  assert.equal(await a.page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'command-palette-input');
  await a.page.keyboard.type('bold');
  const first = a.page.getByTestId('command-palette-row').first();
  assert.match(await first.innerText(), /^Bold\s*Insert → Text\s*⌘B$/);
  await a.page.keyboard.press('Enter');
  await waitText('run from the palette', (t) => t.includes('\\textbf{world}'));
  assert.ok(await a.page.getByTestId('command-palette').isHidden());
  assert.ok(await editorFocused());

  await a.page.keyboard.press('Meta+Shift+P');
  await a.page.keyboard.type('save all');
  await waitUntil('a native menu item', async () => /^Save All\s*File/.test(await a.page.getByTestId('command-palette-row').first().innerText()));
  await a.page.keyboard.press('Escape');
  assert.ok(await a.page.getByTestId('command-palette').isHidden());
  assert.ok(await editorFocused(), 'the focus is back');

  await a.clickMenu('cmd:app.command-palette');
  await a.page.getByTestId('command-palette').waitFor({ state: 'visible' });
  await a.page.keyboard.press('Escape');
});

// ---------------------------------------------------------------- rebinding

test('rebinding: taken chords refused with the reason and never run; a free one saved and in force at once; reset; bad settings reported', async () => {
  await setText(MAIN);
  if (await a.page.getByTestId('log-panel').isVisible()) await a.page.getByTestId('log-close').click();
  await a.clickMenu('cmd:app.keyboard-shortcuts');
  await a.page.getByTestId('shortcuts-page').waitFor({ state: 'visible' });
  const key = a.page.getByTestId('shortcut-key-insert.underline');
  assert.equal((await key.innerText()).trim(), '—');

  await key.click();
  await a.page.keyboard.press('Meta+b');
  await a.page.getByTestId('shortcut-message-insert.underline').waitFor();
  assert.match(await a.page.getByTestId('shortcut-message-insert.underline').innerText(), /already Bold’s key/);
  assert.equal(await text(), MAIN, 'recording ⌘B ran nothing');

  await a.page.getByTestId('shortcut-key-insert.underline').click();
  await a.page.keyboard.press('Meta+Alt+l');
  await a.page.getByTestId('shortcut-message-insert.underline').waitFor();
  assert.match(await a.page.getByTestId('shortcut-message-insert.underline').innerText(), /Show Log/);
  assert.ok(await a.page.getByTestId('log-panel').isHidden(), 'recording ⌥⌘L did not open the log');

  await a.page.getByTestId('shortcut-key-insert.underline').click();
  await a.page.keyboard.press('Meta+Shift+U');
  await waitUntil('refused', async () => /CodeMirror/.test(await a.page.getByTestId('shortcut-message-insert.underline').innerText()));

  await a.page.getByTestId('shortcut-key-insert.underline').click();
  await a.page.keyboard.press('Control+Meta+j');
  await waitUntil('saved', async () => (await settingsFile()).keys?.['insert.underline'] === 'Ctrl-Cmd-j');
  await waitUntil('shown', async () => (await a.page.getByTestId('shortcut-key-insert.underline').innerText()).trim() === '⌃⌘J');
  await waitUntil('in the menu at once', async () => /J$/.test((await menuInfo('cmd:insert.underline'))?.accelerator ?? ''));
  await a.page.getByTestId('shortcuts-close').click();

  await select('world');
  await a.page.keyboard.press('Control+Meta+j');
  await waitText('the new key works', (t) => t.includes('\\underline{world}'));

  await a.clickMenu('cmd:app.keyboard-shortcuts');
  await a.page.getByTestId('shortcut-reset-insert.underline').click();
  await waitUntil('reset', async () => (await settingsFile()).keys?.['insert.underline'] === undefined);
  await waitUntil('gone from the menu', async () => (await menuInfo('cmd:insert.underline'))?.accelerator === null);
  await a.page.getByTestId('shortcuts-close').click();

  // settings.json naming no command, or a key that is not one: reported, not ignored
  await a.page.evaluate(() => (window as never as { texforge: { settings: { set(p: unknown): Promise<unknown> } } }).texforge.settings.set({ keys: { 'insert.nothing': 'Mod-j', 'insert.bold': 'Hyper-q' } }));
  const notice = a.page.locator('[data-testid="notice"][data-id="keys"]');
  await notice.waitFor({ state: 'visible' });
  const words = await notice.innerText();
  assert.match(words, /no command “insert\.nothing”/);
  assert.match(words, /Hyper-q/);
  assert.match((await menuInfo('cmd:insert.bold'))!.accelerator ?? '', /B$/, 'bold keeps its key');
  await a.page.evaluate(() => (window as never as { texforge: { settings: { set(p: unknown): Promise<unknown> } } }).texforge.settings.set({ keys: {} }));
  await waitUntil('notice gone', () => notice.isHidden());
});

// ---------------------------------------------------------------- the palette's window

test('the palette remembers its place and tab, and closes with its project window', async () => {
  // its place and tab, across closing and opening again
  await a.clickMenu('cmd:insert.symbols');
  await waitUntil('the palette window', async () => (await palettePage()) !== null, 10_000);
  const pal = (await palettePage())!;
  await pal.getByTestId('palette-symbol').first().waitFor({ state: 'attached' });
  await pal.locator('[data-tab="relations"]').click();
  const want = await a.app.evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().endsWith('/palette.html'))!;
    const area = screen.getDisplayMatching(w.getBounds()).workArea;
    const b = { x: area.x + 101, y: area.y + 77, width: 480, height: 540 };
    w.setBounds(b);
    return w.getBounds();
  });
  await waitUntil('the place remembered', async () => {
    const p = (await settingsFile()).palette ?? {};
    return p.x === want.x && p.y === want.y && p.width === want.width && p.height === want.height && p.tab === 'relations';
  }, 5000);
  await a.clickMenu('cmd:insert.symbols');
  await waitUntil('closed', async () => (await palettePage()) === null);
  await a.clickMenu('cmd:insert.symbols');
  await waitUntil('open again', async () => (await palettePage()) !== null, 10_000);
  const again = (await palettePage())!;
  await again.getByTestId('palette-symbol').first().waitFor({ state: 'attached', timeout: 15_000 });
  const selectedTab = (): Promise<string | null> => again.locator('[role="tab"][aria-selected="true"]').first().getAttribute('data-tab', { timeout: 2000 }).catch(() => null);
  await waitUntil('the tab remembered', async () => (await selectedTab()) === 'relations', 10_000).catch(async (e: unknown) => {
    console.log(`  DEBUG selected ${await selectedTab()}, saved ${JSON.stringify((await settingsFile()).palette)}`);
    throw e;
  });
  const bounds = await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().endsWith('/palette.html'))!.getBounds());
  assert.deepEqual(bounds, want, 'the same place and size');
  await a.clickMenu('cmd:insert.symbols');
  await waitUntil('closed', async () => (await palettePage()) === null);

  // a second project window with its own palette: closing the window closes the palette
  const other = path.join(tmp, 'second');
  await mkdir(other, { recursive: true });
  await writeFile(path.join(other, 'main.tex'), MAIN);
  await a.path('open-folder', other);
  const [w2] = await Promise.all([a.app.waitForEvent('window'), a.clickMenu('open-folder')]);
  await w2.getByTestId('app').waitFor({ state: 'attached' });
  await waitUntil('second window open', async () => (await w2.title()).startsWith('second'), 30_000);
  await a.clickMenu('cmd:insert.symbols', 'second');
  const paletteOf = (): Promise<{ parent: string | null } | null> =>
    a.app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().endsWith('/palette.html'));
      return w ? { parent: w.getParentWindow()?.getTitle() ?? null } : null;
    });
  await waitUntil('the second window’s palette', async () => (await paletteOf()) !== null, 10_000);
  assert.match((await paletteOf())!.parent ?? '', /^second/);
  await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.getTitle().startsWith('second'))?.close());
  await waitUntil('the second window closed', async () => !(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.getTitle().startsWith('second')))), 30_000);
  await waitUntil('its palette closed with it', async () => (await paletteOf()) === null, 5000);
  assert.ok(await a.page.getByTestId('editor-text').isVisible(), 'the first window carries on');
});
