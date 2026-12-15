/**
 * The git object reader (src/main/project-tools/git) against repositories made here with the
 * system's own `git` (test set-up only: the app never runs git). Each kind of storage the change
 * marks must read is made and checked byte for byte against `git cat-file`: loose objects, packs
 * with offset deltas and with reference deltas, index version 1, packed refs, a linked worktree,
 * a detached HEAD, a project in a subfolder, a commit made after the first read.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { applyDelta, ObjectStore } from '../../src/main/project-tools/git/objects.ts';
import { compileGlob, parseAttributes, attributesOf, conversionOf } from '../../src/main/project-tools/git/attributes.ts';
import { GitReader, parseGitConfig } from '../../src/main/project-tools/git/repo.ts';

const hasGit = ((): boolean => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
};

let tmp = '';
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const gitBytes = (cwd: string, ...args: string[]): Buffer => execFileSync('git', args, { cwd, env: ENV, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
const write = (file: string, text: string | Buffer): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const reader = (guard: (p: string) => boolean = () => true): GitReader => new GitReader({ guard });

/** A paragraph of varied text for revision `n` (so packs get real deltas). */
const prose = (n: number): string =>
  Array.from({ length: 40 + n }, (_, k) => `Line ${k} of revision ${k < 30 ? 0 : n}: the quick brown fox ${k % 7 === 0 ? 'jumps' : 'runs'} over ${k * 13} lazy dogs.`).join('\n') + '\n';

function newRepo(name: string): string {
  const dir = path.join(tmp, name);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  return dir;
}

/** Every object in the repository, read by the store, equals git's own bytes (one `cat-file --batch`). */
async function checkAllObjects(dir: string): Promise<number> {
  const store = new ObjectStore(path.join(dir, '.git', 'objects'), () => true);
  const all = gitBytes(dir, 'cat-file', '--batch-all-objects', '--batch');
  let at = 0;
  let n = 0;
  while (at < all.length) {
    const nl = all.indexOf(10, at);
    const [id, type, size] = all.toString('latin1', at, nl).split(' ') as [string, string, string];
    const data = all.subarray(nl + 1, nl + 1 + Number(size));
    at = nl + 1 + Number(size) + 1;
    const obj = await store.read(id);
    expect(obj, id).not.toBeNull();
    expect(obj!.type).toBe(type);
    expect(Buffer.compare(obj!.data, data), `${type} ${id}`).toBe(0);
    n++;
  }
  store.close();
  return n;
}

