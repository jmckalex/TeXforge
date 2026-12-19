/**
 * Keys and line breaks in the editor, in the real application (hidden window, scratch user data):
 *
 *   option-q     Option-Q re-wraps the paragraph and types nothing. CodeMirror reads Option with a
 *                letter on a Mac as the character it types (œ) and never looked up Alt-q, so the
 *                page typed œ and the menu re-wrapped as well. The key is sent as macOS sends it
 *                (key "œ", text "œ"), through the DevTools protocol; Option-W, which nothing takes,
 *                still types ∑ (the control).
 *   home-end     Home and End scroll to the top and the bottom and leave the cursor; Shift-End
 *                selects to the end.
 *   kept breaks  Return inside a paragraph ends the line with a tab, drawn ↵; Option-Q keeps that
 *                break and fills the rest; text typed after the ↵ goes before it; Backspace at the
 *                start of the next line takes it; Edit → Keep Line Break marks and unmarks; Project →
 *                Hard Wrap → Keep Typed Line Breaks turns it off and on (settings.json).
 *   tab          Tab re-indents as AUCTeX's does (editor.tabReindents, on by default): a mis-indented
 *                \item goes to its list's level and the cursor from its indentation to its text; an
 *                item's continuation goes one step in, the cursor staying with the text; with a
 *                selection, every line it touches; Tab in an insertion's field still moves to the
 *                next field; turned off (as the Settings window writes it), Tab indents by a unit,
 *                at once, and turned on again re-indents.
 *   braces       A long \footnote{…} typed in fill mode: its continuation lines go two spaces
 *                deeper (brace indentation, on by default), the text after its `}` back at the
 *                paragraph's level, the same as Rewrap Paragraph gives; a line inside it has the
 *                soft wrap's hanging indent as wide as its own.
 *   soft wrap    On by default: a long indented line takes several rows and nothing scrolls
 *                sideways; its later rows start under its text (the hanging indent), a click in
 *                that indent and ⌘← / ↓ work by rows; View → Soft Wrap turns it off (one row, a
 *                sideways scroll, settings.json) and on again; the text is the same, and so is
 *                the file once saved.
 *
 *   npm run e2e:editing -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { CDPSession, Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { applyChanges, formatParagraph } from '@texforge/wrap';
import { App, sleep, waitUntil } from './harness.ts';

let tmp = '';
let a: App;
let cdp: CDPSession;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const ed = <T>(p: Page, fn: (e: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const text = (): Promise<string> => ed(a.page, (e) => e.text());
const cursor = (): Promise<number> => ed(a.page, (e) => e.cursor());
const scroller = (): Promise<{ top: number; max: number }> =>
  a.page.getByTestId('editor-text').evaluate((el) => {
    const s = el.closest('.cm-scroller')!;
    return { top: s.scrollTop, max: s.scrollHeight - s.clientHeight };
  });
/** The text after Rewrap Paragraph at `pos`, as the wrap engine makes it with the app's settings. */
const rewrapped = (t: string, pos: number): string =>
  applyChanges(t, formatParagraph(t, pos, { mode: 'fill', column: 80, keepMarkedBreaks: true }));

async function cursorAt(pos: number): Promise<void> {
  await ed(a.page, (e, x: number) => e.select(x), pos);
  await a.page.getByTestId('editor-text').focus();
}

/** A key with Option held, as macOS sends it: the character it types is the key and the text. */
async function option(key: string, code: string, keyCode: number, unmodified: string): Promise<void> {
  const base = { modifiers: 1, key, code, windowsVirtualKeyCode: keyCode };
  await cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyDown', text: key, unmodifiedText: unmodified });
  await cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
}

/** A long, indented line: soft wrap shows it on several rows, each under its text. */
const LONG_ITEM = `  \\item Soft wrap ${'shows this item on several rows of the pane, each row after the first under the text of the item, '.repeat(3).trim()}`;

