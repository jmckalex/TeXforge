// Stage 6's edits on hand-made tables: what each writes, exactly; dcolumn's columns and forms; the
// siunitx options; rounding, signs, uncertainties, units and computed rows in each kind of column.
import { describe, expect, it } from 'vitest';
import { analyzeColumn, formatText, headerRowsOf, parseFormat } from '../src/columns.ts';
import { addComputedColumn, addComputedRow, LABELS, recognizeComputed, statisticsOfLabel, updateComputed } from '../src/computed.ts';
import { convertColumn, toDColumn, toSColumn, toTextColumn } from '../src/convert.ts';
import { dcolumnIn, dIssues, dPlacesFor, suggestAlignment } from '../src/dcolumn.ts';
import { applyReplacements, columnTypesIn, gridOfText } from '../src/index.ts';
import type { EditResult, Grid } from '../src/index.ts';
import type { NumbersEdit } from '../src/convert.ts';
import type { NumbersResult } from '../src/numedit.ts';
import { roundColumn, setSignStyle, setUncertaintyStyle, unitToCells, unitToHeader } from '../src/numedit.ts';
import { fitTableFormat, setSOptions, setSRounding, siunitxIn } from '../src/siunitx.ts';

const g = (t: string, doc = ''): Grid => gridOfText(t, { types: columnTypesIn(doc) });
const run = (t: string, r: EditResult | NumbersEdit | NumbersResult): string => {
  if (!r.ok) throw new Error(r.why);
  return applyReplacements(t, r.replacements);
};
const tab = (spec: string, ...rows: string[]): string => `\\begin{tabular}{${spec}}\n${rows.map((r) => `${r} \\\\`).join('\n')}\n\\end{tabular}`;
const booktabs = (spec: string, head: string, ...rows: string[]): string => `\\begin{tabular}{${spec}}\n\\toprule\n${head} \\\\\n\\midrule\n${rows.map((r) => `${r} \\\\`).join('\n')}\n\\bottomrule\n\\end{tabular}`;

describe('columns of numbers', () => {
  it('finds the header, the format and the cells to brace', () => {
    const t = booktabs('lr', 'Item & Price', 'A & \\$1,234.50', 'B & --', 'C & \\$12.00');
    const a = analyzeColumn(g(t), 1);
    expect(headerRowsOf(g(t))).toBe(1);
    expect(a.numeric).toBe(true);
    expect(formatText(a.format!)).toBe('{\\$}4.2');
    expect(a.braces).toEqual([0, 2]);
    expect(a.manner.group).toBe(',');
  });
  it('writes and reads table-format', () => {
    for (const f of ['3.2', '-1.3', '{\\$}4.2', '2.1{\\%}', '<1.3', '1.2(2)', '-1.2e-1', '{(}-4.3{***}']) expect(formatText(parseFormat(f)!)).toBe(f);
  });
  it('tells standard errors under coefficients from negatives in parentheses', () => {
    const se = tab('lc', 'Age & 0.123***', ' & (0.031)', 'Income & -0.045', ' & (0.028)');
    expect(analyzeColumn(g(se), 1).parens).toBe('plain');
    const acc = tab('lr', 'Sales & 12,400', 'Returns & (850)', 'Costs & (7,320)');
    expect(analyzeColumn(g(acc), 1).parens).toBe('negative');
  });
});

