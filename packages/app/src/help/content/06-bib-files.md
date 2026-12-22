# Editing a .bib file

A `.bib` file opens in an editor of its own kind. It is still the plain text you would see in any other editor, and TeXforge keeps it as you wrote it: opening, folding and saving change nothing, not the spacing, not the order of the fields, not the line ends. Comments, `@string`, `@preamble` and `@comment` stay where they are.

## Colours {#bib-colours}

Each part of an entry has its colour: the type (`@article`), the key, the field names, the values, `@string` names and the abbreviations that use them, numbers, and TeX commands inside a value. A line starting with `%`, and any text between entries, is shown as a comment, as BibTeX treats it. [[Edit → Toggle Comment]] puts `%` in front of lines here too.

Spelling is checked in the fields that hold prose, such as `title`, `booktitle`, `note` and `abstract`, and in comments; keys, names, journals and the other fields are left alone.

Hard wrap does not apply in a `.bib` file, whatever the project’s choice: a long title stays on its line. The editor’s header shows hard wrap as paused while a `.bib` file is shown.

## Folding entries {#bib-folding}

[[View → Fold All Entries]] shows each entry as one line: its key, its authors, its year and its title, in columns, so a long bibliography can be read like a list. One author is shown by surname, two as “Skyrms and Smith”, more as “Nash et al.”; editors are marked “(ed.)”. A click on a folded entry opens it, and so does moving the cursor into it. [[View → Unfold All Entries]] opens them all. The triangle beside an entry’s first line folds and opens that entry alone.

![A .bib file with its entries folded, and its entries listed in the Outline.](bib-files)

Folding changes only what is shown. A file always opens with its entries open.

## The entries in the Outline {#bib-outline}

While a `.bib` file is in the editor, the side bar’s Outline tab ([[View → Outline]]) lists its entries instead of the document’s headings: each entry’s key and year, its authors and its title. The list follows the file as you type.

- **Filter** shows only the entries that have every word you type, in the key, any author, the year, the title or the type, accents and capitals ignored: `nash 1950` finds Nash’s paper of 1950.
- **Sort** puts the entries in the order of the file, or by key, first author or year.
- A click on an entry puts the cursor on its key, opening the entry if it was folded. The entry the cursor is in is marked.

## Typing an entry {#bib-typing}

Typing `{` or `"` closes it, as `{` does in a `.tex` file. Return after the key of a new entry (`@article{nash1950equilibrium,`) indents the next line as the file’s other fields are indented, and puts the entry’s closing brace on a line of its own.

