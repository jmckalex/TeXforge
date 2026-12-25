# Tables

TeXforge edits a table where it is written, in the source. A row is added, a column moved or the rows sorted by changing as little text as it can, in the way the table is already written: its spacing around `&`, one row to a line or several, its rules. Each change is one step of Undo, and a command that cannot do what it says leaves the table alone and says why.

The commands work on the table the cursor is in: `tabular`, `tabular*`, `tabularx`, `tabulary`, `longtable`, `array`, `supertabular`, `xltabular` and the other environments that make their rows with `&` and `\\`.

To work on a table as in a spreadsheet, typeset as it is in the paper, with Word’s borders, colours, merged cells, captions and notes, open it in a window of its own with [[Edit → Table → Edit Table]] ([The table window](#table-window)).

## Making a table {#table-gallery}

[[Insert → Figures and Tables → Table…]] opens a gallery. Pick a style, then drag out the size on the grid, or click a square, or move with the arrow keys and press Return.

![Insert → Table…: the styles along the top, the size dragged out on the grid, and the choice of a float with its caption above or below.](table-gallery)

- **Booktabs:** rules above and below the table and under its header row (booktabs).
- **Plain:** no rules and no packages.
- **Striped:** booktabs’ rules, and every other row shaded (xcolor with its `table` option).
- **Numbers:** the columns after the first are siunitx’s `S` columns, which line numbers up on their decimal points; the header cells are braced, as siunitx wants.
- **Long:** a `longtable` that breaks across pages, its header repeated on each page and its caption at its head.

With **In a table float** ticked, the table sits in a `table` environment with `\centering`, a caption and a label; the caption goes above the table, where most journals want it, unless you choose **Caption below**. [[Insert → Figures and Tables → Tabular…]] opens the same gallery with the float unticked. The cursor starts in the first field, and Tab goes on through the cells.

The packages a style needs are added to the preamble with the table, when the file on screen is the main file, and Undo takes them away with it. In another file of the project, the main file gets the line as a change of its own, and a notice says so. A style whose package is not in the TeX installation is shown greyed, with the reason under the grid: TeXforge’s own TeX tree, without TeX Live, has no siunitx and no colortbl.

## Moving between cells {#table-tab}

Inside a table, Tab goes to the next cell and selects its text, so that typing replaces it; ⇧Tab goes back. In an empty cell, the cursor goes where typing keeps the table’s spacing, and the spaces are put in if they are missing. Tab in the last cell adds a row at the end, written like the others, and goes to its first cell.

Tab keeps its other meanings first: the fields of an insertion and of a snippet take it, and a selection that reaches outside the cell is indented as ever. In Vim’s normal mode Tab is Vim’s. Outside a table nothing changes.

## The Table menu {#table-menu}

[[Edit → Table]] holds the commands for the table at the cursor:

![Sort Rows Descending with the cursor in the third column: the rows in order of agreement, the header row in place, and the notice saying how the column was read.](table-edit)

- **Rows:** [[Edit → Table → Insert Row Above]], [[Edit → Table → Insert Row Below]], [[Edit → Table → Delete Row]], [[Edit → Table → Move Row Up]] and [[Edit → Table → Move Row Down]]. A row moves without the rules around it: `\midrule` stays where it is, so a row moved up past it goes into the header.
- **Columns:** [[Edit → Table → Insert Column Left]], [[Edit → Table → Insert Column Right]], [[Edit → Table → Delete Column]], [[Edit → Table → Move Column Left]] and [[Edit → Table → Move Column Right]]. The column spec changes with the cells, and so do the column ranges of `\cmidrule` and `\cline`.
- **Alignment:** [[Edit → Table → Align Column Left]], [[Edit → Table → Center Column]] and [[Edit → Table → Align Column Right]] change the column’s letter: `l`, `c` or `r`. A paragraph column (`p`, `m`, `b`, `X`) keeps its width and gets `>{\raggedright\arraybackslash}`, `>{\centering\arraybackslash}` or `>{\raggedleft\arraybackslash}`, with the array package. [[Edit → Table → Paragraph Column…]] asks for a width (`3cm`, `0.3\linewidth`) and makes the column `p{…}`, whose cells wrap at that width.
- **Cells:** [[Edit → Table → Merge Cell Right]] joins the cell and the next one in a `\multicolumn`, keeping the vertical rules at the table’s edges. [[Edit → Table → Merge Cell Down]] joins it with the cell below in a `\multirow` (the multirow package). [[Edit → Table → Split Cell]] undoes either, the text in the first cell.
- **Order:** [[Edit → Table → Sort Rows Ascending]] and [[Edit → Table → Sort Rows Descending]] sort by the cursor’s column ([Sorting](#table-sort)). [[Edit → Table → Transpose]] makes the rows columns and the columns rows.
- **Style:** [[Edit → Table → Make It Publication Quality]] ([Publication quality](#table-publication)), and [[Edit → Table → Tidy Table]], which lines up the `&` and `\\` of the rows ([Tidy Table](#tidy-table)).

The cursor goes with the change: into the new row or column, or with the row or column it moved. A column moved in a table whose `&` were lined up is lined up again.

The commands refuse, with a notice, what they cannot do faithfully: a row moved out of a `longtable`’s head into its body, a `\multirow` split by a move, a merge across a rule, a cell holding `\verb` merged (TeX does not allow `\verb` in a command’s argument), a table whose rows are made by a macro, or one inside a definition.

### Sorting {#table-sort}

The rows are sorted by the cursor’s column, in place:

- **Numbers** are sorted as numbers when every cell of the column is one: `−3`, `$-0.5$`, `1,234.5`, `12.5\%`, `\num{3e4}`, `\SI{2}{\metre}`, `0.21(3)` and a decimal comma all count. Otherwise the column is sorted as text, in the alphabetical order of the document’s language (babel’s or polyglossia’s), with `item 2` before `item 10`.
- **The header** stays at the top: the rows above booktabs’ first `\midrule`, above a doubled `\hline`, or a first row of names over columns of numbers. A `longtable`’s head and foot stay too.
- **Groups** separated by a rule, `\addlinespace` or a heading spanning the table are sorted each within itself.
- Empty cells go last, rows joined by a `\multirow` move together, and rows with equal keys keep their order.

The notice says how the column was read, and how many header rows stayed.

### Publication quality {#table-publication}

[[Edit → Table → Make It Publication Quality]] gives a table drawn with `\hline` and vertical rules booktabs’ look:

```
\begin{tabular}{|l|r|}          \begin{tabular}{lr}
\hline                          \toprule
Name & N \\                     Name & N \\
\hline                          \midrule
Oak & 12 \\            →        Oak & 12 \\
\hline                          Ash & 3 \\
Ash & 3 \\                      \bottomrule
\hline                          \end{tabular}
\end{tabular}
```

The first and last `\hline` become `\toprule` and `\bottomrule`, the one under the header `\midrule`, and the rules between body rows go. In a table that is not ruled between every row, those rules become `\addlinespace`, keeping the groups apart. `\cline` becomes `\cmidrule`, trimmed (`(lr)`) at the ends that fall inside the table, and the vertical rules leave the column spec and the `\multicolumn` specs. `\usepackage{booktabs}` is added in the same step of Undo.

## Pasting into a table {#table-paste}

With the cursor in a cell, cells copied from a spreadsheet (or tab-separated text) fill the table from that cell, right and down, as a spreadsheet pastes. Rows and columns are added when the block reaches past the table’s edge. The text is escaped for LaTeX, bold and italic cells keep `\textbf` and `\emph`, and text pasted into an `S` column that is not a number is braced. The paste is one step of Undo.

With the cursor after a row’s `\\`, the copied rows go after that row instead. Outside a table, a paste makes a new table ([Tables from a spreadsheet](#tables-from-a-spreadsheet)).
