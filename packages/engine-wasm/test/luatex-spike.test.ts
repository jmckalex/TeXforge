/**
 * M9, Stage A gate 4: the LuaTeX checkpoint-resume spike's tests (spikes/checkpoint-resume/luatex,
 * docs/15-verified-findings.md), re-run through Engine and TFFS with the yield by return and line
 * input on, on the spike's own two documents: Latin Modern (40 sections) and fontspec with EB
 * Garamond and unicode-math (20 sections); both run a nested main loop from Lua in every section.
 *
 *  B  pause and resume in place every n quiescent points, no memory copied;
 *  C  checkpoint at the first quiescent point after page p1, run on to page p2, restore the
 *     checkpoint (memory, host state, and the VFS side), finish;
 *  D  restore the checkpoint taken after the first p1 into a new instance on which main was never
 *     called, and finish.
 *
 * Every run must give the bytes of tfluatex's whole run of the same files (every file in /p, and
 * /v), and that run the stock luatex.wasm's (except the log lines the stock program itself prints
 * differently when its memory layout moves: see luatex-parity.test.ts).
 *
 * At most three instances are alive at once: the one under test, the fresh one of D, and the
 * stock one; every test drops its instance at the end (run node with --expose-gc to free them).
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { DirFs, Engine } from '../src/index.ts';
import type { Checkpoint, Files } from './helpers.ts';
import { checkpoint, restore } from './helpers.ts';
import {
  compareRuns,
  digestMap,
  ensureLuaVar,
  GARAMOND_PREAMBLE,
  gcNow,
  haveLuaEngine,
  haveLuaReference,
  layoutLines,
  lockLuaTests,
  LUA_LOCK_WAIT_MS,
  luaArgs,
  LUAVAR,
  MANIFEST,
  newLuaEngine,
  newLuaFs,
  runLuaSliced,
  runLuaToPage,
  runLuaWhole,
  runStockLua,
  spikeLuaDoc,
  unlockLuaTests,
  vAfter,
  walkDisk,
} from './luatex-helpers.ts';

const dec = new TextDecoder();

function runToEnd(e: Engine): void {
  for (;;) {
    const r = e.run(1 << 20);
    e.ctl.event = 0;
    if (r === 'end') return;
  }
}

interface Digests {
  p: Record<string, string>;
  v: Record<string, string>;
}
const digestsOf = (dfs: DirFs): Digests => ({ p: digestMap(dfs.contents('/p')), v: digestMap(vAfter(dfs)) });


// One LuaTeX test file at a time, whatever the runner's parallelism (luatex-helpers.ts).
beforeAll(lockLuaTests, LUA_LOCK_WAIT_MS);
afterAll(unlockLuaTests);
function suite(name: string, preamble: string, nsec: number, spans: [number, number][]) {
  describe.skipIf(!haveLuaEngine || !haveLuaReference)(`LuaTeX spike B, C, D: ${name}`, () => {
    let files: Files;
    let whole: Digests;
    beforeAll(async () => {
      await ensureLuaVar();
      const vin = walkDisk(LUAVAR);
      vin.delete(MANIFEST);
      // The second pass of a LaTeX run: the stock program's .aux, .toc and .out from a first pass.
      const doc = { 'doc.tex': spikeLuaDoc(nsec, preamble) };
      const first = await runStockLua(doc, undefined, vin);
      files = { ...doc };
      for (const n of ['doc.aux', 'doc.toc', 'doc.out']) {
        const d = first.outputs.get(n);
        if (d) files[n] = d;
      }
      const stock = await runStockLua(files, undefined, vin);
      expect(stock.status).toBe(0);
      const allowed = layoutLines(stock.outputs, (await runStockLua(files, undefined, vin, { env: { TEXFORGE_PAD: 'x'.repeat(36) } })).outputs);
      gcNow();
      const t0 = performance.now();
      const r = await runLuaWhole(files, 0);
      const wholeMs = performance.now() - t0;
      expect(r.status).toBe(0);
      expect(compareRuns(r.outputs, stock.outputs, allowed).bad).toEqual([]);
      expect(digestMap(r.v)).toEqual(digestMap(stock.v));
      whole = digestsOf(r.fs);
      const log = dec.decode(stock.outputs.get('doc.log'));
      const pages = Number(/Output written on doc\.pdf \((\d+) pages/.exec(log)?.[1]);
      expect(pages).toBeGreaterThan(Math.max(...spans.map((s) => s[1])));
      console.log(`${name}: ${pages} pages, the whole run in ${wholeMs.toFixed(0)} ms`);
      expect(log).toContain(`NESTED-RUNS=${nsec}`);
      gcNow();
    }, 600_000);

    for (const every of [100_000, 9973, 997]) {
      test(`B: pause and resume in place every ${every} points`, async () => {
        const r = await runLuaSliced(files, every);
        expect(r.status).toBe(0);
        expect(r.slices).toBeGreaterThan(Number(r.clock / BigInt(every)));
        expect(digestsOf(r.fs)).toEqual(whole);
        gcNow();
      }, 300_000);
    }

    let first: Checkpoint | undefined;
    for (const [p1, p2] of spans) {
      test(`C: checkpoint after page ${p1}, run on to page ${p2}, roll back, finish`, async () => {
        const dfs = newLuaFs(files);
        const e = await newLuaEngine(dfs);
        e.boot(luaArgs());
        expect(runLuaToPage(e, p1)).toBe('yield');
        expect(e.ctl.pages).toBe(p1);
        const t0 = performance.now();
        const cp = checkpoint(e, dfs);
        const tTake = performance.now() - t0;
        if (!first) first = cp;
        expect(runLuaToPage(e, p2)).toBe('yield');
        expect(e.ctl.pages).toBe(p2);
        expect(e.ctl.clock).toBeGreaterThan(cp.clock);
        const t1 = performance.now();
        restore(e, dfs, cp);
        const tRestore = performance.now() - t1;
        expect(e.ctl.pages).toBe(p1);
        expect(e.ctl.clock).toBe(cp.clock);
        runToEnd(e);
        expect(e.finish()).toBe(0);
        expect(digestsOf(dfs)).toEqual(whole);
        console.log(
          `${name}: checkpoint after page ${p1}: ${(cp.memory.length / 2 ** 20).toFixed(0)} MiB copied in ${tTake.toFixed(0)} ms, ` +
            `restored after page ${p2} in ${tRestore.toFixed(0)} ms`,
        );
        gcNow();
      }, 300_000);
    }

    test(`D: the checkpoint after page ${spans[0]![0]}, restored into a fresh instance`, async () => {
      expect(first).toBeDefined();
      const cp = first!;
      // A new instance on a VFS rolled back to the checkpoint's mark. main() is never called.
      const dfs = newLuaFs(files);
      dfs.rollback(cp.fs);
      const e = await newLuaEngine(dfs);
      restore(e, dfs, cp);
      expect(e.ctl.pages).toBe(spans[0]![0]);
      runToEnd(e);
      expect(e.finish()).toBe(0);
      expect(digestsOf(dfs)).toEqual(whole);
      first = undefined;
      gcNow();
    }, 300_000);
  });
}

suite('Latin Modern', '', 40, [
  [3, 20],
  [30, 31],
  [1, 60],
]);
suite('fontspec, EB Garamond, unicode-math', GARAMOND_PREAMBLE, 20, [
  [2, 12],
  [20, 21],
  [1, 28],
]);
