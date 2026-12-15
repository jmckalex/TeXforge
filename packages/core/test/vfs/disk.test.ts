/** The disk interface: the Node implementation over a real directory, and the in-memory one. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryDisk, NodeDisk } from '../../src/vfs/disk.ts';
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
