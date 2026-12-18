/**
 * The web page's pictures that are not the help's (the page's images/ folder): taken from the
 * built app, hidden windows at a device scale factor of 2, with a made-up paper (test/media/paper:
 * a thin ring cooling, after Fourier; every name in its bibliography is a historical author).
 *
 *   node --no-warnings packages/app/test/media/site-shots.ts <work-dir> [name…]
 *
 * <work-dir> holds the user data (the format cache survives between runs), the copies of the
 * project and the pictures (<work-dir>/images, under the page's own file names). With no names,
 * every picture is taken. Uses the app as built in packages/app/out; it does not build it. With
 * pngquant on the PATH the pictures are made about a third of the size, as the help's are.
 *
 * Each picture has the pixel size of the one it replaces on the page: whole windows are 1440×900
 * CSS pixels (trust's 1210×640), the rest crops of one. The pictures the page takes from the
 * help (settings, project settings, bibliography, snippets) come from help-screenshots.ts instead;
 * the film and its poster from film.ts and film-assemble.ts.
 */

import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page } from 'playwright-core';
import { MediaApp, sleep, waitUntil } from './lib.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAPER = path.join(HERE, 'paper');

const work = path.resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('usage: site-shots.ts <work-dir> [name…]');
const ONLY = new Set(process.argv.slice(3));
const OUT = path.join(work, 'images');
await mkdir(OUT, { recursive: true });

type Box = { x: number; y: number; width: number; height: number };
type Theme = 'light' | 'dark';

const written: string[] = [];

/** settings.json for a run: no update check (no request, no notice), nothing saved by itself. */
function settings(theme: Theme, editor: Record<string, unknown> = {}, ui: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    checkForUpdates: false,
    editor: { autosave: 'off', fontSize: 12, ...editor },
    ui: { sidebar: true, sidebarTab: 'files', split: 0.5, swapped: false, previewTheme: 'paper', theme, ...ui },
  };
}

async function launch(theme: Theme, s: Record<string, unknown>, size?: { width: number; height: number }): Promise<MediaApp> {
  const m = await MediaApp.launch({ userData: path.join(work, `user-data-${theme}`), settings: s, ...size });
  await m.app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t as Theme;
  }, theme);
  return m;
}

/** A fresh copy of the paper under <work>/projects/<name>; `change` may rewrite its files first. */
async function project(name: string, change?: (dir: string) => Promise<void>): Promise<string> {
  const dir = path.join(work, 'projects', name);
  await rm(dir, { recursive: true, force: true });
  await cp(PAPER, dir, { recursive: true });
  if (change) await change(dir);
  return dir;
}

async function edit(file: string, from: string, to: string): Promise<void> {
  const text = await readFile(file, 'utf8');
  if (!text.includes(from)) throw new Error(`not in ${file}: ${from}`);
  await writeFile(file, text.replace(from, to));
}

/** Save a picture under the page's name, and check its size against the one it replaces. */
async function shot(page: Page, name: string, size: [number, number], clip?: Box): Promise<void> {
  await sleep(400);
  const file = path.join(OUT, name);
  await page.screenshot({ path: file, scale: 'device', animations: 'disabled', ...(clip ? { clip } : {}) });
  const got = await pixelSize(file);
  if (got[0] !== size[0] || got[1] !== size[1]) throw new Error(`${name}: ${got.join('×')}, not ${size.join('×')}`);
  written.push(file);
  console.log(`  ${name} ${got.join('×')}`);
}

