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
 *                Wrap → Keep Typed Line Breaks turns it off and on (settings.json).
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
 *   long lines   In every mode a long line takes several rows and nothing scrolls sideways; an
 *                \item line's later rows start one step in from it (the hanging indent), a click
 *                in that indent and ⌘← / ↓ work by rows; soft wrap from the header's menu bounds
 *                the rows at the fill column in a pane wider than it, and offers to unwrap the
 *                file; the text is the same, and so is the file once saved.
 *   unwrap       Edit → Unwrap Paragraphs joins the paragraph at the cursor, then a selection's
 *                lines, each one step of Undo; with hard wrap on its notice says typing breaks
 *                them again and offers soft wrap, which offers to unwrap the whole file.
 *   question     The first time hard wrap breaks a typed line, a notice asks once: Keep Hard Wrap
 *                is remembered (editor.wrapChoice) and not asked again; Switch to Soft Wrap sets
 *                editor.wrap.mode and offers to unwrap the paragraph just wrapped; never asked in a
 *                project that sets its mode, nor once the user has changed the mode.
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
async function option(key: string, code: string, keyCode: number, unmodified: string, session: CDPSession = cdp): Promise<void> {
  const base = { modifiers: 1, key, code, windowsVirtualKeyCode: keyCode };
  await session.send('Input.dispatchKeyEvent', { ...base, type: 'keyDown', text: key, unmodifiedText: unmodified });
  await session.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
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

test('Edit → Keep Line Break, and Project → Wrap → Keep Typed Line Breaks', async () => {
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

test('long lines: several rows in every mode, an item’s one step in, no sideways scroll; soft wrap bounds them at the fill column, the text unchanged', async () => {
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

  // hard wrap (the settings' fill mode): its long lines are drawn on several rows too; there is
  // no switch of soft wrap apart from the mode any more
  assert.equal((await ed(p, (e) => e.wrap())).mode, 'fill');
  assert.equal(await a.menuItem('cmd:view.soft-wrap'), null, 'no View → Soft Wrap');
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
  // an \item line's rows hang one indentation step (two columns) in from its \item, as hard wrap
  // indents an item's continuation lines
  const ch = await p.getByTestId('editor-text').evaluate((el, f) => {
    type Assist = { coords(pos: number): { x: number; y: number } | null };
    const assist = (el as HTMLElement & { texforgeAssist: Assist }).texforgeAssist;
    return assist.coords(f + 3)!.x - assist.coords(f + 2)!.x;
  }, from);
  assert.ok(Math.abs(on.rowX - on.textX - 2 * ch) < 1, `its second row starts two columns in from \\item (${on.rowX} against ${on.textX}, ${ch} a column)`);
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

  // soft wrap for this session (the header's menu): in a pane wider than the fill column the rows
  // break at the column, not at the pane's edge; the text is unchanged
  const size = await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getContentSize());
  await a.app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setContentSize(w, 820), size[0]! + 1400);
  await sleep(500);
  /** The rightmost a character of the item reaches, from its line's left edge, in columns. */
  const reach = (): Promise<number> =>
    p.getByTestId('editor-text').evaluate((el, [f, t]) => {
      type Assist = { coords(pos: number): { x: number; y: number } | null };
      const assist = (el as HTMLElement & { texforgeAssist: Assist }).texforgeAssist;
      const w = assist.coords(f + 3)!.x - assist.coords(f + 2)!.x;
      const x0 = assist.coords(f)!.x;
      let max = 0;
      for (let q = f; q < t; q += 3) max = Math.max(max, assist.coords(q)?.x ?? 0);
      return (max - x0) / w;
    }, [from, to] as const);
  await p.getByTestId('editor-text').evaluate((el, x) => (el as HTMLElement & { texforgeAssist: { show(pos: number): void } }).texforgeAssist.show(x), from);
  await sleep(300);
  const hardReach = await reach();
  assert.ok(hardReach > 100, `hard wrap: a line it cannot break reaches the pane’s edge (${hardReach} columns)`);
  await p.getByTestId('editor-wrap-mode').selectOption('soft');
  await waitUntil('soft wrap in force', async () => (await ed(p, (e) => e.wrap())).mode === 'soft', 5000);
  // switching to soft wrap offers to unwrap the file shown (its paragraphs have line breaks)
  const offer = p.locator('[data-testid="notice"][data-id="wrap-soft"]');
  await offer.waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await offer.innerText(), /Soft wrap is on/);
  assert.equal(await offer.getByTestId('wrap-unwrap-file').innerText(), 'Unwrap main.tex');
  await offer.getByTestId('wrap-leave').click();
  await offer.waitFor({ state: 'detached', timeout: 5000 });
  await sleep(300);
  const softReach = await reach();
  assert.ok(softReach <= 81 && softReach > 60, `soft wrap: rows end by the fill column, 80 (${softReach} columns)`);
  assert.equal(await text(), start, 'the text is as it was');
  // back to the settings' mode, and the window's size
  await p.getByTestId('editor-wrap-mode').selectOption('project');
  await waitUntil('hard wrap again', async () => (await ed(p, (e) => e.wrap())).mode === 'fill', 5000);
  await a.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!), size);
  await sleep(300);
  const again = await geometry();
  assert.ok(again.height > 2.5 * again.row && again.scrollWidth <= again.clientWidth && again.hang, 'still on several rows');
  assert.equal(await text(), start, 'the text is as it was');

  // saved: the file holds the text as it was, its long line whole
  await a.clickMenu('save');
  const file = path.join(tmp, 'paper', 'main.tex');
  await waitUntil('saved', async () => (await readFile(file, 'utf8')) === start, 10_000);
  assert.ok((await readFile(file, 'utf8')).includes(`\n${LONG_ITEM}\n`), 'the long line is one line in the file');
});

