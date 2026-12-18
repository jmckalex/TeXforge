/**
 * The tools around snippets (docs/18 §5, §7): Snippets Here and its previews, the trace of why a
 * trigger did not expand, many transactions as one undo step, macros typed again and saved as a
 * script. The editor view is stood in for by its state and dispatch (no DOM here); replaying in
 * the real editor, with expansion as typed, is the app's e2e test.
 */

import { closeBrackets } from '@codemirror/autocomplete';
import { history, undo } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { EditorSelection, EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { insertSupport } from '../../src/insert.ts';
import { latex } from '../../src/latex.ts';
import { snippetConfig } from '../../src/snippets/editor.ts';
import { explainAt, previewOf, snippetsHere } from '../../src/snippets/explain.ts';
import { SnippetLibrary } from '../../src/snippets/library.ts';
import { keyName, macroScript, typeText } from '../../src/snippets/macro.ts';
import { asOneStep, oneStepSupport, track, tracked } from '../../src/snippets/one-step.ts';

const FILE = [
  'context math',
  'snippet // "fraction" iA',
  '\\frac{$1}{$2}$0',
  'endsnippet',
  '',
  'context math',
  'snippet "([A-Za-z])hat" "hat" rwA',
  '\\hat{\\1}',
  'endsnippet',
  '',
  'context text',
  'snippet mk "inline" wA',
  '$$1$$0',
  'endsnippet',
  '',
  'snippet beg "environment" b',
  '\\begin{${1:env}}',
  '\t$0',
  '\\end{$1}',
  'endsnippet',
].join('\n');
const MINE = ['context math', 'snippet // "my fraction" iA', '\\tfrac{$1}{$2}', 'endsnippet'].join('\n');

const library = new SnippetLibrary([
  { source: 'builtin', file: 'latex.snippets', text: FILE },
  { source: 'user', file: 'mine.snippets', text: MINE },
]);
const ext = (auto = true): Extension[] => [history(), indentUnit.of('  '), latex(), insertSupport(), oneStepSupport(), closeBrackets(), snippetConfig.of({ library, enabled: true, auto })];
const at = (doc: string, auto = true): EditorState => {
  const i = doc.indexOf('|');
  return EditorState.create({ doc: doc.replace('|', ''), selection: EditorSelection.cursor(i), extensions: ext(auto) });
};

/** An editor view as far as these functions use one. */
function fakeView(state: EditorState): EditorView {
  const v = {
    state,
    composing: false,
    dispatch(...specs: TransactionSpec[]) {
      const tr = specs.length === 1 && 'changes' in (specs[0] as object) && (specs[0] as { startState?: unknown }).startState ? (specs[0] as never) : v.state.update(...specs);
      v.state = (tr as { state: EditorState }).state;
    },
  };
  return v as unknown as EditorView;
}

describe('snippets here', () => {
  it('lists what can expand at the cursor, the overriding one only', () => {
    const inMath = snippetsHere(at('$x|$'));
    const triggers = inMath.map((s) => `${s.source}:${s.trigger}`);
    expect(triggers).toContain('user://');
    expect(triggers).not.toContain('builtin://');
    expect(triggers).not.toContain('builtin:mk');
    expect(snippetsHere(at('Text |')).map((s) => s.trigger)).toEqual(expect.arrayContaining(['mk', 'beg']));
  });

  it('previews a body with its defaults', () => {
    const beg = library.snippets.find((s) => s.trigger === 'beg')!;
    expect(previewOf(beg)).toBe('\\begin{env}\n  \n\\end{env}');
  });
});

describe('why it did not expand', () => {
  it('says what each candidate needs and what was found', () => {
    const t = explainAt(at('Text xhat|'));
    const row = t.rows.find((r) => r.snippet.trigger.includes('hat'))!;
    expect(row.verdict).toBe('no');
    expect(row.reasons.join(' ')).toMatch(/needs mathematics; here: text/);
    expect(t.here).toBe('text');
  });

  it('names the snippet that came first, and the boundary', () => {
    const t = explainAt(at('$a//|$'));
    expect(t.rows[0]!.snippet.source).toBe('user');
    expect(t.rows[0]!.verdict).toBe('as-typed');
    expect(t.rows[1]!.reasons.join(' ')).toMatch(/“\/\/” \(mine.snippets, line 2\) comes first/);
    const b = explainAt(at('Some text beg|'));
    expect(b.rows[0]!.reasons.join(' ')).toMatch(/only spaces before its trigger/);
  });

  it('says when expanding as typed is off', () => {
    const t = explainAt(at('$a//|$', false));
    expect(t.notes.join(' ')).toMatch(/switched off/);
    expect(t.rows[0]!.verdict).toBe('tab');
  });
});

describe('one undo step', () => {
  it('makes many transactions one, and undo takes all of them back', async () => {
    const view = fakeView(at('ab|'));
    await asOneStep(view, async () => {
      for (const ch of 'xyz') view.dispatch(view.state.replaceSelection(ch), { userEvent: 'input.type' });
      view.dispatch({ changes: { from: 0, insert: '>' } });
    });
    expect(view.state.doc.toString()).toBe('>abxyz');
    expect(view.state.selection.main.head).toBe(6);
    undo(view);
    expect(view.state.doc.toString()).toBe('ab');
    expect(view.state.selection.main.head).toBe(2);
  });

  it('follows positions through changes', () => {
    const view = fakeView(at('one\ntwo\nthree|'));
    const id = track(view, [0, 4, 8]);
    view.dispatch({ changes: { from: 0, insert: '% ' } });
    view.dispatch({ changes: { from: 6, insert: '% ' } });
    expect(tracked(view, id)).toEqual([0, 6, 12]);
  });
});

describe('macros', () => {
  it('type text through the input handlers (closing brackets)', async () => {
    const view = fakeView(at('|'));
    await typeText(view, '\\emph{x');
    expect(view.state.doc.toString()).toBe('\\emph{x}');
  });

  it('name keys as CodeMirror does', () => {
    const k = (key: string, m: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}) => keyName({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...m }, true);
    expect(k('ArrowRight', { metaKey: true })).toBe('Mod-ArrowRight');
    expect(k('Enter', { shiftKey: true })).toBe('Shift-Enter');
    expect(k('k', { metaKey: true, altKey: true })).toBe('Alt-Mod-k');
    expect(k('Shift')).toBeNull();
  });

  it('are saved as a script that does the same', () => {
    expect(macroScript([{ text: '\\item ' }, { key: 'End' }, { key: 'Enter' }, { command: 'edit.rewrap-paragraph' }])).toBe(
      'await tf.type("\\\\item ");\nawait tf.keys("End", "Enter");\nawait tf.run("edit.rewrap-paragraph");',
    );
  });
});
