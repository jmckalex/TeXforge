# 04 — The engine interface

What is added to pdfTeX and LuaTeX so that the core can run them in slices,
see what they read, and take their pages as they are made. The result is two
modules, `tfpdftex.wasm` and `tfluatex.wasm`, with one interface.

The spikes (`15-verified-findings.md` §2–3) prove the central mechanism. The
rest of this document is design.

## 1. Principles

1. **Hooks, not changes.** Nothing here alters what TeX computes. With
   `tf.mode == 0` each engine must behave exactly as mp-tikz-wasm's does, byte
   for byte, and a test holds it to that (`12-testing.md` §1).
2. **All engine state is in linear memory.** Whatever the host keeps for the
   engine (open streams, the clock) is small, enumerated in §6, and saved with
   every checkpoint.
3. **The same interface for both engines.** The core has one engine host. An
   engine-specific fact belongs in §9 or §10, not in the core.
4. **One concern per patch**, numbered, with a comment that says why, in
   `engines/patches/`.

## 2. Running in slices

### 2.1 The control block

One structure in the engine's memory, whose address `tf_ctl()` returns. The
host reads and writes it directly through the memory view; it is part of every
checkpoint. The layout is ABI (64 bytes, offsets in the comments) and only
grows at the end. The type is `tf_ctl_t`: a typedef called `tf_ctl` would
clash with the function `tf_ctl()`. The definitions are in
`engines/src/tf_abi.h`, mirrored in `packages/engine-wasm/src/abi.ts`.

```c
typedef struct tf_ctl_s {
  int32_t abi;           /*  0: TF_ABI = 1 */
  int32_t mode;          /*  4: TF_MODE_* below; 0 = stock behaviour */
  int32_t countdown;     /*  8: quiescent points until the next yield */
  int32_t poll;          /* 12: macro expansions until the next tf_poll() */
  int32_t watch;         /* 16: nonzero: yield at line boundaries of real files */
  int32_t event;         /* 20: TF_EV_* raised since the last yield; the host clears it */
  int32_t reason;        /* 24: why tf_run() returned: TF_R_COUNT | TF_R_PAGE | TF_R_LINE | TF_R_END */
  int32_t pages;         /* 28: pages shipped so far */
  int32_t history;       /* 32: TeX's `history`, as of the last return to the host */
  int32_t line_fd;       /* 36: at TF_R_LINE: the descriptor whose next line is about to be read */
  int32_t line_no;       /* 40:               and that line's number */
  int32_t depth;         /* 44: LuaTeX: nesting that forbids a yield; always 0 in pdfTeX */
  int64_t clock;         /* 48: quiescent points passed since boot */
  int64_t now;           /* 56: the time the engine is told, seconds since 1970 */
} tf_ctl_t;
```

`mode` is a set of bits, one per group of hooks, so that each can be tested
alone against the stock program:

