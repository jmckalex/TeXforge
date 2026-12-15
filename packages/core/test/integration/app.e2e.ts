/**
 * Gate 7 of the integration (handover/integration.md): the app runs the real session.
 *
 *   open corpus/article → real `page` messages of kind pdf-objects (Resources before them, Sync
 *   after them) and settled;  type → an updated page;  open corpus/fontspec (LuaLaTeX, its
 *   engine named in .texforge.toml) → its pages, and a keystroke's updated page;  kill the core →
 *   it restarts, the project reopens and is typeset again.
 *
 * The app is bundled the way packages/app/bin/build.ts bundles it (its own `configs()`), into
 * packages/core/build/app-e2e/ rather than packages/app/out (other work uses that), and run
 * headless with Playwright's Electron support, as the shell's smoke test does: no window is
 * shown, user data (and with it the format cache) in a temporary directory. The project is a copy
 * of corpus/article. The session's messages are read from the page's port to the core by an
 * init script, so the test does not depend on how the preview pane shows them.
 *
 *   node --test --test-timeout=600000 packages/core/test/integration/app.e2e.ts
 *
 * Every process started is stopped at the end.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const APP = path.join(REPO, 'packages/app');
const OUT = path.join(REPO, 'packages/core/build/app-e2e/out');
const electronPath = createRequire(import.meta.url)('electron') as string;

interface Seen {
  type: string;
  epoch?: number;
  index?: number;
  kind?: string;
  provisional?: boolean;
  phase?: string;
  detail?: string;
  objects?: number;
  at: number;
}

let tmp = '';
let project = '';
let luaProject = '';
let userData = '';
let app: ElectronApplication | null = null;
let page: Page;
let mainPid: number | undefined;
const corePids = new Set<number>();

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function strays(): number[] {
  try {
    return execFileSync('pgrep', ['-f', userData], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number).filter((p) => p !== process.pid);
  } catch {
    return [];
  }
}

async function waitUntil(what: string, check: () => Promise<boolean> | boolean, timeout = 60_000): Promise<void> {
  const end = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const seen = (p: Page = page): Promise<Seen[]> => p.evaluate(() => (window as unknown as { __tf: { msgs: Seen[] } }).__tf.msgs.slice());

async function corePidsNow(): Promise<number[]> {
  return app!.evaluate(({ app: a }) =>
    a.getAppMetrics().filter((m) => m.type === 'Utility' && (m.name === 'TeXforge Core' || m.serviceName === 'TeXforge Core')).map((m) => m.pid),
  );
}

/** The app's bundles, from its own build configuration, written to OUT. */
async function buildApp(): Promise<void> {
  const build = (await import(path.join(APP, 'bin/build.ts'))) as typeof import('../../../app/bin/build.ts');
  const assets = (await import('@texforge/preview/assets')) as typeof import('@texforge/preview/assets');
  await rm(OUT, { recursive: true, force: true });
  await Promise.all(
    build.configs().map((c) => {
      const rel = path.relative(path.join(APP, 'out'), path.resolve(APP, c.options.outfile!));
      return esbuild.build({ ...c.options, outfile: path.join(OUT, rel), logLevel: 'error' });
    }),
  );
  await mkdir(path.join(OUT, 'renderer'), { recursive: true });
  await copyFile(path.join(APP, 'src/renderer/index.html'), path.join(OUT, 'renderer/index.html'));
  await copyFile(assets.mupdfWasm, path.join(OUT, 'renderer', assets.MUPDF_WASM_FILE));
}

/** Records every session message the page receives on its port to the core (in the page). */
const HOOK = `
  window.__tf = { msgs: [] };
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.type !== 'texforge:core-port' || ev.ports.length !== 1) return;
    // The app's link sends a page or Sync identical to the last one of its index as a marker
    // (packages/app/src/shared/dedup-link.ts): recorded as the session message it stands for.
    const kinds = {};
    ev.ports[0].addEventListener('message', (e) => {
      const m = e.data || {};
      if (m.type === 'dedup-reset') return;
      const type = m.type === 'same-page' ? 'page' : m.type === 'same-sync' ? 'sync' : m.type;
      const s = { type, at: Date.now() };
      if (typeof m.epoch === 'number') s.epoch = m.epoch;
      if (typeof m.index === 'number') s.index = m.index;
      if (m.type === 'page') kinds[m.index] = m.output && m.output.kind;
      if (type === 'page') { s.kind = kinds[m.index]; s.provisional = m.provisional === true; }
      if (m.type === 'status') { s.phase = m.phase; if (m.detail) s.detail = m.detail; }
      if (m.type === 'resources') s.objects = m.objects.length;
      window.__tf.msgs.push(s);
    });
  });
`;

