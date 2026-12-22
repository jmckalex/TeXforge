/**
 * Patch 0015 in tfluatex: as size-asker.test.ts, for LuaLaTeX, where expl3's \tex_filesize:D is
 * a Lua function that calls lfs.attributes(file, "size").
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { KNOWN_KERNELS, kernelOf, parseSizeRequest } from '../src/index.ts';
import type { SizeRequest, SizeVerdict } from '../src/index.ts';
import { runToEnd } from './helpers.ts';
import {
  ensureLuaVar,
  gcNow,
  haveLuaEngine,
  haveLuaReference,
  lockLuaTests,
  LUA_LOCK_WAIT_MS,
  luaArgs,
  newLuaEngine,
  newLuaFs,
  unlockLuaTests,
} from './luatex-helpers.ts';

const DOC = String.raw`\documentclass{article}
\begin{document}
\input{chap}
\input{chap.tex}
\IfFileExists{chap}{}{}
\directlua{texio.write_nl("[size " .. lfs.attributes("chap.tex", "size") .. "]")}
\end{document}
`;

beforeAll(lockLuaTests, LUA_LOCK_WAIT_MS);
afterAll(unlockLuaTests);
describe.skipIf(!haveLuaEngine || !haveLuaReference)('0015: who asked for a size (LuaTeX)', () => {
  beforeAll(async () => {
    await ensureLuaVar();
  }, LUA_LOCK_WAIT_MS);

  test('LuaLaTeX’s lookups of chap (chap, then chap.tex) are digits; lfs.attributes called directly is a stat of the size (0061)', async () => {
    const dfs = newLuaFs({ 'doc.tex': DOC, 'chap.tex': 'Hello.\n' });
    const seen: { r: SizeRequest | null; v: SizeVerdict }[] = [];
    const e = await newLuaEngine(dfs, { onSizeRequest: (text, v) => seen.push({ r: parseSizeRequest(text), v }) });
    e.boot(luaArgs());
    runToEnd(e);
    expect(e.finish()).toBe(0);
    expect(new TextDecoder().decode(dfs.contents('/p').get('doc.log'))).toContain('[size 7]');
    const first = seen.find((s) => s.r?.asked === 'chap');
    expect(first?.r).toBeTruthy();
    if (first!.v === 0) console.log(`luatex kernel (KNOWN_KERNELS has ${KNOWN_KERNELS.luatex.length}):`, JSON.stringify(kernelOf(first!.r!, 'lualatex.fmt')));
    expect(first!.v).toBe(1);
    // As in pdfTeX: two lookups, each chap then chap.tex. \directlua's own call has no name two
    // levels up (its chunk is level 2) and a hash that is not filesize's.
    const asked = seen.filter((s) => s.r?.found.endsWith('chap.tex')).map((s) => `${s.r?.asked}:${s.v}`);
    expect(asked).toEqual(['chap:1', 'chap.tex:2', 'chap:1', 'chap.tex:2', ':0']);
    const chap = dfs.stats.filter((s) => s.path === '/p/chap.tex' && s.reason !== 'probe').map((s) => s.reason);
    expect(chap).toEqual(['digits', 'digits', 'digits', 'digits', 'size']);
    const others = seen.filter((s) => s.r && /\.(cls|clo|sty|def)$/.test(s.r.asked));
    expect(others.length).toBeGreaterThan(2);
    expect(others.every((s) => s.v === 1)).toBe(true);
    gcNow();
  }, 600_000);

  test('no narrowing while \\tracingmacros is positive; tex.show_context() after a lookup stats it again, for its size', async () => {
    // As in size-asker.test.ts: chap's lookups are traced (the log shows #2<-7), so full;
    // other's are narrowed. third's lookup is narrowed, then tex.show_context() runs in the same
    // \edef, before any command: the engine stats third.tex again, in full, before it prints.
    const doc = String.raw`\documentclass{article}
\begin{document}
\tracingmacros=1 \IfFileExists{chap}{}{}\tracingmacros=0
\IfFileExists{other}{}{}
\ExplSyntaxOn \edef\x{\file_full_name:n{third}\directlua{tex.show_context()}} \ExplSyntaxOff x
\end{document}
`;
    const dfs = newLuaFs({ 'doc.tex': doc, 'chap.tex': 'Hello.\n', 'other.tex': 'Hello.\n', 'third.tex': 'Hello.\n' });
    const seen: { r: SizeRequest | null; v: SizeVerdict }[] = [];
    const e = await newLuaEngine(dfs, { onSizeRequest: (text, v) => seen.push({ r: parseSizeRequest(text), v }) });
    e.boot(luaArgs());
    runToEnd(e);
    expect(e.finish()).toBe(1);   // tracing to the log only: history is warning_issued
    expect(new TextDecoder().decode(dfs.contents('/p').get('doc.log'))).toMatch(/^#2<-7$/m);
    const reasons = (f: string) => dfs.stats.filter((s) => s.path === `/p/${f}` && s.reason !== 'probe').map((s) => s.reason);
    expect(reasons('chap.tex')).toEqual(['size', 'size', 'size', 'size']);
    expect(reasons('other.tex')).toEqual(['digits', 'digits', 'digits', 'digits']);
    expect(reasons('third.tex')).toEqual(['digits', 'digits', 'size', 'size']);
    const asked = seen.map((s) => `${s.r?.asked}:${s.v}`).filter((s) => /^(chap|other|third)/.test(s));
    expect(asked).toEqual(['other:1', 'other.tex:2', 'other:1', 'other.tex:2', 'third:1', 'third.tex:2']);
    gcNow();
  }, 600_000);
});
