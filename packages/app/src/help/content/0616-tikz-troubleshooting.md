# Picture troubleshooting

## Edit Picture does not open {#tikz-trouble-open}

**“The cursor is not in a tikzpicture environment or a \tikz picture.”** Put the cursor between `\begin{tikzpicture}` and `\end{tikzpicture}`, or in a `\tikz` command, in the file that holds the picture. A picture made by another environment, such as `forest`, is not a TikZ picture to the editor.

**“A circuitikz diagram is drawn by its library and cannot be edited in a picture window.”** Its library lays it out ([What can be edited](#tikz-editable)). A `tikzcd` diagram opens, in diagram mode ([Commutative diagrams](#tikz-cd)).


**“This picture is in a macro’s definition…”** It is typeset where the macro is used, perhaps several times and differently, so its text cannot be tied to one drawing. Edit it in the source, or take it out of the macro.

**“This picture has no \end{tikzpicture}.”**, **“This diagram has no \end{tikzcd}.”**, or **“This \tikz picture is not closed…”**: finish the picture first.

**No Edit Picture in the right-click menu.** In the editor it is offered only in a picture that opens: not in a picture inside a macro’s definition, or in a `.bib` file. On a word marked as misspelt, the spelling menu comes instead: right-click beside it. In the preview, right-click on the picture’s drawing; elsewhere on a page there is no menu ([Opening and closing](#tikz-opening)).

**“The paper has no session yet…”** The paper has not been typeset since it was opened. Wait until the preview shows it, then choose Edit Picture again.

**Insert → Picture… says the cursor is in the preamble, or in a picture already.** A new picture goes in the document’s body; in a picture, Edit Picture edits that one.

## The window opens but shows no picture {#tikz-trouble-empty}

**“The picture was not typeset: the paper does not reach it here.”** TeX never got to the picture: it is inside `\iffalse … \fi`, in a part of the paper left out by `\includeonly` or a condition, or in a file the paper does not read. Make the paper reach it, and the window typesets it.

**“The picture cannot be typeset: pictures are edited with pdfLaTeX, LuaLaTeX, XeLaTeX, plain pdfTeX and LuaTeX, and LaTeX by dvips in this version.”** The paper is typeset with ConTeXt, or another engine the window does not support.

**The paper has an error before the picture.** The window typesets the paper up to the picture, so an error there stops it too. Fix it in the main window; the window follows.

## Items are shown, not editable {#tikz-trouble-shown}

Select the item: the Inspector says why. The usual reasons are a loop, a command of your own, a computed shape, or a style that makes TeX draw something other than the text says ([What can be edited](#tikz-editable)). A shown item can still be moved as a block, deleted and duplicated, and its text changed in the source pane.

**Every item is shown, and New shapes says the whole picture is one block.** TeX’s record of the picture could not be read, as with a version of pgf the editor does not know. The canvas and the source pane still work.

**A handle is hollow.** That point follows a node, is computed, or is written with a macro: point at the handle for the reason ([Handles](#tikz-handle-kinds)).

## Drawing and dragging {#tikz-trouble-drawing}

**An edge is not drawn.** An edge goes from a node to a node: start the drag on a node, and end it on one. Use the line tool for a line from anywhere.

**“Not drawn: a point of it cannot be written in the picture’s coordinates.”** The picture, or the scope the new item would go in, is transformed in a way the editor cannot turn back into numbers. Draw it elsewhere, or type it in the source pane.

**Several items do not move together.** One of them has a point that follows a node or is computed, or is shown only: move them one at a time, or put them in a group.

**Align or Distribute leaves an item where it was.** A node placed by another (`right=of a`) keeps its placement, and an item with a point that follows a node cannot be moved by its numbers.

**“Wait for the picture to be typeset, then try again.”** Arrange measures what TeX drew, so it waits until the canvas shows the text as it is.

**A pgfplots axis has no handles.** Plot mode needs the axis selected alone, and the canvas showing the source pane’s text: while a change is typeset, the handles wait. A plot of a function has no point handles, and a 3d, polar, Smith chart or ternary axis has none at all: type its values in the Inspector ([Plots with pgfplots](#tikz-pgfplots)).

**A plot’s file is read only.** The Data panel says why: the file is outside the project, is not a data file, is over 1 MiB or is missing, or the table is read into a macro ([Data files](#tikz-plot-files)).

**“data/rounds.csv is in the project already: choose another name.”** Insert → Plot… never writes over a file: give the new data file another name in the gallery.

**A named style is greyed in the Styles section.** It cannot go on the selected items: point at it for the reason, such as a style defined by code. A style TikZ applies by itself (`every node`) has no box ([Named styles](#tikz-styles)).

## Apply {#tikz-trouble-apply}

**“Not applied. The paper’s text of the picture has changed since this window last had it.”** The picture changed in the main window at the same moment. The window takes the change and asks what to keep ([When the paper changes too](#tikz-paper-changes)); Apply again then.

**“Not applied. The picture’s text is in the paper more than once; Apply cannot tell which.”** Make the copies differ, or apply one at a time.

**“Not applied. The picture’s file is no longer open in the main window.”** Open the file again in the main window, then Apply.

**Apply is turned off, and the window says the picture is no longer in the paper.** It was deleted, or its `\begin` or `\end` taken away. Your text is still in the source pane, to copy; **Close Without Applying** closes the window.

**“data/rounds.csv has changed since the picture window read it.”** A data file the picture changes was changed in the main window too. Nothing was applied. The picture window keeps its own copy of a file it has changed: Revert drops it, with the picture’s changes, and the window reads the file again the next time you come back to it from another window; then make the change again.

**“Not applied: the styles and colours go in the main file’s preamble, and the main window has no main file now.”** A style or a colour waits for the preamble: show the paper in the main window, so that it has a main file, then Apply.

**“Not applied: the preamble’s style “box” is not as the picture window read it: open the picture again.”** The preamble changed while the window was open. Close the window, keeping its text if you need it, and open the picture again, so that the window reads the preamble afresh.

**“Not saved. figures/states.tex was not written: figures/states.tex already exists.”** Save as Figure File never writes over a file: choose another name.

## Commutative diagrams {#tikz-trouble-cd}

**“Taken back: …”** A change to the diagram’s grid or arrows is checked against what TeX draws, and this one made TeX stop with an error, or draw a different diagram: *Taken back: the run draws another graph*. Often a command of your own adds arrows the editor does not see, and the change would have broken them: make it in the source pane ([Changes, and the check](#tikz-cd-check)).

**“A moment: the diagram is being typeset.”** A change to the grid waits for the canvas to show the text as it is: try again when it does.

**“Not removed: its name is an end of 1 arrow (a 2-cell’s): remove it first.”** The label names an end of a 2-cell’s arrow: remove that arrow first, then the label ([Labels](#tikz-cd-labels)).

**A diagram’s arrow has no handles, and is dashed.** It is shown: a command makes it, or its labels are not read. Its tooltip, the list and the Inspector say why. When the whole diagram is shown, nothing in it is changed on the canvas: change it in the source pane.

## The canvas {#tikz-trouble-canvas}

**The canvas looks out of date, or keeps an old picture.** The text has an error, or TeX is still at work: the status line says which. The canvas keeps the last picture that typeset until the error is fixed.

**With XeLaTeX, a picture with a fading or a transparency group stays marked out of date.** It is drawn as the paper draws it, but its page stays marked as not final. Patterns, opacity and shadings are drawn as in the paper.

**In a paper with `\DocumentMetadata`, patterns, opacity and shadings are not drawn right on the canvas.** With that command, pgf’s resources go to LaTeX’s PDF management, which writes them at the end of the document, so the picture’s page lacks them, with every engine. The paper itself is not affected.

**A pattern’s hatching sits a little differently against the picture’s edges than in the paper.** A pattern is laid on its page’s own grid, and the canvas’s page starts at the picture, the paper’s page at its corner: the lines may shift by less than one repeat of the pattern. The paper is not affected.

**The window takes a long time to open.** The paper was busy typesetting, or the window could not start from where the paper is, and typeset it from its start ([Speed and memory](#tikz-speed)).

**The computer runs short of memory.** Each picture window holds a TeX session of its own, about 550 MB with XeLaTeX: close those you are not using.
