# Commutative diagrams

A tikz-cd diagram (`\begin{tikzcd} … \end{tikzcd}`, or plain TeX’s `\tikzcd … \endtikzcd`) opens in the picture window in a mode of its own, *diagram mode*. There the diagram is what tikz-cd makes of it: a grid of cells, with arrows between them. You select cells, rows, columns and arrows, and change them on the canvas or in the Inspector. As everywhere in the window, each change is an edit of the diagram’s text, and TeX draws the result.

![A square in diagram mode: the grid’s dashed lines and the row and column headings round it, cell 1-2 selected on the canvas, in the structure list and in the source pane, and its text, colour and place in the Inspector.](tikz-cd-cell)

## Opening a diagram {#tikz-cd-open}

- **Edit Picture.** Put the cursor in the diagram and choose [[Edit → Edit Picture]], or **Edit Picture** in the right-click menu, in the editor or in the preview ([Opening and closing](#tikz-opening)).
- **A new diagram.** [[Insert → Figures and Tables → Commutative Diagram…]] starts from a template ([A new diagram](#tikz-cd-new)).
- **The title bar** reads *commutative diagram, 2 × 2* after the title: its rows and columns, kept up to date.
- A diagram with no `\end{tikzcd}` does not open: *This diagram has no \end{tikzcd}.*

## The window in diagram mode {#tikz-cd-window}

- **The tools** down the left side are three: **Select** (V), **Arrow** (A) and **Text** (T). With a cell selected, typing goes to the cell, so V, A and T choose a tool only when no cell is selected, or after Esc.
- **The canvas** shows the diagram as TeX drew it, with a dashed line through each row and each column, and a dot at each empty place, one row and one column beyond the last included. **Grid** and **Places**, in the canvas bar, hide the lines and the dots. Above the grid are the columns’ numbers, and to its left the rows’: these are the headings. Point at any part for a tooltip that says what it is.
- **The structure list** names the rows (*Row 1*, with how many of its places are filled), each row’s cells, with their text and place (`1-2`), and under each cell the arrows written in it, *S → T*, with their labels. The counts read *4 cells, 4 arrows*.
- **The source pane** and the canvas select together: a cell selects its text, an arrow its whole `\arrow[…]`, and the cursor in the source selects the arrow or the cell it is in.
- **The arrow keys** go from place to place in the grid; from an arrow, to the cell it is written in. Esc selects nothing.
- **Shown parts.** An arrow made by a command of your own is drawn dashed in the warning colour, with the reason in its tooltip, the list (*shown*) and the Inspector: it is drawn exactly, but has no handles and no controls. An arrow whose labels the editor does not read has their boxes dashed instead (*labels shown*). When the editor does not read the diagram as a grid at all, the whole diagram is shown, and nothing in it is changed on the canvas.
- **Not here:** the Arrange tab, the grid’s snapping, and the drawing tools. In the window’s menu, **Delete** removes what is selected, **View ▸ Grid** is the canvas bar’s Grid, and the **Object** menu’s items are turned off.

## Changes, and the check {#tikz-cd-check}

Each change, on the canvas or in the Inspector, is one change in the source pane, which ⌘Z takes back; Apply puts them in the paper as one change. The status line says what was done (*Column 2 removed, with 3 arrows*) or why not (*An arrow ends at a cell: 3-3 is empty*).

A change to the grid or the arrows (inserting or removing a row or column, moving a cell, drawing, moving, reversing or removing an arrow) waits for the diagram to be typeset (*A moment: the diagram is being typeset*), and is then checked against what TeX draws. When TeX stops with an error, or draws a different diagram from the one intended, the change is undone and the status line says so: *Taken back: the run draws another graph*. Changes to text, labels and styles are not checked this way: the canvas shows them.

## Cells {#tikz-cd-cells}

- **Typing a cell’s text.** Double-click a cell or an empty place, press Return with one selected, or just type with one selected (the key starts the text). The Text tool does it with a click. A field opens over the cell with its TeX: Return sets it, Esc leaves it as it was, and Tab sets it and goes on to the next place, along the row and then to the next row (⇧Tab goes back). The Inspector’s **Text** field does the same.
- **An empty place** past the end of its row, or in the row beyond the last, gets the `&` and `\\` it needs when you type in it.
- **Refused:** text with unbalanced braces or a bare `&`. A cell whose text is in pieces around an arrow is changed in the source pane.
- **Moving a cell.** Drag a selected cell to another place: to an empty place it moves, onto a cell the two change places, and the arrows go with their cells. A dashed box shows where it goes, and the status line says *Move to 2-3* or *Exchange with 2-3*. Empty places a move leaves at the end of a row are taken away, so that moving it back gives the text as it was. A cell at either place that a shown arrow starts, ends or is written in is not moved.
- **Delete** takes out a selected cell’s text. When arrows start or end at it, the cell keeps them, as `{}`; press Delete again, or **Empty the Cell** in the Inspector, to take the arrows too.
- **The Inspector** of a cell has its Text, its **Colour** (written `|[red]|` before its text) and **Empty the Cell**, and says its name, its place and the arrows written in it.

## Rows, columns and separations {#tikz-cd-rows}

- **Inserting.** While the pointer is over the headings, a **+** shows before each row and column: click it for an empty row or column there, and the arrows across it are lengthened. There is none after the last: the places beyond it are there already, and typing in one makes it.
- **A row or a column selected,** by a click on its heading: its Inspector has **Insert Above** and **Insert Below** (**Insert Left** and **Insert Right** for a column), **Remove**, which takes away the arrows that start or end in it too, and **Extra space**: the space below the row (`\\[1ex]`) or before the column (`&[1em]` in the first row). Delete removes it too. The only row or column is not removed.
- **Separations.** The thin line between two headings is a handle. Drag it to set the whole diagram’s `row sep` or `column sep` to the nearest of tikz-cd’s words (tiny, small, scriptsize, normal, large, huge). Hold ⌥ for any length, in em; hold ⇧ to change only that one gap (`&[…]` or `\\[…]`).
- **With nothing selected** the Inspector has **Row sep** and **Column sep** (a word or a length; empty for tikz-cd’s own) and **Cramped**.

## Arrows {#tikz-cd-arrows}

![The arrow f selected: a round handle at each end and a diamond at its middle, its label in a dashed box with its flip control, and its Inspector with the head, tail and line pickers, shift, bend, crossing over, colour, the label’s text, side and position, and Add Label, Reverse and Remove.](tikz-cd-arrow)

- **Drawing.** With the Arrow tool, drag from a cell to another cell: a dashed line follows the pointer. Drag out of a cell and back into it for a loop, on the side you left by. A drag that ends on an empty place draws nothing.
- **From the keyboard:** with a cell selected, ⌥ and an arrow key draw an arrow to the nearest cell that way, along its row or column.
- **Changing its ends.** A selected arrow has a round handle at each end: drag one to another cell, and that end moves there.
- **Shift and bend.** The diamond at the arrow’s middle: drag it across the arrow for a shift, in tikz-cd’s steps (hold ⌥ for any amount); hold ⇧ to bend the arrow through the pointer, by 5°. Back to the middle, the key goes.
- **2-cells.** With the Arrow tool, drag from one arrow to another: both get a named empty label, and a `Rightarrow` joins the two.
- **Delete** removes the selected arrow, and any arrow that ends at its labels’ names.

The new or changed arrow stays selected. Its Inspector:

| Field | What it writes |
| --- | --- |
| Head | the default arrow, `two heads`, `harpoon`, `harpoon'`, `no head` |
| Tail | none, `hook`, `hook'`, `tail`, `maps to` |
| Line | solid, `dashed`, `dotted`, `squiggly`, `Rightarrow` (double), `equal`, `dash`, `phantom` (none) |
| Shift | steps of tikz-cd’s shift: left positive, right negative; 0 for none |
| Bend | degrees: left positive, right negative; 0 for straight (`bend left=30`) |
| Crossing over | a gap in the arrows it crosses; the arrow is moved after them, so that it is drawn over them |
| Colour | from the colour chooser ([Colours](#tikz-colours)): an xcolor colour, or one the document defines; *the text’s* for none |
| Line width | a length |

**Reverse** exchanges its ends, each label staying on its side of the line; **Remove** takes it out. An arrow written with a whole name such as `hookrightarrow` shows as its parts, and is rewritten as keys when you change one. A `squiggly` line needs TikZ’s `decorations.pathmorphing` library, which Apply adds ([Libraries and the preamble](#tikz-libraries)).

## Labels {#tikz-cd-labels}

- **A new label:** press L with the arrow selected, or **Add Label** in the Inspector, and type it at once on the canvas. Return types over the first label, or makes one when there is none.
- **Flipping:** `'` flips the first label to the other side of the arrow; the small round control beside each label flips that one.
- **Placing:** a selected arrow’s labels have a dashed box. Drag one along the arrow to place it: near tikz-cd’s words (`near start`, `midway`, `very near end` and the others) it takes the word, and between them `pos=`. Double-click a label to type over it.
- **The Inspector** has, for each label, its text, its side (*on its left*, *on its right*, or *on the arrow*, tikz-cd’s `description`), its position, and **Remove**.
- **A label in use.** A label whose name is the end of a 2-cell is not removed: *Not removed: its name is an end of 1 arrow (a 2-cell’s): remove it first.*

## A new diagram {#tikz-cd-new}

![Insert → Commutative Diagram…: the gallery at the top of the editor, with Square, Triangle, Pullback, Exact sequence and 2-cell, each drawn small, and the note on where Apply puts the diagram.](tikz-cd-gallery)

[[Insert → Figures and Tables → Commutative Diagram…]] shows a gallery at the top of the editor: **Square**, **Triangle**, **Pullback**, **Exact sequence** and **2-cell**. Esc, or a click outside it, closes it. Choose one, and a picture window opens on it, in diagram mode, with the first cell’s text selected in the source pane: type to replace it.

- **Where it goes.** As for a new picture, the window works for the place at the cursor, in the document’s body and not in a picture ([Drawing a new picture](#tikz-tutorial-new)). Apply puts the diagram in `\[ … \]` when the place is text, and bare in mathematics (a display, `$ … $`, `equation`, `align`) or in a command’s argument. The bar under the title offers to put it in a figure instead.
- **The preamble.** Apply adds `\usepackage{tikz-cd}` when the paper loads neither tikz-cd nor TikZ’s `cd` library, after the line that loads TikZ or else after the last `\usepackage`, in the same change as the diagram when it is in the main file. The Pullback’s corner (`\lrcorner`) needs amssymb, which Apply adds too when the paper has nothing that gives it, and a paper with babel gets `\usetikzlibrary{babel}`. Until then, the window loads them for itself, so the canvas shows the diagram at once.