describe('to S and back', () => {
  it('writes the S column and braces the text', () => {
    const t = booktabs('lr', 'Item & Price', 'A & \\$1,234.50', 'B & --', 'C & $-$\\$12.00');
    const r = toSColumn(g(t), 1);
    expect(r.ok && r.needs).toEqual(['siunitx']);
    expect(run(t, r)).toBe(booktabs('lS[table-format={\\$}-4.2, group-separator={,}, group-minimum-digits=4]', 'Item & {Price}', 'A & \\$1234.50', 'B & {--}', 'C & -\\$12.00'));
  });
  it('keeps a decimal comma, separate uncertainties, explicit plus signs with options', () => {
    expect(run(tab('lr', 'a & 3,14', 'b & 2,5'), toSColumn(g(tab('lr', 'a & 3,14', 'b & 2,5')), 1))).toContain('output-decimal-marker={,}');
    const pm = tab('lr', 'a & 1.23 $\\pm$ 0.04', 'b & 2.5 $\\pm$ 0.1');
    expect(run(pm, toSColumn(g(pm), 1))).toBe(tab('lS[table-format=1.2(1), uncertainty-mode=separate]', 'a & 1.23 \\pm 0.04', 'b & 2.5 \\pm 0.1'));
    expect(run(pm, toSColumn(g(pm), 1, { version: 2 }))).toContain('separate-uncertainty');
    expect(run(tab('lr', 'a & +1.5', 'b & -2.0'), toSColumn(g(tab('lr', 'a & +1.5', 'b & -2.0')), 1))).toContain('retain-explicit-plus');
  });
  it('braces a unit that would be read as part of the number', () => {
    const t = tab('lr', 'a & 1.2 eV', 'b & 3.5 eV');
    expect(run(t, toSColumn(g(t), 1))).toBe(tab('lS[table-format=1.1{ eV}]', 'a & 1.2{ eV}', 'b & 3.5{ eV}'));
  });
  it('comes back to text with the look the options gave', () => {
    const t = tab('lS[table-format=-1.3, output-decimal-marker={,}]', '{x} & -0.125', '{y} & 1.5');
    const r = toTextColumn(g(t), 1);
    expect(run(t, r)).toBe(tab('lr', '{x} & $-$0,125', '{y} & 1,5'));
    expect(run(t, toTextColumn(g(t), 1, { letter: 'c', sign: 'textminus' }))).toBe(tab('lc', '{x} & \\textminus 0,125', '{y} & 1,5'));
  });
  it('refuses what it cannot rewrite', () => {
    expect(toSColumn(g(tab('ll', 'a & b')), 1).ok).toBe(false);
    expect(toSColumn(g(tab('lS', 'a & 1')), 1).ok).toBe(false);
  });
});

