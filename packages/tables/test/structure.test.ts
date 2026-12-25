// Stage 5 and 8's edits (docs/25 §4) on hand-made tables and over the corpus (corpus/tables):
//
// - every result parses and prints back byte for byte;
// - an edit with an inverse has it: merged with empty cells and split, a cell aligned and given
//   back its column's alignment, rows or columns inserted and deleted or moved and moved back, a
//   head repeated and taken away, cells turned or styled and back, colours and stripes set and
//   taken away, a note added and removed, a caption moved and moved back, give the text back byte
//   for byte;
// - an edit changes only what it means: the cells it does not touch keep their text;
// - refusals say why, in words from a known list.
import fs from 'node:fs';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  addNote, analyzeColumn, applyReplacements, bodyNumbers, captionOf, cellAlignmentOf, cellColourOf, cellMath, cellText, cellTextProblem, columnColourOf, columnTypesIn, deleteColumns, deleteRows, diagonalOf, extentOf, firstBodyRow, gridOf, headerCells, insertColumns,
  insertRows, labelRename, longtableParts, mergeRange, missingPackages, moveCaption, moveColumns, moveRows, notesOf, parseTable, placeAt, placeOf, print, removeCaption, removeDiagonal, removeFoot, removeNote, removeRepeatedHead,
  removeStripes, renumberNotes, rotateCells, rotationOf, rowColourOf, rowMakersIn, setAlignments, setCaption, setCellAlignment, setCellAlignments, setCellColour, setCells, setColumnColour, setContinuedCaption, setContinuedFoot, setDiagonal,
  setLabel, setMathText, setNoteText, setRepeatedHead, setRowColour, setStripes, splitMerged, stripesOf, styleCells, tablesIn, unrotateCells, unstyleCells, mannerOf, LONG_TABLES, NOTE_TABLES, mathSpans, loadedPackages,
} from '../src/index.ts';
import type { EditResult, Grid, Place } from '../src/index.ts';
import { CORPUS, corpusTables } from './corpus.ts';
import type { Case } from './corpus.ts';
import { tables } from './generated.ts';

const grid = (text: string, o: Case['o'] = {}): Grid => gridOf(parseTable(text, o), o);
const apply = (text: string, r: EditResult): string => {
  if (!r.ok) throw new Error(r.why);
  return applyReplacements(text, r.replacements);
};
const editable = (g: Grid): boolean => !g.uncounted && g.rows.every((r) => r.shown === null) && g.table.begin !== null;
const texts = (g: Grid): string[][] => g.rows.map((_, r) => Array.from({ length: g.columns }, (_, c) => cellText(g, r, c) ?? '∅'));
const roundTrip = (text: string, o: Case['o'] = {}): Grid => {
  const g = grid(text, o);
  expect(print(g.table)).toBe(text);
  return g;
};
const at = (doc: string, needle: string, k = 0): Place => {
  let i = -1;
  for (let n = 0; n <= k; n++) i = doc.indexOf(needle, i + 1);
  return placeAt(doc, i + 1)!;
};

/** Words a refusal of these edits uses. */
const WHY =
  /multirow|multicolumn|cmidrule|cline|rule|section|caption|row|column|cell|short|span|shown|verb|line break|breaks|S column|every column|vanish|partial|doubled|merged|range|nothing|longtable|head|foot|label|float|threeparttable|box|note|table|spec|width|paragraph|X column|angle|diagonal|math|lines|by hand|order|style|small capitals|\\thead|tablenotes|S |number|stripes|colour|own|first|last|item|key/;

/** Every closed table environment of the corpus as a place in its paper. */
function corpusPlaces(): Array<{ name: string; paper: string; index: number }> {
  const out: Array<{ name: string; paper: string; index: number }> = [];
  for (const f of fs.readdirSync(CORPUS).filter((x) => x.endsWith('.tex')).sort()) {
    const paper = fs.readFileSync(path.join(CORPUS, f), 'utf8');
    tablesIn(paper).forEach((t, i) => {
      if (t.kind === 'environment' && !t.inDefinition && t.closed) out.push({ name: `${f} table ${i + 1} (line ${t.line})`, paper, index: i });
    });
  }
  return out;
}
const optionsOf = (paper: string): Case['o'] => ({ types: columnTypesIn(paper), rowMakers: rowMakersIn(paper) });
const placeIn = (paper: string, index: number): Place => placeOf(paper, tablesIn(paper)[index]!, optionsOf(paper));

// ---------------------------------------------------------------- merging and splitting

const RULED = `\\begin{tabular}{|l|c|r|}
\\hline
a & b & c \\\\
\\hline
d & e & f \\\\
\\hline
g & h & i \\\\
\\hline
\\end{tabular}`;

const BOOK = `\\begin{tabular}{lcc}
\\toprule
Name & A & B \\\\
\\midrule
x & 1 & 2 \\\\
\\midrule[0.8pt]
  & 3 & 4 \\\\
\\bottomrule
\\end{tabular}`;

