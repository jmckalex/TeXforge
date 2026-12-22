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
  (`docs/16-later-stages.md` §5). Since 2026-12-22 mp-tikz-wasm also builds
  `luahbtex` (branch `luahbtex-2`), and TeXforge's LuaTeX patches apply to
  it unchanged: LuaHBTeX's C is LuaTeX's (the same files, compiled with
  `-DLUATEX_HARFBUZZ_ENABLED`) plus luaharfbuzz, HarfBuzz and Graphite2.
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

### 7.4 LuaLaTeX keystrokes (2026-12-19)

Where a LuaLaTeX keystroke's time went, and what four preview-only engine
patches (`04-engine-abi.md` §7.4, 0021 to 0024) took out without changing a
byte of output. Apple M4 Max, Node 23.10, TeX Live 2025's tree; load average
3 to 8 (another agent's tests running). Before: tfluatex `9da5842c…`; after:
`71081a30…`.

**Session** (`core/bench/mid-document/keys.ts`, a key every 150 ms, 30 keys;
first changed page, median, ms):

| Document, place | pdfLaTeX | LuaLaTeX before | LuaLaTeX after |
| --- | --- | --- | --- |
| `corpus/article`, page 1 | 10 | 82 | 10 |
| `corpus/article`, page 3 | 11 | 17 | 10 |
| `corpus/article`, page 6 | 16 | 42 | 15 |
| a one-page article | 61 | 70 | 15 |
| `corpus/fontspec`, page 1, line 40 | — | 191 (7 keys of 27 held: 320–388 with the wait) | 108 (none held) |
| `corpus/fontspec`, page 1, line 58 | — | 168 (8 held) | 82 |
| `corpus/fontspec`, page 2 | — | 45 | 27 |

**Application** (`app/test/measure/keystroke.ts`, 60 keys 300 ms apart; key
to new pixels, median / 95th percentile, ms):

| Document, place | pdfLaTeX | LuaLaTeX before | LuaLaTeX after |
| --- | --- | --- | --- |
| article, page 1 | 14.8 / 19.2 | 86.1 / 90.0 | 18.8 / 23.3 |
| article, page 3 | 15.9 / 21.0 | 25.7 / 29.8 | 20.3 / 25.4 |
| fontspec, page 1 | — | 192.5 / 205.8 | 112.9 / 118.1 |

In the application the session is all of the difference: editor 1.3 ms, the
trip to the core 0.1, back 0.1, the viewer 6.5 (rasterising 1.5) for fontspec
before and after, as for pdfLaTeX. Lua's collector was not a cost. The
application test that types `Indeed, ` into fontspec at once after placing the
cursor (`core/test/integration/app.e2e.ts`) saw its first updated page 283 ms
after the first key before, 204–212 ms after (pdfLaTeX's article: 66 ms).

Memory is unchanged: the instance's linear memory after opening is the same
(128, 154 and 382 MiB for the one-page article, `article` and fontspec), and
the checkpoint store holds +5, −8 and −3 MiB (the map file's bytes and parse
are in the boot checkpoint; faster runs take fewer checkpoints).

**Where the session's time went** (fontspec, page 1, line 40; a CPU profile
of a build with function names, ms per key, before → after): writing the
page's fonts whole 95 → 15 (a million character codes per font through
`get_sa_item`, 0021; the CFF table copied a byte at a time, 0023); parsing
`pdftex.map` 41 → 0.5 (0022; what is left is the `memcmp`); luaotfload
defining the fonts the rest of the page uses (`\addfontfeatures`, `\textsf`)
21 → 21; its node callbacks 10 → 10; at the end of the run, closing the Lua
state 30 → 18 (0024). The page checkpoint after the page (29 MiB changed: the
new font instances) costs 10 ms, after the page is sent. In `corpus/article`
the fonts and the map file were all of LuaLaTeX's extra cost.

**Output:** every file of 12 documents in preview mode (the fidelity
documents and `text`, `math`, `corpus/fontspec`, `article`, `hello`,
`microtype`, and made-up ones with `\pdfextension mapline`, an unprefixed
`mapfile`, a project `pdftex.map` with a duplicate entry), run straight
through and from checkpoints at boot and after page 1, and the PDF, `.aux`,
`.toc`, `.synctex` and log of sessions with keystrokes on TeX Live's tree, are
byte for byte the old engine's, but for what moves with the memory layout and
moves the same way when the old engine's layout is moved: the log's "N fonts
using M bytes" and the cache luaotfload writes cold for Garamond-Math.

