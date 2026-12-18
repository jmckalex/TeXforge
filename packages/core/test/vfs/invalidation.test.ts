/**
 * docs/05 §4–5: invalidation of entries answered by path (open, probe, list, stat), of tree,
 * clock, lookup and tool entries, and of reads of generated files when a generation is promoted;
 * the hidden-file rule of §1. Examples, then a brute-force property over random worlds.
 */
import { isDeepStrictEqual } from 'node:util';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Generation } from '../../src/generation/generation.ts';
import { MemoryDisk } from '../../src/vfs/disk.ts';
import { digitsOf, Vfs } from '../../src/vfs/vfs.ts';
import type { Op } from './support.ts';
import { enc, flags, fromBin, Replayer, RUNS } from './support.ts';

const TEX = flags('tex');

function mk(files: Record<string, string> = {}, opts: { gen?: Record<string, string>; trees?: MemoryDisk[]; clock?: number } = {}): Vfs {
  return new Vfs({
    project: new MemoryDisk(files),
    jobname: 'doc',
    generation: Generation.from(Object.entries(opts.gen ?? {}).map(([p, t]) => [p, enc(t)])),
    trees: opts.trees,
    clock: opts.clock ?? 100,
  });
}

const text = (s: string) => ({ text: enc(s) });

describe('entries answered by path (docs/05 §4)', () => {
  it('open: a failed open is invalidated when the file appears; a successful one when it goes', () => {
    const v = mk({ 'a.tex': 'a\n' });
    expect(v.open('/p/c.tex', TEX)).toBe(-44);
    const h = v.open('/p/a.tex', TEX);
    expect(h).toBeGreaterThan(0);
    expect(v.apply([{ file: 'c.tex', version: 1, ...text('c\n') }])?.journalIndex).toBe(0);
    const w = mk({ 'a.tex': 'a\n' });
    w.open('/p/a.tex', TEX);
    expect(w.apply([{ file: 'a.tex', version: 1, deleted: true }])?.journalIndex).toBe(0);
  });

  it('open: a project file shadowed by the generation resolves elsewhere', () => {
    const v = mk({ 'notes.dat': 'project\n' });
    v.open('/p/notes.dat', TEX);
    // The run (or a tool) produced notes.dat: from now on it is generated.
    const inv = v.promote(v.generation.withChanges([['/p/notes.dat', enc('generated\n')]]));
    expect(inv?.journalIndex).toBe(0);
  });

  it('probe: only existence and kind; a directory appearing is a change', () => {
    const v = mk({ 'a.tex': 'a\n' });
    v.stat('/p/a.tex', 'probe');
    v.stat('/p/chap', 'probe');
    expect(v.apply([{ file: 'a.tex', version: 1, ...text('longer text\n') }])).toBeNull();
    expect(v.apply([{ file: 'chap/one.tex', version: 1, ...text('x') }])?.journalIndex).toBe(1);
  });

  it('stat full: level 0 is invalidated by a change of size, not by an edit of the same size', () => {
    const v = mk({ 'ch3.tex': 'abc\n' });
    expect(v.stat('/p/ch3.tex', 'full')).toEqual({ kind: 'file', size: 4, mtime: 100 });
    expect(v.apply([{ file: 'ch3.tex', version: 1, edits: [{ from: 0, to: 1, insert: enc('X') }] }])).toBeNull();
    expect(v.apply([{ file: 'ch3.tex', version: 2, edits: [{ from: 0, to: 0, insert: enc('Y') }] }])?.journalIndex).toBe(0);
  });

  it('stat full: a project file’s mtime is the world clock, so a clock change is a change', () => {
    const v = mk({ 'a.tex': 'a' });
    v.stat('/p/a.tex', 'probe');
    v.stat('/p/a.tex', 'full');
    expect(v.setClock(100)).toBeNull();
    expect(v.setClock(200)?.journalIndex).toBe(1);
  });

  it('stat digits: level 1 is invalidated when the size gains or loses a digit, or the file goes; not by the clock', () => {
    const v = mk({ 'ch3.tex': 'abcdefgh\n' });
    expect(v.stat('/p/ch3.tex', 'digits')).toEqual({ kind: 'file', size: 9, mtime: 100 });
    expect(v.apply([{ file: 'ch3.tex', version: 1, edits: [{ from: 0, to: 4, insert: enc('X') }] }])).toBeNull();
    expect(v.setClock(200)).toBeNull();
    expect(v.apply([{ file: 'ch3.tex', version: 2, edits: [{ from: 0, to: 0, insert: enc('0123456') }] }])?.journalIndex).toBe(0);
    const w = mk({ 'ch3.tex': 'abc\n' });
    w.stat('/p/ch3.tex', 'digits');
    expect(w.apply([{ file: 'ch3.tex', version: 1, deleted: true }])?.journalIndex).toBe(0);
  });

  it('stat digits: not a file, or ten digits, is a full stat', () => {
    const v = mk({ 'sub/a.tex': 'a' });
    v.stat('/p/sub', 'digits');
    expect(v.journal.entries[0]).toMatchObject({ kind: 'stat', path: '/p/sub' });
    v.stat('/p/sub/a.tex', 'digits');
    expect(v.journal.entries[1]).toMatchObject({ kind: 'probe', path: '/p/sub/a.tex', answer: 'file', digits: 1 });
    expect(digitsOf({ kind: 'file', size: 999_999_999, mtime: 0 })).toBe(9);
    expect(digitsOf({ kind: 'file', size: 1_000_000_000, mtime: 0 })).toBeNull();
  });

  it('list: a name appearing or disappearing; not a content change', () => {
    const v = mk({ 'a.tex': 'a', 'sub/b.tex': 'b' });
    expect(v.readdir('/p')).toEqual(['a.tex', 'sub']);
    expect(v.readdir('/p/sub')).toEqual(['b.tex']);
    expect(v.apply([{ file: 'sub/b.tex', version: 1, ...text('bb') }])).toBeNull();
    expect(v.apply([{ file: 'sub/c.tex', version: 1, ...text('c') }])?.journalIndex).toBe(1);
    expect(v.apply([{ file: 'z.tex', version: 1, ...text('z') }])?.journalIndex).toBe(0);
  });

  it('list: a generated file in a project directory is listed only from the generation', () => {
    const v = mk({ 'main.tex': 'm', 'doc.aux': 'stale' }, { gen: { '/p/doc.toc': 'toc' } });
    expect(v.readdir('/p')).toEqual(['doc.toc', 'main.tex']);
  });

  it('a handle’s size depends on its file’s length only', () => {
    const v = mk({ 'img.png': 'PNGDATA' });
    const h = v.open('/p/img.png', flags('r'));
    expect(v.size(h)).toBe(7);
    expect(v.apply([{ file: 'img.png', version: 1, ...text('pngdata') }])).toBeNull();
    expect(v.apply([{ file: 'img.png', version: 2, ...text('png') }])?.journalIndex).toBe(1);
  });

  it('a whole read is invalidated by any change', () => {
    const v = mk({ 'img.png': 'PNGDATA' });
    const h = v.open('/p/img.png', flags('r'));
    v.read(h, new Uint8Array(2), 0);
    expect(v.apply([{ file: 'img.png', version: 1, edits: [{ from: 6, to: 7, insert: enc('B') }] }])?.journalIndex).toBe(1);
  });

  it('versions must increase per file', () => {
    const v = mk({ 'a.tex': 'a' });
    v.apply([{ file: 'a.tex', version: 3, ...text('b') }]);
    expect(() => v.apply([{ file: 'a.tex', version: 3, ...text('c') }])).toThrow(/not newer/);
    expect(v.versionOf('a.tex')).toBe(3);
  });
});

