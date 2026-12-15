// Labels and citations without a pass from page 1 (docs/05 §6 "Injectable lines"), on both real
// engines, under the master oracle: every step and every settle is a clean run of the current
// sources with the session's generation, and the result is the one the same script gives with the
// switch (ConductorOptions.auxInject) off.
import { describe, expect, it } from 'vitest';
import { DEFAULT_COSTS } from '../../src/conductor/clock.ts';
import { PASS_DELAY_MS } from '../../src/conductor/conductor.ts';
import { replay } from '../../src/conductor/oracle/replay.ts';
import type { ReplayOptions, ReplayResult } from '../../src/conductor/oracle/replay.ts';
import type { EditScript, ScriptEvent } from '../../src/conductor/oracle/script.ts';
import { findTree } from '../../src/host/tree.ts';
import { defaultResources } from '../../src/host/resources.ts';
import { Engine } from '@texforge/engine-wasm';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../../src/host/tree.ts';

const tree = findTree();
// A run of the article takes about 0.3 s on the virtual clock: a page checkpoint every few pages,
// and FIX_MAX_MS reaches back about half the document.
const OPTS: ReplayOptions = { pollLimit: 5000, loopLimit: 2_000_000, costs: { ...DEFAULT_COSTS, perPoint: 0.02 } };
const bytes = (s: string) => Buffer.byteLength(s);
const dec = new TextDecoder();

/** Whether the engines here have patches 0018 and 0019. */
async function hooks(): Promise<boolean> {
  try {
    const dir = defaultResources().engineDir;
    const fs = await import('node:fs');
    const wasm = fs.readFileSync(`${dir}/tfpdftex.wasm`);
    const m = await WebAssembly.compile(wasm);
    return WebAssembly.Module.exports(m).some((e) => e.name === 'tf_inject' || e.name === '_tf_inject');
  } catch {
    return false;
  }
}
void Engine;
const HOOKS = tree ? await hooks() : false;

const WORDS = 'the quick brown fox jumps over a lazy dog while seven wizards quietly judge boxing matches near the old harbour'.split(' ');
function para(seed: number, n: number): string {
  const out: string[] = [];
  for (let k = 0; k < n; k++) out.push(WORDS[(seed * 7 + k * 3) % WORDS.length]!);
  return out.join(' ') + '.';
}

/** An article of `n` sections, each with a label and a reference to another one. */
export function article(n = 16): string {
  const secs: string[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i * 5) % n;
    secs.push(`\\section{Part ${i}}\\label{sec:${i}}\n${para(i, 110)}\n\nAs Section~\\ref{sec:${j}} shows on page~\\pageref{sec:${j}}.\n\n${para(i + 1, 90)}\n`);
  }
  return `\\documentclass{article}\n\\begin{document}\n${secs.join('\n')}\nThe end.\n\\end{document}\n`;
}

function at(text: string, needle: string, after = true): number {
  const i = text.indexOf(needle);
  if (i < 0) throw new Error(`no ${needle}`);
  return bytes(text.slice(0, after ? i + needle.length : i));
}

const pagesOf = (r: ReplayResult) => r.client.current().map((p) => dec.decode(p.bytes));

async function both(s: EditScript, extra: Partial<ReplayOptions> = {}, conductor: Record<string, unknown> = {}) {
  const run = (on: boolean) => replay(s, '.', { ...OPTS, ...extra, conductor: { auxInject: on, ...conductor } });
  const on = await run(true);
  const off = await run(false);
  if (on.failures.length) console.log("FAIL", JSON.stringify(on.failures).slice(0, 3000));
  expect(on.failures).toEqual([]);
  expect(off.failures).toEqual([]);
  expect(pagesOf(on)).toEqual(pagesOf(off));
  expect(on.generation).toEqual(off.generation);
  expect(on.client.phase).toBe(off.client.phase);
  return { on, off };
}

