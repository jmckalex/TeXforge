/**
 * M1 gate 6: an endless loop is aborted by `poll` within the limit, and the instance works again
 * after a restore (docs/04-engine-abi.md §3).
 *
 * The loop, `\def\a{\a}\a`, never reaches a quiescent point, so only patch 0003's poll in
 * macro_call can end the slice. The host's poll aborts once the slice has run longer than the
 * limit (the design's 5 s watchdog; 300 ms here, to keep the test short). The checkpoint restored
 * afterwards is the line boundary before the loop's line, which an edit removing the loop leaves
 * valid: the aborted instance then finishes the edited document with the bytes of a clean run.
 */
import { describe, expect, test } from 'vitest';
import { EngineAbortError } from '../src/index.ts';
import {
  checkpoint,
  digest,
  fixture,
  haveEngine,
  haveReference,
  latexArgs,
  newEngine,
  newFs,
  outputsOf,
  restore,
  runStock,
  runToEnd,
} from './helpers.ts';

const LIMIT_MS = 300;
const LOOP_LINE = 5;   // \def\a{\a}\a

describe.skipIf(!haveEngine || !haveReference)('abort by poll', () => {
  test(`an endless loop is aborted within ${LIMIT_MS} ms, and the instance is usable after a restore`, async () => {
    const files = { 'doc.tex': fixture('loop.tex') };
    const dfs = newFs(files);
    let sliceStart = Number.POSITIVE_INFINITY;   // no limit until the loop is entered
    let polls = 0;
    let lastPoll = 0;
    let maxGap = 0;
    const e = await newEngine(dfs, {
      pollInterval: 4096,
      events: {
        poll: () => {
          polls++;
          const now = performance.now();
          if (lastPoll) maxGap = Math.max(maxGap, now - lastPoll);
          lastPoll = now;
          return now - sliceStart > LIMIT_MS ? 'abort' : 'continue';
        },
      },
    });
    e.boot(latexArgs());

    // Find the boundary before the loop's line and checkpoint there.
    e.ctl.watch = 1;
    for (;;) {
      expect(e.run(1 << 20)).toBe('yield');
      e.ctl.event = 0;
      if (e.ctl.reason === 'line' && e.ctl.lineNumber === LOOP_LINE && dfs.pathOf(e.ctl.lineHandle) === '/p/doc.tex') break;
    }
    const cp = checkpoint(e, dfs);
    e.ctl.watch = 0;

    // Into the loop.
    polls = 0;
    lastPoll = 0;
    sliceStart = performance.now();
    let caught: unknown;
    try {
      e.run(1 << 20);
    } catch (x) {
      caught = x;
    }
    const elapsed = performance.now() - sliceStart;
    expect(caught).toBeInstanceOf(EngineAbortError);
    expect((caught as EngineAbortError).why).toBe('poll');
    expect(elapsed).toBeGreaterThanOrEqual(LIMIT_MS);
    expect(elapsed).toBeLessThan(LIMIT_MS + 50);
    expect(polls).toBeGreaterThan(10);
    expect(maxGap).toBeLessThan(20);
    console.log(`abort: ${elapsed.toFixed(1)} ms after the slice began; ${polls} polls, largest gap ${maxGap.toFixed(2)} ms`);

    // An aborted instance refuses to run until it is restored.
    expect(() => e.run(1000)).toThrow(/aborted/);

    // The edit that removes the loop leaves the checkpoint valid. Restore into the same instance.
    const fixed = fixture('loop.tex').replace('\\def\\a{\\a}\\a', 'No loop here any more.');
    dfs.setFile('/p/doc.tex', fixed);
    restore(e, dfs, cp);
    runToEnd(e);
    expect(e.finish()).toBe(0);
    const clean = await runStock({ 'doc.tex': fixed });
    expect(digest(outputsOf(dfs))).toEqual(digest(clean.outputs));
  });
});