describe('hidden files (docs/05 §1)', () => {
  it('a generated path is never read from the project folder', () => {
    const v = mk({ 'doc.aux': '\\newlabel{x}{99}', 'doc.log': 'old log', 'ch1.aux': 'x', 'main.tex': 'm' });
    expect(v.open('/p/doc.aux', TEX)).toBe(-44);
    expect(v.open('/p/ch1.aux', TEX)).toBe(-44);
    expect(v.stat('/p/doc.log', 'probe')).toBeNull();
    expect(v.open('/p/main.tex', TEX)).toBeGreaterThan(0);
    // An edit to the hidden file changes nothing the engine saw.
    expect(v.apply([{ file: 'doc.aux', version: 1, ...text('changed') }])).toBeNull();
  });

  it('<jobname>.bbl is a project file until a generation holds one', () => {
    const v = mk({ 'doc.bbl': 'committed bbl\n' });
    const h = v.open('/p/doc.bbl', TEX);
    expect(v.handles().find((x) => x.handle === h)?.binding).toBe('proj');
    // A bibliography tool produced one: it is generated from now on, and the read is invalid.
    const inv = v.promote(v.generation.withChanges([['/p/doc.bbl', enc('tool bbl\n')]]));
    expect(inv?.journalIndex).toBe(0);
    v.rollback(v.initial);
    const h2 = v.open('/p/doc.bbl', TEX);
    expect(v.handles().find((x) => x.handle === h2)?.binding).toBe('gen');
  });

  it('<jobname>.ind and .gls, like .bbl, are project files until a generation holds one', () => {
    const v = mk({ 'doc.ind': 'shipped index\n', 'doc.gls': 'shipped glossary\n', 'doc.idx': 'old entries\n', 'doc.glo': 'old\n' });
    for (const p of ['/p/doc.ind', '/p/doc.gls']) {
      const h = v.open(p, TEX);
      expect(v.handles().find((x) => x.handle === h)?.binding, p).toBe('proj');
    }
    // What LaTeX writes for makeindex stays hidden.
    expect(v.open('/p/doc.idx', TEX)).toBe(-44);
    expect(v.open('/p/doc.glo', TEX)).toBe(-44);
    // makeindex produced an index: generated from now on, and the read is invalid.
    const inv = v.promote(v.generation.withChanges([['/p/doc.ind', enc('tool index\n')]]));
    expect(inv?.journalIndex).toBe(0);
    v.rollback(v.initial);
    const h2 = v.open('/p/doc.ind', TEX);
    expect(v.handles().find((x) => x.handle === h2)?.binding).toBe('gen');
  });

  it('a path a generation once held stays generated after a later one drops it', () => {
    const v = mk({ 'x.dat': 'project' }, { gen: { '/p/x.dat': 'gen' } });
    v.promote(v.generation.withChanges([['/p/x.dat', null]]));
    expect(v.open('/p/x.dat', TEX)).toBe(-44);
  });

  it('the generated set is extensible', () => {
    const v = new Vfs({ project: new MemoryDisk({ 'doc.xyz': 'x' }), jobname: 'doc', generatedExtensions: ['xyz'] });
    expect(v.open('/p/doc.xyz', TEX)).toBe(-44);
  });
});

