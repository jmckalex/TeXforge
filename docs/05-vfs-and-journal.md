# 05 — Files, the journal, and validity

This is the part of the core that makes rollback *correct*. The engine host
can pause and restore an engine; this layer decides which restore is legitimate
after the world has changed, and keeps cross-references right.

It is pure TypeScript with no engine in it, and it is tested without one.

## 1. The world

Everything the engine can observe, in the order a path is resolved:

| Layer | What | Changes when |
| --- | --- | --- |
| **Overlay** | Files this run has written (`.aux`, `.toc`, `.log`, the PDF, temporary files) | the engine writes; truncated on rollback |
| **Generation** | The generated files the run takes as *input*: the previous completed run's outputs, and tool outputs (`.bbl`, `.ind`) | the rerun loop promotes a new one (§6) |
| **Buffers** | Project files open in the editor, at their current text | every keystroke |
| **Disk** | The rest of the project folder | a watcher reports it (the client's, as `disk`: docs/03 §2) |
| **TeX trees** | `/t/<n>`, read-only | a package is installed |
| **Cache tree** | `/v`: luaotfload's cache, the font-name database, fontconfig's and ConTeXt's caches | written on disk only by preparation jobs; a session's runs write into its own view of it, in memory (`04-engine-abi.md` §10); not part of any generation |
| **Clock** | `tf.now` | the day changes |

A change to any layer but the overlay is a **change to the world**. All are
handled by one mechanism: find the first journal entry the change invalidates,
roll back to a checkpoint before it.

Buffers and disk are one layer in the implementation: a buffer is the newest
version of its project file, and a file the session reads from disk is that
file's first version. So the editor opening a file, with the text it has on
disk, changes nothing the engine saw. The layers read their storage lazily and
keep what they read; the world changes only when the VFS is told (`World.apply`,
`setClock`, `treeChanged`, a promotion), so between those calls every answer is
stable and a journal entry's answer can be compared with the world's later.

**Hidden files.** A build that ran outside TeXforge may have left `.aux` files
in the project. They are not read. A path is *generated*, and resolved only
through the overlay and the generation, never the disk, if it is
`<jobname>.<ext>` for an extension in the generated set (`aux toc lof lot out
log nav snm vrb idx ilg glo glg bcf run.xml blg synctex brf fls fdb_latexmk`,
extensible in the project file), or any `.aux` file (which covers
`\include`d files without knowing which they are), or any path a generation has
ever held. A tool's finished output that a project may ship, `<jobname>.bbl`,
`.ind` or `.gls`, is therefore a project file until a tool has produced one
into a generation, so that a committed `.bbl` works without biber and a
committed index or glossary works without the program that made it (xindex,
xindy, or a document with `\printindex` and no `\makeindex`). A stale one left
by a build outside TeXforge is read until TeXforge's own makeindex replaces it,
as latexmk would read it.

A path the overlay holds counts as generated only once a generation holds it.
During a run the overlay shadows every layer anyway; if what the run wrote also
changed how later reads of the path resolve after a rollback to before the
write, the world would change without an invalidation. The promotion that
puts the path into a generation is a change to the world like any other, and
invalidates any earlier read that resolved the path to the project folder.

**Modification times.** Every file under `/p` and `/tmp` reports the world
clock (`tf.now`) as its modification time; tree files report their own. So an
edit changes no file's time, the date a document can observe through
`\pdffilemoddate` is deterministic, and a change of day is the only change of
a project file's time.

## 2. Handles and content

Every file the engine opens gets a **handle** from the VFS. A handle is bound
at open time to a *source*: a buffer, a disk file, a tree file, a generation
file, or an overlay file as it stood at that moment.

Content is held as immutable byte arrays with a version. A buffer edit makes a
new version; the old one stays alive as long as a journal entry or a handle
refers to it. Disk and tree files are read whole on first use and identified
by content hash (xxhash64); tree files are assumed immutable for the life of a
tree fingerprint (`10-tex-distribution.md` §2).

Because a tree file cannot change while its fingerprint stands, the trees are
read more lazily than the project:

- a tree file's size is the disk's stat of it, so a lookup or a stat (of any
  reason) does not read the file; it is read when it is opened;
- a font file's bytes (`.otf .ttf .ttc .otc .pfb .pfa .afm .dfont`) are kept
  only while among the recently used (64 MiB by default, never less than the
  newest) or while a handle on the file is open, and are read again when wanted.

Neither changes an answer: a tree file's size and bytes are the same whenever
they are asked for, and no journal entry records a tree file's content (§2,
below; a tree change invalidates from the tree's first entry, §4). Outside the
project, a lookup (a `probe`, journalled as its kind) does not read the file
either; a full stat there still reads it, since a change outside is found by
comparing what was read with the disk. Scanning the font folders for
luaotfload's name database, or a kpathsea search through a folder without an
ls-R, otherwise held every font file whole: 3.2 GB for TeX Live's and a Mac's
fonts.

Read handles on world files do not pin a version. After a rollback the handle
continues, from its saved position, in the *current* version of the file. This
is right exactly because the checkpoint was valid: everything before that
position is unchanged. A handle is bound to the file's identity (its layer and
path), so after a promotion a handle on a generated file reads the new
generation's version.

Line and byte reads of tree files are not journalled: a tree file cannot change
while its tree's fingerprint stands, and the `open` that bound the handle
already depends on the fingerprint. This keeps the tens of thousands of lines a
preamble reads from packages out of the journal.

## 3. The overlay

The engine's writes. Each written path has a byte stream and the VFS keeps,
for every checkpoint, a **mark**: the stream's length at that moment (and
whether it existed).

- **Rollback** truncates every stream to its mark and removes paths created
  later. libc's unflushed buffers are in the engine's memory and come back
  with it, so the two together are exact.
- **Writes are positional**, as on a real file system: each path has one
  stream that every handle on it shares (an inode), each handle writes at its
  own position, and a handle opened for appending writes at the end.
- **Two streams on one path.** `source2e` opens the same `.glo` on two
  `\write` streams. Each handle has its own position, and TeX's `\openout` is
  not in append mode, so the bytes are exactly what a real file system would
  hold: each stream's flushes land at its own offsets.
- **Writes below a mark.** The PDF back end seeks back to patch a stream's
  `/Length` only within the object being written, and an object is never open
  across a quiescent point, so the PDF never writes below a mark. But two
  streams on one path do: the second flushes at its own offset, below the
  length a checkpoint recorded after the first had flushed. Such a write would
  destroy bytes the mark needs, so the overlay first gives the path a private
  copy of its stream (copy on write) and rollback puts the marked stream back.
  This is rare and costs one copy of a small file. An `'assert'` policy, which
  throws instead, exists for tests and for streams that must never do it.
