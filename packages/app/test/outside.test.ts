/**
 * Files outside the project (outside.ts): main's grant store, what is offered for a path, and
 * the question main asks.
 */
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { OUTSIDE_FILE, OutsideGrants, outsideOptions, outsideQuestion, secretPlace } from '../src/main/outside.ts';

let tmp: string;
beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tf-outside-')));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('the outside grant store', () => {
  it('keeps grants outside the project, by the project’s real path; a link is the same project, a copy is not', async () => {
    const config = path.join(tmp, 'config');
    const project = path.join(tmp, 'paper');
    const refs = path.join(tmp, 'refs');
    await mkdir(config);
    await mkdir(project);
    await mkdir(refs);
    await writeFile(path.join(refs, 'all.bib'), '@misc{x}\n');
    const store = new OutsideGrants(config);
    expect(store.list(project)).toEqual([]);
    store.allow(project, path.join(refs, 'all.bib'), 'file');
    expect(store.paths(project)).toEqual([path.join(refs, 'all.bib')]);
    expect(store.covers(project, path.join(refs, 'all.bib'))).toBe(true);
    expect(store.covers(project, path.join(refs, 'other.bib'))).toBe(false);
    // the file is in the settings directory, keyed by the real path
    const saved = JSON.parse(await readFile(path.join(config, OUTSIDE_FILE), 'utf8')) as { projects: Record<string, unknown> };
    expect(Object.keys(saved.projects)).toEqual([project]);
    await symlink(project, path.join(tmp, 'link'));
    expect(store.paths(path.join(tmp, 'link'))).toEqual([path.join(refs, 'all.bib')]);
    await mkdir(path.join(tmp, 'copy'));
    expect(store.paths(path.join(tmp, 'copy'))).toEqual([]);
    // a folder covers what is beneath it
    store.allow(project, refs, 'folder');
    expect(store.covers(project, path.join(refs, 'deep', 'x.tex'))).toBe(true);
    // remove
    expect(store.remove(project, path.join(refs, 'all.bib'))).toBe(true);
    expect(store.remove(project, path.join(refs, 'all.bib'))).toBe(false);
    expect(store.list(project).map((g) => g.path)).toEqual([refs]);
    store.remove(project, refs);
    expect(store.list(project)).toEqual([]);
  });

  it('a path reached through a symbolic link is sent as asked and as it resolves', async () => {
    const project = path.join(tmp, 'paper');
    await mkdir(project);
    await mkdir(path.join(tmp, 'real'));
    await writeFile(path.join(tmp, 'real', 'all.bib'), '');
    await symlink(path.join(tmp, 'real'), path.join(tmp, 'alias'));
    const store = new OutsideGrants(path.join(tmp, 'config'));
    store.allow(project, path.join(tmp, 'alias', 'all.bib'), 'file');
    expect(store.paths(project)).toEqual([path.join(tmp, 'alias', 'all.bib'), path.join(tmp, 'real', 'all.bib')]);
  });

  it('refuses to live inside the project it grants, and stores nothing for a path inside the project', async () => {
    const project = path.join(tmp, 'paper');
    await mkdir(path.join(project, '.config'), { recursive: true });
    const inside = new OutsideGrants(path.join(project, '.config'));
    expect(() => inside.allow(project, '/Users/someone/refs.bib', 'file')).toThrow(/inside the project/);
    const store = new OutsideGrants(path.join(tmp, 'config'));
    store.allow(project, path.join(project, 'refs.bib'), 'file');
    expect(store.list(project)).toEqual([]);
  });
});

describe('what is offered for a refused path', () => {
  const home = '/Users/me';

  it('a file in an ordinary folder: the file, or its folder', () => {
    const o = outsideOptions('/Users/me/Miscellaneous/Bibliography.bib', home);
    expect(o).toMatchObject({ path: '/Users/me/Miscellaneous/Bibliography.bib', folder: '/Users/me/Miscellaneous', caution: null });
  });

  it('never the home folder, the folders above it, or /', () => {
    expect(outsideOptions('/Users/me/refs.bib', home).folder).toBeNull();
    expect(outsideOptions('/Users/refs.bib', home).folder).toBeNull();
    expect(outsideOptions('/refs.bib', home).folder).toBeNull();
  });

  it('a place that often holds secrets: a caution, and only the file', () => {
    for (const p of ['/Users/me/.ssh/config', '/Users/me/.gnupg/x', '/Users/me/.aws/credentials', '/Users/me/.config/refs/all.bib', '/Users/me/Library/Keychains/login.keychain-db', '/Users/me/.texlive2025/refs.bib', '/etc/hosts', '/private/tmp/refs.bib']) {
      const o = outsideOptions(p, home);
      expect(o.caution, p).toMatch(/often holds passwords, keys or other secrets/);
      expect(o.folder, p).toBeNull();
    }
    expect(secretPlace('/Users/me/.ssh/id_ed25519', home)).toBe('/Users/me/.ssh');
    expect(secretPlace('/Users/me/.hidden/x.bib', home)).toBe('/Users/me/.hidden');
    expect(secretPlace('/Users/me/Documents/x.bib', home)).toBeNull();
  });
});

