/**
 * Native programs only with the project's grant (docs/03, "Programs outside the sandbox"): both
 * native runners refuse without a `NativeGrant`, whoever calls them; biber without one reports
 * `needs: 'native-programs'` and starts nothing; `full` shell escape without one is `restricted`
 * and runs nothing natively. Spawning is observed at node:child_process itself.
 */
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { generation } from '@texforge/core';
import { Cnf } from '../src/cnf.ts';
import { ShellEscapeRunner } from '../src/shell/runner.ts';
import type { ShellEscapeHost } from '../src/shell/runner.ts';
import { BIBER_NEEDS_GRANT, biberTool } from '../src/tools/biber.ts';
import { isNativeGrant, nativeProgramsGrant, NativeProgramsRefused, nativeSpawns, runNative, runNativeSync } from '../src/tools/native.ts';
import type { NativeGrant } from '../src/tools/native.ts';

const cp = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process');
const spawned: string[] = [];
const original = { spawn: cp.spawn, spawnSync: cp.spawnSync };

beforeAll(() => {
  // The bindings texdist imported (`import { spawn } from 'node:child_process'`) follow these.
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

const granted = (): NativeGrant => nativeProgramsGrant({ nativePrograms: true })!;

describe('the native runners need the grant', () => {
  it('only nativeProgramsGrant makes one, and only from nativePrograms: true', () => {
    expect(nativeProgramsGrant({ nativePrograms: false })).toBeNull();
    expect(nativeProgramsGrant({})).toBeNull();
    expect(nativeProgramsGrant(null)).toBeNull();
    expect(isNativeGrant(granted())).toBe(true);
    expect(isNativeGrant({ kind: 'native-programs' })).toBe(false);
  });

  it('a direct call without a grant (or with a forged one) throws and starts nothing', async () => {
    const before = spawned.length;
    const n = nativeSpawns.count;
    const req = { program: '/bin/sh', args: ['-c', 'true'], files: new Map<string, Uint8Array>() };
    expect(() => runNativeSync({ ...req, grant: null })).toThrow(NativeProgramsRefused);
    expect(() => runNativeSync({ ...req, grant: { kind: 'native-programs' } as NativeGrant })).toThrow(NativeProgramsRefused);
    await expect(runNative({ ...req, grant: null })).rejects.toThrow(NativeProgramsRefused);
    expect(() => runNativeSync({ ...req } as unknown as Parameters<typeof runNativeSync>[0])).toThrow(NativeProgramsRefused);
    expect(spawned.length).toBe(before);
    expect(nativeSpawns.count).toBe(n);
    // The control: with the grant the same call does reach child_process.
    const r = runNativeSync({ ...req, grant: granted() });
    expect(r.status).toBe(0);
    expect(spawned.slice(before)).toEqual(['/bin/sh']);
  });
});

describe('biber without the grant', () => {
  const ctx = {
    jobname: 'doc',
    read: (p: string) => (p === '/p/doc.bcf' ? new TextEncoder().encode('<bcf:controlfile></bcf:controlfile>') : null),
    kind: () => null,
    list: () => null,
  } as unknown as generation.ToolContext;

  it('reports needs: native-programs once and starts nothing', async () => {
    const before = spawned.length;
    const r = await biberTool({ program: '/bin/sh', binDir: '/bin', grant: null }).run(ctx);
    expect(r.outputs).toEqual([]);
    expect(r.diagnostics).toEqual([BIBER_NEEDS_GRANT]);
    expect(BIBER_NEEDS_GRANT).toMatchObject({ severity: 'warning', needs: 'native-programs' });
    expect(spawned.length).toBe(before);
  });
});

describe('shell escape without the grant', () => {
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

  it('full is restricted, and a restricted program that would run natively is refused', () => {
    const before = spawned.length;
    const asked: string[] = [];
    const runner = new ShellEscapeRunner({
      host,
      policy: { level: 'full', requested: 'full', commands: ['echo'] },
      cnf: new Cnf({}),
      binDir: '/bin',
      onNeedsGrant: (c) => asked.push(c),
    });
    expect(runner.options.policy.level).toBe('restricted');
    expect(runner.system('sh -c "echo hi > x"')).toBe(-1);
    // On the restricted list and present in the bin directory: would run natively, and does not.
    expect(runner.system('echo hi')).toBe(-1);
    expect(spawned.length).toBe(before);
    expect(asked).toContain('echo hi');
    expect(runner.diagnostics.join('\n')).toMatch(/echo is a program installed on this computer, and this project has not been allowed to run programs/);
  });
});
