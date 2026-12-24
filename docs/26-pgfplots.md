# 26. pgfplots in the picture editor (design, and stages P1 to P6 as built)

A pgfplots axis of a paper opened in the picture window
(`22-tikz-editor.md`) and edited as what it is: limits, labels, legend,
grid and scales; each plot's style; inline data points dragged in data
coordinates or typed in a table; plots added, removed and reordered. Every
change is a small replacement of the author's text, checked by the next run,
and Apply writes it into the paper as one Undo step, as for any picture.

Status (2026-12-23): designed, and stage P1 built on `agent/pgfplots`: the
model in `packages/tikz` (`pgfplots.ts` reads axes from the text, `axis.ts`
reads the run's new axis records and matches the two, `axisedit.ts` makes the
edits), additive records in the capture macros, a corpus of six made-up
papers, and tests through real runs. No window code: plot mode (§5) and
Insert → Plot… (§6) are later stages (§10). Until they come, an axis stays
what `22` §5 made it, a shown item ("an environment (axis) the parser does
not read"); the report now also counts each axis's plots and data points.
Stages P2 to P6 (plot mode, points and plots, Insert → Plot…, data files,
groupplot panels and 3d axes) followed on `agent/pgfplots-mode`: §12.

Figures marked *measured* come from runs of TeXforge's own pdfTeX on its
built-in tree (pgf 3.1.11, pgfplots 1.18.1), Apple M4 Max, load average 6 to
12 from other work. The decisions for the owner are in §9.

## 0. Words

**Axis.** One `axis`, `semilogxaxis`, `semilogyaxis`, `loglogaxis`,
`polaraxis` (and pgfplots' other kinds) environment, or one panel of a
`groupplot` (from a `\nextgroupplot` to the next).
**Plot.** One `\addplot` or `\addplot3` statement, to its `;`.
**Source.** Where a plot's data come from: inline `coordinates {…}`, an
inline `table {…}`, a table from a file or from a macro
(`\pgfplotstableread`), an expression (`{x^2}`, `(cos(x), sin(x))`), `fill
between`, or something the editor does not read (`gnuplot`, `shell`,
`graphics`).
**Data point.** One point of an inline source: `(x,y)` in `coordinates`, one
data row of an inline table.
**Limits.** `xmin`, `xmax`, … as written (absent: pgfplots computes them) and
as computed: what pgfplots drew with, reported by the run.
**Map.** The affine map from data (their logarithms on a log axis) to the
picture's canvas, reported by the run (§3.3).
**Confirmed.** A plot whose every data point the map puts within 0.3 pt of
something the run drew for it: a mark, a point of its path, the end of a bar.
**Plot mode.** The picture window's mode for an axis (§5).
Picture, item, working copy, capture, check, shown and block are `22` §0's.

## 1. What authors write

Nothing here was measured on real papers: agents do not read the owner's
documents. The forms below are from pgfplots' manual and code (1.18.1) and
from how plots are commonly written; the corpus has one or more of each.

### 1.1 The corpus

Six made-up papers, 32 pictures with 33 axes and 46 `\addplot`s (two of them inside loops):

| Paper | Pictures | What it has |
| --- | --- | --- |
| `pgfplots-lines.tex` | 7 | coordinates with labels, limits, grid and `\addlegendentry`; two expressions with axis-wide `domain`/`samples`, a `\legend{…}` list and `legend pos`; `cycle list name`, `\addplot+[…]`, a style from `\pgfplotsset` (`\addplot[measured]`); two inline tables, one with `x=`/`y=` columns and a comment after its header; `row sep=\\`; a parametric curve with `axis equal`, `axis lines=middle`; an axis named and placed beside a node |
| `pgfplots-scatter.tex` | 5 | `only marks` with fixed limits; two groups of marks with a legend; error bars (`+- (0,0.3)`, `y explicit`); `scatter`, `point meta=explicit`, `[meta]` values and a `colorbar`; `nodes near coords` |
| `pgfplots-bars.tex` | 5 | `ybar` side by side with `bar width`; `ybar stacked`; `xbar` with `yticklabels`; `symbolic x coords`; a histogram (`ybar interval`, `hist`, `statistics` library) |
| `pgfplots-log.tex` | 4 | `semilogyaxis` with `grid=both`; `loglogaxis` with limits; `xmode=log, log basis x=2`; `x dir=reverse` with `xtick distance` and `minor y tick num` |
| `pgfplots-more.tex` | 8 | `fill between` of named paths; `\closedcycle`; a 2 × 1 `groupplot`; a `polaraxis`; `\addplot3[surf]` with `view`; plots made by `\foreach` and `\pgfplotsinvokeforeach`; `coordinates {\pts}` from a macro; `\draw` and `\node` with `axis cs` inside an axis |
| `pgfplots-files/paper.tex` (+ `data.csv`, `growth.dat`) | 3 | `table[x=year, y=sales, col sep=comma] {data.csv}` twice with a `\legend`; a whitespace table with a header from a `.dat` file; a table read into a macro (`\pgfplotstableread{growth.dat}\growth`) |

The five top-level papers are in `corpus.test.ts` like the rest of the corpus
(each typesets without an error, plain and per picture; the pages with the
capture macros are the pages without them; marks change nothing; a golden
report). The folder paper needs its data files beside it, which the corpus
test's in-memory project does not hold, so `axis.test.ts` runs it with its
folder's files (`test/axis-run.ts`). *Measured:* all 32 pictures pass, and
the corpus test passes for all 26 papers (53 tests) with the new capture
macros.

### 1.2 Forms

- **Option lists everywhere.** Axis options in `\begin{axis}[…]`, often one
  per line with comments; plot options in `\addplot[…]`, after the source
  keyword (`table[x=n] {…}`), and in `\pgfplotsset{…}` styles in the
  preamble (`every axis/.append style`, named styles). The editor reads the
  axis's and the plot's own lists, writes into them, and never into a
  preamble style (an edit there would change every axis that uses it).
- **`\addplot`, `\addplot+`, `\addplot[…]`.** No options: the plot takes
  the cycle list's next style. `\addplot+[…]` adds to that style.
  `\addplot[…]` *replaces* it. So a colour given to an option-less plot must
  be written `\addplot+[red]`, or the plot would lose its marks (§4.4).
- **Data.** `coordinates {(0,1) (1,2)}` with optional `+- (ex,ey)` and
  `[meta]` after a point; inline tables with a header row (pgfplots takes the
  first row as names when one of its cells is not a number), columns
  separated by blanks (or `col sep=comma`, `&`, …), rows by line ends (or
  `row sep=\\`), `#` comment lines in files; columns chosen by `x=`, `y=`, `x index=`,
  computed by `x expr=`; tables from files beside the paper.
- **Expressions** with `domain=a:b` and `samples=n` on the plot or the
  axis.
- **Legends** three ways: `\addlegendentry{…}` after each plot (entries
  appended in order: the *i*th entry labels the *i*th plot that is not
  `forget plot`), one `\legend{a, b, c}` list (which overrides every other
  entry; `\\` may separate entries instead of commas), or `legend
  entries={…}` in the axis's options.
- **Loops and macros:** `\foreach`, `\pgfplotsinvokeforeach` and macros
  that expand to plots or to coordinates; `gnuplot` and `shell` sources.

### 1.3 A trap the corpus found

A comment after a table row takes the row's line end with it: TeX drops the
`%`, the rest of the line *and the newline*, so pgfplots reads the next row
on the same line. *Measured:* in `pgfplots-lines.tex` picture 4 the header
`n u % a comment` made pgfplots read `n u 1 0.4` as the header and draw three
points for four rows. The reader therefore marks a table with a comment
after a row as not read (`a comment after a row`): its points are shown, and
an edit there could not be trusted. A line that is all comment is fine
(*measured*: a `%` line between rows, three points drawn for three rows). A
`#` line, pgfplots' comment in a data file, is an error inside a paper
(*measured*: "Illegal parameter number", TeX's parameter character); the
reader skips it as pgfplots does, and the run's errors say the rest.

## 2. Reading an axis

The parser (`22` §1.2) keeps `\begin{axis}…\end{axis}` as one opaque item
and that does not change: no line of `parse.ts` changed. `pgfplots.ts`
reads the item's span again as an axis (`readAxis(text, span)`), with its
own copy of the parser's lexing rules (groups, comments, the `;` outside
groups) so that `parse.ts` stays as it is.

### 2.1 The parts

An axis is its environment's options (or, for a groupplot panel, its
`\nextgroupplot`'s, with the environment's options as `shared`), and its
body as a list of **parts**, each with its span:

| Part | Read | Written by edits |
| --- | --- | --- |
| `plot` | `\addplot`/`\addplot3`, `+`, options, source, the tail before `;` (`\closedcycle`, nodes) | yes |
| `legendentry` | `\addlegendentry[…]{…}` (and `…expanded`) | yes |
| `legend` | `\legend{…}`, its entries (commas or `\\`) | yes |
| `nextgroupplot` | `\nextgroupplot[…]`: a groupplot's panel begins | its options |
| `loop` | `\foreach …`, `\pgfplotsinvokeforeach{…}{…}`, … to the end of their body | never |
| `other` | `\draw … ;`, `\node … ;`, `\pgfplotsset{…}`, environments, anything else | never |

Between parts there are only blanks and comments. *Measured:* over the 38
axes of the corpus (the new papers, `plots.tex`, `libraries.tex`), every
part lies in order inside the body with nothing but blanks and comments
between (`pgfplots.test.ts`). Edits are replacements of spans inside parts
or inserted between them, so untouched bytes are never produced again.

Option lists are read as the parser reads them, with one difference: a
comment between entries is not part of the next entry (`[xmin=0, % left` on
one line, `xmax=5]` on the next reads as `xmin`, `xmax`). The keys keep
pgfkeys' rule that the last one wins (`findOption` reads from the end).

### 2.2 Sources

- **`coordinates`:** each point's parentheses, its two or three components
  (a number, or `null` for a symbolic coordinate or a macro), its error and
  meta spans. A macro instead of points (`{\pts}`) leaves the source not
  read (`a macro (\pts)`).
- **Inline tables:** the body's rows (line ends, or `\\` with `row sep=\\`),
  each row's cells with their spans; the header by pgfplots' rule (`header=`
  honoured); the columns of x and y by `x=`/`y=` (names), `x index=`/`y
  index=`, else 0 and 1; a computed column (`x expr=`) is none. Not read:
  `skip first n`, `ignore chars`, `comment chars`, other `row sep`s, rows of
  unequal length, a comment after a row (§1.3).
- **Tables from files and macros:** the file's name or the macro, never
  their contents in stage P1 (§4.8).
- **Expressions:** the expression's span (inside `{…}`, or `(…)` for a
  parametric one, or after the `expression` keyword).
