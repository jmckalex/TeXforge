/**
 * The editor's features on editor states (no DOM): the tokeniser and its agreement with the
 * wrap engine on verbatim regions, folding, environment matching and renaming, Enter after
 * `\begin{x}`, completion sources, diagnostics, which transactions the wrapper acts on, the
 * re-wrap commands, Tab re-indenting as AUCTeX's does, and soft wrap's compartment and hanging
 * indents.
 */

import { CompletionContext, insertBracket, type CompletionResult, type CompletionSource } from '@codemirror/autocomplete';
import { history, redo, selectAll, undo } from '@codemirror/commands';
import { ensureSyntaxTree, StringStream } from '@codemirror/language';
import { ChangeSet, EditorSelection, EditorState, Text, Transaction, type StateCommand } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { environmentPredicates, formatChanges, formatParagraph, resolveSettings, applyChanges, type UnwrapResult, type WrapSettings } from '@texforge/wrap';
import { describe, expect, it } from 'vitest';
import { FileBuffer } from '../src/buffer.ts';
import {
  citationSource, commandSource, environmentSource, fileSource, referenceSource, type CompletionData,
} from '../src/completion.ts';
import { DiagnosticStore, rangeOf } from '../src/diagnostics.ts';
import { dollarFields, envTagAt, latex, matchingEnvTag, texFoldRange, texParser, texStateAt } from '../src/latex.ts';
import { environmentRename, pairs, quoteSpec } from '../src/pairs.ts';
import { contextFactsAt } from '../src/snippets/tex-context.ts';
import {
  editKind, hardWrap, hardWrapBroke, isOptionQ, newlineSpec, reindentLines, repairSelection, rewrapFile, rewrapParagraph, setWrapMark, toggleKeptBreak, unwrapParagraphs, unwrapReport,
  wrapMarkField, wrapSettings, wrapStatus,
} from '../src/wrap.ts';
import { editorExtensions, tabKey, wrapCompartment, wrapExtension } from '../src/setup.ts';
import { hangColumns, hangingIndents, indentColumns, itemStepOf } from '../src/soft-wrap.ts';

/** The token type of every character of every line, by the stream tokeniser. */
function tokens(text: string): Array<Array<string | null>> {
  const state = texParser.startState!(2);
  const out: Array<Array<string | null>> = [];
  for (const line of text.split('\n')) {
    const types: Array<string | null> = new Array(line.length).fill(null);
    if (line === '') texParser.blankLine?.(state, 2);
    const s = new StringStream(line, 8, 2);
    while (!s.eol()) {
      const t = texParser.token(s, state);
      for (let i = s.start; i < s.pos; i++) types[i] = t;
      s.start = s.pos;
    }
    out.push(types);
  }
  return out;
}

function run(cmd: StateCommand, state: EditorState): EditorState {
  let out = state;
  cmd({ state, dispatch: (tr) => { out = tr.state; } });
  return out;
}

describe('the tokeniser', () => {
  it('reads commands, comments, mathematics and verbatim', () => {
    const t = tokens('\\section{Intro} text % note\n$x^2$ and \\verb|a%b| end');
    expect(t[0]![0]).toBe('keyword');
    expect(t[0]![9]).toBe('heading');
    expect(t[0]![22]).toBe('comment');
    expect(t[1]![1]).toBe('math');
    expect(t[1]![17]).toBe('verbatim'); // the % inside \verb is no comment
    expect(t[1]![22]).toBe(null);
    // fancyvrb's \Verb, as the wrap engine reads it (tables.ts): the % and the brace are verbatim
    const v = tokens('a \\Verb*[x]|%{| b \\Verb{c%} d \\spverb|e%| f')[0]!;
    expect([v.indexOf('verbatim'), v[13], v[25], v[27], v[39], v.at(-1)]).toEqual([12, 'verbatim', 'verbatim', null, 'verbatim', null]);
  });

  it('agrees with the wrap engine on which environments are verbatim', () => {
    const names = ['verbatim', 'Verbatim', 'lstlisting', 'minted', 'comment', 'mycode', 'examplebox', 'foo', 'bar', 'itemize', 'equation', 'tabular', 'quote', 'shellcode'];
    const preambles = [
      '',
      '\\lstnewenvironment{foo}{}{}\n\\newenvironment{examplebox}{}{}\n',
      '\\DefineVerbatimEnvironment{bar}{Verbatim}{}\n\\newtheorem{shellcode}{Shell}\n',
    ];
    for (const pre of preambles) {
      for (const name of names) {
        const text = `${pre}\\begin{${name}}\n  a   %  b\n\\end{${name}}\nafter % c\n`;
        const preds = environmentPredicates(text, resolveSettings());
        const lines = tokens(text);
        const inner = lines[text.split('\n').indexOf('  a   %  b')]!;
        const verbatim = inner.every((x) => x === 'verbatim');
        expect(verbatim, `${JSON.stringify(pre)} ${name}`).toBe(preds.isVerbatimEnv(name));
        // and the line after the environment is TeX again
        const after = lines[text.split('\n').indexOf('after % c')]!;
        expect(after[6]).toBe('comment');
      }
    }
  });

  it('ends `$`, `$$`, `\\(` and `\\[` mathematics at a blank line, as TeX does (no \\par in mathematics)', () => {
    for (const open of ['$', '$$', '\\(', '\\[']) {
      const t = tokens(`A stray ${open} here\nstill maths\n\nNot maths.`);
      expect(t[1]![0], open).toBe('math');
      expect(t[3]![0], open).toBe(null);
    }
    // a line of spaces is a blank line to TeX too
    expect(tokens('A stray $$ here\n  \t\nNot maths.')[2]![0]).toBe(null);
    // within the paragraph a display goes on, and ends at its `$$`
    const d = tokens('$$\nx = y\n$$ after');
    expect(d[1]![0]).toBe('math');
    expect(d[2]![3]).toBe(null);
    // an environment ends at its \end, and verbatim keeps its blank lines
    expect(tokens('\\begin{align}\na\n\nb\n\\end{align}')[3]![0]).toBe('math');
    expect(tokens('\\begin{verbatim}\n$a\n  \nb\n\\end{verbatim}')[3]![0]).toBe('verbatim');
  });
});

