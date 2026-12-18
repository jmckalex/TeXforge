/**
 * Check for Updates (the TeXforge menu on macOS, the Help menu elsewhere) and the automatic check
 * (the user setting `checkForUpdates`, on by default): whether GitHub has a newer release than the
 * version running. update-check.ts has the parts without Electron.
 *
 * The request is one GET of GitHub's public API for the repository's latest release, with a
 * User-Agent naming only the app and its version, from a session of its own kept in memory: no
 * cookies, no cache, nothing about the user or their projects. Nothing is downloaded or installed;
 * a newer version is offered as its release page, opened in the browser.
 *
 * - The command asks at once and answers in a dialog: a newer version (Open Release Page or
 *   Later), up to date, or what failed.
 * - The automatic check asks a little after the start, then at most once a day (update-check.ts
 *   `UpdateSchedule`), whatever is open; it says nothing unless a newer version is out, and then
 *   shows a notice in the focused window (the welcome screen too), with Download and Skip This
 *   Version, so that typing is not interrupted. With no window at all it waits for one.
 *
 * Headless (the tests) nothing reaches the network: the request is answered by the test seam
 * `texforgeUpdateSeam` on main's global object (in the style of prompt.ts), or else as if there
 * were no connection; and the schedule does not run by itself: a test makes one look with
 * `texforgeUpdateLook`.
 */

import { ipcMain, session, shell, type BrowserWindow } from 'electron';

import { INVOKE } from '../shared/api.ts';
import { ask } from './prompt.ts';
import type { UserSettingsStore } from './settings.ts';
import { decide, noticeWindow, readRelease, RELEASES_API, UpdateSchedule, updateDialog, UpdateStateFile, type LookResult, type UpdateOutcome } from './update-check.ts';
import type { WindowManager } from './windows.ts';

/** What GitHub answered, or 'offline' when there was no answer at all. */
export type UpdateReply = { status: number; body: string } | 'offline';
/** The test seam for the request. */
export type UpdateSeam = (url: string, headers: Readonly<Record<string, string>>) => UpdateReply | Promise<UpdateReply>;

interface Hooks {
  texforgeUpdateSeam?: UpdateSeam;
  texforgeUpdateLook?: () => Promise<LookResult>;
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
}

export interface Updates {
  /** Check for Updates…: ask now, and say what was found in a dialog over `win`. */
  checkNow(win: BrowserWindow | null): Promise<void>;
}

/** An answer this long is not GitHub's release (theirs are a few tens of kilobytes). */
const MAX_ANSWER = 4_000_000;
const TIMEOUT_MS = 20_000;

export function registerUpdates(ctx: UpdatesContext): Updates {
  const { windows, settings, version, headless } = ctx;
  const state = new UpdateStateFile(ctx.dir);
  /** The release page of each version offered in a notice: the window answers with the version only. */
  const offered = new Map<string, string>();

  const request = async (): Promise<UpdateReply> => {
    const headers = { 'User-Agent': `TeXforge/${version}`, Accept: 'application/vnd.github+json' };
    if (headless) {
      const seam = (globalThis as Hooks).texforgeUpdateSeam;
      return seam ? await seam(RELEASES_API, headers) : 'offline';
    }
    // a session of its own, in memory: the windows' session refuses the network (main.ts lockDown)
    const ses = session.fromPartition('texforge-updates', { cache: false });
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
  const target = () =>
    noticeWindow(windows.focused(), windows.all(), {
      hasProject: (r) => r.project !== null,
      ready: (r) => !r.win.isDestroyed() && !r.win.webContents.isLoading(),
    });
  const schedule = new UpdateSchedule({
    enabled: () => settings.get().checkForUpdates,
    canOffer: () => target() !== null,
    state,
    check,
    offer: (o) => {
      const r = target();
      if (!r) return;
      offered.set(o.latest, o.page);
      windows.send(r, 'update-available', { version: o.latest, current: o.current });
    },
  });
  if (headless) (globalThis as Hooks).texforgeUpdateLook = () => schedule.look();
  else if (ctx.automatic) schedule.start();

  // The notice's buttons: only for a version this process offered, and only its release page.
  ipcMain.handle(INVOKE.updatesAnswer, async (event, v: unknown, choice: unknown) => {
    if (!windows.fromSender(event.sender, event.senderFrame?.url)) throw new Error('refused: the request did not come from a TeXforge window');
    const page = typeof v === 'string' ? offered.get(v) : undefined;
    if (!page) return false;
    if (choice === 'download') await shell.openExternal(page);
    else if (choice === 'skip') await state.update((s) => (s.skipped = v as string));
    else return false;
    return true;
  });

  let checking = false;
  return {
    async checkNow(win) {
      if (checking) return;
      checking = true;
      try {
        const outcome = await check();
        const options = updateDialog(outcome);
        const answer = await ask(headless, 'update', win, options);
        if (outcome.kind === 'newer' && answer === 0) await shell.openExternal(outcome.page);
      } finally {
        checking = false;
      }
    },
  };
}
