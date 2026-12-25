# Troubleshooting

## Common questions {#common-questions}

**The status bar says *No TeX installation found*.** TeXforge needs a TeX installation: on a Mac, install [MacTeX](https://www.tug.org/mactex/); on Windows, MiKTeX or TeX Live; on Linux, TeX Live ([What you need](#what-you-need)). Then open the project again.

**A package is missing.** The missing file is named in Problems. Install the package with TeX Live’s own manager (`tlmgr`, or TeX Live Utility on a Mac), then choose [[Typeset → Typeset from Scratch]], which looks at your TeX Live again. With MiKTeX, the notice offers to install it for you ([What you need](#what-you-need)).

**Problems says a file “could not be read”.** The file is there, but its contents could not be had: its permissions do not let you read it, macOS keeps TeXforge out of the folder it is in, or a cloud service (iCloud Drive, Dropbox, OneDrive and the like) keeps it online and has not put it on this Mac. The problem says which, at the line that reads the file, and what to do. Meanwhile the document is typeset as if the file were empty, and a picture stops the run. Once the file can be read, the document is typeset again by itself. A file kept online is asked for in the background, without holding up typing, and the document is typeset again when it has come. A file of your TeX installation is read again after [[Typeset → Typeset from Scratch]].

**The run stops with “LuaTeX is required to compile this document”.** The document, or a package it loads, uses iftex’s `\RequireLuaTeX` (or `\RequireXeTeX`, `\RequireTUTeX`), which stops any other engine on purpose; no file is missing. When TeXforge chose the engine itself, it typesets the document again with the one asked for, and a notice says so ([Choosing the engine from the menu](#engine-menu)); otherwise choose it in [[Typeset → Engine]]. `\RequireLuaHBTeX` asks for LuaLaTeX with HarfBuzz, which is TeXforge’s LuaLaTeX.

**The preview looks out of date, or something seems stuck.** [[Typeset → Typeset from Scratch]] throws away everything typeset so far and starts again, keeping your text.

**Citations show as their keys with biblatex.** Problems says why. If it names biblatex 3.21, the document’s biblatex is a version TeXforge’s own biber does not read: update biblatex, or set the project to use the biber installed with TeX Live ([biber](#biber)). The installed biber runs only in a project you have allowed to run programs: use the notice’s **Allow for This Project…**, or [[Project → Allow Programs for This Project…]] ([Programs](#programs)).

**A reference shows `??` for a while.** A new label or citation is resolved on the page you are typing within a fraction of a second; some changes, such as removing a citation or one with biblatex, wait for the next pass. The status bar says *Up to date* when everything has settled.

**A file outside the project is not found.** If you have set `"outsideFiles": "ask"`, allow it from the notice that names it ([Confining projects](#confining-projects)).

**My paragraph is broken into many numbered lines.** That is hard wrap: TeXforge puts real line breaks into the file as you type, so that lines end before the fill column, and each line has its own number in the gutter. TeX joins the lines again, so the typeset text is the same. To keep each paragraph on one line, as most other editors do, choose soft wrap: [[Project → Wrap → Soft Wrap]] for the project, or *Wrapping* in Settings for every project ([Wrapping: hard or soft](#wrap-modes)). [[Edit → Unwrap Paragraphs]] joins lines already broken.

**Hard wrap does nothing in a file.** The editor’s header says why: the project may use soft wrap, or the file is one hard wrap leaves alone and the header says *paused* ([Files that are left alone](#files-left-alone)).

**A line I broke on purpose was joined to the next.** Mark the break with [[Edit → Keep Line Break]] ([Kept line breaks](#kept-line-breaks)).

**A key does nothing.** Commands that insert act only while the editor has the keyboard. If you gave a command a key that is taken, the Keyboard Shortcuts page says so.

**The preview does not follow the cursor on a long line.** Matching is by line: a source line that runs across a page break is shown on its first page. Hard wrap avoids this.

**LuaLaTeX says a font cannot be found.** Fonts are found by the names the font gives itself, which Font Book shows: the family (*Helvetica Neue*), the full name (*Helvetica Neue Bold*) or the PostScript name (*HelveticaNeue-Bold*). A font you have just installed is found after [[Typeset → Typeset from Scratch]], or when the project is opened again ([LuaLaTeX](#lualatex)).

**XeLaTeX says a font cannot be found.** XeLaTeX finds fonts by the same names as LuaLaTeX, among the OpenType and TrueType fonts of your TeX trees and your Mac; a Type 1 font cannot be named. A font you have just installed is found after [[Typeset → Typeset from Scratch]], or when the project is opened again ([XeLaTeX](#xelatex)).

**A font “exists only as Metafont source”.** A few fonts, such as `bbm` (blackboard bold), `eiad`, some Computer Modern extras and the LH Cyrillic fonts, come in TeX Live only as Metafont programs. When a document needs one, TeXforge makes its bitmaps (PK files), or its metrics (a TFM file), with its own copy of Metafont, as TeX Live’s `mktexpk` and `mktextfm` would: the status bar says so (for instance “Making the font bbm10 (Metafont)” when you point at it while TeX runs), as does the preview while it has no page yet, and typesetting goes on from where the font was needed. What it makes is kept in TeXforge’s data folder (on a Mac, `~/Library/Application Support/TeXforge/texmf-var/fonts`), so each font is made once; one that TeX Live has already made in its own font cache is used from there. If Metafont cannot make a font, Problems says so, with Metafont’s reason and the end of its output. Typesetting the document once with TeX Live itself, for instance `pdflatex main.tex` in Terminal in the project’s folder, shows whether TeX Live’s own Metafont can; TeXforge finds what that makes at its next run.

**An error with `minted`.** minted needs shell escape: check that `shell-escape` in `.texforge.toml` is not `"off"`. A language TeXforge does not know is typeset without colour, with a warning in Problems ([Code listings](#code-listings)).

**Download and Open says the new version “was not opened”.** The notice says which check the download failed, and the file is deleted ([Download and Open](#download-and-open)). *No disk image for this Mac*, or *no checksum*: the release lacks what TeXforge needs to download it safely; use **Open Release Page** and download it yourself. *Not the size* or *checksum*: the download was damaged or changed on the way; try again later. *Not accepted as notarised* or *not signed by the developer who signed this copy*: the file is not the one released by TeXforge’s developer; do not use it, and please report it ([Reporting a problem](#reporting-a-problem)). *The connection failed* or *stopped*: try again when your connection is back. A disk image that was checked but could not be opened is kept: **Show in Finder** shows it, and you can open it yourself.

**A TikZ figure is not saved in the project folder.** TeXforge saves a figure only where there is no file yet, or over a file it saved itself. A file it did not make, such as a figure `pdflatex` made earlier, stays as it is, and Problems names it: delete it once, and from then on TeXforge keeps it up to date. The folder TikZ’s `prefix` names must exist; TeXforge does not make it, and does not save into a folder that is hidden or leads out of the project ([TikZ figures](#tikz-figures)).

**No output from a package that runs programs.** A program installed on your computer runs only in a project you have allowed to run programs, and a command of the document’s own only with `shell-escape = "full"` ([Shell escape](#shell-escape)). A program gets only the project files its command names. pythontex is not run at all: it runs between typesetting runs, and TeXforge runs only BibTeX, biber, CSL and makeindex there.

## What is not supported yet {#not-yet}

- Links from one page to another in the preview of a DVI document ([DVI documents and PSTricks](#dvi)).
- pythontex, and other programs that are run between typesetting runs, apart from BibTeX, biber, CSL and makeindex.
- Indexes made with xindy.
- Installing a missing package of TeX Live from inside TeXforge (MiKTeX’s are installed with one click).
- A document that sets `\mag` gets wrong positions for links and for following the cursor.
- The definition shown over a command does not say where it was made (its file and line). A command defined after `\begin{document}` is offered without its arguments.

## Windows and Linux {#windows-linux}

The Windows and Linux builds are made and checked on a Mac. The Windows build has been tried on Windows 11 on Arm with MiKTeX 25.12, in a virtual machine. The Linux builds have been tried on Ubuntu 22.04 and 24.04 (x64 and arm64) under a virtual display, with the distribution’s TeX Live and with TeX Live 2025, and on Ubuntu 26.04 on Arm in a virtual machine, with its TeX Live 2025. In those trials the test documents’ pages were the same as the distribution’s own programs make. What follows is what is known; please report anything else ([Reporting a problem](#reporting-a-problem)).

**Windows:**

- The installer is not signed, so Windows warns that it is from an unknown publisher (*Windows protected your PC*). *More info*, then *Run anyway*, installs it for you alone, without asking for an administrator. The zip holds the same program, to run from any folder.
- Programs installed on your computer are not run, whatever you allow: the biber installed with TeX Live (a project set to use it gets TeXforge’s own), and the commands of `shell-escape = "full"` (the project is typeset with `"restricted"`). BibTeX, biber, CSL, makeindex, kpsewhich, latexminted, EPS figures (`repstopdf`), `extractbb` and TikZ’s figures work, since TeXforge runs them itself. The one program run there is MiKTeX’s own package installer, when you click **Install *package* with MiKTeX** ([What you need](#what-you-need)).
- A document reads files in its project folder and in TeX Live or MiKTeX, but not other files by a full path such as `C:\Users\…\refs.bib`: copy them into the project.
- PostScript figures, and other documents that go through dvips, may fail.
- TeXforge does not make itself the program for `.tex` files. Use *Open with* on a `.tex` file, or open its folder from TeXforge.
- Settings are in `%APPDATA%\TeXforge`; formats, caches and the last session’s pages in `%LOCALAPPDATA%\TeXforge`, which can be deleted.
- An AI assistant can connect to the window only while both of those folders are inside your user profile, as they are unless moved or redirected ([An assistant in the window](#ai-assistant-window)).

**Linux:**

- The `.deb` is the package to use on Ubuntu and Debian. The AppImage does not start where the system does not let programs make user namespaces (Ubuntu 24.04 and later): TeXforge does not run without Chromium’s sandbox. The `.deb` installs a profile that allows it. The `.tar.gz` needs user namespaces too.
- TeX Live from its own installer, or from the distribution’s packages (`texlive-full`, or a smaller set with `texlive-latex-extra`), is found by itself.
- **Which TeX Live.** TeXforge’s engines are TeX Live 2025’s; LaTeX’s packages and fonts come from your TeX Live. Tried on Linux: TeX Live 2025 from its installer, and Ubuntu’s TeX Live 2021 (Ubuntu 22.04) and 2023 (Ubuntu 24.04). pdfLaTeX works with all of them, BibTeX and makeindex too. XeLaTeX needs TeX Live 2022 or later; with TeX Live 2021 it works only with `shell-escape = "off"` ([Shell escape](#shell-escape)), and otherwise stops with a message saying so. LuaLaTeX needs TeX Live 2024 or later: an older luaotfload finds no fonts under TeXforge’s LuaTeX, and the problems list says so.
- The installed biber and `shell-escape = "full"` work in a project you allow to run programs, as on a Mac.
- Settings are in `~/.config/TeXforge`; formats, caches and the last session’s pages in `~/.local/share/texforge`, which can be deleted.

## Reporting a problem {#reporting-a-problem}

A good report says what you did, what you expected and what happened, and comes with a small made-up document that shows it.

[[Help → Report a Problem…]] gathers the rest and shows you all of it before anything leaves your computer: TeXforge’s version, your system, the TeX installation it found, the engine and where that choice came from, shell escape, and the messages of the errors shown in the window you chose it in. Write what happened, change or remove anything you like, then:

- **Copy** puts the whole report on the clipboard, to paste into an issue, an e-mail or wherever you were asked to send it.
- **Open in GitHub** opens a new issue on TeXforge’s GitHub page in your browser, with the title and the report filled in. Nothing is sent until you submit it there. A link has a length limit: if the report is too long for it, the details are shortened at the end and say so, never your own words; **Copy** still gives the whole report.

The report leaves out your document’s text and the log, which quotes it. Your home folder is written `~`, and the project folder’s name and the names of its files are replaced by `<project>` and `<file 1>`, `<file 2>`… unless you tick **Include the project’s folder and file names**. The window keeps what you have written until you close it; choosing the command again brings it to the front as it is.

If a log helps, the Log panel’s **Save Log As…** saves it to attach yourself: read it first, since it quotes lines of your document. The session inspector ([[View → Session Inspector]]) shows what the engine did.
