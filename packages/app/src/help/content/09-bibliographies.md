# Bibliographies and indexes

Citations, bibliographies, indexes and glossaries need programs run between TeX’s passes. TeXforge runs them for you, only when their inputs have changed, and typesets again only the part of the document that reads what they wrote.

## The rerun loop {#the-rerun-loop}

On the command line, a document with citations and an index is built by a loop, run by hand or by latexmk: typeset, run BibTeX or biber and makeindex, typeset again, and repeat until the `.aux`, `.toc`, `.bbl` and `.ind` files stop changing. TeXforge runs the same loop, with two differences:

- **Only what is needed runs.** Each tool runs only when the inputs it depends on have changed.
- **Only the part that read the change is typeset again.** A pass that only changes the index starts again from where the index is read, not from the first page.

The status bar says what is running: *Running BibTeX…*, *Running Biber…*, *Making the CSL bibliography…* or *Making the index…*, and *Updating cross-references (pass 2)…* while TeX runs again. If the files still differ after five passes without an edit, the loop stops, as latexmk does, and reports which files did not settle.

Editing a `.bib` file in TeXforge counts as a change like any other.

## BibTeX {#bibtex}

TeXforge runs BibTeX itself, with the standard styles, natbib, and any `.bst` file in the project or in TeX Live. Its `.bbl` is the same, byte for byte, as TeX Live’s `bibtex` writes, and so is its `.blg` but for the first line, which names the program that wrote it: “This is biblify, compatible with BibTeX 0.99d”. It runs inside TeXforge, like the engines, so it needs no permission, and it reads files where TeX Live’s `bibtex` would.

A style that goes wrong stops with BibTeX’s own message in the Problems list: a style that calls itself without end, for example, stops with *you’ve exceeded BibTeX’s function-call depth*.

A document with more than one bibliography, made with multibib (`\newcites`), bibunits or bibtopic, gets each of them: as latexmk does, TeXforge runs BibTeX on every `.aux` file the document writes for a bibliography of its own, not only on the main one.

A citation of an entry not cited before is resolved at once on the page you are typing: TeXforge runs BibTeX as soon as the page with the new `\cite` has been typeset, and the page is made again with the citation right. The rest of the document follows with the ordinary passes, and so do a removed citation, and entries whose number moved because of the new one.

| Tool | Runs again when | Not when |
| --- | --- | --- |
| BibTeX | the citations, `\bibliography` or `\bibliographystyle` change, or a `.bib` or `.bst` file it read changes | only a page number or a cross-reference changes |
| biber | the `.bcf` file biblatex writes changes, or one of its data sources changes | the `.bcf` and the data are as before |
| CSL | the style, data or citations in the `.aux` file change, or a data file changes | only a page number or a cross-reference changes |
| makeindex | an index or glossary file it reads changes (they hold page numbers, so moving an indexed word to another page counts) | the files are as before |

## A bibliography shared by every paper {#shared-bibliography}

Many people keep one `.bib` file for all their papers, outside any one project. TeXforge reads it as TeX Live does:

- **By its full path:** `\bibliography{/Users/you/Documents/refs/all}`, or a path that climbs out of the project, such as `\bibliography{../refs/all}`.
- **Through a symbolic link** in the project, to the file or to its folder. The side bar shows the link with a small arrow, and saving the file in TeXforge writes to the file the link points to.
- **From your own TeX tree:** a file in `~/Library/texmf/bibtex/bib/` is found by name.

When the file changes, because you added an entry in another program, the citations are brought up to date. Citation completion reads the same file, wherever it is. If you have set projects to ask before reading outside their folders, TeXforge asks first ([Files outside the project](#files-outside-the-project)).

## biber {#biber}

biblatex uses biber by default. TeXforge runs its own biber, which writes the same `.bbl` as biber 2.21, the version that comes with TeX Live 2025, for biblatex 3.21. Like BibTeX it runs inside TeXforge, so it needs no permission, works on every platform, and reads data sources outside the project as the engines do ([A bibliography shared by every paper](#shared-bibliography)). Data sources on the network are refused.

biblatex and biber come in matched versions. If a document’s biblatex is another version than 3.21, its `.bcf` file is one TeXforge’s biber does not read: the Problems list says so, naming biblatex 3.21, and the citations stay unresolved. Update biblatex, or set the project to use the biber installed with your TeX Live: in **Project Settings…**, **Biber**: *Installed on this computer*, which is `biber = "native"` in the `[build]` table of `.texforge.toml`.

The installed biber is a large program that runs on your computer with your permissions, so TeXforge runs it only in a project you have allowed to run programs ([Programs](#programs)). Until then the document is typeset without its bibliography: citations show as their keys, and a notice at the top of the window explains and offers **Allow for This Project…**. Once allowed, it runs in a new temporary folder, never in the project, with only the files it needs copied in; of what it writes, only new or changed plain files are taken back, into memory. A run that takes longer than two minutes is stopped. On Windows it is not run: TeXforge’s own biber is used.

`bibliography` in the `[build]` table of `.texforge.toml` chooses the program: `"auto"` (the default) runs biber when biblatex asks for it, CSL when the citation-style-language package does, and BibTeX otherwise; `"bibtex"` and `"biber"` choose one; `"none"` runs none.

## CSL styles {#csl}

The citation-style-language package formats citations and bibliographies with CSL styles, the styles of Zotero and Mendeley: `\cslsetup{style = apa}` and `\addbibresource{refs.bib}`. TeXforge makes its bibliography as `citeproc-lua` would, with the same `.bbl`, from a style and locale in the project or in TeX Live (the package comes with fifteen styles, and any `.csl` file in the project can be named). Data can be `.bib`, CSL-JSON or YAML files.

## Indexes and glossaries {#indexes}

makeindex, also TeXforge’s own build, handles:

- the main index, from the `.idx` file, of makeidx and imakeidx, with a style chosen as below;
- the further indexes of imakeidx (`\makeindex[name=…]`), each with its options;
- the glossaries of the glossaries package that are declared in the `.aux` file, each with its style;
- the list of symbols of nomencl.

xindy is not supported.

### The index’s style {#index-style}

A makeindex style, a `.ist` file, changes how the index looks: a heading for each letter, dots between an entry and its page numbers, and the like. The main index gets its style in one of two ways.

- **From the document, with imakeidx:** `\makeindex[options=-s mystyle]`. TeXforge gives makeindex the options imakeidx asks for: `-s` with a file name, and the ordering options `-l`, `-c`, `-g` and `-r`. It does so whether shell escape is on, when imakeidx runs makeindex itself, or off.
- **From the project:** `index-style` in the `[build]` table of `.texforge.toml`, or *Index style* in [[Project → Project Settings…]], such as `index-style = "house.ist"`. With makeidx, a document has no way to name a style (on the command line it is given to makeindex by hand, or by latexmk), so it needs this setting. When the document names a style too, the project’s is used, and the document’s other options are kept.

The style is a file name, or a path inside the project’s folder written with `/`. makeindex looks for it in the project first, then in the TeX trees, and adds `.ist` to a name without it. If it is in neither place, the Problems tab says so, naming the file and the setting, and the index is made without it. When the style file changes, the index is made again, as it is when its entries change.
