/**
 * The Settings and Project Settings windows, in the real application (hidden windows, scratch user
 * data; the harness records what would open in another program):
 *
 *   welcome      Project Settings… is greyed out without a project
 *   settings     ⌘, opens the Settings window, with its own preload, one section at a time chosen
 *                in a side bar (a vertical tab list: the keys, the first section at the first
 *                opening, the last one shown when it opens again, a section with a refused value
 *                marked when another is shown); a change is written to
 *                settings.json at once, keeping what the window does not know, and applies in the
 *                project window; a value it refuses is shown and not saved; an edit of the file by
 *                hand shows in the window; patterns for citation keys refused in plain words, or
 *                saved with their examples following; Open settings.json opens the file; Saved
 *                Typesetting says what the cache takes, and Clear empties it (through the core)
 *   project      Project Settings… edits .texforge.toml one key at a time, keeping its comments: the
 *                engine and the main document, and the window's session follows (the sessions it
 *                asks for are recorded, not started: nothing is typeset); a value it refuses is
 *                shown and not saved; an edit by hand shows; Project → Wrap → Fill Column… shows
 *                the Wrapping section, the keyboard at the fill column
 *   programs     shell escape: each value written into .texforge.toml, its comment kept, and the
 *                session follows; full is only asked for, and nothing is granted or asked meanwhile;
 *                Allow Programs… beside it asks main's own question (Don't Allow grants nothing;
 *                Allow grants, Stop Allowing Programs takes it back); no control, and nothing the
 *                page can send, grants programs or writes a key that would
 *
 *   index style  the main index's makeindex style, in [build]: written, and the session follows; a
 *                path out of the project is refused and not saved; emptied, the key goes
 *   engines      a document's own engine, in [engines]: written with the comments kept, that document
 *                typeset with it and the other with its own; a rename in the file list moves the key
 *   engine menu  Typeset → Engine: XeLaTeX for the document shown writes its entry, the status bar,
 *                the session and Project Settings follow; Automatic takes the entry out again
 *
 *   npm run e2e:settings -w @texforge/app
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import { App, sleep, waitUntil } from './harness.ts';

let tmp = '';
let userData = '';
let project = '';
let a: App;

const TOML = '# Settings for the moon base\n[wrap]\nmode = "fill"   # as the others write\n';

const pagesAt = (page: string): Page[] => a.app.windows().filter((w) => !w.isClosed() && w.url().endsWith(`/${page}`));
const settingsFile = (): Promise<Record<string, unknown>> => readFile(path.join(userData, 'settings.json'), 'utf8').then((t) => JSON.parse(t) as Record<string, unknown>);
const toml = (): Promise<string> => readFile(path.join(project, '.texforge.toml'), 'utf8');
const attr = (p: Page, testId: string, name: string): Promise<string | null> => p.getByTestId(testId).first().getAttribute(name);

async function openWindow(menuId: string, page: string, title?: string): Promise<Page> {
  await a.clickMenu(menuId, title);
  await waitUntil(page, () => pagesAt(page).length === 1, 15_000);
  const p = pagesAt(page)[0]!;
  await p.locator('#root[data-ready]').waitFor({ state: 'attached', timeout: 15_000 });
  return p;
}

/** Each section shown in turn: none runs off the side of the window (its size holds the side bar and the widest section). */
async function fitsEach(p: Page): Promise<void> {
  const scroller = p.locator('main');
  for (const tab of await p.locator('[role=tab]').all()) {
    await tab.click();
    const [wide, room] = await scroller.evaluate((m) => [m.scrollWidth, m.clientWidth]);
    assert.ok(wide! <= room!, `${await tab.textContent()}: ${wide} wide in ${room}`);
  }
}

/** The sections shown (one, with the side bar). */
const shownSections = (p: Page): Promise<string[]> => p.locator('[role=tabpanel]:not([hidden])').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset['section']!));

/** Show the section that holds the setting or line `id`, by its title in the side bar, as a person would. */
async function reveal(p: Page, id: string): Promise<void> {
  const section = await p
    .locator(`[data-setting="${id}"], [data-note="${id}"]`)
    .first()
    .evaluate((el) => el.closest<HTMLElement>('[role=tabpanel]')!.dataset['section']!);
  await p.getByTestId(`section-tab-${section}`).click();
}

/** Type a value into a field and leave it (Return), as a person would. */
async function enter(p: Page, id: string, value: string): Promise<void> {
  await reveal(p, id);
  const field = p.getByTestId(`setting-${id}`);
  await field.fill(value);
  await field.press('Enter');
  await field.blur();
}

const opens = async (): Promise<Array<{ main: string; engine: string; settings: { nativePrograms?: boolean; shellEscape: string; indexStyle?: string } }>> =>
  (await a.log()).filter((r) => r.dir === 'out' && r.type === 'open').map((r) => r.m as never);

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-settings-')));
  userData = path.join(tmp, 'user-data');
  project = path.join(tmp, 'moonbase');
  await mkdir(path.join(project, 'chapters'), { recursive: true });
  await writeFile(path.join(project, 'moonbase.tex'), '\\documentclass{article}\n\\begin{document}\nThe moon base.\n\\input{chapters/orbits}\n\\end{document}\n');
  await writeFile(path.join(project, 'letter.tex'), '\\documentclass{letter}\n\\begin{document}\nA letter.\n\\end{document}\n');
  await writeFile(path.join(project, 'chapters', 'orbits.tex'), 'Orbits.\n');
  await writeFile(path.join(project, '.texforge.toml'), TOML);
  a = await App.launch({ userData, settings: { editor: { spellcheck: false }, myNote: 'kept by hand' } });
  // nothing here needs a document typeset: the window's sessions are recorded as it asks for them
  // (which document, which engine), and never started
  await a.hold(['open']);
});

