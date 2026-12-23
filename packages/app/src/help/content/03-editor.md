# Writing in the editor

The editor is set up for LaTeX. Everything you type reaches the engine at once, so the preview follows the text whether or not it has been saved.

## What it does as you type {#as-you-type}

- **Highlighting and matching.** Commands, environments, mathematics, comments and verbatim text are highlighted. Brackets are matched, and so are `\begin{…}` and `\end{…}`: renaming one of a pair renames the other.
- **Pairs.** `{`, `[` and `$` are closed for you. A backtick types TeX’s quotes, `` `' ``, with the cursor between them; a second backtick makes them double. In mathematics a backtick is only a backtick, so that `` `a `` can become `\alpha` ([The snippets that come with TeXforge](#shipped-snippets)), on the empty line of a display you are typing on too.
- **Environments.** Return after `\begin{itemize}` adds the matching `\end{itemize}` and puts the cursor on an indented line between them.
- **Indentation.** Lines are indented as the project’s wrap settings say ([Wrapping: hard or soft](#hard-wrap)).
- **Problems on their lines.** TeX’s errors and warnings are marked in the gutter and underlined, and stay with their line as you edit above them ([Errors and the log](#problems)).
- **Changes since the last commit.** In a project kept in git, the gutter marks the lines you have changed ([Changes from git](#changes-from-git)).
- **Folding.** Environments, sections and blocks of comment lines can be folded away (⌥⌘[ and ⌥⌘]; see the keys below).
- **Dictation and input methods.** Text entered several lines at a time is inserted exactly where it was made.

## Tabs {#tabs}

Each file you open has a tab of its own above the text, in the order you opened them. A tab shows the file’s name, with as much of its folder as tells it from another open file of the same name, and the full path when the pointer rests on it. A dot marks unsaved changes.

Opening a file from anywhere, the side bar, a row of Problems, the outline, Find in Project or a ⌘-click in the preview, adds a tab or shows the one the file already has.

- [[File → Close Tab]] saves the file and closes its tab; if the save fails, the tab stays and the status bar says why. With one tab open it closes the window. [[File → Close Window]] closes the window with all its tabs. A middle click on a tab closes it too.
- [[View → Next Tab]] and [[View → Previous Tab]] move between tabs, and so do ⌃⇥ and ⌃⇧⇥.
- In the strip of tabs, the arrow keys, Home and End move between tabs, Return goes to the text, and Delete closes the tab.
- A file whose tab you close is still part of the document: the engine goes on reading it, and a change another program makes to it is noticed.
- The tabs, with each file’s cursor and the part of it in view, come back when the project is opened again ([Opening a project again](#opening-again)).

## Completion {#completion}

A list of suggestions opens by itself where it helps, and nowhere else, so Return on an ordinary line is simply a new line:

![Citation keys offered after `\citet{`, with each entry’s title, author and year.](completion)

- **After `\ref{`** and its relatives (`\eqref`, `\pageref`, `\autoref`, `\cref` and others): the labels of every file of the project, including one typed a moment ago, each with what it labels (a section’s title, a figure’s caption) and its number and page.
- **After `\cite{`** and every natbib and biblatex citation command, and after a comma inside one: the entries of the bibliography the document names, with key, authors, year and title. Typing matches any of these, accents ignored, so an entry can be found by an author or a word of its title. The `.bib` file may be outside the project; it is read in the background, so even a very large bibliography never holds up a keystroke, and an entry added in another program is offered a moment later. For a fuller search of the bibliography, see [Searching the bibliography](#bibliography-search).
- **After `\begin{`**: LaTeX’s environments, those of the packages the document loads that TeXforge knows, and those the document defines and uses; once the document has been typeset, every environment its preamble defines, its packages’ included. Choosing one writes its `\end` too. After `\end{`: the environments still open, innermost first.
- **File names** of the project in `\input`, `\include`, `\includegraphics` and the bibliography commands.
- **In a `.bib` file:** entry types after `@`, field names, and in a value the names, journals and other values the project’s `.bib` files already have ([Writing entries](#writing-entries)).
- **Command names** only when you ask, with ⌃Space: LaTeX’s commands and the ones the document defines; once the document has been typeset, every command its preamble defines too, its own and its packages’, even of packages TeXforge knows nothing of. The document’s own commands come first, then its packages’, then the ones it uses most. Beside each, its arguments as far as they are known (`[x]{}`: an optional argument whose default is `x`, then one to be given), read from its definition: `\newcommand`’s count and optional first argument, or the argument specification of `\NewDocumentCommand`. Choosing a command writes a field for each argument to be given; Tab or Return goes to the next. LaTeX’s internal names, those with `@`, `_` or `:`, are offered only once you have typed one of these characters.

Before the document is first typeset, or when its preamble does not typeset, the commands and environments offered are LaTeX’s, those of the packages TeXforge knows and those the document defines. A change to the preamble brings a new list a moment after it has been typeset; nothing waits for it.

## Definitions of commands {#command-definitions}

Rest the pointer on a command and, once the document has been typeset, what it means after the preamble appears below it: its arguments, whether LaTeX or the preamble defined it, and its definition as TeX has it, shortened if it is long. For a command with an optional argument, or one defined with `\DeclareRobustCommand` or `\NewDocumentCommand`, it is the macro that does the work, as it was written; for `\NewDocumentCommand`, the argument specification too. Moving the pointer away, or pressing a key, closes it. The **Reference previews** setting turns these off with the previews of references.

## Previews of references {#reference-previews}

Rest the pointer on a reference, `\ref`, `\eqref`, `\cref`, `\autoref`, `\pageref` or one of their relatives, or on a citation such as `\cite`, `\citep` or `\textcite`, and after a moment what it points to appears below it, as it is typeset: an equation with its number, a figure or a table with its caption, a section’s heading and its first lines, a theorem, a bibliography entry. In a list of keys, it is the one under the pointer.

![The pointer on `\ref{tab:payoffs}`: the table, cut from the preview’s page.](reference-preview)

Click the picture to go there in the preview; [[View → Go Back]] returns. Moving the pointer away, or pressing a key, closes it.

The picture is taken from the preview’s pages, so it shows the document as it was last typeset, in the preview’s colours. A label that has not been typeset yet says so, and so does a label that is nowhere in the project. Without the hyperref package a citation shows the authors, year and title of its `.bib` entry instead of the typeset entry, and an equation in an `align` shows the whole `align` (with hyperref, only its own line). To turn the previews off, use the **Reference previews** setting ([Settings](#settings-window)).

## A package’s documentation {#package-documentation}

Put the cursor on a package’s name in `\usepackage`, `\RequirePackage` or `\documentclass` (in a list such as `\usepackage{amsmath,amssymb}`, the one the cursor is on) and choose [[Help → Documentation for Package at Cursor]], or right-click the name and choose **Show Documentation for** it. Its manual opens in a window of its own, beside the document’s preview and never in it, with the preview’s find and zoom; the View menu’s zoom and find act on it while it is in front. [[Help → Package Documentation…]] opens the same window with a field: type a package’s name (the names of the installed packages are offered as you type) and press Return.

![The manual of a made-up package, in the documentation window.](package-docs)

When a package has several documents, the menu above the manual lists them, the package’s own manual first; a README is shown as text. TeXforge reads them from your TeX distribution’s documentation folders and nothing else, and fetches nothing from the internet. When a package’s documentation is not installed it says so and how to get it: TeX Live installed without documentation needs `tlmgr option docfiles 1`, then `tlmgr install --reinstall` and the package’s name; with MiKTeX, the MiKTeX Console installs a package’s documentation; TeXforge’s own built-in TeX tree has none. The button **Open the Package’s Page on CTAN** opens the package’s page in your browser.

## Files of the TeX installation {#installation-files}

To read a package’s or a class’s own code, right-click its name in `\usepackage` or `\documentclass` and choose **Open** ([The right click](#editor-right-click)), or choose [[File → Open TeX Installation File…]] and type its name: the installed packages and classes are offered as you type (`amsmath`, `article`); any other file is opened by its full name (`size10.clo`, `romanu.mf`). It opens in a tab of the editor marked with a lock, and the editor’s header says *Read-only* and where the file is (*TeX Live: tex/latex/amsmath/amsmath.sty*). It is coloured as its language, and Find, Go to Line, folding and copying work; typing changes nothing, and [[File → Save]] is disabled while it is in front. To change your own copy of it, choose [[File → Save As…]]: the panel starts in the project’s folder, and the copy replaces the read-only tab with an ordinary one. The file is not part of the project: it is not saved, searched with the project’s files, checked, typeset or listed in the file list, and it is not reopened with the project. Close its tab as any other.

The same tab opens when a click leads into the installation: a problem in Problems whose place is in a package’s file, or a Metafont character made in one of the installation’s files ([Metafont files](#metafont)). TeXforge reads only the files of your TeX distribution’s trees for this (and your own TEXMFHOME tree, if TeX uses it), and never changes them.

## Spelling {#spelling}

Misspelt words are underlined as you type, by the Mac’s own spelling checker, which runs on your Mac and sends nothing anywhere. Only running text is checked: not command names, mathematics, labels, citation keys, file names, verbatim text or web addresses. Comments are checked, but not the commands in them. A word written with TeX’s accents, such as `G{\"o}del`, counts as one word. The word you are typing is not marked until you leave it.

Right-click a marked word for suggestions, **Learn Spelling** and **Ignore Spelling**. [[Edit → Spelling → Check Spelling While Typing]] turns checking off and on. Spelling follows the system’s language.

## The right click {#editor-right-click}

Right-click in the text for a menu of what fits the place, with **Cut**, **Copy** and **Paste**:

- on a package’s or a class’s name in `\usepackage`, `\documentclass` and the like: **Show Documentation for** it ([A package’s documentation](#package-documentation)), or **Open** its `.sty` or `.cls` file from your TeX installation in a read-only tab ([Files of the TeX installation](#installation-files));
- on a label or a citation key, wherever it is written (its `\label`, a `\ref`, `\eqref`, `\cref` or another reference, a `\cite` or another citation, its `.bib` entry’s key): **Rename Label** or **Rename Citation Key**, which puts the cursor there and opens the same dialog as [[Edit → Rename Label or Citation Key…]] ([Renaming a label or a citation key](#rename-key));
<!-- tikz-editor -->
- in a TikZ picture, its `\end` line included: **Edit Picture** first, which opens the picture in its window ([Opening and closing](#tikz-opening)), then what else was clicked in it, such as a label;
<!-- /tikz-editor -->
- on a misspelt word: the spelling’s suggestions ([Spelling](#spelling)).

Elsewhere the right click shows no menu.

## Pictures {#pictures}

**Drop** a PNG, JPEG or PDF file on the text and TeXforge writes a figure for it where you dropped it: `\centering`, the `\includegraphics` line, an empty `\caption` with the cursor in it, and a `\label`. Dropped inside a `figure`, only the `\includegraphics` line is written. The path is relative to the main file’s folder for a file in the project, and the full path for one outside it.

**Paste** a picture, a screenshot say, and TeXforge saves it as a PNG file in the first folder of the document’s `\graphicspath`, or else in a `figures` folder beside the main file, named for the date and time (it never overwrites a file), and inserts the same figure. A notice names the file and offers to show it in the Finder. Undo takes back the text and leaves the file.

Cells copied in a spreadsheet are pasted as a table ([Tables from a spreadsheet](#tables-from-a-spreadsheet)), and text copied in Word, Google Docs, Pages or a web page as LaTeX ([Text from Word or a web page](#formatted-text)).

## Centring the line, and typewriter mode {#typewriter-mode}

[[View → Centre Cursor Line]] puts the cursor’s line in the middle of the pane, as in Emacs. [[View → Typewriter Mode]] keeps it there as you type and move with the keys; scrolling with the trackpad or the mouse is left alone until the next key.

## Long lines {#long-lines}

A line longer than the editor is wide is shown on as many rows as it needs, so nothing is hidden off to the right. Whether TeXforge also puts line breaks into the file as you type (hard wrap) or leaves the lines as you type them (soft wrap) is one choice, for each project ([Wrapping: hard or soft](#hard-wrap)).

## Tidy Table {#tidy-table}

<!-- table-editor -->
With the cursor in a `tabular`, `tabularx`, `longtable`, `array`, an `align`, a matrix or `cases`, [[Edit → Table → Tidy Table]] lines up the `&` and `\\` of its rows into columns, as one step of Undo:
<!-- else -->
With the cursor in a `tabular`, `tabularx`, `longtable`, `array`, an `align`, a matrix or `cases`, [[Edit → Tidy Table]] lines up the `&` and `\\` of its rows into columns, as one step of Undo:
<!-- /table-editor -->

```
\begin{tabular}{lrr}
Entry  & Pages & Year \\
Moxon  & 400   & 1683 \\
Updike & 1048  & 1922 \\
\end{tabular}
```

It changes only blank space, and checks that before it changes anything. It reads TeX: `\&`, comments, braces and nested environments hold no column, and `\multicolumn` spans its columns. It refuses, with a notice saying why, when a row is spread over several lines, two rows share a line, or the result would be much wider than the wrap column. Hard wrap leaves the rows it writes as they are.

## Finding and replacing in a file {#find-in-source}

[[Edit → Find in Source…]] opens a search bar in the editor, with replace, case, whole-word and regular-expression options. ⌘G and ⇧⌘G go to the next and previous match. To search every file of the project, use [Find in Project](#find-in-project); to search the typeset text, use [Find in the preview](#find-in-the-preview).

![The editor’s search bar: the match in hand is the darker one.](find-bar)

## Going to a line {#go-to-line}

[[Edit → Go to Line…]] opens a small window over the editor with one large field. Type where to go and press Return: `120` goes to line 120, `120:8` to its eighth column, `+10` and `-10` count from the cursor’s line, and `50%` goes halfway down the file; a number past the end goes to the last line. The line under the field says where Return will take you as you type. Escape, or a click elsewhere, leaves the cursor where it was. ⌥⌘G opens it too.

![Go to Line…, as it opens over the editor: the line under the field says where the cursor is and what may be typed.](go-to-line)

## Commenting out {#toggle-comment}

[[Edit → Toggle Comment]] puts `%` in front of the cursor’s line, or of every line of the selection, so TeX skips them. When all of them have one already, it takes it away again.

## Keys of the editor {#editor-keys}

Besides the menus’ keys ([Keyboard shortcuts](#shortcuts)), the editor has its own. On a Mac:

| Key | What it does |
| --- | --- |
| Home, End | Scroll to the top or the bottom of the file, leaving the cursor where it is (as TextEdit does). With ⇧, select to the start or the end. |
| ⌘←, ⌘→, ⌘↑, ⌘↓ | The cursor to the start or end of the line, or of the file. |
| ⌥←, ⌥→ | The cursor by words. |
| ⌥↑, ⌥↓ | Move the line up or down; with ⇧, copy it. |
| ⌥⌘↑, ⌥⌘↓ | Add a cursor above or below. ⌘D adds the next occurrence of the selection. |
| ⌘[, ⌘] | Indent less, indent more. |
| ⇧⌘K | Delete the line. |
| ⇧⌘\ | Go to the matching bracket. |
| ⇧⌘M | With the cursor on a `\begin` or `\end`: go to its partner. Elsewhere it shows Problems. |
| ⌥⌘[, ⌥⌘] | Fold, unfold. ⌃⌥[ and ⌃⌥] fold and unfold everything. |
| ⌥⌘G | Go to a line, as [Go to Line…](#go-to-line) does. |
| ⌃Space | Complete a command name. |
| Tab, ⇧Tab | Re-indent the line, as AUCTeX does ([Tab re-indents](#tab-reindents)); ⇧Tab indents less. Between the fields of an insertion they move from field to field, and Return does what Tab does ([Inserting LaTeX](#inserting)). |
| ⌘Z, ⇧⌘Z | Undo, redo. A keystroke and the rewrap it caused are one step. |

The Mac’s Emacs-style keys (⌃A, ⌃E, ⌃K and the others) work in the editor as in other Mac programs.

## Key bindings {#key-bindings}

The editor can use Emacs’s or Vim’s key bindings instead of the usual ones: set `editor.keymap` to `"emacs"` or `"vim"` in the settings file ([Settings](#settings)). The font and its size are settings too (`editor.fontFamily`, `editor.fontSize`).
