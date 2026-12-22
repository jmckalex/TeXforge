# Typesetting and engines

TeXforge typesets with real TeX engines from TeX Live, built for WebAssembly and changed only where they must pause, keep checkpoints and hand over pages. This section says how a document is typeset, which engines there are, and how they differ from the ones on your command line.

## How a document is typeset {#how-it-is-typeset}

You do not start a build: the document is typeset when the project opens and again after every change, in any file of the project, saved or not.

- The engine keeps checkpoints as it runs. After a change it goes back to the latest checkpoint before the first place the change makes a difference and runs on from there. Editing chapter 7 of a book does not typeset chapters 1 to 6 again.
- Passes, BibTeX, biber, CSL and makeindex run when they are needed, as latexmk would run them, and only the part of the document that read what they wrote is typeset again ([Bibliographies and indexes](#bibliographies)).
- Files the document reads, in the project or outside it, are watched: when another program changes one, such as a `.bib` your reference manager exports, the pages are brought up to date ([Multi-file documents](#multi-file-documents)).
- Images are included as usual: JPEG, PNG and PDF figures. When a figure is made again on disk, by a plotting script say, the document is typeset again from the page where it appears.

[[Typeset → Typeset from Scratch]] throws away everything typeset so far (checkpoints, the `.aux`, `.toc`, `.bbl` and other files TeX wrote) and starts again from the first line, with the text as it stands in the editor. It also looks at your TeX Live again, so a package you have just installed is found. The prepared format and font caches are kept.

## Which engines {#which-engines}

| Engine | Support |
| --- | --- |
| pdfLaTeX | The default. pdfTeX with the LaTeX format. |
| pdfTeX (plain) | The same engine with the plain TeX format. It can be chosen, but has been tested much less than pdfLaTeX. |
| LuaLaTeX | Typeset live, with HarfBuzz, as TeX Live’s `lualatex`; slower than pdfLaTeX on a page that changes fonts ([below](#lualatex)). |
| LuaTeX (plain) | Typeset live, as TeX Live’s `luatex`: plain TeX with Lua, and OpenType fonts once the document loads luaotfload ([below](#plain-tex)). |
| XeLaTeX | Typeset live ([below](#xelatex)). |
| XeTeX (plain) | The same engine with the plain TeX format. |
| LaTeX (dvips) | pdfTeX writing DVI, as TeX Live’s `latex`, its pages made into PDF by dvips and Ghostscript: for PSTricks and other documents written for DVI ([below](#dvi)). |
| ConTeXt (LMTX) | Typeset live, as TeX Live’s `context`, pass after pass until its `.tuc` settles ([ConTeXt](#context)). |

Each document of a project is typeset with its own engine, the first of these that says one ([Getting started](#choosing-the-engine)):

1. the document’s own entry in the `[engines]` table of `.texforge.toml`, such as `"slides.tex" = "lualatex"` ([The project file](#the-project-file));
2. `engine` under `[project]` in `.texforge.toml`, for every document of the project;
3. a `% !TeX program = …` line in the document;
4. what the document needs: pdfTeX for plain TeX, or plain LuaTeX for plain TeX that uses Lua ([Plain TeX](#plain-tex)), ConTeXt for a file with `\starttext`, `\startcomponent` or `\startproduct` and no `\documentclass`, XeLaTeX or LuaLaTeX for LaTeX whose preamble, or a class or package it loads, needs one of them, LaTeX (dvips) for LaTeX whose preamble loads PSTricks;
5. pdfLaTeX.

An engine in `.texforge.toml` is one of `"pdflatex"`, `"lualatex"`, `"xelatex"`, `"latex"`, `"pdftex"`, `"luatex"`, `"xetex"` or `"context"`. Both can be set in [[Project → Project Settings…]]. The status bar’s tooltip says which of these chose the engine.

### Choosing the engine from the menu {#engine-menu}

[[Typeset → Engine]] sets the engine of the document the window typesets, the one the status bar names. Its first item, *Automatic*, means the document has no engine of its own, and says what it is typeset with instead and why, such as *Automatic: pdfLaTeX*, *Automatic: XeLaTeX, from % !TeX program*, *Automatic: LuaLaTeX, for luacas* or *Automatic: LuaLaTeX, the project’s engine*. Below it are the engines: pdfLaTeX, LuaLaTeX, XeLaTeX and LaTeX (dvips), then the plain TeX ones, then ConTeXt (LMTX). The item checked is the one that applies to the document shown, and it follows when you show another document or go to another window.

Choosing an engine, such as [[Typeset → Engine → XeLaTeX]], writes the document’s entry under `[engines]` in `.texforge.toml` (rule 1 above), as Project Settings does: the one line, everything else in the file as it was, and the file made if the project has none. The document is typeset again with that engine at once. Choosing *Automatic* takes the entry out again, so a choice is undone by choosing what was checked before. Project Settings, if it is open, shows the change. The items have no keys, but you can give one a key ([Keyboard shortcuts](#shortcuts)), and [the command palette](#the-command-palette) lists them.

With no engine in `.texforge.toml` and no program line, these packages in the preamble mean LuaLaTeX, since pdfLaTeX stops at them: fontspec, polyglossia, unicode-math, fontsetup and realscripts, which need XeLaTeX or LuaLaTeX; and luacode, lua-ul, luacolor, luamplib, luaotfload, luatexbase, emoji and the luatexja packages, which need LuaLaTeX. So does iftex’s `\RequireLuaTeX`. xeCJK, bidi, xepersian, mathspec, ucharclasses, xunicode and xltxtra, which need XeLaTeX, mean XeLaTeX, as do iftex’s `\RequireXeTeX` and a `\XeTeX…` command such as `\XeTeXlinebreaklocale` ([XeLaTeX](#xelatex)). A package loaded between a test of the engine and its `\fi` (`\iftutex`, `\ifxetex`, `\ifPDFTeX` and the like) does not count: such a preamble was written to run under pdfLaTeX too. pstricks, pstricks-add and the `pst-` packages mean LaTeX (dvips), since their pictures are PostScript ([DVI documents and PSTricks](#dvi)), unless the preamble also loads pst-pdf or auto-pst-pdf, which are written to make them work under pdfLaTeX. Only the document’s own preamble is read, not a file it brings in with `\input`.

The class and the packages the preamble loads are read too, from the project’s folder or your TeX trees, as TeX finds them, and so are the packages they load in turn, three files deep. One that needs LuaLaTeX or XeLaTeX chooses it, and *Automatic* names the class or package of your preamble it comes through: *Automatic: LuaLaTeX, for luacas* when luacas stops under any engine but LuaTeX, *Automatic: XeLaTeX, for bjfuthesis* for a class that requires XeLaTeX. A file counts when, outside any test of the engine, it loads one of the packages above, uses `\directlua`, says `\RequireLuaTeX` or `\RequireXeTeX`, uses a XeTeX primitive such as `\XeTeXinterchartoks`, or stops with an error under a test of the engine on any other engine (`\ifluatex … \else \PackageError…`). XeLaTeX wins if anything needs it. What a file does only inside a command, an option or another test is not counted, since it may never run. Each file is read once and read again only when it changes, so this costs nothing noticeable when a document opens.

Some needs show only when the document runs: a package that loads fontspec at `\begin{document}`, or a command that calls `\directlua` when it is used. When pdfLaTeX (or LaTeX on the dvips route), chosen as above, stops with one of these messages, TeXforge typesets the document again with the engine asked for, once, and a notice says why; *Automatic* then says *from the last run*:

- fontspec’s “The fontspec package requires either XeTeX or LuaTeX”;
- “LuaTeX is required for this package” (luacode and others), “This package requires LuaTeX”, “LuaLaTeX required”, “Not running under LuaLaTeX”;
- “XeLaTeX is required to compile this document”;
- iftex’s `\RequireLuaTeX`, `\RequireXeTeX` and `\RequireTUTeX` (“… is required to compile this document”, in the log);
- an undefined `\directlua`, or an undefined XeTeX primitive such as `\XeTeXinterchartoks`.

This never happens to an engine set in `.texforge.toml`, by [[Typeset → Engine]] or by a `% !TeX program` line: that engine is kept, whatever it stops on.

TeXforge remembers the switch, so the document starts with that engine the next time it is opened, in this window or another, and the menu says **Automatic: LuaLaTeX, for luacas, from the last run**. It remembers it in its own settings, not in your project: `.texforge.toml` is not written. The switch is forgotten when:

- you choose an engine for the document, in [[Typeset → Engine]], in Project Settings or with a `% !TeX program` line. Choosing **Automatic** after that starts with pdfLaTeX again;
- the document's preamble now asks for the engine itself;
- the preamble is not as it was when the run asked, the next time the document is opened. A package added, taken out or commented out counts; comments, blank lines and the text after `\begin{document}` do not. TeXforge tries pdfLaTeX again, and switches again if the document still needs it.

To keep an engine for good, choose it in [[Typeset → Engine]].

## The format {#the-format}

The first time it is needed, TeXforge builds the LaTeX format itself from your TeX Live’s sources. That takes about five seconds; the preview and the status bar say *Preparing LaTeX for its first use*. The result is kept, and built again only when TeX Live or TeXforge’s engines change.

## How the preview’s pages differ from a PDF file {#preview-differences}

The pages are the same as TeX Live’s, page for page. A few things differ inside, all on purpose:

- **Fonts are written whole** the first time they are used, where pdfTeX normally includes only the characters used. That is what lets a page be drawn at once, without waiting for the end of the document. An exported PDF has subset fonts, as usual.
- **Object numbers differ**, because fonts are written at first use. Only a document that prints them, with `\pdflastobj` and its relatives, can tell.
- **Some resources arrive late:** pages that use pgf’s and TikZ’s transparency or patterns are provisional until `\end{document}` ([The preview](#what-the-pages-show)).

[[File → Export PDF…]] runs the engine in its ordinary mode, in a clean run of its own beside the live one, so the exported file is what TeX Live’s engine would write.

## LuaLaTeX {#lualatex}

A project is typeset with LuaLaTeX when its `.texforge.toml` says `engine = "lualatex"`, or its main file has a line `% !TeX program = lualatex` near the top, or its preamble loads a package that needs it, such as fontspec ([above](#which-engines)). What you will notice:

- **The first open can be slow, once.** LuaLaTeX needs its format, a database of the names of the fonts in your TeX trees and on your Mac, and a cache for each font face. TeXforge makes the format, the database and Latin Modern’s caches by itself, in the background, soon after it first starts ([Before the first page](#before-the-first-page)), so they are usually ready before you need them. A LuaLaTeX document opened before then waits for them, 10 to 30 seconds (the preview and the status bar say *Preparing LuaLaTeX’s fonts* and count the seconds); other windows go on typesetting meanwhile. They are kept, so later opens are quick. TeXforge keeps its own caches: your own luaotfload cache is neither used nor changed.
- **Typing can be slower** than under pdfLaTeX. Usually a key reaches the page about as quickly, in a few hundredths of a second; on a page that changes fonts after the place you type, with fontspec’s `\addfontfeatures` or a face used there for the first time, it takes about a tenth of a second, and up to two tenths for the first keys typed after moving there.
- **A font face used for the first time** costs up to about a second while its cache is built (a few seconds for a large Chinese, Japanese or Korean font, or an emoji font). When other TeXforge windows are open, the cache is built aside so that they go on typesetting, and the window that needs it waits about half a second longer; alone, the window builds it itself.
- **HarfBuzz.** The engine is LuaHBTeX, as TeX Live’s `lualatex` is: fontspec’s `Renderer=HarfBuzz` shapes the text with HarfBuzz, as on the command line. Use it for scripts that need it, such as Arabic and the Indic scripts (`\setmainfont{Amiri}[Renderer=HarfBuzz, Script=Arabic]`). Without it, fonts are shaped by luaotfload’s own shaper, as in TeX Live.
- **Your Mac’s fonts are found by name**, as with TeX Live’s `lualatex`: by family name (`\setmainfont{Helvetica Neue}`), full name or PostScript name, collections (`.ttc`) included. They are the fonts in `~/Library/Fonts`, `/Library/Fonts` and `/System/Library/Fonts`, and those macOS has downloaded; a font Font Book lists as available for download must be downloaded first.
- **A font installed or removed** is noticed the next time a LuaLaTeX project is opened, or at [[Typeset → Typeset from Scratch]]: the status bar says *Your fonts have changed*, and the database is brought up to date in a few seconds; other windows go on typesetting meanwhile. A project already open keeps the fonts it had until then.
- **An endless Lua loop** is stopped after about five seconds, during which TeXforge does not respond. An endless MetaPost loop, through luamplib, is not stopped at all.
- A `luaotfload.conf` in the project takes precedence over TeXforge’s, as on the command line.
- **TeX Live 2024 or later.** The engine is TeX Live 2025’s LuaHBTeX, and the luaotfload of TeX Live 2023 and earlier finds no fonts under it: the problems list says *LuaLaTeX’s font name database could not be made*. On Linux this is the case with the distribution’s TeX Live on Ubuntu 24.04 and earlier ([Windows and Linux](#windows-linux)).

## XeLaTeX {#xelatex}

A project is typeset with XeLaTeX when its `.texforge.toml` says `engine = "xelatex"`, or its main file has a line `% !TeX program = xelatex` near the top, or its preamble loads a package only XeLaTeX has, such as xeCJK or bidi ([above](#which-engines)). `engine = "xetex"` and `% !TeX program = xetex` mean plain XeTeX. The engine is TeX Live 2025’s XeTeX, with HarfBuzz, ICU and fontconfig as in TeX Live, and xdvipdfmx makes its PDF. What you will notice:

- **The font list is made once, usually before you need it.** XeTeX looks fonts up by name in a list of the fonts in your TeX trees and on your Mac. Reading every font for that list takes up to half a minute, so TeXforge makes it by itself, in the background, soon after it starts, while you work on anything else. If you open a XeLaTeX document before it is ready, the preview and the status bar say *Preparing XeLaTeX’s fonts* and count the seconds; other windows go on typesetting meanwhile. The list is kept, and made again only when TeX Live, the fonts on your Mac or TeXforge’s engine change. The XeLaTeX format is prepared in the background the same way; a document opened before it is ready waits a few seconds for it.
- **Fonts are found by name**: by family name (`\setmainfont{TeX Gyre Pagella}`, `\fontspec{Helvetica Neue}`), full name or PostScript name, among the OpenType and TrueType fonts of your TeX trees and those in `~/Library/Fonts`, `/Library/Fonts` and `/System/Library/Fonts`, and the fonts macOS has downloaded. A font Font Book lists as available for download must be downloaded first. A font named by its file name (`\setmainfont{texgyrepagella-regular.otf}`) is found as on the command line. Type 1 fonts cannot be named this way. TeX Live’s `xelatex` on a Mac finds the Mac’s fonts by name but not TeX Live’s own; TeXforge finds both.
- **Typing is about as quick as under pdfLaTeX:** a key reaches the page in about two hundredths of a second, on the first page too. A first page with many fonts, or with large TrueType fonts such as those on your Mac, takes up to about five hundredths, since the page's fonts are written again each time it is typeset.
- **More memory than pdfLaTeX.** XeTeX's tables cover all of Unicode, so a XeLaTeX document's engine takes about 350 MB, against pdfLaTeX's 130 MB, and its kept checkpoints about 170 MB more (pdfLaTeX's: 35 MB) ([More than one document](#several-documents)).
- **A font installed or removed** is noticed the next time an XeLaTeX project is opened, or at [[Typeset → Typeset from Scratch]]: the status bar says *Your fonts have changed*, and the fonts in your Mac’s font folders are read again, in a few seconds. A project already open keeps the fonts it had until then.
- **What works:** fontspec, polyglossia, unicode-math, xeCJK, bidi, ucharclasses and the other XeTeX packages, the `\XeTeX…` commands, TECkit mappings (`Mapping=tex-text` among them), and HarfBuzz’s shaping for Arabic, the Indic scripts and the rest.
- **EPS figures do not work yet.** xdvipdfmx converts an EPS figure by starting Ghostscript itself, which TeXforge’s engine cannot do: the page with the figure stops, and Problems says *xdvipdfmx: Image inclusion failed for "plot.eps"*. Typeset the document with pdfLaTeX or LuaLaTeX, which convert it with TeXforge’s Ghostscript ([Shell escape](#shell-escape)), or use a PDF of the figure: open the EPS file in TeXforge and export it ([EPS files](#postscript-eps)).
- **TeX Live 2022 or later.** With shell escape on, LaTeX’s XeTeX driver in TeX Live 2021 and earlier asks for a program’s version by reading its output (`\input|"extractbb --version"`), which TeXforge’s engines never run, and the document stops at once with a message saying so. Set `shell-escape = "off"` for such a project, or use a later TeX Live. On Linux this is the case with the distribution’s TeX Live on Ubuntu 22.04.

[[File → Export PDF…]] runs XeLaTeX and then xdvipdfmx, as `xelatex` does.

## Plain TeX {#plain-tex}

A document with no `\documentclass` that ends with `\bye` is plain TeX. It is typeset with pdfTeX and TeX Live’s plain format, as `pdftex` on the command line, unless it uses Lua: `\directlua`, `\latelua`, `\luafunction` or `\luaescapestring` (but not a test such as `\ifx\directlua\undefined`), or `\input` of luaotfload, luamplib or ltluatex. Then it is typeset with plain LuaTeX, as `luatex` on the command line, and *Automatic* says *Automatic: LuaTeX, for plain TeX with \directlua*. `engine = "luatex"` (or `"pdftex"`, `"xetex"`), a `% !TeX program = luatex` line or [[Typeset → Engine]] choose one yourself.

- **Plain LuaTeX** is TeX Live’s LuaTeX without HarfBuzz, as TeX Live’s `luatex` is, with the plain format TeXforge builds from your TeX Live’s `luatex.ini` the first time (in under a second). Typing, the preview, following the cursor and Problems work as with pdfTeX.
- **OpenType fonts** need luaotfload, which the plain format does not load: the document loads it with `\input luaotfload.sty`, then `\font\x={name:TeX Gyre Pagella} at 11pt` or `{file:EBGaramond-Regular.otf:+onum}`. The first time a document asks luaotfload for a font, TeXforge makes luaotfload’s database of font names, once, 10 to 30 seconds (the status bar says *Preparing LuaTeX’s fonts*), and typesets the document again. Plain LuaTeX keeps its database and font caches apart from LuaLaTeX’s, since the two engines are different builds. A document that never loads luaotfload waits for none of this.
- **Plain XeTeX** is XeTeX with its plain format ([XeLaTeX](#xelatex)).

## DVI documents and PSTricks {#dvi}

A project is typeset to DVI when its `.texforge.toml` says `engine = "latex"`, or its main file has a line `% !TeX program = latex` near the top, or its preamble loads PSTricks ([above](#which-engines)). The engine is pdfTeX writing DVI, as TeX Live’s `latex`; each page goes to dvips, which writes its PostScript, and Ghostscript makes that a page of PDF, as `ps2pdf` does. Both run inside TeXforge. What you will notice:

- **What works:** PSTricks and the `pst-` packages, other packages that draw with PostScript specials, colour, EPS figures included with `\includegraphics`, header files named with `\special{header=…}`, and the paper size a document sets for dvips. Click a page to go to its source, and the preview follows the cursor, as with pdfLaTeX.
- **Figures must be EPS**, as with TeX Live’s `latex`: PDF, PNG and JPEG figures are for pdfLaTeX.
- **PostScript may read files**, such as the data files of pst-geo’s maps: any file in the project’s folder, by a name relative to it, and in TeX Live’s folders, by its full path. It reads the text as the editor has it, and the page is made again when that file changes. It cannot write anything. TeX Live’s `ps2pdf` lets PostScript read no file at all.
- **A page appears a little later.** The engine typesets as quickly as pdfLaTeX, and then each page takes about a tenth of a second to become PDF (the first after the project opens about a third). Pages are made in the background, in order, and a page an edit did not change is not made again. While the last pages are made, the status bar says *Making PDF pages with dvips*.
- **Links between pages do not work in the preview**, because each page is made into a PDF of its own: a cross-reference link or a table of contents entry leads nowhere. Links within a page and web links work, and in an exported PDF every link works.
- **Transparency is left out**, as TeX Live’s `ps2pdf` leaves it out: a PSTricks picture drawn with `opacity` is drawn opaque.

[[File → Export PDF…]] runs `latex`, then dvips and Ghostscript over the whole document, as `latex`, `dvips` and `ps2pdf` do on the command line.

## Shell escape {#shell-escape}

A document asks for a program through `\write18`, or in LuaLaTeX through `os.execute`. `shell-escape` in `.texforge.toml` says which it may have, as TeX Live’s option of that name does (set it in [[Project → Project Settings…]], or in the file); the default is `"restricted"`, TeX Live’s list of programs that are safe to run with checked arguments. Of that list, TeXforge runs these inside the app, with no permission needed:

- `latexminted`, for minted ([Code listings](#code-listings));
- `bibtex` and `makeindex`, for packages such as imakeidx that run them during the typesetting (with the project’s index style, when it has one: [The index’s style](#index-style));
- `kpsewhich`, which finds files in the TeX trees;
- `repstopdf`, with which pdfLaTeX and LuaLaTeX turn an EPS figure (`\includegraphics{plot.eps}`) into a PDF. TeXforge’s own Ghostscript makes it, as TeX Live’s `repstopdf` would: cropped to the figure’s `%%BoundingBox`, with the same options, and refusing the same ones. The PDF, `plot-eps-converted-to.pdf`, goes into the build, not the project folder; it is made again when the EPS file changes, and only then. An error in the figure is listed in Problems with its line in the EPS file, and a figure that runs on is stopped after 15 seconds;
- `extractbb`, which writes the bounding box of a PDF, PNG or JPEG figure to an `.xbb` file, when a document asks for it with `\write18`.

A project you have allowed to run programs uses these too, so the figures are the same with or without TeX Live. The one exception is an `epstopdf` command, under `"full"`, with an option only TeX Live’s unrestricted `epstopdf` takes (`--gscmd`, `--nosafer`, `--device`, or a Ghostscript option not on epstopdf’s list): it runs TeX Live’s `epstopdf`. The rest of the list (`r-mpost`, `gregorio` and others) are programs of your TeX Live installation. They run only in a project you have allowed to run programs ([Programs](#programs)), and only when TeX Live is installed.

TeXforge’s engines never read a program’s output as a file (`\input|"extractbb -O plot.pdf"`): packages that do, such as the dvipdfmx and dvisvgm graphics drivers or animate under XeLaTeX, get no answer from it, built-in program or not.

`"full"` lets the document run any command, through the shell, as `-shell-escape` does on the command line, for packages such as pgfplots with gnuplot. It needs the same permission: until you give it, the project is typeset with `"restricted"`, and the notice that offers the permission shows when the project opens. Under `"full"`, LuaLaTeX also gives the document Lua’s debug library, as on the command line, so a document can switch off the stop for an endless Lua loop. `"off"` refuses every request.

A program runs in a temporary folder that holds the project files its command names, and has a minute to finish. What it writes there is taken into the build, not into the project folder. Under `"full"`, a command finds its programs in TeX Live’s folder, then on the usual search path, which includes Homebrew’s folders. A refused request is listed in Problems, and one that needs permission brings the notice that offers it. The exception is a command that is not on TeX Live’s list, under `"restricted"`: the engine refuses it itself, as TeX Live does, and says so only in the log, on a line that begins `runsystem(` with the command.

### TikZ figures {#tikz-figures}

With `\tikzexternalize`, TikZ asks for each picture to be made into a figure of its own, a PDF beside the document, by running `pdflatex` on the whole document again. TeXforge does that itself, with the engine the document is typeset with (pdfLaTeX, LuaLaTeX or XeLaTeX); no program of your TeX installation runs, and no permission is needed. Shell escape must be `"restricted"` (the default) or `"full"`; under `"off"` TikZ draws each picture in place and says it could not make the figure, as on the command line.

- **A picture is drawn in place until its figure is made.** Figures are made in the background, one at a time, once you pause typing; then the page shows the figure. Meanwhile the status bar says *Making TikZ figures*.
- **A figure is made again only when its picture changes,** as TikZ decides from its `.md5` file. Changing text elsewhere, or the preamble, makes none.
- **An error anywhere in the document means no figure,** as with `pdflatex`: each figure is made by a run of the whole document. That run’s error is shown in Problems, and the picture is drawn in place.
- **The figures are saved in the project folder**, in the folder TikZ’s `prefix` names (it must exist, as on the command line), so that the project typesets the same way elsewhere. Turn off *Save TikZ figures in the project folder* in [[TeXforge → Settings…]] to keep them in TeXforge’s memory only.
- **TeXforge never replaces a figure file it did not make itself,** such as one `pdflatex` made earlier: it shows its own figure, and Problems names the file. Delete that file once, and from then on TeXforge keeps it up to date.
- **Name your pictures** with `\tikzsetnextfilename`: a picture added before others renumbers the ones after it (`main-figure3` becomes `main-figure4`), and they are all made again, as on the command line.
- **Not supported:** `mode=list and make` (the pictures show *Image Discarded*, as they do before `make` is run), and the DVI route’s call to `latex` and `dvips`.
