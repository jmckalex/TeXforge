// Stage 7, widths and layout (docs/25 stage 7), the model:
//
// - lengths read and written in the paper's units, and a unit recommended;
// - column widths set and taken away (p, m, b with the alignment kept; tabularx shares summing to
//   the number of X columns; tblr's Q and X), and the columns chosen to take the line's slack;
// - conversions between environments, fitting to the line, landscape, splitting and joining, and
//   \arraystretch and \tabcolsep, each with its packages as data;
// - tabularray's tables read (keys, selectors, spans) and edited (rows and columns with their
//   selectors renumbered, spans, keys in the table's manner);
// - every edit at every place of the corpus where it applies: the result parses and prints back,
//   its inverse gives the paper back byte for byte, the reverse edit (unfit, out of landscape, join,
//   back to tabular) gives back what it should, and a refusal says why;
// - each paper's layout (how each table is fitted, turned, spaced and may be converted) is its
//   golden file, corpus/tables/<paper>.layout (TABLES_GOLDEN=write rewrites it).
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyReplacements, cellText, chooseXColumns, columnInfo, columnTypesIn, conversions, convertEnvironment, dragColumnWidth, fitChoices, fittedBy, fitToLine, formatLength, gridOf,
  inverseOf, joinTables, landscapeChoice, landscapeOf, makeLandscape, mathAt, metricsOf, normaliseShares, parseLength, parseTable, print, readSelector, recommendUnit, renumberSelector,
  resolveSelector, rowMakersIn, setColumnWidth, setSpacing, setTblrKeys, setXShares, spacingOf, splitTable, TABLE_ENV_TARGETS, tablesIn, tblrKeyValue, tblrMergeDown, tblrMergeRight,
  tblrSetAlignment, tblrSplitCell, unfit, unitOf, unLandscape, writtenWidth, xShares, insertRow, deleteRow, insertColumn, deleteColumn, setCellText,
  cellAlignmentOf, cellColourOf, columnColourOf, mergeRange, placeOf, removeStripes, rowColourOf, setCellAlignment, setCellColour, setColumnColour, setRowColour, setStripes,
  splitMerged, stripesOf, tableColours, setCaption, setRepeatedHead, addNote,
} from '../src/index.ts';
import type { EditResult, Grid, LayoutResult, TableEnv } from '../src/index.ts';
import { CORPUS } from './corpus.ts';

const papers = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.tex')).sort();
const read = (name: string): string => fs.readFileSync(path.join(CORPUS, name), 'utf8');
const grid = (text: string): Grid => gridOf(parseTable(text));
const edit = (text: string, r: EditResult): string => {
  if (!r.ok) throw new Error(r.why);
  return applyReplacements(text, r.replacements);
};
const lay = (doc: string, r: LayoutResult): string => {
  if (!r.ok) throw new Error(r.why);
  return applyReplacements(doc, r.replacements);
};
/** A result's replacements (throws on a refusal). */
const repsOf = (r: LayoutResult | EditResult): { from: number; to: number; insert: string }[] => {
  if (!r.ok) throw new Error(r.why);
  return r.replacements;
};
const paper = (body: string, pre = ''): string => `\\documentclass{article}\n${pre}\\begin{document}\n${body}\n\\end{document}\n`;
const firstTable = (doc: string): ReturnType<typeof tablesIn>[number] => tablesIn(doc)[0]!;
const tableText = (doc: string, i = 0): string => {
  const f = tablesIn(doc)[i]!;
  return doc.slice(f.from, f.to);
};
/** Every cell's text by slot, a covered or spanned slot read as ''. */
const cells = (text: string, o = {}): string[][] => {
  const g = gridOf(parseTable(text, o), o);
  return g.rows.flatMap((r, ri) => (r.cells.some((c) => c.whole) ? [] : [Array.from({ length: g.columns }, (_, c) => (g.slots[ri]?.[c]?.kind === 'cell' ? (cellText(g, ri, c) ?? '').trim() : ''))]));
};
/** Why a stage 7 edit refuses: words from a known list. */
const WHY = /column|spec|longtable|float|tblr|tabular|array|math|key|span|cell|row|rule|caption|position|width|line|box|fitted|table|landscape|head|foot|kill|multicolumn|multirow|S |siunitx|text|environment|number/;

describe('lengths and units', () => {
  it('reads TeX lengths into points', () => {
    expect(parseLength('1in')).toBeCloseTo(72.27, 6);
    expect(parseLength('2.54cm')).toBeCloseTo(72.27, 6);
    expect(parseLength('10mm')).toBeCloseTo(28.4527, 3);
    expect(parseLength('.5\\linewidth')).toBeCloseTo(172.5, 6);
    expect(parseLength('\\linewidth')).toBe(345);
    expect(parseLength('2em')).toBe(20);
    expect(parseLength('3 cm')).toBeCloseTo(85.358, 3);
    expect(parseLength('cm')).toBeNull();
    expect(parseLength('\\dimexpr 1cm\\relax')).toBeNull();
    expect(parseLength('0.4\\textwidth', { linewidth: 200, textwidth: 400, em: 10, ex: 4.3 })).toBeCloseTo(160, 6);
  });
  it('writes widths in a unit and reads them back within its rounding', () => {
    fc.assert(
      fc.property(fc.double({ min: 5, max: 600, noNaN: true }), fc.constantFrom('cm', 'mm', 'in', 'pt', 'em', 'linewidth', 'textwidth' as const), (pt, unit) => {
        const back = writtenWidth(pt, unit as 'cm');
        const step = { cm: 0.005 * 28.4528, mm: 0.05 * 2.84528, in: 0.005 * 72.27, pt: 0.05, em: 0.05 * 10, linewidth: 0.005 * 345, textwidth: 0.005 * 345 }[unit as 'cm'];
        expect(Math.abs(back - pt)).toBeLessThanOrEqual(step + 1e-9);
        expect(unitOf(formatLength(pt, unit as 'cm'))).toBe(unit);
      }),
    );
  });
  it('recommends the unit the table or the paper already uses, else \\linewidth for a table set to the line, else cm', () => {
    expect(recommendUnit('', { spec: 'lp{3in}', env: 'tabular' }).unit).toBe('in');
    expect(recommendUnit('\\begin{tabular}{p{.3\\linewidth}l}', { spec: 'll', env: 'tabular' }).unit).toBe('linewidth');
    expect(recommendUnit('', { spec: 'lX', env: 'tabularx' }).unit).toBe('linewidth');
    expect(recommendUnit('', { spec: 'll', env: 'tabular' })).toEqual({ unit: 'cm', why: expect.stringContaining('centimetres') });
  });
  it("reads the paper's line from its class options", () => {
    expect(metricsOf('\\documentclass{article}').linewidth).toBe(345);
    expect(metricsOf('\\documentclass[12pt]{article}').linewidth).toBe(390);
    expect(metricsOf('\\documentclass[11pt,twocolumn]{article}').linewidth).toBeLessThan(240);
  });
});

