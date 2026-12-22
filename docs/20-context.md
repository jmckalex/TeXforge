# 20. ConTeXt LMTX

ConTeXt is typeset by LuaMetaTeX, its own engine, built for WebAssembly like
the others (`tfluametatex`, `04-engine-abi.md` §11), with the ConTeXt of the
TeX Live installed on the computer. TeXforge ships the engine only: no ConTeXt
macros, fonts or interface files. Only LMTX (`mkxl`) is offered; MkIV, which
runs on LuaTeX, is not.

Stages 1 and 2 of `handover/context-trial.md` made whole runs, as `context`
does them, and the editor; live typing (§2a) typesets a ConTeXt document as a
LaTeX one is, with checkpoints, through a patch series in
`engines/patches/luametatex/` and TeXforge's Lua module for ConTeXt
(`engines/src/tf-lmtx.lua`, `04-engine-abi.md` "LuaMetaTeX").

## 1. Which documents

`engineFor` (app, `shared/standalone.ts`) chooses ConTeXt for a main file

1. whose magic line says `% !TeX program = context` (`project.engine =
   "context"` in `.texforge.toml` likewise), or
2. that has `\starttext`, `\startcomponent` or `\startproduct` before any
   `\documentclass` and no `\documentclass` at all.

The engine is a `DocumentEngine` (protocol): `EngineName` and the engine kinds
of the TeX trees are unchanged, so nothing that knows only LaTeX and plain TeX
engines had to learn a fourth kind. The Engine menu lists **ConTeXt (LMTX)**
after the LaTeX and plain TeX engines; its command id comes from `ENGINE_LIST`
like theirs.

## 2. The session

`Session` hands every message of a project opened with `engine: 'context'` to
a `ContextSession` (`core/src/session/context-session.ts`), which speaks the
same protocol: status, pages, sync, diagnostics, structure, names, forward and
inverse search, resources (the log), export. It opens the distribution and
prepares the cache tree (§3); then, with an engine that has the live mode, it
hands everything to the live session (§2a). Without (stage 1's build, or
`TEXFORGE_CONTEXT_LIVE=0`) it runs whole passes itself, with no checkpoints
and no conductor:

- A change (`files`, or a file changed on disk) waits for 300 ms of quiet,
  then starts a job; a change during a job abandons it between passes and
  starts again from the newest text.
- A job is `ContextJob` (`context-run.ts`): passes of the whole program, as
  `mtx-context` runs them, until the `.tuc` stops changing or nine passes
  (`CONTEXT_MAX_PASSES`). Each pass starts from the project as it is in the
  editor (the VFS's overlay rolled back to its start), with the previous
  pass's `.tuc` promoted into it, and runs `luametatex` whole (`runWhole`)
  with the arguments `mtx-context` gives it (`contextArgs`: `--fmt`, `--lua`,
  `--c:currentrun`, `--c:kindofrun`, `--c:synctex` and the rest). The
  `.tua` it writes becomes the next pass's `.tuc`.
- When a job ends the session reads its PDF's pages (`pdf-pages.ts`: page
  boxes and a digest of each page's content, from the PDF's own objects), and
  sends a `page` (`output.kind: 'pdf-file'`, the whole PDF) and `sync` for
  each page whose digest or sync records changed. The preview shows them as
  it shows any PDF page.
- A TeX error does not stop the pass, as in TeXforge's LaTeX runs
  (`carryOn`: ConTeXt's directive `system.quitonerror=no`; `context` itself
  stops at the first error): the pass finishes its pages and reports the
  error. ConTeXt keeps the last `.tuc` after an error, so the passes stop
  there. A fatal Lua error still ends the pass.
- The status says `typesetting`, then `settling` with `pass N`, then
  `settled` with the number of passes, or `failed`.

A pass takes 0.3 to 1.5 s for a short document, in the core's thread. A
second thread would keep the core free for other projects during a pass; it
has not been needed yet.

## 2a. Live typing

`ContextLive` (`core/src/session/context-live.ts`) is the LaTeX session's
machinery for a ConTeXt document: an `EngineHost` and a `Conductor`, the
journal, checkpoints, preview pages and diagnostics, in an actor loop. Which
engine can: `contextLiveEngine` (the manifest lists the patches, and
`tf-lmtx.lua` is beside the engine).

