/**
 * Tables from a spreadsheet (src/assist/table-read.ts, table-write.ts, paste-table.ts): the
 * clipboard's HTML from each spreadsheet and its tab- or comma-separated text read as a grid, the
 * grid written as a booktabs tabular, and the paste put where it belongs, with booktabs loaded, in
 * one undo step, and taken back by Paste as Text.
 */

import { history, undo, undoDepth } from '@codemirror/commands';
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import type { CompletionData } from '../../src/completion.ts';
import { insertFields } from '../../src/insert.ts';
import { columnCount, pasteAsText, pasteRecord, pasteTable, tablePaste, tablePasting, tablePlace, TABLE_EVENT, type TableHost } from '../../src/assist/paste-table.ts';
import { clipboardTable, delimitedGrid, htmlGrid, isCell, splitDelimited, tsvGrid, type TableGrid } from '../../src/assist/table-read.ts';
import { alignmentsOf, escapeLatex, headerRowsOf, isNumber, tableLatex } from '../../src/assist/table-write.ts';
import { editorExtensions } from '../../src/setup.ts';
import * as F from './table-fixtures.ts';

const NONE: CompletionData = { labels: () => [], citations: () => [], files: () => [], current: () => null };

function stateAt(doc: string, mode: 'fill' | 'soft' = 'fill'): EditorState {
  const pos = doc.indexOf('|');
  const sel = doc.indexOf('|', pos + 1);
  const text = doc.replaceAll('|', '');
  return EditorState.create({
    doc: text,
    selection: sel < 0 ? { anchor: pos } : { anchor: pos, head: sel - 1 },
    extensions: [editorExtensions({ wrap: { mode, column: 60 }, keymap: 'default', fontSize: 13, completion: NONE }), history(), tablePasting(() => null)],
  });
}

/** The texts of a grid's cells, row by row ('' for a place a merged cell covers). */
const texts = (g: TableGrid | null): string[][] => (g ? g.rows.map((r) => r.map((s) => (isCell(s) ? s.cell.text : ''))) : []);
const cell = (g: TableGrid, r: number, c: number) => {
  const s = g.rows[r]![c]!;
  if (!isCell(s)) throw new Error(`no cell at ${r}, ${c}`);
  return s.cell;
};

const DOC = '\\documentclass{article}\n\\begin{document}\nSome text.\n|\nMore text.\n\\end{document}\n';

/** The document after pasting `data` at the bar, with what the paste said. */
function paste(doc: string, data: { html?: string; text?: string }, explicit = false) {
  const state = stateAt(doc);
  const grid = clipboardTable(data, explicit ? { explicit } : {});
  if (!grid) throw new Error('no table on the clipboard');
  const p = tablePaste(state, grid, { plain: data.text ?? '' });
  if ('none' in p) throw new Error(`no table here: ${p.none}`);
  return { ...p, state: p.tr.state, text: p.tr.state.doc.toString() };
}

/** The tabular's lines (between its \begin and \end) of a document. */
function tabularLines(text: string): string[] {
  const m = /\\begin\{tabular\}\{[^}]*\}\n([\s\S]*?)\n[ \t]*\\end\{tabular\}/.exec(text);
  if (!m) throw new Error(`no tabular in\n${text}`);
  return m[1]!.split('\n');
}

/** Every row's `&`s (escaped ones aside) at the same columns (rows with a merged cell aside). */
function expectLinedUp(lines: string[]): void {
  const rows = lines.filter((l) => /(?<!\\)&/.test(l) && !l.includes('\\multicolumn'));
  const places = rows.map((l) => [...l.matchAll(/(?<!\\)&/g)].map((m) => m.index));
  for (const p of places) expect(p, rows.join('\n')).toEqual(places[0]);
}

/** A view enough for pasteTable and Paste as Text: a state and dispatch (no DOM in these tests). */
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

// ---------------------------------------------------------------- reading the clipboard