describe('generations (docs/05 §6)', () => {
  it('a replaced generated file is a change at its first differing byte', () => {
    const v = mk({}, { gen: { '/p/doc.aux': '\\relax\n\\newlabel{a}{1}\n\\newlabel{b}{2}\n' } });
    const h = v.open('/p/doc.aux', TEX);
    const buf = new Uint8Array(64);
    while (v.readLine(h, buf) >= 0);
    // Entries: 0 open, 1–3 lines, 4 eof. Change the second label: line 3 is the first read to differ.
    const next = v.generation.withChanges([['/p/doc.aux', enc('\\relax\n\\newlabel{a}{1}\n\\newlabel{b}{3}\n')]]);
    // '\\relax\n' is 7 bytes, '\\newlabel{a}{1}\n' 16, '\\newlabel{b}{' 13: the digit is byte 36.
    expect(v.generationInvalidation(next)).toEqual({ journalIndex: 3, cause: 'read of /p/doc.aux at byte 36', paths: ['/p/doc.aux'] });
    // Unchanged content, or a file nobody read, invalidates nothing.
    expect(v.generationInvalidation(v.generation.withChanges([['/p/doc.aux', v.generation.get('/p/doc.aux')!.bytes.slice()]]))).toBeNull();
    expect(v.generationInvalidation(v.generation.withChanges([['/p/doc.log', enc('log')]]))).toBeNull();
  });

  it('a generated file read as absent is invalidated when the next generation has it', () => {
    const v = mk();
    expect(v.open('/p/doc.toc', TEX)).toBe(-44);
    expect(v.promote(v.generation.withChanges([['/p/doc.toc', enc('toc')]]))?.journalIndex).toBe(0);
  });

  it('the run’s outputs are what the next generation is made of; excluded files are not', () => {
    const v = mk();
    for (const [p, t] of [['/p/doc.aux', 'aux'], ['/p/doc.pdf', '%PDF'], ['/tmp/x', 'scratch'], ['/p/gone.dat', 'g']] as const) {
      const w = v.open(p, flags('w'));
      v.write(w, enc(t), 0);
      v.close(w);
    }
    v.unlink('/p/gone.dat');
    expect(v.overlayOutputs().map(([p, b]) => [p, b && new TextDecoder().decode(b)])).toEqual([
      ['/p/doc.aux', 'aux'],
      ['/p/gone.dat', null],
    ]);
  });
});

