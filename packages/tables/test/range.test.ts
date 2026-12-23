// Stage 4's range model (docs/25 §3.11–3.12, §4 row 1) on hand-made tables, with exact outputs:
// ranges, copy and the clipboard, paste, fill and series, sort by several keys, find and replace,
// several rows or columns at once, block moves, clearing. Aligned and unaligned tables, `\hline`
// and booktabs, spans, a longtable with heads, comments between rows.
import { describe, expect, it } from 'vitest';
import {
  applyReplacements, cellText, cellWriteProblem, clearRange, continueSeries, copyBlock, expandRange, expandReplacement, fillDown, fillRight, fillSeries, findInTable, gridOfText, pasteBlock, print, queryError, rangeCells, rangeBetween, rangeRefusal, rangeTexts, readClipboard, readTexforgeHtml, replaceInTable, slotText, sortByKeys, sortRows, Steps, setCells,
} from '../src/index.ts';
import type { EditResult, Grid } from '../src/index.ts';

const grid = (t: string): Grid => gridOfText(t);
const apply = (text: string, r: EditResult): string => {
  if (!r.ok) throw new Error(r.why);
  const out = applyReplacements(text, r.replacements);
  expect(print(grid(out).table)).toBe(out);
  return out;
};
const why = (r: EditResult): string => (r.ok ? 'ok' : r.why);

const bt = '\\begin{tabular}{*{3}{c}}\n  \\toprule\n  Name & Low & High \\\\\n  \\midrule\n  Ash  & 2   & 14   \\\\ % ash\n  Fir  & 1   & 9    \\\\ % fir\n  Elm  & 10  & 9    \\\\\n  \\bottomrule\n\\end{tabular}';
const hl = '\\begin{tabular}{|l|c|r|}\n\\hline\nName & Kind & Size \\\\\n\\hline\nOak & tree & 12 \\\\\n\\hline\nAsh & tree & 3 \\\\\n\\hline\nFern & plant & 1.5 \\\\\n\\hline\n\\end{tabular}';
const sp = '\\begin{tabular}{llll}\nA & B & C & D \\\\\n\\multicolumn{2}{c}{ab} & c & d \\\\\n\\multirow{2}{*}{M} & x & y & z \\\\\n & u & v & w \\\\\nk & l & m & n \\\\\n\\end{tabular}';
const lt = '\\begin{longtable}{lr}\n\\caption{Trees}\\\\\n\\toprule\nName & Height \\\\\n\\midrule\n\\endfirsthead\n\\toprule\nName & Height \\\\\n\\midrule\n\\endhead\n\\bottomrule\n\\endfoot\nOak & 12 \\\\\nAsh & 3 \\\\\nFir & 9 \\\\\n\\end{longtable}';
const cm = '\\begin{tabular}{ll}\n% the header\nA & B \\\\\n% first group\na & 1 \\\\ % one\nb & 2 \\\\\n\n% second\nc & 3 \\\\\n\\end{tabular}';

