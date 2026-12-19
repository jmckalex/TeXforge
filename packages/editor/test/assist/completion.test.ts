/**
 * Completion where it helps (src/assist/completion.ts) and what it learns from the sources
 * (src/assist/project-scan.ts): labels with what they label, citations by author, environments
 * with their `\end`, commands only when asked for.
 */

import { CompletionContext, type CompletionResult, type CompletionSource } from '@codemirror/autocomplete';
import { history, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { editorExtensions } from '../../src/setup.ts';
import type { CompletionData } from '../../src/completion.ts';
import { packBib, parseBib } from '../../src/assist/bib.ts';
import { citationSource, environmentSource, environmentTransaction, explicitCommands, labelSource, openEnvironments, type AssistData } from '../../src/assist/completion.ts';
import { scanFile } from '../../src/assist/project-scan.ts';

const data: CompletionData = { labels: () => [{ key: 'fig:old', text: '2', page: '3', kind: 'figure' }], citations: () => [], files: () => [], current: () => null };

function stateAt(doc: string, extensions = editorExtensions({ wrap: { mode: 'fill', column: 60 }, keymap: 'default', fontSize: 13, completion: data })): EditorState {
  const pos = doc.indexOf('|');
  return EditorState.create({ doc: doc.replace('|', ''), selection: { anchor: pos }, extensions: [extensions, history()] });
}

async function run(source: CompletionSource, state: EditorState, explicit = false): Promise<CompletionResult | null> {
  return (await source(new CompletionContext(state, state.selection.main.head, explicit))) as CompletionResult | null;
}

const SECTION = '\\section{Results and more}\n\\label{sec:results}\nText.\n\\begin{figure}\n\\includegraphics{a}\n\\caption{A plot of $x$ against \\emph{time}}\n\\label{fig:plot}\n\\end{figure}\n\\begin{equation}\\label{eq:energy} E = mc^2 \\end{equation}\n';

describe('the scan of a file', () => {
  it('labels with what they label', () => {
    const s = scanFile(SECTION, 'ch1.tex');
    expect(s.labels.map((l) => [l.key, l.kind, l.context, l.line])).toEqual([
      ['sec:results', 'section', '§ Results and more', 2],
      ['fig:plot', 'figure', 'Figure: A plot of x against time', 7],
      ['eq:energy', 'equation', 'equation', 9],
    ]);
  });

  it('bibliographies, packages, environments defined and used; nothing from comments or verbatim', () => {
    const s = scanFile(
      '\\documentclass{article}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amsmath,tikz}\n% \\usepackage{ignored}\n\\newtheorem{lemma}{Lemma}\n\\newenvironment{note}{}{}\n\\addbibresource{/abs/refs.bib}\n\\bibliography{a, b}\n\\begin{verbatim}\n\\label{no}\n\\end{verbatim}\n\\begin{itemize}\\end{itemize}',
      'main.tex',
    );
    expect(s.packages).toEqual(['article', 'inputenc', 'amsmath', 'tikz']);
    expect(s.defined).toEqual(['lemma', 'note']);
    expect(s.bibliographies).toEqual(['/abs/refs.bib', 'a', 'b']);
    expect(s.labels).toEqual([]);
    expect(s.used).toEqual(['verbatim', 'itemize']);
  });
});

describe('labels', () => {
  const assist: AssistData = {
    labels: () => scanFile(SECTION, 'ch1.tex').labels.map((l) => ({ key: l.key, context: l.context, kind: l.kind })),
    bibs: { current: () => [], refresh: () => null },
    environments: () => ({ packages: [], defined: [], used: [] }),
  };

  it('every label of the project, with the session’s number and page beside it, after \\ref{, \\eqref{, \\cref{ and a comma', async () => {
    for (const doc of ['See \\ref{|}', 'See \\eqref{|}', 'See \\cref{sec:a,|}', 'See \\autoref{fi|}']) {
      const r = await run(labelSource(data, assist), stateAt(doc));
      expect(r, doc).not.toBeNull();
      expect(r!.options.map((o) => o.label)).toEqual(['sec:results', 'fig:plot', 'eq:energy', 'fig:old']);
    }
    const r = await run(labelSource(data, assist), stateAt('\\eqref{|}'));
    expect(r!.options.find((o) => o.label === 'eq:energy')!.boost).toBe(10);
    expect(r!.options.find((o) => o.label === 'fig:old')!.detail).toBe('2 · p. 3');
  });

  it('opens nowhere else', async () => {
    for (const doc of ['See |', '\\textbf{|}', '% \\ref{|}', '\\ref{done} |']) expect(await run(labelSource(data, assist), stateAt(doc)), doc).toBeNull();
  });
});

describe('citations', () => {
  const packed = packBib(parseBib('@book{lewis1969, author={Lewis, David}, title={Convention}, year=1969}\n@article{skyrms1996, author={Skyrms, Brian}, title={Evolution of the Social Contract}, year={1996}}\n'));
  const assist: AssistData = { labels: () => [], bibs: { current: () => [packed], refresh: () => null }, environments: () => ({ packages: [], defined: [], used: [] }) };

  it('found by author, title or key in every citation command, after a comma too', async () => {
    for (const [doc, key] of [['\\cite{lew|}', 'lewis1969'], ['\\citep[p.~3]{skyr|}', 'skyrms1996'], ['\\parencite{lewis1969, social|}', 'skyrms1996'], ['\\textcite{conv|}', 'lewis1969'], ['\\autocite[see][12]{1996|}', 'skyrms1996']] as const) {
      const r = await run(citationSource(data, assist), stateAt(doc));
      expect(r!.options.map((o) => o.label), doc).toEqual([key]);
    }
    const r = await run(citationSource(data, assist), stateAt('\\cite{|}'));
    expect(r!.options.map((o) => [o.label, o.detail])).toEqual([['lewis1969', 'Lewis 1969'], ['skyrms1996', 'Skyrms 1996']]);
  });

  it('typing more narrows what was found at once (no new search, no flicker)', async () => {
    const state = stateAt('\\cite{s|}');
    const r = await run(citationSource(data, assist), state);
    expect(r!.options.map((o) => o.label)).toEqual(['skyrms1996']);
    const next = state.update({ changes: { from: state.selection.main.head, insert: 'oc' }, selection: { anchor: state.selection.main.head + 2 } }).state;
    const u = r!.update!(r!, r!.from, next.selection.main.head, new CompletionContext(next, next.selection.main.head, false));
    expect(u!.options.map((o) => o.label)).toEqual(['skyrms1996']);
  });
});

describe('environments', () => {
  it('\\begin{ offers LaTeX’s, the packages’ and the document’s own; \\end{ the open ones, innermost first', async () => {
    const assist: AssistData = { labels: () => [], bibs: { current: () => [], refresh: () => null }, environments: () => ({ packages: ['amsmath'], defined: ['lemma'], used: [] }) };
    const r = await run(environmentSource(assist), stateAt('\\begin{|}'));
    const names = r!.options.map((o) => o.label);
    expect(names).toContain('itemize');
    expect(names).toContain('align*');
    expect(names).toContain('lemma');
    expect(names).not.toContain('tikzpicture');
    const e = await run(environmentSource(assist), stateAt('\\begin{itemize}\n\\begin{center}\n\\end{|}'));
    expect(e!.options.map((o) => o.label)).toEqual(['center', 'itemize']);
    expect(openEnvironments(stateAt('\\begin{a}\\begin{b}\\end{b}|'), 0)).toEqual([]);
  });

  it('the name being typed is not offered as one of the document’s own (the project scan of this buffer has it)', async () => {
    const assist: AssistData = { labels: () => [], bibs: { current: () => [], refresh: () => null }, environments: () => ({ packages: [], defined: [], used: ['itemi', 'proofsketch'] }) };
    const names = (await run(environmentSource(assist), stateAt('\\begin{itemi|}')))!.options.map((o) => o.label);
    expect(names).not.toContain('itemi');
    expect(names).toContain('proofsketch');
    // used elsewhere in this file too: offered
    const again = (await run(environmentSource(assist), stateAt('\\begin{itemi}x\\end{itemi}\n\\begin{itemi|}')))!.options.map((o) => o.label);
    expect(again).toContain('itemi');
  });

  it('accepting writes the \\end with the cursor between, indented by the project, as one undo step; through the real wrap filter', () => {
    for (const [wrap, inner] of [[{ mode: 'fill' as const, column: 60, indent: 2 }, '  '], [{ mode: 'sentence' as const, column: 60, indent: 4 }, '    '], [{ mode: 'soft' as const, indent: 3 }, '   ']] as const) {
      const state = stateAt('Text.\n\\begin{ite|}', editorExtensions({ wrap, keymap: 'default', fontSize: 13, completion: data }));
      const from = state.doc.toString().indexOf('ite');
      const tr = environmentTransaction(state, 'itemize', from, from + 3);
      expect(tr.newDoc.toString()).toBe(`Text.\n\\begin{itemize}\n${inner}\n\\end{itemize}`);
      expect(tr.newSelection.main.head).toBe(tr.newDoc.toString().indexOf('\n' + inner + '\n') + 1 + inner.length);
      let s = tr.state;
      undo({ state: s, dispatch: (t) => { s = t.state; } });
      expect(s.doc.toString()).toBe('Text.\n\\begin{ite}');
    }
  });

  it('no second \\end when the environment is closed already, and nothing after the brace when text follows', () => {
    const state = stateAt('\\begin{ite|}\n\\end{itemize}');
    const from = state.doc.toString().indexOf('ite');
    expect(environmentTransaction(state, 'itemize', from, from + 3).newDoc.toString()).toBe('\\begin{itemize}\n\\end{itemize}');
    const s2 = stateAt('\\begin{ite|} text');
    expect(environmentTransaction(s2, 'itemize', 7, 10).newDoc.toString()).toBe('\\begin{itemize} text');
  });
});

describe('commands', () => {
  it('open only when asked for (Ctrl-Space): typing \\item and Return makes a new line', () => {
    const state = stateAt('\\item|');
    expect(explicitCommands(new CompletionContext(state, state.selection.main.head, false))).toBeNull();
    expect(explicitCommands(new CompletionContext(state, state.selection.main.head, true))).not.toBeNull();
  });
});
