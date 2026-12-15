/**
 * The real application for the web page's screenshots and film (packages/app/test/media).
 *
 * Launched like the e2e tests (smoke/harness.ts): hidden (TEXFORGE_HEADLESS=1: no window shown,
 * no Dock icon), questions answered by prompt.ts's seams, its own user-data folder. Two
 * differences: the window is forced to a device scale factor of 2 and given a 1440×900 content
 * area, and there is no recorder between the window and the session (nothing on the keystroke
 * path but the application itself).
 *
 * Uses the app as built in packages/app/out; it does not build it.
 */

import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const REPO = path.resolve(APP_DIR, '../..');
const electronPath = createRequire(import.meta.url)('electron') as string;

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function waitUntil(what: string, check: () => Promise<boolean> | boolean, timeout = 60_000): Promise<void> {
  const end = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(40);
  }
}

export interface MediaLaunch {
  userData: string;
  settings?: Record<string, unknown>;
  width?: number;
  height?: number;
}

export class MediaApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userData: string;

  private constructor(app: ElectronApplication, page: Page, userData: string) {
    this.app = app;
    this.page = page;
    this.userData = userData;
  }

  static async launch(o: MediaLaunch): Promise<MediaApp> {
    await mkdir(o.userData, { recursive: true });
    if (o.settings) await writeFile(path.join(o.userData, 'settings.json'), JSON.stringify({ version: 1, ...o.settings }));
    const app = await electron.launch({
      executablePath: electronPath,
      args: ['--force-device-scale-factor=2', APP_DIR],
      cwd: APP_DIR,
      env: { ...process.env, TEXFORGE_HEADLESS: '1', TEXFORGE_HEADLESS_DIALOGS: '1', TEXFORGE_USER_DATA: o.userData },
      timeout: 60_000,
    });
    const page = await app.firstWindow();
    await page.getByTestId('app').waitFor({ state: 'attached' });
    const m = new MediaApp(app, page, o.userData);
    await m.installSeams();
    await m.resize(o.width ?? 1440, o.height ?? 900);
    return m;
  }

  async installSeams(): Promise<void> {
    await this.app.evaluate(({ shell }) => {
      const g = globalThis as unknown as Record<string, unknown> & { __answers: Record<string, number>; __paths: Record<string, string | null>; __prompts: unknown[] };
      g.__answers = {};
      g.__paths = {};
      g.__prompts = [];
      g.texforgePromptSeam = (purpose: string, options: { cancelId: number }) => {
        g.__prompts.push({ purpose, ...options });
        const a = g.__answers[purpose];
        return typeof a === 'number' ? a : options.cancelId;
      };
      g.texforgePathSeam = (purpose: string) => g.__paths[purpose] ?? null;
      shell.openExternal = (async () => undefined) as typeof shell.openExternal;
      shell.showItemInFolder = (() => undefined) as typeof shell.showItemInFolder;
    });
  }

  resize(width: number, height: number): Promise<void> {
    return this.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!), [width, height] as const);
  }

  answer(purpose: string, button: number): Promise<void> {
    return this.app.evaluate((_e, [p, b]) => {
      (globalThis as unknown as { __answers: Record<string, number> }).__answers[p as string] = b as number;
    }, [purpose, button] as const);
  }

  prompts(): Promise<unknown[]> {
    return this.app.evaluate(() => (globalThis as unknown as { __prompts: unknown[] }).__prompts.slice());
  }

  async openFolder(folder: string): Promise<void> {
    await this.app.evaluate((_e, f) => {
      (globalThis as unknown as { __paths: Record<string, string> }).__paths['open-folder'] = f;
    }, folder);
    await this.menu('open-folder');
    await waitUntil('editor', async () => (await this.page.locator('[data-testid="editor-tab"][aria-selected="true"]').count()) > 0, 120_000);
  }

  async menu(id: string): Promise<void> {
    await this.app.evaluate(({ Menu, BrowserWindow }, itemId) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
      if (!item) throw new Error(`no menu item ${itemId}`);
      item.click(undefined, BrowserWindow.getAllWindows()[0], undefined);
    }, id);
  }

  async menuByLabel(...labels: string[]): Promise<void> {
    await this.app.evaluate(({ Menu, BrowserWindow }, ls) => {
      let items = Menu.getApplicationMenu()!.items;
      let item: Electron.MenuItem | undefined;
      for (const l of ls) {
        item = items.find((i) => i.label === l);
        if (!item) throw new Error(`no menu item ${l}`);
        items = item.submenu?.items ?? [];
      }
      item!.click(undefined, BrowserWindow.getAllWindows()[0], undefined);
    }, labels);
  }

  phase(): Promise<string | null> {
    return this.page.getByTestId('status-phase').getAttribute('data-phase');
  }

  settled(what: string, timeout = 300_000): Promise<void> {
    return waitUntil(what, async () => (await this.phase()) === 'settled', timeout);
  }

  /** Put the cursor at line `line`, column `col` (1-based) of the file in the editor. */
  async cursor(line: number, col: number): Promise<void> {
    const editor = this.page.getByTestId('editor-text');
    await editor.focus();
    await editor.evaluate(
      (el, [l, c]) => {
        const ed = (el as unknown as { texforgeEditor: { select(a: number): void; pos(l: number, c: number): number } }).texforgeEditor;
        ed.select(ed.pos(l!, c!));
      },
      [line, col] as const,
    );
  }

  /** Put the cursor just after the first occurrence of `needle` in the file in the editor. */
  async cursorAfter(needle: string): Promise<void> {
    const editor = this.page.getByTestId('editor-text');
    await editor.focus();
    await editor.evaluate((el, n) => {
      const ed = (el as unknown as { texforgeEditor: { select(a: number): void; text(): string } }).texforgeEditor;
      const at = ed.text().indexOf(n);
      if (at < 0) throw new Error(`not in the editor: ${n}`);
      ed.select(at + n.length);
    }, needle);
  }

  async close(): Promise<void> {
    const pid = this.app.process().pid;
    const closing = this.app.close().catch(() => undefined);
    await Promise.race([closing, sleep(10_000)]);
    for (const p of [pid, ...strays(this.userData)]) if (p !== undefined && alive(p)) process.kill(p, 'SIGKILL');
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Processes whose command line names `dir` (Electron's helpers of an app using it as user data). */
export function strays(dir: string): number[] {
  try {
    return execFileSync('pgrep', ['-f', dir], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number).filter((p) => p !== process.pid);
  } catch {
    return [];
  }
}
