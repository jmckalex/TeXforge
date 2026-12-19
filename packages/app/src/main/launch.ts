/**
 * How the app was started: folders named on the command line, and the two switches used by
 * automation. Switches are environment variables, not command-line flags, so that they cannot
 * collide with Chromium's own (`--headless` means something to Chromium).
 *
 *   TEXFORGE_HEADLESS=1     never show a window, no Dock icon, no modal prompts; quit when the
 *                           last window closes. For tests on a machine someone else is using.
 *   TEXFORGE_USER_DATA=dir  user settings and caches in `dir` instead of the platform's
 *                           configuration directory.
 *   TEXFORGE_HEADLESS_DIALOGS=1
 *                           with TEXFORGE_HEADLESS: ask the questions the app asks on its own
 *                           (unsaved changes, which main file, trust, opening a link) all the
 *                           same, of the test seam in prompt.ts; no dialog is ever shown. Without
 *                           it, headless, those questions are skipped (nothing granted, nothing
 *                           opened, windows close without asking).
 */

import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Launch {
  headless: boolean;
  userData: string | null;
  folders: string[];
}

/**
 * Folders named on the command line. In development argv is [electron, …switches, appPath,
 * …args]; packaged it is [app, …switches, …args]. Anything starting with '-' is a switch.
 *
 * Off the Mac a file opened with TeXforge (Explorer's Open With, a Linux desktop's) arrives here,
 * not as macOS's `open-file` event: a file names the folder holding it, as `open-file` does in
 * main.ts, and a Linux desktop may pass it as a `file://` address (`%U` in a .desktop entry).
 * On the Mac only folders count, as before.
 */
export function foldersFromArgv(argv: readonly string[], packaged: boolean, cwd: string = process.cwd(), platform: NodeJS.Platform = process.platform): string[] {
  const positional = argv.slice(1).filter((a) => !a.startsWith('-'));
  if (!packaged) positional.shift(); // the app path
  const out: string[] = [];
  for (const a of positional) {
    let name = a;
    // Linux only: on Windows a file:// address with a host would become a network (UNC) path.
    if (platform === 'linux' && /^file:\/\//i.test(a)) {
      try {
        name = fileURLToPath(a);
      } catch {
        continue; // a file:// address of another host: ignore
      }
    }
    const abs = path.resolve(cwd, name);
    try {
      const st = statSync(abs);
      if (st.isDirectory()) out.push(abs);
      else if (platform !== 'darwin' && st.isFile()) out.push(path.dirname(abs));
    } catch {
      /* not a folder: ignore */
    }
  }
  // two files of one folder open it once
  return platform === 'darwin' ? out : [...new Set(out)];
}

export function readLaunch(argv: readonly string[], env: NodeJS.ProcessEnv, packaged: boolean): Launch {
  return {
    headless: env.TEXFORGE_HEADLESS === '1',
    userData: env.TEXFORGE_USER_DATA ? path.resolve(env.TEXFORGE_USER_DATA) : null,
    folders: foldersFromArgv(argv, packaged),
  };
}

/** Headless, but the test answers the questions through the seam in prompt.ts. */
export function headlessDialogs(env: NodeJS.ProcessEnv): boolean {
  return env.TEXFORGE_HEADLESS_DIALOGS === '1';
}
