# 22. A picture editor for TikZ (design)

A window of its own in which a `tikzpicture` of a paper is edited by hand:
selection and handles, a pen, shapes, nodes, edges, a style panel. It reads
the picture from the paper's source and writes the result back as TikZ, as a
small change to that source. What the window shows is the picture as TeX
typesets it, in the paper, at its place.

Status: a design, not built. Four spikes (`spikes/tikz-editor/`, 2026-12-22)
tested the claims it rests on; §1.4, §2.6 and §4.3 say what they showed, and
`15-verified-findings.md` §7.9 has the figures. The questions for the owner
are in §9.

A mockup of the window is `docs/mockups/tikz-editor.html`: the layout, the
tools, the three linked views (canvas, structure, source), the kinds of
handle, a change written into the source as it is dragged, and the states of
§1.6, §2.5 and §4.2. Its picture is an imitation drawn by a script; in the
product it is TeX's page.

The two hard parts are reading (§1) and writing back (§2). The rest follows
patterns the application already has: a child window with its own preload
(the bibliography panel), a second kind of session (`21-graphics-files.md`),
a second engine over the main run's world (`19-tikz-externalisation.md`).

## 0. Words

**Picture.** One `tikzpicture` environment (later also `\tikz …;`).
**Item.** One thing at the top level of a picture or of a `scope`: a path
statement (`\draw … ;`, `\node … ;`), a scope, or anything else (a
`\foreach`, a macro of the author's, `\tikzset`, another environment).
**Working copy.** The picture's text as the picture window has it: the
paper's text of the picture plus the edits not yet applied.
**Link.** The range of the paper's buffer that the picture occupies, kept by
the project window and moved with every change to the buffer.
**Capture.** What the instrumented run reports about the picture (§1.3).
**Frame.** The transformation in force at a point of the picture: pgf's
matrix and shift, and TikZ's x and y vectors.
**Canvas.** The picture's own coordinate system, in TeX points, y upwards,
before pgf's box is shifted onto the page.
**Confirmed.** Said of an item the parser read whole and the run agrees
with (§1.5).

## 1. Reading a picture

A picture is a TeX program. `(a) -- ($(a)!.5!(b)$)` cannot be placed without
knowing where `a` is; where `a` is depends on its text's width in the
document's font, on `node distance`, on a style defined three files away. A
reader that does not run TeX has to reimplement PGF. A reader that only runs
TeX gets shapes with no link to the source. So the three approaches:

### 1.1 The approaches

**(i) A parser alone.** A grammar for a subset of TikZ gives a tree with
source spans. It is exact about text and knows nothing about geometry beyond
literal numbers in an untransformed picture: not a node's size, not a
`positioning` placement, not a style's effect, not `\foreach`, not a macro.
An editor built on it either shows its own approximation (then it is not
what the paper shows) or refuses most real pictures. It also cannot know
when it is wrong: `\draw (a) \mystep (b);` parses as nonsense or as
something else, silently.

**(ii) Instrumenting PGF alone.** Wrappers at the `\pgfsys@` layer, or
around PGF's and TikZ's own macros, report everything resolved: every path
in canvas coordinates, every node's anchors and text box, every
transformation. It is exact about geometry for every construct, libraries
and loops included, because TeX does the work. It has no source spans: it
knows that a path was drawn, not which characters to change to move it, and
the driver layer does not even know where one statement ends and the next
begins.

**(iii) Both, matched and cross-checked.** The parser gives structure and
spans; the run gives positions; they are matched item by item; and the run
*checks* the parse. This is the recommendation.

The reason to prefer (iii) is the check, more than the union. The parse
predicts, for a statement it believes it understood, the sequence of tokens
TikZ's own path dispatcher will look at and the canvas position of every
coordinate written as plain numbers. The run reports both. Where they agree
the editor may change that statement's numbers and knows what will happen.
Where they do not, it does not touch it. The editor is therefore never wrong
about what it edits by hand; the open question is only how much of a given
picture it may edit, and that is measurable (§1.6).

### 1.2 The parser

A lossless concrete syntax tree: every byte of the picture belongs to
exactly one leaf, comments and blanks included, and printing the tree gives
the text back. It never fails: what it does not know is an opaque item.

It reads, with spans for each part:

- the environment and its options; `scope` environments, nested;
- path statements (`\path`, `\draw`, `\fill`, `\filldraw`, `\clip`,
  `\shade`, `\node`, `\coordinate`), to the `;` outside braces, brackets and
  parentheses;
- inside a statement: option lists (keys and values, split at commas outside
  groups); coordinates (`(x,y)` with or without units, `(a:r)`, `(name)`,
  `(name.anchor)`, `+` and `++`, `$…$`, `|-`, `-|`, and "other"); the
  operations `--`, `-|`, `|-`, `.. controls … ..`, `rectangle`, `grid`,
  `circle`, `ellipse`, `arc`, `to`, `edge`, `cycle`, `node`, `coordinate`,
  with a node's options, name, `at` and text;
- an item it does not know, as one opaque item: `\foreach` with its body,
  a command with the groups written after it, another environment.

An operation outside the subset (`plot`, `pic`, `child`, `let`, `decorate
{…}`, a macro in a path) makes that statement opaque from that operation on;
the statement keeps its item and its span.

The grammar grows by evidence: an operation is added when the corpus (§7)
shows it and its prediction rule (§1.5) can be written.

### 1.3 The instrumented run

The picture is typeset by TeXforge's own engine with wrappers round
seventeen macros of PGF and TikZ. None changes what is typeset; each writes
a record, one per line, to a file that only the picture session reads:

| Record | From the wrapper of | Says |
| --- | --- | --- |
| `S`, `E` | `\tikz@command@path`, `\tikz@@command@path`; `\aftergroup` | a path statement begins (with the line TeX was on) and ends: exact nesting, so an `edge` or a picture inside a node is a child |
| `O` | `\tikz@handle`, TikZ's dispatcher | the token it is about to act on; the point the path has reached, on the canvas; the frame |
| `P` | `\tikz@finish` | the path as built, before decoration and before arrows shorten it (a node's background path too) |
| `N` | `\pgfmultipartnode` | a node: name (one is lent to an unnamed node), shape, the anchor it was placed by, its text box, its matrix, eleven anchors on the canvas |
| `I`, `U` | `\pgfsyssoftpath@invokecurrentpath`; `\pgfsys@stroke`, `fill`, `fillstroke`, `clipnext`, `discardpath` | every path handed to the driver, and its use: what is really drawn, in opaque items too |
| `T`, scopes, `H` | `\pgfsys@transformcm`, `beginscope`, `endscope`, `hboxsynced` | low-level transformations and text boxes, for the few things PGF places below its own matrix |
| `M` | `\tfmark` | item *i* of the job's text begins (§1.4) |
| `BBOX`, `BOX` | `\pgfpicture`, `\pgfsys@typesetpicturebox` | the picture's bounding box on the canvas and the box put into the paper |

At the end the same wrapper ships a copy of the picture's box as a page of
exactly its size, past the output routine and LaTeX's shipout hooks
(`\tex_shipout:D`), and leaves the original in the paper's flow. That page
is the picture the window shows.

The host does all arithmetic. TeX only writes registers and `\meaning`s.

The one thing the wrappers add to PGF's own state is the name lent to an
unnamed node, so that its anchors can be asked for. With `remember picture`
PGF would write that name's position into the `.aux`; the file is the
picture session's own overlay, which nothing else reads.

**Which picture.** The session marks the one picture with a token,
`\tfthis`, written before its `\begin` on the same line of the text it
serves the engine; no line of the paper moves. The job's first line defines
`\tfthis` to read the macro file there and then, in a group, with the
catcodes it needs and no end-of-line character; every definition in the file
is global. So nothing is added to the preamble, no hook of the document is
used, the document may be plain TeX, and a picture inside a float or at
`\footnotesize` gets the macros where it is.

**Version.** The wrappers name internals of pgf 3.1.11. The product's macro
file is to check, before it wraps anything, that each of the seventeen is
defined with the parameter text it expects, and to write `UNSUPPORTED` with
the name otherwise (the spike's file does not); the window then opens the
picture as one block (§1.6). TeX Live's yearly pgf is checked by a test
(§7).

### 1.4 Matching, and what the spikes showed

A statement's records must be tied to its item. Two ways were tried; both
leave every statement's own text alone.

- **Lines.** The job's text is the working copy with a line break added
  before any item that does not start a line, so that the line in an `S`
  record names one item. Only blanks are added, between items, where TikZ
  ignores them.
- **Marks.** The job's text is the working copy with `\tfmark{i}` before
  item *i*. A picture that TeX reads as part of a macro's argument (a
  beamer frame, `\resizebox{…}{!}{…}`) reports one line for all its
  statements, so only marks work there. Marks also keep every line of the
  paper where it is, so TeX's own error messages name the paper's lines.

The design uses marks, and keeps the line in each record for attribution
inside opaque items. On opening, the picture is typeset once as written and
once marked; if the two pages' content differs the picture is opened as one
block. (It did not differ in any spike.)

What the spikes showed (`spikes/tikz-editor/README.md` for the commands;
TeXforge's pdfTeX, the built-in tree's pgf 3.1.11, a made-up two-page paper
with four pictures):

- Of 33 items, 28 were read whole and confirmed. The 5 others (two calls of
  the paper's own macro, a `\foreach`, a `plot`, a `matrix`) were attributed
  to their items with what the run says they made.
- 28 of 46 path points were coordinates of plain numbers, confirmed to
  0.02 pt: among them two inside `[shift={(1,2)}, rotate=20]` and three one
  scope deeper under `[xshift=3cm, scale=0.5]`, all in a picture with
  `x=8mm, y=8mm`. The other 18 follow a node, an anchor or a `calc`
  expression and came back resolved.
- Every node came back with centre, anchors and text box: named, unnamed,
  placed by `right=of`, made by `to … node`, inside an `edge`.
- With the capture macros the paper's own pages are byte for byte what they
  are without them, except for the name pdfTeX gives a font resource when
  the picture's page is the first to use that font.
- The picture's page puts the canvas origin where the capture's box says, to
  0.0005 bp.
- Marks: in `\resizebox`'s argument all ten statements reported one line;
  with marks each item was followed by exactly its statement, and the page
  was byte-identical to the unmarked one.
- Two facts for the build: a file being written cannot be read until it is
  closed (the macros open the capture file as the picture begins and close
  it before the page is shipped); `\inputlineno` at `\begin{tikzpicture}`
  may already be the next line (TikZ looks ahead for `[`).

### 1.5 The check

For a statement the parser read whole:

1. **Tokens.** From the command and its operations the parse predicts the
   tokens the dispatcher will act on: `\draw[…]` gives `[ [`, a coordinate
   `(`, a relative one `+`, `--` and `-|` give `-`, `|-` gives `|`,
   `.. controls` gives `.`, `rectangle` `r`, `node` `n`, `to` `t`, and so
   on, ending with `;`. The run's `O` records, with what TikZ reads inside a
   `to` path or an `edge` left out, must be the same sequence. A macro in
   the path, a `\foreach` on the path, an abbreviation the parser misread,
   all show as a different sequence.
2. **Nodes.** The statement's `node` and `coordinate` parts, in order, must
   be as many as its `N` records.
3. **Numbers.** For each coordinate written as plain numbers the parse
   computes a canvas position from the frame in that operation's record
   (and, for `+` and `++`, from the point before). It must be the position
   the next record reports, to 0.02 pt.

A statement that passes 1 and 2 is **confirmed**. Each of its coordinates
that passes 3 is **draggable**. A coordinate that is a node, an anchor, a
`calc` expression or a macro is shown where TeX put it and **follows**: it
moves when what it names moves, and may be detached (rewritten as numbers at
its resolved place) on request.

### 1.6 What a user can expect of a picture they did not make here

Every picture is shown exactly, since TeX draws it. What differs is how much
of it answers to the tools:

| An item is | When | In the window |
| --- | --- | --- |
| **editable** | confirmed | every tool applies; its points, controls, nodes and options have handles and fields |
| **shown** | opaque to the parser, or the check failed | drawn; selected as a whole (its outline is what the run says it drew); the Inspector says why, in one line; its text is edited in the source pane; it can be deleted, duplicated, reordered, and (later, §5) moved or turned as a block by wrapping it in a `scope`, which never changes its own text |
| **a block** | the whole picture: `UNSUPPORTED`, or the marked page differed | the picture and the source pane, live; no handles |

A `\foreach` is one shown item; each thing it draws is hit-tested and
selects the loop. A statement can be editable while some of its points
follow (hollow handles). Nothing is ever dropped, normalised or reordered
because the editor did not understand it: an opaque item is a span of the
working copy that no edit function is given.

A picture can be linked only if its text is in a buffer at the place it is
typeset. One made by a macro of the author's (`\newcommand{\fig}{\begin{
tikzpicture}…}`) is edited where the macro is defined, as a picture typeset
alone (§3.3), or not at all when it takes arguments.

From the spike's four pictures, as a first indication only: plain paths and
node-and-edge diagrams written statement by statement are editable almost
entirely; a picture that leans on its author's macros and loops is editable
where it is written out and shown elsewhere; `plot`, `matrix`, decorations'
*effects* and library pictures (pgfplots, tikz-cd, circuitikz) are shown.
Stage 1 of the plan (§8) replaces this indication with counts over a corpus
before any window is built.

## 2. Writing back

### 2.1 The text is the model

The working copy is text, and the tree is always parsed from it; nothing is
kept that the text does not say. An edit is a function from an intent (move
this point to there; set this option) and the current tree and capture to a
list of replacements of spans. Untouched bytes are never produced again, so
formatting, comments and macros stay by construction, and the diff is as
small as the spans.

In the window the working copy is a CodeMirror state (the source pane, §3).
A gesture on the canvas dispatches its replacements as one transaction. Undo
and redo are that state's history; typing in the source pane and dragging on
the canvas are the same kind of change.

### 2.2 Movements

A canvas movement is turned into the coordinate's own numbers through the
frame the run reported for that operation, so a point inside rotated, scaled
or shifted scopes, or under `x=8mm`, gets numbers in its own system:

- `(x,y)` bare: the canvas point through the inverse of pgf's matrix, then
  of the x and y vectors. With units: each number in its own unit.
- `(a:r)`: angle and radius, the form kept.
- `+(…)`, `++(…)`: the difference from the point before. Moving such a point
  alone means the next relative point is rewritten too, so that it stays;
  moving "the rest of the path with it" (a modifier) rewrites one.
- A node with `at (…)`: that coordinate. A node placed by the `positioning`
  library (`right=of a`): dragged along its direction, the distance is
  written (`right=27.3mm of a`), the key and its `of a` kept; dragged
  freely, the editor offers `at` in place of the key.
- A point that follows: not moved by itself; detaching it is a command.

**Precision.** A number is written with the fewest decimals whose step moves
less than 0.3 pt on the canvas: two in centimetres, one in millimetres or
points. Snapping (§5) lands on round values, so most written numbers are
short. A coordinate keeps its unit, and a bare number stays bare.

### 2.3 New elements

Written as a person would write them, in the picture's own manner (its
indentation, its spacing after commas, bare numbers or units, read from the
items already there):

- a statement per path, on a line of its own, after the last item of the
  scope it was drawn in;
- `--`, `.. controls (c1) and (c2) ..`, `-- cycle`; `rectangle`; `circle
  [radius=r]`, `ellipse [x radius=a, y radius=b]`;
- a path that starts or ends on a node names it: `(a) -- (b)`,
  `(a.east) -- (b.west)`; relative steps (`++`) where the tool was used so
  (a constrained segment, the "relative" modifier);
- a node gets a name when something refers to it, proposed from its text
  (`idle`), else `n1`, `n2`; it can be renamed, with its references;
- options in one bracket after the command, colour first, then line, arrow
  tips, the rest;
- a style used twice is offered as a named style, written into the
  picture's own options (`[state/.style={…}]`) by default, or, when the
  user says so, into the preamble's `\tikzset`;
- a library a tool needs (`arrows.meta`, `shapes.geometric`, `positioning`,
  `calc`, `backgrounds`, …) is added to the preamble's `\usetikzlibrary`
  when the edit is applied, as Insert adds a `\usepackage` today. Until
  then the session loads it in the job, at the picture, so the working copy
  typesets.

### 2.4 Into the paper

- **Apply** replaces the link's range in the paper's buffer with the working
  copy, as one transaction with its history isolated: one Undo in the main
  window brings the old picture back. A preamble change for a library is in
  the same transaction when it is in the same file, else in a second one.
  The window stays open and the applied text becomes its base. **Apply and
  Close** closes it.
- **A new picture** (Insert → Picture…): the window opens empty; Apply
  inserts the environment at the place the cursor was, on lines of its own
  at that place's indentation, as Insert writes a block construct.
- **A file.** Save as Figure File… writes the working copy to a `.tikz`
  file in the project (main's file operations: inside the project, a name
  by the file-name rules, never over a file unasked) and replaces the link's
  range with `\input{…}`. A picture that already is such a file is linked
  to the file's buffer; Apply changes that buffer, opened as a tab if it
  was not, and the user saves it as any file.
- **Revert** drops the unapplied edits. **Close** with unapplied edits
  asks: Apply, Discard, Cancel.

Nothing is written to disk by Apply: it changes a buffer, and saving is the
main window's business as before.

### 2.5 The source changes in the main window while the picture is open

The project window keeps the link as a range mapped through every change to
the buffer (as an insertion's fields are). A change outside the range moves
it and nothing else happens. A change inside it is sent to the picture
window, which holds its unapplied edits as a change set against the base:

- **no unapplied edits:** the window takes the new text. Typing in the
  paper's source redraws the picture in the window;
- **unapplied edits that the change does not touch:** the two are composed
  (the edits mapped over the change), a line says so, and work goes on;
- **they overlap:** the window stops applying and asks: Keep Mine (Apply
  will replace the range), Take the Paper's, or look at both in the source
  pane;
- **the range is gone** (the picture deleted, the file closed): the window
  says so and offers Insert at Cursor, Save as Figure File…, Discard.

An Apply carries the base it was made from; the project window refuses one
whose base is not the range's current text, and the cases above are then
gone through first.

### 2.6 What the spike showed

Nine edits made this way, written back, typeset again and checked against
the second run (`roundtrip.ts`, 23 checks, all pass): a Bézier control
point; a node placed with `at`, where the arrow starting at its anchor
followed with its source untouched; a corner in the rotated scope
(`(2,1)` became `(2.5,0.82)` for 12 pt to the right on the page); a point
two scopes deep; a `++` point moved alone, the next `+` point rewritten to
stay; a node's text, after which TeX placed the nodes relative to it again;
`right=of idle` dragged to `right=27.3mm of idle`; a new statement; a
colour and an added option. Each replaced at most 16 characters, in one to
four spans (the new statement is an insertion), and nothing else; every
point and node the edit did not mean to move was within 0.01 pt of where
it had been.

## 3. The window

### 3.1 Opening and closing

- **Edit → Edit Picture** with the cursor in a `tikzpicture` (found by a
  scan of the buffer, `packages/tikz` `picturesIn`); the same command in
  the editor's context menu, and in the preview's, where the click's
  inverse search gives the source position. **Insert → Picture…** for a new
  one.
- One picture window per project window in the first version. Asking for
  another picture while one is open with unapplied edits asks first.
- An ordinary resizable window, not always on top, its bounds remembered,
  closed with its project window. Its title names the picture (its
  `\label`, else its line) and the file. While it has the keyboard the
  application menu is the picture window's own (File: Apply, Apply and
  Close, Revert; Edit; Object; View; Window; Help), swapped by main on
  focus.
- The link's range is tinted in the main window's editor while the picture
  is open, with the unapplied state in the gutter.

### 3.2 Security

No change to the model of `11-app-shell.md` §3.

- The window is sandboxed and context-isolated, without Node, with its own
  minimal preload (`preload/picture-preload.ts`) and page
  (`texforge://app/picture.html`), under the same Content-Security-Policy:
  no inline style or script, no network, `wasm-unsafe-eval` for MuPDF only.
- Its IPC is main's, checked against the picture window itself and its
  parent, as the bibliography panel's is (`#fromSender`). Main accepts from
  it: the working copy on Apply (a string, at most 1 MiB, with the base's
  identity, which must be the link's), library names from a fixed list, a
  file name for Save as Figure File… (main's file-name rules, inside the
  project), and window matters (close, reveal the source). Main tells the
  project window what to change; the project window's editor makes the
  transaction.
- Its session reaches the core over a `MessagePort` main creates, as every
  session's does. Main, not the window, tells the core which session is the
  parent, so a picture window cannot name another project's session.
- **No new permission.** The picture session reads the main session's world
  and has its settings: its shell-escape level and grant, its access to
  files outside the project. It writes nothing but its own overlay, in
  memory. Nothing is fetched.
- The capture is data from a document: names and numbers a hostile picture
  can choose. Its reader takes fixed record shapes, caps lengths and counts,
  rejects what does not parse, and is fuzzed (§7). Text from the document
  reaches the page as text nodes and CodeMirror content only; the picture is
  a bitmap.

### 3.3 What the picture is typeset with

By a **picture session** in the core (`core/src/picture/`), a session kind
of its own as the graphics session is, derived from the project window's
TeX session:

- **The world** is the main session's: its buffers at their versions
  (unsaved text included), the project folder as it has read it, the files
  outside it, the trees, the generation (so `\ref` in a node is the paper's
  number). One range differs: the link's, which holds the working copy with
  its marks. A figure job is given its world the same way
  (`19-tikz-externalisation.md` §3).
- **The job** is the paper's own main file, read through a first line that
  defines `\tfthis` (§1.3), with the paper's engine and format. So the
  preamble, the libraries, the author's macros, a style set in the body
  before the picture, the font size and `\linewidth` at its place are the
  paper's. The spike's third picture uses a style, a length and a macro
  defined in the body, inside `center` at `\footnotesize`.
- **The run** goes from a checkpoint to the picture's page and stops: the
  rest of the document is not read. The session keeps checkpoints of its
  own at the preamble's end and at the line boundary before the picture (a
  `line` checkpoint, `06-checkpoints.md` §5); an edit of the working copy
  restores the second.
  Externalisation is turned off for the marked picture, so it is typeset,
  not included.
- **A change in the main window before the picture** invalidates the
  session's later checkpoints, as in any session. It runs again up to the
  picture when the picture window is next looked at, or after a pause, not
  per key (as figure jobs wait, `19` §4.2).
- **Alone.** A `.tikz` file that no open document reads, or a picture the
  user asks to see so, is typeset in a made document: the project's main
  preamble, or a default one, then the picture. Faster to open, and not
  what a paper shows; the window says which it is.
- **Not in the first version:** ConTeXt, the dvips route. LuaLaTeX and
  XeLaTeX need the page-size primitives by their names and are in it.

Opening costs a run from boot to the picture: about 0.2 to 0.3 s for the
spike's paper; for a long document its pages before the picture (about 2 ms a
light page with pdfLaTeX, 8.5 ms with LuaLaTeX, `15` §1; a 300-page book with
hyperref settles in 8 s from cold, `15` §7.8). Until the first capture arrives
the window shows the picture cut from the main preview's page (the hover
preview's crop), without handles. Starting from the main session's own
checkpoint instead of from boot would make opening immediate; §8 has it as a
later stage, since the first version does not need it for papers.