test('Edit → Unwrap Paragraphs: the paragraph at the cursor, then a selection, one step of Undo each; with hard wrap on, the notice offers soft wrap, which offers the whole file', async () => {
  const p = a.page;
  const notice = (id: string) => p.locator(`[data-testid="notice"][data-id="${id}"]`);
  const start = await text();
  const lines = start.split('\n');
  // the paragraph at the cursor (as the tests before left it): its lines joined, one blank between
  const first = lines.findIndex((l) => l.startsWith('The 1957'));
  let last = first;
  while (lines[last + 1] !== '' && !lines[last + 1]!.startsWith('\\begin')) last++;
  assert.ok(last > first, 'the paragraph is on several lines');
  const joined = lines.slice(first, last + 1).map((l) => l.trim()).join(' ');
  await cursorAt(start.indexOf('famous'));
  await a.clickMenu('cmd:edit.unwrap-paragraphs');
  await waitUntil('unwrapped', async () => (await text()) !== start, 5000);
  assert.equal(await text(), [...lines.slice(0, first), joined, ...lines.slice(last + 1)].join('\n'));
  const told = notice('wrap-unwrap');
  await told.waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await told.innerText(), new RegExp(`Unwrapped 1 paragraph \\(${last - first} line breaks? taken out\\)\\. Hard wrap is on, so typing in them will break their lines again\\.`));
  assert.equal(await told.getByTestId('unwrap-switch-soft').count(), 1, 'offers soft wrap');
  await p.keyboard.press('Meta+z');
  await waitUntil('one step of Undo', async () => (await text()) === start, 5000);

  // a selection: the lines it touches, no others
  const i = lines.findIndex((l) => l.includes('A second item'));
  assert.ok(lines[i + 1]!.includes('whose text goes on.'));
  const from = start.indexOf('A second item');
  await ed(p, (e, x: [number, number]) => e.select(x[0], x[1]), [from, start.indexOf('goes on.') + 3]);
  await p.getByTestId('editor-text').focus();
  await a.clickMenu('cmd:edit.unwrap-paragraphs');
  await waitUntil('the selection unwrapped', async () => (await text()) !== start, 5000);
  const after = (await text()).split('\n');
  assert.equal(after[i], '\\item A second item whose text goes on.');
  assert.deepEqual([...after.slice(0, i), ...after.slice(i + 1)], [...lines.slice(0, i), ...lines.slice(i + 2)], 'no other line changed');
  await p.keyboard.press('Meta+z');
  await waitUntil('undone', async () => (await text()) === start, 5000);

  // the notice's Switch to Soft Wrap: the user's mode; then the offer to unwrap the whole file
  await cursorAt(start.indexOf('famous'));
  await a.clickMenu('cmd:edit.unwrap-paragraphs');
  await told.getByTestId('unwrap-switch-soft').waitFor({ state: 'visible', timeout: 5000 });
  const unwrappedOne = await text();
  await told.getByTestId('unwrap-switch-soft').click();
  await waitUntil('soft wrap in settings.json', async () => JSON.parse(await readFile(path.join(a.userData, 'settings.json'), 'utf8')).editor?.wrap?.mode === 'soft', 5000);
  await waitUntil('soft wrap in force', async () => (await ed(p, (e) => e.wrap())).mode === 'soft', 5000);
  const offer = notice('wrap-soft');
  await offer.waitFor({ state: 'visible', timeout: 5000 });
  await offer.getByTestId('wrap-unwrap-file').click();
  await waitUntil('the file unwrapped', async () => (await text()) !== unwrappedOne, 5000);
  const whole = await text();
  assert.ok(whole.includes('Quoted line one. Quoted line two.'), 'another paragraph joined');
  // (lines are indented as a fill indents them: the item at its list's level)
  assert.ok(whole.includes(`\n${LONG_ITEM.trim()}\n`), 'the long item on its one line');
  await notice('wrap-unwrap').waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await notice('wrap-unwrap').innerText(), /^Unwrapped \d+ paragraphs? \(\d+ line breaks? taken out\)\.$/m, 'with soft wrap: no warning');
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('the whole file undone in one step', async () => (await text()) === unwrappedOne, 5000);
  await p.keyboard.press('Meta+z');
  await waitUntil('and the paragraph', async () => (await text()) === start, 5000);
  // back to hard wrap for what follows
  await p.evaluate(() => (window as unknown as { texforge: { settings: { set(x: unknown): Promise<unknown> } } }).texforge.settings.set({ editor: { wrap: { mode: 'fill' } } }));
  await waitUntil('hard wrap again', async () => (await ed(p, (e) => e.wrap())).mode === 'fill', 5000);
});