describe('merging over rows and both ways', () => {
  it('merges both ways across a full rule, cutting it round the cell', () => {
    const out = apply(RULED, mergeRange(grid(RULED), { top: 0, left: 0, bottom: 1, right: 1 }));
    expect(out).toContain('\\multicolumn{2}{|l|}{\\multirow{2}{*}{a b d e}} & c \\\\\n\\cline{3-3}\n\\multicolumn{2}{|l|}{} & f \\\\');
    const g = roundTrip(out);
    expect(g.slots[1]![1]!.kind).toBe('covered');
    const e = extentOf(g.rows[0]!.cells[0]!);
    expect(e).toMatchObject({ top: 0, bottom: 1, left: 0, right: 1 });
    expect(mergeRange(grid(RULED), { top: 0, left: 0, bottom: 1, right: 1 }).ok && mergeRange(grid(RULED), { top: 0, left: 0, bottom: 1, right: 1 })).toMatchObject({ packages: ['multirow'] });
  });
  it('splits back, joining the rule', () => {
    const out = apply(RULED, mergeRange(grid(RULED), { top: 0, left: 0, bottom: 1, right: 1 }));
    expect(apply(out, splitMerged(grid(out), 1, 1))).toBe(RULED.replace('a & b & c', 'a b d e & & c').replace('d & e & f', '& & f'));
    expect(apply(out, splitMerged(grid(out), 0, 0, { rules: 'keep' }))).toContain('\\cline{3-3}');
  });
  it('merges a middle column down: the rule becomes two partial rules', () => {
    const out = apply(RULED, mergeRange(grid(RULED), { top: 0, left: 1, bottom: 1, right: 1 }));
    expect(out).toContain('a & \\multirow{2}{*}{b e} & c \\\\\n\\cline{1-1}\\cline{3-3}\n');
    expect(apply(out, splitMerged(grid(out), 1, 1))).toBe(RULED.replace('a & b & c', 'a & b e & c').replace('d & e & f', 'd & & f'));
  });
  it('turns \\midrule into \\cmidrule with its width, and back exactly when the cells below were empty', () => {
    const out = apply(BOOK, mergeRange(grid(BOOK), { top: 1, left: 0, bottom: 2, right: 0 }));
    expect(out).toContain('\\multirow{2}{*}{x} & 1 & 2 \\\\\n\\cmidrule[0.8pt]{2-3}\n  & 3 & 4');
    expect(apply(out, splitMerged(grid(out), 2, 0))).toBe(BOOK);
  });
  it('anchors at the bottom with a negative count', () => {
    const out = apply(BOOK, mergeRange(grid(BOOK), { top: 1, left: 0, bottom: 2, right: 0 }, { anchor: 'bottom' }));
    expect(out).toContain('\\multirow{-2}{*}{x} & 3 & 4');
    const g = roundTrip(out);
    expect(g.slots[1]![0]!.kind).toBe('covered');
    expect(apply(out, splitMerged(g, 1, 0))).toContain('\\midrule[0.8pt]\n');
  });
  it('merges across columns only, with the boundary rules of the range', () => {
    const out = apply(RULED, mergeRange(grid(RULED), { top: 2, left: 1, bottom: 2, right: 2 }));
    expect(out).toContain('g & \\multicolumn{2}{c|}{h i} \\\\');
    expect(packagesOf(mergeRange(grid(RULED), { top: 2, left: 1, bottom: 2, right: 2 }))).toEqual([]);
  });
  it('keeps the column decorations (a math column stays math)', () => {
    const t = '\\begin{tabular}{>{$}c<{$}>{$}c<{$}}\na & b \\\\\nc & d \\\\\n\\end{tabular}';
    expect(apply(t, mergeRange(grid(t), { top: 0, left: 0, bottom: 0, right: 1 }))).toContain('\\multicolumn{2}{>{$}c<{$}}{a b}');
  });
  it('refuses what would break', () => {
    const why = (t: string, r: { top: number; left: number; bottom: number; right: number }): string => {
      const e = mergeRange(grid(t), r);
      expect(e.ok).toBe(false);
      return e.ok ? '' : e.why;
    };
    expect(why(RULED, { top: 0, left: 0, bottom: 1, right: 2 })).toMatch(/vanish/);
    expect(why('\\begin{tabular}{ll}\na & \\verb|x| \\\\\n\\end{tabular}', { top: 0, left: 0, bottom: 0, right: 1 })).toMatch(/verb/);
    expect(why('\\begin{tabular}{ll}\na & b \\\\\n\\hline\\hline\nc & d \\\\\n\\end{tabular}', { top: 0, left: 0, bottom: 1, right: 0 })).toMatch(/doubled/);
    expect(why('\\begin{tabular}{lS}\na & 1 \\\\\nc & 2 \\\\\n\\end{tabular}', { top: 0, left: 1, bottom: 1, right: 1 })).toMatch(/S column/);
    const merged = apply(RULED, mergeRange(grid(RULED), { top: 0, left: 0, bottom: 0, right: 1 }));
    expect(why(merged, { top: 0, left: 1, bottom: 1, right: 2 })).toMatch(/reaches out/);
  });
  it('takes a math column’s formulas into a text cell as $…$, and refuses text into a math column', () => {
    const types = columnTypesIn('\\newcolumntype{L}{>{$}l<{$}}');
    const t = '\\begin{tabular}{lL}\na & x^2 \\\\\nb & y \\\\\n\\end{tabular}';
    expect(apply(t, mergeRange(grid(t, { types }), { top: 0, left: 0, bottom: 0, right: 1 }, { types }))).toContain('\\multicolumn{2}{l}{a $x^2$}');
    expect(apply(t, mergeRange(grid(t, { types }), { top: 0, left: 1, bottom: 1, right: 1 }, { types }))).toContain('\\multirow{2}{*}{$x^2 y$}');
    const u = '\\begin{tabular}{Ll}\nx^2 & a \\\\\n\\end{tabular}';
    expect(mergeRange(grid(u, { types }), { top: 0, left: 0, bottom: 0, right: 1 }, { types })).toMatchObject({ ok: false });
    expect(apply(u, setCellAlignment(grid(u, { types }), 0, 0, 'r', { types }))).toContain('\\multicolumn{1}{>{$}r<{$}}{x^2}');
  });
  it('merges a 1×1 range not at all', () => expect(mergeRange(grid(RULED), { top: 0, left: 0, bottom: 0, right: 0 }).ok).toBe(false));
});

const packagesOf = (r: EditResult): string[] => (r.ok ? (r.packages ?? []) : ['refused']);

describe("a cell's own alignment", () => {
  it('wraps a cell in \\multicolumn{1}, repeating the boundary rules, and takes it off again', () => {
    const out = apply(RULED, setCellAlignment(grid(RULED), 1, 0, 'r'));
    expect(out).toContain('\\multicolumn{1}{|r|}{d} & e & f');
    expect(cellAlignmentOf(grid(out), 1, 0)).toEqual({ align: 'r', own: true });
    expect(apply(out, setCellAlignment(grid(out), 1, 0, null))).toBe(RULED);
    const c = apply(out, setCellAlignment(grid(out), 1, 0, 'c'));
    expect(c).toContain('\\multicolumn{1}{|c|}{d}');
  });
  it('keeps a paragraph column’s width', () => {
    const t = '\\begin{tabular}{p{2cm}l}\na & b \\\\\n\\end{tabular}';
    const r = setCellAlignment(grid(t), 0, 0, 'c');
    expect(apply(t, r)).toContain('\\multicolumn{1}{>{\\centering\\arraybackslash}p{2cm}}{a}');
    expect(packagesOf(r)).toEqual(['array']);
  });
  it('refuses an X column', () => {
    const t = '\\begin{tabularx}{\\linewidth}{Xl}\na & b \\\\\n\\end{tabularx}';
    expect(setCellAlignment(grid(t), 0, 0, 'c')).toMatchObject({ ok: false });
  });
});