describe('a `$` pair just typed (`$|$`)', () => {
  const at = (doc: string): EditorState => {
    const cursors = [...doc.matchAll(/\|/g)].map((m, i) => m.index! - i);
    return EditorState.create({
      doc: doc.replace(/\|/g, ''),
      selection: EditorSelection.create(cursors.map((c) => EditorSelection.cursor(c))),
      extensions: [latex(), pairs(), EditorState.allowMultipleSelections.of(true)],
    });
  };
  /** Type `ch` as the editor does: the pairing first, else the character. */
  const key = (s: EditorState, ch: string): EditorState => (insertBracket(s, ch) ?? s.update(s.replaceSelection(ch), { userEvent: 'input.type' })).state;
  const shown = (s: EditorState): string => {
    let out = s.doc.toString();
    for (const r of [...s.selection.ranges].reverse()) out = out.slice(0, r.head) + '|' + out.slice(r.head);
    return out;
  };
  const colour = (s: EditorState, word: string): string => ensureSyntaxTree(s, s.doc.length, 5000)!.resolveInner(s.doc.toString().indexOf(word) + 1, 1).name;

  it('is an empty inline formula while the cursor is between, not `$$`', () => {
    let s = key(at('Let |, then x.\nMore of it.\n\nAfter.'), '$');
    expect(shown(s)).toBe('Let $|$, then x.\nMore of it.\n\nAfter.');
    expect(colour(s, 'then')).not.toBe('math');
    expect(colour(s, 'More')).not.toBe('math');
    expect(texStateAt(s, s.doc.toString().indexOf('More')).math).toBe('');
    // snippets see inline mathematics between the dollars
    expect(contextFactsAt(s, s.selection.main.head).math).toBe('inline');
    // something typed inside, and taken out again: still inline
    s = key(s, 'x');
    expect(shown(s)).toBe('Let $x|$, then x.\nMore of it.\n\nAfter.');
    expect(colour(s, 'then')).not.toBe('math');
    const h = s.selection.main.head;
    s = s.update({ changes: { from: h - 1, to: h }, userEvent: 'delete.backward' }).state;
    expect(s.facet(dollarFields)).toHaveLength(1);
    expect(colour(s, 'More')).not.toBe('math');
  });

  it('is display mathematics when `$$` is typed on purpose, or once the cursor has left', () => {
    // `$` twice: the second steps over the closing one, and what follows is display mathematics
    let s = key(key(at('Let |, then x.\nMore of it.\n\nAfter.'), '$'), '$');
    expect(shown(s)).toBe('Let $$|, then x.\nMore of it.\n\nAfter.');
    expect(s.facet(dollarFields)).toEqual([]);
    s = key(s, ' ');
    expect(colour(s, 'then')).toBe('math');
    expect(colour(s, 'After')).not.toBe('math');
    // typed, then left: the next edit there reads `$$`
    s = key(at('Let |, then x.\nMore.'), '$');
    s = s.update({ selection: EditorSelection.cursor(s.doc.length) }).state;
    expect(s.facet(dollarFields)).toEqual([]);
    s = s.update({ changes: { from: 0, insert: 'So ' }, userEvent: 'input.type' }).state;
    expect(colour(s, 'More')).toBe('math');
    // pasted, or a `$` typed before one already there: `$$`
    s = at('Let |, then x.');
    s = s.update(s.replaceSelection('$$'), { userEvent: 'input.paste' }).state;
    expect(colour(s, 'then')).toBe('math');
    s = key(at('Let |$, then x.'), '$');
    expect(shown(s)).toBe('Let $|$, then x.');
    expect(colour(s, 'then')).toBe('math');
  });

  it('works at every cursor', () => {
    let s = key(at('One |, a.\nTwo |, b.\nThree c.'), '$');
    expect(shown(s)).toBe('One $|$, a.\nTwo $|$, b.\nThree c.');
    expect(s.facet(dollarFields)).toHaveLength(2);
    for (const w of ['a.', 'b.', 'Three']) expect(colour(s, w), w).not.toBe('math');
    for (const r of s.selection.ranges) expect(contextFactsAt(s, r.head).math).toBe('inline');
  });
});

describe('environments and folding', () => {
  const doc = '\\section{A}\n\\begin{itemize}\n  \\item x\n  \\begin{itemize}\n    \\item y\n  \\end{itemize}\n\\end{itemize}\n% one\n% two\n% three\n\\section{B}\ntext\n';
  const state = EditorState.create({ doc });
  it('matches \\begin and \\end, nested', () => {
    const outer = envTagAt(state, doc.indexOf('\\begin{itemize}') + 3)!;
    expect(outer.kind).toBe('begin');
    const end = matchingEnvTag(state, outer)!;
    expect(end.from).toBe(doc.lastIndexOf('\\end{itemize}'));
    expect(matchingEnvTag(state, end)!.from).toBe(outer.from);
    const inner = envTagAt(state, doc.indexOf('\\begin{itemize}', outer.to) + 1)!;
    expect(matchingEnvTag(state, inner)!.from).toBe(doc.indexOf('\\end{itemize}'));
  });

  it('folds environments, sections and comment blocks', () => {
    const line = (n: number) => state.doc.line(n);
    const fold = (n: number) => texFoldRange(state, line(n).from, line(n).to);
    expect(fold(2)).toEqual({ from: line(2).to, to: doc.lastIndexOf('\\end{itemize}') });
    expect(fold(1)).toEqual({ from: line(1).to, to: line(10).to });
    expect(fold(8)).toEqual({ from: line(8).to, to: line(10).to });
    expect(fold(9)).toBeNull();
    expect(fold(12)).toBeNull();
  });
});

