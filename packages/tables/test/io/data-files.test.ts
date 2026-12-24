// Tables typeset from data files (docs/25 stage 9): csvsimple's and pgfplotstable's commands found
// in a paper with their files and read options (the document's settings before them included), the
// files read as the packages read them, and each command written out as an inline table; what
// cannot be carried is refused with the reason.
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { convertDataCommand, dataCommandsIn, gridOfText, keyValues, readDataFile, resolveDataPath, tablesIn } from '../../src/index.ts';
import type { DataFileCommand, DataReadOptions } from '../../src/index.ts';

const FIX = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../fixtures');
const file = (f: string): string => fs.readFileSync(path.join(FIX, f), 'utf8');

const PAPER = String.raw`\documentclass{article}
\usepackage[l3]{csvsimple}
\usepackage{booktabs,pgfplotstable}
\csvset{separator=semicolon}
\pgfplotstableset{col sep=space}
\begin{document}
\csvautobooktabular{students-braces.csv}
% \csvautotabular{commented.csv}
\csvautotabular*[separator=comma]{grades.csv}
\begin{tabular}{lll}
Name & Course & Grade\\\hline
\csvreader[head to column names]{students-braces.csv}{}{\name & \course & \grade\\}
\end{tabular}
\csvreader[tabular=|l|r|, table head=\hline Name & Grade\\\hline, table foot=\\\hline]{students-braces.csv}{1=\n,3=\g}{\ifcsvoddrow{\textit{\n}}{\n} & \g}
\pgfplotstabletypeset[columns={dof,{error two}}, columns/dof/.style={column name=DoF, column type=r}, every head row/.style={before row=\toprule,after row=\midrule}]{convergence.dat}
\pgfplotstableread{
a b
1 2
3 4
}\loaded
\pgfplotstabletypeset\loaded
\csvautotabular{\jobname-data.csv}
\csvreader[filter equal={\csvcoliii}{1.3}]{students-braces.csv}{}{\csvcoli}
\begin{verbatim}
\csvautotabular{inside-verbatim.csv}
\end{verbatim}
\newcommand\datatable[1]{\csvautotabular{#1}}
\end{document}
`;

const cmds = dataCommandsIn(PAPER);
const convert = (c: DataFileCommand) => convertDataCommand(c, c.path && fs.existsSync(path.join(FIX, c.path)) ? file(c.path) : null);

describe('finding the commands', () => {
  it('finds each command with its path and options, not in comments or verbatim', () => {
    expect(cmds.map((c) => [c.command, c.line, c.path, c.whole])).toEqual([
      ['\\csvautobooktabular', 7, 'students-braces.csv', true],
      ['\\csvautotabular*', 9, 'grades.csv', true],
      ['\\csvreader', 12, 'students-braces.csv', false],
      ['\\csvreader', 14, 'students-braces.csv', true],
      ['\\pgfplotstabletypeset', 15, 'convergence.dat', true],
      ['\\pgfplotstabletypeset', 21, null, true],
      ['\\csvautotabular', 22, null, true],
      ['\\csvreader', 23, 'students-braces.csv', false],
      ['\\csvautotabular', 27, null, true],
    ]);
    expect(cmds[0]!.read.separator).toBe('semicolon'); // the document's \csvset
    expect(cmds[1]!.read).toMatchObject({ separator: 'comma', header: false });
    expect(cmds[4]!.read).toMatchObject({ separator: 'space', header: 'auto' });
    expect(cmds[5]!.inline).toContain('1 2');
    expect(cmds[5]!.via).toBeDefined();
    expect(cmds[6]!.why).toMatch(/macro/);
    expect(cmds[8]!.why).toMatch(/parameter/);
    // the command's span is its whole text
    expect(PAPER.slice(cmds[2]!.from, cmds[2]!.to)).toBe('\\csvreader[head to column names]{students-braces.csv}{}{\\name & \\course & \\grade\\\\}');
  });
  it('reads key–value options and resolves paths as strings', () => {
    expect(keyValues('a=1, b = {x,y} ,c, d={}')).toEqual([{ key: 'a', value: '1' }, { key: 'b', value: 'x,y' }, { key: 'c', value: null }, { key: 'd', value: '' }]);
    expect(resolveDataPath('/p/paper', 'data/x.csv')).toBe('/p/paper/data/x.csv');
    expect(resolveDataPath('/p/paper', '../shared/./x.csv')).toBe('/p/shared/x.csv');
    expect(resolveDataPath('/p/paper', '/abs/x.csv')).toBe('/abs/x.csv');
  });
});