describe('dcolumn', () => {
  const doc = '\\usepackage{dcolumn}\n\\newcolumntype{d}[1]{D{.}{.}{#1}}\n';
  it('reads D columns, directly and through the document\'s column type', () => {
    const t = tab('lD{.}{\\cdot}{3.2}d{1.2}D{,}{,}{-1}', 'a & 1.5 & 0.25 & 3,1');
    const grid = g(t, doc);
    const k1 = analyzeColumn(grid, 1, { types: columnTypesIn(doc) }).kind;
    expect(k1).toMatchObject({ kind: 'D', input: '.', output: '\\cdot', places: { kind: 'both', left: 3, right: 2 } });
    expect(analyzeColumn(grid, 2, { types: columnTypesIn(doc) }).kind).toMatchObject({ kind: 'D', viaType: 'd', places: { kind: 'both', left: 1, right: 2 } });
    const k3 = analyzeColumn(grid, 3, { types: columnTypesIn(doc) });
    expect(k3.kind).toMatchObject({ kind: 'D', input: ',', places: { kind: 'centre' } });
    expect(k3.decimal).toBe(',');
    expect(dcolumnIn(doc)).toEqual({ loaded: true, types: [{ letter: 'd', input: '.', output: '.' }] });
  });
  it('counts places from the data: digits on both sides, -1 with exponents', () => {
    expect(dPlacesFor(parseFormat('3.2')!)).toBe('3.2');
    expect(dPlacesFor(parseFormat('-2.3')!)).toBe('3.3');
    expect(dPlacesFor(parseFormat('1.2(2)')!)).toBe('1.6');
    expect(dPlacesFor(parseFormat('1.2e-1')!)).toBe('-1');
    expect(dPlacesFor(parseFormat('2.1{\\%}')!)).toBe('2.3');
  });
  it('writes numbers as dcolumn sets them, and text in \\multicolumn', () => {
    const t = booktabs('lr', 'Item & Value', 'a & $-$1.50', 'b & 1.23 $\\pm$ 0.04', 'c & \\textbf{0.95}', 'd & 1,234.5', 'e & 12.5\\,cm', 'f & n/a');
    const r = toDColumn(g(t), 1);
    expect(r.ok && r.needs).toEqual(['dcolumn']);
    expect(run(t, r)).toBe(booktabs('lD{.}{.}{5.5}', 'Item & \\multicolumn{1}{c}{Value}', 'a & -1.50', 'b & 1.23(4)', 'c & \\mathbf{0}.\\mathbf{95}', 'd & 1{,}234.5', 'e & 12.5\\mbox{\\,cm}', 'f & \\multicolumn{1}{c}{n/a}'));
    const e = tab('lr', 'a & 1.2e-3', 'b & 2.5e2');
    expect(run(e, toDColumn(g(e), 1))).toBe(tab('lD{.}{.}{-1}', 'a & 1.2\\times 10^{-3}', 'b & 2.5\\times 10^{2}'));
  });
  it('uses the document\'s own column type', () => {
    const t = tab('lr', 'a & 1.25', 'b & 10.5');
    expect(run(t, toDColumn(g(t, doc), 1, { types: columnTypesIn(doc) }))).toBe(tab('ld{2.2}', 'a & 1.25', 'b & 10.5'));
  });
  it('converts D to S and back, the separators and the header manner with them', () => {
    const t = booktabs('lD{.}{\\cdot}{3.2}', 'Run & \\multicolumn{1}{c}{Time}', '1 & 12.50', '2 & 101.25');
    const s = run(t, convertColumn(g(t), 1, 'S'));
    expect(s).toBe(booktabs('lS[table-format=3.2, output-decimal-marker={\\cdot}]', 'Run & {Time}', '1 & 12.50', '2 & 101.25'));
    expect(run(s, convertColumn(g(s), 1, 'D'))).toBe(t);
    const c = booktabs('lD{,}{,}{2}', 'Ort & \\multicolumn{1}{c}{Regen}', 'Bern & 1012,40');
    const cs = run(c, convertColumn(g(c), 1, 'S'));
    expect(cs).toContain('S[table-format=4.2, output-decimal-marker={,}]');
    expect(run(cs, convertColumn(g(cs), 1, 'D'))).toBe(booktabs('lD{,}{,}{4.2}', 'Ort & \\multicolumn{1}{c}{Regen}', 'Bern & 1012,40'));
  });
  it('converts D back to text', () => {
    const t = booktabs('lD{.}{.}{2}', 'Item & \\multicolumn{1}{c}{Weight}', 'Salt & -1.20', 'Sugar & 12.25', 'Pepper & \\multicolumn{1}{c}{---}');
    expect(run(t, toTextColumn(g(t), 1))).toBe(booktabs('lr', 'Item & Weight', 'Salt & $-$1.20', 'Sugar & 12.25', 'Pepper & ---'));
  });
  it('reports the cells a D column would set wrongly', () => {
    const t = booktabs('lD{.}{.}{2}', 'Item & Weight', 'a & $-$1.20', 'b & 1.2 \\pm 0.1', 'c & --');
    const issues = dIssues(analyzeColumn(g(t), 1));
    expect(issues.map((x) => x.row)).toEqual([0, 1, 2, 3]);
    expect(issues[1]!.why).toMatch(/\$/);
    expect(issues[2]!.why).toMatch(/second separator/);
  });
  it('suggests the package the paper loads, else siunitx', () => {
    expect(suggestAlignment('\\usepackage{dcolumn}').package).toBe('dcolumn');
    expect(suggestAlignment('\\usepackage{booktabs,siunitx}').package).toBe('siunitx');
    expect(suggestAlignment('\\usepackage{siunitx}\\usepackage{dcolumn}').package).toBe('siunitx');
    expect(suggestAlignment('\\usepackage{booktabs}').package).toBe('siunitx');
  });
  it('rounds, normalises signs and adds computed rows in D columns as dcolumn sets them', () => {
    const t = booktabs('lD{.}{.}{2.3}', 'x & \\multicolumn{1}{c}{v}', 'a & 1.234', 'b & -0.125', 'c & $-$2.500');
    // a sign as math's minus; places refitted after rounding
    expect(run(t, setSignStyle(g(t), 1, 'ascii'))).toBe(booktabs('lD{.}{.}{2.3}', 'x & \\multicolumn{1}{c}{v}', 'a & 1.234', 'b & -0.125', 'c & -2.500'));
    expect(setSignStyle(g(t), 1, 'math').ok).toBe(false);
    expect(run(t, roundColumn(g(t), 1, { mode: 'places', precision: 1 }))).toBe(booktabs('lD{.}{.}{2.1}', 'x & \\multicolumn{1}{c}{v}', 'a & 1.2', 'b & -0.1', 'c & $-$2.5'));
    const u = booktabs('lD{.}{.}{1.5}', 'x & \\multicolumn{1}{c}{v}', 'a & 1.23(4)');
    expect(setUncertaintyStyle(g(u), 1, 'separate').ok).toBe(false);
    const s = booktabs('lD{.}{.}{2.2}', 'x & \\multicolumn{1}{c}{v}', 'a & 1.50', 'b & -3.25');
    expect(run(s, addComputedRow(g(s), 'sum'))).toBe(booktabs('lD{.}{.}{2.2}', 'x & \\multicolumn{1}{c}{v}', 'a & 1.50', 'b & -3.25', '\\midrule\nTotal & -1.75'));
  });
});