describe('column widths', () => {
  const t = '\\begin{tabular}{lcr>{\\bfseries}lp{2cm}m{1cm}}\na & b & c & d & e & f \\\\\n\\end{tabular}';
  it('reads what each column says', () => {
    const tb = parseTable(t);
    expect(columnInfo(tb, 0)).toMatchObject({ kind: 'simple', halign: 'l', width: null });
    expect(columnInfo(tb, 4)).toMatchObject({ kind: 'para', valign: 'p', width: '2cm', halign: 'j' });
    expect(columnInfo(tb, 5)).toMatchObject({ kind: 'para', valign: 'm', width: '1cm' });
    const x = parseTable('\\begin{tabularx}{\\linewidth}{>{\\raggedleft\\arraybackslash\\hsize=1.5\\hsize}X>{\\hsize=.5\\hsize}X}\na&b\\\\\n\\end{tabularx}');
    expect(columnInfo(x, 0)).toMatchObject({ kind: 'X', halign: 'r', share: 1.5 });
    expect(columnInfo(x, 1)).toMatchObject({ kind: 'X', share: 0.5 });
  });
  it('sets a width keeping the alignment, and takes it away again', () => {
    const g = grid(t);
    const want = ['>{\\raggedright\\arraybackslash}p{3cm}', '>{\\centering\\arraybackslash}p{3cm}', '>{\\raggedleft\\arraybackslash}p{3cm}', '>{\\raggedright\\arraybackslash}>{\\bfseries}p{3cm}', 'p{3cm}', 'm{3cm}'];
    for (let c = 0; c < 6; c++) {
      const r = setColumnWidth(g, c, '3cm');
      const out = edit(t, r);
      const g2 = grid(out);
      expect(g2.table.text.slice(g2.table.columns[c]!.entry.span.from, g2.table.columns[c]!.entry.span.to)).toBe(want[c]);
      expect(columnInfo(g2.table, c)!.width).toBe('3cm');
      if (c < 4) {
        expect(r.ok && r.packages).toEqual(['array']);
        expect(edit(out, setColumnWidth(g2, c, null)), `column ${c + 1} back`).toBe(t);
      }
    }
    expect(edit(t, setColumnWidth(g, 0, '3cm', { valign: 'm' }))).toContain('>{\\raggedright\\arraybackslash}m{3cm}');
  });
  it('opens a repeat round the column it sets', () => {
    const r = '\\begin{tabular}{*{3}{c}}\na&b&c\\\\\n\\end{tabular}';
    expect(edit(r, setColumnWidth(grid(r), 1, '2cm'))).toContain('{c>{\\centering\\arraybackslash}p{2cm}c}');
  });
  it('refuses what has no width of its own here', () => {
    const s = '\\begin{tabular}{lS}\na&1\\\\\n\\end{tabular}';
    const r = setColumnWidth(grid(s), 1, '2cm');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toMatch(/table-format/);
  });
  it("keeps tabularx's shares summing to the number of X columns", () => {
    fc.assert(
      fc.property(fc.array(fc.double({ min: 0.01, max: 50, noNaN: true }), { minLength: 1, maxLength: 6 }), (xs) => {
        const n = normaliseShares(xs);
        expect(Math.round(n.reduce((a, b) => a + b, 0) * 100)).toBe(xs.length * 100);
        for (const v of n) expect(v).toBeGreaterThanOrEqual(0.05 - 1e-9);
      }),
    );
    const x = '\\begin{tabularx}{\\linewidth}{lXX}\na&b&c\\\\\n\\end{tabularx}';
    const out = edit(x, setXShares(grid(x), [3, 1]));
    expect(out).toContain('{l>{\\hsize=1.5\\hsize}X>{\\hsize=0.5\\hsize}X}');
    expect(xShares(grid(out)).map((s) => s.share)).toEqual([1.5, 0.5]);
    expect(edit(out, setXShares(grid(out), [1, 1]))).toBe(x);
    // a drag of the first X column to two thirds of the X columns' width
    const d = dragColumnWidth(grid(x), 1, 200, { measures: [{ col: 1, box: 150, content: 138, paragraph: 150 }, { col: 2, box: 150, content: 138, paragraph: 150 }] });
    expect(xShares(grid(edit(x, d))).map((s) => s.share)).toEqual([1.33, 0.67]);
  });
  it('writes tblr widths its way', () => {
    const tb = '\\begin{tblr}{lX[2]Q[c,wd=2cm]p{1cm}}\na&b&c&d\\\\\n\\end{tblr}';
    const g = grid(tb);
    expect(edit(tb, setColumnWidth(g, 0, '3cm'))).toContain('{Q[l,wd=3cm]X[2]');
    expect(edit(tb, setColumnWidth(g, 2, '4cm'))).toContain('Q[c,wd=4cm]');
    expect(edit(tb, setColumnWidth(g, 2, null))).toContain('X[2]cp{1cm}');
    expect(edit(tb, setColumnWidth(g, 3, '2cm'))).toContain('p{2cm}');
    expect(edit(tb, setXShares(g, [3]))).toContain('X[3]');
  });
  it('chooses the columns of running text to take the line, numbers left out', () => {
    const doc = read('wide.tex');
    const [f1, f2] = tablesIn(doc);
    expect(chooseXColumns(gridOf(parseTable(doc.slice(f1!.from, f1!.to))))).toEqual([1, 4]);
    expect(chooseXColumns(gridOf(parseTable(doc.slice(f2!.from, f2!.to))))).toEqual([0]);
  });
});