/** Lines for Tab to re-indent: a mis-indented \item, an item's continuation, a quotation. */
const TAB_LINES = [
  '\\begin{enumerate}', '      \\item Tab puts this item at the level of its list.', '\\item A second item', 'whose text goes on.', '\\end{enumerate}',
  '', '\\begin{quote}', 'Quoted line one.', '        Quoted line two.', '\\end{quote}',
].join('\n');

const PARAGRAPH = [
  'The 1957 film is not only a famous courtroom drama,',
  'but a frequently cited example of how deliberation benefits group decisions. The film has a racial element to the deliberation, the film is silent as to the',
  'identity of the defendant.',
  'When a straw vote is taken shortly after the jury retires, a guilty verdict seems almost certain.',
].join('\n');

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-editing-')));
  const paper = path.join(tmp, 'paper');
  const filler = Array.from({ length: 150 }, (_, i) => `Paragraph ${i + 1} of plain running text.`).join('\n\n');
  await mkdir(paper, { recursive: true });
  await writeFile(path.join(paper, 'main.tex'), ['\\documentclass{article}', '\\begin{document}', PARAGRAPH, '', TAB_LINES, '', filler, '', '\\begin{itemize}', LONG_ITEM, '\\end{itemize}', '\\end{document}', ''].join('\n'));
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', wrap: { mode: 'fill', column: 80 }, spellcheck: false } } });
  await a.path('open-folder', paper);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex on screen', async () => (await ed(a.page, (e) => e.file()).catch(() => null)) === 'main.tex', 60_000);
  cdp = await a.page.context().newCDPSession(a.page);
});