describe('siunitx options', () => {
  it('knows the version and the names', () => {
    expect(siunitxIn('\\usepackage{siunitx}')).toEqual({ loaded: true, version: 3, names: 'v3' });
    expect(siunitxIn('\\usepackage{siunitx}[=v2] \\SI{3}{\\metre}')).toEqual({ loaded: true, version: 2, names: 'v2' });
    expect(siunitxIn('no').loaded).toBe(false);
  });
  it('sets keys in the list\'s own manner', () => {
    const t = tab('lS[table-format=1.2,round-mode=places]', 'a & 1.25');
    expect(run(t, setSOptions(g(t), 1, { 'round-precision': '1' }))).toContain('S[table-format=1.2,round-mode=places,round-precision=1]');
    expect(run(t, setSOptions(g(t), 1, { 'round-mode': null }))).toContain('S[table-format=1.2]');
    expect(run(t, setSOptions(g(t), 1, { 'table-format': null }))).toContain('S[round-mode=places]');
    expect(run(t, setSOptions(g(t), 1, { 'table-format': null, 'round-mode': null }))).toContain('{lS}');
    const b = tab('lS', 'a & 1.25');
    expect(run(b, setSOptions(g(b), 1, { 'table-format': '1.2' }))).toContain('{lS[table-format=1.2]}');
    const sp = tab('lS[table-format = 1.2]', 'a & 1.25');
    expect(run(sp, setSOptions(g(sp), 1, { 'round-mode': 'figures' }))).toContain('S[table-format = 1.2, round-mode = figures]');
  });
  it('fits table-format to the numbers', () => {
    const t = tab('lS[table-format=1.1]', 'a & -12.345', 'b & 3.5');
    expect(run(t, fitTableFormat(g(t), 1))).toContain('S[table-format=-2.3]');
  });
  it('sets and takes away rounding as options', () => {
    const t = tab('lS[table-format=2.3]', 'a & 12.345', 'b & 3.5');
    const r = run(t, setSRounding(g(t), 1, { mode: 'places', precision: 1 }));
    expect(r).toContain('S[table-format=2.1, round-mode=places, round-precision=1]');
    expect(run(r, setSRounding(g(r), 1, null))).toBe(t);
  });
});