describe('converting between environments', () => {
  const float = paper(['\\begin{table}[htbp]', '  \\centering', '  \\caption{Things.}\\label{tab:t}', '  \\begin{tabular}{lll}', '    Name & What it is, at some length & N \\\\', '    a & first thing in the list & 1 \\\\', '  \\end{tabular}', '\\end{table}'].join('\n'));
  it('tabular ↔ tabular* exactly', () => {
    const f = firstTable(float);
    const out = lay(float, convertEnvironment(float, f, 'tabular*'));
    expect(tableText(out)).toMatch(/^\\begin\{tabular\*\}\{\\linewidth\}\{@\{\\extracolsep\{\\fill\}\}lll\}/);
    expect(lay(out, convertEnvironment(out, firstTable(out), 'tabular'))).toBe(float);
  });
  it('tabular → tabularx, its text columns X with their alignment kept, and back to p columns of the measured widths', () => {
    const r = convertEnvironment(float, firstTable(float), 'tabularx');
    expect(r.ok && r.needs.map((n) => n.package)).toEqual(['tabularx']);
    const out = lay(float, r);
    expect(tableText(out)).toContain('\\begin{tabularx}{\\linewidth}{l>{\\raggedright\\arraybackslash}Xl}');
    const back = convertEnvironment(out, firstTable(out), 'tabular', { measures: [{ col: 1, box: 180, content: 168, paragraph: 168 }] });
    expect(back.ok && back.notes.join()).toContain('measured');
    expect(tableText(lay(out, back))).toContain('{l>{\\raggedright\\arraybackslash}p{5.9cm}l}');
  });
  it('tabulary ↔ tabularx: L, C, R and J for ragged X columns', () => {
    const y = paper('\\begin{tabulary}{\\linewidth}{LCRJ}\na&b&c&d\\\\\n\\end{tabulary}');
    const x = lay(y, convertEnvironment(y, firstTable(y), 'tabularx'));
    expect(tableText(x)).toContain('{>{\\raggedright\\arraybackslash}X>{\\centering\\arraybackslash}X>{\\raggedleft\\arraybackslash}XX}');
    expect(lay(x, convertEnvironment(x, firstTable(x), 'tabulary'))).toBe(y);
  });
  it('a float becomes a longtable, its caption and label its first row, and back', () => {
    const r = convertEnvironment(float, firstTable(float), 'longtable');
    const out = lay(float, r);
    expect(out).not.toContain('\\begin{table}');
    expect(tableText(out)).toContain('\\begin{longtable}{lll}\n  \\caption{Things.}\\label{tab:t}\\\\\n  Name &');
    expect(r.ok && r.notes.join(' ')).toMatch(/own float/);
    const back = lay(out, convertEnvironment(out, firstTable(out), 'tabular'));
    expect(back.replace('\\begin{table}\n', '\\begin{table}[htbp]\n')).toBe(float);
    // a caption below stays below
    const below = float.replace('  \\caption{Things.}\\label{tab:t}\n', '').replace('  \\end{tabular}\n', '  \\end{tabular}\n  \\caption{Things.}\\label{tab:t}\n');
    const lt = lay(below, convertEnvironment(below, firstTable(below), 'longtable'));
    expect(tableText(lt)).toMatch(/a & first thing in the list & 1 \\\\\n {2}\\caption\{Things\.\}\\label\{tab:t\}\\\\\n\\end\{longtable\}$/);
  });
  it("refuses a longtable's first head, foot and kill rows in a tabular, and a float it cannot leave", () => {
    const doc = read('longtable.tex');
    const r = convertEnvironment(doc, firstTable(doc), 'tabular');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toMatch(/first head/);
    const star = float.replace(/\{table\}/g, '{table*}');
    const s = convertEnvironment(star, firstTable(star), 'longtable');
    expect(!s.ok && s.why).toMatch(/one column wide/);
  });
  it('an array in math: text cells in \\text{…}, math cells unwrapped, and back', () => {
    const doc = paper('\\[\n\\begin{tabular}{lc}\nName & $x^2$ \\\\\n1 & 2 \\\\\n\\end{tabular}\n\\]');
    expect(mathAt(doc, firstTable(doc))).toBe(true);
    const r = convertEnvironment(doc, firstTable(doc), 'array');
    expect(r.ok && r.needs.map((n) => n.package)).toEqual(['amsmath']);
    const out = lay(doc, r);
    expect(tableText(out)).toBe('\\begin{array}{lc}\n\\text{Name} & x^2 \\\\\n1 & 2 \\\\\n\\end{array}');
    const back = lay(out, convertEnvironment(out, firstTable(out), 'tabular'));
    expect(tableText(back)).toBe('\\begin{tabular}{lc}\nName & $x^2$ \\\\\n$1$ & $2$ \\\\\n\\end{tabular}');
    const text = paper('\\begin{tabular}{l}\na\\\\\n\\end{tabular}');
    const no = convertEnvironment(text, firstTable(text), 'array');
    expect(!no.ok && no.why).toMatch(/math/);
  });
  it('tabular ↔ tblr: \\multicolumn and \\multirow as \\SetCell, booktabs rules by its library', () => {
    const doc = paper(['\\begin{tabular}{|l|c|c|}', '\\toprule', '\\multicolumn{2}{|c|}{Both} & x \\\\', '\\cmidrule(lr){1-2}', '\\multirow{2}{*}{Down} & a & 1 \\\\', ' & b & 2 \\\\', '\\bottomrule', '\\end{tabular}'].join('\n'), '\\usepackage{multirow,booktabs}\n');
    const r = convertEnvironment(doc, firstTable(doc), 'tblr');
    expect(r.ok && r.needs.map((n) => n.line)).toEqual(['\\usepackage{tabularray}', '\\UseTblrLibrary{booktabs}']);
    const out = lay(doc, r);
    expect(tableText(out)).toBe(['\\begin{tblr}{|l|c|c|}', '\\toprule', '\\SetCell[c=2]{c} Both & & x \\\\', '\\cmidrule[lr]{1-2}', '\\SetCell[r=2]{} Down & a & 1 \\\\', ' & b & 2 \\\\', '\\bottomrule', '\\end{tblr}'].join('\n'));
    expect(cells(tableText(out))).toEqual(cells(tableText(doc)));
    expect(lay(out, convertEnvironment(out, firstTable(out), 'tabular'))).toBe(doc);
  });
  it('tblr → tabular: rules by key as \\hline and |, spans by key, X columns as tabularx', () => {
    const doc = read('tblr-layout.tex');
    const fs2 = tablesIn(doc);
    const one = lay(doc, convertEnvironment(doc, fs2[0]!, 'tabular'));
    expect(tableText(one)).toBe(['\\begin{tabular}{|l|c|r|}', '    \\hline Name & Kind & Count \\\\', '    \\hline Alder & tree & 12 \\\\', '    \\hline Bramble & shrub & 30 \\\\ \\hline', '  \\end{tabular}'].join('\n'));
    const three = lay(doc, convertEnvironment(doc, fs2[2]!, 'tabular'));
    expect(tableText(three, 2)).toBe('\\begin{tabular}{lll}\n\\hline \\multicolumn{2}{c}{Across} & x \\\\\np & q & r \\\\ \\hline\n\\end{tabular}');
    const four = convertEnvironment(doc, fs2[3]!, 'tabularx');
    expect(tableText(lay(doc, four), 3)).toBe('\\begin{tabularx}{0.9\\linewidth}{>{\\raggedright\\arraybackslash\\hsize=1.33\\hsize}X>{\\hsize=0.67\\hsize}X>{\\raggedleft\\arraybackslash}p{2cm}}\nA wide column that takes two shares of the line & One share & 12 \\\\\n\\end{tabularx}');
    const two = convertEnvironment(doc, fs2[1]!, 'tabular');
    expect(!two.ok && two.why).toMatch(/selector|style|key/);
    const six = convertEnvironment(doc, fs2[5]!, 'tabular');
    expect(!six.ok && six.why).toMatch(/stretch|row/);
  });
  it('lists the conversions with reasons', () => {
    const doc = read('tabulary.tex');
    const list = conversions(doc, firstTable(doc));
    expect(list.map((c) => c.to)).toEqual(TABLE_ENV_TARGETS.filter((e) => e !== 'tabulary'));
    expect(list.find((c) => c.to === 'array')).toMatchObject({ ok: false, why: expect.stringMatching(/paragraph|math/) });
  });
});