describe('ranges', () => {
  it('lists the cells meeting a range once each, spans included', () => {
    const g = grid(sp);
    expect(rangeCells(g, rangeBetween(1, 1, 2, 1)).map((c) => sp.slice(c.text.from, c.text.to))).toEqual(['ab', 'x']);
    expect(rangeCells(g, rangeBetween(3, 0, 3, 3)).map((c) => sp.slice(c.text.from, c.text.to))).toEqual(['M', 'u', 'v', 'w']);
    expect(rangeCells(g, rangeBetween(9, 9))).toEqual([]);
  });
  it('expands a range to whole spans, as spreadsheets select', () => {
    const g = grid(sp);
    expect(expandRange(g, rangeBetween(0, 1, 2, 1))).toEqual({ top: 0, left: 0, bottom: 3, right: 1 });
    expect(expandRange(g, rangeBetween(4, 2, 4, 3))).toEqual({ top: 4, left: 2, bottom: 4, right: 3 });
    expect(expandRange(g, rangeBetween(3, 1, 3, 1))).toEqual({ top: 3, left: 1, bottom: 3, right: 1 });
  });
  it('gives each slot’s text, and says when a range cannot be written', () => {
    const g = grid(sp);
    expect(rangeTexts(g, rangeBetween(1, 0, 3, 1))).toEqual([['ab', ''], ['M', 'x'], ['', 'u']]);
    expect(slotText(g, 1, 1)).toBeNull();
    expect(slotText(g, 3, 0)).toBeNull();
    expect(slotText(grid('\\begin{tabular}{lll}\na & b \\\\\n\\end{tabular}'), 0, 2)).toBe('');
    expect(rangeRefusal(g, rangeBetween(0, 0, 4, 3))).toBeNull();
    expect(rangeRefusal(g, rangeBetween(0, 0, 5, 3))).toBe('the range reaches outside the table');
    expect(rangeRefusal(grid('\\begin{tabular}{ll}\na & b \\\\\n\\input{rows}\n\\end{tabular}'), rangeBetween(0, 0, 1, 1))).toBe('row 2 is shown, not editable: rows read from a file by \\input');
    expect(rangeRefusal(grid('\\begin{tabular}{\\threecols}\na & b & c \\\\\n\\end{tabular}'), rangeBetween(0, 0))).toBe('the column spec cannot be counted');
  });
  it('knows what a cell can hold', () => {
    const g = grid(hl);
    const p = grid('\\begin{tabular}{>{\\raggedright}p{2cm}l}\na \\\\ b & c \\tabularnewline\n\\end{tabular}');
    expect(cellWriteProblem(g, 0, 'a & b')).toBe('a bare & would begin another cell');
    expect(cellWriteProblem(g, 0, '$a & b$')).toBe('a bare & would begin another cell');
    expect(cellWriteProblem(g, 0, 'a \\\\ b')).toBe('a \\\\ would end the row');
    expect(cellWriteProblem(p, 0, 'a \\\\ b')).toBeNull();
    expect(cellWriteProblem(p, 1, 'a \\\\ b')).toBe('a \\\\ would end the row');
    expect(cellWriteProblem(g, 0, 'x \\tabularnewline')).toBe('a \\tabularnewline would end the row');
    expect(cellWriteProblem(g, 0, '{a')).toBe('a { is not closed');
    expect(cellWriteProblem(g, 0, 'a}')).toBe('a } closes a group the cell did not open');
    expect(cellWriteProblem(g, 0, '50% of it')).toBe('a % comment would hide the rest of the row');
    expect(cellWriteProblem(g, 0, '50% of it\n more')).toBeNull();
    expect(cellWriteProblem(g, 0, '50\\% of {a & b} \\makecell{x\\\\y}')).toBeNull();
    expect(cellWriteProblem(g, 0, '\\begin{tabular}{cc} a & b \\\\ \\end{tabular}')).toBeNull();
    expect(cellWriteProblem(g, 0, '\\end{tabular}')).toBe('an \\end{tabular} closes what the cell did not open');
    expect(cellWriteProblem(g, 0, '\\begin{center} x')).toBe('an \\begin{center} is not closed');
    expect(cellWriteProblem(g, 0, '\\verb|&| and \\verb+\\\\+')).toBeNull();
    expect(cellWriteProblem(g, 0, '\\verb|x')).toBe('a \\verb is not closed');
    expect(cellWriteProblem(g, 0, ' \\multicolumn{2}{c}{x}')).toBe('a \\multicolumn or \\multirow at a cell’s start would merge cells (merge them instead)');
    expect(cellWriteProblem(g, 0, 'x\\')).toBe('a lone \\ at the end');
  });
  it('composes steps into replacements of the first text', () => {
    const g = grid(hl);
    const steps = new Steps(g);
    expect(steps.step(setCells(g, [{ row: 1, col: 0, text: 'Elm' }]))).toBeNull();
    expect(steps.step(setCells(steps.grid, [{ row: 3, col: 2, text: '2.5' }, { row: 1, col: 1, text: 'shrub' }]))).toBeNull();
    const reps = steps.replacements();
    expect(reps).toEqual([
      { from: 61, to: 64, insert: 'Elm' },
      { from: 67, to: 71, insert: 'shrub' },
      { from: 127, to: 128, insert: '2' },
    ]);
    expect(applyReplacements(hl, reps)).toBe(steps.text);
    expect(steps.step({ ok: false, why: 'no' })).toBe('no');
  });
});