describe('several rows and columns at once', () => {
  const T = '\\begin{tabular}{lll}\n\\hline\na & b & c \\\\\nd & e & f \\\\\ng & h & i \\\\\n\\hline\n\\end{tabular}';
  it('inserts and deletes rows', () => {
    const out = apply(T, insertRows(grid(T), 1, 2, { rows: [['x', 'y', 'z']] }));
    expect(texts(grid(out)).map((r) => r.join(','))).toEqual(['a,b,c', 'x,y,z', ',,', 'd,e,f', 'g,h,i']);
    expect(apply(out, deleteRows(grid(out), 1, 2))).toBe(T);
  });
  it('inserts and deletes columns', () => {
    const out = apply(T, insertColumns(grid(T), 1, 2));
    expect(grid(out).columns).toBe(5);
    expect(apply(out, deleteColumns(grid(out), 2, 1))).toBe(T);
  });
  it('moves a block of rows and back', () => {
    const out = apply(T, moveRows(grid(T), 0, 1, 1));
    expect(texts(grid(out)).map((r) => r[0])).toEqual(['g', 'a', 'd']);
    expect(apply(out, moveRows(grid(out), 1, 2, 0))).toBe(T);
  });
  it('moves a block of columns and back', () => {
    const out = apply(T, moveColumns(grid(T), 1, 2, 0));
    expect(texts(grid(out))[0]).toEqual(['b', 'c', 'a']);
    expect(apply(out, moveColumns(grid(out), 0, 1, 1))).toBe(T);
  });
  it('aligns several columns and several cells', () => {
    const out = apply(T, setAlignments(grid(T), [0, 2], 'r'));
    expect(out).toContain('{rlr}');
    const cells = apply(T, setCellAlignments(grid(T), [{ row: 0, col: 0 }, { row: 1, col: 1 }], 'c'));
    expect(cells).toContain('\\multicolumn{1}{c}{a}');
    expect(apply(cells, setCellAlignments(grid(cells), [{ row: 0, col: 0 }, { row: 1, col: 1 }], null))).toBe(T);
  });
});

// ---------------------------------------------------------------- longtable

const LONG = `\\begin{longtable}{lrl}
\\caption{Stations.}\\label{tab:st}\\\\
\\toprule
Station & Height & Region \\\\
\\midrule
Arnfeld & 412 & east \\\\
Birkhain & 388 & east \\\\
\\bottomrule
\\end{longtable}`;

describe('longtable heads and feet', () => {
  it('repeats the head with a continued caption, and takes it away', () => {
    const out = apply(LONG, setRepeatedHead(grid(LONG)));
    expect(out).toContain('\\midrule\n\\endfirsthead\n\\caption[]{(continued)}\\\\\n\\toprule\nStation & Height & Region \\\\\n\\midrule\n\\endhead\nArnfeld');
    const g = roundTrip(out);
    const parts = longtableParts(g);
    expect(parts.markers.map((m) => m.kind)).toEqual(['endfirsthead', 'endhead']);
    expect(parts.sections.head.length).toBe(2);
    expect(apply(out, removeRepeatedHead(g))).toBe(LONG);
    expect(setRepeatedHead(g)).toMatchObject({ ok: false });
  });
  it('changes and removes the continued caption', () => {
    const out = apply(LONG, setRepeatedHead(grid(LONG)));
    const c = apply(out, setContinuedCaption(grid(out), 'Stations (cont.)'));
    expect(c).toContain('\\caption[]{Stations (cont.)}\\\\');
    expect(apply(c, setContinuedCaption(grid(c), null))).not.toContain('cont.');
  });
  it('adds a continued foot and takes it away', () => {
    const out = apply(LONG, setContinuedFoot(grid(LONG)));
    expect(out).toContain('\\midrule\n\\multicolumn{3}{r}{\\emph{continued on the next page}} \\\\\n\\endfoot\n\\endlastfoot\n');
    expect(apply(out, removeFoot(grid(out)))).toBe(LONG);
  });
  it('without a caption, a continued line or none', () => {
    const t = '\\begin{longtable}{ll}\n\\hline\nA & B \\\\\n\\hline\na & b \\\\\n\\end{longtable}';
    const line = apply(t, setRepeatedHead(grid(t)));
    expect(line).toContain('\\endfirsthead\n\\multicolumn{2}{l}{\\emph{(continued)}} \\\\\n');
    const none = apply(t, setRepeatedHead(grid(t), { continued: 'none' }));
    expect(none).toBe(t.replace('\\hline\na & b', '\\hline\n\\endhead\na & b'));
    expect(apply(none, removeRepeatedHead(grid(none)))).toBe(t);
  });
  it('refuses a tabular and a label in the head', () => {
    expect(setRepeatedHead(grid(RULED))).toMatchObject({ ok: false });
    const t = LONG.replace('Station & Height', 'Station\\label{x} & Height');
    expect(setRepeatedHead(grid(t))).toMatchObject({ ok: false });
  });
});

// ---------------------------------------------------------------- headers

const HEAD = `\\begin{tabular}{l>{$}c<{$}S}
\\toprule
Item & x & {Mass} \\\\
\\midrule
a & \\alpha & 1.5 \\\\
\\bottomrule
\\end{tabular}`;