async function pixelSize(file: string): Promise<[number, number]> {
  const b = await readFile(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

async function box(page: Page, testId: string): Promise<Box> {
  const b = await page.getByTestId(testId).first().boundingBox();
  if (!b) throw new Error(`no box for ${testId}`);
  return b;
}

/** The file shown in the editor. */
const shown = (m: MediaApp): Promise<string | null> => m.page.locator('[data-testid="editor-tab"][aria-selected="true"]').getAttribute('data-file');

/** Open a file of the project from the Files tab, opening its folder first if need be. */
async function openFromFiles(m: MediaApp, file: string): Promise<void> {
  const p = m.page;
  const entry = p.locator(`[data-testid="file-entry"][data-path="${file}"]`);
  if (!(await entry.isVisible())) await p.locator(`[data-testid="folder-entry"][data-path="${path.dirname(file)}"]`).click();
  await entry.click();
  await waitUntil(`${file} shown`, async () => (await shown(m)) === file);
}

/** Open a file through File → Open File… (the side bar may be hidden). */
async function openFile(m: MediaApp, file: string): Promise<void> {
  await m.app.evaluate((_e, f) => {
    (globalThis as unknown as { __paths: Record<string, string> }).__paths['open-file'] = f;
  }, file);
  await m.menu('open-file');
  await waitUntil(`${path.basename(file)} shown`, async () => (await shown(m))?.endsWith(path.basename(file)) === true);
}

/** Scroll the editor so that 1-based `line` is the first line in view. */
async function editorTopLine(m: MediaApp, line: number): Promise<void> {
  await m.page.getByTestId('editor-text').evaluate((el, l) => {
    const scroller = el.closest('.cm-scroller') as HTMLElement;
    const first = el.querySelector('.cm-line') as HTMLElement;
    scroller.scrollTop = (l - 1) * first.getBoundingClientRect().height;
  }, line);
  await sleep(300);
}

/** The 1-based line on which `needle` first appears in the editor's text. */
async function lineOf(m: MediaApp, needle: string): Promise<number> {
  const text = await m.page.getByTestId('editor-text').evaluate((el) => (el as unknown as { texforgeEditor: { text(): string } }).texforgeEditor.text());
  const at = text.indexOf(needle);
  if (at < 0) throw new Error(`not in the editor: ${needle}`);
  return text.slice(0, at).split('\n').length;
}

/** Scroll the preview by `dy` CSS pixels with the wheel, the mouse then put out of the way. */
async function scrollPreview(m: MediaApp, dy: number): Promise<void> {
  const pv = await box(m.page, 'preview-pane');
  await m.page.mouse.move(pv.x + pv.width / 2, pv.y + pv.height / 2);
  await m.page.mouse.wheel(0, dy);
  await sleep(800);
}

/** Scroll the preview so that page `index` (0-based) has its top `offset` CSS pixels below the pane's. */
async function previewPageTop(m: MediaApp, index: number, offset = 8): Promise<void> {
  await m.page.getByTestId('viewer-scroll').evaluate(
    (sc, [i, o]) => {
      const pg = sc.querySelector(`[data-testid="viewer-page"][data-index="${i}"]`);
      if (!pg) throw new Error(`no page ${i}`);
      sc.scrollTop += pg.getBoundingClientRect().top - sc.getBoundingClientRect().top - (o as number);
    },
    [index, offset] as const,
  );
  await sleep(800);
}

/** What the Problems tab lists (for the log). */
async function problems(m: MediaApp): Promise<string[]> {
  return m.page.getByTestId('problem').allInnerTexts();
}

async function rest(m: MediaApp): Promise<void> {
  const { width, height } = await m.page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  await m.page.mouse.move(width - 1, height - 1);
  await sleep(200);
}

const SHOTS: Record<string, () => Promise<void>> = {
  /** docs/index.html "The three panes"; docs/projects.html, the file explorer (both appearances). */
  async window() {
    const dir = await project('ring');
    const m = await launch('light', settings('light', {}, { split: 0.54 }));
    try {
      const p = m.page;
      await m.openFolder(dir);
      await m.settled('first typeset');
      await openFromFiles(m, 'sections/model.tex');
      await m.menu('zoom-fit-width');
      await m.cursor(await lineOf(m, '\\subsection{The balance of heat}'), 1);
      await m.menu('forward-search');
      await sleep(1200);
      await m.settled('settled');
      console.log(`  problems: ${JSON.stringify(await problems(m))}`);
      await editorTopLine(m, Number(process.env.WINDOW_LINE ?? 1));
      await previewPageTop(m, Number(process.env.WINDOW_PAGE ?? 1));
      await rest(m);
      await shot(p, 'window.png', [2880, 1800]);
      const sb = await box(p, 'sidebar');
      const clip = { x: sb.x, y: sb.y, width: 230, height: 400 };
      await shot(p, 'explorer-light.png', [460, 800], clip);
      await m.menu('theme-dark');
      await sleep(1500);
      await shot(p, 'explorer-dark.png', [460, 800], clip);
    } finally {
      await m.close();
    }
  },

  /** docs/errors.html "Problems": a few typos; the first problem opened, the log at it. */
  async errors() {
    // in main.tex, which the window shows as it opens
    const dir = await project('ring-errors', async (d) => {
      const main = path.join(d, 'main.tex');
      await edit(main, '\\begin{abstract}', '\\begin{abstarct}');
      await edit(main, '\\end{abstract}', '\\end{abstarct}');
      await edit(main, 'is forgotten first,\nholds', 'is \\emhp{forgotten first},\nholds');
      const results = path.join(d, 'sections/results.tex');
      await edit(results, 'Table~\\ref{tab:decay} gives', 'Table~\\ref{tab:decays} gives');
      await edit(results, '\\citet{gibbs1899}', '\\citet{gibbs1898}');
    });
    const m = await launch('light', settings('light', {}, { split: 0.5 }));
    try {
      const p = m.page;
      await m.openFolder(dir);
      await waitUntil('typeset', async () => (await m.phase()) !== 'typesetting' && (await p.getByTestId('problem').count()) > 0, 300_000);
      await m.settled('settled', 120_000).catch(async () => console.log(`  not settled: ${await m.phase()}, ${await p.getByTestId('status-phase').innerText()}`));
      await sleep(Number(process.env.ERRORS_WAIT ?? 3000));
      console.log(`  phase ${await m.phase()}`);
      await m.menu('show-problems');
      await sleep(500);
      console.log(`  problems: ${JSON.stringify(await problems(m))}`);
      // Show in Log first: opened after a zoom, or after a click on a row and More, the log panel
      // showed a log that ended after page 1, without the errors (2026-12-18, not yet explained)
      const first = p.getByTestId('problem').first();
      await first.getByTestId('problem-show-log').click();
      await p.getByTestId('log-panel').waitFor({ state: 'visible' });
      await sleep(1500);
      await first.getByTestId('problem-toggle').click();
      await m.menu('zoom-fit-width');
      // the cursor on the first problem's line, as a click on its row puts it
      await m.cursor(await lineOf(m, '\\begin{abstarct}'), 1);
      await sleep(1500);
      // the panel scrolled to the error as it opened, before it had its height: centre it again
      console.log(`  log at: ${await p.getByTestId('log-body').evaluate((b) => {
        // the first error in the log is the first problem's
        const t = [...b.querySelectorAll('.log-line')].find((l) => l.textContent?.startsWith('! ')) as HTMLElement | undefined;
        if (!t) throw new Error(`no error among the log's ${b.querySelectorAll('.log-line').length} lines`);
        b.scrollTop += t.getBoundingClientRect().top - b.getBoundingClientRect().top - b.clientHeight / 3;
        return `${t.dataset['line']}: ${t.textContent}`;
      })}`);
      await sleep(500);
      await rest(m);
      await shot(p, 'errors.png', [2880, 1800]);
    } finally {
      await m.close();
    }
  },

  /** docs/writing.html "Completion": \citet{ and a word of the titles. */
  async 'cite-completion'() {
    const dir = await project('ring-cite');
    const m = await launch('light', settings('light', { fontSize: 13 }, { sidebar: false, split: 0.62 }));
    try {
      const p = m.page;
      await m.openFolder(dir);
      await m.settled('first typeset');
      await openFile(m, path.join(dir, 'sections/introduction.tex'));
      await m.menu('zoom-fit-width');
      await editorTopLine(m, (await lineOf(m, '\\section{Introduction}')) + 6);
      await m.cursorAfter('mathematical physics.');
      await p.keyboard.type(' The earlier work is in \\citet{chaleur', { delay: 40 });
      const tip = p.locator('.cm-tooltip-autocomplete');
      await tip.waitFor({ state: 'visible', timeout: 10_000 });
      await waitUntil('five entries', async () => (await tip.locator('li').count()) === 5, 10_000);
      await sleep(500);
      const pane = await box(p, 'editor-pane');
      const t = (await tip.boundingBox())!;
      const line = (await p.locator('.cm-activeLine').boundingBox())!;
      const top = Math.min(t.y, line.y);
      const bottom = Math.max(t.y + t.height, line.y + line.height);
      const height = 282;
      let y = Math.max(pane.y, Math.round(bottom + 10 - height));
      // from the top of the first whole line
      const tops = await p.locator('.cm-line').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
      y = Math.floor((tops.find((t) => t >= y) ?? y) - 2);
      if (y > top) throw new Error(`the list and the line do not fit in ${height} px`);
      await shot(p, 'cite-completion.png', [2200, 564], { x: pane.x, y, width: 1100, height });
    } finally {
      await m.close();
    }
  },

  /** docs/inserting.html "The command palette", after typing sect. */
  async 'command-palette'() {
    const dir = await project('ring-palette');
    const m = await launch('light', settings('light'));
    try {
      const p = m.page;
      await m.openFolder(dir);
      await m.settled('first typeset');
      await p.getByTestId('editor-text').focus();
      await p.keyboard.press('Meta+Shift+P');
      await p.getByTestId('command-palette').waitFor({ state: 'visible' });
      await p.keyboard.type('sect');
      await sleep(500);
      // the palette's own box, with as much room above it as beside it
      const b = (await p.getByTestId('command-palette').locator('.cp-box').boundingBox())!;
      console.log(`  palette ${JSON.stringify(b)}`);
      const width = 640;
      const height = 540;
      const margin = Math.max(0, (width - b.width) / 2);
      await rest(m);
      await shot(p, 'command-palette.png', [1280, 1080], { x: Math.round(b.x - margin), y: Math.round(Math.max(0, b.y - margin)), width, height });
    } finally {
      await m.close();
    }
  },

  /** docs/projects.html "Find in Project": a word and its replacement across the project. */
  async 'find-in-project'() {
    const dir = await project('ring-find');
    const m = await launch('light', settings('light', { fontSize: 13 }, { split: 0.5, sidebarWidth: 300 }));
    try {
      const p = m.page;
      await m.openFolder(dir);
      await m.settled('first typeset');
      await m.menu('cmd:find.in-project');
      await p.getByTestId('find-query').fill('harmonic');
      await p.getByTestId('find-replace').fill('mode');
      await waitUntil('the results', async () => /8 matches/.test((await p.getByTestId('find-summary').innerText().catch(() => '')) ?? ''), 10_000);
      // a match in the results section: its file opens at it
      await p.getByTestId('find-file').filter({ hasText: 'results.tex' }).getByTestId('find-match').nth(1).click();
      await waitUntil('results.tex shown', async () => (await shown(m)) === 'sections/results.tex');
      await sleep(1200);
      await rest(m);
      await shot(p, 'find-in-project.png', [1680, 1240], { x: 0, y: 0, width: 840, height: 620 });
    } finally {
      await m.close();
    }
  },

  /** docs/projects.html "Changes since the last commit": the git marks; the preview's spread and strip. */
  async 'git-spread'() {
    const intro = 'sections/introduction.tex';
    const dir = await project('ring-git', async (d) => {
      const file = path.join(d, intro);
      const now = await readFile(file, 'utf8');
      // what was committed: one line worded otherwise, a comment since deleted, and not the line added since
      const added = 'Their notation is, with small changes, the one used here.\n';
      const was = now
        .replace('plain: a bar, a ring, a sphere and a cube.', 'simple: a bar, a ring, a sphere and a cube.')
        .replace('\nThe problem of the ring', "\n% TODO: date of Lagrange's objection (1807 or 1808?)\nThe problem of the ring");
      await writeFile(file, was);
      const git = (...args: string[]): void => {
        execFileSync('git', ['-c', 'user.name=Robin Example', '-c', 'user.email=robin@example.org', '-c', 'commit.gpgsign=false', ...args], {
          cwd: d,
          stdio: 'ignore',
          env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
        });
      };
      git('init', '-q', '-b', 'main');
      git('add', '-A');
      git('commit', '-q', '-m', 'Draft of the paper');
      await writeFile(file, now.replace('mathematical physics.\n', `mathematical physics.\n${added}`));
    });
    const m = await launch('light', settings('light', { fontSize: 12 }, { sidebar: false, split: 0.46 }));
    try {
      const p = m.page;
      await m.openFolder(dir);
      await m.settled('first typeset');
      await openFile(m, path.join(dir, intro));
      await m.menu('cmd:view.spread');
      await m.menu('cmd:view.thumbnails');
      await p.getByTestId('viewer-thumbnails').waitFor({ state: 'visible' });
      await m.menu('zoom-fit-width');
      await sleep(1500);
      await waitUntil('the git marks', async () => (await p.locator('.cm-tf-change').count()) >= 3, 30_000);
      await m.cursor(await lineOf(m, 'Their notation is'), 1);
      await sleep(3500);
      await previewPageTop(m, 0, 8);
      await rest(m);
      await shot(p, 'git-spread.png', [2880, 1800]);
    } finally {
      await m.close();
    }
  },

  /** docs/inserting.html "Changing a key": Underline refused ⌘B, which is Bold's. */
  async shortcuts() {
    const dir = await project('ring-keys');
    const m = await launch('light', settings('light'));
    try {
      const p = m.page;
      await m.openFolder(dir);
      await m.settled('first typeset');
      await m.menu('cmd:app.keyboard-shortcuts');
      await p.getByTestId('shortcuts-page').waitFor({ state: 'visible' });
      await p.getByTestId('shortcut-key-insert.underline').click();
      await sleep(200);
      await p.keyboard.press('Meta+B');
      await p.getByTestId('shortcut-message-insert.underline').waitFor({ state: 'visible' });
      console.log(`  message: ${await p.getByTestId('shortcut-message-insert.underline').innerText()}`);
      await sleep(500);
      const b = (await p.getByTestId('shortcuts-page').locator('.ks-box').boundingBox())!;
      console.log(`  box ${JSON.stringify(b)}`);
      await rest(m);
      await shot(p, 'shortcuts.png', [1436, 1546], { x: Math.round(b.x + b.width / 2 - 359), y: Math.round(b.y), width: 718, height: 773 });
    } finally {
      await m.close();
    }
  },

  /** docs/bibliographies.html "biber": the notice of a project not allowed to run programs. */
  async trust() {
    const dir = await project('ring-biber', async (d) => {
      const main = path.join(d, 'main.tex');
      await edit(main, '\\usepackage{natbib}\n\\renewcommand{\\bibfont}{\\raggedright}\n', '\\usepackage[backend=biber,style=authoryear,natbib=true,maxcitenames=2]{biblatex}\n\\addbibresource{refs.bib}\n');
      await edit(main, '\\bibliographystyle{plainnat}\n\\bibliography{refs}\n', '\\printbibliography\n');
    });
    const m = await launch('light', settings('light', { fontSize: 13 }, { sidebar: false, split: 0.5 }), { width: 1210, height: 640 });
    try {
      const p = m.page;
      await m.openFolder(dir);
      await waitUntil('the notice', async () => (await p.getByTestId('programs-allow').count()) > 0, 300_000);
      await m.settled('first typeset');
      await m.menu('zoom-fit-width');
      await sleep(1500);
      // the introduction in the preview, its citations shown as their keys
      await previewPageTop(m, 0, -Number(process.env.TRUST_SCROLL ?? 560));
      console.log(`  notice: ${await p.getByTestId('notice').first().innerText()}`);
      await rest(m);
      await shot(p, 'trust.png', [2420, 1280]);
    } finally {
      await m.close();
    }
  },

  /** docs/writing.html "Hard wrap": Rewrap File in fill mode and in sentence mode, column 64. */
  async 'wrap-modes'() {
    const dir = await project('ring-wrap');
    const toml = path.join(dir, '.texforge.toml');
    const m = await launch('light', settings('light', { fontSize: 13 }, { sidebar: false, split: 0.418 }));
    const halves: string[] = [];
    try {
      const p = m.page;
      for (const mode of ['fill', 'sentence'] as const) {
        await writeFile(toml, `[project]\nmain = "main.tex"\n\n[wrap]\nmode = "${mode}"\ncolumn = 64\n`);
        if (mode === 'fill') {
          await m.openFolder(dir);
          await m.settled('first typeset');
          await openFile(m, path.join(dir, 'sections/introduction.tex'));
        }
        await waitUntil(`wrap ${mode}`, async () => (await p.getByTestId('editor-text').evaluate((el) => (el as unknown as { texforgeEditor: { wrap(): { mode: string; column: number } } }).texforgeEditor.wrap().column)) === 64 && (await p.getByTestId('editor-text').evaluate((el) => (el as unknown as { texforgeEditor: { wrap(): { mode: string } } }).texforgeEditor.wrap().mode)) === mode, 30_000);
        await m.cursor(await lineOf(m, 'When Fourier presented'), 1);
        await m.menu('rewrap-file');
        await sleep(800);
        await m.cursor(await lineOf(m, '\\section{Introduction}'), 1);
        await editorTopLine(m, 1);
        await rest(m);
        // the editor from below its toolbar: the tab row, with the mode and column, at the top
        const ed = await box(p, 'editor-pane');
        const tb = await box(p, 'toolbar');
        const name = `wrap-${mode}.png`;
        await shot(p, name, [1200, 1200], { x: ed.x, y: tb.y + tb.height, width: 600, height: 600 });
        halves.push(path.join(OUT, name));
        written.pop();
        // back to the text as it was, for the next mode
        await p.getByTestId('editor-text').focus();
        await p.keyboard.press('Meta+z');
        await sleep(400);
      }
    } finally {
      await m.close();
    }
    const out = path.join(OUT, 'wrap-modes.png');
    execFileSync('magick', [...halves, '+append', out]);
    for (const h of halves) await rm(h);
    if ((await pixelSize(out)).join('×') !== '2400×1200') throw new Error('wrap-modes.png: not 2400×1200');
    written.push(out);
    console.log('  wrap-modes.png 2400×1200');
  },

  /** docs/inserting.html "The symbol palette", with five symbols used (both appearances). */
  async symbols() {
    const dir = await project('ring-symbols');
    const m = await launch('light', settings('light'));
    try {
      await m.openFolder(dir);
      await m.settled('first typeset');
      // in the abstract's mathematics, where the symbols go
      await m.cursorAfter('$R^2/\\kappa');
      await m.menu('cmd:insert.symbols');
      await waitUntil('the palette', () => m.app.windows().some((w) => w.url().endsWith('/palette.html')), 10_000);
      const pal = m.app.windows().find((w) => w.url().endsWith('/palette.html'))!;
      await pal.getByTestId('palette-symbol').first().waitFor({ state: 'attached' });
      for (const name of ['alpha', 'beta', 'lambda', 'omega', 'Gamma']) {
        await pal.getByTestId('palette-symbol').filter({ hasText: new RegExp(`\\\\${name}$`) }).first().click();
        await sleep(300);
      }
      // the click on \Gamma scrolled the palette to the capitals: back to the top
      await pal.getByTestId('palette-body').evaluate((el) => {
        for (let e: Element | null = el; e; e = e.parentElement) e.scrollTop = 0;
      });
      await pal.mouse.move(1, 1);
      await sleep(600);
      await shot(pal, 'symbols-light.png', [1040, 1104]);
      await m.menu('theme-dark');
      await pal.emulateMedia({ colorScheme: 'dark' });
      await sleep(1500);
      await shot(pal, 'symbols-dark.png', [1040, 1104]);
    } finally {
      await m.close();
    }
  },
};

const names = ONLY.size ? [...ONLY] : Object.keys(SHOTS);
for (const n of names) {
  const s = SHOTS[n];
  if (!s) throw new Error(`no picture ${n}; there are ${Object.keys(SHOTS).join(', ')}`);
  console.log(`${n}:`);
  await s();
}
if (written.length && !process.env.NO_PNGQUANT) {
  try {
    execFileSync('pngquant', ['--quality', '75-95', '--speed', '1', '--strip', '--skip-if-larger', '--force', '--ext', '.png', ...written.filter((f) => f.endsWith('.png'))], { stdio: 'inherit' });
    console.log(`pngquant: ${written.length} pictures made smaller`);
  } catch (e) {
    const status = (e as { status?: number }).status;
    if ((e as { code?: string }).code === 'ENOENT') console.log('pngquant is not on the PATH: the pictures are left as they are');
    else if (status !== 98 && status !== 99) throw e;
  }
}
