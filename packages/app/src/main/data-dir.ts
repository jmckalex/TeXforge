/**
 * Where the core keeps its data (formats, font caches, the per-user tree: docs/10 §8), which can
 * grow to a few hundred megabytes and can always be made again.
 *
 * - macOS: Electron's `userData` (~/Library/Application Support/TeXforge), with the settings, as
 *   ever.
 * - Windows: %LOCALAPPDATA%\TeXforge, not `userData` (%APPDATA%\TeXforge, the roaming profile,
 *   which a domain copies to every computer the user signs in to); the settings stay there.
 * - Linux: $XDG_DATA_HOME/texforge (~/.local/share/texforge); the settings stay in `userData`
 *   ($XDG_CONFIG_HOME/TeXforge).
 * - Anywhere: a data folder given for the run (TEXFORGE_USER_DATA, which tests set) holds both.
 *
 * The same folders as core's `defaultDataDir` and texdist's `appDirs`.
 */

import path from 'node:path';

export interface DataDirOptions {
  platform: NodeJS.Platform;
  /** Electron's `userData`. */
  userData: string;
  /** `userData` was given for this run (TEXFORGE_USER_DATA). */
  userDataGiven: boolean;
  env: Readonly<Record<string, string | undefined>>;
  home: string;
}

export function coreDataDir(o: DataDirOptions): string {
  if (o.platform === 'darwin' || o.userDataGiven) return o.userData;
  if (o.platform === 'win32') {
    const local = o.env.LOCALAPPDATA && path.win32.isAbsolute(o.env.LOCALAPPDATA) ? o.env.LOCALAPPDATA : path.win32.join(o.home, 'AppData', 'Local');
    return path.win32.join(local, 'TeXforge');
  }
  // The XDG specification: a relative value is to be ignored.
  const data = o.env.XDG_DATA_HOME && path.posix.isAbsolute(o.env.XDG_DATA_HOME) ? o.env.XDG_DATA_HOME : path.posix.join(o.home, '.local', 'share');
  return path.posix.join(data, 'texforge');
}
