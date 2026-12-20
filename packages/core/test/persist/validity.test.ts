// What a saved session is checked against when it is read back (docs/06 §7): the world as the saved
// run read it (vfs.ts `persistWorld`), taken by a new VFS (`adoptWorld`), compared with the disk
// now (`adoptedPaths`, `outsideDiffers`) and the day (`setClock`): each dependency changed in turn
// invalidates from the first entry that read it, and only then; unchanged, nothing is invalid. The
// key (key.ts) changes with each of its parts. On a scratch folder, without the engine.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { NodeDisk } from '../../src/vfs/disk.ts';
import { OutsideAccess } from '../../src/vfs/outside.ts';
import { Vfs } from '../../src/vfs/vfs.ts';
import { canonical, savedKey } from '../../src/persist/key.ts';
import { flags } from '../vfs/support.ts';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tf-validity-')));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
const dec = new TextDecoder();
let n = 0;

function vfsOn(proj: string, clock = 1000): Vfs {
  const outside = new OutsideAccess(proj, 'any');
  return new Vfs({ project: outside.project(new NodeDisk(proj)), jobname: 'main', outside, clock });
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

/** A saved run: main.tex, chapters/one.tex and two.tex read, absent.tex looked for, chapters listed, the clock read; a file outside read. */
function savedRun() {
  const root = path.join(scratch, `w${++n}`);
  const proj = path.join(root, 'proj');
  const shared = path.join(root, 'shared');
  fs.mkdirSync(path.join(proj, 'chapters'), { recursive: true });
  fs.mkdirSync(shared, { recursive: true });
  fs.writeFileSync(path.join(proj, 'main.tex'), 'main\n');
  fs.writeFileSync(path.join(proj, 'chapters', 'one.tex'), 'first\nsecond\n');
  fs.writeFileSync(path.join(proj, 'chapters', 'two.tex'), 'third\nfourth\n');
  fs.writeFileSync(path.join(shared, 'macros.tex'), 'macros\n');
  const vfs = vfsOn(proj);
  const marks: Record<string, number> = {};
  marks.main = vfs.journal.length;
  readAll(vfs, '/p/main.tex');
  marks.one = vfs.journal.length;
  readAll(vfs, '/p/chapters/one.tex');
  marks.list = vfs.journal.length;
  vfs.readdir('/p/chapters');
  marks.absent = vfs.journal.length;
  expect(vfs.open('/p/absent.tex', flags('tex'))).toBeLessThan(0);
  marks.clock = vfs.journal.length;
  vfs.clockRead();
  marks.outside = vfs.journal.length;
  readAll(vfs, path.join(shared, 'macros.tex'));
  marks.two = vfs.journal.length;
  readAll(vfs, '/p/chapters/two.tex');
  const t = vfs.saveTimeline();
  const world = vfs.persistWorld();
  return { proj, shared, vfs, world, journal: t.journal, marks };
}

/** A new VFS that takes the saved world and journal, then is told what differs on disk. */
function readBack(s: ReturnType<typeof savedRun>, clock = 1000) {
  const v = vfsOn(s.proj, clock);
  v.adoptWorld(s.world);
  v.journal.restore(s.journal);
  const changed = v.outsideDiffers(v.adoptedPaths());
  if (changed.length > 0) v.outsideChanged(changed);
  if (clock !== s.world.now) v.setClock(clock);
  return { v, changed, inv: v.invalidation };
}

describe('a saved session checked against the world now', () => {
  it('nothing changed: nothing is invalid, and nothing is read but what the run read', () => {
    const s = savedRun();
    const { changed, inv } = readBack(s);
    expect(changed).toEqual([]);
    expect(inv).toBeNull();
  });

  it('each dependency changed in turn invalidates from its first reading, not before', () => {
    const cases: Array<[string, (s: ReturnType<typeof savedRun>) => void, string]> = [
      ['a file read changed', (s) => fs.writeFileSync(path.join(s.proj, 'chapters', 'one.tex'), 'first\nSECOND\n'), 'one'],
      ['a later file read changed', (s) => fs.writeFileSync(path.join(s.proj, 'chapters', 'two.tex'), 'third\nFOURTH\n'), 'two'],
      ['a file read deleted', (s) => fs.rmSync(path.join(s.proj, 'chapters', 'two.tex')), 'list'],
      ['a file added to a folder listed', (s) => fs.writeFileSync(path.join(s.proj, 'chapters', 'three.tex'), 'x\n'), 'list'],
      ['a file looked for and absent, now there', (s) => fs.writeFileSync(path.join(s.proj, 'absent.tex'), 'here\n'), 'absent'],
      ['a file outside the project changed', (s) => fs.writeFileSync(path.join(s.shared, 'macros.tex'), 'other macros\n'), 'outside'],
    ];
    for (const [what, change, from] of cases) {
      const s = savedRun();
      change(s);
      const { changed, inv } = readBack(s);
      expect(changed.length, what).toBeGreaterThan(0);
      expect(inv, what).not.toBeNull();
      expect(inv!.journalIndex, what).toBeGreaterThanOrEqual(s.marks[from]!);
      const next = Object.values(s.marks).filter((m) => m > s.marks[from]!).sort((a, b) => a - b)[0] ?? Infinity;
      expect(inv!.journalIndex, what).toBeLessThan(next);
    }
  });

  it('the same bytes written again, or a file the run never read: no change', () => {
    const s = savedRun();
    fs.writeFileSync(path.join(s.proj, 'chapters', 'one.tex'), 'first\nsecond\n');
    fs.writeFileSync(path.join(s.proj, 'unread.tex'), 'never read\n');
    expect(readBack(s).inv).toBeNull();
  });

  it('another day: invalid from the first reading of the clock', () => {
    const s = savedRun();
    const { inv } = readBack(s, 1000 + 86400);
    expect(inv?.journalIndex).toBe(s.marks.clock);
    expect(inv?.cause).toBe('clock');
  });

  it('the editor buffers of the saved session are compared with the disk as the files it read', () => {
    const s = savedRun();
    // a buffer that differs from the disk at the save
    const v = vfsOn(s.proj);
    v.apply([{ file: 'main.tex', version: 1, text: new TextEncoder().encode('main edited\n') }]);
    readAll(v, '/p/main.tex');
    const world = v.persistWorld();
    const t = v.saveTimeline();
    const r = readBack({ ...s, world, journal: t.journal });
    expect(r.changed).toEqual(['/p/main.tex']);
    // the open is answered as before; the first line is not
    expect(r.inv?.journalIndex).toBe(1);
  });

  it('a used VFS cannot take a saved world', () => {
    const s = savedRun();
    expect(() => s.vfs.adoptWorld(s.world)).toThrow(/used/);
  });
});

describe('the key', () => {
  it('changes with each of its parts, and not with their order', () => {
    const parts = { engine: 'pdflatex', build: 'b1', format: 'f1', trees: ['t1'], root: '/r', main: 'main.tex', settings: { shellEscape: 'off', bibliography: 'auto', outside: 'any' }, systemFonts: null };
    const k = savedKey(parts);
    expect(savedKey({ ...parts })).toBe(k);
    expect(savedKey(Object.fromEntries(Object.entries(parts).reverse()))).toBe(k);
    for (const [name, value] of Object.entries({ engine: 'lualatex', build: 'b2', format: 'f2', trees: ['t2'], root: '/s', main: 'other.tex', systemFonts: 'fonts', settings: { shellEscape: 'restricted', bibliography: 'auto', outside: 'any' } })) {
      expect(savedKey({ ...parts, [name]: value }), name).not.toBe(k);
    }
    expect(savedKey({ ...parts, settings: { ...parts.settings, indexStyle: 'x.ist' } })).not.toBe(k);
    expect(canonical({ b: 1, a: [1, { d: 2, c: undefined }] })).toBe('{"a":[1,{"d":2}],"b":1}');
  });
});
