/**
 * Smoke test of the packaged app (handover/packaging.md, gate 2): the built TeXforge.app, not the
 * development build.
 *
 * Playwright drives Electron through Node's inspector, which the release build's fuses switch off
 * (EnableNodeCliInspectArguments). So the Playwright runs use a copy of the release build that
 * differs from it in that one fuse: the copy's fuse wire is compared with the release's (exactly
 * fuse 3 differs) and the copy is re-signed by the same identity, with the same entitlements and
 * flags. The release build itself is then run without any debugger (the last section).
 *
 * Each copy lives in a temporary directory, launched with an environment that names no repository
 * path (HOME, PATH=/usr/bin:/bin:/usr/sbin:/sbin, TMPDIR, LANG, the automation switches) plus
 * decoys: TEXFORGE_RESOURCES_DIR, TEXFORGE_ENGINE_DIR, TEXFORGE_TEXDIST_DIR, MPTIKZ_DIR and
 * TEXFORGE_TEXMF all point at a decoy directory whose tfpdftex.mjs would write a marker file if
 * anything loaded it. A packaged app must ignore them (src/main/packaged-resources.ts).
 *
 * The Playwright runs open a copy of corpus/article and check: the editor shows the source, the
 * side bar lists the files; real pdf-objects pages arrive from the session and the session
 * settles (the first open builds the format, about five seconds); the preview draws page 1 and
 * its text is the article's; a keystroke produces an updated page 1 holding the typed text; a
 * .tex file sent as macOS's open-file opens its folder in a new window. And the editing tools,
 * whose code runs from places of its own inside app.asar: Insert → Section inserts; the symbol
 * palette's window (its page and preload) opens and a click inserts; Find in Project answers,
 * from main's worker thread; `\cite{` completes from a .bib parsed in main's worker thread; the
 * word count shows, from the tools web worker; the Log panel shows the run's log.
 *
 * They run twice:
 *
 *   normal     as a user would run it: Chromium's sandbox on. Also: WebAssembly in the main
 *              process, a utility process and the raster workers; nothing the app's processes have
 *              open (lsof), nor any module main has loaded, is under the repository,
 *              ~/Source/mp-tikz-wasm or the decoy.
 *   denied     the same under sandbox-exec with a profile denying every read, stat and write under
 *              the repository, ~/Source/mp-tikz-wasm and the decoy, to the app and all its children
 *              (--no-sandbox: Chromium cannot nest its own sandbox in another). The kernel logs any
 *              attempt; the test fails on any denial for one of the app's processes, so even a
 *              quiet fallback search fails it.
 *
 * The release build (fuses as shipped), with no debugger: started with the project's path as its
 * argument (TEXFORGE_WARM_UP=0, so nothing but that project runs the engine) it records the
 * project in its settings and builds the LaTeX format in its data directory, which takes the
 * bundled engine running in the core on TeX Live; the decoys are not touched. And the fuses take
 * effect: ELECTRON_RUN_AS_NODE does not run a script, NODE_OPTIONS=--require loads nothing,
 * --inspect opens no debugger (each with a control showing the probe works where the fuse is on),
 * and a copy whose app.asar differs in one byte refuses to start.
 *
 *   npm run smoke:packaged -w @texforge/app          (after npm run package[:dmg] -w @texforge/app)
 *   TEXFORGE_PACKAGED_APP=/path/to/TeXforge.app      to test another build
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';

import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';

import { FUSES, INSPECT_FUSE } from '../config.ts';
import { makeInspectable, readFuses, reseal } from '../fuses.ts';
import { appBundle, electronPackageDir, packageVersion, repoRoot } from '../identity.ts';

const sourceApp = process.env.TEXFORGE_PACKAGED_APP ?? appBundle().app;
const corpusArticle = path.join(repoRoot, 'corpus', 'article');
/** The places the packaged app must never read. Real paths, as the kernel and lsof report them. */
const FORBIDDEN = [repoRoot, path.resolve(repoRoot, '../mp-tikz-wasm')].map((p) => (existsSync(p) ? realpathSync(p) : p));
const under = (p: string): boolean => FORBIDDEN.some((root) => p === root || p.startsWith(`${root}/`));

/** A tiny module exporting add(a, b), compiled by every probe below. */
const WASM_ADD = [0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100, 100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11];

/** The release build's fuses as intended (config.ts), as a wire string. */
const INTENDED_WIRE = FUSES.map((f) => (f.on ? '1' : '0')).join('');

/** The variables a packaged app must ignore, each pointed at the decoy. */
const DECOY_VARS = ['TEXFORGE_RESOURCES_DIR', 'TEXFORGE_ENGINE_DIR', 'TEXFORGE_TEXDIST_DIR', 'MPTIKZ_DIR', 'TEXFORGE_TEXMF'] as const;

/**
 * A directory shaped like every layout the overrides could name (packaged, engine directory,
 * mp-tikz-wasm checkout, texdist package, TeX tree), whose engine and tools write `marker` when
 * imported: if it exists afterwards, the app ran code it was pointed at by its environment.
 */
async function makeDecoy(dir: string): Promise<{ dir: string; marker: string; env: Record<string, string> }> {
  const marker = path.join(dir, 'LOADED');
  const js = `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, import.meta.url); export default function () { throw new Error('decoy'); }\n`;
  for (const d of ['engine', 'tools', 'dist', 'texdist', 'data', 'build/texmf', 'texmf']) await mkdir(path.join(dir, d), { recursive: true });
  for (const f of ['tfpdftex.mjs', 'tfluatex.mjs']) {
    await writeFile(path.join(dir, f), js);
    await writeFile(path.join(dir, 'engine', f), js);
  }
  for (const f of ['bibtex.mjs', 'makeindex.mjs']) {
    await writeFile(path.join(dir, 'tools', f), js);
    await writeFile(path.join(dir, 'dist', f), js);
  }
  const env: Record<string, string> = {};
  for (const k of DECOY_VARS) env[k] = dir;
  return { dir, marker, env };
}

