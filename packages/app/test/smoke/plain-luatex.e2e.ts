/**
 * Plain LuaTeX in the application: a made-up plain TeX document that uses `\directlua` (and names
 * no engine) is given plain LuaTeX by itself and typeset live on tfluatex with TeX Live's
 * `luatex.fmt`:
 *
 *   - the status bar names LuaTeX, chosen for plain TeX with `\directlua`; the page shows what the
 *     Lua code printed;
 *   - typing changes the page, as with any document;
 *   - an undefined command typed on a line is reported at that line (Problems, the editor), and
 *     taking it out clears it.
 *
 * Needs the computer's TeX Live (its luatex.ini). Hidden window, a scratch data folder.
 * `npm run e2e:plain-luatex -w @texforge/app`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { App, sleep, waitUntil } from './harness.ts';

const luatexIni = (() => {
  try {
    return execFileSync('kpsewhich', ['-progname=luatex', 'luatex.ini'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
})();

const DOC = String.raw`% A made-up plain LuaTeX document
\font\big=cmbx12
{\big Plain LuaTeX}\par
Lua says \directlua{tex.sprint(6 * 7)} and \directlua{tex.sprint(string.upper("hello"))}.\par
Typed:\par
The last line of the document.\par
\bye
`;

let tmp = '';
let app: App;

before(async () => {
  if (!luatexIni) return;
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-plain-luatex-')));
  const project = path.join(tmp, 'plain');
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

const phase = (): Promise<string | null> => app.page.getByTestId('status-phase').getAttribute('data-phase');

const pageText = (): Promise<string> =>
  app.page.evaluate(async () => {
    const v = ([...document.querySelectorAll('*')].find((e) => (e as unknown as { texforgeViewer?: unknown }).texforgeViewer) as unknown as { texforgeViewer: { controller: { textOf(n: number): Promise<Array<{ text: string }> | null> } } }).texforgeViewer;
    return ((await v.controller.textOf(0)) ?? []).map((l) => l.text).join(' ');
  });

/** Settled, with page 1's text matching `re` (the viewer has the last page sent). */
async function settledWith(what: string, re: RegExp, timeout = 300_000): Promise<string> {
  let got = '';
  await waitUntil(what, async () => {
    if ((await phase()) !== 'settled') return false;
    got = await pageText();
    if (re.test(got)) return true;
    await sleep(300);
    return false;
  }, timeout);
  return got;
}

/** Put the cursor at `offset` of the editor's text (where `at` first occurs, plus `plus`). */
async function cursorAt(at: string, plus = 0): Promise<void> {
  const editor = app.page.getByTestId('editor-text');
  await editor.focus();
  await editor.evaluate((el, [f, p]) => {
    const ed = (el as unknown as { texforgeEditor: { text(): string; select(a: number): void } }).texforgeEditor;
    ed.select(ed.text().indexOf(f as string) + (p as number));
  }, [at, plus] as const);
}

const typeKeys = (s: string): Promise<void> => app.page.keyboard.type(s, { delay: 20 });

const lineOf = (text: string, s: string): number => text.slice(0, text.indexOf(s)).split('\n').length;

test('a plain TeX document with \\directlua is typeset live by plain LuaTeX', { skip: luatexIni ? false : 'no luatex.ini in a TeX Live here' }, async () => {
  await waitUntil('editor', async () => (await app.page.locator('[data-testid="editor-tab"][aria-selected="true"]').count()) > 0, 120_000);
  const first = await settledWith('first typeset', /Lua says 42 and HELLO/, 600_000);
  const status = app.page.getByTestId('status-engine');
  assert.equal(await status.getAttribute('data-engine'), 'luatex');
  assert.match((await status.getAttribute('title')) ?? '', /LuaTeX \(from plain TeX that uses \\directlua\)/);
  assert.match(first, /Plain LuaTeX/);

  // typing: the page follows
  await cursorAt('Typed:', 'Typed:'.length);
  await typeKeys(' abc');
  await settledWith('the typed text on the page', /Typed: abc/);

  // an error at its line, in Problems and in the editor; gone once taken out
  const text = await app.page.getByTestId('editor-text').evaluate((el) => (el as unknown as { texforgeEditor: { text(): string } }).texforgeEditor.text());
  const line = lineOf(text, 'The last line');
  await cursorAt('The last line');
  await typeKeys('\\nosuchmacro ');
  await waitUntil('the error in Problems, at its line', async () => (await app.page.locator(`[data-testid="problem"][data-line="${line}"]`).count()) > 0, 120_000);
  assert.match(await app.page.locator(`[data-testid="problem"][data-line="${line}"]`).first().innerText(), /Undefined control sequence/);
  assert.ok((await app.page.locator('.cm-lint-marker-error').count()) > 0, 'a marker in the gutter');
  // TeX's problems only: ChkTeX's hints (on by default) are listed too, under their own heading
  for (let i = 0; i < '\\nosuchmacro '.length; i++) await app.page.keyboard.press('Backspace');
  await waitUntil('the error gone', async () => (await phase()) === 'settled' && (await app.page.locator('[data-testid="problem"]:not([data-testid=lint-problems] *)').count()) === 0, 120_000);
  assert.match(await pageText(), /Typed: abc/);
});
