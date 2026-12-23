/**
 * The side bars' panels in the real app, headless (docs/11 §5 "Panels"): six panels, four places.
 *
 *   at first   five panels left top, AI right top with its own tab row
 *   menus      each panel moved by its tab's menu (its place greyed) and by View → Move Panel
 *   dragging   targets shown and marked; a release moves; Esc and a release elsewhere change nothing
 *   kept       a name being typed, open folders, scroll places, a search, the AI's answer and input
 *   commands   Find in Project, View → Notes, Problems, Outline and Files where those panels are
 *   layout     everything on one side, the divider, a window of 900 × 500, a narrow side bar
 *   saved      a second window, a restart, settings.json
 *
 * HOME is a folder of the run's own, PATH holds no model program, and the AI panel's server is a
 * small one of this file's own: nothing leaves this Mac.
 *
 * Pictures, not checked: TEXFORGE_PANEL_PICTURES=<folder> takes them in light and, with
 * TEXFORGE_PANEL_PICTURES_THEME=<.vsix or theme file>, in that colour theme. With
 * TEXFORGE_PANEL_PICTURES_PREFIX=before only the arrangement of the first day is taken, so that the
 * version before the panels could be moved can be pictured with the same steps.
 *
 * TEXFORGE_PANEL_OLD_APP=<the built app folder of that version> starts it with the settings.json
 * that these tests leave, to see that it says nothing about it and keeps what is new to it.
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import http, { type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

import type { Locator, Page } from 'playwright-core';

import { App, REPO, sleep, waitUntil } from './harness.ts';

const PICTURES = process.env.TEXFORGE_PANEL_PICTURES ?? '';
const PICTURE_THEME = process.env.TEXFORGE_PANEL_PICTURES_THEME ?? '';
const PICTURE_PREFIX = process.env.TEXFORGE_PANEL_PICTURES_PREFIX ?? 'after';
const OLD_APP = process.env.TEXFORGE_PANEL_OLD_APP ?? '';

const PANELS = ['files', 'outline', 'problems', 'search', 'notes', 'ai'] as const;
const PLACES = ['left-top', 'left-bottom', 'right-top', 'right-bottom'] as const;
type Place = (typeof PLACES)[number];
const TITLES: Record<Place, string> = { 'left-top': 'Left Side Bar, Top', 'left-bottom': 'Left Side Bar, Bottom', 'right-top': 'Right Side Bar, Top', 'right-bottom': 'Right Side Bar, Bottom' };
const FIVE = 'files* outline problems search notes';
/** `ui` as at first, for the settings api: a test starts from here. */
const FIRST = {
  panelPlaces: { files: 'left-top', outline: 'left-top', problems: 'left-top', search: 'left-top', notes: 'left-top', ai: 'right-top' },
  sidebarTab: 'files',
  sidebar: true,
  rightSidebar: true,
  aiBar: false,
  aiInFront: true,
  sidebarWidth: 230,
  aiBarWidth: 340,
  sidebarSplit: 0.5,
  rightSidebarSplit: 0.5,
  split: 0.5,
  swapped: false,
};

// ---------------------------------------------------------------- the model server

type Reply = (res: ServerResponse) => void | Promise<void>;

/** One event of an answer, as OpenAI-compatible servers stream it. */
const chunk = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

const replies: Reply[] = [];
const server = http.createServer((req, res) => {
  const json = (status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.url === '/v1/models') return json(200, { data: [{ id: 'tiny-chat' }] });
  if (req.url === '/v1/models/status') return json(200, { models: [{ id: 'tiny-chat', loaded: true, model_type: 'llm' }] });
  if (req.url !== '/v1/chat/completions') return json(404, { error: { message: 'not here' } });
  req.on('data', () => undefined);
  req.on('end', () => {
    const reply = replies.shift();
    if (!reply) return json(500, { error: { message: 'the test has nothing to answer' } });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.flushHeaders();
    void reply(res);
  });
});

// ---------------------------------------------------------------- the run's folders and the app

let tmp = '';
let home = '';
let url = '';

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-panels-e2e-')));
  home = path.join(tmp, 'home');
  await mkdir(home);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(tmp, { recursive: true, force: true });
});

/** The settings the app starts with; `ui` is merged over the light theme. */
const settings = (ui: Record<string, unknown> = {}): Record<string, unknown> => ({
  editor: { autosave: 'off', spellcheck: false },
  ui: { theme: 'light', ...ui },
  ai: { backend: 'openai', omlx: false, address: url, model: 'tiny-chat', claudePath: path.join(home, 'no-claude') },
});

/** The app with PATH and HOME of the run's own. */
function launch(userData: string, start?: Record<string, unknown>, args: string[] = [], main?: string): Promise<App> {
  return App.launch({ userData, ...(start ? { settings: start } : {}), ...(main ? { main } : {}), warmFormats: true, args, env: { PATH: ['/usr/bin', '/bin'].join(path.delimiter), HOME: home } });
}

/**
 * A document with sections and many subsections, a note, a bibliography, a file to rename and a
 * folder of forty files; `broken` gives it a TeX error for the Problems list.
 */
async function paper(name: string, broken = false): Promise<string> {
  const dir = path.join(tmp, name);
  await cp(path.join(REPO, 'corpus', 'article'), dir, { recursive: true });
  await rm(path.join(dir, 'manifest.json'), { force: true });
  const main = path.join(dir, 'main.tex');
  const remarks = Array.from({ length: 30 }, (_, i) => `\\subsection{Remark ${i + 1}}\nBoxes and glue.`).join('\n\n');
  const source = (await readFile(main, 'utf8'))
    .replace('\\section{Setting by hand}', `% TODO: compare with the 1981 paper\n\\section{Setting by hand}${broken ? '\n\\nosuchmacro' : ''}`)
    .replace('\\end{document}', `${remarks}\n\\end{document}`);
  await writeFile(main, source);
  await writeFile(path.join(dir, 'extra.tex'), '% a file to rename\n');
  await mkdir(path.join(dir, 'chapters'));
  for (let i = 1; i <= 40; i++) await writeFile(path.join(dir, 'chapters', `chapter-${String(i).padStart(2, '0')}.tex`), '% a chapter\n');
  await writeFile(path.join(dir, 'refs.bib'), '@article{knuth, author = {Knuth, Donald E. and Plass, Michael F.}, title = {Breaking Paragraphs into Lines}, year = {1981}}\n');
  return dir;
}

// ---------------------------------------------------------------- the window

// the editor's probe: the function is this file's own, never data
const compose = (body: string): ((...x: unknown[]) => unknown) => new Function('el', 'x', body) as (...x: unknown[]) => unknown;
const probe = <T>(p: Page, fn: (ed: EditorProbe, arg: never) => T, arg?: unknown): Promise<T> =>
  p.getByTestId('editor-text').evaluate(compose(`return (${fn.toString()})(el.texforgeEditor, x);`) as (el: Element, x: unknown) => T, arg) as Promise<T>;

interface EditorProbe {
  file(): string;
  text(): string;
  pos(line: number, column: number): number;
  select(anchor: number, head?: number): void;
}

async function openProject(a: App, folder: string, file = 'main.tex'): Promise<void> {
  await a.path('open-folder', folder);
  await a.clickMenu('open-folder');
  await waitUntil(`${file} in the editor`, async () => (await probe(a.page, (ed) => ed.file()).catch(() => null)) === file, 60_000);
}

const settled = (a: App): Promise<void> =>
  waitUntil('the run settled', async () => (await a.page.getByTestId('status-phase').getAttribute('data-phase')) === 'settled', 180_000);

async function resize(a: App, width: number, height: number): Promise<void> {
  await a.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().sort((x, y) => x.id - y.id)[0]!.setContentSize(w!, h!), [width, height] as const);
  await waitUntil(`the window ${width} × ${height}`, () => a.page.evaluate(([w, h]) => innerWidth === w && innerHeight === h, [width, height] as const));
}

const pageName = (p: Page): string => new URL(p.url()).pathname.slice(1);

