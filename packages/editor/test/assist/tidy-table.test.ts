/**
 * Tidy Table (src/assist/tidy-table.ts) on real tables from corpus/ and on the hard cases: the
 * result differs from the input only in blank space, TeX reads the same tokens apart from the
 * blanks an alignment discards (next to `&` and `\\`), hard wrap leaves the result exactly as
 * it is in both modes, and tables that cannot be lined up are left alone with a reason.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { history, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { applyChanges, formatChanges, rewrapAfterEdit, type Change } from '@texforge/wrap';
import { describe, expect, it } from 'vitest';

import { tidyTable, tableAt, environmentSpans, blankChanges } from '../../src/assist/tidy-table.ts';
import { tidyTableSpec } from '../../src/assist/commands.ts';
import { wrapSettings } from '../../src/wrap.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const corpus = (rel: string): string => readFileSync(path.join(REPO, 'corpus', rel), 'utf8');

/**
 * TeX's reader with LaTeX's default category codes, enough for a table body: a control word
 * swallows the blanks after it, a run of blanks is one space, a line end is a space (nothing
 * after a control word or at a line's start), `%` to the end of the line goes, a blank line is
 * `\par`. Then the spaces an alignment discards are dropped: those next to `&` and next to a
 * row end (`\\`, its `*` and `[…]`), which every cell's `\ignorespaces` and `\unskip` (or, in
 * mathematics, math mode itself) throw away.
 */
function alignmentTokens(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    let state: 'N' | 'M' | 'S' = 'N';
    let i = 0;
    while (i < line.length) {
      const c = line[i]!;
      if (c === '%') break;
      if (c === ' ' || c === '\t') {
        if (state === 'M') out.push(' ');
        state = state === 'N' ? 'N' : 'S';
        i++;
        continue;
      }
      if (c === '\\') {
        const m = /^\\([A-Za-z@]+|.?)/.exec(line.slice(i))!;
        out.push(m[0]);
        i += m[0].length;
        state = /^[A-Za-z@]/.test(m[1]!) || m[1] === ' ' ? 'S' : 'M';
        continue;
      }
      out.push(c);
      state = 'M';
      i++;
    }
    if (state === 'M') out.push(' ');
    if (state === 'N' && line.trim() === '') out.push('\\par');
  }
  // the row ends with their star and optional argument
  const merged: string[] = [];
  for (let k = 0; k < out.length; k++) {
    if (out[k] === '\\\\') {
      let t = '\\\\';
      if (out[k + 1] === '*') t += out[++k];
      if (out[k + 1] === '[') {
        while (k + 1 < out.length && out[k] !== ']') t += out[++k];
      }
      merged.push('ROWEND' + t);
    } else merged.push(out[k]!);
  }
  return merged.filter((t, k) => {
    if (t !== ' ') return true;
    const prev = merged[k - 1];
    const next = merged[k + 1];
    const discards = (x: string | undefined) => x === '&' || (x !== undefined && x.startsWith('ROWEND')) || x === undefined;
    return !(discards(prev) || discards(next));
  });
}

function tidied(text: string, at: string, wrap = { mode: 'fill' as const, column: 80 }): { text: string; changes: Change[] } {
  const pos = text.indexOf(at);
  expect(pos, `"${at}" is in the text`).toBeGreaterThanOrEqual(0);
  const r = tidyTable(text, pos, { wrap });
  if (!r.ok) throw new Error(r.reason);
  return { text: applyChanges(text, r.changes), changes: r.changes };
}

function body(text: string, at: string): string {
  const span = tableAt(text, text.indexOf(at))!;
  return text.slice(span.beginEnd, span.endStart);
}

