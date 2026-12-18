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
  await writeFile(path.join(paper, 'main.tex'), ['\\documentclass{article}', '\\begin{document}', PARAGRAPH, '', filler, '\\end{document}', ''].join('\n'));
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