describe('turned, diagonal and styled headers', () => {
  const g = grid(HEAD);
  const hc = headerCells(g);
  it('finds the header cells', () => expect(hc).toEqual([{ row: 0, col: 0 }, { row: 0, col: 1 }, { row: 0, col: 2 }]));
  it('turns them (math in $…$, inside an S column’s braces) and back', () => {
    const r = rotateCells(g, hc);
    const out = apply(HEAD, r);
    expect(out).toContain('\\rotatebox{90}{Item} & \\rotatebox{90}{$x$} & {\\rotatebox{90}{Mass}}');
    expect(packagesOf(r)).toEqual(['graphicx']);
    expect(rotationOf(out, out.indexOf('\\rotatebox'), out.indexOf(' & '))).toMatchObject({ via: 'rotatebox', angle: '90' });
    expect(apply(out, unrotateCells(grid(out), hc))).toBe(HEAD);
    expect(apply(out, rotateCells(grid(out), hc))).toBe(out);
  });
  it('uses makecell’s \\rothead where the paper does', () => {
    const r = rotateCells(g, hc.slice(0, 1), { preamble: '\\usepackage{makecell}\\settowidth\\rotheadsize{Height}\\newcommand\\x{\\rothead{a}}' });
    expect(apply(HEAD, r)).toContain('\\rothead{Item}');
    expect(packagesOf(r)).toEqual(['makecell', 'rotating']);
  });
  it('splits a cell by a diagonal and back', () => {
    const out = apply(HEAD, setDiagonal(g, 0, 0, 'Item', 'Var'));
    expect(out).toContain('\\diagbox{Item}{Var} & x');
    const d = diagonalOf(out, out.indexOf('\\diagbox'), out.indexOf(' & x'));
    expect(d).toMatchObject({ via: 'diagbox', below: 'Item', above: 'Var' });
    expect(apply(out, removeDiagonal(grid(out), 0, 0, 'Item'))).toBe(HEAD);
    expect(apply(HEAD, setDiagonal(g, 0, 0, 'a', 'b', { via: 'diaghead' }))).toContain('\\diaghead{');
  });
  it('sets a style (\\mathbf in math) with its restore, and takes it off', () => {
    const r = styleCells(g, hc, 'bold');
    const out = apply(HEAD, r);
    expect(out).toContain('\\textbf{Item} & \\mathbf{x} & {\\textbf{Mass}}');
    expect(apply(out, setCells(grid(out), r.ok ? r.restore! : []))).toBe(HEAD);
    expect(apply(out, unstyleCells(grid(out), hc))).toBe(HEAD);
    expect(styleCells(g, hc, 'smallcaps')).toMatchObject({ ok: false });
    expect(apply(HEAD, styleCells(g, hc.slice(0, 1), 'smallcaps'))).toContain('\\textsc{Item}');
  });
  it('follows the table’s declarations', () => {
    const t = HEAD.replace('a & \\alpha', '{\\bfseries a} & \\alpha').replace('\\midrule', '\\midrule\n{\\bfseries x} & y & 1 \\\\');
    expect(apply(t, styleCells(grid(t), [{ row: 0, col: 0 }], 'bold'))).toContain('\\bfseries Item &');
  });
  it('styles inside a turn', () => {
    const out = apply(HEAD, rotateCells(g, hc));
    const st = apply(out, styleCells(grid(out), hc, 'bold'));
    expect(st).toContain('\\rotatebox{90}{\\textbf{Item}} & \\rotatebox{90}{$\\mathbf{x}$}');
    expect(apply(st, unstyleCells(grid(st), hc))).toBe(out);
    expect(apply(st, unrotateCells(grid(st), hc))).toContain('\\textbf{Item} & \\mathbf{x}');
  });
});

// ---------------------------------------------------------------- colours

const DOC = (table: string, around = true): string =>
  `\\documentclass{article}\n\\usepackage{booktabs}\n\\begin{document}\n${around ? '\\begin{table}\n  \\centering\n  \\caption{Some numbers.}\n  \\label{tab:x}\n  ' : ''}${around ? table.replace(/\n/g, '\n  ') : table}\n${around ? '\\end{table}\n' : ''}\\end{document}\n`;

describe('colours', () => {
  it('stripes the body and takes the stripes away', () => {
    const doc = DOC(BOOK);
    const p = at(doc, '\\begin{tabular}');
    expect(firstBodyRow(p.grid)).toBe(2);
    const r = setStripes(p);
    const out = apply(doc, r);
    expect(out).toContain('  \\rowcolors{2}{gray!10}{}\n  \\begin{tabular}');
    expect(packagesOf(r)).toEqual(['xcolor']);
    const s = stripesOf(at(out, '\\begin{tabular}'));
    expect(s).toMatchObject({ start: 2, odd: 'gray!10', even: '', own: true });
    expect(apply(out, setStripes(at(out, '\\begin{tabular}'), { first: 'shaded' }))).toContain('\\rowcolors{2}{}{gray!10}');
    expect(apply(out, removeStripes(at(out, '\\begin{tabular}')))).toBe(doc);
  });
  it('notes stripes outside any group', () => {
    const doc = DOC(BOOK, false);
    const r = setStripes(at(doc, '\\begin{tabular}'));
    expect(r.ok && r.notes!.join(' ')).toMatch(/tables after/);
  });
  it('colours cells, rows and columns and takes the colours away', () => {
    const g = grid(BOOK);
    const cells = [{ row: 1, col: 0 }, { row: 2, col: 0 }, { row: 1, col: 2 }];
    const c = apply(BOOK, setCellColour(g, cells, 'red!20'));
    expect(c).toContain('\\cellcolor{red!20}x & 1 & \\cellcolor{red!20}2');
    expect(c).toContain('  \\cellcolor{red!20} & 3');
    expect(cellColourOf(grid(c), 1, 0)).toMatchObject({ colour: 'red!20' });
    expect(apply(c, setCellColour(grid(c), cells, null))).toBe(BOOK);
    expect(apply(c, setCellColour(grid(c), cells, { model: 'HTML', spec: 'FFE0E0' }))).toContain('\\cellcolor[HTML]{FFE0E0}x');
    const r = apply(BOOK, setRowColour(g, [1], 'gray!15'));
    expect(r).toContain('\\rowcolor{gray!15} x & 1');
    expect(rowColourOf(grid(r), 1)).toMatchObject({ colour: 'gray!15' });
    expect(apply(r, setRowColour(grid(r), [1], null))).toBe(BOOK);
    const k = apply(BOOK, setColumnColour(g, [1, 2], 'blue!10'));
    expect(k).toContain('{l>{\\columncolor{blue!10}}c>{\\columncolor{blue!10}}c}');
    expect(columnColourOf(grid(k), 2)).toBe('blue!10');
    expect(apply(k, setColumnColour(grid(k), [1, 2], null))).toBe(BOOK);
  });
  it('opens a repeat round a coloured column, and keeps it when all are coloured', () => {
    const t = '\\begin{tabular}{l*{3}{c}}\na & b & c & d \\\\\n\\end{tabular}';
    expect(apply(t, setColumnColour(grid(t), [2], 'red'))).toContain('{lc>{\\columncolor{red}}cc}');
    expect(apply(t, setColumnColour(grid(t), [1, 2, 3], 'red'))).toContain('{l*{3}{>{\\columncolor{red}}c}}');
  });
  it('says which packages a preamble lacks', () => {
    expect(missingPackages('\\usepackage{xcolor}', ['xcolor', 'multirow'])).toMatchObject({ add: ['multirow'], notes: [expect.stringMatching(/table option/)] });
    expect(missingPackages('\\usepackage[table]{xcolor}', ['xcolor', 'array'])).toMatchObject({ add: [] });
    expect(missingPackages('\\usepackage{graphicx}', ['diagbox']).notes).toEqual([]);
    const macro = '\\documentclass{article}\n\\newcommand\\three{lll}\n\\begin{document}\n\\begin{tabular}{\\three}\na&b&c\\end{tabular}';
    expect(missingPackages(macro, ['diagbox']).notes.join(' ')).toMatch(/array package.*line 4/);
    expect(missingPackages(macro, ['multirow']).notes).toEqual([]);
    expect(missingPackages('\\usepackage{colortbl}', ['xcolor', 'array']).add).toEqual([]);
    expect(loadedPackages('\\usepackage[a,b]{x,y}% \\usepackage{z}\n\\begin{document}\\usepackage{w}').get('y')).toEqual(['a', 'b']);
  });
});

