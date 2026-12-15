/**
 * M1 gate 2: sliced equals whole (docs/12-testing.md §1). A run driven by tf_run() with countdowns
 * of 1 (on hello), 7, 997 and 100,000 produces the same bytes as the stock run, with line input
 * on (the default mode) and, for one countdown, with nothing but TF_MODE_SLICED.
 *
 * Also: the number of quiescent points is the same however the run is sliced (re-entry neither
 * skips nor repeats one), and a countdown of n advances exactly n points per slice.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import {
  type Files,
  type Outputs,
  TfMode,
  digest,
  fixture,
  haveEngine,
  haveReference,
  runOursSliced,
  runStock,
  spikeDoc,
  withGeneration,
} from './helpers.ts';

const docs: Record<string, () => Promise<Files>> = {
  hello: async () => ({ 'doc.tex': fixture('hello.tex') }),
  article: async () => withGeneration({ 'doc.tex': fixture('article.tex') }),
  spike: async () => withGeneration({ 'doc.tex': spikeDoc(40) }),
};

describe.skipIf(!haveEngine || !haveReference)('sliced equals whole', () => {
  const files: Record<string, Files> = {};
  const ref: Record<string, Outputs> = {};
  const clocks: Record<string, bigint> = {};
  beforeAll(async () => {
    for (const [name, f] of Object.entries(docs)) {
      files[name] = await f();
      ref[name] = (await runStock(files[name])).outputs;
    }
  }, 120_000);

  test('countdown 1 on hello: one quiescent point per slice', async () => {
    const r = await runOursSliced(files.hello!, 1);
    expect(digest(r.outputs)).toEqual(digest(ref.hello!));
    // The last slice ends the job instead of yielding.
    expect(BigInt(r.slices)).toBe(r.clock + 1n);
    clocks.hello = r.clock;
  });

  for (const countdown of [7, 997, 100_000]) {
    for (const name of ['hello', 'article', 'spike']) {
      test(`countdown ${countdown} on ${name}`, async () => {
        const r = await runOursSliced(files[name]!, countdown);
        expect(r.status).toBe(0);
        expect(digest(r.outputs)).toEqual(digest(ref[name]!));
        if (clocks[name] === undefined) clocks[name] = r.clock;
        expect(r.clock).toBe(clocks[name]);
        // Yields come from the countdown and from one page event per page.
        expect(r.slices).toBeGreaterThanOrEqual(Number(r.clock / BigInt(countdown)));
        expect(r.slices).toBeLessThanOrEqual(Number(r.clock / BigInt(countdown)) + r.pages + 1);
      }, 120_000);
    }
  }

  test('countdown 997 with TF_MODE_SLICED alone (no line input, clock or diagnostics)', async () => {
    const r = await runOursSliced(files.article!, 997, { mode: TfMode.SLICED });
    expect(digest(r.outputs)).toEqual(digest(ref.article!));
  });
});
