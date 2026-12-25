// Reading, atomic saving and listing of project files (docs/11 §4).

import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { atomicWrite, listProjectFiles, readProjectFile, writeProjectFile } from '../src/main/files.ts';
import { PathRefused, setLinkPolicy } from '../src/main/paths.ts';

let tmp: string;
let root: string;

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tf-files-')));
  root = path.join(tmp, 'project');
  await mkdir(root);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const leftovers = async (dir: string): Promise<string[]> => (await readdir(dir)).filter((f) => f.endsWith('.tf-save'));

describe('readProjectFile', () => {
  it('returns text with LF, the format found and a stamp', async () => {
    await writeFile(path.join(root, 'main.tex'), 'a\r\nb\r\n');
    const r = await readProjectFile(root, './main.tex');
    expect(r.path).toBe('main.tex');
    expect(r.text).toBe('a\nb\n');
    expect(r.format).toEqual({ encoding: 'utf-8', bom: false, eol: '\r\n', mixedEol: false });
    expect(r.roundTrips).toBe(true);
    expect(r.stamp.size).toBe(6);
  });

  it('says when a file will not survive the round trip (mixed line endings)', async () => {
    await writeFile(path.join(root, 'mixed.tex'), 'a\r\nb\nc\r\n');
    const r = await readProjectFile(root, 'mixed.tex');
    expect(r.roundTrips).toBe(false);
    expect(r.format.mixedEol).toBe(true);
  });

  it('refuses paths outside the project and non-files', async () => {
    await writeFile(path.join(tmp, 'secret.txt'), 's');
    await expect(readProjectFile(root, '../secret.txt')).rejects.toThrow(PathRefused);
    await mkdir(path.join(root, 'dir'));
    await expect(readProjectFile(root, 'dir')).rejects.toThrow(PathRefused);
  });
});

