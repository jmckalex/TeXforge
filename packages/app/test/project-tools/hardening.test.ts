/**
 * The git reader against repositories made to do harm (handover/project-tools.md, docs/11 §3
 * "Git", the bounds): each hostile input is built here, and each must end in a refusal, quickly,
 * without a large allocation, never in a hang. Also: the reader runs in a worker thread
 * (git-host.ts) and never on main's; the bibliography watchers are bounded per window.
 */

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import * as esbuild from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BibService, MAX_WATCHED_PER_WINDOW } from '../../src/main/assist/bib-service.ts';
import { compileGlob, GlobBudget, MAX_ATTRIBUTE_RULES } from '../../src/main/project-tools/git/attributes.ts';
import { applyDelta, Budget, entryHeader, GitReadError, MAX_CHAIN, ObjectStore } from '../../src/main/project-tools/git/objects.ts';
import { CAPS, gitdirOf, GitReader, refFile } from '../../src/main/project-tools/git/repo.ts';
import { GitHost } from '../../src/main/project-tools/git-host.ts';

const hasGit = ((): boolean => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let tmp = '';
beforeAll(() => {
  tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'texforge-hardening-')));
});
afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const dirFor = (name: string): string => {
  const d = path.join(tmp, name);
  mkdirSync(d, { recursive: true });
  return d;
};

// ---------------------------------------------------------------- building packs by hand

const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
/** A pack entry's type-and-size header. */
const objHeader = (type: number, size: number): Buffer => {
  const out = [((type & 7) << 4) | (size % 16)];
  let rest = Math.floor(size / 16);
  while (rest > 0) {
    out[out.length - 1]! |= 0x80;
    out.push(rest % 128);
    rest = Math.floor(rest / 128);
  }
  return Buffer.from(out);
};
/** An offset delta's relative offset, as git writes it. */
const ofsRel = (rel: number): Buffer => {
  const out = [rel & 127];
  let r = rel >>> 7;
  while (r > 0) {
    r -= 1;
    out.unshift(0x80 | (r & 127));
    r >>>= 7;
  }
  return Buffer.from(out);
};
const varint = (n: number): number[] => {
  const out: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
};
/** A delta that copies all of a base of `size` bytes (up to 0xffffff) into a result of the same size. */
const copyAll = (size: number): Buffer => Buffer.from([...varint(size), ...varint(size), 0x80 | 0x10 | 0x20 | 0x40, size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff]);
const blobEntry = (data: Buffer): Buffer => Buffer.concat([objHeader(3, data.length), zlib.deflateSync(data)]);
const ofsEntry = (rel: number, delta: Buffer): Buffer => Buffer.concat([objHeader(6, delta.length), ofsRel(rel), zlib.deflateSync(delta)]);
const refEntry = (base: string, delta: Buffer): Buffer => Buffer.concat([objHeader(7, delta.length), Buffer.from(base, 'hex'), zlib.deflateSync(delta)]);
const idOf = (k: number): string => k.toString(16).padStart(40, '0');

/** A pack and its version 2 index in `objects/pack`; returns the objects folder and the offsets. */
function craftPack(name: string, entries: Array<{ id: string; raw: Buffer | ((offset: number) => Buffer) }>): { objects: string; offsets: number[] } {
  const objects = path.join(dirFor(name), 'objects');
  mkdirSync(path.join(objects, 'pack'), { recursive: true });
  const parts: Buffer[] = [Buffer.from('PACK'), u32(2), u32(entries.length)];
  const offsets: number[] = [];
  let at = 12;
  for (const e of entries) {
    const raw = typeof e.raw === 'function' ? e.raw(at) : e.raw;
    offsets.push(at);
    parts.push(raw);
    at += raw.length;
  }
  parts.push(Buffer.alloc(20));
  const order = entries.map((e, k) => ({ id: Buffer.from(e.id, 'hex'), off: offsets[k]! })).sort((a, b) => Buffer.compare(a.id, b.id));
  const fan = Buffer.alloc(1024);
  for (let b = 0; b < 256; b++) fan.writeUInt32BE(order.filter((o) => o.id[0]! <= b).length, b * 4);
  const idx = Buffer.concat([Buffer.from([0xff, 0x74, 0x4f, 0x63]), u32(2), fan, ...order.map((o) => o.id), ...order.map(() => u32(0)), ...order.map((o) => u32(o.off)), Buffer.alloc(40)]);
  writeFileSync(path.join(objects, 'pack', 'pack-test.pack'), Buffer.concat(parts));
  writeFileSync(path.join(objects, 'pack', 'pack-test.idx'), idx);
  return { objects, offsets };
}

