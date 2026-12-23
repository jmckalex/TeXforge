# Plots with pgfplots

A pgfplots `axis` inside a picture has a mode of its own in the picture window. Its limits and points are dragged on the canvas, and its labels, plots, data and legend are changed in the Inspector. As everywhere in the window, each change is an edit of the picture’s text, and TeX draws the result.

![Plot mode: the axis selected, its frame with a handle at the middle of each edge, a handle at each of the first plot’s points, filled since that plot is chosen, and none on the plot of a function; the Axis panel at the top of the Inspector.](tikz-plot-mode)

## Plot mode {#tikz-plot-mode}

- **On.** Select the axis, and nothing else: click anywhere inside its frame on the canvas, or on what it draws, or click its row in the structure list, which reads *Axis* (or *Axis (loglogaxis)*, and so on), with the number of its plots.
- **Off.** Press Esc (unless you are typing in a field), or select anything else.
- An axis is a *shown* item in the structure list: its reason is *a pgfplots axis (axis): edited in plot mode*.

## Limits {#tikz-plot-limits}

While the canvas shows the source pane’s text, the axis’s frame is outlined, faint and dashed, with a handle at the middle of each edge: the left edge is `xmin`, the right `xmax`, the bottom `ymin` and the top `ymax`.

- **Drag an edge** and that limit is written as the value under the pointer: `xmax=2`. The status line shows the value as you drag.
- **Snapping.** With **Snap to grid** ticked, the value snaps to the axis’s ticks within 6 pixels: the ticks the axis writes (`xtick={…}`, `xtick distance`), else a round step about as far apart as pgfplots’ own ticks. On a logarithmic axis it snaps to the powers of ten and their multiples, 2 to 9. Hold ⌥ to snap to nothing.
- **⇧** moves both limits of that axis by the same distance: the view pans.
- A drag past the other limit writes nothing. The edges of an axis of words or dates (`symbolic x coords`, dates) are fixed, with the reason.

## Data points {#tikz-plot-points}

