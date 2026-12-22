/**
 * MiKTeX as the TeX installation (docs/10 §1b, texdist miktex.ts): its roots found by reading
 * files only, in made-up Linux, macOS and Windows layouts as MiKTeX's own code lays them out
 * (Session/StartupConfig.cpp and its Unix and Windows halves), TeX Live preferred, the trees and
 * their fingerprints, the ls-R TeXforge makes, and the package database.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { findTexLive } from '../src/discover.ts';
import { parseLsR } from '../src/lsr.ts';
import { findMiKTeX, fndbOf, miktexPackages, MiKTeXPackages, MiKTeXRootDisk, parseIni, walkMiKTeXRoot } from '../src/miktex.ts';
import type { MiKTeXRegistry } from '../src/miktex.ts';
import { onMissing } from '../src/packages/service.ts';
import { bundledBaseCnf, openTrees } from '../src/trees.ts';
import { fakeHost } from '../src/platform.ts';
import type { HostEnv, MemoryHostFs } from '../src/platform.ts';

type FakeHost = HostEnv & { fs: MemoryHostFs };
const md5 = (s: string) => createHash('md5').update(s).digest('hex');

const MANIFESTS = [
  '[natbib]',
  'run[]=texmf/tex/latex/natbib/natbib.sty',
  'run[]=texmf/bibtex/bst/natbib/plainnat.bst',
  '[babel-german]',
  'run[]=texmf/tex/latex/babel-german/ngerman.ldf',
  '[_miktex-misc]',
  'run[]=texmf/tex/latex/natbib/natbib.sty',
  '[lua-uni-algos]',
  'run[]=texmf/tex/luatex/lua-uni-algos/lua-uni-data.lua',
  '',
].join('\r\n');

/** An installation root as MiKTeX's setup leaves it: its config, package records, a LaTeX kernel, docs. */
function installRoot(host: FakeHost, root: string, withKernel = true): void {
  const j = (...s: string[]) => host.path.join(root, ...s);
  host.fs
    .file(j('miktex', 'config', 'package-manifests.ini'), MANIFESTS)
    .file(j('miktex', 'config', 'cp227.tcx'), '% tcx')
    .file(j('miktex', 'bin', 'x64', 'stub'), '')
    .file(j('tpm', 'packages', 'latex.tpm'), '')
    .file(j('tex', 'generic', 'tex-ini-files', 'pdftexconfig.tex'), '')
    .file(j('doc', 'latex', 'base', 'usrguide.pdf'), '')
    .file(j('source', 'latex', 'base', 'ltclass.dtx'), '');
  if (withKernel) host.fs.file(j('tex', 'latex', 'base', 'latex.ltx'), '% kernel');
}

/** A data root with an FNDB for each root, named as MiKTeX names them (the md5 of the root's path, `hashed` as given). */
function fndbs(host: FakeHost, dataRoot: string, roots: string[], hashed: (p: string) => string = (p) => p): void {
  for (const r of roots) host.fs.file(host.path.join(dataRoot, 'miktex', 'data', 'le', `${md5(hashed(r))}.fndb-5`), 'FNDB');
}

describe('parseIni', () => {
  it("reads MiKTeX's INI files: sections, key[]= lists, comments, CRLF", () => {
    const ini = parseIni(';;; MiKTeX startup information\r\n\r\n[Paths]\r\n;; user root directories\r\nUserRoots=/home/u/mytexmf\r\n[Setup]\r\nVersion=26.5\r\n[x]\r\nrun[]=a\r\nrun[]=b\r\n');
    expect(ini.get('Paths')?.get('UserRoots')).toEqual(['/home/u/mytexmf']);
    expect(ini.get('Setup')?.get('Version')).toEqual(['26.5']);
    expect(ini.get('x')?.get('run')).toEqual(['a', 'b']);
  });
});