describe.skipIf(!hasGit)('git reader', () => {
  beforeAll(() => {
    tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'texforge-git-')));
  });
  afterAll(() => {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it('reads loose objects, and says `same` while the blob is unchanged', async () => {
    const dir = newRepo('loose');
    write(path.join(dir, 'main.tex'), 'one\ntwo\nthree\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'first');
    write(path.join(dir, 'main.tex'), 'one\nTWO\nthree\nfour\n');
    const r = reader();
    const a = await r.head(path.join(dir, 'main.tex'));
    expect(a.kind).toBe('text');
    if (a.kind !== 'text') return;
    expect(a.text).toBe('one\ntwo\nthree\n');
    expect(a.path).toBe('main.tex');
    expect(await r.head(path.join(dir, 'main.tex'), a.blob)).toMatchObject({ kind: 'same', blob: a.blob });
    // a commit made elsewhere is noticed on the next read
    git(dir, 'commit', '-q', '-am', 'second');
    const b = await r.head(path.join(dir, 'main.tex'), a.blob);
    expect(b).toMatchObject({ kind: 'text', text: 'one\nTWO\nthree\nfour\n' });
    expect(await checkAllObjects(dir)).toBeGreaterThan(4);
    r.close();
  });

  it('reads packs with offset deltas, packed refs, and a subfolder project', async () => {
    const dir = newRepo('packed');
    for (let n = 0; n < 16; n++) {
      write(path.join(dir, 'paper', 'chapters', 'one.tex'), prose(n));
      write(path.join(dir, 'paper', 'main.tex'), `\\documentclass{article}\n% ${n}\n\\input{chapters/one}\n`);
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', `rev ${n}`);
    }
    git(dir, 'tag', 'v1');
    git(dir, 'gc', '-q', '--prune=now');
    const verify = execFileSync('sh', ['-c', 'git verify-pack -v .git/objects/pack/*.idx'], { cwd: dir, env: ENV, encoding: 'utf8' });
    expect(verify).toMatch(/chain length = [1-9]/); // there are deltas
    expect(git(dir, 'count-objects', '-v')).toMatch(/^count: 0$/m); // nothing loose
    expect(execFileSync('sh', ['-c', 'ls .git/refs/heads | wc -l'], { cwd: dir, encoding: 'utf8' }).trim()).toBe('0'); // refs packed
    const r = reader();
    const a = await r.head(path.join(dir, 'paper', 'chapters', 'one.tex'));
    expect(a).toMatchObject({ kind: 'text', text: prose(15), path: 'paper/chapters/one.tex' });
    expect(await checkAllObjects(dir)).toBeGreaterThan(50);
    r.close();
  });

  it('reads packs with reference deltas and a version 1 index', async () => {
    const dir = newRepo('refdelta');
    for (let n = 0; n < 12; n++) {
      write(path.join(dir, 'a.tex'), prose(n));
      git(dir, 'add', '.');
      git(dir, 'commit', '-q', '-m', `rev ${n}`);
    }
    git(dir, '-c', 'repack.useDeltaBaseOffset=false', '-c', 'pack.indexVersion=1', 'repack', '-q', '-a', '-d', '-f');
    git(dir, 'prune-packed');
    expect(git(dir, 'count-objects', '-v')).toMatch(/^count: 0$/m);
    const idx = execFileSync('sh', ['-c', 'ls .git/objects/pack/*.idx'], { cwd: dir, encoding: 'utf8' }).trim();
    expect(readFileSync(path.join(dir, idx)).subarray(0, 4).equals(Buffer.from([0xff, 0x74, 0x4f, 0x63]))).toBe(false); // version 1
    expect(git(dir, 'verify-pack', '-v', path.join(dir, idx))).toMatch(/chain length = [1-9]/);
    expect(await checkAllObjects(dir)).toBeGreaterThan(30);
    expect(await reader().head(path.join(dir, 'a.tex'))).toMatchObject({ kind: 'text', text: prose(11) });
  });

  it('reads a linked worktree (a .git file) and a detached HEAD', async () => {
    const dir = newRepo('main-wt');
    write(path.join(dir, 'a.tex'), 'main 1\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'one');
    write(path.join(dir, 'a.tex'), 'main 2\n');
    git(dir, 'commit', '-q', '-am', 'two');
    const wt = path.join(tmp, 'linked-wt');
    git(dir, 'worktree', 'add', '-q', '-b', 'side', wt);
    write(path.join(wt, 'a.tex'), 'side 1\n');
    git(wt, 'commit', '-q', '-am', 'side');
    git(dir, 'pack-refs', '--all');
    const r = reader();
    expect(await r.head(path.join(wt, 'a.tex'))).toMatchObject({ kind: 'text', text: 'side 1\n' });
    expect(await r.head(path.join(dir, 'a.tex'))).toMatchObject({ kind: 'text', text: 'main 2\n' });
    git(dir, 'checkout', '-q', '--detach', 'HEAD~1');
    expect(await r.head(path.join(dir, 'a.tex'))).toMatchObject({ kind: 'text', text: 'main 1\n' });
    // a checkout made elsewhere in the worktree is noticed
    git(wt, 'checkout', '-q', 'main~1', '--detach');
    expect(await r.head(path.join(wt, 'a.tex'))).toMatchObject({ kind: 'text', text: 'main 1\n' });
    r.close();
  });

  it('shows nothing for untracked, ignored, symlinked, filtered and binary files, or outside a repository', async () => {
    const dir = newRepo('nothing');
    write(path.join(dir, '.gitignore'), '*.aux\n');
    write(path.join(dir, '.gitattributes'), 'lfs/*.tex filter=lfs diff=lfs merge=lfs -text\nbin.tex -diff\n*.crlf.tex eol=crlf\n');
    write(path.join(dir, 'lfs', 'big.tex'), 'version https://git-lfs.github.com/spec/v1\noid sha256:00\nsize 1\n');
    write(path.join(dir, 'bin.tex'), 'x\n');
    write(path.join(dir, 'kept.tex'), 'kept\n');
    write(path.join(dir, 'w.crlf.tex'), 'a\r\nb\r\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'one');
    write(path.join(dir, 'new.tex'), 'new\n');
    write(path.join(dir, 'x.aux'), 'aux\n');
    symlinkSync(path.join(dir, 'kept.tex'), path.join(dir, 'link.tex'));
    const r = reader();
    expect(await r.head(path.join(dir, 'new.tex'))).toMatchObject({ kind: 'none', reason: 'untracked' });
    expect(await r.head(path.join(dir, 'x.aux'))).toMatchObject({ kind: 'none', reason: 'untracked' });
    expect(await r.head(path.join(dir, 'link.tex'))).toMatchObject({ kind: 'none', reason: 'symlink' });
    expect(await r.head(path.join(dir, 'lfs', 'big.tex'))).toMatchObject({ kind: 'none', reason: 'filtered' });
    expect(await r.head(path.join(dir, 'bin.tex'))).toMatchObject({ kind: 'none', reason: 'binary' });
    // line endings only: compared with '\n'
    expect(await r.head(path.join(dir, 'w.crlf.tex'))).toMatchObject({ kind: 'text', text: 'a\nb\n' });
    const bare = path.join(tmp, 'no-repo-here');
    write(path.join(bare, 'a.tex'), 'a\n');
    const none = await r.head(path.join(bare, 'a.tex'));
    expect(none.kind).toBe('none');
    // an unborn branch
    const empty = newRepo('unborn');
    write(path.join(empty, 'a.tex'), 'a\n');
    expect(await r.head(path.join(empty, 'a.tex'))).toMatchObject({ kind: 'none', reason: 'unborn' });
    r.close();
  });

  it('reads nothing the guard refuses: a repository above a project in "ask" mode', async () => {
    const dir = newRepo('above');
    write(path.join(dir, 'project', 'main.tex'), 'hello\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'one');
    const project = path.join(dir, 'project');
    const seen: string[] = [];
    const guard = (p: string): boolean => {
      seen.push(p);
      return p === project || p.startsWith(project + path.sep);
    };
    expect(await reader(guard).head(path.join(project, 'main.tex'))).toMatchObject({ kind: 'none', reason: 'outside' });
    // a grant for the repository folder: read
    expect(await reader((p) => p.startsWith(dir)).head(path.join(project, 'main.tex'))).toMatchObject({ kind: 'text', text: 'hello\n', path: 'project/main.tex' });
    expect(seen.every((p) => p.startsWith(dir))).toBe(true);
  });

  it('refuses a SHA-256 repository rather than misreading it', async () => {
    const dir = path.join(tmp, 'sha256');
    mkdirSync(dir);
    try {
      git(dir, 'init', '-q', '--object-format=sha256');
    } catch {
      return; // this git cannot make one
    }
    write(path.join(dir, 'a.tex'), 'a\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'one');
    expect(await reader().head(path.join(dir, 'a.tex'))).toMatchObject({ kind: 'none', reason: 'unsupported' });
  });
});

describe('git reader parts', () => {
  it('applies a delta (copy and insert)', () => {
    const base = Buffer.from('hello, world');
    // base size 12, target size 13: copy 0..5 ("hello"), insert "!!", copy 5..11
    const delta = Buffer.from([12, 13, 0x90, 5, 2, 0x21, 0x21, 0x91, 5, 6]);
    expect(applyDelta(base, delta).toString()).toBe('hello!!, worl');
  });

  it('matches attribute globs as git does', () => {
    expect(compileGlob('*.tex').test('a.tex')).toBe(true);
    expect(compileGlob('*.tex').test('d/a.tex')).toBe(false);
    expect(compileGlob('**/x/*.tex').test('x/a.tex')).toBe(true);
    expect(compileGlob('**/x/*.tex').test('p/q/x/a.tex')).toBe(true);
    expect(compileGlob('doc/**').test('doc/a/b.tex')).toBe(true);
    expect(compileGlob('a/**/b').test('a/b')).toBe(true);
    expect(compileGlob('a/**/b').test('a/x/y/b')).toBe(true);
    expect(compileGlob('[!a]b').test('cb')).toBe(true);
    const macros = {};
    const rules = [...parseAttributes('[attr]mine filter=x\n*.tex text\nsecret/*.tex mine\n*.png binary\n', '', macros, true), ...parseAttributes('*.tex !text ident\n', 'sub', macros, false)];
    expect(conversionOf(attributesOf('a.tex', rules))).toBeNull();
    expect(conversionOf(attributesOf('secret/a.tex', rules))).toBe('filtered');
    expect(conversionOf(attributesOf('d/e.png', rules))).toBe('binary');
    expect(conversionOf(attributesOf('sub/a.tex', rules))).toBe('filtered');
    expect(attributesOf('sub/a.tex', rules).has('text')).toBe(false);
  });

  it('reads the config keys that matter', () => {
    const c = parseGitConfig('[core]\n\tbare = false\n\trepositoryformatversion = 1\n[extensions]\n\tobjectFormat = sha256 ; why\n[remote "origin"]\n\turl = x\n');
    expect(c.get('core.bare')).toBe('false');
    expect(c.get('extensions.objectformat')).toBe('sha256');
    expect(c.get('remote.origin.url')).toBe('x');
  });
});
