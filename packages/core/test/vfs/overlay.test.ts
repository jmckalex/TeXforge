/**
 * docs/05 §3: the overlay. Read-after-write, read-then-truncate-write (\@starttoc), two write
 * streams on one path, marks, truncation on rollback, writes below a mark.
 */
import { describe, expect, it } from 'vitest';
import { Generation } from '../../src/generation/generation.ts';
import { MemoryDisk } from '../../src/vfs/disk.ts';
import { WriteBelowMarkError } from '../../src/vfs/overlay.ts';
import { Vfs } from '../../src/vfs/vfs.ts';
import { bin, enc, flags } from './support.ts';

function mk(files: Record<string, string> = {}, gen: Record<string, string> = {}, policy?: 'copy' | 'assert'): Vfs {
  return new Vfs({
    project: new MemoryDisk(files),
    jobname: 'doc',
    generation: Generation.from(Object.entries(gen).map(([p, t]) => [p, enc(t)])),
    writeBelowMark: policy,
  });
}

function readAll(v: Vfs, path: string): string | null {
  const h = v.open(path, flags('r'));
  if (h < 0) return null;
  const buf = new Uint8Array(v.size(h));
  v.read(h, buf, 0);
  v.close(h);
  return bin(buf);
}

function lines(v: Vfs, h: number): string[] {
  const out: string[] = [];
  const buf = new Uint8Array(256);
  for (let n = v.readLine(h, buf); n >= 0; n = v.readLine(h, buf)) out.push(bin(buf.subarray(0, n)));
  return out;
}

