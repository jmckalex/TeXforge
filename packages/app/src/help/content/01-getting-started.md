# Getting started

TeXforge is an editor for TeX and LaTeX with a preview that follows the text as you type. The pages are made by real TeX engines (pdfTeX, LuaTeX and XeTeX from TeX Live), which TeXforge carries with it. After each keystroke the engine goes back to a point just before the change and runs on from there, so the preview shows what a full run on the command line would make, a moment after you type.

This help describes the version you are running. Keys are given as they are on a Mac; the tables in [Keyboard shortcuts](#shortcuts) show the keys of the system you are using.

## What you need {#what-you-need}

- **A TeX installation.** TeXforge reads LaTeX’s packages and fonts from it, and brings no TeX tree of its own. On a Mac, [MacTeX](https://www.tug.org/mactex/) installs TeX Live. On Windows, either [MiKTeX](https://miktex.org/download) or [TeX Live](https://www.tug.org/texlive/) (in `C:\texlive\2025`, where TeXforge looks); with both, TeX Live is used. On Linux, your distribution’s TeX Live packages, or TeX Live’s own installer (`/usr/local/texlive/2025`). Without one, typesetting stops and the Problems list says what to install.
- **MiKTeX’s packages.** A basic MiKTeX installs most packages only when a document first asks for one, and TeXforge’s typesetting does not set that off. When a document needs a package MiKTeX has not installed, typesetting stops, the problem names the package, and a notice offers **Install *package* with MiKTeX**. Nothing is installed until you click it. MiKTeX then installs the package for your account only (no administrator rights needed), and the document is typeset again. If MiKTeX refuses, the notice says why in MiKTeX’s words; you can always install packages in MiKTeX Console instead.
- **On Windows or Linux:** those builds are new. The Windows one has been tried on Windows 11 on Arm with MiKTeX, in a virtual machine; the Linux ones on Ubuntu 22.04 and 24.04 under a virtual display, and on Ubuntu 26.04 on Arm in a virtual machine. See [Windows and Linux](#windows-linux) for what to expect.
- Nothing else. TeXforge finds TeX Live’s files the way TeX Live’s own programs do, and runs its own builds of the engines, BibTeX and makeindex.

## Opening a project {#opening-a-project}

A project is a folder. Choose [[File → Open Folder…]] and pick the folder that holds your document. TeXforge reads the project’s settings, finds the main file and the engine, and starts typesetting at once.

- [[File → Open File…]] opens a file in the window of the project that holds it, or opens the file’s folder as a project.
- [[File → New File…]] makes an empty file and opens it in the same way. You name it in a panel that starts in the project’s folder (in a window with no project, in Documents); `untitled.tex` is suggested. A file that is there already is opened as it is, never replaced, even if the panel asks whether to replace it.
- [[File → Open Recent]] lists the folders you have opened. [[File → Open Recent → Clear Menu]] empties it.
- Each project has a window of its own. [[File → New Window]] opens an empty one.
- A folder or a `.tex` file dropped on TeXforge’s icon in the Dock is opened too; a file opens its folder as a project.

LaTeX has to be prepared from your TeX Live’s files before its first use, which takes about five seconds. TeXforge does this by itself as soon as it starts, and then, in the background, does the same for LuaLaTeX (with its fonts), XeLaTeX and DVI output, so usually all is ready before you open a document. A document opened sooner waits: the preview and the status bar say *Preparing LaTeX for its first use* and count the seconds ([Before the first page](#before-the-first-page)). This happens once for each TeX installation, and again after an update of TeX Live or of TeXforge’s engines. LuaLaTeX takes longer the first time, because its fonts are prepared too ([Engines](#engines)).

## The main file {#the-main-file}

The main file is the document TeX is run on when the project opens. You need not name it: TeXforge looks in this order and takes the first answer.

1. The file named by `main` in the `[project]` table of `.texforge.toml` ([The project file](#the-project-file)).
2. The document you had on screen when you last closed the project.
3. A line such as `% !TeX root = ../thesis.tex` near the top of a file, as other TeX editors write it. If files name different roots, the one named most often wins, with a warning.
4. A document of its own (below). If there are several, the one named after the folder, then `main.tex`, then the one nearest the top of the folder.
5. Failing those, a `.tex` file chosen in the same way, with a warning.

A project with no `.tex` file opens for editing, with no preview. Naming the main file and the engine in `.texforge.toml` settles both for everyone who works on the project:

```
[project]
main   = "thesis.tex"
engine = "pdflatex"
```

### More than one document {#several-documents}

A folder can hold several documents: a paper and its slides, a letter, a test file, a figure made with the standalone class. Open another one in a tab, from the file list or with [[File → Open File…]], and TeXforge typesets it and shows it in the preview. Show the first one’s tab again and it comes back. The **main** badge in the file list marks the document being typeset, and the engine in the status bar names it when you point at it.

A file that is part of a document, such as a chapter, a file of macros or a `.bib` file, opens in a tab and leaves the preview as it is. If it has a `% !TeX root` line, the document that line names is typeset.

A MetaPost file (`.mp`), a Metafont file (`.mf`) or a PostScript file (`.ps`, `.eps`) is drawn in the preview while its tab is shown, and the document comes back, as it was left, with a tab that is not one ([MetaPost and PostScript files](#graphics-files)).

TeXforge decides from a file’s text whether it is a document of its own:

- It has `\documentclass` before `\begin{document}`, with no heading or environment before the class. Comments don’t count, and neither does verbatim material such as `lstlisting` or `minted`, so a chapter that shows a whole document in a listing stays a chapter.
- It brings its preamble in with `\input` before `\begin{document}`, and ends with `\end{document}`.
- It is plain TeX ending with `\bye`.

A new file becomes a document as soon as you have typed its `\documentclass` and `\begin{document}`. The first time a document is shown, it is typeset from the beginning; after that, its typesetting is saved, and it comes back live when it is shown or opened again ([Saved typesetting](#saved-typesetting)).

Changing back to a document shown before is immediate: each window keeps the last four documents it has shown, with their pages, problems, outline and logs, as they were left. Edits made meanwhile to a file a hidden document uses, such as a shared preamble or a `.bib` file, reach it when it is shown again, and it is typeset again from the first change. A fifth document takes the place of the one shown least recently; its typesetting is saved as it goes, and read back if you go back to it.

A kept document holds memory: about 200 to 300 MB for a pdfLaTeX document, and around 1 GB for a LuaLaTeX one with large OpenType fonts. So TeXforge also limits the memory of all windows’ kept documents together, to a quarter of the computer’s memory (at least 1 GB, at most 8 GB). When they pass it, hidden documents are let go, the one shown least recently first, in any window, each saving its typesetting as it goes, to be read back if you go back to it. The document a window shows is never let go.

### A document in a subfolder {#subfolder-documents}

A document in a subfolder, say `papers/one/main.tex` in a folder of many papers, is typeset as if you had opened `papers/one`. The names it gives are looked up from its own folder, as when LaTeX is run there, and as latexmk `-cd` and Overleaf look them up: `\input{sections/intro}`, `\includegraphics{figure}`, `\bibliography{refs}`, `\addbibresource{refs.bib}`, and a `.cls`, `.sty` or `.bst` file beside it. Files elsewhere in the project are named from there too, such as `\bibliography{../../shared/refs}`. A name given from the project’s folder, such as `\input{papers/one/sections/intro}`, is found as well, after the document’s own folder.

The window still shows the folder you opened: the file list, the tabs, Problems and the Outline name files from it. Completion writes file names from the document’s folder. The document may read everything in the folder you opened, also when **Files outside a project** is set to **Only those you allow**. An edit to a file outside the document’s folder, a shared file of macros say, reaches the pages when the file is saved, by itself after a pause in typing unless you have turned that off ([Saving](#saving)). The project’s settings (`.texforge.toml` at the top of the folder) apply to every document in it; a `.texforge.toml` in a subfolder is not read.

## The engine {#choosing-the-engine}

The engine is the document’s own entry under `[engines]` in `.texforge.toml`, else `engine` there for the whole project, else a line `% !TeX program = xelatex` (or `lualatex`, `latex`, or `% !TeX TS-program`) near the top of the document, else pdfTeX for a document in plain TeX (one that ends with `\bye`), or plain LuaTeX for one that uses `\directlua` or loads luaotfload ([Plain TeX](#plain-tex)), else XeLaTeX for a document whose preamble loads a package only XeLaTeX has, such as xeCJK or bidi, else LuaLaTeX for one whose preamble loads a package that needs XeLaTeX or LuaLaTeX, such as fontspec, polyglossia or unicode-math, else LaTeX (dvips) for one whose preamble loads PSTricks, else pdfLaTeX. [Engines](#engines) says what each engine supports.

The status bar shows the engine; its tooltip says where the choice came from, such as *from fontspec in the preamble*. [[Typeset → Engine]] gives the document shown an engine of its own, or takes it away ([Choosing the engine from the menu](#engine-menu)).

Anything TeXforge had to guess, and any setting it could not use, is reported as a warning when the project opens.

## Saving {#saving}

You never need to save to see a change: everything you type reaches the engine at once, saved or not.

- [[File → Save]] writes the file in the editor; [[File → Save All]] writes every changed file.
- [[File → Save As…]] writes the file on screen to a new file, which you name in a panel that starts beside it. The tab then has the new file, and the old one stays on disk as it was last saved: changes not yet saved go to the new file only. If the preview showed that file (the document being typeset, or a graphics file drawn), it shows the new one, typeset under its own name, with its own PDF. Lines such as `\input` or `\include` that name the old file are not changed, so they still read it. A name open in another tab is refused (close that tab first). Saved outside the project’s folder, the new file opens as its own project, in a window of its own, as [[File → Open File…]] opens a file, and the window you were in keeps the old file as it was last saved. Either way, the new file’s project goes to the top of [[File → Open Recent]].
- [[File → Save Automatically]] saves [[File → Save Automatically → After a Pause in Typing]] (the default), [[File → Save Automatically → When the Window Loses Focus]], or [[File → Save Automatically → Never]].
- Closing a window or quitting with unsaved changes asks first.

Saving is careful with your files:

- **Saves are atomic.** The new text is written to a temporary file, which then replaces the old one, so a crash cannot leave a half-written file.
- **Encodings are kept.** UTF-8, with or without a byte-order mark, and UTF-16 with a byte-order mark are read and written as they are. Any other file is read as ISO-8859-1, which keeps every byte. If you type a character the file’s encoding cannot hold, the save fails and names the line.
- **Line endings are kept.** A file with LF or CRLF line endings keeps them. A file that mixes them is saved with the one it uses most, and the editor says so when it opens the file.
- **Other programs’ changes are noticed.** When another program changes an open file (a `git checkout`, say), TeXforge reloads it if you have no unsaved changes to it, and offers *Keep Mine* or *Load from Disk* if you have. If the file changed on disk since TeXforge read it, saving stops and asks rather than overwriting the other change. A file that is not open, such as a `.bib` or a figure, is read again when it changes, and the pages are brought up to date ([Multi-file documents](#multi-file-documents)).

TeXforge writes into the project only the files you save, a setting you change from the Project menu (into `.texforge.toml`), an exported PDF, a picture you paste, and replacements made by Find in Project. The `.aux`, `.log`, `.toc` and other files TeX makes are kept in memory or in TeXforge’s own data folder, so a project kept in git needs nothing added to `.gitignore`.

## Exporting a PDF {#exporting-a-pdf}

[[File → Export PDF…]] writes the whole document to a PDF file where you choose, by default beside the main file, and offers to show it in the Finder. It typesets the text as it stands in the editor, saved or not, in a separate clean run with TeXforge’s own pdfTeX or LuaTeX, with fonts subset as on the command line. You can keep typing while it runs. The **Export** button at the right of the toolbar does the same.

## When something goes wrong {#when-something-goes-wrong}

- **TeX reports an error.** The error is marked on its line and listed in the side bar’s Problems tab. TeX carries on, as in its non-stop mode, and the preview shows what it could make of the text. Fix the text and the pages follow. See [Errors and the log](#problems).
- **The run stops.** Some errors end the run, such as a missing `\end{document}` or an `\input` of a file that does not exist. The status bar gives the engine’s message, the preview keeps the pages it had, and the first page the run could not replace carries a red badge. If there was no page yet, the preview gives the message, with **Show Problems** and **Show Log**. The next edit starts again.
- **The document loops.** An endless macro expansion is stopped after about five seconds without progress, and a main loop that neither reads nor makes a page after about thirty.
- **The engine crashes.** It runs in a process of its own. If it crashes, it is restarted and the project reopened; the editor keeps every character you typed.