describe('pairs', () => {
  /** Type `ch` at the cursor (`|`) as the editor's input does; the text and cursor after. */
  const typed = (doc: string, ch: string): string => {
    const i = doc.indexOf('|');
    let s = EditorState.create({ doc: doc.replace('|', ''), selection: EditorSelection.cursor(i), extensions: [latex()] });
    const spec = quoteSpec(s, i, i, ch);
    s = spec ? s.update(spec).state : s.update(s.replaceSelection(ch)).state;
    const h = s.selection.main.head;
    return s.doc.sliceString(0, h) + '|' + s.doc.sliceString(h);
  };

  it('types TeX’s quotes in text, and a lone backtick in mathematics', () => {
    expect(typed('Say |.', '`')).toBe("Say `|'.");
    expect(typed("Say `|'.", '`')).toBe("Say ``|''.");
    expect(typed("Say `a|'.", "'")).toBe("Say `a'|.");
    expect(typed("Say ``a|''.", "'")).toBe("Say ``a'|'.");
    // after a backslash it is an accent; before a word, a lone backtick
    expect(typed('\\|e', '`')).toBe('\\`|e');
    expect(typed('Say |word', '`')).toBe('Say `|word');
    // in mathematics: itself, for AUCTeX's keys (`a is \alpha)
    expect(typed('$x |$', '`')).toBe('$x `|$');
    expect(typed('$|$', '`')).toBe('$`|$');
    expect(typed('\\[ x |\n\\]', '`')).toBe('\\[ x `|\n\\]');
    expect(typed('\\begin{align}\n  a |\n\\end{align}', '`')).toBe('\\begin{align}\n  a `|\n\\end{align}');
    // but text inside mathematics has quotes, and after the formula it is text again
    expect(typed('$a \\text{say |} b$', '`')).toBe("$a \\text{say `|'} b$");
    expect(typed('$x$ and |', '`')).toBe("$x$ and `|'");
  });

  it('reads the indented empty line being typed on inside a display as mathematics (dm’s field), and no other line of spaces', () => {
    // the line of spaces holding the cursor is not a blank line: something is being typed there
    expect(typed('\\[\n  |\n\\]', '`')).toBe('\\[\n  `|\n\\]');
    expect(typed('\\[\n\t|\n\\]', '`')).toBe('\\[\n\t`|\n\\]');
    expect(typed('$$\n  |\n$$', '`')).toBe('$$\n  `|\n$$');
    expect(typed('\\(\n  |\n\\)', '`')).toBe('\\(\n  `|\n\\)');
    expect(typed('Let $\n  |\n$ be', '`')).toBe('Let $\n  `|\n$ be');
    expect(typed('\\[ x = y\n  |\n\\]', '`')).toBe('\\[ x = y\n  `|\n\\]');
    // in the middle of the spaces too, and at the line's start (as an empty line already was)
    expect(typed('\\[\n  |  \n\\]', '`')).toBe('\\[\n  `|  \n\\]');
    expect(typed('\\[\n|  \n\\]', '`')).toBe('\\[\n`|  \n\\]');
    expect(typed('\\[\n|\n\\]', '`')).toBe('\\[\n`|\n\\]');
    // any other line of spaces is still a blank line, which ends the mathematics, as in TeX
    expect(typed('\\[ x\n  \nThen |', '`')).toBe("\\[ x\n  \nThen `|'");
    expect(typed('$$ x\n \t \n  |\n$$', '`')).toBe("$$ x\n \t \n  `|'\n$$");
    // and in text a line of spaces holding the cursor is text
    expect(typed('Say\n  |\nmore', '`')).toBe("Say\n  `|'\nmore");
  });

  it('gives snippets’ contexts the same: mathematics on the line being typed on, the colours as TeX reads them', () => {
    const state = (doc: string): EditorState => EditorState.create({ doc, extensions: [latex()] });
    const s = state('Then\n\\[\n  \n\\]\nafter');
    const field = s.doc.line(3);
    expect(contextFactsAt(s, field.to).math).toBe('display');
    expect(contextFactsAt(s, field.from + 1).math).toBe('display');
    expect(contextFactsAt(s, s.doc.line(5).to).math).toBe(null);
    expect(texStateAt(s, field.to).math).toBe('\\[');
    // the highlighting still reads the line as TeX does: `\]` after it is not a delimiter of the display
    const lines = tokens(s.doc.toString());
    expect(lines[3]!.slice(0, 2)).toEqual(['escape', 'escape']);
    // past the line, its spaces are a blank line again
    const after = state('\\[\n  \nx\n\\]');
    expect(contextFactsAt(after, after.doc.line(3).to).math).toBe(null);
  });

  it('renames the partner of a renamed environment, in one undo step', () => {
    const doc = '\\begin{itemize}\n  \\item a\n\\end{itemize}\n';
    let state = EditorState.create({ doc, extensions: [history(), environmentRename] });
    const at = doc.indexOf('itemize') + 'itemize'.length;
    state = state.update({ changes: { from: at - 'ize'.length, to: at, insert: 'ate' }, userEvent: 'input.type' }).state;
    expect(state.doc.toString()).toBe('\\begin{itemate}\n  \\item a\n\\end{itemate}\n');
    const end = state.doc.toString().indexOf('itemate}', 20);
    state = state.update({ changes: { from: end, to: end + 7, insert: 'enumerate' }, userEvent: 'input.paste' }).state;
    expect(state.doc.toString()).toBe('\\begin{enumerate}\n  \\item a\n\\end{enumerate}\n');
    state = run(undo, state);
    expect(state.doc.toString()).toBe('\\begin{itemate}\n  \\item a\n\\end{itemate}\n');
    // a programmatic change is left alone
    const s2 = state.update({ changes: { from: 7, to: 8, insert: 'X' } }).state;
    expect(s2.doc.toString()).toBe('\\begin{Xtemate}\n  \\item a\n\\end{itemate}\n');
  });

  it('closes an environment on Enter after \\begin{x}, unless it is closed', () => {
    const s = EditorState.create({ doc: 'a\n\\begin{itemize}\nb', selection: EditorSelection.cursor(17), extensions: [wrapSettings.of({ mode: 'fill' }), hardWrap()] });
    const out = s.update(newlineSpec(s)).state;
    expect(out.doc.toString()).toBe('a\n\\begin{itemize}\n  \n\\end{itemize}\nb');
    expect(out.selection.main.head).toBe(20);
    const closed = EditorState.create({ doc: '\\begin{quote}\n\\end{quote}', selection: EditorSelection.cursor(13), extensions: [wrapSettings.of({ mode: 'fill' })] });
    // closed already: a plain new line, indented as the wrap engine indents it
    expect(closed.update(newlineSpec(closed)).state.doc.toString()).toBe('\\begin{quote}\n  \n\\end{quote}');
  });
});