describe('finding MiKTeX on Linux', () => {
  it("a user's installation (~/.miktex/texmfs), as the deb's miktexsetup leaves it", () => {
    const host = fakeHost('linux', { env: { PATH: '/usr/bin' } });
    const t = '/home/user/.miktex/texmfs';
    installRoot(host, `${t}/install`);
    host.fs.dir(`${t}/config/miktex/config`).file(`${t}/config/miktex/config/miktexstartup.ini`, '[Setup]\nVersion=26.5\n');
    fndbs(host, `${t}/data`, [`${t}/config`, `${t}/data`, `${t}/install`]);
    host.fs.file('/usr/bin/initexmf', 'b').file('/usr/bin/miktex-pdftex', 'b');
    const m = findMiKTeX(host)!;
    expect(m.roots.map((r) => [r.kind, r.path])).toEqual([
      ['user-config', `${t}/config`],
      ['user-data', `${t}/data`],
      ['user-install', `${t}/install`],
    ]);
    expect(m.roots.every((r) => r.fndb?.endsWith('.fndb-5'))).toBe(true);
    expect(m).toMatchObject({ installRoot: `${t}/install`, binDir: '/usr/bin', foundBy: 'path', version: '26.5', shared: false, portable: false });
    expect(m.packageManifests).toBe(`${t}/install/miktex/config/package-manifests.ini`);
    expect(m.startupFiles).toEqual([`${t}/config/miktex/config/miktexstartup.ini`]);
    expect(findTexLive(host)).toMatchObject({ kind: 'miktex' });
  });

  it("a shared setup: the user's roots, then /var/lib, /var/cache and /usr/local/share's", () => {
    const host = fakeHost('linux', { env: { PATH: '/usr/bin' } });
    host.fs.file('/usr/bin/initexmf', 'b');
    installRoot(host, '/usr/local/share/miktex-texmf');
    host.fs.file('/var/lib/miktex-texmf/miktex/config/miktexstartup.ini', '[Setup]\nVersion=26.5\n').dir('/var/cache/miktex-texmf/miktex');
    fndbs(host, '/var/cache/miktex-texmf', ['/var/lib/miktex-texmf', '/var/cache/miktex-texmf', '/usr/local/share/miktex-texmf']);
    // A user who has run MiKTeX once: config and data of their own, no installation root.
    host.fs.dir('/home/user/.miktex/texmfs/config/miktex/config').dir('/home/user/.miktex/texmfs/data/miktex');
    const m = findMiKTeX(host)!;
    expect(m.roots.map((r) => r.kind)).toEqual(['user-config', 'user-data', 'common-config', 'common-data', 'common-install']);
    expect(m.installRoot).toBe('/usr/local/share/miktex-texmf');
    expect(m.roots.find((r) => r.kind === 'common-install')?.fndb).toBe(`/var/cache/miktex-texmf/miktex/data/le/${md5('/usr/local/share/miktex-texmf')}.fndb-5`);
    expect(m.startupFiles).toEqual(['/var/lib/miktex-texmf/miktex/config/miktexstartup.ini']);
  });

  it("a root the user registered ([Paths] UserRoots) is searched between their data and installation roots", () => {
    const host = fakeHost('linux');
    const t = '/home/user/.miktex/texmfs';
    installRoot(host, `${t}/install`);
    host.fs.file(`${t}/config/miktex/config/miktexstartup.ini`, '[Paths]\nUserRoots=/home/user/mytexmf:/home/user/gone\n[Setup]\nVersion=26.5\n').dir(`${t}/data`);
    host.fs.file('/home/user/mytexmf/tex/latex/mine/mine.sty', '');
    const m = findMiKTeX(host)!;
    expect(m.roots.map((r) => [r.kind, r.path])).toEqual([
      ['user-config', `${t}/config`],
      ['user-data', `${t}/data`],
      ['user-root', '/home/user/mytexmf'],
      ['user-install', `${t}/install`],
    ]);
    expect(m.foundBy).toBe('search');
  });

  it('MIKTEX_USERCONFIG and the rest come before every other source', () => {
    const host = fakeHost('linux', { env: { MIKTEX_USERCONFIG: '/x/config', MIKTEX_USERDATA: '/x/data', MIKTEX_USERINSTALL: '/x/install' } });
    installRoot(host, '/x/install');
    host.fs.dir('/x/config').dir('/x/data');
    installRoot(host, '/home/user/.miktex/texmfs/install');
    const m = findMiKTeX(host)!;
    expect(m.roots.map((r) => r.path)).toEqual(['/x/config', '/x/data', '/x/install']);
    expect(m.foundBy).toBe('environment');
  });

  it('set up but nothing installed yet (no LaTeX kernel): not an installation to typeset with', () => {
    const host = fakeHost('linux');
    installRoot(host, '/home/user/.miktex/texmfs/install', false);
    expect(findMiKTeX(host)).toBeNull();
    expect(findTexLive(host).kind).toBe('none');
  });
});

