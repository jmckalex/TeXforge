# TikZ pictures

TeXforge edits a TikZ picture of your paper in a window of its own: the picture as the paper typesets it, its source beside it, and a list of what it is made of. Drag its points and nodes, draw new items with the tools, change their style, line them up, and **Apply** puts the result into the paper as one change, which one Undo in the main window takes back.

![A picture window: the tools on the left, the picture typeset in the paper on the canvas, a curve selected in the structure list with its handles over the canvas, its text selected in the source pane, and its style in the Inspector.](picture-window)

The sections that follow are a chapter of their own: a [tutorial](#tikz-tutorial) to start with, a [tour of the window](#tikz-window), the reference ([tools](#tikz-tools), [handles](#tikz-handles), [the Inspector](#tikz-inspector), [Arrange](#tikz-arrange), [loops, matrices and plots](#tikz-loops), [plots with pgfplots](#tikz-pgfplots), [commutative diagrams](#tikz-cd)), [inline pictures and slides](#tikz-inline), [how your code is kept](#tikz-code), [what can be edited](#tikz-editable), [speed and memory](#tikz-speed), [keys](#tikz-keys) and [troubleshooting](#tikz-troubleshooting).

## What it promises {#tikz-promises}

- **Your code stays yours.** The picture’s text is the editor’s only model of it. Nothing is made again from a drawing of the editor’s own: what the canvas shows is what TeX makes of your text, typeset in your paper, with its preamble, macros, fonts and line width.
- **Only what you change is rewritten.** Drag a node and the two numbers after its `at` change; nothing else in the picture moves in the text. Choose a colour and one key goes into the item’s options. Comments, blank lines, indentation, the order of the items, the way options are spelt (`draw=red` or `red`), units (`5mm`), macros and loops stay as you wrote them ([How your code is kept](#tikz-code)).
- **What it cannot read, it shows.** An item the editor does not read whole, such as a command of your own, a sine curve or a `\foreach` loop’s copies, is still drawn exactly, because TeX draws it. It is *shown*: it can be selected, deleted, duplicated, put in another order and moved as a block, but its text is changed only by you, in the source pane ([What can be edited](#tikz-editable)).
- **Nothing reaches the paper until you Apply.** The window works on a copy of the picture’s text. Apply puts the copy in the paper as one change; Revert drops it.
- **The paper can change while the window is open.** A change made in the main window reaches the window too, and the window asks before it lets one of the two overwrite the other ([When the paper changes too](#tikz-paper-changes)).

## What it is not {#tikz-not}

- **Not a drawing program that exports TikZ.** There is no drawing file beside your `.tex`, and nothing is converted: every change is a change to the picture’s text, as you might have typed it.
- **Not every library’s editor.** A pgfplots `axis` inside a picture has a mode of its own, in which its limits, points, labels, plots and legend are changed ([Plots with pgfplots](#tikz-pgfplots)), and so has a tikz-cd diagram, whose cells, rows, columns, arrows and labels are changed ([Commutative diagrams](#tikz-cd)). Other libraries’ environments are not edited by hand: a `circuitikz` environment does not open, since its library lays it out, and neither does a picture made by another environment, such as a `forest` tree ([What can be edited](#tikz-editable)).
- **Not planned:** boolean operations on paths (union, difference), freehand smoothing, raster effects, importing SVG.

## Which papers {#tikz-engines}

| Paper | Edit Picture |
| --- | --- |
| LaTeX with pdfLaTeX, LuaLaTeX or XeLaTeX | Yes. |
| LaTeX by dvips (`latex`, then dvips and Ghostscript) | Yes. |
| Plain TeX with pdfTeX or LuaTeX, `\tikzpicture … \endtikzpicture` | Yes. |
| beamer slides | Yes, slide by slide ([Pictures on beamer slides](#tikz-beamer)). |
| A tikz-cd diagram (`\begin{tikzcd}`) | Yes, in diagram mode ([Commutative diagrams](#tikz-cd)). |
| ConTeXt | No: the window says so. |

A picture can be anywhere the paper reads it: in the main file, in a file the paper reads with `\input` or `\include`, inside a `figure`, a `\resizebox` or a beamer frame. It is typeset where it is, so `\linewidth`, the font size and your own macros are those of its place in the paper.

A picture inside a macro’s *definition* (`\newcommand{\fig}{\begin{tikzpicture}…}`) does not open, since it is typeset where the macro is used, perhaps several times.