## 4. Drawing and interaction

### 4.1 The canvas

Three layers over one coordinate system:

1. **The picture**: the page the session ships, drawn by MuPDF in the
   preview's raster workers into a 2D canvas the CPU draws (the trap in the
   code map about bitmaps applies). It is vector data: zooming draws it
   again at the new scale, sharp at any size, with no TeX run.
2. **The overlay**: SVG, drawn from the capture: selection outlines (the
   paths the run reports), handles at resolved points, node boxes and
   anchors, guides, the grid, the rulers' ticks. It holds no picture
   content.
3. **Fields**: an editor over a node's text box while its text is edited.

A canvas point (x, y) in pt is on screen at (ox + (x − x0)·z,
oy + (y0 − y)·z), with z in pixels per point. The page is exactly the
picture's box, and its origin is where the capture's box says
(the spike: 0.0005 bp), so the layers agree without calibration. The view
holds the canvas origin still, not the page's corner: when an edit grows the
bounding box, nothing jumps.

### 4.2 A gesture

While a handle is dragged:

- the overlay moves the dragged thing's outline at once, every frame, from
  the capture's geometry and the pointer's offset. This is a prediction of
  the one thing dragged, drawn as an outline, never as the picture;
- the working copy with the edit so far goes to the session, one run in
  flight at a time, the newest text next. Each page that comes back
  replaces the picture, and its capture replaces the overlay's geometry.
  What depends on the dragged thing (an edge to a moved node, a node placed
  relative to it, a label) is moved by TeX, at TeX's rate;