/** A line a little shorter than the fill column: typing a few words at its end makes hard wrap break it. */
const SHORT_OF_COLUMN = 'A line of running text that stops a little short of the fill column.';

/** An app of its own, the first-wrap question not answered (askWrap), on a small paper; `toml`: its .texforge.toml. */
async function unasked(name: string, toml?: string): Promise<App> {
  const dir = path.join(tmp, name);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'main.tex'), ['\\documentclass{article}', '\\begin{document}', SHORT_OF_COLUMN, '', '\\end{document}', ''].join('\n'));
  if (toml) await writeFile(path.join(dir, '.texforge.toml'), toml);
  const app = await App.launch({ userData: path.join(tmp, `user-data-${name}`), askWrap: true, settings: { editor: { autosave: 'off', spellcheck: false } } });
  await app.path('open-folder', dir);
  await app.clickMenu('open-folder');
  await waitUntil('main.tex on screen', async () => (await ed(app.page, (e) => e.file()).catch(() => null)) === 'main.tex', 60_000);
  return app;
}

/** Type words at the end of a line until hard wrap has broken it (the text has one line more). */
async function typeUntilBroken(app: App, needle: string, words: string): Promise<void> {
  const t = await ed(app.page, (e) => e.text());
  const lines = t.split('\n').length;
  await ed(app.page, (e, x: number) => e.select(x), t.indexOf(needle) + needle.length);
  await app.page.getByTestId('editor-text').focus();
  await app.page.keyboard.type(words, { delay: 15 });
  await waitUntil('hard wrap broke the line', async () => (await ed(app.page, (e) => e.text())).split('\n').length > lines, 5000);
}

const settingsOf = async (app: App): Promise<{ editor: { wrap: { mode: string }; wrapChoice?: string } }> => JSON.parse(await readFile(path.join(app.userData, 'settings.json'), 'utf8'));

test('the first-wrap question: asked once; Keep Hard Wrap is remembered and not asked again', async () => {
  const app = await unasked('question-keep');
  try {
    const q = app.page.locator('[data-testid="notice"][data-id="wrap-question"]');
    await typeUntilBroken(app, 'fill column.', ' And a few more words.');
    await q.waitFor({ state: 'visible', timeout: 5000 });
    assert.match(await q.innerText(), /Hard wrap just started a new line/);
    assert.equal(await ed(app.page, (e) => e.wrapMark()), 4, 'the line hard wrap began is marked');
    assert.equal(await q.getByTestId('wrap-about').count(), 1, 'a way to the help');
    await q.getByTestId('wrap-keep-hard').click();
    await waitUntil('remembered', async () => (await settingsOf(app)).editor.wrapChoice === 'hard', 5000);
    assert.equal((await settingsOf(app)).editor.wrap.mode, 'fill');
    assert.equal(await ed(app.page, (e) => e.wrapMark()), null, 'the mark gone');
    await typeUntilBroken(app, 'more words.', ' Then still more words, enough to need yet another line at the fill column.');
    await sleep(1000);
    assert.equal(await q.count(), 0, 'not asked again');
  } finally {
    await app.close();
  }
});

test('the first-wrap question: Switch to Soft Wrap sets the mode and offers to unwrap the paragraph just wrapped', async () => {
  const app = await unasked('question-soft');
  try {
    const q = app.page.locator('[data-testid="notice"][data-id="wrap-question"]');
    await typeUntilBroken(app, 'fill column.', ' And a few more words.');
    await q.getByTestId('wrap-switch-soft').click();
    await waitUntil('soft wrap in settings.json', async () => {
      const s = await settingsOf(app);
      return s.editor.wrap.mode === 'soft' && s.editor.wrapChoice === 'soft';
    }, 5000);
    await waitUntil('soft wrap in force', async () => (await ed(app.page, (e) => e.wrap())).mode === 'soft', 5000);
    const offer = app.page.locator('[data-testid="notice"][data-id="wrap-soft"]');
    await offer.getByTestId('wrap-unwrap-marked').click();
    await waitUntil('the paragraph on one line again', async () => (await ed(app.page, (e) => e.text())).includes(`${SHORT_OF_COLUMN} And a few more words.\n`), 5000);
    assert.equal(await ed(app.page, (e) => e.wrapMark()), null);
    // soft wrap: typing breaks nothing
    const before = (await ed(app.page, (e) => e.text())).split('\n').length;
    await app.page.keyboard.type(' Typing on with soft wrap puts no line break into the file, however long the line.', { delay: 5 });
    await sleep(300);
    assert.equal((await ed(app.page, (e) => e.text())).split('\n').length, before);
  } finally {
    await app.close();
  }
});