// ---------------------------------------------------------------- notes

describe('threeparttable notes', () => {
  const doc = DOC(BOOK);
  it('wraps the table and its caption for the first note, and unwraps for the last', () => {
    const r = addNote(at(doc, '\\begin{tabular}'), 1, 0, 'First note.');
    const one = apply(doc, r);
    expect(packagesOf(r)).toEqual(['threeparttable']);
    expect(one).toContain('  \\centering\n  \\begin{threeparttable}\n  \\caption{Some numbers.}');
    expect(one).toContain('  \\end{tabular}\n  \\begin{tablenotes}\n  \\item[a] First note.\n  \\end{tablenotes}\n  \\end{threeparttable}\n\\end{table}');
    expect(one).toContain('x\\tnote{a} & 1');
    const two = apply(one, addNote(at(one, '\\begin{tabular}'), 0, 1, 'Earlier note.'));
    expect(two).toContain('Name & A\\tnote{a} & B');
    expect(two).toContain('x\\tnote{b} & 1');
    expect(two).toContain('\\item[a] Earlier note.\n  \\item[b] First note.');
    const n = notesOf(at(two, '\\begin{tabular}'));
    expect(n.notes.map((x) => x.label)).toEqual(['a', 'b']);
    expect(n.markers.map((x) => x.cell)).toEqual([{ row: 0, col: 1 }, { row: 1, col: 0 }]);
    const back = apply(two, removeNote(at(two, '\\begin{tabular}'), 'a'));
    expect(back).toBe(one);
    expect(apply(one, removeNote(at(one, '\\begin{tabular}'), 'a'))).toBe(doc);
  });
  it('points a second cell to a note, renumbers and sets a note’s text', () => {
    const one = apply(doc, addNote(at(doc, '\\begin{tabular}'), 2, 1, 'N.'));
    const two = apply(one, addNote(at(one, '\\begin{tabular}'), 1, 1, '', { label: 'a' }));
    expect(two).toContain('1\\tnote{a}');
    expect(notesOf(at(two, '\\begin{tabular}')).notes.length).toBe(1);
    const shuffled = two.replaceAll('\\tnote{a}', '\\tnote{c}').replace('\\item[a]', '\\item[c]');
    expect(apply(shuffled, renumberNotes(at(shuffled, '\\begin{tabular}')))).toBe(two);
    expect(apply(two, setNoteText(at(two, '\\begin{tabular}'), 'a', 'Other.'))).toContain('\\item[a] Other.');
  });
  it('writes the marker in S and D columns as \\rlap{\\tnote{…}}, which notesOf, renumberNotes and removeNote read whole', () => {
    // siunitx: after the number, and inside a braced cell's braces
    const sDoc = DOC('\\begin{tabular}{lS[table-format=2.1]}\nName & {Mass} \\\\\nx & 1.5 \\\\\ny & 12.0 \\\\\n\\end{tabular}');
    const s1 = apply(sDoc, addNote(at(sDoc, '\\begin{tabular}'), 2, 1, 'Weighed twice.'));
    expect(s1).toContain('y & 12.0\\rlap{\\tnote{a}} \\\\');
    const s2 = apply(s1, addNote(at(s1, '\\begin{tabular}'), 0, 1, 'In grams.'));
    expect(s2).toContain('Name & {Mass\\rlap{\\tnote{a}}} \\\\');
    expect(s2).toContain('y & 12.0\\rlap{\\tnote{b}} \\\\');
    const n = notesOf(at(s2, '\\begin{tabular}'));
    expect(n.markers.map((m) => s2.slice(m.span.from, m.span.to))).toEqual(['\\rlap{\\tnote{a}}', '\\rlap{\\tnote{b}}']);
    expect(n.markers.map((m) => m.cell)).toEqual([{ row: 0, col: 1 }, { row: 2, col: 1 }]);
    expect(apply(s2, removeNote(at(s2, '\\begin{tabular}'), 'a'))).toBe(s1);
    expect(apply(s1, removeNote(at(s1, '\\begin{tabular}'), 'a'))).toBe(sDoc);
    const shuffled = s2.replace('\\tnote{a}', '\\tnote{c}').replace('\\item[a]', '\\item[c]');
    expect(apply(shuffled, renumberNotes(at(shuffled, '\\begin{tabular}')))).toBe(s2);
    // the numbers model still reads the cell as a number, the marker as text after it
    const g = at(s2, '\\begin{tabular}').grid;
    expect(analyzeColumn(g, 1).numeric).toBe(true);
    expect(bodyNumbers(analyzeColumn(g, 1)).length).toBe(2);
    // dcolumn, through a column type: after the number; a \multicolumn header keeps the plain marker
    const dDoc = DOC('\\begin{tabular}{ld{2.1}}\nName & \\multicolumn{1}{c}{Mass} \\\\\nx & 1.5 \\\\\ny & 12.0 \\\\\n\\end{tabular}').replace('\\begin{document}', '\\newcolumntype{d}[1]{D{.}{.}{#1}}\n\\begin{document}');
    const d1 = apply(dDoc, addNote(placeIn(dDoc, 0), 1, 1, 'Estimated.'));
    expect(d1).toContain('x & 1.5\\rlap{\\tnote{a}} \\\\');
    const d2 = apply(d1, addNote(placeIn(d1, 0), 0, 1, 'In grams.'));
    expect(d2).toContain('\\multicolumn{1}{c}{Mass\\tnote{a}}');
    expect(d2).toContain('x & 1.5\\rlap{\\tnote{b}} \\\\');
    expect(apply(d2, removeNote(placeIn(d2, 0), 'b'))).toBe(apply(dDoc, addNote(placeIn(dDoc, 0), 0, 1, 'In grams.')));
    expect(apply(d1, removeNote(placeIn(d1, 0), 'a'))).toBe(dDoc);
    // without the column type it is an ordinary column: the plain marker
    expect(apply(dDoc, addNote(at(dDoc, '\\begin{tabular}'), 1, 1, 'E.'))).toContain('x & 1.5\\tnote{a} \\\\');
    // written by hand with blanks; `\\` then the letters is not \rlap
    const spaced = s1.replace('\\rlap{\\tnote{a}}', '\\rlap { \\tnote{a} }');
    expect(apply(spaced, removeNote(at(spaced, '\\begin{tabular}'), 'a'))).toBe(sDoc);
    const notRlap = s1.replace('12.0\\rlap{\\tnote{a}} \\\\', '12.0 \\\\rlap{\\tnote{a}}');
    const m = notesOf(at(notRlap, '\\begin{tabular}')).markers[0]!;
    expect(notRlap.slice(m.span.from, m.span.to)).toBe('\\tnote{a}');
    // siunitx's s (unit) column: only in a braced cell
    const units = DOC('\\begin{tabular}{ls}\nx & \\metre \\\\\ny & {per day} \\\\\n\\end{tabular}');
    expect(addNote(at(units, '\\begin{tabular}'), 0, 1, 'n')).toMatchObject({ ok: false, why: expect.stringMatching(/s column/) });
    expect(apply(units, addNote(at(units, '\\begin{tabular}'), 1, 1, 'n'))).toContain('y & {per day\\tnote{a}} \\\\');
  });
  it('refuses a longtable and a table in a box', () => {
    const lt = DOC(LONG, false);
    expect(addNote(at(lt, '\\begin{longtable}'), 1, 0, 'n')).toMatchObject({ ok: false });
    const boxed = DOC(`\\resizebox{\\linewidth}{!}{${BOOK}}`);
    expect(addNote(at(boxed, '\\begin{tabular}'), 1, 0, 'n')).toMatchObject({ ok: false });
  });
});

