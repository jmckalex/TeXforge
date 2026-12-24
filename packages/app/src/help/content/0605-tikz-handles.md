# Selecting, dragging and handles

With the Select tool (V), the items of the picture are moved by dragging them, or by dragging their handles: one handle for each number of the text you can change. Each drag changes those numbers in the source pane, and nothing else.

## Selecting {#tikz-selecting}

- **Click** an item on the canvas, by its line, its fill or its node; or click its row in the structure list; or put the cursor in its text in the source pane. The same item is selected in all three: its row is marked, its outline drawn over the canvas, and its text selected.
- **⇧-click** adds an item to the selection, or takes it away. With several items selected, the Inspector’s changes go to each, and dragging one moves them all.
- **Click an empty part** of the canvas to select nothing: the Inspector then shows New shapes.
- **Inside a scope**, a click selects the item under the pointer. When the scope itself is selected, dragging one of its items moves the whole scope.
- **A loop’s copies** select the loop, since the loop is what the text has.

## Dragging {#tikz-dragging}

- **Drag an item** by its line or its node to move it whole: every number of its points changes by the same amount. A drag begins once the pointer has moved 3 pixels, so a click does not move anything by accident.
- **Drag a handle** to move one point. The numbers in the source change to match.
- **Right away and then exactly.** While you drag, the moved handle and the item’s outline are drawn where they are going, at once; TeX typesets the picture as fast as it can behind them, and when you let go the canvas shows TeX’s drawing.
- **One drag is one change.** ⌘Z in the window takes back the whole drag. Esc during a drag cancels it.
- **Numbers are kept short.** Each number has as few decimals as keep the point within 0.3 pt of where you let go. A number with a unit, such as `(5mm,0)`, keeps its unit, and a number that does not change keeps its text.

## Handles {#tikz-handle-kinds}

A single selected item that is editable shows its handles, once the canvas shows the text as it is:

