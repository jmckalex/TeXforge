/**
 * Install a MiKTeX package the user asked for (docs/10 §1b): a run stopped on a file that is in a
 * MiKTeX package not installed (`needs: 'miktex-package'`), and the user clicked "Install <package>
 * with MiKTeX". Nothing happens before that click.
 *
 * MiKTeX's own package manager does the work: `miktex packages install <package>`, the program
 * found beside the MiKTeX TeXforge typesets with (texdist `findMiKTeX`: the bin folder on the PATH,
 * else the installation's). Run directly, never through a shell; the name must match a strict
 * pattern (no leading `-`, so it cannot be taken for an option). Without `--admin`, MiKTeX works in
 * its per-user mode: the package goes into the user's own MiKTeX root (%APPDATA%\MiKTeX on
 * Windows), which TeXforge's MiKTeX discovery includes, and whose file index MiKTeX updates, which
 * changes the root's fingerprint: the session opened again afterwards finds the new files.
 *
 * This is the user doing what MiKTeX Console's Packages page does, at their request: the program is
 * MiKTeX's, fixed, and the only thing a project decides is which package is offered. No project
 * grant is involved, and no program a project names is run.
 */

import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';

import { findMiKTeX, nodeHost, type HostEnv, type MiKTeXInstall } from '@texforge/texdist';

import type { MiKTeXInstallOutcome } from '../shared/api.ts';

/** A MiKTeX package name: letters, digits, `.`, `_`, `-`, starting with a letter or digit. */
export const MIKTEX_PACKAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** How long MiKTeX may take (it downloads from its repository). */
export const MIKTEX_INSTALL_TIMEOUT_MS = 10 * 60_000;

export interface RunResult {
  /** The exit code; null if it was stopped (the time limit) or did not start. */
  code: number | null;
  /** stdout and stderr together. */
  out: string;
  /** The error that kept it from starting (ENOENT, EACCES), if any. */
  startError?: string;
  timedOut?: boolean;
}

export type Runner = (program: string, args: readonly string[]) => Promise<RunResult>;

/** MiKTeX's `miktex` program for an installation, or null when there is none to be found. */
export function miktexProgram(m: MiKTeXInstall | null, host: Pick<HostEnv, 'platform' | 'path'>, isFile: (p: string) => boolean = fileExists): string | null {
  if (!m) return null;
  const win = host.platform === 'win32';
  const exe = win ? 'miktex.exe' : 'miktex';
  const dirs = [m.binDir, win ? host.path.join(m.installRoot, 'miktex', 'bin', 'x64') : host.path.join(m.installRoot, 'miktex', 'bin')];
  for (const d of dirs) {
    if (!d || !host.path.isAbsolute(d)) continue;
    const p = host.path.join(d, exe);
    if (isFile(p)) return p;
  }
  return null;
}

function fileExists(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Runs the program itself (no shell), with the user's environment, hidden, within the time limit. */
export const runProgram: Runner = (program, args) =>
  new Promise((resolve) => {
    execFile(program, [...args], { shell: false, windowsHide: true, timeout: MIKTEX_INSTALL_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      const out = `${stdout ?? ''}${stderr ?? ''}`;
      if (!err) return resolve({ code: 0, out });
      const e = err as NodeJS.ErrnoException & { code?: string | number; killed?: boolean; signal?: string | null };
      if (typeof e.code === 'string') return resolve({ code: null, out, startError: e.code });
      resolve({ code: typeof e.code === 'number' ? e.code : null, out, timedOut: e.killed === true || e.signal === 'SIGTERM' });
    });
  });

/** The last lines MiKTeX printed that say something (its own words for the outcome). */
function lastWords(out: string, n = 2): string {
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    // MiKTeX warns of every run as an administrator ("security risk: running with elevated privileges")
    .filter((l) => l !== '' && !/^(INFO|DEBUG)\b/.test(l) && !/running with elevated privileges/i.test(l))
    .slice(-n)
    .join(' ');
}

/** What the user is told, from what MiKTeX did. */
export function outcomeOf(pkg: string, r: RunResult, program: string): MiKTeXInstallOutcome {
  const said = lastWords(r.out);
  if (r.startError) return { ok: false, package: pkg, message: `MiKTeX's package manager could not be started (${r.startError}).`, detail: `TeXforge looked for it at ${program}. Install ${pkg} in MiKTeX Console (Packages) instead.` };
  if (r.timedOut) return { ok: false, package: pkg, message: `MiKTeX did not finish installing ${pkg} within ${MIKTEX_INSTALL_TIMEOUT_MS / 60_000} minutes, and was stopped.`, detail: 'Its package repository may be slow or out of reach. Try again, or install it in MiKTeX Console (Packages).' };
  if (/already installed/i.test(r.out)) return { ok: true, package: pkg, message: `${pkg} is already installed in MiKTeX.` };
  if (r.code === 0) return { ok: true, package: pkg, message: `MiKTeX installed ${pkg}.` };
  if (/administrator|privileges are required|access is denied|permission denied|not permitted|EACCES|EPERM/i.test(r.out)) {
    return { ok: false, package: pkg, message: `MiKTeX could not install ${pkg}: it needs administrator rights on this computer.`, detail: `${said ? `MiKTeX said: ${said} ` : ''}Install ${pkg} in MiKTeX Console run as administrator, or ask whoever looks after this computer.` };
  }
  if (/unknown package|no such package|not found in the package/i.test(r.out)) return { ok: false, package: pkg, message: `MiKTeX has no package called ${pkg}.`, detail: said ? `MiKTeX said: ${said}` : undefined };
  return { ok: false, package: pkg, message: `MiKTeX did not install ${pkg} (exit ${r.code ?? 'unknown'}).`, detail: said ? `MiKTeX said: ${said}` : 'It gave no reason.' };
}

export interface MiKTeXInstallOptions {
  /** The MiKTeX to ask (default: the one discovery finds now). */
  miktex?: MiKTeXInstall | null;
  host?: HostEnv;
  run?: Runner;
  isFile?: (p: string) => boolean;
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Install `pkg` with MiKTeX's package manager, in MiKTeX's per-user mode. Installs run one at a time
 * (MiKTeX locks its package database). Throws only for a name that is not a package name.
 */
export function installMiKTeXPackage(pkg: string, o: MiKTeXInstallOptions = {}): Promise<MiKTeXInstallOutcome> {
  if (typeof pkg !== 'string' || !MIKTEX_PACKAGE_NAME.test(pkg)) throw new Error('refused: not a MiKTeX package name');
  const job = queue.then(async (): Promise<MiKTeXInstallOutcome> => {
    const host = o.host ?? nodeHost({ allowRun: false });
    const m = o.miktex !== undefined ? o.miktex : findMiKTeX(host);
    const program = miktexProgram(m, host, o.isFile);
    if (!program) return { ok: false, package: pkg, message: 'TeXforge did not find MiKTeX’s package manager.', detail: `Install ${pkg} in MiKTeX Console (Packages), then typeset again.` };
    const r = await (o.run ?? runProgram)(program, ['packages', 'install', pkg]);
    return outcomeOf(pkg, r, program);
  });
  queue = job.catch(() => undefined);
  return job;
}
