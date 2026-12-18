# 09 — The editor and hard wrap

The editor is CodeMirror 6. Most of this document is the specification of
hard wrap, because that is the feature the project exists for and the one
with the most ways to go subtly wrong.

## 1. Why hard wrap, and what it must guarantee

Soft-wrapped LaTeX has one line per paragraph. Version control shows a
changed comma as a changed paragraph, merges conflict on every concurrent
edit, and `git blame` is useless. The remedy is real line breaks in the file,
maintained by the editor.

Three guarantees:

1. **It never changes the document.** The typeset output is the same before
   and after any wrap operation. Mechanically: the TeX token stream is the
   same (§5).
2. **It is deterministic and idempotent.** Formatting a file twice gives the
   file formatted once. Two people with the same project settings get the
   same breaks.
3. **It makes small diffs.** An edit re-breaks as little as it can.

## 2. Settings

Per project, in `.texforge.toml` (`01-product.md` §4), so they are shared
through the repository:

```toml
[wrap]
mode   = "fill"        # fill | sentence | off
column = 80            # fill: the limit. sentence: lines longer than this may be broken (see §4.3)
indent = 2             # spaces per nesting level; 0 = keep the existing indentation (§4.1)
overflow = "break"     # sentence mode: break | keep, for a sentence longer than `column`
protect = ["mytable"]  # extra environments never touched
abbreviations = ["approx."]  # extra abbreviations whose full stop never ends a sentence
```

The values above are the defaults, except that `protect` and `abbreviations`
are empty. `mode = "off"` means the wrapper changes nothing at all, not even
indentation.

An `.editorconfig` is honoured for `indent_size`, `indent_style`,
`tab_width` and `max_line_length` (as `column`) when the project file does
not say. With `indent_style = tab` one level of indentation is one tab, and
display widths count a tab to the next multiple of `tab_width` (8 by
default). Precedence, highest first: the editor's or command line's own
settings, `.texforge.toml`, the `.editorconfig` files above the file (nearest
first, up to one with `root = true`), the defaults.

## 3. Structure the wrapper sees

The wrapper works on text with a light scanner, not a TeX parser. It
classifies each line, and groups lines into **blocks** that are re-broken as a
unit.

### 3.0 Files the wrapper leaves alone

Some files cannot be read with LaTeX's default category codes, and the
wrapper's guarantee rests on them. The scanner refuses the whole file, and no
operation changes it, when it has:

- carriage returns (the command line converts CRLF line ends first and
  restores them after; a lone CR is refused) or other control characters;
- ConTeXt (`\starttext`, `\setuppapersize`, …) or plain TeX (`\bye` without
  `\documentclass` or `\begin{document}`);
- a category-code change that matters: `\catcode` of `\ { } $ % ^ |`, space or
  tab, or to 0, 5, 9, 10, 14 or 15; `\dospecials`, `\@makeother`, `\obeycrs`;
  a `\catcode` it cannot read (only `@` as a letter is modelled);