// ---------------------------------------------------------------- caption and label

describe('caption and label', () => {
  const doc = DOC(BOOK);
  const p = at(doc, '\\begin{tabular}');
  it('reads them', () => {
    const c = captionOf(p);
    expect(c.kind).toBe('float');
    expect(doc.slice(c.caption!.text.from, c.caption!.text.to)).toBe('Some numbers.');
    expect(c.label!.key).toBe('tab:x');
    expect(c.position).toBe('above');
  });
  it('moves the caption below and back', () => {
    const below = apply(doc, moveCaption(p, 'below'));
    expect(below).toContain('  \\end{tabular}\n  \\caption{Some numbers.}\n  \\label{tab:x}\n\\end{table}');
    expect(captionOf(at(below, '\\begin{tabular}')).position).toBe('below');
    expect(apply(below, moveCaption(at(below, '\\begin{tabular}'), 'above'))).toBe(doc);
  });
  it('sets the text, the short caption and the label', () => {
    expect(apply(doc, setCaption(p, 'Other.'))).toContain('\\caption{Other.}');
    expect(apply(doc, setCaption(p, 'Some numbers.', { short: 'Short' }))).toContain('\\caption[Short]{Some numbers.}');
    expect(apply(doc, setLabel(p, 'tab:y'))).toContain('\\label{tab:y}');
    expect(setLabel(p, 'a b')).toMatchObject({ ok: false });
    expect(labelRename(p, 'tab:z')).toEqual({ kind: 'label', key: 'tab:x', to: 'tab:z', at: captionOf(p).label!.keySpan });
  });
  it('adds a caption above (inside a threeparttable) or below, and removes it', () => {
    const bare = DOC(BOOK).replace('  \\caption{Some numbers.}\n  \\label{tab:x}\n', '');
    const q = at(bare, '\\begin{tabular}');
    const above = apply(bare, setCaption(q, 'New.'));
    expect(above).toContain('  \\centering\n  \\caption{New.}\n  \\begin{tabular}');
    const withLabel = apply(above, setLabel(at(above, '\\begin{tabular}'), 'tab:new'));
    expect(withLabel).toContain('\\caption{New.}\\label{tab:new}');
    expect(apply(withLabel, removeCaption(at(withLabel, '\\begin{tabular}'), { label: 'remove' }))).toBe(bare);
    expect(apply(bare, setCaption(q, 'New.', { position: 'below' }))).toContain('  \\end{tabular}\n  \\caption{New.}\n');
    expect(setCaption(at(DOC(BOOK, false), '\\begin{tabular}'), 'x')).toMatchObject({ ok: false });
    const r = removeCaption(p);
    expect(r.ok && r.notes).toBeTruthy();
  });
  it('adds a longtable caption row', () => {
    const t = DOC('\\begin{longtable}{ll}\n\\hline\na & b \\\\\n\\end{longtable}', false);
    const out = apply(t, setCaption(at(t, '\\begin{longtable}'), 'Long.'));
    expect(out).toContain('\\begin{longtable}{ll}\n\\caption{Long.} \\\\\n\\hline');
    expect(captionOf(at(out, '\\begin{longtable}'))).toMatchObject({ kind: 'longtable', position: 'above' });
  });
});

// ---------------------------------------------------------------- math cells

describe('math cells', () => {
  it('finds math by column and by delimiters', () => {
    const g = grid(HEAD);
    expect(cellMath(g, 1, 1)).toMatchObject({ context: 'math' });
    const t = '\\begin{tabular}{ll}\n$x^2$ & a \\(y\\) b \\\\\n\\end{tabular}';
    const h = grid(t);
    expect(cellMath(h, 0, 0)!.whole).toMatchObject({ kind: '$' });
    expect(cellMath(h, 0, 1)!.spans.map((m) => m.kind)).toEqual(['\\(']);
    expect(apply(t, setMathText(h, 0, 0, 'z_1'))).toContain('$z_1$ & a');
    expect(mathSpans('a \\$ b $c$ % $d$\n')).toHaveLength(1);
  });
  it('says what would break a cell', () => {
    expect(cellTextProblem('a & b')).toMatch(/&/);
    expect(cellTextProblem('a \\\\ b')).toMatch(/row end/);
    expect(cellTextProblem('a \\\\ b', { breaks: true })).toBeNull();
    expect(cellTextProblem('{a')).toMatch(/brace/);
    expect(cellTextProblem('$a')).toMatch(/\$/);
    expect(cellTextProblem('$a$', { context: 'math' })).toMatch(/math mode/);
    expect(cellTextProblem('\\begin{x}a\\end{y}')).toMatch(/does not close/);
    expect(cellTextProblem('\\begin{array}{c} a & b \\end{array}')).toBeNull();
  });
});

// ---------------------------------------------------------------- the corpus