| Bit | Name | Turns on |
| --- | --- | --- |
| 1 | `TF_MODE_SLICED` | `main` returns before the loop; yields at quiescent points (0001, 0002) |
| 2 | `TF_MODE_LINES` | TeX source read through `tf_read_line` (0004) |
| 4 | `TF_MODE_CLOCK` | every time the engine is told comes from `now` and `clock` (0005) |
| 8 | `TF_MODE_DIAG` | errors and box warnings reported through `tf_diag` (0006) |
| 16 | `TF_MODE_PREVIEW` | the preview back end, §7 (0007 to 0011; pdfTeX's DVI pages, 0020) |

`poll` (0003) and the stat hint (0016) are active whenever `mode` is not 0.
The core runs with the first four bits set.

### 2.2 Entry points

| Export | Does |
| --- | --- |
| `tf_ctl()` | Address of the control block. |
| `main(argc, argv)` | With `TF_MODE_SLICED`: everything up to the first call of `main_control` (options, kpathsea, the format, the first line), then returns. Without: the stock program. |
| `tf_run()` | Runs the main loop from where it stopped until a yield or the end. Returns `TF_YIELD` or `TF_END`. |
| `tf_finish()` | What `main_body` does after `main_control` returns: `final_cleanup`, `close_files_and_terminate`, flush. Returns `history`. Only after `TF_END`. |
| `tf_set_now(seconds)` | Sets `tf.now` and what the engine derived from the old time, expl3's date constants among it (§6, patch 0060). A double, to keep the export free of 64-bit integers. Returns nonzero if the checkpoint cannot take the new date. |
| `tf_ensure_memory(bytes)` | Grows linear memory to at least `bytes` (restore needs the target at least as large as the checkpoint). Returns nonzero on success. |
| `tf_inject(text, len)` | 0018: while paused at a quiescent point, tokenise `len` bytes of TeX source under a fixed regime and put them at the front of the input (§2.5). |
| `tf_uses()` | 0019: address of the record of names made from characters with the host's prefixes (§2.6). |

The modules are linked with `-sEXIT_RUNTIME=0`, so `main` returning leaves the
runtime alive. A fatal error still leaves through `uexit()` and `exit()`, which
surface in the host as Emscripten's `ExitStatus` exception from `tf_run()`: the
run is over and the instance must be restored before it is used again.

### 2.3 The quiescent point

At the top of the main loop, before the token is fetched (pdfTeX: label
`big_switch`, tex.web §1030; LuaTeX: the head of the `while` in
`main_control`):

```c
big_switch:
  tf.clock++;
  if (--tf.countdown <= 0 || tf.event || (tf.watch && tf_line_boundary())) {
    if (tf_may_yield()) { tf_set_reason(); return; }   /* out of main_control, back to the host */
  }
tf_resume:
  get_x_token();
```

Re-entry skips the insertion of `\everyjob` and LuaTeX's `init_main_control`,
which belong to the first entry only. It also skips `big_switch` itself and
goes straight to `tf_resume`: the point it stopped at was counted and tested
before the return, and counting it again would make `clock` depend on how the
run was sliced. With this, `clock` at the end of a job is the same for every
countdown, and a countdown of 1 makes exactly `clock + 1` calls of `tf_run()`.

Yielding by returning needs no unwinding and leaves the stack pointer where
the next `tf_run()` expects it. (The spikes unwound by throwing; that works
too, and is kept only for aborts, §3.)

**Why this is sound.** TeX's stacks are arrays. At `big_switch` the C locals
of `main_control` hold nothing that lives across iterations, and the frames
above it (`main`, `main_body`) have nothing left to do but clean up. Verified
by pausing at thousands of such points.

`tf_line_boundary()` is true when the innermost file level of the input
stack (the first level below any token lists) is a real file (not the
terminal, a `\read` stream, or a `\scantokens` pseudo file) whose current line
is used up (`loc > limit`) and which `\endinput` is not about to close: line
n-1 has been read to its end and nothing of line n has. It sets `line_fd` and
`line_no` (= n). A checkpoint taken at any such point is valid for an edit to
line n and everything after it. With `watch` on, the engine yields at the
first such point for each line, once: a line is pending for many quiescent
points when it ends in a long expansion, and which of them is the last is not
known until the line is read.

*Corrected in M1.* The first version required the file to be the top input
level, as the line above used to say, and found almost no boundaries in
LaTeX. Most LaTeX lines end inside a macro (`\par` itself is one, for the
paragraph hooks), and the expansion's last tokens are often expandable
(`\fi`, an empty parameter), so `get_x_token` consumes them and reads the
next line within one fetch: there is no quiescent point with the file on top
and its line used up. Looking through the token lists finds one for every
line that is not read by a look-ahead (`\@ifnextchar` at the end of line
n-1 reads the first token of line n; then there is a boundary before n+1 but
none before n).

`tf.event` carries `TF_EV_PAGE` (a page was shipped since the last yield: the
host may want a page checkpoint at this, the first quiescent point after it).

`tf.clock` identifies a position in a run exactly. Tests use it to pause at
chosen points, and the journal stamps entries with it.

### 2.4 The countdown

The host sets `countdown` before each `tf_run()`. Default 2048, which is about
1.5 ms of pdfTeX and 4 ms of LuaTeX on the reference machine; the actor adapts
it to keep slices near 2 ms. Setting it to 1 single-steps, which the tests use.

### 2.5 Inject (patch 0018)

`tf_inject(text, len)` (`Engine.inject`) works only while the engine is paused at a quiescent
point: it yielded and `tf_run` has not been called since. It turns `len` bytes of TeX source into
a token list and puts the list at the front of the input as an inserted list
(`begin_token_list(p, inserted)`, tex.web §323), so that the `get_x_token` at `tf_resume` reads
it before anything else. TeX then executes the tokens itself, and `tf.clock` counts the
quiescent points they pass like any others; nothing else about slicing changes. When the list is
used up, `end_token_list` frees it.

It returns `TF_INJ_OK` (0), or, changing nothing: `TF_INJ_NOT_PAUSED` (1: not sliced, booted but
not yet run, or ended), `TF_INJ_UNBALANCED` (2: a `}` that closes nothing or a `{` left open),
`TF_INJ_NOT_UTF8` (3, LuaTeX), `TF_INJ_TOO_LONG` (4: a name over 4,096 bytes). The text is scanned
once to check it and only then again to build the list, so a refused text has entered no name in
the hash. An empty text, or one of comments and blanks only, is OK and inserts nothing. Each call
puts its tokens in front of everything, earlier injections at the same pause included: the host
injects in one call, or in reverse order. `Engine.inject` puts the text on the engine's stack,
below the frame of the call, not on the heap, so that the allocator's state (and every later
address, which Lua's tables can depend on) is what it was.

**The regime** (`engines/src/tf_inject.h`, shared by both engines) does not depend on the catcodes
in force, since the pause may be inside verbatim:

| Characters | Are |
| --- | --- |
| `\` | escape |
| `{` `}` | begin and end group |
| `$` `&` `#` `^` `_` | math shift, alignment tab, parameter, superscript, subscript |
| `~` | active |
| `%` | comment, to the end of the line |
| `A`–`Z` `a`–`z` `@` | letters |
| space, tab | space |
| 0x80 and up | pdfTeX: active characters, as pdfLaTeX has them when it reads the `.aux`; LuaTeX: UTF-8, a letter if musl's `iswalpha` (one Unicode table, every locale) says so, else other |
| everything else | other (`^^@` and DEL included) |

Lines end at LF, CR LF or CR. As `input_line` does, blanks at a line's end are dropped and a line
that had a terminator gets an end-of-line character after its last; the text's last line, without
a terminator, gets none. The end of a line is a space after a character, nothing after a control
word or a space, and nothing on an empty line (where TeX would make a `\par`). Spaces are skipped
after a control word, after a control symbol whose character is a space, and at a line's start;
two spaces are one. `^^` forms are reduced as TeX reduces them (LuaTeX also `^^^^` and `^^^^^^`
with four and six hex digits). A `\` at the very end of the text is `\csname\endcsname`; at the end
of a terminated line, `\^^M`. Names are looked up as `get_next` does when it may make new ones
(new names are entered in the hash): pdfTeX, one character as `single_base` + c, longer names
through `id_lookup` in `buffer[first..]` (as `\csname` does), an active character as
`active_base` + c; LuaTeX, every name through `id_lookup` on its UTF-8 bytes, an active character
through `active_to_cs`. 0019 does not record the names `inject` tokenises (§2.6), as it does not
record names typed in the source.

**LuaTeX** differs in the characters above 0x7F (decoded; letter or other by `iswalpha`, which is
close to but not the same as the catcodes `unicode-letters.def` gives LuaLaTeX), in rejecting text
that is not UTF-8, and in having no `single_base`. No callback (`process_input_buffer`,
`token_filter`) sees the text and the document's Lua state is not touched; `fixmem` and `buffer`
may be reallocated as TeX itself does when it grows them, and `active_to_cs` allocates and frees a
few bytes.

**Snapshots.** Everything `tf_inject` changes is in linear memory: one-word nodes (pdfTeX `mem`,
LuaTeX `fixmem`), the input stack, the hash and the string pool for new names, `buffer` above
`first`, `max_buf_stack`. The host state (§6) is untouched. **A checkpoint may be taken between
`inject` and the next `tf_run`**: restored and run, it gives what running on gives (tested, both
engines). It has the same `tf.clock` as a checkpoint taken at the same pause before the inject;
they are different states, and the host must not take one for the other.

**What to inject** (for the session; the engine knows nothing of LaTeX). Two things found here:

1. After `\begin{document}` a `.aux` line does not do what it did when the `.aux` was read.
   `\document` reads the `.aux` in `\begingroup\makeatletter\let\@writefile\@gobbletwo …
   \endgroup`, and then `\@onlypreamble` makes `\@newl@bel` (behind the kernel's `\newlabel`,
   and hyperref's `\bibcite`) `\@notprerr`. A bare injected `\newlabel` line gives "Can be used
   only in preamble" and typesets `r{x}{…}`. natbib's `\bibcite` does not use `\@newl@bel`.
2. The braces of `\@newl@bel`'s body make an empty atom in math mode (at a formula's start it
   makes a following `-` binary: tested, the pages differ), and a line end is a space token, glue
   in horizontal mode.

So the session injects the lines as `\document` reads them, in a box that is thrown away:

```tex
\begingroup\setbox0\hbox{\let\@writefile\@gobbletwo
\def\@newl@bel#1#2#3{{\@ifundefined{#1@#2}\relax{\gdef\@multiplelabels{%
\@latex@warning@no@line{There were multiply-defined labels}}%
\@latex@warning@no@line{Label `#2' multiply defined}}\global\@namedef{#1@#2}{#3}}}%
<the .aux lines>
}\endgroup
```

`\@newl@bel` is the kernel's (latex.ltx of the pinned tree; a package that redefines it would need
its own). At `\endgroup` box 0 is restored and the new box freed, so nothing reaches the page in
any mode; `\everyhbox` (empty in LaTeX) is inserted. To remove or replace a label without a
"multiply defined" warning, `\global\expandafter\let\csname r@<key>\endcsname\@undefined` comes
first (e-TeX's `\ifcsname`, which `\@ifundefined` uses, is false for an undefined name). Tested on
both engines (`engine-wasm/test/aux-hooks-cases.ts`): pauses before a paragraph, in a group inside
an environment, at a formula's start, in a `tabular` cell, in a footnote and in verbatim, with
natbib (author-year) and with hyperref (five-argument `\newlabel`), and a value with `~`,
`$x^2$`, an accented letter in UTF-8 and a `\protect`ed command: every page and file is
byte-identical to a run that read the lines at `\begin{document}`. Not handled: babel shorthands
active when `\document` reads the `.aux` (here `"` is other), and a `.aux` line whose effect is not
global.

### 2.6 Uses (patch 0019)

A record of which control sequence names with given prefixes the run made from characters, and
when. `tf_uses()` (`Engine.setUsePrefixes`, `Engine.takeUses`) returns the address of
`tf_uses_block` (`tf_abi.h`; `abi.ts` `UsesLayout`):

```c
typedef struct tf_uses_s {
  int32_t count;          /*  0: prefixes in use, 0..4; 0 = record nothing */
  int32_t fill;           /*  4: bytes of records in the buffer; the host sets 0 after reading */
  int32_t overflow;       /*  8: records lost since the host last cleared it */
  int32_t cap;            /* 12: bytes usable, at most TF_USES_BYTES (256 KiB); tests lower it */
  int32_t buf;            /* 16: address of the buffer (static, in linear memory) */
  int32_t len[4];         /* 20: length of each prefix, 1..32 */
  uint8_t prefix[4][32];  /* 36: the prefixes; 164 bytes in all */
} tf_uses_t;
```

Each record is `clock` (two 32-bit words, low first), the name's length, and the name (bytes in
pdfTeX, UTF-8 in LuaTeX) padded to 4. `clock` is `tf.clock` when the name was made: during the step
after quiescent point `clock`, so the records made after a pause at clock c have clocks ≥ c, and
those of the step that led to it, c − 1. The host takes the records at a yield and sets `fill` to
0. A record that does not fit, and every record while `overflow` is nonzero, is not stored and is
counted in `overflow`: the records stored are then exactly those up to the first lost one, and the
host knows it lost some. With `count` 0 the hook costs a load and a branch per lookup.

**Routes.** pdfTeX: `\csname…\endcsname` and `\ifcsname…\endcsname`, where the name is in
`buffer[first..j)` before its lookup. LuaTeX: every lookup of a name held as a C string goes
through `string_lookup`, which records: `\csname`, `\begincsname`, and Lua's by-name functions
(`token.create` with a string, `token.is_defined`, `token.get_macro`, `token.get_meaning`,
`token.set_macro`, `token.set_char`, `token.set_lua`, `token.get_csname_id`; `tex.count["name"]`
and the other register and box accessors by name, `tex.set`, `tex.definefont`,
`tex.enableprimitives`, `font.id`; names `token.set_macro` scans in a body with a catcode table);
and `\ifcsname` (`test_for_cs`). Not recorded, in either engine: names typed in the source
(`\r@foo` under `\makeatletter`), or read by `get_next` from a `\scantokens` pseudo-file, or (LuaTeX)
from what `tex.print` and `tex.sprint` put in the input, or from a token Lua already holds; names
`inject` tokenises. The `\newlabel` an inject runs makes its name with `\csname`, which is
recorded. (`luatoken.c` has an `id_lookup` of a token table's `name`, but inside a comment.)

**Checkpoints.** The block and the buffer are in linear memory: a checkpoint keeps the prefixes and
the records not yet taken, and a restore brings both back (tested: checkpoint with records pending,
restore, run: the same records as an uninterrupted run). Like the control block's fields, the
prefixes after a restore are the checkpoint's. Recording reads the name and writes only the block
and its buffer: the pages, the files and `tf.clock` are the same with prefixes set or not (tested
on the corpus: `engine-wasm/test/aux-hooks-corpus.test.ts`).

## 3. Aborting

A slice normally ends at a quiescent point. Two cases need more:

- **Expansion that does not return to the main loop.** `\def\a{\a}\a` never
  reaches `big_switch`. Neither, for a long time, does a legitimate
  expansion-only computation.
- **An edit that makes the slice's work worthless** while such a computation
  runs.

So `macro_call` (and LuaTeX's equivalent) decrements `tf.poll` and, when it
expires, calls the import `int tf_poll(void)`, whose result is the number of
expansions until the next call. A Lua loop (`\directlua{while true do end}`)
expands no macro, so LuaTeX's main Lua state also gets a count hook
(`LUA_MASKCOUNT`, every 100,000 instructions; coroutines inherit it) that
calls `tf_poll()`. A throw from there unwinds through `luaV_execute` and
every C frame below it (Emscripten's `invoke_*` wrappers rethrow what is not
a longjmp), so no `pcall` catches it. The hook is installed only when the
mode is nonzero as the Lua state is made, so that mode 0 is the stock
program; it costs 2.6 to 3.2 % of a whole run. A document cannot remove it
unless shell escape is unrestricted or `--luadebug` is given: otherwise
`luatex-core.lua` strips the debug library to `debug.traceback`. The host looks at the wall clock and at
a flag in a `SharedArrayBuffer` that the core's main thread sets when a
message for this actor arrives. It returns to continue, or throws to abort:
after 5 s without a quiescent point (a diagnostic: the document seems to be in
an endless loop), or after 20 ms when an edit is waiting.

An aborted instance is in the middle of something. Its memory is garbage as
far as the core is concerned, and it is restored from a checkpoint before any
further use. Nothing else may be done with it.

## 4. Input

### 4.1 Lines

The engines read source through `input_line()` (web2c's `texmfmp.c`; LuaTeX's
`luatex.c`), which loops on `getc`. musl's `FILE` reads ahead a kilobyte,
so the host cannot tell what the engine has consumed.

Patch: for a stream opened as TeX input, `input_line()` calls the import

```c
int tf_read_line(int fd, unsigned char *buf, int cap);
  /* bytes stored; -1 at end of file; -2 the line does not fit in cap (nothing
     consumed); -3 fd is not a stream the host reads by lines */
```

which returns exactly one line, without its terminator (`\n`, `\r\n` or `\r`,
as web2c accepts them), and nothing is read ahead. Everything `input_line()`
does afterwards stays as it is: trailing spaces removed, `xord` or UTF-8
decoding, the `process_input_buffer` callback in LuaTeX. On -2 the patch
fills the buffer and lets the stock code raise its own "Unable to read an
entire line" error. On -3 `input_line()` reads with `getc` as before.

**Which streams are TeX input.** The engine opens every file with `fopen`,
and only kpathsea's format says what a file is for. So `open_input()`
(`lib/openclose.c`; LuaTeX: `luatex_open_input` in `texfileio.c`) brackets
its `fopen` with the import
`tf_open_hint(1)` … `tf_open_hint(0)` when the format is `kpse_tex_format`:
`\input`, the main file, `\openin`, the `.aux` files LaTeX reads. TFFS passes
the hint to the VFS as `OpenFlags.texInput`. The host answers `tf_read_line`
for those streams only, and returns -3 for any other.

The host records, per stream, the offset after each line it returned: the
**frontier**. Format files, fonts, images and anything Lua opens with `io.open`
go through ordinary buffered reads and are recorded as read whole.

### 4.2 The file system

The engines keep using libc. Under it, Emscripten's file system is given one
back end, **TFFS**, written in `engine-wasm`, that forwards every operation to
the core's VFS: `lookup`, `getattr`, `readdir`, `open`, `read`, `write`,
`llseek`, `close`, `unlink`, `rename`, `mkdir`. MEMFS holds nothing but the
mount points and `/dev`.

| Mount | Is |
| --- | --- |
| `/p` | The project folder and the overlay; the working directory |
| `/t/<n>` | The TeX trees, read-only, in search order |
| `/v` | The engine's cache tree (`TEXMFVAR`: luaotfload's names and font cache; fontconfig's; ConTeXt's file database, format and font caches), kept per TeX tree and engine build and shared by every project. Written only by preparation jobs; a document's runs see it read-only, their writes kept in the session's memory (§10) |
| `/tmp` | Scratch, part of the overlay |

**Files outside the project** (docs/03; core `vfs/outside.ts`). When the
session may read outside the project folder (`BuildSettings.outside` is
`'any'` or a list), the layout changes so that absolute and climbing names
resolve as they do natively. Emscripten resolves `..` by name against the
working directory before TFFS sees the path, so `../refs/all` from `/p`
would be `/refs/all`. Instead the working directory is the project folder at
its host path (`/Users/me/paper`), and TFFS is also mounted at every
top-level entry of the host's root. TFFS is given the way down (`/Users`,
`/Users/me`, `/Users/me/paper`) and takes those folders for directories
without asking the VFS: a lookup of one, and a getattr of one above the
project folder, leave nothing in the journal. Every other name in them is
looked up like any name, so what lies directly beside the way down has its
real kind (`../preamble.tex`, a letterhead's picture two folders up, named
by its full path) and is found if it was made after the engine started. The
VFS maps the project
folder's host path, and its real path, back to `/p`; every other absolute
path is a host path (`classify` mount `o`), read-only, journalled under
`out:<path>`. SyncTeX's `Input:` names under the project folder are mapped
to `/p` likewise. Host top-level names that the layout reserves (`p`, `t`,
`v`, `tmp`, `dev`, `proc`, `bin`) are the mounts, not the host's directories;
a project inside one of them falls back to its real path, and failing that
to the usual `/p` working directory (climbing names then do not resolve).
A top-level entry of the host made after the engine was started is not
mounted until an engine is started again, and a top-level entry that is a
file is not reachable. Without outside access the layout is the one in the
table.

kpathsea is unmodified and reads real `ls-R` files through TFFS. It does this
once, before the `boot` checkpoint, so no later run pays for it.

TFFS keeps none of its nodes in Emscripten's name cache: every lookup reaches
the VFS, so that every existence test the engine makes is journaled and sees
the current world. A `stat` is a `probe` (does it exist) unless the engine is
about to look at size or time: patch 0016 calls the import `tf_stat_hint(1)`
before the `stat` in `getfilesize` and `getfilemoddate` (`\pdffilesize`,
`\pdffilemoddate`), and TFFS reports that one as `full`. Patch 0061 makes
`getfilesize`'s, and in LuaTeX `lfs.attributes(file, "size")`'s,
`tf_stat_hint(2)`, reported as `size`: the size alone, not the time, which
for a project file is the session's date (docs/05 §5), so that hyperref's
look at the size of its `.out` file is not a read of the date.

Patch 0015 then says who asked for a size: `getfilesize`, and in LuaTeX
`lfs.attributes(file, "size")`, call the import `tf_size_asker(desc, len)` just
before the `stat`. The description (`tf_abi.h` has its format, and
`engines/src/tf_size_asker.h` makes it in both engines) gives the name asked
about and the file found, the innermost four macros being expanded (a hash of
each one's token list and its first two arguments), for each control sequence
named in `TF_SA_READERS` (`__file_full_name_auxii:nn`) a hash of its meaning and
of everything its macros reach (not through expl3's message functions), the
request before and the host's answer to it, main_control's count of dispatched
commands, and in LuaTeX hashes of the Lua functions one, two and three levels up
(luatex-core's `lfs.attributes`, expl3's `filesize`, `\tex_filesize:D`), the
name being the first local two levels up. The host answers with a verdict
(`packages/engine-wasm/src/size-readers.ts`); if it is not 0, TFFS reports the
`stat` of that file as `digits` (`05-vfs-and-journal.md` §5, level 1). The
engine keeps the last request and verdict in its memory, so a checkpoint keeps
them. It does not ask while `\tracingmacros` is positive (the stat is then
full), and when `show_context` or `runaway` is about to print within the
expansion that made a narrowed request, it stats that file again, in full
(`05-vfs-and-journal.md` §5, "What can see the digits"). The import is optional:
a host without `sizeAsker` answers 0, and an engine without the patch never
asks, so either side alone behaves as before. `TF_ABI` stays 1.

TFFS's streams carry the VFS handle and the `OpenFlags` they were opened
with. The position of a TeX input stream is the VFS's (its frontier); the
position of any other stream is Emscripten's and is saved in the host state.
Directory streams (`opendir`) have no VFS handle and are not saved; none is
open at a quiescent point.

## 5. Output

Everything the engine writes goes through TFFS to the VFS overlay: the log,
the `.aux` family, the SyncTeX file, the PDF. The host keeps each as an
append-only stream and notes its length at every checkpoint
(`05-vfs-and-journal.md` §3). libc's own buffers are in linear memory and are
restored with it, so a restore followed by truncating each stream to its noted
length reproduces the state exactly.

The log is written with `max_print_line` set large in `texmf.cnf`, so that TeX
does not break lines at 79 bytes and the log can be read without the
reassembly mp-tikz-wasm had to do.

## 6. State outside linear memory

All of it. Each item is saved in a checkpoint and re-established on restore.

| State | Where | In a checkpoint as |
| --- | --- | --- |
| Open streams | Emscripten's `FS.streams` | per descriptor: VFS handle, flags, position |
| Working directory | `FS.currentPath` | the path (it does not change in practice) |
| Size of linear memory | the `WebAssembly.Memory` | the byte length; restore grows the target first |
| The clock | `tf.now`, in memory | nothing further: every time function reads `tf.now` |
| Environment | copied into memory at start | nothing |
| Stack pointer | wasm global | nothing: at a yield it is at its base value |
| Function table, other globals | static | nothing |

Patch: `get_date_and_time`, `get_seconds_and_micros` and the PDF dates take
their time from `tf.now`. LuaTeX's Lua has more ways to the clock than patches
can cover (`os.time`, `os.date`, `os.clock`, `os.gettimeofday`,
`socket.gettime`, luaotfload's timestamps, Lua's string-hash seed), and all of
them end in four Emscripten imports, which the host replaces when
`TF_MODE_CLOCK` is on (`engine-wasm/src/luatex-imports.ts`):
`emscripten_date_now` and `clock_time_get(CLOCK_REALTIME)` return `tf.now`
(the wall clock stands still), every other clock returns `tf.clock`
microseconds, `_localtime_js`, `_mktime_js` and `_tzset_js` are UTC.
`emscripten_get_now` is left alone: libc's sleep functions spin on it.
The host sets it once per session, to local noon of the current day by
default, and a change of day is a change to the world like any other. Elapsed
time (`\pdfelapsedtime`, `os.clock`) is derived from `tf.clock`, one
microsecond per quiescent point, so it is deterministic; so is the seed of
`\pdfuniformdeviate`, which pdfTeX takes from the elapsed time at start-up.
The time is UTC throughout (`gmtime`, PDF dates ending in `Z`), as with
`SOURCE_DATE_EPOCH` and `FORCE_SOURCE_DATE=1`, which is why a run with
`tf.now` equal to `SOURCE_DATE_EPOCH` is byte-identical to the stock one.

The date is *set* at start-up but the journal should depend on it only once
it is *read*. So the same patch calls the import `tf_clock_read()` where a
document can observe the time: `scan_something_internal` for the parameters
`\time`, `\day`, `\month` and `\year` (and `\advance` and its siblings on
them), an assignment to one of them (so that the host never overwrites a
value the document set), `\pdfcreationdate`, and in LuaTeX `tex.year` and
its siblings read or assigned from Lua (the same two sites serve them),
`pdf.getcreationdate()`, and every wall-clock read Lua makes during a run
(`os.time`, `os.date`, `os.gettimeofday`, `socket.gettime`: reported by the
import replacements above; `os.time{...}` and `os.clock` are not reads of
the date). A checkpoint taken before the
first read stays valid tomorrow. For LaTeX, expl3's reads as the job starts
are known ones in preview mode (patch 0060, below), and so are the Lua
timings of luaotfload, lualibs and expl3.lua, which are served engine time
(`05-vfs-and-journal.md` §5).

But the four parameters are written into `eqtb` at start-up
(`fix_date_and_time`), so such a checkpoint's memory still holds the old
date. After restoring it on another day the host calls the export
`tf_set_now(seconds)` (`EngineInstance.setNow`): it sets `tf.now`, runs
`fix_date_and_time` again, and makes the PDF start time be computed again at
its next use. Without it the restored run would print yesterday's date. Since
patch 0060 it returns an int, and `setNow` a boolean: it also flushes the log
file and writes the new date into expl3's date constants, and refuses
(nonzero, `false`) when a constant no longer has the meaning it was given or
reads are held at the checkpoint; the host then restores an earlier one.

**LaTeX reads the clock in every job, at once.** expl3's `\everyjob` sets
`\c_sys_year_int`, `\c_sys_month_int`, `\c_sys_day_int`, `\c_sys_hour_int`
and `\c_sys_minute_int` from the four parameters, and `\c_sys_timestamp_str`
from the creation date, within the first dozen quiescent points (measured in
M1: points 6 to 12 of `hello`). Reported, these left only `boot` before the
first read. Patch 0060 (all three engines, preview mode;
`engines/src/tf_date_cells.h`) holds such a read back while `main_control`
fetches its next command in `\everyjob`, absorbs it when that command defines
the constant with the date's value, watches the six constants afterwards
(`get_next`; in LuaTeX also `string_lookup`), and rewrites them in
`tf_set_now`. LuaTeX exports `tf_clock_known()` besides: 1 when the Lua
function that called the C function now reading the wall clock is one of a
table of fourteen whose time cannot reach the output (the imports then serve
engine time and report nothing). The rule in full is in
`05-vfs-and-journal.md` §5.

Two places use the date without a `tf_clock_read()`, and the core must know
them: the banner line of the log (written at boot, from the date of the boot;
`setNow` does not rewrite it, but flushes it to the file, and the host rewrites
it in place: `EngineHost.redateLog`) and `/CreationDate` and `/ModDate` in the PDF's
info dictionary (written at the end of the job, after the last page, from
`tf.now` as it is then). Both are output the core regenerates; neither
changes a page.

**Restore.** The host copies a checkpoint's bytes over the start of linear
memory. If the instance has grown past the checkpoint's size, the bytes above
it are zeroed: dlmalloc's top chunk is then exactly as it was, and nothing
reads stale data from a later run.

A descriptor number is not an identity. LaTeX reads `doc.toc`, closes it and
opens it for writing, and the second stream can get the first one's number.
Streams are matched by VFS handle.

## 7. The PDF back end in preview mode

With `TF_MODE_PREVIEW` the engine typesets exactly as otherwise and writes its
PDF differently, so that a page can be drawn the moment it is shipped. A page
pdfTeX ships as DVI is handed to the host instead (§7.10).

**7.1 No compression, no object streams.** `\pdfcompresslevel` and
`\pdfobjcompresslevel` (LuaTeX: `\pdfvariable compresslevel`,
`objcompresslevel`) are read as 0 at the points where the back end consults
them, whatever the document set. Their values as TeX registers are untouched.

**7.2 The object hook.** Where the back end starts an object (pdfTeX:
`pdf_begin_obj`, `pdf_begin_dict`, `pdf_new_dict` and the image and form
writers, wherever `obj_offset` is set; LuaTeX: `pdf_begin_obj` in `pdfgen.c`):

```c
void tf_pdf_object(int num, int kind, double offset);   /* import */
```

The host now knows that bytes from `offset` in the PDF stream belong to object
`num`, until the next call. It never parses the PDF to find objects. `kind` is
`TF_OBJ_PLAIN` (0, `pdf_begin_obj`) or `TF_OBJ_DICT` (1, `pdf_begin_dict`).
The offset is a `double` because a 64-bit integer cannot cross the wasm
boundary as a JavaScript number; it is exact below 2^53.

In pdfTeX every writer, `pdf_new_dict` and the image and form writers
included, starts its objects through those two procedures, so 0008 hooks
just them, after `obj_offset` is set, and only outside object streams (which
preview mode never uses). Nothing but objects is written between the first
object and the last one: the header comes before, the cross-reference table
and trailer after.

In LuaTeX (M9) one procedure sets every object's offset: `pdf_prepare_obj`,
called by `pdf_begin_obj` (`pdfgen.c`); `pdf_begin_dict` only prints `<<`.
0008 hooks it, for objects written to the PDF stream (not into an object
stream), so LuaTeX reports every object as `TF_OBJ_PLAIN`. The store treats
`kind` as information only.

**7.3 The page hook.** At the end of a page's shipout:

```c
void tf_page(int index, int page_obj, int parent_obj, const tf_page_info *info);   /* import */
```

`info` has the media box, `\count0`–`\count9`, and the highest object number
allocated. `parent_obj` is the page-tree node the page names as its
`/Parent`, which the engine will not write until the end of the job; the
renderer defines it itself (`08-preview.md` §2).

```c
typedef struct tf_page_info_s {
    int32_t box[4];        /*  0: media box, sp before \mag: 0 0 w h */
    int32_t counts[10];    /* 16: \count0 to \count9 */
    int32_t max_object;    /* 56: the highest object number allocated */
    int32_t inherited;     /* 60: address of \pdfpagesattr as text, or 0 */
    int32_t inherited_len; /* 64 */
    int32_t mag;           /* 68: \mag */
} tf_page_info;            /* 72 bytes, valid during the call only */
```

The host converts the box to PDF points with `\mag` (`PageInfo.box`) and the
text of `\pdfpagesattr` to `PageInfo.inherited`.

In LuaTeX (M9) the box is `0 0 page_size.h page_size.v`, `mag` is always
1000 (its PDF back end does not apply `\mag`), and `inherited` is
`\pdfvariable pagesattr` and the string set by `pdf.setpagesattributes`,
joined by a space, as LuaTeX writes them into the page-tree node. The hook
(0009) is called after `synctexteehs()` and `global_shipping_mode =
NOT_SHIPPING`, for pages only (not for forms, which LuaTeX ships through
`ship_out` too), from `tf_page_hook` in `pdfgen.c`, which flushes first. The hook is called at the
very end of `ship_out`, after SyncTeX has closed the page's sheet, and after
the engine has flushed its PDF buffer and every C stream (`fflush(NULL)`): the
page's bytes, and its SyncTeX records, are in the overlay when it runs.

**7.4 Fonts, eagerly and whole.** Both engines write font objects at the end
of the job, because a subset is not known until then. In preview mode:

- every font is embedded whole (as a map line with `<<` does in pdfTeX; as
  `embedding = "full"` does in LuaTeX), and its width array covers every
  character the font has, not those used so far;
- the font's objects (dictionary, descriptor, encoding, widths, font file,
  and for LuaTeX's wide fonts the Type 0 and CID font dictionaries) are written
  at the end of the first shipout that uses the font, by the engine's own
  writer (`writefont.c` and its helpers), and marked as written.

The widths must be the engine's own, because the text operators it emits
position glyphs relative to them.

*Fallback, if the writers resist being called early:* the engine reports each
font at first use (file, face index, encoding vector, widths, slant, extend,
expansion) through an import, and the core writes the font objects itself.
More host code, no dependence on the writers' internals. Decide in M5 after an
afternoon with `writefont.c`.

*Known obstacle (found in M7a):* stock pdfTeX cannot embed a Type 1 font with a
built-in encoding whole while `\pdfgentounicode=1`, which LaTeX sets by
default. It stops with `builtin glyph names is empty`, because the glyph
names are only read when the font is subset. That covers every Computer
Modern, AMS and RSFS font. Preview mode must read the names in the whole-font
case too (the ToUnicode maps are wanted: selection, search and click-to-source
in the preview use them), or take the fallback above.

Bitmap fonts (Type 3, from PK files) are written the same way; they are rare.

*Done in M5 with the engine's writers (0010); the fallback was not needed.*
At the end of the page's resource dictionary every font of the page's font
list that has not been written is written: all its characters are marked
used, `\pdfgentounicode` is fixed at its current value, and
`tf_write_font_whole` (`writefont.c`) runs the stock writer for that one
font. A Type 1 font is embedded whole (`unset_subsetted`); a TrueType font
stays a subset, of every character. A font descriptor (shared by the fonts of
one file at one slant and extend) and an encoding (written with all 256 codes)
are written with their first font; the end-of-job writers skip what is
written. For the built-in encoding, `t1_include` reads the clear-text
`/Encoding` while it copies it (`writet1.c`), so ToUnicode maps are made for
CM, AMS and every other built-in-encoded font. Fonts that share an object
with another size of the same font (`pdf_font_num` < 0) are written once.

*LuaTeX (M9), with its own writers too.* `tf_preview_fonts` runs at the end
of `pdf_end_page` (after the page's resources) for every font object of the
page not yet written, and calls `tf_write_font_whole` (`writefont.c`): every
character the font has is marked used (`quick_char_exists`),
`\pdfvariable gentounicode`, `omitcidset` and `omitcharset` are read then
(the stock writer reads them only at `pdf_finish_file`), and `do_pdf_font`
runs for that font. OpenType fonts from luaotfload are wide (two-byte) fonts:
Type 0 with a CID font dictionary, `Identity-H`, a `/W` array and a
ToUnicode CMap covering every glyph, and the font program whole (0010 skips
`set_subsetted`): CFF copied as the `CFF ` table is, TrueType with its tables
and no glyph rebuilding. A whole font has no `/CIDSet`, so preview mode
writes one object fewer per CID font than the ordinary back end. Type 1 fonts
(TFM and a map line) are written as in pdfTeX: the font file whole, its
descriptor, the encoding with all 256 codes, the dictionary; and, as in
pdfTeX, `t1_include` reads a built-in encoding's names while it copies the
font. In LuaTeX a ToUnicode map for a Type 1 font needs both
`\pdfvariable gentounicode=1` and glyph-name mappings
(`\pdfextension glyphtounicode`, which `glyphtounicode.tex` supplies);
LuaLaTeX loads neither by default, and without them neither back end writes
one. Tested: Type 0 CFF and TrueType, Type 1 with built-in and `.enc`
encodings, virtual fonts over Type 1. Not tested: LuaTeX's wide Type 1
fonts. Type 3 fonts from PK files (made by a native TeX Live, docs/10 §1a)
are typeset by pdfTeX, LuaTeX, XeTeX and dvips, and exported by pdfTeX as
Type 3 (`metafont-fonts.test.ts`).

*A consequence:* the font writers allocate object numbers (descriptor,
widths, font file, ToUnicode, encoding) when they run, so from the first
shipout on preview mode numbers objects differently from the ordinary back
end. TeX can see object numbers (`\pdflastobj`, `\pdflastxform`,
`\pdflastximage`, `\pdflastannot`, `\pdflastlink`); content streams do not
contain them (fonts are `/F<n>`, forms `/Fm<n>`, images `/Im<n>` by count), and
none of the test documents' pages, `.aux`, `.toc` or `.out` changes. What does
change: the `id=` of images in the log, and SyncTeX's form references (`f`
records), which name forms by object number. A document that typesets
`\the\pdflastobj`, or writes it to a file it reads back, would differ. The
fallback (the core writes fonts, under numbers above the engine's) would not
have this property, at the cost described above.

*LuaTeX, what writing whole fonts cost, and less of it (0021 to 0024).* A
keystroke on a document's first page restores a checkpoint taken before the
first shipout, so every font is written again with that page, and LuaTeX's
first shipout also reads the default map file. Four preview-only patches take
out what was pure overhead, without changing a byte of output:
- *0021, character slots:* luaotfload numbers a font's unencoded glyphs from
  U+F0000, so a font's last character is about a million and five loops over
  `font_bc`..`font_ec` (marking characters used, the CID subset, the CID
  ToUnicode map, the two `pdf_finish_file` loops) visited a million codes per
  font through `get_sa_item`. `tf_char_slot` skips the blocks of the sparse
  character table that were never allocated, where every code reads as absent
  (the table's default is zero), so the same codes are visited in the same
  order.
- *0022, the map file parsed ahead:* TeX Live's `pdftex.map` (5.5 MB) was
  parsed at every first shipout (40 ms). `tf_map_prepare` parses it at the end
  of boot into trees of its own, silently; at the first use the engine still
  finds, reads, records and logs the file as before, and takes the boot's
  trees instead of parsing only when the bytes are identical (`memcmp`), the
  trees it has just made are empty, the mode is the default's and the parse at
  boot printed no warning. The file's bytes are kept until then (5.5 MB).
- *0023, font programs copied a run at a time:* a whole CFF table (EB
  Garamond's is 700 KB) and a TrueType font file were copied a byte at a time;
  `tf_strbuf_copy` grows the buffer exactly where `strbuf_putchar` would and
  copies runs.
- *0024, closing Lua without freeing:* `tf_finish` closes the Lua state with
  frees not passed to the C heap (finalizers still run); a finished instance
  is only ever restored, which writes its whole memory.
Measured in `15-verified-findings.md` §7.4.

*pdfTeX, the same map file (0022 and 0024).* pdfTeX's map reader
(`mapfile.c`) is the ancestor of LuaTeX's, and it read TeX Live's
`pdftex.map` again in every run that went back to before its first use:
about 55 ms of wasm, 46,000 lines read a character at a time through stdio.
The format's `\pdfmapline{+}` at the end of `\begin{document}`
(`core/src/host/format.ts`) already moved that first use out of most page-1
keystrokes, but not out of a keystroke in the preamble (a run from the boot
checkpoint), nor out of one whose checkpoint comes before the end of
`\begin{document}` (the first lines of a short document), nor out of plain
TeX's first page. Two preview-only patches, ported from LuaTeX's, without
changing a byte of output:
- *0022, the map file parsed ahead:* with `\pdfoutput` positive at the end of
  boot, `tf_map_prepare` finds the default map as `open_input` would, reads
  it whole and parses it with the stock `fm_scan_line` through `fmemopen`,
  into trees of its own (`tfm_tree`, `ps_tree`, `encname_tree`), printing
  nothing. Anything that would print (a duplicate, whatever
  `\pdfsuppresswarningdupmap` says, or an invalid entry), a subfont entry
  (its `.sfd` file would be opened and logged) or a line long enough to
  overflow the line buffer (a fatal error) makes it throw the parse away.
  At the first use the engine still sets the name, opens the file and logs
  it as before; `tf_map_take` reads the file to its end a chunk at a time
  and takes the boot's trees only when every byte matches (`memcmp`), the
  three trees `fm_read_info` has just made are empty, and the item is a map
  file in the default mode; otherwise it rewinds the file and the stock loop
  runs. In DVI mode nothing is parsed ahead.
- *0024, the map's trees not freed:* `fm_free`, at the very end of the job,
  leaves the trees (46,000 entries, 3 ms to free, and since 0022 spread over
  pages every checkpoint holds); a finished instance is only ever restored.
Measured in `15-verified-findings.md` §7.5. pdfTeX's font programs are not
copied a run at a time (no 0023): a Type 1 font is decrypted and encrypted
again a byte at a time and a TrueType one rebuilt, about 1 to 3 ms on a
first page with several fonts.

**7.5 Images and forms** are written by the stock back end at the end of the
shipout that first uses them. Nothing to change. In LuaTeX a box resource
(`\saveboxresource`) is written at the end of the next page shipped, or at
once with `\immediate`, between pages: either way before or with the first
page that uses it.

**7.6 Destinations and links.** Link annotations are objects of their page.
Named destinations are resolved by a name tree that is written at the end of
the job, so the engine reports each as it is placed:

```c
void tf_dest(const char *name, int len, int page_index, int32_t x, int32_t y);   /* import */
```

Called (0011) as the engine writes the destinations of a page (LuaTeX:
`write_out_pdf_mark_destinations`, `pdfdest.c`; structure destinations are
not reported), for named destinations only (`\pdfdest name`, which is what hyperref uses; a numbered
destination is an object of its page and is found through the object store).
`x` and `y` are in scaled points from the page's bottom-left corner, before
`\mag`: the `/XYZ` left and top; for `/FitH` and `/FitBH` x is 0; for `/FitV`
and `/FitBV` y is the page height; for `/Fit`, `/FitB` and `/FitR` (0, page
height). The name is bytes, given to JavaScript one character per byte.
pdfTeX and LuaTeX give the string as they print it into the PDF
(`pdf_print_str`: as it is when it has its own `(`…`)` or is a hex string
`<`…`>`, otherwise as a literal string's body), so in PDF's string syntax:
hyperref escapes names with `\pdfescapestring` (`cite.key\(1\)`,
`M\303\274ller`). The host reports the string's value (engine-wasm
`printedStringValue`), which is what a link's `/D`, printed from the same
bytes, reads as. xdvipdfmx (§7.9) gives the value itself.

**7.7 SyncTeX** is on, uncompressed, written as usual to its file. The host
splits it by page. The core must start the engine with `-synctex=-1`; while
the job runs SyncTeX writes `<job>.synctex(busy)`, and renames it to
`<job>.synctex` at the end, so the splitter reads the busy name
(`08-preview.md` §6). 0009's flush makes each page's sheet complete at the
page hook.

LuaTeX also writes a sheet for every form it ships, `{k+1 … }k` where k is
the number of pages shipped so far: between pages (`}0` before the first
page), or nested inside page k's own sheet (`{k … {k+1 … }k … }k`) for a form
written at the end of page k. pdfTeX writes none. `SyncSplitter` skips both
(M9).

**7.8 Objects written after the page that uses them.** A macro package can
reserve an object number (`\pdfobj reserveobjnum`), refer to it on every page,
and write it only at the end of the document: pgf does this with its
ExtGState, Pattern and ColorSpace dictionaries (`pgfsys-pdftex.def`,
`\pdfobj useobjnum` in `\pgfutil@everybye`), so a page with transparency or
a pattern refers to an object that does not exist when it ships. The engine
cannot write what the document has not said yet. The object store keeps such
a page provisional (`08-preview.md` §1). LuaTeX's pgf driver does the same
(`\pdfextension obj reserveobjnum`), as can Lua (`pdf.reserveobj()` written
later); M9 found nothing else LuaTeX defers past the page that refers to it.

**7.9 XeTeX: xdvipdfmx in the module.** XeTeX writes no PDF: TeXforge runs
it with `-no-pdf`, and in preview mode it hands each page's XDV to the
xdvipdfmx linked into the same module (`engines/src/tf_xdv.h`), which writes
the preview's PDF and calls the hooks of §7.2, §7.3 and §7.6 as pdfTeX does.
The library, `libtfxdv.a`, is xdvipdfmx 20250205 (TeX Live 2025, from
mp-tikz-wasm's `xetex` branch) with `engines/patches/xdvipdfmx` (table at the
end of §12):

```c
int tf_xdv_prepare(void);                              /* preview: at the end of boot, before any checkpoint (0012) */
int tf_xdv_open(const char *pdf_name);                 /* before the first page */
int tf_xdv_pre(const unsigned char *pre, int len);     /* the XDV preamble: pre .. end of comment */
int tf_xdv_page(const unsigned char *page, int len);   /* one page, bop .. eop, with the font definitions it contains */
int tf_xdv_close(void);                                /* end of the document */
int tf_xdv_convert(const char *xdv, const char *pdf);  /* not preview: a whole XDV file, as the stock program */
```

*Settings.* Those of `xdvipdfmx -q -E` with `dvipdfmx.cfg` and the map files
found through kpathsea (paper size, PDF version, map files), except what
preview mode needs: no compression and no object streams (§7.1), no
encryption, and named destinations kept as the document wrote them. Stock
xdvipdfmx ends the document by removing the destinations no link names and
by pointing each link at an object holding its destination, written at the
end (`check_gotos` in `pdfdoc.c`); preview mode turns that check off, so a
link names its destination and the name is reported by `tf_dest`.

*Pages.* `tf_xdv_page` runs the body of xdvipdfmx's page loop on the bytes
it is given (0001: `dvi.c` reads the page from a memory stream in its linear
mode, without looking for the postamble; fonts are registered from the
page's `fnt_def` and `define_native_font`). xdvipdfmx writes an object when
the last reference to it is released, which for a page's objects is the end
of the document; preview mode writes them at the end of their page
(`tf_pdf_write_now`, 0008) and marks them written, so the release writes
nothing. 0008's hook is in `pdf_flush_obj`, where every indirect object is
written: dictionaries and streams are `TF_OBJ_DICT`, the rest
`TF_OBJ_PLAIN`. The page tree is flat (0009): each page dictionary names the
root `Pages` node as `/Parent` (numbered at the first page, written at the
end, its `/Kids` every page) and is written at the end of its page; the
page dictionary stays in memory, so a later link to the page finds the same
object. `info.box` is the page's media box in scaled points (`\mag` 1000:
xdvipdfmx applies the DVI magnification itself), `info.counts` the bop's
`\count0`–`\count9`, `inherited` the root node's entries (`/MediaBox`, and
what `pdf:put @pages` added). A global `pdf:bop` or `pdf:eop` content stream
is written at its first use; stock xdvipdfmx also puts one set later on the
pages before it, preview mode does not.

*Fonts* (0010), at the end of each page, for every font used so far and not
yet written, written whole: an OpenType CFF or CID-keyed font as Type 0 with
every glyph and a ToUnicode map over all of them; a TrueType font with
`Identity` ordering with every glyph (`maxp`'s count); a Type 1 font (TFM and
a map line) with every character the TFM has (`tfm.c` keeps which exist), its
encoding with all 256 codes. A TrueType CID font with another ordering stays
a subset of what was used by then (none of the test documents has one). A
CJK font is large whole, as with pdfTeX.

*Images, forms, resources* (`pdf:image`, `pdf:bxobj`, the colour and
transparency resources of `pdfresource.c`) are written by the stock code, at
the end of the page that defines them; 0010 writes the resource cache's
objects then. An object made by `pdf:obj @name` and written only at the end
of the document (pgf's, `pgfsys-xetex.def`) is §7.8's case.

*Destinations* (0011): `pdf_doc_add_names` for the `Dests` category calls
`tf_dest` with the page found by its page object and the coordinates of
§7.6, converted from big points to scaled points. A destination given as an
indirect array is not reported.

*Errors.* A fatal error of xdvipdfmx (`ERROR`, which exits in the stock
program) jumps back to the entry point, which returns -1; every later call
returns -1 until the host restores a memory image taken before the error.
The message is on stderr.

*State.* All in linear memory. The PDF is a stdio stream, flushed at the
end of every page (`fflush(NULL)`), so nothing is held in a buffer at the
quiescent point; the host restores its length and the stream's position as
for pdfTeX. XeTeX and xdvipdfmx share kpathsea: each entry point sets the
program name to `dvipdfmx` (as the stock program pretends) and swaps
kpathsea's table of search paths for xdvipdfmx's own, and gives XeTeX's back
on return, so neither program's paths are recomputed or mixed.

*Work done once* (xdvipdfmx 0012 to 0015, XeTeX 0021). A keystroke on a
document's first page restores a memory image taken before its first
shipout, so whatever `tf_xdv_open` and the first page do is done again on
every such keystroke. At the end of boot in preview mode, before the first
checkpoint, XeTeX calls `tf_xdv_prepare`, which parses `pdftex.map` (TeX
Live's is 5.5 MB, 46,000 lines) and the three Adobe glyph lists, each with
the stock function, into tables of their own, and keeps each file's bytes.
A parse that would have printed anything (a warning about a map line, a
missing file) or touched another file (a subfont definition) is thrown away.
At the first page, `read_config_file` loads `pdftex.map` and `agl_init_map`
loads the lists as before, except that where the load would start from the
empty table the parse began from, with the same name, mode and
verbosity, and the file just opened has every byte of the one parsed, the
parse is taken in place of the load: the table is then the one the load
would have built, entry for entry. Like LuaTeX's 0022 (§7.4) this is the
whole safety argument: a project's own `pdftex.map` or glyph list, a changed
`dvipdfmx.cfg` that loads another map first or in another mode, or a file
changed after boot makes the load run as before. Two further costs went:
the end of the document no longer frees the 46,000 map records one by one
(0014; nothing reads them after `pdf_close_document`, and the library refuses
every call after `tf_xdv_close` until a memory image from before is
restored), and two linear searches in the TrueType writer, which writing a
font whole (0010) made quadratic in its glyphs, are table lookups (0015).
Measured on a keystroke on page 1 (`15-verified-findings.md` §7.6): 70 ms became
19 ms for an article in Latin Modern, 99 ms became 27 ms with five system
fonts; the output is byte for byte the same.

*The saved PDF* comes from a run in ordinary mode, as for pdfTeX (the
export run): XeTeX writes the XDV file and the host calls
`tf_xdv_convert(xdv, pdf)` in the same module, which is `xdvipdfmx -q -E -o
pdf xdv`, byte for byte; once per memory image. With `TF_MODE_CLOCK` the
PDF's dates and ID come from `tf.now` (0005), otherwise from
`SOURCE_DATE_EPOCH` and `FORCE_SOURCE_DATE` as in the stock program.

*Building.* `engines/scripts/build-xdvipdfmx.sh` patches 16 sources, compiles
xdvipdfmx's 72 (less `nosystem.c`: the module's `system()` is
`tf_system.c`'s) with the flags of mp-tikz-wasm's `build/xetex/objects.mk`,
and archives them into `engines/build/xdvipdfmx/libtfxdv.a`. Thirteen names
that XeTeX's objects define too (`main`, `work_buffer`, `get_unsigned_byte`
…) are renamed by a forced include, `engines/src/tf_xdv_names.h`. The XeTeX
module links it, with mp-tikz-wasm's `libpaper.a` (`build-xetex.sh`, §11).
The script also links
`tfxdvtest.{mjs,wasm}`, the library without XeTeX, which
`core/test/preview-fidelity/xdvipdfmx-fidelity.test.ts` feeds XDV files one
page at a time.

**7.10 DVI pages (pdfTeX, patch 0020).** When pdfTeX ships a page as DVI
(`-output-format=dvi`, or `\pdfoutput` ≤ 0 at the first shipout, when pdfTeX
fixes the mode), none of §7.1 to §7.6 applies: there is no PDF. In preview
mode the engine instead hands the host each page's DVI, so that the host can
run dvips and Ghostscript on it at once (`latex` → DVI → `dvips` → PDF, for
PSTricks and other PostScript specials):

```c
void tf_dvi_page(int index, const unsigned char *pre, int pre_len,
                 const unsigned char *page, int page_len);   /* import */
```

`index` is the page's 0-based number, as `tf_page`'s. `page` is the page as it
stands in the DVI file, `bop` to `eop`, with the `fnt_def`s TeX writes inside
it: a font is defined in the first page that uses it, before its first use,
and in no later page. With the first page `pre` is the DVI preamble (`pre` to
the end of the comment); for every other page `pre_len` is 0. The preamble and
the pages, in order, are the DVI file up to its postamble, byte for byte; the
postamble is not handed over. The bytes are valid during the call only; the
host copies them (`EngineEvents.dviPage(index, page, preamble)`, `preamble`
null after the first page). A consumer such as mp-tikz-wasm's `DviPages` takes
the preamble and then each page as they come.

The copy is XeTeX's (patch 0009, "XeTeX"), on the same code from `tex.web`.
`dvi_ship_out` collects the bytes it writes for the page (and, before the
first page, the preamble), taking them from the half of `dvi_buf` that
`dvi_swap` is about to write and, after the `eop`, from those not yet
written. Nothing is flushed early: `dvi_gone` decides which movements TeX can
optimise, so an early flush would change the DVI. The DVI file is written as
in the stock program in every mode, but it lags behind the pages by up to
half of `dvi_buf`, which is why the bytes are handed over rather than read
from the file. The call is at the very end of `dvi_ship_out`, after SyncTeX's
end of sheet and a `fflush(NULL)`, so the page's sheet is complete in the file
system when it is made (§7.7), and before the quiescent point at which 0001
raises `TF_EV_PAGE`. Several pages can be handed over between two quiescent
points: with no output routine, `build_page` ships pages itself. A huge page,
which `dvi_ship_out` abandons before writing anything, preamble included, is
not handed over. The collection buffer is on the heap and idle outside
`dvi_ship_out`, so a checkpoint holds no page half made; after a restore to a
point before the first page, the preamble comes again with page 0.

A host knows the build has it by the module's import of `tf_dvi_page`
(`Engine.hasDviPages`); `Engine.create` refuses `events.dviPage` for a module
without it. LuaTeX's and XeTeX's modules never import it.
`engine-wasm/test/dvi-pages.test.ts` checks the DVI file against the stock
program in every mode, the pages against the final file cut at its `bop`s,
the font definitions, the SyncTeX split at each page, and a checkpoint
restored mid-document.

**What preview mode must not change:** any dimension, any line or page break,
any character on any page. `12-testing.md` §3 checks pages from preview mode
against pages from the ordinary back end.

## 8. Diagnostics, missing files, shell escape

**Errors.** `error()` calls

```c
void tf_diag(int kind, const char *msg, int len, int fd, int line, int line_to,
             const char *help, int hlen);   /* import */
```

with the message as TeX would print it, the innermost real file and its line,
and the help text (the `help_line`s, or `\errhelp` for `\errmessage`).
LuaTeX's Lua errors (`\directlua`, callbacks) do not pass `print_err`:
`luatex_error` calls `normal_warning("lua", …)`, which prints Lua's message
and traceback and calls `error()`; the capture starts there too, so they are
errors whose message is Lua's message and traceback. LuaTeX's `normal_error`
("! error: (t): p", which exits without `error()`) is reported as `FATAL`
before it exits.
Overfull and underfull boxes are reported from `hpack` and `vpack` with their
line range (`line` to `line_to`; 0 for a box built in the output routine).
`kind` is `TF_DIAG_ERROR`, `FATAL` (from `fatal_error`, `overflow`,
`confusion`, `pdf_error`), or `OVERFULL_HBOX`, `UNDERFULL_HBOX`,
`OVERFULL_VBOX`, `UNDERFULL_VBOX`. The text is captured from `print_char` as
TeX prints it, so it is exactly what the log says; nothing printed changes.
LaTeX's own warnings are text in the log and are parsed there by the core.

Interaction is `\scrollmode` forced: errors are recovered from as TeX recovers
at a terminal when the user keeps pressing return, and a missing file is
fatal.

**Missing files.** Where an input file is not found, before the engine
reports it:

```c
int tf_missing(const char *name, int len, int format);   /* import: 0 = give up, 1 = abort and retry */
```

The core uses this to install a package on demand
(`10-tex-distribution.md` §4). A return of 1 throws; the core installs, and
runs again from the `boot` checkpoint or from scratch.

**Shell escape.** `runsystem()` and `runpopen()` (LuaTeX: also `os.execute`,
`io.popen`, `os.spawn`, `os.exec`) call the import

```c
int tf_system(const char *cmd, int len, int how);   /* import; how: TF_SYS_SYSTEM 0, POPEN_READ 1,
                                                       POPEN_WRITE 2, SPAWN 3, EXEC 4 */
```

The core applies the project's policy and runs the command or refuses
(`10-tex-distribution.md` §6). The engines contain no way to start a process,
as in mp-tikz-wasm. In both engines `system()` and `popen()` are replaced at
link time (`engines/src/tf_system.c`, in place of mp-tikz-wasm's `nosystem.c`,
which refused without asking); in LuaTeX `os.spawn`/`os.exec` are patched
(0013, `tf_system_argv` in `tf_glue_luatex.c`). The engine's own shell-escape
checks run first (texmf.cnf `shell_escape`, and in restricted mode
`shell_escape_commands`, pdfTeX's `runsystem()` passing the quoted safe
command), so with shell escape off nothing reaches the host. The
host passes `SYSTEM` and `SPAWN` to `events.system` and returns its answer
(the exit status, -1 refused: the document sees `EPERM`); `POPEN_*` and
`EXEC` are refused without asking, since there is no pipe to give back and no
process to replace (`io.popen`, `\input|"cmd"`, `os.exec` fail with `EPERM`).
The network: luasocket is linked and opens with `--socket` or unrestricted
shell escape, so the host refuses every socket syscall, `getaddrinfo` and
`getnameinfo` in every mode (`luatex-imports.ts`).

## 9. pdfTeX

**The source is generated.** web2c turns `pdftex.web` and its change files
into `pdftex0.c` and `pdftexini.c`; mp-tikz-wasm compiles those. The patches
are therefore applied to generated C, by a script that matches each anchor
exactly once or fails (`spikes/checkpoint-resume/pdftex/patch-pdftex0.py` is
the pattern). The generated C is deterministic for a pinned source. A change
file (`texforge.ch`) fed to the native web2c pass would be cleaner and is the
better form once the patch set is stable.

`<emscripten.h>` must stay out of the generated files: it brings in
`stdbool.h`, and pdfTeX has a variable called `bool`. Glue lives in
`engines/src/tf_glue.c`.

**PDF inclusion.** mp-tikz-wasm links `pdftoepdf-stub.c`, so `\includegraphics`
of a PDF failed under its pdfTeX. TeXforge leaves the stub out and builds
pdfTeX's own `pdftoepdf.cc` with TeX Live's xpdf 4.04 (C++, `PDF_PARSER_ONLY`:
a parser only, it runs no program and reaches no network; the build adds one
import, `__syscall_getuid32`, for xpdf's home directory lookup). An included
PDF is open from `\pdfximage` until the shipout that copies it (or the end of
the job): a checkpoint in between holds the open `FILE` and xpdf's state in
linear memory and the stream in the host state (§6), and restores as any
other open file does. In preview mode, patch 0014 writes the font
descriptors of the included file's replaced fonts (Type 1 fonts with a map
entry, which pdfTeX writes at the end of the job) at once, whole, with the
page. Errors from the C side of the back end (`pdftex_fail`: an encrypted or
unreadable file, a page that does not exist) print pdfTeX's own words and end
the job with exit status 1, as natively; the core makes the diagnostic from
the terminal (`packages/core/src/host/terminal.ts`). LuaTeX reads included PDFs
with pplib, already in mp-tikz-wasm's build. handover/engine-pdf-inclusion.md
has the rest.

**DVI.** In DVI mode (`-output-format=dvi`, `\pdfoutput` ≤ 0) pdfTeX ships
pages through `dvi_ship_out`, which none of the PDF patches touch; in preview
mode 0020 hands each page's DVI to the host (§7.10). With `tf.mode == 0`, and
with every hook on, the DVI file, log and `.aux` are those of mp-tikz-wasm's
`tex.wasm`.

**Nesting.** pdfTeX has no nested main loop: the output routine runs through
the input stack. `tf.depth` is always 0.

## 10. LuaTeX

**The guard.** A yield is allowed only when `local_level == 0` and
`lua_getstack(Luas, 0, &ar) == 0`: no nested `local_control` (`tex.runtoks`,
`\directlua` that scans) and no Lua function on the main state. In LuaTeX
1.21 `local_control` has its own copy of the main loop, so its iterations are
not quiescent points at all and the guard never fires (M9 measured it: at
countdown 1 every quiescent point of a document running `tex.runtoks` in
every section yields). It stays, as a defence.

**Lua's state** is in the heap and comes with the memory image: tables,
closures, coroutines, luaotfload's font data. Nothing extra.

**Memory.** 128 MiB with Latin Modern; 380 to 650 MiB with a large OpenType
family, growing during the run. Restore grows the target first.

**Garbage collection** (measured in M9, `handover/engine-luatex.md`). Lua
5.3's collector is incremental: a cycle marks for many pages and sweeps for
many pages (Latin Modern, 338 pages: marking pages 1 to 124, sweeping 125 to
145, paused after), each step adding a little to the page's delta (sweep pages
3 to 8 MiB against 1.7 to 2.3 otherwise); it never makes a single large
delta. The large deltas seen in the spike (83 MiB) are font loads: each new
font instance luaotfload builds adds 19 to 30 MiB of tables. The export
`tf_lua_gc(op)` (`engines/src/tf_lua_gc.c`; `EngineInstance.luaGc`) reads the
collector's phase and runs a full collection at a quiescent point. Of the
two mitigations proposed here, a full collection before the `preamble`
checkpoint (5 to 40 ms) cut the EB Garamond document's total delta by 8 % and
its 90th percentile from 6.3 to 4.6 MiB but did not help Latin Modern (+5 to
+11 %); not checkpointing during a sweep is harmful (the sweep lasts 20 pages,
so one checkpoint waited 124,000 points and took 31 MiB) and is not
recommended. Neither changes an output byte.

**The cache tree is written only by preparation jobs.** `/v` is shared by
every project and session of a TeX tree and engine build, so only TeXforge's
own preparation writes it on disk: fixed code on fixed inputs (luaotfload's
names database and its `luaseed` and `luaface` jobs, fontconfig's filling,
ConTeXt's file database, format and seeding run; `host/prepare.ts` and the
in-thread fallbacks, through `luaVarPrepDisk`, `contextVarPrepDisk` and
`runXeSeed`'s disk). The formats of the other engines are a tree of their
own (`format.ts`), mounted read-only. Every route that runs a document (pdfTeX, XeTeX,
LuaLaTeX, plain LuaTeX, ConTeXt whole and live runs, exports, TikZ figure
jobs) sees `/v` through one view per session (`vfs/disk.ts` `OverlayDisk`,
made by `luaVarDisk`, `xeVarDisk` and `contextVarDisk`): the directory read,
never written, and what the session's runs write kept in memory, seen by no
other session and never persisted. pdfTeX and the graphics jobs have no `/v`
at all (a write there is `EROFS`). luaotfload works unchanged: it finds the
view writable and saves a new face's cache there, for the session; the face
is also made in the tree by a `luaface` job, in a worker (in the background
when the session is alone: `conductor/face-work.ts`), so the next session
finds it on disk. A face whose font is not in the trees (a project's font,
an instance of a variable font) is made in each session's view. The
oracle's reference runs read the session's view (`replay.ts` `sessionView`),
as a clean run reads the tree once the faces are made there. ConTeXt's
manifest records the sha256 of `cont-en.fmt` and `cont-en.lui`, checked before
the tree is used (`contextVarReady`), and the session compares its module
`tf-lmtx.lua` with the engine folder's before each use
(`installContextModule`); luaotfload's configuration is compared and
rewritten at each open (`prepareLuaVar`). Trees written before the rule are not used:
`LUATEX_VAR_VERSION`, `XETEX_VAR_VERSION` and `CONTEXT_VAR_VERSION` are 2,
which keys a fresh directory made by the preparation alone (the old ones are
left on disk; a first open pays one seeding).

**luaotfload's cache** under `/v` is written during the first run with a new
font, and a run that writes it is 1.4 to 2.8 times slower. Files written there
are outside the overlay's generations: they are a cache keyed by font file,
valid in any world. Two things it needs:
a `luaotfload.conf` with `scan-local = false` (mp-tikz-wasm's
tree sets it to true, and luaotfload then refuses to save its names database,
"table contains local entries"), and `PATH` must be set (lualibs does
`find(os.getenv("PATH"), ";")`, fails on nil, and luaotfload is not loaded:
every font is nullfont). `Engine` gives LuaTeX `PATH=/bin` unless the host
sets it, and none of Emscripten's other default variables. Its lookup cache
is rewritten by every run, with the same bytes for the same document.
luaotfload decides whether a font's cache is current from the font file's
time: that `stat` is `full` (0016), so the journal sees it. M9 checked that
the cache is valid in any world: a run with an empty `/v` and one with the
cache give byte-identical `.pdf`, `.aux` and `.toc`; only the log differs
(luaotfload's "Font names database not found, generating new one" against
"loaded from …", and the "fonts using N bytes" statistic).

*Where the configuration is found* (corrected when the session was connected;
this section said `/v`, through kpse). luaotfload takes the first of
`./luaotfload.conf` (the project folder: the engine's working directory),
`$XDG_CONFIG_HOME/luaotfload/luaotfload.conf`, `~/.luaotfloadrc`, and a
`luaotfload.conf` kpse finds in the trees
(`luaotfload-configuration.lua`, `config_paths`). With texdist's
`texmf.cnf`, `TEXMFVAR`, `TEXMFCACHE` and `TEXMFCONFIG` point into `/v` but
`/v` is in no kpse search list, so a file placed in `/v` is not found by
kpse. A project's own `luaotfload.conf` still wins, as it does natively. The session sets `XDG_CONFIG_HOME=/v/texmf-config` for document runs
and `/v/texmf-seed` for the one run that builds the names database
(`packages/core/src/host/luatex-var.ts`: `update-live = false`, which the
document runs need, also stops luaotfload from making a database that is not
there).

The *journal* does depend on the cache, though (found when the session was
connected): a run that builds a font's cache reads the font file and stats it
at another point than a run that loads the cache, so the same text gives two
different journals, and with them different `Diagnostic.order` values and
validity records. The session therefore never keeps a timeline in which a
cache file was built: the engine host notes each `/v` file a run looked for
and did not find, and when the run then writes it, the conductor takes the
run again from the latest checkpoint before that miss, the cache now there
(`EngineHost.cacheInvalidation`, `handover/session-beta.md`, "LuaLaTeX").
Once per path for the life of the engine host: a document that writes a file
of its own under `/v` at every run would otherwise be taken again forever.
WebAssembly memory never shrinks, and building a large font's cache grows the
instance far beyond what loading it needs (a CJK collection's: 551 MiB, where
the run that reads the cache needs 230). When the instance is 64 MiB or more
larger than that checkpoint (`RENEW_BYTES`), the run is taken again in a new
instance restored to it (`EngineHost.renew`), and the old one's memory goes
with it: a CJK document's session then settles at 0.78 GB instead of 1.11 GB.
luaotfload's lookup cache (a table of resolved names, read at the start of a
run and written back whole at its end) is state carried between runs outside
the checkpoints; the session turns it off (`resolver = normal`) as a
precaution (no failure was traced to it alone).

**Lua's string-hash seed** mixes `time()` and four addresses. With
`TF_MODE_CLOCK` the time is `tf.now`; the addresses are fixed for a build but
differ between builds (and with the size of the environment), so the order of
Lua tables, and with it a few statistics in the log ("58 fonts using N
bytes"), can differ from the stock program's. The stock program prints those
lines differently too when only its environment grows. Everything else is
byte-identical (`engine-wasm/test/luatex-parity.test.ts`).

**The rule patch.** mp-tikz-wasm's `patches/luatex/0001` (a function-pointer
signature mismatch that traps in wasm) fixes the DVI rule slot and, for the
PDF back end, its two three-argument callers (a virtual-font rule packet and
`vf.rule()`); its objects are linked unchanged. Rules in PDF mode (footnote
rules, fraction bars) run in the M9 tests.

**Several pages between two quiescent points.** Lua can ship pages with no
quiescent point between them: `tex.shipout` called twice in one
`\directlua`, or `\shipout` (or an output routine) run inside
`tex.runtoks`. Each page gets its own `tf_page` call, but the engine yields
once, with `ctl.pages` advanced by all of them (measured: 3 pages from one
`tex.runtoks`, 2 from one `\directlua`). pdfTeX ships at most one page per
quiescent point.

**Time between quiescent points.** Lua code runs between two points: a
luaotfload font load (35–180 ms with its cache, 550–890 ms when it builds
the cache) is one slice whatever the countdown. Polls during Lua come from
the count hook, about one a millisecond for luaotfload's code (1,025 in the
longest slice measured) and 4.5 a millisecond for a tight loop.

**The format.** LuaLaTeX's format holds Lua bytecode, which depends on word
size, so it is built by the wasm engine itself, as mp-tikz-wasm does. Note
that mp-tikz-wasm's `dvilualatex.fmt` is switched to PDF with
`-output-format=pdf`; TeXforge builds a `lualatex.fmt` in PDF mode directly.

**Plain LuaTeX** (`luatex`) runs on tfluatex, as TeX Live's `luatex` runs
on the `luatex` binary while its `lualatex` runs on `luahbtex` (§11). Its
`luatex.fmt` is built by tfluatex from TeX Live's `luatex.ini`, as
fmtutil.cnf's `luatex` line (`host/format.ts`): luatexconfig, every
primitive enabled, the Unicode data, e-TeX's plain with `language.def`; no
luaotfload. Gate: `engine-wasm/test/luatex-plain-native.test.ts`, against
LuaTeX built natively from the same pinned source (mp-tikz-wasm's
`vendor/native-build`), each side with the format it dumps: byte-identical
PDFs, hooks off and on, for Computer Modern with mathematics over two pages,
`\directlua` (a computed table, a `pre_linebreak_filter`, `\latelua`) and
luaotfload (EB Garamond by file with features, Latin Modern by name).
Measured in the app (`test/measure/keystroke.ts plain-lua` and `plain-pdf`,
the same made-up plain document of a few pages, typing in its middle; M4
Max, load 8 to 11): a key reaches the screen in 15.1 ms at the median under
plain LuaTeX (p95 19.2, worst 23.2), as under plain pdfTeX (15.1, 19.5,
23.2); the session's part 3.5 ms against 2.9 (p95 3.9 against 7.1). The
core's memory after the first open 430 MB against 405.

## XeTeX

`tfxetex` is mp-tikz-wasm's port of XeTeX 3.141592653-2.6-0.999997 (TeX
Live 2025) with the interface of §2 to §8. TeXforge always runs it with
`-no-pdf`: it writes XDV, as `xelatex -no-pdf` does, and the PDF is
xdvipdfmx's. Without `-no-pdf` XeTeX would `popen()` xdvipdfmx to write
its output through; `tf_system.c`'s `popen()` asks the host, which refuses
every pipe, so the run stops at its first page with "No pages of output".
In mode 0 with `-no-pdf` the module writes the same XDV, log and `.aux` as
mp-tikz-wasm's stock `xetex.wasm`, and so does it with every interface
feature on, in slices of any size (`engine-wasm/test/xetex-*.test.ts`).

**Environment.** Besides `TEXMFCNF` and `SOURCE_DATE_EPOCH`:
`FONTCONFIG_FILE` (fontconfig's configuration; its `<dir>`s and
`<cachedir>` are paths in the module's file system) and `ICU_DATA` (the
directory of `icudt76l.dat`, which `\XeTeXinputencoding`,
`\XeTeXlinebreaklocale` and normalisation use). XDV names native fonts by
the path fontconfig or kpathsea found them at, so the tree's mount point is
part of the output.

**mmap.** ICU maps its data file (21 MB), and FreeType maps every font file
it opens (fontconfig's scan opens all of them: some 1,400 maps and unmaps a
run). TFFS answers `mmap` with a private copy of the bytes, read through
the VFS into memory from the engine's `malloc`, which `munmap` frees. The
copy is in linear memory, so a checkpoint keeps it; a shared writable
mapping is refused.

**Memory.** XeTeX's tables are sized for Unicode: `eqtb` alone has a
million entries per character table. The module is 290 MiB after booting
`xelatex.fmt` and 348 MiB at the end of each test document's run, and that
is what a checkpoint copies. Neither the preview's fonts, written whole, nor
the export run's conversion grew it in the test documents.

**What differs from pdfTeX**, patch by patch (`engines/patches/xetex`):

- 0001 to 0003, 0016: as pdfTeX, on `xetex0.c`, `xetexini.c` and the same
  `lib/texmfmp.c` (compiled through `xetexextra.c`). An input file is a
  `UFILE`, so its descriptor is `fileno(inputfile[k]->f)`.
- 0004: XeTeX reads source with its own `input_line` (`XeTeX_ext.c`), which
  decodes UTF-8, UTF-16 or a `\XeTeXinputencoding` through ICU. The patch
  keeps that decoder and changes where its bytes come from: for a stream
  the host reads by lines, `GETC` and `UNGETC` serve one line from
  `tf_read_line` followed by a line feed. `u_open_in`, which sniffs the
  encoding form from the first bytes of every file it opens, reads the first
  line through `tf_read_line` instead (kept for the first `input_line`,
  without a UTF-8 byte-order mark). A UTF-16 file cannot be cut into lines
  by bytes: it is read through stdio as before, so the host records the
  whole file as read. The byte buffer holds four bytes for each character
  of `buf_size`; a longer line is the overflow at once, with nothing
  consumed, and a line between `buf_size` and four times it is consumed
  and then overflows, as the stock program does (a fatal error either way).
- 0005: as pdfTeX's; `\creationdate`, `\filemoddate` and `\elapsedtime`
  are pdfTeX's primitives under other names. The XDV preamble's comment
  (" XeTeX output 2025.01.01:0000") takes `\year` and the rest, so it
  follows `tf.now`. fontconfig and musl read the clock too (`time()`, and
  `clock_gettime` for `mkstemp`'s names); nothing of it reaches an output,
  so unlike LuaTeX's (§10) these imports are not replaced.
- 0006: XeTeX prints a character as UTF-8 through `print_raw_char`, where
  the capture sits (for the terminal and log selectors only); help lines are
  UTF-16 pool strings, sent as UTF-8. XeTeX has no `pdf_error`.
- 0009: the XDV of each page, below.
- 0015: tokens are `cmd × 0x200000 + chr`, names are UTF-16 in the pool and
  are described as UTF-8, a macro's token list is type 6. The kernel's
  hashes differ from pdfTeX's (`\tex_filesize:D` is `\filesize`):
  `size-readers.ts` has `xelatex.fmt`'s.
- 0018: the text is UTF-8 and a character from 0x80 up is a letter if
  `iswalpha()` says so (as LuaTeX); one character of the BMP is a
  single-character name, any other name goes through `id_lookup`. XeTeX
  also reduces `^^^` and `^^^^^` with three and five hex digits, which the
  shared tokeniser does not (the `.aux` has none).
- 0019: `buffer` holds code points; the name is given to `tf_use` as UTF-8.
- 0007, 0008, 0010, 0011, 0014: none; XeTeX writes no PDF. 0012: not built,
  as for the other engines.

**XDV for the preview (patch 0009).** In `TF_MODE_PREVIEW`, xdvipdfmx linked
into the same module (§7.9) makes the preview's PDF from the pages as XeTeX
ships them, through `engines/src/tf_xdv.h`:

```c
int tf_xdv_prepare(void);                              /* preview: at the end of boot, before any checkpoint (0012) */
int tf_xdv_open(const char *pdf_name);                 /* before the first page */
int tf_xdv_pre(const unsigned char *pre, int len);     /* the XDV preamble: pre .. end of comment */
int tf_xdv_page(const unsigned char *page, int len);   /* one page, bop .. eop, with the font definitions it contains */
int tf_xdv_close(void);                                /* end of the document */
```

`ship_out` collects every byte it writes to the XDV file for the page (and,
before the first page, the preamble), takes the last of them after the
`eop`, and at its very end, after SyncTeX's end-of-sheet record and a
`fflush(NULL)`, calls `tf_xdv_open` (the output's name with `.pdf` for
`.xdv`) and `tf_xdv_pre` once, then `tf_xdv_page`: before the quiescent point
at which 0001 raises `TF_EV_PAGE`. xdvipdfmx calls the page hook (`tf_page`)
from `tf_xdv_page`, so when it runs the page's SyncTeX sheet is complete in
the file system, as after pdfTeX's hook. A huge page, which `ship_out` does
not write, is not handed over. `close_files_and_terminate` calls
`tf_xdv_close` after the postamble, which is not handed over. TeX writes the
DVI through `dvi_buf`, flushing one half while it fills the other; the
bytes are copied from the half `dvi_swap` is about to write and, at the end
of `ship_out`, from those not yet written. Nothing is flushed early:
`dvi_gone` decides which movements TeX can optimise, so an early flush would
change the XDV. A font is defined (`fnt_def`, XDV's `define_native_font`) in
the first page that uses it, before the use, and in no later page.
`core/test/preview-fidelity/xetex-fidelity.test.ts` runs documents in preview
mode with `-synctex=-1`, splits SyncTeX at each page hook and compares each
page's bundle with stock xdvipdfmx's PDF of the same XDV.

**The export run.** In any mode without `TF_MODE_PREVIEW` the module writes
the XDV file; after `finish`, `Engine.convertXdv(xdv, pdf)` calls
`tf_xdv_convert` in the same instance, which is `xdvipdfmx -q -E -o pdf xdv`
byte for byte (`engine-wasm/test/xetex-convert.test.ts`), once per memory
image. xdvipdfmx finds `dvipdfmx.cfg`, its map files (`pdftex.map` and those
`dvipdfmx.cfg` names) and the fonts through kpathsea in the same TeX tree, so
the tree must have them.

**Formats.** mp-tikz-wasm's `xelatex.fmt` and `xetex.fmt`, built by its
stock `xetex.wasm` as TeX Live's fmtutil does (`-ini -etex`, no translation
file).

## LuaMetaTeX (ConTeXt LMTX)

LuaMetaTeX 2.11 (TeX Live 2025's `luametatex` source) with the interface of
§2 to §8, for ConTeXt LMTX. LuaMetaTeX reads every file through ConTeXt's Lua
(the `open_data_file` callback) and has no PDF back end: ConTeXt writes the
PDF in Lua. So the C patches (`engines/patches/luametatex/`) cover what TeX
itself does, and the rest is a Lua module of TeXforge's,
`engines/src/tf-lmtx.lua`, that works through ConTeXt's own Lua without
changing any file of ConTeXt's. The two meet in the Lua library `texforge`
(`engines/src/tf_glue_luametatex.c`), which exists only when the mode has
TF_MODE_LINES, DIAG or PREVIEW when the Lua state is made, and which the
module takes into locals and removes from the globals before the format
loads. A whole run (TF_MODE_CLOCK alone, ConTeXt's own stub) has no
`texforge`.

**Building.** `engines/scripts/build-luametatex.sh` (stage 1's) applies the
series through `engines/patches/luametatex/FILES` (paths in the unpacked
zip), compiles `tf_glue_luametatex.c` with LuaMetaTeX's include paths and
definitions as CMake has them, exports `_tf_run`, `_tf_finish` and
`_tf_set_now`, and puts `tf-lmtx.lua` beside the engine; the manifest records
the module's sha256 (`luaModuleSha256`), and the gate checks it
(`20-context.md` §7). The session copies the module into the cache tree's
`formats/` (`/v/formats/tf-lmtx.lua`) and gives that path.

**Loading.** The host runs `--fmt=<dir>/cont-en.fmt
--lua=<dir>/tf-lmtx.lua` where ConTeXt's `mtxrun` would give
`--lua=<dir>/cont-en.lui`. The module loads that stub (the format's name with
`.lui`) and wraps `texconfig.init`: ConTeXt's init runs first, then what the
mode asks for. In mode 0 the host gives ConTeXt's own stub and the engine runs
as the stock program.

| # | In LuaMetaTeX's C | Files |
| --- | --- | --- |
| 0001 | Sliced run: `tex_main_body` returns before `tex_main_control`; the quiescent point at the head of its loop (`goto_next_state`); `tf_run`, `tf_finish`; the nesting guard is `local_level` plus an active Lua function on the main state; TF_EV_PAGE from the pages `texforge.page` counted | `source/tex/texmaincontrol.c`, `source/tex/texmainbody.c` |
| 0002 | Line boundaries: the innermost file level, used up, whose `in_stack` slot was bound to a host line stream by `texforge.openlines` inside `tex_lua_a_open_in`'s callback | `source/tex/texmaincontrol.c`, `source/tex/texfileio.c` |
| 0003 | `poll` in `tex_aux_macro_call`; the Lua count hook and the library `texforge`, made in `lmt_initialize` | `source/tex/texexpand.c`, `source/lua/lmtenginelib.c` |
| 0005 | Time from `tf.now`: the start time and `\time`..`\year` (UTC), `tf_clock_read` on reading or assigning them, `tf_set_now`; Lua's clocks by import replacement (§6), so the link keeps import names (`-O2`, as tfluatex) | `source/utilities/auxsystem.c`, `source/tex/texscanning.c`, `source/tex/texmaincontrol.c` |
| 0006 | `tf_diag`: the message printed from `tex_aux_start_error` to the handling of the error, with the help text and the innermost line-read file and its line; `tex_normal_error` as fatal; a Lua error before ConTeXt's `intercept_lua_error` | `source/tex/texerrors.c`, `source/tex/texprinting.c` |
| 0013 | `system()` and `popen()` replaced at link time (`engines/src/tf_system.c`, stage 1's build) | — |
| 0016 | Stat reason and size (with 0061): `lfs.attributes` hints `full`, `size` for the size alone, nothing for `mode` | `source/luarest/lmtfilelib.c` |

**In the module.**

- *Lines* (TF_MODE_LINES; LuaTeX's 0004). `resolvers.openers.file` is
  replaced by the same handler as `data-tex.lua`'s, reading a line from the
  host when TeX asks for one (`texforge.readline`, nothing read ahead), when
  that gives the same lines as reading the file whole: no file action but
  `luat-mac`'s two is enabled, and they would do nothing (suffix none of
  `mkvi`, `mklx`, `mkix`, `mkxi`; no `macros=` on a first line starting with
  `%`), and no UTF-16 or UTF-32 byte order mark. Otherwise the stock opener
  reads the file whole, and the file has no line boundaries.
- *Errors* (TF_MODE_DIAG). Whether an error ends the run is ConTeXt's own
  directive, which the host sets as for whole runs (`system.quitonerror=no`:
  TeX carries on, a fatal Lua error ends the run). The module changes one
  thing: `tracers.showlines`, which reads the whole source file again to show
  the lines around the error (and would make the run depend on all of it),
  shows nothing; the engine has reported the error with its file and line.
- *Preview* (TF_MODE_PREVIEW). 7.1: `lpdf.setcompression(0, 0, true)`, frozen.
  7.2: the PDF file is opened through a stand-in for its handle (`io.open`
  wrapped for the duration of the driver's `prepare`) that reports each `N 0
  obj` as its first byte is written, a stream object's data not scanned. 7.3:
  after the driver's `convert`, if a page was registered, its page dictionary
  (captured in `lpdf.finalizepage`) is written with `/Parent` an object
  reserved once and left free; `texforge.page` follows once ConTeXt has
  finished the page (its `stop_page_number`, after `synctex.stop` has closed
  the page's SyncTeX sheet, which the host splits at the page hook). ConTeXt
  writes the dictionary again at the end with the real page tree, and the
  cross-reference table takes that one. The box is the shipped box
  (`0 0 w h+d`), `mag` 1000, no inherited attributes; `counts[0]`, the page's
  label, is `\userpageno`, the number ConTeXt prints. 7.4: not whole fonts: at the end of each page every
  font whose set of used glyphs has grown is written again by ConTeXt's own
  writer (`lpdf.flushfonts` over those fonts only), under the same object
  number; a glyph keeps the slot it got at first use, so a larger subset still
  serves the pages before it (the slot allocator the writer removes is put
  back). SyncTeX by page is ConTeXt's own (`node-syn.lmt` writes a sheet per
  page), split by the host. 7.6 (destinations), 7.10 and 0011 are not done.

Not ported: 0015 (expl3's size readers; ConTeXt has none), 0018 and 0019
(LaTeX's `.aux` mechanisms; ConTeXt's references come from its `.tuc` file),
0060 (date cells, and `tf_clock_known`, which would need a list of ConTeXt's
Lua callers whose clock reads cannot reach the output), box warnings (ConTeXt
sets the `hpack_quality` and `vpack_quality` callbacks, `typo-bld.lmt`), 0007
to 0011 and 0021 to 0024 in C (no PDF back end in C; ConTeXt's slots are
stable already).

## 11. Building

`engines/scripts/build-pdftex.sh` and `build-luatex.sh`, modelled on
mp-tikz-wasm's `build-tex-wasm.sh` and `build-luatex-wasm.sh`:

1. Take the sources from `$MPTIKZ_DIR/vendor` (the pinned TeX Live 2025 tree
   and the native pass's generated files). `engines/SOURCES.lock` records the
   tarball's hash, mp-tikz-wasm's commit, and the hash of every file the
   build takes from there; the script refuses to build if one differs.
2. Copy the files to be patched into `engines/build/`, apply
   `engines/patches/{pdftex,luatex,xetex}/NNNN-*`, compile them and
   `engines/src/*.c` with the flags the original scripts use.
3. Compile the rest, or take the objects from `$MPTIKZ_DIR/build` when they
   are current. (For pdfTeX: `pdftex0.c`, `pdftexini.c`, `pdftexextra.c`
   with the `texmfmp.c` it includes, `lib/openclose.c`, the font writers
   `writefont.c`, `writeenc.c` and `writet1.c`, the map reader `mapfile.c`,
   and `pdftoepdf.cc` are patched and compiled, with xpdf's 56 sources into `libxpdf.a`; the other
   objects are mp-tikz-wasm's, less its `pdftoepdf-stub.o`.)
4. Link with the exports of §2.2, `-sEXIT_RUNTIME=0`,
   `-sALLOW_MEMORY_GROWTH=1` and `-sFORCE_FILESYSTEM=1`. TFFS is not linked
   in: it is a TypeScript file-system back end (`engine-wasm/src/tffs.ts`)
   that the host mounts on Emscripten's `FS` at run time.

The pdfTeX build takes about 9 seconds; it writes `engines/dist/tfpdftex.mjs`,
`tfpdftex.wasm` and `tfpdftex.json` (build id, patches, sources). The LuaTeX
build takes about a minute: 22 sources are patched and compiled with the
flags mp-tikz-wasm recorded for each (`build/luatex/compile-list.tsv`), with
`tf_glue.c`, `tf_glue_luatex.c` and `tf_lua_gc.c`; the other objects are
mp-tikz-wasm's, less its `system()` stub. It writes `tfluatex.{mjs,wasm,json}`.

`build-luatex.sh luahbtex` builds `tfluahbtex`, LuaHBTeX (LuaLaTeX's engine,
as in TeX Live), the same way from mp-tikz-wasm's branch `luahbtex-2`: the
same sources patched by the same series, compiled with the flags of its
`build/luahbtex/compile-list.tsv` (`-DLUATEX_HARFBUZZ_ENABLED` and HarfBuzz's
headers), and linked by em++ with its other objects, HarfBuzz's, Graphite2's
and luaharfbuzz's among them. It checks the `file` lines under
`vendor/texlive-source` and the `luahbtex` lines of `SOURCES.lock`, and writes
`tfluahbtex.{mjs,wasm,json}`.

`engines/scripts/build-xetex.sh` builds `tfxetex` from mp-tikz-wasm's
branch `xetex` (commit `23f68de`) in about a minute: `xetex0.c`,
`xetexini.c`, `xetexextra.c` with the `texmfmp.c` it includes,
`lib/openclose.c` and `xetexdir/XeTeX_ext.c` are patched and compiled with
the flags mp-tikz-wasm recorded for each (`build/xetex/objects.mk`), with
`tf_glue.c` and `tf_system.c`; the other objects and libraries (ICU,
HarfBuzz, Graphite, TECkit, FreeType, fontconfig, expat) are
mp-tikz-wasm's, less its `nosystem.o` and the `openclose.o` in its
`libw2c.a`. The back end of `tf_xdv.h` is xdvipdfmx,
`engines/build/xdvipdfmx/libtfxdv.a` (§7.9), with mp-tikz-wasm's
`libpaper.a`; the script runs `build-xdvipdfmx.sh` first if the library is
not there. For tests `TF_XDV_LIB` names the objects, archives or C sources
to link instead: `engines/src/tf_xdv_stub.c` does nothing,
`engines/src/tf_xdv_probe.c` hands every call to the host. It exports
`_tf_xdv_convert` besides §2.2's and writes `tfxetex.{mjs,wasm,json}`.
`apply-patches.py --pool-base 65536` checks XeTeX's pool strings, which are
numbered from 65536.

`engines/scripts/build-luametatex.sh` builds `tfluametatex`, ConTeXt LMTX's
engine (`20-context.md`; `EngineKind` `luametatex`, its clock, sockets and
environment handled as LuaTeX's), in about 15 seconds. Its source is not
mp-tikz-wasm's: it is the zip TeX Live 2025 ships beside its `luametatex`
binary (`texmf-dist/source/context/base/luametatex-20250816.src.zip`,
LuaMetaTeX 2.11.07), read from the TeX Live installed and checked against its
sha256 in `SOURCES.lock` (`luametatex-src`). The script unpacks it, applies
`engines/patches/luametatex/NNNN-*.py` with `apply-patches.py` if there are any
(none on this branch: the program is the stock one; `FILES` there lists the
files the series patches), configures LuaMetaTeX's own CMake with `emcmake`,
builds its library targets (those its link names) and `luametatex.c.o`, not
CMake's own link, compiles `tf_glue.c` and `tf_system.c` (`GLUE`, with `-I
engines/src`), and links explicitly (`EXPORTS`) with Emscripten at
`-O2` (at `-O3` the imports are renamed, and the host finds the clock's and the
sockets' by name: `luatex-imports.ts`). `SOURCE_DATE_EPOCH` fixes the build
date the program prints, so the build id depends on the inputs alone. It
exports `_main`, `_malloc`, `_free`, `_tf_ctl` and `_tf_ensure_memory`, no
`_tf_run`: the program runs whole (`runWhole`), not sliced. It writes
`tfluametatex.{mjs,wasm,json}` and `tfluametatex-notice.txt`, LuaMetaTeX's
licence and the licence of each library linked in (Lua 5.5, LPeg, LuaSocket,
MetaPost, decNumber, SoftPosit, miniz, pplib, potrace and others, as each
file's source states it: `luametatex-notice.py`). `gate-luametatex.sh`
compares it with TeX Live's own `context` (`20-context.md` §7), checks the
sha256 `SOURCES.lock` pins for it (`luametatex`), and installs it into
`engines/dist` only beside no earlier copy.

ChkTeX, the editor's lint (2026-12-22; `09-editor.md` §7 "Lint"), is built
the same way but is not an engine: `build-chktex.sh` compiles ChkTeX 1.7.9's
release tarball (`chktex-src` in `SOURCES.lock`, the same source as TeX Live
2025's `texk/chktex`, which only adds C89 declarations) with a hand-written
`engines/src/chktex/config.h` (POSIX regular expressions from musl, no PCRE,
no kpathsea, `SYSCONFDIR` `/chktex`), unchanged, into `chktex.mjs` and
`chktex.wasm` (105 KB, 47 KB gzipped): a Node module (`-sENVIRONMENT=node`,
memory 16 MB growing to 64 MB at most, run with `callMain`). The global
`chktexrc` is made from its `chktexrc.in` by `engines/scripts/chktex-rc.ts`
(what `MakeChkTeXRC.pl --chktexrc` does; byte-identical to TeX Live's). The
build refuses a glue that names `child_process`, `NODEFS` or `NODERAWFS`, and
writes `chktex-notice.txt` and `chktex.json` (sums, source, emcc). Two builds
in different directories are byte-identical. `gate-chktex.sh <dir>` checks the
sums against the `chktex` lines of `SOURCES.lock`, then `gate-chktex.ts`: the
module's imports are an allowlist of file and environment calls, its
`chktexrc` is TeX Live's, and for each made-up document in
`engines/test/chktex/` (with a `.chktexrc` and arguments of its own where
given) its output equals TeX Live's `chktex` run on the same files, line,
column and message, and the output recorded in `expected/`; then
`app/test/chktex.test.ts` with the module, none skipped. Only then does it
copy the five files into `engines/dist` (earlier ones kept in
`engines/build/chktex/dist-backup-*`). The app ships `chktex.mjs`,
`chktex.wasm` and `chktexrc` in `Resources/tex/tools` (`packaging/resources.ts`,
checked against the lock by `package:check`; NOTICES section 7d).

The build id does not depend on where a module is built: every script maps
the paths of the sources it compiles (`-ffile-prefix-map`, which is what
`__FILE__` in an assertion's message gives) to fixed ones, so a build with
`TF_OUT` has the bytes of one in `engines/build`.

Emscripten is pinned to mp-tikz-wasm's version (`.emsdk-version` there). The
built modules are committed to no branch; CI builds them and caches by the
hash of sources, patches and scripts.

## 12. The patch list

| # | Patch | pdfTeX | LuaTeX | XeTeX |
| --- | --- | --- | --- | --- |
| 0001 | Control block; sliced run: `main` returns before the loop, `tf_run`, `tf_finish`, the hook at the quiescent point | `pdftex0.c`, `pdftexini.c` | `maincontrol.c`, `mainbody.c` | `xetex0.c`, `xetexini.c` |
| 0002 | Line boundary test and `watch` | `pdftex0.c` | `maincontrol.c` | `xetex0.c` |
| 0003 | `poll` in macro expansion (LuaTeX: and a Lua count hook) | `pdftex0.c` | `expand.c`, `lua/luastuff.c` | `xetex0.c` |
| 0004 | `tf_read_line` in `input_line` | `lib/texmfmp.c` | `luatex.c` (`input_line`), `texfileio.c` (the open hint) | `xetexdir/XeTeX_ext.c` (`input_line`, `u_open_in`), `lib/openclose.c` (the open hint) |
| 0005 | Time from `tf.now` | `lib/texmfmp.c` | `luatex.c`, `pdf/pdfgen.c`, `scanning.c`, `maincontrol.c`, `lua/lpdflib.c`; Lua's clocks by import replacement (§6) | `lib/texmfmp.c`, `xetex0.c`, `xetexini.c` |
| 0006 | `tf_diag` in `error` and box warnings | `pdftex0.c` | `errors.c`, `printing.c`, `packaging.c` | `xetex0.c` |
| 0007 | Preview: compression off | `pdftex0.c`, `pdftexini.c` (anchor only) | `pdfgen.c` | — (no PDF writer) |
| 0008 | Preview: object hook | `pdftex0.c` | `pdfgen.c` | — (no PDF writer) |
| 0009 | Preview: page hook | `pdftex0.c` | `pdf/pdfshipout.c`, `pdf/pdfgen.c` (`tf_page_hook`) | `xetex0.c`: each page's XDV to `tf_xdv.h` ("XeTeX", after §10) |
| 0010 | Preview: eager whole fonts | `pdftex0.c`, `writefont.c`, `writeenc.c`, `writet1.c` | `pdf/pdfgen.c`, `font/writefont.c`, `writeenc.c`, `writet1.c` | — (no PDF writer) |
| 0011 | Preview: destination hook | `pdftex0.c` | `pdfdest.c` | — (no PDF writer) |
| 0012 | `tf_missing` | `lib/openclose.c` | `texfileio.c`, `luatex`'s kpse glue | — |
| 0013 | `tf_system` | — (`system()` and `popen()` replaced at link time, `engines/src/tf_system.c`) | `lua/loslibext.c` (`os.spawn`, `os.exec`); `system()` and `popen()` replaced at link time (§8) | — (`system()` and `popen()` replaced at link time, `engines/src/tf_system.c`) |
| 0014 | The real `pdftoepdf` (built with xpdf); preview: an included PDF's replaced fonts written with its page | `pdftoepdf.cc`, `writefont.c` | — (pplib is already in) | — |
| 0015 | Who asked for a size: `getfilesize` (`\pdffilesize`) describes the request with `tf_size_asker` (the macros being expanded, hashes of known readers' meanings, the request before), so that the journal can narrow a known reader's dependence to the size's number of digits (§4.2, `05-vfs-and-journal.md` §5); main_control counts dispatched commands; no request while `\tracingmacros` is positive, and `show_context` and `runaway` stat a narrowed file again first | `pdftex0.c`, `lib/texmfmp.c` | `luafilesystem/src/lfs.c` (`lfs.attributes(f, "size")`), `tex/expand.c`, `tex/maincontrol.c`, `tex/inputstack.c` | `xetex0.c`, `lib/texmfmp.c` |
| 0016 | Stat reason: `tf_stat_hint` before the `stat` of `getfilesize` and `getfilemoddate`, so that TFFS can tell a `full` stat from a `probe` (§4.2) | `lib/texmfmp.c` | `luafilesystem/src/lfs.c`: `lfs.attributes`, except `lfs.attributes(f, "mode")` | `lib/texmfmp.c` |
| 0018 | Inject: `tf_inject` tokenises text under a fixed regime and pushes it as an inserted token list while the engine is paused (§2.5); `engines/src/tf_inject.h` | `pdftex0.c` | `tex/maincontrol.c` | `xetex0.c` |
| 0019 | Uses: names with the host's prefixes made by `\csname` and `\ifcsname` (LuaTeX also `\begincsname` and Lua's by-name lookups) recorded with `tf.clock` in a buffer in linear memory (§2.6); `tf_use` in `tf_glue.c` | `pdftex0.c` | `tex/primitive.c` (`string_lookup`), `tex/conditional.c` | `xetex0.c` |
| 0020 | Preview: each page shipped as DVI, with the preamble before the first, handed to the host through `tf_dvi_page` (§7.10) | `pdftex0.c` (`dvi_swap`, `dvi_ship_out`) | — (no DVI preview) | — (0009 hands XDV to xdvipdfmx) |
| 0021 | Preview: the font writer's loops over a font's characters skip the sparse table's empty blocks (§7.4); XeTeX: `tf_xdv_prepare` at the end of boot, for xdvipdfmx's work done once (§7.9) | — | `font/writefont.c`, `font/tounicode.c`, `pdf/pdfgen.c` | `xetexini.c` |
| 0022 | Preview: the default map file parsed at boot, its parse taken at first use when identical (§7.4) | `pdftexdir/mapfile.c`, `pdftexini.c` | `font/mapfile.c`, `tex/mainbody.c` | — |
| 0023 | Preview: whole OpenType and TrueType font programs copied a run at a time (§7.4) | — | `pdf/pdfgen.c`, `font/writetype0.c`, `font/writetype2.c` | — |
| 0024 | Preview: the end of a run frees nothing a finished instance, only ever restored, would give back: `tf_finish` closes the Lua state without freeing its blocks; pdfTeX's `fm_free` leaves the font map's trees (§7.4) | `pdftexdir/mapfile.c` | `lua/luastuff.c`, `tex/maincontrol.c` | — |
| 0060 | Date cells: a read of the date while `main_control` fetches its next command in `\everyjob` is held, and absorbed when that command defines one of expl3's date constants with the date's value; `tf_set_now` rewrites them (§6; docs/05 §5). LuaTeX also `tf_clock_known`, the Lua callers whose wall-clock reads cannot reach the output (preview mode) | `pdftex0.c`, `pdftexini.c`, `lib/texmfmp.c`; `engines/src/tf_date_cells.h` | `tex/maincontrol.c`, `tex/scanning.c`, `tex/textoken.c`, `tex/primitive.c`, `tex/expand.c`, `pdf/pdfgen.c`, `lua/lpdflib.c` | `xetex0.c`, `xetexini.c`, `lib/texmfmp.c` |
| 0061 | A stat of the size alone: `tf_stat_hint(2)` in `getfilesize` (and `tf_size_asker.h`'s own stats), reported as `size` (§4.2) | `lib/texmfmp.c` | `luafilesystem/src/lfs.c` | `lib/texmfmp.c` |

0001 to 0006 are what the core needs to typeset incrementally (milestone M1,
and M9 for LuaTeX; XeTeX has every patch that does not belong to a PDF writer
from its first build). 0016 came with M1: without it every `stat` would have to
be journaled as `full`. 0007 to 0011 are what the preview needs (M5). 0015 is
stage 2 (M12). The rest arrive with the features that use them. 0018 and 0019 are for labels and citations without a re-typeset from page 1; 0017 is taken by work on another branch. Neither changes `TF_ABI`: a host finds them by their exports, and `Engine.inject`, `setUsePrefixes` and `takeUses` throw on a build without them (`Engine.hasAuxHooks`). 0020 is the DVI preview (dvips); it does not change `TF_ABI` either: a host finds it by the module's import of `tf_dvi_page` (`Engine.hasDviPages`), and `Engine.create` refuses `events.dviPage` for a build without it. 0021 to 0024 are LuaTeX's preview speed (§7.4), 0022 and 0024 pdfTeX's too, and XeTeX's 0021 with xdvipdfmx's 0012 to 0015 XeTeX's (§7.9): nothing a host sees changes.

The pdfTeX and XeTeX patches are Python scripts,
`engines/patches/{pdftex,xetex}/NNNN-*.py`, run by
`engines/scripts/apply-patches.py`: each says why in its docstring,
matches every anchor exactly once (whitespace aside) or fails, and checks
the pool strings it depends on by number.

**LuaMetaTeX** (`tfluametatex`, `20-context.md`): its series is
`engines/patches/luametatex/NNNN-*.py`, run by `apply-patches.py` the same way
on the files `engines/patches/luametatex/FILES` lists (`build-luametatex.sh`).
The first build has none: ConTeXt runs whole, as `context` runs it, with the
clock, the sockets and `system()` handled at the imports and at link time
(§6, §8), so no line of the program is changed.

**xdvipdfmx** (`libtfxdv.a`, §7.9): `engines/patches/xdvipdfmx/NNNN-*.py`,
run the same way by `engines/scripts/build-xdvipdfmx.sh`, on
`texk/dvipdfm-x`. The numbers follow the engines' where the purpose is the
same.

| # | Patch | xdvipdfmx |
| --- | --- | --- |
| 0001 | The library: `tf_xdv_open`, `tf_xdv_pre`, `tf_xdv_page`, `tf_xdv_close` and `tf_xdv_convert` around the stock program's own functions; a fatal error returns to the entry point; kpathsea's program name and search paths swapped on entry and exit; a page read from memory in linear mode | `dvipdfmx.c`, `error.c`, `dvi.c` |
| 0005 | Time from `tf.now` with `TF_MODE_CLOCK` (the PDF's dates and ID, subset tags) | `dpxutil.c` |
| 0008 | Preview: object hook in `pdf_flush_obj`; an object written at the end of its page is not written again when released | `pdfobj.c` |
| 0009 | Preview: page hook; a flat page tree, each page dictionary written at the end of its page | `pdfdoc.c` |
| 0010 | Preview: fonts written whole at the end of the first page that uses them, encodings with all 256 codes, deferred resources written with their page | `pdffont.c`, `pdfencoding.c`, `pdfresource.c`, `tfm.c`, `cidtype0.c`, `cidtype2.c` |
| 0011 | Preview: destination hook in `pdf_doc_add_names` | `pdfdoc.c` |
| 0012 | Preview: `pdftex.map` parsed at boot (`tf_xdv_prepare`), its parse taken by `read_config_file` at the first page when the file's bytes and the state are those it was parsed from; nothing printed while parsing ahead | `fontmap.c`, `error.c`, `dvipdfmx.c` |
| 0013 | Preview: the three glyph lists parsed at boot too, taken by `agl_init_map` on the same conditions | `agl.c`, `dvipdfmx.c` |
| 0014 | Preview: `tf_xdv_close` does not free the font map table (the library is `TF_DONE` after it) | `dvipdfmx.c` |
| 0015 | `tt_get_index` and `tt_find_glyph` by tables instead of searches; `sfnt_calc_checksum` a word at a time | `tt_glyf.c`, `sfnt.c` |
| 0016 | Preview: subset tags seeded with 0, not the time (`pdf_init_fonts`), so that a page does not change with the date (docs/05 §5); the export unchanged | `pdffont.c` |
