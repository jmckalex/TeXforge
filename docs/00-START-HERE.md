# 00 — Start here

For whoever builds TeXforge. `PLAN.md` says what it is and why it is shaped
this way; this file says how to read the rest and how to work.

## 1. Reading order

1. `PLAN.md`: the idea, the decisions, the milestones.
2. `docs/15-verified-findings.md`: what was measured. Trust it over any
   estimate elsewhere in these documents.
3. `docs/02-architecture.md`: the components and what passes between them.
4. The document for the subsystem you are building, and the two it touches.
5. `docs/12-testing.md`: the oracles. Read §2 whatever you are building.
6. `docs/13-milestones.md`: your work package, its dependencies and its gate.

| Document | Subject |
| --- | --- |
| `01-product.md` | What the user sees; what is in and out of scope |
| `02-architecture.md` | Processes, packages, data flow |
| `03-session-protocol.md` | The engine-neutral interface between the app and a typesetting back end |
| `04-engine-abi.md` | The hooks added to pdfTeX and LuaTeX, and how the engines are built |
| `05-vfs-and-journal.md` | Files, the journal of what the engine read, validity of checkpoints, the rerun loop |
| `06-checkpoints.md` | Storing and restoring engine memory |
| `07-conductor.md` | From an edit to pixels: what runs, from where, how far, in what order |
| `08-preview.md` | Page bundles, rasterising, the viewer, source synchronisation |
| `09-editor.md` | The editor and the hard-wrap specification |
| `10-tex-distribution.md` | TeX trees, formats, packages on demand, external tools, export |
| `11-app-shell.md` | Electron, processes, security, packaging, licences |
| `12-testing.md` | Oracles, harnesses, corpus, performance gates |
| `13-milestones.md` | Work packages |
| `14-risks.md` | Risks and open questions |
| `15-verified-findings.md` | Measurements |
| `16-later-stages.md` | Early cut-off, page-tail reuse, TeX+, other engines |
| `17-code-listings.md` | Program code: listings, minted, highlighting |
| `18-scripting.md` | Snippets and scripts: the snippet language, JavaScript in QuickJS, commands, safety |
| `19-tikz-externalisation.md` | TikZ externalisation: figure sub-jobs, exactness, the write into the project (design) |
| `20-context.md` | ConTeXt LMTX: LuaMetaTeX in WebAssembly, whole runs and passes, the cache, diagnostics, Outline, completion |
| `21-graphics-files.md` | MetaPost, Metafont and PostScript files: their sessions, the worker and its limits, labels, proof sheets, the editor's modes |
| `22-tikz-editor.md` | A picture editor for TikZ in a window of its own: reading a picture by a parse checked against an instrumented run, minimal edits written back, the picture session, the tools, a staged plan (design; mockup in `mockups/tikz-editor.html`) |
| `23-mcp.md` | The MCP server for an AI assistant: stage A (stdio, one confined project, a headless session, read-only tools, the open tabs and open-at-line through the app's own launch), the lock on shared preparation, and what stage B (the open window) needs |
| `24-tikz-cd.md` | tikz-cd commutative diagrams in the picture editor: three added capture records (arrow, grid, cell), a grid mode of the picture window, edits by one map of places; stages C1 to C6. |
| `25-table-editor.md` | A table editor for `tabular` and its relatives: a lossless parse and the logical grid, minimal edits in the author's manner, cells measured from SyncTeX's alignment boxes, commands in the editor and a window over the typeset table, where each capability goes, a staged plan in agent-hours (design; stage 1 built: `packages/tables`, `tf table report`) |
| `26-pgfplots.md` | pgfplots axes in the picture editor: an axis read from its text, its limits and data-to-canvas map from added capture records, plots matched to what the run drew, edits of limits, labels, style, inline data points, plots and the legend; plot mode and Insert → Plot… (design; stage P1, the model in `packages/tikz`, built) |
| `27-ai-side-bar.md` | The AI side bar: the two kinds of model (an OpenAI-compatible server, the Claude Code program), the tools of TeXforge's MCP server with the project's permission and the side bar's own rules, edits as one undo step, what is sent and when, settings and keys, tests |

## 2. Vocabulary

Used with exactly these meanings throughout. Where TeX+ already has a word for
the same thing, it is the same word.

**Quiescent point.** The top of the engine's main loop (`big_switch`) at
nesting depth zero. The only place the engine may pause, and the only place a
checkpoint may be taken.

**Slice.** One call of `tf_run()`: the engine runs from one quiescent point
to a later one and returns.

**Checkpoint.** A complete engine state at a quiescent point: the memory
image, the open streams and the marks that say how much of each output existed.
Kinds: `boot` (format loaded), `preamble` (just before `\begin{document}` is
read), `page` (after a shipout), `line` (at a line boundary of a source file).

**World.** Everything the engine can read: the project's files at their
current text, the generated files of the current generation, the TeX tree, the
clock. Edits change the world.

**Journal.** The ordered record of what the engine asked of the world during a
run and what it was told: files opened, lines read, lookups that failed, the
time.

**Frontier.** For an open input file at some moment, the offset of the first
byte the engine has not been given.

**Valid.** A checkpoint is valid in a world if every journal entry before it
would be answered the same way in that world.

**Overlay.** The files a run writes (`.aux`, `.toc`, `.log`, …). They live in
memory, layered over the project, and never reach the project directory.

**Generation.** One set of generated files used as input. When a completed
run's overlay differs from what that run read, the overlay becomes the next
generation and the affected part is run again: the rerun loop.

**Timeline.** One run of the engine from boot to its current point, with its
checkpoints. A rollback starts a new **epoch** of the timeline; pages carry the
epoch that produced them.

**Stale.** A page from an earlier epoch that the current epoch has not yet
replaced. It is shown, marked, until its replacement arrives.

**Settled.** The run reached the end of the document and the rerun loop found
nothing more to do. Every page is current and every cross-reference is right.

**Page bundle.** The PDF objects that make up one page, as the engine wrote
them, plus references to shared resources (fonts, images).

**Hot zone.** The source lines near the cursor, where line checkpoints are
kept.

**Early cut-off.** Stopping a re-run when its state equals the previous run's
at the same place, and reusing that run's tail. A later stage
(`16-later-stages.md` §1).

## 3. How to work

**Tests are oracles, not expectations.** Almost everything here has a
mechanical definition of correct: the engine with hooks off equals
mp-tikz-wasm's; a paused run equals an uninterrupted one; an incremental
result equals a clean build; a re-wrapped source typesets to the same pages.
Build the oracle before the feature. Never weaken an oracle to make a test
pass; if an oracle is wrong, say why in the commit that changes it.

**Measure before optimising, and write the number down.** New measurements go
into `15-verified-findings.md` with the machine, the date and the command.
Budgets are in `PLAN.md` §6; a milestone that misses one says so.

**Engine patches are small, numbered and explained**, as mp-tikz-wasm's are.
One concern per patch. Each says in a comment what it does and why, and each is
covered by the parity test (`12-testing.md` §1).

**Leave a handover.** Each work package ends by writing
`handover/<package>.md`: what exists, what was verified and how, what is
unfinished. The root `HANDOVER.md` is the merged state of the whole project,
kept by whoever is coordinating, so the next session can start cold.

**Share the machine.** Several agents work at once. Follow the rules at the
top of `13-milestones.md`: stay in the directories you own, cap compile jobs
and test workers, and take the lock for engine builds and for `npm install`.

**Do not modify `~/Source/mp-tikz-wasm` or `~/Source/TeX+`.** They are read
as sources and as references. If a change there would help, describe it in
`HANDOVER.md` for the owner.

**Conventions.** TypeScript, strict, ES modules, Node 23 or later, run
directly by Node's type stripping (so: erasable syntax only, no `enum`, no
parameter properties, `import type` for types, relative imports with their
`.ts` extension). `tsc --noEmit` checks; nothing is compiled in development.
`vitest` for tests. C for engine glue, in the style of the file it sits
beside. Prose and Markdown hard-wrapped at 80 columns, which is what this
project is for.

**Version control.** The repository was initialised on 2026-12-13 (branch
`main`). At the owner's request the coordinator commits each work package
once its gate has been re-verified, one commit per package, with a message
that says what changed and how it was verified. Agents working on a package
do not run `git add`, `git commit` or any other git command that changes
state: several work in this tree at once, and a commit made mid-flight would
sweep up someone else's half-written files. Nothing is pushed.

## 4. What is settled and what is not

Settled, do not reopen without new evidence: the decisions in `PLAN.md` §4;
checkpoints as memory snapshots at quiescent points; the journal's definition
of validity; the master oracle.

Open, and expected to move as measurements arrive: every number marked as a
default (page size, slice length, checkpoint spacing, cache caps); the tile
scheme of the preview; whether the standby engine lives in the actor's thread
or its own; how fonts reach the renderer (`04-engine-abi.md` §7 gives a
primary and a fallback).

If a document here turns out to be wrong, fix the document in the same commit
as the code. A design that disagrees with the code is worse than none.
