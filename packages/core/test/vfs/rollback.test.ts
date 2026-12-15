/**
 * docs/05 §9: rollback is exact. After any sequence of operations, mark, more operations,
 * rollback, the VFS answers every operation as it would have at the mark. Checked against a VFS
 * that only ever ran the operations that were not rolled back.
 */
import { isDeepStrictEqual } from 'node:util';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Generation } from '../../src/generation/generation.ts';
import { MemoryDisk } from '../../src/vfs/disk.ts';
import type { HostState } from '../../src/vfs/vfs.ts';
import { Vfs } from '../../src/vfs/vfs.ts';
import type { Op, ReplayState } from './support.ts';
import { dump, enc, Replayer, RUNS } from './support.ts';

const WORLD = {
  'main.tex': 'line 1\nline 2\r\n\\input{a}\rlast',
  'a.tex': 'a1\na2\n',
  'sub/b.tex': 'b\n',
  'doc.aux': 'stale external aux\n',
};
const GEN: Array<[string, Uint8Array]> = [['/p/doc.aux', enc('\\relax\n\\newlabel{x}{1}\n')]];

function mk(): Vfs {
  return new Vfs({ project: new MemoryDisk(WORLD), jobname: 'doc', generation: Generation.from(GEN), clock: 1000 });
}

const paths = ['/p/main.tex', '/p/a.tex', '/p/sub/b.tex', '/p/doc.aux', '/p/doc.toc', '/p/x.tmp', '/p/sub', '/p/new', '/p/new/y', '/tmp/s'];
const slots = ['h0', 'h1'];
const writable = ['/p/doc.aux', '/p/x.tmp', '/p/main.tex', '/tmp/s'];

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ path: fc.constantFrom(...paths), flags: fc.constantFrom('tex', 'r', 'w', 'a', 'r+', 'c'), as: fc.constantFrom(...slots) }).map((r): Op => ({ op: 'open', ...r } as Op)) },
  { weight: 2, arbitrary: fc.record({ path: fc.constantFrom(...writable), flags: fc.constantFrom('w', 'a', 'c'), as: fc.constantFrom(...slots) }).map((r): Op => ({ op: 'open', ...r } as Op)) },
  { weight: 4, arbitrary: fc.record({ h: fc.constantFrom(...slots), cap: fc.constantFrom(256, 3) }).map((r): Op => ({ op: 'readLine', ...r })) },
  { weight: 5, arbitrary: fc.record({ h: fc.constantFrom(...slots), data: fc.constantFrom('x', 'yz\n', '\\newlabel{a}{2}\n'), pos: fc.option(fc.integer({ min: 0, max: 12 }), { nil: undefined }) }).map((r): Op => ({ op: 'write', ...r })) },
  { weight: 1, arbitrary: fc.record({ h: fc.constantFrom(...slots), pos: fc.integer({ min: 0, max: 10 }), len: fc.integer({ min: 0, max: 6 }) }).map((r): Op => ({ op: 'read', ...r })) },
  { weight: 1, arbitrary: fc.record({ h: fc.constantFrom(...slots), size: fc.integer({ min: 0, max: 6 }) }).map((r): Op => ({ op: 'truncate', ...r })) },
  { weight: 1, arbitrary: fc.constantFrom(...slots).map((h): Op => ({ op: 'close', h })) },
  { weight: 1, arbitrary: fc.constantFrom(...slots).map((h): Op => ({ op: 'size', h })) },
  { weight: 2, arbitrary: fc.record({ path: fc.constantFrom(...paths), reason: fc.constantFrom('probe' as const, 'digits' as const, 'full' as const) }).map((r): Op => ({ op: 'stat', ...r })) },
  { weight: 1, arbitrary: fc.constantFrom('/p', '/p/sub', '/p/new', '/tmp').map((path): Op => ({ op: 'readdir', path })) },
  { weight: 1, arbitrary: fc.constantFrom(...paths).map((path): Op => ({ op: 'unlink', path })) },
  { weight: 1, arbitrary: fc.constantFrom('/p/new', '/p/sub', '/tmp/d').map((path): Op => ({ op: 'mkdir', path })) },
  { weight: 1, arbitrary: fc.record({ from: fc.constantFrom(...paths), to: fc.constantFrom(...paths) }).map((r): Op => ({ op: 'rename', ...r })) },
  { weight: 1, arbitrary: fc.constant<Op>({ op: 'clock' }) },
);