describe('rounding as text', () => {
  it('keeps each cell\'s manner', () => {
    const t = tab('lr', 'a & 1,234.567', 'b & $-$0.125', 'c & .125', 'd & 12.5\\%', 'e & 2.0');
    expect(run(t, roundColumn(g(t), 1, { mode: 'places', precision: 2 }))).toBe(tab('lr', 'a & 1,234.57', 'b & $-$0.13', 'c & .13', 'd & 12.50\\%', 'e & 2.00'));
    expect(run(t, roundColumn(g(t), 1, { mode: 'places', precision: 2, pad: false }))).toBe(tab('lr', 'a & 1,234.57', 'b & $-$0.13', 'c & .13', 'd & 12.5\\%', 'e & 2.0'));
    expect(run(t, roundColumn(g(t), 1, { mode: 'figures', precision: 2 }))).toBe(tab('lr', 'a & 1,200', 'b & $-$0.13', 'c & .13', 'd & 13\\%', 'e & 2.0'));
  });
  it('rounds half to even when asked', () => {
    const t = tab('lr', 'a & 0.125', 'b & 0.135');
    expect(run(t, roundColumn(g(t), 1, { mode: 'places', precision: 2, half: 'even' }))).toBe(tab('lr', 'a & 0.12', 'b & 0.14'));
  });
  it('rounds to the uncertainty', () => {
    const t = tab('lr', 'a & 1.234(56)', 'b & 9.87 $\\pm$ 0.123');
    expect(run(t, roundColumn(g(t), 1, { mode: 'uncertainty', precision: 1 }))).toBe(tab('lr', 'a & 1.23(6)', 'b & 9.9 $\\pm$ 0.1'));
  });
  it('rounds a selection only', () => {
    const t = tab('lr', 'a & 1.234', 'b & 5.678');
    expect(run(t, roundColumn(g(t), 1, { mode: 'places', precision: 1 }, { rows: [1] }))).toBe(tab('lr', 'a & 1.234', 'b & 5.7'));
  });
  it('rounds an S column as options by default, as text when asked, refitting table-format', () => {
    const t = tab('lS[table-format=1.3]', '{a} & 1.234', '{b} & 5.678');
    expect(run(t, roundColumn(g(t), 1, { mode: 'places', precision: 1 }))).toContain('S[table-format=1.1, round-mode=places, round-precision=1]');
    expect(run(t, roundColumn(g(t), 1, { mode: 'places', precision: 1 }, { how: 'text' }))).toBe(tab('lS[table-format=1.1]', '{a} & 1.2', '{b} & 5.7'));
  });
});

describe('signs and uncertainties', () => {
  it('writes one sign style across a column', () => {
    const t = tab('lr', 'a & -1.5', 'b & $-$2.0', 'c & \\textminus 3.5', 'd & (4.0)', 'e & 5.0');
    expect(run(t, setSignStyle(g(t), 1, 'math'))).toBe(tab('lr', 'a & $-$1.5', 'b & $-$2.0', 'c & $-$3.5', 'd & $-$4.0', 'e & 5.0'));
    expect(run(t, setSignStyle(g(t), 1, 'inmath'))).toBe(tab('lr', 'a & $-1.5$', 'b & $-2.0$', 'c & $-3.5$', 'd & $-4.0$', 'e & 5.0'));
    expect(run(t, setSignStyle(g(t), 1, 'paren'))).toBe(tab('lr', 'a & (1.5)', 'b & (2.0)', 'c & (3.5)', 'd & (4.0)', 'e & 5.0'));
  });
  it('writes bracketed negatives in an S column as an option', () => {
    const t = tab('lS[table-format=-1.1]', 'a & -1.5', 'b & 2.0');
    expect(run(t, setSignStyle(g(t), 1, 'paren'))).toContain('S[table-format=-1.1, bracket-negative-numbers]');
    expect(setSignStyle(g(t), 1, 'math').ok).toBe(false);
  });
  it('writes uncertainties compact or separate', () => {
    const t = tab('lr', 'a & 1.23(4)', 'b & 2.5(12)');
    const sep = run(t, setUncertaintyStyle(g(t), 1, 'separate'));
    expect(sep).toBe(tab('lr', 'a & 1.23 $\\pm$ 0.04', 'b & 2.5 $\\pm$ 1.2'));
    expect(run(sep, setUncertaintyStyle(g(sep), 1, 'compact'))).toBe(t);
    const pad = tab('lr', 'a & 1.2 $\\pm$ 0.05');
    expect(run(pad, setUncertaintyStyle(g(pad), 1, 'compact'))).toBe(tab('lr', 'a & 1.20(5)'));
    const s = tab('lS[table-format=1.2(2)]', 'a & 1.23(4)');
    expect(run(s, setUncertaintyStyle(g(s), 1, 'separate'))).toBe(tab('lS[table-format=1.2(1), uncertainty-mode=separate]', 'a & 1.23 \\pm 0.04'));
  });
});

