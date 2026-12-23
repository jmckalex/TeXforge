# Picture window keys

The picture window’s keys, as TeXforge ships them on a Mac. On Windows and Linux, Ctrl takes the place of ⌘, and Ctrl+Y redoes as well as Ctrl+⇧Z.

## In the main window {#tikz-keys-main}

- [[Edit → Edit Picture]] opens the picture the cursor is in, or brings its window forward; so does **Edit Picture** in the right-click menu, in the editor and in the preview. Its key can be changed on the [[Help → Keyboard Shortcuts]] page, as any command’s ([Changing a key](#changing-a-key)).
- [[Insert → Figures and Tables → Picture…]] opens a window on a new picture for the place at the cursor.

## Anywhere in the picture window {#tikz-keys-window}

| Key | What it does |
| --- | --- |
| ⌘S | Apply |
| ⌘Return | Apply and close the window |
| ⌘W | Close the window; with changes not applied, it asks first |
| ⌘Z | Undo the window’s last change, typed, dragged or chosen |
| ⇧⌘Z | Redo |
| ⌘= or ⌘+ | Zoom in |
| ⌘− | Zoom out |
| ⌘0 | Fit the picture in the canvas |
| ⌘D | Duplicate |
| ⌘G | Group |
| ⇧⌘G | Ungroup |
| ⌘] | Forward; in the source pane, indent the lines |
| ⌘[ | Backward; in the source pane, outdent the lines |
| ⇧⌘] | To Front |
| ⇧⌘[ | To Back |

While the source pane has the keyboard, ⌘D, ⌘G, ⇧⌘G, ⇧⌘] and ⇧⌘[ do nothing, so that they do not change the picture behind your typing.

The window’s menu shows these keys beside its items ([The window’s menu](#tikz-menu)); chosen from the menu, an item acts on the selected items wherever the keyboard is. The menu’s other key is ⌘A, **Select All**: the text of the field or the source pane you are typing in, else every item of the picture. **Delete** has no key in the menu: on the canvas it is ⌫.

## Tools {#tikz-keys-tools}

While the canvas, the structure list or a button has the keyboard (not while you type in the source pane or a field):

| Key | Tool |
| --- | --- |
| V | Select |
| \ | Line or arrow |
| M | Rectangle |
| L | Ellipse or circle |
| G | Polygon |
| S | Star |
| P | Pen |
| T | Node |
| C | Edge |

## On the canvas {#tikz-keys-canvas}

| Key | What it does |
| --- | --- |
| ←, →, ↑, ↓ | Nudge the selected items by one step of the grid |
| ⇧ and an arrow | Nudge them by a whole unit of the picture |
| ⌫ or Delete | Delete the selected items |
| Esc | Cancel a drag; drop the shape or the pen path being drawn; else go back to Select |
| Return | End the pen’s path, open |
| ⇧-click | Add an item to the selection, or take it away |
| Double-click | Edit a node’s text, or a matrix cell’s, in place; on a selected node’s side bar, take its text width away |

In a node’s or a cell’s text field, Return puts the text in and Esc leaves it as it was. In a node’s, ⇧Return puts in a line break, `\\` ([Lines, edges and nodes](#tikz-edges)).

## In a commutative diagram {#tikz-keys-diagram}

A tikz-cd diagram has keys of its own while the canvas has the keyboard ([Commutative diagrams](#tikz-cd)):

| Key | What it does |
| --- | --- |
| V, A, T | The Select, Arrow and Text tools, when no cell is selected |
| ←, →, ↑, ↓ | Go from place to place in the grid |
| ⌥ and an arrow | An arrow from the selected cell to the nearest cell that way |
| Return | Type over the selected cell’s text, or the selected arrow’s first label (a new one when it has none) |
| Any other character but a space | Start the selected cell’s text with it |
| Tab, ⇧Tab | Set the text, and go on to the next place, or back |
| L | A new label on the selected arrow |
| ' | Flip the selected arrow’s first label |
| ⌫ or Delete | Remove the selected cell’s text, arrow, row or column |
| Esc | Cancel a drag; go back to Select; else select nothing |

## While dragging {#tikz-keys-drag}

| Hold | Effect |
| --- | --- |
| ⇧ | A point keeps one of its numbers: it moves only across, or only up and down. A line is level, upright or at 45°; a rectangle a square; an ellipse a circle. A turn goes by 15°; a scale is the same across and down. A polygon’s or a star’s first corner goes where you drag, by 15° |
| ⌥ | No snapping: not to the grid, the points or the guides |
| Esc | Cancel the drag: everything goes back where it was |
