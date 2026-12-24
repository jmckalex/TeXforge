# MetaPost, Metafont and PostScript files

TeXforge edits MetaPost files (`.mp`), Metafont files (`.mf`) and PostScript files (`.ps`, `.eps`, `.epsf`, `.epsi`) as well as TeX, and draws them in the preview as you type, with no need to save.

Such a file opens in a tab from the side bar’s file list or with [[File → Open File…]], as a `.tex` file does, in an editor that knows its language. While its tab is the one shown, the preview shows its drawing; the status bar names what draws it, *MetaPost*, *Metafont* or *Ghostscript*, and shows no word count or hard wrap mode, which a drawing does not have. Show a tab that is not a graphics file and the document comes back at once, as it was left, with its pages, its problems and its outline. The graphics file’s drawing is kept too, for when you come back to its tab.

A folder with no `.tex` file in it opens with one of its MetaPost files shown, or else a PostScript file, so a folder of figures works on its own.

## MetaPost {#metapost}

![A MetaPost file of three figures: each is a page of the preview with its number above it, and the Outline lists them.](metapost)

Each figure, from `beginfig(n)` to `endfig`, is a page of the preview, with *Figure n* above it and a little room around it. A change is drawn as you type, usually within a few milliseconds, and so is a change another program makes to a file of the project that the drawing reads.

