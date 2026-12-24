// Borders (docs/25 §3.8, borders.ts) on hand-made tables:
//
// - every preset on a range of each of seven tables (with \hline, with booktabs' rules, with a
//   ruled spec, with \multicolumn and \multirow, with rules after the row end on its line, with
//   no rules, lined up), as exact text, with the packages the result needs;
// - the styles (double, thick, a colour, booktabs'), and the option for a table with no rules;
// - what `bordersOf` reads from each kind of rule; `setEdges` on single edges;
// - refusals, notes, and the guards a row's first cell needs after a rule is written or taken away;
// - every preset with every style on every cell, row, column and the whole of each table, and the
//   old lines set back (`setEdgeLines`): the text byte for byte.
import { describe, expect, it } from 'vitest';
import { applyReplacements, BORDER_PRESETS, borderRange, bordersOf, edgeLine, gridOf, parseTable, presetEdges, setBorders, setEdgeLines, setEdges } from '../src/index.ts';
import type { BorderLine, BorderMap, BorderOptions, BorderPreset, BorderResult, BorderStyle, CellRange, Edge, Grid } from '../src/index.ts';

const grid = (text: string): Grid => gridOf(parseTable(text));

/** A result as text: the table after it, the packages it needs and whether it goes against booktabs first; or the refusal. */
function outcome(text: string, r: BorderResult): string {
  if (!r.ok) return `refused: ${r.why}`;
  const head = [r.packages?.length ? `% packages: ${r.packages.join(', ')}` : null, r.againstBooktabs ? '% against booktabs' : null].filter((x) => x !== null);
  return [...head, r.replacements.length ? applyReplacements(text, r.replacements) : '(unchanged)'].join('\n');
}
const preset = (text: string, range: CellRange, p: BorderPreset, style: BorderStyle = { line: 'single' }, o?: BorderOptions): string => outcome(text, setBorders(grid(text), range, p, style, o));

/** A map in short: per boundary its columns, per row its column boundaries; a line as its style's letter (single, double, thick, heavy, light, dashed), its width and colour. */
function short(m: BorderMap): string {
  const one = (l: BorderLine | null): string => (l ? `${l.style[0]}${l.width ? ` ${l.width}` : ''}${l.colour ? ` ${l.colour}` : ''}` : '.');
  return [`h ${m.h.map((b) => b.map(one).join(',')).join(' | ')}`, `v ${m.v.map((r) => r.map(one).join(',')).join(' | ')}`].join('\n');
}

const HLINE = String.raw`\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
Apple & red & 182 \\
Pear & green & 178 \\
Plum & purple & 65 \\
\hline
\end{tabular}`;

const BOOK = String.raw`\begin{tabular}{lrr}
\toprule
Name & A & B \\
\midrule
x & 1 & 2 \\
y & 3 & 4 \\
z & 5 & 6 \\
\bottomrule
\end{tabular}`;

const RULED = String.raw`\begin{tabular}{|l|c|r|}
\hline
a & b & c \\
d & e & f \\
g & h & i \\
\hline
\end{tabular}`;

const SPANS = String.raw`\begin{tabular}{|l|c|c|}
\hline
\multirow{2}{*}{Group} & \multicolumn{2}{c|}{Score} \\
\cline{2-3}
 & Low & High \\
\hline
A & 1 & 2 \\
B & 3 & 4 \\
\hline
\end{tabular}`;

const ONLINE = String.raw`\begin{tabular}{|l|l|} \hline
Key & Meaning \\ \hline
a & first \\ \hline
b & second \\
c & third \\ \hline
\end{tabular}`;

const PLAIN = String.raw`\begin{tabular}{lcr}
Fruit & Colour & Weight \\
Apple & red & 182 \\
Pear & green & 178 \\
\end{tabular}`;

const ALIGNED = String.raw`\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  Apple & red    & 182    \\
  Pear  & green  & 178    \\
\end{tabular}`;