describe('the overlay (docs/05 §3)', () => {
  it('a file written by the run is read back, and the read is not journalled', () => {
    const v = mk();
    const w = v.open('/p/x.tex', flags('w'));
    v.write(w, enc('\\relax\nhello\n'), 0);
    v.close(w);
    const before = v.journal.length;
    const r = v.open('/p/x.tex', flags('tex'));
    expect(lines(v, r)).toEqual(['\\relax', 'hello']);
    expect(v.journal.length).toBe(before);
    expect(v.handles().find((h) => h.handle === r)?.binding).toBe('overlay');
  });

  it('reads the generation, then writes the overlay (\\@starttoc), without touching the generation', () => {
    const v = mk({}, { '/p/doc.toc': 'old toc\n' });
    const r = v.open('/p/doc.toc', flags('tex'));
    expect(lines(v, r)).toEqual(['old toc']);
    v.close(r);
    const w = v.open('/p/doc.toc', flags('w'));
    v.write(w, enc('new\n'), 0);
    v.close(w);
    expect(readAll(v, '/p/doc.toc')).toBe('new\n');
    expect(new TextDecoder().decode(v.generation.get('/p/doc.toc')!.bytes)).toBe('old toc\n');
  });

  it('a read handle stays bound to what it opened when the path is then written', () => {
    const v = mk({}, { '/p/doc.toc': 'gen 1\ngen 2\n' });
    const r = v.open('/p/doc.toc', flags('tex'));
    const buf = new Uint8Array(64);
    expect(v.readLine(r, buf)).toBe(5);
    const w = v.open('/p/doc.toc', flags('w'));
    v.write(w, enc('overlay\n'), 0);
    expect(v.readLine(r, buf)).toBe(5);
    expect(bin(buf.subarray(0, 5))).toBe('gen 2');
  });

  it('two write streams on one path write at their own positions, as on a real file system', () => {
    const v = mk();
    const a = v.open('/p/doc.glo', flags('w'));
    const b = v.open('/p/doc.glo', flags('w'));
    v.write(a, enc('AAAA'), 0);
    v.write(b, enc('bb'), 0); // b's position is 0: it overwrites, as POSIX does
    v.write(a, enc('CC'), 4);
    v.write(b, enc('dd'), 2);
    expect(readAll(v, '/p/doc.glo')).toBe('bbddCC');
  });

  it('two append streams interleave in write order', () => {
    const v = mk();
    const a = v.open('/p/doc.glo', flags('a'));
    const b = v.open('/p/doc.glo', flags('a'));
    v.write(a, enc('1'), 0);
    v.write(b, enc('2'), 0);
    v.write(a, enc('3'), 1);
    expect(readAll(v, '/p/doc.glo')).toBe('123');
  });

  it('rollback truncates every stream to its mark and removes later paths', () => {
    const v = mk();
    const log = v.open('/p/doc.log', flags('w'));
    v.write(log, enc('page 1\n'), 0);
    const m = v.mark();
    v.write(log, enc('page 2\n'), 7);
    const aux = v.open('/p/doc.aux', flags('w'));
    v.write(aux, enc('\\relax\n'), 0);
    v.mkdir('/p/out');
    v.rollback(m);
    expect(readAll(v, '/p/doc.log')).toBe('page 1\n');
    expect(v.overlayFile('/p/doc.aux')).toBeNull();
    expect(v.stat('/p/out', 'probe')).toBeNull();
    expect(v.handles().map((h) => h.handle)).toEqual([log]);
    // The handle carries on writing where the engine's restored memory says it is.
    v.write(log, enc('page 2b\n'), 7);
    expect(readAll(v, '/p/doc.log')).toBe('page 1\npage 2b\n');
  });

  it('a truncating open after a mark does not destroy the marked bytes', () => {
    const v = mk();
    const w = v.open('/p/doc.tmp', flags('w'));
    v.write(w, enc('first version'), 0);
    v.close(w);
    const m = v.mark();
    const w2 = v.open('/p/doc.tmp', flags('w'));
    v.write(w2, enc('second'), 0);
    expect(readAll(v, '/p/doc.tmp')).toBe('second');
    v.rollback(m);
    expect(readAll(v, '/p/doc.tmp')).toBe('first version');
  });

  it('a write below a mark copies under the default policy, so rollback stays exact', () => {
    const v = mk();
    const a = v.open('/p/doc.glo', flags('w'));
    const b = v.open('/p/doc.glo', flags('w'));
    v.write(a, enc('AAAA'), 0);
    const m = v.mark();
    v.write(b, enc('bb'), 0);
    expect(readAll(v, '/p/doc.glo')).toBe('bbAA');
    expect(v.overlay.copiesOnWrite).toBe(1);
    v.rollback(m);
    expect(readAll(v, '/p/doc.glo')).toBe('AAAA');
  });

  it("asserts on a write below a mark under the 'assert' policy", () => {
    const v = mk({}, {}, 'assert');
    const a = v.open('/p/doc.pdf', flags('w'));
    v.write(a, enc('%PDF-1.5\n1 0 obj'), 0);
    v.mark();
    expect(() => v.write(a, enc('X'), 3)).toThrow(WriteBelowMarkError);
    // At or above the mark is fine.
    expect(v.write(a, enc('<<>>'), 16)).toBe(4);
  });

  it('writes and deletes never reach the project folder or the generation', () => {
    const disk = new MemoryDisk({ 'main.tex': 'hello\n' });
    const v = new Vfs({ project: disk, jobname: 'doc' });
    const w = v.open('/p/main.tex', flags('w'));
    v.write(w, enc('clobbered'), 0);
    v.close(w);
    expect(readAll(v, '/p/main.tex')).toBe('clobbered');
    expect(v.unlink('/p/main.tex')).toBe(0);
    expect(v.stat('/p/main.tex', 'probe')).toBeNull();
    expect(new TextDecoder().decode(disk.read('main.tex')!)).toBe('hello\n');
  });

  it('opening a project file for appending starts from its content and records the read', () => {
    const v = mk({ 'notes.txt': 'one\n' });
    const w = v.open('/p/notes.txt', flags('a'));
    v.write(w, enc('two\n'), 0);
    v.close(w);
    expect(readAll(v, '/p/notes.txt')).toBe('one\ntwo\n');
    expect(v.journal.entries.map((e) => e.kind)).toEqual(['open', 'whole']);
    // Changing the project file invalidates the copy (the open itself still resolves the same).
    expect(v.apply([{ file: 'notes.txt', version: 1, text: enc('uno\n') }])?.journalIndex).toBe(1);
  });

  it('rename within the overlay, and of a project file (copied up)', () => {
    const v = mk({ 'a.txt': 'A' });
    const w = v.open('/p/x.tmp', flags('w'));
    v.write(w, enc('X'), 0);
    v.close(w);
    expect(v.rename('/p/x.tmp', '/p/y.tmp')).toBe(0);
    expect(readAll(v, '/p/y.tmp')).toBe('X');
    expect(v.stat('/p/x.tmp', 'probe')).toBeNull();
    expect(v.rename('/p/a.txt', '/p/b.txt')).toBe(0);
    expect(readAll(v, '/p/b.txt')).toBe('A');
    expect(v.stat('/p/a.txt', 'probe')).toBeNull();
  });

  it('/tmp is scratch in the overlay; /t is read-only; paths outside the mounts do not exist', () => {
    const v = mk();
    const w = v.open('/tmp/x', flags('w'));
    expect(w).toBeGreaterThanOrEqual(0);
    v.write(w, enc('t'), 0);
    expect(readAll(v, '/tmp/x')).toBe('t');
    expect(v.journal.length).toBe(0);
    expect(v.open('/t/0/foo.sty', flags('w'))).toBe(-69);
    expect(v.open('/etc/passwd', flags('r'))).toBe(-44);
    expect(v.readdir('/')).toEqual(['p', 't', 'tmp', 'v']);
  });

  it('the cache tree /v is written through and survives rollback', () => {
    const cache = new MemoryDisk();
    const v = new Vfs({ project: new MemoryDisk(), cache, jobname: 'doc' });
    const m = v.mark();
    const w = v.open('/v/names.lua', flags('w'));
    v.write(w, enc('return {}'), 0);
    v.close(w);
    v.rollback(m);
    expect(new TextDecoder().decode(cache.read('names.lua')!)).toBe('return {}');
    expect(readAll(v, '/v/names.lua')).toBe('return {}');
    expect(v.journal.length).toBe(0);
  });

  it('a /v file is written whole at close: an engine stopped between open and close leaves the old file, or none', () => {
    const cache = new MemoryDisk({ 'fonts/a.luc': 'old' });
    const v = new Vfs({ project: new MemoryDisk(), cache, jobname: 'doc' });
    const m = v.mark();
    // Truncated and half written, then abandoned (a rollback drops the handle; so does a dead engine).
    const w = v.open('/v/fonts/a.luc', flags('w'));
    v.write(w, enc('ne'), 0);
    expect(new TextDecoder().decode(cache.read('fonts/a.luc')!)).toBe('old');
    // While it is open, the run sees the file as it is being written.
    expect(v.stat('/v/fonts/a.luc', 'full')).toMatchObject({ kind: 'file', size: 2 });
    const n = v.open('/v/fonts/b.luc', flags('w'));
    expect(cache.read('fonts/b.luc')).toBeNull();
    expect(v.readdir('/v/fonts')).toEqual(['a.luc', 'b.luc']);
    v.rollback(m);
    expect(new TextDecoder().decode(cache.read('fonts/a.luc')!)).toBe('old');
    expect(cache.read('fonts/b.luc')).toBeNull();
    expect(v.stat('/v/fonts/b.luc', 'full')).toBeNull();
    expect(v.readdir('/v/fonts')).toEqual(['a.luc']);
    void n;
    // Written and closed: there.
    const w2 = v.open('/v/fonts/a.luc', flags('w'));
    v.write(w2, enc('new'), 0);
    v.close(w2);
    expect(new TextDecoder().decode(cache.read('fonts/a.luc')!)).toBe('new');
    // A file created and closed empty exists, empty; one in a missing directory is refused.
    v.close(v.open('/v/fonts/empty', flags('w')));
    expect(cache.read('fonts/empty')?.length).toBe(0);
    expect(v.open('/v/nodir/x', flags('w'))).toBeLessThan(0);
  });
});
