/**
 * The editor's side of the project tools (src/project-tools): replacements and reverts are
 * inserted exactly as written, whatever the hard-wrap mode (fill, sentence), as one undo step;
 * change marks follow edits and take a diff from an older text without losing their place.
 */

import { history, undo } from '@codemirror/commands';
import { EditorSelection, EditorState, Transaction } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { pairs } from '../src/pairs.ts';
import {
  changeGutter, changeMarksField, changeMarksOf, changeSnapshot, hunkAtLine, REPLACE_EVENT, revertSpec, REVERT_EVENT, setChangeHunks, type ChangeHunk,
} from '../src/project-tools/index.ts';
import { editKind, hardWrap, wrapSettings } from '../src/wrap.ts';
import { isolateHistory } from '@codemirror/commands';

const para = 'This is a paragraph of ordinary words that the hard wrap would happily refill at column forty. It goes on. And on.\n\nNext paragraph.\n';

function wrapped(mode: 'fill' | 'sentence'): EditorState {
  return EditorState.create({
    doc: para,
    selection: EditorSelection.cursor(0),
    extensions: [history(), wrapSettings.of({ mode, column: 40 }), hardWrap(), pairs(), changeGutter()],
  });
}

describe('replacements are inserted as written', () => {
  for (const mode of ['fill', 'sentence'] as const) {
    it(`in ${mode} mode, a replacement and a revert refill nothing`, () => {
      const s = wrapped(mode);
      // the same change typed would be refilled: the filter acts on typing
      const typed = s.update({ changes: { from: 5, to: 7, insert: 'was' }, userEvent: 'input.type' });
      expect(editKind(typed)).not.toBeNull();
      // Find in Project's replacement: inserted exactly
      const tr = s.update({ changes: [{ from: 5, to: 7, insert: 'was' }, { from: 92, to: 94, insert: 'goes' }], userEvent: REPLACE_EVENT, annotations: isolateHistory.of('full') });
      expect(editKind(tr)).toBeNull();
      const after = tr.state.doc.toString();
      expect(after).toBe(para.slice(0, 5) + 'was' + para.slice(7, 92) + 'goes' + para.slice(94));
      // one undo step
      let undone = tr.state;
      undo({ state: undone, dispatch: (t) => (undone = t.state) });
      expect(undone.doc.toString()).toBe(para);
      // a revert likewise
      const r = s.update({ changes: { from: 0, to: 4, insert: 'That' }, userEvent: REVERT_EVENT });
      expect(editKind(r)).toBeNull();
      expect(r.state.doc.toString()).toBe('That' + para.slice(4));
    });
  }

  it('does not rename the partner of an environment tag it replaces', () => {
    const doc = '\\begin{itemize}\n\\item x\n\\end{itemize}\n';
    const s = EditorState.create({ doc, extensions: [pairs()] });
    const tr = s.update({ changes: { from: 7, to: 14, insert: 'enumerate' }, userEvent: REPLACE_EVENT });
    expect(tr.state.doc.toString()).toBe('\\begin{enumerate}\n\\item x\n\\end{itemize}\n');
  });
});

describe('change marks', () => {
  const base = EditorState.create({ doc: 'one\ntwo\nthree\nfour\n', extensions: [history(), changeGutter()] });

  it('take a diff from an older text and map it through the edits made since', () => {
    let s = base.update({ effects: changeSnapshot.of(1) }).state;
    // the diff was computed for the text at snapshot 1: line 2 changed
    const hunks: ChangeHunk[] = [{ kind: 'changed', from: 4, to: 7, old: 'TWO', oldLine: 2, oldLines: 1 }];
    // meanwhile the user typed a line at the top
    s = s.update({ changes: { from: 0, insert: 'zero\n' }, userEvent: 'input.type' }).state;
    s = s.update({ effects: setChangeHunks.of({ snapshot: 1, hunks }) }).state;
    expect(changeMarksOf(s)).toEqual([{ kind: 'changed', from: 3, to: 3 }]);
    // a result for an older snapshot is dropped
    const stale = s.update({ effects: [changeSnapshot.of(2), setChangeHunks.of({ snapshot: 1, hunks: [] })] }).state;
    expect(changeMarksOf(stale)).toEqual([{ kind: 'changed', from: 3, to: 3 }]);
    // marks move with typing, without a new diff
    s = s.update({ changes: { from: 0, insert: 'more\n' }, userEvent: 'input.type' }).state;
    expect(changeMarksOf(s)).toEqual([{ kind: 'changed', from: 4, to: 4 }]);
  });

  it('revert puts HEAD’s lines back as one undo step: changed, added, deleted', () => {
    const head = 'one\ntwo\nthree\nfour\n';
    const cases: Array<{ now: string; hunk: ChangeHunk }> = [
      { now: 'one\nTWO\nthree\nfour\n', hunk: { kind: 'changed', from: 4, to: 7, old: 'two', oldLine: 2, oldLines: 1 } },
      { now: 'one\ntwo\nnew\nthree\nfour\n', hunk: { kind: 'added', from: 8, to: 11, old: '', oldLine: 3, oldLines: 0 } },
      { now: 'one\nfour\n', hunk: { kind: 'deleted', from: 4, to: 4, old: 'two\nthree', oldLine: 2, oldLines: 2 } },
      { now: 'one\ntwo\nthree\nfour\nfive', hunk: { kind: 'added', from: 19, to: 23, old: '', oldLine: 5, oldLines: 0 } },
    ];
    for (const c of cases) {
      const s = EditorState.create({ doc: c.now, extensions: [history(), changeGutter()] });
      const tr = s.update(revertSpec(s, c.hunk));
      expect(tr.annotation(Transaction.userEvent)).toBe(REVERT_EVENT);
      expect(tr.state.doc.toString()).toBe(c.hunk.kind === 'added' && c.now.endsWith('five') ? 'one\ntwo\nthree\nfour\n'.slice(0, -1) : head);
    }
  });

  it('finds the hunk at a line, deletions included', () => {
    let s = EditorState.create({ doc: 'one\nfour\n', extensions: [changeGutter()] });
    s = s.update({ effects: [changeSnapshot.of(1), setChangeHunks.of({ snapshot: 1, hunks: [{ kind: 'deleted', from: 4, to: 4, old: 'two\nthree', oldLine: 2, oldLines: 2 }] })] }).state;
    expect(hunkAtLine(s, 0)).toBe(0); // the mark is below line 1
    expect(hunkAtLine(s, 4)).toBe(-1);
    expect(s.field(changeMarksField).hunks).toHaveLength(1);
  });
});
