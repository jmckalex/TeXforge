// The converter's workers (dvips/converter.ts): how many the computer allows, and the spare ones
// stopping when there is no work.
import { describe, expect, it } from 'vitest';
import { defaultResources } from '../../src/host/resources.ts';
import { DvipsConverter, dvipsUnavailable } from '../../src/dvips/index.ts';
import { workerAllowance } from '../../src/dvips/converter.ts';
import { openDistribution } from '../../src/host/distribution.ts';

const GiB = 1024 * 1024 * 1024;

/** A DVI file with one empty page. */
function emptyDvi(): Uint8Array {
  const b: number[] = [];
  const u32 = (n: number) => b.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  b.push(247, 2);
  u32(25400000);
  u32(473628672);
  u32(1000);
  b.push(0);
  const bop = b.length;
  b.push(139);
  for (let i = 0; i < 10; i++) u32(i === 0 ? 1 : 0);
  u32(-1);
  b.push(140);
  const post = b.length;
  b.push(248);
  u32(bop);
  u32(25400000);
  u32(473628672);
  u32(1000);
  u32(0);
  u32(0);
  b.push(0, 0, 0, 1);
  b.push(249);
  u32(post);
  b.push(2, 223, 223, 223, 223);
  while (b.length % 4 !== 0) b.push(223);
  return new Uint8Array(b);
}

describe('workerAllowance', () => {
  it('the cores the load leaves, less two, and one per 4 GiB; two at least, eight at most', () => {
    expect(workerAllowance({ cpus: 16, load: 2, totalBytes: 64 * GiB, env: '' })).toBe(8);
    expect(workerAllowance({ cpus: 16, load: 9.5, totalBytes: 64 * GiB, env: '' })).toBe(4);
    expect(workerAllowance({ cpus: 16, load: 2, totalBytes: 16 * GiB, env: '' })).toBe(4);
    expect(workerAllowance({ cpus: 4, load: 3, totalBytes: 8 * GiB, env: '' })).toBe(2);
    expect(workerAllowance({ cpus: 8, load: 20, totalBytes: 4 * GiB, env: '' })).toBe(2);
  });

  it('TEXFORGE_DVIPS_WORKERS decides when set', () => {
    expect(workerAllowance({ cpus: 16, load: 0, totalBytes: 64 * GiB, env: '1' })).toBe(1);
    expect(workerAllowance({ cpus: 4, load: 8, totalBytes: 4 * GiB, env: '12' })).toBe(12);
    expect(workerAllowance({ cpus: 16, load: 2, totalBytes: 64 * GiB, env: 'many' })).toBe(8);
  });
});

const base = defaultResources();
const ready = dvipsUnavailable(base) === null;

describe.skipIf(!ready)('the pool', () => {
  it('starts a worker per waiting request up to the allowance; the spare ones stop when idle', { timeout: 300_000 }, async () => {
    const tex = await openDistribution({ resources: base, engine: 'pdftex' });
    const conv = new DvipsConverter({ resources: base, tree: tex.tree, workers: 4, idleMs: 300 });
    try {
      const dvi = emptyDvi();
      const files = { read: () => null, kind: () => null, list: () => null };
      const all = await Promise.all([1, 1, 1, 1, 1, 1].map((page) => conv.page({ dvi, page, files, jobName: 'x' })));
      expect(all.every((r) => r.status !== 'error')).toBe(true);
      expect(conv.workers).toBe(4);
      await new Promise((r) => setTimeout(r, 1500));
      expect(conv.workers).toBe(2);
      // and the pool grows again when work comes
      await Promise.all([1, 1, 1, 1].map((page) => conv.page({ dvi, page, files, jobName: 'x' })));
      expect(conv.workers).toBeGreaterThan(2);
    } finally {
      await conv.close();
    }
  });
});