describe('the question main asks', () => {
  it('the full path, read not change, Don’t Allow by default', () => {
    const long = '/Users/me/Miscellaneous/A folder with a rather long name, to see that nothing cuts it off/Bibliography.bib';
    const q = outsideQuestion('paper', '/Users/me/paper', outsideOptions(long, '/Users/me'), 'file');
    expect(q.detail).toContain(long);
    expect(q.detail).toMatch(/read this file, but not change it/);
    expect(q.buttons).toEqual(['Allow This File', 'Don’t Allow']);
    expect(q.buttons[q.defaultId]).toBe('Don’t Allow');
    expect(q.cancelId).toBe(q.defaultId);
  });

  it('a folder: the folder in full, or only the file, or not', () => {
    const q = outsideQuestion('paper', '/Users/me/paper', outsideOptions('/Users/me/Miscellaneous/Bibliography.bib', '/Users/me'), 'folder');
    expect(q.detail.split('\n')[0]).toBe('/Users/me/Miscellaneous');
    expect(q.buttons).toEqual(['Allow This Folder', 'Allow Only This File', 'Don’t Allow']);
    expect(q.buttons[q.defaultId]).toBe('Don’t Allow');
    expect(q.grants).toEqual([{ path: '/Users/me/Miscellaneous', kind: 'folder' }, { path: '/Users/me/Miscellaneous/Bibliography.bib', kind: 'file' }, null]);
  });

  it('a folder asked for a path among secrets: only the file is offered, with the caution', () => {
    const q = outsideQuestion('paper', '/Users/me/paper', outsideOptions('/Users/me/.ssh/config', '/Users/me'), 'folder');
    expect(q.buttons).toEqual(['Allow This File', 'Don’t Allow']);
    expect(q.detail).toMatch(/\/Users\/me\/\.ssh, a folder that often holds passwords/);
  });
});

describe('symbolic links in the project (the link policy)', () => {
  it('follow (outsideFiles: allow): a link out is listed, read and written through; confine (ask): refused; `..` always refused', async () => {
    const { listProjectFiles, projectLinks, readProjectFile, writeProjectFile } = await import('../src/main/files.ts');
    const { resolveInside, setLinkPolicy } = await import('../src/main/paths.ts');
    const project = path.join(tmp, 'paper');
    const shared = path.join(tmp, 'shared');
    await mkdir(project);
    await mkdir(path.join(shared, 'deep'), { recursive: true });
    await writeFile(path.join(project, 'main.tex'), '\\input{shared/macros}\n');
    await writeFile(path.join(shared, 'macros.tex'), '\\newcommand\\x{x}\n');
    await writeFile(path.join(shared, 'deep', 'more.tex'), '% more\n');
    await writeFile(path.join(tmp, 'alone.bib'), '@misc{a}\n');
    await symlink(shared, path.join(project, 'shared'));
    await symlink(path.join(tmp, 'alone.bib'), path.join(project, 'refs.bib'));
    // cycles: a link back to the project, and one inside the shared folder to its own parent
    await symlink(project, path.join(project, 'again'));
    await symlink(shared, path.join(shared, 'deep', 'loop'));
    try {
      setLinkPolicy('follow');
      const files = await listProjectFiles(project);
      expect(files.map((f) => f.path)).toEqual(['main.tex', 'refs.bib', 'shared/macros.tex', 'shared/deep/more.tex']);
      expect(files.find((f) => f.path === 'refs.bib')?.link).toBe(true);
      expect(files.find((f) => f.path === 'shared/macros.tex')?.via).toBe('shared');
      expect((await projectLinks(project)).map((l) => [l.rel, l.dir])).toEqual([['refs.bib', false], ['shared', true]]);
      const read = await readProjectFile(project, 'shared/macros.tex');
      expect(read.text).toBe('\\newcommand\\x{x}\n');
      const saved = await writeProjectFile(project, 'shared/macros.tex', '\\newcommand\\x{y}\n', read.format, read.stamp);
      expect(saved.ok).toBe(true);
      expect(await readFile(path.join(shared, 'macros.tex'), 'utf8')).toBe('\\newcommand\\x{y}\n');
      // written through the link: the link is still a link
      expect((await import('node:fs')).lstatSync(path.join(project, 'shared')).isSymbolicLink()).toBe(true);
      await expect(resolveInside(project, '../shared/macros.tex')).rejects.toThrow(/escapes/);
      await expect(resolveInside(project, path.join(shared, 'macros.tex'))).rejects.toThrow(/absolute/);

      setLinkPolicy('confine');
      expect((await listProjectFiles(project)).map((f) => f.path)).toEqual(['main.tex']);
      expect(await projectLinks(project)).toEqual([]);
      await expect(readProjectFile(project, 'shared/macros.tex')).rejects.toThrow(/symbolic link leads outside/);
      expect((await writeProjectFile(project, 'refs.bib', 'x', null, null)).ok).toBe(false);
      await expect(resolveInside(project, '../shared/macros.tex')).rejects.toThrow(/escapes/);
      // the renderer's own bundle is confined whatever the setting
      setLinkPolicy('follow');
      await expect(resolveInside(project, 'shared/macros.tex', { links: 'confine' })).rejects.toThrow(/symbolic link/);
    } finally {
      setLinkPolicy('follow');
    }
  });

  it('the watcher hears a change at a linked folder’s target, under the link’s path', async () => {
    const { projectLinks } = await import('../src/main/files.ts');
    const { ProjectWatcher } = await import('../src/main/watch.ts');
    const project = path.join(tmp, 'paper');
    const shared = path.join(tmp, 'shared');
    await mkdir(project);
    await mkdir(shared);
    await writeFile(path.join(shared, 'macros.tex'), 'a\n');
    await symlink(shared, path.join(project, 'shared'));
    const heard: string[][] = [];
    const w = new ProjectWatcher(project, (c) => heard.push(c.paths), { settleMs: 50, links: () => projectLinks(project) });
    w.start();
    try {
      await new Promise((r) => setTimeout(r, 300));
      await writeFile(path.join(shared, 'macros.tex'), 'b\n');
      for (let i = 0; i < 60 && !heard.flat().includes('shared/macros.tex'); i++) await new Promise((r) => setTimeout(r, 50));
      expect(heard.flat()).toContain('shared/macros.tex');
    } finally {
      w.stop();
    }
  });
});
