# Bibliographies and indexes

Citations, bibliographies, indexes and glossaries need programs run between TeX’s passes. TeXforge runs them for you, only when their inputs have changed, and typesets again only the part of the document that reads what they wrote.

## The rerun loop {#the-rerun-loop}

On the command line, a document with citations and an index is built by a loop, run by hand or by latexmk: typeset, run BibTeX or biber and makeindex, typeset again, and repeat until the `.aux`, `.toc`, `.bbl` and `.ind` files stop changing. TeXforge runs the same loop, with two differences:

- **Only what is needed runs.** Each tool runs only when the inputs it depends on have changed.
- **Only the part that read the change is typeset again.** A pass that only changes the index starts again from where the index is read, not from the first page.

The status bar says what is running: *Running BibTeX…*, *Running Biber…* or *Making the index…*, and *Updating cross-references (pass 2)…* while TeX runs again. If the files still differ after five passes without an edit, the loop stops, as latexmk does, and reports which files did not settle.

Editing a `.bib` file in TeXforge counts as a change like any other.

## BibTeX {#bibtex}

TeXforge runs its own build of BibTeX, with the standard styles, natbib, and any `.bst` file in the project or in TeX Live. Its `.bbl` is the same, byte for byte, as TeX Live’s `bibtex` writes.

A document with more than one bibliography, made with multibib (`\newcites`), bibunits or bibtopic, gets each of them: as latexmk does, TeXforge runs BibTeX on every `.aux` file the document writes for a bibliography of its own, not only on the main one.

A citation of an entry not cited before is resolved at once on the page you are typing: TeXforge runs BibTeX as soon as the page with the new `\cite` has been typeset, and the page is made again with the citation right. The rest of the document follows with the ordinary passes, and so do a removed citation, and entries whose number moved because of the new one.

| Tool | Runs again when | Not when |
| --- | --- | --- |
| BibTeX | the citations, `\bibliography` or `\bibliographystyle` change, or a `.bib` or `.bst` file it read changes | only a page number or a cross-reference changes |
| biber | the `.bcf` file biblatex writes changes, or one of its data sources changes | the `.bcf` and the data are as before |
| makeindex | an index or glossary file it reads changes (they hold page numbers, so moving an indexed word to another page counts) | the files are as before |

## A bibliography shared by every paper {#shared-bibliography}

Many people keep one `.bib` file for all their papers, outside any one project. TeXforge reads it as TeX Live does:

- **By its full path:** `\bibliography{/Users/you/Documents/refs/all}`, or a path that climbs out of the project, such as `\bibliography{../refs/all}`.
- **Through a symbolic link** in the project, to the file or to its folder. The side bar shows the link with a small arrow, and saving the file in TeXforge writes to the file the link points to.
- **From your own TeX tree:** a file in `~/Library/texmf/bibtex/bib/` is found by name.

When the file changes, because you added an entry in another program, the citations are brought up to date. Citation completion reads the same file, wherever it is. If you have set projects to ask before reading outside their folders, TeXforge asks first ([Files outside the project](#files-outside-the-project)).

## biber {#biber}

biblatex uses biber by default. biber is a large program that comes with TeX Live and runs on your Mac with your permissions, so TeXforge runs it only in a project you have allowed to run programs ([Programs](#programs)). Until then the document is typeset without its bibliography: citations show as their keys, and a notice at the top of the window explains and offers **Allow for This Project…**. The notice appears once per project, not at every keystroke.

Once allowed, biber runs in a new temporary folder, never in the project, with only the files it needs copied in; of what it writes, only new or changed plain files are taken back, into memory. Data sources on the network are refused, and a run that takes longer than two minutes is stopped.

`bibliography` in the `[build]` table of `.texforge.toml` chooses the program: `"auto"` (the default) runs biber when biblatex asks for it and BibTeX otherwise; `"bibtex"` and `"biber"` choose one; `"none"` runs neither.

## Indexes and glossaries {#indexes}

makeindex, also TeXforge’s own build, handles:

- the index of makeidx, from the `.idx` file, with a `.ist` style if the document uses one;
- the further indexes of imakeidx, with their options;
- the glossaries of the glossaries package that are declared in the `.aux` file;
- the list of symbols of nomencl.

xindy is not supported.
