/**
 * Editing assistance in the real application (docs/09 §7 "Assistance"; handover/editor-assist.md):
 * hidden window, scratch user data, no dialog and no native menu ever (prompt.ts's and
 * spelling.ts's seams answer).
 *
 *   completion  a label typed in one file is offered in another; a citation is found by its
 *               author's name in a 10 MB `.bib` outside the project (named by its full path);
 *               `\begin{` writes the `\end`; Return on a plain line inserts nothing; Escape closes
 *   engine      a command the preamble defines is in the engine's list, offered first after its
 *               prefix and Ctrl-Space with its arguments, inserted with its argument as a field; the
 *               pointer resting on it shows its definition
 *   spelling    existing text is checked; a misspelt word is marked and command names are not;
 *               a mark never goes and comes back while typing elsewhere; the menu's suggestion
 *               replaces the word, Learn Spelling takes the mark away (recorded, not written to
 *               the system's dictionary)
 *   images      a dropped PNG from outside (full path) and from inside (relative path), a pasted
 *               image saved in figures/ with its notice and Reveal; one undo each, the file stays
 *   tables      cells pasted from a spreadsheet (Excel's HTML, tab-separated text) become a booktabs
 *               table, booktabs added to the preamble, one undo; Paste as Text; rows inside a
 *               tabular; the setting off; Paste as Table (CSV) and Paste and Match Style (⌥⇧⌘V)
 *               reading main's clipboard seam, never the computer's clipboard
 *   scrolling   Ctrl-L and typewriter mode, by the cursor's place in the pane
 *   fixes       quick fixes (docs/09 §7): \includegraphics without graphicx offers Add
 *               \usepackage{graphicx} in Problems, and the error goes once it is added; a
 *               misspelt command corrected by Apply Fix; a graphic not found, chosen through
 *               More Fixes… → Choose File…; each fix one undo step
 *   tables      Tidy Table on three real tables from corpus/: spaces only, rows lined up
 *   timing      keystroke to frame with spelling and completion on, against both off
 *   input       lines inserted by the page (as dictation and input methods do) in a long file change
 *               nothing else: the reported case exactly, the same through a composition, dictated
 *               paragraphs at random places with wrap off, fill and sentence, a composition and a
 *               dead key in a filled paragraph (input-guard.ts)
 *
 *   npm run e2e:assist -w @texforge/app
 */

import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { AssistProbe, EditorProbe } from '@texforge/editor';
import { App, REPO, sleep, waitUntil } from './harness.ts';
import { EXCEL, EXCEL_TEXT } from '../../../editor/test/assist/table-fixtures.ts';

let tmp = '';
let userData = '';
let paper = '';
let elsewhere = '';
let a: App;

// a 1×1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const ed = <T>(p: Page, fn: (e: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const as = <T>(p: Page, fn: (e: AssistProbe, arg: never) => T | Promise<T>, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeAssist, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const text = (p: Page): Promise<string> => ed(p, (e) => e.text());
const options = (p: Page): Promise<string[]> => p.locator('.cm-tooltip-autocomplete li .cm-completionLabel').allTextContents();
const listOpen = async (p: Page): Promise<boolean> => (await p.locator('.cm-tooltip-autocomplete').count()) > 0;

/** Put the cursor at the end of `needle` (or its start) in the file on screen, and focus the editor. */
async function cursorAt(p: Page, needle: string, end = true): Promise<number> {
  const t = await text(p);
  const i = t.indexOf(needle);
  assert.ok(i >= 0, `"${needle}" is in the text`);
  const pos = end ? i + needle.length : i;
  await ed(p, (e, x: number) => e.select(x), pos);
  await p.getByTestId('editor-text').focus();
  return pos;
}

async function openFile(rel: string): Promise<void> {
  await a.path('open-file', path.join(paper, rel));
  await a.clickMenu('open-file');
  await waitUntil(`${rel} on screen`, async () => (await ed(a.page, (e) => e.file())) === rel);
}

/** A real table from corpus/: the environment around `needle` in that file. */
async function corpusTable(file: string, env: string, needle: string): Promise<string> {
  const t = await readFile(path.join(REPO, 'corpus', file), 'utf8');
  const at = t.indexOf(needle);
  const from = t.lastIndexOf(`\\begin{${env}}`, at);
  const to = t.indexOf(`\\end{${env}}`, at) + `\\end{${env}}`.length;
  const table = t.slice(t.lastIndexOf('\n', from) + 1, to);
  // the longtable's rows are read from a file of their own: its first rows, inline
  if (!table.includes('\\input{elements}')) return table;
  const rows = (await readFile(path.join(REPO, 'corpus', path.dirname(file), 'elements.tex'), 'utf8')).split('\n').slice(1, 13).join('\n');
  return table.replace('  \\input{elements}', rows);
}

const TABLES: Array<{ file: string; env: string; needle: string }> = [
  { file: 'article/main.tex', env: 'tabular', needle: 'Ratio $r$' },
  { file: 'fontspec/main.tex', env: 'tabular', needle: '\\textsf{Year}' },
  { file: 'longtable-multicol/main.tex', env: 'longtable', needle: 'Weight & Group' },
];

/** A 10 MB bibliography: authors with accents, long abstracts, and the entry the test looks for. */
function library(): string {
  const fam = ['Smith', 'G{\\"o}del', 'Erd\\H{o}s', 'Turing', 'von Neumann', 'Lewis', 'Skyrms', 'Nash', 'M{\\"u}ller', 'Lakatos', 'Kuhn', 'Popper'];
  const words = 'evolution convention signalling games dynamics structure social contract theory logic proof computation learning network inference explanation'.split(' ');
  let seed = 11;
  const r = (n: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const parts = ['@string{jphil = "Journal of Philosophy"}\n'];
  let size = 0;
  for (let i = 0; size < 10 * 1024 * 1024; i++) {
    const authors = Array.from({ length: 1 + r(4) }, () => `${fam[r(fam.length)]}, A.`).join(' and ');
    const title = Array.from({ length: 4 + r(8) }, () => words[r(words.length)]).join(' ');
    const abstract = Array.from({ length: 40 + r(80) }, () => words[r(words.length)]).join(' ');
    const e = `@article{key${i},\n  author = {${authors}},\n  title = {{${title}}},\n  journal = jphil,\n  year = ${1900 + r(125)},\n  abstract = {${abstract}},\n}\n\n`;
    parts.push(e);
    size += e.length;
    if (i === 5000) parts.push('@book{pi1953,\n  author = {Wittgenstein, Ludwig},\n  title = {Philosophical Investigations},\n  year = 1953,\n}\n\n');
  }
  return parts.join('');
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-assist-')));
  userData = path.join(tmp, 'user-data');
  paper = path.join(tmp, 'paper');
  elsewhere = path.join(tmp, 'elsewhere');
  await mkdir(path.join(paper, 'figures'), { recursive: true });
  await mkdir(elsewhere);
  await writeFile(path.join(elsewhere, 'library.bib'), library());
  await writeFile(path.join(elsewhere, 'outside.png'), PNG);
  await writeFile(path.join(paper, 'figures', 'inside.png'), PNG);
  // the corpus's tables are lined up already: their rows' runs of blanks are squeezed first
  const tables = (await Promise.all(TABLES.map((t) => corpusTable(t.file, t.env, t.needle)))).map((t) =>
    t.split('\n').map((l) => (l.includes('&') ? l.replace(/(\S) {2,}/g, '$1 ') : l)).join('\n'),
  );
  // one-line paragraphs: hard wrap (fill, 80) refills a paragraph typed in, and the needles must stay whole
  const prose = Array.from({ length: 120 }, (_, i) => `Line ${i + 1} of plain running text, long enough to be a line of a paragraph.`).join('\n\n');
  await writeFile(
    path.join(paper, 'main.tex'),
    [
      '\\documentclass{article}',
      '\\usepackage{amsmath}',
      '\\begin{document}',
      'The quikc brown fox \\emph{jumps} over the lazy dog, as \\textbf{everyone} knows.',
      '\\input{chapter}',
      '',
      tables[0],
      '',
      tables[1],
      '',
      tables[2],
      '',
      'Plain text here.',
      '',
      prose,
      '',
      `\\bibliography{${path.join(elsewhere, 'library')}}`,
      '\\end{document}',
      '',
    ].join('\n'),
  );
  await writeFile(path.join(paper, 'chapter.tex'), '\\section{Method}\n\\label{sec:method}\nWe proceed.\n');
  a = await App.launch({ userData, settings: { editor: { autosave: 'off', wrap: { mode: 'fill', column: 80 }, spellcheck: true, typewriter: false } } });
  await a.app.evaluate(() => {
    const g = globalThis as unknown as { texforgeSpellMenuSeam?: (r: { word: string; items: string[] }) => string | null; __spellPick: string | null };
    g.__spellPick = null;
    g.texforgeSpellMenuSeam = (r) => {
      ((g as unknown as { __seen: unknown[] }).__seen ??= []).push(r);
      return g.__spellPick === 'first' ? r.items[0]! : g.__spellPick;
    };
  });
  await a.path('open-folder', paper);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex on screen', async () => (await ed(a.page, (e) => e.file()).catch(() => null)) === 'main.tex', 60_000);
});

