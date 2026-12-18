/**
 * Patches 0018 (inject) and 0019 (uses), docs/04 §2.5 and §2.6: the tests, written once for every
 * engine (aux-hooks.test.ts runs them on tfpdftex, luatex-aux-hooks.test.ts on tfluatex,
 * xetex-aux-hooks.test.ts on tfxetex).
 *
 * The documents mark the points the tests pause at with `\ifcsname tfmark@<name>\endcsname\fi`,
 * which expands to nothing (and enters no name in the hash), followed by \relax, so that the step
 * that expands it ends there (TeX's character loop would otherwise run on past it). A first run with the prefix
 * `tfmark@` finds the clock of each marker from 0019's records; a run then pauses at the quiescent
 * point after it, which is inside the construct the marker sits in. Verbatim text cannot hold a
 * marker: that pause is half-way between a marker before the environment and one after it.
 *
 * What is injected is what the session would inject: the .aux lines, read as \begin{document}
 * reads them (`auxPayload`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import type { Engine } from '../src/index.ts';
import { DirFs, TF_MODE_DEFAULT } from '../src/index.ts';
import type { Files, Outputs } from './helpers.ts';
import { ROOT, checkpoint, latexArgs, newEngine, newFs, restore, sha } from './helpers.ts';
import { gcNow, luaArgs, newLuaEngine, newLuaFs } from './luatex-helpers.ts';
import { newXeEngine, newXeFs, xeArgs } from './xetex-helpers.ts';

export type Kind = 'pdftex' | 'luatex' | 'xetex';

const BQ = '\u0060';
const dec = new TextDecoder();

/**
 * The session's payload for .aux lines (docs/04 §2.5, "What to inject"). \begin{document} reads
 * the .aux in a group with \@writefile gobbled and \@newl@bel alive; after it, \@onlypreamble has
 * made \@newl@bel an error. So the lines are read in a group that gives \@newl@bel the kernel's
 * definition again, inside a box that is thrown away, so that neither the braces of
 * \@newl@bel (an empty atom in math mode) nor the spaces of line ends (glue in horizontal mode)
 * reach the page, whatever mode the engine is paused in.
 */
export function auxPayload(lines: string): string {
  return (
    '\\begingroup\\setbox0\\hbox{\\let\\@writefile\\@gobbletwo' +
    '\\def\\@newl@bel#1#2#3{{\\@ifundefined{#1@#2}\\relax{\\gdef\\@multiplelabels{' +
    '\\@latex@warning@no@line{There were multiply-defined labels}}' +
    `\\@latex@warning@no@line{Label ${BQ}#2' multiply defined}}\\global\\@namedef{#1@#2}{#3}}}%\n` +
    lines +
    '\n}\\endgroup'
  );
}

/** The document of the inject tests: the constructs with their markers first, then every reference. */
export function injectDoc(hyperref: boolean): string {
  const vb = Array.from({ length: 8 }, (_, i) => `verbatim line ${i + 1} with  two  spaces & $ # { } % \\relax`).join('\n');
  return String.raw`\documentclass{article}
\usepackage[authoryear,round]{natbib}
${hyperref ? '\\usepackage{hyperref}' : ''}
\begin{document}
\section{Intro}\label{x}
\ifcsname tfmark@para\endcsname\fi\par
Some text to begin with.
\begin{quote}A quoted {\itshape group \ifcsname tfmark@group\endcsname\fi\relax here} done.\end{quote}
Math $\ifcsname tfmark@math\endcsname\fi\relax -b + c^2$ inline.
\begin{tabular}{ll} a & b \ifcsname tfmark@tab\endcsname\fi\relax c\\ d & e\\ \end{tabular}
Text\footnote{A note \ifcsname tfmark@foot\endcsname\fi\relax with words.} more.
\ifcsname tfmark@vb\endcsname\fi
\begin{verbatim}
${vb}
\end{verbatim}
\ifcsname tfmark@ve\endcsname\fi
See Section~\ref{x} on page~\pageref{x}, and \citep{k}; also \ref{v} and \ref{z}.
\begin{thebibliography}{1}
\bibitem[Smith(2020)]{k} J. Smith. \emph{A Book}. 2020.
\end{thebibliography}
\end{document}
`;
}

/** A label value with a tie, math, an accented letter in UTF-8 and a \protect'ed command. */
export const V_LINE = '\\newlabel{v}{{A~$x^2$ caf\u00e9 \\protect \\textbf {b}}{3}{}{}{}}';