after(async () => {
  await a?.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('welcome: Project Settings… is greyed out without a project; then the project opens', async () => {
  const item = await a.menuItem('cmd:project.settings');
  assert.ok(item, 'the Project menu has Project Settings…');
  assert.equal(item.label, 'Project Settings…');
  assert.equal(item.enabled, false, 'not for the welcome screen');
  await a.path('open-folder', project);
  await a.clickMenu('open-folder');
  await waitUntil('the project open', async () => (await a.page.title()) === 'moonbase — TeXforge', 60_000);
  await waitUntil('a pdfLaTeX session asked for', async () => (await opens()).some((o) => o.main === 'moonbase.tex' && o.engine === 'pdflatex'), 60_000);
  await waitUntil('the menu follows', async () => (await a.menuItem('cmd:project.settings'))?.enabled === true, 5000);
});

test('Settings…: ⌘,; a change goes to settings.json and the project window at once; a refused value is shown and not saved; a hand edit shows', async () => {
  // a saved session of another document in the data folder (userData on a Mac): 3 MB, with its manifest (one without is a half-made entry, removed by the next save)
  const entry = path.join(userData, 'typeset-cache', 'ab'.repeat(16));
  const sha = 'cd'.repeat(32);
  await mkdir(entry, { recursive: true });
  await writeFile(path.join(entry, `${sha}.ck`), new Uint8Array(3_000_000));
  const manifest = { format: 2, key: 'ef'.repeat(32), root: '/elsewhere', main: 'main.tex', engine: 'pdflatex', now: 1735732800, dateRead: null, saved: Date.now(), pages: 1, total: 3_000_000, state: { file: `state-${sha}.bin`, sha256: sha, size: 1, raw: 1 }, nodes: [{ file: `${sha}.ck`, sha256: sha, size: 3_000_000, parent: null, memory: 4096 }] };
  await writeFile(path.join(entry, 'manifest.json'), JSON.stringify(manifest));
  const item = await a.menuItem('open-settings');
  assert.ok(item, 'Settings… is in the menu');
  assert.equal(item.label, 'Settings…');
  assert.match(item.accelerator ?? '', process.platform === 'darwin' ? /^Cmd\+,$/ : /^Ctrl\+,$/);
  const p = await openWindow('open-settings', 'settings.html');
  const shape = await p.evaluate(() => ({
    api: typeof (window as unknown as { settingsWindow?: unknown }).settingsWindow,
    texforge: typeof (window as unknown as { texforge?: unknown }).texforge,
    process: typeof (globalThis as unknown as { process?: unknown }).process,
    sections: [...document.querySelectorAll('section h2')].map((h) => h.textContent),
    labelled: [...document.querySelectorAll('[data-setting]')].every((c) => document.querySelector(`label[for="${c.id}"]`) !== null),
    title: document.title,
  }));
  assert.equal(shape.api, 'object', 'its own preload');
  assert.equal(shape.texforge, 'undefined', 'not the project window’s API');
  assert.equal(shape.process, 'undefined');
  const titles = ['Editor', 'Wrapping', 'Window', 'Themes', 'AI Side Bar', 'Snippets and Scripts', 'Notes', 'Bibliography Files', 'Lint (ChkTeX)', 'Saved Typesetting', 'AI Assistant', 'General'];
  assert.deepEqual(shape.sections, titles);
  assert.equal(shape.labelled, true, 'every control has its label');
  assert.equal(shape.title, 'Settings');
  assert.equal(await p.getByTestId('setting-tree.choice').count(), 0, 'tree.choice is not offered');

  // one section at a time, chosen in the side bar (a vertical tab list); the first at the first opening
  const bar = await p.evaluate(() => {
    const list = document.querySelector('[role=tablist]')!;
    const tabs = [...list.querySelectorAll<HTMLElement>('[role=tab]')];
    return {
      orientation: list.getAttribute('aria-orientation'),
      titles: tabs.map((t) => t.textContent),
      selected: tabs.filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.textContent),
      tabbable: tabs.filter((t) => t.tabIndex === 0).length,
      paired: tabs.every((t) => document.getElementById(t.getAttribute('aria-controls')!)?.getAttribute('aria-labelledby') === t.id),
      focused: document.activeElement?.id,
      left: list.getBoundingClientRect().right <= document.querySelector('main')!.getBoundingClientRect().left,
    };
  });
  assert.equal(bar.orientation, 'vertical');
  assert.deepEqual(bar.titles, titles);
  assert.deepEqual(bar.selected, ['Editor']);
  assert.equal(bar.tabbable, 1, 'one stop for Tab');
  assert.equal(bar.paired, true, 'each tab labels its section');
  assert.equal(bar.focused, 'tab-editor', 'the keyboard starts in the side bar');
  assert.equal(bar.left, true, 'the side bar on the left');
  assert.deepEqual(await shownSections(p), ['editor']);
  // Up and Down, Home and End
  await p.keyboard.press('ArrowDown');
  assert.deepEqual(await shownSections(p), ['wrap']);
  assert.equal(await p.evaluate(() => document.activeElement?.id), 'tab-wrap');
  await p.keyboard.press('End');
  assert.deepEqual(await shownSections(p), ['general']);
  await p.keyboard.press('ArrowDown');
  assert.deepEqual(await shownSections(p), ['general'], 'the end stops');
  await p.keyboard.press('Home');
  assert.deepEqual(await shownSections(p), ['editor']);
  // Tab goes on into the section shown
  await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => document.activeElement?.closest<HTMLElement>('[role=tabpanel]')?.dataset['section']), 'editor');
  // a section chosen shows from its top
  const scroller = p.getByTestId('settings-form');
  const scrolled = await scroller.evaluate((m) => {
    m.scrollTop = m.scrollHeight;
    return m.scrollTop;
  });
  assert.ok(scrolled > 0, 'Editor is taller than the window');
  await p.getByTestId('section-tab-window').click();
  assert.deepEqual(await shownSections(p), ['window']);
  assert.equal(await scroller.evaluate((m) => m.scrollTop), 0);
  assert.equal(await attr(p, 'section-tab-window', 'aria-selected'), 'true');
  assert.equal(await attr(p, 'section-tab-editor', 'aria-selected'), 'false');
  await fitsEach(p);
  // the same window again
  await a.clickMenu('open-settings');
  await sleep(300);
  assert.equal(pagesAt('settings.html').length, 1);

  // a number: written at once, applied in the project window
  assert.equal(await p.getByTestId('setting-editor.fontSize').inputValue(), '13');
  await enter(p, 'editor.fontSize', '17');
  await waitUntil('settings.json says 17', async () => ((await settingsFile()).editor as { fontSize: number }).fontSize === 17, 5000);
  await waitUntil('the project window uses 17', async () => (await attr(a.page, 'statusbar', 'data-font-size')) === '17', 5000);
  const written = await settingsFile();
  assert.equal(written.myNote, 'kept by hand', 'an entry the window does not know is kept');
  assert.equal(written.version, 1);
  // a switch and a choice
  await reveal(p, 'ui.toolbar');
  await p.getByTestId('setting-ui.toolbar').uncheck();
  await waitUntil('toolbar off in the file', async () => ((await settingsFile()).ui as { toolbar: boolean }).toolbar === false, 5000);
  await waitUntil('the menu follows', async () => (await a.menuItem('cmd:view.toolbar'))?.label === 'Show Toolbar', 5000);
  await p.getByTestId('setting-ui.toolbar').check();
  await reveal(p, 'editor.keymap');
  await p.getByTestId('setting-editor.keymap').selectOption('emacs');
  await waitUntil('emacs keys in the window', async () => (await attr(a.page, 'statusbar', 'data-keymap')) === 'emacs', 5000);
  await p.getByTestId('setting-editor.keymap').selectOption('default');

  // refused: shown beside the field, not saved
  await enter(p, 'editor.fontSize', '99');
  await waitUntil('the reason shown', async () => (await p.getByTestId('error-editor.fontSize').isVisible()) === true, 5000);
  assert.equal(await p.getByTestId('error-editor.fontSize').innerText(), 'Enter a number from 6 to 72.');
  assert.equal(await p.getByTestId('setting-editor.fontSize').getAttribute('aria-invalid'), 'true');
  assert.equal(await p.getByTestId('setting-editor.fontSize').inputValue(), '99', 'what was typed stays to be mended');
  await sleep(300);
  assert.equal(((await settingsFile()).editor as { fontSize: number }).fontSize, 17, 'not saved');
  assert.equal(await attr(a.page, 'statusbar', 'data-font-size'), '17');
  await enter(p, 'editor.fontFamily', '"Menlo"; color: red');
  await waitUntil('the font refused', async () => (await p.getByTestId('error-editor.fontFamily').isVisible()) === true, 5000);
  assert.equal(await p.getByTestId('error-editor.fontFamily').innerText(), 'This cannot contain ;.');
  // another section shown: the refused values stay, the section's title marked
  await p.getByTestId('section-tab-general').click();
  assert.equal(await attr(p, 'section-tab-editor', 'data-mark'), 'error');
  assert.match((await p.getByTestId('section-tab-editor').textContent()) ?? '', /not saved/);
  assert.equal(await attr(p, 'section-tab-general', 'data-mark'), null);
  assert.equal(await p.getByTestId('setting-editor.fontSize').inputValue(), '99');
  // mended: saved, the mark gone
  await enter(p, 'editor.fontSize', '15');
  await waitUntil('15 saved', async () => ((await settingsFile()).editor as { fontSize: number }).fontSize === 15, 5000);
  await waitUntil('the mark gone', async () => (await p.getByTestId('error-editor.fontSize').isVisible()) === false, 5000);
  assert.equal(await p.getByTestId('setting-editor.fontSize').getAttribute('aria-invalid'), null);
  await enter(p, 'editor.fontFamily', '');
  await waitUntil('the font mended', async () => (await p.getByTestId('error-editor.fontFamily').isVisible()) === false, 5000);
  assert.equal(await attr(p, 'section-tab-editor', 'data-mark'), null, 'the title unmarked');
  await sleep(300);

  // the file edited by hand: the window shows it
  const now = await settingsFile();
  (now.editor as Record<string, unknown>).fontSize = 21;
  (now.ui as Record<string, unknown>).theme = 'dark';
  await writeFile(path.join(userData, 'settings.json'), JSON.stringify(now, null, 2));
  await waitUntil('the window shows 21', async () => (await p.getByTestId('setting-editor.fontSize').inputValue()) === '21', 10_000);
  assert.equal(await p.getByTestId('setting-ui.theme').inputValue(), 'dark');
  await reveal(p, 'ui.theme');
  await p.getByTestId('setting-ui.theme').selectOption('system');

  // citation keys: a pattern refused in plain words; one accepted, and the examples follow it
  const examples = (): Promise<string> => p.getByTestId('note-bib-key-examples').locator('.note-text').innerText();
  await reveal(p, 'bib.keyPattern');
  assert.equal(await examples(), 'quill2019theory, ortiz2021grammar, vandijk2023shared');
  await enter(p, 'bib.keyPattern', '%A %y');
  await waitUntil('the pattern refused', async () => (await p.getByTestId('error-bib.keyPattern').isVisible()) === true, 5000);
  assert.equal(await p.getByTestId('error-bib.keyPattern').innerText(), 'A key cannot hold a space.');
  await enter(p, 'bib.keyPatternManyAuthors', '%A/%z');
  await waitUntil('the variable refused', async () => (await p.getByTestId('error-bib.keyPatternManyAuthors').isVisible()) === true, 5000);
  assert.match(await p.getByTestId('error-bib.keyPatternManyAuthors').innerText(), /^%z is not a variable\./);
  assert.equal(((await settingsFile()).bib as { keyPattern: string }).keyPattern, '%a%y%t', 'not saved');
  await enter(p, 'bib.keyPattern', '%A:%y');
  await enter(p, 'bib.keyPatternTwoAuthors', '%A/%B:%y');
  await enter(p, 'bib.keyPatternManyAuthors', '%A/etal:%y');
  await waitUntil('the patterns saved', async () => (({ keyPattern, keyPatternTwoAuthors, keyPatternManyAuthors }: Record<string, unknown>) => JSON.stringify({ keyPattern, keyPatternTwoAuthors, keyPatternManyAuthors }))((await settingsFile()).bib as Record<string, unknown>) === JSON.stringify({ keyPattern: '%A:%y', keyPatternTwoAuthors: '%A/%B:%y', keyPatternManyAuthors: '%A/etal:%y' }), 5000);
  await waitUntil('the examples follow', async () => (await examples()) === 'Quill:2019, Ortiz/Lind:2021, VanDijk/etal:2023', 5000);
  // the window hears that the last one was saved after the new form arrives
  await waitUntil('the title unmarked', async () => (await attr(p, 'section-tab-bib', 'data-mark')) === null, 5000);

  // saved typesetting: what it takes, and Clear (the core empties the folder); the switch writes the file
  await p.getByTestId('section-tab-saved').click();
  assert.equal(await p.getByTestId('note-saved-typesetting-size').locator('.note-text').innerText(), '3 MB, in TeXforge’s data folder.');
  await p.getByTestId('action-saved-typesetting-size').click();
  await waitUntil('the saved session gone', async () => !existsSync(entry), 10_000);
  await waitUntil('the window says so', async () => (await p.getByTestId('note-saved-typesetting-size').locator('.note-text').innerText()) === 'nothing, in TeXforge’s data folder.', 10_000);
  await p.getByTestId('setting-savedTypesetting.enabled').uncheck();
  await waitUntil('saved typesetting off in the file', async () => ((await settingsFile()).savedTypesetting as { enabled: boolean }).enabled === false, 5000);
  await p.getByTestId('setting-savedTypesetting.enabled').check();

  // the file itself
  await p.getByTestId('settings-open-file').click();
  await waitUntil('settings.json opened', async () => (await a.mainGlobal<string[]>('__opened')).includes(path.join(userData, 'settings.json')), 5000);

  // ⌘W closes it
  await p.getByTestId('setting-savedTypesetting.sizeLimitMB').focus();
  await p.keyboard.press('Meta+KeyW').catch((err: Error) => assert.match(err.message, /closed/));
  await waitUntil('closed', () => pagesAt('settings.html').length === 0, 5000);

  // opened again: the section shown last, its title for the keyboard (remembered while the app runs, not saved)
  const again = await openWindow('open-settings', 'settings.html');
  assert.deepEqual(await shownSections(again), ['saved']);
  assert.equal(await again.evaluate(() => document.activeElement?.id), 'tab-saved');
  assert.equal(JSON.stringify(await settingsFile()).includes('"saved"'), false, 'nothing about it in settings.json');
  await again.evaluate(() => (window as unknown as { settingsWindow: { close(): void } }).settingsWindow.close());
  await waitUntil('closed again', () => pagesAt('settings.html').length === 0, 5000);
});

