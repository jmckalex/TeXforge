# 06 — Checkpoints

Storing and restoring engine memory. A checkpoint is a memory image plus a
small host state (`05-vfs-and-journal.md` §8). This document is about the
memory image: tens to hundreds of megabytes, taken often, restored on every
keystroke.

Measured facts used below are from `15-verified-findings.md` §4.

## 1. Requirements

| | Requirement |
| --- | --- |
| Restore | Exact. 8 ms for 128 MiB as a full copy; under 2 ms when the target differs from the instance by a page of typesetting (stage 2). |
| Take | Under 6 ms for 128 MiB when little changed. |
| Space | A checkpoint that differs from its predecessor by one page of typesetting costs about 1.7 MiB raw, about 140 KiB cold, for pdfTeX; for LuaTeX about 10 MiB raw and 1.6 MiB cold (medians). |
| Cap | Per session, by the machine's memory (`engines.ts` `checkpointAllowance`): pdfTeX a thirty-second of it within 512 MiB–2 GiB, LuaTeX and XeTeX a sixteenth within 512 MiB–1 GiB; enforced by eviction, which makes a checkpoint cold instead of dropping it where that pays (§6). |
| Any instance | A checkpoint can be restored into any instance of the same engine build. |

## 2. Representation

Memory is divided into **pages of 4 KiB** (the wasm page of 64 KiB is too
coarse: one page of typesetting touches scattered kilobytes).

**Slabs.** Page contents live in `SharedArrayBuffer` slabs of 64 MiB,
allocated as needed, each with a free list. A page is addressed by a 32-bit
slot number. Slot 0 is the zero page. Slabs are shared buffers so that a
second thread can read checkpoints later without a redesign; the first
release uses one thread.

As built (M3): the free list is a bitmap, and allocation takes the lowest free
slot of the lowest slab that has one, so pages allocated together stay
contiguous (restore and comparison then work on long runs) and high slabs
drain first. A slab that empties is given back, keeping one spare. A page that
becomes all zero is stored as slot 0, never copied, so a nonzero slot never
holds a zero page.

**Compaction.** A freed slot does not give its memory back: its page was
written, so it stays resident until the whole slab goes, and checkpoints
released here and there leave every slab partly used. When the conductor is
idle, `compact` empties the slab that is cheapest to empty (an empty spare
first, as it is; else the one with the fewest live pages, if the free slots of
the other slabs in use can take them): each live page is copied into a free
slot of another slab with its reference count, every leaf that names it is
rewritten, and the slab is dropped. One slab per idle step. Contents are
copied whole and the tables are rewritten before anything reads them, so no
checkpoint changes. Measured on the 300-page LuaLaTeX book of §6 with every
other page checkpoint released: 1,664 MiB reserved fell to 1,216 MiB in seven
steps of 2.4–4.9 ms each (live pages 1,210 MiB), and every checkpoint left
restored bit for bit as before.

**Page tables.** A checkpoint is a two-level table: a root with one entry per
MiB of engine memory, each pointing to a **leaf** of 256 slot numbers. Leaves
are immutable and reference-counted, and a checkpoint that leaves a whole MiB
untouched shares the leaf of its parent. A checkpoint of 128 MiB that differs
from its parent in thirteen 1 MiB regions allocates thirteen leaves (13 KiB)
and its changed pages.

**Reference counts** on slots and leaves. Releasing a checkpoint decrements
them; a slot at zero returns to its slab's free list.

```ts
interface CheckpointStore {
  /** Record `memory` as a new checkpoint. `base` is a checkpoint the caller asserts
      `memory` was last synchronised with (§3); pages equal to base's are shared. */
  take(memory: Uint8Array, base: CheckpointId | null, hint?: DirtyHint): CheckpointId;
  /** Make `memory` equal to the checkpoint. `current` as for `base`. Returns bytes written. */
  restore(id: CheckpointId, memory: Uint8Array, current: CheckpointId | null, hint?: DirtyHint): number;
  byteLength(id: CheckpointId): number;         // the engine memory size it records
  retain(id: CheckpointId): void;
  release(id: CheckpointId): void;
  stats(): { checkpoints: number; pagesLive: number; bytesLive: number; bytesCold: number };
  serialize(id: CheckpointId): Uint8Array;      // §7
  deserialize(bytes: Uint8Array): CheckpointId;
}
```

The store knows nothing about TeX. It is tested on synthetic buffers.