/** Injected to see where a pause is: mode, the catcode of space, the innermost group's type and the nesting. */
const WHERE =
  '\\message{[where mode=\\ifmmode m\\else\\ifhmode h\\else v\\fi\\fi\\space cat32=\\the\\catcode32 \\space ' +
  'group=\\the\\currentgrouptype\\space level=\\the\\currentgrouplevel]}';
const WHERE_EXPECTED: Record<string, RegExp> = {
  para: /^mode=v cat32=10 group=0 level=0$/,   // vertical mode, outside any group: before the paragraph
  group: /^mode=h cat32=10 group=1 level=2$/,   // {\itshape ...} inside the quote environment
  math: /^mode=m cat32=10 group=15 level=1$/,   // math shift group, at the formula's start: an empty atom there would make the - binary
  tab: /^mode=h cat32=10 group=1 level=7$/,   // the cell's own group, inside the alignment (level 6 and up)
  foot: /^mode=h cat32=10 group=14 level=2$/,   // \color@begingroup inside the footnote's \insert group
  verbatim: /^mode=h cat32=13 /,   // \obeyspaces: inside verbatim
};

// ---------------------------------------------------------------- running

export interface Run {
  e: Engine;
  dfs: DirFs;
}

export async function start(kind: Kind, files: Files, engineDir?: string): Promise<Run> {
  const dfs = kind === 'pdftex' ? newFs(files) : kind === 'luatex' ? newLuaFs(files) : newXeFs(files);
  const opts = { mode: TF_MODE_DEFAULT, ...(engineDir ? { engineDir } : {}) };
  const e = kind === 'pdftex' ? await newEngine(dfs, opts) : kind === 'luatex' ? await newLuaEngine(dfs, opts) : await newXeEngine(dfs, opts);
  e.boot(kind === 'pdftex' ? latexArgs() : kind === 'luatex' ? luaArgs() : xeArgs());
  return { e, dfs };
}

/** Run to the end, taking the records at each yield; the outputs and the records. */
export function finish(r: Run, countdown = 2048, take = true): { outputs: Outputs; uses: { clock: number; name: string }[]; clock: bigint } {
  const uses: { clock: number; name: string }[] = [];
  for (;;) {
    const s = r.e.run(countdown);
    r.e.ctl.event = 0;
    if (take) uses.push(...r.e.takeUses().uses);
    if (s === 'end') break;
  }
  r.e.finish();
  return { outputs: r.dfs.contents('/p'), uses, clock: r.e.ctl.clock };
}

/** Pause at exactly `target` (a quiescent point not yet reached). */
export function runToClock(e: Engine, target: bigint): void {
  while (e.ctl.clock < target) {
    const s = e.run(Number(target - e.ctl.clock));
    e.ctl.event = 0;
    if (s === 'end') throw new Error(`ended before clock ${target}`);
  }
  expect(e.ctl.clock).toBe(target);
}

/** The clock of each tfmark@ marker, from a whole run. */
export async function markerClocks(kind: Kind, files: Files): Promise<Map<string, number>> {
  const r = await start(kind, files);
  r.e.setUsePrefixes(['tfmark@']);
  const m = new Map<string, number>();
  for (const u of finish(r).uses) if (!m.has(u.name.slice(7))) m.set(u.name.slice(7), u.clock);
  return m;
}

/** Files of /p but the log and the source, as length and hash; the log's text. */
function outs(o: Outputs): { files: Record<string, string>; log: string } {
  const files: Record<string, string> = {};
  for (const [n, d] of o) if (n !== 'doc.log' && n !== 'doc.tex') files[n] = `${d.length}:${sha(d)}`;
  return { files, log: dec.decode(o.get('doc.log') ?? new Uint8Array()) };
}

/** The lines of an .aux: those of pass 1 with the label and citation lines taken out, and those lines. */
function splitAux(aux: string): { base: string; lines: string[] } {
  const all = aux.split('\n');
  const isLine = (l: string) => /^\\(newlabel\{x\}|bibcite\{k\})/.test(l);
  return { base: all.filter((l) => !isLine(l)).join('\n'), lines: all.filter(isLine) };
}

// ---------------------------------------------------------------- the tests