describe('reading data files as the packages do', () => {
  const csv = (o: Partial<DataReadOptions> = {}): DataReadOptions => ({ package: 'csvsimple', separator: 'comma', header: true, respect: '', commentChars: '', skipFirst: 0, textIndicator: '', rowSepBackslash: false, columnCount: 0, ...o });
  const pgf = (o: Partial<DataReadOptions> = {}): DataReadOptions => ({ ...csv(), package: 'pgfplotstable', separator: 'space', header: 'auto', ...o });
  it('csvsimple: braces group, quotes do not, % is a comment, lines of another length go', () => {
    const r = readDataFile(file('students-braces.csv'), csv({ separator: 'semicolon' }));
    expect(r.ok && r.value).toEqual({
      header: ['name', 'course', 'grade'],
      rows: [['Smith, Jo', 'Maths \\& Physics', '1.7'], ['Lee', '\\textbf{Chemistry}', '2.0'], ['Ng', 'Biology', '1.3']],
      columns: 3,
    });
    expect(r.ok && r.notices[0]).toMatch(/1 line/);
    const q = readDataFile('a,b\n"x,y",z\n', csv());
    // csvsimple does not read double quotes: that line has three values and is left out
    expect(q.ok && q.value.rows).toEqual([]);
    const multi = readDataFile('a,b\n{one\ntwo},3\n', csv());
    expect(multi.ok && multi.value.rows).toEqual([['one two', '3']]);
    const resp = readDataFile('a,b\n50%,x_y\n', csv({ respect: '%_' }));
    expect(resp.ok && resp.value.rows).toEqual([['50%', 'x_y']]);
    const space = readDataFile('a   b c\n  1 {} 3\n', csv({ separator: 'space' }));
    expect(space.ok && space.value.rows).toEqual([['1', '', '3']]);
  });
  it('pgfplotstable: comment lines, whitespace columns, the header found, text indicators, inline rows', () => {
    const r = readDataFile(file('convergence.dat'), pgf());
    expect(r.ok && r.value.header).toEqual(['level', 'dof', 'error1', 'error two']);
    expect(r.ok && r.value.rows[0]).toEqual(['1', '4', '2.50000000e-01', '7.57858283e-01']);
    const nums = readDataFile('1 2\n3 4\n', pgf());
    expect(nums.ok && nums.value.header).toBeNull();
    const has = readDataFile('1 2\n3 4\n', pgf({ header: true }));
    expect(has.ok && has.value.header).toEqual(['1', '2']);
    const ind = readDataFile('A B\n"A long ""cell""" normal\n', pgf({ textIndicator: '"' }));
    expect(ind.ok && ind.value.rows).toEqual([['A long "cell"', 'normal']]);
    const bs = readDataFile('a & b \\\\ 1 & 2 \\\\', pgf({ separator: 'ampersand', rowSepBackslash: true }));
    expect(bs.ok && bs.value).toMatchObject({ header: ['a', 'b'], rows: [['1', '2']] });
    const skip = readDataFile('junk line\nmore junk\nx y\n1 2\n', pgf({ skipFirst: 2 }));
    expect(skip.ok && skip.value.header).toEqual(['x', 'y']);
  });
  it('keeps to its limits and never throws (fast-check)', () => {
    expect(readDataFile('a,b\n'.repeat(20), csv({ header: false }), { maxRows: 10 }).ok).toBe(false);
    expect(readDataFile(`{${'x'.repeat(200)}`, csv(), { maxCellLength: 10 }).ok).toBe(false);
    fc.assert(
      fc.property(fc.string({ unit: fc.constantFrom('a', '1', ',', ';', ' ', '\t', '{', '}', '\\', '%', '#', '"', '\n', '&'), maxLength: 120 }), fc.boolean(), (t, isPgf) => {
        const r = readDataFile(t, isPgf ? pgf() : csv());
        if (r.ok) for (const row of r.value.rows) expect(row.length).toBe(r.value.columns);
      }),
      { numRuns: 1500 },
    );
  });
});