/** The checks every tidied table must pass. */
function check(before: string, after: string, changes: Change[], at: string): void {
  // only blank space changed
  for (const c of changes) {
    expect(before.slice(c.from, c.to)).toMatch(/^[ \t]*$/);
    expect(c.insert).toMatch(/^[ \t]*$/);
  }
  expect(after.replace(/[ \t]/g, '')).toBe(before.replace(/[ \t]/g, ''));
  expect(after.split('\n').length).toBe(before.split('\n').length);
  // TeX reads the same tokens, apart from the blanks the alignment discards
  expect(alignmentTokens(body(after, at))).toEqual(alignmentTokens(body(before, at)));
  // tidy is idempotent
  const again = tidyTable(after, after.indexOf(at), { wrap: { mode: 'fill', column: 80 } });
  expect(again.ok && again.changes).toEqual([]);
  // hard wrap leaves the result exactly as it is, in both modes
  for (const mode of ['fill', 'sentence'] as const) {
    const span = tableAt(after, after.indexOf(at))!;
    const w = formatChanges(after, { mode, column: 80 });
    expect(w.filter((c) => c.to > span.begin && c.from < span.end), mode).toEqual([]);
  }
}

describe('Tidy Table on real tables (corpus/)', () => {
  it('article: a tabular with \\hline rules and $…$ cells', () => {
    const before = corpus('article/main.tex');
    const { text: after, changes } = tidied(before, 'Ratio $r$');
    expect(changes.length).toBeGreaterThan(0);
    check(before, after, changes, 'Ratio $r$');
    const rows = body(after, 'Ratio $r$').split('\n').filter((l) => l.includes('&'));
    const amp1 = rows.map((l) => l.indexOf('&'));
    const amp2 = rows.map((l) => l.indexOf('&', l.indexOf('&') + 1));
    const ends = rows.map((l) => l.indexOf('\\\\'));
    expect(new Set(amp1).size).toBe(1);
    expect(new Set(amp2).size).toBe(1);
    expect(new Set(ends).size).toBe(1);
    expect(after).toContain('    $\\ge 4.64$ & $10000$ & infinitely bad');
  });

  it('fontspec: a tabular of numbers', () => {
    const before = corpus('fontspec/main.tex');
    const { text: after, changes } = tidied(before, '\\textsf{Year}');
    check(before, after, changes, '\\textsf{Year}');
    const rows = body(after, '\\textsf{Year}').split('\n').filter((l) => l.includes('&'));
    expect(new Set(rows.map((l) => l.indexOf('\\\\'))).size).toBe(1);
    expect(rows[1]).toBe('    1455          & 180             & 30.00          \\\\');
  });

  it('math: a pmatrix, a cases and an align whose rows continue on further lines', () => {
    const before = corpus('math/main.tex');
    for (const at of ['1 & 0 & 1 & 0', 'gcd(n, m)', 'I &= \\int_0^1']) {
      const r = tidyTable(before, before.indexOf(at), { wrap: { mode: 'fill', column: 80 } });
      expect(r.ok, at).toBe(true);
      if (!r.ok) continue;
      const after = applyChanges(before, r.changes);
      check(before, after, r.changes, at);
    }
    // the align's & line up; its continuation lines are left as they are
    const r = tidyTable(before, before.indexOf('I &= \\int_0^1'), { wrap: { mode: 'fill', column: 80 } });
    expect(r.ok && r.changes).toEqual([]);
    const cases = tidied(before, 'gcd(n, m)').text;
    expect(cases).toContain('    0 & \\text{otherwise},');
  });

  it('longtable-multicol: head rows lined up, \\multicolumn rows and \\endhead left alone', () => {
    const before = corpus('longtable-multicol/main.tex');
    const { text: after, changes } = tidied(before, 'Weight & Group');
    check(before, after, changes, 'Weight & Group');
    expect(after).toContain('\\multicolumn{7}{@{}l}{\\small\\itshape Table~\\ref{tab:elements},');
  });
});