### 7.5 pdfLaTeX keystrokes and the font map (2026-12-19)

Where a pdfLaTeX keystroke's time went when its run went back to before
pdfTeX's first use of the font map, and what two preview-only patches
(`04-engine-abi.md` §7.4, 0022 and 0024, ported from LuaTeX's) took out
without changing a byte of output. Apple M4 Max, Node 23.10, TeX Live 2025's
tree; load average 11 to 19 (four other agents at work), noted with each
table. Before: tfpdftex `76d40dcb…`; after: `1d376593…`. Made-up documents:
a one-page article, a twelve-page article; and `corpus/article`.

**Session** (`core/bench/mid-document/keys.ts`, a key every 150 ms, 30 keys;
first changed page, median, ms; load 11 to 16):

| Document, place | Before | After |
| --- | --- | --- |
| one-page article, its second paragraph | 60 | 8 |
| twelve pages: page 1 / page 6 / page 12 | 8 / 3 / 3 | 8 / 3 / 3 |
| `corpus/article`: page 1 / page 3 / page 6 | 6 / 5 / 7 | 6 / 6 / 7 |
| a comment in the preamble (key to the run's end): one-page article | 67 | 16 |
| the same, twelve pages | 89 | 33 |
| the same, `corpus/article` | 72 | 20 |
| plain TeX (`pdftex`), one page | 59 | 8 |

**Application** (`app/test/measure/keystroke.ts one`, 60 keys 300 ms apart;
key to new pixels, median / 95th percentile, ms; load 14 to 20): the
one-page article 59.2 / 62.9 before, 14.4 / 18.6 after; the session's part
51 → 5.8 ms; editor, trip to the core and back, and the viewer unchanged.

Which keys gain: those whose run starts before the map is first used. The
format reads it at the end of `\begin{document}` (`\pdfmapline{+}`,
`core/src/host/format.ts`), so most keys on page 1 of a longer document
already started after it and gain nothing: the conductor keeps a checkpoint
after `\begin{document}` when the document is long enough to need one. A key
in the preamble runs again from the boot checkpoint; in a short document the
nearest checkpoint before a key is often the preamble's (in the one-page
article, line 2 for a key on line 9); plain TeX reads the map at its first
page.

**Where the time went** (one-page article; a CPU profile of a build with
function names, 20 keys, ms per key, before → after): `fm_read_info` 55 →
0.75 (46,028 lines read a character at a time through stdio; what is left is
reading the file again and the `memcmp`, 0.55); at the end of the run,
`fm_free` freeing the trees 3.2 → 0.3 (`tf_finish` as a whole). The engine's
part of a key is now about 6 ms. pdfTeX's font writers (Type 1 decrypted and
encrypted again a byte at a time, TrueType rebuilt) cost 1 to 3 ms on a first
page with several fonts: LuaTeX's 0023 was not ported.

**Memory and opening:** the checkpoint store holds 3 to 5 MiB more (the
map's bytes and parse are in the boot checkpoint), and faster runs take
fewer page checkpoints (one is taken only 50 ms of engine time after the
last). Opening (to the session settled) was quicker in all ten pairs
measured, by 40 to 270 ms, median 95 (under load).

**Output:** every file of 33 documents in preview mode on mp-tikz-wasm's
tree (the corpus's, among them `article`, `beamer`, `tikz`, `natbib-bibtex`,
`includeonly`, `pdf-figures`; `text`, `math`, `hello`, `microtype`; and
made-up ones with `\pdfmapline` early and late, `\pdfmapfile` with `+`, with
`=` and without a prefix, before and after the first page, a project
`pdftex.map` identical to the tree's, with a duplicate entry, with CRLF
line ends, without a final line end, with a subfont entry, with a line of
1,011 bytes, `\pdfsuppresswarningdupmap`, the map changed after boot, a
document using no font from the map), run straight through and from
checkpoints at boot and after page 1, and the PDF, log, `.aux`, `.toc` and
`.synctex` of sessions with keystrokes on TeX Live's tree (11 projects,
TrueType Arvo with Type 1 CM, lmodern with the tree's map copied in, plain
TeX among them), are byte for byte the old engine's. The master oracle, the
preview fidelity tests and eight pdfLaTeX fuzz runs (`article` 60 edits and
40 twice, `includeonly`, `natbib-bibtex`, `math`, `longtable-multicol` 40,
`tikz` 30) pass.

