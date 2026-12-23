/**
 * The table editor in the source (src/assist/table-edit.ts): the Table submenu's commands on the
 * table at the cursor, each one undo step with the packages it needs; Tab and ⇧Tab between cells,
 * a new row past the last; a block pasted into cells; Insert → Table…'s gallery table with its
 * package in the same step.
 */

import { history, undo, undoDepth } from '@codemirror/commands';
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import type { CompletionData } from '../../src/completion.ts';
import { pasteTable, tablePasting } from '../../src/assist/paste-table.ts';
import { documentLanguage, insertGalleryTable, packageLine, packagePlan, runTableCommand, tableCommandSpec, tableHere, tableTab, tblrLibrariesLoaded, type TableCommand } from '../../src/assist/table-edit.ts';
import { editorExtensions } from '../../src/setup.ts';

const NONE: CompletionData = { labels: () => [], citations: () => [], files: () => [], current: () => null };

/** A state with the cursor at `‸` (a second `‸` ends a selection). */
function stateAt(doc: string): EditorState {
  const pos = doc.indexOf('‸');
  const sel = doc.indexOf('‸', pos + 1);
  const text = doc.replaceAll('‸', '');
  return EditorState.create({
    doc: text,
    selection: sel < 0 ? { anchor: pos } : { anchor: pos, head: sel - 1 },
    extensions: [editorExtensions({ wrap: { mode: 'fill', column: 72 }, keymap: 'default', fontSize: 13, completion: NONE }), history(), tablePasting(() => null)],
  });
}

function fakeView(state: EditorState): EditorView {
  const v = {
    state,
    dispatch(...specs: Array<Transaction | TransactionSpec>) {
      const tr = specs[0] instanceof Transaction ? specs[0] : v.state.update(...(specs as TransactionSpec[]));
      v.state = tr.state;
    },
    focus() {},
  };
  return v as unknown as EditorView;
}

/** The document with `‸` at the cursor (and at the selection's other end). */
function shown(state: EditorState): string {
  const { from, to } = state.selection.main;
  const d = state.doc.toString();
  return from === to ? `${d.slice(0, from)}‸${d.slice(from)}` : `${d.slice(0, from)}‸${d.slice(from, to)}‸${d.slice(to)}`;
}

const MAIN = (body: string): string => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

function run(doc: string, cmd: TableCommand, arg?: string): { view: EditorView; said: string[]; ok: boolean } {
  const view = fakeView(stateAt(doc));
  const said: string[] = [];
  const ok = runTableCommand(view, cmd, (t) => said.push(t), arg);
  return { view, said, ok };
}

describe('the table at the cursor', () => {
  it('is the innermost closed table, with the cursor’s cell', () => {
    const h = tableHere(stateAt(MAIN('\\begin{tabular}{ll}\na & b‸x \\\\\n\\end{tabular}')));
    expect(typeof h).toBe('object');
    if (typeof h === 'object') expect([h.cell?.row, h.cell?.col]).toEqual([0, 1]);
    expect(tableHere(stateAt(MAIN('Te‸xt')))).toBe('the cursor is not in a table');
    expect(tableHere(stateAt('\\newcommand{\\t}{\\begin{tabular}{l}a‸\\end{tabular}}'))).toBe('the tabular is inside a definition');
  });
});