describe('fitting to the line', () => {
  const doc = read('wide.tex');
  const f = firstTable(doc);
  it('offers tabularx first, \\resizebox second and discouraged with why, then adjustbox', () => {
    const ch = fitChoices(doc, f);
    expect(ch.map((c) => c.method)).toEqual(['tabularx', 'resizebox', 'adjustbox']);
    expect(ch[0]).toMatchObject({ recommended: true, ok: true });
    expect(ch[1]).toMatchObject({ discouraged: true, ok: true, why: expect.stringMatching(/scales the whole table/) });
  });
  it('tabularx: the text columns X; unfit gives p columns back', () => {
    const out = lay(doc, fitToLine(doc, f, 'tabularx'));
    expect(tableText(out)).toContain('\\begin{tabularx}{\\linewidth}{l>{\\raggedright\\arraybackslash}Xrr>{\\raggedright\\arraybackslash}X}');
    const f2 = firstTable(out);
    expect(fittedBy(out, f2)).toEqual({ method: 'tabularx' });
    const back = lay(out, unfit(out, f2));
    expect(tableText(back)).toMatch(/^\\begin\{tabular\}\{l>\{\\raggedright\\arraybackslash\}p\{[\d.]+cm\}rr>\{\\raggedright\\arraybackslash\}p\{[\d.]+cm\}\}/);
  });
  it('resizebox and adjustbox wrap the table and unwrap it exactly', () => {
    for (const m of ['resizebox', 'adjustbox'] as const) {
      const r = fitToLine(doc, f, m);
      expect(r.ok && r.needs.map((n) => n.package)).toEqual([m === 'resizebox' ? 'graphicx' : 'adjustbox']);
      const out = lay(doc, r);
      expect(out).toContain(m === 'resizebox' ? '  \\resizebox{\\linewidth}{!}{%\n  \\begin{tabular}' : '  \\begin{adjustbox}{max width=\\linewidth}\n  \\begin{tabular}');
      const f2 = firstTable(out);
      expect(fittedBy(out, f2)?.method).toBe(m);
      expect(fitToLine(out, f2, 'tabularx').ok).toBe(false);
      expect(lay(out, unfit(out, f2))).toBe(doc);
    }
  });
  it('a longtable is fitted as an xltabular, never boxed', () => {
    const lt = paper('\\begin{longtable}{ll}\na & some text \\\\\n\\end{longtable}');
    expect(tableText(lay(lt, fitToLine(lt, firstTable(lt), 'tabularx')))).toContain('\\begin{xltabular}{\\linewidth}{l>{\\raggedright\\arraybackslash}X}');
    const r = fitToLine(lt, firstTable(lt), 'resizebox');
    expect(!r.ok && r.why).toMatch(/breaks across pages/);
  });
});

describe('landscape', () => {
  it('follows what the paper loads', () => {
    const f = paper('\\begin{table}\n\\begin{tabular}{l}a\\\\\\end{tabular}\n\\end{table}');
    expect(landscapeChoice(f, firstTable(f)).method).toBe('sidewaystable');
    const l = f.replace('\\begin{document}', '\\usepackage{pdflscape}\n\\begin{document}');
    expect(landscapeChoice(l, firstTable(l))).toMatchObject({ method: 'landscape', package: 'pdflscape' });
    const lt = paper('\\begin{longtable}{l}a\\\\\\end{longtable}');
    expect(landscapeChoice(lt, firstTable(lt))).toMatchObject({ method: 'landscape', package: 'pdflscape' });
  });
  it('sidewaystable and back, landscape and back, exactly', () => {
    const doc = read('landscape.tex');
    const f = tablesIn(doc)[2]!;
    const side = lay(doc, makeLandscape(doc, f));
    expect(side).toContain('\\begin{sidewaystable}[htbp]');
    const f2 = tablesIn(side)[2]!;
    expect(landscapeOf(f2)?.method).toBe('sidewaystable');
    expect(lay(side, unLandscape(side, f2))).toBe(doc);
    const land = lay(doc, makeLandscape(doc, f, 'landscape'));
    expect(land).toContain('\\begin{landscape}\n\\begin{table}[htbp]');
    expect(lay(land, unLandscape(land, tablesIn(land)[2]!))).toBe(doc);
    // the longtable already in landscape comes out
    const out = lay(doc, unLandscape(doc, tablesIn(doc)[1]!));
    expect(out).not.toContain('\\begin{landscape}');
  });
});

