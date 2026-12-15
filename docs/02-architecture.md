# 02 — Architecture

## 1. Processes

```
Electron main process
  windows, menus, dialogs, updater; starts the others; owns nothing live

Renderer process (one per window = one per project)
  ├─ UI thread: editor, viewer, panels
  └─ raster workers (Web Workers, 2–4): MuPDF in wasm, page bundles → bitmaps

Core process (Electron utilityProcess: Node, no window)
  ├─ main thread: router, TeX-tree service, file watcher, tool runner
  └─ one actor thread (worker_thread) per open project:
       conductor · journal · VFS · checkpoint store · engine instances
```

Why three kinds of process:

- **The editor must survive everything.** A wasm trap, an out-of-memory in the
  engine or a hung native tool happens in the core process. Main sees the
  core exit, starts it again and hands the window a new port; the window
  reopens its project, from a persisted checkpoint when there is one
  (`06-checkpoints.md` §7). The buffer
  was never anywhere but the renderer.
- **The core needs Node**: direct file access to a TeX tree of 200,000 files,
  `worker_threads`, child processes for native tools, buffers outside the V8
  heap. It has no DOM and needs none, so it also runs headless as the `tf`
  command and in CI.
- **Bitmaps are large and page bundles are small.** A page at retina
  resolution is 15 MB of pixels; its PDF objects are tens of kilobytes. So the
  core sends objects and the renderer process rasterises them next to the
  canvas that shows them.

Renderer and core talk over a `MessagePort` pair that main creates and hands
to both. Main never relays a message.

## 2. The actor

Each open project has one actor: a thread that owns that project's engine
instances, checkpoints, journal and file overlay, and does everything by
itself in short steps.

The engine is run in **slices**. `tf_run()` returns at a quiescent point after
a few milliseconds at most (the countdown of `04-engine-abi.md` §2). Between
slices the actor returns to its event loop, so a message that arrived during
the slice (a keystroke, a scroll) is seen within one slice length. Nothing is
shared with another thread and nothing is locked.

```
loop:
  take messages (edits, targets, cancel)        ← between slices
  conductor decides: restore? which instance? run to where?
  status = engine.tf_run()                      ← one slice, ≤ ~3 ms
  drain: pages, objects, diagnostics, writes → journal, overlay, port
  maybe checkpoint
```