describe('finding MiKTeX on macOS', () => {
  it('~/Library/Application Support/MiKTeX/texmfs, and the shared /Library one after it', () => {
    const host = fakeHost('darwin');
    const u = '/Users/user/Library/Application Support/MiKTeX/texmfs';
    const c = '/Library/Application Support/MiKTeX/texmfs';
    installRoot(host, `${u}/install`);
    host.fs.dir(`${u}/config`).dir(`${u}/data`).dir(`${c}/config`);
    installRoot(host, `${c}/install`);
    const m = findMiKTeX(host)!;
    expect(m.roots.map((r) => r.path)).toEqual([`${u}/config`, `${u}/data`, `${u}/install`, `${c}/config`, `${c}/install`]);
    expect(m.installRoot).toBe(`${u}/install`);
  });
});

describe('finding MiKTeX on Windows', () => {
  const env = (extra: Record<string, string> = {}) => ({
    APPDATA: 'C:\\Users\\user\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\user\\AppData\\Local',
    ProgramFiles: 'C:\\Program Files',
    ProgramData: 'C:\\ProgramData',
    PATHEXT: '.COM;.EXE;.BAT',
    ...extra,
  });

  it('installed "for me only": %APPDATA%, %LOCALAPPDATA% and %LOCALAPPDATA%\\Programs\\MiKTeX, programs on the PATH', () => {
    const inst = 'C:\\Users\\user\\AppData\\Local\\Programs\\MiKTeX';
    const host = fakeHost('win32', { env: env({ PATH: `C:\\Windows;${inst}\\miktex\\bin\\x64` }) });
    installRoot(host, inst);
    host.fs.file(`${inst}\\miktex\\bin\\x64\\initexmf.exe`, 'b').file(`${inst}\\miktex\\bin\\x64\\kpsewhich.exe`, 'b');
    host.fs.dir('C:\\Users\\user\\AppData\\Roaming\\MiKTeX\\miktex\\config');
    // The FNDB is named by the md5 of the path as MiKTeX compares paths: forward slashes, lower case.
    fndbs(host, 'C:\\Users\\user\\AppData\\Local\\MiKTeX', [inst], (p) => p.replace(/\\/g, '/').toLowerCase());
    let ran = false;
    host.run = () => {
      ran = true;
      return null;
    };
    const d = findTexLive(host);
    // MiKTeX's kpsewhich.exe is not taken for TeX Live's, and is never run.
    expect(ran).toBe(false);
    expect(d.kind).toBe('miktex');
    if (d.kind !== 'miktex') return;
    const m = d.miktex;
    expect(m.roots.map((r) => [r.kind, r.path])).toEqual([
      ['user-config', 'C:\\Users\\user\\AppData\\Roaming\\MiKTeX'],
      ['user-data', 'C:\\Users\\user\\AppData\\Local\\MiKTeX'],
      ['user-install', inst],
    ]);
    expect(m.binDir).toBe(`${inst}\\miktex\\bin\\x64`);
    expect(m.shared).toBe(false);
    // the package database is the per-user installation's (the advice and the install button)
    expect(m.packageManifests).toBe(`${inst}\\miktex\\config\\package-manifests.ini`);
    expect(m.roots[2]!.fndb).toBe(`C:\\Users\\user\\AppData\\Local\\MiKTeX\\miktex\\data\\le\\${md5('c:/users/user/appdata/local/programs/miktex')}.fndb-5`);
    expect(d.searched.some((s) => s.includes("(MiKTeX's)"))).toBe(true);
  });

  it('installed for all users: C:\\Program Files\\MiKTeX and C:\\ProgramData\\MiKTeX, after the user\'s own roots', () => {
    const inst = 'C:\\Program Files\\MiKTeX';
    const host = fakeHost('win32', { env: env({ PATH: `${inst}\\miktex\\bin\\x64` }) });
    installRoot(host, inst);
    host.fs.file(`${inst}\\miktex\\bin\\x64\\miktex-pdftex.exe`, 'b').dir('C:\\ProgramData\\MiKTeX\\miktex\\config');
    host.fs.dir('C:\\Users\\user\\AppData\\Roaming\\MiKTeX').dir('C:\\Users\\user\\AppData\\Local\\MiKTeX');
    const m = findMiKTeX(host)!;
    expect(m.roots.map((r) => r.kind)).toEqual(['user-config', 'user-data', 'common-config', 'common-install']);
    expect(m).toMatchObject({ installRoot: inst, shared: true, foundBy: 'path' });
  });

  it("the registry, read only through a reader the caller gives: a root added in MiKTeX Console", () => {
    const inst = 'C:\\Users\\user\\AppData\\Local\\Programs\\MiKTeX';
    const host = fakeHost('win32', { env: env({ PATH: `${inst}\\miktex\\bin\\x64` }) });
    installRoot(host, inst);
    host.fs.file(`${inst}\\miktex\\bin\\x64\\initexmf.exe`, 'b').file('D:\\texmf\\tex\\latex\\mine\\mine.sty', '');
    const asked: string[] = [];
    const registry: MiKTeXRegistry = (hive, value) => {
      asked.push(`${hive}:${value}`);
      return hive === 'HKCU' && value === 'UserRoots' ? 'D:\\texmf' : null;
    };
    expect(findMiKTeX(host)!.roots.map((r) => r.path)).not.toContain('D:\\texmf');
    const m = findMiKTeX(host, { registry })!;
    expect(m.roots.map((r) => [r.kind, r.path])).toEqual([
      ['user-root', 'D:\\texmf'],
      ['user-install', inst],
    ]);
    expect(asked).toContain('HKCU:UserRoots');
    expect(asked).not.toContain('HKLM:UserRoots');
  });

  it('a portable MiKTeX named in settings: its texmfs folder, or its installation root', () => {
    const p = 'E:\\MiKTeX Portable\\texmfs';
    const host = fakeHost('win32', { env: env({ TEXFORGE_TEXMF: p }) });
    installRoot(host, `${p}\\install`);
    host.fs.dir(`${p}\\config`).dir(`${p}\\data`);
    const d = findTexLive(host);
    expect(d.kind === 'miktex' && d.miktex.roots.map((r) => r.kind)).toEqual(['user-config', 'user-data', 'user-install']);
    expect(d.kind === 'miktex' && d.miktex).toMatchObject({ foundBy: 'settings', portable: true });
    const byInstall = findMiKTeX(host, { settingsPath: `${p}\\install` })!;
    expect(byInstall.roots.map((r) => r.path)).toEqual([`${p}\\config`, `${p}\\data`, `${p}\\install`]);
  });

  it("fndbOf: the path as MiKTeX hashes it on Windows (forward slashes, lower case), then other spellings", () => {
    const host = fakeHost('win32');
    host.fs.file(`C:\\d\\miktex\\data\\le\\${md5('c:/x/install')}.fndb-5`, '');
    expect(fndbOf(host, 'C:\\X\\install', 'C:\\d')).toBe(`C:\\d\\miktex\\data\\le\\${md5('c:/x/install')}.fndb-5`);
    expect(fndbOf(host, 'C:\\Y', 'C:\\d')).toBeNull();
  });
});

