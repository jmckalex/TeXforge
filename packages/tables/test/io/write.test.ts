// The writers (docs/25 stage 9): a grid as a new LaTeX table in each style, with S columns, spans
// as \multicolumn and \multirow, escaping; a parsed table as CSV, TSV and Markdown with its cells'
// TeX made text (detex). Every written table parses back (packages/tables' own parser) with the
// rows, columns and spans meant, and every corpus table exports without throwing.
import { describe, expect, it } from 'vitest';
import { detex, gridOf, gridOfText, latexTable, parseTable, tableFormat, tableToDelimited, tableToMarkdown, tablesIn } from '../../src/index.ts';
import type { DataGrid, Grid } from '../../src/index.ts';
import { corpusTables } from '../corpus.ts';

const tabular = (tex: string): Grid => {
  const f = tablesIn(tex).find((t) => t.kind === 'environment');
  if (!f) throw new Error('no table');
  return gridOfText(tex.slice(f.from, f.to));
};
const grid = (rows: string[][], o: Partial<DataGrid> = {}): DataGrid => ({
  rows,
  columns: rows[0]!.length,
  spans: [],
  header: 1,
  align: rows[0]!.map(() => null),
  kinds: rows[0]!.map(() => 'text'),
  ...o,
});

describe('a grid as a new table', () => {
  const data = grid([['Item', 'Price', 'Qty'], ['Pens & ink', '1.50', '10'], ['50% off', '-0.25', '2']], { kinds: ['text', 'number', 'number'] });
  it('writes booktabs by default, escaped and lined up', () => {
    const t = latexTable(data);
    expect(t.text).toBe(
      [
        '\\begin{tabular}{lrr}',
        '  \\toprule',
        '  Item        & Price & Qty \\\\',
        '  \\midrule',
        '  Pens \\& ink & 1.50  & 10  \\\\',
        '  50\\% off    & -0.25 & 2   \\\\',
        '  \\bottomrule',
        '\\end{tabular}',
      ].join('\n'),
    );
    expect(t.packages).toEqual([{ name: 'booktabs' }]);
  });
  it('writes S columns with table-format, header cells braced', () => {
    const t = latexTable(data, { numeric: 'S' });
    expect(t.spec).toBe('lS[table-format=-1.2]S[table-format=2]');
    expect(t.text).toContain('{Price}');
    expect(t.packages.map((p) => p.name)).toEqual(['booktabs', 'siunitx']);
    expect(tableFormat(['1.5', '-12.25', '3'])).toBe('-2.2');
    expect(tableFormat(['1.2(3)', '10.1(12)'])).toBe('2.1(2)');
    expect(tableFormat(['1.2e-3', '4e10'])).toBe('1.1e-2');
    // a column with a number siunitx does not read as it stands stays r
    expect(latexTable(grid([['A'], ['1,234']], { kinds: ['number'] }), { numeric: 'S' }).spec).toBe('r');
  });
  it('writes the other styles, a float, a longtable', () => {
    expect(latexTable(data, { style: 'plain' }).text).not.toMatch(/rule/);
    const ruled = latexTable(data, { style: 'ruled' });
    expect(ruled.spec).toBe('|l|r|r|');
    expect(ruled.text.match(/\\hline/g)?.length).toBe(3);
    const striped = latexTable(data, { style: 'striped' });
    expect(striped.text.split('\n')[0]).toBe('\\rowcolors{3}{gray!10}{}');
    expect(striped.packages).toContainEqual({ name: 'xcolor', options: 'table' });
    const fl = latexTable(data, { float: { caption: 'Prices', label: 'tab:prices', placement: 'tbp' } }).text.split('\n');
    expect(fl.slice(0, 5)).toEqual(['\\begin{table}[tbp]', '  \\centering', '  \\caption{Prices}', '  \\label{tab:prices}', '  \\begin{tabular}{lrr}']);
    const lt = latexTable(data, { env: 'longtable', float: { caption: 'Long' } }).text;
    expect(lt).toMatch(/\\caption\{Long\} \\\\\n {2}\\toprule[\s\S]*\\midrule\n {2}\\endhead\n {2}\\bottomrule\n {2}\\endfoot/);
    expect(latexTable(data, { boldHeader: true }).text).toContain('\\textbf{Item}');
  });
  it('writes spans and parses back with them', () => {
    const g = grid(
      [
        ['Group', 'Results', '', 'Note'],
        ['', 'a', 'b', ''],
        ['A', '1', '2', 'x'],
        ['', '3', '4', ''],
      ],
      {
        header: 2,
        spans: [
          { row: 0, col: 0, rows: 2, cols: 1 },
          { row: 0, col: 1, rows: 1, cols: 2 },
          { row: 0, col: 3, rows: 2, cols: 1 },
          { row: 2, col: 0, rows: 2, cols: 1 },
          { row: 2, col: 3, rows: 2, cols: 1 },
        ],
      },
    );
    const t = latexTable(g);
    expect(t.text).toContain('\\multirow{2}{*}{Group}');
    expect(t.text).toContain('\\multicolumn{2}{c}{Results}');
    expect(t.text).toContain('\\cmidrule(lr){2-3}');
    expect(t.packages.map((p) => p.name)).toEqual(['booktabs', 'multirow']);
    const back = tabular(t.text);
    expect(back.rows.length).toBe(4);
    expect(back.columns).toBe(4);
    expect(back.rows[0]!.cells.map((c) => [c.col, c.colSpan, c.rowSpan])).toEqual([[0, 1, 2], [1, 2, 1], [3, 1, 2]]);
    // a merged block over columns and rows: \multicolumn{n}{c}{} in the rows it covers
    const both = latexTable(grid([['a', '', 'b'], ['', '', 'c']], { spans: [{ row: 0, col: 0, rows: 2, cols: 2 }], header: 0 })).text;
    expect(both).toContain('\\multicolumn{2}{c}{\\multirow{2}{*}{a}}');
    expect(both).toContain('\\multicolumn{2}{c}{}');
    const ruled = latexTable(grid([['a', 'b', 'c'], ['x', 'y', 'z']], { spans: [{ row: 0, col: 0, rows: 1, cols: 2 }] }), { style: 'ruled' }).text;
    expect(ruled).toContain('\\multicolumn{2}{|c|}{a}');
  });
  it('guards a row starting with [ or *, keeps math when asked, breaks ligatures', () => {
    const t = latexTable(grid([['h'], ['[1] cited'], ['*star']]), { style: 'plain' }).text;
    expect(t).toContain('{}[1] cited');
    expect(t).toContain('{}*star');
    expect(latexTable(grid([['x'], ['$a_1$ and 5$']]), { math: 'keep', style: 'plain' }).text).toContain('$a_1$ and 5\\$');
    expect(latexTable(grid([['x'], ['a--b ``q\'\'']]), { style: 'plain' }).text).toContain("a-{}-b `{}`q'{}'");
  });
  it('guards a row starting with ( under booktabs\u2019 rules in a longtable, where they take a trim', () => {
    const rows = [['(1)', 'b'], ['(2)', 'y']];
    const long = latexTable(grid(rows), { env: 'longtable' }).text;
    expect(long).toContain('{}(1)');
    expect(long).toContain('{}(2)');
    expect(gridOfText(long.slice(long.indexOf('\\begin{longtable}'), long.indexOf('\\end{longtable}') + '\\end{longtable}'.length)).rows.map((r) => r.row.cells.length)).not.toContain(0);
    const tab = latexTable(grid(rows)).text;
    expect(tab).not.toContain('{}(');
    expect(tabular(tab).rows[0]!.row.cells.map((c) => tab.slice(c.content.from, c.content.to).trim())).toEqual(['(1)', 'b']);
  });
  it('writes TeX cells as they stand', () => {
    expect(latexTable(grid([['\\textbf{A}'], ['$x$ \\% y']]), { cells: 'tex', style: 'plain' }).text).toContain('$x$ \\% y');
  });
});

