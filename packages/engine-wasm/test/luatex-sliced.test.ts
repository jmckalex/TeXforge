/**
 * M9, Stage A gate 2: a LuaLaTeX run in slices -- main_control returning to the host at a quiescent
 * point every `countdown` points and entered again (docs/04-engine-abi.md §2) -- writes the same
 * bytes as the run in one piece, for countdowns 1, 7, 997 and 100,000, on the three test documents
 * and a small copy of the spike's.
 *
 * "The same bytes": every file in /p and everything written to /v (the luaotfload cache), against
 * tfluatex run whole with the same hooks; luatex-parity.test.ts shows the whole run is the stock
 * program's. Countdown 1 asks for a yield at every quiescent point, so it covers every place a
 * yield can happen.
 *
 * The fourth document (the spike's, small) runs a nested main loop from Lua in every section
 * (tex.runtoks). In LuaTeX that loop is local_control's own copy of the main loop, not
 * main_control, so its iterations are not quiescent points at all: no yield can happen with Lua or
 * a local loop on the C stack, and the nesting guard (local_level + an active Lua frame) never
 * fires. At countdown 1 every quiescent point is therefore a yield: slices = points + 1, which the
 * test checks.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { TfMode } from '../src/index.ts';
import type { Files } from './helpers.ts';
import {
  digestMap,
  directluaDoc,
  ensureLuaVar,
  garamondDoc,
  gcNow,
  haveLuaEngine,
  haveLuaReference,
  lmDoc,
  lockLuaTests,
  LUA_LOCK_WAIT_MS,
  runLuaSliced,
  runLuaWhole,
  spikeLuaDoc,
  unlockLuaTests,
} from './luatex-helpers.ts';

const MODE = TfMode.SLICED | TfMode.LINES | TfMode.CLOCK | TfMode.DIAG;
const DOCS: Record<string, () => Files> = {
  '\\directlua writing and reading a file': () => ({ 'doc.tex': directluaDoc() }),
  'Latin Modern': () => ({ 'doc.tex': lmDoc(6) }),
  'fontspec, EB Garamond, unicode-math': () => ({ 'doc.tex': garamondDoc(6) }),
  'nested main loops run from Lua (tex.runtoks)': () => ({ 'doc.tex': spikeLuaDoc(4) }),
};


// One LuaTeX test file at a time, whatever the runner's parallelism (luatex-helpers.ts).
beforeAll(lockLuaTests, LUA_LOCK_WAIT_MS);
afterAll(unlockLuaTests);
describe.skipIf(!haveLuaEngine || !haveLuaReference)('LuaLaTeX sliced = whole', () => {
  beforeAll(async () => {
    await ensureLuaVar();
  }, 600_000);

  for (const [name, files] of Object.entries(DOCS)) {
    describe(name, () => {
      let whole: { p: Record<string, string>; v: Record<string, string>; ms: number };
      beforeAll(async () => {
        const t0 = performance.now();
        const r = await runLuaWhole(files(), MODE & ~TfMode.SLICED);
        expect(r.status).toBe(0);
        whole = { p: digestMap(r.outputs), v: digestMap(r.v), ms: performance.now() - t0 };
        gcNow();
      }, 120_000);

      for (const countdown of [1, 7, 997, 100_000]) {
        test(`countdown ${countdown}`, async () => {
          const t0 = performance.now();
          const r = await runLuaSliced(files(), countdown, { mode: MODE });
          const ms = performance.now() - t0;
          expect(r.status).toBe(0);
          expect(digestMap(r.outputs)).toEqual(whole.p);
          expect(digestMap(r.v)).toEqual(whole.v);
          // Every slice but the last ended by a yield; at least clock/countdown of them (more where events cut slices short).
          expect(r.slices).toBeGreaterThan(Number(r.clock / BigInt(countdown)));
          if (countdown === 1) expect(r.slices).toBe(Number(r.clock) + 1);
          console.log(
            `${name}, countdown ${countdown}: ${r.slices} slices, ${r.clock} quiescent points, ${r.pages} pages; ` +
              `${ms.toFixed(0)} ms sliced, ${whole.ms.toFixed(0)} ms whole`,
          );
          gcNow();
        }, 300_000);
      }
    });
  }
});
