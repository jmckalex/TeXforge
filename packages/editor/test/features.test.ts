/**
 * The editor's features on editor states (no DOM): the tokeniser and its agreement with the
 * wrap engine on verbatim regions, folding, environment matching and renaming, Enter after
 * `\begin{x}`, completion sources, diagnostics, which transactions the wrapper acts on, and
 * the re-wrap commands.
 */

import { CompletionContext, insertBracket, type CompletionResult, type CompletionSource } from '@codemirror/autocomplete';
import { history, redo, undo } from '@codemirror/commands';
import { ensureSyntaxTree, StringStream } from '@codemirror/language';
import { ChangeSet, EditorSelection, EditorState, Text, Transaction, type StateCommand } from '@codemirror/state';
import { environmentPredicates, formatChanges, formatParagraph, resolveSettings, applyChanges, type WrapSettings } from '@texforge/wrap';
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
  editKind, hardWrap, isOptionQ, newlineSpec, repairSelection, rewrapFile, rewrapParagraph, toggleKeptBreak, wrapSettings, wrapStatus,
} from '../src/wrap.ts';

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
