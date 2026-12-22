/**
 * Installing a MiKTeX package the user clicked for (main/miktex-install.ts): MiKTeX's own program,
 * found beside the MiKTeX in use, run without a shell in its per-user mode, the name checked;
 * what the user is told for each outcome. No MiKTeX is run here: the runner is a stand-in.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MiKTeXInstall } from '@texforge/texdist';
import { installMiKTeXPackage, MIKTEX_PACKAGE_NAME, miktexProgram, outcomeOf, type RunResult } from '../src/main/miktex-install.ts';

const winHost = { platform: 'win32' as const, path: path.win32 };
const linuxHost = { platform: 'linux' as const, path: path.posix };

function install(o: Partial<MiKTeXInstall>): MiKTeXInstall {
  return { roots: [], installRoot: 'C:\\Program Files\\MiKTeX', binDir: null, shared: true, portable: false, foundBy: 'search', startupFiles: [], version: null, packageManifests: null, ...o } as MiKTeXInstall;
}

describe('the package name', () => {
  it("MiKTeX's names pass; options, paths, spaces and shell characters do not", () => {
    for (const ok of ['siunitx', 'babel-german', 'lua-uni-algos', 'tex-gyre', 'l3kernel', 'ms', 'pgf_2.10', 'a']) expect(MIKTEX_PACKAGE_NAME.test(ok), ok).toBe(true);
    for (const bad of ['', '-h', '--admin', '../x', 'a/b', 'a\\b', 'a b', 'x;y', 'x&y', 'x|y', '$(x)', '`x`', '"x"', 'x\n', '.hidden', 'x'.repeat(101)]) expect(MIKTEX_PACKAGE_NAME.test(bad), JSON.stringify(bad)).toBe(false);
  });

  it('a name that is not a package name is refused before anything runs', () => {
    let ran = false;
    const run = async (): Promise<RunResult> => ((ran = true), { code: 0, out: '' });
    expect(() => installMiKTeXPackage('--admin', { miktex: install({}), host: winHost as never, run, isFile: () => true })).toThrow(/refused/);
    expect(() => installMiKTeXPackage('siunitx & calc', { miktex: install({}), host: winHost as never, run, isFile: () => true })).toThrow(/refused/);
    expect(ran).toBe(false);
  });
});

describe("MiKTeX's program", () => {
  it('Windows: the bin folder on the PATH, else the installation\'s miktex\\bin\\x64', () => {
    const onPath = install({ binDir: 'C:\\Program Files\\MiKTeX\\miktex\\bin\\x64' });
    expect(miktexProgram(onPath, winHost, (p) => p === 'C:\\Program Files\\MiKTeX\\miktex\\bin\\x64\\miktex.exe')).toBe('C:\\Program Files\\MiKTeX\\miktex\\bin\\x64\\miktex.exe');
    const userInstall = install({ installRoot: 'C:\\Users\\ann\\AppData\\Local\\Programs\\MiKTeX' });
    expect(miktexProgram(userInstall, winHost, (p) => p.endsWith('\\miktex.exe'))).toBe('C:\\Users\\ann\\AppData\\Local\\Programs\\MiKTeX\\miktex\\bin\\x64\\miktex.exe');
  });

  it('Linux: `miktex` in the bin folder; none when nothing is there, or no MiKTeX', () => {
    expect(miktexProgram(install({ binDir: '/usr/bin', installRoot: '/usr/local/share/miktex-texmf' }), linuxHost, (p) => p === '/usr/bin/miktex')).toBe('/usr/bin/miktex');
    expect(miktexProgram(install({ binDir: '/usr/bin' }), linuxHost, () => false)).toBeNull();
    expect(miktexProgram(null, linuxHost, () => true)).toBeNull();
    // a relative bin folder (a PATH entry like `.`) is never used
    expect(miktexProgram(install({ binDir: 'bin', installRoot: 'rel' }), linuxHost, () => true)).toBeNull();
  });
});

describe('installing', () => {
  it('runs MiKTeX\'s program itself with `packages install <name>` (per user: no --admin), one install at a time', async () => {
    const calls: Array<{ program: string; args: readonly string[] }> = [];
    let active = 0;
    let most = 0;
    const run = async (program: string, args: readonly string[]): Promise<RunResult> => {
      calls.push({ program, args });
      most = Math.max(most, ++active);
      await new Promise((r) => setTimeout(r, 20));
      active--;
      return { code: 0, out: 'mpm: going to install 1 package\n' };
    };
    const o = { miktex: install({ binDir: 'C:\\Program Files\\MiKTeX\\miktex\\bin\\x64' }), host: winHost as never, run, isFile: () => true };
    const [a, b] = await Promise.all([installMiKTeXPackage('siunitx', o), installMiKTeXPackage('babel-german', o)]);
    expect(a).toEqual({ ok: true, package: 'siunitx', message: 'MiKTeX installed siunitx.' });
    expect(b.ok).toBe(true);
    expect(calls).toEqual([
      { program: 'C:\\Program Files\\MiKTeX\\miktex\\bin\\x64\\miktex.exe', args: ['packages', 'install', 'siunitx'] },
      { program: 'C:\\Program Files\\MiKTeX\\miktex\\bin\\x64\\miktex.exe', args: ['packages', 'install', 'babel-german'] },
    ]);
    expect(most).toBe(1);
  });

  it('no MiKTeX program found: nothing runs, and the user is told to use MiKTeX Console', async () => {
    let ran = false;
    const r = await installMiKTeXPackage('siunitx', { miktex: null, host: winHost as never, run: async () => ((ran = true), { code: 0, out: '' }) });
    expect(ran).toBe(false);
    expect(r).toMatchObject({ ok: false, message: 'TeXforge did not find MiKTeX’s package manager.' });
    expect(r.detail).toContain('MiKTeX Console');
  });
});

describe('what the user is told', () => {
  const p = 'C:\\MiKTeX\\miktex.exe';
  it('done, or already there: success (the session opens again)', () => {
    expect(outcomeOf('siunitx', { code: 0, out: '' }, p)).toEqual({ ok: true, package: 'siunitx', message: 'MiKTeX installed siunitx.' });
    expect(outcomeOf('pgf', { code: 1, out: 'Sorry, but: pgf: package is already installed\n' }, p)).toMatchObject({ ok: true, message: 'pgf is already installed in MiKTeX.' });
  });

  it('administrator rights, plainly; an unknown package; any other refusal with MiKTeX\'s words', () => {
    const admin = outcomeOf('siunitx', { code: 1, out: 'miktex: major issue: Administrator privileges are required for this operation.\n' }, p);
    expect(admin).toMatchObject({ ok: false, message: 'MiKTeX could not install siunitx: it needs administrator rights on this computer.' });
    expect(admin.detail).toContain('Administrator privileges are required');
    expect(outcomeOf('nope', { code: 1, out: 'Sorry, but: nope: unknown package\n' }, p)).toMatchObject({ ok: false, message: 'MiKTeX has no package called nope.' });
    // MiKTeX's warning of a run as administrator is no refusal, and not its reason
    const other = outcomeOf('siunitx', { code: 1, out: 'INFO - starting\nThe remote package repository is not online.\nmiktex: security risk: running with elevated privileges\n' }, p);
    expect(other).toMatchObject({ ok: false, message: 'MiKTeX did not install siunitx (exit 1).', detail: 'MiKTeX said: The remote package repository is not online.' });
  });

  it('not started, or stopped at the time limit', () => {
    expect(outcomeOf('siunitx', { code: null, out: '', startError: 'ENOENT' }, p)).toMatchObject({ ok: false, message: "MiKTeX's package manager could not be started (ENOENT)." });
    expect(outcomeOf('siunitx', { code: null, out: '', timedOut: true }, p).message).toMatch(/did not finish installing siunitx within 10 minutes/);
  });
});