after(async () => {
  await a?.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

const spellPick = (pick: string | null): Promise<void> =>
  a.app.evaluate((_e, v) => {
    (globalThis as unknown as { __spellPick: string | null }).__spellPick = v;
  }, pick);

test('spelling: existing text checked, misspelt words marked, command names not; the menu', async () => {
  const p = a.page;
  await waitUntil('quikc marked', async () => (await as(p, (s) => s.marked())).some((m) => m.word === 'quikc'), 15_000);
  const marked = (await as(p, (s) => s.marked())).map((m) => m.word);
  // nothing from \documentclass, \usepackage{amsmath}, \emph, \textbf, \input{chapter}, the tables' commands
  for (const w of ['documentclass', 'usepackage', 'amsmath', 'emph', 'textbf', 'chapter', 'textsf', 'hline', 'gcd']) assert.ok(!marked.includes(w), `${w} is not marked (marked: ${marked.join(', ')})`);
  assert.deepEqual([...new Set(marked)], ['quikc']);

  // a mark never goes and comes back while typing elsewhere (on its own line and on others)
  await p.getByTestId('editor-text').evaluate((el) => {
    const w = window as unknown as { __lost: number };
    w.__lost = 0;
    const root = el.getRootNode() as ShadowRoot;
    // lost: the word's line is drawn without its mark (a line scrolled out of the drawn part is not)
    new MutationObserver(() => {
      const line = [...root.querySelectorAll('.cm-line')].find((l) => l.textContent?.includes('quikc'));
      if (line && !line.querySelector('.cm-tf-misspelt[data-word="quikc"]')) w.__lost++;
    }).observe(el, { childList: true, subtree: true, characterData: true });
  });
  await cursorAt(p, 'lazy dog');
  await p.keyboard.type(' and the wrnog cat', { delay: 40 });
  await cursorAt(p, 'Plain text here.');
  await p.keyboard.type(' More words.', { delay: 40 });
  await waitUntil('wrnog marked', async () => (await as(p, (s) => s.marked())).some((m) => m.word === 'wrnog'), 10_000);
  assert.equal(await p.evaluate(() => (window as unknown as { __lost: number }).__lost), 0, 'the mark on quikc never went');

  // the word being typed is not marked until it is finished
  await cursorAt(p, 'More words.');
  await p.keyboard.type(' sentance', { delay: 30 });
  await sleep(900);
  assert.ok(!(await as(p, (s) => s.marked())).some((m) => m.word === 'sentance'), 'the word at the cursor is not marked while typed');
  await p.keyboard.type(' ', { delay: 30 });
  await waitUntil('sentance marked once finished', async () => (await as(p, (s) => s.marked())).some((m) => m.word === 'sentance'), 10_000);

  // the menu (a hidden window paints no frames, so a real click may be aimed at a stale layout:
  // the event is sent to the mark itself, at its place)
  const rightClick = async (word: string): Promise<void> => {
    await as(p, (s, x: number) => s.show(x), (await text(p)).indexOf(word));
    await sleep(100);
    await p.locator(`.cm-tf-misspelt[data-word="${word}"]`).evaluate((el) => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { clientX: r.left + 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true, composed: true, button: 2 }));
    });
  };
  await spellPick('first');
  await rightClick('quikc');
  await waitUntil('quikc replaced by the first suggestion', async () => (await text(p)).includes('The quick brown fox'), 5000);
  const left = await as(p, (s) => s.marked());
  assert.ok(!left.some((m) => m.word === 'quikc'), JSON.stringify(left) + JSON.stringify((await text(p)).slice(50, 140)));
  // Learn Spelling: recorded headless, never written to the system's dictionary
  await spellPick('Learn Spelling');
  await rightClick('wrnog');
  await waitUntil('wrnog no longer marked', async () => !(await as(p, (s) => s.marked())).some((m) => m.word === 'wrnog'), 5000);
  assert.deepEqual(await a.app.evaluate(() => (globalThis as unknown as { texforgeLearned?: string[] }).texforgeLearned), ['wrnog']);
  await spellPick(null);
  // A guard: on a Mac the checker is the system's, so even with spelling on Chromium downloads no
  // Hunspell dictionary (off the Mac one is fetched only after spelling is turned on: spelling.ts).
  if (process.platform === 'darwin') {
    const dictionaries = path.join(userData, 'Dictionaries');
    assert.equal(existsSync(dictionaries) ? readdirSync(dictionaries).filter((f) => f.endsWith('.bdic')).length : 0, 0, 'no Hunspell dictionary downloaded on a Mac');
  }
});

