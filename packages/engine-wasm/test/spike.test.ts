/**
 * M1 gate 4: the checkpoint-resume spike's tests B, C and D (docs/15-verified-findings.md §2-3),
 * re-run through Engine and TFFS, with the yield by return and line input on. Outputs must be
 * identical to the reference: mp-tikz-wasm's tex.wasm on the same files.
 *
 *  B  pause and resume in place every n quiescent points, no memory copied;
 *  C  checkpoint at the first quiescent point after page p1, run on to page p2, restore the
 *     checkpoint (memory, host state, and the VFS side), finish;
 *  D  restore the checkpoint taken after page 3 into a new instance on which main was never
 *     called, and finish.
 *
 * The spike also restored its MEMFS files; here the VFS half of a checkpoint is DirFs.mark,
 * which truncates the overlay and restores the handle table (and so every frontier).
 */
import { beforeAll, describe, expect, test } from 'vitest';
import {
  type Checkpoint,
  type Files,
  type Outputs,
  checkpoint,
  digest,
  haveEngine,
  haveReference,
  newEngine,
  newFs,
  outputsOf,
  restore,
  runOursSliced,
  runStock,
  runToEnd,
  runToPage,
  latexArgs,
  spikeDoc,
  withGeneration,
} from './helpers.ts';

describe.skipIf(!haveEngine || !haveReference)('spike tests B, C, D through Engine and TFFS', () => {
  let files: Files;
  let ref: Outputs;
  beforeAll(async () => {
    files = await withGeneration({ 'doc.tex': spikeDoc(40) });
    ref = (await runStock(files)).outputs;
  }, 120_000);

  test('the reference has 67 pages', () => {
    const log = new TextDecoder().decode(ref.get('doc.log'));
    expect(log).toMatch(/Output written on doc\.pdf \(67 pages/);
  });

  for (const every of [100_000, 9973, 997]) {
    test(`B: pause and resume in place every ${every} points`, async () => {
      const r = await runOursSliced(files, every);
      expect(r.slices).toBeGreaterThan(Number(r.clock / BigInt(every)));
      expect(digest(r.outputs)).toEqual(digest(ref));
    }, 120_000);
  }

  let afterPage3: Checkpoint | undefined;
  for (const [p1, p2] of [
    [3, 20],
    [30, 31],
    [1, 60],
  ] as const) {
    test(`C: checkpoint after page ${p1}, run on to page ${p2}, roll back, finish`, async () => {
      const dfs = newFs(files);
      const e = await newEngine(dfs);
      e.boot(latexArgs());
      expect(runToPage(e, p1)).toBe('yield');
      expect(e.ctl.pages).toBe(p1);
      const cp = checkpoint(e, dfs);
      if (p1 === 3) afterPage3 = cp;
      expect(runToPage(e, p2)).toBe('yield');
      expect(e.ctl.pages).toBe(p2);
      expect(e.ctl.clock).toBeGreaterThan(cp.clock);
      restore(e, dfs, cp);
      expect(e.ctl.pages).toBe(p1);
      expect(e.ctl.clock).toBe(cp.clock);
      runToEnd(e);
      expect(e.finish()).toBe(0);
      expect(digest(outputsOf(dfs))).toEqual(digest(ref));
    }, 120_000);
  }

  test('D: the checkpoint after page 3, restored into a fresh instance', async () => {
    expect(afterPage3).toBeDefined();
    const cp = afterPage3!;
    // A new instance on a VFS rolled back to the checkpoint's mark. main() is never called.
    const dfs = newFs(files);
    dfs.rollback(cp.fs);
    const e = await newEngine(dfs);
    restore(e, dfs, cp);
    expect(e.ctl.pages).toBe(3);
    runToEnd(e);
    expect(e.finish()).toBe(0);
    expect(digest(outputsOf(dfs))).toEqual(digest(ref));
  }, 120_000);
});
