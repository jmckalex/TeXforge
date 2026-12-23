# The table window

A table window edits one table the way a spreadsheet does, while showing it as TeX typesets it in the paper. It has Apply and Revert along the top, a toolbar, a cell bar with the selected cell’s source, the table in the middle, the Inspector on the right, and a status line along the bottom.

![A table window: the table typeset in the paper with a row selected over it, the toolbar above with the Borders control, the cell bar with the cell’s source, and the Inspector on the right.](table-window)

## Opening and closing {#table-window-opening}

- **Edit Table.** Put the cursor anywhere in a table and choose [[Edit → Table → Edit Table]] (⌥⇧⌘T), or **Edit Table** in the command palette ([[Help → Command Palette…]]). Or right-click in the table: **Edit Table** is first in the menu, before a label’s **Rename Label…** if you clicked one.
- **What it holds.** When the table is in a `table` float with nothing else in it, the window holds the whole float, caption and label too. Otherwise it holds the table’s environment.
- **One window for each table.** Choose Edit Table again in a table whose window is open, and that window comes forward. Several tables can be open at once, each in its own window. While a table has a window, its text is tinted in the main editor.
- **The gutter mark.** A bar beside each of the table’s lines in the main editor’s gutter marks it: blue, or amber while the window has changes not yet applied. Click the bar to bring the window forward.
- **Closing.** Close the window as any other (⌘W). If it has changes not yet applied, it asks whether to apply them first: **Apply**, **Discard** or **Cancel**. A table window closes with its project’s window.

## Apply, Revert and the paper {#table-window-apply}

- **The title** names the table by its label, or by its line when it has none, and its file: *Table: tab:counts — main.tex*.
- **Apply** (⌘S) puts the window’s text into the paper in place of the table. In the main window it is one change, which one Undo takes back. ⌘Return applies and closes the window. Apply changes the paper in the main editor, not on disk: save it there as usual.
- **Packages.** The packages your changes need are added to the main file’s preamble on Apply, in the same Undo step when the table is in the main file, else as a change of their own in the main file. Until then the window typesets the table with them, so you see the result at once. A note says when the preamble needs more than a line: xcolor loaded without its `table` option, or a column spec written as a macro, which the array package (loaded by colortbl, makecell or diagbox) reads as an error.
- **Revert** drops the changes not yet applied, as one change that ⌘Z takes back.
- **When the paper changes too.** If the table is changed in the main window while you have no changes of your own, the window follows. If you have changes elsewhere in the table, both are kept. If both change the same place, a notice asks which to keep: **Keep Mine** or **Take the Paper’s**. If the table is deleted from the paper, Apply is turned off and your text stays to be copied.

## Three views {#table-window-views}

The views are along the right of the toolbar, and in the View menu. The window remembers the last one you used.

- **Typeset** (⌘1): the table as it comes out of TeX, typeset in the paper itself from the paper’s last checkpoint before it, with the paper’s preamble, fonts and line width. It is typeset again as you type. Each cell has a box over it where TeX put it: the status line says **Cells confirmed by TeX** when the rows and cells TeX made are the ones the window expects. When they are not, it says **Cells not placed**, and pointing at it says why: a `longtable` (its rows go to the page one at a time; the window shows the paper’s pages and you edit its cells in the source grid), rows made by a macro, or `\hhline`. Strips along the top and the left select whole columns and rows. **Zoom In** (⌘=), **Zoom Out** (⌘−), **Fit the Table** (⌘0) and **Actual Size** are in the View menu and in the buttons at the canvas’s corner.
- **Source Grid** (⌘2): the cells’ source text in a grid, with the column letters and row numbers of a spreadsheet, and the rules drawn as borders. It works for any table, typeset or not.
- **Source** (⌘3): the window’s text, to edit directly. The selection follows the cursor.

## Selecting and typing {#table-window-cells}

