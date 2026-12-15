// The path check (docs/11 §3): escapes through `..`, absolute paths and symbolic links are refused.

import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkRelative, isWithin, PathRefused, resolveInside, resolveRoot, setLinkPolicy, type RefusalReason } from '../src/main/paths.ts';

let tmp: string;
let root: string;

async function refused(rel: unknown, options?: { allowMissing?: boolean; links?: 'follow' | 'confine' }): Promise<RefusalReason> {
  try {
    const got = await resolveInside(root, rel, options);
    throw new Error(`accepted ${JSON.stringify(rel)} as ${got}`);
  } catch (err) {
    if (!(err instanceof PathRefused)) throw err;
    return err.reason;
  }
}

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tf-paths-')));
  root = path.join(tmp, 'project');
  await mkdir(path.join(root, 'chapters'), { recursive: true });
  await writeFile(path.join(root, 'main.tex'), 'main');
  await writeFile(path.join(root, 'chapters', 'one.tex'), 'one');
  await writeFile(path.join(tmp, 'secret.txt'), 'secret');
  await mkdir(path.join(tmp, 'outside'));
  await writeFile(path.join(tmp, 'outside', 'x.tex'), 'x');
  // links that escape
  await symlink(path.join(tmp, 'secret.txt'), path.join(root, 'abs-link.tex'));
  await symlink('../secret.txt', path.join(root, 'rel-link.tex'));
  await symlink('../../secret.txt', path.join(root, 'chapters', 'deep-link.tex'));
  await symlink(path.join(tmp, 'outside'), path.join(root, 'outdir'));
  await symlink(path.join(tmp, 'nowhere.tex'), path.join(root, 'dangling.tex'));
  await symlink('loop-b', path.join(root, 'loop-a'));
  await symlink('loop-a', path.join(root, 'loop-b'));
  // links that stay inside
  await symlink('main.tex', path.join(root, 'alias.tex'));
  await symlink('chapters', path.join(root, 'ch'));
  // the root reached through a link
  await symlink(root, path.join(tmp, 'project-link'));
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('form', () => {
  it('accepts project-relative paths and normalises them', async () => {
    expect(await resolveInside(root, 'main.tex')).toBe(path.join(root, 'main.tex'));
    expect(await resolveInside(root, './chapters/one.tex')).toBe(path.join(root, 'chapters', 'one.tex'));
    expect(await resolveInside(root, 'chapters//one.tex')).toBe(path.join(root, 'chapters', 'one.tex'));
    expect(await resolveInside(root, 'chapters/../main.tex')).toBe(path.join(root, 'main.tex'));
  });

  it('refuses absolute paths', async () => {
    for (const p of ['/etc/passwd', path.join(root, 'main.tex'), 'C:/Windows/win.ini', 'c:main.tex', '\\\\server\\share\\x', '\\x']) {
      expect(await refused(p), p).toBe('absolute');
    }
  });

  it('refuses empty, non-string, NUL and backslash paths', async () => {
    for (const p of ['', null, undefined, 42, {}, 'main.tex\0.png', 'chapters\\one.tex', '..\\secret.txt', '.', './']) {
      expect(await refused(p), JSON.stringify(p)).toBe('invalid');
    }
  });

  it('refuses names that Windows cannot hold, on Windows', () => {
    for (const p of ['aux.tex', 'con', 'chapters/NUL.txt', 'a:b.tex', 'x?.tex', 'trailing.']) {
      expect(() => checkRelative(p, 'win32'), p).toThrow(PathRefused);
    }
    expect(checkRelative('aux.tex', 'darwin')).toEqual(['aux.tex']);
  });
});

describe('..', () => {
  it('refuses climbing out of the root', async () => {
    for (const p of ['..', '../secret.txt', '../project-2/main.tex', 'chapters/../../secret.txt', 'a/b/../../../secret.txt', 'chapters/../..']) {
      expect(await refused(p), p).toBe('escapes');
    }
  });

  it('judges the path after resolution: out and back in names a file inside', async () => {
    expect(await resolveInside(root, '../project/main.tex')).toBe(path.join(root, 'main.tex'));
  });

  it('refuses climbing out even for files that do not exist yet', async () => {
    expect(await refused('../new.tex', { allowMissing: true })).toBe('escapes');
    expect(await refused('x/../../new.tex', { allowMissing: true })).toBe('escapes');
  });
});