describe('completion', () => {
  const data: CompletionData = {
    labels: () => [{ key: 'sec:intro', text: '1 Introduction', page: '3' }, { key: 'eq:main', text: '(2)', page: '4' }],
    citations: () => [{ key: 'knuth84', label: 'Knuth 1984' }, { key: 'lamport94' }],
    files: () => ['main.tex', 'chapters/one.tex', 'figs/plot.pdf', 'figs/photo.jpg', 'refs.bib', 'notes.txt'],
    current: () => 'main.tex',
  };
  const complete = async (source: CompletionSource, doc: string): Promise<CompletionResult | null> => {
    const pos = doc.indexOf('|');
    const state = EditorState.create({ doc: doc.slice(0, pos) + doc.slice(pos + 1) });
    return source(new CompletionContext(state, pos, true));
  };
  const labels = (r: CompletionResult | null) => r?.options.map((o) => o.label) ?? null;

  it('offers commands after a backslash', async () => {
    const r = await complete(commandSource, 'x \\sec|');
    expect(r!.from).toBe(2);
    expect(labels(r)).toContain('\\section');
    expect(await complete(commandSource, 'x \\\\|')).toBeNull();
  });

  it('offers environments, the open ones first after \\end', async () => {
    expect(labels(await complete(environmentSource, '\\begin{ite|'))).toContain('itemize');
    const r = await complete(environmentSource, '\\begin{proof}\n\\begin{align}\nx\n\\end{|');
    expect(labels(r)!.slice(0, 2)).toEqual(['align', 'proof']);
  });

  it('offers labels with their text and page, and citation keys', async () => {
    const r = await complete(referenceSource(data), 'see \\cref{sec:intro,|');
    expect(labels(r)).toEqual(['sec:intro', 'eq:main']);
    expect(r!.options[0]!.detail).toBe('p. 3');
    expect(r!.options[0]!.info).toBe('1 Introduction');
    expect(labels(await complete(citationSource(data), '\\parencite[p.~3]{kn|'))).toEqual(['knuth84', 'lamport94']);
    expect(await complete(referenceSource(data), '\\emph{|')).toBeNull();
  });

  it('offers project files for \\input, \\include and \\includegraphics', async () => {
    expect(labels(await complete(fileSource(data), '\\input{|'))).toEqual(['chapters/one']);
    expect(labels(await complete(fileSource(data), '\\includegraphics[width=3cm]{f|'))).toEqual(['figs/plot.pdf', 'figs/photo.jpg']);
    expect(labels(await complete(fileSource(data), '\\bibliography{|'))).toEqual(['refs']);
  });

  it('writes file names from the folder of the document that is typeset', async () => {
    const paper: CompletionData = {
      ...data,
      files: () => ['papers/one/main.tex', 'papers/one/part.tex', 'papers/one/figs/a.png', 'shared/macros.tex', 'shared/refs.bib', 'papers/two/main.tex'],
      current: () => 'papers/one/main.tex',
      folder: () => 'papers/one',
    };
    expect(labels(await complete(fileSource(paper), '\\input{|'))).toEqual(['part', '../../shared/macros', '../two/main']);
    expect(labels(await complete(fileSource(paper), '\\includegraphics{|'))).toEqual(['figs/a.png']);
    expect(labels(await complete(fileSource(paper), '\\bibliography{|'))).toEqual(['../../shared/refs']);
  });
});

describe('diagnostics', () => {
  it('replace from a position in run order', () => {
    const store = new DiagnosticStore();
    store.apply({ type: 'diagnostics', epoch: 1, from: 0, items: [{ severity: 'error', kind: 'tex', message: 'a', file: 'a.tex', line: 1, order: 1 }, { severity: 'warning', kind: 'box', message: 'b', file: 'b.tex', line: 2, order: 5 }] });
    const changed = store.apply({ type: 'diagnostics', epoch: 2, from: 3, items: [{ severity: 'info', kind: 'latex', message: 'c', file: 'c.tex', line: 1, order: 3 }] });
    expect(store.all().map((d) => d.message)).toEqual(['a', 'c']);
    expect([...changed!].sort()).toEqual(['b.tex', 'c.tex']);
  });

  it('find the line of an older version in the current text', () => {
    const d0 = Text.of(['one', 'two', 'three']);
    const b = new FileBuffer('a.tex', d0, { encoding: 'utf-8', bom: false, eol: '\n', mixedEol: false });
    const c1 = ChangeSet.of([{ from: 0, insert: 'zero\n' }], d0.length);
    const d1 = c1.apply(d0);
    b.change(d0, c1, d1);
    const state = EditorState.create({ doc: d1 });
    expect(rangeOf(b, state, { severity: 'error', kind: 'tex', message: '', file: 'a.tex', line: 2, version: 0 })).toEqual({ from: 9, to: 12 });
    expect(rangeOf(b, state, { severity: 'error', kind: 'tex', message: '', file: 'a.tex', line: 2, version: 1 })).toEqual({ from: 5, to: 8 });
    expect(rangeOf(b, state, { severity: 'error', kind: 'tex', message: '', file: 'a.tex', line: 2 })).toEqual({ from: 5, to: 8 });
  });
});