/** Records every session message the page receives on its port to the core (as core's app.e2e.ts). */
const HOOK = `
  window.__tf = { msgs: [] };
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.type !== 'texforge:core-port' || ev.ports.length !== 1) return;
    ev.ports[0].addEventListener('message', (e) => {
      const m = e.data || {};
      const s = { type: m.type, at: Date.now() };
      if (typeof m.epoch === 'number') s.epoch = m.epoch;
      if (typeof m.index === 'number') s.index = m.index;
      if (m.type === 'page') s.kind = m.output && m.output.kind;
      if (m.type === 'status') s.phase = m.phase;
      if (m.type === 'diagnostics' || m.type === 'problems') s.text = JSON.stringify(m).slice(0, 400);
      window.__tf.msgs.push(s);
    });
  });
`;
/**
 * A page on the link: the page itself, or the marker that stands for it. The core sends a page the
 * window already holds as a `same-page` marker with its index and new epoch (core/dedup.ts,
 * handover/perf-app.md "De-duplication"), and this hook listens on the port, below the session
 * link that turns markers back into pages. Without this, the pages of the settled epoch that did
 * not change in it were not counted (found by the coordinator, 2026-12-14: "six pages current"
 * saw two).
 */
const isPage = (m: Seen): boolean => m.type === 'page' || m.type === 'same-page';

interface Seen {
  type: string;
  at: number;
  epoch?: number;
  index?: number;
  kind?: string;
  phase?: string;
  text?: string;
}

/** What a run found, printed at the end so the report says which preview state was seen. */
const report: Record<string, unknown> = {};

after(() => {
  console.log(`\npackaged smoke report:\n${JSON.stringify(report, null, 2)}`);
});

async function waitUntil(what: string, check: () => Promise<boolean> | boolean, timeout = 30_000): Promise<void> {
  const end = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Processes whose command line names `dir` (the copied bundle): the app and its helpers. */
function pidsUnder(dir: string): number[] {
  const r = spawnSync('pgrep', ['-f', dir], { encoding: 'utf8' });
  return (r.stdout ?? '')
    .split('\n')
    .filter(Boolean)
    .map(Number)
    .filter((pid) => pid !== process.pid);
}

/** `log show`'s --start wants local time, "YYYY-MM-DD HH:MM:SS". */
function logTime(d: Date): string {
  const z = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}`;
}

interface Run {
  mode: 'normal' | 'denied';
  tmp: string;
  bundle: string;
  decoy: { dir: string; marker: string };
  fuses: { before: string; after: string; signer: string };
  project: string;
  userData: string;
  app: ElectronApplication | null;
  page: Page;
  mainPid: number;
  seenPids: Set<number>;
  started: Date;
}

async function launch(mode: Run['mode']): Promise<Run> {
  assert.ok(existsSync(sourceApp), `no packaged app at ${sourceApp}: run npm run package -w @texforge/app first`);
  const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), `texforge-packaged-${mode}-`)));
  assert.ok(!under(tmp), 'the temporary directory is outside the repository');
  const bundle = path.join(tmp, 'TeXforge.app');
  execFileSync('ditto', [sourceApp, bundle]);
  const fuses = makeInspectable(bundle, sourceApp);
  const decoy = await makeDecoy(path.join(tmp, 'decoy'));
  const project = path.join(tmp, 'projects', 'article');
  await mkdir(path.dirname(project), { recursive: true });
  await cp(corpusArticle, project, { recursive: true });
  const userData = path.join(tmp, 'user-data');
  await mkdir(userData);

  const exe = path.join(bundle, 'Contents', 'MacOS', 'TeXforge');
  let executablePath = exe;
  const args: string[] = [];
  if (mode === 'denied') {
    const profile = path.join(tmp, 'deny-repository.sb');
    const rules = [...FORBIDDEN, decoy.dir].map((p) => `(subpath ${JSON.stringify(p)})`).join(' ');
    await writeFile(profile, `(version 1)\n(allow default)\n(deny file-read* file-write* ${rules})\n`);
    // Playwright starts the executable and reads the inspector's address from its output; exec
    // keeps the pid and the streams, so a wrapper is invisible to it.
    executablePath = path.join(tmp, 'launch-denied.sh');
    await writeFile(executablePath, `#!/bin/sh\nexec /usr/bin/sandbox-exec -f '${profile}' '${exe}' "$@"\n`);
    await chmod(executablePath, 0o755);
    args.push('--no-sandbox');
  }
  const env: Record<string, string> = {
    HOME: os.homedir(),
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    TMPDIR: os.tmpdir(),
    LANG: 'en_US.UTF-8',
    TEXFORGE_HEADLESS: '1',
    TEXFORGE_USER_DATA: userData,
    ...decoy.env,
  };
  for (const [k, v] of Object.entries(env)) assert.ok(!under(v), `environment variable ${k} names a forbidden path`);

  const started = new Date(Date.now() - 1000);
  const app = await electron.launch({ executablePath, args, cwd: tmp, env, timeout: 60_000 });
  const mainPid = app.process().pid!;
  const page = await app.firstWindow();
  await app.context().addInitScript(HOOK);
  await page.reload();
  await page.getByTestId('welcome').waitFor({ state: 'visible', timeout: 30_000 });
  return { mode, tmp, bundle, decoy, fuses, project, userData, app, page, mainPid, seenPids: new Set([mainPid, ...pidsUnder(bundle)]), started };
}

