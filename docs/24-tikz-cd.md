# 24. Commutative diagrams in the picture editor: tikz-cd (design)

A `tikzcd` environment of a paper opened in the picture window
(`22-tikz-editor.md`) and edited as what it is: a grid of cells with arrows
between them. Cells are typed in place, arrows are drawn from cell to cell,
rows and columns are inserted and removed, and every change is a small
change to the author's source, shown as TeX typesets it.

Status: stages C1 to C6 are built (2026-12-23, §8's "as built"
sections): diagrams are read, checked against the run and reported by `tf
picture report`; Edit Picture opens one in the picture window's diagram
mode, where its cells, rows, columns, arrows, labels and styles are edited
on the canvas and in the Inspector, each edit of the grid held to the next
run; Insert → Commutative Diagram… makes one from a template. The models
of C3 to C5 are "Stage C3's model" to "Stage C5's model", the window's
halves "The window's halves of C3 to C5". `22-tikz-editor.md` §5 left tikz-cd
as a shown block; until C2 the editor refused one ("A tikzcd diagram is
drawn by its library and cannot be edited in a picture window",
`packages/editor/src/picture-link.ts`). A spike tested the claims this design rests
on with TeXforge's own pdfTeX and its built-in tree (pgf 3.1.11, tikz-cd
1.0): a reader for the source, three records more in the capture macros,
the check of one against the other, and the edits of §3 run back through
TeX. Its figures are in §1 to §6, each marked *measured*. The spike's
code was scratch and is not in the repository; the macro additions are in
Appendix A, the algorithms in §2.4 and §3.

The corpus has eight made-up papers for it,
`corpus/tikz-pictures/tikzcd-*.tex` (72 diagrams, §1.8), each with its
golden `.report` since stage C1.

The decisions for the owner are in §10.

## 0. Words

**Diagram.** One `tikzcd` environment.
**Place.** A row and a column of the grid, written *r*-*c* as tikz-cd
writes it (1-1 is the top left).
**Cell.** The text between two separators of a row. A cell with no text is
**empty**: TeX makes no node there and no arrow can end there.
**Arrow.** One `\arrow`, `\ar` or short command (`\rar`, `\dlar` …).
Its **home** is the cell it is written in; its **start** and **target**
are where it begins and ends (a place, or the name of a node).
**Letters.** A direction such as `dr` or `uul`: steps right, left, down, up
from the home.
**Relative, absolute.** An arrow is written relatively when its ends are
letters, absolutely when they are `from=`*r*-*c* and `to=`*r*-*c*. A
diagram is absolute when every arrow gives both.
**Graph.** The diagram as a list of arrows, each with the cells it joins
and its labels; what an edit of the grid must not change (§3.9).
Picture, item, working copy, link, capture, confirmed, shown and block are
`22-tikz-editor.md` §0's.

## 1. What users write

What follows is from tikz-cd's code and manual and from how its diagrams are
commonly written. Nothing here was measured on real papers: agents do not
read the owner's documents (§10, decision 9).

### 1.1 The grid

```latex
\begin{tikzcd}[column sep=large]
  A \arrow[r, "f"] \arrow[d, "g"'] & B \arrow[d, "h"] \\
  C \arrow[r, "k"']                & D
\end{tikzcd}
```

Rows end with `\\`, cells are separated by `&`. A cell is mathematics; its
arrows are written in it, usually after its text. The last row usually has
no `\\`; when it has one, pgf counts a row more (*measured*:
`tikzcd-layout.tex`, "A last row ended": 2 rows read, 3 in pgf's count, the
same nodes). Rows may be short. An empty cell (`& &`) makes no node; `{}`
makes an empty node that arrows can use, and so does a cell that holds only
an arrow (*measured*: a cell with only `\arrow[from=l, to=d]` got a node
9 pt wide and 7.7 pt high). A cell may begin with `|[options]|`, which are
its node's options (a colour, `alias=x`); anything before the `|` stops TeX
seeing it (*measured*: `\relax |[red]| A` typesets the bar and bracket as
text, with no error).

### 1.2 Arrows and their ends

| Form | Example | Ends |
| --- | --- | --- |
| letters | `\arrow[dr]`, `\arrow[rr, "f"]`, `\arrow[uul]` | from the home, by steps; letters in any order, repeated for longer steps |
| `to=` | `\arrow[to=2-3]`, `\arrow[to=dr]`, `\arrow[to=x]` | a place, letters, or a node's name |
| `from=` | `\arrow[from=1-1, to=2-2]`, `\arrow[from=uu]` | the start elsewhere than the home; without `to`, the target is the home |
| older syntax | `\arrow{r}{f}`, `\arrow[hook]{dr}[swap]{g}` | letters in a group, then each label in a group |
| short commands | `\rar`, `\lar`, `\dar`, `\uar`, `\drar`, `\dlar`, `\urar`, `\ular`, each with `[options]` and `{label}` | the direction is in the name |
| `\ar` | `\ar[r, "f"]` | as `\arrow` |

**Two manners.** Written by hand, a diagram is relative: each arrow in the
cell it starts from, with letters. Programs that draw diagrams and write
tikz-cd (quiver is the best known) write it absolutely: the cells alone in
the grid, then every arrow after the last row, one a line, as
`\arrow["f", from=1-1, to=1-2]`. Both are common, and a paper may hold
both. The cube idiom mixes them: an arrow that must be drawn over another
is written late, in its target's cell, as `\arrow[from=uu, crossing over]`.

TeX draws the arrows after the grid, in the order their commands are read
(§2.1). The order is visible in two cases: `crossing over` erases what was
drawn before it, and an arrow between two labels (§1.5) needs those labels
to exist.

### 1.3 Labels

`"f"` after the ends puts f on the arrow's left (seen along the arrow);
`"f"'` or `"f" swap` on its right. An arrow may have several. Options
follow the quote, one after a blank or several in braces: `"f" description`
(on the arrow, with the background behind it), `"f" near start`,
`"f"' {pos=0.3, red}`, `"\circ" marking`, `"f" {sloped}`. A label whose
text has a comma or a quote is braced: `"{(x,y)}"`. An empty label with a
name marks a point of the arrow: `""{name=U, below}`. `labels=…` and
`every label` style them all.

### 1.4 Arrow styles

| Group | Keys |
| --- | --- |
| head | none written (→), `two heads`, `harpoon`, `harpoon'`, `no head` |
| tail | none written, `hook`, `hook'`, `tail`, `maps to` |
| line | none written, `dashed`, `dotted`, `squiggly`, `Rightarrow` (double), `equal`, `dash`, `phantom` |
| whole arrows by name | `hookrightarrow`, `twoheadrightarrow`, `rightarrowtail`, `mapsto`, `dashrightarrow`, `rightsquigarrow`, `leftrightarrow`, `Leftrightarrow`, `rightharpoonup` … |
| place | `shift left`, `shift right` (0.56ex by default; a number is a multiple), `shift`, `xshift`, `yshift`, `start anchor`, `end anchor`, `shorten`, `shorten <`, `shorten >` |
| curve | `bend left`, `bend right` (30° by default), `in`, `out`, `looseness`, `loop left` …, `controls`, `to path` |
| over | `crossing over` (a thick line in the background colour first), `crossing over clearance` |
| TikZ's | a colour, `line width`, `draw=`, `preaction`, any key of a path |

### 1.5 2-cells

An arrow between arrows. tikz-cd has no form of its own for it: each of the
two arrows gets an empty named label, and a third arrow joins the names.

```latex
A \arrow[r, bend left=40, "f", ""{name=p, anchor=center, inner sep=0}]
  \arrow[r, bend right=40, "g"', ""{name=q, anchor=center, inner sep=0}]
& B \arrow[Rightarrow, from=p, to=q, shorten <=2pt, shorten >=2pt, "\alpha"]
```

The manual's examples write `""{name=U, below}`; programs write the form
above, whose labels have no size and sit on the arrows. Also seen: a
`Rightarrow` from a cell to a cell across a square, and a symbol as the
label of a `phantom` arrow.

### 1.6 Layout

`row sep` and `column sep` take a word (`tiny`, `small`, `scriptsize`,
`normal`, `large`, `huge`: rows 0.45, 0.9, 1.35, 1.8, 2.7, 3.6 em; columns
0.6, 1.2, 1.8, 2.4, 3.6, 4.8 em), a length, or `{3em, between origins}`;
`sep` sets both; `cramped` tightens a diagram for a line of text. One gap
is widened by `&[2em]` or `\\[1ex]`; pgf reads the bracket after `&` in the
first row only. The source itself is laid out in many ways: `&` aligned in
columns or not, one arrow a line, the whole diagram on one line, tabs,
comments at line ends.

### 1.7 Where a diagram sits

In `\[ … \]`, `$$ … $$`, `equation` (with a label), a `figure`, `center`,
or a line of text. In amsmath's `gather` and `align` and in any macro's
argument (`\fbox{…}`) the `&` cannot be used and the author writes
`ampersand replacement=\&`. Also: the plain form `\tikzcd … \endtikzcd`,
`math mode=false`, and diagrams made by macros of the author's.

### 1.8 The corpus

| Paper | Diagrams | Holds |
| --- | --- | --- |
| `tikzcd-basics.tex` | 11 | square, triangle, short exact sequence, pullback, a map of exact sequences, the eight neighbours, longer directions, in a line of text, a numbered equation, a long row |
| `tikzcd-labels.tex` | 8 | either side, several labels, `description` and `marking`, label options, braced labels, placed by a word, `labels=`, empty named labels |
| `tikzcd-arrows.tex` | 10 | tips and tails by key and by name, styles together, an adjunction with `shift`, parallel arrows, bends and loops, `crossing over`, phantoms, `shorten` and anchors |
| `tikzcd-twocells.tex` | 6 | 2-cells between named labels, shortened, to a cell, across a square, a phantom's label, three parallel arrows |
| `tikzcd-layout.tex` | 13 | separations by word and length, `&[…]` and `\\[…]`, empty cells and `{}`, an ended last row and a short row, `\|[…]\|` cells, a cube, one arrow a line, one-line and commented sources, options of the whole diagram |
| `tikzcd-absolute.tex` | 6 | every arrow after the last row, empty columns, ends by letters and by name, the two manners together, another drawing order |
| `tikzcd-forms.tex` | 9 | the older syntax, the short commands, `\ar`, `ampersand replacement`, inside `\fbox`, `math mode=false`, the plain form, a `figure`, `gather*` |
| `tikzcd-shown.tex` | 9 | arrows and cells made by macros, styles of the author's, `\tikzcdset`, TikZ at the end of the picture, a `to path`, `controls`, a diagram made by a macro |

All eight typeset with no error (354 to 579 ms each from boot).
`packages/tikz/test/corpus.test.ts` reads every paper of the folder, so
with these it fails until C1: *measured*, "holds 60 to 150 pictures" (182
found) and eight missing `.report` files.

## 2. Reading a diagram

### 2.1 What tikz-cd does

From `tikzlibrarycd.code.tex` (v1.0, 2021/05/04; the copies in TeX Live
2024, TeX Live 2025 and the built-in tree are the same file):

- `\tikzcd` opens a `tikzpicture` and a `\matrix[matrix of math nodes]`.
  Each cell with text is a node named `<matrix>-r-c`; an unnamed matrix is
  `tikz@f@<n>`.
- `\arrow` draws nothing. It adds to a global list a `\path[every arrow,
  <its options>] (start) to (target);`, with the row, the column and the
  line number it was read at (`\tikzcd@currentrow`, `…column`, `…lineno`).
  Letters, `to=` and `from=` are keys that set `\tikzcd@ar@start` and
  `\tikzcd@ar@target` when the path's options are read.