- at the end of the gesture the edit is one transaction on the working
  copy; the run for that text is the truth the overlay then snaps to.

A run with a TeX error (an unbalanced `$` while a node's text is typed)
leaves the last good picture, marked stale as the preview marks pages; the
error shows in the status line and at its line in the source pane; handles
stay those of the last good capture.

A node's text and mathematics are typeset by TeX in every run, in the
paper's fonts. Editing a text is typing in a field laid over its text box;
each key is a run, as each key in the main editor is.

### 4.3 How long

Measured in the spike, pdfLaTeX, capture on, medians of nine:

| Picture | The picture alone |
| --- | --- |
| 10 statements, paths | 11 ms |
| 10 statements, 8 nodes, `to` paths, mathematics | 39 ms |
| scopes, a loop of five nodes, `calc` | 23 ms |
| a decoration, a plot of 30 samples, a matrix | 34 ms |

To this add what `15` has measured: a restore, 5 to 16 ms (none when a
standby instance is ready); drawing the page, 1 to 5 ms; the trip and the
swap, about 9 ms in the application. So a change reaches the screen in
about 20 to 70 ms for pictures of this size: 15 to 40 true pictures a second
during a drag, under an overlay at the display's rate. The instrumentation
itself is within the noise of a run (the whole paper: 264 to 276 ms without
it, 261 to 284 ms with).

For comparison, a key typed inside one of these pictures in the main
window today reaches its page in 60 to 77 ms when the page holds three
pictures and text, and 18.5 ms when the picture is nearly alone on its page
(the real session, `keys.ts --find`): the picture's own page, shipped as the
picture ends, is the faster case.

It grows with the picture. A hundred nodes with mathematics is some hundreds
of milliseconds; a pgfplots axis about 270 ms by itself. The overlay keeps
the hand's movement immediate; the picture follows. A picture inside a macro
argument (a beamer frame) has no checkpoint inside the argument, so each run
also costs the argument's other content.

## 5. The tools

How each maps to TikZ, and when. **1** is the first version (§8, stages 1
to 5); **later** is after it.

| Tool | Writes | When |
| --- | --- | --- |
| Selection (V): click, marquee, move, nudge, duplicate, delete, order | coordinates (§2.2); a statement moved in the source for order | 1 |
| Direct selection (A): points and control points of a path | the coordinates of `--` and `.. controls ..`; corner to smooth turns `--` into a curve | 1 |
| Pen (P): click a corner, drag a smooth point, close | one `\draw` with `--`, `.. controls ..`, `-- cycle` | 1 |
| Line and arrow (\\) | `\draw[->] (a) -- (b);`; tips from `arrows.meta` when one of its tips is chosen, plain `->` otherwise | 1 |
| Rectangle (M), ellipse and circle (L) | `rectangle`; `circle [radius=]`, `ellipse [x radius=, y radius=]` | 1 |
| Node (T): text and mathematics, a shape round it | `\node[…] (name) at (x,y) {…};`; its text edited in place | 1 |
| Edge (C): from node to node, snapping to anchors | `(a) -- (b)`, `(a.east) -- (b.west)`, `-|`, `|-`, `to[bend left=…]`, `to[out=…, in=…]`; a label as `node[above] {…}` on it | 1: straight, `-|`, `|-`, bend. Later: handles for `in`/`out`/`looseness`, `edge` lists |
| Hand (H), zoom (Z), fit | nothing | 1 |
| Grid, snap to grid, to points and anchors; rulers | nothing (the view's); Insert Grid writes `\draw[help lines] … grid …;` | 1 |
| Smart guides (alignment with other things while dragging) | nothing | later |
| Align and distribute | coordinates of `at`; nodes placed relatively are left alone and said so | 1 |
| Group, ungroup | `\begin{scope} … \end{scope}` round the items; ungroup removes a scope without options | 1 |
| Style panel: stroke and fill colour, line width, dash, opacity, rounded corners, arrow tips; a node's shape, inner sep, font size, anchor | the keys in the statement's bracket: a value replaced where the key is, a key added, a key removed | 1 |
| Colours | `xcolor` names, the document's own (`\definecolor`, `\colorlet` found in the preamble), mixes `ink!40`, `ink!40!white`; a new colour as `\definecolor` on Apply | 1 |
| Named styles: list, apply, make from a selection | `name/.style={…}` in the picture's options or `\tikzset` (§2.3) | 1: list and apply. Later: make, edit |
| Rotate, scale, slant, with handles | on one statement: `rotate around={θ:(c)}`, `scale`, `xslant`; on a group: its scope's options; "into the numbers" as a choice | later |
| Moving a shown item as a block | a `scope` with `shift`, `rotate` round the item, its text untouched | later |
| Polygon, star | nodes of `shapes.geometric`: `regular polygon, regular polygon sides=n`, `star, star points=n` | later |
| Layers | `pgfonlayer`, with `\pgfdeclarelayer` and `\pgfsetlayers` | later |
| Clipping | `\clip` as the first statement of a scope | later |
| Shadings, patterns, decorations in the style panel | `top color`/`bottom color`, `pattern=`, `decorate, decoration={…}` | later |
| Repeat (step and repeat) | `\foreach \i in {0,…,n} …` with `shift` | later |
| Matrix of nodes | `\matrix [matrix of nodes] {… & … \\};` with a cell editor | later |
| Plot of a function | `\draw[domain=a:b, samples=n] plot (\x, {f(\x)});` from a dialog | later |
| Undo, redo | the working copy's history | 1 |
| The source pane | the working copy itself, with LaTeX colours; a selection on the canvas selects its text, and the cursor in the text selects on the canvas | 1 |
| Structure list | the items as a tree (scopes as groups), with editable, shown, follows; order by dragging | 1 |

Keys follow the drawing programs where TeXforge's own keys allow: the tool
letters above while the canvas has the keyboard, Space to pan, ⌘+ ⌘− ⌘0
zoom, arrows to nudge by the grid's step, ⌘G and ⇧⌘G, ⌘] and ⌘[ for
order, ⌘D to duplicate, ⌘S Apply, ⌘↩ Apply and Close, Escape to end a
gesture. They are registry commands of the picture window, rebindable as
the others are.

Not planned: boolean operations on paths, freehand smoothing, raster
effects, importing SVG. pgfplots, tikz-cd, circuitikz and the like stay
shown items; an editor for any of them would be a project of its own.

## 6. Data model and architecture

### 6.1 The model

```
PictureDoc
  text          the working copy
  tree          parsed from text: Picture → Item (Statement | Scope | Opaque)
                → Operation → Coordinate | NodeSpec | Options, with spans
  capture       the last good run's records, read
  match         per item: its records, confirmed or not and why;
                per coordinate: canvas position, frame, draggable or follows;
                per node: anchors, text box, outline
  base, pending the link's text, and the unapplied edits as a change set
```

An item's identity across edits is its span's start mapped through each
change; a selection is a set of such identities, with a point's or a
node's index. The capture belongs to one text: a capture for an older text
is drawn (stale) but never used to compute an edit, so an edit function
always sees a tree and frames that agree.

Edit functions are pure: `(tree, match, intent) → replacements`. They are
the unit under test (§7).

### 6.2 Packages and processes

| Where | What |
| --- | --- |
| `packages/tikz` (new; no DOM, no Node; depends on `protocol`) | the parser and its printer; `picturesIn` (pictures of a buffer); the capture's reader; matching and the check; frames, Bézier geometry, hit-testing; the edit functions; the writer's manner (numbers, indentation, option order); option and colour tables. Used by the picture window, by the project window (finding the picture at the cursor), by `tf` and by tests |
| `core/src/picture/` | `PictureSession`: the job's first line, the marks, the run to the picture's page, its checkpoints, the capture file read from its overlay when it closes, errors mapped to the working copy; speaks the session protocol, with `picture` (the capture) beside `page`. Runs in the project's actor thread, beside the session it is derived from, in slices, so neither starves the other |
| `protocol` | `open` with `picture: { file, from, to }`; `picture-text` (the working copy); `picture` (records) |
| the capture macros | a file the picture session's VFS serves at a path of its own; in no TeX tree, so no fingerprint or format changes |
| `app/src/main/picture-window.ts`, `preload/picture-preload.ts`, `shared/picture-api.ts` | the window, its IPC and its checks, the menu while it has the keyboard, the port |
| `app/src/picture/` | the page: canvas and overlay, tools, panels, the source pane (the editor package's LaTeX mode), the session's client |
| `editor/src/picture-link.ts` | the link's range as a state field, its tint, the Apply transaction |
| `preview` | used as it is: page bundles, the raster pool |

No new process and no new kind of worker. One more engine instance per open
picture window (about 128 MB for pdfLaTeX, 382 MB for LuaLaTeX with
fontspec, `11-app-shell.md` §2), counted in the session memory budget and
let go when the window closes.

## 7. Testing

Oracles first, as everywhere (`00-START-HERE.md` §3).

- **The parser is lossless and total.** For any text, printing the tree
  gives the text; it never throws (a property test over generated and
  mutated pictures).
- **Edits are minimal.** For every edit function and generated intent: the
  replacements lie inside the spans the intent names; applying it and its
  inverse (on grid values) gives the original text; an intent that changes
  nothing gives no replacement.
- **Marks change nothing.** For every corpus picture the marked job's page
  has the content of the unmarked one. The same check runs in the product
  on opening (§1.4).
- **The capture macros change nothing.** The paper's pages with them are
  the pages without them (font resource names apart), per engine.
- **The round trip, against TeX.** For every draggable point and every
  movable node of every corpus picture: move it by a random grid step,
  write, typeset, and require the new capture to have it there within the
  rounding step, and everything that does not refer to it within 0.01 pt
  of where it was. This is the spike's `roundtrip.ts` made general, and it
  is the editor's master oracle.
- **The picture is the paper's.** The picture's page in picture mode against
  the same picture's drawing operators in the paper's own page.
- **The corpus** (`corpus/tikz-pictures/`): made-up pictures by feature
  (paths, nodes, positioning, anchors, scopes and transformations, styles,
  loops, macros, `calc`, each library a tool writes, beamer frames, plain
  TeX), each with its expected report (which items are editable, which
  shown and why) as a golden file, so a change to the parser or to pgf
  shows as a diff.
- **pgf's version.** The capture run against TeX Live's tree in the
  integration suite; a new TeX Live year fails here first.
- **The capture reader** fuzzed: malformed, oversized and hostile records
  never throw and never exceed their caps.
- **Random edit scripts** over corpus pictures through the edit functions,
  each step under the round-trip check, as `tf fuzz` does for documents.
  The master oracle's files are not touched.
- **End to end** (`e2e:picture`, hidden windows): open a made-up paper, Edit
  Picture, drag a handle, Apply, and require the buffer's exact new text;
  one Undo restores it; a change in the main window is followed; the
  overlap question; Close with unapplied edits; a new picture inserted.
- **A measure**, `measure:picture`: drag to pixels, median and 95th
  percentile, written into `15`.

## 8. Plan

In agent-days. The order puts first what could make the rest not worth
building.

| Stage | What | Agent-days | Gives |
| --- | --- | --- | --- |
| 0 | The spikes | done | §1.4, §2.6, §4.3 |
| 1 | **Reading, on a corpus.** `packages/tikz`: the parser and printer, the capture reader, matching and the check, marks; the macro file with its version checks, for pdfLaTeX, LuaLaTeX and XeLaTeX; the corpus of 60 to 100 made-up pictures; the oracles for marks and for the macros; `tf picture report <file>`: per picture, how many items are editable, shown, and why | 3 | No window. The number the decision needs: how much of real pictures answers to tools. The owner can run the report on papers of their own and read counts |
| 2 | **The picture session.** In the core, derived from the main session's world; checkpoints; errors and stale pictures; the protocol; `measure:picture` on the session | 3 | The latency of §4.3 measured with checkpoints, not inferred |
| 3 | **The window, to look and to type.** Lifecycle, IPC, the port, the canvas with zoom and pan, selection outlines from the capture, the source pane both ways, the structure list; the link, Apply, Revert, Close, the cases of §2.5 | 3 | Edit Picture opens a live, exact view of one picture beside its source, each selecting the other; edits typed there appear at once; Apply is one Undo. Useful by itself |
| 4 | **Hands.** Selection and direct selection, moving points, controls and nodes (§2.2), node text in place, delete, duplicate, order, nudge; grid, snapping, rulers; the edit functions under the round-trip oracle | 4 | Existing pictures adjusted by hand |
| 5 | **Drawing.** Pen, line and arrow, rectangle, ellipse, node, edge; the style panel and colours; libraries on Apply; align and distribute; groups; a new picture; the figure-file route; the help section and its pictures; `e2e:picture`; settings | 5 | The first version |
| 6 | Later: transformations with handles, blocks moved by a scope, polygon and star, layers, clipping, shadings, patterns and decorations, `in`/`out` handles, smart guides | 5 | |
| 7 | Later: opening from the main session's checkpoint (immediate opening; the names probe and saved typesetting are the precedents) | 3 to 4, uncertain | |
| 8 | Later: repeat, matrix and plot tools; `\tikz` inline; beamer overlays; plain TeX; the dvips route | 4 | |

The first version is stages 1 to 5: about 18 agent-days. Stages 1 and 2 are
independent once the record format of the spike is fixed, and can run side
by side; 4 and 5 overlap in part after 3.

Stage 1 is the point to stop at if the counts disappoint: it costs three
days and leaves a parser and a report that the editor's hover and outline
could use anyway.

### Risks

1. **How much of real pictures is editable.** Authors who write pictures
   through their own macros and loops, or with library front ends (tikz-cd,
   pgfplots), will see mostly shown items. The design is honest about it
   and still useful there (exact view, source pane, block operations
   later), but it is then not the drawing program the request describes.
   Stage 1 measures it.
2. **PGF's internals.** Seventeen macro names of pgf 3.1.11. PGF changes
   slowly and the file checks itself and falls back to a block, but a TeX
   Live year or a MiKTeX update can turn handles off until the file is
   adjusted.
3. **Heavy pictures.** Hundreds of milliseconds a run for hundreds of
   nodes. The overlay keeps gestures immediate; the picture lags.
4. **Long documents and memory.** Opening costs the pages before the
   picture (seconds for a book) until stage 7; a second engine instance
   stays while the window is open.
5. **The written TikZ is a matter of taste.** Number of decimals, when a
   node is named, relative or absolute, where styles go. The defaults of
   §2.3 need the owner's eye, as the bibliography editor's did.
6. **Scope.** "Like a drawing program" has no end. The table of §5 is the
   fence for the first version.
7. **A picture read inside an argument** (every beamer frame that is not
   `fragile`): marks work, but each run repeats the argument.
8. **A new window, a new session kind, new IPC.** No new permission, but
   new surface: the capture reader and the Apply path want a security
   read before a release.

## 9. For the owner to decide

1. **Whether to start, and where to stop first.** Recommended: stage 1 and
   2, then look at the report's counts and the measured latency before the
   window is built.
2. **Apply or write through.** Recommended: explicit Apply, one Undo
   (§2.4). The alternative writes each finished gesture into the paper at
   once, so the paper's preview follows; it fills the main editor's history
   unless the steps are folded, and it could be a setting later.
3. **One picture window per project window** in the first version (the
   memory of an engine each), or several.
4. **In the paper or alone by default** (§3.3). Recommended: in the paper;
   it is the reason the picture is exact.
5. **The manner of written TikZ** (§2.2, §2.3): two decimals in
   centimetres; bare numbers; names from a node's text; styles in the
   picture's options, not the preamble; `arrows.meta` only when one of its
   tips is chosen; shapes as paths, text as nodes.
6. **May Apply add `\usetikzlibrary{…}` to the preamble** without asking,
   as Insert adds `\usepackage`?
7. **Figure files:** the folder proposed (`figures/`?), and that Save as
   Figure File… may create a file in the project (a save the user asks
   for).
8. **Engines of the first version:** pdfLaTeX, LuaLaTeX and XeLaTeX
   proposed; beamer frames with it or later.
9. **Blocks moved by wrapping them in a `scope`** (later stage): an
   acceptable change to a source the editor did not understand?
10. **Names and places:** "Edit Picture", "Insert → Picture…", the window's
    title; a key for Edit Picture.
11. **The stage 1 report on real papers.** Agents do not read the owner's
    documents. Would the owner run `tf picture report` on a few and pass on
    the counts?
