/**
 * Check for Updates… and the automatic check, in the real application (hidden windows, scratch
 * user data). Nothing reaches the network: GitHub's answer comes from the test seam
 * `texforgeUpdateSeam` (main/updates.ts), and headless the schedule makes a look only when the
 * test asks (`texforgeUpdateLook`).
 *
 *   menu        the item is where it should be (after About: the TeXforge menu on macOS, Help elsewhere)
 *   newer       the dialog names both versions; Open Release Page hands the page to the browser; the
 *               request named only the app and its version
 *   current     up to date: a plain message, nothing opened
 *   failures    no connection, an unexpected answer: a plain message each
 *   automatic   a notice, not a dialog, with Download and Skip This Version, on the welcome screen
 *               too (and kept when a project opens there); at most once a day; a skipped version is
 *               not offered again by the automatic check, still by the command; the setting off: no
 *               request
 *
 *   npm run e2e:updates -w @texforge/app
 */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { App, waitUntil } from './harness.ts';

const API = 'https://api.github.com/repos/jmckalex/TeXforge/releases/latest';
const PAGE = 'https://github.com/jmckalex/TeXforge/releases/tag/v99.0.0';

let tmp = '';
let a: App;
let current = '';

type Reply = { status: number; body: string } | 'offline';
const release = (tag: string): Reply => ({ status: 200, body: JSON.stringify({ tag_name: tag, html_url: `https://github.com/jmckalex/TeXforge/releases/tag/${tag}`, draft: false, prerelease: false }) });

/** What the seam answers from now on; the requests it saw. */
const answer = (reply: Reply): Promise<void> =>
  a.app.evaluate((_e, r) => {
    (globalThis as unknown as { __updateReply: unknown }).__updateReply = r;
  }, reply);
const requests = (): Promise<Array<{ url: string; headers: Record<string, string> }>> =>
  a.app.evaluate(() => (globalThis as unknown as { __updateRequests: never[] }).__updateRequests.slice());
const look = (): Promise<string> => a.app.evaluate(() => (globalThis as unknown as { texforgeUpdateLook: () => Promise<string> }).texforgeUpdateLook());
const opened = (): Promise<string[]> => a.mainGlobal<string[]>('__opened');
const lastPrompt = async () => (await a.prompts()).filter((p) => p.purpose === 'update').at(-1);
const updatesFile = (): string => path.join(a.userData, 'updates.json');
/** Make the last automatic check two days old. */
const ageLastCheck = async (): Promise<void> => {
  const kept = JSON.parse(await readFile(updatesFile(), 'utf8')) as Record<string, unknown>;
  await writeFile(updatesFile(), JSON.stringify({ ...kept, lastCheck: new Date(Date.now() - 2 * 24 * 3600_000).toISOString() }));
};

/** Choose Check for Updates… and wait for its dialog (the seam answers it with `button`). */
async function checkNow(button: number): Promise<{ message: string; detail?: string; buttons: string[] }> {
  const before = (await a.prompts()).length;
  await a.answer('update', button);
  await a.clickMenu('check-updates');
  await waitUntil('the update dialog', async () => (await a.prompts()).length > before, 15_000);
  return (await lastPrompt())!;
}

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-updates-')));
  a = await App.launch({ userData: path.join(tmp, 'user-data'), settings: { editor: { spellcheck: false } } });
  current = await a.app.evaluate(({ app }) => app.getVersion());
  await a.app.evaluate(() => {
    const g = globalThis as unknown as Record<string, unknown> & { __updateRequests: unknown[] };
    g.__updateRequests = [];
    g.__updateReply = 'offline';
    g.texforgeUpdateSeam = (url: string, headers: Record<string, string>) => {
      g.__updateRequests.push({ url, headers });
      return g.__updateReply;
    };
  });
});