describe('the wrapper acts on user edits only', () => {
  const settings = { mode: 'fill' as const, column: 20 };
  const doc = 'aaa bbb ccc ddd eee fff ggg hhh\n';
  const make = () => EditorState.create({ doc, selection: EditorSelection.cursor(31), extensions: [history(), wrapSettings.of(settings), hardWrap()] });
  it('wraps typing, pasting and deleting', () => {
    for (const ev of ['input.type', 'input.paste', 'delete.backward', 'input.complete', 'input.drop']) {
      const s = make();
      const out = s.update({ changes: { from: 31, insert: ev.startsWith('delete') ? '' : 'x' }, userEvent: ev });
      if (ev.startsWith('delete')) continue;
      expect(out.newDoc.toString(), ev).toBe('aaa bbb ccc ddd eee\nfff ggg hhhx\n');
    }
  });
  it('leaves programmatic changes, undo, redo, composition and indentation alone', () => {
    for (const ev of [undefined, 'undo', 'redo', 'input.type.compose', 'input.indent', 'delete.dedent', 'rewrap']) {
      const s = make();
      const tr = s.update({ changes: { from: 31, insert: 'x' }, ...(ev ? { userEvent: ev } : {}) });
      expect(editKind(tr), String(ev)).toBeNull();
      expect(tr.newDoc.toString(), String(ev)).toBe(doc.replace('hhh', 'hhhx'));
    }
    const s = make();
    const tr = s.update({ changes: { from: 31, insert: 'x' }, userEvent: 'input.type', annotations: Transaction.addToHistory.of(false) });
    expect(tr.newDoc.toString()).toBe(doc.replace('hhh', 'hhhx'));
  });
  it('repairs the inverted selection CodeMirror gives a redo after a wrapped replacement', () => {
    // select "yyy" (it follows a blank), type a blank over it: the wrap turns both blanks into a
    // line break, so the transaction replaces a region that begins before the selection
    const text = 'xxxxxxxxx yyy zzz\n';
    let s = EditorState.create({ doc: text, selection: EditorSelection.range(10, 13), extensions: [history(), wrapSettings.of({ mode: 'fill', column: 10 }), hardWrap()] });
    s = s.update({ ...s.replaceSelection(' '), userEvent: 'input.type' }).state;
    expect(s.doc.toString()).toBe('xxxxxxxxx\nzzz\n');
    expect(repairSelection(s)).toBeNull();
    s = run(undo, s);
    expect(s.doc.toString()).toBe(text);
    s = run(redo, s);
    expect(s.doc.toString()).toBe('xxxxxxxxx\nzzz\n');
    const r = s.selection.main;
    expect(r.from).toBeGreaterThan(r.to); // CodeMirror's mapping of the range
    s = s.update(repairSelection(s)!).state;
    expect(s.selection.main.from).toBe(s.selection.main.to);
    s = s.update({ ...s.replaceSelection('q'), userEvent: 'input.type' }).state;
    expect(s.doc.toString()).toContain('q');
  });

  it('re-wraps a paragraph and a file on command, and reports its state', () => {
    const s = make();
    expect(run(rewrapParagraph, s).doc.toString()).toBe(applyChanges(doc, formatParagraph(doc, 31, settings)));
    expect(run(rewrapFile, s).doc.toString()).toBe(applyChanges(doc, formatChanges(doc, settings)));
    expect(wrapStatus(s)).toEqual({ mode: 'fill', column: 20, active: true });
    const refused = EditorState.create({ doc: 'a\x01b\n', extensions: [wrapSettings.of(settings), hardWrap()] });
    expect(wrapStatus(refused).active).toBe(false);
    expect(wrapStatus(refused).reason).toMatch(/control/);
  });
});

describe('Unwrap Paragraphs and the first-wrap mark (docs/09 §4.2)', () => {
  const doc = [
    'One two three four', 'five six seven.', '',
    'Kept % note', 'after the comment', 'and more\\\\', 'next line', '',
    '\\begin{itemize}', '\\item First item', '  goes on', '\\item Second', '\\end{itemize}', '',
  ].join('\n');
  const make = (selection: EditorSelection, mode: 'fill' | 'soft' = 'fill', report?: (r: UnwrapResult) => void) =>
    EditorState.create({ doc, selection, extensions: [EditorState.allowMultipleSelections.of(true), history(), wrapSettings.of({ mode, column: 20 }), hardWrap(), ...(report ? [unwrapReport.of(report)] : [])] });

  it('joins the paragraph at the cursor, whatever the mode, as one step of Undo, and reports it', () => {
    const reports: UnwrapResult[] = [];
    for (const mode of ['fill', 'soft'] as const) {
      const s = run(unwrapParagraphs, make(EditorSelection.single(3), mode, (r) => reports.push(r)));
      expect(s.doc.toString().split('\n').slice(0, 3)).toEqual(['One two three four five six seven.', '', 'Kept % note']);
      expect(run(undo, s).doc.toString(), mode).toBe(doc);
    }
    expect(reports.map((r) => [r.joined, r.paragraphs])).toEqual([[1, 1], [1, 1]]);
  });

  it('joins each cursor’s paragraph and a selection’s lines; breaks after a comment, \\\\ and items stay', () => {
    const lines = doc.split('\n');
    const at = (line: number) => lines.slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0);
    const multi = run(unwrapParagraphs, make(EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(at(11))], 1)));
    expect(multi.doc.toString()).toBe(doc.replace('four\nfive', 'four five').replace('First item\n  goes on', 'First item goes on'));
    const all = run(selectAll, make(EditorSelection.single(0)));
    const out = run(unwrapParagraphs, all).doc.toString();
    expect(out).toContain('Kept % note\nafter the comment and more\\\\\nnext line\n');
    expect(out).toContain('\\item First item goes on\n\\item Second\n');
  });

  it('reports a file hard wrap leaves alone, and nothing to join, without changing the text', () => {
    const reports: UnwrapResult[] = [];
    const refused = EditorState.create({ doc: '\\catcode`\\|=13\na\nb\n', extensions: [wrapSettings.of({ mode: 'fill' }), hardWrap(), unwrapReport.of((r) => reports.push(r))] });
    let changed = false;
    unwrapParagraphs({ state: refused, dispatch: () => { changed = true; } });
    const flat = EditorState.create({ doc: 'one line\n', extensions: [wrapSettings.of({ mode: 'fill' }), hardWrap(), unwrapReport.of((r) => reports.push(r))] });
    unwrapParagraphs({ state: flat, dispatch: () => { changed = true; } });
    expect(changed).toBe(false);
    expect(reports[0]!.refused?.kind).toBe('file');
    expect(reports[1]).toMatchObject({ joined: 0, changes: [] });
  });

  it('marks a typed edit hard wrap broke with where the new line starts; not a paste, not a deletion', () => {
    const base = 'aaa bbb ccc ddd eee fff ggg hhh\n';
    const s = EditorState.create({ doc: base, selection: EditorSelection.cursor(31), extensions: [history(), wrapSettings.of({ mode: 'fill', column: 20 }), hardWrap()] });
    const typed = s.update({ changes: { from: 31, insert: 'x' }, userEvent: 'input.type' });
    const wrapped = typed.state;
    expect(wrapped.doc.toString()).toBe('aaa bbb ccc ddd eee\nfff ggg hhhx\n');
    // the filter's own transaction carries it: find it among the ones the update made
    const marked = typed.annotation(hardWrapBroke);
    expect(marked).toBe(20);
    const pasted = s.update({ changes: { from: 31, insert: 'x' }, userEvent: 'input.paste' });
    expect(pasted.annotation(hardWrapBroke)).toBeUndefined();
    const short = EditorState.create({ doc: 'a b\n', selection: EditorSelection.cursor(3), extensions: [wrapSettings.of({ mode: 'fill', column: 20 }), hardWrap()] });
    expect(short.update({ changes: { from: 3, insert: 'c' }, userEvent: 'input.type' }).annotation(hardWrapBroke), 'no break').toBeUndefined();
  });

  it('keeps the marked line through edits, and drops it on request', () => {
    let s = EditorState.create({ doc: 'one\ntwo\nthree\n', extensions: [wrapSettings.of({ mode: 'fill' }), hardWrap()] });
    s = s.update({ effects: setWrapMark.of(4) }).state;
    expect(s.field(wrapMarkField)).toBe(4);
    s = s.update({ changes: { from: 0, insert: 'zero\n' } }).state;
    expect(s.doc.lineAt(s.field(wrapMarkField)!).text).toBe('two');
    s = s.update({ effects: setWrapMark.of(null) }).state;
    expect(s.field(wrapMarkField)).toBeNull();
  });
});

