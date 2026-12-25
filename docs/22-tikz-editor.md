# 22. A picture editor for TikZ (design)

A window of its own in which a `tikzpicture` of a paper is edited by hand:
selection and handles, a pen, shapes, nodes, edges, a style panel. It reads
the picture from the paper's source and writes the result back as TikZ, as a
small change to that source. What the window shows is the picture as TeX
typesets it, in the paper, at its place.

**Held back from the next release, 0.8.1 (2026-12-23).** The picture
editor, with its tikz-cd mode (`24-tikz-cd.md`) and its pgfplots mode
(`26-pgfplots.md`), is switched off in the app:
`packages/app/src/shared/features.ts` `TIKZ_EDITOR = false`, as the table
editor is by `TABLE_EDITOR` (`25-table-editor.md`, at its top). Only its ways
in are off; its code is built and the tests of its models run. TikZ is
typeset and previewed as before: the live preview, `\tikzexternalize`'s
figures (`19-tikz-externalisation.md`) and beamer's errors at their lines in
a frame (core `conductor/frame-lines.ts`) do not depend on the switch. While
it is off:
- the registry has no Edit → Edit Picture (and so no ⌥⌘O and no palette
  entry), and no Insert → Figures and Tables → Picture…, Commutative
  Diagram… or Plot…, as in 0.8.0 (`commands/index.ts`
  `TIKZ_EDITOR_COMMANDS`); the toolbar's diagram gallery
  (`diagram-gallery.ts`) is opened only by Commutative Diagram…;
- the editor's half (`setPictureEditing` in editor `picture-link.ts`, set in
  `panes-config.ts`) gives no Edit Picture on a right click in a picture
  (`context-menu.ts` `contextPictureAt`);
- the preview's right click on a picture shows no menu (`shell.ts`), and
  `PictureLinks` (`picture-links.ts`: Edit Picture, a new picture, diagram
  or plot, the preview's menu) asks main for nothing;
- main refuses `picture:open` (`picture-window.ts`), whoever asks, so no
  picture window, link, tint or gutter mark can appear;
- the help leaves out the chapter 0601-tikz-pictures to
  0616-tikz-troubleshooting (`help/build.ts` `HELD_BACK_PAGES`); the
  passages of 03-editor, 07-preview and 10-problems that name the window
  are between `<!-- tikz-editor -->`, `<!-- else -->` and
  `<!-- /tikz-editor -->` (`forRelease`), and the build stops at a link to
  a page or heading that is not there;
- e2e:picture, e2e:diagrams, e2e:plots, e2e:edge-segments,
  e2e:edge-labels and e2e:node-width skip themselves; e2e:picture-main runs
  only its beamer errors, and checks that a slide gets no menu;
  help-tikz.test.ts skips the checks that need the chapter in the help;
  the help pictures picture-window and the 32 `tikz-*` ones are not
  retaken (help-screenshots.ts `HELD_BACK_SHOTS`); context-menu.e2e's
  "tikz editor held back" test checks the 0.8.0 behaviour.

To turn it back on: set `TIKZ_EDITOR = true`, regenerate docs/11's shortcut
table (`npm run shortcuts -w @texforge/app`), run the unit tests, the
picture suites above and context-menu.e2e (its check skips), and retake the
TikZ pictures if the window has changed.

Status: being built (the owner's go-ahead, 2026-12-22). Stage 1 (reading:
`packages/tikz`, the capture macros, the corpus `corpus/tikz-pictures/` and
`tf picture report`; §8 "Stage 1, as built" has its counts), stage 2 (the
picture session, `core/src/picture/`, §3.3) and stage 3 (the window, to
look and to type: §8 "Stage 3, as built") and stage 4 (hands: dragging,
nudging, snapping, the Inspector; §8 "Stage 4, as built") are built;
stage 5 (drawing) is next.
Four spikes (`spikes/tikz-editor/`, 2026-12-22) tested the claims it rests
on; §1.4, §2.6 and §4.3 say what they showed, and `15-verified-findings.md`
§7.9 has the figures. The owner's decisions are in §9.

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
is global. (Since stage 7 the definition goes just before the picture
instead, §8 "Stage 7, as built".) So nothing is added to the preamble, no hook of the document is
used, the document may be plain TeX, and a picture inside a float or at
`\footnotesize` gets the macros where it is.

**Version.** The wrappers name internals of pgf. Before it wraps anything
the macro file checks pgf's version (3.1.10 or 3.1.11, TeX Live 2024 and
2025, whose definitions of everything wrapped are the same), that each of
the seventeen is a macro with the parameter text it expects, and that each
internal it reads is defined. A failure writes `UNSUPPORTED` with the name
and no statement is wrapped; the window then opens the picture as one
block (§1.6). The picture's page is still shipped when the two macros of
the picture's box pass; when they do not, the file says so at once (`END`)
and nothing is shipped. A test runs the corpus against TeX Live's tree (§7).

**Engines.** pdfTeX, LuaTeX and XeTeX. The page's size and origin are set
by each engine's own names: `\pdfpagewidth` and `\pdfhorigin` (pdfTeX),
`\pagewidth` and `\pdfvariable horigin` (LuaTeX), `\pdfpagewidth` with
`\hoffset` and `\voffset` of −1 in (XeTeX, whose driver puts the origin an
inch in).

#### The capture file, format 1

Built in stage 1 (`packages/tikz`: `tex/tfcapture.tex` writes it,
`src/capture.ts` reads it, `src/job.ts` makes the job's text). The session
reads it from its overlay; nothing else does.

- **The job.** The job's first line starts with `prelude(file)`: one
  definition, no line break, put before the main file's first character so
  that no line moves. The link's range holds `markPicture(pic).text`: the
  working copy with `\tfthis` before `\begin{tikzpicture}`, `\tfmark{k}`
  before each item (scopes included, in source order) and before each
  `\end{scope}`, `\end{pgfonlayer}` and `\end{tikzpicture}`. Mark *k*'s
  target is `marks[k]`. With `{ marks: false }` only `\tfthis` is added
  (the picture as written, for the check of §1.4). The macro file is served
  under the name given to `prelude` (default `tfcapture.tex`), in no tree;
  the app ships it as `Contents/Resources/tex/tikz/tfcapture.tex`
  (`SessionResources.tikzDir`).
- **The file.** `<jobname>.tfcap`, in the job's directory. One record per
  line, ASCII apart from names and `\meaning`s the document chose. It is
  opened as the marked picture begins and closed before its page is
  shipped, so the host sees it whole or not at all. Its last record is
  `PAGE` (the next page shipped is the picture's) or `END` (no page will
  follow: stop the run).
- **Fields.** A dimension is `\the` of a register: `-12.5pt`. A number is
  pgf's decimal: `0.93969`. Fields are separated by one space unless the
  record says `|`.

| Record | Fields | Says |
| --- | --- | --- |
| `TFCAP` | `1 <engine> <pgf>` | first record: the format (1), `pdftex`, `luatex` or `xetex`, pgf's version (`?` when pgf is not loaded) |
| `UNSUPPORTED` | `pgf <version>`, `macro <\name>` or `internal <\name>` | a check failed; zero or more, right after `TFCAP` |
| `BEGIN` | `<line>` | the marked picture begins (TeX's line; may be the next one) |
| `M` | `<k>` | mark *k*: what follows, up to the next `M`, is its target's |
| `S`, `E` | `<line>` | a path statement begins, ends; nested exactly (an `edge`, a statement of a picture inside a node) |
| `O` | `<line> <lastx> <lasty> <aa> <ab> <ba> <bb> <tx> <ty> <xx> <xy> <yx> <yy>\|<meaning>` | TikZ's dispatcher acts on a token (its `\meaning`); the point the path has reached before pgf's transformation (dimensions); pgf's matrix (numbers) and shift (dimensions); TikZ's x and y vectors (dimensions). On the canvas the point is (aa·x + ba·y + tx, ab·x + bb·y + ty) |
| `P` | `<soft path>` | the path as built, at the `;` (before decoration and shortening); also a node's background path, just before its `N` |
| `N` | `<name>\|<shape>\|<anchor>\|<line>\|<wd> <ht> <dp>\|<matrix>\|;<anchor>=<x>,<y>…` | a node: its name (`tf@anon@<n>` is lent to an unnamed node), shape, the anchor it was placed by, its text box, its matrix (`{a}{b}{c}{d}{e pt}{f pt}`), and on the canvas those of `center`, the eight compass anchors, `text` and `base` that its shape has |
| `I` | `<soft path>` | a soft path handed to the driver |
| `U` | `stroke`, `fill`, `fillstroke`, `clip`, `discard`, `scope+`, `scope-` | its use, and the driver's scopes |
| `T` | `<a> <b> <c> <d> <e> <f>` | a low-level transformation (`e`, `f` dimensions) |
| `H` | `<wd> <ht> <dp> <frame>` | a text box placed (frame as in `O`) |
| `<`, `>` | `<line>`, none | a picture nested in the marked one begins, ends |
| `BBOX` | `<minx> <miny> <maxx> <maxy> <baseline>` | the picture's bounding box on the canvas |
| `BOX` | `<wd> <ht> <dp>` | the box put into the paper; the page has its size and the box's top left corner at its own. Its width is `maxx − minx` and its height and depth `maxy − miny`: a canvas point (x, y) is at (x − minx, y − miny) from the page's bottom left |
| `PAGE`, `END` | none | closed; the picture's page follows, or none |

A soft path is pgf's, detokenized:
`\pgfsyssoftpath@movetotoken {<x>}{<y>}\pgfsyssoftpath@linetotoken …`, the
points on the canvas. The reader (`readCapture`) caps the file at 64 MiB, a
record at 1 MiB, the records at a million and the nesting at 64, skips
what does not parse and counts it, and marks a capture cut short as
`truncated`; matching then treats the picture as a block.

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
- Several picture windows per project window (§9): each its own picture,
  link and picture session (an engine instance each; §4.3 has what one
  costs). Edit Picture on a picture that already has a window brings that
  window forward. Two open pictures never overlap, since one picture's range
  cannot hold another picture's `\begin`.
- An ordinary resizable window, not always on top, its bounds remembered,
  closed with its project window. Its title names the picture (its
  `\label`, else its line) and the file. While it has the keyboard the
  application menu is the picture window's own (File: Apply, Apply and
  Close, Revert; Edit; Object; View; Window; Help), swapped by main on
  focus.
- The link's range is tinted in the main window's editor while the picture
  is open, with the unapplied state in the gutter.

**As built.** Edit → Edit Picture (⌥⌘O) and the command palette (stage
3); Insert → Picture… (stage 5); Edit Picture in the editor's context menu
and in the preview's, and the gutter mark (§8 "Context menus, gutter mark
and beamer lines, as built"). The window's bounds are remembered for the
run only. The window's own menu: swapped in by main on focus on macOS, the
window's own menu bar on Windows and Linux (§8 "Named styles UI and the
window's menu, as built").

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

**As built (stage 3), for the review before release.**

- What crosses, and its checks (`shared/picture-api.ts`). The project
  window's `picture:open` (only from a project window with a project): link
  number, a project-relative path (no `..`, no leading `/`, no `\`), slot ≤
  64, version, byte range, text ≤ 1 MiB without NUL, line, label ≤ 200
  characters; anything else is `refused`. Its `picture:applied` answers only
  a nonce main gave to that same window. The picture window's channels
  answer only frames at `texforge://app/picture.html` in one of
  `PictureWindows`' windows: `state` and `ready` (no arguments), `apply`
  (two strings ≤ 1 MiB), `pending` (a boolean), `close`. Nothing else: no
  library names and no file names yet (stage 5's Save as Figure File…).
- The window holds a port to its own session only: main names the parent
  connection and the file to the core (`connect-picture`), and the core's
  connection refuses message types other than the four picture ones and a
  `picture-open` of another file. The window cannot reach the project
  window's session, another picture's, or another project's.
- Apply goes through the project window's editor, as typing does: the
  window's text replaces the link's range only while that range holds the
  window's base, as one transaction. Nothing in the picture window, main or
  the core writes a file; saving is the main window's.
- What a compromised picture page could do: typeset any TeX it likes as the
  candidate, in the paper's world and with the paper's own shell-escape
  level and grant (the picture session's, §3.3 as built: figure requests
  refused); ask the project window to replace the picture's text (still
  only over the base, and visible there, one Undo away). The project window
  already can do both.
- The page sets a read-only probe, `window.texforgePicture` (the text, the
  selection, two test helpers that edit its own source pane), and main sets
  `globalThis.texforgePictures` (counts) only when headless. The overlay's
  SVG is built with `setAttribute` from numbers the page formats; capture
  text reaches the page only through `textContent` and CodeMirror.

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
- **The job** is the paper's own main file, `\tfthis` defined (§1.3) where
  the picture is (stage 7; stage 2 defined it on the first line), with the
  paper's engine and format. So the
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
  (Stage 8b added plain TeX and the dvips route; ConTeXt stays out.)

**As built (stage 2, 2026-12-22).** `PictureSession` (`core/src/picture/session.ts`),
created in the core process with its parent `Session` (the host names it);
protocol in `03-session-protocol.md` §7 and `protocol/src/picture.ts`.

- The world comes from `Session.derivedWorld()`: the buffers with what the
  conductor still holds, the folder as read (`asRead`), the files outside,
  the trees, the cache tree `/v` through the parent's own view (never a
  writable disk), the generation, the engine and format, shell escape at the
  parent's level and grant with figure requests refused (a figure job's).
  Changes come through `Session.follow`: files as the parent takes them,
  files that read differently on disk, each settled state (a new generation
  is taken before the next run), the parent's closing; a parent that starts
  again makes the picture session start again from boot.
- The session's copy of the project differs in three files, all buffers,
  never on disk: the main file, with stage 1's `prelude` before its first
  character (so the command line is the paper's; since stage 7 the main
  file is the paper's own and the range below starts with the definition);
  the picture's file, whose
  range holds `\tikzexternaldisable` (when defined) and
  `markPicture(parsePicture(candidate)).text`; and the macro file, served as
  `texforge-tfcapture.tex` from `SessionResources.tikzDir`. No line moves.
- Checkpoints: boot; the preamble's end; pages on the way, every 50 ms of
  engine time, at most six (thinned by halves); the line boundary before the
  picture's first line. A candidate restores the last valid one. The run
  stops at the first page shipped once the capture file ends in `PAGE`, or
  at `END` (outcome `missing`, the capture still sent).
- The macro file writes pgf's resource dictionaries (opacity, patterns,
  colour spaces) before the picture's page: pdfTeX's and LuaTeX's drivers
  write them only at the end of the document, which the session never
  reaches, and every page names them, so the page would otherwise stay
  provisional and draw without its transparency. XeTeX's (dvipdfmx's) keeps
  them as named objects open to the end; the picture's page gets copies of
  its own, written on it (§8, "XeLaTeX: patterns and opacity, as built").
- The link is mapped through the parent's changes in the session itself
  (`link.ts mapRange`): `picture-link` tells the client when its text
  changes (`changed`) or it is gone. With no candidate (`text: null`) the
  session follows the paper's text and typesets a change in the picture at
  once; with one, the candidate stays what is typeset. A change before the
  picture waits 600 ms of quiet unless the window says it is looked at
  (`picture-view`); one after the picture's page costs nothing.
- An error reported after the checkpoint before the picture is the
  picture's: no page, `invalidated` from 0, and the diagnostics with lines
  in the candidate. Errors before it are the paper's and do not stop the
  picture.

Opening costs a run from boot to the picture: 0.31 to 0.42 s for the
spike's paper, 0.56 s for a picture on page 106 of a made-up paper (§4.3,
measured); for a long document its pages before the picture (about 2 ms a
light page with pdfLaTeX, 8.5 ms with LuaLaTeX, `15` §1; a 300-page book with
hyperref settles in 8 s from cold, `15` §7.8). Until the first capture arrives
the window shows the picture cut from the main preview's page (the hover
preview's crop), without handles. Starting from the main session's own
checkpoint instead of from boot would make opening immediate; §8 has it as a
later stage, since the first version does not need it for papers. (Built as
stage 7: 36 to 165 ms instead, §8 "Stage 7, as built".)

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

Measured in the picture session with its checkpoints (`npm run
measure:picture -w @texforge/core`, stage 2, 2026-12-22; Apple M4 Max, load
average 7.7 to 13 from other work), pdfLaTeX, stage 1's capture macros and
marks, 20 edits of each picture's candidate (one point moved), median / 95th
percentile, ms:

| Picture (the spikes' paper) | Open: boot to the picture's page | Edit → capture | Edit → page drawn | Restore |
| --- | --- | --- | --- | --- |
| 10 statements, paths | 312 | 13.8 / 15.0 | 16.0 / 17.7 | 1.2 |
| 10 statements, 8 nodes, `to` paths, mathematics | 362 | 44.0 / 45.2 | 45.8 / 47.0 | 1.2 |
| scopes, a loop of five nodes, `calc` | 375 | 28.0 / 29.5 | 29.9 / 31.4 | 1.3 |
| a decoration, a plot of 30 samples, a matrix | 415 | 40.6 / 42.4 | 41.8 / 43.6 | 1.4 |
| the first one, on page 106 of a long made-up paper | 558 | 15.9 / 16.7 | 18.1 / 18.7 | |

Every edit restored the `line` checkpoint just before the picture. *Edit →
capture* is the candidate received to the `picture` result; *edit → page*
adds assembling the page and rasterising it at 2× with MuPDF, as the
preview does. The trip to the window and the swap (about 9 ms in the
application, `15`) are not in it, so a change reaches the screen in about
25 to 55 ms for pictures of this size: 18 to 40 true pictures a second
during a drag, under an overlay at the display's rate. The spike's figures
for the picture alone (11, 39, 23, 34 ms, from the slice in which the
picture began) were a fair guide; the restore is 1.2 to 1.4 ms, not the 5 to
16 ms assumed. Where the picture stands in the paper does not matter: on page
106 the edit costs what it costs on page 1. A change in the main window
before that picture (page 64) is typeset in 138 ms after its pause, from a
page checkpoint. The instrumentation itself is within the noise of a run
(the spike: the whole paper 264 to 276 ms without it, 261 to 284 ms with).

**Memory** (the same measure: the engine's memory, and the checkpoint store,
which counts its 64 MiB slabs whole; the process's resident size grows by
less, as untouched pages are not resident):

| Engine | One picture session | Three at once | Resident size, three |
| --- | --- | --- | --- |
| pdfLaTeX | 128 MiB + 64 MiB | 576 MiB | +195 MiB |
| LuaLaTeX | 154 MiB + 128 MiB | 973 MiB | +785 MiB |
| XeLaTeX | 361 MiB + 192 MiB | 1,659 MiB | +1,311 MiB |

A picture session costs about what its paper's own session costs (192, 346
and 553 MiB for the same paper). Closing one releases its engine instance
and every checkpoint at once; the process's resident size follows as V8
returns the memory (the measure saw 190 to 340 MiB still resident a moment
after three were closed).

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
| Polygon, star | nodes of `shapes.geometric`: `regular polygon, regular polygon sides=n`, `star, star points=n` | 1 (a node's shape in the style panel) |
| Layers | `pgfonlayer`, with `\pgfdeclarelayer` and `\pgfsetlayers` | later |
| Clipping | `\clip` as the first statement of a scope | later |
| Shadings, patterns, decorations in the style panel | `top color`/`bottom color`, `pattern=`, `decorate, decoration={…}` | 1: shadings and patterns. Later: decorations |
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
| `core/src/picture/` | `PictureSession`: the opening from the paper's checkpoint (`fork.ts`, stage 7), the definition of `\tfthis`, the marks, the run to the picture's page, its checkpoints, the capture file read from its overlay when it closes, errors mapped to the working copy; speaks the session protocol, with `picture` (the capture) beside `page`. Runs in the project's actor thread, beside the session it is derived from, in slices, so neither starves the other |
| `protocol` | `picture-open` (`file`, `version`, `from`/`to` or `at`), `picture-text` (the working copy, or null for the paper's), `picture-view`; back `picture-link`, `picture` (the capture as bytes, the box, diagnostics, times) beside `page` and `resources` (`03-session-protocol.md` §7) |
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
| 2 | **The picture session.** In the core, derived from the main session's world; checkpoints; errors and stale pictures; the protocol; `measure:picture` on the session | done | The latency of §4.3 measured with checkpoints, not inferred |
| 3 | **The window, to look and to type.** Lifecycle, IPC, the port, the canvas with zoom and pan, selection outlines from the capture, the source pane both ways, the structure list; the link, Apply, Revert, Close, the cases of §2.5 | 3 | Edit Picture opens a live, exact view of one picture beside its source, each selecting the other; edits typed there appear at once; Apply is one Undo. Useful by itself |
| 4 | **Hands.** Selection and direct selection, moving points, controls and nodes (§2.2), node text in place, delete, duplicate, order, nudge; grid, snapping, rulers; the edit functions under the round-trip oracle | 4 | Existing pictures adjusted by hand |
| 5 | **Drawing.** Pen, line and arrow, rectangle, ellipse, node, edge; the style panel and colours; libraries on Apply; align and distribute; groups; a new picture; the figure-file route; the help section and its pictures; `e2e:picture`; settings | done (with node shapes, shadings and patterns from stage 6) | The first version |
| 6 | Transformations with handles, blocks moved by a scope, layers, clipping, decorations, `in`/`out` handles, smart guides, polygon and star tools (shadings and patterns came in stage 5) | done | Existing pictures turned, scaled, clipped, layered and decorated by hand; shapes lined up as they are drawn |
| 7 | Opening from the main session's checkpoint (immediate opening; the names probe and saved typesetting are the precedents) | done | Opening in tens of milliseconds, exact |
| 8a | Repeats, matrices and plots in the Inspector and on the canvas; `\tikz` inline | done | A `\foreach` as one item with its copies; matrix cells edited, rows and columns inserted; plot settings and points; inline pictures kept inline |
| 8b | beamer overlays and the slide control; plain TeX; the dvips route | done | Pictures in frames edited slide by slide |
| C | **Commutative diagrams** (`24-tikz-cd.md`): a `tikzcd` diagram read as a grid of cells and arrows (three records more in the macro file, a reader and a check of its own), then opened in the window as a mode and edited cell by cell and arrow by arrow. C1, reading and `tf picture report`, is built (24 §8 "Stage C1, as built"); C2 to C6 remain | C1 done; C2 to C6 about 22 agent-hours (24 §8) | A diagram reported as "commutative diagram, r × c: n cells, m arrows, k editable"; from C2 on, opened and edited |

The first version is stages 1 to 5: about 18 agent-days. Stages 1 and 2 are
independent once the record format of the spike is fixed, and can run side
by side; 4 and 5 overlap in part after 3.

Stage 1 is the point to stop at if the counts disappoint: it costs three
days and leaves a parser and a report that the editor's hover and outline
could use anyway.

### Stage 1, as built (2026-12-22)

- **`packages/tikz`** (`@texforge/tikz`): `find.ts` (pictures in a buffer:
  `tikzpicture`, inline `\tikz`, and `tikzcd` and `circuitikz` environments
  as library blocks; comments, verbatim and definitions skipped),
  `parse.ts` (the lossless parser and printer), `job.ts` (the job's first
  line and the marks), `capture.ts` (format 1 of §1.3), `match.ts` (matching
  and the check), `geometry.ts`, `edit.ts` (the edit functions the round
  trip needs: move a point, control or `at`, alone or not; a node's text; a
  positioning distance; a new statement; set, replace and remove an
  option), `report.ts`. The macro file is `tex/tfcapture.tex`, shipped as
  `Resources/tex/tikz/` (`SessionResources.tikzDir`, `package:check`).
- **The corpus**, `corpus/tikz-pictures/`: 15 made-up papers, 95 pictures
  over the cases of §1.6, each paper with its golden `.report`. Over the
  corpus: 7 pictures are blocks (5 inline `\tikz`, one in a macro's
  definition, one `tikzcd`); of the 327
  items of the others, 290 are editable, 32 shown and 5 draw nothing
  (definitions); 485 points, 342 of them draggable (the rest follow a node
  or are computed); 120 nodes. The shown items: `\foreach` (8), the
  author's commands (6), `plot` (5), pgfplots' `axis` (5), `\matrix`
  (4, two of them tikz-cd's styles in a `tikzpicture`), `let`, `child`, and
  a statement whose `name intersections` makes a node the parse cannot see.
  A node placed by `right=of` and the like is not draggable as a point: it
  moves by its distance (`setPlacementDistance`). These are made-up
  pictures, written to cover the cases; the owner's papers will give other
  counts (§9, 11).
- **Oracles** (`packages/tikz/test`): parse → print is the text for every
  picture and for generated, spliced and random text (fast-check); every
  page of each paper is the same with and without the macros (pdfLaTeX,
  uncompressed contents, font resource names apart), with the picture's
  page added; the picture's page with marks is its page without; the
  reports equal the golden files. LuaLaTeX and XeLaTeX run through the
  session on the spikes' paper: the capture names its engine, the check
  finds what pdfLaTeX's finds, the pages are the same pixel for pixel, and
  the picture's page has its box's size. The round trip: the spikes' nine
  edits again, and one draggable point of every editable statement of the
  corpus moved, typeset again and found within 0.3 pt. The capture reader
  and the check are fuzzed with cut, spliced, garbled and random captures.
- **`tf picture report <file> [--main m.tex] [--items] [--json]`**: each
  picture typeset alone in a session stepped until its capture is closed;
  the folder is read through patches and never written. Agents do not run
  it on the owner's papers.
- **Changes from the design above.** `O` gives the point before pgf's
  transformation with the matrix, and the host computes the canvas point
  (no `\pgf@process` in TeX, no assignment to pgf's registers). A node's
  `label=` and `pin=` options are counted as the nodes they make. pgf's
  `\pgf@shift@baseline` is not checked (it is defined only inside a
  picture). The picture window's macro file is read through `\tfthis` from
  a name given to `prelude()`, so the session may serve it from any
  folder.

### Stage 3, as built (2026-12-22)

- **Opening.** Edit → Edit Picture (`edit.picture`, ⌥⌘O, the command
  palette) with the cursor in a `tikzpicture`: the editor links the
  picture's range (`editor/src/picture-link.ts`, mapped as the session maps
  it, tinted) and main opens a window for it, or brings its window forward.
  The window's title is `Picture: <\label or line N> — <file>`.
- **The window** (`src/picture/`): the canvas is the preview's viewer fed
  the session's page (fitted once, at most 400 %, then a growing picture
  keeps its scale), with an SVG overlay of each item's outline (the path as
  built, else the first path handed to the driver; nodes by their anchors'
  box) to point at and click; the source pane is CodeMirror with the LaTeX
  language, history and lint markers; the structure list has every item of
  `flatItems`, scopes indented, editable or shown with the matcher's
  reason, and an inspector under it. Selection is one index into
  `itemsOf(parse(source))`: the list, the canvas and the cursor in the
  source set it; it selects the item's text in the source and outlines it.
  Outlines come from the last good capture while the source has the same
  items in the same order (typing inside an item keeps them), else none
  until the next typeset.
- **Candidates.** Each change of the source pane sends `picture-text` with
  the next id (null when the text is the base again); a result is read
  against the text of its id. An error is shown at its line (lint marker)
  and in the status bar; the viewer keeps the last page, `invalidated`
  marks it stale (an outline round the page).
- **The link (§2.5)** (`model.ts paperChanged`): a `picture-link` whose text
  is the window's own (an Apply) moves the base; with no edits in the
  window it is taken; with edits it does not touch (the change sets'
  ranges apart, meeting counts as touching) both are kept, the paper's
  change applied outside the source pane's history, and a notice says so;
  else a notice asks: Keep Mine (the paper's text becomes the base) or Take
  the Paper's (the source pane takes it as an edit, so Undo there brings
  the window's back). `gone`: a notice, Apply off, the text kept to copy.
  Line ends are LF in the window (CR LF from the session normalised).
- **Apply** (button, ⌘S; ⌘Return applies and closes): main relays text and
  base to the project window, whose editor replaces the link's range when
  it still holds the base, as one transaction with its history isolated
  (one Undo); refused in words otherwise. Revert puts the base back as an
  edit of the source pane. Close with edits not applied asks (Apply,
  Discard, Cancel; `picture-close`, the prompt seam's purpose).
- **Keys.** Main takes ⌘S, ⌘Return, ⌘W and ⌘=/⌘−/⌘0 in the picture
  window's `before-input-event` (`pictureKey`). At stage 3 the application
  menu stayed the project windows', whose items have no picture window to
  act on; the window has its own menu since, and these keys are its items'
  (§8 "Named styles UI and the window's menu, as built").
- **XeLaTeX.** No limit on picture windows: each XeLaTeX picture window
  shows a notice once, when its first picture arrives, that it holds about
  550 MB while open, and the help says the same. Picture sessions count in
  the memory budget as shown, so hidden documents' sessions are let go
  before them. The other engines' windows say nothing.
- **Tests.** `packages/app/test/picture-model.test.ts` (the §2.5 cases, rows
  before a typeset, path data, the requests' and keys' checks),
  `packages/editor/test/picture-link.test.ts` (mapping, Apply as one Undo,
  refusals), `e2e:picture` (a made-up paper with two pictures: open from
  the menu, select from the list and the source, type and see the canvas
  grow, ⌘S then one Undo in the main window, a second window and no third,
  the paper edited outside and inside with the four outcomes, an error kept
  stale at its line, Close asking and the session gone).
- **Left for stage 4 and after.** Dragging (vertices and node matches are
  in the match, not used yet; stage 4 did it); the context menus and the
  preview's click, and the gutter mark (done: "Context menus, gutter mark
  and beamer lines, as built"); the picture window's own menu (done: "Named
  styles UI and the window's menu, as built"); the crop of the main preview
  while the first capture is awaited (the window says "Typesetting the
  picture in the paper…" instead); remembered bounds across runs.

### Stage 4, as built (2026-12-22)

- **Handles** (`src/picture/hands.ts`, pure). A single selected editable
  item, when the canvas shows the source pane's text (`typeset.text ===
  doc()`), shows its vertices: points and `at`s square, controls round with
  a dashed line to the curve end they belong to (`Vertex.toward`), and a
  node placed by `right=of` and the like a diamond at its centre. Fixed
  handles are hollow and dashed, their reason in the tooltip and the
  Inspector: follows a node or anchor, computed (`calc`, other forms), a
  relative control, mixed units, or TeX put it elsewhere than its numbers
  say. A shown item has none.
- **A drag** edits the text the drag began on: `moveVertex` for a point,
  `setPlacementDistance` for a placed node (the gap between facing borders,
  centres with `on grid`, measured from the capture; the drag projected on
  its direction), `translateItem` for whole items (every absolute point
  moved; refused when one follows a node or is computed). The selected
  items drag by their outlines when every one can move; ⇧-click adds or
  removes items. While dragging, the moved handle and a predicted outline
  (soft-path points at a moved vertex follow it; an item of one point, or a
  whole move, translates) are drawn in the overlay, and candidates go to
  the session one at a time, the newest next (the session would otherwise
  start and drop a run per pointer move). Pointer up: one CodeMirror
  transaction (`input.drag`, history isolated), the same items selected;
  Escape cancels. A number whose value would not change keeps its text.
- **Snapping** (`snapVertex`): ⇧ keeps one of the coordinate's own numbers
  (the one that moved less); otherwise the nearest point or node anchor
  within 6 px, else the numbers rounded to the grid. The grid is a fraction
  of the picture's unit (1, ½, ¼, ⅒, named in mm; ¼ by default); a number
  with a unit gets the largest round step (1, 2, 2.5, 5 × 10ⁿ) in its unit
  not above that length; polar angles 5°. ⌥ turns snapping off; the numbers
  are then rounded as §2.2 says (`formatNumber`). The canvas bar has Snap
  to grid, the grid, and to points.
- **Nudges**: the arrow keys, when the focus is not in the source pane or a
  control, move the selected items by one grid step in their own units (⇧:
  one unit); steps pressed while TeX catches up wait and go as one.
- **The Inspector** (`packages/tikz` `style.ts`): colour (swatches; `draw=`'s
  value, else `color=`'s, else a bare colour), width, dash, tips (`->`,
  `<-`, `<->`, which need no library), fill, opacity (removed at 1), each
  set in the statement's first option list. A field set again in a later
  list of the same statement is shown but read only; `\fill`'s fill is
  read only; a colour of the document's own is not recognised as one. The
  Inspector is drawn again only when what it shows changes.
- **The structure list**: an icon per kind (node, coordinate, edge, line,
  path, closed path, curve, rectangle, circle, ellipse, arc, grid, fill,
  plot, loop, scope, layer, command, environment, definition, matrix, text)
  and a label in words (`describeItem`): "Node A ($A$)" with "right of A"
  dimmed, "Edge A → B" (both ends nodes, or `edge` operations), "Curve
  (0,0) → (3,0)", "Loop \foreach \i", "Scope" with its options.
- **The owner's curve.** `\draw[->, thick] (B) .. controls (3.4,1.6) and
  (2.6,2.4) .. node[right] {$q$} (C);` was shown because the parser read no
  nodes in a curve operation, so the token check (`[ [ ( . n ;`) failed.
  Curves now read nodes after either `..`; the curve is editable, its
  controls drag, its ends follow B and C. A `coordinate` on a path is a node
  in the token check (it was a `c`). `sin`, `cos`, `parabola`, `plot`,
  `let`, `child`, `\matrix`, `\pic`, macros on a path and the rest stay
  shown, with reasons in words ("a sine or cosine curve (sin, cos): TeX
  computes its shape, so it has no handles").
- **Keys.** ⌘Z and ⇧⌘Z (Ctrl+Z, Ctrl+Y off the Mac) are taken by main in
  the picture window and run the source pane's Undo and Redo wherever the
  focus is, so a drag on the canvas is undone there.
- **The capture fix for LuaLaTeX** (`tfcapture.tex`): the picture's page
  named pgf's reserved resource objects and wrote them early, and pgf
  wrote them again at the end: LuaTeX stopped ("scheduled object is
  already used"), pdfTeX ignored the second write, so later pages lost
  opacities added after the picture. The picture's page now gets fresh
  objects of its own with the resources so far, and the page resources
  are put back after it. XeTeX (dvipdfmx) keeps pgf's named objects open
  to the end, and naming them on the picture's page makes it provisional,
  so the picture's page there went without pgf's opacity and patterns (the
  paper's pages are unchanged) until "XeLaTeX: patterns and opacity, as
  built" below.
- **Corpus.** `paths.tex` gained curves with labels, a collected
  `coordinate`, and `sin`/`cos`: 96 pictures; of 333 items, 295 editable,
  33 shown, 5 drawing nothing; 498 points, 353 draggable; 128 nodes.
- **Tests.** `packages/tikz/test/edit.test.ts` (style, curves with nodes,
  placements, whole moves, the keep rule), `resources.test.ts` (the paper's
  pages pixel-identical and the picture's page complete under the three
  engines), `packages/app/test/picture-hands.test.ts` (on a pdfLaTeX
  capture, `packages/tikz/test/fixtures/hands.*`: handles, snapping to the
  grid, to points, along an axis and off, millimetres, controls, the
  placed distance, several items, nudges, the Inspector, labels and icons),
  `e2e:picture` "hands" (a node's `at` dragged with the mouse lands within
  1 pt of the drop, a control dragged, the fixed end's reason, a nudge, a
  colour, ⌘Z and ⇧⌘Z, a shown item without handles, Apply then one Undo in
  the main window).
- **Left for stage 5 and after.** Node text in place, delete, duplicate,
  order, rulers and a drawn grid (§8's stage 4 line); dragging a fixed
  end to detach it; `in`/`out` and `bend` handles; a selection rectangle.

### Stage 5, as built (2026-12-22)

- **Tools** (`src/picture/draw.ts`, pure; palette on the left of the
  canvas, keys while the canvas has the keyboard, Esc back to Select).
  Each writes one statement in the picture's manner (`packages/tikz`
  `write.ts`: `mannerOf` reads the indent and whether the picture writes
  bare numbers or a unit; `newStatement` formats; `insertNew` puts it on a
  line of its own after the selected top-level item, else before
  `\end{tikzpicture}`), its style as options (`styleOptions`, from the
  style panel's New shapes), and is selected after:
  - line or arrow (\): `\draw[->] (0,0) -- (2,1);`; ⇧ constrains to
    0°/45°/90°;
  - rectangle (M): `\draw (0,0) rectangle (2,1);`; ⇧ a square;
  - ellipse or circle (L): `\draw (1,1) ellipse [x radius=1, y radius=0.5];`,
    or `circle [radius=1]` when the radii agree; ⇧ a circle;
  - pen (P): click a corner, drag a smooth point (its controls mirrored),
    click the first point to close (`-- cycle`), Return to end open:
    `\draw (0,0) .. controls (…) and (…) .. (2,0) -- (3,1);`;
  - node (T): a field over the canvas; `\node[draw] at (3,0) {Start};`
    (a shape and its keys from the style panel);
  - edge (C): from a node to a node, `\draw (a) -- (b);`, `(a.north)` near
    an anchor; a line drawn from or to a node refers to it the same way.
    A node without a name is named from its text in the same transaction
    (`nameNode`, `proposeName`: the first plain word, lower case, else a
    command's name, `alpha` for `$\alpha$`; a number added when taken).
  Points snap as in stage 4 (`snapDraw`: points and anchors within 6 px,
  else the grid, ⌥ off), and are written in the picture's own coordinates
  (`topFrame` inverts the picture's top-level transformation; a statement
  whose point cannot be written there is refused in words).
- **The style panel** (the Inspector, `style-panel.ts` over `style.ts`):
  stroke and fill colours (the colour chooser: 18 swatches including mixes;
  any xcolor name or mix typed, `blue!30`, `red!50!black`; `cssColour`
  shows a mix; see **Colours** under the named styles), width,
  dash, tips (`->`, `<-`, `<->`, and arrows.meta's `-Stealth`, `Stealth-`,
  `Stealth-Stealth`, `-Latex`, `Latex-Latex`, `-To`, `-Circle`, `|-|`),
  opacity, corners (`rounded corners`, or with 1, 2, 4 or 8 pt). With nothing selected
  it is **New shapes**, the style the tools draw with; with several
  selected a change goes to each that can take it, one transaction.
- **Shape** (the owner's addition): a node's Shape list: `rectangle`,
  `circle` (TikZ's own); `ellipse`, `diamond`, `regular polygon`, `star`,
  `trapezium`, `isosceles triangle` (shapes.geometric); `rounded
  rectangle` (shapes.misc). **Sides** writes `regular polygon sides=n` or
  `star points=n` (3 to 30), read only for other shapes. **Inner sep**
  and **min. size** take a length with a unit (`inner sep=4pt`, `minimum
  size=1cm`). The node tool draws with the panel's shape.
- **Shadings** (the owner's addition; `shadingOf`, `setShading`,
  `shadingEntries`): a Shading list (none, top to bottom, left to right,
  ball) with colour choosers for the ends and an optional middle, an angle
  (`shading angle`, written when not 0), and "in place of the fill". A
  shading writes `top color=…, bottom color=…` (`left`/`right`, `middle
  color=`) or `ball color=…`; the item's `fill=` stays beside it unless
  "in place of the fill" is ticked, which removes it. None removes only
  the shading keys. A shading read in a form the panel does not make
  (`inner color`/`outer color`, `shading=name`, keys in a later option
  list) is shown read only, with the reason.
- **Patterns** (the owner's addition): a Pattern list of the patterns
  library's twelve (horizontal lines, vertical lines, north east lines,
  north west lines, grid, crosshatch, dots, crosshatch dots, fivepointed
  stars, sixpointed stars, bricks, checkerboard) and **pattern color**.
  Under XeTeX the picture's page showed no patterns or opacity (stage 4's
  resource note), and the Inspector said so below the fields, until
  "XeLaTeX: patterns and opacity, as built" below; the note is gone.
- **Libraries** (`libraries.ts`): `librariesNeeded` reads which of
  `TIKZ_LIBRARIES` (arrows.meta, positioning, shapes.geometric,
  shapes.misc, patterns, calc) a picture's text needs (a meta tip, `right=of`,
  a geometric or misc shape, `pattern=`, `$…$` coordinates). The picture
  session loads those the main file's preamble does not, in the job's
  first line at `\begin{document}` (`librariesLine`; `\usetikzlibrary` in
  the body fails in vertical mode). The job then differs from its first
  line, so it runs from the start and does not open from the paper's
  checkpoint (stage 7) until Apply has put the library in the preamble;
  with none missing, the job is the paper's up to the picture. Apply sends
  those the text needs that its base did not; the project window adds
  the ones the main file's preamble lacks (`usetikzlibraryChange`: after
  the last `\usetikzlibrary`, else after the line that loads TikZ) through
  `outsideEditSpec` in the same transaction as the picture when the
  picture is in the main file (one Undo for both), else as an outside
  edit of its own in the main file.
- **Arrange** (a tab beside the Inspector; `arrange.ts`, `draw.ts`): align
  left, centre across, right, top, centre down, bottom (to the outermost
  edge, or the middle of the centres), distribute across and down (equal
  gaps, the outermost staying) for items that `translateItem` can move
  (a node placed relatively, an item following a node, shown items are
  left out, and the count said); Forward, Backward, To Front, To Back (⌘],
  ⌘[, ⇧⌘], ⇧⌘[: swap with the next or previous top-level item, or move to
  the end or start); Group (⌘G, `\begin{scope} … \end{scope}` where the
  last of them was, indented one more), Ungroup (⇧⌘G, a scope without
  options); Duplicate (⌘D, a copy after each moved by a grid step, its
  nodes renamed); Delete (⌫, with its own lines and a comment line after
  it). A node's text edited in place by a double-click (`setNodeText`).
- **Grid**: the canvas bar's Grid draws the snapping grid under the
  outlines (axes and every whole unit stronger), for axis-aligned
  pictures, at most 600 lines.
- **A new picture.** Insert → Picture… (Figures and Tables) adds
  `\usepackage{tikz}` if no package that loads it is there, links an empty
  range at the cursor (refused in a picture and in the preamble) and opens
  a window whose state is `fresh`. The page starts from the empty
  environment, not undoable, and while TeX draws nothing it shows a
  surface of its own (the grid, the origin) to draw on. A bar above the
  canvas offers "in a figure", a caption and a label. Apply puts the text
  on lines of its own at the line's indent, in `\begin{figure}[htbp]` with
  `\centering`, `\caption{…}` and `\label{fig:…}` when asked; the editor's
  link and the core's become the picture inside (`mapPoint`, `pictureIn`).
- **Save as Figure File…** (the window's title bar): a name, offered from
  the figure's label; the project window writes `figures/<name>.tex` with
  the window's text through `api.fs.write` (the project write path:
  inside the project, an existing file refused, `figures/` made), then
  applies `\input{figures/<name>}` in the picture's place, with any
  libraries, as one Undo in the paper. Main closes the window.
- **Settings**: none. The design names none for stage 5, and the grid and
  snapping choices stay in the canvas bar.
- **Tests.** `packages/tikz/test/draw.test.ts` (each tool's statement and
  its manner, styles with shapes, shadings and patterns, names, remove,
  duplicate, order, group and ungroup with comments, libraries and the
  preamble line; typeset round trips through the oracle: nodes of every
  shape, a ball shading, a pattern, a pen path, a group, an order),
  `packages/app/test/picture-draw.test.ts` (snapping, constraints, edges
  to nodes and naming, statements in millimetres, align and distribute on
  the hands capture), `picture-model.test.ts` (the new keys, an empty open
  request, the Apply extra and the figure name checked), core
  `link.test.ts` (`mapPoint`, `pictureIn`) and `integration/picture.test.ts`
  (a new picture typeset with its libraries, filled by its Apply), editor
  `picture-link.test.ts` (a new picture alone and in a figure, a library
  in the same Undo). `e2e:picture` "draw" (a rectangle and an arrow drawn
  with the mouse, in the source and the structure list; arrows.meta tips;
  a fill typed as `blue!30`; a shading and the canvas changed; a node's
  shape and its typeset outline changed; an ellipse with a pattern and the
  canvas changed; a node typed in place; two nodes aligned; an edge naming
  its node; Apply adding the three libraries, one Undo taking both back),
  "new" (Insert → Picture…, drawn on the empty surface, applied in a figure
  with a caption and label, one Undo), "figure" (`figures/x.tex` written,
  `\input{figures/x}` in place, the window closed).
- **Left for later**: §8 stage 6 (transformations, blocks, layers,
  clipping, decorations, `in`/`out` handles, smart guides); named styles
  (listing and applying them); colours of the document's own in the
  palette; a selection rectangle; a label on an edge; `-|`, `|-` and bent
  edges from the tool (they can be typed, and are edited as stage 4 edits
  them).

### Stage 6, as built (2026-12-23)

The model is in packages/tikz (`transform.ts`, `angles.ts`, `scope.ts`,
`clip.ts`, `layers.ts`, `decorate.ts`, `polygon.ts`, `guides.ts`); the
window's side is in `src/picture/` (`transform-hands.ts`,
`curve-hands.ts`, `clip-hands.ts`, `layer-lines.ts`, `smart.ts`,
`fields.ts`, and `main.ts`). Each gesture is one transaction in the
source pane, one Undo there, and Apply is one Undo in the paper.

- **Turn and scale with handles.** One item selected with the Select
  tool shows a round knob above its outline, on a stem, and a square
  handle at each corner of the outline.
  - Drag the knob to turn it about its centre: ⇧ snaps to 15°. Drag a
    corner to scale it about its centre, along x and y apart: ⇧ keeps the
    proportions. The outline follows while dragging (`rotationOnCanvas`,
    `scalingOnCanvas`); the edit is made once, on the text as it was when
    the drag began, in the frame in force before the item's options
    (`frameBefore`).
  - A path statement or a scope gets `rotate around={θ:(x,y)}` or
    `scale around={s:(x,y)}`, or `shift`, `xscale` and `yscale` when the
    factors differ (`rotateAbout`, `scaleAbout`), merged into a key of the
    same kind about the same point (`rotate=30` turned by 15° about the
    origin is `rotate=45`).
  - A node or a matrix turns and scales about the point it is placed at,
    in its own options: `rotate=`, `scale=` (`rotateNode`, `scaleNode`),
    one factor (the corner's distance from the centre).
  - No handles (`transformTarget` says why) for a shown item, a
    `\coordinate`, a layer's `pgfonlayer` (its items turn), or an item TeX
    drew nothing of that the editor can place.
  - **Inspector → Transform**: **Rotate** (degrees) and **Scale** (a
    factor): the item's own, as its options write them first; a new value
    turns or scales it by the difference about the same centre.
- **Curve handles.** A statement whose first to-path is `to[…]`
  (`bend left`, `out=`/`in=`) shows a round handle on a line from each
  end: **out** (the direction it leaves its start) and **in** (the
  direction it comes into its target), dragged in 5° steps, writing
  `out=`/`in=` where the keys are (`setToAngle`); a bent one shows a
  **bend** handle at the middle, dragged sideways (`setBend`: `bend
  left=θ`, `bend right=θ`). **Inspector → Curve**: **Out**, **In**,
  **Bend** (degrees; negative is to the right) and **Looseness**
  (`setLooseness`).
- **Shown items move as a block.** A `\foreach`, a scope, an item drawn
  by the author's command: dragged, or nudged with the arrow keys, it
  moves by a `shift` (`moveAsBlock`): a scope's own `shift` changed, or
  a `\begin{scope}[shift={(dx,dy)}] … \end{scope}` put round it, its own
  text untouched. The drag snaps its box to the grid and the guides.
- **Group and Ungroup** have one implementation: scope.ts's `wrapItems`
  and `unwrapScope` (`arrange.ts` `groupItems` and `ungroup` call them),
  which keep the author's indentation and the comments between items.
- **Clipping** (Arrange → **Clip**): **Rectangle** and **Ellipse** clip
  the selected items to a rectangle, or an ellipse through its corners,
  round what TeX drew for them: a selected scope gets a `\clip` as its
  first statement (replacing one already there); other items are wrapped
  in a scope that starts with it (`clipItems`), written in the frame
  inside the scope (`frameInside`), and the new `\clip` is selected.
  A selected clip shows its shape's handles instead of its points: a
  rectangle's four corners, an ellipse's radii (east and north; ⇧ makes
  it a circle, `circle [radius=…]`), snapped as points are (`setClip`).
  **Remove** takes the selected clip, or the selected scope's, away
  (`removeClip`).
- **Layers** (Arrange → **Layers**): **Send to Back** and **Bring to
  Front** move one item onto the back-most or front-most layer where it
  stands in the source (`sendToBack`, `bringToFront`: a `pgfonlayer`
  round it), so a node is still named before what refers to it; the note
  below says the item's layer and the paper's order. When the paper has
  no layer there, the window asks for one: Apply sends the
  `\pgfdeclarelayer{background}` (or `foreground`) lines and one
  `\pgfsetlayers{background,main,foreground}` with the order
  (`layer-lines.ts` `preambleLinesFor`, from the preamble the window was
  given; nothing when the paper declares them, or loads the backgrounds
  library for `background`). The project window adds them after the
  preamble's last such line, or after the line that loads TikZ, in the
  same transaction as the picture (editor `preambleChanges`): one Undo.
- **The preamble reaches the window as data.** The project window sends
  the paper's preamble (the main file's text up to `\begin{document}`)
  with the open request; main accepts it only from the picture's parent
  window, checks it as it checks picture text (`isPictureText`: at most
  1 MiB, no NUL), and gives it only to that picture window, in its state
  (a snapshot: it does not follow later edits). The window reads it with
  one linear expression (`paperLayers`) and never writes it anywhere.
  Lines going back are checked by main (`checkPreambleLines`: at most 8,
  each exactly `\pgfdeclarelayer{NAME}` or `\pgfsetlayers{…,main,…}`,
  NAME by `LAYER_NAME`), and the editor drops lines the preamble has.
  (The review's preferred route, the core session reading the preamble
  from the parent session, needs session changes; it is left for later.)
- **Decorations** (Inspector → **Decoration**, for a path): **Kind**
  (none, snake, zigzag, coil, random steps, bumps, brace), **Amplitude**
  and **Segment** (lengths; empty for TikZ's default), **mirrored**
  (`setDecoration`, `clearDecoration`: `decorate, decoration={snake,
  amplitude=2pt}`). A note says the library it needs
  (`decorations.pathmorphing`, `decorations.pathreplacing`); Apply adds
  it as stage 5 adds libraries. A decoration the panel does not make is
  read only, with the reason.
- **Polygon and star tools** (keys **G** and **S**, after the palette's
  ellipse; neither key was taken by `MENU_KEYS` or the window). Drag from
  the centre to a corner (a point): a corner at the top, or, with ⇧, the
  first corner where the pointer is, by 15°. Written as a plain path of
  absolute points (`shapeStatement`, `polygonPath`, `starPath`), so every
  corner is a handle: `\draw (1,2) -- (0,1) -- (1,0) -- (2,1) -- cycle;`.
  The centre and radius snap to the grid. **Inspector → Polygon: Sides**
  (3 to 24) and **Star: Points** (2 to 24), for the next one drawn.
- **Smart guides** (`smart.ts` over packages/tikz `smartGuides`) while
  dragging a point, an item or a block, and while drawing: other items'
  edges, centres and points, equal gaps, the dragged thing's own x or y.
  Dashed pink lines show the guides used; on each axis a guide within 6 px goes
  before the grid, and the status line says which. ⌥ turns snapping and
  guides off.
- **Polish.**
  - The canvas has a 56 px margin round the picture's page (the viewer's
    new `padding` option), so a handle or a drawn shape at the edge can be
    reached.
  - The side panel folds away: the ▾ button at the end of the
    Inspector/Arrange tabs hides it (▸ shows it again).
  - The canvas bar's hint wraps to two lines and is cut only in a narrow
    window; its tooltip has all of it.
  - The edge tool: Inspector → **Label** (with nothing selected and the
    edge tool chosen) gives the next edge a label at its middle,
    `node[auto] {label}` (`\draw[->] (a) to[bend left] node[auto] {$f$}
    (b);`); the route list (`--`, `-|`, `|-`, bend left, bend right) was
    stage 5's.
- **Fixes the e2e steps found.** The node a handle turns is the match's
  own (the window's parse is not the typeset's, so identity comparisons
  failed); the page's text layer takes no pointer (a turned node's
  unturned text lay over the overlay); a filled item is hit inside (a dot
  was all inside, and missed); a double-click is heard on the canvas box
  (pointer capture retargets it); a field committed by Return is not
  committed again when the Inspector is drawn anew. Two in the picture
  session (core `session.ts`, `picture-candidates.test.ts`): the step that
  delivered a run's result said there was nothing left to do even when a
  newer candidate had come during the run, and the actor, which takes a
  kick between two steps as seen by the next, went idle with it never
  typeset (a drag's last candidate, now and then: the canvas waited for
  good); and a paper with no edit in the main window was linked at the
  window's version (1) rather than 0, so its first edit was taken as
  seen and the link's copy of the paper fell behind.
- **Fixes the documentation pass found.** A new picture showed a red "!"
  ("invalid page number: 1") and no text from its first node on: the
  preview's live document (`raster/feed.ts` `LiveFeeder`) had its catalog
  one above the first page's highest object, and the next page's tree
  took that number when the font took the old tree's; the catalog now
  moves first. A smart guide from the dragged item's own old place wrote
  `at (5.01,0)` for (5,0): the dragged item guides only by its other
  points, and where the grid snaps it wins over a guide less than a pixel
  from its line, and where the pointer itself is on the grid's line. A matrix's selection box, turn and scale handles and
  guides are its own node's (`matrixNodeOf`): its cells' records are in
  their own coordinates, and stretched the box to the origin. A node's
  first option list goes right after the command (`\node[red] (a)`). The
  Inspector's words fit what is editable (`inspectorWords`: a repeat's
  loop, a shown matrix, a block move). The canvas bar's hint is never
  cut: beside the controls when the longest fits on two lines, else
  above them; an empty picture's zoom says 200%, its buttons off. Stroke
  knows the document's own colours (style.ts with `documentColours`), so
  a bare `ink` is the stroke, shown and replaced.
- **Tests.** packages/tikz: the stage 6 model's (`stage6.test.ts`,
  `stage6-run.test.ts`, `stage6-corpus.test.ts`: every corpus picture's
  items turned, scaled and shifted, each landing within 0.3 pt of where
  TeX puts it). `packages/app/test/picture-wire.test.ts` on live captures:
  the transform target and handles of a path, a node and a scope, a
  rotation and a scaling written and typeset again to where the preview
  put them; out, in and bend dragged; a clip made, its corner dragged,
  removed, and an ellipse on a shifted scope; the layer lines.
  `picture-draw.test.ts`: the polygon and star keys and statements, edge
  labels. `e2e:picture` "wire": a node turned by its knob with ⇧
  (`rotate=90`), an out handle dragged, a `\foreach` dragged as a block
  (a scope with a shift round it), a point dragged onto another item's
  level by a guide (not the grid), a snake chosen and its library added
  on Apply, a star drawn; each in the source and typeset (the canvas
  changes).
- **Left for later**: slant handles; a selection rectangle; named
  styles; the preamble from the core session rather than relayed by main;
  clip shapes other than a rectangle and an ellipse; layers other than
  the background and foreground the window declares.

### Stage 7, as built (2026-12-22)

Opening a picture session from the paper's own checkpoint
(`core/src/picture/fork.ts`; the session in `session.ts` `#open`). No
engine change.

- **The job is the paper's up to the picture.** `\tfthis` is no longer
  defined on the main file's first line (stage 2) but where the picture is:
  the link's range starts with `defineHere()` (`picture/macros.ts`), stage
  1's first line made `\global`, read in a group that gives `:` `=` `-`
  `` ` `` `.` `_` their catcodes at the job's start, so a document that
  made one active by then (babel's shorthands) reads the same definition.
  The picture session's main file is then the paper's own, and up to the
  picture's first character its job reads what the paper's does. A
  checkpoint the paper's session took before its run read that far is a
  checkpoint of the picture's job. That is why the result is exact: the
  checkpoint system's own rule (a checkpoint stands while nothing it
  read before has changed) decides which ones serve.
- **Reading the paper's state.** As a saved session is read back
  (`docs/06` §4, `persist/state.ts`), but in memory: `captureFork` writes the
  paper's host side (VFS world, timeline, journal, checkpoints' host
  halves) as bytes, and `decodeFork` reads them back for the new host
  (`Vfs.adoptWorld`, `EngineHost.adoptRenewed`). The session's own files
  (the main file and the picture's file at the link's version, the macro
  file) are then applied as changes, and the journal's invalidation says
  where they first differ: the picture's line (`read of /p/main.tex at byte
  N`), or the picture's file's size probe for a picture in an `\input`
  file. The latest checkpoint before that point whose `.aux` was not
  injected (`AuxState.clean`: an injected checkpoint is right for the
  paper's next run, not for a job that reads the `.aux` as it is) is copied
  into the new instance and taken in the session's store at once
  (`EngineHost.adoptCheckpoint`: `copyInto` with `fresh`, as the names probe
  does, then `PagedCheckpointStore.takeKnown`, which reads only the pages the
  checkpoint may hold). Nothing is awaited from the state's capture to the
  copy, so the paper cannot change in between; its session and store are
  only read.
- **When the paper is at rest.** `Conductor.forkable`: settled, nothing
  pending, no pass kept, no figure job or conversion out, the run finished
  or parked after preparing the cursor's checkpoints (`07` §3). Edit Picture
  is chosen with the cursor in the picture, so the paper has usually
  prepared a `line` checkpoint just before it: the picture session opens
  from there and runs a line or two. While the paper is typesetting, the
  session waits up to 300 ms (`forkWaitMs`) for it to rest.
- **Falling back** to booting as before, the reason in
  `PictureSession.opening` and, with `TEXFORGE_DEBUG_PICTURE=1`, on stderr
  (`picture session: booted, not opened from the paper's checkpoint: …`):
  the paper not at rest after the wait; no engine or boot checkpoint in the
  paper's session; another engine build, format or preview mode; no clean
  checkpoint before the picture; the state not readable (an exception is
  caught and told). `fork: false` and `defineAtTop` (stage 2's job) always
  boot. A picture in another file is not a fallback. A change in the main
  window before the checkpoint opened from runs again in the session as any
  change does, from the session's own checkpoints (§3.3); a session that
  starts again (its parent did) opens from the paper again if it can.
- **The first result** reports `ms.restore` as the copying in and
  `ms.from` as the paper's checkpoint's kind (`03` §7; a booted session
  says `none`).

**Measured** (Apple M4 Max; ms from `picture-open` to the first result,
the session in the same process as its paper):

| | From the paper's checkpoint | of which copying in | Booted |
| --- | --- | --- | --- |
| pdfLaTeX, the test's paper, three pictures (pages 1 and 2, an `\input` file) | 54 to 62 | 20 to 27 | 255 to 284 |
| LuaLaTeX, the same | 67 to 88 | 31 to 39 | 442 to 479 |
| XeLaTeX, the same | 94 to 126 | 50 to 80 | 371 to 426 |
| pdfLaTeX, the cursor in the picture (the paper parked at its `line` checkpoint) | 36 | 21 | 253 |

(`picture-open.test.ts`, load average 6.) `measure:picture` (medians of
three, load average 11): the spikes' four pictures 73, 105, 125 and 75 ms
from the paper's `preamble` or `page` checkpoint, against 323, 354, 378 and
423 booted; the picture on page 105 of the long paper 103 ms (copying in
34, from a `page` checkpoint) against 524; picture 2 with LuaLaTeX 154
against 593, with XeLaTeX 164 against 509. A paper that has settled
without the cursor in the picture has no checkpoint closer than its last
`page` or `preamble` one, so the run from there is most of the rest; the
copying in is 18 to 60 ms (writing and reading the state 9 to 24 ms: 0.6 to
3 MB of host state for these papers; the copy and the take the rest,
largest for XeLaTeX's memory).

**Memory.** A session opened from the paper holds what a booted one holds:
its own instance and its own store (128 MiB + 64 MiB with pdfLaTeX, 154 +
128 with LuaLaTeX, 361 + 192 with XeLaTeX on the spikes' paper; the
process's resident size +129, +157 and +365 MiB for one, as booted). The
paper's state as bytes lives only while it opens. Closing lets the instance
and every checkpoint go (the test checks the store empty and the engine
gone); the resident size follows as V8 returns the memory.

**Exactness** (`picture-open.test.ts`): for pdfLaTeX, LuaLaTeX and XeLaTeX,
for pictures on pages 1 and 2 and in an `\input` file, the capture's bytes,
the box and the page's pixels are those of the booted session and of stage
2's job, at the open and after an edit of the candidate (restored from the
session's own `line` checkpoint). Also: a change before the checkpoint
opened from; a label the paper injected (a clean checkpoint before it is
chosen); the paper parked at the cursor; a picture inside `\resizebox`'s
argument under babel French's active colon; the paper's store unchanged.

### Stage 8a, as built (2026-12-23)

Repeats, matrices, plots and inline pictures. The model is in
packages/tikz (`repeat.ts`, `matrix.ts`, `plot.ts`, `inline.ts`, and
`arith.ts`, a small part of pgfmath for their numbers); the window's side
is `src/picture/structure-hands.ts` (`matrixView`, `repeatView`) and
`main.ts`.

- **A `\foreach` is one item.** It is listed once ("Repeat …"); selected,
  each copy TeX made is outlined on the canvas (`repeatCopies` ties the
  run's statements to their iterations; a tooltip says the copy's
  values, `\i=2`). Dragged, it moves as a block (stage 6). A repeat of
  more than 2000 copies, or more than a MiB of their text, nested ones
  counted together, is not taken copy by copy and says so
  (`COPY_LIMIT`, `COPY_TEXT_LIMIT`).
  - **Inspector → Repeat**: **Variables** (read only), **List** (the
    values as pgffor reads them, `1,2,3` or `1,...,5`; read only when the
    list is a macro), **From**, **To** (a numeric range), **Step**,
    **Copies** (a numeric list keeps its start and step), and **Unroll**
    (the copies written out as plain statements, each editable;
    `unrollRepeat`). `setRepeatList`, `setRepeatRange`, `setRepeatStep`,
    `setRepeatCount`; a list they cannot change (a macro, letters) is said
    in the status line.
  - **Make Repeat** (Inspector, for one path statement): its absolute
    `(x,y)` points varied along x by a `\foreach` of three copies a unit
    apart (`makeRepeat`): `\draw (0,0) -- (1,1);` becomes
    `\foreach \x in {0,1,...,2} \draw (\x,0) -- (\x+1,1);`.
- **Matrices.** A selected `\matrix` shows each cell's box (`matrixCells`:
  pgf's layout redone from the cells' extents and separations, checked
  against the run's matrix node to 0.05 pt; an empty cell's box from its
  row's and column's). Click a cell to choose it; double-click it to edit
  its text in place (`setCellText`; an empty text is allowed).
  - **Inspector → Matrix**: **Size** (rows × columns), **Cell** (the one
    chosen), **Row: Above, Below, Delete**, **Column: Left, Right,
    Delete** (`insertRow`, `deleteRow`, `insertColumn`, `deleteColumn`),
    **Row sep** and **Column sep** (`setMatrixSep`). Inserting or deleting
    renumbers the picture's `m-r-c` references to the cells that move
    (`cellReferences`, `referencesTo`); a reference left naming no cell is
    said in the status line.
  - A matrix whose cells cannot be placed (a transformed matrix node,
    separations the model cannot read and cannot solve) says why under
    the fields; the edits still work on the text.
- **Plots.** The structure list reads the plot first (`describeStatement`):
  "Plot of 3 points" for `plot coordinates`, "Plot (\x, {sin(\x r)})" for
  an expression (squashed to 24 characters), `plot file` and `plot
  function` named and shown (gnuplot's points are computed outside TeX).
  - **Inspector → Plot** for an expression: **Domain** (from, to),
    **Samples**, **x** and **y** (the expression's parts, as text),
    **smooth** (`setPlotDomain`, `setPlotSamples`, `setPlotExpression`,
    `setPlotSmooth`). Each setting is read where TikZ takes it from (the
    plot, its statement, a scope, the picture; the tooltip says which) and
    written in the plot's own options unless it was found in the plot or
    its statement.
  - The points of `plot coordinates` are handles: dragged, a point moves
    (`movePlotPoint`, snapped as any point).
- **Inline `\tikz`.** Edit Picture with the cursor in `\tikz{…}`,
  `\tikz[…]{…}` or `\tikz … ;` opens it like an environment (editor
  `pictureToLink` finds it; the link tints it in the paper).
  - A shape drawn goes in its braces, on its line (`insertInlineStatement`;
    a `;` form is put in braces first: `\tikz \fill (0,0) circle (2pt);`
    becomes `\tikz {\fill (0,0) circle (2pt); \node[draw] at (1,0) {N};}`).
  - Delete takes one item and the blank before it (`removeInlineItem`).
  - An edit whose result would no longer be the inline picture, to the
    end of the text, is refused (`breaksInline`), so Apply keeps it
    inline, one Undo.
  - Arrange → **Picture: Make Display Picture** turns it into a
    `tikzpicture` environment in place (`toEnvironment`).
- **Tests.** packages/tikz `stage8.test.ts` (repeats, ranges as pgffor
  counts them, the copy budget, matrices, plots, inline pictures; live
  captures with `MPTIKZ_DIR`), `matrix-renumber.test.ts`.
  `picture-wire.test.ts` "matrices, repeats and plots" on a live capture
  (the cells' boxes hold TeX's lines, a cell's text set, a row inserted
  and `m-2-1` renumbered to `m-3-1`, the copies `\i=1..3`, a plot point
  dragged), `picture-hands.test.ts` (the plot's label),
  `picture-model.test.ts`. `e2e:picture`: "hands" (a plot's Samples set
  to 5, the canvas changed), "wire" (a point of `plot coordinates`
  dragged; a matrix cell's text edited and a row inserted, three rows
  typeset), "inline" (a node drawn in a `\tikz` in a line goes in its
  braces, Apply keeps it inline, one Undo).
- **Left for later**: a repeat's body edited by handles on one copy (each
  copy's points are the body's, so a drag would need to say which copy
  it changes); `matrix of nodes` cells' options in the Inspector; adding
  and removing points of `plot coordinates` from the canvas (the model
  has `insertPlotPoint` and `deletePlotPoint`).

### Stage 8b, as built (2026-12-22)

beamer overlays, plain TeX and the `latex` route (dvips), in the capture
and the picture session. No window code and no engine change; the
window's part is listed at the end.

**beamer.** A frame is typeset once per slide: beamer runs its body again
for each (`\beamer@doseveralframes`). The body of a frame that is not
`fragile` is read as an argument once, so every line of it reports the
`\end{frame}` line; a `fragile` frame's body is written to `<jobname>.vrb`
and read from there on each slide. Either way the picture is typeset on
every slide, and differently: TikZ's own specifications (`\draw<2->`,
`\draw[red]<2->`, `\node<2->`) wrap the statement in `\alt<…>`, so on
other slides it is not typeset at all.

- **The slide** is chosen in the job, without changing the paper: the
  link's range starts, after `defineHere()`, with `slideHere(n)`
  (`picture/macros.ts`), which defines `\tf@slide`; `\tfthis` then asks
  for the capture only when `\beamer@slideinframe` is n. Without it, the
  capture is of the first slide the picture is typeset on. The macro file,
  read again on each slide by the `\tfthis` that `defineHere()` defines
  there, keeps its first `\tfthis` (`\tf@this`) and ends.
- **Records** (additive; the format stays 1): `SLIDE <slide> <pauses>`
  after `BEGIN` in a frame (beamer's pause counter where the picture
  begins, what `+` and `.` count from); `SLIDES <n>` then `END` when the
  frame ends without the picture on the slide asked for; and, at the
  frame's end once the capture is closed, `<jobname>.tfslides` holding
  `SLIDES <n>`. The count is `\beamer@slideinframe` when beamer writes the
  frame's slide entry (`\beamer@writeslidentry`, wrapped; called once per
  frame, after its slides). packages/tikz `readCapture` gives `slide` and
  `slides`, `readSlides` reads the file.
- **The protocol** (additive): `slide` on `picture-open` and
  `picture-text`, kept until another is named (a slide is chosen by a
  `picture-text` with the same text and a new id); `PictureResult.slides`
  (`slide`, `count`, `pauses`, `items`), absent outside a frame; a new
  message `picture-slides` (`id`, `epoch`, `slides`).
- **The count.** The run stops at the picture's page, before the frame
  ends. When the count is not known for the text, the result goes out
  with `count: null` and the run reads on to the frame's end (the slides
  after the one asked for), then sends `picture-slides` for that result.
  The count is kept for the text's overlay signature (packages/tikz
  `overlaySignature`: every `<…>` and `\pause` in order): an edit that
  changes no specification gets the count with its result, at no cost;
  one that does learns it again. A change from the paper before the
  frame's end drops it; a new text while reading on drops the reading.
  A slide past the count is `missing`, with the count.
- **The items' slides** (`slides.items`, aligned with
  `flatItems(parsePicture(text).items)`, scopes included) come from
  packages/tikz `overlay.ts` `itemSlides`: a statement's own
  specification; `\only`, `\uncover`, `\visible`, `\invisible` and
  `\onslide` with an argument (one item each, specification included,
  before or after the argument); `\onslide<…>` and `\pause` with no
  argument for what follows them in their group; `\alt`, `\temporal`,
  `\alert`, `\action`, `\structure` on every slide. Parts of modes other
  than `beamer`, `presentation` and `all` are left out; an action
  (`alert@2`) hides nothing. `+` and `.` count from the capture's pause
  counter, a specification with a `+` adding one once, as beamer does.
  Said with a reason (`slides: null`, `why`) rather than guessed: a `+` or
  `.` after a command whose argument holds a `\pause` or a counted
  specification (beamer counts those on some slides only), and an option
  with a specification (`visible on=<2->`, a style of the document's).
- **What is captured.** A statement with its own specification has no
  `S` record on slides it is not on: the check says `shown`, code `slide`
  (`not on slide 1 (<2->)`), and the report groups them. `\only` typesets
  nothing on other slides either. `\uncover`, `\visible`, `\invisible` and
  `\onslide{…}` typeset their argument on every slide, covered (invisible
  or transparent), so it is captured on every slide: its outline is there
  while the page shows nothing. `itemSlides` says on which slides it is
  seen.
- **Edits.** `setOverlay(text, item, spec | null)` gives replacements as
  `edit.ts` does: a specification there is replaced where it stands
  (before or after a statement's first option list, before or after a
  command's argument), a statement without one gets it after its command
  (`\draw<2->`), a beamer command before its argument; `null` clears;
  nothing when nothing changes; null for an item that takes none (a scope,
  `\foreach`, an author's command, `\pause`).

**Plain TeX.** Formats `plain` (pdfTeX) and `luatex` (plain LuaTeX) are
accepted. The job's first line set catcodes with `` \catcode`\+ ``, which
plain TeX cannot read in a definition (`\+` is `\outer`); it now gives
them by number (`job.ts` `prelude`). The parser reads `\tikzpicture …
\endtikzpicture`, `\scope … \endscope` and `\pgfonlayer … \endpgfonlayer`;
`find.ts` finds the plain form and the link (`link.ts` `pictureAround`)
maps it. An inline `\tikz` stays a block in plain TeX as in LaTeX.
ConTeXt stays out.

**The `latex` route** (format `dvilatex`, pdfTeX writing DVI). The
picture's page needs two things an ordinary DVI page gets from LaTeX's
shipout hooks, which it ships past (`\tex_shipout:D`): pgf's PostScript
header (`\pgfutil@abc`/`\pgfutil@abe`, put in a box of no size on the page,
with `shipout/firstpage` when no page was shipped yet), and a
`\special{papersize=<wd>,<ht+dp>}` of the picture's size (dvips reads the
last one); `\hoffset` and `\voffset` are -1in (dvips puts the DVI origin an
inch in). The session takes the page's DVI from the instance's pages
(`DviFeed.pageDvi`: the preamble, earlier pages as skeletons, the page)
and has the paper's converter make it a one-page PDF (`madePage`: dvips
`-p =N -l =N`, Ghostscript `-dSAFER` pdfwrite, the conductor's cache
rules); it goes out as a `pdf-file` page, `box` its MediaBox, the tool's
messages among the diagnostics. Measured against pdfLaTeX's page of the
same picture (`picture-routes.test.ts`): the MediaBox is the capture's box
to Ghostscript's hundredth of a point (85.84 × 57.49 bp for 85.8363 ×
57.4899), and the red disc's pixels at 144 dpi lie where pdfLaTeX puts
them, but for its right edge, one pixel (0.5 bp) in. The capture has the
same paths, nodes and box as pdfLaTeX's; pgf's dvips driver places a
node's text by another transformation (its `T` and `U` records differ).

**Opening from the paper** (stage 7) works on all three unchanged:

| ms from `picture-open` to the first result | From the paper | Booted |
| --- | --- | --- |
| A frame (`routes/beamer.tex`, picture 1) | 63 to 66 | 544 to 569 |
| A fragile frame (picture 2) | 58 to 68 | 588 to 644 |
| Plain pdfTeX (`routes/plain.tex`) | 75 to 79 | 165 to 188 |
| Plain LuaTeX | 85 to 97 | 187 to 197 |
| The `latex` route (`routes/dvips.tex`), dvips.wasm and gs.wasm | 51 to 56 | 206 to 220 |
| The same with TeX Live's `dvips` and `gs` (the tests' stand-in) | 191 to 195 | 346 to 369 |

(Apple M4 Max, load average 6 to 12; two runs each.) A frame's run from the picture's
`line` checkpoint (taken while the frame's body is read) typesets the
slides up to the one asked for, and, when the count must be learnt, the
rest of the frame after the result.

**Limits.** Diagnostics from a picture in a frame that is not `fragile`
report the `\end{frame}` line, and from a `fragile` frame lines of the
`.vrb` file; they are now placed at their line, in the candidate and in
the paper's own diagnostics ("Context menus, gutter mark and beamer lines,
as built"). The count of a frame
restricted to some slides (`\begin{frame}<2>`) or of a handout is the
number of times beamer typeset it. `\againframe` typesets the picture
again later; the session captures its first frame. Items inside
`\only{…}` and the like are one item, shown.

**Tests.** packages/tikz `overlay.test.ts` (specifications, items' slides,
setting and clearing, the round trip with fast-check), `read.test.ts`
(plain form, specifications in the parse), `capture.test.ts` (the
records). Core `picture-routes.test.ts` on the made-up papers of
`corpus/tikz-pictures/routes/`, each with its golden `.report`
(`TIKZ_GOLDEN=write`): for both frames, the count after the first result
and with every later one; on every slide, an item with its own
specification has a captured statement exactly on the slides `itemSlides`
says; slide 2's page differs from slide 1's only inside the items that
come or go; the booted session gives the same captures and pixels on every
slide; a slide past the count; an edit that keeps the specifications keeps
the count, one that adds a slide learns 4. Plain pdfTeX and plain LuaTeX
give the same report, opened from the paper as booted, an edit from the
`line` checkpoint. The `latex` route as above.

**What the window needs** (stage 5's): a slide control, shown when a
result has `slides`: slides 1 to `count` (from the result, or from
`picture-slides` for its id when `count` is null), the current one
`slides.slide`; choosing one sends `picture-text` with the same text, a new
id and `slide`. The session keeps the slide across edits; the control
keeps showing it. A result `missing` with `slides.count` below the slide
asked for: go to the last slide. Items whose `slides.items[i].slides`
lacks the current slide are listed but drawn faint, with "slides 2–3" (or
`why`) in the structure list and the Inspector; those TeX drew nothing for
have no outline or handles (the check says `slide`); covered ones
(`\uncover` and the like) have an outline over nothing, shown faint. The
Inspector's field for the specification reads `overlayOf` and writes
`setOverlay` (an edit like any other, one Undo on Apply). New items drawn
on a slide get no specification unless the user gives one.

**The window's part, as built** (2026-12-23; `src/picture/slides.ts`,
`main.ts`):

- **The slide control** sits in the canvas bar, after the hint, only
  while the result shown has `slides`: ‹, a list "Slide n of N" (while
  the count is not known, "Slide n of …", with the slides up to the one
  shown), ›. Choosing a slide sends `picture-text` with the same text, a
  new id and `slide`; the session keeps it for the edits after, and a new
  session (the window reconnected) is opened with it. A `picture-slides`
  for the result shown fills in the count and the items' slides. A
  `missing` result whose count is below the slide asked for goes to the
  last slide, without the "not typeset" notice.
- **Items not on the slide shown** (their `slides.items[i].slides` lacks
  it) are listed faint, with "slide 2" or "slides 2–3, 5" beside them;
  an item whose slides cannot be told says "slides not told: …" (its
  `why`) and is not faint. Selected, such an item has no handles; a
  covered one (`\uncover` and the like, drawn on every slide) has its
  outline drawn faint and dashed over nothing. The items' slides are
  used only while the source pane has the typeset text's items.
- **Inspector → Slides** (in a frame, one item selected): **On slides**,
  the item's overlay specification without its angle brackets (empty:
  every slide; typed brackets are dropped), written by `setOverlay` as
  one edit; an item that takes none (a scope, `\foreach`, `\pause`) says
  so. Below it, "On slide 2", or "Not on slide 1: on slide 2".
- **Tests.** `picture-slides.test.ts` (the choices, the last slide, the
  words, the items off the slide, what is typed). `e2e:picture` "slides":
  a made-up beamer frame in its own document of the project; slide 1 of 2,
  the node of `\node<2->` faint with "slide 2" and without handles; slide
  2 chosen, the canvas changes and the node has handles; the dot set to
  `<2->` in the Inspector (`\fill<2->[blue] …`), still on slide 2, gone
  (faint) on slide 1, the canvas changing; Apply, one Undo.

### Context menus, gutter mark and beamer lines, as built (2026-12-23)

The main window's side of the picture editor (§3.1, §2.5).

- **The editor's context menu.** A right click in a picture Edit Picture
  opens (editor `context-menu.ts` `contextPictureAt`): a `tikzpicture`,
  an inline `\tikz`, plain TeX's `\tikzpicture … \endtikzpicture`, as the
  finder recognises them (packages/tikz `pictureAt`, the `\end` line
  included), not a library's diagram (`tikzcd` and the like), a picture in
  a macro's definition or a `.bib` file; a picture whose window is open
  counts by its link's range. Main's menu (main/editor-menu.ts) then has
  **Edit Picture** first, then what else was clicked in the picture (Rename
  Label for a `\label` in it, after a separator), then Cut, Copy and Paste.
  Chosen, the cursor goes where the click was and Edit → Edit Picture's own
  function runs (renderer `picture-links.ts` `editAtCursor`): a window for
  the picture, or its window brought forward. The target's kind
  `picture` (alone) or flag `picture: true` (with a key) is checked in main
  like the others. A word marked as misspelled keeps the spelling's menu
  (its handler runs first), in a picture too.
- **The preview's context menu.** A right click on a page (preview
  `view.ts` → controller `placeUnder`) gives the source line under the
  point and the page's most frequent lines. The line under the point is
  `sync.ts` `recordUnder`: the smallest cell containing it, else, in the
  same row, the nearest cell with a line to its left, unless another
  record stands between (a point record too). A picture's box has cells
  only for its left part (pdfLaTeX gives the box the `\end{tikzpicture}`
  line, a node's text its own line); the rest of the drawing has none, and
  inverse search's rule (the smallest containing cell, `recordAt`) finds
  the caption's left skip or nothing there (measured on the e2e paper).
  `picture-links.ts` `picturesAt` takes the line to the editor's text now
  (`lineNow`) and finds the picture whose lines hold it, its `\end` line
  included (editor `picturesOnLine`). In a beamer frame that is not
  `fragile`, every record of a slide has the frame's `\end{frame}` line
  (measured): that line gives the frame's pictures. A `fragile` frame's
  records are `<jobname>.vrb`'s; the page's records in the paper's files
  hold the frame's `\end{frame}` line (its headline and footline), which
  gives them. Main's menu (`previewMenu`, `preview:menu`) lists **Edit
  Picture**, or for a frame with several pictures **Edit Picture at Line
  N** for each (at most eight). Chosen, the picture is found again in the
  text as it is then, its file is shown with the cursor at its start (as
  inverse search shows a place) and Edit Picture runs. A click elsewhere on
  a page shows no menu. A figure file: the picture's lines are its file's,
  so a picture of `figures/x.tex` opens there; the editor's menu on the
  `\input{figures/x}` line offers nothing (Edit → Edit Picture does not
  open a picture there either).
- **The gutter mark.** While a picture's window is open, a bar in a gutter
  of its own beside each line of the link's range (editor `picture-link.ts`
  `pictureGutter`, `pictureMarksOf`), rounded at the first and last line:
  blue (`#2f6fde`, dark `#6ea0ff`), amber (`#d97706`, dark `#f5a524`)
  while the window has changes not applied. Its tooltip: "This picture is
  open in a picture window[, with changes not applied yet]. Click to bring
  the window forward." It follows the text as the link does, one per open
  window, and goes with the link (the window closed, or the picture's text
  deleted). The pending state comes from the window's existing `pending`
  message (the Apply bar's state, `doc() !== base`): main passes a change
  of it to the project window as `picture-pending` {link, pending}, and the
  editor keeps it (`setPicturePending`). A click on the mark sends
  `picture:focus` {link}; main brings that window forward (restored,
  shown, focused), only one of the sender's own windows.
- **beamer's lines** (core `conductor/frame-lines.ts`). beamer reads a
  frame's body before typesetting it: in a frame that is not `fragile`,
  every error reports the `\end{frame}` line (once per slide); a `fragile`
  frame's body is written to `<jobname>.vrb` and read back, so its errors
  report lines of that file. Placed:
  - **A `fragile` frame:** line k of the `.vrb` is the frame's title line
    (`\frametitle{…}`, for a title in braces on the `\begin{frame}` line),
    then the rest of that line if any, then the body's lines as written
    (measured). The line TeX showed with the error (its `l.k` level) must
    be in the source line; the project's TeX files the run opened are
    tried in order, the first frame that fits wins (without the shown line,
    only a file's one fragile frame).
  - **A frame that is not fragile:** the frame's body is searched, by TeX's
    tokens (TeX prints `\draw [red]` for `\draw[red]`), for what TeX showed:
    a context level's text up to the error and after it (the longest tail
    of it found, the best match of what follows); else the undefined
    control sequence (`<recently read> \foo`), a name the message gives in
    quotes (a key, the last part of a pgfkeys path, a shape, a function,
    `(in '1cmx')`), or the control sequence it begins with (`\bar allowed
    only in math mode`); the first occurrence. LaTeX shows only the top
    level and the file's line (`\errorcontextlines` −1), so a name used
    twice in a frame is placed at the first, and an error that names
    nothing (a missing semicolon) is not found: it goes to the frame's
    first picture's first line, with a note; a frame without a picture
    keeps TeX's line, with a note giving the frame's lines. Never at
    `\end{frame}` when a place is found.
  - **The paper's diagnostics** are placed by the conductor with
    `frameLines` (ConductorOptions, default false), which the application
    turns on (app core `session-factory.ts`); a note in the help says where
    TeX put it. Off, the diagnostics are TeX's, as a clean run's: the
    oracle compares those, and nothing it compares changed.
  - **The picture session** raises `\errorcontextlines` to 100 inside the
    picture in a frame that is not fragile (macros.ts `CONTEXT_LINES`,
    local to the frame's body; no line added), so every error shows the
    frame's body up to the error point, and places them in the candidate
    (`#frameLine`): `\end{frame}` errors found in the copy's frame, `.vrb`
    errors by the rule above. Not found: the candidate's line 1, with
    "(beamer reads a frame before typesetting it, and TeX reported the
    frame's end, line N: …)" on the message's second line (the lint
    tooltip shows it; the status bar the first line).
  - **Measured** (pdfLaTeX, made-up papers of core
    `beamer-lines.test.ts`, errors on known lines: an undefined control
    sequence, an unknown key, an unknown function, an unknown shape, a
    missing semicolon, one in node text, an unknown operator, `\bar` in
    text, in a frame, a fragile frame and a frame of two slides): the
    paper's session places 11 of 13 at their line (the missing semicolon
    at the frame's picture; the second of two uses of one undefined name
    at the first), the picture session 11 of 11 in its three pictures (the
    missing semicolon where TikZ noticed it, the next statement, as
    outside beamer).
- **Tests.** Editor `context-menu.test.ts` (`contextPictureAt`: the three
  forms, the `\end` line, a library's diagram, a definition, `.bib`, an
  open link), `picture-link.test.ts` (`picturesOnLine` with frames and a
  commented `\end{frame}`; the marks: lines, first and last, pending,
  following edits, gone with the link, several windows). Preview
  `viewer-sync.test.ts` (`recordUnder` on the measured records). App
  `editor-menu.test.ts` (the picture target and flag, the items, the
  preview's lines and items), `picture-links.test.ts` (`picture-pending`,
  focus, `picturesAt` with a fragile frame). Core `frame-lines.test.ts`
  (frames, `.vrb` lines, placement from LaTeX's and from the raised
  context, the fallbacks), `beamer-lines.test.ts` (above; without
  `frameLines`, TeX's lines). `e2e:picture-main`: the editor's right click
  (no menu on text, Edit Picture first, the window); the mark (four bars,
  pending after an edit in the window, the tooltip, a click brings the
  window forward, not pending after Apply, it follows an edit above, gone
  on Close); the preview's right click on a node's text (no menu on text
  outside pictures); a beamer paper with an error in a frame and in a
  fragile frame: marked at lines 8 and 13 in the editor and Problems, a
  right click on each slide opens its frame's picture, whose window says
  "Line 4: …" and "Line 2: …".

### XeLaTeX: patterns and opacity, as built (2026-12-23)

Stage 4's limit is gone: under XeLaTeX the picture's page draws pgf's
patterns and opacity as the paper does. No engine change.

- **The cause** (a made-up paper, measured). The picture's page
  (`\tf@ship`) is shipped by the primitive, past LaTeX's shipout hooks,
  and pgf's dvipdfmx driver gives each page its resources from
  `shipout/background`: its every-page code (`\pgfutil@abe`: `pdf:obj
  @pgfextgs <<>>` and the others once, then `pdf:put @resources
  <</ExtGState @pgfextgs /Pattern @pgfpatterns /ColorSpace
  @pgfcolorspaces>>`), then what waits for the current page
  (`\pgfutil@abb`: a pattern's `pdf:stream @pgfpatternobjectN`, a
  shading's or a fading's form; `\pgfutil@abc`: the dictionaries' new
  entries, `pdf:put @pgfextgs <</pgf@ca0.5 …>>`). The picture's page had
  `/Resources <</ProcSet …>>` only, while its content says `/pgfprgb cs`,
  `/pgfpat3 scn`, `/pgf@ca0.5 gs`; the paper's page has `/ExtGState 4 0 R
  /Pattern 5 0 R /ColorSpace 6 0 R`. Giving the picture's page the hook's
  material is not enough: those named objects, the patterns' streams with
  them, stay open to the end of the document (xdvipdfmx writes a named
  object when it is closed, or at the end), so the page named 4, 5 and 6,
  which the picture session never sees written, and stayed provisional.
- **The fix** (`tfcapture.tex`: `\tf@xbegin` before the picture and
  `\tf@xend` after it, in the shipped box). Before: in a box of no size,
  the hook's material, less pgf's Pattern dictionary (made but not named:
  the waiting entries need it), placed where the hook places it. pgf's
  forms begin at the DVI origin, their literals in the form's own
  coordinates: LaTeX's hook starts the material at 2`\hoffset`−2in across
  and 0 down, plain TeX's (and LaTeX's before 2020/10/01) at 0, 0, with the
  paper's `\hoffset` (kept by `\tf@page`). After: objects of the page's
  own, each closed, so written on the page: copies of pgf's ExtGState and
  ColorSpace dictionaries (a `pdf:put @resources <</ExtGState
  @tfcapExtGState>>` while the page names `@pgfextgs` copies the named
  object's entries into the new one: dvipdfmx's `safeputresdict`), and a
  Pattern dictionary of the patterns the picture sets, whose streams are
  closed with it (`\pgfsys@setpatternuncolored` and `…colored` are
  wrapped from where the macro file is read, to note their numbers). pgf's
  three dictionaries stay open, so the paper's later pages are those of a
  run without the macros (`tikz/test/resources.test.ts`, now with XeLaTeX's
  opacity drawn); a pattern's stream never changes once made. The file
  tests pgf's flags by name (`\tf@ifflag`): a conditional of pgf's written
  in it, which pdfTeX's driver does not define, would leave its `\fi` to
  end a skipped branch early.
- **Exactness** (`core/test/integration/picture-resources.test.ts`). A
  picture with a pattern and a fill opacity made on an earlier page, and a
  coloured pattern, a stroke opacity and a node's fill opacity first used
  in it: the picture's page is not provisional, its capture is the booted
  session's and matches every item, and its pixels at 2× are those of the
  paper's page where the picture is, every channel; an edit that brings a
  pattern and an opacity of its own gives a complete page, the booted
  session's. The same with pdfLaTeX. The test puts the picture at its
  page's lower left corner: a tiling pattern is laid on its page's own
  coordinates, and both engines round each coordinate to a thousandth of a
  point on the page it is on, so only where the two pages' origins
  coincide are the pixels the same. Elsewhere on a page the hatching is
  shifted by less than a tile against the picture's edges, with every
  engine, and edges differ by a few levels (at most 8 measured).
- **Shadings** first used in the picture were missing from XeLaTeX's
  picture page as well (their forms come with the hook's material); now
  drawn as the paper draws them (the test's ball and axial shading: every
  channel the same; mupdf moves a smooth shading's pixels by a few levels
  for a thousandth of a point, so the test allows that).
- **Left.** A fading or a transparency group under XeLaTeX is drawn as in
  the paper (measured), but the page stays provisional, shown stale: the
  form's own resources name pgf's dictionaries, which stay open. A paper
  with `\DocumentMetadata`, whose pgf resources go to LaTeX's PDF
  management (written at the end), lacks them on the picture's page with
  every engine (measured with XeLaTeX and pdfLaTeX).
- The Inspector's note about XeLaTeX (`picture-xe-pattern`) and the help's
  sentence are gone.

### Named styles and colours, the model, as built (2026-12-23)

The §5 rows "Named styles" and "Colours", as pure functions in
`packages/tikz` (`named.ts`, `colours.ts`, `colour-names.ts`), with no
window code. Every edit is a `Replacement[]` on the working copy; a
change to the preamble is data the project window checks and makes again
against the main file, as with a library. The window's part is listed at
the end.

**Reading styles** (`namedStyles(pic, preamble)`). The places are the
preamble's `\tikzset`, `\pgfkeys{/tikz/…}` and `\tikzstyle{name}=[…]`
(`+=` appends), and the picture's own options, its scopes' options and
`\tikzset` inside it. Only `/tikz/` names are read, with `.cd` followed.
The handlers read are `.style`, `.estyle`, `.append style`,
`.prefix style`, `.add style`, `.style 2 args`, `.style n args`,
`.style args={pattern}`, `.default`, and the `.code` family (listed, not
applicable). Each style comes with:

- its definitions in TeX's order, the chain in effect (the last that sets
  it afresh, then those that add to it), and where that is (picture,
  scope, preamble);
- its keys merged as text, and `sets`: what the style panel understands,
  read with style.ts's `fieldOf`, the styles it names opened in place
  (bounded: depth 8, at most 4000 entries);
- a swatch (stroke and fill as xcolor expressions, which `colourHex`
  resolves);
- the styles it uses, its arguments, pattern and default;
- `automatic` for `every …` (TikZ applies it by itself; never put on an
  item), and `scoped` for one defined only inside scopes;
- `applicable` and `editable`, with `why` when not.

A bare document colour (`\draw[ink]`) counts as the stroke colour, since
the palette's names are passed in (style.ts's `fieldOf` with `colours`; without
them it takes only the base names and mixes). `stylesAt(pic, preamble, item)` gives the
styles visible at an item: a scope's only inside it, and a `\tikzset`'s
only after it.

**Applying.**

- `applyStyle(pic, item, style, value?)` puts `name`, `name=v`,
  `name={a}{b}` or the pattern filled in first in the item's own options,
  in the list's manner. It gives `[]` when the item already has the style,
  replaces a different argument, and gives null for an automatic or code
  style or a missing argument.
- `removeStyle` takes the style off again; `appliedStyles` says which an
  item has (the checkboxes).
- `applyStyleToItems` and `removeStyleFromItems` work on a selection;
  items that take no options are skipped and returned.
- `coveredKeys` lists the item's own keys after the name that set what
  the style sets; they win over it in TeX. `dropCoveredKeys` is the
  separate edit that removes them.
- The keys read are those before a `….cd` in the list; after it, keys are
  another family's.

**Making** (`makeStyle(pic, items, name, {where, preamble, keys})`). The
style keys common to the items (or the keys chosen) become
`name/.style={…}`. It goes in the picture's options after the styles
already there, or in the preamble's last `\tikzset`, or on a new
`\tikzset{…}` line where Apply puts a library. On each item that has all
the keys, they are replaced by the name where the first of them was, in
one edit with the definition. Items lacking a key are returned as
skipped.

- Not taken as style keys: names, positions, transformations, `at`,
  `label`, `pin`, `remember picture`, and the like (`styleKeysOf`).
- `styleNameProblem` refuses a name that is taken, a TikZ key, a colour,
  or not `STYLE_NAME`. `proposeStyleName` gives `box`, `arrow` or `line`,
  numbered.

**Editing** a style where it is defined:

- `setStyleField(pic, preamble, style, field, value)` uses style.ts's
  writers on the definition's keys. A value goes in the last definition in
  effect that sets the field (so that it wins), else in the last
  definition in effect. Null removes the field's keys from every
  definition in effect.
- `setStyleKey` sets any key; `setStyleShading` sets the shading.
- The result, a `StyleEdit`, has the picture's replacements, the
  preamble's, and the preamble's intent. A bare `.style=value` is braced
  only when more than one entry results. An emptied list keeps its braces.
  `\tikzstyle`'s brackets stay brackets.

**The preamble side.**

- `PreambleStyleIntent` is one of define, set, key or shading.
- `checkStyleIntent` checks one from another process field by field: a
  plain name; key text on one line, braces paired, no `%`, at most 300
  characters, and nothing that ends the document.
- `preambleStyleChange(text, intent)` makes the change against the main
  file's current text.
- `stylesLine(preamble, intents)` is the session's
  `\AtBeginDocument{\tikzset{…}}`: each changed style set afresh, as the
  preamble will have it, so the working copy typesets before Apply.

**Colours** (`documentColours(preamble, pic?)`, a `Palette`):

- `colours` lists the document's own first, the preamble's then the
  picture's, in order. A name defined twice appears once, with its last
  definition. Then the name sets loaded, in load order, then xcolor's base
  colours.
- `sets` gives the sets loaded; `target` gives the target model.
- Each colour has its value in a core model, rgb in [0,1] and a hex.
- The commands read: `\definecolor`, `\providecolor`,
  `\colorlet[…]{}[…]{}`, `\definecolorset`, `\providecolorset`,
  `\definecolors`.
- The models: rgb, cmy, cmyk, hsb, gray, RGB, HTML, HSB, Gray, Hsb, tHsb,
  wave, named, model lists chosen by the target, and `core:m1/m2`.
- The sets come from package options, `\PassOptionsToPackage`, class
  options and beamer's `xcolor=`. A starred set only prepares its colours.
- Mixes follow xcolor's rules: in the first colour's model unless it is
  gray, an incomplete mix ending in white, complements, and extended
  expressions.
- An hsb colour has `cannotDraw`: pgf stops with "Unsupported color
  model".
- `colourValue`, `colourRgb` and `colourHex` resolve any expression
  against a palette. `defineColourChange(text, name, hex)` writes
  `\definecolor{name}{HTML}{RRGGBB}` after the preamble's last colour
  definition, else after xcolor or tikz.
- `colour-names.ts` holds the base colours (every model xcolor gives
  them), dvipsnames, svgnames and x11names, generated from the built-in
  tree's xcolor files.
- Not read: colour series, function expressions, the current colour `.`,
  `ps`, and custom `\rangeRGB`; these give null.

**Checked against TeX** (pdfLaTeX, the built-in tree, within 1e-4):

- **The log:** for each colour the paper writes xcolor's
  `\extractcolorspec` and its `\convertcolorspec` to rgb, and the model
  must give both. This covers every base, dvipsnames, svgnames and
  x11names colour, the document's own in every model, and mixes: cmyk
  with rgb, gray first, hsb, chains, complements of mixes, and a target
  model changed midway. The largest difference is 3.3e-5.
- **The PDF:** 133 swatches filled; each fill operator matches the
  colour's own model and numbers.
- **Named styles:**
  - a style applied changes the stroke colour, width and fill on the
    page, and removing it gives the page back;
  - with the covered keys dropped, the item is stroked as the style says;
  - a preamble edit changes the fill, and the session's `stylesLine`
    draws the same before Apply;
  - a style made from every item of every corpus picture leaves every
    page as it was.
- **Goldens:** `corpus/tikz-pictures/*.styles` hold what is read from
  `styles.tex`, `named-styles.tex` and `colours.tex` (`TIKZ_GOLDEN=write`
  rewrites them). The two new papers are made up.

**What the window needs.**

- **A Styles section in the Inspector**, from `stylesAt` for the
  selection. For each style:
  - its name and where it is defined;
  - a swatch from `swatch` through `colourHex`;
  - a checkbox from `appliedStyles`, which sends `applyStyleToItems` or
    `removeStyleFromItems`;
  - `why` shown, and the box disabled, when `applicable` is false;
  - a style with arguments and no default asks for them (`args`,
    `pattern`) before applying.
  - Automatic styles are listed apart, as applying by themselves.
- After applying, when `coveredKeys` is not empty, offer "Remove the
  item's own keys the style covers" (`dropCoveredKeys`, its own Undo).
- **"Make Style from Selection…"** asks for a name (`proposeStyleName`,
  checked by `styleNameProblem`), the keys (`styleKeysOf`, all ticked)
  and the place (picture, or preamble). It sends `makeStyle`. With
  preamble, `intent` goes with Apply, as the libraries do.
- **Editing a style** uses the style panel's fields on the style instead
  of the item, through `setStyleField`, `setStyleKey` and
  `setStyleShading`. `picture` is an edit of the working copy;
  `preamble` and `intent` go with Apply.
- **The project window** checks each intent with `checkStyleIntent`, makes
  it with `preambleStyleChange` against the main file's text, and refuses
  the Apply when that gives null. The session runs `stylesLine` beside
  the libraries line.
- **Every colour picker** lists the document's colours first (from
  `documentColours`, with hex swatches). Colours with `cannotDraw` are
  marked and not offered for TikZ. A new colour is written with
  `defineColourChange` on Apply. The same palette's names go to the
  named-style functions as `colours`.

### Named styles UI and the window's menu, as built (2026-12-23)

The window's side of the named styles and colours above, and the picture
window's own menu. Files: `src/picture/styles-model.ts` (the logic, pure),
`styles-panel.ts` (the Styles section and the Make Style panel),
`preamble-work.ts` (the preamble changes held until Apply), `menu.ts` (the
page's side of the menu); `main/picture-menu.ts` (the template),
`shared/picture-menu-api.ts` (commands, state, checks); `packages/tikz`
`preamble-edits.ts` (Apply's preamble changes, the checks, the session's
colours line).

**The Styles section.** In the Inspector tab, under the item's own style
fields, for a selected editable statement or a scope (one or more);
with nothing selected, under New shapes, every style the picture can use,
with no boxes, to edit. One row a style:

- a box: ticked when every selected item has the style in its own option
  list, half-ticked when some have it. Ticking (a half-ticked box too)
  puts it on every selected item (`applyStyleToItems`), unticking takes it
  off each (`removeStyleFromItems`). One Undo step either way.
- a swatch: the style's stroke as its border, its fill as its inside
  (`swatch` through `colourHex` with the document's palette); dashed when
  it sets neither.
- its name (`name=…` when it takes an argument, `name (=default)` when the
  argument has a default), and where its definition in effect is:
  picture, a scope, or preamble.
- an Edit button (Done while open), off with `why` when its keys cannot be
  edited.

A style that cannot go on an item (code, defined only in a scope the item
is not in) is greyed, its box off, `why` as its tooltip. With a selection
that takes no options, every box is off ("Nothing selected takes
options"). A style that takes arguments and has no default asks for them in
a line under it, not in a dialog: one field a `#k`, the pattern as the
words when it is a `/.style args`. Return or Apply puts it on; Escape or
Cancel leaves it. `every …` styles come last, under "Applied by TikZ by
itself:", with no box.

After a style goes on, when the selected items' own keys set what it sets
too (`coveredKeys`, with the palette's names, so that a bare `ink` counts as
a stroke), a line offers them: "“warm” sets what the item’s own key thick
sets too." **Drop It** / **Drop Them** removes them (`dropCoveredKeys`, its
own Undo step); **Keep** leaves them, and the item's own keys still win.
The offer goes when the selection changes.

**Editing a style.** Edit opens its fields under its row: Stroke, Width,
Dash, Tips, Fill, Pattern, Pattern colour, Opacity, Corners, Shape, Inner
sep, Min. size and Shading, the style panel's controls, showing what the
style sets (`sets`; the shading read from its keys). A change goes to the
style's definition where it is (`setStyleField`, `setStyleShading`): a
picture's or a scope's definition is an edit of the source pane; a
preamble's is an intent the window holds until Apply. A style defined in
both changes in both, one Undo step.

**The preamble work** (`preamble-work.ts`). The intents and new colours
live in a CodeMirror state field of the source pane, set with an effect
whose inverse is the value before (`invertedEffects`): one Undo there takes
back a style edit's picture part and preamble part together, and a
preamble-only change is an Undo step of its own. A new intent replaces an
earlier one for the same thing (the same style's field, key or shading, or
a new style of the same name) and goes last; at most 32 intents and 16
colours (then: "Apply first"). The window reads the paper's preamble with
the work made (`effectivePreamble`): the Styles section, the pickers and
Make Style see it. What is still to Apply leaves out intents that change
nothing against that preamble (set back as it was, or already in it). An
intent the paper's style no longer allows is said in the status line. The
window is dirty when its text differs from the paper's or work is pending;
Apply with only preamble changes is allowed.

**Typeset before Apply.** Each candidate carries the pending work
(`picture-text`'s `preamble: {styles, colours}`, checked by core with
`checkPreambleExtra`). The session puts `stylesLine` (each changed style
set afresh) and `coloursLine` (`\definecolor{name}{HTML}{RRGGBB}`, inside
`\ifdefined\definecolor`) in `\AtBeginDocument`, on the job's first line
beside the libraries and layers, with line breaks made spaces. A preamble
style or a new colour therefore shows on the canvas at once. Without them
TeX stops at the unknown key.

**Make Style from Selection…** (Object menu, and the Styles section's
button) opens a panel at the top of the Inspector (switching to the
Inspector tab and unfolding it). It has:

- a name: offered from the first item (`box` for a node, `arrow` for a
  path with tips, else `line`, numbered when taken), checked as it is
  typed (`styleNameProblem`: plain words, not TikZ's own key, not a style
  or colour the document has); the problem shown in red and Make Style
  off;
- the first selected item's style keys, each ticked when every selected
  item has it;
- where: In the picture (the default) or In the preamble. The preamble is
  off when the paper's preamble was not read.

**Make Style** (or Return) writes it with `makeStyle`: the definition in
the picture's options, or an intent for the preamble's last `\tikzset`.
The keys are replaced by the name on each item that has them all. Items
left as they were are counted in the status line. Escape or Cancel closes
the panel. The menu item is on when a selected item has style keys.

**Colours.** Every colour (the item's Stroke, Fill and Pattern colour, New
shapes', a style's, the shading's ends and middle, a tikz-cd cell's and
arrow's, a plot's colour and fill) is one colour chooser
(`colour-chooser.ts`, 2026-12-23, the owner's: "Let's just have a single
colour chooser"): a well showing the colour and its name as written (or
the blank choice's words: none, default, cycle list, the text's), and a
popover (the platform's `popover="auto"`, in the top layer, anchored under
the well, flipped above when there is no room) that holds, in order:

- the blank choice (the key taken away);
- the document's own colours (its preamble's, then the picture's) as round
  swatches ("This document"), then xcolor's short palette;
- a field for any xcolor colour, with every name in its list (a datalist),
  in the palette's order: the document's own, the name sets its xcolor
  options load (dvipsnames, svgnames, x11names), then xcolor's base names;
- Other Colour… where the window can define a colour (the item, New
  shapes, a style): the system's colour panel through a hidden
  `<input type=color>`.

A colour pgf cannot draw with (hsb) is struck through and off among the
swatches, and is not in the list. A swatch chosen, Escape or a click
outside closes the popover; the arrow keys move between swatches. The
Inspector does not redraw while a chooser is open (`drawInspector` waits
for its `toggle`), since the popover would go with its well.

Other Colour… takes the first free name (`colour1`, …, `freeColourName`;
the status line says it). The colour becomes a new colour of the
document's and is set; it is its own Undo step before the field's. Apply defines it with
`\definecolor{name}{HTML}{RRGGBB}`: after the preamble's own colour
definitions, else after the line loading xcolor or tikz, else the last
`\usepackage`, else `\documentclass`. The palette's names (`docColours`)
go to the named-style functions as `colours`.

**Apply.** The extra carries `styles` and `colours`:

- **Main** checks them with `checkPreambleExtra`, for Apply and for Save as
  Figure File…: at most 32 intents, each passing `checkStyleIntent`; at
  most 16 colours, names of letters and digits (a letter first, at most
  64), six hexadecimal digits, no name twice. Anything else refuses the
  Apply.
- **The project window** (`picture-links.ts`) checks them again. They need
  the main file. With none it refuses: "Not applied: the styles and
  colours go in the main file’s preamble, and the main window has no main
  file now. Show the paper there, then Apply." It also refuses, with
  words, when the main file cannot be read.
- **Before anything changes,** it makes them against the main file's text
  (`preambleEdits`). An intent that cannot be made refuses the whole
  Apply: "Not applied: the preamble’s style “box” is not as the picture
  window read it: open the picture again", or the new style's name is
  taken, or the paper has the colour with another value.
- **The editor** makes them in the picture's Undo step when the picture is
  in the main file (`applyPicture`'s `styles`, `colours`). When the picture
  is elsewhere, they are a step of their own in the main file
  (`addPreambleEdits`), as libraries are.
- **The notice** says what changed: "main.tex’s preamble: \usetikzlibrary{…},
  the style box, the colour sea."

After an Apply, the window's copy of the preamble has the work made, and
the work is cleared outside the Undo history. An Undo in the window after
Apply can bring back intents the paper now has; they change nothing and are
not sent. Revert drops the text's edits and the work together, one Undo
step.

**Limit.** The window's copy of the paper's preamble is the one read when it
opened, plus what its Applies made. A change in the main window, including
the main window's Undo of an Apply, is not seen in the window's reading of
styles and colours. The canvas is typeset with the paper's real preamble.
An intent is made again against the main file's text at Apply, so a stale
reading can only be refused, never write a wrong change.

**The window's own menu.** The window says what its menu shows: a
`PictureMenuState` of booleans, sent when it changes (`window.picture.menuState`).
Main checks it (`checkMenuState`: exactly its keys, each a boolean) and
builds the menu (`pictureMenuTemplate`). On macOS it is the application
menu while the window has the focus: `PictureWindows` tells menu.ts on
`focus` and `blur`, through `installMenu`'s `windowMenu` hook, and the
project windows' menu is back when the focus goes. On Windows and Linux it
is the window's own menu bar (`win.setMenu`), put back after each
`Menu.setApplicationMenu`, which Electron sets on every window. Items send
`picture-window:command` with a name from `PICTURE_COMMANDS` (the preload
passes no other); Close, the Help item and Settings… are main's own.

- **TeXforge** (macOS): About, Settings… (⌘,), Services, Hide, Hide
  Others, Show All, Quit.
- **File:** Apply ⌘S (on when there are edits not applied and the picture
  is in the paper), Apply and Close ⌘Return (always on: with nothing to
  apply it closes), Revert, Save as Figure File…, Close ⌘W; Quit off macOS.
- **Edit:** Undo ⌘Z, Redo ⇧⌘Z (the source pane's history), Cut, Copy,
  Paste (roles), Delete (the selected items, or the selection in the source
  pane or a field; no key shown: ⌫ is the canvas's own, and a menu key
  without a modifier would take ⌫ from text fields on macOS), Select All ⌘A
  (the field or source pane with the focus, else every item), Duplicate
  ⌘D; Settings… off macOS.
- **Object:** Group ⌘G, Ungroup ⇧⌘G; Order ▸ Forward ⌘], Backward ⌘[, To
  Front ⇧⌘], To Back ⇧⌘[; Align ▸ Left Edges, Centres Across, Right Edges,
  Top Edges, Centres Down, Bottom Edges, Distribute Across, Distribute Down;
  Layers ▸ Send to Back Layer, Bring to Front Layer; Clip ▸ To a Rectangle,
  To an Ellipse, Remove Clip; Make Style from Selection…; Make Repeat;
  Unroll. Each is on as the Arrange tab's button is (Align needs two and
  Distribute three selected, both the canvas current; the order and the
  layers one item).
- **View:** Zoom In ⌘=, Zoom Out ⌘−, Fit the Picture ⌘0, Actual Size (no
  key); Grid, Snap to Grid, Snap to Points, Smart Guides, Hints, Fold the
  Inspector (checked items); Enter Full Screen; Toggle Developer Tools in
  development builds. Smart Guides is new: off, a drag or a drawn point
  lines up with no item. Hints hides the canvas bar's hint.
- **Window** (the role) and **Help:** TikZ Pictures Help, the help at the
  chapter's first section (`tikz-pictures`).

**Keys.** The window's keys are its items' keys: main reads them in
`before-input-event` (`pictureKey`, unchanged; `PICTURE_KEYS` and Close),
before the page, wherever the focus is in the window, and sends the item's
command marked as by key. The menu shows those accelerators with
`registerAccelerator: false`, and `preventDefault` there also stops the
menu's own shortcut, so one press is one command. Only Select All and
Settings… register theirs. The page's `commandAction` keeps what the keys did
before the menu: by key with the focus in the source pane, ⌘] and ⌘[ indent
its lines and ⌘D, ⌘G, ⇧⌘G, ⇧⌘], ⇧⌘[ do nothing; from the menu they act on
the selected items wherever the focus is.

**Tests.** `packages/tikz/test/preamble-edits.test.ts`; core
`test/picture/link.test.ts` (the candidate's preamble checked) and
`test/integration/picture-styles.test.ts` (pdfLaTeX: a new style and a new
colour typeset with the candidate, TeX stops without them); editor
`test/picture-link.test.ts` (a library, a preamble style's change, a new
style and a new colour in the picture's Undo step); app
`test/picture-styles.test.ts` (the section's logic, the work, Undo,
Make Style, the pickers' order), `test/picture-menu.test.ts` (the template,
every key an item's, enabled state, the checks, `commandAction`),
`test/picture-links.test.ts` (checked first, refused in words);
`e2e:picture` "styles": the window's menu on focus and back on blur, Group
from the menu and by key, a document colour first, a style on and off with
the canvas changed and the covered key dropped, Make Style from Selection…,
a preamble style and a new colour typeset before Apply, Apply changing the
preamble, one Undo in the main window.

### Segments, as built (2026-12-23)

The Inspector's Segments section: a selected path's segments in order, with
Curve, Straighten, Split, Remove Point and Add Segment. Files:
`packages/tikz/src/segments.ts` (reading and the edits, pure),
`packages/app/src/picture/segments-model.ts` (rows, words, which buttons),
`segments-section.ts` and `segments.css` (the section). `main.ts` has a
host (`segmentsHost`: the target, `commit` as one Undo step, the status
line), one line in `drawInspector` and the view's key at the end of
`inspectorKey`.

**Reading.** `pathSegments` walks a statement's ops: each `--`, `-|`/`|-`,
`.. controls ..`, `to`, `edge` and `-- cycle` is a segment, with the point
it starts from, its target, and the nodes on it: inside the op (a label,
pos .5 unless set) or after its target (at the target unless a pos puts it
on the segment). A pos written as an expression is not known, and an edit
that would move it is refused. `segmentShapes` finds each segment as TeX
drew it in the soft path (borders, not centres, for a node end; a curve's
supports; a corner's turn), checking each plain target to 0.5pt;
`segmentContext` adds the picture's unit and grid.

**The edits** (each `{reps}` or `{why}`; the app makes one transaction):

| Action | Writes |
| --- | --- |
| Curve, `--` | `.. controls (c1) and (c2) ..`, absolute, at ⅓ and ⅔ of the drawn chord, out to the left as `bend left` puts them (out α+30°, distance 0.3915·L); snapped when the grid is at most a quarter of the chord |
| Curve, bent or out/in `to` | the curve TikZ drew, its supports written as controls (not snapped); the to-path's keys taken out, a `bend …` in the statement's options too |
| Curve, corner | controls ⅔ of the way to the turn |
| Straighten | `--`, the target and the nodes kept |
| Split | a line at its middle, a corner at its turn: `-- (m) --`; a curve, a bent `to` too, by de Casteljau at ½ into two curves; nodes go to the half that holds them, pos doubled (or less one, doubled) |
| Remove Point | two lines into one; two curves into one through the inverse of a split (t from where the point lies between the controls either side, to a hundredth and ½ within 0.05 of it, as Split makes it; else the chord ratio), nodes' pos rescaled |
| Add Segment | ` -- (p)` at the end, as long as the last segment, in its direction at the end (a curve's last control), snapped |

Points are written with `coordText` in the picture's coordinates. A pos is
written to three places; one that returns to ½ inside an op is taken out;
one written as a word (`near end`) stays a word when the new value has one,
so a split and a join give the text back.

**Refused, with the reason as the button's tooltip:** an edge operation
(`EDGE_WHY`); a relative target (`++`) for Split (Curve keeps it: TikZ
counts it from the start still); for Remove Point, a point through a node,
computed (calc, other) or relative, or one the next target counts from; a
to-path with options other than its angles, bend and looseness, or angles
it cannot follow; a node at a computed pos; anything between the two ops
but their nodes; `cycle` for Curve and Add Segment; a path that ends at a
node (Add Segment: use the Edge tool). Curve, Split, Remove Point and Add
Segment wait for a run of the current text (`NO_SHAPE_WHY`); Straighten
needs none. A statement that is not editable (`\foreach`, shown only) has
no section; more than 24 segments are counted, not listed.

**Tests.** `packages/tikz/test/segments.test.ts` (reading, refusals, de
Casteljau; typeset: each action's text, TeX takes it, labels and shapes
where they were); app `test/picture-segments.test.ts` (rows, words,
buttons; each action typeset); `e2e:edge-segments` (an edge between two
nodes: Curve, a control dragged, Split, Remove Point, Straighten, Undo and
Redo; an edge operation's reasons; Add Segment).

### Labels on paths, as built (2026-12-23)

The nodes a path carries on its segments, edited in the Inspector. Files:
`packages/tikz/src/pathnodes.ts` (the model, pure), `src/picture/labels-model.ts`
(the section's logic, pure), `labels-section.ts` (the section); in `main.ts`
the `labelsHost`, one key entry and one line in `drawInspector`, the click
and double-click hooks, and the probe's `labels()`.

**What a label is** (as tikz.code.tex places it). A `node` with its text,
written with the word `node` on the path, not placed `at` a coordinate:

- *inside* a segment's operation, between the operator and its target
  (`-- node {x} (b)`, `to[…] node {x} (b)`, `edge node {x} (b)`, after either
  `..` of a curve, before `cycle`): a node TikZ collects on the path and
  places with the segment's timer, at the time in force (`.5` from the
  picture's start, or a `pos`/place word of the path's or a scope's options);
- *after* the end of a line (`--`, `-|`, `|-`, `-- cycle`) or a curve
  (`(b) node[pos=.3] {x}`): TikZ clears the time for a node that is not
  collected, so it is at the point unless its own options give a place.
  After a `to` or an `edge` the node is not listed: a to-path's timer is set
  inside its group, and an edge is drawn apart, so a place key puts the node
  on an earlier segment or at the start (checked by typesetting: at (0,0)).

Segments are `labelSegments` (not `segments.ts` `pathSegments`, the Segments section's reading): each `--`/`-|`/`|-`, curve, `to` and `edge`, with
its ends in the structure list's words. An edge leaves the path's point where
it was, and starts at the node placed last when one came after the last point
(TikZ's `\tikz@to@use@last@fig@name`).

**Reading.** The option lists TikZ applies before the label's own (the
picture's, its scopes', the path's up to the label, and for a label inside a
`to`/`edge`, that operation's) and then its own are taken in order
(`simulate`): `auto` (left, right, false), `swap` and `'` (each turns the side
over; neither turns auto on), `anchor` and the eight placements (each turns
auto off), `sloped`, `pos` and the place words. The side is auto/swap while
auto is on, else the anchor's key (`anchor=center` is on the line), else on
the line. Not seen: `every node`, `every edge` and named styles that set
these.

**Edits** (each one transaction through `commit`, one Undo step; null: not
offered). Keys are taken out of either of the label's option lists and new
ones written at the end of its first list (a list after the word `node` when
it has none; a list emptied loses its brackets and one blank beside it):

- text, refused by `pathLabelTextProblem` (unpaired braces, a `%`, a
  backslash at the end, a blank line), with its reason in the status line;
  the canvas's double-click on any node now makes the same check;
- place: a word, `pos=` from 0 to 1 (three decimals), or none (an after-node
  at its point); `midway` inside an operation is not written when the time
  around is `.5`;
- side: the own side keys out, then only what the options around do not give
  (`auto`, `auto, swap` — `'` kept where it was used —, `auto=left`, `swap`
  alone under an inherited auto, `auto=false` or `anchor=center` for on the
  line); a distance (`above=2pt`) kept among the four directions;
- sloped (`sloped`, `sloped=false` against an inherited one), `text=` and
  `fill=` (values braced when they hold `,`, `=` or brackets);
- removed with the blanks before it on its line; refused when a name it gives
  (`(n)`, `name=`, `alias=`) is used by another part of the picture;
- added: `node[auto] {label}` before the segment's target (after the labels
  there), with its index in the new text.

**The section.** Under Curve, for one selected editable statement with
segments: each segment's words with Add Label (past four segments, only
those with labels, and one Add Label with a list of every segment), each label under it with
Text, Place (list and pos field), Side, Sloped, Text colour, Fill (colour
choosers) and Delete. Auto and sloped are turned off for an after-node at its
point (TikZ uses them only with a timer). The Inspector's key has the
section's state (`labelsKey`). A label's text field with the focus keeps it,
its typed text and its selection when the Inspector is drawn again (a typeset
result changes the key); Add Label gives the new label's field the focus with
its text selected. The focus is given in a microtask by test id: one edit can
draw the Inspector twice in a task (the view's update and `commit`).

**The canvas.** A label is already a box of its statement's outline: a click
selects the path and now marks the label in the section (`chooseLabel` with
`nodeAt` on that item's match); a double-click edits its text in place, as for
any node. Not built: dragging a label along its segment (it would need each
segment's piece of the captured path and a handle kind of its own).

**Tests.** `packages/tikz/test/pathnodes.test.ts` (reading every form, each
edit, lossless; with a TeX tree, each edit typeset and the label's centre
where its keys say: midway, near start, `pos=0.8`, swapped below, on the line,
above, left, sloped turned 45°, on a bent to-path, a curve and an edge); app
`test/picture-labels.test.ts`; `e2e:edge-labels` (text and its refusal, Undo,
place, side, sloped, colours, delete, add with the focus kept through the
typeset result, a click and a double-click on the canvas).

### The window's dividers, as built (2026-12-23)

The source pane's top and the side panel's left edge are dividers
(`src/picture/dividers.ts`): a 7px hit area over the border (in the body's
grid, a track of no width between the centre and the side), the accent while
pointed at, dragged or focused. Dragging sets the source pane's height and
the side panel's width (`--tp-side-w`); the arrow keys move a focused one by
16px; a double click gives the CSS default back (40% of the column, 280px).
Bounds: the side 220–720px and the canvas at least 320px wide; the source
at least 72px and the canvas at least 120px tall (`clampSide`,
`clampSource`), kept as the window is resized. The sizes are kept in the
page's localStorage (`texforge.picture.sideWidth`, `.sourceHeight`), so the
next picture window opens with them. A third divider, above the side panel's
tabs, sets the Inspector's height (`texforge.picture.inspectorHeight`): set,
it is that height past the usual 58% (`max-height: none`); the Inspector at
least 90px and the structure list at least 80px (`clampInspector`); hidden
while the Inspector is folded (`.tp-side:has(.tp-inspector.folded)`).
Tests: app `picture-dividers.test.ts`; picture.e2e's first test drags all
three, presses an arrow key, folds the Inspector, reads the stored sizes,
and double-clicks them back.

### Node text width and align, as built (2026-12-23)

A node's text over several lines: the Inspector's Text width and Align, a
line break typed in place, and side handles on a selected `\node`. Files:
`packages/tikz/src/style.ts` (the fields `textWidth` and `align`,
`isTextWidth`, `ALIGNS`), `packages/tikz/src/nodetext.ts` (pure: the keys
in force on a node, a text set with a line break, the text width taken
away), `packages/app/src/picture/width-hands.ts` (pure: the handles, the
model of the box, a drag's width), and small hooks in `main.ts`.

**What TikZ does with `\\`** (pgf 3.1, `tikz.code.tex`; checked by
typesetting in `tikz/test/nodetext.test.ts`). With `text width` the text
is set in a minipage of that width (`\pgfutil@minipage`), ragged right by
default (`\tikz@text@action`), and `\\` and the width both break lines;
the text's box (`N`'s `wd`) is exactly the text width. With `align` and no
text width, `\tikz@halign@check` sets the text as an `\halign` whose rows
`\\` ends, and the node is as wide as its widest line. With neither (or
`align=none`, whose header is empty) the text is one `\hbox`, where
LaTeX's `\\` (`\@gnewline`: `\hfil\break`) breaks nothing: the words either
side run together on one line and the blank after `\\` is skipped, with no
error. The node's outline is the text's box and twice the inner sep; its
anchors are the outer sep further out (half the line width by default), so
a drawn rectangle's anchors are `wd + 2·inner xsep + line width` across. A
larger `minimum width` keeps the box; the minipage inside is still the text
width.

**The fields.** Text width takes a length (`3cm`, `25mm`, `4.5em`) or a
part of the line's width (`0.4\linewidth`, `\textwidth`), written
`text width=…`; empty takes it away. Align offers none, left, center,
right, justify (`align=…`); TikZ's other words (`flush left`, `none`) are
shown as written. Both sit after Inner sep and Min. size, in a node's
fields only, and named styles read and edit them like the others
(`named.ts` `FIELDS`, `styles-model.ts` `STYLE_FIELDS`). The Inspector had
no way to show an inherited value, so these two have one: when the node
sets none of its own, `nodeTextKeys` finds the one in force, in TeX's
order (the picture's options, its scopes', the path's before the node, then
as the node starts `every node` and what `nodes={…}` adds to it, then its
own lists; a style named in any of them opened in place, eight deep), and
the empty field shows it as a placeholder (*3cm, from style note*) and in
its tooltip. Emptying Text width (`clearTextWidth`) on a node whose text
has `\\` and no align in force puts `align=left` in the key's place, so its
lines stay apart (a text width's lines are ragged right).

**A line break typed in place.** The canvas's text field is one `<input>`:
the text stays one line of source (`One\\two`). In a node's field (the
double-click and the Node tool's, not a matrix cell's, where `\\` would end
the row) ⇧Return puts `\\` in at the caret. On Return,
`setNodeTextBreaking` sets the text and, when it has more `\\` than before
and neither `align` (other than `none`) nor `text width` is in force,
adds `align=center` to the node's own options: one transaction, one Undo
step. A new node typed with a break gets `align=center` among its options
(`styleOptions`' new `align`).

**The side handles.** A selected editable `\node` has a bar at its `west`
and `east` anchors (`data-width`). `widthTarget` reads the node as TeX made
it: the anchors across, the outline's width (its soft path), so the outer
sep, and the text's box. The outline as a function of the text width `tw`
at the text's height now: a rectangle, a rounded rectangle and a diamond
grow one for one (`tw + c`, `c` measured: twice the inner sep, and a
diamond's or rounded end's share of the height); an ellipse is pgf's
text box times √2 (`√2·tw + c`); a circle is round the text box's corners,
`2·√((tw/2 + s)² + b²)`, with `s` solved from the measured radius (one
inner sep both ways) unless `inner xsep` is written. So the inner sep, a
style's or the picture's, the font's em and the line width are all in the
measure. Where a minimum width (or size; for a circle the larger of the two
minimums) keeps the outline wider than that, the inner sep is not seen: it
is the written one, else measured up and down (a rectangle without a
minimum height), else 10/3 pt (TikZ's `.3333em` at 10 pt).

The part of the box that stays put is the anchor it is placed by, as a
part of its width across (0 the west side, ½ the centre, 1 the east side;
`text` counts as its west side): a node placed by its centre grows both
ways; one placed by `west` (`right=of a`, `anchor=west`) keeps that side,
whose bar is fixed with the reason. A drag puts the dragged side at the
pointer: the anchors' width from the fixed part, less the outer sep, back
through the model to a text width, snapped to `niceStep(grid × unit /
per)` in the writing unit (the picture's `mannerOf` unit, centimetres for
bare numbers), at least one step; ⌥ rounds to `formatNumber`'s precision.
While dragging, the box is drawn as it will be (the height as it is now),
the width over it (`picture-width-label`) and in the status line (*a: text
width 3.25cm*); the candidate text goes to the session as other drags'
does, and the drag is one `commit`. A double-click on a bar (by place: the
pointer capture retargets the event) is `clearTextWidth`.

**Refused, with the reason** (the bar hollow and dashed, its tooltip, the
status line on a click, and the Inspector's *Fixed:* line): a node shown
only; a node whose own matrix is not the identity (`rotate`, `transform
shape`); a shape but rectangle, rounded rectangle, circle, ellipse and
diamond (a star's, a regular polygon's and the others' size follows the
text by their own rules); a minimum width or size written as something
other than a plain length; a text width set again later in the statement.
A minimum width larger than the result is not refused outright: the drag
stops at the narrowest text width the box still follows, and the status
line says that a narrower one would wrap the text inside a box that stays
as wide. A circle and a diamond depend on the text's height, which a new
width changes when the line count changes: the drawn box is then a little
off TeX's.

**Tests.** `tikz/test/nodetext.test.ts` (the fields, the keys in force,
`setNodeTextBreaking`, `clearTextWidth`, lengths; typeset: a text width's
box, `\\` with neither key on one line, align's widest line, the typed
break as two lines, minimum width, circle, ellipse, diamond); app
`test/picture-width.test.ts` (the models' inverses, snapping, the fixed
side, the minimum's stop; typeset: a rectangle with its own inner sep and
line width, an inner sep from `every node` and a node placed by its west,
an ellipse, a circle: TeX puts the dragged side where it was drawn, within
0.3 pt, a circle 1 pt; the refusals); `npm run e2e:node-width -w
@texforge/app` (Text width wraps, Align, ⇧Return with its one Undo step, a
drag, a double-click and Undo, a turned node's reasons). Help: 0606 "Text
over several lines", 0605 "A node's width" with the picture
`tikz-node-width`, 0604 and 0615 for ⇧Return.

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
4. **Long documents and memory.** Opening cost the pages before the
   picture (seconds for a book) until stage 7, which opens from the paper's
   checkpoint while the paper is at rest; each open picture window keeps an
   engine instance of its own.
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

## 9. Decisions

The owner decided on 2026-12-22 to build the editor, with several picture
windows allowed per project window (§3.1). Until the owner says otherwise,
the recommendations of this design stand:

1. Build it, stage by stage as in §8.
2. **Apply** is explicit and is one Undo in the main editor (§2.4).
3. **Several picture windows** per project window, each with its own
   session.
4. The picture is typeset **in the paper** by default (§3.3).
5. The **manner of written TikZ** of §2.2 and §2.3.
6. **Engines** of the first version: pdfLaTeX, LuaLaTeX and XeLaTeX; beamer
   frames later.
7. **Apply may add `\usetikzlibrary{…}`** to the preamble, as Insert adds
   `\usepackage`.
8. **Figure files** go in `figures/`, and a file is created only when the
   user asks for it (Save as Figure File…).
9. **Wrapping a shown item in a `scope`** to move it as a block is left for
   a later stage.
10. The names **Edit Picture** and **Insert → Picture…**.

Still open:

11. **The stage 1 report on real papers.** Agents do not read the owner's
    documents. The owner may run `tf picture report <file>` (with `--main`
    when the pictures are in a file the paper inputs, `--items` for each
    item) on papers of their own and pass on the counts.