describe('an \\hline table', () => {
  const range: CellRange = {top:1,left:1,bottom:2,right:2};
  it('bottom', () =>
    expect(preset(HLINE, range, 'bottom')).toBe(String.raw`\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
Apple & red & 182 \\
Pear & green & 178 \\
\cline{2-3}
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('top', () => expect(preset(HLINE, range, 'top')).toBe('(unchanged)'));
  it('left', () =>
    expect(preset(HLINE, range, 'left')).toBe(String.raw`\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
\multicolumn{1}{l|}{Apple} & red & 182 \\
\multicolumn{1}{l|}{Pear} & green & 178 \\
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('right', () =>
    expect(preset(HLINE, range, 'right')).toBe(String.raw`\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
Apple & red & \multicolumn{1}{r|}{182} \\
Pear & green & \multicolumn{1}{r|}{178} \\
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('none', () =>
    expect(preset(HLINE, range, 'none')).toBe(String.raw`\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\cline{1-1}
Apple & red & 182 \\
Pear & green & 178 \\
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('all', () =>
    expect(preset(HLINE, range, 'all')).toBe(String.raw`\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
\multicolumn{1}{l|}{Apple} & \multicolumn{1}{c|}{red} & \multicolumn{1}{r|}{182} \\
\cline{2-3}
\multicolumn{1}{l|}{Pear} & \multicolumn{1}{c|}{green} & \multicolumn{1}{r|}{178} \\
\cline{2-3}
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('outside', () =>
    expect(preset(HLINE, range, 'outside')).toBe(String.raw`\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
\multicolumn{1}{l|}{Apple} & red & \multicolumn{1}{r|}{182} \\
\multicolumn{1}{l|}{Pear} & green & \multicolumn{1}{r|}{178} \\
\cline{2-3}
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('inside', () =>
    expect(preset(HLINE, range, 'inside')).toBe(String.raw`\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
Apple & \multicolumn{1}{c|}{red} & 182 \\
\cline{2-3}
Pear & \multicolumn{1}{c|}{green} & 178 \\
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('inside-h', () =>
    expect(preset(HLINE, range, 'inside-h')).toBe(String.raw`\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
Apple & red & 182 \\
\cline{2-3}
Pear & green & 178 \\
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('inside-v', () =>
    expect(preset(HLINE, range, 'inside-v')).toBe(String.raw`\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
Apple & \multicolumn{1}{c|}{red} & 182 \\
Pear & \multicolumn{1}{c|}{green} & 178 \\
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('thick-box', () =>
    expect(preset(HLINE, range, 'thick-box')).toBe(String.raw`% packages: array, makecell
\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\cline{1-1}\Xcline{2-3}{1pt}
\multicolumn{1}{l!{\vrule width 1pt}}{Apple} & red & \multicolumn{1}{r!{\vrule width 1pt}}{182} \\
\multicolumn{1}{l!{\vrule width 1pt}}{Pear} & green & \multicolumn{1}{r!{\vrule width 1pt}}{178} \\
\Xcline{2-3}{1pt}
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('top-bottom', () =>
    expect(preset(HLINE, range, 'top-bottom')).toBe(String.raw`\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
Apple & red & 182 \\
Pear & green & 178 \\
\cline{2-3}
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('top-thick-bottom', () =>
    expect(preset(HLINE, range, 'top-thick-bottom')).toBe(String.raw`% packages: makecell
\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
Apple & red & 182 \\
Pear & green & 178 \\
\Xcline{2-3}{1pt}
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('double-bottom', () =>
    expect(preset(HLINE, range, 'double-bottom')).toBe(String.raw`% packages: hhline
\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
Apple & red & 182 \\
Pear & green & 178 \\
\hhline{~==}
Plum & purple & 65 \\
\hline
\end{tabular}`));
});

describe('a booktabs table', () => {
  const range: CellRange = {top:1,left:0,bottom:2,right:2};
  it('bottom', () =>
    expect(preset(BOOK, range, 'bottom')).toBe(String.raw`% packages: booktabs
\begin{tabular}{lrr}
\toprule
Name & A & B \\
\midrule
x & 1 & 2 \\
y & 3 & 4 \\
\midrule
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
  it('top', () => expect(preset(BOOK, range, 'top')).toBe('(unchanged)'));
  it('left', () =>
    expect(preset(BOOK, range, 'left')).toBe(String.raw`% against booktabs
\begin{tabular}{lrr}
\toprule
Name & A & B \\
\midrule
\multicolumn{1}{|l}{x} & 1 & 2 \\
\multicolumn{1}{|l}{y} & 3 & 4 \\
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
  it('right', () =>
    expect(preset(BOOK, range, 'right')).toBe(String.raw`% against booktabs
\begin{tabular}{lrr}
\toprule
Name & A & B \\
\midrule
x & 1 & \multicolumn{1}{r|}{2} \\
y & 3 & \multicolumn{1}{r|}{4} \\
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
  it('none', () =>
    expect(preset(BOOK, range, 'none')).toBe(String.raw`\begin{tabular}{lrr}
\toprule
Name & A & B \\
x & 1 & 2 \\
y & 3 & 4 \\
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
  it('all', () =>
    expect(preset(BOOK, range, 'all')).toBe(String.raw`% packages: booktabs
% against booktabs
\begin{tabular}{lrr}
\toprule
Name & A & B \\
\midrule
\multicolumn{1}{|l|}{x} & \multicolumn{1}{r|}{1} & \multicolumn{1}{r|}{2} \\
\midrule
\multicolumn{1}{|l|}{y} & \multicolumn{1}{r|}{3} & \multicolumn{1}{r|}{4} \\
\midrule
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
  it('outside', () =>
    expect(preset(BOOK, range, 'outside')).toBe(String.raw`% packages: booktabs
% against booktabs
\begin{tabular}{lrr}
\toprule
Name & A & B \\
\midrule
\multicolumn{1}{|l}{x} & 1 & \multicolumn{1}{r|}{2} \\
\multicolumn{1}{|l}{y} & 3 & \multicolumn{1}{r|}{4} \\
\midrule
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
  it('inside', () =>
    expect(preset(BOOK, range, 'inside')).toBe(String.raw`% packages: booktabs
% against booktabs
\begin{tabular}{lrr}
\toprule
Name & A & B \\
\midrule
\multicolumn{1}{l|}{x} & \multicolumn{1}{r|}{1} & 2 \\
\midrule
\multicolumn{1}{l|}{y} & \multicolumn{1}{r|}{3} & 4 \\
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
  it('inside-h', () =>
    expect(preset(BOOK, range, 'inside-h')).toBe(String.raw`% packages: booktabs
\begin{tabular}{lrr}
\toprule
Name & A & B \\
\midrule
x & 1 & 2 \\
\midrule
y & 3 & 4 \\
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
  it('inside-v', () =>
    expect(preset(BOOK, range, 'inside-v')).toBe(String.raw`% against booktabs
\begin{tabular}{lrr}
\toprule
Name & A & B \\
\midrule
\multicolumn{1}{l|}{x} & \multicolumn{1}{r|}{1} & 2 \\
\multicolumn{1}{l|}{y} & \multicolumn{1}{r|}{3} & 4 \\
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
  it('thick-box', () =>
    expect(preset(BOOK, range, 'thick-box')).toBe(String.raw`% packages: array, booktabs
% against booktabs
\begin{tabular}{lrr}
\toprule
Name & A & B \\
\specialrule{1pt}{0pt}{0pt}
\multicolumn{1}{!{\vrule width 1pt}l}{x} & 1 & \multicolumn{1}{r!{\vrule width 1pt}}{2} \\
\multicolumn{1}{!{\vrule width 1pt}l}{y} & 3 & \multicolumn{1}{r!{\vrule width 1pt}}{4} \\
\specialrule{1pt}{0pt}{0pt}
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
  it('top-bottom', () =>
    expect(preset(BOOK, range, 'top-bottom')).toBe(String.raw`% packages: booktabs
\begin{tabular}{lrr}
\toprule
Name & A & B \\
\midrule
x & 1 & 2 \\
y & 3 & 4 \\
\midrule
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
  it('top-thick-bottom', () =>
    expect(preset(BOOK, range, 'top-thick-bottom')).toBe(String.raw`% packages: booktabs
\begin{tabular}{lrr}
\toprule
Name & A & B \\
\midrule
x & 1 & 2 \\
y & 3 & 4 \\
\specialrule{1pt}{0pt}{0pt}
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
  it('double-bottom', () =>
    expect(preset(BOOK, range, 'double-bottom')).toBe(String.raw`% packages: booktabs
\begin{tabular}{lrr}
\toprule
Name & A & B \\
\midrule
x & 1 & 2 \\
y & 3 & 4 \\
\midrule\midrule
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
});

describe('a |l|c|r| table', () => {
  const range: CellRange = {top:0,left:1,bottom:1,right:2};
  it('bottom', () =>
    expect(preset(RULED, range, 'bottom')).toBe(String.raw`\begin{tabular}{|l|c|r|}
\hline
a & b & c \\
d & e & f \\
\cline{2-3}
g & h & i \\
\hline
\end{tabular}`));
  it('top', () => expect(preset(RULED, range, 'top')).toBe('(unchanged)'));
  it('left', () => expect(preset(RULED, range, 'left')).toBe('(unchanged)'));
  it('right', () => expect(preset(RULED, range, 'right')).toBe('(unchanged)'));
  it('none', () =>
    expect(preset(RULED, range, 'none')).toBe(String.raw`\begin{tabular}{|l|c|r|}
\cline{1-1}
\multicolumn{1}{|l}{a} & \multicolumn{1}{c}{b} & \multicolumn{1}{r}{c} \\
\multicolumn{1}{|l}{d} & \multicolumn{1}{c}{e} & \multicolumn{1}{r}{f} \\
g & h & i \\
\hline
\end{tabular}`));
  it('all', () =>
    expect(preset(RULED, range, 'all')).toBe(String.raw`\begin{tabular}{|l|c|r|}
\hline
a & b & c \\
\cline{2-3}
d & e & f \\
\cline{2-3}
g & h & i \\
\hline
\end{tabular}`));
  it('outside', () =>
    expect(preset(RULED, range, 'outside')).toBe(String.raw`\begin{tabular}{|l|c|r|}
\hline
a & b & c \\
d & e & f \\
\cline{2-3}
g & h & i \\
\hline
\end{tabular}`));
  it('inside', () =>
    expect(preset(RULED, range, 'inside')).toBe(String.raw`\begin{tabular}{|l|c|r|}
\hline
a & b & c \\
\cline{2-3}
d & e & f \\
g & h & i \\
\hline
\end{tabular}`));
  it('inside-h', () =>
    expect(preset(RULED, range, 'inside-h')).toBe(String.raw`\begin{tabular}{|l|c|r|}
\hline
a & b & c \\
\cline{2-3}
d & e & f \\
g & h & i \\
\hline
\end{tabular}`));
  it('inside-v', () => expect(preset(RULED, range, 'inside-v')).toBe('(unchanged)'));
  it('thick-box', () =>
    expect(preset(RULED, range, 'thick-box')).toBe(String.raw`% packages: array, makecell
\begin{tabular}{|l|c|r|}
\cline{1-1}\Xcline{2-3}{1pt}
\multicolumn{1}{|l!{\vrule width 1pt}}{a} & b & \multicolumn{1}{r!{\vrule width 1pt}}{c} \\
\multicolumn{1}{|l!{\vrule width 1pt}}{d} & e & \multicolumn{1}{r!{\vrule width 1pt}}{f} \\
\Xcline{2-3}{1pt}
g & h & i \\
\hline
\end{tabular}`));
  it('top-bottom', () =>
    expect(preset(RULED, range, 'top-bottom')).toBe(String.raw`\begin{tabular}{|l|c|r|}
\hline
a & b & c \\
d & e & f \\
\cline{2-3}
g & h & i \\
\hline
\end{tabular}`));
  it('top-thick-bottom', () =>
    expect(preset(RULED, range, 'top-thick-bottom')).toBe(String.raw`% packages: makecell
\begin{tabular}{|l|c|r|}
\hline
a & b & c \\
d & e & f \\
\Xcline{2-3}{1pt}
g & h & i \\
\hline
\end{tabular}`));
  it('double-bottom', () =>
    expect(preset(RULED, range, 'double-bottom')).toBe(String.raw`% packages: hhline
\begin{tabular}{|l|c|r|}
\hline
a & b & c \\
d & e & f \\
\hhline{|~|=|=|}
g & h & i \\
\hline
\end{tabular}`));
});

describe('a table with \\multicolumn and \\multirow', () => {
  const range: CellRange = {top:0,left:0,bottom:2,right:1};
  it('bottom', () =>
    expect(preset(SPANS, range, 'bottom')).toBe(String.raw`\begin{tabular}{|l|c|c|}
\hline
\multirow{2}{*}{Group} & \multicolumn{2}{c|}{Score} \\
\cline{2-3}
 & Low & High \\
\hline
A & 1 & 2 \\
\hline
B & 3 & 4 \\
\hline
\end{tabular}`));
  it('top', () => expect(preset(SPANS, range, 'top')).toBe('(unchanged)'));
  it('left', () => expect(preset(SPANS, range, 'left')).toBe('(unchanged)'));
  it('right', () => expect(preset(SPANS, range, 'right')).toBe('(unchanged)'));
  it('none', () =>
    expect(preset(SPANS, range, 'none')).toBe(String.raw`\begin{tabular}{|l|c|c|}
\multicolumn{1}{l}{\multirow{2}{*}{Group}} & \multicolumn{2}{c}{Score} \\
 \multicolumn{1}{l}{} & \multicolumn{1}{c}{Low} & \multicolumn{1}{c}{High} \\
\multicolumn{1}{l}{A} & \multicolumn{1}{c}{1} & \multicolumn{1}{c}{2} \\
B & 3 & 4 \\
\hline
\end{tabular}`));
  it('all', () =>
    expect(preset(SPANS, range, 'all')).toBe(String.raw`\begin{tabular}{|l|c|c|}
\hline
\multirow{2}{*}{Group} & \multicolumn{2}{c|}{Score} \\
\cline{2-3}
 & Low & High \\
\hline
A & 1 & 2 \\
\hline
B & 3 & 4 \\
\hline
\end{tabular}`));
  it('outside', () =>
    expect(preset(SPANS, range, 'outside')).toBe(String.raw`\begin{tabular}{|l|c|c|}
\hline
\multirow{2}{*}{Group} & \multicolumn{2}{c|}{Score} \\
\cline{2-3}
 & Low & High \\
\hline
A & 1 & 2 \\
\hline
B & 3 & 4 \\
\hline
\end{tabular}`));
  it('inside', () => expect(preset(SPANS, range, 'inside')).toBe('(unchanged)'));
  it('inside-h', () => expect(preset(SPANS, range, 'inside-h')).toBe('(unchanged)'));
  it('inside-v', () => expect(preset(SPANS, range, 'inside-v')).toBe('(unchanged)'));
  it('thick-box', () =>
    expect(preset(SPANS, range, 'thick-box')).toBe(String.raw`% packages: array, makecell
\begin{tabular}{|l|c|c|}
\Xhline{1pt}
\multicolumn{1}{!{\vrule width 1pt}l|}{\multirow{2}{*}{Group}} & \multicolumn{2}{c!{\vrule width 1pt}}{Score} \\
\cline{2-3}
 \multicolumn{1}{!{\vrule width 1pt}l|}{} & Low & \multicolumn{1}{c!{\vrule width 1pt}}{High} \\
\hline
\multicolumn{1}{!{\vrule width 1pt}l|}{A} & 1 & \multicolumn{1}{c!{\vrule width 1pt}}{2} \\
\Xhline{1pt}
B & 3 & 4 \\
\hline
\end{tabular}`));
  it('top-bottom', () =>
    expect(preset(SPANS, range, 'top-bottom')).toBe(String.raw`\begin{tabular}{|l|c|c|}
\hline
\multirow{2}{*}{Group} & \multicolumn{2}{c|}{Score} \\
\cline{2-3}
 & Low & High \\
\hline
A & 1 & 2 \\
\hline
B & 3 & 4 \\
\hline
\end{tabular}`));
  it('top-thick-bottom', () =>
    expect(preset(SPANS, range, 'top-thick-bottom')).toBe(String.raw`% packages: makecell
\begin{tabular}{|l|c|c|}
\hline
\multirow{2}{*}{Group} & \multicolumn{2}{c|}{Score} \\
\cline{2-3}
 & Low & High \\
\hline
A & 1 & 2 \\
\Xhline{1pt}
B & 3 & 4 \\
\hline
\end{tabular}`));
  it('double-bottom', () =>
    expect(preset(SPANS, range, 'double-bottom')).toBe(String.raw`% packages: hhline
\begin{tabular}{|l|c|c|}
\hline
\multirow{2}{*}{Group} & \multicolumn{2}{c|}{Score} \\
\cline{2-3}
 & Low & High \\
\hline
A & 1 & 2 \\
\hhline{|=|=|=|}
B & 3 & 4 \\
\hline
\end{tabular}`));
});

describe("rules after \\\\ on the row's line", () => {
  const range: CellRange = {top:1,left:1,bottom:3,right:1};
  it('bottom', () => expect(preset(ONLINE, range, 'bottom')).toBe('(unchanged)'));
  it('top', () => expect(preset(ONLINE, range, 'top')).toBe('(unchanged)'));
  it('left', () => expect(preset(ONLINE, range, 'left')).toBe('(unchanged)'));
  it('right', () => expect(preset(ONLINE, range, 'right')).toBe('(unchanged)'));
  it('none', () =>
    expect(preset(ONLINE, range, 'none')).toBe(String.raw`\begin{tabular}{|l|l|} \hline
Key & Meaning \\ \cline{1-1}
\multicolumn{1}{|l}{a} & \multicolumn{1}{l}{first} \\ \cline{1-1}
\multicolumn{1}{|l}{b} & \multicolumn{1}{l}{second} \\
\multicolumn{1}{|l}{c} & \multicolumn{1}{l}{third} \\ \cline{1-1}
\end{tabular}`));
  it('all', () =>
    expect(preset(ONLINE, range, 'all')).toBe(String.raw`\begin{tabular}{|l|l|} \hline
Key & Meaning \\ \hline
a & first \\ \hline
b & second \\ \cline{2-2}
c & third \\ \hline
\end{tabular}`));
  it('outside', () => expect(preset(ONLINE, range, 'outside')).toBe('(unchanged)'));
  it('inside', () =>
    expect(preset(ONLINE, range, 'inside')).toBe(String.raw`\begin{tabular}{|l|l|} \hline
Key & Meaning \\ \hline
a & first \\ \hline
b & second \\ \cline{2-2}
c & third \\ \hline
\end{tabular}`));
  it('inside-h', () =>
    expect(preset(ONLINE, range, 'inside-h')).toBe(String.raw`\begin{tabular}{|l|l|} \hline
Key & Meaning \\ \hline
a & first \\ \hline
b & second \\ \cline{2-2}
c & third \\ \hline
\end{tabular}`));
  it('inside-v', () => expect(preset(ONLINE, range, 'inside-v')).toBe('(unchanged)'));
  it('thick-box', () =>
    expect(preset(ONLINE, range, 'thick-box')).toBe(String.raw`% packages: array, makecell
\begin{tabular}{|l|l|} \hline
Key & Meaning \\ \cline{1-1}\Xcline{2-2}{1pt}
\multicolumn{1}{|l!{\vrule width 1pt}}{a} & \multicolumn{1}{l!{\vrule width 1pt}}{first} \\ \hline
\multicolumn{1}{|l!{\vrule width 1pt}}{b} & \multicolumn{1}{l!{\vrule width 1pt}}{second} \\
\multicolumn{1}{|l!{\vrule width 1pt}}{c} & \multicolumn{1}{l!{\vrule width 1pt}}{third} \\ \cline{1-1}\Xcline{2-2}{1pt}
\end{tabular}`));
  it('top-bottom', () => expect(preset(ONLINE, range, 'top-bottom')).toBe('(unchanged)'));
  it('top-thick-bottom', () =>
    expect(preset(ONLINE, range, 'top-thick-bottom')).toBe(String.raw`% packages: makecell
\begin{tabular}{|l|l|} \hline
Key & Meaning \\ \hline
a & first \\ \hline
b & second \\
c & third \\ \cline{1-1}\Xcline{2-2}{1pt}
\end{tabular}`));
  it('double-bottom', () =>
    expect(preset(ONLINE, range, 'double-bottom')).toBe(String.raw`% packages: hhline
\begin{tabular}{|l|l|} \hline
Key & Meaning \\ \hline
a & first \\ \hline
b & second \\
c & third \\ \hhline{|-|=|}
\end{tabular}`));
});

describe('an unaligned table', () => {
  const range: CellRange = {top:1,left:0,bottom:2,right:1};
  it('bottom', () =>
    expect(preset(PLAIN, range, 'bottom')).toBe(String.raw`\begin{tabular}{lcr}
Fruit & Colour & Weight \\
Apple & red & 182 \\
Pear & green & 178 \\
\cline{1-2}
\end{tabular}`));
  it('top', () =>
    expect(preset(PLAIN, range, 'top')).toBe(String.raw`\begin{tabular}{lcr}
Fruit & Colour & Weight \\
\cline{1-2}
Apple & red & 182 \\
Pear & green & 178 \\
\end{tabular}`));
  it('left', () =>
    expect(preset(PLAIN, range, 'left')).toBe(String.raw`\begin{tabular}{lcr}
Fruit & Colour & Weight \\
\multicolumn{1}{|l}{Apple} & red & 182 \\
\multicolumn{1}{|l}{Pear} & green & 178 \\
\end{tabular}`));
  it('right', () =>
    expect(preset(PLAIN, range, 'right')).toBe(String.raw`\begin{tabular}{lcr}
Fruit & Colour & Weight \\
Apple & \multicolumn{1}{c|}{red} & 182 \\
Pear & \multicolumn{1}{c|}{green} & 178 \\
\end{tabular}`));
  it('none', () => expect(preset(PLAIN, range, 'none')).toBe('(unchanged)'));
  it('all', () =>
    expect(preset(PLAIN, range, 'all')).toBe(String.raw`\begin{tabular}{lcr}
Fruit & Colour & Weight \\
\cline{1-2}
\multicolumn{1}{|l|}{Apple} & \multicolumn{1}{c|}{red} & 182 \\
\cline{1-2}
\multicolumn{1}{|l|}{Pear} & \multicolumn{1}{c|}{green} & 178 \\
\cline{1-2}
\end{tabular}`));
  it('outside', () =>
    expect(preset(PLAIN, range, 'outside')).toBe(String.raw`\begin{tabular}{lcr}
Fruit & Colour & Weight \\
\cline{1-2}
\multicolumn{1}{|l}{Apple} & \multicolumn{1}{c|}{red} & 182 \\
\multicolumn{1}{|l}{Pear} & \multicolumn{1}{c|}{green} & 178 \\
\cline{1-2}
\end{tabular}`));
  it('inside', () =>
    expect(preset(PLAIN, range, 'inside')).toBe(String.raw`\begin{tabular}{lcr}
Fruit & Colour & Weight \\
\multicolumn{1}{l|}{Apple} & red & 182 \\
\cline{1-2}
\multicolumn{1}{l|}{Pear} & green & 178 \\
\end{tabular}`));
  it('inside-h', () =>
    expect(preset(PLAIN, range, 'inside-h')).toBe(String.raw`\begin{tabular}{lcr}
Fruit & Colour & Weight \\
Apple & red & 182 \\
\cline{1-2}
Pear & green & 178 \\
\end{tabular}`));
  it('inside-v', () =>
    expect(preset(PLAIN, range, 'inside-v')).toBe(String.raw`\begin{tabular}{lcr}
Fruit & Colour & Weight \\
\multicolumn{1}{l|}{Apple} & red & 182 \\
\multicolumn{1}{l|}{Pear} & green & 178 \\
\end{tabular}`));
  it('thick-box', () =>
    expect(preset(PLAIN, range, 'thick-box')).toBe(String.raw`% packages: array, makecell
\begin{tabular}{lcr}
Fruit & Colour & Weight \\
\Xcline{1-2}{1pt}
\multicolumn{1}{!{\vrule width 1pt}l}{Apple} & \multicolumn{1}{c!{\vrule width 1pt}}{red} & 182 \\
\multicolumn{1}{!{\vrule width 1pt}l}{Pear} & \multicolumn{1}{c!{\vrule width 1pt}}{green} & 178 \\
\Xcline{1-2}{1pt}
\end{tabular}`));
  it('top-bottom', () =>
    expect(preset(PLAIN, range, 'top-bottom')).toBe(String.raw`\begin{tabular}{lcr}
Fruit & Colour & Weight \\
\cline{1-2}
Apple & red & 182 \\
Pear & green & 178 \\
\cline{1-2}
\end{tabular}`));
  it('top-thick-bottom', () =>
    expect(preset(PLAIN, range, 'top-thick-bottom')).toBe(String.raw`% packages: makecell
\begin{tabular}{lcr}
Fruit & Colour & Weight \\
\cline{1-2}
Apple & red & 182 \\
Pear & green & 178 \\
\Xcline{1-2}{1pt}
\end{tabular}`));
  it('double-bottom', () =>
    expect(preset(PLAIN, range, 'double-bottom')).toBe(String.raw`% packages: hhline
\begin{tabular}{lcr}
Fruit & Colour & Weight \\
Apple & red & 182 \\
Pear & green & 178 \\
\hhline{==~}
\end{tabular}`));
});

describe('a lined-up table', () => {
  const range: CellRange = {top:1,left:1,bottom:2,right:2};
  it('bottom', () =>
    expect(preset(ALIGNED, range, 'bottom')).toBe(String.raw`\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  Apple & red    & 182    \\
  Pear  & green  & 178    \\
  \cline{2-3}
\end{tabular}`));
  it('top', () =>
    expect(preset(ALIGNED, range, 'top')).toBe(String.raw`\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  \cline{2-3}
  Apple & red    & 182    \\
  Pear  & green  & 178    \\
\end{tabular}`));
  it('left', () =>
    expect(preset(ALIGNED, range, 'left')).toBe(String.raw`\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  \multicolumn{1}{l|}{Apple} & red    & 182    \\
  \multicolumn{1}{l|}{Pear}  & green  & 178    \\
\end{tabular}`));
  it('right', () =>
    expect(preset(ALIGNED, range, 'right')).toBe(String.raw`\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  Apple & red    & \multicolumn{1}{r|}{182}    \\
  Pear  & green  & \multicolumn{1}{r|}{178}    \\
\end{tabular}`));
  it('none', () => expect(preset(ALIGNED, range, 'none')).toBe('(unchanged)'));
  it('all', () =>
    expect(preset(ALIGNED, range, 'all')).toBe(String.raw`\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  \cline{2-3}
  \multicolumn{1}{l|}{Apple} & \multicolumn{1}{c|}{red}    & \multicolumn{1}{r|}{182}    \\
  \cline{2-3}
  \multicolumn{1}{l|}{Pear}  & \multicolumn{1}{c|}{green}  & \multicolumn{1}{r|}{178}    \\
  \cline{2-3}
\end{tabular}`));
  it('outside', () =>
    expect(preset(ALIGNED, range, 'outside')).toBe(String.raw`\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  \cline{2-3}
  \multicolumn{1}{l|}{Apple} & red    & \multicolumn{1}{r|}{182}    \\
  \multicolumn{1}{l|}{Pear}  & green  & \multicolumn{1}{r|}{178}    \\
  \cline{2-3}
\end{tabular}`));
  it('inside', () =>
    expect(preset(ALIGNED, range, 'inside')).toBe(String.raw`\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  Apple & \multicolumn{1}{c|}{red}    & 182    \\
  \cline{2-3}
  Pear  & \multicolumn{1}{c|}{green}  & 178    \\
\end{tabular}`));
  it('inside-h', () =>
    expect(preset(ALIGNED, range, 'inside-h')).toBe(String.raw`\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  Apple & red    & 182    \\
  \cline{2-3}
  Pear  & green  & 178    \\
\end{tabular}`));
  it('inside-v', () =>
    expect(preset(ALIGNED, range, 'inside-v')).toBe(String.raw`\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  Apple & \multicolumn{1}{c|}{red}    & 182    \\
  Pear  & \multicolumn{1}{c|}{green}  & 178    \\
\end{tabular}`));
  it('thick-box', () =>
    expect(preset(ALIGNED, range, 'thick-box')).toBe(String.raw`% packages: array, makecell
\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  \Xcline{2-3}{1pt}
  \multicolumn{1}{l!{\vrule width 1pt}}{Apple} & red    & \multicolumn{1}{r!{\vrule width 1pt}}{182}    \\
  \multicolumn{1}{l!{\vrule width 1pt}}{Pear}  & green  & \multicolumn{1}{r!{\vrule width 1pt}}{178}    \\
  \Xcline{2-3}{1pt}
\end{tabular}`));
  it('top-bottom', () =>
    expect(preset(ALIGNED, range, 'top-bottom')).toBe(String.raw`\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  \cline{2-3}
  Apple & red    & 182    \\
  Pear  & green  & 178    \\
  \cline{2-3}
\end{tabular}`));
  it('top-thick-bottom', () =>
    expect(preset(ALIGNED, range, 'top-thick-bottom')).toBe(String.raw`% packages: makecell
\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  \cline{2-3}
  Apple & red    & 182    \\
  Pear  & green  & 178    \\
  \Xcline{2-3}{1pt}
\end{tabular}`));
  it('double-bottom', () =>
    expect(preset(ALIGNED, range, 'double-bottom')).toBe(String.raw`% packages: hhline
\begin{tabular}{lcr}
  Fruit & Colour & Weight \\
  Apple & red    & 182    \\
  Pear  & green  & 178    \\
  \hhline{~==}
\end{tabular}`));
});
describe('styles', () => {
  it('double: \\hhline where it meets the new vertical rules', () =>
    expect(preset(HLINE, { top: 1, left: 1, bottom: 2, right: 2 }, 'all', { line: 'double' })).toBe(String.raw`% packages: hhline
\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hhline{-||=||=||}
\multicolumn{1}{l||}{Apple} & \multicolumn{1}{c||}{red} & \multicolumn{1}{r||}{182} \\
\hhline{~||=||=||}
\multicolumn{1}{l||}{Pear} & \multicolumn{1}{c||}{green} & \multicolumn{1}{r||}{178} \\
\hhline{~||=||=||}
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('thick with a width', () =>
    expect(preset(HLINE, { top: 1, left: 1, bottom: 2, right: 2 }, 'outside', { line: 'thick', width: '2pt' })).toBe(String.raw`% packages: array, makecell
\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\cline{1-1}\Xcline{2-3}{2pt}
\multicolumn{1}{l!{\vrule width 2pt}}{Apple} & red & \multicolumn{1}{r!{\vrule width 2pt}}{182} \\
\multicolumn{1}{l!{\vrule width 2pt}}{Pear} & green & \multicolumn{1}{r!{\vrule width 2pt}}{178} \\
\Xcline{2-3}{2pt}
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('a colour: \\arrayrulecolor around the rule, back to black after', () =>
    expect(preset(HLINE, { top: 1, left: 1, bottom: 2, right: 2 }, 'bottom', { line: 'single', colour: 'red' })).toBe(String.raw`% packages: xcolor
\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
Apple & red & 182 \\
Pear & green & 178 \\
\arrayrulecolor{red}\cline{2-3}\arrayrulecolor{black}
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('a colour on part of a column: \\color in the \\multicolumn', () =>
    expect(preset(HLINE, { top: 1, left: 1, bottom: 2, right: 2 }, 'right', { line: 'single', colour: 'red' })).toBe(String.raw`% packages: array, xcolor
\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
Apple & red & \multicolumn{1}{r!{\color{red}\vline}}{182} \\
Pear & green & \multicolumn{1}{r!{\color{red}\vline}}{178} \\
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it("booktabs' style in an \\hline table: \\midrule inside", () =>
    expect(preset(HLINE, { top: 1, left: 0, bottom: 1, right: 2 }, 'bottom', { line: 'booktabs' })).toBe(String.raw`% packages: booktabs
\begin{tabular}{lcr}
\hline
Fruit & Colour & Weight \\
\hline
Apple & red & 182 \\
\midrule
Pear & green & 178 \\
Plum & purple & 65 \\
\hline
\end{tabular}`));
  it('a table with no rules, in a document with booktabs (the option)', () =>
    expect(preset(PLAIN, { top: 0, left: 0, bottom: 2, right: 2 }, 'top-bottom', { line: 'single' }, { booktabs: true })).toBe(String.raw`% packages: booktabs
\begin{tabular}{lcr}
\toprule
Fruit & Colour & Weight \\
Apple & red & 182 \\
Pear & green & 178 \\
\bottomrule
\end{tabular}`));
  it('the whole table outside: the spec and \\hline', () =>
    expect(preset(PLAIN, { top: 0, left: 0, bottom: 2, right: 2 }, 'outside', { line: 'single' })).toBe(String.raw`\begin{tabular}{|lcr|}
\hline
Fruit & Colour & Weight \\
Apple & red & 182 \\
Pear & green & 178 \\
\hline
\end{tabular}`));
  it('the whole table, all double: || and \\hhline', () =>
    expect(preset(PLAIN, { top: 0, left: 0, bottom: 2, right: 2 }, 'all', { line: 'double' })).toBe(String.raw`% packages: hhline
\begin{tabular}{||l||c||r||}
\hhline{||=||=||=||}
Fruit & Colour & Weight \\
\hhline{||=||=||=||}
Apple & red & 182 \\
\hhline{||=||=||=||}
Pear & green & 178 \\
\hhline{||=||=||=||}
\end{tabular}`));
  it('a red rule in a booktabs table', () =>
    expect(preset(BOOK, { top: 1, left: 0, bottom: 2, right: 2 }, 'bottom', { line: 'single', colour: 'red' })).toBe(String.raw`% packages: booktabs, xcolor
\begin{tabular}{lrr}
\toprule
Name & A & B \\
\midrule
x & 1 & 2 \\
y & 3 & 4 \\
\arrayrulecolor{red}\midrule\arrayrulecolor{black}
z & 5 & 6 \\
\bottomrule
\end{tabular}`));
  it('none on a whole booktabs table', () =>
    expect(preset(BOOK, { top: 0, left: 0, bottom: 3, right: 2 }, 'none', { line: 'single' })).toBe(String.raw`\begin{tabular}{lrr}
Name & A & B \\
x & 1 & 2 \\
y & 3 & 4 \\
z & 5 & 6 \\
\end{tabular}`));
  it('none on a whole ruled table: the spec loses its rules', () =>
    expect(preset(RULED, { top: 0, left: 0, bottom: 2, right: 2 }, 'none', { line: 'single' })).toBe(String.raw`\begin{tabular}{lcr}
a & b & c \\
d & e & f \\
g & h & i \\
\end{tabular}`));
  it('inside-v double in a ruled table: || in the spec', () =>
    expect(preset(RULED, { top: 0, left: 0, bottom: 2, right: 2 }, 'inside-v', { line: 'double' })).toBe(String.raw`\begin{tabular}{|l||c||r|}
\hline
a & b & c \\
d & e & f \\
g & h & i \\
\hline
\end{tabular}`));
  it('a thick red box on whole rows: \\specialrule, as makecell takes no colour', () =>
    expect(preset(PLAIN, { top: 1, left: 0, bottom: 2, right: 2 }, 'thick-box', { line: 'single', colour: 'red' })).toBe(String.raw`% packages: array, booktabs, xcolor
\begin{tabular}{lcr}
Fruit & Colour & Weight \\
\arrayrulecolor{red}\specialrule{1pt}{0pt}{0pt}\arrayrulecolor{black}
\multicolumn{1}{!{\color{red}\vrule width 1pt}l}{Apple} & red & \multicolumn{1}{r!{\color{red}\vrule width 1pt}}{182} \\
\multicolumn{1}{!{\color{red}\vrule width 1pt}l}{Pear} & green & \multicolumn{1}{r!{\color{red}\vrule width 1pt}}{178} \\
\arrayrulecolor{red}\specialrule{1pt}{0pt}{0pt}\arrayrulecolor{black}
\end{tabular}`));
});

describe('reading', () => {
  it("booktabs' rules by their widths, cmidrules on two lines, a spec's double, thick and coloured rules", () => {
    const t = String.raw`\begin{tabular}{l||c!{\vrule width 2pt}r!{\color{blue}\vline}}
\toprule
a & b & c \\
\midrule[\heavyrulewidth]
d & e & f \\
\cmidrule(lr){1-2}\cmidrule{3-3}\morecmidrules\cmidrule{3-3}
g & h & i \\
\specialrule{1.5pt}{1pt}{1pt}
j & k & l \\
\bottomrule[2pt]
\end{tabular}`;
    expect(short(bordersOf(grid(t)))).toBe(
      ['h h,h,h | h,h,h | l,l,d | t 1.5pt,t 1.5pt,t 1.5pt | t 2pt,t 2pt,t 2pt', 'v .,d,t 2pt,s blue | .,d,t 2pt,s blue | .,d,t 2pt,s blue | .,d,t 2pt,s blue'].join('\n'),
    );
  });
  it('\\arrayrulecolor until it changes, \\hline\\hline, makecell (black), \\hhline, a \\multicolumn\'s rules', () => {
    const t = String.raw`\begin{tabular}{|l|c|}
\arrayrulecolor{red}\hline
a & b \\
\hline\hline
c & \multicolumn{1}{c||}{d} \\
\arrayrulecolor{black}\Xhline{1pt}
e & f \\
\Xcline{1-1}{0.8pt}\cline{2-2}
\multicolumn{2}{|c|}{g} \\
\hhline{|=|-|}
h & i \\
\hhline{|*{2}{=|}}
\end{tabular}`;
    expect(short(bordersOf(grid(t)))).toBe(
      ['h s red,s red | d red,d red | t 1pt,t 1pt | t 0.8pt,s | d,s | d,d', 'v s red,s red,s red | s red,s red,d red | s,s,s | s,.,s | s,s,s'].join('\n'),
    );
  });
  it("makecell's rules are black whatever \\arrayrulecolor says", () => {
    const t = String.raw`\begin{tabular}{ll}
\arrayrulecolor{red}\Xhline{1pt}
a & b \\
\Xcline{1-1}{1pt}\cline{2-2}
\end{tabular}`;
    expect(short(bordersOf(grid(t)))).toBe(['h t 1pt,t 1pt | t 1pt,s red', 'v .,.,.'].join('\n'));
  });
  it("an \\hhline it does not read is marked by its source", () => {
    const m = bordersOf(grid(String.raw`\begin{tabular}{ll}
a & b \\
\hhline{>{\arrayrulecolor{red}}--}
c & d \\
\end{tabular}`));
    expect(m.h[1]!.map((l) => l?.source)).toEqual(['hhline', 'hhline']);
  });
  it('edges past a short row and inside merged cells have no line', () => {
    const m = bordersOf(grid(String.raw`\begin{tabular}{|l|l|l|}
\hline
\multicolumn{2}{|c|}{a} & b \\
c \\
\hline
\end{tabular}`));
    expect(short(m)).toBe(['h s,s,s | .,.,. | s,s,s', 'v s,.,s,s | s,s,.,.'].join('\n'));
  });
});

describe('setEdges', () => {
  const t = String.raw`\begin{tabular}{ll}
\hline
a & b \\
\hline
\end{tabular}`;
  it('takes a line away (null): what is left of a full rule is a \\cline', () =>
    expect(outcome(t, setEdges(grid(t), [{ kind: 'h', boundary: 1, col: 1 }], null))).toBe(String.raw`\begin{tabular}{ll}
\hline
a & b \\
\cline{1-1}
\end{tabular}`));
  it('a vertical edge in every row is the spec', () =>
    expect(outcome(t, setEdges(grid(t), [{ kind: 'v', row: 0, boundary: 2 }], { line: 'single' }))).toBe(String.raw`\begin{tabular}{ll|}
\hline
a & b \\
\hline
\end{tabular}`));
  it('refuses an edge outside the table', () =>
    expect(outcome(t, setEdges(grid(t), [{ kind: 'h', boundary: 3, col: 0 }], { line: 'single' }))).toBe('refused: no horizontal edge at boundary 3, column 1'));
  it('a style already there changes nothing (a single line where booktabs\' heavy rule stands)', () => {
    const b = String.raw`\begin{tabular}{ll}
\toprule
a & b \\
\bottomrule
\end{tabular}`;
    expect(outcome(b, setEdges(grid(b), [{ kind: 'h', boundary: 0, col: 0 }, { kind: 'h', boundary: 1, col: 1 }], { line: 'single' }))).toBe('(unchanged)');
  });
});

describe('ranges', () => {
  it('grow over the merged cells they cut', () => {
    const g = grid(String.raw`\begin{tabular}{lll}
\multirow{2}{*}{a} & \multicolumn{2}{c}{b} \\
 & c & d \\
e & f & g \\
\end{tabular}`);
    expect(borderRange(g, { top: 1, left: 0, bottom: 1, right: 0 })).toEqual({ top: 0, left: 0, bottom: 1, right: 0 });
    expect(borderRange(g, { top: 0, left: 2, bottom: 0, right: 2 })).toEqual({ top: 0, left: 1, bottom: 0, right: 2 });
    expect(borderRange(g, { top: 1, left: 0, bottom: 1, right: 1 })).toEqual({ top: 0, left: 0, bottom: 1, right: 2 });
    expect(borderRange(g, { top: 2, left: 2, bottom: 2, right: 2 })).toEqual({ top: 2, left: 2, bottom: 2, right: 2 });
    expect(borderRange(g, { top: 5, left: 5, bottom: 6, right: 6 })).toBeNull();
  });
  it("name each preset's edges, in groups by style", () => {
    const g = grid(PLAIN);
    const r: CellRange = { top: 1, left: 1, bottom: 2, right: 2 };
    const name = (e: Edge): string => (e.kind === 'h' ? `h${e.boundary},${e.col}` : `v${e.row},${e.boundary}`);
    const of = (p: BorderPreset): string[][] => presetEdges(g, r, p, { line: 'single' }).map((gr) => gr.edges.map(name));
    expect(of('outside')).toEqual([['h1,1', 'h1,2', 'h3,1', 'h3,2', 'v1,1', 'v2,1', 'v1,3', 'v2,3']]);
    expect(of('inside')).toEqual([['h2,1', 'h2,2', 'v1,2', 'v2,2']]);
    expect(presetEdges(g, r, 'top-thick-bottom', { line: 'single', colour: 'red' }).map((gr) => gr.style)).toEqual([
      { line: 'single', colour: 'red' },
      { line: 'thick', colour: 'red', width: '1pt' },
    ]);
    expect(presetEdges(g, r, 'none', { line: 'double' })[0]!.style).toBeNull();
  });
});

describe('refusals and notes', () => {
  it('a spec it cannot count', () =>
    expect(preset(String.raw`\begin{tabular}{\cols}
a & b \\
\end{tabular}`, { top: 0, left: 0, bottom: 0, right: 0 }, 'bottom')).toBe('refused: the column spec cannot be counted'));
  const shown = String.raw`\begin{tabular}{ll}
\hline
a & b \\
\input{rows}
\end{tabular}`;
  it('vertical edges when a row is shown; horizontal ones are written', () => {
    expect(preset(shown, { top: 0, left: 0, bottom: 0, right: 0 }, 'right')).toBe('refused: a row is shown, not editable: rows read from a file by \\input');
    expect(preset(shown, { top: 0, left: 0, bottom: 0, right: 1 }, 'bottom')).toBe(String.raw`\begin{tabular}{ll}
\hline
a & b \\
\hline
\input{rows}
\end{tabular}`);
  });
  it('an \\hhline it does not read, where the edit would change it', () => {
    const t = String.raw`\begin{tabular}{ll}
\hline
a & b \\
\hhline{>{\arrayrulecolor{red}}--}
c & d \\
\end{tabular}`;
    expect(preset(t, { top: 1, left: 0, bottom: 1, right: 1 }, 'top', { line: 'double' })).toBe(
      'refused: an \\hhline at boundary 1 has an argument this editor does not read; it is changed by hand',
    );
    expect(preset(t, { top: 0, left: 0, bottom: 0, right: 0 }, 'top', { line: 'double' })).toBe(String.raw`% packages: hhline
\begin{tabular}{ll}
\hhline{=-}
a & b \\
\hhline{>{\arrayrulecolor{red}}--}
c & d \\
\end{tabular}`);
  });
  it('\\verb in a cell that a rule on part of a column would put in a \\multicolumn', () =>
    expect(preset(String.raw`\begin{tabular}{ll}
\verb|x| & b \\
c & d \\
\end{tabular}`, { top: 0, left: 0, bottom: 0, right: 0 }, 'right')).toBe(
      'refused: a cell holds \\verb, which TeX refuses inside the \\multicolumn a rule on part of a column needs (row 1)',
    ));
  it('a coloured thick rule over part of a row (makecell takes no colour)', () =>
    expect(preset(PLAIN, { top: 1, left: 1, bottom: 2, right: 2 }, 'thick-box', { line: 'single', colour: 'red' })).toBe(
      "refused: a thick rule over part of a row is makecell's \\Xcline, which takes no colour (\\arrayrulecolor): a thick rule there is black, a coloured one single",
    ));
  it('a coloured double beside a black rule on one \\hhline', () =>
    expect(preset(HLINE, { top: 0, left: 1, bottom: 0, right: 1 }, 'double-bottom', { line: 'single', colour: 'red' })).toBe(
      'refused: a double line here is drawn with \\hhline, which draws only single and double lines of one colour',
    ));
  it('notes the edges inside merged cells it leaves', () => {
    const r = setBorders(grid(SPANS), { top: 0, left: 0, bottom: 2, right: 2 }, 'all', { line: 'single' });
    expect(r.ok && r.notes).toEqual([
      'Vertical edges inside a merged cell (\\multicolumn) were left: a merged cell has no rules inside it.',
      'Horizontal edges inside a merged cell (\\multirow) were left: a rule there would cross its text.',
    ]);
  });
  it('notes vertical rules in a booktabs table, and booktabs rules in an \\hline table', () => {
    const v = setBorders(grid(BOOK), { top: 1, left: 0, bottom: 1, right: 0 }, 'left', { line: 'single' });
    expect(v.ok && v.againstBooktabs).toBe(true);
    expect(v.ok && v.notes?.[0]).toMatch(/^This table uses booktabs.*Publication Quality/);
    const h = setBorders(grid(HLINE), { top: 1, left: 0, bottom: 1, right: 2 }, 'bottom', { line: 'booktabs' });
    expect(h.ok && h.notes).toEqual(["This table's rules are \\hline and \\cline: booktabs' rules were mixed in."]);
    expect(h.ok && h.againstBooktabs).toBeUndefined();
  });
});

describe("a row's first cell", () => {
  it('is held off by {} when the rule before it is taken away', () =>
    expect(preset(String.raw`\begin{tabular}{ll}
a & b \\
\hline
[x] & y \\
\end{tabular}`, { top: 1, left: 0, bottom: 1, right: 1 }, 'none')).toBe(String.raw`\begin{tabular}{ll}
a & b \\
{}[x] & y \\
\end{tabular}`));
  const mid = (n: number): Array<{ edge: Edge; line: BorderLine }> => Array.from({ length: n }, (_, c) => ({ edge: { kind: 'h', boundary: 1, col: c }, line: { style: 'light', source: 'midrule' } }));
  it("and when booktabs' rule before it would take its [ (or, in a longtable, its ()", () => {
    for (const [t, want] of [
      [String.raw`\begin{tabular}{ll}
a & b \\
\hline
[x] & y \\
\end{tabular}`, String.raw`% packages: booktabs
\begin{tabular}{ll}
a & b \\
\midrule
{}[x] & y \\
\end{tabular}`],
      [String.raw`\begin{longtable}{ll}
a & b \\
\hline
(x) & y \\
\end{longtable}`, String.raw`% packages: booktabs
\begin{longtable}{ll}
a & b \\
\midrule
{}(x) & y \\
\end{longtable}`],
      [String.raw`\begin{tabular}{ll}
a & b \\
\hline
(x) & y \\
\end{tabular}`, String.raw`% packages: booktabs
\begin{tabular}{ll}
a & b \\
\midrule
(x) & y \\
\end{tabular}`],
    ] as const)
      expect(outcome(t, setEdgeLines(grid(t), mid(2)))).toBe(want);
  });
  it('keeps a control word apart from the letters after it', () =>
    expect(preset(String.raw`\begin{tabular}[t]{l}top\\aligned\end{tabular}`, { top: 0, left: 0, bottom: 0, right: 0 }, 'bottom')).toBe(
      String.raw`\begin{tabular}[t]{l}top\\ \hline aligned\end{tabular}`,
    ));
  it('an empty first cell put in a \\multicolumn keeps the blank before its &', () =>
    expect(preset(SPANS, { top: 1, left: 0, bottom: 1, right: 0 }, 'none')).toContain('\n \\multicolumn{1}{l}{} & Low & High \\\\\n'));
});

describe('every preset with every style, and the old lines set back: the text byte for byte', () => {
  const STYLES: BorderStyle[] = [{ line: 'single' }, { line: 'double' }, { line: 'thick', width: '0.8pt' }, { line: 'single', colour: 'red' }, { line: 'booktabs' }];
  for (const [name, t] of Object.entries({ HLINE, BOOK, RULED, SPANS, PLAIN, ALIGNED, ONLINE })) {
    it(name, () => {
      const g = grid(t);
      const before = bordersOf(g);
      const ranges: CellRange[] = [];
      for (let r = 0; r < g.rows.length; r++) for (let c = 0; c < g.columns; c++) ranges.push({ top: r, left: c, bottom: r, right: c });
      for (let r = 0; r < g.rows.length; r++) ranges.push({ top: r, left: 0, bottom: r, right: g.columns - 1 });
      for (let c = 0; c < g.columns; c++) ranges.push({ top: 0, left: c, bottom: g.rows.length - 1, right: c });
      ranges.push({ top: 0, left: 0, bottom: g.rows.length - 1, right: g.columns - 1 });
      let done = 0;
      for (const range of ranges)
        for (const p of BORDER_PRESETS)
          for (const style of STYLES) {
            const r = setBorders(g, range, p, style);
            if (!r.ok) {
              expect(r.why).toMatch(/\\Xcline, which takes no colour|\\hhline, which draws only/);
              continue;
            }
            const after = applyReplacements(t, r.replacements);
            const asked = presetEdges(g, range, p, style).flatMap((gr) => gr.edges);
            const back = setEdgeLines(grid(after), asked.map((e) => ({ edge: e, line: edgeLine(before, e) })));
            if (!back.ok) throw new Error(back.why);
            const text = applyReplacements(after, back.replacements);
            const where = `${p} ${JSON.stringify(style)} on ${JSON.stringify(range)}\n${after}`;
            // with every rule taken away, the table no longer shows where its rules go (on the row's line)
            if (name === 'ONLINE' && p === 'none' && range.top === 0 && range.bottom === g.rows.length - 1 && range.left === 0 && range.right === g.columns - 1) {
              expect(short(bordersOf(grid(text))), where).toBe(short(before));
              continue;
            }
            expect(text, where).toBe(t);
            done++;
          }
      expect(done).toBeGreaterThan(900);
    });
  }
});
