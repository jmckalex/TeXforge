/**
 * MetaPost, Metafont and PostScript files (docs/21) in the real app, headless, with made-up files:
 *
 *   MetaPost: opening the .mp file's tab draws its figures (SVG pages, captioned); an edit is
 *   drawn again within a moment; an error is listed at its line and marked in the editor while
 *   the last good drawing stays, marked stale, the status bar says so and the figure has the
 *   error's mark; `forever:` is stopped by the time limit and the
 *   window keeps answering (typing, the TeX document shown and back); the TeX document's preview
 *   comes back as it was left; the status bar names MetaPost, without a word count or a wrap
 *   mode; the Outline lists the figures; the file list's "main" mark stays on the TeX document
 *   throughout.
 *   PostScript: an EPS is drawn cropped to its bounding box; an edit draws it again; an error is
 *   listed at its line with the last drawing kept; a file write and `%pipe%` are refused (nothing
 *   written, nothing run); `{} loop` is stopped and the window keeps answering. A file with
 *   %%Page: comments: the Outline marks the page the cursor is in, judged in the file shown (not
 *   by the TeX document's cursor). A double click on a figure, a page or a character goes to its
 *   source (beginfig, %%Page:, beginchar), as ⌘-click does.
 *   Metafont: a font's .mf file beside a TeX document: its tab shows a sample and each character
 *   (pixels, box, labelled points, captioned with its code); an edit is drawn again; an error is
 *   listed at its line with the last drawing kept; `forever:` is stopped; the TeX document comes
 *   back untouched.
 *   Metafont, a font whose characters are in a file it inputs: a character's page (⌘-click) opens
 *   that file at its beginchar, the Outline leads there too, the drawing stays the font's while
 *   that file's tab is shown, and the cursor in a character there shows its page; for TeX Live's
 *   cmr10, whose characters are in the installation's files, a page opens the installation's file
 *   read-only at the character.
 *   A folder with no .tex file opens with its MetaPost file drawn.
 *
 *   npm run e2e:graphics -w @texforge/app
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';

const MAIN = `\\documentclass{article}
\\begin{document}
\\section{Figures}
A paragraph about the figures.
\\end{document}
`;
const FIGS = `% two figures
beginfig(1);
  draw fullcircle scaled 2cm withcolor red;
endfig;
beginfig(2);
  draw (0,0)--(3cm,1cm);
  label("abc", (1cm, 0));
endfig;
end
`;
const EPS = `%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 120 80
newpath 10 10 moveto 110 70 lineto
0 0 1 setrgbcolor 2 setlinewidth stroke
showpage
`;

/** PostScript of two pages, each marked with a %%Page: comment (lines 4 and 7). */
const PAGES = `%!PS-Adobe-3.0
%%Pages: 2
%%EndComments
%%Page: 1 1
newpath 72 72 moveto 300 300 lineto stroke
showpage
%%Page: 2 2
newpath 100 100 moveto 400 100 lineto stroke
showpage
%%EOF
`;

const FONT = `% a made-up font of two characters
mode_setup;
font_size 10pt#;
em#:=10pt#; cap#:=7pt#;
define_pixels(em,cap);
beginchar("A",9pt#,cap#,0);
  "The letter A";
  pickup pencircle scaled .6pt;
  z1=(0,0); z2=(.5w,h); z3=(w,0);
  draw z1--z2--z3;
  labels(1,2,3);
endchar;
beginchar("b",6pt#,cap#,0);
  pickup pencircle scaled .8pt;
  draw (0,h)--(0,0); draw fullcircle xscaled w yscaled (.5h) shifted (.5w,.25h);
endchar;
end
`;

/** A font whose characters are in the file it inputs (their beginchar on lines 2 and 8 there). */
const GLYPHS = `% a made-up font whose characters are in another file
mode_setup;
font_size 10pt#;
em#:=10pt#; cap#:=7pt#;
define_pixels(em,cap);
input glyphchars
end
`;
const GLYPHCHARS = `% its two characters
beginchar("A",9pt#,cap#,0);
  "The letter A";
  pickup pencircle scaled .6pt;
  draw (0,0)--(.5em,cap)--(em,0);
endchar;

beginchar("b",6pt#,cap#,0);
  pickup pencircle scaled .8pt;
  draw (0,h)--(0,0); draw fullcircle xscaled w yscaled (.5h) shifted (.5w,.25h);
endchar;
`;