[[Edit → Rename Label or Citation Key…]] works with the cursor on an entry’s key, and changes it in the `.bib` file and in every citation of it ([Renaming a label or a citation key](#rename-key)).

## Writing entries {#writing-entries}

**A new entry.** Type `@` at the start of a line between entries: the list offers the entry types, each with the fields it requires. Choose one, or type the whole type (`@article`) and press Tab: the entry is written in the file’s own layout (its indentation, `=` lined up or not, braces or quotes, the closing brace where the file puts it), with the type’s required fields. The cursor starts at the key; Tab, or Return, goes to each value in turn, Shift-Tab back, and Shift-Return makes a new line inside a value. If you leave the key empty, TeXforge makes it when you Tab or Return past the last field or press Escape, as your key pattern says ([Citation keys](#bib-keys)): at first, the first author’s surname, the year and the first word of the title that is not a little word such as “the” (`nash1950equilibrium`), with b, c, … added when another entry in the project’s `.bib` files has it.

Where a type takes one of several fields (`author` or `editor`; in biblatex, `year` or `date`, `journaltitle` or `journal`), the template has the one the file uses most. The types and fields are BibTeX’s, and biblatex’s when the project’s documents load biblatex. `@string` gives an abbreviation’s template.

**From the menu.** [[Edit → BibTeX → New Entry]] lists the common types. Choosing one writes its template in the same way, after the entry the cursor is in (or at the cursor, between entries), set apart from its neighbours as the file sets its entries apart. **Other Type…** writes `@` there and offers every type.

![A new entry from its template, the key and the values to fill in, and the names the project already uses offered for the author.](bib-writing)

**Completion inside an entry.** Where a field begins, the list offers the field names the entry’s type takes: its required fields first, then the optional ones, then others the file uses. Choosing one writes `name = {}`, lined up with the entry’s other fields, the cursor between the braces. In a value, the list offers what the project’s `.bib` files already have, so that a name or a journal is written the same way everywhere:

- in `author`, `editor` and the other name fields, whole names as they are written (`Nash, John F.`), the one being typed after each `and`;
- in `journal`, `booktitle`, `publisher`, `address`, `school`, `institution` and the like, the values already used;
- in `month`, `jan` to `dec`; outside braces, the abbreviations of `@string`;
- in `crossref`, the keys of the project’s entries.

**Pasting entries.** Entries copied from Google Scholar, a publisher’s page, Zotero or another file are written in the file’s layout as they go in, their fields in its order, each value’s text as copied. A pasted key is kept, unless another entry in the project has it, or it cannot be a key (a space in it, say), or there is none; then the entry gets a key made from it, and the notice says so. The notice’s **Paste as Is** puts the text back as it was copied. Text that is not complete entries is pasted as it is, and so is anything pasted inside an entry. [[Edit → Paste and Match Style]] always pastes the text as it is; **Settings → Bibliography Files → Lay out pasted entries** turns the layout off.

**Make Key.** [[Edit → BibTeX → Make Key]] gives the entry at the cursor the key your pattern makes from it ([Citation keys](#bib-keys)). When the old key is cited anywhere in the project, the key is not changed at once: the Rename dialog opens with the new key filled in, so that every citation changes with it once you have seen them ([Renaming a label or a citation key](#rename-key)).

**Tidying.** [[Edit → BibTeX → Tidy Entry]] writes the entry at the cursor again in the file’s layout, learnt from all its entries; [[Edit → BibTeX → Tidy File]] does so for every entry and says how many changed. The fields go in the order of **Settings → Bibliography Files → Field order** when it names some (`author, title, journal, year`), the others after them; otherwise in the order the file’s entries of that type usually have. Every value is kept exactly as written, and so is each `%` line inside an entry, which stays above its field. An entry with a mistake in it is left as it is.

**Sorting.** [[Edit → BibTeX → Sort Entries by Key]], [[Edit → BibTeX → Sort Entries by Author and Year]] and [[Edit → BibTeX → Sort Entries by Year and Author]] put the entries in order. Each entry moves whole, with the comment directly above it; `@string` and `@preamble` go before the entries, where BibTeX needs them; what comes before the first entry and after the last stays where it is. Entries are separated as the file usually separates them.

Undo takes back each of these in one step. They work in a `.bib` file; elsewhere they say so.

## Citation keys {#bib-keys}

TeXforge makes a key for each entry it adds. At first it makes them as Google Scholar does: the first author’s surname, the year and the first word of the title that is not a short word such as “the” or “on”, in lower case without accents (`nash1950equilibrium`, `vanfraassen1980scientific`).

To make them your own way, write a pattern in [[TeXforge → Settings…]], section Bibliography Files: **Citation keys** for one author, and, if you want them different, **Keys for two authors** and **Keys for three or more authors** (an empty one is as the first). A pattern is text with variables in it:

| Variable | What it stands for | Example |
|---|---|---|
| `%a` | the first author’s surname, in lower case, letters only | `nash`, `vanfraassen`, `smithjones` |
| `%A` | the same, capitalised; a hyphen is kept | `Nash`, `VanFraassen`, `Smith-Jones` |
| `%b`, `%B` | the second author’s surname | `skyrms`, `Skyrms` |
| `%c`, `%C` | the third author’s surname | `milnor`, `Milnor` |
| `%n`, `%N` | every author’s surname, with the text in square brackets after it between them; without brackets, nothing between them | `%N[/]`: `Lewis/Skyrms/Nash`; `%n[-]`: `lewis-skyrms-nash`; `%N`: `LewisSkyrmsNash` |
| `%y` | the year, four digits (from `year`, else from `date`) | `1950` |
| `%t` | the first word of the title that is not a short word, in lower case | `equilibrium` |
| `%T` | the same, capitalised | `Equilibrium` |

Everything else in a pattern is kept as it is. When an entry has no authors, its editors stand in for them. Accents and TeX’s accent commands are taken out (`G{\"o}del` gives `Godel`), and so are a name’s spaces (`van Fraassen` gives `VanFraassen`) and apostrophes.

For example, the patterns `%A:%y`, `%A/%B:%y` and `%A/etal:%y` make `Nash:1950` for one author, `Lewis/Skyrms:1996` for two and `Nash/etal:1950` for three or more; a list of authors that ends with “and others” counts as three or more.

![The key patterns in Settings → Bibliography Files, and the keys they make for the three made-up entries of the Examples line.](bib-keys)

- **A part the entry lacks** is left out, with the separator before it: `%A/%B:%y` gives `Nash:1950` for one author, and `%A:%y` gives `Nash` when there is no year. A key never begins or ends with a separator. If a pattern gives nothing at all for an entry, the key is made as Google Scholar does, and an entry with no author, year or title gets `key`.
- **A key already used** gets `b`, then `c`, … at its end: `Nash:1950b`.
- **What a key cannot hold.** A pattern with a space or any of `, { } ( ) " # ' = \ ~`, or a `%` before a letter that is not one of the variables, is not saved: the Settings window says why. The line **Examples**, below the patterns, shows the keys they make for three made-up entries, and changes as you type.

Keys you have already written are never changed.

## Adding an entry from a DOI or arXiv ID {#bib-doi}

[[Insert → References → Add Entry from DOI or arXiv…]] makes an entry from a paper’s DOI or arXiv ID, so that you need not type it. Paste the DOI or ID into the field in any of its usual forms: `10.1073/pnas.36.1.48`, `doi:10.1073/pnas.36.1.48`, a `doi.org` address, a journal’s address with the DOI in it, or a reference with its DOI at the end; `2101.01234`, `2101.01234v2`, `arXiv:hep-th/9901001`, or an `arxiv.org/abs/…` or `/pdf/…` address. If the DOI or ID is selected in the text when you choose the command, the field starts with it. Under the field TeXforge shows the DOI or ID it has read. **Fetch** asks for it, and the entry is shown exactly as it will be added. **Add** adds it; **Cancel** adds nothing.

![The entry fetched for an arXiv ID, shown before it is added.](bib-doi)

- **What is sent.** Only the DOI or the arXiv ID: the DOI to `doi.org`, which passes the request on to the registry that holds the DOI (Crossref or DataCite), and the arXiv ID to arXiv (`export.arxiv.org`). The request names only TeXforge and its version (TeXforge/{{version}}). It carries no cookies and nothing about you or your project: not your name, your file or the text around the cursor. As with any connection, those services see your network address and the time. Nothing is sent until you press Fetch.
- **The entry.** Its key is made as TeXforge makes keys ([Citation keys](#bib-keys): `nash1950equilibrium` unless you choose another form); if a `.bib` file of the project already has that key, the new one becomes `nash1950equilibriumb`. It is written the way the file’s own entries are written: their indentation, the case of the field names, braces or quotes, the order of the fields. The service’s formatting is tidied: italics and other formatting in a title become `\textit{…}` and the like, `&amp;` becomes `\&`, the month becomes BibTeX’s abbreviation (`jan`), a page range gets `--`, and a `url` that only repeats the DOI is left out, as are `issn`, `keywords`, `abstract` and `copyright`. Accented letters and other characters are kept as the service gives them.
- **From arXiv.** The entry is a `@misc` with the authors, title and year of the first version, and `eprint`, `archiveprefix` and `primaryclass`. If the paper has been published, arXiv’s record gives the published version’s DOI, which goes in `doi`, and its journal reference, which goes in `note`. **Use Published Version** then fetches the entry for that DOI instead, keeping the arXiv fields.
- **In a .bib file**, the entry goes after the entry the cursor is in, or at the end of the file. It goes into the editor like typing: one [[Edit → Undo]] takes it out again, and the file is saved when you save it.
- **In a .tex file**, the entry goes at the end of the document’s bibliography, the `.bib` file named by `\bibliography` or `\addbibresource`. If the document names more than one, the dialog asks which. The `.bib` file opens in a tab with the entry added, not yet saved. Then a citation of the new key goes in at the cursor, with the citation command the document used last (`\citep`, `\parencite`, …; else `\cite`). If the cursor is inside a citation, the key joins its list. If the bibliography is outside the project folder, where TeXforge does not write, or does not exist yet, or the document names none, the entry is put on the clipboard for you to paste, and a notice says so; the citation still goes in.
- **Already there.** If a `.bib` file of the project already has the same paper (the same DOI, or the same arXiv ID in `eprint`, `url` or `journal`), nothing is added. The dialog shows that entry and its key, with **Cite It** in a `.tex` file and **Go to It** in a `.bib` file.
- **When it fails**, the dialog says why: not a DOI or arXiv ID, no such DOI or paper, no connection to the internet, no answer within 20 seconds, or an answer TeXforge cannot use (some registries give no BibTeX for their DOIs).

## A linked bibliography {#bib-linked}

If you keep one bibliography outside your paper folders, a `.bib` file in the project can be a symbolic link to it. The editor opens it and saves to the file the link points to, leaving the link as it is. The tools that write to `.bib` files still treat it as a file outside the project: [[Edit → Rename Label or Citation Key…]] lists it apart, unticked, and asks before changing it, and [[Insert → References → Add Entry from DOI or arXiv…]] puts the entry on the clipboard. Turn on **Treat linked bibliographies as part of the project** in [[TeXforge → Settings…]], Bibliography Files, and they treat it as one of the project’s own `.bib` files: Rename ticks it and changes it without asking first, Find in Project searches it, and Add Entry adds to it. This applies only to a `.bib` file in the project that is itself a link to a `.bib` file; it is off at first, and only you can turn it on ([Files outside the project](#files-outside-the-project)).

## Mistakes caught as you type {#bib-checks}

A moment after you stop typing, mistakes in a `.bib` file are underlined: a red wavy line for an error, an amber one for a warning, a dotted blue line for a hint. The pointer on an underline says what is wrong, in plain words, with a button for the fix where one is safe. Errors and warnings are listed in the side bar’s Problems tab ([[View → Problems]]) too; a click on one goes to it, and its fix button works there as well. A fix changes nothing until you click it, and Undo takes it back in one step.

![A mistyped entry underlined, the fix offered for its missing field, the Problems list, and the marks beside the entries the paper cites.](bib-checks)

- **Errors:** what BibTeX cannot read, such as a missing comma (fix: Add the Comma), an unbalanced brace or an entry never closed; and a key used twice, in this file or in another bibliography the document uses. Keys are compared as BibTeX compares them, capitals ignored.
- **Warnings:** a field the entry type needs and does not have, such as an `@article` with no `journal` (fix: an empty field, written as the entry’s other fields are and where the file’s order puts it, the cursor inside it). The rules are BibTeX’s, or biblatex’s when the document loads biblatex: then `date` does for `year` and `journaltitle` for `journal`. A field the entry’s `crossref` gives counts. Also a field given twice (fix: remove the second); an abbreviation no `@string` defines, here or in the document’s other bibliographies (fix: write it as text, in braces); names separated by commas rather than “and” (fix: “and” between them, when each part is a whole name); and two entries that are probably the same work, with the same DOI or the same title and year.
- **Hints:** a capitalised word in a title that a style printing titles in lower case would change, such as a name or an acronym (fix: protect the word with braces, or every such word in the title); and a page range written with one hyphen (fix: two, `48--49`). Hints are not listed in Problems. **Settings → Bibliography Files → Hints in .bib files** turns them off, and **Check .bib files as you type** all the checks ([[TeXforge → Settings…]]; `"hints"` and `"checks"` in the `"bib"` section of the [settings file](#settings)).

The checks look again only at the entry you change, so they keep up with files of thousands of entries.

## Cited here {#bib-cited}

Beside each entry the paper cites, a small dot in the margin. The pointer on it lists where it is cited: each file and line, with the line’s text around the citation; a click on one opens the file there. The entries the paper does not cite have no dot. A citation counts as soon as it is typed, before the file is saved; one in a comment does not. With `\nocite{*}`, which puts every entry in the bibliography, the entries not cited by their key have a hollow dot. The Outline marks the cited entries with the same dot.
