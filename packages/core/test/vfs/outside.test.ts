/**
 * Files outside the project in the VFS (vfs/outside.ts, docs/03 "Files outside the project"): the
 * mount 'o' for host paths, a climbing relative name resolved from the project folder, journalled
 * reads, never a write; confined mode with its diagnostics; a change on disk as an edit; the
 * engine's mounts and working directory. On a scratch folder, without the engine.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Errno } from '@texforge/protocol';
import { NodeDisk } from '../../src/vfs/disk.ts';
import { CachedTree } from '../../src/vfs/layers.ts';
import { OutsideAccess, realNearest, within } from '../../src/vfs/outside.ts';
import type { OutsideSetting } from '../../src/vfs/outside.ts';
import { classify, normalize } from '../../src/vfs/paths.ts';
import { Vfs } from '../../src/vfs/vfs.ts';
import { SyncSplitter } from '../../src/sync/index.ts';
import { directoriesOf, OutsideWatcher } from '../../src/session/outside-watch.ts';
import { flags } from './support.ts';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-vfs-outside-')));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const dec = new TextDecoder();
let n = 0;

/** base/paper (the project, with main.tex and a link `shared` → base/lib), base/lib, base/refs, base/secret. */
function world() {
  const base = path.join(scratch, `w${++n}`);
  const proj = path.join(base, 'paper');
  for (const d of ['paper', 'lib', 'refs', 'secret']) fs.mkdirSync(path.join(base, d), { recursive: true });
  fs.writeFileSync(path.join(proj, 'main.tex'), 'main\n');
  fs.writeFileSync(path.join(base, 'lib', 'macros.tex'), 'macros\n');
  fs.writeFileSync(path.join(base, 'refs', 'all.bib'), 'line one\nline two\n');
  fs.writeFileSync(path.join(base, 'secret', 'key.tex'), 'secret\n');
  fs.symlinkSync(path.join(base, 'secret'), path.join(base, 'lib', 'escape'));
  fs.symlinkSync(path.join(base, 'lib'), path.join(proj, 'shared'));
  return { base, proj };
}

function vfsOf(proj: string, setting: OutsideSetting) {
  const outside = new OutsideAccess(proj, setting);
  const misses: string[] = [];
  const vfs = new Vfs({ project: outside.project(new NodeDisk(proj)), jobname: 'main', outside, onOutsideMiss: (p) => misses.push(p) });
  return { vfs, outside, misses };
}

function readAll(vfs: Vfs, p: string): string | number {
  const h = vfs.open(p, flags('tex'));
  if (h < 0) return h;
  const buf = new Uint8Array(100);
  let out = '';
  for (;;) {
    const k = vfs.readLine(h, buf);
    if (k < 0) break;
    out += dec.decode(buf.subarray(0, k)) + '\n';
  }
  vfs.close(h);
  return out;
}

describe('paths', () => {
  it("a host path is mount 'o'; '..' out of /p continues from the project folder's parent", () => {
    expect(classify('/Users/me/refs.bib')).toEqual({ m: 'o', rel: 'Users/me/refs.bib' });
    expect(classify('/p/x')).toEqual({ m: 'p', rel: 'x' });
    expect(normalize('../shared/x.tex')).toBe('/shared/x.tex'); // without a root, as before
    const root = ['Users', 'me', 'paper'];
    expect(normalize('../shared/x.tex', root)).toBe('/Users/me/shared/x.tex');
    expect(normalize('/p/sub/../../refs', root)).toBe('/Users/me/refs');
    expect(normalize('/p/sub/../main.tex', root)).toBe('/p/main.tex');
    expect(within('/a/b', '/a')).toBe(true);
    expect(within('/ab', '/a')).toBe(false);
    expect(realNearest(path.join(scratch, 'no', 'such'))).toBe(path.join(scratch, 'no', 'such'));
  });
});