describe('kept breaks (docs/09 §4.2): Return inside a paragraph ends the line with a tab, which rewrapping keeps', () => {
  const on = { mode: 'fill' as const, column: 20, keepMarkedBreaks: true };
  const make = (doc: string, at: number, settings: Partial<WrapSettings> = on): EditorState =>
    EditorState.create({ doc, selection: EditorSelection.cursor(at), extensions: [history(), wrapSettings.of(settings), hardWrap()] });
  const enter = (s: EditorState): EditorState => s.update(newlineSpec(s)).state;

  it('marks a break typed inside a paragraph; a second Return on the empty line takes the mark away', () => {
    const doc = 'Some text, more.\n';
    const s = enter(make(doc, doc.indexOf(' more')));
    expect(s.doc.toString()).toBe('Some text,\t\nmore.\n');
    expect(s.selection.main.head).toBe(s.doc.toString().indexOf('more'));
    const end = 'A paragraph.\n\nNext.\n';
    const once = enter(make(end, end.indexOf('\n')));
    expect(once.doc.toString()).toBe('A paragraph.\t\n\n\nNext.\n');
    const twice = enter(once);
    expect(twice.doc.toString()).toBe('A paragraph.\n\n\n\nNext.\n');
    expect(twice.selection.main.head).toBe('A paragraph.\n\n'.length);
  });

  it('marks nothing on a structural line, a blank one, in a comment, or with the setting off', () => {
    for (const [doc, at] of [['\\section{Intro}\nText.\n', 15], ['Text % note\nmore\n', 11], ['  \nText.\n', 2]] as const) {
      expect(enter(make(doc, at)).doc.toString(), doc).not.toContain('\t');
    }
    expect(enter(make('Some text, more.\n', 10, { ...on, keepMarkedBreaks: false })).doc.toString()).toBe('Some text,\nmore.\n');
  });

  it('Rewrap Paragraph keeps the marked break and fills the rest', () => {
    const doc = 'aaaa bbbb\ncccc\t\ndddd eeee ffff gggg hhhh\n';
    expect(run(rewrapParagraph, make(doc, 2)).doc.toString()).toBe('aaaa bbbb cccc\t\ndddd eeee ffff gggg\nhhhh\n');
  });

  it('a deletion of the line break after a mark takes the mark too', () => {
    const s = make('aaaa,\t\nbbbb\n', 7);
    const back = s.update({ changes: { from: 6, to: 7 }, selection: EditorSelection.cursor(6), userEvent: 'delete.backward' }).state;
    expect(back.doc.toString()).toBe('aaaa,bbbb\n');
    expect(back.selection.main.head).toBe(5);
    const fwd = make('aaaa,\t\nbbbb\n', 6).update({ changes: { from: 6, to: 7 }, userEvent: 'delete.forward' }).state;
    expect(fwd.doc.toString()).toBe('aaaa,bbbb\n');
    // deleting the mark itself leaves an ordinary break, which hard wrap fills as after any deletion
    expect(make('aaaa,\t\nbbbb\n', 6).update({ changes: { from: 5, to: 6 }, userEvent: 'delete.backward' }).state.doc.toString()).toBe('aaaa, bbbb\n');
  });

  it('Keep Line Break marks and unmarks the break at the end of the cursor’s line', () => {
    const marked = run(toggleKeptBreak, make('aaaa\nbbbb\n', 2));
    expect(marked.doc.toString()).toBe('aaaa\t\nbbbb\n');
    expect(run(toggleKeptBreak, marked).doc.toString()).toBe('aaaa\nbbbb\n');
    let did = true;
    toggleKeptBreak({ state: make('aaaa\nbbbb', 7), dispatch: () => undefined }) || (did = false);
    expect(did, 'not on the last line').toBe(false);
    expect(toggleKeptBreak({ state: make('aaaa\n\nbbbb\n', 2), dispatch: () => undefined }), 'not before a blank line').toBe(false);
    expect(toggleKeptBreak({ state: make('aaaa\nbbbb\n', 2, { ...on, keepMarkedBreaks: false }), dispatch: () => undefined })).toBe(false);
  });

  it('Option-Q on a Mac is the rewrap key, not the character it types', () => {
    const e = { altKey: true, metaKey: false, ctrlKey: false, keyCode: 81, isComposing: false };
    expect(isOptionQ(e, true)).toBe(true);
    expect(isOptionQ({ ...e, metaKey: true }, true)).toBe(false);
    expect(isOptionQ({ ...e, keyCode: 87 }, true)).toBe(false);
    expect(isOptionQ(e, false)).toBe(false);
  });
});

