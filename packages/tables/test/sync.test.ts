// sync.ts without TeX: a SyncTeX stream written by hand in pdfTeX's shape for a small tabular
// (a header with a \multicolumn{2}, a \cmidrule row, two data rows), read into its box tree, the
// alignment found by its \end line, and compared with the shape the parse predicts.
import { describe, expect, it } from 'vitest';
import { alignmentsAt, compareShape, gridOf, matchShape, parseSynctex, parseTable, predictShape, tagOf } from '../src/index.ts';

const table = ['\\begin{tabular}{lcc}', '& \\multicolumn{2}{c}{Both} \\\\', '\\cmidrule(lr){2-3}', 'a & 1 & 2 \\\\', 'b & 3 & 4 \\\\', '\\end{tabular}'].join('\n');
// the table is at lines 3 to 8 of main.tex
const sync = [
  'SyncTeX Version:1',
  'Input:1:/p/./main.tex',
  'Input:2:/t/0/tex/latex/base/article.cls',
  'Output:pdf',
  'Content:',
  '!120',
  '{1',
  '[1,9:4736286,3670016:22609920,1000000,0',
  '(1,8:4736286,5000000:3000000,800000,200000',
  '[1,8:4736286,5000000:3000000,800000,200000',
  '(1,4:4736286,4000000:3000000,700000,0',
  '(1,4:4736286,4000000:1000000,700000,0',
  ')',
  '(1,4:5736286,4000000:2000000,700000,0',
  'g1,4:5736286,4000000',
  ')',
  'h1,8:7736286,4000000:0,0,0',
  ')',
  '(1,5:4736286,4100000:3000000,30000,0',
  'h1,5:4736286,4100000:0,0,0',
  '(1,5:5736286,4100000:1000000,30000,0',
  ')',
  '(1,5:6736286,4100000:1000000,30000,0',
  ')',
  ')',
  '(1,6:4736286,4500000:3000000,700000,0',
  '(1,6:4736286,4500000:1000000,700000,0',
  ')',
  '(1,6:5736286,4500000:1000000,700000,0',
  ')',
  '(1,6:6736286,4500000:1000000,700000,0',
  ')',
  ')',
  '(1,7:4736286,4900000:3000000,700000,0',
  '(1,7:4736286,4900000:1000000,700000,0',
  ')',
  '(1,7:5736286,4900000:1000000,700000,0',
  ')',
  '(1,7:6736286,4900000:1000000,700000,0',
  ')',
  ')',
  ']',
  ')',
  ']',
  '}1',
  'Postamble:',
].join('\n');

describe('SyncTeX', () => {
  it('reads the box tree, finds the alignment by its end line, and checks the predicted shape', () => {
    const f = parseSynctex(sync);
    expect(tagOf(f, 'main.tex')).toBe(1);
    const found = alignmentsAt(f, 1, 8);
    expect(found.length).toBe(1);
    expect(found[0]!.rows.length).toBe(4);
    expect(found[0]!.rows[0]!.children[1]).toMatchObject({ kind: 'hbox', void: false, x: 5736286, W: 2000000 });
    const g = gridOf(parseTable(table));
    const shape = predictShape(g)!;
    expect(shape.map((r) => [r.kind, r.slots])).toEqual([['data', 3], ['rule', 3], ['data', 3], ['data', 3]]);
    expect(compareShape(shape, found[0]!)).toBeNull();
    expect(matchShape(shape, found).alignment).toBe(found[0]);
    // a different table (one column more) does not match
    const wider = predictShape(gridOf(parseTable(table.replace('{lcc}', '{lccc}').replace('1 & 2', '1 & 2 & 9'))))!;
    expect(compareShape(wider, found[0]!)).toMatch(/row 3 \(data 2\): 3 slots measured, 4 predicted/);
  });
  it('predicts nothing for tables whose rows it does not lay out', () => {
    expect(predictShape(gridOf(parseTable('\\begin{longtable}{l}a\\\\\\end{longtable}')))).toBeNull();
    expect(predictShape(gridOf(parseTable('\\begin{tabular}{l}\\input{rows}\\end{tabular}')))).toBeNull();
    expect(predictShape(gridOf(parseTable('\\begin{tabular}{\\cols}a\\end{tabular}')))).toBeNull();
  });
});
