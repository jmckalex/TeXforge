/**
 * EPS figures in a pdfLaTeX document, in the real app, headless, with made-up files (docs/10 §6):
 * `\includegraphics{fig.eps}` is shown with no permission to run programs and with no TeX Live
 * program run (TeXforge's repstopdf, its Ghostscript); the converted PDF goes into the build, not
 * the project folder; editing the EPS file in its tab, then going back to the document, shows the
 * edited figure; saving it changes nothing more.
 *
 *   MPTIKZ_DIR=… npm run e2e:eps -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';

const MAIN = `\\documentclass{article}
\\usepackage{graphicx}
\\begin{document}
Before the figure.

\\includegraphics{fig.eps}

After the figure.
\\end{document}
`;
const EPS = `%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 200 60
%%EndComments
0 0 1 setrgbcolor 2 setlinewidth newpath 5 5 moveto 195 55 lineto stroke
0 setgray /Helvetica findfont 14 scalefont setfont 20 30 moveto (First drawing) show
showpage
`;

let tmp = '';
let proj = '';
let a: App;

type ViewerEl = HTMLElement & { texforgeViewer: { controller: { textOf(i: number): Promise<Array<{ text: string }> | null> } } };
const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const viewer = <T>(p: Page, fn: (v: ViewerEl['texforgeViewer'], arg: never) => T | Promise<T>, arg?: unknown): Promise<T> =>
  p.locator('body').evaluate(compose(`return (${fn.toString()})([...document.querySelectorAll('*')].find((e) => e.texforgeViewer).texforgeViewer, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const pageText = (i: number): Promise<string> => viewer(a.page, async (v, k: number) => ((await v.controller.textOf(k)) ?? []).map((l) => l.text).join(' '), i).catch(() => '');
const phase = (): Promise<string | null> => a.page.getByTestId('status-phase').getAttribute('data-phase');
const engine = (): Promise<string | null> => a.page.getByTestId('status-engine').getAttribute('data-engine');
const problems = () => a.page.getByTestId('problem').evaluateAll((es) => es.map((e) => e.textContent ?? ''));

async function show(rel: string): Promise<void> {
  const entry = a.page.locator(`[data-testid="file-entry"][data-path="${rel}"]`);
  if (!(await entry.isVisible())) await a.clickMenu('show-files');
  await entry.click();
  await waitUntil(`${rel} in the editor`, async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === rel, 30_000);
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-eps-')));
  proj = path.join(tmp, 'proj');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'main.tex'), MAIN);
  await writeFile(path.join(proj, 'fig.eps'), EPS);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), warmFormats: true, settings: { editor: { autosave: 'off' }, ui: { theme: 'light' } } });
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('an EPS figure in pdfLaTeX: shown without the programs grant, updated when the EPS file is edited', async () => {
  const t0 = Date.now();
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'main.tex', 60_000);
  await waitUntil('the figure on the page', async () => (await phase()) === 'settled' && /First drawing/.test(await pageText(0)), 180_000);
  const first = Date.now() - t0;
  assert.equal(await engine(), 'pdflatex');
  const text = await pageText(0);
  assert.match(text, /Before the figure\.[\s\S]*First drawing[\s\S]*After the figure\./);
  // no request for the grant, no word of a program of this computer, no problem at all
  assert.deepEqual(await problems(), []);
  assert.equal(await a.page.getByText('Allow for This Project').count(), 0, 'no notice offering the grant');
  // the converted PDF is in the build, not in the project folder
  assert.deepEqual((await readdir(proj)).sort(), ['fig.eps', 'main.tex']);

  // the EPS file edited in its tab (drawn there by itself), then the document again
  await show('fig.eps');
  await waitUntil('the EPS drawn in the preview', async () => (await engine()) === 'postscript' && (await phase()) === 'settled', 60_000);
  const at = (await probe(a.page, (ed) => ed.text())).indexOf('First drawing');
  await probe(a.page, (ed, r: [number, number]) => ed.select(r[0], r[1]), [at, at + 5]);
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.insertText('Second');
  await waitUntil('the edit', async () => (await probe(a.page, (ed) => ed.text())).includes('(Second drawing)'), 5000);
  const t1 = Date.now();
  await show('main.tex');
  await waitUntil('the edited figure on the page', async () => /Second drawing/.test(await pageText(0)), 60_000);
  const updated = Date.now() - t1;
  assert.doesNotMatch(await pageText(0), /First drawing/);
  assert.deepEqual(await problems(), []);
  assert.deepEqual((await readdir(proj)).sort(), ['fig.eps', 'main.tex'], 'nothing written beside the figure');
  console.log(`EPS figure: first page with the figure ${first} ms after opening (formats warm); the edited figure on the page ${updated} ms after going back to the document`);
});