describe('copy and the clipboard', () => {
  it('copies cells as source, TSV and HTML', () => {
    const c = copyBlock(grid(bt), rangeBetween(0, 0, 1, 2));
    expect(c.source).toEqual([['Name', 'Low', 'High'], ['Ash', '2', '14']]);
    expect(c.spans).toEqual([]);
    expect(c.tsv).toBe('Name\tLow\tHigh\nAsh\t2\t14\n');
    expect(c.html).toBe('<meta charset="utf-8"><table data-texforge-cells="1"><tr><td data-latex="Name">Name</td><td data-latex="Low">Low</td><td data-latex="High">High</td></tr><tr><td data-latex="Ash">Ash</td><td data-latex="2">2</td><td data-latex="14">14</td></tr></table>');
  });
  it('copies spans as colspan and rowspan, bold and italic as tags, the source exactly', () => {
    const s = copyBlock(grid(sp), rangeBetween(0, 0, 3, 2));
    expect(s.source).toEqual([['A', 'B', 'C'], ['ab', '', 'c'], ['M', 'x', 'y'], ['', 'u', 'v']]);
    expect(s.spans).toEqual([{ row: 1, col: 0, rows: 1, cols: 2 }, { row: 2, col: 0, rows: 2, cols: 1 }]);
    expect(s.html).toContain('<tr><td colspan="2" data-latex="ab">ab</td><td data-latex="c">c</td></tr><tr><td rowspan="2" data-latex="M">M</td>');
    const e = copyBlock(grid('\\begin{tabular}{ll}\n\\textbf{N} & \\emph{x} \\\\\n{\\bfseries\\itshape y} & a<b "q" $x^2$ \\\\\n\\end{tabular}'), rangeBetween(0, 0, 1, 1));
    expect(e.tsv).toBe('N\tx\ny\t"a<b ""q"" $x^2$"\n');
    expect(e.html).toBe('<meta charset="utf-8"><table data-texforge-cells="1"><tr><td data-latex="\\textbf{N}"><b>N</b></td><td data-latex="\\emph{x}"><i>x</i></td></tr><tr><td data-latex="{\\bfseries\\itshape y}"><b><i>y</i></b></td><td data-latex="a&lt;b &quot;q&quot; $x^2$">a&lt;b "q" $x^2$</td></tr></table>');
    // a span reaching in from outside the range: its slots are empty, no span
    const cut = copyBlock(grid(sp), rangeBetween(3, 0, 4, 1));
    expect(cut.source).toEqual([['', 'u'], ['k', 'l']]);
    expect(cut.spans).toEqual([]);
  });
  it('reads its own HTML back exactly, other HTML and text escaped', () => {
    const s = copyBlock(grid(sp), rangeBetween(0, 0, 4, 3));
    expect(readClipboard({ html: s.html, text: s.tsv })).toEqual({ ok: true, block: { cells: s.source, spans: s.spans }, from: 'texforge', notices: [] });
    // as a browser may hand it back: wrapped, attributes reordered and quoted otherwise, newlines as entities
    const wrapped = `<html><body><!--StartFragment--><table data-texforge-cells='1' style="x"><tbody><tr><td data-latex='a&#10;b' rowspan=1>a b</td><td colspan="1" data-latex="&quot;q&quot; &amp; \\\\">q</td></tr></tbody></table><!--EndFragment--></body></html>`;
    expect(readTexforgeHtml(wrapped)).toEqual({ ok: true, block: { cells: [['a\nb', '"q" & \\\\']], spans: [] } });
    expect(readTexforgeHtml('<table><tr><td>x</td></tr></table>')).toBeNull();
    expect(readTexforgeHtml('<table data-texforge-cells="1"><tr><td>x</td></tr></table>')).toBeNull();
    const excel =
      '<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta charset=utf-8><style><!--.xl65{font-weight:700;}.xl66{font-style:italic;}--></style></head><body><table border=0 cellpadding=0 cellspacing=0 width=200><tr height=20><td class=xl65 height=20 width=100>Name</td><td class=xl65 width=100>Share %</td></tr><tr><td>A&amp;B_1</td><td align=right>12.5</td></tr><tr><td class=xl66>$5 ~ x^2</td><td style="text-align:right">-3</td></tr></table></body></html>';
    expect(readClipboard({ html: excel, text: 'Name\tShare %\nA&B_1\t12.5\n$5 ~ x^2\t-3\n' })).toEqual({
      ok: true,
      block: { cells: [['\\textbf{Name}', '\\textbf{Share \\%}'], ['A\\&B\\_1', '12.5'], ['\\emph{\\$5 \\textasciitilde{} x\\textasciicircum{}2}', '-3']], spans: [] },
      from: 'html',
      notices: [],
    });
    const merged = '<table><tr><td colspan=2><b>Head</b></td></tr><tr><td>1</td><td>2</td></tr></table>';
    expect(readClipboard({ html: merged })).toEqual({ ok: true, block: { cells: [['\\textbf{Head}', ''], ['1', '2']], spans: [{ row: 0, col: 0, rows: 1, cols: 2 }] }, from: 'html', notices: [] });
    // a page copied from a browser: its text has no tabs, so the text is pasted
    expect(readClipboard({ html: merged, text: 'Head 1 2' })).toEqual({ ok: true, block: { cells: [['Head 1 2']], spans: [] }, from: 'text', notices: [] });
    expect(readClipboard({ text: 'a\tb\r\n50%\t\\x\r\n' })).toEqual({ ok: true, block: { cells: [['a', 'b'], ['50\\%', '\\textbackslash{}x']], spans: [] }, from: 'text', notices: [] });
    expect(readClipboard({ text: 'x;y\n1,5;2\n' })).toEqual({ ok: true, block: { cells: [['x', 'y'], ['1,5', '2']], spans: [] }, from: 'text', notices: [] });
    expect(readClipboard({ text: '1,5' })).toEqual({ ok: true, block: { cells: [['1,5']], spans: [] }, from: 'text', notices: [] });
    expect(readClipboard({ text: 'one  word\nnext' })).toEqual({ ok: true, block: { cells: [['one word'], ['next']], spans: [] }, from: 'text', notices: [] });
    expect(readClipboard({})).toEqual({ ok: false, why: 'the clipboard holds no cells' });
    expect(readClipboard({ text: 'x'.repeat(40) }, { maxBytes: 10 })).toEqual({ ok: false, why: 'the text is larger than 10 characters' });
  });
});