/** MetaPost's SVG colours: `stroke:rgb(100.000000%,0.000000%,0.000000%)`. */
const RED = /stroke:rgb\(100\.0+%,0\.0+%,0\.0+%\)/;
const BLUE = /stroke:rgb\(0\.0+%,0\.0+%,100\.0+%\)/;

let tmp = '';
let proj = '';
let a: App;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

const phase = (): Promise<string | null> => a.page.getByTestId('status-phase').getAttribute('data-phase');
const engine = (): Promise<string | null> => a.page.getByTestId('status-engine').getAttribute('data-engine');
const pages = () => a.page.locator('[data-testid="viewer-page"]');
const pageState = (i: number) => a.page.locator(`[data-testid="viewer-page"][data-index="${i}"]`).getAttribute('data-state');
/** The SVG of the newest figure page `i` the window was sent (the harness's recorder keeps it), or ''. */
const svgOf = (i: number): Promise<string> =>
  a.page.evaluate((k) => {
    const log = (window as unknown as { __tf: { log: Array<{ dir: string; type: string; m: { index?: number; svg?: string } }> } }).__tf.log;
    for (let j = log.length - 1; j >= 0; j--) {
      const e = log[j]!;
      if (e.type === 'page' && e.m.index === k && e.m.svg !== undefined) return e.m.svg;
    }
    return '';
  }, i);
/** What figure page `i` shows: its image's address (a new one for new content). */
const shownOf = (i: number): Promise<string> => a.page.locator(`[data-testid="viewer-page"][data-index="${i}"] img.tfv-svg`).getAttribute('src').then((s) => s ?? '');
/** The newest content version among a PDF page's drawn layers. */
const layerVersion = (i: number): Promise<number> =>
  a.page.evaluate((k) => Math.max(-1, ...[...document.querySelectorAll<HTMLElement>(`[data-testid="viewer-page"][data-index="${k}"] .tfv-layers canvas`)].map((c) => Number(c.dataset.version ?? -1))), i);
const logLength = (): Promise<number> => a.page.evaluate(() => (window as unknown as { __tf: { log: unknown[] } }).__tf.log.length);
/** The types of the messages the window was sent since `from` (pages sent as markers of pages it has are left out). */
const logTypes = (from: number): Promise<string[]> =>
  a.page.evaluate((f) => (window as unknown as { __tf: { log: Array<{ type: string; m: { same?: boolean } }> } }).__tf.log.slice(f).filter((e) => !e.m?.same).map((e) => e.type), from);
const problems = () => a.page.getByTestId('problem').evaluateAll((es) => es.map((e) => ({ file: (e as HTMLElement).dataset.file, line: (e as HTMLElement).dataset.line, text: e.textContent ?? '' })));
const lintMarks = (): Promise<number> => a.page.locator('.cm-lintRange-error').count();
/** The files the file list marks "main". */
const marked = (): Promise<string[]> =>
  a.page.locator('[data-testid="file-entry"]').evaluateAll((es) => es.filter((e) => [...e.querySelectorAll('.badge')].some((b) => b.textContent === 'main')).map((e) => (e as HTMLElement).dataset.path ?? ''));

async function show(rel: string): Promise<void> {
  const entry = a.page.locator(`[data-testid="file-entry"][data-path="${rel}"]`);
  if (!(await entry.isVisible())) await a.clickMenu('show-files');
  await entry.click();
  await waitUntil(`${rel} in the editor`, async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === rel, 30_000);
}

async function setText(s: string): Promise<void> {
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.press('Meta+a');
  await a.page.keyboard.insertText(s);
  await waitUntil('the text', async () => (await probe(a.page, (ed) => ed.text())) === s);
}

