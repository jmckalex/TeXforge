/**
 * Patches 0018 (inject) and 0019 (uses) on tfluatex: docs/04 §2.5, §2.6; the cases are in
 * aux-hooks-cases.ts, as for pdfTeX.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { defineAuxHookTests, finish, start } from './aux-hooks-cases.ts';
import { ensureLuaVar, gcNow, haveLuaEngine, haveLuaReference, lockLuaTests, LUA_LOCK_WAIT_MS, unlockLuaTests } from './luatex-helpers.ts';

beforeAll(lockLuaTests, LUA_LOCK_WAIT_MS);
afterAll(unlockLuaTests);
describe.skipIf(!haveLuaEngine || !haveLuaReference)('0018 inject and 0019 uses (LuaTeX)', () => {
  beforeAll(async () => {
    await ensureLuaVar();
  }, LUA_LOCK_WAIT_MS);
  defineAuxHookTests('luatex', 300_000);
});

describe.skipIf(!haveLuaEngine || !haveLuaReference)('0018 and 0019, what only LuaTeX has', () => {
  const DOC = String.raw`\documentclass{article}
\begin{document}
A\ifcsname tfmark@a\endcsname\fi\relax\ B
\begincsname r@one\endcsname
\directlua{token.get_macro('r@two'); token.get_meaning('r@three'); token.create('r@four'); token.is_defined('r@five'); token.set_macro('r@six', 'x')}
\end{document}
`;
  test('uses: \\begincsname and Lua’s by-name functions are recorded', async () => {
    const r = await start('luatex', { 'doc.tex': DOC });
    r.e.setUsePrefixes(['r@']);
    const names = finish(r).uses.map((u) => u.name);
    expect(names).toEqual(['r@one', 'r@two', 'r@three', 'r@four', 'r@five', 'r@six']);
    gcNow();
  }, 120_000);

  test('inject: UTF-8 letters make control words, as LuaLaTeX reads them', async () => {
    const r = await start('luatex', { 'doc.tex': DOC });
    r.e.setUsePrefixes(['tfmark@']);
    for (;;) {
      r.e.run(1);
      if (r.e.takeUses().uses.length) break;
    }
    expect(r.e.inject('\\gdef\\caféz{OK}\\message{[\\expandafter\\meaning\\csname caféz\\endcsname]}')).toBe('ok');
    const log = new TextDecoder().decode(finish(r).outputs.get('doc.log'));
    expect(log).toContain('[macro:->OK]');
    gcNow();
  }, 120_000);
});
