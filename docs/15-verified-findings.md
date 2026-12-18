# 15 — Verified findings

What has been measured, as opposed to designed. Everything here was run on
2026-12-13 on an Apple M4 Max (16 cores, 64 GiB), macOS 15, Node 23.10,
Emscripten 6.0.9, against the engines and the texmf tree built in
`~/Source/mp-tikz-wasm` at 0.5.1 (pdfTeX 1.40.27, LuaTeX 1.21.0, TeX Live
2025). Nothing in that repository was modified.

The code is in `spikes/checkpoint-resume/`. To run it again:

```sh
cd spikes/checkpoint-resume
bash pdftex/build.sh  && (cd pdftex && node spike.mjs && node delta.mjs)
bash luatex/build.sh  && (cd luatex && node spike-lua.mjs all)   # lm | garamond | all
```

It needs `emcc` 6.0.9 (default `~/emsdk/upstream/emscripten`, or `EMSDK_BIN`)
and a built mp-tikz-wasm checkout (default `../mp-tikz-wasm` beside this
repository, or `MPTIKZ_DIR`). Each build takes about four seconds, because only
the patched files are compiled and the rest is linked from mp-tikz-wasm's
existing objects.

## 1. Throughput of the existing engines

`mp.latex(doc, { output: 'pdf' })` from mp-tikz-wasm's `dist/`, in Node. The
document is generated: `article`, `amsmath`, `hyperref`, a table of contents,
sections of six paragraphs with `\ref` and `\pageref`, one equation each.

| Engine | 7 pages | 99 pages | Per page | Start-up |
| --- | --- | --- | --- | --- |
| pdfLaTeX (lmodern, T1) | 133–198 ms | 297–331 ms | ~1.8 ms | ~130 ms |
| LuaLaTeX (Latin Modern OTF) | 573–659 ms | 1269–1424 ms | ~8.5 ms | ~550 ms |