**Parent.** Every checkpoint records the base it was taken against as its
parent (none for a take without a base or a deserialized checkpoint). The
parent is what cold storage is relative to (§6). Memory only grows between a
restore and a take, so lengths never decrease along parent links; `take`
refuses a memory smaller than its base. Pages beyond a checkpoint's length read
as zero.

The implementation (`packages/core/src/checkpoint/`, `PagedCheckpointStore`)
adds to the contract: `restoreUsing(strategy, …)` to force a restore strategy;
`lastTake` (pages changed, `giant`) and `lastRestore`; `info(id)`,
`evictionCandidates()`, `overCap()`, `isCold`, `rebasesOnRelease` and
`releaseMany(ids)` for eviction (§6); `compress`, `freezeReady`, `thawPages`,
`thawPagesIfFrozen` and `thawMsPerPage` for adaptive compression, `freeze`,
`freezeIdle` and `thawId` for cold storage by hand (§6); `compact` for slab
compaction (below); `compressed()`, `close()` and `audit()` for tests and the
host.
`stats().bytesLive` counts pages and leaves (1 KiB each); slab memory reserved
is reported separately as `bytesReserved`.

## 3. Taking a checkpoint

Each engine instance has a **base**: the checkpoint its memory was last made
equal to, by a restore or a take. Since then the engine has changed some
pages.

**Version 1, by comparison.** Compare each page of the instance with the
base's page; where they differ, copy the page into a new slot. 4.6 ms for
128 MiB, 15.7 ms for 460 MiB, plus the copy. The comparison is a tight loop
over 64-bit words, in a small wasm module with SIMD when that proves faster
than V8's `Buffer.compare` on subarrays. Measure both.

Measured (M3, `packages/core/bench/compare-kernels.ts`, 128 MiB, 1.7 MiB of
pages differing): per page, `Buffer.compare` on subarrays 4.5 ms and
`buf.compare` with offsets (no subarray objects) 4.0 ms; `buf.compare` over
1 MiB first and page by page only where that differs, 2.6 ms; a hand-assembled
wasm SIMD kernel 2.45–2.5 ms; an `Int32Array` loop 12–15 ms, a
`BigUint64Array` loop 45–68 ms; one `memcmp` of two equal 128 MiB images, the
floor, 2.4 ms. The wasm kernel is only 5 % faster and only on data inside its
own memory: the store is handed a `Uint8Array` and keeps pages in
`SharedArrayBuffer` slabs, neither of which a wasm module can address without
a copy (multi-memory would need the engine's `WebAssembly.Memory` and the slabs
as shared wasm memories). So the store uses `buf.compare` with offsets, first
over each run of adjacent slots in the base's leaf (normally the whole MiB, or
a zero run against a buffer of zeros), then page by page inside runs that
differ. A take costs 3.1–3.4 ms (median 3.6–3.8) on 128 MiB of random bytes
with 1.7 MiB changed, 2.7 ms (median 2.8) on pdfTeX's real images, and 9.6 ms
(median 10.4) on 448 MiB; see §9.

**With a `DirtyHint`** (the cards of version 2, when given), pages whose card
is clear are the base's and only flagged pages are compared (a flagged page
that is unchanged is still shared). Cards speak only for pages below the
base's length: above it the memory may hold bytes left by a restore of a
smaller checkpoint, which no card table would flag, so those pages are always
compared. The same rule applies to a hinted restore and `current`'s length.

Because this costs more than typesetting a light page, checkpoints on a
background pass are spaced by **engine time**: one at the first quiescent
point after a shipout once 50 ms of engine time have passed since the last.
That bounds the overhead near 10 %. For pdfTeX on plain text it means a page
checkpoint every 25 pages or so; on a document of heavy pages, every page.
Near the cursor, checkpoints are taken where they are needed regardless
(`07-conductor.md` §3).

**Inside a long page**, a page that takes long to typeset (a figure computed
by pgf, a long table: 1.7 s of engine time for one page of a measured paper),
a **time** checkpoint is taken at the first quiescent point once 100 ms of
engine time (`TIME_SPACING_MS`) have passed since the last checkpoint of any
kind, so that no keystroke in it replays more than about 100 ms before its
edit. The spacing doubles after a giant delta, as for page checkpoints. They
are held to a budget, `TIME_BUDGET_BYTES` (128 MiB), counted as the pages each
changed at its take (4 KiB each): over it, the time checkpoint whose
neighbours are nearest goes, furthest from the cursor first. Measured on
that paper (63 pages), after the first run: 14 time checkpoints holding
31 MiB of their own, beside 16 page checkpoints holding 52 MiB.