interface Api {
  settings: { get(): Promise<{ ui: Record<string, unknown> }>; set(patch: unknown): Promise<unknown> };
}
const uiOf = (p: Page): Promise<Record<string, any>> => p.evaluate(async () => (await (window as unknown as { texforge: Api }).texforge.settings.get()).ui);
const setUi = (p: Page, ui: Record<string, unknown>): Promise<unknown> => p.evaluate((u) => (window as unknown as { texforge: Api }).texforge.settings.set({ ui: u }), ui);
const saved = async (userData: string): Promise<Record<string, any>> => (JSON.parse(await readFile(path.join(userData, 'settings.json'), 'utf8')) as { ui: Record<string, any> }).ui;

/** What each place shows: its tabs, the one in front starred; '' for a place not seen. */
const arranged = (p: Page): Promise<Record<string, string>> =>
  p.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll<HTMLElement>('[data-testid^="side-place-"]')].map((place) => {
        const tabs = [...place.querySelectorAll<HTMLElement>('[role=tab]')].map((t) => t.dataset['testid']!.slice('sidebar-tab-'.length) + (t.getAttribute('aria-selected') === 'true' ? '*' : ''));
        return [place.dataset['testid']!.slice('side-place-'.length), place.checkVisibility() ? tabs.join(' ') : ''];
      }),
    ),
  );

async function shows(p: Page, places: Partial<Record<Place, string>>, why: string): Promise<void> {
  const want = { 'left-top': '', 'left-bottom': '', 'right-top': '', 'right-bottom': '', ...places };
  let got: Record<string, string> = {};
  await waitUntil(why, async () => isDeepStrictEqual((got = await arranged(p)), want), 10_000).catch(() => assert.deepEqual(got, want, why));
}

/** The place a panel's tab is in. */
const placeOf = async (p: Page, panel: string): Promise<string> =>
  (await p.getByTestId(`sidebar-tab-${panel}`).count()) === 0
    ? ''
    : p.getByTestId(`sidebar-tab-${panel}`).evaluate((t) => t.closest<HTMLElement>('[data-testid^="side-place-"]')?.dataset['testid']?.slice('side-place-'.length) ?? '');

/** The test ID of the element with the keyboard. */
const focused = (p: Page): Promise<string> => p.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset['testid'] ?? document.activeElement?.tagName ?? '');

const status = (p: Page): Promise<string> => p.getByTestId('status-message').textContent().then((t) => t ?? '');

const move = (a: App, panel: string, place: Place): Promise<void> => a.clickMenu(`move-panel:${panel}:${place}`);

const box = async (l: Locator): Promise<{ x: number; y: number; width: number; height: number }> => (await l.boundingBox())!;
const centre = async (l: Locator): Promise<{ x: number; y: number }> => {
  const b = await box(l);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

interface PanelMenuRequest {
  panel: string;
  items: string[];
  greyed: string[];
}

/** Right-click a panel's tab and choose `pick` in its menu; what the menu held. */
async function tabMenu(a: App, panel: string, pick: string): Promise<PanelMenuRequest> {
  await a.app.evaluate((_e, label) => {
    const g = globalThis as unknown as { __panelMenus: unknown[]; texforgePanelMenuSeam: (request: unknown) => string };
    g.__panelMenus = [];
    g.texforgePanelMenuSeam = (request) => {
      g.__panelMenus.push(request);
      return label;
    };
  }, pick);
  await a.page.getByTestId(`sidebar-tab-${panel}`).click({ button: 'right' });
  const asked = (): Promise<PanelMenuRequest[]> => a.app.evaluate(() => (globalThis as unknown as { __panelMenus: PanelMenuRequest[] }).__panelMenus);
  await waitUntil(`the menu of ${panel}`, async () => (await asked()).length === 1, 5000);
  return (await asked())[0]!;
}

/** Press a tab and move 20 px: a drag, its targets shown. */
async function lift(p: Page, panel: string): Promise<void> {
  const at = await centre(p.getByTestId(`sidebar-tab-${panel}`));
  await p.mouse.move(at.x, at.y);
  await p.mouse.down();
  await p.mouse.move(at.x + 14, at.y + 14, { steps: 4 });
  await waitUntil('the targets', async () => (await p.locator('.panel-target').count()) === 4, 5000);
}

async function hover(p: Page, place: Place): Promise<void> {
  const at = await centre(p.getByTestId(`panel-target-${place}`));
  await p.mouse.move(at.x, at.y, { steps: 5 });
}

async function drag(p: Page, panel: string, place: Place): Promise<void> {
  await lift(p, panel);
  await hover(p, place);
  await p.mouse.up();
}

const marked = (p: Page): Promise<string[]> => p.locator('.panel-target.over').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset['testid']!));

/** 'ok' when an element is wholly in the window and the pointer finds it at its top and at its bottom. */
const reach = (p: Page, testId: string): Promise<string> =>
  p.evaluate((id) => {
    const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    if (!el?.checkVisibility()) return 'not shown';
    const r = el.getBoundingClientRect();
    if (r.left < 0 || r.top < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) return `outside the window: ${Math.round(r.left)}..${Math.round(r.right)} x ${Math.round(r.top)}..${Math.round(r.bottom)}`;
    for (const y of [r.top + 1.5, r.bottom - 1.5]) {
      const at = document.elementFromPoint(r.left + r.width / 2, y);
      if (!at || !el.contains(at)) return `covered by ${at?.closest('[data-testid]')?.getAttribute('data-testid') ?? at?.className ?? 'nothing'}`;
    }
    return 'ok';
  }, testId);

async function reachable(p: Page, testIds: string[], why: string): Promise<void> {
  const got: Record<string, string> = {};
  for (const id of testIds) got[id] = await reach(p, id);
  assert.deepEqual(got, Object.fromEntries(testIds.map((id) => [id, 'ok'])), why);
}

/** Drag an edge or a divider by `dx`, `dy`, then wait `after` ms. */
async function pull(p: Page, testId: string, dx: number, dy: number, after = 200): Promise<void> {
  const at = await centre(p.getByTestId(testId));
  await p.mouse.move(at.x, at.y);
  await p.mouse.down();
  await p.mouse.move(at.x + dx, at.y + dy, { steps: 8 });
  await p.mouse.up();
  await sleep(after);
}

const scrollTop = (p: Page, testId: string): Promise<number> => p.getByTestId(testId).evaluate((el) => el.scrollTop);
const scrollTo = async (p: Page, testId: string, top: number): Promise<void> => {
  await p.getByTestId(testId).evaluate((el, y) => (el.scrollTop = y), top);
  await sleep(100); // the scroll event
  assert.equal(await scrollTop(p, testId), top, `${testId} scrolls to ${top}`);
};

// ---------------------------------------------------------------- the tests

