# TeXforge — Master Plan

**Audience:** the engineer (human or model) building this. Read this file, then
[`docs/15-verified-findings.md`](docs/15-verified-findings.md) so you know what
has been measured and what is only designed, then
[`docs/00-START-HERE.md`](docs/00-START-HERE.md) for the reading order.

**Status (2026-12-13):** design complete, nothing built. Two feasibility spikes
have run and pass (`spikes/checkpoint-resume/`).

---

## 1. What TeXforge is

A cross-platform (macOS, Windows, Linux) editor for TeX and LaTeX with a live
preview that follows the text as it is typed, in the tradition of Textures and
Texifier. The preview is the real typeset document: the same engine, the same
line breaks, page breaks, cross-references and fonts that a command-line build
gives.

Two things set it apart from Texifier:

1. **Source that works with git.** The editor hard-wraps and indents as you
   type, by fill column or by sentence, with the choice stored per project
   ([`docs/09-editor.md`](docs/09-editor.md)).
2. **The real engines.** pdfTeX and LuaTeX from TeX Live, compiled to
   WebAssembly, not a reimplementation. What typesets on a TeX installation
   typesets here.

## 2. The idea

The owner's proposal was: TeX optimises one paragraph at a time, so a keystroke
mostly changes one paragraph; detect what else it could change (line count,
counters, cross-references) and update only that; and keep the output in a
parsed form in memory instead of writing a PDF and reading it back.

The design keeps both aims and changes the mechanism.

**Rewind, do not predict.** Working out what a keystroke *could* affect needs a
model of TeX's semantics, and any such model is wrong for some macro package.
Instead the engine itself is rewound to the moment just before it read the
changed line and run forward again on the new text. Everything before that
moment is unchanged by construction; everything after is recomputed by TeX, so
it is exact by construction. No analysis of the document is involved.

This works because a TeX engine compiled to WebAssembly keeps its whole state
in one block of linear memory, and at the top of TeX's main loop
(`big_switch`) nothing of that state is on the machine stack. A copy of the
memory taken there is a complete checkpoint, and calling the main loop again on
a restored copy resumes the run. **This is verified** on both engines: paused,
rolled back and restored into a fresh instance, the output is byte-identical to
an uninterrupted run (§5 below).

**Pages straight from the engine's memory.** The engine runs with its real PDF
back end. Each PDF object is captured as it is written; a page is handed to the
renderer as a small in-memory PDF holding only that page's objects. Fonts are
embedded once, whole, the first time they are used. Nothing is written to disk,
and no document-sized file is ever parsed.

**Why this is fast enough.** Measured on the owner's machine with the existing
WebAssembly engines: pdfLaTeX typesets a page of text in about 2 ms and
LuaLaTeX in about 9 ms; restoring a checkpoint takes 5 to 16 ms. A keystroke
therefore costs a restore (which can be done ahead of time), a few lines to a
page of typesetting, and one page render.

**What is deferred.** Stopping early when the re-run reaches a state identical
to the previous run's ("early cut-off"), and reusing the untouched rest of a
page, are the natural next optimisations. They are designed
([`docs/16-later-stages.md`](docs/16-later-stages.md)) but not needed for the
first release, because a whole 300-page pass costs about a second.

## 3. Shape of the solution

```
 ┌────────────────────────── Electron renderer ──────────────────────────┐
 │  Editor (CodeMirror 6)          Preview                               │
 │  hard wrap, LaTeX support       virtualised pages, tiles              │
 │        │ edits, cursor                ▲ bitmaps                       │
 │        │                       raster workers (MuPDF, wasm)           │
 └────────┼──────────────────────────────┼───────────────────────────────┘
          │  session protocol (docs/03)  │ page bundles: PDF objects
 ┌────────▼──────────────────────────────┴───────────────────────────────┐
 │  Core (Node utility process) — one actor thread per open project      │
 │                                                                       │
 │   Conductor ── decides what to run, from where, how far (docs/07)     │
 │      │                                                                │
 │   Journal + VFS ── what the engine read and wrote; which checkpoints  │
 │      │             an edit leaves valid; the rerun loop (docs/05)     │
 │   Checkpoint store ── memory snapshots as shared 4 KiB pages (docs/06)│
 │      │                                                                │
 │   Engine host ── tfpdftex.wasm / tfluatex.wasm: the TeX Live engines  │
 │                  plus a small set of hooks (docs/04)                  │
 │   Tools ── bibtex.wasm, makeindex.wasm, native biber (docs/10)        │
 └───────────────────────────────────────────────────────────────────────┘
        TeX tree: the local TeX Live, or a built-in tree + on-demand fetch
```

The boundary between the two boxes is an engine-neutral **session protocol**:
files change, a target is requested, pages and diagnostics come back. The
WebAssembly engines are the first implementation. The owner's Rust engine
TeX+ (`~/Source/TeX+`), which has native checkpoints and early cut-off for
pdfTeX, can be a second one later without changing anything above the boundary
([`docs/03-session-protocol.md`](docs/03-session-protocol.md) §6).

## 4. Decisions taken

