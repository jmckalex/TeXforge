# 16 — Later stages

Designed far enough to know they fit. None is needed for a first release.

## 1. Early cut-off (M15)

**The idea.** After an edit, the re-run typesets the changed paragraph, and
usually, a page or two later, the engine is in *the same state as the
previous run was at the same place*: same registers, same macros, same
pending material, about to read the same input. From there the two runs are
identical. So stop, and adopt the previous run's later pages and checkpoints.

This turns "re-typeset to the end of the document" into "re-typeset until
the change has been absorbed", and it is the general answer to
`05-vfs-and-journal.md` §5 as well.

**Why it is not in stage 0.** It needs a way to say two engine states are
the same, and equality of memory images does not work: a re-run allocates
nodes in a different order, so equivalent states differ in every pointer.
(Measured: successive pages differ in 1.7 MiB of pages but only 124 KiB of
bytes; equality never happens by accident.)

**What it needs: a structural hash.** A walk from the engine's roots that
hashes what is reachable by *content*, following pointers rather than hashing
them: the equivalents table, the save stack, the semantic nest and its
lists, the input stack's token lists, the page builder's contributions and
insertions, the conditional stack, open files with their positions, the font
tables in use.

**TeX+ has done this**, for the same engine. `~/Source/TeX+` classifies all
638 of pdfTeX's global variables (hashed, scratch, derived) and has
`Tex::state_hash` with an exhaustiveness check
(`crates/txp-vm/src/checkpoint.rs`, `checkpoint_hash.rs`, and
`docs/port/phase4-in1-notes.md`). Its notes also record what must be
*excluded* for convergence to be detectable: its `phase4-in4-notes.md` found
the string-pool pointers and the absolute PDF output offsets among them. The
port to C for the wasm pdfTeX follows that classification variable by
variable; the web2c C keeps Knuth's names, so the correspondence is direct.

**Protocol.** At each page checkpoint of a run, store the structural hash and
the journal position. On a re-run, at each page boundary reached with the
same pending input, compute the hash and compare with the previous run's at
that input position. Equal: stop; rebase the old run's later checkpoints
(they are valid: equal states and equal inputs give equal futures); deliver
nothing further.

One complication the old pages bring: their PDF object numbers and offsets
were assigned in the old run. Either exclude those counters from the hash
and renumber when delivering (the page bundles are self-contained, so
renumbering is local), or require them equal, which holds whenever the edit
did not change how many objects were written. Start with the second.

**Gate.** The master oracle, unchanged, with cut-off on. And: on `book-300`,
a keystroke that does not change the page count settles in under 100 ms.

**LuaTeX.** Its state includes the Lua heap. A structural hash of an
arbitrary Lua heap (closures, upvalues, userdata) is a research problem.
Options, in order of promise: hash the TeX side only and treat any Lua
activity between two page boundaries beyond the known font callbacks as "do
not cut off here"; or move LuaTeX users who need this to TeX+ when its
LuaTeX personality exists.

## 2. Page-tail reuse and the paragraph path (M16)

The owner's original picture: only the edited paragraph is recomputed, and
the rest of the page is reused.

With early cut-off, the remaining cost of a keystroke is: the paragraph, the
rest of the page's material (already broken into lines in the previous run,
but re-read and re-broken now), and the output routine. For pdfTeX on text
that is 2 ms and not worth attacking. For a page with a heavy figure after
the cursor, or for LuaTeX, it can be.

**Sketch.** At paragraph ends, record a hash of the state *excluding the
current vertical list*. If, after re-breaking the edited paragraph, the
paragraph has the same number of lines with the same heights and depths and
the state hash matches, then the material below it on the page is unchanged,
and the page can be rebuilt by splicing the new lines into the old page's
box list, without reading further input. If the line count changed, fall
back to running.

This is delicate (marks, inserts, `\vadjust`, penalties between lines all
flow through the page builder), and it is exactly the kind of semantic
shortcut the design otherwise avoids. It should be attempted only with the
master oracle in place, and only if measurements on real documents say the
page tail is where the time goes.

## 3. Parallel chapters

`\include`d chapters start on a new page with state that depends on earlier
chapters only through counters and the `.aux`. With a checkpoint at each
chapter start and enough memory, the tail pass could run chapters on several
engine instances at once, each from its own checkpoint, validated afterwards
by early cut-off's state comparison at the joins. Worth it only for very
long documents under LuaTeX.

## 4. TeX+ as a back end (M17)

`03-session-protocol.md` §6. When TeX+'s pdfTeX personality has a PDF writer
that can deliver objects per page, a `texplus` process speaking the session
protocol replaces the actor. It brings native speed, checkpoints that are
structure-shared instead of memory images, early cut-off that already
works, and provenance to the glyph. Fonts, `kpathsea`, and the long tail of
real-world documents are where it would need to catch up with the TeX Live
engines, and the corpus and oracles here are the test of that.

The two back ends can be run side by side on the same edit script and
compared page for page. That is a strong test of both.

## 5. LuaHBTeX (done, 2026-12-22)