const refusal = async (p: Promise<unknown>): Promise<GitReadError> => {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(GitReadError);
    return err as GitReadError;
  }
  throw new Error('expected a refusal');
};

// ---------------------------------------------------------------- 1. sizes taken on trust

describe('sizes from the file are not believed', () => {
  it('a delta that says it makes 4 GB is refused before anything is allocated', () => {
    const delta = Buffer.from([...varint(1), ...varint(2 ** 32), ...Array.from({ length: 1000 }, () => [0x90, 0x00]).flat()]);
    const t0 = performance.now();
    expect(() => applyDelta(Buffer.from('x'), delta, 8 * 1024 * 1024)).toThrow(/too large/);
    expect(performance.now() - t0).toBeLessThan(50);
  });

  it('a pack entry that declares a terabyte is refused before its data is read', async () => {
    const { objects } = craftPack('pack-huge', [{ id: idOf(1), raw: Buffer.concat([objHeader(3, 2 ** 40), Buffer.alloc(64)]) }]);
    const store = new ObjectStore(objects, () => true);
    const err = await refusal(store.read(idOf(1)));
    expect(err.message).toBe('too large');
    expect(err.detail).toMatch(/declares 1099511627776 bytes/);
    store.close();
  });

  it('a header that runs past its 32 bytes is malformed, not read with undefined', () => {
    expect(() => entryHeader(Buffer.alloc(32, 0xff), 100)).toThrow(/malformed/);
    expect(() => entryHeader(Buffer.from([0xe5]), 100)).toThrow(/malformed/); // an offset delta with no offset
    expect(() => entryHeader(Buffer.from([0x75, ...Array(10).fill(0)]), 100)).toThrow(/malformed/); // a reference delta, its id cut short
  });

  it('a loose object that inflates to 64 MB, from a file of 64 KB, is refused at 8 MB', async () => {
    const objects = path.join(dirFor('loose-bomb'), 'objects');
    const id = 'ab' + '1'.repeat(38);
    mkdirSync(path.join(objects, 'ab'), { recursive: true });
    const bomb = zlib.deflateSync(Buffer.concat([Buffer.from(`blob ${64 * 1024 * 1024}\0`), Buffer.alloc(64 * 1024 * 1024)]), { level: 9 });
    expect(bomb.length).toBeLessThan(128 * 1024);
    writeFileSync(path.join(objects, 'ab', id.slice(2)), bomb);
    const store = new ObjectStore(objects, () => true);
    const err = await refusal(store.read(id));
    expect([err.message, err.detail]).toEqual(['too large', expect.stringMatching(/inflates past 8388608 bytes/)]);
    // and a file larger than any object could be is not read at all
    const id2 = 'ab' + '2'.repeat(38);
    writeFileSync(path.join(objects, 'ab', id2.slice(2)), randomBytes(9 * 1024 * 1024));
    expect((await refusal(store.read(id2))).detail).toMatch(/is over 8388608 bytes/);
    store.close();
  });
});

// ---------------------------------------------------------------- 2. work made to repeat

