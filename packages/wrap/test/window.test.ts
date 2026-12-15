// The incremental index (src/window.ts) against the whole scan: after any sequence of
// edits, what the index answers equals what the whole-text functions answer, and what it
// keeps equals what a fresh build keeps.
//
//   npx vitest run packages/wrap/test/window.test.ts
//   WRAP_RUNS=20000 npx vitest run packages/wrap/test/window.test.ts

import { describe, it, vi } from 'vitest';
import fc from 'fast-check';
import {
  applyChanges, indentationFor, resolveSettings, rewrapAfterEdit, scan, WrapIndex, type Change, type EditInfo,
  type TextEdit, type WrapSettings,
} from '../src/index.ts';
import { atom, doc, settingsArb } from './gen.ts';

const RUNS = Number(process.env['WRAP_RUNS'] ?? 300);
const SEED = process.env['WRAP_SEED'] !== undefined ? Number(process.env['WRAP_SEED']) : undefined;
vi.setConfig({ testTimeout: Math.max(60_000, RUNS * 20) });
const params = (n = RUNS): fc.Parameters<unknown> => ({ numRuns: n, seed: SEED, endOnFailure: false });

/** What edits insert: text, line structure, and everything that reaches across lines. */
const SNIPPETS = [
  'x', 'word ', ' ', '  ', '\n', '\n\n', '\n  \n', '{', '}', '$', '$$', '\\[', '\\]', '\\(', '\\)', '%', '\\',
  '\\begin{itemize}\n', '\\end{itemize}', '\\item ', '\\begin{quote}', '\\end{quote}',
  '\\begin{verbatim}', '\\end{verbatim}', '\\begin{verbatim}\nv  v\n\\end{verbatim}\n', '\\begin\n{verbatim}',
  '\\begin{tabular}{l}', '\\end{tabular}', '\\begin{align}\n', '\\end{align}\n',
  '% texforge: off\n', '% texforge: on\n', '{\\obeylines ', '\\obeyspaces', '\\begingroup', '\\endgroup',
  '\\ExplSyntaxOn ', '\\ExplSyntaxOff ', '\\catcode`\\|=13 ', '\\catcode`\\@=11 ', '\\catcode', '`\\%=12',
  '\\makeatletter ', '\\makeatother ', '\\@makeother', '\\MakeShortVerb{\\|}', '\\DeleteShortVerb{\\|}', '|x y|', '"q"',
  '\\verb|a b|', '\\verb', '\\documentclass{article}\n', '\\documentclass{ltxdoc}\n', '\\documentclass{l3doc}\n',
  '\\begin{document}\n', '\\end{document}\n', '\\bye ', '\\starttext', '\\dospecials',
  '\\newenvironment{code}{\\verbatim}{}\n', '\\newenvironment{myenv}{}{}\n', '\\newtheorem{example}{Ex}\n',
  '\\lstnewenvironment{foo}{}{}\n', '\\begin{foo}', '\\end{foo}', '\\begin{example}', '\\end{example}',
  '\\begin{code}', '\\end{code}', '\\newminted{py}{}', '\\begin{pycode}', '\x01', '\r', '\f', '^^', '\t',
  '\\label{a b}', '\\cite{k}', '\\section{S}\n', '. Then', 'e.g. ', 'Word. Next',
];

const snippet = fc.oneof({ weight: 3, arbitrary: fc.constantFrom(...SNIPPETS) }, { weight: 1, arbitrary: atom });

interface Step { p: number; del: number; ins: string; kind: EditInfo['kind']; cursorAt: number }
const step: fc.Arbitrary<Step> = fc.record({
  p: fc.nat(),
  del: fc.oneof({ weight: 3, arbitrary: fc.constant(0) }, { weight: 2, arbitrary: fc.integer({ min: 1, max: 6 }) }, { weight: 1, arbitrary: fc.integer({ min: 7, max: 200 }) }),
  ins: fc.oneof({ weight: 4, arbitrary: snippet }, { weight: 1, arbitrary: fc.constant('') }),
  kind: fc.constantFrom('type', 'type', 'delete', 'paste') as fc.Arbitrary<EditInfo['kind']>,
  cursorAt: fc.nat(),
});

function fail(what: string, text: string, extra = ''): never {
  throw new Error(`${what}\n--- text\n${JSON.stringify(text)}${extra ? `\n${extra}` : ''}`);
}

function sameChanges(a: readonly Change[], b: readonly Change[]): boolean {
  return a.length === b.length && a.every((c, i) => c.from === b[i]!.from && c.to === b[i]!.to && c.insert === b[i]!.insert);
}

