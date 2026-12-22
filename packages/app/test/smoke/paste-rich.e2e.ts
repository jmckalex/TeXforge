/**
 * Formatted text pasted as LaTeX in the real application (docs/09 §7, "Formatted text as LaTeX"):
 * a made-up paper loading hyperref, hidden window, scratch user data. Text from Word (Mac and
 * Windows), Google Docs, TextEdit, LibreOffice and a web page is pasted through the window's own
 * paste event (a synthetic one: the computer's clipboard is never read or changed): the LaTeX is
 * checked, booktabs is added to the preamble, the paste is one undo step, the notice's Paste as
 * Text gives the text back, a paste into a comment is the ordinary one, the setting off pastes
 * text while Edit → Paste as LaTeX still converts (main's clipboard seam), Paste and Match Style
 * gives the text of HTML that came alone, and the paper with every paste in it typesets with no
 * error.
 *
 *   npm run e2e:paste-rich -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { AssistProbe, EditorProbe } from '@texforge/editor';
import { App, sleep, waitUntil } from './harness.ts';
import { APPLE_TEXTEDIT, GOOGLE_DOCS, LIBREOFFICE, WEB_PAGE, WORD_MAC, WORD_WINDOWS } from '../../../editor/test/assist/rich-fixtures.ts';

let tmp = '';
let userData = '';
let paper = '';
let a: App;

const MAIN = String.raw`\documentclass{article}
\usepackage{amsmath}
\usepackage{hyperref}
\begin{document}
\section{Start}
A first paragraph of made-up text, before anything is pasted.

% a comment line:
\end{document}
`;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const ed = <T>(p: Page, fn: (e: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const as = <T>(p: Page, fn: (e: AssistProbe, arg: never) => T | Promise<T>, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeAssist, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const viewer = <T>(p: Page, fn: (v: { controller: { textOf(i: number): Promise<Array<{ text: string }> | null> } }, arg: never) => T | Promise<T>, arg?: unknown): Promise<T> =>
  p.locator('body').evaluate(compose(`return (${fn.toString()})([...document.querySelectorAll('*')].find((e) => e.texforgeViewer).texforgeViewer, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const text = (p: Page): Promise<string> => ed(p, (e) => e.text());
/** The text with every run of blanks and line breaks one space (hard wrap breaks lines anywhere). */
const flat = (s: string): string => s.replace(/\s+/g, ' ');
const phase = (): Promise<string | null> => a.page.getByTestId('status-phase').getAttribute('data-phase');
const setting = (on: boolean): Promise<unknown> =>
  a.page.evaluate((x) => (window as unknown as { texforge: { settings: { set(v: unknown): Promise<unknown> } } }).texforge.settings.set({ editor: { pasteRichText: x } }), on);

/** A paste in the editor with this clipboard (a synthetic event: the computer's clipboard is not touched). */
async function pasteData(p: Page, data: { html?: string; text?: string }): Promise<void> {
  await p.getByTestId('editor-text').evaluate((el, d) => {
    const dt = new DataTransfer();
    if (d.text !== undefined) dt.setData('text/plain', d.text);
    if (d.html !== undefined) dt.setData('text/html', d.html);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, data);
}

/** What main's paste commands read in place of the clipboard (headless only). */
const fakeClipboard = (v: { html?: string; text?: string } | undefined): Promise<void> =>
  a.app.evaluate((_e, x) => {
    (globalThis as unknown as { texforgeClipboardTest?: unknown }).texforgeClipboardTest = x;
  }, v);

/** An empty line before `\end{document}`, the cursor on it. */
async function newLineAtEnd(p: Page): Promise<void> {
  const t = await text(p);
  const at = t.lastIndexOf('\\end{document}');
  await ed(p, (e, x: number) => e.select(x), at);
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Enter');
  await p.keyboard.press('ArrowUp');
  await waitUntil('the empty line', async () => (await text(p)).includes('\n\n\\end{document}') || (await text(p)).includes('\n\\end{document}'));
}

/** Put the cursor at the end of `needle`, and focus the editor. */
async function cursorAt(p: Page, needle: string): Promise<void> {
  const t = await text(p);
  const i = t.indexOf(needle);
  assert.ok(i >= 0, `"${needle}" is in the text`);
  await ed(p, (e, x: number) => e.select(x), i + needle.length);
  await p.getByTestId('editor-text').focus();
}

async function undoTo(p: Page, want: string, what: string): Promise<void> {
  for (let i = 0; i < 6 && (await text(p)) !== want; i++) {
    await p.keyboard.press('Meta+z');
    await sleep(150);
  }
  await waitUntil(what, async () => (await text(p)) === want, 5000);
}

async function pageTexts(): Promise<string> {
  const n = Number((await a.page.getByTestId('status-pages').innerText()).replace(/\D+/g, ''));
  let out = '';
  for (let i = 0; i < n; i++) out += (await viewer(a.page, async (v, k: number) => ((await v.controller.textOf(k)) ?? []).map((l) => l.text).join(' '), i)) + '\n';
  return out.replace(/\s+/g, ' ');
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-paste-rich-')));
  userData = path.join(tmp, 'user-data');
  paper = path.join(tmp, 'paper');
  await mkdir(paper, { recursive: true });
  await writeFile(path.join(paper, 'main.tex'), MAIN);
  a = await App.launch({ userData, warmFormats: true, settings: { editor: { autosave: 'off' } } });
  await a.path('open-folder', paper);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex on screen', async () => (await ed(a.page, (e) => e.file())) === 'main.tex', 30_000);
  await waitUntil('the first run settled', async () => (await phase()) === 'settled', 240_000);
});