describe('work that could be made to repeat', () => {
  it('an offset delta whose offset is 0 names itself: refused at once', async () => {
    const { objects } = craftPack('ofs-self', [{ id: idOf(1), raw: Buffer.concat([objHeader(6, 6), ofsRel(0), zlib.deflateSync(copyAll(16))]) }]);
    const store = new ObjectStore(objects, () => true);
    expect((await refusal(store.read(idOf(1)))).message).toMatch(/names itself/);
    store.close();
  });

  it('reference deltas that are each other’s bases: refused, not followed round', async () => {
    const { objects } = craftPack('ref-cycle', [
      { id: idOf(1), raw: refEntry(idOf(2), copyAll(16)) },
      { id: idOf(2), raw: refEntry(idOf(1), copyAll(16)) },
    ]);
    const store = new ObjectStore(objects, () => true);
    expect((await refusal(store.read(idOf(1)))).message).toMatch(/each other’s bases/);
    store.close();
  });

  it(`a chain longer than git can write (${MAX_CHAIN}) is refused; a per-question budget stops sooner`, async () => {
    const n = MAX_CHAIN + 2;
    const entries: Array<{ id: string; raw: Buffer | ((o: number) => Buffer) }> = [{ id: idOf(1), raw: blobEntry(Buffer.alloc(16, 0x61)) }];
    const lens: number[] = [blobEntry(Buffer.alloc(16, 0x61)).length];
    for (let k = 1; k <= n; k++) {
      const rel = lens[k - 1]!;
      const raw = ofsEntry(rel, copyAll(16));
      entries.push({ id: idOf(k + 1), raw });
      lens.push(raw.length);
    }
    const { objects } = craftPack('long-chain', entries);
    const store = new ObjectStore(objects, () => true);
    // within the limit: read, and right
    expect((await store.read(idOf(MAX_CHAIN)))!.data.toString()).toBe('a'.repeat(16));
    const fresh = new ObjectStore(objects, () => true);
    expect((await refusal(fresh.read(idOf(n + 1)))).message).toMatch(new RegExp(`longer than ${MAX_CHAIN}`));
    // the budget: 50 objects for this question
    const again = new ObjectStore(objects, () => true);
    const err = await refusal(again.read(idOf(200), new Budget({ objects: 50, bytes: 1e12, ms: 60_000 })));
    expect([err.message, err.detail]).toEqual(['too large', expect.stringMatching(/more than 50 objects/)]);
    for (const s of [store, fresh, again]) s.close();
  });

  it('a chain that re-makes a megabyte at every step runs out of bytes, not memory', async () => {
    const mb = 1024 * 1024;
    const base = blobEntry(Buffer.alloc(mb));
    const entries: Array<{ id: string; raw: Buffer }> = [{ id: idOf(1), raw: base }];
    let prev = base.length;
    for (let k = 1; k <= 100; k++) {
      const raw = ofsEntry(prev, copyAll(mb));
      entries.push({ id: idOf(k + 1), raw });
      prev = raw.length;
    }
    const { objects } = craftPack('mb-chain', entries);
    const store = new ObjectStore(objects, () => true);
    const err = await refusal(store.read(idOf(101), new Budget({ objects: 1e6, bytes: 32 * mb, ms: 60_000 })));
    expect(err.detail).toMatch(/more than 33554432 bytes made/);
    store.close();
  });
});

// ---------------------------------------------------------------- 3. small files

describe('small files', () => {
  /** A repository skeleton (no git needed): HEAD, objects, config; the file `a.tex` beside it. */
  const skeleton = (name: string, head: string | null): { dir: string; file: string } => {
    const dir = dirFor(name);
    mkdirSync(path.join(dir, '.git', 'objects'), { recursive: true });
    if (head !== null) writeFileSync(path.join(dir, '.git', 'HEAD'), head);
    writeFileSync(path.join(dir, '.git', 'config'), '[core]\n');
    writeFileSync(path.join(dir, 'a.tex'), 'x\n');
    return { dir, file: path.join(dir, 'a.tex') };
  };

  it('a HEAD of a megabyte is too large, not read whole', async () => {
    const { file } = skeleton('big-head', 'ref: refs/heads/' + 'a'.repeat(1024 * 1024));
    const r = new GitReader({ guard: () => true });
    expect(await r.head(file)).toMatchObject({ kind: 'none', reason: 'too-large', detail: expect.stringMatching(new RegExp(`HEAD is over ${CAPS.line} bytes`)) });
    r.close();
  });

  it.skipIf(process.platform === 'win32')('a HEAD that is a named pipe does not hang the reader', async () => {
    const { dir, file } = skeleton('fifo-head', null);
    execFileSync('mkfifo', [path.join(dir, '.git', 'HEAD')]);
    const r = new GitReader({ guard: () => true });
    const t0 = performance.now();
    expect((await r.head(file)).kind).toBe('none');
    expect(performance.now() - t0).toBeLessThan(2_000);
    r.close();
  });

  it('the gitdir: line is found in linear time, whatever its spaces', () => {
    const line = 'gitdir:' + ' '.repeat(400_000) + 'x' + ' '.repeat(400_000) + 'y';
    const t0 = performance.now();
    expect(gitdirOf(line)).toBe('x' + ' '.repeat(400_000) + 'y');
    expect(gitdirOf('nothing\ngitdir:   ../.git/worktrees/w  \n')).toBe('../.git/worktrees/w');
    expect(gitdirOf('gitdir:    \n')).toBeNull();
    expect(performance.now() - t0).toBeLessThan(100);
  });
});

