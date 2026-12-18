# 12 — Testing

Nearly everything in TeXforge has a mechanical definition of correct. The
tests are those definitions, run. Build each oracle before the feature it
judges.

## 1. Engine parity

> With `tf.mode = 0`, `tfpdftex.wasm` and `tfluatex.wasm` produce output
> byte-identical to mp-tikz-wasm's `tex.wasm` and `luatex.wasm` for the same
> inputs, format and arguments.

Outputs compared: `.pdf` (or `.dvi`), `.log`, `.aux` and the other written
files. The corpus of §6, plus mp-tikz-wasm's own test inputs. The only
permitted difference is the banner line if the build stamps one.

This guards "no forked semantics". Every engine patch must leave it green. It
runs on every change under `engines/`.

**Sliced equals whole.** With `TF_MODE_SLICED` and nothing else, a run
driven by `tf_run()` with countdowns of 1, 7, 997 and 100,000 produces the
same bytes as the stock run. With line-granular input on, the same.

## 2. The master oracle

> For any document and any sequence of edits, what the session delivers is
> what a clean build delivers.

Two forms:

**Step.** After each edit of a script, once the session has delivered the
pages of that epoch up to some page *k*: start a fresh engine, seed it with
the same world *and the same generation*, run it without checkpoints to page
*k*. Every page bundle (the bytes of every object), every diagnostic, and
the overlay up to that point must be identical.

**Settled.** When the session reports `settled`: one clean pass seeded with
the session's generation reproduces every page and writes generated files
equal to that generation (a fixpoint). And for corpus documents marked
*convergent*, a clean build from no generated files, looped until stable, has
the same pages.

**As built (session beta)**, both forms also compare what the client was
told beyond the pages: every destination the clean run has placed on the
pages the client holds must be at the client (merged from the
`destinations` messages), at the same page and position; when the page
holding the cursor's line was delivered after the cursor last moved, the
last unasked `forward` reply must be what forward search over the clean
run's records finds (checked where the line is on those pages exactly); an
unasked reply with follow off, or the same one twice in a row, is an
ordering violation. Engine diagnostics are compared without the tools'
(kind `tool`), which a clean engine run does not have; at settled, the
tools' diagnostics the client holds must be the conductor's. `tf fuzz`
reports how many destinations and unasked replies were compared.

Byte equality is the right standard, not a relaxation of it. A restored
checkpoint is the same memory a clean run would have, so object numbers,
offsets and every byte must agree. Any difference is a bug in the journal,
the checkpoint store or the host state, and is worth finding.

**How it is run.** `tf replay` applies an edit script to a project through
the real session and records what was delivered; a reference mode produces
the clean results; a comparer reports the first difference with the page,
the object and the journal entry before it.

**Edit scripts** come from three sources:

- *recorded*: real editing sessions captured from the app (opt-in, local);
- *synthetic typing*: insert the characters of a paragraph one at a time,
  with backspaces, at random places in random files;
- *fuzzed*: random insertions, deletions, line joins and splits, pastes of
  TeX fragments (including broken ones: unbalanced braces, a stray `\end`),
  file creation, deletion and renaming, edits to `.bib` files, with random
  pauses so that edits land at every phase of the conductor: mid-slice,
  mid-pass, during a tool. In a document that externalises its TikZ
  pictures, also the pictures as such: code changed, pictures added,
  removed, copied and named.

A failing script is minimised automatically (delete edits while it still
fails) and kept as a regression test.