after(async () => {
  await a?.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('formatted text pasted as LaTeX: each source, one undo, Paste as Text, a comment, the setting, the commands, and the paper typesets', async () => {
  const p = a.page;
  const notice = p.locator('[data-testid="notice"][data-id="assist-rich"]');
  assert.equal(await as(p, (s) => s.pasteRichText()), true);

  // Word for the Mac: the LaTeX, booktabs added to the preamble, the notice
  await newLineAtEnd(p);
  const before = await text(p);
  await pasteData(p, { html: WORD_MAC, text: '' });
  await waitUntil('Word’s text', async () => (await text(p)).includes('\\section{Introduction}'), 10_000);
  const word = await text(p);
  assert.ok(word.includes('\\usepackage{hyperref}\n\\usepackage{booktabs}\n'), 'booktabs after the last \\usepackage');
  assert.ok(word.includes("% a comment line:\n\n\\section{Introduction}\n\nThe ``Draft'' paper's claim"), word);
  assert.ok(flat(word).includes('\\footnote{A footnote with \\emph{emphasis} and a 50\\% share \\& more.}'));
  assert.ok(word.includes('\\subsection{Method}\n\n\\begin{itemize}\n\\item First item\n'));
  assert.ok(word.includes('\\begin{quote}\n  A quoted passage set apart.\n\\end{quote}'));
  assert.ok(word.includes('\\label{tab:1}\n\\end{table}'));
  assert.ok(word.includes('Last line.\n\\end{document}'), 'the line below kept on a line of its own');
  for (const line of word.slice(word.indexOf('\\section{Introduction}')).split('\n')) if (!/\\url|\\href|&/.test(line)) assert.ok(line.length <= 80, `filled to 80: ${line}`);
  await waitUntil('the notice', async () => (await notice.count()) === 1);
  const said = (await notice.textContent()) ?? '';
  assert.match(said, /Pasted as LaTeX/);
  assert.match(said, /Made 2 headings, 2 footnotes, 2 lists, 1 quotation, 1 table and 2 links\./);
  assert.match(said, /Left out: 1 comment\./);
  assert.doesNotMatch(said, /hyperref/, 'the paper loads hyperref');

  // one undo step takes it all back, booktabs too; redo puts it back
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('one undo', async () => (await text(p)) === before, 5000);
  await p.keyboard.press('Meta+Shift+z');
  await waitUntil('redone', async () => (await text(p)) === word, 5000);

  // Google Docs; the notice's Paste as Text gives the clipboard's text in its place, then the paste again
  await newLineAtEnd(p);
  const beforeDocs = await text(p);
  await pasteData(p, { html: GOOGLE_DOCS, text: 'Field notes\n\nPlain, bold, italic.' });
  await waitUntil('the text from Docs', async () => (await text(p)).includes('\\subsection{Field notes}'), 10_000);
  const docs = await text(p);
  assert.ok(flat(docs).includes('Plain, \\textbf{bold}, \\emph{italic}, \\textbf{\\emph{both}}, \\emph{underlined}'), docs.slice(docs.indexOf('Field notes')));
  assert.ok(docs.includes('\\href{https://example.com/data\\#table}{data}'));
  assert.ok(docs.includes('\\label{tab:2}'), 'a label not in use');
  await waitUntil('its notice', async () => (await notice.count()) === 1);
  await p.getByTestId('paste-rich-text').click();
  await waitUntil('pasted as text', async () => !(await text(p)).includes('\\subsection{Field notes}'), 10_000);
  const plain = await text(p);
  assert.ok(plain.includes('Field notes\n\nPlain, bold, italic.'), plain.slice(-300));
  await p.getByTestId('editor-text').focus();
  await undoTo(p, beforeDocs, 'back before the paste');
  await pasteData(p, { html: GOOGLE_DOCS, text: '' });
  await waitUntil('Docs again', async () => (await text(p)).includes('\\subsection{Field notes}'), 10_000);

  // the other sources, one after another
  const others: Array<[string, string, string]> = [
    ['Word for Windows', WORD_WINDOWS.slice(WORD_WINDOWS.indexOf('<html')), '\\textbf{Harvest report}'],
    ['TextEdit', APPLE_TEXTEDIT, 'two spaces\\,here'],
    ['LibreOffice', LIBREOFFICE, 'Iron gall ink\\footnote{Oak galls and iron salts.}'],
    ['a web page', WEB_PAGE, 'show where food is\\footnote{A. Writer, \\emph{On Bees}, 1999.}'],
  ];
  for (const [name, html, shows] of others) {
    await newLineAtEnd(p);
    await pasteData(p, { html, text: '' });
    await waitUntil(`the text from ${name}`, async () => flat(await text(p)).includes(shows), 10_000);
  }
  const all = await text(p);
  assert.ok(all.includes('\\caption{Crates by row}'));
  assert.ok(flat(all).includes('The energy is $E=mc^{2}$ and $a^2+b^2$.'));
  assert.ok(all.includes('\\begin{verbatim}\nfor b in bees:\n    b.dance()\n\\end{verbatim}'));
  assert.equal((all.match(/\\usepackage\{booktabs\}/g) ?? []).length, 1, 'booktabs once');

  // in a comment: the ordinary paste
  await cursorAt(p, '% a comment line:');
  await pasteData(p, { html: '<p><b>bold</b> 5% text</p>', text: ' bold 5% text' });
  await waitUntil('pasted as it is', async () => (await text(p)).includes('% a comment line: bold 5% text\n'), 10_000);
  await undoTo(p, all, 'undone');

  // the setting off: the text as it is; Edit → Paste as LaTeX still converts
  await setting(false);
  await waitUntil('the setting seen', async () => (await as(p, (s) => s.pasteRichText())) === false);
  await newLineAtEnd(p);
  const withLine = await text(p);
  await pasteData(p, { html: '<p>An <i>offhand</i> remark.</p>', text: 'An offhand remark.' });
  await waitUntil('text', async () => (await text(p)).includes('An offhand remark.\n'), 10_000);
  assert.ok(!(await text(p)).includes('\\emph{offhand}'));
  await undoTo(p, withLine, 'undone');
  await fakeClipboard({ html: '<p>An <i>offhand</i> remark.</p>', text: 'An offhand remark.' });
  await a.clickMenu('cmd:edit.paste-latex');
  await waitUntil('Paste as LaTeX', async () => (await text(p)).includes('An \\emph{offhand} remark.\n'), 10_000);
  await setting(true);
  await waitUntil('the setting back', async () => (await as(p, (s) => s.pasteRichText())) === true);

  // Paste and Match Style: HTML alone on the clipboard (macOS's RTF) gives the text it shows
  await newLineAtEnd(p);
  await fakeClipboard({ html: '<p><b>Bold</b> words, 100% plain.</p>', text: '' });
  await p.keyboard.press('Alt+Shift+Meta+v');
  await waitUntil('the text', async () => (await text(p)).includes('Bold words, 100% plain.'), 10_000);
  await p.keyboard.press('Meta+z');
  await waitUntil('undone', async () => !(await text(p)).includes('Bold words, 100% plain.'), 5000);
  await fakeClipboard(undefined);

  // the paper with every paste in it typesets, with no error
  const final = await text(p);
  await waitUntil(
    'the run with every paste settled',
    async () => {
      if ((await phase()) !== 'settled') return false;
      const pages = await pageTexts();
      return pages.includes('Field notes') && pages.includes('Harvest report') && pages.includes('Iron gall ink') && pages.includes('Under the picture.') && pages.includes('offhand remark');
    },
    240_000,
  );
  assert.equal(await text(p), final);
  const errors = (await ed(p, (e) => e.marked())).filter((m) => m.severity === 'error');
  assert.deepEqual(errors, [], 'no error');
  const pages = await pageTexts();
  for (const shown of ['Introduction', 'A quoted passage set apart.', 'Counted at dawn.', 'Oak galls and iron salts.', 'b.dance()', 'Crates by row']) assert.ok(pages.includes(shown), `${shown} on the pages`);
});
