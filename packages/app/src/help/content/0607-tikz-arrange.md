# Arrange

The **Arrange** tab beside the Inspector works on the selected items: it lines them up, puts them in another order, groups them, moves them between layers, clips them, copies them and deletes them. Each button is one change in the source pane, which ⌘Z takes back. A button is turned off when the selection does not suit it. The same commands are in the window’s **Object** menu, and Duplicate and Delete in its **Edit** menu ([The window’s menu](#tikz-menu)).

![Two nodes selected, and the Arrange tab: Align, Distribute, Order, Group, Layers, Clip and Items.](tikz-arrange)

## Align and distribute {#tikz-align}

- **Align** lines up two or more items: their left edges, centres across, right edges, top edges, centres down, or bottom edges. Edges line up with the outermost of them, centres with the middle of them all. Only the numbers of their points change.
- **Distribute** spaces three or more items with equal gaps between them, across or down. The two outermost stay where they are.
- **What is left out.** A node placed relative to another (`right=of a`) keeps its placement, and an item with a point that follows a node or is computed cannot be moved by its numbers: both are left out, and the rest are lined up.
- Both wait until the canvas shows the text as it is, since they measure what TeX drew.

## Order {#tikz-order}

TikZ draws items in the order of the text: a later item covers an earlier one. Order moves one selected item in the text:

| Button | Key | The item is drawn |
| --- | --- | --- |
| Forward | ⌘] | after the next item |
| Backward | ⌘[ | before the item before it |
| To Front | ⇧⌘] | last |
| To Back | ⇧⌘[ | first |

Order works among the items of the same scope, and moves the item’s text, whole, to its new place. Blank lines and comments between items stay where they are, so a comment above an item does not move with it.

## Group and ungroup {#tikz-group}

- **Group** (⌘G) puts the selected items in a `scope` environment, `\begin{scope}` … `\end{scope}`, where the last of them was, their lines one step further in. Their text and the comments between them are not changed. A group can be selected, moved, turned and scaled as one.
- **Ungroup** (⇧⌘G) takes a selected scope away and keeps its items. A scope with options cannot be ungrouped, since its options apply to its items: take them out of the source first. A layer is not a group.

## Layers {#tikz-layers}

Order moves an item among the others of its scope; a layer moves it in front of, or behind, everything else in the picture.

- **Send to Back** puts the item on the back-most layer of the paper, where it is in the source: `\begin{pgfonlayer}{background} … \end{pgfonlayer}`.
- **Bring to Front** puts it on the front-most layer: `\begin{pgfonlayer}{foreground} … \end{pgfonlayer}`.
- The note under the buttons says which layer the selected item is on, and the paper’s order of layers.
- **The preamble.** Layers must be declared in the preamble. When the paper has no background or foreground layer, Apply declares it: `\pgfdeclarelayer{background}` and `\pgfsetlayers{background,main}`, after the paper’s own layer lines, or after the line that loads TikZ. A paper that loads TikZ’s backgrounds library has its background layer already. The canvas shows the layer at once.

## Clip {#tikz-clip}

- **Rectangle** and **Ellipse** clip the selected items: only what lies inside a rectangle or an ellipse round them is drawn. They are put in a scope whose first statement is the clip, such as `\clip (1,0) ellipse [x radius=1, y radius=0.5];`. A selected scope gets the clip itself.
- **Select the clip** to change its shape by its handles: a rectangle’s four corners, or an ellipse’s two radii (with ⇧, it becomes a circle, `circle [radius=…]`). The new clip is selected when it is made.
- **Remove** takes away the selected clip, or the selected scope’s.
- A layer takes no clip (clip a scope), and items that are not next to one another in one scope cannot be clipped together.

## Duplicate and delete {#tikz-duplicate}

- **Duplicate** (⌘D) puts a copy after each selected item, moved by one step of the grid. The nodes of the copy are given new names (`a` becomes `a1`), so that edges to the original still go to the original.
- **Delete** (⌫) takes the selected items away, with their lines. A comment on a line of its own stays.

## Inline pictures {#tikz-arrange-inline}

For an inline `\tikz` picture, Arrange has **Make Display Picture**, which turns it into a `tikzpicture` environment in place ([Inline pictures](#tikz-inline)).

## Left out, and why {#tikz-arrange-left-out}

Each command here is a small edit of the selected items’ own text, of the kind you would make by hand: numbers changed, an item’s text moved whole, a scope or a layer put round it. What cannot be done that way is left out.

- **Flip, slant and “make the same size”** are not offered. Turn and scale with the handles or the Inspector’s Transform fields, or write `xscale=-1` or `xslant=0.5` in the source pane.
- **Boolean operations on paths** (union, difference, intersection) are not planned.
- **Selecting by dragging a box** round items is not offered: ⇧-click each one.
- **Rows of the structure list** cannot be dragged to put items in another order: use Forward, Backward, To Front and To Back.
- **Locking and hiding** are not offered: the text has nowhere to keep them. Comment an item out in the source pane to hide it.