TeX Live's `lualatex` is `luahbtex`: LuaTeX with HarfBuzz, used by
`fontspec` when a font asks for `Renderer=HarfBuzz`, and needed for Arabic,
Devanagari and other scripts that luaotfload's Lua shaper handles less well.

Done as planned, in two steps. mp-tikz-wasm ported LuaHBTeX (its branch
`luahbtex-2`: HarfBuzz 10.2.0, Graphite2 1.3.14 and luaharfbuzz from the
pinned TeX Live source, gated against a native build of the same source).
TeXforge's LuaTeX patch series then applied to it unchanged (the patched
files are the same; they are compiled with LuaHBTeX's recorded flags and
linked with its objects by em++): `engines/scripts/build-luatex.sh luahbtex`
writes `tfluahbtex.{mjs,wasm,json}`. The engine interface is unchanged; the
state HarfBuzz adds is in linear memory like everything else.

LuaLaTeX runs on it, as TeX Live's does (`host/tree.ts` `formatBuild`); its
format, luaotfload's cache tree and kept sessions are keyed by its build, so
the first LuaLaTeX open after the change prepares them again, once.
`TEXFORGE_LUALATEX_BUILD=luatex` runs LuaLaTeX on tfluatex instead (for
measurements). tfluatex stays: plain LuaTeX (`luatex`) runs on it, as TeX
Live's `luatex` runs on the `luatex` binary (`04-engine-abi.md` §10).

What it costs, measured in the app on an M4 Max (load 5 to 15, a release
being built beside it), tfluatex against tfluahbtex: a key on page 1 of
`corpus/article` reaches the screen in 17.5 to 17.9 ms against 17.8 to 18.3
(the session's part 8.8 against 9.3; at load 5 to 8 the difference is 0.3 to
0.5 ms); on page 1 of `corpus/fontspec` 114 to 116 ms against 113 to 116. The
core's working set after the first page is about 40 MB more with Latin
Modern (905 against 945 MB), its peak the same within the runs' spread. A
cold first open (format, names database, Latin Modern's caches, first page)
settles in 18.0 to 19.2 s against 18.0. The module is 5,287,543 bytes against
4,429,661 (+0.86 MB); `lualatex.fmt` is 6.53 MB with either.
 Gate: `engine-wasm/test/luahbtex-native.test.ts` (native
LuaHBTeX, byte-identical PDFs) and the LuaTeX engine suite with
`TEXFORGE_LUATEX_BUILD=luahbtex`.

## 6. XeTeX

Done: tfxetex, XeTeX from mp-tikz-wasm's port with TeXforge's engine patches,
fonts through fontconfig over the VFS (`10-tex-distribution.md` §5a), XDV made
into PDF by the xdvipdfmx linked into the same module (`04-engine-abi.md`).

## 7. DVI documents

`latex` → `dvips` → `ps2pdf`, PSTricks, `dvipdfmx`. The quiescent-point
machinery is the same in DVI mode. What differs is the page output: DVI
pages instead of PDF objects. mp-tikz-wasm has dvisvgm in wasm, so a `svg`
page output (already a variant in the protocol) is the natural route; or
`dvipdfmx` per page. PostScript specials (PSTricks) need a PostScript
interpreter, which is where it stops being small.

Done: the `latex` route. pdfTeX hands each DVI page over (`04-engine-abi.md`
§7.10), mp-tikz-wasm's dvips and Ghostscript make it a one-page PDF in a
worker (`10-tex-distribution.md` §6a), and the preview shows it when it is
ready (`08-preview.md` §9). Still to do: `dvipdfmx` as a second route, and
links between pages in the preview (a page's PDF has no target on another).

## 8. In the browser

The core is JavaScript and WebAssembly. A browser build would replace the
Node file access with the Origin Private File System or the File System
Access API, the TeX tree with HTTP range requests against bundles (as
mp-tikz-wasm's `LazyFS` does), and worker threads with Web Workers. Nothing
in the architecture stands in the way; `SharedArrayBuffer` needs
cross-origin isolation.

## 9. Smaller things

- **MetaPost figures** (`.mp` files, `luamplib`) previewed through
  mp-tikz-wasm's `mp.wasm`.
- **Spelling and grammar**, with TeX-aware tokenising.
- **A visual diff of the typeset document** between two git revisions: two
  sessions, pages compared by their bundles.
- **Collaboration**: the session protocol is already a stream of small
  changes; a CRDT on the buffers and one typesetting session per
  participant.
- **`tf watch --serve`** as a language-server-like back end for other
  editors.
- **Saved typesetting across days** (`06-checkpoints.md` §7): today a new
  day sends a LaTeX document back to `boot`, since expl3 reads the clock in
  `\everyjob`. Journalling which of the date's fields a read used, and
  following expl3's `\c_sys_*` constants by their uses (the name tracking of
  pdfTeX's patch 0019), would keep every checkpoint before the first use of
  `\today` valid. Also: saved sessions with figure or DVI jobs out, or a
  pass kept, which are not saved now, and the `tf` command's sessions.