- **`fill between`, `gnuplot`, `shell`, `graphics`:** named, not read.

### 2.3 Limits as written and as computed

`limitWritten` gives `xmin=…` as written (null when pgfplots computes it);
the run gives the limits pgfplots drew with (§3.2): computed limits include
`enlargelimits`' margin, so an axis without written limits has drawn limits
a little wider than its data. Both are shown in plot mode's fields: the
written value, or the computed one in grey.

### 2.4 Plots the text cannot count

A `loop` part, or an unknown command at the body's top level (`\myplots`),
may make plots the text does not show one by one: the axis's `loops` flag is
set and no plot is matched (`plots made by a loop or a macro: each is
shown`); axis-level edits (limits, labels, legend position, grid, scales)
still work, since they do not depend on the plots. *Measured:* `pgfplots-more`
picture 6 (a `\foreach` making three plots and a `\pgfplotsinvokeforeach`
making two) drew five plots where the text has none outside the loops.

## 3. The capture

### 3.1 Where pgfplots does what (1.18.1)

`\begin{axis}` and its kinds all begin in `\pgfplots@environment@opt[#1]`
(`\nextgroupplot` calls it directly). The body is only *collected* (the
survey phase: each `\addplot` is stored in `\pgfplots@stored@plotlist`).
`\endpgfplots@environment@opt` then computes the limits, opens the axis's
own picture (`\pgfplots@BEGIN@cell@picture`: a `tikzpicture` nested in the
image box of a node `pgfplots@low@level@shape`), draws the axis
(`\pgfplots@BEGIN@init@and@draw@axis`), loops over the stored plots calling
`\pgfplots@stored@plotlist@visualize@selected@phases` for each (its
`\plotnum` set), closes the axis (`\pgfplots@END@init@and@draw@axis`, whose
marker pass `\pgfplots@markers@visphase@after@axis` draws the marks of each
plot after the axis, on top), draws labels, title and legend
(`\pgfplots@show@label`, `\pgfplots@show@title`, `\pgfplots@createlegend`),
and ends the nested picture and the node. With `set layers` (or a library
that sets it, as `fillbetween` does) there is no nested picture: the axis
draws on the picture's own canvas.

### 3.2 The records

`tfcapture.tex` gains a block read last (after everything else, guarded by
`\endinput` so that no pgfplots conditional is ever in skipped text), active
only when the statements are wrapped and `\pgfplotsrevision` is 1.18.1 or
1.18. It checks that each macro it wraps has the parameter text it expects
(`\tf@axexpect`, as the other wraps do, `22` §1.3) and that the internals it
reads exist; on a failure it writes `AXUNSUPPORTED <what> <name>` and no axis
record, and only axes are affected. The records (all additive; old readers
count them as skipped):

