// Windows and Linux: where the core keeps its data, what a project allowed to run programs is
// told on Windows, and the release guard against --no-sandbox (handover/win-linux.md).

import { describe, expect, it } from 'vitest';

import { coreDataDir } from '../src/main/data-dir.ts';
import { programsUnavailableNotice } from '../src/main/programs.ts';
import { refuseUnsandboxed, UNSANDBOXED_REFUSAL } from '../src/main/release-guard.ts';

describe('coreDataDir', () => {
  const userData = '/u/data';
  it('macOS, or a user data folder given (TEXFORGE_USER_DATA): the user data folder, as before', () => {
    expect(coreDataDir({ platform: 'darwin', userData, userDataGiven: false, env: {}, home: '/Users/a' })).toBe(userData);
    expect(coreDataDir({ platform: 'win32', userData, userDataGiven: true, env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, home: 'C:\\Users\\a' })).toBe(userData);
    expect(coreDataDir({ platform: 'linux', userData, userDataGiven: true, env: { XDG_DATA_HOME: '/x' }, home: '/home/a' })).toBe(userData);
  });

  it('Windows: %LOCALAPPDATA%\\TeXforge (not the roaming profile), else under the home folder', () => {
    expect(coreDataDir({ platform: 'win32', userData, userDataGiven: false, env: { LOCALAPPDATA: 'D:\\Local' }, home: 'C:\\Users\\a' })).toBe('D:\\Local\\TeXforge');
    expect(coreDataDir({ platform: 'win32', userData, userDataGiven: false, env: {}, home: 'C:\\Users\\a' })).toBe('C:\\Users\\a\\AppData\\Local\\TeXforge');
    expect(coreDataDir({ platform: 'win32', userData, userDataGiven: false, env: { LOCALAPPDATA: 'relative' }, home: 'C:\\Users\\a' })).toBe('C:\\Users\\a\\AppData\\Local\\TeXforge');
  });

  it('Linux: $XDG_DATA_HOME/texforge, else ~/.local/share/texforge (a relative XDG path is ignored, as the spec says)', () => {
    expect(coreDataDir({ platform: 'linux', userData, userDataGiven: false, env: { XDG_DATA_HOME: '/data' }, home: '/home/a' })).toBe('/data/texforge');
    expect(coreDataDir({ platform: 'linux', userData, userDataGiven: false, env: {}, home: '/home/a' })).toBe('/home/a/.local/share/texforge');
    expect(coreDataDir({ platform: 'linux', userData, userDataGiven: false, env: { XDG_DATA_HOME: 'rel' }, home: '/home/a' })).toBe('/home/a/.local/share/texforge');
  });
});

describe('programsUnavailableNotice', () => {
  it('only on Windows, saying what still works', () => {
    expect(programsUnavailableNotice('darwin')).toBeNull();
    expect(programsUnavailableNotice('linux')).toBeNull();
    const n = programsUnavailableNotice('win32')!;
    expect(n.message).toMatch(/does not run programs installed on the computer on Windows yet/);
    expect(n.detail).toMatch(/BibTeX, biber, makeindex/);
    expect(n.buttons).toEqual(['OK']);
  });
});

describe('refuseUnsandboxed', () => {
  const has = (...names: string[]) => (s: string) => names.includes(s);
  it('Windows and Linux refuse --no-sandbox; macOS is not checked; other switches pass', () => {
    expect(refuseUnsandboxed(has('no-sandbox'), 'linux')).toBe(true);
    expect(refuseUnsandboxed(has('no-sandbox'), 'win32')).toBe(true);
    expect(refuseUnsandboxed(has('no-sandbox'), 'darwin')).toBe(false);
    expect(refuseUnsandboxed(has('disable-gpu'), 'linux')).toBe(false);
    expect(refuseUnsandboxed(has(), 'linux')).toBe(false);
    expect(UNSANDBOXED_REFUSAL).toMatch(/install the \.deb/);
  });
});