after(async () => {
  await a?.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

test('Check for Updates… is in the menu, after About', async () => {
  const item = await a.menuItem('check-updates');
  assert.ok(item, 'the menu has Check for Updates…');
  assert.equal(item.label, 'Check for Updates…');
  assert.equal(item.enabled, true);
  const place = await a.app.evaluate(({ Menu }) => {
    for (const top of Menu.getApplicationMenu()!.items) {
      const items = top.submenu?.items ?? [];
      const i = items.findIndex((x) => x.id === 'check-updates');
      if (i >= 0) return { menu: top.label, before: items.slice(0, i).map((x) => x.role ?? x.label) };
    }
    return null;
  });
  assert.ok(place);
  if (process.platform === 'darwin') assert.deepEqual(place, { menu: 'TeXforge', before: ['about'] });
  else assert.equal(place.menu, 'Help');
});

test('a newer version: the dialog names both, and Open Release Page hands the page to the browser', async () => {
  await answer(release('v99.0.0'));
  const d = await checkNow(0);
  assert.equal(d.message, `TeXforge 99.0.0 is available. You have ${current}.`);
  assert.deepEqual(d.buttons, ['Open Release Page', 'Later']);
  await waitUntil('the release page opened', async () => (await opened()).includes(PAGE), 5_000);
  // the one request: GitHub's latest release, naming only the app and its version
  const sent = await requests();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.url, API);
  assert.deepEqual(sent[0]!.headers, { 'User-Agent': `TeXforge/${current}`, Accept: 'application/vnd.github+json' });
  // Later: nothing opened
  const n = (await opened()).length;
  await checkNow(1);
  assert.equal((await opened()).length, n);
});

test('up to date: a plain message, nothing opened', async () => {
  await answer(release(`v${current}`));
  const n = (await opened()).length;
  const d = await checkNow(0);
  assert.equal(d.message, 'TeXforge is up to date.');
  assert.equal(d.detail, `You have ${current}, the latest version.`);
  assert.deepEqual(d.buttons, ['OK']);
  assert.equal((await opened()).length, n);
});

test('no connection, or an answer TeXforge does not understand: a plain message', async () => {
  await answer('offline');
  let d = await checkNow(0);
  assert.equal(d.message, 'TeXforge could not reach GitHub to check for updates.');
  assert.deepEqual(d.buttons, ['OK']);
  await answer({ status: 200, body: '<html>not the API</html>' });
  d = await checkNow(0);
  assert.equal(d.message, 'TeXforge could not check for updates.');
  assert.match(d.detail ?? '', /not one TeXforge understands/);
  await answer({ status: 403, body: '{"message":"API rate limit exceeded"}' });
  d = await checkNow(0);
  assert.match(d.detail ?? '', /Try again later/);
  assert.doesNotMatch(d.detail ?? '', /403|rate limit exceeded/);
});

test('the automatic check: a notice with Download and Skip This Version, on the welcome screen too, at most once a day', async () => {
  const notice = a.page.locator('[data-testid=notice][data-id=update]');
  const welcome = a.page.getByTestId('welcome');
  const prompts = (await a.prompts()).length;
  await answer(release('v99.0.0'));
  // with only the welcome screen open: the notice is shown there, above it
  assert.ok(await welcome.isVisible(), 'the welcome screen is the only window');
  const before = (await requests()).length;
  assert.equal(await look(), 'newer');
  assert.equal((await requests()).length, before + 1);
  await notice.waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await notice.getByTestId('notice-text').textContent(), `TeXforge 99.0.0 is available. You have ${current}.`);
  assert.ok(await a.page.getByTestId('open-folder').isVisible(), 'the welcome screen under it');
  const noticeBox = (await notice.boundingBox())!;
  const welcomeBox = (await welcome.boundingBox())!;
  assert.ok(noticeBox.y + noticeBox.height <= welcomeBox.y + 1, 'the notice above the welcome screen');
  assert.equal((await a.prompts()).length, prompts, 'no dialog');
  // Download: the release page, and the notice goes
  const n = (await opened()).length;
  await notice.getByTestId('update-download').click();
  await waitUntil('the release page opened', async () => (await opened()).length === n + 1, 5_000);
  assert.equal((await opened()).at(-1), PAGE);
  await notice.waitFor({ state: 'detached' });
  // not again the same day
  const asked = (await requests()).length;
  assert.equal(await look(), 'not-due');
  assert.equal((await requests()).length, asked);
  const kept = JSON.parse(await readFile(updatesFile(), 'utf8')) as { lastCheck: string };
  assert.ok(Date.now() - Date.parse(kept.lastCheck) < 60_000);

  // a day later: offered again on the welcome screen; a project opened in the window keeps it
  await ageLastCheck();
  assert.equal(await look(), 'newer');
  await notice.waitFor({ state: 'visible', timeout: 10_000 });
  // a project with no document, so that nothing is typeset
  const project = path.join(tmp, 'project');
  await mkdir(project);
  await writeFile(path.join(project, 'notes.txt'), 'no document here\n');
  await a.path('open-folder', project);
  await a.clickMenu('open-folder');
  await waitUntil('the project open', async () => (await a.page.title()).startsWith('project'), 30_000);
  await welcome.waitFor({ state: 'hidden', timeout: 10_000 });
  assert.ok(await notice.isVisible(), 'the notice stays, above the panes');
  assert.ok(await a.page.getByTestId('editor-pane').isVisible());
  // Skip This Version
  await notice.getByTestId('update-skip').click();
  await notice.waitFor({ state: 'detached' });
  await waitUntil('the skipped version kept', async () => (JSON.parse(await readFile(updatesFile(), 'utf8')) as { skipped?: string }).skipped === '99.0.0', 5_000);
  assert.equal((await opened()).length, n + 1, 'Skip opens nothing');

  // the next day: that version is not offered by the automatic check, a later one is
  await ageLastCheck();
  assert.equal(await look(), 'skipped');
  assert.equal(await notice.count(), 0);
  // the command still names it
  const d = await checkNow(1);
  assert.equal(d.message, `TeXforge 99.0.0 is available. You have ${current}.`);
  await answer(release('v99.0.1'));
  await ageLastCheck();
  assert.equal(await look(), 'newer');
  await notice.waitFor({ state: 'visible', timeout: 10_000 });
  assert.match((await notice.getByTestId('notice-text').textContent()) ?? '', /^TeXforge 99\.0\.1 is available/);
  await notice.getByTestId('notice-close').click();
});

test('a notice’s button cannot open anything but a page main offered', async () => {
  const result = await a.page.evaluate(() => (window as unknown as { texforge: { updates: { answer(v: string, c: string): Promise<boolean> } } }).texforge.updates.answer('1.2.3', 'download'));
  assert.equal(result, false);
});

test('the setting off: the automatic check makes no request', async () => {
  const settings = path.join(a.userData, 'settings.json');
  const s = JSON.parse(await readFile(settings, 'utf8').catch(() => '{"version":1}')) as Record<string, unknown>;
  await writeFile(settings, JSON.stringify({ ...s, checkForUpdates: false }, null, 2));
  await waitUntil('the setting read', async () => (await look()) === 'off', 10_000);
  await ageLastCheck();
  const asked = (await requests()).length;
  assert.equal(await look(), 'off');
  assert.equal((await requests()).length, asked);
  // the command still asks
  await checkNow(1);
  assert.equal((await requests()).length, asked + 1);
});
