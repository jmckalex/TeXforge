/**
 * The side bar's file icons in the real renderer (handover/file-icons.md), driven as the shell's
 * smoke test is, headless, by Playwright's Electron support:
 *
 *   corpus/article and a scratch project holding one file of each TeX kind and the folders
 *   figures/, chapters/, src/: every row has an icon that loaded (naturalWidth > 0); a folder's
 *   icon changes when it is opened (by name: figures and src have their own, chapters the plain
 *   folder); generated files are dimmed; rows are exactly as high as a row drawn as before the
 *   icons, and the text sits on the same baseline; a light page takes light variants, a dark
 *   one the ordinary icons. Screenshots of the side bar in both themes are written to
 *   test/artifacts/.
 *
 *   npm run build -w @texforge/app
 *   (cd packages/app && node --test --test-concurrency=1 test/smoke/file-icons.e2e.ts)
 *
 * TEXFORGE_APP_DIR names another built app (a folder with main.cjs, renderer/, and a
 * package.json whose main is main.cjs) instead of packages/app with its out/.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const repoDir = path.resolve(appDir, '../..');
const builtApp = process.env.TEXFORGE_APP_DIR ? path.resolve(process.env.TEXFORGE_APP_DIR) : appDir;
const electronPath = createRequire(import.meta.url)('electron') as string;
const artifacts = path.join(appDir, 'test', 'artifacts');

/** One file of each TeX kind (the owner's list), a few others, and three folders. */
const KINDS = [
  'main.tex', 'extra.ltx', 'mystyle.sty', 'myclass.cls', 'pkg.dtx', 'pkg.ins', 'defs.def', 't1cmr.fd', 'local.cfg', 'size10.clo',
  'diagram.tikz', 'plot.pgf', 'fig.mp', 'logo.mf',
  'refs.bib', 'style.bst', 'custom.bbx', 'custom.cbx', 'english.lbx', 'main.bbl',
  'main.aux', 'main.toc', 'main.lof', 'main.lot', 'main.out', 'main.idx', 'main.ind', 'main.ilg', 'main.glo', 'main.gls', 'main.glg',
  'main.blg', 'main.bcf', 'main.run.xml', 'main.fls', 'main.fdb_latexmk', 'main.synctex', 'main.synctex.gz', 'main.nav', 'main.snm',
  'main.vrb', 'main.log',
  'pdflatex.fmt', 'cmr10.tfm', 'cmr10.vf', 'cmr10.pfb', 'font.otf', 'font.ttf', 'pdftex.map', 't1.enc',
  '.texforge.toml', 'latexmkrc',
];
const OTHERS = ['figures/plot.pdf', 'figures/photo.png', 'figures/flow.puml', 'chapters/intro.tex', 'chapters/appendix/notes.tex', 'src/macros.sty'];
const GENERATED = new Set(['main.bbl', ...KINDS.filter((n) => /\.(aux|toc|lof|lot|out|idx|ind|ilg|glo|gls|glg|blg|bcf|run\.xml|fls|fdb_latexmk|synctex(\.gz)?|nav|snm|vrb|log)$/.test(n))]);

let tmp = '';
let kinds = '';
const launched: Array<{ app: ElectronApplication; pid: number | undefined; userData: string }> = [];