describe('the side bars’ panels', () => {
  let a: App;
  let project = '';
  let userData = '';

  before(async () => {
    project = await paper('paper', true);
    userData = path.join(tmp, 'user-data');
    a = await launch(userData, settings());
    await resize(a, 1200, 800);
    await openProject(a, project);
    await settled(a);
  });

  after(async () => {
    await a?.close();
  });

  /** As at first, AI off. */
  const reset = async (): Promise<void> => {
    await setUi(a.page, FIRST);
    await shows(a.page, { 'left-top': FIVE }, 'as at first');
  };

  it('has everything where it was at first, and a tab row on the right', async () => {
    const p = a.page;
    await shows(p, { 'left-top': FIVE }, 'five panels left top');
    assert.equal(await p.getByTestId('right-sidebar').isVisible(), false);
    assert.equal(await p.getByTestId('ai-edge').isVisible(), false);
    assert.equal((await a.menuItem('toggle-right-sidebar'))!.enabled, false, 'no panel on the right');
    assert.equal((await a.menuItem('toggle-sidebar'))!.label, 'Toggle Left Side Bar');
    for (const panel of PANELS) assert.equal((await a.menuItem(`move-panel:${panel}:${panel === 'ai' ? 'right-top' : 'left-top'}`))!.checked, true, panel);

    await a.clickMenu('toggle-ai-bar');
    await shows(p, { 'left-top': FIVE, 'right-top': 'ai*' }, 'AI on the right, with its tab');
    await waitUntil('the keyboard in the input', async () => (await focused(p)) === 'ai-input', 5000);
    assert.equal((await a.menuItem('toggle-ai-bar'))!.checked, true);
    assert.equal((await a.menuItem('toggle-right-sidebar'))!.enabled, true);
    const names = await p.locator('aside [role=tablist]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    assert.deepEqual(names, ['Left side bar, top', 'Right side bar, top']);
    assert.equal(Math.round((await box(p.getByTestId('right-sidebar'))).width), 340);
    assert.equal(Math.round((await box(p.getByTestId('ai-side-bar'))).width), 340, 'the panel is as wide as its side bar');
  });

  it('moves each panel by the menu of its tab, with its place greyed, and puts all back', async () => {
    const p = a.page;
    const first = await tabMenu(a, 'outline', 'Move to Right Side Bar, Bottom');
    assert.deepEqual(first.items, [...PLACES.map((place) => `Move to ${TITLES[place]}`), 'Put All Panels Back']);
    assert.deepEqual(first.greyed, ['Move to Left Side Bar, Top']);
    await shows(p, { 'left-top': 'files* problems search notes', 'right-top': 'ai*', 'right-bottom': 'outline*' }, 'the outline moved');
    await waitUntil('the move said', async () => (await status(p)) === 'Outline moved to the right side bar, bottom', 5000);
    assert.equal(await p.getByTestId('sidebar-outline').isVisible(), true);

    await tabMenu(a, 'files', 'Move to Right Side Bar, Bottom');
    await tabMenu(a, 'problems', 'Move to Left Side Bar, Bottom');
    await tabMenu(a, 'search', 'Move to Left Side Bar, Bottom');
    await tabMenu(a, 'notes', 'Move to Right Side Bar, Top');
    await tabMenu(a, 'ai', 'Move to Left Side Bar, Bottom');
    await shows(p, { 'left-bottom': 'problems search ai*', 'right-top': 'notes*', 'right-bottom': 'files* outline' }, 'all moved, each in front where it came');
    assert.deepEqual((await tabMenu(a, 'outline', '')).greyed, ['Move to Right Side Bar, Bottom']);

    await tabMenu(a, 'ai', 'Put All Panels Back');
    await shows(p, { 'left-top': FIVE, 'right-top': 'ai*' }, 'all put back');
    await waitUntil('said', async () => (await status(p)) === 'All panels moved back to where they were at first', 5000);
  });

  it('moves each panel to each place from View → Move Panel', async () => {
    await reset();
    for (const panel of PANELS) {
      for (const place of PLACES) {
        const here = await placeOf(a.page, panel);
        const was = await arranged(a.page);
        await move(a, panel, place);
        if (place === here) {
          await sleep(200);
          assert.deepEqual(await arranged(a.page), was, `${panel}: its own place changes nothing`);
          continue;
        }
        await waitUntil(`${panel} ${place}`, async () => (await placeOf(a.page, panel)) === place, 5000);
        assert.equal(await a.page.getByTestId(`sidebar-tab-${panel}`).getAttribute('aria-selected'), 'true', `${panel} in front at ${place}`);
        assert.equal(await a.page.getByTestId(`sidebar-${panel}`).isVisible(), true, `${panel} seen at ${place}`);
        await waitUntil(`${panel} ${place} marked`, async () => (await a.menuItem(`move-panel:${panel}:${place}`))!.checked, 5000);
      }
      await a.clickMenu('panels-back');
      await waitUntil(`${panel} back`, async () => (await uiOf(a.page))['panelPlaces'][panel] === FIRST.panelPlaces[panel], 5000);
    }
    await shows(a.page, { 'left-top': FIVE, 'right-top': 'ai*' }, 'all back, AI switched on by its move');
  });

  it('moves a panel by dragging its tab; Esc and a release elsewhere change nothing', async () => {
    await reset();
    const p = a.page;
    const at = await centre(p.getByTestId('sidebar-tab-outline'));
    await p.mouse.move(at.x, at.y);
    await p.mouse.down();
    await p.mouse.move(at.x + 3, at.y);
    assert.equal(await p.locator('.panel-target').count(), 0, 'not yet a drag at 3 px');
    await p.mouse.move(at.x + 12, at.y + 30, { steps: 4 });
    assert.deepEqual(await p.locator('.panel-target').allTextContents(), PLACES.map((place) => TITLES[place]), 'all four places, the right side bar’s too');
    await hover(p, 'right-bottom');
    assert.deepEqual(await marked(p), ['panel-target-right-bottom']);
    await p.mouse.up();
    await shows(p, { 'left-top': 'files* problems search notes', 'right-bottom': 'outline*' }, 'dropped right bottom');
    assert.equal(await p.locator('.panel-target').count(), 0);
    await waitUntil('said', async () => (await status(p)) === 'Outline moved to the right side bar, bottom', 5000);

    const kept = { 'left-top': 'files* problems search notes', 'right-bottom': 'outline*' } as const;
    await lift(p, 'notes');
    await hover(p, 'left-bottom');
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('.panel-target').count(), 0, 'Esc ends the drag');
    await p.mouse.up();
    await sleep(300);
    await shows(p, kept, 'Esc: nothing moved, and Notes not chosen');

    await lift(p, 'problems');
    const editor = await centre(p.getByTestId('editor-pane'));
    await p.mouse.move(editor.x, editor.y, { steps: 5 });
    assert.deepEqual(await marked(p), []);
    await p.mouse.up();
    await sleep(300);
    await shows(p, kept, 'a release elsewhere: nothing moved');

    await drag(p, 'search', 'left-top');
    await sleep(300);
    await shows(p, kept, 'a release on its own place: nothing changed');

    // within 5 px a press and release is a click
    const tab = await centre(p.getByTestId('sidebar-tab-problems'));
    await p.mouse.move(tab.x, tab.y);
    await p.mouse.down();
    await p.mouse.move(tab.x + 2, tab.y + 2);
    await p.mouse.up();
    await shows(p, { 'left-top': 'files problems* search notes', 'right-bottom': 'outline*' }, 'a click chooses the tab');
  });

  it('keeps a name being typed in the file list while panels move and are hidden', async () => {
    await reset();
    const p = a.page;
    await p.locator('[data-testid=file-entry][data-path="extra.tex"]').focus();
    await p.keyboard.press('Enter');
    const input = p.getByTestId('rename-input');
    await input.waitFor();
    await p.keyboard.type('draft');
    assert.equal(await p.evaluate(() => document.hasFocus()), true, 'the window has the focus, so that a blur would rename');
    const stays = async (why: string): Promise<void> => {
      await waitUntil(`${why}: the keyboard in the name`, async () => (await focused(p)) === 'rename-input', 5000);
      assert.deepEqual(await input.evaluate((el) => [(el as HTMLInputElement).value, (el as HTMLInputElement).selectionStart, (el as HTMLInputElement).selectionEnd]), ['draft.tex', 5, 5], why);
      assert.equal(existsSync(path.join(project, 'extra.tex')), true, `${why}: not renamed`);
    };
    await stays('typed');
    await move(a, 'outline', 'right-top');
    await waitUntil('the outline moved', async () => (await placeOf(p, 'outline')) === 'right-top', 5000);
    await stays('another panel moved by View');
    await tabMenu(a, 'problems', 'Move to Left Side Bar, Bottom');
    await waitUntil('problems moved', async () => (await placeOf(p, 'problems')) === 'left-bottom', 5000);
    await stays('another moved by its tab’s menu');
    await drag(p, 'notes', 'right-bottom');
    await waitUntil('notes moved', async () => (await placeOf(p, 'notes')) === 'right-bottom', 5000);
    await stays('another dragged');
    await move(a, 'files', 'right-bottom');
    await waitUntil('files moved', async () => (await placeOf(p, 'files')) === 'right-bottom', 5000);
    await stays('the file list moved');
    await drag(p, 'files', 'left-top');
    await waitUntil('files dragged back', async () => (await placeOf(p, 'files')) === 'left-top', 5000);
    await stays('the file list dragged');

    await a.clickMenu('toggle-sidebar');
    await waitUntil('the left side bar hidden', async () => !(await p.getByTestId('sidebar').isVisible()), 5000);
    await sleep(200);
    assert.equal(existsSync(path.join(project, 'extra.tex')), true, 'hiding the side bar does not rename');
    await a.clickMenu('toggle-sidebar');
    await stays('the side bar shown again');
    await a.clickMenu('show-problems');
    await a.clickMenu('panels-back');
    await a.clickMenu('show-outline');
    await waitUntil('the file list behind the outline', async () => !(await p.getByTestId('sidebar-files').isVisible()), 5000);
    await move(a, 'files', 'right-top');
    await stays('moved while hidden, and in front again');
    await a.clickMenu('show-outline');
    await move(a, 'files', 'left-top');
    await a.clickMenu('show-outline');
    await a.clickMenu('show-files');
    await stays('hidden behind a tab and shown again');

    await p.keyboard.press('Escape');
    await input.waitFor({ state: 'detached' });
    assert.equal(existsSync(path.join(project, 'extra.tex')), true);
    // and a click elsewhere still renames, as before
    await p.locator('[data-testid=file-entry][data-path="extra.tex"]').focus();
    await p.keyboard.press('Enter');
    await input.waitFor();
    await p.keyboard.type('moved');
    await p.getByTestId('sidebar-tab-outline').click();
    await waitUntil('renamed by the click', () => existsSync(path.join(project, 'moved.tex')), 5000);
  });

  it('keeps the open folders, the scroll places and the current heading', async () => {
    await reset();
    await resize(a, 1200, 500);
    const p = a.page;
    const chapters = p.locator('[data-testid=folder-entry][data-path="chapters"]');
    if ((await chapters.getAttribute('aria-expanded')) !== 'true') await chapters.click();
    await scrollTo(p, 'sidebar-files', 300);

    await a.clickMenu('show-outline');
    const line = (await probe(p, (ed) => ed.text())).split('\n').indexOf('\\subsection{Remark 20}') + 1;
    assert.ok(line > 0);
    await probe(p, (ed, x: number) => ed.select(ed.pos(x, 1)), line);
    const current = p.locator('[data-testid=outline-entry][aria-current=true]');
    await waitUntil('the current heading', async () => (await current.textContent().catch(() => ''))!.includes('Remark 20'), 10_000);
    const index = await current.getAttribute('data-index');
    await scrollTo(p, 'sidebar-outline', 150);

    await a.clickMenu('show-files');
    assert.equal(await scrollTop(p, 'sidebar-files'), 300, 'the file list, behind the outline');
    await a.clickMenu('show-outline');
    assert.equal(await scrollTop(p, 'sidebar-outline'), 150, 'the outline, behind the file list');
    await a.clickMenu('toggle-sidebar');
    await waitUntil('hidden', async () => !(await p.getByTestId('sidebar').isVisible()), 5000);
    await a.clickMenu('toggle-sidebar');
    await waitUntil('shown', () => p.getByTestId('sidebar').isVisible(), 5000);
    assert.equal(await scrollTop(p, 'sidebar-outline'), 150, 'the side bar closed and opened');
    await a.clickMenu('show-files');
    assert.equal(await scrollTop(p, 'sidebar-files'), 300, 'behind a tab of a closed side bar');

    await move(a, 'files', 'right-top');
    await waitUntil('files right', async () => (await placeOf(p, 'files')) === 'right-top', 5000);
    assert.equal(await scrollTop(p, 'sidebar-files'), 300, 'the file list moved');
    assert.equal(await chapters.getAttribute('aria-expanded'), 'true');
    await a.clickMenu('show-outline');
    assert.equal(await scrollTop(p, 'sidebar-outline'), 150);
    await move(a, 'outline', 'left-bottom');
    await waitUntil('outline below', async () => (await placeOf(p, 'outline')) === 'left-bottom', 5000);
    assert.equal(await scrollTop(p, 'sidebar-outline'), 150, 'the outline moved below');
    assert.equal(await current.getAttribute('data-index'), index, 'the current heading');
    await drag(p, 'files', 'left-top');
    await waitUntil('files back', async () => (await placeOf(p, 'files')) === 'left-top', 5000);
    assert.equal(await scrollTop(p, 'sidebar-files'), 300, 'the file list dragged back');
    await resize(a, 1200, 800);
  });

  it('shows a panel where it is: Find in Project, View → Notes, Problems, Outline and Files', async () => {
    await reset();
    const p = a.page;
    await move(a, 'search', 'right-bottom');
    await waitUntil('search right', async () => (await placeOf(p, 'search')) === 'right-bottom', 5000);
    await a.clickMenu('toggle-right-sidebar');
    await waitUntil('the right side bar hidden', async () => !(await p.getByTestId('right-sidebar').isVisible()), 5000);
    await a.clickMenu('cmd:find.in-project');
    await waitUntil('the right side bar shown', () => p.getByTestId('right-sidebar').isVisible(), 5000);
    await waitUntil('the keyboard in the query', async () => (await focused(p)) === 'find-query', 5000);
    await p.keyboard.type('compositor');
    const matches = p.getByTestId('find-match');
    await waitUntil('matches', async () => (await matches.count()) > 0, 10_000);
    const found = await matches.count();
    await move(a, 'search', 'left-top');
    await waitUntil('search left', async () => (await placeOf(p, 'search')) === 'left-top', 5000);
    assert.deepEqual([await p.getByTestId('find-query').inputValue(), await matches.count()], ['compositor', found], 'the search moved');
    await a.clickMenu('toggle-sidebar');
    await a.clickMenu('toggle-sidebar');
    await waitUntil('shown', () => p.getByTestId('find-query').isVisible(), 5000);
    assert.equal(await matches.count(), found);

    await move(a, 'notes', 'left-bottom');
    await a.clickMenu('show-files');
    await a.clickMenu('cmd:view.notes');
    await shows(p, { 'left-top': 'files* outline problems search', 'left-bottom': 'notes*' }, 'View → Notes');
    await waitUntil('the note', async () => (await p.getByTestId('note').allTextContents()).some((t) => t.includes('compare with the 1981 paper')), 10_000);
    await move(a, 'problems', 'right-top');
    await move(a, 'outline', 'right-top');
    await a.clickMenu('toggle-right-sidebar');
    await a.clickMenu('show-problems');
    await shows(p, { 'left-top': 'files* search', 'left-bottom': 'notes*', 'right-top': 'outline problems*' }, 'View → Problems opens the right side bar');
    await waitUntil('the error listed', async () => (await p.getByTestId('problem-message').allTextContents()).some((t) => t.includes('Undefined control sequence')), 20_000);
    await a.clickMenu('show-outline');
    await shows(p, { 'left-top': 'files* search', 'left-bottom': 'notes*', 'right-top': 'outline* problems' }, 'View → Outline');
    assert.match((await p.getByTestId('sidebar-tab-problems').textContent())!, /^Problems \(\d+\)$/);
    assert.equal(await p.getByTestId('sidebar-tab-notes').getAttribute('title'), 'Notes: 1');
  });

  it('switches AI on and off wherever it is, and gives back the panel it covered', async () => {
    await reset();
    const p = a.page;
    await move(a, 'notes', 'left-bottom');
    await move(a, 'ai', 'left-bottom');
    await shows(p, { 'left-top': 'files* outline problems search', 'left-bottom': 'notes ai*' }, 'AI moved while off: on, in front');
    await waitUntil('said', async () => (await status(p)) === 'AI moved to the left side bar, bottom', 5000);
    assert.equal((await a.menuItem('toggle-ai-bar'))!.checked, true);
    assert.equal(Math.round((await box(p.getByTestId('sidebar'))).width), 240, 'no narrower than the AI panel may be');
    assert.equal((await uiOf(p))['sidebarWidth'], 230, 'the saved width is not changed');
    // ← at the least width changes nothing
    await p.getByTestId('sidebar-edge').focus();
    await p.keyboard.press('ArrowLeft');
    await sleep(200);
    assert.equal((await uiOf(p))['sidebarWidth'], 230);

    await a.clickMenu('toggle-ai-bar');
    await shows(p, { 'left-top': 'files* outline problems search', 'left-bottom': 'notes*' }, 'off: its tab gone, Notes back');
    assert.equal((await a.menuItem('toggle-ai-bar'))!.checked, false);
    assert.equal(Math.round((await box(p.getByTestId('sidebar'))).width), 230);
    await a.clickMenu('toggle-ai-bar');
    await shows(p, { 'left-top': 'files* outline problems search', 'left-bottom': 'notes ai*' }, 'on again where it is');
    await waitUntil('the keyboard in the input', async () => (await focused(p)) === 'ai-input', 5000);

    await a.clickMenu('cmd:view.notes');
    await shows(p, { 'left-top': 'files* outline problems search', 'left-bottom': 'notes* ai' }, 'AI behind Notes');
    assert.equal((await a.menuItem('toggle-ai-bar'))!.checked, false, 'not in front');
    await a.clickMenu('toggle-ai-bar');
    await shows(p, { 'left-top': 'files* outline problems search', 'left-bottom': 'notes ai*' }, 'brought to the front');
    await waitUntil('the keyboard in the input', async () => (await focused(p)) === 'ai-input', 5000);
    await a.clickMenu('toggle-sidebar');
    await waitUntil('not checked', async () => !(await a.menuItem('toggle-ai-bar'))!.checked, 5000);
    await a.clickMenu('toggle-ai-bar');
    await shows(p, { 'left-top': 'files* outline problems search', 'left-bottom': 'notes ai*' }, 'its side bar opened');
    await waitUntil('the keyboard in the input', async () => (await focused(p)) === 'ai-input', 5000);

    await move(a, 'ai', 'right-top');
    await shows(p, { 'left-top': 'files* outline problems search', 'left-bottom': 'notes*', 'right-top': 'ai*' }, 'AI moved right');
    await a.clickMenu('toggle-ai-bar');
    await shows(p, { 'left-top': 'files* outline problems search', 'left-bottom': 'notes*' }, 'the right side bar, empty, closed');
    assert.equal(await p.getByTestId('right-sidebar').isVisible(), false);
  });

  it('lets an answer arrive while AI is moved, and keeps the input and the place in the conversation', async () => {
    await reset();
    const p = a.page;
    await a.clickMenu('toggle-ai-bar');
    const input = p.getByTestId('ai-input');
    await waitUntil('the keyboard in the input', async () => (await focused(p)) === 'ai-input', 5000);
    let finish = (): void => undefined;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    replies.push(async (res) => {
      res.write(chunk({ content: Array.from({ length: 60 }, (_, i) => `Line ${i + 1}.`).join('\n\n') }));
      await gate;
      res.write(chunk({ content: '\n\nThe end.' }));
      res.write(chunk({}, 'stop'));
      res.end('data: [DONE]\n\n');
    });
    await input.fill('Count to sixty.');
    await input.press('Enter');
    const answer = p.getByTestId('ai-answer').last();
    await waitUntil('the answer arriving', async () => (await answer.textContent())!.includes('Line 60.'), 10_000);
    await input.pressSequentially('and then?');
    await scrollTo(p, 'ai-transcript', 40);

    const kept = async (why: string): Promise<void> => {
      assert.equal(await input.inputValue(), 'and then?', why);
      await waitUntil(`${why}: the keyboard`, async () => (await focused(p)) === 'ai-input', 5000);
      assert.equal(await scrollTop(p, 'ai-transcript'), 40, `${why}: the place in the conversation`);
    };
    await move(a, 'ai', 'left-bottom');
    await shows(p, { 'left-top': FIVE, 'left-bottom': 'ai*' }, 'AI moved while answering');
    await kept('moved by View');
    finish();
    await waitUntil('the rest of the answer', async () => (await answer.textContent())!.includes('The end.'), 10_000);
    await kept('the answer ended');
    await drag(p, 'ai', 'right-top');
    await shows(p, { 'left-top': FIVE, 'right-top': 'ai*' }, 'AI dragged back');
    await kept('dragged back');

    // an open model menu closes as the panel moves
    await p.getByTestId('ai-model').click();
    await p.getByTestId('ai-menu-settings').waitFor();
    await move(a, 'ai', 'right-bottom');
    await waitUntil('the model menu closed', async () => !(await p.getByTestId('ai-menu-settings').isVisible()), 5000);
    assert.equal(await p.getByTestId('ai-answer').count(), 1, 'the conversation is kept');
  });

  it('takes everything to the right, so that the left side bar goes away, and back', async () => {
    await reset();
    const p = a.page;
    for (const panel of PANELS.slice(0, 5)) await move(a, panel, 'right-top');
    await shows(p, { 'right-top': 'files outline problems search notes*' }, 'five on the right');
    assert.equal(await p.getByTestId('sidebar').isVisible(), false);
    assert.equal(await p.getByTestId('sidebar-edge').isVisible(), false);
    assert.equal((await a.menuItem('toggle-sidebar'))!.enabled, false);
    assert.equal((await a.menuItem('toggle-right-sidebar'))!.enabled, true);
    await a.clickMenu('show-files');
    await p.locator('[data-testid=file-entry][data-path="refs.bib"]').click();
    await waitUntil('refs.bib opened from the right', async () => (await probe(p, (ed) => ed.file())) === 'refs.bib', 5000);
    await a.clickMenu('toggle-right-sidebar');
    await waitUntil('no side bar', async () => !(await p.getByTestId('right-sidebar').isVisible()), 5000);
    await a.clickMenu('toggle-right-sidebar');
    await a.clickMenu('panels-back');
    await shows(p, { 'left-top': FIVE }, 'back on the left');
    await p.locator('[data-testid=file-entry][data-path="main.tex"]').click();
    await waitUntil('main.tex again', async () => (await probe(p, (ed) => ed.file())) === 'main.tex', 5000);
  });

  it('has a divider between two places: dragged, ↑ and ↓, double-clicked; each keeps 100 px', async () => {
    await reset();
    const p = a.page;
    await move(a, 'outline', 'left-bottom');
    const divider = p.getByTestId('side-divider-left');
    await divider.waitFor();
    assert.equal(await p.getByTestId('side-divider-right').isVisible(), false);
    const top = async (): Promise<number> => (await box(p.getByTestId('side-place-left-top'))).height;
    const bottom = async (): Promise<number> => (await box(p.getByTestId('side-place-left-bottom'))).height;
    const half = await top();
    assert.ok(Math.abs(half - (await bottom())) <= 1, 'half and half at first');
    const dragTo = async (y: number): Promise<void> => {
      const at = await centre(divider);
      await p.mouse.move(at.x, at.y);
      await p.mouse.down();
      await p.mouse.move(at.x, y, { steps: 5 });
      await p.mouse.up();
    };
    await dragTo((await centre(divider)).y - 80);
    assert.ok(Math.abs((await top()) - (half - 80)) <= 1, `dragged up 80: ${await top()} of ${half}`);
    await waitUntil('saved', async () => (await saved(userData))['sidebarSplit'] < 0.45, 5000);

    await divider.focus();
    const before = await top();
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('ArrowDown');
    assert.ok(Math.abs((await top()) - (before + 20)) <= 1, '↓ twice');
    await p.keyboard.press('ArrowUp');
    assert.ok(Math.abs((await top()) - (before + 10)) <= 1, '↑');
    await divider.dblclick();
    await waitUntil('half and half saved', async () => (await saved(userData))['sidebarSplit'] === 0.5, 5000);
    assert.ok(Math.abs((await top()) - half) <= 1);

    await dragTo((await box(p.getByTestId('sidebar'))).y);
    assert.ok(Math.abs((await top()) - 100) <= 1, `the top keeps 100 px: ${await top()}`);
    const bar = await box(p.getByTestId('sidebar'));
    await dragTo(bar.y + bar.height);
    assert.ok(Math.abs((await bottom()) - 100) <= 1, `the bottom keeps 100 px: ${await bottom()}`);

    await move(a, 'search', 'right-top');
    await move(a, 'ai', 'right-bottom');
    const right = p.getByTestId('side-divider-right');
    await right.waitFor();
    await right.focus();
    await p.keyboard.press('ArrowUp');
    await waitUntil('the right side bar’s share saved', async () => (await saved(userData))['rightSidebarSplit'] < 0.5, 5000);
  });

  it('wraps the tabs and keeps room in a window of 900 × 500, a narrow side bar and a very low one', async () => {
    await reset();
    const p = a.page;
    await resize(a, 900, 500);
    /** No tab is cut off, and each lies within its side bar. */
    const whole = async (why: string): Promise<number> => {
      const rows = await p.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('aside [role=tablist]')]
          .filter((row) => row.checkVisibility())
          .map((row) => {
            const bar = row.closest('aside')!.getBoundingClientRect();
            const tabs = [...row.children] as HTMLElement[];
            return {
              cut: tabs.filter((t) => t.scrollWidth > t.clientWidth || t.getBoundingClientRect().left < bar.left - 0.5 || t.getBoundingClientRect().right > bar.right + 0.5).map((t) => t.textContent),
              lines: new Set(tabs.map((t) => t.offsetTop)).size,
            };
          }),
      );
      assert.deepEqual(rows.flatMap((r) => r.cut), [], why);
      return Math.max(...rows.map((r) => r.lines));
    };
    const column = async (): Promise<number> => p.locator('.column').evaluate((el) => el.getBoundingClientRect().width);

    await a.clickMenu('toggle-ai-bar');
    await shows(p, { 'left-top': FIVE, 'right-top': 'ai*' }, 'both side bars');
    await whole('900 × 500');
    assert.ok((await column()) >= 320, `the panes keep their room: ${await column()}`);
    await move(a, 'ai', 'left-top');
    await shows(p, { 'left-top': 'files outline problems search notes ai*' }, 'all six on the left');
    await whole('all six');
    assert.ok((await column()) >= 320);
    await move(a, 'outline', 'left-bottom');
    await shows(p, { 'left-top': 'files problems search notes ai*', 'left-bottom': 'outline*' }, 'two places');
    for (const place of ['left-top', 'left-bottom']) assert.ok((await box(p.getByTestId(`side-place-${place}`))).height >= 100, `${place} keeps 100 px`);
    await whole('two places');

    await a.clickMenu('panels-back');
    await a.clickMenu('toggle-ai-bar');
    await setUi(p, { sidebarWidth: 150 });
    await shows(p, { 'left-top': FIVE }, 'narrow');
    await waitUntil('150 px', async () => Math.round((await box(p.getByTestId('sidebar'))).width) === 150, 5000);
    assert.ok((await whole('150 px')) >= 2, 'the tabs take a second line');

    await move(a, 'outline', 'left-bottom');
    await resize(a, 900, 400); // the window's least height
    for (const place of ['left-top', 'left-bottom']) assert.ok((await box(p.getByTestId(`side-place-${place}`))).height >= 100, `${place} keeps 100 px at the least height`);
    // a side bar lower than the two places' 100 px: they share the height there is
    const workspace = (flex: string): Promise<void> => p.locator('.workspace').evaluate((el, f) => void ((el as HTMLElement).style.flex = f), flex);
    await workspace('0 0 150px');
    const sizes = await p.getByTestId('sidebar').evaluate((bar) => ({ bar: bar.clientHeight, over: bar.scrollHeight - bar.clientHeight }));
    const heights = [(await box(p.getByTestId('side-place-left-top'))).height, (await box(p.getByTestId('side-place-left-bottom'))).height];
    assert.ok(sizes.bar === 150 && sizes.over <= 0 && Math.abs(heights[0]! - heights[1]!) <= 1 && heights[0]! > 60, `both places share it (${heights.join(', ')} of ${sizes.bar})`);
    await workspace('');
    await resize(a, 1200, 800);
  });

  /** AI in one place of the right side bar and the Outline in the other. */
  const aiAndOutline = async (ai: 'right-top' | 'right-bottom'): Promise<void> => {
    const other = ai === 'right-top' ? 'right-bottom' : 'right-top';
    await reset();
    await a.clickMenu('toggle-ai-bar');
    await move(a, 'outline', other);
    await move(a, 'ai', ai);
    await shows(a.page, { 'left-top': 'files* problems search notes', [ai]: 'ai*', [other]: 'outline*' }, `AI ${ai}`);
  };
  const RIGHT = ['side-divider-right', 'sidebar-tab-outline', 'sidebar-tab-ai', 'ai-input', 'ai-send'];
  /** The top place's share of the right side bar's two, as it is shown. */
  const shownShare = async (): Promise<number> => {
    const top = (await box(a.page.getByTestId('side-place-right-top'))).height;
    return top / (top + (await box(a.page.getByTestId('side-place-right-bottom'))).height);
  };

  it('keeps the divider, both tab rows and AI’s input and Send within reach wherever the divider is pulled', async () => {
    for (const [w, h] of [[1400, 850], [900, 500]] as const) {
      await resize(a, w, h);
      for (const [ai, dy] of [['right-top', -2000], ['right-bottom', 2000]] as const) {
        await aiAndOutline(ai);
        await pull(a.page, 'side-divider-right', 0, dy);
        await reachable(a.page, RIGHT, `${w} × ${h}, AI ${ai}, the divider pulled to AI’s end`);
        await waitUntil('the share saved is the one shown', async () => Math.abs((await saved(userData))['rightSidebarSplit'] - (await shownShare())) < 0.002, 5000).catch(async () =>
          assert.equal((await saved(userData))['rightSidebarSplit'], await shownShare(), `${w} × ${h}, AI ${ai}: the share saved`),
        );
        await a.page.getByTestId('side-divider-right').dblclick();
        await reachable(a.page, RIGHT, 'after a double click');
      }
    }
    // in the left side bar, narrow, with a long message typed: the input gives way, not Send
    const p = a.page;
    await reset();
    await a.clickMenu('toggle-ai-bar');
    for (const panel of ['outline', 'problems', 'search', 'notes', 'ai']) await move(a, panel, 'left-bottom');
    await shows(p, { 'left-top': 'files*', 'left-bottom': 'outline problems search notes ai*' }, 'five below');
    await p.getByTestId('ai-input').fill(Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of a long message.`).join('\n'));
    await pull(p, 'side-divider-left', 0, 2000);
    await reachable(p, ['side-divider-left', 'sidebar-tab-files', 'sidebar-tab-ai', 'ai-input', 'ai-send'], '900 × 500, narrow, a long message');
    await p.getByTestId('ai-input').fill('');
    await resize(a, 1200, 800);
  });

  it('shows a share saved earlier that is not possible as the nearest possible one', async () => {
    await resize(a, 1400, 850);
    await aiAndOutline('right-top');
    await setUi(a.page, { rightSidebarSplit: 0.121 });
    await a.close();
    a = await launch(userData);
    await resize(a, 1400, 850);
    await openProject(a, project);
    await shows(a.page, { 'left-top': 'files* problems search notes', 'right-top': 'ai*', 'right-bottom': 'outline*' }, 'after the start');
    await reachable(a.page, RIGHT, 'a start with the saved share 0.121');
    assert.ok((await shownShare()) > 0.2, `not the 0.121 saved: ${await shownShare()}`);
    await resize(a, 1200, 800);
  });

  it('keeps the end of the conversation in view, or what was being read, as AI is moved or changes its size', async () => {
    await resize(a, 1400, 850);
    await reset();
    const p = a.page;
    await a.clickMenu('toggle-ai-bar');
    await p.getByTestId('ai-new').click();
    let out = null as ServerResponse | null;
    let n = 40;
    const paragraph = (i: number): string => `Paragraph ${i} of the answer about the two studies of trust and its repair.`;
    replies.push((res) => {
      out = res;
      res.write(chunk({ content: Array.from({ length: n }, (_, i) => paragraph(i + 1)).join('\n\n') }));
    });
    const transcript = p.getByTestId('ai-transcript');
    const arrived = (i: number): Promise<void> => waitUntil(`paragraph ${i}`, async () => (await transcript.textContent())!.includes(`Paragraph ${i} of`), 10_000);
    const atTheEnd = async (why: string): Promise<void> => {
      let below = -1;
      await waitUntil(why, async () => (below = await transcript.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))) <= 4, 3000).catch(() => assert.fail(`${why}: ${below} px below the view`));
    };
    /** One more paragraph arrives, and the view follows it. */
    const more = async (why: string): Promise<void> => {
      out!.write(chunk({ content: `\n\n${paragraph(++n)}` }));
      await arrived(n);
      await atTheEnd(why);
    };
    await p.getByTestId('ai-input').fill('Please explain.');
    await p.getByTestId('ai-input').press('Enter');
    await arrived(n);
    await atTheEnd('the answer arriving');

    // while the answer arrives: to a narrower place, to a lower one
    await move(a, 'ai', 'left-top');
    await sleep(400);
    await more('moved to a narrower place while answering');
    await move(a, 'outline', 'right-top');
    await move(a, 'ai', 'right-bottom');
    await sleep(400);
    await more('moved to a lower place while answering');
    await move(a, 'ai', 'right-top');
    await move(a, 'outline', 'left-top');
    await sleep(400);
    await more('moved back while answering');
    // the answer grows while AI cannot be seen: behind another tab, then switched off
    await move(a, 'ai', 'left-top');
    for (const [what, hide, show] of [
      ['behind another tab', () => p.getByTestId('sidebar-tab-files').click(), () => p.getByTestId('sidebar-tab-ai').click()],
      ['switched off', () => a.clickMenu('toggle-ai-bar'), () => a.clickMenu('toggle-ai-bar')],
      ['with its side bar hidden', () => a.clickMenu('toggle-sidebar'), () => a.clickMenu('toggle-sidebar')],
    ] as const) {
      await hide();
      await waitUntil(`${what}: not seen`, async () => !(await p.getByTestId('ai-transcript').isVisible()), 5000);
      for (let i = 0; i < 8; i++) out!.write(chunk({ content: `\n\n${paragraph(++n)}` }));
      await arrived(n);
      await show();
      await atTheEnd(`${what}, then shown again`);
      await more(`${what}: followed on`);
    }
    await move(a, 'ai', 'right-top');
    await sleep(400);
    out!.write(chunk({}, 'stop'));
    out!.end('data: [DONE]\n\n');
    await waitUntil('the answer ended', async () => (await p.getByTestId('ai-send').textContent()) === 'Send', 10_000);

    // the finished answer
    for (const [what, moves] of [
      ['to a narrower place', [['ai', 'left-top']]],
      ['back', [['ai', 'right-top']]],
      ['to a lower place', [['outline', 'right-top'], ['ai', 'right-bottom']]],
    ] as const) {
      for (const [panel, place] of moves) await move(a, panel, place);
      await sleep(400);
      await atTheEnd(`finished, moved ${what}`);
    }
    // the divider, then the side bar's edge
    await pull(p, 'side-divider-right', 0, 120);
    await atTheEnd('the divider pulled down');
    await move(a, 'ai', 'right-top');
    await move(a, 'outline', 'left-top');
    await sleep(400);
    await pull(p, 'ai-edge', 90, 0);
    await atTheEnd('the side bar made narrower');
    await pull(p, 'ai-edge', -90, 0);
    await atTheEnd('and wider again');

    // reading further up: the paragraph at the top of the view stays there
    await transcript.evaluate((el) => (el.scrollTop = Math.round(el.scrollHeight * 0.4)));
    await sleep(300);
    const atTop = (): Promise<{ i: number; offset: number }> =>
      transcript.evaluate((el) => {
        const top = el.getBoundingClientRect().top;
        const all = [...el.querySelectorAll('.ai-text p')];
        const i = all.findIndex((x) => x.getBoundingClientRect().bottom > top + 4);
        return { i, offset: Math.round(all[i]!.getBoundingClientRect().top - top) };
      });
    const reading = await atTop();
    assert.ok(reading.i > 5 && reading.i < n - 10, `reading in the middle: ${JSON.stringify(reading)}`);
    for (const [what, act] of [
      ['moved to a narrower place', () => move(a, 'ai', 'left-top')],
      ['moved to a place lower and narrower', () => move(a, 'ai', 'left-bottom')],
      ['moved back', () => move(a, 'ai', 'right-top')],
      ['the side bar made narrower', () => pull(p, 'ai-edge', 90, 0)],
      ['hidden and shown', async () => { await a.clickMenu('toggle-right-sidebar'); await a.clickMenu('toggle-right-sidebar'); }],
      ['switched off and on', async () => { await a.clickMenu('toggle-ai-bar'); await a.clickMenu('toggle-ai-bar'); }],
    ] as const) {
      await act();
      await sleep(400);
      const now = await atTop();
      assert.ok(now.i === reading.i && Math.abs(now.offset - reading.offset) <= 30, `${what}: ${JSON.stringify(reading)} was at the top, now ${JSON.stringify(now)}`);
    }
    await p.getByTestId('ai-edge').dblclick();
    await resize(a, 1200, 800);
  });

  it('keeps the pane divider and Swap Panes through a tab click or Toggle Left Side Bar right after', async () => {
    await resize(a, 1200, 800);
    const p = a.page;
    const shown = (): Promise<[number, boolean]> => p.evaluate(() => [parseFloat(document.querySelector<HTMLElement>('.editor-pane')!.style.flexBasis), document.querySelector('.panes')!.classList.contains('swapped')]);
    const WAYS: Array<[string, () => Promise<unknown>]> = [
      ['the divider dragged', () => pull(p, 'splitter', 150, 0, 0)],
      ['the arrow keys on the divider', async () => { await p.getByTestId('splitter').focus(); for (let i = 0; i < 5; i++) await p.keyboard.press('ArrowRight'); }],
      ['Fit Editor', async () => { await a.clickMenu('cmd:view.fit-editor'); await waitUntil('fitted', async () => (await shown())[0] !== 30, 10_000); }],
      ['Swap Panes', async () => { await a.clickMenu('swap-panes'); await waitUntil('swapped', async () => (await shown())[1], 5000); }],
    ];
    for (const [what, act] of WAYS) {
      for (const next of ['a tab click', 'Toggle Left Side Bar'] as const) {
        const why = `${what}, then ${next}`;
        await reset();
        await setUi(p, { split: 0.3 });
        await waitUntil('the start', async () => String(await shown()) === '30,false', 5000);
        await act();
        if (next === 'a tab click') await p.getByTestId('sidebar-tab-outline').click({ delay: 0 });
        else await a.clickMenu('toggle-sidebar');
        await sleep(700);
        const [basis, swapped] = await shown();
        if (what === 'Swap Panes') assert.equal(swapped, true, `${why}: still swapped on screen`);
        else assert.notEqual(basis, 30, `${why}: the divider where it was put`);
        const ui = await saved(userData);
        assert.ok(Math.abs(ui['split'] * 100 - basis) < 0.01 && ui['swapped'] === swapped, `${why}: saved as shown (${ui['split']}, ${ui['swapped']}; shown ${basis}%, ${swapped})`);
        if (next === 'a tab click') assert.deepEqual([ui['sidebarTab'], await p.getByTestId('sidebar-tab-outline').getAttribute('aria-selected')], ['outline', 'true'], why);
        else assert.deepEqual([ui['sidebar'], await p.getByTestId('sidebar').isVisible()], [false, false], why);
      }
    }
  });

  it('keeps the right side bar inside a narrow window with AI on the left', async () => {
    await reset();
    await a.clickMenu('toggle-ai-bar');
    await move(a, 'ai', 'left-top');
    await move(a, 'outline', 'right-top');
    await resize(a, 735, 600);
    const right = await box(a.page.getByTestId('right-sidebar'));
    assert.ok(right.x + right.width <= 735.5, `the right side bar ends at ${right.x + right.width}`);
    await reachable(a.page, ['sidebar-edge', 'ai-edge', 'sidebar-tab-ai', 'sidebar-tab-outline', 'ai-input', 'ai-send'], '735 wide');
    await resize(a, 1200, 800);
  });

  it('keeps the arrangement in a second window, after a restart, and in settings.json', async () => {
    await reset();
    let p = a.page;
    await move(a, 'outline', 'right-top');
    await a.clickMenu('toggle-ai-bar');
    await move(a, 'ai', 'right-bottom');
    await move(a, 'notes', 'left-bottom');
    await a.clickMenu('show-problems');
    const want = { 'left-top': 'files problems* search', 'left-bottom': 'notes*', 'right-top': 'outline*', 'right-bottom': 'ai*' } as const;
    await shows(p, want, 'arranged');
    await setUi(p, { sidebarSplit: 0.35, rightSidebarSplit: 0.6 });
    const share = async (side: string): Promise<number> => {
      const t = (await box(p.getByTestId(`side-place-${side}-top`))).height;
      return t / (t + (await box(p.getByTestId(`side-place-${side}-bottom`))).height);
    };
    await waitUntil('the dividers set', async () => Math.abs((await share('left')) - 0.35) < 0.01 && Math.abs((await share('right')) - 0.6) < 0.01, 5000);

    const second = await paper('second');
    await a.path('open-folder', second);
    const [w] = await Promise.all([a.app.waitForEvent('window'), a.clickMenu('open-folder')]);
    await w.getByTestId('app').waitFor({ state: 'attached' });
    await shows(w, want, 'the same in a new window');
    await move(a, 'search', 'right-top');
    await shows(p, { ...want, 'left-top': 'files problems*', 'right-top': 'outline search*' }, 'moved in the first');
    await shows(w, { ...want, 'left-top': 'files problems*', 'right-top': 'outline search*' }, 'and so in the second');
    await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().sort((x, y) => y.id - x.id)[0]!.close());
    await waitUntil('the second window closed', () => a.app.windows().filter((x) => pageName(x) === 'index.html').length === 1, 10_000);

    await waitUntil('saved', async () => (await saved(userData))['panelPlaces']['search'] === 'right-top', 5000);
    const ui = await saved(userData);
    assert.deepEqual(ui['panelPlaces'], { files: 'left-top', outline: 'right-top', problems: 'left-top', search: 'right-top', notes: 'left-bottom', ai: 'right-bottom' });
    assert.deepEqual([ui['sidebarTab'], ui['frontPanels']['right-top'], ui['frontPanels']['left-bottom'], ui['sidebarSplit'], ui['rightSidebarSplit'], ui['aiBar']], ['problems', 'search', 'notes', 0.35, 0.6, true]);

    await a.close();
    a = await launch(userData);
    await resize(a, 1200, 800);
    await openProject(a, project);
    p = a.page;
    await shows(p, { ...want, 'left-top': 'files problems*', 'right-top': 'outline search*' }, 'the same after a restart');
    assert.ok(Math.abs((await share('left')) - 0.35) < 0.01 && Math.abs((await share('right')) - 0.6) < 0.01, `the dividers: ${await share('left')}, ${await share('right')}`);
  });

  it('leaves a settings.json that the version before starts with, without a word', { skip: !OLD_APP }, async () => {
    const old = path.join(tmp, 'old-user-data');
    await mkdir(old);
    const text = await readFile(path.join(userData, 'settings.json'), 'utf8');
    await writeFile(path.join(old, 'settings.json'), text);
    const b = await launch(old, undefined, [], OLD_APP);
    try {
      let log = '';
      b.app.process().stderr?.on('data', (d: Buffer) => (log += d.toString()));
      b.app.on('console', (m) => (log += `${m.text()}\n`));
      // what the new version saved, read by the old one (again, now that it is listened to): not a word
      await writeFile(path.join(old, 'settings.json'), `${text}\n`);
      await sleep(1500);
      assert.equal(log.includes('settings'), false, `the old version says nothing of the new keys:\n${log}`);
      // the control, after it: a wrong value is told, so the listening works
      const wrong = JSON.parse(text) as { ui: Record<string, unknown> };
      wrong.ui['sidebarTab'] = 'no-such-tab';
      await writeFile(path.join(old, 'settings.json'), JSON.stringify(wrong));
      await waitUntil('the old version telling of a wrong value', () => log.includes('invalid setting ignored: ui.sidebarTab'), 10_000);
      await writeFile(path.join(old, 'settings.json'), text);
      await sleep(1500);
      // it shows its own side bar, and keeps what is new to it when it writes
      await openProject(b, project);
      await b.page.getByTestId('sidebar-problems').waitFor();
      await b.clickMenu('toggle-sidebar');
      await waitUntil('written', async () => (await saved(old))['sidebar'] === false, 5000);
      const ui = await saved(old);
      assert.deepEqual([ui['panelPlaces'], ui['sidebarSplit']], [(JSON.parse(text) as { ui: Record<string, unknown> }).ui['panelPlaces'], 0.35]);
    } finally {
      await b.close();
    }
  });
});

// ---------------------------------------------------------------- the pictures

/** Install a theme file through the Settings window, and give its id. */
async function install(a: App, file: string, userData: string): Promise<string> {
  await a.clickMenu('open-settings');
  await waitUntil('the Settings window', () => a.app.windows().some((w) => pageName(w) === 'settings.html'), 15_000);
  const s = a.app.windows().find((w) => pageName(w) === 'settings.html')!;
  await s.locator('#root[data-ready]').waitFor({ state: 'attached', timeout: 15_000 });
  await s.getByTestId('section-tab-themes').click();
  await a.path('open-file', path.resolve(file));
  await s.getByTestId('theme-install-file').click();
  await waitUntil('the theme installed', async () => (await s.getByTestId('theme-report').innerText()).startsWith('Installed'), 15_000);
  await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('settings.html'))?.close());
  const id = (await saved(userData))['colorTheme'] as string | undefined;
  assert.ok(id, 'the installed theme is in use');
  return id;
}

describe('pictures of the side bars', { skip: !PICTURES }, () => {
  it('takes them', async (t) => {
    const out = path.resolve(PICTURES);
    await mkdir(out, { recursive: true });
    const userData = path.join(tmp, 'pictures');
    const a = await launch(userData, settings(), ['--force-device-scale-factor=2']);
    t.after(() => a.close());
    await a.page.emulateMedia({ colorScheme: null });
    await resize(a, 1280, 800);
    const themed = PICTURE_THEME ? await install(a, PICTURE_THEME, userData) : '';
    await openProject(a, await paper('pictured'));
    await settled(a);
    await a.clickMenu('toggle-ai-bar');
    await a.page.getByTestId('ai-side-bar').waitFor();

    const shoot = async (name: string): Promise<void> => {
      await sleep(900);
      await a.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await writeFile(path.join(out, `${name}.png`), await a.page.screenshot({ scale: 'device', animations: 'disabled' }));
      t.diagnostic(name);
    };
    const both = async (name: string): Promise<void> => {
      await a.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await a.clickMenu('theme-light');
      await shoot(`${PICTURE_PREFIX}-${name}-light`);
      if (!themed) return;
      await a.clickMenu(`color-theme:${themed}`);
      await shoot(`${PICTURE_PREFIX}-${name}-dracula`);
    };

    await both('today');
    if (PICTURE_PREFIX === 'before') return;
    const p = a.page;
    await move(a, 'outline', 'right-top');
    await move(a, 'ai', 'right-bottom');
    await shows(p, { 'left-top': 'files* problems search notes', 'right-top': 'outline*', 'right-bottom': 'ai*' }, 'outline top, AI bottom');
    await both('outline-over-ai');
    await a.clickMenu('panels-back');
    for (const panel of ['search', 'notes', 'ai']) await move(a, panel, 'left-bottom');
    await both('all-left');
    await move(a, 'search', 'left-top');
    await move(a, 'notes', 'left-top');
    await move(a, 'ai', 'left-top');
    await both('all-left-one-place');
    await a.clickMenu('panels-back');
    await a.clickMenu('show-files');
    for (const theme of ['theme-light', ...(themed ? [`color-theme:${themed}`] : [])]) {
      await a.clickMenu(theme);
      await sleep(500);
      await lift(p, 'outline');
      await hover(p, 'right-bottom');
      await shoot(`${PICTURE_PREFIX}-drag-${theme === 'theme-light' ? 'light' : 'dracula'}`);
      await p.keyboard.press('Escape');
      await p.mouse.up();
    }
  });
});
