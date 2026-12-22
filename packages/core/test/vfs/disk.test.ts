/** The disk interface: the Node implementation over a real directory, and the in-memory one. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryDisk, NOT_LOCAL, NodeDisk, OverlayDisk, readFailureCode, unreadableReason } from '../../src/vfs/disk.ts';
import { MemoDisk } from '../../src/host/tree.ts';
import type { WritableDisk } from '../../src/vfs/disk.ts';
import { Vfs } from '../../src/vfs/vfs.ts';
import { bin, enc, flags } from './support.ts';

const dirs: string[] = [];
function tempDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'texforge-vfs-'));
  dirs.push(d);
  return d;
}
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function exercise(make: (files: Record<string, string>) => WritableDisk): void {
  const d = make({ 'main.tex': 'hello\n', 'chap/one.tex': 'one\n' });
  expect(d.stat('')?.kind).toBe('dir');
  expect(d.stat('main.tex')).toMatchObject({ kind: 'file', size: 6 });
  expect(d.stat('chap')?.kind).toBe('dir');
  expect(d.stat('nope')).toBeNull();
  expect(bin(d.read('chap/one.tex')!)).toBe('one\n');
  expect(d.read('chap')).toBeNull();
  expect(d.list('')).toEqual(['chap', 'main.tex']);
  expect(d.list('main.tex')).toBeNull();
  expect(d.write('new.txt', enc('n'))).toBe(true);
  expect(d.write('missing/x', enc('n'))).toBe(false);
  expect(d.mkdir('sub')).toBe(true);
  expect(d.mkdir('sub')).toBe(false);
  expect(d.rename('new.txt', 'sub/new.txt')).toBe(true);
  expect(bin(d.read('sub/new.txt')!)).toBe('n');
  expect(d.unlink('sub/new.txt')).toBe(true);
  expect(d.unlink('sub/new.txt')).toBe(false);
}

describe('disk sources', () => {
  it('MemoryDisk', () => exercise((files) => new MemoryDisk(files)));

  it('NodeDisk over a real directory', () =>
    exercise((files) => {
      const root = tempDir();
      for (const [p, t] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
        fs.writeFileSync(path.join(root, p), t);
      }
      return new NodeDisk(root, { writable: true });
    }));

  it('NodeDisk writes a file whole: under a temporary name, renamed over the old one', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-disk-atomic-'));
    try {
      const d = new NodeDisk(root, { writable: true });
      fs.writeFileSync(path.join(root, 'f'), 'old');
      const ino = fs.statSync(path.join(root, 'f')).ino;
      expect(d.write('f', enc('new contents'))).toBe(true);
      expect(fs.readFileSync(path.join(root, 'f'), 'utf8')).toBe('new contents');
      // A new file (a new inode), not the old one rewritten in place: a reader holding the old
      // one open never sees it half written.
      expect(fs.statSync(path.join(root, 'f')).ino).not.toBe(ino);
      expect(fs.readdirSync(root)).toEqual(['f']);
      // A failure (no such directory, or a directory in the way) leaves no temporary file behind.
      fs.mkdirSync(path.join(root, 'dir'));
      expect(d.write('dir', enc('x'))).toBe(false);
      expect(d.write('missing/f', enc('x'))).toBe(false);
      expect(fs.readdirSync(root).sort()).toEqual(['dir', 'f']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('NodeDisk refuses writes unless writable, and paths that escape its root', () => {
    const root = tempDir();
    const d = new NodeDisk(root);
    expect(d.write('x', enc('x'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'x'))).toBe(false);
    expect(() => d.read('../etc/passwd')).toThrow(/escapes/);
  });

  it('OverlayDisk: the same, with the writes in memory', () => exercise((files) => new OverlayDisk(new MemoryDisk(files))));

  it('OverlayDisk over a real directory never writes to it: what is written, made, removed or renamed is so in this view only', () => {
    const root = tempDir();
    fs.mkdirSync(path.join(root, 'fonts/cache'), { recursive: true });
    fs.writeFileSync(path.join(root, 'fonts/cache/a.cache'), 'prepared');
    fs.writeFileSync(path.join(root, 'conf'), 'prepared');
    const snapshot = () => (fs.readdirSync(root, { recursive: true }) as string[]).sort().map((p) => [p, fs.statSync(path.join(root, p)).isFile() ? fs.readFileSync(path.join(root, p), 'utf8') : '/']);
    const before = snapshot();
    const d = new OverlayDisk(new NodeDisk(root));
    expect(d.write('tf-marker.txt', enc('marker'))).toBe(true);
    expect(d.write('conf', enc('changed'))).toBe(true);
    expect(d.mkdir('fonts/cache/a.cache.LCK')).toBe(true);
    expect(d.list('fonts/cache')).toEqual(['a.cache', 'a.cache.LCK']);
    expect(d.unlink('fonts/cache')).toBe(false);
    expect(d.unlink('fonts/cache/a.cache.LCK')).toBe(true);
    expect(d.rename('fonts/cache/a.cache', 'fonts/cache/b.cache')).toBe(true);
    expect(d.rename('fonts', 'other')).toBe(false);
    expect(bin(d.read('tf-marker.txt')!)).toBe('marker');
    expect(bin(d.read('conf')!)).toBe('changed');
    expect(d.stat('fonts/cache/a.cache')).toBeNull();
    expect(bin(d.read('fonts/cache/b.cache')!)).toBe('prepared');
    expect(d.list('')).toEqual(['conf', 'fonts', 'tf-marker.txt']);
    expect(d.unlink('conf')).toBe(true);
    expect(d.read('conf')).toBeNull();
    expect(d.list('')).toEqual(['fonts', 'tf-marker.txt']);
    expect(d.written).toEqual(['fonts/cache/b.cache', 'tf-marker.txt']);
    expect(snapshot()).toEqual(before);
    // another view of the same directory sees it as it is on disk
    const e = new OverlayDisk(new NodeDisk(root));
    expect(e.stat('tf-marker.txt')).toBeNull();
    expect(bin(e.read('conf')!)).toBe('prepared');
    expect(e.list('fonts/cache')).toEqual(['a.cache']);
  });

  it('a VFS over a real project folder never writes to it', () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'main.tex'), 'real\n');
    fs.writeFileSync(path.join(root, 'doc.aux'), 'external build\n');
    const v = new Vfs({ project: new NodeDisk(root, { writable: true }), jobname: 'doc' });
    const h = v.open('/p/main.tex', flags('tex'));
    const buf = new Uint8Array(16);
    expect(bin(buf.subarray(0, v.readLine(h, buf)))).toBe('real');
    expect(v.open('/p/doc.aux', flags('tex'))).toBe(-44);
    const w = v.open('/p/doc.aux', flags('w'));
    v.write(w, enc('ours'), 0);
    v.close(w);
    expect(fs.readFileSync(path.join(root, 'doc.aux'), 'utf8')).toBe('external build\n');
    expect(fs.readdirSync(root).sort()).toEqual(['doc.aux', 'main.tex']);
  });
});

/** A normal user is refused a file with no permissions; root is not. */
const asRoot = process.getuid?.() === 0;

