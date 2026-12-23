/**
 * VS Code colour themes (main/themes/) in the real application: hidden windows, scratch user data,
 * small packages of themes built here, and the Marketplace answered by its test seam, so that
 * nothing reaches the network.
 *
 *   file         Settings → Themes → Install from File…: the package's first theme is used at once
 *                in every open window (the pages, the source's colours, the windows' background,
 *                light or dark)
 *   later        a window opened afterwards has it too
 *   menu         View → Appearance lists the installed themes and chooses between them; Light ends
 *                the theme, and so does a choice of Appearance in the Settings window
 *   by hand      ui.colorTheme edited in settings.json applies; one not installed is TeXforge's own
 *   Marketplace  a search and Install through the seam: installed and used at once
 *   remove       removing the theme in use brings back TeXforge's own colours, in every window
 *   restart      the theme is still in use; a damaged file in the themes folder does not stop the
 *                start
 *   the part     the keyboard after Use and Remove, Escape, the button of the theme in use, a long
 *                name, and a redraw that neither says anything again nor scrolls
 *   elsewhere    a .bib file and the Snippets page in a theme; a light theme with a dark side bar
 *
 *   npm run e2e:themes -w @texforge/app
 *
 * With TEXFORGE_THEME_PICTURES naming a folder it takes pictures of the windows instead, to be
 * looked at, and checks nothing: the main window (typeset, the log, the search panel, Find in
 * Project, mathematics, a completion list, a selection with a matching bracket and a lint mark, its
 * tooltip, an error, the command palette) and each other window, at fixed sizes. That part also
 * runs on a build from before the themes, to set the two side by side. Build first, then
 *
 *   TEXFORGE_THEME_PICTURES=/tmp/shots node --test test/smoke/themes.e2e.ts
 *
 *   TEXFORGE_THEME_PICTURES_PROJECT      the document's folder (default corpus/article)
 *   TEXFORGE_THEME_PICTURES_SETTINGS     JSON: `ui` and `editor` entries for settings.json
 *                                        (`ui.colorTheme` is chosen once it is installed)
 *   TEXFORGE_THEME_PICTURES_INSTALL      a .vsix or theme file to install first
 *   TEXFORGE_THEME_PICTURES_MARKETPLACE  a saved answer of the gallery, for a search in the Themes part
 *   TEXFORGE_THEME_PICTURES_BASE         pictures of an earlier run: each is compared pixel by
 *                                        pixel, and where they differ is said and marked in diff/
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test, type TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { crc32, deflateRawSync } from 'node:zlib';

import type { EditorProbe } from '@texforge/editor';
import type { Locator, Page } from 'playwright-core';
import { DOC_PACKAGE, makeDocTree } from './fake-docs.ts';
import { App, REPO, sleep, waitUntil } from './harness.ts';

const PICTURES = process.env.TEXFORGE_THEME_PICTURES ?? '';

// ---------------------------------------------------------------- shared by both parts

// the editor's probe, as help-screenshots.ts asks it: the function is this file's own, never data
const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

const pageName = (p: Page): string => new URL(p.url()).pathname.slice(1);
const pagesAt = (a: App, file: string): Page[] => a.app.windows().filter((w) => !w.isClosed() && pageName(w) === file);

async function childPage(a: App, file: string): Promise<Page> {
  await waitUntil(file, () => pagesAt(a, file).length === 1, 15_000);
  return pagesAt(a, file)[0]!;
}

/** A window of its own, from the menu, once its page says it is ready. */
async function openWindow(a: App, menuId: string, file: string, title?: string): Promise<Page> {
  await a.clickMenu(menuId, title);
  const p = await childPage(a, file);
  await p.locator(file === 'help.html' ? '[data-testid="help-contents"]' : '#root[data-ready]').waitFor({ state: 'attached', timeout: 15_000 });
  return p;
}

async function closeWindow(a: App, file: string): Promise<void> {
  await a.app.evaluate(({ BrowserWindow }, f) => {
    for (const w of BrowserWindow.getAllWindows()) if (new URL(w.webContents.getURL()).pathname === `/${f}`) w.close();
  }, file);
  await waitUntil(`${file} closed`, () => pagesAt(a, file).length === 0, 5000);
}

async function openProject(a: App, folder: string, file: string): Promise<void> {
  await a.path('open-folder', folder);
  await a.clickMenu('open-folder');
  await waitUntil(`${file} in the editor`, async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === file, 60_000);
}

const resizeWindow = (a: App, file: string, width: number, height: number): Promise<void> =>
  a.app.evaluate(({ BrowserWindow }, [f, w, h]) => {
    for (const win of BrowserWindow.getAllWindows()) if (new URL(win.webContents.getURL()).pathname === `/${f as string}`) win.setContentSize(w as number, h as number);
  }, [file, width, height] as const);

// ---------------------------------------------------------------- the pictures

const BIB = String.raw`@book{lewis1969, author = {Lewis, David}, title = {Convention: A Philosophical Study},
  publisher = {Harvard University Press}, year = {1969}}
@article{nash1950, author = {Nash, John F.}, title = {Equilibrium Points in n-Person Games},
  journal = {Proceedings of the National Academy of Sciences}, volume = {36}, pages = {48--49}, year = {1950}}
@book{knuth1984, author = {Knuth, Donald E.}, title = {The {\TeX}book}, publisher = {Addison-Wesley}, year = {1984}}
`;

/**
 * Where a picture differs from that of `base`: each patch of touching 32-pixel squares, how many
 * pixels differ there, by how much at most (of 255, in any channel) and the commonest change of
 * colour. A copy with the differing pixels in magenta goes into diff/.
 */