describe('TeX Live first', () => {
  function both(env: Record<string, string> = {}): FakeHost {
    const host = fakeHost('linux', { env: { PATH: '/usr/local/texlive/2025/bin/x86_64-linux:/usr/bin', ...env } });
    host.fs
      .file('/usr/local/texlive/2025/bin/x86_64-linux/kpsewhich', 'b')
      .file('/usr/local/texlive/2025/texmf-dist/web2c/texmf.cnf', bundledBaseCnf().text)
      .file('/usr/local/texlive/2025/texmf-dist/ls-R', '% ls-R -- filename database for kpathsea; do not change this line.\n')
      .file('/usr/local/texlive/2025/tlpkg/texlive.tlpdb', '');
    host.fs.file('/usr/bin/initexmf', 'b');
    installRoot(host, '/home/user/.miktex/texmfs/install');
    return host;
  }

  it('both installed: TeX Live; TEXFORGE_MIKTEX=first: MiKTeX; =off: never MiKTeX', () => {
    expect(findTexLive(both()).kind).toBe('texlive');
    expect(findTexLive(both({ TEXFORGE_MIKTEX: 'first' })).kind).toBe('miktex');
    const off = both({ TEXFORGE_MIKTEX: 'off' });
    off.fs.file('/usr/local/texlive/2025/bin/x86_64-linux/kpsewhich', 'b');
    expect(findTexLive(off, { ignorePath: true, settingsPath: null }).kind).toBe('texlive');
    const onlyMiKTeX = fakeHost('linux', { env: { TEXFORGE_MIKTEX: 'off' } });
    installRoot(onlyMiKTeX, '/home/user/.miktex/texmfs/install');
    expect(findTexLive(onlyMiKTeX).kind).toBe('none');
  });

  it("MiKTeX's kpsewhich on the PATH (a link to miktex-kpsewhich) is not taken for TeX Live's", () => {
    const host = fakeHost('linux', { env: { PATH: '/usr/bin' } });
    host.fs.file('/usr/bin/miktex-kpsewhich', 'b').link('/usr/bin/kpsewhich', '/usr/bin/miktex-kpsewhich');
    installRoot(host, '/home/user/.miktex/texmfs/install');
    let ran = false;
    host.run = () => {
      ran = true;
      return '/somewhere\n';
    };
    expect(findTexLive(host).kind).toBe('miktex');
    expect(ran).toBe(false);
  });
});