const n = (x: unknown) => x as number;
const aux = (r: ReplayResult) => r.counts.aux as { injections: number; refused: number; why: Record<string, number>; probes: number; overflows: number };

for (const engine of ['pdflatex', 'lualatex'] as const) {
  describe.skipIf(!tree || !HOOKS)(`labels without a pass from page 1 (${engine})`, () => {
    const main = article();

    it('a new label and reference on the page being edited; a change of label; a removal falls back', async () => {
      let text = main;
      const events: ScriptEvent[] = [{ type: 'settle' }];
      // The page being edited: a label and a reference to it, right in the keystroke's pages.
      const p8 = at(text, 'shows on page~\\pageref{sec:8}.');
      const ins = ' A fresh claim\\label{fresh}, see~\\ref{fresh}.';
      events.push({ type: 'view', file: 'main.tex', cursor: p8 }, { type: 'edit', file: 'main.tex', from: p8, to: p8, insert: ins }, { type: 'settle' });
      text = text.slice(0, p8) + ins + text.slice(p8);
      // A change: section 12 unnumbered, the labels after it renumbered; no line moves.
      const s12 = at(text, '\\section{Part 12}', false) + bytes('\\section');
      events.push({ type: 'edit', file: 'main.tex', from: s12, to: s12, insert: '*' }, { type: 'settle' });
      text = text.slice(0, s12) + '*' + text.slice(s12);
      // A removal: not injectable (its name would stay in the hash: the log's statistics).
      const f = at(text, '\\label{fresh}', false);
      events.push({ type: 'edit', file: 'main.tex', from: f, to: f + bytes('\\label{fresh}'), insert: '' }, { type: 'settle' });
      const { on, off } = await both({ name: 'labels', project: { 'main.tex': main }, main: 'main.tex', engine, events });
      expect(on.counts.auxFixes).toBeGreaterThanOrEqual(1);
      expect((on.counts.auxPasses as number) + (on.counts.auxTaken as number)).toBeGreaterThanOrEqual(1);
      expect(aux(on).why['r@fresh removed'] ?? 0).toBeGreaterThanOrEqual(1);
      expect(on.counts.auxPasses as number).toBeGreaterThanOrEqual(1);
      expect(on.totals.points as number).toBeLessThan(off.totals.points as number);
      console.log(engine, JSON.stringify({ on: on.counts, offPasses: off.counts.passes, pts: [on.totals.points, off.totals.points] }));
    }, 300_000);

    it('no pass for a title (a \\@writefile line); the page count falls back; keys during a pass from a use', async () => {
      let text = main;
      const events: ScriptEvent[] = [{ type: 'settle' }];
      const t3 = at(text, '\\section{Part 3');
      events.push({ type: 'edit', file: 'main.tex', from: t3, to: t3, insert: ' retitled' }, { type: 'settle' });
      text = text.slice(0, t3) + ' retitled' + text.slice(t3);
      // A page more: \gdef\@abspage@last changes, which is not a label line.
      const end = at(text, 'The end.', false);
      const more = `${para(3, 400)}\n\n`.repeat(3);
      events.push({ type: 'edit', file: 'main.tex', from: end, to: end, insert: more }, { type: 'settle' });
      text = text.slice(0, end) + more + text.slice(end);
      // Section 5 unnumbered: a pass from the first reference to a renumbered label; keys while it runs.
      const s5 = at(text, '\\section{Part 5}', false) + bytes('\\section');
      events.push({ type: 'edit', file: 'main.tex', from: s5, to: s5, insert: '*' });
      text = text.slice(0, s5) + '*' + text.slice(s5);
      let k = at(text, 'shows on page~\\pageref{sec:5}.');
      events.push({ type: 'view', file: 'main.tex', cursor: k });
      for (const [i, w] of [PASS_DELAY_MS + 20, 15, 15].entries()) {
        events.push({ wait: w, type: 'edit', file: 'main.tex', from: k, to: k, insert: 'xyz'[i]! });
        k++;
      }
      events.push({ type: 'settle' });
      const { on, off } = await both({ name: 'kinds', project: { 'main.tex': main }, main: 'main.tex', engine, events });
      expect(n(on.counts.auxTaken)).toBeGreaterThanOrEqual(1);
      expect(Object.keys(aux(on).why).some((w) => w.includes('abspage'))).toBe(true);
      expect(n(on.counts.passes)).toBeLessThan(n(off.counts.passes));
      console.log(engine, 'kinds', JSON.stringify({ on: on.counts, offPasses: off.counts.passes, pts: [on.totals.points, off.totals.points] }));
    }, 300_000);

    it('uses that overflow the engine\'s room fall back', async () => {
      const s7 = at(main, '\\section{Part 7}', false) + bytes('\\section');
      const events: ScriptEvent[] = [{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: s7, to: s7, insert: '*' }, { type: 'settle' }];
      const { on } = await both({ name: 'overflow', project: { 'main.tex': main }, main: 'main.tex', engine, events }, {}, { auxUseCapacity: 2 });
      expect(aux(on).overflows).toBeGreaterThanOrEqual(1);
      expect(on.counts.auxPasses).toBe(0);
    }, 300_000);
  });
}