describe('splitting and joining', () => {
  const doc = read('wide.tex');
  const f = tablesIn(doc)[1]!;
  it('splits with the key column repeated and "(continued)" under the same number, and joins back', () => {
    const r = splitTable(doc, f, { second: [5, 6, 7, 8] });
    const out = lay(doc, r);
    const [a, b] = [tablesIn(out)[1]!, tablesIn(out)[2]!];
    expect(cells(out.slice(a.from, a.to)).map((row) => row.length)).toEqual([5, 5, 5, 5]);
    expect(cells(out.slice(b.from, b.to))[0]).toEqual(['Instrument', 'May', 'Jun', 'Jul', 'Aug']);
    expect(out).toContain('\\addtocounter{table}{-1}\n  \\caption{Instruments used in the survey. (continued)}\\label{tab:instruments-continued}');
    const j = lay(out, joinTables(out, a, b));
    expect(cells(tableText(j, 1))).toEqual(cells(tableText(doc, 1)));
    expect(tablesIn(j).length).toBe(tablesIn(doc).length);
  });
  it('numbers the two a and b', () => {
    const out = lay(doc, splitTable(doc, f, { captions: 'ab' }));
    expect(out).toContain('\\let\\origthetable\\thetable\\renewcommand{\\thetable}{\\origthetable a}\n  \\caption{Instruments');
    expect(out).toContain('\\label{tab:instrumentsb}');
    const j = lay(out, joinTables(out, tablesIn(out)[1]!, tablesIn(out)[2]!));
    expect(j).not.toContain('origthetable');
  });
});

describe('\\arraystretch and \\tabcolsep', () => {
  it('reads them in the float, and sets them on a line before the table', () => {
    const doc = read('wide.tex');
    const f = tablesIn(doc)[2]!;
    expect(spacingOf(doc, f)).toMatchObject({ arraystretch: { value: '1.3' }, tabcolsep: { value: '4pt' }, group: 'container' });
    const out = lay(doc, setSpacing(doc, f, { arraystretch: '1.1' }));
    expect(out).toContain('\\renewcommand{\\arraystretch}{1.1}');
    const f0 = tablesIn(doc)[0]!;
    const set = lay(doc, setSpacing(doc, f0, { tabcolsep: '3pt' }));
    expect(set).toContain("\\label{tab:sites}\n  \\setlength{\\tabcolsep}{3pt}\n  \\begin{tabular}");
    expect(lay(set, setSpacing(set, tablesIn(set)[0]!, { tabcolsep: null }))).toBe(doc);
  });
  it('groups a bare table so the settings do not leak, and takes the group away with them', () => {
    const doc = read('wide.tex');
    const f = tablesIn(doc)[4]!;
    const out = lay(doc, setSpacing(doc, f, { arraystretch: '1.2' }));
    expect(out).toContain('\\begingroup\n\\renewcommand{\\arraystretch}{1.2}\n\\begin{tabular}{lp{5cm}}');
    expect(out).toContain('\\end{tabular}\n\\endgroup');
    const f2 = tablesIn(out)[4]!;
    expect(spacingOf(out, f2).group).toBe('begingroup');
    expect(lay(out, setSpacing(out, f2, { arraystretch: null }))).toBe(doc);
    // the group the paper wrote stays when a setting is left in it
    const g = tablesIn(doc)[3]!;
    expect(spacingOf(doc, g)).toMatchObject({ arraystretch: { value: '1.5' }, group: 'begingroup' });
  });
  it("sets a tblr's stretch and colsep keys", () => {
    const doc = paper('\\begin{tblr}{colspec={ll}}\na&b\\\\\n\\end{tblr}');
    const out = lay(doc, setSpacing(doc, firstTable(doc), { arraystretch: '1.4', tabcolsep: '2pt' }));
    expect(tableText(out)).toContain('{colspec={ll}, stretch=1.4, colsep=2pt}');
    expect(spacingOf(out, firstTable(out)).tblr).toEqual({ stretch: '1.4', colsep: '2pt' });
  });
});

describe('tblr', () => {
  const tb = ['\\begin{tblr}{', '  colspec = {lcr},', '  cell{2}{1} = {r=2}{},', '  row{1} = {font=\\bfseries},', '  hline{1,3,Z} = {solid},', '}', 'A & B & C \\\\', 'd & e & f \\\\', ' & h & i \\\\', 'j & k & l \\\\', '\\end{tblr}'].join('\n');
  it('reads keys and spans onto the grid', () => {
    const g = grid(tb);
    expect(g.columns).toBe(3);
    expect(g.rows.length).toBe(4);
    expect(g.slots[2]![0]!.kind).toBe('covered');
    expect(g.tblr!.spans).toMatchObject([{ row: 1, col: 0, r: 2, c: 1, source: 'key' }]);
    expect(tblrKeyValue(g.table, 'colspec')?.text).toBe('lcr');
  });
  it('resolves and renumbers selectors', () => {
    const items = readSelector('1,3-4,Z', { from: 0, to: 7 });
    expect(resolveSelector(items, 5).indices).toEqual([1, 3, 4, 5]);
    const ins = renumberSelector('1,3-4,Z', items, 2, 1, 5);
    expect(applyReplacements('1,3-4,Z', ins.reps)).toBe('1,4-5,Z');
    const del = renumberSelector('1,3-4,Z', items, 3, -1, 5);
    expect(applyReplacements('1,3-4,Z', del.reps)).toBe('1,3-3,Z');
  });
  it('inserts and deletes rows and columns with selectors and spans renumbered, exactly undone', () => {
    const g = grid(tb);
    const r1 = edit(tb, insertRow(g, 1));
    expect(r1).toContain('cell{3}{1} = {r=2}{}');
    expect(r1).toContain('row{1} = {font=\\bfseries}');
    expect(r1).toContain('hline{1,4,Z}');
    expect(edit(r1, deleteRow(grid(r1), 1))).toBe(tb);
    const inside = edit(tb, insertRow(g, 2));
    expect(inside).toContain('cell{2}{1} = {r=3}{}');
    const c1 = edit(tb, insertColumn(g, 0));
    expect(c1).toContain('cell{2}{2} = {r=2}{}');
    expect(edit(c1, deleteColumn(grid(c1), 0))).toBe(tb);
    const d = deleteRow(g, 1);
    expect(!d.ok && d.why).toMatch(/span/);
  });
  it('merges, splits and aligns its way, and writes keys in its manner', () => {
    const s = '\\begin{tblr}{colspec={lll}}\na & b & c \\\\\nd & e & f \\\\\n\\end{tblr}';
    const m = edit(s, tblrMergeRight(grid(s), 0, 0));
    expect(m).toContain('\\SetCell[c=2]{} a b &  & c');
    expect(edit(m, tblrSplitCell(grid(m), 0, 0))).toContain('a b &  & c');
    expect(edit(s, tblrMergeDown(grid(s), 0, 1))).toContain('\\SetCell[r=2]{}');
    expect(edit(s, tblrSetAlignment(grid(s), 1, 'c'))).toContain('colspec={lcl}');
    const keys = setTblrKeys(parseTable(tb), [['hlines', ''], ['row', null]]);
    expect(typeof keys).not.toBe('string');
    const out = applyReplacements(tb, keys as never);
    expect(out).toContain('  hlines,\n}');
    expect(edit(tb, setCellText(grid(tb), 0, 1, 'Bee'))).toContain('A & Bee & C');
  });
});

