# Inserting LaTeX

LaTeX’s constructs can be inserted from a menu, the toolbar or a key; mathematical symbols from a palette that never takes the keyboard from you; and every command can be found by name. All of these come from one table of commands inside TeXforge, so the menus, the toolbar, the keys and the tables of this help agree.

## The Insert menu {#the-insert-menu}

The Insert menu holds the constructs you would otherwise type:

- **Sectioning:** `\part` to `\paragraph`, each with its starred form.
- **Text:** bold, italic, emphasis, typewriter, small capitals, underline, quotation marks, a footnote, a URL and a link.
- **Mathematics:** inline and display mathematics, `equation`, `align`, `gather`, `cases`, a fraction, a square root, sub- and superscripts, a sum, an integral, a matrix, and [[Insert → Mathematics → Math Symbols…]], which opens the palette below.
- **Lists and Environments:** `itemize`, `enumerate`, `description`, `\item` and the common environments. [[Insert → Lists and Environments → Environment…]] lists the environments your document already uses first, then the common ones; [[Insert → Lists and Environments → Close Environment]] ends the innermost one still open.
<!-- table-editor -->
- **Figures and Tables:** [[Insert → Figures and Tables → Figure…]] and [[Insert → Figures and Tables → Graphics…]] ask for a picture; [[Insert → Figures and Tables → Table…]] and [[Insert → Figures and Tables → Tabular…]] open a gallery of table styles and sizes ([Making a table](#table-gallery)). [[Insert → Figures and Tables → Table from Clipboard]] makes a table of cells copied in a spreadsheet ([Tables from a spreadsheet](#tables-from-a-spreadsheet)).
<!-- else -->
- **Figures and Tables:** [[Insert → Figures and Tables → Figure…]] and [[Insert → Figures and Tables → Graphics…]] ask for a picture; [[Insert → Figures and Tables → Table…]] and [[Insert → Figures and Tables → Tabular…]] ask for rows and columns, and use booktabs’ rules when the document loads booktabs. [[Insert → Figures and Tables → Table from Clipboard]] makes a table of cells copied in a spreadsheet ([Tables from a spreadsheet](#tables-from-a-spreadsheet)).
<!-- /table-editor -->
- **Code:** a `minted` listing, `\mintinline` and `\inputminted`; a listings `lstlisting`, `\lstinline` and `\lstinputlisting`. The file forms ask for a file and fill in its language from its name ([Code listings](#code-listings)).
- **References:** `\label`, `\ref`, `\eqref` and `\cite`; `\citep` and `\citet` appear only when the document loads natbib. [[Insert → References → Cite from Bibliography…]] opens the bibliography panel ([Searching the bibliography](#bibliography-search)).
- **Files:** `\input` and `\include`, from a file picker.
- **Symbol:** the palette’s symbols again, in a submenu for each of its tabs, so the Help menu’s search finds a symbol by its name.

An insertion wraps what is selected: select a word and choose Bold, and it becomes `\textbf{word}`. With nothing selected, the cursor lands in the first of the construct’s fields, the places still to be filled in. Fields are shown as olive pills: a pill holds a suggestion when the construct has one, such as the limits of an integral, and is empty otherwise. The current field is the darker pill, and typing replaces what it holds. Tab and ⇧Tab move between fields. Return does what Tab does: it keeps what you typed and goes to the next field, or, after the last, ends the insertion (when the completion list is open, Return first takes the item chosen); ⇧Return makes a new line inside the field. Esc, or moving the cursor out of the current field, leaves them, and the pills go. While a field is still empty or holds its suggestion, the errors TeX finds in the unfinished construct are not marked (an empty Display Mathematics, `\[` and `\]` around an empty line, is a paragraph in a display to TeX); if you leave the fields with one unfilled, they show.

![An integral just inserted in a display. Its limits, the integrand and the variable are fields; the first, `a`, is the current one.](fields)

Each insertion is one step of Undo, works at every cursor when there are several, is indented as the project’s settings say, and is left alone by hard wrap.

A file chosen for a figure, `\input` or `\include` is written relative to the main file’s folder when it is in the project, and by its full path when it is not. If a construct needs a package the document does not load, it is inserted anyway, and a notice above the panes offers to add the `\usepackage` line.

Commands that insert act only while the source has the keyboard: ⌘B in a search field does nothing.

## Code listings {#code-listings}

Two packages typeset program code. **listings** does it in TeX and needs nothing else. **minted** hands the code to a highlighter: on the command line it runs `latexminted`, a Python program, through shell escape. TeXforge answers `latexminted` itself, so minted works without Python and without permission to run programs. It needs `shell-escape` at `"restricted"`, the default ([Shell escape](#shell-escape)); with `"off"`, minted says that its program is unavailable and typesets the code without colour.

TeXforge’s highlighter knows about eighty languages, among them Python, C, C++, Java, JavaScript, TypeScript, Rust, Go, the shells, SQL, R, Julia, MATLAB, Haskell, Lisp, HTML, CSS and TeX itself, and every one of Pygments’ colour styles, so `\usemintedstyle{monokai}` works. A language is split into words by CodeMirror’s rules for it, which can differ in detail from Pygments’: a word Pygments colours as a function name may be plain here, or the other way round. A language that Pygments has and TeXforge does not is typeset without colour, with a warning; a name Pygments does not know is an error, as it is with TeX Live; and a lexer of your own (`lexer.py:Name`) is refused, since TeXforge runs no Python.

In the editor, the code in a listing is coloured as it will be in the PDF: minted’s environments and commands, the environments `\newminted` defines, and `lstlisting` and `\lstinline` whose language is set in their options or by the last `\lstset` before them. The colours are Pygments’ default style, and GitHub’s dark style in the dark appearance.

![A minted listing in Python: in the editor, its code coloured as minted colours it in the PDF beside it.](code)

minted’s own files (its `_minted` folder and the rest) are kept with the build, not written into the project folder.

## Tables from a spreadsheet {#tables-from-a-spreadsheet}

Copy cells in Excel, Numbers, Google Sheets or LibreOffice, or a table on a web page, and paste them into a LaTeX source: TeXforge writes them as a table with booktabs’ rules, its columns lined up as [Tidy Table](#tidy-table) lines them up.

```
\begin{table}[htbp]
  \centering
  \begin{tabular}{lrr}
    \toprule
    \textbf{Sample}      & \textbf{Mass (g)} & \textbf{Yield (\%)} \\
    \midrule
    Alpha                & 12.5              & 81                  \\
    \emph{Beta \& Gamma} & 3.25              & 7.5                 \\
    \bottomrule
  \end{tabular}
  \caption{}
  \label{tab:}
\end{table}
```

- **What a cell keeps:** the text it shows, never its formula. LaTeX’s special characters (`& % $ # _ { } ~ ^ \`) are escaped. A cell the spreadsheet made bold or italic gets `\textbf` or `\emph`, unless every cell is. Empty cells stay empty, and a line break inside a cell becomes a space.
- **Columns and rules:** a column of numbers is aligned right (`r`), any other left (`l`). The header row, bold cells over plain ones or a row of names over numbers, gets `\midrule` under it, and the table gets `\toprule` and `\bottomrule`.
- **Merged cells:** a cell merged across columns becomes `\multicolumn`, one merged down rows `\multirow`.
- **Packages:** if the document does not load booktabs (or multirow, when a cell is merged down), the `\usepackage` line is added to the main file’s preamble. When you paste into the main file, Undo takes it away with the table; when you paste into another file, the main file gets the line as an edit of its own, and the notice says so.

<!-- table-editor -->
Where the table goes depends on where you paste. In the text, it is a `table` float with `\centering` and fields for the caption and the label, as [[Insert → Figures and Tables → Table…]] writes one: the cursor is in the caption, and Tab goes to the label. Inside a `table`, a `figure` or a `minipage`, it is the `tabular` alone. Inside a `tabular`, `tabularx` or `longtable`, with the cursor in a cell, the cells fill the table from there ([Pasting into a table](#table-paste)); with the cursor after a row’s `\\`, the copied rows go after that row, and the notice says when their number of columns differs from the table’s. In mathematics, verbatim text, a comment or the preamble, the paste is ordinary text.
<!-- else -->
Where the table goes depends on where you paste. In the text, it is a `table` float with `\centering` and fields for the caption and the label, as [[Insert → Figures and Tables → Table…]] writes one: the cursor is in the caption, and Tab goes to the label. Inside a `table`, a `figure` or a `minipage`, it is the `tabular` alone. Inside a `tabular`, `tabularx` or `longtable`, it is only the rows, which go after the row the cursor is in; the notice says when their number of columns differs from the table’s. In mathematics, verbatim text, a comment or the preamble, the paste is ordinary text.
<!-- /table-editor -->

![Cells pasted from a spreadsheet: a booktabs table with the cursor in its caption, the notice offering Paste as Text, and the table typeset beside it.](paste-table)

The table is one step of Undo. The notice after it offers **Paste as Text**, which puts the clipboard’s text in its place as an ordinary paste would have. [[Edit → Paste and Match Style]] (⌥⇧⌘V; Ctrl+Shift+V on Windows and Linux) always pastes text.

Text that is only separated by tabs, as a spreadsheet copies it, is a table when it has at least two rows and two columns and every row has the same number of tabs. Comma-separated text, a CSV file opened in a text editor say, becomes a table only through [[Edit → Paste as Table]], which takes semicolon-separated text too, and anything else on the clipboard with the shape of a table.

To paste text by default, turn off **Settings → Editor → Paste spreadsheet cells as tables** ([[TeXforge → Settings…]]; `"pasteTables": false` in the `"editor"` section of the [settings file](#settings)). [[Edit → Paste as Table]] still makes a table.

## Text from Word or a web page {#formatted-text}

Copy text in Word, Google Docs, Pages, TextEdit, LibreOffice or a web page and paste it into a LaTeX source: TeXforge writes it as LaTeX.

```
\section{Field notes}

Plain, \textbf{bold}, \emph{italic}, x\textsuperscript{2} and
CO\textsubscript{2}. ``Quoted'' --- said they\ldots{} 3--4
times\footnote{Counted at \emph{dawn}.}. See the
\href{https://example.com/survey}{survey page}.

\begin{itemize}
\item Meadow
\item Wood
\end{itemize}
```

- **Text:** italic becomes `\emph`, bold `\textbf`, small capitals `\textsc`, superscript and subscript `\textsuperscript` and `\textsubscript`, a monospaced font `\texttt`. Underlining becomes `\emph` as well, since LaTeX’s `\underline` does not break across lines.
- **Notes:** footnotes and endnotes become `\footnote` at their reference: Word’s, Google Docs’, LibreOffice’s, and a web page’s numbered notes when their list was copied too.
- **Characters:** curly quotes become ``` `` ``` and `''` (single ones `` ` `` and `'`), the en and em dashes `--` and `---`, the ellipsis `\ldots{}`, a no-break space `~`. LaTeX’s special characters (`& % $ # _ { } ~ ^ \`) are escaped. Accented letters and other alphabets are kept as they are.
- **Paragraphs, lists, quotations:** paragraphs are separated by blank lines and laid out as [hard wrap](#hard-wrap-modes) lays out text, at the indentation of the line you paste on. Lists become `itemize`, `enumerate` or `description`, nested as they were; a quotation becomes `quote`, preformatted text `verbatim`.
- **Headings** become `\section`, `\subsection` and so on, starting at the level of the section the cursor is in: pasted after a `\subsection`, the first heading is a `\subsection`; after a `\chapter`, a `\section`. A number typed into a heading is dropped, since LaTeX numbers its own. Inside an environment, or deeper than `\subparagraph`, a heading is a bold paragraph.
- **Links** become `\href{…}{…}`, or `\url{…}` when the text is the address. They need the hyperref package: the notice says so when the document does not load it.
- **Tables** become booktabs tables, as in [Tables from a spreadsheet](#tables-from-a-spreadsheet), with Word’s caption above or below one as its `\caption`.
- **Left out:** pictures, equations, comments and tracked changes (insertions are kept and deletions dropped, as if accepted). Word’s equations have no LaTeX to give; a web page’s formulas that carry their TeX, as Wikipedia’s and KaTeX’s do, are kept. The notice says what was left out.

Where you paste decides how much is written. In a command’s argument (`\emph{…}`, `\caption{…}`) or a table’s cell, the text is one line, without paragraphs. In mathematics, verbatim text, a comment or the preamble, the paste is ordinary text.

![Text from a word processor pasted as LaTeX: a heading, emphasis, a footnote and a list, with the notice saying what was made.](paste-rich)

The conversion is one step of Undo. The notice after it says what was made and offers **Paste as Text**, which puts the clipboard’s text in its place as an ordinary paste would have. When only characters change (curly quotes, a `%`), there is no notice. Text copied from a program’s code, every character in a monospaced font, and text that is LaTeX already are pasted as they are. [[Edit → Paste as LaTeX]] converts whatever the clipboard holds, plain text too; [[Edit → Paste and Match Style]] always pastes text.

To paste text by default, turn off **Settings → Editor → Paste formatted text as LaTeX** ([[TeXforge → Settings…]]; `"pasteRichText": false` in the `"editor"` section of the [settings file](#settings)). [[Edit → Paste as LaTeX]] still converts.

## The toolbar {#the-toolbar}

The toolbar along the top of the editor pane has dropdowns for sectioning, text, mathematics, environments, figures and tables, and references; buttons for the commonest constructs; a picker for a table’s size; **Σ** for the symbol palette; and at the right, the log button with the number of errors, and Export PDF. What does not fit in a narrow window goes into a menu at its end.

![The toolbar with its sectioning dropdown open, each command beside its key.](toolbar)

- Every control has a tooltip that gives its key.
- A click never takes the keyboard from the source, so you can click **B** and go on typing.
- Tab reaches the toolbar, the arrow keys move along it, ↓ opens a dropdown, and Esc goes back to the text.
- The error count changes only once it has held for a moment, so it does not flicker while you type.
- [[View → Hide Toolbar]] hides it, and TeXforge remembers.

## The symbol palette {#the-symbol-palette}

[[Insert → Mathematics → Math Symbols…]], or **Σ** on the toolbar, opens a small window of symbols and templates in tabs: Greek, Constructs, Operators, Relations, Arrows, Misc, Accents and Templates. A search field finds a symbol by its name or its command. Choosing the same item again closes the palette.

![The symbol palette. A dot marks a symbol whose package the document does not load.](symbols)

- The palette never takes the keyboard: a click inserts the symbol at the cursor and you go on typing in the source. Its search field has the keyboard only while you use it.
- The row at the top holds the symbols you used last.
- Some symbols need a package. When the document does not load it, the palette says so and offers **Add \usepackage{…}**.
- Templates, such as a matrix or a case split, insert with fields, as the Insert menu does.
- The palette stays above its window, follows the appearance, closes with its window, and remembers where it was and which tab was open.

## The command palette {#the-command-palette}

[[Help → Command Palette…]] opens a list of every command, each with its menu and its key. Type a few letters of its name or its menu to narrow the list; Return runs the command, and Esc closes the list and gives the keyboard back to where it was.

![The command palette, narrowed by typing “math”.](command-palette)

## Changing a key {#changing-a-key}

[[Help → Keyboard Shortcuts]] lists every command of the table with its key. Click a key and press the new one; Backspace removes it, and Esc keeps the old one. A key that something else already uses is refused, with the reason. **Reset** puts one command back, **Reset All** every command. A change takes effect at once, in the menus, the tooltips and the palettes.

![Help → Keyboard Shortcuts: click a key to record a new one.](shortcuts)

Your keys are kept in TeXforge’s settings file under `"keys"` ([Settings](#settings)), where you can also edit them by hand. Each entry names a command and gives a key in CodeMirror’s notation, where `Mod` is ⌘ on a Mac and Ctrl elsewhere; `null` or `"none"` removes a command’s key:

```
"keys": {
  "insert.underline": "Mod-Alt-u",
  "insert.bold": null
}
```

An unknown command, a key that cannot be read, or one already taken is reported in a notice and on the Keyboard Shortcuts page, never ignored without a word. The keys of the menus’ own items, such as ⌘S and ⌘O, cannot be changed; [Keyboard shortcuts](#shortcuts) shows which can.

No two commands share a key, and no command takes a key that macOS, the menus, the editor or the Mac’s Emacs-style ⌃ keys already use, with a few exceptions on purpose: ⌘I is Italic and ⌘E is Emphasis, as in other programs, ⌘W closes a tab, and ⌃L centres the cursor’s line, as in Emacs. Most constructs are on ⌃⌘ keys.
