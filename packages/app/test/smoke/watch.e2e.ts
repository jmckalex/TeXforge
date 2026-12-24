/**
 * Project files changed by another program while not open in the editor (docs/03 §2, docs/11
 * "Files changed on disk"), in the real application against the real session (hidden window).
 * Main's watcher reports the names; the window tells the session (`disk`), which reads again what
 * the document read and typesets from there. A made-up paper:
 *
 *   - its `.bib` rewritten by rename, as a reference manager exports it: the citations change
 *   - its picture replaced: the page with it is sent again, changed, and the first page is not
 *   - an `\input` chapter edited elsewhere: its page changes
 *   - a burst of ten writes, slower than main's own gathering: one run
 *   - a chapter saved from the editor: no run beyond the edit's own, no `disk` notice
 *
 * BibTeX is mp-tikz-wasm's in development: set MPTIKZ_DIR (a worktree has no checkout beside it).
 *
 *   npm run e2e:watch -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, sleep, waitUntil, type Recorded } from './harness.ts';

let tmp = '';
let paper = '';
let a: App;

type ViewerEl = HTMLElement & { texforgeViewer: { controller: { textOf(i: number): Promise<Array<{ text: string }> | null> } } };

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const viewer = <T>(p: Page, fn: (v: ViewerEl['texforgeViewer'], arg: never) => T | Promise<T>, arg?: unknown): Promise<T> =>
  p.locator('body').evaluate(compose(`return (${fn.toString()})([...document.querySelectorAll('*')].find((e) => e.texforgeViewer).texforgeViewer, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;
const pageText = (p: Page, i: number): Promise<string> => viewer(p, async (v, k: number) => ((await v.controller.textOf(k)) ?? []).map((l) => l.text).join(' '), i);
const attr = (p: Page, testId: string, name: string): Promise<string | null> => p.getByTestId(testId).first().getAttribute(name);

/** The session's epochs (as the window sees them) of the messages recorded since `from`. */
const epochsSince = (log: Recorded[]): number[] => [...new Set(log.filter((r) => r.dir === 'in' && typeof r.m?.epoch === 'number').map((r) => r.m.epoch as number))].sort((x, y) => x - y);
const diskSent = (log: Recorded[]): string[][] => log.filter((r) => r.dir === 'out' && r.type === 'disk').map((r) => r.m.files as string[]);

async function settled(p: Page, what: string, afterEpoch = -1, timeout = 60_000): Promise<number> {
  let e = -1;
  await waitUntil(`${what}: settled`, async () => {
    e = Number(await attr(p, 'status-phase', 'data-epoch'));
    return (await attr(p, 'status-phase', 'data-phase')) === 'settled' && e > afterEpoch;
  }, timeout);
  return e;
}
const epochNow = async (p: Page): Promise<number> => Number(await attr(p, 'status-phase', 'data-epoch'));

/** A small RGB PNG of one colour. */
function png(rgb: [number, number, number], width = 8, height = 6): Uint8Array {
  const crc = (b: Uint8Array) => {
    let c = ~0;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    out.set(data, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (1 + 3 * width));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set(rgb, y * (1 + 3 * width) + 1 + 3 * x);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', new Uint8Array())]);
}

const bib = (title: string): string =>
  `@book{hume1739,\n  author = {David Hume},\n  title = {${title}},\n  publisher = {John Noon},\n  year = {1739}\n}\n`;

// Page checkpoints are spaced by 50 ms of engine time, the time the engine's slices took (docs/06
// §3), so the pages of a paper this light share the preamble's: a picture replaced on page 3 was
// typeset again, exactly, from \begin{document}, and the first page was sent again with it. The
// journal is not at fault: nothing before page 3 looks at the picture (core
// test/integration/disk-changes.test.ts shows both). The loop after the first page is about
// 200 ms of engine time on an Apple M4 Max, four times the spacing (a loaded machine takes more
// checkpoints, not fewer), so that one comes after the first page, and "the first page is not
// sent" asks only that nothing before the figure's page depend on the picture.
const MAIN = `\\documentclass{article}
\\usepackage{natbib}
\\usepackage{graphicx}
\\begin{document}
The first page reads only itself.
\\newpage
\\count255=0 \\loop\\advance\\count255 by 1 \\ifnum\\count255<600000 \\repeat
\\input{chapter}
\\newpage
The figure: \\includegraphics[width=4cm]{fig.png}
\\newpage
Custom, as \\citet{hume1739} has it.
\\bibliographystyle{plainnat}
\\bibliography{refs}
\\end{document}
`;

/** As a reference manager's automatic export and most editors save: a temporary file renamed over. */
async function saveByRename(file: string, bytes: string | Uint8Array): Promise<void> {
  await writeFile(`${file}.part`, bytes);
  await rename(`${file}.part`, file);
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-watch-')));
  paper = path.join(tmp, 'paper');
  await mkdir(paper);
  await writeFile(path.join(paper, 'main.tex'), MAIN);
  await writeFile(path.join(paper, 'chapter.tex'), 'The chapter as first written.\n');
  await writeFile(path.join(paper, 'refs.bib'), bib('A Treatise of Human Nature'));
  await writeFile(path.join(paper, 'fig.png'), png([200, 30, 30]));
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } } });
  await a.path('open-folder', paper);
  await a.clickMenu('open-folder');
  await waitUntil('main.tex in the editor', async () => (await probe(a.page, (ed) => ed.file())) === 'main.tex', 60_000);
  await settled(a.page, 'first opening', -1, 180_000);
  const details = (await a.log()).filter((r) => r.dir === 'in' && r.type === 'status').map((r) => String(r.m.detail ?? ''));
  assert.ok(details.includes('running BibTeX'), `BibTeX ran (MPTIKZ_DIR set?); the status said: ${[...new Set(details)].join(' | ')}`);
  assert.match(await pageText(a.page, 3), /Treatise of Human Nature/i);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('a .bib rewritten by rename while not open: BibTeX runs again and the citations change', async () => {
  const e0 = await epochNow(a.page);
  const from = await a.logLength();
  await saveByRename(path.join(paper, 'refs.bib'), bib('An Enquiry Concerning Human Understanding'));
  await settled(a.page, 'after the .bib', e0);
  await waitUntil('the new title on the references page', async () => /Enquiry Concerning Human Understanding/i.test(await pageText(a.page, 3)), 30_000);
  const log = await a.log(from);
  assert.ok(diskSent(log).some((f) => f.includes('refs.bib')), 'the window told the session');
  assert.ok(log.some((r) => r.dir === 'in' && r.type === 'status' && r.m.detail === 'running BibTeX'), 'BibTeX ran again');
  assert.doesNotMatch(await pageText(a.page, 3), /Treatise/i);
});

