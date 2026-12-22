/**
 * Files of the TeX installation for read-only tabs, main's side (main/tex-files.ts,
 * shared/tex-files-api.ts), without Electron, on made-up trees: which trees may be read; what a
 * request may name (a file name, a path inside a tree; never `..`, an absolute path, a folder);
 * the confinement by real path (a link out of the trees is refused, a link to another tree is
 * not), regular files only (a folder, a FIFO), the size cap, text only; and the file list: names
 * found as kpsewhich would, completion of package and class names.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({}));

import type { Discovery } from '@texforge/texdist';
import {
  candidatesOf, findTreeFile, InstallationIndex, installationTrees, listedFolder, listLsR, listWalk, openRequest, readTreeFile, realRoots, type InstallationTree,
} from '../src/main/tex-files.ts';
import { isTreePath, requestFor, texFileRequestOf } from '../src/shared/tex-files-api.ts';

let tmp = '';
let dist = '';
let home = '';
let trees: InstallationTree[] = [];

const STY = '% a made-up package\n\\ProvidesPackage{madeup}\n\\newcommand\\madeup{made up}\n';

async function put(file: string, text: string | Uint8Array): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}

beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'texforge-tex-files-'));
  dist = path.join(tmp, 'texmf-dist');
  home = path.join(tmp, 'texmf-home');
  await put(path.join(dist, 'tex', 'latex', 'madeup', 'madeup.sty'), STY);
  await put(path.join(dist, 'tex', 'generic', 'madeup', 'madeup.sty'), '% the generic one\n');
  await put(path.join(dist, 'tex', 'latex', 'base', 'madeart.cls'), '% a made-up class\n\\ProvidesClass{madeart}\n');
  await put(path.join(dist, 'fonts', 'source', 'public', 'madeup', 'madechars.mf'), '% made-up characters\nbeginchar("A",9pt#,7pt#,0);\nendchar;\n');
  await put(path.join(dist, 'fonts', 'tfm', 'public', 'madeup', 'madeup10.tfm'), new Uint8Array([0, 1, 2]));
  await put(path.join(dist, 'doc', 'latex', 'madeup', 'madeup-notes.tex'), '% documentation\n');
  await put(path.join(dist, 'source', 'latex', 'madeup', 'madeup.dtx'), '% the source\n');
  await put(path.join(dist, 'tex', 'latex', 'madeup', 'latin1.sty'), Uint8Array.from([0x25, 0x20, 0x63, 0x61, 0x66, 0xe9, 0x0a]));
  await put(path.join(dist, 'tex', 'latex', 'madeup', 'binary.sty'), Uint8Array.from([0x25, 0x00, 0x01, 0x0a]));
  await put(path.join(dist, 'tex', 'latex', 'madeup', 'big.sty'), '%'.repeat(2000));
  await put(path.join(home, 'tex', 'latex', 'own', 'own.cls'), '% the user\'s own class\n');
  await put(path.join(home, 'tex', 'latex', 'own', 'madeup.sty'), '% the user\'s madeup.sty, found first\n');
  // outside every tree, and links to it from inside
  await put(path.join(tmp, 'outside', 'secret.txt'), 'not a TeX file\n');
  await symlink(path.join(tmp, 'outside', 'secret.txt'), path.join(dist, 'tex', 'latex', 'madeup', 'evil.sty'));
  await symlink(path.join(tmp, 'outside'), path.join(dist, 'tex', 'latex', 'outdir'));
  // a link from one tree into another is fine
  await symlink(path.join(home, 'tex', 'latex', 'own', 'own.cls'), path.join(dist, 'tex', 'latex', 'base', 'linked.cls'));
  if (process.platform !== 'win32') execFileSync('mkfifo', [path.join(dist, 'tex', 'latex', 'madeup', 'fifo.sty')]);
  await writeFile(
    path.join(dist, 'ls-R'),
    [
      '% ls-R -- filename database for kpathsea; do not change this line.',
      '',
      './:',
      'ls-R',
      'tex',
      '',
      './tex/latex/madeup:',
      'madeup.sty',
      'latin1.sty',
      'binary.sty',
      'big.sty',
      'evil.sty',
      '',
      './tex/latex/base:',
      'madeart.cls',
      'linked.cls',
      '',
      './tex/generic/madeup:',
      'madeup.sty',
      '',
      './fonts/source/public/madeup:',
      'madechars.mf',
      '',
      './fonts/tfm/public/madeup:',
      'madeup10.tfm',
      '',
      './doc/latex/madeup:',
      'madeup-notes.tex',
      '',
      './source/latex/madeup:',
      'madeup.dtx',
      '',
      './../../outside:',
      'secret.txt',
      '',
    ].join('\n'),
  );
  // TEXMFHOME first, as TeX Live searches it
  trees = [
    { path: home, label: 'TEXMFHOME', hasLsR: false },
    { path: dist, label: 'TeX Live', hasLsR: true },
  ];
});
afterAll(async () => {
  if (tmp) await rm(tmp, { recursive: true, force: true });
});

describe('the trees that may be read', () => {
  it("TeX Live's distribution, local and home trees, not its generated ones; MiKTeX's installation and TEXMF roots", () => {
    const tl = {
      kind: 'texlive',
      searched: [],
      texlive: {
        trees: [
          { role: 'home', path: '/h/texmf', dbOnly: false, hasLsR: false },
          { role: 'sysconfig', path: '/tl/texmf-config', dbOnly: true, hasLsR: true },
          { role: 'sysvar', path: '/tl/texmf-var', dbOnly: true, hasLsR: true },
          { role: 'local', path: '/tl/../texmf-local', dbOnly: true, hasLsR: true },
          { role: 'dist', path: '/tl/texmf-dist', dbOnly: true, hasLsR: true },
        ],
      },
    } as unknown as Discovery;
    expect(installationTrees(tl).map((t) => `${t.label} ${t.path}`)).toEqual(['TEXMFHOME /h/texmf', 'texmf-local /tl/../texmf-local', 'TeX Live /tl/texmf-dist']);
    const mk = {
      kind: 'miktex',
      searched: [],
      miktex: {
        roots: [
          { kind: 'user-config', path: 'C:/u/config', fndb: null },
          { kind: 'user-data', path: 'C:/u/data', fndb: null },
          { kind: 'user-install', path: 'C:/u/install', fndb: null },
          { kind: 'common-install', path: 'C:/mk', fndb: null },
          { kind: 'other-user-root', path: 'C:/u/texmf', fndb: null },
        ],
      },
    } as unknown as Discovery;
    expect(installationTrees(mk).map((t) => t.path)).toEqual(['C:/u/install', 'C:/mk', 'C:/u/texmf']);
    expect(installationTrees({ kind: 'none', searched: [] })).toEqual([]);
  });
});

describe('what the window may ask for', () => {
  it('a file name, or a path inside a tree; nothing else', () => {
    expect(texFileRequestOf({ name: 'amsmath.sty' })).toEqual({ name: 'amsmath.sty' });
    expect(texFileRequestOf({ name: ' article ' })).toEqual({ name: 'article' });
    expect(texFileRequestOf({ tree: 'fonts/source/public/cm/romanu.mf' })).toEqual({ tree: 'fonts/source/public/cm/romanu.mf' });
    for (const bad of [
      { name: '../x.sty' }, { name: 'a/b.sty' }, { name: '.hidden' }, { name: '' }, { name: 'x'.repeat(101) }, { name: 3 },
      { tree: '../outside/secret.txt' }, { tree: 'tex/../../x' }, { tree: '/etc/passwd' }, { tree: 'tex\\latex\\x.sty' }, { tree: 'C:/x.sty' },
      { tree: 'tex//x.sty' }, { tree: 'tex/./x.sty' }, { tree: 'tex/.git/x' }, { tree: '' }, { name: 'a.sty', tree: 'a.sty' }, null, 'amsmath.sty',
    ]) expect(texFileRequestOf(bad)).toBeNull();
    expect(isTreePath('tex/latex/x.sty')).toBe(true);
    expect(requestFor('amsmath.sty')).toEqual({ name: 'amsmath.sty' });
    expect(requestFor('tex/latex/amsmath/amsmath.sty')).toEqual({ tree: 'tex/latex/amsmath/amsmath.sty' });
  });
});

describe('reading, confined to the trees by real path', () => {
  it('a file of a tree: its text, its real path, where it is for people', async () => {
    const r = await findTreeFile('tex/latex/madeup/madeup.sty', trees);
    expect(r).toMatchObject({ ok: true, name: 'madeup.sty', tree: 'tex/latex/madeup/madeup.sty', shown: 'TeX Live: tex/latex/madeup/madeup.sty', text: STY });
    if (r.ok) expect(r.path).toBe(path.join((await realRoots([trees[1]!]))[0]!, 'tex', 'latex', 'madeup', 'madeup.sty'));
    // a Latin-1 file is shown as Latin-1
    const l = await findTreeFile('tex/latex/madeup/latin1.sty', trees);
    expect(l.ok && l.text).toBe('% café\n');
  });

  it('a link out of the trees is refused; a link into another tree is read', async () => {
    expect(await findTreeFile('tex/latex/madeup/evil.sty', trees)).toMatchObject({ ok: false, message: expect.stringMatching(/leads outside the TeX installation/) });
    expect(await findTreeFile('tex/latex/outdir/secret.txt', trees)).toMatchObject({ ok: false, message: expect.stringMatching(/leads outside/) });
    const linked = await findTreeFile('tex/latex/base/linked.cls', trees);
    expect(linked).toMatchObject({ ok: true, shown: 'TeX Live: tex/latex/base/linked.cls' });
  });

  it('no `..`, no absolute path, whatever reaches the reader', async () => {
    expect(await findTreeFile('tex/../../outside/secret.txt', trees)).toMatchObject({ ok: false, message: expect.stringMatching(/not a path in a TeX tree/) });
    expect(await findTreeFile('../outside/secret.txt', trees)).toMatchObject({ ok: false });
    expect(await readTreeFile(trees[1]!, '/etc/passwd', await realRoots(trees))).toMatchObject({ ok: false });
  });

  it('regular files only: not a folder, not a FIFO (which must not hold the read)', async () => {
    expect(await findTreeFile('tex/latex/madeup', trees)).toMatchObject({ ok: false, message: expect.stringMatching(/is not a file/) });
    if (process.platform !== 'win32') expect(await findTreeFile('tex/latex/madeup/fifo.sty', trees)).toMatchObject({ ok: false, message: expect.stringMatching(/is not a file/) });
  });

  it('a size cap, and text only', async () => {
    expect(await findTreeFile('tex/latex/madeup/big.sty', trees, 1000)).toMatchObject({ ok: false, message: expect.stringMatching(/too large/) });
    expect((await findTreeFile('tex/latex/madeup/big.sty', trees, 4000)).ok).toBe(true);
    expect(await findTreeFile('tex/latex/madeup/binary.sty', trees)).toMatchObject({ ok: false, message: expect.stringMatching(/not a text file/) });
  });

  it('a file in no tree, or no installation at all', async () => {
    expect(await findTreeFile('tex/latex/none/none.sty', trees)).toMatchObject({ ok: false, message: 'tex/latex/none/none.sty is not in the TeX installation.' });
    expect(await findTreeFile('tex/latex/madeup/madeup.sty', [])).toMatchObject({ ok: false, message: expect.stringMatching(/No TeX installation/) });
  });
});

describe('the file list: names as kpsewhich finds them', () => {
  it("ls-R's listed folders: not doc/, not the fonts' binaries, nothing outside the tree", async () => {
    const l = await listLsR((await import('node:fs')).readFileSync(path.join(dist, 'ls-R'), 'latin1'));
    expect([...l.keys()].sort()).toEqual(['big.sty', 'binary.sty', 'evil.sty', 'latin1.sty', 'linked.cls', 'madeart.cls', 'madechars.mf', 'madeup.dtx', 'madeup.sty']);
    expect(l.get('madeup.sty')).toEqual(['tex/latex/madeup', 'tex/generic/madeup']);
    expect(listedFolder('doc/latex/x')).toBe(false);
    expect(listedFolder('fonts/tfm/public')).toBe(false);
    expect(listedFolder('fonts/source/public')).toBe(true);
    expect(listedFolder('../x')).toBe(false);
    const w = await listWalk(home);
    expect([...w.keys()].sort()).toEqual(['madeup.sty', 'own.cls']);
  });

  it('the first tree in search order, the folders TeX reads first; any name as typed', async () => {
    const ix = await InstallationIndex.build(trees);
    expect(ix.find('madeup.sty')).toMatchObject({ rel: 'tex/latex/own/madeup.sty', tree: { label: 'TEXMFHOME' } });
    expect(ix.find('madeart.cls')).toMatchObject({ rel: 'tex/latex/base/madeart.cls', tree: { label: 'TeX Live' } });
    expect(ix.find('madechars.mf')?.rel).toBe('fonts/source/public/madeup/madechars.mf');
    expect(ix.find('madeup.dtx')?.rel).toBe('source/latex/madeup/madeup.dtx');
    expect(ix.find('MadeArt.cls')?.rel).toBe('tex/latex/base/madeart.cls');
    expect(ix.find('madeup-notes.tex')).toBeNull();
    expect(candidatesOf('amsmath')).toEqual(['amsmath.sty', 'amsmath.cls', 'amsmath.tex']);
    expect(candidatesOf('size10.clo')).toEqual(['size10.clo']);

    // a name opens what kpsewhich would find; without an ending, .sty, then .cls
    const index = async () => ix;
    expect(await openRequest({ name: 'madeup' }, trees, index)).toMatchObject({ ok: true, shown: 'TEXMFHOME: tex/latex/own/madeup.sty' });
    expect(await openRequest({ name: 'madeart' }, trees, index)).toMatchObject({ ok: true, name: 'madeart.cls' });
    expect(await openRequest({ name: 'evil.sty' }, trees, index)).toMatchObject({ ok: false, message: expect.stringMatching(/leads outside/) });
    expect(await openRequest({ name: 'nothing' }, trees, index)).toMatchObject({ ok: false, message: 'nothing is not in the TeX installation.' });
  });

  it('completion: packages and classes by prefix; other files once there is a dot', async () => {
    const ix = await InstallationIndex.build(trees);
    expect(ix.complete('made').map((c) => c.name)).toEqual(['madeup.sty', 'madeart.cls']);
    expect(ix.complete('made')[0]).toEqual({ name: 'madeup.sty', shown: 'TEXMFHOME: tex/latex/own/madeup.sty' });
    expect(ix.complete('madechars.').map((c) => c.name)).toEqual(['madechars.mf']);
    expect(ix.complete('madeup.').map((c) => c.name)).toEqual(['madeup.sty', 'madeup.dtx']);
    expect(ix.complete('')).toEqual([]);
  });
});
