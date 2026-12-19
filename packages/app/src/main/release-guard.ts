/**
 * A release build exposes no debugging endpoint (handover/packaging.md): Electron's fuses switch
 * off Node's inspector (--inspect and its kind), but Chromium's --remote-debugging-port and
 * --remote-debugging-pipe have no fuse. A packaged app started with either quits before any
 * window or the core exists.
 *
 * The one exception is the build the packaged smoke test drives through Playwright, which needs
 * the port: it differs from the release build only in its inspect fuse
 * (EnableNodeCliInspectArguments), which it has on. The fuse is a byte in Electron Framework,
 * under the code signature, so neither an argument nor the environment can fake it. It is read
 * only when a debugging switch is present; an ordinary start pays nothing.
 */

import { closeSync, openSync, readSync } from 'node:fs';
import path from 'node:path';

export const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe'] as const;

/** EnableNodeCliInspectArguments, in the fuse wire (@electron/fuses FuseV1Options). */
const INSPECT_FUSE = 3;
const SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');

/** The binary holding Electron's fuse wire: the framework on macOS, the executable elsewhere. */
export function fuseBinary(execPath: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'darwin') return execPath;
  return path.join(path.dirname(execPath), '..', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Electron Framework');
}

/** One fuse of the binary's wire ([version 1, length, fuse…] after the sentinel); null: no wire. */
export function fuseIsOn(binary: string, index: number): boolean | null {
  const fd = openSync(binary, 'r');
  try {
    const chunk = Buffer.alloc(8 * 1024 * 1024);
    let carry = Buffer.alloc(0);
    for (let pos = 0; ; ) {
      const n = readSync(fd, chunk, 0, chunk.length, pos);
      if (n === 0) return null;
      const buf = Buffer.concat([carry, chunk.subarray(0, n)]);
      const i = buf.indexOf(SENTINEL);
      if (i >= 0) {
        const head = Buffer.alloc(3 + index);
        readSync(fd, head, 0, head.length, pos - carry.length + i + SENTINEL.length);
        if (head[0] !== 1 || index >= head[1]!) return null;
        return head[2 + index] === 0x31;
      }
      carry = Buffer.from(buf.subarray(Math.max(0, buf.length - SENTINEL.length + 1)));
      pos += n;
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * Windows and Linux: a release build does not run without Chromium's sandbox. --no-sandbox turns
 * it off for every process, the windows' renderers included; an AppImage's launcher adds it by
 * itself where the system refuses user namespaces (Ubuntu 24.04 and later, without the .deb's
 * AppArmor profile). macOS is not checked (its launchers never add the switch).
 */
export const NO_SANDBOX_SWITCH = 'no-sandbox';
export const UNSANDBOXED_REFUSAL =
  'TeXforge does not run without Chromium\'s sandbox, and it was started with --no-sandbox. An AppImage adds that switch by itself where the system does not let programs make user namespaces (Ubuntu 24.04 and later): install the .deb instead, which installs an AppArmor profile that allows them.';

export function refuseUnsandboxed(hasSwitch: (name: string) => boolean, platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'darwin' && hasSwitch(NO_SANDBOX_SWITCH);
}

/** Whether this start must be refused: a debugging switch, and no inspect fuse to allow it. */
export function refuseDebugging(hasSwitch: (name: string) => boolean, execPath: string): boolean {
  if (!DEBUG_SWITCHES.some((s) => hasSwitch(s))) return false;
  try {
    return fuseIsOn(fuseBinary(execPath), INSPECT_FUSE) !== true;
  } catch {
    return true;
  }
}