describe('stage 5 merges over the corpus', () => {
  const cases = corpusTables().filter((c) => editable(grid(c.text, c.o)));
  it('has editable tables', () => expect(cases.length).toBeGreaterThan(40));
  for (const c of cases) {
    it(`${c.name}: ranges merged and split`, () => {
      const g = grid(c.text, c.o);
      const before = texts(g);
      const ranges: Array<{ top: number; left: number; bottom: number; right: number }> = [];
      for (let r = 0; r < g.rows.length; r++)
        for (let col = 0; col < g.columns; col++) {
          if (r + 1 < g.rows.length) ranges.push({ top: r, left: col, bottom: r + 1, right: col });
          if (col + 1 < g.columns) ranges.push({ top: r, left: col, bottom: r, right: col + 1 });
          if (r + 1 < g.rows.length && col + 1 < g.columns) ranges.push({ top: r, left: col, bottom: r + 1, right: col + 1 });
        }
      for (const range of ranges) {
        const m = mergeRange(g, range, { types: c.o.types });
        if (!m.ok) {
          expect(m.why).toMatch(WHY);
          continue;
        }
        const label = `merging ${JSON.stringify(range)}`;
        const text = apply(c.text, m);
        const g2 = roundTrip(text, c.o);
        const top = g2.rows[range.top]!.cells.find((x) => x.col === range.left)!;
        expect(top, label).toBeDefined();
        const e = extentOf(top);
        expect([e.top, e.left, e.bottom, e.right], label).toEqual([range.top, range.left, range.bottom, range.right]);
        // the cells outside the range keep their text
        const after = texts(g2);
        before.forEach((row, ri) =>
          row.forEach((x, ci) => {
            if (ri >= range.top && ri <= range.bottom && ci >= range.left && ci <= range.right) return;
            if (g.rows[ri]!.cells.some((y) => y.whole)) return;
            expect(after[ri]![ci], `${label}: cell ${ri + 1},${ci + 1}`).toBe(x);
          }),
        );
        // split back: the text in the first cell; byte for byte when only the first cell had text
        const s = splitMerged(g2, range.top, range.left, { types: c.o.types });
        expect(s.ok, label).toBe(true);
        const back = apply(text, s);
        const g3 = roundTrip(back, c.o);
        const joined = texts(g3)[range.top]![range.left]!;
        expect(joined.includes(before[range.top]![range.left]!.trim()), label).toBe(true);
        const othersEmpty = before.every((row, ri) => row.every((x, ci) => ri < range.top || ri > range.bottom || ci < range.left || ci > range.right || (ri === range.top && ci === range.left) || x === ''));
        const plain = g.rows.slice(range.top, range.bottom + 1).every((r) => r.cells.every((x) => !x.cell.multicolumn && !x.cell.multirow && x.rowSpan === 1 && x.colSpan === 1)) && !mannerOf(g).aligned;
        if (othersEmpty && plain) expect(back, `${label}, then split`).toBe(c.text);
      }
    });
    it(`${c.name}: cells aligned and back`, () => {
      const g = grid(c.text, c.o);
      for (const gr of g.rows)
        for (const x of gr.cells) {
          // a cell with an alignment of its own (a \multicolumn, a tblr \SetCell's halign) keeps it after null
          if (x.cell.multicolumn || x.whole || (g.tblr && cellAlignmentOf(g, x.row, x.col).own)) continue;
          const a = cellAlignmentOf(g, x.row, x.col).align === 'r' ? 'l' : 'r';
          const m = setCellAlignment(g, x.row, x.col, a, { types: c.o.types });
          if (!m.ok) {
            expect(m.why).toMatch(WHY);
            continue;
          }
          const text = apply(c.text, m);
          const g2 = roundTrip(text, c.o);
          expect(cellAlignmentOf(g2, x.row, x.col), `cell ${x.row + 1},${x.col + 1}`).toEqual({ align: a, own: true });
          expect(apply(text, setCellAlignment(g2, x.row, x.col, null, { types: c.o.types })), `cell ${x.row + 1},${x.col + 1} back`).toBe(c.text);
        }
    });
    it(`${c.name}: blocks of rows and columns`, () => {
      const g = grid(c.text, c.o);
      if (g.rows.length >= 3) {
        const m = moveRows(g, 0, 1, 1, c.o);
        if (m.ok) {
          const text = apply(c.text, m);
          roundTrip(text, c.o);
          const b = moveRows(grid(text, c.o), 1, 2, 0, c.o);
          expect(b.ok).toBe(true);
          expect(apply(text, b), 'rows moved back').toBe(c.text);
        } else expect(m.why).toMatch(WHY);
      }
      const ins = insertRows(g, 0, 2, c.o);
      if (ins.ok) {
        const text = apply(c.text, ins);
        const g2 = roundTrip(text, c.o);
        expect(g2.rows.length).toBe(g.rows.length + 2);
        const d = deleteRows(g2, 1, 2, c.o);
        if (d.ok) roundTrip(apply(text, d), c.o);
      } else expect(ins.why).toMatch(WHY);
      const cols = insertColumns(g, 0, 2, c.o);
      if (cols.ok) {
        const text = apply(c.text, cols);
        const g2 = roundTrip(text, c.o);
        expect(g2.columns).toBe(g.columns + 2);
        const d = deleteColumns(g2, 0, 1, c.o);
        expect(d.ok).toBe(true);
        roundTrip(apply(text, d), c.o);
      } else expect(cols.why).toMatch(WHY);
    });
    it(`${c.name}: headers turned and styled and back`, () => {
      const g = grid(c.text, c.o);
      const hc = headerCells(g);
      if (!hc.length) return;
      const already = /\\rotatebox|\\rothead|\\textbf|\\bfseries|\\mathbf|\\textsc|\\thead/.test(c.text);
      const r = rotateCells(g, hc, { types: c.o.types });
      expect(r.ok).toBe(true);
      const t = apply(c.text, r);
      const g2 = roundTrip(t, c.o);
      if (!already) expect(apply(t, unrotateCells(g2, hc, { types: c.o.types })), 'turned back').toBe(c.text);
      const st = styleCells(g, hc, 'bold', { types: c.o.types });
      if (!st.ok) {
        expect(st.why).toMatch(WHY);
        return;
      }
      const b = apply(c.text, st);
      const g3 = roundTrip(b, c.o);
      expect(apply(b, setCells(g3, st.restore!)), 'restored').toBe(c.text);
      if (!already) expect(apply(b, unstyleCells(g3, hc, undefined, { types: c.o.types })), 'unstyled').toBe(c.text);
    });
    it(`${c.name}: colours set and taken away`, () => {
      const g = grid(c.text, c.o);
      if (/\\cellcolor|\\rowcolor|\\columncolor/.test(c.text)) return;
      const all = g.rows.flatMap((gr, r) => gr.cells.filter((x) => !x.whole).map((x) => ({ row: r, col: x.col })));
      for (const [label, set, unset] of [
        ['cells', setCellColour(g, all, 'red!20'), (h: Grid) => setCellColour(h, all, null)],
        ['rows', setRowColour(g, g.rows.map((_, r) => r).filter((r) => !g.rows[r]!.cells.some((x) => x.whole)), 'gray!10'), (h: Grid) => setRowColour(h, h.rows.map((_, r) => r).filter((r) => !h.rows[r]!.cells.some((x) => x.whole)), null)],
        ['columns', setColumnColour(g, Array.from({ length: g.columns }, (_, k) => k), 'blue!10'), (h: Grid) => setColumnColour(h, Array.from({ length: h.columns }, (_, k) => k), null)],
      ] as const) {
        if (!set.ok) {
          expect(set.why, label).toMatch(WHY);
          continue;
        }
        const t = apply(c.text, set);
        const g2 = roundTrip(t, c.o);
        const coloured = texts(g2).filter((_, r) => !g2.rows[r]!.cells.some((x) => x.whole)).flat();
        // a tblr cell's colour is bg= in its \SetCell, outside its text
        if (g2.tblr && label === 'cells') expect(all.every((x) => cellColourOf(g2, x.row, x.col)?.colour === 'red!20'), label).toBe(true);
        else expect(coloured.every((x) => x === '∅' || label !== 'cells' || x.startsWith('\\cellcolor') || /\\multirow|\\cellcolor/.test(x)), label).toBe(true);
        expect(apply(t, unset(g2)), `${label} taken away`).toBe(c.text);
      }
    });
  }
});