describe("outside: 'any'", () => {
  it('reads by host path and by a climbing name, journalled as out:…; the project by its host path is /p', () => {
    const { base, proj } = world();
    const { vfs, misses } = vfsOf(proj, 'any');
    const bib = path.join(base, 'refs', 'all.bib');
    expect(readAll(vfs, bib)).toBe('line one\nline two\n');
    expect(readAll(vfs, '../refs/all.bib')).toBe('line one\nline two\n');
    expect(vfs.journal.entries.some((e) => e.kind === 'open' && e.answer.layer === 'out' && e.answer.key === `out:${bib}`)).toBe(true);
    // The project folder by its host path is the project, with the editor's text.
    vfs.apply([{ file: 'main.tex', version: 1, text: new TextEncoder().encode('edited\n') }]);
    expect(readAll(vfs, path.join(proj, 'main.tex'))).toBe('edited\n');
    // Links are followed, inside and out.
    expect(readAll(vfs, '/p/shared/macros.tex')).toBe('macros\n');
    expect(readAll(vfs, '/p/shared/escape/key.tex')).toBe('secret\n');
    expect(misses).toEqual([]);
    // What is watched: the outside file, and project files read through a link out.
    const w = new Map(vfs.watched().map((x) => [x.path, x.host]));
    expect(w.get(bib)).toBe(bib);
    expect(w.get('/p/shared/macros.tex')).toBe(path.join(proj, 'shared', 'macros.tex'));
    expect(w.has('/p/main.tex')).toBe(false);
  });

  it('nothing outside the project is written: open for writing, mkdir, unlink, rename are refused', () => {
    const { base, proj } = world();
    const { vfs } = vfsOf(proj, 'any');
    const bib = path.join(base, 'refs', 'all.bib');
    expect(vfs.open(bib, flags('w'))).toBe(-Errno.EROFS);
    expect(vfs.open(path.join(base, 'refs', 'new.tex'), flags('w'))).toBe(-Errno.EROFS);
    expect(vfs.mkdir(path.join(base, 'refs', 'd'))).toBe(-Errno.EROFS);
    expect(vfs.unlink(bib)).toBe(-Errno.EROFS);
    expect(vfs.rename('/p/main.tex', bib)).toBe(-Errno.EPERM);
    expect(fs.readdirSync(path.join(base, 'refs'))).toEqual(['all.bib']);
  });

  it('a change on disk: found by outsideDiffers, invalid from the first read it changes (an edit)', () => {
    const { base, proj } = world();
    const { vfs } = vfsOf(proj, 'any');
    const bib = path.join(base, 'refs', 'all.bib');
    vfs.stat('/p/main.tex', 'probe');
    const before = vfs.journal.length;
    expect(readAll(vfs, bib)).toBe('line one\nline two\n');
    const edits = vfs.editCount;
    // The same bytes written again: no change.
    fs.writeFileSync(bib, 'line one\nline two\n');
    expect(vfs.outsideDiffers([bib])).toEqual([]);
    // A change to the second line: invalid from that line's read, not before.
    fs.writeFileSync(bib, 'line one\nline 2\n');
    expect(vfs.outsideDiffers([bib, '/p/main.tex'])).toEqual([bib]);
    const inv = vfs.outsideChanged([bib]);
    expect(inv).not.toBeNull();
    expect(inv!.journalIndex).toBeGreaterThan(before + 1);
    expect(vfs.editCount).toBe(edits + 1);
    expect(vfs.outsideEpoch).toBe(1);
    expect(vfs.outsideDiffers([bib])).toEqual([]);
    vfs.rollback(vfs.initial);
    expect(readAll(vfs, bib)).toBe('line one\nline 2\n');
    // Removed: a change; the next open finds nothing.
    fs.rmSync(bib);
    expect(vfs.outsideDiffers([bib])).toEqual([bib]);
    expect(vfs.outsideChanged([bib])).not.toBeNull();
    vfs.rollback(vfs.initial);
    expect(vfs.open(bib, flags('r'))).toBe(-Errno.ENOENT);
  });

  it('a link given a new target is a change of the files read through it', () => {
    const { base, proj } = world();
    const { vfs } = vfsOf(proj, 'any');
    expect(readAll(vfs, '/p/shared/macros.tex')).toBe('macros\n');
    fs.mkdirSync(path.join(base, 'lib2'));
    fs.writeFileSync(path.join(base, 'lib2', 'macros.tex'), 'other\n');
    fs.unlinkSync(path.join(proj, 'shared'));
    fs.symlinkSync(path.join(base, 'lib2'), path.join(proj, 'shared'));
    expect(vfs.outsideDiffers(['/p/shared/macros.tex'])).toEqual(['/p/shared/macros.tex']);
    expect(vfs.outsideChanged(['/p/shared/macros.tex'])).not.toBeNull();
    vfs.rollback(vfs.initial);
    expect(readAll(vfs, '/p/shared/macros.tex')).toBe('other\n');
  });

  it("the engine's layout: the working directory is the project folder, every host path reaches the VFS", () => {
    const { base, proj } = world();
    const { mounts, cwd } = new OutsideAccess(proj, 'any').engineLayout();
    expect(cwd).toBe(proj);
    expect(mounts.slice(0, 4)).toEqual(['/p', '/t', '/v', '/tmp']);
    expect(mounts).toContain(proj);
    expect(mounts).toContain(path.join(base, 'refs'));
    expect(mounts).not.toContain(base); // on the way down: not mounted, its other entries are
    expect(mounts.some((m) => m === '/dev' || m === '/bin' || m === '/proc')).toBe(false);
  });
});