### 7.6 XeLaTeX keystrokes (2026-12-19)

Where a XeLaTeX keystroke's time went, and what four preview-only xdvipdfmx
patches and one XeTeX patch (`04-engine-abi.md` §7.9, xdvipdfmx 0012 to 0015,
XeTeX 0021) took out without changing a byte of output. Apple M4 Max, Node
23.10, TeX Live 2025's tree; load average 7 to 14 (six other agents at
work). Before: tfxetex `96a4ab5e…` (the shipped `d36efd0c…`'s sources, rebuilt;
they differ only by an unrelated import); after: `a3926f08…`, with the object
store comparing a page's fonts with Node's `Buffer.equals` instead of a loop
(`core/src/objects/store.ts`; a whole TrueType font is megabytes). The
pdfLaTeX column is tfpdftex `76d40dcb…`, before §7.5's patches.

**Session** (`core/bench/mid-document/keys.ts`, a key every 150 ms, 30 keys;
first changed page, median, ms):

| Document, place | pdfLaTeX | LuaLaTeX | XeLaTeX before | XeLaTeX after |
| --- | --- | --- | --- | --- |
| `corpus/article`, page 1 (XeLaTeX: with fontspec, Latin Modern) | 5–9 | 10–11 | 70 | 19 |
| `corpus/article`, page 3 | — | — | 11 | 11 |
| `corpus/article-xelatex` (Pagella, Heros, Latin Modern Mono), page 1 | — | — | 69 | 16 |
| the same, page 3 | — | — | 12 | 12 |
| five system fonts (Georgia, Helvetica Neue, Menlo, Baskerville, Hoefler Text), page 1 | — | — | 99 | 27 |
| the same, page 3 | — | — | 12 | 12 |
| system and TeX fonts, unicode-math, TikZ, Arabic, Hebrew and Hindi by polyglossia, `\XeTeXpicfile`, page 1 | — | — | 126 | 46 |
| a one-page article | 9 | 16–17 | 87 | 25 |

**Application** (`app/test/measure/keystroke.ts article-xe`, the article
under XeLaTeX with fontspec, `MEASURE_AT=0.1`, 40 keys 300 ms apart; key to
new pixels, ms): median 80.1 → 29.2, 95th percentile 87.8 → 34.0; the
session 71.3 → 19.9, the viewer 7.3 → 7.6, the editor and both trips as
for the other engines. A new glyph in a font already used: 76–79 → 24–28; a
font not used before (`\textsf{Q}` pasted): 94.5 → 44.1. (pdfLaTeX's
article on page 1 is 14.8 in §7.4's run.)

**Where the session's time went** (`corpus/article` with fontspec, page 1; a
CPU profile of a build with function names, ms per key over the whole run,
before → after): parsing `pdftex.map` (5.5 MB, 46,000 lines, every
keystroke on page 1 restores a memory image from before it is read) 60 →
2.2 (0012; what is left is the `memcmp` and `kanjix.map` and `ckx.map`
added to the big table); the glyph lists 2.6 → 0.3 (0013); freeing the map
at the end of the run 5.1 → 0.6 (0014); writing the fonts whole 26 → 25
(about 13 of them on page 1: Latin Modern's charstrings, the Computer Modern
maths fonts converted from Type 1, and ToUnicode maps through GSUB); finding
the fonts' files 7.5 → 7.1. With TrueType fonts, writing them whole also ran
two linear searches per glyph: on the document with five system fonts
`tt_get_index` took 6 ms and `tt_find_glyph` (inside `tt_build_tables`) most
of its 11 ms per key; both are table lookups now (0015). The page
checkpoint after the page costs 8–9 ms, after the page is sent.

