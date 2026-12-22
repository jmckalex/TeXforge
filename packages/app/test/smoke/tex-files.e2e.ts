/**
 * Files of the TeX installation in read-only tabs (docs/11 §5h), in the real app, headless, on a
 * made-up TeX tree (given as TEXMFHOME, kpathsea's own variable) and a made-up project:
 *
 *   a Metafont font whose characters are in a file of the tree it inputs: a character's page
 *   (⌘-click) and its Outline entry open that file read-only at the character's beginchar; typing
 *   changes nothing and sends nothing; File → Save is disabled while it is in front; ⌘W closes it
 *   and the font's tab comes back, Save enabled again;
 *   a Problems row for an error in a made-up package's .sty opens that file at the line;
 *   File → Open TeX Installation File… completes a made-up class's name and opens it; a name not
 *   in the installation is refused in the field.
 *
 *   npm run e2e:tex-files -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { App, waitUntil } from './harness.ts';

const FONT = `% a made-up font whose characters are in the made-up TeX tree
mode_setup;
font_size 10pt#;
em#:=10pt#; cap#:=7pt#;
define_pixels(em,cap);
input madechars
end
`;
/** In the tree: the characters, their beginchar on lines 2 and 6. */
const CHARS = `% made-up characters, in a made-up TeX tree
beginchar("A",9pt#,cap#,0);
  pickup pencircle scaled .6pt;
  draw (0,0)--(.5w,h)--(w,0);
endchar;
beginchar("b",6pt#,cap#,0);
  pickup pencircle scaled .8pt;
  draw (0,h)--(0,0);
endchar;
`;
const STY = `% a made-up package
\\ProvidesPackage{madeup}
\\newcommand\\madeup{\\undefinedthing}
`;
const CLS = `% a made-up class
\\ProvidesClass{madeart}
\\LoadClass{article}
`;

let tmp = '';
let tree = '';
let a: App;

const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

const shownRO = () => probe(a.page, (ed) => ed.readOnly()?.shown ?? null).catch(() => null);
const lineNow = () => probe(a.page, (ed) => ed.line());
const phase = () => a.page.getByTestId('status-phase').first().getAttribute('data-phase');
const pages = () => a.page.getByTestId('viewer-page');
const saveEnabled = async () => (await a.menuItem('save'))?.enabled ?? null;

async function at(shown: string, line: number): Promise<boolean> {
  return (await shownRO()) === shown && (await lineNow()) === line;
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-tex-files-')));
  tree = path.join(tmp, 'texmf-home');
  const files: Record<string, string> = {
    'fonts/source/public/madeup/madechars.mf': CHARS,
    'tex/latex/madeup/madeup.sty': STY,
    'tex/latex/madeup/madeart.cls': CLS,
  };
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(tree, rel)), { recursive: true });
    await writeFile(path.join(tree, rel), text);
  }
  // an ls-R, as mktexlsr would write it
  await writeFile(
    path.join(tree, 'ls-R'),
    ['% ls-R -- filename database for kpathsea; do not change this line.', '', './:', 'fonts', 'ls-R', 'tex', '', './fonts/source/public/madeup:', 'madechars.mf', '', './tex/latex/madeup:', 'madeart.cls', 'madeup.sty', ''].join('\n'),
  );
  const proj = path.join(tmp, 'proj');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'madefont.mf'), FONT);
  a = await App.launch({ userData: path.join(tmp, 'user-data'), env: { TEXMFHOME: tree }, settings: { editor: { autosave: 'off' }, ui: { theme: 'light' } } });
  await a.path('open-folder', proj);
  await a.clickMenu('open-folder');
  await waitUntil('madefont.mf in the editor', async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === 'madefont.mf', 60_000);
  await waitUntil('a sample and two characters', async () => (await phase()) === 'settled' && (await pages().count()) === 3, 120_000);
});