**Version 2, by write tracking (M13).** A binaryen pass over the engine
module adds, before every store instruction, a store of one byte into a card
table: `cards[address >> 12] = 1`. Bulk memory operations mark their range.
The table is 32 KiB per 128 MiB and lives outside the engine's own data, in a
second memory if the toolchain's multi-memory support allows, else in a
reserved region the checkpoint excludes. A take then visits only marked pages.

Expected cost: 5 to 15 % on engine speed, to be measured, against a take that
drops from 4.6 ms to well under 1 ms. If it pays, checkpoints can be taken
every page and at every line of the hot zone. If it does not, version 1
stays.

**Growth.** If the instance has grown since its base, the new pages are all
new. The checkpoint records the byte length.

## 4. Restoring

**Full copy.** Walk the table and copy every page into the instance. 8 ms for
128 MiB. Always correct, needs no knowledge of the instance's state, and is
the only way into a fresh instance.

**Differential.** If the instance's base is known, the pages that can differ
from the target are: those the instance dirtied since its base (found by
comparison in version 1, by cards in version 2), and those where base and
target differ (found by comparing the two tables, cheaply, since shared leaves
are skipped). Copy only those. With cards this is well under a millisecond
for the common case, restoring the checkpoint just taken from.

In version 1 the comparison costs more than the copy it saves, so version 1
restores by full copy. (This document used to except the case where base and
target are the same checkpoint and the instance ran only briefly, "where
comparing is still no worse". Measured, it is worse: restoring by comparison
after one page of typesetting costs 4.4 ms against 2.0 ms for a full copy on
128 MiB of random bytes, and 2.5 ms against 0.8 ms on pdfTeX's images, which
are 90 % zero pages that a full copy fills without reading. Reading two streams
costs more than reading one and writing one. The exception is dropped.)
`restore` therefore copies everything unless it is given both `current` and a
`DirtyHint`; then it copies the flagged pages and those where the two tables
differ, 0.08–0.15 ms for one page of typesetting. Restoring by comparison
remains available as `restoreUsing('compare', …)`.

**Size.** If the target is larger than the instance, grow the instance first.
If smaller, copy and leave the excess: the engine's own break pointer comes
back with the image, and stale bytes above it are unreachable. Zero them
anyway in debug builds so that the equality tests stay strict (the store's
`zeroExcess` option).

After a restore the host state is rolled back to match
(`05-vfs-and-journal.md` §3), and the instance's base is the target.