**Memory** is unchanged: the instance's linear memory is 290 MiB after boot
and 348–360 MiB after the first page, before and after (pdfTeX: 128 MiB,
LuaLaTeX's article 154 MiB). It is XeTeX's arrays as `texmf.cnf` sizes them
(`eqtb` covers all of Unicode; `font_mem_size` and `main_memory` as for
pdfTeX) and Emscripten's growth in 20% steps; smaller arrays would change
what a document may do, so they stay. The checkpoint store holds +1 to
+8 MiB (the map's parse is in the boot checkpoint).

**Output:** every file and every object hook of 28 documents in preview
mode, run straight through and from checkpoints at boot and after page 1 on
the test tree (the three fidelity documents; golden 01 and 03 to 10; made-up
ones with Amiri, David CLM and Shobhika, `\XeTeXpicfile` PNG and JPEG, EB
Garamond and Garamond-Math by unicode-math, the computer's TrueType fonts and
collections, a project `pdftex.map` with a duplicate entry or a line
xdvipdfmx warns about, a project glyph list (with an unencoded glyph whose
ToUnicode comes from it) or one with an invalid line, a `pdftex.map` or glyph
list changed after boot, `dvipdfmx.cfg` loading another map first or in
append mode, `pdf:mapline` and `pdf:mapfile`), and the PDF, `.aux`, `.toc`,
`.synctex` and log of sessions on TeX Live's tree with keystrokes on pages 1
and 3, are byte for byte the old engine's.

### 7.7 First open and cold start (2026-12-19)

What a user waits through the first time, and the first time after an update
(`10-tex-distribution.md` §3a). Apple M4 Max, 16 cores, 64 GB, TeX Live 2025;
load average 6 to 23 from other work throughout. Launches are measured with
`packages/app/test/measure/startup.ts` (hidden Electron, a data folder of its
own; ms from the main process's creation), one at a time.

| | before | after |
| --- | --- | --- |
| Launch to window | 230–340 ms | 235–325 ms |
| Launch to the welcome screen (no project) | 390–500 ms | 395–435 ms |
| Warm open to first page: pdfLaTeX, hello | 250–260 ms | 180–190 ms |
| LuaLaTeX, a short document / fontspec (EB Garamond) | not measured / 1.6 s | 475–490 ms / 1.6–1.7 s |
| XeLaTeX, `corpus/article-xelatex` | 740–820 ms | 645–665 ms |
| DVI, `corpus/pstricks` | 475–530 ms | 505–530 ms |
| Empty data folder, project opened at launch: pdfLaTeX | 6.6 s | 6.6 s |
| LuaLaTeX hello / fontspec | 18.1 / 23.8 s | 19.1 / 24.4 s |
| XeLaTeX / DVI | 7.0 / 7.6 s | 7.2 / 8.0 s |
| Empty data folder, project opened 10 s after launch: pdfLaTeX | 5.8 s | 0.30 s |
| Opened 40 s after launch: LuaLaTeX | 17.5 s | 0.55 s |
| XeLaTeX | 6.5 s | 0.69 s |
| DVI | 5.9 s | 0.56 s |
| A project at shell escape `off` or `full`, other projects' formats made | builds its own (about 6 s; LuaLaTeX also its names database, about 10 s, and every face) | none |
| The core's thread held while a LuaLaTeX names database is made (another window open) | 9.9 s | 0.38 s |
| ... while a new face is cached (FandolSong, another window open) | about 1.1 s | 0.12 s |

- The warm pdfLaTeX and XeLaTeX opens gained 70 to 150 ms, probably from
  the warm-up: before, it looked for a format at shell escape `off`, which
  a launch with a project never let it finish, and built it in the core's
  thread, slice by slice, until the project's open cancelled it; now it
  finds the format made and only warms the engine.
- Unchanged within the noise where nothing is prepared ahead: a project
  opened at the first launch waits for what it needs (format, names
  database, faces) as before. Before, the warm-up built pdfLaTeX's format
  at shell escape `off`, which the default project (`restricted`) could not
  use, so even a project opened later at the first launch waited for it.
- Ahead of time on this machine, from launch: pdfLaTeX's format by about
  6 s, every item by about 30 s with two workers (each item limited to 1 s
  of waiting for a quiet machine in these runs, `TEXFORGE_PREPARE_WAIT_MS`,
  since the load per core stayed above 0.6). At later launches the check
  costs 10 to 50 ms per item in a worker.
- A face made in a worker costs its own window about half a second more
  (the worker's start, the distribution opened, LuaTeX booted): measured
  per face 1.2 to 1.8 s against 0.6 to 1.1 s in the run. So it is used only
  while other sessions are open.
- Memory, the first LuaLaTeX open on an empty data folder in one process:
  peak 1.61 GB with the worker, 1.80 GB in the thread; afterwards 1.50 GB
  against 1.80 GB (the worker's memory goes when it ends).
- Bare Electron 44 on this machine: `ready` at 140 ms, a window at 190 ms;
  TeXforge's window at about 245 ms. Compiling `main.cjs` takes 11 ms (1.5 ms
  from a code cache), `core.cjs` 12 ms; the renderer already has a code
  cache (`codeCache: true` on its scheme).

### 7.8 Reopening on another day (2026-12-20)

Saved typesetting read back on the day after it was saved
(`NEXT_DAY=1 node packages/core/bench/saved-typesetting.ts`, which reopens
with a date one day later; docs/06 §7, docs/05 §5). Apple M4 Max, TeX Live
2025, load average 7 to 9 from other work. Before patches 0060 and 0061 every
LaTeX document went back to `boot` on a new day (expl3's `\everyjob` reads the
date in every job), which costs what a cold run costs less the engine's
start; the cold column is that run.

| document | engine | settled, cold (before: from `boot`) | settled, read back the next day | where it went on from |
| --- | --- | --- | --- | --- |
| article (6 pp., `\today` in `\maketitle`) | pdfLaTeX | 343 ms | 137 ms | the preamble's last checkpoint |
| fontspec (2 pp., EB Garamond) | LuaLaTeX | 2038 ms | 98 ms | nothing typeset again |
| article-xelatex (6 pp., `\today`) | XeLaTeX | 799 ms | 359 ms | the preamble's last checkpoint |
| book-300 (300 pp., hyperref) | pdfLaTeX | 8230 ms | 183 ms | nothing typeset again |

- book-300 reads no date; before patch 0061 its only clock-dependent entry
  was the size of `book.out` that rerunfilecheck (hyperref) asks for at
  `\begin{document}`, a full stat of a project file whose time is the
  session's date. With 0060 alone it went on from the preamble's last
  checkpoint and settled in 1836 ms.
- LuaLaTeX's boot read the wall clock 66 times (luaotfload's timings, about
  56; lualibs' seed, time zone, `os.runtime` and timers; expl3.lua's `%z` and
  the epoch of `\sys_timer:`), all before the first line. All are now known
  callers served engine time; the fontspec document reads nothing else.
- Byte for byte: pages, SyncTeX, diagnostics, destinations, `.aux` and the
  log equal a fresh run on the new day (`saved-date.test.ts`, three engines),
  also when the log's date changes length (the 9th to the 10th, the 31st to
  the 1st).

### 7.9 A TikZ picture read through an instrumented run (2026-12-22)

Spikes for `22-tikz-editor.md` (`spikes/tikz-editor/`, with the commands in
its README). Apple M4 Max, Node 23.10, tfpdftex in an `EngineHost` over an
in-memory project, the built-in tree (pgf 3.1.11), load average 6 to 11. A
made-up two-page paper with four pictures; wrappers round seventeen PGF and
TikZ macros, read at the marked picture, report its statements, the tokens
TikZ's dispatcher acted on with resolved points and frames, nodes, soft
paths and the box, and ship the picture as a page of its own.

- **Reading:** 28 of 33 items read whole by a subset parser and confirmed by
  the run (same dispatcher tokens; plain-number coordinates where the parse
  computes them, to 0.02 pt); 28 of 46 path points such coordinates, the
  rest resolved by TeX; every node's anchors and text box.
- **Nothing changes:** the paper's streams with the macros are byte for byte
  those without, but for the name of a font resource the picture's page
  uses first; a picture with a mark before each item has the page of the
  unmarked one; the page's origin is where the captured box says, to
  0.0005 bp.
- **The round trip:** nine edits (points, a control, nodes, a relative
  point, a text, a `positioning` distance, a new statement, options)
  written back as one to four spans and verified by a second run, 23
  checks.
- **Cost**, medians of 9, capture on:

| Picture | Cold (boot, preamble, body before it, picture) | The picture alone |
| --- | --- | --- |
| 10 statements, paths | 174 ms | 11 ms |
| 10 statements, 8 nodes, `to` paths | 216 ms | 39 ms |
| scopes, a loop, `calc` | 231 ms | 23 ms |
| decoration, plot, matrix | 261 ms | 34 ms |

  "Alone" is from the slice in which the picture begins to its page, in a
  whole run; not yet measured from a checkpoint. The whole paper: 264 to
  276 ms without the macros, 261 to 284 ms with. A key inside a picture in
  the paper's own session (`core/bench/mid-document/keys.ts --find`): first
  changed page in 60 to 77 ms where the page holds three pictures and text,
  18.5 ms where the picture is nearly alone on its page.

Not measured: LuaLaTeX, XeLaTeX, a session with checkpoints, raster and
window.
