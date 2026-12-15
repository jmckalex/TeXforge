/** The line reader (docs/04 §4.1) and the EngineFs line and byte reads built on it. */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { scanLine } from '../../src/journal/lines.ts';
import { MemoryDisk } from '../../src/vfs/disk.ts';
import { Vfs } from '../../src/vfs/vfs.ts';
import { bin, enc, flags, fromBin, RUNS, textArb } from '../vfs/support.ts';

function readAll(text: string, cap = 256): Array<{ line: string; end: number }> {
  const b = fromBin(text);
  const out: Array<{ line: string; end: number }> = [];
  for (let s = 0; ; ) {
    const r = scanLine(b, b.length, s, cap);
    if (r.kind !== 'line') break;
    out.push({ line: text.slice(s, r.t), end: r.e });
    s = r.e;
  }
  return out;
}

describe('scanLine', () => {
  it('ends lines at LF, CR LF and a bare CR; the last may have none', () => {
    expect(readAll('a\nb\r\nc\rd')).toEqual([
      { line: 'a', end: 2 },
      { line: 'b', end: 5 },
      { line: 'c', end: 7 },
      { line: 'd', end: 8 },
    ]);
    expect(readAll('\r\r\n\n')).toEqual([
      { line: '', end: 1 },
      { line: '', end: 3 },
      { line: '', end: 4 },
    ]);
    expect(readAll('')).toEqual([]);
  });

  it('a line of exactly the buffer size fits; one byte more does not', () => {
    const b = enc('abc\n');
    expect(scanLine(b, 4, 0, 3)).toEqual({ kind: 'line', t: 3, e: 4 });
    expect(scanLine(b, 4, 0, 2)).toEqual({ kind: 'overlong' });
  });

  it('the lines and their terminators are the file, in order', () => {
    fc.assert(
      fc.property(textArb(60), (t) => {
        const lines = readAll(t);
        expect(lines.at(-1)?.end ?? 0).toBe(t.length);
        let s = 0;
        for (const l of lines) {
          expect(t.slice(s, l.end).startsWith(l.line)).toBe(true);
          expect(['', '\n', '\r', '\r\n']).toContain(t.slice(s + l.line.length, l.end));
          expect(l.line).not.toMatch(/[\r\n]/);
          s = l.end;
        }
      }),
      { numRuns: RUNS },
    );
  });
});

describe('EngineFs reads', () => {
  const v = () => new Vfs({ project: new MemoryDisk({ 'f.tex': 'abcdef\nxy' }), jobname: 'doc' });

  it('readLine: -2 consumes nothing; -1 at end of file; the frontier is the offset after the terminator', () => {
    const fs = v();
    const h = fs.open('/p/f.tex', flags('tex'));
    expect(fs.readLine(h, new Uint8Array(3))).toBe(-2);
    const buf = new Uint8Array(16);
    expect(fs.readLine(h, buf)).toBe(6);
    expect(bin(buf.subarray(0, 6))).toBe('abcdef');
    expect(fs.handles()[0]!.position).toBe(7);
    expect(fs.readLine(h, buf)).toBe(2);
    expect(fs.handles()[0]!.position).toBe(9);
    expect(fs.readLine(h, buf)).toBe(-1);
    expect(fs.journal.entries.map((e) => e.kind)).toEqual(['open', 'line', 'line', 'line', 'eof']);
  });

  it('read: positional; 0 at end of file; errors are negative errnos', () => {
    const fs = v();
    const h = fs.open('/p/f.tex', flags('r'));
    const buf = new Uint8Array(4);
    expect(fs.read(h, buf, 5)).toBe(4);
    expect(bin(buf)).toBe('f\nxy');
    expect(fs.read(h, buf, 9)).toBe(0);
    expect(fs.write(h, enc('x'), 0)).toBe(-8);
    fs.close(h);
    expect(fs.read(h, buf, 0)).toBe(-8);
    expect(fs.readLine(h, buf)).toBe(-8);
    expect(fs.open('/p/missing.tex', flags('r'))).toBe(-44);
    expect(fs.open('/p', flags('r'))).toBe(-31);
  });

  it('a binary read is journalled once per handle, as a whole read', () => {
    const fs = v();
    const h = fs.open('/p/f.tex', flags('r'));
    fs.read(h, new Uint8Array(2), 0);
    fs.read(h, new Uint8Array(2), 2);
    expect(fs.journal.entries.map((e) => e.kind)).toEqual(['open', 'whole']);
  });
});