test('a picture replaced by a script: its page is sent again, changed, and the first page is not', async () => {
  const e0 = await epochNow(a.page);
  const from = await a.logLength();
  await saveByRename(path.join(paper, 'fig.png'), png([30, 60, 200]));
  await settled(a.page, 'after the picture', e0);
  const log = await a.log(from);
  const pages = log.filter((r) => r.dir === 'in' && r.type === 'page').map((r) => r.m.index as number);
  assert.ok(pages.includes(2), `the figure's page sent anew (pages sent: ${JSON.stringify(pages)})`);
  assert.ok(!pages.includes(0), 'the first page is not');
});

test('an \\input chapter edited in another editor while not open: its page changes', async () => {
  const e0 = await epochNow(a.page);
  await writeFile(path.join(paper, 'chapter.tex'), 'The chapter as another editor left it.\n');
  await settled(a.page, 'after the chapter', e0);
  await waitUntil('the chapter page', async () => /as another editor left it/.test(await pageText(a.page, 1)), 30_000);
});

test('a burst of ten writes, slower than main gathers them: one run', async () => {
  const e0 = await epochNow(a.page);
  const from = await a.logLength();
  for (let i = 1; i <= 10; i++) {
    await writeFile(path.join(paper, 'chapter.tex'), `Version ${i} of the chapter, from a script.\n`);
    await sleep(150);
  }
  await settled(a.page, 'after the burst', e0);
  await waitUntil('the last version shown', async () => /Version 10 of the chapter/.test(await pageText(a.page, 1)), 30_000);
  await sleep(1500);
  const log = await a.log(from);
  const notices = diskSent(log);
  const epochs = epochsSince(log).filter((e) => e > e0);
  console.log(`  burst: ${notices.length} disk notices from main's watcher, ${epochs.length} run(s)`);
  assert.ok(notices.length >= 1);
  assert.equal(epochs.length, 1, `one run (epochs after the burst: ${JSON.stringify(epochs)})`);
});

test('a file saved from the editor: no run beyond the edit, and no disk notice for it', async () => {
  await a.page.locator('[data-testid="file-entry"][data-path="chapter.tex"]').click();
  await waitUntil('chapter.tex in the editor', async () => (await probe(a.page, (ed) => ed.file())) === 'chapter.tex');
  const e0 = await epochNow(a.page);
  await a.page.getByTestId('editor-text').focus();
  await probe(a.page, (ed) => ed.select(ed.pos(1, 1)));
  await a.page.keyboard.type('Typed here. ');
  const edited = await settled(a.page, 'after the edit', e0);
  const from = await a.logLength();
  await a.clickMenu('save');
  await waitUntil('saved', async () => (await probe(a.page, (ed) => ed.dirty())) === false, 10_000);
  await sleep(2000);
  const log = await a.log(from);
  assert.deepEqual(diskSent(log).filter((f) => f.includes('chapter.tex')), [], 'no disk notice for the saved file');
  assert.deepEqual(epochsSince(log).filter((e) => e > edited), [], 'no run after the save');
  assert.equal(await epochNow(a.page), edited);
  assert.match(await pageText(a.page, 1), /Typed here\. Version 10/);
});
