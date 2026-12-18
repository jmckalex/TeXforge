# The test corpus

Documents that TeXforge is tested against (docs/12 §6), and the library that builds them,
generates the large ones and makes edit scripts for them. Each document is a directory with a
`manifest.json`; everything a test needs to know about the document is in the manifest.

```
corpus/<name>/manifest.json   one per document
corpus/<name>/…               its files (for documents stored here)
corpus/lib/                   list, load, materialise, generate, verify; edit scripts
corpus/test/                  unit tests: npx vitest run corpus
corpus/local/                 the owner's own documents (not in the repository)
corpus/.cache/                generated documents and build outputs (git-ignored)
```

## Commands

```sh
node corpus/lib/verify.ts                    # build every commit and nightly document natively
node corpus/lib/verify.ts --all              # … and the weekly ones (pgfmanual: ~7 minutes)
node corpus/lib/verify.ts --local my-thesis  # one of the owner's documents
node corpus/lib/make-script.ts article fuzz --seed 7 --check > script.json
node corpus/lib/fuzz-check.ts --seeds 1,2,3     # how often fuzzed states stop the run
npx vitest run corpus
```

`verify.ts` builds with latexmk, one document at a time, into `corpus/.cache/verify/<name>/`,
never into the corpus, and checks each job against its manifest: page count, the exact list of
errors (file, line, message), a fatal error where one is expected, required log warnings and
PDF text, and for `nonconvergent` that latexmk gives up after five passes. It prints a table and
writes `corpus/.cache/verify/results.json`.

## The manifest

```jsonc
{
  "name": "article",                  // the directory name
  "title": "One line: what the document is",
  "engine": "pdflatex",               // pdflatex | lualatex | xelatex | pdftex | luatex | xetex
  "main": "main.tex",                 // project-relative
  "convergent": true,                 // docs/12 §2: a clean build looped until stable gives the
                                      // same pages as the session's settled state
  "pages": 6,                         // pages of a native build run to convergence
  "features": ["floats", "pageref"],  // tags: what the document exercises
  "tools": {
    "bibliography": "none",           // none | bibtex | biber
    "index": [                        // makeindex runs between passes
      { "input": "main.idx", "output": "main.ind", "style": "main.ist", "log": "main.ilg" }
    ]
  },
  "shellEscape": "off",               // off | restricted | full (docs/10 §6)
  "schedule": "commit",               // commit | nightly | weekly (docs/12 §9)

  // Optional:
  "source": { "kind": "files" },      // the default; see below
  "expect": {
    "errors": [{ "file": "main.tex", "line": 25, "message": "Undefined control sequence." }],
    "fatal": { "file": "fatal.tex", "line": 100, "message": "Emergency stop.", "alsoInLog": ["…"] },
    "warnings": ["There were undefined references."],
    "text": ["a phrase that must be in the PDF"],
    "nonconvergent": true
  },
  "jobs": [ { "main": "other.tex", "engine": "pdflatex", "pages": 1, "convergent": true } ],
  "alternatives": [ { "file": "main.tex", "options": ["\\includeonly{a}", "\\includeonly{a,b}"] } ],
  "build": {
    "latexmkrc": ["extra latexmkrc lines"],
    "env": { "TEXINPUTS": "{root}/styles//:" },  // {root} is the project root
    "timeoutSeconds": 120
  },
  "notes": "Anything else a test author should know."
}
```

`errors` is exact: the final pass must report these errors, in this order, and no others. A job
expected to stop with a `fatal` error or not to settle must have `convergent: false`. Each entry in
`jobs` is another main file of the same project, with the same fields as the top level (`main`,
`engine`, `pages`, `convergent`, `expect`, `description`, `shellEscape`). `alternatives` are
meaningful substitutions the fuzzer makes as whole units. Unknown fields are rejected, except
`$comment`.

### Sources

| `source.kind` | Files | Example |
| --- | --- | --- |
| `files` (default) | the manifest's directory, except `manifest.json` | most documents |
| `generated` | `generator` run with `seed` into `corpus/.cache/<name>/`; `sha256` pins the output | `book-300` |
| `texlive` | a directory of the local TeX Live, used in place and never copied | `l3doc-source2e`, `pgfmanual` |
| `external` | a project anywhere on disk; `~` is the home directory; `exclude` lists paths to skip | the owner's documents |

## The owner's own documents

Real documents are the best test there is, but they stay where they are and out of the
repository. To add one, make a directory under `corpus/local/` (ignored by git, see the
`.gitignore` there) or under the directory named by `$TEXFORGE_CORPUS_LOCAL`, holding only a
`manifest.json` that points at the project:

```json
{
  "name": "my-thesis",
  "title": "My thesis, as it stands",
  "engine": "lualatex",
  "main": "thesis.tex",
  "convergent": true,
  "pages": 214,
  "features": ["real", "biber", "tikz"],
  "tools": { "bibliography": "biber", "index": [] },
  "shellEscape": "off",
  "schedule": "nightly",
  "source": { "kind": "external", "root": "~/Documents/thesis", "exclude": ["build", ".git"] }
}
```

Set `pages` from a first native build (`node corpus/lib/verify.ts --local my-thesis` reports
it). Local documents are listed only when asked for (`--local`, or `listCorpus({ local: true })`),
so the shared test suites never depend on them. Verification copies the project into
`corpus/.cache/verify/<name>/` and builds the copy; the original is only read.

## Edit scripts

`corpus/lib/edit-script.ts` makes and replays scripts of edits (docs/12 §2–§5). A script is
JSON: `{ format: "texforge-edit-script", version: 1, kind, seed, base, steps }`, where `base`
holds the sha256 of every file the script applies to and each step is
`{ delay, changes, view?, op? }`: wait `delay` milliseconds, send `changes` as one `FilesChanged`
and `view` as one `View`. A change is `{ file, version, edits | text | deleted }`, as in
docs/03 §2: edit offsets are UTF-8 bytes in the file's previous version, ascending and
non-overlapping; inserts and texts are strings, sent as their UTF-8 bytes; versions start at 1 and
only increase per file, across deletions too. `op` says what the step does and is not sent.

- `typingScript(files, { seed })`: a paragraph typed one character per step at random places in
  random `.tex` files, with typos corrected by backspace, `{` closed by the editor, and hard wrap
  at column 80 breaking an earlier space in the same change as the keystroke.
- `fuzzScript(files, { seed, allowFatal, ...manifestFuzzOptions(manifest) })`: insertions,
  deletions, line joins and splits, pastes of TeX fragments (well-formed and broken), refilled
  paragraphs, commented lines, CR LF and bare CR line endings, missing final newlines, undo, the
  manifest's alternatives, files created, deleted, renamed and restored, `.bib` edits, views and
  pauses from milliseconds to twenty seconds. Without `allowFatal` the fuzzer keeps away from
  edits that stop the run (a missing `\input` file, an unclosed verbatim, a damaged
  `\end{document}`); this is a heuristic, measured in `handover/corpus.md`.
- `applyScript(base, script, n)` gives the files after `n` steps (any intermediate state, for a
  reference build); `replay` yields every state; `checkScript` lists everything wrong with a
  script; `toFilesChanged`, `toView` and `toMessages` give the protocol messages.