- **Selecting.** Click a cell; ⇧-click or drag for a range; ⌘-click adds another range. Click a column’s or a row’s strip for the whole column or row, and ⇧-click another strip for several. ⌘A selects every cell. The arrow keys move, ⇧ with them extends, and ⌘ with them goes to the table’s edge; Home and End go to the row’s ends. Tab and ⇧Tab move in reading order, and Tab in the last cell adds a row. A merged cell is selected whole.
- **Typing.** Type to replace the cell’s text, or press Return, F2 or double-click to edit it. The cell is edited in a field over it and typeset as you type. Return writes it and goes down, Tab writes it and goes right, Esc leaves it as it was. ⇧Return puts a line break in the cell’s source. Each cell written is one step of Undo.
- **The cell bar** under the toolbar shows the selected cell’s name and source; edit it there and press Return. Beside it is the column’s spec.
- **What would break the table** is not written: a brace or a `$` that does not close, an `&` or a `\\` of its own, a `$` in a column that is already mathematics. A notice says why, with **Edit Again** to go back to your text and **Write It Anyway**.
- **Clear.** Delete or Backspace empties the selected cells, keeping merged cells merged. **Clear Cells** in the Edit menu does the same.

## Rows, columns and order {#table-window-sheet}

The Table menu, the toolbar and the menu of a right click on a cell hold these. Each is one step of Undo, and each is written in the table’s own manner, as the [Table menu](#table-menu)’s commands are.

- **Insert Row Above**, **Insert Row Below**, **Insert Column Left** and **Insert Column Right** insert as many as are selected.
- **Delete Rows** and **Delete Columns** delete the selected rows or columns.
- **Moving.** Select whole rows or columns next to each other, then drag one of their strips to another place; a line shows where they will go. The column spec, `\cline` and `\cmidrule` go with the columns; a `\multirow` moves only with all its rows.
- **Merge Cells** joins the selection into one cell: across a row with `\multicolumn`, down a column with `\multirow`, both ways for a block. The cells’ texts are joined in reading order. A rule between the rows becomes partial rules around the merged cell. In the Inspector, **Merge, Text at the Bottom** puts the text in the last row (`\multirow{-n}`), which keeps it visible in a coloured table. **Split Cell** gives the cells back, the text in the first.
- **Sort Ascending** and **Sort Descending** sort by the active cell’s column, the header staying at the top ([Sorting](#table-sort)). **Sort…** asks for up to three keys, each ascending or descending, read as numbers, as text or either, and how many header rows stay.
- **Transpose** makes the rows columns, and **Make It Publication Quality** gives the table booktabs’ rules ([Publication quality](#table-publication)).
- **Fill Down** (⌘D) and **Fill Right** (⌘R) copy the first row or column of the selection over the rest. **Fill Series** continues what the first cells start: `1, 2` goes on `3, 4`, `0.5, 1.0` goes on `1.5`, `Q1, Q2` goes on `Q3`.
- **Find…** (⌘F) and **Find and Replace…** (⌥⌘F) search the cells’ texts only, with **Aa** for case, **.\*** for a regular expression (with `$1` in the replacement), **Cell** for whole cells and **Selection** for the selected cells. A replacement that would break the table is refused.

## Copy, paste, import and export {#table-window-clipboard}

- **Copy** (⌘C) puts the selected cells on the clipboard as tab-separated text and as an HTML table, which a spreadsheet or a word processor reads, merged cells and bold and italic included. **Cut** (⌘X) copies and clears.
- **Paste** (⌘V) writes a block from a spreadsheet, a web page, TeXforge or plain text into the selection. Pasted into one cell, the block starts there and the table grows to hold it; pasted into a range, one cell fills it, and a block is repeated across it when the range holds it a whole number of times. Pasting a copy back where it came from changes nothing. Text is escaped for TeX (`%`, `&`, `_` and the like); TeXforge’s own copies keep their source.
- **Import** (in the File menu and on the toolbar) reads a CSV or TSV file, an Excel workbook (`.xlsx`), a Markdown table or an HTML table into the selection, as Paste does.
- **Export** writes the table as CSV, TSV or Markdown, the cells as their text without TeX’s markup.

## Borders {#table-window-borders}

The **Borders** control on the toolbar works as Word’s does. The button sets the last preset again on the selection; the arrow beside it opens the list:

![The Borders list open over the four payoffs, All Borders pointed at: its lines previewed in orange over the typeset table before it is chosen, and the note that vertical lines go against booktabs.](table-borders)

- **Bottom**, **Top**, **Left** and **Right Border**; **No Border**, **All Borders**, **Outside Borders**, **Inside Borders**, **Inside Horizontal** and **Inside Vertical Border**; **Thick Box Border**, **Top and Bottom Border**, **Top and Thick Bottom Border** and **Double Bottom Border**. Pointing at one previews its lines in orange over the typeset table.
- **The line style** beside it: **Single**, **Double**, **Thick (1pt)**, **Thicker (1.5pt)** or **Booktabs’ rules**. **The colour** field takes a colour of xcolor or of the paper: a name, a mix such as `gray!50`, or `[HTML]{1F4E79}`.
- **The Border Painter** (the brush) paints single edges: click the edge of a cell to give it the line style, ⌥-click to take it away, Esc to stop.
- **How they are written.** A whole horizontal line is `\hline`, a partial one `\cline`; vertical lines are `|` in the column spec, or in a `\multicolumn` for a single cell. Double lines are `\hline\hline` and `||`, thick ones makecell’s `\Xhline` and `\Xcline` or `!{\vrule width …}`, coloured ones `\arrayrulecolor`. A double line that meets vertical lines, or covers only part of a row, is drawn with `\hhline`. In a booktabs table, or in a table with no rules yet when the paper loads booktabs, the horizontal lines are booktabs’ rules: `\toprule`, `\midrule`, `\bottomrule` and `\cmidrule`, a thick one `\specialrule`. Vertical lines are written if you ask, with a note that they go against booktabs’ style.

Some lines cannot be written, and the notice says so: a coloured thick partial line, a coloured double line next to another colour, and any line of a `tblr` table, whose rules are its `hlines` and `vlines` keys (set them in the source).

## Widths and layout {#table-window-layout}

- **A column’s width.** In the typeset view, drag the right edge of a column’s strip above the table; a line follows the pointer with the width it will write. The column becomes a paragraph column that wide (`p{3.2cm}`, its alignment kept with `>{\raggedright\arraybackslash}`, which needs array), in the unit the table already uses, else the paper’s tables’ unit, else fractions of `\linewidth` for a table set to the line, else centimetres. In a `tabularx` with several X columns, dragging an X column’s edge changes the X columns’ shares instead. The Inspector’s **Width** field takes a width typed (`3cm`, `0.3\linewidth`); empty takes it away.
- **Fit to Line…** (on the toolbar under **Layout**) offers three ways, each with what it does to the type: **Wrap text columns (tabularx)**, recommended, which wraps the text columns to fill the line and keeps the type the paper’s size; **Shrink when too wide (adjustbox)**, which scales the table down only when it is wider than the line; and **Scale to the line (\resizebox)**, marked discouraged, because it scales the type and the rules with the table, larger or smaller than the paper’s. A way that does not suit the table says why. **Unfit** takes the fit away.
- **Landscape** turns the table: a float becomes rotating’s `sidewaystable`, on a page of its own; a `longtable`, or a paper that loads pdflscape or lscape, gets a `landscape` page. Again, it is turned back.
- **Split Table…** makes two tables of a wide one: choose for each column whether it goes in the first table, the second, or both (the key columns, such as the names), and whether the second caption reads “(continued)” or the two are Table 3a and 3b. **Join Tables** puts two such tables back as one.
- **Convert To** writes the table in another environment: `tabular`, `tabular*`, `tabularx`, `tabulary`, `longtable`, `xltabular`, `array` or tabularray’s `tblr`, its widths, rules and merged cells kept as the environment allows. An environment that cannot hold the table is turned off; the **Layout** popup says why.
- **Spacing.** The Table tab’s **Row spacing** (`\arraystretch`) and **Padding** (`\tabcolsep`, each side of a column) are set inside the table’s float or group, so they change this table only. In a `tblr` table they are its `stretch` and `colsep` keys.

The packages these need (array, tabularx, adjustbox, rotating, pdflscape, tabularray and its booktabs library) go into the main file’s preamble with Apply, in the same step of Undo. When the TeX that typesets the paper has no such package, Apply says so.

A `tblr` table is set without TeX’s `\halign`, so its typeset cells cannot be pointed at: edit it in the source grid. Merging, alignment and colours are written in tabularray’s own keys there.

## The Inspector {#table-window-inspector}

The Inspector (View → **Inspector**) shows the selection’s settings in four tabs. Each change is one step of Undo. A field changes the table when you press Return; Esc puts it back.

- **Cell:** the cell’s source, and whether it is mathematics (the column sets its text as a formula, without `$`). **Merge Cells** or **Split Cell**. **Align** the cell alone (**Left**, **Centre**, **Right**, with `\multicolumn{1}{…}`), or back to its **Column’s** alignment. **Colour**: a shade (`\cellcolor`). **Header**: **Bold**, **Small Caps** and **Italic** for the selected cells, **Turn** to run the text upwards (`\rotatebox{90}`, or makecell’s `\rothead` where the paper already uses it), **Whole Header Row** to make the header bold, and a **Corner** with a diagonal line, the row name below it and the column name above (diagbox). **Note**: a note under the table, its marker in the cell (threeparttable). **Borders**: Outside, All, None.
- **Column:** the column’s spec; **Alignment** (in a paragraph column it keeps its width); **Width** ([Widths and layout](#table-window-layout)), with the width as typeset shown in the empty field, and for an X column its **Share** of the X columns’ width; **Colour** (`\columncolor`); and its **Numbers**: lined up on the decimal marker as siunitx’s `S` or dcolumn’s `D` column, back to text with **As Text**, or rounded to a number of places with **Round**.
- **Row:** its part of the table (a `longtable`’s heads and feet are named), **Colour** (`\rowcolor`), and **Borders**: Top, Bottom, Double Bottom, None.
- **Table:** the environment and its size. **Caption**: its text, **Above** or **Below** the table, or **No Caption**. **Label**: change it here (Return changes this table’s label only), or type the new key and choose **Rename Everywhere…**, which opens the main window’s [Rename](#rename-key) with it: the label and every `\ref` to it, listed before anything changes. **Stripes**: every other body row shaded (`\rowcolors`), in a colour you choose. **Row spacing** and **Padding** (`\arraystretch`, `\tabcolsep`). **Pages**, for a `longtable`: **Repeat the Head** at the top of each page after “(continued)”, a **Continued Foot** at the foot of each page but the last, and the caption on later pages. **Notes**: each note’s text, **×** to remove it, and **Renumber**. **Rules**: booktabs’ or LaTeX’s, and **Make It Publication Quality**. **Computed**: rows and columns that are totals or means of the cells above them, with **Update** to compute them again.

A colour field offers the colours the table uses, then the paper’s (its `\definecolor`s, and the names xcolor loads), then xcolor’s own.

## The window’s menu {#table-window-menu}

A table window has a menu of its own: on a Mac it takes the place of the main window’s menus while the table window is in front; on Windows and Linux it is the window’s own menu bar. An item that does not suit the selection is turned off.

| Menu | Items |
| --- | --- |
| File | **Apply** (⌘S), **Apply and Close** (⌘Return), **Revert**, **Import**, **Export**, **Close** (⌘W) |
| Edit | **Undo** (⌘Z), **Redo** (⇧⌘Z), **Cut**, **Copy**, **Paste**, **Clear Cells**, **Select All** (⌘A), **Fill Down** (⌘D), **Fill Right** (⌘R), **Fill Series**, **Find…** (⌘F), **Find and Replace…** (⌥⌘F) |
| Table | **Insert Row Above**, **Insert Row Below**, **Insert Column Left**, **Insert Column Right**, **Delete Rows**, **Delete Columns**, **Merge Cells**, **Split Cell**, **Format** (**Bold**, **Italic**, **Small Capitals**, **Turn Text Upward**, **Cell Colour…**), **Caption and Label…**, **Add Note…**, **Stripe Rows**, **Repeat Header on Each Page** (a `longtable`), **Align**, **Borders**, **Sort…**, **Sort Ascending**, **Sort Descending**, **Transpose**, **Make It Publication Quality**, **Fit to Line…**, **Unfit**, **Landscape**, **Split Table…**, **Join Tables**, **Convert To** |
| View | **Typeset** (⌘1), **Source Grid** (⌘2), **Source** (⌘3), **Zoom In** (⌘=), **Zoom Out** (⌘−), **Fit the Table** (⌘0), **Actual Size**, **Inspector** |

**Cell Colour…**, **Caption and Label…** and **Add Note…** open the Inspector at their field. The toolbar has **Bold**, **Italic**, **Turn Text Upward** and **Cell Colour…** beside the alignment buttons, pressed when the active cell has the look.
