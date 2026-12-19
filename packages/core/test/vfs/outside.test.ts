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
import { MemoryDisk, NodeDisk } from '../../src/vfs/disk.ts';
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

function vfsOf(proj: string, setting: OutsideSetting, texLive: string[] = []) {
  const outside = new OutsideAccess(proj, setting, undefined, undefined, texLive);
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
    const { mounts, cwd, way } = new OutsideAccess(proj, 'any').engineLayout();
    expect(cwd).toBe(proj);
    expect(mounts.slice(0, 4)).toEqual(['/p', '/t', '/v', '/tmp']);
    // One mount for each top-level entry. The way down from there is a list of folders TFFS takes
    // for directories; nothing beside it is mounted (a file there would be mounted as a directory).
    expect(mounts.every((m) => m.split('/').length === 2)).toBe(true);
    expect(way[0]).toBe('/' + proj.split('/')[1]);
    expect(mounts).toContain(way[0]);
    expect(way).toContain(base);
    expect(way.at(-1)).toBe(proj);
    expect(way.every((w, i) => i === 0 || path.dirname(w) === way[i - 1])).toBe(true);
    expect(mounts.some((m) => m === '/dev' || m === '/bin' || m === '/proc')).toBe(false);
  });

  it('Windows: the engine stays in /p, and nothing of the host is mounted (a host path is not a POSIX one)', () => {
    const { proj } = world();
    expect(new OutsideAccess(proj, 'any').engineLayout('win32')).toEqual({ mounts: ['/p', '/t', '/v', '/tmp'], cwd: '/p', way: [] });
    // Linux is as macOS: the host's top level, the project's own path.
    expect(new OutsideAccess(proj, 'any').engineLayout('linux').cwd).toBe(proj);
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

  it("TeX Live's font caches are read whatever the setting, and never reported", () => {
    const { base, proj } = world();
    const bib = path.join(base, 'refs', 'all.bib');
    const c = vfsOf(proj, [], [path.join(base, 'refs')]);
    expect(readAll(c.vfs, bib)).toBe('line one\nline two\n');
    expect(c.vfs.readdir(path.join(base, 'refs'))).toEqual(['all.bib']);
    expect(c.vfs.open(path.join(base, 'secret', 'key.tex'), flags('r'))).toBe(-Errno.ENOENT);
    expect(c.misses).toEqual([path.join(base, 'secret', 'key.tex')]);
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

/** A normal user is refused a file with no permissions; root is not. */
const asRoot = process.getuid?.() === 0;

describe('a file that is there and cannot be read', () => {
  it.skipIf(asRoot)('the engine is given it as empty and the owner told, once per handle; it is watched; made readable, the runs from its first opening are invalid', () => {
    const { proj } = world();
    const f = path.join(proj, 'secret.tex');
    fs.writeFileSync(f, 'secret\n');
    fs.chmodSync(f, 0o000);
    const outside = new OutsideAccess(proj, 'any');
    const told: Array<[string, string]> = [];
    const vfs = new Vfs({ project: outside.project(new NodeDisk(proj)), jobname: 'main', outside, onUnreadable: (p, code) => told.push([p, code]) });
    expect(readAll(vfs, '/p/main.tex')).toBe('main\n');
    const before = vfs.journal.length;
    expect(readAll(vfs, '/p/secret.tex')).toBe('');
    expect(told).toEqual([['/p/secret.tex', 'EACCES']]);
    expect(vfs.watched()).toContainEqual({ path: '/p/secret.tex', host: f });
    // A tool is told why too (rerun.ts words it).
    expect(vfs.view().read('/p/secret.tex')).toBeNull();
    expect(vfs.view().failure?.('/p/secret.tex')).toBe('EACCES');
    expect(vfs.view().failure?.('/p/main.tex')).toBeNull();
    // Still unreadable: nothing changed.
    expect(vfs.outsideDiffers(['/p/secret.tex'])).toEqual([]);
    fs.chmodSync(f, 0o644);
    expect(vfs.outsideDiffers(['/p/secret.tex', '/p/main.tex'])).toEqual(['/p/secret.tex']);
    expect(vfs.outsideChanged(['/p/secret.tex'])?.journalIndex).toBe(before);
    vfs.rollback(vfs.initial);
    expect(readAll(vfs, '/p/secret.tex')).toBe('secret\n');
    expect(told).toHaveLength(1);
    expect(vfs.view().failure?.('/p/secret.tex')).toBeNull();
  });

  it.skipIf(asRoot)('an empty file made readable is a change too: the run was told it could not be read', () => {
    const { proj } = world();
    const f = path.join(proj, 'empty.tex');
    fs.writeFileSync(f, '');
    fs.chmodSync(f, 0o000);
    const outside = new OutsideAccess(proj, 'any');
    const vfs = new Vfs({ project: outside.project(new NodeDisk(proj)), jobname: 'main', outside, onUnreadable: () => {} });
    const before = vfs.journal.length;
    expect(readAll(vfs, '/p/empty.tex')).toBe('');
    fs.chmodSync(f, 0o644);
    expect(vfs.outsideDiffers(['/p/empty.tex'])).toEqual(['/p/empty.tex']);
    expect(vfs.outsideChanged(['/p/empty.tex'])?.journalIndex).toBe(before);
  });

  it("a TeX tree's file: told the same, not watched (a tree is read again by the next session)", () => {
    const tree = new MemoryDisk({ 'tex/latex/x/x.sty': 'x' });
    tree.unreadable.set('tex/latex/x/x.sty', 'EPERM');
    const told: Array<[string, string]> = [];
    const vfs = new Vfs({ project: new MemoryDisk({ 'main.tex': 'main\n' }), trees: [tree], jobname: 'main', onUnreadable: (p, code) => told.push([p, code]) });
    expect(readAll(vfs, '/t/0/tex/latex/x/x.sty')).toBe('');
    expect(readAll(vfs, '/t/0/tex/latex/x/x.sty')).toBe('');
    expect(told).toEqual([['/t/0/tex/latex/x/x.sty', 'EPERM'], ['/t/0/tex/latex/x/x.sty', 'EPERM']]);
    expect(vfs.watched()).toEqual([]);
  });

  it.skipIf(asRoot)('confined: a file outside that may not be read is not read at all, and reported as outside, never as unreadable', () => {
    const { base, proj } = world();
    const key = path.join(base, 'secret', 'key.tex');
    fs.chmodSync(key, 0o000);
    const outside = new OutsideAccess(proj, []);
    const misses: string[] = [];
    const told: string[] = [];
    const vfs = new Vfs({ project: outside.project(new NodeDisk(proj)), jobname: 'main', outside, onOutsideMiss: (p) => misses.push(p), onUnreadable: (p) => told.push(p) });
    expect(readAll(vfs, key)).toBe(-Errno.ENOENT);
    expect(misses).toEqual([realNearest(key)]);
    expect(told).toEqual([]);
    fs.chmodSync(key, 0o644);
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
    // A typeset line of a paragraph ended on line 7, with text of both files.
    const sheet = '!100\n{1\n[1,9:0,0:6000000,6000000,0\n(1,7:100000,500000:3000000,50000,10000\nx1,5:200000,500000\nx2,6:400000,500000\n)\n]\n!50\n}1\n';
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
