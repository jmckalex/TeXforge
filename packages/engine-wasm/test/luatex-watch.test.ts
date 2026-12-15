/**
 * M9, Stage A gate 5: `watch` in tfluatex (docs/04-engine-abi.md §2.3). Stopping at the boundary
 * before line n of an \input file stops with line_no = n and nothing of line n consumed. The LuaTeX
 * version of watch.test.ts, on its fixtures (watch.tex inputs chapter.tex), run by LuaLaTeX.
 *
 * "Nothing consumed" is checked two ways: the VFS has handed out exactly lines 1..n-1 of the file
 * (its frontier is the offset of line n), and a checkpoint taken there is valid for an edit to
 * line n: restored after the edit, the run finishes with the same bytes as the stock program's
 * clean run of the edited files.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { DirFs, Engine } from '../src/index.ts';
import type { Files, Outputs } from './helpers.ts';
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
  runStockLua,
  unlockLuaTests,
  walkDisk,
} from './luatex-helpers.ts';

const N = 8;   // "The fifth sentence is the line the test stops before."

/** Run with watch on until the boundary before line `n` of `path`. Returns the boundaries passed. */
function runToLine(e: Engine, dfs: DirFs, path: string, n: number): { path: string; line: number }[] {
  const seen: { path: string; line: number }[] = [];
  e.ctl.watch = 1;
  for (;;) {
    const r = e.run(1 << 20);
    e.ctl.event = 0;
    if (r === 'end') throw new Error(`no boundary before line ${n} of ${path}`);
    if (e.ctl.reason !== 'line') continue;
    const p = dfs.pathOf(e.ctl.lineHandle) ?? '?';
    seen.push({ path: p, line: e.ctl.lineNumber });
    if (p === path && e.ctl.lineNumber === n) return seen;
  }
}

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
describe.skipIf(!haveLuaEngine || !haveLuaReference)('LuaTeX watch', () => {
  let files: Files;
  let ref: Outputs;
  let vin: Map<string, Uint8Array>;
  beforeAll(async () => {
    await ensureLuaVar();
    vin = walkDisk(LUAVAR);
    vin.delete(MANIFEST);
    const doc: Files = { 'doc.tex': fixture('watch.tex'), 'chapter.tex': fixture('chapter.tex') };
    const first = await runStockLua(doc, undefined, vin);
    files = { ...doc, 'doc.aux': first.outputs.get('doc.aux')! };
    ref = (await runStockLua(files, undefined, vin)).outputs;
  }, 600_000);

  test(`stops at the boundary before line ${N} of the \\input file, with nothing of it read`, async () => {
    const dfs = newLuaFs(files);
    const e = await newLuaEngine(dfs);
    e.boot(luaArgs());
    const seen = runToLine(e, dfs, '/p/chapter.tex', N);

    expect(e.ctl.reason).toBe('line');
    expect(e.ctl.lineNumber).toBe(N);
    expect(dfs.pathOf(e.ctl.lineHandle)).toBe('/p/chapter.tex');
    // Boundaries of chapter.tex came in order, one per line, up to line N.
    const inChapter = seen.filter((s) => s.path === '/p/chapter.tex').map((s) => s.line);
    expect(inChapter).toEqual([...inChapter].sort((a, b) => a - b));
    expect(new Set(inChapter).size).toBe(inChapter.length);
    expect(inChapter.at(-1)).toBe(N);

    const chapter = new TextEncoder().encode(files['chapter.tex'] as string);
    const lineStarts = [0];
    chapter.forEach((b, i) => b === 10 && lineStarts.push(i + 1));
    const handed = dfs.linesOf('/p/chapter.tex');
    expect(handed).toHaveLength(N - 1);
    expect(handed.at(-1)!.end).toBe(lineStarts[N - 1]);

    // Not stopping changes nothing.
    e.ctl.watch = 0;
    runToEnd(e);
    expect(e.finish()).toBe(0);
    expect(compareRuns(dfs.contents('/p'), ref).bad).toEqual([]);
    gcNow();
  });

  test(`a checkpoint there is valid for an edit to line ${N}`, async () => {
    const dfs = newLuaFs(files);
    const e = await newLuaEngine(dfs);
    e.boot(luaArgs());
    runToLine(e, dfs, '/p/chapter.tex', N);
    const cp = checkpoint(e, dfs);
    e.ctl.watch = 0;
    runToEnd(e);   // the original continuation, then thrown away

    const lines = (files['chapter.tex'] as string).split('\n');
    lines[N - 1] = 'An edited fifth line, much longer than the original, so that the paragraph is broken differently and \\emph{everything} after it moves.';
    const edited = { ...files, 'chapter.tex': lines.join('\n') };
    dfs.setFile('/p/chapter.tex', edited['chapter.tex']);

    restore(e, dfs, cp);
    expect(e.ctl.lineNumber).toBe(N);
    runToEnd(e);
    expect(e.finish()).toBe(0);
    const clean = await runStockLua(edited, undefined, vin);
    expect(compareRuns(dfs.contents('/p'), clean.outputs).bad).toEqual([]);
    expect(compareRuns(clean.outputs, ref).bad).not.toEqual([]);
    gcNow();
  });
});
