/**
 * Citing from the bibliography panel (cite.ts) on editor states: a new `\command{keys}` at the
 * cursor or over the selection; inside a citation's braces the keys join its list after the key
 * the cursor is in, without repeats; invalid keys and commands left out.
 */

import { EditorSelection, EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { citeSpec } from '../src/cite.ts';

/** `|` marks the cursor, `«…»` a selection. */
function make(text: string): EditorState {
  const doc = text.replace(/[|«»]/g, '');
  const bar = text.indexOf('|');
  const sel = bar >= 0 ? EditorSelection.cursor(bar) : EditorSelection.range(text.indexOf('«'), text.indexOf('»') - 1);
  return EditorState.create({ doc, selection: sel });
}

/** The text after citing, with `|` at the cursor. */
function cite(text: string, keys: string[], command = 'cite'): string | null {
  const s = make(text);
  const spec = citeSpec(s, keys, command);
  if (!spec) return null;
  const t = s.update(spec).state;
  const head = t.selection.main.head;
  return t.doc.sliceString(0, head) + '|' + t.doc.sliceString(head);
}

describe('citeSpec', () => {
  it('writes a new citation at the cursor, the cursor after it', () => {
    expect(cite('As shown |here.', ['lewis1969'])).toBe('As shown \\cite{lewis1969}|here.');
    expect(cite('See |.', ['a', 'b'], 'citep')).toBe('See \\citep{a,b}|.');
    expect(cite('See |.', ['a'], 'textcite')).toBe('See \\textcite{a}|.');
  });

  it('replaces the selection', () => {
    expect(cite('See «XX» now', ['a'])).toBe('See \\cite{a}| now');
  });

  it('keys only, comma-separated, for the empty command', () => {
    expect(cite('x |y', ['a', 'b'], '')).toBe('x a,b|y');
  });

  it('inside a citation: the keys join its list, after the key the cursor is in', () => {
    expect(cite('\\cite{|}', ['a'])).toBe('\\cite{a|}');
    expect(cite('\\cite{x|}', ['a'])).toBe('\\cite{x,a|}');
    expect(cite('\\cite{x, |}', ['a'])).toBe('\\cite{x, a|}');
    expect(cite('\\citep[p.~3]{x|y,z}', ['a', 'b'])).toBe('\\citep[p.~3]{xy,a,b|,z}');
    expect(cite('\\parencite{|x}', ['a'])).toBe('\\parencite{x,a|}');
  });

  it('does not repeat a key the citation has; nothing to add moves the cursor only', () => {
    expect(cite('\\cite{a,|b}', ['b', 'c'])).toBe('\\cite{a,b,c|}');
    const s = make('\\cite{a|,b}');
    const spec = citeSpec(s, ['b'], 'cite')!;
    expect(spec.changes).toBeUndefined();
    expect(s.update(spec).state.doc.toString()).toBe('\\cite{a,b}');
  });

  it('after the closing brace, or in a comment, is outside: a new citation', () => {
    expect(cite('\\cite{a}|', ['b'])).toBe('\\cite{a}\\cite{b}|');
    expect(cite('% \\cite{|}', ['b'])).toBe('% \\cite{\\cite{b}|}');
  });

  it('leaves out invalid keys, repeats and an invalid command', () => {
    expect(cite('|', ['a b', 'c}', 'ok', 'ok', 'x%y'])).toBe('\\cite{ok}|');
    expect(cite('|', ['a b'])).toBeNull();
    expect(cite('|', ['a'], 'evil{x}')).toBe('a|');
  });

  it('is one input.complete transaction', () => {
    const s = make('|');
    const tr = s.update(citeSpec(s, ['a'], 'cite')!);
    expect(tr.isUserEvent('input.complete')).toBe(true);
  });
});
