/**
 * LuaLaTeX with HarfBuzz in the application: a made-up Devanagari document that asks fontspec for
 * `Renderer=HarfBuzz` (Shobhika, a font TeX Live ships) is typeset live on LuaHBTeX.
 *
 *   - the engine is LuaHBTeX: the page prints luaharfbuzz's version, which `\directlua` asks for
 *     (under plain LuaTeX the module is missing and the run stops);
 *   - typing changes the page, as with any document;
 *   - typing `Node` over `HarfBuzz` (luaotfload's own shaper) changes the Devanagari's pixels, and
 *     typing `HarfBuzz` back gives the first pixels again.
 *
 * Needs the computer's TeX Live with Shobhika (skipped otherwise). Hidden window, a scratch data
 * folder. `npm run e2e:harfbuzz -w @texforge/app`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { App, sleep, waitUntil } from './harness.ts';

const shobhika = (() => {
  try {
    return execFileSync('kpsewhich', ['Shobhika-Regular.otf'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
})();

const DOC = String.raw`% !TeX program = lualatex
\documentclass{article}
\usepackage{fontspec}
\setmainfont{Shobhika-Regular.otf}[Renderer=HarfBuzz, Script=Devanagari]
\begin{document}
संयुक्ताक्षर जैसे क्ष, त्र, ज्ञ और श्र को ठीक आकार देना कठिन काम है। किताब, प्रार्थना, कर्म, द्विवेदी, शुद्ध, स्त्री, ट्रक और कृष्ण।

\texttt{HarfBuzz \directlua{tex.sprint(require("luaharfbuzz").version())}}

Typed:
\end{document}
`;

let tmp = '';
let app: App;

before(async () => {
  if (!shobhika) return;
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-harfbuzz-')));
  const project = path.join(tmp, 'harf');
  await mkdir(project, { recursive: true });
  await writeFile(path.join(project, 'main.tex'), DOC);
  app = await App.launch({ userData: path.join(tmp, 'user-data'), warmFormats: true, settings: { editor: { autosave: 'off', wrap: { mode: 'off', column: 80 } } } });
  await app.path('open-folder', project);
  await app.clickMenu('open-folder');
});

after(async () => {
  await app?.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

/** A hash of page 1's pixels as the viewer draws them, or null while it has no bitmap. */
function pagePixels(): Promise<string | null> {
  return app.page.evaluate(() => {
    const cs = [...document.querySelectorAll('[data-testid="viewer-page"][data-index="0"] canvas')] as HTMLCanvasElement[];
    if (!cs.length || cs.some((c) => !c.width || !c.height)) return null;
    let h = 2166136261;
    for (const c of cs) {
      const copy = document.createElement('canvas');
      copy.width = c.width;
      copy.height = c.height;
      const ctx = copy.getContext('2d')!;
      ctx.drawImage(c, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4) h = Math.imul(h ^ (d[i]! + 3 * d[i + 1]! + 7 * d[i + 2]!), 16777619);
    }
    return `${cs.length}:${(h >>> 0).toString(16)}`;
  });
}

const phase = (): Promise<string | null> => app.page.getByTestId('status-phase').getAttribute('data-phase');

/** Settled, and the same pixels twice 600 ms apart (the viewer has drawn the last page sent). */
async function settledPixels(what: string, timeout = 300_000): Promise<string> {
  let last: string | null = null;
  let got = '';
  await waitUntil(what, async () => {
    if ((await phase()) !== 'settled') return false;
    const now = await pagePixels();
    const same = now !== null && now === last;
    last = now;
    if (same) got = now!;
    else await sleep(600);
    return same;
  }, timeout);
  return got;
}

const pageText = (): Promise<string> =>
  app.page.evaluate(async () => {
    const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { textOf(n: number): Promise<Array<{ text: string }> | null> } } }).texforgeViewer;
    return ((await v.controller.textOf(0)) ?? []).map((l) => l.text).join(' ');
  });

/** Select `from` in the editor's text (its last occurrence) and type `to` over it, key by key. */
async function typeOver(from: string, to: string): Promise<void> {
  const editor = app.page.getByTestId('editor-text');
  await editor.focus();
  await editor.evaluate((el, f) => {
    const ed = (el as unknown as { texforgeEditor: { text(): string; select(a: number, h?: number): void } }).texforgeEditor;
    const at = ed.text().lastIndexOf(f);
    ed.select(at, at + f.length);
  }, from);
  for (const ch of to) await app.page.keyboard.press(ch === ' ' ? 'Space' : ch);
}

test('a Renderer=HarfBuzz document typesets live on LuaHBTeX, and HarfBuzz shapes it', { skip: shobhika ? false : 'no Shobhika in the TeX Live here' }, async () => {
  await waitUntil('editor', async () => (await app.page.locator('[data-testid="editor-tab"][aria-selected="true"]').count()) > 0, 120_000);
  const harf = await settledPixels('first typeset with HarfBuzz', 600_000);
  assert.match((await app.page.getByTestId('status-engine').getAttribute('title')) ?? '', /LuaLaTeX/);
  assert.match(await pageText(), /HarfBuzz 10\.2\.0/, 'the engine is LuaHBTeX: luaharfbuzz is there');

  // typing: the page follows
  await typeOver('Typed:', 'Typed: abc');
  const typed = await settledPixels('the typed text on the page');
  assert.notEqual(typed, harf, 'typing changed the page');
  assert.match(await pageText(), /Typed: abc/);

  // luaotfload's own shaper: other pixels for the same Devanagari
  await typeOver('HarfBuzz,', 'Node,');
  const node = await settledPixels('typeset with Renderer=Node');
  assert.notEqual(node, typed, 'Renderer=Node shapes the Devanagari otherwise than HarfBuzz');

  // and HarfBuzz again: the same pixels as before
  await typeOver('Node,', 'HarfBuzz,');
  const again = await settledPixels('typeset with Renderer=HarfBuzz again');
  assert.equal(again, typed, 'back to HarfBuzz, back to its pixels');
});
