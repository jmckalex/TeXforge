// Check for Updates and the automatic check (src/main/update-check.ts): versions, GitHub's answer,
// what is said, what is kept, and the schedule on a fake clock. No network.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultUserSettings, sanitizeUserSettings } from '../src/main/settings.ts';
import {
  CHECK_INTERVAL_MS,
  compareVersionText,
  decide,
  FIRST_CHECK_MS,
  LOOK_EVERY_MS,
  newerButton,
  noticeWindow,
  parseVersion,
  readRelease,
  RELEASES_PAGE,
  UpdateSchedule,
  updateDialog,
  UpdateStateFile,
  type UpdateOutcome,
  type UpdateState,
} from '../src/main/update-check.ts';

/** A trimmed answer of GitHub's API for a repository's latest release. */
const release = (tag: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    url: 'https://api.github.com/repos/jmckalex/TeXforge/releases/1',
    html_url: `${RELEASES_PAGE}/tag/${tag}`,
    tag_name: tag,
    name: `TeXforge ${tag.slice(1)}`,
    draft: false,
    prerelease: false,
    published_at: '2026-12-16T12:00:00Z',
    assets: [{ name: `TeXforge-${tag.slice(1)}-arm64.dmg`, browser_download_url: `${RELEASES_PAGE}/download/${tag}/TeXforge-${tag.slice(1)}-arm64.dmg`, size: 125766931, digest: `sha256:${'ab'.repeat(32)}`, content_type: 'application/x-apple-diskimage' }],
    body: 'What changed.',
    ...extra,
  });

describe('versions', () => {
  it('are read as semantic versions, with or without a v', () => {
    expect(parseVersion('0.5.1')).toEqual({ major: 0, minor: 5, patch: 1, pre: [] });
    expect(parseVersion('v0.1.0-beta.4')).toEqual({ major: 0, minor: 1, patch: 0, pre: ['beta', 4] });
    expect(parseVersion('1.0.0+build.7')).toEqual({ major: 1, minor: 0, patch: 0, pre: [] });
    for (const bad of ['', '0.5', '01.2.3', '0.5.1-', '0.5.1-01', 'latest', '1.2.3.4', 'v 1.2.3']) expect(parseVersion(bad), bad).toBeNull();
  });

  it('are ordered as semantic versioning orders them', () => {
    const ordered = [
      '0.1.0-beta.4',
      '0.1.0-beta.10',
      '0.1.0',
      '0.5.0',
      '0.5.1',
      '0.10.0',
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
      '2.0.0',
    ];
    for (let i = 0; i < ordered.length; i++) {
      for (let j = 0; j < ordered.length; j++) {
        expect(Math.sign(compareVersionText(ordered[i]!, ordered[j]!)!), `${ordered[i]} vs ${ordered[j]}`).toBe(Math.sign(i - j));
      }
    }
    expect(compareVersionText('1.0.0+a', '1.0.0+b')).toBe(0);
    expect(compareVersionText('1.0.0', 'nonsense')).toBeNull();
  });
});

describe('GitHub’s answer', () => {
  it('a release: its version and its page', () => {
    expect(readRelease(200, release('v0.5.2'))).toEqual({
      kind: 'release',
      version: '0.5.2',
      page: `${RELEASES_PAGE}/tag/v0.5.2`,
      prerelease: false,
      draft: false,
      tag: 'v0.5.2',
      assets: [{ name: 'TeXforge-0.5.2-arm64.dmg', url: `${RELEASES_PAGE}/download/v0.5.2/TeXforge-0.5.2-arm64.dmg`, size: 125766931, digest: `sha256:${'ab'.repeat(32)}` }],
    });
    expect(readRelease(200, release('v0.6.0-beta.1', { prerelease: true }))).toMatchObject({ version: '0.6.0-beta.1', prerelease: true });
  });

  it('its files: those with a name, an address and a size; the digest when there is one', () => {
    const assets = [
      { name: 'a.dmg', browser_download_url: 'https://x/a.dmg', size: 10, digest: 'sha256:00' },
      { name: 'b.dmg', browser_download_url: 'https://x/b.dmg', size: 20, digest: null },
      { name: 'c.dmg', browser_download_url: 'https://x/c.dmg', size: '30' },
      { name: 'd.dmg', size: 40 },
      null,
      'e.dmg',
    ];
    expect(readRelease(200, release('v0.5.2', { assets }))).toMatchObject({
      assets: [
        { name: 'a.dmg', url: 'https://x/a.dmg', size: 10, digest: 'sha256:00' },
        { name: 'b.dmg', url: 'https://x/b.dmg', size: 20, digest: null },
      ],
    });
    expect(readRelease(200, release('v0.5.2', { assets: 'none' }))).toMatchObject({ assets: [] });
  });

  it('a page anywhere but the repository’s releases is not used', () => {
    for (const html_url of ['https://example.com/TeXforge/releases/tag/v0.5.2', 'javascript:alert(1)', `${RELEASES_PAGE}evil/x`, 42]) {
      expect(readRelease(200, release('v0.5.2', { html_url }))).toMatchObject({ page: RELEASES_PAGE });
    }
  });

  it('anything else is unexpected, and says why', () => {
    expect(readRelease(404, '{"message":"Not Found"}')).toEqual({ kind: 'unexpected', why: 'no-release' });
    expect(readRelease(403, '{"message":"API rate limit exceeded"}')).toEqual({ kind: 'unexpected', why: 'limited' });
    expect(readRelease(429, '')).toEqual({ kind: 'unexpected', why: 'limited' });
    expect(readRelease(502, '<html>')).toEqual({ kind: 'unexpected', why: 'unavailable' });
    expect(readRelease(301, '')).toEqual({ kind: 'unexpected', why: 'unreadable' });
    for (const body of ['<html>', 'null', '[]', '{}', release('latest'), release('v0.5')]) expect(readRelease(200, body), body).toEqual({ kind: 'unexpected', why: 'unreadable' });
  });
});

