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
| Space | A checkpoint that differs from its predecessor by one page of typesetting costs about 1.7 MiB raw, about 140 KiB cold. |
| Cap | Default 2 GiB per project, enforced by eviction. |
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
`evictionCandidates()`, `overCap()` and `releaseMany(ids)` for eviction (§6);
`freeze`, `freezeIdle` and `thawId` for cold storage; `audit()` for tests.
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
nearest raw ancestor, so every sixteenth checkpoint stays raw as a keyframe.
Compression runs when the actor is idle.

As built (M3): the rule is a bound, at most 15 cold checkpoints between any
checkpoint and a raw ancestor. Idle compression (`freezeIdle`) goes deepest
first, so each checkpoint is compressed against a raw parent, and leaves raw
the checkpoints whose depth is a multiple of 16, so that keyframes keep their
places as a chain grows. Restoring a cold checkpoint, or taking against it,
makes it raw again. Releasing an intermediate checkpoint never lengthens a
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

**Eviction**, when the cap is still exceeded, in this order: `line`
checkpoints outside the hot zone; every second `page` or `time` checkpoint
furthest from the cursor, repeatedly; never `boot` or `preamble`. Losing a
checkpoint costs time, not correctness: the next rollback lands a little
earlier.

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

So that reopening a project is fast.

Written when the actor is idle and on close: the `boot` and `preamble`
checkpoints and the checkpoint nearest before the cursor, serialized
(page table, pages, zstd), with their host state and the journal up to each.

On open, a persisted checkpoint is used only if it is **valid for the world
as found**: the engine build hash, the format's hash and the tree fingerprint
match, and every journal entry before it gets the same answer now
(`05-vfs-and-journal.md` §4.1). Files are checked by content hash. A project
that changed on disk since last time is handled like any other edit: the
latest checkpoint that is still valid is the starting point.

The cache directory is per user (`11-app-shell.md` §4), holds no source text
other than what the memory images contain, and can be deleted at any time.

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
- differential restore equals full restore for random bases;
- cold storage round-trips, including across keyframes and after eviction of
  intermediate checkpoints;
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
