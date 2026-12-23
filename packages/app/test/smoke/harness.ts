/**
 * The real application under test, for the beta end-to-end test, the measurements and the soak:
 * launched headless (no window shown, no Dock icon, no dialog ever: prompt.ts's seams answer),
 * with its own user data, and with a recorder between the window and its session.
 *
 * The recorder is an init script that takes the port main hands the page (`texforge:core-port`)
 * and puts a channel of its own in the middle: every message both ways is recorded (pages in
 * summary), and a test can add messages as if the session had sent them (`inject`), for the
 * parts of the protocol the session does not send yet. A measuring run uses the light recorder
 * instead, which only listens (no extra hop on the keystroke path).
 *
 * Every process started is stopped by `close()`, and anything still running whose command line
 * names the user-data directory is killed.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const REPO = path.resolve(APP_DIR, '../..');
const electronPath = createRequire(import.meta.url)('electron') as string;

/** What the recorder keeps of a message (page outputs are summarised: they are large). */
export interface Recorded {
  dir: 'in' | 'out' | 'injected';
  at: number;
  type: string;
  m: Record<string, unknown>;
  /** The window's session it went to or came from (one per document it keeps; 0 the first). */
  slot: number;
}

const RECORDER = (mitm: boolean): string => `
(() => {
  const tf = window.__tf = { log: [], port: null, lastPage: {}, shown: [], hold: [], files: [], mitm: ${mitm} };
  const utf8 = new TextDecoder();
  const summary = (m) => {
    if (!m || typeof m !== 'object') return m;
    if (m.type === 'page') return { type: 'page', epoch: m.epoch, index: m.index, label: m.label, provisional: m.provisional === true, versions: m.versions, kind: m.output && m.output.kind, ...(m.output && m.output.kind === 'svg' ? { svg: new TextDecoder().decode(m.output.svg) } : {}) };
    if (m.type === 'resources') return { type: 'resources', epoch: m.epoch, objects: m.objects.length };
    if (m.type === 'sync') return { type: 'sync', index: m.index, epoch: m.epoch };
    // a page or Sync the window holds already, sent as a marker (core/dedup.ts)
    if (m.type === 'same-page') return { type: 'page', epoch: m.epoch, index: m.index, label: m.label, provisional: m.provisional === true, versions: m.versions, same: true };
    if (m.type === 'same-sync') return { type: 'sync', index: m.index, epoch: m.epoch, same: true };
    if (m.type === 'files') return { type: 'files', changes: m.changes.map((c) => ({ file: c.file, version: c.version, edits: c.edits ? c.edits.length : undefined, whole: c.text !== undefined, deleted: c.deleted === true })) };
    return m;
  };
  const record = (dir, m, slot = 0) => {
    const s = summary(m);
    tf.log.push({ dir, at: performance.timeOrigin + performance.now(), type: s && s.type, m: s, slot });
    // the pages kept are slot 0's (the window's first document); changes are every slot's
    if (slot === 0 && dir === 'in' && m && m.type === 'page') tf.lastPage[m.index] = m;
    // a marker: the page the window rebuilds (renderer/dedup-receive.ts)
    if (slot === 0 && dir === 'in' && m && m.type === 'same-page' && tf.lastPage[m.index]) {
      const { provisional, ...was } = tf.lastPage[m.index];
      tf.lastPage[m.index] = Object.assign(was, { epoch: m.epoch, label: m.label, box: m.box, versions: m.versions }, m.provisional ? { provisional: true } : {});
    }
    // Every change sent, in full (an edit script can be made from them).
    if (dir === 'out' && m && m.type === 'files') {
      tf.files.push({ at: performance.timeOrigin + performance.now(), changes: m.changes.map((c) => ({
        file: c.file, version: c.version,
        edits: c.edits ? c.edits.map((e) => ({ from: e.from, to: e.to, insert: utf8.decode(e.insert) })) : undefined,
        text: c.text !== undefined ? utf8.decode(c.text) : undefined,
        deleted: c.deleted === true ? true : undefined,
      })) });
    }
  };
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.type !== 'texforge:core-port' || ev.ports.length !== 1 || d.__recorded) return;
    const real = ev.ports[0];
    const slot = d.slot || 0;
    if (!tf.mitm) {
      real.addEventListener('message', (e) => record('in', e.data, slot));
      const post = real.postMessage.bind(real);
      real.postMessage = (m, t) => { record('out', m, slot); return t ? post(m, t) : post(m); };
      return;
    }
    ev.stopImmediatePropagation();
    const ch = new MessageChannel();
    if (slot === 0) tf.port = ch.port1;
    real.onmessage = (e) => { record('in', e.data, slot); ch.port1.postMessage(e.data); };
    ch.port1.onmessage = (e) => { record('out', e.data, slot); if (!tf.hold.includes(e.data && e.data.type)) real.postMessage(e.data); };
    window.postMessage(Object.assign({}, d, { __recorded: true }), location.origin, [ch.port2]);
  }, true);
  tf.inject = (m) => { record('injected', m); tf.port.postMessage(m); };
  // What the status bar showed, in order (flicker, first-use words).
  const watch = () => {
    const el = document.querySelector('[data-testid="status-phase"]');
    if (!el) return void setTimeout(watch, 50);
    let last = null;
    const note = () => { const t = el.hidden ? '' : el.textContent; if (t !== last) { last = t; tf.shown.push({ at: Date.now(), text: t }); } };
    new MutationObserver(note).observe(el, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    note();
  };
  document.addEventListener('DOMContentLoaded', watch);
})();
`;

