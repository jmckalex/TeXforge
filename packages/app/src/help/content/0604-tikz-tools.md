# Drawing tools

The tools are down the left side of the picture window. Click one, or press its key while the canvas has the keyboard (not while you type in the source pane or a field). The canvas bar’s hint says what the chosen tool does. Esc goes back to Select.

## The tools {#tikz-tool-table}

| Tool | Key | What you do | What is written |
| --- | --- | --- | --- |
| Select | V | Click an item, ⇧-click for more; drag an item or its handles | The numbers of the points moved ([Selecting, dragging and handles](#tikz-handles)) |
| Line or arrow | \ | Drag from one point to another. ⇧: level, upright or at 45° | `\draw (0,0) -- (2,1);`, with the tips chosen: `\draw[->] (0,0) -- (2,1);` |
| Rectangle | M | Drag from one corner to the other. ⇧: a square | `\draw (0,0) rectangle (2,1);` |
| Ellipse or circle | L | Drag from the centre outwards. ⇧: a circle | `\draw (1,1) ellipse [x radius=1, y radius=0.5];` or `\draw (1,1) circle [radius=1];` |
| Polygon | G | Drag from the centre to a corner. The first corner is at the top; ⇧ puts it at the pointer, by steps of 15° | A closed path through its corners: `\draw (0,1) -- (-0.95,0.31) -- … -- cycle;` |
| Star | S | Drag from the centre to a point. ⇧ as for the polygon | A closed path through its points and the corners between them |
| Pen | P | Click for a corner, drag for a smooth point; click the first point to close the path, Return to end it open, Esc to drop it | `--` to a corner, `.. controls (…) and (…) ..` to and from a smooth point, `-- cycle` when closed |
| Node | T | Click where it goes, type its text; Return puts it in, Esc drops it | `\node[draw] at (3,0) {Start};` |
| Edge | C | Drag from one node to another | `\draw (start) -- (goal);` |

![The pen tool in the middle of a path, below the picture: a corner, a smooth point with its two control handles, and a third point; the path is not yet ended.](tikz-pen)

## How a new item is written {#tikz-new-items}

Each new item is written as you would write it yourself:

- **In the picture’s own coordinates.** Numbers are bare when the picture uses bare numbers, and in its unit when it uses one (`(2cm,1cm)`). A picture with `x=2cm` or `scale=0.5` in its options gets numbers in its own scale. Each number has as few decimals as keep the point within 0.3 pt of where you put it, after snapping to the grid.
- **With the style of New shapes.** With nothing selected, the Inspector shows **New shapes**, the style the tools draw with: stroke and fill colours, line width, dash, tips, pattern, opacity, corners, and for a node its shape. The style goes into the new item’s options, and nothing else: a plain line is `\draw (0,0) -- (2,1);`.
- **On a line of its own,** at the indentation of the picture’s items: after the selected item, or at the end of the picture when nothing is selected. In an inline `\tikz`, it goes inside its braces, on its line ([Inline pictures](#tikz-inline)).
- **Selected**, so that you can style it or drag it at once. The tool stays chosen for the next one. The status line says what was written: *Drawn: \draw (0,0) rectangle (2,1);*.

Each new item is one change in the source pane: ⌘Z takes it back.

## Lines, edges and nodes {#tikz-edges}

- **Ends on nodes.** A line that starts or ends on a node refers to the node, as in `(a)`, or `(a.north)` near one of its anchors, so that it follows the node when the node moves. Ends snap to nodes and their anchors as they snap to points.
- **Names.** A node without a name is given one from its text when a line or an edge needs it, in the same change: *Start* becomes `(start)`, `$\alpha$` becomes `(alpha)`, a name already taken becomes `(start1)`, and a node with no text `(n1)`.
- **An edge** goes from a node to a node: start the drag on one. Its **Route** in New shapes says how it goes: straight (`--`), across then down (`-|`), down then across (`|-`), or curved, `to[bend left]` or `to[bend right]`.
- **An edge’s label.** While the edge tool is chosen, New shapes has a **Label** field: the next edge carries that text at its middle, beside the line, as `node[auto] {…}`. Straight: `\draw (start) -- node[auto] {yes} (goal);`. With the route *bend left* and the label `$f$`: `\draw[->] (a) to[bend left] node[auto] {$f$} (b);`. The field keeps its text for the edges after, until you change it. To change a label afterwards, or to add one to an edge drawn without, select the edge: the Inspector’s **Labels** section has them ([Labels](#tikz-labels)).
- **Curves and more points.** Select a line or an edge: the Inspector’s **Segments** section makes a straight segment a curve with two control points to drag, splits a segment in two at a new point, joins two at a point, and draws the path on by one segment ([Segments](#tikz-segments)).
- **A node’s text** may be anything TeX can typeset in a node, mathematics included: `$x_1$`. Double-click a node with the Select tool to change its text in place; Return puts it in, Esc leaves it as it was.
- **A line break.** In a node’s text field, the Node tool’s included, ⇧Return puts in `\\`. The field keeps one line of the source’s text: `One\\two`. TikZ breaks a node’s lines at `\\` only when the node has an align or a text width; with neither, the words run together. So when the node has neither, the same change puts `align=center` in its options: `\node[draw, align=center] (b) at (0,-2) {One\\two};`, which one ⌘Z takes back whole ([Text over several lines](#tikz-node-lines)).

## Polygons and stars {#tikz-polygons}

While the polygon tool is chosen, the Inspector has a **Polygon** section with its number of **Sides** (3 to 24); while the star tool is chosen, a **Star** section with its number of **Points** (2 to 24). Both start at 5. The shape is written as a closed path through its corners, each of which is a point you can drag later. For a node in the shape of a polygon or a star, which keeps its text in the middle, choose *regular polygon* or *star* in a node’s **Shape** instead ([The Inspector](#tikz-inspector)).

## The pen {#tikz-pen}

- **Click** for a corner: the path goes to it with a straight line, `--`.
- **Press and drag** for a smooth point: the drag pulls out its two control handles, mirrored, and the path goes to it and leaves it with curves, `.. controls (…) and (…) ..`.
- **Close** the path by clicking its first point again (within 6 pixels): it ends with `-- cycle`, and a fill of New shapes fills it.
- **End it open** with Return. Esc drops the path you were drawing.

A corner, a smooth point and a corner are written

```latex
\draw (0,0) .. controls (0,0) and (1.5,1) .. (2,0) .. controls (2.5,-1) and (3,1) .. (3,1);
```

and each control point is a handle you can drag later ([Handles](#tikz-handle-kinds)).