describe("MiKTeX's roots as TeX trees", () => {
  const tmp = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'tf-miktex-'));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  function linuxUser(): { host: FakeHost; t: string } {
    const host = fakeHost('linux');
    const t = '/home/user/.miktex/texmfs';
    installRoot(host, `${t}/install`);
    host.fs.file(`${t}/config/tex/generic/config/language.dat`, 'english hyphen.tex\n').file(`${t}/data/fonts/map/pdftex/pdftex.map`, '');
    host.fs.file(`${t}/data/miktex/log/pdflatex.log`, '');
    fndbs(host, `${t}/data`, [`${t}/config`, `${t}/data`, `${t}/install`]);
    return { host, t };
  }

  it('in MiKTeX order after the per-user tree, each with an ls-R TeXforge makes; WEB2C finds miktex/config', () => {
    const { host, t } = linuxUser();
    const ts = openTrees({ host, userTree: null, indexCache: null });
    expect(ts.kind).toBe('miktex');
    expect(ts.miktex?.installRoot).toBe(`${t}/install`);
    expect(ts.trees.slice(1).map((e) => [e.role, e.hostPath, e.hasLsR, e.dbOnly])).toEqual([
      ['sysconfig', `${t}/config`, true, true],
      ['sysvar', `${t}/data`, true, true],
      ['dist', `${t}/install`, true, true],
    ]);
    expect(ts.texmfCnf).toMatch(/TEXMFDIST = \/t\/3\n/);
    expect(ts.texmfCnf).toContain('TEXMF = {!!/t/1,!!/t/2,!!/t/3}');
    // The MiKTeX base comes before TeX Live's texmf.cnf: its WEB2C is the one kpathsea takes.
    const cnf = ts.engineCnf('pdftex');
    expect(cnf.path('WEB2C').map((e) => e.dir)).toContain('/t/3/miktex/config');
    expect(ts.texLiveDirs).toEqual([`${t}/config`, `${t}/data`, `${t}/install`]);
    // The install root's ls-R: TDS, MiKTeX's config, no doc/, source/ or MiKTeX's working files.
    const lsr = new TextDecoder().decode(ts.trees[3]!.source.read('ls-R')!);
    const ix = parseLsR(lsr);
    expect(ix.get('latex.ltx')).toEqual(['tex/latex/base']);
    expect(ix.get('cp227.tcx')).toEqual(['miktex/config']);
    expect(ix.has('usrguide.pdf') || ix.has('ltclass.dtx') || ix.has('stub')).toBe(false);
    const data = parseLsR(new TextDecoder().decode(ts.trees[2]!.source.read('ls-R')!));
    expect(data.has('pdftex.map')).toBe(true);
    expect(data.has('pdflatex.log')).toBe(false);
  });

  it('fingerprints from the FNDB and its change log: a package installed changes only its root', () => {
    const { host, t } = linuxUser();
    const a = openTrees({ host, userTree: null, indexCache: null });
    expect(openTrees({ host, userTree: null, indexCache: null }).fingerprint).toBe(a.fingerprint);
    host.fs.mtimeMs += 1000;
    host.fs.file(`${t}/data/miktex/data/le/${md5(`${t}/install`)}.fndb-5.log`, '+tex/latex/natbib/natbib.sty\n');
    const b = openTrees({ host, userTree: null, indexCache: null });
    expect(b.fingerprint).not.toBe(a.fingerprint);
    expect(b.trees.map((e) => e.fingerprint).slice(1, 3)).toEqual(a.trees.map((e) => e.fingerprint).slice(1, 3));
    expect(b.trees[3]!.fingerprint).not.toBe(a.trees[3]!.fingerprint);
  });

  it('a root without an FNDB is walked at each open, its listing the fingerprint', () => {
    const host = fakeHost('linux');
    installRoot(host, '/home/user/.miktex/texmfs/install');
    const a = openTrees({ host, userTree: null, indexCache: null });
    expect(a.miktex?.roots[0]!.fndb).toBeNull();
    expect(parseLsR(new TextDecoder().decode(a.trees[1]!.source.read('ls-R')!)).get('latex.ltx')).toEqual(['tex/latex/base']);
    host.fs.file('/home/user/.miktex/texmfs/install/tex/latex/natbib/natbib.sty', '');
    const b = openTrees({ host, userTree: null, indexCache: null });
    expect(b.trees[1]!.fingerprint).not.toBe(a.trees[1]!.fingerprint);
    expect(parseLsR(new TextDecoder().decode(b.trees[1]!.source.read('ls-R')!)).get('natbib.sty')).toEqual(['tex/latex/natbib']);
  });

  it("the ls-R is made on the first question, kept under the root's fingerprint, and read back", () => {
    const { host, t } = linuxUser();
    const cache = nodePath.join(tmp, 'ls-R');
    const ts = openTrees({ host, userTree: null, indexCache: cache });
    const disk = ts.trees[3]!.source as MiKTeXRootDisk;
    expect(disk.made).toBeNull();
    disk.read('ls-R');
    expect(typeof disk.made).toBe('number');
    const again = openTrees({ host, userTree: null, indexCache: cache }).trees[3]!.source as MiKTeXRootDisk;
    expect(new TextDecoder().decode(again.read('ls-R')!)).toBe(walkMiKTeXRoot(host, `${t}/install`).lsR);
    expect(again.made).toBe('cache');
    expect(fs.readdirSync(cache).filter((n) => n.startsWith('miktex-')).length).toBe(1);
  });
});