test('Project Settings…: the engine and the main document go into .texforge.toml, its comments kept, and the session follows; refused values; a hand edit shows', async () => {
  const p = await openWindow('cmd:project.settings', 'project-settings.html', 'moonbase');
  const shape = await p.evaluate(() => ({
    api: typeof (window as unknown as { projectSettings?: unknown }).projectSettings,
    settingsWindow: typeof (window as unknown as { settingsWindow?: unknown }).settingsWindow,
    sections: [...document.querySelectorAll('section h2')].map((h) => h.textContent),
    title: document.title,
  }));
  assert.equal(shape.api, 'object');
  assert.equal(shape.settingsWindow, 'undefined', 'not the Settings window’s API');
  assert.deepEqual(shape.sections, ['Document', 'Wrapping', 'Typesetting', 'Notes', 'Programs and Files']);
  assert.equal(shape.title, 'moonbase — Project Settings');
  // the same side bar as Settings, the first section at the first opening
  assert.deepEqual(await p.locator('[role=tab]').allTextContents(), ['Document', 'Wrapping', 'Typesetting', 'Notes', 'Programs and Files']);
  assert.deepEqual(await shownSections(p), ['project']);
  await fitsEach(p);
  await p.getByTestId('section-tab-project').click();
  assert.equal(await p.getByTestId('setting-wrap.mode').inputValue(), 'fill');
  const mains = await p.getByTestId('setting-project.main').locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  assert.deepEqual(mains, ['', 'letter.tex', 'moonbase.tex'], 'the project’s documents, not its parts');

  // the engine
  await p.getByTestId('setting-project.engine').selectOption('lualatex');
  await waitUntil('engine in the file', async () => (await toml()).includes('engine = "lualatex"'), 5000);
  assert.equal(await toml(), `${TOML}\n[project]\nengine = "lualatex"\n`, 'the rest of the file as it was');
  await waitUntil('the session follows', async () => (await attr(a.page, 'status-engine', 'data-engine')) === 'lualatex', 15_000);
  await waitUntil('a LuaLaTeX session', async () => (await opens()).some((o) => o.main === 'moonbase.tex' && o.engine === 'lualatex'), 15_000);

  // the main document
  await p.getByTestId('setting-project.main').selectOption('letter.tex');
  await waitUntil('main in the file', async () => (await toml()).includes('main = "letter.tex"'), 5000);
  assert.equal(await toml(), `${TOML}\n[project]\nengine = "lualatex"\nmain = "letter.tex"\n`);
  await waitUntil('the window typesets letter.tex', async () => (await attr(a.page, 'status-engine', 'data-document')) === 'letter.tex', 15_000);
  await waitUntil('a session for letter.tex', async () => (await opens()).some((o) => o.main === 'letter.tex' && o.engine === 'lualatex'), 15_000);

  // back to what TeXforge finds: the keys go, the comments stay
  await p.getByTestId('setting-project.engine').selectOption('');
  await waitUntil('engine gone', async () => !(await toml()).includes('engine ='), 5000);
  await waitUntil('pdfLaTeX again', async () => (await attr(a.page, 'status-engine', 'data-engine')) === 'pdflatex', 15_000);

  // refused: shown, not written
  const before = await toml();
  await enter(p, 'wrap.column', '0');
  await waitUntil('the reason shown', async () => (await p.getByTestId('error-wrap.column').isVisible()) === true, 5000);
  assert.equal(await p.getByTestId('error-wrap.column').innerText(), 'Enter a whole number, 1 or more.');
  assert.equal(await toml(), before);
  await enter(p, 'wrap.column', '66');
  await waitUntil('66 written', async () => (await toml()).includes('column = 66'), 5000);
  assert.equal(await toml(), before.replace('mode = "fill"   # as the others write\n', 'mode = "fill"   # as the others write\ncolumn = 66\n'));

  // edited by hand: the window shows it; "off", soft wrap's earlier name, shows as soft wrap
  await writeFile(path.join(project, '.texforge.toml'), (await toml()).replace('mode = "fill"', 'mode = "sentence"'));
  await waitUntil('the window shows sentence', async () => (await p.getByTestId('setting-wrap.mode').inputValue()) === 'sentence', 10_000);
  await writeFile(path.join(project, '.texforge.toml'), (await toml()).replace('mode = "sentence"', 'mode = "off"'));
  await waitUntil('the window shows soft wrap', async () => (await p.getByTestId('setting-wrap.mode').inputValue()) === 'soft', 10_000);
  assert.deepEqual(await p.getByTestId('setting-wrap.mode').locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value)), ['', 'fill', 'sentence', 'soft']);
  await writeFile(path.join(project, '.texforge.toml'), (await toml()).replace('mode = "off"', 'mode = "sentence"'));
  await waitUntil('sentence again', async () => (await p.getByTestId('setting-wrap.mode').inputValue()) === 'sentence', 10_000);

  // Project → Wrap → Fill Column…: the window at the Wrapping section, the keyboard at the fill column
  await p.getByTestId('section-tab-project').click();
  assert.deepEqual(await shownSections(p), ['project']);
  await a.clickMenu('wrap-column');
  await waitUntil('the fill column focused', async () => (await p.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['setting'] ?? null)) === 'wrap.column', 5000);
  assert.deepEqual(await shownSections(p), ['wrap']);
  assert.equal(await attr(p, 'section-tab-wrap', 'aria-selected'), 'true');
  assert.equal(await p.getByTestId('setting-wrap.column').isVisible(), true);

  // Open .texforge.toml: in the project window's editor
  await p.getByTestId('project-settings-open-file').click();
  const tab = (): Promise<string | null> => a.page.getByTestId('editor-text').evaluate((el) => (el as unknown as { texforgeEditor: { file(): string | null } }).texforgeEditor.file());
  await waitUntil('the file in a tab', async () => (await tab()) === '.texforge.toml', 5000);
});

