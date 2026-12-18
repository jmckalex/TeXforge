/**
 * Help → Report a Problem…, in the real application (hidden windows, scratch user data; the
 * harness's seam records what would go to the browser, so nothing reaches the network):
 *
 *   no project   the item opens one window, with its own preload; the details name the version
 *                and say there is no project; Open in GitHub hands the browser a link to a new
 *                issue with the title and the user's words; Copy goes to the clipboard; Cancel
 *                closes it
 *   project      the project window answers with its engine and the errors it shows; the project
 *                folder's and files' names are left out until the box is ticked
 *
 *   npm run e2e:report -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import type { Page } from 'playwright-core';
import { App, waitUntil } from './harness.ts';
import { ISSUE_URL } from '../../src/shared/report.ts';

let tmp = '';
let a: App;

const reportPages = (): Page[] => a.app.windows().filter((w) => !w.isClosed() && w.url().includes('/report.html'));
const opened = (): Promise<string[]> => a.mainGlobal<string[]>('__opened');
const issue = (url: string): { title: string; body: string } => {
  const u = new URL(url);
  return { title: u.searchParams.get('title') ?? '', body: u.searchParams.get('body') ?? '' };
};

async function openReport(): Promise<Page> {
  await a.clickMenu('cmd:help.report-problem');
  await waitUntil('the report window', () => reportPages().length === 1, 15_000);
  const page = reportPages()[0]!;
  await page.locator('#root[data-ready]').waitFor({ state: 'attached', timeout: 15_000 });
  return page;
}

async function openIssue(page: Page): Promise<string> {
  const before = (await opened()).length;
  await page.getByTestId('report-github').click();
  await waitUntil('the browser asked', async () => (await opened()).length > before, 5000);
  return (await opened()).at(-1)!;
}

async function close(page: Page): Promise<void> {
  await page.getByTestId('report-cancel').click();
  await waitUntil('the report closed', () => reportPages().length === 0, 5000);
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-report-')));
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { spellcheck: false } }, warmFormats: true });
  // the clipboard is the computer's: Copy is recorded instead
  await a.app.evaluate(({ clipboard }) => {
    const g = globalThis as unknown as { __copied: string[] };
    g.__copied = [];
    clipboard.writeText = ((text: string) => {
      g.__copied.push(text);
    }) as typeof clipboard.writeText;
  });
});

after(async () => {
  await a?.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('without a project: one window; Open in GitHub gives the browser the issue’s link; Copy; Cancel', async () => {
  const item = await a.menuItem('cmd:help.report-problem');
  assert.ok(item, 'the Help menu has Report a Problem…');
  assert.equal(item.label, 'Report a Problem…');
  assert.equal(item.enabled, true, 'without a project too');
  const page = await openReport();
  const shape = await page.evaluate(() => ({
    report: typeof (window as unknown as { report?: unknown }).report,
    texforge: typeof (window as unknown as { texforge?: unknown }).texforge,
    process: typeof (globalThis as unknown as { process?: unknown }).process,
    names: (document.querySelector('[data-testid="report-names"]') as HTMLInputElement).disabled,
    details: (document.querySelector('[data-testid="report-details"]') as HTMLTextAreaElement).value,
    title: document.title,
  }));
  assert.equal(shape.report, 'object', 'its own preload: window.report');
  assert.equal(shape.texforge, 'undefined', 'not the project window’s API');
  assert.equal(shape.process, 'undefined');
  assert.equal(shape.names, true, 'no names to include without a project');
  assert.equal(shape.title, 'Report a Problem');
  const version = await a.app.evaluate(({ app }) => app.getVersion());
  assert.match(shape.details, new RegExp(`^- TeXforge: ${version.replace(/\./g, '\\.')}, Electron `));
  assert.match(shape.details, /\n- System: \S+.*, (arm64|x64)/);
  assert.match(shape.details, /\n- TeX: /);
  assert.match(shape.details, /\n- Project: none open$/);
  assert.ok(!shape.details.includes(os.homedir()), 'no home folder');

  // the same window again, with what was typed in it
  await page.getByTestId('report-words').fill('The preview went blank after saving.');
  await a.clickMenu('cmd:help.report-problem');
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(reportPages().length, 1, 'still one report window');
  assert.equal(await page.getByTestId('report-words').inputValue(), 'The preview went blank after saving.');

  await page.getByTestId('report-title').fill('Blank preview');
  const url = await openIssue(page);
  assert.ok(url.startsWith(`${ISSUE_URL}?`), url);
  const { title, body } = issue(url);
  assert.equal(title, 'Blank preview');
  assert.match(body, /^## What happened\n\nThe preview went blank after saving\.\n\n## Details from TeXforge\n\n- TeXforge: /);
  assert.ok(body.includes('- Project: none open'));
  assert.match(await page.getByTestId('report-status').innerText(), /^Opened in your browser/);
  assert.ok(reportPages().length === 1, 'the window stays');

  await page.getByTestId('report-copy').click();
  await waitUntil('copied', async () => (await a.app.evaluate(() => (globalThis as unknown as { __copied: string[] }).__copied.length)) === 1, 5000);
  const copied = await a.app.evaluate(() => (globalThis as unknown as { __copied: string[] }).__copied[0]!);
  assert.equal(copied, `# Blank preview\n\n${body}`);

  await close(page);
});

test('with a project: the window’s engine and errors; names only when the box is ticked', async () => {
  const project = path.join(tmp, 'moonbase-grant');
  await mkdir(path.join(project, 'chapters'), { recursive: true });
  await writeFile(path.join(project, 'moonbase.tex'), '\\documentclass{article}\n\\begin{document}\n\\input{chapters/orbits}\n\\undefinedthing\n\\end{document}\n');
  await writeFile(path.join(project, 'chapters', 'orbits.tex'), 'Orbits.\n');
  await a.path('open-folder', project);
  await a.clickMenu('open-folder');
  await waitUntil('the project open', async () => (await a.page.title()) === 'moonbase-grant — TeXforge', 60_000);
  await waitUntil(
    'the error shown',
    async () => (await a.log()).some((r) => r.dir === 'in' && r.type === 'diagnostics' && ((r.m.items as Array<{ severity: string }> | undefined) ?? []).some((d) => d.severity === 'error')),
    180_000,
  );
  await new Promise((r) => setTimeout(r, 300));

  const page = await openReport();
  const details = (): Promise<string> => page.getByTestId('report-details').inputValue();
  const plain = await details();
  assert.match(plain, /\n- Engine: pdfLaTeX, from the default\n/);
  assert.match(plain, /\n- Shell escape: restricted; programs not allowed for this project\n/);
  assert.match(plain, /\n- Shown now: [1-9]\d* errors?, /, 'the window answered with what it shows');
  assert.match(plain, /\nErrors \(message text only\):\n- Undefined control sequence/);
  for (const word of ['moonbase', 'orbits', tmp]) assert.ok(!plain.includes(word), `no ${word} in\n${plain}`);
  assert.equal(await page.getByTestId('report-names').isDisabled(), false);

  await page.getByTestId('report-names').check();
  const named = await details();
  assert.match(named, /\n- Project: .*moonbase-grant\n/);
  assert.match(named, /\n- Document: moonbase\.tex\n/);
  assert.ok(issue(await openIssue(page)).body.includes('- Document: moonbase.tex'));

  await page.getByTestId('report-names').uncheck();
  assert.equal(await details(), plain);
  const { body } = issue(await openIssue(page));
  assert.ok(!body.includes('moonbase') && !body.includes('orbits'), body);

  // ⌘W closes the report, not the project window's tab
  // (the editor is in a shadow root: Playwright's test-id lookup goes into it)
  const tab = (): Promise<string | null> => a.page.getByTestId('editor-text').evaluate((el) => (el as unknown as { texforgeEditor: { file(): string | null } }).texforgeEditor.file());
  assert.equal(await tab(), 'moonbase.tex');
  await page.getByTestId('report-words').focus();
  // the window closes on the key's way down: the key's release then has no page to go to
  await page.keyboard.press('Meta+KeyW').catch((err: Error) => assert.match(err.message, /closed/));
  await waitUntil('the report closed', () => reportPages().length === 0, 5000);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await tab(), 'moonbase.tex', 'the project window’s tab stays');
});
