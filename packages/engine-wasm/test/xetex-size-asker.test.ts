/**
 * Patch 0015 in tfxetex, as size-asker.test.ts tests it in tfpdftex: LaTeX's file lookups
 * describe their size requests, the known kernel is recognised, and those stats are served with
 * reason 'digits'; a size the document asks for itself (\filesize) stays a full stat. If the
 * kernel table (size-readers.ts) does not know the format, the first test prints the kernel this
 * format shows, to be added there.
 */
import { describe, expect, test } from 'vitest';
import { KNOWN_KERNELS, kernelOf, parseSizeRequest } from '../src/index.ts';
import type { SizeRequest, SizeVerdict } from '../src/index.ts';
import { runToEnd } from './helpers.ts';
import { haveXeEngine, haveXeReference, newXeEngine, newXeFs, xeArgs } from './xetex-helpers.ts';

const DOC = String.raw`\documentclass{article}
\begin{document}
\input{chap}
\input{chap.tex}
\IfFileExists{chap}{}{}
\message{[size \filesize{chap.tex}]}
\end{document}
`;

async function run(sizeReaders = true, doc = DOC, status = 0) {
  const dfs = newXeFs({ 'doc.tex': doc, 'chap.tex': 'Hello.\n', 'other.tex': 'Hello.\n' });
  const seen: { r: SizeRequest | null; v: SizeVerdict }[] = [];
  const e = await newXeEngine(dfs, { sizeReaders, onSizeRequest: (text, v) => seen.push({ r: parseSizeRequest(text), v }) });
  e.boot(xeArgs());
  runToEnd(e);
  expect(e.finish()).toBe(status);
  const log = new TextDecoder().decode(dfs.contents('/p').get('doc.log'));
  const chap = dfs.stats.filter((s) => s.path === '/p/chap.tex' && s.reason !== 'probe').map((s) => s.reason);
  const other = dfs.stats.filter((s) => s.path === '/p/other.tex' && s.reason !== 'probe').map((s) => s.reason);
  return { seen, log, chap, other, counts: e.sizeCounts, dfs };
}

describe.skipIf(!haveXeEngine || !haveXeReference)('0015: who asked for a size (XeTeX)', () => {
  test('LaTeX’s lookups of chap (chap, then chap.tex) are digits; \\filesize itself is a stat of the size (0061)', async () => {
    const { seen, log, chap } = await run();
    expect(log).toContain('[size 7]');
    const first = seen.find((s) => s.r?.asked === 'chap');
    expect(first?.r).toBeTruthy();
    if (first!.v === 0) console.log(`xetex kernel (KNOWN_KERNELS has ${KNOWN_KERNELS.xetex.length}):`, JSON.stringify(kernelOf(first!.r!, 'xelatex.fmt')));
    expect(first!.v).toBe(1);
    // LaTeX looks chap up twice (its file hooks, then \IfFileExists in \input), each time chap,
    // then chap.tex; \input{chap.tex} finds it seen. The last request is \filesize's own.
    const asked = seen.map((s) => `${s.r?.asked}:${s.v}`).filter((s) => s.startsWith('chap'));
    expect(asked).toEqual(['chap:1', 'chap.tex:2', 'chap:1', 'chap.tex:2', 'chap.tex:0']);
    expect(chap).toEqual(['digits', 'digits', 'digits', 'digits', 'size']);
    // Every class and package file LaTeX loaded was looked up the same way.
    const others = seen.filter((s) => s.r && /\.(cls|clo|sty|def)$/.test(s.r.asked));
    expect(others.length).toBeGreaterThan(2);
    expect(others.every((s) => s.v === 1)).toBe(true);
  });

  test('while \\tracingmacros is positive the host is not asked: the log shows the size', async () => {
    // macro_call prints the size as an argument (#2<-7): chap's stats (\IfFileExists looks it up
    // twice, each time chap, then chap.tex) are full, chap.tex's not narrowed by rule 2 after chap's.
    // other's lookups, after \tracingmacros=0, are narrowed again. (Tracing to the log only sets history to
    // warning_issued: status 1.)
    const doc = String.raw`\documentclass{article}
\begin{document}
\tracingmacros=1 \IfFileExists{chap}{}{}\tracingmacros=0
\IfFileExists{other}{}{}x
\end{document}
`;
    const { seen, log, chap, other } = await run(true, doc, 1);
    expect(log).toMatch(/^#2<-7$/m);
    expect(chap).toEqual(['size', 'size', 'size', 'size']);
    expect(other).toEqual(['digits', 'digits', 'digits', 'digits']);
    const asked = seen.map((s) => `${s.r?.asked}:${s.v}`).filter((s) => /^(chap|other)/.test(s));
    expect(asked).toEqual(['other:1', 'other.tex:2', 'other:1', 'other.tex:2']);
  });

  test('an error’s context before the next command stats a narrowed file again, for its size', async () => {
    // The undefined \tfnosuch is an error in the \edef that made the lookup, before any command:
    // show_context could print the digits, so the engine stats chap.tex (found for chap and for
    // chap.tex) in full first.
    const doc = String.raw`\documentclass{article}
\begin{document}
\ExplSyntaxOn \edef\x{\file_full_name:n{chap}\tfnosuch} \ExplSyntaxOff x
\end{document}
`;
    const dfs = newXeFs({ 'doc.tex': doc, 'chap.tex': 'Hello.\n' });
    const e = await newXeEngine(dfs, {});
    e.boot(xeArgs());
    runToEnd(e);
    e.finish();
    const log = new TextDecoder().decode(dfs.contents('/p').get('doc.log'));
    expect(log).toContain('Undefined control sequence');
    const chap = dfs.stats.filter((s) => s.path === '/p/chap.tex' && s.reason !== 'probe').map((s) => s.reason);
    expect(chap).toEqual(['digits', 'digits', 'size', 'size']);
  });

  test('with sizeReaders off, every size is a stat of the size, as before the patch', async () => {
    const { chap, counts } = await run(false);
    expect(chap).toEqual(['size', 'size', 'size', 'size', 'size']);
    expect(counts[1] + counts[2]).toBe(0);
  });
});
