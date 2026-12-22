/**
 * The lint's editor side (docs/09 §7 "Lint"): ChkTeX's warnings placed in the text, their fixes,
 * the settings' list, and the watch that asks for checks and maps their marks through later edits.
 * ChkTeX itself is not run here: the places come from its recorded outputs on the gate's made-up
 * documents (engines/test/chktex/expected, made by native ChkTeX).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EditorState, Text } from '@codemirror/state';
import type { Diagnostic } from '@texforge/protocol';
import { describe, expect, it } from 'vitest';

import { fixAt, offsetOfColumn, parseWarningList, rangeOfWarning, type LintReply, type LintRequest, type LintWarning } from '../src/lint/chktex.ts';
import { LintWatch } from '../src/lint/watch.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.resolve(here, '..', '..', '..', 'engines', 'test', 'chktex');

const warning = (code: number, line: number, column: number, length: number, message = ''): LintWarning => ({ code, kind: 'warning', line, column, length, message });
const doc = (s: string): Text => Text.of(s.split('\n'));

describe('where a warning is', () => {
  it('counts ChkTeX’s columns in bytes, with tabs expanded', () => {
    expect(offsetOfColumn('abc', 2)).toBe(2);
    expect(offsetOfColumn('\tx', 8)).toBe(1);
    expect(offsetOfColumn('ab\tx', 8)).toBe(3);
    expect(offsetOfColumn('ab\tx', 4, 4)).toBe(3);
    expect(offsetOfColumn('café x', 6)).toBe(5);
    expect(offsetOfColumn('😀 x', 5)).toBe(3);
    expect(offsetOfColumn('é\tx', 8)).toBe(2);
    expect(offsetOfColumn('short', 40)).toBe(5);
    // inside a tab's spaces: the tab, from its start to its end
    expect(offsetOfColumn('a\tx', 5)).toBe(1);
    expect(offsetOfColumn('a\tx', 5, 8, true)).toBe(2);
  });

  it('places native ChkTeX’s warnings on the text they are about (tabs, accents, emoji)', () => {
    for (const name of ['tabs-utf8', 'article', 'long', 'projectrc']) {
      const text = doc(fs.readFileSync(path.join(CORPUS, `${name}.tex`), 'utf8'));
      const rc = fs.existsSync(path.join(CORPUS, `${name}.chktexrc`)) ? fs.readFileSync(path.join(CORPUS, `${name}.chktexrc`), 'utf8') : '';
      const tab = Number(/TabSize = (\d+)/.exec(rc)?.[1] ?? 8);
      const recorded = JSON.parse(fs.readFileSync(path.join(CORPUS, 'expected', `${name}.json`), 'utf8')) as { stdout: string[] };
      for (const line of recorded.stdout) {
        const [, code, l, c, d] = line.split('\t').map(Number) as [number, number, number, number, number];
        const r = rangeOfWarning(text, warning(code, l, c, d), tab)!;
        const at = text.sliceString(r.from, r.to);
        const after = text.sliceString(r.to, r.to + 1);
        // the space before \\cite, or (at a line's start) the line break before it: the mark is on the backslash
        if (code === 2) expect(c === 1 ? [at] : [at, after], `${name}: ${line}`).toEqual(c === 1 ? ['\\'] : [' ', '\\']);
        if (code === 11) expect(at, `${name}: ${line}`).toBe('...');
        if (code === 8) expect(at, `${name}: ${line}`).toMatch(/^-+$/);
        if (code === 26) expect(at, `${name}: ${line}`).toMatch(/^[ \t]+$/);
      }
    }
  });

  it('keeps a warning on its line', () => {
    const t = doc('ab\ncd');
    expect(rangeOfWarning(t, warning(2, 1, 2, 40))).toEqual({ from: 1, to: 2 });
    expect(rangeOfWarning(t, warning(2, 3, 1, 1))).toBeNull();
  });
});

describe('the fixes', () => {
  const fixed = (s: string, code: number, from: number, to: number, message = ''): string | null => {
    const t = doc(s);
    const f = fixAt(t, code, message, from, to);
    if (!f) return null;
    return EditorState.create({ doc: t }).update({ changes: f.changes }).state.doc.toString();
  };

  it('puts ~ for the space before \\cite (and spaces around it), only there', () => {
    expect(fixed('see \\cite{x}', 2, 3, 4)).toBe('see~\\cite{x}');
    expect(fixed('see  \\cite{x}', 2, 4, 5)).toBe('see~\\cite{x}');
    expect(fixed('see \\cite{x}', 2, 4, 5)).toBeNull();
    expect(fixed('see x', 2, 3, 4)).toBeNull();
  });

  it('makes a range of digits an en dash, and leaves other dashes alone', () => {
    expect(fixed('pages 1-5', 8, 7, 8)).toBe('pages 1--5');
    expect(fixed('well-known', 8, 4, 5)).toBeNull();
    expect(fixed('a -- b', 8, 2, 4)).toBeNull();
  });

  it('writes the ellipsis ChkTeX names, keeping the space after it', () => {
    const m = 'You should use \\ldots to achieve an ellipsis.';
    expect(fixed('Wait... then', 11, 4, 7, m)).toBe('Wait\\ldots{} then');
    expect(fixed('Wait...', 11, 4, 7, m)).toBe('Wait\\ldots{}');
    expect(fixed('Wait..., then', 11, 4, 7, m)).toBe('Wait\\ldots, then');
    expect(fixed('$1, 2, ...$', 11, 7, 10, 'You should use \\cdots to achieve an ellipsis.')).toBe('$1, 2, \\cdots$');
    expect(fixed('Wait.. then', 11, 4, 6, m)).toBeNull();
  });

  it('deletes a space before \\label or punctuation, never a line’s indentation', () => {
    expect(fixed('Text \\label{a}', 24, 4, 5)).toBe('Text\\label{a}');
    expect(fixed('text , here', 26, 4, 5)).toBe('text, here');
    expect(fixed('  , here', 26, 1, 2)).toBeNull();
  });

  it('has none for a warning that is a matter of judgement', () => {
    expect(fixed('e.g. this', 12, 4, 5)).toBeNull();
    expect(fixed('\\LaTeX is', 1, 6, 7)).toBeNull();
  });
});

describe('the settings’ list', () => {
  it('reads -N and +N, and refuses anything else', () => {
    expect(parseWarningList('')).toEqual({ off: [], on: [] });
    expect(parseWarningList(' -24, -36 +46 ')).toEqual({ off: [24, 36], on: [46] });
    expect(parseWarningList('-1 -1 -1 ')).toEqual({ off: [1, 1, 1], on: [] });
    for (const bad of ['24', '-0', '-50', '+x', 'Menlo', '-2-3']) expect(parseWarningList(bad), bad).toBeNull();
  });
});

describe('the watch', () => {
  /** A pane with one file, a check that answers with `warnings`, and what it was told. */
  function setup(text: string, warnings: LintWarning[]) {
    let state = EditorState.create({ doc: text });
    const asked: LintRequest[] = [];
    const listed: Diagnostic[][] = [];
    let redraws = 0;
    let answer: LintReply = { status: 'ok', warnings, notes: [], tabSize: 8, ms: 1 };
    const watch = new LintWatch({
      shown: () => ({ file: 'a.tex', state }),
      state: () => state,
      check: async (r) => {
        asked.push(r);
        return answer;
      },
      redraw: () => redraws++,
      problems: (_file, items) => listed.push(items),
    });
    const edit = (from: number, to: number, insert: string): void => {
      const tr = state.update({ changes: { from, to, insert } });
      watch.changed('a.tex', state.doc, tr.changes, tr.newDoc);
      state = tr.state;
    };
    return { watch, asked, listed, get redraws() { return redraws; }, get state() { return state; }, edit, setAnswer: (a: LintReply) => (answer = a) };
  }
  const settle = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));

  it('checks when switched on, lists the warnings, and maps the marks through later typing', async () => {
    const t = setup('see \\cite{x}\n', [warning(2, 1, 4, 1, "Non-breaking space (`~') should have been used.")]);
    t.watch.configure(true, '');
    await settle();
    expect(t.asked.map((r) => r.text)).toEqual(['see \\cite{x}\n']);
    expect(t.listed.at(-1)!.map((d) => [d.kind, d.severity, d.line, d.message])).toEqual([['lint', 'info', 1, "Non-breaking space (`~') should have been used. (ChkTeX 2)"]]);
    expect(t.watch.marks('a.tex', t.state).map((m) => [m.from, m.to, m.fix?.title])).toEqual([[3, 4, 'Replace the space with ~']]);
    // typed before it: the mark moves with its text, before the next check
    t.edit(0, 0, 'We ');
    expect(t.watch.marks('a.tex', t.state).map((m) => [m.from, m.to])).toEqual([[6, 7]]);
    // the fix from Problems is worked out against the text now
    const f = t.watch.fixFor(t.listed.at(-1)![0]!);
    expect(f?.fix.changes).toEqual([{ from: 6, to: 7, insert: '~' }]);
  });

  it('drops a mark whose text was deleted, and has no fix once the text changed', async () => {
    const t = setup('see \\cite{x}\n', [warning(2, 1, 4, 1)]);
    t.watch.configure(true, '');
    await settle();
    t.edit(3, 4, '');
    expect(t.watch.marks('a.tex', t.state)).toEqual([]);
    expect(t.watch.fixFor(t.listed.at(-1)![0]!)).toBeNull();
  });

  it('clears its marks and Problems when switched off, and a change of warnings checks again', async () => {
    const t = setup('see \\cite{x}\n', [warning(2, 1, 4, 1)]);
    t.watch.configure(true, '');
    await settle();
    t.watch.configure(true, '-2');
    await settle();
    expect(t.asked.length).toBe(2);
    t.watch.configure(false, '-2');
    expect(t.listed.at(-1)).toEqual([]);
    expect(t.watch.marks('a.tex', t.state)).toEqual([]);
  });

  it('says once in Problems that a check failed', async () => {
    const t = setup('x\n', []);
    t.setAnswer({ status: 'timeout', message: 'the check took longer than 4 s and was stopped' });
    t.watch.configure(true, '');
    await settle();
    expect(t.listed.at(-1)!.map((d) => d.message)).toEqual(['ChkTeX: the check took longer than 4 s and was stopped']);
  });
});