describe('trees, lookups, the clock, tools (docs/05 §4–5)', () => {
  it('a tree change invalidates from the first entry that depended on that tree', () => {
    const t0 = new MemoryDisk({ 'tex/latex/base/article.cls': '\\relax\n', 'ls-R': 'x' });
    const t1 = new MemoryDisk({ 'tex/latex/foo/foo.sty': '\\relax\n' });
    const v = mk({ 'main.tex': 'm\n' }, { trees: [t0, t1] });
    v.open('/p/main.tex', TEX);
    const h = v.open('/t/1/tex/latex/foo/foo.sty', TEX);
    v.readLine(h, new Uint8Array(64)); // tree files' lines are not journalled
    v.stat('/t/0/tex/latex/base/article.cls', 'probe');
    expect(v.journal.entries.map((e) => e.kind)).toEqual(['open', 'open', 'probe']);
    expect(v.treeChanged(0, 'same')?.journalIndex).toBe(2);
    v.rollback(v.initial);
    expect(v.treeChanged(1, 'new')).toBeNull();
  });

  it('lookups depend on every tree', () => {
    const v = mk({}, { trees: [new MemoryDisk(), new MemoryDisk()] });
    v.recordLookup('foo.sty', 26, null);
    expect(v.treeChanged(1, 'installed foo')?.journalIndex).toBe(0);
  });

  it('a clock entry is invalidated by a different time, and only reads of it record one', () => {
    const v = mk({}, { clock: 1_700_000_000 });
    expect(v.setClock(1_700_086_400)).toBeNull();
    expect(v.clockRead()).toBe(1_700_086_400);
    expect(v.setClock(1_700_086_400)).toBeNull();
    expect(v.setClock(1_700_172_800)?.journalIndex).toBe(0);
  });

  it('a tool entry is invalidated when one of its inputs changes', () => {
    const v = mk({ 'plot.gp': 'plot x', 'other.tex': 'o' });
    v.recordTool('gnuplot plot.gp', ['/p/plot.gp'], ['/p/plot.tex']);
    expect(v.apply([{ file: 'other.tex', version: 1, ...text('p') }])).toBeNull();
    expect(v.apply([{ file: 'plot.gp', version: 1, ...text('plot x**2') }])?.journalIndex).toBe(0);
  });
});

// ------------------------------------------------------------------ brute force

const universe = ['/p/a.tex', '/p/b.tex', '/p/sub/c.tex', '/p/sub', '/p/doc.aux', '/p/x.dat', '/p/doc.toc'];
const projectFiles = ['a.tex', 'b.tex', 'sub/c.tex', 'x.dat', 'doc.aux'];
const genFiles = ['/p/doc.aux', '/p/doc.toc', '/p/x.dat'];
// Sizes of one and two digits (a stat with reason 'digits' observes how many).
const content: fc.Arbitrary<string> = fc.constantFrom('', 'a\n', 'a\nb\n', 'ab\n', 'a\r\nb', 'xyz', 'a\nb\nc\nd\ne\n');

const worldArb = fc.record({
  files: fc.dictionary(fc.constantFrom(...projectFiles), content, { maxKeys: 5 }),
  gen: fc.dictionary(fc.constantFrom(...genFiles), content, { maxKeys: 3 }),
});

