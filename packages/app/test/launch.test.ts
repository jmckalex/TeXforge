// Folders on the command line, and the automation switches.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { foldersFromArgv, readLaunch } from '../src/main/launch.ts';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tf-launch-'));
  await writeFile(path.join(dir, 'file.tex'), '');
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('foldersFromArgv', () => {
  it('in development skips the app path and switches, keeps folders, drops files', () => {
    expect(foldersFromArgv(['electron', '--inspect=0', '/app', dir, path.join(dir, 'file.tex'), '--x'], false)).toEqual([dir]);
  });

  it('packaged, every positional argument is a candidate; relative paths resolve against cwd', () => {
    expect(foldersFromArgv(['TeXforge', '.'], true, dir)).toEqual([dir]);
    expect(foldersFromArgv(['TeXforge', '/no/such/folder'], true)).toEqual([]);
  });
});

describe('readLaunch', () => {
  it('reads the switches from the environment only', () => {
    expect(readLaunch(['e', '/app'], { TEXFORGE_HEADLESS: '1', TEXFORGE_USER_DATA: dir }, false)).toEqual({ headless: true, userData: dir, folders: [] });
    expect(readLaunch(['e', '/app', '--headless'], {}, false)).toEqual({ headless: false, userData: null, folders: [] });
  });
});