describe('writeProjectFile', () => {
  it('saves atomically in the format the file was read in, and returns the new stamp', async () => {
    const file = path.join(root, 'main.tex');
    await writeFile(file, 'old\r\ntext\r\n');
    const r = await readProjectFile(root, 'main.tex');
    const w = await writeProjectFile(root, 'main.tex', 'new\ntext\nhere\n', r.format, r.stamp);
    expect(w.ok).toBe(true);
    expect(await readFile(file, 'utf8')).toBe('new\r\ntext\r\nhere\r\n');
    if (w.ok) expect(w.stamp).toEqual({ mtimeMs: (await stat(file)).mtimeMs, size: 17 });
    expect(await leftovers(root)).toEqual([]);
  });

  it('keeps the file mode', async () => {
    const file = path.join(root, 'script.tex');
    await writeFile(file, 'x\n');
    await chmod(file, 0o640);
    const r = await readProjectFile(root, 'script.tex');
    await writeProjectFile(root, 'script.tex', 'y\n', r.format, r.stamp);
    expect((await stat(file)).mode & 0o777).toBe(0o640);
  });

  it('keeps a BOM and Latin-1', async () => {
    await writeFile(path.join(root, 'bom.tex'), new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x0a]));
    const b = await readProjectFile(root, 'bom.tex');
    await writeProjectFile(root, 'bom.tex', 'ä\n', b.format, b.stamp);
    expect([...(await readFile(path.join(root, 'bom.tex')))]).toEqual([0xef, 0xbb, 0xbf, 0xc3, 0xa4, 0x0a]);

    await writeFile(path.join(root, 'latin.tex'), new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    const l = await readProjectFile(root, 'latin.tex');
    await writeProjectFile(root, 'latin.tex', 'thé\n', l.format, l.stamp);
    expect([...(await readFile(path.join(root, 'latin.tex')))]).toEqual([0x74, 0x68, 0xe9, 0x0a]);
  });

  it('refuses to write what the encoding cannot hold, leaving the file alone', async () => {
    await writeFile(path.join(root, 'latin.tex'), new Uint8Array([0xe9, 0x0a]));
    const l = await readProjectFile(root, 'latin.tex');
    const w = await writeProjectFile(root, 'latin.tex', '€\n', l.format, l.stamp);
    expect(w).toMatchObject({ ok: false, reason: 'unencodable' });
    expect([...(await readFile(path.join(root, 'latin.tex')))]).toEqual([0xe9, 0x0a]);
  });

  it('does not overwrite a file changed on disk since it was read', async () => {
    const file = path.join(root, 'main.tex');
    await writeFile(file, 'one\n');
    const r = await readProjectFile(root, 'main.tex');
    await writeFile(file, 'changed elsewhere, longer\n');
    const w = await writeProjectFile(root, 'main.tex', 'mine\n', r.format, r.stamp);
    expect(w).toMatchObject({ ok: false, reason: 'conflict' });
    expect(await readFile(file, 'utf8')).toBe('changed elsewhere, longer\n');
  });

  it('creates new files as UTF-8 with LF, in new folders, and will not clobber one that exists', async () => {
    const w = await writeProjectFile(root, 'chapters/new.tex', 'a\nb\n', null, null);
    expect(w.ok).toBe(true);
    expect(await readFile(path.join(root, 'chapters/new.tex'), 'utf8')).toBe('a\nb\n');
    const again = await writeProjectFile(root, 'chapters/new.tex', 'x\n', null, null);
    expect(again).toMatchObject({ ok: false, reason: 'conflict' });
  });

  it('writes through a link inside the project to its target, keeping the link', async () => {
    await writeFile(path.join(root, 'main.tex'), 'one\n');
    await symlink('main.tex', path.join(root, 'alias.tex'));
    const r = await readProjectFile(root, 'alias.tex');
    expect((await writeProjectFile(root, 'alias.tex', 'two\n', r.format, r.stamp)).ok).toBe(true);
    expect(await readFile(path.join(root, 'main.tex'), 'utf8')).toBe('two\n');
    expect((await lstat(path.join(root, 'alias.tex'))).isSymbolicLink()).toBe(true);
    expect(await readlink(path.join(root, 'alias.tex'))).toBe('main.tex');
  });

  it('confine (outsideFiles: ask): refuses to write outside the project, by any route', async () => {
    await mkdir(path.join(tmp, 'outside'));
    await symlink(path.join(tmp, 'outside'), path.join(root, 'out'));
    await symlink(path.join(tmp, 'outside', 'new.tex'), path.join(root, 'dangling.tex'));
    setLinkPolicy('confine');
    try {
      for (const p of ['../evil.tex', '/tmp/evil.tex', 'out/evil.tex', 'dangling.tex']) {
        expect(await writeProjectFile(root, p, 'x', null, null), p).toMatchObject({ ok: false, reason: 'refused' });
      }
    } finally {
      setLinkPolicy('follow');
    }
    expect(await readdir(path.join(tmp, 'outside'))).toEqual([]);
    expect((await readdir(tmp)).sort()).toEqual(['outside', 'project']);
  });

  it('follow (the default): writes through a linked folder; still refuses a climb out, an absolute path and a dangling link', async () => {
    await mkdir(path.join(tmp, 'outside'));
    await symlink(path.join(tmp, 'outside'), path.join(root, 'out'));
    await symlink(path.join(tmp, 'outside', 'new.tex'), path.join(root, 'dangling.tex'));
    for (const p of ['../evil.tex', '/tmp/evil.tex', 'dangling.tex']) {
      expect(await writeProjectFile(root, p, 'x', null, null), p).toMatchObject({ ok: false, reason: 'refused' });
    }
    expect(await writeProjectFile(root, 'out/through.tex', 'x', null, null)).toMatchObject({ ok: true });
    expect(await readdir(path.join(tmp, 'outside'))).toEqual(['through.tex']);
    expect((await lstat(path.join(root, 'out'))).isSymbolicLink()).toBe(true);
    expect((await readdir(tmp)).sort()).toEqual(['outside', 'project']);
  });
});

describe('atomicWrite', () => {
  it('leaves no temporary file when the rename fails', async () => {
    const target = path.join(root, 'adir');
    await mkdir(target);
    await writeFile(path.join(target, 'inside'), 'x');
    await expect(atomicWrite(target, new Uint8Array([1]))).rejects.toThrow();
    expect(await leftovers(root)).toEqual([]);
  });
});