describe('what the answer means', () => {
  const r = (tag: string, extra: Record<string, unknown> = {}) => readRelease(200, release(tag, extra));

  it('a newer release is offered; the same or an older one is not', () => {
    expect(decide('0.5.1', r('v0.5.2'))).toEqual({
      kind: 'newer',
      latest: '0.5.2',
      current: '0.5.1',
      page: `${RELEASES_PAGE}/tag/v0.5.2`,
      tag: 'v0.5.2',
      assets: [{ name: 'TeXforge-0.5.2-arm64.dmg', url: `${RELEASES_PAGE}/download/v0.5.2/TeXforge-0.5.2-arm64.dmg`, size: 125766931, digest: `sha256:${'ab'.repeat(32)}` }],
    });
    expect(decide('0.5.1', r('v0.5.1'))).toEqual({ kind: 'current', latest: '0.5.1', current: '0.5.1' });
    expect(decide('0.6.0-beta.1', r('v0.5.1'))).toEqual({ kind: 'current', latest: '0.5.1', current: '0.6.0-beta.1' });
    // a release after the pre-release one has
    expect(decide('0.1.0-beta.4', r('v0.1.0'))).toMatchObject({ kind: 'newer', latest: '0.1.0' });
  });

  it('a draft is never offered, nor a pre-release to someone on a release', () => {
    expect(decide('0.5.1', r('v0.6.0', { draft: true }))).toEqual({ kind: 'current', latest: null, current: '0.5.1' });
    expect(decide('0.5.1', r('v0.6.0-beta.1', { prerelease: true }))).toEqual({ kind: 'current', latest: null, current: '0.5.1' });
    expect(decide('0.6.0-beta.1', r('v0.6.0-beta.2', { prerelease: true }))).toMatchObject({ kind: 'newer', latest: '0.6.0-beta.2' });
  });

  it('no connection, or an unexpected answer, is said as such', () => {
    expect(decide('0.5.1', 'offline')).toEqual({ kind: 'offline' });
    expect(decide('0.5.1', readRelease(403, ''))).toEqual({ kind: 'unexpected', why: 'limited' });
  });

  it('the dialogs', () => {
    const o: UpdateOutcome = { kind: 'newer', latest: '0.5.2', current: '0.5.1', page: RELEASES_PAGE, tag: 'v0.5.2', assets: [] };
    // Windows and Linux: the release page, as ever
    expect(updateDialog(o)).toMatchObject({ message: 'TeXforge 0.5.2 is available. You have 0.5.1.', buttons: ['Open Release Page', 'Later'], defaultId: 0, cancelId: 1 });
    expect(updateDialog(o, { download: false })).toEqual(updateDialog(o));
    expect([0, 1, 7].map((i) => newerButton(false, i))).toEqual(['page', 'later', 'later']);
    // a Mac: Download and Open first, the default; Later cancels
    expect(updateDialog(o, { download: true })).toMatchObject({ message: 'TeXforge 0.5.2 is available. You have 0.5.1.', buttons: ['Download and Open', 'Open Release Page', 'Later'], defaultId: 0, cancelId: 2 });
    expect(updateDialog(o, { download: true }).detail).toMatch(/Downloads folder/);
    expect([0, 1, 2, -1].map((i) => newerButton(true, i))).toEqual(['get', 'page', 'later', 'later']);
    expect(updateDialog({ kind: 'current', latest: '0.5.1', current: '0.5.1' })).toMatchObject({ message: 'TeXforge is up to date.', detail: 'You have 0.5.1, the latest version.', buttons: ['OK'] });
    expect(updateDialog({ kind: 'current', latest: '0.5.1', current: '0.6.0-beta.1' }).detail).toBe('You have 0.6.0-beta.1; the latest release is 0.5.1.');
    expect(updateDialog({ kind: 'offline' })).toMatchObject({ message: 'TeXforge could not reach GitHub to check for updates.', buttons: ['OK'] });
    for (const why of ['no-release', 'limited', 'unavailable', 'unreadable'] as const) {
      const d = updateDialog({ kind: 'unexpected', why });
      expect(d).toMatchObject({ message: 'TeXforge could not check for updates.', buttons: ['OK'] });
      expect(d.detail).toContain(RELEASES_PAGE);
      expect(d.detail).not.toMatch(/\b\d{3}\b|JSON|HTTP/);
    }
  });
});