// ---------------------------------------------------------------- the corpus sweep

describe("stage 5's cell edits in a tblr table, in tabularray's manner", () => {
  const T = '\\begin{tblr}{lll}\nHa & Hb & Hc \\\\\n\\hline\nAa & Bb & Cc \\\\\nDd & & Ff \\\\\n\\end{tblr}';
  const back = (text: string, r: EditResult, undo: (g: Grid) => EditResult): string => {
    const t = edit(text, r);
    expect(print(grid(t).table)).toBe(t);
    expect(edit(t, undo(grid(t))), 'and back').toBe(text);
    return t;
  };
  it("aligns a cell by \\SetCell's halign, and back; a span's halign changed; a covered cell and a cell key refused", () => {
    const t = back(T, setCellAlignment(grid(T), 1, 1, 'r'), (g) => setCellAlignment(g, 1, 1, null));
    expect(t).toContain('Aa & \\SetCell{r} Bb & Cc');
    expect(cellAlignmentOf(grid(t), 1, 1)).toEqual({ align: 'r', own: true });
    expect(cellAlignmentOf(grid(T), 1, 1)).toEqual({ align: 'l', own: false });
    // an empty cell: after its blanks, and back
    expect(back(T, setCellAlignment(grid(T), 2, 1, 'c'), (g) => setCellAlignment(g, 2, 1, null))).toContain('Dd & \\SetCell{c} & Ff');
    const span = '\\begin{tblr}{ll}\n\\SetCell[c=2]{c} Both & \\\\\na & b \\\\\n\\end{tblr}';
    expect(edit(span, setCellAlignment(grid(span), 0, 0, 'r'))).toContain('\\SetCell[c=2]{r} Both');
    expect(edit(span, setCellAlignment(grid(span), 0, 0, null))).toContain('\\SetCell[c=2]{} Both');
    const down = '\\begin{tblr}{ll}\n\\SetCell[r=2]{} A & b \\\\\n & c \\\\\n\\end{tblr}';
    const cov = setCellAlignment(grid(down), 1, 0, 'r');
    expect(cov.ok ? '' : cov.why).toMatch(/covered by a span/);
    const keyed = '\\begin{tblr}{colspec={ll}, cell{1}{2}={r}}\na & b \\\\\n\\end{tblr}';
    expect(cellAlignmentOf(grid(keyed), 0, 1)).toEqual({ align: 'r', own: true });
    const k = setCellAlignment(grid(keyed), 0, 1, 'c');
    expect(k.ok ? '' : k.why).toMatch(/cell key/);
  });
  it('colours a cell, a row and a column, and back; a model colour refused', () => {
    const c = back(T, setCellColour(grid(T), [{ row: 1, col: 0 }], 'red!20'), (g) => setCellColour(g, [{ row: 1, col: 0 }], null));
    expect(c).toContain('\\SetCell{bg=red!20} Aa');
    expect(cellColourOf(grid(c), 1, 0)).toMatchObject({ colour: 'red!20' });
    // with an alignment there: one \SetCell, each key taken away alone
    const a = edit(T, setCellAlignment(grid(T), 1, 0, 'r'));
    const ac = back(a, setCellColour(grid(a), [{ row: 1, col: 0 }], 'red!20'), (g) => setCellColour(g, [{ row: 1, col: 0 }], null));
    expect(ac).toContain('\\SetCell{r,bg=red!20} Aa');
    expect(edit(ac, setCellAlignment(grid(ac), 1, 0, null))).toContain('\\SetCell{bg=red!20} Aa');
    const r = back(T, setRowColour(grid(T), [2], 'blue!15'), (g) => setRowColour(g, [2], null));
    expect(r).toContain('\\SetRow{bg=blue!15} Dd');
    expect(rowColourOf(grid(r), 2)).toMatchObject({ colour: 'blue!15' });
    const styled = '\\begin{tblr}{ll}\n\\SetRow{font=\\bfseries} a & b \\\\\n\\end{tblr}';
    expect(back(styled, setRowColour(grid(styled), [0], 'gray!10'), (g) => setRowColour(g, [0], null))).toContain('\\SetRow{font=\\bfseries,bg=gray!10} a');
    // a column spec alone becomes keys, and comes back
    const k = back(T, setColumnColour(grid(T), [0, 2], 'green!15'), (g) => setColumnColour(g, [0, 2], null));
    expect(k).toContain('\\begin{tblr}{colspec={lll}, column{1}={bg=green!15}, column{3}={bg=green!15}}');
    expect(columnColourOf(grid(k), 2)).toBe('green!15');
    expect(tableColours(grid(k))).toEqual(['green!15']);
    // keys a line each, in that manner
    const lines = '\\begin{tblr}{\n  colspec = {ll},\n  hlines,\n}\na & b \\\\\n\\end{tblr}';
    expect(back(lines, setColumnColour(grid(lines), [1], 'blue!10'), (g) => setColumnColour(g, [1], null))).toContain('  hlines,\n  column{2} = {bg=blue!10},\n}');
    const many = '\\begin{tblr}{colspec={ll}, column{1,2}={bg=red}}\na & b \\\\\n\\end{tblr}';
    const m = setColumnColour(grid(many), [0], null);
    expect(m.ok ? '' : m.why).toMatch(/several columns/);
    for (const r of [setCellColour(grid(T), [{ row: 0, col: 0 }], { model: 'RGB', spec: '255,0,0' }), setRowColour(grid(T), [0], { model: 'HTML', spec: 'FF0000' })]) expect(r.ok ? '' : r.why).toMatch(/\\definecolor/);
  });
  it('stripes the body by row{odd…}/row{even…} keys from its first row, and back', () => {
    const doc = paper(T, '\\usepackage{tabularray}\n');
    const p = placeOf(doc, tablesIn(doc)[0]!);
    expect(stripesOf(p)).toBeNull();
    const t = lay(doc, setStripes(p) as LayoutResult);
    expect(tableText(t)).toContain('\\begin{tblr}{colspec={lll}, row{odd[2]}={bg=gray!10}}');
    const q = placeOf(t, tablesIn(t)[0]!);
    expect(stripesOf(q)).toMatchObject({ own: true, odd: 'gray!10', even: '' });
    expect(lay(t, removeStripes(q) as LayoutResult)).toBe(doc);
    // the first body row shaded, two colours
    expect(tableText(lay(doc, setStripes(p, { first: 'shaded' }) as LayoutResult))).toContain('row{even}={bg=gray!10}');
    expect(tableText(lay(doc, setStripes(p, { start: 1, odd: 'red!10', even: 'blue!10' }) as LayoutResult))).toContain('row{odd}={bg=red!10}, row{even}={bg=blue!10}');
  });
  it('merges a range by \\SetCell[r=…,c=…], the texts joined, and splits it back', () => {
    const t = edit(T, mergeRange(grid(T), { top: 1, left: 0, bottom: 2, right: 1 }));
    // the covered cells stay in the source, emptied
    expect(t).toContain('\\SetCell[r=2,c=2]{} Aa Bb Dd &  & Cc \\\\\n & & Ff');
    const g = grid(t);
    expect([g.rows[1]!.cells[0]!.rowSpan, g.rows[1]!.cells[0]!.colSpan]).toEqual([2, 2]);
    expect(edit(t, splitMerged(g, 1, 0))).toContain('\nAa Bb Dd &  & Cc');
    // only the first cell had text: byte for byte
    const e = '\\begin{tblr}{ll}\nA & \\\\\n & \\\\\n\\end{tblr}';
    const m = edit(e, mergeRange(grid(e), { top: 0, left: 0, bottom: 1, right: 1 }));
    expect(m).toContain('\\SetCell[r=2,c=2]{} A');
    expect(edit(m, splitMerged(grid(m), 0, 0))).toBe(e);
    const across = mergeRange(grid(m), { top: 0, left: 1, bottom: 1, right: 1 });
    expect(across.ok ? '' : across.why).toMatch(/merged cell/);
  });
  it('says why for what stays in the later stage: longtblr captions and heads, tabularray notes', () => {
    const doc = paper('\\begin{longtblr}[caption={A long one.}]{ll}\na & b \\\\\n\\end{longtblr}\n\n\\begin{tblr}{ll}\na & b \\\\\nc & d \\\\\n\\end{tblr}', '\\usepackage{tabularray}\n');
    const [lt, tb] = tablesIn(doc).map((f) => placeOf(doc, f));
    const c = setCaption(lt!, 'New.');
    expect(c.ok ? '' : c.why).toMatch(/outer spec/);
    const h = setRepeatedHead(lt!.grid);
    expect(h.ok ? '' : h.why).toMatch(/rowhead/);
    const n = addNote(tb!, 1, 1, 'A note.');
    expect(n.ok ? '' : n.why).toMatch(/talltblr/);
  });
});

