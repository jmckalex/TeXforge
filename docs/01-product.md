# 01 — Product

What the person using TeXforge sees. The other documents say how; this one
says what, and where the edges are.

## 1. The window

One window per project. The editor is on one side, the typeset document on the
other; the split can be flipped, resized or put on a second screen. A side bar
holds the project's files, the outline and the problems list.

There is no Typeset button. The preview follows the text.

## 2. What "live" means

**As you type**, the page you are working on is re-typeset and redrawn, within
the budgets of `PLAN.md` §6. What is drawn is exactly what TeX produces for the
text as it stands, including a half-typed word.

**Pages you are not looking at** are brought up to date afterwards, in the
background. Until a page has been redone it is *stale*: it still shows, with a
thin marker in the margin, and it is replaced without a flash when its new
version arrives.

**Cross-references, the table of contents, citations and the index** are kept
right by the same loop LaTeX users run by hand: when a pass finishes and the
`.aux` (or `.toc`, `.bbl`, …) it wrote differs from the one it read, the
affected part is run again, and BibTeX, biber or makeindex in between when
their inputs changed. This happens without being asked and stops when nothing
changes. A status item says *settling* while it runs and *settled* when every
page is current. A reference to something further on can therefore lag the
keystroke by the length of a pass: about a second for a book of plain text.

**The cursor and the page move together.** The preview keeps the place that
corresponds to the cursor in view (this can be turned off). A click in the
preview puts the cursor on the source of what was clicked; a keystroke shows
where the cursor's line is on the page.

## 3. When the source is wrong

Half-typed TeX is usually wrong TeX. The rules:

- An ordinary error (`Undefined control sequence`, a missing `$`, a missing
  `}` that TeX can supply) is reported in the problems list and beside the
  line, and the preview shows what TeX produces after its own recovery, as a
  terminal run in `\scrollmode` would.
