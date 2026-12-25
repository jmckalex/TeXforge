# Projects

A project is a folder: its document (or documents: [More than one document](#several-documents)), the files they bring in with `\input` and `\include`, and the settings the project carries with it.

## Multi-file documents {#multi-file-documents}

Files brought in with `\input`, `\include` and the commands of packages such as import and subfiles are read from the project as TeX would read them, and so are local packages and classes, images and bibliographies; a document in a subfolder reads them from its own folder ([A document in a subfolder](#subfolder-documents)). A file open in the editor is read as it stands there, saved or not. `\include` gives each chapter an `.aux` file of its own, as LaTeX always does, and `\includeonly` works as on the command line.

Everything typed in any file of the project goes to the engine, which goes back to the first place the change makes a difference.

Changes other programs make are picked up too, whether the file is open or not. A file open in the editor follows the disk if you have no unsaved changes to it, and offers *Keep Mine* or *Load from Disk* if you have. A file that is not open is read again when it changes, and the document is typeset again from the first page that read it: a `.bib` your reference manager exports (BibTeX or biber runs again), a figure a script makes again, a chapter edited in another editor, a data file read by pgfplots or `\inputminted`, a package or class kept in the project folder. A file the document asked for and did not find is read as soon as it appears; one deleted is reported missing by the next run. A save that writes a new file and renames it over the old one, as most editors and reference managers do, is seen like any other, and a burst of changes, such as a script writing ten figures, brings one run, a moment after the last. Files the document does not read cost nothing, however many the folder holds, and TeXforge’s own saves bring no second run.

The project folder stays clean: the `.aux`, `.toc`, `.log`, `.bbl` and `.ind` files are kept in memory or in TeXforge’s own data folder, not written into the project.

## The file explorer {#the-file-explorer}

The Files tab of the side bar ([[View → Files]]) shows the project as a tree of folders, with an icon for each kind of file. Click a file to edit it.

- Each folder lists its folders first, then its files, by name.
- Folders start closed; the folders holding the file you are editing open by themselves, and the folders you opened are open again when the project is next opened.
- The document being typeset carries a small **main** badge.
- Files that TeX and its tools make (`.aux`, `.log`, `.toc`, `.bbl`, `.synctex.gz` and the like) are dimmed. TeXforge does not write them, but a folder also built on the command line may hold them.
- A symbolic link, and the contents of a linked folder, are shown with a small arrow ([Files outside the project](#files-outside-the-project)).

Empty folders are shown too. Clicking a document of its own typesets it ([More than one document](#several-documents)).

### Renaming, the Trash, new files and folders {#managing-files}

Right-click a file or a folder for its menu, or the space below the list for the project’s own folder.

- **Rename**, or Return on the selected file or folder, lets you type the new name in its row, as in Finder, with the name before the extension selected (from the keyboard, Space opens the selected file or folder). Return renames, Esc leaves the name as it was, and a click elsewhere renames too. A name that is taken, or one a file cannot have (with a slash or a colon in it, say), is refused, with the reason under the name.
- A file open in a tab keeps its tab, its unsaved changes and its Undo under the new name, and the document being typeset is typeset under its new name, from the start. TeXforge does not change your sources: an `\input` of the old name finds nothing until you change it, as on the command line.
- If the project’s `.texforge.toml` names what you renamed, or a document inside a renamed folder, as its main document (`[project] main`) or in its `[engines]` table, those names are changed to the new ones, each where it stands, with its comment and the rest of the file as they were ([The project file](#the-project-file)). If the file says it in a form TeXforge cannot change safely, such as a dotted key `project.main = …`, or is not valid TOML, it is left exactly as it was, and a notice says that it still names the old name, so that you can change it by hand.
- **Move to Trash**, or ⌘⌫ on the selected file or folder, moves it to the Trash, from where Finder can put it back. Nothing is asked, as in Finder, unless a file in it is open with unsaved changes. Its tabs close.
- A folder’s menu has **New File…**, which is [[File → New File…]] with its panel starting in that folder, and **New Folder**, which makes `untitled folder` there with its name ready to be typed.

A file inside a linked folder that leads outside the project can be edited and saved, but not renamed or moved to the Trash from TeXforge; the link itself can.

## Opening a project again {#opening-again}

A project opens as you left it, whether from [[File → Open Folder…]], from [[File → Open Recent]] or when TeXforge starts:

- the tabs that were open, in their order, with the same one in front;
- in each file, the cursor or the selection, and the part of the file that was in view;
- the document that was on screen, if the project has several, unless `.texforge.toml` names another as its main file ([The main file](#the-main-file));
- the preview at the same page and place, with its zoom, layout, strip and lock; when it is locked across, at the same horizontal position too;
- the folders that were open in the file explorer.

A tab whose file has been deleted, renamed or moved since, or is no longer in the project, is left out without a word. If another program changed a file while the project was closed, its cursor goes back to the same line and column, or as near as the file now allows. If no tab can be opened again, the main file opens, as for a new project.

### Saved typesetting {#saved-typesetting}

A document is not typeset from the beginning each time it is opened. When TeXforge has been idle for a few seconds, and when a document closes (its tab, its window, or TeXforge itself), it saves the document’s typesetting: the engine’s state at points through the document, and the pages. When the document opens again, it is read back, and its pages are live at once: the status bar says the document is up to date, a click on a page goes to its source, and typing needs no run from the beginning first: it is as quick as before the document closed, once the saved state is unpacked, a fraction of a second after the pages come.

What changed while the document was closed is typeset again, from the last saved point before it, and only that: a chapter, a style file of the project or a `.bib` file another program changed, a file added where the document looked for one, or a new day for a document that uses the date: from where it first does (`\today` in the title, the date read in Lua), so the preamble is not typeset again, and a document that never uses the date is not typeset again at all. The pages ahead of it are live at once, and the rest follow as they are typeset. The pages are always those a run from the beginning would make; when TeXforge cannot be sure of that, it typesets from the beginning.

What is saved is used only for the same document, with the same engine, build settings ([Project Settings](#project-settings)), TeX installation (an update of TeX Live included) and version of TeXforge; any other change, or a saved file that does not check, means a run from the beginning, as before. A project that runs any program (full shell escape) is not saved, since a program’s output may depend on more than the files it reads. It is kept in TeXforge’s data folder, never in the project: 2 GB for all documents together at first, a quarter of that for one, those opened longest ago going first. The Settings window turns it off, sets the room it may take, and clears it ([Every setting](#every-setting)). A crash may lose the latest changes to what was saved, never make it wrong.

### The last session’s pages {#last-session-pages}

Until a project’s pages come, the preview shows the pages it had when the project was last open, so that you can read and scroll at once. With [saved typesetting](#saved-typesetting) the live pages usually come at once and take their place before you notice; when the document must be typeset again from the beginning, they are what you read meanwhile. While one of them is on screen, a small label in the preview’s corner says **From the last session**. Each page is replaced when the engine sends it again, without the preview going blank, and the label goes when none is left.

They are not shown if the main file, the engine or a build setting has changed since (Project Settings, or `.texforge.toml` edited elsewhere), nor if what was kept cannot be read. TeXforge keeps them in its own data folder, never in the project: at most 64 MiB for one project, and 256 MiB for all projects together, those kept longest ago going first ([What TeXforge keeps for itself](#kept-by-texforge)).

## The outline {#the-outline}

The Outline tab ([[View → Outline]]) lists the document’s headings as its table of contents would, from the entries LaTeX writes for it, with chapters brought in by `\include` in their places. A click goes to the heading, opening its file in a tab if need be, and the current section follows the cursor. A document does not need `\tableofcontents` for this. Starred headings, such as `\section*`, make no contents entry and are not in the outline. While a `.bib` file is shown, the tab lists its entries instead ([The entries in the Outline](#bib-outline)).

## Find in Project {#find-in-project}

[[Edit → Find in Project]] opens the side bar’s Search tab, which searches every text file of the project. Files open in the editor are searched as they stand there, saved or not. The search can be for plain text or a regular expression (in JavaScript’s syntax), with **Match Case** and **Whole Word**. Results are grouped by file, with the line around each match; a click opens the file at the match.

![Find in Project: the matches in each file, with Replace in File beside each one.](find)

With a replacement, each row shows what its match will become. **Replace** changes one match, **Replace in File** one file, and **Replace All…** every file, after a summary of what will change. In a regular expression’s replacement, `$1`, `$<name>` and `$&` stand for what was matched. A file open in the editor is changed through the editor, as one step of its Undo; a file that is not open is written by TeXforge, and the panel’s **Undo** takes back the last replacement. A match that has moved or changed since the search is left alone, and counted. Hard wrap does not refill the lines replacements change.

Not searched, and the panel says so: what TeX and its tools make, binary files, files over 2 MiB, and files outside the project. At most 5,000 files and 10,000 matches are searched. Unsaved text in another window is not seen.

## Renaming a label or a citation key {#rename-key}

Put the cursor on a label or a citation key, in its `\label`, a reference to it, a citation or its `.bib` entry, and choose [[Edit → Rename Label or Citation Key…]]; or right-click the key and choose **Rename Label** or **Rename Citation Key** ([The right click](#editor-right-click)). Type the new name: the dialog lists every place that will change, file by file with its line, before anything is changed.

![Rename Label or Citation Key: the new name, and each place that will change in the document and its bibliography.](rename)

For a **label**, the places are its `\label` (or `\zlabel`, or `label=` in the options of a `lstlisting`, `tcolorbox` or `tcblisting`) and every reference to it: `\ref`, `\eqref`, `\pageref`, `\autoref`, `\nameref`, `\vref`, `\cref` and `\Cref` with their ranges, and the others of hyperref, varioref, cleveref and zref, whether the key stands alone, in a list or after an optional argument.

For a **citation key**, the places are every citation command that names it, from `\cite` and natbib's `\citet` and `\citep` to biblatex's `\parencite`, `\textcite`, `\autocite`, `\cites` with several groups, and `\nocite`; its `\bibitem`; and in the `.bib` files the document names, the entry's key and the fields that point to it: `crossref`, `xref`, `xdata`, `related`, `entryset` and `ids`.

A file open in the editor is changed there, as one step of its Undo, and is not saved for you. A file that is not open is written by TeXforge, and **Undo** in the dialog puts it back. Keys in comments are renamed too, and the dialog says how many there are; keys in `verbatim`, `\verb` and code listings are left alone.

A `.bib` file outside the project (one the document names by a full path, say a bibliography shared by several papers) is listed apart, and is not ticked: other documents may cite the old key. Tick it to change it too, and TeXforge asks once more before it writes there. A `.bib` file in the project is ticked. Untick any file to leave it as it is.

The new name is refused if the document already has a label or an entry of that name (the dialog says where), or if it has a character that would break the commands it goes into, such as a space, a brace, a backslash, `%` or a comma (the dialog names it). A name only referred to, or only defined in a comment, is allowed with a warning. Files that are not TeX sources or `.bib` files are not changed, nor are files outside the project other than bibliographies. Data files of other bibliography formats, such as CSL JSON, are not changed.

## Changes from git {#changes-from-git}

In a project kept in git, the editor’s gutter marks what you have changed since the last commit: a green bar for added lines, a blue bar for changed ones, and a small red wedge where lines were deleted. The marks follow your typing. Click a mark to see the old text, with **Revert This Change** to put it back, as one step of Undo.

TeXforge reads the repository’s files itself and never runs git, so nothing a repository holds can make it run a program. It looks again every few seconds while the window is in front, when the window comes to the front, and when files change on disk, so a commit or a checkout made elsewhere shows within a moment. A file that is new, untracked or ignored has no marks, nor has a project that is not in a repository.

[[View → Show Changes from Git]] turns the marks off and on.

## Word count {#word-count}

The status bar shows the document’s words: the main file and everything it brings in, open files as they stand in the editor. While text is selected it shows *n of N words*. A click, or [[Project → Word Count]], opens a table by section, with the cursor’s section marked, and the words in captions and in notes in columns of their own.

Words are counted as texcount counts them with its default rules: running text and headings make the total; captions and footnotes are counted apart; mathematics, commands and their non-text arguments (labels, references, file names), comments, verbatim and the preamble are not counted. TeXforge carries its own version of texcount’s rules and does not run texcount.

## Notes {#notes}

[[View → Notes]] opens the side bar’s Notes tab: the notes you have left yourself in the document’s files. A note is a comment that begins with `TODO:`, `FIXME:`, `FIX:` or `XXX:`, or a note command: `\todo{…}` and `\missingfigure{…}` of the todonotes package, and any of your own, written in the text or inside a comment (`% \todo{…}`). The list shows them file by file, each with its line, its tag or command, and the first line of its text; a click, or Return, opens the file at the note. The line above the list says how many there are (so does the tab’s tooltip), and the buttons above it show the notes of one tag or command alone.

![The Notes tab: the notes of the main file and of a chapter it brings in, beside the editor.](notes)

The files are the main file and everything it brings in with `\input`, `\include`, `\subfile` or the import package’s commands, as they stand in the editor, saved or not; the list follows as you type. A tag counts as the first word of a comment, followed by a colon in any case (`% TODO: …`, `% Todo: …`, `% TODO(kim): …`), or in capitals and followed by a space (`% XXX check the sign`). A command counts with or without options (`\todo[inline]{…}`); its text is the first line of its first argument, so `\rec{CUT: the second example}{…}` shows *CUT: the second example*. A command being defined (`\newcommand{\fix}…`) is not a note, and nothing inside `verbatim`, a listing or the `comment` environment is one.

Your own note commands, and other tags, go in the Settings window’s Notes section ([[TeXforge → Settings…]]; `notes.commands` and `notes.tags` in the [settings file](#settings)). A project can add its own for everyone who works on it, in its project file ([The project file](#the-project-file)):

```
[notes]
commands = ["fix", "rec"]
tags     = ["CHECK"]
```

## The project file {#the-project-file}

A project’s settings live in a file named `.texforge.toml` at the top of its folder. It is meant to be committed, so that everyone who works on the project gets the same main file, the same engine and the same line breaks. Every key is optional, and a project needs no file at all. [[Project → Project Settings…]] changes the file for you ([Project Settings](#project-settings)), or you can write it by hand.

```
[project]
main   = "thesis.tex"
engine = "pdflatex"

[engines]
"slides.tex"       = "lualatex"
"figures/plot.tex" = "latex"

[wrap]
mode   = "sentence"
column = 80

[build]
bibliography = "biber"
index-style  = "house.ist"

[notes]
commands = ["fix"]
```

| Key | Values | Default | What it does |
| --- | --- | --- | --- |
| `[project] main` | a file name, relative to the folder | found by itself | The document the project opens with ([Getting started](#the-main-file)); another one shown in a tab is typeset in its place. If the file does not exist, a warning says so and the main file is found as if the key were absent. |
| `[project] engine` | `"pdflatex"`, `"lualatex"`, `"xelatex"`, `"latex"`, `"pdftex"`, `"luatex"`, `"xetex"`, `"context"` | `% !TeX program` in the document, else `"pdftex"` for plain TeX, else `"context"` for ConTeXt, else `"xelatex"`, `"lualatex"` or `"latex"` for a preamble that needs it, else `"pdflatex"` | The engine and format for every document of the project without an entry under `[engines]` ([Engines](#which-engines)). |
| `[engines]` | a document’s path, in quotes, `=` one of the engines above | none | A document’s own engine, before `[project] engine` ([One engine per document](#engines-per-document)). |
| `[wrap] mode` | `"fill"`, `"sentence"`, `"soft"` | `"fill"` | Hard wrap, filling lines to the column or one sentence per line, or soft wrap, which puts no line breaks in ([Wrapping: hard or soft](#wrap-modes)). `"off"`, the name soft wrap had before 0.7.2, is read as `"soft"`. |
| `[wrap] column` | a whole number, 1 or more | `80` | The fill column, in characters (wide characters count as two), indentation included: where hard wrap breaks lines, and where soft wrap starts a new row on screen. |
| `[wrap] indent` | a whole number, 0 or more | `2` | Spaces for each level of nesting. `0` leaves existing indentation as it is. |
| `[wrap] brace-indent` | `true`, `false` | `true` | A line that begins inside braces, such as a footnote’s second line, is indented one step for each brace still open ([Lists and indentation](#lists-and-indentation)). |
| `[wrap] item-indent` | `"hanging"`, `"nested"` | `"hanging"` | `\item` at the list’s own level with its text one step in, as AUCTeX does, or one step inside its list. |
| `[wrap] overflow` | `"break"`, `"keep"` | `"break"` | Sentence mode: a sentence longer than the column continues on indented lines, or stays on one line. |
| `[wrap] protect` | a list of environment names | `[]` | More environments never to rewrap ([What is never rewrapped](#never-rewrapped)). |
| `[wrap] abbreviations` | a list of words with their stops, such as `"approx."` | `[]` | More abbreviations whose full stop does not end a sentence. |
| `[build] bibliography` | `"auto"`, `"bibtex"`, `"biber"`, `"none"` | `"auto"` | The bibliography program ([biber](#biber)). |
| `[build] biber` | `"builtin"`, `"native"` | `"builtin"` | Which biber: TeXforge’s own, for biblatex 3.21, or the one installed with TeX Live, for another version of biblatex, which runs only with your permission to run programs ([biber](#biber)). |
| `[build] index-style` | a file name, such as `"house.ist"`, or a path inside the folder | none | The makeindex style for the main index, used in place of one the document gives, looked for in the project, then in the TeX trees ([The index’s style](#index-style)). |
| `[build] shell-escape` | `"off"`, `"restricted"`, `"full"` | `"restricted"` | Which programs a document may run through `\write18`. `"restricted"`: TeX Live’s list of safe programs, those TeXforge has inside the app always, the others with permission to run programs; `"full"`: any command, with that permission ([Shell escape](#shell-escape)). |
| `[notes] tags` | a list of words, such as `["CHECK"]` | `[]` | More comment tags for the Notes panel, added to each person’s own ([Notes](#notes)). |
| `[notes] commands` | a list of command names, such as `["fix"]` | `[]` | The commands the project defines for notes, added to each person’s own ([Notes](#notes)). |

A key or table not in this list is reported in a warning and ignored; so is a value of the wrong kind, and the default is used instead. A file that is not valid TOML is reported with the line of the error, and the defaults are used. A mistake in the file never stops a project from opening.

A change to the file applies as soon as it is saved, whoever saved it. The project’s `[wrap]` settings win over your own wrap settings.

A project file cannot give a project permission to run programs or to read files outside its folder: those are yours to give ([Files outside the project and programs](#permissions)), and a key that tries is ignored, with a warning.

### One engine per document {#engines-per-document}

A project with several documents can typeset each with an engine of its own: a talk with LuaLaTeX beside a paper with pdfLaTeX. Each key under `[engines]` is a document’s path from the project’s folder, with `/` between folders and in quotes, since a file name has a dot (`"slides.tex"`, not `slides.tex`, which TOML reads as a table `slides` with a key `tex`). `./` at the start is allowed, and letters are compared as the Mac’s disk compares them, so `"Slides.tex"` names `slides.tex` too. A key that is not a `.tex` file in the project’s folder (an absolute path, one with `..`), a second key for the same document, and a value that is not an engine are reported in a warning and ignored; so is a key for a file the project does not have.

[[Typeset → Engine]] writes or takes out the entry of the document the window typesets ([Choosing the engine from the menu](#engine-menu)), as Project Settings does.

When you rename a document or a folder of them in the file list, its key in `[engines]` is renamed with it, its value and comment kept, and so is `[project] main` if it names the document ([Renaming, the Trash, new files and folders](#managing-files)). A document moved to the Trash keeps its key, which then names nothing until you take it out. A file renamed in the Finder or another program keeps its old key, which then names nothing.

## Project Settings {#project-settings}

[[Project → Project Settings…]] opens a window of the project’s settings, kept in its `.texforge.toml`: the main document (one of the project’s documents of their own), the engine, each document’s own engine, wrapping, the bibliography program, the index style, shell escape and the Notes panel’s tags and commands, each with what it does. Only a project window has it. As in the Settings window, the sections (Document, Wrapping, Typesetting, Notes, Programs and Files) are listed on the left and the one chosen is shown beside them; [[Project → Wrap → Fill Column…]] opens it at Wrapping, at the fill column. A key the file does not set shows *Not set*, with what applies instead: what TeXforge finds, or your own setting.

![Project Settings](project-settings)

A change applies at once, with nothing to confirm: the window typesets the document and engine chosen. It is written into `.texforge.toml` one line at a time, and everything else in the file stays as it is, its comments and order included; choosing *Not set* takes the line out. A project without the file gets one when a first value is set. A value that is not valid, such as a fill column of 0, is not written, and the window says why. When the file is changed by hand while the window is open, the window shows the change, and **Open .texforge.toml** opens the file in the editor.

Below the project’s engine, each document of the project has an engine of its own to choose, written under `[engines]`. Its first choice, *As the project*, takes the document’s entry out, and says what applies instead. A project with more than six documents lists only those with an entry; **Add a file…** gives another document a row, and nothing is written until you choose its engine.

Shell escape set to *Full* is what the project asks for, written in its file like any other setting; it gives nothing by itself, and nor does **Biber** set to *Installed on this computer*. Full shell escape, like the installed biber, runs programs on your computer, which only a project you have allowed may do ([Programs](#programs)). Until you allow it, the project is typeset with restricted shell escape, and the window says so, with **Allow Programs…** beside it.

The last section, Programs and Files, shows what the project may run and read. Whether it may run programs is yours to decide, never the project file’s: **Allow Programs…** asks TeXforge’s own question, the same as [[Project → Allow Programs for This Project…]], and nothing is allowed unless you answer **Allow**; **Stop Allowing Programs** takes the permission back. Whether the project may read files outside its folder is your own setting `outsideFiles`, shown here and changed in [[TeXforge → Settings…]] ([Files outside the project and programs](#permissions)).