describe('stage 7 edits over the corpus', () => {
  for (const name of papers) {
    const doc = read(name);
    const o = { types: columnTypesIn(doc), rowMakers: rowMakersIn(doc) };
    const found = tablesIn(doc);
    const check = (label: string, r: LayoutResult, then?: (out: string) => void, more = 0): void => {
      if (!r.ok) {
        expect(r.why, label).toMatch(WHY);
        return;
      }
      const out = applyReplacements(doc, r.replacements);
      expect(applyReplacements(out, inverseOf(doc, r.replacements)), `${label}: undone`).toBe(doc);
      expect(tablesIn(out).length, `${label}: the tables`).toBe(found.length + (out === doc ? 0 : more));
      for (const f of tablesIn(out)) if (f.kind === 'environment') expect(print(parseTable(out.slice(f.from, f.to), o)), `${label}: prints back`).toBe(out.slice(f.from, f.to));
      then?.(out);
    };
    it(`${name}: conversions, each undone, cells kept, tabular ↔ tabular* and ↔ tblr and ↔ longtable back`, () => {
      found.forEach((f, i) => {
        if (f.kind !== 'environment' || f.inDefinition || !f.closed) return;
        const text = doc.slice(f.from, f.to);
        const env = parseTable(text, o).env;
        for (const to of TABLE_ENV_TARGETS) {
          check(`table ${i + 1} → ${to}`, convertEnvironment(doc, f, to as TableEnv, o), (out) => {
            const f2 = tablesIn(out)[i]!;
            const t2 = out.slice(f2.from, f2.to);
            if (to !== 'array' && env !== 'array' && env !== to) expect(cells(t2, o), `table ${i + 1} → ${to}: the cells`).toEqual(cells(text, o));
            if (env === 'tabular' && (to === 'tabular*' || to === 'tblr')) {
              // back: the same cells; the same text when the spec is letters and rules and the rows end in \\
              const back = convertEnvironment(out, f2, 'tabular', o);
              expect(back.ok, `table ${i + 1} → ${to} → back`).toBe(true);
              const b = applyReplacements(out, repsOf(back));
              expect(cells(tableText(b, i), o), `table ${i + 1} → ${to} → back: the cells`).toEqual(cells(text, o));
              const plain = /^\\begin\{tabular\}\{[lcr|\s]*\}/.test(text) && !/tabularnewline|\\multirow\[|\\multirow\{[^}]*\}\{(?!\*\})/.test(text);
              if (plain) expect(b, `table ${i + 1} → ${to} → back`).toBe(doc);
            }
            if (env === 'tabular' && to === 'longtable' && parseTable(text, o).posArg === null) {
              const back = convertEnvironment(out, f2, 'tabular', o);
              if (back.ok) {
                const b = applyReplacements(out, back.replacements);
                expect(tableText(b, i).replace(/\s+/g, ' '), `table ${i + 1} → longtable → back`).toBe(text.replace(/\s+/g, ' '));
              }
            }
          });
        }
      });
    });
    it(`${name}: fits, landscape, splits, spacing and widths, each undone, and each reversed`, () => {
      found.forEach((f, i) => {
        if (f.kind !== 'environment' || f.inDefinition || !f.closed) return;
        const text = doc.slice(f.from, f.to);
        for (const m of ['tabularx', 'resizebox', 'adjustbox'] as const)
          check(`table ${i + 1} fitted by ${m}`, fitToLine(doc, f, m, o), (out) => {
            if (out === doc) return;
            const f2 = tablesIn(out)[i]!;
            expect(fittedBy(out, f2)?.method, `table ${i + 1} fitted by ${m}`).toBe(m);
            const u = unfit(out, f2, o);
            expect(u.ok, `table ${i + 1} unfitted`).toBe(true);
            if (m !== 'tabularx') expect(applyReplacements(out, repsOf(u)), `table ${i + 1} unboxed`).toBe(doc);
          });
        check(`table ${i + 1} in landscape`, makeLandscape(doc, f), (out) => {
          if (out === doc) return;
          const u = unLandscape(out, tablesIn(out)[i]!);
          expect(u.ok && applyReplacements(out, u.replacements), `table ${i + 1} out of landscape`).toBe(doc);
        });
        check(`table ${i + 1} split`, splitTable(doc, f, o), (out) => {
          const ts = tablesIn(out);
          const j = joinTables(out, ts[i]!, ts[i + 1]!, o);
          if (!j.ok) {
            expect(j.why).toMatch(/span|key/);
            return;
          }
          const back = applyReplacements(out, j.replacements);
          expect(tablesIn(back).length).toBe(found.length);
          if (gridOf(parseTable(text, o), o).rows.every((r) => r.cells.every((c) => c.colSpan === 1 && c.rowSpan === 1))) expect(cells(tableText(back, i), o), `table ${i + 1} split and joined`).toEqual(cells(text, o));
        }, 1);
        const had = spacingOf(doc, f);
        check(`table ${i + 1} spaced`, setSpacing(doc, f, { arraystretch: '1.3', tabcolsep: '4pt' }), (out) => {
          const f2 = tablesIn(out)[i]!;
          const sp = spacingOf(out, f2);
          expect(sp.tblr ? sp.tblr.stretch : sp.arraystretch?.value, `table ${i + 1} spacing read back`).toBe('1.3');
          const u = setSpacing(out, f2, { arraystretch: null, tabcolsep: null });
          const back = applyReplacements(out, repsOf(u));
          const sp3 = spacingOf(back, tablesIn(back)[i]!);
          expect([sp3.arraystretch, sp3.tabcolsep, sp3.tblr?.stretch ?? null, sp3.tblr?.colsep ?? null]).toEqual([null, null, null, null]);
          if (!had.arraystretch && !had.tabcolsep && !had.tblr) expect(back, `table ${i + 1} spacing taken away`).toBe(doc);
        });
        const g = gridOf(parseTable(text, o), o);
        for (let c = 0; c < g.columns; c++) {
          const r = setColumnWidth(g, c, '3cm');
          if (!r.ok) {
            expect(r.why).toMatch(WHY);
            continue;
          }
          const out = applyReplacements(text, r.replacements);
          expect(print(parseTable(out, o))).toBe(out);
          const g2 = gridOf(parseTable(out, o), o);
          expect(columnInfo(g2.table, c)?.width, `table ${i + 1} column ${c + 1} width`).toBe('3cm');
          expect(cells(out, o)).toEqual(cells(text, o));
          const info = columnInfo(g.table, c)!;
          if (info.kind === 'simple' && !g.table.tblr && !g.table.columns[c]!.repeats.length) expect(applyReplacements(out, repsOf(setColumnWidth(g2, c, null))), `table ${i + 1} column ${c + 1} back`).toBe(text);
        }
      });
    });
  }
});