- **The Outline** ([[View → Outline]]) lists the figures while the file is shown. A click on one goes to its `beginfig`.
- **From the preview to the source:** ⌘-click or double-click a figure, and the editor goes to its `beginfig` line.
- **From the source to the preview:** [[Typeset → Show Cursor in Preview]] scrolls the preview to the figure the cursor is in. With **Follow** on, the preview does it by itself as the cursor moves.
- **Other files.** `input` finds macro files in the project and in the TeX installation, as `mpost` does: `input boxes`, `input graph` and the like, or a file of your own beside the drawing. Files outside the project are read as a TeX document reads them ([Files outside the project](#files-outside-the-project)).
- **A PDF of the figures.** [[File → Export PDF…]] writes a PDF with each figure on a page of its own size, fonts embedded, ready for `\includegraphics` (`page=2` for the second figure). It is named after the file (`figures.pdf` for `figures.mp`), in the project folder unless you choose another place.

### Labels {#metapost-labels}

![A figure’s labels typeset by LaTeX: the verbatimtex block loads amsmath, and the labels between btex and etex are drawn with TeX’s fonts.](metapost-labels)

- **Plain labels.** `label("text", z1)` with a string draws it in MetaPost’s own font, `defaultfont` (cmr10 unless you change it).
- **TeX labels.** Text between `btex` and `etex` is typeset by TeXforge’s own pdfTeX, as plain TeX. It is typeset as LaTeX when a `verbatimtex … etex` before it has a `\documentclass` line. That block also holds the packages and `\begin{document}`, as `mpost -tex=latex` expects. `\input` in it finds the project’s files.
- **How long it takes.** The first TeX label may take a few seconds while TeX’s format is made. After that, a label already typeset costs nothing, and a new one takes well under a tenth of a second.
- **Errors in a label.** A TeX error in a label is listed in Problems, with the label’s text. The label is not tried again until you change it, or choose [[Typeset → Typeset from Scratch]], which typesets every label again.
- **`TEX("…")`** from `TEX.mp` works the same way.
- **`textext` is not available.** It comes from ConTeXt’s MetaFun and from luamplib, not from plain MetaPost.

### Errors {#metapost-errors}

![A colour that plain MetaPost does not have, in figure 2: the error is listed in Problems with MetaPost’s help and marked at its line, the status bar says so, and figure 2 has the error’s mark.](metapost-error)

An error is listed in the side bar’s Problems tab and marked in the editor at its line, with MetaPost’s message. **More** shows the rest of what MetaPost said: the value it objected to and its help. While the file has an error, the status bar says *Stopped:* and the error, as it does for a `.tex` file, and the preview keeps the last drawing without one from the figure with the error on, so a half-typed line does not empty it; that figure has a red mark, which names the error when the pointer rests on it. The figures before it are drawn as they are now. Fix the error and the figures are drawn again. A file that has an error when it is opened shows what MetaPost could draw.

### Editing MetaPost {#metapost-editor}

![Two figures folded, each shown by its first and last lines, and completion offering the macro the file defines.](metapost-editor)

- **Colours** for MetaPost’s keywords, the commands and values of plain MetaPost, numbers and units, strings, comments, and the TeX between `btex` (or `verbatimtex`) and `etex`.
- **Folding.** The triangle beside a line folds a figure (`beginfig … endfig`), a macro (`def … enddef`, `vardef` and the others), a loop, a condition or a group.
- **Completion** offers MetaPost’s words, plain MetaPost’s and those of the macros the file defines. It opens once you have typed two letters of a word; ⌃Space opens it at once.
- **Typing.** Tab indents a line by the blocks it is in. Brackets and quotes are closed as you type them.
- Hard wrap does not apply: the editor’s header shows it paused. Spelling is checked only in comments.

### What MetaPost may do {#metapost-limits}

- **Nothing is run.** `runscript` is not carried out, and a warning says so. No program is started for labels: TeXforge’s own pdfTeX takes the place of MetaPost’s `makempx`.
- **Nothing is written.** A file the drawing writes with `write … to` stays in memory. The figures are not saved as `.eps`, `.mps` or `.svg` files beside the drawing, whatever `outputtemplate` says: the preview and Export PDF are the outputs.
- **Time and memory.** A drawing that has not finished within 5 seconds, such as a `forever:` loop with no `exitif`, is stopped, and so is one that runs out of memory. Problems says which. The last drawing stays, and the next change draws the file again. Labels have 20 seconds to be typeset.

## PostScript {#postscript}

![A PostScript file of two pages, side by side in the preview, and listed in the Outline from their %%Page: comments.](postscript)

Ghostscript turns the file into PDF, and every page it makes is shown. A change is drawn again as you type, within a few tens of milliseconds for a small file.

- **The Outline** lists the pages the file marks with `%%Page:` comments. A click on one goes to its `%%Page:` line, and so does ⌘-clicking or double-clicking the page in the preview; the page the cursor is in is marked in the Outline.
- **Errors**, such as `/undefined in fil` for a misspelt `fill`, are listed in Problems, with what Ghostscript says about the operand stack, and marked at the line where Ghostscript stopped. The status bar says *Stopped:* and the error, and the last drawing without an error stays from the page with the error on (the `%%Page:` it follows), marked with the error, until the file draws again.
- **A PDF.** [[File → Export PDF…]] writes the PDF Ghostscript makes of the whole file, named after it.

### EPS files {#postscript-eps}

![An EPS file: its page in the preview is its bounding box, 240 by 140 points, which the drawing fills.](postscript-eps)

An EPS file (`.eps`, `.epsf`, `.epsi`) is cropped to its `%%BoundingBox`: its one page is the box, whatever the page size. Export PDF crops it the same way, so the PDF can take its place in a document. A document typeset with pdfLaTeX or LuaLaTeX needs no such PDF: `\includegraphics{plot.eps}` is converted the same way while it is typeset, and again when the EPS file changes ([Shell escape](#shell-escape)). Other PostScript files keep their page size, as set by the file (`setpagedevice`), or else Ghostscript’s default.

### Editing PostScript {#postscript-editor}

- **Colours** for comments and DSC comments (`%%BoundingBox:`), strings (`(…)`, `<…>` and `<~…~>`), names (`/star`), numbers, operators, and the brackets of procedures, arrays and dictionaries.
- **Folding.** A procedure `{ … }` folds, and so does a section from `%%BeginProlog`, or any other `%%Begin…`, to its `%%End…`.
- **Completion** offers PostScript’s operators and the names the file defines, as for MetaPost.
- Hard wrap does not apply.

A PostScript file is edited as text. One with binary data in it, such as an EPS with a TIFF preview, is drawn, but should not be edited and saved.

### What Ghostscript may do {#postscript-limits}

Ghostscript runs in its safe mode (`-dSAFER`), and TeXforge narrows it further:

- **It reads** the file, files in the project (`(header.ps) run` finds a file beside it) and the TeX installation’s fonts and files, and nothing else.
- **It writes no file**, opens no pipe (`%pipe%`) and runs no program. An attempt is an error, listed in Problems.
- **Time and memory.** A file that has not finished within 15 seconds, such as `{} loop`, is stopped, and so is one that runs out of memory. Problems says which; the last drawing stays.

## Metafont {#metafont}

![A Metafont file for a font of two letters: a line set in the font, then each character drawn large with its box and its labelled points.](metafont)

A Metafont file is drawn as Metafont’s proof sheets show it: TeXforge’s own Metafont runs it in proof mode each time it changes, within a few milliseconds for a few characters (all of Computer Modern Roman, 128 characters, in under a tenth of a second). The status bar says *Metafont*. The first page is a line set in the font: a sentence when the font has its letters, else its characters in order. Then each character, from `beginchar` to `endchar`, has a page of its own, drawn large: its pixels, the box `endchar` draws (width, height, depth), the lines of `proofrule` and `makegrid`, and the points `labels` and `penlabels` name. Above it are its code and the character, and the title the character states, if any (*“A”, code 65: The letter A* for `"The letter A";`).

- **Source and drawing**: the Outline lists the characters, and a click on one goes to its `beginchar`; so does ⌘-clicking or double-clicking a character’s page. Metafont itself says where each character begins, so this works when the characters are in a file the font reads (`input chars`): that file opens at the character, and the preview goes on showing the font, of which it is a part. The other way, with the cursor in a character, [[Typeset → Show Cursor in Preview]] (or **Follow**) shows its page, in whichever of the font’s files it is.
- **Characters in the TeX installation**: for a character made in one of the installation’s files, such as Computer Modern’s `romanu.mf` for a copy of `cmr10.mf`, the Outline and a ⌘-click or double-click open that file at the character’s `beginchar`, in a read-only tab ([Files of the TeX installation](#installation-files)). For a character made in a file outside the project and the installation, they go to the line of your file that reads it, and the status bar names the file and the line where the character is.
- **Errors** are listed in Problems and marked in the editor at their line, with Metafont’s message. The status bar says *Stopped:* and the error, and the last drawing without an error stays, its first page marked with the error.
- **Files it reads**: the project’s files and the TeX installation’s Metafont sources, as `mf` finds them: `input cmbase`, a parameter file such as `cmr10` (which runs `generate roman`), `input logo10`. Plain Metafont and its modes are built in.
- **Nothing is written** and nothing is run: the GF file, the log and the font metrics stay in Metafont’s memory. A Metafont file is not exported.
- **A file that does not finish** within 10 seconds (`forever:` with no `exitif`) is stopped, and Problems says so.

A Metafont file in a folder with `.tex` files, a font for its documents, is drawn only while its tab is shown: the file list’s *main* mark stays on the document, and the document’s pages come back, as they were, with any other tab. A folder with neither a `.tex` file nor a MetaPost file opens with its Metafont file shown.

The editor knows Metafont as it knows MetaPost (MetaPost grew out of it): it colours Metafont’s keywords and plain Metafont’s commands (`beginchar`, `penpos`, `penstroke`, `labels`, `proofrule`, `mode_setup`, `font_size`, …), folds `beginchar … endchar`, macros, loops and conditions, indents by them, and completes Metafont’s words and the macros the file defines. Hard wrap does not apply, and spelling is checked only in comments.
