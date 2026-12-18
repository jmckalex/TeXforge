# Searching the bibliography

The bibliography panel lists the entries of your bibliography, lets you search them, and cites the ones you choose at the cursor. It is for the times when completion after `\cite{` ([Completion](#completion)) is not enough: to browse, to compare several entries, or to cite several at once.

## Opening the panel {#opening-the-bibliography-panel}

[[Insert → References → Cite from Bibliography…]], or the book on the toolbar, opens a small window beside the project’s. Choosing the same item again closes it. When it opens, its search field has the keyboard, so you can start typing at once.

![The bibliography panel with two entries ticked: **Insert 2** cites both at the cursor, with `\citep`.](bibliography)

The panel lists the `.bib` files the document names with `\bibliography{…}` (BibTeX) or `\addbibresource{…}` (biblatex), the same files citation completion reads; when the document names none, it lists the project’s `.bib` files. The files are named at the foot of the panel with the number of entries in each, or the reason one could not be read (not found, or outside the project and not among the files you allowed, see [Files outside the project](#files-outside-the-project)). When a `.bib` file changes, in TeXforge or another program, the panel shows the change a moment later.

Each entry shows its authors (or editors), year, title and where it appeared, with its key below.

## Finding entries {#finding-entries}

Type in the search field to narrow the list. Every word you type must match somewhere in an entry: its key, any of its authors, the year, the title, or the journal, book or publisher. Case does not matter, and accents are optional, so `godel` finds Gödel. Each word may be a regular expression: `^lewis` matches the entries whose key begins with lewis, and `skyrms|lewis` the works of either. Escape clears the search.

## Choosing and citing {#citing}

- **Tick** an entry by clicking it; click again to untick. Ticks stay when you search again, so you can find one entry, tick it, search for another and tick that too. **All** ticks every entry shown, **None** unticks them all. The line under the search field counts the entries shown and ticked.
- **↑ and ↓** in the search field move the highlight through the list; **Shift-Return** ticks the highlighted entry.
- **Insert**, or **Return** in the search field, cites the ticked entries, in the order you ticked them, or the highlighted one when none is ticked. A **double-click** on an entry cites it at once.

**Cite with** chooses the command: `\cite`, natbib’s `\citep` and `\citet`, biblatex’s `\parencite`, `\textcite` and `\autocite`, `\nocite`, or the keys alone, separated by commas. It starts with `\citep` when the document loads natbib, `\autocite` when it loads biblatex, and `\cite` otherwise; the one you choose is remembered for documents that load what it needs.

Where the citation goes:

- With the cursor inside the braces of a citation, such as `\citep{lewis1969|}`, the keys are added to its list, after the key the cursor is in, and a key already there is not repeated.
- Anywhere else, a new citation such as `\citep{lewis1969,skyrms2004}` is written at the cursor, in place of any selected text.

After citing, the ticks are cleared and the keyboard goes back to the text, so you can carry on typing. Escape in an empty search field also gives the keyboard back.