describe('writing the table inline', () => {
  it('writes \\csvautobooktabular as booktabs with the file\u2019s TeX cells', () => {
    const r = convert(cmds[0]!);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.insert).toBe(
      [
        '\\begin{tabular}{lll}',
        '  \\toprule',
        '  name      & course             & grade \\\\',
        '  \\midrule',
        '  Smith, Jo & Maths \\& Physics   & 1.7   \\\\',
        '  Lee       & \\textbf{Chemistry} & 2.0   \\\\',
        '  Ng        & Biology            & 1.3   \\\\',
        '  \\bottomrule',
        '\\end{tabular}',
      ].join('\n'),
    );
    expect(r.value.packages).toEqual([{ name: 'booktabs' }]);
  });
  it('writes \\csvautotabular* in csvsimple\u2019s ruled look, every line data', () => {
    const r = convert(cmds[1]!);
    expect(r.ok && r.value.insert.split('\n').slice(0, 3)).toEqual(['\\begin{tabular}{|l|l|l|l|l|}', '  \\hline', '  name     & givenname & matriculation & gender & grade \\\\']);
  });
  it('fills \\csvreader\u2019s row template: rows inside a table, or a whole table with its head and foot', () => {
    const rows = convert(cmds[2]!);
    expect(rows.ok && rows.value.insert).toBe('Smith, Jo & Maths \\& Physics & 1.7\\\\\nLee & \\textbf{Chemistry} & 2.0\\\\\nNg & Biology & 1.3\\\\');
    const whole = convert(cmds[3]!);
    expect(whole.ok && whole.value.insert).toBe(
      ['\\begin{tabular}{|l|r|}', '  \\hline Name & Grade\\\\\\hline', '  \\textit{Smith, Jo} & 1.7 \\\\', '  Lee & 2.0 \\\\', '  \\textit{Ng} & 1.3', '  \\\\\\hline', '\\end{tabular}'].join('\n'),
    );
    // the paper with the rows written in: the table parses with those rows editable
    const at = cmds[2]!;
    const paper = PAPER.slice(0, at.from) + (rows.ok ? rows.value.insert : '') + PAPER.slice(at.to);
    const f = tablesIn(paper).find((t) => t.kind === 'environment' && paper.slice(t.from, t.to).includes('Course'))!;
    const g = gridOfText(paper.slice(f.from, f.to));
    expect(g.rows.length).toBe(4);
    expect(g.rows.every((r) => r.shown === null)).toBe(true);
  });
  it('writes pgfplotstable with its columns, names and types, booktabs from its row styles', () => {
    const r = convert(cmds[4]!);
    expect(r.ok && r.value.insert.split('\n').slice(0, 4)).toEqual(['\\begin{tabular}{rc}', '  \\toprule', '  DoF & error two      \\\\', '  \\midrule']);
    expect(r.ok && r.notices.join(' ')).toMatch(/pgfmathprintnumber/);
    const inline = convert(cmds[5]!);
    expect(inline.ok && inline.value.insert).toBe('\\begin{tabular}{cc}\n  a & b \\\\\n  1 & 2 \\\\\n  3 & 4 \\\\\n\\end{tabular}');
  });
  it('refuses what it cannot carry, with the reason', () => {
    expect(convert(cmds[6]!)).toEqual({ ok: false, why: 'the file name is made by a macro' });
    expect(convert(cmds[7]!)).toEqual({ ok: false, why: 'the option \u201cfilter equal\u201d cannot be carried into a written table' });
    const cond = dataCommandsIn('\\csvreader{x.csv}{}{\\ifcsvfirstrow{a}{b} & \\csvcoli}')[0]!;
    expect(convertDataCommand(cond, 'h,i\n1,2\n')).toEqual({ ok: false, why: 'the row template uses \\ifcsvfirstrow, which the conversion does not decide' });
    const missing = dataCommandsIn('\\pgfplotstabletypeset[columns={nope}]{x.dat}')[0]!;
    expect(convertDataCommand(missing, 'a b\n1 2\n')).toEqual({ ok: false, why: 'the column nope is not in the table' });
  });
});