describe('Tidy Table respects TeX', () => {
  const doc = (inner: string, env = 'tabular}{lll'): string => `\\documentclass{article}\n\\begin{document}\n\\begin{${env}}\n${inner}\n\\end{${env.split('}')[0]}}\n\\end{document}\n`;

  it('\\&, comments, braces, nested environments, \\verb', () => {
    const before = doc([
      '  A \\& B & {x & y} & c \\\\ % a & note \\\\',
      '  \\begin{tabular}{c}u & v\\end{tabular} & \\verb|&| & dd \\\\',
      '  e&f&g\\\\',
    ].join('\n'));
    const { text: after, changes } = tidied(before, 'A \\& B');
    check(before, after, changes, 'A \\& B');
    const lines = after.split('\n');
    expect(lines[3]).toBe('  A \\& B                               & {x & y}  & c  \\\\ % a & note \\\\');
    expect(lines[4]).toBe('  \\begin{tabular}{c}u & v\\end{tabular} & \\verb|&| & dd \\\\');
    expect(lines[5]).toBe('  e                                    & f        & g  \\\\');
  });

  it('\\multicolumn spans its columns; rules and \\\\[2pt] stay as they are', () => {
    const before = doc([
      '  \\toprule',
      '  \\multicolumn{2}{c}{Both} & Third\\\\[2pt]',
      '  \\midrule',
      '  a & bbbb & c \\\\ \\hline',
      '  aaaaa & b & ccc\\\\*[1ex]',
      '  \\bottomrule',
    ].join('\n'));
    const { text: after, changes } = tidied(before, 'Both');
    check(before, after, changes, 'Both');
    const lines = after.split('\n');
    expect(lines[4]).toBe('  \\multicolumn{2}{c}{Both} & Third \\\\[2pt]');
    // the \\multicolumn is wider than the two columns it spans: the second widens
    expect(lines[6]).toBe('  a     & bbbb             & c     \\\\ \\hline');
    expect(lines[7]).toBe('  aaaaa & b                & ccc   \\\\*[1ex]');
  });

  it('a control space at a cell\'s end is kept, and no space goes between \\\\ and [', () => {
    const before = doc('  a\\ & b\\\\[3pt]\n  cc & d \\\\');
    const { text: after, changes } = tidied(before, 'a\\ ');
    check(before, after, changes, 'a\\ ');
    expect(after).toContain('  a\\  & b \\\\[3pt]');
  });

  it('rows on the \\begin and \\end lines line up by the \\begin\'s column', () => {
    const before = '\\[ M = \\begin{pmatrix} 1 & 10 \\\\\n  100 & 1\\end{pmatrix} \\]\n';
    const { text: after, changes } = tidied(before, '100 & 1');
    check(before, after, changes, '100 & 1');
    expect(after).toBe('\\[ M = \\begin{pmatrix} 1   & 10 \\\\\n                       100 & 1\\end{pmatrix} \\]\n');
  });

  it('alignat\'s argument and an empty first column', () => {
    const before = '\\begin{alignat}{2}\n  x &= 1 &\\quad y &= 2 \\\\\n    &= 333 & z &= 4\n\\end{alignat}\n';
    const { text: after, changes } = tidied(before, 'x &= 1');
    check(before, after, changes, 'x &= 1');
    // `&=` stays glued where every row has it so
    expect(after).toBe('\\begin{alignat}{2}\n  x &= 1   & \\quad y &= 2 \\\\\n    &= 333 & z       &= 4\n\\end{alignat}\n');
  });
});

describe('Tidy Table leaves alone what it cannot line up', () => {
  const reason = (text: string, at: string): string => {
    const r = tidyTable(text, text.indexOf(at), { wrap: { mode: 'fill', column: 80 } });
    expect(r.ok).toBe(false);
    return r.ok ? '' : r.reason;
  };

  it('not in a table', () => {
    expect(reason('Some text & more.\n', 'more')).toMatch(/not in a table/);
  });

  it('a row\'s cells on several lines', () => {
    expect(reason('\\begin{tabular}{lll}\n  a &\n  b & c \\\\\n\\end{tabular}\n', 'a &')).toMatch(/several lines/);
  });

  it('two rows on one line', () => {
    expect(reason('$\\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}$\n', '1 & 0')).toMatch(/share a line/);
  });

  it('a row that would be too long', () => {
    const long = 'x'.repeat(70);
    expect(reason(`\\begin{tabular}{ll}\n  ${long} & a \\\\\n  b & ${long} \\\\\n\\end{tabular}\n`, 'b &')).toMatch(/columns wide/);
  });

  it('a row beginning on an earlier line than its cells', () => {
    expect(reason('\\begin{tabular}{ll}\n  \\textbf{long\n  name} & b \\\\\n\\end{tabular}\n', 'name}')).toMatch(/earlier line/);
  });
});

