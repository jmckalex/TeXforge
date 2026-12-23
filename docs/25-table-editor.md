# 25. A table editor (design)

A table editor for `tabular` and its relatives. It works in two places: as
commands on the table at the cursor, and in a window of its own that shows
the table as TeX typesets it, with a grid laid over the typeset cells. It
reads the table from the paper's source and writes every change back as a
small change to that source, in the author's manner, so that the author's
layout, comments and macros are kept and only the bytes the change needs are
written. What it shows is checked against what TeX made.

The aim is an editor that does more than a word processor's table tools:
spreadsheet editing (ranges, fill, sort, paste from and to spreadsheets),
structure (merging, moving, longtable heads), typography in one click
(booktabs, stripes), numbers (siunitx columns, rounding), widths and layout,
import and export. It writes the LaTeX a careful author would write. §4 places
each of these in a stage.

Status: stage 1 (reading and the first edits: `packages/tables`, the corpus
`corpus/tables/`, `tf table report`) is built; §8 "Stage 1, as built" has
its counts and the real-TeX check. Stage 9's model (the readers and writers
of import and export, `packages/tables/src/io/`) is built too, without
commands; §8 "Stage 9, the model, as built" and §9.1 (the readers' limits,
for the security review). Nothing has a window or a menu yet. Stage 7's
model (widths, fitting, landscape, splitting, conversions between
environments, tabularray's tblr) is built without a window; §8 "Stage 7,
the model, as built". The decisions
waiting for the owner are in §10.

**Held back from the next release, 0.8.1 (2026-12-23).** The owner asked
for more iterations before the table editor ships, so it is switched off in
the app (the TikZ picture editor is held back the same way, by a switch of
its own: `22-tikz-editor.md`, at its top):
`packages/app/src/shared/features.ts` `TABLE_EDITOR = false`. Its code and
the tests of its models stay. While it is off:
- the registry has no Edit → Table (`commands/index.ts`), and Tidy Table is
  back in the Edit menu after Rewrap File, as in 0.8.0 (`assist.ts`);
- Insert → Table… and Tabular… use the rows × columns picker, as in 0.8.0
  (`handlers.ts` `insertSizedTable`);
- the editor's half (`setTableEditing`, set in `panes-config.ts`) turns off
  Tab between cells, a paste into cells (a paste in a table puts its rows
  after the cursor's, as before) and Edit Table on a right click;
- main refuses a table window (`table-window.ts`);
- the help leaves out 05-tables and 0501-table-window
  (`help/build.ts` `HELD_BACK_PAGES`), and the three passages that the table
  editor reworded in 03-editor and 05-inserting keep both wordings between
  `<!-- table-editor -->`, `<!-- else -->` and `<!-- /table-editor -->`
  (`forRelease`, whose markers are named in `RELEASE_MARKERS`);
- e2e:tables and e2e:table-window skip themselves; the help pictures
  table-gallery, table-edit, table-window and table-borders are not
  retaken; context-menu.e2e's "table held back" test checks the 0.8.0
  behaviour.

To turn it back on: set `TABLE_EDITOR = true`, regenerate docs/11's
shortcut table (`npm run shortcuts -w @texforge/app`), run the unit tests,
both table suites and context-menu.e2e (its check skips), and retake the
four table pictures.

It is a sibling of the TikZ picture editor (`22-tikz-editor.md`) and takes
its patterns:
- a lossless parse whose leaves tile the text;
- what the parse cannot vouch for is shown, never dropped;
- edits are pure functions from the text and an intent to replacements;
- a round-trip oracle and golden reports;
- a session derived from the paper's, opened from the paper's checkpoint;
- Apply as one Undo.

Tables are easier than pictures in one way: a cell's place is decided by
TeX's alignment, not by a program. They are harder in another: a single
edit (a column) touches every row, the spec, the spans and the rules at
once.

## 0. Words

**Table.** One environment of the `tabular` family: `tabular`, `tabular*`,
`tabularx`, `tabulary`, `array`, `longtable`, `xltabular`, `supertabular`,
`xtabular`, `NiceTabular`, and the `tblr` family (read in a later stage).
**Spec.** The column specification, the argument after `{tabular}`.
**Spec entry.** One element of the spec: a column (`l`, `p{3cm}`,
`>{\bfseries}c<{\,}`, a user's `\newcolumntype`), a rule (`|`), a
separator (`@{…}`, `!{…}`), a repeat (`*{3}{c}`), or blanks.
**Source row.** What lies between two row ends (`\\`, `\tabularnewline`,
longtable's `\endhead` and its relatives): its lead (rules and blanks before
the first cell), its cells, its end.
**Row.** A logical row: a source row that makes a row of the alignment. A
source row of rules only, or an `\endhead` with nothing before it, makes
none.
**Slot.** A row's place in a column. It holds a cell, is spanned by a
`\multicolumn` to its left, is covered by a `\multirow` above or below, or is
absent (a short row).
**Boundary.** The place between two rows (boundary k is above row k), where
rules sit.
**Shown.** Said of a table, row or cell the editor displays but does not
edit, with the reason (§2.4).
**Manner.** How the author writes rows: one per line or several, the
indentation, the text around `&` and before `\\`, whether the `&` are lined
up, booktabs or `\hline` (§2.5).
**Confirmed.** Said of a table whose alignment, as TeX built it, has the
rows and slots the parse predicts (§5.2).
**Working copy, link.** As in the picture editor: the table's text in the
window with the edits not yet applied, and the range of the paper's buffer
it occupies.

## 1. What authors write

### 1.1 The column spec

The kernel takes `l c r p{…}` and `|`, `@{…}`, `*{n}{…}`. array.sty adds
`m{…} b{…} w{…}{…} W{…}{…}`, `>{…}` and `<{…}` (code before and after a
cell), `!{…}`, and `\newcolumntype` (with arguments). Packages add letters:
tabularx's `X`, tabulary's `L C R J`, siunitx's `S` and `s`, dcolumn's
`D{.}{.}{2}`, and others' `Q`, `V`. A spec can hold a macro
(`{\threecols}`): the kernel's tabular expands it, array.sty does not (the
corpus has one, in a paper without array). When the parse meets one, it
cannot count the columns, and the table is shown (§2.4).

Two facts of TeX's matter for writing:
1. **Blanks around a cell's content are dropped.** The kernel's template is
   `\ignorespaces #\unskip`, so the editor may pad cells to line up `&`
   without changing the output.
2. **`\\` reads ahead.** It looks for `*` and `[` past blanks and one line
   break. A new row whose first cell starts with `[` would be read as `\\`'s
   optional argument, so the edits guard such text with `{}`.

In a `p` column, `\\` ends the row unless the cell redefines it:
`\raggedright`, `\centering` and `\raggedleft` do, unless `\arraybackslash`
follows. Then only `\tabularnewline` ends the row, and the parse reads
`\\` as a line break inside the cell (spec.ts `breaksLines`).

### 1.2 The body

Rows are cells joined by `&`, ended by `\\` (with `*` and `[len]`),
`\tabularnewline`, `\cr`, or longtable's `\endfirsthead`, `\endhead`,
`\endfoot`, `\endlastfoot` and `\kill`. The last row may have no end.

Spans:
- `\multicolumn{n}{spec}{text}` spans n columns with its own spec;
- `\multirow[v]{n}[bigstrut]{width}[fixup]{text}` spans n rows down, or up
  when n is negative.

`\multirow` is often inside a `\multicolumn`. The rows it covers keep cells
of their own, usually empty.

Rules sit between rows:
- `\hline`, `\cline{a-b}`;
- booktabs's `\toprule`, `\midrule`, `\bottomrule`, `\cmidrule(lr){a-b}`,
  `\addlinespace`, `\specialrule`, `\morecmidrules`;
- arydshln's dashed rules, makecell's `\Xhline`, `\hhline`.

Colour: colortbl's `\rowcolor` sits in the lead; `\cellcolor` sits in a
cell; xcolor's `\rowcolors` goes before the table.

Content can be anything:
- math, `\makecell`, `\shortstack`;
- nested `tabular`s and `\verb`;
- an author's macros, some of which write `&` or `\\` themselves;
- rows read from elsewhere: `\input{rows}`, csvsimple's `\csvreader`,
  datatool's `\DTLforeach`.

### 1.3 Around the table

The table sits in a float, usually `table`, with `\centering`, a `\caption`
and a `\label`. Other places it can sit:
- `table*`, `sidewaystable` or `landscape`;
- `subtable`, `threeparttable` (its notes after the table);
- `\resizebox{\linewidth}{!}{…}`, `\adjustbox{max width=…}{…}`, `minipage`,
  `center`.

`find` names every container from the outside in, and the float with its
captions and labels (§2.1).

### 1.4 The author's layout

What authors do with whitespace varies more than what they write. The
corpus covers:
- one row per line, and several per line;
- rows indented under `\begin`, or not;
- `&` lined up in columns with spaces, or written ` & `, `&`, or `\t&\t`;
- rules on lines of their own, or after `\\` on the row's line;
- `\hline` between every row (a grid), or booktabs with a header rule;
- comments between rows and at the ends of lines, and blank lines;
- `\tabularnewline` instead of `\\`;
- a last row without `\\`.

An edit must keep all of these as they were, and write new rows and cells in
the same manner.

## 2. Reading

### 2.1 Find

`tablesIn(text)` finds every table of a buffer in one pass, skipping
comments, `\verb`, and verbatim environments. Each table it finds is either:
- an `environment` with its range, its line, whether it is closed, its
  containers, and its float with captions and labels;
- or `generated`: `\pgfplotstabletypeset`, csvsimple's `\csvautotabular`,
  `\csvreader` with a `tabular=` option, datatool's `\DTLdisplaydb`. These
  are shown as blocks.

Tables inside a `\newcommand` or `\newenvironment` body are marked:
they are typeset where the macro is used, not where they are written.
`tableAt(text, offset)` finds the table at the cursor (the innermost, for
nested tables).

### 2.2 The parse

`parseTable(text)` reads one table into:
- its begin, its arguments by the environment's pattern (`[s` for tabular,
  `w[s` for `tabular*`, `[ws` for xltabular), and its spec entries;
- its source rows, each with its lead items (rules, blanks, comments), its
  cells, and its row end;
- each cell's whole span, its content without the blanks around it, its `&`,
  and the `\multicolumn` and `\multirow` at the start of its content, with
  their arguments.

The leaves tile the text, so `print(parse(t)) === t`, byte for byte, for any
input: an unclosed group, a stray `\end`, half a `\multicolumn`. The
fast-check test splices corpus tables at random to make sure.

Things the parse does not take apart:
- a nested environment, `\verb` and a brace group are text of their cell;
- a control word followed directly by `[…]` takes the bracket as its own
  (`\csvreader[late after line=\\]` does not end a row there).

Lead commands are recognised only before a row's first content, as TeX
recognises `\noalign` material only at a row's start.

### 2.3 The grid

`gridOf(table)` lays the rows out:
- **Columns** come from the spec, expanded: repeats unrolled, user column
  types (`columnTypesIn`) counted.
- **Slots.** Cells take slots left to right; `\multicolumn{n}` takes n. A
  `\multirow{n}` covers the slots below (or above) it in its columns; the
  covered rows keep their own source cells, whose text is kept.
- **Rules on boundaries.** Each rule is placed on its boundary, with its
  columns for `\cline` and `\cmidrule`.
- **longtable.** Each row gets its section (firsthead, head, foot, lastfoot,
  kill, body). The `\caption` row is one cell spanning every column, since
  longtable makes it a `\multicolumn` of all of them. An `\endhead` with
  nothing before it makes no row, because it begins with `\crcr`.

Each grid cell carries the span an edit of its text replaces. That is the
content, or the last argument of its `\multicolumn` or `\multirow`.

### 2.4 What is shown, and why

The rule is the picture editor's: what the editor cannot vouch for, it shows
and does not edit. A shown row blocks the structural edits (rows, columns),
since they would have to know where its cells are; cell text elsewhere stays
editable. The reasons, as the report words them:

| Shown | Why |
| --- | --- |
| A row holding a command the document defines to write `&`, `\\` or a rule | its cells are not where the text says (`rowMakersIn` reads the document's `\newcommand`s) |
| A row holding `\input`, `\include`, `\csvreader`, `\DTLforeach`, `\foreach`, … | its rows come from elsewhere |
| A row with more cells than the spec has columns | TeX stops with "Extra alignment tab" |
| `\multicolumn` whose count is not a number | its span is unknown |
| A spec holding a macro | the columns are known only when TeX runs |
| A table inside a definition | typeset where the macro is used |
| `\pgfplotstabletypeset`, csvsimple, datatool tables | made from data. Its data can be edited instead (stage 9) |
| The `tblr` family | tabularray's key-value spec and `\SetCell`: read in stage 7 |
| nicematrix's `\Block` | a span the parse does not lay out |

### 2.5 The manner

`mannerOf(grid)` reads how the author writes rows:
- **perLine:** one row per line or several;
- **indent:** the rows' indentation, taken from rows whose first cell has
  text;
- **sep and endSep:** the text around `&` and before the row end;
- **rowEnd:** `\\` or `\tabularnewline`;
- **aligned:** whether the `&` and row ends of whole rows stand at the same
  display columns;
- **rules:** booktabs, `\hline`, or none;
- **grid:** a full rule at every inner boundary, needing at least two;
- **ruleOnRowLine:** whether rules follow `\\` on the row's line;
- **lastEnds:** whether the last row has an end.

Every edit writes in this manner (§3.1).

### 2.6 The report and `tf table report`

`reportTables` gives one line per table: its environment, line and
containers, rows × columns, cells editable and shown, spans, rules,
sections, the assumed column letters, the float, and the manner, then the
shown reasons. `--rows` adds each row's line and state.

`tf table report <file> [--main m.tex] [--rows] [--json]` prints it for a
file. Column types and row-writing macros are read from the file and from
`--main`. It only reads, and runs no TeX. The owner can run it on papers of
their own and pass on the counts (§10).

### 2.7 The corpus

`corpus/tables/` holds thirteen made-up papers, each of which compiles
without errors with native pdfLaTeX (TeX Live). Between them they cover:
- `basic`: kernel tabular, the layouts of §1.4, a spec macro, `\cr`, `[t]`
  and `[b]`;
- `booktabs`: booktabs with `\cmidrule` trims, `\addlinespace`,
  `\specialrule`, `\morecmidrules`;
- `spans`: `\multicolumn` and `\multirow`, nested and negative;
- `array`: `>{}` and `<{}`, `@{}` and `!{}`, `m`/`b`/`w` columns,
  `\newcolumntype` with arguments;
- `widths`: `p` columns with `\raggedright\arraybackslash`, `tabularx`,
  `tabular*`, `tabulary`, `\resizebox`, `adjustbox`;
- `longtable`: heads, feet, a caption row, `\kill`;
- `siunitx`: `S` columns and `table-format`;
- `colour`: `\rowcolors`, `\rowcolor`, `\cellcolor`;
- `makecell`: `\makecell`, `\thead`, `\Xhline`;
- `notes`: threeparttable, `sidewaystable`, `landscape`, `subtable`,
  `minipage`;
- `macros`: row macros, `\input` rows, `\csvreader`, `\pgfplotstabletypeset`,
  a table in a definition;
- `tblr`: tabularray, nicematrix;
- `layout`: tables in `array`, math, nested tables, comments.

Each paper has a golden report (`<paper>.report`, rows included);
`TABLES_GOLDEN=write` rewrites them. Counts are in §8.

## 3. Edits

### 3.1 Principles

- **An edit is a pure function** `(grid, intent) → Replacement[]` over the
  table's text. Untouched bytes are never written again. The functions live
  in `packages/tables`, with no DOM and no session, so the in-editor
  commands, the window and the tests use the same code.
- **The text is the model.** After an edit, the table is parsed again. Parse
  and grid take 0.1 ms for a 20 × 6 table and 7 ms for 2000 × 10 (186 KB),
  so nothing is kept in step by hand.
- **New text follows the manner.** New text goes:
  - on a line of its own at the rows' indentation, or on the row's line
    when rows share lines;
  - joined with the author's separator;
  - padded to the author's columns when they line up;
  - in booktabs or `\hline` style, as the table already is.
- **Refuse rather than guess.** An edit the grid cannot vouch for is refused
  with a reason the interface can show. Reasons include a shown row in the
  way, an uncounted spec, an `\hhline` (whose argument names every column),
  and a column inside a nested repeat.
- **Every edit has an inverse that gives the text back byte for byte.** A
  row inserted then deleted, a column inserted then deleted, a cell set then
  set back. The tests check this on every structurally editable corpus table
  at every position.

### 3.2 Cell text

`setCellText(grid, row, col, text)` replaces the cell's text span. When the
table's `&` are lined up and the new text fits the gap, the blanks after it
shrink or grow so the next `&` stays put. Otherwise the alignment is left
ragged at that row: the author can re-align on request (§3.10), and the
editor never re-flows a table nobody asked it to.

An absent slot (a short row) gets the `&`s it needs. A first cell whose text
starts with what the source before it would take as an argument is guarded
with `{}` (§1.1): `[` or `*` after `\\`, `[` after booktabs' rules (and `(`
in a longtable), the optional arguments a rule or colour command can still
take (`edit.ts` `takenBefore`). Math cells, edited in place with
the editor's math support, come in stage 8; the edit is still `setCellText`.

### 3.3 Rows

`insertRow(grid, at, {cells, side})` places the new row relative to the
rules at the boundary:
- **side `below`** (the default) puts it right after row `at − 1`, inside
  that row's section and before the rules under it. A row added under a
  header joins the header, above the `\midrule`.
- **side `above`** puts it right before row `at`, after the rules above.

The text goes:
- at the end of the row's line when only blanks or a comment follow its end;
- right after the row end, on the same line, when rules follow there.

In a grid of `\hline`s, the new row goes after the rule run and brings its
own copy of the run, so the grid stays a grid. When the last row has no
`\\`, it gets one, and the new last row goes without. A `\multirow` whose
rows the new row falls inside counts one more.

`deleteRow(grid, at)` mirrors insertion exactly:
- the whole line when the row has it alone;
- the row and the line break before it when rules follow it on its line;
- the row up to the next row when they share a line;
- in a grid, the rule under it as well;
- a covering `\multirow` counts one fewer.

A row cannot be deleted when it is the table's last.

### 3.4 Columns

`insertColumn(grid, at, {spec, cells, side})` changes four things.

**The spec.** The new entry is a copy of its neighbour's (`>{\bfseries}l`
stays bold-left), or the spec text given. Then:
- at an inner boundary with a rule or separator between the neighbours,
  `side` says which neighbour it is written beside;
