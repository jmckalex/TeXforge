/**
 * What the VFS reads and keeps of the TeX trees (layers.ts, vfs.ts `#worldStat`): a lookup or a
 * stat of a tree file does not read it, its size being the disk's stat; a font file's bytes are
 * kept only while recently used, and while a handle on it is open; a lookup outside the project
 * does not read the file either, but a full stat there still does (its answer is compared by
 * content after a change). Everything the engine is told stays the same.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { DiskSource } from '../../src/vfs/disk.ts';
import { MemoryDisk, NodeDisk } from '../../src/vfs/disk.ts';
import { CachedTree, RecentBytes } from '../../src/vfs/layers.ts';
import { OutsideAccess } from '../../src/vfs/outside.ts';
import { Vfs } from '../../src/vfs/vfs.ts';
import { flags } from './support.ts';

const MiB = 1024 * 1024;

/** A disk that counts its reads by path. */
function counted(files: Record<string, Uint8Array | string>): { disk: DiskSource; reads: Map<string, number> } {
  const base = new MemoryDisk(files);
  const reads = new Map<string, number>();
  return {
    reads,
    disk: {
      stat: (rel) => base.stat(rel),
      list: (rel) => base.list(rel),
      read: (rel) => {
        reads.set(rel, (reads.get(rel) ?? 0) + 1);
        return base.read(rel);
      },
    },
  };
}

const bytes = (n: number, fill = 7) => new Uint8Array(n).fill(fill);

function readAll(vfs: Vfs, p: string, chunk = 65536): Uint8Array | number {
  const h = vfs.open(p, flags('r'));
  if (h < 0) return h;
  const parts: Uint8Array[] = [];
  for (let pos = 0; ; ) {
    const buf = new Uint8Array(chunk);
    const k = vfs.read(h, buf, pos);
    if (k <= 0) break;
    parts.push(buf.subarray(0, k));
    pos += k;
  }
  vfs.close(h);
  const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
  let at = 0;
  for (const b of parts) (out.set(b, at), (at += b.length));
  return out;
}

describe('tree files: a lookup or a stat reads nothing', () => {
  it('probe, full and digits stats give the disk size without reading; a read gives the same length', () => {
    const { disk, reads } = counted({ 'fonts/a.otf': bytes(5000), 'tex/b.sty': 'hello\n' });
    const vfs = new Vfs({ project: new MemoryDisk({ 'main.tex': 'x\n' }), jobname: 'main', trees: [disk] });
    for (const reason of ['probe', 'full', 'digits'] as const) {
      expect(vfs.stat('/t/0/fonts/a.otf', reason)).toMatchObject({ kind: 'file', size: 5000 });
      expect(vfs.stat('/t/0/tex/b.sty', reason)).toMatchObject({ kind: 'file', size: 6 });
    }
    expect(vfs.readdir('/t/0/fonts')).toEqual(['a.otf']);
    expect(reads.size).toBe(0);
    expect((readAll(vfs, '/t/0/fonts/a.otf') as Uint8Array).length).toBe(5000);
    expect(reads.get('fonts/a.otf')).toBe(1);
  });

  it('a handle on a tree file reports the size it reads', () => {
    const { disk } = counted({ 'fonts/a.ttf': bytes(1234) });
    const vfs = new Vfs({ project: new MemoryDisk({}), jobname: 'main', trees: [disk] });
    const h = vfs.open('/t/0/fonts/a.ttf', flags('r'));
    expect(vfs.size(h)).toBe(1234);
    vfs.close(h);
  });

  it('a lookup of a missing or a directory path reads nothing and answers as before', () => {
    const { disk, reads } = counted({ 'fonts/x/a.pfb': bytes(10) });
    const vfs = new Vfs({ project: new MemoryDisk({}), jobname: 'main', trees: [disk] });
    expect(vfs.stat('/t/0/fonts/x', 'probe')).toMatchObject({ kind: 'dir', size: 0 });
    expect(vfs.stat('/t/0/fonts/none.pfb', 'probe')).toBeNull();
    expect(reads.size).toBe(0);
  });
});