Operations that take longer than a slice and cannot be split are few: a
checkpoint (5–16 ms to find and copy the changed pages), a restore (5–16 ms),
a BibTeX or makeindex run in wasm (tens of ms). They are scheduled where a
delay is harmless (`07-conductor.md` §6). Anything truly long runs elsewhere:
building a format (seconds, a one-off worker), installing a package (async
I/O on the core's main thread), a native tool (a child process).

A second thread per project is a later option, not a redesign: checkpoint
pages already live in `SharedArrayBuffer` slabs so that another thread could
read them (`06-checkpoints.md` §2).

## 3. Packages

One repository, npm workspaces.

| Package | Contents | Runs in |
| --- | --- | --- |
| `protocol` | Types of every message that crosses a process or package boundary. No code. | all |
| `engine-wasm` | `tfpdftex.{mjs,wasm}`, `tfluatex.{mjs,wasm}`; typed bindings for the engine interface; the Emscripten file-system back end that forwards to the VFS | actor |
| `core` | VFS, journal, checkpoint store, conductor, rerun loop, object store, diagnostics, sync index; the actor and its message loop | actor |
| `texdist` | TeX trees, file index, formats, package installer, tool runner | core main thread |
| `preview` | Page-bundle assembly, raster worker, viewer component, text and link layers | renderer |
| `wrap` | The hard-wrap engine and formatter: pure functions on text | renderer, `tf` |
| `editor` | CodeMirror 6 configuration, LaTeX language support, the wrap extension, completion sources | renderer |
| `app` | Electron main, preload, window, settings, packaging | main, renderer |
| `cli` | `tf`: headless watch, replay of edit scripts, format, export, benchmarks | Node |

Beside the packages:

| Directory | Contents |
| --- | --- |
| `engines/` | The engine build: numbered patches, C glue, scripts, `SOURCES.lock`. Reads mp-tikz-wasm's vendored TeX Live source (`MPTIKZ_DIR`). |
| `corpus/` | Test documents and edit scripts (`12-testing.md` §6) |
| `spikes/` | Feasibility experiments, kept runnable |
| `docs/` | These documents |

Dependency rule: `protocol` depends on nothing; `core` depends on `protocol`
and `engine-wasm`; `preview`, `editor` and `wrap` depend on `protocol` only;
`app` and `cli` depend on everything. Nothing in the renderer imports `core`,
and nothing in `core` knows a renderer exists.

## 4. The layers of the core

From the bottom:

**Engine host** (`04-engine-abi.md`). Loads an engine module, boots it, runs
slices, and serves its imports: read a line, a page went out, a PDF object
begins, here is a diagnostic, a file is missing. Knows nothing about edits.

**VFS** (`05-vfs-and-journal.md`). What the engine sees as its file system:
the project's files at their current text, the overlay of files the run has
written, the TeX tree. Every answer it gives an engine is recorded.

**Journal** (`05-vfs-and-journal.md`). The record of those answers, in order.
Given a change to the world it says which checkpoints are still valid.

**Checkpoint store** (`06-checkpoints.md`). Takes and restores memory images
and keeps them within a memory cap.

**Object store** (`08-preview.md` §1). The PDF objects of the current
timeline, by object number, and the list of pages. Truncated on rollback.

**Conductor** (`07-conductor.md`). Turns "these files changed, the user is
looking at these pages, the cursor is here" into restores and slices, in an
order that puts pixels first.

**Session** (`03-session-protocol.md`). The interface the rest of the
application sees. Engine-neutral.

## 5. One keystroke, end to end

The user types a letter on line 812 of `chapter3.tex`, which is on page 41.

1. **Editor.** CodeMirror applies the change. The wrap extension may add
   changes to the same transaction (a line break moved). The transaction's
   changes go to the core as `FilesChanged` with the file's new version number
   and the changed ranges. *0.1 ms.*
2. **Actor, between slices.** The journal maps the earliest changed offset to
   the earliest journal entry it invalidates: the read of line 812. Every
   checkpoint before that entry is valid. The latest one is the line checkpoint
   taken just before line 812 was read.
3. **Conductor.** A standby instance is already restored to that checkpoint.
   It becomes the active instance; the other one, which may be in the middle
   of a background pass, is abandoned and queued to be restored as the next
   standby. The epoch is bumped; pages 41 onward become stale. *0 ms when the
   standby is ready, else 5–16 ms.*
4. **Engine.** Slices run. The engine asks for line 812 and gets the new
   text; it finishes the paragraph, the rest of the page, the output routine,
   and ships page 41. *2–40 ms.*
5. **Object store.** The page's objects arrived through the object hook; the
   page hook closes the bundle. It is posted to the renderer. The conductor
   notes that the target page has shipped and lets the engine continue at
   background priority.
6. **Raster worker.** Builds a one-page PDF from the bundle and the resources
   it already holds, opens it with MuPDF, draws the visible tiles, transfers
   the bitmaps. *10–25 ms.*
7. **Viewer.** Swaps the tiles in. Page 41 is current again.
8. **Afterwards.** The engine runs on through the document. If nothing
   interrupts, it reaches the end; the rerun loop compares the `.aux` it wrote
   with the one it read; the session reports *settled*, or runs the affected
   part again.

If another keystroke arrives during step 4, it is seen between two slices.
The conductor either lets the page finish (when it is nearly done) or abandons
it; `07-conductor.md` §4 has the rule.

## 6. Data that crosses the boundary

All defined in `protocol`. Renderer → core:

| Message | Carries |
| --- | --- |
| `OpenProject` | root path, main file, engine, settings |
| `FilesChanged` | per file: new version, changed ranges with their new text (or the whole text) |
| `View` | visible page range, cursor position (file, line, column), zoom is *not* sent |
| `Request` | `settle`, `export`, `forwardSearch`, `inverseSearch`, `clearCache` |

Core → renderer:

| Message | Carries |
| --- | --- |
| `Page` | index, epoch, media box, page label, the page's own objects, the numbers of the resources it needs |
| `Resources` | objects shared between pages (fonts, images, forms), sent once each |
| `Invalidated` | epoch, first stale page, and the new page count when known |
| `Sync` | per page: source-position records for forward and inverse search |
| `Diagnostics` | the current list, replacing the previous one from the given point |
| `Outline`, `Labels` | structure and cross-reference data for the side bar and completion |
| `Status` | phase (`booting`, `typesetting`, `settling`, `settled`, `failed`), progress, timings |

The renderer never sends bitmaps to the core and the core never sees a zoom
level: resolution is the viewer's business.

## 7. What is reused from mp-tikz-wasm

- The pinned TeX Live 2025 source tree and the native passes that generate
  pdfTeX's C and LuaTeX's compile commands.
- The build route for both engines (its two build scripts are the template for
  `engines/scripts/`).
- `bibtex.wasm` and `makeindex.wasm`, unchanged.
- Its bundles, as the built-in TeX tree for machines without TeX Live.
- Its knowledge: `docs/14-implementation-notes.md` there, the patch for
  LuaTeX's rule output in wasm, the luaotfload cache handling, the parsing of
  TeX logs.

Not reused: its TypeScript library (one fresh instance per run is the opposite
of what TeXforge does), dvisvgm and the DVI route, MetaPost (until a project
needs `.mp` figures previewed).

The stock engines of mp-tikz-wasm remain the reference: TeXforge's engines
with their hooks off must match them byte for byte (`12-testing.md` §1).