async function compare(a: App, base: string, name: string, t: TestContext): Promise<void> {
  const before = path.join(base, `${name}.png`);
  if (!existsSync(before)) return t.diagnostic(`${name}: not in ${base}`);
  const found = await a.app.evaluate(({ nativeImage }, [x, y]) => {
    const [p, q] = [nativeImage.createFromPath(x!), nativeImage.createFromPath(y!)];
    const { width, height } = q.getSize();
    if (p.getSize().width !== width || p.getSize().height !== height) return { report: `${p.getSize().width}×${p.getSize().height} before, ${width}×${height} now`, marked: '' };
    const [m, n] = [p.toBitmap(), q.toBitmap()]; // BGRA
    const side = 32;
    const across = Math.ceil(width / side);
    const squares = new Map<number, { pixels: number; most: number; changes: Map<string, number> }>();
    const hex = (b: Buffer, i: number): string => `#${[b[i + 2]!, b[i + 1]!, b[i]!].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    for (let i = 0; i < n.length; i += 4) {
      if (m.readUInt32LE(i) === n.readUInt32LE(i)) continue;
      const at = Math.floor(i / 4 / width / side) * across + Math.floor(((i / 4) % width) / side);
      let s = squares.get(at);
      if (!s) squares.set(at, (s = { pixels: 0, most: 0, changes: new Map() }));
      s.pixels++;
      for (let k = 0; k < 3; k++) s.most = Math.max(s.most, Math.abs(m[i + k]! - n[i + k]!));
      const change = `${hex(m, i)}→${hex(n, i)}`;
      s.changes.set(change, (s.changes.get(change) ?? 0) + 1);
      n.writeUInt32LE(0xffff00ff, i); // magenta
    }
    const left = new Set(squares.keys());
    const patches: string[] = [];
    let total = 0;
    for (const start of left) {
      left.delete(start);
      const patch = [start];
      for (let k = 0; k < patch.length; k++) {
        const [cx, cy] = [patch[k]! % across, Math.floor(patch[k]! / across)];
        for (const [dx, dy] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] as const) {
          const next = (cy + dy) * across + cx + dx;
          if (cx + dx >= 0 && cx + dx < across && left.delete(next)) patch.push(next);
        }
      }
      const [xs, ys] = [patch.map((c) => c % across), patch.map((c) => Math.floor(c / across))];
      const changes = new Map<string, number>();
      for (const c of patch) for (const [change, count] of squares.get(c)!.changes) changes.set(change, (changes.get(change) ?? 0) + count);
      const pixels = patch.reduce((sum, c) => sum + squares.get(c)!.pixels, 0);
      const most = Math.max(...patch.map((c) => squares.get(c)!.most));
      const [change, count] = [...changes].sort((v, w) => w[1] - v[1])[0]!;
      total += pixels;
      patches.push(`[${Math.min(...xs) * side},${Math.min(...ys) * side},${Math.min((Math.max(...xs) + 1) * side, width)},${Math.min((Math.max(...ys) + 1) * side, height)}] ${pixels} px by ≤${most}, e.g. ${change} ×${count}`);
    }
    if (total === 0) return { report: 'same pixels', marked: '' };
    return { report: `${total} pixels differ: ${patches.join('; ')}`, marked: nativeImage.createFromBitmap(n, { width, height }).toPNG().toString('base64') };
  }, [before, path.join(PICTURES, `${name}.png`)] as const);
  const marked = path.join(PICTURES, 'diff', `${name}.png`);
  await rm(marked, { force: true });
  if (found.marked) {
    await mkdir(path.dirname(marked), { recursive: true });
    await writeFile(marked, Buffer.from(found.marked, 'base64'));
  }
  t.diagnostic(`${name}: ${found.report}`);
}

async function takePictures(t: TestContext): Promise<void> {
  const out = path.resolve(PICTURES);
  await mkdir(out, { recursive: true });
  // a fixed folder, so that a path shown in a picture is the same from one set to the next
  const work = path.join(await realpath(os.tmpdir()), 'texforge-theme-pictures');
  await rm(work, { recursive: true, force: true });
  const project = path.join(work, 'article');
  await cp(process.env.TEXFORGE_THEME_PICTURES_PROJECT ?? path.join(REPO, 'corpus', 'article'), project, { recursive: true });
  const main = path.join(project, 'main.tex');
  // a fixed date (\today would change the preview from day to day), on a line with a comment to show
  const source = (await readFile(main, 'utf8')).replace('\\begin{document}', '\\date{22 December 2026} % a comment: the date is fixed\n\\begin{document}');
  await writeFile(main, source);
  await writeFile(path.join(project, 'refs.bib'), BIB);
  const at = (s: string, plus = 0): number => {
    const i = source.indexOf(s);
    assert.ok(i >= 0, `the document has ${s}`);
    return i + plus;
  };

  const given = JSON.parse(process.env.TEXFORGE_THEME_PICTURES_SETTINGS ?? '{}') as { ui?: Record<string, unknown>; editor?: Record<string, unknown> };
  const wanted = given.ui?.colorTheme as string | undefined;
  const a = await App.launch({
    userData: path.join(work, 'user-data'),
    settings: { editor: { autosave: 'off', spellcheck: false, ...given.editor }, ui: { theme: 'light', ...given.ui } },
    env: { TEXFORGE_DOC_TREE: await makeDocTree(work) },
    args: ['--force-device-scale-factor=2'],
  });
  t.after(async () => {
    await a.close();
    await rm(work, { recursive: true, force: true });
  });

  const taken: string[] = [];
  // a hidden window draws a frame when one is asked for: the editor's scrolling and the places of
  // tooltips wait for that, so it is asked for, and each set of pictures shows the same lines
  const frames = (p: Page): Promise<unknown> => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const shoot = async (name: string, page: Page = a.page): Promise<void> => {
    await sleep(900);
    await frames(page);
    await writeFile(path.join(out, `${name}.png`), await page.screenshot({ scale: 'device', animations: 'disabled' }));
    taken.push(name);
  };
  // Playwright pins pages to light; null lets them follow the application, as outside a test
  const follow = async (p: Page): Promise<Page> => (await p.emulateMedia({ colorScheme: null }), p);
  const open = async (menuId: string, file: string, title?: string): Promise<Page> => follow(await openWindow(a, menuId, file, title));
  const blur = (p: Page): Promise<void> => p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const phase = (): Promise<string | null> => a.page.getByTestId('status-phase').getAttribute('data-phase');
  const settled = async (): Promise<void> => {
    await sleep(700);
    await waitUntil('the run settled', async () => (await phase()) === 'settled', 180_000);
  };
  const focus = (): Promise<void> => a.page.getByTestId('editor-text').focus();
  const select = async (from: number, to?: number): Promise<void> => {
    await probe(a.page, (ed, x: number[]) => ed.select(x[0]!, x[1]), to === undefined ? [from] : [from, to]);
    await focus();
  };
  // where the editor is scrolled to is set outright, as `select` only asks for the cursor to be seen
  const top = (): Promise<unknown> => a.page.getByTestId('editor-text').evaluate((el) => (el.closest('.cm-scroller')!.scrollTop = 0));
  /** The line of `pos` in the middle of the editor; where on the screen `pos` then is. */
  const centre = async (pos: number): Promise<{ x: number; y: number }> => {
    const spot = await probe(a.page, (ed, x: number) => ed.coords(x), pos);
    assert.ok(spot, 'the place is on screen');
    return spot;
  };
  const undo = async (): Promise<void> => {
    await focus();
    for (let i = 0; i < 12 && (await probe(a.page, (ed) => ed.text())) !== source; i++) await a.page.keyboard.press('Meta+z');
    assert.equal(await probe(a.page, (ed) => ed.text()), source, 'the document as it was');
    await settled();
  };

  const resize = (file: string, width: number, height: number): Promise<void> => resizeWindow(a, file, width, height);

  await follow(a.page);
  await resize(pageName(a.page), 1280, 800);

  const install = process.env.TEXFORGE_THEME_PICTURES_INSTALL;
  if (install) {
    const inUse = async (): Promise<string> => (JSON.parse(await readFile(path.join(work, 'user-data', 'settings.json'), 'utf8')) as { ui: { colorTheme: string } }).ui.colorTheme;
    const s = await open('open-settings', 'settings.html');
    await s.getByTestId('section-tab-themes').click();
    await a.path('open-file', path.resolve(install));
    await s.getByTestId('theme-install-file').click();
    await waitUntil('the theme installed', async () => (await s.getByTestId('theme-report').innerText()).startsWith('Installed'), 15_000);
    // a package's first theme is then in use; the one asked for is chosen from the View menu
    if (wanted && (await inUse()) !== wanted) {
      await a.clickMenu(`color-theme:${wanted}`);
      await waitUntil(`${wanted} in use`, async () => (await inUse()) === wanted, 5000);
    }
    t.diagnostic(`theme in use: ${await inUse()}`);
    await closeWindow(a, 'settings.html');
  }
  // the window before a project is open (in a theme, when one was installed)
  await shoot('welcome');

  await openProject(a, project, 'main.tex');
  await resize(pageName(a.page), 1280, 800);
  await settled();
  await a.clickMenu('zoom-fit-width');

  await select(at('\\section{Introduction}'));
  await top();
  await sleep(1500);
  await shoot('main');
  // the colours as computed, to set beside the theme's file (the editor lives in a shadow root)
  t.diagnostic(`colours: ${JSON.stringify(await a.page.getByTestId('editor-text').evaluate((el) => {
    const spans = [...el.querySelectorAll('span')];
    const of = (text: (s: string) => boolean): string | null => {
      const e = spans.find((s) => s.children.length === 0 && text(s.textContent ?? ''));
      return e ? getComputedStyle(e).color : null;
    };
    return {
      dark: matchMedia('(prefers-color-scheme: dark)').matches,
      background: getComputedStyle(el.closest('.cm-editor')!).backgroundColor,
      text: getComputedStyle(el).color,
      comment: of((s) => s.startsWith('%')),
      keyword: of((s) => s === '\\maketitle'),
      command: of((s) => s === '\\tableofcontents'),
      brace: of((s) => s === '{'),
      font: getComputedStyle(el).font,
    };
  }))}`);

  await a.clickMenu('cmd:typeset.show-log');
  await a.page.getByTestId('log-panel').waitFor({ state: 'visible' });
  await sleep(1500);
  // TeX writes the day and the time at the log's head: the same in every picture
  await a.page.getByTestId('log-panel').evaluate((panel) => {
    const walk = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const was = n.textContent ?? '';
      const now = was.replace(/\d{1,2} [A-Z]{3} \d{4} \d{1,2}:\d{2}/g, '1 JAN 2026 00:00').replace(/(format=\S+) \d{4}\.\d{1,2}\.\d{1,2}/g, '$1 2026.1.1');
      if (now !== was) n.textContent = now;
    }
  });
  await shoot('log');
  await a.clickMenu('cmd:typeset.show-log');

  await select(0);
  await top();
  await a.clickMenu('find-editor');
  await a.page.locator('.cm-search input[name="search"]').waitFor({ state: 'visible' });
  await a.page.keyboard.type('line');
  await a.page.keyboard.press('Enter');
  await sleep(1200);
  await shoot('search');
  const matchCase = a.page.locator('.cm-search input[name="case"]');
  await matchCase.check();
  await shoot('search-ticked');
  await matchCase.uncheck();
  await a.page.keyboard.press('Escape');

  // nothing selected, or Find in Project takes it for its words
  await select(0);
  await a.clickMenu('cmd:find.in-project');
  await sleep(500);
  await a.page.getByTestId('find-query').fill('compositor');
  const found = async (): Promise<void> => {
    await sleep(800);
    await waitUntil('the places found', async () => /searched in/.test((await a.page.getByTestId('find-summary').textContent()) ?? ''), 15_000);
    await a.page.getByTestId('find-summary').evaluate((e) => {
      e.textContent = (e.textContent ?? '').replace(/in \d+ ms/, 'in 1 ms');
    });
  };
  await found();
  await shoot('find-in-project');
  await a.page.getByTestId('find-case').check();
  await found();
  await shoot('find-ticked');
  await a.page.getByTestId('find-case').uncheck();
  await a.clickMenu('show-files');

  await select(at('d = (l + b)^2'));
  await centre(at('d = (l + b)^2'));
  await sleep(1500);
  await shoot('math');

  await select(at('\\ref{sec:history}', '\\ref{sec:'.length));
  await centre(at('\\ref{sec:history}', '\\ref{sec:'.length));
  await sleep(800);
  await a.page.keyboard.press('Control+Space');
  await a.page.locator('.cm-tooltip-autocomplete').waitFor({ state: 'visible', timeout: 15_000 });
  await sleep(600);
  await shoot('completion');
  await a.page.keyboard.press('Escape');

  // a space before \ref, which ChkTeX marks; a selection; a cursor beside a brace
  const tail = 'every line after it in the paragraph.';
  await select(at(tail, tail.length));
  await a.page.keyboard.insertText(' Compare Section \\ref{sec:boxes}.');
  await settled();
  const tailLine = source.slice(0, at(tail)).split('\n').length;
  await waitUntil('the lint mark', async () => (await probe(a.page, (ed) => ed.marked())).some((m) => m.line >= tailLine && m.line <= tailLine + 2), 20_000);
  const words = 'Look at a page of a well-made book';
  await select(at(words), at(words, words.length));
  const brace = await centre(at('\\label{sec:intro}', '\\label'.length));
  await a.page.keyboard.down('Meta');
  await a.page.mouse.click(brace.x - 1, brace.y);
  await a.page.keyboard.up('Meta');
  await a.page.mouse.move(2, 2);
  await sleep(1500);
  t.diagnostic(`marks: ${await a.page.locator('.cm-matchingBracket').count()} matching brackets, ${await a.page.locator('.cm-selectionBackground').count()} selection boxes, ${await a.page.locator('.cm-content .cm-lintRange').count()} lint marks`);
  await shoot('marks');
  // the mouse on the last mark in view, for its tooltip
  const mark = await a.page.getByTestId('editor-text').evaluate((el) => {
    const view = el.closest('.cm-scroller')!.getBoundingClientRect();
    const r = [...el.querySelectorAll('.cm-lintRange')].map((m) => m.getBoundingClientRect()).filter((m) => m.width > 0 && m.top >= view.top && m.bottom <= view.bottom).at(-1);
    return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
  });
  assert.ok(mark, 'a lint mark is in view');
  await a.page.mouse.move(mark.x, mark.y);
  await a.page.locator('.cm-tooltip-lint').waitFor({ state: 'visible', timeout: 10_000 });
  await shoot('tooltip');
  await a.page.mouse.move(2, 2);
  // a word of the text selected, its other places marked with it
  await select(at('and the lines seem', 'and the '.length), at('and the lines seem', 'and the line'.length));
  await shoot('matches');
  await select(0);
  await undo();

  await select(at('\\tableofcontents'));
  await a.page.keyboard.insertText('\\textbff{A} ');
  await settled();
  await waitUntil('a problem listed', async () => (await a.page.getByTestId('problem').count()) > 0, 60_000);
  await a.clickMenu('show-problems');
  await waitUntil('its fix', async () => (await a.page.getByTestId('problem-fix').count()) > 0, 30_000).catch(() => t.diagnostic('problems: no fix offered'));
  await centre(at('\\tableofcontents'));
  await sleep(1500);
  await shoot('problems');
  await a.clickMenu('show-files');
  await undo();

  await select(0);
  await top();
  await a.page.keyboard.press('Meta+Shift+P');
  await a.page.getByTestId('command-palette').waitFor({ state: 'visible' });
  await a.page.keyboard.type('wrap');
  await shoot('command-palette');
  await a.page.keyboard.press('Escape');

  const settings = await open('open-settings', 'settings.html');
  for (const [section, name] of [['editor', 'settings'], ['window', 'settings-window']] as const) {
    await settings.getByTestId(`section-tab-${section}`).click();
    await blur(settings);
    await shoot(name, settings);
  }
  // (a build without themes has no such section)
  if ((await settings.getByTestId('section-tab-themes').count()) > 0) {
    await settings.getByTestId('section-tab-themes').click();
    await blur(settings);
    await shoot('settings-themes', settings);
    const answer = process.env.TEXFORGE_THEME_PICTURES_MARKETPLACE;
    if (answer) {
      await a.app.evaluate((_e, body) => {
        (globalThis as unknown as Record<string, unknown>).texforgeMarketplaceSeam = () => ({ status: 200, body });
      }, await readFile(answer, 'utf8'));
      await settings.getByTestId('theme-search').fill('dracula');
      await settings.getByTestId('theme-search').press('Enter');
      await settings.locator('[data-testid="themes-found"] [data-extension]').first().waitFor({ state: 'visible', timeout: 10_000 });
      await blur(settings);
      await shoot('settings-themes-search', settings);
      await settings.getByTestId('theme-search').fill('');
    }
  }
  await closeWindow(a, 'settings.html');

  const projectSettings = await open('cmd:project.settings', 'project-settings.html', 'article');
  await blur(projectSettings);
  await shoot('project-settings', projectSettings);
  await closeWindow(a, 'project-settings.html');

  await a.clickMenu('cmd:insert.symbols');
  const palette = await follow(await childPage(a, 'palette.html'));
  await palette.getByTestId('palette-symbol').first().waitFor({ state: 'attached' });
  await shoot('symbols', palette);
  await a.clickMenu('cmd:insert.symbols');

  await a.clickMenu('cmd:insert.bibliography');
  const bib = await follow(await childPage(a, 'bib-panel.html'));
  const entries = bib.locator('[data-testid="bib-entry"]');
  await waitUntil('its entries', async () => (await entries.count()) === 3, 20_000);
  await entries.filter({ hasText: 'nash1950' }).click();
  await shoot('bibliography', bib);
  await a.clickMenu('cmd:insert.bibliography');

  const report = await open('cmd:help.report-problem', 'report.html');
  await blur(report);
  await shoot('report', report);
  await report.getByTestId('report-names').check();
  await blur(report);
  await shoot('report-ticked', report);
  await report.getByTestId('report-names').uncheck();
  await closeWindow(a, 'report.html');

  const help = await open('cmd:help.open', 'help.html');
  await sleep(800);
  await shoot('help', help);
  // the table of every setting: tables, code, links
  await help.evaluate(() => (location.hash = '#every-setting'));
  await shoot('help-settings', help);
  // what a search finds, in the side bar
  await help.getByTestId('help-search').fill('preview');
  await help.getByTestId('help-result').first().waitFor({ state: 'visible', timeout: 5000 });
  await blur(help);
  await shoot('help-search', help);
  await closeWindow(a, 'help.html');

  const docs = await open('cmd:help.package-docs', 'docs.html');
  await resize('docs.html', 720, 640);
  await docs.getByTestId('docs-name').fill(DOC_PACKAGE);
  await docs.getByTestId('docs-name').press('Enter');
  await docs.locator('#root[data-drawn="shown"]').waitFor({ state: 'attached', timeout: 20_000 });
  await blur(docs);
  await sleep(800);
  await shoot('docs', docs);
  await closeWindow(a, 'docs.html');

  // the bibliography file, one of its entries cited (in the document last, so that nothing else changes)
  await select(at('\\tableofcontents'));
  await a.page.keyboard.insertText('\\cite{nash1950} ');
  await settled();
  await a.page.locator('[data-testid="file-entry"][data-path="refs.bib"]').click();
  await waitUntil('refs.bib in the editor', async () => (await probe(a.page, (ed) => ed.file())) === 'refs.bib', 30_000);
  await a.clickMenu('show-outline');
  await a.page.getByTestId('bib-outline-cited').first().waitFor({ state: 'visible', timeout: 15_000 });
  await blur(a.page);
  await sleep(800);
  await shoot('bib-file');

  // the Snippets page, on the first of its files
  await a.clickMenu('cmd:scripts.edit');
  await a.page.getByTestId('snippets-box').waitFor();
  await blur(a.page);
  await shoot('snippets');
  await a.page.getByTestId('snippets-close').click();

  t.diagnostic(`${taken.length} pictures in ${out}: ${taken.join(' ')}`);
  const base = process.env.TEXFORGE_THEME_PICTURES_BASE;
  if (base) for (const name of taken) await compare(a, path.resolve(base), name, t);
}

describe('pictures of the windows', { skip: !PICTURES && 'TEXFORGE_THEME_PICTURES names no folder' }, () => {
  test('each window, for looking at', takePictures);
});

// ---------------------------------------------------------------- the tests

interface TestTheme {
  label: string;
  uiTheme: 'vs' | 'vs-dark';
  background: string;
  text: string;
  comment: string;
  command: string;
  /** More of VS Code's colours than the editor's two. */
  colors?: Record<string, string>;
}

// made-up themes, their colours unlike TeXforge's own
const NIGHT: TestTheme = { label: 'Test Night', uiTheme: 'vs-dark', background: '#102030', text: '#e0e4f0', comment: '#8899aa', command: '#66ddff' };
const DAY: TestTheme = { label: 'Test Day', uiTheme: 'vs', background: '#fdf6e3', text: '#334455', comment: '#887766', command: '#226688' };
const PLUM: TestTheme = { label: 'Test Plum', uiTheme: 'vs-dark', background: '#2a1030', text: '#f0e0f4', comment: '#aa88bb', command: '#ffaa66' };
// a light editor beside a dark side bar; its accent reads on the editor, and on the side bar only made lighter
const SIDE: TestTheme = { label: 'Test Side', uiTheme: 'vs', background: '#ffffff', text: '#1f2328', comment: '#6e7781', command: '#0550ae', colors: { 'sideBar.background': '#1b1f27', 'button.background': '#0969da' } };
const NIGHT_ID = 'texforge-test.pair/test-night';
const DAY_ID = 'texforge-test.pair/test-day';
const PLUM_ID = 'texforge-test.plum/test-plum';
const SIDE_ID = 'texforge-test.side/test-side';
// a name without a space to break it at, as long as a label may be
const LONG = `Test${'Long'.repeat(24)}`;
const LONG_ID = `file/${LONG.toLowerCase().slice(0, 48)}`;

/** The .vsix (a ZIP file) of an extension `texforge-test.<name>` with these colour themes. */
function vsix(name: string, themes: TestTheme[]): Buffer {
  const manifest = { publisher: 'texforge-test', name, version: '1.0.0', contributes: { themes: themes.map((t, i) => ({ label: t.label, uiTheme: t.uiTheme, path: `./themes/${i}.json` })) } };
  const files: Array<[string, unknown]> = [
    ['extension/package.json', manifest],
    ...themes.map((t, i): [string, unknown] => [`extension/themes/${i}.json`, {
      name: t.label,
      colors: { 'editor.background': t.background, 'editor.foreground': t.text, ...t.colors },
      tokenColors: [{ scope: 'comment', settings: { foreground: t.comment } }, { scope: 'support.function', settings: { foreground: t.command } }],
    }]),
  ];
  const data: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [file, value] of files) {
    const [named, plain] = [Buffer.from(file), Buffer.from(JSON.stringify(value))];
    const packed = deflateRawSync(plain);
    // the fields the local header and the directory's entry share: version, flags, method, date, sizes
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(8, 4);
    common.writeUInt32LE(crc32(plain), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(plain.length, 18);
    common.writeUInt16LE(named.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), common, named, packed]);
    const entry = Buffer.alloc(46);
    entry.write('PK\x01\x02');
    common.copy(entry, 6);
    entry.writeUInt32LE(offset, 42);
    data.push(local);
    directory.push(entry, named);
    offset += local.length;
  }
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...data, ...directory, end]);
}

const rgb = (hex: string): string => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;

/** WCAG's contrast of two colours as computed styles write them. */
function contrast(one: string, two: string): number {
  const luminance = (colour: string): number => {
    const [r, g, b] = colour.match(/[\d.]+/g)!.slice(0, 3).map((v) => (Number(v) / 255 <= 0.04045 ? Number(v) / 255 / 12.92 : ((Number(v) / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [lighter, darker] = [luminance(one), luminance(two)].sort((x, y) => y - x);
  return (lighter! + 0.05) / (darker! + 0.05);
}

/** An editor's background and text colours, and the colour of the span that holds `word`. */
const editorColours = (content: Locator, word = ''): Promise<{ background: string; text: string; word: string }> =>
  content.evaluate((el, w) => {
    const span = [...el.querySelectorAll('span')].find((s) => s.textContent === w);
    return { background: getComputedStyle(el.closest('.cm-editor')!).backgroundColor, text: getComputedStyle(el).color, word: w === '' ? '' : span ? getComputedStyle(span).color : `no ${w}` };
  }, word);

describe('VS Code colour themes', { skip: PICTURES !== '' && 'taking pictures' }, () => {
  let tmp = '';
  let userData = '';
  let project = '';
  let a: App;
  /** TeXforge's own look of each window open before the first theme: the page's and the window's. */
  const own = new Map<string, { page: string; window: string }>();

  const settingsFile = (): string => path.join(userData, 'settings.json');
  const settingsJson = async (): Promise<{ ui: { theme: string; colorTheme: string } }> => JSON.parse(await readFile(settingsFile(), 'utf8')) as never;
  const chosen = (id: string): Promise<void> => waitUntil(`ui.colorTheme ${id || 'empty'}`, async () => (await settingsJson()).ui.colorTheme === id, 10_000);
  const checked = (menuId: string): Promise<void> => waitUntil(`${menuId} checked`, async () => (await a.menuItem(menuId))?.checked === true, 5000);

  /** What a page shows: whether it has a theme's stylesheet, a theme's property, and the background painted. */
  const looks = (p: Page): Promise<{ themed: boolean; pane: string; background: string }> =>
    p.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      return { themed: root.getPropertyValue('--ed-themed').trim() === '1', pane: root.getPropertyValue('--bg-pane').trim().toLowerCase(), background: getComputedStyle(document.body).backgroundColor };
    });
  const windowBackgrounds = async (): Promise<Map<string, string>> =>
    new Map(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w): [string, string] => [new URL(w.webContents.getURL()).pathname.slice(1), w.getBackgroundColor().toLowerCase()])));
  const appearance = (): Promise<{ source: string; data: string | undefined }> =>
    a.app
      .evaluate(({ nativeTheme }) => nativeTheme.themeSource)
      .then(async (source) => ({ source, data: await a.page.evaluate(() => document.documentElement.dataset.theme) }));

  /** Waits for `got()` to be `want`, then asserts it, so that a failure says what was there instead. */
  async function becomes<T>(what: string, got: () => Promise<T>, want: T): Promise<void> {
    await waitUntil(what, async () => isDeepStrictEqual(await got(), want), 5000).catch(() => {});
    assert.deepStrictEqual(await got(), want, what);
  }

  /** Every open page in `theme`, and light or dark with it. */
  async function inTheme(theme: TestTheme): Promise<void> {
    const kind = theme.uiTheme === 'vs' ? 'light' : 'dark';
    for (const p of a.app.windows()) await becomes(`${theme.label} in ${pageName(p)}`, () => looks(p), { themed: true, pane: theme.background, background: rgb(theme.background) });
    await becomes(`${kind} windows`, appearance, { source: kind, data: kind });
  }

  /** The background of each open window itself, behind its page: seen while it opens or is resized. */
  async function behind(theme: TestTheme): Promise<void> {
    const want = Object.fromEntries(a.app.windows().map((p) => [pageName(p), theme.background]));
    await becomes(`${theme.label}’s background behind every window`, async () => Object.fromEntries(await windowBackgrounds()), want);
  }

  /** Every open page in TeXforge's own colours, light as ui.theme says. */
  async function inOwnColours(): Promise<void> {
    for (const p of a.app.windows()) {
      await waitUntil(`TeXforge’s own colours in ${pageName(p)}`, async () => {
        const l = await looks(p);
        const was = own.get(pageName(p));
        return !l.themed && (!was || l.background === was.page);
      }, 10_000);
    }
    await waitUntil('light windows', async () => (await appearance()).data === 'light' && (await appearance()).source === 'light', 5000);
  }

  /** The colours of the source as drawn: its text, a comment and a command. */
  const sourceColours = (): Promise<{ text: string; comment: string; command: string }> =>
    a.page.getByTestId('editor-text').evaluate((el) => {
      const of = (text: string): string => {
        const span = [...el.querySelectorAll('span')].find((s) => s.textContent === text);
        return span ? getComputedStyle(span).color : `no ${text}`;
      };
      return { text: getComputedStyle(el).color, comment: of('% a comment'), command: of('\\tableofcontents') };
    });

  async function themesSection(): Promise<Page> {
    const p = pagesAt(a, 'settings.html')[0] ?? (await openWindow(a, 'open-settings', 'settings.html'));
    await p.getByTestId('section-tab-themes').click();
    return p;
  }

  /** Nothing here needs a document typeset: the window's sessions are recorded as it asks, never started. */
  async function start(settings?: Record<string, unknown>): Promise<void> {
    a = await App.launch({ userData, ...(settings ? { settings } : {}) });
    await a.hold(['open']);
  }

  before(async () => {
    tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-themes-')));
    userData = path.join(tmp, 'user-data');
    project = path.join(tmp, 'paper');
    await mkdir(project);
    await writeFile(path.join(project, 'paper.tex'), '\\documentclass{article}\n\\begin{document}\n% a comment\n\\tableofcontents\nA few words.\n\\end{document}\n');
    await writeFile(path.join(project, 'refs.bib'), BIB);
    await writeFile(path.join(tmp, 'pair.vsix'), vsix('pair', [NIGHT, DAY]));
    await start({ editor: { spellcheck: false }, ui: { theme: 'light' } });
    await openProject(a, project, 'paper.tex');
  });

  after(async () => {
    await a?.close();
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  test('Install from File…: the package’s first theme is used at once in every open window', async () => {
    await openWindow(a, 'cmd:help.open', 'help.html');
    const s = await themesSection();
    const backgrounds = await windowBackgrounds();
    for (const p of a.app.windows()) own.set(pageName(p), { page: (await looks(p)).background, window: backgrounds.get(pageName(p))! });
    assert.deepEqual([...own.keys()].sort(), ['help.html', 'index.html', 'settings.html']);
    for (const p of a.app.windows()) assert.equal((await looks(p)).themed, false);

    await a.path('open-file', path.join(tmp, 'pair.vsix'));
    await s.getByTestId('theme-install-file').click();
    await chosen(NIGHT_ID);
    await inTheme(NIGHT);
    await behind(NIGHT);
    await waitUntil('the source in the theme’s colours', async () => (await sourceColours()).comment === rgb(NIGHT.comment), 5000);
    assert.deepEqual(await sourceColours(), { text: rgb(NIGHT.text), comment: rgb(NIGHT.comment), command: rgb(NIGHT.command) });
    assert.deepEqual((await readdir(path.join(userData, 'themes'))).sort(), ['texforge-test.pair~test-day.json', 'texforge-test.pair~test-night.json']);
    // the Themes part: TeXforge's own colours and the two, the first in use, and what was done said
    await waitUntil('the two listed', async () => (await s.getByTestId('themes-installed').locator('[data-theme-id]').count()) === 3, 5000);
    await waitUntil('in use', async () => /In use/.test(await s.locator(`[data-theme-id="${NIGHT_ID}"]`).innerText()), 5000);
    await waitUntil('said', async () => (await s.getByTestId('theme-report').innerText()) === 'Installed 2 themes; “Test Night” is in use.', 5000);
  });

  test('a window opened afterwards has the theme too', async () => {
    await openWindow(a, 'cmd:help.report-problem', 'report.html');
    await openWindow(a, 'cmd:project.settings', 'project-settings.html', 'paper');
    await inTheme(NIGHT);
  });

  test('…and the theme’s background behind it, as the windows that were open have', async () => {
    try {
      await behind(NIGHT);
    } finally {
      await closeWindow(a, 'report.html');
      await closeWindow(a, 'project-settings.html');
    }
  });

  test('View → Appearance lists the installed themes and chooses between them; Light ends the theme', async () => {
    assert.deepEqual(await a.menuItem(`color-theme:${NIGHT_ID}`), { label: 'Test Night', enabled: true, checked: true, accelerator: null });
    assert.deepEqual(await a.menuItem(`color-theme:${DAY_ID}`), { label: 'Test Day', enabled: true, checked: false, accelerator: null });
    for (const id of ['theme-system', 'theme-light', 'theme-dark']) assert.equal((await a.menuItem(id))?.checked, false, id);

    await a.clickMenu(`color-theme:${DAY_ID}`);
    await chosen(DAY_ID);
    await inTheme(DAY);
    await behind(DAY);
    await checked(`color-theme:${DAY_ID}`);
    assert.equal((await a.menuItem(`color-theme:${NIGHT_ID}`))?.checked, false);

    await a.clickMenu('theme-light');
    await chosen('');
    await inOwnColours();
    await checked('theme-light');
    assert.equal((await a.menuItem(`color-theme:${DAY_ID}`))?.checked, false);
    assert.equal((await settingsJson()).ui.theme, 'light');
  });

  test('the Settings window says that a theme decides light or dark; choosing Appearance there ends it', async () => {
    await a.clickMenu(`color-theme:${NIGHT_ID}`);
    await chosen(NIGHT_ID);
    await inTheme(NIGHT);
    const s = pagesAt(a, 'settings.html')[0]!;
    await s.getByTestId('section-tab-window').click();
    await waitUntil('the notice', async () => (await s.getByTestId('notice-ui.theme').count()) === 1, 5000);
    assert.match(await s.getByTestId('notice-ui.theme').innerText(), /“Test Night” is in use and decides light or dark/);
    assert.equal(await s.getByTestId('setting-ui.theme').inputValue(), 'light', 'the user’s own choice, kept');
    await s.getByTestId('setting-ui.theme').selectOption('dark');
    await chosen('');
    await waitUntil('TeXforge’s own dark', async () => (await appearance()).data === 'dark' && !(await looks(a.page)).themed, 5000);
    await waitUntil('the notice gone', async () => (await s.getByTestId('notice-ui.theme').count()) === 0, 5000);
    await s.getByTestId('setting-ui.theme').selectOption('light');
    await inOwnColours();
  });

  test('ui.colorTheme edited in settings.json by hand applies; one that is not installed is TeXforge’s own', async () => {
    const edit = async (colorTheme: string): Promise<void> => {
      const now = await settingsJson();
      now.ui.colorTheme = colorTheme;
      await writeFile(settingsFile(), JSON.stringify(now, null, 2));
    };
    // the app's own last change is in the file first: written after the edit, it would undo it
    await waitUntil('settings.json written', async () => (await settingsJson()).ui.theme === 'light', 5000);
    await edit(NIGHT_ID);
    await inTheme(NIGHT);
    await checked(`color-theme:${NIGHT_ID}`);
    await edit('nobody.nothing/absent');
    await inOwnColours();
    await checked('theme-light');
    await edit(DAY_ID);
    await inTheme(DAY);
    await edit('');
    await inOwnColours();
  });

  test('the Marketplace (its test seam): a search, then Install; the theme is used at once', async () => {
    const source = 'https://texforge-test.gallerycdn.vsassets.io/plum.vsix';
    const gallery = JSON.stringify({ results: [{ extensions: [{
      extensionName: 'plum',
      displayName: 'Test Plum Themes',
      publisher: { publisherName: 'texforge-test', displayName: 'Test Publisher' },
      tags: ['color-theme'],
      statistics: [{ statisticName: 'install', value: 1234 }],
      versions: [{ version: '1.0.0', files: [{ assetType: 'Microsoft.VisualStudio.Services.VSIXPackage', source }] }],
    }] }] });
    await a.app.evaluate((_e, [answer, packed]) => {
      const g = globalThis as unknown as Record<string, unknown> & { __requests: string[] };
      g.__requests = [];
      g.texforgeMarketplaceSeam = (url: string, _headers: unknown, body: string | null) => {
        g.__requests.push(`${body === null ? 'GET' : 'POST'} ${url}`);
        return { status: 200, body: body === null ? Buffer.from(packed!, 'base64') : answer };
      };
    }, [gallery, vsix('plum', [PLUM]).toString('base64')] as const);

    const s = await themesSection();
    await s.getByTestId('theme-search').fill('plum');
    await s.getByTestId('theme-search').press('Enter');
    const row = s.locator('[data-testid="themes-found"] [data-extension="texforge-test.plum"]');
    await row.waitFor({ timeout: 10_000 });
    assert.match(await row.innerText(), /Test Plum Themes\s+Test Publisher · 1\.2K installs/);
    await row.getByRole('button', { name: 'Install Test Plum Themes' }).click();
    await chosen(PLUM_ID);
    await inTheme(PLUM);
    await waitUntil('the row says In use', async () => (await row.getByRole('button').innerText()) === 'In use', 5000);
    await checked(`color-theme:${PLUM_ID}`);
    const query = 'POST https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery';
    assert.deepEqual(await a.app.evaluate(() => (globalThis as unknown as { __requests: string[] }).__requests), [query, query, `GET ${source}`]);
    await s.getByTestId('theme-search').fill('');
  });

  test('removing the theme in use brings back TeXforge’s own colours', async () => {
    const s = await themesSection();
    await s.locator(`[data-theme-id="${PLUM_ID}"]`).getByRole('button', { name: 'Remove Test Plum' }).click();
    await chosen('');
    await inOwnColours();
    await checked('theme-light');
    await waitUntil('gone from the menu', async () => (await a.menuItem(`color-theme:${PLUM_ID}`)) === null, 5000);
    assert.equal(existsSync(path.join(userData, 'themes', 'texforge-test.plum~test-plum.json')), false);
    await waitUntil('said', async () => (await s.getByTestId('theme-report').innerText()) === 'Removed “Test Plum”.', 5000);
  });

  test('after a theme each window has its own background again', async () => {
    assert.equal((await settingsJson()).ui.colorTheme, '');
    const now = await windowBackgrounds();
    assert.deepEqual(Object.fromEntries([...own.keys()].map((page) => [page, now.get(page)])), Object.fromEntries([...own].map(([page, was]) => [page, was.window])));
  });

  /** A row of the installed themes. */
  const row = (s: Page, id: string): Locator => s.locator(`[data-theme-id="${id}"]`);
  /** What has the keyboard: the button's key in the Themes part, or the field's test ID. */
  const focused = (p: Page): Promise<string | null> =>
    p.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['key'] ?? document.activeElement?.getAttribute('data-testid') ?? null);

  test('the keyboard stays on Use and goes to the search field after Remove; Escape empties the search; a long name wraps', async () => {
    const s = await themesSection();
    await resizeWindow(a, 'settings.html', 640, 520);
    await writeFile(path.join(tmp, 'long.json'), JSON.stringify({ name: LONG, type: 'dark', colors: { 'editor.background': PLUM.background, 'editor.foreground': PLUM.text } }));
    await s.evaluate(() => {
      const w = window as unknown as { __said: string[] };
      const report = document.querySelector('[data-testid="theme-report"]')!;
      w.__said = [];
      new MutationObserver(() => w.__said.push(report.textContent ?? '')).observe(report, { childList: true, characterData: true, subtree: true });
    });
    // the dialog cancelled: nothing was installed, and nothing was said to be
    await a.path('open-file', null);
    await s.getByTestId('theme-install-file').click();
    await sleep(500);
    await a.path('open-file', path.join(tmp, 'long.json'));
    await s.getByTestId('theme-install-file').click();
    await chosen(LONG_ID);
    await becomes('what was said', () => s.evaluate(() => (window as unknown as { __said: string[] }).__said), ['', 'Installing from file…', `Installed “${LONG}”.`]);

    // the name wraps, and ends where the buttons begin
    await row(s, LONG_ID).waitFor();
    const fit = await row(s, LONG_ID).evaluate((el) => {
      const label = el.querySelector('.label')!;
      return { lines: label.getClientRects().length, right: label.getBoundingClientRect().right, buttons: el.querySelector('.control')!.getBoundingClientRect().left };
    });
    assert.ok(fit.lines > 1 && fit.right <= fit.buttons, JSON.stringify(fit));

    const use = row(s, DAY_ID).getByRole('button', { name: 'Use Test Day' });
    await use.focus();
    await s.keyboard.press('Enter');
    await chosen(DAY_ID);
    await waitUntil('in use', async () => /In use/.test(await row(s, DAY_ID).innerText()), 5000);
    await becomes('the keyboard on the same button', () => focused(s), `use:${DAY_ID}`);
    assert.equal(await use.getAttribute('aria-disabled'), 'true');

    await row(s, LONG_ID).getByRole('button', { name: `Remove ${LONG}` }).focus();
    await s.keyboard.press('Enter');
    await waitUntil('said', async () => (await s.getByTestId('theme-report').innerText()) === `Removed “${LONG}”.`, 5000);
    await becomes('the keyboard in the search field', () => focused(s), 'theme-search');

    const search = s.getByTestId('theme-search');
    const listed = (): Promise<number> => s.getByTestId('themes-installed').locator('[data-theme-id]').count();
    await search.fill('night');
    await becomes('TeXforge’s own and the one that matches', listed, 2);
    await search.press('Escape');
    await becomes('the field emptied', () => search.inputValue(), '');
    await becomes('all listed', listed, 3);
    await search.press('Escape');
    assert.equal(pagesAt(a, 'settings.html').length, 1, 'the window stays');
    assert.equal(await focused(s), 'theme-search');
  });

  test('the one in use offers nothing and says so; a redraw says nothing twice and scrolls nowhere', async () => {
    const extension = (name: string, displayName: string): unknown => ({
      extensionName: name,
      displayName,
      publisher: { publisherName: 'texforge-test', displayName: 'Test Publisher' },
      tags: ['color-theme'],
      versions: [{ version: '1.0.0' }],
    });
    const gallery = JSON.stringify({ results: [{ extensions: [extension('pair', 'Test Pair'), extension('plum', 'Test Plum Themes')] }] });
    await a.app.evaluate((_e, answer) => {
      const g = globalThis as unknown as Record<string, unknown> & { __requests: string[] };
      g.__requests = [];
      g.texforgeMarketplaceSeam = (url: string, _headers: unknown, body: string | null) => (g.__requests.push(`${body === null ? 'GET' : 'POST'} ${url}`), { status: 200, body: answer });
    }, gallery);
    const s = await themesSection();
    await s.getByTestId('theme-search').fill('test');
    await s.getByTestId('theme-search').press('Enter');
    await becomes('how many', () => s.getByTestId('theme-search-status').innerText(), '2 themes found.');

    // DAY, one of the pair's, is in use
    const pair = s.locator('[data-testid="themes-found"] [data-extension="texforge-test.pair"]').getByRole('button');
    const offer = async (): Promise<Array<string | null>> => [await pair.innerText(), await pair.getAttribute('aria-disabled')];
    await becomes('the button of the one in use', offer, ['In use', 'true']);
    await pair.click({ force: true });
    await pair.focus();
    await s.locator('main').evaluate((main) => (main.scrollTop = 0));
    await s.evaluate(() => {
      const w = window as unknown as { __written: number };
      w.__written = 0;
      for (const id of ['theme-report', 'theme-search-status']) {
        new MutationObserver((changes) => (w.__written += changes.length)).observe(document.querySelector(`[data-testid="${id}"]`)!, { childList: true, characterData: true, subtree: true });
      }
    });
    await a.clickMenu(`color-theme:${NIGHT_ID}`); // the list is drawn again, from outside the window
    await waitUntil('NIGHT in use', async () => /In use/.test(await row(s, NIGHT_ID).innerText()), 5000);
    await sleep(500);
    assert.deepEqual(
      await s.evaluate(() => ({ written: (window as unknown as { __written: number }).__written, scrolled: document.querySelector('main')!.scrollTop })),
      { written: 0, scrolled: 0 },
    );
    assert.equal(await focused(s), 'install:texforge-test.pair');

    await a.clickMenu('theme-light');
    await becomes('offered again', offer, ['Installed', null]);
    const query = 'POST https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery';
    assert.deepEqual(await a.app.evaluate(() => (globalThis as unknown as { __requests: string[] }).__requests), [query], 'the button that was off asked for nothing');
    await s.getByTestId('theme-search').fill('');
  });

  test('a .bib file and the Snippets page are in the theme', async () => {
    await a.clickMenu(`color-theme:${NIGHT_ID}`);
    await chosen(NIGHT_ID);
    await inTheme(NIGHT);
    const file = async (name: string): Promise<void> => {
      await a.page.locator(`[data-testid="file-entry"][data-path="${name}"]`).click();
      await waitUntil(`${name} in the editor`, async () => (await probe(a.page, (ed) => ed.file())) === name, 30_000);
    };
    const colours = { background: rgb(NIGHT.background), text: rgb(NIGHT.text) };
    await file('refs.bib');
    await becomes('refs.bib, a field’s name as the theme’s support.function', () => editorColours(a.page.getByTestId('editor-text'), 'author'), { ...colours, word: rgb(NIGHT.command) });

    await a.clickMenu('cmd:scripts.edit');
    const box = a.page.getByTestId('snippets-box');
    await box.waitFor();
    await becomes('the Snippets page', () => box.evaluate((el) => getComputedStyle(el).backgroundColor), rgb(NIGHT.background));
    await becomes('its editor', () => editorColours(a.page.getByTestId('snippets-text')), { ...colours, word: '' });
    await a.page.getByTestId('snippets-close').click();
    await file('paper.tex');
  });

  test('a light theme with a dark side bar: what stands on the side bar reads there', async () => {
    const s = await themesSection();
    await writeFile(path.join(tmp, 'side.vsix'), vsix('side', [SIDE]));
    await a.path('open-file', path.join(tmp, 'side.vsix'));
    await s.getByTestId('theme-install-file').click();
    await chosen(SIDE_ID);
    await inTheme(SIDE);
    const colours = (el: Element): { on: string; text: string } => ({ on: getComputedStyle(el.closest('.sidebar, .side')!).backgroundColor, text: getComputedStyle(el).color });
    const sidebar = await a.page.getByTestId('sidebar').evaluate(colours);
    // the help's current topic is written in the accent
    const topic = await pagesAt(a, 'help.html')[0]!.locator('.contents li.current > a.topic-link').first().evaluate(colours);
    for (const [what, seen] of [['the side bar’s text', sidebar], ['the current help topic', topic]] as const) {
      assert.equal(seen.on, rgb(SIDE.colors!['sideBar.background']!), what);
      assert.ok(contrast(seen.text, seen.on) >= 4.5, `${what}: ${seen.text} on ${seen.on}`);
    }
  });

  test('after a restart the theme is still in use; a damaged file in the themes folder does not stop the start', async () => {
    await a.clickMenu(`color-theme:${NIGHT_ID}`);
    await chosen(NIGHT_ID);
    await a.close();
    const damaged = path.join(userData, 'themes', 'texforge-test.pair~damaged.json');
    await writeFile(damaged, '{ "texforgeTheme": 1, "id": ');

    await start();
    await inTheme(NIGHT);
    await checked(`color-theme:${NIGHT_ID}`);
    assert.equal((await a.menuItem(`color-theme:${DAY_ID}`))?.checked, false, 'the other theme is there');
    assert.equal(await a.menuItem('color-theme:texforge-test.pair/damaged'), null);
    assert.equal(await readFile(damaged, 'utf8'), '{ "texforgeTheme": 1, "id": ', 'left where it is');
    await openProject(a, project, 'paper.tex');
    await waitUntil('the source in the theme’s colours', async () => (await sourceColours()).comment === rgb(NIGHT.comment), 5000);
  });

  test('…and the window made at the start has the theme’s background behind its page', async () => {
    await behind(NIGHT);
  });
});
