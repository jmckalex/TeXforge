// An AI assistant's edits (docs/23 §8): resolved against the buffer now, refused when stale, made
// as one Undo step (outside-edit.ts), highlighted, or shown as a suggestion.
import { history, undo } from '@codemirror/commands';
import { ChangeSet, EditorSelection, EditorState, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { cursorInsert, resolveReplacements, selectionReplace, type BufferNow } from '../src/assistant-edit.ts';
import { flashOutside, outsideEditSpec, outsideFlash, outsideSuggestion, suggestOutside } from '../src/outside-edit.ts';

const DOC = ['\\begin{figure}', '\\caption{Two}\\label{fig:2}', '\\end{figure}', 'After.', 'After.'].join('\n');

/** A buffer whose history is: version 1 = `first`, then each change one version more. */
function buffer(first: string, ...changes: Array<{ from: number; to?: number; insert: string }>): BufferNow & { versions: Text[] } {
  const versions = [Text.of(first.split('\n'))];
  const sets: ChangeSet[] = [];
  let doc = versions[0]!;
  for (const c of changes) {
    const set = ChangeSet.of([c], doc.length);
    sets.push(set);
    doc = set.apply(doc);
    versions.push(doc);
  }
  const state = EditorState.create({ doc: doc.toString(), extensions: [history(), outsideFlash, outsideSuggestion] });
  return {
    state,
    version: versions.length,
    versions,
    lineNow(line, version) {
      const old = versions[version - 1];
      if (!old || line > old.lines) return null;
      let pos = old.line(line).from;
      for (const s of sets.slice(version - 1)) pos = s.mapPos(pos, 1);
      return state.doc.lineAt(pos).number;
    },
  };
}

describe('resolveReplacements', () => {
  it('finds text that is there once, and refuses text that is not, or is there more than once', () => {
    const b = buffer(DOC);
    const r = resolveReplacements(b, 1, [{ old: '\\end{figure}', new: '\\end{figure}\nNew.' }]);
    expect(r).toEqual({ ok: true, changes: [{ from: DOC.indexOf('\\end{figure}'), to: DOC.indexOf('\\end{figure}') + 12, insert: '\\end{figure}\nNew.', expect: '\\end{figure}' }] });
    const missing = resolveReplacements(b, 1, [{ old: 'Three', new: 'x' }]);
    expect(missing.ok).toBe(false);
    const twice = resolveReplacements(b, 1, [{ old: 'After.', new: 'x' }]);
    expect(twice.ok === false && twice.reason).toMatch(/2 times \(lines 4, 5\)/);
  });

  it('takes the line to tell occurrences apart, and says where the text begins when the line is wrong', () => {
    const b = buffer(DOC);
    const r = resolveReplacements(b, 1, [{ old: 'After.', new: 'Later.', line: 5 }]);
    expect(r.ok && r.changes[0]!.from).toBe(DOC.lastIndexOf('After.'));
    const wrong = resolveReplacements(b, 1, [{ old: '\\caption', new: 'x', line: 1 }]);
    expect(wrong.ok === false && wrong.reason).toMatch(/begins on line 2/);
  });

  it('applies an edit read at an older version when its text is unchanged, mapping its line', () => {
    // the user typed a line at the top after the assistant read version 1
    const b = buffer(DOC, { from: 0, insert: '% note\n' });
    const r = resolveReplacements(b, 1, [{ old: 'After.', new: 'Later.', line: 4 }]);
    expect(r.ok && b.state.doc.lineAt(r.changes[0]!.from).number).toBe(5);
  });

  it('takes an empty old for the whole of a file that has no text yet, and for no other', () => {
    for (const blank of ['', '\n', '  \n\n']) {
      const b = buffer(blank);
      expect(resolveReplacements(b, 1, [{ old: '', new: '\\section{A}' }]), JSON.stringify(blank)).toEqual({ ok: true, changes: [{ from: 0, to: blank.length, insert: '\\section{A}', expect: blank }] });
      const two = resolveReplacements(b, 1, [{ old: '', new: 'A' }, { old: '', new: 'B' }]);
      expect(two.ok === false && two.reason).toBe('An empty old stands for the whole file, so give that one replacement only.');
    }
    const full = resolveReplacements(buffer(DOC), 1, [{ old: '', new: 'x' }]);
    expect(full.ok === false && full.reason).toBe('old is empty, which is only for a file that has no text yet. Give the exact text to replace.');
  });

  it('refuses an edit whose text changed since the version read (stale)', () => {
    const at = DOC.indexOf('Two');
    const b = buffer(DOC, { from: at, to: at + 3, insert: 'Second' });
    const r = resolveReplacements(b, 1, [{ old: '\\caption{Two}', new: '\\caption{2}' }]);
    expect(r.ok === false && r.reason).toMatch(/has changed since version 1 \(it is now 2\); read the buffer again/);
    const atLine = resolveReplacements(b, 1, [{ old: '\\caption{Two}', new: 'x', line: 2 }]);
    expect(atLine.ok === false && atLine.reason).toMatch(/no longer at line 2/);
    expect(resolveReplacements(b, 3, [{ old: 'After.', new: 'x', line: 4 }]).ok).toBe(false);
  });

  it('refuses overlapping replacements', () => {
    const b = buffer(DOC);
    const r = resolveReplacements(b, 1, [{ old: '\\begin{figure}\n\\caption', new: 'a' }, { old: '\\caption{Two}', new: 'b' }]);
    expect(r.ok === false && r.reason).toMatch(/overlap/);
  });
});

describe('outsideEditSpec', () => {
  it('makes several replacements one Undo step, and says where the new text is', () => {
    const b = buffer(DOC);
    const r = resolveReplacements(b, 1, [{ old: 'Two', new: 'Second' }, { old: 'After.', new: 'Later.', line: 4 }]);
    if (!r.ok) throw new Error(r.reason);
    const out = outsideEditSpec(b.state, r.changes, 'input.assistant');
    if (!out.ok) throw new Error('refused');
    let s = b.state.update(out.spec).state;
    expect(s.doc.toString()).toContain('\\caption{Second}');
    expect(s.doc.line(4).text).toBe('Later.');
    expect(out.ranges.map((g) => s.sliceDoc(g.from, g.to))).toEqual(['Second', 'Later.']);
    // typing after it is a step of its own
    s = s.update({ changes: { from: s.doc.length, insert: '!' }, userEvent: 'input.type' }).state;
    let back = s;
    undo({ state: back, dispatch: (tr) => (back = tr.state) });
    expect(back.doc.toString()).toContain('\\caption{Second}');
    undo({ state: back, dispatch: (tr) => (back = tr.state) });
    expect(back.doc.toString()).toBe(DOC);
  });

  it('refuses a range that no longer holds what it expects', () => {
    const b = buffer(DOC);
    expect(outsideEditSpec(b.state, [{ from: 0, to: 6, insert: 'x', expect: 'nope' }], 'input.assistant')).toEqual({ ok: false, index: 0 });
  });

  it('highlights the new text, and shows a suggestion without changing the text', () => {
    const b = buffer(DOC);
    let s = b.state.update({ effects: flashOutside.of([{ from: 0, to: 6 }]) }).state;
    expect(s.field(outsideFlash).size).toBe(1);
    s = s.update({ effects: suggestOutside.of({ id: 1, changes: [{ from: 0, to: 6, insert: 'X' }] }) }).state;
    expect(s.doc.toString()).toBe(DOC);
    s = s.update({ changes: { from: 0, insert: 'ab' } }).state;
    expect(s.field(outsideSuggestion)!.changes[0]).toEqual({ from: 2, to: 8, insert: 'X' });
  });

  it('keeps a change marked before in front of what is typed at it, as a held cursor is', () => {
    const b = buffer(DOC);
    const at = DOC.indexOf('After.');
    let s = b.state.update({ effects: suggestOutside.of({ id: 2, changes: [{ from: at, to: at, insert: 'New', before: true }, { from: at, to: at, insert: 'Old' }] }) }).state;
    s = s.update({ changes: { from: at, insert: 'typed ' } }).state;
    expect(s.field(outsideSuggestion)!.changes).toEqual([{ from: at, to: at, insert: 'New', before: true }, { from: at + 6, to: at + 6, insert: 'Old' }]);
  });
});

describe('at the cursor and the selection', () => {
  it('inserts at the cursor, refused when the buffer moved on from the version given', () => {
    const b = buffer(DOC);
    const s = b.state.update({ selection: EditorSelection.cursor(DOC.indexOf('After.')) }).state;
    const r = cursorInsert({ ...b, state: s }, 'New\n', 1);
    expect(r.ok && r.changes[0]!.from).toBe(DOC.indexOf('After.'));
    expect(cursorInsert({ ...b, state: s }, 'New\n', undefined).ok).toBe(true);
    expect(cursorInsert({ ...b, state: s, version: 2 }, 'New\n', 1).ok).toBe(false);
  });

  it('replaces the selection only when it holds the text expected', () => {
    const b = buffer(DOC);
    const at = DOC.indexOf('Two');
    const s = b.state.update({ selection: EditorSelection.range(at, at + 3) }).state;
    expect(selectionReplace({ ...b, state: s }, 'Three', 'Two', 1)).toEqual({ ok: true, changes: [{ from: at, to: at + 3, insert: 'Three', expect: 'Two' }] });
    const r = selectionReplace({ ...b, state: s }, 'Three', 'Tw', undefined);
    expect(r.ok === false && r.reason).toMatch(/now holds "Two"/);
  });
});