test('completion: labels across files, citations by author from outside, \\begin writes \\end, Escape, Return', async () => {
  const p = a.page;
  // a label typed in another file is offered here, before any typeset
  await openFile('chapter.tex');
  await cursorAt(p, 'We proceed.');
  await p.keyboard.type('\n\\label{sec:fresh}', { delay: 20 });
  await openFile('main.tex');
  await cursorAt(p, 'Plain text here.');
  await p.keyboard.type(' See \\ref{', { delay: 30 });
  await waitUntil('the label list', async () => (await options(p)).includes('sec:fresh'), 10_000);
  assert.ok((await options(p)).includes('sec:method'));
  await p.keyboard.type('sec:fr', { delay: 30 });
  await waitUntil('narrowed', async () => (await options(p))[0] === 'sec:fresh');
  await p.keyboard.press('Escape');
  await waitUntil('closed by Escape', async () => !(await listOpen(p)));
  // Return on a plain line inserts what was typed and nothing else
  const at3 = await cursorAt(p, 'Line 3 of plain running text, long enough to be a line of a paragraph.');
  const before = await text(p);
  await p.keyboard.type(' \\item', { delay: 30 });
  await p.keyboard.press('Enter');
  await sleep(150);
  assert.ok(!(await listOpen(p)), 'no list after \\item');
  // what was typed and a line break, nothing else (hard wrap may move the line's break: blanks aside)
  const squash = (s: string): string => s.replace(/\s+/g, ' ');
  assert.equal(squash(await text(p)), squash(before.slice(0, at3) + ' \\item\n' + before.slice(at3)));

  // citations: by author name, from a 10 MB .bib outside the project named by its full path
  await cursorAt(p, 'Plain text here.');
  await p.keyboard.type(' \\cite', { delay: 30 });
  const t0 = Date.now();
  await p.keyboard.type('{');
  await waitUntil('the list for \\cite{', () => listOpen(p), 30_000);
  const firstList = Date.now() - t0;
  // from now on the list never closes and opens again between keystrokes (no blink)
  await p.getByTestId('editor-text').evaluate((el) => {
    const w = window as unknown as { __closed: number };
    w.__closed = 0;
    const root = el.getRootNode() as ShadowRoot;
    let open = true;
    new MutationObserver(() => {
      const now = root.querySelector('.cm-tooltip-autocomplete') !== null;
      if (open && !now) w.__closed++;
      open = now;
    }).observe(root, { childList: true, subtree: true });
  });
  await p.keyboard.type('wittgen', { delay: 30 });
  await waitUntil('the citation by author', async () => (await options(p)).includes('pi1953'), 30_000);
  assert.equal(await p.evaluate(() => (window as unknown as { __closed: number }).__closed), 0, 'the list stayed open while typing');
  const row = (await p.locator('.cm-tooltip-autocomplete li').first().textContent()) ?? '';
  for (const part of ['pi1953', 'Wittgenstein', '1953', 'Philosophical Investigations']) assert.ok(row.includes(part), `the row shows ${part}: ${row}`);
  // as a person would: CodeMirror ignores Return in the first moments of a list (interactionDelay),
  // so that a list appearing just as Return is pressed takes nothing
  await sleep(250);
  await p.keyboard.press('Enter');
  await waitUntil('accepted', async () => (await text(p)).includes('\\cite{pi1953}'), 5000);
  const bibs = await as(p, (s) => s.bibs());
  const parsed = await a.app.evaluate(() => (globalThis as unknown as { texforgeBibTimings?: Array<{ bytes: number; entries: number; ms: number }> }).texforgeBibTimings ?? []);
  assert.equal(parsed.length, 1, 'parsed once (then kept)');
  console.log(`[timing] 10 MB .bib outside the project: ${(parsed[0]!.bytes / 1048576).toFixed(1)} MB, ${bibs.count} entries, parsed in main's worker in ${parsed[0]!.ms.toFixed(0)} ms; the brace of \\cite{ to the list ${firstList} ms (to within 40 ms)`);
  // after a comma (the cursor is after the key, before the brace), by title words
  await p.keyboard.type(',philosophical inv', { delay: 30 });
  await waitUntil('by title after a comma', async () => (await options(p)).includes('pi1953'), 10_000);
  await p.keyboard.press('Escape');
  // the file changes on disk: read again (main polls it), the new entry offered
  await appendFile(path.join(elsewhere, 'library.bib'), '\n@misc{fresh2026,\n  author = {Lovelace, Ada},\n  title = {Notes on the Analytical Engine},\n  year = 1843,\n}\n');
  await waitUntil('the bibliography read again', async () => (await as(p, (s) => s.bibs())).count === bibs.count + 1, 20_000);
  await cursorAt(p, 'Plain text here.');
  await p.keyboard.type(' \\cite{lovelace', { delay: 30 });
  await waitUntil('the new entry', async () => (await options(p)).includes('fresh2026'), 10_000);
  await p.keyboard.press('Escape');

  // \begin{ writes the \end, indented, with the cursor between (on a line of its own between
  // paragraphs: hard wrap refills a paragraph typed in)
  await cursorAt(p, 'Line 20 of plain running text, long enough to be a line of a paragraph.');
  await p.keyboard.press('Enter');
  await p.keyboard.press('Enter');
  await p.keyboard.type('\\begin{itemi', { delay: 30 });
  await waitUntil('environments', async () => (await options(p))[0] === 'itemize', 10_000);
  await sleep(250);
  await p.keyboard.press('Enter');
  await waitUntil('\\end written', async () => (await text(p)).includes('\\begin{itemize}\n  \n\\end{itemize}'), 5000);
  const line = await ed(p, (e) => e.line());
  const lines = (await text(p)).split('\n');
  assert.equal(lines[line - 2], '\\begin{itemize}');
  assert.equal(lines[line], '\\end{itemize}');
  // \end{ offers the innermost open environment first
  await p.keyboard.type('\\begin{center}\n\\end{', { delay: 30 });
  await waitUntil('\\end list', async () => (await options(p)).length > 0);
  assert.deepEqual((await options(p)).slice(0, 2), ['center', 'itemize']);
  await p.keyboard.press('Escape');
});

test('engine names: a command the preamble defines is offered with its argument as a field; its definition on hover', async () => {
  const p = a.page;
  await openFile('main.tex');
  // a command defined in the preamble: the engine's list after the preamble has it, with its arguments
  await cursorAt(p, '\\usepackage{amsmath}');
  await p.keyboard.press('Enter');
  await p.keyboard.insertText('\\newcommand{\\vecto}[2][x]{\\mathbf{#2}_{#1}}');
  const t0 = Date.now();
  await waitUntil('the engine’s names with \\vecto', async () => (await as(p, (s) => s.engineNames()))?.some((n) => n.name === 'vecto') === true, 120_000);
  const names = (await as(p, (s) => s.engineNames()))!;
  const vecto = names.find((n) => n.name === 'vecto')!;
  assert.deepEqual(vecto, { name: 'vecto', kind: 'command', origin: 'preamble', args: 'O{x} m' });
  // amsmath's, from the package; LaTeX's own, from the format (the class's, like `\section`, are the preamble's)
  assert.deepEqual(names.find((n) => n.name === 'align'), { name: 'align', kind: 'environment', origin: 'preamble' });
  assert.equal(names.find((n) => n.name === 'textbf')?.origin, 'format');
  console.log(`[timing] engine names: ${names.length} names, ${Date.now() - t0} ms from the preamble edit (typeset and list)`);

  // `\vect` and Ctrl-Space: the document's own command first, its arguments beside it
  await cursorAt(p, 'Plain text here.');
  await p.keyboard.type(' \\vect', { delay: 30 });
  await p.keyboard.press('Control+Space');
  await waitUntil('the command list', async () => (await options(p)).includes('\\vecto'), 10_000);
  assert.equal((await options(p))[0], '\\vecto');
  const detail = await p.locator('.cm-tooltip-autocomplete li').first().locator('.cm-completionDetail').textContent();
  assert.equal(detail, '[x]{}');
  await sleep(250);
  await p.keyboard.press('Enter');
  await waitUntil('inserted with its field', async () => (await text(p)).includes('Plain text here. \\vecto{}'), 5000);
  assert.ok((await p.locator('.cm-tf-field').count()) > 0, 'the argument is a field (a pill)');
  const at = (await text(p)).indexOf('\\vecto{}');
  assert.equal(await ed(p, (e) => e.cursor()), at + '\\vecto{'.length, 'the cursor in the field');
  await p.keyboard.type('v', { delay: 30 });
  await waitUntil('typed in the field', async () => (await text(p)).includes('\\vecto{v}'), 5000);
  await p.keyboard.press('Escape');

  // the pointer resting on it: what it means now
  await p.mouse.move(2, 2);
  const c = await as(p, (s, x: number) => s.coords(x), at + 3);
  assert.ok(c, 'the command is on screen');
  await p.mouse.move(c.x, c.y, { steps: 2 });
  const tip = p.locator('[data-testid="command-definition"]');
  await waitUntil('its definition', async () => (await tip.count()) > 0, 10_000);
  const shown = (await tip.textContent()) ?? '';
  for (const part of ['\\vecto[x]{}', 'defined in the preamble', '\\mathbf {#2}_{#1}']) assert.ok(shown.includes(part), `the hover shows ${part}: ${shown}`);
  await p.keyboard.press('Shift');
  await waitUntil('gone at a key', async () => (await tip.count()) === 0, 5000);
  await p.mouse.move(2, 2);
});

