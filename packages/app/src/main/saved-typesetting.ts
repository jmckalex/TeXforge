/**
 * Saved typesetting seen from main (the core's persist/, docs/06 §7): what the user's settings say
 * to the core, and what the cache takes on disk, for the Settings window. Main only reads the
 * folder; the core writes and clears it.
 */

import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

import type { UserSettings } from './settings.ts';

/** The folder in the core's data folder (the core's session-factory.ts names the same). */
export const savedTypesettingDir = (dataDir: string): string => path.join(dataDir, 'typeset-cache');

/** What the core is told. */
export function savedTypesettingControl(s: Readonly<UserSettings>): { enabled: boolean; capBytes: number } {
  return { enabled: s.savedTypesetting.enabled, capBytes: s.savedTypesetting.sizeLimitMB * 2 ** 20 };
}

/** Bytes in the folder: every file of every entry (none: 0). */
export async function savedTypesettingSize(dir: string): Promise<number> {
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      for (const f of await readdir(p).catch(() => [] as string[])) total += (await stat(path.join(p, f)).catch(() => null))?.size ?? 0;
    } else if (e.isFile()) total += (await stat(p).catch(() => null))?.size ?? 0;
  }
  return total;
}