describe('the Table submenu', () => {
  const t = MAIN('\\begin{tabular}{lr}\n\\toprule\nName & N \\\\\n\\midrule\nOak & 12 \\\\\nA‸sh & 3 \\\\\n\\bottomrule\n\\end{tabular}');

  it('moves a row, the cursor going with it, one undo step', () => {
    const { view } = run(t, 'move-row-up');
    expect(shown(view.state)).toContain('\\midrule\nA‸sh & 3 \\\\\nOak & 12 \\\\\n\\bottomrule');
    expect(undoDepth(view.state)).toBe(1);
    undo(view);
    expect(view.state.doc.toString()).toBe(t.replace('‸', ''));
  });

  it('inserts and deletes rows and columns where the cursor is', () => {
    expect(shown(run(t, 'insert-row-above').view.state)).toContain('Oak & 12 \\\\\n‸ & \\\\\nAsh & 3');
    expect(shown(run(t, 'insert-row-below').view.state)).toContain('Ash & 3 \\\\\n‸ & \\\\\n\\bottomrule');
    expect(shown(run(t, 'insert-column-right').view.state)).toContain('{llr}\n\\toprule\nName & & N \\\\\n\\midrule\nOak & & 12 \\\\\nAsh & ‸ & 3');
    expect(run(t, 'delete-row').view.state.doc.toString()).not.toContain('Ash');
    expect(run(t, 'delete-column').view.state.doc.toString()).toContain('{r}\n\\toprule\nN \\\\');
  });

  it('sorts by the cursor’s column, the header kept, and says how', () => {
    const { view, said } = run(t.replace('A‸sh & 3', 'Ash & ‸3'), 'sort-ascending');
    expect(view.state.doc.toString()).toContain('\\midrule\nAsh & 3 \\\\\nOak & 12 \\\\');
    expect(said[0]).toBe('Sorted 2 rows by column 2, as numbers, ascending; the header row stays.');
  });

  it('makes an \\hline grid publication quality, booktabs added in the same undo step', () => {
    const grid = MAIN('\\begin{tabular}{|l|r|}\n\\hline\nName & N \\\\\n\\hline\nOak & 12 \\\\\n\\hline\nA‸sh & 3 \\\\\n\\hline\n\\end{tabular}');
    const { view, said } = run(grid, 'publication');
    const out = view.state.doc.toString();
    expect(out).toContain('\\documentclass{article}\n\\usepackage{booktabs}\n');
    expect(out).toContain('\\begin{tabular}{lr}\n\\toprule\nName & N \\\\\n\\midrule\nOak & 12 \\\\\nAsh & 3 \\\\\n\\bottomrule');
    expect(said[0]).toMatch(/^In booktabs’ style: rules, vertical rules\. Added \\usepackage\{booktabs\} to the preamble; Undo takes it away too\.$/);
    expect(undoDepth(view.state)).toBe(1);
    undo(view);
    expect(view.state.doc.toString()).toBe(grid.replace('‸', ''));
  });

  it('merges right, down (with multirow) and splits', () => {
    const m = run(t.replace('A‸sh & 3', '‸Ash & 3'), 'merge-right').view.state.doc.toString();
    expect(m).toContain('\\multicolumn{2}{l}{Ash 3} \\\\');
    const d = run(t.replace('A‸sh', 'Ash').replace('Oak & 12', '‸Oak & 12'), 'merge-down').view.state.doc.toString();
    expect(d).toContain('\\usepackage{multirow}');
    expect(d).toContain('\\multirow{2}{*}{Oak Ash} & 12 \\\\\n & 3 \\\\');
    const split = run(MAIN('\\begin{tabular}{ll}\n\\multicolumn{2}{l}{A‸b} \\\\\n\\end{tabular}'), 'split-cell').view.state.doc.toString();
    expect(split).toContain('Ab & \\\\');
  });

  it('sets a column’s alignment, a paragraph column’s width checked', () => {
    expect(run(t, 'align-center').view.state.doc.toString()).toContain('{cr}');
    expect(run(t, 'align-paragraph', '3cm').view.state.doc.toString()).toContain('{p{3cm}r}');
    expect(run(t, 'align-paragraph', '0.3\\linewidth').view.state.doc.toString()).toContain('{p{0.3\\linewidth}r}');
    const bad = run(t, 'align-paragraph', 'wide');
    expect(bad.ok).toBe(false);
    expect(bad.said[0]).toBe('Paragraph Column: “wide” is not a width TeX takes here (3cm, 4em, 0.3\\linewidth).');
  });

  it('transposes', () => {
    expect(run(t, 'transpose').view.state.doc.toString()).toContain('\\begin{tabular}{lrr}\n\\toprule\nName & Oak & Ash \\\\\n\\midrule\nN & 12 & 3 \\\\\n\\bottomrule');
  });

  it('says why it leaves a table alone', () => {
    const r = run(t.replace('A‸sh & 3', 'Ash & 3').replace('\\toprule', '\\top‸rule'), 'move-row-down');
    expect(r.ok).toBe(false);
    expect(r.said[0]).toBe('Move Row Down: the cursor is not in a cell of the table.');
    expect(run(t, 'move-row-down').said[0]).toBe('Move Row Down: the row is the last.');
    expect(run(MAIN('Te‸xt'), 'transpose').said[0]).toBe('Transpose: the cursor is not in a table.');
  });

  it('every command takes one undo step and gives the text back', () => {
    const cmds: TableCommand[] = ['insert-row-above', 'insert-row-below', 'insert-column-left', 'insert-column-right', 'delete-row', 'delete-column', 'move-row-up', 'move-column-right', 'align-right', 'merge-right', 'sort-ascending', 'transpose'];
    for (const c of cmds) {
      const { view, ok } = run(t.replace('A‸sh & 3', '‸Ash & 3'), c);
      expect(ok, c).toBe(true);
      expect(undoDepth(view.state), c).toBe(1);
      undo(view);
      expect(view.state.doc.toString(), c).toBe(t.replace('‸', ''));
    }
  });
});