describe('Tab re-indents (docs/09 §6), as AUCTeX’s indent-for-tab-command', () => {
  // `|` marks the cursor, `[` `]` a selection
  const at = (marked: string, settings: Partial<WrapSettings> = { mode: 'fill' }): EditorState => {
    const a = marked.indexOf('[');
    if (a >= 0) {
      const b = marked.indexOf(']') - 1;
      return EditorState.create({ doc: marked.replace('[', '').replace(']', ''), selection: EditorSelection.range(a, b), extensions: [wrapSettings.of(settings), hardWrap()] });
    }
    const c = marked.indexOf('|');
    return EditorState.create({ doc: marked.replace('|', ''), selection: EditorSelection.cursor(c), extensions: [wrapSettings.of(settings), hardWrap()] });
  };
  const shown = (s: EditorState): string => {
    const r = s.selection.main;
    const d = s.doc.toString();
    return r.empty ? d.slice(0, r.head) + '|' + d.slice(r.head) : d.slice(0, r.from) + '[' + d.slice(r.from, r.to) + ']' + d.slice(r.to);
  };
  const tab = (s: EditorState, reindent = true, vimMode?: { insertMode: boolean }): EditorState => {
    let out = s;
    const view = { state: s, dispatch: (tr: Transaction) => { out = tr.state; }, ...(vimMode ? { cm: { state: { vim: vimMode } } } : {}) };
    expect(tabKey(reindent).run!(view as unknown as EditorView)).toBe(true);
    return out;
  };

  it('puts a mis-indented \\item at its list’s level, the cursor from the indentation to the text', () => {
    expect(shown(tab(at('\\begin{itemize}\n  | \\item One.\n\\end{itemize}\n')))).toBe('\\begin{itemize}\n|\\item One.\n\\end{itemize}\n');
    expect(shown(tab(at('\\begin{itemize}\n\\item One.\n     \\item T|wo.\n\\end{itemize}\n')))).toBe('\\begin{itemize}\n\\item One.\n\\item T|wo.\n\\end{itemize}\n');
    // nested items: one unit inside
    expect(shown(tab(at('\\begin{itemize}\n|\\item One.\n\\end{itemize}\n', { itemIndent: 'nested' })))).toBe('\\begin{itemize}\n  |\\item One.\n\\end{itemize}\n');
  });

  it('indents an environment’s body, a footnote’s continuation and an \\end as a rewrap would, keeping the line breaks', () => {
    expect(shown(tab(at('\\begin{quote}\nSome quoted| text.\n\\end{quote}\n')))).toBe('\\begin{quote}\n  Some quoted| text.\n\\end{quote}\n');
    expect(shown(tab(at('Text.\\footnote{A note\n|that goes on.} More.\n')))).toBe('Text.\\footnote{A note\n  |that goes on.} More.\n');
    expect(shown(tab(at('\\begin{quote}\n  Text.\n    \\end{q|uote}\n')))).toBe('\\begin{quote}\n  Text.\n\\end{q|uote}\n');
    // a blank line gets the indentation of where it is, the cursor at its end
    expect(shown(tab(at('\\begin{itemize}\n\\item One.\n|\n\\end{itemize}\n')))).toBe('\\begin{itemize}\n\\item One.\n  |\n\\end{itemize}\n');
    // already right: nothing changes, the cursor still goes to the text
    expect(shown(tab(at('\\begin{quote}\n | Text.\n\\end{quote}\n')))).toBe('\\begin{quote}\n  |Text.\n\\end{quote}\n');
  });

  it('re-indents every line of a selection, and only those', () => {
    const s = tab(at('\\begin{itemize}\n[    \\item One\ntwo.\n      \\item Three.\n]\\end{itemize}\n    after\n'));
    expect(s.doc.toString()).toBe('\\begin{itemize}\n\\item One\n  two.\n\\item Three.\n\\end{itemize}\n    after\n');
    expect(s.sliceDoc(s.selection.main.from, s.selection.main.to)).toBe('\\item One\n  two.\n\\item Three.\n');
  });

  it('indents by a unit where the engine leaves the line alone: verbatim, hard wrap off; and Shift-Tab indents less', () => {
    expect(shown(tab(at('\\begin{verbatim}\n|x\n\\end{verbatim}\n')))).toBe('\\begin{verbatim}\n  |x\n\\end{verbatim}\n');
    expect(reindentLines({ state: at('\\begin{verbatim}\n|x\n\\end{verbatim}\n'), dispatch: () => undefined })).toBe(false);
    expect(shown(tab(at('\\begin{quote}\n|x\n\\end{quote}\n', { mode: 'soft' })))).toBe('\\begin{quote}\n  |x\n\\end{quote}\n');
    // a selection over verbatim and text: the text's lines only
    expect(tab(at('[\\begin{verbatim}\nx\n\\end{verbatim}\n    y\n]')).doc.toString()).toBe('\\begin{verbatim}\nx\n\\end{verbatim}\ny\n');
    let out: EditorState | null = null;
    const s = at('\\begin{quote}\n    |x\n\\end{quote}\n');
    tabKey(true).shift!({ state: s, dispatch: (tr: Transaction) => { out = tr.state; } } as unknown as EditorView);
    expect(shown(out!)).toBe('\\begin{quote}\n  |x\n\\end{quote}\n');
  });

  it('is the old Tab when turned off, and in Vim’s normal mode; Vim’s insert mode re-indents', () => {
    const s = at('\\begin{quote}\n|x\n\\end{quote}\n');
    const old = '\\begin{quote}\n  |x\n\\end{quote}\n';
    expect(shown(tab(at('\\begin{quote}\n    |x\n\\end{quote}\n'), false))).toBe('\\begin{quote}\n      |x\n\\end{quote}\n');
    expect(shown(tab(at('\\begin{quote}\n    |x\n\\end{quote}\n'), true, { insertMode: false }))).toBe('\\begin{quote}\n      |x\n\\end{quote}\n');
    expect(shown(tab(at('\\begin{quote}\n    |x\n\\end{quote}\n'), true, { insertMode: true }))).toBe('\\begin{quote}\n  |x\n\\end{quote}\n');
    expect(shown(tab(s))).toBe(old);
  });

  it('is not a typed edit: the wrapper does not rewrap after it, and it is one undo step', () => {
    let s = EditorState.create({ doc: '\\begin{quote}\nA line that is long enough to wrap at twenty.\n\\end{quote}\n', selection: EditorSelection.cursor(15), extensions: [history(), wrapSettings.of({ mode: 'fill', column: 20 }), hardWrap()] });
    s = tab(s);
    expect(s.doc.toString()).toBe('\\begin{quote}\n  A line that is long enough to wrap at twenty.\n\\end{quote}\n');
    let back: EditorState | null = null;
    undo({ state: s, dispatch: (tr) => { back = tr.state; } });
    expect(back!.doc.toString()).toBe('\\begin{quote}\nA line that is long enough to wrap at twenty.\n\\end{quote}\n');
  });
});