describe('symbolic links', () => {
  // outsideFiles: ask → the link policy confine: real paths must stay inside (the check as it was)
  it('confine: refuses a link to a file outside, absolute or relative', async () => {
    setLinkPolicy('confine');
    try {
      expect(await refused('abs-link.tex')).toBe('symlink');
      expect(await refused('rel-link.tex')).toBe('symlink');
      expect(await refused('chapters/deep-link.tex')).toBe('symlink');
    } finally {
      setLinkPolicy('follow');
    }
  });

  it('confine: refuses paths through a linked directory outside', async () => {
    setLinkPolicy('confine');
    try {
      expect(await refused('outdir')).toBe('symlink');
      expect(await refused('outdir/x.tex')).toBe('symlink');
      expect(await refused('outdir/new.tex', { allowMissing: true })).toBe('symlink');
      expect(await refused('outdir/sub/new.tex', { allowMissing: true })).toBe('symlink');
    } finally {
      setLinkPolicy('follow');
    }
  });

  // outsideFiles: allow (the default) → follow: a path lexically inside may lead out through a link
  it('follow (the default): a link out of the project resolves to its target; a climb out is still refused', async () => {
    expect(await resolveInside(root, 'abs-link.tex')).toBe(path.join(tmp, 'secret.txt'));
    expect(await resolveInside(root, 'rel-link.tex')).toBe(path.join(tmp, 'secret.txt'));
    expect(await resolveInside(root, 'outdir/new.tex', { allowMissing: true })).toBe(path.join(tmp, 'outside', 'new.tex'));
    expect(await refused('../secret.txt')).toBe('escapes');
    expect(await refused('outdir/../../secret.txt')).toBe('escapes');
    expect(await refused(path.join(tmp, 'secret.txt'))).toBe('absolute');
    // the renderer's own bundle is confined whatever the setting
    expect(await refused('abs-link.tex', { links: 'confine' })).toBe('symlink');
  });

  it('refuses a dangling link, which a write would follow out of the project', async () => {
    expect(await refused('dangling.tex')).toBe('missing');
    expect(await refused('dangling.tex', { allowMissing: true })).toBe('symlink');
    expect(await refused('dangling.tex/below.tex', { allowMissing: true })).toBe('symlink');
  });

  it('refuses link loops', async () => {
    expect(await refused('loop-a')).toBe('symlink');
    expect(await refused('loop-a/x.tex', { allowMissing: true })).toBe('symlink');
  });

  it('follows links that stay inside, to their targets', async () => {
    expect(await resolveInside(root, 'alias.tex')).toBe(path.join(root, 'main.tex'));
    expect(await resolveInside(root, 'ch/one.tex')).toBe(path.join(root, 'chapters', 'one.tex'));
    expect(await resolveInside(root, 'ch/new.tex', { allowMissing: true })).toBe(path.join(root, 'chapters', 'new.tex'));
  });

  it('resolves a root reached through a link, then checks against the real root', async () => {
    const real = await resolveRoot(path.join(tmp, 'project-link'));
    expect(real).toBe(root);
    expect(await resolveInside(real, 'main.tex')).toBe(path.join(root, 'main.tex'));
    await expect(resolveInside(real, '../secret.txt')).rejects.toThrow(PathRefused);
  });
});

describe('missing files', () => {
  it('are refused unless allowed, and then resolve inside', async () => {
    expect(await refused('nope.tex')).toBe('missing');
    expect(await resolveInside(root, 'new/dir/file.tex', { allowMissing: true })).toBe(path.join(root, 'new', 'dir', 'file.tex'));
  });

  it('cannot pass through a regular file', async () => {
    expect(await refused('main.tex/inner.tex', { allowMissing: true })).toBe('invalid');
  });
});

describe('roots and containment', () => {
  it('requires an absolute directory as root', async () => {
    await expect(resolveRoot('relative/dir')).rejects.toThrow(PathRefused);
    await expect(resolveRoot(path.join(root, 'main.tex'))).rejects.toThrow(PathRefused);
  });

  it('isWithin is not fooled by a shared prefix', () => {
    expect(isWithin('/a/project', '/a/project')).toBe(true);
    expect(isWithin('/a/project', '/a/project/x')).toBe(true);
    expect(isWithin('/a/project', '/a/project-2/x')).toBe(false);
    expect(isWithin('/a/project', '/a')).toBe(false);
    expect(isWithin('/a/project', '/a/project/..x')).toBe(true);
  });
});
