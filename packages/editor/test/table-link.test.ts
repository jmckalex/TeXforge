/**
 * The table windows' links in the main editor (table-link.ts): which range Edit Table links at the
 * cursor (the float holding the table alone, else the environment), or why none; links mapped
 * through edits and gone with their text; Apply only over the text the window's edits were made
 * against, as one Undo step with the preamble's packages in it; the gutter marks of an open window.
 */

import { history, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { addTableLink, removeTableLink, setTablePending, TABLE_APPLY_EVENT, tableApplySpec, tableInText, tableLinkAt, tableLinkExtensions, tableLinkOf, tableMarksOf, tablePending, tableToLink } from '../src/table-link.ts';

const TAB = '\\begin{tabular}{lr}\na & 1 \\\\\nb & 2 \\\\\n\\end{tabular}';
const FLOAT = `\\begin{table}[t]\n\\centering\n${TAB}\n\\caption{Two.}\\label{tab:two}\n\\end{table}`;
const DOC = `\\documentclass{article}\n\\begin{document}\nText.\n\n${FLOAT}\n\nMore.\n\n${TAB}\n\\end{document}\n`;
const F0 = DOC.indexOf(FLOAT);
const T1 = DOC.indexOf(TAB, F0 + FLOAT.length);

describe('the table Edit Table links', () => {
  it('a float holding the table alone: the float, its label for the title', () => {
    const r = tableToLink(DOC, DOC.indexOf('b & 2'));
    if ('error' in r) throw new Error(r.error);
    expect(DOC.slice(r.from, r.to)).toBe(FLOAT);
    expect(FLOAT.slice(r.place.from, r.place.to)).toBe(TAB);
    expect(r.place.env).toBe('tabular');
    expect(r.label).toBe('tab:two');
    expect(r.line).toBe(DOC.slice(0, DOC.indexOf(TAB)).split('\n').length);
    // the cursor in the caption: the float's one table
    const c = tableToLink(DOC, DOC.indexOf('Two.'));
    expect('error' in c ? null : [c.from, c.to]).toEqual([r.from, r.to]);
  });
  it('a table outside a float: its environment', () => {
    const r = tableToLink(DOC, T1 + 22);
    if ('error' in r) throw new Error(r.error);
    expect([r.from, r.to]).toEqual([T1, T1 + TAB.length]);
    expect(r.place).toEqual({ from: 0, to: TAB.length, env: 'tabular' });
    expect(r.label).toBeNull();
  });
  it('a float with two tables: the one at the cursor, alone', () => {
    const two = `\\begin{table}\n${TAB}\n\\quad\n${TAB.replace('a & 1', 'c & 3')}\n\\end{table}`;
    const r = tableToLink(two, two.indexOf('c & 3'));
    if ('error' in r) throw new Error(r.error);
    expect(two.slice(r.from, r.to)).toBe(TAB.replace('a & 1', 'c & 3'));
    // the caption of a float with two: which one is not known
    expect(tableToLink(`${two}\\caption{x}`, two.indexOf('\\quad'))).toHaveProperty('error');
  });
  it('says why not: outside a table, unclosed, in a definition, made from data', () => {
    expect(tableToLink(DOC, DOC.indexOf('More.'))).toEqual({ error: 'The cursor is not in a table.' });
    expect((tableToLink('\\begin{tabular}{l}\na \\\\\n', 22) as { error: string }).error).toMatch(/no \\end\{tabular\}/);
    const def = '\\newcommand{\\t}{\\begin{tabular}{l}a\\end{tabular}}';
    expect((tableToLink(def, def.indexOf('a\\end')) as { error: string }).error).toMatch(/macro/);
    const csv = '\\csvautotabular{data.csv}';
    const r = tableToLink(csv, 3);
    expect('error' in r).toBe(true);
  });
  it('the table in a window’s text: exactly one', () => {
    expect(tableInText(FLOAT)).toEqual({ from: FLOAT.indexOf(TAB), to: FLOAT.indexOf(TAB) + TAB.length, env: 'tabular' });
    expect(tableInText('no table')).toBeNull();
    expect(tableInText(`${TAB}${TAB}`)).toBeNull();
  });
});

function linked(): EditorState {
  const s = EditorState.create({ doc: DOC, extensions: [history(), tableLinkExtensions()] });
  return s.update({ effects: addTableLink.of({ id: 1, from: F0, to: F0 + FLOAT.length }) }).state;
}

describe('table links', () => {
  it('follow edits; an insertion at either end is outside; gone with their text', () => {
    let s = linked();
    s = s.update({ changes: [{ from: 0, insert: '%\n' }, { from: F0, insert: 'X' }, { from: F0 + FLOAT.length, insert: 'Y' }] }).state;
    const l = tableLinkOf(s, 1)!;
    expect(s.sliceDoc(l.from, l.to)).toBe(FLOAT);
    expect(tableLinkAt(s, l.from + 5)?.id).toBe(1);
    expect(tableLinkAt(s, 0)).toBeNull();
    s = s.update({ changes: { from: l.from - 1, to: l.to + 1 } }).state;
    expect(tableLinkOf(s, 1)).toBeNull();
    expect(linked().update({ effects: removeTableLink.of(1) }).state.field(tablePending).size).toBe(0);
  });
  it('Apply: the range replaced, the packages in the same Undo step; the link covers the new text', () => {
    let s = linked();
    const text = FLOAT.replace('a & 1', 'a & 10');
    const pkg = { from: DOC.indexOf('\\begin{document}'), to: DOC.indexOf('\\begin{document}'), insert: '\\usepackage{booktabs}\n' };
    const out = tableApplySpec(s, 1, FLOAT, text, [pkg]);
    if (!out.ok) throw new Error(out.reason);
    const tr = s.update(out.spec);
    expect(tr.isUserEvent(TABLE_APPLY_EVENT)).toBe(true);
    s = tr.state;
    expect(s.doc.toString()).toContain('\\usepackage{booktabs}\n\\begin{document}');
    const l = tableLinkOf(s, 1)!;
    expect(s.sliceDoc(l.from, l.to)).toBe(text);
    let back = s;
    undo({ state: back, dispatch: (t) => (back = t.state) });
    expect(back.doc.toString()).toBe(DOC);
  });
  it('Apply refuses text that changed under the window; a lost link is found again by its text, once', () => {
    const s = linked();
    const changed = s.update({ changes: { from: F0 + FLOAT.indexOf('a & 1') + 4, insert: '0' } }).state;
    expect(tableApplySpec(changed, 1, FLOAT, FLOAT)).toEqual({ ok: false, reason: 'changed' });
    const lost = s.update({ effects: removeTableLink.of(1) }).state;
    expect(tableApplySpec(lost, 1, FLOAT, FLOAT.replace('b & 2', 'b & 3')).ok).toBe(true);
    expect(tableApplySpec(lost, 1, TAB, TAB)).toEqual({ ok: false, reason: 'ambiguous' });
    expect(tableApplySpec(lost, 1, 'nowhere', 'x')).toEqual({ ok: false, reason: 'gone' });
  });
  it('a gutter mark on each line of the range; marked pending while the window has edits', () => {
    let s = linked();
    let marks = 0;
    tableMarksOf(s).between(0, s.doc.length, () => {
      marks++;
    });
    expect(marks).toBe(FLOAT.split('\n').length);
    s = s.update({ effects: setTablePending.of({ id: 1, pending: true }) }).state;
    expect(s.field(tablePending).has(1)).toBe(true);
    s = s.update({ effects: setTablePending.of({ id: 1, pending: false }) }).state;
    expect(s.field(tablePending).has(1)).toBe(false);
  });
});
