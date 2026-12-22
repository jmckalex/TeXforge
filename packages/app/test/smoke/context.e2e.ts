/**
 * A ConTeXt document in the real application (hidden window, scratch user data, no dialog: the
 * path seam answers). A made-up project with \starttext and no \documentclass:
 *
 *   open      the engine is ConTeXt (detected), the editor speaks ConTeXt, the first open
 *             prepares ConTeXt's cache and typesets; two pages, the Outline from the .tuc
 *   source    a modifier-click on the second page's text reveals its line in the editor
 *   error     an undefined command typed at a line: marked there in the editor and in Problems;
 *             taken out again: Problems clear
 *   live      with an engine that has the live mode (tf-lmtx.lua beside it): a word typed into the
 *             second page a key at a time, faster than a whole run's wait for the text to be still:
 *             the page comes again as PDF objects while the keys are still coming, and ends with
 *             the word
 *
 * Needs the ConTeXt of a TeX Live 2025 and engines/dist/tfluametatex.*; skipped without them.
 *
 *   npm run e2e:context -w @texforge/app
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, REPO, waitUntil, type Recorded } from './harness.ts';

const MAIN = [
  '% A made-up ConTeXt document for the test.',
  '\\setuppapersize[A5]',
  '\\starttext',
  '\\startsection[title={First}]',
  'Hello world, on the first page, with Alphaword in it.',
  '\\stopsection',
  '\\page',
  '\\startsection[title={Second}]',
  'More text, on the second page, with Betaword in it.',
  '\\stopsection',
  '\\stoptext',
  '',
].join('\n');

const ENGINES = process.env.TEXFORGE_ENGINE_DIR || path.join(REPO, 'engines', 'dist');
const ready = existsSync(path.join(ENGINES, 'tfluametatex.wasm')) && existsSync('/usr/local/texlive/2025/texmf-dist/tex/context/base/mkxl/cont-en.mkxl');
const live = ready && existsSync(path.join(ENGINES, 'tf-lmtx.lua'));

let tmp = '';
let a: App;

type ViewerEl = HTMLElement & { texforgeViewer: { controller: { goTo(i: number, x: number, y: number, smooth?: boolean): void; locate(index: number, text: string): Promise<number | null>; textOf(i: number): Promise<Array<{ text: string }> | null> } } };
const compose = (body: string): ((...a: unknown[]) => unknown) => new Function('el', 'x', body) as (...a: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const viewer = <T>(p: Page, fn: (v: ViewerEl['texforgeViewer'], arg: never) => T | Promise<T>, arg?: unknown): Promise<T> =>
  p.locator('body').evaluate(compose(`return (${fn.toString()})([...document.querySelectorAll('*')].find((e) => e.texforgeViewer).texforgeViewer, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const logOf = (p: Page): Promise<Recorded[]> => p.evaluate(() => (window as unknown as { __tf: { log: Recorded[] } }).__tf.log.slice());
const attr = (p: Page, testId: string, name: string): Promise<string | null> => p.getByTestId(testId).first().getAttribute(name);
const epochNow = async (p: Page): Promise<number> => Number(await attr(p, 'status-phase', 'data-epoch'));
const lineOf = (s: string, needle: string): number => s.split('\n').findIndex((l) => l.includes(needle)) + 1;

async function settled(p: Page, what: string, afterEpoch = -1, timeout = 60_000): Promise<void> {
  await waitUntil(`${what}: settled`, async () => (await attr(p, 'status-phase', 'data-phase')) === 'settled' && (await epochNow(p)) > afterEpoch, timeout);
}

before(async () => {
  if (!ready) return;
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-context-')));
  await mkdir(path.join(tmp, 'doc'));
  await writeFile(path.join(tmp, 'doc', 'main.tex'), MAIN);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } } });
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('open: ConTeXt detected, its cache prepared, two pages and the Outline', { skip: !ready && 'no ConTeXt or no tfluametatex' }, async () => {
  await a.path('open-folder', path.join(tmp, 'doc'));
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file())) === 'main.tex', 60_000);
  await settled(a.page, 'first open', -1, 240_000);
  assert.equal(await attr(a.page, 'status-engine', 'data-engine'), 'context');
  const statuses = (await logOf(a.page)).filter((r) => r.dir === 'in' && r.type === 'status').map((r) => r.m as { phase: string; detail?: string; total?: number });
  console.log(`  statuses: ${statuses.map((s) => s.phase + (s.detail ? ` (${s.detail})` : '')).join(' / ')}`);
  assert.equal(statuses.at(-1)?.total, 2);
  assert.ok(!statuses.some((s) => s.phase === 'failed'));
  const second = await viewer(a.page, (v) => v.controller.textOf(1));
  assert.match((second ?? []).map((l) => l.text).join(' '), /Betaword/);
  // the editor's ConTeXt mode: \startsection is a keyword (context.ts), not an ordinary command
  const kw = await a.page.locator('.cm-content .cm-line').nth(3).evaluate((el) => [...el.querySelectorAll('span')].map((s) => `${s.textContent}:${getComputedStyle(s).color}`));
  console.log(`  line 4 tokens: ${kw.join(' ')}`);
  await a.clickMenu('show-outline');
  await waitUntil('outline entries', async () => (await a.page.getByTestId('outline-entry').count()) === 2, 30_000);
  const outline = await a.page.getByTestId('outline-entry').allInnerTexts();
  assert.deepEqual(outline.map((t) => t.trim().replace(/\s+/g, ' ')), ['First p. 1', 'Second p. 2']);
});

test('click to source: a modifier-click on page 2 reveals its line', { skip: !ready && 'no ConTeXt or no tfluametatex' }, async () => {
  await viewer(a.page, (v) => v.controller.goTo(1, 0, 0, false));
  const id = await viewer(a.page, (v) => v.controller.locate(1, 'Betaword'));
  assert.ok(id !== null, 'Betaword found on page 2');
  await waitUntil('revealed', async () => (await probe(a.page, (ed) => ed.line())) === lineOf(MAIN, 'Betaword'), 15_000);
});

test('an error at its line, in the editor and in Problems; gone when taken out', { skip: !ready && 'no ConTeXt or no tfluametatex' }, async () => {
  const e0 = await epochNow(a.page);
  const at = lineOf(MAIN, 'Betaword');
  await a.page.getByTestId('editor-text').focus();
  // in the middle of the line (at the start of a paragraph LMTX says "Control sequence expected" instead)
  const column = MAIN.split('\n')[at - 1]!.indexOf('text') + 1;
  await probe(a.page, (ed, [l, c]: [number, number]) => ed.select(ed.pos(l, c)), [at, column]);
  await a.page.keyboard.type('\\undefinedthing ');
  await settled(a.page, 'error typed', e0, 60_000);
  await waitUntil('the error marked in the editor', async () => (await probe(a.page, (ed) => ed.marked())).some((m) => m.line === at && m.severity === 'error'), 30_000);
  await a.clickMenu('show-problems');
  // the run of the whole text (a run of a text typed halfway may have settled first)
  await waitUntil('the error in Problems', async () => /Undefined control sequence/.test((await a.page.locator(`[data-testid="problem"].error[data-line="${at}"]`).allInnerTexts()).join(' ')), 30_000);
  console.log(`  problem: ${await a.page.locator(`[data-testid="problem"].error[data-line="${at}"]`).first().innerText()}`);

  const e1 = await epochNow(a.page);
  await probe(a.page, (ed, t: string) => {
    const i = ed.text().indexOf(t);
    ed.select(i, i + t.length);
  }, '\\undefinedthing ');
  await a.page.keyboard.press('Backspace');
  assert.equal(await probe(a.page, (ed) => ed.text()), MAIN);
  await settled(a.page, 'error removed', e1, 60_000);
  await waitUntil('Problems clear', async () => (await a.page.locator('[data-testid="problem"].error').count()) === 0, 30_000);
});

test('live: page 2 comes again as the word is typed, before the text is still', { skip: !live && 'no ConTeXt, or a tfluametatex without the live mode' }, async () => {
  const e0 = await epochNow(a.page);
  const at = lineOf(MAIN, 'Betaword');
  await a.page.getByTestId('editor-text').focus();
  const column = MAIN.split('\n')[at - 1]!.indexOf('in it') + 1;
  await probe(a.page, (ed, [l, c]: [number, number]) => ed.select(ed.pos(l, c)), [at, column]);
  const from = (await logOf(a.page)).length;
  const t0 = Date.now();
  // a key every 150 ms: a whole run waits for 300 ms of stillness (CONTEXT_QUIET_MS) and would not start
  await a.page.keyboard.type('Gammaword ', { delay: 150 });
  const typed = (await logOf(a.page)).slice(from);
  const ms = Date.now() - t0;
  await settled(a.page, 'word typed', e0, 60_000);
  // (the recorder's summary: `kind` is the output's; a page the window holds already comes as a marker, `same`)
  const pages = typed.filter((r) => r.dir === 'in' && r.type === 'page').map((r) => r.m as { index: number; kind?: string; same?: boolean });
  const kinds = [...new Set(pages.filter((p) => !p.same).map((p) => p.kind))];
  console.log(`  while typing (${ms} ms): ${pages.length} pages, ${pages.filter((p) => p.index === 1 && !p.same).length} of them page 2 made again; kinds ${kinds.join(', ')}`);
  assert.ok(pages.filter((p) => p.index === 1 && !p.same).length >= 3, 'page 2 sent again while the keys were coming');
  assert.deepEqual(kinds, ['pdf-objects']);
  // (the line breaks with a hyphen in the word: Gamma-word)
  await waitUntil('page 2 with the word', async () => /Gamma/.test(((await viewer(a.page, (v) => v.controller.textOf(1))) ?? []).map((l) => l.text).join(' ')), 30_000);
  const first = ((await viewer(a.page, (v) => v.controller.textOf(0))) ?? []).map((l) => l.text).join(' ');
  assert.match(first, /Alphaword/);
});
