/**
 * Patches 0018 (inject) and 0019 (uses) on tfxetex: docs/04 §2.5, §2.6; the cases are in
 * aux-hooks-cases.ts, as for pdfTeX and LuaTeX. XeTeX's own: names made of characters beyond
 * ASCII are recorded as UTF-8, and injected UTF-8 letters make control words, as XeLaTeX reads
 * them.
 */
import { describe, expect, test } from 'vitest';
import { defineAuxHookTests, finish, start } from './aux-hooks-cases.ts';
import { haveXeEngine, haveXeReference } from './xetex-helpers.ts';

describe.skipIf(!haveXeEngine || !haveXeReference)('0018 inject and 0019 uses (XeTeX)', () => {
  defineAuxHookTests('xetex', 300_000);
});

describe.skipIf(!haveXeEngine || !haveXeReference)('0018 and 0019, what XeTeX adds', () => {
  const DOC = String.raw`\documentclass{article}
\begin{document}
A\ifcsname tfmark@a\endcsname\fi\relax\ B
\csname r@café\endcsname \csname r@𝔸x\endcsname \ifcsname r@ü\endcsname\fi
\end{document}
`;
  test('uses: names beyond ASCII (and beyond the BMP) are recorded as UTF-8', async () => {
    const r = await start('xetex', { 'doc.tex': DOC });
    r.e.setUsePrefixes(['r@']);
    expect(finish(r).uses.map((u) => u.name)).toEqual(['r@café', 'r@𝔸x', 'r@ü']);
  }, 120_000);

  test('inject: UTF-8 letters make control words; one character beyond the BMP is a name', async () => {
    const r = await start('xetex', { 'doc.tex': DOC });
    r.e.setUsePrefixes(['tfmark@']);
    for (;;) {
      r.e.run(1);
      if (r.e.takeUses().uses.length) break;
    }
    const text =
      '\\gdef\\caféz{OK}\\expandafter\\gdef\\csname 𝔸\\endcsname{BIG}\\gdef\\é{ONE}' +
      '\\message{[\\expandafter\\meaning\\csname caféz\\endcsname][\\expandafter\\meaning\\csname 𝔸\\endcsname][\\meaning\\𝔸][\\meaning\\é]}';
    expect(r.e.inject(text)).toBe('ok');
    const log = new TextDecoder().decode(finish(r).outputs.get('doc.log'));
    expect(log).toContain('[macro:->OK][macro:->BIG][macro:->BIG][macro:->ONE]');
  }, 120_000);
});