describe('paste', () => {
  it('pasting a copy where it came from changes nothing', () => {
    for (const t of [bt, hl, sp, lt, cm]) {
      const g = grid(t);
      const all = expandRange(g, rangeBetween(0, 0, g.rows.length - 1, g.columns - 1))!;
      expect(pasteBlock(g, all, copyBlock(g, all))).toEqual({ ok: true, replacements: [] });
    }
  });
  it('fills a range from one cell, tiles a block, refuses other sizes', () => {
    expect(apply(bt, pasteBlock(grid(bt), rangeBetween(1, 1, 2, 2), [['0']]))).toBe(bt.replace('Ash  & 2   & 14 ', 'Ash  & 0   & 0  ').replace('Fir  & 1   & 9  ', 'Fir  & 0   & 0  '));
    expect(apply(hl, pasteBlock(grid(hl), rangeBetween(1, 1, 3, 2), [['a', 'b']]))).toBe(hl.replace('Oak & tree & 12', 'Oak & a & b').replace('Ash & tree & 3', 'Ash & a & b').replace('Fern & plant & 1.5', 'Fern & a & b'));
    expect(apply(hl, pasteBlock(grid(hl), rangeBetween(0, 0, 3, 0), [['x'], ['y']]))).toBe(hl.replace('Name &', 'x &').replace('Oak &', 'y &').replace('Ash &', 'x &').replace('Fern &', 'y &'));
    expect(why(pasteBlock(grid(bt), rangeBetween(1, 0, 3, 2), [['a', 'b'], ['c', 'd']]))).toBe('the 2 × 2 cells copied do not tile the 3 × 3 cells selected: select one cell, or a multiple of the copy’s size');
  });
  it('grows the table from a one-cell target, as stage 2’s paste does', () => {
    const r = pasteBlock(grid(sp), rangeBetween(4, 3), [['1', '2'], ['3', '4']]);
    expect(r.ok && [r.rowsAdded, r.columnsAdded]).toEqual([1, 1]);
    expect(apply(sp, r)).toBe('\\begin{tabular}{lllll}\nA & B & C & D & \\\\\n\\multicolumn{2}{c}{ab} & c & d & \\\\\n\\multirow{2}{*}{M} & x & y & z & \\\\\n & u & v & w & \\\\\nk & l & m & 1 & 2 \\\\\n&&& 3 & 4 \\\\\n\\end{tabular}');
  });
  it('writes into merged cells that lie inside, refuses across their edges', () => {
    const g = grid(sp);
    const z = '\\begin{tabular}{llll}\nA & B & C & D \\\\\n\\multicolumn{2}{c}{Z} & c & d \\\\\n\\multirow{2}{*}{M} & x & y & z \\\\\n & u & v & w \\\\\nk & l & m & n \\\\\n\\end{tabular}';
    expect(apply(sp, pasteBlock(g, rangeBetween(1, 0, 1, 1), [['Z']]))).toBe(z);
    expect(apply(sp, pasteBlock(g, rangeBetween(1, 0), [['Z']]))).toBe(z);
    expect(apply(sp, pasteBlock(g, rangeBetween(2, 0), [['p', 'q'], ['', 's']]))).toBe(sp.replace('{M} & x', '{p} & q').replace(' & u &', ' & s &'));
    expect(why(pasteBlock(g, rangeBetween(2, 0), [['p', 'q'], ['r', 's']]))).toBe("row 4, column 1 would get text, but the table's merged cell at row 3, column 1 covers it");
    expect(why(pasteBlock(g, rangeBetween(1, 1), [['p', 'q'], ['r', 's']]))).toBe('the merged cell at row 2, column 1 reaches outside the cells written');
    expect(why(pasteBlock(g, rangeBetween(1, 1, 1, 1), [['p']]))).toBe('the merged cell at row 2, column 1 reaches outside the cells written');
    const r = pasteBlock(g, rangeBetween(0, 2), { cells: [['P', ''], ['r', 's']], spans: [{ row: 0, col: 0, rows: 1, cols: 2 }] });
    expect(r.ok && r.notices).toEqual(['merged cells are pasted as their text in their first cell']);
    expect(apply(sp, r)).toBe(sp.replace('C & D', 'P &').replace('c & d', 'r & s'));
  });
  it('braces text in an S column, refuses text that would break the table', () => {
    const si = '\\begin{tabular}{lS}\nName & {Mass} \\\\\na & 1.2 \\\\\n\\end{tabular}';
    expect(apply(si, pasteBlock(grid(si), rangeBetween(1, 0), [['b', 'n/a']]))).toBe('\\begin{tabular}{lS}\nName & {Mass} \\\\\nb & {n/a} \\\\\n\\end{tabular}');
    expect(apply(si, pasteBlock(grid(si), rangeBetween(1, 1), [['-3.5']]))).toBe(si.replace('1.2', '-3.5'));
    const hostile = readClipboard({ html: '<table data-texforge-cells="1"><tr><td data-latex="a &amp; b">x</td></tr></table>' });
    expect(hostile.ok).toBe(true);
    if (hostile.ok) expect(why(pasteBlock(grid(sp), rangeBetween(0, 0), hostile.block))).toBe('row 1, column 1: a bare & would begin another cell');
    expect(why(pasteBlock(grid(hl), rangeBetween(0, 0), [['x % y']]))).toBe('row 1, column 1: a % comment would hide the rest of the row');
    expect(why(pasteBlock(grid('\\begin{tabular}{ll}\na & b \\\\\n\\input{rows}\n\\end{tabular}'), rangeBetween(1, 0), [['x']]))).toBe('row 2 is shown, not editable: rows read from a file by \\input');
  });
});