test('the first-wrap question: not asked in a project that sets its mode, nor once the user has changed the mode', async () => {
  const app = await unasked('question-project', '[wrap]\nmode = "fill"\n');
  try {
    const q = app.page.locator('[data-testid="notice"][data-id="wrap-question"]');
    await typeUntilBroken(app, 'fill column.', ' And a few more words.');
    await sleep(1000);
    assert.equal(await q.count(), 0, 'the project chose');
    assert.equal((await settingsOf(app)).editor.wrapChoice, undefined, 'nothing remembered');
    // the user changes the mode (as the Settings window does) and back: that is a choice made
    const set = (mode: string) => app.page.evaluate((m) => (window as unknown as { texforge: { settings: { set(x: unknown): Promise<unknown> } } }).texforge.settings.set({ editor: { wrap: { mode: m } } }), mode);
    await set('sentence');
    await set('fill');
    await waitUntil('the choice recorded', async () => (await settingsOf(app)).editor.wrapChoice === 'set', 5000);
    // the project no longer sets the mode: the user's setting decides, and still no question
    await writeFile(path.join(tmp, 'question-project', '.texforge.toml'), '[wrap]\ncolumn = 80\n');
    await waitUntil('the project’s mode gone', async () => !(await app.page.getByTestId('editor-wrap-mode').evaluate((e) => (e as HTMLSelectElement).selectedOptions[0]?.textContent ?? '')).includes('project'), 5000);
    await typeUntilBroken(app, 'more words.', ' Then still more words, enough to need yet another line at the fill column.');
    await sleep(1000);
    assert.equal(await q.count(), 0, 'the user chose');
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------- the width of the text

/** About 600 characters of made-up prose, on one line. */
const PROSE = 'The two studies show that trust can be repaired when an organization admits what went wrong, explains how it happened, and says what it will do next. Participants read one of four messages about a recall; those who read a full account rated the company as more honest than those who read none, and they were more willing to buy from it again. Those who read an apology without an account did not differ from the control group on any measure, which suggests that an apology by itself repairs little. We discuss what this means for research on organizational accounts and for the people who write them.';
/** The same, three times over, as hard wrap fills it to column 80. */
const FILLED = [PROSE, PROSE, PROSE].map((p) => applyChanges(p, formatParagraph(p, 0, { mode: 'fill', column: 80, keepMarkedBreaks: true }))).join('\n\n');

type Editing = { editor: { wrapToWindow?: boolean; scaleText?: boolean; fontSize: number } };
const editorSettings = async (app: App): Promise<Editing['editor']> => (JSON.parse(await readFile(path.join(app.userData, 'settings.json'), 'utf8')) as Editing).editor;
const setSettings = (app: App, patch: unknown): Promise<unknown> =>
  app.page.evaluate((x) => (window as unknown as { texforge: { settings: { set(x: unknown): Promise<unknown> } } }).texforge.settings.set(x), patch);
const setWidth = (app: App, width: number, height = 900): Promise<void> =>
  app.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!), [width, height]);

/** An app of its own (again: with the settings it left) on a paper whose text is `body`, in a window `width` wide with no sidebar. */
async function sized(name: string, body: string, editor: Record<string, unknown> | null, width = 1600): Promise<App> {
  const dir = path.join(tmp, name);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'main.tex'), ['\\documentclass{article}', '\\begin{document}', body, '', '\\end{document}', ''].join('\n'));
  const app = await App.launch({ userData: path.join(tmp, `user-data-${name}`), ...(editor ? { settings: { editor: { autosave: 'off', spellcheck: false, ...editor }, ui: { sidebar: false } } } : {}) });
  await setWidth(app, width);
  await app.path('open-folder', dir);
  await app.clickMenu('open-folder');
  await waitUntil('main.tex on screen', async () => (await ed(app.page, (e) => e.file()).catch(() => null)) === 'main.tex', 60_000);
  await sleep(500);
  return app;
}

/** The paragraph's rows (against a one-row line), the rulers drawn, and the header's words. */
const shape = async (app: App): Promise<{ rows: number; rulers: number; header: string }> => {
  await sleep(300);
  const drawn = await app.page.getByTestId('editor-text').evaluate((el) => {
    const lines = [...el.querySelectorAll('.cm-line')];
    const long = lines.find((l) => (l.textContent ?? '').startsWith('The two studies'))!;
    const one = long.previousElementSibling!;
    return { rows: Math.round(long.getBoundingClientRect().height / one.getBoundingClientRect().height), rulers: el.closest('.cm-scroller')!.querySelectorAll('.cm-tf-ruler').length };
  });
  return { ...drawn, header: await app.page.getByTestId('editor-wrap-mode').evaluate((e) => (e as HTMLSelectElement).selectedOptions[0]?.textContent ?? '') };
};