const pathOp: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ path: fc.constantFrom(...universe), reason: fc.constantFrom('probe' as const, 'digits' as const, 'full' as const) }).map((r): Op => ({ op: 'stat', ...r })),
  fc.constantFrom('/p', '/p/sub').map((path): Op => ({ op: 'readdir', path })),
  fc.record({ path: fc.constantFrom(...universe), as: fc.constantFrom('h0', 'h1') }).map((r): Op => ({ op: 'open', flags: 'tex', ...r })),
  fc.record({ path: fc.constantFrom('/p/x.dat', '/p/sub/new.out', '/p/a.tex'), as: fc.constantFrom('w0') }).map((r): Op => ({ op: 'open', flags: 'w', ...r })),
  fc.constant<Op>({ op: 'write', h: 'w0', data: 'out\n' }),
  fc.constantFrom('h0', 'h1').map((h): Op => ({ op: 'readLine', h })),
  fc.constantFrom('h0', 'h1').map((h): Op => ({ op: 'size', h })),
  fc.constantFrom('h0', 'h1', 'w0').map((h): Op => ({ op: 'close', h })),
  fc.constantFrom('/p/sub', '/p/newdir').map((path): Op => ({ op: 'mkdir', path })),
  fc.constantFrom('/p/x.dat', '/p/b.tex').map((path): Op => ({ op: 'unlink', path })),
);

type WorldChange =
  | { kind: 'project'; file: string; text: string | null }
  | { kind: 'generation'; path: string; text: string | null };
const changeArb: fc.Arbitrary<WorldChange> = fc.oneof(
  fc.record({ kind: fc.constant('project' as const), file: fc.constantFrom(...projectFiles, 'sub/d.tex'), text: fc.option(content, { nil: null }) }),
  fc.record({ kind: fc.constant('generation' as const), path: fc.constantFrom(...genFiles, '/p/b.tex'), text: fc.option(content, { nil: null }) }),
);

describe('path answers, by brute force', () => {
  it('the first invalid entry is exactly the first operation answered differently in the new world', () => {
    fc.assert(
      fc.property(worldArb, fc.array(pathOp, { maxLength: 25 }), changeArb, ({ files, gen }, ops, change) => {
        const g0 = Generation.from(Object.entries(gen).map(([p, t]) => [p, fromBin(t)]));
        const v1 = new Vfs({ project: new MemoryDisk(files), jobname: 'doc', generation: g0 });
        const r1 = new Replayer(v1);
        const s1 = ops.map((o) => r1.run(o));
        let inv;
        const files2 = { ...files };
        let g1 = g0;
        if (change.kind === 'project') {
          const exists = change.file in files;
          if (change.text === null) delete files2[change.file];
          else files2[change.file] = change.text;
          if (change.text === null && !exists) inv = v1.apply([]);
          else inv = v1.apply([{ file: change.file, version: 1, ...(change.text === null ? { deleted: true as const } : { text: fromBin(change.text) }) }]);
        } else {
          g1 = g0.withChanges([[change.path, change.text === null ? null : fromBin(change.text)]]);
          inv = v1.promote(g1);
        }
        // Deleting a directory's last file leaves the directory, as on a disk.
        const disk2 = new MemoryDisk(files2);
        for (const d of new MemoryDisk(files).dirs) disk2.dirs.add(d);
        const v2 = new Vfs({ project: disk2, jobname: 'doc', generation: g1 });
        const r2 = new Replayer(v2);
        const s2 = ops.map((o) => r2.run(o));
        const k = s1.findIndex((s, i) => !isDeepStrictEqual(s.result, s2[i]!.result));
        if (k < 0) {
          expect(inv).toBeNull();
        } else {
          const first = s1[k]!;
          expect(inv).not.toBeNull();
          // The operation made the entries [before, after); the first invalid one is among them.
          expect(inv!.journalIndex).toBeGreaterThanOrEqual(first.before);
          expect(inv!.journalIndex).toBeLessThan(first.after);
        }
      }),
      { numRuns: RUNS * 3 },
    );
  });
});
