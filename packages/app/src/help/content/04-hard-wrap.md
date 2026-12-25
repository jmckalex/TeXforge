# Wrapping: hard or soft

TeX ignores single line breaks in the source, so where they fall is yours to choose. TeXforge wraps text in one of two ways, and each project uses one of them:

- **Hard wrap** puts real line breaks into the file as you type, so that each line ends before the fill column (80 by default), or so that each sentence starts on a new line. The file then reads well in any editor, and a change to a sentence changes only its own lines in a diff, a merge or a review. This is the default, and it is how Emacs’s AUCTeX fills paragraphs.
- **Soft wrap** puts no line breaks into the file: a paragraph stays one long line, as you type it, and the editor shows it on several rows, broken at the fill column or at the editor’s edge, whichever comes first. This is how most other editors, VS Code among them, wrap text.

Either way, nothing scrolls sideways: a line longer than the editor is shown on several rows.

## Choosing hard or soft {#wrap-modes}

[[Project → Wrap]] chooses for the project and writes the choice into its `.texforge.toml`, so that everyone who works on it wraps the same way ([The project file](#the-project-file)):

- [[Project → Wrap → Hard Wrap: Fill to the Column]] fills lines up to the fill column, as in a printed paragraph.
- [[Project → Wrap → Hard Wrap: One Sentence per Line]] starts each sentence on a new line.
- [[Project → Wrap → Soft Wrap]] puts no line breaks in.

[[Project → Wrap → Fill Column…]] opens Project Settings at the fill column, which both ways use. For a project whose file does not choose, your own settings apply: *Wrapping* and *Fill column* in Settings ([Settings](#settings)). The check in [[Project → Wrap]] is at the way in force.

The menu in the editor’s header shows the way in force and where it comes from: your settings, the project (marked *project*), or a choice made in that menu for this session only, which changes no file.

![The editor’s header with its wrap menu](header)

The first time hard wrap starts a new line while you type, TeXforge asks once, in a notice, whether to keep hard wrap or switch to soft wrap. The answer goes into your settings, and the question is not asked again; it is not asked at all if you have chosen a way of wrapping yourself, or in a project that chooses for itself. Switching to soft wrap there offers to unwrap the paragraph just wrapped.

Hard wrap never changes what TeX reads. Every result is checked against an independent model of TeX’s reader, and a change that would alter what TeX sees is thrown away, not applied.

## Soft wrap {#soft-wrap}

A line longer than the fill column, or than the editor is wide, is shown on as many rows as it needs, so nothing is hidden off to the right. The rows after the first start under the line’s own text, so an indented line or the body of an environment stays indented all the way down; the rows of an `\item` line start one step further in, where hard wrap and AUCTeX put an item’s continuation lines. Making the editor narrower than the fill column, by dragging the divider or resizing the window, breaks the rows at its edge instead.

Soft wrap changes only how lines are shown: the file keeps its lines exactly as they are, and TeX, git and other editors see no difference. A faint ruler marks the fill column while the editor is wider than it.

[[View → Wrap to Window Width]] (⌥Z, as in VS Code) lets the rows run to the editor’s edge, however wide it is, and hides the ruler; choose it again to go back to the fill column. It counts for every window and is kept after a restart. With hard wrap it changes nothing, because there the line breaks are in the file.

### Fitting the text and the window {#fitting}

The fill column, its ruler and soft wrap agree on one width: with a monospaced font, that many characters; with a proportional font, that many characters of ordinary English with a little room to spare, so that nearly every hard-wrapped line ends before the ruler. There are three ways to make the text and the window fit:

- **The text follows the window** (soft wrap only): [[View → Wrap to Window Width]] (⌥Z) breaks the rows at the editor’s edge.
- **The editor follows the text:** [[View → Fit Editor to Fill Column]] moves the divider, once, so that the fill column stands at the editor’s right edge, and widens the window if the PDF would be left too narrow.
- **The size follows the editor:** [[View → Scale Text to Editor Width]] makes the text larger or smaller (from 8 to 32 px) as you drag the divider or resize the window, so that the column stays at the edge. Your font size is kept and comes back when you switch it off; [[View → Bigger Source Text]] and [[View → Smaller Source Text]] switch it off and go on from the size shown.

Wrap to Window Width and Scale Text to Editor Width switch each other off. Fit Editor to Fill Column switches Scale Text off, and Wrap to Window Width too where the file shown has soft wrap.

On a soft-wrapped line, ↑ and ↓ move by rows, and ⌘← and ⌘→ go to the start and end of the row (pressed again, of the line), as in other Mac programs; ⌃A and ⌃E go to the start and end of the whole line.

With hard wrap, a line it cannot break, such as a long URL, a table row, a verbatim line or a line of a file hard wrap leaves alone, is shown in the same way, broken at the editor’s edge.

## Unwrapping paragraphs {#unwrap-paragraphs}

[[Edit → Unwrap Paragraphs]] joins the lines of the paragraph at the cursor into one line, as Emacs’s unfill does. With a selection it joins the lines of each paragraph the selection touches, and with several cursors each cursor’s paragraph; select all first to unwrap the whole file. It keeps every line break hard wrap keeps: after a comment, `\\` or a control space, kept line breaks (↵), blank lines, `\begin`, `\end` and `\item` lines, and everything that is never rewrapped ([What is never rewrapped](#never-rewrapped)). A footnote spread over several lines joins its paragraph’s line. It is one step of Undo, it works in either way of wrapping, and it leaves alone a file hard wrap leaves alone ([Files that are left alone](#files-left-alone)).

Like hard wrap, it checks the result against the model of TeX’s reader, and changes nothing if the joined lines would read differently; a notice says why.

With hard wrap on, your next change to an unwrapped paragraph breaks its lines again. The notice that says what was unwrapped says so too, and offers to switch to soft wrap.

Switching to soft wrap leaves the file as it is: the line breaks hard wrap made stay until you unwrap them. So TeXforge offers, in a notice, to unwrap the file shown; files that are not open are left alone. It never unwraps without asking.

## Hard wrap: fill or sentences {#hard-wrap-modes}

- **Fill.** Lines are filled up to the fill column, as in a printed paragraph. A faint ruler in the editor marks the column while the editor is wider than it. As you type, only the lines that need it are broken again: TeXforge starts from the line before the edit and stops at the first line break that already falls where it should.
- **Sentence.** Each sentence starts on a new line, and a sentence too long for the column continues on indented lines, so a change to a sentence changes only its own lines. With `overflow = "keep"` in `[wrap]`, a long sentence stays on one line instead.

A paragraph in fill mode at column 60:

```
Hard wrap keeps the source readable in any editor. It also
keeps diffs small, because a change to one sentence touches
only the lines that sentence occupies.
```

The same paragraph in sentence mode:

```
Hard wrap keeps the source readable in any editor.
It also keeps diffs small, because a change to one sentence
  touches only the lines that sentence occupies.
```

## While you type {#while-you-type}

- A space you have just typed at the end of a line is kept, and the line is not pulled up to join the next while you are still typing.
- Return starts a new line, and the wrapper respects it ([Kept line breaks](#kept-line-breaks)).
- Text you paste is wrapped as a whole.
- In sentence mode, a line break is made only at the cursor: when the character you type starts a new sentence, the space before it becomes a line break. Existing text is never split again behind your back, a line break you delete stays deleted, and deleting or pasting breaks nothing again.
- A keystroke and the rewrap it caused are one step of Undo.

## Rewrapping by hand {#rewrap-commands}

- [[Edit → Rewrap Paragraph]] applies the rules to the paragraph at the cursor, or with a selection, to the lines it touches. ⌥Q types nothing: on a Mac it would otherwise type œ.
- ⌥⌘Q rewraps the selection.
- [[Edit → Rewrap File]] applies them to the whole file.

## Tab re-indents {#tab-reindents}

Tab puts the cursor’s line at the indentation the wrapper gives it, as Tab does in Emacs’s AUCTeX: an `\item` at its list’s level, the body of an environment one step in, the second line of a footnote one step inside its brace, an `\end` under its `\begin`. If the cursor is in the line’s indentation it moves to the text; anywhere else it stays where it is in the text. With a selection, every line it touches is re-indented. Line breaks are never changed: only the indentation. [[Edit → Re-indent Lines]] does the same.

Where the wrapper leaves a line alone, inside `verbatim` and the other environments that are never rewrapped, and with soft wrap, Tab indents by one step instead. ⇧Tab indents less. Tab still moves between the fields of an insertion and expands a snippet first. In the Vim key bindings, Tab in normal mode does what it did before; in insert mode it re-indents.

*Tab re-indents the line (as AUCTeX)* in Settings turns this off: Tab then always indents by one step, as in most editors.

## Kept line breaks {#kept-line-breaks}

Sometimes a line break inside a paragraph is one you want to keep: a line of verse, an address, a sentence you want to stand alone. With hard wrap and [[Project → Wrap → Keep Typed Line Breaks]] on (the default), Return pressed after text in a paragraph or an `\item` line marks the end of the line, shown as ↵, and rewrapping keeps that break.

- The mark is a tab at the end of the line. TeX treats it as a space, so it changes nothing in the typeset text, and other editors simply show a tab.
- Return on the empty line after a marked line takes the mark away again: a blank line ends the paragraph, and the break needs no keeping.
- Backspace on the ↵ removes the mark; hard wrap then fills the lines as after any deletion.
- [[Edit → Keep Line Break]] marks or unmarks the end of the cursor’s line, for a break already in a file.
- With the setting off, Return still starts a new line, but rewrapping the paragraph may join it to the line before.

## Where a sentence ends {#where-a-sentence-ends}

A sentence ends at a full stop, question mark or exclamation mark (with any closing quotes or brackets after it), followed by a space and the start of a new sentence. A full stop does not end a sentence after a known abbreviation (`e.g.`, `Fig.`, `Dr.`, `et al.`, `vs.` and others), after an initial, before a lower-case word, or when it is followed by `\` or `~`, which in TeX already say that the stop is not a sentence end. `\@.`, LaTeX’s way of saying that a stop after a capital letter does end a sentence, is honoured.

Abbreviations of your own go in `abbreviations = ["approx.", "resp."]` in `[wrap]`. Inside braces, sentences are split only in the arguments of commands that hold running text, such as `\footnote`, `\caption` and `\marginpar`.

## Lists and indentation {#lists-and-indentation}

The wrapper also indents. The contents of an environment are indented one step (two spaces by default) inside it and `\end` lines up with its `\begin`. In a list, `\item` stays at the level of its list, as Emacs’s AUCTeX puts it, and the item’s continuation lines and anything after it, such as a nested list, go one step in:

```
\begin{itemize}
\item First item with enough words to need a second line,
  and a third one too.
\item Second item.
  \begin{enumerate}
  \item A nested item.
  \end{enumerate}
\end{itemize}
```

*Items* in Settings, or `item-indent = "nested"` in `[wrap]`, puts each `\item` one step inside its list instead, with its text a step deeper:

```
\begin{itemize}
  \item First item with enough words to need a
    second line, and a third one too.
  \item Second item.
\end{itemize}
```

A line that begins inside braces is indented one step for each brace still open, as Emacs’s AUCTeX does, so that a footnote or a margin note stands out from the text around it. The text after the closing brace goes back to the paragraph’s own indentation, and a line that begins with closing braces goes back by as many steps:

```
The result is older than it looks.\footnote{It was first
  stated in a letter, and only proved \emph{much later, by a
    quite different method}.} The proof here is shorter.
```

Only real braces count: not `\{` or `\}`, not braces in a comment or inside `\verb` or `\Verb`, and not brackets. A paragraph whose braces do not balance is not indented this way. *Indent inside braces* in Settings turns it off, and so does `brace-indent = false` in `[wrap]`.

The step is `indent` in `[wrap]`; `indent = 0` leaves existing indentation as it is, braces included.

A caption is filled as a paragraph of its own, as AUCTeX fills it: `\caption`, `\caption*`, `\captionof`, `\subcaption` and their relatives, from the line the command begins to the line its closing brace is on, with the continuation lines one step inside the braces. It is never joined to the lines around it, so a `\label` on the next line stays there, and anything after the closing brace stays on that line. A caption whose brace is not closed yet, or with a comment line inside it, is left as it is.

```
\begin{figure}
  \centering
  \includegraphics{plot}
  \caption{The function plotted against time, for values
    between zero and ten.}
  \label{fig:plot}
\end{figure}
```

## What is never rewrapped {#never-rewrapped}

Some parts of a file are copied byte for byte, because their line breaks or spacing matter, or because they are not prose:

- **Verbatim and code:** `verbatim`, `Verbatim`, `lstlisting`, `minted`, `comment`, `filecontents`, `alltt`, `luacode` and others; any environment whose name contains *verbatim*, *listing*, *code* or *example*; environments a file declares verbatim itself; and any you list in `protect` in `[wrap]`.
- **Layout:** display mathematics (`equation`, `align`, `gather`, `multline`, `\[…\]`, `$$…$$` and their relatives), tables (`tabular`, `array`, `tabularx`, `longtable`, `tblr`), pictures (`tikzpicture`, `tikzcd`, `axis`, `picture`, `forest`) and algorithms.
- **The preamble**, from `\documentclass` to `\begin{document}`, and everything after `\end{document}`.
- **Anything between `% texforge: off` and `% texforge: on`**, for a passage you have laid out by hand.
- Groups with `\obeylines` or `\obeyspaces`, `\ExplSyntaxOn` … `\ExplSyntaxOff`, and lines containing `^^` notation.

Within prose, a line is never broken anywhere but at a space that is already there; not after a control space `\ ` or between a command and its `{` or `[`; not inside inline verbatim (`\verb`, fancyvrb’s `\Verb`, `\url` and the like) or inside the argument of `\label`, `\ref`, `\cite`, `\input`, `\includegraphics` and their relatives; and not inside inline mathematics, unless the formula is itself wider than the column. A line that ends with a comment, with `\\`, or with a control space keeps its line break. A block of comment lines that reads as prose is filled with its `%` prefix.

## Files that are left alone {#files-left-alone}

Some files cannot be read safely without running them, and hard wrap leaves them entirely alone: files that change category codes, ConTeXt and plain TeX sources, files with bare carriage returns or control characters, and files with a short-verb character the wrapper cannot follow. The editor’s header then says *paused* beside its wrap menu, and its tooltip says why; long lines are shown on several rows.

## Settings {#wrap-settings}

The project’s `[wrap]` table in `.texforge.toml` sets the way of wrapping (`mode`: `"fill"`, `"sentence"` or `"soft"`), the column, the indentation step, indentation inside braces, where items go, sentence overflow, protected environments and abbreviations ([The project file](#the-project-file)). For a project that sets nothing, your own `editor.wrap` settings apply ([Settings](#settings)); a key the project sets wins over yours.

The same rules are available as a command-line formatter, `tf-fmt`, in TeXforge’s source, for keeping a repository wrapped in a git hook or in continuous integration. It reads the same `[wrap]` table, and also an `.editorconfig` file, which the editor inside TeXforge does not yet read. `tf-fmt --unwrap` unwraps paragraphs as [[Edit → Unwrap Paragraphs]] does.