describe('stage 5 and 8 edits of the text round tables over the corpus', () => {
  const places = corpusPlaces();
  for (const pl of places) {
    it(`${pl.name}: stripes, notes, caption`, () => {
      const p = placeIn(pl.paper, pl.index);
      if (!editable(p.grid)) return;
      const o = optionsOf(pl.paper);
      const again = (t: string): Place => placeOf(t, tablesIn(t)[pl.index]!, o);
      // stripes
      if (!stripesOf(p)) {
        const r = setStripes(p);
        if (r.ok) {
          const t = apply(pl.paper, r);
          expect(stripesOf(again(t))).toMatchObject({ own: true });
          expect(apply(t, removeStripes(again(t))), 'stripes taken away').toBe(pl.paper);
        } else expect(r.why).toMatch(WHY);
      }
      // a note in the last cell of the first body row
      if (NOTE_TABLES.has(p.found.env) && !notesOf(p).wrap) {
        const g = p.grid;
        const row = Math.min(g.rows.length - 1, 1);
        const cell = g.rows[row]?.cells[g.rows[row]!.cells.length - 1];
        if (cell) {
          const r = addNote(p, row, cell.col, 'A note.');
          if (r.ok) {
            const t = apply(pl.paper, r);
            const q = again(t);
            roundTrip(t.slice(q.found.from, q.found.to), o);
            expect(notesOf(q).notes.map((x) => x.label)).toEqual(['a']);
            expect(apply(t, removeNote(q, 'a')), 'note removed').toBe(pl.paper);
          } else expect(r.why).toMatch(WHY);
        }
      }
      // the caption moved and back (when it stands right next to the table)
      const info = captionOf(p);
      if (info.kind === 'float' && info.caption) {
        const other = info.position === 'above' ? 'below' : 'above';
        const r = moveCaption(p, other);
        if (r.ok) {
          const t = apply(pl.paper, r);
          const q = again(t);
          expect(captionOf(q).position).toBe(other);
          const between = info.position === 'above' ? pl.paper.slice(info.caption.span.to, p.found.from) : pl.paper.slice(p.found.to, info.caption.span.from);
          if (/^\s*(\\label\{[^}]*\}\s*)?$/.test(between)) expect(apply(t, moveCaption(q, info.position!)), 'caption moved back').toBe(pl.paper);
        } else expect(r.why).toMatch(WHY);
      }
      // longtable heads and feet
      if (LONG_TABLES.has(p.found.env)) {
        const parts = longtableParts(p.grid);
        if (!parts.markers.some((m) => m.kind === 'endhead')) {
          const r = setRepeatedHead(p.grid);
          if (r.ok) {
            const t = apply(p.grid.table.text, r);
            roundTrip(t, o);
            expect(apply(t, removeRepeatedHead(grid(t, o)))).toBe(p.grid.table.text);
          } else expect(r.why).toMatch(WHY);
        }
        if (!parts.markers.some((m) => m.kind === 'endfoot')) {
          const r = setContinuedFoot(p.grid);
          if (r.ok) {
            const t = apply(p.grid.table.text, r);
            roundTrip(t, o);
            expect(apply(t, removeFoot(grid(t, o)))).toBe(p.grid.table.text);
          } else expect(r.why).toMatch(WHY);
        }
      }
    });
  }
});

describe('stage 5 edits on generated tables', () => {
  it('merges ranges anywhere: parses back, or says why', () => {
    fc.assert(
      fc.property(tables, fc.nat(), fc.nat(), fc.nat(3), fc.nat(3), (m, a, b, h, w) => {
        const g = grid(m.text);
        if (!editable(g) || g.rows.length === 0) return;
        const top = a % g.rows.length;
        const left = b % g.columns;
        const range = { top, left, bottom: Math.min(g.rows.length - 1, top + h), right: Math.min(g.columns - 1, left + w) };
        const r = mergeRange(g, range);
        if (!r.ok) {
          expect(r.why).toMatch(WHY);
          return;
        }
        const text = apply(m.text, r);
        const g2 = roundTrip(text);
        const s = splitMerged(g2, range.top, range.left);
        expect(s.ok).toBe(true);
        roundTrip(apply(text, s));
      }),
      { numRuns: 300 },
    );
  });
  it('aligns a cell and back, colours a cell and back', () => {
    fc.assert(
      fc.property(tables, fc.nat(), fc.nat(), fc.constantFrom('l', 'c', 'r') as fc.Arbitrary<'l' | 'c' | 'r'>, (m, a, b, al) => {
        const g = grid(m.text);
        if (!editable(g) || g.rows.length === 0) return;
        const row = a % g.rows.length;
        const col = b % g.columns;
        const sl = g.slots[row]![col]!;
        if (sl.kind !== 'cell' || sl.cell.cell.multicolumn) return;
        const r = setCellAlignment(g, row, col, al);
        if (r.ok) {
          const text = apply(m.text, r);
          expect(apply(text, setCellAlignment(roundTrip(text), row, col, null))).toBe(m.text);
        } else expect(r.why).toMatch(WHY);
        const k = setCellColour(g, [{ row, col }], 'red');
        const text = apply(m.text, k);
        expect(apply(text, setCellColour(roundTrip(text), [{ row, col }], null))).toBe(m.text);
      }),
      { numRuns: 300 },
    );
  });
});