| Question | Decision | By |
| --- | --- | --- |
| Engines in the first release | pdfTeX and LuaTeX, one shared engine interface. XeTeX later. | owner |
| TeX tree | The machine's TeX Live when there is one; otherwise a built-in tree with missing packages fetched on demand. | owner |
| Hard wrap | Fill-column and sentence-per-line, chosen per project. | owner |
| Licence | Open source, GPL-compatible. With MuPDF in the app the distributed whole is AGPL-3.0-or-later. | owner |
| Relation to TeX+ | Engine-neutral protocol, WebAssembly engines first. | owner |
| App shell | Electron (uniform V8 and Chromium on all three systems; Node for the core). | design |
| Renderer | MuPDF (wasm) on per-page in-memory PDFs. PDFium is a drop-in alternative behind the same interface. | design |
| Editor component | CodeMirror 6. | design |
| Concurrency | One single-threaded actor per project, running the engine in slices of a few milliseconds. | design |
| Engine source | mp-tikz-wasm's pinned TeX Live 2025 sources and build route; TeXforge's hooks as numbered patches in this repository. | design |

## 5. What is verified

Run on 2026-12-13, Apple M4 Max, Node 23, Emscripten 6.0.9, the engines of
mp-tikz-wasm 0.5.1. Details and how to reproduce:
[`docs/15-verified-findings.md`](docs/15-verified-findings.md).

| Claim | pdfTeX | LuaTeX |
| --- | --- | --- |
| Pause at `big_switch`, resume in place, hundreds to thousands of times: output identical | yes | yes |
| Snapshot, run on, roll back, finish: output identical | yes (3 spans) | yes (3 spans, two font setups) |
| Restore a snapshot into a brand-new instance and finish: output identical | yes | yes |
| Typesetting speed, plain text with hyperref | ~2 ms/page | ~9 ms/page |
| Start-up before the first page | ~130 ms | ~550 ms (4.7 s with uncached EB Garamond) |
| Memory | 128 MiB | 128–650 MiB |
| Snapshot / restore, whole memory copied | 11 ms / 8 ms | 9–34 ms / 3–16 ms |
| Memory touched per page (4 KiB pages) | 1.7 MiB | 2.6–4.7 MiB median, spikes to 83 MiB |
| Stored size of a per-page delta (XOR + zstd) | ~140 KiB | not measured |

Not yet verified, in order of risk: the preview PDF back end with fonts
embedded eagerly; rendering per-page PDFs with MuPDF at the target latency;
line-granular input through the host; timings on slower hardware and on
Windows. Each is an early milestone with a go/no-go gate
([`docs/13-milestones.md`](docs/13-milestones.md)).

## 6. Budgets

On an M4-class laptop; a 2019 four-core Intel laptop is allowed three times
these.

| Path | Budget |
| --- | --- |
| Keystroke to pixels, text page, pdfLaTeX | p50 30 ms, p95 60 ms |
| Keystroke to pixels, text page, LuaLaTeX | p50 60 ms, p95 120 ms |
| Open a project seen before, to first page | 300 ms (the first open of a day re-runs the preamble: LaTeX reads the date at once) |
| Open a new project, to first page | 2 s pdfLaTeX; 6 s LuaLaTeX with fonts never seen |
| Whole document consistent again after an edit, 300 pages of text | 1.5 s pdfLaTeX; 5 s LuaLaTeX |
| Checkpoint overhead on a background pass | 10 % of run time |
| Checkpoint memory, default cap | 2 GiB |

## 7. Milestones

Detail, dependencies, briefs and acceptance tests are in
[`docs/13-milestones.md`](docs/13-milestones.md).

| Stage | Milestones | Gate |
| --- | --- | --- |
| 0 Foundations | M0 repository; M1 pdfTeX engine interface; M2 VFS and journal; M3 checkpoint store; M4 conductor and headless `tf`; M5 preview back end | The master oracle: after any sequence of edits, the incremental result equals a clean build, page for page |
| 1 Application | M6 Electron shell; M7 preview; M8 editor and hard wrap; M9 LuaTeX; M10 TeX tree and tools; M11 export, persistence, packaging | A real book project edits live on all three systems |
| 2 Speed | M12 standby engine and anticipatory checkpoints; M13 write tracking and compressed checkpoints; M14 renderer | The budgets of §6 hold in CI |
| 3 Optional | M15 early cut-off; M16 page-tail reuse; M17 TeX+ back end, LuaHBTeX, XeTeX, DVI documents, browser build | Each has its own gate; none blocks a release |

## 8. Non-negotiables

1. **Exactness.** The preview shows what a clean build of the current text
   shows, or it shows a page marked stale. It never shows an approximation as
   if it were current. Every optimisation must preserve this, and the master
   oracle ([`docs/12-testing.md`](docs/12-testing.md) §2) tests it.
2. **No forked semantics.** Every change to an engine is a numbered patch with
   a comment saying why. With TeXforge's hooks inactive, each engine must
   produce output byte-identical to mp-tikz-wasm's, and so to TeX Live's.
3. **Determinism.** Same inputs, same bytes. The clock, the random seed and
   every file read are inputs recorded in the journal. Checkpointing depends on
   this, and so does every test.
4. **The typed text is never at risk.** The engine, the renderer and the core
   can crash, hang or be killed without the editor losing a character. They run
   in other processes and are restarted from a checkpoint.
5. **The project directory stays clean.** Auxiliary files live in memory and
   in the cache. Only an export writes into the project.
6. **Licence compliance.** The engines are GPL and MuPDF is AGPL; the app ships
   their licences and offers their source
   ([`docs/11-app-shell.md`](docs/11-app-shell.md) §6).