export interface LaunchOptions {
  userData: string;
  /** settings.json to start with (merged over nothing: the app fills the rest with defaults). */
  settings?: Record<string, unknown>;
  /**
   * Leave the first-wrap question unanswered (`editor.wrapChoice` absent), for the tests of it.
   * Otherwise the harness answers it deliberately (`"hard"`, the default's own way) in every
   * settings.json it writes, and in a new user data folder, so that hard wrap breaking a typed
   * line never puts its notice over another test's window.
   */
  askWrap?: boolean;
  env?: Record<string, string>;
  /** Copy TEXFORGE_E2E_FORMATS into the user data (skip the first-use format build). */
  warmFormats?: boolean;
  /** The recorder sits in the middle (inject possible) or only listens. Default true. */
  mitm?: boolean;
  /** The app's main script; default the built app in packages/app/out. */
  main?: string;
  /**
   * A packaged app's program, instead of the development Electron with this checkout's build. It
   * gets `env` and the automation switches, and none of this process's variables.
   */
  executable?: string;
  /** Chromium switches before the app (`--force-device-scale-factor=2` for screenshots). */
  args?: string[];
}

export class App {
  readonly app: ElectronApplication;
  page: Page;
  readonly userData: string;
  readonly mainPid: number | undefined;
  readonly corePids = new Set<number>();

  private constructor(app: ElectronApplication, page: Page, userData: string) {
    this.app = app;
    this.page = page;
    this.userData = userData;
    this.mainPid = app.process().pid;
  }

  static async launch(o: LaunchOptions): Promise<App> {
    await mkdir(o.userData, { recursive: true });
    const settingsFile = path.join(o.userData, 'settings.json');
    const answered = (s: Record<string, unknown>): Record<string, unknown> => {
      const editor = (s.editor ?? {}) as Record<string, unknown>;
      return o.askWrap || 'wrapChoice' in editor ? s : { ...s, editor: { ...editor, wrapChoice: 'hard' } };
    };
    if (o.settings) await writeFile(settingsFile, JSON.stringify({ version: 1, ...answered(o.settings) }));
    else if (!o.askWrap && !existsSync(settingsFile)) await writeFile(settingsFile, JSON.stringify({ version: 1, ...answered({}) }));
    const warm = process.env.TEXFORGE_E2E_FORMATS;
    if (o.warmFormats && warm && existsSync(warm)) await cp(warm, path.join(o.userData, 'texmf-var', 'formats'), { recursive: true });
    const app = await electron.launch({
      executablePath: o.executable ?? electronPath,
      // TEXFORGE_E2E_APP: another build of the app (a directory with package.json and out/), e.g. one
      // whose core is the last commit's while another agent's work in packages/core is unfinished
      args: [...(o.args ?? []), ...(o.executable ? [] : [o.main ?? process.env.TEXFORGE_E2E_APP ?? APP_DIR])],
      cwd: o.executable ? path.dirname(o.userData) : APP_DIR,
      env: { ...(o.executable ? {} : process.env), TEXFORGE_HEADLESS: '1', TEXFORGE_HEADLESS_DIALOGS: '1', TEXFORGE_USER_DATA: o.userData, ...o.env },
      timeout: 60_000,
    });
    const page = await app.firstWindow();
    const a = new App(app, page, o.userData);
    await app.context().addInitScript(RECORDER(o.mitm !== false));
    await page.reload();
    await page.getByTestId('app').waitFor({ state: 'attached' });
    await a.installSeams();
    return a;
  }

  /** prompt.ts's seams, answering from `__answers` / `__paths`; and no browser, no Finder, no other program. */
  async installSeams(): Promise<void> {
    await this.app.evaluate(({ shell }) => {
      const g = globalThis as unknown as Record<string, unknown> & { __prompts: unknown[]; __answers: Record<string, number>; __paths: Record<string, string | null>; __opened: string[]; __revealed: string[] };
      g.__prompts = [];
      g.__answers = {};
      g.__paths = {};
      g.__opened = [];
      g.__revealed = [];
      g.texforgePromptSeam = (purpose: string, options: { cancelId: number; message: string; detail?: string; buttons: string[]; defaultId: number }) => {
        g.__prompts.push({ purpose, ...options });
        const a = g.__answers[purpose];
        return typeof a === 'number' ? a : options.cancelId;
      };
      g.texforgePathSeam = (purpose: string) => g.__paths[purpose] ?? null;
      shell.openExternal = (async (url: string) => {
        g.__opened.push(url);
      }) as typeof shell.openExternal;
      shell.showItemInFolder = ((p: string) => {
        g.__revealed.push(p);
      }) as typeof shell.showItemInFolder;
      // a file opened in its program (Settings → Open settings.json): recorded with the links
      shell.openPath = (async (p: string) => {
        g.__opened.push(p);
        return '';
      }) as typeof shell.openPath;
    });
  }

