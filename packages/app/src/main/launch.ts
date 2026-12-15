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

export interface Launch {
  headless: boolean;
  userData: string | null;
  folders: string[];
}

/**
 * Folders named on the command line. In development argv is [electron, …switches, appPath,
 * …args]; packaged it is [app, …switches, …args]. Anything starting with '-' is a switch.
 */
export function foldersFromArgv(argv: readonly string[], packaged: boolean, cwd: string = process.cwd()): string[] {
  const positional = argv.slice(1).filter((a) => !a.startsWith('-'));
  if (!packaged) positional.shift(); // the app path
  const out: string[] = [];
  for (const a of positional) {
    const abs = path.resolve(cwd, a);
    try {
      if (statSync(abs).isDirectory()) out.push(abs);
    } catch {
      /* not a folder: ignore */
    }
  }
  return out;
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
