/**
 * The macOS tools packaging calls: the signing identity, and commands run with their arguments
 * shown, except where an argument is a secret.
 */

import { execFileSync, spawnSync } from 'node:child_process';

export interface Identity {
  /** "Developer ID Application: Name (TEAMID)" */
  name: string;
  /** What electron-builder wants: the name without its "Developer ID Application: " prefix. */
  builderName: string;
  team: string;
  sha1: string;
}

/** The one Developer ID Application identity in the keychain, found as Clew's script finds it. */
export function developerIdIdentity(): Identity {
  const out = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
  const found = out
    .split('\n')
    .map((line) => /^\s*\d+\)\s+([0-9A-F]{40})\s+"(Developer ID Application: (.+) \(([A-Z0-9]{10})\))"/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null);
  const unique = [...new Map(found.map((m) => [m[1], m])).values()];
  if (unique.length === 0) throw new Error('no "Developer ID Application" identity in the keychain');
  if (unique.length > 1) throw new Error(`ambiguous signing identity: ${unique.map((m) => m[2]).join(', ')}`);
  const m = unique[0]!;
  return { sha1: m[1]!, name: m[2]!, builderName: `${m[3]} (${m[4]})`, team: m[4]! };
}

/** Run a command, showing it; throws on a non-zero exit. */
export function run(file: string, args: readonly string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): void {
  console.log(`\n> ${[file, ...args].map(quote).join(' ')}`);
  execFileSync(file, args, { stdio: 'inherit', cwd: options.cwd, env: options.env ?? process.env });
}

/**
 * Run a command whose arguments include secrets: only `label` is shown, the arguments go to the
 * child directly (never through a shell, never logged).
 */
export function runSecret(file: string, args: readonly string[], label: string): void {
  console.log(`\n> ${label}`);
  // execFileSync's error repeats the whole command line ("Command failed: ..."), secrets and all;
  // replace it with one that names only the label and the exit status.
  const r = spawnSync(file, args, { stdio: 'inherit' });
  if (r.status !== 0) {
    const why = r.error ? ((r.error as NodeJS.ErrnoException).code ?? 'not started') : `exit status ${r.status ?? r.signal}`;
    throw new Error(`failed (${why}): ${label}`);
  }
}

/** Run a command and return its exit status and combined output (codesign writes to stderr). */
export function capture(file: string, args: readonly string[]): { status: number; out: string } {
  const r = spawnSync(file, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status ?? -1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

export function quote(a: string): string {
  return /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}
