/**
 * Check for Updates (the TeXforge menu on macOS, the Help menu elsewhere) and the automatic check
 * (the user setting `checkForUpdates`, on by default): whether GitHub has a newer release than the
 * version running; and, on a Mac, Download and Open for it. update-check.ts and
 * update-download.ts have the parts without Electron, update-fetch.ts the download, update-verify.ts
 * the checks by codesign and spctl.
 *
 * The check is one GET of GitHub's public API for the repository's latest release, with a
 * User-Agent naming only the app and its version, from a session of its own kept in memory: no
 * cookies, no cache, nothing about the user or their projects.
 *
 * - The command asks at once and answers in a dialog: a newer version (on a Mac Download and
 *   Open, the default, then Open Release Page and Later; elsewhere Open Release Page and Later),
 *   up to date, or what failed.
 * - The automatic check asks a little after the start, then at most once a day (update-check.ts
 *   `UpdateSchedule`), whatever is open; it says nothing unless a newer version is out, and then
 *   shows a notice in the focused window (the welcome screen too), with Download and Open (a Mac),
 *   the release page and Skip This Version, so that typing is not interrupted. With no window at
 *   all it waits for one.
 *
 * Download and Open runs only when the user presses it, one download at a time: the disk image
 * for this Mac is saved in the Downloads folder as `<name>.part`, its size and SHA-256 checked
 * against GitHub's answer, its signature judged (notarised, and by the running app's own team),
 * and only then named and opened in the Finder (`shell.openPath`). TeXforge copies, replaces and
 * quits nothing itself; the notice says what to do. A failed check deletes the file and offers the
 * release page. A second Check for Updates… during a download shows its progress; quitting
 * cancels it and deletes the partial file.
 *
 * The network: the windows' session refuses every request (main.ts `lockDown`); this one, the
 * update session, is main's own (no page ever uses it) and has a lock of its own
 * (update-download.ts `UpdateNetworkLock`): GitHub's latest release, and, only while a download
 * the user started runs, that download's address and GitHub's redirect to its asset hosts.
 *
 * Headless (the tests) nothing reaches GitHub: the check is answered by the test seam
 * `texforgeUpdateSeam` on main's global object (in the style of prompt.ts), or else as if there
 * were no connection; a download goes only to the server `texforgeUpdateTest.server` names (else
 * it fails as if offline), into `texforgeUpdateTest.downloads` (else a folder in the user data,
 * never the Downloads folder), with the machine and the signature's facts the hook may give; and
 * the schedule does not run by itself: a test makes one look with `texforgeUpdateLook`.
 */

import { unlinkSync } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';

import { app, ipcMain, session, shell, type BrowserWindow, type Session } from 'electron';

import { INVOKE, type UpdateChoice, type UpdateDownloadState } from '../shared/api.ts';
import { ask } from './prompt.ts';
import type { UserSettingsStore } from './settings.ts';
import { decide, newerButton, noticeWindow, readRelease, RELEASES_API, UpdateSchedule, updateDialog, UpdateStateFile, type LookResult, type UpdateOutcome } from './update-check.ts';
import {
  ASSET_ORIGINS,
  canDownload,
  chooseAsset,
  deletedAfter,
  failureWords,
  finishPart,
  judgeSignature,
  reservePart,
  UpdateNetworkLock,
  type Assessment,
  type DownloadFailure,
  type Machine,
  type TeamFact,
} from './update-download.ts';
import { downloadTo } from './update-fetch.ts';
import { machineNow, markQuarantined, signatureFacts } from './update-verify.ts';
import type { WindowManager, WindowRecord } from './windows.ts';

/** What GitHub answered, or 'offline' when there was no answer at all. */
export type UpdateReply = { status: number; body: string } | 'offline';
/** The test seam for the request. */
export type UpdateSeam = (url: string, headers: Readonly<Record<string, string>>) => UpdateReply | Promise<UpdateReply>;