describe('units', () => {
  it('moves a unit into the header and back', () => {
    const t = booktabs('lr', 'Sample & Length', 'A & 12.4\\,cm', 'B & 9.8\\,cm');
    const h = unitToHeader(g(t), 1);
    const head = run(t, h);
    expect(head).toBe(booktabs('lr', 'Sample & Length / cm', 'A & 12.4', 'B & 9.8'));
    expect(run(head, unitToCells(g(head), 1))).toBe(t);
    expect(run(t, unitToHeader(g(t), 1, { style: 'paren', macro: 'unit' }))).toBe(booktabs('lr', 'Sample & Length (\\unit{cm})', 'A & 12.4', 'B & 9.8'));
  });
  it('moves percentages and currencies', () => {
    const t = booktabs('lr', 'Answer & Share', 'Yes & 45.5\\%', 'No & 54.5\\%');
    expect(run(t, unitToHeader(g(t), 1, { style: 'paren' }))).toBe(booktabs('lr', 'Answer & Share (\\%)', 'Yes & 45.5', 'No & 54.5'));
    const m = booktabs('lr', 'Item & Price', 'A & \\$12.50', 'B & \\$3.00');
    const mh = run(m, unitToHeader(g(m), 1));
    expect(mh).toBe(booktabs('lr', 'Item & Price / \\$', 'A & 12.50', 'B & 3.00'));
    expect(run(mh, unitToCells(g(mh), 1))).toBe(m);
  });
  it('writes the unit in each kind of column', () => {
    const s = booktabs('lS[table-format=2.1]', '{Sample} & {Length / cm}', 'A & 12.4');
    expect(run(s, unitToCells(g(s), 1))).toBe(booktabs('lS[table-format=2.1{\\,cm}]', '{Sample} & {Length}', 'A & 12.4{\\,cm}'));
    const d = booktabs('lD{.}{.}{2.1}', 'Sample & \\multicolumn{1}{c}{Length (cm)}', 'A & 12.4');
    expect(run(d, unitToCells(g(d), 1))).toBe(booktabs('lD{.}{.}{2.3}', 'Sample & \\multicolumn{1}{c}{Length}', 'A & 12.4\\mbox{\\,cm}'));
  });
  it('refuses columns whose numbers do not share a unit', () => {
    expect(unitToHeader(g(tab('lr', 'a & 1\\,cm', 'b & 2\\,mm')), 1).ok).toBe(false);
    expect(unitToHeader(g(tab('lr', 'a & 1\\,cm', 'b & 2')), 1).ok).toBe(false);
  });
});