after(async () => {
  await a?.close().catch(() => undefined);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('a character made in a file of the TeX tree: its page and the Outline open it read-only at its beginchar', async () => {
  const where = 'TEXMFHOME: fonts/source/public/madeup/madechars.mf';
  await a.page.locator('[data-testid="viewer-page"][data-index="1"]').click({ modifiers: ['Meta'] });
  await waitUntil('“A” in madechars.mf at its beginchar', () => at(where, 2), 10_000);
  assert.equal(await probe(a.page, (ed) => ed.file()), null, 'no project file is active');
  assert.equal(await probe(a.page, (ed) => ed.text()), CHARS);
  const tab = a.page.locator('.ed-tab[data-read-only="true"]');
  assert.equal(await tab.count(), 1, 'one read-only tab');
  assert.match((await tab.getAttribute('aria-label')) ?? '', /^madechars\.mf, read-only$/);
  assert.equal(await a.page.getByTestId('editor-readonly').innerText(), `Read-only · ${where}`);
  assert.equal(await a.page.getByTestId('status-message').getAttribute('data-elsewhere'), null, 'no status-bar message: the file is open');

  // typing changes nothing, and nothing is sent; Save is disabled while it is in front
  const mark = await a.logLength();
  await a.page.getByTestId('editor-text').focus();
  await a.page.keyboard.insertText('typed');
  await a.page.keyboard.press('Enter');
  await a.page.keyboard.press('Backspace');
  await a.page.keyboard.press('Meta+x');
  await probe(a.page, (ed) => ed.select(0, 5));
  await a.page.keyboard.insertText('over');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(await probe(a.page, (ed) => ed.text()), CHARS, 'the text unchanged');
  const sent = (await a.log(mark)).filter((e) => e.dir === 'out' && e.type === 'files');
  assert.equal(sent.length, 0, 'no file change sent to the session');
  assert.equal(await readFile(path.join(tree, 'fonts/source/public/madeup/madechars.mf'), 'utf8'), CHARS, 'the file unchanged');
  await waitUntil('File → Save disabled', async () => (await saveEnabled()) === false, 5000);

  // the Outline's entries lead there too
  await a.clickMenu('show-outline');
  const targets = () => a.page.locator('[data-testid="outline-entry"] button').evaluateAll((es) => es.map((e) => (e as HTMLElement).title));
  await waitUntil('the Outline at madechars.mf', async () => (await targets()).join(' ') === 'madechars.mf:2 madechars.mf:6', 10_000);
  await a.page.locator('[data-testid="outline-entry"][data-index="1"] button').click();
  await waitUntil('“b” from the Outline', () => at(where, 6), 10_000);
  assert.equal(await tab.count(), 1, 'the same tab');

  // ⌘W closes it; the font's own tab comes back, and Save with it
  await a.clickMenu('cmd:file.close-tab');
  await waitUntil('the font shown again', async () => (await probe(a.page, (ed) => ed.file())) === 'madefont.mf' && (await shownRO()) === null, 5000);
  assert.equal(await tab.count(), 0, 'the read-only tab closed');
  await waitUntil('File → Save enabled', async () => (await saveEnabled()) === true, 5000);
  assert.equal(await pages().count(), 3, 'the font still drawn');
});

test('a problem in a package of the TeX tree: its row opens the file at the line', async () => {
  const epoch = Number(await a.page.getByTestId('status-phase').first().getAttribute('data-epoch'));
  await a.inject({
    type: 'diagnostics',
    epoch,
    from: 0,
    items: [{ severity: 'error', kind: 'tex', message: 'Undefined control sequence.', path: '/t/1/tex/latex/madeup/madeup.sty', line: 3, treeFile: 'tex/latex/madeup/madeup.sty' }],
  });
  await a.clickMenu('show-problems');
  const row = a.page.locator('[data-testid="problem"][data-tree-file="tex/latex/madeup/madeup.sty"]');
  await waitUntil('the problem listed', async () => (await row.count()) === 1, 10_000);
  assert.equal(await row.getByTestId('problem-where').innerText(), 'madeup.sty:3');
  await row.getByTestId('problem-where').click();
  await waitUntil('madeup.sty at line 3', () => at('TEXMFHOME: tex/latex/madeup/madeup.sty', 3), 10_000);
  assert.equal(await probe(a.page, (ed) => ed.text()), STY);
  await a.clickMenu('cmd:file.close-tab');
  await waitUntil('the font shown again', async () => (await probe(a.page, (ed) => ed.file())) === 'madefont.mf', 5000);
});

test('File → Open TeX Installation File… completes a class name and opens it; a name not installed is refused', async () => {
  const picker = a.page.getByTestId('tex-file-picker');
  const input = a.page.getByTestId('tex-file-input');
  await a.clickMenu('cmd:file.open-tex-file');
  await waitUntil('the field', () => picker.isVisible(), 5000);

  await input.fill('nothing-of-the-kind.sty');
  await input.press('Enter');
  await waitUntil('refused in the field', async () => /is not in the TeX installation/.test((await a.page.getByTestId('tex-file-message').innerText().catch(() => '')) ?? ''), 10_000);
  assert.ok(await picker.isVisible(), 'the field stays');

  await input.fill('madea');
  await waitUntil('madeart.cls offered', async () => (await a.page.locator('[data-testid="tex-file-row"][data-name="madeart.cls"]').count()) === 1, 15_000);
  assert.match(await a.page.locator('[data-testid="tex-file-row"][data-name="madeart.cls"]').innerText(), /TEXMFHOME: tex\/latex\/madeup\/madeart\.cls/);
  await input.press('Enter');
  await waitUntil('madeart.cls open', async () => (await shownRO()) === 'TEXMFHOME: tex/latex/madeup/madeart.cls', 10_000);
  assert.ok(!(await picker.isVisible()), 'the field closed');
  assert.equal(await probe(a.page, (ed) => ed.text()), CLS);
  assert.equal(await lineNow(), 1);
});