/** The test hook for Download and Open (headless only). */
export interface UpdateTestHook {
  /** The folder downloads go to. */
  downloads?: string;
  /** A local server standing in for github.com and its asset host (`http://127.0.0.1:PORT`). */
  server?: string;
  machine?: Machine;
  /** The signature's facts, faked. */
  signature?: (dmg: string) => { running: TeamFact; assess: Assessment; image: TeamFact } | Promise<{ running: TeamFact; assess: Assessment; image: TeamFact }>;
  /** Nothing for this long is a stalled download (default a minute). */
  idleMs?: number;
}

interface Hooks {
  texforgeUpdateSeam?: UpdateSeam;
  texforgeUpdateLook?: () => Promise<LookResult>;
  texforgeUpdateTest?: UpdateTestHook;
}

export interface UpdatesContext {
  windows: WindowManager;
  settings: UserSettingsStore;
  /** The app's data folder: `updates.json` keeps the last automatic check and a skipped version. */
  dir: string;
  version: string;
  headless: boolean;
  /**
   * Run the automatic check: in a packaged app. A development run's version is the workspace's
   * placeholder (0.0.0), which every release would be newer than.
   */
  automatic: boolean;
  /** Offer Download and Open (default: on a Mac, update-download.ts `canDownload`). */
  download?: boolean;
}

export interface Updates {
  /** Check for Updates…: ask now, and say what was found in a dialog over `win`. */
  checkNow(win: BrowserWindow | null): Promise<void>;
}

/** An answer this long is not GitHub's release (theirs are a few tens of kilobytes). */
const MAX_ANSWER = 4_000_000;
const TIMEOUT_MS = 20_000;
/** The update session: main's own, in memory (see the top of this file). */
const PARTITION = 'texforge-updates';

type Newer = Extract<UpdateOutcome, { kind: 'newer' }>;

/** The one download running. */
interface Running {
  version: string;
  page: string;
  abort: AbortController;
  /** Its `.part`, once made: deleted if it does not end well. */
  part: string | null;
  /** The window showing its notice. */
  record: WindowRecord | null;
  state: UpdateDownloadState;
}

/** The update session with its lock, made once. */
function updateSession(lock: UpdateNetworkLock): Session {
  const ses = session.fromPartition(PARTITION, { cache: false });
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => callback({ cancel: !lock.allows(details.url, details.method) }));
  return ses;
}