describe('listProjectFiles', () => {
  it('confine: lists files breadth-first, skips dot folders, follows no link out of the project or into a loop', async () => {
    await writeFile(path.join(root, 'main.tex'), '');
    await writeFile(path.join(root, 'refs.bib'), '');
    await writeFile(path.join(root, '.texforge.toml'), '');
    await mkdir(path.join(root, 'chapters'));
    await writeFile(path.join(root, 'chapters', 'one.tex'), '');
    await mkdir(path.join(root, '.git'));
    await writeFile(path.join(root, '.git', 'HEAD'), '');
    await writeFile(path.join(tmp, 'secret.tex'), '');
    await symlink(path.join(tmp, 'secret.tex'), path.join(root, 'escape.tex'));
    await symlink('main.tex', path.join(root, 'alias.tex'));
    await symlink('.', path.join(root, 'chapters', 'loop'));
    setLinkPolicy('confine');
    try {
      const files = await listProjectFiles(root);
      expect(files.map((f) => f.path)).toEqual(['.texforge.toml', 'alias.tex', 'main.tex', 'refs.bib', 'chapters/one.tex']);
      expect(files.find((f) => f.path === 'refs.bib')?.kind).toBe('bib');
      expect(files.find((f) => f.path === 'main.tex')?.kind).toBe('tex');
    } finally {
      setLinkPolicy('follow');
    }
    // follow (the default): the link out is listed too, and marked; the loop is still not entered
    const files = await listProjectFiles(root);
    expect(files.map((f) => f.path)).toEqual(['.texforge.toml', 'alias.tex', 'escape.tex', 'main.tex', 'refs.bib', 'chapters/one.tex']);
    expect(files.find((f) => f.path === 'escape.tex')?.link).toBe(true);
  });

  it('marks a link to a hidden file of the project as one of another kind, whatever its name', async () => {
    const away = path.join(tmp, 'away');
    await mkdir(away);
    await mkdir(path.join(root, '.git'));
    await writeFile(path.join(root, '.git', 'config'), '');
    await writeFile(path.join(root, '.env'), '');
    await writeFile(path.join(root, 'main.tex'), '');
    await symlink('.git/config', path.join(root, 'remote.txt'));
    await symlink('.env', path.join(root, 'env.tex'));
    await symlink('env.tex', path.join(root, 'chain.bib')); // a chain, and a .bib's name
    await symlink('main.tex', path.join(root, '.alias.tex')); // its own name is hidden, the file is not
    // and from a folder linked in, back into a hidden folder
    await symlink(away, path.join(root, 'shared'));
    await symlink(path.join(root, '.git', 'config'), path.join(away, 'peek.tex'));
    const files = await listProjectFiles(root);
    expect(Object.fromEntries(files.map((f) => [f.path, f.outside ?? 'inside']))).toEqual({
      '.alias.tex': 'inside',
      // no link: listed as before
      '.env': 'inside',
      'chain.bib': 'other',
      'env.tex': 'other',
      'main.tex': 'inside',
      'remote.txt': 'other',
      'shared/peek.tex': 'other',
    });
  });

  it('marks what really lies outside the project with the kind of the file there, by its own name', async () => {
    const away = path.join(tmp, 'away');
    await mkdir(path.join(away, 'deeper'), { recursive: true });
    await writeFile(path.join(away, 'id_ed25519'), '');
    await writeFile(path.join(away, 'all-papers.bib'), '');
    await writeFile(path.join(away, 'deeper', 'table.tex'), '');
    await writeFile(path.join(root, 'main.tex'), '');
    await symlink(path.join(away, 'id_ed25519'), path.join(root, 'notes.txt'));
    await symlink(path.join(away, 'all-papers.bib'), path.join(root, 'refs.bib'));
    // a chain: a link in the project to a link in the project to a file outside
    await symlink('notes.txt', path.join(root, 'chain.tex'));
    await symlink('main.tex', path.join(root, 'alias.tex')); // stays inside
    // a folder outside, linked in: what is reached through it, and a link in it that leads back
    await symlink(away, path.join(root, 'shared'));
    await symlink(path.join(root, 'main.tex'), path.join(away, 'back.tex'));
    // a folder of the project's own with a link out in it
    await mkdir(path.join(root, 'figures'));
    await symlink(path.join(away, 'id_ed25519'), path.join(root, 'figures', 'key.tex'));
    const files = await listProjectFiles(root);
    expect(Object.fromEntries(files.map((f) => [f.path, f.outside ?? 'inside']))).toEqual({
      'alias.tex': 'inside',
      'chain.tex': 'other',
      'main.tex': 'inside',
      'notes.txt': 'other',
      'refs.bib': 'bib',
      'figures/key.tex': 'other',
      'shared/all-papers.bib': 'bib',
      'shared/back.tex': 'inside',
      'shared/id_ed25519': 'other',
      'shared/deeper/table.tex': 'tex',
    });
  });
});
