/**
 * The picture window's data files (src/picture/data-files.ts, docs/26 stage P5): a file read once,
 * edited in the source pane's state (Undo takes an edit back with the pane's history), sent to the
 * session only when it has not that text, applied when changed or new and named by the picture;
 * a file's name as the picture writes it, as a project path or why not (shared `dataPathOf`).
 */

import { describe, expect, it } from 'vitest';
import { history, isolateHistory, redo, undo } from '@codemirror/commands';
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import { dataExtension, dataField, DataFiles } from '../src/picture/data-files.ts';
import { dataPathOf, type PictureDataRead } from '../src/shared/picture-api.ts';

function setup(files: Record<string, PictureDataRead>) {
  let state = EditorState.create({ doc: 'picture', extensions: [history(), dataExtension] });
  let changed = 0;
  const reads: string[] = [];
  const dispatch = (spec: TransactionSpec): void => {
    state = state.update(spec).state;
  };
  const data = new DataFiles({
    read: (w) => {
      reads.push(w);
      return Promise.resolve(files[w] ?? { ok: false, reason: 'no' });
    },
    state: () => state,
    dispatch: (spec) => dispatch({ ...spec, annotations: Transaction.addToHistory.of(false) }),
    changed: () => void changed++,
  });
  const run = (cmd: typeof undo): void => void cmd({ state, dispatch: (tr) => (state = tr.state) });
  return { data, reads, changed: () => changed, state: () => state, dispatch, run };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('data files in the picture window', () => {
  it('reads each file once; an edit is in the history; the session is sent what it has not; Apply takes what changed', async () => {
    const t = setup({ 'a.csv': { ok: true, path: 'a.csv', text: 'x,y\n1,2\n', open: false }, '../b.csv': { ok: false, reason: 'outside the project: typeset, not edited here' } });
    t.data.want(['a.csv', '../b.csv']);
    t.data.want(['a.csv', '../b.csv']);
    await tick();
    expect(t.reads).toEqual(['a.csv', '../b.csv']);
    expect(t.changed()).toBe(2);
    expect(t.data.text('a.csv')).toBe('x,y\n1,2\n');
    expect(t.data.text('../b.csv')).toBeNull();
    expect(t.data.why('../b.csv')).toBe('outside the project: typeset, not edited here');
    // as read: nothing to send, nothing to apply
    expect(t.data.unsent()).toEqual([]);
    expect(t.data.dirty()).toBe(false);
    // a cell edited (one Undo step)
    const e = t.data.edit('a.csv', [{ from: 6, to: 7, insert: '5' }])!;
    t.dispatch({ effects: e, annotations: isolateHistory.of('full') });
    expect(t.data.text('a.csv')).toBe('x,y\n1,5\n');
    expect(t.data.unsent()).toEqual([{ file: 'a.csv', text: 'x,y\n1,5\n' }]);
    expect(t.data.forApply()).toEqual([{ path: 'a.csv', base: 'x,y\n1,2\n', text: 'x,y\n1,5\n' }]);
    t.data.sent(t.data.unsent());
    expect(t.data.unsent()).toEqual([]);
    // a drag's text in place of the working one
    expect(t.data.unsent([{ file: 'a.csv', text: 'x,y\n1,9\n' }])).toEqual([{ file: 'a.csv', text: 'x,y\n1,9\n' }]);
    // Undo: the file as read; the session has the edit, so it is sent the text again
    t.run(undo);
    expect(t.data.text('a.csv')).toBe('x,y\n1,2\n');
    expect(t.data.dirty()).toBe(false);
    expect(t.data.unsent()).toEqual([{ file: 'a.csv', text: 'x,y\n1,2\n' }]);
    t.run(redo);
    expect(t.data.text('a.csv')).toBe('x,y\n1,5\n');
    // a file the picture no longer names is not applied
    t.data.want([]);
    expect(t.data.forApply()).toEqual([]);
    t.data.want(['a.csv']);
    // applied: what was applied is what was read now
    t.data.applied(t.data.forApply());
    expect(t.data.dirty()).toBe(false);
    // a new session has the project's files only
    t.data.newSession();
    expect(t.data.unsent()).toEqual([]);
  });

  it('a new file (Insert → Plot…) is sent and applied with no base; Revert takes a changed file back, as one Undo', async () => {
    const t = setup({ 'a.csv': { ok: true, path: 'a.csv', text: '1 2\n', open: true } });
    t.data.addFresh('data/p.csv', 'data/p.csv', 'x,y\n1,2\n');
    t.data.want(['data/p.csv', 'a.csv']);
    await tick();
    expect(t.data.unsent()).toEqual([{ file: 'data/p.csv', text: 'x,y\n1,2\n' }]);
    expect(t.data.forApply()).toEqual([{ path: 'data/p.csv', base: null, text: 'x,y\n1,2\n' }]);
    t.dispatch({ effects: t.data.edit('a.csv', [{ from: 0, to: 1, insert: '7' }])!, annotations: isolateHistory.of('full') });
    expect(t.data.text('a.csv')).toBe('7 2\n');
    t.dispatch({ effects: t.data.revertEffects(), annotations: isolateHistory.of('full') });
    expect(t.data.text('a.csv')).toBe('1 2\n');
    t.run(undo);
    expect(t.data.text('a.csv')).toBe('7 2\n');
    expect(t.state().field(dataField).size).toBe(2);
  });

  it('a name as the picture writes it: a project path, or why not', () => {
    expect(dataPathOf('data.csv')).toEqual({ path: 'data.csv' });
    expect(dataPathOf(' ./data/a.dat ')).toEqual({ path: 'data/a.dat' });
    for (const p of ['../shared/a.csv', '/Users/x/a.csv', '~/a.csv', 'C:/a.csv', 'data/../../a.csv']) expect(dataPathOf(p)).toEqual({ why: 'outside the project: typeset, not edited here' });
    expect(dataPathOf('figure.tex')).toEqual({ why: expect.stringMatching(/^not a data file/) });
  });
});
