/**
 * The shipped LaTeX snippets (src/snippets/latex.snippets, docs/18 §3.1): the file reads without a
 * problem, and typing in a document gives what the snippets promise, only where they belong
 * (mathematics, text, the start of a line), never inside a command's name.
 */

import { readFileSync } from 'node:fs';

import { history } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { fieldMove, insertSupport } from '../../src/insert.ts';
import { latex } from '../../src/latex.ts';
import { quoteSpec } from '../../src/pairs.ts';
import { findMatches, snippetConfig, snippetSpec } from '../../src/snippets/editor.ts';
import { parseSnippetFile } from '../../src/snippets/file.ts';
import { SnippetLibrary } from '../../src/snippets/library.ts';

const TEXT = readFileSync(new URL('../../src/snippets/latex.snippets', import.meta.url), 'utf8');
const library = new SnippetLibrary([{ source: 'builtin', file: 'latex.snippets', text: TEXT }]);
const ext = (): Extension[] => [history(), indentUnit.of('  '), latex(), insertSupport(), snippetConfig.of({ library, enabled: true, auto: true }), EditorState.allowMultipleSelections.of(true)];

const at = (doc: string): EditorState => {
  const i = doc.indexOf('|');
  return EditorState.create({ doc: doc.replace('|', ''), selection: EditorSelection.cursor(i), extensions: ext() });
};
const shown = (s: EditorState): string => {
  const h = s.selection.main.head;
  return s.doc.sliceString(0, h) + '|' + s.doc.sliceString(h);
};

/**
 * Type `text` a character at a time, as the editor's input does (TeX's quotes in text, pairs.ts);
 * after each, what expands as typed does (declarative ones only).
 */
function typeIn(s: EditorState, text: string): EditorState {
  for (const ch of text) {
    const r = s.selection.main;
    const quote = quoteSpec(s, r.from, r.to, ch);
    s = quote ? s.update(quote).state : s.update(s.replaceSelection(ch), { userEvent: 'input.type' }).state;
    const m = findMatches(s, true)[0];
    if (m && !m.snippet.code) s = s.update(snippetSpec(s, m.snippet, { from: m.from, to: s.selection.main.head, captures: m.captures })).state;
  }
  return s;
}
const tab = (s: EditorState): EditorState => {
  const m = findMatches(s, false)[0];
  if (m) return s.update(snippetSpec(s, m.snippet, { from: m.from, to: s.selection.main.head, captures: m.captures })).state;
  return s.update(fieldMove(s, 1)!).state;
};

