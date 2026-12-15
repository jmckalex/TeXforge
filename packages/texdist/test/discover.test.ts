/**
 * Tree discovery and fingerprints (docs/10 §1–2): this machine's TeX Live, and fake macOS,
 * Windows, Linux and Debian layouts.
 */
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { describe, expect, it } from 'vitest';
import { braceExpand, Cnf, parseCnf } from '../src/cnf.ts';
import { findTexLive } from '../src/discover.ts';
import { appDirs, fakeHost, nodeHost } from '../src/platform.ts';
import type { HostEnv } from '../src/platform.ts';
import { bundledBaseCnf, openTrees } from '../src/trees.ts';
import { texliveBin } from './support/fixtures.ts';

const TL_CNF = bundledBaseCnf().text;
const LSR = '% ls-R -- filename database for kpathsea; do not change this line.\n./:\nls-R\ntex\n\n./tex:\nlatex\n';

describe('texmf.cnf semantics', () => {
  it('first definition wins; NAME.prog before NAME; continuation; comments; ; as :', () => {
    const c = new Cnf({ progname: 'pdftex', overrides: { SELFAUTOPARENT: '/r' } })
      .add('A = first % comment\nA = second\nB.pdftex = prog\nB = plain\nC = one\\\n  two\nD = $A/x;y\nE = {a,b}/c\n#comment\n', 'one')
      .add('A = third\nF = later\n', 'two');
    expect(c.value('A')).toBe('first');
    expect(c.value('B')).toBe('prog');
    expect(c.withProgram('luatex').value('B')).toBe('plain');
    expect(c.value('C')).toBe('one  two');
    expect(c.value('F')).toBe('later');
    expect(c.path('D').map((e) => e.dir)).toEqual(['first/x', 'y']);
    expect(c.path('E').map((e) => e.dir)).toEqual(['a/c', 'b/c']);
    expect(braceExpand('x{}y')).toEqual(['xy']);
    expect(braceExpand('{a,{b,c}}d')).toEqual(['ad', 'bd', 'cd']);
  });

  it('!! and // in path elements', () => {
    const c = new Cnf().add('T = !!/a//:/b\n');
    expect(c.path('T')).toEqual([
      { spec: '!!/a//', dir: '/a', dbOnly: true, recursive: true },
      { spec: '/b', dir: '/b', dbOnly: false, recursive: false },
    ]);
  });

  it("parses TeX Live's own texmf.cnf", () => {
    const a = parseCnf(TL_CNF);
    expect(a.length).toBeGreaterThan(200);
    const c = new Cnf({ overrides: { SELFAUTOPARENT: '/tl', SELFAUTOGRANDPARENT: '/', SELFAUTODIR: '/tl/bin', SELFAUTOLOC: '/tl/bin/x' }, home: '/home/u' }).add(TL_CNF);
    expect(c.value('TEXMFDIST')).toBe('/tl/texmf-dist');
    expect(c.path('TEXMF').map((e) => e.spec)).toContain('!!/tl/texmf-dist');
  });
});

/** A TeX Live root in a fake file system, as install-tl lays it out. */
function fakeTeXLive(host: HostEnv & { fs: ReturnType<typeof fakeHost>['fs'] }, root: string, arch: string, year = 2025) {
  const p = host.path;
  const exe = host.platform === 'win32' ? 'kpsewhich.exe' : 'kpsewhich';
  host.fs
    .file(p.join(root, 'bin', arch, exe), 'binary')
    .file(p.join(root, 'texmf-dist', 'web2c', 'texmf.cnf'), TL_CNF)
    .file(p.join(root, 'texmf-dist', 'ls-R'), LSR)
    .file(p.join(root, 'texmf-var', 'ls-R'), LSR)
    .file(p.join(root, 'texmf-config', 'ls-R'), LSR)
    .file(p.join(root, 'texmf.cnf'), '% local additions\nOSFONTDIR = /fonts\n')
    .file(p.join(root, 'release-texlive.txt'), `TeX Live (https://tug.org/texlive) version ${year}\n`)
    .file(p.join(root, 'tlpkg', 'texlive.tlpdb'), 'name 00texlive.config\n')
    .file(p.join(p.dirname(root), 'texmf-local', 'ls-R'), LSR);
}

