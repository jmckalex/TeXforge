/**
 * Snippets on editor states (docs/18 §3.4, §4, §5): contexts from the tokeniser (mathematics as
 * the editor colours it, `\text{}` inside it, comments, verbatim, environments from tokens,
 * arguments, the preamble), finding the trigger at the cursor, and the expansion's transaction:
 * fields with mirrors that are selected together, transformations followed in the same
 * transaction, nested stops dropped when overwritten, a snippet inside a field and its outer
 * fields going on, one undo step.
 */

import { history, undo } from '@codemirror/commands';
import { ensureSyntaxTree, indentUnit } from '@codemirror/language';
import { EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { fieldMove, hasInsertFields, insertSupport, setFields } from '../../src/insert.ts';
import { latex, texStateAt } from '../../src/latex.ts';
import { findMatches, snippetConfig, snippetSpec } from '../../src/snippets/editor.ts';
import { SnippetLibrary } from '../../src/snippets/library.ts';
import { argumentAt, contextFactsAt, environmentsAt } from '../../src/snippets/tex-context.ts';

// a snippet file, line by line (its `${…}` must not be JavaScript's)
const SNIPPETS = [
  '',
  'context math',
  'snippet "([A-Za-z])(\\d)" "subscript" rA',
  '\\1_\\2',
  'endsnippet',
  '',
  'context text',
  'snippet mk "inline math" wA',
  '$${1}$$0',
  'endsnippet',
  '',
  'context math',
  'snippet // "fraction" iA',
  '\\frac{$1}{$2}$0',
  'endsnippet',
  '',
  'snippet beg "environment" b',
  '\\begin{${1:env}}',
  '	$0',
  '\\end{$1}',
  'endsnippet',
  '',
  'snippet lab "label from title"',
  '\\section{${1:Title}}\\label{sec:${1/\\W+/-/g}}$0',
  'endsnippet',
  '',
  'snippet ff "nested"',
  '${1:\\frac{${2:a}}{${3:b}}}$0',
  'endsnippet',
  '',
  'context env itemize',
  'snippet it "item" b',
  '\\item $0',
  'endsnippet',
  '',
  'context begin',
  'snippet ali "align name" iA',
  'align*',
  'endsnippet',
  '',
].join('\n');

const library = new SnippetLibrary([{ source: 'user', file: 'test.snippets', text: SNIPPETS }]);
const ext = (): Extension[] => [history(), indentUnit.of('  '), latex(), insertSupport(), snippetConfig.of({ library, enabled: true, auto: true }), EditorState.allowMultipleSelections.of(true)];
const at = (doc: string): EditorState => {
  const i = doc.indexOf('|');
  return EditorState.create({ doc: doc.replace('|', ''), selection: EditorSelection.cursor(i), extensions: ext() });
};
const mark = (s: EditorState): string => {
  let out = s.doc.toString();
  for (const r of [...s.selection.ranges].reverse()) out = out.slice(0, r.from) + (r.empty ? '|' : `[${out.slice(r.from, r.to)}]`) + out.slice(r.to);
  return out;
};
/** Expand the best match at the cursor (Tab, or as typed with `auto`). */
const expand = (s: EditorState, auto = false): EditorState => {
  const m = findMatches(s, auto)[0];
  expect(m, `a snippet at ${mark(s)}`).toBeDefined();
  return s.update(snippetSpec(s, m!.snippet, { from: m!.from, to: s.selection.main.head, captures: m!.captures })).state;
};
const type = (s: EditorState, text: string): EditorState => s.update(s.replaceSelection(text), { userEvent: 'input.type' }).state;
const tab = (s: EditorState): EditorState => s.update(fieldMove(s, 1)!).state;

describe('contexts from the tokeniser', () => {
  it('knows mathematics as the editor colours it', () => {
    expect(texStateAt(at('$x|$'), 2).math).toBe('$');
    const facts = (doc: string) => {
      const s = at(doc);
      return contextFactsAt(s, s.selection.main.head);
    };
    expect(facts('a $x| y$').math).toBe('inline');
    expect(facts('\\[ x| \\]').math).toBe('display');
    expect(facts('\\begin{align}\n  a = b|\n\\end{align}').math).toBe('display');
    expect(facts('\\begin{align}\n  a = b\n\\end{align}\nafter|').math).toBeNull();
    expect(facts('$a \\text{in words|} b$').math).toBeNull();
    expect(facts('text % $x|').math).toBeNull();
    expect(facts('text % $x|').comment).toBe(true);
    expect(facts('\\begin{verbatim}\n$x|\n\\end{verbatim}').verbatim).toBe(true);
    expect(facts('\\begin{verbatim}\n$x|\n\\end{verbatim}').math).toBeNull();
  });

  it('finds environments from tokens, skipping comments and verbatim', () => {
    const s = at('\\begin{document}\n% \\begin{itemize}\n\\begin{enumerate}\n\\begin{verbatim}\\begin{x}\\end{verbatim}\n\\item a|\n\\end{enumerate}\n\\end{document}');
    expect(environmentsAt(s, s.selection.main.head)).toEqual(['enumerate', 'document']);
  });

  it('finds the command whose argument holds the cursor', () => {
    const s = at('see \\ref{fig:|}');
    expect(argumentAt(s, s.selection.main.head)?.name).toBe('ref');
    const b = at('\\begin{|}');
    expect(contextFactsAt(b, b.selection.main.head).begin).toBe(true);
    const n = at('\\section[short]{Long {nested} ti|tle}');
    expect(argumentAt(n, n.selection.main.head)?.name).toBe('section');
  });

  it('counts each brace of a run the tokeniser makes one token (`{}`, `}}`, `{}{`)', () => {
    const arg = (doc: string) => {
      const s = at(doc);
      return argumentAt(s, s.selection.main.head)?.name ?? null;
    };
    expect(arg('\\caption{}\n\\label{tab:}\nafter|')).toBeNull();
    expect(arg('\\caption{|}')).toBe('caption');
    expect(arg('\\textbf{a{}b |}')).toBe('textbf');
    expect(arg('\\frac{a}{b{c}}|')).toBeNull();
  });

  it('knows the preamble', () => {
    const doc = '\\documentclass{article}\n\\usepackage{x}|\n\\begin{document}\nbody\n\\end{document}';
    const s = at(doc);
    expect(contextFactsAt(s, s.selection.main.head).preamble).toBe(true);
    const t = at(doc.replace('|', '').replace('body', 'bo|dy'));
    expect(contextFactsAt(t, t.selection.main.head).preamble).toBe(false);
    expect(contextFactsAt(at('no document here|'), 17).preamble).toBe(false);
  });
});

describe('the dollars `mk` leaves (an empty field between two `$`)', () => {
  /** The token the editor colours at `pos` ('math' for mathematics). */
  const colour = (s: EditorState, pos: number): string => ensureSyntaxTree(s, s.doc.length, 5000)!.resolveInner(pos, 1).name;
  const where = (s: EditorState, text: string): number => s.doc.toString().indexOf(text) + 1;

  it('are an empty inline formula while the field is live, not `$$`', () => {
    let s = expand(at('Let mk|, then x.\nMore of it.\n\nAfter.'), true);
    expect(mark(s)).toBe('Let $|$, then x.\nMore of it.\n\nAfter.');
    for (const w of ['then', 'More', 'After']) {
      expect(colour(s, where(s, w)), w).not.toBe('math');
      expect(texStateAt(s, where(s, w)).math, w).toBe('');
    }
    // inside the field it is mathematics, so `//` and the Greek letters expand there
    const facts = contextFactsAt(s, s.selection.main.head);
    expect(facts.math).toBe('inline');
    // typed into and emptied again, the field is still live, and the same
    s = type(s, 'x');
    expect(colour(s, where(s, 'then'))).not.toBe('math');
    const h = s.selection.main.head;
    s = s.update({ changes: { from: h - 1, to: h }, userEvent: 'delete.backward' }).state;
    expect(mark(s)).toBe('Let $|$, then x.\nMore of it.\n\nAfter.');
    expect(hasInsertFields(s)).toBe(true);
    expect(colour(s, where(s, 'More'))).not.toBe('math');
    expect(texStateAt(s, where(s, 'More')).math).toBe('');
    // the field ends with nothing typed (Escape): the document is as it was, and so are the colours
    s = s.update({ effects: setFields.of(null) }).state;
    expect(colour(s, where(s, 'More'))).not.toBe('math');
    // the next edit there reads `$$` as TeX does, display mathematics to the end of the paragraph
    s = s.update({ changes: { from: s.doc.line(1).to, insert: ' ' } }).state;
    expect(colour(s, where(s, 'More'))).toBe('math');
    expect(colour(s, where(s, 'After'))).not.toBe('math');
  });

  it('are `$$` when no field is between them', () => {
    const s = at('Let $$, then x.\nMore of it|.\n\nAfter.');
    expect(texStateAt(s, where(s, 'More')).math).toBe('$$');
    expect(colour(s, where(s, 'More'))).toBe('math');
    expect(texStateAt(s, where(s, 'After')).math).toBe('');
    expect(colour(s, where(s, 'After'))).not.toBe('math');
  });
});

describe('finding a trigger', () => {
  it('expands automatic snippets only where their context holds', () => {
    expect(findMatches(at('$x2|$'), true).map((m) => m.snippet.description)).toEqual(['subscript']);
    expect(findMatches(at('x2|'), true)).toEqual([]);
    expect(findMatches(at('a mk|'), true).map((m) => m.snippet.trigger)).toEqual(['mk']);
    expect(findMatches(at('$a mk|$'), true)).toEqual([]);
    expect(findMatches(at('\\begin{itemize}\n  it|'), false).map((m) => m.snippet.trigger)).toEqual(['it']);
    expect(findMatches(at('\\begin{enumerate}\n  it|'), false)).toEqual([]);
    expect(findMatches(at('\\begin{ali|'), true).map((m) => m.snippet.trigger)).toEqual(['ali']);
  });

  it('waits for Tab for the others, and is off when snippets are off', () => {
    expect(findMatches(at('beg|'), true)).toEqual([]);
    expect(findMatches(at('beg|'), false)).toHaveLength(1);
    const off = EditorState.create({ doc: 'beg', selection: EditorSelection.cursor(3), extensions: [...ext(), snippetConfig.of({ library, enabled: false, auto: true })] });
    expect(findMatches(off, false)).toEqual([]);
  });
});

describe('expanding', () => {
  it('writes captures and leaves the cursor at the end, as one undo step', () => {
    const s = expand(at('$x2|$'), true);
    expect(mark(s)).toBe('$x_2|$');
    expect(hasInsertFields(s)).toBe(false);
    expect(mark(s.update({}).state)).toBe('$x_2|$');
    const before = at('$x2|$');
    let u = expand(before, true);
    const r = undo({ state: u, dispatch: (tr) => (u = tr.state) });
    expect(r).toBe(true);
    expect(u.doc.toString()).toBe('$x2$');
  });

  it('selects mirrors together, so typing edits both', () => {
    let s = expand(at('beg|'));
    expect(mark(s)).toBe('\\begin{[env]}\n  \n\\end{[env]}');
    s = type(s, 'proof');
    expect(s.doc.toString()).toBe('\\begin{proof}\n  \n\\end{proof}');
    s = tab(s);
    expect(mark(s)).toBe('\\begin{proof}\n  |\n\\end{proof}');
    expect(hasInsertFields(s)).toBe(false);
  });

  it('follows a transformation in the same transaction', () => {
    let s = expand(at('lab|'));
    expect(mark(s)).toBe('\\section{[Title]}\\label{sec:Title}');
    s = type(s, 'Main Result');
    expect(s.doc.toString()).toBe('\\section{Main Result}\\label{sec:Main-Result}');
    let u = s;
    undo({ state: u, dispatch: (tr) => (u = tr.state) });
    expect(u.doc.toString()).toBe('\\section{Title}\\label{sec:Title}');
  });

  it('drops nested stops when their field is typed over, keeps them otherwise', () => {
    let s = expand(at('ff|'));
    expect(mark(s)).toBe('[\\frac{a}{b}]');
    s = type(s, 'x');
    s = tab(s);
    expect(mark(s)).toBe('x|');
    let k = expand(at('ff|'));
    k = tab(k);
    expect(mark(k)).toBe('\\frac{[a]}{b}');
  });

  it('expands a snippet inside a field and goes on with the outer fields', () => {
    let s = expand(at('a mk|'), true);
    // `a mk` → `a $|$` with the field in the dollars
    expect(mark(s)).toBe('a $|$');
    s = type(s, 'x');
    s = type(s, '/');
    s = type(s, '/');
    s = expand(s, true);
    expect(mark(s)).toBe('a $x\\frac{|}{}$');
    s = type(s, '1');
    s = tab(s);
    s = type(s, '2');
    s = tab(s);
    expect(mark(s)).toBe('a $x\\frac{1}{2}|$');
    // the inner fields have ended; the outer snippet's next stop is its end
    expect(hasInsertFields(s)).toBe(true);
    s = tab(s);
    expect(mark(s)).toBe('a $x\\frac{1}{2}$|');
    expect(hasInsertFields(s)).toBe(false);
  });
});
