/**
 * The UI pass (docs/11 §5a–b; handover/ui-insert.md) in the real application against the real
 * session, hidden, with prompt.ts's seams answering every dialog: the command registry's Insert
 * menu and keys (the selection wrapped, fields and Return in them, also with the Vim and Emacs
 * key bindings, one undo step, several cursors, the focus rule,
 * one run per keystroke), the toolbar (dropdowns, the table picker, keyboard, Hide Toolbar,
 * "more"), the symbol palette (a window that never takes the focus; the id-only channel; the
 * package offer; Insert → Symbol), figures and files from the picker, environments, the Log
 * panel and the Problems rows on a run that stops, Show in Log after the engine was parked before
 * the errors and as the panel changes size, the command palette, and rebinding keys.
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

// Six pages with errors on pages 3 and 5: two of LaTeX's (their messages run over several lines)
// and TeX's own. A loop on each page gives the engine time, so that its checkpoints are far apart
// and a cursor put on page 2 or 3 takes the engine back there and parks it (the conductor's
// reposition), before the errors.
const PARA = 'Words of a paragraph that fills the page with ordinary text for the engine. '.repeat(12);
const BUSY = '\\count255=0 \\loop\\advance\\count255 by 1 \\ifnum\\count255<30000 \\repeat';
const PAGES = [
  '\\documentclass{article}',
  '\\begin{document}',
  '',
  ...[1, 2, 3, 4, 5, 6].flatMap((n) => [
    `\\section{Page ${n}}`,
    BUSY,
    PARA,
    '',
    n === 3 ? '\\begin{abstarct}' : n === 5 ? `${PARA}\\undefinedtwo` : PARA,
    ...(n === 3 ? [PARA, '\\end{abstarct}'] : []),
    '',
    BUSY,
    PARA,
    '\\newpage',
  ]),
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

async function bibPage(): Promise<Page | null> {
  return a.app.windows().find((w) => w.url().endsWith('/bib-panel.html')) ?? null;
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
  // the caret stands inside the current empty field's pill (drawn as two halves around it), not
  // at its left edge; the next field is one whole pill
  const caretInPill = async (): Promise<{ left: number; join: number; right: number; caret: number }> => {
    const l = (await a.page.locator('.cm-tf-field-empty-left').boundingBox())!;
    const r = (await a.page.locator('.cm-tf-field-empty-right').boundingBox())!;
    const c = (await a.page.locator('.cm-cursor-primary').first().boundingBox())!;
    return { left: l.x, join: l.x + l.width, right: r.x + r.width, caret: c.x };
  };
  const pill = await caretInPill();
  assert.ok(Math.abs(pill.join - pill.caret) <= 1.5 && pill.caret - pill.left >= 6 && pill.right - pill.caret >= 6, `caret inside the pill: ${JSON.stringify(pill)}`);
  assert.equal(await a.page.locator('.cm-tf-field-empty:not(.cm-tf-field-active)').count(), 1);
  await a.page.keyboard.type('a');
  await a.page.keyboard.press('Tab');
  await a.page.keyboard.type('b');
  await a.page.keyboard.press('Tab');
  await a.page.keyboard.type(' done');
  await waitText('\\frac{a}{b} done', (t) => t.includes('\\frac{a}{b} done'));
  // a block construct (⌃⌘U itemize) on lines of its own, its \item where the wrapper puts it: at
  // the list's level, as AUCTeX does (itemIndent "hanging", the default)
  await a.page.keyboard.press('Enter');
  await a.page.keyboard.press('Control+Meta+u');
  const t = await waitText('itemize', (s) => s.includes('\\begin{itemize}'));
  assert.match(t, /(^|\n)([ \t]*)\\begin\{itemize\}\n\2\\item ?\n\2\\end\{itemize\}/);
});

test('Return in a field does what Tab does, after an open completion list; Shift-Return a new line in it; Vim’s insert mode and Emacs too', async () => {
  const live = (): Promise<number> => a.page.locator('.cm-tf-fields-live').count();
  const keymapIs = async (k: string): Promise<void> => {
    await a.page.evaluate((x) => (window as never as { texforge: { settings: { set(v: unknown): Promise<unknown> } } }).texforge.settings.set({ editor: { keymap: x } }), k);
    await waitUntil(`the ${k} key bindings`, async () => (await probe(a.page, (ed) => ed.config().keymap)) === k, 5000);
  };
  await setText(MAIN);
  await select('foo.\n', true);
  await a.page.keyboard.press('Control+Meta+/');
  await waitText('\\frac{}{}', (t) => t.includes('\n\\frac{}{}\n'));
  // ⌃Space opens the list of commands in the first field: Return takes the one chosen and stays
  await a.page.keyboard.type('\\Rightarr'); // a command without arguments: one with them makes fields of its own
  await a.page.keyboard.press('Control+Space');
  const option = a.page.locator('.cm-tooltip-autocomplete li[aria-selected] .cm-completionLabel');
  await waitUntil('the completion list', async () => (await option.count()) === 1, 5000);
  const chosen = (await option.textContent())!;
  assert.equal(chosen, '\\Rightarrow');
  await sleep(150); // CodeMirror's interaction delay
  await a.page.keyboard.press('Enter');
  await waitText('the completion taken', (t) => t.includes(`\n\\frac{${chosen}}{}\n`)).catch(async (e) => { throw new Error(`${(e as Error).message} (${chosen}): ${JSON.stringify(await text())}`); });
  assert.equal(await live(), 1, 'still in the first field');
  // the next Return goes to the second field, the last one past it: the pills go, the cursor after
  await a.page.keyboard.press('Enter');
  await a.page.keyboard.type('b');
  await a.page.keyboard.press('Enter');
  await waitUntil('the fields ended', async () => (await live()) === 0, 5000);
  await a.page.keyboard.type(' done');
  await waitText('typed after the construct', (t) => t.includes(`\n\\frac{${chosen}}{b} done\n`));
  // Shift-Return: a new line inside the field, which stays current
  await a.page.keyboard.press('Enter');
  await a.page.keyboard.press('Control+Meta+/');
  await a.page.keyboard.type('x');
  await a.page.keyboard.press('Shift+Enter');
  await a.page.keyboard.type('y');
  await waitText('a line break in the field', (t) => /\n\\frac\{x\n[ \t]*y\}\{\}/.test(t));
  assert.equal(await live(), 1);
  await a.page.keyboard.press('Enter');
  await a.page.keyboard.type('z');
  await a.page.keyboard.press('Enter');
  await waitUntil('the fields ended', async () => (await live()) === 0, 5000);
  // outside fields Return is the editor's own: a new line
  await a.page.keyboard.press('Enter');
  await a.page.keyboard.type('next');
  await waitText('a new line after the construct', (t) => /\\frac\{x\n[ \t]*y\}\{z\}\n[ \t]*next/.test(t));

  // Emacs passes Return on; Vim's insert mode too (its normal mode keeps its own Return)
  for (const k of ['emacs', 'vim']) {
    await setText(MAIN); // with the default keys: Vim's normal mode would read the text as commands
    await keymapIs(k);
    await select('foo.\n', true);
    await a.page.keyboard.press('Control+Meta+/');
    await waitText(`\\frac{}{} (${k})`, (t) => t.includes('\n\\frac{}{}\n'));
    if (k === 'vim') await a.page.keyboard.press('i');
    await a.page.keyboard.type('p');
    await a.page.keyboard.press('Enter');
    await a.page.keyboard.type('q');
    assert.equal(await live(), 1, `in the second field (${k})`);
    await a.page.keyboard.press('Enter');
    await waitUntil(`the fields ended (${k})`, async () => (await live()) === 0, 5000);
    await waitText(`filled with Return (${k})`, (t) => t.includes('\n\\frac{p}{q}\n'));
    await keymapIs('default');
  }
});

test('a snippet being filled in is not flagged: dm’s empty field shows no errors until it ends empty; a lone backtick there', async () => {
  // `\[`, a line of spaces, `\]` is a paragraph inside display mathematics to TeX: errors, true
  // of the text, which the window holds while the field is being filled (editor field-hold.ts)
  const DOC = ['\\documentclass{article}', '\\begin{document}', 'A sentence before the display.', '', 'And one after it.', '\\end{document}', ''].join('\n');
  const setSnippets = (on: boolean): Promise<unknown> =>
    a.page.evaluate((x) => (window as never as { texforge: { settings: { set(p: unknown): Promise<unknown> } } }).texforge.settings.set({ snippets: { enabled: x } }), on);
  /** The error messages the session has sent since the log's entry `from` (what it reported, shown or not). */
  const reported = (from: number): Promise<string[]> =>
    a.page.evaluate((n) => {
      const log = (window as never as { __tf: { log: Array<{ dir: string; type: string; m: { items?: Array<{ severity: string; message: string }> } }> } }).__tf.log;
      return log.slice(n).flatMap((r) => (r.dir === 'in' && r.type === 'diagnostics' ? (r.m.items ?? []).filter((d) => d.severity === 'error').map((d) => d.message) : []));
    }, from);
  const logLength = (): Promise<number> => a.page.evaluate(() => (window as never as { __tf: { log: unknown[] } }).__tf.log.length);
  const marked = (): Promise<Array<{ line: number; severity: string; message: string }>> => probe(a.page, (ed) => ed.marked());
  const problemRows = (): Promise<number> => a.page.getByTestId('problem').count();
  const badge = (): Promise<boolean> => a.page.getByTestId('log-badge').isVisible();
  const DISPLAY_ERROR = /Missing \$ inserted|Display math should end with \$\$|Bad math environment delimiter/;

  await setText(DOC);
  await waitUntil('the document settled without errors', async () => (await phase()) === 'settled' && (await marked()).length === 0, 120_000);
  await a.clickMenu('show-problems');
  await setSnippets(true);
  await waitUntil('snippets on', async () => (await settingsFile()).snippets?.enabled === true, 5000);

  // dm on the empty line: errors reported, none shown (markers, Problems, the error count)
  await select('display.\n', true);
  let from = await logLength();
  let e0 = await epoch();
  await a.page.keyboard.type('dm');
  await waitText('dm expanded, the cursor in its field', (t) => /display\.\n\\\[\n[ \t]+\n\\\]\nAnd one/.test(t));
  await waitUntil('the session reported the display’s errors', async () => (await reported(from)).some((m) => DISPLAY_ERROR.test(m)), 60_000);
  await waitUntil('the run settled', async () => (await phase()) === 'settled' && (await epoch()) > e0, 60_000);
  await sleep(1200); // past the error count's own pause
  assert.deepEqual(await marked(), [], 'no marker while the field is empty');
  assert.equal(await problemRows(), 0, 'no Problems row while the field is empty');
  assert.equal(await badge(), false, 'no error count while the field is empty');

  // a backtick on the field's line is itself (mathematics), and `a is \alpha
  await a.page.keyboard.type('`');
  await waitText('a lone backtick', (t) => /\\\[\n[ \t]+`\n\\\]/.test(t));
  e0 = await epoch();
  await a.page.keyboard.type('a');
  await waitText('`a is \\alpha', (t) => /\\\[\n[ \t]+\\alpha\n\\\]/.test(t));
  await waitUntil('typeset with the field filled', async () => (await phase()) === 'settled' && (await epoch()) > e0, 60_000);
  await sleep(1200);
  assert.deepEqual(await marked(), [], 'no marker once filled');
  assert.equal(await badge(), false, 'no error count once filled');
  await a.page.keyboard.press('Tab');

  // the same display left empty (Escape): what was held is shown at once, it is real
  await setText(DOC);
  await waitUntil('settled again', async () => (await phase()) === 'settled' && (await marked()).length === 0, 60_000);
  await select('display.\n', true);
  from = await logLength();
  e0 = await epoch();
  await a.page.keyboard.type('dm');
  await waitText('dm expanded', (t) => /display\.\n\\\[\n[ \t]+\n\\\]\nAnd one/.test(t));
  await waitUntil('reported again', async () => (await reported(from)).some((m) => DISPLAY_ERROR.test(m)), 60_000);
  await waitUntil('settled', async () => (await phase()) === 'settled' && (await epoch()) > e0, 60_000);
  assert.deepEqual(await marked(), [], 'held while the field is empty');
  const pills = (): Promise<number> => a.page.locator('.cm-tf-field').count();
  assert.ok((await pills()) > 0, 'the field is live');
  await a.page.keyboard.press('Escape');
  await waitUntil('shown once the fields end with the field empty', async () => (await marked()).some((m) => m.severity === 'error' && m.line >= 5 && m.line <= 6), 5000).catch(async (e: unknown) => {
    const last = await a.page.evaluate(() => {
      const log = (window as never as { __tf: { log: Array<{ dir: string; type: string; m: { items?: Array<{ severity: string; message: string; line?: number; version?: number }> } }> } }).__tf.log;
      const d = log.filter((r) => r.dir === 'in' && r.type === 'diagnostics').slice(-3);
      return d.map((r) => (r.m.items ?? []).map((x) => `${x.severity}:${x.line}@${x.version}:${x.message}`));
    });
    console.log(`  DEBUG pills ${await pills()}, completion ${await a.page.locator('.cm-tooltip-autocomplete').isVisible()}, marked ${JSON.stringify(await marked())}, focused ${JSON.stringify(await focused())}, last lists ${JSON.stringify(last)}, text ${JSON.stringify(await text())}`);
    throw e;
  });
  await waitUntil('in Problems', async () => (await problemRows()) > 0, 5000);
  await waitUntil('and counted', badge, 5000);

  await setSnippets(false);
  await waitUntil('snippets off', async () => (await settingsFile()).snippets?.enabled === false, 5000);
  await setText(MAIN);
  await waitUntil('settled on MAIN', async () => (await phase()) === 'settled' && (await marked()).length === 0, 60_000);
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

// ---------------------------------------------------------------- the bibliography panel

const BIB = String.raw`@book{skyrms2004, author = {Skyrms, Brian}, title = {The Stag Hunt and the Evolution of Social Structure}, publisher = {Cambridge University Press}, year = {2004}}
@article{godel1931, author = {G{\"o}del, Kurt}, title = {{\"U}ber formal unentscheidbare S{\"a}tze}, journal = {Monatshefte f{\"u}r Mathematik und Physik}, volume = {38}, pages = {173--198}, year = {1931}}
@book{lewis1969, author = {Lewis, David}, title = {Convention: A Philosophical Study}, publisher = {Harvard University Press}, year = {1969}}
`;

test('the bibliography panel: the .bib files the document names, search, ticks, Insert at the cursor or into the citation there; only served keys', async () => {
  await writeFile(path.join(proj, 'refs.bib'), BIB);
  const doc = MAIN.replace('\\usepackage{booktabs}', '\\usepackage{booktabs}\n\\usepackage{natbib}').replace('\\end{document}', '\\bibliographystyle{plainnat}\n\\bibliography{refs}\n\\end{document}');
  await setText(doc);
  await select('foo.\n', true);
  await a.clickMenu('cmd:insert.bibliography');
  await waitUntil('the panel window', async () => (await bibPage()) !== null, 10_000);
  const bib = (await bibPage())!;
  const entries = bib.locator('[data-testid="bib-entry"]');
  await waitUntil('its three entries', async () => (await entries.count()) === 3, 20_000);

  const props = await a.app.evaluate(({ BrowserWindow, app }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('/bib-panel.html'))!;
    const metric = app.getAppMetrics().find((m) => m.pid === w.webContents.getOSProcessId());
    return { focusable: w.isFocusable(), onTop: w.isAlwaysOnTop(), parent: w.getParentWindow()?.webContents.getURL() ?? null, sandboxed: metric?.sandboxed };
  });
  assert.equal(props.focusable, false, 'takes the keyboard only for its search field');
  assert.equal(props.onTop, true);
  assert.match(props.parent ?? '', /^texforge:\/\/app\//);
  assert.notEqual(props.sandboxed, false, 'its renderer is sandboxed');
  assert.deepEqual(
    await bib.evaluate(() => [typeof (window as never as { texforge?: unknown }).texforge, typeof (window as never as { bibPanel?: unknown }).bibPanel, typeof (globalThis as never as { process?: unknown }).process, typeof (globalThis as never as { require?: unknown }).require]),
    ['undefined', 'object', 'undefined', 'undefined'],
  );
  assert.match(await bib.getByTestId('bib-sources').innerText(), /refs\.bib\s+3 entries/);
  const godel = await entries.filter({ hasText: 'godel1931' }).innerText();
  assert.match(godel, /Kurt Gödel \(1931\)\. “Über formal unentscheidbare Sätze”\. Monatshefte für Mathematik und Physik, 38, 173–198\./);
  // natbib loaded: \citep first
  await waitUntil('\\citep chosen', async () => (await bib.getByTestId('bib-command').inputValue()) === 'citep', 10_000);

  // search, tick, Insert: a new citation at the cursor, the editor keeps the keyboard
  await bib.getByTestId('bib-search-input').fill('stag hunt');
  await waitUntil('one match', async () => (await entries.count()) === 1 && (await entries.first().getAttribute('data-key')) === 'skyrms2004');
  await entries.first().click();
  assert.equal(await entries.first().getAttribute('aria-selected'), 'true');
  await bib.getByTestId('bib-insert').click();
  await waitText('\\citep{skyrms2004}', (t) => t.includes('foo.\n\\citep{skyrms2004}'));
  assert.ok(await editorFocused(), 'typing goes on in the editor');
  assert.doesNotMatch(await bib.getByTestId('bib-status').innerText(), /ticked/, 'the ticks go after an Insert');

  // inside that citation: Return in the search field cites the highlighted entry into its list
  await select('\\citep{skyrms2004', true);
  await bib.getByTestId('bib-search-input').fill('godel');
  await bib.getByTestId('bib-search-input').press('Enter');
  await waitText('a key added to the list', (t) => t.includes('\\citep{skyrms2004,godel1931}'));

  // each word a regular expression, as typed into the field
  const shown = async (): Promise<string> => (await Promise.all((await entries.all()).map((e) => e.getAttribute('data-key')))).join(' ');
  await bib.getByTestId('bib-search-input').fill('skyrms|lewis');
  await waitUntil('an alternation', async () => (await shown()) === 'skyrms2004 lewis1969');
  await bib.getByTestId('bib-search-input').fill('^l');
  await waitUntil('an anchor on the key', async () => (await shown()) === 'lewis1969');
  await bib.getByTestId('bib-search-input').fill('19[0-3]\\d press');
  await waitUntil('a class and a second word', async () => (await shown()) === '');
  await bib.getByTestId('bib-search-input').fill('19[0-3]\\d');
  await waitUntil('a class', async () => (await shown()) === 'godel1931');

  // ticks are kept across searches and cited in the order ticked; the command chosen is remembered
  await bib.getByTestId('bib-search-input').fill('lewis');
  await waitUntil('lewis', async () => (await entries.count()) === 1 && (await entries.first().getAttribute('data-key')) === 'lewis1969');
  await entries.first().click();
  await bib.getByTestId('bib-search-input').fill('skyrms');
  await waitUntil('skyrms', async () => (await entries.count()) === 1 && (await entries.first().getAttribute('data-key')) === 'skyrms2004');
  await entries.first().click();
  assert.match(await bib.getByTestId('bib-status').innerText(), /2 ticked/);
  assert.equal(await bib.getByTestId('bib-insert').innerText(), 'Insert 2');
  await bib.getByTestId('bib-command').selectOption('citet');
  await waitUntil('the command remembered', async () => (await settingsFile()).bibPanel?.command === 'citet', 5000);
  await select('Hello world', true);
  await bib.getByTestId('bib-insert').click();
  await waitText('two keys, in the order ticked', (t) => t.includes('Hello world\\citet{lewis1969,skyrms2004}'));

  // main cites only keys it served this panel, with a command from its list
  const before = await text();
  await bib.evaluate(() => {
    const api = (window as never as { bibPanel: { insert(k: string[], c: string): void } }).bibPanel;
    api.insert(['nosuchkey', '\\input{/etc/passwd}'], 'cite');
    api.insert(['lewis1969'], 'input');
  });
  await sleep(300);
  assert.equal(await text(), before, 'nothing cited');

  // the .bib file changes on disk: the panel follows
  await writeFile(path.join(proj, 'refs.bib'), BIB + '@misc{nash1950, author = {Nash, John}, title = {Equilibrium Points in n-Person Games}, year = {1950}}\n');
  await bib.getByTestId('bib-search-input').fill('');
  await waitUntil('the new entry', async () => (await entries.count()) === 4, 20_000);

  // the same command closes it
  await a.clickMenu('cmd:insert.bibliography');
  await waitUntil('panel closed', async () => !(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.webContents.getURL().endsWith('/bib-panel.html')))));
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

/** The Log panel as shown: its text, the line Show in Log marked, and where that is in the body. */
const logShown = (): Promise<{ text: string; errors: string[]; flash: string | null; above: number; below: number; line: number }> =>
  a.page.getByTestId('log-body').evaluate((b) => {
    const lines = [...b.querySelectorAll('.log-line')] as HTMLElement[];
    const f = b.querySelector('.log-line.flash') as HTMLElement | null;
    const br = b.getBoundingClientRect();
    const fr = f?.getBoundingClientRect();
    return {
      text: lines.map((l) => l.textContent).join('\n'),
      errors: lines.map((l) => l.textContent ?? '').filter((t) => t.startsWith('! ')),
      flash: f?.textContent ?? null,
      // the marked line's room above and below it inside the body's visible area
      above: fr ? fr.top - br.top - b.clientTop : -1,
      below: fr ? br.top + b.clientTop + b.clientHeight - fr.bottom : -1,
      line: fr?.height ?? 0,
    };
  });

/** The log shown is the whole log of the six pages, with their three errors, and `error` marked in view, not at an edge. */
async function wholeAt(error: string): Promise<void> {
  await waitUntil(`${error} marked`, async () => (await logShown()).flash?.startsWith(error) === true, 20_000).catch(async (e: unknown) => {
    const l = await logShown();
    console.log(`  log: ${l.text.split('\n').length} lines, errors ${JSON.stringify(l.errors)}, marked ${JSON.stringify(l.flash)}`);
    throw e;
  });
  // what may still come for the panel (an index asked for as it opened) has come
  await sleep(800);
  const l = await logShown();
  assert.match(l.text, /Output written on main\.pdf \(6 pages/, 'the whole log');
  assert.deepEqual(l.errors, ['! LaTeX Error: Environment abstarct undefined.', '! LaTeX Error: \\begin{document} ended by \\end{abstarct}.', '! Undefined control sequence.']);
  assert.ok(l.flash?.startsWith(error), `marked: ${l.flash}`);
  assert.ok(l.above >= l.line && l.below >= l.line, `the line in view, not at an edge: ${l.above} px above it, ${l.below} px below`);
}

test('Show in Log after a click on a problem’s row and More, and after Fit Width: the whole log of the problems listed, the error’s line in view', async () => {
  const e0 = await epoch();
  await setText(PAGES);
  await waitUntil('settled, the errors listed', async () => (await phase()) === 'settled' && (await epoch()) > e0 && (await a.page.locator('[data-testid="problem"].error').count()) >= 3, 180_000);
  await a.clickMenu('show-problems');

  // A click on the row puts the cursor on the error's line, and the engine is taken back there
  // and parked: the log it has is cut before the errors. More and Show in Log show the log of the
  // run whose errors are listed, whole, at the error (a LaTeX error, whose message is several lines).
  const latex = a.page.locator('[data-testid="problem"]', { hasText: 'Environment abstarct undefined' }).first();
  const at = PAGES.split('\n').indexOf('\\begin{abstarct}') + 1;
  await latex.getByTestId('problem-message').click();
  await waitUntil('the cursor at the error', async () => (await lineAtCursor()) === at);
  await sleep(1500);
  await latex.getByTestId('problem-toggle').click();
  await waitUntil('the log’s lines around it', async () => (await latex.getByTestId('problem-context').innerText().catch(() => '')).includes('! LaTeX Error: Environment abstarct undefined.'), 10_000);
  await latex.getByTestId('problem-show-log').click();
  await a.page.getByTestId('log-panel').waitFor({ state: 'visible' });
  await wholeAt('! LaTeX Error: Environment abstarct undefined.');
  await a.page.getByTestId('log-close').click();

  // The cursor on page 2 (the engine parked there), the preview zoomed and then Fit Width: Show
  // in Log of TeX's error on page 5.
  await select('Page 2}', true);
  await sleep(1500);
  await a.clickMenu('zoom-in');
  await a.clickMenu('zoom-fit-width');
  await sleep(1000);
  const undefinedCs = a.page.locator('[data-testid="problem"]', { hasText: 'Undefined control sequence' }).first();
  await undefinedCs.getByTestId('problem-show-log').click();
  await a.page.getByTestId('log-panel').waitFor({ state: 'visible' });
  await wholeAt('! Undefined control sequence.');
  await a.page.getByTestId('log-close').click();

  // The panel's size changes as it opens (the window made shorter at once): the line is centred
  // again once the panel has its size.
  const win = (size: [number, number] | null): Promise<[number, number]> =>
    a.app.evaluate(({ BrowserWindow }, s) => {
      const w = BrowserWindow.getAllWindows().sort((x, y) => x.id - y.id)[0]!;
      const was = w.getContentSize() as [number, number];
      if (s) w.setContentSize(s[0], s[1]);
      return was;
    }, size);
  const size = await win(null);
  try {
    await undefinedCs.getByTestId('problem-show-log').click();
    await win([size[0], Math.max(420, size[1] - 420)]);
    await a.page.getByTestId('log-panel').waitFor({ state: 'visible' });
    await wholeAt('! Undefined control sequence.');
  } finally {
    await win(size);
  }
  await a.page.getByTestId('log-close').click();

  const e1 = await epoch();
  await setText(MAIN);
  await waitUntil('settled again', async () => (await phase()) === 'settled' && (await epoch()) > e1, 120_000);
});

// ---------------------------------------------------------------- the command palette

test('Edit → Go to Line… and Edit → Toggle Comment: menu items with keys; the menu, the key, the palette run them', async () => {
  assert.deepEqual(await menuInfo('cmd:edit.go-to-line'), { label: 'Go to Line…', visible: true, enabled: true, accelerator: 'Cmd+L' });
  assert.deepEqual(await menuInfo('cmd:edit.toggle-comment'), { label: 'Toggle Comment', visible: true, enabled: true, accelerator: 'Cmd+/' });
  await setText(MAIN);
  await select('Hello', true);
  assert.equal(await lineAtCursor(), 5);
  const box = a.page.getByTestId('go-to-line');
  const field = a.page.getByTestId('go-to-line-input');
  const hint = a.page.getByTestId('go-to-line-hint');

  // the menu: a window over the editor, centred, its field empty and focused; the line under it
  // says where Return goes as the field is typed in; Return goes, the editor has the keys again
  await a.clickMenu('cmd:edit.go-to-line');
  await field.waitFor({ state: 'visible' });
  assert.equal(await field.inputValue(), '');
  assert.equal(await field.evaluate((f) => f === (f.getRootNode() as ShadowRoot).activeElement), true, 'the field has the keyboard');
  assert.match(await hint.innerText(), /On line 5 of 8\./);
  const pane = (await a.page.getByTestId('editor-pane').boundingBox())!;
  const b = (await box.boundingBox())!;
  assert.ok(Math.abs(b.x + b.width / 2 - (pane.x + pane.width / 2)) < 30, 'centred over the editor');
  assert.ok(b.y > pane.y && b.y < pane.y + pane.height / 2, 'in its upper half');
  assert.ok((await field.evaluate((f) => parseFloat(getComputedStyle(f).fontSize))) >= 20, 'a large field');
  await field.fill('2');
  assert.match(await hint.innerText(), /Return goes to line 2\./);
  await field.fill('x');
  assert.match(await hint.innerText(), /Not a line/);
  await field.press('Enter');
  assert.ok(await box.isVisible(), 'Return on something that is not a line stays');
  await field.fill('2');
  await field.press('Enter');
  await waitUntil('line 2', async () => (await lineAtCursor()) === 2);
  assert.ok(await box.isHidden(), 'the window closed');
  assert.ok(await editorFocused(), 'typing goes on in the editor');

  // ⌘L at once after, a relative line with a column (1-based); Escape leaves the cursor
  await a.page.keyboard.press('Meta+l');
  await field.waitFor({ state: 'visible' });
  await field.fill('+3:4');
  assert.match(await hint.innerText(), /line 5, column 4/);
  await field.press('Enter');
  await waitUntil('line 5, column 4', async () => (await lineAtCursor()) === 5 && (await probe(a.page, (ed) => ed.cursor())) === (await text()).indexOf('Hello') + 3);
  assert.ok(await editorFocused());
  await a.page.keyboard.press('Meta+l');
  await field.waitFor({ state: 'visible' });
  await field.fill('1');
  await field.press('Escape');
  await box.waitFor({ state: 'hidden' });
  assert.equal(await lineAtCursor(), 5, 'Escape went nowhere');
  assert.ok(await editorFocused());
  // a click in the text closes it too, and the click places the cursor as usual
  await a.page.keyboard.press('Meta+l');
  await field.waitFor({ state: 'visible' });
  await a.page.getByTestId('editor-text').click({ position: { x: 40, y: 5 } });
  await box.waitFor({ state: 'hidden' });
  assert.ok(await editorFocused());

  // Toggle Comment: the menu puts % before each line of the selection, ⌘/ takes it away
  await probe(a.page, (ed, [f, t]: [number, number]) => ed.select(f, t), [(await text()).indexOf('\\usepackage{amsmath}'), (await text()).indexOf('\\usepackage{booktabs}') + 3]);
  await a.clickMenu('cmd:edit.toggle-comment');
  await waitText('both lines commented', (t) => t.includes('% \\usepackage{amsmath}\n% \\usepackage{booktabs}\n\\begin'));
  await focusEditor();
  await a.page.keyboard.press('Meta+/');
  await waitText('and back', (t) => t === MAIN);
  // the cursor's line alone, by the key
  await select('Hello', true);
  await a.page.keyboard.press('Meta+/');
  await waitText('one line commented', (t) => t.includes('\\begin{document}\n% Hello world'));
  await a.page.keyboard.press('Meta+z');
  await waitText('undone', (t) => t === MAIN);
});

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