| Record | Written | Says |
| --- | --- | --- |
| `AXIS <line>` | `\pgfplots@environment@opt` | an axis begins |
| `AXL <dim> <x> <y> <z>` | after `\pgfplots@BEGIN@init@and@draw@axis` | each axis `<mode>,<dir>,<min>,<max>,<basis>`: lin or log, `x dir`, the drawn limits (a log axis: logarithms to its `log basis`) |
| `AXC <x0> <y0> <x1> <y1> <x2> <y2> [<x3> <y3>]` | the same | on the axis's canvas: (xmin,ymin), (xmax,ymin), (xmin,ymax) [and (xmin,ymin,zmax)], probed with pgfplots' `rel axis cs` with reversal turned off in a group |
| `AXP <plotnum> <v\|m>` … `AXQ` | around `…visualize@selected@phases` | a plot's visualization (v: the plot loop; m: the marker pass after the axis); its S/P records lie between |
| `AXK <x> <y>` | `\pgfuseplotmark`, inside AXP…AXQ | a mark drawn there (pgf's shift, which pgfplots sets to each point) |
| `AXD <what>` … `AXD -` | around label, title and legend | which statements draw `label x`, `label y`, `title`, `legend` |
| `AXE` | after `\endpgfplots@environment@opt` | the axis ends, after its node |
| `> <minx> <miny> <maxx> <maxy>` | a nested picture ends | its bounding box on its own canvas (fields added to an existing record) |

### 3.3 The map

On the axis's canvas a data point (x, y) is at

  A + u (B − A) + v (C − A),  u = (T(x) − xmin)/(xmax − xmin), v likewise,

where A, B, C are AXC's probes and T is the identity on a linear axis and
log to the axis's basis on a log axis (pgfplots keeps log limits in that
basis: `log basis x=2` gave limits −0.4 to 4.4 for data 1 to 16). A 3d axis
adds w (D − A). For an axis in a nested picture, the nested canvas is placed
on the picture's canvas by the nested picture's lower left corner (the `>`
record) and the matrix of the node it is put in (the N record of
`pgfplots@low@level@shape`):

  canvas = M (p − (minx, miny)) + t.

`readAxisCaptures` composes these when the node's record comes; `dataToCanvas`
and `canvasToData` (2d) are the map and its inverse; `ptPerUnit` gives the
local scale (on a log axis it depends on the value).

*Measured* (`axis.test.ts`, `pgfplots-*.tex`): every inline point of every
confirmed plot is drawn within 0.3 pt of where the map puts it, in linear,
log (base e, 10 and 2), reversed and groupplot axes: 25 plots, 79 points
compared one by one, besides the bars. Placement checked separately: an axis
rotated by 30° and placed `at={(2cm,1cm)}, anchor=center`, an axis in a
`tikzpicture[scale=2]`
(its node's matrix carries the scale), and an axis on layers (no nested
picture, `xshift=1cm`). A `\coordinate (p) at (axis cs:1,2)` inside the
rotated axis, used after it, was where the map says (0.0003 pt).

`polaraxis` reports probes that are not an affine frame (AXC `0 0 0 0
62.86 0`: rel axis cs is angle and radius there); its plots are matched but
no point is placed (`a polaraxis: its map is not affine`). A 3d axis has a
map but a point dragged on the page has no depth, so its points are not
dragged.

### 3.4 Which drawing is which plot