**Into another instance** (2026-12-19; `copyInto`). A checkpoint copied
into an instance the store does not manage (the defined names' side
instance, docs/09 §7): no use stamp, no `lastRestore`, and a cold
checkpoint is read (its root, then its sparse forms added) without being
thawed, so the cap and the live instance see nothing. Into a new instance
(`fresh`) the zero pages are skipped, since reading an untouched wasm page
commits it (measured: a scan of the whole of XeTeX's memory cost 101 MB of
resident size). A new instance is not all zeros, though: its module's data
and what its start-up wrote are there, and a cold checkpoint's sparse forms
are XORed over its root in the memory itself, so the pages that may hold
them (`fresh.dirty`: the boot checkpoint's, made from the same module) are
made zeros first. Without that, a checkpoint adopted from saved typesetting
(cold over an empty root) came out as the data XORed with its pages, and
the instance ran garbage. `nonzeroRuns` gives the pages that may hold
anything, for a search that should not touch the rest.

**Into another session** (2026-12-22, `22-tikz-editor.md` §8 "Stage 7, as
built"). A picture session opens from a checkpoint of its paper's session:
the paper's host side is read into the new host as a saved session is
(`persist/state.ts` `captureFork`, in memory), the journal's invalidation of
the picture's own files picks the latest checkpoint that stands (and whose
`.aux` was not injected), and it is copied into the new instance (`fresh`)
and at once taken in the new session's store with `takeKnown`, a keyframe
read only over the source's `nonzeroRuns`, so the instance's untouched pages
stay out of the resident memory. The paper's store is only read.

## 5. Which checkpoints exist

| Kind | Taken | Kept |
| --- | --- | --- |
| `boot` | After the format is loaded, before the first line of the document is read | Always. Persisted. Depends only on engine, format, trees and command line, so it is shared between projects. |
| `preamble` | At the line boundary before the line containing `\begin{document}` (found by the host scanning the main file, then the files it `\input`s or `\include`s, three levels deep; for plain TeX, absent) | Always. Persisted per project. |
| `page` | At the first quiescent point after a shipout, subject to the spacing of §3 | Thinned under pressure (§6) |
| `time` | Inside a long page, every 100 ms of engine time (§3) | Within their budget (§3); thinned like `page` |
| `line` | At a line boundary of a source file in the hot zone (`07-conductor.md` §3) | A handful, least recently used |

Checkpoints of one timeline form a chain in journal order. A rollback
discards the checkpoints after its target: they describe a run that no longer
exists. (Early cut-off, a later stage, is what would let them be adopted
again.)

## 6. The cap

Raw, a 300-page document with a checkpoint every page is about 500 MiB for
pdfTeX. That fits. LuaTeX with large fonts is three times that, and its
garbage collector occasionally dirties everything.

**Cold storage.** A checkpoint that has not been restored recently is
compressed: its private pages (those not shared with its parent) are XORed
with the parent's and compressed with zstd level 1, about 140 KiB a page-step
for pdfTeX. Restoring a cold checkpoint decompresses along the chain to the
nearest raw ancestor.

Built first (M3), and still the store's default and its `freezeIdle`: a bound,
at most 15 cold checkpoints between any checkpoint and a raw ancestor, and
compression by the core's own thread when the actor is idle, deepest first, so
that each checkpoint is compressed against a raw parent, leaving raw the
checkpoints whose depth is a multiple of 16 (keyframes). The session no longer
does this: it compresses adaptively (below). Restoring a cold checkpoint, or
taking against it, makes it raw again; its cold form is kept with it, so that
making it cold again costs nothing. Releasing an intermediate checkpoint never lengthens a
chain: a cold one's cold children are rebased onto its parent (the XORs fold,
d(C, P) = d(C, M) ⊕ d(M, P)); a raw one's cold children are rebuilt raw from
its table. Discard a rollback's tail with `releaseMany`, which releases deepest
first so that nothing is rebased for nothing.

Measured on pdfTeX's real images: 140 KiB per page-step (median; 110–162),
as `15-verified-findings.md` §4 predicted; compressing costs 1.3–1.6 ms per
checkpoint; restoring a cold checkpoint at the end of a chain of 15 costs
13–16 ms (decompress, rebuild, full copy). A raw keyframe holds every page
changed since the previous one: little for pdfTeX, which rewrites the same
pages page after page (24 checkpoints: 50 MiB raw, 15 MiB live and 3 MiB cold
after compression), up to sixteen deltas for writes that wander.

**Eviction**, when the cap is exceeded, in this order: `line`
checkpoints outside the hot zone; every second `page` or `time` checkpoint
furthest from the cursor, repeatedly (densest and furthest first); never
`boot` or `preamble`, never the newest. Losing a checkpoint costs time, not
correctness: the next rollback lands a little earlier.

**Adaptive compression (as built, December 2026).** For LuaTeX a cold step
costs about 10 ms to thaw (a 2,500-page delta decompressed and applied), and
typesetting runs at a few milliseconds a page: between raw checkpoints a few
pages apart a cold one is worth no more than the run from the raw one before
it. Compression pays where eviction would leave wide gaps, which is where the
cap is small for the document (LuaTeX on an 8 GB Mac: 512 MiB). So it works
through eviction, and only near the cap:

- Under 90% of the cap (`compressAbove`) nothing happens: checkpoints stay
  raw and restores cost what they did.
- Above it, at each take and when idle, the conductor calls `compress` with
  its eviction order (`#thinning`: the order above, each taken as if gone for
  the spacing of the rest). The store makes cold forms ahead, in a worker
  thread, for the next four raw checkpoints in that order (not the ones near
  the cursor or last edit, not the newest or last restored).
- Eviction then makes such a checkpoint cold at once (`freezeReady`) instead
  of releasing it when its thaw would cost under half the typesetting across
  the gap its release would leave between its neighbours, and the gap is at
  least 50 ms of typesetting (`FREEZE_GAIN`, `FREEZE_GAP_MS`); otherwise it
  releases it as before. Thaw cost is pages of cold forms on the chain
  (`thawPagesIfFrozen`) times a rate the store measures on its thaws
  (`thawMsPerPage`; 0.004 ms a page on a virtual clock); typesetting is the
  clock gap times the engine's measured cost per point.
