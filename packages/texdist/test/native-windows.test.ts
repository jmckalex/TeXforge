/**
 * Windows: TeXforge does not start programs installed on the computer, whatever the project is
 * allowed (tools/native.ts `nativeProgramsUnavailable`; handover/win-linux.md). The POSIX
 * containment (a process group killed whole at the time limit, a scratch folder, a minimal
 * environment) has no tested Windows counterpart, so both native runners refuse even with the
 * grant, biber says why without offering a grant, and shell escape says so without asking.
 * macOS and Linux keep the grant. Run here with `process.platform` set to win32; spawning is
 * observed at node:child_process itself.
 */
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { generation } from '@texforge/core';
import { Cnf } from '../src/cnf.ts';
import { ShellEscapeRunner } from '../src/shell/runner.ts';
import type { ShellEscapeHost } from '../src/shell/runner.ts';
import { BIBER_UNAVAILABLE, biberTool } from '../src/tools/biber.ts';
import { nativeProgramsGrant, nativeProgramsUnavailable, NativeProgramsUnavailable, nativeSpawns, runNative, runNativeSync } from '../src/tools/native.ts';
import type { NativeGrant } from '../src/tools/native.ts';

const cp = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process');
const spawned: string[] = [];
const original = { spawn: cp.spawn, spawnSync: cp.spawnSync };
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;

beforeAll(() => {
  (cp as { spawn: unknown }).spawn = (file: string, ...rest: unknown[]) => {
    spawned.push(file);
    return (original.spawn as (...a: unknown[]) => unknown)(file, ...rest);
  };
  (cp as { spawnSync: unknown }).spawnSync = (file: string, ...rest: unknown[]) => {
    spawned.push(file);
    return (original.spawnSync as (...a: unknown[]) => unknown)(file, ...rest);
  };
  syncBuiltinESMExports();
});

afterAll(() => {
  (cp as { spawn: unknown }).spawn = original.spawn;
  (cp as { spawnSync: unknown }).spawnSync = original.spawnSync;
  syncBuiltinESMExports();
});

const asWindows = () => Object.defineProperty(process, 'platform', { ...realPlatform, value: 'win32' });
const granted = (): NativeGrant => nativeProgramsGrant({ nativePrograms: true })!;

describe('which platforms run native programs', () => {
  it('macOS and Linux do (with the grant); Windows does not, and says why', () => {
    expect(nativeProgramsUnavailable('darwin')).toBeNull();
    expect(nativeProgramsUnavailable('linux')).toBeNull();
    const why = nativeProgramsUnavailable('win32');
    expect(why).toMatch(/does not run such programs on Windows yet/);
    expect(why).toMatch(/BibTeX, biber, makeindex, kpsewhich, latexminted and TikZ’s figures/);
  });
});

describe('on Windows', () => {
  beforeEach(asWindows);
  afterEach(() => Object.defineProperty(process, 'platform', realPlatform));

  it('both runners refuse even with the grant, and start nothing', async () => {
    const before = spawned.length;
    const n = nativeSpawns.count;
    const req = { program: 'C:\\texlive\\2025\\bin\\windows\\biber.exe', args: [], files: new Map<string, Uint8Array>(), grant: granted() };
    expect(() => runNativeSync(req)).toThrow(NativeProgramsUnavailable);
    await expect(runNative(req)).rejects.toThrow(/refusing to start .*biber\.exe: it is a program installed on this computer, and TeXforge does not run such programs on Windows yet/);
    expect(spawned.length).toBe(before);
    expect(nativeSpawns.count).toBe(n);
  });

  it('the installed biber reports why, offers no grant, and starts nothing', async () => {
    const ctx = {
      jobname: 'doc',
      read: (p: string) => (p === '/p/doc.bcf' ? new TextEncoder().encode('<bcf:controlfile></bcf:controlfile>') : null),
      kind: () => null,
      list: () => null,
    } as unknown as generation.ToolContext;
    const before = spawned.length;
    for (const grant of [null, granted()]) {
      const r = await biberTool({ program: 'C:\\texlive\\2025\\bin\\windows\\biber.exe', binDir: 'C:\\texlive\\2025\\bin\\windows', grant }).run(ctx);
      expect(r.outputs).toEqual([]);
      expect(r.diagnostics).toEqual([BIBER_UNAVAILABLE]);
    }
    expect(BIBER_UNAVAILABLE).not.toHaveProperty('needs');
    expect(BIBER_UNAVAILABLE.message).toMatch(/TeXforge’s own biber works/);
    expect(spawned.length).toBe(before);
  });

  const host: ShellEscapeHost = {
    view: () => ({ read: () => null, kind: (p: string) => (p === '/p' ? 'dir' : null), list: () => [] }),
    overlayFile: () => null,
    overlayOutputs: () => [],
    recordTool: () => undefined,
    open: () => -1,
    write: () => -1,
    close: () => undefined,
    unlink: () => -1,
    mkdir: () => -1,
  } as unknown as ShellEscapeHost;

  it('shell escape refuses a native command with or without the grant, and asks for no grant', () => {
    for (const grant of [null, granted()]) {
      const before = spawned.length;
      const asked: string[] = [];
      const runner = new ShellEscapeRunner({
        host,
        policy: { level: 'full', requested: 'full', commands: ['echo'] },
        cnf: new Cnf({}),
        binDir: '/bin',
        onNeedsGrant: (c) => asked.push(c),
        grant,
      });
      expect(runner.system('echo hi')).toBe(-1);
      expect(runner.system('sh -c "echo hi > x"')).toBe(-1);
      expect(spawned.length).toBe(before);
      expect(asked).toEqual([]);
      expect(runner.diagnostics.join('\n')).toMatch(/is a program installed on this computer, and TeXforge does not run such programs on Windows yet/);
      expect(runner.diagnostics.join('\n')).not.toMatch(/has not been allowed/);
    }
  });
});