export function registerUpdates(ctx: UpdatesContext): Updates {
  const { windows, settings, version, headless } = ctx;
  const offerDownload = ctx.download ?? canDownload(process.platform);
  const state = new UpdateStateFile(ctx.dir);
  /** Each version offered (in a notice or the dialog): the window answers with the version only. */
  const offered = new Map<string, Newer>();
  const lock = new UpdateNetworkLock();
  const ses = updateSession(lock);
  const hook = (): UpdateTestHook => (headless ? ((globalThis as Hooks).texforgeUpdateTest ?? {}) : {});
  const userAgent = `TeXforge/${version}`;

  const request = async (): Promise<UpdateReply> => {
    const headers = { 'User-Agent': userAgent, Accept: 'application/vnd.github+json' };
    if (headless) {
      const seam = (globalThis as Hooks).texforgeUpdateSeam;
      return seam ? await seam(RELEASES_API, headers) : 'offline';
    }
    // the same Accept-Language for everyone: Chromium would otherwise send the user's languages
    ses.setUserAgent(headers['User-Agent'], 'en');
    try {
      const res = await ses.fetch(RELEASES_API, { headers, credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
      const body = await res.text();
      return { status: res.status, body: body.length > MAX_ANSWER ? '' : body };
    } catch {
      return 'offline';
    }
  };

  const check = async (): Promise<UpdateOutcome> => {
    const reply = await request();
    return decide(version, reply === 'offline' ? 'offline' : readRelease(reply.status, reply.body));
  };

  // The notice goes to the focused window, a project's or the welcome screen (when the help or
  // the palette has the focus, the first project window, else the first window): update-check.ts
  // `noticeWindow`. A page still loading would not hear it.
  const ready = (r: WindowRecord): boolean => !r.win.isDestroyed() && !r.win.webContents.isLoading();
  const target = () => noticeWindow(windows.focused(), windows.all(), { hasProject: (r) => r.project !== null, ready });

  // ------------------------------------------------------------ Download and Open

  let running: Running | null = null;
  /** The last image saved, for Show in Finder. */
  let saved: { version: string; file: string } | null = null;

  /** Send the download's state to its window: when its page is still loading, once it has loaded. */
  const deliver = (d: Running): void => {
    let r = d.record;
    if (!r || r.win.isDestroyed()) r = d.record = target() ?? windows.all().find((w) => !w.win.isDestroyed()) ?? null;
    if (!r) return;
    if (ready(r)) windows.send(r, 'update-download', d.state);
    else {
      const rec = r;
      rec.win.webContents.once('did-finish-load', () => {
        if (d.record === rec) windows.send(rec, 'update-download', d.state);
      });
    }
  };
  const tell = (d: Running, s: UpdateDownloadState): void => {
    d.state = s;
    deliver(d);
  };
  /** Show the download's notice in `record` (a second Check for Updates…, a second press). */
  const showIn = (d: Running, record: WindowRecord | null): void => {
    if (record && record !== d.record) {
      if (d.record && !d.record.win.isDestroyed()) windows.send(d.record, 'update-download', { phase: 'gone' });
      d.record = record;
    }
    deliver(d);
  };
  /** A record for a download started with no window at all (the menu with every window closed). */
  const someWindow = (record: WindowRecord | null): WindowRecord => record ?? target() ?? windows.all()[0] ?? windows.create();

  const downloadsDir = async (): Promise<string> => {
    const dir = headless ? (hook().downloads ?? path.join(ctx.dir, 'test-downloads')) : app.getPath('downloads');
    await mkdir(dir, { recursive: true });
    return dir;
  };

  const getImage = async (o: Newer, from: WindowRecord | null): Promise<void> => {
    if (running) return showIn(running, from);
    const d: Running = { version: o.latest, page: o.page, abort: new AbortController(), part: null, record: someWindow(from), state: { phase: 'downloading', version: o.latest, received: 0, total: 0 } };
    running = d;
    const fail = async (why: DownloadFailure, name: string): Promise<void> => {
      if (d.part) await unlink(d.part).catch(() => undefined);
      tell(d, { phase: 'failed', version: d.version, reason: failureWords(why, name), deleted: deletedAfter(why) && d.part !== null });
    };
    const cancelled = async (): Promise<boolean> => {
      if (!d.abort.signal.aborted) return false;
      if (d.part) await unlink(d.part).catch(() => undefined);
      tell(d, { phase: 'gone' });
      return true;
    };
    try {
      const machine = hook().machine ?? (await machineNow());
      const image = chooseAsset({ version: o.latest, tag: o.tag, assets: o.assets }, machine);
      if (image.kind === 'none') return await fail(image.why, image.name);
      tell(d, { phase: 'downloading', version: d.version, received: 0, total: image.size });
      const dir = await downloadsDir().catch(() => null);
      const reserved = dir ? await reservePart(dir, image.name).catch(() => null) : null;
      if (!dir || !reserved) return await fail('disk', image.name);
      d.part = reserved.part;
      if (await cancelled()) return void (await reserved.handle.close().catch(() => undefined));
      // The address: GitHub's, or the test's server in its place (headless, where GitHub is never asked).
      const server = hook().server;
      if (headless && !server) {
        await reserved.handle.close().catch(() => undefined);
        return await fail('network', image.name);
      }
      const route = headless && server ? { start: image.url.replace(/^https:\/\/github\.com/, server), origins: [new URL(server).origin] } : { start: image.url, origins: ASSET_ORIGINS };
      const close = lock.open(route);
      let result;
      try {
        result = await downloadTo({
          session: ses,
          route,
          size: image.size,
          sha256: image.sha256,
          handle: reserved.handle,
          userAgent,
          signal: d.abort.signal,
          idleMs: hook().idleMs,
          onProgress: (received) => tell(d, { phase: 'downloading', version: d.version, received, total: image.size }),
        });
      } finally {
        close();
      }
      if (await cancelled()) return;
      if (!result.ok) return await fail(result.why === 'cancelled' ? 'network' : result.why, image.name);

      tell(d, { phase: 'checking', version: d.version });
      const fake = hook().signature;
      const facts = fake
        ? (() => {
            const f = Promise.resolve(fake(reserved.part));
            return { running: async () => (await f).running, assess: async () => (await f).assess, image: async () => (await f).image };
          })()
        : signatureFacts(reserved.part);
      const verdict = await judgeSignature(facts).catch(() => ({ ok: false as const, failed: 'signature' as const }));
      if (await cancelled()) return;
      if (!verdict.ok) return await fail(verdict.failed, image.name);

      const file = await finishPart(dir, reserved).catch(() => null);
      if (!file) return await fail('disk', image.name);
      d.part = null;
      saved = { version: d.version, file };
      // Marked as downloaded, as a browser marks it, so that macOS checks the new TeXforge and asks
      // once when it is first opened; a mark that cannot be set does not stop the opening.
      await markQuarantined(file).catch(() => false);
      const error = await shell.openPath(file).catch(() => 'not opened');
      tell(d, { phase: 'saved', version: d.version, name: path.basename(file), opened: error === '', unchecked: verdict.skipped });
    } catch {
      await fail('disk', `TeXforge-${d.version}.dmg`);
    } finally {
      if (running === d) running = null;
    }
  };

  // Quitting during a download stops it and deletes the partial file (synchronously: the process is going).
  app.on('will-quit', () => {
    const d = running;
    if (!d) return;
    d.abort.abort();
    if (d.part) {
      try {
        unlinkSync(d.part);
      } catch {
        // gone already
      }
    }
  });

  // ------------------------------------------------------------ the schedule

  const schedule = new UpdateSchedule({
    enabled: () => settings.get().checkForUpdates,
    canOffer: () => target() !== null,
    state,
    check,
    offer: (o) => {
      const r = target();
      if (!r) return;
      if (running?.version === o.latest) return;
      offered.set(o.latest, o);
      windows.send(r, 'update-available', { version: o.latest, current: o.current, download: offerDownload });
    },
  });
  if (headless) (globalThis as Hooks).texforgeUpdateLook = () => schedule.look();
  else if (ctx.automatic) schedule.start();

  // The notices' buttons: only for a version this process offered or is downloading.
  ipcMain.handle(INVOKE.updatesAnswer, async (event, v: unknown, choice: unknown) => {
    const record = windows.fromSender(event.sender, event.senderFrame?.url);
    if (!record) throw new Error('refused: the request did not come from a TeXforge window');
    if (typeof v !== 'string') return false;
    const o = offered.get(v);
    switch (choice as UpdateChoice) {
      case 'page': {
        const page = o?.page ?? (running?.version === v ? running.page : undefined);
        if (!page) return false;
        await shell.openExternal(page);
        return true;
      }
      case 'get':
        if (!o || !offerDownload) return false;
        void getImage(o, record);
        return true;
      case 'skip':
        if (!o) return false;
        await state.update((s) => (s.skipped = v));
        return true;
      case 'cancel':
        if (running?.version !== v) return false;
        running.abort.abort();
        return true;
      case 'reveal':
        if (saved?.version !== v) return false;
        shell.showItemInFolder(saved.file);
        return true;
      default:
        return false;
    }
  });

  let checking = false;
  return {
    async checkNow(win) {
      const record = win ? (windows.all().find((r) => r.win === win) ?? null) : null;
      // a download running: show its progress here rather than ask again
      if (running) return showIn(running, record ?? running.record);
      if (checking) return;
      checking = true;
      try {
        const outcome = await check();
        const answer = await ask(headless, 'update', win, updateDialog(outcome, { download: offerDownload }));
        if (outcome.kind !== 'newer') return;
        offered.set(outcome.latest, outcome);
        const button = newerButton(offerDownload, answer);
        if (button === 'page') await shell.openExternal(outcome.page);
        else if (button === 'get') void getImage(outcome, record);
      } finally {
        checking = false;
      }
    },
  };
}