test('Project Settings…: shell escape is written like any key and grants nothing; Allow Programs… asks main’s own question; nothing else grants', async () => {
  const p = pagesAt('project-settings.html')[0] ?? (await openWindow('cmd:project.settings', 'project-settings.html', 'moonbase'));
  const grants = path.join(userData, 'shell-escape-grants.json');
  const granted = async (): Promise<string[]> => Object.keys(JSON.parse(await readFile(grants, 'utf8').catch(() => '{"grants":{}}')).grants ?? {});
  const asked = async (): Promise<number> => (await a.prompts()).filter((x) => x.purpose === 'trust-programs').length;
  const promptsBefore = (await a.prompts()).length;
  const noteText = (): Promise<string> => p.getByTestId('note-programs').locator('.note-text').innerText();
  const last = async () => (await opens()).at(-1)!.settings;
  // the programs line says how it is allowed; its one button is main's own command
  await p.getByTestId('section-tab-permissions').click();
  assert.equal(await noteText(), 'This project may not run programs on your computer.');
  assert.match(await p.getByTestId('note-programs').innerText(), /Project → Allow Programs for This Project…/);
  assert.equal(await p.getByTestId('note-programs').locator('input, select').count(), 0);
  assert.equal(await p.getByTestId('action-programs').innerText(), 'Allow Programs…');
  assert.equal(await p.getByTestId('note-outside').locator('input, select, button').count(), 0, 'files outside: shown only');
  assert.deepEqual((await p.locator('button:not([role=tab])').allTextContents()).sort(), ['Allow Programs…', 'Help', 'Open .texforge.toml']);

  // every control, every value: nothing granted, nothing asked
  const controls = await p.locator('[data-setting]').evaluateAll((els) => els.map((e) => ({ id: (e as HTMLElement).dataset.setting!, tag: e.tagName, type: (e as HTMLInputElement).type, options: e.tagName === 'SELECT' ? [...(e as HTMLSelectElement).options].map((o) => o.value) : [] })));
  assert.ok(controls.length >= 10, `${controls.length} controls`);
  for (const c of controls) {
    assert.doesNotMatch(c.id, /program|grant|allow|trust|outside/i);
    await reveal(p, c.id);
    const field = p.getByTestId(`setting-${c.id}`);
    if (c.tag === 'SELECT') {
      for (const o of c.options) {
        assert.doesNotMatch(o, /allow|grant|trust/i, `${c.id} offers ${o}`);
        await field.selectOption(o);
        await sleep(60);
      }
      await field.selectOption('');
    } else {
      await enter(p, c.id, c.type === 'number' ? '5' : 'tikzpicture');
      await enter(p, c.id, '');
    }
  }
  await sleep(500);
  assert.deepEqual(await granted(), [], 'no grant stored');
  assert.equal((await a.prompts()).length, promptsBefore, 'nothing asked');

  // shell escape: each value into the file, the comment kept; the session follows; full is only asked for
  const shell = p.getByTestId('setting-build.shell-escape');
  await reveal(p, 'build.shell-escape');
  assert.deepEqual(await shell.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value)), ['', 'off', 'restricted', 'full']);
  const before = await toml();
  assert.doesNotMatch(before, /shell-escape/);
  for (const [v, session] of [['off', 'off'], ['restricted', 'restricted'], ['full', 'restricted']] as const) {
    await shell.selectOption(v);
    await waitUntil(`${v} in the file`, async () => (await toml()).includes(`shell-escape = "${v}"`), 5000);
    assert.equal(await toml(), `${before}\n[build]\nshell-escape = "${v}"\n`, 'the rest of the file as it was');
    assert.match(await toml(), /^# Settings for the moon base\n/);
    if (v !== 'full') await waitUntil(`a session with ${session}`, async () => (await last()).shellEscape === session, 15_000);
    assert.equal((await last()).shellEscape, session);
    assert.equal((await last()).nativePrograms, false);
  }
  await sleep(300);
  assert.deepEqual(await granted(), [], 'asking for full grants nothing');
  assert.equal((await a.prompts()).length, promptsBefore, 'and asks nothing');
  await waitUntil('the row says why', async () => (await p.getByTestId('notice-build.shell-escape').count()) === 1, 5000);
  assert.equal(await p.getByTestId('notice-build.shell-escape').innerText(), 'Programs stay restricted until you allow this project to run them.');

  // Allow Programs… beside it: main's own question; Don't Allow (the default) grants nothing
  const allow = p.getByTestId('action-build.shell-escape');
  assert.equal(await allow.innerText(), 'Allow Programs…');
  await allow.click();
  await waitUntil('asked', async () => (await asked()) === 1, 5000);
  const q = (await a.prompts()).find((x) => x.purpose === 'trust-programs')!;
  assert.equal(q.buttons[q.defaultId], 'Don’t Allow');
  assert.match(q.detail ?? '', /run programs on this computer with your own permissions/);
  await sleep(500);
  assert.deepEqual(await granted(), []);
  assert.equal(await noteText(), 'This project may not run programs on your computer.');
  assert.equal(await p.getByTestId('notice-build.shell-escape').count(), 1);
  assert.equal((await last()).nativePrograms, false);

  // Allow: the grant, by main, outside the project; full now applies; Stop Allowing Programs takes it back
  await a.answer('trust-programs', 0);
  await p.getByTestId('section-tab-permissions').click();
  await p.getByTestId('action-programs').click();
  await waitUntil('allowed', async () => (await granted()).length === 1, 10_000);
  assert.deepEqual(await granted(), [project]);
  await waitUntil('a session with full', async () => (await last()).shellEscape === 'full' && (await last()).nativePrograms === true, 15_000);
  await waitUntil('the window says so', async () => (await noteText()) === 'This project may run programs on your computer.', 5000);
  assert.equal(await p.getByTestId('notice-build.shell-escape').count(), 0);
  assert.equal(await p.getByTestId('action-programs').innerText(), 'Stop Allowing Programs');
  await a.answer('trust-programs', null);
  await p.getByTestId('action-programs').click();
  await waitUntil('taken back', async () => (await granted()).length === 0, 10_000);
  await waitUntil('restricted again', async () => (await last()).shellEscape === 'restricted' && (await last()).nativePrograms === false, 15_000);
  await waitUntil('the row says why again', async () => (await p.getByTestId('notice-build.shell-escape').count()) === 1, 5000);
  assert.equal(await asked(), 2, 'asked once for each Allow');

  // emptied: the key goes, and its table with it
  await reveal(p, 'build.shell-escape');
  await shell.selectOption('');
  await waitUntil('shell escape gone', async () => !(await toml()).includes('shell-escape'), 5000);
  assert.equal(await toml(), before);

  // what the page itself could send, past the form
  const sent = await p.evaluate(async () => {
    const api = (window as unknown as { projectSettings: { set(id: string, v: unknown): Promise<{ ok: boolean }>; action(id: string): Promise<void> } }).projectSettings;
    const out: boolean[] = [];
    for (const [id, v] of [['build.shell-escape', 'unrestricted'], ['build.native-programs', 'true'], ['build.nativePrograms', true], ['build.outside', '/'], ['project.trusted', 'true'], ['allow-programs', true]] as const) out.push((await api.set(id, v)).ok);
    for (const id of ['grant-programs', 'stop-programs', 'allow-outside', '']) await api.action(id);
    return out;
  });
  assert.deepEqual(sent, [false, false, false, false, false, false]);
  await sleep(500);
  const text = await toml();
  assert.doesNotMatch(text, /native|trust|outside|allow|grant/i);
  assert.equal(text, before, 'nothing written');
  assert.deepEqual(await granted(), [], 'no grant stored');
  assert.equal(await asked(), 2, 'nothing else asked');
  assert.equal(await noteText(), 'This project may not run programs on your computer.');
});