- **Open for writing truncates the overlay's stream, never the generation's.**
  A truncation below a mark, likewise, gives the path a fresh stream instead
  of cutting the marked one.
- **Reading what was written.** A path opened for reading resolves to the
  overlay if this run has written it (as flushed so far), otherwise to the
  generation, otherwise to buffers, disk and trees. So `filecontents`, and a
  package that writes a file and `\input`s it, work; and `\@starttoc`, which
  reads `doc.toc` and then opens it for writing, reads the generation's and
  writes the overlay's. A read handle on an overlay file sees later writes to
  it, as on a real file system; a read handle on a world file stays on that
  file when the path is later written.
- **Deleting and renaming.** `unlink` of a world file hides it for the rest of
  the run (a whiteout in the overlay); `rename` of a world file copies it into
  the overlay, which is a read of all of it. Neither touches the project.

Nothing in the overlay is written to the project folder, with one exception:
TikZ's figures, made by TeXforge's figure jobs, saved at a settled state
under the rules of `19-tikz-externalisation.md` §6. The cache keeps the
last settled generation per project so that a reopened project starts with
correct cross-references.

## 4. The journal

An append-only list of what the engine was told. Each entry has an index, the
engine's `tf.clock` when it happened, and one of:

| Entry | Records | Invalidated by |
| --- | --- | --- |
| `open` | path asked for, the source it resolved to (layer, file identity), or absent | the path now resolving elsewhere: a file created, deleted, or shadowed earlier in the search order |
| `line` | handle, the offset `s` read from, the buffer size, the line `[s, t)` and terminator `[t, e)` found (or "too long for the buffer") | the same read on the new bytes giving a different line or frontier (§4.3) |
| `eof` | handle, the length at which reading stopped | the file growing beyond that length (a change before it invalidates an earlier `line` first) |
| `whole` | handle, content hash (binary reads, and any read not through `tf_read_line`: images, fonts, Lua's `io.open`; also a world file copied into the overlay by an append-mode open or a rename) | any change to that file |
| `probe` | path, answer: absent, file, or directory; or "not a directory" for a truncating open for writing, which succeeds whatever else is there | the answer changing |
| `list` | directory, the world's names in it, and what the overlay added or removed at the time | the answer the engine got changing |
| `stat` | path, kind, size and modification time; or an open handle's size | any of them changing (but see §5) |
| `clock` | the value of `tf.now` | the value changing |
| `lookup` | a kpathsea search that went to a tree: name, format, result | any tree's fingerprint changing |
| `tool` | a shell-escape request: command, input fingerprints, outputs | an input changing |
| `tool`, pending | a request whose answer is not ready (a TikZ figure being made): its only input a key, `figure:<name>`, that is not a path | its answer landing (`Vfs.toolChanged`), nothing else |

A `list` of the project folder is invalidated by any new name in it, the
first `.aux` included. kpathsea's case-insensitive fallback
(`texmf_casefold_search`) lists the directory after every miss, so with it on
a document that looks for a file it lacks (LaTeX probes many: `.cfg`, `.fd`,
`.ldf` files) would be sent back to its preamble by each new generated file.
The generated `texmf.cnf` turns it off (found in the integration, where the
journal showed a listing of `/p` after every missing-file probe); macOS's and
Windows's file systems are case-insensitive already, and TeX Live's own
default matters only on Linux.

Reads from the overlay are not journalled as dependencies: they are functions
of the run's own earlier state. Nor are `/tmp` (whose world is empty) and the
cache tree `/v` (a cache valid in any world, `04-engine-abi.md` §10; the
session's view of it, which keeps the runs' writes in memory for the session
and is never rolled back; the tree on disk is written only by preparation
jobs).

The journal is truncated on rollback, to the checkpoint's journal index.

### 4.1 Validity

> A checkpoint is **valid** for a world if every journal entry before it would
> be answered identically in that world.

Then the engine state at the checkpoint is, byte for byte, the state a clean
run in the new world would have at the same point: the engine is
deterministic and has been told nothing different. This is the whole
correctness argument, and the master oracle tests it (`12-testing.md` §2).

### 4.2 Finding the rollback point

For a set of changes, compute the smallest journal index *i* that some change
invalidates. The checkpoints with journal index `≤ i` are valid; the conductor
takes the latest (`07-conductor.md` §2).

A change to a file is described by its **first differing byte** *d* between
the old and new versions, not by the editor's edit offset: retyping a
character, or deleting one of two equal lines, changes less than the edit
says. Per file the journal keeps each handle's reads in order, with the running
maximum of the offset each read depends on (§4.3), so a change finds its first
candidate by binary search; the candidate is then checked exactly, by
performing the same read on the new bytes. `open` and `probe` entries are
indexed by path, `list` by directory, `stat` by path and by file. One
keystroke costs about 10 µs for a 70 KB chapter read to the end, and 60 µs for
a 1 MB file, where copying the new version dominates (Apple M4 Max, under
load).

A change **beyond the frontier** of every handle on that file invalidates
nothing: the engine has not read that far and will simply read the new text
when it arrives. This is common. During a background pass most of the document
is ahead of the engine. The precise statement is §4.3's: a change at the
frontier itself does invalidate in three cases, all at the end of what was
read.

Paths are answered by the world, not by bytes, and the journal's entries for a
path are checked by comparing the world's answer for the path before and
after the change: the first `open`, `probe`, `stat` or `list` entry whose
answer differs. This suffices because of an invariant: below the first
invalid index every entry agrees with the world, so if the world's answer for
a path has not changed, no entry about it has become invalid.

### 4.3 Line ends, precisely

The line reader (`04-engine-abi.md` §4.1) ends a line at LF, at CR LF, or at a
bare CR, and a file's last line may have no terminator. A `line` entry read
from offset `s` returns the line `[s, t)` and moves the handle to `e`, after
the terminator. Its answer is the line's bytes **and** `e`: the frontier is
part of the answer, because the next read starts there.

The entry depends on the bytes up to an exclusive bound, its **reach**. The
reach is recorded once, with the entry, and must bound what the entry depends
on for as long as it stays in the journal: through every later change that
leaves its answer as it was, not only in the bytes it was read from.

| Line ended by | Reach | Why |
| --- | --- | --- |
| CR LF | `e` | the terminator is complete |
| a bare CR | `e + 1` | the reader looked at the byte after the CR to see whether it is LF |
| LF | `e + 1` | the reader did not look at the byte after the LF, but a change may replace the LF by a bare CR and leave the answer as it was; from then on the entry depends on that byte |
| nothing (end of file) | `e + 1` | the reader looked for more and found the end; any insertion at `e` extends the line |
| a line too long for the buffer (`-2`) | `s + cap + 1` | the reader looked at one byte more than the buffer holds |

An `eof` entry at offset `p` has reach `p + 1`, and is invalid exactly when the
new file is longer than `p`. A change whose first differing byte is at or
beyond the reach of every read of the file invalidates none of them; one
inside an entry's reach has it checked, as below. So the frontier rule holds
for every line ended by CR LF, and for every line ended by LF, which a change
at the frontier has checked but never invalidates; it fails at the frontier
itself only for a bare-CR line (insert LF after it and the line ends one byte
later), for a last line without a terminator, and for a handle that has seen
the end of its file.

Inside its reach, a change invalidates an entry only if the same read on the
new bytes gives a different line or a different `e`. Replacing an LF with a CR
at the same place changes neither, and the checkpoint stays valid; replacing
an LF with CR LF moves `e`, and does not.

*This section said earlier that a line's terminator could be considered
complete at `e` in all cases. That is wrong for a bare CR, and the property
tests of §9 found it. It then gave a line ended by LF the reach `e`, true of
the bytes it was read from but not after an LF replaced in place by a CR: the
entry stayed, with reach `e`, and an LF put after the CR later was not checked
against it (a file of `\begin` and an LF: an LF inserted at offset 0 and read,
then `\rx`, then `\r\n`, both at offset 0). The master oracle found it (seed
-764090925); fixed on 2026-12-23.*

The editor sends offsets in the *old* version's coordinates, and the journal
compares old and new bytes directly. Entries after the first invalid one are
discarded with the rollback, so no offsets need shifting.

## 5. Observations of size, and why they need care

*Read from the TeX Live 2025 sources:* LaTeX's `\input` and `\include` call
`\file_full_name:n` (latex.ltx, in the file-hook code), and
`\__file_full_name_aux:n` in expl3 tests whether a file exists by expanding
`\__file_size:n`, that is `\pdffilesize` (in LuaTeX, a Lua function that calls
`lfs.attributes(file, "size")`). It uses the result only to see whether it is
empty.

So when a chapter is `\input`, the engine observes that chapter's **size**,
and the next keystroke in the chapter changes the answer. Taken literally, the
validity rule would send every keystroke in `chapter3.tex` back to the
`\input{chapter3}`, and re-typeset the chapter up to the cursor each time.
That is exact but can cost tens of pages per keystroke.

The design has three levels, in this order:

**Level 0, always correct.** A `stat` entry (reason `full`) is invalidated by
a change of size, kind or modification time, and a stat with reason `probe`
records a `probe` entry, invalidated only by the file appearing, disappearing
or changing kind. This is the baseline and what M2 implements. Single-file
documents are unaffected: the main file is not opened through `\input`.

`EngineFs.size(h)` on a handle reading a world file records a `stat` entry for
that file, size only, once per handle. A back end should therefore call it
only when the engine asked for the size; asking it to size a buffer for a
line read would make every edit to the file that changes its length
invalidate the open.

**Level 1, narrowing for a known reader (P2, patch 0015).** Two of the size
requests in expl3's lookup use the size only to test it:
`\__file_full_name_aux:n` asks for the size of `name` and tests it for
blankness, and for a name without an extension `\__file_ext_check:nnnn`
compares it with the size of `name.tex` (`\int_compare_p:nNn`). When
kpathsea found `name` by adding `.tex`, those two are the same file, so the
comparison cannot change either. The engine
describes every size request (`04-engine-abi.md` §4.2) and the host
(`engine-wasm/src/size-readers.ts`) serves the stat with reason `digits` when:

- the innermost macros being expanded are `\exp_args:Ne` (with
  `\__file_full_name_auxi:nn`), `\__file_full_name_aux:n` (with the name as
  its argument) and `\exp_args:Nne` (with the consumer and the name), each with
  a known kernel's token list;
- the meaning of `\__file_full_name_auxii:nn`, together with that of every
  control sequence its macros reach (which takes in the three frames and every
  macro the size passes through), hashes to a known kernel's. The walk takes
  the meaning of expl3's message functions (`msg_`, `__msg_`, `__kernel_msg_`)
  but does not follow them: they are reached only from the kernel's guards
  (`\__seq_item:n` outside a mapping, a misused `\exp_end_continue_f:w`),
  with constant arguments, on a path the hashed state never takes, and beyond
  them lie LaTeX macros that change all the time (`\protect`, the current
  file's name). In LuaTeX the Lua functions one, two and three levels up from
  `lfs.attributes` hash (bytecode, without debug information) to
  luatex-core.lua's wrapper of `lfs.attributes`, expl3.lua's `filesize` and
  the function of `\tex_filesize:D`, and the name is `filesize`'s argument;
- and either (rule 1) the consumer is `\__file_full_name_auxii:nn` and the
  name's last component has a `.` (the size is then dropped after the blank
  test) or kpathsea's answer is `name.tex` (it tries `name.tex` and `name`
  together in each path element, so `name.tex` finds the same file); or
  (rule 2) the consumer is `\__file_ext_check:nnnn`, the name ends in `.tex`,
  and the request before was rule 1's for the same name without `.tex`, found
  the same file, and no command was dispatched between the two. Nothing but
  the kernel's lookup can run in one expansion between them: to make
  `name.tex` unseen, so that another caller asks, takes an assignment or the
  end of a group.

