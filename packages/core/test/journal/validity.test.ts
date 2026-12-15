/**
 * docs/05 §4.2–4.3 and §9: validity of line reads is sound and tight, checked by brute force
 * (replay the same reads against the new content and find the first answer that differs), and a
 * change at or beyond every frontier invalidates nothing.
 *
 * A read's answer is what the engine was given and where its handle then stands: the bytes and the
 * frontier. The frontier is part of the checkpoint's host state (docs/05 §8), so a read that gave
 * the same bytes but consumed a different terminator (CR where there was CR LF) is answered
 * differently: a checkpoint after it would resume at the wrong offset.
 */
import { isDeepStrictEqual } from 'node:util';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MemoryDisk } from '../../src/vfs/disk.ts';
import { Vfs } from '../../src/vfs/vfs.ts';
import type { EditSpec, Op, Step } from '../vfs/support.ts';
import { applySpec, changeArb, enc, fromBin, Replayer, RUNS, textArb, toFileChange } from '../vfs/support.ts';

function mkVfs(files: Record<string, string>): Vfs {
  const disk = new MemoryDisk();
  for (const [p, t] of Object.entries(files)) disk.put(p, fromBin(t));
  return new Vfs({ project: disk, jobname: 'doc' });
}

/** Run `ops` on `old`, apply `spec`, and replay on the new content; return both sides. */
function trial(old: string, ops: Op[], spec: EditSpec) {
  const v1 = mkVfs({ 'f.tex': old, 'g.tex': 'x\n' });
  const r1 = new Replayer(v1);
  const s1 = ops.map((o) => r1.run(o));
  const inv = v1.apply([toFileChange('f.tex', 1, spec)]);
  const nu = applySpec(old, spec);
  const v2 = mkVfs(nu === null ? { 'g.tex': 'x\n' } : { 'f.tex': nu, 'g.tex': 'x\n' });
  const r2 = new Replayer(v2);
  const s2 = ops.map((o) => r2.run(o));
  const k = s1.findIndex((s, i) => !isDeepStrictEqual(s.result, s2[i]!.result));
  return { inv: inv?.journalIndex ?? null, first: k < 0 ? null : s1[k]!, s1, s2 };
}

const lineOps = (maxReads: number): fc.Arbitrary<Op[]> =>
  fc
    .tuple(
      fc.boolean(),
      fc.array(
        fc.record({ h: fc.constantFrom('h0', 'h1'), cap: fc.constantFrom(256, 256, 256, 2, 4) }),
        { maxLength: maxReads },
      ),
    )
    .map(([two, reads]) => [
      { op: 'open', path: '/p/f.tex', flags: 'tex', as: 'h0' } as Op,
      ...(two ? [{ op: 'open', path: '/p/f.tex', flags: 'tex', as: 'h1' } as Op] : []),
      ...reads.map((r): Op => ({ op: 'readLine', h: two ? r.h : 'h0', cap: r.cap })),
    ]);

const withChange = <T>(ops: fc.Arbitrary<T>) =>
  textArb(40).chain((old) => fc.tuple(fc.constant(old), ops, changeArb(old.length)));

describe('validity of line reads (docs/05 §9)', () => {
  it('is sound and tight: the first invalid entry is the first read answered differently', () => {
    fc.assert(
      fc.property(withChange(lineOps(20)), ([old, ops, spec]) => {
        const { inv, first } = trial(old, ops, spec);
        // Every operation here makes exactly one journal entry, so the first differing operation
        // names the first entry that must be invalid, and nothing earlier may be.
        expect(inv).toBe(first ? first.before : null);
      }),
      { numRuns: RUNS * 4 },
    );
  });

  it('is sound for mixed reads: no differing answer comes before the first invalid entry', () => {
    const op = fc.oneof(
      fc.record({ h: fc.constantFrom('h0', 'h1'), cap: fc.constantFrom(256, 3) }).map((r): Op => ({ op: 'readLine', ...r })),
      fc.record({ h: fc.constantFrom('h0', 'h1'), pos: fc.integer({ min: 0, max: 30 }), len: fc.integer({ min: 0, max: 8 }) }).map((r): Op => ({ op: 'read', ...r })),
      fc.constantFrom('h0', 'h1').map((h): Op => ({ op: 'size', h })),
      fc.constantFrom<Op>(
        { op: 'stat', path: '/p/f.tex', reason: 'probe' },
        { op: 'stat', path: '/p/f.tex', reason: 'full' },
        { op: 'readdir', path: '/p' },
        { op: 'close', h: 'h1' },
        { op: 'open', path: '/p/f.tex', flags: 'r', as: 'h1' },
      ),
    );
    const ops = fc.array(op, { maxLength: 20 }).map((xs): Op[] => [{ op: 'open', path: '/p/f.tex', flags: 'tex', as: 'h0' }, ...xs]);
    fc.assert(
      fc.property(withChange(ops), ([old, ops, spec]) => {
        const { inv, first } = trial(old, ops, spec);
        if (first) {
          expect(inv).not.toBeNull();
          const madeEntry = first.after > first.before;
          expect(inv!).toBeLessThanOrEqual(madeEntry ? first.before : first.before - 1);
        }
      }),
      { numRuns: RUNS * 2 },
    );
  });
});