- a short-verbatim declaration it cannot read, or one declaring a brace, `#`,
  `\`, `%` or a blank (`}` happens when the declaration sits in a
  definition).

The editor shows that hard wrap is off for the file, and why.

### 3.1 Protected regions

Never changed in any way:

- **Verbatim-like environments**: `verbatim`, `Verbatim`, `BVerbatim`,
  `LVerbatim`, `lstlisting`, `minted`, `comment`, `filecontents`, `alltt`,
  `spverbatim`, `tcblisting`, `luacode`, `macrocode`, `markdown`, `asy`,
  `mplibcode`, `pycode`, `lilypond`, `gnuplot` and similar (the list is in
  `packages/wrap/src/tables.ts`), their starred forms, and any named in
  `protect`. Also those the file declares: `\lstnewenvironment`,
  `\DefineVerbatimEnvironment` and its relatives, `\newminted`,
  `\newtcblisting`, the `comment` package's declarations, and a
  `\newenvironment` whose body uses `\verbatim` or similar. An environment
  whose name contains `verbatim`, `listing`, `code` or `example` is taken as
  verbatim-like unless the file declares it otherwise (`\newtheorem`,
  `\newenvironment`, `\NewDocumentEnvironment`, …): mistaking a normal
  environment for a verbatim one only costs formatting, the reverse could
  change the document. The contents of a verbatim-like environment run to the
  first literal `\end{name}`, wherever it is, as TeX reads them.
- **Layout-sensitive environments**, where line structure is the author's:
  display mathematics (`equation`, `align`, `alignat`, `flalign`, `gather`,
  `multline`, `eqnarray`, `displaymath`, `dmath`, `IEEEeqnarray`, `empheq`,
  `\[…\]`, `$$…$$`, and starred forms), `tabular`, `array`, `tabularx`,
  `tabulary`, `longtable`, `tabu`, `tblr`, `NiceTabular`, `tabbing`,
  `tikzpicture`, `pgfpicture`, `tikzcd`, `axis` and its relatives,
  `picture`, `pspicture`, `xy`, `algorithmic`, `algorithm`, `forest`,
  `prooftree`, `dirtree`. One that begins and ends on the same line is simply
  an unbreakable piece of that line.
- The preamble: from `\documentclass` to the line holding `\begin{document}`.
  A file with `\documentclass` and no `\begin{document}` is all preamble.
- Everything after `\end{document}`.
- A region between the comment lines `% texforge: off` and `% texforge: on`,
  both included.
- A group in which `\obeylines` or `\obeyspaces` is in force (from the command
  to the end of the group), and `\ExplSyntaxOn` … `\ExplSyntaxOff`.
- A line containing `^^` (TeX's character notation).

Indentation of a protected region's *contents* is not changed either; only
its first and last lines take part in indentation, when the region's own
command begins them. The exception is the `\end` line of a verbatim-like
environment: blanks before it are part of the verbatim text (checked with
pdfLaTeX: indenting `\end{verbatim}` changes the output, indenting
`\begin{verbatim}` does not), so it is never re-indented.

### 3.2 Line kinds outside protected regions

| Kind | Is | Effect |
| --- | --- | --- |
| blank | only whitespace | ends a block; never created or removed |
| structural | begins, after indentation, with a *statement* command (`\begin{`, `\end{`, a sectioning command, `\caption`, `\input`, `\include`, `\bibliography`, `\maketitle`, `\usepackage`, `\newcommand` and other definitions, `\title`, `\author`, `\frametitle`, …), or with `\[`, `\]` or `$$`, or consists only of an *alone* command and its arguments (`\label`, `\par`, `\noindent`, `\vspace`, `\centering`, `\index`, `\includegraphics`, `\pause`, `\only<…>{…}`, `\hline`, …) | ends the block before it; stands alone: never broken or joined, only re-indented |
| item | begins with `\item` or `\bibitem` | begins an item block (below) |
| comment | begins, after indentation, with `%` | prose comment lines form a comment block (below); other comment lines stand alone |
| text | anything else | part of a text block |

The lists are in `packages/wrap/src/tables.ts`. A structural line that opens
a brace it does not close (`\newcommand{\x}{%`) freezes the lines up to the
one that closes it: they are left exactly as they are.

`\item` begins a new block and is itself the first line of it: the item's
text is filled, and continuation lines are indented one level deeper than
the `\item`. Everything after an `\item` up to the next `\item` or the end of
the list (paragraphs, nested environments) is one level deeper too. Only an
`\item` that begins a line counts; one inside a line (`\only<2>{\item …}`)
stays where it is and does not indent what follows.

Inside a block, no line is broken before a structural command, `\[`, `\]`,
`$$` or a comment, and an existing line break before one is kept: the line
would otherwise change kind on the next pass. For the same reason, in a line
that begins with an alone command (`\label{x} Text…`), the blanks from the
command to just after its arguments are left as they are.

A **comment block** is a run of comment lines with the same prefix (the run
of `%` and the blanks after it) at the same nesting level whose text begins
with a letter or a digit. It is filled with its prefix kept, as text is. A
line that looks like a tag (`TODO: …`, `Note: …`, a word and a colon) begins
a new block; a line of commented-out code or a rule (`%\begin{figure}`,
`%-----`), and any `% texforge:` line, stands alone. No break is made that
would begin a comment line with something other than prose.

A line that **ends with a comment** (an unescaped `%` anywhere on it) is
*hard at its end*: the next line is never joined onto it, since that would
pull text into the comment, and the comment is never moved. A bare `%` at the
end of a line is the common case and means the author is suppressing a space.

A line that **ends with `\\`** (optionally followed by `*` or `[…]`) is hard
at its end. So is a line that ends with a backslash (TeX reads `\^^M`), a
control space `\ ` or a control tab; their trailing blanks are kept too.

A **kept break** (setting `keepMarkedBreaks`, the editor's
`editor.wrap.keepBreaks`; off in `tf fmt`): a line of a block, text or
comment, that ends with a tab is hard at its end, and the tab and the blanks
before it are kept. It is the mark of a line break the user made and wants
kept (§4.2). A tab at the end of a line changes nothing in the output: TeX
drops trailing blanks from the lines it reads, and a tab it kept would be a
space before the end of the line (pdfTeX, LuaTeX and XeTeX typeset the same
lists with and without it). No other invisible character does as well:
U+200B and U+2060 stop pdfLaTeX (*not set up for use with LaTeX*), U+FEFF
forbids a line break at the space after it there, and XeTeX warns of a
missing character for each of them.

### 3.3 Where a line may be broken

Only at a run of spaces or tabs that already exists, between two
non-whitespace characters, and not:

- when the whitespace is preceded by an unescaped backslash (`\ ` is a
  control space);
- after a `\\` in the middle of a line (with its `*` or `[…]`);
- between a command and a `{` or `[` that follows it after blanks;
- before a structural command, `\[`, `\]`, `$$` or a comment (§3.2);
- inside inline verbatim and its delimiters: `\verb`, `\lstinline`,
  `\mintinline`, `\mint`, `\url`, `\path`, `\nolinkurl`, `\href`'s first
  argument, and short-verbatim characters (`\MakeShortVerb`,
  `\DefineShortVerb`, `\lstMakeShortInline`, and the `|` of the `ltxdoc`,
  `ltxguide`, `source2edoc` and `l3doc` classes from `\begin{document}` on);
- after a `\verb` whose delimiter is a blank (`\verb mp `), whose closing
  blank would become a trailing space;
- inside the argument of `\label`, `\ref` and its family (any command ending
  in `ref` but `\href` and `\hyperref`), `\cite` and its family (any command
  containing `cite`), `\input`, `\include`, `\includeonly`,
  `\includegraphics`, `\bibliography`, `\addbibresource`;
- inside inline mathematics, unless that formula alone is wider than the
  column (counting each run of blanks in it as one cell); text inside
  `\text{…}`, `\mbox{…}` and the like within the formula counts as part of
  it;
- after a `%` on the same line.

The scanner tracks brace depth, the brackets of optional arguments, `$` and
`\(…\)` state, and inline verbatim within a block. If a block's braces,
brackets or mathematics do not balance, or an inline verbatim is not closed
on its line (the user is in the middle of typing), the block is left alone
until they do.

A break replaces the run of whitespace with a newline and the indentation,
and removes blanks left at the end of the line (except where §3.2 keeps
them). A join replaces a newline and the blanks around it with one space. A
run of several blanks inside a line is kept as it is if the next word fits
after it; if it does not, but would after one space, the run becomes one
space; otherwise the line is broken there. Nothing else is ever inserted or
deleted.

## 4. The two modes

### 4.1 Indentation

A line's indent is `indent ×` its nesting depth, where depth counts enclosing
environments other than `document`. `\end{x}` aligns with its `\begin{x}`.
Continuation lines of an `\item` are one level deeper than the `\item`.
Sectioning commands do not indent. The contents of protected regions are not
re-indented (§3.1), and environments inside them do not count.

In sentence mode a sentence's continuation lines are one level deeper than
the line it starts on: in a text block the sentence starts at the block's
level and continues one deeper; in an item block the `\item` line is at the
item's level, later sentences start one deeper and continue two deeper. A
line that begins with a structural command inside a block, or follows a
line ending in `\\`, starts at the sentence level. Comment blocks never get
continuation indentation: all their lines have the same prefix.

With `indent = 0`, existing indentation is preserved and continuation lines
take the indent of their block's first line; lines outside blocks are not
re-indented.

### 4.2 Fill

Each text block is broken greedily: put on each line as many words as fit in
`column` display columns, counting the indent. A word longer than the room
left on an empty line goes on a line of its own and overflows. Width is
measured in display cells (tabs expanded to the next multiple of
`tab_width`, East Asian wide and fullwidth characters as two, combining marks
and zero-width characters as zero; the table is generated from Unicode 15
data by `packages/wrap/bin/gen-width-table.py`).

**As you type**, only what the edit disturbed is re-broken:

1. Start at the line before the first edited line (a shortened word may now
   fit there).
2. Re-break forward greedily.
3. Stop at the first line whose break falls where an existing break already
   is, below the edit. The rest of the block is untouched, *even if it was
   not greedily filled before*. (The line ending at that break loses its
   trailing blanks like any re-broken line; the next line is not touched.)

Step 3 is what keeps diffs small and leaves hand-made line breaks alone
until an edit actually reaches them.

Further rules while typing:

- **The cursor rule.** Blanks the user has just typed at the end of a line
  are kept, and that line is not joined to the next (the user is about to
  type the next word). A run of blanks holding the cursor is never squeezed.
- Typing a line break re-breaks nothing; the editor indents the new line
  (`indentationFor`). With kept breaks on, a line break typed after text in a
  line of a paragraph or an `\item` (not in a comment) ends that line with a
  tab, so that the break is kept (§3.2); Return on the empty line that
  follows takes the tab away again (the paragraph ended there). The editor
  draws the tab as ↵; text typed just after it goes before it, and a
  deletion of the line break after it takes it too. *Edit → Keep Line
  Break* marks or unmarks the break at the end of the cursor's line.
- A paste is wrapped as a whole: every line it covers is re-broken, from the
  line before it to the first coinciding break after it.
- Only blocks are re-broken. A structural line the edit touched is
  re-indented by the commands below, not while typing.

**On command** (*Re-wrap paragraph*, `Alt-Q`; *Re-wrap selection*; *Re-wrap
file*) the whole block, selection or file is filled from its first line. A
selection covers the lines it touches; inside a block, only those lines are
re-broken.

### 4.3 Sentence

One sentence per line. A sentence ends at `.`, `?` or `!`, optionally
followed by closing punctuation (`)`, `]`, `'`, `''`, `"`, `}`, `’`, `”`,
`»`), followed by whitespace, followed by something that can begin a
sentence: an upper-case or title-case letter, a digit, a backslash and a
letter (but not `\label`, `\index`, `\footnote`, `\nocite`, `\protect`,
`\hfill`, `\par`, `\noindent`, `\item`, `\bibitem`, `\begin`, `\end`), `\(`,
an opening quote or bracket (`` ` ``, `"`, `(`, `[`, `{`, `“`, `‘`, `«`,
`„`), `$`.

Not a sentence end:

- a full stop after a known abbreviation (`e.g.`, `i.e.`, `cf.`, `vs.`,
  `Dr.`, `Prof.`, `Mr.`, `Mrs.`, `Ms.`, `St.`, `Fig.`, `Figs.`, `Eq.`, `Eqs.`,
  `Sec.`, `Ch.`, `No.`, `Vol.`, `pp.`, `p.`, `ed.`, `eds.`, `et al.`, and
  `viz.`, `resp.`, `approx.`, `Ref.`, `Refs.`, `Thm.`, `Lem.`, `Prop.`,
  `Cor.`, `Def.`, `Sect.`, `Chap.`, `Tab.`, `Eqn.`, `Eqns.`, `Jr.`, `Sr.`,
  `fig.`, `figs.`, `eq.`, `eqs.`, `sec.`, `ch.`, `vol.`, `cp.`, `ibid.`,
  `op.`, `cit.`, `ca.`, `esp.`; case-sensitive; the list is extensible per
  project). `et al.` is never a sentence end, since what follows it is
  usually a name, a year or a citation; `etc.` is an ordinary word, so it
  ends a sentence only before something that begins one;
- a full stop after a single upper-case letter (an initial);
- a full stop followed by `\ ` or `~` (the author has said so);
- anything inside mathematics, inside the argument of a command whose
  argument is not broken (§3.3), inside the brackets of an optional
  argument, or inside a braced group, except the argument of a command that
  holds running text (`\footnote`, `\footnotetext`, `\marginpar`, `\thanks`,
  `\todo`, `\caption`, `\parbox`, `\fbox`, `\colorbox`, …), where sentences
  are split as outside.

The author's own marks win in the other direction too: `\@.` is a sentence
end even after a single capital, as it is for TeX's spacing.

A sentence longer than `column`: with `overflow = "break"`, it is filled
across lines, and its continuation lines are indented one level so that the
sentence's extent stays visible; with `"keep"` it stays on one line.

**As you type**, a break is made only at the cursor: when the character just
typed is the first of a new sentence, the whitespace before it becomes a
newline. With `overflow = "break"`, a line that the typing has made longer
than `column` is broken by width, and only that line: it is never joined to
the next and sentence ends in it are not split. Existing text is never
re-split behind the user's back, and a line break the user deletes stays
deleted; deleting and pasting re-break nothing. *Re-wrap* commands apply the
rule to a whole paragraph, selection or file.

## 5. The oracle

**Token equivalence.** `tokens(before) = tokens(after)`, where `tokens` is a
small model of TeX's reader with LaTeX's default category codes: states N, M
and S; trailing spaces (not tabs, as in TeX Live) removed from each line; end
of line as a space, or as `\par` in state N, or nothing in state S; `%` to
the end of the line; control words absorbing following spaces; `\` at the end
of a line read as the control symbol `\^^M`, which is not `\ `; `^^`
notation; `@` a letter between `\makeatletter` and `\makeatother`. Inline
verbatim and short-verbatim characters, and the active end of line and space
of `\obeylines` and `\obeyspaces` (scoped to their group) are modelled.
Protected regions (§3.1: verbatim-like and layout environments, display
mathematics, the preamble, the text after `\end{document}`, `% texforge:
off` regions) are compared as bytes. Mathematics left open ends at a blank
line (TeX's recovery inserts the `$`), for good, but not under `\obeylines`,
where a line end is an active character. Category-code changes are not
modelled: the scanner refuses such files (§3.0). The oracle is
`packages/wrap/src/oracle.ts`, written independently of the scanner: the two
share only the tables of names, so a mistake in one shows up as a
disagreement with the other. It is the property every wrap function is
tested against, on generated text and on the corpus.

**End to end** (slower, in CI): for each corpus document, re-wrap in both
modes and typeset; every page's content stream must be identical to the
original's. (Not part of `packages/wrap`; see the handover.)

**Idempotence.** `fmt(fmt(x)) = fmt(x)`.

**Locality.** For a random edit in a filled block, the lines changed by the
incremental re-fill are a subset of those a full re-fill would change, and
no line above the one before the edit changes. Where the edit leaves
everything the wrapper sees outside the edited line alone (the same lines of
the same kinds and levels, the block balanced before and after, the same
blanks breakable) the two re-fills are identical.

## 6. In the editor

- The wrap is a CodeMirror **transaction filter**: it sees the user's change
  and appends its own changes to the same transaction. So one undo step
  undoes the keystroke together with the re-breaking it caused, the cursor is
  mapped through both, and the core receives one change set. It runs after
  every other filter (it has the highest precedence, and CodeMirror runs
  filters from the last to the first), so it sees the user's change as the
  other filters left it: an environment renamed in pairs (§7) is re-wrapped at
  both ends.
- It runs only for user input events, never for programmatic changes, undo
  or redo. In CodeMirror's terms: `input.type`, `input.complete` and `input`
  (Enter) are typing; `input.paste`, `input.drop` and `move.drop` are pastes;
  `delete.*` other than `delete.dedent` are deletions. Composition
  (`input.type.compose`), `input.indent`, `delete.dedent`, transactions that
  do not enter the history, and transactions without a user event are left
  alone.
- It gives up silently when a block is unbalanced (§3.3), and for files the
  scanner refuses (§3.0); the editor's header then says that wrap is paused,
  and why.
- A paste is wrapped as a whole block if the mode is `fill`.
- Enter re-breaks nothing (§4.2): the new line gets `indentationFor`, and
  blanks after the cursor go. After `\begin{x}` and its arguments at the end
  of a line it also inserts `\end{x}` below, unless the environment is closed
  already.
- Commands: re-wrap the paragraph (`Alt-Q`; with a selection, the lines it
  touches), the selection (`Mod-Alt-Q`), the file (`Shift-Alt-Q`). On a Mac,
  CodeMirror reads Option with a letter as the character it types (Option-Q
  types œ) and never looks up `Alt-q`, so the editor takes Option-Q and
  Shift-Option-Q itself, by the letter's key code, and types nothing; the
  menu item would otherwise re-wrap after the page had typed œ.
- A dashed ruler at `column` in fill mode.
- CodeMirror's history makes the selection of a redo by mapping the
  selection before the event through its changes, and maps a range by moving
  its start forward and its end back. When the user typed over a selection
  and the wrap turned the blank before it into a line break, the replaced
  region begins before the selection, and the redo's range comes out
  inverted (its start after its end); the next edit of it throws. Undo and
  redo skip transaction filters, so the pane repairs such a range after the
  transaction, outside the history (`repairSelection`).
- The settings are the project's `[wrap]` table (the app reads
  `.texforge.toml` and hands the table over: `settingsFromWrapTable`); the
  editor's header can override the mode for the session.

**Speed.** A keystroke must not cost a scan of the whole file (28 ms at 1 MB).
`WrapIndex` (`packages/wrap/src/window.ts`) keeps, for the current text,
snapshots of the scanner's state at closed blank lines (no region open there),
what the lexer found that bears on the whole file (reasons to refuse it, the
class, `\begin{document}`, `\bye`, verbatim regions, the lexer's changes of
state) and the offsets of environment declarations and control characters.
After an edit only the window from the last snapshot before the edit to the
first closed blank line after it is scanned again; the rest is reused,
shifted. The two places where the whole scan reaches back further (a class or
`\begin{document}` after lines that had neither) are detected, and the whole
scan is used. A property test checks the index against the whole scan after
random edits; the editor's filter costs about 0.1 ms per keystroke at 100 KB
and 0.7 ms at 1 MB (handover/editor.md).

`wrap` is a pure package: `(text, edit, settings) → changes`. The editor
extension is a thin adapter, and the command line uses the same functions.
Its interface (`packages/wrap/src/index.ts`):

- `rewrapAfterEdit(text, edit, settings) → Change[]`: `text` is the document
  after the user's edit, `edit` gives the inserted ranges, the kind (`type`,
  `delete`, `paste`) and the cursor; the changes are in `text`'s offsets.
- `formatParagraph(text, pos)`, `formatRange(text, from, to)`,
  `formatChanges(text)`, `formatText(text)`: the commands.
- `indentationFor(text, pos)`: the indentation for a new line.
- `scan(text, settings)`: whether the file is accepted, and why not.
- `tokenDifference(before, after)`: the oracle, for tests and safety checks.

Offsets are UTF-16 code units, as in CodeMirror. Reading `.texforge.toml` and
`.editorconfig` from disk is in `@texforge/wrap/node`, the only module that
uses Node.

```
tf fmt [--check] [--mode fill|sentence|off] [--column N] [--indent N] files…
```

`--check` exits non-zero if a file would change, for a pre-commit hook or CI.
Until `tf` exists, `node packages/wrap/bin/tf-fmt.ts` is the same command. It
checks every result with the oracle before writing it, keeps CRLF line ends
and a byte-order mark, reports files the scanner refuses and leaves them
alone, and reads standard input for the file name `-`. Exit status: 0 done,
1 with `--check` if some file would change, 2 on an error.

## 7. Everything else

**Light and dark.** The editor draws in the window's appearance (2026-12-18):
`editor/src/appearance.ts` `followAppearance()` puts `EditorView.darkTheme` in
a compartment of every state, from the page's appearance when the state is
made (the root's `data-theme`, `light` or `dark`, else the system's
`prefers-color-scheme`, as the stylesheet reads it), and a view plugin
reconfigures it when either changes (a `MutationObserver` on the root, the
media query) and when a state made earlier is shown (`setState` makes the
plugin again; it checks in a microtask, before the next paint). The dark state
brings the TeX colours for dark (`texHighlightStyleDark`, `latex.ts`;
`HighlightStyle` with `themeType`), CodeMirror's own dark cursor, and the
app's dark selection and search matches (a `baseTheme` with `&dark` rules,
since CodeMirror's are darker than the pane or cyan and magenta). The
Snippets page's editor has it too, with dark colours for snippet files
(`snippets/file-editor.ts`). Minted colours are separate (`light-dark()`,
docs/17 §4). Unit: `appearance.test.ts`; e2e `beta` (item 4, Appearance: a
keyword's colour follows View → Appearance).

**Language support.** A stream tokeniser (CodeMirror's `StreamLanguage`) for
now; a Lezer grammar can replace it. It reads commands, environments,
mathematics, comments and verbatim, and drives highlighting and bracket
matching; environment matching and folding (environments, sections, comment
blocks) read the text. The scanner of `@texforge/wrap` decides what is
protected, for wrapping; the tokeniser uses the scanner's tables (verbatim
environments, the name pattern, inline verbatim commands) and its harvest of
environments a file declares, so that the two agree on what is verbatim (a
test checks this). A blank line (or one of spaces) ends `$`, `$$`, `\(` and
`\[` mathematics, as TeX ends them (it allows no `\par` there), so a stray
dollar colours one paragraph at most. A live empty field directly between two
`$` (what `mk` leaves), or a `$|$` the pairing has just typed with the cursor
still between, makes them an empty inline formula rather than `$$`: their
positions reach the tokeniser through a facet (`dollarFields`, provided by
`insert.ts` from the fields and by `pairs.ts` `typedDollars`), read from
CodeMirror's parse context or from `texStateAt`. A `$$` typed on purpose (the
second `$` steps over the closing one), pasted, or left by the cursor is `$$`.
When such a field or pair ends with nothing typed, the document still holds
`$$`; the colours stay as they were until the next edit on that line or above
it, which reads it as display mathematics to the end of the paragraph.

**Completion** (`src/assist/completion.ts`; handover/editor-assist.md). The list
opens by itself only where it helps, and Return on any other line is a new line:

- after `\ref{` and its relatives (`\eqref`, `\pageref`, `\autoref`, `\cref`,
  `\Cref`, `\nameref`, …), the labels of every file of the project, scanned
  from the sources (open buffers as they are, other files from disk), so a
  label typed a moment ago is offered; beside each, what it labels (`§ Title`,
  `Figure: caption`, the environment) and, from the session's `Structure`, its
  number and page. `\eqref` puts equations first;
- after `\cite{` and every natbib and biblatex citation command, also after a
  comma: the keys of the `.bib` files the document names with `\bibliography`
  or `\addbibresource` (by full path, `~/`, beside the main file or at the
  project's root; outside the project too, under the same rules as other
  files outside it, docs/11 §3). Each row shows the key, the authors, the
  year and the title, and typing matches any of them (accents folded). Main
  parses in a worker thread, keeps the result by modification time and size,
  and watches the files; the window searches a packed index in slices of
  about a million characters with a yield between them, so a 10 MB file never
  holds a keystroke (numbers in the handover). Without a bibliography read,
  the session's citation keys;
- after `\begin{`: LaTeX's environments, those of the packages loaded that are
  known (`PACKAGE_ENVIRONMENTS`), the ones the document defines and uses.
  Accepting one writes the `\end{…}` with an indented line between and the
  cursor on it, one undo step, the same as Return there (§6). After `\end{`,
  the open environments, innermost first;
- file names of the project for `\input`, `\include`, `\includegraphics` and
  the bibliography commands;
- command names only when asked for (Ctrl-Space): typing `\item` and Return
  makes a new line. Escape closes the list. CodeMirror ignores Return for
  the first moments of a list (`interactionDelay`), so a list appearing just
  as Return is pressed takes nothing.

**Spelling** (`src/assist/spelling.ts`, `spell-words.ts`). The platform's
checker (the system's on a Mac, asked through `webFrame.isWordMisspelled`;
Hunspell elsewhere), on running text only: not command names, not the
arguments of `\ref`, `\cite`, `\label`, `\input`, `\includegraphics`,
`\usepackage`, `\begin`, `\end` and their kind, not mathematics, verbatim,
code environments, URLs, file and dotted names, words joined to digits,
acronyms or CamelCase; comments are prose but the commands in them are not.
Accents written in TeX make one word (`G{\"o}del`). The editor draws its own
marks (a wavy underline), because Chromium checks existing text only when
idle and loses its marks when CodeMirror redraws a line: the text in view is
checked in slices of about 3 ms, all of it, not only what is typed. The word
being typed is not marked until the cursor leaves it; only that word loses
its mark while typing, so a refill of hard wrap moves no mark and nothing
flickers. Until the checker refuses a nonsense word (just after it is turned
on, or while a dictionary downloads) nothing is checked. The context menu on
a marked word: up to six suggestions, Learn Spelling, Ignore Spelling, Cut,
Copy, Paste. Edit → Spelling → Check Spelling While Typing (`editor.spellcheck`)
is remembered; on by default on a Mac, off elsewhere, where it downloads
Chromium's dictionaries (docs/11 §3).

**Images.** Dropping PNG, JPEG or PDF files on the source inserts, for each, a
`figure` (`\centering`, `\includegraphics[width=\linewidth]`, `\caption{}`,
`\label{fig:name}`) on lines of its own where it was dropped, with the cursor
in the caption; inside a figure only the `\includegraphics`. A drop that would
split a word, a command, a brace group or a comment goes to the end of its
line. The path is relative to the main file's folder for a file in the
project, the full path otherwise; nothing is asked. Pasting an image (and no
text) saves it as a PNG in the first `\graphicspath` folder, or in `figures`
beside the main file (made on first use), as `pasted-YYYY-MM-DD-HHMMSS.png`
(never overwriting), and inserts the same figure; a notice names the file,
says that Undo leaves it, and offers Reveal in Finder. Main writes, inside
the project only. Each insertion is one undo step, outside the wrap filter.

**Ctrl-L and typewriter mode** (`src/assist/typewriter.ts`). On a Mac, Ctrl-L
puts the cursor's line in the middle of the pane (Emacs's C-l): the registry
key of View → Centre Cursor Line (`edit.recenter`), taken on purpose from the
reserved keys (`taken.ts`), so CodeMirror's own Ctrl-L (select line) is
released while the command has it, and it can be rebound on the Keyboard
Shortcuts page; no default key elsewhere. View → Typewriter Mode
(`editor.typewriter`, remembered) keeps the cursor's line in the middle while
typing and moving with the keys: the centring rides in the keystroke's own
transaction (a transaction extender), so hard wrap's refill and CodeMirror's
own scrolling never fight it. Scrolling with the mouse or trackpad is left
alone until the next key.

**Tidy Table** (`src/assist/tidy-table.ts`; Edit → Tidy Table, Cmd-Option-A).
With the cursor in a `tabular`, `tabular*`, `tabularx`, `longtable`, `array`,
an `align`-family environment, `alignat`, a matrix or `cases`, it lines up the
`&` and the `\\` of the rows, one undo step. It reads TeX: `\&`, comments,
braces, nested environments and `\verb` hold no column; `\multicolumn{n}`
spans n columns; `\hline` and booktabs lines, `\\[2pt]` and continuation
lines stay as they are. It changes blank space only (checked before anything
is changed), and refuses (a notice says why) when a row's cells are on more
than one line, two rows share a line, or a row would come out more than a
quarter wider than the wrap column or the longest row as it was, whichever is
wider (and at least 8 columns more than that row). The rows it writes are left
as they are by the formatter in both modes (checked too). Hard wrap and
tables today: inside these environments (protected regions, §3.1) neither
formatting a whole file nor typing in a row moves anything, in either mode;
the formatter does re-indent an indented `\begin{tabular}` and `\end{tabular}`
between paragraphs, but not the rows.

**Pairs.** `{`, `[`, `$` close themselves; in text a backtick closes with a
straight quote (TeX's quotes: `` `…' ``, ` ``…'' `), while in mathematics (as
snippets' `context math` reads it) it is a lone backtick, so that the shipped
Greek letters, AUCTeX's keys (`` `a `` for `\alpha`), can follow it
(`pairs.ts` `quoteSpec`); `\begin{x}` gets its `\end{x}`
from Enter (§6); renaming one of a matched pair renames the other, in the same
transaction.

**Diagnostics.** From the session, as CodeMirror lint markers: the line is
found in the version the diagnostic names and mapped through the changes made
since.

**Input the page carries out** (`src/input-guard.ts`). No input changes text
outside the lines it touches and the paragraph hard wrap may refill (a test
holds every kind of input to this: typed, composed, pasted, dropped,
completed, inserted by a command). Typing, dictation and input methods are
carried out by the browser in the page, and CodeMirror reads the change back.
CodeMirror 6.44 misreads a multi-line insertion made there inside a
highlighted token in a file whose top is not drawn: it deletes the line break
after the gap that stands for the undrawn lines, which joins two lines, or two
paragraphs, off screen. So a multi-line insertion the page announces
(`beforeinput`) is made by the editor instead, as one exact change, and a
change read back from the page that reaches beyond the lines of the selection
and of what the page announced is a misreading: the announced text is
inserted instead (a composition that commits several lines), or nothing, and
the page is redrawn from the document.

**Multiple files.** One editor state per open file. Unsaved buffers are what
the engine sees. The shell owns opening, saving and dirtiness; tabs, split
panes, autosave and reloading files changed on disk are the shell's, and not
yet done.

**Keys.** The default CodeMirror keymap, with Emacs and Vim as options
through the existing extensions. On a Mac, Home and End scroll to the top
and the bottom of the file and leave the cursor where it is, as in TextEdit;
with Shift they extend the selection to the start or the end. Elsewhere they
keep CodeMirror's meaning (the start and the end of the line).

**Styles.** CodeMirror styles itself with style sheets made at run time. In a
document it adds a `<style>` element, which the app's CSP (`style-src 'self'`)
refuses; in a shadow root it adopts constructed style sheets, which the CSP
allows. The editor's view therefore lives in a shadow root.

**Large files.** CodeMirror handles megabyte files. Offsets sent to the core
are bytes of the file as on disk (its encoding, its line ends, a BOM counted);
the adapter keeps a table of the byte offset of every line start, so a change
costs the length of the lines it touches.