A `digits` stat of a file records a `probe` entry that also holds the number
of decimal digits of the size, and is invalidated by existence, kind, or that
number changing. Not by the value: the engine makes one token of each digit,
and the log's memory statistics count tokens, so with the same number of
digits the run is the same to the last byte, and with another it may not be
(a plain `probe` would let a `.log` differ from a clean run's). A size of ten
digits or more is a full stat (`\numexpr` stops at 2^31). Anything else, an
unknown kernel, `\input@path` defined, the search-path variant
(`\__file_full_name_aux:nnN`, whose third argument comes from outside the
frames), stays a full stat. `EngineOptions.sizeReaders: false` turns it off.

*What can see the digits.* The narrowing holds only if nothing outside the
hashed code shows the size's value. Two engine routines print the arguments of
the macros being expanded without changing any meaning the hashes cover, and
both engines close them:

- `\tracingmacros` above 0 makes macro_call print every argument (`#2<-7`).
  Changing it takes an assignment, which no code inside the hashed closure
  makes, so the engine does not ask the host while it is positive at the
  request: the stat is full, and the request is kept as not narrowed, so rule 2
  cannot follow it.
- `show_context` prints the input stack with the arguments being read: at every
  error, at a fatal capacity overflow (a document that recurses to a few frames
  short of the input stack's limit and then looks a file up overflows inside the
  lookup, and the context shows `<argument> ...{7}={7}}{\int_compare_p:nNn
  {7}={-1}}`), and for LuaTeX's `tex.show_context()`; `runaway` prints the
  argument being scanned just before an error's context. Both first call
  `tf_size_context()`: if no command has been dispatched since a narrowed
  request, the engine stats those files again (at most 8 are kept; a ninth
  narrowed request in one expansion is not narrowed), and the journal then holds
  a full stat at that point, before anything is printed.

Found by test, in both engines, to print no argument of the lookup:
`\tracingcommands` 1 to 5, `\tracingassigns`, `\tracingifs`, `\tracinggroups`,
`\tracingnesting`, `\tracingscantokens`, `\tracingrestores`,
`\tracingparagraphs`, `\tracingpages`, `\tracingoutput`, `\tracinglostchars`,
`\tracingstacklevels`, `\tracingonline`, and an error or `tex.show_context()`
after the lookup has ended. Of LuaTeX's Lua libraries only `tex.show_context`
reads tokens of the input stack (`status` gives file names and counts), and the
`input_level_string` callback runs only under `\tracingmacros`.

This changes nothing the engine computes. It only records, on verified grounds,
that less was depended on. What the grounds do not cover:

- Single-stepping the kernel's private functions. An `\expandafter` tower that
  lets `\exp_args:Nne` finish its `\expanded` and then keeps
  `\__file_full_name_auxii:nn {name}{digits}` unexpanded, as the argument of a
  macro of the document's own, reads the value through frames that satisfy rule
  1; calling `\__file_ext_check:nnn {name.tex}{name}{guess}` right after such a
  stopped lookup satisfies rule 2 the same way, and compares the size with the
  guess. No cheap check refuses this with certainty: requiring a known caller
  above the frames (`\__filehook_full_name:nn`, `\IfFileExists@`) would need,
  for each caller, the argument made here for the lookup, and a check that the
  consumer ran is met by a macro that copies the tokens first.
- Lua inside the lookup (LuaTeX). A `__gc` finalizer runs wherever an allocation
  triggers the collector, also while expl3's `filesize` runs with the first size
  in an argument; it could call `tex.show_context()` (handled above) or look at
  the next tokens with `token.get_next` and put them back. Also,
  `\immediateassignment` and assignments made from Lua are not commands, so in
  LuaTeX "no command between" does not mean "nothing assigned between"; that
  matters only together with the single-stepping above.
- The hashes: 64-bit FNV-1a, not collision-resistant, so a document crafted to
  collide could defeat them, as could Lua that puts byte-identical copies of
  expl3's functions with other upvalues into LuaTeX's function table (the
  `debug` library is reduced to `traceback`, so upvalues cannot be changed in
  place).

The table of known kernels (`KNOWN_KERNELS`) holds the hashes for the formats
the engines are built with; `engine-wasm/test/size-asker.test.ts` prints the
kernel a format shows when the table does not know it.

**Level 2, general (M15).** Early cut-off: re-run from before the observation
and, at the first line boundary after it, compare a structural hash of the
state with the old run's. If they agree, every later checkpoint of the old run
is valid again. This covers every such case without a table, for pdfTeX
(`16-later-stages.md` §1).

The same care applies to **the clock**. `\year`, `\month`, `\day` and `\time`
are set when the engine starts, but the journal records a `clock` entry only
when something *reads* one (patch 0005 marks reads of those four parameters,
`\pdfcreationdate`, and in LuaTeX `os.time`, `os.date` and `tex.year` and its
siblings), or assigns one.

*What the engine work found (M1).* Two facts, both now built or recorded:

- A checkpoint taken before the first read carries the date set at boot, in
  eqtb. So the engine exports `tf_set_now`, which rewrites the four
  parameters, and the host calls it after restoring such a checkpoint when the
  clock has moved. An *assignment* to one of the four counts as a read, so the
  host never overwrites a value the document set.
- **LaTeX reads the clock at once.** expl3's `\everyjob` reads `\time`,
  `\day`, `\month` and `\year` (and the creation date) within the first
  dozen quiescent points of every job, into six constants. Reported as reads,
  they left only `boot` before the first clock entry, so a change of day
  invalidated everything after it. Patch 0060 treats expl3's reader as a known
  one, as level 1 does for sizes, and refreshes the constants it sets (below).

*Known readers (patch 0060, `engines/src/tf_date_cells.h`), preview mode
only.* expl3's six constants (`\c_sys_minute_int`, `\c_sys_hour_int`,
`\c_sys_day_int`, `\c_sys_month_int`, `\c_sys_year_int`,
`\c_sys_timestamp_str`) become *date cells*:

