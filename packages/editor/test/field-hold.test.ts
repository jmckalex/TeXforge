/**
 * Diagnostics held while an insertion is being filled in (field-hold.ts), on editor states, with
 * the file's version counted as the pane counts it (one per edit sent): which lines and versions
 * are held while a field is unfilled (empty, or still the text the insertion gave it), what is
 * let go when the fields end with one unfilled, and what stays held once they are filled (it
 * describes text that is gone). The shipped snippets (`dm`, `beg`, `mk`, `//`) and Insert
 * constructs (a fraction, a link).
 */

import { readFileSync } from 'node:fs';

import { history, undo } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { FieldHolds, fillingInsertions } from '../src/field-hold.ts';
import { constructSpec, fieldMove, insertSupport, setFields } from '../src/insert.ts';
import { latex } from '../src/latex.ts';
import { quoteSpec } from '../src/pairs.ts';
import { findMatches, snippetConfig, snippetSpec } from '../src/snippets/editor.ts';
import { SnippetLibrary } from '../src/snippets/library.ts';

const TEXT = readFileSync(new URL('../src/snippets/latex.snippets', import.meta.url), 'utf8');
const library = new SnippetLibrary([{ source: 'builtin', file: 'latex.snippets', text: TEXT }]);

/** A file being edited as the pane does it: a state, the version the session has been sent, the holds. */
class Editing {
  state: EditorState;
  version = 0;
  readonly holds = new FieldHolds();
  released = 0;

  constructor(doc: string) {
    const at = doc.indexOf('|');
    this.state = EditorState.create({
      doc: doc.replace('|', ''),
      selection: EditorSelection.cursor(at),
      extensions: [history(), indentUnit.of('  '), latex(), insertSupport(), snippetConfig.of({ library, enabled: true, auto: true }), EditorState.allowMultipleSelections.of(true)],
    });
  }

  apply(spec: TransactionSpec | Transaction): this {
    const tr = spec instanceof Transaction ? spec : this.state.update(spec);
    this.state = tr.state;
    if (tr.docChanged) this.version++;
    if (this.holds.update(tr.docChanged ? tr.changes : null, tr.state, this.version)) this.released++;
    return this;
  }

  /** Type `text` a character at a time, with TeX's quotes and what expands as typed. */
  type(text: string): this {
    for (const ch of text) {
      const r = this.state.selection.main;
      const quote = quoteSpec(this.state, r.from, r.to, ch);
      this.apply(quote ?? { ...this.state.replaceSelection(ch), userEvent: 'input.type' });
      const m = findMatches(this.state, true)[0];
      if (m && !m.snippet.code) this.apply(snippetSpec(this.state, m.snippet, { from: m.from, to: this.state.selection.main.head, captures: m.captures }));
    }
    return this;
  }

  /** Tab: a snippet's trigger before the cursor expands, else the next field. */
  tab(): this {
    const m = findMatches(this.state, false)[0];
    if (m) return this.apply(snippetSpec(this.state, m.snippet, { from: m.from, to: this.state.selection.main.head, captures: m.captures }));
    return this.apply(fieldMove(this.state, 1)!);
  }

  /** Whether a diagnostic on `line` (now), reported for `version` (default: the current one), is held. */
  held(line: number, version = this.version, lineTo = line): boolean {
    return this.holds.holds(this.state.doc, line, lineTo, version);
  }

  /** The lines (1-based) held for `version`, of the first `n`. */
  heldLines(version = this.version, n = this.state.doc.lines): number[] {
    return Array.from({ length: n }, (_, i) => i + 1).filter((l) => this.held(l, version));
  }

  get text(): string {
    return this.state.doc.toString();
  }
}

