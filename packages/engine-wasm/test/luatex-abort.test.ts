/**
 * M9, Stage A gate 6: an endless loop in LuaLaTeX is aborted by `poll` within the limit, and the
 * instance works again after a restore (docs/04-engine-abi.md §3). Two loops:
 *
 *  - TeX: `\def\a{\a}\a` never reaches a quiescent point; patch 0003's poll in macro_call ends it,
 *    as in pdfTeX (abort.test.ts);
 *  - Lua: `\directlua{while true do end}` expands no macro either. Patch 0003 gives the Lua state a
 *    count hook (LUA_MASKCOUNT, every 100,000 virtual-machine instructions) that calls the same
 *    tf_poll import; the host's poll throws from inside the hook, and the exception unwinds through
 *    luaV_execute and every C frame below it to Engine.run (Emscripten's invoke_* wrappers rethrow
 *    anything that is not a longjmp, so Lua's error handling -- pcall, lua_pcall -- never sees it).
 *
 * The host aborts once the slice has run longer than the limit (the design's 5 s watchdog; 300 ms
 * here). The checkpoint restored afterwards is the line boundary before the loop's line, which an
 * edit removing the loop leaves valid: the aborted instance then finishes the edited document with
 * the stock program's bytes.
 *
 * Also checked: a document cannot take the hook away. Unless shell escape is unrestricted or
 * --luadebug is given (neither is, here), luatex-core.lua strips Lua's debug library down to
 * debug.traceback, so debug.sethook is not there.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineAbortError } from '../src/index.ts';
import { checkpoint, fixture, restore } from './helpers.ts';
import {
  compareRuns,
  ensureLuaVar,
  gcNow,
  haveLuaEngine,
  haveLuaReference,
  lockLuaTests,
  LUA_LOCK_WAIT_MS,
  luaArgs,
  LUAVAR,
  MANIFEST,
  newLuaEngine,
  newLuaFs,
  runLuaWhole,
  runStockLua,
  unlockLuaTests,
  walkDisk,
} from './luatex-helpers.ts';
import type { Engine } from '../src/index.ts';

const LIMIT_MS = 300;
const LOOP_LINE = 5;
const TEX_LOOP = '\\def\\a{\\a}\\a';
const LOOPS: Record<string, string> = {
  'TeX: \\def\\a{\\a}\\a': TEX_LOOP,
  'Lua: \\directlua{while true do end}': '\\directlua{while true do end}',
  'Lua, inside pcall in a coroutine': '\\directlua{coroutine.wrap(function() pcall(function() local n = 0 while true do n = n + 1 end end) end)()}',
};

function runToEnd(e: Engine): void {
  for (;;) {
    const r = e.run(1 << 20);
    e.ctl.event = 0;
    if (r === 'end') return;
  }
}


// One LuaTeX test file at a time, whatever the runner's parallelism (luatex-helpers.ts).
beforeAll(lockLuaTests, LUA_LOCK_WAIT_MS);
afterAll(unlockLuaTests);
describe.skipIf(!haveLuaEngine || !haveLuaReference)('LuaTeX abort by poll', () => {
  let vin: Map<string, Uint8Array>;
  beforeAll(async () => {
    await ensureLuaVar();
    vin = walkDisk(LUAVAR);
    vin.delete(MANIFEST);
  }, 600_000);

  for (const [name, loop] of Object.entries(LOOPS)) {
    test(`${name} is aborted within ${LIMIT_MS} ms, and the instance is usable after a restore`, async () => {
      const doc = fixture('loop.tex').replace(TEX_LOOP, loop);
      expect(doc.split('\n')[LOOP_LINE - 1]).toBe(loop);
      const dfs = newLuaFs({ 'doc.tex': doc });
      let sliceStart = Number.POSITIVE_INFINITY;   // no limit until the loop is entered
      let polls = 0;
      let lastPoll = 0;
      let maxGap = 0;
      const e = await newLuaEngine(dfs, {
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
      e.boot(luaArgs());

      // Find the boundary before the loop's line and checkpoint there.
      e.ctl.watch = 1;
      for (;;) {
        expect(e.run(1 << 20)).toBe('yield');
        e.ctl.event = 0;
        if (e.ctl.reason === 'line' && e.ctl.lineNumber === LOOP_LINE && dfs.pathOf(e.ctl.lineHandle) === '/p/doc.tex') break;
      }
      const cp = checkpoint(e, dfs);
      e.ctl.watch = 0;

      // Into the loop. (Gaps between polls are measured from here: before it, boot and loading
      // packages and fonts have stretches of 20-30 ms without a macro call or 100,000 Lua instructions.)
      polls = 0;
      lastPoll = 0;
      maxGap = 0;
      sliceStart = performance.now();
      let caught: unknown;
      try {
        e.run(1 << 20);
      } catch (x) {
        caught = x;
      }
      const elapsed = performance.now() - sliceStart;
      sliceStart = Number.POSITIVE_INFINITY;   // the watchdog is per slice: the runs below are new slices
      expect(caught).toBeInstanceOf(EngineAbortError);
      expect((caught as EngineAbortError).why).toBe('poll');
      expect(elapsed).toBeGreaterThanOrEqual(LIMIT_MS);
      expect(elapsed).toBeLessThan(LIMIT_MS + 50);
      expect(polls).toBeGreaterThan(10);
      expect(maxGap).toBeLessThan(20);
      console.log(`${name}: aborted ${elapsed.toFixed(1)} ms after the slice began; ${polls} polls, largest gap ${maxGap.toFixed(2)} ms`);

      // An aborted instance refuses to run until it is restored.
      expect(() => e.run(1000)).toThrow(/aborted/);

      // The edit that removes the loop leaves the checkpoint valid. Restore into the same instance.
      const fixed = doc.replace(loop, 'No loop here any more.');
      dfs.setFile('/p/doc.tex', fixed);
      restore(e, dfs, cp);
      runToEnd(e);
      expect(e.finish()).toBe(0);
      const clean = await runStockLua({ 'doc.tex': fixed }, undefined, vin);
      expect(compareRuns(dfs.contents('/p'), clean.outputs).bad).toEqual([]);
      gcNow();
    }, 120_000);
  }

  test('a document cannot remove the count hook: there is no debug library', async () => {
    const doc = '\\documentclass{article}\\begin{document}debug.sethook is \\directlua{tex.sprint(type(debug.sethook))}.\\end{document}\n';
    const r = await runLuaWhole({ 'doc.tex': doc }, 0);
    expect(r.status).toBe(0);
    const s = await runStockLua({ 'doc.tex': doc }, undefined, vin);
    expect(compareRuns(r.outputs, s.outputs).bad).toEqual([]);
    // The text is in the PDF's content stream (compressed); the log has no copy, so ask Lua directly.
    // Without --luadebug, luatex-core.lua leaves the debug library only traceback.
    const probe =
      '\\directlua{local s = "" for k in pairs(debug) do s = s .. k .. " " end texio.write_nl("term and log", "TFPROBE debug: " .. s .. "sethook: " .. type(debug.sethook))}\\csname @@end\\endcsname\n';
    const p = await runLuaWhole({ 'doc.tex': probe }, 0);
    expect(new TextDecoder().decode(p.outputs.get('doc.log'))).toContain('TFPROBE debug: traceback sethook: nil');
    gcNow();
  });
});