- `\endtikzcd` closes the matrix, then runs the list, then ends the
  picture. So the arrows are ordinary paths, drawn after all the cells, in
  the order the commands were read. Quoted labels become nodes on the
  `to`.

Nothing in this is outside what `22-tikz-editor.md`'s capture already
watches.

### 2.2 What the capture gives as it is

*Measured*, with `tfcapture.tex` unchanged and `\tfthis` before
`\begin{tikzcd}`: for a square in `\[ … \]`, 270 records and the
picture's page. Per cell an `S … E` with its node (`N`, shape
`asymmetrical rectangle`, the source line of the cell); the matrix's node;
then one `S … E` per arrow, in source order, each with its options'
tokens, an `O` at the `to` whose point is the start cell's centre and a
later one at the target's, each label as a node with its anchors on the
canvas, the path from border to border (`P`), and the strokes of the tip
and the line (`I`, `U`). The picture's `BBOX`, `BOX` and `PAGE` close it.

The macros change nothing in these papers: for 70 of the 71 diagrams that
are typeset, every page of the paper is byte for byte the page without the
macros, with the diagram's page added. The one is the diagram in `gather*`,
which amsmath typesets twice: two pages added. With stage 8b's macro file
(`\tfthis` once in a run) it is one.

The picture session needs no change either. *Measured*: `picture-open` with
the diagram's `from` and `to` opened and edited twelve diagrams with main's
session as it is (§6). `parsePicture` reads the text as one opaque item,
`markPicture` adds `\tfthis` and no marks.

Three things are missing:

1. **Which `\arrow` is which statement.** Every arrow's `S` carries the
   line of `\end{tikzcd}`. Order alone ties them when the reader sees every
   `\arrow`; a macro that makes one shifts all that follow.
2. **Where the cells are.** A cell's node is made in a box of its own, so
   its `N` record's anchors are local (centre at (0, 2.74), the math axis).
   pgf shifts the nodes to their places when the matrix ends.
3. **The grid itself**: the origin of each row and column, for the overlay
   and for places that are empty.

Marks (`\tfmark{k}`) cannot do the first. A mark at a cell's start hides
`|[…]|` (§1.1) and makes a node of an empty cell; a mark beside an
`\arrow` runs when the command is read, and the path it should mark runs
at the diagram's end.

### 2.3 Three records more

