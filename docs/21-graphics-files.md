# 21 — Graphics files: MetaPost, Metafont and PostScript

MetaPost files (`.mp`), Metafont files (`.mf`) and PostScript files (`.ps`, `.eps`, `.epsf`,
`.epsi`) are edited in modes of their own and drawn in the preview as you type. This note is the
design; the help section *MetaPost, Metafont and PostScript files*
(`packages/app/src/help/content/06-graphics-files.md`), says what the user sees.

## 1. Shape

A graphics file is shown by a **graphics session** (`packages/core/src/graphics/session.ts`),
which speaks the session protocol (docs/03) as a TeX session does. The window treats it as
another document: `DocumentSessions` keeps it in a slot of its own, so the TeX document's session,
pages, problems and outline are untouched while a graphics file is shown, and come back at once.

- **Choosing it.** The core's session factory (`app/src/core/session-factory.ts`,
  `ChosenSession`) waits for `open` and makes a graphics session when `open.main` is a graphics
  file (`graphicsKind`), else the TeX session. `EngineName` is unchanged: the kind follows from
  the file name, so no engine table, menu or setting needed a new entry.
- **The window** (`renderer/shell.ts`). A graphics file's tab, when it becomes the active tab,
  becomes the window's document (`#showGraphics`), the document before it kept
  (`#beforeGraphics`). A tab that is not a graphics file brings that document back
  (`#leaveGraphics`, then the usual choice if the tab is a document of its own). Main is not told
  (`showDocument` is for TeX documents: it is remembered for the next opening, it decides Export's
  name and the engine menu), except that Export's dialog is given the shown file's name. The
  file list's *main* mark stays on the TeX document (`#mainMark`: the document shown before the
  graphics file, else main's choice; none in a folder with no TeX document). The
  status bar names *MetaPost*, *Metafont* or *Ghostscript* (`data-engine` `metapost` /
  `metafont` / `postscript`); the engine menu is empty. Main's detection (`main/main-file.ts`)
  picks a graphics file only in a folder with no `.tex` file (a MetaPost file first, then a
  Metafont file), so such a folder opens and works. A `.mf` file in a folder with `.tex` files (a
  font for its documents) is therefore drawn only while its tab is shown.
- **Shared names.** `app/src/shared/graphics.ts` (`graphicsFileKind`, the window and main) and
  `core/src/graphics/kind.ts` (the core) say the same.

## 2. The session

Opening reads the TeX distribution once (`openDistribution`), the project as a TeX session reads
it (`OutsideAccess` + `NodeDisk` for a folder on disk, links followed, outside files as
`BuildSettings.outside` says), and makes one `Kpse` over the tree configuration for `mpost`
(`treeSet.engineCnf('mpost')`: `MPINPUTS`, `TEXFONTMAPS`, …) with the main file's folder as its
current directory.

Each job reads through a **fresh `Vfs`** (`#freshView`): the editor's buffers over the folder,
the trees, the outside mount. A file changed on disk is thus read again by the next job; a
`disk` message for the main file or for a project file the last job read starts one. `files`
messages keep whole buffers (edits applied with `applyEdits`), so a buffer is always a complete
file for the job.

**Scheduling.** A change starts a job at once when none runs; changes while one runs are drawn
together when it ends (a dirty flag). There is no debounce of its own: the editor's batching of
`files` messages is the only pause, and a MetaPost job is a few milliseconds.

**Publishing.** A job without errors becomes a new epoch: `invalidated {from: 0, total: n}`,
the pages, `diagnostics`, `status settled` (with `ms.pass` and `ms.keystrokeToPage`) and a
`structure` (the Outline). A job with errors, after a good drawing has been shown, becomes an
epoch as a TeX run stopped by an error does (conductor `#failed`): `invalidated {from: k}`, where
page k is the one with the first error (MetaPost: the n-th `beginfig` whose figure it is in or
before; PostScript: the `%%Page:` it follows; Metafont and anything else: 0), the pages before k
from this job, new, then `diagnostics` and `status failed` with the first error's words as its
detail. The viewer keeps the pages from k on and marks them stale (docs/08 §4), and the first of
them with the error (its badge); the status bar says *Stopped: …*; the problems go to Problems
and the editor at their lines. (Until 2026-12-22 it was `invalidated {from: 0}` and `status
settled`, which the status bar called *Up to date*.) The first job of a session shows whatever it
drew, errors or not.