describe('Tab between cells', () => {
  const t = MAIN('\\begin{tabular}{ll}\nName & N \\\\\nO‸ak & 12 \\\\\n\\end{tabular}');
  const tab = (doc: string, dir: 1 | -1 = 1): { view: EditorView; took: boolean } => {
    const view = fakeView(stateAt(doc));
    return { view, took: tableTab(view, dir) };
  };

  it('selects the next cell’s text, and the previous one’s with ⇧Tab', () => {
    expect(shown(tab(t).view.state)).toContain('Oak & ‸12‸ \\\\');
    expect(shown(tab(t, -1).view.state)).toContain('Name & ‸N‸ \\\\');
  });

  it('past the last cell adds a row in the table’s manner, the cursor in its first cell', () => {
    const { view } = tab(t.replace('O‸ak & 12', 'Oak & 1‸2'));
    expect(shown(view.state)).toContain('Oak & 12 \\\\\n‸ & \\\\\n\\end{tabular}');
    expect(undoDepth(view.state)).toBe(1);
    // typing there keeps the spacing; Tab goes on to the new row's second cell
    view.dispatch({ changes: { from: view.state.selection.main.head, insert: 'Fir' }, selection: { anchor: view.state.selection.main.head + 3 } });
    tableTab(view, 1);
    expect(shown(view.state)).toContain('Fir & ‸ \\\\\n\\end{tabular}');
  });

  it('in an empty cell with no room, makes the separator’s blanks', () => {
    const { view } = tab(MAIN('\\begin{tabular}{lll}\na & b & c \\\\\n‸x&& \\\\\n\\end{tabular}'));
    expect(shown(view.state)).toContain('x& ‸ & \\\\');
  });

  it('⇧Tab in the first cell stays; Tab outside a cell is the editor’s', () => {
    const first = MAIN('\\begin{tabular}{ll}\nN‸ame & N \\\\\n\\end{tabular}');
    const r = tab(first, -1);
    expect(r.took).toBe(true);
    expect(r.view.state.doc.toString()).toBe(first.replace('‸', ''));
    expect(tab(MAIN('Te‸xt')).took).toBe(false);
    expect(tab(MAIN('\\begin{tabular}{l‸l}\na & b \\\\\n\\end{tabular}')).took).toBe(false);
  });
});

describe('a block pasted into cells', () => {
  it('fills the cells from the cursor’s, growing the table, one undo step', () => {
    const doc = MAIN('\\begin{tabular}{ll}\nName & N \\\\\nOak & ‸12 \\\\\n\\end{tabular}');
    const view = fakeView(stateAt(doc));
    const took = pasteTable(view, { text: '7\tx_1\n8\t50%', html: '' }, null, false);
    expect(took).toBe(true);
    expect(view.state.doc.toString()).toContain('\\begin{tabular}{lll}\nName & N & \\\\\nOak & 7 & x\\_1 \\\\\n& 8 & 50\\% \\\\\n\\end{tabular}');
    expect(undoDepth(view.state)).toBe(1);
  });

  it('outside a table, still a new table', () => {
    const view = fakeView(stateAt(MAIN('‸')));
    expect(pasteTable(view, { text: 'a\tb\n1\t2', html: '' }, null, false)).toBe(true);
    expect(view.state.doc.toString()).toContain('\\begin{table}[htbp]');
  });
});

