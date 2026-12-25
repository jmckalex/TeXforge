/**
 * The M6 gate, driven by Playwright's Electron support (docs/13 M6), against the real session
 * (pdfLaTeX in WebAssembly, the machine's TeX Live or the built-in tree):
 *
 *   open a folder with a .tex file → status messages arrive from the session, real pages are
 *   typeset and painted (their text is the document's);
 *   type → `files` messages produce invalidated / page / settled, and the error typed is
 *   reported at its line;
 *   kill the core process → it restarts, the project reopens, the editor keeps its text.
 *
 * Plus: the window is sandboxed and its CSP holds; the path check refuses escapes through the
 * real IPC; saving is atomic and keeps CRLF line endings; and (M8b) the editor wraps a long line
 * as it is typed, one `files` message per keystroke carrying keystroke and wrap, one undo.
 *
 * The app runs headless (TEXFORGE_HEADLESS=1: no window is shown, no Dock icon) with its user
 * data in a temporary directory, so the machine's owner sees nothing and their settings are
 * untouched. Every process started is stopped at the end.
 *
 *   npm run smoke -w @texforge/app          (builds first)
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import type { EditorProbe } from '@texforge/editor';
import { applyChanges, resolveSettings, rewrapAfterEdit, settingsFromWrapTable } from '@texforge/wrap';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const electronPath = createRequire(import.meta.url)('electron') as string;

const CRLF = '\r\n';
const MAIN_LINES = [
  '% A small article for the M6 smoke test.',
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section{Introduction}',
  ...Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}: the quick brown fox jumps over the lazy dog, again and again and again.`),
  '\\section{Conclusion}',
  'The end.',
  '\\end{document}',
  '',
];
const MAIN_TEXT = MAIN_LINES.join(CRLF);
/** 1-based line of `The end.`, where the test types. */
const TYPE_LINE = MAIN_LINES.indexOf('The end.') + 1;
/** A second file, for the hard-wrap step (M8b): no \documentclass, so main.tex stays the main file. */
const WRAP_TEXT = 'A short first line.\n\nA paragraph after it.\n';
const WRAP_TYPED = ' Now a long line typed into the editor, word by word, until it runs past the fill column and wraps.';
const PROJECT_TOML = '[wrap]\nmode = "sentence"\ncolumn = 72\n';