describe('the setting', () => {
  it('is on by default, a boolean, and nothing else', () => {
    expect(defaultUserSettings().checkForUpdates).toBe(true);
    expect(sanitizeUserSettings({ checkForUpdates: false }).settings.checkForUpdates).toBe(false);
    const bad = sanitizeUserSettings({ checkForUpdates: 'no' });
    expect(bad.settings.checkForUpdates).toBe(true);
    expect(bad.problems).toEqual(['checkForUpdates']);
  });
});

describe('what is kept (updates.json)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tf-updates-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('the last check and a skipped version, read back; a file that is not right reads as nothing', async () => {
    const f = new UpdateStateFile(dir);
    expect(await f.load()).toEqual({});
    const t = Date.parse('2026-12-16T09:00:00Z');
    await Promise.all([f.update((s) => (s.lastCheck = t)), f.update((s) => (s.skipped = '0.5.2'))]);
    expect(await f.load()).toEqual({ lastCheck: t, skipped: '0.5.2' });
    expect(JSON.parse(await readFile(f.file, 'utf8'))).toEqual({ lastCheck: '2026-12-16T09:00:00.000Z', skipped: '0.5.2' });
    await writeFile(f.file, '{"lastCheck": "yesterday", "skipped": "latest"}');
    expect(await f.load()).toEqual({});
    await writeFile(f.file, 'not json');
    expect(await f.load()).toEqual({});
  });
});