export function defineAuxHookTests(kind: Kind, timeout: number): void {
  for (const hyperref of [false, true]) {
    test(
      `inject equals read-at-start${hyperref ? ' (hyperref)' : ''}: pause before a paragraph, in a group, math, a tabular cell, a footnote, verbatim`,
      async () => {
        const doc = injectDoc(hyperref);
        // Pass 1 writes the .aux; A reads it with every line, B without the lines it gets injected.
        const p1 = finish(await start(kind, { 'doc.tex': doc }));
        const { base, lines } = splitAux(dec.decode(p1.outputs.get('doc.aux')));
        expect(lines.length).toBe(2);
        const injected = [...lines, V_LINE].join('\n');
        const filesA = { 'doc.tex': doc, 'doc.aux': base + '\n' + injected + '\n' };
        const filesB = { 'doc.tex': doc, 'doc.aux': base + '\n' };
        const a = finish(await start(kind, filesA));
        const outA = outs(a.outputs);
        expect(outA.log).not.toMatch(/Citation `k'|Reference `[xv]'/);
        gcNow();
        const marks = await markerClocks(kind, filesB);
        expect([...marks.keys()].sort()).toEqual(['foot', 'group', 'math', 'para', 'tab', 'vb', 've']);
        const pauses: [string, bigint][] = ['para', 'group', 'math', 'tab', 'foot'].map((m) => [m, BigInt(marks.get(m)! + 1)]);
        pauses.push(['verbatim', BigInt(Math.floor((marks.get('vb')! + marks.get('ve')!) / 2))]);
        for (const [what, at] of pauses) {
          // Where the pause is: e-TeX tells, through an injected \message.
          const w = await start(kind, filesB);
          runToClock(w.e, at);
          expect(w.e.inject(WHERE)).toBe('ok');
          const where = /\[where ([^\]]*)\]/.exec(outs(finish(w).outputs).log)?.[1];
          expect(where, what).toMatch(WHERE_EXPECTED[what]!);
          const b = await start(kind, filesB);
          runToClock(b.e, at);
          expect(b.e.inject(auxPayload(injected)), what).toBe('ok');
          const outB = outs(finish(b).outputs);
          expect(outB.files, `pages and files with the pause ${what === 'para' ? 'before the paragraph' : `in ${what}`}`).toEqual(outA.files);
          expect(outB.log).not.toMatch(/multiply defined|Citation `k'|Reference `[xv]'|Can be used only in preamble/);
          gcNow();
        }
      },
      timeout,
    );
  }

  const dist = path.join(ROOT, 'engines/dist');
  const distBuild = path.join(dist, `tf${kind}.json`);
  const distHasHooks = fs.existsSync(distBuild) && (JSON.parse(fs.readFileSync(distBuild, 'utf8')) as { patches?: string[] }).patches?.some((p) => p.includes('0018')) === true;
  test.skipIf(!fs.existsSync(distBuild) || distHasHooks)(
    'a build without the hooks (engines/dist today) fails clearly',
    async () => {
      const r = await start(kind, { 'doc.tex': '\\documentclass{article}\\begin{document}x\\end{document}\n' }, dist);
      expect(r.e.hasAuxHooks).toBe(false);
      expect(() => r.e.inject('\\relax')).toThrow(/has no inject hook \(patch 0018\)/);
      expect(() => r.e.setUsePrefixes(['r@'])).toThrow(/has no uses record \(patch 0019\)/);
      expect(() => r.e.takeUses()).toThrow(/has no uses record \(patch 0019\)/);
      r.e.dispose();
      gcNow();
    },
    timeout,
  );

  test(
    'the fixed regime: inside verbatim, the injected text is tokenised as in a LaTeX document',
    async () => {
      const files = { 'doc.tex': injectDoc(false) };
      const marks = await markerClocks(kind, files);
      const r = await start(kind, files);
      runToClock(r.e, BigInt(Math.floor((marks.get('vb')! + marks.get('ve')!) / 2)));
      // Two spaces are one, ^^41 is A, a comment ends the line with its end, an empty line is
      // nothing (no \par), spaces at a line's start and after a control word are skipped.
      const text = '\\gdef\\tfx{a~b  $c^2$ ^^41 % comment\n\n   d\\relax   e}\\message{[\\meaning\\tfx]}';
      expect(r.e.inject(text)).toBe('ok');
      const log = outs(finish(r).outputs).log;
      expect(log).toContain('[macro:->a~b $c^2$ A d\\relax e]');
      gcNow();
    },
    timeout,
  );

  test(
    'redefinition and removal: the old label undefined, then the new line, gives the pages of a run that read the new line',
    async () => {
      const doc = injectDoc(false);
      const p1 = finish(await start(kind, { 'doc.tex': doc }));
      const aux = dec.decode(p1.outputs.get('doc.aux'));
      const NEW = '\\newlabel{z}{{NEW}{9}{}{}{}}';
      const OLD = '\\newlabel{z}{{OLD}{1}{}{}{}}';
      const outA = outs(finish(await start(kind, { 'doc.tex': doc, 'doc.aux': aux + V_LINE + '\n' + NEW + '\n' })).outputs);
      const filesB = { 'doc.tex': doc, 'doc.aux': aux + V_LINE + '\n' + OLD + '\n' };
      const at = BigInt((await markerClocks(kind, filesB)).get('para')! + 1);
      const removal = '\\global\\expandafter\\let\\csname r@z\\endcsname\\@undefined';
      for (const remove of [true, false]) {
        const b = await start(kind, filesB);
        runToClock(b.e, at);
        expect(b.e.inject(auxPayload((remove ? removal + '\n' : '') + NEW))).toBe('ok');
        const outB = outs(finish(b).outputs);
        expect(outB.files).toEqual(outA.files);
        if (remove) expect(outB.log).not.toMatch(/multiply defined/);
        else expect(outB.log).toMatch(/Label `z' multiply defined/);   // what the removal is for
        gcNow();
      }
    },
    timeout,
  );

  test(
    'inject refuses before the first yield, after the end, and malformed text, changing nothing',
    async () => {
      const files = { 'doc.tex': '\\documentclass{article}\\begin{document}\nA\\ifcsname tfmark@a\\endcsname\\fi B\n\\end{document}\n' };
      const ref = finish(await start(kind, files));
      const r = await start(kind, files);
      expect(r.e.inject('\\relax')).toBe('not-paused');
      runToClock(r.e, 10n);
      expect(r.e.inject('{a')).toBe('unbalanced');
      expect(r.e.inject('a}{')).toBe('unbalanced');
      if (kind !== 'pdftex') expect(r.e.inject(new Uint8Array([0x5c, 0x61, 0xff]))).toBe('not-utf8');
      expect(r.e.inject('\\' + 'a'.repeat(5000))).toBe('name-too-long');
      expect(r.e.inject('')).toBe('ok');
      expect(r.e.inject('% only a comment\n\n   \n')).toBe('ok');
      const done = finish(r);
      expect(outs(done.outputs)).toEqual(outs(ref.outputs));
      expect(done.clock).toBe(ref.clock);
      expect(r.e.inject('\\relax')).toBe('not-paused');
      gcNow();
    },
    timeout,
  );

  test(
    'a checkpoint taken between inject and the next run restores to the same result',
    async () => {
      const doc = injectDoc(false);
      const p1 = finish(await start(kind, { 'doc.tex': doc }));
      const { base, lines } = splitAux(dec.decode(p1.outputs.get('doc.aux')));
      const filesB = { 'doc.tex': doc, 'doc.aux': base + '\n' };
      const at = BigInt((await markerClocks(kind, filesB)).get('math')! + 1);
      const b = await start(kind, filesB);
      runToClock(b.e, at);
      expect(b.e.inject(auxPayload([...lines, V_LINE].join('\n')))).toBe('ok');
      const cp = checkpoint(b.e, b.dfs);
      const first = finish(b);
      restore(b.e, b.dfs, cp);
      const second = finish(b);
      expect(outs(second.outputs)).toEqual(outs(first.outputs));
      expect(second.clock).toBe(first.clock);
      gcNow();
    },
    timeout,
  );

  test(
    'uses: \\ref, \\pageref, \\cite, \\ifcsname and \\cref are recorded within their lines; none without prefixes; overflow is flagged',
    async () => {
      const doc = String.raw`\documentclass{article}
\usepackage[authoryear]{natbib}
\usepackage{cleveref}
\begin{document}
\section{A}\label{x}
Ref \ref{x}.

Page \pageref{x}.

Cite \cite{k}.

Test \ifcsname r@x\endcsname yes\fi.

Cref \cref{x}.

\begin{thebibliography}{1}
\bibitem[Smith(2020)]{k} J. Smith. 2020.
\end{thebibliography}
\end{document}
`;
      const p1 = finish(await start(kind, { 'doc.tex': doc }));
      const files = { 'doc.tex': doc, 'doc.aux': p1.outputs.get('doc.aux')! };
      // Line boundaries of doc.tex (watch), and the records taken at every yield.
      const r = await start(kind, files);
      r.e.setUsePrefixes(['r@', 'b@']);
      r.e.ctl.watch = 1;
      const boundary = new Map<number, number>();
      const uses: { clock: number; name: string }[] = [];
      for (;;) {
        const s = r.e.run(1 << 20);
        r.e.ctl.event = 0;
        uses.push(...r.e.takeUses().uses);
        if (s === 'end') break;
        if (r.e.ctl.reason === 'line' && r.dfs.pathOf(r.e.ctl.lineHandle)?.endsWith('/doc.tex')) boundary.set(r.e.ctl.lineNumber, Number(r.e.ctl.clock));
      }
      r.e.finish();
      const within = (line: number, name: string) => {
        const lo = boundary.get(line);
        const hi = boundary.get(line + 1);
        expect(lo, `a boundary before line ${line}`).toBeDefined();
        expect(hi, `a boundary before line ${line + 1}`).toBeDefined();
        return uses.filter((u) => u.name === name && u.clock >= lo! && u.clock < hi!).length;
      };
      expect(within(6, 'r@x'), '\\ref').toBeGreaterThan(0);
      expect(within(8, 'r@x'), '\\pageref').toBeGreaterThan(0);
      expect(within(10, 'b@k'), '\\cite').toBeGreaterThan(0);
      expect(within(12, 'r@x'), '\\ifcsname').toBeGreaterThan(0);
      expect(within(14, 'r@x@cref'), '\\cref').toBeGreaterThan(0);
      // Reading the .aux at \begin{document} defines them, through \csname: before line 6 (\document
      // runs on after line 4 is used up, which is where the boundary before line 5 is).
      expect(uses.some((u) => u.name === 'r@x' && u.clock < boundary.get(6)!)).toBe(true);
      expect(uses.some((u) => u.name === 'b@k' && u.clock < boundary.get(6)!)).toBe(true);
      expect(uses.every((u) => u.name.startsWith('r@') || u.name.startsWith('b@'))).toBe(true);
      // The clocks never go back.
      expect(uses.every((u, i) => i === 0 || uses[i - 1]!.clock <= u.clock)).toBe(true);
      gcNow();

      // No prefixes: nothing.
      const n = await start(kind, files);
      const none = finish(n, 64);
      expect(none.uses).toEqual([]);
      gcNow();

      // A buffer too small: the records kept are the first ones, and the loss is flagged.
      const o = await start(kind, files);
      o.e.setUsePrefixes(['r@', 'b@'], 64);
      const s = finish(o, 1 << 30, false);
      const t = o.e.takeUses();
      expect(t.overflowed).toBe(true);
      expect(t.lost).toBeGreaterThan(0);
      expect(t.uses.length).toBeGreaterThan(0);
      expect(t.uses).toEqual(uses.slice(0, t.uses.length));
      expect(t.uses.length + t.lost).toBe(uses.length);
      expect(o.e.takeUses()).toEqual({ overflowed: false, lost: 0, uses: [] });
      expect(s.clock).toBe(none.clock);
      gcNow();
    },
    timeout,
  );

  test(
    'recording changes nothing; a checkpoint with records pending restores to the same records',
    async () => {
      const doc = injectDoc(true);
      const p1 = finish(await start(kind, { 'doc.tex': doc }));
      const files = { 'doc.tex': doc, 'doc.aux': p1.outputs.get('doc.aux')! };
      const plain = finish(await start(kind, files), 2048, false);
      const rec = await start(kind, files);
      rec.e.setUsePrefixes(['r@', 'b@']);
      const all = finish(rec, 997);
      expect(outs(all.outputs)).toEqual(outs(plain.outputs));
      expect(all.clock).toBe(plain.clock);
      expect(all.uses.length).toBeGreaterThan(5);
      gcNow();
      // Take records up to the first of them, then run on without taking past a few more, checkpoint
      // with them pending, run to the end; then restore and run to the end again.
      const firstAt = BigInt(all.uses[0]!.clock + 1);
      const pendingAt = BigInt(all.uses[Math.floor(all.uses.length / 2)]!.clock + 1);
      const c = await start(kind, files);
      c.e.setUsePrefixes(['r@', 'b@']);
      runToClock(c.e, firstAt);
      const before = c.e.takeUses().uses;
      runToClock(c.e, pendingAt);
      const cp = checkpoint(c.e, c.dfs);
      const one = finish(c, 997);
      restore(c.e, c.dfs, cp);
      const two = finish(c, 4093);
      expect([...before, ...one.uses]).toEqual(all.uses);
      expect([...before, ...two.uses]).toEqual(all.uses);
      expect(outs(two.outputs)).toEqual(outs(plain.outputs));
      gcNow();
    },
    timeout,
  );
}