function strays(userData: string): number[] {
  try {
    return execFileSync('pgrep', ['-f', userData], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map(Number)
      .filter((pid) => pid !== process.pid);
  } catch {
    return [];
  }
}

async function waitUntil(what: string, check: () => Promise<boolean> | boolean, timeout = 20_000): Promise<void> {
  const end = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Launch the app on a project folder (named on the command line), headless. */
async function open(project: string): Promise<{ app: ElectronApplication; page: Page }> {
  const userData = await mkdtemp(path.join(tmp, 'user-data-'));
  const app = await electron.launch({
    executablePath: electronPath,
    args: [builtApp, project],
    cwd: appDir,
    env: { ...process.env, TEXFORGE_HEADLESS: '1', TEXFORGE_USER_DATA: userData },
    timeout: 60_000,
  });
  launched.push({ app, pid: app.process().pid, userData });
  const page = await app.firstWindow();
  await page.locator('[data-testid="sidebar-files"] .sb-item').first().waitFor({ state: 'attached', timeout: 30_000 });
  return { app, page };
}

async function close(app: ElectronApplication): Promise<void> {
  const i = launched.findIndex((l) => l.app === app);
  const { pid, userData } = launched[i]!;
  launched.splice(i, 1);
  await Promise.race([app.close().catch(() => undefined), new Promise((r) => setTimeout(r, 10_000))]);
  for (const p of [pid, ...strays(userData)]) {
    try {
      if (p !== undefined) process.kill(p, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
}

interface Row {
  path: string;
  type: 'file' | 'folder';
  icon: string;
  src: string;
  loaded: boolean;
  naturalWidth: number;
  quiet: boolean;
  opacity: string;
  height: number;
  textTop: number;
  textBottom: number;
}

/** Every row of the file tree, once every icon has finished loading. */
async function rows(page: Page): Promise<Row[]> {
  await waitUntil('every icon to load', () =>
    page.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('[data-testid="sidebar-files"] img.sb-icon')].every((i) => i.complete)),
  );
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="sidebar-files"] .sb-item')].map((li) => {
      const button = li.querySelector('button')!;
      const img = button.querySelector<HTMLImageElement>('img.sb-icon');
      const name = button.querySelector('.sb-name')!;
      const range = document.createRange();
      range.selectNodeContents(name.firstChild!);
      const r = li.getBoundingClientRect();
      const t = range.getBoundingClientRect();
      return {
        path: button.dataset.path ?? '',
        type: button.dataset.testid === 'folder-entry' ? 'folder' : 'file',
        icon: img?.dataset.icon ?? '',
        src: img?.getAttribute('src') ?? '',
        loaded: Boolean(img?.complete && img.naturalWidth > 0),
        naturalWidth: img?.naturalWidth ?? 0,
        quiet: img?.classList.contains('quiet') ?? false,
        opacity: img ? getComputedStyle(img).opacity : '',
        height: r.height,
        textTop: t.top - r.top,
        textBottom: t.bottom - r.top,
      } as const;
    }),
  );
}

/** A row drawn as the side bar drew every file before the icons: its height and text box. */
async function plainRow(page: Page): Promise<{ height: number; textTop: number; textBottom: number }> {
  return page.evaluate(() => {
    const panel = document.querySelector('[data-testid="sidebar-files"]')!;
    const list = document.createElement('ul');
    list.className = 'sb-list';
    const li = document.createElement('li');
    li.className = 'sb-item';
    const button = document.createElement('button');
    button.className = 'sb-link';
    button.textContent = 'main.tex';
    li.append(button);
    list.append(li);
    panel.append(list);
    const range = document.createRange();
    range.selectNodeContents(button.firstChild!);
    const r = li.getBoundingClientRect();
    const t = range.getBoundingClientRect();
    list.remove();
    return { height: r.height, textTop: t.top - r.top, textBottom: t.bottom - r.top };
  });
}

async function assertRowsLikePlain(page: Page, all: Row[], label: string): Promise<void> {
  const plain = await plainRow(page);
  for (const r of all) {
    assert.equal(r.height, plain.height, `${label}: ${r.path} is ${r.height}px high, a plain row ${plain.height}px`);
    assert.equal(r.textTop, plain.textTop, `${label}: ${r.path}'s text top moved`);
    assert.equal(r.textBottom, plain.textBottom, `${label}: ${r.path}'s text bottom moved`);
  }
  console.log(`# ${label}: ${all.length} rows, each ${plain.height}px high (a plain row: ${plain.height}px), text at ${plain.textTop}–${plain.textBottom}px`);
}

function assertAllLoaded(all: Row[], label: string): void {
  assert.ok(all.length > 0, `${label}: no rows`);
  for (const r of all) assert.ok(r.loaded, `${label}: ${r.path}'s icon ${r.src} did not load (naturalWidth ${r.naturalWidth})`);
}

const row = (all: Row[], p: string): Row => {
  const r = all.find((x) => x.path === p);
  assert.ok(r, `no row for ${p}`);
  return r;
};

async function openFolder(page: Page, folder: string): Promise<void> {
  await page.locator(`[data-testid="folder-entry"][data-path="${folder}"]`).click();
  await waitUntil(`${folder} open`, async () => (await page.locator(`[data-testid="folder-entry"][data-path="${folder}"]`).getAttribute('aria-expanded')) === 'true');
}

/** The side bar alone, as a PNG, with the pointer away from it (no row in its hover colour). */
async function screenshot(page: Page, file: string): Promise<void> {
  await mkdir(artifacts, { recursive: true });
  await page.mouse.move(800, 300);
  await page.getByTestId('sidebar').screenshot({ path: path.join(artifacts, file) });
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-icons-e2e-')));
  kinds = path.join(tmp, 'kinds');
  for (const n of [...KINDS, ...OTHERS]) {
    await mkdir(path.dirname(path.join(kinds, n)), { recursive: true });
    const text =
      n === 'main.tex' ? '\\documentclass{article}\n\\begin{document}\nHello.\n\\end{document}\n' : n === '.texforge.toml' ? '[project]\nmain = "main.tex"\n' : '% x\n';
    await writeFile(path.join(kinds, n), text);
  }
});