- What a timeline kept for a rerun pass holds alone (`05-vfs-and-journal.md`
  §6: its exclusive checkpoints, its kept memory and base) is wanted only if
  a change abandons the pass: `compress` makes it cold at once (`spare`),
  keyframes too, when the pass has two seconds or more of typesetting left
  (`SPARE_MIN_MS`; a shorter pass ends before that pays for the thread's
  memory and time), and eviction takes its exclusive checkpoints first. When the
  pass is adopted, its kept memory is released before its checkpoints, so
  that a cold memory is not rebased as each of its ancestors goes.
- Cold checkpoints that no restore would choose (their thaw costs more than
  the run from the raw one before them) are evicted before raw ones; other
  cold ones last, thinned like the rest. Never one whose successor is cold:
  releasing it would rebase the successor in the core's thread (a merge of
  two deltas, 25 ms or more for LuaTeX's). While the store is over its cap by
  more than its cold checkpoints hold together (the engine's own memory, a
  raw spike), releasing them could not bring it under, and they stay while
  they hold no more than a quarter of the cap.
- To restore, the conductor considers the latest checkpoint that fits and
  the earlier ones back to the first raw one, and tries first the one whose
  thaw plus the run up to the latest costs least (`#restoreLatest`).

The thread is a worker evaluated from a source string (no file beside the
bundle; `compressor.ts`); in replays on the virtual clock the same source runs
in the core's thread (`'inline'`), so that a replay stays deterministic. The
slabs are `SharedArrayBuffer`s shared with it; a job reads the pages of a
checkpoint and of its parent straight from them, XORs them, and streams the
result through one zstd frame a megabyte at a time. The leaves it reads are
pinned until it is back, or until its result is no longer wanted (its
checkpoint or its parent released), when they are let go at once and the
thread told to skip it; slabs are not compacted while a job is out. A slab
the store gives back is taken from the thread at once; a thread that held one
keeps its memory until its own garbage collector runs, which an idle thread
never does, so once it has no job it is stopped, and the next job starts
another (about 10 ms, in that thread; 0.2 ms in the core's). At most
four jobs are out, one runs at a time, and on a machine of one or two cores
none starts while the engine typesets. Nothing waits for the thread; a cold
form that comes back is taken up at the next take or idle step. Eviction
counts a job out as already done, up to a tenth of the cap (`overCap`), so
that it does not drop what is about to be compressed.

A checkpoint whose parent is cold gets its cold form without a thaw: the job
XORs it with the parent's nearest raw ancestor and folds in the cold forms
between (up to 8,192 pages of them). If that is too much, a giant one (a
keyframe, or one holding as many pages of its own as a giant delta changes)
moves under its raw ancestor first: it is about as large against any.

Exactness is the XOR's: a cold form is the XOR of a checkpoint's pages with
its parent's, so a thaw restores the same bytes; the tests compare every
restored byte, through random runs in both modes (§8), and the oracle and
fuzzer run with a cap of 512 MiB.

Measured on the 300-page LuaLaTeX book (`corpus/book-300` with fontspec;
open, then 16 edits in chapters 7, 2, 11, 5, 9, 1, 12, 4, 8, 3, 10, 6, 7, 2,
11, 5, each to settled), machine shared (load 5–16):

| | 512 MiB before | 512 MiB after | 1 GiB before | 1 GiB after |
| --- | --- | --- | --- | --- |
| Open to settled | 27.6–27.8 s | 28.3–28.7 s | 26.6–27.5 s | 26.7–28.0 s |
| 16 edits to settled | 105.0–105.5 s | 80.3–86.2 s | 61.1–68.3 s | 68.4–69.4 s |
| First page after an edit, total | 7.90–8.07 s | 2.03–2.25 s | 1.42–2.84 s | 0.91–1.22 s |
| Edits whose first page took over 120 ms | 15 (520–570 ms) | 3–4 (519–528 ms) | 2–5 (482–531 ms) | 1 (223–536 ms) |
| Restore, median / p90 / worst | 2 / 2 / 8 ms | 14–15 / 22 / 23–170 ms | 5–6 / 7 / 7–8 ms | 11 / 42–59 / 44–200 ms |
| Checkpoints after the open (cold) | 2 | 3–11 (0–3) | 2–3 | 36–45 (15–17) |
| Store reserved after the edits | 576 MiB | 640 MiB | 1,088–1,152 MiB | 1,088 MiB |
| Peak footprint (process) | 1.62–1.70 GB | 1.49–1.63 GB | 2.13–2.21 GB | 2.09–2.11 GB |

"Before" is the store and conductor without adaptive compression (with slab
compaction); ranges are two to four runs. Restores are timed in the store (a
thaw included); the first page is the first page message after the edit.

Before, eviction left 2 checkpoints after the open at either cap (the rerun
pass holds the timeline before it), and an edit far from the last one
restored the start and ran up to the edit, about 0.5 s; after, the edit's
checkpoint is near, raw or one to four cold steps away (the worst thaws: 170
ms for one step holding a large delta, 200 ms for four steps). At 512 MiB the
store still cannot hold the whole book: three or four edits far from the last
ones ran from the start.
The edits' settle time at 1 GiB includes a rerun pass of the book after the
second edit (12.4 s) that the runs before did not need: they had rerun
everything from the start at the first edit.

On a short document (`corpus/fontspec`, LuaLaTeX, 8 edits) nothing is
compressed at 1 GiB, and at 512 MiB the rerun pass is too short for what it
keeps to be made cold: times are the same as before, and peak footprint is
1.23 GB against 1.27 GB before at 512 MiB, 1.32–1.35 GB against 1.33–1.34 GB
at 1 GiB.

Peak footprint, as found by sampling it every 20 ms: two things raised it at
1 GiB by 300–400 MB before they were fixed. The thread kept the slabs the
store gave back until its own garbage collector ran, which an idle thread
does not do: 500 MiB of them stood beside the slabs that replaced them. It is
now stopped once idle when it holds one. And making what a short rerun pass keeps cold cost a compression
job's buffers (about 30 MB beside a 9 MiB result, and the thread itself,
about 10 MB) for no gain. Reading an untouched page of engine memory makes it
resident as writing does (macOS; 128 MiB read: 141 MB of footprint), so a
restore cannot avoid the zero pages it writes by looking first.