test('Wrap to Window Width: Option-Z and the menu; the rows, the ruler and the header follow; the place is kept; hard wrap keeps its ruler; still on after a restart', async () => {
  const filler = (from: number): string => Array.from({ length: 40 }, (_, i) => `Filler line ${from + i}.`).join('\n\n');
  const body = [filler(1), PROSE, filler(101)].join('\n\n');
  let app = await sized('to-window', body, { wrap: { mode: 'soft', column: 80 } });
  /** Put the cursor at a word of the paragraph, in the middle of the pane. */
  const goTo = async (): Promise<number> => {
    const at = (await ed(app.page, (e) => e.text())).indexOf('Those who read an apology');
    await ed(app.page, (e, x: number) => e.select(x), at);
    await app.page.getByTestId('editor-text').evaluate((el, x) => (el as HTMLElement & { texforgeAssist: { show(pos: number): void } }).texforgeAssist.show(x), at);
    await app.page.getByTestId('editor-text').focus();
    await sleep(500);
    return at;
  };
  /** How far down the pane the row of `at` is. */
  const height = (at: number): Promise<number> =>
    app.page.getByTestId('editor-text').evaluate((el, x) => (el as HTMLElement & { texforgeAssist: { coords(pos: number): { y: number } } }).texforgeAssist.coords(x).y - el.closest('.cm-scroller')!.getBoundingClientRect().top, at);
  try {
    const keys = await app.page.context().newCDPSession(app.page);
    const start = await ed(app.page, (e) => e.text());
    const at = await goTo();
    const bounded = await shape(app);
    assert.ok(bounded.rows >= 7, `rows end by column 80 (${bounded.rows} rows)`);
    assert.deepEqual([bounded.rulers, bounded.header], [1, 'Soft wrap at 80']);
    const toggle = 'cmd:view.wrap-to-window';
    assert.deepEqual([(await app.menuItem(toggle))?.checked, (await app.menuItem(toggle))?.accelerator], [false, 'Alt+Z']);
    const was = await height(at);

    // the key, as macOS sends it (Ω typed unless the page takes it): once, and nothing typed
    await option('Ω', 'KeyZ', 90, 'z', keys);
    await waitUntil('switched on', async () => (await editorSettings(app)).wrapToWindow === true, 5000);
    const wide = await shape(app);
    assert.ok(wide.rows < bounded.rows, `fewer rows at the window’s width (${wide.rows}, ${bounded.rows} before)`);
    assert.deepEqual([wide.rulers, wide.header, (await app.menuItem(toggle))?.checked], [0, 'Soft wrap at window width', true]);
    assert.ok(Math.abs((await height(at)) - was) < 2, `the cursor’s row stays where it was (${await height(at)}, ${was} before)`);
    assert.equal((await editorSettings(app)).wrapToWindow, true, 'switched once, not twice');
    assert.equal(await ed(app.page, (e) => e.text()), start, 'nothing typed');

    await setWidth(app, 900);
    const narrow = await shape(app);
    assert.ok(narrow.rows > wide.rows, `a narrower window, more rows (${narrow.rows} against ${wide.rows})`);
    await setWidth(app, 1600);

    // with the cursor out of view, the first line in view stays the first
    const first = (): Promise<string> =>
      app.page.getByTestId('editor-text').evaluate((el) => {
        const top = el.closest('.cm-scroller')!.getBoundingClientRect().top;
        return [...el.querySelectorAll('.cm-line')].find((l) => l.getBoundingClientRect().bottom > top + 2)!.textContent ?? '';
      });
    await ed(app.page, (e) => e.select(0));
    await sleep(200);
    await app.page.getByTestId('editor-text').evaluate((el) => {
      const s = el.closest('.cm-scroller')!;
      const line = [...el.querySelectorAll('.cm-line')].find((l) => l.textContent === 'Filler line 12.')!;
      s.scrollTop += line.getBoundingClientRect().top - s.getBoundingClientRect().top;
    });
    await sleep(300);
    assert.equal(await first(), 'Filler line 12.');
    await app.clickMenu(toggle);
    await waitUntil('switched off', async () => (await editorSettings(app)).wrapToWindow === false, 5000);
    await sleep(300);
    assert.equal(await first(), 'Filler line 12.', 'the first line in view stays first');

    // and back at the paragraph, as before
    await goTo();
    assert.deepEqual(await shape(app), bounded, 'as before');

    // hard wrap keeps its ruler; switched on over it, the status bar says why nothing moves
    await app.page.getByTestId('editor-wrap-mode').selectOption('fill');
    await app.clickMenu(toggle);
    await waitUntil('the note about hard wrap', async () => (await app.page.getByTestId('status-message').innerText()).includes('Hard wrap breaks the lines in the file at column 80.'), 5000);
    assert.equal((await shape(app)).rulers, 1, 'hard wrap keeps its ruler');
    await app.page.getByTestId('editor-wrap-mode').selectOption('project');

    await app.close();
    app = await sized('to-window', body, null);
    assert.equal((await editorSettings(app)).wrapToWindow, true);
    await goTo();
    const kept = await shape(app);
    assert.deepEqual([kept.rows, kept.rulers, (await app.menuItem(toggle))?.checked], [wide.rows, 0, true], 'still on');
  } finally {
    await app.close();
  }
});

/** The filled lines on more than one row, the room right of the ruler in letters of the column, and the size. */
const fitted = async (app: App): Promise<{ wrapped: number; spare: number; size: number }> => {
  await sleep(150);
  return app.page.getByTestId('editor-text').evaluate((el) => {
    const scroller = el.closest<HTMLElement>('.cm-scroller')!;
    const lines = [...el.querySelectorAll<HTMLElement>('.cm-line')];
    const one = lines.find((l) => l.textContent === '\\begin{document}')!.getBoundingClientRect().height;
    const long = lines.filter((l) => (l.textContent ?? '').length >= 40);
    const size = parseFloat(getComputedStyle(el).fontSize);
    const wrapped = long.filter((l) => l.getBoundingClientRect().height > 1.5 * one).length;
    // no ruler: the column is past the editor's edge
    const ruler = scroller.querySelector('.cm-tf-ruler')?.getBoundingClientRect().left;
    if (ruler === undefined) return { wrapped, spare: -1, size };
    const textLeft = long[0]!.getBoundingClientRect().left + parseFloat(getComputedStyle(long[0]!).paddingLeft);
    return { wrapped, spare: (scroller.getBoundingClientRect().left + scroller.clientWidth - ruler) / ((ruler - textLeft) / 80), size };
  });
};

