/**
 * The rest of the interface on tfxetex, as abort.test.ts, watch.test.ts and sliced.test.ts test
 * tfpdftex (docs/04-engine-abi.md §2-§3, "XeTeX"):
 *
 *  - poll (0003): an endless loop is aborted within the limit, and the instance, restored to the
 *    line boundary before the loop, finishes the edited document with a clean run's bytes;
 *  - watch (0002): the run stops at the boundary before line n of an \input file with nothing of
 *    that line read, and a checkpoint there is valid for an edit to line n;
 *  - countdown 1: one quiescent point per slice, the same bytes.
 */
import { describe, expect, test } from 'vitest';
import type { DirFs, Engine } from '../src/index.ts';
import { EngineAbortError } from '../src/index.ts';
import { checkpoint, digest, fixture, restore, runToEnd } from './helpers.ts';
import { haveXeEngine, haveXeReference, newXeEngine, newXeFs, runOursXeSliced, runStockXe, xeArgs } from './xetex-helpers.ts';

const LIMIT_MS = 300;

/** Run with watch on until the boundary before line `n` of `path`. */
function runToLine(e: Engine, dfs: DirFs, path: string, n: number): void {
  e.ctl.watch = 1;
  for (;;) {
    const r = e.run(1 << 20);
    e.ctl.event = 0;
    if (r === 'end') throw new Error(`no boundary before line ${n} of ${path}`);
    if (e.ctl.reason === 'line' && dfs.pathOf(e.ctl.lineHandle) === path && e.ctl.lineNumber === n) return;
  }
}

describe.skipIf(!haveXeEngine || !haveXeReference)('tfxetex: poll, watch, countdown 1', () => {
  test(`an endless loop is aborted within ${LIMIT_MS} ms, and the instance is usable after a restore`, async () => {
    const files = { 'doc.tex': fixture('loop.tex') };
    const dfs = newXeFs(files);
    let sliceStart = Number.POSITIVE_INFINITY;
    let polls = 0;
    const e = await newXeEngine(dfs, {
      pollInterval: 4096,
      events: {
        poll: () => {
          polls++;
          return performance.now() - sliceStart > LIMIT_MS ? 'abort' : 'continue';
        },
      },
    });
    e.boot(xeArgs());
    runToLine(e, dfs, '/p/doc.tex', 5);   // \def\a{\a}\a
    const cp = checkpoint(e, dfs);
    e.ctl.watch = 0;

    polls = 0;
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
    expect(() => e.run(1000)).toThrow(/aborted/);

    const fixed = fixture('loop.tex').replace('\\def\\a{\\a}\\a', 'No loop here any more.');
    dfs.setFile('/p/doc.tex', fixed);
    restore(e, dfs, cp);
    runToEnd(e);
    expect(e.finish()).toBe(0);
    const clean = await runStockXe({ 'doc.tex': fixed });
    expect(digest(dfs.contents('/p'))).toEqual(digest(clean.outputs));
  });

  test('watch: the boundary before line 8 of an \\input file, nothing of it read; a checkpoint there is valid for an edit to it', async () => {
    const N = 8;
    const files = { 'doc.tex': fixture('watch.tex'), 'chapter.tex': fixture('chapter.tex') };
    const ref = await runStockXe(files);
    const dfs = newXeFs(files);
    const e = await newXeEngine(dfs);
    e.boot(xeArgs());
    runToLine(e, dfs, '/p/chapter.tex', N);
    const chapter = new TextEncoder().encode(files['chapter.tex']);
    const lineStarts = [0];
    chapter.forEach((b, i) => b === 10 && lineStarts.push(i + 1));
    const handed = dfs.linesOf('/p/chapter.tex');
    expect(handed).toHaveLength(N - 1);
    expect(handed.at(-1)!.end).toBe(lineStarts[N - 1]);
    const cp = checkpoint(e, dfs);
    e.ctl.watch = 0;
    runToEnd(e);
    expect(e.finish()).toBe(0);
    expect(digest(dfs.contents('/p'))).toEqual(digest(ref.outputs));

    const lines = files['chapter.tex'].split('\n');
    lines[N - 1] = 'An edited line, much longer than the original, so that the paragraph is broken differently and \\emph{everything} after it moves.';
    const edited = { ...files, 'chapter.tex': lines.join('\n') };
    dfs.setFile('/p/chapter.tex', edited['chapter.tex']);
    restore(e, dfs, cp);
    expect(e.ctl.lineNumber).toBe(N);
    runToEnd(e);
    expect(e.finish()).toBe(0);
    const clean = await runStockXe(edited);
    expect(digest(dfs.contents('/p'))).toEqual(digest(clean.outputs));
    expect(digest(clean.outputs)['doc.xdv']).not.toEqual(digest(ref.outputs)['doc.xdv']);
  });

  test('countdown 1 on hello: one quiescent point per slice, the same bytes', async () => {
    const files = { 'doc.tex': fixture('hello.tex') };
    const ref = await runStockXe(files);
    const r = await runOursXeSliced(files, 1);
    expect(r.slices).toBeGreaterThan(100);
    expect(BigInt(r.slices)).toBe(r.e.ctl.clock + 1n);
    expect(digest(r.outputs)).toEqual(digest(ref.outputs));
  });
});