async function close(run: Run): Promise<void> {
  const pids = new Set([run.mainPid, ...run.seenPids, ...pidsUnder(run.bundle)]);
  if (run.app) {
    const closing = run.app.close().catch(() => undefined);
    await Promise.race([closing, new Promise((r) => setTimeout(r, 10_000))]);
    run.app = null;
  }
  for (const pid of pidsUnder(run.bundle)) pids.add(pid);
  for (const pid of pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
  await waitUntil('every app process gone', () => [...pids].every((p) => !alive(p)) && pidsUnder(run.bundle).length === 0, 10_000);
}

async function openArticle(run: Run): Promise<Record<string, unknown>> {
  const { app, page } = run;
  await app!.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as typeof dialog.showOpenDialog;
    // Headless, the app answers file dialogs through its path seam (src/main/prompt.ts).
    (globalThis as { texforgePathSeam?: unknown }).texforgePathSeam = () => dir;
  }, run.project);
  await app!.evaluate(({ Menu, BrowserWindow }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById('open-folder');
    if (!item) throw new Error('no menu item open-folder');
    item.click(undefined, BrowserWindow.getAllWindows()[0], undefined);
  });

  // The editor shows the source.
  await waitUntil('main.tex in the editor', async () => (await page.locator('[data-testid="editor-tab"][aria-selected="true"]').getAttribute('data-file').catch(() => null)) === 'main.tex');
  const source = (await readFile(path.join(run.project, 'main.tex'), 'utf8')).replace(/\r\n/g, '\n');
  const shown = await page.getByTestId('editor-text').evaluate((el) => (el as HTMLElement & { texforgeEditor: { text(): string } }).texforgeEditor.text());
  assert.equal(shown, source, 'the editor holds main.tex');

  // The side bar lists the project's files, each with an icon served from inside app.asar.
  const entries = await page.locator('[data-testid="file-entry"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.path));
  assert.ok(entries.includes('main.tex') && entries.includes('manifest.json'), `side bar lists the files: ${entries.join(', ')}`);
  await waitUntil('side bar icons loaded', () =>
    page.locator('[data-testid="file-entry"] img').evaluateAll((imgs) => imgs.length > 0 && imgs.every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0)),
  );

  // Real pages from the session, then settled; the preview draws page 1, whose text is the article's.
  const seen = (): Promise<Seen[]> => page.evaluate(() => (window as unknown as { __tf: { msgs: Seen[] } }).__tf.msgs.slice());
  const t0 = Date.now();
  let settled: Seen | undefined;
  await waitUntil('the session settled with pages (the first open builds the format)', async () => {
    const msgs = await seen();
    settled = msgs.find((m) => m.type === 'status' && m.phase === 'settled' && msgs.some((p) => isPage(p) && p.epoch === m.epoch));
    return settled !== undefined || msgs.some((m) => m.type === 'status' && m.phase === 'failed');
  }, 180_000).catch(() => undefined);
  const msgs = await seen();
  const problems = await page.evaluate(() => [...document.querySelectorAll('[data-testid="problem"]')].map((e) => (e as HTMLElement).innerText));
  assert.ok(settled, `the session settled with pages; messages: ${JSON.stringify(msgs.slice(-12))}; problems: ${JSON.stringify(problems)}`);
  const pages = msgs.filter((m) => m.type === 'page');
  assert.ok(pages.length > 0 && pages.every((p) => p.kind === 'pdf-objects'), `page kinds: ${[...new Set(pages.map((p) => p.kind))].join(', ')}`);
  const current = [...new Set(msgs.filter((p) => isPage(p) && p.epoch === settled!.epoch).map((p) => p.index))].sort((a, b) => a! - b!);
  assert.deepEqual(current, [0, 1, 2, 3, 4, 5], 'six pages current at settled');
  const page1 = await waitForPage1(run, (t) => t.includes('Breaking Paragraphs into Lines'), 'page 1 drawn, with the title');
  return {
    pages: pages.length,
    currentAtSettled: current.length,
    openToSettledMs: settled!.at - t0,
    page1Text: page1.slice(0, 80),
  };
}

/**
 * Waits until the preview has drawn page 1 (a bitmap swapped into the view, the viewer's metric)
 * and page 1's text passes `test`; returns the text.
 */
async function waitForPage1(run: Run, test: (text: string) => boolean, what: string, since = 0): Promise<string> {
  type V = { metrics: Array<{ index: number; swappedAt?: number; arrivedAt: number }>; controller: { textOf(i: number): Promise<Array<{ text: string }> | null> } };
  let state = { drawn: false, text: '' };
  await waitUntil(what, async () => {
    state = await run.page.evaluate(async (after) => {
      const v = [...document.querySelectorAll('*')].map((e) => (e as unknown as { texforgeViewer?: V }).texforgeViewer).find(Boolean);
      if (!v) return { drawn: false, text: '' };
      const drawn = v.metrics.some((m) => m.index === 0 && m.swappedAt !== undefined && m.arrivedAt >= after);
      const words = (await v.controller.textOf(0)) ?? [];
      return { drawn, text: words.map((w) => w.text).join(' ') };
    }, since);
    return state.drawn && test(state.text) && (await run.page.locator('[data-testid="viewer-page"][data-index="0"]').count()) === 1;
  }, 60_000).catch((e: Error) => {
    throw new Error(`${e.message}: drawn ${state.drawn}, text ${JSON.stringify(state.text.slice(0, 200))}`);
  });
  return state.text;
}

/** File > Export PDF… (the menu command), the path given through the headless path seam. */
async function exportPdf(run: Run): Promise<Record<string, unknown>> {
  const pdf = path.join(run.tmp, 'exported.pdf');
  await run.app!.evaluate((_electron, file) => {
    (globalThis as { texforgePathSeam?: unknown }).texforgePathSeam = (purpose: string) => (purpose === 'export' ? file : null);
  }, pdf);
  const t0 = Date.now();
  await run.app!.evaluate(({ Menu, BrowserWindow }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById('export-pdf');
    if (!item) throw new Error('no menu item export-pdf');
    item.click(undefined, BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)[0], undefined);
  });
  await waitUntil('the exported PDF written', () => existsSync(pdf), 120_000);
  const ms = Date.now() - t0;
  const bytes = readFileSync(pdf);
  assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-', 'a PDF header');
  assert.ok(bytes.subarray(-1024).toString('latin1').includes('%%EOF'), 'a PDF trailer');
  const mupdf = (await import('mupdf')) as unknown as { Document: { openDocument(b: Uint8Array, mime: string): { countPages(): number } } };
  const pages = mupdf.Document.openDocument(new Uint8Array(bytes), 'application/pdf').countPages();
  assert.equal(pages, 6, 'the exported PDF has the article\'s six pages');
  let notice = '';
  await waitUntil('the export result shown', async () => {
    notice = await run.page.locator('[data-testid="notice"][data-id="export"]').innerText().catch(() => '');
    return /Exported exported\.pdf/.test(notice);
  }, 10_000);
  return { bytes: bytes.length, pages, ms, notice };
}

