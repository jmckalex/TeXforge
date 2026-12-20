/**
 * Whether a newer TeXforge has been released: the parts without Electron (main/updates.ts makes
 * the request, shows the answer and runs the schedule in the app). Pure functions for versions,
 * GitHub's answer and what to say about it; the automatic check's schedule; the file that keeps
 * the time of the last automatic check and the version the user chose to skip.
 *
 * The one request is GitHub's public API for the repository's latest release. Its answer is
 * GitHub's own choice of the newest release that is neither a draft nor a pre-release.
 */

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { atomicWrite } from './files.ts';
import type { PromptOptions } from './prompt.ts';

export const RELEASES_API = 'https://api.github.com/repos/jmckalex/TeXforge/releases/latest';
/** The releases' page; a release's own page is under it, and nothing else is opened. */
export const RELEASES_PAGE = 'https://github.com/jmckalex/TeXforge/releases';

// ---------------------------------------------------------------- versions

export interface Version {
  major: number;
  minor: number;
  patch: number;
  /** Pre-release identifiers (`beta.4` → ['beta', 4]); empty for a release. */
  pre: Array<string | number>;
}

const IDENT = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const SEMVER = new RegExp(`^v?(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(${IDENT}(?:\\.${IDENT})*))?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);

/** A semantic version (2.0.0), with or without a leading `v` as in a tag; build metadata is dropped. */
export function parseVersion(text: string): Version | null {
  const m = SEMVER.exec(text.trim());
  if (!m) return null;
  const [major, minor, patch] = [m[1], m[2], m[3]].map(Number) as [number, number, number];
  if (![major, minor, patch].every(Number.isSafeInteger)) return null;
  const pre = m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [];
  return { major, minor, patch, pre };
}

/** Semantic versioning's precedence: negative if `a` comes before `b`, 0 if equal, positive after. */
export function compareVersions(a: Version, b: Version): number {
  for (const k of ['major', 'minor', 'patch'] as const) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  // a pre-release comes before its release
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i]!;
    const y = b.pre[i]!;
    if (x === y) continue;
    // numeric identifiers come before alphanumeric ones
    if (typeof x === 'number' && typeof y === 'number') return x < y ? -1 : 1;
    if (typeof x === 'number') return -1;
    if (typeof y === 'number') return 1;
    return x < y ? -1 : 1;
  }
  return a.pre.length === b.pre.length ? 0 : a.pre.length < b.pre.length ? -1 : 1;
}

/** `compareVersions` on text; null if either is not a version. */
export function compareVersionText(a: string, b: string): number | null {
  const x = parseVersion(a);
  const y = parseVersion(b);
  return x && y ? compareVersions(x, y) : null;
}

// ---------------------------------------------------------------- GitHub's answer

/** Why an answer was not one to act on. */
export type UnexpectedWhy = 'no-release' | 'limited' | 'unavailable' | 'unreadable';

/**
 * A file attached to a release, as GitHub's API describes it (update-download.ts chooses among
 * them): its name, `browser_download_url`, `size` in bytes and `digest` (`sha256:…`, null when
 * GitHub gives none). Read as given: nothing here is trusted until update-download.ts checks it.
 */
export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
  digest: string | null;
}

export type ReleaseAnswer =
  | { kind: 'release'; version: string; page: string; prerelease: boolean; draft: boolean; tag: string; assets: ReleaseAsset[] }
  | { kind: 'unexpected'; why: UnexpectedWhy };

/** More than this many files is not one of TeXforge's releases (each has two disk images). */
const MAX_ASSETS = 100;

/** The release's files that have the four fields, each of the right type; the rest are left out. */
function readAssets(raw: unknown): ReleaseAsset[] {
  if (!Array.isArray(raw)) return [];
  const out: ReleaseAsset[] = [];
  for (const a of raw.slice(0, MAX_ASSETS)) {
    if (typeof a !== 'object' || a === null) continue;
    const r = a as Record<string, unknown>;
    if (typeof r.name !== 'string' || typeof r.browser_download_url !== 'string' || typeof r.size !== 'number') continue;
    out.push({ name: r.name, url: r.browser_download_url, size: r.size, digest: typeof r.digest === 'string' ? r.digest : null });
  }
  return out;
}

/** What GitHub said, from the response's status and text. */
export function readRelease(status: number, text: string): ReleaseAnswer {
  if (status === 404) return { kind: 'unexpected', why: 'no-release' };
  if (status === 403 || status === 429) return { kind: 'unexpected', why: 'limited' };
  if (status >= 500) return { kind: 'unexpected', why: 'unavailable' };
  if (status !== 200) return { kind: 'unexpected', why: 'unreadable' };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { kind: 'unexpected', why: 'unreadable' };
  }
  if (typeof body !== 'object' || body === null) return { kind: 'unexpected', why: 'unreadable' };
  const r = body as Record<string, unknown>;
  const v = typeof r.tag_name === 'string' ? parseVersion(r.tag_name) : null;
  if (!v) return { kind: 'unexpected', why: 'unreadable' };
  const version = `${v.major}.${v.minor}.${v.patch}${v.pre.length ? `-${v.pre.join('.')}` : ''}`;
  // the release's own page if it is one of the repository's; otherwise the list of releases
  const page = typeof r.html_url === 'string' && r.html_url.startsWith(`${RELEASES_PAGE}/`) && !/[\s"'<>\\]/.test(r.html_url) ? r.html_url : RELEASES_PAGE;
  return { kind: 'release', version, page, prerelease: r.prerelease === true, draft: r.draft === true, tag: r.tag_name as string, assets: readAssets(r.assets) };
}

export type UpdateOutcome =
  /** `tag` and `assets`: the release's, for Download and Open (update-download.ts). */
  | { kind: 'newer'; latest: string; current: string; page: string; tag: string; assets: ReleaseAsset[] }
  /** `latest`: the newest release, when there is one to name (it may be older than a test build). */
  | { kind: 'current'; latest: string | null; current: string }
  | { kind: 'offline' }
  | { kind: 'unexpected'; why: UnexpectedWhy };

/** What the answer means for the version running. A draft is never offered, nor a pre-release to someone on a release. */
export function decide(current: string, answer: ReleaseAnswer | 'offline'): UpdateOutcome {
  if (answer === 'offline') return { kind: 'offline' };
  if (answer.kind === 'unexpected') return answer;
  const mine = parseVersion(current);
  const theirs = parseVersion(answer.version);
  if (!mine || !theirs) return { kind: 'unexpected', why: 'unreadable' };
  if (answer.draft || (answer.prerelease && mine.pre.length === 0)) return { kind: 'current', latest: null, current };
  if (compareVersions(theirs, mine) > 0) return { kind: 'newer', latest: answer.version, current, page: answer.page, tag: answer.tag, assets: answer.assets };
  return { kind: 'current', latest: answer.version, current };
}

/** The buttons of the dialog for a newer version, by what each does (`updateDialog`). */
export type NewerButton = 'get' | 'page' | 'later';

/** Which button of the dialog for a newer version was pressed, from its index. */
export function newerButton(download: boolean, index: number): NewerButton {
  const order: NewerButton[] = download ? ['get', 'page', 'later'] : ['page', 'later'];
  return order[index] ?? 'later';
}

/**
 * The dialog for Check for Updates…. For `newer` on a Mac (`download`, update-download.ts
 * `canDownload`), Download and Open first and the default, then Open Release Page and Later;
 * elsewhere Open Release Page and Later (`newerButton` reads the answer).
 */
export function updateDialog(o: UpdateOutcome, options: { download?: boolean } = {}): PromptOptions {
  const plain = (message: string, detail: string): PromptOptions => ({ type: 'info', message, detail, buttons: ['OK'], defaultId: 0, cancelId: 0 });
  switch (o.kind) {
    case 'newer':
      return options.download
        ? {
            type: 'info',
            message: `TeXforge ${o.latest} is available. You have ${o.current}.`,
            detail: 'Download and Open saves the disk image for this Mac in your Downloads folder, checks that it is the one released and that it is signed by TeXforge’s developer and notarised by Apple, and opens it. The release page has the disk images and what has changed.',
            buttons: ['Download and Open', 'Open Release Page', 'Later'],
            defaultId: 0,
            cancelId: 2,
          }
        : {
            type: 'info',
            message: `TeXforge ${o.latest} is available. You have ${o.current}.`,
            detail: 'The release page has the disk images and what has changed.',
            buttons: ['Open Release Page', 'Later'],
            defaultId: 0,
            cancelId: 1,
          };
    case 'current':
      return plain(
        'TeXforge is up to date.',
        o.latest === null || o.latest === o.current ? `You have ${o.current}, the latest version.` : `You have ${o.current}; the latest release is ${o.latest}.`,
      );
    case 'offline':
      return plain('TeXforge could not reach GitHub to check for updates.', 'Check your connection to the internet, then try again.');
    case 'unexpected': {
      const why = {
        'no-release': 'GitHub lists no release of TeXforge.',
        limited: 'GitHub limits how often it may be asked, and is not answering for the moment. Try again later.',
        unavailable: 'GitHub is not answering properly for the moment. Try again later.',
        unreadable: 'GitHub’s answer was not one TeXforge understands.',
      }[o.why];
      return plain('TeXforge could not check for updates.', `${why} The releases are listed at ${RELEASES_PAGE}.`);
    }
  }
}

// ---------------------------------------------------------------- what is kept

export interface UpdateState {
  /** When the automatic check last asked (ms since the epoch). */
  lastCheck?: number;
  /** The version the user chose to skip: the automatic check offers only later ones. */
  skipped?: string;
}

export const UPDATE_STATE_FILE = 'updates.json';

/** `updates.json` in the app's data folder; writes are serialised. */
export class UpdateStateFile {
  readonly file: string;
  #writing: Promise<void> = Promise.resolve();

  constructor(dir: string) {
    this.file = path.join(dir, UPDATE_STATE_FILE);
  }

  async load(): Promise<UpdateState> {
    await this.#writing.catch(() => undefined);
    return this.#read();
  }

  /** Change what is kept, from what the file holds now. */
  update(change: (s: UpdateState) => void): Promise<void> {
    const next = this.#writing.catch(() => undefined).then(async () => {
      const s = await this.#read();
      change(s);
      const out = { ...(s.lastCheck !== undefined ? { lastCheck: new Date(s.lastCheck).toISOString() } : {}), ...(s.skipped ? { skipped: s.skipped } : {}) };
      await mkdir(path.dirname(this.file), { recursive: true });
      await atomicWrite(this.file, new TextEncoder().encode(JSON.stringify(out, null, 2) + '\n'));
    });
    this.#writing = next;
    return next;
  }

  async #read(): Promise<UpdateState> {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(this.file, 'utf8'));
    } catch {
      return {};
    }
    const s: UpdateState = {};
    if (typeof raw !== 'object' || raw === null) return s;
    const r = raw as Record<string, unknown>;
    const t = typeof r.lastCheck === 'string' ? Date.parse(r.lastCheck) : NaN;
    if (Number.isFinite(t)) s.lastCheck = t;
    if (typeof r.skipped === 'string' && parseVersion(r.skipped)) s.skipped = r.skipped;
    return s;
  }
}

// ---------------------------------------------------------------- the automatic check

/**
 * The window the automatic check's notice goes to: the focused window of the app, else the first
 * with a project, else the first, the welcome screen included (it shows notices too, the owner's
 * decision); only one whose page is ready to hear it. Null with none: the check waits for a window.
 */
export function noticeWindow<W>(focused: W | null, all: readonly W[], o: { hasProject(w: W): boolean; ready(w: W): boolean }): W | null {
  if (focused !== null && o.ready(focused)) return focused;
  const ready = all.filter((w) => o.ready(w));
  return ready.find((w) => o.hasProject(w)) ?? ready[0] ?? null;
}

/** The first automatic check, after the start (so that it never slows the start). */
export const FIRST_CHECK_MS = 30_000;
/** At most one automatic check in this long, across restarts. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/**
 * How often the schedule looks whether a check is due. Time is read from the clock at each look,
 * so a computer that slept through the day checks at the next look after it wakes.
 */
export const LOOK_EVERY_MS = 60 * 60 * 1000;

export interface ScheduleOptions {
  /** The user setting `checkForUpdates`, read at each look. */
  enabled(): boolean;
  /** Whether there is a window to tell; with none the check waits for a later look. */
  canOffer(): boolean;
  state: Pick<UpdateStateFile, 'load' | 'update'>;
  check(): Promise<UpdateOutcome>;
  /** Tell the user that a newer version is out (without interrupting them). */
  offer(o: Extract<UpdateOutcome, { kind: 'newer' }>): void;
  now?: () => number;
}

/** What one look did (for the tests). */
export type LookResult = 'off' | 'busy' | 'no-window' | 'not-due' | 'skipped' | UpdateOutcome['kind'];

export class UpdateSchedule {
  readonly #o: ScheduleOptions;
  #first: ReturnType<typeof setTimeout> | null = null;
  #every: ReturnType<typeof setInterval> | null = null;
  #busy = false;

  constructor(options: ScheduleOptions) {
    this.#o = options;
  }

  /** A first look `FIRST_CHECK_MS` after now, then one every `LOOK_EVERY_MS`. */
  start(): void {
    if (this.#first || this.#every) return;
    this.#first = setTimeout(() => {
      this.#first = null;
      void this.look();
      this.#every = setInterval(() => void this.look(), LOOK_EVERY_MS);
    }, FIRST_CHECK_MS);
  }

  stop(): void {
    if (this.#first) clearTimeout(this.#first);
    if (this.#every) clearInterval(this.#every);
    this.#first = this.#every = null;
  }

  /** Check if the setting allows it, a window can be told, and no check was made in the last day. */
  async look(): Promise<LookResult> {
    if (!this.#o.enabled()) return 'off';
    if (this.#busy) return 'busy';
    if (!this.#o.canOffer()) return 'no-window';
    this.#busy = true;
    try {
      const now = (this.#o.now ?? Date.now)();
      const kept = await this.#o.state.load();
      // a last check in the future means the clock was set back: not a reason never to check again
      if (kept.lastCheck !== undefined && kept.lastCheck <= now && now - kept.lastCheck < CHECK_INTERVAL_MS) return 'not-due';
      // the time is kept before asking, so that a failure counts as a check too
      await this.#o.state.update((s) => (s.lastCheck = now));
      const outcome = await this.#o.check();
      if (outcome.kind !== 'newer') return outcome.kind;
      const skipped = (await this.#o.state.load()).skipped;
      const vsSkipped = skipped ? compareVersionText(outcome.latest, skipped) : null;
      if (vsSkipped !== null && vsSkipped <= 0) return 'skipped';
      this.#o.offer(outcome);
      return 'newer';
    } finally {
      this.#busy = false;
    }
  }
}
