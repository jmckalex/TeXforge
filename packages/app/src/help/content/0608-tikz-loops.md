# Loops, matrices and plots

Three kinds of item make many things from little text: a `\foreach` loop, a `\matrix`, and a `plot`. The editor keeps them as they are written, and changes them through fields of their own in the Inspector, so that a loop stays a loop.

## Loops {#tikz-repeat}

![A \foreach loop selected: its four copies outlined on the canvas, and the Inspector’s Repeat section with its list, range, step and number of copies.](tikz-repeat)

A `\foreach` loop is one item: what the text has is the loop, not its copies. Each copy it draws is outlined on the canvas when the loop is selected; point at one to see which it is (*Copy 2: \x=1*). A click on any copy selects the loop.

The loop’s own text is not changed by hand on the canvas, so the structure list marks it *shown*. The Inspector calls it *A repeat*, and its **Repeat** section changes its list:

| Field | What it does | `\foreach \x in {0,1,...,3} \fill[blue!60] (\x,0) circle (3pt);` becomes |
| --- | --- | --- |
| List | The values as written; type others, separated by commas | `{0,2,5}` |
| From, To | The first and last value, for a list that counts | From 1: `{1,2,...,3}` |
| Step | The difference between values | 0.5: `{0,0.5,...,3}` |
| Copies | How many; a list that counts keeps its start and step | 5: `{0,1,...,4}` |
| Unroll | Writes the copies out as plain statements, each one editable | `\fill[blue!60] (0,0) circle (3pt);` and the three others, one per line |

- **Variables** shows the loop’s variables, as `\x` or `\x / \name`.
- A list that is a macro (`\foreach \x in \values`) cannot be changed here; nor can a list of words changed by From, To or Step. The status line says why.
- **Moving a loop.** Drag it, or nudge it, and it moves as a block: a scope with a shift is put round it, and its own text is kept ([Moving a shown item as a block](#tikz-blocks)).
- **Copies not outlined.** When the editor cannot tell which drawing is which copy, the section says why: its list cannot be read, its body has a command whose drawing cannot be counted, or it makes more than 2000 copies.

### Make Repeat

For a path, the Inspector’s **Make Repeat** button makes copies of it along x: a `\foreach` round it, with its points’ x written with the loop’s variable. Three copies, a unit apart:

```latex
\draw (0,0) circle (0.2);
```

becomes

```latex
\foreach \x in {0,1,...,2} \draw (\x,0) circle (0.2);
```

Then change the number of copies or their step in the Repeat section. A path with no point written as plain numbers, or whose numbers have different units, cannot be made a repeat.

## Matrices {#tikz-matrix}

![A matrix selected: its cells outlined on the canvas, one cell chosen, and the Inspector’s Matrix section with its size, the chosen cell, the row and column buttons and the separations.](tikz-matrix)

A `\matrix` lays out its cells in rows and columns. When the editor can count the nodes of each cell, the matrix is editable: select it and its cells are outlined.

- **Click a cell** to choose it: the Matrix section says *row 2, column 1*.
- **Double-click a cell** to edit its text in place: Return puts it in, Esc leaves it as it was. A cell written `\node {b};` gets its new text inside the braces: `\node {D};`.
- **Row: Above, Below, Delete** inserts a row of empty cells above or below the chosen cell’s row, or deletes that row. **Column: Left, Right, Delete** does the same for columns. Without a chosen cell, a new row or column goes after the last.
- **Names follow.** Cells named by the matrix, as `m-2-1`, are renumbered when rows or columns are inserted or deleted, everywhere in the picture. When a deleted cell was named by a line or an edge, the status line names it, to change in the source pane.
- **Row sep** and **Column sep** set the space between rows and between columns: `column sep=6mm`; empty takes the key away.
- **Size** says how many rows and columns it has, and its name.
- **Turning and scaling** a matrix work as for a node: `rotate=` and `scale=` in its options. Its selection box, handles and guides are the matrix’s own box.
- **A shown matrix.** When the matrix as a whole is shown rather than editable, the Inspector calls it *A matrix*: its rows, columns and cells’ text still change here.

When the cells cannot be outlined, the section says why: a cell’s nodes cannot be counted from its text, the matrix is turned or scaled, or TeX has not typeset it yet.

## Plots {#tikz-plot}

![A plot of an expression selected: the Inspector’s Plot section with its domain, samples, x and y, and smooth ticked.](tikz-plot)

A plot of points, `\draw plot coordinates {(0,-3) (1,-2.5) (2,-3)};`, is editable: each point is a handle to drag, and the drag changes its numbers, `(1,-3.5)`. Its Plot section has only **smooth**.

A plot of an expression, `\draw[domain=0:3] plot (\x, {0.3*\x*\x});`, has no points to drag, but its **Plot** section changes it:

| Field | What it does | Written |
| --- | --- | --- |
| Domain | Where the variable starts and ends | `domain=-1:1` |
| Samples | How many points TikZ computes | `plot[samples=30]` |
| x, y | The point for each value, in pgf’s mathematics | `plot (\x, {sin(\x r)})` |
| smooth | A smooth curve through the points; unticked, straight lines between them | `smooth`, or `sharp plot` |

- **Where a value is written.** A domain or a number of samples is changed where it is set: in the plot’s own options, or the statement’s. One set further out, in a scope or the picture, is left there, and the new value goes in the plot’s own options. The field’s tooltip says where its value comes from.
- **Shown plots.** A plot of a file (`plot file`), a plot gnuplot computes (`plot function`), and `sin`, `cos` and `parabola` paths are drawn exactly and shown: TeX or another program computes their shape.

A pgfplots `axis` is another matter: it has a mode of its own, with its limits and points dragged on the canvas ([Plots with pgfplots](#tikz-pgfplots)).