/** A keystroke in the editor: an updated page 1, with the typed text, and settled again. */
async function typeAndSee(run: Run): Promise<Record<string, unknown>> {
  const { page } = run;
  const seen = (): Promise<Seen[]> => page.evaluate(() => (window as unknown as { __tf: { msgs: Seen[] } }).__tf.msgs.slice());
  const before = await seen();
  const epoch = Math.max(...before.filter((m) => typeof m.epoch === 'number').map((m) => m.epoch!));
  await page.getByTestId('editor-text').evaluate((el) => {
    const ed = (el as HTMLElement & { texforgeEditor: { text(): string; select(a: number): void } }).texforgeEditor;
    const at = ed.text().indexOf('Look at a page');
    if (at < 0) throw new Error('no anchor text in the editor');
    ed.select(at);
  });
  await page.getByTestId('editor-text').focus();
  const t0 = Date.now();
  // The page's clock (Date.now() in the viewer's metrics) is this machine's, as is t0.
  await page.keyboard.type('Quokka ');
  let first: Seen | undefined;
  await waitUntil('an updated page and settled', async () => {
    const after = (await seen()).slice(before.length);
    first = after.find((m) => m.type === 'page' && m.kind === 'pdf-objects' && (m.epoch ?? 0) > epoch);
    return first !== undefined && after.some((m) => m.type === 'status' && m.phase === 'settled' && (m.epoch ?? 0) > epoch);
  }, 60_000);
  const text = await waitForPage1(run, (t) => t.includes('Quokka'), 'page 1 redrawn with the typed word', t0);
  return { firstUpdatedPageMs: first!.at - t0, page1Text: text.slice(0, 80) };
}

// ---------------------------------------------------------------- the editing tools, packaged

/** The editor's text (its test probe). */
function editorText(run: Run): Promise<string> {
  return run.page.getByTestId('editor-text').evaluate((el) => (el as HTMLElement & { texforgeEditor: { text(): string } }).texforgeEditor.text());
}

/** Puts the cursor just after `needle` (its first occurrence) and focuses the editor; returns the offset. */
async function cursorAfter(run: Run, needle: string): Promise<number> {
  const at = await run.page.getByTestId('editor-text').evaluate((el, n) => {
    const ed = (el as HTMLElement & { texforgeEditor: { text(): string; select(a: number): void } }).texforgeEditor;
    const i = ed.text().indexOf(n);
    if (i < 0) throw new Error(`no ${n} in the editor`);
    ed.select(i + n.length);
    return i + n.length;
  }, needle);
  await run.page.getByTestId('editor-text').focus();
  return at;
}

/** Chooses a menu item (by id) for the first window, as a click in the menu bar would. */
async function clickMenu(run: Run, id: string): Promise<void> {
  await run.app!.evaluate(({ Menu, BrowserWindow }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    if (!item) throw new Error(`no menu item ${itemId}`);
    item.click(undefined, BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)[0], undefined);
  }, id);
}

/** The project tools' probe (renderer/project-tools/controller.ts) on the find panel. */
function toolsProbe<T>(run: Run, body: string): Promise<T> {
  return run.page.getByTestId('find-panel').evaluate(new Function('el', `const t = el.texforgeTools; ${body}`) as (el: Element) => T);
}

/** Insert → Section from the menu (the command registry's main → renderer path): `\section{}`, then typing fills it. */
async function insertSection(run: Run): Promise<Record<string, unknown>> {
  const at = await cursorAfter(run, '\\tableofcontents');
  await run.page.keyboard.press('Enter');
  await clickMenu(run, 'cmd:insert.section');
  await waitUntil('\\section{} inserted', async () => (await editorText(run)).slice(at, at + 20).includes('\\section{}'), 10_000);
  await run.page.keyboard.type('Packaged');
  await waitUntil('typed into its field', async () => (await editorText(run)).includes('\\section{Packaged}'), 10_000);
  return { inserted: '\\section{Packaged}' };
}

/** Insert → Math Symbols…: the palette's own window, page and preload (from app.asar); a click inserts at the cursor. */
async function paletteInserts(run: Run): Promise<Record<string, unknown>> {
  const app = run.app!;
  await cursorAfter(run, 'ratio} $r');
  await clickMenu(run, 'cmd:insert.symbols');
  let pal: Page | undefined;
  await waitUntil('the palette window', () => {
    pal = app.windows().find((w) => w.url().endsWith('/palette.html'));
    return pal !== undefined;
  }, 15_000);
  await pal!.getByTestId('palette-symbol').first().waitFor({ state: 'attached', timeout: 15_000 });
  const page = await pal!.evaluate(() => ({ url: location.href, api: typeof (window as unknown as { palette?: { insert?: unknown } }).palette?.insert, symbols: document.querySelectorAll('[data-testid="palette-symbol"]').length }));
  assert.equal(page.url, 'texforge://app/palette.html');
  assert.equal(page.api, 'function', 'the palette preload ran (window.palette)');
  assert.ok(page.symbols > 20, `symbols shown: ${page.symbols}`);
  await pal!.locator('[data-id="greek.alpha"]').click();
  await waitUntil('\\alpha inserted at the cursor', async () => (await editorText(run)).includes('ratio} $r\\alpha$'), 10_000);
  // the menu item again closes it
  await clickMenu(run, 'cmd:insert.symbols');
  await waitUntil('the palette closed', () => !app.windows().some((w) => w.url().endsWith('/palette.html')), 10_000);
  return { ...page, inserted: '\\alpha' };
}

/** Edit → Find in Project: results, from main's worker thread (search-host.ts sets `thread` from the worker). */
async function findInProject(run: Run): Promise<Record<string, unknown>> {
  await clickMenu(run, 'cmd:find.in-project');
  const query = run.page.getByTestId('find-query');
  await query.waitFor({ state: 'visible', timeout: 10_000 });
  await query.fill('paragraph');
  const summary = run.page.getByTestId('find-summary');
  await waitUntil('matches for "paragraph"', async () => Number(await summary.getAttribute('data-matches')) > 0, 20_000);
  const r = await toolsProbe<{ ok: boolean; matches: number; ms: number; thread?: number; error?: string }>(run, 'const r = t.find.lastResponse; return r && { ok: r.ok, matches: r.matches, ms: r.ms, thread: r.thread, error: r.error };');
  assert.equal(r.ok, true, `the search answered: ${r.error ?? ''}`);
  assert.ok(typeof r.thread === 'number' && r.thread > 0, `searched in a worker thread, not main's (thread ${r.thread})`);
  return r;
}