describe('outside: a list (confined)', () => {
  it('a file outside is not found and reported by real path; a folder there is empty; a grant allows it', () => {
    const { base, proj } = world();
    const bib = path.join(base, 'refs', 'all.bib');
    const c = vfsOf(proj, []);
    expect(c.vfs.open(bib, flags('r'))).toBe(-Errno.ENOENT);
    expect(c.vfs.open('../refs/all.bib', flags('r'))).toBe(-Errno.ENOENT);
    expect(c.vfs.stat(path.join(base, 'refs'), 'probe')?.kind).toBe('dir');
    expect(c.vfs.readdir(path.join(base, 'refs'))).toEqual([]);
    // A missing file is not reported: allowing it would change nothing.
    expect(c.vfs.open(path.join(base, 'refs', 'none.bib'), flags('r'))).toBe(-Errno.ENOENT);
    expect([...new Set(c.misses)]).toEqual([bib]);
    // Through the link out of the project: not followed, reported by real path.
    expect(c.vfs.open('/p/shared/macros.tex', flags('r'))).toBe(-Errno.ENOENT);
    expect(c.misses.at(-1)).toBe(path.join(base, 'lib', 'macros.tex'));
    expect(c.vfs.stat('/p/shared', 'probe')?.kind).toBe('dir');
    expect(c.vfs.readdir('/p/shared')).toEqual([]);
    // The project's own files are read as ever.
    expect(readAll(c.vfs, '/p/main.tex')).toBe('main\n');

    for (const grant of [bib, path.join(base, 'refs')]) {
      const g = vfsOf(proj, [grant]);
      expect(readAll(g.vfs, bib)).toBe('line one\nline two\n');
      expect(g.misses).toEqual([]);
    }
    // A link inside an allowed folder that leads out of it is not allowed.
    const g = vfsOf(proj, [path.join(base, 'lib')]);
    expect(readAll(g.vfs, '/p/shared/macros.tex')).toBe('macros\n');
    expect(g.vfs.open('/p/shared/escape/key.tex', flags('r'))).toBe(-Errno.ENOENT);
    expect(g.misses).toEqual([path.join(base, 'secret', 'key.tex')]);
  });

  it('a file appearing where one may not be read is a change (the report depends on it)', () => {
    const { base, proj } = world();
    const c = vfsOf(proj, []);
    const later = path.join(base, 'refs', 'later.bib');
    const before = c.vfs.journal.length;
    expect(c.vfs.open(later, flags('r'))).toBe(-Errno.ENOENT);
    expect(c.misses).toEqual([]);
    fs.writeFileSync(later, 'x\n');
    expect(c.vfs.watched().map((w) => w.path)).toContain(later);
    expect(c.vfs.outsideDiffers([later])).toEqual([later]);
    const inv = c.vfs.outsideChanged([later]);
    expect(inv?.journalIndex).toBe(before);
    c.vfs.rollback(c.vfs.initial);
    expect(c.vfs.open(later, flags('r'))).toBe(-Errno.ENOENT);
    expect(c.misses).toEqual([later]);
  });
});