after(async () => {
  for (const { app } of [...launched]) await close(app);
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('corpus/article: every row has an icon that loaded, as high as before', async () => {
  const { app, page } = await open(path.join(repoDir, 'corpus', 'article'));
  try {
    await page.emulateMedia({ colorScheme: 'light' });
    const all = await rows(page);
    assertAllLoaded(all, 'article');
    assert.equal(row(all, 'main.tex').icon, 'tex');
    await assertRowsLikePlain(page, all, 'article');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1100, 420));
    await screenshot(page, 'sidebar-article-light.png');
    await page.emulateMedia({ colorScheme: 'dark' });
    await waitUntil('dark page', () => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches));
    assertAllLoaded(await rows(page), 'article, dark');
    await screenshot(page, 'sidebar-article-dark.png');
  } finally {
    await close(app);
  }
});

test('a project of every TeX kind: icons, folders opening, dimming, row heights, both themes', async () => {
  const { app, page } = await open(kinds);
  try {
    await page.emulateMedia({ colorScheme: 'light' });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1100, 1600));

    // Closed: the folders at the top, then every kind, each with an icon of its own.
    let all = await rows(page);
    assertAllLoaded(all, 'closed');
    assert.deepEqual(
      all.filter((r) => r.type === 'folder').map((r) => [r.path, r.icon]),
      [
        ['chapters', 'folder'],
        ['figures', 'folder-images'],
        ['src', 'folder-src'],
      ],
    );
    for (const name of KINDS) {
      const r = row(all, name);
      assert.notEqual(r.icon, 'file', `${name} is drawn as a plain file`);
      assert.equal(r.quiet, GENERATED.has(name), `${name}: dimmed ${r.quiet}`);
      assert.equal(Number(r.opacity) < 1, GENERATED.has(name), `${name}: opacity ${r.opacity}`);
    }
    await assertRowsLikePlain(page, all, 'closed');

    // Opening a folder changes its icon to the open one of the same name.
    const before = new Map(all.filter((r) => r.type === 'folder').map((r) => [r.path, r]));
    for (const folder of ['figures', 'chapters', 'src', 'chapters/appendix']) {
      await openFolder(page, folder);
      all = await rows(page);
      assertAllLoaded(all, `${folder} open`);
      const now = row(all, folder);
      const was = before.get(folder)?.icon ?? 'folder';
      assert.equal(now.icon, `${was}-open`, `${folder}: ${was} → ${now.icon}`);
      assert.notEqual(now.src, before.get(folder)?.src);
    }
    assert.equal(row(all, 'figures/plot.pdf').icon, 'pdf');
    assert.equal(row(all, 'figures/photo.png').icon, 'image');
    assert.equal(row(all, 'chapters/appendix/notes.tex').icon, 'tex');
    assert.equal(row(all, 'src/macros.sty').icon, 'sty');
    await assertRowsLikePlain(page, all, 'open');

    // Light page: light variants where the set has one (PlantUML's icon has).
    assert.match(row(all, 'figures/flow.puml').src, /^file-icons\/uml_light\.svg$/);
    assert.match(row(all, 'main.tex').src, /^file-icons\/tex\.svg$/);
    await screenshot(page, 'sidebar-light.png');

    // Dark page: the ordinary icons, drawn again when the appearance changes.
    await page.emulateMedia({ colorScheme: 'dark' });
    await waitUntil('the tree redrawn for a dark page', async () => (await page.locator('[data-path="figures/flow.puml"] img').getAttribute('src')) === 'file-icons/uml.svg');
    all = await rows(page);
    assertAllLoaded(all, 'dark');
    assert.equal(all.filter((r) => r.src.includes('_light')).length, 0, 'no light variant on a dark page');
    assert.equal(row(all, 'figures').icon, 'folder-images-open', 'folders stay open across a redraw');
    await assertRowsLikePlain(page, all, 'dark');
    await screenshot(page, 'sidebar-dark.png');

    // And closing a folder gives the closed icon back.
    await page.locator('[data-testid="folder-entry"][data-path="src"]').click();
    await waitUntil('src closed', async () => (await page.locator('[data-testid="folder-entry"][data-path="src"]').getAttribute('aria-expanded')) === 'false');
    all = await rows(page);
    assert.equal(row(all, 'src').icon, 'folder-src');
    assert.ok(!all.some((r) => r.path === 'src/macros.sty'));
  } finally {
    await close(app);
  }
});