The plot loop's AXP records are in survey order, the text's order, with three
exceptions the reader handles: **stacked plots** are drawn last first
(`reverse stacked plots`, the default: plotnums 2, 1, 0, *measured*), so a
strictly decreasing run is reversed; **`fill between`** draws outside the
plot loop (no AXP) but takes a number; **`forget plot`** does not advance
the number (a forget plot and the plot after it both had plotnum 3,
*measured*). The reader matches the k-th AXP to the k-th `\addplot` that is
not `fill between`, when the counts agree and the plotnums do not go both
ways; otherwise the axis's plots are not matched (`the run drew 5 plots where
the text has 2`). A marker pass is given to the one plot of its plotnum; when
a forget plot shares it, neither gets the marks, and its points are confirmed
by its path if they can be. Inside one plot's v pass, error bars' marks also
appear as AXK (`pgfplots-scatter` picture 3: six in the v pass, three data
marks in the m pass); data marks are taken from the m pass.

A colorbar is an axis inside the axis (`AXIS 40` inside `AXIS 38` in
`pgfplots-scatter` picture 4): counted (`inner`) and left out.

### 3.5 What the capture costs

*Measured:* `pgfplots-more` picture 6 (five plots of 25 marks) 686.1 ms
booted with the old macros against 682.8 ms with the axis records (medians of
nine, alternating), picture 1 302.7 against 303.8: within the noise. The
capture grows by 0.7 % (27,250 → 27,441 bytes) to 3.4 % (104,282 → 107,777,
one AXK per mark). XeLaTeX and LuaLaTeX write the same AXL and the same
match as pdfLaTeX for `pgfplots-lines` picture 3 (all three plots confirmed).

## 4. Editing

Each edit is a function from the axis read, the run's map where it needs one,
and an intent to `Replacement[]` (`axisedit.ts`), as in `22` §2. A key goes
where the author wrote it, else into the axis's own list (a panel: its
`\nextgroupplot`'s), else a new list right after `\begin{axis}`; a key whose
value would not change gives no replacement; an intent the text cannot say
gives null. The round-trip oracle of `22` §2.6 applies as it is: the edited
picture is typeset, and the next run must show the edit (the window's check)
and keep every other plot where it was.

### 4.1 Numbers

As `22` §2.2: the fewest decimals whose step moves less than 0.3 pt on the
page, at the axis's scale (`ptPerUnit`, from the probes on the picture's
canvas, so the picture's own scale is in it). On a log axis the scale depends on the value, so digits are
significant ones: on a 3-decade axis 60 pt high, 0.0012345 is written
`0.00123` and 123.45 is written `123`. A value within half a step of the
written one keeps its text. *Measured:* the drags of §4.3 wrote `2.333,
1.44`, `13.8, 2.35`, `4.86, 2.78`, `0.985, 1.782`, `6.74`.

### 4.2 The axis

| Edit | Function | Writes |
| --- | --- | --- |
| a limit (field) | `setLimit(text, m, axis, 'min'\|'max', v\|null)` | `xmin=v`; null removes it (pgfplots computes it) |
| an edge dragged | `dragLimit(text, m, axis, end, canvas)` | the value under the pointer becomes the limit; a drag past the other limit is refused. The axis keeps its size, so this zooms: *measured*, `xmax` 5 → 4 put x = 4 where x = 5 was (within 0.3 pt) |
| labels, title | `setLabel(text, axis, 'xlabel'\|…\|'title', s)` | in braces when `,` `=` `[` `]` would break the list; braces kept when the author had them |
| legend position | `setLegendPos` | `legend pos=north west`; null when `legend style` places the legend (`at=`), which the key would not move |
| grid | `setGrid` | `grid=major\|minor\|both`; none removes the key, or writes `grid=none` when `xmajorgrids`-style keys draw one |
| log or linear | `setMode` | `xmode=log`; the key goes when the environment says the same (`semilogyaxis`'s y). The environment is never renamed |
| ticks | `setTickDistance`, `setTicks` | `xtick distance=0.5` (an explicit `xtick` list goes), `xtick={0,1,2}` |
| stacked bars | `setStacked` | `ybar` ↔ `ybar stacked` (and xbar), `stack plots=y` ↔ off |

### 4.3 Data points

`setPoint(text, plot, i, [x, y], cap)` replaces the point's own numbers (a
table's cells, the next column kept aligned when blanks allow);
`movePoint(text, m, pm, i, canvas)` is the drag: the inverse map gives the
data under the pointer, along the plot's drag axes. Which way a plot's
points move:

- **both** for line, scatter and table plots whose points are confirmed;
- **along the bar** for `ybar`/`ycomb` (y only) and `xbar`/`xcomb` (x only):
  a bar's end follows the pointer, its place stays (bars are shifted side by
  side by the same amount for every point of a plot, which confirmation
  allows for);
- **none**, with the reason, for stacked plots (a point is drawn on the
  ones below it), `ybar interval`, `hist`, `const plot`; filters, coordinate
  transformations and symbolic coordinates (the drawn place is not the
  written value); 3d plots; plots whose points are not confirmed.

*Measured* (`axis.test.ts`): a point dragged by 12 to 21 pt and typeset again
lands within **0.019 to 0.095 pt** of the drop in a line plot, an inline
table of marks, a log-log axis, a log axis to basis 2, a reversed axis, a
rotated and placed axis, a scaled picture and an axis on layers; a bar's end
within 0.012 pt; every other point within 0.05 pt of where it was. In an axis
whose limits pgfplots computes, the next run moves the limits with the data,
so the point is not under the pointer; it is where the new map puts it
(within 0.3 pt). Plot mode should hold the drawn limits during a drag (§5.2).

`insertPoint` writes a new point in its neighbours' manner (the blanks
between points, one point per line, `(x, y)` with a space after the comma if
they have one); in a table, a row like its neighbour with columns aligned and
the columns other than x and y `nan` (pgfplots skips the point in plots
reading those columns, which is honest; the table view lets the user type
them). `deletePoint` removes a point with the blanks before it, a row with
its line. *Measured* (fast-check): insert then delete gives the text back,
for generated coordinates and tables; a set point reads back.
`setTableCell` is the table view's cell edit.

### 4.4 Style

`setPlotStyle(text, axis, plot, field, value)` for colour, mark, line (dash),
width, smooth, only marks, bar width and fill. A field is written where the
plot's options say it (a bare colour `red`, `color=`, `draw=`; `mark=`, `no
marks`; a dash key; a width key or `line width=`), else added to the plot's
options. A plot without options takes the cycle list's style, so its first
key is written `\addplot+[…]`: `[…]` alone would replace that style and drop
its marks. Bar width is written in the axis unless the plot says it (bars
side by side must agree). Turning `smooth` off for a plot when the axis
says `smooth` writes `sharp plot`. Removing a field removes the plot's own
entry, and the cycle list's or the axis's comes back. `setPlotOption` sets
any key with the same `+` rule.

### 4.5 Expressions

`setExpression` replaces the expression between its braces;
`setDomain` and `setSamples` write `domain=a:b`, `samples=n` where they are
written (the plot, then the axis), else on the plot. *Measured:* `samples=7`
made a path of seven points.

### 4.6 Plots and the legend

- **`addPlot(text, axis, spec, {options, legend})`** inserts after the last
  plot (after its `\addlegendentry` if one follows it) at its indentation:
  `\addplot coordinates {…};`, `\addplot table {…};` (columns aligned), or
  `\addplot {expr};`; options are written `\addplot+[…]` (the cycle list
  kept). With `legend`, the entry is written as the legend is: an
  `\addlegendentry` after it, appended to `\legend{…}` or to `legend
  entries`, only when the entries so far match the plots.
- **`removePlot`** removes the statement with its line and its legend entry
  (the `\addlegendentry` after it, or its entry in `\legend{…}`).
- **`setLegendEntry`, `removeLegendEntry`** replace an entry where it is or
  write one in the legend's manner; an entry for a plot when earlier plots
  have none is refused (it would label one of them).
- **Reordering the legend** is reordering the plots, which is what pgfplots
  does: `movePlot(text, axis, from, to)` moves the plot's lines with its
  `\addlegendentry` and reorders a `\legend{…}` list the same way. It
  returns `restyled`: the plots drawn from the cycle list whose place in it
  changes, whose colours and marks will change; plot mode says so before
  the move (§5.3).

### 4.7 What stays shown, and why

| What | Why |
| --- | --- |
| plots made by `\foreach`, `\pgfplotsinvokeforeach`, a macro | the text does not show them one by one; the axis's own keys stay editable |
| `coordinates {\pts}` | the points are a macro's |
| `gnuplot`, `shell`, `graphics` sources | made by a program, or not data |
| `\pgfplotstableread` macros | the table may be computed or read anywhere |
| computed columns (`x expr`), filters, coordinate transformations, `symbolic x coords`, dates | the drawn place is not the written value (their points are still typed in the table view where they are numbers) |
| stacked plots, histograms, intervals | a point is not drawn at its value; table view only |
| 3d plots | no depth on the page; style and options only |
| `polaraxis`, smith charts, ternary axes | not affine; options only |

### 4.8 Tables from files

Data in a file beside the paper are a common source of measured data. Two
ways were weighed: editing the file, inside the project only, grouped with
the paper's change as one Undo across files; or leaving file data read-only.

**Recommended: edit, inside the project, as one Undo across files (stage
P5).** A plot editor that cannot touch the data of most measured plots loses
much of its use, and the pieces exist: the project replace already writes
project files from main and undoes them (`project-tools`, `replaceInFile`,
`undoReplace`). The edit is minimal there too: only the changed cells' bytes,
the file's separator, quoting, header and line ends kept. When the file is
open in a tab, the edit goes into that buffer, as Apply goes into the paper's.
Read-only stays for files outside the project (writes are confined even
though reads are not), for files with `\pgfplotstableread` macros, computed
columns or `skip first n`, and for files larger than a few megabytes. The
window needs the file's text in the picture session while dragging (a new
overlay message, §5.4).

## 5. The window: plot mode

### 5.1 What it is

Selecting an axis item (or clicking inside its box) enters plot mode for that
axis: the canvas shows the axis's handles, the Inspector shows the axis's
panel, and a data table panel opens for the plot selected. Esc or a click
outside leaves it. Reused as they are: the picture window, its picture
session and checkpoints (stage 2, stage 7), the overlay that keeps a drag
immediate while runs follow (stage 4), `sendCandidate`'s one run in flight,
the check and Apply as one Undo (stage 3), the style panel's controls and
colour lists (stage 5, `style.ts`'s `COLOURS`, `DASHES`, `WIDTHS`), the
plot statement's samples and domain fields (stage 8a's `plot.ts` panel).

### 5.2 Handles

- **The box:** `axisEdges(cap)` gives the axis's frame; each edge has a
  handle that sets that limit (`dragLimit`), and a field pair per axis with
  the written limit or the computed one in grey; Shift-drag keeps the
  other limit's distance (a pan, both limits written).
- **Data points:** a handle at each confirmed point's `canvas`, dragged in
  data coordinates along the plot's drag axes (`movePoint`). During a drag
  the overlay draws the point under the pointer and the run follows; plot
  mode writes the drawn limits for the drag's duration when the author left
  them to pgfplots, so the frame stays still under the hand, and offers
  *Keep these limits* after it; otherwise they are removed on release and the
  axis rescales once, so a drag does not leave keys the author did not
  write.
- **Snapping:** to the grid's ticks when the grid is shown, as the smart
  guides do for TikZ (stage 6's `guides.ts`, by value, not by pt).

### 5.3 Panels

- **Axis:** limits, labels and title, scale (linear or log per axis), grid,
  ticks (automatic, every *d*, or a list), legend position, stacked (for
  bars).
- **Plot:** colour, mark, line, width, smooth, only marks, bar width, fill;
  the source (its kind; an expression's text, domain and samples). The
  plot's list item shows why its points do not move, when they do not.
- **Legend:** the entries in order, each editable in place; dragging an entry
  reorders the plots (`movePlot`); when the move changes plots drawn from the
  cycle list, the panel says which before the drop.
- **Data table:** the selected plot's inline points as rows (x, y, and a
  table's other columns), typed into (`setTableCell`, `setPoint`), with
  insert and delete row (`insertPoint`, `deletePoint`). Paste from a
  spreadsheet fills rows. A file's table is shown read-only until stage P5.

### 5.4 What is new

- The model's call in the window: `matchAxes(pic, marked, captureBytes)` next
  to `matchPicture` (the capture's bytes, not only `readCapture`'s result).
- Plot mode itself (selection, handles, the table panel): new code in
  `packages/app/src/picture/`.
- The opaque item's reason in `match.ts`: `opaqueWhy` returns a new code
  `axis` (`a pgfplots axis: edited in plot mode`) when the window can enter
  plot mode; until then the reason stays as it is, so the Inspector does not
  promise what the window cannot do.
- For stage P5 only: the picture session's overlay of a data file's text
  during a drag (`picture-files`), and main's cross-file Undo record.

## 6. Insert → Plot…

A gallery: **line** (coordinates), **scatter** (`only marks`), **bar**
(`ybar`), **histogram** (`ybar interval` + `hist`, the `statistics`
library), **function** (an expression with `domain` and `samples`). Each
makes an axis with one plot (`plotStatement` writes the plot) inside the
picture, or a new picture with an axis.

**Data pasted from a spreadsheet** (tab-separated, as spreadsheets copy)
become an inline `table` with a header when they fit in a reading (up to
about 200 rows), else a CSV file beside the paper (`data/<name>.csv`, the
picture reading it with `col sep=comma`), offered as a choice either way.

**The preamble.** On Apply, if the paper lacks them, `\usepackage{pgfplots}`
and `\pgfplotsset{compat=1.18}` are added after the paper's last
`\usepackage` (and `\usepgfplotslibrary{…}` for a histogram), in the same
Undo step as the picture, as stage 5 adds `\usetikzlibrary`
(`libraries.ts`). The compat level written is the built-in tree's pgfplots
(1.18); an existing `compat` is never changed, since a new level changes the
layout of every axis in the paper.

## 7. Speed

docs/22 §4.3 guessed "a pgfplots axis about 270 ms by itself". *Measured*
in the picture session with its checkpoints (a scratch copy of
`measure:picture` for a made-up paper of five pictures, pdfLaTeX, 21 edits
each changing one data number as a drag does, medians of three opens; load
average 7 to 8):

| Picture | Open: from the paper (copying in) / booted | Edit → capture median / p95 | Edit → page drawn median / p95 | Capture lines |
| --- | --- | --- | --- | --- |
| TikZ, 10 statements (for comparison) | 59 (20) / 403 | 5.9 / 7.8 | 6.3 / 8.2 | 112 |
| axis, a line of 6 points | 92 (17) / 442 | 41.1 / 42.8 | 42.7 / 44.4 | 300 |
| axis, 3 plots (one of 100 samples), legend, grid | 196 (19) / 538 | 105.9 / 108.0 | 108.0 / 110.1 | 802 |
| groupplot, 2 panels | 146 (19) / 591 | 66.7 / 68.4 | 68.3 / 70.0 | 520 |
| semilogyaxis, 5 points, `grid=both` | 67 (18) / 616 | 37.6 / 39.9 | 38.9 / 41.3 | 304 |

An axis costs 38 to 106 ms an edit, not 270: a drag in plot mode shows 9 to
25 true pictures a second under the overlay, against about 150 for a small
TikZ picture, smooth enough for a point or an edge. The cost is pgfplots' own
(the survey, the limits, the ticks, the legend) and grows with what is drawn:
three plots, one of them 100 samples, with a legend and a grid, cost 106 ms
where one line of six points costs 41. Opening from the paper's checkpoint
(stage 7) works for axes as for TikZ: 67 to 196 ms against 442 to 616 booted.
Externalised papers are unaffected: the picture session turns
externalisation off for the marked picture (`macros.ts`), so the axis is
typeset, not included. The capture records add nothing measurable (§3.5).

## 8. Risks

- **pgfplots' internals.** The records hang on eight internal macros of
  pgfplots 1.18.1 and on pgf's `\pgfuseplotmark` (TeX Live 2024 and 2025
  and the built-in tree have that version).
  A new version is refused (`AXUNSUPPORTED pgfplots …`) until checked; a
  changed macro is refused by its signature. Each new version needs the
  corpus run again, as pgf's does (`22` §1.3).
- **The legend's semantics** (entries appended in order, `forget plot`
  skipped, `\legend` overriding) are pgfplots' documented ones; an
  `\addlegendentry` written far from its plot, or entries mixed with
  `legend entries`, are read by the same rule, which is also pgfplots'.
- **Styles in the preamble** may set what the axis's panel shows as
  unset (a `\pgfplotsset{every axis/.append style={grid=major}}`). The panel
  shows the run's facts where it has them (the drawn limits, the scale);
  for keys it does not see, an edit writes into the axis, which wins, so
  the result is right even when the panel's "unset" was not.
- **Auto limits during a drag** move under the pointer (§4.3); §5.2's
  temporary limits are the remedy.
- **Cycle list restyling** on reorder is real pgfplots behaviour, said
  before the drop, not prevented.
- **Large inline tables** (thousands of rows) make every run slower;
  pgfplots' own cost grows with points. The table view should page.
- **LuaLaTeX's `lua backend`** draws plots through Lua in some cases; the
  one check (§3.5) matched pdfLaTeX, a wider one is in stage P3.

## 9. Decisions for the owner

1. **Data in files** (§4.8): edit inside the project with one Undo across
   files (recommended, stage P5), or read-only.
2. **Limits while dragging a point in an axis that computes its limits**
   (§5.2): hold them during the drag and remove them after unless *Keep
   these limits* (recommended), or write them, or let the axis rescale under
   the pointer.
3. **Insert → Plot… for pasted data** (§6): inline table up to about 200
   rows, a CSV file beyond (recommended), or always one of the two.
4. **compat** (§6): write `compat=1.18` when adding pgfplots, never change
   an existing one (recommended).
5. **Order of the window's stages** (§10): plot mode with limits, labels,
   style and inline points first (recommended), Insert → Plot… second.

## 10. Stages

Sized in agent time: hours of one agent's work, with its runs and checks
(stage P1, design included, took about three).

| Stage | What | Size |
| --- | --- | --- |
| **P1** | The model: reader, records, map, matching, first edits, corpus, tests (§11) | **done** |
| **P2** | Plot mode in the window: enter and leave; axis handles and fields (limits, labels, title, scale, grid, ticks, legend position); the axis panel; the opaque reason `axis`; e2e on the corpus | **done** (§12) |
| **P3** | Points and plots: point handles with the overlay and held limits; the plot panel (style, expression, domain, samples); the data table panel (inline coordinates and tables, insert, delete, paste); add and remove a plot; the legend panel with reorder; LuaLaTeX and XeLaTeX over the corpus | **done** (§12) |
| **P4** | Insert → Plot…: the gallery, paste from a spreadsheet, the preamble on Apply in one Undo | **done** (§12) |
| **P5** | Data in files (if chosen): the file's table in the table panel, minimal CSV edits, the picture session's file overlay during a drag, main's cross-file Undo | **done** (§12.6) |
| **P6** | groupplot panels as separate axes in plot mode, 3d style-only mode, stacked bars in the table view | **done** (§12.7) |

## 11. Stage P1 as built

### 11.1 Files

- `packages/tikz/src/pgfplots.ts`: `readAxis(text, span)` → `AxisText[]`
  (one per axis, one per groupplot panel); parts, plots, sources;
  `readCoordinates`, `readInlineTable`, `optionList` (the parser's option
  rule without comments in entries), `optionText`, `findOption`,
  `legendEntries`, `legendOf` (manner and entries), `legendPlots`,
  `forgotten`, `dataValue`.
- `packages/tikz/src/axis.ts`: `readAxisCaptures(bytes)` (AX records by mark,
  placed on the picture's canvas); `dataToCanvas`, `canvasToData`,
  `valueAt`, `ptPerUnit`, `axisEdges`, `hasMap`; `matchAxes(pic, marked,
  bytes)` → `AxisMatch[]` (each plot's passes, its data points with their
  canvas places, its drag axes and the reason when it has none, confirmed);
  `dataPoints`; `countAxes`.
- `packages/tikz/src/axisedit.ts`: the edits of §4 (`setAxisOption`,
  `setLimit`, `dragLimit`, `setLabel`, `setLegendPos`, `setGrid`, `setMode`,
  `setTickDistance`, `setTicks`, `setStacked`, `setPlotStyle`,
  `setPlotOption`, `plotStyleOf`, `setPoint`, `movePoint`, `insertPoint`,
  `deletePoint`, `setTableCell`, `setExpression`, `setDomain`, `setSamples`,
  `addPlot`, `plotStatement`, `removePlot`, `setLegendEntry`,
  `removeLegendEntry`, `movePlot`), `dataText` (§4.1); helpers copied from
  `edit.ts` and stage 8a's `texts.ts` with a comment, so that those stay as
  they are.
- `packages/tikz/tex/tfcapture.tex`: the AX block (§3.2) at the file's end,
  and the bounding box on `>`.
- `packages/tikz/src/report.ts`: an optional `axes` count per picture
  (`pgfplots: 1 axis, 2 plots (2 matched to the run); data points 8, 4
  draggable`) and a total; `reportPicture` takes the axes as a sixth
  argument. `packages/cli/src/picture.ts` passes `matchAxes`, as does
  `corpus.test.ts`. `index.ts` exports the three modules (appended at its
  end). `parse.ts`, `match.ts`, `find.ts`, `edit.ts`, `style.ts` unchanged.

### 11.2 Tests

- `test/pgfplots.test.ts` (no TeX, 31 tests): the reader over every corpus
  axis (parts in order, only blanks and comments between); each source
  kind; the comment trap; groupplot panels; loops; every edit's replacements
  on small axes; fast-check round trips of points and table rows; the map
  and its inverse (linear, log, rotated); log digits; the capture reader on
  made-up records (a nested picture's placement, an axis on layers, a
  colorbar, AXUNSUPPORTED).
- `test/axis.test.ts` (real runs, 15 tests, about 26 s): every confirmed
  point of the corpus drawn where the map says; nine drags landing within
  0.3 pt; a drag in an axis with computed limits; a dragged edge; every
  edit kind typesetting without an error and showing in the next run;
  stacked bars matched after `setStacked`; the folder paper with its data
  files.
- `test/axis-run.ts`: a picture typeset with files beside the paper (and
  other capture macros, for the overhead measure).

### 11.3 The report, before and after

`tf picture report` on the new papers. Before (stage 1's report): 33 items,
1 editable (the node beside an axis in `pgfplots-lines` picture 7), 32
shown as environments the parser does not read, no data point anywhere.
After: the same items, and the axes counted:

| Paper | Axes | Plots (matched) | Data points (draggable) |
| --- | --- | --- | --- |
| pgfplots-lines | 7 | 11 (11) | 27 (23) |
| pgfplots-scatter | 5 | 6 (6) | 23 (23) |
| pgfplots-bars | 5 | 8 (8) | 29 (8) |
| pgfplots-log | 4 | 4 (4) | 19 (19) |
| pgfplots-more | 9 | 11 (11) | 14 (14) |
| pgfplots-files/paper | 3 | 4 (4) | 0 (files and a macro) |
| plots.tex, libraries.tex | 5 | 5 (5) | 3 (3) |

Of the 112 inline points of the new papers, 87 may be dragged; the other 25
are in stacked bars (9), a histogram (9), symbolic categories (3) and a table
with a comment after its header (4). `plots.report` and `libraries.report`
gained their axes' lines.

## 12. Stages P2 to P6 as built

### 12.1 Plot mode (P2, P3)

**On and off.** Plot mode is on while one pgfplots axis item is selected,
alone (by its row in the structure list, which reads "Axis" or "Axis
(loglogaxis)" and the number of its `\addplot`s, or by a click on it on the
canvas: anywhere inside its frame, or on what it draws). Esc (the focus not
in a field) or selecting anything else turns it off. pgfplots draws an axis
in a picture of its own and places it by the room its labels take; the
axis's outline and hit areas are put where it was placed (the run's
`place`, `model.ts` `axisShape`), and a groupplot's panels by their frames. Its item's reason in the report and the Inspector is now `axis`, "a
pgfplots axis (axis): edited in plot mode" (`match.ts` `opaqueWhy`); the
golden reports changed only in that line.

**The frame's edges.** While the canvas shows the source pane's text, the
axis's frame is drawn dashed with a handle at the middle of each edge (xmin
left, xmax right, ymin bottom, ymax top). Dragging one writes that limit as
the value under the pointer (`xmax=2`), snapped to the axis's ticks within
6 screen px when the canvas bar's snapping is on and ⌥ is not held; the
ticks are those written (`xtick={…}`, `xtick distance`), else the step
pgfplots itself takes (its `max space between ticks` 35pt, at least 4 ticks,
the mantissa rounded to 1, 2 or 5 as `pgfplotsticks.code.tex` does), on a
log axis the powers of the basis and their multiples. ⇧ moves both limits of
that axis by the same distance (a pan). A drag past the other limit writes
nothing. Edges are fixed (hollow, with the reason) for symbolic or date
coordinates. The status line shows the value while dragging.

**Data points.** A handle at each point the run confirmed: a filled circle
when it may be dragged, hollow when fixed (stacked bars, a histogram,
symbolic x, a point not drawn where the axis puts it), the reason in its
tooltip and in the status line on a click. A click on a point chooses its
plot (the Plots list and the Plot, Data panels follow, its points drawn
filled in the accent colour). Dragging moves the point in data coordinates
along the plot's directions (both; a vertical bar only up and down, a
horizontal bar only sideways), snapped to the ticks as edges are; the
numbers are written where they are (`(x,y)` or the table's cells, a
space-separated table's next column kept in place). **Held limits:** when
the axis leaves a limit to pgfplots, the candidate typeset during the drag
also writes the limits as drawn when the drag began, so the frame stays
still under the hand and the run puts the point where the overlay drew it
(within 0.3 pt, `plot-mode.test.ts`); the release commits the point's edit
alone, the axis rescales once, and a notice offers **Keep These Limits**
(writes those limits, a second Undo step) or OK.

**The Inspector's panels** (each change one Undo step in the source pane;
a change the text does not allow says "Not changed: …" in the status line):

- *Axis:* X and Y limits (empty: computed, the drawn value in grey as the
  placeholder), X label, Y label, Title (TeX; Return sets), X and Y scale
  (linear or logarithmic: `xmode=log`, removed when the environment says the
  same; the environment is never renamed), Grid (none, major, minor, major
  and minor), X and Y ticks (automatic; every *d*: `xtick distance`; at a
  list: `xtick={…}`), "stacked bars" for a bar axis (`ybar` ↔ `ybar
  stacked`). A groupplot shows a Panel list first: the canvas and the
  panels follow the panel chosen. A 3d axis says its z is edited in the
  source pane; a polar or other non-affine axis keeps its fields but has no
  handles.
- *Plots:* the plots in order (legend entry, else what draws them), each
  saying "drag its points", "drag along y" or "fixed"; a click chooses one.
  **Add** after the last, of the kind chosen (points: three points across
  the range drawn; a function: `x` over the drawn x range; a table of three
  rows), in the cycle list's next style (`\addplot` with no options, or
  `\addplot+[…]`), with the legend entry typed beside it; **Remove** (with
  its `\addlegendentry`; refused when its entry is in a `\legend{…}` list
  and not the last); **Move Up**, **Move Down** (with its legend entry; when
  plots drawn from the cycle list change place, a notice names them first:
  **Move Anyway** or Cancel). Refused for plots made by a loop.
- *Plot* (the plot chosen): Colour (an xcolor colour, empty for the cycle
  list's), Mark, Line, Width (lists, "from the cycle list" first), smooth,
  only marks; for bars, Bar width and Fill. A plot without options gains
  `\addplot+[…]` so the cycle list's style is kept. For an expression:
  Function, Domain (two numbers), Samples, each written where it already is
  (the plot's options, then the axis's), else in the plot's.
- *Data* (the plot chosen): its inline points or inline table as a grid (a
  table's header; x and y columns in the accent colour), 50 rows a page.
  Return in a changed cell writes it (`setTableCell`, or the point's number
  for coordinates) and keeps the focus there; Return in an unchanged cell
  goes down. **+** inserts a row after that one (the mean of its
  neighbours; after the last, one step on), **−** deletes it, **Add Row**
  appends. A file, a macro (`\pgfplotstableread`) or an expression says
  where its data are, read-only (P5 is not built).
- *Legend:* one field per plot (empty removes the entry; only the last of
  a list), and Position (`legend pos`: pgfplots' default, the four corners,
  outer north east), disabled when `legend style={at=…}` places it.

**LuaLaTeX and XeLaTeX.** Every axis of the six corpus papers (29),
typeset alone after its paper's preamble through the core's Session, is
matched as pdfLaTeX's run matches it: the same plots and reasons, every
point within 0.1 pt, the same limits (`packages/tikz/test/axis-engines.test.ts`,
*measured* 36 s and 24 s for the 29 axes).

### 12.2 Insert → Plot… (P4)

**Insert → Plot…** (in the figures group, after Picture…) opens a new
picture's window at the cursor, as Picture… does, without adding
`\usepackage{tikz}`. The window starts with a line plot and shows a gallery
over the canvas: Line, Scatter, Bars, Function, Log–log, Group (a groupplot
of two panels); a box for rows pasted from a spreadsheet (tab- or
comma-separated; a header row or not, guessed by `packages/tables`
`readDelimited`), read as they are typed ("3 rows; x: Year; plotted: Sales,
Costs."); **Insert** and **Cancel** (Esc), Cancel leaving the example line
plot. Insert replaces the picture with the chosen kind (the source pane's
first edit, not undone, as a new picture's empty environment) and selects
its axis: plot mode is on.

- Pasted rows: the first column is x, each later column holding a number a
  plot (`\addplot table {…}` with that column and x, so each plot's Data
  panel edits it), with `\addlegendentry` when there are several, `xlabel`
  from the first header, `ylabel` when there is one plot. Column names
  become letters and digits (unique); labels keep the pasted words with
  TeX's special characters escaped; cells that are not numbers become
  `nan`. A first column of words makes `symbolic x coords` (its points are
  then fixed in plot mode).
- More than 200 rows: a file name field appears (default
  `<paper>-data`); the plots read `data/<name>.csv` with `table[x=…, y=…,
  col sep=comma]`. The file is not written at Insert: the window keeps it
  (a new data file, §12.6) and the picture session typesets it from the
  window's text; Apply writes it, before the picture, through the project
  window's own file write (a name a file has already is refused at Insert;
  main checks the path and the text). A picture closed without Apply leaves
  no file. A new file cannot be part of the paper's Undo (an editor edit
  neither makes nor deletes files): Undo takes back the picture and leaves
  the file.
- **The preamble on Apply.** Any Apply of a picture with an axis sends, as
  preamble lines, what the paper's preamble lacks: `\usepackage{pgfplots}`
  and `\pgfplotsset{compat=1.18}` when nothing loads pgfplots,
  `\usepgfplotslibrary{…}` for groupplots, statistics (`hist`, boxplot),
  fillbetween, dateplot, polar, ternary, smithchart. Main lets through only
  those exact lines (`checkPreambleLines`, `PGFPLOTS_LIBRARIES`); the editor
  checks the paper again and writes them after its last `\usepackage` in the
  same Undo step as the picture (`preambleChanges`: pgfplots, then TikZ
  libraries, then layers, as one insertion where they meet). compat is
  written only with the `\usepackage{pgfplots}` added; an existing compat is
  never changed.
- **Before Apply** the picture session puts a line before the paper
  (`pgfplotsJobLine`): at `begindocument/before`, pgfplots with compat 1.18
  only if nothing has loaded it, and the libraries; so the new plot typesets
  in a paper without pgfplots (like the TikZ libraries' line, it makes the
  session start from the beginning, not from the paper's checkpoint).

### 12.6 Data files (P5)

A plot whose table is read from a file (`\addplot table[…] {data.csv}`)
shows the file's rows as its points and its table in the Data panel, and
both edit the file.

- **Which files.** The name as the picture writes it, opened from the
  project folder as TeX opens it (`./` dropped). Read only, with the reason
  in the plot's list item, its points' tooltips and the Data panel, for a
  file outside the project (an absolute path, `~`, `..`), a file that is not
  a data file (`.csv`, `.tsv`, `.dat`, `.txt`, `.tab`, `.data`), a file over
  1 MiB, a file that is missing, and a table read into a macro
  (`\pgfplotstableread`). A table the editor does not read (`skip first n`,
  a comment after a row, …) shows "Not edited here: …"; a computed column
  (`x expr`, `y expr`) shows the cells, not edited, and its points are fixed.
- **Reading.** Each file once per window, through main, from the paper's
  window: the text of its tab when it is open there (unsaved edits
  included), else the disk's. When the window is focused again, files it
  has not changed are read again.
- **Editing.** A point dragged writes the file's cells (`setPoint` on the
  file's text), not the picture's; a cell typed, **+**, **−** and **Add
  Row** in the Data panel likewise; the note above the table says "From
  data.csv: an edit here changes the file when the picture is applied". Each
  is one step of the window's Undo with the picture's own edits (⌘Z in the
  window takes back a cell); Revert puts the files back too. The status
  line names the file during a drag.
- **Typesetting.** The picture session typesets the window's text of each
  file it has changed (`picture-text`'s `files`, checked in core: project
  paths, at most 8 files of 4 MiB, no NUL; never the paper's main file or
  the picture's), from then on, in place of the project's; during a drag the
  dragged text goes with each candidate, as the picture's does.
- **Apply** sends the changed files with the picture (main checks each: a
  data file's project path, at most 4 MiB, no NUL, at most 8). The paper's
  window opens a file that is not open in a tab (not shown), refuses the
  whole Apply when a file changed there since the window read it, and
  changes only the lines that differ. The paper's change and the files'
  are one Undo: Undo (or Redo) in any of their tabs takes back (or makes
  again) all of them, as long as each still has that step on top of its
  history. Nothing is saved: the files are unsaved edits in their tabs, as
  the paper is. When only a file changed, the paper is left as it is.

### 12.7 Groupplot panels, 3d axes, the legend's order (P6)

- **Groupplot panels.** The panels not shown are outlined on the canvas;
  a click in one chooses it (the Panel list follows, the canvas shows its
  edges and points, its own options are edited). A 3d panel has no handles,
  but the others' outlines are still drawn.
- **3d axes.** The Axis panel adds Z limits (empty: computed, the drawn
  value in grey), Z label, and View: azimuth and elevation in degrees
  (`view={az}{el}`; empty shows pgfplots' 25 and 30; one typed writes the
  other's default beside it; both emptied remove the key; a view written
  with `view/…` keys is shown disabled). A 3d plot's points are typed in the
  Data table (x, y and z columns), not dragged; its style is edited in the
  Plot panel as any plot's.
- **Stacked bars** (and other fixed points: histograms, symbolic x): a click
  on a point chooses its plot and puts the cursor in its row of the Data
  table, at its y cell.
- **The legend's order.** Each entry of the Legend panel has a grip (⠿);
  dragged up or down, it moves the plot and its entry there (as Move Up and
  Move Down, with the same notice when plots drawn from the cycle list
  change style). Not for plots made by a loop.

### 12.3 Files

- `packages/tikz`: `match.ts` (`axis` reason), `pgfplots-preamble.ts`
  (`pgfplotsLines`, `pgfplotsJobLine`, `pgfplotsLinesChange`,
  `pgfplotsPreambleLine`, `PGFPLOTS_LIBRARIES`), `libraries.ts`
  (`preambleChanges` takes the pgfplots lines).
- `packages/core`: `picture/session.ts` `#copyText` (the job line).
- `packages/app/src/picture`: `plot-mode.ts` (pure: selection, edges and
  points, drags with snapping and held limits, the Axis panel's fields, the
  data table's view), `plot-view.ts` (`PlotView`: handles, drags, the Keep
  These Limits notice, the probe; `PlotHost` is what `main.ts` lends it),
  `plot-panels.ts` (the panels), `plot-templates.ts` (pure: the gallery's
  pictures, pasted data, the CSV), `insert-plot.ts` (the gallery),
  `plot.css`; `model.ts` (`Typeset.axes` from `matchAxes`, the Axis row);
  hooks in `main.ts` (handles, pointer down, the drag's move and release,
  the Inspector, Esc, the preamble lines, the gallery at start, the probe's
  `plot()`).