describe('fill and series', () => {
  it('fills down and right, in the table’s manner', () => {
    expect(apply(bt, fillDown(grid(bt), rangeBetween(1, 1, 3, 2)))).toBe('\\begin{tabular}{*{3}{c}}\n  \\toprule\n  Name & Low & High \\\\\n  \\midrule\n  Ash  & 2   & 14   \\\\ % ash\n  Fir  & 2   & 14   \\\\ % fir\n  Elm  & 2   & 14   \\\\\n  \\bottomrule\n\\end{tabular}');
    expect(apply(hl, fillRight(grid(hl), rangeBetween(1, 0, 2, 2)))).toBe(hl.replace('Oak & tree & 12', 'Oak & Oak & Oak').replace('Ash & tree & 3', 'Ash & Ash & Ash'));
    expect(fillDown(grid(hl), rangeBetween(1, 0, 1, 2))).toEqual({ ok: true, replacements: [] });
  });
  it('fills merged cells into rows merged alike, refuses others', () => {
    const m = '\\begin{tabular}{lll}\n\\multicolumn{2}{c}{x} & 1 \\\\\n\\multicolumn{2}{c}{} & 2 \\\\\na & b & 3 \\\\\n\\end{tabular}';
    expect(apply(m, fillDown(grid(m), rangeBetween(0, 0, 1, 2)))).toBe(m.replace('{c}{} & 2', '{c}{x} & 1'));
    expect(why(fillDown(grid(m), rangeBetween(0, 0, 2, 2)))).toBe('the cells are merged differently (row 3, column 1)');
    expect(why(fillDown(grid(sp), rangeBetween(2, 0, 4, 1)))).toBe('the \\multirow at row 3, column 1 reaches into the rows filled');
    expect(why(fillRight(grid(sp), rangeBetween(1, 0, 1, 3)))).toBe('the \\multicolumn at row 2, column 1 reaches into the columns filled');
  });
  it('continues series: steps, decimals, signs, separators, trailing numbers, text', () => {
    const t = '\\begin{tabular}{lllll}\nN & Q & V & E & T \\\\\n1 & A1 & 0,5 & $-3$ & x \\\\\n2 & A2 & 1,0 & $-2$ & y \\\\\n& & & & \\\\\n& & & & \\\\\n\\end{tabular}';
    expect(apply(t, fillSeries(grid(t), rangeBetween(1, 0, 4, 4), 'down'))).toBe('\\begin{tabular}{lllll}\nN & Q & V & E & T \\\\\n1 & A1 & 0,5 & $-3$ & x \\\\\n2 & A2 & 1,0 & $-2$ & y \\\\\n3 & A3 & 1,5 & $-1$ & x \\\\\n4 & A4 & 2,0 & $0$ & y \\\\\n\\end{tabular}');
    // one seed: numbers step by one, text is copied; `seeds` says how many
    expect(apply(t, fillSeries(grid(t), rangeBetween(1, 0, 3, 4), 'down', { seeds: 1 }))).toBe(t.replace('2 & A2 & 1,0 & $-2$ & y', '2 & A2 & 1,5 & $-2$ & x').replace('& & & & \\\\\n& & & & \\\\', '3 & A3 & 2,5 & $-1$ & x \\\\\n& & & & \\\\'));
    const r = '\\begin{tabular}{llll}\nQ09 & & & \\\\\n\\end{tabular}';
    expect(apply(r, fillSeries(grid(r), rangeBetween(0, 0, 0, 3), 'right'))).toBe('\\begin{tabular}{llll}\nQ09 & Q10 & Q11 & Q12 \\\\\n\\end{tabular}');
    // the column's group separator, the precision written, a sign where none was
    const g = '\\begin{tabular}{r}\n1,234 \\\\\n998 \\\\\n999 \\\\\n \\\\\n\\end{tabular}';
    expect(apply(g, fillSeries(grid(g), rangeBetween(1, 0, 3, 0), 'down'))).toBe(g.replace('999 \\\\\n \\\\', '999 \\\\\n 1,000 \\\\'));
    expect(continueSeries(['1', '1.5'], 2)).toEqual({ ok: true, texts: ['2.0', '2.5'] });
    expect(continueSeries(['1', '0'], 2)).toEqual({ ok: true, texts: ['$-$1', '$-$2'] });
    expect(continueSeries(['1', '0'], 1, { numeric: true })).toEqual({ ok: true, texts: ['-1'] });
    expect(continueSeries(['0', '\\textminus 1'], 2)).toEqual({ ok: true, texts: ['\\textminus 2', '\\textminus 3'] });
    expect(continueSeries(['(3)', '(2)'], 3)).toEqual({ ok: true, texts: ['(1)', '0', '1'] });
    expect(continueSeries(['\\textbf{12}', '\\textbf{13}'], 1)).toEqual({ ok: true, texts: ['\\textbf{14}'] });
    expect(continueSeries(['12\\%'], 2)).toEqual({ ok: true, texts: ['13\\%', '14\\%'] });
    expect(continueSeries(['\\$1,200', '\\$1,300'], 1)).toEqual({ ok: true, texts: ['\\$1,400'] });
    expect(continueSeries(['0.1', '0.2'], 3)).toEqual({ ok: true, texts: ['0.3', '0.4', '0.5'] });
    expect(continueSeries(['a', '1'], 3)).toEqual({ ok: true, texts: ['a', '1', 'a'] });
    expect(continueSeries(['1', '2', '4'], 1)).toEqual({ ok: false, why: 'the numbers 1, 2, 4 do not step evenly' });
    expect(continueSeries(['A1', 'A0'], 2)).toEqual({ ok: false, why: 'the series A1, A0 would go below zero' });
    expect(continueSeries(['1e3', '2e3'], 1)).toEqual({ ok: false, why: 'a series of numbers with exponents or uncertainties is not continued' });
    expect(why(fillSeries(grid(sp), rangeBetween(0, 0, 4, 0), 'down'))).toBe('the range holds merged cells: a series fills single cells');
  });
});