after(async () => {
  await a?.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('Home and End scroll to the top and the bottom; the cursor stays', async () => {
  const at = (await text()).indexOf('Paragraph 60 ');
  await cursorAt(at);
  await a.page.keyboard.press('End');
  await waitUntil('scrolled to the bottom', async () => {
    const s = await scroller();
    return s.max > 0 && s.max - s.top < 2;
  }, 5000);
  assert.equal(await cursor(), at, 'End leaves the cursor');
  await a.page.keyboard.press('Home');
  await waitUntil('scrolled to the top', async () => (await scroller()).top < 2, 5000);
  assert.equal(await cursor(), at, 'Home leaves the cursor');
  await a.page.keyboard.press('Shift+End');
  assert.equal(await cursor(), (await text()).length, 'Shift-End: the selection runs to the end');
  await cursorAt(0);
});

test('Option-Q re-wraps the paragraph and types nothing; Option-W still types ∑', async () => {
  const before = await text();
  await cursorAt(before.indexOf('Paragraph 2 ') + 'Paragraph 2'.length);
  await option('∑', 'KeyW', 87, 'w');
  await waitUntil('∑ typed (the control)', async () => (await text()).includes('Paragraph 2∑'), 5000);
  await a.page.keyboard.press('Backspace');
  assert.equal(await text(), before);

  await cursorAt(before.indexOf('famous'));
  await option('œ', 'KeyQ', 81, 'q');
  await waitUntil('the paragraph re-wrapped', async () => (await text()) !== before, 5000);
  const after = await text();
  assert.ok(!after.includes('œ'), 'no œ typed');
  assert.equal(after, rewrapped(before, before.indexOf('famous')), 'the paragraph filled, nothing else');
  // undo, to the text as it was
  await a.page.keyboard.press('Meta+z');
  await waitUntil('undone', async () => (await text()) === before, 5000);
});

test('kept breaks: Return marks the break (↵), Option-Q keeps it, typing and Backspace keep the mark at the end', async () => {
  const before = await text();
  await cursorAt(before.indexOf(' the film is silent'));
  await a.page.keyboard.press('Enter');
  await waitUntil('the line ends with the mark', async () => (await text()).includes('deliberation,\t\nthe film is silent'), 5000);
  assert.ok((await a.page.locator('.cm-tf-keptBreak').count()) >= 1, '↵ is drawn');

  const marked = await text();
  await cursorAt(marked.indexOf('famous'));
  await option('œ', 'KeyQ', 81, 'q');
  await waitUntil('re-wrapped', async () => (await text()) !== marked, 5000);
  const t = await text();
  assert.equal(t, rewrapped(marked, marked.indexOf('famous')));
  assert.ok(t.includes('deliberation,\t\nthe film is silent as to the identity of the defendant.'), 'the kept break stayed, the rest is filled');

  // text typed just after the ↵ goes before it
  const end = t.indexOf('deliberation,\t') + 'deliberation,\t'.length;
  await cursorAt(end);
  await a.page.keyboard.type('X');
  await waitUntil('typed before the mark', async () => (await text()).includes('deliberation,X\t\n'), 5000);
  await a.page.keyboard.press('Backspace');
  await waitUntil('X gone', async () => (await text()).includes('deliberation,\t\nthe film'), 5000);

  // Backspace at the start of the next line joins the lines and takes the mark
  const next = (await text()).indexOf('the film is silent');
  await cursorAt(next);
  await a.page.keyboard.press('Backspace');
  await waitUntil('joined, no mark', async () => {
    const x = await text();
    return x.includes('deliberation,the') && !x.includes('\t');
  }, 5000);
  assert.equal(await a.page.locator('.cm-tf-keptBreak').count(), 0);
});

test('Edit → Keep Line Break, and Project → Hard Wrap → Keep Typed Line Breaks', async () => {
  const firstLine = async (): Promise<string> => (await text()).split('\n').find((l) => l.startsWith('The 1957'))!;
  await cursorAt((await text()).indexOf('The 1957'));
  await a.clickMenu('cmd:edit.keep-line-break');
  await waitUntil('marked', async () => (await firstLine()).endsWith('\t'), 5000);
  assert.ok((await a.page.locator('.cm-tf-keptBreak').count()) >= 1, '↵ is drawn');
  await a.clickMenu('cmd:edit.keep-line-break');
  await waitUntil('unmarked', async () => !(await text()).includes('\t'), 5000);
  // not where a blank line follows: there is no break to keep
  await cursorAt((await text()).indexOf('Paragraph 3 '));
  await a.clickMenu('cmd:edit.keep-line-break');
  await sleep(300);
  assert.ok(!(await text()).includes('\t'));

  assert.equal((await a.menuItem('wrap-keep-breaks'))?.checked, true, 'on by default');
  await a.clickMenu('wrap-keep-breaks');
  await waitUntil('written to settings.json', async () => {
    const s = JSON.parse(await readFile(path.join(a.userData, 'settings.json'), 'utf8')) as { editor: { wrap: { keepBreaks?: boolean } } };
    return s.editor.wrap.keepBreaks === false;
  }, 5000);
  await waitUntil('the menu says off', async () => (await a.menuItem('wrap-keep-breaks'))?.checked === false, 5000);
  await sleep(300);
  await cursorAt((await text()).indexOf(' a guilty'));
  await a.page.keyboard.press('Enter');
  await sleep(300);
  assert.ok(!(await text()).includes('\t'), 'off: Return marks nothing');
  await a.page.keyboard.press('Backspace');
  await a.clickMenu('wrap-keep-breaks');
  await waitUntil('the menu says on', async () => (await a.menuItem('wrap-keep-breaks'))?.checked === true, 5000);
});

test('snippets are off by default; turned on in Settings, they expand as typed', async () => {
  const start = await text();
  const at = start.indexOf('Paragraph 5 ') + 'Paragraph 5'.length;
  await cursorAt(at);
  await a.page.keyboard.type(' mk');
  await sleep(500);
  assert.ok((await text()).includes('Paragraph 5 mk of'), 'off: `mk` stays as typed');
  for (let i = 0; i < 3; i++) await a.page.keyboard.press('Backspace');
  await waitUntil('back as it was', async () => (await text()) === start, 5000);

  // as Settings → Snippets and Scripts → Expand snippets writes it
  const set = (enabled: boolean): Promise<unknown> =>
    a.page.evaluate((on) => (window as never as { texforge: { settings: { set(p: unknown): Promise<unknown> } } }).texforge.settings.set({ snippets: { enabled: on } }), enabled);
  await set(true);
  await waitUntil('written to settings.json', async () => JSON.parse(await readFile(path.join(a.userData, 'settings.json'), 'utf8')).snippets?.enabled === true, 5000);
  await cursorAt(at);
  await a.page.keyboard.type(' mk');
  await waitUntil('on: `mk` gives inline mathematics', async () => (await text()).includes('Paragraph 5 $$ of') && (await cursor()) === at + 2, 5000);
  await a.page.keyboard.press('Escape');
  await set(false);
  await ed(a.page, (e, x: number) => e.select(x, x + 3), at);
  await a.page.keyboard.press('Backspace');
  await waitUntil('back as it was', async () => (await text()) === start, 5000);
});

test('a typed `$` pair is an inline formula, not `$$`; `$$` typed on purpose is display mathematics', async () => {
  const start = await text();
  const at = start.indexOf('Paragraph 7 ') + 'Paragraph 7'.length;
  /** Whether `word` on the line starting `Paragraph 7 ` is drawn as a token (mathematics here), not as plain text. */
  const asToken = (word: string): Promise<boolean | null> =>
    a.page.getByTestId('editor-text').evaluate((el, w) => {
      const line = [...el.querySelectorAll('.cm-line')].find((l) => (l.textContent ?? '').startsWith('Paragraph 7 '));
      if (!line) return null;
      const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) if ((n.textContent ?? '').includes(w)) return n.parentElement !== line;
      return null;
    }, word);
  await cursorAt(at);
  await a.page.keyboard.type(' $');
  await waitUntil('the pair typed', async () => (await text()).includes('Paragraph 7 $$ of plain') && (await cursor()) === at + 2, 5000);
  await sleep(200);
  assert.equal(await asToken('plain'), false, 'after `$|$` the line is text');
  // the second `$` steps over the closing one: `$$`, display mathematics once something follows
  await a.page.keyboard.type('$ ');
  await waitUntil('`$$ ` typed', async () => (await text()).includes('Paragraph 7 $$  of plain'), 5000);
  await waitUntil('display mathematics', async () => (await asToken('plain')) === true, 5000);
  await ed(a.page, (e, x: number) => e.select(x, x + 4), at);
  await a.page.keyboard.press('Backspace');
  await waitUntil('back as it was', async () => (await text()) === start, 5000);
});

test('braces: a long footnote typed in fill mode is indented inside its braces, the text after it is not', async () => {
  const p = a.page;
  const start = await text();
  const at = start.indexOf('Paragraph 9 of plain running text.') + 'Paragraph 9 of plain running text.'.length;
  const note = 'The note runs on for long enough that the wrapper has to break it over several lines of the file, which it does at the column, as for any other text of the paragraph.';
  const after = 'And the paragraph goes on after the note, with enough words to need a line of its own.';
  await cursorAt(at);
  // `{` closes itself, and the `}` typed at the end steps over the one it put there
  await p.keyboard.type(` See the note.\\footnote{${note}} ${after}`);
  await waitUntil('typed', async () => (await text()).includes('own.\n\nParagraph 10 '), 10_000);
  const t = await text();
  const from = t.lastIndexOf('\n', at) + 1;
  const to = t.indexOf('\n\nParagraph 10 ');
  const lines = t.slice(from, to).split('\n');
  const open = lines.findIndex((l) => l.includes('\\footnote{'));
  const close = lines.findIndex((l) => l.includes('}'));
  assert.ok(open === 0 && close >= 2, `the note over several lines:\n${lines.join('\n')}`);
  for (const l of lines.slice(1, close + 1)) assert.match(l, /^  \S/, `inside the note, two spaces deeper: ${JSON.stringify(l)}`);
  assert.ok(close < lines.length - 1, 'the text after the note goes on to a line of its own');
  for (const l of lines.slice(close + 1)) assert.match(l, /^\S/, `after the note, the paragraph's level: ${JSON.stringify(l)}`);
  assert.ok(lines.every((l) => l.length <= 80), 'within the column');
  assert.equal(rewrapped(t, at), t, 'as Rewrap Paragraph would leave it');
  // soft wrap's hanging indent for a line inside the note: as wide as its two spaces
  const inside = lines[1]!;
  const hang = await p.getByTestId('editor-text').evaluate((el, l) => {
    const line = [...el.querySelectorAll('.cm-line')].find((x) => x.textContent === l);
    return line ? { hang: line.classList.contains('cm-tf-hang'), width: (line as HTMLElement).style.getPropertyValue('--tf-hang') } : null;
  }, inside);
  assert.deepEqual(hang, { hang: true, width: '2ch' });
  // back as it was
  await ed(p, (e, x: [number, number]) => e.select(x[0], x[1]), [at, to]);
  await p.keyboard.press('Backspace');
  await waitUntil('back as it was', async () => (await text()) === start, 5000);
});

test('Tab re-indents as AUCTeX does: the cursor to the text, every line of a selection; a field keeps Tab; off, the old Tab', async () => {
  const p = a.page;
  const start = await text();
  const lineWith = (t: string, s: string): string => t.split('\n').find((l) => l.includes(s))!;
  const setTab = async (on: boolean): Promise<void> => {
    await p.evaluate((x) => (window as never as { texforge: { settings: { set(v: unknown): Promise<unknown> } } }).texforge.settings.set({ editor: { tabReindents: x } }), on);
    await waitUntil('written to settings.json', async () => JSON.parse(await readFile(path.join(a.userData, 'settings.json'), 'utf8')).editor?.tabReindents === on, 5000);
    await waitUntil('the pane has it', async () => (await ed(p, (e) => e.config().tabReindents)) === on, 5000);
  };
  assert.equal(await ed(p, (e) => e.config().tabReindents), true, 'on by default');

  // a mis-indented \item, the cursor in its indentation: at its list's level, the cursor at its text
  const item = start.indexOf('      \\item Tab puts');
  await cursorAt(item + 2);
  await p.keyboard.press('Tab');
  await waitUntil('the item re-indented', async () => lineWith(await text(), 'Tab puts') === '\\item Tab puts this item at the level of its list.', 5000);
  assert.equal(await cursor(), item, 'the cursor moved to the text');
  // an item's continuation, the cursor in its text: one step in, the cursor with the text
  let t = await text();
  const cont = t.indexOf('whose text goes on.');
  await cursorAt(cont + 'whose '.length);
  await p.keyboard.press('Tab');
  await waitUntil('the continuation re-indented', async () => lineWith(await text(), 'whose text') === '  whose text goes on.', 5000);
  assert.equal(await cursor(), cont + 2 + 'whose '.length, 'the cursor stayed with the text');
  // a selection over two lines of the quotation: both
  t = await text();
  await ed(p, (e, x: [number, number]) => e.select(x[0], x[1]), [t.indexOf('Quoted line one.') + 3, t.indexOf('Quoted line two.') + 6]);
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Tab');
  await waitUntil('both lines re-indented', async () => (await text()).includes('\\begin{quote}\n  Quoted line one.\n  Quoted line two.\n\\end{quote}'), 5000);

  // in an insertion's fields Tab still moves to the next field
  t = await text();
  await cursorAt(t.indexOf('Quoted line two.') + 'Quoted line two.'.length);
  await p.keyboard.type(' ');
  await p.keyboard.press('Control+Meta+/');
  await waitUntil('\\frac{}{}', async () => (await text()).includes('Quoted line two. \\frac{}{}'), 5000);
  await p.keyboard.type('a');
  await p.keyboard.press('Tab');
  await p.keyboard.type('b');
  await waitUntil('Tab went to the second field', async () => (await text()).includes('Quoted line two. \\frac{a}{b}\n'), 5000);
  await p.keyboard.press('Escape');

  // off, as the Settings window writes it: Tab indents by a unit, at once; on again, it re-indents
  await setTab(false);
  t = await text();
  await cursorAt(t.indexOf('\\item Tab puts'));
  await p.keyboard.press('Tab');
  await waitUntil('off: indented by a unit', async () => lineWith(await text(), 'Tab puts') === '  \\item Tab puts this item at the level of its list.', 5000);
  await setTab(true);
  t = await text();
  await cursorAt(t.indexOf('\\item Tab puts'));
  await p.keyboard.press('Tab');
  await waitUntil('on: at its list’s level again', async () => lineWith(await text(), 'Tab puts') === '\\item Tab puts this item at the level of its list.', 5000);

  // back as it was, by Undo: each Tab is one step
  await p.getByTestId('editor-text').focus();
  for (let i = 0; i < 20 && (await text()) !== start; i++) {
    await p.keyboard.press('Meta+z');
    await sleep(100);
  }
  assert.equal(await text(), start, 'undone');
});

test('soft wrap: a long line on several rows under its text, no sideways scroll; View → Soft Wrap turns it off and on, the text unchanged', async () => {
  const p = a.page;
  const start = await text();
  const from = start.indexOf(LONG_ITEM);
  const to = from + LONG_ITEM.length;
  /** The item's line and a one-row line beside it, the scroller, and where the item's rows start. */
  const geometry = (): Promise<{ height: number; row: number; scrollWidth: number; clientWidth: number; hang: boolean; textX: number; rowX: number; row2: number; left: number; row2Y: number }> =>
    p.getByTestId('editor-text').evaluate((el, [f, t]) => {
      type Assist = { coords(pos: number): { x: number; y: number } | null };
      const assist = (el as HTMLElement & { texforgeAssist: Assist }).texforgeAssist;
      const lines = [...el.querySelectorAll('.cm-line')];
      const item = lines.find((l) => (l.textContent ?? '').startsWith('  \\item Soft wrap'))!;
      const one = lines.find((l) => l.textContent === '\\begin{itemize}')!;
      const s = el.closest('.cm-scroller')!;
      // the first position of the item's second row: the first whose row is lower than the text's
      const text0 = assist.coords(f + 2)!;
      let q = f + 2;
      while (q < t && assist.coords(q)!.y <= text0.y + 2) q++;
      const r2 = assist.coords(q)!;
      return {
        height: item.getBoundingClientRect().height, row: one.getBoundingClientRect().height, scrollWidth: s.scrollWidth, clientWidth: s.clientWidth,
        hang: item.classList.contains('cm-tf-hang'), textX: text0.x, rowX: r2.x, row2: q, left: item.getBoundingClientRect().left, row2Y: r2.y,
      };
    }, [from, to] as const);

  assert.equal((await a.menuItem('cmd:view.soft-wrap'))?.checked, true, 'on by default');
  assert.equal(await ed(p, (e) => e.config().softWrap), true);
  // scrolled to it: the line before it drawn too (the cursor's line is drawn wherever the view
  // is); asked again while the window settles after opening, which can put the view back
  const inView = (): Promise<boolean> =>
    p.getByTestId('editor-text').evaluate((el) => [...el.querySelectorAll('.cm-line')].some((l) => l.textContent === '\\begin{itemize}'));
  for (let i = 0; ; i++) {
    await cursorAt(from + 2);
    const shown = await waitUntil('the item in view', inView, 1500).then(() => true, () => false);
    if (shown) break;
    if (i === 4) throw new Error('the item never came into view');
  }
  // its first rows in the middle of the pane, so that the second row can be clicked
  await p.getByTestId('editor-text').evaluate((el, x) => (el as HTMLElement & { texforgeAssist: { show(pos: number): void } }).texforgeAssist.show(x), from);
  await sleep(300);
  const on = await geometry();
  assert.ok(on.height > 2.5 * on.row, `the item takes several rows (${on.height} against a row of ${on.row})`);
  assert.ok(on.scrollWidth <= on.clientWidth, `nothing scrolls sideways (${on.scrollWidth} in ${on.clientWidth})`);
  assert.ok(on.hang, 'the item has its hanging indent');
  assert.ok(Math.abs(on.rowX - on.textX) < 1, `its second row starts under its text (${on.rowX} against ${on.textX})`);
  assert.ok(on.row2 > from + 2 && on.row2 < to);

  // a click in the indent of the second row puts the cursor at that row's start
  await p.mouse.click(on.left + 3, on.row2Y);
  await waitUntil('the cursor at the second row', async () => (await cursor()) === on.row2, 5000).catch(async (e: Error) => {
    throw new Error(`${e.message}: the cursor at ${await cursor()}, the row at ${on.row2}, the line at ${from}; clicked ${on.left + 3},${on.row2Y}`);
  });
  // ⌘← goes to the row's start, then the line's (CodeMirror's: its text first, then its very
  // start); ↓ moves by a row, not to the next line
  await cursorAt(on.row2 + 4);
  await p.keyboard.press('Meta+ArrowLeft');
  assert.equal(await cursor(), on.row2, '⌘←: the start of the row');
  await p.keyboard.press('Meta+ArrowLeft');
  assert.equal(await cursor(), from + 2, `⌘← again: the start of the line's text (the row starts at ${on.row2})`);
  await p.keyboard.press('Meta+ArrowLeft');
  assert.equal(await cursor(), from, '⌘← a third time: the start of the line');
  await cursorAt(from + 4);
  await p.keyboard.press('ArrowDown');
  const down = await cursor();
  assert.ok(down > from + 4 && down < to, `↓ stays in the line, a row lower (${down})`);

  // View → Soft Wrap: off, written to settings.json; the line is one row and scrolls sideways
  await a.clickMenu('cmd:view.soft-wrap');
  await waitUntil('written to settings.json', async () => JSON.parse(await readFile(path.join(a.userData, 'settings.json'), 'utf8')).editor?.softWrap === false, 5000);
  await waitUntil('the editor follows', async () => (await ed(p, (e) => e.config().softWrap)) === false, 5000);
  await waitUntil('the menu says off', async () => (await a.menuItem('cmd:view.soft-wrap'))?.checked === false, 5000);
  await sleep(300);
  const off = await geometry();
  assert.ok(off.height < 1.5 * off.row, `one row (${off.height} against ${off.row})`);
  assert.ok(off.scrollWidth > off.clientWidth, 'the line scrolls sideways');
  assert.equal(off.hang, false, 'no hanging indent without soft wrap');
  assert.equal(await text(), start, 'the text is as it was');

  // on again
  await a.clickMenu('cmd:view.soft-wrap');
  await waitUntil('on in settings.json', async () => JSON.parse(await readFile(path.join(a.userData, 'settings.json'), 'utf8')).editor?.softWrap === true, 5000);
  await waitUntil('the editor follows', async () => (await ed(p, (e) => e.config().softWrap)) === true, 5000);
  await sleep(300);
  const again = await geometry();
  assert.ok(again.height > 2.5 * again.row && again.scrollWidth <= again.clientWidth && again.hang, 'wrapped again');
  assert.equal(await text(), start, 'the text is as it was');

  // saved: the file holds the text as it was, its long line whole
  await a.clickMenu('save');
  const file = path.join(tmp, 'paper', 'main.tex');
  await waitUntil('saved', async () => (await readFile(file, 'utf8')) === start, 10_000);
  assert.ok((await readFile(file, 'utf8')).includes(`\n${LONG_ITEM}\n`), 'the long line is one line in the file');
});