describe("MiKTeX's package database", () => {
  it('file name → packages, its own _miktex collections left out', () => {
    const ix = MiKTeXPackages.parse(MANIFESTS);
    expect(ix.providers('natbib.sty')).toEqual(['natbib']);
    expect(ix.providers('ngerman.ldf')).toEqual(['babel-german']);
    expect(ix.providers('lua-uni-data.lua')).toEqual(['lua-uni-algos']);
    expect(ix.providers('nothing.sty')).toEqual([]);
  });

  it("an ordinary user of a shared setup, before and after a package installed for them: the shared installation's database", () => {
    const user = (name: string) => ({ APPDATA: `C:\\Users\\${name}\\AppData\\Roaming`, LOCALAPPDATA: `C:\\Users\\${name}\\AppData\\Local`, ProgramFiles: 'C:\\Program Files', ProgramData: 'C:\\ProgramData', PATHEXT: '.EXE', PATH: 'C:\\Program Files\\MiKTeX\\miktex\\bin\\x64' });
    const shared = 'C:\\Program Files\\MiKTeX\\miktex\\config\\package-manifests.ini';
    // no MiKTeX folder of their own yet (Windows 11 on Arm, 2026-12-20: the owner's account)
    const fresh = fakeHost('win32', { env: user('bob') });
    installRoot(fresh, 'C:\\Program Files\\MiKTeX');
    const b = findMiKTeX(fresh)!;
    expect(b).toMatchObject({ installRoot: 'C:\\Program Files\\MiKTeX', packageManifests: shared });
    expect(miktexPackages(fresh, b)!.providers('natbib.sty')).toEqual(['natbib']);
    // After MiKTeX installed a package for them (no --admin): %APPDATA%\MiKTeX, a root with its own
    // short database (that package only). The shared installation's, which lists every package,
    // is still the one read; their root is searched first.
    const host = fakeHost('win32', { env: user('ann') });
    installRoot(host, 'C:\\Program Files\\MiKTeX');
    const own = 'C:\\Users\\ann\\AppData\\Roaming\\MiKTeX';
    host.fs.file(`${own}\\miktex\\config\\package-manifests.ini`, '[siunitx]\nrun[]=texmf/tex/latex/siunitx/siunitx.sty\n').file(`${own}\\tex\\latex\\siunitx\\siunitx.sty`, '');
    const m = findMiKTeX(host)!;
    expect(m.roots[0]).toMatchObject({ kind: 'user-config', path: own });
    expect(m).toMatchObject({ installRoot: 'C:\\Program Files\\MiKTeX', packageManifests: shared });
    expect(miktexPackages(host, m)!.providers('natbib.sty')).toEqual(['natbib']);
  });

  it('onMissing with MiKTeX: the package to install with MiKTeX Console, nothing run', async () => {
    const host = fakeHost('linux');
    installRoot(host, '/home/user/.miktex/texmfs/install');
    const trees = openTrees({ host, userTree: null, indexCache: null });
    const r = await onMissing('natbib.sty', undefined, { trees, index: null });
    expect(r).toMatchObject({ action: 'report', package: 'natbib' });
    expect(r.message).toContain('miktex packages install natbib');
    expect((await onMissing('nothing.sty', undefined, { trees, index: null })).message).toContain('no MiKTeX package');
  });
});