**Giant deltas.** If a take finds more than a quarter of memory changed (a
garbage-collection cycle, a large font loaded), the checkpoint is stored as a
keyframe and the previous spacing timer is doubled for the next one. (A take
against a base only; the store reports it as `lastTake.giant`, and the
conductor owns the timer.)

**The store's part in eviction.** The store reports and frees; the conductor
decides. `overCap()` gives the bytes above the cap (`bytesLive + bytesCold`
against `capBytes`); `info(id).freed` what releasing a checkpoint would free
now (exact for a raw checkpoint without cold children, an estimate otherwise);
`evictionCandidates()` all checkpoints, cheapest to drop first: most bytes
freed, then least recently used. The conductor overlays the order above (kind,
distance from the cursor, never `boot` or `preamble`) and calls `release`.

## 7. Persistence

So that reopening a document is fast: its pages live at once, and typing as
quick as in a warm session.

**As built (2026-12-19), `core/src/persist/`.** What is saved is a whole
session at rest, not a few checkpoints: every checkpoint the conductor holds,
the timeline (journal, generation, overlay, host state, pages and their
objects), the conductor's own state (preamble, spacing, rerun decision), and
the world as the run read it (the project's and outside files' bytes, listings,
failures, the clock). Saved when the session has been quiet for 3 s after it
settled (`Conductor.persistable`: settled, no pass kept or waiting, no figure
or DVI job out; never with full shell escape, whose programs may depend on
more than the files they read), and when it closes (`Session.dispose`, so a closed tab, a
closed window, a hidden document let go for memory, and the app quitting:
main holds the quit until the core says every session is closed, 5 s at most).
The state is captured at once (`state.ts`: a graph codec that keeps sharing,
over `v8.serialize`, zstd); the checkpoints are then written one per idle
slice, each as the store keeps it cold (`coldForm`: the XOR of its pages with
its parent's, zstd; a keyframe against zero), in a file named by its SHA-256,
so one written by an earlier save is not written again; the manifest last.
Any change cancels the save; what it wrote stays for the next.

Where: `<data>/typeset-cache/<entry>/`, the entry the first 32 hex digits of
SHA-256 of (project root, main file, engine): never in a project, never a path
a document names. The manifest records the key, the state file and every
checkpoint file with its size and SHA-256, and each checkpoint's parent; every
file is written to a temporary name, synced and renamed. A file that does not
check (hash, size, header, page order) means the entry is removed and the
document typeset from the beginning. The cache is data TeXforge wrote itself,
in the user's own data folder (mode 0700 folders, 0600 files): a checkpoint
is a memory image of a WebAssembly instance, never taken from a project or
another user.

**The key** (`key.ts`) must match exactly, or the entry is not read: the state
and cache formats; the code identity (a hash of core, engine-wasm, protocol
and texdist's sources, or of the packaged `core.cjs`); the engine and its
build (a hash of `tf<kind>.wasm`); a hash of the format's bytes; the tree's
fingerprints, label and environment; the system fonts' fingerprint and font
caches; the tool folder's identity; root, main file, build settings except the
date, preview mode, the outside rule's home, aux options, and the platform.

**Validity.** A key that matches only says the program and its inputs from
outside are the same. On open the new VFS takes the saved world as what it
has read (`Vfs.adoptWorld`: the project and outside trees seeded with the bytes
the run read, the editor's unsaved buffers of that session counted as what was
read), then compares it with the disk now exactly as for files changed by
another program while a session runs (`outsideDiffers` over `adoptedPaths`,
then `outsideChanged`: content, not times; a listing, a file looked for and
not found, a read that failed, a tool's input). A different day calls
`setClock`. The first journal entry that would be answered differently is the
invalidation; the checkpoints before it are good, and the run goes on from the
latest of them (`Conductor.adopt` delivers the pages before it, then
`reapply`). Nothing invalid: the pages are delivered in a new epoch and the
session is settled at once, with no pass run.

**The date.** The app's date is `today` at local noon, so `\time` never
differs within a day. The engines read the clock through `tf_ctl.now`,
journalled (patch 0005), and `setNow` rewrites `\time`, `\day`, `\month`,
`\year` and the PDF dates in a restored checkpoint taken before the first
read. expl3's `\everyjob` reads the date into its six `\c_sys_*` constants
right after boot; patch 0060 treats it as a known reader (docs/05 §5): those
reads are not journalled, the constants are watched, and `setNow` writes the
new date into them too (refusing, so that an earlier checkpoint is tried, if
one no longer has the meaning it was given). In LuaLaTeX the wall-clock reads
of luaotfload, lualibs and expl3.lua that cannot show the date are served
engine time and not journalled either. So the first clock entry is the
document's own first read of the date (`\today` in `\maketitle`, `os.date`
in a `\directlua`; not hyperref, whose look at its `.out` file's size is not
one since patch 0061), and on another day the run goes
on from the latest saved checkpoint before it, with `setNow`, keeping the
generation; with no read at all nothing is typeset again. The log's first
line carries the job's date: the host rewrites it in place (`redateLog`),
after a restore and when nothing is typeset again, also when the date's
length changes (the 9th to the 10th: the rest of the file and the engine's
position in it move).
The key never held the date; the manifest (cache format 2) records the date
the session was saved on and the first clock entry (`dateRead`: its journal
index and engine clock), and the read back is refused unless both are what
the image's journal says. Entries of format 1 are not read (the document is
typeset from the beginning once).

**Reading back.** The checkpoints go into the store cold, parents first
(`adoptCold`, under a hidden empty keyframe), and the engine is a new instance
held finished with no memory until one is restored (as LuaTeX's patch 0024
expects). Restores thaw as for any cold checkpoint; when the session has
nothing else to do it makes them raw again parents first (each then
decompresses only its own pages), short of where the store would compress.
The engine's measured speed is carried over, so a restore weighs a thaw
against running from an earlier checkpoint as a warm session would.

**Room.** 2 GiB for all documents together by default (the user's setting,
256 MB to 100 GB), least recently used first; one document a quarter of it at
most, its later checkpoints left out beyond it. Never an entry a session of
the core is using, unless it is over its own cap.

The cache directory is per user (`11-app-shell.md` §4), holds no source text
other than what the memory images and the saved world contain, and can be
deleted at any time (Settings → Saved Typesetting → Clear).

Measured (M4 Max, `core/bench/saved-typesetting.ts`; cold = the format built
and the engine compiled, as after the app's warm-up; the keystroke on the
first page, sent at once when the open settles, or 3 s later when the
checkpoints read back have been made raw):

| document | engine | first page cold → read back | settled cold → read back | keystroke cold / read back at once / 3 s later | on disk | save (capture) |
| --- | --- | --- | --- | --- | --- | --- |
| article (6 pp.) | pdfLaTeX | 192 → 31 ms | 432 → 31 ms | 72 / 105 / 76 ms | 8.2 MiB | 110 (4) ms |
| fontspec (2 pp.) | LuaLaTeX | 1570 → 99 ms | 1921 → 99 ms | 224 / 537 / 249 ms | 55.0 MiB | 624 (14) ms |
| article-xelatex (6 pp.) | XeLaTeX | 545 → 56 ms | 918 → 57 ms | 84 / 236 / 95 ms | 23.2 MiB | 283 (11) ms |
| book-300 (300 pp.) | pdfLaTeX | 305 → 144 ms | 7783 → 167 ms | 76 / 132 / 90 ms | 27.1 MiB | 490 (63) ms |

Read back on the next day (`NEXT_DAY=1`; docs/15 §7.8), settled cold → read
back: article (`\today` in its title) 343 → 137 ms, from the preamble's last
checkpoint; article-xelatex 799 → 359 ms, the same; fontspec 2038 → 98 ms
and book-300 8230 → 183 ms, nothing typeset again. Before patch 0060 each
went back to `boot`.

The file (`serialize`): the magic `TFCKPT01`; a SHA-256 of everything after
it; version, flags, byte length, page count and nonzero-page count; then zstd
level 1 of the nonzero pages in order followed by a bitmap of which pages they
are. `deserialize` rejects any flipped byte, truncation or extension before it
allocates anything, and returns a keyframe with no parent. A pdfTeX image is
2.8 MiB, written in 27 ms and read in 15 ms.

## 8. Tests

On synthetic memory, no engine:

- take and restore round-trip for random page mutations, random growth, a
  chain of 1,000 checkpoints with random releases;
- reference counts return to zero and slabs to empty after everything is
  released;
- compaction gives slabs back and changes no checkpoint, at random points of
  the random runs;
- differential restore equals full restore for random bases;
- cold storage round-trips, including across keyframes and after eviction of
  intermediate checkpoints;
- adaptive compression: cold forms made ahead and installed (`compress`,
  `freezeReady`, spare checkpoints) at random points of the random runs,
  inline and in a worker thread interleaved with takes, restores, releases and
  compaction, every restore compared byte for byte; folding a cold parent's
  chain, moving a giant checkpoint under its raw ancestor, letting go of a
  job whose checkpoint went;
- serialize and deserialize round-trip across processes.

With an engine (M4): the timings of §1 as recorded measurements, and
`restore(take(m))` followed by a run to the end equals an uninterrupted run,
for checkpoints taken at random quiescent points.

The synthetic properties are `packages/core/test/checkpoint/` (run with
`npx vitest run packages/core/test/checkpoint`); the benchmark is
`node packages/core/bench/checkpoint.bench.ts [rounds] [--big]`.

## 9. Measured (M3)

2026-12-13, Apple M4 Max, Node 23.10, with the machine shared (load average
25–28); best and median of 21 runs. "Dense" is 128 MiB of random bytes, the
worst case, changed as one page of pdfTeX typesetting is (1.7 MiB of 4 KiB
pages in thirteen 1 MiB regions); "pdfTeX" is the spike's real memory after
pages 1 to 24.

| | Dense 128 MiB | pdfTeX 128 MiB | Dense 448 MiB |
| --- | --- | --- | --- |
| Take, by comparison | 3.1–3.4 / 3.6–3.8 ms | 2.7 / 2.8 ms | 9.6 / 10.4 ms |
| Take, with a `DirtyHint` | 0.28 / 0.31 ms | 0.16 / 0.17 ms | 0.34 / 0.36 ms |
| Restore, full copy | 2.0 / 2.4 ms | 0.8 / 0.8 ms | 7.0 / 7.6 ms |
| Restore, by comparison | 4.3 / 4.4 ms | 2.5 / 2.6 ms | 11.6 / 11.8 ms |
| Restore, `DirtyHint` and `current` | 0.12 / 0.15 ms | 0.08 / 0.08 ms | 0.17 / 0.18 ms |
| Stored per take, raw | 1757 KiB | 1664 KiB | 1757 KiB |
| Stored per take, cold | 128 KiB | 140 KiB | 128 KiB |
| Restore cold, chain of 15 | 15.5 / 17.5 ms | 13.3 / 14.4 ms | 22 / 24 ms |

The M3 gate (take ≤ 8 ms, full restore ≤ 12 ms on 128 MiB with 1.7 MiB
changed) and §1's take of under 6 ms both hold. The first take of a memory,
with no base, copies everything: 16 ms for dense 128 MiB.