describe('Insert → Table…', () => {
  it('a booktabs table in a float, caption above, booktabs added in the same undo step', () => {
    const view = fakeView(stateAt(MAIN('‸')));
    const said: string[] = [];
    insertGalleryTable(view, { style: 'booktabs', rows: 2, columns: 2, float: true, caption: 'above' }, (x) => said.push(x));
    const out = view.state.doc.toString();
    expect(out).toContain('\\usepackage{booktabs}');
    expect(out).toContain('\\begin{table}[htbp]\n  \\centering\n  \\caption{}\n  \\label{tab:}\n  \\begin{tabular}{ll}\n    \\toprule\n     &  \\\\\n    \\midrule\n     &  \\\\\n    \\bottomrule\n  \\end{tabular}\n\\end{table}');
    expect(said[0]).toBe('Added \\usepackage{booktabs} to the preamble; Undo takes it away too.');
    expect(undoDepth(view.state)).toBe(1);
    undo(view);
    expect(view.state.doc.toString()).toBe(MAIN(''));
  });

  it('a striped table loads xcolor with its table option', () => {
    const view = fakeView(stateAt(MAIN('‸')));
    insertGalleryTable(view, { style: 'striped', rows: 2, columns: 2, float: false, caption: 'above' }, () => {});
    expect(view.state.doc.toString()).toContain('\\usepackage{booktabs}\n\\usepackage[table]{xcolor}');
  });
});

describe('the document’s language', () => {
  it('is babel’s main language or polyglossia’s', () => {
    expect(documentLanguage('\\usepackage[english,ngerman]{babel}\n\\begin{document}')).toBe('de');
    expect(documentLanguage('\\setmainlanguage{french}\n\\begin{document}')).toBe('fr');
    expect(documentLanguage('\\begin{document}')).toBeUndefined();
  });
});

describe('the commands as transactions', () => {
  it('are refused in a read-only file', () => {
    const s = EditorState.create({ doc: MAIN('\\begin{tabular}{l}\na \\\\\n\\end{tabular}'), extensions: [EditorState.readOnly.of(true)] });
    expect(tableCommandSpec(s, 'insert-row-below')).toEqual({ ok: false, why: 'the file cannot be changed' });
  });
});

describe('the packages an Apply adds (a table window, table stage 7)', () => {
  it('tabularray’s library as \\UseTblrLibrary, known when loaded; amsmath and lscape as packages', () => {
    expect(packageLine('tblr-booktabs')).toBe('\\UseTblrLibrary{booktabs}');
    expect(packageLine('xcolor')).toBe('\\usepackage[table]{xcolor}');
    expect(packageLine('lscape')).toBe('\\usepackage{lscape}');
    expect([...tblrLibrariesLoaded('\\usepackage{tabularray}\n\\UseTblrLibrary{booktabs, siunitx}\n% \\UseTblrLibrary{amsmath}\n\\begin{document}\n\\UseTblrLibrary{diagbox}')]).toEqual(['booktabs', 'siunitx']);
    const main = '\\documentclass{article}\n\\usepackage{tabularray}\n\\begin{document}\nx\n\\end{document}\n';
    const plan = packagePlan(EditorState.create({ doc: main }), ['tblr-booktabs', 'tabularray', 'amsmath']);
    expect(plan.added).toEqual(['amsmath', 'tblr-booktabs']);
    const after = EditorState.create({ doc: main }).update({ changes: plan.changes }).state.doc.toString();
    expect(after).toContain('\\usepackage{tabularray}\n\\usepackage{amsmath}\n\\UseTblrLibrary{booktabs}\n\\begin{document}');
    // a new tabularray and its library: the library after it
    const fresh = '\\documentclass{article}\n\\begin{document}\nx\n\\end{document}\n';
    const both = packagePlan(EditorState.create({ doc: fresh }), ['tblr-booktabs', 'tabularray']);
    expect(EditorState.create({ doc: fresh }).update({ changes: both.changes }).state.doc.toString()).toContain('\\usepackage{tabularray}\n\\UseTblrLibrary{booktabs}\n');
    expect(packagePlan(EditorState.create({ doc: after }), ['tblr-booktabs']).added).toEqual([]);
  });
});
