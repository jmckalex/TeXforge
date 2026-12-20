/**
 * Download and Open's checks by the system's own programs, without Electron (the rules are in
 * update-download.ts): what `codesign` and `spctl` say of the image and of the running app, for
 * `judgeSignature`, and the Mac's kind from `sysctl`. The programs' output stays in memory: it
 * holds the signer's team and name, which are never logged, written or shown; only the verdict
 * leaves here.
 */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { bundleOf, macMachine, quarantineValue, readAssessment, readTeam, type Assessment, type Machine, type TeamFact } from './update-download.ts';

interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Run a program of the system and keep what it wrote in memory. The error Node gives repeats
 * the program's output, which may name the signer: it is never passed on, only the exit code.
 */
function run(file: string, args: string[], timeoutMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 1 << 20, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', LANG: 'C' } }, (err, stdout, stderr) => {
      const status = err === null ? 0 : (err as { code?: unknown }).code;
      const code = typeof status === 'number' ? status : null;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

const CODESIGN = '/usr/bin/codesign';
const SPCTL = '/usr/sbin/spctl';
const SYSCTL = '/usr/sbin/sysctl';
const XATTR = '/usr/bin/xattr';

/** The team that signed `target` (a bundle or an image), for comparing only. */
export async function teamOf(target: string): Promise<TeamFact> {
  const r = await run(CODESIGN, ['-dv', '--verbose=2', target], 60_000);
  return readTeam(r.code, r.stderr);
}

/** Gatekeeper's verdict on a disk image, as the Finder would judge it when opened. */
export async function assessImage(dmg: string): Promise<Assessment> {
  const r = await run(SPCTL, ['-a', '-t', 'open', '--context', 'context:primary-signature', '-v', dmg], 120_000);
  return readAssessment(r.code, r.stderr);
}

/** The facts `judgeSignature` asks for: the running app's team, Gatekeeper on the image, the image's team. */
export function signatureFacts(dmg: string, execPath: string = process.execPath): { running(): Promise<TeamFact>; assess(): Promise<Assessment>; image(): Promise<TeamFact> } {
  return {
    running: async () => {
      const bundle = bundleOf(execPath);
      return bundle ? teamOf(bundle) : { kind: 'error' };
    },
    assess: () => assessImage(dmg),
    image: () => teamOf(dmg),
  };
}

/** The Mac's kind: Apple silicon even for a copy running under Rosetta. */
export async function machineNow(): Promise<Machine> {
  const value = async (name: string): Promise<string | null> => {
    const r = await run(SYSCTL, ['-n', name], 10_000);
    return r.code === 0 ? r.stdout.trim() : null;
  };
  return macMachine({ arch: process.arch, optionalArm64: await value('hw.optional.arm64'), procTranslated: await value('sysctl.proc_translated') });
}

/** Mark a downloaded image as a browser would (quarantineValue); false if the mark could not be set. */
export async function markQuarantined(file: string): Promise<boolean> {
  return (await run(XATTR, ['-w', 'com.apple.quarantine', quarantineValue(new Date(), randomUUID()), file], 10_000)).code === 0;
}