describe('diagnostics held while an insertion is filled in', () => {
  it('dm: its lines and the rest of its paragraph, for the versions with the field empty; a filled field lets later ones show', () => {
    const e = new Editing('Some text before.\n|\nText after.\n\nMore.');
    e.type('dm');
    expect(e.text).toBe('Some text before.\n\\[\n  \n\\]\nText after.\n\nMore.');
    const inserted = e.version;
    // `\[`, the field's line, `\]`, the rest of the paragraph and the blank line ending it
    expect(e.heldLines()).toEqual([2, 3, 4, 5, 6]);
    // what was reported before the insertion is not held
    expect(e.heldLines(inserted - 1)).toEqual([]);
    expect(fillingInsertions(e.state)).toHaveLength(1);
    // something typed: what was reported for the empty field stays held, what comes next is shown
    e.type('x');
    expect(e.text).toContain('\\[\n  x\n\\]');
    expect(e.heldLines(inserted)).toEqual([2, 3, 4, 5, 6]);
    expect(e.heldLines()).toEqual([]);
    expect(fillingInsertions(e.state)).toEqual([]);
    // the last Tab ends the fields: nothing to let go
    e.tab();
    expect(e.released).toBe(0);
    expect(e.heldLines(inserted)).toEqual([2, 3, 4, 5, 6]);
    // a diagnostic over several lines is held when they meet the insertion's
    expect(e.held(1, inserted, 2)).toBe(true);
    expect(e.held(1, inserted, 1)).toBe(false);
  });

  it('dm: Escape, the cursor leaving, or the last Tab with the field still empty lets go of what was held', () => {
    for (const end of ['escape', 'leave', 'tab'] as const) {
      const e = new Editing('Before.\n|\n\nAfter.');
      e.type('dm');
      const inserted = e.version;
      expect(e.heldLines(inserted)).toEqual([2, 3, 4, 5]);
      if (end === 'escape') e.apply({ effects: setFields.of(null) });
      else if (end === 'leave') e.apply({ selection: EditorSelection.cursor(0) });
      else e.tab();
      expect(e.released, end).toBe(1);
      expect(e.heldLines(inserted), end).toEqual([]);
      expect(e.holds.empty, end).toBe(true);
    }
  });

  it('an edit that ends the fields (undo) holds what was reported, rather than letting it go', () => {
    const e = new Editing('Before.\n|\n\nAfter.');
    e.type('dm');
    const inserted = e.version;
    let undone: Transaction | null = null;
    undo({ state: e.state, dispatch: (t) => (undone = t) });
    expect(undone).not.toBeNull();
    e.apply(undone!);
    expect(e.text).toBe('Before.\ndm\n\nAfter.');
    expect(e.released).toBe(0);
    expect(e.heldLines(inserted).length).toBeGreaterThan(0);
    expect(e.heldLines()).toEqual([]);
  });

  it('beg: the suggested name is unfilled until it is typed over; its copy in \\end with it', () => {
    const e = new Editing('Text.\n\n|\n\nAfter.');
    e.type('beg').tab();
    expect(e.text).toBe('Text.\n\n\\begin{environment}\n  \n\\end{environment}\n\nAfter.');
    const inserted = e.version;
    expect(e.heldLines()).toEqual([3, 4, 5, 6]);
    e.type('itemize');
    expect(e.text).toContain('\\begin{itemize}\n  \n\\end{itemize}');
    expect(e.heldLines(inserted)).toEqual([3, 4, 5, 6]);
    expect(e.heldLines()).toEqual([]);
  });

  it('a fraction from the Insert menu: held while either field is empty', () => {
    const e = new Editing('Text | more.\nNext line.\n\nAfter.');
    e.apply(constructSpec(e.state, { template: '\\frac{${1}}{${2}}' }));
    expect(e.text.split('\n')[0]).toBe('Text \\frac{}{} more.');
    const inserted = e.version;
    expect(e.heldLines()).toEqual([1, 2, 3]);
    e.type('a');
    expect(e.heldLines()).toEqual([1, 2, 3]);
    e.tab().type('b');
    expect(e.text.split('\n')[0]).toBe('Text \\frac{a}{b} more.');
    expect(e.heldLines()).toEqual([]);
    expect(e.heldLines(inserted)).toEqual([1, 2, 3]);
  });

  it('a suggestion kept as it is (a link’s url) is unfilled; a construct without fields holds nothing', () => {
    const e = new Editing('See |.');
    e.apply(constructSpec(e.state, { template: '\\href{${1:url}}{${2}}', wrap: 2 }));
    expect(e.text).toBe('See \\href{url}{}.');
    e.tab().type('here');
    expect(e.held(1)).toBe(true);
    // back to the url, typed over
    e.apply(fieldMove(e.state, -1)!).type('x.org');
    expect(e.text).toBe('See \\href{x.org}{here}.');
    expect(e.held(1)).toBe(false);
    const f = new Editing('See |.');
    f.apply(constructSpec(f.state, { template: '\\LaTeX{}' }));
    expect(f.holds.empty).toBe(true);
    expect(f.heldLines()).toEqual([]);
  });

  it('mk: the blank line ending its paragraph, where TeX reports the `$$`', () => {
    const f = new Editing('Some text | and more\nnext line\n\nAfter.');
    f.type('mk');
    expect(f.text.split('\n')[0]).toBe('Some text $$ and more');
    expect(f.heldLines()).toEqual([1, 2, 3]);
    f.type('x');
    expect(f.heldLines()).toEqual([]);
  });

  it('a selection a snippet wraps is the user’s text, not a suggestion: it is not held for it', () => {
    const dm = library.snippets.find((s) => s.trigger === 'dm')!;
    const e = new Editing('Before.\n|x = y\n\nAfter.');
    const from = e.state.selection.main.from;
    e.apply({ selection: EditorSelection.range(from, from + 5) });
    e.apply(snippetSpec(e.state, dm, { from, to: from + 5, visual: 'x = y', captures: ['dm'] }));
    expect(e.text).toBe('Before.\n\\[\n  x = y\n\\]\n\nAfter.');
    expect(e.heldLines()).toEqual([]);
    // emptied, it is unfilled again
    const field = e.text.indexOf('x = y');
    e.apply({ changes: { from: field, to: field + 5 }, selection: EditorSelection.cursor(field), userEvent: 'delete' });
    expect(e.heldLines()).toEqual([2, 3, 4, 5]);
  });

  it('a snippet inside a field: the inner one is held while unfilled; the outer one, filled by it, no longer', () => {
    const e = new Editing('Before.\n|\n\nAfter.');
    e.type('dm//');
    expect(e.text).toBe('Before.\n\\[\n  \\frac{}{}\n\\]\n\nAfter.');
    expect(fillingInsertions(e.state)).toHaveLength(1);
    expect(e.heldLines()).toEqual([3, 4, 5]);
    e.type('a').tab().type('b');
    expect(e.text).toContain('\\frac{a}{b}');
    expect(e.heldLines()).toEqual([]);
  });
});
