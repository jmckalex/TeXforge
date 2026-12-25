# 09 — The editor and hard wrap

The editor is CodeMirror 6. Most of this document is the specification of
hard wrap, because that is the feature the project exists for and the one
with the most ways to go subtly wrong.

## 1. Why hard wrap, and what it must guarantee

Soft-wrapped LaTeX has one line per paragraph. Version control shows a
changed comma as a changed paragraph, merges conflict on every concurrent
edit, and `git blame` is useless. The remedy is real line breaks in the file,
maintained by the editor.

Wrapping is one choice (2026-12-19, for 0.7.2): hard wrap, this document's
subject, which puts line breaks into the file (`fill` or `sentence`), or soft
wrap (`soft`; §7, "Long lines on screen"), which puts none in and shows a long
line on several rows, bounded by the fill column. In every mode a line longer
than the pane is drawn on several rows, so that nothing scrolls sideways (a
line hard wrap cannot break, a file it leaves alone, a pane narrower than the
column). *Edit → Unwrap Paragraphs* (§4.2) joins a paragraph's lines, for a
file brought from hard wrap to soft.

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
brace-indent = true    # one more level per brace open at a line's start (§4.1)
item-indent = "hanging" # hanging | nested: where an \item line goes (§4.1)
overflow = "break"     # sentence mode: break | keep, for a sentence longer than `column`
protect = ["mytable"]  # extra environments never touched
abbreviations = ["approx."]  # extra abbreviations whose full stop never ends a sentence
```

The values above are the defaults, except that `protect` and `abbreviations`
are empty. `mode = "soft"` means the wrapper changes nothing at all, not even
indentation, and the editor wraps long lines on screen only. `"off"`, its name
before 0.7.2, is read as `"soft"` without a warning (here and in the user's
`editor.wrap.mode`), and no file is rewritten for it. In the app the user's `editor.wrap` settings stand in for a key
the project does not set (`editor.wrap.braceIndent`, `editor.wrap.itemIndent`
for the two indentation keys), key by key (11-app-shell.md §4).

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
| structural | begins, after indentation, with a *statement* command (`\begin{`, `\end{`, a sectioning command, a caption that is not a caption block (below), `\input`, `\include`, `\bibliography`, `\maketitle`, `\usepackage`, `\newcommand` and other definitions, `\title`, `\author`, `\frametitle`, …), or with `\[`, `\]` or `$$`, or consists only of an *alone* command and its arguments (`\label`, `\par`, `\noindent`, `\vspace`, `\centering`, `\index`, `\includegraphics`, `\pause`, `\only<…>{…}`, `\hline`, …) | ends the block before it; stands alone: never broken or joined, only re-indented |
| caption | begins with `\caption`, `\caption*`, `\captionof`, `\captionbox`, `\subcaption`, `\subcaptionbox` or a `\bi…caption` form, whose arguments close on it or on the lines after it | a text block of its own, to the line its arguments end on (below) |
| item | begins with `\item` or `\bibitem` | begins an item block (below) |
| comment | begins, after indentation, with `%` | prose comment lines form a comment block (below); other comment lines stand alone |
| text | anything else | part of a text block |

The lists are in `packages/wrap/src/tables.ts`. A structural line that opens
a brace it does not close (`\newcommand{\x}{%`) freezes the lines up to the
one that closes it: they are left exactly as they are.

A **caption block** is filled as AUCTeX fills a caption (its
`LaTeX-paragraph-commands`: `caption`, and the caption, subcaption and
bicaption styles' `captionof`, `captionbox`, `subcaption`, `subcaptionbox`
and the `bi…` forms). It runs from the line the command begins to the line
holding the end of its arguments (a `*`, then `[…]` and `{…}` groups with
only blanks between them on the command's line; a group may run over lines,
and a bracket group ends at the first `]` outside braces, as LaTeX reads an
optional argument). It is never joined with the lines before or after it:
the line before it ends its block, and an existing break before what follows
(`\label`, `\end{figure}`) is kept. Inside it the rules of a text block apply,
brace indentation (§4.1) and sentence splitting (§4.3) included. No line is
broken between the command and its arguments, nor after them, so text after
the closing brace (`} \label{fig:a}`) stays on that line and the block keeps
its first and last lines. A caption line stays structural (and freezes the
lines after it, as above) when its arguments never close, when a line before
they close is one a text block could not hold (blank, protected, frozen, a
comment, an item, structural), or when the lines' braces do not balance; a
caption inside a protected region (§3.1) is protected. AUCTeX fills a caption
whose brace is not closed yet and indents the lines after a comment line
inside one; TeXforge leaves both alone (a caption being typed is filled once
its brace is closed). Golden file `18-captions.txt` has the cases compared.

`\item` begins a new block and is itself the first line of it: the item's
text is filled, and continuation lines are indented one level deeper than
the `\item`. Everything after an `\item` up to the next `\item` or the end of
the list (paragraphs, nested environments) is one level deeper too (where the
`\item` line itself goes is `item-indent`, §4.1). Only an
`\item` that begins a line counts; one inside a line (`\only<2>{\item …}`)
stays where it is and does not indent what follows.

Inside a block, no line is broken before a structural command (a caption
command included), `\[`, `\]`, `$$` or a comment, and an existing line break
before one is kept: the line would otherwise change kind on the next pass. For the same reason, in a line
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
- inside inline verbatim and its delimiters: `\verb`, `\spverb`, fancyvrb's
  `\Verb` (with its star and options, and fvextra's `\Verb{…}`; the owner's
  decision, 2026-12-19), `\lstinline`, `\mintinline`, `\mint`, `\url`,
  `\path`, `\nolinkurl`, `\href`'s first argument, and short-verbatim
  characters (`\MakeShortVerb`,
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
Continuation lines of an `\item` are one level deeper than the `\item`
(where the `\item` line goes: **Items**, below). Sectioning commands do not
indent. The contents of protected regions are not
re-indented (§3.1), and environments inside them do not count.

**Items** (`item-indent`). `"hanging"`, the default (the owner's decision,
2026-12-19), is AUCTeX's layout (`LaTeX-item-indent` −2): the `\item` line is
at the list's own level and everything else in the list, the item's text and
anything nested in it, one level inside:

```
\begin{itemize}
\item An item whose text runs on to
  a second line.
  \begin{enumerate}
  \item A nested item.
  \end{enumerate}
\end{itemize}
```

`"nested"`, the layout before: an `\item` line is one level inside its list,
its continuation lines and the rest of the item one deeper. Only the levels
the scanner gives a line change; nothing else depends on the setting. Return,
Tab (§6) and the Insert menu's list templates follow the setting (the shipped
`item` and `enum` snippets are written for the default).
Compared with AUCTeX 14.0.7 on nested lists, a `description` list, an item
with a footnote, an `enumerate` inside an `itemize`, text before the first
`\item` and `\bibitem` (golden `17-hanging-items.txt`), the hanging fill is
AUCTeX's, line for line.

**Braces** (`brace-indent`, on by default). A line of a text or item block
that begins inside braces opened earlier in the same block is one level
deeper for each brace still open, less the closing braces the line begins
with: the second line of a `\footnote{…}` gets one more level, a line inside
an `\emph{…}` inside it two, and the text after the `}` is back at the
block's own level. This is AUCTeX's `TeX-brace-indent-level` (2, the same as
`LaTeX-indent-level`). The braces counted are those of the block model: `{`
and `}` (category 1 and 2) outside comments and inline verbatim, not `\{` or
`\}`, not `[` `]`; braces in inline mathematics count. The count starts at
the block's first line, so a group opened in an earlier paragraph, or on a
structural line, counts nothing; a block whose braces do not balance is left
alone (§3.3), and so is not brace-indented either. Structural,
comment and frozen lines (§3.2) and protected regions keep their own
indentation. Brace levels come on top of the item and sentence levels, in
both modes, when typing (§6) and for a new line (`indentationFor`: a blank
line gets the braces the lines above it leave open).

A line beginning with several closing braces, `}}`, goes back by all of
them, since its text is outside each; AUCTeX goes back by one only
(`LaTeX-indent-calculate` takes one `TeX-brace-indent-level` off whatever
follows). With `indent = 0` there is no brace indentation, since there is no
step to add. Display mathematics is protected, so its contents are not
indented by braces or by `\left`/`\right` as AUCTeX's are; inline
mathematics wider than the column gets brace levels only, not AUCTeX's
`LaTeX-left-right-indent-level`.

Brace indentation is written only where the wrapper already writes a line
break and an indentation: at a gap between two words of a block. No gap lies
inside an argument whose spaces matter (inline verbatim is one word, §3.3;
obeyed spaces and lines are protected), so the new spaces always land where
TeX skips them, and the oracle (§5) holds unchanged.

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
- **Tab re-indents**, as AUCTeX's `indent-for-tab-command` does
  (`editor.tabReindents`, on by default; `reindentLines` in
  `packages/editor/src/wrap.ts`): the cursor's line, or every line a
  selection touches (not a last line the selection only reaches the start
  of), gets `indentationFor`, the indentation a rewrap would give it with its
  line breaks kept (levels, items, braces, sentence continuation). A cursor in
  the indentation moves to the first non-blank; elsewhere it stays with the
  text; a blank line gets the indentation of where it is. Lines the wrapper
  leaves alone (protected and verbatim regions, frozen lines, a paragraph
  whose braces do not balance, §3.3) keep theirs;
  where every line is such a line, or soft wrap is chosen (`mode = "soft"`
  changes nothing, as for Re-wrap) or the file is refused (§3.0), Tab indents
  by a unit, as it did before. Not a typed edit (user event `indent`): the
  filter does not rewrap after it, and it is one undo step. Shift-Tab indents
  less. Fields, snippets and Vim's normal and visual modes keep Tab (Vim's
  insert mode and the Emacs keymap get the re-indent). *Edit → Re-indent
  Lines* runs the same command, without the fallback. With the setting off,
  Tab is CodeMirror's `indentWithTab`. Compared with AUCTeX 14.0.7's Tab on
  made-up cases (a mis-indented `\item`, an environment's body, a footnote's
  continuation, an `\end` line, a blank line in a list, a selection, an
  item's continuation, a nested list, a description item, a caption's
  continuation): the same indentation and the same cursor. Where they
  differ: on a line inside verbatim AUCTeX does nothing, where TeXforge
  indents by a unit; on a comment line AUCTeX moves the cursor past `% `,
  TeXforge to the `%`.
- Return in an insertion's field (`insert.ts` `enterInsertField`) does what
  Tab does: the next field, or past the last one to the final position, the
  fields ending (a `.bib` template's empty key is made then). An open
  completion list takes Return first. Shift-Return (`newlineInInsertField`:
  `newlineSpec` replacing only the selection) is a new line inside the field.
  The fields' keymap is `Prec.highest`, ahead of `insertNewlineTeX` and
  `bibNewline`; Emacs and Vim's insert mode pass Return on to it, Vim's normal
  mode keeps its own. A final position is no field: Return there is ordinary.
- Commands: re-wrap the paragraph (`Alt-Q`; with a selection, the lines it
  touches), the selection (`Mod-Alt-Q`), the file (`Shift-Alt-Q`). On a Mac,
  CodeMirror reads Option with a letter as the character it types (Option-Q
  types œ) and never looks up `Alt-q`, so the editor takes Option-Q and
  Shift-Option-Q itself, by the letter's key code, and types nothing; the
  menu item would otherwise re-wrap after the page had typed œ.
- A dashed ruler at `column` in every mode (hard wrap's column, soft wrap's
  bound), drawn only while the column is inside the text's width: past it,
  lines break at the pane's edge and the ruler would only widen the scroller.
  Not drawn where soft wrap runs to the window's width (below).
- **One width of the fill column** (`column-width.ts`), for the ruler, soft
  wrap's bound and the two functions below. Monospaced font (`0`, `i`, `m`,
  `W` and the space equally wide): `column` × the character. Proportional: a
  column has no width of its own, so `column` × the average character of a
  fixed sample of ordinary English in the editor's font, and 8 % more, in em
  (never taken from what is on screen; measured again when the font changes
  or has loaded). The 8 % was checked on 215 hard-wrapped lines of a made-up
  article in Atkinson Hyperlegible Next at 14 px: column 536.9 px, the widest
  line 532.4 px, none wider. Before, the ruler stood at `column` ×
  `defaultCharacterWidth` and soft wrap broke at `column` `ch`, the width of
  `0`: in that font 726 px of rows with the ruler in the middle of them.
  `--tf-column-width` (on the scroller, unset for a monospaced font, so that
  `ch` stays) carries it to soft wrap's bound.
- **Wrap to Window Width** (`editor.wrapToWindow`, `view.wrap-to-window`,
  ⌥Z): the facet `wrapToWindow` takes soft wrap's bound and its ruler away, so
  that rows break at the pane's edge; hard wrap is untouched and keeps its
  ruler (switched on over such a file, the status bar says why nothing
  moves). The key is the registry's `Alt-z`, matched by the key code in the
  window's listener, which takes it (nothing typed, and the menu item does
  not act as well); while a syllable is composed it is left to the input
  method. A held key switches once: a command with a check mark acts once for
  each press, and its repeats are taken and do nothing (runner.ts). The place
  is kept across the switch (below).
- **Fit Editor to Fill Column** (`view.fit-editor`, a window command, once):
  the divider (`ui.split`) is set so that gutters, column, line paddings and
  scroll bar fill the editor; where the PDF would get less than 15 % of the
  panes, the window is made wider first (`window.changeWidth`, within the
  screen; not in full screen). It switches Scale Text off, and Wrap to Window
  Width where the file shown has soft wrap.
- **Scale Text to Editor Width** (`editor.scaleText`, `view.scale-text`): the
  view plugin `textFit` sets `font-size` on the scroller (text and gutters)
  to the largest size, in tenths of a px from 8 to 32, at which gutters and
  column fit (`fittingSize`, from widths in em, so that the size cannot swing
  with the gutters it changes); at most one change a frame, the place kept
  (below). `editor.fontSize` is not changed. Larger and Smaller switch it off
  and go on from the size shown (the window tells main:
  `window.shownTextSize`). Read-only tabs have no column: they are shown at the
  size the file beside them had. Wrap to Window Width and Scale Text switch
  each other off.
- **The place, where one of these breaks the rows anew** (`placeOnScreen`,
  `putBack`): the cursor's row stays at its height in the pane if it was in
  view, else the first row in view stays first, at its height (below 0 where it
  begins above the edge). It is put back with a scroll target of CodeMirror's
  (`EditorView.scrollIntoView`, `y: 'start'`, the height as `yMargin`), which
  is applied in the pass that lays the new rows out. Do not write `scrollTop`
  for this: CodeMirror corrects it for the heights that have changed above the
  view, and the change counts twice. Scale Text sets the size in the
  measuring's write phase, where nothing may be dispatched, and puts the place
  back in a microtask, before a frame is painted. At a resize the rows have
  broken before it can look, so it uses the place as last seen at rest (on
  scroll, after a change of the selection, the text or the view's height) or as
  last put back; where a put-back left the view it does not look again, or the
  place would creep. While somebody else's scroll target is on its way (a search hit, a
  click in Problems, the way back from the PDF) it puts no place back, and
  where the rows break anew meanwhile it asks for that target again, or the
  view would end somewhere else. Its `ResizeObserver` catches a width that
  CodeMirror lets pass just after a redraw, as when the divider is dragged
  fast.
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
tf fmt [--check] [--mode fill|sentence|soft] [--column N] [--indent N]
       [--no-brace-indent] [--item-indent hanging|nested] [--unwrap] files…
```