let tmp = '';
let project = '';
let userData = '';
let app: ElectronApplication | null = null;
let page: Page;
let mainPid: number | undefined;
/** Style sheets the page's CSP refused (the first test provokes script and connect refusals on purpose). */
const cspMessages: string[] = [];
const corePids = new Set<number>();

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Processes whose command line names our temporary user-data directory: Electron's helpers. */
function strays(): number[] {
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

const attr = (testId: string, name: string): Promise<string | null> => page.getByTestId(testId).getAttribute(name);
const text = (testId: string): Promise<string> => page.getByTestId(testId).innerText();
/** The editor's active tab: its file and whether it shows unsaved changes. */
const activeTab = async (): Promise<{ file: string | null; dirty: boolean }> => {
  const tab = page.locator('[data-testid="editor-tab"][aria-selected="true"]');
  if ((await tab.count()) === 0) return { file: null, dirty: false };
  return { file: await tab.getAttribute('data-file'), dirty: (await tab.getAttribute('data-dirty')) === 'true' };
};
/** The session inspector, hidden, shows what came once the messages pause (`data-pending` until then). */
const inspectorCaughtUp = (): Promise<void> => waitUntil('the inspector up to date', async () => (await attr('viewer-inspector', 'data-pending')) === null, 5000);
const logEntries = async (): Promise<string[]> => {
  await inspectorCaughtUp();
  return page.getByTestId('preview-log-entry').allInnerTexts();
};
const phase = async (): Promise<{ phase: string | null; epoch: number }> => ({
  phase: await attr('status-phase', 'data-phase'),
  epoch: Number(await attr('status-phase', 'data-epoch')),
});
const pageRows = async (): Promise<string[]> => {
  await inspectorCaughtUp();
  return page.getByTestId('preview-page').allInnerTexts();
};
const editorVersion = async (): Promise<number> => Number((await text('editor-version')).replace(/^v/, ''));
/** The editor (CodeMirror) is driven through the probe its pane puts on its content element. */
type ProbeElement = HTMLElement & { texforgeEditor: EditorProbe };
const editorText = (): Promise<string> => page.getByTestId('editor-text').evaluate((el) => (el as ProbeElement).texforgeEditor.text());
const editorCursorAt = (line: number, column = 1): Promise<void> =>
  page.getByTestId('editor-text').evaluate((el, [l, c]) => {
    const ed = (el as ProbeElement).texforgeEditor;
    ed.select(ed.pos(l!, c));
  }, [line, column]);

async function waitSettledAfter(epoch: number, what: string): Promise<number> {
  let now = { phase: null as string | null, epoch: -1 };
  await waitUntil(`${what}: settled after epoch ${epoch}`, async () => {
    now = await phase();
    return now.phase === 'settled' && now.epoch > epoch;
  });
  return now.epoch;
}

async function corePidsNow(): Promise<number[]> {
  return app!.evaluate(({ app: a }) =>
    a
      .getAppMetrics()
      .filter((m) => m.type === 'Utility' && (m.name === 'TeXforge Core' || m.serviceName === 'TeXforge Core'))
      .map((m) => m.pid),
  );
}

/**
 * The session builds pdflatex.fmt on first use (about 5 s). A warm format cache, when the caller
 * has one (TEXFORGE_E2E_FORMATS, as the core's own e2e test uses), is copied into the user data;
 * without it the build happens here, which is slower but tests the same thing.
 */
async function warmFormats(): Promise<void> {
  const warm = process.env.TEXFORGE_E2E_FORMATS;
  if (warm && existsSync(warm)) await cp(warm, path.join(userData, 'texmf-var', 'formats'), { recursive: true });
}

async function clickMenu(id: string): Promise<void> {
  await app!.evaluate(({ Menu, BrowserWindow }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    if (!item) throw new Error(`no menu item ${itemId}`);
    item.click(undefined, BrowserWindow.getAllWindows()[0], undefined);
  }, id);
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-smoke-')));
  project = path.join(tmp, 'article');
  userData = path.join(tmp, 'user-data');
  await mkdir(project);
  await mkdir(userData);
  await writeFile(path.join(project, 'main.tex'), MAIN_TEXT);
  await writeFile(path.join(project, 'wrap.tex'), WRAP_TEXT);
  await writeFile(path.join(project, '.texforge.toml'), PROJECT_TOML);
  await writeFile(path.join(tmp, 'secret.txt'), 'outside the project\n');
  // Autosave off: these steps check what an unsaved buffer does (the beta test covers autosave).
  // The first-wrap question answered (as the harness does): typing below breaks lines, and its
  // notice is tested in editing.e2e. The wrap ruler is checked below with the window made wider
  // than the fill column: past the pane's edge it is not drawn (editor/src/wrap.ts).
  await writeFile(path.join(userData, 'settings.json'), JSON.stringify({ version: 1, editor: { autosave: 'off', wrapChoice: 'hard' } }));
  await warmFormats();
  await symlink(path.join(tmp, 'secret.txt'), path.join(project, 'escape.tex'));

  app = await electron.launch({
    executablePath: electronPath,
    // TEXFORGE_E2E_APP: another build of the app, as in harness.ts
    args: [process.env.TEXFORGE_E2E_APP ?? appDir],
    cwd: appDir,
    env: { ...process.env, TEXFORGE_HEADLESS: '1', TEXFORGE_USER_DATA: userData },
    timeout: 60_000,
  });
  mainPid = app.process().pid;
  page = await app.firstWindow();
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text()) && /style/i.test(m.text())) cspMessages.push(m.text());
  });
  await page.getByTestId('welcome').waitFor({ state: 'visible' });
});