describe('the automatic check', () => {
  const START = Date.parse('2026-12-16T09:00:00Z');
  const HOUR = 60 * 60 * 1000;

  /** A schedule on a fake clock, with what is kept in memory and a check that answers `answer`. */
  const harness = (o: { kept?: UpdateState; enabled?: boolean; windows?: boolean; answer?: UpdateOutcome } = {}) => {
    const t = {
      kept: { ...o.kept } as UpdateState,
      enabled: o.enabled ?? true,
      windows: o.windows ?? true,
      answer: o.answer ?? ({ kind: 'newer', latest: '0.5.2', current: '0.5.1', page: RELEASES_PAGE, tag: 'v0.5.2', assets: [] } as UpdateOutcome),
      checks: [] as number[],
      offers: [] as string[],
      schedule: null as unknown as UpdateSchedule,
    };
    t.schedule = new UpdateSchedule({
      enabled: () => t.enabled,
      canOffer: () => t.windows,
      state: {
        load: async () => ({ ...t.kept }),
        update: async (change) => {
          const s = { ...t.kept };
          change(s);
          t.kept = s;
        },
      },
      check: async () => {
        t.checks.push(Date.now());
        return t.answer;
      },
      offer: (u) => t.offers.push(u.latest),
    });
    return t;
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: START });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks first a little after the start, then about once a day while the app runs', async () => {
    const t = harness();
    t.schedule.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS - 1);
    expect(t.checks).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.checks).toEqual([START + FIRST_CHECK_MS]);
    expect(t.offers).toEqual(['0.5.2']);
    expect(t.kept.lastCheck).toBe(START + FIRST_CHECK_MS);
    // looks every hour, asks again only when a day has passed
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS - 1);
    expect(t.checks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS);
    expect(t.checks).toHaveLength(2);
    expect(t.checks[1]! - t.checks[0]!).toBeGreaterThanOrEqual(CHECK_INTERVAL_MS);
    expect(t.checks[1]! - t.checks[0]!).toBeLessThanOrEqual(CHECK_INTERVAL_MS + LOOK_EVERY_MS);
    // three days: three more, never two within a day
    await vi.advanceTimersByTimeAsync(3 * CHECK_INTERVAL_MS);
    expect(t.checks).toHaveLength(5);
    for (let i = 1; i < t.checks.length; i++) expect(t.checks[i]! - t.checks[i - 1]!).toBeGreaterThanOrEqual(CHECK_INTERVAL_MS);
    t.schedule.stop();
    await vi.advanceTimersByTimeAsync(3 * CHECK_INTERVAL_MS);
    expect(t.checks).toHaveLength(5);
  });

  it('not more than once a day across restarts', async () => {
    const t = harness({ kept: { lastCheck: START - 2 * HOUR } });
    t.schedule.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS);
    expect(t.checks).toEqual([]);
    expect(await t.schedule.look()).toBe('not-due');
    // due 24 h after the last check: asked at the first hourly look after that
    await vi.advanceTimersByTimeAsync(22 * HOUR - FIRST_CHECK_MS - 1);
    expect(t.checks).toEqual([]);
    await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS + 1);
    expect(t.checks).toHaveLength(1);
    t.schedule.stop();
    // a check that is due when the app starts is made at the first look
    const u = harness({ kept: { lastCheck: START - 25 * HOUR } });
    u.schedule.start();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS);
    expect(u.checks).toHaveLength(1);
    u.schedule.stop();
  });

  it('a clock set back does not stop the checks', async () => {
    const t = harness({ kept: { lastCheck: START + 30 * 24 * HOUR } });
    expect(await t.schedule.look()).toBe('newer');
    expect(t.kept.lastCheck).toBe(START);
  });

  it('a skipped version is not offered again; a later one is', async () => {
    const t = harness({ kept: { skipped: '0.5.2' } });
    expect(await t.schedule.look()).toBe('skipped');
    expect(t.checks).toHaveLength(1);
    expect(t.offers).toEqual([]);
    vi.advanceTimersByTime(CHECK_INTERVAL_MS);
    t.answer = { kind: 'newer', latest: '0.5.3', current: '0.5.1', page: RELEASES_PAGE, tag: 'v0.5.3', assets: [] };
    expect(await t.schedule.look()).toBe('newer');
    expect(t.offers).toEqual(['0.5.3']);
  });

  it('turned off, it makes no request and keeps nothing; turned on again, it asks at the next look', async () => {
    const t = harness({ enabled: false });
    t.schedule.start();
    await vi.advanceTimersByTimeAsync(5 * CHECK_INTERVAL_MS);
    expect(t.checks).toEqual([]);
    expect(t.kept).toEqual({});
    t.enabled = true;
    await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS);
    expect(t.checks).toHaveLength(1);
    t.schedule.stop();
  });

  it('with no window to tell, it waits for one before asking', async () => {
    const t = harness({ windows: false });
    expect(await t.schedule.look()).toBe('no-window');
    expect(t.checks).toEqual([]);
    expect(t.kept).toEqual({});
    t.windows = true;
    expect(await t.schedule.look()).toBe('newer');
  });

  it('says nothing when up to date, offline or puzzled, and each counts as the day’s check', async () => {
    for (const answer of [{ kind: 'current', latest: '0.5.1', current: '0.5.1' }, { kind: 'offline' }, { kind: 'unexpected', why: 'limited' }] as UpdateOutcome[]) {
      const t = harness({ answer });
      expect(await t.schedule.look()).toBe(answer.kind);
      expect(t.offers).toEqual([]);
      expect(t.kept.lastCheck).toBe(START);
      expect(await t.schedule.look()).toBe('not-due');
      expect(t.checks).toHaveLength(1);
    }
  });

  it('one look at a time', async () => {
    const t = harness();
    const [a, b] = await Promise.all([t.schedule.look(), t.schedule.look()]);
    expect([a, b].sort()).toEqual(['busy', 'newer']);
    expect(t.checks).toHaveLength(1);
  });
});

describe('the window told', () => {
  interface W {
    id: string;
    project: boolean;
    ready: boolean;
  }
  const w = (id: string, project: boolean, ready = true): W => ({ id, project, ready });
  const pick = (focused: W | null, all: W[]): string | null => noticeWindow(focused, all, { hasProject: (x) => x.project, ready: (x) => x.ready })?.id ?? null;
  const welcome = w('welcome', false);
  const paper = w('paper', true);

  it('the focused window, the welcome screen included', () => {
    expect(pick(welcome, [welcome, paper])).toBe('welcome');
    expect(pick(paper, [welcome, paper])).toBe('paper');
  });

  it('the help or the palette focused (no window of the app): a project’s window, else the welcome screen', () => {
    expect(pick(null, [welcome, paper])).toBe('paper');
    expect(pick(null, [welcome])).toBe('welcome');
  });

  it('only a window whose page is ready; none at all: nobody, and the check waits', () => {
    const loading = w('loading', true, false);
    expect(pick(loading, [loading, welcome])).toBe('welcome');
    expect(pick(null, [loading])).toBeNull();
    expect(pick(null, [])).toBeNull();
  });
});