/** The index's answers and contents against the whole-text functions and a fresh build. */
function check(idx: WrapIndex, edit: EditInfo, probe: number, settings: Partial<WrapSettings>): void {
  const text = idx.text;
  const s = resolveSettings(settings);
  const sc = scan(text, s);
  if (idx.reason !== sc.reason) fail(`reason: index ${idx.reason}, scan ${sc.reason}`, text);
  for (const mode of ['fill', 'sentence'] as const) {
    const m = idx.withSettings({ ...settings, mode });
    const got = m.rewrapAfterEdit(edit);
    const want = rewrapAfterEdit(text, edit, { ...settings, mode });
    if (!sameChanges(got, want)) {
      fail(`rewrap (${mode}) differs for ${JSON.stringify(edit)}`, text, `--- index\n${JSON.stringify(got)}\n--- whole\n${JSON.stringify(want)}`);
    }
    const ig = m.indentationFor(probe);
    const iw = indentationFor(text, probe, { ...settings, mode });
    if (ig !== iw) fail(`indentation (${mode}) at ${probe}: index ${JSON.stringify(ig)}, whole ${JSON.stringify(iw)}`, text);
  }
  const fresh = WrapIndex.build(text, settings).internals();
  const mine = idx.internals();
  if (JSON.stringify(mine.facts) !== JSON.stringify(fresh.facts)) {
    fail('facts differ from a fresh build', text, `--- index\n${JSON.stringify(mine.facts)}\n--- fresh\n${JSON.stringify(fresh.facts)}`);
  }
  if (mine.candidates.join() !== fresh.candidates.join()) fail('harvest offsets differ', text);
  if (mine.controls.join() !== fresh.controls.join()) fail('control offsets differ', text);
  const freshAt = new Map(fresh.snapshots.map((x) => [x.pos, JSON.stringify(x.state)]));
  let last = -1;
  for (const x of mine.snapshots) {
    if (x.pos <= last) fail(`snapshots out of order at ${x.pos}`, text);
    last = x.pos;
    const f = freshAt.get(x.pos);
    if (f === undefined) fail(`snapshot at ${x.pos} is not a closed blank line`, text);
    if (f !== JSON.stringify(x.state)) fail(`snapshot at ${x.pos} differs`, text, `--- index\n${JSON.stringify(x.state)}\n--- fresh\n${f}`);
  }
}

describe('the incremental index equals the whole scan', () => {
  it('after edits, and after the wrap changes that follow them', () => {
    fc.assert(fc.property(doc, settingsArb, fc.array(step, { minLength: 1, maxLength: 8 }), fc.boolean(), (text0, s, steps, follow) => {
      const settings: Partial<WrapSettings> = { ...s, mode: 'fill' };
      let idx = WrapIndex.build(text0, settings);
      check(idx, { ranges: [{ from: 0, to: 0 }], kind: 'type' }, 0, settings);
      for (const st of steps) {
        const old = idx.text;
        const p = st.p % (old.length + 1);
        const del = Math.min(st.del, old.length - p);
        const text = old.slice(0, p) + st.ins + old.slice(p + del);
        const edits: TextEdit[] = [{ fromA: p, toA: p + del, fromB: p, toB: p + st.ins.length }];
        idx = idx.update(text, edits);
        if (idx.text !== text) fail('index text', text);
        const kind: EditInfo['kind'] = st.ins === '' ? 'delete' : st.kind === 'delete' ? 'type' : st.kind;
        const edit: EditInfo = { ranges: [{ from: p, to: p + st.ins.length }], kind, cursor: Math.min(text.length, p + (st.cursorAt % (st.ins.length + 1))) };
        check(idx, edit, st.cursorAt % (text.length + 1), settings);
        if (!follow) continue;
        // the editor applies the wrap's changes in the same transaction and updates the index with them
        const changes = idx.rewrapAfterEdit(edit);
        if (changes.length === 0) continue;
        const after = applyChanges(text, changes);
        let shift = 0;
        const wrapEdits: TextEdit[] = changes.map((c) => {
          const e = { fromA: c.from, toA: c.to, fromB: c.from + shift, toB: c.from + shift + c.insert.length };
          shift += c.insert.length - (c.to - c.from);
          return e;
        });
        idx = idx.update(after, wrapEdits);
        check(idx, { ranges: [{ from: wrapEdits[0]!.fromB, to: wrapEdits[0]!.toB }], kind: 'type' }, wrapEdits[0]!.fromB, settings);
      }
    }), params());
  });

  it('with several edits in one update', () => {
    fc.assert(fc.property(doc, settingsArb, step, step, (text0, s, e1, e2) => {
      const settings: Partial<WrapSettings> = { ...s, mode: 'fill' };
      const idx0 = WrapIndex.build(text0, settings);
      const n = text0.length;
      let a = e1.p % (n + 1);
      let b = e2.p % (n + 1);
      if (a > b) [a, b] = [b, a];
      const da = Math.min(e1.del, b - a);
      const db = Math.min(e2.del, n - b);
      if (a + da > b) return;
      const text = text0.slice(0, a) + e1.ins + text0.slice(a + da, b) + e2.ins + text0.slice(b + db);
      const shift = e1.ins.length - da;
      const edits: TextEdit[] = [{ fromA: a, toA: a + da, fromB: a, toB: a + e1.ins.length }];
      if (b > a + da || e2.ins !== '' || db > 0) edits.push({ fromA: b, toA: b + db, fromB: b + shift, toB: b + shift + e2.ins.length });
      const idx = idx0.update(text, edits);
      check(idx, { ranges: edits.map((e) => ({ from: e.fromB, to: e.toB })), kind: 'paste' }, e2.cursorAt % (text.length + 1), settings);
    }), params());
  });
});
