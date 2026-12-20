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
 *   automatic   a notice, not a dialog, with Download and Open (a Mac), the release page and Skip
 *               This Version, on the welcome screen too (and kept when a project opens there); at
 *               most once a day; a skipped version is not offered again by the automatic check,
 *               still by the command; the setting off: no request
 *   download    (a Mac) Download and Open from a local server standing in for GitHub and its asset
 *               host (`texforgeUpdateTest.server`; GitHub is never asked), into a scratch folder
 *               (`texforgeUpdateTest.downloads`, never the Downloads folder), the signature's facts
 *               faked: downloaded through the redirect, checked, named, opened (shell.openPath is
 *               the harness's recorder, so nothing is mounted), Show in Finder; a second one named
 *               ` (1)`; a wrong digest, a wrong size, another team: refused and deleted; Cancel
 *               deletes the partial file; a second Check for Updates… shows the progress; quitting
 *               deletes the partial file
 *
 *   npm run e2e:updates -w @texforge/app
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { App, waitUntil } from './harness.ts';

const API = 'https://api.github.com/repos/jmckalex/TeXforge/releases/latest';
const PAGE = 'https://github.com/jmckalex/TeXforge/releases/tag/v99.0.0';
/** Download and Open is offered on a Mac only (update-download.ts `canDownload`). */
const MAC = process.platform === 'darwin';
/** The dialog's buttons for a newer version: on a Mac Download and Open, Open Release Page, Later. */
const PAGE_BUTTON = MAC ? 1 : 0;
const LATER = MAC ? 2 : 1;
/** The automatic notice's release-page button. */
const PAGE_ID = MAC ? 'update-page' : 'update-download';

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
async function checkNow(button: number): Promise<{ message: string; detail?: string; buttons: string[]; defaultId: number }> {
  const before = (await a.prompts()).length;
  await a.answer('update', button);
  await a.clickMenu('check-updates');
  await waitUntil('the update dialog', async () => (await a.prompts()).length > before, 15_000);
  return (await lastPrompt())!;
}

// ---------------------------------------------------------------- Download and Open's stand-in for GitHub

/** What the stand-in serves for each image name, and how. */
interface Served {
  body: Buffer;
  /** The Content-Length sent: the body's (default), another, or none (chunked). */
  length?: number | 'none';
  /** Send the first megabyte, then hold the rest until `release()` (or the client goes). */
  hold?: boolean;
}
const served = new Map<string, Served>();
const seen: string[] = [];
let releaseHeld: () => void = () => undefined;
let server: http.Server | null = null;
let origin = '';
let downloads = '';

/** GitHub's release address on the stand-in redirects to its "asset host", which sends the bytes. */
async function startServer(): Promise<void> {
  server = http.createServer((req, res) => {
    const url = req.url ?? '';
    seen.push(url);
    const m = /^\/jmckalex\/TeXforge\/releases\/download\/v[^/]+\/([^/?]+)$/.exec(url);
    if (m) {
      res.writeHead(302, { Location: `${origin}/asset/${m[1]}?sig=made-up` });
      return void res.end();
    }
    const asset = /^\/asset\/([^/?]+)/.exec(url);
    const s = asset ? served.get(decodeURIComponent(asset[1]!)) : undefined;
    if (!s) {
      res.writeHead(404);
      return void res.end();
    }
    const headers: Record<string, string | number> = { 'Content-Type': 'application/x-apple-diskimage' };
    if (s.length !== 'none') headers['Content-Length'] = s.length ?? s.body.length;
    res.writeHead(200, headers);
    if (!s.hold) return void res.end(s.body);
    res.write(s.body.subarray(0, 1 << 20));
    releaseHeld = () => res.end(s.body.subarray(1 << 20));
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  origin = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const IMAGE = 'TeXforge-99.0.0-arm64.dmg';
/** A release with both images, as GitHub's API gives it; `arm64` overrides its image's size or digest. */
const releaseWith = (body: Buffer, arm64: { size?: number; digest?: string | null } = {}): Reply => ({
  status: 200,
  body: JSON.stringify({
    tag_name: 'v99.0.0',
    html_url: PAGE,
    draft: false,
    prerelease: false,
    assets: [
      { name: IMAGE, browser_download_url: `https://github.com/jmckalex/TeXforge/releases/download/v99.0.0/${IMAGE}`, size: arm64.size ?? body.length, digest: arm64.digest === undefined ? `sha256:${sha256(body)}` : arm64.digest },
      { name: 'TeXforge-99.0.0-x64.dmg', browser_download_url: 'https://github.com/jmckalex/TeXforge/releases/download/v99.0.0/TeXforge-99.0.0-x64.dmg', size: 1, digest: `sha256:${'00'.repeat(32)}` },
    ],
  }),
});

/** The hook: the stand-in, the scratch folder, Apple silicon, and the signature's facts (`team`: the image's). */
const hook = (image: 'same' | 'other' = 'same'): Promise<void> =>
  a.app.evaluate((_e, o) => {
    const team = (t: string) => ({ kind: 'team' as const, team: t });
    (globalThis as unknown as Record<string, unknown>).texforgeUpdateTest = {
      server: o.origin,
      downloads: o.downloads,
      machine: 'arm64',
      signature: () => ({ running: team('TESTTEAM01'), assess: { accepted: true, notarized: true }, image: team(o.image === 'same' ? 'TESTTEAM01' : 'TESTTEAM02') }),
    };
  }, { origin, downloads, image });

const downloadNotice = () => a.page.locator('[data-testid=notice][data-id=update-download]');
const noticeText = async (): Promise<string> => (await downloadNotice().getByTestId('notice-text').textContent()) ?? '';
const files = async (): Promise<string[]> => (await readdir(downloads)).sort();
const revealed = (): Promise<string[]> => a.mainGlobal<string[]>('__revealed');

before(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'texforge-updates-')));
  downloads = path.join(tmp, 'downloads');
  await mkdir(downloads);
  await startServer();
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
  releaseHeld();
  await a?.close();
  server?.closeAllConnections();
  server?.close();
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
  const d = await checkNow(PAGE_BUTTON);
  assert.equal(d.message, `TeXforge 99.0.0 is available. You have ${current}.`);
  assert.deepEqual(d.buttons, MAC ? ['Download and Open', 'Open Release Page', 'Later'] : ['Open Release Page', 'Later']);
  assert.equal(d.defaultId, 0, MAC ? 'Download and Open is the default' : 'the release page is the default');
  await waitUntil('the release page opened', async () => (await opened()).includes(PAGE), 5_000);
  // the one request: GitHub's latest release, naming only the app and its version
  const sent = await requests();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.url, API);
  assert.deepEqual(sent[0]!.headers, { 'User-Agent': `TeXforge/${current}`, Accept: 'application/vnd.github+json' });
  // Later: nothing opened
  const n = (await opened()).length;
  await checkNow(LATER);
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

test('the automatic check: a notice with the release page and Skip This Version (and Download and Open on a Mac), on the welcome screen too, at most once a day', async () => {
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
  const labels = await notice.locator('button.notice-action').allTextContents();
  assert.deepEqual(labels, MAC ? ['Download and Open', 'Release Page', 'Skip This Version'] : ['Download', 'Skip This Version']);
  // the release page's button: the page, and the notice goes
  const n = (await opened()).length;
  await notice.getByTestId(PAGE_ID).click();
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
  const d = await checkNow(LATER);
  assert.equal(d.message, `TeXforge 99.0.0 is available. You have ${current}.`);
  await answer(release('v99.0.1'));
  await ageLastCheck();
  assert.equal(await look(), 'newer');
  await notice.waitFor({ state: 'visible', timeout: 10_000 });
  assert.match((await notice.getByTestId('notice-text').textContent()) ?? '', /^TeXforge 99\.0\.1 is available/);
  await notice.getByTestId('notice-close').click();
});

test('a notice’s button cannot open anything but a page main offered', async () => {
  const tf = (c: string) => a.page.evaluate((choice) => (window as unknown as { texforge: { updates: { answer(v: string, c: string): Promise<boolean> } } }).texforge.updates.answer('1.2.3', choice), c);
  for (const c of ['page', 'get', 'skip', 'cancel', 'reveal', 'download']) assert.equal(await tf(c), false, c);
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
  await checkNow(LATER);
  assert.equal((await requests()).length, asked + 1);
});

test('Download and Open: downloaded through GitHub’s redirect, checked, named and opened; Show in Finder; a second one is named (1)', { skip: !MAC && 'Download and Open is offered on a Mac only' }, async () => {
  const body = randomBytes(3_000_000);
  served.set(IMAGE, { body });
  await hook();
  await answer(releaseWith(body));
  seen.length = 0;
  const d = await checkNow(0);
  assert.equal(d.buttons[0], 'Download and Open');
  await waitUntil('the image opened', async () => (await downloadNotice().count()) > 0 && (await noticeText()).includes('is open in the Finder'), 30_000);
  const file = path.join(downloads, IMAGE);
  assert.equal(await noticeText(), 'TeXforge 99.0.0 is open in the Finder.');
  assert.match((await downloadNotice().getByTestId('notice-detail').textContent()) ?? '', new RegExp(`^Quit TeXforge, drag TeXforge .*replacing the old one.*saved in your Downloads folder as ${IMAGE.replace(/\./g, '\\.')}\\.$`));
  assert.ok((await opened()).includes(file), 'shell.openPath was asked to open the image');
  assert.deepEqual(await readFile(file), body);
  // marked as downloaded, as a browser marks it, so that macOS checks the new TeXforge when first opened
  const mark = spawnSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', file], { encoding: 'utf8' });
  assert.equal(mark.status, 0, 'the image carries com.apple.quarantine');
  assert.match(mark.stdout.trim(), /^0083;[0-9A-F]{8};TeXforge;[0-9A-F-]{36}$/);
  assert.deepEqual(await files(), [IMAGE], 'no .part left');
  // GitHub's address first, then its redirect
  assert.deepEqual(seen.map((u) => u.replace(/\?.*/, '')), [`/jmckalex/TeXforge/releases/download/v99.0.0/${IMAGE}`, `/asset/${IMAGE}`]);
  await downloadNotice().getByTestId('update-reveal').click();
  await waitUntil('shown in the Finder', async () => (await revealed()).includes(file), 5_000);
  await downloadNotice().getByTestId('notice-close').click();

  // again: the name is taken, so ` (1)`, as a browser does
  await checkNow(0);
  const second = path.join(downloads, 'TeXforge-99.0.0-arm64 (1).dmg');
  await waitUntil('the second image opened', async () => (await opened()).includes(second), 30_000);
  assert.deepEqual(await files(), ['TeXforge-99.0.0-arm64 (1).dmg', IMAGE]);
  await rm(second);
  await downloadNotice().getByTestId('notice-close').click();
});

/** Choose Download and Open in the dialog and wait for the notice to say it was refused. */
async function refused(): Promise<string> {
  await checkNow(0);
  await waitUntil('the refusal', async () => (await downloadNotice().count()) > 0 && (await noticeText()).includes('was not opened'), 30_000);
  return (await downloadNotice().getByTestId('notice-detail').textContent()) ?? '';
}

test('a wrong digest, a wrong size, another team’s signature: refused, the file deleted, the release page offered', { skip: !MAC && 'Download and Open is offered on a Mac only' }, async () => {
  const body = randomBytes(2_000_000);
  served.set(IMAGE, { body });
  const before = await files();
  const openedBefore = (await opened()).length;
  await hook();

  // the digest of other bytes
  await answer(releaseWith(body, { digest: `sha256:${sha256(randomBytes(16))}` }));
  let detail = await refused();
  assert.match(detail, /checksum is not the one GitHub gives/);
  assert.match(detail, /The download was deleted\./);
  assert.deepEqual(await files(), before, 'nothing left: no image, no .part');
  // the release page from the refusal
  await downloadNotice().getByTestId('update-page').click();
  await waitUntil('the release page opened', async () => (await opened()).at(-1) === PAGE, 5_000);

  // GitHub's size not the file's (the server's length is the file's)
  await answer(releaseWith(body, { size: body.length + 1 }));
  detail = await refused();
  assert.match(detail, /not the size GitHub gives/);
  assert.deepEqual(await files(), before);
  // and with no length sent, the bytes counted: fewer than GitHub's size
  served.set(IMAGE, { body, length: 'none' });
  detail = await refused();
  assert.match(detail, /not the size GitHub gives/);
  assert.deepEqual(await files(), before);
  served.set(IMAGE, { body });

  // no digest at all: nothing downloaded
  seen.length = 0;
  await answer(releaseWith(body, { digest: null }));
  detail = await refused();
  assert.match(detail, /no checksum/);
  assert.equal(seen.length, 0, 'nothing asked of the server');

  // signed, notarised, but by another team
  await hook('other');
  await answer(releaseWith(body));
  detail = await refused();
  assert.match(detail, /not signed by the developer who signed this copy/);
  assert.deepEqual(await files(), before);
  assert.deepEqual((await opened()).slice(openedBefore).filter((p) => p.endsWith('.dmg')), [], 'no image opened');
  await downloadNotice().getByTestId('notice-close').click();
});

test('Cancel stops the download and deletes the partial file; a second Check for Updates… shows the progress instead of downloading again', { skip: !MAC && 'Download and Open is offered on a Mac only' }, async () => {
  const body = randomBytes(4_000_000);
  served.set(IMAGE, { body, hold: true });
  await hook();
  await answer(releaseWith(body));
  const prompts = (await a.prompts()).length;
  await checkNow(0);
  // the image of the first test is still there: this one is ` (1)`
  const part = path.join(downloads, 'TeXforge-99.0.0-arm64 (1).dmg.part');
  await waitUntil('the first megabyte', async () => (await downloadNotice().count()) > 0 && /^1\.0 of 4\.0 MB$/.test((await downloadNotice().getByTestId('notice-detail').textContent()) ?? ''), 30_000);
  assert.equal(await noticeText(), 'Downloading TeXforge 99.0.0…');
  assert.ok(existsSync(part), 'written to a .part');
  assert.ok(!existsSync(path.join(downloads, 'TeXforge-99.0.0-arm64 (1).dmg')), 'no image under its name yet');
  const bar = await downloadNotice().getByTestId('notice-progress').evaluate((el) => (el as HTMLProgressElement).value);
  assert.ok(bar > 0.2 && bar < 0.3, `the bar at a quarter (${bar})`);

  // a second Check for Updates…: no question, no request, the progress shown
  const asked = (await requests()).length;
  await a.clickMenu('check-updates');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal((await a.prompts()).length, prompts + 1, 'only the first dialog');
  assert.equal((await requests()).length, asked, 'GitHub not asked again');
  assert.equal(await downloadNotice().count(), 1);
  assert.equal(await noticeText(), 'Downloading TeXforge 99.0.0…');

  await downloadNotice().getByTestId('update-cancel').click();
  await downloadNotice().waitFor({ state: 'detached', timeout: 10_000 });
  await waitUntil('the partial file deleted', async () => !existsSync(part), 10_000);
  assert.deepEqual(await files(), [IMAGE], 'only the first test’s image');
  releaseHeld();
});

test('the automatic check’s Download and Open; quitting during the download deletes the partial file', { skip: !MAC && 'Download and Open is offered on a Mac only' }, async () => {
  // (the last test: it quits the app)
  const body = randomBytes(4_000_000);
  served.set(IMAGE, { body, hold: true });
  await hook();
  await answer(releaseWith(body));
  // a check due, and 99.0.0 no longer skipped (the automatic check's test skipped it)
  await writeFile(updatesFile(), JSON.stringify({ lastCheck: new Date(Date.now() - 2 * 24 * 3600_000).toISOString() }));
  // the setting on again (the test before turned it off)
  const settings = path.join(a.userData, 'settings.json');
  await writeFile(settings, JSON.stringify({ ...(JSON.parse(await readFile(settings, 'utf8')) as Record<string, unknown>), checkForUpdates: true }, null, 2));
  const looks: string[] = [];
  await waitUntil('the setting read, and the check made', async () => {
    looks.push(await look());
    return looks.at(-1) === 'newer';
  }, 10_000).catch((err) => {
    throw new Error(`${(err as Error).message}: looks ${[...new Set(looks)].join(', ')}`);
  });
  const offer = a.page.locator('[data-testid=notice][data-id=update]');
  await offer.waitFor({ state: 'visible', timeout: 10_000 });
  await offer.getByTestId('update-get').click();
  await waitUntil('the download under way', async () => (await downloadNotice().count()) > 0 && (await noticeText()).startsWith('Downloading'), 30_000);
  assert.equal(await offer.count(), 0, 'the offer answered');
  const part = path.join(downloads, 'TeXforge-99.0.0-arm64 (1).dmg.part');
  await waitUntil('the first megabyte written', async () => existsSync(part) && (await readFile(part)).length >= 1 << 20, 30_000);
  await a.app.evaluate(({ app }) => app.quit()).catch(() => undefined);
  await waitUntil('the partial file deleted', async () => !existsSync(part), 15_000);
  assert.deepEqual(await files(), [IMAGE]);
});