// ---------------------------------------------------------------- 4. attribute patterns

describe('attribute patterns', () => {
  it('match as git does, without a regular expression', () => {
    const t = (g: string, p: string): boolean => compileGlob(g).test(p);
    expect(t('*.tex', 'a.tex')).toBe(true);
    expect(t('*.tex', 'd/a.tex')).toBe(false);
    expect(t('a?c', 'abc')).toBe(true);
    expect(t('a?c', 'a/c')).toBe(false);
    expect(t('[a-c]x', 'bx')).toBe(true);
    expect(t('[!a-c]x', 'bx')).toBe(false);
    expect(t('[]]x', ']x')).toBe(true);
    expect(t('[[:digit:]]*', '7up')).toBe(true);
    expect(t('\\*x', '*x')).toBe(true);
    expect(t('\\*x', 'ax')).toBe(false);
    expect(t('doc/**', 'doc/a/b.tex')).toBe(true);
    expect(t('doc/**', 'doc')).toBe(false);
    expect(t('**', 'a/b/c')).toBe(true);
    expect(t('**/x/*.tex', 'x/a.tex')).toBe(true);
    expect(t('a/**/b', 'a/b')).toBe(true);
    expect(t('a/**/b', 'a/x/y/b')).toBe(true);
    expect(t('a/**/b', 'a/x/y/c')).toBe(false);
    expect(t('a**b', 'axxb')).toBe(true);
    expect(t('a**b', 'ax/xb')).toBe(false);
  });

  it('`*a*a*a*a*a*a*a*a*a*b` against a long name ends at once', () => {
    const g = compileGlob('*a*a*a*a*a*a*a*a*a*b');
    const t0 = performance.now();
    expect(g.test('a'.repeat(20_000))).toBe(false);
    expect(compileGlob('**/' + '*a'.repeat(30) + 'b').test(Array.from({ length: 200 }, () => 'a'.repeat(100)).join('/'))).toBe(false);
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('a budget of steps bounds whatever is left', () => {
    expect(() => compileGlob('*a'.repeat(500) + 'b').test('a'.repeat(4000), new GlobBudget(1_000))).toThrow(/too large/);
    expect(compileGlob('*a'.repeat(500) + 'b').test('a'.repeat(4000), new GlobBudget(100_000))).toBe(false);
  });

  it.skipIf(!hasGit)(`more than ${MAX_ATTRIBUTE_RULES} rules, or a .gitattributes over ${CAPS.attributes} bytes: too large`, async () => {
    const dir = dirFor('many-rules');
    git(dir, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(dir, 'a.tex'), 'x\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'one');
    const r = new GitReader({ guard: () => true });
    expect((await r.head(path.join(dir, 'a.tex'))).kind).toBe('text');
    writeFileSync(path.join(dir, '.gitattributes'), Array.from({ length: MAX_ATTRIBUTE_RULES + 1 }, (_, k) => `f${k} text`).join('\n'));
    expect(await r.head(path.join(dir, 'a.tex'))).toMatchObject({ kind: 'none', reason: 'too-large', detail: expect.stringMatching(/attribute rules/) });
    writeFileSync(path.join(dir, '.gitattributes'), '# ' + 'x'.repeat(CAPS.attributes) + '\n');
    expect(await r.head(path.join(dir, 'a.tex'))).toMatchObject({ kind: 'none', reason: 'too-large', detail: expect.stringMatching(/\.gitattributes is over/) });
    r.close();
  });
});

// ---------------------------------------------------------------- 5. ref names

describe('ref names', () => {
  it('refuse a backslash and a drive colon, which would climb on Windows (path.win32 on every platform)', () => {
    const gitDir = 'C:\\work\\paper\\.git';
    // what the check prevents: path.join on Windows takes the backslashes as separators
    expect(path.win32.join(gitDir, 'refs', 'a\\..\\..\\..\\x')).toBe('C:\\work\\paper\\x');
    for (const name of ['refs/a\\..\\..\\x', 'refs/a\\..\\..\\..\\x', 'refs/heads/C:x', 'refs/../x', 'refs/a..b', 'refs/heads/.hidden', 'refs/heads/x.lock', 'refs//x', 'refs/heads/a b', 'refs/heads/x@{1}', 'other/x', 'refs/x\0y']) {
      expect(() => refFile(gitDir, name, path.win32), name).toThrow(/bad ref name/);
      expect(() => refFile('/r/.git', name, path.posix), name).toThrow(/bad ref name/);
    }
    expect(refFile(gitDir, 'refs/heads/main', path.win32)).toBe('C:\\work\\paper\\.git\\refs\\heads\\main');
    expect(refFile('/r/.git', 'HEAD', path.posix)).toBe('/r/.git/HEAD');
  });
});

// ---------------------------------------------------------------- 6. the worker thread

describe.skipIf(!hasGit)('the reader in its worker thread', () => {
  let workerFile = '';
  beforeAll(async () => {
    workerFile = path.join(tmp, 'project-git-worker.cjs');
    await esbuild.build({ entryPoints: [path.resolve(import.meta.dirname, '../../src/main/project-tools/git-worker.ts')], bundle: true, platform: 'node', format: 'cjs', target: 'node22', outfile: workerFile, logLevel: 'silent' });
  });

  it('answers from a worker thread, never main’s', async () => {
    const dir = dirFor('worker-repo');
    git(dir, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(dir, 'a.tex'), 'hello\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'one');
    const host = new GitHost(workerFile);
    try {
      const a = await host.head({ root: dir, roots: null, file: path.join(dir, 'a.tex') });
      expect(a).toMatchObject({ kind: 'text', text: 'hello\n', path: 'a.tex' });
      expect(a.thread).toBeGreaterThan(0);
      // the rule as data: the repository's folder not among the roots
      expect(await host.head({ root: dir, roots: [path.join(dir, 'elsewhere')], file: path.join(dir, 'a.tex') })).toMatchObject({ kind: 'none', reason: 'outside' });
    } finally {
      host.dispose();
    }
  });

  it('a worker stuck past its time is ended and the question answered; one that cannot start is an error', async () => {
    const stuckFile = path.join(tmp, 'stuck-worker.cjs');
    writeFileSync(stuckFile, "require('node:worker_threads').parentPort.on('message', () => { for (;;) {} });");
    const host = new GitHost(stuckFile, { timeoutMs: 300 });
    const t0 = performance.now();
    expect(await host.head({ root: tmp, roots: null, file: path.join(tmp, 'x.tex') })).toMatchObject({ kind: 'none', reason: 'too-large' });
    expect(performance.now() - t0).toBeLessThan(3_000);
    host.dispose();
    const missing = new GitHost(path.join(tmp, 'no-such-worker.cjs'));
    expect(await missing.head({ root: tmp, roots: null, file: path.join(tmp, 'x.tex') })).toMatchObject({ kind: 'none', reason: 'error', detail: expect.stringMatching(/could not start its worker/) });
    missing.dispose();
  });
});

// ---------------------------------------------------------------- bibliography watchers

describe('bibliography watchers', () => {
  it(`at most ${MAX_WATCHED_PER_WINDOW} per window, the least recently named let go`, async () => {
    const dir = dirFor('bibs');
    const s = new BibService({ workerFile: null, notify: () => undefined });
    try {
      const ctx = { root: dir, main: 'main.tex', outside: 'any' as const, covers: () => false };
      for (let k = 0; k < MAX_WATCHED_PER_WINDOW + 10; k++) {
        writeFileSync(path.join(dir, `r${k}.bib`), `@book{k${k}, title={T}}\n`);
        await s.load(1, ctx, [`r${k}`], {});
      }
      const watched = [...s.watched.keys()].map((f) => path.basename(f));
      expect(watched.length).toBe(MAX_WATCHED_PER_WINDOW);
      expect(watched).not.toContain('r0.bib');
      expect(watched).toContain(`r${MAX_WATCHED_PER_WINDOW + 9}.bib`);
      // named again: the most recent, kept
      await s.load(1, ctx, ['r10'], {});
      writeFileSync(path.join(dir, 'new.bib'), '@book{n, title={N}}\n');
      await s.load(1, ctx, ['new'], {});
      expect([...s.watched.keys()].map((f) => path.basename(f))).toContain('r10.bib');
      // another window naming the same file keeps it watched when the first lets it go
      await s.load(2, ctx, ['r11'], {});
      s.forget(1);
      expect([...s.watched.keys()].map((f) => path.basename(f))).toEqual(['r11.bib']);
    } finally {
      s.dispose();
    }
  });
});
