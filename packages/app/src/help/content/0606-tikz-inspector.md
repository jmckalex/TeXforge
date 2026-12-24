# The Inspector

The Inspector, under the structure list, shows what the selected item is and changes it. Each change is written into the item’s own text, usually as one key in its options, and is one change in the source pane, which ⌘Z takes back.

![The node Search selected: the Inspector with its style fields, from Stroke to Shading, its Styles section with the picture’s state ticked, and its Transform section.](tikz-inspector)

## What it shows {#tikz-inspector-shows}

- **Nothing selected: New shapes.** The style the tools draw with. Set it before you draw, and each new item gets it ([How a new item is written](#tikz-new-items)). While the edge tool is chosen it has the edge’s **Route** and **Label**; while the polygon or star tool is chosen, the number of **Sides** or **Points**. When the whole picture is one block, a note there says why ([What can be edited](#tikz-editable)).
- **One item selected.** Its name, as in the structure list, and what it is: *Editable*; *Shown only*; for a shown item that can still be changed, *A repeat* (a `\foreach`, with its Repeat fields), *A matrix* (with its Matrix fields) or *Shown; moves as a block*; *A scope*, *Draws nothing* or *Not typeset yet*. A note at the end of the Inspector says what can be done with it. Then its style, its named styles ([Named styles](#tikz-styles)), and the sections that apply to it: Shading, Decoration, Transform, Curve, Segments, Labels, Plot, Matrix, Repeat. Under them, *Fixed:* lines say which of its points cannot be dragged and why, and for a shown item, why it is shown.
- **Several selected.** *3 items selected — the style goes to each*: a change in a field is made in every one of them that is editable.

## Style {#tikz-style-fields}

A node has every field below; a path has all but Shape, Sides, Inner sep, Min. size, Text width and Align; a coordinate has none.

| Field | Choices | Written, for example |
| --- | --- | --- |
| Stroke | A colour from the colour chooser: the default (black), the document’s own colours, 18 of xcolor’s, any colour typed (an xcolor name, a colour the document defines, or a mix such as `blue!30` or `red!50!black`), or a colour of your own ([Colours](#tikz-colours)) | `\draw[thick, red] …`; on a `draw=` key, its value: `draw=red` |
| Width | ultra thin, very thin, thin, semithick, thick, very thick, ultra thick | `very thick` |
| Dash | solid, dashed, dotted, dash dot, and their dense and loose kinds, dash dot dot | `dashed` |
| Tips | none, `->`, `<-`, `<->`; from the arrows.meta library `-Stealth`, `Stealth-`, `Stealth-Stealth`, `-Latex`, `Latex-Latex`, `-To`, `-Circle`, `\|-\|` | `-Stealth` |
| Fill | as Stroke, or none | `fill=blue!30` |
| Pattern | none; horizontal, vertical, north east and north west lines, grid, crosshatch, dots, crosshatch dots, five- and six-pointed stars, bricks, checkerboard | `pattern=north east lines` |
| Pattern colour | as Stroke | `pattern color=blue` |
| Opacity | a slider from 0 to 1, by 0.05 | `opacity=0.5`; at 1 the key is taken away |
| Corners | none, rounded, or rounded by 1, 2, 4 or 8 pt | `rounded corners=2pt` |
| Shape (nodes) | rectangle, circle; ellipse, diamond, regular polygon, star, trapezium, isosceles triangle (shapes.geometric); rounded rectangle (shapes.misc) | `\node[draw, diamond] (a) …` |
| Sides (nodes) | 3 to 30, for a regular polygon or a star | `regular polygon sides=6`, `star points=7` |
| Inner sep (nodes) | a length: `3pt`, `2mm`, `1em` | `inner sep=4pt` |
| Min. size (nodes) | a length | `minimum size=1cm` |
| Text width (nodes) | a length, such as `3cm`, or a part of the line’s width, `0.4\linewidth`; empty for none | `text width=3cm` |
| Align (nodes) | none, left, center, right, justify | `align=center` |

- **A value is replaced where it is.** A key the item already has gets its new value in place; a new key goes at the end of the first option list, and an item with none gets one right after its command: `\node (a) …` becomes `\node[red] (a) …`. Choosing the default takes the key away. Width: choosing the default for `\draw[thick] …` gives `\draw …`.
- **Libraries.** A tip from arrows.meta, a shape from shapes.geometric or shapes.misc, and a pattern need their library. The canvas shows them at once, and Apply adds `\usetikzlibrary{…}` to the preamble when the paper does not load it ([Libraries and the preamble](#tikz-libraries)).
- **A node’s colour** is its text’s colour too, as in TikZ, and a node without `draw` has no border for it to colour.
- **A colour of the document’s own**, one its preamble or the picture defines, is offered first ([Colours](#tikz-colours)). As a fill it is written `fill=ink`; as a stroke, as TikZ allows, a bare word: `\draw[ink] …`. Either way the field shows it afterwards, and a colour chosen later replaces it.

### Text over several lines {#tikz-node-lines}

A node’s text is one line unless the node has a **Text width** or an **Align**:

- **Text width** is the width TeX breaks the text’s lines at, as in a paragraph, and at each `\\`. The lines are ragged right unless Align says otherwise. The node’s box is wider than its text width by twice the inner sep and the line width.
- **Align** lines the lines up: left, center, right or justify. Without a text width, the text breaks only at `\\`, and the node is as wide as its widest line.
- **With neither**, TikZ breaks no line: the words either side of a `\\` run together on one line, with no error.
- **A value from elsewhere.** When the node has no text width or align of its own but one is in force on it, from a named style, `every node`, a scope or the picture’s options, the empty field shows it in grey: *3cm, from style note*. A value you set is the node’s own, and wins.
- **Taking the text width away.** Emptying Text width on a node whose text has `\\` and no align puts `align=left` in its place, so that its lines stay apart, as they were.

A selected node’s side handles set its text width by dragging ([A node’s width](#tikz-width-handles)). ⇧Return in a node’s text puts in a line break ([Lines, edges and nodes](#tikz-edges)).

### Fields that cannot be changed

A field is shown but turned off, with the reason when you point at it, when changing it there would not do what it says:

- *Set again later in the statement, which TeX uses: change it in the source*: as in `\draw[red] (0,0) -- (1,0) [blue];`.
- *\fill fills with the colour*: the fill of a `\fill` or `\filldraw` is its colour.
- Sides, *for a regular polygon or a star*.
- A shading *of its own (radial, or named)*: one the Shading control does not make.

## Colours {#tikz-colours}

Each colour (Stroke, Fill, Pattern colour, a shading’s colours, those of a style being changed, and a plot’s or a commutative diagram’s) is chosen the same way. Its row shows a well: the colour, and its name as the source writes it (`blue!30`, `ink`), or what having none means (*none*, *default*). Click the well and the colour chooser opens under it, with, in this order:

![Search selected and its Fill well clicked: the colour chooser under it, with none, the document’s colour ink under This document, xcolor’s 18 swatches, a field for a name or a mix, and Other Colour….](tikz-colours)

- **The default** (or *none*): takes the key away (for Stroke, TikZ’s black; for a fill, none).
- **This document**: the document’s own colours, as round swatches: those its preamble defines first (`\definecolor`, `\colorlet`), then those the picture defines. Point at one for its name. A colour TikZ cannot draw with, such as one defined in the hsb model, is struck through and turned off, and the reason says how to convert it.
- **xcolor’s 18 colours**, as square swatches.
- **A name or a mix**, typed in the field, then Return. The list under the field suggests the document’s own colours first, then the names of the sets its xcolor options load (`dvipsnames`, `svgnames`, `x11names`), then xcolor’s own names. A colour TikZ cannot draw with is not suggested.
- **Other Colour…** (where the window can define a colour): the system’s colour panel. The colour you pick becomes one of the document’s colours, under the first free name (`colour1`, `colour2`, …, said in the status bar), and goes on the field. The new colour is one change and its use another, so ⌘Z takes back the use first. The canvas shows it at once; Apply defines it in the preamble ([Styles and colours in the preamble](#tikz-preamble-work)). To give it another name, rename it in the source.

A swatch chosen closes the chooser; so does Escape, or a click elsewhere. The arrow keys move between swatches, and Return or Space chooses one.

## Named styles {#tikz-styles}

![Search selected: its style fields, each colour a well, and the Styles section under them, with the picture’s state and the preamble’s warm ticked, an Edit button for each, and Make Style from Selection….](tikz-styles)

A named style is a set of keys under a name, defined with `name/.style={…}` in the picture’s options, a scope’s, or a `\tikzset` in the preamble. The **Styles** section, under the style fields, lists every style the selected items can use, one row each:

- **The box** puts the style on every selected item, or takes it off. It is ticked when all of them have it, half ticked when some do, and clear when none do; one click is one change. The name goes first in the item’s options, before its own keys, which win over the style’s: `\node[warm, state] (search) …`.
- **The swatch** shows the style’s colours: its stroke as the border, its fill inside; dashed when it has neither.
- **The name**, with `=…` when it takes an argument, or `(=…)` with its default. A style with arguments and no default asks for them in a field for each when you tick it: Return, or **Apply**, puts it on; Esc, or **Cancel**, leaves it.
- **Where it is defined**: *picture*, *a scope*, or *preamble*; and **Edit** ([Changing a style](#tikz-edit-style)).
- A style that cannot go on the selected items is greyed and turned off; point at it for the reason. When nothing selected takes options, every box is off, with that reason.
- **The keys it covers.** When a style you have just put on sets something the item already sets itself, such as its width, a line says so: *“warm” sets what the item’s own key thick sets too.* **Drop It** (or **Drop Them**) takes the item’s own keys out, so that the style decides; **Keep** leaves them, and they win.
- **Styles TikZ applies by itself**, such as `every node/.style`, come last, under *Applied by TikZ by itself:*, without a box: they can only be changed.
- **With nothing selected**, under New shapes, the section lists every style the picture can use, without boxes, to change them.

### Making a style {#tikz-make-style}

**Make Style from Selection…**, under the list or in the window’s **Object** menu, opens a panel at the top of the Inspector that names the selected items’ keys as a style:

- **Name**: a name is offered, `box` for a node, `arrow` for a path with tips, otherwise `line`, with a number when it is taken (`box2`). It is checked as you type: plain words (a letter first, then letters, digits, spaces, `-`, `_` or `.`), not one of TikZ’s own keys, not a style the picture can already use, and not one of the document’s colours. A problem is said in red, and Make Style is off until it is gone.
- **The keys**: each of the selected items’ style keys, ticked when every selected item has it. Tick the ones the style is to have.
- **In the picture**, the default, defines it in the picture’s options: only this picture can use it. **In the preamble** defines it with `\tikzset` in the paper’s preamble, on Apply: every picture of the paper can use it. In the preamble is off when the window did not read the paper’s preamble.
- **Make Style** (or Return) defines the style and puts its name in place of those keys on each selected item that has them all, as one change. The status line counts the items it left as they were.

### Changing a style {#tikz-edit-style}

**Edit**, in a style’s row, opens its fields under it: Stroke, Width, Dash, Tips, Fill, Pattern, Pattern colour, Opacity, Corners, Shape, Inner sep, Min. size and Shading. Each change is made where the style is defined, and every item that uses the style changes with it. **Done** closes them.

- **A style defined in the picture or a scope** changes in the source pane, as any edit does.
- **A style defined in the preamble** changes in the window’s copy of the preamble: the canvas shows it at once, and Apply makes the change in the main file’s preamble ([Styles and colours in the preamble](#tikz-preamble-work)).
- A style defined in both changes in both, as one change. A style defined by code (`/.code`), with `/.add style`, or only added to (`/.append style`) has its Edit button off, with the reason.

## Styles and colours in the preamble {#tikz-preamble-work}

A style made or changed in the preamble, and a colour of your own, wait in the window until Apply. Meanwhile the canvas shows them, typeset as though the preamble had them already, and the title bar reads **not applied**.

- **Undo** takes them back as it does any change in the window. **Revert** drops them with the picture’s changes.
- **At most 32 changes to styles and 16 new colours** wait at once; past that, the window asks you to Apply first.
- **On Apply** the preamble is changed with the picture, in one change of the main window when the picture is in the main file (otherwise the main file’s change is a second one). A new style goes into the preamble’s last `\tikzset`, or else on a line of its own after the paper’s TikZ lines; a new colour, `\definecolor{colour1}{HTML}{3366CC}`, goes after the paper’s own colour definitions, or else after the line that loads xcolor or TikZ. A notice names what was added: *main.tex’s preamble: \usetikzlibrary{…}, the style box, the colour sea.*
- **Not applied** when the main window has no main file: *Not applied: the styles and colours go in the main file’s preamble, and the main window has no main file now. Show the paper there, then Apply.* Nor when the preamble has changed under the window’s feet: a style no longer as the window read it, a name now taken, or a colour now with another value. The notice says which; open the picture again to read the preamble afresh.
- The window’s copy of the preamble is the one it read when it opened, with its own Applies since.

## Shading {#tikz-shading}

| Choice | Written |
| --- | --- |
| top to bottom | `top color=white, bottom color=blue!30` |
| left to right | `left color=…, right color=…` |
| ball | `ball color=red` |

Each end has its colour chooser; top to bottom and left to right can have a colour in the middle too (`middle color=`), and an **angle** turns the shading (`shading angle=`). A fill the item has stays beside the shading in the source unless you tick **in place of the fill**. Choosing *none* takes away the shading’s keys, and nothing else.

## Decoration {#tikz-decoration}

For a path: draw it as a **snake**, **zigzag**, **coil**, **random steps**, **bumps** or **brace**.

- **Amplitude**: how far it swings from the path, a length such as `4pt` (TikZ’s own is 2.5pt).
- **Segment**: the length of one wave or step (TikZ’s own is 10pt).
- **mirrored**: to the other side of the path; a brace opens the other way.

A snake is written `\draw[decorate, decoration=snake] (0,0) -- (3,0);`; with more settings, `decoration={brace, amplitude=4pt, mirror}`. Each decoration needs a library, which the Inspector names and Apply adds: decorations.pathmorphing for the first five, decorations.pathreplacing for the brace. A decoration the panel does not offer, such as `markings`, is shown but fixed.

## Transform {#tikz-transform}

For an editable item or a scope: **Rotate**, in degrees anticlockwise (by 15° with the arrows), and **Scale**. A node turns about the point it is placed at, anything else about its centre. The values are the item’s own, as its options write them; a new value turns or scales it by the difference, as the knob and the corners do ([Turning and scaling](#tikz-transform-handles)). Scale is turned off for an item scaled across and down apart (`xscale` and `yscale`): change that in the source.

## Curve {#tikz-curve}

For a `to` path, such as `\draw (a) to[out=40, in=140] (b);`:

- **Out** and **In**: the directions it leaves its start and arrives from, by 5°. When the angles are relative (`relative`), they are measured from the line between its ends.
- **Bend**: positive bends left, negative right; 0 is straight: `bend left=30`. For a path written with `out` and `in`, the field shows *out/in*; a bend typed there takes their place.
- **Looseness**: how far the curve keeps its directions; 1 is TikZ’s own.

The same are handles on the canvas ([Curves between nodes](#tikz-curve-handles)).

## Segments {#tikz-segments}

![The edge from Search to Settle selected after Curve: on the canvas, its two control points as handles; in the Inspector, its Segments section with its one segment, a curve, with Straighten and Split, and Add Segment turned off.](tikz-segments)

For a path, the **Segments** section lists its segments in order. Each row has the segment’s ends as the structure list writes them (`search → settle`, `(0,0) → (2,1)`) and its kind: *straight*, *curve*, *corner (-|)*, *to-path, bend left 30°*, *edge*. Each button is one change in the source pane, which ⌘Z takes back.

- **Curve** makes a straight segment a curve with two control points, in the picture’s coordinates: `\draw (0,0) -- (4,0);` becomes `\draw (0,0) .. controls (1.25,0.75) and (2.75,0.75) .. (4,0);`. The control points are a third and two thirds of the way along, out to the left, on the grid when it snaps. Drag them to shape the curve ([Handles](#tikz-handle-kinds)). A to-path with a bend, or with out and in, becomes the same curve written with its control points; a corner (`-|`, `|-`) is curved round its turn.
- **Straighten** makes a curve, a corner or a bent to-path straight, with `--`.
- **Split** puts a point in the middle: `(a) -- (b)` becomes `(a) -- (2,0.5) -- (b)`. A curve, or a bent to-path, becomes two curves that together are the curve it was; a corner is split at its turn. A node on the segment goes with the half it is on, with its `pos` changed so that it stays where it was: `node[auto, pos=1]`.
- **Remove Point**, between two segments, joins them into one. Two lines become one line; a curve split in two becomes the curve it was, its node back in place.
- **Add Segment**, last, draws the path on by one straight segment, as long as its last one and in the direction it was going: `\draw (0,0) -- (2,0);` becomes `\draw (0,0) -- (2,0) -- (4,0);`. Drag the new end.

A button that cannot apply is turned off; point at it for the reason. Curve, Split, Remove Point and Add Segment work from the picture as TeX drew it, so they wait for the canvas to show the text. Among the reasons:

- *An edge operation draws a path of its own: it takes no controls or points*: `\draw (a) edge (b);`.
- A point through a node stays, and so does one computed by TeX, such as `($(a)!0.5!(b)$)`. A point written relative to the one before, `++(1,0)`, stays too: the points after it count from it.
- A path that ends at a node or with `cycle` takes no Add Segment. Draw on from a node with the edge tool.
- A to-path with options other than its angles, bend and looseness, such as `to[dashed]`, is changed in the source pane.
- A node placed at a `pos` TeX computes, such as `pos=\p`, keeps the segment as it is.

A path drawn by a `\foreach` is shown only and has no Segments section.

## Labels {#tikz-labels}

For a path with segments, such as an edge between two nodes: the labels on its segments. A label is a node written on the path.

- **On a segment**: written between the segment’s `--`, `to`, `edge` or `..` and its end, as in `\draw (a) -- node[auto] {$f$} (b);`. TikZ puts it midway along the segment unless it says otherwise.
- **After a segment’s end**: as in `\draw (a) -- (b) node[pos=0.3] {$f$};`. TikZ puts it at that point, unless it has a place along the segment that leads there. After a `to` path or an `edge`, TikZ does not put it on the segment, so it is not listed.

![The edge from Settle to Search selected: its Labels section, with the segment settle → search, Add Label, and the label drift marked, with its text, place, side, Sloped, text colour, fill and Delete.](tikz-edge-labels)

Each segment is listed as the structure list writes it, *a → b*, with **Add Label**. A path of more than four segments, such as a polygon, lists only the segments with labels, and one **Add Label** at the end takes the segment from a list. Under each segment come its labels, each with:

- **Text**, as TeX reads it: `$f$` for mathematics. Return, or leaving the field, puts it in. Text that would break TeX is refused, and the status line says why: braces that do not pair, a `%` (write `\%` for a percent sign), or a backslash at the end.
- **Place**: at start, very near start, near start, midway, near end, very near end or at end; or, in the field beside it, a number from 0 (the start) to 1 (the end), written `pos=0.3`. The place the label had is replaced. Midway is TikZ’s own for a label on a segment, so it is not written. A label after a segment’s end can also go back *at its point*.
- **Side**: *auto (left)*, on the left of the way the segment goes; *auto, swapped*, on the right; above, below, left or right; or *on the line*. Swapped is written `auto, swap`, or with `'` where the label already had it. A distance, as in `above=2pt`, stays when the side changes among above, below, left and right. Where the picture or the path already sets `auto`, only what it does not give is written: `swap` alone, or `auto=false` for on the line. A side the list does not have, such as `above left`, is shown as written.
- **Sloped**: the text turned along the segment, `sloped`.
- **Text colour** and **Fill**, from the colour chooser ([Colours](#tikz-colours)): `text=red`, `fill=white`. A fill hides the line behind a label on the line.
- **Delete** takes the label out of the path. A label whose name another part of the picture uses is not taken out; the status line says so.

Auto and sloped act only on a label placed along its segment. For a label at its point they are turned off: choose a place first.

**Add Label** writes `node[auto] {label}` before the segment’s end, after the labels already there: midway, on the left. Its text field then has the focus with *label* selected, so you can type the text at once and press Return.

Each change is one change in the source pane, which ⌘Z takes back. On the canvas, a click on a label selects its path and marks the label in the section; a double-click changes its text in place, with the same check. Dragging a label along its segment is not offered: set its place here.

## Plot, Matrix and Repeat {#tikz-inspector-more}

A plot, a matrix and a `\foreach` loop have sections of their own ([Loops, matrices and plots](#tikz-loops)). For a path, **Make Repeat** makes copies of it along x with a `\foreach`.

## Notes under the fields {#tikz-inspector-notes}

- *Fixed: Follows the node a: move the node.*, and the other reasons a handle is hollow ([Handles](#tikz-handle-kinds)).
- For a shown item, why it is shown, such as *a sine or cosine curve (sin, cos): TeX computes its shape, so it has no handles* ([What can be edited](#tikz-editable)).
- For several items that cannot move together: one of them has a point that follows a node or is computed, or is shown only.