**Search.** `forward` maps the cursor's byte offset to the n-th `beginfig … endfig` of the file
(`mp-scan.ts`, comments, strings and TeX material skipped) and answers the figure's rectangle on
its page; `inverse` answers page n's `beginfig` line. PostScript answers page n's `%%Page:` line
(line 1 for a file without them; until 2026-12-22, always line 1). In a graphics preview a double
click asks `inverse` as ⌘-click does (the shell sets the viewer's `doubleClickToSource`: a drawing
has no words for a double click to select); a `.tex` preview keeps the browser's double click.

**Logs.** The log index (`resource` −1) lists one transcript (−2): MetaPost's terminal output or
Ghostscript's messages, as the Log panel reads a TeX session's.

**Export.** PostScript: Ghostscript's PDF of the file (as ps2pdf, the EPS cropped). MetaPost: the
figures again as EPS (prologues 3, fonts embedded), put into one PostScript document, a page of
each figure's size, through Ghostscript (`figuresDocument`). The PDF is written by
`writeAtomically`, as a TeX export is.

## 3. The worker and its limits

Every job runs in a **worker thread** (`graphics/worker.ts`, bundled as
`out/graphics-worker.cjs`), driven by `GraphicsRunner` (`graphics/runner.ts`): one job at a
time, the compiled modules (mplib.wasm, gs.wasm) passed in so a new thread does not compile them
again. Files are asked for synchronously, as the dvips worker asks (a `SharedArrayBuffer`
counter, `receiveMessageOnPort`, `Atomics.wait`): the worker never touches the disk itself.

**The time limit** is a timer on the session thread: when a job passes it (MetaPost 5 s,
Metafont 10 s, PostScript 15 s, `GRAPHICS_LIMITS`), the thread is **terminated**
(`worker.terminate()`), which stops WebAssembly in a loop, and the job answers *stopped after n s*.
The next job starts a new thread. `forever:` (MetaPost and Metafont) and `{} loop` are tested this
way (core tests and the e2e test). A job a newer change has made pointless is ended the same way
once it has run 250 ms (`CANCEL_AFTER_MS`), so a file stuck in a loop is drawn again as soon as it
is changed; a worker whose module aborted (MetaPost out of memory) is not used again.

## 4. MetaPost

mplib (mp-tikz-wasm's `mplib.wasm`, MetaPost 2.11) runs each job in a fresh instance (`MpInstance`,
`mem_name plain`, `interaction` nonstop, `random_seed` fixed so a drawing is the same each time),
`input "<main>"; end` with the main file in the module's memory under `/job/p/…`, its folder the
current directory. Its file hook (`findFile`) answers every read through the session's Kpse and
view, by kpathsea format (`formatFor`: programs and macro files `mp`, metrics `tfm`, maps `map`,
Type 1 fonts, encodings, virtual fonts for dvitomp); what it gets is written into the module's
memory and the path returned. Font maps: `mpost.map` is reported missing, and `psfonts.map` (or
`pdftex.map`) is served cut down to the fonts whose metrics the job read, which takes the cost of
a first label from about 90 ms to 2 ms.