**Shell escape and TikZ's figures** (`19-tikz-externalisation.md` §5.5, the
owner's decision). A script says the level its session is opened with
(`EditScript.shellEscape`, default `off`; `tf fuzz` takes `--shell-escape`,
else the project's `[build] shell-escape`, else `off`). Above `off` the
session has the distribution's runner and makes figures in wait mode, and
each reference run gets the same runner, its figure requests answered by
figure jobs of the reference's own, made afresh for each world; a run that
asked for a figure not made yet is started again once its figures are made.
Three things differ from the other documents:

- no step check while a figure is pending in the session, which shows the
  picture inline meanwhile (`tf fuzz` counts them as `figures`);
- the reference's diagnostics are compared as the session shows them
  (`FigureWork.shown`);
- each settled state whose generation holds figures is also compared with a
  clean run from that generation without its figure files, every figure made
  anew (`anew`), where every such job made one: seeded with the session's
  generation, the reference would take a stale figure in it as state.

`compare.ts` is unchanged. The corpus document is `tikz-external`. TikZ's
figures also have their own oracle,
`core/test/integration/tikz-external.oracle.test.ts` (`19` §9.3), in
background mode with the writer, and `tikz-native.test.ts` compares with TeX
Live 2025 (`19` §9.4).

## 3. Preview fidelity

> Preview mode changes how the PDF is written, never what is on the page.

- **Streams.** For every corpus page, the content stream written in preview
  mode is byte-identical to the stream written by the same engine without
  preview mode and with compression set to 0 in the document.
- **Pixels.** Draw each page two ways with the same renderer at 144 dpi: from
  its bundle (`08-preview.md` §2), and from the engine's complete ordinary
  PDF. The bitmaps must be identical. A font embedded whole and the same font
  subset have the same outlines.
- **Geometry.** Page boxes, link rectangles and destination positions agree
  with the ordinary PDF's.
- **A second opinion.** A sample of pages from the ordinary PDF drawn by
  native `mutool` and by `pdftoppm` must be within a small perceptual
  distance of the preview's. This catches a renderer problem, not an engine
  problem.

## 4. Hard wrap

`09-editor.md` §5: token equivalence, end-to-end equivalence of typeset
output, idempotence, locality. Property-based (`fast-check`), with generators
for LaTeX-like text: words, commands, braces, inline mathematics, comments at
line ends, `\verb`, `\\`, items, nested environments, protected
environments, blank lines, Unicode of different widths.

Plus a golden-file suite of paragraphs with their expected fill and sentence
forms, which is where the abbreviation list and the structural-line rules
are pinned down and reviewed by eye.

## 5. Performance gates

`tf bench` runs fixed scripts and reports distributions. The numbers of
`PLAN.md` §6 are gates in CI on a fixed runner, with a 20 % tolerance, and
are reported, not gated, on other machines.

| Measure | Script |
| --- | --- |
| Keystroke to page shipped (core only) | type 200 characters mid-paragraph on page 40 of the 300-page book; p50, p95 |
| Keystroke to pixels | the same, through the app with a hidden window and the real raster path |
| Cold open, warm open | open, first page |
| Whole-document pass | after one edit on page 1 |
| Checkpoint take and restore | by memory size |
| Memory | peak resident, checkpoint store bytes, after 10 minutes of the typing script |
| Rasterise | visible tiles of a text page, a mathematics page, a TikZ page |

Every result goes into `docs/15-verified-findings.md` with the date, the
machine and the command.

## 6. The corpus

In `corpus/`, each with a manifest: engine, whether it is convergent, which
features it exercises, expected page count. The manifest format, and how to add
the owner's documents, are in `corpus/README.md`; `node corpus/lib/verify.ts`
builds every document natively and checks it against its manifest.

| Document | Exercises |
| --- | --- |
| `hello` | the smallest LaTeX document |
| `plain` | plain TeX, no LaTeX at all, `\bye` |
| `article` | sections, `\ref`, `\pageref`, table of contents, footnotes, floats |
| `book-300` | generated: 300 pages, 12 `\include`d chapters, index, bibliography, hyperref |
| `math` | amsmath displays, numbered equations, `\eqref`, cleveref |
| `tikz` | pictures, a pgfplots axis, externalisation off |
| `tikz-external` | `\tikzexternalize` at restricted shell escape: seven pictures made into `figures/`, one in the page head, one used twice; the fuzzer edits its pictures |
| `beamer` | overlays: many pages per source frame |
| `biblatex-biber`, `natbib-bibtex` | both bibliography routes |
| `index-glossary` | makeindex with two indexes and a glossary |
| `fontspec` | LuaLaTeX, OpenType text and mathematics fonts, features |
| `microtype` | protrusion and expansion under pdfTeX |
| `verbatim-write` | `filecontents`, `\write` then `\input`, `listings`; one file written on two streams |
| `includeonly` | `\includeonly` switching |
| `errors` | recoverable errors of each common kind; one fatal |
| `graphics` | PNG, JPEG and PDF images, one used twice, one from the TeX tree |
| `pdf-figures` | PDF figures as papers have them: versions 1.3 to 2.0, object streams, a page of many, boxes, trims, one in a TikZ node, one on two pages; regenerated versions for the fuzzer |
| `line-endings` | LF, CR LF, bare CR, and a last line with no line ending (docs/05 §4.3) |
| `shell-escape` | restricted (makeindex run by the document) and full (`\write18`, refused until granted) |
| `nonconvergent` | a document that never settles |
| `longtable-multicol` | output-routine-heavy packages |
| `l3doc-source2e` | the LaTeX kernel's own documentation: large, and opens one file on two streams |
| `pgfmanual` | 1,300 pages of everything, LuaLaTeX, restricted shell escape (run weekly, not per commit) |
| *the owner's own books and papers* | reality (kept outside the repository; a manifest points to them) |

`book-300` is generated by a script with a fixed seed so that benchmarks are
comparable. `l3doc-source2e` and `pgfmanual` are built in place from the TeX
Live tree and never copied.

Edit scripts for the master oracle, the fuzzer and the benchmarks come from
`corpus/lib/edit-script.ts`: synthetic typing and fuzzed edits, each a pure
function of the document's files and a seed.

## 7. Unit tests without an engine

Each core module has a property suite that needs no wasm:
`05-vfs-and-journal.md` §9, `06-checkpoints.md` §8, `07-conductor.md` §10.
These run in seconds and are what an agent runs while working.

## 8. Robustness

- **Kill tests.** Kill the core process at random moments during `tf replay`;
  the session must come back and satisfy the master oracle.
- **Abort tests.** Trigger the watchdog (an endless `\loop`), an out-of-memory
  (a macro that grows a token list without bound), a fatal error at each
  phase. The instance must be restored and the next edit served correctly.
- **Corrupt cache.** Truncate or flip bytes in persisted checkpoints; they
  must be rejected by checksum, never restored.
- **Soak.** Eight hours of the fuzzed script on `book-300`; memory must stay
  under the cap and the oracle must hold at the end.

## 9. CI

| Job | Runs |
| --- | --- |
| On every push | typecheck, unit suites, engine parity on the small corpus, master oracle with 200 fuzzed edits on four documents, wrap properties |
| Nightly | the full corpus, 20,000 fuzzed edits, preview fidelity, performance gates |
| Weekly | `pgfmanual`, soak |
| Platforms | Linux x64 for everything; macOS arm64 and Windows x64 for the unit suites, the oracle on the small corpus, and the packaged app's smoke test |

The engines are built once per change to `engines/` and cached by content
hash; other jobs download them.
