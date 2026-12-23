# Errors and the log

TeXforge shows what TeX says: each problem on its line and in a list, with TeX’s own words and help and, for the commonest errors, two plain sentences; the whole log when you want it; and, when a run stops, the reason, the file and the line.

## Problems {#the-problems-tab}

TeX’s errors and warnings appear in two places at once: in the editor, marked in the gutter and underlined on their line, and in the side bar’s Problems tab ([[View → Problems]]), with their number on the tab. A click on a row goes to its line, in a tab of its own if the problem is in a file that is not open (a `.bbl`, say); a problem in a file of the TeX installation (a package’s `.sty`) opens that file at the line, read-only ([Files of the TeX installation](#installation-files)). The marks stay on the right line as you edit above them. Mistakes in a `.bib` file, found as you type it, are listed there too ([Mistakes caught as you type](#bib-checks)). So are ChkTeX’s hints on a TeX file, in a group of their own ([Lint](#lint)).

![A misspelt command: marked in the gutter, listed in the Problems tab with its fix, and the Log panel open below the editor.](problems)

<!-- tikz-editor -->
In a beamer frame, TeX reports an error at the frame’s `\end{frame}` line, or at a line of beamer’s `.vrb` copy of a `fragile` frame. TeXforge marks it at its own line in the frame instead, and **More** says where TeX put it ([Errors on a slide](#tikz-beamer-errors)).
<!-- else -->
In a beamer frame, TeX reports an error at the frame’s `\end{frame}` line, or at a line of beamer’s `.vrb` copy of a `fragile` frame. TeXforge marks it at its own line in the frame instead, and **More** says where TeX put it. An error that names nothing to look for, such as a missing semicolon, is marked at the frame’s first picture, with a note saying so; one in a frame with no picture keeps TeX’s line, and its note gives the frame’s lines.
<!-- /tikz-editor -->

TeX carries on after most errors, as in its non-stop mode on the command line, so the preview shows what it could make of the text.

[[Typeset → Next Problem]] and [[Typeset → Previous Problem]] go from one problem to the next in the source.

## Fixes {#fixes}

When TeX’s message and the place it shows leave no doubt about what is wrong, the problem comes with a fix: a button on its row in Problems, the same in the tooltip of its mark in the editor, and [[Typeset → Apply Fix]] (⌘.) for the error on the cursor’s line. When there are several, the row has **More Fixes…** and the command shows a menu at the cursor.

| TeX says | The fix |
| --- | --- |
| `Undefined control sequence` at `\includegraphics` | **Add `\usepackage{graphicx}`**, in the main file’s preamble. Two or three packages when several define the command (`\url`: url or hyperref). |
| `Environment align undefined` | **Add `\usepackage{amsmath}`**. |
| `Undefined control sequence` at `\txetbf` | **Change to `\textbf`**: the nearest commands the document can use (its packages’, its own `\newcommand`s, and once it has been typeset every command its preamble defines), when one or two are that close. |
| `Environment enumarate undefined` | **Change to enumerate**, at the `\begin` and its `\end`. |
| `File ‘figures/Plot’ not found` | **Use figures/plot**, for a file in the project that differs only in case or extension; and **Choose File…**, which puts the chosen file’s path in place, relative to the main file’s folder. |
| `Paragraph ended before … was complete`, `File ended while scanning use of …`, `Missing } inserted` | **Go to the Unclosed Brace**: where the group began, found in the text. |
| `Too many }’s`, `Extra }, or forgotten …` | **Go to the Unmatched Brace**, when nothing before it opens it. |
| `\begin{itemize} … ended by \end{enumerate}` | **Change to `\end{itemize}`**; or **Insert `\end{tabular}` Before**, when the `\end` met belongs to an environment further out. |
| `Missing $ inserted` at `x_1` in text | **Write `$x_1$`**; at `file_name`, **Escape as `\_`**. |
| `Misplaced alignment tab character &` in running text | **Escape as `\&`**. |
| `You can’t use ‘macro parameter character #’` | **Escape as `\#`**. |

A fix is never applied by itself, and each is one change you can undo. It is worked out again from the text when you click it: if the text has changed so that it no longer fits, a notice says so and nothing is changed. The document is typeset again as after any edit.

A package is offered only when it is installed. The common commands and environments come from a table TeXforge carries; the rest are found in the `.sty` files of your TeX installation, read the first time a command the table does not know is undefined (a few seconds), and kept in TeXforge’s data folder until the installation changes. TeXforge only reads the installation.

No fix is offered where the right one is a guess: a misspelling with several equally close names, a command defined by many packages none of them common, a `%` that may have been meant as a comment, an `&` inside a table.

## Lint: ChkTeX’s hints {#lint}

TeX only complains about what stops it. ChkTeX, the LaTeX checker that comes with TeX Live, finds what TeX accepts but typesets badly: a space before `\cite` or `\ref` where `~` keeps the number on the same line, `-` between two numbers where a range wants `--`, `...` where `\ldots` is spaced properly, a full stop after an abbreviation that TeX takes for the end of a sentence, quotes typed `"` or the wrong way round, a space before `\label` or a comma. TeXforge runs it on the TeX file shown a moment after you stop typing, as the editor holds it, saved or not, and never while you type: it runs apart from the window, and a check that takes too long is stopped.

![ChkTeX’s hints in a made-up paper: faint dotted lines in the text, the tooltip with its fix, and the ChkTeX group in Problems.](lint)

What it finds is marked with a faint dotted line, quieter than TeX’s warnings, and listed in the Problems tab under **ChkTeX**, apart from TeX’s own problems; the number on the tab counts TeX’s only. A click on the group’s heading folds it. Each message ends with ChkTeX’s number for the warning, `(ChkTeX 2)`. Where the change cannot be wrong there is a fix, on the row and in the mark’s tooltip, one step to undo:

| ChkTeX says | The fix |
| --- | --- |
| Non-breaking space (`~`) should have been used (2) | **Replace the space with ~**, before `\cite`, `\ref` and the like. |
| Wrong length of dash may have been used (8) | **Use -- for the range**, for a hyphen between two numbers (`1-5`); other dashes are left to you. |
| You should use `\ldots` to achieve an ellipsis (11) | **Replace ... with `\ldots`** (or `\cdots`, as ChkTeX says), with `{}` after it when a word or a space follows, so the space is kept. |
| Delete this space to maintain correct pagereferences (24), You ought to remove spaces in front of punctuation (26) | **Delete the space**. |

To quiet ChkTeX:

- in one place, `% chktex 2` at the end of the line (several numbers: `% chktex 2 chktex 8`); for a whole file, `% chktex-file 2`;
- for a project, a `.chktexrc` in the project’s folder, in ChkTeX’s own form (its manual, `texdoc chktex`): your own commands that take a reference (`Linker { \myref }`), commands it should not warn about, warnings of your own. TeXforge reads it, and no other `.chktexrc`;
- for every project, **Settings → Lint (ChkTeX) → Warnings changed** ([[TeXforge → Settings…]]): `-24 -36` leaves out warnings 24 and 36, `+46` turns on one ChkTeX leaves off; **Check TeX files with ChkTeX** turns the lint off (`"chktex"` and `"warnings"` in the `"lint"` section of the [settings file](#settings)).

ChkTeX looks at one file at a time and does not follow `\input` or `\include`: each file is checked when it is shown. It is ChkTeX 1.7.9, TeX Live 2025’s, compiled to WebAssembly and carried by TeXforge, so the lint works without TeX Live too; it reads only the file and the project’s `.chktexrc`, writes nothing and can run no program.

## Errors explained {#errors-explained}

**More**, on a row, opens it. It shows the lines of the log around the problem and TeX’s own help text. For the commonest errors it also gives two sentences in plain words: what the error means, and what to try. For `! Undefined control sequence`, for example:

> TeX met a command it does not know: a typing mistake in a command name, or a command from a package the document does not load.
>
> Look at the last command before the place shown (the log line ends just after it), fix its spelling, or add the `\usepackage` line for the package that defines it.

The errors explained include an undefined command or environment, a missing `$`, a file not found, a runaway argument, a missing `\begin{document}`, extra or missing braces, a misplaced `&`, an undefined reference or citation, overfull and underfull boxes, an environment ended by the wrong `\end`, a missing number or an illegal unit, “there’s no line here to end”, a double superscript, a missing `\item`, a command already defined, a command allowed only in the preamble, an option clash, and TeX’s emergency stop.

**Show in Log** opens the Log panel at the problem.

## When a run stops {#when-a-run-stops}

Some errors end the run: a file that cannot be found, a deleted `\end{document}`, a picture that cannot be read. TeXforge then gives one problem with the engine’s own words, and the file and line it was reading; the status bar says the same, for instance *pdfTeX stopped: File `missing.tex’ not found*, and so does the preview if it had no page yet ([Before the first page](#before-the-first-page)). When the stop happens inside a package, the line given is the line of your document that led there.

A document that needs another engine may stop itself on purpose, with iftex’s `\RequireLuaTeX` and its kin: the problem then says which engine, such as *LuaTeX is required to compile this document (iftex’s \RequireLuaTeX)*, and no file is said to be missing. A file that is there but cannot be read, because of its permissions, a folder macOS protects, or a cloud service that keeps it online, gets a problem of its own that names it and says why ([Troubleshooting](#common-questions)).

The preview keeps the pages it had, and the first page the run could not replace carries a red badge with the message. The log and the terminal of the run that stopped are kept in the Log panel. The next change starts again.

An endless macro expansion is stopped after about five seconds without progress, and a main loop that runs on without reading anything or making a page after about thirty: *the document seems to be in an endless loop*.

## The Log panel {#the-log-panel}

[[Typeset → Show Log]], or the log button at the right of the toolbar, opens a panel under the editor and the preview. It has a tab for each log the run made: TeX’s own (`main.log`), the transcript of the terminal, and the logs of BibTeX, biber and makeindex when they ran. When a run stops, its log and terminal are kept in tabs of their own until another run stops.

- **Filters:** All, Errors, Warnings and Bad boxes. Errors and warnings are in colour.
- **Search** in the log, with the matches marked.
- **Links:** places in the log, such as `l.44`, `./chapter.tex:45` or *on input line 12*, go to the source.
- **Copy** and **Save Log As…**, to send a log to someone.

A log over 1 MiB is cut, and the panel says so above it.

## Nothing flickers {#nothing-flickers}

As you type, TeX runs again at every keystroke, and for a moment the text is often wrong: a brace not yet closed, a command half typed. TeXforge does not make you watch that. A new warning is shown only once it has lasted half a second, so one that lasts a keystroke never appears; a new error is shown at once. A problem the latest run has not reached yet is kept until the run ends, so marks and rows do not vanish and come back while you type above them. A construct or snippet you have just inserted is not flagged while one of its fields is still empty or holds its suggestion: its errors are left out of the marks, Problems and the error count until you fill the fields, and shown at once if you leave the fields with one unfilled.