test('Project Settings…: the index style goes into [build] and the session gets it; a path out of the project is refused and not saved', async () => {
  const p = pagesAt('project-settings.html')[0] ?? (await openWindow('cmd:project.settings', 'project-settings.html', 'moonbase'));
  const field = p.getByTestId('setting-build.index-style');
  const last = async () => (await opens()).at(-1)!.settings;
  assert.equal(await field.inputValue(), '');
  assert.equal(await field.getAttribute('placeholder'), 'the document’s style, else none');
  const before = await toml();
  assert.doesNotMatch(before, /index-style|\[build\]/);

  await enter(p, 'build.index-style', 'styles/house.ist');
  await waitUntil('in the file', async () => (await toml()).includes('index-style = "styles/house.ist"'), 5000);
  assert.equal(await toml(), `${before}\n[build]\nindex-style = "styles/house.ist"\n`, 'the rest of the file as it was');
  await waitUntil('a session with it', async () => (await last()).indexStyle === 'styles/house.ist', 15_000);

  // refused: shown, not written
  await enter(p, 'build.index-style', '../shared/house.ist');
  await waitUntil('the reason shown', async () => (await p.getByTestId('error-build.index-style').isVisible()) === true, 5000);
  assert.equal(await p.getByTestId('error-build.index-style').innerText(), 'Enter a file name, such as house.ist, or a path inside the project’s folder with “/”.');
  await sleep(300);
  assert.equal(await toml(), `${before}\n[build]\nindex-style = "styles/house.ist"\n`);
  assert.equal((await last()).indexStyle, 'styles/house.ist');

  // emptied: the key goes, its table with it, and the session has none
  await enter(p, 'build.index-style', '');
  await waitUntil('gone', async () => (await toml()) === before, 5000);
  await waitUntil('a session without it', async () => (await last()).indexStyle === undefined, 15_000);
});