/** A session: operations, marks, and rollbacks to any live mark. */
type Action = { a: 'op'; op: Op } | { a: 'mark' } | { a: 'rollback'; which: number };
const actionArb: fc.Arbitrary<Action> = fc.oneof(
  { weight: 10, arbitrary: opArb.map((op): Action => ({ a: 'op', op })) },
  { weight: 3, arbitrary: fc.constant<Action>({ a: 'mark' }) },
  { weight: 2, arbitrary: fc.nat(10).map((which): Action => ({ a: 'rollback', which })) },
);

describe('rollback is exact (docs/05 §9)', () => {
  it('after marks and rollbacks, everything equals a VFS that ran only what was kept', () => {
    fc.assert(
      fc.property(fc.array(actionArb, { maxLength: 60, size: 'max' }), (actions) => {
        const v = mk();
        const r = new Replayer(v);
        // Live marks: host state, engine state, and how many kept operations preceded them.
        const marks: Array<{ host: HostState; eng: ReplayState; kept: number }> = [];
        const kept: Op[] = [];
        const results: unknown[] = [];
        for (const act of actions) {
          if (act.a === 'op') {
            kept.push(act.op);
            results.push(r.run(act.op).result);
          } else if (act.a === 'mark') {
            marks.push({ host: v.mark(), eng: r.snapshot(), kept: kept.length });
          } else if (marks.length > 0) {
            const i = act.which % marks.length;
            const m = marks[i]!;
            v.rollback(m.host);
            r.restore(m.eng);
            kept.length = m.kept;
            results.length = m.kept;
            marks.length = i + 1; // later marks belong to the abandoned run
          }
        }
        const ref = mk();
        const rr = new Replayer(ref);
        const refResults = kept.map((op) => rr.run(op).result);
        expect(results).toEqual(refResults);
        expect(dump(v)).toEqual(dump(ref));
        // And the two answer every further operation alike.
        for (const op of [
          { op: 'readLine', h: 'h0' },
          { op: 'readLine', h: 'h1' },
          { op: 'stat', path: '/p/x.tmp', reason: 'full' },
          { op: 'readdir', path: '/p' },
          { op: 'open', path: '/p/doc.aux', flags: 'tex', as: 'h3' },
          { op: 'readLine', h: 'h3' },
        ] as Op[]) {
          expect(isDeepStrictEqual(r.run(op).result, rr.run(op).result)).toBe(true);
        }
      }),
      { numRuns: RUNS * 3 },
    );
  });

  it('refuses a checkpoint of an abandoned timeline, or one after an invalidation', () => {
    const v = mk();
    const h = v.open('/p/main.tex', { read: true, write: false, create: false, truncate: false, append: false, texInput: true });
    const m1 = v.mark();
    v.readLine(h, new Uint8Array(64));
    const m2 = v.mark();
    v.rollback(m1);
    expect(() => v.rollback(m2)).toThrow(/abandoned/);
    v.readLine(h, new Uint8Array(64));
    const m3 = v.mark();
    expect(v.apply([{ file: 'main.tex', version: 1, edits: [{ from: 0, to: 0, insert: enc('X') }] }])?.journalIndex).toBe(1);
    expect(() => v.rollback(m3)).toThrow(/invalid/);
    v.rollback(m1);
    expect(v.invalidation).toBeNull();
    // The first line is read again, from the new text.
    const buf = new Uint8Array(64);
    const n = v.readLine(h, buf);
    expect(new TextDecoder().decode(buf.subarray(0, n))).toBe('Xline 1');
  });
});