- An error that stops the run (a file not found by `\input`, a runaway
  argument that swallows the rest of the file, TeX's capacity exceeded) leaves
  the pages after that point as they were, marked stale, with the error shown
  on the page's margin and in the problems list. Nothing blanks.
- A loop that never ends is cut off by a watchdog; the engine is restarted from
  a checkpoint and the problem is reported.
- The editor closes braces, `$` and `\begin{…}` with their partners as they are
  typed, which keeps most keystrokes away from the second case.

The editor never blocks on any of this.

## 4. Projects

A project is a folder, and it may hold more than one document. The window
typesets one at a time: the one it opens with is named in `.texforge.toml`, or
is the one shown last time, or the one a `% !TeX root = …` line points to, or a
file that is a document of its own (`\documentclass` before
`\begin{document}`, or plain TeX ending in `\bye`), preferring one named after
the folder, then `main.tex`. Nothing is asked. Showing another document of its
own in a tab typesets that one instead; a part of a document (a chapter, a
`.bib`) leaves the document as it is. Whether a file is a document of its own
is judged from its text (app `shared/standalone.ts`). `\input` and `\include`
files, bibliographies, images and local packages are found the way TeX finds
them.

The engine is chosen by `.texforge.toml`, then by a `% !TeX program = …` line
(`pdflatex`, `lualatex`, `xelatex`, `pdftex`, `luatex`, `xetex`), then pdfTeX
for plain TeX, then XeLaTeX for a preamble that loads a package only XeTeX
runs (xeCJK, bidi, ucharclasses…), then LuaLaTeX for one that loads another
package pdfLaTeX cannot run (fontspec, polyglossia, unicode-math, luacode…;
outside a test of the engine such as `\iftutex`), then pdfLaTeX. A preamble
that XeLaTeX and LuaLaTeX both run is given LuaLaTeX. The class and packages
the preamble loads are read as well, from the project folder or the TeX trees,
and what they load in turn, three files deep (app `main/engine-scan.ts`): one
that loads fontspec or luacode, uses `\directlua`, says `\RequireLuaTeX` or
stops with an error under `\ifluatex … \else` chooses LuaLaTeX; one that says
`\RequireXeTeX`, uses a XeTeX primitive or stops under `\ifxetex … \else`
chooses XeLaTeX, named by the package of the preamble it comes through. Each
file's reading is kept by path and modification time; the reads are
asynchronous and a tree's `ls-R` is parsed once, in slices. What the scan cannot
see is caught after a run: when pdfTeX, chosen automatically, stops with one of
a short list of named messages that say LuaTeX or XeTeX is required (fontspec's,
luacode's, iftex's `\Require…`, an undefined `\directlua`; app
`shared/engine-fallback.ts`), the window typesets the document once more with
that engine and says why; the switch is remembered, outside the project, for
the next window, while the document's preamble stays as it was. An engine
named in `.texforge.toml` or by a program line is never replaced.

Files changed outside TeXforge (a `git checkout`, another editor, a script
that regenerates a figure) are picked up and treated as edits.

**The folder stays clean.** No `.aux`, `.log`, `.toc`, `.synctex.gz` or `.out`
appears in it. Those live in memory and in the application's cache. Only
*Export PDF* writes a file, and it writes one: the PDF.

`.texforge.toml` is meant to be committed, so that everyone working on a
repository gets the same engine and the same line breaks in the source.

```toml
[project]
main   = "book.tex"
engine = "lualatex"          # pdflatex | lualatex | pdftex | luatex

[wrap]
mode   = "sentence"          # fill | sentence | off
column = 80
indent = 2

[build]
shell-escape = "restricted"  # off | restricted | full (asked once per project)
bibliography = "auto"        # auto | bibtex | biber | none
index-style  = "house.ist"   # makeindex style for the main index (optional)

[notes]
commands = ["fix"]           # note commands for the Notes panel, added to each person's
```

## 5. The editor

What it must do in the first release; `09-editor.md` has the specification.

- **Hard wrap with indentation**, by fill column or by sentence, as typed and
  on command, without changing what the document means. This is the feature
  the project exists for.
- LaTeX syntax colouring, bracket and environment matching, folding of
  environments and sections.
- Completion of commands and environments, and of `\ref`, `\cite` and
  `\includegraphics` arguments from the live document: the labels are the ones
  the engine actually defined.
- The outline, from the document's own table-of-contents data.
- Problems beside the lines that caused them, including overfull boxes.
- Find and replace across the project. Multiple cursors. Emacs and Vim key
  bindings as options.
- Spelling, by the platform's checker, on running text only (`09-editor.md`).

## 6. Export

*Export PDF* runs a clean build with the engine in its ordinary mode: subset
fonts, compression, as many passes as the document needs. The result is the
file `latexmk` would have produced, byte for byte when the same engine is used
(mp-tikz-wasm's engines are byte-identical to TeX Live's). When a TeX Live is
installed, the export can use its native binaries instead.

The preview and the export come from the same engine and the same text, so
they agree in every line and page break. They differ only in how the PDF is
packed.

## 7. In scope for the first release

- pdfTeX (plain TeX, e-TeX, LaTeX) and LuaTeX (plain, LuaLaTeX with OpenType
  fonts through luaotfload's node mode), both in PDF mode; XeTeX (plain,
  XeLaTeX), its XDV made into PDF by xdvipdfmx, fonts found by name through
  fontconfig; and `latex` (pdfTeX writing DVI) for PSTricks and other DVI
  documents, each page made into PDF by dvips and Ghostscript
  (`08-preview.md` §9).
- Multi-file documents, `\include` and `\includeonly`, bibliographies through
  BibTeX, biber and CSL styles (biblify, `10-tex-distribution.md` §6), indexes
  through makeindex.
- Images: PNG, JPEG and PDF.
- TikZ, pgfplots, beamer, hyperref, and whatever else is in the TeX tree: they
  are macro packages and need no support of their own.
- macOS (Apple silicon and Intel), Windows 10 and later (x64, ARM64), Linux
  (x64, ARM64).

## 8. Not in the first release

Each is discussed in `16-later-stages.md` unless noted.

- **LuaHBTeX.** The HarfBuzz renderer of `fontspec` (`Renderer=HarfBuzz`),
  needed for Arabic, Indic and other complex scripts. Node mode works.
- **`dvipdfmx` for DVI documents**, and links between pages in the preview of
  a DVI document (each page is a PDF of its own). DVI documents are typeset
  with `latex`, `dvips` and Ghostscript (§7).
- **Documents that need a program TeXforge cannot run.** The biber installed
  with TeX Live (for a biblatex other than 3.21) and the programs shell escape
  starts (TeX Live's restricted list beyond what
  TeXforge has inside, anything under `full`) are native, run with the
  project's grant (`10-tex-distribution.md` §6); without a TeX Live, TeX
  Live's programs are missing. pythontex, which runs between passes, is not
  run. `minted` works without any of it: TeXforge answers its `latexminted`
  itself (`17-code-listings.md`).
- **ConTeXt.** MkIV might run on the LuaTeX engine; LMTX needs LuaMetaTeX.
  Neither is tested or promised.
- **Collaboration, cloud storage, a mobile version.** The core is JavaScript
  and WebAssembly and could run in a browser, and nothing in the design
  prevents it, but nothing in the first release provides it.
- **A general PDF viewer.** The preview shows the document being edited.

## 9. What it must never do

- Lose typed text, whatever happens to the engine.
- Show a page as current that a clean build would typeset differently.
- Write into the project folder other than by saving a source file the user
  edited, re-wrapping it on command, or exporting.
- Run a program named by a document without the user having allowed it for
  that project.
- Read a file outside the project and the TeX tree because a document asked.
