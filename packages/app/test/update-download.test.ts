// Download and Open (src/main/update-download.ts, src/renderer/update-notices.ts): which disk
// image for which Mac, the names in the Downloads folder, the digest, the network lock's rule,
// the signature judged, and where the offer is made. No network, no program run; the team
// identifiers here are made up.

import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RELEASES_API, RELEASES_PAGE, type ReleaseAsset } from '../src/main/update-check.ts';
import { ASSET_ORIGINS, bundleOf, canDownload, chooseAsset, digestMatches, finishPart, imageName, judgeSignature, macMachine, parseDigest, readAssessment, readTeam, redirectAllowed, reservePart, uniqueName, UpdateNetworkLock, type Assessment, type TeamFact, quarantineValue } from '../src/main/update-download.ts';
import { downloadNotice, offerNotice, progressWords } from '../src/renderer/update-notices.ts';

const SHA = 'ab'.repeat(32);
const asset = (name: string, extra: Partial<ReleaseAsset> = {}): ReleaseAsset => ({ name, url: `${RELEASES_PAGE}/download/v0.7.2/${name}`, size: 125_766_931, digest: `sha256:${SHA}`, ...extra });
const release = (assets: ReleaseAsset[], tag = 'v0.7.2') => ({ version: '0.7.2', tag, assets });
const both = [asset('TeXforge-0.7.2-arm64.dmg'), asset('TeXforge-0.7.2-x64.dmg', { size: 136_319_096 })];

describe('where Download and Open is offered', () => {
  it('on a Mac only: Windows and Linux keep the release page', () => {
    expect(canDownload('darwin')).toBe(true);
    for (const p of ['win32', 'linux', 'freebsd']) expect(canDownload(p), p).toBe(false);
  });

  it('the automatic check’s notice: Download and Open first on a Mac; elsewhere Download, which opens the release page', () => {
    const asked: string[] = [];
    const answer = (v: string, c: string) => void asked.push(`${v}:${c}`);
    const elsewhere = offerNotice({ version: '0.7.2', current: '0.7.1', download: false }, answer);
    expect(elsewhere.actions!.map((a) => a.label)).toEqual(['Download', 'Skip This Version']);
    expect(elsewhere.detail).toBe('Download opens its release page in your browser.');
    elsewhere.actions![0]!.run();
    const mac = offerNotice({ version: '0.7.2', current: '0.7.1', download: true }, answer);
    expect(mac.actions!.map((a) => a.label)).toEqual(['Download and Open', 'Release Page', 'Skip This Version']);
    expect(mac.actions!.map((a) => a.primary === true)).toEqual([true, false, false]);
    for (const a of mac.actions!) a.run();
    expect(asked).toEqual(['0.7.2:page', '0.7.2:get', '0.7.2:page', '0.7.2:skip']);
  });
});