describe('changes at or beyond the frontier (docs/05 §4.2)', () => {
  it('invalidate nothing, except a line feed added right after a line ended by a bare CR', () => {
    const arb = textArb(50).chain((old) =>
      fc.tuple(
        fc.constant(old),
        lineOps(12).map((ops) => ops.map((o) => (o.op === 'readLine' ? { ...o, cap: 256 } : o))),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.integer({ min: 0, max: 3 }),
        textArb(5),
      ),
    );
    fc.assert(
      fc.property(arb, ([old, ops, frac, del, insert]) => {
        const v = mkVfs({ 'f.tex': old });
        const r = new Replayer(v);
        const steps: Step[] = ops.map((o) => r.run(o));
        // Handles that were told end of file, or read a last line that ended because the file did,
        // depend on the file's length: they have no frontier beyond which a change is free.
        const lastLine = new Map<string, { frontier: number }>();
        let atEnd = false;
        ops.forEach((o, i) => {
          if (o.op !== 'readLine') return;
          const res = steps[i]!.result as { n: number; frontier: number };
          if (res.n === -1) atEnd = true;
          else {
            const f = res.frontier;
            if (f === old.length && f > 0 && old[f - 1] !== '\n' && old[f - 1] !== '\r') atEnd = true;
            lastLine.set(o.h, { frontier: f });
          }
        });
        fc.pre(!atEnd);
        const frontiers = [...lastLine.values()].map((x) => x.frontier);
        const maxF = Math.max(0, ...frontiers);
        const from = maxF + Math.floor(frac * (old.length - maxF + 0.999));
        const to = Math.min(old.length, from + del);
        const nu = old.slice(0, from) + insert + old.slice(to);
        let d = 0;
        while (d < Math.min(old.length, nu.length) && old[d] === nu[d]) d++;
        const exception = [...lastLine.values()].some(
          ({ frontier: f }) => f > 0 && old[f - 1] === '\r' && d === f && nu[f] === '\n',
        );
        const inv = v.apply([{ file: 'f.tex', version: 1, edits: [{ from, to, insert: fromBin(insert) }] }]);
        expect(inv !== null).toBe(exception);
      }),
      { numRuns: RUNS * 2 },
    );
  });
});

describe('line ends, precisely (docs/05 §4.3)', () => {
  /** Read `n` lines of `text`, then apply an edit; return the invalidated index and the entries. */
  function readThenEdit(text: string, n: number, from: number, to: number, insert: string, cap = 256) {
    const v = mkVfs({ 'f.tex': text });
    const h = v.open('/p/f.tex', { read: true, write: false, create: false, truncate: false, append: false, texInput: true });
    const buf = new Uint8Array(cap);
    const results: number[] = [];
    for (let i = 0; i < n; i++) results.push(v.readLine(h, buf));
    const inv = v.apply([{ file: 'f.tex', version: 1, edits: [{ from, to, insert: enc(insert) }] }]);
    return { inv: inv?.journalIndex ?? null, results };
  }
  // Journal index 0 is the open; read k (1-based) is entry k.

  it('LF: an edit at or after e leaves the line valid; inserting at t invalidates it', () => {
    expect(readThenEdit('ab\ncd\n', 1, 3, 3, 'X').inv).toBeNull();
    expect(readThenEdit('ab\ncd\n', 1, 2, 2, 'X').inv).toBe(1);
    expect(readThenEdit('ab\ncd\n', 2, 3, 3, 'X').inv).toBe(2);
  });

  it('CR LF: an insertion between CR and LF invalidates; at e it does not', () => {
    expect(readThenEdit('ab\r\ncd', 1, 3, 3, 'X').inv).toBe(1);
    expect(readThenEdit('ab\r\ncd', 1, 4, 4, 'X').inv).toBeNull();
  });

  it('CR: the byte after a bare CR is part of the answer (it decided CR against CR LF)', () => {
    expect(readThenEdit('ab\rcd', 1, 3, 3, 'X').inv).toBeNull();
    expect(readThenEdit('ab\rcd', 1, 3, 3, '\n').inv).toBe(1);
    // At the end of the file too.
    expect(readThenEdit('ab\r', 1, 3, 3, 'x').inv).toBeNull();
    expect(readThenEdit('ab\r', 1, 3, 3, '\nx').inv).toBe(1);
  });

  it('a last line without a terminator is invalidated by appending to it; so is end of file', () => {
    // 'ab\ncd': line 1 [0,3), line 2 [3,5) unterminated.
    expect(readThenEdit('ab\ncd', 2, 5, 5, 'e').inv).toBe(2);
    // 'ab\n': line 1, then end of file (entry 2). Appending changes only the end-of-file answer.
    const r = readThenEdit('ab\n', 2, 3, 3, 'x');
    expect(r.results).toEqual([2, -1]);
    expect(r.inv).toBe(2);
  });

  it('is tight: a terminator replaced by another that ends the line at the same byte changes nothing', () => {
    // LF → CR, not followed by LF: same bytes, same frontier, same next line.
    expect(readThenEdit('ab\ncd\n', 2, 2, 3, '\r').inv).toBeNull();
    // CR → LF likewise.
    expect(readThenEdit('ab\rcd\r', 2, 2, 3, '\n').inv).toBeNull();
    // LF → CR LF moves the frontier: invalid.
    expect(readThenEdit('ab\ncd\n', 2, 2, 2, '\r').inv).toBe(1);
  });

  it('measures a change from its first differing byte, not from the edit offset', () => {
    // A replacement by the same bytes is no change.
    expect(readThenEdit('ab\ncd\n', 2, 0, 1, 'a').inv).toBeNull();
    // Deleting the first of two equal lines differs first at byte 2: line 1 still reads 'a'.
    expect(readThenEdit('a\na\nb\n', 2, 0, 2, '').inv).toBe(2);
  });

  it('a line too long for the buffer depends on the bytes the reader looked at', () => {
    // cap 3: 'abcdef' does not fit; the reader looked at bytes [0, 4).
    const far = readThenEdit('abcdef\n', 1, 4, 4, '\n', 3);
    expect(far.results).toEqual([-2]);
    expect(far.inv).toBeNull();
    expect(readThenEdit('abcdef\n', 1, 2, 2, '\n', 3).inv).toBe(1);
  });
});
