# ConTeXt

TeXforge typesets ConTeXt documents with ConTeXt LMTX, the version TeX Live ships, and its engine, LuaMetaTeX, built for WebAssembly. The ConTeXt itself (its macros, its fonts, its interface) is the one installed with your TeX Live: nothing of ConTeXt comes with TeXforge but the engine.

## Which documents {#context-documents}

A document is typeset with ConTeXt when its `.texforge.toml` entry or the project’s engine is `"context"`, when it has a `% !TeX program = context` line, or, with neither, when it has `\starttext`, `\startcomponent` or `\startproduct` and no `\documentclass` ([Which engines](#which-engines)). [[Typeset → Engine → ConTeXt (LMTX)]] chooses it for the document shown. An environment file (`\startenvironment`) is not a document of its own: typeset the component or product that uses it.

## Typing is live {#context-runs}

A ConTeXt document is typeset as you type, as a LaTeX document is: TeXforge keeps checkpoints through the run, and a change typesets again from the last checkpoint before it, so a word typed on page 2 changes page 2 within a few tens of milliseconds. Passes go on until ConTeXt’s `.tuc` file stops changing, as `context` runs them (a short document settles in two), so references, the table of contents and page numbers settle as they do there. [[Typeset → Typeset from Scratch]] also forgets the `.tuc`, so the next run starts as a first run.

The first time a TeX installation is used with ConTeXt, TeXforge makes ConTeXt’s file database and format in its own data folder, which takes several seconds; the fonts a document uses are prepared on its first run. Your own ConTeXt’s caches are not touched.

## What works {#context-works}

- **Errors** go to Problems and the editor with their file and line, TeX’s and Lua’s alike, with ConTeXt’s help text. After a TeX error the run goes on to the end of the document, as LaTeX’s do in TeXforge (`context` on the command line stops there), so the pages are still shown; references keep the last good run’s values until the error is fixed.
- **Clicking the preview** goes to the source line, and the cursor’s place in the source is found in the preview, through the SyncTeX ConTeXt writes.
- **The Outline** lists the chapters and sections, from the `.tuc`, and goes to each one’s line.
- **The editor** colours ConTeXt as ConTeXt: `\start…` and `\stop…` as environments, the MetaPost in `\startMPcode` and its siblings, the Lua in `\startluacode`, and `\starttyping` as verbatim text. A `\start…` folds to its `\stop…`. Files ending `.mkxl`, `.mkiv` or `.mkvi` are coloured the same way in any project.
- **Completion** ([Completion](#completion), with ⌃Space) offers ConTeXt’s commands with their arguments, read from the interface file of your ConTeXt when the document opens.
- **[[File → Export PDF…]]** typesets the document whole, as `context` does on the command line, and writes that PDF.
- **Fonts** are found as ConTeXt finds them: in your TeX trees, and in the fonts installed on your Mac.
- **The log** of the last pass, and the terminal’s text, are in the log panel.

## What does not work yet {#context-limits}

- Warnings that ConTeXt writes only to its log, such as an overfull line or a group left open at the end, are not listed in Problems.
- Hard wrap leaves ConTeXt files alone ([Wrapping](#hard-wrap)).
- ConTeXt cannot run programs: `\executesystemcommand`, external filters and the like are refused, as shell escape is for LaTeX without permission ([Shell escape](#shell-escape)).
- The quick look at a reference when the pointer rests on it is LaTeX’s only.
- MkIV (ConTeXt on LuaTeX) is not offered: ConTeXt LMTX is the ConTeXt TeX Live installs by default.

## When ConTeXt is not there {#context-missing}

TeXforge needs a TeX Live with ConTeXt LMTX: a full installation has it, and a smaller one gets it with the `collection-context` collection (in TeX Live Utility, or `sudo tlmgr install collection-context`). MiKTeX’s ConTeXt is not supported. Without it, the document shows a message saying what is missing.