  answer(purpose: string, button: number | null): Promise<void> {
    return this.app.evaluate((_e, [p, b]) => {
      const g = globalThis as unknown as { __answers: Record<string, number | undefined> };
      if (b === null) delete g.__answers[p as string];
      else g.__answers[p as string] = b as number;
    }, [purpose, button] as const);
  }

  path(purpose: string, value: string | null): Promise<void> {
    return this.app.evaluate((_e, [p, v]) => {
      (globalThis as unknown as { __paths: Record<string, string | null> }).__paths[p as string] = v as string | null;
    }, [purpose, value] as const);
  }

  prompts(): Promise<Array<{ purpose: string; message: string; detail?: string; buttons: string[]; defaultId: number }>> {
    return this.app.evaluate(() => (globalThis as unknown as { __prompts: never[] }).__prompts.slice());
  }

  mainGlobal<T>(name: '__opened' | '__revealed'): Promise<T> {
    return this.app.evaluate((_e, n) => (globalThis as unknown as Record<string, unknown>)[n], name) as Promise<T>;
  }

  /** Choose a menu item, as if in the window whose title starts with `title` (default: the first window). */
  async clickMenu(id: string, title?: string): Promise<void> {
    await this.app.evaluate(({ Menu, BrowserWindow }, [itemId, t]) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById(itemId!);
      if (!item) throw new Error(`no menu item ${itemId}`);
      const wins = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id);
      const win = t ? wins.find((w) => w.getTitle().startsWith(t)) : wins[0];
      if (!win) throw new Error(`no window ${t}`);
      item.click(undefined, win, undefined);
    }, [id, title] as const);
  }

  menuItem(id: string): Promise<{ label: string; enabled: boolean; checked: boolean; accelerator: string | null } | null> {
    return this.app.evaluate(({ Menu }, itemId) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
      return item ? { label: item.label, enabled: item.enabled, checked: item.checked, accelerator: (item.accelerator as string | undefined) ?? null } : null;
    }, id);
  }

  /** The recorded messages (optionally from index `from`). */
  log(from = 0): Promise<Recorded[]> {
    return this.page.evaluate((f) => (window as unknown as { __tf: { log: Recorded[] } }).__tf.log.slice(f), from);
  }

  logLength(): Promise<number> {
    return this.page.evaluate(() => (window as unknown as { __tf: { log: unknown[] } }).__tf.log.length);
  }

  /** Send a message to the window as if from the session. */
  inject(m: Record<string, unknown>): Promise<void> {
    return this.page.evaluate((msg) => (window as unknown as { __tf: { inject(m: unknown): void } }).__tf.inject(msg), m);
  }

  /** Messages of these types from the window are recorded but not passed to the session. */
  hold(types: string[]): Promise<void> {
    return this.page.evaluate((t) => {
      (window as unknown as { __tf: { hold: string[] } }).__tf.hold = t;
    }, types);
  }

  shown(): Promise<Array<{ at: number; text: string }>> {
    return this.page.evaluate(() => (window as unknown as { __tf: { shown: Array<{ at: number; text: string }> } }).__tf.shown.slice());
  }

  async corePidsNow(): Promise<number[]> {
    const pids = await this.app.evaluate(({ app: a }) =>
      a.getAppMetrics().filter((m) => m.type === 'Utility' && (m.name === 'TeXforge Core' || m.serviceName === 'TeXforge Core')).map((m) => m.pid),
    );
    pids.forEach((p) => this.corePids.add(p));
    return pids;
  }

  /** Memory of each process (kB), as Electron reports it. */
  metrics(): Promise<Array<{ pid: number; type: string; name?: string; workingSetKB: number; peakKB: number; privateKB?: number }>> {
    return this.app.evaluate(({ app: a }) =>
      a.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.name ?? m.serviceName, workingSetKB: m.memory.workingSetSize, peakKB: m.memory.peakWorkingSetSize, privateKB: m.memory.privateBytes })),
    );
  }

  strays(): number[] {
    return strays(this.userData);
  }

  async close(): Promise<void> {
    await this.corePidsNow().catch(() => undefined);
    const closing = this.app.close().catch(() => undefined);
    await Promise.race([closing, new Promise((r) => setTimeout(r, 10_000))]);
    for (const pid of [this.mainPid, ...this.corePids, ...strays(this.userData)]) {
      if (pid !== undefined && alive(pid)) process.kill(pid, 'SIGKILL');
    }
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

/** Processes whose command line names `dir`: Electron's helpers of an app using it as user data. */
export function strays(dir: string): number[] {
  try {
    return execFileSync('pgrep', ['-f', dir], { encoding: 'utf8' }).split('\n').filter(Boolean).map(Number).filter((pid) => pid !== process.pid);
  } catch {
    return [];
  }
}

export async function waitUntil(what: string, check: () => Promise<boolean> | boolean, timeout = 30_000): Promise<void> {
  const end = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