describe('what hard wrap does to table rows today', () => {
  it('formatting a whole file changes nothing inside tables, in both modes', () => {
    for (const rel of ['article/main.tex', 'fontspec/main.tex', 'math/main.tex', 'longtable-multicol/main.tex']) {
      const text = corpus(rel);
      const spans = environmentSpans(text).filter((s) => /tabular|longtable|align|matrix|cases/.test(s.name));
      expect(spans.length, rel).toBeGreaterThan(0);
      for (const mode of ['fill', 'sentence'] as const) {
        const changes = formatChanges(text, { mode, column: 40 });
        for (const s of spans) expect(changes.filter((c) => c.to > s.begin && c.from < s.end), `${rel} ${mode} ${s.name}`).toEqual([]);
      }
    }
  });

  it('typing in a row re-wraps nothing, even with ragged spacing and lines past the column', () => {
    const text = '\\begin{document}\nSome text.\n\\begin{tabular}{ll}\n  a   &   b \\\\\n  ccccccccccccccccccccccccccccccccccccccccccccccc & d \\\\\n\\end{tabular}\n\\end{document}\n';
    for (const mode of ['fill', 'sentence'] as const) {
      const at = text.indexOf('b \\\\') + 1;
      const after = text.slice(0, at) + 'x' + text.slice(at);
      expect(rewrapAfterEdit(after, { ranges: [{ from: at, to: at + 1 }], kind: 'type', cursor: at + 1 }, { mode, column: 20 })).toEqual([]);
    }
  });

  it('the formatter re-indents an indented \\begin{tabular} between paragraphs (not its rows); Tidy Table still tidies', () => {
    const table = corpus('article/main.tex').match(/ {2}\\begin\{tabular\}[^]*?\\end\{tabular\}/)![0];
    const text = `\\begin{document}\nSome text.\n\n${table}\n\nMore.\n\\end{document}\n`;
    const begin = text.indexOf('\\begin{tabular}');
    const end = text.indexOf('\\end{tabular}');
    for (const mode of ['fill', 'sentence'] as const) {
      const changes = formatChanges(text, { mode, column: 80 });
      // only the two lines' indentation: the rows are left alone
      expect(changes.map((c) => [c.from, c.to, c.insert]), mode).toEqual([[begin - 2, begin, ''], [end - 2, end, '']]);
    }
    const r = tidyTable(text, text.indexOf('Ratio $r$'), { wrap: { mode: 'fill', column: 80 } as never });
    expect(r.ok).toBe(true);
  });
});

describe('the command', () => {
  it('is one undo step and never enters the wrap filter', () => {
    const text = corpus('fontspec/main.tex');
    let state = EditorState.create({ doc: text, extensions: [history(), wrapSettings.of({ mode: 'fill', column: 80 })], selection: { anchor: text.indexOf('1501') } });
    const spec = tidyTableSpec(state);
    expect(spec.ok).toBe(true);
    if (!spec.ok) return;
    state = state.update(spec.spec).state;
    expect(state.doc.toString()).not.toBe(text);
    undo({ state, dispatch: (tr) => { state = tr.state; } });
    expect(state.doc.toString()).toBe(text);
  });

  it('blankChanges refuses anything but blank space', () => {
    expect(blankChanges('a & b', 'a&b')).toEqual([{ from: 1, to: 2, insert: '' }, { from: 3, to: 4, insert: '' }]);
    expect(blankChanges('a & b', 'a & c')).toBeNull();
  });
});