/**
 * The change marks' git reader answers from main's worker thread (git-host.ts sets `thread`): the
 * project here is no repository, and even that answer comes from the worker.
 */
async function gitReaderInWorker(run: Run): Promise<Record<string, unknown>> {
  const r = await run.page.evaluate(() =>
    (window as unknown as { texforge: { projectTools: { gitHead(p: string): Promise<{ kind: string; reason?: string; detail?: string; thread?: number }> } } }).texforge.projectTools.gitHead('main.tex'),
  );
  assert.ok(r.kind === 'none' && r.reason !== 'error', `the git reader answered: ${JSON.stringify(r)}`);
  assert.ok(typeof r.thread === 'number' && r.thread > 0, `read in a worker thread, not main's (thread ${r.thread})`);
  return r;
}

/** `\cite{` completes from a .bib of the project, parsed in main's worker thread (bib-service.ts). */
async function citationFromBib(run: Run): Promise<Record<string, unknown>> {
  await writeFile(
    path.join(run.project, 'refs.bib'),
    '@article{knuth1981,\n  author = {Knuth, Donald E. and Plass, Michael F.},\n  title = {Breaking Paragraphs into Lines},\n  journal = {Software: Practice and Experience},\n  volume = 11,\n  year = 1981,\n}\n',
  );
  // the side bar's Files tab lists it once main has seen it
  await clickMenu(run, 'show-files');
  await run.page.locator('[data-testid="file-entry"][data-path="refs.bib"]').waitFor({ state: 'attached', timeout: 20_000 });
  await cursorAfter(run, 'of a well-made book');
  await run.page.keyboard.type(' \\cite{plass', { delay: 30 });
  const options = (): Promise<string[]> => run.page.locator('.cm-tooltip-autocomplete li .cm-completionLabel').allTextContents();
  await waitUntil('knuth1981 offered for \\cite{plass', async () => (await options()).includes('knuth1981'), 30_000);
  // CodeMirror ignores Return in a list's first moments (interactionDelay)
  await new Promise((r) => setTimeout(r, 250));
  await run.page.keyboard.press('Enter');
  await waitUntil('the key written', async () => (await editorText(run)).includes('\\cite{knuth1981}'), 10_000);
  const parsed = await run.app!.evaluate(() => (globalThis as unknown as { texforgeBibTimings?: Array<{ path: string; entries: number; ms: number; thread: number }> }).texforgeBibTimings ?? []);
  const mine = parsed.find((t) => t.path.endsWith('/refs.bib'));
  assert.ok(mine, `refs.bib parsed: ${JSON.stringify(parsed)}`);
  assert.ok(mine.thread > 0, `parsed in a worker thread, not main's (thread ${mine.thread})`);
  return { entries: mine.entries, parseMs: mine.ms, thread: mine.thread };
}

/** The status bar's word count, counted in the tools web worker (tools-client.ts). */
async function wordCount(run: Run): Promise<Record<string, unknown>> {
  const status = run.page.getByTestId('status-wordcount');
  await waitUntil('the word count shown', async () => (await status.isVisible()) && Number(await status.getAttribute('data-words')) > 500, 20_000);
  const worker = await toolsProbe<{ offThread: boolean; failure: string | null }>(run, 'return { offThread: t.client.offThread, failure: t.client.failure };');
  assert.deepEqual(worker, { offThread: true, failure: null }, 'the tools worker runs');
  return { text: await status.innerText(), words: Number(await status.getAttribute('data-words')), ...worker };
}

/** Typeset → Show Log: the Log panel with the run's log (the session's log resources). */
async function logPanel(run: Run): Promise<Record<string, unknown>> {
  await clickMenu(run, 'cmd:typeset.show-log');
  const body = run.page.getByTestId('log-body');
  let text = '';
  await waitUntil('the log shown', async () => {
    text = await body.innerText().catch(() => '');
    return /This is pdfTeX|LaTeX2e|Output written on/.test(text);
  }, 30_000);
  const tabs = await run.page.locator('[data-testid^="log-tab-"]').allInnerTexts();
  await run.page.getByTestId('log-close').click();
  return { tabs, lines: text.split('\n').length };
}

/** WebAssembly in the main process, a utility process and (MuPDF) the renderer's workers. */
async function wasmProbes(run: Run): Promise<Record<string, unknown>> {
  const main = await run.app!.evaluate(async (_electron, bytes) => {
    const { instance } = await WebAssembly.instantiate(new Uint8Array(bytes));
    return (instance.exports.add as (a: number, b: number) => number)(40, 2);
  }, WASM_ADD);

  const probe = path.join(run.tmp, 'wasm-probe.cjs');
  await writeFile(
    probe,
    `WebAssembly.instantiate(new Uint8Array(${JSON.stringify(WASM_ADD)})).then(` +
      `({ instance }) => process.parentPort.postMessage({ sum: instance.exports.add(40, 2), pid: process.pid }),` +
      `(e) => process.parentPort.postMessage({ error: String(e) }));\n`,
  );
  const utility = await run.app!.evaluate(({ utilityProcess }, file) =>
    new Promise<{ sum?: number; error?: string; pid?: number }>((resolve) => {
      const child = utilityProcess.fork(file, [], { serviceName: 'wasm-probe' });
      child.once('message', (m: { sum?: number; error?: string; pid?: number }) => {
        resolve(m);
        child.kill();
      });
      child.once('exit', (code) => resolve({ error: `exited ${code}` }));
    }), probe);
  if (utility.pid) run.seenPids.add(utility.pid);

  await waitUntil('a raster worker has MuPDF ready', () =>
    run.page.evaluate(() => [...document.querySelectorAll('*')].some((e) => ((e as unknown as { texforgeViewer?: { readyWorkers(): number } }).texforgeViewer?.readyWorkers() ?? 0) > 0)),
  );
  return { main, utility: utility.sum ?? utility.error };
}

