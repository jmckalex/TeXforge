/**
 * Gate 4 of M8b: what the wrap filter adds to a keystroke (docs/09 §6, "Speed"). Types into a
 * paragraph in the middle of a large file and times `state.update(…).state` with the filter and
 * without it (the same state minus the wrap extension); the difference is the filter's cost.
 * "before" is the same filter calling the engine's whole-text `rewrapAfterEdit` instead of the
 * windowed `WrapIndex`.
 *
 *   node packages/editor/bench/filter.ts [file…]
 *
 * Defaults to two files of TeX Live's documentation: amsldoc.tex (~100 KB) and biblatex.tex
 * (~1 MB).
 */

import { readFileSync } from 'node:fs';
import { history } from '@codemirror/commands';
import { ChangeSet, EditorSelection, EditorState, Transaction, type Extension } from '@codemirror/state';
import { resolveSettings, rewrapAfterEdit, scan, type WrapSettings } from '@texforge/wrap';
import { editKind, hardWrap, primeWrapIndex, wrapSettings } from '../src/wrap.ts';

const FILES = process.argv.slice(2).length > 0 ? process.argv.slice(2) : [
  '/usr/local/texlive/2025/texmf-dist/doc/latex-dev/amsmath/amsldoc.tex',
  '/usr/local/texlive/2025/texmf-dist/doc/latex/biblatex/biblatex.tex',
];
const KEYS = 400;
const WORDS = ['the', 'proof', 'is', 'clear', 'when', 'we', 'take', 'any', 'set'];

/** The filter as it would be without the index: the whole-text engine on every keystroke. */
const naiveFilter = EditorState.transactionFilter.of((tr) => {
  const kind = editKind(tr);
  if (!tr.docChanged || kind === null) return tr;
  const ranges: Array<{ from: number; to: number }> = [];
  tr.changes.iterChanges((_fa, _ta, fb, tb) => ranges.push({ from: fb, to: tb }));
  const text = tr.newDoc.toString();
  const changes = rewrapAfterEdit(text, { ranges, kind, cursor: tr.newSelection.main.head }, tr.startState.facet(wrapSettings));
  return changes.length === 0 ? tr : [tr, { changes: ChangeSet.of(changes, text.length), sequential: true }];
});

function stats(xs: number[]): { mean: number; median: number; p95: number; max: number } {
  const s = [...xs].sort((a, b) => a - b);
  return { mean: xs.reduce((a, b) => a + b, 0) / xs.length, median: s[s.length >> 1]!, p95: s[Math.floor(s.length * 0.95)]!, max: s[s.length - 1]! };
}

/** Type KEYS keystrokes (words and spaces) at `at`; the time of each `update`. */
function typing(text: string, at: number, ext: Extension, prime: boolean): { times: number[]; final: string } {
  let state = EditorState.create({ doc: text, selection: EditorSelection.cursor(at), extensions: [history(), ext] });
  if (prime) state = state.update(primeWrapIndex(state)).state;
  const times: number[] = [];
  let k = 0;
  let time = Date.now();
  for (let w = 0; k < KEYS; w++) {
    const word = WORDS[w % WORDS.length]! + ' ';
    for (const ch of word) {
      if (k++ >= KEYS) break;
      const spec = { ...state.replaceSelection(ch), userEvent: 'input.type', annotations: Transaction.time.of((time += 120)) };
      const t0 = performance.now();
      state = state.update(spec).state;
      times.push(performance.now() - t0);
    }
  }
  return { times, final: state.doc.toString() };
}

const fmt = (x: number): string => x.toFixed(3);

for (const file of FILES) {
  const text = readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
  for (const mode of ['fill', 'sentence'] as const) {
    const partial: Partial<WrapSettings> = { mode };
    const settings = resolveSettings(partial);
    const sc = scan(text, settings);
    // a text line in the middle of the file: type at its end
    const mid = sc.lines.findIndex((l, i) => i > sc.lines.length / 2 && l.kind === 'text');
    const at = sc.lines[mid]!.end;
    // warm up the JIT on a copy
    typing(text, at, [wrapSettings.of(partial), hardWrap()], true);
    const plain = typing(text, at, [wrapSettings.of(partial)], false);
    const after = typing(text, at, [wrapSettings.of(partial), hardWrap()], true);
    const before = typing(text, at, [wrapSettings.of(partial), naiveFilter], false);
    if (after.final !== before.final) throw new Error(`${file} ${mode}: the indexed filter and the whole-text filter disagree`);
    const p = stats(plain.times);
    const a = stats(after.times);
    const b = stats(before.times);
    const name = file.split('/').pop();
    console.log(`${name} (${(text.length / 1024).toFixed(0)} KB, accepted ${sc.reason === undefined}) ${mode}, ${KEYS} keystrokes at line ${mid + 1}:`);
    console.log(`  no filter   mean ${fmt(p.mean)}  median ${fmt(p.median)}  p95 ${fmt(p.p95)}  max ${fmt(p.max)} ms`);
    console.log(`  after       mean ${fmt(a.mean)}  median ${fmt(a.median)}  p95 ${fmt(a.p95)}  max ${fmt(a.max)} ms   adds ${fmt(a.mean - p.mean)} ms (median ${fmt(a.median - p.median)})`);
    const over = (xs: number[], ms: number): number => xs.filter((x) => x > ms).length;
    console.log(`  after: ${over(after.times, 1)} keystrokes over 1 ms, ${over(after.times, 3)} over 3 ms; slowest at keystrokes ${after.times.map((x, i) => [x, i] as const).sort((x, y) => y[0] - x[0]).slice(0, 4).map(([x, i]) => `${i} (${fmt(x)})`).join(', ')}`);
    console.log(`  before      mean ${fmt(b.mean)}  median ${fmt(b.median)}  p95 ${fmt(b.p95)}  max ${fmt(b.max)} ms   adds ${fmt(b.mean - p.mean)} ms (median ${fmt(b.median - p.median)})`);
  }
}
