/**
 * Hover previews of references in the real application (docs/09 §7 "Reference previews"): hidden
 * window, scratch user data, made-up documents.
 *
 *   picture     `\eqref` shows its equation cut from the page (a canvas of a sensible size, with
 *               ink); a figure, an align row, a section, a theorem, a table likewise
 *   citation    `\citep` in a natbib + hyperref document shows the typeset bibliography entry; in a
 *               list of keys, the key under the pointer
 *   missing     an undefined label says so in one line
 *   click       a click in the preview's picture shows the target in the preview, Back returns
 *   keys        a key pressed takes it away
 *   plain       without hyperref: an equation is found by its source lines; a citation shows its
 *               `.bib` entry as text
 *   setting     `editor.referencePreviews` off: nothing shows; on again: it does
 *   night       in the preview's night theme the picture has the pages' filter
 *   memory      a hundred hovers in a 30-page document keep a few small pictures; the window's and
 *               GPU's footprints before and after (logged)
 *
 *   MPTIKZ_DIR=… npm run e2e:hover -w @texforge/app   (BibTeX needs MPTIKZ_DIR in a worktree)
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, sleep, waitUntil } from './harness.ts';

let tmp = '';
let a: App;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const ed = <T>(p: Page, fn: (e: EditorProbe, arg: never) => T | Promise<T>, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
/** Something of the viewer (its controller, its hover pictures), in the window. */
const viewer = <T>(p: Page, body: string): Promise<T> =>
  p.evaluate(`(() => { const v = [...document.querySelectorAll('*')].find((e) => e.texforgeViewer).texforgeViewer; ${body} })()`) as Promise<T>;

const BIB = String.raw`
@book{knuth84, author = {Donald E. Knuth}, title = {The {\TeX}book}, publisher = {Addison-Wesley}, year = {1984}}
@book{lamport94, author = {Leslie Lamport}, title = {{\LaTeX}: A Document Preparation System}, publisher = {Addison-Wesley}, year = {1994}}
@article{other00, author = {Someone Else and Another Person}, title = {A Made-Up Article}, journal = {Journal of Examples}, year = {2000}, volume = {3}, pages = {1--10}}
`;

