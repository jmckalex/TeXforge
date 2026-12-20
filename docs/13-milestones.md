# 13 — Milestones

Work packages sized for one agent each. Every package has an owner directory,
so several can run at once without touching the same files, and an acceptance
gate that is a test, not an opinion.

## Rules for every package

- Read `docs/00-START-HERE.md`, then the documents your package names.
- Write only inside the directories your package **owns**. If you need a
  change elsewhere (a type in `protocol`, a line in another package), make
  the smallest additive change and say so in your handover.
- Do not modify `~/Source/mp-tikz-wasm` or `~/Source/TeX+`.
- Do not run `git` commands that change anything. The owner decides when the
  repository is initialised and what is committed.
- Dependencies: `scripts/locked.sh npm npm install -w <package> <dep>`. Never
  run a bare `npm install` at the root while others are working.
- Be gentle with the machine: at most four parallel compile jobs (`-j4`),
  vitest with `--maxWorkers=2`, and any engine build wrapped in
  `scripts/locked.sh build …` so that only one runs at a time.
- Finish by writing `handover/<package>.md`: what exists, what was verified
  and with which command, measurements with the machine and date, what is
  unfinished, and anything in the design you found to be wrong.
- If the design is wrong, fix the document that specifies your subsystem in
  the same piece of work, and say so.

## Dependency graph

```
M0 ─┬─ M1 ──┬─ M4 ──┬─ M5 ──── M7 ─┐
    ├─ M2 ──┤       ├─ M9          ├─ M11 ── M12 ─ M13 ─ M14
    ├─ M3 ──┘       └─ M10 ────────┤
    ├─ M8a ─────────── M8b ────────┤
    ├─ M7a (renderer feasibility)  │
    └─ M6 ─────────────────────────┘
```

Waves that can run in parallel:

1. M1, M2, M3, M8a, M7a
2. M4, M6, M8b (and M5's engine patches once M1 is in)
3. M5, M9, M10, M7
4. M11, then stage 2

---

## Stage 0 — Foundations

### M0 Repository

**Owns:** root files, `packages/*/package.json`, `packages/protocol`.
**Delivers:** npm workspaces; strict TypeScript run directly by Node's type
stripping, `tsc --noEmit` for checking, vitest; the nine package skeletons of
`02-architecture.md` §3; `protocol` with the types of `03-session-protocol.md`
and the engine-side contracts (`EngineFs`, `EngineEvents`, `CheckpointStore`,
`HostState`); `scripts/locked.sh`.
**Gate:** `npm run typecheck` and `npm test` pass on the empty skeleton.

### M1 pdfTeX engine interface

**Reads:** `04-engine-abi.md`, `15-verified-findings.md`, the spike in
`spikes/checkpoint-resume/pdftex`.
**Owns:** `engines/`, `packages/engine-wasm/`.
**Delivers:**
- `engines/scripts/build-pdftex.sh` producing `tfpdftex.{mjs,wasm}` from
  mp-tikz-wasm's sources and objects plus patches 0001–0006 of
  `04-engine-abi.md` §12 (control block, sliced run by *returning* from
  `main_control`, line boundary and `watch`, `poll`, `tf_read_line`, the
  clock, `tf_diag`);
- TFFS: an Emscripten file-system back end forwarding to an `EngineFs`;
- `Engine` in TypeScript: `create`, `boot(args)`, `run(countdown)`,
  `finish()`, `ctl` accessors, `memory`, `hostState()` / `setHostState()`
  for the stream table, `abort` handling;
- an in-memory `EngineFs` for tests (over a directory on disk plus a map of
  written files).

**Gate:**
1. parity (`12-testing.md` §1) on `hello`, `article` and the spike's
   generated document, against mp-tikz-wasm's `tex.wasm`;
2. sliced equals whole, for countdowns 1 (on `hello`), 7, 997, 100,000;
3. with `tf_read_line`: the bytes handed to the engine are exactly the file's
   lines, and the frontier after each is the offset after its terminator,
   for LF, CRLF and a last line with no terminator;
4. the spike's tests B, C and D re-run through `Engine` and TFFS with the
   yield by return: identical outputs;
5. `watch`: stopping at the boundary before line *n* of an `\input` file
   stops with `line_no = n` and nothing of line *n* consumed;
6. an endless loop is aborted by `poll` within the limit, and the instance
   works again after a restore.

### M2 VFS and journal

**Reads:** `05-vfs-and-journal.md`.
**Owns:** `packages/core/src/vfs/`, `packages/core/src/journal/`,
`packages/core/src/generation/`, and their tests.
**Delivers:** the layered world; handles; the overlay with marks and
truncation; the journal with the entry kinds of §4 and the indexes of §4.2;
`World.apply`; `Timeline.mark` / `rollback`; generations and the rerun
decision of §6 with a pluggable tool interface; an implementation of
`EngineFs` over all of it.
**Gate:** the properties of `05-vfs-and-journal.md` §9, with `fast-check`,
including the three line-end cases of §4.3 and two write streams on one
path. No engine needed.

### M3 Checkpoint store

**Reads:** `06-checkpoints.md`.
**Owns:** `packages/core/src/checkpoint/` and its tests.
**Delivers:** slabs, leaves, reference counts; `take` and `restore` (full and
differential) by comparison; growth; the cap with eviction hooks; cold storage
(XOR with parent, zstd, keyframes); `serialize` / `deserialize`; a benchmark.
**Gate:** the properties of `06-checkpoints.md` §8 on synthetic memory;
measured on 128 MiB with 1.7 MiB dirty: take ≤ 8 ms, full restore ≤ 12 ms on
the reference machine, recorded.

### M4 Conductor and headless `tf`

**Depends:** M1, M2, M3.
**Reads:** `07-conductor.md`, `03-session-protocol.md`, `12-testing.md` §2.
**Owns:** `packages/core/src/conductor/`, `packages/core/src/session/`,
`packages/core/src/actor/`, `packages/cli/`, `corpus/` (the small documents
and the `book-300` generator).
**Delivers:** the engine host wiring M1 to M2 and M3; the conductor with one
instance (§2, §4, §6, §7, §8 of its document; line checkpoints of §3 made on
cursor rest); the session speaking the protocol over a port; `tf watch`,
`tf replay`, `tf bench`; the reference mode and comparer of the master
oracle; the fuzzer. Pages are delivered as whole-PDF byte ranges until M5.
**Gate:** the master oracle, step and settled, on `hello`, `article`,
`book-300` (pdfLaTeX) with 2,000 fuzzed edits and no failure; cross-references
correct at `settled` on `article` after an edit that moves a label across a
page; keystroke-to-page-shipped p50 ≤ 40 ms on `book-300` with one instance,
recorded.

### M5 Preview back end

**Depends:** M1, M4 (and M7a's findings).
**Reads:** `04-engine-abi.md` §7, `08-preview.md` §1–2, `12-testing.md` §3.
**Owns:** `engines/patches/pdftex/0007…0011`, `packages/core/src/objects/`,
`packages/core/src/sync/`.
**Delivers:** preview mode in pdfTeX (compression off, object hook, page
hook, eager whole fonts or the fallback of §7.4, destinations); the object
store with closure and epochs; SyncTeX split by page; `Page` messages with
`pdf-objects`.
**Gate:** preview fidelity (`12-testing.md` §3: streams, pixels, geometry) on
the pdfLaTeX corpus; the master oracle still green with bundles as the
compared output; **go/no-go:** a page's bundle is available within 1 ms of
its shipout, fonts included at first use.

---

## Stage 1 — Application

### M6 Electron shell

**Reads:** `11-app-shell.md`, `02-architecture.md`.
**Owns:** `packages/app/`.
**Delivers:** main, preload, the sandboxed renderer, the core as a
`utilityProcess` with a `MessagePort` to the renderer; open-folder flow;
settings; a window with a placeholder editor and preview wired to the
session; crash-and-restart of the core.
**Gate:** on macOS: open `corpus/article`, see status messages arrive from
the session; kill the core process, it restarts and reopens. A Playwright
smoke test drives it.

### M7a Renderer feasibility (early, parallel with stage 0)

**Reads:** `08-preview.md` §2–3, §8.
**Owns:** `packages/preview/` (`src/assemble/`, `src/raster/`, `bench/`).
**Delivers:** a function that splits an *ordinary uncompressed* pdfTeX PDF
(from the stock engine, `\pdfcompresslevel=0 \pdfobjcompresslevel=0`) into
per-page bundles and shared resources, as a stand-in for the engine hooks;
the assembler of `08-preview.md` §2; a `Rasteriser` over MuPDF; a benchmark
of the three feeding strategies on text, mathematics and TikZ pages.
**Gate:** pixel identity between a page drawn from its bundle and from the
whole PDF; **go/no-go:** visible tiles of a text page at 2× in ≤ 15 ms with
the best strategy, recorded with the alternatives.

### M7 Preview

**Depends:** M5, M6, M7a.
**Owns:** `packages/preview/` (viewer, workers, layers).
**Delivers:** `08-preview.md` §3–6: workers, tiles, caches, the virtualised
viewer, stale markers, scroll anchoring, text layer, links, forward and
inverse search.
**Gate:** in the app, typing in `corpus/book-300` updates the visible page;
keystroke to pixels within the budget of `PLAN.md` §6 for pdfLaTeX;
click-to-source lands on the right line on current and on stale pages.

### M8a Hard wrap

**Reads:** `09-editor.md` §1–6.
**Owns:** `packages/wrap/`.
**Delivers:** the scanner; fill and sentence modes; incremental re-fill;
whole-file formatting; the token-equivalence oracle; a standalone
`tf-fmt` entry point; the golden-file suite.
**Gate:** `12-testing.md` §4: properties green over 100,000 generated cases;
golden files reviewed; idempotent on every `.tex` file found under the local
TeX Live's `doc` tree that the scanner accepts (a few thousand real files),
with token equivalence holding on all of them.

### M8b Editor

**Depends:** M8a, M6.
**Owns:** `packages/editor/`.
**Delivers:** `09-editor.md` §6–7: the CodeMirror configuration, LaTeX
language support, the wrap transaction filter, completion, diagnostics,
multi-file buffers, the change adapter (UTF-8 offsets).
**Gate:** scripted typing sessions in a headless browser: after each
keystroke the document equals what `wrap` computes directly; one undo
restores the state before the keystroke; the changes sent to the core, when
applied to the old text, give the new text.

### M9 LuaTeX

**Depends:** M4.
**Reads:** `04-engine-abi.md` §10, the spike in
`spikes/checkpoint-resume/luatex`.
**Owns:** `engines/patches/luatex/`, `engines/scripts/build-luatex.sh`.
**Delivers:** the same interface for LuaTeX, including preview mode; a
`lualatex.fmt` in PDF mode; the cache tree; garbage-collection handling
before checkpoints.
**Gate:** M1's and M5's gates on the LuaLaTeX corpus; the master oracle with
1,000 fuzzed edits on `fontspec`; memory and checkpoint sizes recorded.

### M10 TeX tree and tools

**Depends:** M4.
**Reads:** `10-tex-distribution.md`.
**Owns:** `packages/texdist/`.
**Delivers:** tree discovery and fingerprints; `texmf.cnf` generation; format
building and caching; BibTeX and makeindex as rerun-loop tools; native biber;
the shell-escape policy and runner; on-demand packages for the built-in tree;
system fonts for LuaLaTeX; `tf doctor`.
**Gate:** `natbib-bibtex`, `biblatex-biber` (with TeX Live present) and
`index-glossary` settle with correct citations and index; with TeX Live
hidden, `article` builds from the built-in tree and a document needing an
absent package installs it; a `full` shell-escape request is refused until
granted.

### M11 Export, persistence, packaging

**Depends:** M7, M8b, M9, M10.
**Delivers:** *Export PDF* (`10-tex-distribution.md` §7); persisted
checkpoints and generations (`06-checkpoints.md` §7); installers for the
three systems; licences panel; the robustness tests of `12-testing.md` §8.
**Gate:** exported PDFs byte-identical to mp-tikz-wasm's for the corpus;
warm open within budget; installers pass their smoke test on each system.
**Persistence as built (2026-12-19):** saved typesetting, a whole session at
rest with its checkpoints and generation (`06-checkpoints.md` §7).

---

## Stage 2 — Speed

### M12 Standby engine and anticipation

Two instances; the standby of `07-conductor.md` §5; anticipatory line
checkpoints; the size-probe narrowing of `05-vfs-and-journal.md` §5, level 1.
**Gate:** keystroke budget of `PLAN.md` §6 for both engines; in a multi-file
book, a keystroke in a chapter replays less than one page.

### M13 Write tracking and compressed checkpoints

The card-marking pass (`06-checkpoints.md` §3), differential restore, cold
storage tuned.
**Gate:** take ≤ 1 ms and restore ≤ 2 ms for a one-page delta; engine
slowdown from instrumentation ≤ 15 %; otherwise the pass is dropped and the
measurement recorded.

### M14 Renderer

The best feeding strategy from M7a fully implemented; display-list caching;
tile scheduling.
**Gate:** keystroke-to-pixels p95 within budget on the reference machine and
within three times on the slow one.

---

## Stage 3 — Optional

M15 early cut-off, M16 page-tail reuse, M17 other back ends and engines:
`16-later-stages.md`. Each has its own gate there. None blocks a release.
