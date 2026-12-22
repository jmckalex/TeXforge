// The lock between processes around preparation jobs (host/prepare-lock.ts; docs/23-mcp.md §6):
// the window and MCP servers share a data folder and do not make the same thing twice at once.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { heldLocks, lockFile, STALE_MS, takeLock } from '../src/host/prepare-lock.ts';
import { lockName } from '../src/host/prepare.ts';

const dirs: string[] = [];
const scratch = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-lock-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('the preparation lock between processes', () => {
  test('taken, counted within the process, released by the last, file gone', async () => {
    const d = scratch();
    const a = await takeLock(d, 'format-latex');
    const b = await takeLock(d, 'format-latex');
    const file = lockFile(d, 'format-latex');
    expect(fs.readFileSync(file, 'utf8')).toBe(`${process.pid} ${os.hostname()}`);
    a();
    a();
    expect(fs.existsSync(file)).toBe(true);
    b();
    expect(fs.existsSync(file)).toBe(false);
    expect(heldLocks()).toEqual([]);
  });

  test('another live process’s lock is waited for; taken when it goes', async () => {
    const d = scratch();
    const file = lockFile(d, 'luaseed');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // the parent process (vitest's) stands for another TeXforge: alive, on this host
    fs.writeFileSync(file, `${process.ppid} ${os.hostname()}`);
    let got = false;
    const p = takeLock(d, 'luaseed').then((u) => ((got = true), u));
    await new Promise((r) => setTimeout(r, 600));
    expect(got).toBe(false);
    fs.rmSync(file);
    const unlock = await p;
    expect(fs.readFileSync(file, 'utf8')).toBe(`${process.pid} ${os.hostname()}`);
    unlock();
  });

  test('a lock left behind is broken: its process gone, or not touched for too long', async () => {
    const d = scratch();
    const file = lockFile(d, 'context');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `99999999 ${os.hostname()}`);
    (await takeLock(d, 'context'))();
    fs.writeFileSync(file, `${process.ppid} ${os.hostname()}`);
    const old = new Date(Date.now() - STALE_MS - 1000);
    fs.utimesSync(file, old, old);
    (await takeLock(d, 'context'))();
    expect(fs.existsSync(file)).toBe(false);
  });

  test('a data folder where no lock can be made: no lock, no failure', async () => {
    const d = scratch();
    fs.writeFileSync(path.join(d, 'locks'), 'a file where the folder would be');
    const unlock = await takeLock(d, 'xeseed');
    unlock();
    expect(heldLocks()).toEqual([]);
  });

  test('names: a format by its kind; LuaLaTeX’s faces with its seed', () => {
    const resources = {} as never;
    expect(lockName({ job: 'format', resources, prefer: 'auto', kind: 'lualatex', key: 'k', cacheDir: '/c' })).toBe('format-lualatex');
    expect(lockName({ job: 'luaface', resources, prefer: 'auto', dir: '/d', faces: [], now: 0, cacheDir: '/c', format: 'lualatex' })).toBe('luaseed');
    expect(lockName({ job: 'xeseed', resources, prefer: 'auto' })).toBe('xeseed');
  });
});
