# Picture tutorial

Three short lessons: changing a figure that is already in the paper, drawing a new one, and moving a picture into a file of its own. Each takes a few minutes. To follow along, put this figure in a paper of your own, after `\usepackage{tikz}` in its preamble:

```latex
\begin{figure}[h]
\centering
\begin{tikzpicture}[state/.style={draw, rounded corners,
    minimum width=2cm, minimum height=8mm}]
  % the two states
  \node[state] (search) at (0,0) {Search};
  \node[state] (settle) at (4,0) {Settle};
  % the moves between them
  \draw[->, thick] (search) to[out=40, in=140] (settle);
  \draw[->] (settle) to[bend left] (search);
  \draw[dashed] (-1.5,-1.3) rectangle (5.5,1.5);
\end{tikzpicture}
\caption{Two states of a convention.}\label{fig:states}
\end{figure}
```

## Changing a figure {#tikz-tutorial-edit}

**1. Open it.** Put the cursor anywhere between `\begin{tikzpicture}` and `\end{tikzpicture}` and choose [[Edit → Edit Picture]], or right-click in the picture, in the editor or on the page in the preview, and choose **Edit Picture**. The picture opens in a window of its own, typeset as the paper typesets it. Its title names the figure’s label and its file, *Picture: fig:states in main.tex*. While the window is open, the picture’s text is tinted in the main editor, with a bar beside its lines in the gutter.

![The picture window just opened on the figure: the tools on the left, the two states and the moves between them on the canvas, the five items in the structure list, and the picture’s text in the source pane below.](tikz-step-open)

The structure list on the right names each item of the picture: the two nodes, the two edges and the rectangle. Each is *Editable*: TeXforge read it whole, and TeX drew what it read.

**2. Move a node.** Click *Settle* on the canvas, or its row in the structure list. Its text is selected in the source pane, and a square handle marks the point it is placed at. Drag the handle one unit to the right. While you drag, the node’s outline follows the pointer and snaps to the grid; when you let go, TeX typesets the picture again. The source pane now says `at (5,0)`, and nothing else in the text has changed: the two edges go from node to node, so they follow it.

![Settle dragged one unit to the right and still selected, with its square handle; the edges have followed it, and the source pane says at (5,0).](tikz-step-drag)

**3. Change its colour.** With *Settle* still selected, the Inspector on the right shows its style. Click the well in the **Fill** row (it says *none*), then the light yellow swatch in the colour chooser that opens under it. One key goes into the node’s options, after those it had:

```latex
\node[state, fill=yellow!40] (settle) at (5,0) {Settle};
```

![The Inspector with Settle’s style: the Fill row’s well shows yellow!40, the node is filled on the canvas, and fill=yellow!40 is in its options in the source pane.](tikz-step-colour)

**4. Apply.** The title bar says *not applied*: so far the changes are only in the window. Click **Apply**, or press ⌘S. The paper’s picture is replaced by the window’s text, and the preview shows the new figure.

![The main window after Apply: the picture’s new text in the editor, with a blue bar beside it while its window is open, and the figure in the preview with Settle moved and filled.](tikz-step-applied)

**5. Undo.** In the main window, one [[Edit → Undo]] takes the whole change back, the drag and the colour together, and the picture window follows: its source pane has the old text again. Before you apply, ⌘Z in the picture window takes back one change at a time: the drag, then the colour.

## Drawing a new picture {#tikz-tutorial-new}

**1. Make room for it.** Put the cursor at the end of a paragraph, where the figure should go, and choose [[Insert → Figures and Tables → Picture…]]. A window opens on an empty picture: a grid, with the picture’s origin marked. If the paper does not load TikZ yet, `\usepackage{tikz}` is added to its preamble, and a notice says so. Nothing else is in the paper until you apply.

![A new picture: the empty canvas with its grid and origin, and the bar above it that offers to put the picture in a figure with a caption and a label.](tikz-new-empty)

**2. Two nodes.** Press T for the node tool, or click it on the left. Click at the origin, type `Start` and press Return. Click three units to the right, type `Goal`, and press Return. Each node is a line of the source pane, such as `\node[draw] at (0,0) {Start};`.

**3. An arrow between them.** Click an empty part of the canvas so that nothing is selected: the Inspector is now **New shapes**, the style the tools draw with. Choose `-Stealth` in its **Tips** menu. Press C for the edge tool and drag from *Start* to *Goal*. The edge refers to the nodes by name, and since they had none, each is given one from its text, in the same change:

```latex
\node[draw] (start) at (0,0) {Start};
\node[draw] (goal) at (3,0) {Goal};
\draw[-Stealth] (start) -- (goal);
```

![Two nodes and an edge with a Stealth tip drawn between them; the edge is selected, and the source pane shows the nodes named start and goal.](tikz-new-drawn)

**4. A shading.** Press V for Select and click *Goal*. In the Inspector’s **Shading** menu choose *top to bottom*: the node is shaded from white at the top to light blue at the bottom, written as `top color=white, bottom color=blue!30`.

**5. Into a figure.** In the bar above the canvas, tick **in a figure**, type the caption `A first diagram.` and the label `first`.

![Goal shaded from white to light blue, and the bar above the canvas with “in a figure” ticked, the caption and the label typed.](tikz-new-shading)

**6. Apply.** Click **Apply**. The picture goes into the paper at the cursor, on lines of its own, in a `figure` environment with its caption and its label:

```latex
\begin{figure}[htbp]
  \centering
  \begin{tikzpicture}
    \node[draw] (start) at (0,0) {Start};
    \node[draw, top color=white, bottom color=blue!30] (goal) at (3,0) {Goal};
    \draw[-Stealth] (start) -- (goal);
  \end{tikzpicture}
  \caption{A first diagram.}
  \label{fig:first}
\end{figure}
```

The `-Stealth` tip comes from TikZ’s arrows.meta library, so Apply also adds `\usetikzlibrary{arrows.meta}` to the preamble, in the same change: one Undo takes back both.

![The main window’s editor after Apply: the figure environment with the picture, its caption and its label at the cursor.](tikz-new-applied)

The window stays open on the picture, now the paper’s own, for more changes.

## A figure file of its own {#tikz-tutorial-file}

A large picture is easier to keep in a file of its own. Open *fig:states* again (step 1 of the first lesson) and click **Save as Figure File…** in the title bar. The window asks for a name, offering `states`, the figure’s label without `fig:`.

![The question Save as Figure File asks: the name states offered, with Save and Cancel.](tikz-figure-file)

Click **Save**. The picture is written to `figures/states.tex` in the project, and the paper has `\input{figures/states}` in its place, inside the same `figure` with its caption. The window closes, since the picture is no longer in the paper’s text.

To go on editing it, open `figures/states.tex` from the file list, put the cursor in the picture and choose [[Edit → Edit Picture]] again. It is still typeset in the paper, where the `\input` reads it.

- The file is written at once. The `\input` is a change in the main window, to save as usual; one Undo there puts the picture back in the paper, and leaves the file where it is.
- An existing file is never overwritten: choose another name.
