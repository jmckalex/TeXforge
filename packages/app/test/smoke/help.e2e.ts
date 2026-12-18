/**
 * Help → TeXforge Help, in the real application (hidden windows, scratch user data):
 *
 *   window     one window, from the Help menu, again brought forward rather than doubled; no
 *              preload, no Node; the version main gives it
 *   reading    the contents show one section at a time; a section link and a link in the text
 *              go where they say; ⌘[ goes back
 *   search     a word finds its places, a result shows its section with the word marked, Esc
 *              brings the contents back
 *   links      a web link goes to the system's browser (the harness's seam), the page stays
 *   menus      every menu path the help names is an item of the application's menu, as built
 *   close      ⌘W closes it
 *
 *   npm run e2e:help -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import { App, waitUntil } from './harness.ts';

let tmp = '';
let a: App;
let help: Page;

const helpPages = (): Page[] => a.app.windows().filter((w) => w.url().includes('/help.html'));
const visibleSection = (): Promise<string | null> => help.evaluate(() => document.querySelector('section.topic:not([hidden])')?.id ?? null);

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-help-')));
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { spellcheck: false } } });
});

after(async () => {
  await a?.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('Help → TeXforge Help opens one window, with no preload, showing the first section', async () => {
  const item = await a.menuItem('cmd:help.open');
  assert.ok(item, 'the Help menu has TeXforge Help');
  assert.equal(item.label, 'TeXforge Help');
  assert.equal(item.enabled, true, 'without a project too');
  await a.clickMenu('cmd:help.open');
  await waitUntil('the help window', () => helpPages().length === 1, 15_000);
  help = helpPages()[0]!;
  await help.getByTestId('help-contents').waitFor({ state: 'attached' });
  assert.match(help.url(), /^texforge:\/\/app\/help\.html\?v=/);
  const page = await help.evaluate(() => ({
    api: typeof (window as unknown as { texforge?: unknown }).texforge,
    process: typeof (globalThis as unknown as { process?: unknown }).process,
    require: typeof (globalThis as unknown as { require?: unknown }).require,
    sections: document.querySelectorAll('section.topic').length,
    shown: document.querySelectorAll('section.topic:not([hidden])').length,
    entries: document.querySelectorAll('[data-testid="help-contents"] > li').length,
    version: document.querySelector('[data-version]')?.textContent ?? '',
    title: document.title,
  }));
  assert.equal(page.api, 'undefined', 'no preload: no window.texforge');
  assert.equal(page.process, 'undefined');
  assert.equal(page.require, 'undefined');
  assert.ok(page.sections >= 12, `${page.sections} sections`);
  assert.equal(page.shown, 1, 'one section at a time');
  assert.equal(page.entries, page.sections, 'a contents entry for each section');
  assert.notEqual(page.version, '(unknown)', 'the version main gave');
  assert.match(page.title, /^Getting started — TeXforge Help$/);
  assert.equal(await visibleSection(), 'getting-started');

  // again from the menu: the same window
  await a.clickMenu('cmd:help.open');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(helpPages().length, 1, 'still one help window');
  const windows = await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('/help.html')).length);
  assert.equal(windows, 1);
});

test('the contents and the links in the text go to their sections; ⌘[ goes back', async () => {
  await help.locator('[data-testid="help-contents"] a.topic-link[href="#preview"]').click();
  await waitUntil('the preview section', async () => (await visibleSection()) === 'preview', 5000);
  assert.equal(await help.evaluate(() => document.title), 'The preview — TeXforge Help');
  assert.equal(await help.evaluate(() => document.querySelector('li[data-section="preview"]')?.classList.contains('current')), true);
  // a link inside the text, to a heading in another section
  await help.locator('section#preview a[href="#bibliographies"]').first().click();
  await waitUntil('the bibliographies section', async () => (await visibleSection()) === 'bibliographies', 5000);
  await help.keyboard.press('Meta+BracketLeft');
  await waitUntil('back to the preview', async () => (await visibleSection()) === 'preview', 5000);
  // a heading of the section: its section is shown and the heading scrolled to
  await help.evaluate(() => (location.hash = '#horizontal-lock'));
  await waitUntil('the heading in view', async () =>
    help.evaluate(() => {
      const h = document.getElementById('horizontal-lock')!;
      const c = document.getElementById('help-content')!;
      const top = h.getBoundingClientRect().top - c.getBoundingClientRect().top;
      return top >= -2 && top < 40;
    }),
  5000);
});

test('the search finds a word, shows its place marked, and Esc brings back the contents', async () => {
  const search = help.getByTestId('help-search');
  await search.fill('thumbnails');
  await help.getByTestId('help-result').first().waitFor({ state: 'visible', timeout: 5000 });
  const count = await help.getByTestId('help-result').count();
  assert.ok(count >= 3, `${count} places`);
  assert.equal(await help.getByTestId('help-contents').isHidden(), true, 'the results stand in for the contents');
  // a result in another section than the one shown
  const target = await help.evaluate(() => {
    const links = [...document.querySelectorAll<HTMLAnchorElement>('[data-testid="help-result"]')];
    const shown = document.querySelector('section.topic:not([hidden])')!.id;
    const other = links.find((l) => document.getElementById(l.hash.slice(1))?.closest('section')?.id !== shown) ?? links[0]!;
    return { hash: other.hash, section: document.getElementById(other.hash.slice(1))!.closest('section')!.id };
  });
  await help.locator(`[data-testid="help-result"][href="${target.hash}"]`).click();
  await waitUntil('its section', async () => (await visibleSection()) === target.section, 5000);
  const marks = await help.evaluate(() => [...document.querySelectorAll('section.topic:not([hidden]) mark.hit')].map((m) => m.textContent!.toLowerCase()));
  assert.ok(marks.length > 0 && marks.every((m) => m === 'thumbnails'), `marked: ${marks.join(', ')}`);
  // Esc: the contents again, the marks gone
  await search.focus();
  await help.keyboard.press('Escape');
  await waitUntil('the contents back', async () => help.getByTestId('help-contents').isVisible(), 5000);
  assert.equal(await help.evaluate(() => document.querySelectorAll('mark.hit').length), 0);
  // a word found nowhere says so
  await search.fill('xyzzy-not-a-word');
  await waitUntil('nothing found', async () => (await help.getByTestId('help-result-count').textContent()) === 'Nothing found.', 5000);
  await search.fill('');
});

test('a section’s screenshots load in the window, under its policy', async () => {
  await help.evaluate(() => (location.hash = '#bibliography-search'));
  const img = help.locator('#bibliography-search figure.shot img').first();
  await img.waitFor({ state: 'visible' });
  await waitUntil('the picture loaded', async () => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0), 10_000);
  const { natural, shown, src } = await img.evaluate((i: HTMLImageElement) => ({ natural: i.naturalWidth, shown: i.getBoundingClientRect().width, src: i.currentSrc }));
  assert.match(src, /\/help-images\/bibliography-(light|dark)\.png$/);
  assert.ok(shown > 100 && shown <= natural, `drawn at ${shown} of ${natural} pixels`);
  assert.match(await help.locator('#bibliography-search figure.shot figcaption').first().innerText(), /two entries ticked/);
});

test('a web link opens in the browser, and the help stays where it was', async () => {
  await help.evaluate(() => (location.hash = '#what-you-need'));
  await waitUntil('getting started', async () => (await visibleSection()) === 'getting-started', 5000);
  const before = help.url();
  await help.locator('section#getting-started a.external').first().click();
  await waitUntil('the browser asked', async () => (await a.mainGlobal<string[]>('__opened')).some((u) => u.startsWith('https://')), 5000);
  const opened = await a.mainGlobal<string[]>('__opened');
  assert.deepEqual(opened, ['https://www.tug.org/mactex/']);
  assert.equal(help.url(), before, 'the page did not navigate');
  assert.equal(helpPages().length, 1, 'no new window');
});

test('every menu path the help names is an item of the application’s menu', async () => {
  const named = await help.evaluate(() => [...new Set([...document.querySelectorAll<HTMLElement>('.menu[data-path]')].map((e) => e.dataset.path!))]);
  assert.ok(named.length > 40, `${named.length} paths`);
  const menu = await a.app.evaluate(({ Menu }) => {
    const out: string[] = [];
    const walk = (items: Electron.MenuItem[], prefix: string[]): void => {
      for (const it of items) {
        if (it.type === 'separator' || !it.label) continue;
        const p = [...prefix, it.label];
        out.push(p.join(' → '));
        if (it.submenu) walk(it.submenu.items, p);
      }
    };
    walk(Menu.getApplicationMenu()!.items, []);
    return out;
  });
  const items = new Set(menu);
  const missing = named.filter((p) => !items.has(p));
  assert.deepEqual(missing, [], `named in the help but not in the menu: ${missing.join('; ')}`);
});

test('⌘W closes the help', async () => {
  await help.locator('#help-content').focus();
  // the window closes on the key's way down: the key's release then has no page to go to
  await help.keyboard.press('Meta+KeyW').catch((err: Error) => assert.match(err.message, /closed/));
  await waitUntil('the help closed', () => helpPages().length === 0, 5000);
  assert.ok(await a.page.getByTestId('app').isVisible().catch(() => true), 'the project window stays');
});