describe('CachedTree.asRead', () => {
  it('answers as the tree has read the disk, and reads the disk where it has not, keeping nothing', () => {
    const dir = path.join(scratch, `asread${++n}`);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'a'), 'old');
    const t = new CachedTree(new NodeDisk(dir));
    expect(dec.decode(t.file('a')!.bytes)).toBe('old');
    fs.writeFileSync(path.join(dir, 'a'), 'new!');
    fs.writeFileSync(path.join(dir, 'b'), 'b');
    const v = t.asRead();
    expect(dec.decode(v.read('a')!)).toBe('old');
    expect(v.stat('a')).toMatchObject({ kind: 'file', size: 3 });
    expect(dec.decode(v.read('b')!)).toBe('b');
    expect(t.asRead().read('b')).not.toBeNull();
    t.forget('a');
    expect(dec.decode(t.asRead().read('a')!)).toBe('new!');
  });
});

describe('SyncTeX with the engine in the project folder at its host path', () => {
  it("names under the project folder are /p's", () => {
    const head = 'SyncTeX Version:1\nInput:1:/Users/me/paper/./doc.tex\nInput:2:/Users/me/refs/x.tex\nOutput:pdf\nMagnification:1000\nUnit:1\nX Offset:0\nY Offset:0\nContent:\n';
    const sheet = '!100\n{1\n[1,9:0,0:6000000,6000000,0\n(1,5:100000,500000:3000000,50000,10000\nx1,5:200000,500000\nx2,6:400000,500000\n)\n]\n!50\n}1\n';
    const s = new SyncSplitter({ read: () => new TextEncoder().encode(head + sheet), root: '/Users/me/paper' });
    expect(s.page(0).files).toEqual(['/p/doc.tex', '/Users/me/refs/x.tex']);
  });
});

describe('OutsideWatcher', () => {
  it('the directories to watch: its own, its real one, and those holding links on the way', () => {
    const { base, proj } = world();
    const ds = directoriesOf(path.join(proj, 'shared', 'macros.tex'));
    expect(ds).toContain(path.join(proj, 'shared'));
    expect(ds).toContain(path.join(base, 'lib'));
    expect(ds).toContain(proj);
  });

  it('reports a save by rename, a removal and a return, and nothing after dispose', { timeout: 20_000 }, async () => {
    const { base } = world();
    const f = path.join(base, 'refs', 'all.bib');
    const got: string[][] = [];
    const w = new OutsideWatcher((p) => got.push(p), { gatherMs: 20, pollMs: 100 });
    w.add([{ path: f, host: f }]);
    const next = async () => {
      const k = got.length;
      const t0 = Date.now();
      while (got.length === k) {
        if (Date.now() - t0 > 5000) throw new Error('no report');
        await new Promise((r) => setTimeout(r, 10));
      }
      await new Promise((r) => setTimeout(r, 150));
      return got.at(-1);
    };
    fs.writeFileSync(`${f}.tmp`, 'saved');
    fs.renameSync(`${f}.tmp`, f);
    expect(await next()).toEqual([f]);
    fs.rmSync(f);
    expect(await next()).toEqual([f]);
    fs.writeFileSync(f, 'back');
    expect(await next()).toEqual([f]);
    w.dispose();
    const k = got.length;
    fs.writeFileSync(f, 'after');
    await new Promise((r) => setTimeout(r, 400));
    expect(got.length).toBe(k);
  });
});