describe('tab-separated text', () => {
  it('is a table with two rows and two columns or more, every row with the same tabs', () => {
    expect(texts(tsvGrid('a\tb\nc\td\n'))).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(texts(tsvGrid('Name\tAge\r\nAnn\t31\r\nBo\t7'))).toEqual([
      ['Name', 'Age'],
      ['Ann', '31'],
      ['Bo', '7'],
    ]);
    // empty cells stay, at the ends of rows too
    expect(texts(tsvGrid('a\t\tc\n\tb\t\n'))).toEqual([
      ['a', '', 'c'],
      ['', 'b', ''],
    ]);
  });

  it('is text when it has no table’s shape', () => {
    expect(tsvGrid('one line\twith a tab')).toBeNull();
    expect(tsvGrid('a\tb\nc\td\te\n')).toBeNull();
    expect(tsvGrid('no tabs\nat all\n')).toBeNull();
    // lines indented with a tab: the first column is empty in every row
    expect(tsvGrid('\tindented\n\tlines\n')).toBeNull();
    expect(tsvGrid('\t\n\t\n')).toBeNull();
  });

  it('is text when it is LaTeX already (a tabular’s rows copied from a source)', () => {
    expect(tsvGrid('a\t& b \\\\\nc\t& d \\\\\n')).toBeNull();
    expect(tsvGrid('\\begin{tabular}{ll}\tx\na\tb\n')).toBeNull();
    expect(tsvGrid('\\toprule\tx\na\tb\n')).toBeNull();
  });

  it('keeps a spreadsheet’s quoted cell with a line break in it as one cell', () => {
    expect(texts(tsvGrid(F.SHEETS_TEXT))[2]).toEqual(['Shelbyville', '980', '50% up on last year']);
    // a quote that is not quoting: the fields as they stand
    expect(texts(tsvGrid('5" screen\tyes\n"odd\tno\n'))).toEqual([
      ['5" screen', 'yes'],
      ['"odd', 'no'],
    ]);
  });

  it('may be one row where a single row is enough (inside a tabular)', () => {
    expect(texts(tsvGrid('a\tb', { minRows: 1 }))).toEqual([['a', 'b']]);
  });
});

describe('comma-separated text (Paste as Table only)', () => {
  it('splits quoted fields with commas, doubled quotes and line breaks in them', () => {
    expect(splitDelimited('a,"b, c","say ""hi"""\n"two\nlines",x,\n', ',')).toEqual([
      ['a', 'b, c', 'say "hi"'],
      ['two\nlines', 'x', ''],
    ]);
    expect(splitDelimited('"open,quote\n', ',')).toBeNull();
  });

  it('is read whichever delimiter splits it best: commas, semicolons, tabs', () => {
    expect(texts(delimitedGrid('name,score\n"Smith, J.",4.5\nLee,3\n'))).toEqual([
      ['name', 'score'],
      ['Smith, J.', '4.5'],
      ['Lee', '3'],
    ]);
    // semicolons where the comma is the decimal mark
    expect(texts(delimitedGrid('x;y\n1,5;2,25\n'))).toEqual([
      ['x', 'y'],
      ['1,5', '2,25'],
    ]);
    expect(delimitedGrid('a\tb\nc\td')!.source).toBe('tsv');
    // short rows are filled
    expect(texts(delimitedGrid('a,b,c\nd\n'))).toEqual([
      ['a', 'b', 'c'],
      ['d', '', ''],
    ]);
  });

  it('is a table only when asked for: an ordinary paste of it is text', () => {
    const csv = 'Town,Population\nAshford,"12,400"\nBexley,9800\n';
    expect(clipboardTable({ text: csv })).toBeNull();
    expect(texts(clipboardTable({ text: csv }, { explicit: true }))).toEqual([
      ['Town', 'Population'],
      ['Ashford', '12,400'],
      ['Bexley', '9800'],
    ]);
  });
});

