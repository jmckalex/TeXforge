// The table session's TeX and messages (core table/): the marks add no line, the packages go on
// \begin{document}'s line, the records read back, and the client's messages are checked.
import { describe, expect, it } from 'vitest';
import { checkTableMessage, defineTableMacros, loads, markedTable, readTableMarker, syncSheets, withPackages } from '../../src/table/index.ts';

const enc = new TextEncoder();
const TEXT = '\\begin{table}\n\\centering\n\\begin{tabular}{ll}\na & b \\\\\n\\end{tabular}\n\\caption{X}\n\\end{table}';
const place = { from: TEXT.indexOf('\\begin{tabular}'), to: TEXT.indexOf('\\end{tabular}') + '\\end{tabular}'.length, env: 'tabular' };

describe('table macros', () => {
  it('mark the table on its own lines, the text kept', () => {
    const m = markedTable(TEXT, place);
    expect(m.split('\n').length).toBe(TEXT.split('\n').length);
    expect(m).toContain('\\tfTabBegin \\begin{tabular}');
    expect(m).toContain('\\end{tabular}\\tfTabEnd{}\n\\caption');
    expect(m.startsWith(defineTableMacros())).toBe(true);
    expect(m.slice(defineTableMacros().length).replace('\\tfTabBegin ', '').replace('\\tfTabEnd{}', '')).toBe(TEXT);
    expect(defineTableMacros()).not.toContain('\n');
    expect(markedTable('\\begin{array}{c}x\\end{array}', { from: 0, to: 29, env: 'array' })).toContain('\\tfTabMathBegin \\begin{array}');
    expect(markedTable('\\begin{longtable}{c}x\\end{longtable}', { from: 0, to: 37, env: 'longtable' })).toContain('\\tfTabLong \\begin{longtable}');
  });

  it('read the records', () => {
    expect(readTableMarker(null)).toBeNull();
    expect(readTableMarker(enc.encode('BEGIN\n'))).toEqual({ kind: 'begin' });
    expect(readTableMarker(enc.encode('PAGE 3\n'))).toEqual({ kind: 'page', shipped: 3 });
    expect(readTableMarker(enc.encode('PAGE\n'))).toEqual({ kind: 'page', shipped: null });
    expect(readTableMarker(enc.encode('LONG 0\n'))).toEqual({ kind: 'long', shipped: 0 });
    expect(readTableMarker(enc.encode('DONE 2\n'))).toEqual({ kind: 'done', shipped: 2 });
    expect(readTableMarker(enc.encode('junk\n'))).toBeNull();
  });

  it('packages before \\begin{document}, on its line; those loaded left out; colortbl when xcolor is loaded without table', () => {
    const main = '\\documentclass{article}\n\\usepackage{booktabs}\n%\\usepackage{multirow}\n\\begin{document}\nx\n\\end{document}\n';
    const out = withPackages(main, ['booktabs', 'multirow', 'xcolor']);
    expect(out.split('\n').length).toBe(main.split('\n').length);
    expect(out).toContain('\\usepackage{multirow}\\usepackage[table]{xcolor}\\begin{document}');
    expect(out.match(/usepackage\{booktabs\}/g)).toHaveLength(1);
    expect(withPackages('\\usepackage{xcolor}\n\\begin{document}', ['xcolor'])).toBe('\\usepackage{xcolor}\n\\usepackage{colortbl}\\begin{document}');
    expect(withPackages('no document', ['booktabs'])).toBe('no document');
    // stage 7: tabularray's library, once
    expect(withPackages('\\begin{document}', ['tblr-booktabs', 'tabularray', 'amsmath'])).toBe('\\usepackage{tabularray}\\usepackage{amsmath}\\UseTblrLibrary{booktabs}\\begin{document}');
    expect(withPackages('\\usepackage{tabularray}\\UseTblrLibrary{siunitx,booktabs}\n\\begin{document}', ['tblr-booktabs'])).toBe('\\usepackage{tabularray}\\UseTblrLibrary{siunitx,booktabs}\n\\begin{document}');
    expect(loads('\\usepackage[x]{a,b}', 'b')).toBe(true);
    expect(loads('% \\usepackage{b}', 'b')).toBe(false);
  });

  it('check the messages', () => {
    expect(checkTableMessage({ type: 'table-open', file: 'main.tex', version: 1, from: 0, to: 10 })).toMatchObject({ type: 'table-open' });
    expect(checkTableMessage({ type: 'table-open', file: '../x.tex', version: 1, from: 0, to: 10 })).toMatch(/project path/);
    expect(checkTableMessage({ type: 'table-open', file: 'main.tex', version: 1, from: 5, to: 5 })).toMatch(/from and to/);
    expect(checkTableMessage({ type: 'table-text', id: 1, text: TEXT, table: place })).toMatchObject({ type: 'table-text', id: 1 });
    expect(checkTableMessage({ type: 'table-text', id: 1, text: TEXT, table: { ...place, env: 'foo' } })).toMatch(/env/);
    expect(checkTableMessage({ type: 'table-text', id: 1, text: TEXT, table: { ...place, from: 1 } })).toMatch(/begin there/);
    expect(checkTableMessage({ type: 'table-text', id: 1, text: TEXT, table: { ...place, to: TEXT.length + 1 } })).toMatch(/from and to/);
    expect(checkTableMessage({ type: 'table-text', id: 1, text: TEXT, table: place, packages: ['booktabs', 'evil}\\input{x'] })).toMatch(/packages/);
    expect(checkTableMessage({ type: 'table-text', id: 1, text: TEXT, table: place, packages: ['booktabs', 'booktabs'] })).toMatchObject({ packages: ['booktabs'] });
    expect(checkTableMessage({ type: 'table-text', id: 1, text: 'x\0', table: place })).toMatch(/from and to|NUL/);
    expect(checkTableMessage({ type: 'table-text', id: 1, text: TEXT, table: place, extra: 1 })).toMatch(/unknown fields/);
    expect(checkTableMessage({ type: 'table-view', visible: 'yes' })).toMatch(/visible/);
    expect(checkTableMessage({ type: 'resource', objects: [1, -2] })).toMatch(/objects/);
    expect(checkTableMessage({ type: 'open' })).toMatch(/unknown message type/);
  });

  it('SyncTeX: the pages asked for, renumbered, the table’s box moved to the corner', () => {
    const text = 'SyncTeX Version:1\nInput:1:/x/./main.tex\nInput:2:/t/a.sty\nX Offset:0\nY Offset:0\nContent:\n{1\n(1,1:0,0:1,1,0\n)\n}1\n{2\n[1,5:-100,-50:30,20,4\n(1,5:-100,-50:30,20,4\ng1,5:-90,-50\n)\n]\n}2\n';
    const s = syncSheets(text, [1], 'main.tex')!;
    expect(s.tag).toBe(1);
    expect(s.text).toContain('{1\n[1,5:0,20:30,20,4\n(1,5:0,20:30,20,4\ng1,5:10,20\n)\n]\n}1');
    expect(s.text).not.toContain('{2');
    expect(syncSheets(text, [5], 'main.tex')).toBeNull();
    expect(syncSheets(text, [1], 'main.tex', false)!.text).toContain('(1,5:-100,-50:30,20,4');
  });
});