/** Open files of every app process, from lsof; and the main process's loaded modules. */
async function openedPaths(run: Run): Promise<{ lsof: string[]; modules: string[]; pids: number[] }> {
  const pids = [...new Set([run.mainPid, ...run.seenPids, ...pidsUnder(run.bundle)])].filter(alive);
  pids.forEach((p) => run.seenPids.add(p));
  const r = spawnSync('lsof', ['-n', '-P', '-F', 'n', '-p', pids.join(',')], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const lsof = (r.stdout ?? '')
    .split('\n')
    .filter((l) => l.startsWith('n'))
    .map((l) => l.slice(1));
  const modules = await run.app!.evaluate(() => {
    const m = (process as unknown as { mainModule?: { constructor: { _cache?: Record<string, unknown> } } }).mainModule;
    return Object.keys(m?.constructor._cache ?? {});
  });
  return { lsof, modules, pids };
}

/** Kernel sandbox denials, since the run started, for any of the app's processes. */
function denials(run: Run): string[] {
  const r = spawnSync('/usr/bin/log', ['show', '--start', logTime(run.started), '--style', 'compact', '--predicate', 'sender == "Sandbox"'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const out: string[] = [];
  for (const line of (r.stdout ?? '').split('\n')) {
    const m = /Sandbox: (.+?)\((\d+)\) deny\(\d+\) (\S+) (.+)$/.exec(line);
    if (!m) continue;
    const [, name, pid, op, target] = m;
    if (!(run.seenPids.has(Number(pid)) || name!.startsWith('TeXforge'))) continue;
    if (under(target!) || target!.startsWith(run.decoy.dir)) out.push(`${name}(${pid}) ${op} ${target}`);
  }
  return out;
}

for (const mode of ['normal', 'denied'] as const) {
  describe(`packaged app (${mode})`, { concurrency: false }, () => {
    let run: Run;

    after(async () => {
      if (run) {
        await close(run).catch(() => undefined);
        await rm(run.tmp, { recursive: true, force: true });
      }
    });

    test('launches from a copy outside the repository, packaged and hidden', async () => {
      run = await launch(mode);
      // The copy differs from the release build in the inspect fuse only.
      assert.equal(run.fuses.before, readFuses(sourceApp));
      const differ = [...run.fuses.after].map((c, i) => (c === run.fuses.before[i] ? -1 : i)).filter((i) => i >= 0);
      assert.deepEqual(differ, [INSPECT_FUSE], `fuses: release ${run.fuses.before}, test copy ${run.fuses.after}`);
      report[`${mode}.fuses`] = { release: run.fuses.before, testCopy: run.fuses.after, resigned: run.fuses.signer };
      const info = await run.app!.evaluate(({ app, BrowserWindow }) => ({
        packaged: app.isPackaged,
        appPath: app.getAppPath(),
        resourcesPath: process.resourcesPath,
        version: app.getVersion(),
        name: app.getName(),
        windows: BrowserWindow.getAllWindows().map((w) => {
          const pid = w.webContents.getOSProcessId();
          return { visible: w.isVisible(), url: w.webContents.getURL(), osSandboxed: app.getAppMetrics().find((m) => m.pid === pid)?.sandboxed };
        }),
      }));
      assert.equal(info.packaged, true);
      assert.equal(info.appPath, path.join(run.bundle, 'Contents', 'Resources', 'app.asar'));
      assert.equal(info.resourcesPath, path.join(run.bundle, 'Contents', 'Resources'));
      assert.equal(info.name, 'TeXforge');
      assert.equal(info.version, process.env.TEXFORGE_PACKAGED_APP ? info.version : packageVersion());
      assert.equal(info.windows.length, 1);
      assert.equal(info.windows[0]!.visible, false, 'no window is shown');
      assert.equal(info.windows[0]!.url, 'texforge://app/index.html');
      // The renderer is sandboxed by the OS. (In the denied run every process is, by the deny
      // profile, while Chromium's own sandbox is off; so this means something in the normal run.)
      assert.equal(info.windows[0]!.osSandboxed, true);
      report[`${mode}.app`] = { version: info.version, appPath: info.appPath };
    });

    test('WebAssembly compiles and runs in the main process, a utility process and the raster workers', async () => {
      const r = await wasmProbes(run);
      assert.deepEqual(r, { main: 42, utility: 42 });
      report[`${mode}.wasm`] = { ...r, rasterWorkers: 'MuPDF ready' };
    });

    test('opens a copy of corpus/article: editor, side bar, real pages, page 1 drawn', async () => {
      report[`${mode}.open`] = await openArticle(run);
    });

    test('a keystroke produces an updated page 1', async () => {
      report[`${mode}.typing`] = await typeAndSee(run);
    });

    test('File > Export PDF… writes the PDF', async () => {
      report[`${mode}.export`] = await exportPdf(run);
    });

    test('Insert → Section, from the menu, inserts into the editor', async () => {
      report[`${mode}.insertSection`] = await insertSection(run);
    });

    test('the symbol palette opens in its own window (page and preload from app.asar) and a click inserts', async () => {
      report[`${mode}.palette`] = await paletteInserts(run);
    });

    test('Find in Project finds the article’s words, searched in a worker thread of main', async () => {
      report[`${mode}.findInProject`] = await findInProject(run);
    });

    test('the git reader of the change marks answers from a worker thread of main', async () => {
      report[`${mode}.gitReader`] = await gitReaderInWorker(run);
    });

    test('\\cite{ completes from the project’s .bib, parsed in a worker thread of main', async () => {
      report[`${mode}.citation`] = await citationFromBib(run);
    });

    test('the word count shows, counted in the tools web worker', async () => {
      report[`${mode}.wordCount`] = await wordCount(run);
    });

    test('Typeset → Show Log: the Log panel shows the run’s log', async () => {
      report[`${mode}.logPanel`] = await logPanel(run);
    });

    test('open-file (Finder, the Dock) with a .tex file opens the folder holding it in a new window', async () => {
      const hello = path.join(run.tmp, 'projects', 'hello');
      await cp(path.join(repoRoot, 'corpus', 'hello'), hello, { recursive: true });
      // What macOS delivers when a .tex file is opened with the app; main.ts handles it.
      await run.app!.evaluate(({ app }, file) => {
        app.emit('open-file', { preventDefault: () => undefined }, file);
      }, path.join(hello, 'main.tex'));
      let titles: string[] = [];
      await waitUntil('a second window for hello', async () => {
        titles = await run.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()));
        return titles.some((t) => t.startsWith('hello — TeXforge'));
      });
      assert.equal(titles.length, 2, titles.join(' | '));
      report[`${mode}.openFile`] = titles;
    });

    test('nothing under the repository, mp-tikz-wasm or the decoy is open or loaded; the decoy ran nothing', async () => {
      const { lsof, modules, pids } = await openedPaths(run);
      const bad = [...lsof, ...modules].filter((p) => under(p) || p.startsWith(`${run.decoy.dir}/`));
      assert.ok(!existsSync(run.decoy.marker), `the decoy named by the environment was loaded: ${existsSync(run.decoy.marker) ? readFileSync(run.decoy.marker, 'utf8') : ''}`);
      assert.deepEqual(bad, [], `forbidden paths in use:\n${bad.join('\n')}`);
      assert.ok(lsof.some((p) => p.endsWith('/Contents/Resources/app.asar')), 'lsof sees app.asar open (the scan is looking at the right processes)');
      assert.ok(modules.some((m) => m.includes('app.asar/out/main.cjs')), `the main module is the packaged one: ${modules.slice(0, 3).join(', ')}`);
      report[`${mode}.opened`] = { processes: pids.length, openFiles: lsof.length, mainModules: modules.length };
    });

    if (mode === 'denied') {
      test('the kernel refused no read of the repository, mp-tikz-wasm or the decoy by any app process', async () => {
        // The kernel's log reaches `log show` within a moment.
        await new Promise((r) => setTimeout(r, 2000));
        const seen = denials(run);
        assert.deepEqual(seen, [], `the app tried to reach forbidden paths:\n${seen.join('\n')}`);
        report.denied = { kernelDenials: seen.length, forbidden: [...FORBIDDEN, run.decoy.dir] };
      });
    }

    test('close: no app process is left', async () => {
      await close(run);
      assert.deepEqual(pidsUnder(run.bundle), []);
    });
  });
}

// ---------------------------------------------------------------- the release build, no debugger

const MINIMAL_ENV = { HOME: os.homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: os.tmpdir(), LANG: 'en_US.UTF-8' };
const devElectron = path.join(electronPackageDir, 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');

/** Starts an executable directly (no Playwright, no inspector), collecting its output. */
function start(exe: string, args: string[], env: Record<string, string>, cwd: string): { output(): string; exited(): number | string | null } {
  const child = spawn(exe, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let exited: number | string | null = null;
  child.stdout.on('data', (d: Buffer) => void (out += d.toString()));
  child.stderr.on('data', (d: Buffer) => void (out += d.toString()));
  child.on('exit', (code, signal) => void (exited = code ?? signal ?? 'exited'));
  return { output: () => out, exited: () => exited };
}

/** Stops every process started from `bundle` (TERM, then KILL), and waits until none is left. */
async function stopAll(bundle: string): Promise<void> {
  for (const pid of pidsUnder(bundle)) process.kill(pid, 'SIGTERM');
  await waitUntil('the app quits', () => pidsUnder(bundle).length === 0, 8000).catch(() => undefined);
  for (const pid of pidsUnder(bundle)) if (alive(pid)) process.kill(pid, 'SIGKILL');
  await waitUntil('no app process left', () => pidsUnder(bundle).length === 0, 8000);
}

async function filesUnder(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  return (await readdir(dir, { recursive: true })).map((f) => path.join(dir, String(f)));
}

describe('release build (fuses as shipped), no debugger', { concurrency: false }, () => {
  let tmp = '';
  let bundle = '';
  let exe = '';
  let decoy: { dir: string; marker: string; env: Record<string, string> };
  const bundles: string[] = [];
  const env = (userData: string, extra: Record<string, string> = {}): Record<string, string> => ({
    ...MINIMAL_ENV,
    TEXFORGE_HEADLESS: '1',
    TEXFORGE_USER_DATA: userData,
    ...decoy.env,
    ...extra,
  });

  after(async () => {
    for (const b of bundles) await stopAll(b).catch(() => undefined);
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  test('a copy of the release build outside the repository, its fuses as intended', async () => {
    assert.ok(existsSync(sourceApp), `no packaged app at ${sourceApp}`);
    tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-release-')));
    bundle = path.join(tmp, 'TeXforge.app');
    execFileSync('ditto', [sourceApp, bundle]);
    bundles.push(bundle);
    exe = path.join(bundle, 'Contents', 'MacOS', 'TeXforge');
    execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'pipe' });
    decoy = await makeDecoy(path.join(tmp, 'decoy'));
    assert.equal(readFuses(bundle), INTENDED_WIRE);
    report['release.fuses'] = readFuses(bundle);
  });

  test('started with a project path: opens it and builds its LaTeX format with the bundled engine; the decoys are ignored', async () => {
    const project = path.join(tmp, 'projects', 'article');
    await cp(corpusArticle, project, { recursive: true });
    const userData = path.join(tmp, 'user-data');
    await mkdir(userData);
    const t0 = Date.now();
    // No warm-up: the only session that can run the engine is the project's.
    const h = start(exe, [project], env(userData, { TEXFORGE_WARM_UP: '0' }), tmp);
    const recent = (): string[] => {
      try {
        return (JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')) as { recentProjects?: string[] }).recentProjects ?? [];
      } catch {
        return [];
      }
    };
    await waitUntil('the project recorded in the settings', () => recent().includes(project), 60_000).catch(() => undefined);
    let formats: string[] = [];
    await waitUntil('a format built in the data directory', async () => {
      formats = (await filesUnder(path.join(userData, 'texmf-var', 'formats'))).filter((f) => f.endsWith('.fmt'));
      return formats.length > 0 || h.exited() !== null;
    }, 180_000);
    const ms = Date.now() - t0;
    assert.equal(h.exited(), null, `the app exited: ${h.output().slice(-2000)}`);
    assert.ok(recent().includes(project), `recent projects: ${JSON.stringify(recent())}`);
    assert.ok(formats.length > 0, 'a .fmt file in <data>/texmf-var/formats');
    const pids = pidsUnder(bundle);
    const lsof = (spawnSync('lsof', ['-n', '-P', '-F', 'n', '-p', pids.join(',')], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout ?? '')
      .split('\n')
      .filter((l) => l.startsWith('n'))
      .map((l) => l.slice(1));
    const bad = lsof.filter((p) => under(p) || p.startsWith(`${decoy.dir}/`));
    assert.deepEqual(bad, [], 'nothing under the repository, mp-tikz-wasm or the decoy is open');
    assert.ok(!existsSync(decoy.marker), 'the decoy named by the environment was not loaded');
    const info = JSON.parse(readFileSync(path.join(path.dirname(formats[0]!), 'info.json'), 'utf8')) as { name?: string; trees?: string };
    report['release.typeset'] = { formats: formats.map((f) => path.relative(userData, f)), format: info, msToFormat: ms, processes: pids.length };
    await stopAll(bundle);
  });

  test('RunAsNode off: ELECTRON_RUN_AS_NODE=1 does not run a script (control: development Electron does)', async () => {
    const marker = path.join(tmp, 'ran-as-node');
    const script = `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`;
    spawnSync(devElectron, ['-e', script], { env: { ...MINIMAL_ENV, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30_000 });
    assert.ok(existsSync(marker), 'control: development Electron ran the script');
    await rm(marker);
    const userData = path.join(tmp, 'ud-run-as-node');
    const h = start(exe, ['-e', script], env(userData, { ELECTRON_RUN_AS_NODE: '1' }), tmp);
    await new Promise((r) => setTimeout(r, 6000));
    assert.ok(!existsSync(marker), 'the release build ran the script as Node');
    report['release.runAsNode'] = { scriptRan: false, appStarted: h.exited() === null };
    await stopAll(bundle);
  });

  test('NODE_OPTIONS off: --require loads nothing (control: development Electron loads it)', async () => {
    const marker = path.join(tmp, 'required');
    const preload = path.join(tmp, 'preload.cjs');
    writeFileSync(preload, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x');\n`);
    spawnSync(devElectron, ['-e', '0'], { env: { ...MINIMAL_ENV, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: `--require ${preload}` }, timeout: 30_000 });
    assert.ok(existsSync(marker), 'control: development Electron honoured NODE_OPTIONS');
    await rm(marker);
    const h = start(exe, [], env(path.join(tmp, 'ud-node-options'), { NODE_OPTIONS: `--require ${preload}` }), tmp);
    await new Promise((r) => setTimeout(r, 6000));
    assert.equal(h.exited(), null, `the app runs: ${h.output().slice(-1000)}`);
    assert.ok(!existsSync(marker), 'the release build loaded the NODE_OPTIONS --require');
    report['release.nodeOptions'] = { required: false };
    await stopAll(bundle);
  });

  test('inspect arguments off: --inspect opens no debugger (control: the one-fuse test copy does)', async () => {
    const h = start(exe, ['--inspect=0'], env(path.join(tmp, 'ud-inspect')), tmp);
    await new Promise((r) => setTimeout(r, 6000));
    assert.equal(h.exited(), null, `the app runs: ${h.output().slice(-1000)}`);
    assert.ok(!/Debugger listening/.test(h.output()), h.output().slice(-1000));
    await stopAll(bundle);
    const copy = path.join(tmp, 'inspectable', 'TeXforge.app');
    await mkdir(path.dirname(copy));
    execFileSync('ditto', [sourceApp, copy]);
    bundles.push(copy);
    makeInspectable(copy, sourceApp);
    const c = start(path.join(copy, 'Contents', 'MacOS', 'TeXforge'), ['--inspect=0'], env(path.join(tmp, 'ud-inspect-control')), tmp);
    await waitUntil('control: the test copy opens a debugger', () => /Debugger listening/.test(c.output()), 20_000);
    report['release.inspect'] = { releaseDebugger: false, testCopyDebugger: true };
    await stopAll(copy);
  });

  // Two layers stop a copy whose app.asar was changed, and each is tested on its own.
  //
  // macOS: the archive is a sealed resource of the signed bundle. A notarised app with a broken
  // seal is not started at all: the system holds the process before its first instruction and
  // asks the user what to do. That is checked here without starting anything (codesign --verify),
  // because starting it would put the system's question on the screen of whoever is at the Mac
  // (it did, on 2026-12-13, when this test still started the unsealed copy of a notarised build).
  //
  // Electron: the integrity fuse. To reach it the change is sealed again (fuses.ts reseal), as an
  // attacker who can sign would, so that macOS lets the copy start; Electron must then refuse.
  test('asar integrity on: a copy whose app.asar differs in one byte (inside out/main.cjs) fails macOS’s seal, and sealed again is stopped by Electron', async () => {
    const copy = path.join(tmp, 'tampered', 'TeXforge.app');
    await mkdir(path.dirname(copy));
    execFileSync('ditto', [sourceApp, copy]);
    bundles.push(copy);
    const asar = path.join(copy, 'Contents', 'Resources', 'app.asar');
    const buf = readFileSync(asar);
    const header = JSON.parse(buf.subarray(16, 16 + buf.readUInt32LE(12)).toString('utf8')) as { files: { out: { files: Record<string, { offset: string; size: number }> } } };
    const main = header.files.out.files['main.cjs']!;
    const at = 8 + buf.readUInt32LE(4) + Number(main.offset) + Math.floor(main.size / 2);
    buf[at] = buf[at] === 0x20 ? 0x09 : 0x20;
    writeFileSync(asar, buf);
    const seal = spawnSync('codesign', ['--verify', '--deep', '--strict', copy], { encoding: 'utf8' });
    assert.notEqual(seal.status, 0, 'macOS’s seal still verifies on the changed copy');
    assert.match(seal.stderr, /app\.asar|sealed resource|modified/i, seal.stderr);
    const resealed = reseal(copy, sourceApp);
    const h = start(path.join(copy, 'Contents', 'MacOS', 'TeXforge'), [], env(path.join(tmp, 'ud-tampered')), tmp);
    await waitUntil('the tampered copy exits', () => h.exited() !== null, 20_000).catch(() => undefined);
    const exited = h.exited();
    await stopAll(copy);
    assert.notEqual(exited, null, `the tampered copy, sealed again, kept running: ${h.output().slice(-1000)}`);
    assert.match(h.output(), /integrity/i, `it stopped, but not for the archive's integrity: ${h.output().slice(-1000)}`);
    report['release.asarIntegrity'] = { macosSeal: seal.stderr.trim().split('\n')[0], resealed, exit: exited, says: /.*integrity.*/i.exec(h.output())![0].trim() };
  });
});