before(async () => {
  await buildApp();
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-app-e2e-')));
  project = path.join(tmp, 'article');
  userData = path.join(tmp, 'user-data');
  await mkdir(userData);
  await cp(path.join(REPO, 'corpus/article'), project, { recursive: true });
  luaProject = path.join(tmp, 'fontspec');
  await cp(path.join(REPO, 'corpus/fontspec'), luaProject, { recursive: true });
  // A warm format cache, when the caller has one (TEXFORGE_E2E_FORMATS): the cold build is gate 5's.
  const warm = process.env.TEXFORGE_E2E_FORMATS;
  if (warm && fs.existsSync(warm)) await cp(warm, path.join(userData, 'texmf-var', 'formats'), { recursive: true });
  // And LuaLaTeX's cache trees (TEXFORGE_E2E_LUATEX: a data directory's texmf-var/luatex).
  const warmLua = process.env.TEXFORGE_E2E_LUATEX;
  if (warmLua && fs.existsSync(warmLua)) await cp(warmLua, path.join(userData, 'texmf-var', 'luatex'), { recursive: true });

  app = await electron.launch({
    executablePath: electronPath,
    args: [path.join(OUT, 'main.cjs')],
    cwd: tmp,
    env: { ...process.env, TEXFORGE_HEADLESS: '1', TEXFORGE_USER_DATA: userData },
    timeout: 60_000,
  });
  mainPid = app.process().pid;
  page = await app.firstWindow();
  await app.context().addInitScript(HOOK);
  await page.reload();
  await page.getByTestId('welcome').waitFor({ state: 'visible' });
});

after(async () => {
  if (app) {
    const closing = app.close().catch(() => undefined);
    await Promise.race([closing, new Promise((r) => setTimeout(r, 10_000))]);
  }
  for (const pid of [mainPid, ...corePids, ...strays()]) if (pid !== undefined && alive(pid)) process.kill(pid, 'SIGKILL');
  if (tmp) await rm(tmp, { recursive: true, force: true });
  await rm(path.dirname(OUT), { recursive: true, force: true });
});

const settledAfter = async (from: number, epochAbove: number, what: string, timeout = 120_000, p: Page = page): Promise<Seen> => {
  let hit: Seen | undefined;
  await waitUntil(what, async () => {
    hit = (await seen(p)).slice(from).find((m) => m.type === 'status' && m.phase === 'settled' && (m.epoch ?? 0) > epochAbove);
    return hit !== undefined;
  }, timeout);
  return hit!;
};

let windowWindowsOk = false;

test('the window is hidden', async () => {
  const w = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((x) => x.isVisible()));
  assert.deepEqual(w, [false]);
  windowWindowsOk = true;
});

test('open corpus/article: pdf-objects pages, Resources before them, Sync after them, settled', async () => {
  assert.ok(windowWindowsOk);
  await app!.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as typeof dialog.showOpenDialog;
    // Headless, the app answers file dialogs through its path seam (packages/app/src/main/prompt.ts).
    (globalThis as { texforgePathSeam?: unknown }).texforgePathSeam = () => dir;
  }, project);
  const t0 = Date.now();
  await app!.evaluate(({ Menu, BrowserWindow }) => {
    Menu.getApplicationMenu()!.getMenuItemById('open-folder')!.click(undefined, BrowserWindow.getAllWindows()[0], undefined);
  });
  const settled = await settledAfter(0, 0, 'the project settled');
  const msgs = await seen();
  const pages = msgs.filter((m) => m.type === 'page');
  assert.ok(pages.length >= 6, `pages received: ${pages.length}`);
  assert.ok(pages.every((p) => p.kind === 'pdf-objects'), `kinds: ${[...new Set(pages.map((p) => p.kind))].join(', ')}`);
  const firstPage = msgs.findIndex((m) => m.type === 'page');
  assert.ok(msgs.findIndex((m) => m.type === 'resources') < firstPage, 'Resources precede the first page');
  assert.ok(msgs.slice(firstPage).some((m) => m.type === 'sync'), 'Sync arrives');
  const final = new Set(pages.filter((p) => p.epoch === settled.epoch).map((p) => p.index));
  assert.deepEqual([...final].sort((a, b) => a! - b!), [0, 1, 2, 3, 4, 5], 'six pages current at settled');
  console.log(`# open → settled ${Date.now() - t0} ms; first page ${pages[0]!.at - t0} ms; ${msgs.length} messages`);
});

test('type: an updated page arrives', async () => {
  const before = await seen();
  const epoch = Math.max(...before.filter((m) => typeof m.epoch === 'number').map((m) => m.epoch!));
  // The cursor after "Look at a page" in the first paragraph, through the editor's probe.
  await page.getByTestId('editor-text').evaluate((el) => {
    const ed = (el as HTMLElement & { texforgeEditor: { text(): string; select(a: number): void } }).texforgeEditor;
    const at = ed.text().indexOf('Look at a page');
    if (at < 0) throw new Error('no anchor text in the editor');
    ed.select(at);
  });
  await page.getByTestId('editor-text').focus();
  const t0 = Date.now();
  await page.keyboard.type('Now, ');
  const settled = await settledAfter(before.length, epoch, 'typing settled');
  const after = (await seen()).slice(before.length);
  const updated = after.filter((m) => m.type === 'page' && m.kind === 'pdf-objects' && (m.epoch ?? 0) > epoch);
  assert.ok(updated.length > 0, 'pages of a new epoch after typing');
  assert.ok(after.some((m) => m.type === 'invalidated'), 'invalidated');
  console.log(`# first updated page ${updated[0]!.at - t0} ms after the first key; settled in epoch ${settled.epoch}`);
});

