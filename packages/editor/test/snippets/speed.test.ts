/**
 * Speed (docs/18 §9): what snippets add to a keystroke, measured.
 *
 * A 10,000-line document, 500 snippets (the shipped set and 400 more of every kind: plain,
 * as-typed, regular expressions, in mathematics, in an environment, at the start of a line).
 * Each keystroke is the editor's transaction (the LaTeX parser's incremental work included)
 * followed by the search for an as-typed snippet with the contexts it needs: the work the
 * editor does between a key and its next frame, less drawing (CodeMirror's own, the same with
 * snippets or without; there is no DOM here). Typed in text, in inline mathematics, and in an
 * `align` near the end of the document (where the environments are the most work to find).
 *
 * The 99th percentile must stay under 16 ms (a frame at 60 Hz). The numbers are printed.
 */

import { readFileSync } from 'node:fs';

import { history } from '@codemirror/commands';
import { ensureSyntaxTree, indentUnit } from '@codemirror/language';
import { EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { insertSupport } from '../../src/insert.ts';
import { latex } from '../../src/latex.ts';
import { findMatches, snippetConfig, snippetSpec } from '../../src/snippets/editor.ts';
import { SnippetLibrary } from '../../src/snippets/library.ts';
import { oneStepSupport } from '../../src/snippets/one-step.ts';

const SHIPPED = readFileSync(new URL('../../src/snippets/latex.snippets', import.meta.url), 'utf8');

/** 400 more snippets, of every kind. */
function moreSnippets(): string {
  const out: string[] = [];
  for (let i = 0; i < 400; i++) {
    switch (i % 8) {
      case 0:
        out.push(`snippet tr${i} "plain ${i}"\n\\textbf{$1} ${i}$0\nendsnippet\n`);
        break;
      case 1:
        out.push(`snippet ;q${i} "as typed ${i}" iA\n\\quad${i}\nendsnippet\n`);
        break;
      case 2:
        out.push(`context math\nsnippet m${i}m "maths ${i}" A\n\\mathrm{m${i}}\nendsnippet\n`);
        break;
      case 3:
        out.push(`context math\nsnippet "([A-Za-z])z${i}" "regex ${i}" rA\n\\1_{${i}}\nendsnippet\n`);
        break;
      case 4:
        out.push(`context env align\nsnippet al${i} "in align ${i}" A\n&= ${i}\nendsnippet\n`);
        break;
      case 5:
        out.push(`snippet b${i}b "line start ${i}" bA\n\\section{${i}}\nendsnippet\n`);
        break;
      case 6:
        out.push(`context text\nsnippet "(\\d+)w${i}" "number words ${i}" rwA\n\\1 times ${i}\nendsnippet\n`);
        break;
      default:
        out.push(`context not math\nsnippet tx${i} "text tab ${i}" w\n\\emph{$1}$0\nendsnippet\n`);
    }
  }
  return out.join('\n');
}

/** 10,000 lines of an ordinary paper. */
function paper(): string {
  const lines = ['\\documentclass{article}', '\\usepackage{amsmath}', '\\begin{document}'];
  let n = 0;
  while (lines.length < 9990) {
    n++;
    lines.push(`\\section{Part ${n}}\\label{sec:${n}}`, '');
    for (let p = 0; p < 6; p++) lines.push(`Some text with $x_${p} + y^{${p}}$ and \\emph{words} \\cite{key${n}} about the thing, line ${p}.`);
    lines.push('', '\\begin{align}', `  a_${n} &= \\frac{b}{c} \\label{eq:${n}} \\\\`, '  d &= e + f', '\\end{align}', '', '\\begin{itemize}', '  \\item one', '  \\item two', '\\end{itemize}', '');
  }
  lines.length = 9990;
  lines.push('', 'Last words, then $m = n$ and', '\\begin{align}', '  x &= y', '\\end{align}', '', 'The end.', '\\end{document}', '', '');
  return lines.join('\n');
}

function percentile(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
}

describe('a keystroke with 500 snippets in 10,000 lines', () => {
  it('takes under 16 ms at the 99th percentile', () => {
    const library = new SnippetLibrary([
      { source: 'builtin', file: 'latex.snippets', text: SHIPPED },
      { source: 'user', file: 'many.snippets', text: moreSnippets() },
    ]);
    expect(library.problems.filter((p) => p.severity === 'error')).toEqual([]);
    expect(library.snippets.length).toBeGreaterThanOrEqual(500);
    const doc = paper();
    expect(doc.split('\n').length).toBe(10000);

    const ext = (on: boolean): Extension[] => [history(), indentUnit.of('  '), latex(), insertSupport(), oneStepSupport(), EditorState.allowMultipleSelections.of(true), snippetConfig.of({ library, enabled: on, auto: on })];
    // where to type: text in the middle, inline mathematics in the middle, an align at the end
    const places = [
      { where: 'text', at: doc.indexOf('about the thing', doc.length / 2) },
      { where: 'inline maths', at: doc.indexOf('+ y^', doc.length / 2) },
      { where: 'align at the end', at: doc.lastIndexOf('x &= y') + 1 },
    ];
    const typed = 'ab x1 `a //c xhat sum 12w3 al4 tr0 ';

    const run = (on: boolean) => {
      const times: number[] = [];
      let expanded = 0;
      for (const p of places) {
        let s = EditorState.create({ doc, selection: EditorSelection.cursor(p.at), extensions: ext(on) });
        ensureSyntaxTree(s, s.doc.length, 60_000);
        for (let round = 0; round < 3; round++) {
          for (const ch of typed) {
            const t0 = performance.now();
            s = s.update(s.replaceSelection(ch), { userEvent: 'input.type' }).state;
            const m = findMatches(s, true)[0];
            if (m && !m.snippet.code) {
              s = s.update(snippetSpec(s, m.snippet, { from: m.from, to: s.selection.main.head, captures: m.captures })).state;
              expanded++;
            }
            times.push(performance.now() - t0);
          }
        }
      }
      return { times, expanded };
    };

    run(true); // warm up (the JIT, the parser)
    const off = run(false);
    const on = run(true);
    const fmt = (xs: number[]) => `p50 ${percentile(xs, 50).toFixed(2)} ms, p99 ${percentile(xs, 99).toFixed(2)} ms, max ${Math.max(...xs).toFixed(2)} ms`;
    console.log(`keystrokes: ${on.times.length}; snippets: ${library.snippets.length}; lines: 10000; expansions as typed: ${on.expanded}`);
    console.log(`  with snippets:    ${fmt(on.times)}`);
    console.log(`  without snippets: ${fmt(off.times)}`);
    expect(on.expanded).toBeGreaterThan(0);
    expect(percentile(on.times, 99)).toBeLessThan(16);
  });
});
