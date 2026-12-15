/**
 * Typewriter mode and Ctrl-L (src/assist/typewriter.ts): which transactions re-centre, that the
 * mode costs nothing while off, and that Ctrl-L is left to the registry. The scrolling itself is measured in the real app (e2e:assist).
 */

import { EditorState, StateEffect, Transaction } from '@codemirror/state';
import { EditorView, keymap, type KeyBinding } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { editorExtensions } from '../../src/setup.ts';
import { fromKeyboard, recenter, typewriter, typewriterCompartment } from '../../src/assist/typewriter.ts';
import { withoutKeys } from '../../src/released-keys.ts';

const make = (on: boolean): EditorState =>
  EditorState.create({ doc: 'one two three\n'.repeat(50), extensions: editorExtensions({ wrap: { mode: 'fill', column: 40 }, keymap: 'default', fontSize: 13, completion: { labels: () => [], citations: () => [], files: () => [], current: () => null }, assist: { typewriter: on } }) });

// CodeMirror's scroll effect type, taken from an effect it makes
const SCROLL = (EditorView.scrollIntoView(0) as unknown as { type: Parameters<StateEffect<unknown>['is']>[0] }).type;
const scrolls = (tr: Transaction): boolean => tr.effects.some((e) => e.is(SCROLL));

describe('typewriter mode', () => {
  it('re-centres typing, deleting, moving with keys, undo; never the mouse or the program', () => {
    const s = make(true);
    for (const ev of ['input.type', 'delete.backward', 'select', 'undo', 'input.complete', 'tidy', 'rewrap']) {
      const tr = s.update({ changes: { from: 0, insert: 'x' }, userEvent: ev });
      expect(scrolls(tr), ev).toBe(true);
    }
    for (const ev of ['select.pointer', 'input.drop', undefined]) {
      const tr = s.update({ selection: { anchor: 5 }, ...(ev ? { userEvent: ev } : {}) });
      expect(scrolls(tr), String(ev)).toBe(false);
    }
  });

  it('aims at the final cursor, after the wrap filter moved it', () => {
    const s = make(true);
    const at = s.doc.line(10).to;
    const tr = s.update({ changes: { from: at, insert: ' more words that overflow the column of forty' }, selection: { anchor: at + 45 }, userEvent: 'input.type' });
    const eff = tr.effects.find((e) => e.is(SCROLL)) as StateEffect<{ range: { head: number } }> | undefined;
    expect(eff).toBeDefined();
    expect(eff!.value.range.head).toBe(tr.newSelection.main.head);
  });

  it('does nothing while off, and turns on and off by its compartment', () => {
    const off = make(false);
    expect(scrolls(off.update({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' }))).toBe(false);
    const on = off.update({ effects: typewriterCompartment.reconfigure(typewriter(true)) }).state;
    expect(scrolls(on.update({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' }))).toBe(true);
    expect(fromKeyboard(on.update({ userEvent: 'select.pointer', selection: { anchor: 1 } }))).toBe(false);
  });
});

describe('Ctrl-L', () => {
  it('is not bound by the editor itself: the registry gives it to edit.recenter on a Mac, releasing select line', () => {
    const s = make(false);
    const bindings = s.facet(keymap).flat();
    // no binding of the editor's own runs the recentre (the registry's key does, through setCommandKeys)
    expect(bindings.some((b) => b.run === recenter)).toBe(false);
    // the base keymap has select line on a Mac's Ctrl-L until the registry releases it
    const macCtrlL = (bs: readonly KeyBinding[]): KeyBinding[] => bs.filter((b) => (b.mac ?? b.key) === 'Ctrl-l');
    expect(macCtrlL(bindings).length).toBeGreaterThan(0);
    expect(macCtrlL(withoutKeys(bindings, ['Ctrl-l'], true))).toEqual([]);
  });
});