describe('the shipped snippets', () => {
  it('read without a problem', () => {
    const f = parseSnippetFile(TEXT, 'latex.snippets');
    expect(f.problems.filter((p) => p.severity === 'error')).toEqual([]);
    expect(library.problems.filter((p) => p.severity === 'error')).toEqual([]);
    expect(library.snippets.length).toBeGreaterThan(80);
    expect(library.commands.map((c) => c.id)).toEqual(expect.arrayContaining(['script.builtin.grow-delimiters', 'script.builtin.shrink-delimiters', 'script.builtin.selection-to-command']));
  });

  it('go into mathematics from text, and only from text', () => {
    expect(shown(typeIn(at('Let |'), 'mk'))).toBe('Let $|$');
    expect(shown(typeIn(at('$a |$'), 'mk'))).toBe('$a mk|$');
    expect(shown(typeIn(at('Then |'), 'dm'))).toBe('Then \\[\n  |\n\\]');
    // in words they stay words
    expect(shown(typeIn(at('|'), 'admit'))).toBe('admit|');
  });

  it('make fractions of what is before', () => {
    expect(shown(typeIn(at('$|$'), '//'))).toBe('$\\frac{|}{}$');
    expect(shown(typeIn(at('$|$'), 'a/'))).toBe('$\\frac{a}{|}$');
    expect(shown(typeIn(at('$|$'), '\\pi/'))).toBe('$\\frac{\\pi}{|}$');
    expect(shown(typeIn(at('$|$'), 'x_1/'))).toBe('$\\frac{x_1}{|}$');
    expect(shown(typeIn(at('$|$'), '(a+(b-c))/'))).toBe('$\\frac{a+(b-c)}{|}$');
    // not in text
    expect(shown(typeIn(at('and/or |'), 'a/'))).toBe('and/or a/|');
  });

  it('write subscripts and postfix accents, never inside a command', () => {
    expect(shown(typeIn(at('$|$'), 'x1'))).toBe('$x_1|$');
    expect(shown(typeIn(at('$|$'), 'x12'))).toBe('$x_{12}|$');
    expect(shown(typeIn(at('$|$'), 'xhat'))).toBe('$\\hat{x}|$');
    expect(shown(typeIn(at('$|$'), 'vbar'))).toBe('$\\bar{v}|$');
    expect(shown(typeIn(at('$|$'), '\\alpha.vec'))).toBe('$\\vec{\\alpha}|$');
    expect(shown(typeIn(at('$|$'), 'AB.overline'))).toBe('$\\overline{AB}|$');
    expect(shown(typeIn(at('$a|$'), '\\cdot b'))).toBe('$a\\cdot b|$');
    expect(shown(typeIn(at('$|$'), '\\widehat'))).toBe('$\\widehat|$');
    expect(shown(typeIn(at('$|$'), '\\sqcup'))).toBe('$\\sqcup|$');
    expect(shown(typeIn(at('$|$'), '\\log2'))).toBe('$\\log2|$');
  });

  it('write Greek letters by AUCTeX’s keys, and symbols, in mathematics', () => {
    expect(shown(typeIn(at('$|$'), '`a+`G+`vf'))).toBe('$\\alpha+\\Gamma+\\varphi|$');
    expect(shown(typeIn(at('$|$'), '`j `q `J `vj'))).toBe('$\\theta \\chi \\Theta \\vartheta|$');
    // AUCTeX gives iota no key: `i is \in, `I \infty
    expect(shown(typeIn(at('$x |$'), '`i `I'))).toBe('$x \\in \\infty|$');
    expect(shown(typeIn(at('$|$'), 'x<=y'))).toBe('$x\\le y|$');
    expect(shown(typeIn(at('$|$'), 'RR'))).toBe('$\\mathbb{R}|$');
    expect(shown(typeIn(at('$|$'), 'mcF'))).toBe('$\\mathcal{F}|$');
    // in text a backtick opens TeX's quotes and `a stays as typed; no `;` triggers remain
    expect(shown(typeIn(at('Say |'), '`a'))).toBe("Say `a|'");
    expect(shown(typeIn(at('Say |'), "``a''"))).toBe("Say ``a''|");
    expect(shown(typeIn(at('$|$'), ';a;c;Q;vq'))).toBe('$;a;c;Q;vq|$');
    // inside `mk`'s field, as typed
    expect(shown(typeIn(at('Let |'), 'mk`a'))).toBe('Let $\\alpha|$');
    // inside `dm`'s field, an indented empty line until something is typed on it
    expect(shown(typeIn(at('Then |'), 'dm`'))).toBe('Then \\[\n  `|\n\\]');
    expect(shown(typeIn(at('Then |'), 'dm`a'))).toBe('Then \\[\n  \\alpha|\n\\]');
    expect(shown(typeIn(at('Then |'), 'dm`a + `b'))).toBe('Then \\[\n  \\alpha + \\beta|\n\\]');
    // and in the body of an equation, a line of spaces of its own
    expect(shown(typeIn(at('\\begin{equation}\n  |\n\\end{equation}'), '`a'))).toBe('\\begin{equation}\n  \\alpha|\n\\end{equation}');
  });

  it('have every AUCTeX Greek key, and nothing else under a backtick', () => {
    const keys: Record<string, string> = {
      a: 'alpha', b: 'beta', g: 'gamma', d: 'delta', e: 'epsilon', z: 'zeta', h: 'eta', j: 'theta', k: 'kappa', l: 'lambda',
      m: 'mu', n: 'nu', x: 'xi', p: 'pi', r: 'rho', s: 'sigma', t: 'tau', u: 'upsilon', f: 'phi', q: 'chi', y: 'psi', w: 'omega',
      G: 'Gamma', D: 'Delta', J: 'Theta', L: 'Lambda', X: 'Xi', P: 'Pi', S: 'Sigma', U: 'Upsilon', F: 'Phi', Y: 'Psi', W: 'Omega',
      ve: 'varepsilon', vj: 'vartheta', vp: 'varpi', vr: 'varrho', vs: 'varsigma', vf: 'varphi', i: 'in', I: 'infty',
    };
    for (const [k, v] of Object.entries(keys)) expect(shown(typeIn(at('$|$'), '`' + k)), k).toBe(`$\\${v}|$`);
    const backtick = library.snippets.filter((s) => s.trigger.startsWith('`'));
    expect(backtick.map((s) => s.trigger.slice(1)).sort()).toEqual(Object.keys(keys).sort());
    expect(backtick.every((s) => s.auto && JSON.stringify(s.context) === JSON.stringify(backtick[0]!.context))).toBe(true);
    expect(library.snippets.filter((s) => s.trigger.startsWith(';'))).toEqual([]);
  });

  it('give environments with Tab at the start of a line, with the name mirrored', () => {
    let s = tab(at('beg|'));
    s = typeIn(s, 'proof');
    expect(s.doc.toString()).toBe('\\begin{proof}\n  \n\\end{proof}');
    // as typed at the start of a line in prose, nothing happens
    expect(shown(typeIn(at('|'), 'began'))).toBe('began|');
    expect(shown(typeIn(at('|'), 'items'))).toBe('items|');
  });

  it('make a label of a section title', () => {
    let s = tab(at('sec|'));
    s = s.update(s.replaceSelection('Main Results, Part 2'), { userEvent: 'input.type' }).state;
    expect(s.doc.toString()).toBe('\\section{Main Results, Part 2}\\label{sec:main-results-part-2}\n');
  });

  it('grow delimiters with a field inside', () => {
    expect(shown(typeIn(at('$|$'), 'lr('))).toBe('$\\left( | \\right)$');
  });
});