| Handle | What it is | Dragging it |
| --- | --- | --- |
| Square | A point of a path, or where a node is (its `at`) | Changes that point’s numbers |
| Circle, with a dashed line to its curve’s end | A control point of a curve (`.. controls … ..`) | Changes the control point |
| Diamond | A node placed by another, as by `right=of a` | Changes the distance: `right=15mm of a`. The status line says how far, *b: 15 mm from a* |
| Triangle at each end of a curved edge | The direction a `to` path leaves and arrives (`out`, `in`) | Changes `out=` or `in=`, by steps of 5° |
| Rounded square at the middle of a `to` path that is bent or straight | The path’s bend | Writes `bend left=` or `bend right=` |
| Circle above the outline, on a stem | The rotation knob | Turns the item ([Turning and scaling](#tikz-transform-handles)) |
| Squares at the outline’s corners | Scale handles | Scales the item |
| A bar on each side of a node | Its text width | Writes `text width=` ([A node’s width](#tikz-width-handles)) |

On a beamer slide, an item that is not on the slide shown has no handles: go to one of its slides ([Items on other slides](#tikz-beamer-items)).

**Hollow, dashed handles cannot be dragged.** Point at one, or read the Inspector’s *Fixed:* lines, to see why:

- *Follows the node a: move the node*: an end written `(a)` or `(a.east)` moves when the node does.
- *Computed by TeX (a calc expression)*: a point such as `($(a)!0.5!(b)$)` has no numbers to change.
- *A relative control: it moves with the point it counts from*.
- *One number has a unit and the other not: edit it in the source*.
- *TeX put it elsewhere than its numbers say: edit it in the source*: something else, such as a macro or a style, moved it.

## Snapping {#tikz-snapping}

A dragged point snaps, in this order:

1. **To a smart guide**, when one is within 6 pixels ([Smart guides](#tikz-guides)), except where the grid snaps the point onto one of its lines and the pointer is on that line, or the guide would put the point within a pixel of it: there the grid wins, so that the grid’s number is written, `5` rather than `5.01`.
2. **To another point or a node’s anchor**, within 6 pixels, when **to points** is ticked in the canvas bar.
3. **To the grid**, when **Snap to grid** is ticked: steps of the picture’s unit, set in the canvas bar (2.5 mm in a picture in centimetres, unless you choose another). A number written with a unit snaps to round steps in that unit; a polar angle snaps by 5°.

Hold **⇧** to keep one of the point’s numbers as it was, so that it moves only across or only up and down. Hold **⌥** to snap to nothing.

## Smart guides {#tikz-guides}

While you drag an item, a point or a block, or draw a shape, dashed pink lines show when it lines up with another item: its centre, its edges or one of its points level with another’s, or spaced equally between two others in a row or a column. What you drag never lines up with where it was: the guides come from the other items, and, for a point, from its own item’s other points. Within 6 pixels, a guide wins over the grid, and the status line says what it lined up with: *Lined up with a point and an edge (the guides go before the grid)*.

![Settle in the middle of a drag, its top level with the bottom of Search: a pink guide along both, and the status line saying what it lined up with.](tikz-guides)

Guides are part of snapping: ⌥ turns them off with the rest. To drag without them for a while, untick **Smart Guides** in the window’s **View** menu ([The window’s menu](#tikz-menu)).

## Nudging {#tikz-nudging}

The arrow keys move the selected items by one step of the grid; with ⇧, by a whole unit of the picture. Steps pressed while TeX catches up are written as one change. In the source pane, a field or the structure list, the arrow keys do what they always do there.

## Turning and scaling {#tikz-transform-handles}

![The dashed rectangle selected: its rotation knob on a stem above it, and a scale handle at each corner.](tikz-transform)

A selected item that is editable, or a scope, has a rotation knob above its outline and a scale handle at each corner.

- **Drag the knob** to turn the item about its centre. With ⇧, by steps of 15°.
- **Drag a corner** to scale it from its centre. With ⇧, by the same amount across and down.
- **What is written.** A node or a matrix gets `rotate=` or `scale=` in its options: `\node[draw, rotate=90] (s) at (0,0) {S};`. A path or a scope gets a turn about its own centre, `rotate around={30:(1,0.5)}`, put first in its options so that the turn applies to everything after it; a scale gets `scale around={1.5:(1,0.5)}`, or `shift` with `xscale` and `yscale` when it is scaled across and down apart.
- The Inspector’s **Rotate** and **Scale** fields do the same by numbers ([The Inspector](#tikz-inspector)).

A layer is not turned (turn the items on it), a coordinate has no size to turn or scale, and a shown item has no knob or corners: only an editable item, or a scope, turns and scales by its handles.

## A node’s width {#tikz-width-handles}

![The note selected: its text wrapped at 2 cm and centred, a bar on each side of its box, and the Inspector’s Text width and Align.](tikz-node-width)

A selected node has a bar on each side of its box. Drag one to set the node’s **text width**: TeX wraps its text to it, as with the Inspector’s Text width ([Text over several lines](#tikz-node-lines)).

- **The side follows the pointer.** The text width written is the one that puts the box’s side there. The box is wider than the text by twice the inner sep and the line width, as TeX made the node, so an inner sep from a style or the picture counts too. While you drag, the box is drawn as it will be, with the width over it, and the status line says it: *note: text width 3.5cm*.
- **Steps.** With **Snap to grid** ticked, the width goes by the grid’s step (2.5 mm in a picture in centimetres, unless you choose another); ⌥ snaps to nothing. It is written in the picture’s unit, or in centimetres when its numbers have none: `text width=3.5cm`.
- **Which side moves.** A node placed by its centre grows both ways. A node placed by a side, such as `anchor=west` or `right=of a`, keeps that side where it is: its bar there is fixed, and the other one grows the box.
- **A node with Align and no text width** gets a text width from the first drag.
- **Double-click a bar** to take the node’s own text width away. When its text has `\\` and no align, the key becomes `align=left`, so that its lines stay apart.
- **One drag is one change**, and so is a double-click: ⌘Z takes it back.

Where a bar cannot work it is hollow and dashed, and says why:

- *It is turned or scaled*: a node with `rotate=`, or scaled with the picture by `transform shape`.
- *A star grows round its text in a way the side handles cannot follow*: any shape but a rectangle, a rounded rectangle, a circle, an ellipse and a diamond. Set its Text width in the Inspector.
- *Its minimum size (…) is not a length the handles can read*, as `minimum width=\linewidth`.
- *It is shown only*.

A circle and a diamond grow round the corners of the text’s box, so their width depends on the text’s height too. While you drag, the height the text has now is used; when the text then takes more or fewer lines, the box TeX makes is a little wider or narrower than the one drawn.

**A minimum width larger than the box.** The box of a node with `minimum width=4cm` (or `minimum size`) is never narrower than 4 cm. The drag stops at the narrowest text width the box still follows, and says so: *Its minimum width (4cm) keeps the box 4cm wide: the text width stops at 4cm. Narrower, its text would wrap inside a box that stays as wide*.

A node whose text width comes from a style or the picture gets one of its own from a drag; a double-click on it says it has none of its own to take away.

## Curves between nodes {#tikz-curve-handles}

![The edge written with out=40 and in=140 selected: a triangle where it leaves Search and one where it arrives at Settle, and the Inspector’s Curve section with its Out, In, Bend and Looseness.](tikz-curve)

A `to` path between two points, such as `\draw (search) to[out=40, in=140] (settle);` or `\draw (settle) to[bend left] (search);`, has handles of its own:

- **A triangle at each end**: drag it round to change the direction the curve leaves (`out=`) or arrives from (`in=`), by steps of 5°.
- **A rounded square at its middle**, when the path is bent or straight (`bend left`, `bend right=20`, or neither): drag it to one side to bend the curve, as `bend left=30` or `bend right=30`. A path written with `out` and `in` has no bend handle; the Inspector’s Bend field turns it into a bend.

The Inspector’s **Curve** section has the same as numbers, with **Looseness**: how far the curve keeps its directions (1 is TikZ’s own). Angles written as an expression or a macro, angles set both on the statement and on the `to`, and keys of the statement that curve all its `to` paths are shown but fixed, with the reason.

## Moving a shown item as a block {#tikz-blocks}

A shown item cannot be changed point by point, but it can be moved whole. Drag it, or nudge it with the arrow keys, and it is put in a scope that shifts it, leaving its own text untouched:

```latex
\begin{scope}[shift={(1,0)}]
  \foreach \i in {1,2,3} \fill (\i,-1) circle (2pt);
\end{scope}
```

The block snaps to the grid and the guides as an item does. Drag it again and the shift changes. A shown path, such as a sine curve, gets the shift first in its own options instead: `\draw[shift={(1,0)}] (0,0) sin (1,1);`. With several items selected, they move together when every one of them can move; otherwise the selected shown item moves as a block.

