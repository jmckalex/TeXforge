# What can be edited

Every item of a picture is drawn exactly, since TeX draws it. What differs is how much of it the editor’s handles and fields can change. Each item has one of these marks, shown in the Inspector, and *shown* also in the structure list:

| Mark | What it means | In the window |
| --- | --- | --- |
| **Editable** | The editor read the item whole, and TeX drew exactly what that reading predicts | Handles for its points, controls and nodes; every Inspector field; every tool and Arrange command |
| **Shown only** | The editor does not read it, or TeX drew something other than its reading predicts | Drawn and selected as a whole; deleted, duplicated, put in another order, moved as a block; its text is changed in the source pane |
| **A scope** | A `scope` or a layer, holding items | Selected, moved, turned and scaled as one; its items listed under it |
| **Draws nothing** | A definition inside the picture, such as `\def\r{0.5}` | Listed; its text is selected in the source pane |
| **Not typeset yet** | TeX has not reached it, as after an error | Listed; changes once the picture typesets |

The Inspector names a shown item more closely when the window can still change it: *A repeat* for a `\foreach`, whose list has fields of its own; *A matrix*, whose rows, columns and cells have; and *Shown; moves as a block* for another item that can be moved whole. The structure list marks them all *shown*.

**The check.** An item is editable only when two readings agree: the editor’s, of the text, and TeX’s, of what it drew while typesetting the paper. When a style, a macro or a package changes what an item draws in a way its text does not show, the two disagree, and the item is shown instead, with the reason. So an item is never edited on a guess.

**The whole picture as one block.** When TeX’s record of the picture cannot be read at all, for example with a pgf version the editor does not know, the whole picture is one block: the canvas and the source pane still work, and the picture follows as you type, but nothing has handles. New shapes says why.

## Editable {#tikz-editable-yes}

| What | Examples |
| --- | --- |
| Paths of lines, curves, rectangles, circles, ellipses, arcs and grids | `\draw (0,0) -- (2,1) -- cycle;`, `\draw (0,0) .. controls (1,1) and (2,1) .. (3,0);`, `\draw (1,1) circle [radius=1];` |
| Nodes and coordinates, with their text | `\node[draw] (a) at (0,0) {$A$};`, `\coordinate (c) at (1,2);` |
| Nodes placed by another | `\node[right=of a] (b) {B};` (its distance is dragged) |
| Edges, and nodes on paths | `\draw[->] (a) -- (b);`, `\draw (a) to[bend left] node[above] {x} (b);`, `\draw (a) edge (b);` |
| Polar and relative points | `(30:1)`, `++(1,0)`, `+(0,1)` |
| A plot of points | `\draw plot coordinates {(0,0) (1,1) (2,0)};` |
| A plot of an expression (by its fields) | `\draw[domain=0:2] plot (\x, {\x*\x});` |
| A matrix whose cells’ nodes can be counted (by its fields and cells) | `\matrix (m) {\node {a}; & \node {b}; \\};`, or `matrix of nodes` with plain cells: `2 & 0 \\` |
| Scopes and layers | `\begin{scope}[shift={(1,0)}] … \end{scope}`, `\begin{pgfonlayer}{background} … \end{pgfonlayer}` |
| Clips | `\clip (0,0) rectangle (2,2);` |

An editable item may still have points that cannot be dragged: an end that follows a node, a point computed by `calc`, a number written with a macro. Their handles are hollow, with the reason ([Handles](#tikz-handle-kinds)).

## Shown, and why {#tikz-editable-shown}

| What | The reason the Inspector gives |
| --- | --- |
| `\foreach` | *a \foreach: what it draws is shown*; the Inspector calls it *A repeat*, and its list has fields of its own ([Loops](#tikz-repeat)) |
| A command of yours or a package’s, such as `\mylabel{…}` | *a command of the author’s or a package’s*: the editor cannot see what it draws |
| A pgfplots `axis`, `semilogxaxis`, `semilogyaxis`, `loglogaxis`, `groupplot`, `polaraxis`, `smithchart` or `ternaryaxis` | *a pgfplots axis (axis): edited in plot mode* ([Plots with pgfplots](#tikz-pgfplots)) |
| Another environment inside the picture | *an environment the parser does not read* |
| `\pic` | drawn by its definition, which the editor does not read |
| A matrix whose cells’ nodes cannot be counted from their text | *a \matrix: TikZ lays out its cells* |
| `graph`, `calendar`, `datavisualization` | statements the editor does not read |
| `plot file`, `plot function` | the points are in a file, or computed by gnuplot |
| `sin`, `cos`, `parabola` | *TeX computes its shape, so it has no handles* |
| `let`, `child` | the points are computed; TikZ places a tree’s nodes |
| A `\foreach` or `decorate` operation inside a path, a `pic` on a path | what it draws is made by TikZ |
| A macro inside a path | *the editor cannot see what it does* |
| A group in braces, text that is not TikZ, a definition that draws | *a group in braces*, *text that is not TikZ*, *a definition* |
| An item TeX drew differently from its text | *TikZ read …, the parse expected …*, or a count of paths or nodes that does not agree |
| On a beamer slide, an item with its own overlay, on the slides it is not on | *not on slide 1 (<2->)*; it is listed faint ([Items on other slides](#tikz-beamer-items)) |

A shown item can be moved as a block, deleted, duplicated and put in another order. To change it otherwise, edit its text in the source pane: the canvas follows as you type.

## Pictures that do not open {#tikz-editable-no}

| Picture | Why |
| --- | --- |
| `\begin{circuitikz}` | Drawn by its library, which lays it out: *A circuitikz diagram is drawn by its library and cannot be edited in a picture window.* (A `tikzcd` diagram opens, in diagram mode: [Commutative diagrams](#tikz-cd).) |
| A `tikzcd` diagram with no `\end{tikzcd}` | *This diagram has no \end{tikzcd}.* |
| A picture inside a macro’s definition | It is typeset where the macro is used, perhaps several times |
| A picture with no `\end{tikzpicture}`, or a `\tikz` not closed | It has no end to replace on Apply |
| A tree made by another environment, such as `forest` | It is not a `tikzpicture`: *The cursor is not in a tikzpicture environment or a \tikz picture.* |
| A ConTeXt paper | Not one of the engines pictures are edited with |