- at the outer edges it goes inside, keeping the edge's `@{}`;
- in a spec ruled at every boundary (`|l|c|r|`), it brings its `|`;
- in a `*{n}{c}` whose unit is the same single column, n becomes n + 1;
- otherwise the repeat is unrolled around it;
- a spaced spec (`l c r`) gets its space.

**Every row.** Each row gets a cell after the slot `at − 1`:
- a `\multicolumn` the new column falls inside spans one more instead;
- a short row gets the cell only when it has text;
- an empty first cell, whose blanks belong to the row's lead, gets the new
  cell after its `&`;
- when the `&` are lined up, the new cell is written just before the next
  `&` so that every column after it moves by the same width.

**Ranges.** Every `\cline` and `\cmidrule` range shifts or grows.

**Not here.** longtable's caption row has no cells to add.

`deleteColumn` mirrors all of this:
- the spec entry goes, with its rule in a ruled spec, or n − 1 in a repeat;
- each row's cell goes with its `&`;
- a `\multicolumn` over it spans one fewer;
- a rule whose only column it was goes.

### 3.5 Moving a row or a column (stage 2)

A move is a delete and an insert of the same text, carried across: the
cell texts move, and the separators and padding are rewritten in the
manner. Moving a column moves its spec entry with it, carrying a `>{…}`.

Spans and rules:
- a move across a `\multicolumn` is refused;
- a column moved into a span is refused;
- moving a row keeps the rules at their boundaries: full rules belong to
  positions, not rows;
- a `\cmidrule` travels with the row above it, since it underlines that
  row's group;
- comments on a row's line go with the row.

The inverse is the move back.

### 3.6 Merge and split (stages 2 and 5)

- **Across columns:** `\multicolumn{n}{spec}{text}`. The merged cell's spec
  takes the first column's alignment and repeats the rules of the outer
  boundaries (`{|c|}`). That is the usual trap: a `\multicolumn`'s spec
  replaces the columns' rules.
- **Across rows:** `\multirow{n}{*}{text}` in the top cell, the cells below
  emptied. Their text is joined into the merged text, or the merge asks
  first. Full rules between the merged rows become `\cline`s or split
  `\cmidrule`s over the other columns. `multirow` is added to the preamble
  on Apply.
- **Both:** `\multicolumn{n}{…}{\multirow{m}{*}{text}}` in the top row and
  `\multicolumn{n}{…}{}` in the rows below, the standard idiom.

Split is the inverse and is tested as such. Stage 2 takes merging across
columns, the common case. Stage 5 takes rows and both, with their rules.

### 3.7 Alignment (stage 2)

- **A column:** its spec letter (`l c r`), or for a paragraph column a
  `>{\raggedleft\arraybackslash}` before `p{…}`. An `S` column is set
  through its options.
- **A single cell:** `\multicolumn{1}{r}{text}`, repeating the boundary
  rules.
- **Decimal alignment:** an `S` column (§4, numbers).

### 3.8 Rules (stage 2)

Adding a rule under a row or over a column range uses the table's style:
`\midrule` or `\hline`, `\cmidrule(lr){a-b}` or `\cline{a-b}`. A table
with no rules gets booktabs if the document loads it, else `\hline`.
Removing a rule removes its lead item and the blanks the manner gave it.

The one-click conversion is stage 2's **Publication style**:
- the first `\hline` becomes `\toprule`, the one under the header
  `\midrule`, the last `\bottomrule`;
- the other full rules go, or become `\addlinespace` where they separated
  groups;
- `\cline` becomes `\cmidrule(lr)`, with existing `\cmidrule` trims kept;
- vertical rules go from the spec and from every `\multicolumn` spec;
- `booktabs` is added.

It cannot be inverted; its oracle is golden outputs and a compile with its
shape confirmed.

### 3.9 Paste (stage 2; blocks in stage 4)

The clipboard readers exist (`packages/editor/src/assist/table-read.ts`).
They read HTML, TSV and CSV into a grid with spans, bold and italic and
`<th>`, and the HTML reader is tolerant and needs no DOM. `table-write.ts`
escapes text and recognises numbers. Pasting into a table writes the
pasted block over the cells from the cursor's cell. Rows and columns are
added with `insertRow`/`insertColumn` when the block is larger, and each
cell is written with `setCellText`: one Undo. Outside a table, today's paste
as a new table stays (it moves onto the same writer in stage 2).

### 3.10 Re-aligning only where the author aligned

When the manner says `aligned`, edits keep the columns (§3.2–3.4). A
table that is not aligned is never padded. **Line Up Columns** is a
command that pads on request. It is Tidy Table's aligner
(`packages/editor/src/assist/tidy-table.ts`), moved into `packages/tables`
so that there is one aligner. The aligner pads only whole rows on one
line, leaves rows with comments or line breaks alone, and counts display
width (wide characters count two).

### 3.11 Sort (stage 2; several keys in stage 4)

A sort orders the rows of one section, never the header. It is stable, by
one or more columns, each with its own comparison:
- **numeric:** reads `−1.5`, `1,234.5`, `1.23(4)`, siunitx's forms, and
  `$-3$`;
- **text:** with markup stripped;
- **locale:** `Intl.Collator`, in the language of the document's babel or
  polyglossia when there is one.

Constraints:
- rows tied by a `\multirow` move together;
- a row whose key column is spanned by a `\multicolumn` is a group header,
  and the sort happens within groups, which `\midrule` and `\addlinespace`
  also delimit;
- rules stay at their boundaries.

The oracle: the multiset of rows is unchanged, and the order is the one asked
for.

### 3.12 Fill, series, transpose, find and replace (stage 4)

- **Fill down or right** copies a cell's text over a range.
- **Series** continues a numeric step (`1, 2` → `3, 4`; `0.5, 1.0` →
  `1.5`) or a trailing number (`A1, A2` → `A3`).
- **Transpose** writes the body anew. It is the one edit that is not
  minimal, since every cell changes place. Spans swap: a `\multicolumn`
  becomes a `\multirow` and the reverse. The spec is rebuilt from each new
  column's most common alignment. Full rules become vertical rules only in
  `\hline` style; booktabs has none. The oracle: transpose twice gives the
  original cells and spans.
- **Find and replace** works on cell texts only, plain or regular
  expression: one `setCellText` per cell, one Undo.

## 4. Beyond a word processor: where each capability goes

The principles do not change: minimal edits, the author's manner, the round
trip, checks against real TeX. Each capability is placed in a stage of §8.
"(window)" means it needs the window (stage 3); the others are in-editor
commands first.