describe('which disk image', () => {
  it('Apple silicon gets arm64, even for the Intel build under Rosetta; an Intel Mac gets x64', () => {
    // Apple silicon, the arm64 build
    expect(macMachine({ arch: 'arm64', optionalArm64: '1', procTranslated: '0' })).toBe('arm64');
    // Apple silicon, the x64 build under Rosetta: process.arch says x64
    expect(macMachine({ arch: 'x64', optionalArm64: '1', procTranslated: '1' })).toBe('arm64');
    expect(macMachine({ arch: 'x64', optionalArm64: null, procTranslated: '1\n' })).toBe('arm64');
    expect(macMachine({ arch: 'x64', optionalArm64: '1', procTranslated: null })).toBe('arm64');
    // Intel: no such names, or 0
    expect(macMachine({ arch: 'x64', optionalArm64: null, procTranslated: null })).toBe('x64');
    expect(macMachine({ arch: 'x64', optionalArm64: '0', procTranslated: '0' })).toBe('x64');
  });

  it('the asset named for the machine and the newer version, with its size and digest', () => {
    expect(chooseAsset(release(both), 'arm64')).toEqual({ kind: 'image', name: 'TeXforge-0.7.2-arm64.dmg', url: `${RELEASES_PAGE}/download/v0.7.2/TeXforge-0.7.2-arm64.dmg`, size: 125_766_931, sha256: SHA, version: '0.7.2' });
    expect(chooseAsset(release(both), 'x64')).toMatchObject({ kind: 'image', name: 'TeXforge-0.7.2-x64.dmg', size: 136_319_096 });
    expect(imageName('0.7.2', 'arm64')).toBe('TeXforge-0.7.2-arm64.dmg');
  });

  it('no image for this machine: none, and why (the release page instead)', () => {
    expect(chooseAsset(release([asset('TeXforge-0.7.2-x64.dmg')]), 'arm64')).toEqual({ kind: 'none', why: 'no-asset', name: 'TeXforge-0.7.2-arm64.dmg' });
    expect(chooseAsset(release([]), 'x64')).toMatchObject({ kind: 'none', why: 'no-asset' });
  });

  it('a name not exactly the expected one is not taken', () => {
    for (const name of ['texforge-0.7.2-arm64.dmg', 'TeXforge-0.7.2-arm64.dmg.zip', 'TeXforge-0.7.1-arm64.dmg', 'TeXforge-0.7.2-arm64 .dmg', 'TeXforge-0.7.2-universal.dmg', 'TeXforge-0.7.2-arm64.pkg', 'Other-0.7.2-arm64.dmg']) {
      expect(chooseAsset(release([asset(name)]), 'arm64'), name).toMatchObject({ kind: 'none', why: 'no-asset' });
    }
  });

  it('the right name at any other address is not taken', () => {
    const name = 'TeXforge-0.7.2-arm64.dmg';
    for (const url of [
      `https://github.com/someone/TeXforge/releases/download/v0.7.2/${name}`,
      `${RELEASES_PAGE}/download/v0.7.1/${name}`,
      `http://github.com/jmckalex/TeXforge/releases/download/v0.7.2/${name}`,
      `https://example.com/${name}`,
      `https://release-assets.githubusercontent.com/${name}`,
      `${RELEASES_PAGE}/download/v0.7.2/${name}?x=1`,
    ]) {
      expect(chooseAsset(release([asset(name, { url })]), 'arm64'), url).toMatchObject({ kind: 'none', why: 'no-asset' });
    }
    // a tag that could not stand in a path as it is
    expect(chooseAsset({ version: '0.7.2', tag: '../v0.7.2', assets: [asset(name, { url: `${RELEASES_PAGE}/download/../v0.7.2/${name}` })] }, 'arm64')).toMatchObject({ kind: 'none', why: 'no-asset' });
  });

  it('no digest, or one not SHA-256: none (nothing can be checked); a size that is not one: none', () => {
    const name = 'TeXforge-0.7.2-arm64.dmg';
    for (const digest of [null, '', 'sha512:' + 'ab'.repeat(64), `sha256:${SHA.slice(2)}`, SHA, `sha256:${'zz'.repeat(32)}`]) {
      expect(chooseAsset(release([asset(name, { digest })]), 'arm64'), String(digest)).toEqual({ kind: 'none', why: 'no-digest', name });
    }
    for (const size of [0, -1, 1.5, 3 * 1024 ** 3, Number.NaN]) expect(chooseAsset(release([asset(name, { size })]), 'arm64'), String(size)).toMatchObject({ kind: 'none', why: 'bad-size' });
  });
});

describe('the digest', () => {
  it('is read from GitHub’s `sha256:…`, in lower case', () => {
    expect(parseDigest(`sha256:${SHA}`)).toBe(SHA);
    expect(parseDigest(`sha256:${SHA.toUpperCase()}`)).toBe(SHA);
    expect(parseDigest(` sha256:${SHA}\n`)).toBe(SHA);
    for (const d of [null, undefined, '', SHA, `md5:${SHA}`, `sha256:${SHA}00`, `sha256:${SHA.slice(1)}`]) expect(parseDigest(d), String(d)).toBeNull();
  });

  it('a download matches only its own', () => {
    expect(digestMatches(SHA, SHA)).toBe(true);
    expect(digestMatches(SHA, SHA.toUpperCase())).toBe(true);
    expect(digestMatches(SHA, 'cd'.repeat(32))).toBe(false);
    expect(digestMatches(SHA, SHA.slice(0, 63) + 'c')).toBe(false);
    expect(digestMatches('', '')).toBe(false);
  });
});