/** Open a folder through the menu, as the user does (the dialog answered by the path seam). */
async function openFolder(dir: string): Promise<void> {
  await app!.evaluate(({ dialog }, d) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [d] })) as typeof dialog.showOpenDialog;
    (globalThis as { texforgePathSeam?: unknown }).texforgePathSeam = () => d;
  }, dir);
  await app!.evaluate(({ Menu, BrowserWindow }) => {
    Menu.getApplicationMenu()!.getMenuItemById('open-folder')!.click(undefined, BrowserWindow.getAllWindows()[0], undefined);
  });
}

let luaOpened = false;
/** The LuaLaTeX project's window: a second project opens in a window of its own. */
let luaPage: Page;

test('open corpus/fontspec (LuaLaTeX): pdf-objects pages, settled, the font cache explained', async () => {
  const t0 = Date.now();
  const opened = app!.waitForEvent('window', { timeout: 60_000 });
  await openFolder(luaProject);
  luaPage = await opened;
  await luaPage.waitForLoadState('domcontentloaded');
  const w = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((x) => x.isVisible()));
  assert.deepEqual(w, [false, false], 'both windows hidden');
  // Cold (an empty user data directory): the format, the names database and the fonts' caches.
  const settled = await settledAfter(0, -1, 'the LuaLaTeX project settled', 300_000, luaPage).catch(async (e: Error) => {
    const tail = (await seen(luaPage)).slice(-40).map((m) => `${m.type} ${m.phase ?? ''} ${m.detail ?? ''} ${m.kind ?? ''} e${m.epoch ?? ''}`);
    throw new Error(`${e.message}; messages:\n${tail.join('\n')}`);
  });
  const msgs = await seen(luaPage);
  const pages = msgs.filter((m) => m.type === 'page' && m.epoch === settled.epoch);
  assert.ok(pages.length >= 2, `pages received: ${pages.length}`);
  assert.ok(pages.every((p) => p.kind === 'pdf-objects'), `kinds: ${[...new Set(pages.map((p) => p.kind))].join(', ')}`);
  assert.ok(!msgs.some((m) => m.type === 'status' && m.phase === 'failed'), 'no failure');
  const details = [...new Set(msgs.flatMap((m) => (m.type === 'status' && m.detail ? [m.detail] : [])))];
  console.log(`# LuaLaTeX open → settled ${Date.now() - t0} ms; first page ${msgs.find((m) => m.type === 'page')!.at - t0} ms; status: ${JSON.stringify(details)}`);
  luaOpened = true;
});

test('LuaLaTeX: a keystroke produces an updated page', async () => {
  assert.ok(luaOpened);
  const before = await seen(luaPage);
  const epoch = Math.max(...before.filter((m) => typeof m.epoch === 'number').map((m) => m.epoch!));
  await luaPage.getByTestId('editor-text').evaluate((el) => {
    const ed = (el as HTMLElement & { texforgeEditor: { text(): string; select(a: number): void } }).texforgeEditor;
    const at = ed.text().indexOf('Both kinds are in the font');
    if (at < 0) throw new Error('no anchor text in the editor');
    ed.select(at);
  });
  await luaPage.getByTestId('editor-text').focus();
  const t0 = Date.now();
  await luaPage.keyboard.type('Indeed, ');
  const settled = await settledAfter(before.length, epoch, 'typing settled', 120_000, luaPage);
  const after = (await seen(luaPage)).slice(before.length);
  const updated = after.filter((m) => m.type === 'page' && m.kind === 'pdf-objects' && (m.epoch ?? 0) > epoch);
  assert.ok(updated.length > 0, 'pages of a new epoch after typing');
  console.log(`# LuaLaTeX: first updated page ${updated[0]!.at - t0} ms after the first key; settled in epoch ${settled.epoch}`);
});

test('kill the core: it restarts and typesets again', async () => {
  const pids = await corePidsNow();
  assert.equal(pids.length, 1, 'one core process');
  const old = pids[0]!;
  corePids.add(old);
  const before = (await seen()).length;
  process.kill(old, 'SIGKILL');
  await waitUntil('a new core', async () => {
    const now = await corePidsNow();
    now.forEach((p) => corePids.add(p));
    return now.length === 1 && now[0] !== old;
  });
  await settledAfter(before, -1, 'settled after the restart');
  const after = (await seen()).slice(before);
  const pages = after.filter((m) => m.type === 'page');
  assert.ok(pages.length >= 6 && pages.every((p) => p.kind === 'pdf-objects'), `pages after the restart: ${pages.length}`);
  await waitUntil('old core gone', () => !alive(old), 5000);
});

test('close: no process left', async () => {
  const pids = [mainPid!, ...(await corePidsNow())];
  pids.forEach((p) => corePids.add(p));
  await app!.close();
  app = null;
  await waitUntil('all processes gone', () => pids.every((p) => !alive(p)) && strays().length === 0, 15_000);
});