Each point TeX drew where the text says has a round handle: solid when it can be dragged, and hollow and dashed when it cannot, as everywhere in the window ([Handles](#tikz-handle-kinds)): a stacked bar, a histogram’s bar, a point on an axis of words, or a point not drawn where the axis puts it. Point at a hollow handle, or click it, for the reason. A plot of a function has no handles, since its points are not written anywhere: the Plots list marks it *fixed*, with the reason. The points of a table read from a file have handles too ([Data files](#tikz-plot-files)).

- **Click a point** to choose its plot: the Plots list and the Plot and Data panels follow, and the plot’s handles are filled in the accent colour. A click on a hollow point, such as a stacked bar, also puts the cursor in its row of the Data table, at its y, to type the number there.
- **Drag a point** and its numbers change, in the data’s coordinates, where they are written: in `(x,y)`, in the table’s cells, or in its file. A vertical bar moves only up and down, a horizontal bar only sideways. Points snap to the ticks as edges do.
- **Limits held.** When the axis computes a limit from the data, the limits stay as they were while you drag, so that the frame does not move under the pointer. When you let go, the axis takes its limits from the data again, and a notice offers **Keep These Limits**, which writes them into the axis’s options as a second change, or **OK**.

## The panels {#tikz-plot-panels}

![The Inspector in plot mode: the Axis panel’s limits (computed, so in grey), labels, scales, grid and ticks; the Plots list, the first plot chosen, with Add, Remove, Move Up and Move Down; the Plot panel’s fields from the cycle list; its five points in the Data grid; and the Legend’s entries, each with its grip, and its position.](tikz-plot-panels)

In plot mode the Inspector has five panels. Each change is one change in the source pane, which ⌘Z takes back; a change the text does not allow says *Not changed: …* in the status line.

| Panel | What it changes |
| --- | --- |
| Axis | The X and Y limits (empty: computed, with the drawn value shown in grey), X label, Y label and Title (TeX, then Return), linear or logarithmic scale on each axis (`xmode=log`), Grid (none, major, minor, major and minor), the ticks on each axis (automatic, every *d* with `xtick distance`, or at a list with `xtick={…}`), and for bars, **stacked bars**. A 3d axis adds Z limits, Z label and View ([3d axes](#tikz-plot-3d)) |
| Plots | The plots in order, each saying whether its points can be dragged. **Add** puts a plot after the last: points, a function or a table, in the cycle list’s next style, with the legend entry typed beside it. **Remove** takes the chosen plot out, with its legend entry. **Move Up** and **Move Down** move it, with its legend entry |
| Plot | The chosen plot’s Colour (from the colour chooser, [Colours](#tikz-colours); *cycle list*: the cycle list’s), Mark, Line, Width, Smooth and Only marks; for bars, Bar width and Fill. For a function, its Function, Domain and Samples |
| Data | The chosen plot’s points, inline table or file’s table as a grid, 50 rows a page ([Data](#tikz-plot-data)) |
| Legend | One field for each plot’s entry (empty removes it), with a grip (⠿) to drag it up or down, and **Position**: pgfplots’ default, a corner, or outside at the top right |

- **The cycle list.** A plot written without options takes its colour and mark from the axis’s cycle list. A change to such a plot is written as `\addplot+[…]`, so that it keeps the rest of the cycle list’s style. **The legend’s order** is the plots’ order: drag an entry by its grip (⠿) and its plot moves there, with the entry, as Move Up and Move Down move it. When a move would give plots drawn from the cycle list other places in it, and so other colours, a notice names them first: **Move Anyway** or **Cancel**.
- **Where a value goes.** A function’s domain and samples are written where they already are, in the plot’s options or the axis’s, and otherwise in the plot’s.
- **Not offered:** a legend entry that is part of a `\legend{…}` list, unless it is the last; Position, when an `at=` in the `legend style` places the legend; Remove or moves, by the buttons or the grip, for plots made by a loop. A polar axis keeps its fields, but it has no handles on the canvas, nor has a Smith chart or a ternary axis.

## Groups of axes {#tikz-plot-groups}

A `groupplot` is one item, with a panel for each of its axes. The Axis panel starts with a **Panel** list, and the canvas shows the chosen panel’s handles; the other panels are outlined with a dashed line. Click inside one of them, or choose it in the list, to edit it: its edges and points, and its own options.

## 3d axes {#tikz-plot-3d}

A 3d axis, one pgfplots draws in three dimensions, such as one with `\addplot3`, is changed by typing, not by dragging: it has no handles on the canvas. In a groupplot, the other panels are still outlined.

- **The Axis panel** adds **Z limits** (empty: computed, with the drawn value in grey), **Z label**, and **View**: the azimuth (degrees round the z axis) and the elevation (degrees up), written `view={25}{30}`. Empty fields show pgfplots’ own 25 and 30; typing one writes the other’s default beside it, and emptying both takes the key away. A view written with `view/…` keys is shown, turned off.
- **The Data table** has x, y and z columns, to type the points in. Each plot’s style is changed in the Plot panel, as any plot’s.

## Data {#tikz-plot-data}

The Data panel shows the chosen plot’s inline points, inline table, or the table of its file, as a grid, with a table’s header, and its x and y columns in the accent colour.

- Type in a cell and press Return: the number is written in place, and the cell keeps the focus. Return in a cell you did not change goes down a row.
- **+** inserts a row after that one (the mean of its neighbours; after the last, one step on), **−** deletes it, and **Add Row** adds one at the end.
- Data computed from an expression, or read into a macro by `\pgfplotstableread`, are not shown as a grid: the panel says where they are, to change there. A table the editor cannot read the same way pgfplots does, such as one with `skip first n` or a comment after a row, says *Not edited here:* and why.

## Data files {#tikz-plot-files}

A plot that reads its table from a file, `\addplot table[x=n, y=share] {data/rounds.csv};`, shows the file’s rows as its points and in the Data panel, and both change the file.

- **Which file.** The name as the picture writes it, found from the project’s folder, as TeX finds it. When the file is open in a tab of the main window, its text there is used, unsaved changes included; otherwise the file on disk. When you come back to the picture window, a file it has not changed is read again.
- **Editing.** Drag a point, type in a cell, or use **+**, **−** and **Add Row**, and the window changes its copy of the file. The note above the table says so: *From data/rounds.csv: an edit here changes the file when the picture is applied (one Undo with the picture in the main window).* The canvas is typeset with the window’s copy at once, ⌘Z in the window takes back a change to the file as it does one to the picture, and Revert drops both.
- **Read only,** with the reason in the Plots list, the points’ tooltips and the Data panel: a file outside the project (a full path, `~`, or `..`); a file that is not a data file (`.csv`, `.tsv`, `.dat`, `.txt`, `.tab` or `.data`); a file over 1 MiB; a file that is missing; a table read into a macro (`\pgfplotstableread`). A column computed with `x expr` or `y expr` is shown, not edited, and its points are fixed.
- **On Apply** the changed files go into the main window with the picture. A file not open there is opened in a tab, in the background; only the lines that differ change; and nothing is saved, so the files have unsaved changes in their tabs, as the paper does. When a file has changed in the main window since the picture window read it, Apply changes nothing and says so. When only a file changed, the paper is left as it is.
- **One Undo.** The picture’s change and the files’ are one change: Undo, or Redo, in any of their tabs takes back, or makes again, all of them, as long as each still has that change as its last.

## A new plot {#tikz-plot-new}

![Insert → Plot…: the gallery over the new plot’s canvas, Line chosen, 240 rows pasted from a spreadsheet and read as two plots; more than go in the picture, so the field for their file’s name.](tikz-plot-gallery)

[[Insert → Figures and Tables → Plot…]] opens a picture window on a new plot at the cursor, as Picture… does for a picture. Over its canvas, a gallery:

- **The kind:** Line, Scatter, Bars, Function, Log–log, or Group (two axes side by side).
- **Data from a spreadsheet,** if you have it: paste rows, separated by tabs or commas, with a header row or without. The gallery says what it read: *3 rows; x: Round; plotted: Chose A, Chose B.* The first column is x, and each later column of numbers is a plot, each with its own Data panel; with several plots each gets a legend entry, and the header gives the x label. A first column of words becomes an axis of words, whose points are then fixed.
- **Insert** puts in the chosen kind and selects its axis, in plot mode. **Cancel** (Esc) leaves the example line plot the window opened with.
- **More than 200 rows** go in a file of their own: the gallery says *More than 200 rows: they go into a CSV file, written when the picture is applied.*, and a field for its name appears. The plot reads `data/<name>.csv`, which the window keeps, and typesets, until Apply writes it into the project, just before the picture. Close the window without applying and no file is left. A name a file in the project has already is refused at Insert, to choose another. Undo in the main window takes back the picture, but not the new file.

Then Apply puts the picture into the paper, with what pgfplots needs in its preamble ([pgfplots in the preamble](#tikz-pgfplots-preamble)).
