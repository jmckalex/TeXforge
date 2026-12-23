# How your code is kept

The picture’s text is the editor’s only model of the picture. Every drag, tool and field is an edit of that text, as small as it can be, and what you did not change is left exactly as you wrote it.

## Before and after {#tikz-code-diff}

A made-up picture, with comments, a style of the paper’s own, a node placed by another, a loop and some lining up by hand:

```latex
\begin{tikzpicture}[>=Stealth, node distance=18mm]
  % players
  \node[player]               (row)  at (0,0)   {Row};
  \node[player, right=of row] (col)             {Column};

  % the payoff of each pair of moves
  \foreach \i/\v in {1/{(2,1)}, 2/{(0,0)}}
    \node[payoff] at (\i*1.2, -1.5) {$\v$};
  \draw[->] (row) -- (col);   % who moves first
\end{tikzpicture}
```

Three changes in the window: *Row* dragged half a unit up, **Dash** set to *dashed* for the arrow, and an edge drawn back from *Column* to *Row*, with the route *bend left*. Apply puts this in the paper; the lines marked `-` and `+` are the only ones that differ:

```diff
 \begin{tikzpicture}[>=Stealth, node distance=18mm]
   % players
-  \node[player]               (row)  at (0,0)   {Row};
+  \node[player]               (row)  at (0,0.5)   {Row};
   \node[player, right=of row] (col)             {Column};
 
   % the payoff of each pair of moves
   \foreach \i/\v in {1/{(2,1)}, 2/{(0,0)}}
     \node[payoff] at (\i*1.2, -1.5) {$\v$};
-  \draw[->] (row) -- (col);   % who moves first
+  \draw[->, dashed] (row) -- (col);   % who moves first
+  \draw (col) to[bend left] (row);
 \end{tikzpicture}
```

- The drag changed one number, `0` to `0.5`; the spaces after it, the name and the text are as they were.
- *Column* moved with *Row*, since it is placed `right=of row`: its text did not need to change.
- The arrow got one key at the end of its options. Its comment stayed at the end of its line.
- The new edge is written as you would write it, on a line of its own at the picture’s indentation, referring to the nodes by name.
- The comments, the blank line, the loop, the `player` and `payoff` styles and the picture’s options were not touched.

## What is never changed {#tikz-code-never}

- **Comments and blank lines**, wherever they are. (A comment on a line of its own above an item does not move with it when Order moves the item.)
- **Indentation and lining up**, except that Group and Ungroup move the grouped lines one step in or out.
- **The order of the items**, except by Order, Group and the layers, which move an item’s text whole.
- **How options are written**: `draw=red` or `red`, `thick` or `line width=0.8pt`, a style of your own. A value is replaced where it is; a new key goes at the end of the first option list.
- **Units and numbers you did not move.** A number with a unit keeps its unit (`5mm` stays in millimetres); a number whose value does not change keeps its text, so `0.50` stays `0.50`.
- **Macros, loops and calculations.** A point written with a macro, a loop’s variable or `calc` has no numbers to change: its handle is fixed, and its text is kept. A loop is changed only by its own fields ([Loops](#tikz-repeat)).
- **What you cannot see.** An item the editor does not read is never rewritten, reformatted or dropped: it is a span of the text that no edit touches.
- **Everything outside the picture**, but for the libraries and layer lines Apply adds to the preamble ([Libraries and the preamble](#tikz-libraries)).

## How new text is written {#tikz-code-new}

- **Numbers** in the picture’s coordinates, with as few decimals as keep the point within 0.3 pt of where you put it: `(0,0.5)`, not `(0.0012,0.4987)`. A picture in a unit gets that unit.
- **Options** spelt as TikZ’s manual spells them (`fill=blue!30`, `rounded corners=2pt`), separated as the picture separates its own.
- **Statements** on lines of their own, at the indentation of the items around them.
- **Names** made from the node’s text: `(start)`, `(start1)` when `start` is taken.

## Apply, Revert and Undo {#tikz-apply}

- **Apply** (⌘S) replaces the picture in the paper with the window’s text, as one change in the main window: one [[Edit → Undo]] there brings the old picture back, and the window follows. ⌘Return applies and closes the window. The status line says *Applied: one Undo in the main window takes it back*.
- **Revert** puts the paper’s text back in the source pane, as one change: ⌘Z in the window brings yours back.
- **Undo in the window** (⌘Z, ⇧⌘Z) goes back and forth through the window’s own changes, a whole drag at a time, whatever the focus is in the window.
- **Saving** is the main window’s: Apply changes the paper in its editor, not on disk.

## When the paper changes too {#tikz-paper-changes}

The main window can be used while a picture window is open, and the window keeps up with it.

![The notice when the paper’s picture changed where the window has changes too: Keep Mine and Take the Paper’s.](tikz-conflict)

- **A change outside the picture** makes no difference to the window.
- **A change inside the picture, while the window has no changes**, is taken by the window at once.
- **A change elsewhere in the picture than the window’s own changes** is taken too, and both are kept: *The picture changed in the main window, away from your changes here: both are kept. Apply puts them into the paper.*
- **A change where the window has changes too** is not taken by itself: *The picture changed in the main window where you have changes here too.* **Keep Mine** keeps the window’s text, and Apply will put it in place of the paper’s. **Take the Paper’s** puts the paper’s text in the source pane; ⌘Z there brings yours back. Apply waits until you choose.
- **The picture deleted** from the paper, or its `\begin` or `\end` taken away: *The picture is no longer in the paper*. Apply is off. Your text stays in the source pane, to copy; **Close Without Applying** closes the window.
- **The picture’s file closed** in the main window: Apply asks you to open it again first.
