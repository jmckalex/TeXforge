# Errors and the log

TeXforge shows what TeX says: each problem on its line and in a list, with TeX’s own words and help and, for the commonest errors, two plain sentences; the whole log when you want it; and, when a run stops, the reason, the file and the line.

## Problems {#the-problems-tab}

TeX’s errors and warnings appear in two places at once: in the editor, marked in the gutter and underlined on their line, and in the side bar’s Problems tab ([[View → Problems]]), with their number on the tab. A click on a row goes to its line, in a tab of its own if the problem is in a file that is not open (a `.bbl`, say). The marks stay on the right line as you edit above them.

![A misspelt command: marked in the gutter, listed in the Problems tab, and the Log panel open below the editor.](problems)

TeX carries on after most errors, as in its non-stop mode on the command line, so the preview shows what it could make of the text.

[[Typeset → Next Problem]] and [[Typeset → Previous Problem]] go from one problem to the next in the source.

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
