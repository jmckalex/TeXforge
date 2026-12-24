// One Undo across files (src/linked-undo.ts, docs/26 stage P5): a change recorded in two files is
// undone and redone in the other when it is in one, unless that file has an edit of its own on
// top; a data file's changed lines.
import { describe, expect, it } from 'vitest';
import { history, isolateHistory, redo, undo } from '@codemirror/commands';
import { EditorState, type Transaction } from '@codemirror/state';
import { lineChanges, LinkedUndo } from '../src/linked-undo.ts';

const make = (doc: string): EditorState => EditorState.create({ doc, extensions: [history()] });
const edit = (s: EditorState, from: number, to: number, insert: string): EditorState => s.update({ changes: { from, to, insert }, annotations: isolateHistory.of('full') }).state;
function run(cmd: typeof undo, s: EditorState): { state: EditorState; trs: Transaction[] } {
  const trs: Transaction[] = [];
  cmd({ state: s, dispatch: (tr) => void trs.push(tr) });
  return { state: trs.at(-1)?.state ?? s, trs };
}

describe('linked undo', () => {
  it('undo in the paper undoes the data file; redo redoes it; an edit on top leaves a file alone', () => {
    let paper = edit(make('a picture'), 2, 9, 'plot');
    let data = edit(make('x,y\n1,2\n'), 6, 7, '5');
    const l = new LinkedUndo();
    l.record(new Map([['main.tex', paper], ['data.csv', data]]));
    const states = (): Record<string, EditorState> => ({ 'main.tex': paper, 'data.csv': data });
    const u = run(undo, paper);
    paper = u.state;
    expect(paper.doc.toString()).toBe('a picture');
    expect(l.follow('main.tex', u.trs, paper, (f) => states()[f] ?? null)).toEqual({ kind: 'undo', files: ['data.csv'] });
    data = run(undo, data).state;
    expect(data.doc.toString()).toBe('x,y\n1,2\n');
    // redo from the data file: the paper follows
    const r = run(redo, data);
    data = r.state;
    expect(l.follow('data.csv', r.trs, data, (f) => states()[f] ?? null)).toEqual({ kind: 'redo', files: ['main.tex'] });
    paper = run(redo, paper).state;
    expect(paper.doc.toString()).toBe('a plot');
    // an edit of the data file's own on top: undo in the paper leaves it
    data = edit(data, 0, 0, '% ');
    const u2 = run(undo, paper);
    expect(l.follow('main.tex', u2.trs, u2.state, (f) => states()[f] ?? null)).toEqual({ kind: 'undo', files: [] });
    // an ordinary edit is no undo
    expect(l.follow('main.tex', [paper.update({ changes: { from: 0, insert: 'x' } })], paper, () => null)).toBeNull();
  });

  it('a data file’s changed lines only', () => {
    expect(lineChanges('x y\n1 2\n3 4\n', 'x y\n1 2\n3 40\n')).toEqual([{ from: 11, to: 11, insert: '0' }]);
    expect(lineChanges('x y\n1 2\n3 4\n', 'x y\n1 7\n3 9\n')).toEqual([
      { from: 6, to: 7, insert: '7' },
      { from: 10, to: 11, insert: '9' },
    ]);
    // a row added: one replacement between the common ends
    expect(lineChanges('x y\n1 2\n', 'x y\n1 2\n5 6\n')).toEqual([{ from: 8, to: 8, insert: '5 6\n' }]);
    expect(lineChanges('same', 'same')).toEqual([]);
  });
});