const BIB = fs.readFileSync(path.join(REPO_ROOT, 'corpus/natbib-bibtex/refs.bib'), 'utf8');
const CITED = ['bringhurst1992', 'tschichold1991', 'carter1969', 'gaskell1972', 'febvre1958', 'fournier1764', 'smeijers1996', 'eisenstein1979', 'johns1998'];

/** An article citing nine of the corpus's entries across 16 sections; natbib author-year, or numbers with `plain` (a .bbl no rule reproduces). */
function cited(style: 'plainnat' | 'plain'): string {
  const secs: string[] = [];
  for (let i = 0; i < 16; i++) secs.push(`\\section{Part ${i}}\n${para(i, 120)} As \\citep{${CITED[i % CITED.length]}} argues.\n\n${para(i + 2, 90)}\n`);
  const opt = style === 'plain' ? '[numbers]' : '[round]';
  return `\\documentclass{article}\n\\usepackage${opt}{natbib}\n\\begin{document}\n${secs.join('\n')}\n\\bibliographystyle{${style}}\n\\bibliography{refs}\n\nAfter the list.\n\\end{document}\n`;
}

for (const engine of ['pdflatex', 'lualatex'] as const) {
  describe.skipIf(!tree || !HOOKS)(`citations at once (${engine})`, () => {
    /** The script with auxCite on and off (auxInject on in both): same pages, generation and phase. */
    async function cite(main: string, events: ScriptEvent[], bib = BIB) {
      const s: EditScript = { name: 'cite', project: { 'main.tex': main, 'refs.bib': bib }, main: 'main.tex', engine, events };
      const run = (on: boolean) => replay(s, '.', { ...OPTS, conductor: { auxCite: on } });
      const on = await run(true);
      const off = await run(false);
      if (on.failures.length) console.log('FAIL', JSON.stringify(on.failures).slice(0, 3000));
      expect(on.failures).toEqual([]);
      expect(off.failures).toEqual([]);
      expect(pagesOf(on)).toEqual(pagesOf(off));
      expect(on.generation).toEqual(off.generation);
      expect(on.client.phase).toBe(off.client.phase);
      expect(off.counts.earlyTools).toBe(0);
      console.log(engine, JSON.stringify({ early: on.counts.earlyTools, dropped: on.counts.earlyDropped, rule: on.counts.citeRule, noRule: on.counts.citeNoRule, fixes: on.counts.auxFixes, passes: [on.counts.passes, off.counts.passes], pts: [on.totals.points, off.totals.points] }));
      return on;
    }
    const mid = (main: string) => at(main, 'As \\citep{febvre1958} argues.');

    it('a new citation: BibTeX early, its \\bibcite line predicted, the page made again', async () => {
      const main = cited('plainnat');
      const k = mid(main);
      const ins = ' And \\citet{moxon1683}.';
      const on = await cite(main, [{ type: 'settle' }, { type: 'view', file: 'main.tex', cursor: k }, { type: 'edit', file: 'main.tex', from: k, to: k, insert: ins }, { type: 'settle' }]);
      expect(n(on.counts.earlyTools)).toBeGreaterThanOrEqual(1);
      expect(n(on.counts.citeRule)).toBeGreaterThanOrEqual(1);
      expect(n(on.counts.auxFixes)).toBeGreaterThanOrEqual(1);
    }, 600_000);

    it('labels with a tie (three authors: "et~al."), one cited already and one new: the line is still predicted', async () => {
      const book = (key: string, authors: string, year: number) => `\n@book{${key},\n  author    = {${authors}},\n  title     = {Letters of ${year}},\n  publisher = {Alphabet Press},\n  year      = {${year}},\n}\n`;
      const bib = BIB + book('aleph1999', 'Aleph, Anna and Beth, Bruno and Gimel, Greta', 1999) + book('daleth2001', 'Daleth, Dora and He, Hugo and Waw, Wanda', 2001);
      const main = cited('plainnat').replace('As \\citep{carter1969} argues.', 'As \\citep{carter1969} and \\citet{aleph1999} argue.');
      expect(main).toContain('aleph1999');
      const k = mid(main);
      const on = await cite(main, [{ type: 'settle' }, { type: 'view', file: 'main.tex', cursor: k }, { type: 'edit', file: 'main.tex', from: k, to: k, insert: ' And \\citet{daleth2001}.' }, { type: 'settle' }], bib);
      expect(n(on.counts.earlyTools)).toBeGreaterThanOrEqual(1);
      expect(n(on.counts.citeRule)).toBeGreaterThanOrEqual(1);
      expect(n(on.counts.auxFixes)).toBeGreaterThanOrEqual(1);
    }, 600_000);

    it('a .bbl the rule does not reproduce (natbib with plain): BibTeX early, no line predicted', async () => {
      const main = cited('plain');
      const k = mid(main);
      const on = await cite(main, [{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: k, to: k, insert: ' And \\citep{moxon1683}.' }, { type: 'settle' }]);
      expect(n(on.counts.earlyTools)).toBeGreaterThanOrEqual(1);
      expect(n(on.counts.citeNoRule)).toBeGreaterThanOrEqual(1);
      expect(on.counts.citeRule).toBe(0);
    }, 600_000);

    it('keys during and after the early BibTeX run; a second new citation', async () => {
      const main = cited('plainnat');
      let k = mid(main);
      const events: ScriptEvent[] = [{ type: 'settle' }, { type: 'view', file: 'main.tex', cursor: k }];
      const ins = ' And \\citet{moxon1683}.';
      events.push({ type: 'edit', file: 'main.tex', from: k, to: k, insert: ins });
      k += bytes(ins);
      for (const w of [1, 3, 8, PASS_DELAY_MS + 30, 20]) events.push({ wait: w, type: 'edit', file: 'main.tex', from: k, to: k, insert: 'x' }), k++;
      events.push({ wait: 60, type: 'edit', file: 'main.tex', from: k, to: k, insert: ' Also \\citep{fussel2005}.' }, { type: 'settle' });
      await cite(main, events);
    }, 600_000);

    it('the .bbl already read: nothing early', async () => {
      const main = cited('plainnat');
      const k = at(main, 'After the list.', false);
      const on = await cite(main, [{ type: 'settle' }, { type: 'edit', file: 'main.tex', from: k, to: k, insert: 'Late \\citet{moxon1683}.\n' }, { type: 'settle' }]);
      expect(on.counts.earlyTools).toBe(0);
    }, 600_000);
  });
}