describe('computed rows and columns', () => {
  it('knows labels in several languages and with markup', () => {
    expect(statisticsOfLabel('\\textbf{Total}:')).toEqual(['sum']);
    expect(statisticsOfLabel('Gesamt')).toEqual(['sum']);
    expect(statisticsOfLabel('Moyenne')).toEqual(['mean']);
    expect(statisticsOfLabel('Overall')).toEqual(['sum', 'mean']);
    expect(statisticsOfLabel('{Median}')).toEqual(['median']);
    expect(statisticsOfLabel('Observations')).toEqual(['count']);
    expect(statisticsOfLabel('Net')).toEqual([]);
    expect(LABELS.sum).toContain('total');
  });
  it('adds a row in each column\'s manner, with a rule', () => {
    const t = booktabs('lrrr', 'Region & Sales & Change & Share', 'North & \\$1,250.00 & $-$1.5 & 40.0\\%', 'South & \\$980.25 & 2.25 & 60.0\\%');
    expect(run(t, addComputedRow(g(t), 'sum'))).toBe(booktabs('lrrr', 'Region & Sales & Change & Share', 'North & \\$1,250.00 & $-$1.5 & 40.0\\%', 'South & \\$980.25 & 2.25 & 60.0\\%', '\\midrule\nTotal & \\$2,230.25 & 0.75 & 100.0\\%'));
    expect(run(t, addComputedRow(g(t), 'mean', { rule: 'none', label: 'Average' }))).toBe(booktabs('lrrr', 'Region & Sales & Change & Share', 'North & \\$1,250.00 & $-$1.5 & 40.0\\%', 'South & \\$980.25 & 2.25 & 60.0\\%', 'Average & \\$1,115.13 & 0.38 & 50.0\\%'));
    const neg = booktabs('lr', 'a & b', 'x & $-$3.5', 'y & 1.0');
    expect(run(neg, addComputedRow(g(neg), 'min', { rule: 'none' }))).toContain('Min & $-$3.5');
  });
  it('writes bare minus signs in an S column', () => {
    const t = booktabs('lS[table-format=-1.1]', '{a} & {b}', 'x & -3.5', 'y & 1.0');
    expect(run(t, addComputedRow(g(t), 'sum', { rule: 'none' }))).toContain('Total & -2.5');
  });
  it('recognises computed rows, over the whole body or the block since a rule', () => {
    const t = `\\begin{tabular}{lr}\n\\toprule\nItem & Amount \\\\\n\\midrule\na & 1.50 \\\\\nb & 2.25 \\\\\n\\midrule\nSubtotal & 3.75 \\\\\nc & 4.00 \\\\\n\\midrule\nTotal & 7.75 \\\\\n\\bottomrule\n\\end{tabular}`;
    const found = recognizeComputed(g(t));
    expect(found.rows.map((r) => [r.row, r.statistic, r.cells[0]!.over])).toEqual([[3, 'sum', [1, 2]], [5, 'sum', [1, 2, 4]]]);
    const m = booktabs('lr', 'City & Rain', 'Lyon & 832.5', 'Brest & 1210.0', 'Mean & 1021.3');
    expect(recognizeComputed(g(m)).rows).toHaveLength(1);
    const wrong = booktabs('lr', 'City & Rain', 'Lyon & 832.5', 'Brest & 1210.0', 'Mean & 1021.4');
    expect(recognizeComputed(g(wrong)).rows).toHaveLength(0);
  });
  it('updates a computed row after the numbers change', () => {
    const t = booktabs('lr', 'Item & Amount', 'a & 1.50', 'b & 2.25', 'Total & 3.75');
    const found = recognizeComputed(g(t));
    const changed = t.replace('2.25', '2.75');
    expect(run(changed, updateComputed(g(changed), found))).toBe(t.replace('2.25', '2.75').replace('3.75', '4.25'));
    const neg = t.replace('2.25', '$-$3.00');
    expect(run(neg, updateComputed(g(neg), found))).toContain('Total & $-$1.50');
  });
  it('adds a computed column with the spec of the columns it computes over', () => {
    const t = booktabs('lS[table-format=1.1]S[table-format=1.1]', '{Run} & {A} & {B}', '1 & 1.5 & 2.5', '2 & 3.0 & 4.5');
    const r = run(t, addComputedColumn(g(t), 'sum'));
    expect(r).toBe(booktabs('lS[table-format=1.1]S[table-format=1.1]S[table-format=1.1]', '{Run} & {A} & {B} & {Total}', '1 & 1.5 & 2.5 & 4.0', '2 & 3.0 & 4.5 & 7.5'));
    expect(recognizeComputed(g(r)).columns.map((c) => [c.col, c.statistic, c.over])).toEqual([[3, 'sum', [1, 2]]]);
  });
});