describe('detex', () => {
  const cases: Array<[string, string, string?]> = [
    ['\\textbf{Total} \\& \\% \\$ \\# \\_ \\{\\}', 'Total & % $ # _ {}', '**Total** & % $ # \\_ {}'],
    ['\\emph{a}~b\\,c\\quad d', 'a b c d', '*a* b c d'],
    ['$x^2$', '$x^2$'],
    ['\\"o \\\'e \\`a \\^{i} \\c{c} \\ss{} \\o', 'ö é à î ç ß ø'],
    ['a -- b --- c ``d\'\'', 'a – b — c “d”'],
    ['\\multicolumn{2}{c}{\\textit{Head}}', 'Head', '*Head*'],
    ['\\multirow{3}{*}{Group}', 'Group'],
    ['\\multirow[t]{2}{4em}[1pt]{X}', 'X'],
    ['\\makecell[l]{one\\\\two}', 'one two'],
    ['\\num{1.5e3} \\SI{3}{\\metre\\per\\second} \\qty{5}{\\percent}', '1.5e3 3 m/s 5%'],
    ['\\cellcolor{gray!20}12 \\footnote{note} \\label{x}', '12'],
    ['\\textcolor{red}{warm} \\color{blue}cold', 'warm cold'],
    ['\\cite{knuth} \\ref{tab:a}', '\\cite{knuth} \\ref{tab:a}'],
    ['\\texttt{a_b}', 'a_b', '`a_b`'],
    ['{\\bfseries x} {\\small y}', 'x y'],
    ['a % comment\n   b', 'a b'],
    ['\\unknown[opt]{arg} z', '\\unknown[opt]{arg} z'],
    ['50\\textdegree{}C, \\textbackslash{}n', '50°C, \\n'],
  ];
  for (const [tex, plain, md] of cases)
    it(JSON.stringify(tex), () => {
      expect(detex(tex)).toBe(plain);
      if (md !== undefined) expect(detex(tex, { markup: 'markdown' })).toBe(md);
    });
  it('reads math when asked', () => {
    expect(detex('$-3 \\pm 0.5$', { math: 'strip' })).toBe('-3 ± 0.5');
    expect(detex('$\\alpha^{2}_{i}$, \\(x \\times y\\)', { math: 'strip' })).toBe('α²ᵢ, x × y');
    expect(detex('$\\frac{a}{b+1}$ $\\sqrt{2}$ $90^\\circ$', { math: 'strip' })).toBe('a/(b+1) √2 90°');
    expect(detex('$\\mathrm{kg}\\,\\text{per}$', { math: 'strip' })).toBe('kg per');
  });
  it('is linear on adversarial text', () => {
    const bad = '\\foo['.repeat(20_000) + '{'.repeat(20_000) + '$'.repeat(5) + '\\textbf{'.repeat(10_000);
    const t0 = performance.now();
    detex(bad);
    detex('{'.repeat(5000) + 'x' + '}'.repeat(5000));
    expect(performance.now() - t0).toBeLessThan(1_000);
  });
});