/** Once the editor has settled: every filled line on one row, the column at the edge. */
const assertFitted = async (app: App, what: string): Promise<{ size: number; spare: number }> => {
  let f = await fitted(app);
  for (let i = 0; i < 25 && !(f.wrapped === 0 && f.spare > 0 && f.spare < 3); i++) f = await fitted(app);
  assert.equal(f.wrapped, 0, `${what}: every filled line takes one row (${JSON.stringify(f)})`);
  assert.ok(f.spare > 0 && f.spare < 3, `${what}: less than three letters behind the column (${JSON.stringify(f)})`);
  return f;
};

test('Fit Editor to Fill Column and Scale Text to Editor Width, with the usual font and with Arial', async () => {
  let app = await sized('fit', FILLED, { wrap: { mode: 'fill', column: 80 } });
  try {
    for (const fontFamily of ['', 'Arial']) {
      const font = fontFamily || 'the usual font';
      await setSettings(app, { editor: { fontFamily } });
      await setWidth(app, 1600);
      await sleep(400);
      await app.clickMenu('cmd:view.fit-editor');
      await assertFitted(app, `${font}, after Fit Editor`);

      await app.clickMenu('cmd:view.scale-text');
      await waitUntil('scaling', async () => (await editorSettings(app)).scaleText === true, 5000);
      const before = await assertFitted(app, `${font}, scaled`);
      // the divider, to the left: smaller text
      const splitter = (await app.page.getByTestId('splitter').boundingBox())!;
      await app.page.mouse.move(splitter.x + 2, splitter.y + 300);
      await app.page.mouse.down();
      await app.page.mouse.move(splitter.x - 100, splitter.y + 300, { steps: 8 });
      await app.page.mouse.up();
      const dragged = await assertFitted(app, `${font}, the divider dragged`);
      assert.ok(dragged.size < before.size, `${font}: smaller (${dragged.size} px, ${before.size} before)`);
      const settled: number[] = [];
      for (let i = 0; i < 6; i++) settled.push((await fitted(app)).size);
      assert.deepEqual(new Set(settled).size, 1, `${font}: the size stays (${settled.join(' ')})`);
      await setWidth(app, 1400);
      const narrow = await assertFitted(app, `${font}, a narrower window`);
      assert.ok(narrow.size < dragged.size, `${font}: smaller again (${narrow.size} px)`);

      // Larger switches it off and goes on from the size shown
      await app.clickMenu('font-bigger');
      await waitUntil('scaling off', async () => (await editorSettings(app)).scaleText === false, 5000);
      assert.ok(Math.abs((await editorSettings(app)).fontSize - (narrow.size + 1)) < 0.01, 'from the size shown');
      assert.equal((await app.menuItem('cmd:view.scale-text'))?.checked, false);
      await waitUntil('that size', async () => Math.abs((await fitted(app)).size - (narrow.size + 1)) < 0.01, 5000);
      await setSettings(app, { editor: { fontSize: 13 } });
    }

    // Fit Editor switches Scale Text off, and Wrap to Window Width only where there is soft wrap
    await setSettings(app, { editor: { fontFamily: '', scaleText: true } });
    await setSettings(app, { editor: { wrapToWindow: false } });
    await app.clickMenu('cmd:view.fit-editor');
    await waitUntil('scaling off', async () => (await editorSettings(app)).scaleText === false, 5000);
    await setSettings(app, { editor: { wrapToWindow: true } });
    await app.clickMenu('cmd:view.fit-editor');
    await sleep(800);
    assert.equal((await editorSettings(app)).wrapToWindow, true, 'hard wrap: kept');
    await setSettings(app, { editor: { wrap: { mode: 'soft' } } });
    await app.clickMenu('cmd:view.fit-editor');
    await waitUntil('wrap to window off', async () => (await editorSettings(app)).wrapToWindow === false, 5000);
    await setSettings(app, { editor: { wrap: { mode: 'fill', column: 400 } } });
    await app.clickMenu('cmd:view.fit-editor');
    await waitUntil('too narrow', async () => (await app.page.getByTestId('status-message').innerText()).includes('The window is too narrow for 400 columns at this text size.'), 5000);

    await setSettings(app, { editor: { wrap: { column: 80 } } });
    await app.clickMenu('cmd:view.scale-text');
    await waitUntil('scaling', async () => (await editorSettings(app)).scaleText === true, 5000);
    await app.close();
    app = await sized('fit', FILLED, null);
    assert.equal((await editorSettings(app)).scaleText, true, 'still on');
    await assertFitted(app, 'after a restart');
  } finally {
    await app.close();
  }
});

// ---------------------------------------------------------------- the place in a long paper