describe('sort by several keys', () => {
  it('sorts by each key in turn, stably, keeping the header and rules', () => {
    expect(apply(bt, sortByKeys(grid(bt), [{ col: 2 }, { col: 0, descending: true }]))).toBe('\\begin{tabular}{*{3}{c}}\n  \\toprule\n  Name & Low & High \\\\\n  \\midrule\n  Fir  & 1   & 9    \\\\ % fir\n  Elm  & 10  & 9    \\\\\n  Ash  & 2   & 14   \\\\ % ash\n  \\bottomrule\n\\end{tabular}');
    const r = sortByKeys(grid(hl), [{ col: 1, descending: true }, { col: 2 }]);
    expect(r.ok && r.kinds).toEqual(['text', 'numeric']);
    expect(apply(hl, r)).toBe('\\begin{tabular}{|l|c|r|}\n\\hline\nName & Kind & Size \\\\\n\\hline\nAsh & tree & 3 \\\\\n\\hline\nOak & tree & 12 \\\\\n\\hline\nFern & plant & 1.5 \\\\\n\\hline\n\\end{tabular}');
    expect(apply(lt, sortByKeys(grid(lt), [{ col: 1 }]))).toBe(lt.replace('Oak & 12 \\\\\nAsh & 3 \\\\\nFir & 9', 'Ash & 3 \\\\\nFir & 9 \\\\\nOak & 12'));
    expect(apply(cm, sortByKeys(grid(cm), [{ col: 1, descending: true }]))).toBe('\\begin{tabular}{ll}\n% the header\nA & B \\\\\n% first group\nc & 3 \\\\\nb & 2 \\\\\n\n% second\na & 1 \\\\ % one\n\\end{tabular}');
  });
  it('one key gives sortRows’s result', () => {
    for (const t of [bt, hl, lt, cm]) {
      const g = grid(t);
      for (let col = 0; col < g.columns; col++)
        for (const descending of [false, true]) {
          const a = sortRows(g, col, descending);
          const b = sortByKeys(g, [{ col, descending }]);
          expect(why(b)).toBe(why(a));
          if (a.ok && b.ok) expect(applyReplacements(t, b.replacements)).toBe(applyReplacements(t, a.replacements));
        }
    }
  });
  it('reads a decimal comma, limits itself to rows, and says why not', () => {
    const c = '\\begin{tabular}{lr}\nA & 1,5 \\\\\nB & 10,25 \\\\\nC & 2 \\\\\nD & -- \\\\\n\\end{tabular}';
    expect(apply(c, sortByKeys(grid(c), [{ col: 1, kind: 'numeric' }]))).toBe('\\begin{tabular}{lr}\nA & 1,5 \\\\\nC & 2 \\\\\nB & 10,25 \\\\\nD & -- \\\\\n\\end{tabular}');
    expect(apply(c, sortByKeys(grid(c), [{ col: 0, descending: true }], { rows: [1, 2] }))).toBe(c.replace('B & 10,25 \\\\\nC & 2', 'C & 2 \\\\\nB & 10,25'));
    expect(why(sortByKeys(grid(c), []))).toBe('no column to sort by');
    expect(why(sortByKeys(grid(c), [{ col: 5 }]))).toBe('no column 6');
    expect(why(sortByKeys(grid(sp), [{ col: 0 }], { rows: [2, 2] }))).toBe('no rows to sort here (the header and group headings stay where they are)');
    expect(why(sortByKeys(grid(sp), [{ col: 1 }], { rows: [3, 4] }))).toBe('a \\multirow crosses the edge of the rows sorted');
  });
});