describe('tree font files: kept only while recently used', () => {
  it('past the budget the oldest font is dropped and read again; other tree files are kept', () => {
    const files: Record<string, Uint8Array | string> = { 'tex/p.sty': 'p\n' };
    for (let i = 0; i < 6; i++) files[`fonts/f${i}.otf`] = bytes(MiB, i + 1);
    const { disk, reads } = counted(files);
    const vfs = new Vfs({ project: new MemoryDisk({}), jobname: 'main', trees: [disk], recentFontBytes: 3 * MiB });
    for (let i = 0; i < 6; i++) expect((readAll(vfs, `/t/0/fonts/f${i}.otf`) as Uint8Array)[0]).toBe(i + 1);
    // f3, f4, f5 are the recent three: no new read
    for (const i of [3, 4, 5]) readAll(vfs, `/t/0/fonts/f${i}.otf`);
    for (const i of [3, 4, 5]) expect(reads.get(`fonts/f${i}.otf`)).toBe(1);
    // f0 was dropped: read again, the same bytes
    expect(readAll(vfs, '/t/0/fonts/f0.otf')).toEqual(bytes(MiB, 1));
    expect(reads.get('fonts/f0.otf')).toBe(2);
    readAll(vfs, '/t/0/tex/p.sty');
    readAll(vfs, '/t/0/tex/p.sty');
    expect(reads.get('tex/p.sty')).toBe(1);
  });

  it('an open handle keeps its font while others are read in turn', () => {
    const { disk, reads } = counted({ 'a.ttc': bytes(2 * MiB, 1), 'b.ttc': bytes(2 * MiB, 2) });
    const vfs = new Vfs({ project: new MemoryDisk({}), jobname: 'main', trees: [disk], recentFontBytes: MiB });
    const ha = vfs.open('/t/0/a.ttc', flags('r'));
    const hb = vfs.open('/t/0/b.ttc', flags('r'));
    const buf = new Uint8Array(16);
    for (let pos = 0; pos < 64 * 1024; pos += 4096) {
      expect(vfs.read(ha, buf, pos)).toBe(16);
      expect(buf[0]).toBe(1);
      expect(vfs.read(hb, buf, pos)).toBe(16);
      expect(buf[0]).toBe(2);
    }
    expect(reads.get('a.ttc')).toBe(1);
    expect(reads.get('b.ttc')).toBe(1);
    vfs.close(ha);
    vfs.close(hb);
  });

  it('a budget of its own: RecentBytes keeps the newest entry whatever its size', () => {
    const r = new RecentBytes(10);
    const dropped: string[] = [];
    const e = (name: string, size: number) => ({ size, drop: () => void dropped.push(name) });
    const a = e('a', 4);
    const b = e('b', 4);
    const c = e('c', 40);
    r.use(a);
    r.use(b);
    r.use(a);
    expect(r.bytes).toBe(8);
    r.use(c);
    expect(dropped).toEqual(['b', 'a']);
    expect(r.bytes).toBe(40);
  });

  it('a tree changed: what was kept is forgotten, and read again', () => {
    const { disk, reads } = counted({ 'a.otf': bytes(100) });
    const vfs = new Vfs({ project: new MemoryDisk({}), jobname: 'main', trees: [disk], treeFingerprints: ['one'] });
    readAll(vfs, '/t/0/a.otf');
    vfs.treeChanged(0, 'two');
    readAll(vfs, '/t/0/a.otf');
    expect(reads.get('a.otf')).toBe(2);
  });

  it('the project and files outside it keep what they read (a change is found by comparing it)', () => {
    const { disk, reads } = counted({ 'main.tex': 'x\n', 'f.otf': bytes(MiB) });
    const t = new CachedTree(disk);
    t.file('f.otf');
    t.file('f.otf');
    expect(reads.get('f.otf')).toBe(1);
  });
});

describe('outside the project: a lookup reads nothing, a full stat reads the file', () => {
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-vfs-tree-bytes-')));
  afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

  it('probe: size from the disk, nothing kept; full: read whole, as before', () => {
    const proj = path.join(scratch, 'paper');
    const lib = path.join(scratch, 'lib');
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(lib, { recursive: true });
    fs.writeFileSync(path.join(proj, 'main.tex'), 'main\n');
    fs.writeFileSync(path.join(lib, 'big.otf'), bytes(3000));
    fs.writeFileSync(path.join(lib, 'x.tex'), 'abc\n');
    const outside = new OutsideAccess(proj, 'any');
    const vfs = new Vfs({ project: outside.project(new NodeDisk(proj)), jobname: 'main', outside });
    const reads: string[] = [];
    const real = NodeDisk.prototype.read;
    NodeDisk.prototype.read = function (this: NodeDisk, rel: string) {
      reads.push(rel);
      return real.call(this, rel);
    };
    try {
      expect(vfs.stat(`${lib}/big.otf`, 'probe')).toMatchObject({ kind: 'file', size: 3000 });
      expect(reads.filter((r) => r.endsWith('big.otf'))).toEqual([]);
      expect(vfs.stat(`${lib}/x.tex`, 'full')).toMatchObject({ kind: 'file', size: 4 });
      expect(reads.filter((r) => r.endsWith('x.tex')).length).toBe(1);
    } finally {
      NodeDisk.prototype.read = real;
    }
  });

  it('a missing name in an existing folder is journalled, watched, and found when it comes; a probed file that changes is not a change', () => {
    const proj = path.join(scratch, 'paper2');
    const pk = path.join(scratch, 'data', 'fonts', 'pk');
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(pk, { recursive: true });
    fs.writeFileSync(path.join(proj, 'main.tex'), 'main\n');
    fs.writeFileSync(path.join(pk, 'there.pk'), 'one');
    const outside = new OutsideAccess(proj, 'any');
    const vfs = new Vfs({ project: outside.project(new NodeDisk(proj)), jobname: 'main', outside });
    const request = `${pk}/.request-600-ljfour`;
    const before = vfs.journal.length;
    expect(vfs.stat(request, 'probe')).toBeNull();
    expect(vfs.journal.entries.slice(before)).toEqual([expect.objectContaining({ kind: 'probe', path: request, answer: 'absent' })]);
    expect(vfs.stat(`${pk}/there.pk`, 'probe')).toMatchObject({ kind: 'file', size: 3 });
    expect(vfs.watched().map((w) => w.path)).toEqual(expect.arrayContaining([request, `${pk}/there.pk`]));
    fs.writeFileSync(request, '');
    fs.writeFileSync(path.join(pk, 'there.pk'), 'three');
    // the request coming is a change (its kind); the probed file's new content is not (a probe
    // records only its kind), and its size is the disk's again
    expect(vfs.outsideDiffers([request, `${pk}/there.pk`])).toEqual([request]);
    expect(vfs.outsideChanged([request])?.journalIndex).toBe(before);
    expect(vfs.stat(`${pk}/there.pk`, 'probe')).toMatchObject({ kind: 'file', size: 5 });
  });
});