- A read of the date made while `main_control` fetches its next command, in
  the boot phase (`\everyjob`: before `get_next` first takes a token from a
  file), is held back. It is absorbed only if the command so fetched defines
  one of the six by name, with exactly the value the date gives (the
  timestamp: a macro whose text is the creation date, every character of
  category 12), and every held read is of the kind that cell is made from.
  Anything else (a read inside a command, a second command, a token from a
  file, a definition of something else, another value) reports the held reads
  at that moment, before any checkpoint after them. Between the read and the
  definition only expansion happened: nothing was assigned, printed or typeset.
- After that, `get_next` meeting a cell (to expand, execute, `\show`, `\let`,
  `\ifx`, `\the`, or copy it into a definition), and in LuaTeX
  `string_lookup` finding one (the token library, `tex.*` by name,
  `\csname`), reports a read.
- `tf_set_now` writes the new date into each cell, after checking that it
  still has the meaning it was given, and returns nonzero if one does not or
  if reads are held; the host then tries an earlier checkpoint
  (`InjectFailed`). It also flushes the log file: the job's date is in the
  log's first line (`This is pdfTeX, ... 1 JAN 2025 12:00`), which the host
  rewrites in place (`EngineHost.redateLog`); for a date of another length
  (the 9th to the 10th) the rest of the file and the engine's position in it
  move with it (`Vfs.spliceOverlay`, `EngineInstance.moveStreams`).

Not held: the document's own reads (`\today`, `\the\year`,
`\pdfcreationdate`), every read without preview mode, and an assignment to
one of the four parameters. hyperref reads no date unless told to (the PDF's
creation date is written by the engine at the end, not read by TeX); what it
did read is the time of its `.out` file (below).