describe('find and replace', () => {
  it('finds in cell texts only, by range, case, whole cell', () => {
    const g = grid(sp);
    expect(findInTable(g, 'm', { range: rangeBetween(2, 0, 3, 1) })).toEqual([{ row: 2, col: 0, from: 89, to: 90 }]);
    expect(findInTable(g, 'M', { caseSensitive: true }).map((m) => sp.slice(m.from, m.to))).toEqual(['M']);
    expect(findInTable(g, 'm').length).toBe(2);
    expect(findInTable(g, 'ab', { wholeCell: true })).toEqual([{ row: 1, col: 0, from: 58, to: 60 }]);
    expect(findInTable(g, 'a', { wholeCell: true, caseSensitive: true })).toEqual([]);
    expect(findInTable(g, 'a', { wholeCell: true })).toEqual([{ row: 0, col: 0, from: 22, to: 23 }]);
    // never in the spec, the commands round a cell's text, or rules
    expect(findInTable(g, 'l')).toEqual([{ row: 4, col: 1, from: sp.indexOf('l & m'), to: sp.indexOf('l & m') + 1 }]);
    expect(findInTable(grid(bt), 'rule')).toEqual([]);
    expect(findInTable(g, 'x*', { regex: true }).map((m) => [m.row, m.col])).toEqual([[2, 1]]);
    expect(findInTable(g, '(', { regex: true })).toEqual([]);
    expect(queryError('(', { regex: true })).toMatch(/^the regular expression is not valid/);
    expect(queryError('')).toBe('nothing to find');
  });
  it('replaces once per cell, with groups, refusing what would break the table', () => {
    const g = grid(sp);
    const r = replaceInTable(g, '([a-d])$', '$1$1', { regex: true });
    expect(r.count).toBe(7);
    expect(apply(sp, r)).toBe('\\begin{tabular}{llll}\nAA & BB & CC & DD \\\\\n\\multicolumn{2}{c}{abb} & cc & dd \\\\\n\\multirow{2}{*}{M} & x & y & z \\\\\n & u & v & w \\\\\nk & l & m & n \\\\\n\\end{tabular}');
    expect(apply(bt, replaceInTable(grid(bt), 'i', 'I'))).toBe(bt.replace('High', 'HIgh').replace('Fir', 'FIr'));
    expect(apply(hl, replaceInTable(grid(hl), 'tree', '$1', { range: rangeBetween(2, 0, 3, 2) }))).toBe(hl.replace('Ash & tree', 'Ash & $1'));
    expect(replaceInTable(g, 'qq', 'x')).toEqual({ ok: true, replacements: [], count: 0 });
    expect(replaceInTable(g, 'x', 'a & b')).toEqual({ ok: false, why: 'row 3, column 2: a bare & would begin another cell', count: 0 });
    expect(replaceInTable(g, 'x', '{')).toEqual({ ok: false, why: 'row 3, column 2: a { is not closed', count: 0 });
    expect(replaceInTable(g, '(', 'x', { regex: true }).ok).toBe(false);
    const m = /(?<y>\d+)-(\d+)/.exec('on 12-34 now')!;
    expect(expandReplacement('$2/$<y> [$&] $$ $3 $12', m, 'on 12-34 now')).toBe('34/12 [12-34] $ $3 122');
  });
});