These are light pages. A page with microtype, biblatex, heavy mathematics or
TikZ costs several times more, and a pgfplots figure costs hundreds of
milliseconds by itself (mp-tikz-wasm's README: about 270 ms for an axis). The
handover of mp-tikz-wasm records LuaLaTeX with EB Garamond at 4.7–5.1 s and
551 MiB a pass when luaotfload's cache starts empty.

**Consequence.** One page of typesetting is cheap next to a frame. The cost
that matters per keystroke is the restore and the render, not TeX. A whole
pass over a book is about a second, so the first release does not need early
cut-off.

## 2. A running engine can be paused and resumed

**The patch** (pdfTeX: `pdftex/patch-pdftex0.py`, applied to web2c's generated
`pdftex0.c`; LuaTeX: the two patches in `luatex/`):

- a counter and a countdown at the top of the main loop (`big_switch`, label
  `lab60` of `maincontrol`; the top of the `while` in LuaTeX's `main_control`).
  When the countdown expires, a host function is called, and it may unwind;
- an entry point `tf_resume()` that runs the main loop again without inserting
  `\everyjob`, and then does what `main_body` does after `main_control`
  returns;
- a hook at `ship_out` that tells the host a page went out.

LuaTeX needs one guard more: a pause is allowed only when `local_level == 0`
and `lua_getstack(Luas, 0, &ar) == 0`, that is, not inside a nested
`local_control` (as `tex.runtoks` makes) and with no Lua function active on
the main state.

**Test B, pause and resume in place.** The engine is unwound at every *n*th
quiescent point and `tf_resume()` is called on the same instance, with no
memory copied.

| Engine | Quiescent points in the run | Pauses tried | Output |
| --- | --- | --- | --- |
| pdfTeX, 67 pages | 349,983 | 3, 35, 351 | identical |
| LuaTeX, Latin Modern, 68 pages | 505,504 | 5, 50, 507, 5211 | identical |
| LuaTeX, fontspec + EB Garamond + unicode-math, 32 pages | 380,830 | 3, 38, 381, 3926 | identical |

"Identical" means the `.pdf`, `.aux`, `.toc` and `.out` have the same SHA-256
as an uninterrupted run's, and for LuaTeX the cache directory under
`/texmf-var` too. A control run confirms that two uninterrupted runs are
identical to each other.

The LuaTeX guard never had to defer a pause (0 of about 9,000), although the
document ran 20 to 40 nested `tex.runtoks` loops and luaotfload's callbacks on
every paragraph: those start and finish between two iterations of the top-level
loop.

**What this establishes.** At `big_switch` no state lives in C locals or on the
wasm value stack: TeX's own stacks (input, save, semantic nest, conditions) are
arrays in memory, as Knuth wrote them. A quiescent point is a safe place to
stop, and there are about five thousand of them per page.

## 3. A snapshot of linear memory is a complete checkpoint

**Test C, rollback in place.** Take a snapshot at the first quiescent point
after page *p₁*; run on to page *p₂*; restore the snapshot; resume to the end.

| Engine | Spans (*p₁* → *p₂*) | Output |
| --- | --- | --- |
| pdfTeX | 3 → 20, 30 → 31, 1 → 60 | identical |
| LuaTeX, Latin Modern | 3 → 20, 30 → 31, 1 → 60 | identical |
| LuaTeX, EB Garamond | 2 → 12, 20 → 21, 1 → 28 | identical |

**Test D, a fresh instance.** The snapshot taken after page 3 is restored into
a newly created module instance on which `main()` was never called, and
resumed. Output identical, on both engines; for LuaTeX also with dozens of
further pauses on the way to the end.

**What a snapshot had to contain:**

1. the linear memory, all of it;
2. for each open stream: descriptor number, path, flags and position (pdfTeX
   had about eight at a page boundary: the source file being read, and the
   log, `.aux`, `.out`, `.toc` and `.pdf` open for writing);
3. the contents of the files the run had written so far (the `/work`
   directory, and for LuaTeX the luaotfload cache under `/texmf-var`).

Nothing else. The stack pointer is reset to its value at the entry of
`main_control`; no other wasm global matters; the function table is static.
Item 2 has a trap that the first version of the harness fell into: a
descriptor number can be reused for the same path with different flags
(LaTeX reads `doc.toc`, closes it, and opens it again for writing), so a
stream must be compared by path *and* flags.

**Restore needs the target at least as large as the snapshot.** LuaTeX's
memory grows during a run (382 MiB at the snapshot, 459 MiB later, 647 MiB
with a cold font cache). A snapshot smaller than the instance's current
memory restores correctly; a larger one needs the instance grown first.

## 4. Costs

| | pdfTeX, 128 MiB | LuaTeX, 128 MiB | LuaTeX, 382–459 MiB |
| --- | --- | --- | --- |
| Snapshot, whole memory copied | 10–11 ms | 9 ms | 25–34 ms |
| Restore, whole memory copied | 7–9 ms | 5–8 ms | 6–16 ms |
| Compare every 4 KiB page with the previous snapshot | 4.6 ms | 4.5 ms | 15.7 ms |
| Overhead of the hook (counter and countdown per quiescent point) | not measurable | ≤ 3 % with 5211 pauses | — |

**Memory touched by one page of typesetting**, measured by comparing a
snapshot after each page with the one before:

| | pdfTeX | LuaTeX, Latin Modern | LuaTeX, EB Garamond |
| --- | --- | --- | --- |
| 4 KiB pages that differ, median | 1.7 MiB | 2.6 MiB | 4.7 MiB |
| 90th percentile | 1.7 MiB | 3.1 MiB | 6.5 MiB |
| Maximum | 1.9 MiB | 10–12 MiB | 83 MiB |

The LuaTeX spikes are probably garbage-collection cycles, which rewrite the
mark byte of every live object; this is inferred, not confirmed.

**How much of that is real change** (pdfTeX, `pdftex/delta.mjs`, median per
page):

| Encoding of one page's delta | Size |
| --- | --- |
| The 4 KiB pages that differ, raw | 1672 KiB |
| The 1 KiB pages that differ, raw | 1092 KiB |
| Bytes that actually differ | 124 KiB |
| The changed 4 KiB pages, zstd level 1 | 766 KiB |
| XOR of the changed pages with their previous contents, zstd level 1 | 139 KiB |

The changed pages cluster: of 128 MiB of address space, one page of
typesetting touched thirteen 1 MiB regions, three of them heavily.

**Consequences for the design.**

- A checkpoint per page, stored raw, is 1.7 MiB: 500 MiB for a 300-page
  document. That fits the 2 GiB cap, and XOR with compression brings it to
  about 42 MiB when it is wanted (`docs/06-checkpoints.md` §6).
- Finding the changed pages by comparison costs more than typesetting a light
  page (4.6 ms against 2 ms). So checkpoints on a background pass are spaced by
  engine *time*, not taken every page, until write tracking makes them cheap
  (`docs/06-checkpoints.md` §3).
- A 4.6 ms comparison or an 8 ms copy on the keystroke path is a large part of
  a 30 ms budget. This is why the conductor keeps a second engine instance
  already restored to the checkpoint in front of the cursor
  (`docs/07-conductor.md` §5).

## 5. What the spikes did not test

Stated so that nobody takes them for established.

1. **Yielding by returning.** The spikes unwind by throwing Emscripten's
   `'unwind'` from the host call and reset the stack pointer on resume. The
   design has `tf_run()` *return* a status at a quiescent point, which needs no
   unwinding. It is the same re-entry at the same place, but it has not been
   run.
2. **Line-granular input.** The engines read through musl's `FILE` buffers,
   which read ahead by a kilobyte. The design replaces `input_ln`'s read with a
   host call that returns one line (`docs/04-engine-abi.md` §4).
3. **The host file system.** The spikes used Emscripten's MEMFS and NODEFS
   and saved stream state by reaching into `FS.streams`. The design uses its
   own file-system back end (`docs/05-vfs-and-journal.md`).
4. **The preview PDF back end.** Capturing objects as they are written,
   embedding fonts eagerly and whole, and rendering one page's objects as a
   small PDF with MuPDF.
5. **Checkpoints taken in the middle of a paragraph** at a line boundary.
   Test B pauses at arbitrary quiescent points, most of them inside
   paragraphs, so there is no reason to expect trouble, but a snapshot was
   only ever taken just after a shipout.
6. **Errors.** Every test document was correct. A run that stops with a fatal
   error, or that is aborted in the middle of a macro expansion, leaves the
   instance in an undefined state; the design always restores before reusing
   it, and that path is untested.
7. **Other machines.** All timings are from one fast ARM laptop under V8.
   Windows, Linux and older x86 hardware are unmeasured.

## 6. Facts read from the sources, not measured

- pdfTeX's `main_control` (tex.web §1030) keeps its working variables
  (`main_i`, `main_j`, `main_k`, `main_p`, `main_s`, `bchar`,
  `cancel_boundary`, `ins_disc`) as globals (§1032). Its only C locals are
  temporaries that carry nothing across `big_switch`.
- pdfTeX has no `setjmp`; fatal errors leave through `uexit()`. LuaTeX has
  Lua's, but none is active between `main` and the top-level `main_control`.
- mp-tikz-wasm's `tex.wasm` is linked with `pdftoepdf-stub.c`: pdfTeX cannot
  include a PDF as an image there. TeXforge needs the real `pdftoepdf.cc`
  (`docs/04-engine-abi.md` §8).
- mp-tikz-wasm's LuaTeX is `luatex`, not `luahbtex`: no HarfBuzz renderer.
  TeX Live's `lualatex` has been `luahbtex` since 2020
  (`docs/16-later-stages.md` §5).
- The owner's TeX+ (`~/Source/TeX+`) takes its checkpoints at the same place
  for the same reason: "a restored VM therefore resumes at `big_switch`"
  (`docs/port/phase4-in1-notes.md` there). Its notes on what a checkpoint must
  hold, and on two `\write` streams open on one file, were used in
  `docs/05-vfs-and-journal.md`.

## 7. Measurements from the build

Added as work packages finish. Each line names where the detail is.

### 7.1 Checkpoint store (M3, 2026-12-13)

Apple M4 Max, the machine busy with other work (load average 9–28); best /
median of 21 runs. Detail and commands: `docs/06-checkpoints.md` §9 and
`handover/core-checkpoint.md`.

| 128 MiB image, 1.7 MiB changed | Take | Full restore |
| --- | --- | --- |
| Random bytes (worst case) | 3.1–3.4 / 3.6–3.8 ms | 2.0 / 2.4 ms |
| Real pdfTeX memory | 2.7 / 2.8 ms | 0.8 ms |
| With a dirty-page hint | 0.2–0.3 ms | 0.1 ms |
| 448 MiB (LuaTeX size) | 9.6 ms | 7.0 ms |

- Stored size per page-step on real pdfTeX memory: 1664 KiB raw, 140 KiB
  cold (XOR with parent, zstd 1), agreeing with §4 above.
- Restoring a cold checkpoint at the end of a 15-step chain: 13–16 ms.
- Page comparison: `Buffer.compare` over a whole MiB first and then by page
  takes 2.6 ms for 128 MiB. A hand-made wasm SIMD loop was only 5 % faster and
  would need a copy to reach the slabs, so it is not used. Typed-array loops
  are 5 to 25 times slower.
- **Correction to the design:** comparing before a restore, to copy only what
  differs, is 2–3 times *slower* than a full copy. A restore is a full copy
  unless a dirty-page hint is given. The restore itself is faster than the
  spike's 8 ms because the store copies MiB-sized runs.

### 7.2 Rendering a page from its objects (M7a, 2026-12-13)

Apple M4 Max, Node 23.10, mupdf 1.28.6, the machine busy (load average
30–38); median / best of 60 runs. Detail and commands: `handover/preview.md`
and `docs/08-preview.md`.

**Pixel identity holds.** 40 pages (text, mathematics, TikZ, a rotated page,
each with an edited variant) drawn at 144 dpi from their one-page PDFs are
byte-identical to the same pages drawn from the whole PDF, for all three
feeding strategies.

**The keystroke case** (same fonts, new content stream; the visible part of a
text page at 2×, 1191 × 1000 pixels; target 15 ms):

| Strategy | Median | Best |
| --- | --- | --- |
| A fresh document per page | 6.38 ms | 6.22 ms |
| One document, incremental updates | 6.48 ms | 6.26 ms |
| **One live document, mutated** | **1.17 ms** | 1.13 ms |

A mathematics page takes 1.0 ms and a shaded TikZ page 4.2 ms with the live
document. A fresh document spends 4.4 ms reloading fonts. **Rasterising was
the design's second-largest risk and is no longer one.**

Corrections to the design, now in `docs/08-preview.md`: the keystroke path
draws the visible region as one pixmap in one worker (tiles across workers
cost 1.4 to 9 times more); MuPDF's JavaScript interface cannot parse PDF
source, so the package has its own small parser; replacing a font in place
needs the resource store emptied, which keystrokes never do.

**A fact about pdfTeX found on the way:** stock pdfTeX stops with `builtin
glyph names is empty` when it embeds a Type 1 font with a built-in encoding
whole (`<<file.pfb`) while `\pdfgentounicode=1`, which LaTeX 2025 sets by
default. Every Computer Modern, AMS and RSFS font is such a font; Latin
Modern, encoded through `.enc` files, is not. Preview mode's whole-font
embedding (`04-engine-abi.md` §7.4) must deal with this.

Not measured: a browser worker, several workers, memory.

### 7.3 TikZ figure jobs (2026-12-18)

A figure job (`19-tikz-externalisation.md` §3) of the made-up document of the
TikZ tests (`core/test/integration/tikz-doc.ts`: one page, four pictures),
timed by `FigureResult.ms` from the instance's creation to its result:

| Engine | One job |
| --- | --- |
| pdfLaTeX | 225–234 ms |
| XeLaTeX (xdvipdfmx included) | 316–328 ms |
| LuaLaTeX | 377–403 ms |

Each is a boot, TikZ's preamble and the whole document with the other
pictures optimised away; a longer document costs its own length per job. The
figures are byte-identical in `.md5` and `.dpth` to TeX Live 2025's, and drawn
pixel for pixel the same (`tikz-native.test.ts`).
