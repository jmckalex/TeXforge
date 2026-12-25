# The picture window

A picture window has a title bar, the tools down its left side, the canvas with its bar above it, the source pane under the canvas, the structure list and the Inspector on the right, and a status line along the bottom.

Drag the line above the source pane to make it taller or shorter, and the line along the side panel’s left edge to make the panel wider or narrower; the canvas takes what is left. In the side panel, the line above the Inspector’s tabs shares the panel between the structure list and the Inspector (it is not there while the Inspector is folded away). With one of these lines chosen by Tab, the arrow keys move it. A double click on it gives the usual size back. The sizes are kept for the next picture window.

![A picture window: the tools on the left, the picture typeset in the paper on the canvas, a curve selected in the structure list with its handles over the canvas, its text selected in the source pane, and its style in the Inspector.](picture-window)

## Opening and closing {#tikz-opening}

- **Edit Picture.** Put the cursor anywhere in a `tikzpicture` environment, or in an inline `\tikz` picture, and choose [[Edit → Edit Picture]], or **Edit Picture** in the command palette ([[Help → Command Palette…]]).
- **Right-click in the editor.** Right-click anywhere in a picture (a `tikzpicture`, an inline `\tikz`, or plain TeX’s `\tikzpicture … \endtikzpicture`), its `\end` line included, and **Edit Picture** is first in the menu. It puts the cursor where you clicked and does what [[Edit → Edit Picture]] does. A label or a citation key you clicked in the picture keeps its own item after it (**Rename Label**…), and a misspelt word still gets the spelling menu. It is not offered in a picture inside a macro’s definition, which does not open ([Pictures that do not open](#tikz-editable-no)). In a `tikzcd` diagram it opens the diagram ([Commutative diagrams](#tikz-cd)).
- **Right-click in the preview.** Right-click a picture on a page, anywhere on its drawing, and choose **Edit Picture**: the editor shows the picture’s file with the cursor at the picture’s start, and its window opens. On a beamer slide the menu offers the frame’s pictures; when it has several, each is named by its line, *Edit Picture at Line 12*, up to eight of them. A right click on a page outside pictures shows no menu.
- **One window for each picture.** Choose Edit Picture again in a picture whose window is open, and that window comes forward. Several pictures can be open at once, each in its own window. While a picture has a window, its text is tinted in the main editor.
- **The gutter mark.** While a picture’s window is open, a thin bar beside each of the picture’s lines in the main editor’s gutter marks it: blue, or amber while the window has changes not yet applied. Click the bar to bring the picture’s window forward; point at it to be told so. It follows the picture as you edit around it, turns blue again on Apply, and goes when the window closes.
- **A new picture.** [[Insert → Figures and Tables → Picture…]] opens a window on an empty picture for the place at the cursor ([Drawing a new picture](#tikz-tutorial-new)). It works only with the cursor in the document’s body and not already in a picture.
- **Closing.** Close the window as any other (⌘W). If it has changes not yet applied, it asks whether to apply them first: **Apply**, **Discard** or **Cancel**. A picture window closes with its project’s window. Its size and place are remembered while TeXforge runs.

When the cursor is not in a picture, or the picture cannot be edited, a notice in the main window says why ([Troubleshooting](#tikz-troubleshooting)).

![fig:states open in its window, with a change there not yet applied: an amber bar beside each of the picture’s lines in the main editor, and the picture’s text tinted.](tikz-gutter)

## The title bar {#tikz-title-bar}

- **The title** names the picture by its label, or by its line when it has none, and its file: *Picture: fig:states in main.tex*. A new picture is *New picture in main.tex*.
- **in the paper**, a label beside the title, is a reminder that the canvas is typeset in the paper itself, at the picture’s place, with the paper’s preamble, macros, fonts and line width.
- **not applied**, another, is there while the window has changes the paper does not have.
- **Save as Figure File…** moves the picture into `figures/<name>.tex` ([A figure file of its own](#tikz-tutorial-file)).
- **Revert** drops the changes not yet applied: the source pane gets the paper’s text back, as one change that ⌘Z takes back.
- **Apply** (⌘S) puts the window’s text into the paper in place of the picture. In the main window it is one change, which one Undo takes back. ⌘Return applies and closes the window. Apply changes the paper in the main editor, not on disk: save it there as usual.

A notice under the title bar says when something needs your attention: the paper’s picture changed while you had changes of your own ([When the paper changes too](#tikz-paper-changes)), the picture is gone from the paper, or the paper does not reach the picture. For a new picture, a bar there offers to put it **in a figure**, with a caption and a label.

## The window’s menu {#tikz-menu}

A picture window has a menu of its own. On a Mac it takes the place of the main window’s menus in the menu bar while the picture window is in front; on Windows and Linux it is the window’s own menu bar. Its items act on the picture: the main window’s items are back as soon as the main window is in front. An item that does not suit the selection is turned off.

| Menu | Items |
| --- | --- |
| File | **Apply** (⌘S), **Apply and Close** (⌘Return), **Revert**, **Save as Figure File…**, **Close** (⌘W) |
| Edit | **Undo** (⌘Z), **Redo** (⇧⌘Z), **Cut**, **Copy**, **Paste**, **Delete**, **Select All** (⌘A), **Duplicate** (⌘D) |
| Object | **Group** (⌘G), **Ungroup** (⇧⌘G), **Order**, **Align**, **Layers**, **Clip**, **Make Style from Selection…**, **Make Repeat**, **Unroll** |
| View | **Zoom In** (⌘=), **Zoom Out** (⌘−), **Fit the Picture** (⌘0), **Actual Size**, **Grid**, **Snap to Grid**, **Snap to Points**, **Smart Guides**, **Hints**, **Fold the Inspector**, **Enter Full Screen** |
| Window | The windows that are open |
| Help | **TikZ Pictures Help**, which opens this chapter |

- **Object’s submenus** are the Arrange tab’s buttons ([Arrange](#tikz-arrange)). **Order:** Forward (⌘]), Backward (⌘[), To Front (⇧⌘]), To Back (⇧⌘[). **Align:** Left Edges, Centres Across, Right Edges, Top Edges, Centres Down, Bottom Edges, Distribute Across, Distribute Down. **Layers:** Send to Back Layer, Bring to Front Layer. **Clip:** To a Rectangle, To an Ellipse, Remove Clip.
- **Make Style from Selection…** names the selected items’ keys as a style ([Making a style](#tikz-make-style)); **Make Repeat** and **Unroll** are the Inspector’s buttons for a path and a loop ([Loops](#tikz-loops)).
- **View’s ticks** are the canvas bar’s boxes (Grid, Snap to Grid, and Snap to Points, which is **to points**), and three of the menu’s own: **Smart Guides**, ticked at first, which lets a drag line up with the other items ([Smart guides](#tikz-guides)); **Hints**, which shows or hides the canvas bar’s hint; and **Fold the Inspector**, which is the ▾ button beside the side panel’s tabs. **Actual Size** shows the picture at 100%.
- **Delete** takes away the selected items, or the text selected in the source pane or a field. It has no key in the menu, since ⌫ is the key for the text you type: on the canvas ⌫ deletes the selected items as before. **Select All** selects the text of the field or the source pane you are typing in, and otherwise every item of the picture.
- **In a commutative diagram** the menu is the same, but **Delete** removes what is selected in the diagram, **View ▸ Grid** shows or hides the diagram’s grid, and the **Object** menu’s items are off ([Commutative diagrams](#tikz-cd-window)).
- **Keys work wherever you are in the window,** in the source pane and the fields too: ⌘S applies while you type. The exceptions are in the source pane: there ⌘] and ⌘[ indent and outdent the lines, and ⌘D, ⌘G, ⇧⌘G, ⇧⌘] and ⇧⌘[ do nothing, so that they do not change the picture behind your typing. Chosen from the menu, the item acts on the selected items wherever you are ([Picture window keys](#tikz-keys)).

## The canvas {#tikz-canvas}

The canvas shows the picture exactly as TeX typesets it in the paper, cut out of its page, with a margin round it so that a handle or a shape at the picture’s edge can be reached. It is TeX’s own drawing, not a copy of the editor’s: a macro, a style or a library of the paper draws here as it does in the PDF.

- **Over the drawing**, the editor draws the outlines of the selected items, their handles, and while you drag, where they are going ([Selecting, dragging and handles](#tikz-handles)). A shown item’s outline is the box TeX says it drew.
- **Zoom** with the buttons at the right of the canvas bar: −, +, and **Fit**, which fits the picture in the canvas (at most 400%). ⌘+, ⌘− and ⌘0 do the same. On an empty picture’s surface the zoom reads 200% and the buttons are off, until the picture draws something.
- **While TeX works**, the canvas keeps the last picture it typeset. When the text has an error, that picture stays, marked out of date, until the error is fixed ([Errors](#tikz-errors)).
- **An empty picture** has a surface of its own, a grid with the origin marked, until it draws something.

## The canvas bar {#tikz-canvas-bar}

- **The hint** says what the current tool does, and changes with the tool. It is never cut short: it sits at the left of the controls when it fits there on two lines, and otherwise on a line of its own above them, as at the window’s usual width. It always takes two lines, so the canvas does not move when you change tools.
- **The slide control**, for a picture in a beamer frame: ‹, *Slide 1 of 3*, › ([Pictures on beamer slides](#tikz-beamer-slide)).
- **Snap to grid** and the menu beside it: the grid a dragged point snaps to, and the step of an arrow key. Its steps are a whole unit of the picture, a half, a quarter (the usual one) and a tenth, named by their length: 10 mm, 5 mm, 2.5 mm and 1 mm for a picture in centimetres.
- **to points**: a dragged point snaps to other points and nodes’ anchors near it.
- **Grid** draws the grid over the canvas.

Hold ⌥ while you drag to snap to nothing, and ⇧ to keep a point level or upright.

## The source pane {#tikz-source}

Under the canvas, the source pane holds the window’s copy of the picture’s text, with LaTeX’s colours. Type in it and the canvas follows, usually within a fraction of a second; there is no need to save or to typeset.

- **It is the working copy.** Every drag, tool and Inspector change is an edit of this text, and you can see it happen. What Apply puts into the paper is exactly this text.
- **Selection goes both ways.** Selecting an item on the canvas or in the list selects its text here; putting the cursor in an item’s text selects the item.
- **Undo** in the window (⌘Z, ⇧⌘Z to redo) works on this text, whether the change was typed, dragged or chosen. A whole drag is one change.
- An error is marked at its line, as in the main editor.

## The structure list {#tikz-structure}

The list at the top of the side panel names each item of the picture, in the order of the text, with an icon and words that say what it is: *Node settle (Settle)*, with *at (4,0)* beside it; *Edge search → settle*; *Rectangle (-1.5,-1.3) to (5.5,1.5)*; *Curve (0,0) → (3,0)*; *Closed path, 5 points*; *Loop \foreach \x*; *Matrix m*; *Plot of 3 points*. Scopes and layers hold their items, indented under them. Above it, the counts: *5 items, 5 editable*.

- Click a row to select its item; ⇧-click to add a row to the selection or take it away.
- An item marked **shown** is drawn exactly but not edited by hand; point at its row, or select it, to see why ([What can be edited](#tikz-editable)).

## The Inspector and Arrange {#tikz-side-panel}

Under the structure list, two tabs:

- **Inspector**: the selected item’s style and the fields of what it is (a curve’s angles, a loop’s list, a matrix’s rows), or, with nothing selected, the style the tools draw with ([The Inspector](#tikz-inspector)).
- **Arrange**: align, distribute, order, group, layers, clipping, duplicate and delete ([Arrange](#tikz-arrange)).

The ▾ button beside the tabs folds the panel away, giving its room to the canvas and the source pane; ▸ shows it again. Drag the line above the tabs to give the Inspector more of the side panel, or the structure list more ([The window](#tikz-window)).

## The status line {#tikz-status}

The line along the bottom says what the window is doing: *Starting: the paper is typeset up to the picture…* while it opens, *Typesetting…*, then *Typeset in 48 ms*. After a change it says what was done (*Drawn: \draw (0,0) rectangle (2,1);*, or why something could not be done), and *Changes not yet applied to the paper* while there are some. An error is given with its line: *Line 4: Undefined control sequence*.

## Errors {#tikz-errors}

![\nod typed for \node: its line marked in the source pane, and the two edges that need the node it no longer makes; TeX’s message in the status line; the last picture that typeset kept on the canvas, framed as out of date.](tikz-error)

An error in the picture is marked at its line in the source pane, and the status line gives TeX’s message. The canvas keeps the last picture that typeset, marked out of date, so a half-typed line does not empty it. Fix the error and the picture is typeset again. Meanwhile the structure list reads the text as it is, so a broken line may show as items of other kinds, and nothing is editable until the picture typesets again. In a beamer frame, too, the error is marked at its own line ([Errors on a slide](#tikz-beamer-errors)).