/** The window answers: a keystroke reaches the editor and its text within a second. */
async function responsive(): Promise<void> {
  const before = await probe(a.page, (ed) => ed.text());
  const t0 = Date.now();
  await probe(a.page, (ed, at: number) => ed.select(at, at), before.length);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.insertText('%');
  await waitUntil('the keystroke', async () => (await probe(a.page, (ed) => ed.text())) === `${before}%`, 2000);
  assert.ok(Date.now() - t0 < 2000, 'a keystroke within a second or two');
  await a.page.keyboard.press('Backspace');
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-graphics-')));
  proj = path.join(tmp, 'proj');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'figs.mp'), FIGS);
  await writeFile(path.join(proj, 'art.eps'), EPS);
  await writeFile(path.join(proj, 'pages.ps'), PAGES);
  await writeFile(path.join(proj, 'font.mf'), FONT);
  await writeFile(path.join(proj, 'glyphs.mf'), GLYPHS);
  await writeFile(path.join(proj, 'glyphchars.mf'), GLYPHCHARS);
  await writeFile(path.join(proj, 'cm.mf'), '% Computer Modern Roman, from the TeX installation\ninput cmr10\n');
  a = await App.launch({ userData: path.join(tmp, 'user-data'), warmFormats: true, settings: { editor: { autosave: 'off' }, ui: { theme: 'light' } } });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
  await waitUntil('the document typeset', async () => (await phase()) === 'settled' && (await pages().count()) === 1, 180_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('MetaPost: drawn, drawn again, errors at their line with the last drawing kept, an endless loop stopped', async () => {
  await show('figs.mp');
  await waitUntil('two figures', async () => (await phase()) === 'settled' && (await pages().count()) === 2, 60_000);
  assert.equal(await engine(), 'metapost', 'the status bar names MetaPost');
  assert.deepEqual(await marked(), ['main.tex'], 'the TeX document keeps the "main" mark');
  // neither a word count nor a wrap mode: MetaPost is not prose, and is never wrapped
  const words = a.page.getByTestId('status-wordcount');
  const wrap = a.page.getByTestId('status-wrap');
  await waitUntil('no word count or wrap mode', async () => (await words.isHidden()) && (await wrap.isHidden()), 5000);
  assert.match(await svgOf(0), />Figure 1</);
  assert.match(await svgOf(0), RED);
  assert.match(await svgOf(1), />Figure 2</);
  // the Outline lists the figures
  await a.clickMenu('show-outline');
  await waitUntil('the figures in the Outline', async () => /^Figure 1\b.*\|Figure 2\b/.test((await a.page.getByTestId('outline-entry').allInnerTexts()).join('|')), 10_000);
  await a.clickMenu('show-files');

  // an edit: drawn again within a moment
  const t0 = Date.now();
  await setText(FIGS.replace('withcolor red', 'withcolor blue'));
  await waitUntil('drawn blue', async () => BLUE.test(await svgOf(0)), 5000);
  const redraw = Date.now() - t0;
  assert.ok(redraw < 3000, `the edit drawn in ${redraw} ms`);
  console.log(`MetaPost: an edit on screen in ${redraw} ms`);

  // an error: listed at its line, marked in the editor; the last drawing stays, stale
  const good = await shownOf(0);
  assert.notEqual(good, '', 'the figure is shown');
  await setText(FIGS.replace('withcolor red;', 'withcolor blue; foo bar;'));
  await waitUntil('the error listed', async () => (await problems()).some((p) => p.file === 'figs.mp' && p.line === '3'), 10_000);
  await waitUntil('marked in the editor', async () => (await lintMarks()) > 0, 5000);
  assert.equal(await pages().count(), 2, 'the figures stay');
  assert.equal(await shownOf(0), good, 'the last good drawing stays');
  await waitUntil('marked stale', async () => (await pageState(0)) === 'stale', 5000);
  // as a TeX run stopped by an error: the status bar says so, and the figure with the error has its mark
  await waitUntil('the status says so', async () => (await phase()) === 'failed' && (await a.page.getByTestId('status-phase').innerText()) === 'Stopped: Isolated expression', 5000);
  await waitUntil('the figure marked with the error', async () => (await a.page.locator('[data-testid="viewer-page"][data-index="0"] .tfv-badge').count()) === 1, 5000);
  assert.equal(await a.page.locator('[data-testid="viewer-page"][data-index="1"] .tfv-badge').count(), 0, 'only the figure with the error');

  // an endless loop: stopped at the time limit, the window answering meanwhile
  const t1 = Date.now();
  await setText('beginfig(1); forever: endfor; endfig; end\n');
  await responsive();
  await waitUntil('the loop stopped', async () => (await problems()).some((p) => /stopped after/.test(p.text)), 15_000);
  const stopped = Date.now() - t1;
  assert.ok(stopped < 9000, `stopped in ${stopped} ms`);
  assert.equal(await pages().count(), 2, 'the last drawing stays');
  await responsive();

  // fixed: drawn again
  await setText(FIGS);
  await waitUntil('drawn again', async () => (await problems()).filter((p) => p.file === 'figs.mp').length === 0 && RED.test(await svgOf(0)), 10_000);

  // a double click on a figure goes to its beginfig, as ⌘-click does
  await probe(a.page, (ed) => ed.select(0));
  await a.page.locator('[data-testid="viewer-page"][data-index="1"]').dblclick();
  await waitUntil('figure 2 at its beginfig', async () => (await probe(a.page, (ed) => ed.line())) === 5, 5000);

  // the TeX document comes back as it was left, at once: its session typesets nothing again
  const mark = await logLength();
  await show('main.tex');
  await waitUntil('the document shown', async () => (await engine()) !== 'metapost' && (await pages().count()) === 1 && (await layerVersion(0)) >= 0, 10_000);
  await new Promise((r) => setTimeout(r, 1500));
  const after = await logTypes(mark);
  assert.equal(after.filter((t) => t === 'page').length, 0, `no page typeset again (${after.join(' ')})`);
  assert.equal(await phase(), 'settled');
  assert.deepEqual(await marked(), ['main.tex'], 'the "main" mark where it was');
  await waitUntil('the word count and wrap mode back', async () => /\bwords?$/.test(await words.innerText()) && (await wrap.isVisible()), 5000);
});

test('PostScript: an EPS drawn cropped, an edit, an error at its line, writes and pipes refused, an endless loop stopped', async () => {
  await show('art.eps');
  await waitUntil('the EPS drawn', async () => (await phase()) === 'settled' && (await pages().count()) === 1 && (await layerVersion(0)) >= 0, 60_000);
  assert.equal(await engine(), 'postscript', 'the status bar names Ghostscript');
  assert.deepEqual(await marked(), ['main.tex'], 'the TeX document keeps the "main" mark');
  const box = await a.page.locator('[data-testid="viewer-page"][data-index="0"]').boundingBox();
  assert.ok(box && Math.abs(box.width / box.height - 120 / 80) < 0.02, `cropped to its bounding box (${box?.width}×${box?.height})`);

  const v0 = await layerVersion(0);
  const t0 = Date.now();
  await setText(EPS.replace('110 70 lineto', '110 70 lineto 10 70 lineto'));
  await waitUntil('drawn again', async () => (await layerVersion(0)) > v0, 5000);
  console.log(`PostScript: an edit on screen in ${Date.now() - t0} ms`);

  // an error: at its line; the last drawing stays
  await setText(EPS.replace('newpath', 'newpath\nfoo'));
  await waitUntil('the error listed', async () => (await problems()).some((p) => p.file === 'art.eps' && p.line === '4' && /undefined in foo/.test(p.text)), 10_000);
  assert.equal(await pages().count(), 1, 'the page stays');
  await waitUntil('marked stale', async () => (await pageState(0)) === 'stale', 5000);

  // a file write and a pipe: refused, nothing written, nothing run
  const written = path.join(tmp, 'written-by-ps.txt');
  const piped = path.join(tmp, 'piped-by-ps.txt');
  await setText(`%!PS\n(${written}) (w) file (x) writestring\nshowpage\n`);
  await waitUntil('the write refused', async () => (await problems()).some((p) => /invalidfileaccess/.test(p.text)), 10_000);
  await setText(`%!PS\n(%pipe%touch ${piped}) (r) file\nshowpage\n`);
  await waitUntil('the pipe refused', async () => (await problems()).some((p) => /invalidfileaccess/.test(p.text) && p.line === '2'), 10_000);
  assert.equal(existsSync(written), false, 'nothing written');
  assert.equal(existsSync(piped), false, 'nothing run');

  // an endless loop: stopped at the time limit, the window answering meanwhile
  const t1 = Date.now();
  await setText('%!PS\n{} loop\n');
  await responsive();
  await waitUntil('the loop stopped', async () => (await problems()).some((p) => /stopped after/.test(p.text)), 25_000);
  const stopped = Date.now() - t1;
  assert.ok(stopped < 20_000, `stopped in ${stopped} ms`);
  await responsive();
  await setText(EPS);
  await waitUntil('drawn again', async () => (await problems()).filter((p) => p.file === 'art.eps').length === 0, 10_000).catch(async (e: Error) => {
    throw new Error(`${e.message}: ${JSON.stringify(await problems())} ${await phase()}`);
  });
  await show('main.tex');
  await waitUntil('the document shown', async () => (await engine()) === 'pdflatex' && (await pages().count()) === 1, 10_000);
});

test('PostScript with %%Page: comments: the Outline marks the page the cursor is in, in the file shown; a double click on a page goes to its comment', async () => {
  // the TeX document's cursor low in its file, told to the window (after the editor's pause), then the PostScript file's tab
  await probe(a.page, (ed) => ed.select(ed.pos(4, 1)));
  await new Promise((r) => setTimeout(r, 600));
  await show('pages.ps');
  await waitUntil('two pages', async () => (await phase()) === 'settled' && (await pages().count()) === 2, 60_000);
  await a.clickMenu('show-outline');
  await waitUntil('the pages in the Outline', async () => (await a.page.getByTestId('outline-entry').allInnerTexts()).length === 2, 10_000);
  const current = (): Promise<string[]> => a.page.locator('[data-testid="outline-entry"][aria-current="true"]').allInnerTexts();
  // the cursor at the top of the file, before its first page
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(await current(), [], 'no page current with the cursor above the first %%Page:');
  await probe(a.page, (ed) => ed.select(ed.pos(8, 1)));
  await waitUntil('page 2 current', async () => /^Page 2\b/.test((await current()).join('|')), 5000);
  await probe(a.page, (ed) => ed.select(ed.pos(5, 1)));
  await waitUntil('page 1 current', async () => /^Page 1\b/.test((await current()).join('|')), 5000);
  // a double click on a page goes to its %%Page: comment, as ⌘-click does; no text stays selected
  await a.page.locator('[data-testid="viewer-page"][data-index="1"]').dblclick();
  await waitUntil('page 2 at its %%Page: line', async () => (await probe(a.page, (ed) => ed.line())) === 7, 5000);
  assert.equal(await a.page.evaluate(() => window.getSelection()?.toString() ?? ''), '', 'no word selected on the page');
  await a.clickMenu('show-files');
  await show('main.tex');
  await waitUntil('the document shown', async () => (await engine()) === 'pdflatex' && (await pages().count()) === 1, 10_000);
});

test('Metafont: a sample and each character drawn, an edit, an error at its line, an endless loop stopped, the TeX document untouched', async () => {
  await show('font.mf');
  await waitUntil('a sample and two characters', async () => (await phase()) === 'settled' && (await pages().count()) === 3, 60_000);
  assert.equal(await engine(), 'metafont', 'the status bar names Metafont');
  assert.deepEqual(await marked(), ['main.tex'], 'the TeX document keeps the "main" mark');
  assert.match(await svgOf(0), />Sample</);
  assert.match(await svgOf(1), />“A”, code 65: The letter A</);
  assert.match(await svgOf(1), /fill="#[0-9a-f]{6}" d="M/, 'its pixels');
  assert.match(await svgOf(2), />“b”, code 98</);
  await a.clickMenu('show-outline');
  await waitUntil('the characters in the Outline', async () => /^“A”, code 65: The letter A\b.*\|“b”, code 98\b/.test((await a.page.getByTestId('outline-entry').allInnerTexts()).join('|')), 10_000);
  await a.clickMenu('show-files');

  const t0 = Date.now();
  await setText(FONT.replace('beginchar("b"', 'beginchar("c"'));
  await waitUntil('drawn again', async () => />“c”, code 99</.test(await svgOf(2)), 5000);
  const redraw = Date.now() - t0;
  assert.ok(redraw < 3000, `the edit drawn in ${redraw} ms`);
  console.log(`Metafont: an edit on screen in ${redraw} ms`);

  const good = await shownOf(1);
  await setText(FONT.replace('draw z1--z2--z3;', 'draw z1--z2--z9;'));
  await waitUntil('the error listed', async () => (await problems()).some((p) => p.file === 'font.mf' && p.line === '10' && /Undefined x coordinate/.test(p.text)), 10_000);
  await waitUntil('marked in the editor', async () => (await lintMarks()) > 0, 5000);
  assert.equal(await pages().count(), 3, 'the characters stay');
  assert.equal(await shownOf(1), good, 'the last good drawing stays');
  await waitUntil('marked stale', async () => (await pageState(1)) === 'stale', 5000);

  const t1 = Date.now();
  await setText('forever: endfor end\n');
  await responsive();
  await waitUntil('the loop stopped', async () => (await problems()).some((p) => /Metafont was stopped after/.test(p.text)), 20_000);
  const stopped = Date.now() - t1;
  assert.ok(stopped < 16_000, `stopped in ${stopped} ms`);
  assert.equal(await pages().count(), 3, 'the last drawing stays');
  await responsive();

  await setText(FONT);
  await waitUntil('drawn again', async () => (await problems()).filter((p) => p.file === 'font.mf').length === 0 && />“b”, code 98</.test(await svgOf(2)), 10_000);
  // a double click on a character goes to its beginchar
  await probe(a.page, (ed) => ed.select(0));
  await a.page.locator('[data-testid="viewer-page"][data-index="2"]').dblclick();
  await waitUntil('“b” at its beginchar', async () => (await probe(a.page, (ed) => ed.line())) === 13, 5000);

  // the TeX document comes back as it was left: the font beside it did not disturb it
  const mark = await logLength();
  await show('main.tex');
  await waitUntil('the document shown', async () => (await engine()) === 'pdflatex' && (await pages().count()) === 1 && (await layerVersion(0)) >= 0, 10_000);
  await new Promise((r) => setTimeout(r, 1500));
  const after = await logTypes(mark);
  assert.equal(after.filter((t) => t === 'page').length, 0, `no page typeset again (${after.join(' ')})`);
  assert.deepEqual(await marked(), ['main.tex'], 'the "main" mark where it was');
});

test('Metafont: a font whose characters are in a file it inputs: a page and the Outline lead there, the drawing stays, the cursor there shows its page', async () => {
  await show('glyphs.mf');
  await waitUntil('a sample and two characters', async () => (await phase()) === 'settled' && (await pages().count()) === 3 && />“b”, code 98</.test(await svgOf(2)), 60_000);
  assert.deepEqual(await problems(), [], 'no problem');
  await a.clickMenu('show-outline');
  const targets = () => a.page.locator('[data-testid="outline-entry"] button').evaluateAll((es) => es.map((e) => (e as HTMLElement).title));
  await waitUntil('the Outline at the characters in glyphchars.mf', async () => (await targets()).join(' ') === 'glyphchars.mf:2 glyphchars.mf:8', 10_000);

  const mark = await logLength();
  const at = async (file: string, line: number) => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === file && (await probe(a.page, (ed) => ed.line())) === line;
  await a.page.locator('[data-testid="viewer-page"][data-index="1"]').click({ modifiers: ['Meta'] });
  await waitUntil('“A” in glyphchars.mf at its beginchar', () => at('glyphchars.mf', 2), 10_000);
  await a.page.locator('[data-testid="viewer-page"][data-index="2"]').click({ modifiers: ['Meta'] });
  await waitUntil('“b” at its beginchar', () => at('glyphchars.mf', 8), 10_000);
  // glyphchars.mf's tab shows the font it is a part of: no drawing of its own
  await new Promise((r) => setTimeout(r, 1500));
  const opened = (await a.log(mark)).filter((e) => e.dir === 'out' && e.type === 'open');
  assert.equal(opened.length, 0, `no session opened (${JSON.stringify(opened.map((e) => (e.m as { main?: string }).main))})`);
  assert.equal(await pages().count(), 3, 'the font still drawn');
  assert.equal(await engine(), 'metafont');
  await a.clickMenu('show-files');
  assert.deepEqual(await marked(), ['main.tex'], 'the TeX document keeps the "main" mark');

  // the cursor in “A”'s character, in glyphchars.mf: Show Cursor in Preview finds its page
  await probe(a.page, (ed) => ed.select(ed.pos(4, 3)));
  const m2 = await logLength();
  await a.clickMenu('forward-search');
  await waitUntil('page 1 for the cursor', async () => (await a.log(m2)).some((e) => e.dir === 'in' && e.type === 'forward' && (e.m as { hits?: Array<{ page: number }> }).hits?.[0]?.page === 1), 10_000);

  // the Outline's entry for “A” leads to the same place
  await probe(a.page, (ed) => ed.select(0));
  await a.clickMenu('show-outline');
  await a.page.locator('[data-testid="outline-entry"][data-index="0"] button').click();
  await waitUntil('“A” from the Outline', () => at('glyphchars.mf', 2), 10_000);
  await a.clickMenu('show-files');

  // TeX Live's cmr10, whose characters are in the installation's romanu.mf …: a page opens that
  // file read-only at the character's beginchar (docs/11 §5h)
  await show('cm.mf');
  // (the preview makes only the pages near the view: the last of 129 was sent)
  await waitUntil('cmr10 drawn', async () => (await phase()) === 'settled' && (await svgOf(128)) !== '', 60_000);
  await a.page.locator('[data-testid="viewer-page"][data-index="1"]').click({ modifiers: ['Meta'] });
  await waitUntil('romanu.mf open, read-only', async () => /: fonts\/source\/public\/cm\/romanu\.mf$/.test((await probe(a.page, (ed) => ed.readOnly()?.shown ?? '').catch(() => '')) ?? ''), 10_000);
  const line = await probe(a.page, (ed) => ed.line());
  assert.match((await probe(a.page, (ed) => ed.text())).split('\n')[line - 1] ?? '', /beginchar/, 'at a beginchar');
  assert.equal(await probe(a.page, (ed) => ed.file()), null, 'no project file active');

  await show('main.tex');
  await waitUntil('the document shown', async () => (await engine()) === 'pdflatex' && (await pages().count()) === 1, 10_000);
});

test('a folder with no .tex file opens with its MetaPost file drawn', async () => {
  const figs = path.join(tmp, 'figures-only');
  await mkdir(figs, { recursive: true });
  await writeFile(path.join(figs, 'figures-only.mp'), FIGS);
  await a.path('open-folder', figs);
  await a.clickMenu('open-folder');
  // a new window for the folder, or this one
  await waitUntil('a window for the folder', async () => a.app.windows().some((w) => w.url().endsWith('index.html') && w !== a.page) || (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'figures-only.mp', 30_000);
  const w = a.app.windows().find((x) => x !== a.page && x.url().endsWith('index.html'));
  if (w) a.page = w;
  await waitUntil('the .mp file in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'figures-only.mp', 30_000);
  await waitUntil('its figures drawn', async () => (await phase()) === 'settled' && (await pages().count()) === 2, 60_000);
  assert.equal(await a.page.locator('[data-testid="notice"][data-id="no-main"]').count(), 0, 'no "no document" notice');
  if (!(await a.page.locator('[data-testid="file-entry"]').first().isVisible())) await a.clickMenu('show-files');
  await waitUntil('the file list', async () => (await a.page.locator('[data-testid="file-entry"]').count()) > 0, 10_000);
  assert.deepEqual(await marked(), [], 'no "main" mark: there is no TeX document');
});