describe('a file that is there and cannot be read (DiskSource.failure)', () => {
  it.skipIf(asRoot)('NodeDisk: no bytes and the reason; once readable, read and no reason', () => {
    const root = tempDir();
    const f = path.join(root, 'secret.tex');
    fs.writeFileSync(f, 'secret\n');
    fs.chmodSync(f, 0o000);
    const d = new NodeDisk(root);
    expect(d.stat('secret.tex')).toMatchObject({ kind: 'file', size: 7 });
    expect(d.read('secret.tex')).toBeNull();
    expect(d.failure('secret.tex')).toBe('EACCES');
    // A file that is not there, or a folder, is no failure.
    expect(d.read('nope.tex')).toBeNull();
    expect(d.failure('nope.tex')).toBeNull();
    fs.chmodSync(f, 0o644);
    expect(bin(d.read('secret.tex')!)).toBe('secret\n');
    expect(d.failure('secret.tex')).toBeNull();
  });

  it("a cloud provider's file not on this computer (bytes, no blocks): not read now, fetched in the background, then read", async () => {
    const root = tempDir();
    const f = path.join(root, 'chapter.tex');
    fs.writeFileSync(f, '');
    fs.truncateSync(f, 4096);
    if (fs.statSync(f).blocks !== 0) return; // a file system without holes cannot stand in for one
    const fetched: string[] = [];
    let done!: () => void;
    const came = new Promise<void>((res) => (done = res));
    const d = new NodeDisk(root, { onFetched: (rel) => (fetched.push(rel), done()) });
    expect(d.read('chapter.tex')).toBeNull();
    expect(d.failure('chapter.tex')).toBe(NOT_LOCAL);
    // Asked again before it has come: still not read, and not fetched twice.
    expect(d.read('chapter.tex')).toBeNull();
    await came;
    expect(fetched).toEqual(['chapter.tex']);
    // It has come; a file system that counts no blocks at all is read as usual from then on.
    expect(d.read('chapter.tex')?.length).toBe(4096);
    expect(d.failure('chapter.tex')).toBeNull();
    // Without the callback such a file is read at once, as any other.
    expect(new NodeDisk(root).read('chapter.tex')?.length).toBe(4096);
  });

  it('Windows: a file with bytes and no blocks (NTFS keeps a small one in its record) is read at once', () => {
    const root = tempDir();
    const f = path.join(root, 'main.tex');
    fs.writeFileSync(f, '');
    fs.truncateSync(f, 4096);
    if (fs.statSync(f).blocks !== 0) return; // a file system without holes cannot stand in for one
    const fetched: string[] = [];
    const d = new NodeDisk(root, { onFetched: (rel) => fetched.push(rel), platform: 'win32' });
    expect(d.read('main.tex')?.length).toBe(4096);
    expect(d.failure('main.tex')).toBeNull();
    expect(fetched).toEqual([]);
  });

  it('MemoDisk keeps no failed read; MemoryDisk stands in for an unreadable file', () => {
    const m = new MemoryDisk({ 'a.sty': 'A', 'b.sty': 'B' });
    m.unreadable.set('a.sty', 'EPERM');
    const memo = new MemoDisk(m);
    expect(memo.read('a.sty')).toBeNull();
    expect(memo.failure('a.sty')).toBe('EPERM');
    expect(memo.failure('b.sty')).toBeNull();
    m.unreadable.delete('a.sty');
    expect(bin(memo.read('a.sty')!)).toBe('A');
    expect(memo.failure('a.sty')).toBeNull();
    expect(m.failure('nope.sty')).toBeNull();
  });

  it('the reasons in plain words', () => {
    expect(unreadableReason('EACCES')).toMatch(/^permission denied/);
    expect(unreadableReason('EPERM')).toMatch(/^macOS did not allow TeXforge to read it/);
    expect(unreadableReason(NOT_LOCAL)).toBe('it is kept online by a cloud service and is not on this computer yet');
    expect(unreadableReason('ETIMEDOUT')).toMatch(/could not be fetched \(ETIMEDOUT\)/);
    expect(unreadableReason('EXYZ')).toBe('the system refused to read it (EXYZ)');
    expect(readFailureCode({ code: 'ENOENT' })).toBeNull();
    expect(readFailureCode({ code: 'EACCES' })).toBe('EACCES');
  });
});