// ---------------------------------------------------------------- goldens

/** A paper's layout: each table's fit, landscape, spacing, columns and the conversions open to it. */
function layoutReport(doc: string): string {
  const o = { types: columnTypesIn(doc), rowMakers: rowMakersIn(doc) };
  const out: string[] = [];
  tablesIn(doc).forEach((f, i) => {
    if (f.kind !== 'environment' || f.inDefinition || !f.closed) {
      out.push(`table ${i + 1} (line ${f.line}): ${f.kind === 'generated' ? 'generated' : f.inDefinition ? 'in a definition' : 'not closed'}`);
      return;
    }
    const t = parseTable(doc.slice(f.from, f.to), o);
    const g = gridOf(t, o);
    out.push(`table ${i + 1} (line ${f.line}): ${t.env}${f.float ? ` in ${f.float.env}` : ''}`);
    const fit = fittedBy(doc, f);
    const land = landscapeOf(f);
    const sp = spacingOf(doc, f);
    out.push(`  fitted: ${fit ? fit.method : 'no'}; landscape: ${land ? land.method : 'no'} (else ${landscapeChoice(doc, f).method}); spacing: ${sp.tblr ? `stretch=${sp.tblr.stretch ?? '-'} colsep=${sp.tblr.colsep ?? '-'}` : `arraystretch=${sp.arraystretch?.value ?? '-'} tabcolsep=${sp.tabcolsep?.value ?? '-'} group=${sp.group ?? '-'}`}`);
    const cols = t.columns.map((_, c) => {
      const x = columnInfo(t, c)!;
      return `${x.letter}:${x.kind}${x.halign ? `/${x.halign}` : ''}${x.width ? `/${x.width}` : ''}${x.share !== 1 ? `/×${x.share}` : ''}`;
    });
    out.push(`  columns: ${cols.join(' ') || '-'}; text columns: ${g.uncounted ? '-' : chooseXColumns(g).map((c) => c + 1).join(',') || '-'}`);
    for (const c of conversions(doc, f, o)) out.push(`  → ${c.to}: ${c.ok ? 'yes' : `no, ${c.why}`}`);
    const fits = fitChoices(doc, f, o).map((c) => `${c.method} ${c.ok ? 'yes' : `no (${c.refusal})`}`);
    out.push(`  fit: ${fits.join('; ')}`);
  });
  return `${out.join('\n')}\n`;
}

describe('the corpus: layouts', () => {
  const golden = process.env.TABLES_GOLDEN === 'write';
  for (const name of papers)
    it(`${name}: the layout is the golden file's`, () => {
      const got = layoutReport(read(name));
      const file = path.join(CORPUS, name.replace(/\.tex$/, '.layout'));
      if (golden) fs.writeFileSync(file, got);
      expect(got).toBe(fs.readFileSync(file, 'utf8'));
    });
});