const STORY = 'the results of the two studies show that trust can be repaired when an organization admits what went wrong and explains how it happened'.split(' ');
/** A paper of `count` paragraphs of `least` to `least + more` characters, each on one line, its number first, a section every hundred. */
const longPaper = (count: number, least: number, more: number, each = (p: string): string => p): string =>
  Array.from({ length: count }, (_, i) => {
    let p = `P${String(i + 1).padStart(4, '0')}`;
    const length = least + ((i * 7919) % (more + 1));
    for (let w = i; p.length < length; w++) p += ` ${STORY[w % STORY.length]}`;
    return `${i % 100 === 0 ? `\\section{Part ${i / 100 + 1}}\n\n` : ''}${each(`${p}.`)}`;
  }).join('\n\n');

/** CodeMirror's view, for the places the probes do not give. */
type View = {
  scrollDOM: HTMLElement;
  contentDOM: HTMLElement;
  state: { selection: { main: { head: number } } };
  coordsAtPos(pos: number, side?: number): { top: number } | null;
  posAtCoords(at: { x: number; y: number }, precise: false): number;
};
const inView = <T>(app: App, fn: (view: View, x: never) => T, x?: unknown): Promise<T> =>
  app.page.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.cmTile.root.view, x);`) as (el: Element, x: unknown) => T, x) as Promise<T>;
/** How far below the pane's top edge the row of `pos` begins. */
const rowTop = (app: App, pos: number): Promise<number> =>
  inView(app, (v, x: number) => Math.round((v.coordsAtPos(x, 1)?.top ?? NaN) - v.scrollDOM.getBoundingClientRect().top), pos);
/** `rowTop` once nothing moves any more. */
const restingTop = async (app: App, pos: number): Promise<number> => {
  let last = NaN;
  for (let i = 0; i < 20; i++) {
    await sleep(300);
    const now = await rowTop(app, pos);
    if (now === last) break;
    last = now;
  }
  return last;
};
/** The position at the pane's top left corner: on the first row in view. */
const firstPos = (app: App): Promise<number> =>
  inView(app, (v) => v.posAtCoords({ x: v.contentDOM.getBoundingClientRect().left + 8, y: v.scrollDOM.getBoundingClientRect().top + 1 }, false));
/** Scroll down a screen at a time, as a reader does, until paragraph `n` is in view. */
const scrollDownTo = async (app: App, n: number): Promise<void> => {
  await app.page.getByTestId('editor-text').evaluate(async (el, name) => {
    const s = el.closest<HTMLElement>('.cm-scroller')!;
    const frame = (): Promise<unknown> => new Promise((r) => requestAnimationFrame(r));
    for (let i = 0; i < 3000 && ![...el.querySelectorAll('.cm-line')].some((l) => (l.textContent ?? '') >= name && /^P\d/.test(l.textContent ?? '')); i++) {
      s.scrollTop += s.clientHeight * 0.8;
      await frame();
      await frame();
    }
  }, `P${String(n).padStart(4, '0')}`);
  await sleep(500);
};
/** The cursor a third down the pane. */
const cursorInView = async (app: App): Promise<number> => {
  const at = await inView(app, (v) => {
    const box = v.scrollDOM.getBoundingClientRect();
    return v.posAtCoords({ x: box.left + 300, y: box.top + box.height / 3 }, false);
  });
  await ed(app.page, (e, x: number) => e.select(x), at);
  await app.page.getByTestId('editor-text').focus();
  await sleep(500);
  return at;
};
/** Jump to paragraph `n` as a search does, and put the cursor in it. */
const jumpTo = async (app: App, n: number): Promise<number> => {
  const at = (await ed(app.page, (e) => e.text())).indexOf(`P${String(n).padStart(4, '0')} `) + 90;
  await app.page.getByTestId('editor-text').evaluate((el, x) => (el as HTMLElement & { texforgeAssist: { show(pos: number): void } }).texforgeAssist.show(x), at);
  await sleep(600);
  await ed(app.page, (e, x: number) => e.select(x), at);
  await app.page.getByTestId('editor-text').focus();
  await sleep(500);
  return at;
};
/** The heights of a row, each against what it was: told apart from the 2 px that count as the same. */
const places = (label: string, misses: string[]) => (was: number, ...now: number[]): void => {
  console.log(`PLACE ${label}: ${[was, ...now].join(', ')}`);
  if (now.some((n) => !(Math.abs(n - was) <= 2))) misses.push(`${label}: ${[was, ...now].join(', ')}`);
};

test('the place in a long paper across Wrap to Window Width: the cursor’s row, else the first row in view', async () => {
  const app = await sized('long', longPaper(1000, 500, 600), { wrap: { mode: 'soft', column: 80 } });
  try {
    const keys = await app.page.context().newCDPSession(app.page);
    const optionZ = async (): Promise<void> => {
      const was = (await editorSettings(app)).wrapToWindow === true;
      await option('Ω', 'KeyZ', 90, 'z', keys);
      await waitUntil('switched', async () => ((await editorSettings(app)).wrapToWindow === true) !== was, 5000);
    };
    const misses: string[] = [];
    /** Option-Z and Option-Z again: the row of `at` after each. */
    const twice = async (label: string, at: number): Promise<void> => {
      const was = await restingTop(app, at);
      await optionZ();
      const on = await restingTop(app, at);
      await optionZ();
      places(label, misses)(was, on, await restingTop(app, at));
    };

    await scrollDownTo(app, 400);
    await twice('c scrolled there', await cursorInView(app));
    await twice('e after a jump', await jumpTo(app, 800));

    await setSettings(app, { editor: { typewriter: true } });
    await jumpTo(app, 500);
    await app.page.keyboard.press('ArrowRight');
    await sleep(500);
    await twice('d Typewriter Mode', await ed(app.page, (e) => e.cursor()));
    await setSettings(app, { editor: { typewriter: false } });

    // the cursor far away, the rows above the pane never drawn
    await ed(app.page, (e) => e.select(0));
    await inView(app, (v) => (v.scrollDOM.scrollTop = 0));
    await sleep(300);
    await scrollDownTo(app, 600);
    await twice('f the cursor out of view', await firstPos(app));

    // with sections folded above
    for (const part of [1, 2]) {
      const at = (await ed(app.page, (e) => e.text())).indexOf(`\\section{Part ${part}}`);
      await ed(app.page, (e, x: number) => e.select(x), at);
      await app.page.getByTestId('editor-text').focus();
      await sleep(400);
      await app.page.keyboard.press('Meta+Alt+BracketLeft');
      await sleep(400);
    }
    assert.ok((await app.page.locator('.cm-foldPlaceholder').count()) > 0, 'folded');
    await jumpTo(app, 400);
    await twice('f folded above', await cursorInView(app));
    await ed(app.page, (e) => e.select(0));
    await scrollDownTo(app, 500);
    await twice('f folded, out of view', await firstPos(app));
    assert.deepEqual(misses, []);
  } finally {
    await app.close();
  }
});

test('the place in a long paper while Scale Text follows the divider and the window', async () => {
  const filled = (p: string): string => applyChanges(p, formatParagraph(p, 0, { mode: 'fill', column: 80, keepMarkedBreaks: true }));
  const app = await sized('long-filled', longPaper(260, 400, 400, filled), { wrap: { mode: 'fill', column: 80 }, scaleText: true });
  try {
    const misses: string[] = [];
    const size = (): Promise<number> => app.page.getByTestId('editor-text').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const splitter = app.page.getByTestId('splitter');
    const window1400 = async (label: string, at: number): Promise<void> => {
      const was = await restingTop(app, at);
      const before = await size();
      await setWidth(app, 1400);
      const narrow = await restingTop(app, at);
      assert.ok((await size()) < before, `${label}: smaller in a narrower window`);
      await setWidth(app, 1600);
      places(label, misses)(was, narrow, await restingTop(app, at));
    };
    /** The divider 20 steps to the left and 20 back, as fast as they come. */
    const drag = async (label: string, at: number): Promise<void> => {
      const was = await restingTop(app, at);
      const box = (await splitter.boundingBox())!;
      const y = box.y + 300;
      await app.page.mouse.move(box.x + 2, y);
      await app.page.mouse.down();
      for (let i = 1; i <= 20; i++) await app.page.mouse.move(box.x + 2 - 8 * i, y);
      const there = await restingTop(app, at);
      for (let i = 19; i >= 0; i--) await app.page.mouse.move(box.x + 2 - 8 * i, y);
      await app.page.mouse.up();
      places(label, misses)(was, there, await restingTop(app, at));
    };

    let at = await jumpTo(app, 130);
    await window1400('a the window', at);
    const was = await restingTop(app, at);
    await splitter.focus();
    await app.page.keyboard.press('ArrowLeft');
    const left = await restingTop(app, at);
    await app.page.keyboard.press('ArrowRight');
    places('b the divider by one key', misses)(was, left, await restingTop(app, at));
    await app.page.getByTestId('editor-text').focus();
    await drag('20 steps and back', at);

    // the cursor far away: the first row in view
    await ed(app.page, (e) => e.select(0));
    await inView(app, (v) => (v.scrollDOM.scrollTop = 0));
    await sleep(300);
    await scrollDownTo(app, 170);
    at = await firstPos(app);
    await window1400('the window, the cursor out of view', at);
    await drag('the divider, the cursor out of view', at);
    assert.deepEqual(misses, []);

    // a shorter view has left the cursor's row below its edge: the first row in view stays
    const low = await inView(app, (v) => {
      const box = v.scrollDOM.getBoundingClientRect();
      return v.posAtCoords({ x: box.left + 300, y: box.top + box.height * 0.9 }, false);
    });
    await ed(app.page, (e, x: number) => e.select(x), low);
    await sleep(500);
    await setWidth(app, 1600, 600);
    await sleep(500);
    at = await firstPos(app);
    const before = await restingTop(app, at);
    await setWidth(app, 1400, 600);
    places('the cursor left below a shorter view', misses)(before, await restingTop(app, at));
    await setWidth(app, 1600);
    assert.deepEqual(misses, []);

    // a search hit that comes with a new width: the view goes to the hit, not back where it was
    const hit = (await ed(app.page, (e) => e.text())).indexOf('P0040 ') + 90;
    await app.page.getByTestId('editor-text').evaluate((el, x) => {
      (el as HTMLElement & { texforgeAssist: { show(pos: number): void } }).texforgeAssist.show(x);
      document.querySelector<HTMLElement>('[data-testid="editor-pane"]')!.style.flexBasis = '40%';
    }, hit);
    const middle = await restingTop(app, hit);
    assert.ok(middle > 300 && middle < 500, `the search hit is in the middle of the pane (${middle})`);
  } finally {
    await app.close();
  }
});
