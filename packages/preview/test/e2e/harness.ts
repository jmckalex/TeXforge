/**
 * Drives the app built with the fixture session (bin/app-with-fixture.ts) in a real, hidden
 * Electron window through playwright-core, as the shell's smoke test does: user data in a
 * temporary directory, every process started stopped at the end, nothing downloaded.
 *
 * The viewer is reached through its pane's root element (`texforgeViewer`, src/pane.ts).
 */
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { buildFixtureApp, fixtureAppDir } from '../../bin/app-with-fixture.ts';
import { buildFixtureDocs, FIXTURE_BUILD_DIR, FIXTURE_DOCS_DIR, LONG_JOBS } from '../fixture/build.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const electronPath = createRequire(path.join(here, '../../../app/package.json'))('electron') as string;

export interface Launched {
  app: ElectronApplication;
  page: Page;
  project: string;
  /** Console errors and CSP violations seen in the window. */
  problems: string[];
  close(): Promise<void>;
}

let built = false;
let editVersion = 1000;
export async function prepare(): Promise<void> {
  if (built) return;
  buildFixtureDocs();
  await buildFixtureApp();
  built = true;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Launches the fixture app hidden, opens the fixture project (`long.tex`), waits until its pages are drawn. */
export async function launch(o: { cycle?: string; editMs?: number; width?: number; height?: number; env?: Record<string, string> } = {}): Promise<Launched> {
  await prepare();
  editVersion = 1000;
  const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-viewer-')));
  const project = path.join(tmp, 'long');
  const userData = path.join(tmp, 'user-data');
  await mkdir(project);
  await mkdir(userData);
  await copyFile(path.join(FIXTURE_DOCS_DIR, 'long.tex'), path.join(project, 'long.tex'));
  for (const job of Object.keys(LONG_JOBS)) for (const ext of ['pdf', 'synctex']) await copyFile(path.join(FIXTURE_BUILD_DIR, `${job}.${ext}`), path.join(project, `${job}.${ext}`));
  await writeFile(path.join(project, '.texforge.toml'), '[project]\nmain = "long.tex"\n');

  const app = await electron.launch({
    executablePath: electronPath,
    args: [fixtureAppDir],
    cwd: fixtureAppDir,
    env: {
      ...process.env,
      TEXFORGE_HEADLESS: '1',
      TEXFORGE_HEADLESS_DIALOGS: '1',
      TEXFORGE_USER_DATA: userData,
      TEXFORGE_FIXTURE_CYCLE: o.cycle ?? 'base,-v',
      TEXFORGE_FIXTURE_EDIT_MS: String(o.editMs ?? 0),
      TEXFORGE_FIXTURE_PAGE_MS: '1',
      ...o.env,
    },
    timeout: 60_000,
  });
  const pids = new Set<number>();
  const mainPid = app.process().pid;
  const strays = (): number[] => {
    try {
      return execFileSync('pgrep', ['-f', userData], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number).filter((p) => p !== process.pid);
    } catch {
      return [];
    }
  };
  const close = async (): Promise<void> => {
    const closing = app.close().catch(() => undefined);
    await Promise.race([closing, new Promise((r) => setTimeout(r, 10_000))]);
    for (const pid of [mainPid, ...pids, ...strays()]) if (pid !== undefined && alive(pid)) process.kill(pid, 'SIGKILL');
    await rm(tmp, { recursive: true, force: true });
  };
  const problems: string[] = [];
  try {
    const page = await app.firstWindow();
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    await page.getByTestId('welcome').waitFor({ state: 'visible' });
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setContentSize(size.width, size.height), { width: o.width ?? 1400, height: o.height ?? 1000 });
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as typeof dialog.showOpenDialog;
      // Headless, the app shows no dialog at all and asks its path seam instead (packages/app/src/main/prompt.ts).
      (globalThis as { texforgePathSeam?: unknown }).texforgePathSeam = async () => dir;
      // Questions (with TEXFORGE_HEADLESS_DIALOGS) are recorded and answered with their cancel
      // button, except closing with unsaved changes: Don't Save, so that closing never hangs.
      const g = globalThis as { texforgePromptSeam?: unknown; texforgeAsked?: Array<{ purpose: string; detail?: string }> };
      g.texforgeAsked = [];
      g.texforgePromptSeam = (purpose: string, options: { detail?: string; cancelId: number; buttons: string[] }) => {
        g.texforgeAsked!.push({ purpose, detail: options.detail });
        const dontSave = options.buttons.findIndex((b) => /^Don.t Save$/.test(b));
        return purpose === 'close' && dontSave >= 0 ? dontSave : options.cancelId;
      };
    }, project);
    await app.evaluate(({ Menu, BrowserWindow }) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById('open-folder');
      if (!item) throw new Error('no open-folder menu item');
      item.click(undefined, BrowserWindow.getAllWindows()[0], undefined);
    });
    for (const pid of await app.evaluate(({ app: a }) => a.getAppMetrics().map((m) => m.pid))) pids.add(pid);
    await waitFor(page, 'the document drawn', () => {
      const d = viewer();
      const c = d.controller;
      const vis = c.visibleRange();
      if (!vis || c.layout.count !== 60 || d.readyWorkers() < d.workers) return false;
      for (let i = vis.first; i <= vis.last; i++) if (!c.visibleCoverage(i)?.covered) return false;
      return true;
    });
    return { app, page, project, problems, close };
  } catch (err) {
    await close();
    throw err;
  }
}

/** In the page: the viewer's debug handle. (Serialised into page.evaluate; keep it self-contained.) */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare function viewer(): any;

/** Installs `viewer()` in the page (once per page). */
export async function installHelpers(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    w.viewer = () => (document.querySelector('[data-testid=viewer]') as unknown as { texforgeViewer: unknown }).texforgeViewer;
  });
}

export async function waitFor(page: Page, what: string, check: () => boolean, timeout = 30_000): Promise<void> {
  await installHelpers(page);
  const end = Date.now() + timeout;
  for (;;) {
    if (await page.evaluate(check).catch(() => false)) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * One edit, sent to the session as the editor would send a keystroke (`files`), through the
 * viewer's host: an inserted space, or its deletion, so the text stays the same. The fixture
 * session answers with the next variant of its cycle.
 */
export async function edit(page: Page): Promise<void> {
  const v = ++editVersion;
  await page.evaluate((version) => {
    const enc = new TextEncoder();
    const edits = version % 2 === 1 ? [{ from: 0, to: 0, insert: enc.encode('%') }] : [{ from: 0, to: 1, insert: new Uint8Array() }];
    viewer().send({ type: 'files', changes: [{ file: 'long.tex', version, edits }] });
  }, v);
}