test('images: dropped from outside and inside, pasted; one undo each; the file stays', async () => {
  const p = a.page;
  const cdp = await p.context().newCDPSession(p);
  const drop = async (file: string, needle: string): Promise<void> => {
    const pos = await cursorAt(p, needle);
    await p.keyboard.press('Control+l'); // bring it into view
    await sleep(100);
    const at = await as(p, (s, x: number) => s.coords(x), pos);
    assert.ok(at);
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await cdp.send('Input.dispatchDragEvent', { type, x: at.x, y: at.y, data: { items: [], files: [file], dragOperationsMask: 1 } });
    }
  };
  const before = await text(p);
  await drop(path.join(elsewhere, 'outside.png'), 'Line 10 of plain running text, long enough to be a line of a paragraph.');
  // at the end of a line: the drop lands in the empty space beside the text
  await waitUntil('a figure with the full path', async () => (await text(p)).includes(`\\includegraphics[width=\\linewidth]{${path.join(elsewhere, 'outside.png')}}`), 10_000);
  const withFigure = await text(p);
  assert.match(withFigure, /\\begin\{figure\}\[htbp\]\n {2}\\centering\n {2}\\includegraphics\[width=\\linewidth\]\{[^}]+outside\.png\}\n {2}\\caption\{\}\n {2}\\label\{fig:outside\}\n\\end\{figure\}/);
  await p.keyboard.press('Meta+z');
  await waitUntil('one undo removes it', async () => (await text(p)) === before);

  await drop(path.join(paper, 'figures', 'inside.png'), 'Line 12 of plain running text, long enough to be a line of a paragraph.');
  await waitUntil('a figure with the relative path', async () => (await text(p)).includes('\\includegraphics[width=\\linewidth]{figures/inside.png}'), 10_000);
  await p.keyboard.press('Meta+z');
  await waitUntil('undone', async () => (await text(p)) === before);

  // a pasted image: saved in figures/ under a dated name, the figure inserted, the notice with Reveal
  await cursorAt(p, 'Line 14 of plain running text, long enough to be a line of a paragraph.');
  await p.getByTestId('editor-text').evaluate((el, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, PNG.toString('base64'));
  await waitUntil('the pasted figure', async () => /\\includegraphics\[width=\\linewidth\]\{figures\/pasted-\d{4}-\d\d-\d\d-\d{6}\.png\}/.test(await text(p)), 10_000);
  const saved = (await readdir(path.join(paper, 'figures'))).filter((f) => f.startsWith('pasted-'));
  assert.equal(saved.length, 1);
  assert.deepEqual(await readFile(path.join(paper, 'figures', saved[0]!)), PNG);
  const notice = p.locator('[data-testid="notice"][data-id="assist-image"]');
  await waitUntil('the notice', async () => (await notice.count()) === 1);
  assert.match((await notice.textContent()) ?? '', /figures\/pasted-.*Undo removes the figure from the text; the file stays/);
  await p.getByTestId('assist-image-reveal').click();
  await waitUntil('revealed', async () => ((await a.app.evaluate(() => (globalThis as unknown as { texforgeRevealed?: string[] }).texforgeRevealed)) ?? []).length === 1);
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('undone', async () => (await text(p)) === before);
  assert.ok(existsSync(path.join(paper, 'figures', saved[0]!)), 'the file stays');
  // a JPEG on the clipboard: converted to PNG in the window (main decodes no image)
  await cursorAt(p, 'Line 16 of plain running text, long enough to be a line of a paragraph.');
  await p.getByTestId('editor-text').evaluate(async (el) => {
    const c = new OffscreenCanvas(3, 2);
    c.getContext('2d')!.fillRect(0, 0, 3, 2);
    const jpeg = await c.convertToBlob({ type: 'image/jpeg' });
    const dt = new DataTransfer();
    dt.items.add(new File([jpeg], 'image.jpg', { type: 'image/jpeg' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await waitUntil('the JPEG saved as a PNG', async () => (await readdir(path.join(paper, 'figures'))).filter((f) => f.startsWith('pasted-')).length === 2, 10_000);
  const second = (await readdir(path.join(paper, 'figures'))).filter((f) => f.startsWith('pasted-') && f !== saved[0])[0]!;
  assert.deepEqual([...(await readFile(path.join(paper, 'figures', second))).subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('undone', async () => (await text(p)) === before);
  // main itself refuses anything but a PNG, whatever the window sends
  const refused = await p.evaluate(async () => {
    const api = (window as unknown as { texforge: { assist: { saveImage(b: Uint8Array, o: { type: string; folder: string | null }): Promise<{ error?: string }> } } }).texforge;
    return api.assist.saveImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, ...new Array(40).fill(0)]), { type: 'image/jpeg', folder: null });
  });
  assert.match(refused.error ?? '', /not a PNG image; only PNG images are saved/);
  assert.equal((await readdir(path.join(paper, 'figures'))).filter((f) => f.startsWith('pasted-')).length, 2);
  // text is pasted as text
  await cursorAt(p, 'Plain text here.');
  await p.getByTestId('editor-text').evaluate((el) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', ' pasted words');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await waitUntil('text pasted', async () => (await text(p)).includes('Plain text here. pasted words'));
});

test('quick fixes: a package added, a misspelling corrected by Apply Fix, a missing file chosen; each one undo', async () => {
  const p = a.page;
  await a.clickMenu('show-problems');
  const before = await text(p);
  const paste = async (needle: string, s: string): Promise<void> => {
    await cursorAt(p, needle);
    await p.getByTestId('editor-text').evaluate((el, v) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', v);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, s);
    await waitUntil('pasted', async () => (await text(p)).includes(s));
  };
  /** The Problems row of the error on the line holding `needle` now. */
  const row = async (needle: string) => {
    const t = await text(p);
    const line = t.slice(0, t.indexOf(needle)).split('\n').length;
    return p.locator(`[data-testid="problem"].error[data-line="${line}"]`);
  };
  const fixOf = async (needle: string, title: string) => {
    let button = p.locator('nothing');
    await waitUntil(`the fix “${title}”`, async () => {
      button = (await row(needle)).getByTestId('problem-fix');
      return (await button.count()) === 1 && (await button.textContent()) === title;
    }, 30_000).catch(async (e: unknown) => {
      const rows = await p.locator('[data-testid="problem"]').evaluateAll((els) => els.map((el) => `${el.getAttribute('data-line')} ${el.className}: ${el.textContent}`));
      const t = await text(p);
      throw new Error(`${String(e)}\nrows:\n${rows.join('\n')}\nline of needle: ${t.slice(0, t.indexOf(needle)).split('\n').length}`);
    });
    return button;
  };

  // \includegraphics without graphicx: Add \usepackage{graphicx}, in the main file's preamble
  // (near the top: the corpus's tables further down stop TeX at a hundred errors, their packages not loaded)
  await paste('\\textbf{everyone} knows.', '\n\nA figure: \\includegraphics[width=1cm]{figures/inside} here.');
  await (await fixOf('A figure: \\includegraphics', 'Add \\usepackage{graphicx}')).click();
  await waitUntil('the line added', async () => (await text(p)).includes('\\usepackage{amsmath}\n\\usepackage{graphicx}\n'));
  await waitUntil('the error gone after typesetting', async () => (await (await row('A figure: \\includegraphics')).count()) === 0, 30_000);

  // a misspelt command: Change to \textbf, by Apply Fix on its line (⌘.)
  assert.equal((await a.menuItem('cmd:typeset.apply-fix'))?.accelerator?.replace('CmdOrCtrl', 'Cmd').replace('CommandOrControl', 'Cmd'), 'Cmd+.');
  await paste('{figures/inside} here.', '\n\nSee \\txetbf{bold} words.');
  await fixOf('See \\txetbf', 'Change to \\textbf');
  await cursorAt(p, 'See \\tx');
  await a.clickMenu('cmd:typeset.apply-fix');
  await waitUntil('corrected', async () => (await text(p)).includes('See \\textbf{bold} words.'));
  await waitUntil('the error gone after typesetting', async () => (await (await row('See \\textbf{bold}')).count()) === 0, 30_000);

  // a graphic not found: Use figures/inside.png (the file with another extension), or Choose File…
  await paste('\\textbf{bold} words.', '\n\nAnother: \\includegraphics[width=1cm]{figures/inside.jpg} here.');
  await fixOf('Another: \\includegraphics', 'Use figures/inside.png');
  const more = (await row('Another: \\includegraphics')).getByTestId('problem-fix-more');
  await more.click();
  await waitUntil('the menu of fixes', async () => (await p.getByTestId('fix-choose-file').count()) === 1);
  await a.path('insert-file', path.join(paper, 'figures', 'inside.png'));
  await p.getByTestId('fix-choose-file').click();
  await waitUntil('the chosen file named', async () => (await text(p)).includes('Another: \\includegraphics[width=1cm]{figures/inside.png} here.'));
  await waitUntil('the error gone after typesetting', async () => (await (await row('Another: \\includegraphics')).count()) === 0, 30_000);

  // each fix was one undo step, and so was each paste
  await p.getByTestId('editor-text').focus();
  const steps: Array<[string, (t: string) => boolean]> = [
    ['the file chosen', (t) => t.includes('{figures/inside.jpg}')],
    ['the third paste', (t) => !t.includes('Another:')],
    ['the correction', (t) => t.includes('See \\txetbf{bold} words.')],
    ['the second paste', (t) => !t.includes('See \\t')],
    ['the package', (t) => !t.includes('\\usepackage{graphicx}') && t.includes('A figure:')],
    ['the first paste', (t) => t === before],
  ];
  for (const [what, ok] of steps) {
    await p.keyboard.press('Meta+z');
    await waitUntil(`undo: ${what}`, async () => ok(await text(p)), 5000);
  }
});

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

test('tables from a spreadsheet: pasted as booktabs, one undo, Paste as Text, rows in a tabular, the setting, the commands', async () => {
  const p = a.page;
  const before = await text(p);
  assert.ok(!before.includes('booktabs'));
  const notice = p.locator('[data-testid="notice"][data-id="assist-table"]');

  // Excel's cells: a table float after the line, booktabs in the preamble, the cursor in the caption
  await cursorAt(p, 'Line 20 of plain running text, long enough to be a line of a paragraph.');
  await pasteData(p, { html: EXCEL, text: EXCEL_TEXT });
  await waitUntil('the table', async () => (await text(p)).includes('\\begin{table}[htbp]'), 10_000);
  const pasted = await text(p);
  assert.ok(pasted.includes('\\usepackage{amsmath}\n\\usepackage{booktabs}\n'), 'booktabs after the last \\usepackage');
  assert.ok(
    pasted.includes(
      [
        'Line 20 of plain running text, long enough to be a line of a paragraph.',
        '\\begin{table}[htbp]',
        '  \\centering',
        '  \\begin{tabular}{lrr}',
        '    \\toprule',
        '    \\textbf{Sample}      & \\textbf{Mass (g)} & \\textbf{Yield (\\%)} \\\\',
        '    \\midrule',
        '    Alpha                & 12.5              & 81                  \\\\',
        '    \\emph{Beta \\& Gamma} & 3.25              & 7.5                 \\\\',
        '    \\bottomrule',
        '  \\end{tabular}',
        '  \\caption{}',
        '  \\label{tab:}',
        '\\end{table}',
        '',
      ].join('\n'),
    ),
    pasted.slice(pasted.indexOf('Line 20'), pasted.indexOf('Line 21')),
  );
  const cur = await ed(p, (e) => e.cursor());
  assert.equal(pasted.slice(cur - '\\caption{'.length, cur + 1), '\\caption{}');
  await waitUntil('the notice', async () => (await notice.count()) === 1);
  assert.match((await notice.textContent()) ?? '', /Pasted as a table \(booktabs\)/);
  // the caption is a field: typed into, then Tab to the label
  await p.keyboard.type('Yields', { delay: 20 });
  await p.keyboard.press('Tab');
  await p.keyboard.type('yields', { delay: 20 });
  await waitUntil('caption and label filled', async () => (await text(p)).includes('  \\caption{Yields}\n  \\label{tab:yields}\n'));
  // one undo for the typing in each field, one for the table and its \usepackage
  for (let i = 0; i < 6 && (await text(p)) !== before; i++) {
    await p.keyboard.press('Meta+z');
    await sleep(150);
    if ((await text(p)) === pasted) break;
  }
  await waitUntil('back to the paste', async () => (await text(p)) === pasted);
  await p.keyboard.press('Meta+z');
  await waitUntil('one undo removes the table and booktabs', async () => (await text(p)) === before);

  // tab-separated text; Paste as Text puts the text in its place and takes booktabs away too
  await cursorAt(p, 'Line 22 of plain running text, long enough to be a line of a paragraph.');
  await pasteData(p, { text: 'Site\tCount\nNorth\t12\nSouth\t7\n' });
  await waitUntil('the TSV table', async () => /\n {4}North & 12 +\\\\\n/.test(await text(p)), 10_000);
  assert.ok((await text(p)).includes('\\usepackage{booktabs}'));
  await waitUntil('its notice', async () => (await notice.count()) === 1);
  await p.getByTestId('paste-table-text').click();
  await waitUntil('pasted as text', async () => !(await text(p)).includes('\\begin{table}'), 10_000);
  const asText = await text(p);
  assert.ok(!asText.includes('booktabs'), 'booktabs gone with the table');
  // where an ordinary paste puts it: at the cursor, filled by hard wrap
  assert.match(asText, /Line 22 of plain running text, long enough to be a line of a paragraph\.Site\s+Count\s+North\s+12\s+South\s+7/);
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('undone', async () => (await text(p)) === before);

  // inside a tabular: only the rows, after the row the cursor is in, without rules or packages
  await cursorAt(p, 'all the stretch used \\\\');
  await pasteData(p, { text: '1.10\t133\tpasted row' });
  await waitUntil('the row', async () => (await text(p)).includes('all the stretch used \\\\\n    1.10 & 133 & pasted row \\\\\n'), 10_000);
  assert.ok(!(await text(p)).includes('booktabs'));
  assert.match((await notice.textContent()) ?? '', /Pasted as a table row/);
  await p.keyboard.press('Meta+z');
  await waitUntil('undone', async () => (await text(p)) === before);

  // in mathematics: the ordinary paste
  await cursorAt(p, 'Plain text here.');
  await p.keyboard.type(' $x$', { delay: 20 });
  await p.keyboard.press('ArrowLeft');
  const typed = await text(p);
  await pasteData(p, { text: 'a\tb\nc\td' });
  await waitUntil('pasted as text in mathematics', async () => (await text(p)) !== typed);
  assert.ok(!(await text(p)).includes('\\begin{table}'));
  assert.match(await text(p), /\$xa\s+b\s+c\s+d\$/, 'the text as it was');
  for (let i = 0; i < 5 && (await text(p)) !== before; i++) {
    await p.keyboard.press('Meta+z');
    await sleep(150);
  }
  await waitUntil('undone', async () => (await text(p)) === before);

  // the setting off: a paste is text (filled by hard wrap, which breaks at a tab as at a space); Edit →
  // Paste as Table still makes a table, of CSV too
  await p.evaluate(() => (window as unknown as { texforge: { settings: { set(x: unknown): Promise<unknown> } } }).texforge.settings.set({ editor: { pasteTables: false } }));
  await waitUntil('the setting seen', async () => (await as(p, (s) => s.pasteTables())) === false);
  await cursorAt(p, 'Line 24 of plain running text, long enough to be a line of a paragraph.');
  await pasteData(p, { html: EXCEL, text: EXCEL_TEXT });
  await waitUntil('pasted as text', async () => /Sample\s+Mass\s+\(g\)\s+Yield/.test(await text(p)), 10_000);
  assert.ok(!(await text(p)).includes('\\begin{table}'));
  await p.keyboard.press('Meta+z');
  await waitUntil('undone', async () => (await text(p)) === before);
  await fakeClipboard({ text: 'Town,Population\nAshford,"12,400"\nBexley,9800\n' });
  await cursorAt(p, 'Line 24 of plain running text, long enough to be a line of a paragraph.');
  await a.clickMenu('cmd:edit.paste-table');
  await waitUntil('the CSV table', async () => /\n {4}Ashford & 12,400 +\\\\\n/.test(await text(p)), 10_000);
  assert.ok((await text(p)).includes('\\begin{tabular}{lr}'));
  await p.getByTestId('editor-text').focus();
  await p.keyboard.press('Meta+z');
  await waitUntil('undone', async () => (await text(p)) === before);
  await p.evaluate(() => (window as unknown as { texforge: { settings: { set(x: unknown): Promise<unknown> } } }).texforge.settings.set({ editor: { pasteTables: true } }));
  await waitUntil('the setting back', async () => (await as(p, (s) => s.pasteTables())) === true);

  // Paste and Match Style (its key): the spreadsheet's cells as text, even with the setting on
  await fakeClipboard({ html: EXCEL, text: EXCEL_TEXT });
  await cursorAt(p, 'Line 26 of plain running text, long enough to be a line of a paragraph.');
  await p.keyboard.press('Alt+Shift+Meta+v');
  await waitUntil('pasted as text', async () => /Sample\s+Mass\s+\(g\)\s+Yield/.test(await text(p)), 10_000);
  assert.ok(!(await text(p)).includes('\\begin{table}'));
  await p.keyboard.press('Meta+z');
  await waitUntil('undone', async () => (await text(p)) === before);
  await fakeClipboard(undefined);
});

test('Ctrl-L and typewriter mode, by the cursor’s place in the pane', async () => {
  const p = a.page;
  const place = (): Promise<number> => as(p, (s) => s.cursorPlace());
  // Ctrl-L: a line near the bottom goes to the middle
  await ed(p, (e) => e.select(e.pos(1)));
  await cursorAt(p, 'Line 40 of plain running text');
  await sleep(100);
  const pl0 = await place();
  await p.keyboard.press('Control+l');
  await sleep(200);
  const pl1 = await place();
  assert.ok(Math.abs(pl1 - 0.5) < 0.06, `Ctrl-L centres the cursor's line (${pl0.toFixed(2)} → ${pl1.toFixed(2)})`);
  // CodeMirror's select line is gone from Ctrl-L: the cursor stayed, nothing is selected (a key
  // typed now replaces nothing)
  const lenBefore = (await text(p)).length;
  await p.keyboard.type('Z');
  assert.equal((await text(p)).length, lenBefore + 1);
  assert.ok((await text(p)).includes('Line 40 of plain running textZ, long enough'));
  await p.keyboard.press('Backspace');

  // typewriter mode: on from the View menu (a setting, kept)
  await a.clickMenu('cmd:view.typewriter');
  await waitUntil('typewriter on', () => as(p, (s) => s.typewriter()));
  const kept = async (): Promise<boolean | undefined> => (JSON.parse(await readFile(path.join(userData, 'settings.json'), 'utf8')) as { editor: { typewriter?: boolean } }).editor.typewriter;
  await waitUntil('typewriter kept in settings.json', async () => (await kept()) === true);
  await cursorAt(p, 'Line 70 of plain running text');
  const places: number[] = [];
  for (let i = 0; i < 6; i++) {
    await p.keyboard.type(' some more words that make the line long enough to be refilled by hard wrap', { delay: 2 });
    await p.keyboard.press('Enter');
    await sleep(80);
    places.push(await place());
  }
  for (const x of places) assert.ok(Math.abs(x - 0.5) < 0.08, `the cursor's line stays in the middle (${places.map((v) => v.toFixed(2)).join(' ')})`);
  // scrolling (a hidden window has no wheel: the scroller is moved as the wheel would) is left
  // alone until the next keystroke
  const top0 = await as(p, (s) => s.scrollTop());
  await p.getByTestId('editor-text').evaluate((el) => {
    const sc = el.closest('.cm-scroller')!;
    sc.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, bubbles: true }));
    sc.scrollTop -= 300;
  });
  await sleep(400);
  const top1 = await as(p, (s) => s.scrollTop());
  assert.ok(top1 < top0 - 100, `scrolled (${top0} → ${top1})`);
  await sleep(400);
  assert.equal(await as(p, (s) => s.scrollTop()), top1, 'nothing scrolled it back');
  await p.keyboard.type('x');
  await sleep(150);
  assert.ok(Math.abs((await place()) - 0.5) < 0.08, 'the next keystroke centres it again');
  await a.clickMenu('cmd:view.typewriter');
  await waitUntil('typewriter off', async () => !(await as(p, (s) => s.typewriter())));
});

test('Tidy Table on three real tables from corpus/', async () => {
  const p = a.page;
  for (const t of TABLES) {
    const pos = await cursorAt(p, t.needle);
    const beforeText = await text(p);
    await a.clickMenu('cmd:edit.tidy-table');
    await sleep(300);
    const said = await p.getByTestId('notices').textContent();
    await waitUntil(`${t.file} tidied (${said})`, async () => (await text(p)) !== beforeText, 10_000);
    const afterText = await text(p);
    assert.equal(afterText.replace(/[ \t]/g, ''), beforeText.replace(/[ \t]/g, ''), 'only blank space changed');
    // rows lined up: every row's first & in the same column
    const from = afterText.lastIndexOf(`\\begin{${t.env}}`, pos);
    const to = afterText.indexOf(`\\end{${t.env}}`, pos);
    const rows = afterText.slice(from, to).split('\n').filter((l) => l.includes('&'));
    assert.equal(new Set(rows.map((l) => l.indexOf('&'))).size, 1, rows.join('\n'));
    // one undo step
    await p.getByTestId('editor-text').focus();
    await p.keyboard.press('Meta+z');
    await waitUntil('undone', async () => (await text(p)) === beforeText);
    await a.clickMenu('cmd:edit.tidy-table');
    await waitUntil('tidied again', async () => (await text(p)) !== beforeText);
  }
});

test('timing: keystroke to frame with spelling and completion on; spelling off by its menu item', async () => {
  const p = a.page;
  // keydown → the frame after it: every handler of the keystroke (CodeMirror's update, the
  // spelling runner's, the completion source's synchronous part) has run when that frame starts
  await p.getByTestId('editor-text').evaluate((el) => {
    const w = window as unknown as { __k: number[] };
    w.__k = [];
    el.addEventListener('keydown', (e) => {
      const t0 = e.timeStamp;
      requestAnimationFrame(() => w.__k.push(performance.now() - t0));
    }, { capture: true });
  });
  const measure = async (keys: string): Promise<number[]> => {
    await p.evaluate(() => void ((window as unknown as { __k: number[] }).__k.length = 0));
    for (const k of keys) {
      await p.keyboard.type(k);
      await sleep(60);
    }
    await sleep(300);
    return p.evaluate(() => (window as unknown as { __k: number[] }).__k.slice());
  };
  const stats = (xs: number[]): string => {
    const s = [...xs].sort((x, y) => x - y);
    const q = (f: number): number => s[Math.min(s.length - 1, Math.floor(f * s.length))]!;
    return `median ${q(0.5).toFixed(1)} ms, p95 ${q(0.95).toFixed(1)} ms, worst ${s[s.length - 1]!.toFixed(1)} ms (${s.length} keys)`;
  };
  const words = ' and these are some ordinary words typed into a paragraph of text';
  await cursorAt(p, 'Line 90 of plain running text, long enough to be a line of a paragraph.');
  const prose = await measure(words);
  await cursorAt(p, 'Line 92 of plain running text, long enough to be a line of a paragraph.');
  await p.keyboard.type(' \\cite{');
  await waitUntil('the list', () => listOpen(p), 10_000);
  const cite = await measure('turing logic evolution');
  await p.keyboard.press('Escape');

  // Edit → Spelling → Check Spelling While Typing: off, remembered; the marks go
  assert.equal((await a.menuItem('cmd:spelling.toggle'))?.checked, true);
  await a.clickMenu('cmd:spelling.toggle');
  await waitUntil('spelling off', async () => !(await as(p, (s) => s.spellcheck())) && (await as(p, (s) => s.marked())).length === 0);
  await waitUntil('remembered', async () => (JSON.parse(await readFile(path.join(userData, 'settings.json'), 'utf8')) as { editor: { spellcheck?: boolean } }).editor.spellcheck === false);
  assert.equal((await a.menuItem('cmd:spelling.toggle'))?.checked, false);
  await cursorAt(p, 'Line 94 of plain running text, long enough to be a line of a paragraph.');
  const off = await measure(words);
  // and on again: the text in view is checked again (a misspelling typed while it was off)
  await p.keyboard.type(' recieve ');
  await a.clickMenu('cmd:spelling.toggle');
  await waitUntil('checked again', async () => (await as(p, (s) => s.marked())).some((m) => m.word === 'recieve'), 10_000);

  console.log(`[timing] keystroke to frame, spelling on, in prose: ${stats(prose)}`);
  console.log(`[timing] keystroke to frame, spelling off, in prose: ${stats(off)}`);
  console.log(`[timing] keystroke to frame, in \\cite{ searching the 10 MB .bib: ${stats(cite)}`);
  assert.ok(prose.length > 50 && cite.length > 15 && off.length > 50);
});

// ---------------------------------------------------------------- input stays where it was made

/**
 * The shape of the file the fault was found in (project.e2e.ts's: paragraphs apart, \end{document} last), longer
 * (19 KB): its top must lie outside the part CodeMirror draws in this window when its end is on screen.
 */
const FILLER = (n: number, topic: string): string =>
  Array.from({ length: n }, (_, k) =>
    `Paragraph ${k + 1} about ${topic}: the reasons for this are many and varied, and each of them deserves a sentence or two of its own before the argument moves on. ` +
    'A careful reader will notice that the claims made here are modest, that the evidence is mixed, and that nothing in the paragraph depends on the one before it.',
  ).join('\n\n');
const LONG = [
  '\\documentclass{article}', '\\begin{document}', '\\section{Introduction}', 'The zebra crossed the road before anyone else did.', 'Anchor line: cherries are dark.',
  FILLER(40, 'beginnings'),
  '\\begin{figure}[h]', '\\centering', '\\rule{2cm}{1cm}', '\\caption{A zebra in a caption}', '\\end{figure}', 'Some text with a note.\\footnote{The zebra in the footnote.}', '',
  '\\input{chap1}', '\\section{Methods}', 'alpha beta gamma delta epsilon are the five methods.',
  FILLER(12, 'methods'),
  '\\input{chap2}', '\\end{document}', '',
].join('\n');

/** `actual` equals `expected`; if not, says where they first differ (the texts are long). */
function assertSame(actual: string, expected: string, what: string): void {
  if (actual === expected) return;
  let i = 0;
  while (actual[i] === expected[i]) i++;
  const near = (t: string): string => JSON.stringify(t.slice(Math.max(0, i - 60), i + 60));
  assert.fail(`${what}: the texts differ at ${i} (lengths ${actual.length}, ${expected.length})\n  got  ${near(actual)}\n  want ${near(expected)}`);
}

const isBlank = (l: string): boolean => /^[ \t]*$/.test(l);
const blankLines = (t: string): number => t.split('\n').filter(isBlank).length;

/** [from, to) of the lines of `t` from the one holding `a` to the one holding `b`, widened to the blank lines (or the ends) around them. */
function paragraphAround(t: string, a: number, b: number): { from: number; to: number } {
  const lines = t.split('\n');
  const lineOf = (pos: number): number => t.slice(0, pos).split('\n').length - 1;
  let first = lineOf(a);
  let last = lineOf(b);
  while (first > 0 && !isBlank(lines[first - 1]!)) first--;
  while (last < lines.length - 1 && !isBlank(lines[last + 1]!)) last++;
  return { from: first === 0 ? 0 : lines.slice(0, first).join('\n').length + 1, to: lines.slice(0, last + 1).join('\n').length };
}

/** `after` is `before` with `text` put over [from, to), apart from the paragraph around it (hard wrap's to refill), and has the same blank lines. */
function assertInPlace(where: string, before: string, from: number, to: number, text: string, after: string): void {
  const u = before.slice(0, from) + text + before.slice(to);
  const r = paragraphAround(u, from, from + text.length);
  assertSame(after.slice(0, r.from), u.slice(0, r.from), `${where}: the text above`);
  assertSame(after.slice(after.length - (u.length - r.to)), u.slice(r.to), `${where}: the text below`);
  assert.equal(blankLines(after), blankLines(u), `${where}: no blank line came or went`);
}

test('input stays where it was made: lines inserted by the page in a long file (dictation, input methods), soft wrap, fill and sentence', async () => {
  const p = a.page;
  const el = p.getByTestId('editor-text');
  await writeFile(path.join(paper, 'long.tex'), LONG);
  await openFile('long.tex');
  const cdp = await p.context().newCDPSession(p);
  const setWrap = async (mode: string): Promise<void> => {
    await a.clickMenu(`wrap-${mode}`);
    await waitUntil(`wrap ${mode}`, async () => (await ed(p, (e) => e.wrap().mode)) === mode, 5000);
  };
  const sentFrom = (): Promise<number> => p.evaluate(() => (window as unknown as { __tf: { files: unknown[] } }).__tf.files.length);
  const sentSince = (n: number): Promise<Array<{ from: number; to: number; insert: string }>> =>
    p.evaluate((x) => (window as unknown as { __tf: { files: Array<{ changes: Array<{ file: string; edits: Array<{ from: number; to: number; insert: string }> }> }> } }).__tf.files
      .slice(x).flatMap((s) => s.changes).filter((c) => c.file === 'long.tex').flatMap((c) => c.edits), n);
  const settle = async (want: number): Promise<string> => {
    await waitUntil('the text settles', async () => (await text(p)).length === want, 3000).catch(() => undefined);
    await sleep(150);
    return text(p);
  };
  const undoTo = async (t: string): Promise<void> => {
    for (let i = 0; i < 6 && (await text(p)) !== t; i++) {
      await p.keyboard.press('Meta+z');
      await sleep(60);
    }
    assertSame(await text(p), t, 'undo gives the text back');
  };
  // the browser carries out no autocorrect or text replacement of its own in the editor
  assert.deepEqual(await el.evaluate((e) => [e.getAttribute('spellcheck'), e.getAttribute('autocorrect')]), ['false', 'off']);

  // the reported case, exactly: wrap off, the end of the file on screen, two \input lines inserted at \end{document}
  await setWrap('soft');
  const t0 = await text(p);
  const at = t0.lastIndexOf('\\end{document}');
  await el.focus();
  await p.keyboard.press('Meta+ArrowDown');
  await ed(p, (e, x: number) => e.select(x), at);
  await sleep(200);
  assert.equal(await el.evaluate((e) => e.firstElementChild?.className), 'cm-gap', 'the top of the file is not drawn: a gap stands for it');
  const lines = `\\input{${path.join(elsewhere, 'extra')}}\n\\input{linked/more}\n`;
  let n = await sentFrom();
  await p.keyboard.insertText(lines);
  assertSame(await settle(t0.length + lines.length), t0.slice(0, at) + lines + t0.slice(at), 'the lines inserted, nothing else');
  await waitUntil('sent to the session', async () => (await sentSince(n)).length > 0, 3000);
  assert.deepEqual(await sentSince(n), [{ from: at, to: at, insert: lines }], 'the session got the insertion alone');
  await undoTo(t0);

  // the same lines committed by an input method: a composition, which the page carries out whatever the editor does
  await ed(p, (e, x: number) => e.select(x), at);
  await sleep(100);
  n = await sentFrom();
  await cdp.send('Input.imeSetComposition', { text: '\\in', selectionStart: 3, selectionEnd: 3 });
  await sleep(40);
  await cdp.send('Input.imeSetComposition', { text: '\\input{x}', selectionStart: 9, selectionEnd: 9 });
  await sleep(40);
  await cdp.send('Input.insertText', { text: lines });
  assertSame(await settle(t0.length + lines.length), t0.slice(0, at) + lines + t0.slice(at), 'the composition’s lines, nothing else');
  await undoTo(t0);

  // dictation of several paragraphs at random places, with each wrap mode
  const DICTATED = 'First dictated paragraph, a sentence of it. And another one.\n\nSecond dictated paragraph.\n\nThird.';
  let seed = 5;
  const rand = (k: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % k;
  };
  for (const mode of ['soft', 'fill', 'sentence']) {
    await setWrap(mode);
    for (let i = 0; i < 6; i++) {
      const before = await text(p);
      const pos = rand(before.length + 1);
      if (i % 2 === 0) await p.keyboard.press('Meta+ArrowDown'); // the insertion above the drawn part's top, or below it
      await ed(p, (e, x: number) => e.select(x), pos);
      await sleep(80);
      await p.keyboard.insertText(DICTATED);
      const after = await settle(before.length + DICTATED.length);
      assertInPlace(`dictation at ${pos}, wrap ${mode}`, before, pos, pos, DICTATED, after);
      await undoTo(before);
    }
  }

  // an input method's composition in the middle of a paragraph hard wrap has filled, and a dead key
  await setWrap('fill');
  await cursorAt(p, 'Paragraph 4 about methods: the reasons');
  await a.clickMenu('rewrap-paragraph');
  await waitUntil('the paragraph filled', async () => (await text(p)).split('\n').some((l) => l.startsWith('Paragraph 4 about methods') && l.length <= 80), 3000);
  for (const [needle, steps, commit] of [
    ['the evidence is mixed', ['n', 'に', 'にほ', '日本'], '日本語'],
    ['claims made here', ['´'], 'é'],
  ] as Array<[string, string[], string]>) {
    const before = await text(p);
    const from = before.indexOf(needle, before.indexOf('Paragraph 4 about methods')) + 4;
    await ed(p, (e, x: number) => e.select(x), from);
    await sleep(80);
    for (const s of steps) {
      await cdp.send('Input.imeSetComposition', { text: s, selectionStart: s.length, selectionEnd: s.length });
      await sleep(40);
    }
    await cdp.send('Input.insertText', { text: commit });
    const after = await settle(before.length + commit.length);
    assertInPlace(`composition ${commit}`, before, from, from, commit, after);
    assertSame(after, before.slice(0, from) + commit + before.slice(from), 'composed text, not refilled while composing');
  }
  await cdp.detach();
});