**Writes** (`write … to`, `TEX.mp`'s `mptextmp.mp`) go to the module's memory only: mplib's own
open, relative to `/job`, never the hook. Nothing reaches the disk.

**No programs.** `runscript` is answered with the empty string and recorded; the session warns
once per job. Labels never go to `makempx`: `makeText` (mplib's hook) is the only way, and it
answers from the session's cache of typeset labels.

**Labels** (`labels.ts`). A job records each `btex … etex` and `verbatimtex … etex` in order. Keys
are a hash of the label's text and the `verbatimtex` material before it. When a job had labels
not in the cache, the session builds one TeX file the way `mpto` does (a page per label, each
shipped out with its depth, the `verbatimtex` material in order; LaTeX when it has a
`\documentclass` line, else plain TeX), typesets it with TeXforge's own pdfTeX in an `EngineHost`
(DVI output, the format from the cache or made by the preparation worker), converts the DVI with
mplib's own `dvitomp` in the worker, splits the result at `mpxbreak`, caches each picture by key,
and runs the job again. A label that fails keeps its TeX errors, shown with the job's problems and
not tried again until it changes (or Clear Cache). The labels' TeX file exists only in that run's
memory (a buffer of the engine host), named `texforge-mplabels.tex` in the main file's folder so
that `\input` in `verbatimtex` finds the project's files.

**Pages.** Each figure's SVG (`svg(i, 3)`: glyphs as outlines, so no font is needed to show it)
is put on a page a little larger than the figure, with *Figure n* above it (`figureCard`): the
page is an SVG that nests MetaPost's (both in points), so the viewer needs nothing new. SVG pages
are shown as `<img>` from a blob URL, which runs no script.

**Errors** come from the terminal output (`mp-log.ts`): `! message`, the file from the open
parentheses MetaPost prints as it reads files, the line from `l.N`, the help that follows, and the
`>>` lines before as detail. A file in the project gets its line; a file elsewhere is named in the
help, and a file of the TeX trees also by its path in its tree (`Diagnostic.treeFile`), which
Problems opens read-only (docs/11 §5h).

## 5. Metafont

TeXforge's own Metafont (mp-tikz-wasm's `mf.wasm` and the plain base with `modes.mf`,
`metafont/mf.base`, which the font maker ships for fonts that exist only as Metafont source,
`host/font-maker.ts`) runs in the same worker, through texdist's `WasmTools` as the font maker runs
it: kpathsea inside the module, a fresh instance a run (web2c programs are not reentrant; one is
made ahead), `mf.base` placed in the working folder (`MFBASES=.`), no mktex scripts
(`MKTEXMF=0` …). Its world is the session's view, every file asked of the session's thread (tree
files kept in the worker while the trees are the same), over the **font maker's trees**
(`TexTree.metafont`): their ls-R keep the sections Metafont searches (`metafont/`,
`fonts/source/`), which the engines' leave out. So `input cmbase`, `input logo10` or a parameter
file such as `cmr10` (`generate roman`) work as `mf` has them. A file outside the project is read
as the project allows (`WorldView.denied`, reported with `needs: 'outside-file'`). What Metafont
writes (the GF file, the log, a TFM) stays in the module's memory; the GF file is sent back.

**The run** is `\mode:=proof; nonstopmode; input <file>; end` in the main file's folder: proof
mode (36 pixels a point), so that the GF file holds what GFtoDVI makes proof sheets of: each
character's pixels and, before it, `title` specials (the string a character states), labels
(`makelabel`: a position code, the label, the point as two numspecials) and rules (`rule`, two
points: `proofrule`, `makegrid`, and the box `endchar` draws). `gf.ts` reads the GF file
(characters as black runs, specials, the postamble's escapements), `mf-cards.ts` draws the pages:

- **A sample** first: a phrase set from the characters' pixels (a pangram when the font has its
  letters, else *Hamburgefonstiv*, *METAFONT*, digits; else the characters in code order), at
  24 pt to the design size (a space a word space, never character 32, Computer Modern's suppress
  mark). Each glyph is defined once and placed with `<use>`.
- **Each character** large (200 pt to the design size, or the tallest 160 pt when the file sets
  none, at most 520 pt), on a page captioned with its code and character and its title (*"A", code
  65: The letter A*): its pixels as one path of rectangles (runs merged down the rows) in a group
  scaled from pixels, so there are no seams; the rules in blue, the reference point, the labelled
  points in orange with their names placed as the position code says.

Pages are SVG, as MetaPost's are. Errors are read as MetaPost's are (`mp-log.ts`, the same
format), the names Metafont printed mapped back to the session's. There is no export: File →
Export says a Metafont file is shown only.

**Where each character is** (`mf-places.ts`): a font such as `cmr10.mf` is only parameters and
`generate roman`; its characters are in the files Metafont reads after it (`romanu.mf`, …), and a
code alone does not say which (Computer Modern defines some codes in several files, under
conditions). So Metafont says it: the command line adds to `extra_beginchar` (which plain's
`beginchar` scans once `charcode` is set) a macro that shows the code with `showstopping` on, in
batch mode. Metafont then prints, to the log only, the context, whose last line is the line of the
file being read (`l.13 beginchar("A",…`), while the log's parentheses say which file is open.
`unmark` takes these reports out of the transcript and gives back what Metafont would have
written without them, byte for byte on Computer Modern and the test's font: the command line as
typed, and each line a report broke (`batchmode`'s new line) joined again, with the space Metafont
puts before a character's `[65]` or a file's `(name` where the line had room, and wrapped again
at the log's width (`max_print_line`, read from the `**` line). Not put back exactly: a space
before `[65]` when the terminal's column differed from the log's (tracing sent to the log only
just before a `beginchar`). The reports cost nothing measurable: cmr10's drawing took 48 ms before
and 50 after on a quiet machine, 57–59 and 56–61 under load (the run's own time; 65–80 ms from
the change to the pages).

The reports are matched to the GF characters in order when there are as many (a code may change
between `beginchar` and `shipout`: Computer Modern's `code_offset`), else by code. A character's
place is then the innermost project file open and the `beginchar` … `endchar` there that holds the
reported line (`charSpans`; the line reported is that of the end of `beginchar`'s arguments). A
character made in a file the editor does not open (the TeX trees, or a file outside the project)
goes to the line of the project file that reads that file (`input`, Computer Modern's `generate`,
else the line naming it), and `inverse` answers with the place itself too (`elsewhere`), as does
the character's Outline entry (`structure.outline[].elsewhere`). For a place in the TeX trees
(`tree`: its path in its tree, `fonts/source/public/cm/romanu.mf`) the window opens that file in
a read-only tab at the `beginchar` (docs/11 §5h; main reads it only from the trees); for a file
outside the project and the trees, or one that cannot be opened, it shows the project's line that
reads it and the status bar names the place, as before (2026-12-22). A Metafont or MetaPost error
inside a tree file names it by its tree path too (`Diagnostic.treeFile`): its Problems row opens
it. A font that
sets `extra_beginchar` or `beginchar` itself gives no reports: its characters are then found by
their code in the text of the main file, then of the other project files it read
(`spansOfChars`). The Outline, `inverse` and `forward` (the cursor in a character, in whichever
project file) use these places.

**The tab of a file the drawing reads** (`chars.mf` for a font that inputs it, a MetaPost file's
input too) shows the drawing it is a part of, as a chapter shows its document: the window does not
open a session for it while the drawing shown has it among its `structure.inputs` (shell.ts
`#considerDocument`). With a TeX document shown, its tab draws it on its own, as before.

## 6. PostScript

Ghostscript (mp-tikz-wasm's `ghostscript-pdf` build, a fresh instance per job, as the dvips route
uses it, `dvips/ghostscript.ts`) with `-dSAFER -dNOPAUSE -dBATCH -sDEVICE=pdfwrite` (and
`-dEPSCrop` for an EPS). The file is given as `in.ps` in the job's directory; the project is
mounted read-only through the session's view (`PdfReads.project`, with `dir` the main file's
folder as the current directory, so `(header.ps) run` finds a file beside it), and TeX Live's
folders read-only.

**What Ghostscript may read** is narrowed past -dSAFER's defaults with `permit: 'mounted'`:
`gsapi_add_control_path` permits the job's directory, the project's mount and TeX Live's folders,
and relative names by their first character, every character but `/`, `%` and `|`, so that no
pattern admits an IO device: `%pipe%` is refused by Ghostscript itself (`invalidfileaccess`),
not only by the WebAssembly build's lack of a shell. Writes are refused by -dSAFER (the output file
is the only one permitted). The dvips route keeps `permit: 'all'` (its reads are confined by what
is mounted).

Pages are the PDF's pages (`pdf-file` outputs), their boxes read from the PDF (`pdfPageBoxes`).
An error is `Error: /name in obj`, mapped to a line by `Current file position is N` (the bytes up
to N of the file as drawn). The Outline lists `%%Page:` comments.

## 7. The editor

`packages/editor/src/metapost/`, `metafont/` and `postscript/`: stream tokenisers (`StreamLanguage`, as
LaTeX's mode), with a fold service and indentation by blocks, colours shared in
`graphics-colors.ts`, completion through the language's `autocomplete` data (the editor's
`assistCompletion` asks it, `languageSource`), brackets and quotes closed by CodeMirror's
`closeBrackets` instead of TeX's `pairs()`, hard wrap paused (`wrapPaused`, soft mode), and
spelling only in comments (`codeProse`). `setup.ts` `languageOfFile` chooses the mode by name.

MetaPost: keywords, types, plain's commands, values and units, strings, comments, and TeX
material between `btex`/`verbatimtex` and `etex`; folding of figures, macros (`def`, `vardef`,
`primarydef`, …), loops, conditions and groups; completion of MetaPost's and plain's words and the
file's own macros. Metafont is a dialect of the same machinery (`MpDialect`: its words, its blocks,
no btex; `mpParserOf`, `mpFoldRangeOf`, `mpCompletionOf`, `mpExtensions`): Metafont's primitives
and plain.mf's macros (`beginchar`, `penpos`, `penstroke`, `labels`, `proofrule`, `mode_setup`,
`font_size`, …), folding of `beginchar … endchar` (and `beginlogochar`). PostScript: comments and DSC comments, strings in parentheses (nested, across
lines), hex and ASCII85 strings, literal names, numbers with radix and exponent, operators and
brackets; folding of procedures and of `%%Begin…`/`%%End…` sections; completion of operators and
the names the file defines.

## 8. Not done

- MetaPost inside a `.tex` file (`mplibcode`) is not coloured as MetaPost; the tokeniser is in a
  module of its own so that it can be.
- `textext` (MetaFun, luamplib) is not plain MetaPost and is not provided.
- MetaPost's own output files (`outputtemplate`, `.mps`/`.svg` beside the source) are not
  written: the preview and Export PDF are the outputs.
- A PostScript file with binary data is drawn, but the editor is a text editor.