after(async () => {
  if (app) {
    const closing = app.close().catch(() => undefined);
    await Promise.race([closing, new Promise((r) => setTimeout(r, 10_000))]);
  }
  // Whatever is left is ours: the Electron we launched, its core, its helpers.
  for (const pid of [mainPid, ...corePids, ...strays()]) {
    if (pid !== undefined && alive(pid)) process.kill(pid, 'SIGKILL');
  }
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('the window is hidden, sandboxed, isolated, and its CSP holds', async () => {
  const windows = await app!.evaluate(({ app: a, BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((w) => {
      const pid = w.webContents.getOSProcessId();
      const metric = a.getAppMetrics().find((m) => m.pid === pid);
      return { visible: w.isVisible(), url: w.webContents.getURL(), osSandboxed: metric?.sandboxed };
    }),
  );
  assert.equal(windows.length, 1);
  // `sandboxed` is reported on macOS and Windows only.
  assert.deepEqual(windows[0], { visible: false, url: 'texforge://app/index.html', osSandboxed: process.platform === 'linux' ? undefined : true });

  const inPage = await page.evaluate(async () => {
    const w = window as unknown as Record<string, unknown>;
    // (Playwright's own evaluation is exempt from the page's CSP, so `eval` here proves nothing;
    // an inline script the page adds is subject to it.)
    const violations: string[] = [];
    document.addEventListener('securitypolicyviolation', (e) => violations.push(e.effectiveDirective));
    const s = document.createElement('script');
    s.textContent = 'window.__inlineRan = true';
    document.head.append(s);
    await new Promise((r) => setTimeout(r, 100));
    const inline = w.__inlineRan === true ? 'allowed' : 'blocked';
    const header = (await fetch(location.href)).headers.get('content-security-policy') ?? '';
    let fetchResult = 'allowed';
    try {
      await fetch('http://127.0.0.1:9/');
    } catch {
      fetchResult = 'blocked';
    }
    // No Node in the page; `texforge` exists only because contextBridge works, which it does
    // only with context isolation on.
    return {
      require: typeof w.require,
      process: typeof w.process,
      api: Object.keys(w.texforge as object).sort(),
      inline,
      violations: violations.filter((v) => v.startsWith('script-src')).length > 0,
      header,
      fetch: fetchResult,
    };
  });
  assert.match(inPage.header, /default-src 'none'; script-src 'self';/);
  assert.doesNotMatch(inPage.header, /unsafe-inline|unsafe-eval/);
  assert.deepEqual(
    { ...inPage, header: undefined },
    {
      require: 'undefined',
      process: 'undefined',
      // commands: the command registry's calls (docs/11 §5a); projectTools: Find in Project, change marks, the preview's view (docs/11 §5d)
      // assist, spelling: bibliographies, images and the spell checker's menu (handover/editor-assist.md)
      // rename: bibliographies outside the project for Rename Label or Citation Key… (docs/11 §5)
      // bibTools: Extract Cited References…'s new .bib, written by main (docs/11 §5f)
      // ai: the AI side bar's messages, tool answers and Stop (docs/27-ai-side-bar.md)
      api: ['ai', 'assist', 'assistant', 'bibFetch', 'bibTools', 'commands', 'core', 'docs', 'fs', 'on', 'picture', 'project', 'projectTools', 'rename', 'scripts', 'settings', 'shell', 'spelling', 'table', 'texFiles', 'updates', 'window'],
      inline: 'blocked',
      violations: true,
      header: undefined,
      fetch: 'blocked',
    },
  );
});

type ViewerElement = HTMLElement & { texforgeViewer: { controller: { textOf(i: number): Promise<Array<{ text: string }> | null> } } };

test('open a folder: status messages arrive from the session, and real pages', async () => {
  // File → Open Folder… asks the path seam (prompt.ts): headless, no dialog is ever shown.
  await app!.evaluate((_electron, dir) => {
    (globalThis as { texforgePathSeam?: unknown }).texforgePathSeam = () => dir;
  }, project);
  await clickMenu('open-folder');

  await waitUntil('main.tex in the editor', async () => (await activeTab()).file === 'main.tex');
  await waitSettledAfter(0, 'open');
  assert.equal(await editorText(), MAIN_TEXT.replace(/\r\n/g, '\n'));
  assert.match(await text('editor-format'), /UTF-8 · CRLF/);
  assert.equal(await text('status-engine'), 'pdfLaTeX');
  assert.equal(await attr('status-engine', 'data-engine'), 'pdflatex');
  assert.equal(await text('status-wrap'), 'hard wrap: sentences');

  // The real session: it boots (opening the distribution, perhaps building the format), then
  // typesets, settles the cross-references, and is settled. Nothing failed.
  const log = (await logEntries()).filter((l) => l.startsWith('status'));
  const statuses = log.map((l) => l.split(',')[0]);
  assert.equal(statuses[0], 'status booting', statuses.join(' / '));
  assert.ok(statuses.includes('status typesetting'), statuses.join(' / '));
  assert.equal(statuses.at(-1), 'status settled', statuses.join(' / '));
  assert.ok(!statuses.includes('status failed'), log.join('\n'));
  const total = Number(/(\d+)\/(\d+) pages/.exec(log.at(-1)!)?.[2]);
  assert.ok(total >= 1, log.at(-1));

  // Real pages: as many as the session said, each from main.tex as on disk, a real size, and
  // the document's own text on them.
  const rows = await pageRows();
  assert.equal(rows.length, total, rows.join('\n'));
  for (const r of rows) {
    // version 0 (read from disk): the session lists only files the client has sent versions of
    assert.doesNotMatch(r, /main\.tex@[1-9]/);
    assert.match(r, /· (595×842|612×792) pt ·/, 'A4 or US letter pages');
  }
  const firstPage = await page.evaluate(async () => {
    const v = [...document.querySelectorAll('*')].find((e) => (e as ViewerElement).texforgeViewer) as ViewerElement;
    const lines = await v.texforgeViewer.controller.textOf(0);
    return (lines ?? []).map((l) => l.text).join(' ');
  });
  assert.match(firstPage, /Introduction/);
  assert.match(firstPage, /Paragraph 1: the quick brown fox/);
  // And painted: page 1 has a raster layer (MuPDF's bitmap on a canvas) with ink on it.
  await waitUntil('page 1 painted', () =>
    page.evaluate(() => {
      const c = document.querySelector('[data-testid="viewer-page"][data-index="0"] canvas.tfv-layer') as HTMLCanvasElement | null;
      if (!c || c.width === 0) return false;
      // (a bitmaprenderer canvas: copied onto a 2D one to read it)
      const copy = document.createElement('canvas');
      copy.width = c.width;
      copy.height = c.height;
      const ctx = copy.getContext('2d')!;
      ctx.drawImage(c, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4) if (d[i]! < 128 && d[i + 3]! > 0) return true;
      return false;
    }),
  );
  assert.equal(await attr('status-core', 'data-state'), 'up');
});

test('typing sends files messages; they produce invalidated, page and settled', async () => {
  const before = await phase();
  const log0 = (await logEntries()).length;
  await page.getByTestId('editor-text').focus();
  await editorCursorAt(TYPE_LINE);
  await page.keyboard.type('Typed \\undefined here. ');

  const epoch = await waitSettledAfter(before.epoch, 'typing');
  const version = await editorVersion();
  assert.equal(version, 'Typed \\undefined here. '.length, 'one files message per keystroke');
  const newLog = (await logEntries()).slice(log0);
  assert.ok(newLog.some((l) => l.startsWith('invalidated')), 'invalidated received');
  assert.ok(newLog.some((l) => l.startsWith('page') && l.includes(`epoch ${epoch}`)), 'pages of the new epoch received');
  assert.ok(newLog.indexOf(newLog.find((l) => l.startsWith('invalidated'))!) < newLog.findIndex((l) => l.startsWith('page')), 'invalidated precedes pages');
  // The last page was retypeset from this version of main.tex.
  assert.match((await pageRows()).at(-1)!, new RegExp(`main\\.tex@${version}\\b`));
  // The session's copy is the editor's text: TeX's error is on the line typed on (CRLF file).
  await waitUntil('the error in Problems', async () => (await page.getByTestId('problem').allInnerTexts()).some((p) => p.includes('Undefined control sequence')));
  const problems = await page.getByTestId('problem').allInnerTexts();
  assert.ok(problems.some((p) => p.includes('Undefined control sequence') && p.includes(`main.tex:${TYPE_LINE}`)), problems.join('\n'));
  assert.ok(!problems.some((p) => /internal error|stub:/.test(p)), `no protocol errors from the session: ${problems.join('\n')}`);
  // and in the editor: a lint marker in the gutter and an underline on the line.
  await waitUntil('the error marked in the editor', async () => (await page.locator('.cm-lint-marker-error').count()) > 0);
  assert.ok((await activeTab()).dirty, 'buffer is modified');
});

test('kill the core: it restarts, the project reopens, the editor keeps its text', async () => {
  const textBefore = await editorText();
  const versionBefore = await editorVersion();
  const pidsBefore = await corePidsNow();
  assert.equal(pidsBefore.length, 1, 'one core process');
  const oldPid = pidsBefore[0]!;
  corePids.add(oldPid);
  const generationBefore = Number(await attr('status-core', 'data-generation'));
  const epochBefore = (await phase()).epoch;

  process.kill(oldPid, 'SIGKILL');

  await waitUntil('core restarted', async () => Number(await attr('status-core', 'data-generation')) > generationBefore && (await attr('status-core', 'data-state')) === 'up');
  await waitUntil('project reopened', async () => (await attr('status-message', 'data-reopened')) !== null);
  await waitSettledAfter(epochBefore, 'reopen');
  await waitUntil('old core gone', () => !alive(oldPid), 5000);

  const pidsAfter = await corePidsNow();
  pidsAfter.forEach((p) => corePids.add(p));
  assert.equal(pidsAfter.length, 1);
  assert.notEqual(pidsAfter[0], oldPid);

  assert.equal(await editorText(), textBefore, 'editor text unchanged');
  assert.equal(await editorVersion(), versionBefore);
  // The new session was given the unsaved buffer: pages carry its version, and the error typed
  // (which is not on disk) is reported again.
  for (const r of await pageRows()) assert.match(r, new RegExp(`main\\.tex@${versionBefore}\\b`));
  const problems = await page.getByTestId('problem').allInnerTexts();
  assert.ok(problems.some((p) => p.includes(`main.tex:${TYPE_LINE}`)), problems.join('\n'));

  // And editing goes on.
  const epoch = (await phase()).epoch;
  await page.getByTestId('editor-text').focus();
  await page.keyboard.type('More. ');
  await waitSettledAfter(epoch, 'typing after restart');
  assert.equal(await editorVersion(), versionBefore + 'More. '.length);
});

test('the path check refuses climbs out through the real IPC; a link out is followed (outsideFiles: allow, the default)', async () => {
  const results = await page.evaluate(async () => {
    const api = window.texforge;
    const outcome = async (p: Promise<unknown>): Promise<string> =>
      p.then(
        (v) => `ok ${JSON.stringify(v).slice(0, 60)}`,
        (e: Error) => `refused ${e.message}`,
      );
    return {
      dotdot: await outcome(api.fs.read('../secret.txt')),
      deep: await outcome(api.fs.read('sub/../../secret.txt')),
      absolute: await outcome(api.fs.read('/etc/hosts')),
      symlink: await outcome(api.fs.read('escape.tex').then((r) => r.path)),
      writeOut: await api.fs.write('../written.txt', 'x', null, null),
      inside: await outcome(api.fs.read('main.tex').then((r) => r.path)),
    };
  });
  assert.match(results.dotdot, /^refused .*escapes/);
  assert.match(results.deep, /^refused .*escapes/);
  assert.match(results.absolute, /^refused .*absolute/);
  // the owner's decision (2026-12-13): a link out of the project is read through; outside.e2e.ts
  // has the `ask` setting, under which it is refused
  assert.equal(results.symlink, 'ok "escape.tex"');
  assert.equal(results.writeOut.ok, false);
  assert.equal(results.inside, 'ok "main.tex"');
  await assert.rejects(readFile(path.join(tmp, 'written.txt')), 'nothing written outside');
});

test('save: atomic, CRLF kept, buffer clean', async () => {
  const buffer = await editorText();
  await clickMenu('save');
  await waitUntil('saved', async () => (await text('status-message')).includes('saved main.tex'));
  const disk = await readFile(path.join(project, 'main.tex'), 'utf8');
  assert.equal(disk, buffer.replace(/\n/g, CRLF), 'disk holds the buffer with CRLF line ends');
  assert.ok(!/[^\r]\n/.test(disk), 'no bare LF');
  assert.ok(!(await activeTab()).dirty);
  const leftovers = (await import('node:fs')).readdirSync(project).filter((f) => f.endsWith('.tf-save'));
  assert.deepEqual(leftovers, [], 'no temporary files left');
});

test('hard wrap in fill mode: one files message per keystroke carries the wrap; one undo restores', async () => {
  // Record the `files` messages the page sends to the session (the port of the session link).
  await page.evaluate(() => {
    const w = window as unknown as { __files: Array<{ file: string; version: number; edits: Array<{ from: number; to: number; insert: number[] }> }> };
    w.__files = [];
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (this: MessagePort, message: unknown, ...rest: unknown[]) {
      const m = message as { type?: string; changes?: Array<{ file: string; version: number; edits?: Array<{ from: number; to: number; insert: Uint8Array }> }> };
      if (m?.type === 'files') {
        for (const c of m.changes ?? []) w.__files.push({ file: c.file, version: c.version, edits: (c.edits ?? []).map((e) => ({ from: e.from, to: e.to, insert: Array.from(e.insert) })) });
      }
      return (post as (...a: unknown[]) => void).call(this, message, ...rest);
    } as typeof post;
  });
  const files = (): Promise<Array<{ file: string; version: number; edits: Array<{ from: number; to: number; insert: number[] }> }>> =>
    page.evaluate(() => (window as unknown as { __files: never[] }).__files.filter((c: { file: string }) => c.file === 'wrap.tex'));

  await page.locator('[data-testid="file-entry"][data-path="wrap.tex"]').click();
  await waitUntil('wrap.tex in the editor', async () => (await activeTab()).file === 'wrap.tex');
  assert.equal(await editorText(), WRAP_TEXT);
  // The project says sentence mode; switch this session to fill (the column stays the project's).
  const shownMode = (): Promise<string> => page.getByTestId('editor-wrap-mode').evaluate((e) => (e as HTMLSelectElement).selectedOptions[0]?.textContent ?? '');
  assert.equal(await attr('editor-wrap', 'data-mode'), 'sentence');
  assert.equal(await shownMode(), 'Hard wrap: one sentence per line (project)');
  await page.getByTestId('editor-wrap-mode').selectOption('fill');
  await waitUntil('fill mode', async () => (await attr('editor-wrap', 'data-mode')) === 'fill');
  assert.equal(await shownMode(), 'Hard wrap at 72 (this session)');
  assert.equal(await attr('editor-wrap', 'data-column'), '72');
  assert.equal(await text('editor-wrap'), '', 'not paused');
  // The ruler: not drawn while the pane is narrower than the column (lines break at its edge),
  // drawn at the column once the window is wide enough
  const narrow = await page.getByTestId('editor-text').evaluate((e) => e.getBoundingClientRect().width);
  const size = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getContentSize());
  if (narrow < 72 * 9) assert.equal(await page.locator('.cm-tf-ruler').count(), 0, 'no ruler past the pane’s edge');
  await app!.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setContentSize(w, 820), Math.max(size[0]!, 1280) + 1200);
  await waitUntil('the ruler at the fill column', async () => (await page.locator('.cm-tf-ruler').count()) === 1, 5000);
  const ruler = await page.locator('.cm-tf-ruler').evaluate((e) => (e as HTMLElement).getBoundingClientRect().left);
  const textLeft = await page.locator('.cm-line').first().evaluate((e) => e.getBoundingClientRect().left + parseFloat(getComputedStyle(e).paddingLeft));
  // a character's width, from the first line's text (measured, not changed: CodeMirror watches its DOM)
  const ch = await page.locator('.cm-line').first().evaluate((e) => {
    const r = document.createRange();
    r.selectNodeContents(e);
    return r.getBoundingClientRect().width / Math.max(1, (e.textContent ?? '').length);
  });
  assert.ok(Math.abs(ruler - textLeft - 72 * ch) < 2 * ch, `ruler at column 72: ${ruler - textLeft}px, ${ch}px a character`);
  await app!.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!), size);

  await page.getByTestId('editor-text').focus();
  await editorCursorAt(1, 'A short first line.'.length + 1);
  await page.keyboard.type(WRAP_TYPED);
  await waitUntil('every keystroke sent', async () => (await files()).length >= WRAP_TYPED.length);
  const typedText = await editorText();
  const sent = await files();

  // One message per keystroke, versions 1, 2, …
  assert.equal(sent.length, WRAP_TYPED.length, 'one files message per keystroke');
  assert.deepEqual(sent.map((c) => c.version), Array.from({ length: WRAP_TYPED.length }, (_, i) => i + 1));
  // The line was wrapped: the first line is now within the column, and a later line holds the rest.
  const lines = typedText.split('\n');
  assert.ok(lines.length > WRAP_TEXT.split('\n').length, `wrapped: ${JSON.stringify(typedText)}`);
  assert.ok(lines.every((l) => l.length <= 72), `every line within 72 columns: ${JSON.stringify(typedText)}`);
  // Some keystroke's single message carried a line break the user did not type: the wrap.
  assert.ok(sent.some((c) => c.edits.some((e) => e.insert.includes(10))), 'a keystroke message carries the wrap');
  // The messages applied to the file's bytes give the editor's text.
  let bytes = Buffer.from(WRAP_TEXT);
  for (const c of sent) {
    const parts: Buffer[] = [];
    let at = 0;
    for (const e of c.edits) {
      assert.ok(e.from >= at && e.to >= e.from && e.to <= bytes.length, `edit ${e.from}-${e.to} of version ${c.version} in range`);
      parts.push(bytes.subarray(at, e.from), Buffer.from(e.insert));
      at = e.to;
    }
    parts.push(bytes.subarray(at));
    bytes = Buffer.concat(parts);
  }
  assert.equal(bytes.toString('utf8'), typedText, 'the session has the editor text');
  // And the text is what the wrap engine gives for the same keystrokes, computed directly.
  const settings = resolveSettings({ ...settingsFromWrapTable({ mode: 'sentence', column: 72 }).settings, mode: 'fill' });
  let want = WRAP_TEXT;
  let cursor = 'A short first line.'.length;
  for (const ch of WRAP_TYPED) {
    want = want.slice(0, cursor) + ch + want.slice(cursor);
    cursor++;
    const changes = rewrapAfterEdit(want, { ranges: [{ from: cursor - 1, to: cursor }], kind: 'type', cursor }, settings);
    want = applyChanges(want, changes);
    // the cursor maps through the wrap changes as CodeMirror maps a selection (assoc -1)
    let shift = 0;
    let inside = -1;
    for (const c of changes) {
      if (c.from === c.to && c.from === cursor) continue;
      if (c.to <= cursor) shift += c.insert.length - (c.to - c.from);
      else if (c.from < cursor) inside = c.from + shift;
      else break;
      if (inside >= 0) break;
    }
    cursor = inside >= 0 ? inside : cursor + shift;
  }
  assert.equal(typedText, want, 'the editor wrapped as the engine does');

  // One undo restores the text before the typing.
  await page.keyboard.press('ControlOrMeta+z');
  await waitUntil('undone', async () => (await editorText()) === WRAP_TEXT, 5000);
  await waitUntil('undo sent', async () => (await files()).length === WRAP_TYPED.length + 1);
  // Redo gives the wrapped text back, undo the original again.
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await waitUntil('redone', async () => (await editorText()) === typedText, 5000);
  await page.keyboard.press('ControlOrMeta+z');
  await waitUntil('undone again', async () => (await editorText()) === WRAP_TEXT, 5000);
  await waitUntil('redo and undo sent', async () => (await files()).length === WRAP_TYPED.length + 3);
  const problems = await page.getByTestId('problem').allInnerTexts();
  assert.ok(!problems.some((p) => /internal error|stub:/.test(p)), `no protocol errors from the session: ${problems.join('\n')}`);
  assert.ok(!(await activeTab()).dirty, 'back to the text on disk');
  assert.deepEqual(cspMessages, [], 'no style refused by the CSP (CodeMirror styles itself in a shadow root, with constructed sheets)');
});

test('close: no Electron process is left', async () => {
  const pids = [mainPid!, ...(await corePidsNow())];
  pids.forEach((p) => corePids.add(p));
  await app!.close();
  app = null;
  await waitUntil('all processes gone', () => pids.every((p) => !alive(p)) && strays().length === 0, 10_000);
});