- The host is made by `contextHostOptions`: no format of the trees
  (`EngineHostOptions.run`: kind `luametatex` and ConTeXt's command line), the
  module as `--lua` (copied into the cache tree's `formats/`, where it loads
  ConTeXt's own `cont-en.lui`), ConTeXt's environment, the cache tree as `/v`,
  `.tuc` and `.tua` generated files. Every pass has the command line of a first
  pass (`--c:currentrun=1`): a pass resumed from a checkpoint has no number.
- Between passes the `.tua` becomes the `.tuc` (`tucTool`, a tool of the rerun
  loop run after every pass, `Tool.everyPass`): the loop sees the `.tuc` change
  as it sees a `.bbl` change and takes the next pass from the checkpoint before
  the `.tuc` was read (ConTeXt reads it at the start: the boot). A pass that
  writes what the last one did settles; a short document settles in two.
- Errors are as in whole runs: ConTeXt's `system.quitonerror=no`, so TeX goes
  on and a fatal Lua error ends the run. The engine reports each error with
  its file and line (patch 0006); the log is not read for them.
- Pages are PDF objects (`pdf-objects`), as pdfTeX's preview has them, labelled
  with the number ConTeXt prints (`\userpageno`), with SyncTeX by page.
- The Outline is read from the generation's `.tuc` when the run settles;
  forward and inverse search use the pages' SyncTeX, their lines moved to the
  text as it stands. Typeset from Scratch starts a new timeline with no
  `.tuc`. An export is a whole run (`ContextJob`) on the text as it stands, in
  a VFS of its own, from the live passes' `.tuc`: the PDF `context` makes.

Measured (made-up documents of a page or three): the first open settles in
about 1 s once the cache tree is there; a key typed on page 2 sends page 2
again within a few tens of milliseconds (ten deliveries in 1.5 s of typing at
a key every 150 ms, `e2e:context`).

## 3. The cache tree

ConTeXt finds its files through its own resolvers and a file database, never
kpathsea, and keeps caches of its own. TeXforge keeps one tree of them per
engine build and set of TeX trees, under
`<data>/texmf-var/context/<key>/` (`host/context-var.ts`), mounted at `/v`:

| Folder | What |
| --- | --- |
| `cache/` | `TEXMFCACHE`: the file database (`mtxrun --generate`) and the font caches of the seeding run |
| `formats/` | `cont-en.fmt` and `cont-en.lui` (`luametatex --ini` on `cont-en.mkxl`) |
| `home/`, `var/`, `config/` | `HOME`, `TEXMFVAR`, `TEXMFCONFIG`, kept inside the tree |
| `context-var.json` | the manifest, written last, with the sha256 of `cont-en.fmt` and `cont-en.lui` |

It is made once, in the preparation worker (`prepare.ts`, job `context`):
about 12 s for TeX Live's texmf-dist (the file database), 1.3 s for the
format, and 1.3 s for the seeding document (`CONTEXT_SEED_DOC`: Latin Modern
in its usual shapes and its math, whose font caches a document's first run
would otherwise make at every session, about 0.5 s). Only this preparation
writes the tree on disk. A document's runs (whole, live, export) see it
through the session's one view (`contextVarDisk`): read, never written, and
what they write (the caches of other fonts) kept in memory for the session.
Before the tree is used, the format and its start-up are checked against the
manifest's sha256 (`contextVarReady`; about 15 ms); a tree that fails is made
again. The module `tf-lmtx.lua` is compared with the engine folder's before
each use (`installContextModule`). ConTeXt reads `texmfcnf.lua` from the trees, with every variable it
names set first in the environment: the trees at `/t/<n>`, the cache at `/v`.
TeX Live's `texmfcnf.lua` also names macOS's font folders by host paths;
`TTFONTS` and `OPENTYPEFONTS` replace them, so system fonts come only through
the trees of role `fonts`.

The trees are opened as LuaTeX's (`CONTEXT_TREES`): the same exclusions, the
computer's font folders, AFM kept. A tree without ConTeXt LMTX (MiKTeX, a
basic TeX Live) gets a message saying what is missing and how to get it,
before anything runs (`contextLayout`).

## 4. Diagnostics

`context-log.ts` reads ConTeXt's log:

- `tex error on line N in file F:` with the `! message` before it: an error
  at that line (`kind: 'tex'`), with the help text ConTeXt prints after its
  listing.
- `lua error on line N in file F:` with the message after it (`kind:
  'tool'`, "Lua error: …").
- `mp error`/`metapost error` likewise.
- `(\end occurred inside a group …)`: a warning.
- Overfull and underfull boxes: warnings without a place (ConTeXt's log does
  not give their lines).

A file name is the project's when it is relative, under `/p/`, or the
project's host path; anything else (the trees) has no `file`. A run that
failed without a recognised error gets one error with the terminal's last
lines.

## 5. Structure, search, names

- **Outline**: from the `.tuc` (`context-tuc.ts`). It is a Lua chunk; the
  session parses its table constructors (no Lua is run) and takes the
  sections from `structures.lists.collected` with their metadata in
  `job.packed.index`. Level is ConTeXt's minus two (chapter 1, section 2);
  the page is the entry's real page; the file and line come from matching the
  titles against the `\start<head>[title=…]` and `\<head>{…}` of the sources,
  in order. Labels come from the references.
- **Forward and inverse search**: ConTeXt writes SyncTeX itself
  (`--c:synctex`), with names relative to the project; the session maps lines
  through the edits made since the job's text, as the LaTeX session does.
- **Completion**: the names come from the user's own ConTeXt, read at run
  time: `tex/context/interface/mkiv/context-en.xml` (`context-names.ts`),
  about 3000 commands with their arguments, `\start…`/`\stop…` pairs for
  environments; nothing of ConTeXt's is shipped. The LaTeX table the editor
  ships is not offered in a ConTeXt document.

## 6. The editor

`editor/src/context.ts`: a stream language for ConTeXt (comments, commands,
`\start…`/`\stop…` as keywords with the environment's name, math), with
MetaPost highlighted inside `\startMPcode`, `\startuseMPgraphic` and the other
`MP` environments (a few tokens only, in `context-mp.ts`: one function, which
a full MetaPost language in the editor can replace), Lua inside
`\startluacode`, and the verbatim environments
(`\starttyping`, `\startTEX`, …) left plain. `\startX` folds to its `\stopX`.
The pane switches a TeX file to it when the session's engine is ConTeXt
(`setTexLanguage`); `.mkxl`, `.mkiv`, `.mkvi` and `.mkii` files are always
ConTeXt. Hard wrap refuses a ConTeXt document (`wrap/src/scan.ts`), as before.

## 7. The engine and its gate

`gate-luametatex.sh` (with `gate-luametatex.ts`) runs three made-up documents
(`engines/test/context/`: plain text and sections; lists, a formula, a
footnote, a table of contents and references; MetaPost graphics and Lua) and
requires:

1. The WebAssembly engine, run twice with the clock fixed, writes
   byte-identical PDF, `.tuc` and SyncTeX.
2. Its PDF is the same as TeX Live's native `context` with the same date and
   trailer id (`--nodates`, `--trailerid`, run with its own cache in the
   scratch folder), after both are rewritten by `qpdf --qdf` and the parts
   that differ between two runs of native `context` itself are masked: the
   font subsets' six-letter tags, the XMP document and instance uuids, the
   trailer `/ID`. One more is masked: the platform the engine names in the
   XMP metadata (`linux-64`, Emscripten's, against `osx-arm`), with the
   length of that stream and the cross-reference offsets it moves.

Byte-identical against native was not possible: native ConTeXt's subset tags
and uuids are random in every run (seeded from the time), so two native runs
differ from each other. The WebAssembly engine's are fixed by the stopped
clock.

With a build that has the live mode (§2a) the gate also typesets each document
live, through `EngineHost` with `contextHostOptions`, sliced small (997 units
of the engine's clock), each pass from the last checkpoint before what
changed, and requires:

3. Without preview: the PDF and `.tuc` byte-identical to the whole runs'.
4. A word put into a line half-way through: typeset again from a checkpoint
   after the start, the PDF byte-identical to the edited document typeset live
   from the start.
5. With preview: as many pages as the whole run, each page's objects in the
   object store, SyncTeX for each, and `qpdf --check` finds the PDF sound.

The gate checks the sha256 that `SOURCES.lock` pins for `tfluametatex.wasm`,
that `tf-lmtx.lua` is `engines/src`'s and the one the manifest names, and
installs the files into `engines/dist` only where there is no copy yet (a new
build goes in after the old files are taken out).

## 8. Security

- The engine reads the project, the trees and its cache tree only, through
  the same TFFS and VFS as the other engines: the project through
  `OutsideAccess` as the LaTeX session (links out are followed, outside files
  as the project's settings say), the trees read-only, and `/v` through the
  session's view, whose writes stay in memory (§3).
- No program runs: `--shell-escape` is not passed, and `system()` and
  `popen()` are `tf_system.c`'s, which refuses. The build fails if the module
  contains `child_process`.
- Every socket call is refused at the imports (`luatex-imports.ts`
  `SOCKET_SYSCALLS`), as for LuaTeX: ConTeXt's `--socket` is not passed and
  LuaSocket cannot connect. The build fails if the module does not import the
  socket and clock functions by name.
- The clock: `TfMode.CLOCK` stands it still at the run's date, so a run is
  reproducible (subset tags and uuids included).

## 9. What is not there

- In live typing, the log's warnings (overfull boxes, a group left open)
  are not diagnostics: only the errors the engine reports. Whole runs read
  them from the log (§4).
- A line boundary is missed where ConTeXt's macros look past the end of a
  line; an edit there is typeset from the checkpoint before, a little earlier.
- Files outside the project are read when allowed, but a change to one does
  not start a run (only the project's files are watched for a ConTeXt
  session).
- Hover previews of references, Go to Definition, hard wrap, the LaTeX-only
  tools (bibliography, index).
- MkIV, and ConTeXt from MiKTeX.