test('Project Settings…: a document’s own engine goes into [engines], comments kept; that document is typeset with it, the other keeps its own; a rename in the file list moves the key', async () => {
  const p = pagesAt('project-settings.html')[0] ?? (await openWindow('cmd:project.settings', 'project-settings.html', 'moonbase'));
  const engineOf = async (): Promise<[string | null, string | null]> => [await attr(a.page, 'status-engine', 'data-document'), await attr(a.page, 'status-engine', 'data-engine')];
  const open = async (rel: string): Promise<void> => {
    await a.path('open-file', path.join(project, rel));
    await a.clickMenu('open-file');
    await waitUntil(`${rel} typeset`, async () => (await engineOf())[0] === rel, 15_000);
  };
  const before = await toml();
  assert.match(before, /^# Settings for the moon base\n/);
  assert.doesNotMatch(before, /\[engines\]/);

  // a row for each document, As the project first
  const row = p.getByTestId('setting-engines:letter.tex');
  await reveal(p, 'engines:letter.tex');
  assert.equal(await row.inputValue(), '');
  assert.equal(await p.getByTestId('setting-engines:moonbase.tex').inputValue(), '');
  assert.equal(await row.locator('option').first().innerText(), 'As the project: from the document');
  await row.selectOption('lualatex');
  await waitUntil('the entry in the file', async () => (await toml()).includes('"letter.tex" = "lualatex"'), 5000);
  assert.equal(await toml(), `${before}\n[engines]\n"letter.tex" = "lualatex"\n`, 'the rest of the file, comments included, as it was');

  // each document with its own engine: moonbase.tex as before, letter.tex with LuaLaTeX
  await open('moonbase.tex');
  await waitUntil('moonbase.tex with pdfLaTeX', async () => (await engineOf())[1] === 'pdflatex', 15_000);
  await open('letter.tex');
  await waitUntil('letter.tex with LuaLaTeX', async () => (await engineOf())[1] === 'lualatex', 15_000);
  assert.match((await attr(a.page, 'status-engine', 'title')) ?? '', /^letter\.tex: LuaLaTeX \(from \.texforge\.toml, for this file\)/);
  await waitUntil('a LuaLaTeX session for letter.tex', async () => (await opens()).some((o) => o.main === 'letter.tex' && o.engine === 'lualatex'), 15_000);
  assert.ok((await opens()).some((o) => o.main === 'moonbase.tex' && o.engine === 'pdflatex'), 'and a pdfLaTeX one for moonbase.tex');
  await open('moonbase.tex');
  assert.equal((await engineOf())[1], 'pdflatex', 'the other document keeps its own');
  await open('letter.tex');

  // renamed in the file list: the key follows, and so does the document's engine
  await a.clickMenu('show-files');
  const entry = a.page.locator('.sb-entry[data-path="letter.tex"]');
  await entry.waitFor({ timeout: 10_000 });
  await entry.focus();
  await a.page.keyboard.press('Enter');
  // the file list's own field (the Rename dialog's has the same test id)
  const input = a.page.getByTestId('sidebar-files').getByTestId('rename-input');
  await input.waitFor();
  await a.page.keyboard.type('note');
  await a.page.keyboard.press('Enter');
  await waitUntil('the key moved', async () => (await toml()).includes('"note.tex" = "lualatex"'), 10_000);
  assert.equal(await toml(), `${before}\n[engines]\n"note.tex" = "lualatex"\n`);
  await waitUntil('note.tex typeset with LuaLaTeX', async () => JSON.stringify(await engineOf()) === JSON.stringify(['note.tex', 'lualatex']), 15_000);
  await waitUntil('a LuaLaTeX session for note.tex', async () => (await opens()).some((o) => o.main === 'note.tex' && o.engine === 'lualatex'), 15_000);
  assert.ok(!(await opens()).some((o) => o.main === 'note.tex' && o.engine !== 'lualatex'), 'never another engine for it');
  await waitUntil('the window’s row follows', async () => (await p.getByTestId('setting-engines:note.tex').count()) === 1, 10_000);
  assert.equal(await p.getByTestId('setting-engines:note.tex').inputValue(), 'lualatex');
  assert.equal(await p.getByTestId('setting-engines:letter.tex').count(), 0);
});

test('Typeset → Engine: XeLaTeX for the document shown writes its entry, the status bar, session and Project Settings follow; Automatic takes it out', async () => {
  const p = pagesAt('project-settings.html')[0] ?? (await openWindow('cmd:project.settings', 'project-settings.html', 'moonbase'));
  const engineOf = async (): Promise<string> => JSON.stringify([await attr(a.page, 'status-engine', 'data-document'), await attr(a.page, 'status-engine', 'data-engine')]);
  const item = (e: string): ReturnType<App['menuItem']> => a.menuItem(`cmd:typeset.engine-${e}`);
  const checked = async (): Promise<string[]> => {
    const out: string[] = [];
    for (const e of ['automatic', 'pdflatex', 'lualatex', 'xelatex', 'latex', 'pdftex', 'luatex', 'xetex']) if ((await item(e))?.checked) out.push(e);
    return out;
  };
  await a.path('open-file', path.join(project, 'moonbase.tex'));
  await a.clickMenu('open-file');
  await waitUntil('moonbase.tex with pdfLaTeX', async () => (await engineOf()) === '["moonbase.tex","pdflatex"]', 15_000);
  await waitUntil('the menu follows the document', async () => (await item('automatic'))?.label === 'Automatic: pdfLaTeX' && (await checked()).join() === 'automatic', 10_000);
  assert.deepEqual(await item('xelatex'), { label: 'XeLaTeX', enabled: true, checked: false, accelerator: null });
  assert.equal((await item('xetex'))?.label, 'XeTeX (plain TeX)');
  const before = await toml();
  assert.doesNotMatch(before, /moonbase\.tex"? =/);
  const opened = (await opens()).length;

  // XeLaTeX: the one entry written, the rest of the file as it was
  await a.clickMenu('cmd:typeset.engine-xelatex', 'moonbase');
  await waitUntil('the status bar says XeLaTeX', async () => (await engineOf()) === '["moonbase.tex","xelatex"]', 15_000);
  const line = '"moonbase.tex" = "xelatex"\n';
  assert.equal(await toml(), before.includes('[engines]') ? `${before}${line}` : `${before}\n[engines]\n${line}`);
  assert.match((await attr(a.page, 'status-engine', 'title')) ?? '', /^moonbase\.tex: XeLaTeX \(from \.texforge\.toml, for this file\)/);
  await waitUntil('a XeLaTeX session for moonbase.tex', async () => (await opens()).slice(opened).some((o) => o.main === 'moonbase.tex' && o.engine === 'xelatex'), 15_000);
  await waitUntil('XeLaTeX checked; Automatic still says what it would be', async () => (await checked()).join() === 'xelatex' && (await item('automatic'))?.label === 'Automatic: pdfLaTeX', 10_000);
  await waitUntil('Project Settings shows it', async () => (await p.getByTestId('setting-engines:moonbase.tex').inputValue()) === 'xelatex', 10_000);

  // Automatic: the entry taken out, the file as it was before
  const again = (await opens()).length;
  await a.clickMenu('cmd:typeset.engine-automatic', 'moonbase');
  await waitUntil('the status bar says pdfLaTeX', async () => (await engineOf()) === '["moonbase.tex","pdflatex"]', 15_000);
  assert.equal(await toml(), before);
  assert.match((await attr(a.page, 'status-engine', 'title')) ?? '', /^moonbase\.tex: pdfLaTeX \(from the default\)/);
  await waitUntil('a pdfLaTeX session for moonbase.tex again', async () => (await opens()).slice(again).some((o) => o.main === 'moonbase.tex' && o.engine === 'pdflatex'), 15_000);
  await waitUntil('Automatic checked', async () => (await checked()).join() === 'automatic', 10_000);
  await waitUntil('Project Settings shows As the project', async () => (await p.getByTestId('setting-engines:moonbase.tex').inputValue()) === '', 10_000);
});