describe('a spreadsheet’s HTML', () => {
  it('Excel: the text the cells show (not their formulas), bold from the style’s classes, italic', () => {
    const g = htmlGrid(F.EXCEL)!;
    expect(texts(g)).toEqual([
      ['Sample', 'Mass (g)', 'Yield (%)'],
      ['Alpha', '12.5', '81'],
      ['Beta & Gamma', '3.25', '7.5'],
    ]);
    expect([0, 1, 2].map((c) => cell(g, 0, c).bold)).toEqual([true, true, true]);
    expect(cell(g, 1, 0).bold).toBe(false);
    expect(cell(g, 2, 0).italic).toBe(true);
    expect(cell(g, 2, 1).italic).toBe(false);
  });

  it('Excel on Windows: the clipboard header before the markup, and merged cells', () => {
    const g = htmlGrid(F.EXCEL_MERGED)!;
    expect(texts(g)).toEqual([
      ['', 'Trial', ''],
      ['Site', 'First', 'Second'],
      ['North', '1.5', '2.0'],
      ['', '1.75', ''],
      ['South', '0.5', '3.25'],
    ]);
    expect(cell(g, 0, 1).colspan).toBe(2);
    expect(g.rows[0]![2]).toEqual({ covered: { row: 0, col: 1 } });
    expect(cell(g, 2, 0).rowspan).toBe(2);
    expect(g.rows[3]![0]).toEqual({ covered: { row: 2, col: 0 } });
  });

  it('Google Sheets: inline styles, a line break in a cell, entities, empty cells', () => {
    const g = htmlGrid(F.SHEETS)!;
    expect(texts(g)).toEqual([
      ['City', 'Visitors', 'Notes'],
      ['Springfield', '1,250', 'R&D site'],
      ['Shelbyville', '980', '50% up on last year'],
      ['Ogdenville', '75', ''],
    ]);
    expect(cell(g, 0, 2).bold).toBe(true);
    expect(cell(g, 1, 2).italic).toBe(true);
    expect(cell(g, 1, 1).bold).toBe(false);
  });

  it('Numbers: each cell’s paragraph and span, bold as <b>', () => {
    const g = htmlGrid(F.NUMBERS)!;
    expect(texts(g)).toEqual([
      ['Item', 'Price', 'Code'],
      ['Tea', '$4.20', 'T_01'],
      ['Cake', '$12.00', '#C~2'],
    ]);
    expect(cell(g, 0, 0).bold).toBe(true);
    expect(cell(g, 1, 0).bold).toBe(false);
  });

  it('LibreOffice: upper-case tags, <BR> alone in an empty cell, <FONT> around text; and a merged heading', () => {
    const g = htmlGrid(F.LIBREOFFICE)!;
    expect(texts(g)).toEqual([
      ['Run', 'Time (s)', 'Note'],
      ['1', '0.25', ''],
      ['2', '1.5', 'warm-up'],
    ]);
    expect(cell(g, 0, 1).bold).toBe(true);
    expect(cell(g, 2, 2).italic).toBe(true);
    const n = htmlGrid(F.LIBREOFFICE_NEW)!;
    expect(texts(n)[0]).toEqual(['Totals', '', '']);
    expect(cell(n, 0, 0).colspan).toBe(3);
  });

  it('a web page’s table: <th> cells are the header', () => {
    const g = htmlGrid(F.WEB_TABLE)!;
    expect(cell(g, 0, 0).header).toBe(true);
    expect(cell(g, 1, 0).header).toBe(false);
  });

  it('is text when the copy holds more than the table, a table inside a cell, or a code view', () => {
    expect(htmlGrid(F.WEB_PAGE)).toBeNull();
    expect(clipboardTable({ html: F.WEB_PAGE, text: F.WEB_PAGE_TEXT })).toBeNull();
    expect(htmlGrid('<table><tr><td><table><tr><td>a</td></tr></table></td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>')).toBeNull();
    // the code view’s plain text has no tabs: its HTML is not looked at
    expect(clipboardTable({ html: F.CODE_VIEW, text: F.CODE_VIEW_TEXT })).toBeNull();
    // one cell is not a table
    expect(clipboardTable({ html: '<table><tr><td>alone</td></tr></table>', text: 'alone' })).toBeNull();
  });

  it('copes with what browsers and editors leave out: closing tags, quotes, the table itself', () => {
    expect(texts(htmlGrid('<table><tr><td><b>a<td>b<tr><td>c<td>d</table>'))).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    // the bold of an unclosed cell does not reach the next one
    expect(cell(htmlGrid('<table><tr><td><b>a<td>b<tr><td>c<td>d</table>')!, 0, 1).bold).toBe(false);
    expect(texts(htmlGrid('<tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr>'))).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    // a hidden cell (display:none) is not shown, so not pasted
    expect(texts(htmlGrid('<table><tr><td>a</td><td style="display:none">x</td><td>b</td></tr><tr><td>c</td><td style="display: none">y</td><td>d</td></tr></table>'))).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('comes before the plain text beside it, which is the table again', () => {
    for (const s of F.SOURCES.filter((x) => x.html)) expect(clipboardTable({ html: s.html, text: s.text })!.source, s.name).toBe('html');
  });
});

// ---------------------------------------------------------------- writing LaTeX

describe('the LaTeX of a table', () => {
  it('escapes every special character of the cells', () => {
    expect(escapeLatex('& % $ # _ { } ~ ^ \\')).toBe('\\& \\% \\$ \\# \\_ \\{ \\} \\textasciitilde{} \\textasciicircum{} \\textbackslash{}');
    expect(escapeLatex('a<b>c|d')).toBe('a\\textless{}b\\textgreater{}c\\textbar{}d');
    expect(escapeLatex('=SUM(A1:A3)')).toBe('=SUM(A1:A3)');
    expect(escapeLatex('café – 5 °C')).toBe('café – 5 °C');
  });

  it('knows a number as a spreadsheet shows one', () => {
    for (const n of ['3', '-2.75', '+4', '1,250', '1.250.000', '12.5%', '$4.20', '€ 3,50', '(120)', '6.02e23', '−1', '0']) expect(isNumber(n), n).toBe(true);
    for (const t of ['', 'n/a', '2024-01-05', '12:30', 'A1', '1.2.3', '$', '%', 'ten']) expect(isNumber(t), t).toBe(false);
  });

  it('aligns columns of numbers right and the rest left', () => {
    const g = tsvGrid('Name\tScore\tNote\nAnn\t4.5\tgood\nBo\t\t7\n')!;
    expect(alignmentsOf(g, 1)).toEqual(['l', 'r', 'l']);
    expect(alignmentsOf(tsvGrid('Name\tScore\nAnn\t\nBo\t7\n')!, 1)).toEqual(['l', 'r']);
    expect(alignmentsOf(tsvGrid('Name\tScore\nAnn\t4.5\nBo\tn/a\n')!, 1)).toEqual(['l', 'l']);
  });

  it('finds the header: bold cells or <th> over rows that are not, or text over numbers', () => {
    expect(headerRowsOf(htmlGrid(F.EXCEL)!)).toBe(1);
    expect(headerRowsOf(htmlGrid(F.WEB_TABLE)!)).toBe(1);
    expect(headerRowsOf(htmlGrid(F.EXCEL_MERGED)!)).toBe(2);
    expect(headerRowsOf(tsvGrid('Name\tScore\nAnn\t4.5\nBo\t3\n')!)).toBe(1);
    // text over text, numbers in the first row, a table all bold: no header to tell
    expect(headerRowsOf(tsvGrid('Ann\tgood\nBo\tfair\n')!)).toBe(0);
    expect(headerRowsOf(tsvGrid('1\t2\n3\t4\n')!)).toBe(0);
    expect(headerRowsOf(htmlGrid('<table><tr><td><b>a</b></td><td><b>b</b></td></tr><tr><td><b>c</b></td><td><b>d</b></td></tr></table>')!)).toBe(0);
  });

  it('is a booktabs tabular, its & lined up, \\midrule after the header', () => {
    const l = tableLatex(htmlGrid(F.EXCEL)!, { unit: '  ', rules: true });
    expect(l.spec).toBe('lrr');
    expect(l.body).toEqual([
      '\\toprule',
      '\\textbf{Sample}      & \\textbf{Mass (g)} & \\textbf{Yield (\\%)} \\\\',
      '\\midrule',
      'Alpha                & 12.5              & 81                  \\\\',
      '\\emph{Beta \\& Gamma} & 3.25              & 7.5                 \\\\',
      '\\bottomrule',
    ]);
    expect(l.packages).toEqual(['booktabs']);
  });

  it('has no header rule when there is no header, and no \\textbf when every cell is bold', () => {
    const l = tableLatex(htmlGrid('<table><tr><td><b>a</b></td><td><b>b</b></td></tr><tr><td><b>c</b></td><td><b>d</b></td></tr></table>')!, { unit: '  ', rules: true });
    expect(l.body).toEqual(['\\toprule', 'a & b \\\\', 'c & d \\\\', '\\bottomrule']);
  });

  it('merges cells with \\multicolumn and \\multirow (multirow’s package), \\cmidrule under a spanning heading', () => {
    const l = tableLatex(htmlGrid(F.EXCEL_MERGED)!, { unit: '  ', rules: true });
    expect(l.body).toEqual([
      '\\toprule',
      '                       & \\multicolumn{2}{c}{\\textbf{Trial}} \\\\',
      '\\cmidrule(lr){2-3}',
      '\\textbf{Site}          & \\textbf{First} & \\textbf{Second}   \\\\',
      '\\midrule',
      '\\multirow{2}{*}{North} & 1.5            & 2.0               \\\\',
      '                       & 1.75           &                   \\\\',
      'South                  & 0.5            & 3.25              \\\\',
      '\\bottomrule',
    ]);
    expect(l.packages).toEqual(['booktabs', 'multirow']);
  });

  it('keeps a place covered by a cell merged across and down as wide as that cell', () => {
    const g = htmlGrid('<table><tr><td colspan="2" rowspan="2">big</td><td>x</td></tr><tr><td>y</td></tr><tr><td>a</td><td>b</td><td>c</td></tr></table>')!;
    const l = tableLatex(g, { unit: '  ', rules: false });
    expect(l.body.map((s) => s.replace(/ +/g, ' '))).toEqual(['\\multicolumn{2}{c}{\\multirow{2}{*}{big}} & x \\\\', '\\multicolumn{2}{c}{} & y \\\\', 'a & b & c \\\\']);
  });

  it('guards a first cell starting with [ or *, which the row end or rule before it would take', () => {
    const l = tableLatex(tsvGrid('[1]\ta\n*2\tb\n(3)\tc')!, { unit: '  ', rules: true });
    expect(l.body.map((s) => s.trim().replace(/ +/g, ' '))).toEqual(expect.arrayContaining(['{}[1] & a \\\\', '{}*2 & b \\\\', '(3) & c \\\\']));
  });
});

// ---------------------------------------------------------------- the paste in a document

describe('a table pasted in the body', () => {
  it('is a table float on lines of its own, booktabs added to the preamble, the cursor in the caption', () => {
    const r = paste(DOC, { html: F.EXCEL, text: F.EXCEL_TEXT });
    expect(r.text).toBe(
      [
        '\\documentclass{article}',
        '\\usepackage{booktabs}',
        '\\begin{document}',
        'Some text.',
        '\\begin{table}[htbp]',
        '  \\centering',
        '  \\begin{tabular}{lrr}',
        '    \\toprule',
        '    \\textbf{Sample}      & \\textbf{Mass (g)} & \\textbf{Yield (\\%)} \\\\',
        '    \\midrule',
        '    Alpha                & 12.5              & 81                  \\\\',
        '    \\emph{Beta \\& Gamma} & 3.25              & 7.5                 \\\\',
        '    \\bottomrule',
        '  \\end{tabular}',
        '  \\caption{}',
        '  \\label{tab:}',
        '\\end{table}',
        'More text.',
        '\\end{document}',
        '',
      ].join('\n'),
    );
    expect(r.added).toEqual(['booktabs']);
    expect(r.missing).toEqual([]);
    const head = r.state.selection.main.head;
    expect(r.text.slice(head - '\\caption{'.length, head + 1)).toBe('\\caption{}');
    // the caption, the label and the table's end are the fields Tab goes through
    const f = r.state.field(insertFields)!;
    expect(f.stops.map((s) => r.text.slice(s[0]![0] - 11, s[0]![0]))).toEqual(['  \\caption{', '\\label{tab:', '\\end{table}']);
    expect(r.tr.isUserEvent(TABLE_EVENT)).toBe(true);
  });

  it('typed from each source is a table lined up, with the packages it needs', () => {
    for (const s of F.SOURCES) {
      const r = paste(DOC, s);
      expectLinedUp(tabularLines(r.text));
      expect(r.text, s.name).toContain('\\usepackage{booktabs}');
      expect(r.text.includes('\\usepackage{multirow}'), s.name).toBe(r.text.includes('\\multirow'));
      expect(r.text, s.name).toMatch(/\\toprule[\s\S]*\\bottomrule/);
    }
  });

  it('does not add booktabs where it is loaded already, nor where the main file is another file', () => {
    const loaded = paste(DOC.replace('\\begin{document}', '\\usepackage{amsmath,booktabs}\n\\begin{document}'), { text: 'a\tb\n1\t2\n' });
    expect(loaded.added).toEqual([]);
    expect(loaded.text.match(/booktabs/g)).toHaveLength(1);
    const chapter = paste('\\section{Results}\n|\n', { text: 'a\tb\n1\t2\n' });
    expect(chapter.added).toEqual([]);
    expect(chapter.missing).toEqual(['booktabs']);
    expect(chapter.text.startsWith('\\section{Results}\n\\begin{table}[htbp]\n')).toBe(true);
  });

  it('is one undo step, the \\usepackage line with it', () => {
    const state = stateAt(DOC);
    const r = paste(DOC, { html: F.LIBREOFFICE, text: F.LIBREOFFICE_TEXT });
    const view = fakeView(r.state);
    expect(undoDepth(view.state)).toBe(1);
    undo(view);
    expect(view.state.doc.toString()).toBe(state.doc.toString());
  });

  it('breaks a line of prose between words, at its indentation; never inside a word', () => {
    const between = paste('\\begin{document}\n  First words | last words.\n\\end{document}\n', { text: 'a\tb\n1\t2\n' }).text;
    expect(between).toContain('  First words\n  \\begin{table}[htbp]\n    \\centering\n');
    expect(between).toContain('  \\end{table}\n  last words.\n');
    const word = paste('\\begin{document}\nA wo|rd here.\n\\end{document}\n', { text: 'a\tb\n1\t2\n' }).text;
    expect(word).toContain('A word here.\n\\begin{table}');
  });

  it('replaces the selection', () => {
    const r = paste('\\begin{document}\nKeep |this goes| keep.\n\\end{document}\n', { text: 'a\tb\n1\t2\n' });
    expect(r.text).not.toContain('this goes');
    expect(r.text).toContain('Keep\n\\begin{table}');
    expect(r.text).toContain('\\end{table}\nkeep.');
  });

  it('inside a float or a box is the tabular alone', () => {
    const r = paste('\\begin{table}\n  \\centering\n  |\n  \\caption{Old.}\n\\end{table}\n', { text: 'x\ty\n1\t2\n' });
    expect(r.place).toEqual({ kind: 'tabular', inside: 'table' });
    expect(r.text).toBe(
      '\\begin{table}\n  \\centering\n  \\begin{tabular}{rr}\n    \\toprule\n    x & y \\\\\n    \\midrule\n    1 & 2 \\\\\n    \\bottomrule\n  \\end{tabular}\n  \\caption{Old.}\n\\end{table}\n',
    );
    expect(paste('\\begin{minipage}{5cm}\n|\n\\end{minipage}\n', { text: 'x\ty\n1\t2\n' }).place.kind).toBe('tabular');
  });
});

describe('a table pasted inside a tabular', () => {
  const TAB = '\\begin{tabular}{lr}\n  \\toprule\n  Name & Score \\\\\n  \\midrule\n  Ann & 4 \\\\\n|\n  \\bottomrule\n\\end{tabular}\n';

  it('is only its rows, at the rows’ indentation, without rules', () => {
    const r = paste(TAB, { text: 'Bo\t3\nCy\t5\n' });
    expect(r.place).toEqual({ kind: 'rows', env: 'tabular', columns: 2 });
    expect(r.text).toBe('\\begin{tabular}{lr}\n  \\toprule\n  Name & Score \\\\\n  \\midrule\n  Ann & 4 \\\\\n  Bo & 3 \\\\\n  Cy & 5 \\\\\n  \\bottomrule\n\\end{tabular}\n');
    expect(r.needs).toEqual([]);
  });

  it('never splits a row: after the line the cursor is in', () => {
    const r = paste('\\begin{tabular}{ll}\n  a & b| \\\\\n\\end{tabular}\n', { text: 'c\td\ne\tf\n' });
    expect(r.text).toBe('\\begin{tabular}{ll}\n  a & b \\\\\n  c & d \\\\\n  e & f \\\\\n\\end{tabular}\n');
  });

  it('takes one row, and says so when the columns differ', () => {
    const state = stateAt(TAB);
    const view = fakeView(state);
    expect(pasteTable(view, { text: 'Di\t2' }, null, false)).toBe(true);
    expect(view.state.doc.toString()).toContain('  Ann & 4 \\\\\n  Di & 2 \\\\\n');
    const notices: string[] = [];
    const host: TableHost = { auto: () => true, file: () => 'a.tex', main: () => 'a.tex', notify: (n) => notices.push(`${n.text} ${n.detail ?? ''}`) };
    expect(pasteTable(fakeView(stateAt(TAB)), { text: 'a\tb\tc\n1\t2\t3' }, host, false)).toBe(true);
    expect(notices[0]).toContain('Pasted as 2 table rows');
    expect(notices[0]).toContain('The tabular has 2 columns; the pasted rows have 3.');
  });

  it('reads the columns of each kind of tabular', () => {
    expect(columnCount('lr|c')).toBe(3);
    expect(columnCount('@{}l p{3cm} >{\\bfseries}c<{x} !{\\vrule} r@{}')).toBe(4);
    expect(columnCount('*{3}{c}l')).toBe(4);
    expect(columnCount('*{2}{l*{2}{r}}')).toBe(6);
    expect(columnCount('X[2]S[table-format=1.2]w{l}{1cm}')).toBe(3);
    expect(columnCount('colspec={lr}')).toBeNull();
    expect(columnCount('hlines, colspec={lr}')).toBeNull();
    expect(columnCount('l{')).toBeNull();
    const state = stateAt('\\begin{tabularx}{\\linewidth}{lXr}\n|\n\\end{tabularx}\n');
    expect(tablePlace(state, state.selection.main.head)).toEqual({ kind: 'rows', env: 'tabularx', columns: 3 });
    const long = stateAt('\\begin{longtable}[c]{*{4}{l}}\n|\n\\end{longtable}\n');
    expect(tablePlace(long, long.selection.main.head)).toEqual({ kind: 'rows', env: 'longtable', columns: 4 });
  });
});

describe('where a table is not made: the ordinary paste', () => {
  it('in mathematics, verbatim text, a comment, the preamble, an argument or a picture', () => {
    const places: Array<[string, string]> = [
      ['\\begin{document}\n\\[ x = | \\]\n\\end{document}\n', 'mathematics'],
      ['\\begin{document}\n\\begin{align}\n  a &= | \\\\\n\\end{align}\n\\end{document}\n', 'mathematics'],
      ['\\begin{document}\nText $a | b$.\n\\end{document}\n', 'mathematics'],
      ['\\begin{document}\n\\begin{verbatim}\n|\n\\end{verbatim}\n\\end{document}\n', 'verbatim'],
      ['\\begin{document}\n\\begin{lstlisting}\n|\n\\end{lstlisting}\n\\end{document}\n', 'verbatim'],
      ['\\begin{document}\n% a note |\n\\end{document}\n', 'comment'],
      ['\\documentclass{article}\n|\n\\begin{document}\n\\end{document}\n', 'preamble'],
      ['\\begin{document}\n\\footnote{see |}\n\\end{document}\n', 'argument'],
      ['\\begin{document}\n\\begin{tikzpicture}\n|\n\\end{tikzpicture}\n\\end{document}\n', 'tikzpicture'],
    ];
    for (const [doc, why] of places) {
      const state = stateAt(doc);
      const place = tablePlace(state, state.selection.main.head);
      expect(place.kind, doc).toBe('none');
      expect(place.kind === 'none' && place.reason, doc).toContain(why);
      const view = fakeView(state);
      let reason = '';
      expect(pasteTable(view, { text: 'a\tb\nc\td\n' }, null, true, (w) => (reason = w)), doc).toBe(false);
      expect(reason).toContain(why);
      expect(view.state.doc.toString()).toBe(state.doc.toString());
    }
  });

  it('when the clipboard holds no table', () => {
    const view = fakeView(stateAt(DOC));
    let reason = '';
    expect(pasteTable(view, { text: 'just words, with a comma' }, null, false, (w) => (reason = w))).toBe(false);
    expect(reason).toBe('the clipboard holds no table');
  });
});

describe('Paste as Table', () => {
  it('takes comma-separated text and a single column', () => {
    const r = paste(DOC, { text: 'Item,Cost\n"Pens, blue",2.50\nInk,9\n' }, true);
    expect(tabularLines(r.text)).toEqual(['    \\toprule', '    Item       & Cost \\\\', '    \\midrule', '    Pens, blue & 2.50 \\\\', '    Ink        & 9    \\\\', '    \\bottomrule']);
    const one = paste(DOC, { text: 'alpha\nbeta\n' }, true);
    expect(one.text).toContain('\\begin{tabular}{l}');
  });
});

describe('Paste as Text', () => {
  const host = (notices: string[]): TableHost => ({ auto: () => true, file: () => 'main.tex', main: () => 'main.tex', notify: (n) => notices.push(n.text) });

  // (soft wrap: the ordinary paste puts the lines as they are; hard wrap would fill them, as it fills any paste)
  it('straight after the paste puts the clipboard’s text in its place, the \\usepackage line gone too', () => {
    const state = stateAt(DOC, 'soft');
    const view = fakeView(state);
    const notices: string[] = [];
    expect(pasteTable(view, { html: F.EXCEL, text: F.EXCEL_TEXT }, host(notices), false)).toBe(true);
    expect(notices).toEqual(['Pasted as a table (booktabs)']);
    expect(view.state.doc.toString()).toContain('\\usepackage{booktabs}');
    expect(pasteAsText(view, view.state.field(pasteRecord)!.id, host(notices))).toBe(true);
    expect(view.state.doc.toString()).toBe(DOC.replace('|', '').replace('Some text.\n\n', `Some text.\n${F.EXCEL_TEXT.replace(/\r\n/g, '\n')}\n`));
    expect(view.state.doc.toString()).not.toContain('booktabs');
  });

  it('after other edits replaces the table alone, unless it has been changed', () => {
    const view = fakeView(stateAt(DOC, 'soft'));
    pasteTable(view, { text: 'a\tb\n1\t2\n' }, host([]), false);
    const id = view.state.field(pasteRecord)!.id;
    view.dispatch({ changes: { from: view.state.doc.toString().indexOf('More'), insert: 'Even ' } });
    expect(pasteAsText(view, id, host([]))).toBe(true);
    expect(view.state.doc.toString()).toContain('Some text.\na\tb\n1\t2\n\nEven More text.');
    expect(view.state.doc.toString()).toContain('\\usepackage{booktabs}');

    const changed = fakeView(stateAt(DOC, 'soft'));
    pasteTable(changed, { text: 'a\tb\n1\t2\n' }, host([]), false);
    const id2 = changed.state.field(pasteRecord)!.id;
    changed.dispatch({ changes: { from: changed.state.doc.toString().indexOf('\\caption{}') + 9, insert: 'Results.' } });
    const notices: string[] = [];
    expect(pasteAsText(changed, id2, host(notices))).toBe(false);
    expect(notices[0]).toContain('has been changed');
  });
});