`--mode soft` (or `off`, its earlier name) changes nothing. `--unwrap` joins
each paragraph's lines into one, whatever the mode: the wrap package's
`unwrap`, a fill with no column limit (`unwrapSettings`, `NO_COLUMN`), so it
keeps every break a fill keeps (after a comment, `\\`, a control space or a
blank-delimited `\verb`, kept-break tabs when `keepMarkedBreaks` is on, blank
lines, structural and `\item` lines, protected regions) and indents as a fill
does. Its result is checked with the oracle and refused whole if it differs
(golden file `20-unwrap.txt`; properties in `properties.test.ts`: never
refused on generated text, equivalent, idempotent where a wide fill is, no
more lines than a wide fill gives, a selection touches only its lines).

**Unwrap Paragraphs** (*Edit*, registry `edit.unwrap-paragraphs`, no key;
`editor/src/wrap.ts` `unwrapParagraphs`): `unwrap` over the paragraph at each
cursor or the lines of each selection, in one transaction (user event
`rewrap.unwrap`, so the filter leaves it, one undo step), whatever the mode.
The whole file: Select All first, or the offer made on switching to soft
wrap (`unwrapDocument`); no command of its own. What it did, or why nothing
(the file refused; the oracle's difference; nothing to join), goes to the
pane through the `unwrapReport` facet, which shows it in a notice; with hard
wrap in force the notice says that typing will break the lines again and
offers *Switch to Soft Wrap* (the user's setting) or *Soft Wrap for This
Session* (when the project or the session sets the mode).

`--check` exits non-zero if a file would change, for a pre-commit hook or CI.
Until `tf` exists, `node packages/wrap/bin/tf-fmt.ts` is the same command. It
checks every result with the oracle before writing it, keeps CRLF line ends
and a byte-order mark, reports files the scanner refuses and leaves them
alone, and reads standard input for the file name `-`. Exit status: 0 done,
1 with `--check` if some file would change, 2 on an error.

## 7. Everything else

**Package documentation** (2026-12-22; docs/11 §5g). `package-docs.ts`
`packageAt(text, pos)` finds the package name at a position: back from it, at
most six backslashes and 1 500 characters, to a command that names packages or
a class (`\usepackage`, `\RequirePackage`, `\documentclass`, `\LoadClass`, the
`WithOptions` forms: the names are the first brace group after the options;
`\PassOptionsToPackage`/`Class`: the second), then the name in the list under
the position, or the only one; a trailing `[date]` is allowed, anything else
after the group is not. Spaces around a name are skipped; an entry with a
comment, a brace or a command in it is not a name (`keysOf`, as for keys).
`EditorPane.packageAtCursor()` gives it to the command. A right click on
such a name, or on a label or citation key, is the editor's context menu
(`context-menu.ts` `contextTargetAt`, `editorContextMenu`; with
`EditorHost.contextMenu` set, the host asks main for one native menu: docs/11
§5d) and the browser's menu does not show.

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
(`snippets/file-editor.ts`). Minted colours are chosen by CSS `light-dark()`
(`code.ts`, docs/17 §4). Unit: `appearance.test.ts`; e2e `beta` (item 4,
Appearance: a keyword's colour follows View → Appearance).

**Colour themes** (2026-12-22). A VS Code colour theme is a set of values for
custom properties on the window's root (`app/src/shared/color-theme.ts`; main
puts them in every window as a style sheet, and sets `data-theme` to the
theme's kind). So every colour of the editor reads a property, with the colour
it has without a theme as the fall-back: `--syn-<role>`, with `-style` and
`-weight`, for the syntax (`syn()`, `theme-colors.ts`; minted listings too,
by their Pygments token class) and `--ed-<part>` for the rest. What
CodeMirror and its packages colour themselves is repeated in `themeColors`
(`theme-colors.ts`) with their defaults as fall-backs; those rules have the
packages' own selectors, so `followAppearance()`, which includes them, comes
first in a state's extensions. CodeMirror's lint squiggles and gutter marks
are pictures with their colours inside: while a theme is in use
(`@container style(--ed-themed: 1)`) they are drawn with a wavy underline and
plain shapes instead. The typeset pages keep Paper and Night. A new colour in
a window or in the editor takes a property and a value for it in the
conversion: `app/test/color-theme.test.ts` fails without them.
The conversion does not follow a theme that would hide text: a selection, and
the selected word's other places, are made more see-through until the editor's
text reads 4.5 : 1 on them, but never so far that they cannot be seen (1.2 : 1
against the background), and a chosen completion that would hardly show takes
the accent button's colours. A text colour counts only together with the
background the theme states it for; `editor.foreground` and `errorForeground`
count on their own, and a hover's and the chosen completion's texts are picked
as VS Code picks them, apart from the backgrounds: the first in its order that
reads 3 : 1 on what is drawn. The editor's, the side bar's and the button's
text keep the theme's colour from 3 : 1 up and are made readable below it, and
`descriptionForeground` is used for quiet text only if it reaches 3 : 1 on the
editor, the side bar and the windows' background alike. An error's and a
warning's colour, written as text in the windows, is the first of the theme's
that reads 3 : 1 on all three, else the first made to; a wholly clear one is
none. A colour made readable stays on its side of the surface where it can:
light text stays light. A high contrast theme outlines the command palette's
chosen row and draws borders in VS Code's contrast border. Section titles and
verbatim text are coloured by the theme's general rules for headings and raw
text, although VS Code leaves both plain in Dracula, so that titles and listings
stand out in a long paper.

**Long lines on screen** (2026-12-19; `editor/src/soft-wrap.ts`; one wrap
mode for 0.7.2). In every mode a line longer than the pane is shown on several
rows without changing the text: the file, what the session gets, hard wrap,
forward search (which works on lines and columns of the text) and the line
numbers are as without it. It is CodeMirror's `EditorView.lineWrapping` in
every state (`screenWrap()`, setup.ts; the switch `editor.softWrap` and its
compartment are gone). In soft mode the rows are bounded by the fill column
(VS Code's `wordWrap: "bounded"`): an `editorAttributes` facet computed from
`wrapSettings` gives the editor the class `cm-tf-bounded` and `--tf-column`,
and each line a right padding of `max(2px, 100% − 7px − column)`, so its text
box is the column wide while the line's box, and the active line's colour,
spans the pane; a pane narrower than the column breaks rows at its edge.
Rows after the first start under the line's own text (a hanging indent, as
VS Code's "same" wrapping indent): a view plugin gives each visible line that
starts with spaces or tabs a line decoration with a left padding of its
indentation's width (in `ch`, a tab to the next multiple of the tab size) and
a text indent as negative, so its first row stays where it was. An `\item`
line (the line's first token, `\item[…]` too) hangs one indentation step
more (`indent` of the wrap settings, a tab for `indentStyle = "tab"`, 2 where
`indent` is 0), where hard wrap puts an item's continuation lines. CodeMirror reads a line's
padding and text indent together when it draws a selection, and their sum
stays its own 6px. Descendants get `text-indent: 0`, since the property is
inherited. Chromium measures tab stops from the line's padding edge, not from
where the first row starts, so an indentation with a tab in it hangs by whole
tab stops only (rounded down): `\t␣␣text` keeps its first row as it was and
its later rows start at column 4, under the tab, not at column 6. With
wrapping, ↑ and ↓ move by rows (CodeMirror's default), ⌘← and ⌘→ go to the
row's start and end and, pressed again, to the line's (for ⌘←, as without
soft wrap, the start of its text, then its very start); ⌃A and ⌃E go to the
line's, as in a Mac text view; Emacs's C-n and C-p move by rows, Vim's `j`
and `k` by lines and `gj` and `gk` by rows. `scrollIntoView` centres the
cursor's row, so Ctrl-L and typewriter mode centre the row, not the whole
line (the assist probe's `cursorPlace` measures the row).

Cost, measured in the built app on a made-up 3,000-line document (1,871
lines longer than 120 characters, 1.26 MB), hard wrap off, two runs each:
typing in the middle of a 600-character line in the middle of the document,
7.0 ms of main-thread work a key with soft wrap against 8.8 ms without
(layout 1.0 against 1.3 ms), keydown to the next frame 5.8 ms median and
10.2 ms at the 95th percentile against 6.1 and 10.4 ms. Scrolling the whole
document 300 px a frame: 524,000 px tall wrapped against 58,000 px, 1.9 to
2.2 ms of work a frame against 3.1 to 3.5 ms, the slowest frame 13.7 ms
against 19.5 ms. A
jump to the end and back took 11 to 17 ms either way. Wrapped, fewer lines
are drawn at once, which is why it costs less.

**Reference previews** (2026-12-19; `editor/src/ref-preview.ts`, preview
`viewer/peek.ts` and `viewer/crop.ts`). The pointer resting 350 ms on a
cross-reference (`\ref`, `\eqref`, `\cref`/`\Cref`, `\autoref`,
`\pageref`, `\nameref`, `\vref`, cleveref's ranges, `\hyperref[…]`) or a
citation (every command with `cite` in its name, natbib's and biblatex's,
multicite groups included) shows its target as typeset, cut from the
preview's page, in a CodeMirror `hoverTooltip`; for a list of keys, the key
under the pointer, and on the command's name or options, its first key
(`referenceAt`, a window of 600 characters around the position; comments
skipped). It goes when the pointer leaves or a key is pressed anywhere in the
window; a click shows the target in the preview as a followed link does
(Back returns) and marks it for a moment. The user setting
`editor.referencePreviews` (default on; *Reference previews* in the Settings
window) puts the extension in or out of a compartment of every state.

What is asked: for a label, its `Structure.labels` entry (the printed
number, and with hyperref the anchor, the name of its destination, which
`structureOf` now passes on) and its place in the sources from the project
index (`LabelSite`), whose text gives the block around it (`labelBlock`: the
innermost environment a label names, skipping `split`, `aligned`, `cases`,
matrices, `tabular`, `center` and the like; the heading it follows with
nothing but other labels between; the item of a list; else its own line).
The editor sends the shell `EditorHost.referencePreview` with the anchor,
the block's lines (of the buffer's version) and the label's byte offset; the
shell asks the preview (`PreviewPane.peek`), and if the preview finds
nothing, asks the session for a forward search from the label's offset (an
id of its own, answered in `#receive` and never shown) and asks the preview
again with the hit. The editor and the preview know nothing of each other.

How the preview finds the part to cut (`chooseCrop`), best first: the sync
records of the block's lines on the page (carried from the buffer's version
to the page's by `mapLine`): an equation's are all on its `\end` line, an
`align`'s likewise, a figure's are its picture and caption, a heading's its
line, to which the text lines (MuPDF's) mostly within their height are added
(a fraction's parts, the number at the margin), and for a heading the three
rows after it. Then a destination's point: the first row of the anchor's
column that the point is above or in the upper half of (hyperref puts an
equation's a little above it, an `align` row's about 8 pt above it, a
heading's at its top, a float's at its caption, a bibliography entry's 9 pt
above it), with the rows close below it (an entry: up to the next entry's
destination). An `align` row found by its destination is shown alone, since
its records cannot tell its rows apart. Then a forward-search hit's rows.
The rectangle is padded by 3 pt (less where another line is closer), drawn
by the page's home worker at the picture's own scale (only that part:
`ViewerController.drawCrop`, a job outside the bitmap cache, answered once),
copied to a CPU-drawn canvas, its ink cut out (`inkBounds`: what is not
white, so the glue of a centred float goes), and the worker's bitmap closed.
The zoom is the editor's font size over 10 points (13 px text: 1.3), within
560 × 320 CSS pixels: narrower to fit the width; a float or a display smaller
to fit the height too (down to 0.55); anything else taller is cut, its foot
fading. Four pictures are kept for hovering again, dropped when their page is
typeset again. In the preview's night theme the picture has the pages'
filter.

Citations: the `cite.<key>` destination (biblatex's `cite.<n>@<key>`, the
citation-style-language package's `cite<n>.<key>`, `n` the refsection) when
there is one, the entry shown down to the next entry's destination;
otherwise the `.bib` entry's authors, year, title and where it appeared, as
text; with neither, a `\bibitem` of a source the document reads
(a hand-written `thebibliography`), found by its lines' records. One line
says why there is nothing: `Not typeset yet`, `No \label{…} in the project`,
`No entry for … in the bibliography`. Measured on a made-up 30-page document
with hyperref, a hundred hovers, 0.43 s each (350 ms of it the hover delay):
the window's footprint (`phys_footprint`) 265 MB before and 235 MB after,
the GPU process's 146 and 138 MB; four pictures kept. Unit: `ref-preview.test.ts`,
`viewer-crop.test.ts`, `viewer-peek.test.ts`; e2e `hover`.

**Key sites** (2026-12-21; `editor/src/key-sites.ts`, a pure module also
exported as `@texforge/editor/key-sites` for main). The lists of reference
and citation commands and their parser (`parseReference`, `keysOf`) live
here. Reference previews and Rename Label or Citation Key… (docs/11 §5d) use
them, so the two cannot disagree about what a reference is. `keySites(text,
file)` returns every place a label or a citation key is defined or used, with
its kind, role, command and whether it is in a comment. In a TeX file, the
text is scanned twice: once with comments and verbatim blanked, offsets kept,
and once with only the comments. A `filecontents` body that writes a `.bib`
file is read as one. In a `.bib` file, the places are entry keys and the key
fields. `keySiteAt` gives the site at the cursor, `keyProblem` the reason a
new key cannot be used, and `keySearchPattern` the regular expression that
finds the files where the key may be.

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
What is asked of the tokeniser's state at a position (`texStateAt`: snippets'
contexts, the backtick's pairing) differs in one thing: the line holding the
position is never a blank line for being of spaces only (an empty one already
was not), since something is being typed there. So the indented empty line
`dm` leaves between `\[` and `\]` is mathematics while the cursor is on it,
as it is once a character is typed there; any other line of spaces still ends
the mathematics, and the colours keep TeX's rule for every line.

**Bibliography files** (2026-12-22; `editor/src/bib/`). A `.bib` file has a
language of its own; `.bst` keeps the LaTeX tokeniser (a style file is a
program, not data, and its few readers can live with it). The file is the
master copy: opening, folding and saving change no byte, and the mode
reformats nothing by itself; comments, `@string`, `@preamble`, `@comment` and
any layout survive. The parts:

- `scan.ts`, pure: `scanBib(text)` gives every block (entry, `@string`,
  `@preamble`, `@comment`, the text between) with the place of each part
  (type, key, each field's name, `=`, value parts, comma, the closing
  delimiter), the `%` lines inside an entry, and errors in plain words
  (missing key, comma, `=` or value, an unbalanced brace, an unterminated
  quote, an entry not closed, text after an entry on its line). Recovery is
  at the next line that starts `@type{`; a braced value that runs past such a
  line is taken as unbalanced there, so one missing `}` costs one entry.
  `scanBlock(text, pos)` scans one block (the parser's unit); `stringMacros`,
  `fieldText`, `valueText` read values with `@string`s and the month macros.
  Measured: 5,000 entries (2.2 million characters) in about 11 to 16 ms.
- `key.ts`: `makeKey(fields, taken, patterns)`, by default the Google
  Scholar pattern: first author's surname (von part kept, `Jr`/`III`
  dropped, accents folded to ASCII, corporate `{…}` names whole), year,
  first title word that is not a stop word: `nash1950equilibrium`; a clash
  with `taken` (case ignored) adds `b`, `c`, … `z`, `ba`. `patterns` are
  the user's (Settings → Bibliography Files: `bib.keyPattern`, and
  `bib.keyPatternTwoAuthors`, `bib.keyPatternManyAuthors`, empty meaning as
  the first; three or more counts "and others" too). Variables: `%a`/`%A`
  first surname lower case (letters only) / capitalised (each word's
  first letter, joined, hyphen kept: `VanFraassen`, `Smith-Jones`);
  `%b %B %c %C` second and third; `%n`/`%N` all surnames, `%N[/]` with a
  separator; `%y`; `%t`/`%T` title word. Editors stand in for authors. An
  empty variable drops the punctuation-only literal before it; the ends are
  trimmed of punctuation; a pattern giving nothing falls back to `%a%y%t`,
  then `key`. `keyPatternProblem` words a refusal (unknown `%x`, a space,
  `, { } ( ) " # % ' = \ ~`, over 100 characters); main's settings check
  and the window's message use it (`app/src/main/bib-key-settings.ts`,
  which also makes the window's Examples line from three made-up
  entries).
- `layout.ts`: `detectLayout(text)` learns a file's habits from its entries
  (indent, `=` alignment per file or per entry, spaces round `=`, case of
  field names and types, braces or quotes, bare numbers, trailing comma,
  where `}` goes, blank lines, one-line entries, field order, line ends);
  `formatEntry(entry, layout)` writes an entry so. Tested on BibDesk, Zotero
  with Better BibTeX, JabRef, Google Scholar and hand-written files: each
  file's entries come out byte for byte as they are.
- `summary.ts`: an entry's one-line summary (key, short authors, year,
  title with TeX removed).
- `language.ts`: the CodeMirror language. A Lezer `Parser` of its own built
  on `scanBlock`, not a grammar: each block becomes a small tree, the top
  level is chunked, and an edit reuses every block before and after it
  (`TreeFragment`s), so a keystroke rescans the one block it is in (0.3 ms
  median in a 5,000-entry file). Node names carry `styleTags`; `foldNodeProp`
  folds each multi-line block.
- `editor.ts`: `bibtex()` for `setup.ts` (chosen by `pane.ts` from the file
  name): colours for light and dark plus stable `tf-bib-*` classes;
  folding whose placeholder is the summary in columns (widths from the
  file's longest key and authors, per document); a fold opens when the
  cursor goes into it; Fold All Entries / Unfold All Entries (registry,
  View menu, no keys); Return after `@type{key,` indents as the file's
  fields; `{` `[` `$` `"` close themselves; hard wrap paused (the
  `wrapPaused` facet in `wrap.ts` gives the header its reason). Spelling
  reads only prose fields (`title`, `booktitle`, `note`, `abstract`, …) and
  comments. `bibScanOf(state)` keeps one full scan per document text.
- The side bar's Outline: `pane.ts` `bibOutline()` gives rows; the shell
  asks for them 250 ms after typing stops and at once on a switch
  (`#updateBibOutline`); `renderer/bib-outline.ts` draws them (filter,
  sort, the current entry), drawing only the rows on screen.
- `check.ts`, pure (2026-12-22): `BibChecker.check(text, scan, options)`
  gives problems with a range, a severity (error, warning, hint), a message
  in plain words and quick fixes (`changes`, a `cursor`). Errors: the
  scanner's syntax errors (fixes for a missing comma and a bare word that is
  not a number); a key twice in the file or in `otherKeys` (case ignored).
  Warnings: required fields (BibTeX's btxdoc table, or biblatex's data model
  when `biblatex`, guessed from the file's own types and fields when the
  document does not say; groups such as author/editor, year/date,
  journaltitle/journal; a `crossref` parent's fields count, a parent not in
  the file excuses the entry, `xdata` too; an empty field is "empty");
  the fix `addFieldFix` writes `name = {}` as the entry's own fields are
  written (indent, `=` aligned or not, spaces, braces or quotes, case, CRLF,
  one-line entries) where the file's learned order (else the usual one,
  else alphabetical when file and entry are) puts it. A field twice (fix:
  remove the second when it has its lines to itself); an `@string` defined
  nowhere (this file, the months, plain.bst's journal macros, `otherMacros`;
  fix: braces); names separated by commas without `and` (two or more
  commas, `Nash, Jr., John` excepted; fix only when every part is a whole
  name); probable duplicates (normalised DOI, or normalised title and
  year). Hints (`hints: false` drops them): capitalised words of a `title`
  outside braces after its first word and after `:`/`.`/`?`/`!`; a title in
  title case (80 % of its significant words capitalised) gives only acronyms
  and inner capitals (`DNA`, `McKay`); fixes: braces round one word, or round
  all of the title's in one change; a page range with one hyphen (a hint,
  not a warning: plain.bst's `n.dashify` and biblatex both print one as an
  en dash). Per-entry verdicts are kept by the entry's text, positions
  relative; cross-entry checks are map passes. Measured on a generated
  5,000-entry file (2.1 million characters, 6,000 problems): first check
  65 ms, a check after an edit 15 to 27 ms, plus the scan's 13 to 24 ms.
- `cited.ts`, pure: `citeUsesOf(text, file)` (key-sites' citations outside
  comments and verbatim, `\nocite{*}` as `*`, each with its line and a
  snippet), `gatherCitations`. `assist/project-scan.ts` gives each
  `FileScan` a lazy `cites()`, so completion's index (open buffers as they
  stand, the rest from disk) is where they come from.
- `marks.ts` (CodeMirror): the "cited here" gutter, markers only for the
  entries in the viewport (from the syntax tree), the list of places as a
  tooltip on hover or click (closing when the pointer leaves the mark and
  the list: `composedPath`, the editor being in a shadow root), a click on a
  place through the `citedJump` facet (`EditorHost.openAt`). `\nocite{*}`
  gives uncited entries a hollow mark.
- `watch.ts` (the pane's side): one `BibChecker` per open `.bib`, run 300 ms
  after typing stops (`changed()` from `#dispatch` and `#apply`), drawn by
  the pane's `#lint` with the session's marks (`lintSpec`'s `extra`,
  `markClass` `tf-bib-<code>`), errors and warnings to
  `EditorHost.bibProblems` (Problems, at most 200 per file; hints only
  marked); what the project says (biblatex loaded, the other named
  bibliographies' keys and `@string` names: `PackedBib.macros` from main's
  bib worker; citations) asked of `ProjectIndex` when a `.bib` is shown and
  at most every 3 s while checking. A fix from a mark is applied by the pane
  (`#applyBibFix`, one undo step, `input.fix`); from a Problems row by the
  window's quick fixes (`QuickFixes.fixesFor` → `EditorPane.bibFixes`,
  `kind: 'bib'` diagnostics); both find the problem again in the text as it
  is (`BibWatch.current`) before changing anything. Settings `bib.checks`,
  `bib.hints`.

The pure modules are exported together as `@texforge/editor/bibfile` (no
DOM, CodeMirror or Node), for main and workers as well as the window.

*Add Entry from DOI or arXiv…* (Insert → References, beside Cite from
Bibliography…; no key). Pure part `lookup.ts`: `parseWorkId` reads a DOI or
an arXiv ID from whatever is pasted (bare, `doi:`, doi.org and publisher
addresses, a reference ending in its DOI; new and old arXiv IDs, `arXiv:`,
`/abs/` and `/pdf/` addresses; arXiv's DataCite DOIs `10.48550/arXiv.*` as
arXiv IDs); `lookupRequest` makes the one address (the ID its only
variable part); `entryFromBibtex` (Crossref, DataCite) and `entryFromArxiv`
(Atom, read with regular expressions, no XML library) give a
`FetchedEntry`; `workIdsOf`/`findDuplicate` say which entry of a file
stands for the same DOI or arXiv ID (`doi`, a doi.org or arxiv.org `url`,
an arXiv `eprint`, Scholar's `journal = {arXiv preprint arXiv:…}`);
`entryForFile` gives the key (`makeKey` with the user's patterns, clear of
`taken` and the file's keys) and the entry in `detectLayout`'s layout (`formatEntry`, `sort`);
`insertionFor` places it after the entry at the cursor or after the file's
last text. Cleaning: HTML inline tags become `\textit`, `\textbf`,
`\textsubscript`, `\textsuperscript`, `\textsc` (Crossref's line breaks
round them removed), other tags (MathML) are dropped with their text;
entities are decoded and `&`, `%`, `#` escaped; `month` becomes the macro
(`jan`); `pages` gets `--`; a `url` that only repeats the DOI and `issn`,
`keywords`, `abstract`, `copyright` are left out; Unicode is kept as given.
arXiv gives `@misc` with the authors as arXiv writes them, the first
version's year, `eprint` (no version), `archiveprefix`, `primaryclass`, and
the published `doi` and journal reference (in `note`: it is free text such
as `Adv.Theor.Math.Phys.2:231-252,1998`); Use Published Version fetches that
DOI and keeps the arXiv fields.
The request is main's (`app/src/main/bib-fetch.ts`, rules in
`bib-fetch-rules.ts`; docs/11 §3, Network). The window's part is
`app/src/renderer/project-tools/bib-fetch.ts`: the keys taken and duplicates
come from Find in Project's search (open buffers as they stand) over the
project's `.bib` files plus the bibliographies outside it that the documents
name (read by main, as for Rename); in a `.bib` the entry goes into the
buffer (`insertInto`, one undo step) and its key is selected; in a `.tex`
into the document's bibliography opened in a tab (a choice of file when
several are named), then `cite()` at the cursor with the command the
document used last before it (`citeCommandBefore`). A bibliography outside
the project, missing or not named gets the entry on the clipboard instead;
nothing is ever written to disk by the command.

*Writing entries* (2026-12-22; `editor/src/bib/write.ts`, the editor's side
of the pure `types.ts`, `template.ts`, `values.ts`, `complete.ts`,
`paste.ts`, `tidy.ts`, `sort.ts`). Entries TeXforge writes follow the file's
own layout: `fileLayout(text)` is `detectLayout` plus the usual field order
of each type's entries (`typeOrders`, mean place per field), so a file
whose articles and books each keep their own order (JabRef's) keeps it;
`layoutFor(f, type, order)` puts the `bib.fieldOrder` setting's names first.

- Types and fields: BibTeX's standard types (Patashnik) and biblatex's
  (manual §2.1–2.2), each with required groups (`author` or `editor`, `year`
  or `date`, `journaltitle` or `journal`) and optional fields. biblatex's
  when a document of the project loads biblatex (completion's index of
  packages), BibTeX's otherwise. A template takes, of each group, the field
  the file uses most.
- Templates: `@` offers the types (completion); choosing one, or `@type` and
  Tab, writes the template through the snippets' `expansionSpec` (key and
  each value a field; field-hold.ts holds diagnostics as for snippets). A
  transaction filter watches the template's fields: when they end (Tab or
  Return past the last, Escape, the cursor leaving; not an undo) with the key empty, the
  key is made (`makeKey`, taken = the project's `.bib` keys, the named
  bibliographies' keys and this file's), in the same transaction.
- New Entry (Edit → BibTeX → New Entry, `bib.new-entry.<type>`, one list
  for both dialects, `NEW_ENTRY_TYPES`; Other Type… writes `@` and opens the
  completion): the same template (`templateSpec` with the blank space around
  it), placed by `newEntryPlace` after the block at the cursor, before `%`
  text standing directly above an entry, else at the cursor; the blank space
  there becomes the file's separation. Registry submenus nest by a path
  (`submenu: 'BibTeX → New Entry'`, main/registry-menu.ts).
- Completion (`bibCompletionSource`, one more source of `assistCompletion`):
  the place comes from scanning the one block at the cursor (the syntax
  tree's top-level node), never the file. Field names by the entry's type
  (sections Required, Optional, In this file); in values, whole names as
  written, values of `journal`-like fields, months, `@string` names, keys in
  `crossref`. What the project's `.bib` files use comes from `project.ts`
  (`BibProject`, owned by the pane's `EditorAssist`): each file scanned once
  per text, an open one at most every 3 s while typed in.
- Paste: text that scans as complete entries (nothing but `%` lines between,
  no error; keys with a space or none put aside first) is written with
  `writeEntry` (values' delimiters and bare numbers as the file's, text
  inside kept) at a block boundary, separated as the file separates entries;
  a taken or unusable key becomes `makeKey`'s and the notice says so; Paste as
  Is undoes it and pastes the text (the rich paste's record pattern).
  `bib.layOutPastes` turns it off.
- Tidy Entry / Tidy File (`writeEntry`, `tidyFile`): values' raw text and
  `%` lines kept (each with the field below it); an entry with an error is
  skipped; only changed entries are replaced, one transaction.
- Sort Entries (`sortEntries`): by key, author and year (von part first, as
  BibTeX's styles), year and author; each entry moves with the blocks
  between it and the previous entry; `@string`/`@preamble` among entries go
  to the top; refused when an entry's end is unsure (unclosed, unbalanced);
  the cursor follows its entry.
- Make Key (window, `renderer/project-tools/make-key.ts`): `makeKeyPlan` in
  the editor, then a project search for citations of the old key; cited,
  the Rename dialog opens with the new key (`RenameKey.offer`); otherwise the
  key is replaced, one undo step.

Measured on generated files: collecting a 5,000-entry file's values about
40 ms; Tidy File and Sort on 3,000 entries 50–100 ms.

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
  as Return is pressed takes nothing. The names are the shipped table's, the
  engine's after the preamble and the project's own (next paragraph).

**Names from the engine** (2026-12-19; core `src/names/`, editor
`src/assist/engine-names.ts`; protocol docs/03 "Defined names"). After a
typeset whose `preamble` checkpoint is new, the session lists the names
defined there and sends them (`names`); the editor merges them into command
and environment completion and answers a hover over a command with its
definition (`definition` request). How the session gets them, without
touching the live engine: a *side instance* (`EngineHost.sideInstance`, a new
engine of the same kind over a file system of its own, `ProbeFs`, that
refuses every read, so nothing it does reaches the project, the journal or
the session's output) gets a copy of the checkpoint (`CheckpointStore.copyInto`:
no use stamp, no `lastRestore`, a cold checkpoint read without being thawed;
into a new instance only the pages the boot checkpoint holds are made zeros
first, the module's data and what its start-up wrote being there, and every
other page of zeros is skipped, since reading an untouched wasm page commits
it), and TeX is put into it with `tf_inject` (patch 0018) after
`\batchmode`. The engine yields where the probe says (a file it closes sets
`ctl.countdown` to 1), so the work goes in slices.

- *Which names.* pdfTeX and XeTeX: every string of the string pool (found in
  memory by three probe strings injected, their bytes and the `str_start`
  table around them, checked against a string that is always at the same
  index; the place is kept per engine as a hint), asked `\ifcsname`, in
  rounds of 4096. LuaTeX: `tex.hashtokens()` written to a file by
  `\directlua`. About 50,000 strings, of which about 24,000 are defined
  control sequences.
- *What each means.* `\meaning` of every defined name, written to the
  probe's file (`\immediate\write`, expanded in main control so that an
  `\outer` macro does no harm). Then the macros behind them, up to four
  rounds: a robust command's `\X␣`, an optional argument's `\\X`, ltcmd's
  `\X code` and `environment X code`. Arguments: `#1#2` of a macro (`m m`);
  `\@protected@testopt` or `\@testopt` with its default (`O{x} m`); ltcmd's
  specification from `\__cmd_start:nNNnnn {…}`; a macro with no parameters,
  or ltcmd's optimised form with none, has none known.
- *Which are the user's.* A name defined at the `boot` checkpoint is the
  format's (read once per session, defined-or-not only); every other one is
  the preamble's (the document's own and its packages'). Internal names
  (`@`, `_`, `:`) are sent apart, by name only. An environment is `X` with
  `\endX` a macro; `\endX` is not offered.
- *When.* On a settled or failed status (a run that stops in the body has
  a preamble checkpoint as good as a settled one's) whose `preamble`
  checkpoint is not the one last listed, after 300 ms, in slices of at most
  8 ms of engine time run only when the conductor has nothing to do (no
  target, no edit pending), so typing and typesetting go first. A body edit
  sends nothing new. The conductor now looks for the `preamble` checkpoint
  again when an edit took it away or came during the boot, and makes the
  checkpoint an ordinary one when an edit at the end of the preamble leaves
  its line no longer beginning with `\begin{document}` (docs/07 §3); before,
  it was sought only after the boot. A document read back from saved
  typesetting is listed from its adopted checkpoints like any other. The
  session's option `definedNames` (the app sets it) turns this on; `tf` and
  the oracle leave it off, and the pages are byte-identical either way
  (integration test).
- *Measured* (a made-up article with amsmath, siunitx and tcolorbox; Apple
  silicon): pdfLaTeX 100–160 ms from start to message (the first also reads
  the format's names), 8–13 slices, about 3,400 user-facing names and 16,700
  internal; XeLaTeX 130–250 ms; LuaLaTeX 130–190 ms; the engine's own share
  is about 50, 50 and 75–100 ms. The side instance's memory is only what the
  checkpoint has touched: the process's resident size grows by about 85 MB
  at the peak (pdfTeX; XeTeX 250 MB, LuaTeX 180 MB, whose checkpoints are
  larger) and comes back to within 25 MB when the instance is dropped at the
  end of the job. In the app, the list arrives about half a second after an
  edit to the preamble (the typeset included), and keystroke timings are as
  before.
- *Completion.* Commands (Ctrl-Space, as before): the table, the engine's
  names and those the project defines (`\newcommand`, `\def`,
  `\NewDocumentCommand`, `\DeclareMathOperator`, … scanned with the labels),
  made once for each list and each scan. Boosts: the project's own 60, the
  preamble's 30, the table's 15, and up to 20 for how often the project
  writes the command. The detail column shows the arguments (`[x]{}`); the
  insertion writes a field (insert.ts) for each argument that must be given,
  one undo step. Internal names only when the prefix has `@`, `_` or `:`.
  Environments after `\begin{`: the engine's too, the preamble's boosted.
  Without a list (before the first typeset, a preamble that fails), the
  table and the project's names, as before.
- *Hover.* `commandAt` finds the command under the pointer (expl3 names only
  when they look like them, so `\alpha_1` is `\alpha`); the pane asks the
  shell (`EditorHost.definition`), which sends `definition` with an id of its
  own and answers from `#receive`; answers are kept per list. The tooltip
  shows the name with its arguments, the kind, whether LaTeX or the preamble
  defined it, and the meaning (the macro behind a robust command or an
  optional argument, as written), cut at 600 characters. It shares the
  reference previews' setting and their compartment, and gives way to a
  reference preview on a reference.
- *Interface for other features.* `Session.definedNames(): Names | null` and
  `Session.definition(name): Promise<Definition | null>` in core; in the
  window, the `names` message (kept for a document shown again,
  `document-state.ts`) and `EditorAssist.names`. The quick fixes take the
  list for "did you mean" (`extras.ts` passes the message to
  `QuickFixes.namesReceived`; an empty list, another document shown, clears
  it).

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

**Tables from a spreadsheet** (`src/assist/table-read.ts`, `table-write.ts`,
`paste-table.ts`; 2026-12-19). A paste into a LaTeX source (`.tex`, `.ltx`,
`.latex`) whose clipboard holds a table becomes a booktabs table.
*Reading* (no DOM; the same code in the window and the tests): the HTML
comes first, when the plain text beside it is tab-separated too or absent (a
web page's code view, drawn as a table, puts its lines without tabs); it must
be one table and nothing else (text outside it, or a table in a cell, is a
page: text). A small tolerant reader takes what each spreadsheet writes:
Excel's whole document with `<style>` classes (`.xl65 {font-weight:700}`),
unquoted attributes and Windows' `Version:0.9` header; Google Sheets' inline
styles and `<br>` in cells; Numbers' (Cocoa HTML Writer) `<p><span><b>`
cells; LibreOffice's upper-case tags, `<B>`/`<I>` and `<BR>` in empty cells;
`<th>`, unclosed `<td>`/`<tr>`, entities, `display:none` cells. A cell keeps
the text it shows (never `x:fmla`, `data-sheets-formula` or `sdval`), line
breaks made spaces; bold or italic only when all of its text is; `colspan` and
`rowspan` laid out as a browser does. Without a table in the HTML,
tab-separated text is a table when it has two rows and two columns or more,
the same number of tabs in every row (a spreadsheet's quoted cells with line
breaks in them read as one), no column empty in every row (tab-indented
lines), and is not LaTeX already (`\\` row ends, `\begin`, rules). Comma-,
semicolon- or bar-separated text only through Edit → Paste as Table, which
takes any table shape, one cell included, and sniffs the delimiter (the one
that splits the most rows alike). *Writing:* every cell escaped (`& % $ # _
{ } ~ ^ \`, and `< > |`, which OT1 prints as other signs); `\textbf`/`\emph`
for a cell the source made bold/italic, unless every cell is; a column of
numbers (signs, parentheses, currency, thousands separators, decimals,
exponents, `%`) `r`, any other `l`; header rows: leading rows of `<th>` or of
bold cells over rows that are not, else a first row of text over a column of
numbers (none when the first row holds a number), extended over a header
cell's rowspan; `\toprule`, `\midrule` after the header, `\cmidrule(lr)`
under a spanning cell in a header row above another, `\bottomrule`;
`\multicolumn{n}{c}` and `\multirow{n}{*}` (multirow), the places a merged
cell covers left empty (`\multicolumn{n}{c}{}` under one that spans columns
too); lined up by Tidy Table's own code, spaces only. *Placing*
(`tablePlace`, from the tokeniser's facts): in the body, a `table` float
(`[htbp]`, `\centering`, the tabular, `\caption{}` and `\label{tab:}` as
fields, as Insert → Table has them, Tab between them); inside a float or a
box (`table`, `figure`, `minipage`, `center` …) the tabular alone; inside a
`tabular` and its relatives (`tabularx`, `longtable`, `tblr` …) only the rows,
without rules, after the cursor's row (a row is never split), at its
indentation, a notice when their columns differ from the specification's
(`columnCount` reads `*{n}{…}`, `p{}`, `@{}`, `>{}`, siunitx's `S[…]`); in
mathematics, verbatim, a comment, the preamble, a command's argument or a
picture (`tikzpicture`, `axis` …), the ordinary paste. On lines of its own as
an image's figure is (a line of prose is broken between words). *Packages:*
booktabs (and multirow) not loaded by the file are added to its preamble
with insert.ts's `usepackageChange` in the same transaction when it is the
main file (one undo step takes both); otherwise main file's own edit through
`EditorHost.addPackage` (shell → extras `addPackage`, which opens the main
file if need be), and the notice says so. The table is one undo step
(`isolateHistory`), user event `assist.table`, outside the wrap filter. Its
notice ("Pasted as a table (booktabs)") offers Paste as Text: straight after
the paste, Undo and the clipboard's text pasted as CodeMirror pastes it
(`input.paste`, which hard wrap fills as any paste); after other edits, the
table alone replaced, if it is as it was inserted (`pasteRecord`, mapped
through the edits). Edit → Paste and Match Style (`edit.paste-plain`, ⌥⇧⌘V,
Ctrl+Shift+V elsewhere) always pastes text; Edit → Paste as Table
(`edit.paste-table`, also Insert → Figures and Tables → Table from Clipboard)
converts anything with a table's shape. The two commands read the clipboard
through main (`assist:clipboard`; the window's permissions deny
`navigator.clipboard`), headless from `texforgeClipboardTest` so tests never
touch the computer's clipboard. `editor.pasteTables` (default on) turns the
automatic conversion off; the commands work either way.

**Formatted text as LaTeX** (`src/assist/rich-html.ts`, `rich-read.ts`,
`rich-write.ts`, `paste-rich.ts`; 2026-12-21). A paste into a LaTeX source
whose clipboard holds HTML becomes LaTeX: text copied in Word, Google Docs,
Pages, TextEdit, LibreOffice or a web page. macOS hands RTF alone (TextEdit,
Pages) to Chromium as Cocoa's HTML, with no plain text beside it; on Windows
and Linux, RTF alone is not converted. *Parsing* (`rich-html.ts`): the
clipboard is untrusted; a small tolerant parser makes an inert tree of plain
objects, never a DOM, so nothing runs and nothing loads (scripts, `<style>`
kept as text for its class rules, `<iframe>`, `<template>` and the like read
as raw text and dropped); comments and Word's `<![if …]>` regions are nodes;
end tags HTML implies (`<p>`, `<li>`, `<td>`, `<tr>`) are supplied; depth is
capped (200) and every walk is iterative. *Reading* (`rich-read.ts`, the model
`RichDoc`: paragraphs, headings, lists, quotations, preformatted text,
tables; runs with a look, a link, line breaks, notes, mathematics): the
fragment between `<!--StartFragment-->` and `<!--EndFragment-->` (the
`<style>` before it kept; Windows' `Version:0.9` header off); a run's look
from its element (`b`, `i`, `u`, `sup`, `code` …), its inline style and its
class rules (`font-weight` 600 and up, `font-style:italic`, small caps,
`vertical-align`, underlining, monospaced families), a later declaration
winning, so Google Docs' `<b style="font-weight:normal">` wrapper is not bold;
a block's class rules give only whether it is hidden (Word's Quote, Caption
and Title styles are the paragraph's look, not emphasis). Word: `<![if
!supportLists]>` regions passed over (their marker kept for list
paragraphs), `<![if !vml]>` pictures counted, `<!--[if gte msEquation]>`
counted as equations; list paragraphs (`mso-list:l0 level1 lfo1`) grouped and
nested by level, numbered or not by the `@list l0:level1
mso-level-number-format` rule, else by the marker; `MsoQuote` paragraphs a
quotation; `mso-element:comment-list`, `MsoCommentReference` and comment
anchors dropped and counted; tracked changes (`<ins>`/`<del>` with `cite` or
inside `msoIns`/`msoDel`) taken as accepted, counted; `mso-spacerun` and
`Apple-converted-space` no-break spaces are spaces; `mso-tab-count` and
`Apple-tab-span` a blank. Lists nested directly inside a list (Google Docs,
Cocoa) belong to the item before; a marker written into an item (`•<tab>`,
`1.<tab>`, Cocoa's HTML of Word's RTF) is taken off. *Notes:* a link whose
fragment names an element after it, looking like a reference (Word's
`mso-footnote-id`/`mso-endnote-id`; a note class or fragment such as `ftn`,
`ftnt`, `fn`, `sdfootnote`, `cite_note`, with a mark for text; a mark in a
superscript), is a note when its target was copied: the note's text is the
target's block, widened to containers holding nothing else or named as notes
(not past a list item), without its mark and links back; a reference inside
another note's text is not a note; a second reference to a note is its mark;
the place of the notes' texts, and a heading straight before it ("Notes"),
drop out of the flow. MathML with a TeX annotation (Wikipedia, KaTeX)
becomes `$…$` (`\[…\]` for display), `{\displaystyle …}` taken off, unless
the TeX holds a command that reads, writes, defines or changes catcodes (an
`@`, `^^`, unbalanced braces, over 2000 characters): an equation left out.
Hidden elements are skipped, their MathML kept. *Writing* (`rich-write.ts`):
`\emph`, `\textbf`, `\textsc`, `\texttt`, `\textsuperscript`,
`\textsubscript`; underlining is `\emph` (`\underline` does not break lines),
not inside a link; strikethrough is text. Runs of one look merged; blanks,
line breaks and notes take the look their neighbours share, so no command
opens or closes on a blank and none is empty; looks are opened once over
the atoms sharing them, the longest-lasting outermost. Characters: `\`
`{ } & % $ # _ ~ ^ < > |` escaped as Paste as Table does; curly quotes
`` `` '' ` ' ``, straight double quotes by the side they stand, `\,` between
two quotation marks, `{}` between `?`/`!` and an opening quote (Spanish
ligatures); `--`, `---`, `\ldots{}`, `~` (runs of no-break spaces one), `\,`
for thin and narrow no-break spaces; zero-width and direction marks, soft
hyphens and control characters dropped; ligature characters spelt out; other
letters kept. Links (`http`, `https`, `ftp`, `mailto`; Google's
`google.com/url?q=` undone) are `\href`, `\url` when the text is the address;
URLs escaped for any argument (`\%`, `\#`, `\ { } ^ ~` and blanks
percent-encoded). `\footnote{…}` at the reference, no blank before it. Line
breaks `\\` (`{}` before a `[` or `*` after one); two, a paragraph. Lists
`itemize`/`enumerate`/`description` laid out by `itemIndent` (hanging: `\item`
at the list's level; nested: a step in), `{}` before a `[` after `\item`.
`quote`; `<pre>` `verbatim` (`\texttt` lines when it holds `\end{verbatim}`).
Headings: ranks of the distinct levels pasted from the place's level, a
typed number (`2.3`, `IV.`) taken off; deeper than `\subparagraph`, or no
level given, a bold paragraph with its number; a heading with a note gets a
short title without it. Tables through Paste as Table's `htmlGrid` and
`tableLatex` (two columns or more; one column, or a table of tables, is its
cells as paragraphs): a float with `\caption` from Word's caption paragraph
or a paragraph beginning "Table 2:" beside it, and a `\label{tab:N}` no open
file uses; the tabular alone inside a float or box, list item, note or
quotation. *Placing* (`richPlace`): in mathematics, verbatim, a comment, the
preamble or a picture, nothing (the ordinary paste); a command's argument or
a tabular's cell, one line (blocks joined by a space, headings as text, tables
as their cells' text); a float or box, blocks with the tabular alone; another
environment, blocks with headings bold; the top level (only `document`
open), headings as sectioning commands from `headingLevelAt`: the last
sectioning command before the cursor (comments skipped), its sibling, after
`\part`/`\chapter` `\section`, with none `\section`. One paragraph goes in at
the cursor; blocks are formatted as hard wrap formats a file (`formatText`,
the file's settings, the column less the line's indentation; soft: as
written) at the line's indentation, from the line's start (text after the
cursor pushed to a line of its own; text before kept, a non-paragraph first
block on a new line), with a blank line between them and a neighbouring
line that is not `\begin` or `\end` when pasted on an empty line. *The
transaction:* booktabs (and multirow) as Paste as Table adds them; one undo
step (`isolateHistory`), user event `input.paste`, so fill mode joins it to
the text around it. *The handler* (`richPasting`, after Paste as Table's,
which takes a table alone): in a LaTeX source with `editor.pasteRichText`
on (default), HTML on the clipboard; a table alone (`clipboardTable`) left to
Paste as Table (and so to `editor.pasteTables`); program code (every
character monospaced or preformatted) and text that is LaTeX already (a
command with an argument, `\begin`, `\\` at a line's end, `$…$` with `\`,
`^` or `_`) pasted as they are; LaTeX that is the plain text again, the
ordinary paste. The notice ("Pasted as LaTeX") comes when more than
characters changed: what was made, booktabs added, what was left out
(pictures, equations, comments; tracked changes accepted), and, when links
were made, that hyperref (or url for `\url` alone) is not loaded (the
engine's defined names, else this or the open main file's `\usepackage`
lines; nothing said when unknown; never added: hyperref wants to be last).
Paste as Text as Paste as Table's (`richRecord`), the clipboard's text or,
when it has none, the text the HTML shows. Edit → Paste as LaTeX
(`edit.paste-latex`, no key) converts whatever the clipboard holds, plain
text too (`plainLatex`: each line escaped, typography made TeX's), code and
LaTeX-like text included; where LaTeX text cannot go it pastes the text and
says why. Paste and Match Style gives the text of HTML that comes alone.
The image paste handler leaves HTML with text to these.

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
snippets' `context math` reads it, the indented empty line of a display being
typed on included) it is a lone backtick, so that the shipped
Greek letters, AUCTeX's keys (`` `a `` for `\alpha`), can follow it
(`pairs.ts` `quoteSpec`); `\begin{x}` gets its `\end{x}`
from Enter (§6); renaming one of a matched pair renames the other, in the same
transaction.

**Diagnostics.** From the session, as CodeMirror lint markers: the line is
found in the version the diagnostic names and mapped through the changes made
since.

*While an insertion is being filled in* (`src/field-hold.ts`, 2026-12-18) its
diagnostics are not shown. A construct or snippet just inserted is unfinished
until its fields are filled: `dm` leaves `\[`, a line of spaces and `\]`,
which TeX reads as a paragraph in display mathematics ("Missing $ inserted",
"Display math should end with $$", "Bad math environment delimiter"), `beg`
leaves `\begin{environment}`, `mk` leaves `$$`. Each set of fields carries its
insertion (`Fields.origin`: an id, the ranges written, each stop's text as
written; a stop holding the selection a snippet wraps holds the user's text,
unfilled only when empty). While its fields are live and one stop before the
last is unfilled (empty, or still holding that text), a diagnostic is held
when it is on the insertion's lines or the rest of their paragraph, through
the blank line that ends it (where TeX reports what an unfinished construct
leaves open), and the session sent it for a version of the file
(`Diagnostic.version`, the text its run read) in which a field was unfilled.
When the fields end with a field unfilled and no edit (Escape, the last Tab,
the cursor leaving), what was held is shown at once: the errors are true of the
text. Once every field is filled, or when an edit ends the fields (an undo),
what was reported before stays held, since it describes text that is gone, and
what the session reports for the new text is shown as usual: a real error comes
back with the next run, and nothing flashes up as the field is filled. The
pane keeps a `FieldHolds` per file (versions are its buffer's; a rename clears
it); the window leaves held diagnostics out of everything it shows, markers,
Problems rows and the error count alike (`renderer/shell.ts`
`#showDiagnostics`, after `held-diagnostics.ts`), and keeps them in its list;
the pane's `heldChanged` asks for them to be shown again when a hold is let go.
A diagnostic that asks for something (`needs`) is never held. Unit:
`field-hold.test.ts`; e2e `insert` (`dm` with snippets on).

**Quick fixes** (2026-12-19; `editor/src/fixes/`, `app/src/renderer/quick-fixes.ts`,
`app/src/main/assist/package-index.ts`; help "Fixes"). When TeX's message and
the place it shows leave no doubt, the problem carries a fix: the first as a
button on its Problems row (the rest under *More Fixes…*, a menu), all of
them as buttons in the error mark's tooltip (CodeMirror lint `actions`, from
`EditorHost.fixes`, passed through `lintSpec`), and Typeset → Apply Fix
(Cmd-.) for an error on the cursor's line (one fix applied at once, several a
menu at the cursor). Never applied by itself. The rule is fewer, right fixes
rather than many guesses: no fix is offered unless it is certain.

*What they read.* Each error's diagnostic carries the context TeX's terminal
showed (`Diagnostic.context`, docs/03 §3: the levels innermost first, down to
`l.N`, each with what was read and what was still to be read). From the file
level the fixes find the column TeX stood at in the line as it is now
(`scan.ts` `columnOf`; a line that no longer reads as TeX showed it gives no
place, and no fix that needs one); from the innermost level, the control
sequence just read (an undefined command's name, which must be written in the
document: a package's inner command is never "fixed"). The diagnostic's line
is mapped through the edits since (`lineNow`), and every fix is computed again
against the text when it is clicked (by its `id`): when it no longer applies,
a notice says so and nothing changes.

*The fixes* (`plan.ts` `quickFixes(d, world)`, plain functions of the
diagnostic and a `FixWorld`: texts, the main file, its packages, the definers
of a name, the project's files, the other diagnostics):

- *Undefined control sequence* / *Environment x undefined*: "Add
  `\usepackage{graphicx}`" (with options where a package needs them: ulem's
  `normalem`), from the packages that define the name. For a name the curated
  table knows, only its packages (the installed ones, at most three; none when
  none is installed); otherwise the tree index's, at most three (of more, only
  the curated, commonly used ones). None when a package that defines it is
  loaded (the name is undefined for another reason), none that conflicts with
  a loaded one (natbib beside biblatex), none for the class's own names
  (`\chapter`, beamer's `frame`).
- *A misspelling* ("Change to `\textbf`"; an environment's `\begin` and its
  `\end` together): only for a name no package defines, curated or in the
  index; the nearest of the names the document can use (completion's kernel
  commands, the curated names of its loaded packages, its own `\newcommand`s
  and kin, and the live engine's names through `FixWorld.defined`, a seam for
  the engine's list of defined names) by an edit distance in which a swap
  counts once and a change of case half (`names.ts`), within one edit up to
  seven letters and two from eight, and only when one or two are that close.
  Before a package only the index knows (a near miss of a common command that
  some package happens to define).
- *Command \Box not provided in base LaTeX2e*: amssymb or latexsym.
- *File `x' not found* (`\includegraphics`, `\input`, `\include` on the line):
  "Use figures/plot" for project files that differ in case or extension (at
  most three, named as the main file's folder sees them), and "Choose File…"
  (the file dialog, the path relative to the main file's folder, as the image
  drop names it; `.tex` dropped for `\input`).
- *Paragraph ended before … / File ended while scanning use of … / Missing }
  inserted*: "Go to the Unclosed Brace", by a scan back through the text from
  the blank line above the place (TeX names the line after it) to the `{` no
  `}` closes, within the paragraph. *Too many }'s / Extra }*: "Go to the
  Unmatched Brace", only when nothing before it opens it.
- *\begin{x} … ended by \end{y}*: when y is open further out, "Insert
  `\end{x}` Before" (at the `\begin`'s indentation); else "Change to
  `\end{x}`". Not for `document`, nor when x is itself undefined.
- *Missing $ inserted* at `_`/`^` in text (context exactly `<inserted text>`
  `$` over the file level ending at the character): "Write `$x_1$`" for a
  symbol with indices or powers, "Escape as `\_`" for a name made of words
  (`file_name`); neither for what may be either (`H_2O`).
- *Misplaced alignment tab character &* in running text (at file level, only
  text environments open, no `\\` on the line), *macro parameter character #*:
  "Escape as `\&`", "Escape as `\#`".

Left out as unsound: a `%` (a comment cuts the line before TeX sees anything
wrong); a runaway argument's command (LaTeX shows `\textbf` as
`\text@command`); `\begin{document}` ended by another `\end` (the cascade of
an undefined environment).

*Applying.* A package goes in through `ShellExtras.#addPackage` (`usepackageChange`,
one undo step of the main file, opened if need be); an edit through the
pane's `replaceIn` (one undo step, user event `input.fix`, which hard wrap
does not refill), then the cursor after it; a place through `reveal`.

*The package map.* The curated table (`packages.ts`, 108 packages in
popularity order, 546 of their common commands and 95 environments, `PREFERRED` orders
for shared names, `CONFLICTS`, the classes' own names) is checked against TeX
Live by `fix-packages.test.ts`: no curated name is defined by the kernel, each
package defines its names (TikZ's picture commands inside `tikzpicture`), the
kernel's completion names need no package. For the rest, main indexes the
trees' `.sty` files under `tex/latex` and `tex/generic` (the per-user tree
first, as kpathsea finds them; `engine-scan.ts`'s `ls-R` reader): the
letters-only names each defines at its top level (`\newcommand`, `\def`,
`\DeclareRobustCommand`, `\NewDocumentCommand`, `\DeclareMathOperator`,
`\newenvironment`, `\def\x` with `\def\endx`…; not inside a group, not
`\renewcommand`, not `\let` to `\relax`). Made the first time a name the table
does not know is asked about (TeX Live 2025: 6,071 packages, 79,000 commands
and 2,400 environments, 1.5–3 s, giving way between files), kept in
`<data>/package-index-v1.json` (3.4 MB, 70 ms to read) under the trees'
identity (paths and `ls-R` times; a walked tree's file list), looked at again
after a minute. A package that is not installed is never answered; the trees
are only read. The window asks main once per name (`assist:definers`) and
keeps the answer; what comes later (an answer, the file list, a closed file's
text) shows the problems again, and what was learnt is kept while it is asked
again, so a row drawn on the next run has its buttons at once.

Tests: `editor/test/fixes.test.ts` (distance, scans, each fix's edit, the
tooltip's actions), `fix-packages.test.ts` (the table against TeX Live),
`app/test/package-index.test.ts` (a made-up tree: index, ranking, cache and
its identity, installed only; TeX Live's), core integration
`quick-fixes.test.ts` (real errors carry their context and give the right
fix), e2e `assist` ("quick fixes").

**Lint** (2026-12-22; `editor/src/lint/`, `app/src/main/assist/chktex-*.ts`;
help "Lint: ChkTeX's hints"). ChkTeX 1.7.9, compiled to WebAssembly
(docs/04 §13), checks the TeX file shown (`.tex`, `.ltx`) as the editor holds
it, 500 ms after typing pauses, and its warnings are hints: a faint dotted
underline (`.cm-lintRange-hint.tf-lint`), listed in Problems in a group of
their own, "ChkTeX (n)", after TeX's rows and left out of the tab's count.
They are kept apart from TeX's problems throughout: `Diagnostic.kind` `lint`,
severity `info`, the message ending "(ChkTeX n)", at most 200 listed (2,000
marked).

*Where it runs.* Main, not the window: `assist:lint` carries `{file, text}`;
main reads the project's `.chktexrc` (its root only, 256 KiB at most) and
turns the settings into ChkTeX's `-nN`/`-wN`, and a `worker_threads` worker
(`out/chktex-worker.cjs`) runs one check at a time, each in a fresh instance of
the module compiled once. A check has 4 s: past that the worker is terminated
and the next check starts a new one; the worker's V8 heap is limited to 96 MB
and the module's memory to 64 MB. A check waiting for the same window and file
is superseded by a newer one, never run. In the instance's own memory file
system are only `/chktex/chktexrc` (the global one, made from ChkTeX's
`chktexrc.in`), `/work/.chktexrc` (the project's) and `/work/texforge.tex`; HOME
is unset, so no `~/.chktexrc` is read, and `-I0` stops it following
`\input`. ChkTeX runs no programs (no `system`, `popen`, `exec` or `fork` in
its source); its imports are file calls into that memory and the clock; it
writes nothing outside it (`-o` is never given). The run's output is
`-f'%k\t%n\t%l\t%c\t%d\t%m\n'`: kind, number, line, column, length and
message.

*Positions.* ChkTeX counts columns in bytes of UTF-8, from 1, after expanding
tabs to its `TabSize` (8; a `.chktexrc` may change it, and main reports it
back). `offsetOfColumn` walks the line the same way; a column that falls inside
a tab's expansion is the tab's start, and an end inside one is its end. The
warnings are placed on the text that was checked and mapped through the edits
made since (the `ChangeSet`s composed while the check ran), so they stay put as
you type; the next check replaces them.

*Fixes* only where the change cannot be wrong, worked out again from the text
when applied (`fixAt`) and applied as one undo step (`input.fix`), like the
`.bib` fixes: 2 (the space before `\cite`, `\ref` and the like becomes `~`;
not at a line start, where the warning is the line break), 8 (a single `-`
between digits becomes `--`; other dashes are a choice), 11 (`...` becomes the
command ChkTeX names, `\ldots` or `\cdots`, with `{}` before a letter or a
space), 24 and 26 (the space run before is deleted; never a line's
indentation). Nothing for the rest: 1 (a command terminated with space) or 13
(intersentence spacing) depend on what the author meant.

*Settings* (`lint.` section): `lint.chktex`, on by default, since its hints are
faint, listed apart, cost nothing while typing and find mistakes otherwise seen
only in the PDF; `lint.warnings`, a list such as `-24 +46` (`-n` leaves a
warning out, `+n` turns on one ChkTeX leaves off; 1–49). In a file, `% chktex
n` on a line and `% chktex-file n` are ChkTeX's own and work as they do on the
command line.

*Not done.* ChkTeX checks one file: it does not follow `\input` (`-I0`), so
each file of a project is checked when shown. No lint for files not open. The
project's `.chktexrc` is read only at the project's root.

Measured (e2e `lint`, a made-up 3,000-line document, 600 sections each with
four warnings): keystroke to frame 4.6 ms median, 9.2 ms p95 with the lint on
and checks running, 4.9 and 8.0 with it off; ChkTeX takes about 30 ms for that
document in the worker (135 ms for 5,000 paragraphs) and the round trip about
35 ms. Tests: `editor/test/lint.test.ts` (columns, recorded ChkTeX output placed
on the text, fixes, the settings list, `LintWatch`), `app/test/chktex.test.ts`
(arguments, output, the service: time limit, superseding, no module; with the
module: positions, suppressions, `.chktexrc`, the worker), e2e `lint`, and the
gate's comparison with TeX Live's `chktex` (`engines/scripts/gate-chktex.sh`).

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