describe('long lines on screen (soft wrap is a view: the text never changes)', () => {
  const completion: CompletionData = { labels: () => [], citations: () => [], files: () => [], current: () => null };
  const stateWith = (doc: string, wrap: Partial<WrapSettings> = { mode: 'soft' }): EditorState =>
    EditorState.create({ doc, extensions: editorExtensions({ wrap, keymap: 'default', fontSize: 13, completion }) });
  /** Whether the state's content carries CodeMirror's `cm-lineWrapping` (EditorView.lineWrapping). */
  const wraps = (s: EditorState): boolean => s.facet(EditorView.contentAttributes).some((a) => typeof a !== 'function' && a['class'] === 'cm-lineWrapping');
  /** The editor's attributes from soft wrap's bound: its class and the column. */
  const bound = (s: EditorState): Record<string, string> =>
    Object.assign({}, ...s.facet(EditorView.editorAttributes).filter((a) => typeof a !== 'function' && (a['class'] === 'cm-tf-bounded' || a['style']?.includes('--tf-column'))));

  it('draws long lines on several rows in every mode; soft wrap bounds the rows at the fill column; the text stays', () => {
    const doc = `\\begin{itemize}\n  \\item ${'a long item '.repeat(30)}\n\\end{itemize}\n`;
    for (const mode of ['fill', 'sentence', 'soft'] as const) expect(wraps(stateWith(doc, { mode, column: 60 })), mode).toBe(true);
    expect(bound(stateWith(doc, { mode: 'soft', column: 60 }))).toEqual({ class: 'cm-tf-bounded', style: '--tf-column: 60ch' });
    expect(bound(stateWith(doc, { mode: 'fill', column: 60 })), 'hard wrap: rows break at the pane’s edge').toEqual({});
    // a change of mode or column (the header's menu, the settings) moves the bound with it
    const soft = stateWith(doc, { mode: 'fill', column: 60 }).update({ effects: wrapCompartment.reconfigure(wrapExtension({ mode: 'soft', column: 72 })) }).state;
    expect(bound(soft)).toEqual({ class: 'cm-tf-bounded', style: '--tf-column: 72ch' });
    expect(soft.doc.toString()).toBe(doc);
  });

  it('measures indentation in columns, a tab to the next multiple of the tab size', () => {
    expect(indentColumns('text', 4)).toBe(null);
    expect(indentColumns('  \\item x', 4)).toBe(2);
    expect(indentColumns('\tx', 4)).toBe(4);
    expect(indentColumns('  \tx', 4)).toBe(4);
    expect(indentColumns('\t  x', 4)).toBe(6);
    expect(indentColumns('\t\tx', 8)).toBe(16);
    expect(indentColumns('     ', 4), 'a line of spaces needs none').toBe(null);
    expect(indentColumns('', 4)).toBe(null);
  });

  it('keeps the hanging indent of a line with a tab on whole tab stops (Chromium measures tab stops from the padding)', () => {
    expect(hangColumns('  \\item x', 4)).toBe(2);
    expect(hangColumns('\t\tx', 4)).toBe(8);
    expect(hangColumns('  \tx', 4)).toBe(4);
    expect(hangColumns('\t  x', 4), 'rounded down to the tab stop').toBe(4);
    expect(hangColumns('      a & b\t\\\\', 4), 'a tab later in the line counts too').toBe(4);
    expect(hangColumns('  a\tb', 4), 'less than one tab stop: none').toBe(null);
    expect(hangColumns('  kept break,\t', 4), 'a tab ending the line does not count').toBe(2);
  });

  it('hangs an \\item line’s later rows one indentation step further, where its continuation lines go', () => {
    expect(hangColumns('\\item A long item', 4, 2)).toBe(2);
    expect(hangColumns('  \\item A long item', 4, 2)).toBe(4);
    expect(hangColumns('    \\item[(a)] A long item', 4, 4), '\\item[…] too, by the step given').toBe(8);
    expect(hangColumns('  \\item', 4, 2), 'an \\item alone on its line').toBe(4);
    expect(hangColumns('  \\itemsep=2pt', 4, 2), 'another command').toBe(2);
    expect(hangColumns('  \\items', 4, 2)).toBe(2);
    expect(hangColumns('  text \\item more', 4, 2), 'only as the line’s first token').toBe(2);
    expect(hangColumns('text \\item more', 4, 2)).toBe(null);
    expect(hangColumns('\t\\item x', 4, 2), 'a tab: still whole tab stops (6 rounded down)').toBe(4);
    expect(hangColumns('  \\item x', 4), 'no step: as any indented line').toBe(2);
    // the step: the wrap settings' indentation (a tab, or 2 where indent is 0)
    expect(itemStepOf(stateWith(''))).toBe(2);
    expect(itemStepOf(stateWith('', { mode: 'soft', indent: 4 }))).toBe(4);
    expect(itemStepOf(stateWith('', { mode: 'soft', indent: 0 }))).toBe(2);
    expect(itemStepOf(stateWith('', { mode: 'soft', indentStyle: 'tab' }))).toBe(4);
  });

  it('gives each indented line a hanging indent of its width, and leaves the others and lines begun before the range', () => {
    const doc = ['\\begin{itemize}', '  \\item one', '\t\\item two', '', '    ', 'plain', '      deep', '\t  mixed'].join('\n');
    const state = stateWith(doc);
    const found: Array<{ line: number; style: string }> = [];
    const decos = hangingIndents(state, [{ from: 0, to: doc.length }]);
    for (let it = decos.iter(); it.value; it.next()) {
      found.push({ line: state.doc.lineAt(it.from).number, style: String((it.value.spec as { attributes?: Record<string, string> }).attributes?.['style']) });
    }
    expect(found).toEqual([
      // \item lines: their indentation and one step (2), a tab's on whole tab stops
      { line: 2, style: '--tf-hang: 4ch' },
      { line: 3, style: '--tf-hang: 4ch' },
      { line: 7, style: '--tf-hang: 6ch' },
      { line: 8, style: '--tf-hang: 4ch' },
    ]);
    // a visible range that starts inside a line (after a fold) leaves that line to its own start
    const inside = state.doc.line(2).from + 4;
    const partial = hangingIndents(state, [{ from: inside, to: doc.length }]);
    const lines: number[] = [];
    for (let it = partial.iter(); it.value; it.next()) lines.push(state.doc.lineAt(it.from).number);
    expect(lines).toEqual([3, 7, 8]);
  });
});