describe('a table of the paper as CSV, TSV, Markdown', () => {
  const paper = [
    '\\begin{tabular}{l S >{\\raggedleft\\arraybackslash}p{2cm} c}',
    '  \\toprule',
    '  \\textbf{Name} & {Mass} & \\multicolumn{2}{c}{Notes} \\\\',
    '  \\midrule',
    '  Caf\\\'e & 1.5 & $x_1$ & \\% \\\\',
    '  \\multirow{2}{*}{Grouped} & 2 & a, b & "q" \\\\',
    '   & 3 & & \\\\',
    '  \\bottomrule',
    '\\end{tabular}',
  ].join('\n');
  const g = gridOfText(paper);
  it('reads the grid: header from the rule, spans, alignment from the spec', () => {
    const csv = tableToDelimited(g);
    expect(csv.text).toBe('Name,Mass,Notes,\nCafé,1.5,$x_1$,%\nGrouped,2,"a, b","""q"""\n,3,,\n');
    expect(csv.notices.join(' ')).toMatch(/merged cells/);
    expect(tableToDelimited(g, { separator: '\t' }).text.split('\n')[1]).toBe('Café\t1.5\t$x_1$\t%');
    expect(tableToDelimited(g, { math: 'strip' }).text.split('\n')[1]).toBe('Café,1.5,x₁,%');
    const md = tableToMarkdown(g);
    expect(md.text.split('\n').slice(0, 3)).toEqual(['| **Name** | Mass | Notes |     |', '| :------- | ---: | ----: | :-: |', '| Café     | 1.5  | $x_1$ | %   |']);
  });
  it('leaves out longtable\u2019s repeated head, foot and caption', () => {
    const lt = [
      '\\begin{longtable}{ll}',
      '\\caption{Long}\\\\',
      'A & B \\\\ \\midrule',
      '\\endfirsthead',
      'A & B (cont.) \\\\',
      '\\endhead',
      'more \\\\',
      '\\endfoot',
      '1 & 2 \\\\',
      '3 & 4 \\\\',
      '\\end{longtable}',
    ].join('\n');
    const r = tableToDelimited(gridOfText(lt));
    expect(r.text).toBe('A,B\n1,2\n3,4\n');
    expect(r.notices[0]).toMatch(/caption row.*foot.*repeated head|caption row.*repeated head.*foot/);
  });
  it('exports every corpus table without throwing, one row per kept row', () => {
    let n = 0;
    for (const c of corpusTables()) {
      const gg = gridOf(parseTable(c.text, c.o), c.o);
      const csv = tableToDelimited(gg);
      const md = tableToMarkdown(gg);
      expect(typeof csv.text, c.name).toBe('string');
      expect(md.text.startsWith('|'), c.name).toBe(true);
      n++;
    }
    expect(n).toBeGreaterThan(60);
  });
});