describe('the name in the Downloads folder', () => {
  it('as a browser names it: (1), (2)… when taken', () => {
    const taken = new Set<string>();
    const free = (n: string) => !taken.has(n);
    expect(uniqueName('TeXforge-0.7.2-arm64.dmg', (n) => !free(n))).toBe('TeXforge-0.7.2-arm64.dmg');
    taken.add('TeXforge-0.7.2-arm64.dmg');
    expect(uniqueName('TeXforge-0.7.2-arm64.dmg', (n) => taken.has(n))).toBe('TeXforge-0.7.2-arm64 (1).dmg');
    taken.add('TeXforge-0.7.2-arm64 (1).dmg');
    expect(uniqueName('TeXforge-0.7.2-arm64.dmg', (n) => taken.has(n))).toBe('TeXforge-0.7.2-arm64 (2).dmg');
    expect(uniqueName('README', () => false)).toBe('README');
    expect(uniqueName('README', (n) => n === 'README')).toBe('README (1)');
  });

  describe('on disk', () => {
    let dir = '';
    beforeEach(async () => {
      dir = await mkdtemp(path.join(os.tmpdir(), 'texforge-download-names-'));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('a .part first, under a name neither a file nor another .part has; its name only at the end, never over a file', async () => {
      await writeFile(path.join(dir, 'TeXforge-0.7.2-arm64.dmg'), 'the one downloaded last week');
      await writeFile(path.join(dir, 'TeXforge-0.7.2-arm64 (1).dmg.part'), 'another download under way');
      const r = await reservePart(dir, 'TeXforge-0.7.2-arm64.dmg');
      expect(r.name).toBe('TeXforge-0.7.2-arm64 (2).dmg');
      expect(r.part).toBe(path.join(dir, 'TeXforge-0.7.2-arm64 (2).dmg.part'));
      await r.handle.write(Buffer.from('image'));
      await r.handle.close();
      // meanwhile a file took the name: the next one
      await writeFile(path.join(dir, 'TeXforge-0.7.2-arm64 (2).dmg'), 'a browser’s download');
      const final = await finishPart(dir, r);
      expect(path.basename(final)).toBe('TeXforge-0.7.2-arm64 (3).dmg');
      expect(await readFile(final, 'utf8')).toBe('image');
      expect(await readFile(path.join(dir, 'TeXforge-0.7.2-arm64.dmg'), 'utf8')).toBe('the one downloaded last week');
      expect(await readFile(path.join(dir, 'TeXforge-0.7.2-arm64 (2).dmg'), 'utf8')).toBe('a browser’s download');
      expect((await readdir(dir)).sort()).toEqual(['TeXforge-0.7.2-arm64 (1).dmg.part', 'TeXforge-0.7.2-arm64 (2).dmg', 'TeXforge-0.7.2-arm64 (3).dmg', 'TeXforge-0.7.2-arm64.dmg']);
    });

    it('the name kept when nothing took it', async () => {
      const r = await reservePart(dir, 'TeXforge-0.7.2-x64.dmg');
      await r.handle.close();
      expect(path.basename(await finishPart(dir, r))).toBe('TeXforge-0.7.2-x64.dmg');
      expect(await readdir(dir)).toEqual(['TeXforge-0.7.2-x64.dmg']);
    });
  });
});

describe('the network lock', () => {
  const start = `${RELEASES_PAGE}/download/v0.7.2/TeXforge-0.7.2-arm64.dmg`;
  const redirect = 'https://release-assets.githubusercontent.com/github-production-release-asset/1497375560/d358a29d?sp=r&sig=x';

  it('lets the check through, a GET only, and nothing else', () => {
    const lock = new UpdateNetworkLock();
    expect(lock.allows(RELEASES_API, 'GET')).toBe(true);
    expect(lock.allows(RELEASES_API, 'POST')).toBe(false);
    for (const url of [start, redirect, 'https://api.github.com/repos/jmckalex/TeXforge/releases', 'https://github.com/', 'https://example.com/']) expect(lock.allows(url, 'GET'), url).toBe(false);
  });

  it('while a download runs: exactly its address and GitHub’s redirect to its asset hosts; afterwards nothing again', () => {
    const lock = new UpdateNetworkLock();
    const close = lock.open({ start, origins: ASSET_ORIGINS });
    expect(lock.allows(start, 'GET')).toBe(true);
    expect(lock.allows(start, 'HEAD')).toBe(false);
    expect(lock.allows(redirect, 'GET')).toBe(true);
    expect(lock.allows('https://objects.githubusercontent.com/github-production-release-asset-2e65be/1?x=1', 'GET')).toBe(true);
    for (const url of [
      `${RELEASES_PAGE}/download/v0.7.2/TeXforge-0.7.2-x64.dmg`, // another file of the release
      `${RELEASES_PAGE}/download/v0.7.2/TeXforge-0.7.2-arm64.dmg?x=1`,
      'https://github.com/jmckalex/TeXforge',
      'http://release-assets.githubusercontent.com/github-production-release-asset/1', // not https
      'https://user:pw@release-assets.githubusercontent.com/x', // credentials
      'https://release-assets.githubusercontent.com:8443/x', // another port
      'https://raw.githubusercontent.com/jmckalex/TeXforge/main/README.md', // another host of GitHub's
      'https://release-assets.githubusercontent.com.example.com/x',
      'https://example.com/',
    ]) {
      expect(lock.allows(url, 'GET'), url).toBe(false);
    }
    // the check still goes through
    expect(lock.allows(RELEASES_API, 'GET')).toBe(true);
    close();
    expect(lock.allows(start, 'GET')).toBe(false);
    expect(lock.allows(redirect, 'GET')).toBe(false);
    expect(lock.allows(RELEASES_API, 'GET')).toBe(true);
  });

  it('two downloads are let through separately', () => {
    const lock = new UpdateNetworkLock();
    const a = lock.open({ start: 'http://127.0.0.1:5001/a', origins: ['http://127.0.0.1:5001'] });
    const b = lock.open({ start, origins: ASSET_ORIGINS });
    expect(lock.allows('http://127.0.0.1:5001/b', 'GET')).toBe(true);
    a();
    expect(lock.allows('http://127.0.0.1:5001/b', 'GET')).toBe(false);
    expect(lock.allows(redirect, 'GET')).toBe(true);
    b();
    expect(lock.allows(redirect, 'GET')).toBe(false);
  });

  it('a redirect is followed only to the hosts given', () => {
    expect(redirectAllowed(redirect, ASSET_ORIGINS)).toBe(true);
    expect(redirectAllowed('not a url', ASSET_ORIGINS)).toBe(false);
    expect(redirectAllowed('file:///etc/passwd', ['file://'])).toBe(false);
    expect(redirectAllowed('http://127.0.0.1:5001/x', ['http://127.0.0.1:5001'])).toBe(true);
    expect(redirectAllowed('http://127.0.0.1:5002/x', ['http://127.0.0.1:5001'])).toBe(false);
  });
});

describe('the signature', () => {
  const TEAM = 'ABCDE12345';

  it('codesign’s Team Identifier, for comparing; unsigned and ad hoc are no team', () => {
    expect(readTeam(0, `Executable=/x\nIdentifier=x\nFormat=disk image\nAuthority=Developer ID Application: Someone (${TEAM})\nTeamIdentifier=${TEAM}\n`)).toEqual({ kind: 'team', team: TEAM });
    expect(readTeam(0, 'Signature=adhoc\nTeamIdentifier=not set\n')).toEqual({ kind: 'unsigned' });
    expect(readTeam(1, '/x: code object is not signed at all\n')).toEqual({ kind: 'unsigned' });
    expect(readTeam(1, '/x: No such file or directory\n')).toEqual({ kind: 'error' });
    expect(readTeam(null, '')).toEqual({ kind: 'error' });
    expect(readTeam(0, 'TeamIdentifier=not a team\n')).toEqual({ kind: 'error' });
  });

  it('Gatekeeper: accepted, and as notarised', () => {
    expect(readAssessment(0, '/x.dmg: accepted\nsource=Notarized Developer ID\norigin=Developer ID Application: Someone\n')).toEqual({ accepted: true, notarized: true });
    expect(readAssessment(0, '/x.dmg: accepted\nsource=Developer ID\n')).toEqual({ accepted: true, notarized: false });
    expect(readAssessment(3, '/x.dmg: rejected\nsource=no usable signature\n')).toEqual({ accepted: false, notarized: false });
    expect(readAssessment(0, '/x.dmg: rejected\nsource=Notarized Developer ID\n')).toEqual({ accepted: false, notarized: false });
  });

  const judge = (running: TeamFact, assess: Assessment, image: TeamFact) => {
    const asked: string[] = [];
    const verdict = judgeSignature({
      running: async () => (asked.push('running'), running),
      assess: async () => (asked.push('assess'), assess),
      image: async () => (asked.push('image'), image),
    });
    return verdict.then((v) => ({ v, asked }));
  };
  const ok: Assessment = { accepted: true, notarized: true };

  it('accepted: notarised, and the running app’s own team', async () => {
    expect(await judge({ kind: 'team', team: TEAM }, ok, { kind: 'team', team: TEAM })).toEqual({ v: { ok: true, skipped: false }, asked: ['running', 'assess', 'image'] });
  });

  it('skipped only when the running app is unsigned (a development build), and then nothing is run on the image', async () => {
    expect(await judge({ kind: 'unsigned' }, { accepted: false, notarized: false }, { kind: 'error' })).toEqual({ v: { ok: true, skipped: true }, asked: ['running'] });
  });

  it('refused: not notarised, another team, no team, or a signature that cannot be read', async () => {
    const me: TeamFact = { kind: 'team', team: TEAM };
    expect((await judge(me, { accepted: true, notarized: false }, me)).v).toEqual({ ok: false, failed: 'notarization' });
    expect((await judge(me, { accepted: false, notarized: false }, me)).v).toEqual({ ok: false, failed: 'notarization' });
    expect((await judge(me, ok, { kind: 'team', team: 'ZYXWV98765' })).v).toEqual({ ok: false, failed: 'team' });
    expect((await judge(me, ok, { kind: 'unsigned' })).v).toEqual({ ok: false, failed: 'team' });
    expect((await judge(me, ok, { kind: 'error' })).v).toEqual({ ok: false, failed: 'signature' });
    expect((await judge({ kind: 'error' }, ok, me)).v).toEqual({ ok: false, failed: 'signature' });
  });

  it('the running app’s bundle, from its executable', () => {
    expect(bundleOf('/Applications/TeXforge.app/Contents/MacOS/TeXforge')).toBe('/Applications/TeXforge.app');
    expect(bundleOf('/x/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')).toBe('/x/node_modules/electron/dist/Electron.app');
    expect(bundleOf('/usr/local/bin/node')).toBeNull();
  });
});

describe('the download’s notice', () => {
  const asked: string[] = [];
  const answer = (v: string, c: string) => void asked.push(`${v}:${c}`);

  it('progress with Cancel; checking; then what to do, with Show in Finder; or why not, with the release page', () => {
    const p = downloadNotice({ phase: 'downloading', version: '0.7.2', received: 45_000_000, total: 126_000_000 }, answer)!;
    expect(p).toMatchObject({ id: 'update-download', text: 'Downloading TeXforge 0.7.2…', detail: '45 of 126 MB', sticky: true });
    expect(p.progress).toBeCloseTo(45 / 126);
    expect(p.actions!.map((a) => a.label)).toEqual(['Cancel']);
    p.actions![0]!.run();
    expect(downloadNotice({ phase: 'checking', version: '0.7.2' }, answer)).toMatchObject({ text: 'Checking TeXforge 0.7.2…', progress: null, sticky: true });
    const done = downloadNotice({ phase: 'saved', version: '0.7.2', name: 'TeXforge-0.7.2-arm64.dmg', opened: true, unchecked: false }, answer)!;
    expect(done.text).toBe('TeXforge 0.7.2 is open in the Finder.');
    expect(done.detail).toMatch(/^Quit TeXforge, drag TeXforge .* to Applications, replacing the old one, and open it again\. It is saved in your Downloads folder as TeXforge-0\.7\.2-arm64\.dmg\.$/);
    expect(done.actions!.map((a) => [a.label, a.closes])).toEqual([['Show in Finder', false]]);
    done.actions![0]!.run();
    expect(downloadNotice({ phase: 'saved', version: '0.7.2', name: 'x.dmg', opened: true, unchecked: true }, answer)!.detail).toMatch(/signature was not checked/);
    const failed = downloadNotice({ phase: 'failed', version: '0.7.2', reason: 'The download’s checksum is not the one GitHub gives for the disk image.', deleted: true }, answer)!;
    expect(failed).toMatchObject({ tone: 'error', text: 'TeXforge 0.7.2 was not opened.', detail: 'The download’s checksum is not the one GitHub gives for the disk image. The download was deleted. The release page has the disk images.' });
    failed.actions![0]!.run();
    expect(downloadNotice({ phase: 'gone' }, answer)).toBeNull();
    expect(asked).toEqual(['0.7.2:cancel', '0.7.2:reveal', '0.7.2:page']);
    expect(progressWords(2_500_000, 5_000_000)).toBe('2.5 of 5.0 MB');
  });
});

describe('quarantineValue', () => {
  it('is the mark a browser writes: 0083, the time in hexadecimal seconds, TeXforge, an identifier', () => {
    const at = Date.UTC(2026, 11, 19, 12, 0, 0);
    const v = quarantineValue(new Date(at), 'a1b2c3d4-e5f6-4789-8abc-def012345678');
    expect(v).toBe(`0083;${Math.floor(at / 1000).toString(16).toUpperCase()};TeXforge;A1B2C3D4-E5F6-4789-8ABC-DEF012345678`);
    expect(v).toMatch(/^0083;[0-9A-F]{8};TeXforge;[0-9A-F-]{36}$/);
  });
});