*LuaTeX's Lua clocks.* LuaLaTeX's `\everyjob` also loads luaotfload, which
with lualibs and expl3.lua reads the wall clock about seventy times: module
and font-database timings (differences logged, at level 1 "initialization
completed in 0.000 seconds"), lualibs' `math.initialseed` and `os.timezone`,
`os.runtime`'s start, `statistics.starttiming`, expl3.lua's `os.date"%z"` and
the epoch of `\sys_timer:`. None can show the date (the time zone is UTC, so
`%z` and `os.timezone` are the same whatever the time), but each was a read
before the first line. `tf_clock_known()` (patch 0060, exported) hashes the
stripped bytecode of the Lua function that called the C function reading the
clock (past lualibs' `os.date` wrapper, which only supplies a default
format), as 0015 hashes size askers, and looks it up in a table of fourteen
functions of the TeX Live 2025 tree (luaotfload, lualibs, expl3.lua). In
preview mode `luatex-imports.ts` serves those reads engine time (`tf.clock`
microseconds, as `CLOCK_MONOTONIC`) and reports none; every other wall-clock
read is served `tf.now` and reported, as before. Nothing derived from engine
time can carry the date, a start and the stop compared with it alike, so a
checkpoint taken after them stays valid on another day. Two consequences:
lualibs' `math.initialseed` (and so Lua's `math.random` before a document
seeds it) no longer depends on the date in preview mode, as pdfTeX's initial
`\pdfrandomseed` and LuaTeX's `\randomseed` already did not; and the reads at
boot, before the first run (Lua's string-hash seed), are served engine time,
so a table's order does not depend on the date either. That order shows in
the log's memory statistics (`60 fonts using 18161623 bytes`), so a restore
on another day would not otherwise match a fresh run. Ordinary runs keep the
date for it, as the stock program (luatex-parity.test.ts compares the
luaotfload caches written cold, whose tables are serialised in hash order):
that one statistic is then the only difference between a preview log and an
ordinary one, and luatex-fidelity.test.ts leaves it out with the others. A
tree with other versions of these files gives other hashes: their reads are then served the
date and reported, and LuaLaTeX goes back to `boot` on a new day, as before.
`TF_CLOCK_CALLERS` in the engine's environment prints each caller's hash.

*XeTeX's back end.* xdvipdfmx seeds the subset tags of its font names
(`ABCDEF+LMRoman10-Regular`) with the time. In preview mode it is seeded with
0 (xdvipdfmx patch 0016), so the preview's pages do not depend on the date;
the export, a separate conversion, still uses the time as the stock program
does.

The VFS side: `setClock` invalidates exactly the first `clock` entry, and
every `full` stat of a project file, whose modification time is the clock
(§1). Not a `size` stat (patch 0061: `getfilesize`, that is `\pdffilesize`
and XeTeX's `\filesize`, and `lfs.attributes(file, "size")` say that they
look at the size alone): rerunfilecheck, which hyperref loads, asks for the
size of the `.out` file at `\begin{document}`, and as a full stat that was a
read of the date in every hyperref document with an `.out` file on disk.

## 6. Generations and the rerun loop

LaTeX reaches consistent cross-references by being run again with the files
it wrote. TeXforge does the same and treats it as the mechanism of §4.

A **generation** is a set of generated files that runs read as input.
Generation 0 is what the cache held for the project, or nothing.

When a run reaches the end of the document:

1. **Close.** `tf_finish()` runs; the overlay is complete.
2. **Tools.** For each tool whose input fingerprint changed, run it (§7).
3. **Candidate.** The candidate generation is the old one with every file the
   run wrote under `/p` (except the PDF and SyncTeX files, which nothing reads
   back) and every file a tool produced, and without any file the run deleted.
   This is what a native run leaves in the build directory for the next one.
4. **Compare.** Promoting the candidate is a change to the world, and the
   journal finds its first invalid entry (§4.2) as for any other change. A file
   that differs but that this run never read invalidates nothing.
5. **Settled** if nothing is invalidated. The candidate becomes the
   generation in force (it changes nothing this run read, so the checkpoints
   stay valid, and a clean run from scratch in the same world leaves the same
   files); report it and keep the checkpoints.
6. **Otherwise promote.** Each replacement is a change to the world at its
   first differing byte. Restore the latest checkpoint at or before the first
   invalid entry and run again: a new **pass**.

Because the `.aux` is read at `\begin{document}`, a pass usually restarts at
the `preamble` checkpoint and costs the whole body. For a file read later
(`.toc` at `\tableofcontents`, `.bbl` at `\bibliography`, `.ind` at
`\printindex`) the pass starts there, which for an index or a bibliography at
the end of a book is nearly free.

**Limits.** At most five passes without an intervening edit (any change to the
world but a promotion resets the count). If the fifth still differs, the
document does not converge (this happens: a reference whose width moves the
page break that it reports). The session reports `settled` with a warning that
names the files that still differ, exactly as `latexmk` gives up. The
generation in force stays the one the fifth pass read, so the pages shown
agree with it.

**Passes and typing.** A pass is background work, and it never costs a
keystroke. The rerun loop looks at a run as soon as it reaches its end, so a
run that needs no pass is `settled` a few milliseconds after its keystroke.
A pass it asks for starts only when no change has arrived for
`PASS_DELAY_MS` (0.3 s, in `conductor.ts`), so a pass does not start inside a
word being typed. Until then the status says `settling`, and the timeline
before the decision stays in force (the generation in force and the tools'
outputs, what the client's pages were made with); a change in that second
drops the decision, and the run is decided again when it next reaches its
end. When a pass starts, the timeline it makes way for is kept: the
session's view of the world and of the run as it finished (journal,
overlay, objects, SyncTeX, transcript, rerun state), its checkpoints
after the one the pass starts from, and the engine's memory as the run
left it. A change that arrives during
the pass abandons it: the pass's checkpoints are released, the kept timeline
comes back, and the change is served from its checkpoints, as fast as any
other keystroke. A change that nothing the run read sees restores none: the
kept memory is put back, so that the engine is as the finished run left it
and not part-way through the abandoned pass. Pages the pass sent that differ from the kept timeline's,
and pages its `Invalidated` made stale that it did not reach, are sent again
in the change's epoch. The pass is tried again `PASS_DELAY_MS` after the last
change. The kept checkpoints are released when the pass reaches the end (its
generation is adopted), when it fails, or when the instance boots again.
The memory this costs at its peak is the pass's own checkpoints on top of the
kept ones: at most one more timeline's worth of checkpoints. Measured for
one edit in the middle and its passes (checkpoint store, before the edit and
at the peak): a 74-page article 42 and 63 MiB, a 300-page book 64 and 154
MiB, a 63-page paper of heavy pages 72 and 238 MiB; the store's cap is 2
GiB.

**Speculation.** A run after an edit in the middle goes on to the end only so
that its generated files are complete; when the pass it will ask for is
already certain, it need not. At the quiescent point after a page, the
conductor stops the run and starts the pass from a *predicted* generation
(`conductor/speculate.ts`) when all of these hold: the pages in view and the
target have shipped; no change for `PASS_DELAY_MS`; the run has read past
every change made since the last run that reached the end (the reference);
it has *resynchronised* with the reference: the page just shipped is the
reference's page of the same index (`digest.ts`), each output was written
the same bytes during that page, and the set of outputs is the same; an
output already differs from the generation in the bytes written so far (the
pass is certain); no output the reference wrote after its last page (a
`.toc` from the `.aux`'s `\@writefile{toc}` lines, biblatex's `.bcf`) is fed
by the lines in which the run's outputs differ from the reference's (only
`\newlabel` lines are known to feed none of the others); the rest of the run
would take at least 150 ms by the reference's clock; and the pass limit
leaves room for one pass more. Each output of the prediction is the bytes the
run has written followed by those the reference wrote after the same page
boundary. The rerun loop decides on it as on real outputs, tools included
(BibTeX runs on the predicted `.aux`, its fingerprint recorded as usual); if
it does not ask for a pass because of an output that certainly differs, the
run goes on. Nothing is settled on a guess: the pass ends in the ordinary
comparison of what it read with what it wrote, so a wrong prediction costs
one more pass with the real files. The run's timeline, unfinished, is kept
as for any pass, with the engine's memory: a change during the pass that
nothing the run read sees puts that memory back, and the run goes on from
where it stopped. An edit that moves later page breaks never resynchronises,
and its run goes to the end as before.

**What the user sees.** While typing, every keystroke's pages appear as fast
as the checkpoints allow, typeset from the generation in force: a reference
to a label just written shows `??`, and a section just added is not yet in
the table of contents. When the run has reached the document's end, and no
sooner than 0.3 s after the last change, the pass runs, in the
background; the pages it changes are sent again as it reaches them, and when
a pass ends with nothing to change the status says `settled`, and every
reference is right. A key typed during the pass is served at once and the
pass starts again after the same wait, so references become right after the
rest of the document has been typeset once more (unless the run speculates,
above) and the passes have run (for a
74-page article about 0.3 s a pass; for a 63-page paper with many figures 1.7 s
and 2.2 s: the engine's time, which the wait does not add to).

**What typing usually does.** Most keystrokes change no generated file. Those
that do are the ones that move a `\label` to another page or change a section
title.

**Injectable lines** (`host/aux-state.ts`, `generation/aux-lines.ts`; engines with patches 0018
and 0019, docs/04 §2.5–2.6; `ConductorOptions.auxInject`, default on, turns it all off). The
principle: a change to the generation's `.aux` files made only of injectable lines does not
invalidate a checkpoint. A checkpoint made under an older `.aux` is brought up to date when it is
restored, by injecting the difference, and only the stretch of a run that *used* a changed name
is typeset again, from the checkpoint before the earliest such use.

- *Injectable.* A `\newlabel` or `\bibcite` line (name `r@k`, `b@k`) added or changed, its key
  printable ASCII without `\{}%#$&^_~`, occurring once; `\@writefile` lines (no effect at all);
  `\citation`, `\bibstyle`, `\bibdata` only if a probe (below) finds them `\@gobble`. Everything
  else in the files must be byte-identical, in order, and no file may appear or go. A line with a
  character that is active in the document but other in the injection regime, or (LuaTeX) a byte
  ≥ 0x80, is not injectable. *A label or citation removed is not either*: tested, its name stays
  in the hash table after an undefine, and the `.log`'s statistics ("strings out of", "multiletter
  control sequences") then differ from a clean run's. Anything else falls back to the behaviour
  above.
- *Uses.* The engine records every `\csname`/`\ifcsname` name starting `r@` or `b@`, with the
  quiescent point, and the host takes the records at every yield. Records made while the `.aux`
  is read (from the first open of a generation `.aux` until every such handle reaches its end)
  are left out: that reading's own `\@newl@bel` looks up every name. Uses in the preamble count.
  If the engine's buffer overflowed, uses from that point are not known, and a decision that
  needs them falls back.
- *A checkpoint knows its `.aux`.* Each records how far the reading had got, the generation it
  read and the one its memory now reflects (after injections), whether the `.aux` was read again
  (`\@testdef` at `\end{document}` mode does: such a checkpoint is not brought up to date) and
  whether `\end{document}` has been read (natbib changes `\bibcite` there). Restoring one whose
  `.aux` differs from the generation injects the difference, in a group, with
  `\global\let…\@undefined` first for a changed name, then the lines, then a sentinel
  `\ifcsname r@TF@end\endcsname\fi`; the host runs one quiescent point at a time until the
  sentinel's record, and checks the engine paused cleanly right after it with no diagnostic. No
  box, unlike docs/04 §2.5: LuaTeX's `.log` counts the free nodes a box leaves. A failure marks
  the checkpoint and an earlier one serves.
- *The clock.* The injected stretch passes quiescent points; the session's clock is the
  engine's minus an offset, so it goes on as a clean run's. Reading a line of the `.aux` costs
  points too (a `\newlabel` 5, a `\@writefile` 1, on both engines), so a run reading the new
  `.aux` is ahead by the difference: measured per command from the journal's clocks for the
  lines of the reading itself, summed over the lines added (a cost not measured, or not uniform,
  refuses; so does a difference below zero, which would make the journal's clocks go backwards).
  Each line read is also one journal entry, and a diagnostic's `order` is a journal position: the
  diagnostics stamped after the reading move by both (each carries the shifts of the timeline it
  was stamped in, so a restore makes them its own timeline's again). With no pass, the finished
  run is moved the same way, as it stands for a clean run that read the new lines.
- *The probe.* At the first slice after the reading, expandable tests (no quiescent point, no
  hash entry) record whether `\citation`, `\bibstyle`, `\bibdata` are `\@gobble` and which
  printable characters are active.
- *The rerun decision* (at a run's real end, and in a speculation): if the difference between
  the generation and the run's outputs is injectable, the `.aux` files are left out of the
  journal's invalidation and the pass starts from the checkpoint before the earliest use of an
  added or changed name, or before the first read of another changed file, whichever comes
  first; with neither, the outputs are taken into the generation with no pass. Otherwise the
  decision is the one above, with the journal's reads compared against the `.aux` they were made
  from; and if an injection brought the run's `.aux` up to date since that reading, the pass
  starts at the reading whatever the comparison says: the memory, the clock and the diagnostics
  are the injected `.aux`'s, so outputs equal to what was read (a label taken, then removed) are
  not a run that read them.

*Fixed point.* A pass that starts at `C` (made at quiescent point `c`) under generation `G'`
reproduces a clean run under `G'`: up to `c` the clean run under `G'` and the run that made `C`
under `G` differ only by the lines read at `\begin{document}` and the names they define; the
injection makes the engine's memory what reading `G'` would have made it (the same macros
defined; nothing typeset; the hash and the node memory untouched, so the `.log` agrees), and no
name that differs was used between the reading and `c` (that is how `C` was chosen), so nothing
typeset before `c` depends on the difference. From `c` on the engine runs under `G'`. When no
changed name was used at all, the finished run is already that clean run, and the generation is
`G'` with no pass. So the loop ends where it would without injection: a run whose outputs equal
its generation; only the stretches typeset again are shorter. The scripted engine's tests and
the real-engine ones (`test/integration/aux-inject.test.ts`) check every step and settle against
a clean run, and the same script with the switch off for the same pages and generation.

In practice a label added or changed is always used at `\end{document}` (`\@testdef` looks each
one up there), so the usual result is a short pass from the last checkpoint before it; no pass
at all when only `\@writefile` lines differ (a section title), or a name nobody looks up.

*What is not a clean run's: two figures of the `.log`.* TeX ends its `.log` with statistics, two
of them peaks: "N words of memory out of" (the high-water mark of its memory) and the five maxima
before "stack positions out of" (input, nest, parameter, buffer, save). A clean run that read a
label's line at `\begin{document}` held its definition from then on and read the line through its
buffer; a session that injected the line defined it later and from a token list, and a session that
judged the line unused kept a run that never read it. So the peak can differ: seen, about 50 words
of memory after a label was taken on the page being edited (7 of 8 replays on the 300-page book),
and a buffer maximum of 312 against 313 (one fuzz run, LuaLaTeX). No hook can give them back
short of replaying the run. By the owner's decision of 2026-12-14 the oracle leaves these two
figures, and nothing else, out of its comparison of a `.log` once the session has taken `.aux`
lines without the reading (`compare.ts` `withoutPeaks`, when `aux.counts.injections + judged > 0`);
pages, every other file, the rest of the `.log`, diagnostics and the stores are compared as before.

*The page being edited* (`#fixRefs`). After a page ships in an ordinary run, the `\newlabel` and
`\bibcite` lines the run has written so far are compared with the generation's: a line that
differs, whose name the run used no more than `FIX_MAX_MS` (150 ms) of engine time ago, with a
checkpoint before the use that can be brought up to date within that time, is taken into the
generation (as a prediction would be), the engine goes back to that checkpoint, the lines are
injected, and the run goes on; the page is sent only then, with the reference right. At most twice
per change. The end-of-run decision treats those lines as any others.

*Citations* (`#earlyCite`; `ConductorOptions.auxCite`, default on, needs `auxInject`). `\citation`
is an immediate write, so the `.aux` has it as soon as the `\cite` has run. After a page of an
ordinary run that has written a `\citation` key the generation's `.aux` lacks, the page is held
back and, in the same step, BibTeX runs on the `.aux` files predicted as what the run has written
so far followed by what the last finished run wrote after the same page (its page notes' output
lengths), if its fingerprint there is not the one it last ran on. Its outputs (`.bbl`, `.blg`) are
taken into the generation, and its report delivered as at a run's end, unless this run has looked
at one of them (the journal says so: the `.bbl` already read) or a message arrived meanwhile:
then nothing is taken and the run's end decides as before. The rerun loop records the inputs it
ran on, so the run's end runs BibTeX again only if the real `.aux` differs from the prediction.

Then the new entries' `\bibcite` lines are predicted from the new `.bbl`: `\bibitem{key}` gives
`\bibcite{key}{N}` (with `[label]`, `{label}`), natbib's `\bibitem[Short(Year)Long]{key}` gives
`\bibcite{key}{{N}{Year}{{Short}}{{Long}}}`, N the position. A label is written as a `\write`
gives it back: characters, braces and `~` as they are (natbib writes with `~` as `\relax`), and
each command the way the generation's own lines show it is written, learnt one command at a time
from the pairs of label and line the generation has (`\emph{et~al.}` comes back as
`\emph  {et~al.}`: a robust command of the old kind is a control word whose name ends in a
space; a command that expands when written, `\natexlab`, is not learnt, and an entry with it gets
no line). A rule is used only if, applied to the `.bbl` the generation's lines were written from
(the generation's, or the project's own file when BibTeX gave the folder's `.bbl` again
unchanged), no line it gives differs from the generation's and at least one agrees, all in one
file; so another style, package or `.bbl` shape does not qualify. natbib's lines are also compared
without N, for a second new key while the lines of the first early `.bbl` are still the old ones.
The new key's line goes after the line of the entry before it (where `\bibitem` will write it)
and is handed to the page-being-edited mechanism above: the engine goes back before the `\cite`,
the line is injected, and the page held back is made again with its citation; otherwise it is
sent as it is. A line predicted wrongly costs a pass, not correctness: the generation and the
engine hold the same line, the run writes the true one, and the decision at its end sees the
difference. Entries whose N moved are an ordinary change for that decision (usually a pass from
the first use of one of them). A key removed is not injectable: as before.

No speculative pass (§6 above) starts from the reference run that was in force when a `.bbl` was
taken early: that run wrote its last lines, the `\bibcite` lines, from the old `.bbl`, so its
tail predicts a generation without the new key's line, and the pass from it would typeset the
citation unresolved again until the next pass (measured: the page right at 0.1 s, wrong from 1.9
s, right again at 3.9 s). The decision waits for the run's end.

## 7. Tools

A tool is a function from input files to output files, run between passes.

| Tool | Runs when | Reads | Writes |
| --- | --- | --- | --- |
| BibTeX (biblify; `bibtex.wasm` for one release) | the `\citation`, `\bibdata` and `\bibstyle` lines of the `.aux` files, or any `.bib` or `.bst` it read, changed | `.aux`, `.bib`, `.bst` | `.bbl`, `.blg` |
| biber (biblify; native when the project chooses it) | the `.bcf` or a `.bib` changed | `.bcf`, `.bib` | `.bbl`, `.blg` |
| CSL (biblify, `citeproc`) | the `\csl@aux@…` lines of the `.aux` files, or a data file, style or locale it read, changed | `.aux`, `.bib`/`.json`/`.yaml`, `.csl`, locale `.xml` | `.bbl` |
| makeindex (`makeindex.wasm`) | the `.idx` changed (also `.glo`, `.nlo` with their styles) | `.idx`, `.ist` | `.ind`, `.ilg` |
| others | a shell-escape request recorded in the journal (`10-tex-distribution.md` §6) | as recorded | as recorded |
| TikZ figure jobs | a figure request with no valid result (`19-tikz-externalisation.md` §4) | the world as the run saw it at the request | `<N>.pdf`, `<N>.dpth`, into the overlay when the request is asked again |

While a figure request is pending, the candidate generation leaves out the
figure's `.md5` (`Vfs.candidateOutputs`), and nothing settles until no
request is pending (`19` §4.6).

Which bibliography tool: `biber` if a `.bcf` is written, else CSL if the
`.aux` has the citation-style-language package's lines, else BibTeX if it has
`\bibdata`. The project file can force BibTeX, biber or none.

BibTeX runs on the job's `.aux` and, as latexmk does, on each further `.aux`
the run wrote (its transcript's `\openoutN = `name.aux'.` lines) that has a
`\bibdata` of its own and is not read with the job's through `\@input` (an
`\include`d file's is): multibib's `\newcites`, bibunits and bibtopic each
write one, and read its `.bbl`. The early run of §6 "Citations" has the
transcript so far: multibib's files, opened in the preamble, are in it; one
opened after the citation (a later bibunit) is run at the run's end.

makeindex runs on the job's `.idx`, each glossary the `.aux` declares, the
nomencl list, and each further index the transcript names ("Writing index
file names.idx", as latexmk finds imakeidx's). An index gets the options the
document gives makeindex for it (`-s` with a plain file name, `-l`, `-c`,
`-g`, `-r`), read from the transcript: imakeidx's own run through shell
escape (`runsystem(makeindex -s mystyle doc.idx)...`) or, with shell escape
off, its "Remember to run … `makeindex -s mystyle doc.idx'" warning, so that
the `.ind` is the one its own run makes. The project's style for the main
index (`BuildSettings.indexStyle`, `[build] index-style`) replaces the
document's `-s`, here and in the shell-escape runner, which gives it to
imakeidx's own run on `<job>.idx` when makeindex would find it, since the
document reads that `.ind` at once. It is found as makeindex finds a style:
the project, then the trees, `.ist` added to a bare name. When it is
nowhere, the index is made as the document asks, with an error naming the
file and the setting. The fingerprint has the style file's content when it
is in the project, so an edit to it runs makeindex again.

A tool's inputs are fingerprinted the way latexmk does it: the lines of the
`.aux` that matter to BibTeX, not the whole file, so that a moved page number
does not rerun BibTeX.

When BibTeX cannot open a database or style file it names, its `.bbl` is
not taken, as latexmk does not run it then: a `.bbl` already there (the
project's own, or an earlier run's) is kept, with a warning naming the
missing files, so that a project that ships its `.bbl` without the `.bib` it
was made from, as arXiv's sources often do, keeps its references; with no
`.bbl`, the document has no bibliography rather than an empty one, and
BibTeX's errors are reported.

Tools read through the VFS (the wasm ones directly; native ones from a
scratch directory the tool runner fills and empties) and their outputs go
into the generation. They never see or touch the project folder's own copies.

A tool sees the world as the candidate generation (§6) would make it. Its
fingerprint is remembered when the candidate containing its output is
promoted, and forgotten if the loop gives up, so a tool whose output started a
pass is not run again on the next pass unless its inputs changed again.
Inputs that only the tool reads, such as a `.bib`, are not in the engine's
journal: an edit to one invalidates nothing, and the conductor calls
`finishRun` again after such a change while the session is settled, which
runs the tool and starts a pass if its output differs. A shell-escape tool,
whose outputs the engine reads in the same run, is journalled instead as a
`tool` entry, invalidated when the hash of one of its inputs changes.

The loop also records which tool wrote each file of the generation and the
fingerprint it ran on (kept with the fingerprints in its save). A tool leaves
an output that is the same as the file already there out of its `outputs`, so
that it invalidates nothing, and names it in `unchanged`: it is still that
run's. A `.bbl` BibTeX could not remake (above) is in neither, and so keeps
the fingerprint of the run that did make it. `RerunLoop.outputState(path)`
says whether a file is the tool's latest run's on the inputs it has now: what
the session's bibliography files (`03-session-protocol.md` §3) call
`current`, which the application's Inline Bibliography needs.

## 8. Interface

What `core` exposes to the engine host and the conductor. Types are in
`protocol`.

```ts
interface Vfs {                         // called by the engine's file-system back end, synchronously
  stat(path, reason): FileStat | null;
  readdir(path): string[] | null;
  open(path, flags): Handle | Errno;
  close(h): void;
  read(h, into, position): number;
  readLine(h, into): number;            // -1 at end of file
  write(h, from, position): number;
  // … unlink, rename, mkdir
}

interface World {                       // called by the conductor
  // Invalidation: { journalIndex, cause } or null
  apply(changes: FilesChanged['changes']): Invalidation;
  setClock(seconds: number): Invalidation;
  treeChanged(tree: number, fingerprint: string): Invalidation;  // /t/<tree>
}

interface Timeline {                    // called by the conductor around checkpoints
  mark(): HostState;                    // journal index, overlay marks, open handles with positions
  rollback(state: HostState): void;
  finishRun(): Promise<RerunDecision>;  // §6: settled, or an Invalidation and what to run
  readonly initial: HostState;          // the state before boot
}
```

`createHost(options)` in `core/vfs` builds all three over one VFS, with the
rerun loop and its tools.

An `Invalidation` is the first invalid entry of *all* changes since the
journal was last cut back, not only of the latest: two keystrokes before a
rollback give the earlier of their two indexes. `rollback` to a state beyond
that index, or to a state of an abandoned timeline (one taken after an
earlier state that has since been restored), throws: it would resume an
engine state no clean run could reach.

`HostState` is the host half of a checkpoint; the checkpoint store holds the
memory half (`06-checkpoints.md`). It is small: a few kilobytes. It holds
references to the overlay's in-memory streams; saved typesetting
(`core/src/persist/state.ts`, `06-checkpoints.md` §7) writes it with the rest
of the timeline, keeping those references shared, and a stream only up to the
longest length a mark can come back to. The VFS's side is `persistWorld`
(what the run read, project and outside: bytes, listings, failures, kinds;
the editor's buffers merged in as what was read), `adoptWorld` (a new VFS,
unused, takes it as read) and `adoptedPaths` (what to compare with the disk
now: `outsideDiffers`, then `outsideChanged`, as for a change made by another
program, §4.1).

## 9. Tests without an engine

A scripted "engine" replays a recorded sequence of file operations against
the VFS. The properties:

- **Rollback is exact.** After any sequence of operations, `mark`, more
  operations, `rollback`, the VFS answers every operation as it would have at
  the mark.
- **Validity is sound.** For a random file, a random set of line reads and a
  random edit, the first invalid entry is never later than the first read
  whose returned bytes or frontier differ between the old and new content.
  (Brute force: replay the reads against the new content.)
- **Validity is tight for line reads.** It is also never *earlier* than that.
  For mixed reads (opens, probes, stats, listings, binary reads) it lies
  between the first operation whose recorded answer differs and the first
  whose result differs.
- **Validity stays sound and tight over a series of changes.** After each
  change that invalidated nothing, the next is checked against the same
  entries, and the first invalid entry is still the first read whose answer
  differs from what the engine was given.
- **Changes beyond the reach of every read** (§4.3) invalidate nothing.
- **The rerun loop terminates** on scripted runs that converge, oscillate, and
  diverge.
- **The master oracle in miniature.** A scripted engine that reads its input
  line by line, `\input`s files, writes an `.aux` and reads it back, observes
  sizes, listings and the clock, is run by a small conductor under random
  edits at random moments, with checkpoints at random spacing. Whenever a run
  reaches its end, its outputs and journal equal a clean run's in the same
  world and generation; when it settles, its outputs and generation equal a
  clean session's from nothing.