describe('a range cleared', () => {
  it('clears a range in the separator’s spacing; pasting the copy back restores it', () => {
    const cleared = apply(bt, clearRange(grid(bt), rangeBetween(1, 1, 2, 2)));
    expect(cleared).toBe('\\begin{tabular}{*{3}{c}}\n  \\toprule\n  Name & Low & High \\\\\n  \\midrule\n  Ash  &     &      \\\\ % ash\n  Fir  &     &      \\\\ % fir\n  Elm  & 10  & 9    \\\\\n  \\bottomrule\n\\end{tabular}');
    expect(apply(cleared, pasteBlock(grid(cleared), rangeBetween(1, 1, 2, 2), copyBlock(grid(bt), rangeBetween(1, 1, 2, 2))))).toBe(bt);
    const all = rangeBetween(0, 0, 4, 3);
    const clearedSp = apply(sp, clearRange(grid(sp), all));
    expect(clearedSp).toBe('\\begin{tabular}{llll}\n& & & \\\\\n\\multicolumn{2}{c}{} & & \\\\\n\\multirow{2}{*}{} & & & \\\\\n & & & \\\\\n& & & \\\\\n\\end{tabular}');
    expect(apply(clearedSp, pasteBlock(grid(clearedSp), all, copyBlock(grid(sp), all)))).toBe(sp);
    expect(cellText(grid(clearedSp), 1, 0)).toBe('');
    expect(clearRange(grid(clearedSp), all)).toEqual({ ok: true, replacements: [] });
  });
});