- `packages/app/src` elsewhere: `shared/picture-api.ts` (`plot` in the open
  request and the window's state, the pgfplots lines in `preambleLine`,
  `PICTURE_WINDOW_INVOKE.data`, `checkDataName`, `isDataText`),
  `preload/picture-preload.ts` (`saveData`), `main/picture-window.ts` (the
  data channel checked and relayed by `#relay`), `renderer/picture-links.ts`
  (`newPlotAtCursor`, `#data`), the command `insert.plot`
  (`shared/commands/insert.ts`, `handlers.ts`, `extras.ts`, `shell.ts`),
  `@texforge/tables` a dependency of the app.

### 12.4 Tests

- `packages/app/test/plot-mode.test.ts`: the pure parts, and on real
  runs: edges and points of an axis, an edge dragged (TeX draws x = 2 where
  the edge was), a pan, a point dragged with held limits (the frame's probes
  the same within 0.05 pt, the point within 0.3 pt of the drop), a bar
  dragged along y and snapped to a tick.
- `packages/app/test/insert-plot.test.ts`: pasted data, the pictures, main's
  checks; each kind of the gallery with and without data typeset without
  error and matched.
- `packages/tikz/test/pgfplots-preamble.test.ts` (with one run: a paper
  without pgfplots typesets an axis with the job line before it),
  `axis-engines.test.ts` (LuaLaTeX, XeLaTeX).
- `npm run e2e:plots -w @texforge/app` (`test/smoke/plots.e2e.ts`): an axis
  opened, an edge dragged, a label typed, Esc; a point dragged and its
  limits kept, a mark, a data cell, a function added with a legend entry,
  moved (asked first); Insert → Plot… with pasted rows in a paper without
  pgfplots, Apply and one Undo; 250 rows to `data/squares.csv`.

### 12.5 Not built

A symbolic or date axis's points stay fixed; a file outside the project, a
`\pgfplotstableread` table and a file over 1 MiB are read only; a new data
file is not taken away by Undo; Save as Figure File… saves the picture
only (changed data files stay pending in the window).
