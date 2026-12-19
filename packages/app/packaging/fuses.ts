/**
 * Reads and writes Electron's fuse wire in a built app, without a dependency: the wire follows the
 * sentinel `dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX` in Electron Framework as [version, length, fuse...],
 * each fuse '0' (off), '1' (on) or 'r' (removed), as @electron/fuses lays it out.
 *
 * Writing is for the packaged smoke test's copy only (one fuse, then re-signed); the release build
 * gets its fuses from electron-builder (config.ts FUSES), before it is signed.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { INSPECT_FUSE } from './config.ts';
import { capture, developerIdIdentity } from './macos.ts';

const SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');

export function frameworkBinary(app: string): string {
  return path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Electron Framework');
}

function wireAt(bin: Buffer): { at: number; length: number } {
  const first = bin.indexOf(SENTINEL);
  if (first < 0) throw new Error('no fuse wire in Electron Framework');
  if (bin.lastIndexOf(SENTINEL) !== first) throw new Error('more than one fuse wire (a universal binary?)');
  const p = first + SENTINEL.length;
  if (bin[p] !== 1) throw new Error(`fuse wire version ${bin[p]}, expected 1`);
  return { at: p + 2, length: bin[p + 1]! };
}

/** The fuses as a string of '0', '1' and 'r', one character per fuse. */
export function readFuses(app: string): string {
  const bin = readFileSync(frameworkBinary(app));
  const { at, length } = wireAt(bin);
  return bin.subarray(at, at + length).toString('latin1');
}

/**
 * The fuses of any binary holding a fuse wire: on Windows the executable (TeXforge.exe), on Linux
 * the program (texforge), where Electron keeps it (other.ts, check-other.ts).
 */
export function readFusesIn(file: string): string {
  const bin = readFileSync(file);
  const { at, length } = wireAt(bin);
  return bin.subarray(at, at + length).toString('latin1');
}

/** Sets one fuse in the app's framework binary (which invalidates its signature: re-sign). */
export function setFuse(app: string, index: number, on: boolean): void {
  const file = frameworkBinary(app);
  const bin = readFileSync(file);
  const { at, length } = wireAt(bin);
  if (index >= length) throw new Error(`fuse ${index} is not in this wire (${length} fuses)`);
  bin[at + index] = on ? 0x31 : 0x30;
  writeFileSync(file, bin);
}

/**
 * Turns a copy of the release build into the smoke test's build: EnableNodeCliInspectArguments on
 * (Playwright drives Electron through Node's inspector, and only this fuse lets the app accept
 * --remote-debugging-port: src/main/release-guard.ts), re-signed as `releaseApp` was signed (the
 * same Developer ID, or ad hoc for an unsigned build; identifier, entitlements, requirements and
 * flags preserved; no timestamp, so nothing is sent anywhere). Nothing else changes.
 */
export function makeInspectable(bundle: string, releaseApp: string): { before: string; after: string; signer: string } {
  const before = readFuses(bundle);
  setFuse(bundle, INSPECT_FUSE, true);
  const after = readFuses(bundle);
  const signer = signerOf(releaseApp);
  execFileSync('codesign', [...signArgs(signer), path.join(bundle, 'Contents', 'Frameworks', 'Electron Framework.framework')], { stdio: 'pipe' });
  execFileSync('codesign', [...signArgs(signer), bundle], { stdio: 'pipe' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'pipe' });
  return { before, after, signer: signerName(signer) };
}

/** The identity `releaseApp` was signed with: the Developer ID's SHA-1, or '-' (ad hoc) for an unsigned build. */
function signerOf(releaseApp: string): string {
  const team = /^TeamIdentifier=(\S+)/m.exec(capture('codesign', ['-dv', '--verbose=4', releaseApp]).out)?.[1];
  return team && team !== 'not' ? developerIdIdentity().sha1 : '-';
}

const signArgs = (signer: string): string[] => ['--force', '--sign', signer, '--timestamp=none', '--preserve-metadata=identifier,entitlements,requirements,flags,runtime'];
const signerName = (signer: string): string => (signer === '-' ? 'ad hoc' : 'Developer ID (same identity as the release build)');

/**
 * Seals a test copy again after one of its resources (not its code) was changed, as `releaseApp`
 * was signed (the rules of makeInspectable: no timestamp, nothing sent anywhere).
 *
 * Why a test needs this: macOS itself refuses to start a notarised app whose sealed resources
 * have changed, holds the process before its first instruction and asks the user what to do
 * (syspolicyd: "Prompt shown, waiting for response"). Nothing of the app's own runs, so a test of
 * the app's own checks on a changed resource must seal the change first; and a test must never
 * start an unsealed changed copy, which would put that question on the user's screen.
 */
export function reseal(bundle: string, releaseApp: string): string {
  const signer = signerOf(releaseApp);
  execFileSync('codesign', [...signArgs(signer), bundle], { stdio: 'pipe' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'pipe' });
  return signerName(signer);
}