| Record | Written | Fields |
| --- | --- | --- |
| `A` | at an arrow's `to`, once its options are read: a statement at level 1 of the marked picture with `\tikzcd@currentrow` defined | `<row> <column> <line>\|<start node>\|<target node>\|<start anchor>\|<end anchor>` |
| `G` | at the end of a matrix that has nodes in cells (after pgf's own `\pgf@end@matrix`) | `<matrix>\|<rows> <columns> <x> <y>\|<x of each column's origin>\|<y of each row's origin>\|<1em> <1ex>` |
| `C` | after `G`, once per node made in a cell (pgf's own list) | `<node>\|{<row>}{<column>}\|<shape>\|;<anchor>=<x>,<y>…` on the canvas |

`A` is the fact from TeX of which cell an arrow was written in and which
two nodes it joins, whatever wrote it. `C` is pgf's own record of the cell
a node is in (`\pgf@matrix@node@location@<name>`), with the eleven anchors
`N` gives, now on the canvas. `G` gives the grid: `x` and `y` are the
matrix's own origin, the lists are relative to it; the em and ex are the
document's at the diagram, for the separations (§3.7).

The format stays 1, as stage 8b's `SLIDE` and `SLIDES` did not change it:
`readCapture` skips and counts a record it does not know, and the macro
file and its reader ship together. The eighteenth wrapper is
`\pgf@end@matrix`; `A` needs none (it rides on `\tikz@handle`'s). When
tikz-cd's or pgf's internal names are not there (another version), the
macro file says `UNSUPPORTED internal \…` as it does for TikZ's, and the
diagram is a block. Appendix A has the macros as the spike ran them.

*Measured* with them, over the corpus (71 diagrams typeset; one is inside
a definition):

| | |
| --- | --- |
| pages unchanged by the macros | 70 of 71 (the one: `gather*`, as above) |
| cells read are exactly the nodes TeX made | 70 of 71 diagrams, 306 cells (the one: cells made by a macro) |
| each `C` node's `base` is its row's and column's origin in `G` | all, to 0.02 pt |
| rows and columns read as pgf counts them | 69 of 71 (an ended last row; the macro's cells) |
| arrows read / run | 333 / 340 (7 made by macros) |
| arrows tied to a run arrow by cell and order | 332 |
| their two ends as read | 331 |
| their labels counted as read | 330 (2 get a label from a style of the author's) |
| plain arrows: the path's point at `to` is the start cell's centre, and its end the target's | 286 of 286, to 0.02 pt |

### 2.4 The reader and the check

**Finding.** `find.ts` returns a `tikzcd` environment, and the plain
`\tikzcd … \endtikzcd`, as a picture of kind `diagram` (today: `library`,
with `circuitikz`). One inside a definition is a block, as a `tikzpicture`
there is.

**The reader** (`packages/tikz/src/cd.ts`, new; pure, lossless: spans into
the text, nothing normalised):

- the environment's options as entries (key, value, span);
  `ampersand replacement` decides the separator;
- rows at `\\` and `\pgfmatrixendrow`, cells at `&`, the replacement and
  `\pgfmatrixnextcell`, outside braces and comments, each separator with
  the `[length]` that follows it. This is stage 8a's `splitCells` with one
  addition: an `\arrow`'s bracket and groups are skipped as a unit;
- a cell: its `|[…]|` prefix (with the names it gives), its text, its
  arrows, and the names of other commands in it (a macro that may make
  arrows or cells);
- an arrow: the command, the bracket's entries, among them the direction,
  `to=`, `from=` and each label (text, the `'`, the options after it), the
  older syntax's direction group and label groups; from these its start
  and target as places or names, by tikz-cd's own rule (a later key wins);
- **whole**: false for an arrow with `#1` in it or a form not read.

**The check**, per diagram, against the capture:

1. The cells read with content and the `C` nodes named `<matrix>-r-c` are
   the same places. If not, the diagram is a block: its grid is not what
   the source shows ("its cells are made by `\threeterms`").
2. Per cell, the arrows read and the `A` records of that row and column
   are equal in number; they are then tied in order. If not, that cell's
   arrows are shown ("an arrow here is made by `\iso`") and the rest of the
   diagram is unaffected.
3. Per tied arrow, `A`'s two nodes are the ends read. If not, the arrow is
   shown.
4. Per tied arrow, the nodes on its statement are as many as the labels
   read. If not, its labels are shown; its ends and styles stay editable.

A cell or an arrow that passes is **confirmed** and editable. The `A`
record's line is kept for the report; it is not needed for the tie and is
useless where a body is read as an argument (every arrow on one line).

### 2.5 What stays shown, and why

| In the source | What the editor does | Why |
| --- | --- | --- |
| a macro that makes an arrow (`\iso{r}`) | that cell's arrows are shown; others edit | check 2: the reader cannot tell which run arrow is whose |
| a macro that makes cells (with `\pgfmatrixnextcell`) | the diagram is a block | check 1: the places in the source are not TeX's |
| a cell whose text is a macro (`\cat{C}`) | editable; the text is the macro call | it is one cell of text |
| `\arrow` in a `\foreach` or a conditional | that cell's arrows are shown | check 2 |
| a style of the author's or `\tikzcdset` (`iso`, `mono`) | the arrow edits; the key is kept and listed under Other; if it adds a label, the labels are shown | check 4; an unknown key is text the editor does not interpret |
| `to path`, `controls`, `in`/`out`, `loop` | ends, labels and styles edit; no bend handle | the curve is not `bend`'s |
| `execute at end picture`, TikZ after the arrows | drawn, not selectable | not in the grid; a free drawing over a diagram is not offered (§10, 6) |
| a diagram in a definition, or made by a macro | a block | no source of its own at the place |
| `nodes in empty cells`, a `tikzpicture` in a cell | a block | check 1 |
| keys of packages on top of tikz-cd (quiver's `curve`, `between`) | as a style of the author's | unknown keys |
| the older syntax, short commands | edited in their own syntax (§3.3) | never rewritten unasked |

In a diagram with shown arrows, an edit of the grid is tried and then
checked against the run (§3.9); it is taken back when a shown arrow no
longer joins the cells it joined.

### 2.6 Stage 8a's `matrixCells`

Stage 8a (`agent/tikz-model8`, `matrix.ts`) reads a `\matrix` and places
its cells by laying the grid out again as pgf does, checked against the
matrix node's size. *Measured* on the corpus's diagrams, each body given
to it as the `\matrix` it is:

| | |
| --- | --- |
| placed, the separations solved for (`solved`) | 67 of 71, every centre equal to `C`'s (0.0000 pt) |
| not placed | 3: `between origins`, and extra space in em or ex after a separator (`&[1.5em]`, `\\[1ex]`) |
| not read | 1: cells made by a macro |

Never `exact`: tikz-cd's separations are in em. So the text half of
`matrix.ts` is reused (`splitCells`, `readCell`, `inCell` and its care for
aligned `&`, `setCellText`), and the geometry half is not needed here: `C`
and `G` say where everything is, with no model of pgf. `matrix.ts` itself
could later take `C` for ordinary matrices and place the three kinds it
cannot solve.

### 2.7 What changes in the code

| File | Change |
| --- | --- |
| `tikz/tex/tfcapture.tex` | `A`, `G`, `C` (Appendix A): about 40 lines, one wrapper more |
| `tikz/src/capture.ts` | the three records read: `arrow` on a statement, `cells` and `grids` on the capture |
| `tikz/src/find.ts` | kind `diagram`; the plain form |
| `tikz/src/cd.ts`, `cdmatch.ts` (new) | the reader, the check |
| `tikz/src/cdedit.ts` (new) | the edits of §3 |
| `tikz/src/report.ts`, `cli/src/picture.ts` | a diagram's line in `tf picture report`: places, cells, arrows confirmed and shown, with reasons |
| `editor/src/pane.ts` | `pictureAtCursor` returns a diagram instead of the refusal |
| `core/src/picture/` | nothing for reading; §5 for a paper that does not load tikz-cd |
| `app/src/picture/` | the mode (§4) |

## 3. Editing

A diagram is edited as a grid. Nothing has coordinates: a cell is at a
place, an arrow joins two cells. Every edit is a pure function
`(text, diagram, capture, intent) → Replacement[]` as
`22-tikz-editor.md` §2 has them, on the working copy, in the manner the
diagram is written in.

### 3.1 The map of places

An edit of the grid is a map σ from the places of the grid before to those
after:

| Edit | σ(r, c) |
| --- | --- |
| a column inserted before column k | (r, c+1) when c ≥ k, else (r, c) |
| a row inserted before row k | (r+1, c) when r ≥ k, else (r, c) |
| column k removed | (r, c−1) when c > k; (r, c) when c < k; none for c = k |
| the cells at P and Q exchanged (Q may be empty: a move) | P ↦ Q, Q ↦ P, the rest unchanged |

Every arrow keeps joining the same two cells: with start S, target T and
home W before, it has start σ(S), target σ(T) and a home W′ after. W′ is
σ(W) except where §3.4 says otherwise.

### 3.2 Rule R: an arrow's ends rewritten

Given an arrow, its new home W′, start S′ and target T′. For each end the
arrow writes:

1. A place `r-c` (in `to=` or `from=`) becomes the new place's numbers.
2. Letters (a direction entry, `to=` or `from=` with letters, the older
   syntax's group, a short command's name): let the step they make now be
   (downs − ups, rights − lefts), and the step needed be the end's new
   place minus W′. If the two are equal, the letters are left as they are:
   an author's `rd` does not become `dr`. If not, they become |Δrow| times
   `d` or `u` and |Δcolumn| times `r` or `l`, horizontal letters first
   when the old letters began with one, vertical first otherwise.
3. A name is left alone: it goes where its node goes.
4. A step of nothing. A target equal to the home is not written (tikz-cd's
   target is the home by default): the direction entry, or `to=` with
   letters, is removed with its comma. A `from=` with letters equal to the
   home is removed alike. The older syntax and the short commands cannot
   leave their direction out; a home that would need it is not used for
   them (§3.4, step 3).
5. An end the arrow did not write and now needs: `from=…` is added as the
   bracket's first entry and `to=…` as its last (a bracket is made when
   there is none), with letters in a relative diagram and `r-c` in an
   absolute one.
6. A short command whose step changes takes the other short command's name
   when there is one (`\rar` to `\drar`), else becomes `\arrow[…]{letters}`,
   which is the same syntax: its label groups stay as they are.

Everything else in the bracket is untouched.

### 3.3 Rows and columns

**Insert a column before column k.** Every arrow is rewritten by rule R
with W′ = σ(W). In each row that has a cell k, the separator and a blank
(`& `, or the replacement) go in where that cell's content begins. A row
that ends before column k is left alone. The extra `&[2em]` of the
separator before stays where it is, so it is now on the new column's left.

**Insert a row before row k.** Rule R likewise. A line with the diagram's
separators and `\\` goes in before row k's line, with that line's
indentation; in a diagram written on one line, `& … & \\ ` goes in before
the row's first cell. After the last row: the last row gets its `\\`, then
the new one.

No arrow changes its place in the source, so the drawing order is as it
was.

*Measured*: on the 69 diagrams whose cells and arrows' ends are all
confirmed, a column at a random place and a row at a random place: 69 of
69 and 69 of 69 typeset with no error, the reading confirmed again and the
graph the same (§3.9). The median edit of that run (these, and the
retargets of §3.5) replaces or inserts 7 characters.

A column after the last or a row after the last is not written until a
cell of it has text: the overlay always shows one more empty row and
column of places than the grid has (§4.2), and a cell typed there adds the
separators it needs.

**Remove a row or a column.** Its cells' text and separators are removed.
An arrow whose start or target was there is removed; the status line says
how many went. An arrow written there that joins other cells (an absolute
arrow after the last row) gets a new home by §3.4. The rest by rule R.
This one was not run in the spike.

**The older syntax** is edited in place: `\arrow{r}{f}` becomes
`\arrow{dr}{f}`, `\rar` becomes `\drar`. Nothing converts a diagram to the
current syntax unasked.

### 3.4 Moving a cell

Dragging the cell at P to the place Q: Q empty moves it, Q filled
exchanges the two (§10, decision 4). Beyond the last row or column, the
place is made first (§3.3). The arrows are a₁ … aₙ in the order they are
read, which is TeX's drawing order.

**Step 1.** σ exchanges P and Q.

**Step 2, the bound pairs.** A pair (i < j) is bound, meaning its order
has to stay, when

- (a) aⱼ's start or target is a name that a label of aᵢ makes (`name=` or
  `alias=` in the label's options); or
- (b) one of the two has a key outside the keys that put no ink over
  another arrow (the ends; labels; the heads, tails and lines of §1.4;
  shifts; bends; anchors; `shorten`), such as `crossing over`, a colour,
  `preaction`, a line width, a style of the author's; and the boxes of
  the two paths in the capture (`P`), each grown by 8 pt, meet.

**Step 3, the homes**, for i = 1 … n in order. The natural home Nᵢ is
σ(Wᵢ) when the arrow starts in its home (it goes with its cell), else Wᵢ
(it was written away from its start, and stays). Let Fᵢ be the latest
place, in the new grid's reading order, among the homes already given to
the arrows bound with aᵢ before it. The home Hᵢ is the first of these that
is not before Fᵢ:

1. Nᵢ, when that place has text after the edit;
2. the target's cell σ(Tᵢ), when the target is a cell and the arrow is in
   the current syntax (the cube idiom: `\arrow[from=uu, crossing over]`);
3. the last cell with text in the new grid.

The third always qualifies.

**Step 4.** Each arrow's text by rule R with home Hᵢ.

**Step 5, each place's content.** The content that comes to a place keeps
its own arrows whose home is that place, rewritten where they are; those
with another home are cut out with the blanks before them. An arrow that
arrives is put after the last arrow of the cell that is before it in the
order a₁ … aₙ; when there is none, before the cell's first arrow; when the
cell has no arrow, at its end; with one blank.

**Step 6.** One replacement per place whose content changed: the content's
span replaced; for an empty place, the content put after the separator and
a blank.

For a bound pair i < j, Hⱼ is not before Hᵢ, and within a cell the arrows
are in the order a₁ … aₙ, so every bound pair keeps its order. In a
diagram with nothing bound, steps 2 to 5 come to this: the two contents
change places, and every arrow that touches either cell gets new letters.

A move is not offered when an arrow that is shown starts, ends or is
written in P or Q.

*Measured*: 276 moves and exchanges (four random ones on each of the 69
diagrams): 276 typeset with no error, the reading confirmed again, the
graph the same and every bound pair in its order. Ten of them wrote an
arrow away from its start, for example

```latex
  B & A \arrow[d] \\
  C \arrow[from=u, crossing over] & D
```

The first form of the spike had no step 2 or 3 (every arrow went with its
cell): 3 of 69 failed with "No shape named `U`", a 2-cell read before the
labels it joins. That is what the two steps are for.

### 3.5 Arrows

**Draw.** With the arrow tool, a drag from a cell to a cell. The new arrow
is drawn last. In a relative diagram it is written in its start's cell
after that cell's last arrow (on a new line with their indentation when
they are one a line, else after a blank): `\arrow[dr]`. In an absolute
diagram it is written after the diagram's last arrow, on a line of its
own: `\arrow[from=1-1, to=2-2]`. The command is the diagram's own (`\ar`
where the diagram writes `\ar`). A drag that ends on an empty place makes
nothing; a drag that ends on the cell it began in makes a loop
(`\arrow[loop left]`, the side by where the pointer left the cell).

**Retarget.** Dragging the target's handle to another cell is rule R with
σ moving that one end and the home kept. *Measured*: 59 of 59 (the
diagrams that have an arrow between two cells and a third cell to move
its target to). Dragging the start's handle makes the new start's cell
the natural home, and the arrow is written there by §3.4's steps 3 to 5
(in an absolute diagram only `from=` changes).

**Reverse** exchanges the ends: the old target's cell is the natural home.
Each label's `'` is toggled, so that it stays on the side of the line it
was on.

**Remove** takes the command out with the blanks before it; an arrow that
made a name another arrow uses takes that arrow with it, and the status
line says so.

### 3.6 Labels and styles

**Labels.** Add: `"f"` after the bracket's last label, else after the
ends. Edit the text in place on the canvas or in the Inspector; the
editor braces a text that has a comma or a quote. Side: the `'` added or
removed (a `swap` written as a word is removed instead). On the arrow:
`description` added or removed. Along the arrow: `near start`,
`very near end` and the rest by their words where the handle snaps to
them, `pos=0.3` between. Options are written as the corpus has them: one
after a blank (`"f" description`), several in braces
(`"f"' {near end, red}`). In the older syntax a label is its group and
`[swap]` before it.

**Heads, tails, lines.** Three pickers, one for each group of §1.4; each
writes one key or removes it. An arrow written by a whole name
(`hookrightarrow`) shows as its parts; a change replaces the name by the
keys of the new arrow. `squiggly` needs `decorations.pathmorphing`, which
Apply adds as stage 5 adds libraries.

**Crossing over** is a checkbox. Setting it also puts the arrow after the
arrows its path crosses in the drawing order: it takes the place after
the last of them in a₁ … aₙ, and its home follows by §3.4's step 3. It is
the one edit whose point is the drawing order.

**Shift.** A handle at the arrow's middle, dragged across the arrow, in
steps of tikz-cd's default: `shift left`, `shift left=2`, `shift right`;
none at zero. With Option, free: `shift left=1.3ex`.

**Bend.** The same handle dragged with Shift, or the Inspector's field:
`bend left=40`, in steps of 5°, none at zero. The angle for a curve
through the pointer is stage 6's `bendThrough`; the handle sits where its
`bendHandle` puts one. `in`, `out`, `looseness` and loops are Inspector
fields only.

**Other.** Every key the editor has no control for is listed as text in
the Inspector and can be edited as text, so nothing an author wrote is out
of reach or silently dropped.

### 3.7 Cells and separations

**A cell's text** is edited in place: a field over the cell holding its
TeX. Each keystroke is a candidate (§6); the page behind follows. Text
with unbalanced braces or a bare separator is not sent: the last good page
stays. Emptying a cell that arrows touch asks nothing: the cell becomes
`{}`, which keeps the arrows; emptying it again (or Delete on a `{}` cell)
removes the arrows with it. Typing in an empty place adds the separators
the row lacks. A cell's `|[…]|` options (a colour, a name) are Inspector
fields. A cell whose text is in two pieces with an arrow between them is
edited in the source pane.

**Separations.** Dragging the line between two columns (or rows) changes
`column sep` (or `row sep`) of the whole diagram, which is what the key
means. It snaps to the six words; with Option it is free, written in em
to one decimal (`G` gives the em). A length the author wrote in another
unit keeps its unit. With Shift, one gap only: `&[1.2em]` on that
separator of the first row, or `\\[1ex]` on that row's end.

### 3.8 2-cells

With the arrow tool, a drag from the middle of one arrow to the middle of
another. Each of the two gets `""{name=…, anchor=center, inner sep=0}`
(names proposed as stage 5's `proposeName` does, not yet in the picture),
and `\arrow[Rightarrow, from=…, to=…, shorten <=2pt, shorten >=2pt]` is
written by §3.4's step 3, bound after both. *Measured*: this form typesets
and its `A` record carries the two names. An arrow that already has a
named label lends that name. A 2-cell is selected, labelled and styled as
any arrow; its ends are arrows, and moving a cell never rewrites them
(rule R, 3).

### 3.9 The oracle

`22-tikz-editor.md` §7's master oracle is the round trip against TeX. For
a diagram it has a sharper form, because the edits of §3.3 and §3.4 must
change where things are and nothing else:

- **The graph is the same.** From the capture, each arrow is (its start
  cell's text box, its target cell's text box, its labels' text boxes).
  The list before and after, sorted, are equal. A cell's text box (width,
  height, depth) stands for its content without reading it.
- **Every bound pair is in its order** in the run's drawing order.
- **The reading is confirmed again** (§2.4) on the edited text.

For retargeting and drawing, the new capture must have the arrow between
the cells asked for (check 3) and the other arrows unchanged.

The product runs the same check: after an edit of the grid, the capture
that comes back anyway (§6) is compared, and an edit that fails is taken
back with a line in the status bar. That is what makes such edits safe in
a diagram with shown arrows (§2.5). The tests add a fuzzer over the corpus
(random sequences of the edits of §3, each step under the oracle) and
bounds on how much text an edit touches (§3.3's median is the measure).

## 4. The window

A mockup of the window in this mode was made with this design: an HTML
page in the picture window's own stylesheet, and its picture. It was
handed over with the design and is not in the repository.

### 4.1 A mode, not a window

Edit Picture on a diagram opens the same picture window: the same session,
link, Apply, Undo, source pane, zoom and status bar. What `find.ts` found
decides the mode; a chip in the title bar says "commutative diagram, 3 × 3".
A second window type would have doubled the shell for no gain, and a paper
with both kinds of picture would have had two things to learn.

### 4.2 The canvas

The page is TeX's, as always. Over it (the canvas bar's Grid and Places
switches hide the first two and the dots):

- **The grid**: a dashed line through each row's and column's origin (`G`),
  drawn to the picture's edge, and one more row and column of places
  beyond the last. An empty place shows a small dot; it takes a click (to
  type) and a dropped cell, and refuses an arrow's end.
- **Headings**: a strip above and one at the left, with the column and row
  numbers. A click selects the row or column; the line between two
  headings is the separation's handle (§3.7); a `+` appears between two
  headings on hover and inserts there.
- **Cells**: the node's box (`C`) outlined on hover and when selected; a
  selected cell has a grip to drag it by (§3.4). A shown cell or arrow is
  marked as a shown item is in stage 3.
- **Arrows**: hit by their path (`P`, stage 4's hit test). A selected
  arrow shows a round handle at each end (retarget), a diamond at its
  middle (shift; with Shift, bend), and a box round each label with a
  small control that flips its side. Dragging a label along the arrow sets
  its position.
- **A gesture's prediction**, while TeX answers: a straight line from the
  start cell's border to the pointer or to the cell under it; a moved
  cell's box at the place under the pointer.

### 4.3 The palette, the Inspector, the lists

**Palette.** Select (V), Arrow (A), Text (T: click a place to type). The
free drawing tools of stage 5 (line, rectangle, ellipse, pen, node, edge)
are not shown: a `tikzcd` has nowhere to write a free path.

**Inspector**, by what is selected:

| Selected | Fields |
| --- | --- |
| a cell | its text; colour; name; its place |
| an arrow | From, To (places, with the cells' text); Head, Tail, Line; each label (text, side, on the arrow, position); Shift; Bend; Crossing over; colour, line width (stage 5's controls); Other |
| a row or column | Insert Before, Insert After, Remove; its extra space |
| nothing | the diagram: row sep, column sep, `cramped`, Other |

**Structure.** The cells by row, each with its arrows under it, with the
marks of stage 3 (editable, shown and why). The Arrange tab is not shown.

**The source pane** is as it is: a selection on the canvas selects its
text, the cursor in the text selects on the canvas, and anything can be
typed there.

### 4.4 Keys

Registry commands of the picture window, rebindable as the others:

| Key | Does |
| --- | --- |
| arrows | the selection to the next place that way |
| Return, or typing | edit the cell; Return commits, Escape cancels, Tab commits and goes to the next place |
| Option + an arrow key | a new arrow from the selected cell to the nearest cell that way |
| `'` | flip the selected label's side (an arrow's first label) |
| L | a label on the selected arrow, typed at once |
| Delete | remove the selection |
| V, A, T | the tools |

Insert Row Above and Below, Insert Column Left and Right, Reverse Arrow
and Remove Row and Column are commands with no key of their own, in the
context menu.

### 4.5 Reused and new

| | Reused as it is | New |
| --- | --- | --- |
| stage 2, 7 | the picture session, its checkpoints, the link, Apply | (§5 only) |
| stage 3 | the window, the page, zoom, source pane, structure list's frame, status bar, the marks for shown | the list's contents |
| stage 4 | selection, the hit test on paths, the gesture (candidate, capture, repaint, prediction), the Inspector's frame | handles of §4.2; arrow keys move the selection instead of nudging |
| stage 5 | the colour, line width and dash controls (`style-panel.ts`), `proposeName`, libraries added on Apply, Insert's empty link | the three pickers, the arrow and text tools |
| stage 6 | `bendThrough`, `bendHandle` | the writer of `bend left=` in an arrow's bracket |
| stage 8a | `splitCells`, `readCell`, `inCell`, `setCellText` | arrows in cells |
| smart guides, snap to grid, rulers, Arrange | not used: nothing is placed freely | |

## 5. Insert → Commutative Diagram…

Beside Insert → Picture…, and built on it: an empty link at the cursor,
the window opened on a working copy that is the chosen template, nothing
in the paper until Apply.

| Template | Working copy |
| --- | --- |
| Square | `A \arrow[r] \arrow[d] & B \arrow[d] \\` / `C \arrow[r] & D` |
| Triangle | `A \arrow[r] \arrow[dr] & B \arrow[d] \\` / `& C` |
| Pullback | the square with `\arrow[dr, phantom, "\lrcorner", very near start]` in its first cell |
| Short exact sequence | `0 \arrow[r] & A \arrow[r] & B \arrow[r] & C \arrow[r] & 0` |
| Empty, *m* × *n* | *m* rows of *n* − 1 separators |

The window opens with the first cell's text selected for typing. On Apply
the diagram is written in `\[ … \]` when the cursor was in text, bare when
it was in mathematics already.

**The package.** When the paper loads neither `tikz-cd` nor
`\usetikzlibrary{cd}`, Apply adds `\usepackage{tikz-cd}` to the preamble
in the same Undo, as `addTikzLibraries` adds a library: after
`\usepackage{tikz}` when there is one, else after the last `\usepackage`.
With babel loaded it also adds `\usetikzlibrary{babel}`, without which a
label's quotes fail where `"` is a shorthand.

Before Apply the picture session must typeset a diagram the paper cannot
yet. As `librariesLine` does for libraries, the job's first line loads the
package at the document's start. *Measured*, on a paper without tikz or
tikz-cd: plain `\AtBeginDocument{\RequirePackage{tikz-cd}}` works in a
plain article and fails under babel's French (`;` and `:` are active by
then: "File ended while scanning use of `\pgfutil@for`"). With the
catcodes of twelve characters set to 12 for the load and restored after,
and `\usetikzlibrary{babel}` loaded with it, it works in all four papers
tried: plain, French, German (`"` a shorthand), and one loading xcolor
with options. Loading before `\documentclass` was not chosen: tikz loads
xcolor, and the paper's own `\usepackage[…]{xcolor}` would then clash.

Such a job differs from the paper's in its first line, so the paper's
checkpoints do not serve it and the window opens booted (§6), until Apply.

## 6. Speed

*Measured* with main's picture session unchanged (pdfLaTeX, the product's
macro file; load average 10 on 16 cores), the diagram given by its span;
medians, 21 edits each, each edit a changed label:

| Diagram | Open from the paper | Open booted | Edit → capture | Restored from | Capture |
| --- | --- | --- | --- | --- | --- |
| square in `\[ … \]` | 79 | 348 | 34 | line | 20 KiB |
| a map of exact sequences, 2 × 5, 11 arrows | 137 | 517 | 71 | line | 46 KiB |
| in a line of text, right after a heading | 140 | 619 | 115 | page | 6 KiB |
| in a line of text (four other placings) | 53 to 58 | 320 to 326 | 17 | line | 7 KiB |
| in a numbered `equation` | 71 | 651 | 29 | line | 16 KiB |
| a cube, 12 arrows | 125 | 586 | 63 | line | 43 KiB |
| in a `figure` | 80 | 556 | 32 | line | 19 KiB |
| in `gather*` | 86 | 564 | 66 | page | 11 KiB |
| the cube in `equation`, near the end of a paper of about 100 pages | 155 | 799 | 67 | line | 44 KiB |

Milliseconds. They are of the order of stage 7's figures for its four
pictures (`22-tikz-editor.md` §8: opens of 36 to 165 ms, edits of 14 to
44 ms): a diagram is a small picture.

What tikz-cd changes:

- **`\[ … \]`, `$$`, `equation`, a `figure`, a line of text**: nothing.
  Ten of the twelve were restored from a `line` checkpoint just before
  the diagram, whatever mode TeX was in there. The one in a line of text
  that was restored from the page's checkpoint stands on the first line
  after a heading on a new page; why no `line` checkpoint served there
  was not looked into, and four other placings in a line of text all
  got one.
- **`gather`, `align`, a macro's argument**: the body is read whole before
  any of it runs, so no `line` checkpoint falls inside or just before the
  diagram within it; the session restores an earlier one (in the table:
  the page's) and typesets up to the diagram each time. amsmath also
  typesets the body twice; stage 8b's "once in a run" makes the capture
  one picture. 66 ms in the corpus's case; more when much text stands
  between the checkpoint and the diagram.
- **Typing in a cell** is a candidate a keystroke: 17 to 115 ms above.
- **`A`, `G`, `C`** add one record per arrow and per cell, and one per
  diagram: 21 records, 3.6 KiB of 48, for the cube. Their time was not
  measured apart; the runs of §2.3 with them took what the runs without
  them took.
- **Insert**, before Apply, in a paper without tikz-cd: the open is
  booted (320 to 800 ms above), until the package is in the preamble
  (§5). Edits then restore the session's own checkpoints, as they did
  before stage 7.

## 7. Testing

As `22-tikz-editor.md` §7, with these added:

- **The corpus**: `.report` goldens for the eight papers (cells, arrows,
  confirmed and shown with reasons), and the bound on the corpus's size
  raised.
- **The macros change nothing**: the page oracle of stage 1 over the eight
  papers, on the three engines.
- **Reading against the run**: the counts of §2.3 as assertions.
- **The edits**: §3.9's oracle on fixed cases and under the fuzzer; every
  edit of §3 on the older syntax, on `\ar`, on an absolute diagram, on
  `ampersand replacement=\&`, on a one-line source and on one with
  comments.
- **The window**: hidden Electron tests as stage 4's and 5's: a cell
  typed, an arrow drawn and retargeted, a row inserted, a cell moved,
  Apply as one Undo with the package line.

## 8. Plan

In agent-hours of work, estimated from the spike (the reader, the three
records, the check and four of the edits, without tests of their own or a
window). Model work is `packages/tikz`; window work is `packages/app` and
can run beside it once the model's functions have their signatures.

| Stage | Delivers | Needs | Size |
| --- | --- | --- | --- |
| C1 Reading | `find.ts`'s kind and the plain form; `cd.ts`; `A`, `G`, `C` in the macros and `capture.ts`; the check; `tf picture report` for diagrams; the goldens and the corpus test's bound; the page oracle on three engines | stage 8a merged (`matrix.ts`, `texts.ts`); stage 8b merged for `gather` and `align` | 3 |
| C2 Looking | Edit Picture opens a diagram; the mode: grid, headings, cells and arrows selected, structure, Inspector read only, source linked; shown parts marked with reasons | C1 | 3 |
| C3 The grid | cell text in place; rows and columns inserted and removed; cells moved and exchanged; separations; §3.9's oracle and the fuzzer | C1; the window part C2 | model 3, window 3 |
| C4 Arrows | draw, retarget, reverse, remove; shift and bend handles; the keys | C3 | model 2, window 3 |
| C5 Labels and styles | labels on the canvas and in the Inspector; the three pickers; crossing over; colour; 2-cells; the diagram's options | C4 | model 2, window 3 |
| C6 Insert | Insert → Commutative Diagram… and its templates; the package on Apply and before it; the help page and its pictures; the packaged test | C2 (best after C5) | 3 |

About 25 agent-hours in all; with a model agent and a window agent side
by side from C3, about 15 elapsed. C1 and C2 alone (6 hours) give a
diagram that opens, is looked at, and is edited through its source pane
with the page following, and they give the report that says how much of
real diagrams reads. From C2 on a label or a cell can always be changed
in the source pane, so C3 and C4 are usable before C5.

Each stage ends as `22-tikz-editor.md`'s do: its tests, an "as built"
section here, a commit.

### Stage C1, as built (2026-12-23)

- **Finding** (`find.ts`): a `tikzcd` environment is a picture of kind
  `diagram` (`circuitikz` stays `library`), and so is the plain
  `\tikzcd … \endtikzcd` (`plain: true`). `foundBlock(f, { diagram: true })`
  reads one; without the option a diagram is the library's block it was,
  so the picture window's refusal is unchanged until C2.
- **No marks** in a diagram: `parsePicture` gives its text as one opaque
  item, `markPicture` adds `\tfthis` alone (tested).
- **The macros** (`tfcapture.tex`): `A`, `G` and `C` as Appendix A, with
  the macros renamed `\tf@G`, `\tf@G@`, `\tf@C` (no `\tf@<ext>` names)
  and one change: `\pgf@let@token` is compared in a macro of its own
  (`\tf@att@`), never in text a conditional skips. As Appendix A has it,
  pgfplots' axes broke: their paths let `\pgf@let@token` to `\fi`, which
  the skipping counted (the corpus's `plots.tex` and `libraries.tex`). The
  internals `A`, `G` and `C` read are checked apart from TikZ's: each one
  not defined, or whose definition no longer holds the name read
  (`\tikzcd@arrow` must mention `tikzcd@currentrow`, `…column`, `…lineno`;
  `\tikzcd@ar@new` the start, target and anchors; `\pgf@end@matrix` its node
  list and name; pgf's callback and shift the location and origins), writes
  `UNSUPPORTED cd internal|macro \name`; then no `A`, `G` or `C` is written,
  a diagram is a block ("the capture macros do not support this tikz-cd or
  pgf's matrices …") and every other picture reads as before (tested on a
  paper that wraps `\tikzcd@arrow`). `\tf@lvl` is set to 0 as the marked
  picture begins. `G` and `C` are written for any matrix with nodes in
  cells, a `\matrix` in a `tikzpicture` too; nothing reads them there yet
  (§2.6: stage 8a's model could).
- **`capture.ts`**: `A` is the statement's `arrow` (one per statement, only
  inside one); `G` a `CapGrid` in `Capture.grids` with its origins on the
  canvas (list plus origin), em and ex, and its `C` cells (`CapCell`, the
  anchors as `N`'s); `UNSUPPORTED cd …` in `Capture.cdUnsupported`, each
  failing macro named once. Malformed records are skipped and counted;
  sizes are capped (`gridSize`).
- **`matrix.ts`**: `splitCells` takes an optional hook that skips an
  `\arrow`'s bracket and groups as one unit; `MatrixGrid` is exported.
  Matrices read as before.
- **The reader** (`cd.ts`, `readDiagram`): §2.4 as written. Rows, cells
  and separators with their `[length]` by `splitCells`; per cell its
  `|[…]|`, the names it gives, its text, `mixed` when text and arrows
  interleave, the other commands in it; per arrow the command (`\arrow`,
  `\ar`, the eight short ones), the syntax (`current`, `older`, `short`, each
  read in its own form and never converted), the bracket's entries,
  direction, `to=`, `from=`, labels (quotes with `'` and options after,
  `swap`, the older syntax's groups with their `[…]`), start and target by
  tikz-cd's rule (place, letters, name; a later key wins), and `whole`
  (false with `#1`, an unclosed bracket, a form not read). A bracket is
  found as TeX finds it: past blanks, one line break and comments, not past
  a blank line; it ends at the first `]` outside braces. The diagram's
  options, `ampersand replacement`, `math mode`, `row sep`, `column sep`,
  `sep`; the manner (`relative`, `absolute`, `mixed`). `diagramPlace` says
  where it sits: `\[ … \]`, `$$`, an environment (`gather`, `align` and
  the like read whole), a command's argument (read whole), math or a line
  of text.
- **The check** (`cdmatch.ts`, `matchDiagram`): §2.4's four steps, with
  their reasons: cells not the run's make the diagram a block ("its cells
  are not the ones its text shows: the run made 4 cells where the text has
  none (1-2, 1-3, 2-2, 2-3): commands in its cells (\threeterms)"); a cell
  whose run drew more arrows than read shows its arrows ("an arrow here is
  made by a command (\iso)"); an arrow whose ends differ is shown ("the run
  joined … where the text says …"); labels counted differently show the
  labels only ("the run made 1 label where none were read (keys the editor
  does not know: iso)"); an arrow not whole is shown. Run arrows tied to
  none are kept (`unread`): drawn, not selectable.
- **The report** (`cdreport.ts`, `report.ts`, `cli/src/picture.ts`):
  `picture 2 (tikzcd), line 20: commutative diagram, 2 × 2: 4 cells, 2
  arrows, 1 editable, 1 shown; the run drew 3 more`, then where it sits,
  the manner and the forms (`the older syntax (4)`, `separator \&`, `plain
  TeX form` …), the reasons for what is shown, and with `--items` a line per
  cell and per arrow. A paper's totals add a line for its diagrams; the
  pictures' line leaves them out, and is left out when a paper has only
  diagrams.
- **Measured**, product macros, reader and check, pdfLaTeX, over the eight
  papers (72 diagrams, one in a definition, a block):

  | | |
  | --- | --- |
  | papers typeset with no error; pages unchanged by the macros, the diagram's page added | 8 of 8; 71 of 71 (`gather*` too: `\tfthis` is read once a run since stage 8b) |
  | cells read exactly the nodes TeX made | 70 of 71 diagrams, 306 cells (the one: `\threeterms`, a block) |
  | each `C` node's `base` its row's and column's origin in `G` | 315 of 315, to 0.02 pt |
  | rows and columns as pgf counts them | 69 of 71 (an ended last row; `\threeterms`) |
  | arrows read / run | 333 / 340 |
  | tied by cell and order; their ends as read; editable | 331; 331; 331 |
  | labels counted as read | 329 (2 get a label from `\tikzcdset` styles: their labels shown) |
  | plain arrows between two cells, from centre to centre | 279 of 279, to 0.02 pt (6 more end at a label's name) |
  | shown | 2 arrows: one in `\iso`'s cell, one in the block |

  The spike's 332, 330 and 286 counted the arrow of `\threeterms`'s
  diagram, which it tied to the command's own arrow; C1 makes that diagram
  a block (check 1), as §2.4 has it. The corpus test asserts these counts
  (`corpus.test.ts`, "the design's counts").
- **Engines**: LuaLaTeX and XeLaTeX through the session (`engines.test.ts`)
  on nine diagrams (the first of each paper, the one in `gather*`, the one
  with `\iso`): the capture names its engine with no `UNSUPPORTED`, the
  check finds what pdfLaTeX's finds (grid, cells, arrows tied, editable,
  labels), the pages are the same pixel for pixel, the diagram's page is
  its box's size. Both pass.
- **Real diagrams**: not measured. §9 question 9 is not answered, so
  nothing was fetched; every count above is of made-up diagrams.
- **For C2**: pass `diagram: true` to `foundBlock` in the editor's
  `pictureToLink` (`editor/src/picture-link.ts`) to open a diagram; the
  picture session needs nothing (`\tfthis` alone, as §2.2 measured). The
  window gets from `matchDiagram` the grid (`CapGrid`: origins on the
  canvas, em, ex, cells with anchors), per cell its `C` node, per arrow its
  status and reason, its statement (tokens, path, label nodes) and its
  labels' status, and `unread` for what is drawn but not selectable. A
  diagram read whole (`DiagramPlace.readWhole`) has every `A` on one line:
  link source and canvas by spans, never by lines.

### Stage C2, as built (2026-12-23)

- **Opening** (`editor/src/picture-link.ts`): `pictureToLink` passes
  `diagram: true` to `foundBlock` and says `diagram: true` of a `tikzcd`
  (the plain form too), so Edit → Edit Picture, the palette's command and
  any other caller of `pictureAtCursor` open one. Its refusals: `This
  diagram has no \end{tikzcd}.` (`\endtikzcd` for the plain form); one in a
  definition as any picture there; `circuitikz` alone keeps the library's
  refusal. The picture session, its link and Apply are unchanged (`\tfthis`
  alone, §2.2).
- **The mode** (`picture/diagram-mode.ts`, `diagram-model.ts`,
  `diagram.css`): chosen once, as the window opens, by the text it was
  given (`isDiagramText`: a `tikzcd` environment or the plain form). In it:
  a chip after the title, "commutative diagram, 2 × 2", kept up to date;
  the palette shows Select alone; the Arrange tab, the snapping and grid
  controls are hidden; the canvas bar has two switches, **Grid** and
  **Places**; the hint reads "Click a cell, an arrow, or a row’s or column’s
  heading; the arrow keys go from place to place. Edit the diagram in the
  source pane." The viewer's padding is 96 px (56 elsewhere), room for the
  headings. Hooks in `main.ts` hand the overlay, the list, the Inspector,
  the keys and the source's selection to the mode (`if (cd) …`); nothing
  of the item mode runs (no item is ever selected).
- **The canvas**, over TeX's page: a dashed line through each row's and
  column's origin (`G`), and one more beyond the last, a step away (the
  last gap, or 3.6 em for a grid of one); a dot at each empty place and
  each place beyond (Places hides them, Grid the lines). Each cell is
  outlined on hover by its node's box (`C`, its `north east` and `south
  west`, else its centre ± 0.6 em) and selected by a click in it; an
  arrow by a click on its path (`P`) or in a label's box (its `N`).
  Headings: a 16-px strip above the grid with the column numbers and one
  at its left with the row numbers, 6 px from the frame, the selected one
  filled; a click selects the row or column, outlined as a band. A dot's
  click selects the empty place. Every part has a tooltip: its place, its
  ends, and for a shown part the reason. Shown parts are drawn dashed in the
  warning colour (stage 3's mark): a shown arrow, an arrow whose labels are
  shown (its label boxes), and in a block every cell and arrow inside a
  frame whose tooltip gives the reason. Arrows the run drew that tie to no
  `\arrow` (`unread`) are drawn faint and take no click.
- **Ahead of TeX**: what is drawn is the last typeset diagram's; while the
  source is ahead, cells are placed by their row and column (a new row or
  column a step beyond, as the places beyond are), and arrows keep their
  paths only while the text has as many as the run with the same homes;
  else they are listed "not typeset yet" with no path until TeX answers.
- **The structure list**: "Row n" (with "k of m places filled"), under it
  each filled cell (its text, cut at 28 characters, "(no text)" for a cell
  with only arrows, its place `r-c`), under each cell the arrows written in
  it, "A → B" (the ends' texts, cut at 24) with their labels' text; a shown
  arrow has the pill "shown", one whose labels are shown "labels shown",
  the reason in the tooltip. Then, if the run drew arrows the text does not
  account for, "Drawn by TeX alone" (not selectable) and a row per arrow,
  "An arrow from r-c", with the commands in its cell and why. The list's
  count: "4 cells, 4 arrows", with ", 1 shown" when some are.
- **The Inspector**, read only (values in text, nothing to edit):
  - nothing selected: "Commutative diagram, R × C" and the counts;
    **Layout**: Row sep, Column sep (a word, a length, `sep=` for both, or
    "normal (the default)"), Cramped; **Diagram**: Manner (relative,
    absolute or both), and when present the older syntax, the short
    commands, a separator other than `&`, the plain form; **Other**: the
    remaining options as written.
  - a cell: "Cell r-c", Editable or Shown only; Text (as written), Colour
    (`|[red]|` and the like), Name, Place ("row 1, column 2 (1-2)"),
    Arrows ("2 written in it"); notes for a cell whose text is in pieces
    and for commands in it.
  - an empty place: "An empty place, r-c", "no node: no arrow can end
    here", and "Type its text in the source pane, between its separators."
  - an arrow: "Arrow A → B", Editable, Shown only or Not typeset yet;
    **Arrow**: From and To (place and the cell's text), Written in (its
    home, and the older syntax or the short command); **Label** or
    **Labels (n)**: each label's text with its side as tikz-cd puts it ("on
    its left", "on its right", "on the arrow" for `description`) and where
    along ("the middle", "near end", `pos=0.3`); **Style**: Head, Tail,
    Line, Shift, Bend, Crossing over, Colour, Line width, read from the
    bracket (named arrows such as `hook`, `two heads`, `mapsto`, `dashed`,
    `Rightarrow` as words; `hookleftarrow` and the like listed under
    **Other** as "drawn from its target to its start"); **Other**: the
    remaining keys as written. Then the reason when shown: "Shown: an arrow
    here is made by a command (\iso)." or "Its labels are shown: …", or in
    a block "The whole diagram is shown: …".
  - a row or column: "Row n" or "Column n", its places filled, Extra space
    (its separator's `[length]`, or none).
- **Source linked both ways**: a selection selects its text in the source
  pane (a cell's text; an empty place a point between its separators; an
  arrow its whole command; a row from its first to its last filled cell; a
  column its first filled cell); the cursor in the source selects what it
  is in (an arrow first, then a cell). By offsets alone, never lines, so a
  diagram read whole (`readWhole`) links as any.
- **Keys**: the arrow keys move the selection place to place within the
  grid (from an arrow, to its home cell; from a row or column, to the next
  row or column); Escape selects nothing. Select is the one tool, so V
  changes nothing; the drawing tools' keys, Delete, the nudges and the item
  mode's commands (Duplicate, Group, the order) do nothing in the mode. In
  the source pane every key is the source pane's.
- **Not in C2**: nothing on the canvas or in the Inspector edits (C3 to
  C5). Error markers in the source pane go by the error's line, which in a
  diagram read whole is the whole diagram's.
- **Tests**: `app/test/picture-diagram.test.ts` (the view, the list, the
  Inspector, the selection both ways, the arrow keys, the keys read for the
  Inspector, on `cd-iso` and on the first four diagrams of three corpus
  papers typeset with TeXforge's pdfTeX); `editor/test/picture-link.test.ts` (diagrams linked, their
  refusals); `npm run e2e:diagrams` (`app/test/smoke/diagram.e2e.ts`, five
  steps: opened from Edit Picture; a cell, an arrow, a heading, a list row
  and the cursor select together; the arrow keys; Grid and Places; a label
  typed in the source, typeset, applied and taken back by one Undo; a
  cell with `\iso` whose arrow is shown with its reason).

### Stage C3's model, as built (2026-12-23)

The grid's edits, in `packages/tikz/src/cdedit.ts`, and their check
against the run, in `cdoracle.ts`. Each is a pure function of the diagram
as `readDiagram` reads it, returning `Replacement[]` in the diagram's text
(null: not offered). Cells are `Place`s, `{ row, column }`, 1-based.

- **Rule R** (§3.2): `arrowText(d, a, home, start, target)` and
  `arrowReps` (the same as replacements). A target equal to the home
  removes the direction entry. In the current syntax the bracket stays:
  `\arrow[]`, because a bare `\arrow` would take the next token as its
  direction. The older syntax and the short commands cannot leave the
  direction out, so they get null. A short command whose step changes
  takes the other short name, or becomes `\arrow{letters}`. An end the
  arrow needs is added: `from=` first, `to=` last. It is written in
  letters, or as `r-c` when the arrow already writes a place or the
  diagram is absolute (a mixed diagram counts as relative). `Rename`
  turns an end written as a name into a place; C4's retarget uses it.
- **Rows and columns**: `insertDiagramColumn(d, k)` and
  `insertDiagramRow(d, k)` add before column or row k (1 to the count).
  `deleteDiagramRow` and `deleteDiagramColumn` return a `Removal`
  (`replacements`, `removed`: the arrows that went, for the status line).
  These arrows go with the cells: those that start or end there; those
  that end at a name the cells' prefixes or the removed arrows' labels
  give; and those whose own options name such a node (`to path={… (mid)
  …}`). An arrow written in the removed cells that joins two others gets a
  home by §3.4's step 3. The only row or column is not removable. Last
  rows left empty by a column's removal go with the `\\` before them.
- **Moves**: `moveDiagramCell(d, from, to, { bound, shown, fixed })`
  follows §3.4's six steps. A place one row below or one column right of
  the grid is made first, and the edit is then one replacement. A new
  row's first place cannot be written empty, so it is made with `{}`, the
  two cells are exchanged, and the `{}` is taken out. `boundPairs(d,
  match)` gives step 2: label names, keys outside the no-ink set, and the
  arrows' path boxes from the run grown by 8 pt. Without a run, any two
  arrows with ink keys are bound. `fixedPlaces(d, match)` lists the places
  that shown arrows touch, and those that unread arrows touch (an
  author's macro's, by their `A` records); a move from or to one of them
  is refused. `extendDiagramTo(d, place)` writes the separators and rows
  a place lacks. Text that goes into a row's last place when the separator
  ends its line is written on that line (`C & & D` then the line's end
  before `\end{tikzcd}`), not after the line's end. The empty places a
  move leaves at the end of a row go with their separators (`trimRowEnd`:
  only when nothing but separators and blanks follows the row's last
  filled cell; the line's end or the blank before `\\` kept), so moving
  a cell back gives the text it had (added 2026-12-23 with the window).
- **Cells**: `setDiagramCellText(d, place, text)` refuses text with
  unbalanced braces, a separator or `\\` outside braces, or a comment
  (`cellTextProblem` says which). It also refuses a cell whose text is in
  two pieces around an arrow (`mixed`). Emptying a cell that arrows touch
  writes `{}`. Text typed in a place past the grid adds the separators and
  rows. `clearDiagramCell` empties a cell with the arrows that touch it;
  an arrow written there that joins two others moves by step 3.
  `setDiagramCellOption(d, place, key, value)` edits the `|[…]|` keys; the
  prefix goes with its last key.
- **Separations**: `setDiagramSeparation(d, 'row' | 'column', value)`
  writes the key after a `sep` that would override it.
  `diagramSeparation(d, axis, emPt)` reads a separation: the word, em, or
  a length in pt converted by the `G` record's em. `separationText(d,
  axis, em, { free, emPt })` is what a drag writes: the nearest of the six
  words, or, when free, em to one decimal or the author's own unit.
  `setDiagramGap(d, axis, k, value)` writes `&[…]` on the first row's
  separator or `\\[…]` on row k's end. `SEPARATIONS` holds tikz-cd's
  table.
- **Every edit** goes through `finish`. It narrows each replacement to the
  characters it changes, merges an insertion with a replacement at the
  same offset, and refuses overlaps. It never leaves a blank line in the
  body: a paragraph inside a matrix is a TeX error, and the first TeX run
  of the corpus found it after column removals and moves out of a cell
  on lines of its own. A cell of arrows alone keeps `{}` when its arrows
  leave and an arrow still ends there, since an empty cell has no node.
  `gapBefore` removes blanks and line ends before a removed part, but
  never the line end of a comment.
- **The oracle** (§3.9): `diagramGraph(capture)` is each drawn arrow as
  its cells' text boxes and its labels' boxes. `checkEdit(before, after,
  { bound, removed, changed, added, joins })` holds an edit to the same
  graph and the bound pairs to their order. The edited text's reading must
  be confirmed again, with no more arrows shown, and every changed or
  added arrow must join the cells asked for (`cellBox`). The window runs
  it on the capture that comes back after an edit of the grid, and takes
  the edit back when it fails.
- **Measured** (pdfLaTeX, the corpus's 70 diagrams that open; the one
  whose cells a macro makes is a block): every insertion, removal and
  move on each diagram ran, 1995 edits. 1984 typeset with no error, the reading confirmed again, the
  graph the same and every bound pair in its order. The 11 that failed
  are rows and columns in two diagrams of `tikzcd-shown.tex`. One has an
  author's macro that makes arrows (`\iso`); the other has code in
  `execute at end picture` that names cells. The check catches both kinds,
  and the product takes the edit back. Moves in such a diagram are not
  offered where `fixedPlaces` says. Two fixes came from the same run. A
  `to path` through a removed label's coordinate now takes its arrow with
  it. Moves in the `\iso` diagram, which had failed, are now refused.
  Without TeX, every edit of the grid on every diagram (over 1900) keeps
  the graph by cell text, every arrow whole and no blank line. The median
  insertion of a row or column touches at most 12 characters (§3.3
  measured 7 for whole arrows rewritten; the replacements are now
  narrowed). A fuzzer runs three sequences of six random edits on each
  diagram: cell text into empty places, past the grid, moves, insertions,
  removals, clears. Each step is checked the same way.
- **Tests**: `cdedit.test.ts` (each edit on the forms of §1, the corpus
  without TeX, the fuzzer, and with TeX the oracle refusing a wrong edit
  and a bound pair out of order, plus a sample of the corpus's edits and
  move sequences) and `cdtext.ts` (the corpus's diagrams, the graph by
  text, a seeded random source).

### Stage C4's model, as built (2026-12-23)

Arrows, in `packages/tikz/src/cdarrow.ts`, on C3's rule R and layout.
An arrow argument can come from an earlier reading of the same text:
`ownArrow` finds the diagram's own arrow by its span.

- **Draw** (`drawArrow(d, start, target, { loop })`): both places must be
  cells. A relative diagram gets `\arrow[dr]` (or `\ar`, the diagram's
  command) in the start's cell after its last arrow. It goes on a line of
  its own, with their indentation, when the cell's arrows are one to a
  line. An absolute diagram gets `\arrow[from=r-c, to=r-c]` after the
  last arrow, on a line of its own. A mixed diagram counts as relative.
  The same cell twice gives a loop, `loop left` or the side asked.
- **Retarget** (`retargetArrow`): rule R with the target moved and the
  home kept. A target written as a name becomes letters or a place. The
  start's own cell is refused, since a loop is drawn, not dragged to.
- **Restart** (`restartArrow(d, a, start, bound)`): the new start's cell
  is the natural home, and §3.4's steps 3 to 5 place the arrow. In an
  absolute diagram, or for an arrow that writes its start as a place, only
  `from=` changes.
- **Reverse** (`reverseArrow`): the ends are exchanged and the old target
  is the natural home. In an absolute diagram the arrow stays where it is
  and its `from=` and `to=` values change; between two names they swap.
  Every label goes to the other side: an arrow's own `swap` is removed if
  it has one, since that moves them all; otherwise each label is toggled
  (`toggleLabelSide`: its `'`, a `swap` word, or the older `[swap]`).
- **Remove** (`removeArrow`) returns a `Removal`. The arrow goes with the
  blanks and line ends before it, but never the line end of a comment.
  Arrows that end at, or route through, a name its labels give go too. A
  cell of arrows alone that another arrow still ends at keeps `{}`.
- **Shift, bend, keys**: `setArrowShift(d, a, steps | '1.3ex')` writes
  `shift left`, `shift left=2` or `shift right`, a free length on the
  side its sign gives, and nothing at 0. It replaces every shift entry,
  since tikz-cd adds them up; `arrowShift` reads them back.
  `setArrowBend(d, a, degrees)` writes `bend left=40` or `bend right=25`,
  and `arrowBend` reads `bend left` alone as 30. `BEND_STEP` is the 5° the
  handle snaps to. `setArrowKey` sets any other key: one entry, a value
  braced when it needs braces. `replaceEntries` and `dropEntries` never
  take away the bracket of an arrow in the current syntax; the older
  syntax and the short commands lose an empty bracket.
- **Rule R, refined**: entries removed and entries added are written
  together, an added `from=` taking a removed direction's place
  (`\arrow[d]` homed at its target becomes `\arrow[from=u]`, not
  `\arrow[from=u, ]`). A target equal to the home removes every
  direction and `to=` entry, so that an earlier one does not take over.
- **Measured**: without TeX, every draw between two cells, every
  retarget and restart of every arrow to every cell, every reverse and
  removal, and a shift and a bend on every arrow (over 5900 edits). Each
  re-reads with every arrow whole, no blank line, and the graph by cell
  text as asked. With TeX (pdfLaTeX), a draw, a retarget, a restart, a
  reverse and a removal on every second diagram of the corpus, over 80
  edits, all pass the oracle: the edited arrow joins the cells asked for,
  and every other arrow draws as before.
- **Tests**: `cdarrow.test.ts`.

### Stage C5's model, as built (2026-12-23)

Labels and styles, in `packages/tikz/src/cdlabel.ts`. A label is given
by its arrow and its number among the arrow's labels: the bracket's
quoted ones first, then the older syntax's groups.

- **Labels**: `addLabel(d, a, text, { swap, options })` writes
  `"f"` after the bracket's last label, or else after its ends. A text
  with a comma, quote, equals sign or bracket is braced (`quotedText`).
  Options follow as the corpus writes them: one after a blank
  (`"g"' description`), several in braces (`"g" {near end, red}`), and an
  option with `=` braced too (`"f" {pos=0.3}`). The older syntax and the
  short commands get a group, `[swap]{x}`, after their last group. The
  other edits: `setLabelText`; `setLabelSide(d, a, k, right)` with
  `labelSwapped` (the label's own swap against the arrow's);
  `setLabelDescription`; `setLabelPosition(d, a, k, word | number |
  null, { snap })` (the words of `LABEL_POSITIONS`, `pos=` between them,
  nothing at midway; with `snap`, within 0.04 of a word's place is the
  word) and `labelPosition`; `setLabelOption` for any other key;
  `removeLabel`. Before removing, `labelUsers` lists the arrows that end
  at a name the label gives (a 2-cell's ends): the window says what goes,
  or refuses.
- **Pickers**: `arrowParts(d, a)` reads `{ head, tail, line }` from the
  keys of `HEADS`, `TAILS` and `LINES` and from whole names that point at
  the target (`hookrightarrow` is the `hook` tail). It returns null for a
  name the pickers cannot show (`leftarrow`, `Leftrightarrow`, `mapsfrom`
  …). That name stays as text, and a picker then writes nothing.
  `setArrowPart(d, a, group, key)` replaces every part key and whole name
  by the new arrow's keys, line first, then tail, then head (whole names
  set both ends, part keys one). `PART_LIBRARIES` says `squiggly` needs
  `decorations.pathmorphing`, for Apply to add.
- **Colour**: `setArrowColour` writes a bare colour key, which the labels
  take too, and replaces every colour entry, `color=` included.
  `setLabelColour`, `setCellColour` (in `|[…]|`) and `arrowColour` work the
  same way. A list of the document's colour names (`documentColours`)
  lets its own colours count as colours.
- **Crossing over**: `arrowsCrossed(d, a, match)` finds the arrows whose
  drawn paths, with curves sampled, cross this one's in the run.
  `setCrossingOver(d, a, on, crossed)` writes or removes the key and, when
  set, moves the arrow after the last one it crosses in the drawing order.
  In its own cell that is after that arrow. Otherwise it goes to the first
  of these not before that arrow's cell, by rule R: its own cell, the
  target's (current syntax), the last cell with text. In the square
  `A \arrow[dr] & B \arrow[dl] \\ C & D`, the diagonal from A becomes
  `\arrow[from=ul, crossing over]` in D, its target's cell, as the cube
  idiom writes it, and is drawn second. The edit is
  refused when an arrow it would pass ends at a name its labels give.
- **2-cells**: `drawTwoCell(d, a, b, { label })` gives each arrow
  `""{name=p, anchor=center, inner sep=0}`, unless it has a named label,
  which lends its name. New names come from `proposeName`, not among any
  the text gives. `\arrow[Rightarrow, from=p, to=q, shorten <=2pt, shorten
  >=2pt]` (the diagram's command) goes after the later of the two arrows,
  or after the last arrow in an absolute diagram.
- **The diagram's options**: `setDiagramOption(d, key, value)` and
  `diagramOption`. The brackets go with the last option. Separations stay
  with C3's functions.
- **Measured**: without TeX, every arrow of the corpus got a label added
  and each label removed (the arrows a label's name serves left alone),
  put to the right, on the arrow and near its end, and got each picker
  choice, a colour and crossing over: over 2500 edits, each re-read with
  every arrow whole and the graph as asked. With TeX, a 2-cell's arrow
  joins the two names with every arrow confirmed, and crossing over on
  the square's diagonals draws the edited one second with the graph the
  same. On every third diagram, label, side, description, retyping,
  picker and colour edits (over 60) all pass the oracle.
- **A fix to C3**: `boundPairs` and `arrowsCrossed` find the match's
  arrow by its span. With a match made from another reading of the same
  text (as the window's will be), `boundPairs` used to find no paths and
  took every pair with an ink key as bound. That was safe but coarse;
  crossing over's TeX test found it.
- **Tests**: `cdlabel.test.ts`.

### The window's halves of C3 to C5, as built (2026-12-23)

On C2's mode and the models of C3 to C5 (`picture/diagram-edit.ts`,
`diagram-inspector.ts`, the editing part of `diagram-mode.ts`).

- **One edit, one step.** Each gesture, key and Inspector control makes
  one transaction in the source pane: one Undo step in the window, and
  Apply puts the lot in the paper as one Undo step there. The status line
  says what was done ("Cells 1-1 and 2-2 exchanged", "Column 2 removed,
  with 3 arrows") or why not ("An arrow ends at a cell: 3-3 is empty").
  Nothing is edited on the canvas while the whole diagram is shown (the
  status line says so); a shown arrow gets no handles and no controls.
- **The check** (§3.9). An edit of the grid (insert or remove a row or
  column, move or exchange a cell, empty a cell with its arrows, draw,
  retarget, restart, reverse or remove an arrow, a 2-cell) waits until
  the diagram is typeset ("A moment: the diagram is being typeset"), then
  is held to the next run: when TeX stops with an error, or draws another
  graph, the edit is undone and the status line reads "Taken back: …"
  with the reason. Text, labels and styles are not held: their page is
  their check.
- **Tools.** The palette has Select (V), Arrow (A) and Text (T) instead of
  the drawing tools. With a cell or a place selected, typing goes to the
  cell, so V, A and T choose the tools only when the selection is not a
  cell (or after Escape).
- **A cell's text** (C3). A double-click on a cell or a place, Return on
  a selected one, or typing with one selected (the key starts the text)
  opens a field over it holding its TeX; the Text tool opens it with a
  click. Return sets it, Escape leaves it as it was, Tab sets it and goes
  on to the next place (along the row to the grid's last column, then the
  next row's first; Shift+Tab back), leaving the field elsewhere sets it.
  A place past the end of its row, or in the row beyond, gets the
  separators and rows it lacks. Text with unbalanced braces or a bare `&`
  is refused, the reason in the status line. Emptying a cell arrows touch
  leaves `{}`, which keeps them; a cell whose text is in pieces around an
  arrow is edited in the source pane. The Inspector's Text field does the
  same.
- **Rows and columns** (C3). Over the headings, a `+` appears at the edge
  before each row and column: a click inserts an empty one there (the
  arrows across it lengthened). After the last there is none: the place
  beyond is there already and typing in it makes it. The Inspector of a
  selected row or column has Insert Above/Below (Left/Right; not after the
  last) and Remove (not for the only one: the arrows that start or end in
  it go too, and the status line counts them), and its Extra space
  (`\\[…]` below a row, `&[…]` before a column on the first row; empty:
  none).
- **Moving a cell** (C3). Drag a selected cell to another place: an empty
  place moves it, a cell exchanges the two; a dashed box shows where it
  goes and the status line "Move to 2-3" or "Exchange with 2-3". Not
  offered when a shown arrow starts, ends or is written at either place.
- **Separations** (C3). The thin line between two headings is a handle:
  dragged, it sets `column sep` (or `row sep`) of the whole diagram to the
  nearest of tikz-cd's words; with ⌥, free, in em to one decimal (a
  separation written in another unit keeps its unit); with Shift, only
  that gap (`&[…em]` or `\\[…em]`). The Inspector (nothing selected) has
  Row sep, Column sep (a word or a length; empty: the default) and
  Cramped.
- **Arrows** (C4). The Arrow tool: drag from a cell to a cell (a dashed
  line follows); back into the cell it began in after leaving it, a loop
  on the side the pointer left by; to an empty place, nothing. ⌥ + an
  arrow key with a cell selected: an arrow to the nearest cell that way
  along its row or column. A selected arrow (Select tool) has a round
  handle at each end (drag to another cell: its target, or its start,
  moves there) and a diamond at its middle (drag across: a shift in
  tikz-cd's steps of 0.56ex, none at zero; with ⌥, free in ex; with
  Shift, a bend through the pointer in steps of 5°, none at zero). The
  new or changed arrow stays selected. Delete removes it (and any arrow
  that ended at its labels' names); the Inspector has Reverse and Remove,
  and Shift (steps) and Bend (degrees, left positive) fields.
- **Labels** (C5). A selected arrow's labels have a dashed box: drag one
  along the arrow to place it (`near start` and the other words within
  0.04 of their places, `pos=` between); double-click it to type over it.
  A small round control by each flips it to the other side. L types a new
  label at once, `'` flips the first, Return types over the first (a new
  one when there is none). The Inspector: each label's text, side (on its
  left, on its right, on the arrow), position (the words), Remove (not
  while a 2-cell ends at its name), and Add Label.
- **Styles** (C5). The Inspector's Head, Tail and Line pickers write one
  key each (an arrow written by a whole name, `hookrightarrow`, shows as
  its parts and is rewritten as keys when changed; one the pickers cannot
  show has none); Line's `squiggly` adds `decorations.pathmorphing`
  (tikz `librariesNeeded` now counts a diagram's squiggly arrows, so the
  session loads it and Apply adds it). Crossing over (a checkbox, which
  also puts the arrow after those it crosses), Colour (the paper's colour
  names offered; empty: the text's), Line width; a cell's Colour.
- **2-cells** (C5). The Arrow tool from one arrow to another: both get a
  named empty label and a `Rightarrow` joins them, drawn after both.
- **Not done**: the context menu's Insert Row Above/Below, Reverse Arrow
  and the like (the Inspector has them), the keys as rebindable commands
  of the window's menu, the Inspector's Other as editable text, a label's
  colour, `in`/`out`/`looseness` fields, and the cell's grip (a selected
  cell is dragged by its box).
- **Tests**: app `picture-diagram-edit.test.ts` (every edit's text,
  words, selection and refusals; with TeX, seven grid edits in a row each
  typeset and passed by `checkEdit` as the window checks them, and a
  wrong check refused); tikz `cdpackage.test.ts` (squiggly's library);
  `npm run e2e:diagrams` steps grid, taken back, arrows and labels (each
  ends with Apply and one Undo in the main window).

### Stage C6, as built (2026-12-23)

Built ahead of the window halves of C3 to C5, on C2.

- **The command**: Insert → Figures and Tables → Commutative Diagram…
  (`insert.diagram`, no key), below Picture…. It opens a gallery at the
  top of the editor (`renderer/diagram-gallery.ts`): five buttons, each
  with a small drawing, Square, Triangle, Pullback, Exact sequence and
  2-cell, and the note "A new tikz-cd diagram in a picture window. Apply
  puts it at the cursor, in \[ … \] in text, and adds
  \usepackage{tikz-cd} if the paper lacks it." Escape or a click outside
  closes it. A choice opens the picture window as Insert → Picture… does
  (an empty link at the cursor, the same refusals: in a picture already,
  in the preamble), with no `\usepackage{tikz}` added first.
- **The templates** (`picture/diagram-templates.ts`; only the name
  crosses, checked by `checkOpenRequest` against `DIAGRAM_TEMPLATES`, and
  only for a new picture's place): Square `A \arrow[r] \arrow[d] & B
  \arrow[d] \\ C \arrow[r] & D`; Triangle `A \arrow[r] \arrow[dr] & B
  \arrow[d] \\ & C`; Pullback, the square with `\arrow[dr, phantom,
  "\lrcorner", very near start]` in its first cell (P, B, A, C); Exact
  sequence `0 \arrow[r] & A \arrow[r] & B \arrow[r] & C \arrow[r] & 0`;
  2-cell `A \arrow[r, bend left=50, "f", ""{name=U, below}] \arrow[r,
  bend right=50, "g"', ""{name=D}] & B \arrow[Rightarrow, from=U, to=D,
  "\alpha"]`. The design's empty m × n was left out: an empty grid has no
  nodes to read. The window's title is "New diagram — main.tex"; its bar
  reads "A new diagram: Apply puts it at the cursor in the paper (in \[ …
  \] in text, with \usepackage{tikz-cd} if the paper lacks it)," with the
  figure choice of Insert → Picture…; it opens in the diagram mode with the
  first cell's text selected in the source pane, which has the focus, so
  typing replaces it.
- **Before Apply** (core `macros.ts` `packagesLine`, `session.ts`
  `#copyText`): when the picture is a diagram and the main file loads
  neither tikz-cd nor TikZ's `cd` library (packages/tikz `packagesNeeded`,
  `cdpackage.ts`), the job's first line has `\AtBeginDocument{…
  \RequirePackage{tikz-cd} …}`, with the catcodes of `! " ' , - . : ; < =
  > ? `` | saved, set to 12 for the load and restored after, and
  `\usetikzlibrary{babel}` when babel is loaded. A diagram that uses
  amssymb's corners (`\lrcorner` and the like) in a paper with none of
  the packages that give them (amssymb, newtxmath, stix …) loads amssymb
  the same way. Tested through the session on a plain article, French
  babel and German babel (the square), and the pullback.
- **Apply** (`renderer/picture-links.ts`, editor `pane.ts`
  `applyPicture`/`addPicturePackages`, tikz `preambleChanges` with
  `packages`, `usepackageChangeFor`): `\usepackage{tikz-cd}` (and
  `\usepackage{amssymb}`, and `\usetikzlibrary{babel}` with babel) after
  the line loading tikz, else after the last `\usepackage`, in the same
  Undo step as the diagram when it is in the main file, else as a step of
  its own in the main file; the notice says what was added. The diagram
  goes in `\[ … \]`, indented one unit, where the place is text (a
  paragraph, `center`, a list); bare in mathematics (a display, `$ … $`,
  `equation`, `align` and the like) or in a command's argument
  (editor `diagramNeedsDisplay`), and bare after `\centering` when the
  figure is chosen. Core `pictureIn`/`pictureAround` find a `tikzcd` (and
  `\tikzcd … \endtikzcd`), so the session's link is the diagram after
  Apply.
- **Right-click** (main's `a36bd7f`): the editor's Edit Picture already
  takes a diagram through `pictureToLink`; the preview's
  (`picturesOnLine`) and a beamer frame's first picture
  (`firstPictureLine`) now count diagrams too.
- **Not done**: the help page and its pictures (the help's chapter is the
  documentation's) and a step in the packaged test.
- **Tests**: tikz `cdpackage.test.ts`; core `link.test.ts` and the
  session's "a new diagram in a paper without tikz-cd" (with TeX);
  editor `picture-link.test.ts` (the display, the package in one Undo);
  app `picture-links.test.ts`, `picture-model.test.ts` (the open
  request); `npm run e2e:diagrams` step "insert" (the gallery, the window
  on the square, typeset before Apply, applied with the package and the
  display, one Undo).

## 9. Risks and open questions

- **tikz-cd's internals.** `A` reads five internal names of tikz-cd 1.0
  (2021; the same file in TeX Live 2024 and 2025). An older tikz-cd may
  lack them. The macros check for them and say `UNSUPPORTED`; the diagram
  is then a block. Not tested on an older version: the tree has only
  this one.
- **pgf's matrix internals.** `G` and `C` read `\pgf@end@matrix`, pgf's
  list of nodes in cells and its row and column origins (pgf 3.1.11
  here). The same guard.
- **Engines.** The spike ran pdfLaTeX only. Nothing in the three records
  is engine's, but C1 must run the oracle on LuaLaTeX and XeLaTeX.
- **The corpus is the reader's author's.** Seventy-two diagrams written
  to exercise a reader by the hand that wrote the reader. Real diagrams
  will hold forms nobody thought of; `tf picture report` on real sources
  is the remedy (§10, 9).
- **The bound test is coarse.** §3.4's (b) uses boxes, so in a diagram
  with `crossing over` a move may write an arrow away from its start when
  it need not. Never wrong, sometimes more text than needed.
- **`execute at end picture`.** A `to` in TikZ of the author's that runs
  after the arrows would get an `A` record of the last arrow's cell. That
  cell's arrows then fail check 2 and are shown: safe, and rare.
- **Text typed in a cell is TeX.** A `&` or an open brace would break the
  grid; the field refuses to send them (§3.7), and a candidate that fails
  leaves the last good page, as stage 2 has it.
- **A diagram deep in an argument** (`align` with much before it) is
  slower to edit than the table of §6 shows; how much depends on the
  paper.
- **beamer.** Overlays on arrows (`\arrow[r, visible on=<2->]`,
  `\only<2>{\arrow[r]}`) meet stage 8b's slides; not looked at. The tree
  has no beamer.
- **Removing rows and columns, reversing, the pickers, the separations'
  handles** are designed here and were not run.
- Open: whether a row or column should be draggable to another position
  (σ is then a permutation, and §3.4 serves unchanged), and whether
  Arrange → Bring to Front should exist for arrows (it would be §3.4's
  step 3 with the user's order).

## 10. Decisions for the owner

Each with a recommendation; until the owner says otherwise the
recommendations stand.

1. **Whether and when.** Build C1 and C2 after stages 8a and 8b are
   merged, read the report, then decide the rest. Recommended: yes; the
   two cost 6 agent-hours and show most of the risk.
2. **A mode of the picture window**, opened by Edit Picture, not a window
   or a command of its own (§4.1). Recommended.
3. **New arrows in the diagram's own manner**: letters in the start's
   cell in a relative diagram, `from=` and `to=` after the last arrow in
   an absolute one (§3.5). Recommended, over always writing letters.
4. **A cell dropped on a filled cell exchanges the two** (§3.4).
   Recommended, over refusing.
5. **Removing a row or column removes its cells and the arrows that
   touch them**, with no question, as one Undo, and the status line says
   what went (§3.3). Recommended, over asking first.
6. **No free drawing in a diagram**: stage 5's drawing tools are not
   shown in this mode, and TikZ over a diagram (`execute at end picture`)
   stays as the author wrote it (§2.5, §4.3). Recommended for now.
7. **2-cells written with labels of no size on the arrows** (§3.8), the
   form programs write, not the manual's `below`. Recommended: both ends
   are on the arrows whatever their bend.
8. **Insert → Commutative Diagram…** by that name, with the five
   templates; `\[ … \]` round it in text; `\usepackage{tikz-cd}`, and
   `\usetikzlibrary{babel}` in a paper with babel, added on Apply in the
   same Undo (§5). Recommended.
9. **Real diagrams.** May a stage fetch the sources of a handful of
   public papers that use tikz-cd (arXiv) and run `tf picture report` on
   them, reporting counts only? Recommended: yes, in C1. Without it the
   reader is measured only on diagrams made up for it.
10. **The older syntax is never converted unasked** (§3.3). Recommended;
    a Convert to Current Syntax command could come later if wanted.

## Appendix A. The macro additions

As the spike ran them, against `packages/tikz/tex/tfcapture.tex` of main
(`48051b2`). A count of statement levels and a switch:

```tex
\tf@newif\iftf@arr{arr}
\newcount\tf@lvl
```

`\tikz@@command@path` and `\tf@E` (replacing the two lines that define
them), and `A`:

```tex
\gdef\tikz@@command@path{\iftf@on\tf@ev{S \tf@sline}\tf@firsttrue
  \global\advance\tf@lvl1 \tf@arrfalse
  \ifnum\tf@lvl=1 \ifnum\tf@depth=1 \ifdefined\tikzcd@currentrow\tf@arrtrue\fi\fi\fi
  \fi\tf@o@@cpath}
\gdef\tf@E{\tf@ev{E \the\inputlineno}\global\advance\tf@lvl-1 }
\gdef\tf@tee{t}
\gdef\tf@A{\tf@ev{A \tikzcd@currentrow\space\tikzcd@currentcolumn\space\tikzcd@lineno
  |\tikzcd@ar@start|\tikzcd@ar@target|\tikzcd@startanchor|\tikzcd@endanchor}}
```

One line more in `\tf@op`, after its `\iftf@first` line:

```tex
  \iftf@arr\ifnum\tf@lvl=1 \expandafter\ifx\tf@tee\pgf@let@token\tf@arrfalse\tf@A\fi\fi\fi
```

(This line breaks pgfplots' axes, whose paths let `\pgf@let@token` to
`\fi`; as built it is `\iftf@arr\tf@att\fi`, §8 "Stage C1, as built".)

`G` and `C`, before "what reaches the driver":

```tex
\global\let\tf@o@endm\pgf@end@matrix
\gdef\pgf@end@matrix{\tf@o@endm\iftf@on\tf@grid\fi}
\gdef\tf@grid{\ifx\pgf@matrix@node@list\pgfutil@empty\else\tf@grid@\fi}
\gdef\tf@grid@{\begingroup
  \edef\tf@keep{\global\pgf@x=\the\pgf@x\relax\global\pgf@y=\the\pgf@y\relax}%
  \pgftransformreset
  \def\tf@gx{}\def\tf@gy{}%
  \count@=0 \loop\ifnum\count@<\pgf@matrix@numberofcolumns \advance\count@1
    \edef\tf@gx{\tf@gx\space\csname pgf@matrix@minx\the\count@\endcsname}\repeat
  \count@=0 \loop\ifnum\count@<\pgfmatrixcurrentrow \advance\count@1
    \edef\tf@gy{\tf@gy\space\csname pgf@matrix@miny\the\count@\endcsname}\repeat
  \begingroup\pgfutil@selectfont
    \xdef\tf@em{\the\dimexpr1em\relax\space\the\dimexpr1ex\relax}\endgroup
  \pgf@process{\pgfpointanchor{\pgf@matrix@par@name}{text}}%
  \tf@ev{G \pgf@matrix@par@name|\the\pgfmatrixcurrentrow\space
    \the\pgf@matrix@numberofcolumns\space\the\pgf@x\space\the\pgf@y|\tf@gx|\tf@gy|\tf@em}%
  \pgfutil@for\tf@cn:=\pgf@matrix@node@list\do{\ifx\tf@cn\pgfutil@empty\else\tf@cell\fi}%
  \tf@keep
  \endgroup}
\gdef\tf@cell{\begingroup
  \edef\tf@sh{\csname pgf@sh@ns@\tf@cn\endcsname}%
  \gdef\tf@acc{}%
  \def\tf@a##1{\ifcsname pgf@anchor@\tf@sh @##1\endcsname
    \pgf@process{\pgfpointanchor{\tf@cn}{##1}}%
    \xdef\tf@acc{\tf@acc;##1=\the\pgf@x,\the\pgf@y}\fi}%
  \tf@a{center}\tf@a{north}\tf@a{south}\tf@a{east}\tf@a{west}%
  \tf@a{north east}\tf@a{north west}\tf@a{south east}\tf@a{south west}\tf@a{text}\tf@a{base}%
  \tf@ev{C \tf@cn|\csname pgf@matrix@node@location@\tf@cn\endcsname|\tf@sh|\tf@acc}%
  \endgroup}
```

Notes for C1. The font is selected again for the em: inside a picture pgf
sets the null font, and `1em` is 0 pt there (*measured*). The checks that
the internal names exist, and the `UNSUPPORTED` lines when they do not,
are not in the spike's text. `\tf@lvl` must come back to 0 at each
picture's start. The text above, taken from this page into the macro
file, gave §2.3's counts again.