| Capability | How, in TeX's terms | Stage |
| --- | --- | --- |
| **1. Spreadsheet editing** | | |
| Tab, ⇧Tab, Enter and arrows between cells | In the editor: Tab moves to the next cell's content (`cellAt` from the cursor), adding a row after the last. In the window: the grid's own keys | 2 (in the editor), 4 (window) |
| Range selection by drag or ⇧-click; whole rows and columns | The grid overlay's selection model (cells, ranges, rows, columns) | 4 (window) |
| Copy and paste blocks within and between tables, with Excel, Numbers and Google Sheets | Paste: table-read.ts (HTML and TSV); copy: TSV and HTML both on the clipboard, cells as plain text with bold and italic carried, `\multicolumn` as `colspan` | 2 (paste), 4 (copy and blocks) |
| Fill down or right; series | §3.12 | 4 |
| Transpose | §3.12 | 4 |
| Sort by one or more columns: numeric, text, locale | §3.11 | 2 (one key), 4 (several) |
| Find and replace in the table | §3.12 | 4 |
| Undo for every step | In the editor, each command is one transaction. In the window, each step is one step of the working copy's history, and Apply is one Undo in the paper | 2, 3 |
| **2. Structure** | | |
| Merge and split across rows and columns, with spans and rules | §3.6 | 2 (columns), 5 (rows, both) |
| Move rows and columns by drag | §3.5; dragging in the window | 2 (commands), 4 (drag) |
| Insert or delete several at once | The edits applied in turn, each on the text the last one left (a parse is milliseconds), given to the editor as one change | 2 |
| longtable heads and feet repeated on each page | Write `\endfirsthead`/`\endhead`/`\endfoot`/`\endlastfoot` sections: "repeat the header on each page" copies the header rows into a head section with a "continued" line | 5 |
| Diagonal or rotated header cells | `\rotatebox[origin=c]{90}{…}` (graphicx) or makecell's `\rothead`; diagonal through `diagbox`. Each is added on Apply | 5 |
| **3. Typography in one click** | | |
| Publication style: `\hline` grids to booktabs, no vertical rules, `\addlinespace`, `\cmidrule` trims kept | §3.8 | 2 |
| Zebra stripes | `\rowcolors{2}{gray!10}{}` before the table and `xcolor` with `[table]` (that is, colortbl), added on Apply as the picture editor adds TikZ libraries | 5 |
| Header row bold or small caps | `\textbf{…}` or `\textsc{…}` around each header cell's text, or makecell's `\thead` where the table already uses it | 5 |
| **4. Numbers** | | |
| siunitx `S` columns: detect, convert, `table-format` from the data | Detection: a column whose cells are all numbers (`isNumber`) apart from the header. Conversion: `S[table-format=3.2]`, from the widest integer and decimal parts (signs and uncertainty included), header cells braced `{…}` | 6 |
| dcolumn `D` columns: read, convert, both ways with `S` | `D{<in>}{<out>}{<places>}` and a document's `\newcolumntype{d}[1]{D{.}{.}{#1}}` read as numeric; conversion writes `<places>` from the data, text cells in `\multicolumn{1}{c}{…}` | 6 |
| Consistent rounding or significant figures across a column | Rewrites the cells' text (the numbers, not their markup); or, for `S`, `round-mode`/`round-precision` options, as the author chooses | 6 |
| Units in headers | `{Mass (\unit{\kilo\gram})}` or `{Mass / \unit{kg}}`, in the document's siunitx version's form | 6 |
| Negative numbers and uncertainties | Read and written in siunitx's forms (`-1.23`, `1.23(4)`, `1.23 \pm 0.04`); sort and detection understand them | 6 |
| Computed rows (sum, mean, percentage) | Written as plain numbers. The formula lives only in the editor: on opening, a row whose numbers are the column sums (or means) of the rows above, to the column's precision, is recognised as such, and offered for recomputation when those change. Nothing is stored in the TeX or beside it | 6 |
| **5. Widths and layout** | | |
| Column widths by dragging | Dragging a column boundary in the window writes `p{3.2cm}` (or `X` in tabularx, `w{l}{…}` where the author uses array's fixed widths); measured widths come from SyncTeX (§5.2) | 7 (window) |
| Fit to `\linewidth` | tabularx with `X` columns for the text columns (recommended), or `\resizebox{\linewidth}{!}{…}` with a warning that it scales the font | 7 |
| Landscape | `sidewaystable` (rotating) for a float, `landscape` (pdflscape) around a longtable | 7 |
| Split a too-wide table | Into two tables sharing the first column, each with the header; the split point chosen by measured widths | 7 |
| Convert between `tabular`, `tabular*`, `tabularx`, `longtable`, `tblr` | The environment, its arguments and spec letters rewritten; body kept. Not every conversion is possible: longtable cannot sit in a float, so its caption moves into the table, and a conversion that would lose something is refused with the reason | 7 |
| **6. Content** | | |
| Math cells edited in place | The cell field is a CodeMirror editor with the main editor's math support (completion, matching, preview); `setCellText` writes it | 8 (window); in-editor cells already are the editor |
| Footnotes in tables | threeparttable: `\tnote{a}` in the cell and an entry in `tablenotes`, kept in step | 8 |
| Caption and label | Shown and edited at the window's top. A label is renamed through the existing Rename (Edit → Rename Label or Citation Key…), so references follow | 8 |
| Cell colours | `\cellcolor{…}` in the cell, `\rowcolor` in the lead; colortbl added | 5 |
| **7. Import and export** | | |
| CSV, TSV | Files read with table-read.ts's readers; written as a new table, or into a range | 9 |
| xlsx, reading only | A reader of its own (§8, risk 7): the zip's central directory, `sharedStrings.xml` and one sheet's XML, values only (formulas' cached values), no macros, no external links, no styles but bold and italic, with limits on sizes and counts | 9 |
| Markdown, HTML | Pipe tables, and HTML tables through table-read.ts | 9 |
| csvsimple and pgfplotstable data files | Either convert to a written table, or edit the CSV file itself in a grid (the same grid, no TeX in it), the `\csvreader` table shown typeset | 9 |
| Export a table as CSV or Markdown | Cell text with simple markup carried (`\textbf` → `**`), math kept as source | 9 |
| **8. Insert → Table…** | A gallery of starting styles (plain, booktabs, striped, numeric with `S`, longtable), with the size chosen by dragging a grid (today's picker), a float with caption and label as an option, the packages each needs added in the same Undo. It replaces today's template (`tabularTemplate`) | 2 |
| **9. Seeing it** | The real typeset table, opened from the paper's checkpoint as the picture editor's stage 7 does, with the grid laid over the typeset cells (§5) | 3 |

**Left for later, and why:**
- **Live formulas in the TeX: never.** TeX has no place for them, and a
  document must typeset the same without the editor.
- **tabularray beyond reading and conversion** (stage 7). Its key-value
  syntax is a language of its own; reading first, writing where it is
  plain.
- **Editing `\hhline` and nicematrix's `\Block`.** Rare in papers, and
  each has its own argument language. They stay shown.
- **A table spanning a page break in a float, sideways longtables.** Rare,
  and packages differ.
- **Charts from tables, cell comments, tracked changes.** Not a table
  editor's job here.

## 5. Typesetting and the window

### 5.1 In the editor or in a window

Both, in that order:
- **In-editor commands (stage 2).** Insert row above/below, delete,
  move, column the same, alignment, rules, merge across columns, sort,
  Publication style, Line Up Columns, paste into a table, Tab between
  cells. They work on the table at the cursor, from a **Table** submenu in
  the context menu and the menus, with keys. They need no session and no
  window. They are fast (the edits are milliseconds), they are where most
  table edits happen today, and they use the stage 1 edits as they are.
- **The window (stage 3 on).** For what needs the typeset table: seeing
  the real result, ranges, dragging rows and widths, merging over rows,
  colour, numbers, layout. It is a sibling of the picture window: the same
  lifecycle, link, Apply and Revert, and the same main-window cases
  (docs/22 §2.5).

**The window's main view should be the typeset table with the grid over
it.** Cells are selected and edited in place. A field opens over the cell
with its source text, grows as needed, and the table re-typesets as one
types. Reasons:
- the exact result is the point of a TeX editor's table tool, and the only
  thing a word processor cannot be beaten on;
- SyncTeX gives exact cell boxes (§5.2), so the overlay costs no guessing;
- the picture editor made the same choice: the picture as TeX typesets it,
  in the paper (docs/22 §9, decision 4).

**A source grid, linked, is the second view.** Every cell is a uniform box
of its source text, with the same selection and keys. It is better for
long data entry, for cells whose typeset form is tiny or empty
(`\phantom`, a rule), for very wide tables, and for longtable heads and
feet that the first page does not show. The source pane (the working copy)
is the third view, as in the picture window. The window remembers which of
the first two the user last used.

### 5.2 How cells are measured

**From SyncTeX's boxes, with nothing put in the cells.** TeXforge's preview
runs always write SyncTeX (`-synctex=-1`, docs/08). In it, a tabular is an
hbox holding a vbox: the alignment. The vbox's hbox children are the
rows, and their children are the cells, each with its x, y, width,
height and depth in scaled points. The rules this follows were found in a
spike with native pdfLaTeX and confirmed on the corpus (§8):
- **Spans.** A `\multicolumn{n}` is one box, followed by n − 1 void boxes.
- **Short rows** have only the cells they hold.
- **Rule rows.** Each `\cline` and each `\cmidrule` makes a row of its own,
  as wide as the last column it reaches. For `\cmidrule` the check found
  this, also when two are drawn side by side on one line, where the spike
  had assumed one row per run.
- **No rule boxes.** `\hline`, the booktabs rules and `\addlinespace` are
  `\noalign` material: they leave gaps between rows, not boxes. The overlay
  draws rules from the parse at those gaps.
- **Line numbers.** TeX finishes the alignment at `\end{…}`, so the
  alignment's box carries that line, which is how `alignmentsAt` finds it.
  A paragraph cell's vbox can end on the same line, inside the alignment;
  the candidate whose shape matches is the table's (`matchShape`).
- **tabularx** typesets its body at `\end`, so every row and cell carries
  the `\end` line; order still identifies them.
- **longtable**'s rows are not in one alignment box: they go to the page one
  by one, as hboxes in the page's vbox, page by page.

**Why not marks**, as the picture editor's capture macros do? Marks inside
cells are material in the cell. siunitx parses an `S` cell's content and
would see them, `\makecell` and an author's macros might too, and they
would have to be kept out of the source the editor writes back. SyncTeX
is passive: the run is the paper's own, in every engine.

**The check ("confirmed").** `predictShape(grid)` gives the rows TeX should
make: rule rows per `\cline` and `\cmidrule`, then each row's slots and its
void slots. `compareShape` compares them with the measured alignment. A
table that matches is confirmed: every overlay box is a known cell. One
that does not stays readable, but the overlay is drawn only from the rows
that match, and the window says why.

**Where the coordinates are true.** In the window, the table is shipped as
its own page: a copy of its box, as the picture editor ships the picture's
(docs/22 §1.3). The coordinates are then that page's, unscaled even when the
paper puts the table in `\resizebox`. The paper's own page would have
SyncTeX's unscaled numbers under a scaled drawing. longtable cannot be
boxed, so its window shows the paper's own pages with rows from each page's
SyncTeX.

Still to verify in stage 3: LuaTeX's and XeTeX's SyncTeX (both write the
same records; the corpus check runs pdfTeX), and the `latex`/dvips route.

### 5.3 What is shared with the picture editor

The picture session (`packages/core/src/picture/`) is mostly not about
TikZ:
- **`fork.ts`** (opening from the paper's checkpoint, 36–165 ms in docs/22
  stage 7) is about a range of the paper, not a picture.
- **`link.ts`** (the range mapped through the main window's changes) is
  the same.
- **`session.ts`** (945 lines) mixes the two. Generic: the derived world,
  checkpoints, following the main window, restoring before the range,
  stopping at a page. TikZ: the capture macros and the stop conditions read
  from the capture file.
- **`macros.ts`** is TikZ's alone.
- **`messages.ts`** checks shapes that are generic, except the candidate's
  limit.

So the session becomes a **region session** with a kind: how the job is
composed around the range, what tells it to stop, and what it reads back.
For TikZ these are the capture macros and the capture file. For tables:
- the table's box is copied and shipped as its own page, with a few lines of
  macros (the picture's capture hooks seventeen of pgf's macros; this needs
  only `\setbox` and a shipout);
- the read-back is SyncTeX's records of that page.

Of the window:
- `packages/app/src/main/picture-window.ts` (lifecycle, preload, port) and
  `packages/editor/src/picture-link.ts` (the link in the main editor) are
  generic;
- in `packages/app/src/picture/`, the canvas (page display, zoom, pan), the
  source pane, Apply/Revert/Close and model.ts's merging of the main
  window's changes are generic;
- draw.ts, hands.ts and style-panel.ts are TikZ's.

**Recommendation.** Do the refactor at the start of stage 3, as its own
step, with the TikZ tests and `e2e:picture` passing before and after, and
at a time when no other agent is changing those files. Stage 1 and stage 2
touch none of them.

### 5.4 Apply

The window's Apply goes through `outsideEditSpec`
(`packages/editor/src/outside-edit.ts`): one isolated history transaction,
checked against the text it expects. The packages an edit needs (booktabs,
multirow, colortbl through `xcolor` with `[table]`, siunitx, tabularx,
threeparttable, makecell, rotating, pdflscape) are added to the main
file's preamble in the same Undo, as paste-table does today and the picture
editor does for libraries. When the preamble is not in an open main file,
the edit says which package is needed instead.

A package the built-in tree lacks (colortbl, siunitx, makecell,
threeparttable, tabularray, csvsimple and tabulary are not in it) is
offered only when the document's tree has it, or with a note.

## 6. Insert → Table…

Today, Insert → Table and Insert → Tabular take a size from a grid picker
and write `tabularTemplate` (booktabs when the document loads it), with
snippet fields per cell, and the float's caption below the tabular. Stage
2 replaces the template with a gallery next to the same size grid:
- **plain:** `l` columns, no rules;
- **booktabs** (the default): the three rules, a header row;
- **striped:** booktabs with `\rowcolors`;
- **numeric:** a text column and `S` columns with `table-format`;
- **long:** longtable with its head and foot.

Each choice adds a float with caption and label (on by default), and
`\centering`. The text is written by the same writer as paste (one way to
write a new table), with the packages each style needs added in the same
Undo. The caption goes above the table, the usual convention for tables
(§10).

## 7. Speed, exactness and the oracles

### 7.1 Speed, measured

| What | Time |
| --- | --- |
| Find, parse and grid of the whole corpus (13 papers, 75 tables) | 1.3 ms |
| Parse and grid, 20 × 6 / 200 × 8 / 2000 × 10 (1 / 13 / 186 KB) | 0.11 / 0.58 / 7.2 ms |
| insertColumn on the same | 0.08 / 0.31 / 3.0 ms |
| insertRow | 0.05 / 0.24 / 2.0 ms |
| setCellText (the manner is read each time) | 0.04 / 0.20 / 1.8 ms |
| A corpus paper typeset twice (before and after), boot included, TeXforge's pdfTeX, TeX Live 2025 | 0.3–0.8 s |

In the window, an edit costs a checkpoint restore and the table's own
typesetting. By the picture session's figures (docs/22 §4.3, stage 7) that
should be tens of milliseconds for an ordinary table; stage 3 measures it. In-editor commands cost the
edit alone.

### 7.2 The oracles

- **Round trip:** `print(parse(t)) === t` on every corpus table, on 400
  generated tables (random specs, spans, rules, separators, row ends,
  comments), and on 1500 corpus tables spliced with junk at random. The
  splicing found one bug: `\\end{…}` is a row end and the letters "end".
- **Inverses:** every edit and its inverse on every structurally editable
  corpus table, at every row and column position, with both sides. The
  other cells keep their text, and the new cells hold what was asked.
- **Goldens:** each paper's report.
- **Real TeX:** each paper typeset with TeXforge's pdfTeX in an
  EngineHost, preview mode, with the session's trees. Each table's
  alignment is compared with the parse, then a column is inserted in every
  structurally editable table at once. The paper must compile without
  errors, the new cells' text must be on the page (mupdf), and every table
  must be confirmed again with one more column.
- **Per kind, as later stages add edits:**
  - sort keeps the multiset of rows;
  - transpose twice is the identity;
  - merge then split is the identity;
  - paste then copy gives the clipboard back, for plain cells;
  - conversions are checked against golden outputs and a confirmed compile;
  - alignment changes are checked by where the cell's content box sits in
    the cell box.

## 8. Plan

In agent-hours. Stage 1 took one agent session (the spike, the corpus, the
package, the tests and this design). The order puts first what could make
the rest not worth building, then what is useful without a window.

| Stage | What | Depends on | Agent-hours | Gives |
| --- | --- | --- | --- | --- |
| 1 | **Reading and the first edits.** `packages/tables`: find, parse/print, the grid, the manner, the report, five edits with inverses, SyncTeX's alignment and the check; the corpus and its goldens; `tf table report` | — | done | Counts the decision needs; the edits the commands use |
| 2 | **In-editor commands.** The Table submenu and keys: rows and columns (several at once), moving them, alignment, rules, merging across columns, sort by one key, Publication style, Line Up Columns (Tidy Table's aligner moved), paste into a table, Tab between cells; Insert → Table… with its gallery; help pages; an e2e | 1 | done | Most everyday table edits, in the paper, one Undo each |
| 3 | **The window, to look and type.** The region session (§5.3 refactor), the table's page and its SyncTeX, opening from the checkpoint; the window with the typeset table and the overlay, cells edited in place, the source grid, the source pane; link, Apply, Revert; `e2e:table` | 1; the picture session settled | 10 | Edit Table opens the exact table; typing in a cell shows it typeset; Apply is one Undo |
| 4 | **Spreadsheet editing in the window.** Selection of cells, ranges, rows and columns; keys; copy and paste blocks within and between tables and with spreadsheets (TSV and HTML both ways); fill and series; transpose; sort by several keys; find and replace; dragging rows and columns; Undo per step | 3 | 10 | The window as a spreadsheet over a TeX table |
| 5 | **Structure and typography.** Merge and split over rows and both ways, with rules; longtable heads and feet; rotated and diagonal headers; stripes; header bold or small caps; cell colours; packages on Apply | 2, 3 | 8 | The one-click typography |
| 6 | **Numbers.** `S` columns detected and converted with `table-format`; rounding and significant figures; units in headers; negatives and uncertainties; computed rows recognised | 2 (commands), 3 (marks in the window) | 6 | Numeric tables done right |
| 7 | **Widths and layout.** Widths by dragging; fit to the line (tabularx or `\resizebox`); landscape; splitting a wide table; converting between environments; reading and editing `tblr` | 3 | 10 | Tables that fit, in the environment wanted |
| 8 | **Content.** Math cells in place with the editor's math support; threeparttable notes; caption and label with Rename | 3 | 4 | |
| 9 | **Import and export.** CSV and TSV files; xlsx through its own reader (with a security read); Markdown, HTML; csvsimple and pgfplotstable data; export as CSV or Markdown | 2 | 8 | Data in and out |

A first version that is useful on its own is stage 2 (about 8 hours). The
window as an editor worth opening is stages 3 and 4 (about 20 more). All
of it is about 64 agent-hours beyond stage 1.

Overlaps:
- stage 2 is independent of the picture work and can start at once;
- stages 5, 6, 8 and 9 can run side by side once 3 is in;
- 9's readers and writers do not need the window.

### Stage 1, as built (2026-12-23)

- **`packages/tables`** (`@texforge/tables`), laid out like
  `packages/tikz`, with no dependencies:
  - `scan.ts`: the lexical helpers;
  - `spec.ts`: spec entries, user column types, expansion, `breaksLines`;
  - `parse.ts`: the lossless parse and `print`;
  - `find.ts`: tables in a buffer, containers, floats, generated tables,
    definitions;
  - `grid.ts`: slots, spans, boundaries, sections, shown rows, row-writing
    macros;
  - `manner.ts`;
  - `report.ts`;
  - `edit.ts`: `setCellText`, `insertRow`, `deleteRow`, `insertColumn`,
    `deleteColumn`, `applyReplacements`, `guardFirst`;
  - `sync.ts`: SyncTeX's box trees, `alignmentsAt`, `predictShape`,
    `compareShape`, `matchShape`.
- **Wiring.** It is wired into the workspace and the lock file, with
  `node_modules/@texforge/tables` as a link. tsconfig and vitest take
  `packages/*` by their globs. A workspace package is TeXforge's own for
  NOTICES. `packages/cli` depends on it.
- **`tf table report <file> [--main m.tex] [--rows] [--json]`**
  (`packages/cli/src/table.ts`).
- **The corpus**, 13 papers, all compiling with native pdfLaTeX:

| Paper | Tables | Blocks | Rows | Cells | Editable | Shown (rows) | Spans |
| --- | --- | --- | --- | --- | --- | --- | --- |
| array | 7 | 0 | 12 | 28 | 28 | 0 | |
| basic | 12 | 1 | 36 | 91 | 88 | 3 (0) | |
| booktabs | 5 | 0 | 19 | 76 | 76 | 0 | mc 2 |
| colour | 4 | 0 | 10 | 23 | 23 | 0 | |
| layout | 7 | 0 | 16 | 38 | 38 | 0 | |
| longtable | 2 | 0 | 13 | 30 | 30 | 0 | mc 2 |
| macros | 8 | 3 | 10 | 19 | 12 | 7 (4) | |
| makecell | 4 | 0 | 10 | 28 | 28 | 0 | |
| notes | 6 | 0 | 8 | 22 | 22 | 0 | |
| siunitx | 4 | 0 | 12 | 28 | 28 | 0 | |
| spans | 6 | 0 | 19 | 48 | 48 | 0 | mc 5, mr 5 |
| tblr | 4 | 3 | 2 | 6 | 3 | 3 (1) | |
| widths | 6 | 0 | 12 | 43 | 43 | 0 | |
| **all** | **75** | **7** | **179** | **480** | **467 (97 %)** | **13 (5)** | mc 9, mr 5 |

  The seven blocks:
  - three `tblr`-family tables;
  - a table in a definition;
  - a `\csvreader` table and a `\pgfplotstabletypeset`;
  - the basic paper's spec macro (`\threecols`), which is uncounted; its
    three cells count as shown.

  Of the 72 closed table environments outside definitions, 63 may have
  their structure edited. The other nine are the tblr family, the spec
  macro, and tables with rows from macros, `\input`, `\csvreader` or a
  nicematrix `\Block`.
- **Tests** (`npx vitest run packages/tables packages/cli`):
  - `read.test.ts`: the round trip on the corpus, generated and spliced;
    find; the grid; the goldens;
  - `edit.test.ts`: 63 tables × every position × both sides, inverses and
    untouched cells, plus hand cases for grids, booktabs, repeats, ruled
    specs, alignment, multirows, guards and refusals;
  - `sync.test.ts`: a hand-written SyncTeX stream;
  - `typeset.test.ts`: real TeX;
  - `packages/cli/test/table.test.ts`.
- **The real-TeX check** (`typeset.test.ts`) ran with TeXforge's pdfTeX in
  an EngineHost with TeX Live 2025 (texdist's discovery):
  - every paper compiles without errors;
  - **61 tables are confirmed as written**: every row's slots and void slots
    as the parse predicts;
  - a column inserted after the first in **63 tables** at once;
  - every paper compiles again without errors, and every new cell's text is
    on its page;
  - the 61 are confirmed again, one column wider;
  - longtable's two tables are compiled and searched, not compared (§5.2).

  With `TEXFORGE_TREE=builtin` the six papers whose packages the built-in
  tree has pass the same way, and seven are left out, each naming the
  package it lacks. The check corrected one assumption: each `\cmidrule`
  is a row of its own.

### Stage 9, the model, as built (2026-12-23)

The readers and writers, in `packages/tables/src/io/`, pure functions with
no DOM and no Node (so they run in the window, a worker or main). No
command, menu or window uses them yet. Every reader returns
`{ ok: true, value, notices } | { ok: false, why }` and never throws; its
limits are in §9.1.

- **The model** (`data.ts`): a `DataGrid` is rows of cell text (every row
  as long as the widest), merged cells as spans, header rows, each
  column's alignment where the source states one, each column's kind
  (number, date, text, empty), and whole-cell bold and italic.
  `values.ts` recognises numbers (signs, accounting's parentheses,
  thousands separators, decimal commas, percent, currency) and dates (ISO,
  day- or month-first, month names), and guesses a header row as Python's
  `csv.Sniffer` does. Stage 6's number reading may replace these.
- **CSV and TSV** (`csv.ts`, `text.ts`): RFC 4180 (quotes, line breaks and
  doubled quotes inside), lenient as spreadsheets are (text after a closing
  quote kept, a quote opened and never closed runs to the end with a
  notice, blank lines skipped). The separator (tab, `;`, `,`, `|`) is
  sniffed from the first 64 KiB; the header is guessed. Encodings: UTF-8
  with or without its mark, UTF-16 either way by its mark or by its zero
  bytes, Windows-1252 when the bytes are not UTF-8. `writeDelimited`
  writes RFC 4180, or csvsimple's and pgfplotstable's brace quoting, with
  an optional guard against cells a spreadsheet would take as formulas.
- **xlsx** (`zip.ts`, `inflate.ts`, `xml.ts`, `numfmt.ts`, `xlsx.ts`): the
  reader of our own that §10 decision 7 recommends. A ZIP read from its
  central directory, DEFLATE inflated by a pure-TypeScript inflater (puff's
  manner, tested against zlib at every level and strategy), a minimal XML
  scanner, Excel's number formats. It reads one sheet (the first visible,
  or one by name or index): shared and inline strings (rich runs joined,
  phonetic runs left out), numbers as their format shows them (decimals,
  thousands, percent, scientific, sections, literals), dates in the 1900
  system (with its 29 February 1900) and the 1904 one, booleans, errors,
  formulas' saved values (never evaluated), merged cells as spans, bold and
  italic from the cell's font. `xlsxSheets` lists the sheets. `.xlsm` is
  read as values with a notice (its `vbaProject.bin` is never inflated);
  `.xlsb` and OLE files (an encrypted workbook, an old `.xls`) are refused.
  Built-in formats 14 and 22, whose look depends on Excel's locale, are
  shown as ISO dates.
- **Markdown** (`markdown.ts`): GitHub's pipe tables, read (the delimiter
  row's colons as alignments, fenced code skipped, rows cut or filled to the
  header's width, inline Markdown made plain: emphasis, code, links,
  escapes, entities) and written (padded, `|` escaped, right-aligned
  numbers).
- **HTML** (`html.ts`): a bounded tokenizer of its own, no DOM: rows,
  cells, `colspan` and `rowspan` laid out as a browser lays them,
  `<thead>` and `<th>` as header rows, entities, bold and italic (tags,
  inline styles, a `<style>`'s classes as Excel writes them), alignment,
  cells hidden by `display:none` left out, `<script>` and `<style>` skipped
  as raw text, a table inside a cell giving its text to the cell.
  `clipboardHtmlTable` gives the editor's paste reader's shape
  (`editor/src/assist/table-read.ts` `htmlGrid`, checked equal on the same
  HTML in the tests), so that stage 2's paste can switch to it: that reader
  backtracks quadratically on an unclosed tag and has no limits beyond
  spans.
- **Writing a new table** (`latex.ts`): `latexTable(grid, options)` writes a
  `tabular` or `longtable`, in a `table` float with the caption above when
  asked, in the style chosen: booktabs (the default; `\cmidrule(lr)` under a
  header cell spanning columns), plain, striped (`\rowcolors`, xcolor with
  `table`), or ruled (`|l|l|` with `\hline`, csvsimple's look). Numeric
  columns are `r`, or `S[table-format=…]` from the widest parts when every
  cell siunitx reads as it stands (header cells braced). Plain text is
  escaped, the fonts' ligatures broken (`a--b` stays two hyphens), `$…$`
  kept as math when asked; spans are `\multicolumn` and `\multirow` (with
  `\multicolumn{n}{c}{}` in the rows a block covers); a row starting with
  `[` or `*` is guarded; the `&` are lined up when the rows fit 160
  characters. It returns the packages the text needs. Stage 2's gallery
  (Insert → Table…) and paste should end on this one writer (§6).
- **Export** (`detex.ts`, `export.ts`): a parsed table as CSV, TSV or
  Markdown. Cells' TeX made text: escapes, accents, ligatures, spacing,
  dressing commands give their text (`\textbf`, `\multicolumn`,
  `\makecell`, colours, boxes), siunitx's `\num`, `\SI`, `\qty`, `\si`,
  `\unit` give their number and unit, notes and labels go, any other command
  is kept as written. Math is kept as source, or read into Unicode with
  `math: 'strip'`. Markdown carries `\textbf` as `**`, `\emph` as `*`,
  `\texttt` as code. The header is the rows above the first inner full rule
  (or longtable's first head); longtable's repeated head, feet, `\kill`
  rows and caption row are left out, with a notice.
- **csvsimple and pgfplotstable** (`data-files.ts`): `dataCommandsIn`
  finds `\csvautotabular` and its family (stars included), `\csvreader`,
  `\pgfplotstabletypeset` (a file, a table read by `\pgfplotstableread`,
  or inline data), with the file's path as written (TeX reads it from the
  main file's folder: `resolveDataPath`, strings only) and the read options
  after the document's `\csvset`, `\csvstyle{every csv}` and
  `\pgfplotstableset`. `readDataFile` reads the file as the package does:
  csvsimple groups values with braces, not quotes, strips one outer pair,
  takes `%` as a comment unless respected, and leaves out lines of another
  length; pgfplotstable skips `%` and `#` lines, splits at blanks or a
  character, finds the header as `header=true` does, and knows text
  indicators, `skip first n` and `\\` row ends. `convertDataCommand` gives
  the replacement that writes the table inline: the auto commands as
  csvsimple lays them out; `\csvreader` by filling its row template with
  each line's values (`\csvcol…`, its assignments, `head to column names`,
  `\csvlinetotablerow`, `\thecsvrow`; `\ifcsvoddrow` and `\ifcsvstrcmp`
  decided), with its table, head and foot; pgfplotstable with its chosen
  columns, their names and types, and booktabs when its row styles say so.
  Filters, line ranges, preprocessors, other conditionals and tabularray
  tables are refused with the reason; pgfplotstable's number formatting is
  not reproduced (a notice says so). The design's other way, editing the
  CSV itself in the source grid (§4), needs the window; `readDataFile` and
  `writeDelimited` with brace quoting are its reading and writing.

Tests (`npx vitest run packages/tables/test/io`, 155 in 11 files, about
5 s):
- the readers on hand-made CSV, Markdown and HTML files and on xlsx files
  made by `test/fixtures/make-xlsx.ts` (its ZIP and XML written by the
  script; a test checks the committed files against its output);
- fast-check: delimited text written then read gives the fields back; CSV
  → a new LaTeX table (any style) → parsed → CSV gives the same strings;
  Markdown written then read gives the cells back; random bytes and markup
  never make a reader throw or break its grid's shape;
- inputs built to be slow (unclosed tags, quotes, brackets and comments by
  the hundred thousand) read in linear time;
- the xlsx fuzzer (`xlsx.fuzz.test.ts`): about 31,400 calls a run over
  random bytes, every prefix of the good fixtures, byte flips, lies in the
  ZIP's header fields, hostile XML spliced into rebuilt archives, odd but
  well-formed workbooks, and random good workbooks that must read back as
  written. No call threw, every result kept its limits, and the slowest call
  took under 75 ms against a bound of 2 s;
- every corpus table exports to CSV and Markdown;
- **real TeX** (`typeset-io.test.ts`, pdfTeX in an EngineHost with TeX
  Live 2025): a CSV written as booktabs in a float, with `S` columns,
  striped, ruled and as a longtable; an HTML table with spans; an xlsx
  sheet. Each compiles without errors with its cells on the page.
  csvsimple's `\csvautobooktabular`, `\csvautotabular` and two
  `\csvreader`s, typeset from their files and then written inline, give
  the same text on the page.

### Stage 2, as built (2026-12-23)

- **The edits** are pure functions in `packages/tables`, each returning
  replacements of the table's text (or why not) and the packages it needs:
  - `cells.ts`: `cellAtOffset` (the cell at a cursor), `nextCell` (Tab's
    order), `setCells` (several cells at once, filled and emptied cells
    written in the separator's spacing);
  - `move.ts`: `moveRow`, `moveColumn` (the spec entry, `>{…}` included,
    and the ranges of `\cline` and `\cmidrule` move with the column);
  - `align-column.ts`: `setAlignment` (letters; paragraph columns get
    `>{\raggedright|\centering|\raggedleft\arraybackslash}`, without
    `\arraybackslash` where the author's ragged command had none;
    `{p: width}`; `w{…}{…}`; tabulary's `L C R J`);
  - `merge.ts`: `mergeRight` (`\multicolumn`, outer rules repeated),
    `mergeDown` (`\multirow`, multirow added), `splitCell`;
  - `sort.ts`: `sortRows` with `numberOf`, `headerRows`, `sortGroups`;
  - `transpose.ts`, `publication.ts`, `write.ts` (`pasteGrid`,
    `newTable`), `finish.ts` (re-aligning after an edit, only when the
    manner says the table was aligned);
  - `align.ts`: Tidy Table's aligner, moved from the editor; Tidy Table
    calls it (§3.10: one aligner).
- **The editor** (`packages/editor/src/assist/table-edit.ts`): the table at
  the cursor (the innermost closed table environment outside a definition,
  read with the file's column types and row-making commands), each command
  as one transaction with its `\usepackage` lines when the file is the main
  file (else through the table host, as a separate change of the main
  file), and the cursor put in the cell the edit is about. Tab and ⇧Tab
  between cells are a keymap at `Prec.high`: below the insert fields and
  the snippets, above the editor's own Tab; Vim's normal mode, a selection
  reaching outside the cell, several cursors and read-only files keep Tab
  as it was. A block pasted with the cursor in a cell goes through
  `pasteGrid` (`paste-table.ts`); after a row's `\\` and outside a table the
  paste is as before. `table-host.ts` holds the host facet both read.
- **The app**: Edit → Table (`shared/commands/table.ts`; Tidy Table moved
  into it, its id and key unchanged), with ⌃⌘ and the arrows for the moves
  on the Mac; Paragraph Column… asks for a width (a window command).
  Insert → Table… and Tabular… open the gallery
  (`renderer/table-gallery.ts`), and the editor inserts `newTable`'s text
  with its packages in one Undo. `assist:installed` (main, names checked:
  letters, digits and hyphens, at most 32) says which of the styles'
  packages the tree the engine will use has: the built-in tree when
  `TEXFORGE_TREE=builtin` or no TeX installation is found. The gallery
  opens at once and greys styles when the answer comes.
- **Paste's HTML** is read by `io/html.ts` `clipboardHtmlTable` (stage 9's
  bounded reader); the editor's own reader is gone.
- **Tests**:
  - `packages/tables/test/reshape.test.ts` (589): on the corpus, every row
    moved and back byte for byte, every column moved and back, every
    alignment set and back, merges split back, sorts (the multiset kept,
    idempotent), transpose twice, Publication style's invariants, a block
    pasted at every cell; fast-check tables for moves and paste; hand cases
    with exact outputs and every refusal;
  - `packages/editor/test/assist/table-edit.test.ts`: each command as one
    Undo with its packages, Tab, the paste into cells, the gallery's table;
  - `typeset.test.ts`: every corpus paper typeset after a sort, a merge,
    Publication style and a paste, the shapes predicted from the source
    confirmed by SyncTeX and the pasted text found on the page (TeX Live
    2025; with the built-in tree, the papers whose packages it has);
  - `npm run e2e:tables -w @texforge/app`.
- **A row's first cell** is guarded by what comes before it: every edit
  that writes or moves a first cell (`setCells`, `setCellText`,
  `insertRow`, `insertColumn`, `deleteRow`, `deleteColumn`, the moves and
  sorts, `transpose`, `splitCell`, Publication style, `latexTable`) asks
  `takenBefore` (`[*` after a row end, a lead command's optional
  arguments still to come after it, at the body's start an environment's
  argument after its spec) and puts `{}` after the text's blanks only when
  needed. booktabs' `\toprule`, `\midrule` and `\bottomrule` take a
  `(trim)` only inside a longtable (booktabs' `\@BLTrule`, chosen when
  `\hline` is longtable's); elsewhere they take `[width]` alone, and the
  parser reads a `(` after one in a tabular as the next cell's text
  (`parse.ts` `LONG_RULE_ENVS`). It once read it as the rule's trim, so a
  column of `(1)`, `(2)` moved first under `\toprule` lost its header
  (`corpus/tables/numbers-regression.tex`).
- **What real TeX corrected**: `\verb` in a cell refuses a merge (it is
  illegal in `\multicolumn`'s argument); `\multirow` is refused in an `S`
  column (siunitx reads its cells as numbers); text pasted into an `S`
  column that is not a number is braced.
- **Different from the design above**, and why:
  - §3.5: a row is not moved past a `\cmidrule` or `\cline`; it is
    refused rather than carried, since which row the rule underlines is a
    guess;
  - §3.6: merging down is here (planned for stage 5), but a rule between
    the rows refuses it rather than becoming `\cline`s; merging both ways
    at once is not;
  - §3.7: a single cell's alignment (`\multicolumn{1}{r}`) is not done,
    and an `S` column's alignment is refused;
  - §3.8: adding and removing single rules is not done; only Publication
    style. The owner's request for Word-like border controls is for the
    window (stage 3 onward);
  - §3.9: a paste outside a table keeps today's writer
    (`editor/src/assist/table-write.ts`): stage 9's `latexTable` has no
    insert fields, no per-cell bold and italic and no rows-only mode, all
    of which that paste uses. Its caption is still below;
  - §3.10: there is no separate Line Up Columns command; Tidy Table is it;
  - §3.12: transpose (planned for stage 4) is here, and refuses spans
    rather than swapping them;
  - several rows or columns at once are not done: each command acts on
    the cursor's row or column;
  - Insert → Table… writes with `newTable`, not stage 9's `latexTable`,
    which has no insert fields, no caption below, no repeated longtable
    head and no empty `S` columns.

### Stage 6, the model, as built (2026-12-23)

The model only: pure functions in `packages/tables`, each edit a minimal
`Replacement[]` that touches a number's parts (its sign, digits,
uncertainty, exponent, the math round it), not the whole cell, so the rest
of each cell keeps its bytes. Results carry notes for the window and the
packages the paper then needs. The commands come once stage 2's Table
submenu is in; the marks (a computed row offered for update) come with the
window.

- **Modules:**
  - `decimal.ts`: exact decimals on digit strings. Rounding to places and
    to significant figures, half up (siunitx's default) or half to even;
    sums, means (long division with a sticky digit), medians, `agreesWithin`.
    No binary floating point, so 0.125 rounds to 0.13 and 1.005 to 1.01.
  - `numbers.ts`: `readCell`, a number with its parts and their offsets;
    `compareNumeric` for stage 2's sort (numbers by value, then text, then
    missing values, then empty cells, last either way).
  - `columns.ts`: `analyzeColumn` gives header rows, kind, decimal marker,
    manner, the `table-format` the numbers need, and the cells an `S`
    column would brace.
  - `forms.ts`: column kinds (text, `S`, `D`, with `\newcolumntype`
    aliases), and `rewriteNumber`, which writes a number from one form to
    another.
  - `convert.ts`: `convertColumn(g, col, 'S' | 'D' | 'text')`,
    `preambleNeeds`.
  - `siunitx.ts`: `siunitxIn`, `setKeys`/`setSOptions` (options changed in
    the list's own manner), `fitTableFormat`, `setSRounding`.
  - `dcolumn.ts`: `dcolumnIn`, places from the cells or from a
    `table-format`, `dIssues`, `suggestAlignment`.
  - `numedit.ts`: `roundColumn`, `setSignStyle`, `setUncertaintyStyle`,
    `unitToHeader`, `unitToCells`, `refitSpec`.
  - `computed.ts`: `addComputedRow`, `addComputedColumn`,
    `recognizeComputed`, `updateComputed`.
  - `numreport.ts`: the corpus goldens (`corpus/tables/<paper>.numbers`).
  - `cellwrite.ts`: part-level writes. In a lined-up table the blanks after
    a cell aim at the column where the same `&` stands in the other rows,
    so an edit and its inverse give the text back.
- **What is read as a number:**
  - plain decimals (`.5`, `1.50`, trailing zeros kept);
  - signs: `-`, `$-$`, a minus inside the number's math, `\textminus`,
    U+2212, `--`, and accounting's `(1.2)`;
  - thousands separators `,`, `\,`, `{,}`, a space, `'`, `~`;
  - a decimal comma per column. It is chosen by evidence: `1,25` says comma,
    `1,234.5` says point, `1,234` says nothing. `{,}` before exactly three
    digits says nothing either;
  - exponents `e5`, `\times 10^{5}` and `\cdot 10^{5}`, and a bare power of
    ten;
  - uncertainties `1.23(4)` and `1.23 \pm 0.04` (with `$\pm$`, `±`,
    `\textpm`, `+-`);
  - comparators;
  - a currency before (`\$`, `€`, `\euro`…) or after (`EUR`, `USD`…);
  - `\%`;
  - units after a number (short words, `\si{…}`, `\unit{…}`, `\qty{…}{…}`,
    and in the braces `S` needs or the `\mbox` `D` needs);
  - marks (`***`, `$^{a}$`, `\tnote`, and `\rlap{…}` round one);
  - `\num`, `\textbf` and `\bfseries`;
  - `--`, `---`, `n/a` and their kin as missing values.

  Parentheses are standard errors, not negatives, when each stands right
  under a number of its own in a row whose first cell is empty, and the
  column has no currency.
- **Header rows:**
  - a longtable's head sections;
  - else the first full rule at boundaries 1 to 3, unless every boundary is
    ruled (a grid);
  - else the leading rows that hold no number.
- **Conversions:**
  - **To S:** `S[table-format=…]`, with options that keep the column's
    look:
    - `output-decimal-marker={,}`;
    - `group-separator`, `group-minimum-digits=4`;
    - `group-digits=none` for long numbers written ungrouped;
    - `bracket-negative-numbers`;
    - `uncertainty-mode=separate` (`separate-uncertainty` for siunitx 2);
    - `retain-explicit-plus`;
    - `input-open-uncertainty=, input-close-uncertainty=` for standard
      errors.

    Headers, missing values and text are braced. Numbers are written as
    siunitx 3 reads them. This was found by typesetting:
    - a bare `-`, since `$-$` is an error;
    - no group separator: `\,` ends the number and the rest is printed as
      text after it, and `{,}` is an error;
    - `e5`;
    - `\textbf` becomes `\bfseries`;
    - text after a number is braced when it starts with a space or a
      character siunitx would read, since `1.2 eV` is an error (`e` is
      read as an exponent);
    - a currency or unit is reserved in `table-format` (`{\$}4.2`), or the
      `\$` overprints the digits.
  - **To D:** `D{<in>}{<out>}{<left>.<right>}`, or the document's own
    `d{…}` when it defines one. Text cells go in `\multicolumn{1}{c}{…}`,
    as dcolumn's documentation advises. Numbers are written as dcolumn sets
    them:
    - a bare `-`;
    - accounting negatives with a minus, since the `)` would stand where
      the separator goes;
    - no `$`;
    - uncertainties compact, since a second separator splits the cell;
    - `\times 10^{…}`;
    - `{,}` for a comma group;
    - `\mathbf{0}.\mathbf{95}` for bold, since `\textbf` keeps the
      separator from splitting;
    - text in `\mbox{…}`.

    dcolumn braces the output separator itself, so a comma is `D{,}{,}{2}`.
  - **Back to text** (`r` by default): the braces or `\multicolumn` the
    conversion put on come off. Numbers are written for text:
    - `$-$` by default, `(…)` when the `S` column bracketed negatives;
    - `\pm` and `\times` in math;
    - the decimal comma and the grouping the column printed: siunitx groups
      integers of five digits or more with `\,`.

    A centred dot as output marker is not kept in text (noted).
  - **D ↔ S:** the `table-format` from the D column's places, and the places
    from the `table-format`. A sign takes one digit's place.
  - With the options that undo a conversion (letter, sign style, exponent,
    uncertainty, marker and group as the column wrote them), the way back
    gives the text byte for byte when the column writes its numbers alike.
    Otherwise the values are kept, row by row. A column inside `*{n}{…}` is
    unrolled.
- **Recommended defaults:**
  - **S or D:** the package the paper loads (siunitx when both), else
    siunitx (`suggestAlignment`). It formats as well as aligns (signs,
    uncertainties, exponents, grouping, rounding), takes text round a
    number, and is maintained; dcolumn only aligns.
  - **D places:** `<left>.<right>`, the widest left part and the widest
    right part over the cells. Both boxes then have fixed widths, and the
    numbers form a block centred under the header, as siunitx's
    `table-format` does. With a single number, the cell sits at the
    column's right under a wider header. `-1` is used when there are
    exponents, which have no width in digits.
  - **Rounding:** siunitx's `round-mode`/`round-precision` on an `S`
    column. The cells keep their digits, so the rounding can be changed or
    taken away, and `table-format` is refitted. Elsewhere, and for a
    selection, the rounding is written into the cells, each in its own
    manner (marker, separators, leading zero, uncertainty style), and an
    `S` or D spec is refitted. Half up and padding are the defaults, as in
    siunitx.
  - **Units:** `Length / \unit{cm}`, quantity over unit, as the SI brochure
    and ISO 80000-1 write it. `Length (\unit{cm})` is offered. `\unit` for
    siunitx 3 and `\si` for a paper using version 2's names; plain when
    siunitx is not loaded.
- **Computed rows:**
  - Labels in English, German, French, Spanish and Italian (`Total`,
    `Subtotal`, `Mean`, `Gesamt`, `Moyenne`…), with markup taken off.
    `Overall` may be a sum or a mean.
  - A row is computed when:
    - its label is known;
    - at least one numeric column's value equals the statistic, over at
      least two numbers, to the value's own precision (half a unit of its
      last place; a mean is compared as written × n against the sum, so
      nothing is rounded twice);
    - no column disagrees.
  - The rows a computed row is over: the body above it, less computed rows,
    or the block since the last full rule (subtotals).
  - A computed column is one whose header is a known label and whose rows
    agree with the numeric columns to its left. The first column, which
    names the rows, is left out.
  - `addComputedRow` writes each value at its column's precision and in its
    manner, with a currency or unit when every number has it. In a booktabs
    table it puts a `\midrule` above the row; in a table of `\hline`s, an
    `\hline`.
  - `updateComputed` rewrites each value in its cell's manner.
  - Nothing is stored in the TeX.
- **`preambleNeeds`:** the line to add, and what adding it may break.
  siunitx and dcolumn load array, which does not expand a macro written as
  a column spec (`\begin{tabular}{\threecols}`) as LaTeX's own tabular
  does. Such a table then fails, and it is named.
- **Tests:**
  - `decimal.test.ts`: fast-check against a BigInt reference, for every
    operation and both rounding rules, to places, tens and figures.
  - `numbers.test.ts`: every recogniser.
  - `numbers-columns.test.ts`: what each edit writes, on hand-made tables,
    in text, `S` and D columns.
  - `numbers-edit.test.ts`: every conversion, rounding, sign and
    uncertainty style, unit move and computed row or column, at every
    column of every editable corpus table. Each is checked for the round
    trip, values kept row by row, and the way back.
  - `numbers-report.test.ts`: the goldens.
  - `numbers-typeset.test.ts`: real TeX.
- **The corpus** gained five made-up papers:
  - `numbers-science`: units in cells, compact and `\pm` uncertainties,
    exponents both ways, a mean row, an `S` column with a total;
  - `numbers-money`: currency before and after, thousands separators,
    accounting negatives, `\textminus`, total and median rows;
  - `numbers-percent`: percentages adding to 100, missing values, a
    decimal comma as `{,}` and bare, a French mean row;
  - `numbers-regression`: stars, standard errors, observations;
  - `dcolumn`: `D{.}{.}{2}`, `D{.}{.}{-1}`, `D{.}{\cdot}{3.2}`, a `d`
    type, `D{,}{,}{2}`, headers in `\multicolumn`.

  The corpus now has 18 papers and 92 tables.
- **The real-TeX check** (`numbers-typeset.test.ts`) ran with TeXforge's
  pdfTeX in an EngineHost with TeX Live 2025:
  - every numeric column of every corpus paper was converted to `S` (71
    columns), and in a second run to D (70 columns), adding the package to
    the preamble;
  - all 15 papers that have such columns compile without errors (basic's
    `\threecols` table fails as `preambleNeeds` predicts, the only errors);
  - in **139 columns** the decimal markers line up within 0.1 pt in every
    body cell with a number. The measure is the marker's left edge, or the
    right edge of the last integer digit for a number without one. Each
    cell's box comes from SyncTeX, its characters from mupdf.
  - longtable's two columns are compiled, not measured (no one alignment).

  The check found that siunitx 3 ends a number at `\,`, that an accounting
  `)` in a D column stands at the separator's place, and that a dcolumn
  output separator needs no braces.
- **Limits:**
  - siunitx groups decimals of five digits or more by default; text written
    back from an `S` column groups only integers;
  - computed values are not written into columns with exponents or
    uncertainties (noted);
  - `round-mode=uncertainty` and rounding as text leave numbers without an
    uncertainty as they are;
  - the units move reads a header's unit only at its end (`/ unit`,
    `(unit)`, `[unit]`).
- **What the commands and the window need:**
  - commands that call these functions and apply the replacements as one
    Undo;
  - the package line from `preambleNeeds` added to the main file's
    preamble in the same Undo, with its notes shown;
  - the choice between S and D from `suggestAlignment`, and between
    rounding as text and as options (the default as above);
  - `compareNumeric` for stage 2's sort;
  - in the window, `recognizeComputed` on opening, the computed cells
    marked, and "Update" calling `updateComputed`;
  - `dIssues` shown before a conversion to D, or on a D column;
  - the notes of each result shown (for example, "negatives in parentheses
    written with a minus").

### Stage 5, the model, as built (2026-12-23)

The model only, as for stage 6: pure functions in `packages/tables`, each
giving a minimal `Replacement[]` in the author's manner (or why not), the
packages it needs (`'xcolor'` meaning xcolor with its `table` option), and
notes for the window. The window agent calls them; no window code here.
Edits of the table's own text take a grid and give replacements of the
table's text, as stage 2's do. Edits that reach outside it (stripes before
the table, threeparttable round it, its caption) take a `Place`
(`around.ts`: a text holding the table, the table found in it, its grid)
and give replacements of that text.

- **Modules:**
  - `columnparts.ts`: a column as its `>{…}`, letter, argument and `<{…}`,
    read through the document's `\newcolumntype` (`L` for `>{$}l<{$}`):
    the edits that write a spec or ask whether a cell is mathematics take
    the grid's `types` (`MergeOptions.types`, `setCellAlignment`'s
    options, the header edits' options);
  - `around.ts`: `placeAt`, `placeOf`, `placeOfIndex`, `inPlace` and
    `shiftReplacements` (a grid edit's result as one over the place's
    text); `loadedPackages`, `missingPackages` (the `\usepackage` lines an
    edit's packages need, xcolor loaded without `table` noted, and a note
    when a package that loads array would break a column spec written as a
    macro: array does not expand it), `packageLine`; the line-wise writing
    (`lineBefore`, `lineAfter`, `removeSpan`).
  - `structure.ts`: `mergeRange(g, range, {anchor})`, `splitMerged`,
    `setCellAlignment`, `cellAlignmentOf`, `extentOf`.
  - `multi.ts`: `chainEdits` and the range forms built on it:
    `insertRows`, `deleteRows`, `insertColumns`, `deleteColumns`,
    `moveRows`, `moveColumns`, `setAlignments`, `setCellAlignments`.
  - `longtable.ts`: `longtableParts`, `setRepeatedHead`,
    `removeRepeatedHead`, `setContinuedFoot`, `removeFoot`,
    `setContinuedCaption`.
  - `headers.ts`: `headerCells`, `rotateCells`/`unrotateCells`,
    `rotationOf`, `setDiagonal`/`removeDiagonal`, `diagonalOf`,
    `styleCells`/`unstyleCells`, `styleOf`.
  - `colours.ts`: `setStripes`, `removeStripes`, `stripesOf`,
    `firstBodyRow`; `setCellColour`, `setRowColour`, `setColumnColour` and
    their readers; `tableColours`.
- **Merging over rows and both ways** (§3.6). The cells of a rectangle
  become one:
  - columns only: `\multicolumn{n}{spec}{text}`;
  - rows only: `\multirow{m}{*}{text}`, the other cells emptied in the
    separator's spacing; or anchored at the bottom with `\multirow{-m}`
    (colortbl paints each row after the one above, so a coloured table
    keeps the text in the last row);
  - both: `\multicolumn{n}{spec}{\multirow{m}{*}{text}}` and
    `\multicolumn{n}{spec}{}` in the rows below.

  The texts are joined with a space in reading order. The spec takes the
  first column's alignment and its `>{…}`/`<{…}` (a math column stays
  math, and in a math table or column `\multirow`'s text keeps `$…$`, since
  multirow sets it in text mode; a math column's formulas joined into a
  text cell are written `$…$`, and text joined into a math cell is
  refused), and repeats the outer boundaries' rules
  (the left one only at the table's edge). A full rule between the merged
  rows becomes partial rules over the other columns, in its own family:
  `\hline` → `\cline`, `\midrule[w]` → `\cmidrule[w]`, `\Xhline` →
  `\Xcline`, `\hdashline` → `\cdashline`, written one after another. A
  partial rule crossing the range is cut round it. Refused: a doubled rule,
  `\toprule`, `\bottomrule`, `\specialrule` and `\hhline` between the rows,
  a rule that would vanish (the range spans every column, or a partial rule
  lies under the range alone), a merged cell reaching out of the range, a
  short row, `\verb` or a line break in a cell, a `\multirow` alone in an
  `S` column, rows of different longtable sections, the caption row.

  `splitMerged` gives the merged cell back as its cells: its text in the
  first, the rows below back to empty cells. With `rules: 'join'` (the
  default) partial rules interrupted exactly at the cell are joined again,
  into the full rule when they then cross every column. A merge of cells
  whose other cells were empty, then a split, gives the text back byte for
  byte (tested at every 2×1, 1×2 and 2×2 range of the corpus).
- **A single cell's alignment** (§3.7): `\multicolumn{1}{spec}{text}`, the
  spec with the column's decorations and the boundary rules repeated; a
  paragraph column keeps its width with
  `>{\raggedleft\arraybackslash}p{…}` (array added when the spec had no
  `>{`); `w{…}{…}` gets the letter in its first argument. An existing
  `\multicolumn` has its letter changed. `null` takes a `\multicolumn{1}`
  away again. An `X` column is refused.
- **Several at once**: each range form is the single edit applied in turn,
  each step on the text the step before left, the whole given as one
  replacement with every step's packages; a refused step refuses the whole
  with its reason.
- **longtable heads and feet** (longtable, longtable\* and xltabular):
  - `setRepeatedHead`: the header rows (default stage 6's `headerRows`)
    and their rules become the first head and are copied as every other
    page's: after the rules under the header, `\endfirsthead`, a continued
    line, the copy, `\endhead`. The continued line is longtable's own
    idiom `\caption[]{(continued)}\\` when the table has a caption (no
    second entry in the list of tables), else
    `\multicolumn{n}{l}{\emph{(continued)}}\\`; or none, and without a
    caption that is `\endhead` alone. Refused: a head already there, a
    `\label` in the header rows (it would be written twice), the header
    sharing a line with the body.
  - `setContinuedFoot`: a rule in the table's style,
    `\multicolumn{n}{r}{\emph{continued on the next page}}\\`, `\endfoot`
    and an empty `\endlastfoot` (the body's own closing rule ends the last
    page), after the head's markers or at the body's start, since head and
    foot must come before the body.
  - `removeRepeatedHead`, `removeFoot` are the inverses, byte for byte;
    `setContinuedCaption` changes, adds or takes away the head's caption.
- **Turned and diagonal headers**: `\rotatebox{90}{…}` (graphicx; another
  angle on request), or makecell's `\rothead{…}` where the paper uses it
  already (it needs `\rotheadsize` set and the rotating package, so it is
  not chosen otherwise); `\diagbox{rows}{columns}` (diagbox), or makecell's
  `\diaghead{widest}{rows}{columns}` where the paper uses it and has no
  diagbox. The wrap goes inside a braced `S` header (`{\rotatebox{90}{Mass}}`)
  and a math cell's text goes in `$…$` (a box is text mode). Taking either
  away guards a first cell from what comes before the row.
- **Header styles**: `\textbf`, `\textsc`, `\textit`, makecell's `\thead`;
  `\bfseries …`, `\scshape …`, `\itshape …` where the table writes
  declarations more often; `\mathbf`/`\mathit` in a math cell (small
  capitals there are refused). A style goes inside a turn
  (`\rotatebox{90}{\textbf{Mon}}`, `\rotatebox{90}{$\mathbf{x}$}`) so that
  either can be taken away alone. Cells in the style already are left. The
  result's `restore` holds each changed cell's old text for `setCells`;
  `unstyleCells` is the inverse.
- **Colours** (colortbl's commands, through xcolor's `table` option):
  - stripes: `\rowcolors{start}{odd}{even}` right before the table, or
    before the outermost box command holding it (its own line when the
    table starts its line). By default the body's first row is plain and
    its second shaded `gray!10`, the header left out. `firstBodyRow`
    counts rows as colortbl does, every `\cr`: a `\cline` or `\cmidrule`
    row counts too (noted). A table in no environment gets a note: the
    stripes stay in force to the end of the group, so the tables after it
    are striped too. A `\rowcolors` that is not the table's own (before an
    earlier table in the same group) is not taken away;
  - a cell: `\cellcolor{c}` at its text's start, inside a `\multicolumn`'s
    or `\multirow`'s argument (where the parse still sees the span; colortbl
    reads it anywhere in the cell), and in an empty cell before its `&`.
    Colouring the rows below a downward `\multirow` is noted (they are
    painted over its text);
  - a row: `\rowcolor{c} ` before the first cell, the cell guarded from the
    optional arguments `\rowcolor` may take;
  - a column: `>{\columncolor{c}}` before its spec entry; a column inside
    `*{n}{…}` opens the repeat round it, unless every column of the repeat
    is coloured;
  - a colour is an expression (`gray!10`, a `\definecolor`'s name) or a
    model and values (`[HTML]{D9E7F5}`). The palette a window offers comes
    from `@texforge/tikz`'s `documentColours`; tables stays without
    dependencies.
- **What real TeX corrected**: a `\multirow` in an `array` or a `>{$}`
  column took math into text mode ("Missing $ inserted"): its text keeps
  `$…$` now, and so does a formula from a `\newcolumntype` math column
  merged with a text column; diagbox, makecell and colortbl load array, which turns a
  column spec written as a macro into an error: `missingPackages` says so;
  `\cellcolor` before a `\multirow` hid the span from the parse, so it goes
  inside the argument; SyncTeX gives a spanned cell as its first column's
  box and a void box per column after it, not one wide box.
- **Tests**: `test/structure.test.ts` (unit cases with exact outputs and
  every refusal; on the corpus, every 2×1, 1×2 and 2×2 range merged and
  split, every cell aligned and back, blocks of rows and columns, header
  cells turned and styled and back, cells, rows and columns coloured and
  back, stripes, a note and the caption moved and back in every table of
  every paper, longtable heads and feet set and taken away; fast-check
  merges and cell alignments and colours on generated tables);
  `test/structure-typeset.test.ts` (real TeX, below the stage 8 section).
- **Different from the design above**, and why:
  - §3.6: the merged text is joined without asking; the window can ask
    before calling, since the edit says which cells held text;
  - §4: `\rotatebox` is written without `[origin=c]`: the corpus and the
    common usage write it bare, and its cell is set to the turned height
    either way;
  - several cells' colours go in one edit, but a merged cell's covered
    rows are coloured only when the window passes their slots.

### Stage 8, the model, as built (2026-12-23)

- **Modules:**
  - `notes.ts`: `notesOf`, `addNote`, `removeNote`, `renumberNotes`,
    `setNoteText`.
  - `caption.ts`: `captionOf`, `setCaption`, `removeCaption`, `setLabel`,
    `moveCaption`, `labelRename`, `labelKeyProblem`.
  - `mathcells.ts`: `cellMath`, `mathSpans`, `columnMath`,
    `cellTextProblem`, `setMathText`, `asText`/`fromText`.
- **threeparttable notes.** threeparttable hooks only `tabular`,
  `tabular*` and `tabularx`; an empty `tablenotes` and a `\tnote` outside
  a threeparttable are errors, so:
  - the first note wraps the table in `threeparttable`, with a caption
    directly above it (which then takes the table's width), and adds
    `tablenotes` after the tabular, each on a line of its own at the
    table's indentation;
  - the marker `\tnote{a}` goes at the end of the cell's text (inside the
    braces of a braced `S` or `s` cell; an unbraced cell of siunitx's `s`
    unit column is refused); in a cell of an `S` or `D` column (not a
    `\multicolumn`, column types read) it is `\rlap{\tnote{a}}`, after the
    number. threeparttable overlaps `\tnote` in `tabular` (its `\TPToverlap`
    is `\rlap` there) but not in `tabular*` or `tabularx`, where a bare
    marker widens the cell and moves the column's decimal markers (by
    about 4 pt in a plain `S` or a `D{.}{.}{-1}` column; a `table-format` or
    `D` places with room to spare absorb it). siunitx v3 and dcolumn both
    take `\rlap{…}` after the number as text after it (no error, the
    decimal markers within 0.5 pt of the same table without notes, in both
    table types, measured); the numbers model reads `\rlap{…}` as a mark,
    so the cell stays a number for stage 6's edits and conversions.
    `notesOf` takes the `\rlap` with its marker, so `removeNote` takes both
    and `renumberNotes` changes only the label;
  - labels follow the markers' reading order, letters or numbers as the
    table has them: a note put between others takes its place, and the
    notes and markers after it are relabelled; a cell may point to an
    existing note (`label`), and then only the marker is added; labels
    written by hand (`*`, `\dag`) are kept and a new one must be given;
  - `removeNote` takes the note and its markers, relabels the rest, and
    with the last note takes the threeparttable away again: add then
    remove gives the text back;
  - refused: a longtable (threeparttablex's `ThreePartTable` is another
    construction), other table types, a table inside a box command
    (threeparttable measures the tabular itself).
- **Caption and label.** `captionOf` reads the float's caption nearest the
  table (outside it), its short form, the label (in its argument, after
  it, or elsewhere in the float) and whether it is above or below; in a
  longtable, the caption row. `setCaption` changes the text (and the short
  caption), or adds a caption: above by default, inside a threeparttable
  and outside box commands and adjustbox; below, after all of them; in a
  longtable a caption row at the top. A table in no float is refused.
  `moveCaption` moves the caption with a label on its line or the next to
  the other side; moved back, the text is as it was (when it stood next to
  the table). `removeCaption` keeps a label of its own unless asked, with a
  note. `setLabel` changes the definition only.
- **Rename.** The window renames a label and its uses through the
  project's existing Rename: `labelRename(place, to)` gives
  `{ kind: 'label', key, to, at }`, which the window passes to
  `currentProjectTools()?.rename.offer('label', key, to)`
  (`renderer/project-tools/rename.ts`, `RenameKey.offer`). No new rename.
- **Math cells, the model side.** `cellMath` says whether a cell is in
  math mode (an `array`, a column whose `>{…}` opens math and `<{…}`
  closes it) or where its formulas are (`$…$`, `\(…\)`, `\[…\]`, `$$…$$`,
  `\ensuremath{…}`, comments and escaped dollars skipped). The edits keep
  them whole: text put into a box command from a math cell is wrapped in
  `$…$` and taken out again; font changes in a math cell are `\mathbf`;
  a merged or aligned cell's spec keeps the column's `>{$}`/`<{$}`.
  `cellTextProblem` says what would break a cell before it is written
  (braces, `$`, `\(`, environments that do not balance, an `&` or row end
  at the cell's level, a `$` in a math column); `setMathText` writes a
  formula inside a cell's delimiters, or as `$…$` into an empty text cell.
- **Tests (stages 5 and 8)**: `test/structure.test.ts` as above, and
  `test/structure-typeset.test.ts`, real TeX (TeX Live 2025 through
  texdist; TeXforge's pdfTeX in an EngineHost):
  - made-up papers, each edit measured where it lands: a cell merged both
    ways across a rule starts at the first column and ends at the second
    (SyncTeX's boxes), its text between the two rows' baselines, and it
    splits back with the rule whole; a cell aligned right ends where the
    column's widest cell ends; a longtable of 110 rows over three pages
    has its head on every page, `Table 1: (continued)` on every page but
    the first and the foot on every page but the last, and after
    `removeFoot` and `removeRepeatedHead` the head on the first page only;
    turned headers run upwards in one column of letters (graphicx and
    makecell); a diagonal corner's row name is lower left of its column
    name; bold and small capitals are set in CMBX and CMCSC; a cell's, a
    row's and a column's colour and stripes in a colour of the document's
    own are the page's pixels where asked (a row colour winning over the
    stripes, the header and the body's first row plain); a cell merged
    down with its text in the last row (`\multirow{-2}`) and coloured in
    both rows is red in both, its text between them and drawn over the
    colour (counted downwards, the row below paints over it, which
    `setCellColour` notes); a note's marker
    is raised and smaller after its cell's text, the notes under the table
    in reading order, and the caption moved below is under the table;
  - every corpus paper typeset after each of eleven edits applied to every
    table where it applies (merged both ways, merged down across a rule, a
    cell aligned, rows inserted, the header turned and bold, a diagonal
    corner, colours, stripes, a note, the caption moved, a longtable head
    and foot): no errors, every table's shape as predicted, the marker text
    on the pages. An edit whose packages bring array to a paper with a
    macro spec is left out, as `missingPackages` notes.
- **New corpus papers**: `merges.tex` (both ways across a rule, down across
  a booktabs rule, a negative `\multirow`, one cell aligned with its rules),
  `headers.tex` (`\rotatebox` and `\rothead`, `\diaghead`, `\bfseries` and
  `\textsc` headers in an `S` table), `stripes.tex` (`\rowcolors` in a
  float, `\rowcolor` with its overhang, `\cellcolor` in a `\multicolumn` and
  before a `\multirow`, a coloured repeat, `[HTML]` and `\definecolor`),
  `threepart.tex` (numbered notes, a marker in the caption, two cells on one
  note, `tablenotes[flushleft]\small`; a longtable with head, continued
  caption and foot), with their `.report` and `.numbers` goldens. The
  paper puts its body marker on a text cell: stage 6's own measurement
  (`numbers-typeset.test.ts`, `anchorOf`) takes a numbered marker's
  superscript digit as a digit of the number (`120` then `3` read as
  `1203`, 3.97 pt off), though the number itself is where it should be.
- **What the window calls** (and shows):
  - merge, split and a cell's alignment over the selection
    (`mergeRange`, `splitMerged`, `setCellAlignment(s)`), the range forms
    for rows and columns;
  - the longtable commands when `LONG_TABLES` has the environment;
  - `headerCells` for the default selection of the header commands;
    `styleCells`' `restore` kept for its Undo;
  - the colour commands with `documentColours`' palette;
  - `addNote` and friends, `captionOf`/`setCaption`/`moveCaption`/`setLabel`,
    `labelRename` handed to the project's Rename;
  - `cellMath` and `cellTextProblem` before writing a cell;
  - each result's `packages` through `missingPackages` on Apply (and its
    notes shown), and each result's `notes`.

### Stage 3, as built (2026-12-23)

- **The region session** (`packages/core/src/region/session.ts`, §5.3).
  What a range of the paper needs, whatever is in it, is
  `RegionSession<X, M>`: the derived world, opening from the paper's
  checkpoint before the range (boot, preamble, page and line checkpoints),
  the range mapped through the main window's changes, the region's pages
  and the latex route. What a kind adds is a `RegionKind`:
  - `files()`, `mark(body, extra, line)` and `main(main, body, extra)`
    compose the job round the range (the candidate's text and the kind's
    extra: a table's working copy and packages, a picture's styles and
    colours); `marker(h)`, `check(data)` and `result(run)` read what the
    run left (a table's `.tftab` record and SyncTeX; a picture's capture
    file);
  - `link`, `again` (another run or not; null for none), `invalidated`,
    `readOn` (go on past the page: a beamer frame's slide count), `placed`
    (errors at their line in a beamer frame), `reset`;
  - for an open: `around` (an open at an offset), `placeIn` (an empty
    place: a new picture), `paperFirst` (typeset the paper's own text
    before any candidate), `unready` and `forkRefusal` (why not open:
    capture macros missing, `defineAtTop`);
  - the text request carries the window's other files (a picture's data
    files) as an overlay of the instance.

  `PictureSession` is a region session with the picture kind
  (`picture/session.ts`), its API unchanged. Done as its own commit:
  the TikZ and picture tests, `e2e:picture`, `e2e:plots`, `e2e:diagrams`
  and `e2e:picture-main` passed before and after.
- **The table kind** (`packages/core/src/table/`): `macros.ts` puts
  `\tfTabBegin` and `\tfTabEnd` round the table on its own lines (no line
  added): the table is typeset in a box, which is copied and shipped past
  the output routine and LaTeX's shipout hooks as a page of its own, its
  top left corner at the page's, then put back, so the paper goes on as
  it would have. A longtable breaks across the paper's own pages: the
  record names its first and last, and the run stops after it. `sync.ts`
  reads the page's SyncTeX from the instance's overlay and moves it so the
  table's corner is the page's (LuaTeX, XeTeX and DVI differ there).
  Packages a candidate needs go on `\begin{document}`'s line. Tested in
  real TeX with pdfLaTeX, LuaLaTeX, XeLaTeX and LaTeX by dvips
  (`core/test/integration/table-session.test.ts`).
- **The window** (`packages/app/src/main/table-window.ts`, a sibling of
  the picture window): sandboxed, context-isolated, its own preload
  (`preload/table-preload.ts`) with a small API: `state`, `ready` (the
  port to its session, once), `apply(text, base, packages)` (sizes
  checked, packages from `TABLE_APPLY_PACKAGES`), `importFile(kind)` (main
  shows the dialog and reads the file, 16 MiB at most), `exportFile(kind,
  text)`, and the sends `pending`, `close`, `view`, `menu` (booleans,
  `checkTableMenuState`) and `renameLabel(key, to)` (`isLabelKey`; main
  hands it to the project window as `table-rename`, which opens the
  project's Rename). Several windows per project, one per table; a second
  Edit Table brings the table's own forward. Main checks every message's
  sender and shape.
- **The link** (`packages/editor/src/table-link.ts`): Edit Table links the
  float round the table when the float holds that one table, else its
  environment; the link is tinted, has a gutter mark (blue; amber while
  the window has changes not applied; a click brings the window forward)
  and is mapped through the main window's edits. Apply is
  `outsideEditSpec` checked against the base, the packages in the same
  Undo when the table is in the main file (`packagePlan`), else as a
  change of their own there (`renderer/table-links.ts`).
- **Edit Table**: Edit → Table → Edit Table (⌥⇧⌘T: ⌥⌘T is View →
  Toolbar), the command palette, and the editor's right click in a table.
- **The page** (`packages/app/src/table/`): `main.ts` (views, selection,
  keys, commands, the Inspector host), `model.ts` (pure: the working
  copy's table, `cellBoxes`, the moves, the paper's changes merged as a
  picture window merges them), `inspector.ts`, `borders-ui.ts`,
  `palette.ts`. The typeset view is the session's page; each cell's box
  comes from SyncTeX through `predictShape` and `matchShape`, and the
  status line says "Cells confirmed by TeX", or "Cells not placed" with
  the reason. A longtable shows the paper's pages, its cells edited in the
  source grid. The fitted zoom stops at 2.5 so a small table's strips stay
  in view.
- **Different from the design**: `compareShape` is `matchShape` (it picks
  the alignment whose shape matches among the candidates of the `\end`
  line); the window's views are three (typeset, source grid, source), and
  it remembers the last of the three.

### Stage 4, as built (2026-12-23)

- **The model** (`packages/tables`): `cellrange.ts` (a selection's
  rectangle: `rangeBetween`, `normalizeRange`, `rowsRange`,
  `columnsRange`, `clampRange`); `range.ts` (`rangeCells`, `expandRange`
  to whole spans, `rangeRefusal`, `cellWriteProblem`, `Steps`: edits made
  one after another, given back as replacements of the first text);
  `block.ts` (copy as source, TSV and HTML, TeXforge's own HTML read back
  exactly, other HTML and text escaped; `pasteBlock`: one cell fills a
  range, a block tiles it, one cell as the target grows the table);
  `fill.ts` (fill down and right, `fillSeries`, `continueSeries`);
  `multisort.ts` (`sortByKeys`: several keys, each a direction and numbers
  or text, stable, header and groups kept); `search.ts` (`findInTable`,
  `replaceInTable`: cell texts only, case, regular expressions with
  groups, whole cells, a range); `clear.ts` (`clearRange`). The range
  forms of insert, delete and move are stage 5's `multi.ts`, which the
  window calls (stage 4's own forms were dropped at the merge; one
  `CellRange`, structure.ts's).
- **The window**: a selection of several ranges (click, ⇧-click, ⌘-click,
  strips, arrows, ⌘-arrows, Home and End, Tab with a new row past the
  last cell); typing in place (a field over the cell, typeset as one
  types; Return, Tab, Esc); the cell bar; Delete and Cut clear; copy and
  paste as TSV and HTML; Import (CSV or TSV, xlsx, Markdown, HTML) at the
  selection and Export (CSV, TSV, Markdown); Fill Down, Fill Right, Fill
  Series; Sort Ascending and Descending, Sort… with three keys; Find and
  Replace; rows and columns dragged by their strips; insert and delete as
  many as are selected (a non-contiguous delete in runs from the bottom
  up); Transpose; each a step of Undo (`isolateHistory`). A cell's text
  is checked before it is written (`cellMath`, then stage 8's
  `cellTextProblem`): one that would break the table is not written, and
  the notice offers **Edit Again** and **Write It Anyway**.
- **Tests**: `test/range.test.ts`, `range-corpus.test.ts` and
  `range-props.test.ts` (paste of a copy changes nothing on every corpus
  table; HTML both ways; clear then paste back), and `e2e:table-window`
  (below).

### Borders, as built (2026-12-23)

- **The model** (`packages/tables/src/borders.ts`, `borders-read.ts`,
  `borders-h.ts`, `borders-v.ts`): `bordersOf(g)` reads every cell edge's
  line (`BorderMap`: `h[k][c]` above row k, `v[r][b]` before boundary b,
  each a `BorderLine` of style single, double, thick, heavy, light or
  dashed, with its colour and width and where it came from);
  `setBorders(g, range, preset, style)` sets the edges Word's preset
  names (`presetEdges`; fourteen: bottom, top, left, right, none, all,
  outside, inside, inside horizontal, inside vertical, thick box, top and
  bottom, top and thick bottom, double bottom); `setEdges` and
  `setEdgeLines` set single edges (the painter, and the inverse of an
  edit). Ranges grow over the merged cells they cut, as in Word.
- **The mapping**, in the table's kind of rules:
  - single: `\hline`, `\cline{a-b}`; `|` in the spec, or in a
    `\multicolumn{1}` for one cell;
  - double: `\hline\hline`, or `\hhline` where it meets vertical rules or
    covers part of a row; `||`;
  - thick (1pt unless a width is given): makecell's `\Xhline{w}` and
    `\Xcline{a-b}{w}`; `!{\vrule width w}` (array);
  - in a booktabs table (or one with no rules when the paper loads
    booktabs): `\toprule` at the top, `\bottomrule` at the bottom,
    `\midrule` inside, `\cmidrule` over some columns; double is the rule
    twice; thick is `\specialrule{w}{0pt}{0pt}` or `\cmidrule[w]`;
    vertical rules are written when asked, with a note that they go
    against booktabs (`againstBooktabs`);
  - a colour is colortbl's `\arrayrulecolor` round the rules (xcolor with
    `table`), `!{\color{c}\vline}` in a spec. makecell draws with a plain
    `\hrule` that `\arrayrulecolor` does not reach: a coloured thick rule
    across a row is `\specialrule{w}{0pt}{0pt}`, and over part of a row it
    is refused;
  - an edge already drawn in the style's kind is left as it is.
  Refused, with the reason: a spec that cannot be counted, vertical edges
  when a row is shown, an `\hhline` the edit would have to change but
  cannot read, a double line beside lines of another colour, a coloured
  thick partial rule, and a tblr table (its rules are its `hlines` and
  `vlines` keys: not written yet). Edges no rule can draw (inside a merged cell, past
  a short row) are left, with a note.
- **The control** (`packages/app/src/table/borders-ui.ts`): Word's split
  button (the last preset again; the list with its icons), each preset
  previewed over the typeset table while pointed at; the line style
  (single, double, thick 1pt, thicker 1.5pt, booktabs' rules), a colour
  (the window's colour list, `palette.ts`); the Border Painter (click an
  edge, ⌥-click to take it away, Esc to stop); the Table menu's Borders
  submenu and the Inspector's Cell and Row buttons; the source grid draws
  the rules as cell borders. Several ranges are one step.
- **Tests**: `test/borders.test.ts` (every preset on every kind of
  table, the inverse through `setEdgeLines`), `borders-corpus.test.ts`,
  `borders-typeset.test.ts` (real TeX: the rules where asked).

### Stages 5 and 8, the window (2026-12-23)

- The Inspector (`inspector.ts`): Cell (source, math said; Merge Cells,
  Merge with the text at the bottom, Split Cell; its own alignment by
  `setCellAlignments`, or the column's; colour; Bold, Small Caps, Italic,
  Turn, Whole Header Row, a diagonal Corner; a Note; borders), Column
  (alignment, paragraph width, colour, numbers), Row (section, colour,
  borders), Table (caption text, Above, Below, No Caption; label, set
  here or Rename Everywhere through the project's Rename; stripes;
  longtable head, foot and continued caption; notes with their texts,
  removal and Renumber; rules; computed rows with Update).
- Edits round the table take an `around.ts` `Place` over the whole
  working copy (`editPlace` in `main.ts`): its replacements are the
  working copy's.
- The Table menu's Format submenu (Bold, Italic, Small Capitals, Turn Text
  Upward, Cell Colour…), Caption and Label…, Add Note…, Stripe Rows,
  Repeat Header on Each Page (a longtable); the toolbar's Bold, Italic,
  Turn and Cell Colour, pressed for the active cell's look; the same in
  the right-click menu.
- On Apply, `missingPackages(preamble, packages)`'s notes are shown (xcolor
  without `table`; a macro column spec that array would break).
- **Tests**: `e2e:table-window` (eleven then: open, select, type, sheet,
  borders, apply, booktabs and a second window, structure, import and
  export, long, close; stage 7 added layout) and `test/table-window.test.ts`.

### Stage 7, the model, as built (2026-12-23)

The model only: pure functions in `packages/tables`, in new files, for the
window and the commands to call. Each edit of a table's text gives a
stage 1 `EditResult`. Each edit around a table (its float, a box,
`landscape`) gives a `LayoutResult`, which holds:
- the buffer's replacements;
- `packages` (names, as stage 1's results carry them);
- `needs`: each `\usepackage` line with why and whether the built-in tree
  has the package;
- `notes` for the window.

No window code.

- **tabularray** (`tblr-spec.ts`, `tblr-grid.ts`, `tblr-edit.ts`):
  - **Reading.** `tblr`, `longtblr` and `talltblr` are read:
    - the inner spec as keys (`colspec`, `hlines`, `vlines`, `cell{}{}`,
      `row{}`, `column{}`, `hline{}`, `vline{}`, `rowsep`, `colsep`,
      `width`, `stretch`…) or as a column spec alone (tabularray's own
      test: the first item's name is a known key);
    - the outer spec;
    - tabularray's column types (`Q[…]`, `X[…]`, `t h f{…}`, `j`,
      `|[…]`, `>[…]{…}`);
    - its table commands in the body (`\hline[…]`, `\cline[…]{…}`,
      `\SetHline`, `\SetRow`, the booktabs library's rules);
    - `\SetCell[r=,c=]{…}` at a cell's start.
  - **Spans on the grid.** Spans, by `\SetCell` or by a
    `cell{i}{j}={r=,c=}{…}` key, are laid out on the grid as multirow's
    model: the covered cells stay in the source, each in its own slot,
    `covered`. So `setCellText` and the window need nothing new.
  - **Selectors** (`readSelector`, `resolveSelector`,
    `renumberSelector`): numbers, ranges, lists, `odd`/`even`, `Z`, `Y`,
    `X`… with `[k]`, and `-`.
  - **Rows and columns.** Stage 1's `insertRow`, `deleteRow`,
    `insertColumn` and `deleteColumn` hand a tblr grid to tblr-edit.ts.
    Its versions:
    - run stage 1's edit on the flat grid;
    - change the span counts a new row or column falls inside;
    - renumber every `cell{}{}`, `row{}`, `column{}`, `hline{}` and
      `vline{}` selector, `rowhead` and `rowfoot`, and the `\cline`,
      `\cmidrule` and `\SetHline` ranges. Rule selectors count
      boundaries, so a deleted row's two rules merge into one.

    Deleting a row or column where a span of several starts is refused.
  - **Its own edits:** `tblrMergeRight`, `tblrMergeDown` (`\SetCell[c=…]`
    and `[r=…]`), `tblrSplitCell` and `tblrSetAlignment` (the letter, a
    `Q`/`X` option, or `p{w}` as `Q[…,wd=w]`).
  - **Keys.** `setTblrKeys` writes keys in the table's manner: the
    separator, ` = `, one key a line, a trailing comma. A colspec-only
    table becomes `colspec={…}, key=…`.
  - **Keys.** `editTblrKeys` takes keys away and adds them at once. A
    spec left with only the `colspec={…}` that a colspec-only table was
    given goes back to the column spec alone, so that adding a key and
    taking it away is exact.
  - **Stage 5's cell edits, in tabularray's manner** (`tblr-style.ts`,
    added when stages 5 and 8 met stage 7). Their functions hand a tblr
    grid here, so the window calls the same functions for any table:
    - `mergeRange` writes `\SetCell[r=m,c=n]{}` in the first cell, with
      the texts joined there and the other cells emptied. tabularray
      leaves its rules out inside a span by itself. `splitMerged` is
      `tblrSplitCell`.
    - `setCellAlignment` writes `\SetCell{r}`, or changes the halign of
      a `\SetCell` already there; `null` takes it away.
      `cellAlignmentOf` reads it, a `cell{i}{j}` key's halign, and the
      colspec's letter or `Q`/`X` option.
    - `setCellColour` writes `bg=` in the cell's `\SetCell` (the
      span's own for a covered slot); `setRowColour` writes
      `\SetRow{bg=…}` before the row's first cell; `setColumnColour`
      writes a `column{j}={bg=…}` key.
    - `setStripes` writes `row{odd[k]}={bg=…}` and `row{even[k]}={bg=…}`
      keys from the body's first row. tabularray counts rows, not rules.
      `stripesOf` and `removeStripes` read and take those keys away.
    - A new `\SetCell` goes where colours.ts writes `\cellcolor`, and
      goes with its blank, so every edit has its exact inverse.
    - A colour given by a model and its values (`[RGB]{…}`) is refused:
      tabularray sets `bg=` through `\color{…}`, so the colour is named
      with `\definecolor` first. A cell styled by a `cell{i}{j}` key is
      refused, and so is a column key naming several columns.
    - In real TeX (structure-typeset.test.ts): the cell aligned right
      ends where its column's widest cell ends (within 0.5 pt); the
      cell, row, column and stripe colours are in the pixels where
      asked (a `\SetRow` over the column's key); the merged cell sits
      between its two rows. The corpus sweep compiles every stage 5 and
      8 edit on the tblr tables too: turned and bold headers,
      `\diagbox`, colours, stripes.
  - **Refusals.** Stage 2's other structural edits (sort, move,
    transpose, publication style) and stage 6's conversions refuse a
    tblr table, with the reason. So do these:
    - the caption of a longtblr or talltblr (its outer spec's
      `caption=` and `label=`);
    - a longtblr's head and foot (its `rowhead` and `rowfoot`);
    - tabularray's notes (talltblr's and longtblr's `note` keys).
  - **Conversion refusals.** A table striped by `\rowcolors` is not
    converted to tblr, since tabularray does not read it. A table inside
    threeparttable converts only to tabular, tabular* or tabularx,
    since threeparttable sets its notes as wide as those.
  - **Changes to shared files,** all additive:
    - `spec.ts`: tabularray's letters in tblr mode;
    - `parse.ts`: `Table.tblr`, `Cell.setCell`, `Cell.commands`, and
      tabularray's lead commands;
    - `grid.ts`: `Grid.tblr`, `GridOptions.flat`;
    - `edit.ts`: the dispatch, and a reason in `structureRefusal`;
    - `report.ts`: tblr tables are now reported as tables;
    - `sync.ts`: `predictShape` gives no shape for tblr, as tabularray
      does not use `\halign`;
    - `convert.ts`: tblr refused by `specRefusal`.
    - When the stages met: a dispatch line at the top of
      `structure.ts`'s `mergeRange`, `splitMerged`, `cellAlignmentOf`
      and `setCellAlignment`, and of `colours.ts`'s colour and stripe
      functions (`tableColours` adds the tblr styles' colours). Accurate
      refusals were added in `caption.ts` (`setCaption`), `longtable.ts`
      and `notes.ts`.
- **Units** (`units.ts`):
  - `parseLength` reads `3cm`, `.3\linewidth`, `2em` and the like into
    points against the paper's metrics. `metricsOf` reads the class
    options; the window passes the measured `\linewidth`.
  - `formatLength` writes points in a unit at its usual step (0.01 cm,
    0.1 mm, 0.01 in, 0.1 pt, 0.1 em, 0.01 `\linewidth`).
  - `recommendUnit` chooses, with why: the unit the table's spec uses,
    else the one the paper's tables use most, else `\linewidth` fractions
    for a table set to the line, else cm.
- **Widths** (`widths.ts`):
  - `columnInfo` says what a column is: simple, paragraph, X, tabulary,
    `w`, `Q`, or other. It gives the alignment, the width and the share.
  - `setColumnWidth(g, col, '3cm' | null, {valign})`:
    - an `l`, `c` or `r` column becomes `p{w}` (or `m`, `b`), with
      `>{\raggedright\arraybackslash}` (`\centering`, `\raggedleft`) so
      its alignment is kept, as stage 2 writes paragraph columns;
    - a paragraph column, or array's `w{…}{…}`, gets the new width;
    - tabulary's L, C, R and J become ragged paragraph columns;
    - `null` takes the width away (a ragged `p` back to `l`, `c` or
      `r`);
    - a column inside `*{n}{…}` has its repeat opened round it;
    - in tblr, `Q[l,wd=w]`, a `wd=` changed, or a `p{…}`'s width.
  - **tabularx's shares.** `setXShares` scales any positive shares so the
    `\hsize` factors sum to the number of X columns (`normaliseShares`:
    hundredths, each at least 0.05). A share of 1 is a plain `X`. In tblr
    the shares are X coefficients.
  - **Measured widths.** `measureColumns(g, alignment)` reads SyncTeX's
    alignment (sync.ts) for each column:
    - the cell box;
    - the content: the box less the `\tabcolsep` (`\arraycolsep` in an
      array) on each side that no `@{…}` replaces, which is a column's
      natural width;
    - a paragraph column's own box, whose width is the column's exactly.

    `measuredWidth` gives the table's width.
  - **A drag.** `dragColumnWidth` writes a drag: an X column's new share
    among the X columns (the others keep their proportions), else a
    paragraph column of that width in the recommended unit.
  - **Which columns take the line's slack.** `chooseXColumns` picks the
    paragraph columns and the columns of running text (a cell of four
    words or thirty characters), leaving out columns of numbers. When
    there are none it picks the widest column that is not numbers. It
    goes by measured width when there is one.
  - **Estimated widths.** `paragraphWidths` gives an X or tabulary column
    that becomes `p{…}` its measured paragraph width. Without one, it
    shares what the width leaves after the other columns and the padding,
    and the notes say so.
- **Converting between environments** (`convert-env.ts`):
  - `convertEnvironment(doc, found, to)` converts between `tabular`,
    `tabular*`, `tabularx`, `tabulary`, `longtable`, `xltabular`, `array`
    and `tblr`. `conversions` lists each target, with the reason when it
    may not.
  - **The body is kept.** The spec is translated:
    - X becomes `p{measured or estimated}`, its ragged `>{…}` kept and
      `\hsize` dropped;
    - L, C, R and J become `>{\raggedright\arraybackslash}X` or
      `p{…}`;
    - text columns become X (or L C R J) going to tabularx (tabulary);
    - `@{\extracolsep{\fill}}` is put in for `tabular*` and taken out
      after;
    - a width argument is kept, or `\linewidth`;
    - a `[t]`/`[b]` is kept only where it means the same (a longtable's
      `[c]` places it horizontally) and dropped with a note otherwise.

    A paragraph column whose ragged declaration has no `\arraybackslash`
    (its `\\` breaks lines in the cell) stays a `p` column in tabulary.
  - **longtable is its own float.**
    - Going in: the table float goes. Its caption and label become the
      first row (`\caption{…}\label{…}\\`), or the last if the caption was
      below. `\centering` goes, and `\arraystretch`, `\tabcolsep` or a
      size in the float go into a `\begingroup` round the longtable.
      Refused: a `table*` (a longtable is one column wide), a
      sidewaystable, a box, math, or a float holding more.
    - Coming out: the caption row leaves for a new `table` float, with
      the paper's placement and indentation. With no caption the table
      goes into `center` (`flushleft` or `flushright` for `[l]`/`[r]`).
      `\endhead` is dropped. A first head, a foot, a last foot or
      `\kill` is refused.
  - **array (in math only):**
    - text cells go into `\text{…}` (amsmath), `$…$` is unwrapped, and
      numbers stay as they are;
    - back, `\text{…}` is unwrapped and the rest goes into `$…$`;
    - paragraph columns are refused; a table not in math is refused (math
      is a math environment round it, or `$`, `\(`, `\[` open in its
      paragraph).
  - **tblr, exactly or refused:**
    - `\multicolumn{n}{c}{…}` becomes `\SetCell[c=n]{c} …` with its
      covered cells. Rules in its spec must be the table's, as tabularray
      draws rules by column.
    - `\multirow{n}{*}{…}` becomes `\SetCell[r=n]{} …`. Its position,
      width and fixup go, with a note.
    - A multirow inside a multicolumn becomes `[r=,c=]`, and its
      placeholders below become empty cells.
    - booktabs rules need `\UseTblrLibrary{booktabs}`, and
      `\cmidrule(lr)` becomes `[lr]`.
    - `\tabularnewline` becomes `\\`.
    - Ragged `p` columns become `Q[l,t,wd=…]`, X becomes `X[…]`, and `w`
      becomes `Q`.
    - Back from tblr:
      - `hlines`, `hline{…}` and `vlines`, `vline{…}` without styles
        become `\hline` and `|`;
      - `cell{}{}` and `\SetCell` spans become `\multicolumn` and
        `\multirow` (a covered cell holding text is refused);
      - X columns give a tabularx (`width=` becomes its width).
    - Refused, with the reason: other keys (`row{…}`, styled rules,
      `rowsep`…), `S` and `D` columns (tabularray's siunitx library, a
      later stage), `\addlinespace`, rule widths, `longtable` ↔
      `longtblr`, `tabular*`, and a cell that breaks its lines with `\\`
      (tabularray needs it braced).
- **Fit to the line** (`fit.ts`):
  - `fitChoices` lists the three ways, in order, each with why and whether
    it applies:
    1. tabularx, recommended: the text columns wrap and the type stays the
       paper's size;
    2. `\resizebox{\linewidth}{!}{…}`, discouraged: it scales text and
       rules, smaller for a wide table and larger for a narrow one, and
       tables side by side differ;
    3. adjustbox's `max width=\linewidth`, which only shrinks.
  - `fitToLine(doc, found, method)`:
    - tabularx writes `tabularx{\linewidth}` with X for `chooseXColumns`'
      columns. A longtable becomes an xltabular. A tblr gets `X[…]`
      columns, which fill `\linewidth` by default.
    - The boxes are written on lines of their own: `%` after the
      `\resizebox`'s brace and after the table, the adjustbox
      environment round it.
    - A longtable is never boxed. A table fitted another way must be
      unfitted first.
  - `fittedBy` says how a table is fitted.
  - `unfit` takes the fit away:
    - a box goes, exactly;
    - X columns become paragraph columns of their measured (or
      estimated) widths;
    - `tabular*` and tabulary become tabular;
    - a tblr's X columns become `Q[…,wd=…]`.
- **Landscape** (`landscape.ts`):
  - `landscapeChoice` follows the paper's packages:
    - rotating loaded: `sidewaystable` for a float;
    - pdflscape or lscape loaded: `landscape`;
    - neither: sidewaystable for a float, and pdflscape's landscape for a
      longtable or a bare table.
  - `makeLandscape`:
    - for sidewaystable, renames the float (`table*` becomes
      `sidewaystable*`);
    - for landscape, puts `\begin{landscape}` and `\end{landscape}` on
      lines of their own round the float or the table.
  - `unLandscape` reverses either, exactly. A landscape holding more than
    the table is refused.
  - `landscapeOf` says how a table is turned.
- **Split and join** (`split.ts`):
  - `splitTable(doc, found, {key, second, captions})` splits a table:
    - the first table keeps the key columns and the rest;
    - the second, a copy of the float, has the key columns and the
      columns chosen (by default, the right half of the non-key
      columns);
    - the columns are taken out by stage 1's `deleteColumn`, so spans,
      rules and the spec stay right.
  - The captions, as chosen:
    - "(continued)" under the same number (`\addtocounter{table}{-1}`),
      the second label getting `-continued`;
    - or a and b (Table 3a, Table 3b), by a `\thetable` redefined inside
      each float.
  - `joinTables` adds the second's other columns to the first by
    `insertColumn`:
    - title rows that span both tables span the joined one;
    - the second float and the a/b numbering go;
    - refused when the tables differ in rows or key, or the second has
      other spans.
- **`\arraystretch` and `\tabcolsep`** (`spacing.ts`):
  - `spacingOf` reads the settings in the table's group (the float, any
    environment or box round it, or a `\begingroup` written for them),
    and for tblr the `stretch` and `colsep` keys.
  - `setSpacing(doc, found, {arraystretch, tabcolsep})` sets a value
    (replacing it where it stands, else on a line before the table inside
    its group) or removes it (null).
  - A table in no group gets `\begingroup`…`\endgroup`, which goes with
    its last setting, so nothing leaks. tblr gets its keys.
- **Packages as data** (`layout-util.ts`):
  - `need`, `library` (`\UseTblrLibrary{…}`), `loads`, `usesLibrary`.
  - `BUILTIN_LACKS` lists tabulary, tabularray, xltabular and pdflscape,
    with the others §5.4 names.
  - `arrayNotes` names the tables whose spec is a macro: array (loaded by
    tabularx, tabulary, xltabular) does not expand it, so those tables
    then fail. Each result carries these notes.
  - `inverseOf` gives a result's exact undo.
- **Tests:**
  - `layout.test.ts` (104 tests):
    - units, with a fast-check property that a width written in each unit
      reads back within its rounding;
    - widths and shares, with a fast-check property that shares sum to
      the number of X columns;
    - the X choice, conversions, fits, landscape, split and join, spacing,
      and tblr reading and editing;
    - a sweep of every stage 7 edit at every corpus table. Each result
      prints back, its inverse gives the paper back byte for byte, cells
      are kept, and the reverse edit gives the paper back where it should:
      tabular ↔ tabular* and ↔ tblr, a float ↔ longtable, boxes,
      landscape, spacing, and widths on simple columns;
    - refusals in known words;
    - a golden per paper (`corpus/tables/<paper>.layout`): each table's
      fit, landscape, spacing, columns, text columns, and the conversions
      and fits open to it.
  - Stage 1's `edit.test.ts` now runs its inserts and deletes on the tblr
    tables too, with exact inverses.
  - `layout-typeset.test.ts`: real TeX (below).
- **The corpus** gained five made-up papers:
  - `wide`: tables wider than the line, a float with `\arraystretch` and
    `\tabcolsep`, a grouped table, a bare one;
  - `tabularx`: shares, ragged X, X beside `p`, xltabular;
  - `tabulary`;
  - `tblr-layout`: rules by key, spans by `\SetCell` and by key, X and Q
    columns with a width key, the booktabs library, spacing keys;
  - `landscape`: a sidewaystable, a longtable in landscape, a float to
    turn.

  The corpus now has 25 papers and 109 tables.
- **The real-TeX check** (`layout-typeset.test.ts`) ran with TeXforge's
  pdfTeX in an EngineHost with TeX Live 2025, adding each result's needs
  to the preamble as the editor does:
  - **Conversions:** each paper with every table converted to each
    target where it may be, at once. That is 136 compiles holding 534
    conversions:

    | Target | Tables |
    | --- | --- |
    | tabular* | 99 |
    | longtable | 90 |
    | tabulary | 89 |
    | tabularx | 87 |
    | xltabular | 84 |
    | tblr | 68 |
    | tabular | 17 |

    All compile without errors, and every cell's words are on the page.
    The exception is a table whose spec is a macro, which fails once
    array is loaded, as `arrayNotes` says.
  - **Widths:** in 86 tables a column dragged to 100 pt (written in cm)
    has a SyncTeX paragraph box within 0.5 pt of it.
  - **Fit to the line:** each table was measured in an `\sbox` as
    typeset:
    - tabularx (24 tables) and `\resizebox` (29) are `\linewidth` within
      0.5 pt;
    - adjustbox (29) is never wider, and exactly `\linewidth` when the
      table was wider.
  - **Landscape:** pdflscape's pages carry `/Rotate 90`, and a
    sidewaystable's text is turned on its page (mupdf).
  - **tblr:** rows and columns inserted and cells merged in every tblr
    table compile, and the new text is on the page, except where a span
    covers it.

  The check found these, now refused or handled:
  - tabulary's first pass will not take an author's `>{\bfseries}` on an
    L column;
  - colortbl's commands and `\verb` cannot stand in a tblr;
  - xltabular has no `\kill`;
  - a longtable inside adjustbox, minipage or threeparttable fails;
  - a table wider than the page loses its words past the edge in the
    original too, so the check compares only words the original shows.
- **Limits:**
  - longtable ↔ longtblr, talltblr, tabularray's siunitx library and its
    styles (`row{…}`, `bg=`) are refused, not translated;
  - `\multirow`'s position, width and fixup go in tblr;
  - a longtable leaving for a float gets the paper's placement, not the
    one it had before it became a longtable;
  - a tblr key-only table keeps its `colspec={…}` form after its other
    keys are removed;
  - the line's width comes from the class options (10pt, 11pt, 12pt,
    twocolumn) unless the window passes the measured one;
  - `\resizebox` and adjustbox are never offered round a longtable;
  - join needs the same rows and key column, and refuses spans in the
    second table other than title rows.
- **What the window and the commands need to call:**
  - **On opening:** `tablesIn`, `gridOf` (tblr tables are grids like any
    other), `columnInfo` for each column, `fittedBy`, `landscapeOf`,
    `spacingOf`; and `measureColumns(grid, alignment)` with
    `alignmentsAt` and `matchShape` for the widths a drag starts from.
  - **A column edge dragged:** `dragColumnWidth(g, col, pt, {measures,
    unit: recommendUnit(doc, …).unit, metrics})`. For a typed width,
    `setColumnWidth`; for X shares, `setXShares`.
  - **Table menu:**
    - Fit to Line: `fitChoices`, shown in order with `why`, `\resizebox`
      marked discouraged; then `fitToLine` and `unfit`.
    - Landscape: `landscapeChoice`, `makeLandscape`, `unLandscape`.
    - Split Table…: `splitTable` with the key and second columns and the
      caption style; and `joinTables`.
    - Convert To ▸: `conversions` (disabled items carry `why`), then
      `convertEnvironment`.
  - **Inspector table fields:** `setSpacing({arraystretch, tabcolsep})`,
    with null to remove.
  - **tblr cells:** `tblrMergeRight`, `tblrMergeDown`, `tblrSplitCell`
    and `tblrSetAlignment` in place of stage 2's for a grid with `tblr`.
    Stage 1's insert and delete dispatch by themselves.
  - **Applying a result:**
    - its replacements, as one Undo;
    - the `needs` lines added to the preamble in the same Undo
      (`\UseTblrLibrary` after tabularray; for `builtin: false`, ask the
      tree as `assist:installed` does);
    - its `notes` shown;
    - `inverseOf(doc, replacements)` when the window keeps its own undo.

### Stage 7, the window (2026-12-23)

- **What stage 7 reads.** `paperView()` in `main.ts` puts the paper's
  preamble and `\begin{document}` before the working copy, so `metricsOf`,
  `loads` and `recommendUnit` see the class options and the packages; the
  table (and the second, after a split) is found again in that text by its
  offsets. `editLayout(what, make)` runs a `LayoutResult` edit there and
  takes `shift` off its replacements; an edit reaching into the preamble
  is refused. The result goes through the same `made()` as every edit: one
  step of the window's Undo, the notes said.
- **Widths.** `Measured` keeps SyncTeX's `alignment`; `columnMeasures()`
  runs `measureColumns` on the typeset grid (with `\tabcolsep` as set
  round the table). Each column's right edge has a handle in its strip
  (`[data-edge]`, `table-edge-k`); a drag draws a line with the width it
  will write (`formatLength` in `recommendUnit`'s unit) and on release
  calls `dragColumnWidth`. No measures (a stale or unconfirmed overlay):
  the drag is refused with a note pointing at the Inspector. The Column
  tab's **Width** (`setColumnWidth`, empty for null; the width as typeset
  as its placeholder) and, for an X column of several, **Share**
  (`setXShares`).
- **Layout.** The Table menu's Fit to Line…, Unfit, Landscape (checked),
  Split Table…, Join Tables and Convert To ▸ (one item per
  `TABLE_ENV_TARGETS`, enabled from `conversions`); the toolbar's
  **Layout ▾** popup (`table-layout`) shows `fitChoices` with `why`
  (tabularx recommended, `\resizebox` discouraged, refusals said),
  `landscapeChoice`'s why, Split and Join, and every conversion with the
  reason one is off. The menu state gained `fitted`, `landscape`, `two`
  and `convert-<slug>` (`tabular*` is `tabular-star`), worked out once per
  working copy (`layoutFlags`). Split Table… asks each column's place
  (both, first, second) and the captions' style. `placeOf` now accepts two
  outer tables (the first is edited, `second` kept for Join) and refuses
  three.
- **Spacing.** The Table tab's **Row spacing** and **Padding**
  (`spacingOf`; `setSpacing` with null to remove; tblr's keys shown for a
  tblr table).
- **tblr.** Column alignment goes to `tblrSetAlignment` for a grid with
  `tblr`; merge, split, cell alignment and colours dispatch in stage 5.
  The overlay says why a tblr table is not placed (no `\halign`): it is
  edited in the source grid.
- **Packages.** Stage 7's `needs` are data: a need whose package (or
  `tblr-<library>`) is in `SESSION_PACKAGES` joins the window's packages
  (typeset with them, added on Apply in the same Undo); another is said.
  `amsmath`, `lscape` and `tblr-booktabs` were added to core's
  `TABLE_PACKAGES`, `TABLE_APPLY_PACKAGES` and `SESSION_PACKAGES`;
  `tblr-booktabs` is written `\UseTblrLibrary{booktabs}` (core
  `withPackages`, the editor's `packageLine`, `extras.addTablePackage`),
  always after the packages so it follows tabularray. After Apply the
  renderer asks `assist.installed` for the packages and says which the
  TeX tree lacks.
- **Tests**: `e2e:table-window`'s twelfth, **layout** (a column edge
  dragged: `p{…cm}` with array, typeset wider; Fit to Line by tabularx
  from the popup; `\arraystretch`; Landscape; Split and Join), and the
  menu, `placeOf`, `withPackages` and `packagePlan` unit tests.

### Risks

1. **How much of real papers is editable.** Authors who build rows with
   macros or read them from files will see shown rows. The corpus is made
   up; `tf table report` on the owner's papers is the real count.
2. **SyncTeX as the measure.** Settled for pdfTeX on the corpus. LuaTeX,
   XeTeX and the dvips route are to be checked in stage 3. A package that
   rebuilds the alignment (tabularray, nicematrix) has a different box tree.
   Its tables are not confirmed until read on their own terms.
3. **Transformations.** `\resizebox`, `\rotatebox` and landscape are
   invisible to SyncTeX's coordinates. The table's own page (§5.2) avoids
   them for the window; the in-paper view would need the transform.
4. **longtable** goes to the page row by row and across pages. Its overlay
   is per page, and its shape is not yet compared.
5. **The writer's taste.** Padding, where a new rule goes, the form of a
   header style, `S` options. These defaults want the owner's eye, as the
   picture editor's did.
6. **Scope.** "More than a word processor" has no end. The table of §4 is
   the fence for each stage.
7. **xlsx.** It is a zip of XML from anywhere. The reader needs:
   - limits on entries, sizes and expansion ratio;
   - no DTDs or entities;
   - no external links;
   - values only;
   - a security read before release.

   Using a library instead would bring a large dependency with a history
   of advisories.
8. **Shared modules.** The region session changes files the picture editor
   lives in. Done while other agents work there, it would cost both; hence
   the timing in §5.3.
9. **Packages the built-in tree lacks** (siunitx, colortbl, makecell,
   threeparttable, tabularray, csvsimple, tabulary). Features writing them
   must check the tree, or a user without TeX Live gets a table that does
   not compile.

## 9. Testing in later stages

Each stage adds to the corpus what its edits meet, and its edits come with
their oracles (§7.2) at every position of every editable table, plus a
compile with the shape confirmed. Stage 2 adds an e2e for the in-editor
commands, and stage 3 `e2e:table` (hidden windows, as `e2e:picture`). The
owner's papers are never read by agents; the counts come from the owner
running the report.

### 9.1 Untrusted input: the readers' limits (stage 9)

The readers of `packages/tables/src/io/` read files from anywhere and the
clipboard. For the security review, what holds for every one of them:
- **No paths from inside.** Nothing they read is used as a path. ZIP entry
  names are only keys into memory; nothing is ever written to disk. An
  xlsx relationship target is resolved only to an entry of the same
  archive: a URI scheme, `//`, a backslash, `..` above the root, or
  `TargetMode="External"` is refused. A data file's path comes from the
  paper (the author's own text), is returned as a string, and is read by
  the caller under TeXforge's confinement rules, never by the readers.
- **Nothing evaluated.** Formulas give their saved value; macros
  (`vbaProject.bin`), external links, drawings and comments are never read.
  HTML's scripts and styles are skipped as raw text, and nothing is
  fetched. csvsimple's row templates are filled by substitution, not by
  running TeX: only `\ifcsvoddrow` and `\ifcsvstrcmp` are decided, by
  comparing strings.
- **Errors are values.** Each reader returns `{ ok: false, why }` and
  never throws (a last guard catches anything unforeseen and returns it as
  a value). Past a limit, a read stops with the reason; it never returns a
  partial table.
- **Linear time.** Every scanner is hand-written. No regular expression
  here can backtrack over more than one token. Inputs built to be slow are
  tested. Each read also has a deadline (5 s by default), checked at coarse
  points.
- **No DTDs or entities.** The XML scanner refuses `<!DOCTYPE`,
  `<!ENTITY` and every other `<!` declaration except comments and CDATA.
  It decodes only the five predefined entities and numeric references; any
  other entity is an error. Attributes are kept in a `Map`, so a file
  cannot name `__proto__`.

| Limit | Default |
| --- | --- |
| Input (CSV, Markdown, HTML, data files) | 16 MiB |
| Input (xlsx) | 32 MiB |
| Rows / columns / cells | 100,000 / 1,000 / 1,000,000 |
| Characters in a cell | 32,767 (Excel's own) |
| Time for one read | 5 s |
| ZIP entries | 2,000 |
| One entry, uncompressed | 32 MiB |
| All entries read, uncompressed | 64 MiB |
| Expansion ratio, entries over 64 KiB | 250 : 1 |
| XML nesting / attributes per element | 256 / 256 |
| Styles, fonts, number formats (xlsx) | 65,536 each; a format code over 1,024 characters is shown as General |
| Merged ranges, checked for overlap | 4 × the cell limit in all |
| DEFLATE blocks | 64 + a quarter of the declared size |
| HTML tags / open elements / nested tables | 1,000,000 / 512 / 64 |
| HTML `colspan` and `rowspan` | clamped to 1,000 |
| csvsimple's lines joined while braces are open | 4 × the cell limit + 1 KiB |
| De-TeX nesting / an optional argument's length | 64 groups / 4 KiB |

Every limit is an option of its reader. More on the ZIP:
- **Refused when the archive is opened:**
  - encrypted entries (flag bits 0 and 6);
  - several disks;
  - a central directory that is not where the end record says;
  - duplicate names (ignoring case, as OPC does);
  - a local header that disagrees with the central directory;
  - data running past the archive or into the central directory;
  - overlapping entries (the overlapping zip bomb);
  - ZIP64 values beyond 2^53 or beyond the limits (ZIP64 within them is
    read).
- **When an entry is read:**
  - methods other than stored and deflate are refused;
  - size and ratio are checked before inflating;
  - the entry inflates into a buffer of exactly its declared size (more or
    less is an error);
  - its CRC-32 is checked.
- **Speed:** a 20 MiB zip bomb is refused in under a millisecond.
- **Formula injection:** exported CSV guards against it only when asked
  (`formulaGuard`), since the guard changes the data.

## 10. Decisions for the owner

Each with a recommendation:

1. **In the editor first, then the window**, both kept (§5.1).
   *Recommended.*
2. **The window's main view** is the typeset table with the grid over it,
   cells edited in place. The source grid is a linked second view.
   *Recommended.*
3. **Apply.** The window's edits wait for an explicit Apply, which is one
   Undo, as in the picture editor. In-editor commands take effect at once,
   one Undo each. *Recommended.*
4. **Packages added** to the main file's preamble in the same Undo
   (booktabs, multirow, xcolor `[table]`, siunitx, tabularx, …), and named
   instead when the preamble is not reachable. *Recommended.*
5. **New tables** in booktabs style by default, with **the caption above**
   the table. Today's Insert puts it below; above is the usual convention
   for tables (below, for figures). *Recommended: above.*
6. **Computed rows** are plain numbers, recognised again when the table is
   opened. Nothing is stored in the TeX or beside it. *Recommended.*
7. **xlsx** through a reader of TeXforge's own, with limits, rather than a
   library. *Recommended.*
8. **Re-aligning** only where the author aligned; Line Up Columns on
   request. *Recommended.*
9. **One aligner:** Tidy Table's aligner moves into `packages/tables`, and
   Tidy Table uses it. *Recommended.*
10. **tabularray** is read and edited in stage 7; until then its tables are
    shown as blocks. *Recommended.*
11. **The region-session refactor** of `core/src/picture` at the start of
    stage 3, when no other agent is changing it. *Recommended.*
12. **Names:** Edit Table (the window), a Table submenu (the commands),
    Insert → Table… (the gallery). *Recommended.*

Still open:

13. **The stage 1 report on real papers.** Agents do not read the owner's
    documents. The owner may run `tf table report <file>` (with `--main`
    when the tables are in a file the paper inputs, `--rows` for each row)
    on papers of their own and pass on the counts.