describe('fake layouts', () => {
  it('macOS: /Library/TeX/texbin, a link into the newest TeX Live', () => {
    const host = fakeHost('darwin');
    fakeTeXLive(host, '/usr/local/texlive/2024', 'universal-darwin', 2024);
    fakeTeXLive(host, '/usr/local/texlive/2025', 'universal-darwin');
    host.fs.link('/Library/TeX/texbin', '/usr/local/texlive/2025/bin/universal-darwin');
    const d = findTexLive(host);
    expect(d.kind).toBe('texlive');
    if (d.kind !== 'texlive') return;
    expect(d.texlive.root).toBe('/usr/local/texlive/2025');
    expect(d.texlive.binDir).toBe('/usr/local/texlive/2025/bin/universal-darwin');
    expect(d.texlive.year).toBe(2025);
    expect(d.texlive.cnfFiles).toEqual(['/usr/local/texlive/2025/texmf.cnf', '/usr/local/texlive/2025/texmf-dist/web2c/texmf.cnf']);
    expect(d.texlive.trees.map((t) => [t.role, t.path, t.dbOnly])).toEqual([
      ['local', '/usr/local/texlive/texmf-local', true],
      ['sysconfig', '/usr/local/texlive/2025/texmf-config', true],
      ['sysvar', '/usr/local/texlive/2025/texmf-var', true],
      ['dist', '/usr/local/texlive/2025/texmf-dist', true],
    ]);
  });

  it('Windows: C:\\texlive\\<year>, found by searching and through the PATH', () => {
    const host = fakeHost('win32', { env: { SystemDrive: 'C:', USERPROFILE: 'C:\\Users\\user', PATHEXT: '.EXE;.BAT' } });
    fakeTeXLive(host, 'C:\\texlive\\2025', 'windows');
    host.fs.dir('C:\\Users\\user\\texmf'); // TEXMFHOME
    const d = findTexLive(host);
    expect(d.kind).toBe('texlive');
    if (d.kind !== 'texlive') return;
    expect(d.texlive.root).toBe('C:\\texlive\\2025');
    expect(d.texlive.binDir).toBe('C:\\texlive\\2025\\bin\\windows');
    expect(d.texlive.foundBy).toBe('search');
    expect(d.texlive.trees.map((t) => [t.role, t.path])).toEqual([
      ['home', 'C:\\Users\\user\\texmf'],
      ['local', 'C:\\texlive\\texmf-local'],
      ['sysconfig', 'C:\\texlive\\2025\\texmf-config'],
      ['sysvar', 'C:\\texlive\\2025\\texmf-var'],
      ['dist', 'C:\\texlive\\2025\\texmf-dist'],
    ]);
    // Through the PATH, kpsewhich is asked for the root (in kpathsea's forward-slash syntax).
    const viaPath = fakeHost('win32', { env: { SystemDrive: 'D:', PATH: 'C:\\Windows;C:\\texlive\\2025\\bin\\windows', PATHEXT: '.EXE' }, run: () => 'c:/texlive/2025\r\n' });
    fakeTeXLive(viaPath, 'C:\\texlive\\2025', 'windows');
    const d2 = findTexLive(viaPath);
    expect(d2.kind === 'texlive' && [d2.texlive.foundBy, d2.texlive.root]).toEqual(['kpsewhich', 'C:\\texlive\\2025']);
    // Per-user directories.
    const dirs = appDirs(fakeHost('win32', { env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' } }));
    expect(dirs).toEqual({ data: 'C:\\Users\\u\\AppData\\Local\\TeXforge', config: 'C:\\Users\\u\\AppData\\Roaming\\TeXforge' });
  });

  it('Linux: the newest /usr/local/texlive/<year>, ~/texmf as TEXMFHOME', () => {
    const host = fakeHost('linux', { env: { PATH: '/usr/bin:/bin' } });
    fakeTeXLive(host, '/usr/local/texlive/2023', 'x86_64-linux', 2023);
    fakeTeXLive(host, '/usr/local/texlive/2025', 'x86_64-linux');
    host.fs.file('/home/user/texmf/tex/latex/mine.sty', 'x');
    const d = findTexLive(host);
    expect(d.kind === 'texlive' && d.texlive.root).toBe('/usr/local/texlive/2025');
    if (d.kind !== 'texlive') return;
    expect(d.texlive.trees[0]).toEqual({ role: 'home', path: '/home/user/texmf', dbOnly: false, hasLsR: false });
    expect(appDirs(host)).toEqual({ data: '/home/user/.local/share/texforge', config: '/home/user/.config/texforge' });
    // ~/texlive/<year> (an install without root) is found too.
    const user = fakeHost('linux');
    fakeTeXLive(user, '/home/user/texlive/2025', 'aarch64-linux');
    expect(findTexLive(user).kind).toBe('texlive');
  });

  it('TEXMFHOME from the environment wins over texmf.cnf (as kpathsea), in its place in the order', () => {
    const host = fakeHost('linux', { env: { PATH: '/usr/bin:/bin', TEXMFHOME: '/data/mytexmf' } });
    fakeTeXLive(host, '/usr/local/texlive/2025', 'x86_64-linux');
    host.fs.file('/home/user/texmf/tex/latex/mine.sty', 'x');
    host.fs.file('/data/mytexmf/tex/latex/other.sty', 'x');
    const d = findTexLive(host);
    if (d.kind !== 'texlive') throw new Error('not found');
    expect(d.texlive.trees.filter((t) => t.role === 'home').map((t) => t.path)).toEqual(['/data/mytexmf']);
    expect(d.texlive.trees[0]!.path).toBe('/data/mytexmf');
    expect(d.texlive.cnf.value('TEXMFHOME')).toBe('/data/mytexmf');
  });

  it('Debian: programs in /usr/bin, texmf.cnf in /etc/texmf/web2c, trees in /usr/share', () => {
    const debCnf = [
      'TEXMFROOT = /usr/share/texlive',
      'TEXMFDIST = /usr/share/texlive/texmf-dist',
      'TEXMFMAIN = /usr/share/texmf',
      'TEXMFLOCAL = /usr/local/share/texmf',
      'TEXMFSYSVAR = /var/lib/texmf',
      'TEXMFSYSCONFIG = /etc/texmf',
      'TEXMFHOME = ~/texmf',
      'TEXMFVAR = ~/.texlive2022/texmf-var',
      'TEXMFCONFIG = ~/.texlive2022/texmf-config',
      'TEXMFAUXTREES = {}',
      'TEXMF = {$TEXMFAUXTREES$TEXMFCONFIG,$TEXMFVAR,$TEXMFHOME,!!$TEXMFSYSCONFIG,!!$TEXMFSYSVAR,!!$TEXMFLOCAL,!!$TEXMFMAIN,!!$TEXMFDIST}',
      'shell_escape_commands = bibtex,bibtex8,extractbb,kpsewhich,makeindex,repstopdf,r-mpost',
      '',
    ].join('\n');
    const host = fakeHost('linux', { env: { PATH: '/usr/local/bin:/usr/bin' }, run: () => '/usr/share/texlive\n' });
    host.fs
      .file('/usr/bin/kpsewhich', 'binary')
      .file('/etc/texmf/web2c/texmf.cnf', debCnf)
      .link('/usr/share/texlive/texmf-dist/web2c/texmf.cnf', '/etc/texmf/web2c/texmf.cnf')
      .file('/usr/share/texlive/texmf-dist/ls-R', LSR)
      .file('/usr/share/texmf/ls-R', LSR)
      .file('/var/lib/texmf/ls-R', LSR)
      .file('/etc/texmf/ls-R', LSR)
      .dir('/usr/local/share/texmf');
    const d = findTexLive(host);
    expect(d.kind).toBe('texlive');
    if (d.kind !== 'texlive') return;
    expect(d.texlive.foundBy).toBe('kpsewhich');
    expect(d.texlive.root).toBe('/usr/share/texlive');
    expect(d.texlive.cnfFiles).toEqual(['/etc/texmf/web2c/texmf.cnf']); // the link is the same file
    expect(d.texlive.trees.map((t) => t.role)).toEqual(['sysconfig', 'sysvar', 'local', 'main', 'dist']);
    // Without a PATH (started from the desktop), /usr/bin is still tried.
    const noPath = fakeHost('linux');
    noPath.fs.file('/usr/bin/kpsewhich', 'b').file('/etc/texmf/web2c/texmf.cnf', debCnf).file('/usr/share/texlive/texmf-dist/ls-R', LSR);
    const d2 = findTexLive(noPath);
    expect(d2.kind === 'texlive' && d2.texlive.root).toBe('/usr/share/texlive');
    // The trees and the generated texmf.cnf (restricted list from Debian's file).
    const trees = openTrees({ host, userTree: null, discovery: d });
    expect(trees.trees.map((t) => t.enginePath)).toEqual(['/t/0', '/t/1', '/t/2', '/t/3', '/t/4', '/t/5']);
    expect(trees.shellEscapeCommands).toEqual(['bibtex', 'bibtex8', 'extractbb', 'kpsewhich', 'makeindex', 'repstopdf', 'r-mpost']);
  });

  it('nothing installed: kind none, with what was searched', () => {
    const host = fakeHost('linux', { env: { PATH: '/usr/bin' } });
    const d = findTexLive(host);
    expect(d.kind).toBe('none');
    expect(d.searched).toContain('PATH: no kpsewhich');
  });

  it('a tree named in settings (TEXFORGE_TEXMF) comes first', () => {
    const host = fakeHost('linux', { env: { TEXFORGE_TEXMF: '/opt/mytree' } });
    host.fs.file('/opt/mytree/ls-R', LSR);
    fakeTeXLive(host, '/usr/local/texlive/2025', 'x86_64-linux');
    expect(findTexLive(host)).toMatchObject({ kind: 'settings-tree', path: '/opt/mytree' });
  });

  it('fingerprints are stable, and change when a tree\'s ls-R changes', () => {
    const host = fakeHost('linux');
    fakeTeXLive(host, '/usr/local/texlive/2025', 'x86_64-linux');
    const a = openTrees({ host, userTree: null });
    const b = openTrees({ host, userTree: null });
    expect(a.fingerprints).toEqual(b.fingerprints);
    expect(a.fingerprint).toBe(b.fingerprint);
    host.fs.file('/usr/local/texlive/2025/texmf-dist/ls-R', LSR + 'new.sty\n');
    const c = openTrees({ host, userTree: null });
    expect(c.trees.find((t) => t.role === 'dist')!.fingerprint).not.toBe(a.trees.find((t) => t.role === 'dist')!.fingerprint);
    expect(c.trees.find((t) => t.role === 'local')!.fingerprint).toBe(a.trees.find((t) => t.role === 'local')!.fingerprint);
  });
});

describe.runIf(texliveBin() !== null)("this machine's TeX Live", () => {
  it('is found, with a stable fingerprint', () => {
    const host = nodeHost();
    const d = findTexLive(host);
    expect(d.kind).toBe('texlive');
    if (d.kind !== 'texlive') return;
    expect(fs.existsSync(nodePath.join(d.texlive.root, 'texmf-dist', 'web2c', 'texmf.cnf'))).toBe(true);
    expect(d.texlive.binDir && fs.existsSync(nodePath.join(d.texlive.binDir, 'kpsewhich'))).toBeTruthy();
    expect(d.texlive.trees.some((t) => t.role === 'dist' && t.hasLsR)).toBe(true);
    // Also without the PATH (started from the Dock).
    const d2 = findTexLive(host, { ignorePath: true });
    expect(d2.kind === 'texlive' && d2.texlive.root).toBe(d.texlive.root);
    const a = openTrees({ host, userTree: null, discovery: d });
    const b = openTrees({ host, userTree: null });
    expect(a.fingerprints).toEqual(b.fingerprints);
    expect(a.texmfCnf).toBe(b.texmfCnf);
    // The user's own TEXMFVAR/TEXMFCONFIG (native caches) are not engine trees.
    expect(a.trees.every((t) => !t.hostPath?.includes('.texlive'))).toBe(true);
  });
});