/** A made-up article: an equation, an align, a theorem, a figure, a table, references to them on a later page, a bibliography. */
function article(hyperref: boolean): string {
  const filler = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of filler text, written only so that the references below are on a later page than what they point to, as in a real article.`).join('\n\n');
  return String.raw`\documentclass{article}
\usepackage{amsmath,amsthm}
\usepackage[numbers]{natbib}
${hyperref ? '\\usepackage{hyperref}' : ''}
\newtheorem{theorem}{Theorem}
\begin{document}
\section{Introduction}\label{sec:intro}
The first paragraph of the introduction, a few lines long so that a preview of the section shows
its heading and the first lines after it. More words follow to fill a second line and a third.

The energy of the system is
\begin{equation}
  E = mc^2 + \frac{1}{2} m v^2 \label{eq:x}
\end{equation}
and the text goes on after the display.
\begin{align}
  a &= b + c \label{eq:first}\\
  d &= e + f \label{eq:second}
\end{align}
\begin{theorem}\label{thm:main}
Every even number greater than two is the sum of two primes, in this made-up document.
\end{theorem}
\begin{figure}[ht]
  \centering
  \rule{5cm}{3cm}
  \caption{A black box standing for a figure.}\label{fig:box}
\end{figure}
\begin{table}[ht]
  \centering
  \caption{A small table.}\label{tab:small}
  \begin{tabular}{lr} Name & Value \\ Alpha & 1 \\ Beta & 2 \end{tabular}
\end{table}
\clearpage
${filler}
\clearpage
\section{Discussion}\label{sec:disc}
See Section~\ref{sec:intro}, equation~\eqref{eq:x}, row~\eqref{eq:second}, Theorem~\ref{thm:main},
Figure~\ref{fig:box}, Table~\ref{tab:small} and \ref{nowhere}. As shown by \citet{lamport94}, and
before by \citep{knuth84,lamport94}.

\bibliographystyle{plainnat}
\bibliography{refs}
\end{document}
`;
}

/** A 30-page made-up document with a hundred references to its equations and sections. */
function longDocument(): { text: string; refs: number } {
  const parts: string[] = ['\\documentclass{article}', '\\usepackage{amsmath,hyperref}', '\\begin{document}'];
  const keys: string[] = [];
  for (let s = 1; s <= 30; s++) {
    parts.push(`\\section{Section ${s}}\\label{sec:${s}}`, `Opening words of section ${s}, a line or two of text before its first display, enough to make a paragraph.`);
    for (let e = 1; e <= 3; e++) {
      parts.push(`\\begin{equation}\n  x_{${s},${e}} = \\sum_{k=1}^{${e + 2}} \\frac{k}{${s}+k} \\label{eq:${s}.${e}}\n\\end{equation}`);
      parts.push(`Some text after equation ${e} of section ${s}. `.repeat(6));
      keys.push(`eq:${s}.${e}`);
    }
    keys.push(`sec:${s}`);
    parts.push('\\newpage');
  }
  parts.push('\\section{References to everything}');
  const refs = keys.slice(0, 100);
  for (let i = 0; i < refs.length; i += 4) parts.push(refs.slice(i, i + 4).map((k) => (k.startsWith('eq') ? `\\eqref{${k}}` : `\\ref{${k}}`)).join(', ') + '.');
  parts.push('\\end{document}');
  return { text: parts.join('\n'), refs: refs.length };
}

let opened = 0;

/** Opens a project: the first in the window there is, each later one in a window of its own (the one before is closed). */
async function open(dir: string, what: string): Promise<void> {
  await a.path('open-folder', dir);
  if (opened++ === 0) await a.clickMenu('open-folder');
  else {
    const old = a.page;
    const [w] = await Promise.all([a.app.waitForEvent('window'), a.clickMenu('open-folder')]);
    a.page = w;
    await old.close().catch(() => undefined);
  }
  await waitUntil(`${what}: main.tex in the editor`, async () => (await ed(a.page, (e) => e.file())) === 'main.tex', 60_000);
  await waitUntil(`${what}: settled`, async () => (await a.page.getByTestId('status-phase').first().getAttribute('data-phase')) === 'settled', 240_000);
}

const tooltip = (p: Page) => p.locator('[data-testid="ref-preview"]');
const shown = async (p: Page): Promise<boolean> => (await tooltip(p).count()) > 0;

interface Hovered {
  kind: string;
  text: string;
  /** The canvas: device pixels, CSS pixels, how many pixels have ink. */
  canvas: { width: number; height: number; cssWidth: number; cssHeight: number; ink: number } | null;
}

/** Rests the pointer on the `n`th occurrence of `needle` (at `offset` characters into it) and reads the preview, or null if none comes. */
async function hover(p: Page, needle: string, offset: number, o: { nth?: number; wait?: number } = {}): Promise<Hovered | null> {
  const t = await ed(p, (e) => e.text());
  let at = -1;
  for (let i = 0; i <= (o.nth ?? 0); i++) at = t.indexOf(needle, at + 1);
  assert.ok(at >= 0, `"${needle}" is in the text`);
  // away first, so that the hover is a new one
  await p.mouse.move(2, 2);
  await waitUntil('no preview', async () => !(await shown(p)), 5000);
  const c = await ed(p, (e, x: number) => e.coords(x), at + offset);
  assert.ok(c, 'the position is on screen');
  await p.mouse.move(c.x, c.y, { steps: 2 });
  try {
    await waitUntil('a preview', () => shown(p), o.wait ?? 8000);
  } catch {
    return null;
  }
  return tooltip(p).evaluate((el: HTMLElement) => {
    const cv = el.querySelector('canvas');
    let ink = 0;
    if (cv) {
      const d = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height).data;
      for (let i = 0; i < d.length; i += 4) if (d[i]! < 160) ink++;
    }
    const r = cv?.getBoundingClientRect();
    return { kind: el.dataset['kind'] ?? '', text: el.textContent ?? '', canvas: cv ? { width: cv.width, height: cv.height, cssWidth: r!.width, cssHeight: r!.height, ink } : null };
  });
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-hover-')));
  for (const [name, hyperref] of [['hyper', true], ['plain', false]] as const) {
    await mkdir(path.join(tmp, name));
    await writeFile(path.join(tmp, name, 'main.tex'), article(hyperref));
    await writeFile(path.join(tmp, name, 'refs.bib'), BIB);
  }
  await mkdir(path.join(tmp, 'long'));
  await writeFile(path.join(tmp, 'long', 'main.tex'), longDocument().text);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } } });
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('picture: \\eqref shows its equation, typeset and cut from the page', async () => {
  await open(path.join(tmp, 'hyper'), 'hyperref document');
  // the bibliography is typeset (BibTeX, then LaTeX again): its destinations are there
  await waitUntil('the bibliography typeset', () => viewer<boolean>(a.page, `return !!v.controller.destination('cite.knuth84');`), 240_000);
  const h = await hover(a.page, '\\eqref{eq:x}', 9);
  assert.ok(h, 'a preview shows');
  assert.equal(h.kind, 'picture');
  assert.match(h.text, /Equation \(1\) · page 1/);
  assert.ok(h.canvas, 'a canvas');
  // about the size of the equation at the editor's text size: wider than tall, not the page
  assert.ok(h.canvas.cssWidth > 120 && h.canvas.cssWidth < 560, `width ${h.canvas.cssWidth}`);
  assert.ok(h.canvas.cssHeight > 18 && h.canvas.cssHeight < 80, `height ${h.canvas.cssHeight}`);
  assert.ok(h.canvas.ink > 200, `ink ${h.canvas.ink}`);
});

test('picture: a figure, an align row, a section, a theorem, a table', async () => {
  const fig = await hover(a.page, '\\ref{fig:box}', 6);
  assert.equal(fig?.kind, 'picture');
  assert.match(fig.text, /Figure 1/);
  // the float: the box (3 cm tall) and its caption
  assert.ok(fig.canvas!.cssHeight > 90, `figure height ${fig.canvas!.cssHeight}`);
  const row = await hover(a.page, '\\eqref{eq:second}', 9);
  assert.equal(row?.kind, 'picture');
  assert.match(row.text, /Equation \(3\)/);
  // with hyperref, the row of the align that has the number, alone
  assert.ok(row.canvas!.cssHeight < 30, `row height ${row.canvas!.cssHeight}`);
  const sec = await hover(a.page, '\\ref{sec:intro}', 6);
  assert.match(sec!.text, /Section 1/);
  // the heading and the first lines of its section
  assert.ok(sec!.canvas!.cssHeight > 40, `section height ${sec!.canvas!.cssHeight}`);
  const thm = await hover(a.page, '\\ref{thm:main}', 6);
  assert.match(thm!.text, /Theorem 1/);
  const tab = await hover(a.page, '\\ref{tab:small}', 6);
  assert.match(tab!.text, /Table 1/);
  assert.ok(tab!.canvas!.ink > 100);
});

test('citation: the typeset bibliography entry; in a list, the key under the pointer', async () => {
  const one = await hover(a.page, '\\citep{knuth84,lamport94}', 8);
  assert.equal(one?.kind, 'picture');
  assert.ok(one.canvas!.cssWidth > 200 && one.canvas!.cssHeight > 10 && one.canvas!.cssHeight < 80, JSON.stringify(one.canvas));
  const two = await hover(a.page, '\\citep{knuth84,lamport94}', 17);
  assert.equal(two?.kind, 'picture');
  assert.notDeepEqual(two.canvas, one.canvas, 'another entry');
  const textual = await hover(a.page, '\\citet{lamport94}', 9);
  assert.deepEqual(textual?.canvas, two.canvas, 'the same entry, from another command');
});

test('missing: an undefined label says so', async () => {
  const h = await hover(a.page, '\\ref{nowhere}', 7);
  assert.equal(h?.kind, 'message');
  assert.equal(h.text, 'No \\label{nowhere} in the project');
});

test('click: the preview shows the target, and Back returns', async () => {
  // the preview at the last page
  const count = await viewer<number>(a.page, 'return v.controller.model.count;');
  await viewer(a.page, `v.controller.goTo(${count - 1}, 0, 0, false);`);
  assert.ok(count >= 4, `${count} pages`);
  await waitUntil('the last pages shown', async () => ((await viewer<{ first: number } | null>(a.page, 'return v.controller.visibleRange();'))?.first ?? 0) >= 2, 10_000);
  const h = await hover(a.page, '\\eqref{eq:x}', 9);
  assert.equal(h?.kind, 'picture');
  await tooltip(a.page).click();
  await waitUntil('page 1 shown', async () => (await viewer<{ first: number } | null>(a.page, 'return v.controller.visibleRange();'))?.first === 0, 10_000);
  assert.equal(await viewer<boolean>(a.page, 'return v.controller.canGoBack;'), true);
  await waitUntil('the preview closed', async () => !(await shown(a.page)), 5000);
});

test('keys: a key pressed takes the preview away', async () => {
  const h = await hover(a.page, '\\ref{thm:main}', 6);
  assert.equal(h?.kind, 'picture');
  await a.page.keyboard.press('Shift');
  await waitUntil('the preview closed', async () => !(await shown(a.page)), 3000);
});

test('plain: without hyperref, an equation by its source lines, a citation as its .bib entry', async () => {
  await open(path.join(tmp, 'plain'), 'document without hyperref');
  await waitUntil('the citations resolved', async () => {
    const log = await a.log();
    const s = log.filter((r) => r.type === 'structure').at(-1)?.m as { citations?: Array<{ key: string; label?: string }> } | undefined;
    return !!s?.citations?.some((c) => c.key === 'knuth84' && c.label);
  }, 240_000);
  const eq = await hover(a.page, '\\eqref{eq:x}', 9);
  assert.equal(eq?.kind, 'picture');
  assert.match(eq.text, /Equation \(1\)/);
  assert.ok(eq.canvas!.cssHeight > 18 && eq.canvas!.cssHeight < 80, `height ${eq.canvas!.cssHeight}`);
  const fig = await hover(a.page, '\\ref{fig:box}', 6);
  assert.ok(fig!.canvas!.cssHeight > 90, `figure height ${fig!.canvas!.cssHeight}`);
  const cite = await hover(a.page, '\\citep{knuth84,lamport94}', 8);
  assert.equal(cite?.kind, 'entry');
  assert.match(cite.text, /Knuth/);
  assert.match(cite.text, /1984/);
  assert.match(cite.text, /TeXbook|TEXbook|book/);
  const other = await hover(a.page, '\\citep{knuth84,lamport94}', 17);
  assert.match(other!.text, /Lamport/);
});

test('setting: off, nothing shows; on again, it does', async () => {
  const set = (on: boolean) =>
    a.page.evaluate((x) => (window as never as { texforge: { settings: { set(p: unknown): Promise<unknown> } } }).texforge.settings.set({ editor: { referencePreviews: x } }), on);
  await set(false);
  await waitUntil('off in the editor', async () => (await ed(a.page, (e) => e.config().referencePreviews)) === false, 5000);
  assert.equal(await hover(a.page, '\\eqref{eq:x}', 9, { wait: 1500 }), null);
  await set(true);
  await waitUntil('on in the editor', async () => (await ed(a.page, (e) => e.config().referencePreviews)) === true, 5000);
  assert.equal((await hover(a.page, '\\eqref{eq:x}', 9))?.kind, 'picture');
});

test('night: in the preview’s night theme the picture looks as the pages do', async () => {
  const theme = (t: string) =>
    a.page.evaluate((x) => (window as never as { texforge: { settings: { set(p: unknown): Promise<unknown> } } }).texforge.settings.set({ ui: { previewTheme: x } }), t);
  const filter = (): Promise<string> => tooltip(a.page).locator('canvas').evaluate((c) => getComputedStyle(c).filter);
  await theme('night');
  await waitUntil('the night theme', async () => (await a.page.locator('.app.night').count()) > 0, 5000);
  assert.equal((await hover(a.page, '\\eqref{eq:x}', 9))?.kind, 'picture');
  assert.match(await filter(), /invert/);
  await theme('paper');
  await waitUntil('the paper theme', async () => (await a.page.locator('.app.night').count()) === 0, 5000);
  assert.equal((await hover(a.page, '\\eqref{eq:x}', 9))?.kind, 'picture');
  assert.equal(await filter(), 'none');
});

test('memory: a hundred hovers in a 30-page document keep a few small pictures', async () => {
  await open(path.join(tmp, 'long'), '30-page document');
  await waitUntil('every page there', async () => (await viewer<number>(a.page, 'return v.controller.model.count;')) >= 30, 120_000);
  const tabPid = await a.app.evaluate(({ BrowserWindow }) => {
    const ws = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
    return (ws.find((w) => w.getTitle().includes('long')) ?? ws.at(-1)!).webContents.getOSProcessId();
  });
  const gpuPid = await a.app.evaluate(({ app }) => app.getAppMetrics().find((m) => m.type === 'GPU')?.pid ?? 0);
  const footprintMB = (pid: number): number => {
    try {
      const out = execFileSync('/usr/bin/footprint', ['-p', String(pid)], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] });
      const m = /^\s*phys_footprint:\s*([\d.]+)\s*(KB|MB|GB)/m.exec(out);
      return m ? Math.round(Number(m[1]) * (m[2] === 'GB' ? 1024 : m[2] === 'KB' ? 1 / 1024 : 1)) : NaN;
    } catch {
      return NaN;
    }
  };
  await sleep(3000);
  const before = { window: footprintMB(tabPid), gpu: gpuPid ? footprintMB(gpuPid) : NaN };
  const text = await ed(a.page, (e) => e.text());
  const refs = [...text.matchAll(/\\(?:eq)?ref\{([^}]+)\}/g)].slice(0, 100);
  assert.equal(refs.length, 100);
  let pictures = 0;
  const started = Date.now();
  for (const m of refs) {
    const h = await hover(a.page, m[0], m[0].length - 2);
    if (h?.kind === 'picture') pictures++;
  }
  const ms = Date.now() - started;
  await a.page.mouse.move(2, 2);
  await sleep(3000);
  const afterAll = { window: footprintMB(tabPid), gpu: gpuPid ? footprintMB(gpuPid) : NaN };
  const kept = await viewer<number>(a.page, 'return v.peek.kept;');
  console.log(`memory: ${JSON.stringify({ before, after: afterAll, pictures, kept, msPerHover: Math.round(ms / refs.length) })}`);
  assert.equal(pictures, 100);
  assert.ok(kept <= 4, `kept ${kept}`);
});
